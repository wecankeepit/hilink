// Deterministic (no-LLM) test for cleanr-pipeline.js. Drives a synthetic spine
// through assembleDoc with an empty tagger so the whole orchestration runs
// without any network/model: linearize → tagger path (no tags) → buildMain →
// clnV3ToDoc → overrides → link locators → front-matter locators → footnote
// routing → docToArtifact. Verifies the artifact shape + the deterministic
// behaviours that don't depend on the LLM. Full LLM byte-parity vs run.js is a
// separate smoke (needs a key + sample PDF).
//
//   node functions/test_cleanr_assemble.js
const assert = require("assert");
const P = require("./cleanr-pipeline");

let pass = 0;
const ok = (label, cond) => { assert.ok(cond, label); console.log("✓ " + label); pass++; };

(async () => {
  const body =
    "Researchers have long studied attention. The method is described at " +
    "https://example.com/paper in detail. We replicated the core result here. " +
    "Further discussion follows in the next section.";
  const linkStart = body.indexOf("https://example.com/paper");
  const spine = {
    text: body,
    tokens: [],
    source: { kind: "pdf", pages: 1 },
    layout: {
      nonlang: [],
      anchors: [],
      links: [{ uri: "https://example.com/paper", start: linkStart, end: linkStart + "https://example.com/paper".length }],
      footnotes: [
        { marker: "1", text: "See Smith v. Jones, 123 U.S. 456 (1999); accord Doe v. Roe, 555 F.3d 1 (2009)." },
        { marker: "2", text: "This explanatory note discusses the methodology in substantive narrative detail for the reader." },
      ],
    },
  };

  // empty tagger → tagger path with zero located spans (deterministic)
  const tagFn = async () => [];
  const { doc, stats } = await P.assembleDoc(spine, { model: "~google/gemini-flash-latest", tagFn });
  const art = P.docToArtifact(doc, spine.text, stats);

  ok("cleanrVersion is 8.5", art.cleanrVersion === "8.5");
  ok("not reconciled (no author–year bib)", art.reconciled === false);
  ok("mainText retains the prose", art.mainText.includes("Researchers have long studied attention"));
  ok("tagger path ran ≥1 chunk", stats.taggedChunks >= 1);
  ok("no failed chunks", stats.failedChunks === 0);

  // in-prose link → digital meta locator
  const linkMeta = art.meta.find((m) => /example\.com\/paper/.test(m.reference || ""));
  ok("link locator present in meta", !!linkMeta);
  ok("link locator is digital", linkMeta && linkMeta.kind === "digital");

  // citation footnote → meta; substantive footnote → end of main
  const citeFn = art.meta.find((m) => /Smith v\. Jones/.test(m.reference || ""));
  ok("citation footnote routed to meta", !!citeFn);
  ok("substantive footnote relocated to main Footnotes section", /Footnotes\b/.test(art.mainText) && /explanatory note discusses the methodology/.test(art.mainText));
  ok("substantive footnote NOT in meta", !art.meta.some((m) => /explanatory note discusses the methodology/.test(m.reference || "")));

  // artifact stats are internally consistent
  ok("metaCount matches meta length", art.stats.metaCount === art.meta.length);
  ok("nonlangCount is 0", art.stats.nonlangCount === 0);
  ok("footnotes counted", art.stats.footnotes === 2);
  ok("every meta entry has index/reference/kind/citingSentences", art.meta.every((m) =>
    "index" in m && "reference" in m && "kind" in m && Array.isArray(m.citingSentences)));

  console.log(`\nall ${pass} assertions passed`);
})().catch((e) => { console.error("\nTEST FAILED:", e.message); process.exit(1); });
