/**
 * cleanr v2 mapper tests (offline, deterministic).
 *   node test_cleanr_map.js
 */
const { mapSpans, positionInSpan, prepareSpine, coveringTokens } = require("./functions/cleanr-map");

let passed = 0, failed = 0;
const check = (name, cond) => { if (cond) { passed++; console.log("  ok   " + name); } else { failed++; console.log("  FAIL " + name); } };

// Build a synthetic spine from pages of words; bbox encodes the page so we can
// assert mapping landed on the right page. Mirrors the extractor's offset logic.
function makeSpine(pages) {
  const tokens = []; let text = ""; let pos = 0;
  pages.forEach((words, pno) => {
    if (pno > 0) { text += "\n\n"; pos += 2; }
    words.forEach((w, wi) => {
      if (wi > 0) { text += " "; pos += 1; }
      const start = pos; text += w; pos += w.length;
      tokens.push({ i: tokens.length, text: w, page: pno, bbox: [wi, pno, wi + 1, pno + 1], start, end: pos });
    });
  });
  return { text, tokens };
}

const spine = makeSpine([
  ["The", "cat", "sat", "on", "the", "mat"], // page 0
  ["The", "cat", "ran", "away", "fast"],      // page 1
]);

console.log("spine.text =", JSON.stringify(spine.text));

// 1. basic single-page mapping
{
  const [r] = mapSpans(spine, ["cat sat"]);
  check("basic span found on page 0", r.found && r.page === 0);
  check("basic span charRange correct", spine.text.slice(r.charRange[0], r.charRange[1]) === "cat sat");
  check("basic span single region", r.regions.length === 1 && r.regions[0].nWords === 2);
}

// 2. reordering: later-listed span maps to an earlier source position
{
  const res = mapSpans(spine, ["ran away", "The cat sat"]);
  check("reordered: first span (later in source) found p1", res[0].found && res[0].page === 1);
  check("reordered: second span (earlier in source) found p0", res[1].found && res[1].page === 0);
  check("reordered: charRanges reflect source order, not list order", res[1].charRange[0] < res[0].charRange[0]);
}

// 3. duplicate phrase maps to DISTINCT occurrences under ordered consumption
{
  const res = mapSpans(spine, ["The cat", "The cat"]);
  check("dup #1 → page 0", res[0].found && res[0].page === 0);
  check("dup #2 → page 1 (second occurrence)", res[1].found && res[1].page === 1);
  check("dup occurrences distinct", res[0].charRange[0] !== res[1].charRange[0]);
}

// 4. multi-page span → one region per page
{
  // a verbatim slice straddling the page break
  const i = spine.text.indexOf("mat");
  const j = spine.text.indexOf("ran") + 3;
  const span = spine.text.slice(i, j); // "mat\n\nThe cat ran"
  const [r] = mapSpans(spine, [span]);
  check("multi-page span found", r.found);
  check("multi-page span spans 2 pages", r.regions.length === 2 && r.regions[0].page === 0 && r.regions[1].page === 1);
}

// 5. not-found span (not verbatim in spine)
{
  const [r] = mapSpans(spine, ["zebra elephant"]);
  check("non-verbatim span → not found", r.found === false);
}

// 6. bbox union sanity via coveringTokens
{
  const sp = prepareSpine(spine);
  const i = spine.text.indexOf("on the mat");
  const toks = coveringTokens(sp, i, i + "on the mat".length);
  check("coveringTokens returns the 3 words", toks.length === 3 && toks.every((t) => t.page === 0));
}

// 7. positionInSpan
{
  check("positionInSpan finds marker", positionInSpan("see Roe v. Wade, 410 U. S.", "Roe") === 4);
  check("positionInSpan missing → -1", positionInSpan("no marker here", "[12]") === -1);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
