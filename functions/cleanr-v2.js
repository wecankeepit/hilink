/**
 * cleanr v2 engine — concurrent verbatim clean + spine alignment (Module 3).
 *
 * The LLM produces a clean reading-order BODY (verbatim words, furniture removed,
 * delete + reorder — never reworded). We then MECHANICALLY align that body back
 * to the coordinate spine (Module 1) to derive an ordered list of verbatim main
 * spans, each with exact {page,bbox} (Module 2). Alignment enforces the
 * no-reword invariant: any body text that doesn't align to the source is flagged
 * as inserted (a model error), never silently trusted.
 *
 * Large inputs are sectioned and cleaned CONCURRENTLY (the v1 540s scaling fix).
 *
 * No DOM, no network beyond the OpenRouter call. See cleanr-v2-plan.md.
 */

const { parseModelJson } = require("./atomizr-engine");
const { sectionRawText, DEFAULT_CLEAN_PROMPT } = require("./cleanr-engine");
const { prepareSpine, coveringTokens, tokensToRegions, mapSpans, positionInSpan } = require("./cleanr-map");

const { aiFetch } = require("./ai");
const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
const MAX_RETRIES = 3;
const SECTION_MAX_TOKENS = 24000;
const DEFAULT_CONCURRENCY = 8;

// v2 clean prompt: verbatim delete + reorder body, plus references WITH the
// citing context. Kept in sync with public/app.js (DEFAULT_CLEAN_PROMPT_V2).
const DEFAULT_CLEAN_PROMPT_V2 = `You are preparing a document for careful reading. The text below was extracted from a PDF in reading order, and contains mechanical and structural noise.

## Raw text
"""
{{rawText}}
"""

## Your task
Produce two things.

### body
The document's main reading content as clean, continuous prose. Reproduce the wording EXACTLY — copy it verbatim, word for word. You may ONLY (a) delete noise and (b) reorder text into correct reading order. You may NOT paraphrase, summarize, reword, correct, modernize, complete, or add anything; do not change spelling, numbers, or punctuation within the words you keep. Specifically:
- KEEP the document's title and genuine section headings (e.g. "Introduction", "Results", "Phenotype classification") on their own lines — these are reading content, not furniture.
- Delete page furniture: running headers/footers, page numbers, citation-line headers (such as "Cite as: ..."), journal/issue lines, divider rules, and other repeated boilerplate that is not reading content.
- A bibliography or reference list (a numbered or formatted list of cited works, e.g. under a "References" or "Bibliography" heading) is reference apparatus, NOT body — exclude it from the body entirely; capture its entries under references.
- Rejoin words split across a line break by hyphenation (e.g. "con-" + "stitutional" -> "constitutional").
- Put text into the intended reading order (e.g. across columns or around a figure), and drop the footnote/citation apparatus and in-text reference markers from the body (collect them under references) — UNLESS a footnote is substantive (a real argument, not a bare source citation), in which case keep its words in the body at its anchor point.

### references
List citations to EXTERNAL works — a footnote/endnote, a bibliography entry, or an in-text citation of a work (with author/title/venue/year) that a reader could track down online or at a library. Do NOT list, even when they carry a citation marker: metric or method names (e.g. "BERT Score", "AdamW", "ROUGE-2"), dataset/model/tool names (e.g. "OpenCLIP", "VerSe"), bare concepts, or pointers INTERNAL to this document (e.g. "Supplementary Table 8", "Fig. 3", "Extended Data"). For EACH distinct external work, give:
- "reference": the full citation/description of the cited work, verbatim where possible (for a bibliography entry, include its number/label).
- "contexts": every place the body invokes it, each as { "quote": the sentence (verbatim) that makes the reference, "marker": the in-text marker if any (e.g. "1", "[7]") }.

Respond with exactly ONE JSON object. No other text:
{"body": "clean verbatim reading-order prose ...", "references": [{"reference": "...", "contexts": [{"quote": "...", "marker": "1"}]}]}`;

// ── normalized spine index (whitespace + smart-char folding) ──
// The LLM body collapses whitespace and may swap smart quotes/dashes; the spine
// text has the raw layout whitespace. Match in a folded projection, then recover
// exact spine offsets (and thus tokens/coords) from the match.

function foldChar(ch) {
  if (/\s/.test(ch)) return " ";
  return ch.normalize("NFKC")
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    .replace(/[–—−]/g, "-");
}

// Build folded text of `s` with maps from each folded char back to the original
// [start,end) range it came from. Whitespace runs collapse to a single space.
function buildFold(s) {
  let norm = "";
  const startMap = [];
  const endMap = [];
  const n = s.length;
  let i = 0;
  while (i < n) {
    // Canonicalize intra-word dashes for matching: a dash (any kind) between two
    // letters — with or without intervening whitespace — is dropped along with
    // that whitespace. This makes alignment robust to the soft-hyphen vs
    // compound-dash ambiguity ("con-\nstitutional"->"constitutional" AND
    // "vision–\nlanguage"->"vision–language" both canonicalize to one token), no
    // matter which way the LLM rejoined it. The recovered main text is still the
    // verbatim spine slice (dashes intact) — only the match key is canonicalized.
    if (/[-‐-―−]/.test(s[i]) && norm.length && /[A-Za-z]/.test(norm[norm.length - 1])) {
      let j = i + 1;
      while (j < n && /\s/.test(s[j])) j++;
      if (j < n && /[A-Za-z]/.test(s[j])) { i = j; continue; }
    }
    if (/\s/.test(s[i])) {
      const st = i;
      while (i < n && /\s/.test(s[i])) i++;
      norm += " "; startMap.push(st); endMap.push(i);
      continue;
    }
    const f = foldChar(s[i]);
    for (let k = 0; k < f.length; k++) { norm += f[k]; startMap.push(i); endMap.push(i + 1); }
    i++;
  }
  return { norm, startMap, endMap };
}

/**
 * Align an LLM clean body to the coordinate spine, deriving an ordered list of
 * maximal VERBATIM runs (delete+reorder tolerated, no rewording). Each run is a
 * main[] entry: the source text + {page,bbox} regions. Body text that can't be
 * matched to the source is recorded as `inserted` (no coords) and lowers
 * coverage.
 *
 * @param {string} body - LLM clean body
 * @param {{text:string,tokens:Array}} spine
 * @param {object} [opts] - { minRun=14 }
 * @returns {{main:Array, inserted:string[], coverageRatio:number}}
 */
function alignToSpine(body, spine, opts = {}) {
  const minRun = opts.minRun || 14; // min folded-char run to accept as a match
  const sp = prepareSpine(spine);
  const fold = buildFold(spine.text);
  const S = fold.norm;
  const consumed = new Uint8Array(S.length);
  const Bf = buildFold(body);
  const B = Bf.norm;

  const main = [];
  const inserted = [];
  let i = 0, order = 0, matched = 0, runStart = -1;

  const flush = (end) => {
    if (runStart === -1) return;
    const a = Bf.startMap[runStart], b = Bf.endMap[Math.min(end, Bf.endMap.length - 1)];
    const seg = body.slice(a, b).trim();
    if (seg.replace(/[^A-Za-z0-9]/g, "").length >= 6) inserted.push(seg.slice(0, 100));
    runStart = -1;
  };

  // first occurrence of `sub` in S at/after a not-fully-consumed location
  const findUnconsumed = (sub) => {
    let from = 0, pos, first = -1;
    while ((pos = S.indexOf(sub, from)) !== -1) {
      if (first === -1) first = pos;
      let used = true;
      for (let k = pos; k < pos + sub.length; k++) if (!consumed[k]) { used = false; break; }
      if (!used) return pos;
      from = pos + 1;
    }
    return first; // all consumed -> fall back to first; -1 if none
  };

  while (i < B.length) {
    // longest L>=minRun with B[i..i+L) present (and not all-consumed) in S
    let lo = minRun, hi = Math.min(B.length - i, 6000), bestL = 0, bestPos = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const pos = findUnconsumed(B.slice(i, i + mid));
      if (pos >= 0) { bestL = mid; bestPos = pos; lo = mid + 1; } else hi = mid - 1;
    }
    if (bestL >= minRun && bestPos >= 0) {
      flush(i);
      for (let k = bestPos; k < bestPos + bestL; k++) consumed[k] = 1;
      const sStart = fold.startMap[bestPos];
      const sEnd = fold.endMap[bestPos + bestL - 1];
      const regions = tokensToRegions(coveringTokens(sp, sStart, sEnd));
      const primary = regions[0] || null;
      main.push({
        id: order, order: order, text: spine.text.slice(sStart, sEnd).trim(),
        page: primary ? primary.page : null,
        bbox: primary ? primary.bbox : null,
        regions, spineRange: [sStart, sEnd],
      });
      order++; matched += bestL; i += bestL;
    } else {
      if (runStart === -1) runStart = i;
      i++;
    }
  }
  flush(i);
  return { main, inserted, coverageRatio: B.length ? Math.round((matched / B.length) * 1000) / 1000 : 1 };
}

// ── model call (reasoning-aware) ──

async function callOpenRouter(prompt, apiKey, model, options = {}) {
  const temperature = options.temperature ?? 0.2;
  const maxTokens = options.maxTokens ?? SECTION_MAX_TOKENS;
  const reasoning = options.reasoning;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const body = { model, messages: [{ role: "user", content: prompt }], temperature, max_tokens: maxTokens };
    if (reasoning) body.reasoning = reasoning;
    const res = await aiFetch(OPENROUTER_API_URL, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://your-project-id.web.app",
        "X-Title": "hilink-cleanr-v2",
      },
      body: JSON.stringify(body),
    });
    if (res.status === 429 || res.status >= 500) {
      if (attempt === MAX_RETRIES) throw new Error(`API error ${res.status} after ${MAX_RETRIES} retries`);
      await new Promise((r) => setTimeout(r, Math.min(3000 * Math.pow(2, attempt - 1), 15000)));
      continue;
    }
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      throw new Error(e.error?.message || `HTTP ${res.status}`);
    }
    const data = await res.json();
    if (!data.choices || !data.choices.length) throw new Error("No response from model");
    return { content: (data.choices[0].message?.content || "").trim(), finish: data.choices[0].finish_reason };
  }
}

function buildCleanPromptV2(rawText, template) {
  return ((template && template.trim()) ? template : DEFAULT_CLEAN_PROMPT_V2).replace(/\{\{rawText\}\}/g, rawText);
}

function parseCleanV2(rawText) {
  const obj = parseModelJson(rawText) || {};
  const body = typeof obj.body === "string" ? obj.body : "";
  let refs = obj.references || obj.refs || [];
  if (!Array.isArray(refs)) refs = [];
  const references = refs.map((r) => {
    if (typeof r === "string") return { reference: r, contexts: [] };
    const contexts = Array.isArray(r.contexts) ? r.contexts.map((c) => ({
      quote: String((c && (c.quote || c.text || c.sentence)) || ""),
      marker: c && c.marker != null ? String(c.marker) : null,
    })).filter((c) => c.quote.trim()) : [];
    return { reference: String((r && (r.reference || r.text || r.citation)) || "").trim(), contexts };
  }).filter((r) => r.reference);
  return { body, references };
}

// Run an array of async thunks with a concurrency cap, preserving order.
async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const idx = next++;
      out[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Clean ONE section into { body, references } (a single LLM call). Used by the
 * per-section endpoint so the client can orchestrate + render progressively.
 * @returns {Promise<{body:string, references:Array, truncated:boolean}>}
 */
async function cleanSection(sectionText, model, apiKey, options = {}) {
  const { content, finish } = await callOpenRouter(
    buildCleanPromptV2(sectionText, options.promptTemplate), apiKey, model,
    {
      temperature: options.temperature ?? 0.2,
      reasoning: options.reasoning === undefined ? { effort: "low" } : options.reasoning,
      // generous ceiling so reasoning models don't truncate on dense sections
      maxTokens: options.maxTokens ?? 48000,
    }
  );
  const parsed = parseCleanV2(content);
  return { body: parsed.body, references: parsed.references, truncated: finish === "length" };
}

/**
 * Clean raw text into per-section { body, references }, CONCURRENTLY.
 * @returns {{ sections:number, bodies:string[], references:Array, truncated:number }}
 */
async function cleanConcurrent(rawText, model, apiKey, options = {}) {
  const sections = sectionRawText(rawText, options.sectionChars);
  const callOpts = {
    temperature: options.temperature ?? 0.2,
    reasoning: options.reasoning === undefined ? { effort: "low" } : options.reasoning,
    maxTokens: options.maxTokens,
  };
  let truncated = 0;
  const results = await pool(sections, options.concurrency || DEFAULT_CONCURRENCY, async (sec) => {
    const { content, finish } = await callOpenRouter(buildCleanPromptV2(sec, options.promptTemplate), apiKey, model, callOpts);
    if (finish === "length") truncated++;
    return parseCleanV2(content);
  });
  return {
    sections: sections.length,
    bodies: results.map((r) => r.body).filter(Boolean),
    references: results.flatMap((r) => r.references),
    truncated,
  };
}

// ── Module 4: global meta reconciliation ──

/**
 * Locate the bibliography / reference-list region in the reading-order text:
 * the text from the last "References"/"Bibliography"/"Notes"/"Works Cited"
 * heading to the end. Falls back to the trailing slice when no heading is found.
 * @returns {{text:string, start:number, found:boolean}}
 */
function detectBibliography(spineText, opts = {}) {
  const cap = opts.regionCap || 12000; // max chars to take per reference list
  const lines = spineText.split("\n");
  const headingRe = /^\s*(references|bibliography|works cited|literature cited|notes and references)\s*$/i;
  const heads = [];
  let charPos = 0;
  for (const line of lines) {
    if (headingRe.test(line)) heads.push(charPos);
    charPos += line.length + 1;
  }
  if (heads.length) {
    // Gather every reference list (main paper + supplement, etc.): from each
    // heading to the next heading or +cap, whichever is sooner. Concatenate.
    const parts = heads.map((h, idx) => {
      const next = idx + 1 < heads.length ? heads[idx + 1] : spineText.length;
      return spineText.slice(h, Math.min(next, h + cap));
    });
    return { text: parts.join("\n\n"), start: heads[0], found: true, regions: heads.length };
  }
  const frac = opts.fallbackFraction || 0.18;
  const start = Math.floor(spineText.length * (1 - frac));
  return { text: spineText.slice(start), start, found: false, regions: 0 };
}

const RECONCILE_PROMPT = `You are reconciling the reference apparatus of a document into its UNIQUE cited works.

## Bibliography (the document's list of cited works, may be numbered)
"""
{{bibText}}
"""

## In-text citations found in the body (each: the marker, then the sentence that cites)
{{invocations}}

## Task
Output the document's unique EXTERNAL referenced works. For each:
- "reference": the work's full description from the bibliography, verbatim (include its number/label if present).
- "marker": its bibliography number/label, if any.
- "citedBy": every in-text sentence that cites this work — match by marker number/label — each as { "quote": the sentence verbatim, "marker": the in-text marker }.
Include a bibliography work even if no in-text citation was found (empty citedBy). EXCLUDE anything that is not a citation to an external work a reader could track down: metric/method/tool/model/dataset names and pointers internal to this document (e.g. "Supplementary Table 8", "Fig. 3").
Order references by bibliography number when available.

Respond with exactly ONE JSON object. No other text:
{"references": [{"reference": "...", "marker": "12", "citedBy": [{"quote": "...", "marker": "12"}]}]}`;

function buildReconcilePrompt(bibText, invocations) {
  const inv = invocations.map((c) => `- [${c.marker != null ? c.marker : "?"}] ${c.quote}`).join("\n");
  return RECONCILE_PROMPT
    .replace("{{bibText}}", bibText || "(none found)")
    .replace("{{invocations}}", inv || "(none)");
}

function parseReconcile(rawText) {
  const obj = parseModelJson(rawText) || {};
  // On truncation, parseModelJson may salvage a bare ARRAY of the ref objects
  // (the wrapping {"references":...} never closed) — accept that shape too.
  let refs = Array.isArray(obj) ? obj : (obj.references || obj.refs || []);
  if (!Array.isArray(refs)) refs = [];
  return refs.map((r) => ({
    reference: String((r && (r.reference || r.text || r.citation)) || "").trim(),
    marker: r && r.marker != null ? String(r.marker) : null,
    citedBy: Array.isArray(r && r.citedBy) ? r.citedBy.map((c) => ({
      quote: String((c && (c.quote || c.text || c.sentence)) || ""),
      marker: c && c.marker != null ? String(c.marker) : null,
    })).filter((c) => c.quote.trim()) : [],
  })).filter((r) => r.reference);
}

/**
 * Reconcile messy per-section references into unique cited works with their
 * citing contexts, via one global LLM pass informed by the detected
 * bibliography region. Denoises (drops metric/method/internal pointers).
 *
 * @param {Array} perSectionRefs - from cleanConcurrent().references
 * @param {string} spineText - reading-order text (for bibliography detection)
 * @param {string} model
 * @param {string} apiKey
 * @param {object} [opts] - { reasoning, temperature, bibText }
 * @returns {Promise<{references:Array, bibliographyFound:boolean}>}
 */
async function reconcileReferences(perSectionRefs, spineText, model, apiKey, opts = {}) {
  const bib = opts.bibText != null ? { text: opts.bibText, found: true } : detectBibliography(spineText || "");
  // gather all in-text invocations (dedupe identical quote+marker)
  const seen = new Set();
  const invocations = [];
  for (const r of (perSectionRefs || [])) {
    for (const c of (r.contexts || [])) {
      const key = (c.marker || "") + " " + c.quote;
      if (c.quote && c.quote.trim() && !seen.has(key)) { seen.add(key); invocations.push(c); }
    }
  }
  const { content, finish } = await callOpenRouter(
    buildReconcilePrompt(bib.text, invocations), apiKey, model,
    { temperature: opts.temperature ?? 0.2, reasoning: opts.reasoning === undefined ? { effort: "low" } : opts.reasoning, maxTokens: opts.reconcileMaxTokens ?? 48000 }
  );
  const references = parseReconcile(content);
  return { references, bibliographyFound: !!bib.found, truncated: finish === "length" };
}

// ── Module 5: assemble canonical .cleanr JSON ──

const CLEANR_V2_SCHEMA_VERSION = 2;

/**
 * Attach source coordinates to a reconciled reference's citing contexts: map
 * each citing quote to its {page,bbox} via the spine, and locate the marker
 * within the quote (posInQuote). Returns a new references array.
 */
function mapMetaCoords(references, spine) {
  const sp = prepareSpine(spine);
  const fold = buildFold(spine.text);
  const S = fold.norm;

  // Match a citing quote against the spine via the folded projection (tolerant
  // of whitespace/dash differences). Whole-quote first; longest-prefix fallback
  // (a quote may end past a deletion, e.g. a dropped marker). Returns coords.
  const matchQuote = (quote) => {
    const qf = buildFold(quote).norm.trim();
    if (qf.length < 6) return null;
    let idx = S.indexOf(qf), len = qf.length;
    if (idx < 0) {
      let lo = 12, hi = qf.length, bestL = 0, bestPos = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const pos = S.indexOf(qf.slice(0, mid));
        if (pos >= 0) { bestL = mid; bestPos = pos; lo = mid + 1; } else hi = mid - 1;
      }
      if (bestL < 12) return null;
      idx = bestPos; len = bestL;
    }
    const sStart = fold.startMap[idx], sEnd = fold.endMap[idx + len - 1];
    const regions = tokensToRegions(coveringTokens(sp, sStart, sEnd));
    const primary = regions[0] || null;
    return { page: primary ? primary.page : null, bbox: primary ? primary.bbox : null, regions };
  };

  return references.map((r) => {
    const citedBy = r.citedBy.map((c) => {
      const m = matchQuote(c.quote) || {};
      return {
        quote: c.quote,
        marker: c.marker,
        page: m.page != null ? m.page : null,
        bbox: m.bbox || null,
        regions: m.regions || [],
        posInQuote: positionInSpan(c.quote, c.marker),
      };
    });
    return { reference: r.reference, marker: r.marker, citedBy };
  });
}

function buildCleanrV2File({ spine, main, references, source, model, metadata }) {
  return {
    schemaVersion: CLEANR_V2_SCHEMA_VERSION,
    mode: "cleanr",
    source: Object.assign({ kind: "pdf", engine: "pymupdf" }, source || {}),
    main: main.map((m) => ({ id: m.id, order: m.order, text: m.text, page: m.page, bbox: m.bbox, regions: m.regions })),
    meta: references,
    nonlang: [], // Module 7
    metadata: Object.assign({ generatedAt: null, model: model || null }, metadata || {}),
  };
}

/**
 * Full v2 pipeline: spine -> canonical .cleanr JSON.
 * Orchestrates Module 3 (concurrent clean + align) and Module 4 (reconcile),
 * then maps meta contexts to coordinates and assembles the artifact.
 *
 * @param {{text:string, tokens:Array, source?:object}} spine - from /spine.
 *   For pasted text, pass { text, tokens: [] } (main/meta will have null coords).
 * @param {string} model
 * @param {string} apiKey
 * @param {object} [opts] - { reasoning, concurrency, temperature, onProgress }
 * @returns {Promise<object>} the .cleanr JSON
 */
async function runCleanrV2(spine, model, apiKey, opts = {}) {
  const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : () => {};

  onProgress("clean", null, null);
  const clean = await cleanConcurrent(spine.text, model, apiKey, opts);

  onProgress("align", null, null);
  const body = clean.bodies.join("\n\n");
  const aligned = alignToSpine(body, spine, { minRun: opts.minRun });

  onProgress("reconcile", null, null);
  const recon = await reconcileReferences(clean.references, spine.text, model, apiKey, opts);
  const meta = mapMetaCoords(recon.references, spine);

  const coordsResolved = aligned.main.filter((m) => m.page != null).length;
  return buildCleanrV2File({
    spine,
    main: aligned.main,
    references: meta,
    source: Object.assign({}, spine.source, {
      rawCharCount: spine.text.length,
      tokenCount: (spine.tokens || []).length,
      bodyCharCount: body.length,
    }),
    model,
    metadata: {
      model,
      sections: clean.sections,
      truncatedSections: clean.truncated,
      referenceCount: meta.length,
      bibliographyFound: recon.bibliographyFound,
      fidelity: {
        coverageRatio: aligned.coverageRatio,
        inserted: aligned.inserted.length,
        insertedSnippets: aligned.inserted,
      },
      coords: { mainRuns: aligned.main.length, withCoords: coordsResolved },
    },
  });
}

module.exports = {
  DEFAULT_CLEAN_PROMPT_V2,
  DEFAULT_CONCURRENCY,
  CLEANR_V2_SCHEMA_VERSION,
  buildFold,
  alignToSpine,
  buildCleanPromptV2,
  parseCleanV2,
  cleanSection,
  cleanConcurrent,
  pool,
  // Module 4
  detectBibliography,
  buildReconcilePrompt,
  parseReconcile,
  reconcileReferences,
  // Module 5
  mapMetaCoords,
  buildCleanrV2File,
  runCleanrV2,
};
