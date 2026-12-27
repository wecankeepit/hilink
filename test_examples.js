"use strict";
/* The worked examples in public/examples/: up to date with their script, and
 * every passage they quote is in the document it is quoted from. */
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const DependrCore = require("./public/dependr-core.js");
const TransformrCore = require("./public/transformr-core.js");

const DIR = path.join(__dirname, "public", "examples");
const read = (name) => JSON.parse(fs.readFileSync(path.join(DIR, `${name}.json`), "utf8"));
const flat = (s) => s.replace(/\s+/g, " ").trim();
const has = (text, passage) =>
  assert(passage && flat(text).includes(flat(passage)), `not in its document: ${passage}`);

// Every file is what scripts/build-examples.js writes.
{
  const before = Object.fromEntries(fs.readdirSync(DIR).map((f) => [f, fs.readFileSync(path.join(DIR, f), "utf8")]));
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "hilink-examples-"));
  for (const dir of ["scripts", "functions", "public"]) fs.mkdirSync(path.join(copy, dir));
  fs.mkdirSync(path.join(copy, "public", "examples"));
  for (const f of ["scripts/build-examples.js", "public/dependr-core.js", "public/default-example.contrastr"]) {
    fs.copyFileSync(path.join(__dirname, f), path.join(copy, f));
  }
  for (const f of fs.readdirSync(path.join(__dirname, "functions")).filter((f) => f.endsWith(".js"))) {
    fs.copyFileSync(path.join(__dirname, "functions", f), path.join(copy, "functions", f));
  }
  fs.cpSync(path.join(__dirname, "functions", "wikiware"), path.join(copy, "functions", "wikiware"), { recursive: true });
  fs.symlinkSync(path.join(__dirname, "functions", "node_modules"), path.join(copy, "functions", "node_modules"));
  execFileSync("node", [path.join(copy, "scripts", "build-examples.js")]);
  for (const f of fs.readdirSync(path.join(copy, "public", "examples"))) {
    assert.strictEqual(before[f], fs.readFileSync(path.join(copy, "public", "examples", f), "utf8"),
      `${f} is out of date: node scripts/build-examples.js`);
  }
  fs.rmSync(copy, { recursive: true });
}

for (const name of ["vennr", "questionr"]) {
  const d = read(name);
  const text = Object.fromEntries(d.documents.map((x) => [x.label, x.text]));
  for (const r of d.results || Object.values(d.nodes)) {
    assert.deepStrictEqual(Object.keys(r.selections), r.documents);
    for (const [label, list] of Object.entries(r.selections)) list.forEach((s) => has(text[label], s));
  }
}
{
  const { nodes } = read("questionr");
  for (const n of Object.values(nodes)) for (const c of n.children) assert.strictEqual(nodes[c].parentId, n.id);
}
{
  const d = read("hilink");
  for (const h of d.hilinks) {
    h.a.forEach((s) => has(d.documents[0].text, s));
    h.b.forEach((s) => has(d.documents[1].text, s));
  }
}
{
  const d = read("atomizr");
  d.atoms.forEach((a) => a.spans.forEach((s) => has(d.document.text, s)));
  let below = d.atoms.length;
  for (const level of d.levels) {   // each level uses everything below it, once
    assert.deepStrictEqual(level.flatMap((l) => l.sources), [...Array(below).keys()]);
    below = level.length;
  }
}
{
  const d = read("dependr");
  assert.strictEqual(d.schemaVersion, DependrCore.DEPENDR_SCHEMA_VERSION);
  assert(JSON.stringify(d).includes("self-evident"));
}
{
  const d = read("deheadr");
  assert.strictEqual(d.blocks.map((b) => b.span).join(""), d.document.text);
  assert(!/CHAP|SPECIES\n/.test(d.clean));
}
{
  const d = read("factcheckr");
  d.steps.forEach((s) => s.selections.forEach((x) => has(d.documents[0].text, x)));
  assert.strictEqual(d.steps.filter((s) => s.verdict === "error").length, d.summary.errorsTotal);
}
{
  const d = read("cleanr");
  d.main.forEach((r, i) => {
    assert.strictEqual(d.rawText.slice(...r.spineRange), r.text);
    assert(!r.text.includes("\n"));
    const printed = d.txtText.slice(...d.txtRuns[i].txtRange);
    assert.strictEqual(flat(printed.replace(/-\n/g, "")), r.text);
  });
  assert.strictEqual(d.meta.length, d.anchors.length);
}
{
  const d = read("transformr");
  assert.deepStrictEqual(TransformrCore.validateTransformrFile(d), { ok: true, errors: [], warnings: [] });
  for (const p of d.models[0].pts) assert.strictEqual(d.text.slice(p[0], p[1]), p[4]);
}
console.log("test_examples: ok");
