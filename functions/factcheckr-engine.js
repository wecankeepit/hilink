/**
 * factcheckr engine — drives the factcheckr pipeline server-side.
 *
 * All logic (span/detect/verify orchestration, chain DAG, pruning, disproof
 * validation, prompts, assembly) lives in the synced factcheckr-core.js; this
 * file only supplies the OpenRouter caller and doc-level parallelism.
 *
 * Routing is HARNESS-enforced (plan §7): the core passes `meta.online` per
 * call and this caller appends `:online` ONLY then — logical / internal /
 * pairing verification can never touch the web. Reasoning effort: high for
 * verify (precision is decided there), low for span/detect/pairing rounds.
 */

const FactcheckrCore = require("./factcheckr-core.js");
const PrepPending = require("./prep-pending.js");
const Sandbox = require("./factcheckr-sandbox.js");
const { runVennrLoop } = require("./vennr-engine.js");

const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
const MAX_RETRIES = 3;
const DEFAULT_MODEL = "deepseek/deepseek-v4-flash"; // default, not enforced (decision round 3 #10)

function makeCallModel({ model, apiKey, options }) {
  return async (prompt, meta) => {
    const online = !!(meta && meta.online);
    const modelId = online ? (model.includes(":") ? model : model + ":online") : model;
    const stage = (meta && meta.stage) || "";
    // Detect/pairing are the recall gates and verify decides precision — all
    // three need real reasoning (live smoke test: detect at "low" missed a
    // planted arithmetic error that "high" caught). Span is structural and
    // does fine at low.
    const reasoning = options && options.reasoning !== undefined
      ? options.reasoning
      : { effort: stage === "span" ? "low" : "high" };
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      const res = await fetch(OPENROUTER_API_URL, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": "https://your-project-id.web.app",
          "X-Title": "hilink-factcheckr",
        },
        body: JSON.stringify({
          model: modelId,
          messages: [{ role: "user", content: prompt }],
          temperature: (options && options.temperature) ?? 0,
          max_tokens: (options && options.maxTokens) ?? 32000,
          reasoning,
          response_format: { type: "json_object" },
        }),
      });
      if (res.status === 429 || res.status >= 500) {
        if (attempt === MAX_RETRIES) throw new Error(`API error ${res.status} after ${MAX_RETRIES} retries`);
        await new Promise((r) => setTimeout(r, Math.min(3000 * 2 ** (attempt - 1), 15000)));
        continue;
      }
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error?.message || `HTTP ${res.status}`);
      }
      const data = await res.json();
      if (!data.choices || !data.choices.length) throw new Error("No response from model");
      return (data.choices[0].message?.content || "").trim();
    }
  };
}

// Tools-capable variant for the Phase-5 loop: takes a full messages array and
// (via meta.tools) advertises run_python. No response_format when tools are
// present — some providers reject the combination; the final answer is parsed
// leniently by the core. Returns { content, toolCalls, assistantMessage }.
function makeCallModelTools({ model, apiKey, options }) {
  return async (messages, meta) => {
    const stage = (meta && meta.stage) || "";
    const reasoning = options && options.reasoning !== undefined
      ? options.reasoning
      : { effort: stage === "span" ? "low" : "high" };
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      const res = await fetch(OPENROUTER_API_URL, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": "https://your-project-id.web.app",
          "X-Title": "hilink-factcheckr",
        },
        body: JSON.stringify({
          model,
          messages,
          temperature: (options && options.temperature) ?? 0,
          max_tokens: (options && options.maxTokens) ?? 32000,
          reasoning,
          ...(meta && meta.tools ? { tools: meta.tools, tool_choice: "auto" } : { response_format: { type: "json_object" } }),
        }),
      });
      if (res.status === 429 || res.status >= 500) {
        if (attempt === MAX_RETRIES) throw new Error(`API error ${res.status} after ${MAX_RETRIES} retries`);
        await new Promise((r) => setTimeout(r, Math.min(3000 * 2 ** (attempt - 1), 15000)));
        continue;
      }
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error?.message || `HTTP ${res.status}`);
      }
      const data = await res.json();
      const msg = (data.choices && data.choices[0] && data.choices[0].message) || {};
      return {
        content: (msg.content || "").trim(),
        toolCalls: (msg.tool_calls || []).map((tc) => ({
          id: tc.id,
          name: tc.function && tc.function.name,
          arguments: tc.function && tc.function.arguments,
        })),
        assistantMessage: msg,
      };
    }
  };
}

// Run `items` through `worker` with at most `limit` in flight; preserves order.
async function mapPool(items, limit, worker) {
  const out = new Array(items.length);
  let next = 0;
  const runners = new Array(Math.max(1, Math.min(limit, items.length))).fill(0).map(async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await worker(items[i], i);
    }
  });
  await Promise.all(runners);
  return out;
}

/**
 * Full API run: 1–10 documents, optional prompt (two-phase §5-bis), docs in
 * parallel. `callModel` injectable for tests; defaults to the OpenRouter caller.
 */
async function runFactcheckrApi(documents, model, apiKey, options = {}, callModel, callModelTools) {
  const started = Date.now();
  if (!Array.isArray(documents) || documents.length < 1 || documents.length > 10) {
    throw new Error("documents must be an array of 1-10 strings");
  }
  const mdl = (typeof model === "string" && model.trim()) ? model.trim() : DEFAULT_MODEL;
  // Per-stage wall-time accounting (metadata.stageTimings) so latency
  // questions are decidable from the output: ms and call counts per stage.
  const timings = {};
  const timed = (fn) => async (arg, meta) => {
    const t0 = Date.now();
    try { return await fn(arg, meta); }
    finally {
      const s = ((meta && meta.stage) || "other") + "Ms";
      timings[s] = (timings[s] || 0) + (Date.now() - t0);
    }
  };
  const call = timed(callModel || makeCallModel({ model: mdl, apiKey, options }));
  // Phase-5 code execution: sandbox spawns lazily on first run_python and is
  // torn down at the end of the request. codeExec defaults ON server-side.
  const codeExec = options.codeExec !== false;
  let sandbox = null;
  const env = {
    PrepPending,
    callModelTools: codeExec
      ? timed(callModelTools || makeCallModelTools({ model: mdl, apiKey, options }))
      : undefined,
    runCode: codeExec
      ? (code) => {
          if (!sandbox) sandbox = Sandbox.createSandbox({ timeoutMs: options.sandboxTimeoutMs });
          return sandbox.run(code);
        }
      : undefined,
  };
  const counters = { span: 0, detect: 0, verify: 0, online: 0, escalationHops: 0, toolRuns: 0, recompute: 0 };
  const opts = {
    ...options,
    model: mdl,
    prompt: options.prompt && options.prompt.text ? options.prompt : null,
  };

  const concurrency = options.concurrency ?? 4;
  const labels = documents.map((_, i) => FactcheckrCore.DOC_LABELS[i]);
  let results, promptSteps = null, vennr = null, crossDoc = [];
  try {
    // Phase 7 — vennrFirst: the vennr decomposition runs IN PARALLEL with the
    // per-doc checking (independent workloads, same key). Note vennr's own
    // caller appends :online to a bare model id (its established behavior
    // everywhere) — expect web-plugin fees on the vennr rounds.
    const vennrPromise = (options.vennrFirst && documents.length >= 2)
      ? runVennrLoop(documents, mdl, apiKey, {
          temperature: options.temperature ?? 0,
          maxRounds: options.vennrMaxRounds ?? 100,
          timeoutMs: options.vennrTimeoutMs ?? 480000,
        }).catch((e) => ({ _error: e.message }))
      : Promise.resolve(null);

    results = await mapPool(documents.map((text, i) => ({ text, label: labels[i] })), concurrency,
      (d) => FactcheckrCore.runDoc(d.label, d.text, call, env, opts, counters));
    if (opts.prompt && options.checkPrompt !== false) {
      const sub = { ...opts };
      delete sub.prompt; // the prompt is checked in its own single frame
      const res = await FactcheckrCore.runDoc(FactcheckrCore.PROMPT_LABEL, opts.prompt.text, call, env, sub, counters);
      promptSteps = res.steps;
    }

    vennr = await vennrPromise;
    // Seeds only from a COMPLETE vennr partition (an interrupted run scores a
    // partial decomposition — plan/vennr-api: gate on metadata.complete).
    if (vennr && !vennr._error && vennr.metadata && vennr.metadata.complete) {
      const seeds = FactcheckrCore.seedCrossDocFromVennr(vennr, options.crossDocThreshold);
      if (seeds.length) crossDoc = await FactcheckrCore.runCrossDoc(seeds, call, opts, counters);
    }
  } finally {
    if (sandbox) sandbox.destroy();
  }
  const stepsByDoc = {};
  results.forEach((r, i) => { stepsByDoc[labels[i]] = r.steps; });
  if (promptSteps) {
    for (const label of labels) FactcheckrCore.annotatePromptInheritance(stepsByDoc[label], promptSteps);
  }

  const result = FactcheckrCore.assembleFactcheckr({
    documents: documents.map((text, i) => ({ label: labels[i], text })),
    stepsByDoc,
    promptSteps,
    vennr: vennr && !vennr._error ? vennr : null,
    crossDoc,
    model: mdl,
    vennrFirst: !!(options.vennrFirst && documents.length >= 2),
    promptInput: opts.prompt || null,
    promptProvided: !!opts.prompt,
    callCount: counters,
    generationTimeMs: Date.now() - started,
    stopReason: "complete",
    complete: true,
    metadata: { stageTimings: timings },
  });
  return options.output === "errors" ? FactcheckrCore.compactErrors(result) : result;
}

module.exports = { runFactcheckrApi, makeCallModel, makeCallModelTools, mapPool, DEFAULT_MODEL };
