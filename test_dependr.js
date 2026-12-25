"use strict";
// Unit tests for dependr-core (dependr-plan.md Phases 0–1): chunk table +
// ground-span resolution through sources chains, per-link mechanical
// validation, batched elicitation driver (retry, flagged failures), cycle
// resolution (demote-longest-forward + safe promotion), forest derivation
// with transitive-descendant counts, .dependr assembly/round-trip.
// No model calls — callModel is stubbed throughout.
const D = require("./public/dependr-core.js");

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ok  ${name}`); return; }
  failures++;
  console.error(`FAIL  ${name}${detail !== undefined ? `\n      ${JSON.stringify(detail)}` : ""}`);
}

// Fixture substrate: 6 level-1 atoms, a level-2 summary layer, a level-3
// layer — sources maps as atomizr emits them (indices into the level below).
const SUBSTRATE = {
  atoms: [
    { sentence: "Total revenue was $400.", spans: ["Total revenue was $400."] },
    { sentence: "Costs were $300.", spans: ["Costs were $300."] },
    { sentence: "Profit was $100.", spans: ["Profit was $100."] },
    { sentence: "Profit margin was 25%.", spans: ["Profit margin was 25%."] },
    { sentence: "The company is based in Ohio.", spans: ["The company is based in Ohio."] },
    { sentence: "Ohio has no margin tax.", spans: ["Ohio has no margin tax."] },
  ],
  levels: [
    [ // level 2
      { sentence: "Revenue $400 against costs $300 left $100 profit.", sources: [0, 1, 2] },
      { sentence: "Margin was 25%.", sources: [3] },
      { sentence: "The Ohio-based company faces no margin tax.", sources: [4, 5] },
    ],
    [ // level 3
      { sentence: "A profitable, untaxed Ohio company.", sources: [0, 1, 2] },
    ],
  ],
};

// ── parseJsonLenient salvage ──
{
  const wrapped = D.parseJsonLenient('Here is my mapping:\n{"deps":[{"chunk":"C1","primary":null,"secondary":[]}]}\nDone.');
  check("parse salvage: prose-wrapped object extracted", wrapped && Array.isArray(wrapped.deps), wrapped);
  const truncated = D.parseJsonLenient('{"deps":[{"chunk":"C1","primary":{"on":"C0","why":"rests on the total"}}]');
  check("parse salvage: truncated object auto-closed", truncated && truncated.deps && truncated.deps[0].primary.on === "C0", truncated);
  const fenced = D.parseJsonLenient('```json\n{"deps":[]}\n```');
  check("parse salvage: code fences stripped", fenced && Array.isArray(fenced.deps));
  check("parse salvage: pure prose still null", D.parseJsonLenient("no json here") === null);
}

// ── chunksAtLevel + ground spans ──
{
  const l1 = D.chunksAtLevel(SUBSTRATE, 1);
  check("chunks L1: one per atom, ids in order", l1.length === 6 && l1[0].id === "C0" && l1[5].id === "C5");
  check("chunks L1: ground spans are the atom spans", l1[2].groundSpans.join("") === "Profit was $100.");

  const l2 = D.chunksAtLevel(SUBSTRATE, 2);
  check("chunks L2: entry count", l2.length === 3);
  check("chunks L2: ground spans union members' level-1 spans",
    l2[0].groundSpans.length === 3 && l2[0].groundSpans[2] === "Profit was $100.", l2[0].groundSpans);

  const l3 = D.chunksAtLevel(SUBSTRATE, 3);
  check("chunks L3: sources chain through level 2 to level 1",
    l3[0].groundSpans.length === 6 && l3[0].groundSpans[5] === "Ohio has no margin tax.", l3[0].groundSpans);

  const badSources = { atoms: SUBSTRATE.atoms, levels: [[{ sentence: "x", sources: [0, 99, -1, 1.5] }]] };
  check("chunks: out-of-range/non-integer sources dropped",
    D.chunksAtLevel(badSources, 2)[0].groundSpans.length === 1);
}

// ── buildLinkPrompt ──
{
  const chunks = D.chunksAtLevel(SUBSTRATE, 1);
  const p = D.buildLinkPrompt(chunks, ["C0", "C1"]);
  check("prompt: chunk list embedded", p.indexOf("C5: Ohio has no margin tax.") !== -1);
  check("prompt: batch labels embedded", p.indexOf("Assign now: C0, C1") !== -1);
  check("prompt: no unfilled placeholders", p.indexOf("{{") === -1);
}

// ── normalizeDeps (per-link drops — precision bias §5B/§6) ──
{
  const valid = ["C0", "C1", "C2", "C3", "C4", "C5"];
  const obj = {
    deps: [
      { chunk: "C3", primary: { on: "C2", why: "the margin is computed from the profit C2 states" },
        secondary: [
          { on: "C0", why: "the denominator is C0's revenue" },
          { on: "C3", why: "self" },                       // self-ref → drop
          { on: "C9", why: "unknown" },                    // unknown target → drop
          { on: "C0", why: "duplicate of kept target" },   // dup → drop
          { on: "C1", why: "third valid — over cap" },     // capped at 2… but only 1 kept so far
          { on: "C4", why: "fourth valid" },               // over cap → drop
        ] },
      { chunk: "C2", primary: { on: "C1", why: "" } },      // empty why → link dropped, chunk answered
      { chunk: "C7", primary: { on: "C0", why: "not in this batch" } }, // unassigned → ignored
      { chunk: "C4", primary: null, secondary: [] },        // explicit root
      { chunk: "C3", primary: { on: "C5", why: "duplicate item for C3" } }, // dup chunk → ignored
      null, "junk",
    ],
  };
  const { links, answered } = D.normalizeDeps(obj, ["C2", "C3", "C4"], valid);
  check("normalize: answered tracks assigned chunks only",
    answered.has("C3") && answered.has("C2") && answered.has("C4") && !answered.has("C7"), [...answered]);
  const c3 = links.filter((l) => l.from === "C3");
  check("normalize: primary kept", c3.some((l) => l.rank === "primary" && l.to === "C2"));
  check("normalize: secondaries validated, capped at 2, order preserved",
    c3.filter((l) => l.rank === "secondary").map((l) => l.to).join(",") === "C0,C1", c3);
  check("normalize: empty-why primary dropped (chunk becomes root, not repaired)",
    links.filter((l) => l.from === "C2").length === 0);
  check("normalize: no links for unassigned or null-primary chunks",
    links.every((l) => l.from === "C3"), links);
}

// ── resolveForest: plain backward chain ──
{
  const chunks = D.chunksAtLevel(SUBSTRATE, 1);
  const links = [
    { from: "C2", to: "C0", rank: "primary", order: 0, why: "w", demoted: null, promoted: false },
    { from: "C3", to: "C2", rank: "primary", order: 0, why: "w", demoted: null, promoted: false },
    { from: "C5", to: "C4", rank: "primary", order: 0, why: "w", demoted: null, promoted: false },
  ];
  const f = D.resolveForest(chunks, links);
  check("forest: roots in document order", f.roots.join(",") === "C0,C1,C4", f.roots);
  check("forest: transitive-descendant counts", f.subtreeCount.C0 === 2 && f.subtreeCount.C2 === 1 && f.subtreeCount.C4 === 1, f.subtreeCount);
  check("forest: no cycle breaks on acyclic input", f.cycleBreaks.length === 0);
  const depth = D.depthsOf(f);
  check("forest: depths", depth.C0 === 0 && depth.C2 === 1 && depth.C3 === 2, depth);
}

// ── resolveForest: forward edge, no cycle ──
{
  const chunks = D.chunksAtLevel(SUBSTRATE, 1);
  const links = [
    { from: "C0", to: "C5", rank: "primary", order: 0, why: "forward lemma", demoted: null, promoted: false },
  ];
  const f = D.resolveForest(chunks, links);
  check("forward edge without cycle survives untouched",
    f.parentOf.C0 === "C5" && f.cycleBreaks.length === 0 && f.roots.indexOf("C5") !== -1, f);
}

// ── resolveForest: mutual A↔B — forward edge demoted, earlier chunk wins ──
{
  const chunks = D.chunksAtLevel(SUBSTRATE, 1);
  const links = [
    { from: "C1", to: "C4", rank: "primary", order: 0, why: "forward", demoted: null, promoted: false },
    { from: "C4", to: "C1", rank: "primary", order: 0, why: "backward", demoted: null, promoted: false },
  ];
  const f = D.resolveForest(chunks, links);
  check("mutual: forward primary demoted, earlier chunk becomes parent",
    f.parentOf.C4 === "C1" && f.parentOf.C1 === undefined, f.parentOf);
  check("mutual: cycle break recorded with rule + resolution",
    f.cycleBreaks.length === 1 && f.cycleBreaks[0].rule === "longest-forward" &&
    f.cycleBreaks[0].edge.join("→") === "C1→C4" && f.cycleBreaks[0].resolution === "root", f.cycleBreaks);
  const demoted = links.find((l) => l.from === "C1");
  check("mutual: demoted link kept as secondary, flagged, why retained",
    demoted.rank === "secondary" && demoted.demoted === "cycle-break" && demoted.why === "forward", demoted);
}

// ── resolveForest: 3-cycle with a safe secondary → promotion ──
{
  const chunks = D.chunksAtLevel(SUBSTRATE, 1);
  // C0 → C2 → C1 → C0 (C0→C2 is the longest forward edge: +2).
  const links = [
    { from: "C0", to: "C2", rank: "primary", order: 0, why: "fwd2", demoted: null, promoted: false },
    { from: "C2", to: "C1", rank: "primary", order: 0, why: "back", demoted: null, promoted: false },
    { from: "C1", to: "C0", rank: "primary", order: 0, why: "back", demoted: null, promoted: false },
    { from: "C0", to: "C4", rank: "secondary", order: 0, why: "safe alternative", demoted: null, promoted: false },
  ];
  const f = D.resolveForest(chunks, links);
  check("3-cycle: longest forward edge demoted", links[0].rank === "secondary" && links[0].demoted === "cycle-break");
  check("3-cycle: asserted secondary promoted to primary",
    f.parentOf.C0 === "C4" && links[3].rank === "primary" && links[3].promoted === true, f.parentOf);
  check("3-cycle: resolution recorded as promotion",
    f.cycleBreaks.length === 1 && f.cycleBreaks[0].resolution === "promoted:C4", f.cycleBreaks);
  check("3-cycle: forest intact after promotion",
    f.roots.join(",") === "C3,C4,C5" && f.subtreeCount.C4 === 3, f);
}

// ── resolveForest: promotion that would re-cycle is rejected → root ──
{
  const chunks = D.chunksAtLevel(SUBSTRATE, 1);
  // Cycle C0↔C2; C0's only secondary points at C3 whose chain leads back to C0.
  const links = [
    { from: "C0", to: "C2", rank: "primary", order: 0, why: "fwd", demoted: null, promoted: false },
    { from: "C2", to: "C0", rank: "primary", order: 0, why: "back", demoted: null, promoted: false },
    { from: "C0", to: "C3", rank: "secondary", order: 0, why: "unsafe", demoted: null, promoted: false },
    { from: "C3", to: "C0", rank: "primary", order: 0, why: "back", demoted: null, promoted: false },
  ];
  const f = D.resolveForest(chunks, links);
  check("unsafe promotion rejected: chunk becomes root",
    f.roots.indexOf("C0") !== -1 && links[2].rank === "secondary" && links[2].promoted === false, f);
  check("unsafe promotion: forest still acyclic and complete",
    f.parentOf.C2 === "C0" && f.parentOf.C3 === "C0" && f.subtreeCount.C0 === 2, f);
}

// ── resolveForest: all-independent control (omission bias) ──
{
  const chunks = D.chunksAtLevel(SUBSTRATE, 1);
  const f = D.resolveForest(chunks, []);
  check("independent control: every chunk a root, zero counts",
    f.roots.length === 6 && Object.keys(f.parentOf).length === 0 &&
    Object.values(f.subtreeCount).every((n) => n === 0), f);
}

// ── runLink driver: batching, statuses, retry ──
{
  const chunks = D.chunksAtLevel(SUBSTRATE, 1);
  (async () => {
    // Happy path with K=3 → 2 batches; batch 2's model skips C4.
    const calls = [];
    const stub = async (prompt, meta) => {
      calls.push(meta);
      if (meta.labels[0] === "C0") {
        return JSON.stringify({ deps: [
          { chunk: "C0", primary: null },
          { chunk: "C1", primary: null },
          { chunk: "C2", primary: { on: "C0", why: "profit rests on the total" },
            secondary: [{ on: "C1", why: "and on costs" }] },
        ] });
      }
      return JSON.stringify({ deps: [
        { chunk: "C3", primary: { on: "C2", why: "margin from profit" } },
        { chunk: "C5", primary: null },
      ] });
    };
    const r1 = await D.runLink(chunks.map((c) => Object.assign({}, c)), stub, { linkBatchK: 3, concurrency: 2 });
    check("runLink: one call per batch, assigned labels correct",
      calls.length === 2 && calls[0].labels.join(",") === "C0,C1,C2" && calls[1].labels.join(",") === "C3,C4,C5", calls);
    check("runLink: links collected across batches",
      r1.links.length === 3 && r1.links.some((l) => l.from === "C3" && l.rank === "primary"), r1.links);
    check("runLink: skipped chunk flagged omitted-by-model",
      r1.elicitation.C4 === "omitted-by-model" && r1.elicitation.C5 === "ok", r1.elicitation);
    check("runLink: counters", r1.counters.link === 2 && r1.counters.retries === 0, r1.counters);

    // Retry path: first call garbage, retry parses.
    let attempts = 0;
    const flaky = async (prompt) => {
      attempts++;
      if (attempts === 1) return "utter garbage, no json";
      check("runLink retry: format-enforced suffix appended", prompt.indexOf("not valid JSON") !== -1);
      return JSON.stringify({ deps: [{ chunk: "C0", primary: { on: "C1", why: "w" } }] });
    };
    const r2 = await D.runLink(chunks.slice(0, 2).map((c) => Object.assign({}, c)), flaky, { linkBatchK: 2 });
    check("runLink retry: salvages the batch", r2.links.length === 1 && r2.counters.retries === 1, r2);
    check("runLink retry: unanswered chunk in salvaged batch is omitted",
      r2.elicitation.C1 === "omitted-by-model", r2.elicitation);

    // Failure path: both attempts garbage → whole batch flagged failed.
    const dead = async () => "never json";
    const failedChunks = chunks.slice(0, 2).map((c) => Object.assign({}, c));
    const r3 = await D.runLink(failedChunks, dead, { linkBatchK: 2 });
    check("runLink failure: batch chunks flagged failed, zero links (roots, not guesses)",
      r3.links.length === 0 && r3.elicitation.C0 === "failed" && failedChunks[0].elicitation === "failed", r3);
    check("runLink failure: unparseable batches reported in batchErrors",
      r3.batchErrors.length === 1 && r3.batchErrors[0].error === "unparseable response", r3.batchErrors);

    // Thrown-error containment (field bug 2026-07-08: a single "Failed to
    // fetch" from one concurrent batch killed the whole run): a THROW from
    // callModel is contained to its batch — flagged roots, other batches
    // survive, error reported.
    const mixed = async (prompt, meta) => {
      if (meta.labels[0] === "C0") throw new TypeError("Failed to fetch");
      return JSON.stringify({ deps: [
        { chunk: "C3", primary: { on: "C4", why: "w" } },
        { chunk: "C4", primary: null }, { chunk: "C5", primary: null },
      ] });
    };
    const mixedChunks = chunks.map((c) => Object.assign({}, c));
    const r4 = await D.runLink(mixedChunks, mixed, { linkBatchK: 3, concurrency: 2 });
    check("runLink thrown: failing batch contained — its chunks flagged failed",
      r4.elicitation.C0 === "failed" && r4.elicitation.C2 === "failed", r4.elicitation);
    check("runLink thrown: surviving batch's links kept",
      r4.links.length === 1 && r4.links[0].from === "C3" && r4.elicitation.C3 === "ok", r4);
    check("runLink thrown: error message surfaced in batchErrors",
      r4.batchErrors.length === 1 && r4.batchErrors[0].error === "Failed to fetch", r4.batchErrors);

    // Every batch THREW (bad key / network fully down) → the run fails
    // honestly with the underlying error, never an all-roots pseudo-outline.
    let allThrewRejected = null;
    try { await D.runLink(chunks.map((c) => Object.assign({}, c)), async () => { throw new TypeError("Failed to fetch"); }, { linkBatchK: 3 }); }
    catch (e) { allThrewRejected = e.message; }
    check("runLink all-thrown: run rejects with the underlying error", allThrewRejected === "Failed to fetch", allThrewRejected);

    // Abort always propagates immediately (the user's Stop button).
    let abortSeen = null;
    try {
      await D.runLink(chunks.slice(0, 2).map((c) => Object.assign({}, c)), async () => {
        const e = new Error("aborted"); e.name = "AbortError"; throw e;
      }, { linkBatchK: 2 });
    } catch (e) { abortSeen = e.name; }
    check("runLink abort: AbortError propagates, not contained", abortSeen === "AbortError");

    // ── assemble + validate round-trip ──
    const liveChunks = chunks.map((c) => Object.assign({}, c));
    const { links } = await D.runLink(liveChunks, stub2, { linkBatchK: 6 });
    async function stub2() {
      return JSON.stringify({ deps: [
        { chunk: "C0", primary: null }, { chunk: "C1", primary: null },
        { chunk: "C2", primary: { on: "C0", why: "w" } },
        { chunk: "C3", primary: { on: "C2", why: "w" } },
        { chunk: "C4", primary: null },
        { chunk: "C5", primary: { on: "C4", why: "w" } },
      ] });
    }
    const forest = D.resolveForest(liveChunks, links);
    const file = D.assembleDependr({
      documentText: "doc text", level: 1, chunks: liveChunks,
      linksByLevel: { "1": links }, forest,
      atomizr: SUBSTRATE, model: "stub", source: "paste",
    });
    check("assemble: metadata rollups", file.metadata.chunkCount === 6 && file.metadata.rootCount === 3 &&
      file.metadata.linkCount === 3 && file.format === "dependr", file.metadata);
    const v = D.validateDependrFile(JSON.parse(JSON.stringify(file)));
    check("validate: clean round-trip, no warnings", v.ok && v.warnings.length === 0, v);
    const tampered = JSON.parse(JSON.stringify(file));
    tampered.forest.parentOf.C2 = "C5";
    const v2 = D.validateDependrFile(tampered);
    check("validate: tampered forest warns, derivation wins",
      v2.ok && v2.warnings.length > 0 && v2.derived.parentOf.C2 === "C0", v2.warnings);
    const junk = D.validateDependrFile({ format: "dependr" });
    check("validate: structural errors rejected", !junk.ok && junk.errors.length > 0, junk.errors);

    if (failures > 0) {
      console.error(`\n${failures} dependr test(s) FAILED.`);
      process.exit(1);
    }
    console.log("\nAll dependr-core tests passed.");
  })().catch((e) => { console.error("FAIL  unhandled:", e); process.exit(1); });
}
