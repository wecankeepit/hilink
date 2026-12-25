"use strict";
// Unit tests for cleanr-v3 engine (locate + buildMain seam-cleanup + tagger plumbing).
const assert = require("assert");
const v3 = require("./cleanr-v3.js");

let pass = 0, fail = 0;
function t(name, fn) { try { fn(); pass++; } catch (e) { fail++; console.error(`FAIL ${name}: ${e.message}`); } }

// ---- locate: canonicalization + fallback ----
t("locate plain", () => {
  const hay = "the district map here";
  assert.deepStrictEqual(v3.locate(hay, "district map"), { start: 4, end: 16 });
});
t("locate canon quotes/dashes", () => {
  const hay = 'see “internal—note” end'; // curly quotes + em dash
  const hit = v3.locate(hay, '"internal-note"');
  assert.ok(hit && hay.slice(hit.start, hit.end) === '“internal—note”');
});
t("locate whitespace-stripped fallback (line-break range)", () => {
  const hay = "pages 325–\n331 of"; // hyphenated range split across a line
  const hit = v3.locate(hay, "325–331");
  assert.ok(hit, "should find via tight fallback");
});
t("locate returns null for absent", () => {
  assert.strictEqual(v3.locate("hello world", "absent text"), null);
});

// ---- buildMain: complement + seam cleanup ----
function span(spine, sub) { const i = spine.indexOf(sub); return { start: i, end: i + sub.length }; }
t("buildMain drops orphan comma before period", () => {
  const spine = "established by Thornburg v. Gingles, 478 U. S. 30 (1986).";
  const { mainText } = v3.buildMain(spine, [span(spine, "478 U. S. 30 (1986)")], null);
  assert.strictEqual(mainText, "established by Thornburg v. Gingles.");
});
t("buildMain collapses double comma (woven name kept)", () => {
  const spine = "In Callais, 608 U. S. (2026), we held";
  const { mainText } = v3.buildMain(spine, [span(spine, "608 U. S. (2026)")], null);
  assert.strictEqual(mainText, "In Callais, we held");
});
t("buildMain removes emptied parenthetical cleanly", () => {
  const spine = "the rule (see Smith 12) applies";
  const { mainText } = v3.buildMain(spine, [span(spine, "(see Smith 12)")], null);
  assert.strictEqual(mainText, "the rule applies");
});
t("buildMain carries spineRange + page from tokens", () => {
  const spine = "alpha beta gamma";
  const tokens = [
    { start: 0, end: 5, page: 0 }, { start: 6, end: 10, page: 0 }, { start: 11, end: 16, page: 1 },
  ];
  const meta = [{ start: 6, end: 10 }]; // remove "beta"
  const { runs } = v3.buildMain(spine, meta, tokens);
  assert.strictEqual(runs.length, 2);
  assert.deepStrictEqual([runs[0].spineStart, runs[0].spineEnd], [0, 6]);
  assert.strictEqual(runs[1].page, 1);
});

// ---- runMetaTagger plumbing with a stub LLM ----
t("runMetaTagger locates stubbed spans", async () => {
  const spine = "We held in Callais, 608 U. S. (2026), that X. See Smith, 1 (2001).";
  const stub = async () => ({ content: JSON.stringify([
    { text: "608 U. S. (2026)", type: "library", work: "Callais" },
    { text: "See Smith, 1 (2001).", type: "library", work: "Smith" },
  ]), usage: null, finish: "stop" });
  return v3.runMetaTagger(spine, stub, { chunkSize: 9999, concurrency: 1 }).then((r) => {
    assert.strictEqual(r.meta.length, 2);
    assert.ok(r.meta.every((m) => spine.slice(m.start, m.end).length > 0));
    assert.strictEqual(r.stats.unlocatable, 0);
  });
});

setTimeout(() => {
  console.log(`\ncleanr-v3: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}, 200);
