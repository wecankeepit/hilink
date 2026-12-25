/**
 * cleanr engine tests.
 *
 *   node test_cleanr.js                 # offline: pure-function unit tests
 *   OPENROUTER_KEY=sk-... node test_cleanr.js --live [path.vennr] [docIndex]
 *                                       # also runs a real clean over a slice
 *
 * The offline tests are deterministic (no network) and cover sectioning, response
 * parsing + marker cleanup, fidelity validation (the deletions-only invariant),
 * and the .cleanr file shape.
 */
const fs = require("fs");
const {
  sectionRawText,
  parseCleanResponse,
  validateFidelity,
  buildCleanrFile,
  validateCleanrFile,
  runCleanr,
} = require("./functions/cleanr-engine");

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  ok   ${name}`); }
  else { failed++; console.log(`  FAIL ${name}`); }
}

// ── sectioning ──
console.log("sectionRawText:");
{
  const paras = Array.from({ length: 12 }, (_, i) => `Paragraph ${i} ` + "x".repeat(3000));
  const raw = paras.join("\n\n");
  const secs = sectionRawText(raw, 12000);
  check("splits a large doc into multiple sections", secs.length > 1);
  check("no section grossly exceeds the target", secs.every((s) => s.length <= 12000 + 3100));
  check("sections rejoin to the same content (order preserved)",
    secs.join("\n\n").replace(/\s+/g, " ").trim() === raw.replace(/\s+/g, " ").trim());
  check("short input stays a single section", sectionRawText("just one short paragraph", 12000).length === 1);
  check("never splits mid-paragraph (each piece is whole paragraphs)",
    secs.every((s) => s.split(/\n\n/).every((p) => paras.includes(p.trim()) || p.trim().startsWith("Paragraph"))));
}

// ── parse + marker cleanup ──
console.log("parseCleanResponse:");
{
  const r = parseCleanResponse(JSON.stringify({
    body: "Clean body text.",
    references: [
      { marker: "1", text: "Roe v. Wade, 410 U. S. 113 (1973)." },
      { marker: "561 U. S., at 767–777.", text: "561 U. S., at 767–777." }, // citation echoed into marker
      { marker: 2, text: "Numeric marker coerced to string." },
      { marker: "*", text: "Symbol marker kept." },
      "bare string reference",
      { text: "" }, // dropped (empty)
    ],
  }));
  check("body parsed", r.body === "Clean body text.");
  check("numeric footnote marker kept", r.references[0].marker === "1");
  check("citation-as-marker nulled, text preserved",
    r.references[1].marker === null && r.references[1].text.startsWith("561 U. S."));
  check("numeric marker coerced to string", r.references[2].marker === "2");
  check("symbol marker kept", r.references[3].marker === "*");
  check("bare string reference accepted", r.references[4].marker === null && r.references[4].text === "bare string reference");
  check("empty references dropped", r.references.length === 5);
  check("tolerates code fences + junk",
    parseCleanResponse('```json\n{"body":"hi","references":[]}\n```').body === "hi");
}

// ── fidelity (deletions-only invariant) ──
console.log("validateFidelity:");
{
  const source =
    "The Court held that the statute was valid.1 As the dissent noted, the rule was harsh.\n" +
    "\n——————\n  1 Smith v. Jones, 1 U. S. 1 (1900).\n\f\n   2   CASE v. NAME\n\n" +
    "The legislature then amended the law in response.";
  // body: furniture + footnote removed, sentences stitched across the page break
  const cleanBody =
    "The Court held that the statute was valid. As the dissent noted, the rule was harsh. " +
    "The legislature then amended the law in response.";
  const good = validateFidelity(cleanBody, source);
  check("clean (deletions-only) body passes", good.ok === true);
  check("clean body reports ~full coverage", good.coverageRatio >= 0.99);

  const hallucinated = cleanBody + " The court also awarded punitive damages of one million dollars.";
  const bad = validateFidelity(hallucinated, source);
  check("inserted/hallucinated sentence is flagged", bad.ok === false && bad.insertedSnippets.length >= 1);
  check("flagged snippet points at the insertion",
    bad.insertedSnippets.some((s) => /punitive damages/.test(s)));

  const reworded = "The Court ruled the statute was lawful and valid in every respect whatsoever.";
  check("rewording (not present in source) is flagged", validateFidelity(reworded, source).ok === false);
}

// ── file shape ──
console.log("buildCleanrFile / validateCleanrFile:");
{
  const file = buildCleanrFile({
    raw: "raw text here",
    body: "clean body",
    references: [{ marker: "1", text: "ref one" }],
    source: { kind: "pdf", engine: "pymupdf4llm" },
    model: "google/gemini-2.5-flash-lite",
    settings: { temperature: 0.2, reasoning: { effort: "low" } },
    metadata: { sections: 1 },
  });
  check("schemaVersion + mode set", file.schemaVersion === 1 && file.mode === "cleanr");
  check("source provenance carried", file.source.kind === "pdf" && file.source.engine === "pymupdf4llm");
  check("char counts computed", file.source.rawCharCount === 13 && file.source.charCount === 10);
  check("references get ordinals", file.references[0].ordinal === 0 && file.references[0].marker === "1");
  check("metadata merged", file.metadata.sections === 1 && file.metadata.referenceCount === 1);
  check("validateCleanrFile accepts a good file", validateCleanrFile(file) === true);
  check("validateCleanrFile rejects junk", validateCleanrFile({ body: 5 }) === false);
}

console.log(`\noffline: ${passed} passed, ${failed} failed`);

// ── optional live run ──
async function live() {
  const args = process.argv.slice(2);
  const path = args.find((a) => a.endsWith(".vennr")) ||
    "samples/dobbs-v-jackson-women-s-health-organization.vennr";
  const docIndex = Number(args.find((a) => /^\d+$/.test(a)) || 0);
  const raw = JSON.parse(fs.readFileSync(path, "utf8")).documents[docIndex].text;
  const start = raw.indexOf("\f", 1000) + 1;
  const slice = raw.slice(start, start + 26000);
  console.log(`\nlive clean: ${path} doc#${docIndex}, ${slice.length}-char slice …`);
  const t0 = Date.now();
  const out = await runCleanr(slice, "google/gemini-2.5-flash-lite", process.env.OPENROUTER_KEY, {
    reasoning: { effort: "low" },
    source: { kind: "text", engine: "paste" },
    onProgress: (d, t) => process.stdout.write(`  section ${d}/${t}\n`),
  });
  const m = out.metadata;
  console.log(`  ${((Date.now() - t0) / 1000).toFixed(1)}s sections=${m.sections} truncated=${m.truncatedSections}`);
  console.log(`  body=${out.source.charCount}/${out.source.rawCharCount} chars`);
  console.log(`  fidelity ok=${m.fidelity.ok} coverage=${(m.fidelity.coverageRatio * 100).toFixed(2)}% inserts=${m.fidelity.insertedSnippets.length}`);
  m.fidelity.insertedSnippets.forEach((s) => console.log(`    INSERT: ${JSON.stringify(s)}`));
  console.log(`  references=${out.references.length} markers=[${out.references.map((r) => r.marker).join(", ")}]`);
}

if (process.argv.includes("--live")) {
  if (!process.env.OPENROUTER_KEY) { console.error("\n--live requires OPENROUTER_KEY"); process.exit(1); }
  live().catch((e) => { console.error("live failed:", e); process.exit(1); });
} else {
  process.exit(failed ? 1 : 0);
}
