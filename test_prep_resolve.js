"use strict";
// Tests for public/prep-resolve.js — surface-quote → ground-span resolution.
const PR = require("./public/prep-resolve.js");

let failures = 0;
function check(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { console.log(`  ok  ${name}`); return; }
  failures++;
  console.error(`FAIL  ${name}\n  got:  ${g}\n  want: ${w}`);
}

// Ground = Blake's poem lines; atoms restate each line, spans quote it.
const prep = {
  atoms: [
    { id: 0, ordinal: 0, sentence: "The speaker addresses a little lamb, asking who made it.", spans: ["Little Lamb who made thee"] },
    { id: 1, ordinal: 1, sentence: "The speaker asks the lamb if it knows who created it.", spans: ["Dost thou know who made thee"] },
    { id: 2, ordinal: 2, sentence: "The speaker says the creator gave the lamb life and food by the stream.", spans: ["Gave thee life & bid thee feed.", "By the stream & o'er the mead;"] },
    { id: 3, ordinal: 3, sentence: "The speaker notes the creator is meek and mild.", spans: [{ start: 0, end: 0, text: "He is meek & he is mild," }] },
  ],
};

// 1. A mid-sentence fragment snaps to its whole atom's span.
check("mid-sentence fragment → atom span",
  PR.resolveSelections(prep, ["asking who made it."]),
  ["Little Lamb who made thee"]);

// 2. A selection spanning two sentences resolves to both atoms' spans (multi-span atom flattened).
check("two-sentence selection → both spans",
  PR.resolveSelections(prep, ["who created it. The speaker says the creator gave the lamb life"]),
  ["Dost thou know who made thee", "Gave thee life & bid thee feed.", "By the stream & o'er the mead;"]);

// 3. Object-shaped spans ({text}) are handled.
check("object span shape",
  PR.resolveSelections(prep, ["the creator is meek and mild"]),
  ["He is meek & he is mild,"]);

// 4. Two selections hitting the same atom dedupe to one span.
check("dedup across selections",
  PR.resolveSelections(prep, ["asking who made it.", "The speaker addresses a little lamb"]),
  ["Little Lamb who made thee"]);

// 5. A non-quote (paraphrase) passes through for direct matching.
check("paraphrase passthrough",
  PR.resolveSelections(prep, ["totally invented words"]),
  ["totally invented words"]);

// 6. Whitespace/case-insensitive matching.
check("normalized matching",
  PR.resolveSelections(prep, ["ASKING   who made\n it."]),
  ["Little Lamb who made thee"]);

// 7. No atoms → identity.
check("no atoms is identity",
  PR.resolveSelections({ atoms: null }, ["x"]),
  ["x"]);

// 8. coveredChars counts resolved ground spans once, plus passthrough lengths.
check("coveredChars",
  PR.coveredChars(prep, ["asking who made it.", "The speaker addresses a little lamb", "zzz"]),
  "Little Lamb who made thee".length + 3);

// 9. Refrain case: two atoms anchoring the same repeated ground text (only
// whitespace differences) emit ONE query — the matcher already highlights
// every occurrence; a second identical query would nest marks (darker pink).
const refrain = {
  atoms: [
    { id: 0, ordinal: 0, sentence: "The narrator asks who made the lamb.", spans: ["Little Lamb who made thee\nDost thou know who made thee\n"] },
    { id: 1, ordinal: 1, sentence: "The narrator asks again who made the lamb.", spans: ["Little Lamb who made thee\nDost thou know who made thee\n\n"] },
  ],
};
check("refrain spans dedupe normalized",
  PR.resolveSelections(refrain, ["The narrator asks who made the lamb. The narrator asks again who made the lamb."]),
  ["Little Lamb who made thee\nDost thou know who made thee\n"]);
check("refrain coverage still counts both occurrences",
  PR.coveredChars(refrain, ["The narrator asks who made the lamb. The narrator asks again who made the lamb."]),
  2 * "Little Lamb who made thee Dost thou know who made thee".length);

// 10. Corrupted mid-quote selection: alignment resolves the FULL window —
// including the corrupted sentence's own atom (which the older containment
// fallback lost).
const corrupt = {
  atoms: [
    { id: 0, ordinal: 0, sentence: "The empire governed half of the world's population at its peak.", spans: ["governed an estimated 44-50%"] },
    { id: 1, ordinal: 1, sentence: "In evaluating the case for the Achaemenids, the tolerance model matters.", spans: ["the Cyrus model of tolerance"] },
    { id: 2, ordinal: 2, sentence: "Cyrus the Great freed the Jews from Babylonian captivity.", spans: ["freed the Jews from Babylonian captivity"] },
  ],
};
check("corrupted quote resolves the full window (corrupted atom included)",
  PR.resolveSelections(corrupt, [
    "The empire governed half of the world's population at its peak. In evaluating the case for the Achahibs, the tolerance model matters. Cyrus the Great freed the Jews from Babylonian captivity.",
  ]),
  ["governed an estimated 44-50%", "the Cyrus model of tolerance", "freed the Jews from Babylonian captivity"]);

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log("\nAll prep-resolve tests passed.");
