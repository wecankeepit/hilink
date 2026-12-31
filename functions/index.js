const { onRequest } = require("firebase-functions/v2/https");
const { runVennrLoop } = require("./vennr-engine");
const { runContrastrLoop } = require("./contrastr-engine");
const { runAtomizr, runSummarize } = require("./atomizr-engine");
const { runDeheadr } = require("./deheadr-engine");
const { runQuestionr } = require("./questionr-engine");
const { runTreemapprScore } = require("./treemappr-engine");
const { runTestr } = require("./testr-engine");
const { runFactcheckrApi, DEFAULT_MODEL: FACTCHECKR_DEFAULT_MODEL } = require("./factcheckr-engine");
const { cleanSection, reconcileReferences } = require("./cleanr-v2");
const cleanrV3 = require("./cleanr-v3");
const cleanrRefBlocks = require("./cleanr-refblocks");
const cleanrPipeline = require("./cleanr-pipeline");
const { handleTabUse } = require("./tab-use");
const ai = require("./ai");
const { makeBloomwinnowCaller } = require("./bloomwinnow");

/**
 * Run a long async producer, streaming a whitespace heartbeat (~every 15s) so
 * slow clients/proxies don't drop the connection. Browsers (notably Safari)
 * impose a ~60s idle fetch timeout; receiving any bytes resets it. The final
 * body is JSON (leading whitespace is valid JSON, so the client parses normally;
 * on error the body carries an { error, detail } object with a 200 if headers
 * were already flushed, so clients should also check for a body-level `error`).
 */
async function sendWithHeartbeat(res, produce, errLabel) {
  res.set("Content-Type", "application/json");
  const hb = setInterval(() => { try { res.write(" "); } catch (_) { /* ignore */ } }, 15000);
  try {
    const result = ai.named(await Promise.race([produce(), ai.nextAsk()]));
    clearInterval(hb);
    if (res.headersSent) res.end(JSON.stringify(result));
    else res.status(200).json(result);
  } catch (e) {
    clearInterval(hb);
    console.error(`${errLabel}:`, e.message);
    const body = { error: errLabel || "Request failed", detail: e.message };
    if (res.headersSent) res.end(JSON.stringify(body));
    else res.status(500).json(body);
  }
}

/**
 * Build an OpenRouter chat caller matching the inline ones in cleanrTag /
 * cleanrRefblocks (3x retry on 429/5xx, temperature 0, low-effort reasoning by
 * default). Returns callLLM(prompt) -> { content, finish, usage }.
 */
function makeOpenRouterCaller({ model, apiKey, options, xTitle }) {
  return async (prompt) => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      const body = {
        model,
        messages: [{ role: "user", content: prompt }],
        temperature: options?.temperature ?? 0,
        max_tokens: options?.maxTokens ?? 32000,
      };
      body.reasoning = options?.reasoning === undefined ? { effort: "low" } : options.reasoning;
      const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": "https://your-project-id.web.app",
          "X-Title": xTitle || "hilink-cleanr",
        },
        body: JSON.stringify(body),
      });
      if (r.status === 429 || r.status >= 500) {
        if (attempt === 3) throw new Error(`API error ${r.status}`);
        await new Promise((s) => setTimeout(s, Math.min(2000 * 2 ** (attempt - 1), 10000)));
        continue;
      }
      if (!r.ok) {
        const errData = await r.json().catch(() => ({}));
        throw new Error(errData.error?.message || `HTTP ${r.status}`);
      }
      const j = await r.json();
      const c = j.choices?.[0];
      if (!c) throw new Error("No response from model");
      return { content: (c?.message?.content || "").trim(), finish: c?.finish_reason, usage: j.usage };
    }
  };
}

/**
 * POST /api/vennr/generate
 *
 * Request body:
 *   {
 *     "documents": ["text A", "text B", ...],  // 2-10 documents
 *     "model": "google/gemini-2.0-flash-001",  // OpenRouter model ID
 *     "apiKey": "sk-or-v1-...",                 // OpenRouter API key
 *     "options": {                              // optional
 *       "maxRounds": 100,
 *       "temperature": 1.0
 *     }
 *   }
 *
 * Response: .vennr format JSON (same as the file format)
 */
exports.vennrGenerate = onRequest(
  {
    timeoutSeconds: 540,
    memory: "512MiB",
    cors: true,
  },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed. Use POST." });
      return;
    }

    const { documents, model, apiKey, options } = req.body;

    // Validate
    if (!apiKey || typeof apiKey !== "string") {
      res.status(400).json({ error: "apiKey is required (OpenRouter API key)" });
      return;
    }
    if (!model || typeof model !== "string") {
      res.status(400).json({ error: "model is required (OpenRouter model ID)" });
      return;
    }
    if (!Array.isArray(documents) || documents.length < 2 || documents.length > 10) {
      res.status(400).json({ error: "documents must be an array of 2-10 strings" });
      return;
    }
    if (documents.some(d => typeof d !== "string" || !d.trim())) {
      res.status(400).json({ error: "All documents must be non-empty strings" });
      return;
    }

    try {
      const result = await runVennrLoop(documents, model, apiKey, {
        maxRounds: options?.maxRounds,
        temperature: options?.temperature,
        timeoutMs: 480000, // 8 min, leaving 1 min buffer for CF timeout
      });

      res.status(200).json(ai.named(result));
    } catch (e) {
      console.error("vennrGenerate error:", e.message);
      res.status(500).json({
        error: "Generation failed",
        detail: e.message,
      });
    }
  }
);

/**
 * POST /api/contrastr/generate
 *
 * Request body:
 *   {
 *     "documents": [                           // exactly 2
 *       {"label": "A", "title": "RWD", "text": "..."},
 *       {"label": "B", "title": "AI", "text": "..."}
 *     ],
 *     "model": "~google/gemini-flash-latest",  // OpenRouter model ID
 *     "apiKey": "sk-or-v1-...",                // OpenRouter API key
 *     "options": {                             // all optional
 *       "maxRounds": 40,
 *       "temperature": 1.0,
 *       "promptTemplate": null,                // null = use default
 *       "responseFormat": null,                // null = omit; "json_object" = send
 *       "caseId": "OS-00012",
 *       "accessionId": "AC421364e"
 *     }
 *   }
 *
 * Response: canonical .contrastr format JSON
 */
exports.contrastrGenerate = onRequest(
  {
    timeoutSeconds: 540,
    memory: "512MiB",
    cors: true,
  },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed. Use POST." });
      return;
    }

    const { documents, model, apiKey, options } = req.body;

    // Validate
    if (!apiKey || typeof apiKey !== "string") {
      res.status(400).json({ error: "apiKey is required (OpenRouter API key)" });
      return;
    }
    if (!model || typeof model !== "string") {
      res.status(400).json({ error: "model is required (OpenRouter model ID)" });
      return;
    }
    if (!Array.isArray(documents) || documents.length !== 2) {
      res.status(400).json({ error: "documents must be an array of exactly 2 objects with {label, text}" });
      return;
    }
    if (documents.some(d => !d || typeof d.text !== "string" || !d.text.trim())) {
      res.status(400).json({ error: "Both documents must have non-empty text fields" });
      return;
    }

    try {
      const result = await runContrastrLoop(
        documents.map(d => d.text),
        model,
        apiKey,
        {
          maxRounds: options?.maxRounds,
          temperature: options?.temperature,
          promptTemplate: options?.promptTemplate,
          responseFormat: options?.responseFormat,
          caseId: options?.caseId,
          accessionId: options?.accessionId,
          documentMeta: documents.map(d => ({
            label: d.label,
            title: d.title,
          })),
          timeoutMs: 480000, // 8 min, leaving 1 min buffer for CF timeout
        }
      );

      res.status(200).json(ai.named(result));
    } catch (e) {
      console.error("contrastrGenerate error:", e.message);
      res.status(500).json({
        error: "Generation failed",
        detail: e.message,
      });
    }
  }
);

/**
 * POST /api/atomizr/generate
 *
 * Layer 1 of the two-layer pipeline: atomize ONE document into a flat,
 * ordered sequence of self-contained sentences, each anchored to verbatim
 * span(s) of the source.
 *
 * Request body:
 *   {
 *     "document": "markdown text...",          // single document (string)
 *     "model": "~google/gemini-flash-latest",  // OpenRouter model ID
 *     "apiKey": "sk-or-v1-...",                // OpenRouter API key
 *     "options": {                             // all optional
 *       "temperature": 0.2,
 *       "promptTemplate": null,                // null = use default
 *       "responseFormat": null                 // null = omit; "json_object" = send
 *     }
 *   }
 *
 * Also accepts {"documents": ["text"]} (1-element array) for symmetry.
 *
 * Response: canonical .atomizr format JSON
 */
exports.atomizrGenerate = onRequest(
  {
    timeoutSeconds: 300,
    ...ai.OPTIONS,
    cors: true,
  },
  ai.withVisitorAi(async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed. Use POST." });
      return;
    }

    const { document, documents, model, apiKey, options } = req.body;

    // Accept either `document` (string) or `documents` (1-element array)
    let docText = document;
    if (typeof docText !== "string" && Array.isArray(documents)) {
      const first = documents[0];
      docText = typeof first === "string" ? first : first?.text;
    }

    // Validate
    if (!apiKey || typeof apiKey !== "string") {
      res.status(400).json({ error: "apiKey is required (OpenRouter API key)" });
      return;
    }
    if (!model || typeof model !== "string") {
      res.status(400).json({ error: "model is required (OpenRouter model ID)" });
      return;
    }
    if (typeof docText !== "string" || !docText.trim()) {
      res.status(400).json({ error: "document is required (non-empty string)" });
      return;
    }

    await sendWithHeartbeat(res, () => runAtomizr(docText, model, apiKey, {
      temperature: options?.temperature,
      promptTemplate: options?.promptTemplate,
      responseFormat: options?.responseFormat,
    }), "Generation failed");
  })
);

/**
 * POST /api/atomizr/summarize
 *
 * Layer N of the two-layer pipeline: summarize an ordered list of sentences
 * (the previous atomizr level's output) into a SHORTER flat sequence of
 * self-contained sentences, each mapped to the prior-level source indices it
 * covers (tiling).
 *
 * Request body:
 *   {
 *     "sentences": ["sentence 0", "sentence 1", ...],  // prior level, in order
 *     "model": "~google/gemini-flash-latest",          // OpenRouter model ID
 *     "apiKey": "sk-or-v1-...",                         // OpenRouter API key
 *     "options": {                                      // all optional
 *       "temperature": 0.2,
 *       "promptTemplate": null,                         // null = use default
 *       "responseFormat": null                          // null = omit; "json_object" = send
 *     }
 *   }
 *
 * Response: { "summaries": [{ id, ordinal, sentence, sources:[int] }, ...] }
 */
exports.atomizrSummarize = onRequest(
  {
    timeoutSeconds: 300,
    ...ai.OPTIONS,
    cors: true,
  },
  ai.withVisitorAi(async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed. Use POST." });
      return;
    }

    const { sentences, model, apiKey, options } = req.body;

    if (!apiKey || typeof apiKey !== "string") {
      res.status(400).json({ error: "apiKey is required (OpenRouter API key)" });
      return;
    }
    if (!model || typeof model !== "string") {
      res.status(400).json({ error: "model is required (OpenRouter model ID)" });
      return;
    }
    if (!Array.isArray(sentences) || sentences.length === 0) {
      res.status(400).json({ error: "sentences is required (non-empty array of strings)" });
      return;
    }

    await sendWithHeartbeat(res, () => runSummarize(
      sentences.map((s) => String(s)),
      model,
      apiKey,
      {
        temperature: options?.temperature,
        promptTemplate: options?.promptTemplate,
        responseFormat: options?.responseFormat,
      }
    ), "Summarization failed");
  })
);

/**
 * POST /api/deheadr/generate
 *
 * The subtractive dual of atomizr (deheadr-plan.md). Partition ONE document
 * into verbatim spans labeled `body` (kept) or `heading` (stripped internally-
 * facing scaffold: titles, section headings, page numbers, TOC, index), and
 * return the document with heading material removed and body prose byte-
 * identical. Sibling of atomizr in the pipeline `cleanr → { atomizr | deheadr }`.
 *
 * Request body:
 *   {
 *     "document": "markdown text...",          // single document (string)
 *     "model": "~google/gemini-flash-latest",  // OpenRouter model ID
 *     "apiKey": "sk-or-v1-...",                // OpenRouter API key
 *     "options": {                             // all optional
 *       "temperature": 0.2,
 *       "promptTemplate": null,                // null = use default
 *       "responseFormat": null                 // null = omit; "json_object" = send
 *     }
 *   }
 *
 * Also accepts {"documents": ["text"]} (1-element array) for symmetry.
 *
 * Response: canonical .deheadr format JSON
 */
exports.deheadrGenerate = onRequest(
  {
    timeoutSeconds: 300,
    ...ai.OPTIONS,
    cors: true,
  },
  ai.withVisitorAi(async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed. Use POST." });
      return;
    }

    const { document, documents, model, apiKey, options } = req.body;

    // Accept either `document` (string) or `documents` (1-element array)
    let docText = document;
    if (typeof docText !== "string" && Array.isArray(documents)) {
      const first = documents[0];
      docText = typeof first === "string" ? first : first?.text;
    }

    if (!apiKey || typeof apiKey !== "string") {
      res.status(400).json({ error: "apiKey is required (OpenRouter API key)" });
      return;
    }
    if (!model || typeof model !== "string") {
      res.status(400).json({ error: "model is required (OpenRouter model ID)" });
      return;
    }
    if (typeof docText !== "string" || !docText.trim()) {
      res.status(400).json({ error: "document is required (non-empty string)" });
      return;
    }

    await sendWithHeartbeat(res, () => runDeheadr(docText, model, apiKey, {
      temperature: options?.temperature,
      promptTemplate: options?.promptTemplate,
      responseFormat: options?.responseFormat,
    }), "Generation failed");
  })
);

/**
 * POST /api/cleanr/section
 *
 * Clean ONE section into { body, references } (a single LLM call). The client
 * orchestrates sectioning + concurrency so it can render progressively.
 *
 * Body: { sectionText, model, apiKey, options:{ reasoning, temperature, promptTemplate } }
 * Response: { body, references, truncated }
 */
exports.cleanrCleanSection = onRequest(
  { timeoutSeconds: 300, ...ai.OPTIONS, cors: true },
  ai.withVisitorAi(async (req, res) => {
    if (req.method !== "POST") { res.status(405).json({ error: "Method not allowed. Use POST." }); return; }
    const { sectionText, model, apiKey, options } = req.body || {};
    if (!apiKey || typeof apiKey !== "string") { res.status(400).json({ error: "apiKey is required" }); return; }
    if (!model || typeof model !== "string") { res.status(400).json({ error: "model is required" }); return; }
    if (typeof sectionText !== "string" || !sectionText.trim()) { res.status(400).json({ error: "sectionText is required" }); return; }
    await sendWithHeartbeat(res, () => cleanSection(sectionText, model, apiKey, {
      reasoning: options?.reasoning,
      temperature: options?.temperature,
      promptTemplate: options?.promptTemplate,
    }), "Section clean failed");
  })
);

/**
 * POST /api/cleanr/reconcile
 *
 * Global meta reconciliation: turn the collected per-section references into
 * unique external works with coord-free citing contexts (the client maps coords).
 *
 * Body: { references, spineText, model, apiKey, options:{ reasoning } }
 * Response: { references, bibliographyFound, truncated }
 */
exports.cleanrReconcile = onRequest(
  { timeoutSeconds: 300, ...ai.OPTIONS, cors: true },
  ai.withVisitorAi(async (req, res) => {
    if (req.method !== "POST") { res.status(405).json({ error: "Method not allowed. Use POST." }); return; }
    const { references, spineText, bibText, model, apiKey, options } = req.body || {};
    if (!apiKey || typeof apiKey !== "string") { res.status(400).json({ error: "apiKey is required" }); return; }
    if (!model || typeof model !== "string") { res.status(400).json({ error: "model is required" }); return; }
    if (!Array.isArray(references)) { res.status(400).json({ error: "references[] is required" }); return; }
    await sendWithHeartbeat(res, () => reconcileReferences(references, spineText || "", model, apiKey, {
      reasoning: options?.reasoning,
      bibText: bibText || undefined,
    }), "Reconcile failed");
  })
);

/**
 * POST /api/cleanr/tag  (cleanr v3)
 *
 * Tag ONE spine chunk: return the verbatim reference-apparatus spans the model
 * finds (the client locates them against the spine + assembles .cleanr, so it can
 * render progressively). The model emits only { text, type, work } — see
 * cleanr-v3.DEFAULT_META_PROMPT_V3.
 *
 * Body: { chunk, model, apiKey, options:{ reasoning, temperature, maxTokens, promptTemplate } }
 * Response: { items: [{text,type,work}], finish }
 */
exports.cleanrTag = onRequest(
  { timeoutSeconds: 300, ...ai.OPTIONS, cors: true },
  ai.withVisitorAi(async (req, res) => {
    if (req.method !== "POST") { res.status(405).json({ error: "Method not allowed. Use POST." }); return; }
    const { chunk, model, apiKey, options } = req.body || {};
    if (!apiKey || typeof apiKey !== "string") { res.status(400).json({ error: "apiKey is required" }); return; }
    if (!model || typeof model !== "string") { res.status(400).json({ error: "model is required" }); return; }
    if (typeof chunk !== "string" || !chunk.trim()) { res.status(400).json({ error: "chunk is required" }); return; }

    const callLLM = async (prompt) => {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const body = {
          model,
          messages: [{ role: "user", content: prompt }],
          temperature: options?.temperature ?? 0,
          max_tokens: options?.maxTokens ?? 32000,
        };
        if (options?.reasoning) body.reasoning = options.reasoning;
        const r = await ai.aiFetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "HTTP-Referer": "https://your-project-id.web.app",
            "X-Title": "hilink-cleanr-v3",
          },
          body: JSON.stringify(body),
        });
        if (r.status === 429 || r.status >= 500) {
          if (attempt === 3) throw new Error(`API error ${r.status}`);
          await new Promise((s) => setTimeout(s, Math.min(2000 * 2 ** (attempt - 1), 10000)));
          continue;
        }
        if (!r.ok) {
          const errData = await r.json().catch(() => ({}));
          throw new Error(errData.error?.message || `HTTP ${r.status}`);
        }
        const j = await r.json();
        const c = j.choices?.[0];
        if (!c) throw new Error("No response from model");
        return { content: (c?.message?.content || "").trim(), finish: c?.finish_reason, usage: j.usage };
      }
    };

    await sendWithHeartbeat(res, async () => {
      const { items, finish } = await cleanrV3.tagChunk(chunk, callLLM, { prompt: options?.promptTemplate });
      return { items, finish };
    }, "Tag failed");
  })
);

/**
 * POST /api/cleanr/refblocks — cleanr author–year reference-block READER.
 *
 * Guarded LLM fallback for the deterministic reconciler: reads a document's
 * reference list(s) and returns their entries as structured records, robust to
 * any bibliography style (where the positional surnamesOf parser mis-keys
 * entries and cites go unmatched). The CLIENT fold-locates these entries against
 * its spine (so spans stay in spine coords) and excises the region(s) from main.
 *
 * Request body:
 *   { "doc": "<spine text>", "model": "~google/gemini-flash-latest",
 *     "apiKey": "sk-or-v1-...", "options": { "promptTemplate"?, "maxChars"?,
 *     "reasoning"?, "temperature"? } }
 * Response: { "items": [{ "full", "surnames":[], "year", "digital" }, ...] }
 */
exports.cleanrRefblocks = onRequest(
  { timeoutSeconds: 300, ...ai.OPTIONS, cors: true },
  ai.withVisitorAi(async (req, res) => {
    if (req.method !== "POST") { res.status(405).json({ error: "Method not allowed. Use POST." }); return; }
    const { doc, model, apiKey, options } = req.body || {};
    if (!apiKey || typeof apiKey !== "string") { res.status(400).json({ error: "apiKey is required" }); return; }
    if (!model || typeof model !== "string") { res.status(400).json({ error: "model is required" }); return; }
    if (typeof doc !== "string" || !doc.trim()) { res.status(400).json({ error: "doc is required" }); return; }

    const callLLM = async (prompt) => {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const body = {
          model,
          messages: [{ role: "user", content: prompt }],
          temperature: options?.temperature ?? 0,
          max_tokens: options?.maxTokens ?? 32000,
        };
        if (options?.reasoning) body.reasoning = options.reasoning;
        const r = await ai.aiFetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "HTTP-Referer": "https://your-project-id.web.app",
            "X-Title": "hilink-cleanr-refblocks",
          },
          body: JSON.stringify(body),
        });
        if (r.status === 429 || r.status >= 500) {
          if (attempt === 3) throw new Error(`API error ${r.status}`);
          await new Promise((s) => setTimeout(s, Math.min(2000 * 2 ** (attempt - 1), 10000)));
          continue;
        }
        if (!r.ok) {
          const errData = await r.json().catch(() => ({}));
          throw new Error(errData.error?.message || `HTTP ${r.status}`);
        }
        const j = await r.json();
        const c = j.choices?.[0];
        if (!c) throw new Error("No response from model");
        return { content: (c?.message?.content || "").trim(), finish: c?.finish_reason, usage: j.usage };
      }
    };

    await sendWithHeartbeat(res, async () => {
      const items = await cleanrRefBlocks.readEntries(doc, callLLM, { prompt: options?.promptTemplate, maxChars: options?.maxChars });
      return { items };
    }, "Refblocks failed");
  })
);

/**
 * POST /api/cleanr/describe — cleanr stage 4 (optional, user-gated).
 *
 * Describe ONE logical figure/table (one or more region images sharing a
 * label) for a reader who cannot see it. The caller supplies everything the
 * model needs: the raw region render(s), the label, the legend, the spine
 * sentences that reference the region, and (for tables) the machine-extracted
 * cell text so exact values come from text, not pixel transcription.
 *
 * Request body:
 *   {
 *     "images": ["<base64 jpeg>" | "data:image/jpeg;base64,..."],  // 1..4
 *     "kind": "table" | "image",
 *     "label": "Table 1" | null,
 *     "caption": "Table 1: ..." | null,
 *     "citedBy": ["sentence", ...],
 *     "regionText": "raw extracted cell text" | null,
 *     "anchorContext": "body text around the region's reading-order anchor" | null,
 *     "nearby": ["Figure 3: <caption>", ...] | null,  // labeled siblings, for unlabeled regions
 *     "model": "~google/gemini-flash-latest",   // must be multimodal
 *     "apiKey": "sk-or-v1-...",
 *     "options": { "temperature": 0.2, "maxTokens": 2000 }
 *   }
 *
 * Response: { "description": "..." }
 */
exports.cleanrDescribe = onRequest(
  { timeoutSeconds: 300, memory: "512MiB", cors: true },
  async (req, res) => {
    if (req.method !== "POST") { res.status(405).json({ error: "Method not allowed. Use POST." }); return; }
    const { images, kind, label, caption, citedBy, regionText, anchorContext, nearby, model, apiKey, options } = req.body || {};
    if (!apiKey || typeof apiKey !== "string") { res.status(400).json({ error: "apiKey is required" }); return; }
    if (!model || typeof model !== "string") { res.status(400).json({ error: "model is required" }); return; }
    if (!Array.isArray(images) || !images.length || images.length > 4) { res.status(400).json({ error: "images must be an array of 1-4 base64 JPEGs" }); return; }

    const what = label || (kind === "table" ? "a table" : "a figure");
    const parts = [];
    parts.push(`You are describing ${label ? label : (kind === "table" ? "a table" : "a figure")} from a document to a reader who cannot see it.`);
    if (citedBy && citedBy.length) {
      parts.push(`They have read the document's prose, which refers to it in these sentences:\n${citedBy.map((s) => "- " + s).join("\n")}`);
    }
    if (caption) parts.push(`Its caption reads: ${caption}`);
    if (anchorContext) parts.push(`It appears amid this passage of the document:\n${anchorContext}`);
    if (Array.isArray(nearby) && nearby.length) {
      parts.push(`This region is unlabeled. For orientation, the labeled figures/tables nearest it in the document are listed below — use them only to infer what this region relates to (e.g. a sub-panel of one of them); do NOT describe them:\n${nearby.map((s) => "- " + s).join("\n")}`);
    }
    if (regionText) parts.push(`Raw machine-extracted text of the region (layout may be lost — trust the image for structure, this text for exact values):\n${regionText}`);
    parts.push(
      `Write a description that: (1) says in one sentence what kind of visual this is and what it shows overall; ` +
      `(2) describes its structure — panels, axes, columns and rows; ` +
      `(3) reports the specific values and comparisons that the referring sentences rely on, so the reader can verify the document's claims; ` +
      `(4) notes any clear pattern a sighted reader would notice that the prose does not mention.\n` +
      `Constraints: complete sentences only — no bullet points, no markdown, no headers (this text is spliced into the document's prose). ` +
      `Do not repeat the caption. Do not speculate beyond what is visible. ` +
      `Begin with "${what} shows" or similar. Aim for 100-200 words; a large table may take up to 300 to cover the load-bearing rows.`);
    const content = [
      { type: "text", text: parts.join("\n\n") },
      ...images.map((b) => ({ type: "image_url", image_url: { url: b.startsWith("data:") ? b : "data:image/jpeg;base64," + b } })),
    ];

    await sendWithHeartbeat(res, async () => {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "HTTP-Referer": "https://your-project-id.web.app",
            "X-Title": "hilink-cleanr-describe",
          },
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content }],
            temperature: options?.temperature ?? 0.2,
            // generous: reasoning models spend thinking tokens inside this budget
            max_tokens: options?.maxTokens ?? 8000,
            reasoning: options?.reasoning === undefined ? { effort: "low" } : options.reasoning,
          }),
        });
        if (r.status === 429 || r.status >= 500) {
          if (attempt === 3) throw new Error(`API error ${r.status}`);
          await new Promise((s) => setTimeout(s, Math.min(2000 * 2 ** (attempt - 1), 10000)));
          continue;
        }
        if (!r.ok) {
          const errData = await r.json().catch(() => ({}));
          throw new Error(errData.error?.message || `HTTP ${r.status}`);
        }
        const j = await r.json();
        const c = j.choices?.[0];
        if (!c) throw new Error("No response from model");
        const description = (c.message?.content || "").trim();
        if (!description) throw new Error("Empty description from model");
        return { description, finish: c.finish_reason, usage: j.usage };
      }
    }, "Describe failed");
  }
);

/**
 * POST /api/cleanr/assemble — the "fat" PDF → clean-artifact endpoint.
 *
 * Runs the full cleanr pipeline server-side (extract → linearize → author–year
 * probe w/ refblocks fallback OR LLM tagging → reconcile/numbered overrides →
 * link/front-matter locators → footnote routing) and returns the assembled
 * artifact in one call. Shares the orchestration with cleanr-eval/run.js via
 * functions/cleanr-pipeline.js. Sync + heartbeat (see sendWithHeartbeat);
 * caller's OpenRouter key pays for the LLM steps (open access, like /tag).
 *
 * Request body (JSON):
 *   {
 *     "pdfUrl":   "https://…/doc.pdf",   // OR "pdfBase64": "<base64 PDF bytes>"
 *     "model":    "~google/gemini-flash-latest",  // optional; this is the default
 *     "apiKey":   "sk-or-v1-...",        // REQUIRED — caller's OpenRouter key, OR
 *     "bloomwinnowKey": "bw_...",        // caller's bloomwinnow key: their subscriptions answer (model and options are not used)
 *     "options":  { "promptTemplate"?, "reasoning"?, "temperature"?, "maxChars"? }
 *   }
 * Response: { cleanrVersion, reconciled, mainText, meta[], nonlang[], pdfText,
 *             pdfMd, stats } — see cleanr-assemble-spec.md §2.3.
 */
exports.cleanrAssemble = onRequest(
  { timeoutSeconds: 3600, memory: "1GiB", cors: true },
  async (req, res) => {
    if (req.method !== "POST") { res.status(405).json({ error: "Method not allowed. Use POST." }); return; }
    const { pdfUrl, pdfBase64, model: modelIn, apiKey, bloomwinnowKey, options } = req.body || {};
    const subs = typeof bloomwinnowKey === "string" && bloomwinnowKey !== "";
    const model = subs ? "bloomwinnow" : (typeof modelIn === "string" && modelIn.trim()) ? modelIn : "~google/gemini-flash-latest";
    if (!subs && (!apiKey || typeof apiKey !== "string")) { res.status(400).json({ error: "apiKey is required" }); return; }
    if ((typeof pdfUrl !== "string" || !pdfUrl.trim()) && (typeof pdfBase64 !== "string" || !pdfBase64.trim())) {
      res.status(400).json({ error: "pdfUrl or pdfBase64 is required" }); return;
    }

    await sendWithHeartbeat(res, async () => {
      // 1. Obtain PDF bytes.
      let buf;
      if (typeof pdfUrl === "string" && pdfUrl.trim()) {
        const pr = await fetch(pdfUrl);
        if (!pr.ok) throw new Error(`pdfUrl fetch failed: HTTP ${pr.status}`);
        buf = Buffer.from(await pr.arrayBuffer());
      } else {
        buf = Buffer.from(pdfBase64, "base64");
      }
      // 2. Extract spine via the canonical Cloud Run extractor.
      const spine = await cleanrPipeline.extractSpine(buf, { name: "document.pdf" });
      // 3. In-process LLM dispatch (caller's key pays).
      const tagLLM = subs
        ? makeBloomwinnowCaller({ key: bloomwinnowKey })
        : makeOpenRouterCaller({ model, apiKey, options, xTitle: "hilink-cleanr-assemble" });
      const tagFn = async (chunk) => (await cleanrV3.tagChunk(chunk, tagLLM, { prompt: options?.promptTemplate })).items;
      const refblocksFn = async (doc) => cleanrRefBlocks.readEntries(doc, tagLLM, { maxChars: options?.maxChars });
      // 4. Assemble + project to the response artifact.
      const { doc, stats } = await cleanrPipeline.assembleDoc(spine, { model, tagFn, refblocksFn });
      return cleanrPipeline.docToArtifact(doc, spine.text, stats);
    }, "Assemble failed");
  }
);

/**
 * POST /api/questionr/generate
 *
 * Single-shot question discovery: finds questions addressed by ALL documents.
 *
 * Request body:
 *   {
 *     "documents": ["text A", "text B", ...],  // 2-10 documents
 *     "model": "google/gemini-2.0-flash-001",  // OpenRouter model ID
 *     "apiKey": "sk-or-v1-...",                 // OpenRouter API key
 *     "options": {                              // optional
 *       "temperature": 1.0
 *     }
 *   }
 *
 * Response: .questionr format JSON
 */
exports.questionrGenerate = onRequest(
  {
    timeoutSeconds: 540,
    memory: "512MiB",
    cors: true,
  },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed. Use POST." });
      return;
    }

    const { documents, model, apiKey, options } = req.body;

    if (!apiKey || typeof apiKey !== "string") {
      res.status(400).json({ error: "apiKey is required (OpenRouter API key)" });
      return;
    }
    if (!model || typeof model !== "string") {
      res.status(400).json({ error: "model is required (OpenRouter model ID)" });
      return;
    }
    if (!Array.isArray(documents) || documents.length < 1 || documents.length > 10) {
      res.status(400).json({ error: "documents must be an array of 1-10 strings" });
      return;
    }
    if (documents.some(d => typeof d !== "string" || !d.trim())) {
      res.status(400).json({ error: "All documents must be non-empty strings" });
      return;
    }

    try {
      const result = await runQuestionr(documents, model, apiKey, {
        temperature: options?.temperature,
        level: options?.level,
        maxTiers: options?.maxTiers,
        // Signed agreement is scored in-round by default; score:false → bare tree.
        score: options?.score,
        ssiLevel: options?.ssiLevel,
        timeoutMs: 480000,
      });

      res.status(200).json(ai.named(result));
    } catch (e) {
      console.error("questionrGenerate error:", e.message);
      res.status(500).json({
        error: "Generation failed",
        detail: e.message,
      });
    }
  }
);

/**
 * POST /api/treemappr/score
 *
 * Send 2–10 documents (text strings or { pdfUrl } / { pdfBase64 }), get a SIGNED
 * Semantic Similarity Index (ssi.value, -1..1) plus coverage/dispersion and the
 * per-level / per-partition breakdown. scoper: "questionr" (default) | "vennr" |
 * "contrastr" (contrastr requires exactly 2 documents). PDF items are always
 * cleanr'd; text items are cleanr'd only when options.cleanr is true; atomizr
 * (level 1) runs last when options.atomizr is set.
 *
 * Request body:
 *   {
 *     "documents": ["text A", { "pdfUrl": "https://…/b.pdf" }, ...],  // 2–10
 *     "model": "~google/gemini-flash-latest",  // optional
 *     "apiKey": "sk-or-v1-...",                 // required (OpenRouter key)
 *     "options": { "scoper": "questionr", "cleanr": false, "atomizr": false,
 *                  "ssiLevel": "leaf",
 *                  "temperature": 1.0, "maxTiers": null }
 *   }
 *   ssiLevel: "leaf" (default) | "root" | integer X (X above leaf) — the cut the
 *             headline ssi.value is computed over. (Scoring is always on here —
 *             it's the endpoint's purpose; questionr scores in-round.)
 *
 * Response: see treemappr-score-spec.md. Signed: headline ssi.value (-1..1),
 * poorFit (no shared point) → ssi.value = 0. Synchronous with sendWithHeartbeat.
 */
exports.treemapprScore = onRequest(
  { timeoutSeconds: 3600, memory: "1GiB", cors: true },
  async (req, res) => {
    if (req.method !== "POST") { res.status(405).json({ error: "Method not allowed. Use POST." }); return; }
    const { documents, model: modelIn, apiKey, options } = req.body || {};
    const model = (typeof modelIn === "string" && modelIn.trim()) ? modelIn : "~google/gemini-flash-latest";
    if (!apiKey || typeof apiKey !== "string") { res.status(400).json({ error: "apiKey is required (OpenRouter API key)" }); return; }
    if (!Array.isArray(documents) || documents.length < 2 || documents.length > 10) {
      res.status(400).json({ error: "documents must be an array of 2-10 strings" }); return;
    }
    const validDoc = (d) =>
      (typeof d === "string" && d.trim()) ||
      (d && typeof d === "object" &&
        ((typeof d.pdfUrl === "string" && d.pdfUrl.trim()) ||
         (typeof d.pdfBase64 === "string" && d.pdfBase64.trim())));
    if (!documents.every(validDoc)) {
      res.status(400).json({ error: "Each document must be a non-empty string or { pdfUrl } / { pdfBase64 }" }); return;
    }
    const scoper = (options && options.scoper) || "questionr";
    if (!["questionr", "contrastr", "vennr"].includes(scoper)) {
      res.status(400).json({ error: `Invalid scoper "${scoper}" (expected questionr | contrastr | vennr)` }); return;
    }
    if (scoper === "contrastr" && documents.length !== 2) {
      res.status(400).json({ error: `scoper "contrastr" requires exactly 2 documents (got ${documents.length})` }); return;
    }
    const ssiLevel = options && options.ssiLevel;
    if (ssiLevel != null && ssiLevel !== "leaf" && ssiLevel !== "root" && !Number.isInteger(ssiLevel)) {
      res.status(400).json({ error: `Invalid ssiLevel "${ssiLevel}" (expected "leaf" | "root" | integer)` }); return;
    }
    await sendWithHeartbeat(res, async () => {
      const callModel = makeOpenRouterCaller({ model, apiKey, options, xTitle: "hilink-treemappr" });
      return await runTreemapprScore(documents, model, apiKey, options || {}, callModel);
    }, "Treemappr scoring failed");
  }
);

/**
 * POST /api/testr/run
 *
 * Reconstruction-testing score. Takes an already-computed .vennr / .questionr /
 * .contrastr SOURCE object (it must carry documents[].text), derives the
 * multi-document excerpt sets at the chosen cut, samples (excerpt, held-out doc)
 * trials, and for each one redacts that doc's single excerpt, asks the model to
 * reconstruct it from the rest, and scores the prediction 0..1 against the
 * actual text. With ablation on, also predicts with the other docs removed so
 * lift = with − without isolates the cross-document information.
 *
 * Request body:
 *   {
 *     "source": <.vennr | .questionr | .contrastr object>,  // required
 *     "model": "~google/gemini-flash-latest",               // optional
 *     "apiKey": "sk-or-v1-...",                              // required
 *     "options": {
 *       "cut": "leaf" | "root" | <int>,        // questionr cut; default "leaf"
 *       "sampling": { "budget": 40, "perUnitCap": 3 },
 *       "ablation": true,                       // run the no-other-docs control
 *       "concurrency": 4, "temperature": 1.0
 *     }
 *   }
 *
 * Response: .testr object — headline { fidelity, lift, ci95, metric }, per-unit
 * breakdown with per-trial prediction/groundTruth, and a skipped[] list.
 */
exports.testrRun = onRequest(
  { timeoutSeconds: 3600, memory: "1GiB", cors: true },
  async (req, res) => {
    if (req.method !== "POST") { res.status(405).json({ error: "Method not allowed. Use POST." }); return; }
    const { source, model: modelIn, apiKey, options } = req.body || {};
    const model = (typeof modelIn === "string" && modelIn.trim()) ? modelIn : "~google/gemini-flash-latest";
    if (!apiKey || typeof apiKey !== "string") { res.status(400).json({ error: "apiKey is required (OpenRouter API key)" }); return; }
    if (!source || typeof source !== "object" || Array.isArray(source)) {
      res.status(400).json({ error: "source must be a .vennr / .questionr / .contrastr object" }); return;
    }
    if (!Array.isArray(source.documents) || !source.documents.length ||
        !source.documents.every((d) => d && typeof d.text === "string" && d.text.trim())) {
      res.status(400).json({ error: "source.documents must be a non-empty array of { label, text } (text required)" }); return;
    }
    const cut = options && options.cut;
    if (cut != null && cut !== "leaf" && cut !== "root" && !Number.isInteger(cut)) {
      res.status(400).json({ error: `Invalid cut "${cut}" (expected "leaf" | "root" | integer)` }); return;
    }
    await sendWithHeartbeat(res, async () => {
      const callModel = makeOpenRouterCaller({ model, apiKey, options, xTitle: "hilink-testr" });
      return await runTestr(source, model, apiKey, options || {}, callModel);
    }, "Testr run failed");
  }
);

/**
 * POST /api/factcheckr/run
 *
 * Errors-of-commission fact check over 1–10 documents (factcheckr-plan.md).
 * Spans each document into checkable steps with a derivation DAG, detects
 * candidate errors, adversarially verifies each one (trinary; only
 * Contradicted-with-certain-disproof fires), and prunes the derivation shadow
 * of a broken link (first-error-per-chain). With `prompt` supplied, runs the
 * two-phase protocol (§5-bis): phase 1 checks responses prompt-redacted with
 * external candidates deferred; phase 2 introduces the prompt per surviving
 * chain for pairing checks, and the prompt itself is checked once.
 *
 * Request body:
 *   {
 *     "documents": ["response text …", …],                  // 1–10 strings
 *     "prompt": { "text": "…", "attachmentsText": ["…"] },  // optional (two-phase)
 *     "model": "deepseek/deepseek-v4-flash",                 // default (not enforced)
 *     "apiKey": "sk-or-v1-...",                              // required
 *     "options": { "temperature": 0, "webSearch": true, "checkPrompt": true,
 *                  "concurrency": 4, "spanBatchK": 8, "detectBatch": 12 }
 *   }
 *
 * Response: .factcheckr v1 object — per-step verdicts (error | no-error-found |
 * uncheckable | not-checked) with disproof records, promptSteps, summary.
 */
exports.factcheckrRun = onRequest(
  { timeoutSeconds: 3600, memory: "1GiB", cors: true },
  async (req, res) => {
    if (req.method !== "POST") { res.status(405).json({ error: "Method not allowed. Use POST." }); return; }
    const { documents, prompt, model: modelIn, apiKey, options } = req.body || {};
    const model = (typeof modelIn === "string" && modelIn.trim()) ? modelIn : FACTCHECKR_DEFAULT_MODEL;
    if (!apiKey || typeof apiKey !== "string") { res.status(400).json({ error: "apiKey is required (OpenRouter API key)" }); return; }
    if (!Array.isArray(documents) || documents.length < 1 || documents.length > 10 ||
        !documents.every((d) => typeof d === "string" && d.trim())) {
      res.status(400).json({ error: "documents must be an array of 1-10 non-empty strings" }); return;
    }
    if (prompt != null && (typeof prompt !== "object" || typeof prompt.text !== "string" || !prompt.text.trim())) {
      res.status(400).json({ error: "prompt, when given, must be { text, attachmentsText? } with non-empty text" }); return;
    }
    await sendWithHeartbeat(res, () => runFactcheckrApi(documents, model, apiKey, {
      ...(options || {}),
      prompt: prompt || null,
    }), "Factcheckr run failed");
  }
);

/** POST /api/tabs/use {"tab"} — moves that tab to the front of the site's tab order. */
exports.tabUse = onRequest({ maxInstances: 2 }, (req, res) =>
  handleTabUse(req, res, () => {
    const admin = require("firebase-admin");
    if (!admin.apps.length) admin.initializeApp();
    return admin.firestore();
  })
);

/** One request to free AI, or to an account or subscription of the visitor's own (ai.js). */
exports.askModel = onRequest(
  { timeoutSeconds: 300, ...ai.OPTIONS, cors: true },
  ai.withVisitorAi((req, res) => ai.askModel(req, res, sendWithHeartbeat))
);

/** The box at the foot of the page (wikiware/site.js): a wish or question about the site, or a part of a visit. Its sign-ins are ownAccount's. */
const box = require("./wikiware/site");
exports.wikiware = onRequest(box.options, (req, res) => {
  const admin = require("firebase-admin");
  if (!admin.apps.length) admin.initializeApp();
  return box.handler(req, res);
});

exports.ownAccount = onRequest({ timeoutSeconds: 60, ...ai.OPTIONS, memory: "256MiB" }, ai.ownAccount);
