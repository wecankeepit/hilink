"use strict";
/**
 * Treemappr — pure geometry for the treemappr module.
 *
 * Two independent layers, no DOM and no app state:
 *
 *   1. squarify(values, rect)  — a squarified treemap (Bruls et al.) that
 *      splits a rectangle into tiles whose AREAS are proportional to `values`.
 *      Used for the top level: one tile per visible checkbox item (sized by the
 *      characters it highlights) plus one "unhighlighted remainder" tile.
 *
 *   2. bandRects(rect, bands, union)  — lays the model's k-way region
 *      decomposition out as contiguous bands along a tile's longer axis. Each
 *      band carries the set of documents that express that region (1 member =
 *      unique, ≥2 = shared agreement) and is sized by its character mass. The
 *      app blends each band's color from its covering set, Venn-style.
 *
 * Browser (window.Treemappr) + node (module.exports).
 */
const Treemappr = (() => {
  // ── Squarified treemap ────────────────────────────────────────────────
  // Returns one {x,y,w,h} per input value, in the SAME order as `values`
  // (zero / negative values yield a zero-area rect). Tiles tile `rect` exactly.
  function squarify(values, rect) {
    const n = values.length;
    const out = new Array(n);
    for (let k = 0; k < n; k++) out[k] = { x: rect.x, y: rect.y, w: 0, h: 0 };
    const total = values.reduce((s, v) => s + (v > 0 ? v : 0), 0);
    if (total <= 0 || rect.w <= 0 || rect.h <= 0) return out;

    const area = rect.w * rect.h;
    const nodes = values
      .map((v, i) => ({ i, a: (v > 0 ? v : 0) * area / total }))
      .filter((d) => d.a > 0)
      .sort((p, q) => q.a - p.a);

    let free = { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
    let i = 0;
    while (i < nodes.length) {
      const side = Math.min(free.w, free.h);
      const row = [nodes[i]];
      let rowSum = nodes[i].a;
      let j = i + 1;
      while (j < nodes.length) {
        const candidate = rowSum + nodes[j].a;
        if (worstRatio(row, rowSum, side) >= worstRatio(row.concat(nodes[j]), candidate, side)) {
          row.push(nodes[j]);
          rowSum = candidate;
          j++;
        } else break;
      }
      layoutRow(row, rowSum, free, out);
      if (free.w >= free.h) {
        const rowW = rowSum / free.h;
        free = { x: free.x + rowW, y: free.y, w: Math.max(0, free.w - rowW), h: free.h };
      } else {
        const rowH = rowSum / free.w;
        free = { x: free.x, y: free.y + rowH, w: free.w, h: Math.max(0, free.h - rowH) };
      }
      i = j;
    }
    return out;
  }

  function worstRatio(row, sum, side) {
    if (sum <= 0 || side <= 0) return Infinity;
    const s2 = side * side;
    const sum2 = sum * sum;
    let rmax = 0;
    let rmin = Infinity;
    for (const d of row) {
      if (d.a > rmax) rmax = d.a;
      if (d.a < rmin) rmin = d.a;
    }
    return Math.max((s2 * rmax) / sum2, sum2 / (s2 * rmin));
  }

  function layoutRow(row, sum, free, out) {
    if (sum <= 0) return;
    if (free.w >= free.h) {
      // Row is a column on the left edge; its width is fixed, tiles stack vertically.
      const rowW = sum / free.h;
      let y = free.y;
      for (const d of row) {
        const h = d.a / rowW;
        out[d.i] = { x: free.x, y, w: rowW, h };
        y += h;
      }
    } else {
      // Row is a band across the top; its height is fixed, tiles run horizontally.
      const rowH = sum / free.w;
      let x = free.x;
      for (const d of row) {
        const w = d.a / rowH;
        out[d.i] = { x, y: free.y, w, h: rowH };
        x += w;
      }
    }
  }

  // ── Per-partition region bands ────────────────────────────────────────
  /**
   * Lay region bands contiguously along `rect`'s longer axis, each spanning the
   * full short axis. `bands` is the app's k-way decomposition — each carries a
   * `len` (character mass) and the `docs` that express it. Returns
   * [{ docs:[index,…], len, rect:{x,y,w,h} }] in band order.
   */
  function bandRects(rect, bands, union) {
    const out = [];
    if (!(union > 0) || rect.w <= 0 || rect.h <= 0) return out;
    const horizontal = rect.w >= rect.h;
    const L = horizontal ? rect.w : rect.h;
    const seg = (start, len) => horizontal
      ? { x: rect.x + start, y: rect.y, w: len, h: rect.h }
      : { x: rect.x, y: rect.y + start, w: rect.w, h: len };
    let o = 0;
    for (const band of bands) {
      const len = (band.len / union) * L;
      out.push({ docs: band.docs, len: band.len, rect: seg(o, len) });
      o += len;
    }
    return out;
  }

  return { squarify, bandRects };
})();

if (typeof module !== "undefined" && module.exports) module.exports = Treemappr;
if (typeof window !== "undefined") window.Treemappr = Treemappr;
