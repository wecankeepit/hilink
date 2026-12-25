/* AUTO-SYNCED from public/prep-segment.js by sync-modules.js — DO NOT EDIT here; edit the public/ copy and re-run `node sync-modules.js`. */
"use strict";
/**
 * PrepSegment — deterministic sentence segmentation for the no-atomizr case
 * (grounding-alignment-plan.md §5). Pure harness bookkeeping: the model never
 * sees these segments; they exist so redaction can be set-removal and
 * grounding can be exact. Segments are literal substrings with offsets.
 *
 * Strategy: newlines are always boundaries (verse, headings, lists); within a
 * line, sentence boundaries via Intl.Segmenter (regex fallback). Trivially
 * short fragments merge into the previous segment so verse refrains and
 * stray punctuation don't become hundred-segment inventories.
 *
 * Pure functions; no DOM. Browser (window.PrepSegment) + node.
 */
const PrepSegment = (() => {
  const MIN_CHARS = 20; // fragments shorter than this merge into a neighbor

  function sentenceSpansInLine(line) {
    // Returns [start, end) offsets WITHIN the line.
    if (typeof Intl !== "undefined" && Intl.Segmenter) {
      const seg = new Intl.Segmenter("en", { granularity: "sentence" });
      const out = [];
      for (const s of seg.segment(line)) out.push([s.index, s.index + s.segment.length]);
      return out.length ? out : [[0, line.length]];
    }
    // Fallback: split after terminal punctuation followed by whitespace.
    const out = [];
    let start = 0;
    const re = /[.!?]["')\]]?\s+/g;
    let m;
    while ((m = re.exec(line)) !== null) {
      out.push([start, m.index + m[0].length]);
      start = m.index + m[0].length;
    }
    if (start < line.length) out.push([start, line.length]);
    return out.length ? out : [[0, line.length]];
  }

  /** Segment text → [{ id, start, end, text }], tiling the trimmed content. */
  function segment(text) {
    const s = String(text == null ? "" : text);
    const raw = [];
    let lineStart = 0;
    for (let i = 0; i <= s.length; i++) {
      if (i === s.length || s[i] === "\n") {
        const line = s.slice(lineStart, i);
        if (line.trim()) {
          for (const [a, b] of sentenceSpansInLine(line)) {
            const st = lineStart + a, en = lineStart + b;
            if (s.slice(st, en).trim()) raw.push({ start: st, end: en });
          }
        }
        lineStart = i + 1;
      }
    }
    // Merge short fragments into the previous segment (or the next, if first).
    const merged = [];
    for (const r of raw) {
      const len = s.slice(r.start, r.end).trim().length;
      if (merged.length && (len < MIN_CHARS
          || s.slice(merged[merged.length - 1].start, merged[merged.length - 1].end).trim().length < MIN_CHARS)) {
        merged[merged.length - 1].end = r.end;
      } else {
        merged.push({ start: r.start, end: r.end });
      }
    }
    return merged.map((r, id) => ({ id, start: r.start, end: r.end, text: s.slice(r.start, r.end) }));
  }

  return { segment };
})();

if (typeof module !== "undefined" && module.exports) module.exports = PrepSegment;
if (typeof window !== "undefined") window.PrepSegment = PrepSegment;
