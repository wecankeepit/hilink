# vennr API — `POST /api/vennr/generate`

Comprehensive Venn decomposition of 2–10 documents into shared/unique subject-matter
items with a **signed** Semantic Similarity Index (SSI). vennr-owned end-to-end
(the SSI is computed here, not by treemappr). Synchronous; the caller passes their
own OpenRouter key.

## Access & timeout
- **Direct function URL** `POST https://vennrgenerate-your-service-id-uc.a.run.app` — honors the
  function timeout (~9 min). **Use this for real runs.**
- Hosting rewrite `POST https://your-project-id.web.app/api/vennr/generate` — convenient but
  Firebase Hosting caps rewrite→function at ~60s; use only for tiny/fast jobs.

## Request
```jsonc
{
  "documents": ["text A", "text B", ...],   // 2–10 non-empty strings
  "model": "~google/gemini-flash-latest",   // OpenRouter id
  "apiKey": "sk-or-v1-...",                  // caller's OpenRouter key
  "options": {
    "temperature": 0,                        // USE 0 for eval/SSI: minimizes run-to-run noise
    "maxRounds": 100                         // safety cap
  }
}
```
Documents are labelled A, B, C, … in the order given.

## Response (HTTP 200) — `.vennr` v4
```jsonc
{
  "version": 4, "format": "vennr",
  "metadata": { "model",           // the requested id (may be a floating alias)
                "resolvedModel",    // the version it resolved to — use for reproducible benchmarking
                "docCount", "resultCount", "rounds",
                "stopReason", "complete",   // true iff the partition is total (see below)
                "compliance": { "detected","reprompts","enforced" },
                "contextModes", "generationTimeMs" },
  "ssi": {                                   // null iff no text at all
    "value": 0.42,                           // HEADLINE, signed −1..1
    "method": "signed_overlap_midpoint",
    "coverage": 0.61,                        // fraction of ALL text that is shared matter
    "perDoc": { "A": { "chars": 5100, "coverage": 0.93 },
                "B": { "chars": 1800, "coverage": 0.58 } },
    "dispersion": 0.20,                      // mean within-matter spread (3+ docs)
    "agreementMass": 0.55, "disagreementMass": 0.06,
    "totalChars": 6900
  },
  "contentWarning": null,                    // or { docs:[{label,reason,chars}], note }
  "documents": [ { "label":"A", "text":"..." }, ... ],
  "results": [                               // the partition (every char in exactly one item)
    { "id":0, "label":"O1", "groupKey":"A,B", "documents":["A","B"],
      "title":"neutral axis", "description":"...", "rationale":"...",
      "selections": { "A":["verbatim…"], "B":["verbatim…"] },
      "agreement": { "score": -0.60 } },     // k=2: {score}; k≥3: {mostSimilar,leastSimilar}
    { "id":34, "label":"U1", "groupKey":"B", "documents":["B"],
      "title":"...", "selections": { "B":["verbatim…"] } },  // unique: no agreement
    { "id":35, "label":"U2", "groupKey":"A", "documents":["A"],
      "title":"Unaccounted remainder", "swept":true,          // see "Completeness"
      "selections": { "A":["verbatim…"] } }
  ]
}
```

## Interpreting the SSI

**`value` ∈ [−1, 1]** — text-weighted signed mean of per-matter agreement, unique
matter counted as neutral (0). Anchors: **+1** same things (different words) · **0**
unrelated / neutral · **−1** opposed on everything. Identical construct for any N
(2-doc exact; 3+ uses each matter's least→most-similar envelope midpoint).

**`coverage` ∈ [0,1]** — fraction of the combined document text that is *shared*
subject matter. `value` alone can't separate cases; always read it **with coverage**:
- opposing docs → `value` negative, coverage **high**
- unrelated/orthogonal docs → `value` ≈ 0, coverage **low** (material routes to unique items)
- clean superset (A ⊂ B, perfect agreement) → `value` **==** coverage

**`perDoc[X].coverage`** — DIRECTIONAL: the fraction of X's *own* text that is shared =
"how much of X is contained in the other document(s)" = recall/containment of X. No
cancellation. Asymmetry is the containment signal (A 1.0 / B 0.58 ⇒ A ⊆ B).

### ⚠️ Coverage is *attribution*, not *endorsement*
`perDoc[X].coverage` measures how much of X the other document engages — it is
**direction-blind**. A document can heavily engage another *in order to rebut it*.
That surfaces as **high coverage + negative `value`**:

> Real case: synthesis vs a weak response → `perDoc[B].coverage 0.87` (synth
> addresses almost all of the weak response) but `value −0.34` (synth *disagrees*
> with it). The synth built *from* the response to *correct* it.

So to rank by "endorsed containment" (e.g. "which response did the synthesis adopt"),
**gate coverage by `sign(value)`** — high coverage with negative value is engagement,
not agreement. The signed `value` and the directional `coverage` are orthogonal and
meant to be read together.

**`agreementMass` / `disagreementMass`** — share of text pulling positive vs negative;
disambiguates a mid `value` ("uniformly mild" vs "strongly mixed, cancelling").

## `contentWarning` — prose-oriented; filter these
vennr's scoper is prose-oriented. It flags inputs it can't compare meaningfully so
callers can auto-route them out:
```jsonc
"contentWarning": { "docs": [ { "label":"B", "reason":"trivial", "chars":62 } ],
                    "note": "..." }
```
- `reason:"code"` — code/markup (near-identical code can false-read as orthogonal).
- `reason:"trivial"` — under ~150 trimmed chars (refusal/error/stub): no subject
  matter to overlap, so it correctly scores ~0 but isn't a meaningful comparison.

A correctly-scored `value 0` / all-unique result on a real-vs-degenerate pair is
*right*, not a bug — filter degenerate inputs upstream via this flag.

## Completeness — the partition is total
The loop guarantees **every character of every document lands in exactly one
result**. If the model converges early (a round accounts for no new text) or
declares itself exhausted while text remains, the harness *sweeps* each doc's
leftover into a per-document remainder item marked `"swept": true` (label `U#`,
title `"Unaccounted remainder"`, no agreement). This means:
- `metadata.complete === true` on any normal finish (`stopReason` `exhausted` /
  `fully-redacted`). It is only `false` for a genuinely interrupted run —
  `parse-error`, `error`, `timeout`, or a client-stopped run.
- **`stopReason: "no-results"`** — the model extracted *zero* subject-matter
  items (a whiff — common with weak models on messy/verbatim-hostile text).
  The run returns `ssi: null`, `complete: false`, and **no** swept items. The
  sweep deliberately does NOT fire here: dumping the whole input into
  "remainder" items would fabricate an all-unique `value 0` that's
  indistinguishable from a real "unrelated documents" verdict. Treat
  `no-results` as retry-with-a-stronger-model, not as SSI 0.
- **The SSI is trustworthy only when `complete === true`.** SSI mass is summed
  over *accounted* text; a `complete: false` response scored a partial partition
  and will overstate `coverage`. Gate on `complete` before trusting `ssi`.
- Swept remainder is real single-doc text (usually connective tails). It counts
  as neutral unique mass in the SSI, exactly like any other `U#` item. If you
  want to exclude harness-swept text from an analysis, filter `swept === true`.

## Short inputs — `stopReason: "short-doc-direct"`
When **2 documents** are given and the shorter one is ≤ ~200 trimmed chars (a
value, a formula, a one-line reference answer), vennr **skips decomposition** and
compares the two whole documents in a single direct-agreement call. Rationale:
terse inputs have too few tokens to split into multiple verbatim subject-matter
items, and the snap-to-sentence matcher rejects 1–2 token selections — so the
normal loop would drop the model's (correct) overlap and whiff. The result is one
`O1` item spanning both whole docs (`"shortDoc": true`) with the agreement score,
so `value` = that score and `coverage` = 100%; if the two are judged to address
different matters, you get two `U#` items and `value 0`. `complete: true`.

This is what makes **response-vs-reference correctness scoring** work on concise
answers (e.g. `"sodium chloride…"` vs `"NaCl"` → `value ~1.0`; a wrong answer →
negative). **Note:** inputs under 150 chars still carry the `contentWarning`
`"trivial"` flag — but with the bypass their `value` is now meaningful, so if you
were routing out `trivial` inputs to avoid false-poorFit, you can now trust the
signed `value` for them instead.

### N-doc mixed lengths — `stopReason: "short-doc-mixed"`
With **3+ documents**, a doc is treated as short if it's ≤150 trimmed chars OR
**< 10% of the median doc length** in the call (relative shortness — a 300c doc
among 5,000c docs has the same problem). Whether the decomposition model scores a
short doc as a (dis)agreeing participant or silos it as a unique topic is
**nondeterministic**, so short docs are scored deterministically instead:
- **≥2 long docs + ≥1 short** → the long docs decompose normally; each short doc
  is then scored in a direct call against the long-doc consensus and injected as
  a **scored participant** (an `O#` item listing the long docs in `documents` but
  carrying only the short doc's own verbatim in `selections` — so no long-doc text
  is double-counted; `shortDoc:true`), or a `U#` unique item if judged off-topic.
  So a dissenting stub reliably lands as **negative agreement** (surfacing in
  `disagreementMass` / `perDoc`) instead of vanishing.
- **<2 long docs** (all/mostly short) → one N-doc whole-doc **envelope** judgment
  (`value` = midpoint, `dispersion` = spread), same as the 2-doc bypass generalized.

Two consequences for consumers:
- **`contentWarning` is per-doc**: `reason:"trivial"` (<150c) or `reason:"short"`
  (relative-short). Drop a flagged doc's `perDoc` fields if you don't want it.
- **A short doc's `perDoc.coverage` is ~binary** (1.0 if it participated, 0 if
  off-topic) while the long docs stay continuous — don't compare the two
  granularities directly.
- Mass-weighting still applies: a tiny dissenting doc moves `value` only slightly
  (it can't dominate). Read `disagreementMass` / `perDoc` to detect it, not `value`
  alone.

## Model choice & cost
`~google/gemini-flash-latest` now resolves to **gemini-3.5-flash (~$1.50 / $9.00
per M)** — 15–22× the cost of cheap alternatives. For eval / batch scoring, **pass
a cheap `model` override**; vennr's decompose-and-score task shows **no quality
cliff at the ~$0.10/M tier on prose** (40-item response-vs-groundtruth pilot,
temp 0, AUC vs capable-judge correctness labels):

| model | in / out per M | correctness AUC | poorFit |
|---|---|---|---|
| `google/gemini-2.5-flash-lite` | $0.10 / $0.40 | 0.864 | 4/40 |
| `deepseek/deepseek-v4-flash` | $0.09 / $0.18 | 0.925 | 7/40 |

Caveats:
- **Verbatim fidelity is the risk, not reasoning.** Selections must be exact
  substrings; a model that paraphrases inflates the `no-results`/whiff rate. Track
  that rate as your go/no-go, not just value-correlation.
- **`gemini-2.5-flash-lite`** scores well on prose but has emitted **malformed JSON
  on citation/quote-dense inputs** (e.g. legal text) → `parse-error`. For
  quote-heavy corpora prefer **`deepseek-v4-flash`** or **`gemini-3.1-flash-lite`**
  (the latter verified equivalent to flash-latest on a hard prose pair, once the
  envelope-unwrap landed).
- Always **`temperature: 0`** for eval.

## Reliability notes
- **Set `temperature: 0`** for SSI/eval. The SSI math is deterministic given the
  results, but the underlying model selections vary with temperature. Even at 0,
  provider-side nondeterminism leaves a small floor. (Temperature 0 is now the
  hilink GUI default; the API still honors whatever you pass.)
- The loop retries on an empty round (guards against a round-1 sampling whiff that
  would otherwise return zero results), so legitimate prose should not false-poorFit.
- Order (A,B vs B,A) is only *approximately* invariant — the importance-ordering pass
  isn't symmetric.

## Batch / cost-sensitive use — bounding tail latency
Typical calls run ~10–60s, but a doomed call (one that ends up `poorFit`/all-unique)
can pay the *full* decomposition latency before returning nothing useful — a tail as
high as ~5 min was observed. There is intentionally **no early-abort heuristic**: you
can't cheaply prove two documents share no matter without attempting the comparison,
and any early bail-out would risk *false* poorFits (the exact failure this scoper was
hardened against). Instead, bound the tail with the levers you already control:
- **`temperature: 0`** — fewer wasted exploratory rounds, and required for eval anyway.
- **Avoid the `:online` model variant** (web grounding) unless you actually need it —
  it adds a per-call web-search step that dominates the worst-case latency. The engine
  appends `:online` to a colonless model id, so pass an explicit variant (e.g.
  `model:"…:nitro"`) or a colon-bearing id to opt out.
- **Cap `options.maxRounds`** (and rely on the function's `timeoutMs`) to put a hard
  ceiling on a pathological run. A capped run returns `stopReason:"max-rounds"` /
  `"timeout"` with `complete:false` — treat that like `no-results` (don't trust the
  partial `ssi`), and retry or route elsewhere.

`poorFit` is a **treemappr** concept, not vennr's — `/api/vennr/generate` returns the
raw `.vennr` (results + `ssi`); an all-unique result simply means no shared matter.
