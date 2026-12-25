"use strict";
// cleanr v4 — pdf.txt -> pdf.md LINEARIZATION (deterministic core).
//
// Resolves the citation indirection a print reader would have to chase: each
// anchor (superscript number / "see ref. N") is matched to its full reference
// entry, which is spliced INLINE at the citation point; "ibid"/"Id." resolve to
// the antecedent citation; the original reference-list / footnote blocks are
// removed from the flow. Output: pdf.md text + a provenance map so pdf.txt
// coordinates survive the reordering. Pure functions (browser + node).
//
// See cleanr-contract.md stage 2.5. LLM fallback (for irregular/multi-scheme
// docs) is layered on top by the caller; this module is the deterministic core.

// ---- reference-entry detection -------------------------------------------
// Two common schemes, recovered even when block-paragraphing merged the list
// into one blob: "N. Author …" (main) and "N Author …" (footnote/supplementary).
function detectRefEntries(text) {
  const lists = [];
  const scan = (re, scheme) => {
    const cands = [];
    for (const m of text.matchAll(re)) {
      const numStr = m[1];
      const at = m.index + m[0].lastIndexOf(numStr);
      cands.push({ n: +numStr, pos: at, scheme });
    }
    // keep the longest run that increments by 1 (a real reference list)
    let best = [], cur = [];
    for (const c of cands) {
      if (!cur.length || c.n === cur[cur.length - 1].n + 1) cur.push(c);
      else { if (cur.length > best.length) best = cur; cur = [c]; }
    }
    if (cur.length > best.length) best = cur;
    if (best.length >= 4) lists.push({ scheme, starts: best });
  };
  scan(/(?:^|[.)\]]\s|\n)\s*(\d{1,3})\.\s+[A-Z]/g, "dot");      // "1. Schöckel…"
  scan(/(?:^|\n)\s*(\d{1,3})\s+[A-Z][a-z]+\s+[A-Z]/g, "space");  // "1 Andrew Ross…"

  const entries = []; // {num, scheme, start, end, listIdx}
  const regions = []; // [start,end] spans to remove from the flow
  lists.forEach((list, li) => {
    const s = list.starts;
    for (let i = 0; i < s.length; i++) {
      const start = s[i].pos;
      // entry runs to the next entry start, or to the end of a sentence after a
      // bounded window for the final entry.
      let end;
      if (i + 1 < s.length) end = s[i + 1].pos;
      else { const tail = text.indexOf("\n\n", start); end = tail > start ? Math.min(tail, start + 600) : Math.min(text.length, start + 600); }
      entries.push({ num: s[i].n, scheme: list.scheme, start, end, listIdx: li });
    }
    regions.push([s[0].pos, entries.filter((e) => e.listIdx === li).slice(-1)[0].end]);
  });
  return { entries, regions, lists };
}

// expand an anchor's text into the reference numbers it points at
function anchorNumbers(text) {
  const out = [];
  (text || "").split(",").forEach((part) => {
    const m = part.trim().match(/^(\d+)\s*[–—-]\s*(\d+)$/);
    if (m) { for (let n = +m[1]; n <= +m[2] && n - m[1] < 80; n++) out.push(n); }
    else { const k = part.trim().match(/\d+/); if (k) out.push(+k[0]); }
  });
  return out;
}

const entryText = (text, e) => text.slice(e.start, e.end).replace(/\s+$/g, "").replace(/\s{2,}/g, " ").trim();

// pick the reference entry for number n nearest to (and preferably after) an
// anchor at char position `pos` — disambiguates main vs supplementary schemes.
function pickEntry(entries, n, pos) {
  const cands = entries.filter((e) => e.num === n);
  if (!cands.length) return null;
  let best = cands[0], score = Infinity;
  for (const e of cands) { const d = e.start >= pos ? e.start - pos : 100000 + (pos - e.start); if (d < score) { score = d; best = e; } }
  return best;
}

// Always-meta inline pointers — these are pure cross-reference apparatus that
// belong in meta regardless of which work they point at (the antecedent work is
// resolved later by reconcile, in document order). Flagging them deterministically
// guarantees they leave main (the "ibid in main" leak). Splicing the antecedent
// TEXT here is unreliable for slip-opinion "___" cites — that's LLM-fallback work.
const IBID_RE = /\b(Ibid\.|ibid\.|Id\.,?\s*at\s*[\d_,\s]*(?:\([^)]*\))?|id\.,?\s*at\s*[\d_,\s]*(?:\([^)]*\))?)/g;
function findApparatusSpans(text) {
  const spans = [];
  for (const m of (text || "").matchAll(IBID_RE)) spans.push({ start: m.index, end: m.index + m[0].length, text: m[0].trim(), kind: "idref" });
  return spans;
}

// ---- linearize ------------------------------------------------------------
// returns { md, provenance:[{mdStart,mdEnd,txtStart,txtEnd,kind,refNum?}], removed:[[s,e]] }
function linearize(text, anchors, opts = {}) {
  const { entries, regions } = detectRefEntries(text);

  // insertion points: each anchor -> the concatenated full text of its references
  const inserts = []; // {pos, text, refs:[{num,start,end}]}
  for (const a of (anchors || [])) {
    if (a.pos == null) continue;
    const refs = [];
    for (const n of anchorNumbers(a.text)) {
      const e = pickEntry(entries, n, a.pos);
      if (e) refs.push({ num: n, start: e.start, end: e.end, text: entryText(text, e) });
    }
    if (refs.length) inserts.push({ pos: a.pos, anchorText: a.text, refs });
  }

  // hyperlinks: the href lives in a link annotation, not the text — splice the URL
  // inline at the anchor-text end so it becomes a (digital) meta locator while the
  // anchor text itself stays in main.
  for (const lk of (opts.links || [])) {
    if (lk.end == null || !lk.uri) continue;
    inserts.push({ pos: lk.end, anchorText: lk.text || "", refs: [{ num: null, text: lk.uri, start: lk.start, end: lk.end }], link: true });
  }

  inserts.sort((a, b) => a.pos - b.pos);

  // build md: copy text, dropping reference-list regions, inserting refs at anchors
  const inRegion = (p) => regions.some(([s, e]) => p >= s && p < e);
  let md = "", cursor = 0, ii = 0;
  const prov = [];
  const removed = regions.slice();
  // walk char regions between region boundaries; simpler: rebuild by scanning
  const cuts = [...regions.flatMap(([s, e]) => [s, e]), ...inserts.map((x) => x.pos)].filter((p) => p >= 0).sort((a, b) => a - b);
  let pos = 0;
  function emitVerbatim(from, to) {
    let a = from;
    while (a < to) {
      // skip removed regions
      const reg = regions.find(([s, e]) => a < e && s < to && a >= s);
      if (reg) { a = Math.min(reg[1], to); continue; }
      const nextReg = regions.filter(([s]) => s > a && s < to).map(([s]) => s).sort((x, y) => x - y)[0];
      const end = nextReg != null ? nextReg : to;
      if (end > a) { const mdStart = md.length; md += text.slice(a, end); prov.push({ mdStart, mdEnd: md.length, txtStart: a, txtEnd: end, kind: "body" }); }
      a = end;
    }
  }
  for (const ins of inserts) {
    emitVerbatim(cursor, ins.pos);
    cursor = ins.pos;
    for (const r of ins.refs) {
      if (md && !/\s$/.test(md)) md += " ";
      const mdStart = md.length;
      md += r.text;
      prov.push({ mdStart, mdEnd: md.length, txtStart: r.start ?? ins.pos, txtEnd: r.end ?? ins.pos, kind: "ref", refNum: r.num, anchor: ins.anchorText, anchorPos: ins.pos, ibid: !!ins.ibid });
    }
  }
  emitVerbatim(cursor, text.length);

  return { md, provenance: prov, removed, entries, inserts };
}

// map a pdf.txt char offset forward to its pdf.md position, via provenance.
// Only body segments map (offsets inside removed reference-list regions or
// spliced-ref insertions have no body image) -> null.
function txtToMd(provenance, txtOff) {
  for (const p of provenance) {
    if (p.kind === "body" && txtOff >= p.txtStart && txtOff < p.txtEnd) return p.mdStart + (txtOff - p.txtStart);
  }
  return null;
}

// map a pdf.md char offset back to its pdf.txt origin offset, via provenance.
function mdToTxt(provenance, mdOff) {
  for (const p of provenance) {
    if (mdOff >= p.mdStart && mdOff < p.mdEnd) {
      if (p.kind === "body") return p.txtStart + (mdOff - p.mdStart);
      return p.kind === "ref" ? (p.anchorPos != null ? p.anchorPos : p.txtStart) : p.txtStart; // spliced ref -> its citing (anchor) position
    }
  }
  // between segments: snap to nearest segment end
  let best = 0;
  for (const p of provenance) { if (p.mdStart <= mdOff) best = p.txtEnd; }
  return best;
}

module.exports = { detectRefEntries, anchorNumbers, pickEntry, findApparatusSpans, linearize, mdToTxt, txtToMd };
