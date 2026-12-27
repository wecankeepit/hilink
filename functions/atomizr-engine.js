/**
 * Atomizr engine — Layer 1 of the two-layer pipeline (see two-layer-plan.md).
 *
 * No DOM, no browser APIs. Takes ONE document in, returns a flat, ordered
 * sequence of self-contained sentences ("atoms"), each anchored to the exact
 * verbatim span(s) it was drawn from.
 *
 * This is the single source of truth for:
 *   - the atomizr prompt template
 *   - response parsing
 *   - the atom normalization (id / ordinal / sentence / spans)
 *   - the .atomizr file schema
 *
 * Consumers: hilink GUI (app.js, atomizr mode), API endpoint (index.js),
 * the two-layer prototype, Colab notebooks.
 */

const ATOMIZR_SCHEMA_VERSION = 1;

const { aiFetch } = require("./ai");
const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
const MAX_RETRIES = 3;

// Domain-agnostic Layer-1 template. Kept verbatim-identical to
// DEFAULT_ATOMIZR_PROMPT in public/app.js so the GUI and API behave the same.
const DEFAULT_ATOMIZR_PROMPT = `You are a careful reader and subject matter expert restating a document as a flat, ordered sequence of complete sentences, and separately surfacing the document's reference apparatus.

## Document
"""
{{docText}}
"""

## Main flow ("sentences")
Restate the document as a flat, ordered sequence of nothing but complete sentences that retain the full meaning of the document without relying on any structural or fragmentary information such as headings, tables, etc. Each sentence must stand on its own without relying on any other sentence: carry the sense of any governing heading or context into every sentence beneath it. Emit one sentence per distinct point, in document order; do not merge separate facts, findings, or recommendations into a single sentence.

Read the document ALOUD: include the prose and the visible anchor text of hyperlinks, but do NOT voice citation markers (such as "(Smith 2020)", "[1]", or a superscript footnote number), URLs, or bibliography lines — those belong to the reference apparatus below. A substantive note (a qualification, exception, elaboration, or any claim about the world, even when placed in a footnote) IS main-flow content: restate it as an ordinary sentence at the point it is referenced, and let that sentence own both its in-text marker and the note's text. Navigational apparatus (an index or table-of-contents) is also main-flow content.

## Reference apparatus ("references")
Separately, list the document's SOURCE and PROVENANCE references — in-text citations together with their bibliography entries, source-only footnotes/endnotes, and hyperlink targets — as one complete sentence each, in order of first invocation. Each such sentence is about the document's act of referencing, and carries its link back to the body by RESTATING, in prose, the claim or passage it attaches to — never by a number, marker, or identifier. Use the citation frame, adapting the verb to the reference's role:
- Formal citation: "The document supported its statement that [restated claim] by citing [work: author, year, title, and venue or publisher as specified]."
- Hyperlink (same frame): "The document supported its statement that [restated passage containing the anchor text] by citing [web domain]'s page on [meaning inferred from the URL and page]."
If the document has a References, Notes, or Bibliography heading, make the FIRST reference sentence a framing sentence that owns that heading's text; if there is no such heading in the document, do not invent one.

## Spans (both arrays)
Anchor every sentence in BOTH arrays to the exact verbatim span(s) it was drawn from. Spans MUST be exact substrings of the document above, and ACROSS BOTH ARRAYS the spans must tile the document — every meaningful character belongs to exactly one sentence's span. Citation markers, URLs, and bibliography lines are meaningful and are owned by the reference sentence that resolves them. A substantive note's marker is owned by the main-flow sentence that absorbs it. The visible anchor text of a hyperlink is voiced and is owned by its main-flow sentence (the reference sentence only quotes it, it does not own it). Markdown or HTML link syntax (the brackets and parentheses around a link) is not meaningful and is left unowned.

Respond with exactly ONE JSON object. No other text:
{"sentences": [{"ordinal": 0, "sentence": "...", "spans": ["exact verbatim text"]}, ...], "references": [{"ordinal": 0, "sentence": "...", "spans": ["exact verbatim text"]}, ...]}`;

// Domain-agnostic Layer-N (summarization) template. Each subsequent atomizr
// "level" runs this on the previous level's sentences, producing a shorter flat
// sequence that tiles the input by source index. Kept verbatim-identical to
// DEFAULT_SUMMARIZE_PROMPT in public/app.js so the GUI and API behave the same.
const DEFAULT_SUMMARIZE_PROMPT = `You are a careful reader and subject matter expert summarizing an ordered, numbered list of sentences into a shorter flat sequence of complete sentences.

## Sentences
Each line below is one numbered source sentence (index 0 to {{maxIndex}}):
"""
{{sentences}}
"""

## Your task
Produce a SHORTER, flat, ordered sequence of nothing but complete sentences that together summarize ALL of the source sentences above, preserving their overall meaning. Each summary sentence must stand on its own without relying on any other sentence. Reduce the count by grouping closely related source sentences into a single higher-level sentence; do not merge unrelated points, and introduce no information that is not present in the sources.

Group by MEANING, not by position. A single summary may own source sentences that are scattered far apart (for example a theme that recurs at indices 2, 9, and 15), or an adjacent run — whichever the meaning dictates. Adjacency is never a goal and is never required; it is only ever incidental to grouping by meaning.

The one inviolable requirement is FULL, EXACT coverage (tiling): every source index from 0 to {{maxIndex}} is owned by exactly one summary sentence — none omitted (coverage) and none owned by two summaries (partition).

List each summary's sources in ascending order, and order the summary sentences by the lowest source index each one owns.

Respond with exactly ONE JSON object. No other text:
{"summaries": [{"ordinal": 0, "sentence": "...", "sources": [0, 3, 7]}, ...]}`;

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

function recoverTruncatedJson(text) {
  const objects = [];
  let depth = 0, start = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "\\") i++;
        i++;
      }
      continue;
    }
    if (ch === "{") { if (depth === 0) start = i; depth++; }
    else if (ch === "}") {
      depth--;
      if (depth === 0 && start !== -1) {
        try { objects.push(JSON.parse(text.substring(start, i + 1))); } catch (_) {}
        start = -1;
      }
    }
  }
  if (objects.length === 0) return null;
  return objects.length === 1 ? objects[0] : objects;
}

// Unified, tolerant JSON parse mirroring the contrastr engine / app.js.
function parseModelJson(rawText) {
  const stripped = stripCodeFences((rawText || "").trim());
  try { return JSON.parse(stripped); } catch (_) {}
  try { return JSON.parse(sanitizeJsonEscapes(stripped)); } catch (_) {}
  return recoverTruncatedJson(sanitizeJsonEscapes(stripped)) || recoverTruncatedJson(stripped);
}

// ── Prompt construction ──

/**
 * Build the atomizr prompt for a single document.
 * @param {string} docText - The document to atomize
 * @param {string} [promptTemplate] - Custom template, or null/empty for default
 * @returns {string} Complete prompt ready for the LLM
 */
function buildAtomizrPrompt(docText, promptTemplate) {
  const template = (promptTemplate && promptTemplate.trim()) ? promptTemplate : DEFAULT_ATOMIZR_PROMPT;
  return template.replace(/\{\{docText\}\}/g, docText);
}

// ── Response parsing ──

// Normalize an array of {sentence, spans} into atom objects with ids.
function mapAtomArray(src) {
  if (!Array.isArray(src)) return [];
  return src.map((a, i) => {
    const sentence = (a && (a.sentence || a.paraphrase || a.text)) || "";
    let spans = a && a.spans;
    if (!Array.isArray(spans)) spans = spans ? [spans] : [];
    spans = spans.filter((s) => typeof s === "string" && s.length > 0);
    return {
      id: i,
      ordinal: typeof a?.ordinal === "number" ? a.ordinal : i,
      sentence: String(sentence),
      spans,
    };
  });
}

/**
 * Normalize a parsed model response into a flat atom array (main flow only).
 * Accepts {sentences:[...]} or {atoms:[...]} and tolerates field aliases.
 * @returns {Array<{id:number, ordinal:number, sentence:string, spans:string[]}>}
 */
function parseAtomizrResponse(rawText) {
  const obj = parseModelJson(rawText);
  return mapAtomArray((obj && (obj.sentences || obj.atoms)) || []);
}

/**
 * Parse both regions of a two-region atomizr response.
 * @returns {{atoms: Array, references: Array}} main flow + reference apparatus
 */
function parseAtomizrBoth(rawText) {
  const obj = parseModelJson(rawText) || {};
  return {
    atoms: mapAtomArray(obj.sentences || obj.atoms || []),
    references: mapAtomArray(obj.references || obj.meta || []),
  };
}

// ── .atomizr file schema ──

/**
 * Build the canonical .atomizr file object.
 */
function buildAtomizrFile({ document, atoms, references, model, settings, metadata }) {
  const mapEntry = (a) => ({
    id: a.id,
    ordinal: a.ordinal,
    sentence: a.sentence,
    spans: a.spans,
  });
  const refs = Array.isArray(references) ? references : [];
  return {
    schemaVersion: ATOMIZR_SCHEMA_VERSION,
    mode: "atomizr",
    document: { text: document },
    atoms: atoms.map(mapEntry),
    references: refs.map(mapEntry),
    settings: {
      model: model || settings?.model || null,
      temperature: settings?.temperature ?? 0.2,
      promptTemplate: settings?.promptTemplate || null,
    },
    metadata: {
      generatedAt: new Date().toISOString(),
      atomCount: atoms.length,
      referenceCount: refs.length,
      ...metadata,
    },
  };
}

function validateAtomizrFile(data) {
  if (!data || typeof data !== "object") return false;
  if (!data.document || typeof data.document.text !== "string") return false;
  if (!Array.isArray(data.atoms)) return false;
  return true;
}

// ── Model call ──

async function callOpenRouter(prompt, apiKey, model, options = {}) {
  const temperature = options.temperature ?? 0.2;
  const responseFormat = options.responseFormat;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const body = {
      model,
      messages: [{ role: "user", content: prompt }],
      temperature,
    };
    if (responseFormat && responseFormat !== "none") {
      body.response_format = { type: responseFormat };
    }

    const res = await aiFetch(OPENROUTER_API_URL, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://your-project-id.web.app",
        "X-Title": "hilink-atomizr-api",
      },
      body: JSON.stringify(body),
    });

    if (res.status === 429 || res.status >= 500) {
      if (attempt === MAX_RETRIES) {
        throw new Error(`API error ${res.status} after ${MAX_RETRIES} retries`);
      }
      const wait = Math.min(3000 * Math.pow(2, attempt - 1), 15000);
      await new Promise((r) => setTimeout(r, wait));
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
    return (data.choices[0].message?.content || "").trim();
  }
}

// ── Tiling validation + repair ──

// How many model repair turns to attempt when a round fails validation.
const REPAIR_ATTEMPTS = 1;

// Fold characters that commonly drift between a model's spans and the source:
// smart quotes/dashes to ASCII, NFKC normalize, and collapse whitespace runs.
function normalizeForMatch(s) {
  return s.normalize("NFKC")
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    .replace(/[–—−]/g, "-")
    .replace(/\s+/g, " ");
}

// Build a normalized projection of `doc` with maps from each normalized char
// back to the original [start,end) it came from, so a normalized-space match can
// be recovered as the EXACT original substring.
function buildNormIndex(doc) {
  let norm = "";
  const startMap = [];
  const endMap = [];
  const n = doc.length;
  let i = 0;
  while (i < n) {
    if (/\s/.test(doc[i])) {
      const s = i;
      while (i < n && /\s/.test(doc[i])) i++;
      norm += " "; startMap.push(s); endMap.push(i);
      continue;
    }
    const normed = normalizeForMatch(doc[i]);
    for (let k = 0; k < normed.length; k++) { norm += normed[k]; startMap.push(i); endMap.push(i + 1); }
    i++;
  }
  return { norm, startMap, endMap };
}

// Recover the exact source substring for a span that isn't already verbatim,
// via normalized matching. Returns the corrected substring, or null if the span
// has no normalized match in the document (i.e. it was invented/reworded).
function snapSpan(span, normCtx, doc) {
  if (doc.includes(span)) return span;
  const ns = normalizeForMatch(span);
  if (!ns) return null;
  const idx = normCtx.norm.indexOf(ns);
  if (idx === -1) return null;
  return doc.slice(normCtx.startMap[idx], normCtx.endMap[idx + ns.length - 1]);
}

// Alignment repair tier (grounding-alignment-plan §4.1). Place the ordered
// span sequence by monotone alignment (PrepAlign) and snap any span the
// normalized snap could NOT recover to its aligned region — which is
// verbatim by construction, since the region IS document text. Sits between
// snapEntrySpans and the model repair turn, making most model repair
// round-trips unnecessary. Returns { repaired, unplaced, editRatio }.
const PrepAlign = require("./prep-align");
function alignRepairSpans(doc, entries) {
  const seq = [];
  for (const e of entries) {
    for (let i = 0; i < (e.spans || []).length; i++) seq.push({ e, i, sp: e.spans[i] });
  }
  if (!seq.length) return { repaired: 0, unplaced: 0, editRatio: 0 };
  const res = PrepAlign.alignTiling(seq.map((x) => x.sp), doc);
  let repaired = 0, unplaced = 0;
  res.spans.forEach((r, k) => {
    const { e, i, sp } = seq[k];
    if (typeof sp !== "string" || doc.includes(sp)) return; // already verbatim
    if (r.placed) { e.spans[i] = doc.slice(r.start, r.end); repaired++; }
    else unplaced++;
  });
  return { repaired, unplaced, editRatio: res.residuals.totalEditRatio };
}

// Mechanically repair non-verbatim spans in place. Returns { fixed, unresolved }.
function snapEntrySpans(doc, entries, normCtx) {
  normCtx = normCtx || buildNormIndex(doc);
  let fixed = 0, unresolved = 0;
  for (const e of entries) {
    e.spans = (e.spans || []).map((sp) => {
      if (doc.includes(sp)) return sp;
      const snapped = snapSpan(sp, normCtx, doc);
      if (snapped != null && doc.includes(snapped)) { fixed++; return snapped; }
      unresolved++;
      return sp;
    });
  }
  return { fixed, unresolved };
}

// Validate index tiling for a summarization round.
// Returns { ok, missing:[idx], duplicated:[{index, summaries:[i]}] }.
function validateIndexTiling(summaries, count) {
  const owners = new Map();
  summaries.forEach((s, si) => {
    for (const idx of (s.sources || [])) {
      if (!owners.has(idx)) owners.set(idx, []);
      owners.get(idx).push(si);
    }
  });
  const missing = [];
  for (let i = 0; i < count; i++) if (!owners.has(i)) missing.push(i);
  const duplicated = [];
  for (const [index, list] of owners) if (list.length > 1) duplicated.push({ index, summaries: list });
  duplicated.sort((a, b) => a.index - b.index);
  return { ok: missing.length === 0 && duplicated.length === 0, missing, duplicated };
}

// Validate span tiling for an atomization round. `entries` are atoms/references
// tagged with `kind`. Returns { ok, badSpans, uncoveredSnippets, coverageRatio }.
function validateSpanTiling(doc, entries) {
  const badSpans = [];
  for (const e of entries) {
    for (const sp of (e.spans || [])) {
      if (!doc.includes(sp)) badSpans.push({ ordinal: e.ordinal, kind: e.kind, span: sp });
    }
  }
  // Greedy occupancy: mark the first not-yet-covered occurrence of each span.
  const covered = new Uint8Array(doc.length);
  for (const e of entries) {
    for (const sp of (e.spans || [])) {
      if (!sp) continue;
      let from = 0, pos;
      while ((pos = doc.indexOf(sp, from)) !== -1) {
        let allCov = true;
        for (let k = pos; k < pos + sp.length; k++) if (!covered[k]) { allCov = false; break; }
        if (!allCov) { for (let k = pos; k < pos + sp.length; k++) covered[k] = 1; break; }
        from = pos + 1;
      }
    }
  }
  // Uncovered "meaningful" (alphanumeric) regions, grouping across punctuation.
  const isMeaningful = (c) => /[A-Za-z0-9]/.test(c);
  let totalMeaningful = 0, coveredMeaningful = 0;
  const regions = [];
  let regStart = -1, regHasUncov = false;
  for (let i = 0; i <= doc.length; i++) {
    const meaningful = i < doc.length && isMeaningful(doc[i]);
    if (meaningful) { totalMeaningful++; if (covered[i]) coveredMeaningful++; }
    if (meaningful && covered[i]) {
      if (regStart !== -1 && regHasUncov) regions.push([regStart, i]);
      regStart = -1; regHasUncov = false;
    } else {
      if (regStart === -1) regStart = i;
      if (meaningful && !covered[i]) regHasUncov = true;
    }
  }
  if (regStart !== -1 && regHasUncov) regions.push([regStart, doc.length]);
  const uncoveredSnippets = [...new Set(regions.map(([a, b]) => doc.slice(a, b).trim()).filter((s) => s.replace(/[^A-Za-z0-9]/g, "").length >= 3))].slice(0, 12);
  const coverageRatio = totalMeaningful ? coveredMeaningful / totalMeaningful : 1;
  // `ok` gates the repair turn — only genuinely non-verbatim spans (which the
  // mechanical snap could not recover) are worth a model round-trip. Coverage is
  // reported for visibility but never triggers a repair: real documents rarely
  // tile to 95% and a gratuitous second LLM call risks Firebase Hosting's hard
  // 60s function-proxy timeout (→ 502).
  return { ok: badSpans.length === 0, badSpans, uncoveredSnippets, coverageRatio };
}

// ── Repair prompts ──

function buildAtomizrRepairPrompt(doc, previousObj, validation) {
  const bad = validation.badSpans.map((b) => `  - ${b.kind} #${b.ordinal}: span ${JSON.stringify(b.span)} is not a verbatim substring of the document.`).join("\n");
  const uncov = validation.uncoveredSnippets.map((s) => `  - ${JSON.stringify(s)}`).join("\n");
  const problems = [];
  if (validation.badSpans.length) {
    problems.push(`1. Spans that are NOT exact substrings of the document. A span must be copied character-for-character — same punctuation, quotes, capitalization, and spacing; do not reword, normalize, or trim. Re-copy each from the document:\n${bad}`);
  }
  if (validation.uncoveredSnippets.length) {
    problems.push(`${problems.length + 1}. Document text owned by NO span. Every meaningful character must be owned by exactly one sentence — extend a span or add a sentence to cover these:\n${uncov}`);
  }
  return `Your previous atomization broke the span rules. Fix ONLY the listed problems; keep every already-valid sentence and span exactly as written, and keep the two-array structure.

## Document
"""
${doc}
"""

## Your previous output
${JSON.stringify({ sentences: previousObj.atoms.map((a) => ({ ordinal: a.ordinal, sentence: a.sentence, spans: a.spans })), references: previousObj.references.map((a) => ({ ordinal: a.ordinal, sentence: a.sentence, spans: a.spans })) })}

## Problems to fix
${problems.join("\n\n")}

Re-emit the COMPLETE corrected JSON object (all sentences and references), same schema:
{"sentences": [{"ordinal": 0, "sentence": "...", "spans": ["exact verbatim text"]}, ...], "references": [{"ordinal": 0, "sentence": "...", "spans": ["exact verbatim text"]}, ...]}`;
}

function buildSummarizeRepairPrompt(sentences, previousObj, validation) {
  const numbered = sentences.map((s, i) => `${i}. ${s}`).join("\n");
  const maxIndex = Math.max(0, sentences.length - 1);
  const problems = [];
  if (validation.missing.length) {
    problems.push(`1. UNASSIGNED indices — every index 0…${maxIndex} must be owned by exactly one summary. These are owned by none; assign each to the summary whose meaning best covers it, or add a new summary if none fits:\n  ${validation.missing.join(", ")}`);
  }
  if (validation.duplicated.length) {
    const dup = validation.duplicated.map((d) => `${d.index} (in summaries ${d.summaries.join(" and ")})`).join("; ");
    problems.push(`${problems.length + 1}. DOUBLY-ASSIGNED indices — these appear in more than one summary; remove each from all but the single best-fitting summary:\n  ${dup}`);
  }
  return `Your previous summary did not tile the source indices. Fix ONLY the index assignments; keep each summary's wording unless a reassignment makes it inaccurate.

## Source sentences (index 0 to ${maxIndex})
"""
${numbered}
"""

## Your previous output
${JSON.stringify({ summaries: previousObj.summaries.map((s) => ({ ordinal: s.ordinal, sentence: s.sentence, sources: s.sources })) })}

## Problems to fix
${problems.join("\n\n")}

Group by meaning; a summary may own non-contiguous indices. Re-emit the COMPLETE corrected JSON, same schema:
{"summaries": [{"ordinal": 0, "sentence": "...", "sources": [0, 3, 7]}, ...]}`;
}

function spanIssueCount(v) { return v.badSpans.length; }
function indexIssueCount(v) { return v.missing.length + v.duplicated.length; }

// Skip the atomize repair turn above this document size: the repair prompt
// re-embeds the whole document, so a second large call would risk Firebase
// Hosting's 60s function-proxy timeout. Below it, repair is cheap enough.
const MAX_REPAIR_DOC_CHARS = 16000;

// ── Main atomize call ──

/**
 * Atomize a single document into a flat sequence of self-contained sentences,
 * plus a reference appendix. Mechanically snaps non-verbatim spans, then runs a
 * bounded repair turn if span tiling still fails.
 *
 * @param {string} documentText
 * @param {string} model - OpenRouter model ID
 * @param {string} apiKey - OpenRouter API key
 * @param {object} [options]
 * @param {number} [options.temperature=0.2]
 * @param {string} [options.promptTemplate] - custom Layer-1 template
 * @param {string} [options.responseFormat] - "json_object" | "text" | null
 * @returns {Promise<object>} canonical .atomizr file object
 */
async function runAtomizr(documentText, model, apiKey, options = {}) {
  const callOpts = {
    temperature: options.temperature ?? 0.2,
    responseFormat: options.responseFormat,
  };
  const tag = (a, r) => [
    ...a.map((e) => ({ ...e, kind: "sentence" })),
    ...r.map((e) => ({ ...e, kind: "reference" })),
  ];

  const prompt = buildAtomizrPrompt(documentText, options.promptTemplate);
  let raw = await callOpenRouter(prompt, apiKey, model, callOpts);
  let { atoms, references } = parseAtomizrBoth(raw);
  snapEntrySpans(documentText, atoms);
  snapEntrySpans(documentText, references);
  // Alignment repair: atoms and references are each internally ordered
  // (interleaved in the doc, so they align as two separate monotone passes).
  let alignStats = { repaired: 0, unplaced: 0 };
  for (const set of [atoms, references]) {
    const st = alignRepairSpans(documentText, set);
    alignStats.repaired += st.repaired; alignStats.unplaced += st.unplaced;
  }
  let validation = validateSpanTiling(documentText, tag(atoms, references));

  let calls = 1;
  const repairAllowed = documentText.length <= MAX_REPAIR_DOC_CHARS;
  for (let attempt = 0; attempt < REPAIR_ATTEMPTS && !validation.ok && repairAllowed; attempt++) {
    const repairPrompt = buildAtomizrRepairPrompt(documentText, { atoms, references }, validation);
    raw = await callOpenRouter(repairPrompt, apiKey, model, callOpts);
    calls++;
    const re = parseAtomizrBoth(raw);
    if (!re.atoms.length) break;
    snapEntrySpans(documentText, re.atoms);
    snapEntrySpans(documentText, re.references);
    const reStats = { repaired: 0, unplaced: 0 };
    for (const set of [re.atoms, re.references]) {
      const st = alignRepairSpans(documentText, set);
      reStats.repaired += st.repaired; reStats.unplaced += st.unplaced;
    }
    const v2 = validateSpanTiling(documentText, tag(re.atoms, re.references));
    if (spanIssueCount(v2) <= spanIssueCount(validation)) { atoms = re.atoms; references = re.references; validation = v2; alignStats = reStats; }
    else break;
  }

  return buildAtomizrFile({
    document: documentText,
    atoms,
    references,
    model,
    settings: {
      model,
      temperature: options.temperature ?? 0.2,
      promptTemplate: options.promptTemplate || null,
    },
    metadata: {
      calls,
      validation: {
        ok: validation.ok,
        spansUnverified: validation.badSpans.length,
        coverageRatio: Math.round(validation.coverageRatio * 1000) / 1000,
        alignRepaired: alignStats.repaired,
        alignUnplaced: alignStats.unplaced,
      },
    },
  });
}

// ── Summarization (Layer N) ──

/**
 * Build the summarization prompt for an ordered list of sentences.
 * @param {string[]} sentences - prior-level sentences, in order
 * @param {string} [promptTemplate] - custom template, or null/empty for default
 * @returns {string} Complete prompt ready for the LLM
 */
function buildSummarizePrompt(sentences, promptTemplate) {
  const template = (promptTemplate && promptTemplate.trim()) ? promptTemplate : DEFAULT_SUMMARIZE_PROMPT;
  const numbered = sentences.map((s, i) => `${i}. ${s}`).join("\n");
  const maxIndex = Math.max(0, sentences.length - 1);
  return template
    .replace(/\{\{sentences\}\}/g, numbered)
    .replace(/\{\{maxIndex\}\}/g, String(maxIndex));
}

/**
 * Normalize a parsed summarization response into a flat summary array, each
 * owning a deduped, in-range, sorted list of prior-level source indices.
 * Out-of-range / non-integer sources are dropped. Tiling is not forced here —
 * any source index left unclaimed simply has no owner.
 * @param {string} rawText
 * @param {number} priorCount - number of sentences in the level being summarized
 * @returns {Array<{id:number, ordinal:number, sentence:string, sources:number[]}>}
 */
function parseSummarizeResponse(rawText, priorCount) {
  const obj = parseModelJson(rawText);
  const src = (obj && (obj.summaries || obj.sentences || obj.atoms)) || [];
  if (!Array.isArray(src)) return [];
  return src.map((s, i) => {
    const sentence = (s && (s.sentence || s.summary || s.text)) || "";
    let sources = s && (s.sources || s.source || s.indices);
    if (!Array.isArray(sources)) sources = sources != null ? [sources] : [];
    sources = [...new Set(
      sources
        .map((n) => (typeof n === "number" ? n : parseInt(n, 10)))
        .filter((n) => Number.isInteger(n) && n >= 0 && n < priorCount)
    )].sort((a, b) => a - b);
    return {
      id: i,
      ordinal: typeof s?.ordinal === "number" ? s.ordinal : i,
      sentence: String(sentence),
      sources,
    };
  });
}

/**
 * Summarize an ordered list of sentences into a shorter flat sequence.
 *
 * @param {string[]} sentences - prior-level sentences, in order
 * @param {string} model - OpenRouter model ID
 * @param {string} apiKey - OpenRouter API key
 * @param {object} [options]
 * @param {number} [options.temperature=0.2]
 * @param {string} [options.promptTemplate] - custom Layer-N template
 * @param {string} [options.responseFormat] - "json_object" | "text" | null
 * @returns {Promise<{summaries: Array}>}
 */
async function runSummarize(sentences, model, apiKey, options = {}) {
  const callOpts = {
    temperature: options.temperature ?? 0.2,
    responseFormat: options.responseFormat,
  };
  const prompt = buildSummarizePrompt(sentences, options.promptTemplate);
  let raw = await callOpenRouter(prompt, apiKey, model, callOpts);
  let summaries = parseSummarizeResponse(raw, sentences.length);
  let validation = validateIndexTiling(summaries, sentences.length);

  for (let attempt = 0; attempt < REPAIR_ATTEMPTS && !validation.ok && summaries.length; attempt++) {
    const repairPrompt = buildSummarizeRepairPrompt(sentences, { summaries }, validation);
    raw = await callOpenRouter(repairPrompt, apiKey, model, callOpts);
    const repaired = parseSummarizeResponse(raw, sentences.length);
    if (!repaired.length) break;
    const v2 = validateIndexTiling(repaired, sentences.length);
    if (indexIssueCount(v2) <= indexIssueCount(validation)) { summaries = repaired; validation = v2; }
    else break;
  }

  return {
    summaries,
    validation: { ok: validation.ok, unmapped: validation.missing.length, duplicated: validation.duplicated.length },
  };
}

module.exports = {
  // Constants
  ATOMIZR_SCHEMA_VERSION,
  DEFAULT_ATOMIZR_PROMPT,
  DEFAULT_SUMMARIZE_PROMPT,

  // Core functions
  buildAtomizrPrompt,
  parseAtomizrResponse,
  parseAtomizrBoth,
  buildSummarizePrompt,
  parseSummarizeResponse,
  parseModelJson,

  // File schema
  buildAtomizrFile,
  validateAtomizrFile,

  // Validation + repair
  validateIndexTiling,
  validateSpanTiling,
  snapEntrySpans,
  alignRepairSpans,
  buildAtomizrRepairPrompt,
  buildSummarizeRepairPrompt,

  // Utilities
  stripCodeFences,
  recoverTruncatedJson,
  sanitizeJsonEscapes,

  // Full call
  runAtomizr,
  runSummarize,
};
