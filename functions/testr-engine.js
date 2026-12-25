/**
 * testr engine — orchestrates the reconstruction-testing loop server-side.
 *
 * Pure logic (unit extraction, sampling, redaction, prompts, parsing,
 * aggregation) lives in the synced testr-core.js; this file only drives the
 * OpenRouter calls: for each sampled (unit, held-out doc) trial it predicts the
 * redacted excerpt with the other docs present (and, when ablation is on, again
 * with them removed), scores each prediction against the actual excerpt, and
 * aggregates to a mass-weighted headline with a bootstrap CI.
 *
 * No DOM, no browser APIs. `callModel(prompt) -> { content }` is injected (the
 * makeOpenRouterCaller from index.js), so the engine is testable with a stub.
 */

const TestrCore = require("./testr-core.js");

const DOC_LABELS = TestrCore.DOC_LABELS;

// Run `tasks` through `worker` with at most `limit` in flight; preserves order.
async function mapPool(tasks, limit, worker) {
  const out = new Array(tasks.length);
  let next = 0;
  const runners = new Array(Math.max(1, Math.min(limit, tasks.length))).fill(0).map(async () => {
    while (true) {
      const i = next++;
      if (i >= tasks.length) return;
      out[i] = await worker(tasks[i], i);
    }
  });
  await Promise.all(runners);
  return out;
}

/**
 * Run the full testr loop.
 *
 * @param {object} source - a .vennr / .questionr / .contrastr object (must carry
 *                          documents[].text).
 * @param {string} model  - OpenRouter model id (for metadata).
 * @param {string} apiKey - unused here (callModel already holds it); kept for
 *                          signature parity with the other engines.
 * @param {object} [options]
 *   options.cut          - "leaf" (default) | "root" | integer X (questionr).
 *   options.sampling     - { budget=40, perUnitCap=3 }.
 *   options.ablation     - run the no-other-docs control (default true).
 *   options.concurrency  - max in-flight trials (default 4).
 *   options.bootstrap    - CI resamples (default 1000); options.seed (default 1).
 *   options.timeoutMs    - bail before the function timeout (default 3300000).
 * @param {(prompt:string)=>Promise<{content:string}>} callModel
 * @returns {Promise<object>} .testr result object
 */
async function runTestr(source, model, apiKey, options = {}, callModel) {
  const startTime = Date.now();
  const timeoutMs = options.timeoutMs ?? 3300000; // ~55 min (CF limit 60)
  if (!source || typeof source !== "object") throw new Error("source object is required");
  if (!Array.isArray(source.documents) || !source.documents.length) {
    throw new Error("source.documents (with .text) is required");
  }
  if (typeof callModel !== "function") throw new Error("callModel is required");

  const cut = options.cut != null ? options.cut : "leaf";
  const ablation = options.ablation !== false; // default on
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 4, 16));
  const sampling = options.sampling || {};
  const budget = sampling.budget != null ? sampling.budget : 40;
  const perUnitCap = sampling.perUnitCap != null ? sampling.perUnitCap : 3;

  const { units, cut: cutInfo } = TestrCore.extractUnits(source, cut);
  const unitById = new Map(units.map((u) => [u.id, u]));
  const plan = TestrCore.planTrials(units, { budget, perUnitCap });

  let callCount = 0;
  const ask = async (prompt) => { callCount++; return ((await callModel(prompt)) || {}).content || ""; };

  const skipped = [];
  const results = await mapPool(plan, concurrency, async (t) => {
    if (Date.now() - startTime > timeoutMs) return { ...t, skipped: "timeout" };
    const unit = unitById.get(t.unitId);
    const groundTruth = unit.textByDoc[t.heldOut];

    // 1) Prediction with the other documents present.
    const withP = TestrCore.buildPredictionPrompt(source, unit, t.heldOut, { ablation: false });
    if (!withP.ok) { skipped.push({ ...t, reason: withP.reason }); return { ...t, skipped: withP.reason }; }
    const predWith = TestrCore.parsePrediction(await ask(withP.prompt));
    if (!predWith) { skipped.push({ ...t, reason: "predict-parse" }); return { ...t, skipped: "predict-parse" }; }
    const scoreWith = TestrCore.parseScore(await ask(
      TestrCore.buildScoringPrompt(predWith.prediction, groundTruth, { point: unit.label })));
    if (scoreWith == null) { skipped.push({ ...t, reason: "score-parse" }); return { ...t, skipped: "score-parse" }; }

    const trial = {
      unitId: t.unitId, label: t.label, heldOut: t.heldOut, heldOutLabel: t.heldOutLabel,
      fidelityWith: scoreWith, prediction: predWith.prediction, groundTruth,
    };

    // 2) Ablation: predict with the other docs removed → self-coherence baseline.
    if (ablation) {
      const ablP = TestrCore.buildPredictionPrompt(source, unit, t.heldOut, { ablation: true });
      if (ablP.ok) {
        const predW = TestrCore.parsePrediction(await ask(ablP.prompt));
        if (predW) {
          const scoreW = TestrCore.parseScore(await ask(
            TestrCore.buildScoringPrompt(predW.prediction, groundTruth, { point: unit.label })));
          if (scoreW != null) {
            trial.fidelityWithout = scoreW;
            trial.lift = Math.round((scoreWith - scoreW) * 100) / 100;
            trial.predictionAblation = predW.prediction;
          }
        }
      }
    }
    return trial;
  });

  const trials = results.filter((r) => r && !r.skipped);
  const agg = TestrCore.aggregate(units, trials, { bootstrap: options.bootstrap || 1000, seed: options.seed || 1 });

  return {
    version: 1,
    format: "testr",
    metadata: {
      createdAt: new Date().toISOString(),
      model,
      sourceFormat: source.format || "unknown",
      cut: cutInfo.name,
      docCount: source.documents.length,
      unitsTotal: units.length,
      unitsTested: agg.headline.unitsTested,
      trialsPlanned: plan.length,
      trialsScored: trials.length,
      trialsSkipped: plan.length - trials.length,
      ablation,
      callCount,
      sampling: { budget, perUnitCap },
      generationTimeMs: Date.now() - startTime,
    },
    headline: agg.headline,
    units: agg.units,
    skipped,
  };
}

module.exports = { runTestr, mapPool, DOC_LABELS };
