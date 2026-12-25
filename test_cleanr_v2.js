/**
 * cleanr v2 aligner tests (offline, deterministic).
 *   node test_cleanr_v2.js
 */
const { alignToSpine, buildFold, parseCleanV2, detectBibliography, parseReconcile, mapMetaCoords, buildCleanrV2File } = require("./functions/cleanr-v2");

let passed = 0, failed = 0;
const check = (n, c) => { if (c) { passed++; console.log("  ok   " + n); } else { failed++; console.log("  FAIL " + n); } };

// Build a spine from raw text by tokenizing on whitespace, recording offsets.
function spineFromText(text, page = 0) {
  const tokens = [];
  const re = /\S+/g; let m;
  while ((m = re.exec(text))) {
    tokens.push({ i: tokens.length, text: m[0], page, bbox: [m.index, page, m.index + m[0].length, page + 1], start: m.index, end: m.index + m[0].length });
  }
  return { text, tokens };
}

console.log("buildFold (dash/whitespace canonicalization):");
{
  check("soft hyphen joins", buildFold("con-\nstitutional").norm === "constitutional");
  check("compound en-dash joins (line break)", buildFold("vision–\nlanguage").norm === "visionlanguage");
  check("compound dash joins (no break)", buildFold("vision–language").norm === "visionlanguage");
  check("spaced em-dash preserved", buildFold("word — word").norm === "word - word");
  check("whitespace collapses", buildFold("a\n\n  b").norm === "a b");
}

console.log("alignToSpine:");
{
  // 1. soft-hyphen rejoin still aligns to source
  const sp = spineFromText("The con-\nstitutional right is fundamental here");
  const r = alignToSpine("The constitutional right is fundamental here", sp);
  check("hyphen-rejoined body → 100% coverage", r.coverageRatio === 1 && r.inserted.length === 0);
  check("hyphen-rejoined body → mapped to page 0", r.main[0] && r.main[0].page === 0);

  // 2. compound dash + whitespace collapse
  const sp2 = spineFromText("We present vision–\nlanguage models trained on\nlarge corpora");
  const r2 = alignToSpine("We present vision–language models trained on large corpora", sp2);
  check("compound-dash body → 100% coverage", r2.coverageRatio === 1 && r2.inserted.length === 0);

  // 3. reordering (delete+reorder)
  const sp3 = spineFromText("Alpha beta gamma. Delta epsilon zeta.");
  const r3 = alignToSpine("Delta epsilon zeta. Alpha beta gamma.", sp3);
  // reordering leaves only the inter-run separator unmatched (no real inserts)
  check("reordered body → no inserts, high coverage", r3.inserted.length === 0 && r3.coverageRatio >= 0.9);
  check("reordered body → 2 runs", r3.main.length === 2);

  // 4. hallucination flagged
  const sp4 = spineFromText("The model was trained on abdominal computed tomography scans.");
  const r4 = alignToSpine("The model was trained on abdominal computed tomography scans. Aliens built the pyramids overnight.", sp4);
  check("hallucinated sentence flagged", r4.inserted.length >= 1 && /Aliens built the pyramids/.test(r4.inserted.join(" ")));
  check("hallucination lowers coverage below 1", r4.coverageRatio < 1);

  // 5. recovered text is verbatim source (dashes/whitespace intact), not the folded key
  check("recovered text is verbatim source slice", r2.main[0].text.includes("–") || r2.main.some((m) => m.text.includes("–")));
}

console.log("parseCleanV2:");
{
  const p = parseCleanV2(JSON.stringify({
    body: "clean text",
    references: [
      { reference: "Smith et al., Nature 2020", contexts: [{ quote: "as shown previously1", marker: "1" }] },
      "bare ref string",
      { reference: "", contexts: [] },
    ],
  }));
  check("body parsed", p.body === "clean text");
  check("structured reference + context", p.references[0].reference.startsWith("Smith") && p.references[0].contexts[0].marker === "1");
  check("bare string reference accepted", p.references[1].reference === "bare ref string");
  check("empty reference dropped", p.references.length === 2);
}

console.log("detectBibliography:");
{
  const doc = "Body text here.\n\nMore body.\n\nReferences\n\n1 Smith. Title. Nature 2020.\n2 Jones. Other. 2019.";
  const b = detectBibliography(doc);
  check("finds References heading", b.found && b.text.startsWith("References"));
  check("region includes entries", /Smith\. Title/.test(b.text) && /Jones\. Other/.test(b.text));

  const multi = "Refs A\n\nReferences\n\n1 Aaa. 2020.\n\n[supplement body]\n\nReferences\n\n1 Bbb. 2021.";
  const bm = detectBibliography(multi);
  check("captures multiple reference lists", bm.regions === 2 && /Aaa/.test(bm.text) && /Bbb/.test(bm.text));

  const none = "Just body text with no reference list at all here, only prose content throughout.";
  check("no heading → fallback (found=false)", detectBibliography(none).found === false);
}

console.log("parseReconcile:");
{
  const p = parseReconcile(JSON.stringify({
    references: [
      { reference: "1 Smith. Title. Nature 2020.", marker: "1", citedBy: [{ quote: "as shown1", marker: "1" }, { quote: "" }] },
      { reference: "", marker: "2", citedBy: [] },
      { reference: "2 Jones. 2019.", marker: 2, citedBy: [] },
    ],
  }));
  check("parses references + drops empty", p.length === 2);
  check("marker coerced to string", p[1].marker === "2");
  check("citedBy keeps non-empty quotes only", p[0].citedBy.length === 1 && p[0].citedBy[0].marker === "1");
  check("reference with no citedBy retained", p[1].citedBy.length === 0);
}

console.log("mapMetaCoords (folded quote→coords):");
{
  // reuse the page-encoding spine helper from the alignToSpine section
  const sp = spineFromText("The Court held the statute valid in 1900 here.");
  const refs = [{ reference: "1 Smith. 1900.", marker: "1", citedBy: [
    { quote: "The Court held the statute valid", marker: "1" }, // verbatim (spaces ok via fold)
    { quote: "totally unrelated fabricated sentence not present", marker: "1" },
  ] }];
  const m = mapMetaCoords(refs, sp);
  check("matching quote → coords", m[0].citedBy[0].page === 0 && Array.isArray(m[0].citedBy[0].bbox));
  check("non-matching quote → no coords", m[0].citedBy[1].page === null);
}

console.log("buildCleanrV2File:");
{
  const f = buildCleanrV2File({
    spine: { text: "x", tokens: [] },
    main: [{ id: 0, order: 0, text: "hello", page: 1, bbox: [0, 0, 1, 1], regions: [] }],
    references: [{ reference: "R", marker: "1", citedBy: [] }],
    source: { pages: 3 }, model: "m", metadata: { sections: 2 },
  });
  check("schemaVersion 2 + mode", f.schemaVersion === 2 && f.mode === "cleanr");
  check("main / meta / nonlang present", f.main.length === 1 && f.meta.length === 1 && Array.isArray(f.nonlang));
  check("source merged with defaults", f.source.kind === "pdf" && f.source.pages === 3);
  check("metadata merged", f.metadata.sections === 2 && f.metadata.model === "m");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
