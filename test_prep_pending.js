"use strict";
// Tests for public/prep-pending.js — the sparse-loop pending set (Phase E).
const PP = require("./public/prep-pending.js");

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ok  ${name}`); return; }
  failures++;
  console.error(`FAIL  ${name}${detail !== undefined ? `\n      ${JSON.stringify(detail)}` : ""}`);
}

const DOC = [
  "The mitochondrion is the powerhouse of the cell.",
  "It produces ATP through oxidative phosphorylation.",
  "Chloroplasts, by contrast, conduct photosynthesis in plants.",
  "Both organelles carry their own circular DNA.",
].join("\n");

// 1. inventory tiles the document into ordered segments with offsets.
const segs = PP.inventory(DOC);
check("inventory: one segment per line", segs.length === 4, segs.map((s) => s.text));
check("inventory: offsets are literal substrings",
  segs.every((s) => DOC.slice(s.start, s.end) === s.text));

// 2. full pending renders ~verbatim (no ellipses).
{
  const pend = PP.fullPending(segs);
  const r = PP.render(DOC, segs, pend);
  check("render: nothing accounted → no ellipsis", !r.includes("...") && r.includes("powerhouse"));
}

// 3. consume a verbatim quote → that segment leaves pending and renders as "...".
{
  const pend = PP.fullPending(segs);
  const { consumed } = PP.consume(["It produces ATP through oxidative phosphorylation."], segs, pend);
  check("consume: exact quote removes its segment", consumed.length === 1 && consumed[0] === 1 && !pend.has(1), consumed);
  const r = PP.render(DOC, segs, pend);
  check("render: accounted segment becomes ellipsis", r.includes("...") && !r.includes("oxidative phosphorylation"));
  check("render: untouched segments still verbatim", r.includes("powerhouse") && r.includes("photosynthesis"));
}

// 4. NOISY (corruption-tolerant) quote still consumes — the win over indexOf.
{
  const pend = PP.fullPending(segs);
  // OCR-ish corruption + requoting whitespace: exact indexOf would fail here.
  const { consumed } = PP.consume(["Chloroplasts  by  contrast conduct photosynthesis in plnts"], segs, pend);
  check("consume: fuzzy/corrupted quote still removes the segment", consumed.length === 1 && consumed[0] === 2, consumed);
}

// 5. a multi-sentence quote consumes every segment it covers.
{
  const pend = PP.fullPending(segs);
  const { consumed } = PP.consume(
    ["The mitochondrion is the powerhouse of the cell. It produces ATP through oxidative phosphorylation."], segs, pend);
  check("consume: spanning quote removes all covered segments",
    consumed.sort().join(",") === "0,1", consumed);
}

// 6. non-matching quote consumes nothing (the convergence/termination signal).
{
  const pend = PP.fullPending(segs);
  const { consumed } = PP.consume(["entirely unrelated text about quarterly tax filings"], segs, pend);
  check("consume: foreign quote removes nothing", consumed.length === 0 && pend.size === 4, consumed);
}

// 7. consumption to empty → termination by consumption.
{
  const pend = PP.fullPending(segs);
  for (const s of segs) PP.consume([s.text], segs, pend);
  check("consume: accounting every segment empties pending", pend.size === 0);
  check("render: fully accounted → only ellipsis remains",
    PP.render(DOC, segs, pend).replace(/\.\.\./g, "").trim() === "");
}

// 8. already-consumed quote re-selected → no new consumption (replaces dedup).
{
  const pend = PP.fullPending(segs);
  PP.consume([segs[0].text], segs, pend);
  const again = PP.consume([segs[0].text], segs, pend);
  check("consume: re-selecting accounted text consumes nothing", again.consumed.length === 0, again);
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log("\nAll prep-pending tests passed.");
