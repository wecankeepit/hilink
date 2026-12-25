"use strict";
// Tests for public/questionr-partition.js — the strict-partition primitives of
// the questionr redesign (parse deliberation envelope, validate partition by
// set arithmetic, deterministic adjacency repair, terminal condition).
const QP = require("./public/questionr-partition.js");

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ok  ${name}`); return; }
  failures++;
  console.error(`FAIL  ${name}${detail !== undefined ? `\n      ${JSON.stringify(detail)}` : ""}`);
}

// ── pickDeliberatedQuestion ─────────────────────────────────────────────
{
  check("seed: picks the chosen candidate",
    QP.pickDeliberatedQuestion({ candidates: [{ question: "Q0" }, { question: "Q1" }, { question: "Q2" }], chosen: 2 }) === "Q2");
  check("seed: bad chosen index falls back to first",
    QP.pickDeliberatedQuestion({ candidates: [{ question: "Q0" }, { question: "Q1" }], chosen: 9 }) === "Q0");
  check("seed: legacy bare question still works",
    QP.pickDeliberatedQuestion({ question: "legacy" }) === "legacy");
  check("seed: nothing usable returns null",
    QP.pickDeliberatedQuestion({ foo: 1 }) === null);
}

// ── parseIdSplit ────────────────────────────────────────────────────────
{
  const terr = { A: [0, 1, 2, 3], B: [0, 1] };
  const obj = {
    candidates: [
      { questions: ["a", "b"], pros: "x", cons: "y" },
      { questions: ["c", "d"], pros: "x", cons: "y" },
    ],
    chosen: 1,
    segments: [{ A: [0, 1], B: [0] }, { A: [2, 3], B: [1] }],
  };
  const parsed = QP.parseIdSplit(obj, terr);
  check("parse: reads committed pair's questions",
    parsed && parsed.questions[0] === "c" && parsed.questions[1] === "d", parsed);
  check("parse: buckets normalized to ints per doc",
    parsed && JSON.stringify(parsed.buckets[0]) === JSON.stringify({ A: [0, 1], B: [0] })
      && JSON.stringify(parsed.buckets[1]) === JSON.stringify({ A: [2, 3], B: [1] }), parsed && parsed.buckets);

  // Out-of-territory ids are dropped during normalization.
  const dirty = QP.parseIdSplit({ candidates: [{ questions: ["a", "b"] }], chosen: 0, segments: [{ A: [0, 99] }, { A: [1, 2, 3] }] }, { A: [0, 1, 2, 3] });
  check("parse: drops ids outside the territory",
    JSON.stringify(dirty.buckets[0]) === JSON.stringify({ A: [0] }), dirty.buckets);

  // Legacy {subquestions:[{question,segments}]} shape.
  const legacy = QP.parseIdSplit({ subquestions: [{ question: "a", segments: { A: [0] } }, { question: "b", segments: { A: [1] } }] }, { A: [0, 1] });
  check("parse: legacy subquestions shape supported",
    legacy && legacy.questions[0] === "a" && JSON.stringify(legacy.buckets[1]) === JSON.stringify({ A: [1] }), legacy);

  check("parse: missing pair returns null", QP.parseIdSplit({ chosen: 0 }, terr) === null);
}

// ── isPerfectPartition ──────────────────────────────────────────────────
{
  const terr = { A: [0, 1, 2], B: [5, 6] };
  check("valid: exact partition accepted",
    QP.isPerfectPartition(terr, [{ A: [0, 1], B: [5] }, { A: [2], B: [6] }]) === true);
  check("invalid: a gap (id 2 unassigned) rejected",
    QP.isPerfectPartition(terr, [{ A: [0, 1], B: [5] }, { A: [], B: [6] }]) === false);
  check("invalid: an overlap (id 0 in both) rejected",
    QP.isPerfectPartition(terr, [{ A: [0, 1, 2], B: [5] }, { A: [0], B: [6] }]) === false);
  check("invalid: an empty bucket in one doc rejected",
    QP.isPerfectPartition(terr, [{ A: [0, 1, 2], B: [5, 6] }, { A: [], B: [] }]) === false);
}

// ── repairPartition ─────────────────────────────────────────────────────
{
  // Gap: id 2 unassigned -> attaches to its predecessor's bucket (A owns 1).
  const r1 = QP.repairPartition([0, 1, 2, 3], new Set([0, 1]), new Set([3]));
  check("repair: unassigned id joins adjacent (preceding) bucket",
    r1 && [...r1.a].sort((x, y) => x - y).join(",") === "0,1,2" && [...r1.b].join(",") === "3", r1 && { a: [...r1.a], b: [...r1.b] });

  // Overlap: id 1 in both -> first-wins keeps it in A.
  const r2 = QP.repairPartition([0, 1, 2], new Set([0, 1]), new Set([1, 2]));
  check("repair: overlap resolves first-wins (bucket A)",
    r2 && r2.a.has(1) && !r2.b.has(1), r2 && { a: [...r2.a], b: [...r2.b] });

  // Leading gap: id 0 unassigned, only forward neighbor exists -> joins it.
  const r3 = QP.repairPartition([0, 1, 2, 3], new Set([1]), new Set([2, 3]));
  check("repair: leading gap attaches to following bucket",
    r3 && r3.a.has(0) && r3.a.has(1), r3 && { a: [...r3.a], b: [...r3.b] });

  // Degenerate: everything in one bucket cannot be a 2-way partition.
  const r4 = QP.repairPartition([0, 1, 2], new Set([0, 1, 2]), new Set([]));
  check("repair: single-bucket assignment returns null (terminal)", r4 === null, r4);

  // Empty response: nothing assigned -> all default to A, B empty -> null.
  const r5 = QP.repairPartition([0, 1], new Set([]), new Set([]));
  check("repair: empty response returns null (terminal)", r5 === null, r5);
}

// ── canSplit (terminal condition) ───────────────────────────────────────
{
  check("terminal: every doc has >=2 segments -> splittable",
    QP.canSplit({ A: [0, 1], B: [4, 5, 6] }) === true);
  check("terminal: a doc down to one segment -> not splittable",
    QP.canSplit({ A: [0, 1], B: [4] }) === false);
  check("terminal: an empty doc -> not splittable",
    QP.canSplit({ A: [0, 1], B: [] }) === false);
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log("\nAll questionr-partition tests passed.");
