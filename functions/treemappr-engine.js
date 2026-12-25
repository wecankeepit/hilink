"use strict";
/**
 * treemappr scoring engine for POST /api/treemappr/score.
 *
 * text documents → scoper → agreement-continuum treemappr → ∫SSI + per-level /
 * per-partition breakdown. Shares all treemappr logic with the browser app via
 * the synced module ./treemappr-ssi.js (see treemappr-score-spec.md). The
 * OpenRouter caller is passed in by the handler so there is a single caller
 * implementation.
 *
 * Scopers (Phase 2): questionr (default, multi-level recursive tree → the ∫SSI
 * integral across levels is the headline), vennr and contrastr (single level →
 * the integral degenerates to that level's SSI). contrastr requires exactly 2
 * documents; questionr/vennr accept 2–10.
 */
const TreemapprSSI = require("./treemappr-ssi");
const { runQuestionr, DOC_LABELS } = require("./questionr-engine");
const { runVennrLoop } = require("./vennr-engine");
const { runContrastrLoop } = require("./contrastr-engine");
const { parseModelJson, runAtomizr } = require("./atomizr-engine");
const { runCleanr } = require("./cleanr-engine");
const cleanrPipeline = require("./cleanr-pipeline");
const cleanrV3 = require("./cleanr-v3");
const cleanrRefBlocks = require("./cleanr-refblocks");

const SCOPERS = new Set(["questionr", "contrastr", "vennr"]);

// ── Phase 3: prep chain (PDF→cleanr required; text cleanr/atomizr optional) ──

// A document item is either a plain string or { pdfUrl } / { pdfBase64 }.
function isPdfItem(item) {
  return item && typeof item === "object" &&
    ((typeof item.pdfUrl === "string" && item.pdfUrl.trim()) ||
     (typeof item.pdfBase64 === "string" && item.pdfBase64.trim()));
}

async function pdfBytes(item) {
  if (typeof item.pdfUrl === "string" && item.pdfUrl.trim()) {
    const pr = await fetch(item.pdfUrl);
    if (!pr.ok) throw new Error(`pdfUrl fetch failed: HTTP ${pr.status}`);
    return Buffer.from(await pr.arrayBuffer());
  }
  return Buffer.from(item.pdfBase64, "base64");
}

// PDF → cleaned text via the canonical pipeline (mirrors cleanrAssemble). The
// same OpenRouter caller pays for the v3 tagger + refblocks reader.
async function cleanPdf(item, index, model, opts, callModel) {
  const buf = await pdfBytes(item);
  const spine = await cleanrPipeline.extractSpine(buf, { name: `document-${index}.pdf` });
  const tagFn = async (chunk) => (await cleanrV3.tagChunk(chunk, callModel, { prompt: opts.cleanrPrompt })).items;
  const refblocksFn = async (doc) => cleanrRefBlocks.readEntries(doc, callModel, { maxChars: opts.maxChars });
  const { doc, stats } = await cleanrPipeline.assembleDoc(spine, { model, tagFn, refblocksFn });
  return cleanrPipeline.docToArtifact(doc, spine.text, stats).mainText || "";
}

// Resolve each input item to scoper-ready text, recording per-doc provenance.
// PDF items are always cleaned (only path to text); text items are cleaned only
// when opts.cleanr is true; atomizr (base layer) runs last when requested.
async function prepDocuments(documents, model, apiKey, opts, callModel) {
  const atomOpt = opts.atomizr;
  const wantAtomizr = atomOpt === true || (atomOpt && typeof atomOpt === "object");
  const atomLevel = (atomOpt && typeof atomOpt === "object" && atomOpt.level != null) ? Number(atomOpt.level) : 1;
  if (wantAtomizr && atomLevel !== 1) {
    throw new Error(`atomizr level ${atomLevel} (summarization layers) is not supported yet; use level 1`);
  }

  const out = [];
  const prep = [];
  for (let i = 0; i < documents.length; i++) {
    const item = documents[i];
    let text, cleaned = false;
    const pdf = isPdfItem(item);
    if (pdf) {
      text = await cleanPdf(item, i, model, opts, callModel);
      cleaned = true;
    } else if (typeof item === "string" && item.trim()) {
      text = item;
      if (opts.cleanr === true) {
        const file = await runCleanr(text, model, apiKey, { temperature: opts.temperature, promptTemplate: opts.cleanrPrompt });
        text = file.body || "";
        cleaned = true;
      }
    } else {
      throw new Error(`document ${i} must be a non-empty string or { pdfUrl } / { pdfBase64 }`);
    }

    let atomized = false;
    if (wantAtomizr) {
      const af = await runAtomizr(text, model, apiKey, { temperature: opts.temperature, promptTemplate: opts.atomizrPrompt });
      text = (af.atoms || []).map((a) => a.sentence).filter(Boolean).join("\n");
      atomized = true;
    }

    if (!text || !text.trim()) throw new Error(`document ${i} produced empty text after prep (pdf=${pdf}, cleaned=${cleaned}, atomized=${atomized})`);
    out.push(text);
    prep.push({ index: i, label: DOC_LABELS[i], pdf, cleaned, atomized, chars: text.length });
  }
  return { documents: out, prep };
}

// Dispatch to the chosen scoper engine. Each builds the source server-side
// (calling OpenRouter with its own model/apiKey); the returned source.format
// (questionr | vennr | contrastr) drives TreemapprSSI.buildItemsAndLevels.
async function runScoper(scoper, documents, model, apiKey, opts) {
  const common = { temperature: opts.temperature, timeoutMs: 480000 };
  if (scoper === "questionr") {
    // questionr scores its own nodes in-round (signed) so treemappr consumes,
    // never re-scores. The treemappr endpoint always scores (score: true); every
    // node is scored, so SSI is re-cuttable at any level downstream.
    return runQuestionr(documents, model, apiKey, {
      ...common, maxTiers: opts.maxTiers,
      score: true,
      ssiLevel: opts.ssiLevel != null ? opts.ssiLevel : "leaf",
      agreementPromptPair: opts.agreementPrompt && opts.agreementPrompt.pair,
      agreementPromptMulti: opts.agreementPrompt && opts.agreementPrompt.multi,
    });
  }
  if (scoper === "vennr") return runVennrLoop(documents, model, apiKey, common); // scores inline
  if (scoper === "contrastr") return runContrastrLoop(documents, model, apiKey, common); // no scores → treemappr scores
  throw new Error(`scoper "${scoper}" is not supported (expected questionr | contrastr | vennr)`);
}

// Signed valence (-1..1) from a parsed agreement object (envelope midpoint).
function valenceOf(ag) {
  if (!ag) return null;
  if (typeof ag.score === "number") return ag.score;
  if (ag.mostSimilar && ag.leastSimilar) return (ag.mostSimilar.score + ag.leastSimilar.score) / 2;
  return null;
}

function presentLevelIndices(levels, items) {
  return levels
    .map((_, i) => i)
    .filter((i) => levels[i].ids.some((id) => items[id] && items[id].totalChars > 0));
}

// Per-partition breakdown for traceability: each multi-doc partition with its
// signed agreement (envelope), valence, height-from-leaf, and rationale where
// available. agreementFor(id) → parsed signed agreement | null.
function buildBreakdown(source, items, levels, agreementFor, rationaleFor) {
  const docCount = (source.documents || []).length;
  const idHeight = {}; // partition id → height-from-leaf (level index it appears in)
  levels.forEach((lvl, i) => lvl.ids.forEach((id) => { if (idHeight[id] == null) idHeight[id] = i; }));
  const seen = new Set();
  const partitions = [];
  for (const lvl of levels) {
    for (const id of lvl.ids) {
      if (seen.has(id)) continue;
      const it = items[id];
      if (!it || it.totalChars <= 0 || it.participating.length < 2) continue;
      seen.add(id);
      const ag = agreementFor(id);
      partitions.push({
        id: String(id),
        heightFromLeaf: idHeight[id],
        question: it.label,
        labels: it.participating.map((di) => DOC_LABELS[di]),
        agreement: ag || null,         // { score } | { mostSimilar, leastSimilar }
        valence: valenceOf(ag),        // signed midpoint, -1..1 (null if unscored)
        chars: it.totalChars,
        rationale: (rationaleFor && rationaleFor(id)) || "",
      });
    }
  }
  const documents = [];
  for (let i = 0; i < docCount; i++) documents.push({ label: DOC_LABELS[i], chars: source.documents[i] ? String(source.documents[i].text || "").length : 0 });
  return { documents, partitions };
}

async function runTreemapprScore(documents, model, apiKey, options, callModel) {
  const opts = options || {};
  const scoper = opts.scoper || "questionr";
  if (!SCOPERS.has(scoper)) throw new Error(`scoper "${scoper}" is not supported (expected questionr | contrastr | vennr)`);
  if (scoper === "contrastr" && documents.length !== 2) {
    throw new Error(`scoper "contrastr" requires exactly 2 documents (got ${documents.length})`);
  }

  // 0. Prep chain: PDF→cleanr (required), text cleanr + atomizr (optional).
  const { documents: prepped, prep } = await prepDocuments(documents, model, apiKey, opts, callModel);

  // 1. Scoper: build the source (questionr tree / vennr / contrastr results)
  //    server-side. source.format drives item/level building below.
  const source = await runScoper(scoper, prepped, model, apiKey, opts);

  const docInfo = () => (source.documents || []).map((d, i) => ({ label: DOC_LABELS[i], chars: String((d && d.text) || "").length }));
  const scoperCalls = source.metadata ? (source.metadata.callCount != null ? source.metadata.callCount : source.metadata.rounds) : undefined;
  const resolvedModel = source.metadata ? (source.metadata.resolvedModel || null) : null;
  const meta = (calls) => ({
    model,                       // the requested model id (may be a floating alias)
    resolvedModel,               // the version it resolved to — use THIS for reproducible benchmarking
    scoper,
    scoperModel: resolvedModel,  // alias of resolvedModel, scoper-scoped for clarity
    // `calls` = treemappr's OWN agreement-scoring calls, 0 when the scoper
    // self-scores (vennr). `scoperCalls` is the LLM calls the SCOPER made — where
    // the real work is on the vennr path. (Total ≈ calls + scoperCalls.)
    calls,
    scoperCalls,
    docCount: prepped.length,
    scoperRounds: scoperCalls,   // back-compat alias
    prep,
  });
  const poorFit = (reason) => ({
    ssi: { value: 0, method: "signed_overlap_midpoint", level: "leaf", coverage: 0, coverageByDoc: {}, dispersion: 0, agreementMass: 0, disagreementMass: 0, perLevel: [] },
    poorFit: true,
    reason,
    scoper,
    treemappr: { documents: docInfo(), partitions: [] },
    source,
    meta: meta(0),
  });

  // questionr signals poorFit explicitly (no single shared question) → ssi 0.
  if (scoper === "questionr") {
    const poor = source.metadata && source.metadata.stopReason === "poor-fit";
    if (poor) return poorFit("No single question is shared by all documents (treated as zero agreement).");
    if (Object.keys(source.nodes || {}).length === 0) return poorFit("No questions were found.");
  }

  // 2. Items/levels from the source.
  const { items, levels } = TreemapprSSI.buildItemsAndLevels(source);

  // No multi-document partition anywhere → nothing to score (treated as zero).
  // This is the vennr/contrastr equivalent of questionr's poor-fit.
  const hasScoreable = Object.values(items).some((it) => it.totalChars > 0 && it.participating.length >= 2);
  if (!hasScoreable) return poorFit("No partition is shared by two or more documents (treated as zero agreement).");

  // 3. Signed agreement per partition. Consume scores the scoper already
  //    embedded (questionr nodes; vennr results); score on demand only for
  //    partitions that lack one (contrastr, or any gap).
  const embedded = {}; // id -> parsed signed agreement
  const rationale = {}; // id -> reasoning string (where available)
  if (scoper === "questionr") {
    for (const [id, n] of Object.entries(source.nodes || {})) if (n && n.agreement) embedded[String(id)] = n.agreement;
  } else if (scoper === "vennr") {
    for (const r of (source.results || [])) {
      if (r && r.agreement) embedded[String(r.id)] = r.agreement;
      if (r && r.rationale) rationale[String(r.id)] = r.rationale;
    }
  }
  const signedTemplates = (opts.agreementPrompt && typeof opts.agreementPrompt === "object")
    ? { pair: opts.agreementPrompt.pair, multi: opts.agreementPrompt.multi } : undefined;

  const scorableIds = new Set();
  for (const lvl of levels) for (const id of lvl.ids) {
    const it = items[id];
    if (it && it.totalChars > 0 && it.participating.length >= 2) scorableIds.add(String(id));
  }
  let calls = 0;
  for (const id of scorableIds) {
    if (embedded[id]) continue; // already scored by the scoper
    const it = items[id];
    const raw = await callModel(TreemapprSSI.buildSignedAgreementPrompt(it, signedTemplates));
    const parsed = parseModelJson(raw && raw.content != null ? raw.content : raw);
    const labels = it.participating.map((di) => DOC_LABELS[di]);
    const ag = TreemapprSSI.parseSignedAgreement(parsed, labels);
    calls++;
    if (ag) embedded[id] = ag;
    if (parsed && typeof parsed.reasoning === "string") rationale[id] = parsed.reasoning;
  }
  const agreementFor = (id) => embedded[String(id)] || null;

  // 4. Signed SSI: per height-from-leaf level + the headline at the resolved cut.
  const unitsFor = (ids) => ids.map((id) => {
    const it = items[id];
    return {
      mass: it ? it.totalChars : 0,
      sharedMass: it ? TreemapprSSI.sharedMassOf(it.sizes, it.participating) : 0,
      sizes: it ? it.sizes : [],
      participating: it ? it.participating : [],
      agreement: agreementFor(id),
    };
  });
  const perLevel = presentLevelIndices(levels, items).map((i) => {
    const agg = TreemapprSSI.signedSSI(unitsFor(levels[i].ids));
    return {
      levelIndex: i, heightFromLeaf: levels[i].heightFromLeaf, title: levels[i].title,
      value: agg ? agg.ssi : null, coverage: agg ? agg.coverage : null, dispersion: agg ? agg.dispersion : null,
    };
  });
  const cut = TreemapprSSI.resolveCut(levels, source, opts.ssiLevel != null ? opts.ssiLevel : "leaf");
  const cutUnits = unitsFor(cut.ids);
  const head = TreemapprSSI.signedSSI(cutUnits);
  // Directional per-document coverage over the cut, keyed by doc label (A=doc 0…).
  // coverageByDoc[X] = fraction of doc X's material that is shared — asymmetric:
  // in a superset S⊇R, R≈1 and S<1. (Symmetric `coverage` above can't show this.)
  const perDoc = TreemapprSSI.perDocCoverage(cutUnits);
  const coverageByDoc = {};
  for (const di of Object.keys(perDoc)) coverageByDoc[DOC_LABELS[di]] = perDoc[di];

  return {
    ssi: {
      value: head ? head.ssi : 0,            // headline: signed SSI (-1..1) at the cut
      method: "signed_overlap_midpoint",
      level: cut.name,                        // "leaf" (default) | "root" | "N above leaf"
      coverage: head ? head.coverage : 0,     // symmetric: shared core / total mass
      coverageByDoc,                          // directional: per-doc shared fraction (A=first doc…)
      dispersion: head ? head.dispersion : 0, // mean most/least spread (intra-unit disagreement)
      agreementMass: head ? head.agreementMass : 0,
      disagreementMass: head ? head.disagreementMass : 0,
      perLevel,                               // signed SSI per height-from-leaf level
    },
    poorFit: false,
    scoper,
    treemappr: buildBreakdown(source, items, levels, agreementFor, (id) => rationale[String(id)]),
    source,
    meta: meta(calls),
  };
}

module.exports = { runTreemapprScore };
