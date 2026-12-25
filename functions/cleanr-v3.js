"use strict";
// cleanr v3 — meta-tagger engine.
//
// Center of gravity (see cleanr-contract.md, "v3 governing definition"):
//   * The hard task is identifying META — text whose intent is to guide a reader
//     to a precisely-specified document OTHER than this one (library / web /
//     record). main is then the mechanical, verbatim COMPLEMENT (built in B2).
//   * The LLM only LOCATES verbatim apparatus substrings; it never rewrites the
//     body and never guesses bare-number markers (those are stripped
//     geometrically in extraction, layer A2).
//
// This module: chunk the (already furniture/anchor-stripped) spine text, tag meta
// apparatus per chunk concurrently, and locate each verbatim substring back to the
// spine via a whitespace/char-canonicalizing fold-match (+ space-stripped fallback
// for line-break-split runs). Returns meta spans as char ranges into the spine.

const DEFAULT_META_PROMPT_V3 = `You are separating a document into MAIN and META text. Your task: find every piece of META.

DEFINITION (decide by INTENT, not by position on the page):
META = text following the writing conventions that exist to guide a reader to a PRECISELY-SPECIFIED DOCUMENT OTHER THAN THIS ONE — retrievable via:
  - the library: published works (reporter cites, books, articles) with author/title/venue/volume/page/year, e.g. "Washington v. Glucksberg, 521 U. S. 702, 721 (1997)", "1 J. Story, Commentaries §399, p. 383 (1833)"
  - the web: URLs, DOIs
  - the case/record: a party's brief, the appendix, the cert petition, docket entries — separate documents from this one, e.g. "Brief for Petitioners 49", "2 App. 135", "Pet. for Cert. i", "ECF Doc. 82-7, p. 4"
The unifying test: does this text point me to a DIFFERENT document, precisely enough to retrieve it? If yes -> META.

META also includes: a stand-in for a just-cited external work plus its pin cite — "Id., at 867", "Ibid.", "ibid." (catch these in ANY capitalization); a leading signal bound to an external cite ("See", "Cf.", "quoting", "citing", "e.g.,") — include the signal as part of that meta span; an entry in a reference list / bibliography — capture the ENTIRE entry including any trailing URL or DOI; an explanatory citation parenthetical that points to external works ("(overruling Akron v. Akron Center, 462 U. S. 416 (1983), and Thornburgh, 476 U. S. 747 (1986))") — capture the WHOLE such parenthetical including every cite inside it.

EDITORIAL PARENTHETICALS — when you lift a locator, EXTEND the meta span forward through any editorial parenthetical that immediately follows it and qualifies the citation: "(internal quotation marks omitted)", "(quotation marks omitted)", "(emphasis added)", "(emphasis in original)", "(citation omitted)", "(citations omitted)", "(cleaned up)", "(alteration in original)", "(alterations omitted)", "(footnote omitted)", "(footnotes omitted)", "(quoting ...)", "(internal citation omitted)". Run the meta span through the CLOSING ")" of that parenthetical (chain several if they stack). These belong with the locator — never leave one stranded in main as an orphan fragment.

BOUNDARY — names woven into a sentence vs. standalone citations (judge each occurrence):
  - If a case/author NAME is a grammatical part of the sentence (its subject or object), e.g. "In Louisiana v. Callais, 608 U. S. ___ (2026), we updated the standards" or "the standards established by Thornburg v. Gingles, 478 U. S. 30 (1986) (internal quotation marks omitted), every court must" — tag ONLY the locator apparatus PLUS any trailing editorial parenthetical ("608 U. S. ___ (2026)", "478 U. S. 30 (1986) (internal quotation marks omitted)") and LEAVE THE NAME in the sentence as main. The reader keeps a readable sentence; only the find-it locator (and its editorial tail) is lifted out.
  - If the citation is a STANDALONE pointer — a citation sentence/clause whose only job is to point ("See Allen v. Caster, 608 U. S. ___ (2026).", a string citation, a footnote that is purely a cite) — tag the WHOLE thing including the signal word and the name.

NOT META (leave as MAIN), even if it looks reference-like:
  - a bare named work with NO locator ("We overruled Roe and Casey", "as Blackstone argued") — a name is not a precise specification
  - QUOTED external content — the quote is the author's own argument; only its attached locator is meta
  - INTERNAL cross-references that point within THIS document: "supra, at 16", "see Part III", "see infra", "Figure 3", "Table 2", "as discussed above/below"
  - a discursive / elaborating / "learn-more" footnote or aside that does NOT point to a precise external document
  - bare numbers in the prose (they are content, not citation markers)

SPLIT MIXED NOTES CLAUSE BY CLAUSE. If a footnote elaborates AND cites ("Roe was wrong because X. See Smith, 123 (2001)."), tag ONLY the pointing clause ("See Smith, 123 (2001).") as meta and leave the elaboration as main.

Return ONLY a JSON array, no prose. Each element:
{"text": "<verbatim substring copied EXACTLY from the passage>", "type": "library|web|record|idref|biblio", "work": "<short label of the external document, or null>"}
"text" MUST be an exact verbatim substring of the passage (it will be located by matching). Do not paraphrase, do not merge non-adjacent pieces. Tag every meta span, in order of appearance.

PASSAGE:
"""
{{PASSAGE}}
"""`;

// ---- fold matcher (canonicalize chars the model tends to normalize) ----
function canon(c) {
  if (/[‘’‛′´`]/.test(c)) return "'";
  if (/[“”‟″]/.test(c)) return '"';
  if (/[‐‑‒–—―−]/.test(c)) return "-";
  if (/[       ]/.test(c)) return " ";
  return c;
}
function buildFold(s) {
  let folded = "", map = [], prevWs = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (/\s/.test(c)) { if (!prevWs && folded.length) { folded += " "; map.push(i); } prevWs = true; }
    else { folded += canon(c); map.push(i); prevWs = false; }
  }
  return { folded, map };
}
function buildTight(s) {
  let folded = "", map = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (/\s/.test(c)) continue;
    folded += canon(c); map.push(i);
  }
  return { folded, map };
}
// locate needle in hay; returns {start,end} char offsets into hay, or null.
function locate(hay, needle, H, TH) {
  H = H || buildFold(hay);
  const N = buildFold(needle);
  const nf = N.folded.trim();
  if (!nf) return null;
  let idx = H.folded.indexOf(nf);
  if (idx >= 0) {
    const start = H.map[idx];
    const end = H.map[Math.min(idx + nf.length - 1, H.map.length - 1)] + 1;
    return { start, end };
  }
  TH = TH || buildTight(hay);
  const tf = buildTight(needle).folded;
  if (tf.length < 3) return null;
  idx = TH.folded.indexOf(tf);
  if (idx < 0) return null;
  const start = TH.map[idx];
  const end = TH.map[Math.min(idx + tf.length - 1, TH.map.length - 1)] + 1;
  return { start, end };
}

function chunkText(s, size) {
  const chunks = []; let i = 0;
  while (i < s.length) {
    let end = Math.min(i + size, s.length);
    if (end < s.length) {
      const nl = s.lastIndexOf("\n", end);
      if (nl > i + size * 0.5) end = nl;
    }
    chunks.push({ start: i, text: s.slice(i, end) });
    i = end;
  }
  return chunks;
}

function parseTagArray(content) {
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

// callLLM: ({prompt}) -> Promise<{content, usage, finish}>. Injected so this
// module stays transport-agnostic (Functions vs test harness vs browser).
async function tagChunk(chunkStr, callLLM, opts = {}) {
  const prompt = (opts.prompt || DEFAULT_META_PROMPT_V3).replace("{{PASSAGE}}", chunkStr);
  let r = await callLLM(prompt);
  let arr = parseTagArray(r.content);
  if (!arr.length) { const r2 = await callLLM(prompt); const a2 = parseTagArray(r2.content); if (a2.length) { arr = a2; r = r2; } }
  return { items: arr, usage: r.usage, finish: r.finish };
}

// runMetaTagger(spineText, callLLM, opts) -> {meta:[{start,end,type,work,text}], stats}
async function runMetaTagger(spineText, callLLM, opts = {}) {
  const size = opts.chunkSize || 7000;
  const conc = opts.concurrency || 6;
  const chunks = chunkText(spineText, size);
  const H = buildFold(spineText), TH = buildTight(spineText);
  const spans = [];
  let returned = 0, located = 0, unlocatable = 0;
  const results = new Array(chunks.length);

  let next = 0;
  async function worker() {
    while (next < chunks.length) {
      const ci = next++;
      const ch = chunks[ci];
      let items = [];
      try { ({ items } = await tagChunk(ch.text, callLLM, opts)); }
      catch (e) { items = []; /* one bad chunk must not sink the run */ }
      results[ci] = items;
      for (const it of items) {
        returned++;
        if (!it || typeof it.text !== "string") { unlocatable++; continue; }
        // locate within the chunk first (cheap), then map to spine offset
        const hit = locate(ch.text, it.text);
        if (!hit) { unlocatable++; continue; }
        located++;
        spans.push({ start: ch.start + hit.start, end: ch.start + hit.end, type: it.type || "?", work: it.work || null, text: it.text });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(conc, chunks.length) }, worker));

  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  // merge overlaps / adjacencies
  const merged = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s.start <= last.end) {
      last.end = Math.max(last.end, s.end);
      if (!last.types) last.types = [last.type];
      last.types.push(s.type);
      if (!last.work && s.work) last.work = s.work;
    } else merged.push({ ...s });
  }
  const metaChars = merged.reduce((a, s) => a + (s.end - s.start), 0);
  return {
    meta: merged,
    stats: { chunks: chunks.length, returned, located, unlocatable, distinct: merged.length, metaChars, metaPct: spineText.length ? metaChars / spineText.length : 0 },
  };
}

// buildMain(spineText, metaSpans, tokens) -> { mainText, runs }
//   main is the VERBATIM COMPLEMENT of the spine minus meta spans. Each run keeps
//   its spineRange (exact source mapping) + page (from covering tokens). The
//   readable mainText additionally applies a deterministic SEAM-CLEANUP at each
//   meta-removal junction, collapsing the orphaned punctuation a lifted locator
//   leaves behind ("Callais, , to resolve" -> "Callais, to resolve";
//   "Gingles, ." -> "Gingles."). The cleanup never rewrites words — it only trims
//   orphaned separators at boundaries; spineRange stays exact, so coordinate
//   traceability is unaffected (outStart/outEnd may drift <=2 chars at a seam).
function buildMain(spineText, metaSpans, tokens) {
  const spans = (metaSpans || []).slice().sort((a, b) => a.start - b.start);
  // a span may carry `marker` (e.g. a nonlang region's "⟦nl3 · table · p5⟧"):
  // the marker is emitted in the separator space where the span was lifted, on
  // its own line, never inside a run — runs stay verbatim slices.
  const gaps = []; const gapMarks = []; let pos = 0; let pending = [];
  for (const s of spans) {
    if (s.start > pos) { gaps.push([pos, s.start]); gapMarks.push(pending); pending = []; }
    if (s.marker) pending.push(s.marker);
    pos = Math.max(pos, s.end);
  }
  if (pos < spineText.length) { gaps.push([pos, spineText.length]); gapMarks.push(pending); pending = []; }

  // page lookup: first token covering an offset
  const tokAt = (off) => {
    if (!tokens || !tokens.length) return null;
    // leftmost token whose range covers or follows off (token.end > off)
    let lo = 0, hi = tokens.length - 1, best = null;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (tokens[m].end > off) { best = tokens[m]; hi = m - 1; } else lo = m + 1; }
    return best;
  };

  let mainText = "";
  const runs = [];
  for (let i = 0; i < gaps.length; i++) {
    let txt = spineText.slice(gaps[i][0], gaps[i][1]);
    if (i === 0) txt = txt.replace(/^\s+/, "");
    if (i > 0) {
      const aTrim = mainText.replace(/\s+$/, "");
      let bTrim = txt.replace(/^\s+/, "");
      const lc = aTrim.slice(-1), fc = bTrim.slice(0, 1);
      let sep = " ";
      if (",;:".includes(lc) && ".;:".includes(fc)) { mainText = aTrim.slice(0, -1); sep = ""; }     // ", ." -> "."
      else if (lc === "," && fc === ",") { mainText = aTrim; bTrim = bTrim.slice(1).replace(/^\s+/, ""); sep = " "; } // ", ," -> ", "
      else if (lc === "(" && fc === ")") { mainText = aTrim.slice(0, -1); bTrim = bTrim.slice(1); sep = ""; }        // "( )" -> ""
      else if (lc === "," && fc === ")") { mainText = aTrim.slice(0, -1); sep = ""; }   // "Callais, )" -> "Callais)"
      else if (".!?".includes(lc) && fc === "." && !/^\.\s*\./.test(bTrim)) { mainText = aTrim; bTrim = bTrim.slice(1).replace(/^\s+/, ""); sep = bTrim ? " " : ""; }  // "inquiry. ." (orphan terminal period from a lifted string cite) -> "inquiry." ; ". . ." legal ellipsis preserved
      else if (".,;:)".includes(fc)) { mainText = aTrim; sep = ""; }   // no space before punctuation
      else if (lc === "(") { mainText = aTrim; sep = ""; }             // no space after open paren
      else { mainText = aTrim; sep = " "; }
      mainText += sep;
      txt = bTrim;
    }
    const marks = gapMarks[i] || [];
    if (marks.length) {
      mainText = mainText.replace(/[ \t]+$/, "");
      mainText += (mainText && !mainText.endsWith("\n") ? "\n" : "") + marks.join("\n") + "\n";
    }
    if (!txt) continue;
    const outStart = mainText.length;
    mainText += txt;
    const tk = tokAt(gaps[i][0]);
    runs.push({ spineStart: gaps[i][0], spineEnd: gaps[i][1], outStart, outEnd: mainText.length, page: tk ? tk.page : null });
  }
  if (pending.length) mainText += (mainText && !mainText.endsWith("\n") ? "\n" : "") + pending.join("\n") + "\n";
  // tidy residual double spaces / space-before-punct introduced nowhere else
  return { mainText, runs };
}

// ---- coordinate regions: map a spine char range -> per-line page+bbox rects ----
function spanRegions(tokens, start, end) {
  if (!tokens || !tokens.length) return [];
  const byLine = new Map();
  for (const t of tokens) {
    if (t.end <= start || t.start >= end) continue;
    const key = t.page + ":" + Math.round(t.bbox[1] / 2);
    const r = byLine.get(key);
    if (!r) byLine.set(key, { page: t.page, x0: t.bbox[0], y0: t.bbox[1], x1: t.bbox[2], y1: t.bbox[3] });
    else { r.x0 = Math.min(r.x0, t.bbox[0]); r.y0 = Math.min(r.y0, t.bbox[1]); r.x1 = Math.max(r.x1, t.bbox[2]); r.y1 = Math.max(r.y1, t.bbox[3]); }
  }
  return [...byLine.values()].map((r) => ({
    page: r.page,
    bbox: [Math.round(r.x0 * 100) / 100, Math.round(r.y0 * 100) / 100, Math.round(r.x1 * 100) / 100, Math.round(r.y1 * 100) / 100],
  }));
}

// Abbreviation-aware sentence boundary (same shape as cleanr-refs.isHardStop):
// a "." closes a sentence only when followed by space + a capital/quote/paren and
// the preceding token isn't an initial or known abbreviation. Without this the
// citing context for legal/title-heavy text shears at "U. S.", "v.", "Prof." …
// The spine uses blank lines (\n\n) between paragraphs and no lone "\n", so a
// newline doubles as the paragraph boundary.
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
// citing context = the sentence in the spine containing the span
function sentenceBoundsAround(spineText, start, end) {
  let a = start;
  while (a > 0) {
    if (spineText[a - 1] === "\n") break;            // paragraph boundary
    if (v3HardStop(spineText, a - 1)) break;          // abbreviation-aware sentence start
    a--;
  }
  let b = end;
  while (b < spineText.length) {
    if (spineText[b] === "\n") break;                 // paragraph boundary
    if (v3HardStop(spineText, b)) { b++; break; }     // include the terminal period
    b++;
  }
  return [a, b];
}
function sentenceAround(spineText, start, end) {
  const [a, b] = sentenceBoundsAround(spineText, start, end);
  return spineText.slice(a, b).replace(/\s+/g, " ").trim();
}

// citing sentence with EVERY meta span excised (the unified meta.txt shape:
// the sentence as it reads in main, not as laid out with citations inline).
// Seam cleanup is deterministic: empty parens/brackets and orphaned
// punctuation left by lifted spans are collapsed, never reworded.
function citingSentence(spineText, allSpans, start, end) {
  const [a, b] = sentenceBoundsAround(spineText, start, end);
  let s = "", cur = a;
  for (const sp of allSpans) {
    if (sp.end <= a || sp.start >= b || sp.end <= cur) continue;
    if (sp.start > cur) s += spineText.slice(cur, sp.start);
    cur = Math.max(cur, sp.end);
  }
  if (cur < b) s += spineText.slice(cur, b);
  return s.replace(/\s+/g, " ")
    .replace(/[([]\s*[;,]?\s*[)\]]/g, "")
    .replace(/\s+([.,;:!?)\]])/g, "$1")
    .replace(/([([])\s+/g, "$1")
    .replace(/([,;])\s*\1+/g, "$1")
    .replace(/\s+/g, " ").trim();
}

// ---- non-language spans: map detected regions (page+bbox) to token runs ----
// A token belongs to a region when its bbox center falls inside the region's
// bbox on the same page. Contiguous token-index runs become char spans typed
// "nonlang" with a reading-order marker on the first run, so buildMain lifts
// the region's text out of main and leaves "⟦nl3 · table · p5⟧" in its place.
// Text-free regions (pure images/figures) yield a zero-width marker span at
// the extractor's reading-order anchorPos.
function nonlangSpans(tokens, regions) {
  const byPage = new Map();
  (tokens || []).forEach((t, i) => {
    if (!byPage.has(t.page)) byPage.set(t.page, []);
    byPage.get(t.page).push(i);
  });
  const out = [];
  for (const r of (regions || [])) {
    if (!r || !r.bbox) continue;
    const [rx0, ry0, rx1, ry1] = r.bbox;
    const marker = "⟦" + (r.id || "nl?") + " · " + (r.kind || "figure") + " · p" + ((r.page | 0) + 1) + "⟧";
    const idx = (byPage.get(r.page) || []).filter((i) => {
      const b = tokens[i].bbox;
      const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
      return cx >= rx0 && cx <= rx1 && cy >= ry0 && cy <= ry1;
    });
    if (!idx.length) {
      if (r.anchorPos != null) out.push({ start: r.anchorPos, end: r.anchorPos, type: "nonlang", marker, regionId: r.id });
      continue;
    }
    let runStart = idx[0], prev = idx[0]; let first = true;
    for (let k = 1; k <= idx.length; k++) {
      if (k < idx.length && idx[k] === prev + 1) { prev = idx[k]; continue; }
      out.push({ start: tokens[runStart].start, end: tokens[prev].end, type: "nonlang", marker: first ? marker : null, regionId: r.id });
      first = false;
      if (k < idx.length) { runStart = idx[k]; prev = idx[k]; }
    }
  }
  out.sort((a, b) => a.start - b.start || b.end - a.end);
  return out;
}

function normWork(w) { return (w || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }

const GENERIC_WORK = /^(id|ibid|supra|infra|ibidem)$/;

// reconcile located meta spans into per-external-work entries (deterministic):
//  1. antecedent resolution — "Id."/"Ibid." (generic or null work) inherit the
//     most recent full citation's work, in document order (legal Id. semantics);
//  2. substring-merge — a short surname ("Callais") folds into the one longer
//     name that contains it ("Louisiana v. Callais"); ambiguous shorts stay put.
function reconcileMeta(metaSpans, spineText, tokens) {
  const spans = metaSpans.slice().sort((a, b) => a.start - b.start);
  // (1) antecedent resolution in document order
  let lastWork = null;
  for (const s of spans) {
    const w = (s.work || "").trim();
    const generic = !w || GENERIC_WORK.test(normWork(w)) || /^\s*(id|ibid)\b/i.test(s.text || "");
    if (generic && lastWork) s._work = lastWork;
    else { s._work = w || null; if (w && !GENERIC_WORK.test(normWork(w))) lastWork = w; }
  }
  // (2) substring-merge: a short name folds into its unique longer superset
  const norms = [...new Set(spans.map((s) => normWork(s._work)).filter(Boolean))];
  const mergeTo = new Map();
  for (const a of norms) {
    const at = a.split(" ").filter(Boolean);
    const supers = norms.filter((b) => b !== a && b.split(" ").length > at.length && at.every((tok) => b.split(" ").includes(tok)));
    if (supers.length === 1) mergeTo.set(a, supers[0]);
  }
  const canonNorm = (n) => { let c = n; const seen = new Set(); while (mergeTo.has(c) && !seen.has(c)) { seen.add(c); c = mergeTo.get(c); } return c; };
  const groups = new Map();
  for (const s of spans) {
    const base = normWork(s._work);
    const key = base ? canonNorm(base) : ("~" + s.type + ":" + (s.text || "").slice(0, 24));
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  const entries = [];
  for (const [, occ] of groups) {
    occ.sort((a, b) => a.start - b.start);
    const canonSpan = occ.filter((o) => ["library", "record", "biblio"].includes(o.type))
      .sort((a, b) => (b.text || "").length - (a.text || "").length)[0] || occ[0];
    entries.push({
      work: occ.map((o) => o._work).filter(Boolean).sort((a, b) => b.length - a.length)[0] || null,
      type: canonSpan.type,
      citation: canonSpan.text,
      count: occ.length,
      occurrences: occ.map((o) => ({
        text: o.text, type: o.type, spineStart: o.start, spineEnd: o.end,
        regions: spanRegions(tokens, o.start, o.end),
        context: sentenceAround(spineText, o.start, o.end),
        sentence: citingSentence(spineText, spans, o.start, o.end),
      })),
    });
  }
  entries.sort((a, b) => a.occurrences[0].spineStart - b.occurrences[0].spineStart);
  entries.forEach((e, i) => { e.id = i + 1; });
  return entries;
}

// assemble the canonical .cleanr artifact
function assembleCleanr(spineText, tokens, layout, metaSpans, source) {
  const { mainText, runs } = buildMain(spineText, metaSpans, tokens);
  for (const r of runs) r.regions = spanRegions(tokens, r.spineStart, r.spineEnd);
  const meta = reconcileMeta(metaSpans, spineText, tokens);
  return {
    version: 3,
    source: source || {},
    main: { text: mainText, runs },
    meta,
    nonlang: (layout && layout.nonlang) || [],
    structure: {
      bodySize: layout && layout.bodySize,
      anchors: (layout && layout.anchors) || [],
      furnitureCount: ((layout && layout.furniture) || []).length,
    },
  };
}

module.exports = {
  DEFAULT_META_PROMPT_V3,
  canon, buildFold, buildTight, locate, chunkText, parseTagArray,
  tagChunk, runMetaTagger, buildMain,
  spanRegions, sentenceBoundsAround, sentenceAround, citingSentence, nonlangSpans, reconcileMeta, assembleCleanr,
};
