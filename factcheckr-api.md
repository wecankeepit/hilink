# factcheckr API — `POST /api/factcheckr/run`

Errors-of-commission-only fact check over 1–10 documents. Spans each document
into checkable **steps** with a derivation DAG, detects candidate errors,
adversarially verifies each candidate (trinary; **only
Contradicted-with-certain-disproof fires**), and prunes the derivation shadow
of a broken link (**first-error-per-chain** — see semantics below). Built for
the bloom → winnow flow: the caller marks `error` text for redaction/
correction before stacking/synthesis. Design doc: `factcheckr-plan.md`.

**Maturity (2026-07-07): ALL planned phases live (0–7).**
- Reasoning + web verification (`:online` on external candidates only).
- **Code execution (P5):** computational verification runs a native
  `run_python` tool loop (Pyodide, Python stdlib, no network, ~15s/run, max 6
  round-trips); the harness records every execution verbatim into
  `disproof.evidence.codeRuns`. Fabricated-computation detection requires
  `recomputeAll` (see below).
- **SAFE escalation (P4):** an external candidate the single-shot `:online`
  verify leaves Inconclusive gets up to `maxEscalationHops` (default 3)
  targeted search hops (one new question each, KNOWLEDGE accumulates), then
  one offline adjudication over the findings — same bar, `candidate.escalated:
  true` marks the path. Disable with `options.escalate: false`.
- **Cross-doc + vennr-first (P7):** with `options.vennrFirst: true` (2+ docs)
  the vennr decomposition runs in parallel with checking; overlap items with
  signed agreement ≤ `crossDocThreshold` (default −0.5) seed contradiction
  candidates, verified at the certain bar (`contradictory` + `certain` + a
  derivation quoting both sides). Findings land in `crossDoc[]` with
  `inError: "A"|"B"|"mutual"`; the full vennr result is embedded at `vennr`.
  Note: vennr's own engine appends `:online` to a bare model id (its
  established behavior) — expect web-plugin fees on the vennr rounds.
  **Scope (field-validated):** cross-doc's sweet spot is **factual/numeric
  contradiction** between documents ("opened in 1998" vs "opened in 2003") —
  NOT reasoning-answer disagreement. Two documents picking different answers
  to an interpretive question is not a certain self-contained contradiction;
  the certain bar correctly upholds nothing there (pilot: 8 genuinely-split
  answer-disagreement items → 8 seeds, 0 upheld, 0 false findings). The vennr
  agreement seed is a *disagreement detector*; `crossDoc` convicts only when
  one text provably contradicts the other. Batch documents for fact-conflict
  detection, not answer-disagreement routing. Latency: multi-doc vennrFirst
  is heavy (vennr decomposition + per-overlap verification + web; field range
  ~3.5–30 min/item) — suited to offline passes, not interactive use.
- **GUI (P6):** the factcheckr mode is live at your-project-id.web.app.

## Access & timeout
- **Direct function URL** `POST https://us-central1-your-project-id.cloudfunctions.net/factcheckrRun`
  — honors the function timeout. **Use this for real runs.**
- Hosting rewrite `POST https://your-project-id.web.app/api/factcheckr/run` —
  convenient but Firebase Hosting caps rewrite→function at ~60s; fine for
  short docs only.

## Request
```jsonc
{
  "documents": ["response text …", "…"],       // 1–10 non-empty strings (labels A, B, …)
  "prompt": {                                   // OPTIONAL — enables the two-phase protocol
    "text": "the prompt the documents responded to",
    "attachmentsText": ["attachment as text"]   // pre-extract PDFs etc. to text (model is text-only)
  },
  "model": "deepseek/deepseek-v4-flash",        // default; not enforced
  "apiKey": "sk-or-v1-...",                      // caller's OpenRouter key
  "options": {
    "temperature": 0,                            // default 0
    "webSearch": true,                           // default; :online on external verification only
    "checkPrompt": true,                         // default; span/check the prompt once (label P)
    "concurrency": 4,                            // docs in parallel
    "spanBatchK": 8, "detectBatch": 12,          // batch tunables
    "codeExec": true,                            // default; run_python tool loop for computational verify
    "recomputeAll": false,                       // detect-by-execution: recompute EVERY computational step
    "sandboxTimeoutMs": 15000,                   // per code run
    "escalate": true,                            // default; SAFE hops on Inconclusive externals
    "maxEscalationHops": 3,
    "vennrFirst": false,                         // 2+ docs: vennr pass + cross-doc contradiction seeding
    "crossDocThreshold": -0.5,                   // seed at signed agreement ≤ threshold
    "output": "errors"                           // OPTIONAL: compact errors-only response
  }
}
```

### `options.recomputeAll` — deterministic recompute sweep
Detect is tool-free by design, so a wrong derived value can slip through as a
"summary" (field case Date-437) — and a **fabricated value that affirms
itself** ("Payment ≈ $897 ✓") gets cleared by inspection, which means default
`codeExec` never engages: verify-side execution only strengthens candidates
detect nominates (field case SciBench-41). With `recomputeAll: true`, every
`computational` step NOT already nominated gets a mechanical `run_python`
recomputation of its stated value from its premises; execution-backed
mismatches become candidates for the normal adversarial verify (so the FP bar
is unchanged — a mismatch nominates, it never convicts). **If your documents
may contain fabricated computations, turn this on — it is the deterministic
guarantee for that class.** Cost: one tool-loop call per computational step
(reasoning-high; adds minutes on calculation-dense documents — that's why
it's opt-in).

Field note (2026-07-07): deepseek reasoning models are **not fully
deterministic even at temperature 0**, so detect nomination on borderline
computational items is sample-dependent. The other observed default-config
failure path — verify output unparseable after a tool loop, silently
dismissing a computed disproof — was a bug, fixed same day (JSON salvage +
format-enforced retry); post-fix, the fabricated-computation reference case
fires under default config 3/3 samples. Net: default recall on this class is
strong whenever detect nominates; `recomputeAll` remains the deterministic
guarantee for the no-nomination path. Latency is workload-proportional (see
`metadata.stageTimings`), with no fixed floor.

### `options.output: "errors"` — compact errors-only mode
For consumers that only ingest fired flags (bloom winnowing). Instead of the
full step worksheet, the response is:
```jsonc
{ "version": 1, "format": "factcheckr", "mode": "errors",
  "metadata": { … }, "summary": { … },           // same blocks as the full format
  "errors": [
    { "label": "A-S2", "doc": "A", "chain": 0, "phase": 1, "class": "computational",
      "selections": ["verbatim…"], "claim": "…", "summary": "<detector summary>",
      "disproof": { "trueAlternative", "existenceProof", "evidence": { … } },
      "prunedDownstream": 3 }    // steps not-checked in THIS error's derivation shadow —
  ],                              // chain-taint signal: a load-bearing early error
                                  // outranks an isolated leaf error
  "promptErrors": [ … ] | null,   // same shape over the prompt's own steps
  "crossDoc": [ … ]               // upheld cross-doc findings only
}
```

## Two-phase protocol (when `prompt` is supplied)
- **Phase 1** checks each response **with the prompt redacted** (nothing to
  re-answer): logical / computational / internal verification only; external
  candidates are **deferred** (a prompt-stipulated premise must not be
  web-checked out of frame).
- **Phase 2** (per chain that survived phase 1 without an error) introduces
  the prompt: deferred externals are grounded against it first
  (prompt-grounded → `pairing` check, no web; real world-claims → `:online`),
  and pairing errors (misquoted prompt, mis-carried value, misread question)
  are detected and verified against the prompt text only.
- The **prompt itself is checked once** (`promptSteps`, labels `P-S#`).
  Response steps faithfully following a disproven prompt premise get
  `inheritsPromptError` (an annotation, NOT an error) — in-prompt
  falsifications never preclude or excuse response-level falsification.

## Verdict semantics (read this before consuming)
Per step, `verdict` is one of:
- **`error`** — survived independent adversarial verification; carries
  `candidate.disproof` = `{ trueAlternative | existenceProof, evidence }`.
  This is the ONLY verdict that asserts anything. Redact/correct this text.
  **Scope caution:** `trueAlternative` corrects *only the disproven
  sub-claim* — it does NOT certify the rest of the step, the step's
  conclusion, or the document's final answer (those may rest on unexamined
  frame assumptions the disproof never touched). Do not propagate it as a
  corrected conclusion; treat it as the replacement for exactly the text the
  evidence falsifies.
- **`no-error-found`** — checked, not falsified. **Not** "verified true".
  Includes detector candidates that verification dismissed
  (`candidate.dismissReason`: `insufficient-disproof`, `inadmissible-evidence`,
  `insufficient-confidence` — kept for audit).
- **`uncheckable`** — spanned but outside the falsifiability bar
  (`verdictReason`: `opinion`, `cannot-be-disambiguated`,
  `unverifiable-modality`, `unspanned`, …). Never flagged, by design.
- **`not-checked`** — deliberately skipped: `downstream-of-broken-link:<label>`
  (its sole derivation support ran through a verified error — treat as
  *tainted-by-upstream*: redact with the ancestor, or re-check after
  correction) or `phase2-skipped:chain-broken` (deferred external whose chain
  already broke in phase 1).

**First-error-per-chain:** a chain = weakly-connected component of the
derivation DAG (`steps[].deps`, kinds `derivation` | `context`). Verification
runs in topological order; a verified error prunes only descendants whose
support flows *solely* through broken links — independently checkable steps
(e.g. externals) are still checked. Every chain yields at least its first
pivotal error; text after a broken link is not rabbit-holed.

## Response (HTTP 200) — `.factcheckr` v1
```jsonc
{
  "version": 1, "format": "factcheckr",
  "metadata": { "model", "docCount", "promptProvided", "stopReason", "complete",
                "callCount": { "span","detect","verify","online","escalationHops","toolRuns","recompute" },
                "stageTimings": { "spanMs","detectMs","verifyMs","recomputeMs","pairingMs" }, // wall ms per stage
                "generationTimeMs" },
  "summary": {
    "perDoc": { "A": { "steps","checkable","checked","errors","uncheckable",
                        "notChecked","chains","chainsWithErrors","checkedCoverage" } },
    "errorsTotal": 0, "crossDocFindings": 0,
    "prompt": { "steps": 0, "errors": 0 },     // null when no prompt
    "clean": true                               // no errors anywhere
  },
  "documents": [ { "label": "A", "text": "…" } ],
  "prompt": { "text": "…", "attachmentsText": [] },  // request's prompt echoed back (null when none) — saved files are self-contained
  "steps": [
    { "label": "A-S2", "doc": "A",
      "selections": ["verbatim, possibly non-contiguous runs…"],
      "claim": "decontextualized restatement",
      "class": "computational",   // logical|computational|external|internal|pairing|uncheckable
      "deps": [ { "step": "A-S1", "kind": "derivation" } ],
      "chain": 0, "phase": 1,      // phase 2 = pairing round
      "verdict": "error", "verdictReason": null,
      "inheritsPromptError": null, // e.g. "P-S3" (annotation, not a verdict)
      "candidate": { "summary", "verdict": "Contradicted", "dismissReason": null,
                      "escalated": false,
                      "disproof": { "trueAlternative", "existenceProof",
                                     "evidence": { "sources": [], "premises": [], "derivation": "…" } } } }
  ],
  "promptSteps": [ /* same shape, labels P-S# */ ],   // null when no prompt
  "vennr": { /* embedded .vennr result when vennrFirst ran */ },
  "crossDoc": [
    { "id": 0, "docs": ["A","B"], "vennrItem": "O1", "title": "…",
      "agreement": -0.8, "selections": { "A": ["…"], "B": ["…"] },
      "upheld": true, "inError": "B" | "mutual",     // "mutual" = contradiction certain, side not
      "disproof": { "derivation": "…", "rationale": "…" },
      "dismissReason": null }                         // non-upheld seeds kept for audit
  ]
}
```

`selections` are exact verbatim substrings of the input document — map them
back to character spans for redact/correct highlighting.

## Heartbeat & errors
Long runs stream whitespace heartbeats before the JSON body (leading
whitespace is valid JSON — parse normally). On failure after headers flush,
the body is `{ "error", "detail" }` with HTTP 200 — **always check for a
body-level `error`**.

## Cost notes
- Clean document (the common bloom case): SPAN + DETECT batches only — no
  verify, no web. Roughly 1–3¢ at v4-flash prices, seconds of wall time.
- `:online` fires only on external-candidate verification (~$0.02/call).
- Model ceiling by project policy: `deepseek/deepseek-v4-flash` or cheaper;
  the API defaults to it but does not enforce it.
- `temperature: 0` (default) for reproducibility.
