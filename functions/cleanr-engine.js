/**
 * cleanr engine — generalized document clean + meta-extraction.
 *
 * Turns RAW text (extracted from a PDF, or pasted text/markdown) into a clean,
 * faithful body plus a separated reference apparatus, fit for atomizr (and the
 * other modes). Generalizable: it relies on the selected LLM to make the
 * source-specific judgments (what is furniture, where footnotes begin/end, how
 * to stitch sentences split across page breaks) rather than per-source regex.
 *
 * No DOM, no browser APIs. Single source of truth for:
 *   - the cleanr prompt template
 *   - response parsing
 *   - sectioning (the model output ceiling caps body per call; cleaning is local
 *     so sectioning is semantically safe)
 *   - fidelity validation (cleaning removes/rejoins; it must never insert/reword)
 *   - the .cleanr file schema (the contract in cleanr-contract.md)
 *
 * Consumers: hilink GUI (cleanr mode), API endpoint (index.js).
 */

const { parseModelJson } = require("./atomizr-engine");

const CLEANR_SCHEMA_VERSION = 1;
const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
const MAX_RETRIES = 3;

// Target raw-text chars per LLM section. The model output-token ceiling (~65K)
// caps how much clean body one call can return; ~12K chars of input leaves ample
// headroom for body + references + reasoning. Cleaning is local, so sectioning is
// safe (see cleanr-contract.md). Validated on Dobbs at ~9K with full fidelity.
const SECTION_TARGET_CHARS = 12000;

// Output token budget per section. Empirically a 9K-char section used ~8.6K
// completion tokens (incl. ~6.4K reasoning); 24K leaves margin for a 12K section.
const SECTION_MAX_TOKENS = 24000;

// Domain-agnostic clean+meta template. Kept verbatim-identical to
// DEFAULT_CLEAN_PROMPT in public/app.js so the GUI and API behave the same.
const DEFAULT_CLEAN_PROMPT = `You are preparing a document for careful reading. The text below was extracted from a PDF or pasted in, and contains mechanical and structural noise that must be removed WITHOUT altering the document's actual content.

## Raw text
"""
{{rawText}}
"""

## Your task
Produce two things.

### body
Reproduce the document's main reading content as clean, continuous prose, FAITHFULLY: copy the wording exactly — do not paraphrase, summarize, reorder, correct, modernize, or add anything. Only remove noise and repair breakage:
- Remove page furniture: running headers and footers, bare page numbers, citation-line headers (such as "Cite as: ..."), divider rules, and any other repeated boilerplate that is not part of the reading content.
- Rejoin words split across a line break by hyphenation (for example "con-\\nstitutionally" becomes "constitutionally").
- Stitch sentences and paragraphs that were split by a page break (often interrupted by a footnote block) back into continuous prose.
- Take the footnote / endnote / source-citation apparatus OUT of the body (collect it under references below). Also drop the in-text reference markers themselves (a superscript or inline footnote number, a "[1]"-style marker) so the body reads cleanly — UNLESS a footnote is substantive (a real qualification, exception, elaboration, or claim about the world rather than a bare source citation), in which case keep its text in the body at its anchor point.

### references
List the footnote / endnote / source-citation apparatus you removed from the body, in order of first appearance. For each, give its original anchor marker if present (such as the footnote number) and its text, with any cross-line or cross-page wrapping rejoined. Do not include substantive footnotes you kept in the body.

Respond with exactly ONE JSON object. No other text:
{"body": "clean continuous prose ...", "references": [{"marker": "1", "text": "..."}, ...]}`;

// ── Prompt construction ──

function buildCleanPrompt(rawText, promptTemplate) {
  const template = (promptTemplate && promptTemplate.trim()) ? promptTemplate : DEFAULT_CLEAN_PROMPT;
  return template.replace(/\{\{rawText\}\}/g, rawText);
}

// ── Sectioning ──

/**
 * Split raw text into sections of roughly SECTION_TARGET_CHARS, breaking only at
 * paragraph boundaries (blank lines / form feeds) so a sentence is never split
 * across a section. A page-break-split sentence whose halves fall in the same
 * section is still stitched by the model; only a sentence split exactly on a
 * section boundary is at risk (rare, and bounded to one per boundary).
 * @returns {string[]}
 */
function sectionRawText(raw, targetChars = SECTION_TARGET_CHARS) {
  const paras = raw.split(/\n[ \t\f]*\n/);
  const sections = [];
  let cur = "";
  for (const p of paras) {
    if (cur && cur.length + p.length + 2 > targetChars) {
      sections.push(cur);
      cur = p;
    } else {
      cur = cur ? cur + "\n\n" + p : p;
    }
  }
  if (cur.trim()) sections.push(cur);
  return sections.length ? sections : [raw];
}

// ── Response parsing ──

function parseCleanResponse(rawText) {
  const obj = parseModelJson(rawText) || {};
  const body = typeof obj.body === "string" ? obj.body : "";
  let refs = obj.references || obj.refs || obj.footnotes || [];
  if (!Array.isArray(refs)) refs = [];
  const references = refs.map((r) => {
    if (typeof r === "string") return { marker: null, text: r };
    return {
      marker: cleanMarker(r && r.marker),
      text: String((r && (r.text || r.sentence || r.value)) || ""),
    };
  }).filter((r) => r.text.trim());
  return { body, references };
}

// A marker is a short footnote/endnote anchor (a number, roman numeral, "[1]",
// "*", "a)"). Anything longer is the model mistakenly echoing citation text into
// the marker field — drop it to null (the text field still carries the citation).
function cleanMarker(m) {
  if (m == null) return null;
  const s = String(m).trim();
  if (!s || s.length > 6) return null;
  return /^[\d]{1,4}$|^[ivxlcdm]{1,5}$|^\[?\d{1,4}\]?$|^[*†‡§]+$|^[a-z]\)?$/i.test(s) ? s : null;
}

// ── Fidelity validation ──

// Alnum-only fold: lowercases, NFKC-normalizes, folds smart quotes, and drops
// every non-alphanumeric char. This makes hyphenation rejoin and whitespace/
// furniture removal invisible, so the only differences that remain are genuine
// content changes.
function alnumFold(s) {
  return (s || "").toLowerCase().normalize("NFKC")
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    .replace(/[^a-z0-9]/g, "");
}

/**
 * Validate that the cleaned body inserts/rewords nothing relative to the source.
 *
 * cleanr only deletes (furniture, lifted references) and rejoins — it never
 * inserts, rewrites, or reorders — so the body must be an ordered concatenation
 * of source substrings. We walk the body's alnum stream and, at each position,
 * match the longest run that occurs in the source at or after a monotonic cursor
 * (a small backward slack tolerates incidental re-quoting). A run of body chars
 * that cannot extend any >= minMatch source match is candidate inserted text.
 *
 * Stranded short real words are common at deletion boundaries (e.g. "As" left
 * between a dropped footnote marker and a lifted footnote block): a candidate run
 * is only reported as a REAL insertion if it is substantial (>= 6 alnum chars)
 * AND does not appear anywhere in the source.
 *
 * @returns {{ok, coverageRatio, insertedSnippets:string[]}}
 */
function validateFidelity(body, source, opts = {}) {
  const minMatch = opts.minMatch || 12;
  const slack = opts.slack || 3000;
  const S = alnumFold(source);
  // body alnum stream, with a map back to raw body indices for readable reports
  const map = [];
  let B = "";
  for (let i = 0; i < body.length; i++) {
    const c = alnumFold(body[i]);
    for (let k = 0; k < c.length; k++) map.push(i);
    B += c;
  }
  if (!B.length) return { ok: false, coverageRatio: 0, insertedSnippets: [] };

  let i = 0, cursor = 0, matched = 0, runStart = -1;
  const inserted = [];
  const flush = (end) => {
    if (runStart === -1) return;
    const core = B.slice(runStart, end + 1);
    if (core.length >= 6 && !S.includes(core) && inserted.length < 12) {
      const a = map[runStart], b = map[Math.min(end, map.length - 1)] + 1;
      inserted.push(body.slice(Math.max(0, a - 15), b + 15).trim());
    }
    runStart = -1;
  };
  while (i < B.length) {
    let lo = 1, hi = Math.min(300, B.length - i), best = 0, bestIdx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const idx = S.indexOf(B.slice(i, i + mid), Math.max(0, cursor - slack));
      if (idx >= 0) { best = mid; bestIdx = idx; lo = mid + 1; }
      else hi = mid - 1;
    }
    if (best >= minMatch || (best > 0 && i + best === B.length)) {
      flush(i - 1);
      matched += best; cursor = bestIdx + best; i += best;
    } else {
      if (runStart === -1) runStart = i;
      i += 1;
    }
  }
  flush(i - 1);
  return {
    ok: inserted.length === 0,
    coverageRatio: Math.round((matched / B.length) * 1000) / 1000,
    insertedSnippets: inserted,
  };
}

// ── Model call ──

async function callOpenRouter(prompt, apiKey, model, options = {}) {
  const temperature = options.temperature ?? 0.2;
  const maxTokens = options.maxTokens ?? SECTION_MAX_TOKENS;
  const reasoning = options.reasoning; // e.g. { effort: "low" } | null
  const responseFormat = options.responseFormat;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const body = {
      model,
      messages: [{ role: "user", content: prompt }],
      temperature,
      max_tokens: maxTokens,
    };
    if (reasoning) body.reasoning = reasoning;
    if (responseFormat && responseFormat !== "none") body.response_format = { type: responseFormat };

    const res = await fetch(OPENROUTER_API_URL, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://your-project-id.web.app",
        "X-Title": "hilink-cleanr-api",
      },
      body: JSON.stringify(body),
    });

    if (res.status === 429 || res.status >= 500) {
      if (attempt === MAX_RETRIES) throw new Error(`API error ${res.status} after ${MAX_RETRIES} retries`);
      await new Promise((r) => setTimeout(r, Math.min(3000 * Math.pow(2, attempt - 1), 15000)));
      continue;
    }
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error?.message || `HTTP ${res.status}`);
    }
    const data = await res.json();
    if (!data.choices || data.choices.length === 0) throw new Error("No response from model");
    return {
      content: (data.choices[0].message?.content || "").trim(),
      finish: data.choices[0].finish_reason,
      usage: data.usage,
    };
  }
}

// ── .cleanr file schema ──

function buildCleanrFile({ raw, body, references, source, model, settings, metadata }) {
  return {
    schemaVersion: CLEANR_SCHEMA_VERSION,
    mode: "cleanr",
    source: {
      kind: source?.kind || "text",
      engine: source?.engine || "paste",
      rawCharCount: raw ? raw.length : 0,
      charCount: body ? body.length : 0,
    },
    body: body || "",
    references: (references || []).map((r, i) => ({ ordinal: i, marker: r.marker ?? null, text: r.text })),
    settings: {
      model: model || settings?.model || null,
      temperature: settings?.temperature ?? 0.2,
      reasoning: settings?.reasoning ?? null,
      promptTemplate: settings?.promptTemplate || null,
    },
    metadata: {
      generatedAt: new Date().toISOString(),
      referenceCount: (references || []).length,
      ...metadata,
    },
  };
}

function validateCleanrFile(data) {
  if (!data || typeof data !== "object") return false;
  if (typeof data.body !== "string") return false;
  if (!Array.isArray(data.references)) return false;
  return true;
}

// ── Main clean call ──

/**
 * Clean + meta-extract a raw document. Sections large inputs, cleans each
 * section, concatenates bodies (in order) and references (in first-appearance
 * order), then validates fidelity over the whole body.
 *
 * @param {string} rawText
 * @param {string} model - OpenRouter model ID (e.g. "google/gemini-2.5-flash-lite")
 * @param {string} apiKey - OpenRouter API key
 * @param {object} [options]
 * @param {number} [options.temperature=0.2]
 * @param {object} [options.reasoning={effort:"low"}]
 * @param {string} [options.promptTemplate]
 * @param {string} [options.responseFormat]
 * @param {object} [options.source] - { kind, engine } provenance
 * @param {function} [options.onProgress] - (doneSections, totalSections) => void
 * @returns {Promise<object>} canonical .cleanr file object
 */
async function runCleanr(rawText, model, apiKey, options = {}) {
  const callOpts = {
    temperature: options.temperature ?? 0.2,
    reasoning: options.reasoning === undefined ? { effort: "low" } : options.reasoning,
    responseFormat: options.responseFormat,
    maxTokens: options.maxTokens,
  };
  const sections = sectionRawText(rawText, options.sectionChars || SECTION_TARGET_CHARS);

  const bodies = [];
  const references = [];
  let calls = 0, truncated = 0;
  for (let i = 0; i < sections.length; i++) {
    const prompt = buildCleanPrompt(sections[i], options.promptTemplate);
    const { content, finish } = await callOpenRouter(prompt, apiKey, model, callOpts);
    calls++;
    if (finish === "length") truncated++;
    const { body, references: refs } = parseCleanResponse(content);
    if (body) bodies.push(body);
    for (const r of refs) references.push(r);
    if (typeof options.onProgress === "function") options.onProgress(i + 1, sections.length);
  }

  const body = bodies.join("\n\n");
  const fidelity = validateFidelity(body, rawText);

  return buildCleanrFile({
    raw: rawText,
    body,
    references,
    source: options.source,
    model,
    settings: {
      model,
      temperature: callOpts.temperature,
      reasoning: callOpts.reasoning,
      promptTemplate: options.promptTemplate || null,
    },
    metadata: {
      model,
      sections: sections.length,
      calls,
      truncatedSections: truncated,
      referenceCount: references.length,
      fidelity,
    },
  });
}

module.exports = {
  CLEANR_SCHEMA_VERSION,
  DEFAULT_CLEAN_PROMPT,
  SECTION_TARGET_CHARS,
  buildCleanPrompt,
  sectionRawText,
  parseCleanResponse,
  validateFidelity,
  alnumFold,
  buildCleanrFile,
  validateCleanrFile,
  runCleanr,
};
