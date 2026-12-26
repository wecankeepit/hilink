"use strict";
/**
 * Single-source sync for modules shared by the browser app (public/) and the
 * Cloud Functions backend (functions/). functions/ cannot import across that
 * boundary at deploy time, so each shared module is copied verbatim from its
 * canonical home in public/ into functions/, prefixed with a generated banner.
 *
 * Edit only the public/ copy, then run `node sync-modules.js`.
 * `node test_module_sync.js` fails if the two ever drift (grounding plan §6).
 */
const fs = require("fs");
const path = require("path");

const MODULES = ["prep-align", "prep-segment", "questionr-partition", "prep-fallback", "prep-pending", "prep-redact", "treemappr-ssi", "testr-core", "factcheckr-core", "tab-order"];

const banner = (name) =>
  `/* AUTO-SYNCED from public/${name}.js by sync-modules.js — DO NOT EDIT here; ` +
  `edit the public/ copy and re-run \`node sync-modules.js\`. */\n`;

// The exact bytes functions/<name>.js must contain to be in sync.
function expected(name) {
  const src = fs.readFileSync(path.join(__dirname, "public", `${name}.js`), "utf8");
  return banner(name) + src;
}

if (require.main === module) {
  for (const name of MODULES) {
    fs.writeFileSync(path.join(__dirname, "functions", `${name}.js`), expected(name));
    console.log(`synced functions/${name}.js`);
  }
}

module.exports = { MODULES, expected };
