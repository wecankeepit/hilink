"use strict";
// Tests for the deheadr engine (deheadr-plan.md): body/heading partition,
// keep-biased role parsing, verbatim span grounding, clean-document rendering,
// and the .deheadr file schema. Pure-function coverage; no network.
const eng = require("./functions/deheadr-engine.js");
const atomizr = require("./functions/atomizr-engine.js");

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ok  ${name}`); return; }
  failures++;
  console.error(`FAIL  ${name}${detail !== undefined ? `\n      ${JSON.stringify(detail)}` : ""}`);
}

// ── 1. Role normalization is keep-biased ──
{
  check("explicit heading role → heading", eng.normalizeRole({ role: "heading" }) === "heading");
  check("title role → heading", eng.normalizeRole({ role: "title" }) === "heading");
  check("kept:false → heading", eng.normalizeRole({ kept: false }) === "heading");
  check("body role → body", eng.normalizeRole({ role: "body" }) === "body");
  check("unknown role defaults to body (keep-bias)", eng.normalizeRole({ role: "mystery" }) === "body");
  check("missing role defaults to body (keep-bias)", eng.normalizeRole({}) === "body");
}

// ── 2. Parsing: aliases, defaults, spans view ──
{
  const raw = JSON.stringify({
    blocks: [
      { ordinal: 0, role: "heading", label: "title", span: "The Old Man and the Sea" },
      { ordinal: 1, role: "body", span: "He was an old man." },
      { ordinal: 2, span: "Silence." }, // no role → body by keep-bias
    ],
  });
  const blocks = eng.parseDeheadrResponse(raw);
  check("parsed 3 blocks", blocks.length === 3, blocks.length);
  check("heading block kept=false", blocks[0].kept === false);
  check("body block kept=true", blocks[1].kept === true);
  check("roleless block kept (keep-bias)", blocks[2].kept === true && blocks[2].role === "body");
  check("label defaults to paragraph for body", blocks[2].label === "paragraph", blocks[2].label);
  check("spans view mirrors span", blocks[1].spans.length === 1 && blocks[1].spans[0] === "He was an old man.");
  // Alias form: {segments:[{text,...}]}
  const alias = eng.parseDeheadrResponse(JSON.stringify({ segments: [{ text: "x", role: "header" }] }));
  check("segments/text aliases + header→heading", alias.length === 1 && alias[0].role === "heading" && alias[0].span === "x");
}

// ── 3. Clean rendering: strip headings, keep body, preserve verse newlines ──
{
  const blocks = [
    { role: "heading", span: "Chapter 1\n\n" },
    { role: "body", span: "  He was an old man who fished alone.  " },
    { role: "heading", span: "\n\nII\n\n" },
    { role: "body", span: "Little Lamb who made thee\nDost thou know who made thee" },
  ];
  const clean = eng.renderClean(blocks);
  check("headings removed from clean doc", !clean.includes("Chapter 1") && !clean.includes("II"));
  check("body trimmed at ends", clean.startsWith("He was an old man") && !clean.includes("  He was"));
  check("body blocks joined by blank line", clean.includes("alone.\n\nLittle Lamb"), clean);
  check("verse internal newline preserved", clean.includes("made thee\nDost thou know"), clean);
}

// ── 4. Grounding: drifted span is snapped back to verbatim, tiling validates ──
{
  const DOC = "Chapter 1\n\nHe was an old man who fished alone in a skiff.\n\nSilence.\n";
  // Model returns a smart-quote / whitespace-drifted body span (recoverable by
  // the shared normalized snap) and correct heading + fragment spans.
  const raw = JSON.stringify({
    blocks: [
      { ordinal: 0, role: "heading", label: "title", span: "Chapter 1" },
      { ordinal: 1, role: "body", label: "paragraph", span: "He was an old man who fished alone in a skiff." },
      { ordinal: 2, role: "body", label: "paragraph", span: "Silence." },
    ],
  });
  const blocks = eng.parseDeheadrResponse(raw);
  atomizr.snapEntrySpans(DOC, blocks);
  atomizr.alignRepairSpans(DOC, blocks);
  for (const b of blocks) b.span = b.spans[0];
  const v = atomizr.validateSpanTiling(DOC, blocks.map((b) => ({ ...b, kind: b.role })));
  check("all spans verbatim after snap", blocks.every((b) => DOC.includes(b.span)), blocks.map((b) => b.span));
  check("meaningful coverage complete", v.coverageRatio === 1, v);
  const clean = eng.renderClean(blocks);
  check("one-line paragraph 'Silence.' survives (keep-bias)", clean.includes("Silence."), clean);
  check("heading 'Chapter 1' stripped", !clean.includes("Chapter 1"), clean);
}

// ── 5. File schema + validation ──
{
  const blocks = eng.parseDeheadrResponse(JSON.stringify({
    blocks: [
      { role: "heading", label: "title", span: "Title" },
      { role: "body", span: "A real paragraph." },
    ],
  }));
  const file = eng.buildDeheadrFile({
    document: "Title\n\nA real paragraph.",
    blocks,
    model: "~google/gemini-flash-latest",
    settings: { temperature: 0.2 },
    metadata: { calls: 1 },
  });
  check("schemaVersion + mode", file.schemaVersion === 1 && file.mode === "deheadr");
  check("blocks carry role/kept/span", file.blocks[0].role === "heading" && file.blocks[0].kept === false && file.blocks[1].kept === true);
  check("clean is rendered body only", file.clean === "A real paragraph.", file.clean);
  check("metadata counts", file.metadata.blockCount === 2 && file.metadata.keptCount === 1 && file.metadata.strippedCount === 1, file.metadata);
  check("valid file passes validation", eng.validateDeheadrFile(file) === true);
  check("missing document fails validation", eng.validateDeheadrFile({ blocks: [], clean: "" }) === false);
  check("missing clean fails validation", eng.validateDeheadrFile({ document: { text: "x" }, blocks: [] }) === false);
}

// ── 6. Prompt build ──
{
  const p = eng.buildDeheadrPrompt("MY DOC");
  check("default prompt injects docText", p.includes("MY DOC"));
  check("default prompt states prime directive", /when in doubt, KEEP/i.test(p));
  const custom = eng.buildDeheadrPrompt("D", "custom {{docText}} end");
  check("custom template honored", custom === "custom D end", custom);
}

if (failures) {
  console.error(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nAll deheadr engine checks passed.");
