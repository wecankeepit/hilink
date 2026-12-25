/* AUTO-SYNCED from public/prep-redact.js by sync-modules.js — DO NOT EDIT here; edit the public/ copy and re-run `node sync-modules.js`. */
"use strict";
/**
 * PrepRedact — whitespace-tolerant verbatim redaction, shared across modules.
 *
 * `applyRedaction(text, segments)` replaces each segment (matched on a
 * whitespace-normalized basis, so the segment need not match the source's exact
 * spacing) with "..." in the original text, preserving everything else. This is
 * the pure span-surgery that vennr/contrastr have used for the loop's redacted
 * view; testr reuses it to hole out one excerpt from a held-out document.
 *
 * Extracted here so neither engine imports the other and testr-core can use it
 * directly. Canonical home: public/prep-redact.js; synced into functions/ by
 * sync-modules.js (guarded by test_module_sync.js). Browser + node.
 *
 * Pure functions; no DOM, no app state.
 */
const PrepRedact = (() => {
  // Replace each segment (whitespace-normalized match) with `marker` in `text`.
  // Segments that don't occur are skipped. Returns the redacted text. Identical
  // behavior to the former vennr-engine/contrastr-engine copies (marker "...").
  function applyRedaction(text, segments, marker) {
    const m = marker == null ? "..." : marker;
    for (const seg of (segments || [])) {
      const normSeg = String(seg).replace(/\s+/g, " ").trim();
      if (!normSeg) continue;
      const normText = text.replace(/\s+/g, " ");
      const idx = normText.indexOf(normSeg);
      if (idx === -1) continue;

      let origStart = -1, origEnd = -1;
      let ni = 0;
      for (let oi = 0; oi < text.length && ni <= idx + normSeg.length; oi++) {
        if (ni === idx && origStart === -1) origStart = oi;
        if (ni === idx + normSeg.length) { origEnd = oi; break; }
        if (/\s/.test(text[oi])) {
          if (ni < normText.length && normText[ni] === " ") ni++;
          while (oi + 1 < text.length && /\s/.test(text[oi + 1])) oi++;
        } else {
          ni++;
        }
      }
      if (origEnd === -1) origEnd = text.length;
      if (origStart !== -1) {
        text = text.substring(0, origStart) + m + text.substring(origEnd);
      }
    }
    return text;
  }

  // Whitespace-insensitive "does `needle` appear verbatim in `haystack`?" — the
  // leakage guard testr uses to assert a redacted span doesn't survive in the
  // assembled prompt. Empty needle → false (nothing to leak).
  function containsNormalized(haystack, needle) {
    const n = String(needle == null ? "" : needle).replace(/\s+/g, " ").trim();
    if (!n) return false;
    return String(haystack == null ? "" : haystack).replace(/\s+/g, " ").indexOf(n) !== -1;
  }

  return { applyRedaction, containsNormalized };
})();

if (typeof module !== "undefined" && module.exports) module.exports = PrepRedact;
if (typeof window !== "undefined") window.PrepRedact = PrepRedact;
