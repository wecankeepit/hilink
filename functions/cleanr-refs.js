"use strict";
// cleanr — author–year reference reconciliation (deterministic core).
//
// Unifies the two halves of a citation that the meta-tagger currently captures
// as SEPARATE entries: the in-text call-out ("(Smit et al., 2020b)") and its
// full bibliography entry ("Akshay Smit, … 2020b. …"). Output: one reference
// object per bibliography entry, carrying its index label + every call-out span.
// Everything downstream (pdf.md full-ref substitution, meta.txt header+sentences,
// sidebar index, alphabetization) derives from this table.
//
// Pure functions (browser + node). Proven 63/63 cite-match on the RadEval paper.

// A publication year is 19xx/20xx + optional a/b suffix, followed by a period —
// distinct from an arXiv id (arXiv:2104.x) or a page range.
const PUBYEAR_TOK = /(?:^|[^:.\d])((?:19|20)\d{2}[a-z]?)\.\s/;
const PUBYEAR_HAS = /\b(19|20)\d{2}[a-z]?\.\s/;

function isInitial(t) { return /^[A-Z]\.?$/.test(t); }
function norm(s) { return (s || "").replace(/[^A-Za-zÀ-ÿ-]/g, "").toLowerCase(); }

// ---- bibliography region + entry parsing ---------------------------------
// Find the References section: a lone "References" line, then bound the block
// STRUCTURALLY — it runs through the last paragraph that reads like a reference
// entry, NOT to a positional guess about what follows (so a post-bibliography
// appendix is left out of the block, hence kept in main). Returns
// [startLine, endLine] (line indices) or null. endLine is exclusive.
//
// A paragraph is "entry-like" when it begins with an author-ish capital and
// carries a publication-year token ("… 2024.") or is a bare URL/DOI entry —
// the signature that distinguishes a bibliography list from appendix prose,
// tables, or score dumps. We take the LAST entry-like paragraph's end as the
// block boundary; interior continuation fragments are swallowed automatically.
const ENTRY_YEAR = /\b(?:19|20)\d{2}[a-z]?\.(?:\s|$)/;
function detectBibRegion(lines) {
  let start = -1;
  for (let i = 0; i < lines.length; i++) if (/^\s*references\s*$/i.test(lines[i])) start = i + 1;
  if (start < 0) return null;
  // segment [start, EOF) into blank-line-separated paragraphs (line ranges)
  const paras = []; let a = null;
  for (let i = start; i <= lines.length; i++) {
    const blank = i >= lines.length || /^\s*$/.test(lines[i]);
    if (blank) { if (a != null) { paras.push([a, i]); a = null; } }
    else if (a == null) a = i;
  }
  const entryLike = (p) => {
    const t = lines.slice(p[0], p[1]).join(" ").replace(/\s+/g, " ").trim();
    if (!/^[A-ZÀ-Ý"'(]/.test(t)) return false;
    return ENTRY_YEAR.test(t) || (URL_RE.test(t) && t.length < 400);
  };
  let end = -1;
  for (const p of paras) if (entryLike(p)) end = p[1];
  return [start, end < 0 ? lines.length : end];
}

// Segment the references block into entries, healing column/page-break splits:
// a fragment starts a NEW entry only if it begins with an author-ish capital AND
// the running entry already carries a publication year+period; otherwise it is a
// continuation and gets appended.
function segmentEntries(blockText) {
  const frags = blockText.split(/\n\s*\n/).map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  const out = [];
  for (const f of frags) {
    const startsName = /^[A-ZÀ-Ý]/.test(f) && !/^(and |in |preprint|proceedings|arxiv|http|pages|volume)/i.test(f);
    const prev = out[out.length - 1];
    if (!prev || (startsName && PUBYEAR_HAS.test(prev))) out.push(f);
    else out[out.length - 1] = prev + " " + f;
  }
  return out;
}

function yearOf(entry) { const m = entry.match(PUBYEAR_TOK); return m ? m[1] : null; }

// First-author surname tokens (keep last two for compound surnames like
// "Zambrano Chaves" / "Ben Abacha"); drop given-name initials.
function surnamesOf(entry) {
  const y = yearOf(entry);
  const head = (y ? entry.slice(0, entry.indexOf(y)) : entry).split(/,| and /)[0];
  const toks = head.split(/\s+/).filter((t) => /[A-Za-zÀ-ÿ]/.test(t) && !isInitial(t) && t.length > 1);
  return toks.slice(-2).map(norm).filter(Boolean);
}

// URL-only references (no author/year) → digital. Else analog.
const URL_RE = /\bhttps?:\/\/[^\s)]+/i;
function isUrlOnly(entry) { return URL_RE.test(entry) && !yearOf(entry); }
function stripUrl(u) { return (u.match(URL_RE) || [u])[0].replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/[.,;]+$/, ""); }

// Index label: analog → "Surname Year(suffix)"; digital → host/path (URL-stripped).
function indexLabel(entry, year, surnames) {
  if (isUrlOnly(entry)) return stripUrl(entry);
  const sn = surnames[surnames.length - 1] || surnames[0] || "?";
  const cap = sn.charAt(0).toUpperCase() + sn.slice(1);
  return cap + (year ? " " + year : "");
}

function parseBibliography(text) {
  const lines = text.split("\n");
  const region = detectBibRegion(lines);
  if (!region) return { entries: [], region: null };
  const block = lines.slice(region[0], region[1]).join("\n");
  const entries = segmentEntries(block).map((full) => {
    const year = yearOf(full);
    const surnames = surnamesOf(full);
    return { full, year, surnames, digital: isUrlOnly(full), index: indexLabel(full, year, surnames) };
  }).filter((e) => e.year && e.surnames.length || e.digital);
  return { entries, region };
}

// ---- in-text citation parsing --------------------------------------------
// Parenthetical "(Surname[ Surname2] et al./and X, YYYYx; …)" and woven
// "Surname[ Surname2] et al. (YYYYx)". Returns {surname, year, start, end, raw}.
function parseCites(body) {
  const cites = [];
  for (const m of body.matchAll(/\(([^()]*\b\d{4}[a-z]?\b[^()]*)\)/g)) {
    const inner = m[1]; let off = m.index + 1;
    for (const part of inner.split(";")) {
      const pm = part.match(/([A-ZÀ-Ý][A-Za-zÀ-ÿ-]+)(?:\s+([A-ZÀ-Ý][A-Za-zÀ-ÿ-]+))?(?:\s+(?:et al\.?|and [A-ZÀ-Ý][A-Za-zÀ-ÿ]+))?,?\s*(\d{4}[a-z]?)/);
      if (pm) {
        const sIdx = off + part.indexOf(pm[0]);
        cites.push({ surname: norm(pm[1]), surname2: norm(pm[2] || ""), year: pm[3], start: sIdx, end: sIdx + pm[0].length, raw: pm[0].trim() });
      }
      off += part.length + 1;
    }
  }
  for (const m of body.matchAll(/([A-ZÀ-Ý][A-Za-zÀ-ÿ-]+)(?:\s+([A-ZÀ-Ý][A-Za-zÀ-ÿ-]+))?(?:\s+et al\.?|\s+and [A-ZÀ-Ý][A-Za-zÀ-ÿ]+)?\s*\((\d{4}[a-z]?)\)/g)) {
    cites.push({ surname: norm(m[1]), surname2: norm(m[2] || ""), year: m[3], start: m.index, end: m.index + m[0].length, raw: m[0].trim() });
  }
  return cites.sort((a, b) => a.start - b.start);
}

// ---- reconcile -----------------------------------------------------------
// Match each cite to a bibliography entry by (year, surname ∈ entry surnames).
// bibliography-only: a reference appears iff it has a full entry. Returns the
// reference table (entries that were cited ≥1×) with their call-out spans.
function reconcile(text) {
  const { entries, region } = parseBibliography(text);
  // Parse cites everywhere EXCEPT inside the bibliography block — cites can sit
  // before it (body) or after it (appendix), so we make no positional
  // assumption. Offsets stay full-text relative (citingSentences scans `text`).
  const reg = bibRegionChars(text);
  const cites = parseCites(text).filter((c) => !reg || c.start < reg[0] || c.start >= reg[1]);

  const find = (c) => entries.find((e) => e.year === c.year &&
    (e.surnames.includes(c.surname) || (c.surname2 && e.surnames.includes(c.surname2))));
  for (const e of entries) e._spans = [];
  const unmatched = [];
  for (const c of cites) { const e = find(c); if (e) e._spans.push(c); else unmatched.push(c); }

  const refs = entries.filter((e) => e._spans.length)
    .map((e) => ({ full: e.full, index: e.index, digital: e.digital, year: e.year, surnames: e.surnames, spans: e._spans }));
  return { references: refs, unmatched, allEntries: entries, cites, region };
}

// reconcile against ENTRIES supplied by the LLM reader (cleanr-refblocks) rather
// than the deterministic bibliography parse. `entries` carry style-robust
// surnames/year; `regions` are the char ranges the entries occupy (excised from
// main). Cites inside a region are skipped; matching + output shape mirror
// reconcile() so every downstream consumer is unchanged.
function reconcileWith(text, entries, regions) {
  const regs = (regions || []).filter((r) => r && r[1] > r[0]);
  const inRegion = (o) => regs.some((r) => o >= r[0] && o < r[1]);
  const cites = parseCites(text).filter((c) => !inRegion(c.start));
  const find = (c) => entries.find((e) => e.year === c.year &&
    (e.surnames.includes(c.surname) || (c.surname2 && e.surnames.includes(c.surname2))));
  for (const e of entries) e._spans = [];
  const unmatched = [];
  for (const c of cites) { const e = find(c); if (e) e._spans.push(c); else unmatched.push(c); }
  const refs = entries.filter((e) => e._spans.length)
    .map((e) => ({ full: e.full, index: e.index, digital: e.digital, year: e.year, surnames: e.surnames, spans: e._spans }));
  return { references: refs, unmatched, allEntries: entries, cites, regions: regs };
}

// ---- citing sentences (markers stripped) ---------------------------------
// A period does NOT end a sentence when it is an abbreviation/initial: a single
// capital initial ("M."), a scholarly/Latin/legal abbreviation ("et al.",
// "e.g.", "ibid.", "v."), a capitalized title/org/month ("Prof.", "Univ.",
// "Inc.", "Sept."), or when it is followed by a lowercase letter / digit
// (mid-token, e.g. "U. S. 460", "approx. 50%"). Bias toward NOT splitting: an
// over-long citing sentence (bounded by the surrounding blank line) keeps its
// context, whereas a false split truncates it mid-clause.
// Case-insensitive (rarely a sentence-final English word): Latin/scholarly +
// the legal case separator "v."/"vs.".
const ABBR_CI = /\b(?:al|et al|e\.?g|i\.?e|etc|v|vs|viz|cf|ibid|id|seq|ca|resp|approx|cap|fig|figs|eq|eqs|ref|refs|tab|tbl|tbls|thm|lem|cor|prop|def|defs|no|nos|vol|vols|ed|eds|pp|ch|chap|sec|sect|para|paras)\.?$/i;
// Case-sensitive (capitalized titles, organizations, months — the lowercase
// forms are ordinary words that legitimately end sentences).
const ABBR_CS = /\b(?:[A-Z]|Dr|Mr|Mrs|Ms|Prof|St|Rev|Hon|Sen|Rep|Gen|Col|Sgt|Lt|Jr|Sr|Univ|Dept|Inst|Co|Corp|Inc|Ltd|Cong|Stat|Supp|App|Cir|Ct|Dist|Natl|Intl|Assn|Mt|Ave|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec)\.?$/;
function isHardStop(text, i) {
  if (!/[.!?]/.test(text[i])) return false;
  const after = text.slice(i + 1, i + 3);
  if (!/^["')\]]?\s/.test(after)) return false;            // must be followed by space (allow close-quote)
  const next = (after.match(/\S/) || [""])[0];
  if (next && !/[A-ZÀ-Ý“"(]/.test(next)) return false;       // next sentence starts capital/quote/paren
  const pre = text.slice(Math.max(0, i - 9), i + 1);         // window fits the longest abbreviation + a boundary char
  if (ABBR_CI.test(pre) || ABBR_CS.test(pre)) return false;
  return true;
}
// Extract the sentence in `body` containing [start,end) via abbreviation-aware
// boundary scan.
function sentenceAt(body, start, end) {
  let a = start;
  while (a > 0) { if (a >= 2 && /\n\n/.test(body.slice(a - 2, a))) break; if (isHardStop(body, a - 1)) break; a--; }
  let b = end;
  while (b < body.length) { if (/\n\n/.test(body.slice(b, b + 2))) break; if (isHardStop(body, b)) { b++; break; } b++; }
  return body.slice(a, b).replace(/\s+/g, " ").trim();
}
// Remove ALL citation apparatus: parenthetical year-cites and woven "(YYYY)"
// locators. Grammatically-woven author names are left intact.
function stripMarkers(sentence) {
  return sentence
    .replace(/\s*\([^()]*\b(?:19|20)\d{2}[a-z]?\b[^()]*\)/g, "")  // (Author, 2020; …)
    .replace(/\s*\(\d{4}[a-z]?\)/g, "")                            // woven (2021)
    .replace(/\s{2,}/g, " ").replace(/\s+([.,;:])/g, "$1").trim();
}
// Citing sentences for a reference, deduped, markers stripped. Driven by the
// reconciled call-out offsets (reliable) rather than re-splitting the whole body.
function citingSentences(body, ref) {
  const seen = new Set(); const out = [];
  for (const sp of ref.spans) {
    const raw = sentenceAt(body, sp.start, sp.end);
    const clean = stripMarkers(raw);
    const key = clean.toLowerCase();
    if (clean && !seen.has(key)) { seen.add(key); out.push(clean); }
  }
  return out;
}

// ---- meta.txt rendering --------------------------------------------------
// Alphabetized; each entry = <reference> full text </reference> + citing
// sentences (all markers stripped), one per line.
function renderMetaTxt(text) {
  const { references } = reconcile(text);
  const body = text; // citing-sentence offsets are full-text relative
  const sortKey = (r) => r.digital ? "zzz" + r.index.toLowerCase() : (r.surnames[r.surnames.length - 1] || "") + " " + (r.year || "");
  const sorted = references.slice().sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  return sorted.map((r) => {
    const sents = citingSentences(body, r);
    return `<reference index="${r.index}">\n${r.full}\n</reference>\n` + sents.map((s) => s).join("\n");
  }).join("\n\n");
}

// ---- derived outputs for the pipeline ------------------------------------
// Char offsets [start,end] of the bibliography region (incl. the "References"
// header line) so it can be sliced out, or null.
function bibRegionChars(text) {
  const lines = text.split("\n");
  const region = detectBibRegion(lines);
  if (!region) return null;
  // start = beginning of the "References" header line (region[0]-1)
  const before = lines.slice(0, region[0] - 1).join("\n");
  const start = before.length ? before.length + 1 : 0; // +1 for the newline
  const through = lines.slice(0, region[1]).join("\n");
  return [start, through.length];
}

// Char offset of the start of line index L (mirrors bibRegionChars' arithmetic).
function lineStartChar(lines, L) {
  if (L <= 0) return 0;
  return lines.slice(0, L).join("\n").length + 1;
}

// Front-matter region(s) to excise from main: the venue/preprint BANNER (e.g.
// "Preprint. Under review.", "Published as a conference paper at ICLR 2025")
// and the AUTHOR / affiliation / email / URL block — both document furniture,
// not the document's own prose. The TITLE is kept (it IS the document's own),
// as is everything from the Abstract onward. Returns [] unless there is a
// confident "Abstract" header AND the author block is non-prose, so we never
// strip the abstract or body. Header-less papers (no "Abstract") are left intact.
//
// Returns up to two [start,end] ranges: the banner (before the title) and the
// author block (title→Abstract). The title paragraph between them is preserved.
const FRONT_BANNER = /^\s*(preprint\b|under review\b|published as\b|accepted (at|to|as)\b|to appear\b|under submission\b|submitted to\b|arxiv:|©|copyright\b|proceedings of\b|technical report\b|draft\b|\d{1,2}(st|nd|rd|th)? [a-z]+ \d{4}\b)/i;
// "prose" = at least two sentence boundaries (period/!/? then space + capital);
// an author/affiliation block has none, an abstract has many — the safety gate.
function looksProse(s) {
  const m = s.match(/[.!?]["')]?\s+[A-Z]/g);
  return (m ? m.length : 0) >= 2;
}
function frontMatterRegions(text) {
  const lines = text.split("\n");
  // paragraphs = blank-line-separated line ranges [a,b) (b exclusive)
  const paras = []; let a = null;
  for (let i = 0; i <= lines.length; i++) {
    const blank = i >= lines.length || !lines[i].trim();
    if (blank) { if (a != null) { paras.push([a, i]); a = null; } }
    else if (a == null) a = i;
  }
  if (!paras.length) return [];
  // skip leading banner paragraphs; the next paragraph is the title
  let p = 0; while (p < paras.length && FRONT_BANNER.test(lines.slice(paras[p][0], paras[p][1]).join(" "))) p++;
  if (p >= paras.length) return [];
  const titlePara = paras[p];
  // find a confident "Abstract" header after the title
  let abs = -1;
  for (let j = titlePara[1]; j < Math.min(lines.length, titlePara[1] + 80); j++) {
    if (/^\s*abstract\b\s*$/i.test(lines[j]) || /^\s*abstract\s*[.:—–-]/i.test(lines[j])) { abs = j; break; }
  }
  if (abs <= titlePara[1]) return [];
  const authorStart = lineStartChar(lines, titlePara[1]), authorEnd = lineStartChar(lines, abs);
  if (authorEnd <= authorStart) return [];
  if (looksProse(text.slice(authorStart, authorEnd))) return [];  // never strip prose
  const out = [];
  const bannerEnd = lineStartChar(lines, titlePara[0]);
  if (bannerEnd > 0) out.push([0, bannerEnd]);          // banner before the title
  out.push([authorStart, authorEnd]);                    // authors/affiliations/emails/URLs
  return out;
}

// Digital locators living in the (excised) front-matter — a code repo / project
// page / dataset URL is a pointer to ANOTHER document, i.e. meta, not prose, so
// rather than dropping it with the author block we surface it as a meta entry.
// Returns deduped entries shaped for the meta table; [] when there is no
// front-matter or it carries no URLs.
const FRONT_URL_RE = /\b(?:https?:\/\/|www\.)[^\s)>\]]+/gi;
function frontMatterLocators(text) {
  const out = []; const seen = new Set();
  for (const [s, e] of frontMatterRegions(text)) {
    for (const m of text.slice(s, e).matchAll(FRONT_URL_RE)) {
      const url = m[0].replace(/[.,;]+$/, "");
      const key = url.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "");
      if (key.length < 4 || seen.has(key)) continue;
      seen.add(key);
      out.push({ reference: url, index: stripUrl(url), kind: "digital", citingSentences: [] });
    }
  }
  return out;
}

// ── Web/news-article furniture ────────────────────────────────────────────
// Article PDFs saved from a browser/reader open with a uniform preamble
// (`‹author(s)› ‹dateline›` / `‹title›` / `‹canonical URL›`) and carry
// recommendation widgets, share/subscribe CTAs, photo credits, author-bio
// blocks, and browser print headers/footers — none of it the document's own
// prose. The detectors below return [start,end] regions to excise from main
// (the TITLE between byline and URL is preserved). All are paragraph-based and
// deliberately conservative so they never fire on academic papers.

function paragraphRanges(lines) {
  const paras = []; let a = null;
  for (let i = 0; i <= lines.length; i++) {
    const blank = i >= lines.length || !lines[i].trim();
    if (blank) { if (a != null) { paras.push([a, i]); a = null; } }
    else if (a == null) a = i;
  }
  return paras;
}

const DATELINE = /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2},\s+\d{4}\s*$/;
const URL_PARA = /^(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S+$/i;
const FRONT_CHROME = /^(?:listen|seek\b|you['’]re reading\b|share\b|save\b|gift (?:article|this)\b)/i;
// audio-player timestamp glued to the first body sentence, e.g. "0:007:52 In the…"
const PLAYER_TS = /^\s*\d{1,2}:\d{2}\d?:?\d{0,2}\s+(?=[A-Z“"])/;

// The bare canonical-URL paragraph of a web article (its own address), or null.
function webCanonicalUrl(text) {
  const lines = (text || "").split("\n");
  const paras = paragraphRanges(lines);
  if (paras.length < 3) return null;
  const pt = (p) => lines.slice(paras[p][0], paras[p][1]).join(" ").trim();
  if (!DATELINE.test(pt(0))) return null;
  for (let p = 1; p < Math.min(paras.length, 5); p++) if (URL_PARA.test(pt(p))) return pt(p);
  return null;
}

// Leading byline/dateline paragraph + the canonical-URL paragraph (and any
// player/section chrome trailing the URL). Fires only when paragraph 1 ends
// with a `Month D, YYYY` dateline AND a bare canonical-URL paragraph follows
// within the first few paragraphs. The title paragraph(s) in between are kept.
function webFrontMatterRegion(text) {
  const lines = (text || "").split("\n");
  const paras = paragraphRanges(lines);
  if (paras.length < 3) return [];
  const pt = (p) => lines.slice(paras[p][0], paras[p][1]).join(" ").trim();
  if (!DATELINE.test(pt(0))) return [];
  let urlPara = -1;
  for (let p = 1; p < Math.min(paras.length, 5); p++) if (URL_PARA.test(pt(p))) { urlPara = p; break; }
  if (urlPara < 0) return [];
  const out = [[lineStartChar(lines, paras[0][0]), lineStartChar(lines, paras[0][1])]];
  let q = urlPara + 1;
  while (q < paras.length && FRONT_CHROME.test(pt(q)) && pt(q).length < 40) q++;
  let end = q < paras.length ? lineStartChar(lines, paras[q][0]) : text.length;
  const m = text.slice(end).match(PLAYER_TS);  // strip a leading player timestamp from the body para
  if (m) end += m[0].length;
  out.push([lineStartChar(lines, paras[urlPara][0]), end]);
  return out;
}

// High-precision news-furniture section markers (curated to never match an
// academic section header — "Related Work" etc. is deliberately excluded).
const FURNITURE_MARK = /^(?:recommended reading|related stories|related articles|more from\b|most popular\b|most read\b|about the author|about this story|explore more topics|you might also like|sign up for\b|subscribe to\b|follow topics|comments?$|share this (?:article|story)|advertisement$)/i;
const PHOTO_CREDIT = /^(?:credit\s*\.{2,}|credit:|photo(?:graph)?s? by\b|illustration by\b|image:\s|getty images\b)/i;
function isProseLine(s) {
  const t = (s || "").trim();
  return /[.!?]["'”’)\]]?$/.test(t) && t.split(/\s+/).length >= 8;
}

// Recommendation/CTA/comment widgets, photo credits and trailing credit/bio
// blocks. A marker in the body's last fifth takes everything to EOF (trailing
// section); a mid-article marker takes only the widget run up to the next prose
// paragraph (so the body resumes intact). Photo credits are single-paragraph.
function furnitureRegions(text) {
  const lines = (text || "").split("\n");
  const paras = paragraphRanges(lines);
  if (!paras.length) return [];
  const pt = (p) => lines.slice(paras[p][0], paras[p][1]).join(" ").trim();
  const start = (p) => lineStartChar(lines, paras[p][0]);
  const after = (p) => (p + 1 < paras.length ? lineStartChar(lines, paras[p + 1][0]) : text.length);
  const out = [];
  for (let p = 0; p < paras.length; p++) {
    const t = pt(p);
    if (FURNITURE_MARK.test(t) && !isProseLine(t)) {
      if (p >= paras.length * 0.8) { out.push([start(p), text.length]); break; }
      let q = p + 1;
      while (q < paras.length && !isProseLine(pt(q))) q++;
      out.push([start(p), q < paras.length ? start(q) : text.length]);
      p = q - 1; continue;
    }
    if (PHOTO_CREDIT.test(t) && !isProseLine(t)) out.push([start(p), after(p)]);
  }
  return out;
}

// Browser "Save as PDF" running header (`M/D/YY, H:MM AM ‹page title›`) and
// footer (`‹url›… N/M`). These repeat per page; multi-page furniture is also
// caught geometrically by the extractor, but single-page exports are not.
const PRINT_HEADER = /^\d{1,2}\/\d{1,2}\/\d{2,4},\s*\d{1,2}:\d{2}\s*(?:[AP]M)\b/i;
function printChromeRegions(text) {
  const lines = (text || "").split("\n");
  const paras = paragraphRanges(lines);
  const out = [];
  for (let p = 0; p < paras.length; p++) {
    const t = lines.slice(paras[p][0], paras[p][1]).join(" ").trim();
    const header = PRINT_HEADER.test(t) && t.length < 140 && !/[.!?:]$/.test(t);
    const footer = /https?:\/\/\S+/.test(t) && /(?:…|\.{2,})?\s*\d+\/\d+\s*$/.test(t) && t.length < 400;
    if (header || footer) out.push([lineStartChar(lines, paras[p][0]), p + 1 < paras.length ? lineStartChar(lines, paras[p + 1][0]) : text.length]);
  }
  return out;
}

// Everything that should be lifted from main but is NOT a meta entry: academic
// front-matter + web preamble + news furniture + print chrome. Sorted/merged.
function boilerplateRegions(text) {
  const regs = [
    ...frontMatterRegions(text), ...webFrontMatterRegion(text),
    ...furnitureRegions(text), ...printChromeRegions(text),
  ].filter((r) => r && r[1] > r[0]).sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of regs) { const last = merged[merged.length - 1]; if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else merged.push([r[0], r[1]]); }
  return merged;
}

// The reference region(s) to excise from main, as a sorted/merged [start,end]
// list. Defaults to the deterministic single bibliography block; callers on the
// LLM reader path pass explicit regions (which may be multiple, anywhere).
function refRegions(text, opts) {
  let regs = (opts && opts.regions) || null;
  if (!regs) { const r = bibRegionChars(text); regs = r ? [r] : []; }
  regs = regs.filter((r) => r && r[1] > r[0]).slice().sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of regs) { const last = merged[merged.length - 1]; if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else merged.push([r[0], r[1]]); }
  return merged;
}

// All region(s) to excise from main/pdf.md: reference block(s) + boilerplate
// (academic front-matter + web preamble + news furniture + print chrome).
// opts.noFront disables boilerplate excision (parity/debug).
function mainRegions(text, opts) {
  const refs = refRegions(text, opts);
  const fm = (opts && opts.noFront) ? [] : boilerplateRegions(text);
  return fm.length ? refRegions(text, { regions: refs.concat(fm) }) : refs;
}

// Remove a set of [start,end] regions from `text`, keeping everything else.
// Returns { body, remap } where remap(o) maps a full-text offset into the body
// (null if o fell inside a removed region). Used so main/pdf.md make no
// assumption that meta material sits in one place or before the body.
function exciseRegions(text, regions) {
  const segs = []; let body = "", cursor = 0; // segs: [origStart, bodyStart, len]
  for (const [s, e] of regions) {
    if (s > cursor) { segs.push([cursor, body.length, s - cursor]); body += text.slice(cursor, s); }
    cursor = Math.max(cursor, e);
  }
  if (cursor < text.length) { segs.push([cursor, body.length, text.length - cursor]); body += text.slice(cursor); }
  const remap = (o) => { for (const [os, bs, len] of segs) if (o >= os && o <= os + len) return bs + (o - os); return null; };
  return { body, remap };
}

// pdf.md: substitute each call-out with its full reference (lossless), then
// EXCISE the reference region(s) — so no reference info lives only in the list,
// while any prose around them (an appendix) is preserved. opts.regions overrides
// the deterministic single block (LLM reader path).
function linearizeMd(text, rec, opts) {
  rec = rec || reconcile(text);
  const regions = mainRegions(text, opts);
  // excise the reference region(s) first, then splice each call-out (remapped
  // into the excised body) with its full reference — order-independent of where
  // the reference list physically sits.
  const { body, remap } = exciseRegions(text, regions);
  const repls = [];
  for (const r of rec.references) for (const sp of r.spans) { const a = remap(sp.start), b = remap(sp.end); if (a != null && b != null) repls.push({ start: a, end: b, full: r.full }); }
  repls.sort((a, b) => b.start - a.start); // splice right-to-left to keep offsets valid
  let out = body;
  for (const r of repls) out = out.slice(0, r.start) + "[" + r.full + "]" + out.slice(r.end);
  return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "") + "\n";
}

// main.txt: the document's own story — strip ALL citation apparatus (keep woven
// author names) and EXCISE the reference region(s) (prose before AND after them
// is kept — meta/main ordering is not assumed). opts.nonlang: spans (txt coords,
// from clnV3.nonlangSpans) of detected table/figure text to lift out, replaced
// by their reading-order marker ("⟦nl3 · table · p5⟧"). opts.regions overrides
// the deterministic single block (LLM reader path).
function mainText(text, rec, opts) {
  const regions = mainRegions(text, opts);
  // body = full text with the reference region(s) removed (everything else kept)
  let { body, remap } = exciseRegions(text, regions);
  const nl = (((opts || {}).nonlang) || []).map((s) => {
    const a = remap(s.start);
    if (a == null) return null;
    if (s.end <= s.start) return Object.assign({}, s, { start: a, end: a });
    const e = remap(s.end);
    return e == null ? null : Object.assign({}, s, { start: a, end: e });
  }).filter((s) => s && s.end <= body.length)
    .sort((a, b) => b.start - a.start); // splice right-to-left
  for (const s of nl) body = body.slice(0, s.start) + (s.marker ? "\n" + s.marker + "\n" : "") + body.slice(s.end);
  // strip parenthetical year-cites and woven (YYYY) locators line-aware
  body = body
    .replace(/\s*\([^()]*\b(?:19|20)\d{2}[a-z]?\b[^()]*\)/g, "")
    .replace(/\s*\(\d{4}[a-z]?\)/g, "")
    .replace(/[ \t]{2,}/g, " ").replace(/[ \t]+([.,;:])/g, "$1")
    .replace(/\n{3,}/g, "\n\n").trim();
  return body;
}

// GUI/doc meta entries: one per reconciled reference, with its abbreviated index
// label + citing sentences (markers stripped).
function metaEntries(text, rec) {
  rec = rec || reconcile(text);
  const body = text; // citing-sentence offsets are full-text relative
  const sortKey = (r) => r.digital ? "zzz" + r.index.toLowerCase() : (r.surnames[r.surnames.length - 1] || "") + " " + (r.year || "");
  return rec.references.slice().sort((a, b) => sortKey(a).localeCompare(sortKey(b))).map((r, i) => ({
    reference: r.full, index: r.index, marker: null,
    kind: r.digital ? "digital" : "analog",
    hue: Math.round((i * 137.508) % 360),
    citingSentences: citingSentences(body, r),
    spans: r.spans.map((s) => ({ start: s.start, end: s.end })),
  }));
}

module.exports = {
  detectBibRegion, bibRegionChars, frontMatterRegions, frontMatterLocators, refRegions, mainRegions, exciseRegions, parseBibliography, parseCites, reconcile, reconcileWith,
  citingSentences, stripMarkers, renderMetaTxt, indexLabel, stripUrl,
  linearizeMd, mainText, metaEntries,
  webFrontMatterRegion, webCanonicalUrl, furnitureRegions, printChromeRegions, boilerplateRegions,
};
