# treemappr API — consumer guide

`POST /api/treemappr/score` — send 2–10 documents, get back a **Semantic
Similarity Index (SSI, −1..1 signed)** measuring how much the documents agree (+),
engage neutrally (0), or disagree (−), plus the
full per-level / per-partition breakdown that produced the score.

One call does everything: optional prep (PDF cleanup / atomize) → a "scoper"
finds the points the documents have in common → each shared point is scored on an
signed agreement scale (−1..1) → the leaf-level scores roll up into the headline SSI.

---

## 1. Endpoint & access

| | |
|---|---|
| **Method** | `POST` |
| **Content-Type** | `application/json` |
| **Auth** | None at the platform level — you pass your **own OpenRouter API key** in the body; it pays for the model calls. |
| **Response** | A single JSON body (synchronous; a heartbeat keeps the socket open for long runs). |

### Two URLs — pick by job size

| URL | Timeout | Use for |
|-----|---------|---------|
| **Direct function URL** `https://us-central1-your-project-id.cloudfunctions.net/treemapprScore` | honors the full **3600s** function timeout | **Real runs.** A typical 2–10 doc run takes minutes. Use this. |
| Hosting rewrite `https://your-project-id.web.app/api/treemappr/score` | **~60s** (Firebase Hosting caps rewrite→function calls; returns 502 past that — the heartbeat does **not** extend this cap) | Small/fast jobs only. |

> **Error handling note:** because the response uses a heartbeat that may flush a
> `200` before the work finishes, always check for a top-level `error` field in
> the JSON body, not just the HTTP status.

---

## 2. Request

```jsonc
{
  "documents": [                       // 2–10 items (exactly 2 if scoper = "contrastr")
    "plain text of document A",        // a string, OR…
    { "pdfUrl": "https://…/b.pdf" },   // …a PDF by URL, OR…
    { "pdfBase64": "<base64 bytes>" }  // …a PDF by inline base64
  ],
  "apiKey": "sk-or-v1-...",            // REQUIRED — your OpenRouter key
  "model": "~google/gemini-flash-latest", // optional; this is the default
  "options": {
    "scoper": "questionr",             // "questionr" (default) | "vennr" | "contrastr"
    "cleanr": false,                   // run cleanr on TEXT items first (PDFs are always cleaned)
    "atomizr": false,                  // false | true | { "level": 1 } — split into atomic sentences first
    "ssiLevel": "leaf",                // "leaf" (default) | "root" | integer X (X above leaf)
    "temperature": 1.0,                // optional
    "maxTiers": null,                  // optional cap on questionr recursion depth (cost bound)
    "agreementPrompt": {               // optional — override the signed agreement prompt
      "pair": "…template for 2-doc points…",   // {{k}} {{kMinus1}} {{labels}} {{label}} {{materials}}
      "multi": "…template for 3+-doc points…"  // omit either to keep that variant's built-in default
    }
  }
}
```

### `documents`
- 2–10 items. Each item is a plain string **or** a PDF reference
  (`{ "pdfUrl" }` or `{ "pdfBase64" }`). You can mix text and PDF items.
- `scoper: "contrastr"` requires **exactly 2** documents.

### `options.scoper` — how shared points are found
| scoper | Docs | What it does | SSI shape |
|--------|------|--------------|-----------|
| `questionr` *(default)* | 2–10 | Recursively discovers a multi-level tree of shared questions; scores each node's signed agreement itself. | Headline = signed SSI at the **leaf** cut (finest shared points, each once); `perLevel` gives every height-from-leaf level. `ssiLevel` picks the cut. |
| `vennr` | 2–10 | Single-pass Venn-style shared selections, signed-scored inline. | Single (leaf) level → that level's signed SSI. |
| `contrastr` | exactly 2 | Pairwise contrasts; treemappr signs-scores the partitions itself (no inline scores). | Single (leaf) level → that level's signed SSI. |

### `options` — prep chain (runs before the scoper)
- **PDF items are always cleaned** via the cleanr pipeline (there's no other way
  to get text out of a PDF). `cleanr` does not affect this.
- `cleanr: true` → also run cleanr on **text** items before scoring. Default
  `false` (text passed through verbatim).
- `atomizr: true` or `{ "level": 1 }` → split each (cleaned) document into atomic
  sentences before scoring. Only **level 1** is supported today; `level > 1`
  (summarization layers) returns `400`.

### `options.ssiLevel` — the headline cut
Scoring is always on for this endpoint (it's the point) — questionr scores each
sub-question **in-round** as it builds the tree, so every node is scored and the
SSI is re-cuttable at any level. `ssiLevel` only picks which cut the headline
`ssi.value` is computed over: `"leaf"` (default, finest), `"root"` (the first two
sub-questions, broadest), or an integer `X` (X levels above the leaf). SSI rises
toward `root` (coarser questions agree more), so this knob is "how granular is the
agreement claim." (`perLevel` always carries every level regardless.)

### `options.agreementPrompt` — custom signed prompt (advanced)
Each shared point is scored on the **signed −1..1** scale (`+1` same position,
`0` neutral/orthogonal, `−1` opposed; disagreement stays in the union). Two
structural variants — `pair` (exactly two documents) and `multi` (three or more,
returning a most-/least-similar envelope). Supply either (or both) to override the
built-in default; omit a key to keep its default. Placeholders: `{{k}}`,
`{{kMinus1}}`, `{{labels}}` (e.g. `A, B`), `{{label}}` (the point), `{{materials}}`
(each doc's text on the point). Keep the response-JSON shape so output stays parseable.

---

## 3. Response (HTTP 200)

```jsonc
{
  "ssi": {
    "value": 0.42,                     // HEADLINE: signed SSI at the cut, -1..1 (0 if poorFit)
    "method": "signed_overlap_midpoint",
    "level": "leaf",                   // the cut: "leaf" (default) | "root" | "N above leaf"
    "coverage": 1.0,                   // SYMMETRIC participation-balanced shared fraction (k·min/total); <1 when one doc has excess/unmatched material
    "coverageByDoc": { "A": 1.0, "B": 0.29 },  // DIRECTIONAL: fraction of each doc's material that is shared. A=first doc, B=second… Asymmetric: in a superset S⊇R, R≈1, S<1. Use for "does S cover R" anchors.
    "dispersion": 0.3,                 // mean most/least spread (intra-unit disagreement)
    "agreementMass": 0.55,             // fraction of material in agreeing overlap (val > 0)
    "disagreementMass": 0.13,          // fraction in opposing overlap (val < 0)
    "perLevel": [                       // signed SSI per height-from-leaf level (one entry for vennr/contrastr)
      { "levelIndex": 0, "heightFromLeaf": 0, "title": "Leaf level · most granular", "value": 0.42, "coverage": 1.0, "dispersion": 0.3 }
    ]
  },
  "poorFit": false,                    // true → no shared point across all docs; ssi.value = 0
  "scoper": "questionr",
  "treemappr": {                       // full breakdown, for traceability
    "documents": [ { "label": "A", "chars": 194 } ],
    "partitions": [
      {
        "id": "1", "heightFromLeaf": 0,
        "question": "the shared point being compared",
        "labels": ["A", "B", "C"],     // which docs participate
        "agreement": { "mostSimilar": { "pair": ["A","B"], "score": 0.9 }, "leastSimilar": { "pair": ["A","C"], "score": -0.2 } },  // signed envelope (k>=3); { "score": 0.9 } for k=2
        "valence": 0.35,               // signed midpoint, -1..1
        "chars": 312,
        "rationale": "model's reasoning (where available)"
      }
    ]
  },
  "source": { "format": "questionr" }, // the raw scoper output, incl. per-node agreement (re-openable)
  "meta": {
    "model": "~google/gemini-flash-latest",
    "calls": 0,                        // treemappr's own scoring calls (0 for questionr/vennr — they embed scores; >0 for contrastr)
    "docCount": 3,
    "scoperRounds": 12,                // scoper's own model calls/rounds
    "prep": [                          // per-doc prep provenance
      { "index": 0, "label": "A", "pdf": false, "cleaned": false, "atomized": false, "chars": 194 }
    ]
  }
}
```

**The number you want is `ssi.value`** — a **signed** index in **−1..1**:
`+1` = the documents engage the shared points and *agree*, `0` = they engage them
*neutrally* (or agreement and disagreement cancel), `−1` = they engage and
*oppose*. It's measured at the **leaf** cut by default (finest shared points, each
scored once); `ssi.level` says which cut. `value` is **coverage-insensitive** by
design — it's agreement *on the shared ground*, not overall similarity. Two
companion axes carry the rest: **`coverage`** (0..1 — the participation-balanced
shared fraction: per point, the matched core is `k·min` of the participants'
char-mass, so one document's *excess* over the others, e.g. a superset's extra
material, counts as unshared and pulls coverage down even though `value` stays
high) and **`dispersion`** (how much the most- and least-aligned pairs diverge
within a point). `ssi.perLevel` gives the signed SSI at every height-from-leaf
level. Disagreement is *signal that stays in the union* — it pushes `value`
negative, it does **not** lower `coverage`. To approximate an overall-similarity
number, fold the two yourself (e.g. `value` shrunk toward 0 by `1−coverage`).

**`ssi.coverageByDoc`** (directional): the symmetric `coverage` can't tell "S
covers R" from "R covers S." `coverageByDoc[X]` is the fraction of document X's
own material that lies in the shared core. For a synthesis S that is a superset
of a response R (passed as `documents:[S, R]`): `coverageByDoc.B` (R) ≈ 1 — the
response is fully captured — while `coverageByDoc.A` (S) < 1 — only part of the
synthesis came from R. The two directions answer different questions:
- **`coverageByDoc.B`** = "is R captured by S" (completeness). **Saturates at 1.0**
  when S comprehensively covers all its sources — so it's a *poor* ordinal signal.
- **`coverageByDoc.A`** = "how much of S is built from R" (attribution). **Does not
  saturate** when S is comprehensive — this is the discriminating direction.

So to rank *"which response is the synthesis more built from / closer to?"*, put
the synthesis FIRST (`documents:[S, R]`) and compare **`coverageByDoc.A`** across
responses — `A(top) > A(bottom)` is the non-trivial anchor. (Empirically this
de-saturates exactly the cases where `value` and `coverageByDoc.B` both pin at
1.0.) Keyed by doc label in input order: A = first, B = second, …. Everything
under `treemappr.partitions` explains *why* — each shared point, who
participates, its signed agreement, and its contribution.

### `poorFit`
When the documents share no common point (questionr finds no single shared
question, or vennr/contrastr find no multi-document partition), the response is:
`poorFit: true`, `ssi.value: 0`, a `reason` string, and empty
`treemappr.partitions`. This is a valid `200`, not an error.

---

## 4. Errors

| Status | When |
|--------|------|
| `400` | Missing/invalid `apiKey`; `documents` not an array of 2–10; a document that isn't a non-empty string or `{pdfUrl}`/`{pdfBase64}`; unknown `scoper`; `contrastr` with ≠2 docs; `atomizr.level > 1`. |
| `405` | Non-`POST` method. |
| `500` | Engine failure — body is `{ "error", "detail" }`. |

Also: even on `200`, check for a top-level `error` field (see the heartbeat note in §1).

---

## 5. Examples

### Minimal — two text documents (curl)
```bash
curl -X POST https://us-central1-your-project-id.cloudfunctions.net/treemapprScore \
  -H "Content-Type: application/json" \
  -d '{
    "apiKey": "sk-or-v1-...",
    "documents": [
      "The treaty was signed in 1648, ending the war.",
      "Hostilities concluded with the 1648 peace agreement."
    ]
  }'
```

### Two PDFs, cleaned + atomized, vennr scorer (JavaScript)
```js
const res = await fetch(
  "https://us-central1-your-project-id.cloudfunctions.net/treemapprScore",
  {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      apiKey: process.env.OPENROUTER_KEY,
      documents: [
        { pdfUrl: "https://example.com/paper-a.pdf" },
        { pdfUrl: "https://example.com/paper-b.pdf" },
      ],
      options: { scoper: "vennr", atomizr: { level: 1 } },
    }),
  }
);
const data = await res.json();
if (data.error) throw new Error(data.error);   // heartbeat-safe check
console.log("Agreement (leaf SSI):", data.ssi.value);
for (const p of data.treemappr.partitions) {
  console.log(`  ${p.ssi.toFixed(2)}  ${p.question}  [${p.labels.join(",")}]`);
}
```

---

## 6. Cost & timing

- You pay OpenRouter for every model call: the scoper's calls (`meta.scoperRounds`)
  — for questionr the signed agreement is scored **in-round** (no extra calls
  beyond the division rounds); vennr scores inline. `meta.calls` is treemappr's
  *own* scoring, which is `0` for questionr/vennr (they embed scores) and `>0`
  only for contrastr (scored by treemappr). **Plus** any prep (cleanr/atomizr)
  calls. `options.maxTiers` caps questionr depth.
- Runs are typically minutes. Always use the **direct function URL** (§1) so you
  aren't cut off at the Hosting 60s cap.
