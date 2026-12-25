"use strict";
// Tests for public/prep-align.js — monotone alignment of model-returned
// verbatim text (grounding-alignment-plan.md, Phase 1 gate).
// Fixture corpus drawn from real incidents: the Lamb refrain (ambiguity),
// the Achahibs corruption, flash-lite-style paraphrase garbage.
const PA = require("./public/prep-align.js");
const fs = require("fs");

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ok  ${name}`); return; }
  failures++;
  console.error(`FAIL  ${name}${detail !== undefined ? `\n      ${JSON.stringify(detail)}` : ""}`);
}

const LAMB =
  "Little Lamb who made thee\nDost thou know who made thee\n" +
  "Gave thee life & bid thee feed.\nBy the stream & o'er the mead;\n" +
  "Gave thee clothing of delight,\nSoftest clothing wooly bright;\n" +
  "Little Lamb who made thee\nDost thou know who made thee\n";

// ── alignTiling ──────────────────────────────────────────────────────

// 1. Exact ordered tiling: every span placed, zero edits, nothing unclaimed.
{
  const spans = [
    "Little Lamb who made thee\nDost thou know who made thee",
    "Gave thee life & bid thee feed.\nBy the stream & o'er the mead;",
    "Gave thee clothing of delight,\nSoftest clothing wooly bright;",
    "Little Lamb who made thee\nDost thou know who made thee",
  ];
  const r = PA.alignTiling(spans, LAMB);
  check("tiling: all spans placed exactly",
    r.spans.every((s) => s.placed && s.editDensity === 0), r.spans);
  check("tiling: nothing unclaimed", r.residuals.unclaimedRanges.length === 0, r.residuals);
  // 2. THE REFRAIN TEST: identical spans 0 and 3 must land on their own
  // occurrences, in order — ambiguity dissolves via monotonicity.
  check("tiling: refrain occurrences disambiguated by order",
    r.spans[0].start < r.spans[3].start && r.spans[3].start > r.spans[2].end,
    { s0: r.spans[0], s3: r.spans[3] });
}

// 3. Mid-span corruption localizes; neighbors stay exact.
{
  const spans = [
    "Little Lamb who made thee\nDost thou know who made thee",
    "Gave thee life & bid thee FLEEB.\nBy the stream & o'er the mead;", // corrupted word
    "Gave thee clothing of delight,\nSoftest clothing wooly bright;",
  ];
  const r = PA.alignTiling(spans, LAMB);
  check("tiling: corrupted span still placed at its region",
    r.spans[1].placed && r.spans[1].editDensity > 0 && r.spans[1].editDensity < 0.3,
    r.spans[1]);
  check("tiling: corruption does not disturb neighbors",
    r.spans[0].editDensity === 0 && r.spans[2].editDensity === 0
      && r.spans[0].end <= r.spans[1].start && r.spans[1].end <= r.spans[2].start,
    r.spans);
}

// 4. Unowned text (a header no span claims) shows up as an unclaimed residual.
{
  const doc = "# A Header Nobody Owns\n\n" + LAMB;
  const spans = ["Little Lamb who made thee\nDost thou know who made thee"];
  const r = PA.alignTiling(spans, doc);
  check("tiling: unowned header reported unclaimed",
    r.residuals.unclaimedRanges.some((u) => u.excerpt.includes("Header Nobody Owns")),
    r.residuals.unclaimedRanges);
}

// 5. Garbage span is unplaceable (structural residual), neighbors unaffected.
{
  const spans = [
    "Little Lamb who made thee\nDost thou know who made thee",
    "the quarterly revenue figures exceeded analyst expectations materially",
    "Gave thee life & bid thee feed.\nBy the stream & o'er the mead;",
  ];
  const r = PA.alignTiling(spans, LAMB);
  check("tiling: garbage span unplaceable", r.spans[1].placed === false, r.spans[1]);
  check("tiling: garbage does not derail the next span",
    r.spans[2].placed && r.spans[2].editDensity === 0, r.spans[2]);
}

// ── alignWindow ──────────────────────────────────────────────────────

const INV = [
  "The narrator asks who made the lamb.",
  "The narrator says the creator gave the lamb life and food by the stream.",
  "The narrator says the creator gave the lamb soft bright wooly clothing.",
  "The narrator repeats the question about who made the lamb.",
  "The narrator promises to tell the lamb who its creator is.",
];

// 6. Exact multi-sentence window.
{
  const q = INV[1] + " " + INV[2] + " " + INV[3];
  const r = PA.alignWindow(q, INV);
  check("window: exact quote covers its sentences",
    JSON.stringify(r.segmentIds) === "[1,2,3]" && r.editDensity === 0, r);
}

// 7. THE ACHAHIBS TEST (synthetic): one corrupted word mid-window must not
// void the window — all three sentences still resolve.
{
  const q = (INV[1] + " " + INV[2] + " " + INV[3]).replace("creator gave the lamb soft", "creator gave the FLEEB soft");
  const r = PA.alignWindow(q, INV);
  check("window: mid-quote corruption keeps the full window",
    JSON.stringify(r.segmentIds) === "[1,2,3]" && r.editDensity > 0 && r.editDensity < 0.1, r);
}

// 8. Paraphrase garbage: reported, not guessed confidently.
{
  const r = PA.alignWindow("entirely unrelated content about quarterly revenue and analysts", INV);
  check("window: garbage has high edit density", r.editDensity > 0.6, r);
}

// 9. THE REAL ACHAHIBS FILE: the corrupted 3,898-char flash-run selection
// must resolve to a contiguous window of document B's atoms.
{
  const f = "samples/questionr-1781286119295.questionr";
  if (fs.existsSync(f)) {
    const data = JSON.parse(fs.readFileSync(f, "utf8"));
    const n5 = Object.values(data.nodes).find((n) => n.question.startsWith("What are the specific strengths"));
    const sentences = data.preprocess.docs[1].atoms.map((a) => a.sentence);
    const r = PA.alignWindow(n5.selections.B[0], sentences);
    const contiguous = r.segmentIds.every((id, i) => i === 0 || id === r.segmentIds[i - 1] + 1);
    check("achahibs file: corrupted selection resolves to a contiguous atom window",
      r.segmentIds.length >= 4 && contiguous && r.editDensity < 0.1,
      { ids: r.segmentIds, editDensity: r.editDensity });
    check("achahibs file: window unambiguous (runner-up clearly worse)",
      r.runnerUpGap > 0.2, r.runnerUpGap);
  } else {
    console.log("  --  achahibs file not present; skipped");
  }
}

// 10. Refrain ambiguity signal: a quote matching ONE of two identical
// sentences reports a near-zero runner-up gap (the caller's cue that order
// context, not this match alone, must disambiguate).
{
  const inv2 = ["The narrator asks who made the lamb.", "Something else entirely happens here.", "The narrator asks who made the lamb."];
  const r = PA.alignWindow("The narrator asks who made the lamb.", inv2);
  check("window: duplicated sentence yields tiny runnerUpGap", r.runnerUpGap < 0.05, r);
}

// ── match (§3.1 grounding matcher) ───────────────────────────────────

// M1. Spanning partition, distinct units → exact two-bucket tiling.
{
  const inv = ["alpha one", "bravo two", "charlie three", "delta four"];
  const r = PA.match({ A: ["alpha one", "bravo two"], B: ["charlie three", "delta four"] }, inv, { spanning: true });
  check("match: spanning distinct → exact partition",
    JSON.stringify(r.assignment) === JSON.stringify({ 0: "A", 1: "A", 2: "B", 3: "B" })
      && r.residuals.coverage === 1 && r.residuals.filled.length === 0 && r.ambiguities.length === 0, r);
}

// M2. Span-fill: one anchor per bucket; the harness fills the gaps by adjacency.
{
  const inv = ["alpha one", "bravo two", "charlie three", "delta four"];
  const r = PA.match({ A: ["alpha one"], B: ["charlie three"] }, inv, { spanning: true });
  check("match: span-fill covers gaps by adjacency",
    r.assignment[0] === "A" && r.assignment[1] === "A" && r.assignment[2] === "B" && r.assignment[3] === "B"
      && r.residuals.coverage === 1 && r.residuals.filled.length === 2, r);
}

// M3. THE REFRAIN PARTITION: two identical units claimed by two buckets —
// impossible to split by quoting alone; the tie-break binds occurrence→bucket.
{
  const inv = [
    { id: 19, text: "Little Lamb God bless thee." },
    { id: 50, text: "a unique closing remark here" },
    { id: 20, text: "Little Lamb God bless thee." },
  ];
  const r = PA.match({ A: ["Little Lamb God bless thee."], B: ["Little Lamb God bless thee."] }, inv, { spanning: true });
  check("match: identical units split across buckets by occurrence order",
    r.assignment[19] === "A" && r.assignment[20] === "B", r.assignment);
  check("match: refrain reported as a (resolved) ambiguity",
    r.ambiguities.length === 1 && r.ambiguities[0].resolved
      && JSON.stringify(r.ambiguities[0].occurrences) === "[19,20]", r.ambiguities);
  check("match: spanning still fully covers after tie-break", r.residuals.coverage === 1, r.residuals);
}

// M4. Sparse selection: only matched units assigned; gaps are legitimate.
{
  const inv = ["alpha one", "bravo two", "charlie three", "delta four"];
  const r = PA.match({ sel: ["bravo two"] }, inv, { spanning: false });
  check("match: sparse assigns only matched units",
    JSON.stringify(r.assignment) === JSON.stringify({ 1: "sel" }) && r.residuals.coverage === 0.25, r);
}

// M5. Garbage quote is a miss (reported), not assigned; real quote still lands.
{
  const inv = ["alpha one", "bravo two", "charlie three"];
  const r = PA.match({ A: ["zzz qqq vvv www xyz plover", "charlie three"] }, inv, { spanning: false });
  check("match: garbage quote reported as miss, not assigned",
    r.residuals.misses.length === 1 && r.assignment[2] === "A" && !(0 in r.assignment), r);
}

// M6. Ambiguity surfaced even when only one bucket claims a recurring unit.
{
  const inv = [
    { id: 1, text: "the refrain repeats" },
    { id: 2, text: "an interlude" },
    { id: 3, text: "the refrain repeats" },
  ];
  const r = PA.match({ A: ["the refrain repeats"] }, inv, { spanning: false });
  check("match: recurring text surfaced as ambiguity (one claimant)",
    r.ambiguities.length === 1 && JSON.stringify(r.ambiguities[0].occurrences) === "[1,3]"
      && r.assignment[1] === "A" && !(3 in r.assignment), r);
}

// M7. Tie-break CONFLICT (the §3.2 trigger): more distinct claiming buckets
// than occurrences of the recurring text → resolved:false, escalation needed.
{
  const inv = [{ id: 1, text: "the recurring refrain" }, { id: 2, text: "a middle interlude" }, { id: 3, text: "the recurring refrain" }];
  const r = PA.match({ A: ["the recurring refrain"], B: ["the recurring refrain"], C: ["the recurring refrain"] }, inv, { spanning: false });
  check("match: more buckets than occurrences → unresolved ambiguity",
    r.ambiguities.length === 1 && r.ambiguities[0].resolved === false
      && JSON.stringify(r.ambiguities[0].occurrences) === "[1,3]"
      && JSON.stringify(r.ambiguities[0].buckets) === '["A","B","C"]', r.ambiguities);
}

// M8. Repeated anchors from ONE bucket are a single claim (not a conflict).
{
  const inv = [{ id: 1, text: "the recurring refrain" }, { id: 2, text: "a middle interlude" }, { id: 3, text: "the recurring refrain" }];
  const r = PA.match({ A: ["the recurring refrain", "the recurring refrain"] }, inv, { spanning: false });
  check("match: duplicate anchors from one bucket stay resolved",
    r.ambiguities.length === 1 && r.ambiguities[0].resolved === true
      && r.assignment[1] === "A" && !(3 in r.assignment), r);
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log("\nAll prep-align tests passed.");
