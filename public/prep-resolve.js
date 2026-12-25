"use strict";
/**
 * PrepResolve — map analysis-layer selections back to grounding text.
 *
 * When vennr/contrastr/questionr run on a pre-processed surface (atomizr
 * sentences, optionally chained after cleanr), the model's selections quote
 * that surface. The displayed document, however, is the grounding text the
 * user supplied. This module resolves a surface quote to the verbatim ground
 * spans of the atoms it overlaps (snap-to-atom granularity), so highlights
 * always land on the grounding text.
 *
 * Pure functions; no DOM. Loaded by the GUI (window.PrepResolve) and
 * require()-able from node for tests.
 */
const PrepResolve = (() => {
  const norm = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  const spanText = (s) => (typeof s === "string" ? s : (s && s.text) || "");
  // Monotone-alignment fallback (grounding-alignment-plan §4.2); loaded as
  // window.PrepAlign in the browser, required directly under node.
  const PA = (typeof PrepAlign !== "undefined") ? PrepAlign
    : (typeof require === "function" ? require("./prep-align.js") : null);

  // Normalized surface (atom sentences joined by " ") + per-atom bounds,
  // computed once per prep object and cached on it.
  function surfaceIndex(prep) {
    if (prep._idx) return prep._idx;
    const bounds = [];
    const parts = [];
    let off = 0;
    for (const a of prep.atoms || []) {
      const s = norm(a.sentence);
      bounds.push({ start: off, end: off + s.length });
      parts.push(s);
      off += s.length + 1; // the joining " "
    }
    prep._idx = { normSurface: parts.join(" "), bounds };
    return prep._idx;
  }

  function findNorm(haystack, needle) {
    if (!needle) return -1;
    let i = haystack.indexOf(needle);
    if (i === -1) i = haystack.toLowerCase().indexOf(needle.toLowerCase());
    return i;
  }

  // Indices of the atoms whose bounds overlap one selection's matched range,
  // or null when the selection is not a quote of the surface.
  function atomsForSeg(prep, seg) {
    const { normSurface, bounds } = surfaceIndex(prep);
    const q = norm(seg);
    const at = findNorm(normSurface, q);
    if (at !== -1) {
      const end = at + q.length;
      const hit = [];
      for (let i = 0; i < bounds.length; i++) {
        if (bounds[i].start < end && bounds[i].end > at) hit.push(i);
      }
      return hit;
    }
    // Whole-quote match failed (models occasionally corrupt a word mid-way
    // through a long "verbatim" selection): locate the quote as a window
    // over the sentence inventory by monotone alignment
    // (grounding-alignment-plan §4.2). Corruption costs a few edits locally;
    // the window — including the corrupted sentence's own atom — survives.
    // An alignment no better than noise returns null so true paraphrases
    // still pass through to the caller's direct matching.
    if (PA) {
      const r = PA.alignWindow(seg, (prep.atoms || []).map((a) => a.sentence));
      if (r.segmentIds.length && r.editDensity < 0.8) return r.segmentIds;
      return null;
    }
    // Last resort when PrepAlign isn't loaded: per-atom containment.
    const ql = q.toLowerCase();
    const hit = [];
    for (let i = 0; i < (prep.atoms || []).length; i++) {
      const s = norm(prep.atoms[i].sentence);
      if (s.length >= 20 && ql.indexOf(s.toLowerCase()) !== -1) hit.push(i);
    }
    return hit.length ? hit : null;
  }

  /**
   * Map selections (surface quotes) to ground-span queries: the verbatim
   * spans of every atom the selections overlap, deduped, in document order.
   * Selections that aren't surface quotes pass through unchanged so the
   * caller's direct matching can still try them against the ground text.
   */
  function resolveSelections(prep, segs) {
    if (!prep || !prep.atoms || !prep.atoms.length) return segs || [];
    const picked = new Set();
    const passthrough = [];
    for (const seg of segs || []) {
      const hit = atomsForSeg(prep, seg);
      if (hit === null) { passthrough.push(seg); continue; }
      for (const i of hit) picked.add(i);
    }
    const out = [];
    const seen = new Set();
    for (const i of [...picked].sort((a, b) => a - b)) {
      const spans = prep.atoms[i].spans || [];
      for (const s of spans) {
        const t = spanText(s);
        // Dedup by NORMALIZED text: two atoms can anchor the same repeated
        // ground text (a refrain) with only whitespace differences, and the
        // highlighter already matches every occurrence of one query —
        // emitting both would nest marks and darken the highlight.
        const k = norm(t);
        if (t && !seen.has(k)) { seen.add(k); out.push(t); }
      }
      // An atom that captured no span still owns ground text in spirit; fall
      // back to its sentence so the highlight degrades to a direct attempt.
      if (!spans.length) out.push(prep.atoms[i].sentence);
    }
    return out.concat(passthrough);
  }

  /** Normalized char count of the ground text the selections resolve to. */
  function coveredChars(prep, segs) {
    if (!prep || !prep.atoms || !prep.atoms.length) {
      return (segs || []).reduce((n, s) => n + norm(s).length, 0);
    }
    const picked = new Set();
    let n = 0;
    for (const seg of segs || []) {
      const hit = atomsForSeg(prep, seg);
      if (hit === null) { n += norm(seg).length; continue; }
      for (const i of hit) picked.add(i);
    }
    for (const i of picked) {
      const spans = prep.atoms[i].spans || [];
      if (spans.length) for (const s of spans) n += norm(spanText(s)).length;
      else n += norm(prep.atoms[i].sentence).length;
    }
    return n;
  }

  return { norm, resolveSelections, coveredChars };
})();

if (typeof module !== "undefined" && module.exports) module.exports = PrepResolve;
if (typeof window !== "undefined") window.PrepResolve = PrepResolve;
