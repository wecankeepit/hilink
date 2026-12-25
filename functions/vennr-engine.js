/**
 * Vennr engine — pure logic extracted from app.js for server-side use.
 *
 * No DOM, no browser APIs. Takes documents in, returns structured results.
 */

const PrepPending = require("./prep-pending.js");
const PrepRedact = require("./prep-redact.js"); // shared verbatim redaction

const DOC_LABELS = "ABCDEFGHIJ";

const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
const MAX_RETRIES = 3;
const MAX_VENNR_REPROMPTS = 2; // corrective re-prompts per round when the model re-quotes accounted text

// Documents at/under this many characters use their full original text as the
// context channel; longer ones are summarized once. Mirrors public/app.js.
const VENNR_CONTEXT_CHAR_LIMIT = 4000;

// Inputs shorter than this (trimmed) are flagged "trivial" in contentWarning —
// a refusal/error/stub has no subject matter to overlap meaningfully.
const VENNR_TRIVIAL_CHARS = 150;

// When the shorter of two documents is at/under this many chars, skip the
// decompose-and-verbatim-match loop and compare the two whole documents in one
// direct agreement judgment. Rationale: terse inputs (a value, a formula, a
// one-line reference like "NaCl") have too few tokens to decompose into
// multiple subject-matter items, and the snap-to-sentence matcher rejects the
// resulting 1–2 token selections — so the loop drops the model's (correct)
// overlap and whiffs. Mirrors public/app.js.
const VENNR_SHORT_DOC_CHARS = 200;

// Direct whole-document agreement prompt for the short-doc bypass. Placeholders
// {{a}} / {{b}}. Mirrors DEFAULT_VENNR_SHORT_PROMPT in public/app.js.
const DEFAULT_VENNR_SHORT_PROMPT = `You are comparing two short texts — for example, a candidate answer and a reference answer. Decide whether they address the SAME subject matter, and if so, how closely they AGREE.

Text A:
{{a}}

Text B:
{{b}}

### Agreement scale (-1.00 to 1.00, two decimals)
-  1.00  same matter, same position/answer (even if worded differently, e.g. "NaCl" vs "sodium chloride")
- (0,1)  same matter, partially agreeing
-  0.00  same matter, but neutral/orthogonal positions
- (-1,0) same matter, partially conflicting
- -1.00  same matter, directly contradictory answers

If the two texts address ENTIRELY DIFFERENT matters (not comparable), set "sameMatter": false.

Respond with exactly ONE JSON object, no other text:
{"sameMatter": true, "title": "<short neutral label for the shared matter>", "agreement": 0.00, "rationale": "<one sentence>"}`;

// All-short N-doc bypass prompt (3+ documents that are ALL terse). Placeholder
// {{docs}}. Mirrors DEFAULT_VENNR_SHORT_MULTI_PROMPT in public/app.js.
const DEFAULT_VENNR_SHORT_MULTI_PROMPT = `You are comparing several short texts — for example, brief answers to the same question. Judge how much they AGREE on their shared matter.

{{docs}}

On the agreement scale (-1.00 to 1.00: 1 = same position even if worded differently; 0 = same matter but neutral; -1 = directly contradictory), score TWO pairs among the texts: the MOST-similar pair and the LEAST-similar pair. If the texts address ENTIRELY DIFFERENT matters, set "sameMatter": false.

Respond with exactly ONE JSON object, no other text:
{"sameMatter": true, "title": "<short neutral label>", "mostSimilar": {"pair": ["A","B"], "score": 0.00}, "leastSimilar": {"pair": ["A","C"], "score": 0.00}}`;

// One-shot seeding summary prompt for the importance-context channel of long
// documents. Mirrors DEFAULT_VENNER_SUMMARY_PROMPT in public/app.js.
const DEFAULT_VENNER_SUMMARY_PROMPT = `Summarize the following document so a reader can judge the relative importance of its parts without seeing the full text. Preserve its structure and the main matters it addresses, in order. Be faithful and neutral; do not add interpretation. Aim for 8–15 sentences.

Document:
{{document}}

Respond with the summary text only — no preamble, no JSON.`;

// ── Utility functions ──

function stripCodeFences(text) {
  return text.replace(/^```json?\n?/, "").replace(/\n?```$/, "").trim();
}

// LLMs frequently emit LaTeX inside JSON strings with lone backslashes
// (e.g. \mathcal, \dots, \{) which are NOT valid JSON escape sequences.
// Double any backslash that isn't part of a valid escape sequence.
function sanitizeJsonEscapes(text) {
  return text.replace(/\\(u[0-9a-fA-F]{4}|["\\/bfnrt])|\\/g, (m, valid) =>
    valid ? m : "\\\\"
  );
}

function toArray(val) {
  if (Array.isArray(val)) return val;
  if (typeof val === "string" && val) return val.split(" /// ").map((s) => s.trim());
  return ["(unparsed)"];
}

// Coalesced verbatim runs of the given (newly-consumed) segment ids, in
// document order — the harness-true record of what a round actually accounted
// for. Storing this rather than the model's raw selection guarantees no span
// appears in two items (the Venn-partition invariant). Mirrors consumedRuns in
// public/app.js.
function consumedRuns(inv, docText, consumedIds) {
  if (!inv || !docText) return [];
  const ids = new Set(consumedIds);
  const runs = [];
  let start = -1, end = -1;
  for (const seg of inv) {
    if (ids.has(seg.id)) {
      if (start === -1) start = seg.start;
      end = seg.end;
    } else if (start !== -1) {
      runs.push(docText.slice(start, end)); start = -1;
    }
  }
  if (start !== -1) runs.push(docText.slice(start, end));
  return runs;
}

// Normalize a parsed model response into a flat list of item objects. Models
// are told to emit exactly ONE bare object per round, but some (e.g.
// gemini-3.1-flash-lite) wrap results in an envelope like
// {"overlapping_items":[…], "single_document_items":[…]}. Accept that shape —
// and a top-level array, a single object, or a single nested object — so a
// well-formed answer in the "wrong" container isn't silently dropped (which
// read as a total whiff → no-results). Mirrors vennrItemsFromResponse in
// public/app.js.
function itemsFromResponse(obj) {
  if (Array.isArray(obj)) return obj;
  if (!obj || typeof obj !== "object") return [];
  if (obj.documents || obj.selections) return [obj];   // a bare item object
  const out = [];
  for (const v of Object.values(obj)) {
    if (Array.isArray(v)) {
      for (const el of v) if (el && typeof el === "object") out.push(el);
    } else if (v && typeof v === "object" && (v.documents || v.selections || v.exhausted)) {
      out.push(v);
    }
  }
  // Some models emit a top-level `exhausted` flag ALONGSIDE the items in the
  // same envelope (e.g. {"overlapping_items":[…], "exhausted":true} — a one-shot
  // dump that also declares itself done). Honor it, but AFTER the items so the
  // round ingests them and then terminates — short-circuiting on it first drops
  // every item as a bare "exhausted" round (→ false no-results/whiff).
  if (obj.exhausted && !out.some((it) => it && it.exhausted)) {
    out.push({ exhausted: true, reason: obj.reason || "" });
  }
  return out.length ? out : [obj];
}

// Median of a numeric array (short-doc relative-threshold helper). Mirrors app.js.
function medianOf(nums) {
  const a = (nums || []).filter((n) => Number.isFinite(n)).slice().sort((x, y) => x - y);
  if (!a.length) return 0;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// Parse a single short-bypass JSON object (lenient). Mirrors app.js.
function parseShortObj(raw) {
  const s = stripCodeFences(String(raw || "").trim());
  if (!s) return null;
  try { return JSON.parse(s); } catch (_) {}
  try { return JSON.parse(sanitizeJsonEscapes(s)); } catch (_) {}
  return null;
}

// A doc is "short" (per-doc, N-doc) when at/under the absolute trivial line OR
// below ~10% of the median doc length in the call (relative shortness — a 300c
// doc among 5000c docs has the same mass-domination / non-decomposable problem).
// Mirrors public/app.js.
function shortDocFlags(lens) {
  const med = medianOf(lens);
  return lens.map((L) => L <= VENNR_TRIVIAL_CHARS || L < 0.10 * med);
}

// Read-only compliance pass: selection spans that re-quote already-accounted
// text (a span hitting redacted text with no remaining pending occurrence;
// legitimate repeats excluded). Returns [{ doc, quote }]. Mirrors
// collectVennrViolations in public/app.js.
function collectViolations(items, inventories, pending) {
  const out = [];
  if (!PrepPending.classify) return out;
  for (const item of (items || [])) {
    if (!item || item.exhausted || !item.documents || !item.selections) continue;
    const docs = Array.isArray(item.documents) ? item.documents : [item.documents].flat().filter(Boolean);
    for (const docLabel of docs) {
      const di = DOC_LABELS.indexOf(docLabel);
      if (di === -1 || !inventories[di] || !item.selections[docLabel]) continue;
      for (const r of PrepPending.classify(toArray(item.selections[docLabel]), inventories[di], pending[di])) {
        if (r.violation) out.push({ doc: docLabel, quote: r.quote });
      }
    }
  }
  return out;
}

// Corrective follow-up message naming the offending re-quotes. Mirrors
// vennrCorrectivePrompt in public/app.js.
function correctivePrompt(violations) {
  const list = violations.slice(0, 12).map((v) => {
    const q = String(v.quote).replace(/\s+/g, " ").trim();
    return `- Document ${v.doc}: "${q.length > 120 ? q.slice(0, 120) + "…" : q}"`;
  }).join("\n");
  return `Your previous response selected text that was already accounted for in an earlier round (it is shown as redacted and has no remaining unaccounted occurrence):\n${list}\n\nThat text belongs to exactly one subject matter item and is already taken. Re-emit exactly ONE JSON object for the most important REMAINING item, selecting only verbatim text that is NOT already accounted for. If no unaccounted item remains, respond {"exhausted":true,"reason":"..."}.`;
}

// Cheap, conservative non-prose detector. vennr's subject-matter scoper is
// prose-oriented; on code/markup it can't decompose shared claims and may return
// a false poorFit. We don't change behavior — just flag it so API consumers can
// route code/markup out. KEEP IN SYNC with looksLikeCode in public/app.js.
function looksLikeCode(text) {
  const t = String(text || "");
  if (!t.trim()) return false;
  const len = t.length;
  if (/<\/?(?:html|head|body|div|span|script|style|table|svg)\b|<!doctype/i.test(t)) return true;
  if (/```/.test(t)) return true;
  const keywords = (t.match(/\b(?:function|const|let|var|return|import|export|class|def|public|private|void|null|undefined)\b|=>|#include|<\?php/g) || []).length;
  const braces = (t.match(/[{}();]/g) || []).length;
  const tags = (t.match(/<[a-zA-Z][^>]*>/g) || []).length;
  const lines = t.split("\n");
  const indented = lines.filter((l) => /^(?:\s{2,}\S|\t)/.test(l)).length;
  return (braces / Math.max(len, 1)) > 0.03 || tags > 3 || keywords > 4 ||
    (indented / Math.max(lines.length, 1)) > 0.4;
}

// Total verbatim chars of an item across its participating documents.
function vennrItemMass(result) {
  let m = 0;
  const sel = result.selections || {};
  for (const k of Object.keys(sel)) for (const s of toArray(sel[k] || [])) m += String(s).length;
  return m;
}

// ── Signed-agreement + SSI core (vennr-owned; decoupled from treemappr) ──
// vennr owns its similarity metric end-to-end. KEEP IN SYNC with the mirrored
// copies in public/app.js.

// Round a finite number to two decimals clamped to [-1, 1]; null otherwise.
function clampScore(x) {
  const n = Number(x);
  if (!Number.isFinite(n)) return null;
  return Math.round(Math.max(-1, Math.min(1, n)) * 100) / 100;
}

// Normalize a model-supplied agreement object against the participating docs.
// null for single-doc / malformed. Shapes: k==2 → { score }; k>=3 →
// { mostSimilar:{pair,score}, leastSimilar:{pair,score} } (envelope).
function normalizeAgreement(obj, documents) {
  const ag = (obj && typeof obj === "object") ? (obj.agreement != null ? obj.agreement : obj) : null;
  const docs = Array.isArray(documents) ? documents : [];
  if (docs.length < 2 || !ag || typeof ag !== "object") return null;
  const validPair = (p) => Array.isArray(p) && p.length === 2 && p[0] !== p[1] && docs.includes(p[0]) && docs.includes(p[1]);
  if (docs.length === 2) {
    let s = clampScore(ag.score);
    if (s === null && ag.mostSimilar) s = clampScore(ag.mostSimilar.score);
    return s === null ? null : { score: s };
  }
  const ms = ag.mostSimilar, ls = ag.leastSimilar;
  if (ms && ls && validPair(ms.pair) && validPair(ls.pair)) {
    let mScore = clampScore(ms.score), lScore = clampScore(ls.score);
    if (mScore === null || lScore === null) return null;
    let mPair = [...ms.pair], lPair = [...ls.pair];
    if (mScore < lScore) { [mScore, lScore] = [lScore, mScore]; [mPair, lPair] = [lPair, mPair]; }
    return { mostSimilar: { pair: mPair, score: mScore }, leastSimilar: { pair: lPair, score: lScore } };
  }
  const s = clampScore(ag.score);
  return s === null ? null : { score: s };
}

// Vennr Semantic Similarity Index — text-weighted signed mean of per-matter
// agreement (envelope midpoint; unique = 0). One construct for any doc count;
// deterministic, no model calls. Headline is `value` ∈ [-1,1].
function vennrSSI(results) {
  let num = 0, totalMass = 0, overlapMass = 0, spreadNum = 0, posMass = 0, negMass = 0;
  const docTotal = {}, docOverlap = {};
  for (const r of (results || [])) {
    const sel = r.selections || {};
    const labelChars = {};
    let mass = 0;
    for (const label of Object.keys(sel)) {
      let c = 0; for (const s of toArray(sel[label])) c += String(s).length;
      labelChars[label] = c; mass += c;
      docTotal[label] = (docTotal[label] || 0) + c;
    }
    if (mass <= 0) continue;
    totalMass += mass;
    const ag = r.agreement;
    let env = null;
    if (ag) {
      if (typeof ag.score === "number") env = { min: ag.score, max: ag.score };
      else if (ag.mostSimilar && ag.leastSimilar) env = { min: ag.leastSimilar.score, max: ag.mostSimilar.score };
    }
    const isOverlap = env != null || (r.documents && r.documents.length >= 2);
    const a = env ? (env.min + env.max) / 2 : 0;
    num += mass * a;
    if (isOverlap) {
      overlapMass += mass;
      if (env) spreadNum += mass * (env.max - env.min);
      if (a > 0) posMass += mass * a; else if (a < 0) negMass += mass * (-a);
      for (const label of Object.keys(labelChars)) docOverlap[label] = (docOverlap[label] || 0) + labelChars[label];
    }
  }
  if (totalMass <= 0) return null;
  // Per-document DIRECTIONAL coverage: the fraction of EACH document's own text
  // that is shared (vs unique to it). perDoc[X].coverage answers "how much of X
  // is contained in the other document(s)" — e.g. perDoc[R_win].coverage = the
  // recall of R_win by the synthesis. No cancellation; asymmetric by design.
  const perDoc = {};
  for (const label of Object.keys(docTotal)) {
    const t = docTotal[label];
    perDoc[label] = { chars: t, coverage: t > 0 ? (docOverlap[label] || 0) / t : 0 };
  }
  return {
    value: num / totalMass,
    method: "signed_overlap_midpoint",
    coverage: overlapMass / totalMass,
    perDoc,
    dispersion: overlapMass > 0 ? spreadNum / overlapMass : 0,
    agreementMass: posMass / totalMass,
    disagreementMass: negMass / totalMass,
    totalChars: totalMass,
  };
}

// Stable, surface-noise-insensitive key for a result's selections, used to
// detect when the model re-selects already-accounted text (a redaction or
// convergence failure). Strips "Not described:" prefix, collapses literal "\n"
// sequences and real whitespace, and lowercases.
function selectionDedupKey(selections) {
  const norm = (s) =>
    String(s)
      .replace(/^Not described:\s*/i, "")
      .replace(/\\n/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  return Object.keys(selections || {})
    .sort()
    .map((k) => k + ":" + toArray(selections[k]).map(norm).sort().join("|"))
    .join("||");
}

function recoverTruncatedJson(text) {
  const objects = [];
  let depth = 0, start = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\') i++;
        i++;
      }
      continue;
    }
    if (ch === '{') { if (depth === 0) start = i; depth++; }
    else if (ch === '}') {
      depth--;
      if (depth === 0 && start !== -1) {
        try {
          objects.push(JSON.parse(text.substring(start, i + 1)));
        } catch (_) {}
        start = -1;
      }
    }
  }
  if (objects.length === 0) return null;
  return objects.length === 1 ? objects[0] : objects;
}

// ── Prompt construction ──
//
// Two structural variants keyed on document count: PAIR (exactly two) and MULTI
// (three or more). KEEP IN SYNC with the mirrored copies in public/app.js
// (DEFAULT_VENNER_PROMPT_PAIR / DEFAULT_VENNER_PROMPT_MULTI) — vennr-engine is
// not a synced module, so these must be edited by hand alongside the GUI copies.

const DEFAULT_VENNER_PROMPT_PAIR = `You are a careful reader and subject matter expert investigating areas of meaningful overlap and non-overlap between the following two documents.

{{docSections}}

## Definitions

- A meaningful area of OVERLAP is subject matter addressed — explicitly or implicitly — by BOTH documents, WHETHER OR NOT they agree on it.
- A meaningful area of NON-OVERLAP is subject matter addressed by only one document.
- Each document is shown in two parts: its full text — or a summary of it, for long documents — for context and judging importance (do NOT quote from it); and its REMAINING TEXT, the part not yet accounted for in earlier rounds, with "..." marking text already taken. Select verbatim quotes ONLY from the REMAINING TEXT.
- A SUBJECT MATTER ITEM is the set of exact verbatim text — contiguous or non-contiguous — that together expresses one matter within a document.

## Your task

Identify subject matter items one at a time, IN ORDER OF IMPORTANCE, where importance is the role the matter plays in the context of the document as a whole. Handle ALL overlapping (both-document) items first, then single-document items. Continue until all non-redacted text is accounted for.

For the most-important subject matter item that you select:

1. Give it a short, NEUTRAL title — phrase it as the shared subject matter question/axis, not any one document's position.
2. For every document that addresses this matter, extract the exact verbatim text that expresses its position. If on the fence between lumping or splitting, lump.
3. Score the degree of overlap (see scale).

### Agreement scale (-1.00 to 1.00, two decimals)

-  1.00  identical position (same claim, possibly different words)
- (0,1)  partial agreement; magnitude ≈ how close the positions are
-  0.00  same matter addressed, but the positions neither agree nor disagree (orthogonal / neutral stances)
- (-1,0) disagreement; magnitude ≈ how opposed the positions are
- -1.00  polar-opposite positions on the same matter

0.00 is reserved for documents that ENGAGE the matter neutrally. A document that does NOT address the matter is simply not a member of this item.

## Output

Respond with exactly ONE JSON object (not an array). No other text.

Overlapping item (both documents):
{"documents":["A","B"],"title":"neutral title","description":"what the subject matter item is","selections":{"A":["verbatim from A"],"B":["verbatim from B"]},"agreement":{"score":-1.00},"rationale":"each document's position, and why the score"}

Single-document item:
{"documents":["A"],"title":"neutral title","description":"what the subject matter item is","selections":{"A":["verbatim from A"]}}

When all non-redacted text is accounted for:
{"exhausted":true,"reason":"..."}

Rules:
- Selections must be exact verbatim substrings of text NOT already accounted for. Each piece of text belongs to exactly ONE item; re-selecting text already taken in an earlier round fragments the partition and is rejected — never do it.
- Do NOT number the items; the harness assigns O1, O2… to overlapping items and U1, U2… to single-document items in the order you emit them.
- "title", "description", and "rationale" are your own words; everything in "selections" must be verbatim.`;

const DEFAULT_VENNER_PROMPT_MULTI = `You are a careful reader and subject matter expert investigating areas of meaningful overlap and non-overlap between the following {{docCount}} documents.

{{docSections}}

## Definitions

- A meaningful area of OVERLAP is subject matter addressed — explicitly or implicitly — by two or more documents, WHETHER OR NOT they agree on it.
- A meaningful area of NON-OVERLAP is subject matter addressed by only one document.
- Each document is shown in two parts: its full text — or a summary of it, for long documents — for context and judging importance (do NOT quote from it); and its REMAINING TEXT, the part not yet accounted for in earlier rounds, with "..." marking text already taken. Select verbatim quotes ONLY from the REMAINING TEXT.
- A SUBJECT MATTER ITEM is the set of exact verbatim text — contiguous or non-contiguous — that together expresses one matter within a document.

## Your task

Identify subject matter items one at a time, IN ORDER OF IMPORTANCE, where importance is the role the matter plays in the context of the document as a whole. Handle ALL overlapping items first, then single-document items. Continue until all non-redacted text is accounted for.

For the most-important subject matter item that you select:

1. Give it a short, NEUTRAL title — phrase it as the shared subject matter question/axis, not any one document's position.
2. For every document that addresses this matter, extract the exact verbatim text that expresses its position. If on the fence between lumping or splitting, lump.
3. Score the degree of overlap (see scale and scoring economy).

### Agreement scale (-1.00 to 1.00, two decimals)

-  1.00  identical position (same claim, possibly different words)
- (0,1)  partial agreement; magnitude ≈ how close the positions are
-  0.00  same matter addressed, but the position neither agrees nor disagrees (orthogonal / neutral stance)
- (-1,0) disagreement; magnitude ≈ how opposed the positions are
- -1.00  polar-opposite positions on the same matter

0.00 is reserved for a document that ENGAGES the matter neutrally. A document that does NOT address the matter is simply not a member of this item.

### Scoring economy

You only need numbers for two pairs per item: the MOST-similar pair and the LEAST-similar pair among the participating documents. (If exactly two documents participate, those are the same pair — give one score.)

## Output

Respond with exactly ONE JSON object (not an array). No other text.

Overlapping item, 3+ participating documents:
{"documents":["A","B","C"],"title":"neutral title","description":"what the subject matter item is","selections":{"A":["..."],"B":["..."],"C":["..."]},"agreement":{"mostSimilar":{"pair":["A","B"],"score":0.80},"leastSimilar":{"pair":["A","C"],"score":-0.20}},"rationale":"each document's position, and why the most/least pairs scored so"}

Overlapping item, exactly 2 participating documents:
{"documents":["A","B"],"title":"...","description":"...","selections":{"A":["..."],"B":["..."]},"agreement":{"score":-1.00},"rationale":"..."}

Single-document item:
{"documents":["A"],"title":"...","description":"...","selections":{"A":["..."]}}

When all non-redacted text is accounted for:
{"exhausted":true,"reason":"..."}

Rules:
- Selections must be exact verbatim substrings of text NOT already accounted for. Each piece of text belongs to exactly ONE item; re-selecting text already taken in an earlier round fragments the partition and is rejected — never do it.
- Do NOT number the items; the harness assigns O1, O2… to overlapping items and U1, U2… to single-document items in the order you emit them.
- "title", "description", and "rationale" are your own words; everything in "selections" must be verbatim.`;

// Two-channel doc section: fixed FULL-DOCUMENT context (original or seeded
// summary) + the clean REMAINING-TEXT ellipsis surface the model selects from.
function vennrDocSection(label, context, remaining, mode) {
  const header = mode === "summary" ? `Summary of document ${label}` : `Full document ${label}`;
  return `## Document ${label}\n\n` +
    `${header} (context only — do NOT quote from here):\n\`\`\`\n${context}\n\`\`\`\n\n` +
    `Remaining text in ${label} (select verbatim ONLY from here):\n\`\`\`\n${remaining}\n\`\`\``;
}

// `contexts` is the fixed per-doc context channel (defaults to the remaining
// surface itself if not provided, e.g. callers that pre-substitute).
function buildVennrPrompt(redactedDocs, opts) {
  const contexts = (opts && opts.contexts) || [];
  const contextModes = (opts && opts.contextModes) || [];
  const docSections = redactedDocs
    .map((remaining, i) => vennrDocSection(DOC_LABELS[i], contexts[i] != null ? contexts[i] : remaining, remaining, contextModes[i]))
    .join("\n\n");

  const template = redactedDocs.length === 2
    ? DEFAULT_VENNER_PROMPT_PAIR
    : DEFAULT_VENNER_PROMPT_MULTI;

  return template
    .replace(/\{\{docCount\}\}/g, String(redactedDocs.length))
    .replace(/\{\{docSections\}\}/g, docSections);
}

// ── Redaction ──
// Now delegates to the shared PrepRedact module (single source of truth); the
// thin wrapper keeps the existing export surface for callers/tests.

function applyRedaction(text, segments) {
  return PrepRedact.applyRedaction(text, segments);
}

// ── OpenRouter API call ──

async function callOpenRouter(prompt, apiKey, model, options = {}) {
  const temperature = options.temperature ?? 1.0;
  const modelId = model.includes(":") ? model : model + ":online";
  // `prompt` may be a string (single user turn) or a messages array (re-prompt).
  const messages = Array.isArray(prompt) ? prompt : [{ role: "user", content: prompt }];

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const res = await fetch(OPENROUTER_API_URL, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://your-project-id.web.app",
        "X-Title": "hilink-vennr-api",
      },
      body: JSON.stringify({
        model: modelId,
        messages,
        temperature,
        // The seeding summary call returns plain prose, not JSON.
        ...(options.jsonResponse === false ? {} : { response_format: { type: "json_object" } }),
      }),
    });

    if (res.status === 429 || res.status >= 500) {
      if (attempt === MAX_RETRIES) {
        throw new Error(`API error ${res.status} after ${MAX_RETRIES} retries`);
      }
      const wait = Math.min(3000 * Math.pow(2, attempt - 1), 15000);
      await new Promise(r => setTimeout(r, wait));
      continue;
    }

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error?.message || `HTTP ${res.status}`);
    }

    const data = await res.json();
    if (!data.choices || data.choices.length === 0) {
      throw new Error("No response from model");
    }
    // Surface the RESOLVED model id (a floating alias like "~google/gemini-flash-latest"
    // re-points over time; the resolved version is what actually scored — needed
    // for reproducible benchmarking). The caller opts in via options.onResolved.
    if (typeof options.onResolved === "function" && data.model) options.onResolved(data.model);
    return (data.choices[0].message?.content || "").trim();
  }
}

// ── Main vennr loop ──

/**
 * Run the full vennr decomposition loop.
 *
 * @param {string[]} documents - Array of 2-10 document texts
 * @param {string} model - OpenRouter model ID
 * @param {string} apiKey - OpenRouter API key
 * @param {object} [options]
 * @param {number} [options.maxRounds=100] - Safety limit on LLM round trips
 * @param {number} [options.temperature=1.0]
 * @param {number} [options.timeoutMs=480000] - Bail before Cloud Function timeout
 * @returns {Promise<object>} .vennr format object
 */
async function runVennrLoop(documents, model, apiKey, options = {}) {
  const maxRounds = options.maxRounds ?? 100;
  const timeoutMs = options.timeoutMs ?? 480000; // 8 minutes (CF limit is 9)
  const startTime = Date.now();

  if (!Array.isArray(documents) || documents.length < 2 || documents.length > 10) {
    throw new Error("documents must be an array of 2-10 strings");
  }

  // Capture the RESOLVED model id from the first scoring call (the input `model`
  // may be a floating alias). Surfaced in metadata for reproducible benchmarking.
  let resolvedModel = null;
  options.onResolved = (m) => { if (m && !resolvedModel) resolvedModel = m; };

  // Pending-set accounting (grounding-alignment-plan §3, Phase E): an ordered
  // segment inventory per doc, a pending Set of un-accounted ids, and the
  // redacted view rendered from pending. The extraction surface is ALWAYS the
  // clean ellipsis ("...") view; importance comes from a fixed context channel.
  const renderOpts = { keep: false, marker: "..." };
  const inventories = documents.map((d) => PrepPending.inventory(d));
  const pending = inventories.map((inv) => PrepPending.fullPending(inv));
  const redactedDocs = documents.map((d, i) => PrepPending.render(d, inventories[i], pending[i], renderOpts));

  // Fixed per-doc context channel: original text for short docs, a one-shot
  // seeded summary for long docs (keeps per-round context compact).
  const contexts = [];
  const contextModes = [];
  for (let i = 0; i < documents.length; i++) {
    if (documents[i].length <= VENNR_CONTEXT_CHAR_LIMIT) {
      contexts[i] = documents[i]; contextModes[i] = "original";
    } else {
      const sp = DEFAULT_VENNER_SUMMARY_PROMPT.replace(/\{\{document\}\}/g, () => documents[i]);
      const summary = (await callOpenRouter(sp, apiKey, model, { ...options, jsonResponse: false }) || "").trim();
      contexts[i] = summary || documents[i];
      contextModes[i] = summary ? "summary" : "original";
    }
  }

  const results = [];
  let nextId = 0;
  let nextOId = 0;   // phased importance counter for overlap items (O1, O2…)
  let nextUId = 0;   // phased importance counter for single-doc items (U1, U2…)
  const compliance = { detected: 0, reprompts: 0, enforced: 0 }; // re-quote stats
  let stopReason = "unknown";
  let stopDetail = "";
  let round = 0;
  // A multi-doc input that yields ZERO results is almost always a model whiff
  // (round-1 exhausted, or first selections failed to match), not a genuine
  // empty — retry a bounded number of times before declaring it.
  let emptyRetries = 0;
  const MAX_EMPTY_RETRIES = 2;

  // Deterministic completion. When the loop converges (a round accounts for no
  // new text, or the model declares itself exhausted) while un-accounted text
  // remains, sweep each document's leftover segments into a per-document
  // "remainder" item so the partition is total and no input text is dropped.
  // Mirrors vennrSweepRemainder in public/app.js.
  const sweepRemainder = () => {
    let created = 0;
    for (let di = 0; di < inventories.length; di++) {
      const inv = inventories[di], pend = pending[di];
      if (!inv || !pend || pend.size === 0) continue;
      const ids = [...pend];
      const runs = consumedRuns(inv, documents[di], ids);
      for (const id of ids) pend.delete(id);
      redactedDocs[di] = PrepPending.render(documents[di], inv, pend, renderOpts);
      if (!runs.length) continue;
      const docs = [DOC_LABELS[di]];
      results.push({
        id: nextId++,
        label: "U" + (++nextUId),
        groupKey: docs[0],
        documents: docs,
        title: "Unaccounted remainder",
        selections: { [docs[0]]: runs },
        description: "Text the model left unassigned; swept in to complete the partition so all document text is accounted for.",
        agreement: normalizeAgreement(null, docs),
        rationale: "",
        swept: true,
      });
      created++;
    }
    return created;
  };

  // ── Short-doc handling ──
  // Terse inputs don't decompose into multiple verbatim subject-matter items,
  // and whether the model scores a short doc as a (dis)agreeing participant vs.
  // silos it as a unique topic is nondeterministic — so short docs must be
  // scored DETERMINISTICALLY, not left to the decomposition. Three routes:
  //   • 2 docs, shorter terse   → one direct whole-doc agreement judgment.
  //   • N-doc, ≥2 long + ≥1 short → decompose the long docs, then force-score
  //     each short doc against the long-doc consensus and inject it (below the
  //     loop).
  //   • N-doc, <2 long docs (all/mostly short) → one N-doc whole-doc envelope.
  const lens = documents.map((d) => String(d || "").trim().length);
  const shortFlag = shortDocFlags(lens);
  const shortIdxs = [], longIdxs = [];
  shortFlag.forEach((s, i) => (s ? shortIdxs : longIdxs).push(i));
  let usedBypass = false;
  let mixedShort = false;
  const minLen = Math.min(...lens);

  if (documents.length === 2 && minLen <= VENNR_SHORT_DOC_CHARS) {
    usedBypass = true;
    const obj = parseShortObj(await callOpenRouter(
      DEFAULT_VENNR_SHORT_PROMPT.replace("{{a}}", () => documents[0]).replace("{{b}}", () => documents[1]),
      apiKey, model, options));
    if (obj && obj.sameMatter !== false) {
      const score = clampScore(obj.agreement != null ? obj.agreement : obj.score);
      results.push({
        id: nextId++, label: "O" + (++nextOId), groupKey: "A,B", documents: ["A", "B"],
        title: (typeof obj.title === "string" && obj.title.trim()) ? obj.title.trim() : "Overall agreement",
        selections: { A: [documents[0]], B: [documents[1]] },
        description: "Whole-document agreement (short-input direct comparison).",
        agreement: { score: score == null ? 0 : score },
        rationale: typeof obj.rationale === "string" ? obj.rationale : "", shortDoc: true,
      });
      stopReason = "short-doc-direct";
      stopDetail = "Short inputs compared directly as one agreement judgment.";
    } else if (obj) {
      results.push({ id: nextId++, label: "U" + (++nextUId), groupKey: "A", documents: ["A"], title: (typeof obj.title === "string" ? obj.title : ""), selections: { A: [documents[0]] }, description: "", agreement: null, rationale: typeof obj.rationale === "string" ? obj.rationale : "", shortDoc: true });
      results.push({ id: nextId++, label: "U" + (++nextUId), groupKey: "B", documents: ["B"], title: "", selections: { B: [documents[1]] }, description: "", agreement: null, rationale: "", shortDoc: true });
      stopReason = "short-doc-direct";
      stopDetail = "Short inputs judged to address different matters.";
    } else {
      stopReason = "no-results";
      stopDetail = "Short-input comparison returned no usable judgment.";
    }
  } else if (documents.length >= 3 && shortIdxs.length > 0 && longIdxs.length >= 2) {
    // MIXED: pre-redact short docs so the loop decomposes ONLY the long ones;
    // force-score + inject short docs after the loop (see mixedShort block).
    mixedShort = true;
    for (const i of shortIdxs) {
      pending[i] = new Set();
      redactedDocs[i] = PrepPending.render(documents[i], inventories[i], pending[i], renderOpts);
    }
  } else if (documents.length >= 3 && shortIdxs.length > 0) {
    // ALL-SHORT (fewer than 2 long docs): one N-doc whole-doc envelope judgment.
    usedBypass = true;
    const docsBlock = documents.map((d, i) => `Text ${DOC_LABELS[i]}:\n${d}`).join("\n\n");
    const obj = parseShortObj(await callOpenRouter(
      DEFAULT_VENNR_SHORT_MULTI_PROMPT.replace("{{docs}}", () => docsBlock), apiKey, model, options));
    if (obj && obj.sameMatter !== false && obj.mostSimilar && obj.leastSimilar) {
      const labels = documents.map((_, i) => DOC_LABELS[i]);
      const selections = {}; documents.forEach((d, i) => { selections[DOC_LABELS[i]] = [d]; });
      results.push({
        id: nextId++, label: "O" + (++nextOId), groupKey: labels.slice().sort().join(","), documents: labels,
        title: (typeof obj.title === "string" && obj.title.trim()) ? obj.title.trim() : "Overall agreement",
        selections,
        description: "Whole-document envelope agreement (all-short direct comparison).",
        agreement: normalizeAgreement({ mostSimilar: obj.mostSimilar, leastSimilar: obj.leastSimilar }, labels), rationale: "", shortDoc: true,
      });
      stopReason = "short-doc-direct";
      stopDetail = "All-short inputs compared directly as one envelope judgment.";
    } else if (obj) {
      documents.forEach((d, i) => results.push({ id: nextId++, label: "U" + (++nextUId), groupKey: DOC_LABELS[i], documents: [DOC_LABELS[i]], title: "", selections: { [DOC_LABELS[i]]: [d] }, description: "", agreement: null, rationale: "", shortDoc: true }));
      stopReason = "short-doc-direct";
      stopDetail = "All-short inputs judged to address different matters.";
    } else {
      stopReason = "no-results";
      stopDetail = "All-short comparison returned no usable judgment.";
    }
  }

  while (!usedBypass && round < maxRounds) {
    // Check timeout
    if (Date.now() - startTime > timeoutMs) {
      stopReason = "timeout";
      stopDetail = `Reached ${timeoutMs}ms time limit after ${round} rounds.`;
      break;
    }

    // Check if content remains (any un-accounted segment)
    const hasContent = pending.some((p) => p.size > 0);
    if (!hasContent) {
      stopReason = "fully-redacted";
      stopDetail = "All document text has been accounted for.";
      break;
    }

    round++;

    const parseResponse = (text) => {
      const stripped = stripCodeFences((text || "").trim());
      let obj = null;
      try { obj = JSON.parse(stripped); } catch (_) {}
      if (!obj) { try { obj = JSON.parse(sanitizeJsonEscapes(stripped)); } catch (_) {} }
      if (!obj) obj = recoverTruncatedJson(sanitizeJsonEscapes(stripped)) || recoverTruncatedJson(stripped);
      return obj;
    };

    // Compliance loop: ask, and if the model re-quotes already-accounted text,
    // correct it (bounded). The harness floor still dedups if unresolved.
    let messages = [{ role: "user", content: buildVennrPrompt(redactedDocs, { contexts, contextModes }) }];
    let raw = "", obj = null;
    for (let attempt = 0; attempt <= MAX_VENNR_REPROMPTS; attempt++) {
      raw = (await callOpenRouter(messages, apiKey, model, options) || "").trim();
      if (!raw) break;
      obj = parseResponse(raw);
      if (!obj) break;
      const candidate = itemsFromResponse(obj);
      const violations = collectViolations(candidate, inventories, pending);
      if (attempt === 0 && violations.length) compliance.detected += violations.length;
      if (!violations.length) break;
      if (attempt === MAX_VENNR_REPROMPTS) { compliance.enforced += violations.length; break; }
      compliance.reprompts++;
      messages = messages.concat([
        { role: "assistant", content: raw },
        { role: "user", content: correctivePrompt(violations) },
      ]);
    }

    if (!raw) {
      stopReason = "parse-error";
      stopDetail = "Model returned empty response.";
      break;
    }
    if (!obj) {
      stopReason = "parse-error";
      stopDetail = `Model returned invalid JSON. Raw (first 300 chars): ${raw.slice(0, 300)}`;
      break;
    }

    const items = itemsFromResponse(obj);
    let roundExhausted = false;
    let roundConsumed = 0;

    for (const item of items) {
      if (item.exhausted) { roundExhausted = true; continue; }

      // Handle nested response shapes
      if (!item.documents && !item.selections) {
        const nested = Object.values(item).find(
          v => v && typeof v === "object" && (v.documents || v.selections)
        );
        if (nested) Object.assign(item, nested);
      }
      if (!item.documents || !item.selections) continue;
      if (!Array.isArray(item.documents)) {
        item.documents = [item.documents].flat().filter(Boolean);
      }

      // Account per doc; record only the text this round NEWLY consumed (the
      // harness floor — strips any redacted re-quote the model slipped in).
      const consumedByDoc = {};
      let itemConsumed = 0;
      for (const docLabel of item.documents) {
        const docIndex = DOC_LABELS.indexOf(docLabel);
        if (docIndex === -1 || !item.selections[docLabel]) continue;
        const { consumed } = PrepPending.consume(
          toArray(item.selections[docLabel]), inventories[docIndex], pending[docIndex]
        );
        redactedDocs[docIndex] = PrepPending.render(documents[docIndex], inventories[docIndex], pending[docIndex], renderOpts);
        if (consumed.length) { consumedByDoc[docLabel] = consumedRuns(inventories[docIndex], documents[docIndex], consumed); itemConsumed += consumed.length; }
      }
      if (itemConsumed === 0) continue;
      roundConsumed += itemConsumed;

      // Membership = docs that actually contributed new text (a fully re-quoted
      // overlap doc drops out, so A∩B can become B-only).
      const docs = item.documents.filter((d) => consumedByDoc[d]);
      const selections = {};
      for (const d of docs) selections[d] = consumedByDoc[d];

      const id = nextId++;
      const groupKey = [...docs].sort().join(",");
      const overlap = docs.length >= 2;
      const label = overlap ? ("O" + (++nextOId)) : ("U" + (++nextUId));
      results.push({
        id,
        label,
        groupKey,
        documents: docs,
        title: typeof item.title === "string" && item.title.trim() ? item.title.trim() : "",
        selections,
        description: item.description || "(no description)",
        agreement: normalizeAgreement(item.agreement, docs),
        rationale: typeof item.rationale === "string" ? item.rationale : "",
      });
    }

    if (roundExhausted) {
      if (results.length === 0 && emptyRetries < MAX_EMPTY_RETRIES) { emptyRetries++; continue; }
      if (results.length === 0) {
        // Zero results after retries is a MODEL FAILURE, not a partition to
        // complete. Do NOT sweep — sweeping the whole input into "remainder"
        // items would fabricate an all-unique SSI=0 that masks the whiff.
        stopReason = "no-results";
        stopDetail = "The model produced no subject-matter items.";
        break;
      }
      // Real extraction happened; sweep any leftover so the partition is total.
      if (pending.some((p) => p.size > 0)) sweepRemainder();
      stopReason = "exhausted";
      stopDetail = items.find(i => i.exhausted)?.reason || "No more ideas found.";
      break;
    }

    // Termination by consumption: a round that accounts for no new text has
    // converged (set removal makes re-selection a no-op). But if NOTHING has
    // been recorded yet on a multi-doc input, that's a whiff — retry first.
    if (roundConsumed === 0) {
      if (results.length === 0 && emptyRetries < MAX_EMPTY_RETRIES) { emptyRetries++; continue; }
      if (results.length === 0) {
        // No real extraction at all — surface as a model failure, not a swept
        // fake-complete (see roundExhausted above).
        stopReason = "no-results";
        stopDetail = "The model produced no subject-matter items.";
        break;
      }
      // Converged with text still remaining after real extraction: sweep the
      // tail into per-doc remainder items, then loop so the next iteration
      // finalizes as fully-redacted (complete).
      if (pending.some((p) => p.size > 0)) { sweepRemainder(); continue; }
      stopReason = "no-progress";
      stopDetail = "Stopped — no new text was accounted for.";
      break;
    }
  }

  if (!usedBypass && round >= maxRounds && stopReason === "unknown") {
    stopReason = "max-rounds";
    stopDetail = `Reached ${maxRounds} round limit.`;
  }

  // MIXED short-doc injection: the loop decomposed the long docs; now score each
  // short doc DETERMINISTICALLY against the long-doc consensus and inject it as a
  // scored participant (or a unique item if genuinely off-topic). A scored item
  // lists the long docs in `documents` (so it reads as overlap) but carries only
  // the short doc's own verbatim in `selections`, so no long-doc text is
  // double-counted; its mass = the short doc, agreement = the direct score.
  if (mixedShort && longIdxs.length >= 2) {
    const refText = longIdxs.map((i) => documents[i]).join("\n\n");
    const longLabels = longIdxs.map((i) => DOC_LABELS[i]);
    for (const i of shortIdxs) {
      const label = DOC_LABELS[i];
      const obj = parseShortObj(await callOpenRouter(
        DEFAULT_VENNR_SHORT_PROMPT.replace("{{a}}", () => refText).replace("{{b}}", () => documents[i]),
        apiKey, model, options));
      if (obj && obj.sameMatter !== false) {
        const score = clampScore(obj.agreement != null ? obj.agreement : obj.score);
        const docs = [label, ...longLabels];
        results.push({
          id: nextId++, label: "O" + (++nextOId), groupKey: docs.slice().sort().join(","), documents: docs,
          title: (typeof obj.title === "string" && obj.title.trim()) ? obj.title.trim() : "Short-document agreement",
          selections: { [label]: [documents[i]] },
          description: "Short document scored against the shared matter of the long documents (direct comparison).",
          agreement: { score: score == null ? 0 : score },
          rationale: typeof obj.rationale === "string" ? obj.rationale : "", shortDoc: true,
        });
      } else {
        results.push({
          id: nextId++, label: "U" + (++nextUId), groupKey: label, documents: [label],
          title: (obj && typeof obj.title === "string") ? obj.title : "",
          selections: { [label]: [documents[i]] },
          description: "Short document judged off-topic vs. the long documents.",
          agreement: null, rationale: (obj && typeof obj.rationale === "string") ? obj.rationale : "", shortDoc: true,
        });
      }
    }
    if (results.length > 0 && (stopReason === "no-results" || stopReason === "unknown")) {
      stopReason = "short-doc-mixed";
      stopDetail = "Long documents decomposed; short documents scored against the shared matter.";
    } else if (stopReason === "exhausted" || stopReason === "fully-redacted") {
      stopReason = "short-doc-mixed";
      stopDetail = "Long documents decomposed; short documents scored against the shared matter.";
    }
  }

  const elapsed = Date.now() - startTime;

  return {
    version: 4,
    format: "vennr",
    metadata: {
      createdAt: new Date().toISOString(),
      model,
      resolvedModel: resolvedModel || null,   // the version the alias resolved to
      docCount: documents.length,
      resultCount: results.length,
      rounds: round,
      stopReason,
      stopDetail,
      complete: stopReason === "exhausted" || stopReason === "fully-redacted" || stopReason === "short-doc-direct" || stopReason === "short-doc-mixed",
      compliance,
      contextModes,
      generationTimeMs: elapsed,
    },
    // Top-level so consumers read `response.ssi.value` uniformly across endpoints.
    ssi: vennrSSI(results),
    // Input-quality flag so API consumers can auto-route bad inputs out. Two
    // reasons: "code" (vennr SSI is prose-oriented; code/markup may false-poorFit)
    // and "trivial" (a near-empty doc — refusal/error/stub — has no subject matter
    // to overlap, so it correctly scores ~0 but isn't a meaningful comparison).
    contentWarning: (() => {
      const flagged = [];
      documents.forEach((d, i) => {
        const len = String(d || "").trim().length;
        // Length first: the code-density heuristic is unreliable on short strings.
        if (len < VENNR_TRIVIAL_CHARS) flagged.push({ label: DOC_LABELS[i], reason: "trivial", chars: len });
        // Relative-short: above the trivial line but scored via the short-doc
        // path (single whole-doc item) because it's tiny vs the others — flag it
        // so consumers can down-weight its (now ~binary) perDoc fields.
        else if (shortFlag[i]) flagged.push({ label: DOC_LABELS[i], reason: "short", chars: len });
        else if (looksLikeCode(d)) flagged.push({ label: DOC_LABELS[i], reason: "code", chars: len });
      });
      return flagged.length
        ? { docs: flagged, note: "Flagged input(s) (code/markup, near-empty, or short-relative-to-peers) — scored via the short-doc path; treat their perDoc coverage as ~binary." }
        : null;
    })(),
    documents: documents.map((text, i) => ({
      label: DOC_LABELS[i],
      text,
    })),
    contexts,
    contextModes,
    results,
  };
}

module.exports = { runVennrLoop, buildVennrPrompt, applyRedaction, normalizeAgreement, clampScore, consumedRuns, itemsFromResponse, medianOf, shortDocFlags, collectViolations, correctivePrompt, vennrSSI, vennrItemMass, looksLikeCode, DOC_LABELS };
