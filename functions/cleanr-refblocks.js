"use strict";
// cleanr — reference-block READER (LLM fallback for the deterministic reconciler).
//
// The deterministic author–year reconciler (cleanr-refs.js) is fast and exact
// when a document's bibliography follows the conventions it models, but it makes
// two assumptions that real papers break:
//   1. the reference list sits in one contiguous block under a "References"
//      header (sequencing) — breaks on header-less / multi-section / appendix-
//      interleaved bibliographies;
//   2. an entry's surname+year can be recovered by position (cleanr-refs'
//      surnamesOf) — breaks on first-name-first / year-at-end styles (ICLR,
//      arXiv), where it grabs title words instead of the author surname and
//      every cite to that work goes unmatched.
//
// This module is the guarded fallback: ONE model call reads the document and
// returns the reference-list entries as structured records (verbatim full text
// + author surnames + year + digital flag), robust to any style. Each entry's
// verbatim text is fold-located back to the spine to get its char span; spans
// are clustered into the block region(s) to excise from main. Everything
// downstream (cite↔entry matching, excision, meta) is reused from cleanr-refs.
//
// Pure logic + injected callLLM (browser + node), mirroring cleanr-v3.

const clnV3 = require("./cleanr-v3.js");
const clnRefs = require("./cleanr-refs.js");

const URL_RE = /\bhttps?:\/\/[^\s)]+/i;
const norm = (s) => (s || "").replace(/[^A-Za-zÀ-ÿ-]/g, "").toLowerCase();

const DEFAULT_REFREADER_PROMPT = `You are extracting the REFERENCE LIST(S) from a document — the bibliography / works-cited entries, i.e. the full descriptions of OTHER documents this one points a reader to.

Return ONLY a JSON array, no prose. One element per reference-list ENTRY, in order of appearance:
{"full": "<the entry's text copied verbatim from the document — the WHOLE entry>", "surnames": ["<each author's family name>"], "year": "<publication year, e.g. 2024 or 2024b, or null>", "digital": <true if the entry carries a URL / DOI / arXiv id, else false>}

Rules:
- Extract entries from ANY reference style: "Surname, F. (2024). Title…", "F. M. Surname, A. Other, and B. Third. Title. Venue, 2024.", numbered "[12] …" or "12. …", footnote-style lists. The year may appear in the MIDDLE or at the END of the entry.
- "surnames" lists author FAMILY names only — no given names, no initials. For "Chin-Yew Lin. Rouge: …" it is ["Lin"]; for "Adler-Milstein, J., DesRoches, C. M., …" it is ["Adler-Milstein","DesRoches", …]. (Derive surnames yourself; do NOT change "full" to do it.)
- "full" must be the entry's text copied character-for-character as it appears in the document, in the SAME author order and form (do NOT reorder authors, do NOT convert names to initials, do NOT fix typos or accents) — it is matched back by exact text. You may join soft line-wraps within the entry into one string. Never paraphrase, normalize, summarize, or add text.
- Include EVERY entry from EVERY reference list / bibliography section, wherever they sit in the document. Do NOT include: in-text citations, section headers, figure/table captions, appendix prose, page headers/footers.
- If the document has no reference list at all, return [].

DOCUMENT:
"""
{{DOC}}
"""`;

// Decide what text to send the reader. Author–year docs are typically small
// enough to send whole (the model needs verbatim entry text, not a digest). For
// oversized docs, send from the first reference-ish header to the end (capped),
// else the tail — the bibliography is almost always in the last portion.
function buildReaderInput(text, opts = {}) {
  const maxChars = opts.maxChars || 140000;
  if (text.length <= maxChars) return { text, offset: 0 };
  const m = text.match(/\n\s*(references|bibliography|works cited|literature cited)\s*\n/i);
  if (m && text.length - m.index <= maxChars) return { text: text.slice(m.index), offset: m.index };
  return { text: text.slice(text.length - maxChars), offset: text.length - maxChars };
}

function parseReaderJson(content) {
  let c = (content || "").trim().replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
  try {
    const a = c.indexOf("["), b = c.lastIndexOf("]");
    return JSON.parse(a >= 0 && b > a ? c.slice(a, b + 1) : c);
  } catch (e) {
    const objs = c.match(/\{[^{}]*\}/g) || [];
    const out = [];
    for (const o of objs) { try { out.push(JSON.parse(o)); } catch (_) {} }
    return out;
  }
}

// Locate one entry's char span robustly. The model's verbatim "full" text is
// nondeterministic (it sometimes normalizes special chars / accents mid-entry),
// so a whole-entry fold-match can whiff. Anchor on the PREFIX (author names,
// reliably copied) for the start, then find the suffix within a bounded window
// for the end; fall back to a length estimate. Returns [start,end] or null.
const ANCHOR = 48;
function locateEntrySpan(text, full, H, TH) {
  const f = (full || "").trim();
  if (f.length < 8) return null;
  const whole = clnV3.locate(text, f, H, TH);
  if (whole) return [whole.start, whole.end];
  const hs = clnV3.locate(text, f.slice(0, ANCHOR), H, TH);
  if (!hs) return null;
  const winEnd = Math.min(text.length, hs.start + Math.max(f.length * 2, 1600));
  const he = clnV3.locate(text.slice(hs.start, winEnd), f.slice(-ANCHOR));
  return [hs.start, he ? hs.start + he.end : Math.min(winEnd, hs.start + Math.round(f.length * 1.2))];
}

// Merge located entry spans into contiguous block region(s): adjacent entries
// (gap below `gap` chars — inter-entry whitespace) join one region. Each
// region's start is extended back over a lone "References"/"Bibliography" header
// line so the header leaves main too.
function clusterRegions(spans, text, gap) {
  const s = spans.filter(Boolean).slice().sort((a, b) => a[0] - b[0]);
  const regions = [];
  for (const sp of s) {
    const last = regions[regions.length - 1];
    if (last && sp[0] - last[1] <= gap) last[1] = Math.max(last[1], sp[1]);
    else regions.push([sp[0], sp[1]]);
  }
  return regions.map(([a, b]) => {
    // absorb a preceding header line + the whitespace up to the first entry
    let start = a;
    const lineStart = text.lastIndexOf("\n", start - 1) + 1;
    const prevLineEnd = lineStart - 1;
    const prevLineStart = text.lastIndexOf("\n", prevLineEnd - 1) + 1;
    const prevLine = text.slice(prevLineStart, prevLineEnd).trim();
    if (/^(references|bibliography|works cited|literature cited|notes)\s*$/i.test(prevLine)) start = prevLineStart;
    else start = lineStart; // at least snap to the start of the first entry's line
    return [start, b];
  });
}

// readEntries(text, callLLM, opts) -> raw parsed entry objects from the model
// ([{full, surnames, year, digital}]). This is the part that needs the model;
// it is what the Firebase endpoint runs. No locating here (the caller locates
// against the full spine so spans are in spine coords).
async function readEntries(text, callLLM, opts = {}) {
  const input = buildReaderInput(text, opts);
  const prompt = (opts.prompt || DEFAULT_REFREADER_PROMPT).replace("{{DOC}}", input.text);
  let r = await callLLM(prompt);
  let arr = parseReaderJson(r.content);
  if (!arr.length) { const r2 = await callLLM(prompt); const a2 = parseReaderJson(r2.content); if (a2.length) arr = a2; }
  return Array.isArray(arr) ? arr : [];
}

// buildEntries(text, items, opts) -> { entries, regions, stats }
//   entries: [{ full, surnames:[norm], year, digital, index, span:[s,e]|null }]
//   regions: [[start,end], …] char ranges to excise from main (block-agnostic)
// Pure (no model): fold-locates each entry against the FULL spine + clusters
// the spans into region(s). Run by the browser/harness after readEntries.
function buildEntries(text, items, opts = {}) {
  const H = clnV3.buildFold(text), TH = clnV3.buildTight(text);
  const entries = [];
  for (const it of (items || [])) {
    if (!it || typeof it.full !== "string" || it.full.trim().length < 8) continue;
    const surnames = (Array.isArray(it.surnames) ? it.surnames : (it.surname ? [it.surname] : []))
      .map(norm).filter(Boolean);
    const ym = it.year != null ? String(it.year).match(/(?:19|20)\d{2}[a-z]?/) : null;
    const year = ym ? ym[0] : null;
    const digital = !!it.digital || URL_RE.test(it.full);
    entries.push({
      full: it.full.replace(/\s+/g, " ").trim(),
      surnames, year, digital,
      index: clnRefs.indexLabel(it.full, year, surnames),
      span: locateEntrySpan(text, it.full, H, TH),
    });
  }
  const located = entries.filter((e) => e.span).length;
  const regions = clusterRegions(entries.map((e) => e.span), text, opts.gap || 400);
  return { entries, regions, stats: { returned: (items || []).length, kept: entries.length, located, regions: regions.length } };
}

// runRefReader(text, callLLM, opts) -> { entries, regions, stats }
// Convenience: read (model) + build (locate) in one call, for the harness and
// any caller that has a direct LLM transport.
async function runRefReader(text, callLLM, opts = {}) {
  return buildEntries(text, await readEntries(text, callLLM, opts), opts);
}

// Decide whether the LLM reader fallback is worth invoking, from the cheap
// deterministic reconcile result. Trigger when the document is clearly
// author–year (enough in-text cites) BUT a large fraction of those cites failed
// to match a parsed bibliography entry — the signature of mis-parsed entries
// (VERT/Alaa) or a header-less / unparsed reference list. High-confidence docs
// (RadEval: 0 unmatched) never trigger, so they stay fully deterministic.
function shouldRead(rec, opts) {
  opts = opts || {};
  const cites = (rec.cites || []).length;
  if (cites < (opts.minCites || 4)) return false;
  const ratio = rec.unmatched.length / cites;
  return ratio > (opts.maxUnmatchedRatio || 0.2);
}

// Resolve the reference region(s) to excise, combining signals so excision never
// depends on the fragile full-entry locate: take the deterministic bibliography
// block when a "References"-style header exists (reliable), and ADD any model
// region that doesn't overlap it (extra / header-less sections the deterministic
// detector misses). Falls back to model regions when there is no header.
function resolveRefRegions(text, reader) {
  const det = clnRefs.bibRegionChars(text);
  const model = (reader && reader.regions) || [];
  const all = [];
  if (det) all.push(det);
  for (const m of model) if (!det || m[1] <= det[0] || m[0] >= det[1]) all.push(m);
  return clnRefs.refRegions(text, { regions: all });
}

module.exports = {
  DEFAULT_REFREADER_PROMPT, buildReaderInput, parseReaderJson, clusterRegions,
  locateEntrySpan, readEntries, buildEntries, runRefReader, resolveRefRegions, shouldRead, norm,
};
