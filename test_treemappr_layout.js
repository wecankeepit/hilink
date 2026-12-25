"use strict";
// Tests for public/treemappr-layout.js — the pure geometry of treemappr:
// the squarified treemap tiling and the per-partition region-band layout
// (bands sized by character mass, carrying the documents that express them).
const TM = require("./public/treemappr-layout.js");

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ok  ${name}`); return; }
  failures++;
  console.error(`FAIL  ${name}${detail !== undefined ? `\n      ${JSON.stringify(detail)}` : ""}`);
}
function approx(a, b, eps) { return Math.abs(a - b) <= (eps == null ? 1e-6 : eps); }
function areaOf(r) { return r.w * r.h; }

// ── squarify ──────────────────────────────────────────────────────────────
{
  const rect = { x: 0, y: 0, w: 100, h: 100 };
  const vals = [50, 30, 20];
  const rects = TM.squarify(vals, rect);
  check("squarify: one rect per value", rects.length === 3);

  const totalArea = rects.reduce((s, r) => s + areaOf(r), 0);
  check("squarify: tiles fill the rectangle", approx(totalArea, 100 * 100, 1e-3), totalArea);

  const total = vals.reduce((a, b) => a + b, 0);
  const ok = rects.every((r, i) => approx(areaOf(r), (vals[i] / total) * 10000, 1));
  check("squarify: tile area proportional to value", ok, rects.map(areaOf));

  // Tiles stay within bounds.
  const inBounds = rects.every((r) => r.x >= -1e-6 && r.y >= -1e-6 && r.x + r.w <= 100 + 1e-6 && r.y + r.h <= 100 + 1e-6);
  check("squarify: tiles stay within the rect", inBounds, rects);

  // Zero / empty handling.
  const z = TM.squarify([0, 0], rect);
  check("squarify: all-zero values -> zero-area tiles", z.every((r) => areaOf(r) === 0), z);
  check("squarify: a zero value yields a zero-area tile",
    areaOf(TM.squarify([10, 0], rect)[1]) === 0);
}

// ── bandRects ───────────────────────────────────────────────────────────────
{
  // Three regions: A-only, A∩B (shared), B-only, in character mass.
  const bands = [
    { docs: [0], len: 30 },
    { docs: [0, 1], len: 50 },
    { docs: [1], len: 20 },
  ];
  const union = bands.reduce((s, b) => s + b.len, 0); // 100

  const rect = { x: 10, y: 5, w: 200, h: 50 }; // wide -> horizontal axis
  const out = TM.bandRects(rect, bands, union);
  check("bandRects: one rect per band", out.length === 3);
  check("bandRects: bands span the full short axis", out.every((b) => approx(b.rect.h, 50)), out);
  check("bandRects: carries the covering doc set", out[1].docs.length === 2 && out[1].docs[0] === 0 && out[1].docs[1] === 1, out[1]);

  const filled = out.reduce((s, b) => s + areaOf(b.rect), 0);
  check("bandRects: bands tile the whole tile", approx(filled, 200 * 50, 1e-3), filled);

  // Mass-proportional widths: shared band is half the union, so half the width.
  check("bandRects: width proportional to mass", approx(out[1].rect.w, 100), out[1].rect.w);

  // Bands lie contiguously left-to-right, in order, within bounds.
  const contiguous = approx(out[0].rect.x, 10) &&
    approx(out[1].rect.x, out[0].rect.x + out[0].rect.w) &&
    approx(out[2].rect.x, out[1].rect.x + out[1].rect.w) &&
    approx(out[2].rect.x + out[2].rect.w, 210);
  check("bandRects: bands are contiguous and in order", contiguous, out.map((b) => b.rect));

  // Vertical tile -> bands map onto the y axis.
  const tall = TM.bandRects({ x: 0, y: 0, w: 40, h: 300 }, bands, union);
  check("bandRects: tall tile maps onto y axis", tall.every((b) => approx(b.rect.w, 40)), tall);

  // Degenerate inputs -> no bands.
  check("bandRects: zero union -> no bands", TM.bandRects(rect, bands, 0).length === 0);
  check("bandRects: empty band list -> no bands", TM.bandRects(rect, [], 0).length === 0);
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log("\nAll treemappr-layout tests passed.");
