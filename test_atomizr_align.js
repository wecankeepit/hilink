"use strict";
// Tests for the atomizr engine's alignment repair tier (plan Phase 2):
// snapEntrySpans (normalized) → alignRepairSpans (monotone alignment) must
// leave no span silently broken — repaired to verbatim or reported unplaced.
const eng = require("./functions/atomizr-engine.js");

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ok  ${name}`); return; }
  failures++;
  console.error(`FAIL  ${name}${detail !== undefined ? `\n      ${JSON.stringify(detail)}` : ""}`);
}

const DOC =
  "Little Lamb who made thee\nDost thou know who made thee\n" +
  "Gave thee life & bid thee feed.\nBy the stream & o'er the mead;\n" +
  "Gave thee clothing of delight,\nSoftest clothing wooly bright;\n";

// 1. A corrupted span (word substitution — beyond the normalized snap) is
// align-repaired to the exact verbatim region.
{
  const entries = [
    { ordinal: 0, spans: ["Little Lamb who made thee\nDost thou know who made thee\n"] },
    { ordinal: 1, spans: ["Gave thee life & bid thee FLEEB.\nBy the stream & o'er the mead;\n"] },
    { ordinal: 2, spans: ["Gave thee clothing of delight,\nSoftest clothing wooly bright;\n"] },
  ];
  eng.snapEntrySpans(DOC, entries);
  const st = eng.alignRepairSpans(DOC, entries);
  check("corrupted span align-repaired", st.repaired === 1 && st.unplaced === 0, st);
  check("repaired span is verbatim", DOC.includes(entries[1].spans[0]), entries[1].spans[0]);
  check("repaired span covers its true region",
    entries[1].spans[0].includes("Gave thee life & bid thee feed.")
      && entries[1].spans[0].includes("o'er the mead"),
    entries[1].spans[0]);
  // Tiling validation should now pass clean — no model repair turn needed.
  const v = eng.validateSpanTiling(DOC, entries.map((e) => ({ ...e, kind: "sentence" })));
  check("validation ok after align repair (model repair turn unnecessary)", v.ok === true, v);
}

// 2. A garbage (invented) span is reported unplaced — never silently dropped,
// never snapped to a wrong region — and neighbors stay intact.
{
  const entries = [
    { ordinal: 0, spans: ["Little Lamb who made thee\nDost thou know who made thee\n"] },
    { ordinal: 1, spans: ["quarterly revenue figures exceeded analyst expectations materially this season"] },
    { ordinal: 2, spans: ["Gave thee life & bid thee feed.\nBy the stream & o'er the mead;\n"] },
  ];
  const st = eng.alignRepairSpans(DOC, entries);
  check("garbage span reported unplaced", st.unplaced === 1 && st.repaired === 0, st);
  check("garbage span text untouched", entries[1].spans[0].startsWith("quarterly"), entries[1].spans[0]);
  check("neighbor spans untouched and verbatim",
    DOC.includes(entries[0].spans[0]) && DOC.includes(entries[2].spans[0]));
}

// 3. Verbatim spans are never modified by the align tier.
{
  const entries = [
    { ordinal: 0, spans: ["Little Lamb who made thee\nDost thou know who made thee\n"] },
  ];
  const before = entries[0].spans[0];
  const st = eng.alignRepairSpans(DOC, entries);
  check("verbatim span untouched", st.repaired === 0 && st.unplaced === 0 && entries[0].spans[0] === before, st);
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log("\nAll atomizr-align tests passed.");
