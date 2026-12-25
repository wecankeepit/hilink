// cleanr-pipeline.js — server-side headless cleanr orchestration.
//
// Single source of truth for the "PDF → clean artifact" pipeline, shared by the
// POST /api/cleanr/assemble endpoint (functions/index.js) and the headless
// reference runner (cleanr-eval/run.js). It is a faithful port of public/app.js
// `runCleanrToStrings` (the browser's headless cleanr path) with the three HTTP
// wrappers (callSpineApi / callTagApi / callRefblocksApi) replaced by injected
// async callbacks so the caller decides how the LLM steps are dispatched
// (in-process vs over HTTP). Includes the author–year refblocks fallback
// (cleanrProbe) that cleanr-eval/run.js historically lacked.
//
// Engine modules (cleanr-v3 / cleanr-linearize / cleanr-refs / cleanr-refblocks)
// are composed verbatim and MUST NOT be modified — cleanr-eval/port-parity.js
// pins them byte-identical to public/app.js's IIFE copies. `locateSpans` and
// `sentenceRange` are NOT exported by the canonical cleanr-v3 module (they live
// only in app.js's clnV3 superset), so they are ported here over the exported
// primitives.

const clnV3 = require("./cleanr-v3");
const clnLin = require("./cleanr-linearize");
const clnRefs = require("./cleanr-refs");
const clnRefBlocks = require("./cleanr-refblocks");

const CLEANR_VERSION = "8.5";
const EXTRACT_URL_DEFAULT =
  process.env.CLEANR_EXTRACT_URL ||
  "https://cleanr-extract-YOUR_PROJECT_NUMBER.us-central1.run.app";

// ── ported clnV3 helpers (not in the canonical module's exports) ───────────
// app.js clnV3.locateSpans — locate each tagged item's verbatim text in its
// chunk, project to doc offsets, sort + merge overlaps.
function locateSpans(spineText, perChunk) {
  const spans = []; let returned = 0, located = 0;
  for (const ch of perChunk) {
    const sub = clnV3.buildFold(ch.text), subT = clnV3.buildTight(ch.text);
    for (const it of (ch.items || [])) {
      returned++;
      if (!it || typeof it.text !== "string") continue;
      const hit = clnV3.locate(ch.text, it.text, sub, subT);
      if (!hit) continue;
      located++;
      spans.push({ start: ch.start + hit.start, end: ch.start + hit.end, type: it.type || "?", work: it.work || null, text: it.text });
    }
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged = [];
  for (const s of spans) { const last = merged[merged.length - 1]; if (last && s.start <= last.end) { last.end = Math.max(last.end, s.end); if (!last.work && s.work) last.work = s.work; } else merged.push({ ...s }); }
  return { spans: merged, stats: { returned, located, unlocatable: returned - located } };
}

// app.js clnV3.sentenceRange — sentence bounds around [start,end), abbreviation
// aware. Behaviourally identical to the canonical citingSentence's internals
// (port-parity pins citingSentence), so call-site sentences stay consistent.
const V3_ABBR_CI = /\b(?:al|et al|e\.?g|i\.?e|etc|v|vs|viz|cf|ibid|id|seq|ca|resp|approx|cap|fig|figs|eq|eqs|ref|refs|tab|tbl|tbls|thm|lem|cor|prop|def|defs|no|nos|vol|vols|ed|eds|pp|ch|chap|sec|sect|para|paras)\.?$/i;
const V3_ABBR_CS = /\b(?:[A-Z]|Dr|Mr|Mrs|Ms|Prof|St|Rev|Hon|Sen|Rep|Gen|Col|Sgt|Lt|Jr|Sr|Univ|Dept|Inst|Co|Corp|Inc|Ltd|Cong|Stat|Supp|App|Cir|Ct|Dist|Natl|Intl|Assn|Mt|Ave|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec)\.?$/;
function v3HardStop(text, i) {
  if (!/[.!?]/.test(text[i])) return false;
  const after = text.slice(i + 1, i + 3);
  if (!/^["')\]]?\s/.test(after)) return false;
  const next = (after.match(/\S/) || [""])[0];
  if (next && !/[A-ZÀ-Ý“"(]/.test(next)) return false;
  const pre = text.slice(Math.max(0, i - 9), i + 1);
  if (V3_ABBR_CI.test(pre) || V3_ABBR_CS.test(pre)) return false;
  return true;
}
function sentenceRange(spineText, start, end) {
  let a = start;
  while (a > 0) { if (spineText[a - 1] === "\n") break; if (v3HardStop(spineText, a - 1)) break; a--; }
  let b = end;
  while (b < spineText.length) { if (spineText[b] === "\n") break; if (v3HardStop(spineText, b)) { b++; break; } b++; }
  return [a, b];
}

function mergeSpans(spans) {
  const s = spans.slice().sort((a, b) => a.start - b.start || b.end - a.end); const out = [];
  for (const x of s) { const last = out[out.length - 1]; if (last && x.start < last.end) { last.end = Math.max(last.end, x.end); if (!last.work && x.work) last.work = x.work; } else out.push({ ...x }); }
  return out;
}

// ── small predicates (app.js verbatim) ─────────────────────────────────────
const clnIsDigital = (s) => /https?:\/\/|www\.|doi\.|\bdoi\b|arxiv|\.com\b|\.org\b|\.gov\b|\.net\b|\.edu\b|\bhttps?\b/i.test(s || "");
const clnIsBareUrlRef = (s) => { const t = (s || "").trim(); return /^(?:https?:\/\/|www\.)\S+$/i.test(t) || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S+$/i.test(t); };
const clnNormUrl = (u) => (u || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[#?].*$/, "").replace(/\/+$/, "");
const CLN_NAV_PATH = /\/(?:authors?|topics?|tags?|categor(?:y|ies)|section|subscri(?:be|ption)|about|account|newsletters?|sitemap|privacy|terms|contact)(?:\/|$)/i;
function clnIsNavUrl(u) {
  const n = clnNormUrl(u);
  if (!n) return true;
  const slash = n.indexOf("/");
  if (slash < 0 || slash === n.length - 1) return true;
  return CLN_NAV_PATH.test(n.slice(slash));
}

// ── doc assembly (app.js clnV3ToDoc) ───────────────────────────────────────
function clnV3ToDoc(mdSpine, layout, metaSpans, opts, coord, nlMd, model) {
  const text = mdSpine.text || "";
  const built = clnV3.buildMain(text, (nlMd && nlMd.length) ? [...metaSpans, ...nlMd] : metaSpans, []);
  const txtTokens = (coord && coord.txtTokens) || [];
  const tokAtTxt = (off) => { if (!txtTokens.length) return null; let lo = 0, hi = txtTokens.length - 1, b = null; while (lo <= hi) { const m = (lo + hi) >> 1; if (txtTokens[m].end > off) { b = txtTokens[m]; hi = m - 1; } else lo = m + 1; } return b; };
  const pageAt = (mdOff) => { if (!coord) return null; const tk = tokAtTxt(clnLin.mdToTxt(coord.prov, mdOff)); return tk ? tk.page : null; };
  const main = built.runs.map((r, i) => ({ id: i, order: i, text: text.slice(r.spineStart, r.spineEnd), spineRange: [r.spineStart, r.spineEnd], page: pageAt(r.spineStart), regions: [] }));
  const entries = clnV3.reconcileMeta(metaSpans, text, []);
  const meta = entries.map((e, ri) => ({
    reference: e.citation, marker: null, work: e.work, kind: clnIsDigital(e.citation) ? "digital" : "analog", count: e.count,
    hue: Math.round((ri * 137.508) % 360),
    citedBy: e.occurrences.map((o) => ({ quote: o.context || o.text, sentence: o.sentence, spineRange: [o.spineStart, o.spineEnd], ctxRange: [o.ctxStart, o.ctxEnd], page: pageAt(o.spineStart) })),
  }));
  const prov = (coord && coord.prov) || [];
  const txtText = (coord && coord.txtText) || "";
  const txtRuns = main.map((r) => ({ id: r.id, txtRange: [clnLin.mdToTxt(prov, r.spineRange[0]), clnLin.mdToTxt(prov, r.spineRange[1])] }));
  const occOf = (mdPos) => { for (let ri = 0; ri < meta.length; ri++) for (const c of meta[ri].citedBy) if (c.spineRange && mdPos >= c.spineRange[0] && mdPos < c.spineRange[1]) return ri; return -1; };
  const anchTextAt = new Map(((layout && layout.anchors) || []).map((a) => [a.pos, a.text]));
  const byPos = new Map();
  for (const p of prov) {
    if (p.kind !== "ref" || p.anchorPos == null) continue;
    const ri = occOf(p.mdStart);
    const a = byPos.get(p.anchorPos) || { pos: p.anchorPos, text: anchTextAt.get(p.anchorPos) || "•", refs: [] };
    if (ri >= 0 && !a.refs.includes(ri)) a.refs.push(ri);
    byPos.set(p.anchorPos, a);
  }
  const txtAnchors = [...byPos.values()].sort((x, y) => x.pos - y.pos);
  return Object.assign({
    schemaVersion: 4, mode: "cleanr",
    source: Object.assign({ kind: mdSpine.source ? mdSpine.source.kind : "pdf" }, mdSpine.source || {}),
    rawText: text, txtText, txtRuns, txtAnchors, main, meta, anchors: [], nonlang: (layout && layout.nonlang) || [],
    _mainText: built.mainText,
    metadata: { model: model || null },
  }, opts || {});
}

// ── author–year probe + refblocks fallback (app.js cleanrProbe) ────────────
// refblocksFn(spineText) -> raw reader entries ([{full,surnames,year,digital}]);
// when omitted the deterministic-only path runs (no LLM fallback).
async function cleanrProbe(spineText, nlSpans, refblocksFn) {
  try {
    let r = clnRefs.reconcile(spineText);
    if (r.references.length < 3) return null;
    let regions = null;
    if (clnRefBlocks.shouldRead(r) && typeof refblocksFn === "function") {
      try {
        const items = await refblocksFn(spineText);
        const built = clnRefBlocks.buildEntries(spineText, items);
        const cand = clnRefs.reconcileWith(spineText, built.entries, clnRefBlocks.resolveRefRegions(spineText, built));
        if (cand.references.length >= 3 && cand.unmatched.length < r.unmatched.length) { r = cand; regions = cand.regions; }
      } catch (e) { console.warn("refblocks reader failed (using deterministic):", e.message); }
    }
    const opts = regions ? { regions } : {};
    return {
      references: r.references, unmatched: r.unmatched, readerUsed: !!regions,
      md: clnRefs.linearizeMd(spineText, r, opts),
      mainTxt: clnRefs.mainText(spineText, r, Object.assign({ nonlang: nlSpans }, opts)),
      metas: clnRefs.metaEntries(spineText, r),
    };
  } catch (e) { console.warn("author–year probe failed (using tagger):", e.message); return null; }
}

// nonlang spans (txt coords) -> md coords via the linearizer provenance.
function cleanrNlToMd(nlSpans, prov) {
  return (nlSpans || []).map((s) => {
    const a = clnLin.txtToMd(prov, s.start);
    if (s.end <= s.start) return a == null ? null : Object.assign({}, s, { start: a, end: a });
    const b = clnLin.txtToMd(prov, s.end - 1);
    return (a == null || b == null) ? null : Object.assign({}, s, { start: a, end: b + 1 });
  }).filter(Boolean);
}
// boilerplate region(s) (txt coords) -> md spans for buildMain.
function cleanrFrontMatterMd(spineText, prov) {
  return clnRefs.boilerplateRegions(spineText || "").map(([s, e]) => {
    const a = clnLin.txtToMd(prov, s), b = clnLin.txtToMd(prov, e - 1);
    return (a == null || b == null || b + 1 <= a) ? null : { start: a, end: b + 1, type: "frontmatter" };
  }).filter(Boolean);
}

// ── post-assembly overrides (app.js cleanrApplyOverrides) ───────────────────
function cleanrApplyOverrides(doc, { rec, lin, mdText, spans }) {
  if (rec) {
    doc._reconciled = true;
    doc.rawText = rec.md;
    doc._mainText = rec.mainTxt;
    doc.meta = rec.metas.map((r) => ({
      reference: r.reference, index: r.index, marker: null, kind: r.kind, hue: r.hue,
      count: r.citingSentences.length, citingSentences: r.citingSentences,
      citedBy: r.citingSentences.map((s) => ({ quote: s })),
    }));
    doc.main = [{ id: 0, order: 0, text: doc._mainText, spineRange: null, page: null, regions: [] }];
    return `Reconciled ${doc.meta.length} references (author–year) · ${rec.unmatched.length} unmatched cites.`;
  }
  const splicesN = lin.provenance.filter((p) => p.kind === "ref" && p.refNum != null);
  if ((lin.entries || []).length >= 3 && splicesN.length) {
    try {
      const byNum = new Map();
      const sentenceLike = (s) => /[.!?]["”)]?$/.test(s) || s.length >= 60;
      for (const p of splicesN) {
        if (!byNum.has(p.refNum)) byNum.set(p.refNum, { num: p.refNum, reference: mdText.slice(p.mdStart, p.mdEnd).replace(/\s+/g, " ").trim(), sents: [], ctxRanges: [] });
        const e = byNum.get(p.refNum);
        const s = clnV3.citingSentence(mdText, spans, p.mdStart, p.mdEnd);
        if (s && sentenceLike(s) && !e.sents.includes(s)) { e.sents.push(s); e.ctxRanges.push(sentenceRange(mdText, p.mdStart, p.mdEnd)); }
      }
      const nums = [...byNum.values()].sort((a, b) => a.num - b.num);
      const numbered = nums.map((e, i) => ({
        reference: e.reference, index: String(e.num), marker: String(e.num),
        kind: clnIsDigital(e.reference) ? "digital" : "analog",
        hue: Math.round((i * 137.508) % 360), count: e.sents.length,
        citingSentences: e.sents,
        citedBy: e.sents.map((s, k) => ({ quote: s, ctxRange: e.ctxRanges[k] })),
      }));
      const spliceRanges = splicesN.map((p) => [p.mdStart, p.mdEnd]);
      const overlapsSplice = (c) => c.spineRange && spliceRanges.some(([s, e]) => c.spineRange[0] < e && c.spineRange[1] > s);
      const extras = (doc.meta || []).filter((r) => !(r.citedBy || []).some(overlapsSplice));
      doc.meta = [...numbered, ...extras];
      const riOfNum = new Map(nums.map((e, i) => [e.num, i]));
      const byPos = new Map();
      for (const p of splicesN) {
        if (p.anchorPos == null || !riOfNum.has(p.refNum)) continue;
        const a = byPos.get(p.anchorPos) || { pos: p.anchorPos, text: ((doc.txtAnchors || []).find((x) => x.pos === p.anchorPos) || {}).text || "•", refs: [] };
        if (!a.refs.includes(riOfNum.get(p.refNum))) a.refs.push(riOfNum.get(p.refNum));
        byPos.set(p.anchorPos, a);
      }
      doc.txtAnchors = [...byPos.values()].sort((x, y) => x.pos - y.pos);
      doc._numberedRefs = numbered.length;
      return `Numbered reference list: ${numbered.length} entries (+${extras.length} other meta).`;
    } catch (e) { console.warn("numbered reference table skipped:", e.message); }
  }
  return null;
}

// ── in-prose link locators (app.js cleanrCleanLinkMeta) ─────────────────────
function cleanrCleanLinkMeta(doc, layout, spineText) {
  if (!doc || doc._reconciled || !spineText) return;
  const canon = clnNormUrl(clnRefs.webCanonicalUrl(spineText) || "");
  const seen = new Set(); const clean = [];
  for (const l of ((layout || {}).links || [])) {
    if (!l || !l.uri) continue;
    const key = clnNormUrl(l.uri);
    if (!key || key === canon || seen.has(key) || clnIsNavUrl(l.uri)) continue;
    seen.add(key);
    const pos = l.start != null ? l.start : l.pos;
    const sent = (pos != null) ? clnV3.sentenceAround(spineText, pos, l.end != null ? l.end : pos) : "";
    clean.push({ reference: l.uri, index: clnRefs.stripUrl(l.uri), marker: null, kind: "digital",
      count: sent ? 1 : 0, citingSentences: sent ? [sent] : [], citedBy: sent ? [{ quote: sent }] : [] });
  }
  const kept = (doc.meta || []).filter((r) => !clnIsBareUrlRef(r.reference));
  doc.meta = [...kept, ...clean];
}

// ── front-matter URL locators (app.js cleanrAddFrontMatterLocators) ─────────
function cleanrAddFrontMatterLocators(doc, spineText) {
  if (!doc || !spineText) return;
  const locs = clnRefs.frontMatterLocators(spineText);
  if (!locs.length) return;
  const haveText = (doc.meta || []).map((r) => (r.reference || "").toLowerCase()).join("\n");
  const add = locs.filter((l) => !haveText.includes((l.reference || "").toLowerCase()))
    .map((l) => ({ ...l, marker: null, count: 0, citedBy: [] }));
  if (add.length) doc.meta = [...(doc.meta || []), ...add];
}

// ── footnotes (app.js cleanrAppendFootnotes + helpers) ──────────────────────
const FN_CITE_TOK = /\b\d+\s+[A-Z][A-Za-z.]*\.?\s+\d+|\b[A-Z][A-Za-z.]*\.?\s+v\.\s+[A-Z]|§+|\(\d{4}[a-z]?\)|U\.\s?S\.|F\.\s?\d?d\b|S\.\s?Ct\.|L\.\s?Ed\.|https?:\/\/|\bdoi\b/g;
function clnFootnoteIsCitation(text) {
  const t = (text || "").replace(/\s+/g, " ").trim();
  if (t.length < 12) return false;
  const tokens = (t.match(FN_CITE_TOK) || []).length;
  if (/^(?:see\b|cf\.|accord\b|compare\b|but see\b|contra\b|see also\b|e\.\s?g\.)/i.test(t) && tokens >= 1) return true;
  return tokens >= 3 && tokens >= t.split(/\s+/).length * 0.18;
}
function clnFootnoteCallSites(fns, anchors) {
  const anch = (anchors || []).filter((a) => a && a.pos != null).slice().sort((a, b) => a.pos - b.pos);
  const used = new Array(anch.length).fill(false);
  const out = new Map(); let cur = 0;
  for (let i = 0; i < fns.length; i++) {
    const mk = String(fns[i].marker || "").trim();
    if (!mk) continue;
    for (let j = cur; j < anch.length; j++) {
      if (!used[j] && String(anch[j].text || "").trim() === mk) { used[j] = true; out.set(i, anch[j]); cur = j + 1; break; }
    }
  }
  return out;
}
function cleanrAppendFootnotes(doc, layout, spineText) {
  const all = (((layout || {}).footnotes) || []).filter((f) => f && (f.text || "").trim());
  if (!doc || !all.length) return;
  doc.footnotes = all;
  const callsite = clnFootnoteCallSites(all, (layout || {}).anchors);
  const keep = [], metaAdds = [];
  all.forEach((f, i) => {
    const text = (f.text || "").replace(/\s+/g, " ").trim();
    if (clnFootnoteIsCitation(text)) {
      const a = callsite.get(i);
      const sent = (a && spineText) ? clnV3.sentenceAround(spineText, a.pos, a.pos) : "";
      metaAdds.push({ reference: text, index: undefined, marker: null,
        kind: clnIsDigital(text) ? "digital" : "analog",
        count: sent ? 1 : 0, citingSentences: sent ? [sent] : [],
        citedBy: sent ? [{ quote: sent }] : [] });
    } else keep.push(f);
  });
  if (metaAdds.length) doc.meta = [...(doc.meta || []), ...metaAdds];
  doc.footnotesToMeta = metaAdds.length;
  if (keep.length) {
    const lines = keep.map((f, i) => `${f.marker || (i + 1)}. ${(f.text || "").replace(/\s+/g, " ").trim()}`);
    const section = "\n\nFootnotes\n\n" + lines.join("\n");
    if (typeof doc._mainText === "string") doc._mainText += section;
    if (doc._reconciled && doc.main && doc.main[0]) doc.main[0].text = doc._mainText;
  }
}

// ── concurrency pool ────────────────────────────────────────────────────────
async function pool(items, limit, fn) {
  let next = 0; const out = new Array(items.length);
  async function worker() { while (next < items.length) { const idx = next++; out[idx] = await fn(items[idx], idx); } }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// ── extraction (Cloud Run /spine) ──────────────────────────────────────────
// `file` is a Blob/File (browser-style) or a Buffer; `name` names the upload.
async function extractSpine(file, opts) {
  opts = opts || {};
  const url = (opts.extractUrl || EXTRACT_URL_DEFAULT) + "/spine";
  const form = new FormData();
  const blob = (typeof Blob !== "undefined" && file instanceof Blob) ? file : new Blob([file], { type: "application/pdf" });
  form.append("file", blob, opts.name || "document.pdf");
  const res = await fetch(url, { method: "POST", body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error("spine: " + (data.detail || data.error || res.status));
  return data; // { text, tokens, layout, source }
}

// ── main orchestration (app.js runCleanrToStrings) ──────────────────────────
// spine: { text, tokens, layout, source } (from extractSpine).
// tagFn(chunkText) -> Promise<items[]>  (the [{text,type,work}] tag array).
// refblocksFn(spineText) -> Promise<items[]>  (optional; enables the fallback).
// Returns the .cleanr doc plus run stats.
async function assembleDoc(spine, { model, tagFn, refblocksFn } = {}) {
  const layout = spine.layout || { nonlang: [], anchors: [], furniture: [] };
  const lin = clnLin.linearize(spine.text, layout.anchors || [], { links: layout.links || [] });
  const mdText = lin.md;
  const mdSpine = { text: mdText, source: spine.source };
  const coord = { prov: lin.provenance, txtTokens: spine.tokens || [], txtText: spine.text };
  const apparatus = clnLin.findApparatusSpans(mdText).map((s) => ({ start: s.start, end: s.end, type: "idref", work: null, text: s.text }));
  const splices = lin.provenance.filter((p) => p.kind === "ref").map((p) => ({ start: p.mdStart, end: p.mdEnd, type: "biblio", work: null, text: mdText.slice(p.mdStart, p.mdEnd) }));
  const known = [...apparatus, ...splices];
  const nlSpans = clnV3.nonlangSpans(spine.tokens || [], layout.nonlang || []);
  const frontMd = cleanrFrontMatterMd(spine.text, lin.provenance);
  const nlMd = [...cleanrNlToMd(nlSpans, lin.provenance), ...frontMd];

  const rec = await cleanrProbe(spine.text, nlSpans, refblocksFn);
  let spans, taggedChunks = 0, failedChunks = 0;
  if (rec) {
    spans = mergeSpans(known);
  } else {
    if (typeof tagFn !== "function") throw new Error("tagFn is required for the tagger path (no parseable author–year bibliography)");
    const chunks = clnV3.chunkText(mdText, 7000);
    taggedChunks = chunks.length;
    const perChunk = await pool(chunks, 6, async (ch) => {
      let items = [];
      try { items = await tagFn(ch.text); } catch (e) { failedChunks++; console.warn("tag chunk failed:", e.message); }
      return { start: ch.start, text: ch.text, items: Array.isArray(items) ? items : [] };
    });
    spans = mergeSpans([...locateSpans(mdText, perChunk.filter(Boolean)).spans, ...known]);
  }

  const doc = clnV3ToDoc(mdSpine, layout, spans, {}, coord, nlMd, model);
  cleanrApplyOverrides(doc, { rec, lin, mdText, spans });
  cleanrCleanLinkMeta(doc, layout, spine.text);
  cleanrAddFrontMatterLocators(doc, spine.text);
  cleanrAppendFootnotes(doc, layout, spine.text);

  return {
    doc,
    stats: {
      reconciled: !!doc._reconciled,
      refblocksUsed: !!(rec && rec.readerUsed),
      references: rec ? rec.references.length : null,
      unmatched: rec ? rec.unmatched.length : null,
      numberedRefs: doc._numberedRefs || 0,
      footnotesToMeta: doc.footnotesToMeta || 0,
      taggedChunks, failedChunks,
    },
  };
}

// Project the .cleanr doc into the POST /api/cleanr/assemble response artifact.
function docToArtifact(doc, spineText, stats) {
  const meta = (doc.meta || []).map((e) => ({
    index: (e.index != null ? e.index : (e.marker != null ? e.marker : null)),
    reference: e.reference,
    kind: e.kind || (clnIsDigital(e.reference) ? "digital" : "analog"),
    citingSentences: e.citingSentences && e.citingSentences.length
      ? e.citingSentences
      : (e.citedBy || []).map((c) => c.sentence || c.quote).filter(Boolean),
  }));
  return {
    cleanrVersion: CLEANR_VERSION,
    reconciled: !!doc._reconciled,
    mainText: doc._mainText || "",
    meta,
    nonlang: doc.nonlang || [],
    pdfText: spineText,
    pdfMd: doc.rawText || "",
    stats: {
      metaCount: meta.length,
      nonlangCount: (doc.nonlang || []).length,
      reconciled: !!doc._reconciled,
      refblocksUsed: !!(stats && stats.refblocksUsed),
      footnotes: (doc.footnotes || []).length,
      taggedChunks: (stats && stats.taggedChunks) || 0,
      failedChunks: (stats && stats.failedChunks) || 0,
    },
  };
}

module.exports = {
  CLEANR_VERSION, EXTRACT_URL_DEFAULT,
  extractSpine, assembleDoc, docToArtifact,
  // exposed for reuse / tests / the headless reference runner
  locateSpans, sentenceRange, mergeSpans, clnV3ToDoc, cleanrProbe,
  cleanrApplyOverrides, cleanrCleanLinkMeta, cleanrAddFrontMatterLocators, cleanrAppendFootnotes,
  cleanrNlToMd, cleanrFrontMatterMd, pool,
};
