/**
 * cleanr v2 — span → {page, bbox} mapper (Module 2).
 *
 * Given a coordinate spine from the extractor (`/spine`: reading-order `text`
 * plus `tokens[]`, each carrying page/bbox and char offsets into `text`), map any
 * VERBATIM cleaned span back to its source region(s). Because cleanr's main flow
 * is delete + reorder only — never reworded — every cleaned span is a verbatim
 * substring of the spine text, so it covers a contiguous run of tokens whose
 * bounding boxes give exact page + bbox traceability. See cleanr-v2-plan.md.
 *
 * No DOM, no network. Pure functions.
 */

/**
 * Prepare a spine for fast lookup: validate shape and cache a sorted array of
 * token start offsets for binary search.
 * @param {{text:string, tokens:Array}} spine
 */
function prepareSpine(spine) {
  const text = (spine && spine.text) || "";
  const tokens = (spine && Array.isArray(spine.tokens)) ? spine.tokens : [];
  const starts = new Array(tokens.length);
  for (let i = 0; i < tokens.length; i++) starts[i] = tokens[i].start;
  return { text, tokens, starts, _consumed: new Uint8Array(text.length) };
}

// First token index whose end > pos (binary search on start, then step back one
// to catch a token straddling pos). Tokens are non-overlapping and sorted.
function firstTokenFrom(spine, pos) {
  const { starts } = spine;
  let lo = 0, hi = starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] < pos) lo = mid + 1; else hi = mid;
  }
  // lo = first token with start >= pos; the token before it may still cover pos
  let i = lo > 0 ? lo - 1 : 0;
  while (i < spine.tokens.length && spine.tokens[i].end <= pos) i++;
  return i;
}

// Tokens overlapping [lo, hi). Returns the token objects.
function coveringTokens(spine, lo, hi) {
  const out = [];
  for (let i = firstTokenFrom(spine, lo); i < spine.tokens.length; i++) {
    const tk = spine.tokens[i];
    if (tk.start >= hi) break;
    if (tk.end > lo) out.push(tk);
  }
  return out;
}

// Group covering tokens into one region per page (union of bboxes).
function tokensToRegions(tokens) {
  const byPage = new Map();
  for (const tk of tokens) {
    const b = tk.bbox || [0, 0, 0, 0];
    let r = byPage.get(tk.page);
    if (!r) { r = { page: tk.page, bbox: [b[0], b[1], b[2], b[3]], nWords: 0 }; byPage.set(tk.page, r); }
    r.bbox[0] = Math.min(r.bbox[0], b[0]);
    r.bbox[1] = Math.min(r.bbox[1], b[1]);
    r.bbox[2] = Math.max(r.bbox[2], b[2]);
    r.bbox[3] = Math.max(r.bbox[3], b[3]);
    r.nWords++;
  }
  const round = (n) => Math.round(n * 100) / 100;
  return [...byPage.values()].sort((a, b) => a.page - b.page)
    .map((r) => ({ page: r.page, bbox: r.bbox.map(round), nWords: r.nWords }));
}

/**
 * Locate one verbatim span in the spine, preferring the first occurrence not yet
 * consumed (so repeated phrases map to distinct source locations under ordered
 * consumption, and reordering is tolerated — match is by content, not position).
 * Marks the chosen range consumed.
 * @returns {{found:boolean, charRange?:[number,number], page?:number, bbox?:number[], regions?:Array}}
 */
function mapSpan(spine, span) {
  const s = (span || "").trim();
  if (!s) return { found: false };
  const { text, _consumed } = spine;
  let from = 0, pos, firstHit = -1;
  while ((pos = text.indexOf(s, from)) !== -1) {
    if (firstHit === -1) firstHit = pos;
    let consumed = true;
    for (let k = pos; k < pos + s.length; k++) { if (!_consumed[k]) { consumed = false; break; } }
    if (!consumed) break; // first not-fully-consumed occurrence
    from = pos + 1;
  }
  if (pos === -1) {
    if (firstHit === -1) return { found: false };
    pos = firstHit; // all occurrences consumed; fall back to first
  }
  const lo = pos, hi = pos + s.length;
  for (let k = lo; k < hi; k++) _consumed[k] = 1;
  const regions = tokensToRegions(coveringTokens(spine, lo, hi));
  const primary = regions[0] || null;
  return {
    found: true,
    charRange: [lo, hi],
    page: primary ? primary.page : null,
    bbox: primary ? primary.bbox : null,
    regions,
  };
}

/**
 * Map an ordered list of verbatim spans to source regions. Returns one result
 * per input span (same order). Spans that aren't verbatim substrings of the
 * spine come back { found:false } (no coordinates) rather than throwing.
 * @param {{text:string, tokens:Array}} spineRaw
 * @param {string[]} spans
 */
function mapSpans(spineRaw, spans) {
  const spine = prepareSpine(spineRaw);
  return (spans || []).map((sp) => mapSpan(spine, sp));
}

/**
 * Find the character position of a marker WITHIN a containing span's source
 * (for meta "where in the paragraph the reference occurs"). Returns the offset
 * of `marker` inside `containerText`, or -1.
 */
function positionInSpan(containerText, marker) {
  if (!containerText || marker == null) return -1;
  return containerText.indexOf(String(marker));
}

module.exports = {
  prepareSpine,
  coveringTokens,
  tokensToRegions,
  mapSpan,
  mapSpans,
  positionInSpan,
};
