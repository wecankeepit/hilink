/* AUTO-SYNCED from public/prep-pending.js by sync-modules.js — DO NOT EDIT here; edit the public/ copy and re-run `node sync-modules.js`. */
"use strict";
/**
 * PrepPending — the sparse-loop pending set (grounding-alignment-plan §3, Phase E).
 *
 * vennr / contrastr run a loop: show the docs, the model selects the next
 * concept's verbatim text, that text is "accounted for", repeat until nothing
 * notable remains. The accounting was string surgery (`normText.indexOf` →
 * splice "..."), which is brittle (a near-miss fails to redact, so the model
 * re-selects, and the run leaned on a surface-key dedup + a no-progress guard to
 * stop). This module replaces that with the §3 law:
 *
 *   - The document is an ordered inventory of segments (prep-segment).
 *   - A pending Set holds the ids not yet accounted for.
 *   - The model's verbatim selections are located by the matcher
 *     (prep-align, spanning:false) and the matched segments are REMOVED from
 *     pending — set arithmetic, not string surgery.
 *   - The redacted view shown to the model is rendered from pending (accounted
 *     runs collapse to "..."), so the model always sees an accurate state.
 *
 * Termination is then by consumption: a round that removes no segment has
 * converged; an empty pending set is full coverage. No surface dedup, no
 * no-progress counter.
 *
 * Pure functions; depends on PrepSegment + PrepAlign. Browser + node.
 */
const PrepPending = (() => {
  const PS = (typeof PrepSegment !== "undefined") ? PrepSegment
    : (typeof require === "function" ? require("./prep-segment.js") : null);
  const PA = (typeof PrepAlign !== "undefined") ? PrepAlign
    : (typeof require === "function" ? require("./prep-align.js") : null);

  function toArr(v) { return Array.isArray(v) ? v : (v == null || v === "" ? [] : [v]); }

  /** Ordered segment inventory of a document → [{ id, start, end, text }]. */
  function inventory(text) { return PS ? PS.segment(text) : []; }

  /** All ids pending (a fresh run). */
  function fullPending(segs) { return new Set((segs || []).map((s) => s.id)); }

  /**
   * Render the document as the model should see it now. Two modes via `opts`:
   *
   *   - shrink (default): runs of accounted segments collapse to a marker
   *     (default "..."), so the visible payload shrinks across rounds. Cheaper,
   *     but later rounds lose the holistic context that defines importance.
   *
   *   - keep (`opts.keep`): the full document is preserved; each CONTIGUOUS run
   *     of accounted segments is wrapped in a single <redacted>…original text…
   *     </redacted>. Because this view is rebuilt statelessly from `pending`
   *     every round, adjacent accounted spans always coalesce into one tag pair
   *     — no nested or adjacent duplicate tags accumulate, and the tag count is
   *     exactly the number of accounted runs (the minimum without hiding the
   *     pending text between them).
   *
   * `opts` may be a string (legacy: the shrink marker) or { keep, marker }.
   */
  function render(text, segs, pending, opts) {
    const o = (typeof opts === "string") ? { marker: opts } : (opts || {});
    const keep = !!o.keep;
    const mark = (o.marker == null || o.marker === "") ? "..." : String(o.marker);
    text = String(text == null ? "" : text);
    if (!segs || !segs.length) return text;
    let out = text.slice(0, segs[0].start);
    let runStart = -1;   // char offset where the current accounted run began
    let dropped = false; // shrink: an accounted run is open
    for (let i = 0; i < segs.length; i++) {
      const end = (i + 1 < segs.length) ? segs[i + 1].start : text.length;
      if (pending.has(segs[i].id)) {
        if (keep) {
          if (runStart !== -1) { out += "<redacted>" + text.slice(runStart, segs[i].start) + "</redacted>"; runStart = -1; }
        } else if (dropped) {
          out += mark + " "; dropped = false;
        }
        out += text.slice(segs[i].start, end);
      } else {
        if (keep) { if (runStart === -1) runStart = segs[i].start; }
        else dropped = true;
      }
    }
    if (keep) { if (runStart !== -1) out += "<redacted>" + text.slice(runStart, text.length) + "</redacted>"; }
    else if (dropped) out += mark;
    return out;
  }

  /**
   * Locate the model's verbatim `quotes` among the still-pending segments and
   * remove the matched segments from `pending` (mutates). Returns the consumed
   * ids and the matcher residual. spanning:false → only what the model actually
   * selected is consumed; a multi-sentence quote consumes every segment it
   * covers.
   */
  function consume(quotes, segs, pending) {
    const inv = [];
    for (const s of segs) if (pending.has(s.id)) inv.push({ id: s.id, text: s.text });
    if (!inv.length || !PA || !PA.match) return { consumed: [], residual: null };
    const res = PA.match({ sel: toArr(quotes) }, inv, { spanning: false });
    const consumed = [];
    for (const u of inv) {
      if (res.assignment[u.id] === "sel") { pending.delete(u.id); consumed.push(u.id); }
    }
    return { consumed, residual: res.residuals };
  }

  /**
   * Non-mutating compliance check. For each quote, report whether it matches
   * still-PENDING text and/or already-accounted (REDACTED) text. A re-selection
   * VIOLATION is a quote that hits redacted text but has no pending occurrence
   * (hitsRedacted && !hitsPending) — i.e. the model re-quoted text that is
   * already taken. This correctly EXCLUDES legitimate repeats (identical text
   * appearing twice): those still have a pending occurrence, so hitsPending is
   * true and they are not flagged. Returns [{ quote, hitsPending, hitsRedacted,
   * violation }] in input order.
   */
  function classify(quotes, segs, pending) {
    const pendInv = [], redInv = [];
    for (const s of segs) (pending.has(s.id) ? pendInv : redInv).push({ id: s.id, text: s.text });
    const hits = (q, inv) => {
      if (!inv.length || !PA || !PA.match) return false;
      const res = PA.match({ sel: [q] }, inv, { spanning: false });
      return Object.values(res.assignment).some((v) => v === "sel");
    };
    return toArr(quotes).map((q) => {
      const hitsPending = hits(q, pendInv);
      const hitsRedacted = !hitsPending && hits(q, redInv);
      return { quote: q, hitsPending, hitsRedacted, violation: hitsRedacted && !hitsPending };
    });
  }

  return { inventory, fullPending, render, consume, classify };
})();

if (typeof module !== "undefined" && module.exports) module.exports = PrepPending;
if (typeof window !== "undefined") window.PrepPending = PrepPending;
