/* AUTO-SYNCED from public/testr-core.js by sync-modules.js — DO NOT EDIT here; edit the public/ copy and re-run `node sync-modules.js`. */
"use strict";
/**
 * TestrCore — pure logic for testr, the reconstruction-testing scorer.
 *
 * testr consumes the excerpt groupings a .vennr / .questionr / .contrastr source
 * already produced (via the same TreemapprSSI.buildItemsAndLevels the treemappr
 * scorer uses), then runs a sampling + redaction-testing strategy:
 *
 *   For a (unit, held-out doc) trial, redact ONLY that doc's one excerpt for the
 *   point (its full text is still shown, hole = "..."), show the other docs'
 *   passages, and ask a model to reconstruct the hole. Score the prediction
 *   against the actual excerpt on a 0..1 position-closeness scale. Optionally run
 *   an ABLATION (other docs removed) so lift = with − without isolates the
 *   cross-document information from the held-out doc's own self-coherence.
 *
 * This module is the no-model core: unit extraction, the deterministic
 * mass-apportioned sampler, redaction + leakage guard, the prediction/scoring
 * prompt builders + parsers, and aggregation with a bootstrap CI. The OpenRouter
 * loop lives in functions/testr-engine.js.
 *
 * Canonical home: public/testr-core.js. Synced into functions/ by
 * sync-modules.js (guarded by test_module_sync.js). Browser (window.TestrCore)
 * + node (module.exports). Pure functions; no DOM, no fetch, no app state.
 */
const TestrCore = (() => {
  const T = (typeof TreemapprSSI !== "undefined") ? TreemapprSSI
    : (typeof require === "function" ? require("./treemappr-ssi.js") : null);
  const R = (typeof PrepRedact !== "undefined") ? PrepRedact
    : (typeof require === "function" ? require("./prep-redact.js") : null);
  const DOC_LABELS = (T && T.DOC_LABELS) || "ABCDEFGHIJ";

  // ── small helpers ──────────────────────────────────────────────────────
  const round2 = (x) => Math.round(x * 100) / 100;
  const avg = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
  function mulberry32(seed) {
    let s = seed >>> 0;
    return () => {
      s |= 0; s = (s + 0x6D2B79F5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function parseJsonLoose(text) {
    if (!text) return null;
    let s = String(text).trim().replace(/^```json?\s*/i, "").replace(/\s*```$/, "").trim();
    try { return JSON.parse(s); } catch (_) {}
    const i = s.indexOf("{"), j = s.lastIndexOf("}");
    if (i >= 0 && j > i) { try { return JSON.parse(s.slice(i, j + 1)); } catch (_) {} }
    return null;
  }

  // Full original text of document index `di` from a scoper source.
  function docText(source, di) {
    const lab = DOC_LABELS[di];
    const arr = (source && source.documents) || [];
    const byLabel = arr.find((d) => d && d.label === lab);
    if (byLabel && typeof byLabel.text === "string") return byLabel.text;
    return (arr[di] && typeof arr[di].text === "string") ? arr[di].text : "";
  }

  // The document body the excerpts actually tile — the correct redaction target.
  // questionr/contrastr excerpts come from prep-segment, which segments the
  // preprocessed SURFACE (an atomizr rewrite), not the raw documents[].text; so
  // for sources carrying `segments` we use that surface (segments joined),
  // guaranteeing the excerpt is a verbatim substring. vennr selections are
  // verbatim in the original text, so it falls through to docText.
  function docBody(source, di) {
    if (source && source.segments && source.segments[di]) {
      const pp = source.preprocess && source.preprocess.docs && source.preprocess.docs[di];
      if (pp && typeof pp.surface === "string" && pp.surface.trim()) return pp.surface;
      return source.segments[di].map(String).join(" ");
    }
    return docText(source, di);
  }

  // ── Unit extraction ────────────────────────────────────────────────────
  // A testr unit = one multi-document shared point at the chosen cut. Built from
  // the TreemapprSSI item (segs/sizes/participating/totalChars), filtered to
  // points with >= 2 participating docs (single-doc points are unpredictable
  // from "others"). cut: "leaf" (default) | "root" | integer X (questionr only).
  function extractUnits(source, cut) {
    if (!T) throw new Error("TestrCore requires TreemapprSSI");
    const { items, levels } = T.buildItemsAndLevels(source);
    const resolved = T.resolveCut(levels, source, cut == null ? "leaf" : cut);
    const units = [];
    for (const id of resolved.ids) {
      const it = items[id];
      if (!it || !it.participating || it.participating.length < 2) continue;
      const runsByDoc = {}, textByDoc = {}, sizeByDoc = {};
      for (const di of it.participating) {
        const runs = (it.segs[di] || []).map(String).filter((s) => s.trim());
        if (!runs.length) continue;
        runsByDoc[di] = runs;
        textByDoc[di] = runs.join("\n");
        sizeByDoc[di] = it.sizes[di] || 0;
      }
      const participating = it.participating.filter((di) => runsByDoc[di]);
      if (participating.length < 2) continue;
      units.push({
        id: String(id), label: it.label || "(no label)",
        participating, runsByDoc, textByDoc, sizeByDoc,
        totalChars: it.totalChars || 0,
      });
    }
    return { units, cut: { name: resolved.name, index: resolved.index } };
  }

  // ── Sampler ────────────────────────────────────────────────────────────
  // Deterministic, mass-weighted apportionment of `budget` trials across units,
  // capped per unit. Returns a per-unit trial count (same order as `units`).
  // If budget >= total capacity (or null), runs the full leave-one-out census.
  function apportion(units, budget, perUnitCap) {
    const capOf = (u) => Math.min(perUnitCap == null ? Infinity : perUnitCap, u.participating.length);
    if (!units.length) return [];
    const totalCap = units.reduce((s, u) => s + capOf(u), 0);
    if (budget == null || budget >= totalCap) return units.map(capOf);
    const totalMass = units.reduce((s, u) => s + (u.totalChars || 0), 0) || units.length;
    const exact = units.map((u) => (budget * (u.totalChars || 0)) / totalMass);
    const alloc = units.map((u, i) => Math.min(capOf(u), Math.floor(exact[i])));
    let used = alloc.reduce((a, b) => a + b, 0);
    // Largest-remainder distribution of the leftover, respecting caps; ties by
    // mass then index so the result is fully deterministic.
    const order = units.map((u, i) => ({ i, rem: exact[i] - Math.floor(exact[i]), mass: u.totalChars || 0 }))
      .sort((a, b) => (b.rem - a.rem) || (b.mass - a.mass) || (a.i - b.i));
    while (used < budget) {
      let progressed = false;
      for (const o of order) {
        if (used >= budget) break;
        if (alloc[o.i] < capOf(units[o.i])) { alloc[o.i]++; used++; progressed = true; }
      }
      if (!progressed) break;
    }
    return alloc;
  }

  // Plan the concrete (unit, held-out doc) trials. Held-out docs are chosen by
  // descending excerpt size (predict the doc carrying the most mass first), ties
  // by index — deterministic, no RNG. opts: { budget, perUnitCap }.
  function planTrials(units, opts) {
    opts = opts || {};
    const budget = opts.budget == null ? null : Math.max(0, Math.floor(opts.budget));
    const perUnitCap = opts.perUnitCap == null ? null : Math.max(1, Math.floor(opts.perUnitCap));
    const counts = apportion(units, budget, perUnitCap);
    const trials = [];
    units.forEach((u, i) => {
      const n = counts[i] || 0;
      if (n <= 0) return;
      const ranked = u.participating.slice().sort((a, b) => (u.sizeByDoc[b] - u.sizeByDoc[a]) || (a - b));
      for (let j = 0; j < n && j < ranked.length; j++) {
        trials.push({ unitId: u.id, label: u.label, heldOut: ranked[j], heldOutLabel: DOC_LABELS[ranked[j]] });
      }
    });
    return trials;
  }

  // ── Redaction + leakage guard ──────────────────────────────────────────
  // Hole out the held-out doc's one excerpt from its full text. ok=false (with a
  // reason) when the span can't be found or survives — the caller drops the trial.
  function buildRedactedDoc(source, unit, heldOutDi) {
    if (!R) throw new Error("TestrCore requires PrepRedact");
    const full = docBody(source, heldOutDi);
    if (!full) return { redacted: "", ok: false, reason: "no-doc-text" };
    const runs = unit.runsByDoc[heldOutDi] || [];
    const redacted = R.applyRedaction(full, runs);
    if (redacted === full) return { redacted, ok: false, reason: "span-not-found" };
    if (runs.some((r) => R.containsNormalized(redacted, r))) return { redacted, ok: false, reason: "span-survived" };
    return { redacted, ok: true, reason: "" };
  }

  // ── Prediction prompt ──────────────────────────────────────────────────
  // opts: { ablation } (omit the other docs to get the self-coherence baseline).
  // Returns { prompt, ok, reason }. ok=false → skip the trial (bad redaction or
  // the answer leaked into the assembled prompt).
  function buildPredictionPrompt(source, unit, heldOutDi, opts) {
    opts = opts || {};
    const ablation = !!opts.ablation;
    const hLab = DOC_LABELS[heldOutDi];
    const red = buildRedactedDoc(source, unit, heldOutDi);
    if (!red.ok) return { prompt: null, ok: false, reason: red.reason };

    const others = unit.participating.filter((di) => di !== heldOutDi);
    const othersBlock = ablation ? "" : others
      .map((di) => `## Document ${DOC_LABELS[di]} — its passage on this point:\n${unit.textByDoc[di]}`)
      .join("\n\n");

    const usingClause = ablation
      ? `using Document ${hLab}'s own surrounding text`
      : `using both Document ${hLab}'s surrounding text and how the other documents treat this point`;

    const prompt = `You are reconstructing a redacted passage from a document.

Document ${hLab} below has exactly ONE passage removed (shown as "...") — the text it contributed on this single point:

"${unit.label}"
${ablation ? "" : "\nYou are also shown how the OTHER documents treat this same point.\n"}
## Document ${hLab} (one passage redacted as "..."):
${red.redacted}
${ablation ? "" : "\n" + othersBlock + "\n"}
## Your task
Predict the verbatim passage that was removed from Document ${hLab} at the "..." — i.e. what Document ${hLab} said on this point, ${usingClause}. Write it as Document ${hLab} itself would have phrased it; produce the passage text directly, not a description of it.

Respond with exactly ONE JSON object and no other text:
{"reasoning":"brief: the point, and what ${hLab}'s stance appears to be","prediction":"the predicted passage text"}`;

    // Leakage guard: no held-out run may appear verbatim anywhere in the prompt.
    const runs = unit.runsByDoc[heldOutDi] || [];
    if (runs.some((r) => R.containsNormalized(prompt, r))) return { prompt: null, ok: false, reason: "leak-in-prompt" };
    return { prompt, ok: true, reason: "", ablation };
  }

  function parsePrediction(text) {
    const obj = parseJsonLoose(text);
    const o = Array.isArray(obj) ? obj[0] : obj;
    if (!o || typeof o !== "object") return null;
    const pred = typeof o.prediction === "string" ? o.prediction
      : (typeof o.passage === "string" ? o.passage : (typeof o.text === "string" ? o.text : null));
    if (pred == null || !String(pred).trim()) return null;
    return { prediction: String(pred), reasoning: typeof o.reasoning === "string" ? o.reasoning : "" };
  }

  // ── Scoring (prediction vs. ground truth) ──────────────────────────────
  // A purpose-built 0..1 position-closeness judge, modeled on the unsigned
  // agreement scale in treemappr-ssi (recover the POSITION, not the wording).
  // opts: { point } — the shared point label, for context.
  function buildScoringPrompt(prediction, groundTruth, opts) {
    opts = opts || {};
    const point = opts.point ? `\n\nThe point both passages address: "${opts.point}"` : "";
    return `Two passages each state a position on the SAME point.${point}

## Passage 1 (a reconstruction)
${prediction}

## Passage 2 (the actual text)
${groundTruth}

Rate how closely Passage 1 recovers the POSITION of Passage 2 — its stance and claims, not the exact wording — on a 0.00 to 1.00 scale:
- 1.00 = same position (same claims, possibly different words)
- 0.50 = partially overlapping position
- 0.00 = unrelated or opposite position

Respond with exactly ONE JSON object and no other text:
{"reasoning":"one line","similarity":0.00}`;
  }

  // Parse a scoring response → fidelity in [0,1], or null. Accepts a raw string
  // or a pre-parsed object; tolerant of similarity/score/fidelity keys.
  function parseScore(textOrObj) {
    const obj = (typeof textOrObj === "string") ? parseJsonLoose(textOrObj) : textOrObj;
    const o = Array.isArray(obj) ? obj[0] : obj;
    if (!o || typeof o !== "object") return null;
    let v = o.similarity != null ? o.similarity : (o.score != null ? o.score : o.fidelity);
    v = Number(v);
    if (!Number.isFinite(v)) return null;
    return round2(Math.max(0, Math.min(1, v)));
  }

  // ── Aggregation ────────────────────────────────────────────────────────
  // trials: [{ unitId, heldOut, heldOutLabel, fidelityWith, fidelityWithout?,
  //            lift?, prediction?, groundTruth? }]. Per-unit mean fidelity/lift,
  // then a mass-weighted corpus headline with a bootstrap CI over units.
  // opts: { bootstrap=1000, seed=1 }.
  function aggregate(units, trials, opts) {
    opts = opts || {};
    const byUnit = new Map();
    for (const u of units) byUnit.set(u.id, { id: u.id, label: u.label, mass: u.totalChars || 0, trials: [] });
    for (const t of (trials || [])) { const b = byUnit.get(t.unitId); if (b) b.trials.push(t); }

    const unitOut = [];
    for (const b of byUnit.values()) {
      const fid = b.trials.map((t) => t.fidelityWith).filter((v) => Number.isFinite(v));
      if (!fid.length) continue;
      const lifts = b.trials.map((t) => Number.isFinite(t.lift) ? t.lift
        : (Number.isFinite(t.fidelityWith) && Number.isFinite(t.fidelityWithout) ? t.fidelityWith - t.fidelityWithout : null))
        .filter((v) => Number.isFinite(v));
      unitOut.push({
        id: b.id, label: b.label, mass: b.mass, trialCount: b.trials.length,
        fidelity: round2(avg(fid)),
        lift: lifts.length ? round2(avg(lifts)) : null,
        trials: b.trials,
      });
    }

    const wsum = unitOut.reduce((s, u) => s + u.mass, 0);
    const headFid = unitOut.length
      ? (wsum > 0 ? unitOut.reduce((s, u) => s + u.mass * u.fidelity, 0) / wsum : avg(unitOut.map((u) => u.fidelity)))
      : null;
    const liftUnits = unitOut.filter((u) => u.lift != null);
    const lwsum = liftUnits.reduce((s, u) => s + u.mass, 0);
    const headLift = liftUnits.length
      ? (lwsum > 0 ? liftUnits.reduce((s, u) => s + u.mass * u.lift, 0) / lwsum : avg(liftUnits.map((u) => u.lift)))
      : null;
    const ci = bootstrapCI(unitOut.map((u) => ({ v: u.fidelity, w: u.mass })), opts.bootstrap || 1000, opts.seed || 1);

    return {
      headline: {
        fidelity: headFid == null ? null : round2(headFid),
        lift: headLift == null ? null : round2(headLift),
        ci95: ci,
        metric: headLift == null ? "reconstruction_fidelity" : "reconstruction_lift",
        unitsTested: unitOut.length,
        trials: (trials || []).length,
      },
      units: unitOut,
    };
  }

  // Percentile bootstrap CI of the mass-weighted mean, resampling units with
  // replacement. Seeded → deterministic. points: [{ v, w }].
  function bootstrapCI(points, iters, seed) {
    const n = points.length;
    if (n === 0) return [null, null];
    if (n === 1) return [round2(points[0].v), round2(points[0].v)];
    const rng = mulberry32(seed >>> 0);
    const means = [];
    for (let it = 0; it < iters; it++) {
      let num = 0, den = 0;
      for (let k = 0; k < n; k++) {
        const p = points[Math.floor(rng() * n)];
        num += (p.w || 0) * p.v; den += (p.w || 0);
      }
      means.push(den > 0 ? num / den : avg(points.map((p) => p.v)));
    }
    means.sort((a, b) => a - b);
    const lo = means[Math.floor(0.025 * iters)];
    const hi = means[Math.min(iters - 1, Math.floor(0.975 * iters))];
    return [round2(lo), round2(hi)];
  }

  return {
    DOC_LABELS, docText, docBody,
    extractUnits, apportion, planTrials,
    buildRedactedDoc, buildPredictionPrompt, parsePrediction,
    buildScoringPrompt, parseScore,
    aggregate, bootstrapCI,
    _parseJsonLoose: parseJsonLoose,
  };
})();

if (typeof module !== "undefined" && module.exports) module.exports = TestrCore;
if (typeof window !== "undefined") window.TestrCore = TestrCore;
