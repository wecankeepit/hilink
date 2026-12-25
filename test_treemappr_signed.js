"use strict";
// Unit tests for the signed (-1..1) treemappr metric foundation in
// public/treemappr-ssi.js: clampScore, parseSignedAgreement, signedSSI,
// resolveCut, and the signed prompt builder. No model calls.
const T = require("./public/treemappr-ssi.js");

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ok  ${name}`); return; }
  failures++;
  console.error(`FAIL  ${name}${detail !== undefined ? `\n      ${JSON.stringify(detail)}` : ""}`);
}
const approx = (a, b, e = 1e-9) => Math.abs(a - b) <= e;

// ── clampScore ──
check("clamp: two decimals", T.clampScore(0.804) === 0.8 && T.clampScore(0.806) === 0.81);
check("clamp: range", T.clampScore(2) === 1 && T.clampScore(-5) === -1);
check("clamp: non-numeric → null", T.clampScore("x") === null && T.clampScore(undefined) === null);

// ── parseSignedAgreement ──
check("parse: <2 docs → null", T.parseSignedAgreement({ agreement: { score: 1 } }, ["A"]) === null);
check("parse: null → null", T.parseSignedAgreement(null, ["A", "B"]) === null);
{
  const a = T.parseSignedAgreement({ agreement: { score: -1 } }, ["A", "B"]);
  check("parse k2: flat score (negative kept)", a && a.score === -1, a);
  const bare = T.parseSignedAgreement({ score: 0.5 }, ["A", "B"]);
  check("parse k2: accepts bare agreement object", bare && bare.score === 0.5, bare);
  const none = T.parseSignedAgreement({ agreement: { nope: 1 } }, ["A", "B"]);
  check("parse k2: no usable score → null", none === null, none);
}
{
  const a = T.parseSignedAgreement({ agreement: {
    mostSimilar: { pair: ["A", "B"], score: 0.8 }, leastSimilar: { pair: ["A", "C"], score: -0.2 },
  } }, ["A", "B", "C"]);
  check("parse k3: envelope preserved", a && a.mostSimilar.score === 0.8 && a.leastSimilar.score === -0.2, a);
  const b = T.parseSignedAgreement({ agreement: {
    mostSimilar: { pair: ["A", "B"], score: -0.5 }, leastSimilar: { pair: ["A", "C"], score: 0.4 },
  } }, ["A", "B", "C"]);
  check("parse k3: inverted → swapped (most >= least)", b && b.mostSimilar.score === 0.4 && b.mostSimilar.pair[1] === "C" && b.leastSimilar.score === -0.5, b);
  const c = T.parseSignedAgreement({ agreement: {
    mostSimilar: { pair: ["A", "Z"], score: 0.9 }, leastSimilar: { pair: ["A", "C"], score: 0.1 },
  } }, ["A", "B", "C"]);
  check("parse k3: pair member outside docs → reject → null", c === null, c);
  const d = T.parseSignedAgreement({ agreement: { score: 0.3 } }, ["A", "B", "C"]);
  check("parse k3: scalar fallback", d && d.score === 0.3, d);
}

// ── signedSSI ──
const sc = (s) => ({ score: s });
const env = (m, l) => ({ mostSimilar: { pair: ["A", "B"], score: m }, leastSimilar: { pair: ["A", "C"], score: l } });
{
  // all agree
  let r = T.signedSSI([{ mass: 100, agreement: sc(0.9) }]);
  check("ssi: all agree → +0.9, coverage 1", approx(r.ssi, 0.9) && approx(r.coverage, 1), r);
  // all disagree
  r = T.signedSSI([{ mass: 100, agreement: sc(-0.9) }]);
  check("ssi: all disagree → -0.9, coverage 1 (still union)", approx(r.ssi, -0.9) && approx(r.coverage, 1), r);
  // neutral
  r = T.signedSSI([{ mass: 100, agreement: sc(0) }]);
  check("ssi: neutral → 0, coverage 1", approx(r.ssi, 0) && approx(r.coverage, 1), r);
  // T2: 2 agree + 1 opposes (envelope) → midpoint ~0.05, dispersion 1.7
  r = T.signedSSI([{ mass: 100, agreement: env(0.9, -0.8) }]);
  check("ssi: T2 envelope midpoint 0.05, dispersion 1.7", approx(r.ssi, 0.05) && approx(r.dispersion, 1.7), r);
  // 2 agree + 1 unrelated: overlap item (val +0.9) + unique item (agreement null)
  r = T.signedSSI([{ mass: 200, agreement: sc(0.9) }, { mass: 100, agreement: null }]);
  check("ssi: unrelated unique dilutes coverage to 0.67, ssi 0.6", approx(r.coverage, 200 / 300) && approx(r.ssi, 200 * 0.9 / 300), r);
  check("ssi: agreement/disagreement mass split", (() => {
    const x = T.signedSSI([{ mass: 100, agreement: sc(0.8) }, { mass: 100, agreement: sc(-0.4) }]);
    return approx(x.agreementMass, 0.4) && approx(x.disagreementMass, 0.2) && approx(x.ssi, 0.2);
  })());
  check("ssi: no mass → null", T.signedSSI([{ mass: 0, agreement: sc(1) }]) === null);
}

// ── resolveCut ── synthetic questionr tree: root0 → 1 → 3(leaf); root0 → 2(leaf)
const source = {
  format: "questionr", tierRoots: [0],
  documents: [{ label: "A", text: "x" }, { label: "B", text: "y" }],
  nodes: {
    "0": { id: 0, children: [1, 2], question: "root", selections: {} },
    "1": { id: 1, children: [3], question: "A", selections: { A: ["aa"], B: ["aa"] } },
    "2": { id: 2, children: [], question: "leaf2", selections: { A: ["bb"], B: ["bb"] } },
    "3": { id: 3, children: [], question: "leaf3", selections: { A: ["cc"], B: ["cc dd"] } },
  },
};
const { levels } = T.buildItemsAndLevels(source);
{
  const leaf = T.resolveCut(levels, source, "leaf");
  check("cut leaf: ids = {2,3}", JSON.stringify(leaf.ids.slice().sort()) === '["2","3"]' && leaf.name === "leaf", leaf);
  const root = T.resolveCut(levels, source, "root");
  check("cut root: depth-1 children of root = {1,2}", JSON.stringify(root.ids.slice().sort()) === '["1","2"]' && root.name === "root", root);
  const up1 = T.resolveCut(levels, source, 1);
  check("cut 1-above-leaf: {1}", JSON.stringify(up1.ids) === '["1"]' && up1.index === 1, up1);
  const clamped = T.resolveCut(levels, source, 99);
  check("cut out-of-range clamps to coarsest", clamped.index === levels.length - 1, clamped);
  const dflt = T.resolveCut(levels, source, undefined);
  check("cut default → leaf", dflt.name === "leaf", dflt);
}

// ── signed prompt builder ──
{
  const item2 = { participating: [0, 1], label: "Q?", segs: [["a says x"], ["b says y"]] };
  const p2 = T.buildSignedAgreementPrompt(item2);
  check("prompt k2: signed scale + no leftover placeholders", /-1\.00 to 1\.00/.test(p2) && !/\{\{/.test(p2) && /"agreement":\{"score"/.test(p2), p2.slice(0, 40));
  const item3 = { participating: [0, 1, 2], label: "Q?", segs: [["a"], ["b"], ["c"]] };
  const p3 = T.buildSignedAgreementPrompt(item3);
  check("prompt k3: most/least pair envelope, no leftover placeholders", /mostSimilar/.test(p3) && /leastSimilar/.test(p3) && !/\{\{/.test(p3), p3.slice(0, 40));
}

// ── consume path: treemappr aggregates a SCORED questionr source ──
// Mirrors functions/treemappr-engine.js step 3-4: read node.agreement, build
// units, signedSSI over the resolved cut. Leaves 2 (+0.6) and 3 (-0.4) → mass-
// weighted signed mean; node 1 (root cut) scored +0.2.
{
  const scored = JSON.parse(JSON.stringify(source));
  scored.nodes["2"].agreement = { score: 0.6 };
  scored.nodes["3"].agreement = { score: -0.4 };
  scored.nodes["1"].agreement = { score: 0.2 };
  const built = T.buildItemsAndLevels(scored);
  const items = built.items, levels = built.levels;
  const agreementFor = (id) => (scored.nodes[id] && scored.nodes[id].agreement) || null;
  const unitsFor = (ids) => ids.map((id) => ({ mass: items[id] ? items[id].totalChars : 0, agreement: agreementFor(id) }));
  // leaf cut = {2,3}; masses: node2 = |"bb"|*2 = 4, node3 = |"cc"|+|"cc dd"| = 2+5 = 7
  const leafCut = T.resolveCut(levels, scored, "leaf");
  const leafAgg = T.signedSSI(unitsFor(leafCut.ids));
  const m2 = items["2"].totalChars, m3 = items["3"].totalChars;
  const expectLeaf = (m2 * 0.6 + m3 * -0.4) / (m2 + m3);
  check("consume: leaf SSI = mass-weighted signed mean of leaves", approx(leafAgg.ssi, expectLeaf) && approx(leafAgg.coverage, 1), { got: leafAgg.ssi, expectLeaf });
  // root cut = {1,2}
  const rootCut = T.resolveCut(levels, scored, "root");
  const rootAgg = T.signedSSI(unitsFor(rootCut.ids));
  const m1 = items["1"].totalChars;
  const expectRoot = (m1 * 0.2 + m2 * 0.6) / (m1 + m2);
  check("consume: root cut differs from leaf, mass-weighted", approx(rootAgg.ssi, expectRoot), { got: rootAgg.ssi, expectRoot });
}

// ── participation-balanced coverage (value stays coverage-insensitive) ──
check("sharedMassOf: balanced 2-doc → k·min", T.sharedMassOf([100, 100], [0, 1]) === 200);
check("sharedMassOf: imbalanced (superset excess) → k·min(small)", T.sharedMassOf([100, 10], [0, 1]) === 20);
check("sharedMassOf: single-doc participating → 0 (unique)", T.sharedMassOf([100, 0], [0]) === 0);
{
  // superset-ish: a balanced shared core (agree +1) + a lopsided "shared" partition
  // that's mostly B's excess (agree +0.5). value = full-mass-weighted mean (unchanged
  // by sharedMass); coverage drops because the excess isn't shared.
  const units = [
    { mass: 200, sharedMass: 200, agreement: sc(1) },
    { mass: 100, sharedMass: 20, agreement: sc(0.5) },
  ];
  const r = T.signedSSI(units);
  check("coverage: value is coverage-insensitive (full-mass mean = 0.833)", approx(r.ssi, (200 * 1 + 100 * 0.5) / 300), { got: r.ssi });
  check("coverage: balanced shared core lowers coverage to 0.733", approx(r.coverage, (200 + 20) / 300), { got: r.coverage });
  // same units WITHOUT sharedMass → falls back to overlap-fraction (both scored → 1)
  const rNoShared = T.signedSSI(units.map((u) => ({ mass: u.mass, agreement: u.agreement })));
  check("coverage: no sharedMass → overlap-fraction fallback (1.0)", approx(rNoShared.coverage, 1) && approx(rNoShared.ssi, r.ssi), { cov: rNoShared.coverage });
}

// ── directional per-document coverage ──
{
  // superset: doc0 (R) fully matched in every partition; doc1 (S) has excess.
  const units = [{ sizes: [20, 20], participating: [0, 1] }, { sizes: [2, 40], participating: [0, 1] }];
  const pdc = T.perDocCoverage(units);
  check("perDocCoverage: covered doc (R) → 1.0", approx(pdc["0"], 1));
  check("perDocCoverage: superset doc (S) → <1 (excess unshared)", approx(pdc["1"], 22 / 60));
  check("perDocCoverage: symmetric balanced → both 1.0", (() => {
    const p = T.perDocCoverage([{ sizes: [50, 50], participating: [0, 1] }]);
    return approx(p["0"], 1) && approx(p["1"], 1);
  })());
  check("perDocCoverage: single-doc partition → 0 (unshared)", (() => {
    const p = T.perDocCoverage([{ sizes: [30, 0], participating: [0] }]);
    return p["0"] === 0;
  })());
}

console.log(failures ? `\n${failures} FAILED` : "\nAll treemappr signed-metric tests passed.");
process.exit(failures ? 1 : 0);
