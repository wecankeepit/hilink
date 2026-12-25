/* AUTO-SYNCED from public/factcheckr-core.js by sync-modules.js — DO NOT EDIT here; edit the public/ copy and re-run `node sync-modules.js`. */
/**
 * factcheckr-core — pure logic for the factcheckr module (factcheckr-plan.md).
 *
 * Phase 0/1 surface: prompt templates (SPAN / DETECT / VERIFY with per-class
 * rubric blocks), step normalization, chain extraction over the derivation
 * DAG (weakly-connected components + topological order), FP-safe reachability
 * pruning, mechanical disproof-record validation, and output assembly.
 *
 * No DOM, no fetch, no model calls. Shared verbatim between public/ and
 * functions/ via sync-modules.js — edit only the public/ copy.
 */
(function (global) {
  "use strict";

  const DOC_LABELS = "ABCDEFGHIJ";
  const PROMPT_LABEL = "P"; // the prompt-frame pseudo-document (§5-bis)

  const CLASSES = ["logical", "computational", "external", "internal", "pairing", "uncheckable"];
  const VERDICTS = ["error", "no-error-found", "uncheckable", "not-checked"];
  const EDGE_KINDS = ["derivation", "context"];

  // Tunables (decision round 3; see plan §12).
  const DEFAULTS = {
    spanBatchK: 8,           // steps emitted per SPAN round
    onlineResults: 5,        // :online web-plugin result count
    quoteMaxChars: 300,      // evidence quote cap
    maxEscalationHops: 3,    // SAFE-style search-loop cap (verify escalation)
    maxToolRoundTrips: 6,    // run_python round-trips per verify call
    sandboxTimeoutMs: 15000, // per code run
  };

  // ── Prompt templates (Phase 0 drafts; iterate on real cases) ──
  // Placeholders use {{name}}; builders below substitute.

  const DEFAULT_SPAN_PROMPT = `You are a fact-checking SPANNER. Your job is NOT to find errors. Your job is to break document {{docLabel}} into checkable STEPS, classify each step's checkability, and record what each step depends on. Checking happens later, by someone else.

Full document {{docLabel}} (context only — do NOT quote from here):
\`\`\`
{{context}}
\`\`\`

Remaining text in {{docLabel}} (select verbatim ONLY from here; "..." marks text already taken):
\`\`\`
{{remaining}}
\`\`\`

## Definitions

- A STEP is a semantically atomic unit of response-sequence progression: an exact subset — contiguous or non-contiguous — of the remaining text that expresses ONE claim, inference move, or unit of content that could reasonably be checked and falsified (or that is explicitly uncheckable).
- Every character of the document must eventually land in exactly one step.

## For each step

1. "selections": exact verbatim substrings of the REMAINING text (never paraphrase; non-contiguous runs allowed).
2. "claim": a minimal DECONTEXTUALIZED restatement — entities by name not pronoun; time/place attached; atomic (one event or state, at most one embedded clause). If nothing checkable is asserted, restate what the text does instead.
3. "class": one of
   - "logical" — a deductive/mathematical inference from the document's own premises
   - "computational" — arithmetic, algebra, unit conversion, code behavior: mechanically recomputable
   - "external" — a claim about the world checkable against sources
   - "internal" — consistency with other steps of this document (a defined term, stated assumption, earlier figure)
   - "uncheckable" — with a "reason": opinion, instruction, framing, hedged-claim, definition-by-stipulation, connective-tissue, cannot-be-disambiguated, unverifiable-modality
   A quantity with no internal referent is NOT an error and NOT automatically external: if the text asserts it as derived ("therefore x = 47") it is computational/logical; if asserted as a world fact it is external.
4. "deps": earlier steps this step depends on, each {"step": "<label>", "kind": "derivation"|"context"}.
   - "derivation" ONLY when this step's claim is derived from that step's output — if that step were wrong, this step's basis would be gone.
   - "kind": "context" for mere reference or setting. WHEN IN DOUBT, USE "context".

## Ambiguity guard

Apply the reader-consensus test: would a group of readers shown this step plus its context agree on ONE interpretation? Check both referential ambiguity (unclear what a phrase refers to) and structural ambiguity (grammar admits multiple readings). If they would NOT agree, the step is "uncheckable" with reason "cannot-be-disambiguated". IMPORTANT: vagueness and generality are NOT ambiguity — a vague-but-checkable step stays checkable.

## Never make into checkable steps

Stories, personal experience, hypotheticals ("would be"/subjunctive framing), opinions, suggestions, advice, instructions, listed references. These become "uncheckable" steps with the fitting reason — emitting uncheckable steps freely is correct.

## Output

Respond with exactly ONE JSON object, no other text:
{"steps": [ { "selections": ["verbatim…"], "claim": "…", "class": "…", "reason": null, "deps": [{"step":"{{docLabel}}-S1","kind":"context"}] }, … up to {{k}} steps in DOCUMENT ORDER … ], "exhausted": false}
Set "exhausted": true when all non-redacted text is accounted for. Selections must not re-quote text already taken.`;

  const DEFAULT_DETECT_PROMPT = `You are a fact-checking DETECTOR working under a strict no-false-positives regime. Below is a document and a batch of its checkable steps. Nominate ONLY steps that contain a candidate ERROR OF COMMISSION — a specific assertion that is provably false, where an unambiguous true alternative exists.

Full document (context):
\`\`\`
{{context}}
\`\`\`

Steps to examine:
{{steps}}

NOT errors (never nominate for these): omissions; unstated caveats; irrelevant-but-true material; matters of legitimate ongoing dispute; citation/format/style issues; rounding within stated precision; simplifications flagged as such; claims you merely suspect; vagueness; inconsistency with a source the document never claimed to follow.

RECOMPUTE DISCIPLINE: never clear a computational step by inspection. Independently redo the claimed computation — arithmetic, unit conversions, carries and borrows, and boundary crossings (a subtraction that crosses a year, month, century, or zero boundary must be recomputed through the boundary, not eyeballed) — and compare your result against the step's before deciding. A step you cleared without recomputing is a step you have not checked.

This discipline binds to VALUE ASSIGNMENTS, not just operation mechanics: a step that states a concrete derived value — a number, a date, a quantity, a label — "summarizing" or "concluding" from earlier steps IS a computation, never a mere restatement. Recompute the assigned value by carrying the full operation through from the step's premises (intermediate steps may be locally correct while the value attached at the end is not — e.g. a month walk can be right while the year label carried onto its result is wrong). Compare the recomputed value against the stated one before clearing.

For each nomination you MUST already sketch the disproof: the candidate true alternative (or an argument that one certainly exists) and which resource would prove it (re-derivation from cited premises, re-computation, or a source lookup). If you cannot sketch the disproof, do not nominate.

Respond with exactly ONE JSON object, no other text:
{"candidates": [ { "step": "<label>", "summary": "<what is wrong>", "candidateTrueAlternative": "<…>", "resource": "derivation"|"computation"|"web" } ]}
An empty "candidates" array is the expected answer for a sound document.`;

  // Per-class rubric blocks substituted into {{rubric}} (plan §7). The harness
  // — not this text — actually gates tool access; the block aligns the model.
  const VERIFY_RUBRICS = {
    external: `Disproof standard: reliable source(s) stating the unambiguous true alternative. Admissible evidence: web sources (quote them). "Inconclusive" is common and correct — a lack of evidence, conflicting evidence from different sources, or no clear referent is NOT disproof.`,
    computational: `Disproof standard: a reproduced computation disagreeing with the step. Admissible evidence: code runs (the harness records them) or an exact written derivation. This class is deterministic — do NOT hedge on source trust; either the recomputation disagrees or it does not.`,
    logical: `Disproof standard: a derivation or consistency contradiction from the document's OWN premises, citing them by step label. External evidence is INADMISSIBLE — a step can be logically valid yet worldly false, and that is not an error within the document's frame. If no contradiction is derivable from the cited premises, the verdict is Inconclusive.`,
    internal: `Disproof standard: a demonstrated inconsistency with other steps of the SAME document, cited by step label. External evidence is INADMISSIBLE. If the steps can be read consistently, the verdict is Inconclusive.`,
    pairing: `Disproof standard: the prompt frame demonstrably says otherwise — a misquote of the prompt, a wrongly carried value, a question answered as-if-asked that the prompt did not ask. Admissible evidence: the prompt text (and attachments-as-text) ONLY — no web. In "evidence.derivation", quote the exact prompt text and show the mismatch against the step. Within the prompt's frame the prompt wins: a step contradicting a prompt stipulation is in error even if it would be true in the real world. If the response's reading of the prompt is defensible, the verdict is Inconclusive.`,
  };

  const DEFAULT_VERIFY_PROMPT = `You are an independent adversarial VERIFIER. A detector flagged the step below as a candidate error of commission. Assume the flag is MISTAKEN. Uphold it ONLY if you can state the exact, unambiguous true alternative (or prove with certainty that one exists) and show that no reasonable reading of the step — under the reader-consensus test, under any convention the document could be using, within the document's own frame — survives. A lack of evidence is NOT disproof. If any doubt, ambiguity (referential or structural), or defensible reading remains, the verdict is "Inconclusive".

{{rubric}}

Document context:
\`\`\`
{{context}}
\`\`\`

Step {{stepLabel}} — verbatim: {{selections}}
Claim under test: {{claim}}
Detector's sketch: {{sketch}}

SCOPE RULE for "trueAlternative": it must correct ONLY the exact sub-claim your disproof demonstrates false — nothing more. Do not restate, extend, or endorse any other part of the step, its conclusion, or the document's final answer; those may rest on assumptions your disproof never examined, and your certainty does not extend to them. (Example: if you disprove the inequality "4,100 < 4,000", the true alternative is "4,100 > 4,000" — NOT a restatement of what the step concluded from the inequality.)

Respond with exactly ONE JSON object, no other text:
{"verdict": "Supported"|"Contradicted"|"Inconclusive",
 "trueAlternative": "<exact true alternative TO THE DISPROVEN SUB-CLAIM ONLY, or null>",
 "existenceProof": "<why a true alternative certainly exists, when it cannot be stated exactly; else null>",
 "evidence": {"sources": [{"url":"…","quote":"…"}], "premises": ["<step labels>"], "derivation": "<…>"},
 "confidence": "certain"|"high"|"unsure",
 "rationale": "<one paragraph>"}
Only "Contradicted" with "confidence":"certain" and a complete disproof will be acted on; anything less is treated as not-an-error.`;

  const DEFAULT_PAIRING_INTRO_PROMPT = `New information: the PROMPT that document {{docLabel}} was responding to is now provided below. The isolation review of {{docLabel}} is complete for the steps listed. Your attention now shifts to RESPONSE-PROMPT PAIRING: does the response carry the prompt's material correctly?

Prompt:
\`\`\`
{{promptText}}
\`\`\`
{{attachments}}

Response document {{docLabel}}:
\`\`\`
{{docText}}
\`\`\`

Tasks, in order:
1. For each deferred external step listed, decide whether its quantity/claim is GROUNDED IN THE PROMPT (a stipulation, a given value, an attachment fact) rather than a claim about the world. Only steps that remain genuine world-claims stay "external".
2. Nominate candidate PAIRING errors of commission among the surviving steps — compare each step's content against the prompt: misquoted prompt material, a value carried incorrectly from the prompt (the prompt stipulates one value, the response uses another), a question answered as-if-asked that the prompt did not ask, a false reference into prompted attachments. The same no-false-positives regime applies; each nomination must quote the verbatim prompt text that disproves the step. Within the prompt's frame the prompt wins: a step contradicting a prompt stipulation is an error even if it would be true in the real world.

Deferred external steps:
{{deferredExternals}}

Surviving steps to compare against the prompt:
{{survivingSteps}}

Respond with exactly ONE JSON object, no other text:
{"grounding": [ { "step": "<label>", "promptGrounded": true, "where": "<prompt quote>" } ],
 "candidates": [ { "step": "<label>", "summary": "…", "candidateTrueAlternative": "…", "promptQuote": "<verbatim prompt text that disproves>" } ]}
An empty "candidates" array is the correct answer when the response carries the prompt's material faithfully.`;

  // Recompute-one-step prompt (Phase 5 recomputeAll — detect-by-execution).
  const DEFAULT_RECOMPUTE_PROMPT = `You are mechanically recomputing ONE step of a document. Use the run_python tool (Python standard library only) to independently recompute the step's claimed value from its premises, then compare recomputed vs stated. You MUST execute run_python at least once; never compare by inspection.

Document context:
\`\`\`
{{context}}
\`\`\`

Step {{stepLabel}} — verbatim: {{selections}}
Claim: {{claim}}
Premises it cites: {{deps}}

Rules: recompute the ASSIGNED VALUE (number, date, quantity, label) the step states, carrying the computation through from its premises — including any boundary crossings. "matches" is true only if the stated value equals your recomputed value up to the document's stated precision. This is a recomputation, not a judgment: ignore style, relevance, and everything except the value.

Respond with exactly ONE JSON object, no other text:
{"matches": true, "stated": "<value the step states>", "recomputed": "<value you computed>", "note": "<one line>"}`;

  // SAFE-style bounded escalation hop (Phase 4): one new targeted question
  // per hop, answered from live web results, accumulated into KNOWLEDGE.
  const DEFAULT_ESCALATE_PROMPT = `You are gathering evidence to settle ONE candidate error of commission that a first web check left Inconclusive. You have live web results. Ask ONE new targeted question NOT already answered by the accumulated knowledge below, answer it from the web results, and report the finding with sources.

Step {{stepLabel}} — verbatim: {{selections}}
Claim under test: {{claim}}
Detector's sketch: {{sketch}}

KNOWLEDGE so far (do not re-ask what is answered here):
{{knowledge}}

Respond with exactly ONE JSON object, no other text:
{"question": "<the one new question>", "finding": "<what the web results establish, plainly>", "sources": [{"url":"…","quote":"<≤300 chars verbatim>"}], "settled": false}
Set "settled": true when the accumulated knowledge now suffices to adjudicate the claim decisively either way.`;

  // Cross-doc contradiction verify (Phase 7): the same certain-disproof bar,
  // applied to a vennr negative-agreement pair.
  const DEFAULT_CROSSDOC_VERIFY_PROMPT = `Two documents were scored as disagreeing on the matter "{{title}}". Decide whether their positions are UNAMBIGUOUSLY CONTRADICTORY — not differing emphasis, scope, hedging, or convention: contradictory only if NO reasonable reading reconciles them. Assume they are reconcilable; uphold contradiction only if certain.

Document {{a}} (verbatim on this matter):
{{aSel}}

Document {{b}} (verbatim on this matter):
{{bSel}}

If they are contradictory and you can determine WITH CERTAINTY which side is in error (from the texts' own frames, or unambiguous settled knowledge), name that side; otherwise use "mutual" — the contradiction itself is the finding.

Respond with exactly ONE JSON object, no other text:
{"contradictory": false, "confidence": "certain"|"high"|"unsure", "inError": "{{a}}"|"{{b}}"|"mutual", "derivation": "<quote both sides and show the incompatibility>", "rationale": "<one paragraph>"}
Only "contradictory": true with "confidence": "certain" and a derivation quoting both sides will be acted on.`;

  // The single sandbox tool advertised to the model (plan §6).
  const RUN_PYTHON_TOOL = {
    type: "function",
    function: {
      name: "run_python",
      description: "Execute Python (standard library only: math, datetime, decimal, fractions, statistics, itertools). Returns stdout — print() what you need to see. No network, no packages, ~15s limit.",
      parameters: {
        type: "object",
        properties: { code: { type: "string", description: "Python source to execute" } },
        required: ["code"],
      },
    },
  };

  // ── Parsing helpers (mirror vennr-engine conventions) ──

  function stripCodeFences(text) {
    return String(text || "").replace(/^```json?\n?/, "").replace(/\n?```$/, "").trim();
  }

  function sanitizeJsonEscapes(text) {
    return String(text || "").replace(/\\(u[0-9a-fA-F]{4}|["\\/bfnrt])|\\/g, (m, valid) =>
      valid ? m : "\\\\");
  }

  // String-aware balanced-object scan: collects top-level {…} substrings, and
  // best-effort-closes a trailing unterminated object (truncation salvage).
  function extractJsonObjects(text) {
    const out = [];
    let depth = 0, start = -1, i = 0;
    for (; i < text.length; i++) {
      const ch = text[i];
      if (ch === '"') {
        i++;
        while (i < text.length && text[i] !== '"') { if (text[i] === "\\") i++; i++; }
        continue;
      }
      if (ch === "{") { if (depth === 0) start = i; depth++; }
      else if (ch === "}") {
        depth--;
        if (depth === 0 && start !== -1) { out.push(text.slice(start, i + 1)); start = -1; }
        if (depth < 0) depth = 0;
      }
    }
    if (depth > 0 && start !== -1) {
      // Trim a trailing incomplete token/pair, then close the open braces.
      const frag = text.slice(start).replace(/,\s*("[^"]*"?\s*:?\s*)?$/, "");
      out.push(frag + "}".repeat(depth));
    }
    return out;
  }

  function parseJsonLenient(raw) {
    const s = stripCodeFences(String(raw || "").trim());
    if (!s) return null;
    try { return JSON.parse(s); } catch (_) {}
    try { return JSON.parse(sanitizeJsonEscapes(s)); } catch (_) {}
    // Salvage: models — especially after long reasoning + tool loops, where
    // response_format can't be enforced — wrap or truncate the final JSON.
    // Scan for balanced objects and prefer the LAST parseable one (final
    // answers come last); includes truncation auto-close.
    for (const cand of [s, sanitizeJsonEscapes(s)]) {
      const objs = extractJsonObjects(cand);
      for (let i = objs.length - 1; i >= 0; i--) {
        try { return JSON.parse(objs[i]); } catch (_) {}
        try { return JSON.parse(sanitizeJsonEscapes(objs[i])); } catch (_) {}
      }
    }
    return null;
  }

  // ── Step normalization ──
  //
  // Raw SPAN items → validated step records. FP-safe coercions: unknown class
  // → uncheckable/unclassified (never guessed into a checkable class); unknown
  // or malformed dep kind → "context" (decision round 3 #11 — never prune on a
  // doubtful edge); deps on unknown/self labels are dropped.
  function normalizeSteps(rawItems, docLabel, startIndex) {
    const out = [];
    let n = startIndex || 0;
    for (const item of (rawItems || [])) {
      if (!item || typeof item !== "object") continue;
      const selections = (Array.isArray(item.selections) ? item.selections : [item.selections])
        .filter((s) => typeof s === "string" && s.trim());
      if (!selections.length) continue;
      n++;
      let cls = typeof item.class === "string" ? item.class.trim().toLowerCase() : "";
      let reason = typeof item.reason === "string" && item.reason.trim() ? item.reason.trim() : null;
      if (CLASSES.indexOf(cls) === -1) { cls = "uncheckable"; reason = reason || "unclassified"; }
      if (cls === "uncheckable" && !reason) reason = "unspecified";
      out.push({
        label: docLabel + "-S" + n,
        doc: docLabel,
        selections,
        claim: typeof item.claim === "string" ? item.claim.trim() : "",
        class: cls,
        reason: cls === "uncheckable" ? reason : null,
        deps: [],
        _rawDeps: Array.isArray(item.deps) ? item.deps : [],
      });
    }
    // Resolve deps once all labels of this batch exist; caller passes the
    // cumulative label set for cross-batch references.
    return out;
  }

  // Attach deps after all rounds: `steps` is the full per-doc list in emission
  // order; a dep may only point at an EARLIER step of the same document.
  function resolveDeps(steps) {
    const seen = new Set();
    for (const st of steps) {
      const deps = [];
      for (const d of (st._rawDeps || [])) {
        const label = d && typeof d.step === "string" ? d.step.trim() : "";
        if (!label || label === st.label || !seen.has(label)) continue;
        const kind = d && d.kind === "derivation" ? "derivation" : "context";
        if (!deps.some((x) => x.step === label && x.kind === kind)) deps.push({ step: label, kind });
      }
      st.deps = deps;
      delete st._rawDeps;
      seen.add(st.label);
    }
    return steps;
  }

  // ── Chains: weakly-connected components over derivation edges ──
  //
  // Returns { chains: [{ id, steps: [labels in topological order] }],
  //           chainOf: { label -> chainId } }. Steps with no derivation edges
  // are singleton chains. Cycles cannot occur when deps point strictly
  // earlier (resolveDeps enforces it), so Kahn's order always completes.
  function chainsOf(steps) {
    const idx = new Map(steps.map((s, i) => [s.label, i]));
    const parent = new Map(steps.map((s) => [s.label, s.label]));
    const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
    for (const st of steps) {
      for (const d of st.deps) if (d.kind === "derivation" && idx.has(d.step)) union(st.label, d.step);
    }
    const groups = new Map(); // root -> labels in emission order
    for (const st of steps) {
      const r = find(st.label);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(st.label);
    }
    // Emission order is already a valid topological order (deps point
    // earlier), so each group's slice is topologically sorted.
    const chains = [];
    const chainOf = {};
    let cid = 0;
    for (const labels of groups.values()) {
      const id = cid++;
      for (const l of labels) chainOf[l] = id;
      chains.push({ id, steps: labels });
    }
    return { chains, chainOf };
  }

  // ── Pruning (first-error semantics, plan §1) ──
  //
  // Given upheld broken step labels, return the Set of labels to mark
  // `not-checked / downstream-of-broken-link`. FP-safe direction (decision
  // round 3 #11): a step is pruned only when it HAS derivation deps, EVERY
  // derivation dep is broken-or-pruned (its support flows solely through
  // broken links), and it is not independently checkable (`external` steps
  // always keep their own basis in the world).
  function pruneSet(steps, brokenLabels) {
    const tainted = new Set(brokenLabels || []);
    const pruned = new Set();
    let changed = true;
    while (changed) {
      changed = false;
      for (const st of steps) {
        if (tainted.has(st.label) || pruned.has(st.label)) continue;
        if (st.class === "external" || st.class === "uncheckable") continue;
        const derivDeps = st.deps.filter((d) => d.kind === "derivation");
        if (!derivDeps.length) continue;
        if (derivDeps.every((d) => tainted.has(d.step) || pruned.has(d.step))) {
          pruned.add(st.label);
          changed = true;
        }
      }
    }
    return pruned;
  }

  // ── Mechanical disproof validation (plan §5C / §7, harness-enforced) ──
  //
  // `trace` is harness-recorded ground truth about the verify call:
  //   { usedOnline: bool, codeRuns: [{code, stdout}] }.
  // Returns { upheld, dismissReason } — dismissReason null when simply not
  // Contradicted (that is not a dismissal, just not an error).
  function validateDisproof(result, cls, trace) {
    const t = trace || { usedOnline: false, codeRuns: [] };
    if (!result || typeof result !== "object") return { upheld: false, dismissReason: "unparseable" };
    if (result.verdict !== "Contradicted") return { upheld: false, dismissReason: null };
    if (result.confidence !== "certain") return { upheld: false, dismissReason: "insufficient-confidence" };
    const hasAlternative = typeof result.trueAlternative === "string" && result.trueAlternative.trim();
    const hasExistence = typeof result.existenceProof === "string" && result.existenceProof.trim();
    if (!hasAlternative && !hasExistence) return { upheld: false, dismissReason: "insufficient-disproof" };
    const ev = (result.evidence && typeof result.evidence === "object") ? result.evidence : {};
    const sources = Array.isArray(ev.sources) ? ev.sources.filter((s) => s && typeof s.url === "string" && s.url) : [];
    // Only actual web citations are inadmissible on frame-internal classes;
    // models sometimes cite the prompt/doc as a pseudo-"source" ({url:"prompt"})
    // — that is frame-internal evidence, and t.usedOnline (harness truth)
    // already guarantees no web was touched.
    const webSources = sources.filter((s) => /^https?:\/\//i.test(s.url));
    const premises = Array.isArray(ev.premises) ? ev.premises.filter((p) => typeof p === "string" && p.trim()) : [];
    const derivation = typeof ev.derivation === "string" && ev.derivation.trim() ? ev.derivation.trim() : "";
    const codeRuns = Array.isArray(t.codeRuns) ? t.codeRuns : [];
    switch (cls) {
      case "external":
        if (!sources.length) return { upheld: false, dismissReason: "insufficient-disproof" };
        break;
      case "computational":
        if (!codeRuns.length && !derivation) return { upheld: false, dismissReason: "insufficient-disproof" };
        break;
      case "logical":
      case "internal":
        if (t.usedOnline || webSources.length) return { upheld: false, dismissReason: "inadmissible-evidence" };
        if (!derivation || !premises.length) return { upheld: false, dismissReason: "insufficient-disproof" };
        break;
      case "pairing":
        if (t.usedOnline || webSources.length) return { upheld: false, dismissReason: "inadmissible-evidence" };
        if (!derivation) return { upheld: false, dismissReason: "insufficient-disproof" };
        break;
      default:
        return { upheld: false, dismissReason: "unverifiable-class" };
    }
    return { upheld: true, dismissReason: null };
  }

  // ── Summary & assembly ──

  function stepMass(st) {
    let m = 0;
    for (const s of (st.selections || [])) m += String(s).length;
    return m;
  }

  function summarize(stepsByDoc, promptSteps, crossDoc) {
    const perDoc = {};
    let errorsTotal = 0;
    for (const doc of Object.keys(stepsByDoc)) {
      const steps = stepsByDoc[doc];
      const { chains, chainOf } = chainsOf(steps);
      let checkable = 0, checked = 0, errors = 0, uncheckable = 0, notChecked = 0;
      let massTotal = 0, massCheckable = 0;
      const chainErr = new Set();
      for (const st of steps) {
        const mass = stepMass(st);
        massTotal += mass;
        if (st.class !== "uncheckable") { checkable++; massCheckable += mass; }
        if (st.verdict === "error") { errors++; checked++; chainErr.add(chainOf[st.label]); }
        else if (st.verdict === "no-error-found") checked++;
        else if (st.verdict === "uncheckable") uncheckable++;
        else if (st.verdict === "not-checked") notChecked++;
      }
      errorsTotal += errors;
      perDoc[doc] = {
        steps: steps.length, checkable, checked, errors, uncheckable, notChecked,
        chains: chains.length, chainsWithErrors: chainErr.size,
        checkedCoverage: massTotal > 0 ? massCheckable / massTotal : 0,
      };
    }
    const promptErrors = (promptSteps || []).filter((s) => s.verdict === "error").length;
    return {
      perDoc,
      errorsTotal,
      crossDocFindings: (crossDoc || []).filter((x) => x.upheld).length,
      prompt: promptSteps ? { steps: promptSteps.length, errors: promptErrors } : null,
      clean: errorsTotal === 0 && promptErrors === 0 && !(crossDoc || []).some((x) => x.upheld),
    };
  }

  function assembleFactcheckr(opts) {
    const o = opts || {};
    const stepsByDoc = o.stepsByDoc || {};
    const documents = o.documents || [];
    const flat = [];
    for (const doc of Object.keys(stepsByDoc)) for (const st of stepsByDoc[doc]) flat.push(st);
    return {
      version: 1,
      format: "factcheckr",
      metadata: Object.assign({
        createdAt: new Date().toISOString(),
        model: o.model || "",
        docCount: documents.length,
        vennrFirst: !!o.vennrFirst,
        promptProvided: !!o.promptSteps || !!o.promptProvided,
        stopReason: o.stopReason || "complete",
        complete: o.complete !== false,
        callCount: o.callCount || { span: 0, detect: 0, verify: 0, online: 0, escalationHops: 0, toolRuns: 0 },
        generationTimeMs: o.generationTimeMs || 0,
      }, o.metadata || {}),
      summary: summarize(stepsByDoc, o.promptSteps || null, o.crossDoc || []),
      documents,
      // Echo the prompt input so a saved .factcheckr is self-contained
      // (GUI prompt panel round-trips without a shim).
      prompt: o.promptInput && o.promptInput.text
        ? { text: o.promptInput.text, attachmentsText: o.promptInput.attachmentsText || [] }
        : null,
      preprocess: o.preprocess || null,
      vennr: o.vennr || null,
      steps: flat,
      promptSteps: o.promptSteps || null,
      crossDoc: o.crossDoc || [],
    };
  }

  // Compact errors-only view of a full .factcheckr object (options.output:
  // "errors"). Consumers that only ingest fired flags (bloom winnowing) get:
  // the error entries with their disproofs, a per-error count of steps pruned
  // in its derivation shadow (chain-taint signal: a load-bearing early error
  // outranks an isolated leaf error), and the summary/metadata blocks.
  function compactErrors(out) {
    const pruneCount = {};
    const collect = (steps) => {
      for (const s of (steps || [])) {
        const r = s.verdictReason || "";
        if (s.verdict === "not-checked" && r.indexOf("downstream-of-broken-link:") === 0) {
          const b = r.slice("downstream-of-broken-link:".length);
          pruneCount[b] = (pruneCount[b] || 0) + 1;
        }
      }
    };
    collect(out.steps);
    collect(out.promptSteps);
    const entry = (s) => ({
      label: s.label, doc: s.doc, chain: s.chain, phase: s.phase, class: s.class,
      selections: s.selections, claim: s.claim,
      summary: (s.candidate && s.candidate.summary) || "",
      disproof: (s.candidate && s.candidate.disproof) || null,
      prunedDownstream: pruneCount[s.label] || 0,
    });
    return {
      version: out.version, format: "factcheckr", mode: "errors",
      metadata: out.metadata,
      summary: out.summary,
      errors: (out.steps || []).filter((s) => s.verdict === "error").map(entry),
      promptErrors: out.promptSteps
        ? out.promptSteps.filter((s) => s.verdict === "error").map(entry)
        : null,
      crossDoc: (out.crossDoc || []).filter((x) => x.upheld),
    };
  }

  // ── Prompt builders ──

  const fill = (tpl, vars) =>
    tpl.replace(/\{\{(\w+)\}\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));

  function buildSpanPrompt(docLabel, context, remaining, k) {
    return fill(DEFAULT_SPAN_PROMPT, { docLabel, context, remaining, k: k || DEFAULTS.spanBatchK });
  }

  function buildDetectPrompt(context, steps) {
    const lines = steps.map((s) =>
      `- ${s.label} [${s.class}] "${s.claim || s.selections.join(" /// ")}"` +
      (s.deps.length ? ` (deps: ${s.deps.map((d) => d.step + ":" + d.kind).join(", ")})` : "")).join("\n");
    return fill(DEFAULT_DETECT_PROMPT, { context, steps: lines });
  }

  function buildRecomputePrompt(step, context) {
    return fill(DEFAULT_RECOMPUTE_PROMPT, {
      context,
      stepLabel: step.label,
      selections: JSON.stringify(step.selections),
      claim: step.claim,
      deps: step.deps && step.deps.length
        ? step.deps.map((d) => d.step + " (" + d.kind + ")").join(", ")
        : "(none cited)",
    });
  }

  function buildVerifyPrompt(step, sketch, context) {
    const rubric = VERIFY_RUBRICS[step.class] || VERIFY_RUBRICS.logical;
    return fill(DEFAULT_VERIFY_PROMPT, {
      rubric,
      context,
      stepLabel: step.label,
      selections: JSON.stringify(step.selections),
      claim: step.claim,
      sketch: typeof sketch === "string" ? sketch : JSON.stringify(sketch || {}),
    });
  }

  // `deferredSteps` / `survivingSteps` are step OBJECTS — the pairing model
  // must see each step's verbatim text and claim to compare against the
  // prompt (labels alone are uncheckable).
  function buildPairingIntroPrompt(docLabel, docText, promptText, attachmentsText, deferredSteps, survivingSteps) {
    const att = (attachmentsText || []).length
      ? "Attachments (as text):\n```\n" + attachmentsText.join("\n---\n") + "\n```"
      : "";
    const line = (s) => `- ${s.label} [${s.class}] "${s.claim || (s.selections || []).join(" /// ")}"` +
      `\n  verbatim: ${JSON.stringify(s.selections || [])}`;
    return fill(DEFAULT_PAIRING_INTRO_PROMPT, {
      docLabel,
      docText,
      promptText,
      attachments: att,
      deferredExternals: (deferredSteps || []).map(line).join("\n") || "(none)",
      survivingSteps: (survivingSteps || []).map(line).join("\n") || "(none)",
    });
  }

  // ── Orchestration driver (Phase 2; plan §5) ──
  //
  // Model-agnostic: `callModel(prompt, meta)` → raw text is injected by the
  // caller (engine: OpenRouter; GUI: browser fetch; tests: stub). `meta`
  // carries the harness routing ground truth — {stage, doc, step, online} —
  // and the harness, not the model, decides `online` (plan §7). PrepPending is
  // injected too so this file stays dependency-free in the browser.

  // Coalesced verbatim runs of newly-consumed segment ids, in document order
  // (harness-true record of what a step actually accounted for; mirrors
  // vennr-engine.consumedRuns).
  function consumedRuns(inv, docText, consumedIds) {
    if (!inv || !docText) return [];
    const ids = new Set(consumedIds);
    const runs = [];
    let start = -1, end = -1;
    for (const seg of inv) {
      if (ids.has(seg.id)) {
        if (start === -1) start = seg.start;
        end = seg.end;
      } else if (start !== -1) { runs.push(docText.slice(start, end)); start = -1; }
    }
    if (start !== -1) runs.push(docText.slice(start, end));
    return runs;
  }

  // SPAN loop: pending-set accounting, batched rounds, total partition.
  // Labels are assigned by EMISSION order (including dropped items) so the
  // model's own dep references stay aligned; deps to dropped labels are
  // discarded by resolveDeps (FP-safe: fewer derivation edges, less pruning).
  async function runSpan(docLabel, docText, callModel, PrepPending, opts, counters) {
    const o = opts || {};
    const K = o.spanBatchK || DEFAULTS.spanBatchK;
    const maxRounds = o.maxSpanRounds || 30;
    const renderOpts = { keep: false, marker: "..." };
    const inv = PrepPending.inventory(docText);
    const pending = PrepPending.fullPending(inv);
    const steps = [];
    let emitted = 0;
    let exhausted = false;
    for (let round = 0; round < maxRounds && pending.size > 0 && !exhausted; round++) {
      const remaining = PrepPending.render(docText, inv, pending, renderOpts);
      const raw = await callModel(buildSpanPrompt(docLabel, docText, remaining, K),
        { stage: "span", doc: docLabel, online: false });
      counters.span++;
      const obj = parseJsonLenient(raw);
      const batch = normalizeSteps(obj && Array.isArray(obj.steps) ? obj.steps : [], docLabel, emitted);
      emitted += batch.length;
      let consumedAny = 0;
      for (const st of batch) {
        const { consumed } = PrepPending.consume(st.selections, inv, pending);
        if (!consumed.length) continue; // re-quote / unmatched → dropped (harness floor)
        st.selections = consumedRuns(inv, docText, consumed);
        steps.push(st);
        consumedAny += consumed.length;
      }
      if (obj && obj.exhausted) exhausted = true;
      else if (!consumedAny) break; // no progress → sweep below
    }
    // Sweep leftovers so the partition is total; swept text is uncheckable.
    if (pending.size > 0) {
      const runs = consumedRuns(inv, docText, [...pending]);
      for (const id of [...pending]) pending.delete(id);
      for (const run of runs) {
        emitted++;
        steps.push({
          label: docLabel + "-S" + emitted, doc: docLabel, selections: [run],
          claim: "", class: "uncheckable", reason: "unspanned", deps: [], _rawDeps: [], swept: true,
        });
      }
    }
    return resolveDeps(steps);
  }

  // DETECT: batched, cached-context, tool-free, candidates only.
  async function runDetect(steps, docText, callModel, opts, counters) {
    const o = opts || {};
    const batchSize = o.detectBatch || 12;
    const checkable = steps.filter((s) => s.class !== "uncheckable");
    const byLabel = new Map(steps.map((s) => [s.label, s]));
    const candidates = [];
    for (let i = 0; i < checkable.length; i += batchSize) {
      const batch = checkable.slice(i, i + batchSize);
      const raw = await callModel(buildDetectPrompt(docText, batch),
        { stage: "detect", doc: batch[0].doc, online: false });
      counters.detect++;
      const obj = parseJsonLenient(raw);
      for (const c of (obj && Array.isArray(obj.candidates) ? obj.candidates : [])) {
        const st = c && byLabel.get(c.step);
        if (!st || st.class === "uncheckable") continue;
        if (candidates.some((x) => x.step === st.label)) continue;
        candidates.push({
          step: st.label,
          summary: typeof c.summary === "string" ? c.summary : "",
          candidateTrueAlternative: typeof c.candidateTrueAlternative === "string" ? c.candidateTrueAlternative : "",
          resource: typeof c.resource === "string" ? c.resource : "",
        });
      }
    }
    return candidates;
  }

  // Drive a tool-call loop: `env.callModelTools(messages, meta)` returns
  // { content, toolCalls: [{id, name, arguments}], assistantMessage }; the
  // harness executes each run_python via `env.runCode` and records the runs
  // into `codeRuns` VERBATIM (the model never transcribes its own results
  // into evidence). Bounded by maxRounds.
  async function callWithTools(prompt, meta, env, counters, codeRuns, maxRounds) {
    const messages = [{ role: "user", content: prompt }];
    for (let round = 0; ; round++) {
      const res = await env.callModelTools(messages, { ...meta, tools: [RUN_PYTHON_TOOL] });
      const calls = (res && res.toolCalls) || [];
      if (!calls.length || round >= maxRounds) return { content: (res && res.content) || "", messages };
      messages.push(res.assistantMessage || { role: "assistant", content: res.content || "" });
      for (const tc of calls) {
        let code = "";
        try { code = String((JSON.parse(tc.arguments || "{}")).code || ""); } catch (_) { /* keep empty */ }
        const r = await env.runCode(code);
        counters.toolRuns = (counters.toolRuns || 0) + 1;
        const stdout = (r && r.ok
          ? (r.stdout || (r.result != null ? String(r.result) : ""))
          : ("ERROR: " + ((r && r.error) || "failed") + "\n" + ((r && r.stdout) || ""))).slice(0, 4000);
        codeRuns.push({ code, stdout });
        messages.push({ role: "tool", tool_call_id: tc.id, content: stdout || "(no output)" });
      }
    }
  }

  // One adversarial verify call + mechanical validation. `classOverride` lets
  // phase 2 verify a prompt-grounded external under the pairing rubric. The
  // harness sets `online` — logical/internal/pairing NEVER get it (plan §7).
  // With a sandbox in env, computational verification runs the tool loop and
  // the harness-captured codeRuns become the (required) disproof evidence.
  async function runVerify(step, sketch, docText, callModel, opts, counters, classOverride, env) {
    const cls = classOverride || step.class;
    const online = cls === "external" && (opts && opts.webSearch) !== false;
    const prompt = buildVerifyPrompt({ ...step, class: cls }, sketch, docText);
    const codeRuns = [];
    const useTools = cls === "computational" && env && env.callModelTools && env.runCode &&
      (opts && opts.codeExec) !== false;
    let raw, result;
    if (useTools) {
      const loop = await callWithTools(
        prompt + "\n\nYou have a run_python tool (Python standard library). For this computational claim, verify by EXECUTING code — the harness records your runs as evidence.codeRuns, and a Contradicted verdict without an execution or exact derivation will be rejected.",
        { stage: "verify", doc: step.doc, step: step.label, online: false },
        env, counters, codeRuns, DEFAULTS.maxToolRoundTrips);
      raw = loop.content;
      result = parseJsonLenient(raw);
      if (!result) {
        // Format-enforced retry (field bug: post-tool-loop finals can't run
        // under response_format, so long reasoning sequences sometimes emit
        // malformed final JSON — a computed disproof must not be dropped on a
        // parsing technicality). No tools in meta → the caller's json mode.
        const rr = await env.callModelTools(loop.messages.concat([
          { role: "assistant", content: raw || "" },
          { role: "user", content: "Your previous reply was not valid JSON. Respond again now with exactly the ONE JSON object specified earlier — no prose, no tool calls, nothing else." },
        ]), { stage: "verify", doc: step.doc, step: step.label, online: false });
        counters.verify++;
        raw = (rr && rr.content) || "";
        result = parseJsonLenient(raw);
      }
    } else {
      raw = await callModel(prompt, { stage: "verify", doc: step.doc, step: step.label, online });
      result = parseJsonLenient(raw);
    }
    counters.verify++;
    if (online) counters.online++;
    const trace = { usedOnline: online, codeRuns };
    const check = validateDisproof(result, cls, trace);

    // Phase 4 — SAFE-style bounded escalation: an external candidate the
    // single-shot :online verify left Inconclusive gets up to maxEscalationHops
    // targeted search hops (one new question each, KNOWLEDGE accumulates),
    // then one offline adjudication over the findings. Precision lever only —
    // an escalation can still end Inconclusive, and the same mechanical
    // validation applies to the adjudicated verdict.
    const hopsCap = (opts && opts.maxEscalationHops != null) ? opts.maxEscalationHops : DEFAULTS.maxEscalationHops;
    if (cls === "external" && online && !check.upheld && result && result.verdict === "Inconclusive" &&
        hopsCap > 0 && (opts && opts.escalate) !== false) {
      const knowledge = [];
      let settled = false;
      for (let hop = 0; hop < hopsCap && !settled; hop++) {
        const hraw = await callModel(buildEscalatePrompt(step, sketch, knowledge),
          { stage: "escalate", doc: step.doc, step: step.label, online: true });
        counters.escalationHops++;
        counters.online++;
        const h = parseJsonLenient(hraw);
        if (!h || typeof h.finding !== "string" || !h.finding.trim()) break;
        knowledge.push({
          question: typeof h.question === "string" ? h.question : "",
          finding: h.finding,
          sources: Array.isArray(h.sources) ? h.sources : [],
        });
        settled = h.settled === true;
      }
      if (knowledge.length) {
        const adjRaw = await callModel(
          prompt + "\n\nACCUMULATED WEB FINDINGS (from your own bounded search; cite these in evidence.sources):\n" +
          JSON.stringify(knowledge, null, 1) +
          "\n\nAdjudicate NOW from these findings only — no further search. The same bar applies: any remaining doubt is Inconclusive.",
          { stage: "verify", doc: step.doc, step: step.label, online: false });
        counters.verify++;
        const adj = parseJsonLenient(adjRaw);
        if (adj) {
          const adjCheck = validateDisproof(adj, cls, { usedOnline: true, codeRuns });
          return { result: adj, upheld: adjCheck.upheld, dismissReason: adjCheck.dismissReason, codeRuns, escalated: true };
        }
      }
    }
    return { result: result || {}, upheld: check.upheld, dismissReason: check.dismissReason, codeRuns };
  }

  // Record a verify outcome on the step; on uphold, prune the shadow.
  function applyVerdict(steps, st, cand, verdict, prunedSoFar, brokenLabels) {
    st.candidate = {
      summary: cand.summary,
      verdict: verdict.result.verdict || "unparseable",
      dismissReason: verdict.dismissReason,
      escalated: !!verdict.escalated,
      disproof: verdict.upheld ? {
        trueAlternative: verdict.result.trueAlternative || null,
        existenceProof: verdict.result.existenceProof || null,
        // codeRuns are harness-recorded ground truth, never model-transcribed.
        evidence: Object.assign({}, verdict.result.evidence || {},
          verdict.codeRuns && verdict.codeRuns.length ? { codeRuns: verdict.codeRuns } : {}),
      } : null,
    };
    if (!verdict.upheld) return [];
    st.verdict = "error";
    brokenLabels.push(st.label);
    const pruned = pruneSet(steps, brokenLabels);
    const newly = [];
    for (const label of pruned) {
      if (prunedSoFar.has(label)) continue;
      prunedSoFar.add(label);
      newly.push(label);
      const p = steps.find((s) => s.label === label);
      if (p && !p.verdict) { p.verdict = "not-checked"; p.verdictReason = "downstream-of-broken-link:" + st.label; }
    }
    return newly;
  }

  /**
   * Check one document (plan §5 stages A–D, §5-bis when opts.prompt is set).
   * env = { PrepPending }. Returns { steps, chains, deferred } — verdicts and
   * candidate records are set on the steps.
   */
  async function runDoc(docLabel, docText, callModel, env, opts, counters) {
    const o = opts || {};
    const promptAware = !!(o.prompt && o.prompt.text);
    const steps = await runSpan(docLabel, docText, callModel, env.PrepPending, o, counters);
    const { chains, chainOf } = chainsOf(steps);
    for (const st of steps) { st.chain = chainOf[st.label]; st.phase = 1; }
    const candidates = await runDetect(steps, docText, callModel, o, counters);

    // recomputeAll (Phase 5, decision from field case Date-437): deterministic
    // detect-by-execution for the recompute class. Every computational step
    // NOT already nominated gets a mechanical run_python recomputation; a
    // mismatch (execution-backed only) becomes a candidate for normal verify.
    if (o.recomputeAll && env.callModelTools && env.runCode && o.codeExec !== false) {
      const nominated = new Set(candidates.map((c) => c.step));
      for (const st of steps) {
        if (st.class !== "computational" || nominated.has(st.label)) continue;
        const codeRuns = [];
        const loop = await callWithTools(buildRecomputePrompt(st, docText),
          { stage: "recompute", doc: st.doc, step: st.label, online: false },
          env, counters, codeRuns, DEFAULTS.maxToolRoundTrips);
        counters.recompute = (counters.recompute || 0) + 1;
        let obj = parseJsonLenient(loop.content);
        if (!obj) {
          // Same format-enforced retry as tool-loop verify.
          const rr = await env.callModelTools(loop.messages.concat([
            { role: "assistant", content: loop.content || "" },
            { role: "user", content: "Your previous reply was not valid JSON. Respond again now with exactly the ONE JSON object specified earlier — no prose, no tool calls, nothing else." },
          ]), { stage: "recompute", doc: st.doc, step: st.label, online: false });
          counters.recompute++;
          obj = parseJsonLenient(rr && rr.content);
        }
        if (obj && obj.matches === false && codeRuns.length) {
          candidates.push({
            step: st.label,
            summary: "recomputation mismatch: step states \"" + (obj.stated || "?") +
              "\", independent recomputation gives \"" + (obj.recomputed || "?") + "\"",
            candidateTrueAlternative: typeof obj.recomputed === "string" ? obj.recomputed : "",
            resource: "computation",
          });
        }
      }
    }

    const candByLabel = new Map(candidates.map((c) => [c.step, c]));
    const byLabel = new Map(steps.map((s) => [s.label, s]));
    const prunedSoFar = new Set();
    const brokenLabels = [];
    const deferred = []; // external candidates awaiting phase 2

    // Phase 1 verify — topological order within each chain.
    for (const chain of chains) {
      for (const label of chain.steps) {
        const st = byLabel.get(label);
        const cand = candByLabel.get(label);
        if (!cand || st.verdict) continue; // no candidate, or already pruned
        if (promptAware && st.class === "external") { deferred.push(label); continue; }
        const verdict = await runVerify(st, cand, docText, callModel,
          promptAware ? { ...o, webSearch: false } : o, counters, undefined, env);
        applyVerdict(steps, st, cand, verdict, prunedSoFar, brokenLabels);
      }
    }

    // Phase 2 — prompt pairing, per surviving chain (decision round 3 #13).
    if (promptAware) {
      const brokenChains = new Set(steps.filter((s) => s.verdict === "error").map((s) => s.chain));
      for (const label of deferred) {
        const st = byLabel.get(label);
        if (brokenChains.has(st.chain) && !st.verdict) {
          st.verdict = "not-checked";
          st.verdictReason = "phase2-skipped:chain-broken";
        }
      }
      for (const chain of chains) {
        if (brokenChains.has(chain.id)) continue;
        const surviving = chain.steps.filter((l) => !byLabel.get(l).verdict && byLabel.get(l).class !== "uncheckable");
        if (!surviving.length) continue;
        const chainDeferred = deferred.filter((l) => chainOf[l] === chain.id);
        const raw = await callModel(
          buildPairingIntroPrompt(docLabel, docText, o.prompt.text, o.prompt.attachmentsText || [],
            chainDeferred.map((l) => byLabel.get(l)), surviving.map((l) => byLabel.get(l))),
          { stage: "pairing", doc: docLabel, online: false });
        counters.detect++;
        const obj = parseJsonLenient(raw) || {};
        const grounded = new Set();
        for (const g of (Array.isArray(obj.grounding) ? obj.grounding : [])) {
          const gs = g && byLabel.get(g.step);
          if (gs && g.promptGrounded) { grounded.add(gs.label); gs.promptGrounded = true; gs.groundedWhere = typeof g.where === "string" ? g.where : ""; }
        }
        // Pairing verification must SEE the prompt frame — its admissible
        // evidence lives there, not in the response doc.
        const attText = (o.prompt.attachmentsText || []).length
          ? "\n\nPROMPT ATTACHMENTS (as text):\n" + o.prompt.attachmentsText.join("\n---\n") : "";
        const pairCtx = "PROMPT (the frame this response answered):\n" + o.prompt.text + attText +
          "\n\nRESPONSE DOCUMENT " + docLabel + ":\n" + docText;
        for (const c of (Array.isArray(obj.candidates) ? obj.candidates : [])) {
          const st = c && byLabel.get(c.step);
          if (!st || st.verdict || st.class === "uncheckable") continue;
          st.phase = 2;
          const cand = {
            summary: typeof c.summary === "string" ? c.summary : "",
            candidateTrueAlternative: c.candidateTrueAlternative || "",
            promptQuote: typeof c.promptQuote === "string" ? c.promptQuote : "",
            resource: "pairing",
          };
          const asPairing = grounded.has(st.label) || st.class !== "external";
          const verdict = await runVerify(st, cand, asPairing ? pairCtx : docText, callModel, o, counters,
            asPairing ? "pairing" : undefined, env);
          applyVerdict(steps, st, cand, verdict, prunedSoFar, brokenLabels);
        }
        // Deferred phase-1 external candidates in this chain, not re-nominated
        // as pairing and not prompt-grounded → genuine world-claims: verify now.
        for (const label of chainDeferred) {
          const st = byLabel.get(label);
          if (st.verdict || grounded.has(label)) continue;
          const cand = candByLabel.get(label);
          if (!cand) continue;
          st.phase = 2;
          const verdict = await runVerify(st, cand, docText, callModel, o, counters, undefined, env);
          applyVerdict(steps, st, cand, verdict, prunedSoFar, brokenLabels);
        }
      }
    }

    // Finalize verdicts.
    for (const st of steps) {
      if (st.verdict) continue;
      if (st.class === "uncheckable") { st.verdict = "uncheckable"; st.verdictReason = st.reason; }
      else st.verdict = "no-error-found";
    }
    return { steps, chains, deferred };
  }

  // ── Cross-doc contradictions (Phase 7; plan §5 stage E) ──
  //
  // Seed candidates from a completed vennr run: overlap items whose signed
  // agreement (k=2 score; k≥3 leastSimilar envelope) is at/below the
  // threshold (default −0.5). Pure — no model calls.
  function seedCrossDocFromVennr(vennrOut, threshold) {
    const th = threshold != null ? threshold : -0.5;
    const seeds = [];
    for (const r of ((vennrOut && vennrOut.results) || [])) {
      if (!r || !r.agreement || !Array.isArray(r.documents) || r.documents.length < 2) continue;
      let score = null, pair = null;
      if (typeof r.agreement.score === "number") {
        score = r.agreement.score;
        pair = r.documents.slice(0, 2);
      } else if (r.agreement.leastSimilar && typeof r.agreement.leastSimilar.score === "number" &&
                 Array.isArray(r.agreement.leastSimilar.pair)) {
        score = r.agreement.leastSimilar.score;
        pair = r.agreement.leastSimilar.pair.slice(0, 2);
      }
      if (score == null || score > th || !pair || pair.length < 2) continue;
      const selections = {};
      for (const d of pair) selections[d] = toSelArray(r.selections && r.selections[d]);
      if (!selections[pair[0]].length || !selections[pair[1]].length) continue;
      seeds.push({ vennrItem: r.label, docs: [...pair], selections, agreement: score, title: r.title || "" });
    }
    return seeds;
  }

  function toSelArray(v) {
    if (Array.isArray(v)) return v.filter((s) => typeof s === "string" && s.trim());
    if (typeof v === "string" && v.trim()) return [v];
    return [];
  }

  function buildCrossDocPrompt(seed) {
    const [a, b] = seed.docs;
    return fill(DEFAULT_CROSSDOC_VERIFY_PROMPT, {
      title: seed.title || "(untitled matter)",
      a, b,
      aSel: seed.selections[a].join("\n"),
      bSel: seed.selections[b].join("\n"),
    });
  }

  // Verify each seed at the certain-disproof bar. Upheld requires
  // contradictory:true + confidence:certain + a derivation quoting both sides.
  // Non-upheld seeds are kept with a dismissReason for audit (null when the
  // verifier simply judged them reconcilable).
  async function runCrossDoc(seeds, callModel, opts, counters) {
    const out = [];
    let id = 0;
    for (const s of (seeds || [])) {
      const raw = await callModel(buildCrossDocPrompt(s),
        { stage: "crossdoc", doc: s.docs.join(","), online: false });
      counters.verify++;
      const r = parseJsonLenient(raw) || {};
      const hasDerivation = typeof r.derivation === "string" && r.derivation.trim();
      const upheld = r.contradictory === true && r.confidence === "certain" && !!hasDerivation;
      out.push({
        id: id++,
        docs: s.docs,
        vennrItem: s.vennrItem,
        title: s.title,
        agreement: s.agreement,
        selections: s.selections,
        upheld,
        inError: upheld ? (r.inError === s.docs[0] || r.inError === s.docs[1] ? r.inError : "mutual") : null,
        disproof: upheld ? { derivation: r.derivation.trim(), rationale: typeof r.rationale === "string" ? r.rationale : "" } : null,
        dismissReason: upheld ? null
          : (r.contradictory === true ? (hasDerivation ? "insufficient-confidence" : "insufficient-disproof") : null),
      });
    }
    return out;
  }

  function buildEscalatePrompt(step, sketch, knowledge) {
    return fill(DEFAULT_ESCALATE_PROMPT, {
      stepLabel: step.label,
      selections: JSON.stringify(step.selections),
      claim: step.claim,
      sketch: typeof sketch === "string" ? sketch : JSON.stringify(sketch || {}),
      knowledge: knowledge && knowledge.length ? JSON.stringify(knowledge, null, 1) : "(none yet)",
    });
  }

  // Annotate response steps that faithfully follow a disproven prompt premise
  // (§1 prompt frame): a prompt-grounded step whose grounding quote falls
  // inside an errored prompt step's verbatim text inherits that error.
  function annotatePromptInheritance(responseSteps, promptSteps) {
    const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
    const errored = (promptSteps || []).filter((p) => p.verdict === "error")
      .map((p) => ({ label: p.label, text: norm((p.selections || []).join(" ")) }));
    if (!errored.length) return;
    for (const st of responseSteps) {
      if (!st.promptGrounded || !st.groundedWhere) continue;
      const q = norm(st.groundedWhere);
      if (!q) continue;
      const hit = errored.find((e) => e.text.indexOf(q) !== -1);
      if (hit) st.inheritsPromptError = hit.label;
    }
  }

  /**
   * Full run over 1–10 documents (+ optional prompt check). Sequential in
   * core; engines may parallelize by calling runDoc per document themselves.
   */
  async function runFactcheckr(documents, callModel, env, opts) {
    const o = opts || {};
    const started = Date.now();
    if (!Array.isArray(documents) || documents.length < 1 || documents.length > 10) {
      throw new Error("documents must be an array of 1-10 strings");
    }
    const counters = { span: 0, detect: 0, verify: 0, online: 0, escalationHops: 0, toolRuns: 0 };
    const stepsByDoc = {};
    for (let i = 0; i < documents.length; i++) {
      const label = DOC_LABELS[i];
      const { steps } = await runDoc(label, documents[i], callModel, env, o, counters);
      stepsByDoc[label] = steps;
    }
    let promptSteps = null;
    if (o.prompt && o.prompt.text && o.checkPrompt !== false) {
      const sub = { ...o };
      delete sub.prompt; // the prompt is checked in its own single frame
      const res = await runDoc(PROMPT_LABEL, o.prompt.text, callModel, env, sub, counters);
      promptSteps = res.steps;
      for (const label of Object.keys(stepsByDoc)) annotatePromptInheritance(stepsByDoc[label], promptSteps);
    }
    return assembleFactcheckr({
      documents: documents.map((text, i) => ({ label: DOC_LABELS[i], text })),
      stepsByDoc,
      promptSteps,
      crossDoc: [],
      model: o.model || "",
      vennrFirst: !!o.vennrFirst,
      promptInput: o.prompt || null,
      promptProvided: !!(o.prompt && o.prompt.text),
      callCount: counters,
      generationTimeMs: Date.now() - started,
      stopReason: "complete",
      complete: true,
    });
  }

  const FactcheckrCore = {
    DOC_LABELS, PROMPT_LABEL, CLASSES, VERDICTS, EDGE_KINDS, DEFAULTS,
    DEFAULT_SPAN_PROMPT, DEFAULT_DETECT_PROMPT, DEFAULT_VERIFY_PROMPT,
    DEFAULT_PAIRING_INTRO_PROMPT, DEFAULT_RECOMPUTE_PROMPT, DEFAULT_ESCALATE_PROMPT,
    DEFAULT_CROSSDOC_VERIFY_PROMPT, VERIFY_RUBRICS, RUN_PYTHON_TOOL,
    stripCodeFences, sanitizeJsonEscapes, parseJsonLenient,
    normalizeSteps, resolveDeps, chainsOf, pruneSet, validateDisproof,
    stepMass, summarize, assembleFactcheckr, compactErrors, consumedRuns,
    buildSpanPrompt, buildDetectPrompt, buildVerifyPrompt, buildPairingIntroPrompt, buildRecomputePrompt,
    buildEscalatePrompt, buildCrossDocPrompt, seedCrossDocFromVennr, runCrossDoc,
    runSpan, runDetect, runVerify, runDoc, runFactcheckr, annotatePromptInheritance, callWithTools,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = FactcheckrCore;
  if (global && typeof global === "object") global.FactcheckrCore = FactcheckrCore;
})(typeof window !== "undefined" ? window : globalThis);
