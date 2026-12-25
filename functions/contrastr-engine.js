/**
 * Contrastr engine — pure logic extracted from app.js for server-side use.
 *
 * No DOM, no browser APIs. Takes two documents in, returns structured results.
 * This is the single source of truth for:
 *   - the contrastr prompt template
 *   - response parsing and validation
 *   - the redact-then-loop algorithm
 *   - the .contrastr file schema
 *
 * Consumers: hilink GUI (app.js), API endpoint (index.js), Colab notebooks
 */

const PrepPending = require("./prep-pending.js");
const PrepRedact = require("./prep-redact.js"); // shared verbatim redaction

const CONTRASTR_SCHEMA_VERSION = 1;

const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
const MAX_RETRIES = 3;

const NOT_DESCRIBED_PREFIX = "Not described: ";

const DEFAULT_CONTRASTR_PROMPT = `You are a careful reader and subject matter expert investigating meaningful differences between the following documents.

{{docSections}}

## Your task

Let's define a concept as the meaning of text in a document, the meaning of which is determined by the role the concept plays within the context defined by the document as a whole.

An **A-to-B contrast** is a concept described in Document A that is sufficiently different from what is relevantly described (or not described, i.e. no conceptual counterpart) in Document B, such that the contrast explicitly or implicitly calls for more of a response from the reader in A compared to in B. A **B-to-A contrast** is the reverse.

Identify the single most important contrast in either direction. Extract the exact verbatim contrasting text from each document -- whether contiguous or non-contiguous -- that together express the contrast. If on the fence between lumping or splitting text/concept/contrast matching, lump.

If the "lower" document is simply silent on the concept (lacks any relevant counterpart altogether), simply draw the contrast by adding the prefix "Not described" to the selected text as follows: "Not described: [selection]".

Text shown as "..." has already been selected in prior rounds — skip it.

Respond with exactly ONE JSON object (not an array). No other text.

If an important contrast remains:

{"direction": "A→B", "selections": {"A": ["text from A that expresses the concept"], "B": ["relevant text from B"]}, "contrast": "contrast title", "significance": "reader response(s) that could be considered"}

- "direction": either "A→B" (A calls for more response) or "B→A" (B calls for more response)
- "selections": exact verbatim substrings; the "lower" doc's array can be [] if it's silent
- Selections must be exact verbatim substrings of the document text that encompass all the concept-relevant language (not from "..." portions)

If no important contrasts remain:

{"exhausted": true, "reason": "..."}`;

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

/**
 * Build the contrastr prompt from redacted documents.
 * @param {string[]} redactedDocs - [docA, docB] with "..." redactions
 * @param {string} [promptTemplate] - Custom template, or null/empty for default
 * @returns {string} Complete prompt ready for the LLM
 */
function buildContrastrPrompt(redactedDocs, promptTemplate) {
  const docSections = redactedDocs.map((doc, i) =>
    `## Document ${String.fromCharCode(65 + i)}\n\`\`\`\n${doc}\n\`\`\``
  ).join("\n\n");
  const template = promptTemplate || DEFAULT_CONTRASTR_PROMPT;
  return template.replace(/\{\{docSections\}\}/g, docSections);
}

// ── Response parsing ──

/**
 * Parse the raw LLM response text into a structured result.
 * @param {string} rawText - Raw model output
 * @returns {{ result: object|null, exhausted: boolean, error: string|null }}
 */
function parseContrastrResponse(rawText) {
  if (!rawText || !rawText.trim()) {
    return { result: null, exhausted: false, error: "Model returned empty response." };
  }

  const raw = rawText.trim();
  const stripped = stripCodeFences(raw);
  let obj = null;
  try { obj = JSON.parse(stripped); } catch (_) {}
  if (!obj) { try { obj = JSON.parse(sanitizeJsonEscapes(stripped)); } catch (_) {} }
  if (!obj) {
    obj = recoverTruncatedJson(sanitizeJsonEscapes(stripped))
      || recoverTruncatedJson(stripped);
  }
  if (!obj) {
    return {
      result: null,
      exhausted: false,
      error: `Model returned invalid JSON. Raw (first 300 chars): ${raw.slice(0, 300)}`,
    };
  }

  if (obj.exhausted) {
    return {
      result: null,
      exhausted: true,
      error: null,
      reason: obj.reason || "No more contrastrs found.",
    };
  }

  if (!obj.direction || !obj.selections) {
    return {
      result: null,
      exhausted: false,
      error: "Model response missing direction or selections.",
    };
  }

  const result = {
    direction: obj.direction,
    groupKey: obj.direction,
    selections: obj.selections,
    contrast: obj.contrast || obj.upread || "(no description)",
    significance: obj.significance || obj.clinicalSignificance || "",
  };

  return { result, exhausted: false, error: null };
}

// ── Redaction ──

/**
 * Apply redaction to a document text, replacing matched segments with "...".
 * Uses whitespace-normalized matching.
 * @param {string} text - The document text to redact
 * @param {string[]} segments - Verbatim text segments to redact
 * @returns {string} Text with matched segments replaced by "..."
 */
function applyRedaction(text, segments) {
  return PrepRedact.applyRedaction(text, segments);
}

// ── Not Described synthesis ──

/**
 * For backward compat and canonical form: given a result with empty selections
 * on one side, synthesize "Not described: ..." entries from the other side.
 * Mutates result.selections in place.
 * @param {object} result - A contrastr result with selections.A and selections.B
 */
function synthesizeNotDescribed(result) {
  for (const [lowerLabel, higherLabel] of [["A", "B"], ["B", "A"]]) {
    const lowerSegs = toArray(result.selections[lowerLabel] || []);
    const higherSegs = toArray(result.selections[higherLabel] || []);
    if (lowerSegs.length === 0 && higherSegs.length > 0) {
      result.selections[lowerLabel] = higherSegs.map(s => NOT_DESCRIBED_PREFIX + s);
    }
  }
}

/**
 * Parse a selection string for the "Not described: " prefix.
 * @param {string} sel - Selection text
 * @returns {{ isNotDescribed: boolean, text: string }}
 */
function parseNotDescribed(sel) {
  if (typeof sel === "string" && sel.startsWith(NOT_DESCRIBED_PREFIX)) {
    return { isNotDescribed: true, text: sel.slice(NOT_DESCRIBED_PREFIX.length) };
  }
  return { isNotDescribed: false, text: sel };
}

// ── File schema ──

/**
 * Build a canonical .contrastr file object.
 *
 * @param {object} params
 * @param {Array<{label: string, title?: string, text: string}>} params.documents
 * @param {object[]} params.results - Array of result objects
 * @param {object} params.metadata - { model, complete, caseId?, accessionId?, source? }
 * @param {object} [params.settings] - { promptTemplate?, temperature?, responseFormat?, webGrounding?, maxRounds? }
 * @returns {object} Complete .contrastr file object
 */
function buildContrastrFile({ documents, results, metadata, settings }) {
  // Always run synthesizeNotDescribed on results for canonical form
  const canonicalResults = results.map((r, i) => {
    const result = {
      id: r.id ?? i,
      direction: r.direction,
      groupKey: r.groupKey || r.direction,
      selections: { A: [...(r.selections.A || [])], B: [...(r.selections.B || [])] },
      contrast: r.contrast || r.upread || "(no description)",
      significance: r.significance || r.clinicalSignificance || "",
    };
    synthesizeNotDescribed(result);
    return result;
  });

  return {
    version: CONTRASTR_SCHEMA_VERSION,
    format: "contrastr",
    metadata: {
      createdAt: metadata.createdAt || new Date().toISOString(),
      model: metadata.model || "unknown",
      resultCount: canonicalResults.length,
      complete: !!metadata.complete,
      // Optional extension fields
      ...(metadata.caseId && { caseId: metadata.caseId }),
      ...(metadata.accessionId && { accessionId: metadata.accessionId }),
      ...(metadata.source && { source: metadata.source }),
    },
    settings: {
      promptTemplate: settings?.promptTemplate || DEFAULT_CONTRASTR_PROMPT,
      temperature: settings?.temperature ?? 1.0,
      ...(settings?.responseFormat && { responseFormat: settings.responseFormat }),
      ...(settings?.webGrounding != null && { webGrounding: settings.webGrounding }),
      ...(settings?.maxRounds != null && { maxRounds: settings.maxRounds }),
    },
    documents: documents.map((d, i) => ({
      label: d.label || String.fromCharCode(65 + i),
      ...(d.title && { title: d.title }),
      text: d.text,
    })),
    results: canonicalResults,
  };
}

/**
 * Validate a parsed .contrastr file object.
 * @param {object} data - Parsed JSON
 * @returns {{ valid: boolean, error?: string }}
 */
function validateContrastrFile(data) {
  if (!data || typeof data !== "object") {
    return { valid: false, error: "Not a valid JSON object." };
  }
  if (data.format !== "contrastr") {
    return { valid: false, error: `Expected format "contrastr", got "${data.format}".` };
  }
  if (!Array.isArray(data.documents) || data.documents.length < 2) {
    return { valid: false, error: "Missing or invalid documents array (need at least 2)." };
  }
  if (!data.documents.every(d => d && typeof d.text === "string")) {
    return { valid: false, error: "Each document must have a text field." };
  }
  if (!Array.isArray(data.results)) {
    return { valid: false, error: "Missing results array." };
  }
  return { valid: true };
}

// ── OpenRouter API call ──

async function callOpenRouter(prompt, apiKey, model, options = {}) {
  const temperature = options.temperature ?? 1.0;
  const responseFormat = options.responseFormat;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const body = {
      model,
      messages: [{ role: "user", content: prompt }],
      temperature,
    };
    // Only include response_format when explicitly requested
    // (some models like Gemini reject json_object)
    if (responseFormat && responseFormat !== "none") {
      body.response_format = { type: responseFormat };
    }

    const res = await fetch(OPENROUTER_API_URL, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://your-project-id.web.app",
        "X-Title": "hilink-contrastr-api",
      },
      body: JSON.stringify(body),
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
    return (data.choices[0].message?.content || "").trim();
  }
}

// ── Main contrastr loop ──

/**
 * Run the full contrastr extraction loop.
 *
 * @param {string[]} documents - Array of exactly 2 document texts [docA, docB]
 * @param {string} model - OpenRouter model ID
 * @param {string} apiKey - OpenRouter API key
 * @param {object} [options]
 * @param {number} [options.maxRounds=40] - Safety limit on LLM round trips
 * @param {number} [options.temperature=1.0]
 * @param {string} [options.promptTemplate] - Custom prompt template
 * @param {string} [options.responseFormat] - "json_object", "text", or null
 * @param {number} [options.timeoutMs=480000] - Bail before Cloud Function timeout
 * @param {string} [options.caseId] - Optional case ID for metadata
 * @param {string} [options.accessionId] - Optional accession ID for metadata
 * @param {Array<{label: string, title?: string}>} [options.documentMeta] - Optional labels/titles
 * @param {function} [options.onRound] - Callback(round, result) for progress
 * @returns {Promise<object>} .contrastr format object
 */
async function runContrastrLoop(documents, model, apiKey, options = {}) {
  const maxRounds = options.maxRounds ?? 40;
  const timeoutMs = options.timeoutMs ?? 480000;
  const startTime = Date.now();

  if (!Array.isArray(documents) || documents.length !== 2) {
    throw new Error("documents must be an array of exactly 2 strings");
  }
  if (documents.some(d => typeof d !== "string" || !d.trim())) {
    throw new Error("Both documents must be non-empty strings");
  }

  // Pending-set accounting (grounding-alignment-plan §3, Phase E): set removal
  // over a segment inventory; termination by consumption, not surface dedup.
  const inventories = documents.map((d) => PrepPending.inventory(d));
  const pending = inventories.map((inv) => PrepPending.fullPending(inv));
  const redactedDocs = documents.map((d, i) => PrepPending.render(d, inventories[i], pending[i]));
  const results = [];
  let nextId = 0;
  let stopReason = "unknown";
  let stopDetail = "";
  let round = 0;

  while (round < maxRounds) {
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

    const prompt = buildContrastrPrompt(redactedDocs, options.promptTemplate);
    const text = await callOpenRouter(prompt, apiKey, model, {
      temperature: options.temperature,
      responseFormat: options.responseFormat,
    });

    const parsed = parseContrastrResponse(text);

    if (parsed.error) {
      stopReason = "parse-error";
      stopDetail = parsed.error;
      break;
    }

    if (parsed.exhausted) {
      stopReason = "exhausted";
      stopDetail = parsed.reason || "No more contrastrs found.";
      break;
    }

    const result = {
      id: nextId,
      ...parsed.result,
    };

    // Synthesize "Not described:" entries for empty-selection sides
    synthesizeNotDescribed(result);

    // Account via set removal (skip "Not described:" entries); record only if
    // it consumes new text. Termination by consumption: zero ⇒ converged.
    let consumed = 0;
    for (const docLabel of ["A", "B"]) {
      const docIndex = docLabel === "A" ? 0 : 1;
      const segs = toArray(result.selections[docLabel] || [])
        .filter(s => !s.startsWith(NOT_DESCRIBED_PREFIX));
      if (segs.length > 0) {
        const r = PrepPending.consume(segs, inventories[docIndex], pending[docIndex]);
        redactedDocs[docIndex] = PrepPending.render(documents[docIndex], inventories[docIndex], pending[docIndex]);
        consumed += r.consumed.length;
      }
    }
    if (consumed === 0) {
      stopReason = "no-progress";
      stopDetail = "Stopped — no new text was accounted for.";
      break;
    }
    nextId++;
    results.push(result);

    // Progress callback
    if (options.onRound) {
      options.onRound(round, result);
    }
  }

  if (round >= maxRounds && stopReason === "unknown") {
    stopReason = "max-rounds";
    stopDetail = `Reached ${maxRounds} round limit.`;
  }

  const elapsed = Date.now() - startTime;

  // Build document metadata
  const docMeta = documents.map((text, i) => {
    const meta = options.documentMeta?.[i] || {};
    return {
      label: meta.label || String.fromCharCode(65 + i),
      ...(meta.title && { title: meta.title }),
      text,
    };
  });

  return buildContrastrFile({
    documents: docMeta,
    results,
    metadata: {
      createdAt: new Date().toISOString(),
      model,
      complete: stopReason === "exhausted" || stopReason === "fully-redacted",
      ...(options.caseId && { caseId: options.caseId }),
      ...(options.accessionId && { accessionId: options.accessionId }),
      source: "api",
      stopReason,
      stopDetail,
      rounds: round,
      generationTimeMs: elapsed,
    },
    settings: {
      promptTemplate: options.promptTemplate || DEFAULT_CONTRASTR_PROMPT,
      temperature: options.temperature ?? 1.0,
      responseFormat: options.responseFormat,
      maxRounds,
    },
  });
}

module.exports = {
  // Constants
  CONTRASTR_SCHEMA_VERSION,
  DEFAULT_CONTRASTR_PROMPT,
  NOT_DESCRIBED_PREFIX,

  // Core functions
  buildContrastrPrompt,
  parseContrastrResponse,
  applyRedaction,
  synthesizeNotDescribed,
  parseNotDescribed,

  // File schema
  buildContrastrFile,
  validateContrastrFile,

  // Utilities (shared with app.js)
  stripCodeFences,
  recoverTruncatedJson,
  toArray,

  // Full loop
  runContrastrLoop,
};
