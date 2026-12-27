/**
 * deheadr engine — the subtractive dual of atomizr (see deheadr-plan.md).
 *
 * No DOM, no browser APIs. Takes ONE document in and partitions it into a flat,
 * ordered sequence of verbatim spans, each labeled `body` (kept) or `heading`
 * (stripped). Heading material is INTERNALLY-FACING meta-text — text whose job
 * is to orient the reader or delimit the document (titles, section headings,
 * page numbers, running heads/feet, tables of contents, indices) rather than to
 * advance the sequence of thoughts. Everything that advances the thought
 * sequence is kept verbatim, however short or fragmentary (single-sentence
 * paragraphs, dialogue, verse, epigraphs, content-bearing list items).
 *
 * Prime directive: NEVER strip genuine body prose. When in doubt, keep.
 *
 * Externally-facing meta-text (references pointing outside the document,
 * figure/table/media captions) is cleanr's job, not deheadr's; the pipeline is
 * `cleanr → { atomizr | deheadr }`, so deheadr assumes external apparatus is
 * already handled and focuses purely on internal scaffold.
 *
 * This is the single source of truth for:
 *   - the deheadr prompt template
 *   - response parsing
 *   - block normalization (id / ordinal / role / label / span)
 *   - clean-document rendering
 *   - the .deheadr file schema
 *
 * The verbatim-grounding machinery (parseModelJson, snapEntrySpans,
 * alignRepairSpans, validateSpanTiling) is shared with — and imported from —
 * the atomizr engine, so both modules ground spans identically.
 *
 * Consumers: hilink GUI (app.js, deheadr mode), API endpoint (index.js).
 */

const atomizr = require("./atomizr-engine");
const {
  parseModelJson,
  snapEntrySpans,
  alignRepairSpans,
  validateSpanTiling,
} = atomizr;

const DEHEADR_SCHEMA_VERSION = 1;

const { aiFetch } = require("./ai");
const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
const MAX_RETRIES = 3;

// Domain-agnostic Layer-1 template. Kept verbatim-identical to
// DEFAULT_DEHEADR_PROMPT in public/app.js so the GUI and API behave the same.
const DEFAULT_DEHEADR_PROMPT = `You are a careful reader separating a document's BODY PROSE from its internally-facing HEADING MATERIAL, so the heading material can be removed and the prose kept untouched.

## Document
"""
{{docText}}
"""

## What is heading material (STRIP)
Heading material is text whose primary purpose is to ORIENT THE READER OR DELIMIT the document — headings, titles, section and chapter labels, run-in headings, "Part III"-style dividers, page numbers, running headers/footers, folios, tables of contents, and indices. It refers to OTHER PARTS OF THIS SAME DOCUMENT to help the reader navigate or segment it, rather than advancing the sequence of thoughts the document expresses.

## What is body (KEEP)
Everything that ADVANCES THE THOUGHT SEQUENCE is body, no matter how short or fragmentary: single-sentence paragraphs, one-line dialogue, verse, song lyrics, epigraphs, blockquotes, and substantive list items are ALL body. Length and grammatical completeness are NOT the test; rhetorical role is. A one-word line can be a heading ("Chapter 2") or body ("Silence.").

## Prime directive — when in doubt, KEEP
Mark a span "heading" ONLY when you are certain it is navigational or delimiting scaffold. If a span could plausibly be part of the thought sequence, mark it "body". Never strip real prose to tidy the document. Leaving a heading in is a minor flaw; deleting a real one-line paragraph is a defect.

## Not your job
Do NOT strip references or figure/table captions. Citations, bibliographies, and figure/table/media labels point OUTSIDE the prose (to sources or to other modalities) and are handled elsewhere. Treat them as "body" here. Keep content-bearing list items verbatim, including their bullet or number markers.

## Spans
Partition the document into consecutive verbatim spans that TILE it: every character of the document belongs to exactly one span, in document order. Each span's text MUST be an exact substring of the document above — copy it character-for-character, same punctuation, quotes, capitalization, and spacing; do not reword, normalize, or trim. For each span emit its exact substring, its "role" ("body" or "heading"), and a short "label" (such as "title", "section-heading", "page-number", "toc", "paragraph", "dialogue", "verse", "epigraph", "list-item").

Respond with exactly ONE JSON object. No other text:
{"blocks": [{"ordinal": 0, "role": "body", "label": "paragraph", "span": "exact verbatim text"}, ...]}`;

// ── Prompt construction ──

/**
 * Build the deheadr prompt for a single document.
 * @param {string} docText - The document to de-head
 * @param {string} [promptTemplate] - Custom template, or null/empty for default
 * @returns {string} Complete prompt ready for the LLM
 */
function buildDeheadrPrompt(docText, promptTemplate) {
  const template = (promptTemplate && promptTemplate.trim()) ? promptTemplate : DEFAULT_DEHEADR_PROMPT;
  return template.replace(/\{\{docText\}\}/g, docText);
}

// ── Response parsing ──

// Normalize the model's role field to the binary decision. Anything that isn't
// an explicit heading (or kept:false) stays body — keep-bias applies to parsing
// too: an unrecognized/blank role defaults to body.
function normalizeRole(raw) {
  const r = (raw && (raw.role || raw.type || raw.kind)) || "";
  const explicitHeading =
    /^(heading|header|title|scaffold|meta|strip|navigation|nav)$/i.test(String(r)) ||
    raw?.kept === false ||
    raw?.strip === true;
  return explicitHeading ? "heading" : "body";
}

/**
 * Normalize a parsed model response into a flat block array.
 * Accepts {blocks:[...]}, {spans:[...]}, or {segments:[...]} and tolerates
 * field aliases. Each block carries a single verbatim `span` plus a `spans`
 * array view (length 1) so the shared grounding helpers can operate on it.
 * @returns {Array<{id, ordinal, role, label, span, spans, kept}>}
 */
function parseDeheadrResponse(rawText) {
  const obj = parseModelJson(rawText) || {};
  const src = obj.blocks || obj.spans || obj.segments || [];
  if (!Array.isArray(src)) return [];
  return src.map((b, i) => {
    const span = String((b && (b.span || b.text || b.content)) || "");
    const role = normalizeRole(b);
    return {
      id: i,
      ordinal: typeof b?.ordinal === "number" ? b.ordinal : i,
      role,
      label: String((b && b.label) || (role === "heading" ? "heading" : "paragraph")),
      span,
      spans: span ? [span] : [],
      kept: role === "body",
    };
  });
}

// ── Clean-document rendering ──

/**
 * Render the clean document: body spans concatenated in document order.
 * Intra-span whitespace (including verse line breaks) is preserved verbatim;
 * only the leading/trailing whitespace of each kept span — which belonged to the
 * stripped scaffold's delimiting gaps — is trimmed, and kept blocks are joined
 * by a single paragraph separator. This is the ONLY place deheadr's output is
 * not a pure substring of the input, and it only ever touches whitespace.
 * @param {Array<{role, span}>} blocks
 * @returns {string}
 */
function renderClean(blocks) {
  return blocks
    .filter((b) => b.role === "body")
    .map((b) => String(b.span || "").replace(/^\s+|\s+$/g, ""))
    .filter((s) => s.length > 0)
    .join("\n\n");
}

// ── .deheadr file schema ──

/**
 * Build the canonical .deheadr file object.
 */
function buildDeheadrFile({ document, blocks, model, settings, metadata }) {
  const outBlocks = blocks.map((b) => ({
    id: b.id,
    ordinal: b.ordinal,
    role: b.role,
    label: b.label,
    span: b.span,
    kept: b.role === "body",
  }));
  const keptCount = outBlocks.filter((b) => b.kept).length;
  return {
    schemaVersion: DEHEADR_SCHEMA_VERSION,
    mode: "deheadr",
    document: { text: document },
    blocks: outBlocks,
    clean: renderClean(blocks),
    settings: {
      model: model || settings?.model || null,
      temperature: settings?.temperature ?? 0.2,
      promptTemplate: settings?.promptTemplate || null,
    },
    metadata: {
      generatedAt: new Date().toISOString(),
      blockCount: outBlocks.length,
      keptCount,
      strippedCount: outBlocks.length - keptCount,
      ...metadata,
    },
  };
}

function validateDeheadrFile(data) {
  if (!data || typeof data !== "object") return false;
  if (!data.document || typeof data.document.text !== "string") return false;
  if (!Array.isArray(data.blocks)) return false;
  if (typeof data.clean !== "string") return false;
  return true;
}

// ── Repair prompt ──

function buildDeheadrRepairPrompt(doc, previousBlocks, validation) {
  const bad = validation.badSpans
    .map((b) => `  - block #${b.ordinal}: span ${JSON.stringify(b.span)} is not a verbatim substring of the document.`)
    .join("\n");
  const uncov = validation.uncoveredSnippets.map((s) => `  - ${JSON.stringify(s)}`).join("\n");
  const problems = [];
  if (validation.badSpans.length) {
    problems.push(`1. Spans that are NOT exact substrings of the document. A span must be copied character-for-character — same punctuation, quotes, capitalization, and spacing; do not reword, normalize, or trim. Re-copy each from the document:\n${bad}`);
  }
  if (validation.uncoveredSnippets.length) {
    problems.push(`${problems.length + 1}. Document text owned by NO span. Every character must be owned by exactly one span — extend a span or add a block to cover these:\n${uncov}`);
  }
  return `Your previous partition broke the span rules. Fix ONLY the listed problems; keep every already-valid span and its role/label exactly as written.

## Document
"""
${doc}
"""

## Your previous output
${JSON.stringify({ blocks: previousBlocks.map((b) => ({ ordinal: b.ordinal, role: b.role, label: b.label, span: b.span })) })}

## Problems to fix
${problems.join("\n\n")}

Re-emit the COMPLETE corrected JSON object (all blocks), same schema:
{"blocks": [{"ordinal": 0, "role": "body", "label": "paragraph", "span": "exact verbatim text"}, ...]}`;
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
        "X-Title": "hilink-deheadr-api",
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

// ── Repair configuration ──

const REPAIR_ATTEMPTS = 1;
// Skip the repair turn above this document size: the repair prompt re-embeds the
// whole document, so a second large call would risk Firebase Hosting's 60s
// function-proxy timeout. Mirrors atomizr's MAX_REPAIR_DOC_CHARS.
const MAX_REPAIR_DOC_CHARS = 16000;

function spanIssueCount(v) { return v.badSpans.length; }

// Tag blocks for validateSpanTiling (which keys uncovered-region reporting on a
// `kind`). We reuse `role` as the kind.
function tag(blocks) {
  return blocks.map((b) => ({ ...b, kind: b.role }));
}

// ── Main de-head call ──

/**
 * De-head a single document: partition into verbatim body/heading spans, snap
 * and align any drifted spans, run a bounded repair turn if tiling still fails,
 * and render the clean document.
 *
 * @param {string} documentText
 * @param {string} model - OpenRouter model ID
 * @param {string} apiKey - OpenRouter API key
 * @param {object} [options]
 * @param {number} [options.temperature=0.2]
 * @param {string} [options.promptTemplate] - custom Layer-1 template
 * @param {string} [options.responseFormat] - "json_object" | "text" | null
 * @returns {Promise<object>} canonical .deheadr file object
 */
async function runDeheadr(documentText, model, apiKey, options = {}) {
  const callOpts = {
    temperature: options.temperature ?? 0.2,
    responseFormat: options.responseFormat,
  };

  const prompt = buildDeheadrPrompt(documentText, options.promptTemplate);
  let raw = await callOpenRouter(prompt, apiKey, model, callOpts);
  let blocks = parseDeheadrResponse(raw);
  snapEntrySpans(documentText, blocks);
  let alignStats = alignRepairSpans(documentText, blocks);
  // Keep block.span in sync with the (possibly snapped/aligned) spans view.
  for (const b of blocks) b.span = (b.spans && b.spans[0]) || b.span;
  let validation = validateSpanTiling(documentText, tag(blocks));

  let calls = 1;
  const repairAllowed = documentText.length <= MAX_REPAIR_DOC_CHARS;
  for (let attempt = 0; attempt < REPAIR_ATTEMPTS && !validation.ok && repairAllowed; attempt++) {
    const repairPrompt = buildDeheadrRepairPrompt(documentText, blocks, validation);
    raw = await callOpenRouter(repairPrompt, apiKey, model, callOpts);
    calls++;
    const re = parseDeheadrResponse(raw);
    if (!re.length) break;
    snapEntrySpans(documentText, re);
    const reStats = alignRepairSpans(documentText, re);
    for (const b of re) b.span = (b.spans && b.spans[0]) || b.span;
    const v2 = validateSpanTiling(documentText, tag(re));
    if (spanIssueCount(v2) <= spanIssueCount(validation)) {
      blocks = re; validation = v2; alignStats = reStats;
    } else break;
  }

  return buildDeheadrFile({
    document: documentText,
    blocks,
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

module.exports = {
  // Constants
  DEHEADR_SCHEMA_VERSION,
  DEFAULT_DEHEADR_PROMPT,

  // Core functions
  buildDeheadrPrompt,
  parseDeheadrResponse,
  normalizeRole,
  renderClean,

  // File schema
  buildDeheadrFile,
  validateDeheadrFile,

  // Repair
  buildDeheadrRepairPrompt,

  // Full call
  runDeheadr,
};
