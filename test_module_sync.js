"use strict";
// Guards the public/ → functions/ single-source invariant for shared modules
// (grounding-alignment-plan.md §6 / Phase A). Fails if a functions/ copy has
// drifted from its canonical public/ source; run `node sync-modules.js` to fix.
const fs = require("fs");
const path = require("path");
const { MODULES, expected } = require("./sync-modules.js");

let failures = 0;
for (const name of MODULES) {
  const file = path.join(__dirname, "functions", `${name}.js`);
  const actual = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  if (actual === expected(name)) {
    console.log(`  ok  functions/${name}.js in sync with public/${name}.js`);
  } else {
    failures++;
    console.error(`FAIL  functions/${name}.js drifted — run \`node sync-modules.js\``);
  }
}

if (failures) { console.error(`\n${failures} module(s) out of sync`); process.exit(1); }
console.log("\nAll shared modules in sync.");
