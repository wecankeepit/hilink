/* AUTO-SYNCED from public/treemappr-ssi.js by sync-modules.js — DO NOT EDIT here; edit the public/ copy and re-run `node sync-modules.js`. */
"use strict";
/**
 * TreemapprSSI — the pure treemappr logic shared by the browser app (public/)
 * and the Cloud Functions backend (functions/, for POST /api/treemappr/score).
 * No DOM, no app state: build items/levels from a scoper source (.questionr /
 * .contrastr / .vennr), build the per-partition agreement prompt, parse the
 * model's answer into regions, and score the SSI (per partition, per level, and
 * the integral across levels).
 *
 * Canonical home: public/treemappr-ssi.js. Synced into functions/ by
 * sync-modules.js (guarded by test_module_sync.js). Browser (window.TreemapprSSI)
 * + node (module.exports).
 */
const TreemapprSSI = (() => {
  const DOC_LABELS = "ABCDEFGHIJ";
  const NOT_DESCRIBED_PREFIX = "Not described: ";
  const toArr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);

  // ── Building items/levels from a loaded source ────────────────────────
  function segText(segs, ids) {
    const sorted = [...new Set(ids || [])].filter((j) => j >= 0 && j < segs.length).sort((a, b) => a - b);
    const runs = [];
    for (const j of sorted) {
      const last = runs[runs.length - 1];
      if (last && j === last.end + 1) last.end = j;
      else runs.push({ start: j, end: j });
    }
    return runs.map((r) => segs.slice(r.start, r.end + 1).map((s) => String(s).trim()).join(" "));
  }

  function itemFromSelections(id, label, selections, documents, docCount) {
    const dc = docCount;
    const sizes = new Array(dc).fill(0);
    const segs = Array.from({ length: dc }, () => []);
    const labs = (documents && documents.length) ? documents : Object.keys(selections || {});
    for (const lab of labs) {
      const di = DOC_LABELS.indexOf(lab);
      if (di < 0 || di >= dc) continue;
      let arr;
      try { arr = toArr((selections || {})[lab] || []); } catch (_) { arr = []; }
      let c = 0;
      for (const s of arr) {
        if (s == null) continue;
        const str = String(s);
        if (str.startsWith(NOT_DESCRIBED_PREFIX) || str === "(unparsed)") continue;
        const t = str.replace(/\s+/g, " ").trim();
        if (!t) continue;
        segs[di].push(t);
        c += t.length;
      }
      sizes[di] = c;
    }
    const participating = sizes.map((_, i) => i).filter((i) => sizes[i] > 0);
    const totalChars = sizes.reduce((a, b) => a + b, 0);
    return { id: String(id), label, sizes, segs, participating, totalChars };
  }

  // [0] = leaf level (most granular); ascending height-from-leaf; roots excluded.
  function questionrLevels(nodes, tierRoots) {
    // height(node) = longest path to a descendant leaf (0 = leaf). Each non-root
    // node is bucketed at exactly ONE level = its height, so nothing is
    // double-counted across levels and asymmetric branches align by distance to
    // their own leaves (an early-stopping branch simply drops out of the higher
    // levels rather than being clamped into them). Tier roots (the seed
    // question) are excluded, matching the prior scheme.
    const rootSet = new Set((tierRoots || []).map(Number));
    const hCache = {};
    function height(id) {
      if (hCache[id] != null) return hCache[id];
      const n = nodes[id];
      if (!n) return 0;
      const kids = (n.children || []).filter((c) => nodes[c]);
      const h = kids.length ? 1 + Math.max.apply(null, kids.map(height)) : 0;
      hCache[id] = h;
      return h;
    }
    const buckets = new Map(); // height -> [id]
    const seen = new Set();
    function walk(id) {
      if (seen.has(id)) return;
      seen.add(id);
      const n = nodes[id];
      if (!n) return;
      if (!rootSet.has(Number(id))) {
        const h = height(id);
        if (!buckets.has(h)) buckets.set(h, []);
        buckets.get(h).push(String(id));
      }
      for (const c of n.children || []) walk(c);
    }
    for (const rootId of rootSet) walk(rootId);
    const maxH = buckets.size ? Math.max.apply(null, [...buckets.keys()]) : -1;
    const levels = [];
    for (let h = 0; h <= maxH; h++) levels.push(buckets.get(h) || []); // [0] = leaf level
    return levels;
  }

  // Returns { items: {id->item}, levels: [{title, ids}] } for a vennr/contrastr/
  // questionr source. docCount = source.documents.length.
  function buildItemsAndLevels(source) {
    const docCount = (source.documents || []).length;
    const items = {};
    let levels = [];
    const fmt = source.format;
    if (fmt === "vennr" || fmt === "contrastr") {
      const ids = [];
      for (const r of (source.results || [])) {
        const label = fmt === "vennr"
          ? (r.description || "(no description)")
          : (r.contrast || r.upread || "(no contrast)");
        const item = itemFromSelections(String(r.id), label, r.selections, r.documents, docCount);
        items[item.id] = item;
        ids.push(item.id);
      }
      levels = [{ title: fmt === "vennr" ? "Selections" : "Contrasts", heightFromLeaf: 0, ids }];
    } else if (fmt === "questionr") {
      const nodes = source.nodes || {};
      const tierRoots = (source.tierRoots || []).map(Number);
      for (const k of Object.keys(nodes)) {
        const n = nodes[k];
        let selections = n.selections;
        if ((!selections || !Object.keys(selections).length) && n.segmentIds && source.segments) {
          selections = {};
          for (const lab of Object.keys(n.segmentIds)) {
            const di = DOC_LABELS.indexOf(lab);
            if (di >= 0 && source.segments[di]) selections[lab] = segText(source.segments[di], n.segmentIds[lab]);
          }
        }
        const item = itemFromSelections(String(n.id), n.question || "(no question)", selections || {}, n.documents, docCount);
        items[item.id] = item;
      }
      const levelParts = questionrLevels(nodes, tierRoots);
      const nLevels = levelParts.length;
      levels = levelParts.map((ids, i) => ({
        // i = height from leaf: 0 = the finest shared points (default headline).
        title: i === 0
          ? "Leaf level · most granular"
          : `${i} above leaf` + (i === nLevels - 1 ? " · least granular" : ""),
        heightFromLeaf: i,
        ids: ids.map(String),
      }));
      if (!levels.length) levels = [{ title: "Leaf level · most granular", heightFromLeaf: 0, ids: tierRoots.map(String) }];
    }
    return { items, levels };
  }

  // ── Agreement-continuum prompt + parser ───────────────────────────────
  // Default agreement-continuum prompts. Two structural variants: PAIR (exactly
  // two documents) and MULTI (3+). Editable in the GUI (API Settings) and
  // overridable via the API (options.overlapPrompt). Placeholders: {{k}},
  // {{kMinus1}}, {{labels}}, {{label}}, {{materials}}, {{example}} — the same set
  // the regions prompt uses. {{example}} is the per-k JSON shape, filled in code.
  const DEFAULT_AGREEMENT_PROMPT_PAIR = `You are comparing how {{k}} documents ({{labels}}) treat ONE point:

"{{label}}"

Each document's own words on this point appear below. Judge how their POSITIONS relate — do not summarize, segment, or quote them back as data.

{{materials}}

Agreement is a continuum from 1 to 0:
- 1.0 = the same position (identical words, or the same claim stated differently)
- 0.0 = orthogonal, unrelated, opposed, or contradictory
Addressing the same topic while taking an opposing or different position is LOW agreement, not high.

Think first (audit trail, not scored):
1. One line per document: its position on this point.
2. One short verbatim quote per document as evidence.

Then, for EACH document, estimate on the 0–1 continuum how much its position agrees with the OTHER document.

Respond with exactly ONE JSON object and no other text:
{"reasoning":"...","documents":{{{example}}}}`;

  const DEFAULT_AGREEMENT_PROMPT_MULTI = `You are comparing how {{k}} documents ({{labels}}) treat ONE point:

"{{label}}"

Each document's own words on this point appear below. Judge how their POSITIONS relate — do not summarize, segment, or quote them back as data.

{{materials}}

Agreement is a continuum from 1 to 0:
- 1.0 = the same position (identical words, or the same claim stated differently)
- 0.0 = orthogonal, unrelated, opposed, or contradictory
Addressing the same topic while taking an opposing or different position is LOW agreement, not high.

Think first (audit trail, not scored):
1. One line per document: its position on this point.
2. For each document, name its MOST-aligned and LEAST-aligned OTHER document.
3. One short verbatim quote per document as evidence.

Then, for EACH document, estimate on the 0–1 continuum:
- agreeMost: agreement with its most-aligned other document
- agreeLeast: agreement with its least-aligned other document
(agreeMost must be >= agreeLeast.)

Respond with exactly ONE JSON object and no other text:
{"reasoning":"...","documents":{{{example}}}}`;

  // Function replacements so $-sequences in materials/label are inserted literally.
  function fillAgreementTemplate(template, { k, labels, label, materials, example }) {
    return template
      .replace(/\{\{k\}\}/g, () => String(k))
      .replace(/\{\{kMinus1\}\}/g, () => String(k - 1))
      .replace(/\{\{labels\}\}/g, () => labels.join(", "))
      .replace(/\{\{label\}\}/g, () => label)
      .replace(/\{\{materials\}\}/g, () => materials)
      .replace(/\{\{example\}\}/g, () => example);
  }

  // templates (optional): { pair, multi } — override the built-in defaults. An
  // empty/falsy entry falls back to the default, so passing {} keeps current
  // behavior (the API output is byte-identical to the pre-template builder).
  function buildAgreementPrompt(item, templates) {
    const parts = item.participating;
    const k = parts.length;
    const labels = parts.map((di) => DOC_LABELS[di]);
    const materials = parts.map((di) => `## Document ${DOC_LABELS[di]}\n${item.segs[di].join("\n")}`).join("\n\n");
    const t = templates || {};
    if (k === 2) {
      const example = labels.map((l) => `"${l}":{"agree":0.0,"evidence":"<verbatim snippet>"}`).join(",");
      return fillAgreementTemplate(t.pair || DEFAULT_AGREEMENT_PROMPT_PAIR, { k, labels, label: item.label, materials, example });
    }
    const example = labels.map((l, i) =>
      `"${l}":{"mostAligned":"${labels[(i + 1) % labels.length]}","agreeMost":0.0,"leastAligned":"${labels[(i + 2) % labels.length]}","agreeLeast":0.0,"evidence":"<verbatim snippet>"}`).join(",");
    return fillAgreementTemplate(t.multi || DEFAULT_AGREEMENT_PROMPT_MULTI, { k, labels, label: item.label, materials, example });
  }

  // (M most, L least) -> standard regions: all=L, some=M-L (to the named peer,
  // seeded jitter for the underdetermined fallback), unique=1-M. seedKey is the
  // partition id so the jitter is stable per partition but varied across them.
  function parseAgreement(obj, parts, seedKey) {
    if (!obj || !obj.documents || typeof obj.documents !== "object") return null;
    const k = parts.length;
    if (k < 2) return null;
    const allowed = new Set(parts);
    const toDi = (lab) => (typeof lab === "number") ? lab : DOC_LABELS.indexOf(String(lab == null ? "" : lab).trim().toUpperCase());
    const cl = (v) => { v = Number(v); return Number.isFinite(v) ? (v < 0 ? 0 : v > 1 ? 1 : v) : NaN; };
    let _s = 0; const sk = String(seedKey == null ? "" : seedKey);
    for (let i = 0; i < sk.length; i++) _s = (_s * 31 + sk.charCodeAt(i)) >>> 0;
    const rng = () => { _s |= 0; _s = (_s + 0x6D2B79F5) | 0; let t = Math.imul(_s ^ (_s >>> 15), 1 | _s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const randomOther = (di) => { const others = parts.filter((q) => q !== di); return others[Math.floor(rng() * others.length)]; };
    const prof = {};
    for (const di of parts) {
      const rec = obj.documents[DOC_LABELS[di]] != null ? obj.documents[DOC_LABELS[di]] : obj.documents[di];
      if (!rec) return null;
      let M, L, partner;
      if (k === 2) {
        const a = cl(rec.agree != null ? rec.agree : (rec.agreeMost != null ? rec.agreeMost : rec.agreeLeast));
        if (!Number.isFinite(a)) return null;
        M = a; L = a; partner = parts.find((p) => p !== di);
      } else {
        M = cl(rec.agreeMost); L = cl(rec.agreeLeast);
        if (!Number.isFinite(M) || !Number.isFinite(L)) return null;
        if (L > M) { const t = M; M = L; L = t; }
        let p = toDi(rec.mostAligned);
        if (!(p >= 0 && allowed.has(p) && p !== di)) p = toDi(rec.leastAligned);
        if (!(p >= 0 && allowed.has(p) && p !== di)) p = randomOther(di);
        partner = p;
      }
      prof[di] = { M, L, partner };
    }
    const regions = [];
    const allShare = {};
    for (const di of parts) allShare[di] = prof[di].L;
    if (parts.some((di) => prof[di].L > 1e-9)) regions.push({ members: parts.slice(), share: allShare, label: "shared by all" });
    if (k > 2) {
      const pairs = new Map();
      for (const di of parts) {
        const some = prof[di].M - prof[di].L;
        if (some <= 1e-9) continue;
        const p = prof[di].partner;
        const a = Math.min(di, p), b = Math.max(di, p), key = a + "-" + b;
        let cell = pairs.get(key);
        if (!cell) { cell = { members: [a, b], share: {} }; pairs.set(key, cell); }
        cell.share[di] = (cell.share[di] || 0) + some;
      }
      for (const cell of pairs.values()) {
        for (const m of cell.members) if (cell.share[m] == null) cell.share[m] = 0;
        cell.label = "shared by some";
        regions.push(cell);
      }
    }
    for (const di of parts) {
      const uniq = 1 - prof[di].M;
      if (uniq > 1e-9) regions.push({ members: [di], share: { [di]: uniq }, label: "unique to " + DOC_LABELS[di] });
    }
    return regions.length ? regions : null;
  }

  // Legacy point-decomposition parser (regions-mode). null if unusable.
  function parseRegions(obj, parts) {
    if (!obj || !Array.isArray(obj.regions)) return null;
    const allowed = new Set(parts);
    const toDi = (lab) => {
      if (typeof lab === "number") return lab;
      return DOC_LABELS.indexOf(String(lab).trim().toUpperCase());
    };
    const regions = [];
    for (const reg of obj.regions) {
      if (!reg) continue;
      const rawMembers = Array.isArray(reg.members) ? reg.members : [];
      const members = [];
      for (const ml of rawMembers) {
        const di = toDi(ml);
        if (di >= 0 && allowed.has(di) && !members.includes(di)) members.push(di);
      }
      if (!members.length) continue;
      const share = {};
      for (const di of members) {
        const raw = reg.share ? (reg.share[DOC_LABELS[di]] != null ? reg.share[DOC_LABELS[di]] : reg.share[di]) : undefined;
        const f = Number(raw);
        share[di] = (Number.isFinite(f) && f >= 0) ? f : NaN;
      }
      regions.push({ members, share, label: typeof reg.label === "string" ? reg.label : "" });
    }
    if (!regions.length) return null;
    for (const di of parts) {
      const mine = regions.filter((r) => r.members.includes(di));
      if (!mine.length) continue;
      let sum = 0; const missing = [];
      for (const r of mine) { if (Number.isFinite(r.share[di])) sum += r.share[di]; else missing.push(r); }
      if (missing.length) {
        const each = Math.max(0, 1 - sum) > 0 ? Math.max(0, 1 - sum) / missing.length : 1 / mine.length;
        for (const r of missing) { r.share[di] = each; sum += each; }
      }
      if (sum <= 0) { for (const r of mine) r.share[di] = 1 / mine.length; sum = 1; }
      if (Math.abs(sum - 1) > 1e-9) for (const r of mine) r.share[di] = r.share[di] / sum;
    }
    return regions;
  }

  // ── SSI ───────────────────────────────────────────────────────────────
  function regionMass(item, region) {
    let m = 0;
    const k = region.members.length || 1;
    for (const di of region.members) {
      const f = region.share && region.share[di] != null ? Number(region.share[di]) : 1 / k;
      m += (Number.isFinite(f) ? f : 1 / k) * (item.sizes[di] || 0);
    }
    return m;
  }

  // Document-centric, breadth-weighted PAIR. regions passed explicitly (null if
  // not treemapped). Single-doc partition -> 0. Returns { value, weight } with
  // weight = the partition's character mass, or null if not treemapped.
  function partitionSimilarity(item, regions) {
    if (!regions) return null;
    const weight = item.totalChars || 0;
    const parts = item.participating;
    const k = parts.length;
    if (k < 2) return { value: 0, weight };
    const w = (m) => (m * (m - 1)) / (k * (k - 1));
    let sum = 0;
    for (const d of parts) {
      let a = 0;
      for (const r of regions) {
        if (!r.members.includes(d)) continue;
        const f = (r.share && r.share[d] != null) ? Number(r.share[d]) : 1 / (r.members.length || 1);
        if (Number.isFinite(f)) a += f * w(r.members.length);
      }
      sum += a;
    }
    return { value: Math.max(0, Math.min(1, sum / k)), weight };
  }

  // Character-proportion-weighted mean of partition SSIs over all treemapped
  // partitions (single-doc = 0). regionsFor: (id) -> regions|null.
  function levelSSI(levelIds, items, regionsFor) {
    if (!levelIds) return { value: null, included: 0, total: 0 };
    let num = 0, den = 0, included = 0, total = 0;
    for (const id of levelIds) {
      const item = items[id];
      if (!item || item.totalChars <= 0) continue;
      total++;
      const s = partitionSimilarity(item, regionsFor(id));
      if (!s) continue;
      num += s.weight * s.value;
      den += s.weight;
      included++;
    }
    return { value: den > 0 ? num / den : null, included, total };
  }

  // Normalized trapezoidal area under the per-level curve (0..1). curve =
  // [{ value, included, total }]. complete = every present level fully treemapped.
  function integral(curve) {
    const pts = curve || [];
    const ys = pts.filter((p) => p.value != null).map((p) => p.value);
    const complete = pts.length > 0 && pts.every((p) => p.value != null && p.included === p.total);
    if (!ys.length) return { value: null, complete: false, levels: 0 };
    if (ys.length === 1) return { value: ys[0], complete, levels: 1 };
    let area = 0;
    for (let i = 0; i < ys.length - 1; i++) area += (ys[i] + ys[i + 1]) / 2;
    return { value: Math.max(0, Math.min(1, area / (ys.length - 1))), complete, levels: ys.length };
  }

  // ── Signed (-1..1) agreement: prompt, parse, aggregate ─────────────────
  // Aligns questionr/treemappr with vennr's signed-overlap scale. Disagreement
  // is shared engagement (stays in the union), not unique/unrelated; 0 = neutral.
  // parseSignedAgreement / clampScore / signedSSI mirror vennr-engine's
  // normalizeAgreement / clampScore / vennrSSI so Phase 2 can dedupe to these.

  const DEFAULT_SIGNED_AGREEMENT_PROMPT_PAIR = `You are comparing how {{k}} documents ({{labels}}) treat ONE point:

"{{label}}"

Each document's own words on this point appear below. Judge how their POSITIONS relate — do not summarize, segment, or quote them back as data.

{{materials}}

Agreement scale (-1.00 to 1.00, two decimals):
-  1.00  same position (same claim, possibly different words)
- (0,1)  partial agreement; magnitude ≈ how close the positions are
-  0.00  both address this point, but their positions neither agree nor disagree (neutral / orthogonal)
- (-1,0) disagreement; magnitude ≈ how opposed the positions are
- -1.00  polar-opposite positions on the same point
Both documents already engage this point — so even total disagreement is -1.00, NOT a sign they are unrelated. Use 0.00 only for genuine neutrality: if they touch the same point but their positions don't really engage each other, that is also 0.00.

Respond with exactly ONE JSON object and no other text:
{"reasoning":"one line per document — its position, plus a short verbatim quote","agreement":{"score":0.00}}`;

  const DEFAULT_SIGNED_AGREEMENT_PROMPT_MULTI = `You are comparing how {{k}} documents ({{labels}}) treat ONE point:

"{{label}}"

Each document's own words on this point appear below. Judge how their POSITIONS relate — do not summarize, segment, or quote them back as data.

{{materials}}

Agreement scale (-1.00 to 1.00, two decimals):
-  1.00  same position (same claim, possibly different words)
- (0,1)  partial agreement
-  0.00  all address the point but neither agree nor disagree (neutral / orthogonal)
- (-1,0) disagreement
- -1.00  polar-opposite positions on the same point
All documents already engage this point — disagreement is still shared engagement, never "unrelated". Use 0.00 only for genuine neutrality.

Give numbers for just two pairs among {{labels}}: the MOST-similar pair and the LEAST-similar pair (mostSimilar.score >= leastSimilar.score).

Respond with exactly ONE JSON object and no other text:
{"reasoning":"each document's position + a short verbatim quote","agreement":{"mostSimilar":{"pair":["A","B"],"score":0.00},"leastSimilar":{"pair":["A","C"],"score":0.00}}}`;

  function buildSignedAgreementPrompt(item, templates) {
    const parts = item.participating;
    const k = parts.length;
    const labels = parts.map((di) => DOC_LABELS[di]);
    const materials = parts.map((di) => `## Document ${DOC_LABELS[di]}\n${item.segs[di].join("\n")}`).join("\n\n");
    const t = templates || {};
    const tpl = k === 2 ? (t.pair || DEFAULT_SIGNED_AGREEMENT_PROMPT_PAIR) : (t.multi || DEFAULT_SIGNED_AGREEMENT_PROMPT_MULTI);
    return fillAgreementTemplate(tpl, { k, labels, label: item.label, materials, example: "" });
  }

  // Round to two decimals, clamp to [-1,1]; null if non-numeric.
  function clampScore(x) {
    const n = Number(x);
    if (!Number.isFinite(n)) return null;
    return Math.round(Math.max(-1, Math.min(1, n)) * 100) / 100;
  }

  // Parse a model agreement object against participating doc LABELS (e.g. ["A","B"]).
  //   k==2 → { score }            k>=3 → { mostSimilar:{pair,score}, leastSimilar:{pair,score} }
  // Returns null for <2 docs or anything malformed. Accepts the wrapped object
  // ({agreement:{...}}) or the bare agreement object.
  function parseSignedAgreement(obj, documents) {
    const ag = (obj && typeof obj === "object")
      ? (obj.agreement != null ? obj.agreement : obj)
      : null;
    const docs = Array.isArray(documents) ? documents : [];
    if (docs.length < 2 || !ag || typeof ag !== "object") return null;
    const validPair = (p) => Array.isArray(p) && p.length === 2 && p[0] !== p[1] && docs.includes(p[0]) && docs.includes(p[1]);
    if (docs.length === 2) {
      let s = clampScore(ag.score);
      if (s === null && ag.mostSimilar) s = clampScore(ag.mostSimilar.score);
      return s === null ? null : { score: s };
    }
    const ms = ag.mostSimilar, ls = ag.leastSimilar;
    if (ms && ls && validPair(ms.pair) && validPair(ls.pair)) {
      let mScore = clampScore(ms.score), lScore = clampScore(ls.score);
      if (mScore === null || lScore === null) return null;
      let mPair = [...ms.pair], lPair = [...ls.pair];
      if (mScore < lScore) { [mScore, lScore] = [lScore, mScore]; [mPair, lPair] = [lPair, mPair]; }
      return { mostSimilar: { pair: mPair, score: mScore }, leastSimilar: { pair: lPair, score: lScore } };
    }
    const s = clampScore(ag.score);
    return s === null ? null : { score: s };
  }

  // Signed SSI over a list of units { mass, agreement, sharedMass? }. agreement is
  // the parsed signed object (null = unique/unscored → contributes 0). The
  // headline `ssi` (value) is the text-weighted signed mean — coverage-INsensitive
  // by design ("agreement on the shared ground"). `coverage` ∈ [0,1] is the
  // separate "how much is actually shared" axis: when units carry `sharedMass`
  // (the participation-balanced core, e.g. k·min over participating docs — so a
  // doc's excess in a lopsided "shared" partition counts as unique), coverage =
  // Σ sharedMass / Σ mass. Without sharedMass it falls back to the old
  // overlap-fraction (a unit counts as fully shared iff it has agreement) — which
  // is what vennr-style flat units use. Mirrors vennr-engine's vennrSSI for value.
  function signedSSI(units) {
    let num = 0, totalMass = 0, overlapMass = 0, sharedMass = 0, spreadNum = 0, posMass = 0, negMass = 0;
    let haveShared = false;
    for (const u of (units || [])) {
      const mass = u && u.mass > 0 ? u.mass : 0;
      if (mass <= 0) continue;
      totalMass += mass;
      const ag = u.agreement;
      let env = null;
      if (ag) {
        if (typeof ag.score === "number") env = { min: ag.score, max: ag.score };
        else if (ag.mostSimilar && ag.leastSimilar) env = { min: ag.leastSimilar.score, max: ag.mostSimilar.score };
      }
      const a = env ? (env.min + env.max) / 2 : 0;
      num += mass * a;                 // value weights by full mass → coverage-insensitive
      if (env != null) {
        overlapMass += mass;
        spreadNum += mass * (env.max - env.min);
        if (a > 0) posMass += mass * a; else if (a < 0) negMass += mass * (-a);
      }
      if (u.sharedMass != null) { haveShared = true; sharedMass += Math.max(0, u.sharedMass); }
    }
    if (totalMass <= 0) return null;
    return {
      ssi: num / totalMass,
      coverage: haveShared ? sharedMass / totalMass : overlapMass / totalMass,
      dispersion: overlapMass > 0 ? spreadNum / overlapMass : 0,
      agreementMass: posMass / totalMass,
      disagreementMass: negMass / totalMass,
      totalChars: totalMass,
    };
  }

  // Participation-balanced "shared" mass for one partition: the largest balanced
  // core across participating docs (k · min char-mass), 0 if <2 docs participate.
  // A doc's excess over the min (e.g. B's extra in a superset) is NOT shared.
  function sharedMassOf(sizes, participating) {
    const parts = participating || [];
    if (parts.length < 2) return 0;
    let mn = Infinity;
    for (const di of parts) mn = Math.min(mn, sizes[di] || 0);
    return parts.length * mn;
  }

  // DIRECTIONAL per-document coverage over a set of partitions, each
  // { sizes:[per-doc chars], participating:[doc indices] }. Per partition the
  // balanced shared core gives every participant `min` matched chars; a doc's
  // excess over the min is unshared. coverage_d = Σ min_p / Σ sizes_p[d] = the
  // fraction of doc d's material that is shared (≈ "how much of d is contained
  // in the others"). Asymmetric by design: in a superset S⊇R, R≈1, S<1.
  // Returns { docIndex(string): fraction|null }.
  function perDocCoverage(units) {
    const shared = {}, total = {};
    for (const u of (units || [])) {
      const parts = u.participating || [];
      const sizes = u.sizes || [];
      if (parts.length < 2) {
        for (const di of parts) total[di] = (total[di] || 0) + (sizes[di] || 0);
        continue;
      }
      let mn = Infinity;
      for (const di of parts) mn = Math.min(mn, sizes[di] || 0);
      for (const di of parts) {
        total[di] = (total[di] || 0) + (sizes[di] || 0);
        shared[di] = (shared[di] || 0) + mn;
      }
    }
    const out = {};
    for (const di of Object.keys(total)) out[di] = total[di] > 0 ? (shared[di] || 0) / total[di] : null;
    return out;
  }

  // Resolve a level cut for SSI. levels = buildItemsAndLevels(source).levels
  // (height-from-leaf, [0]=leaf). cut: "leaf" (default) | "root" | integer X
  // (=X above leaf). "root" = the first sub-questions (depth-1 from each tier
  // root) for questionr; the single level for vennr/contrastr.
  function resolveCut(levels, source, cut) {
    if (!levels || !levels.length) return { ids: [], name: "leaf", index: 0 };
    if (cut === "root") {
      if (source && source.format === "questionr") {
        const nodes = source.nodes || {};
        const ids = [];
        for (const r of (source.tierRoots || []).map(Number)) {
          const n = nodes[r];
          if (n && n.children) for (const c of n.children) ids.push(String(c));
        }
        if (ids.length) return { ids, name: "root", index: null };
      }
      const last = levels.length - 1;
      return { ids: levels[last].ids, name: "root", index: last };
    }
    if (typeof cut === "number" && Number.isFinite(cut)) {
      const i = Math.max(0, Math.min(Math.round(cut), levels.length - 1));
      return { ids: levels[i].ids, name: i === 0 ? "leaf" : (i + " above leaf"), index: i };
    }
    return { ids: levels[0].ids, name: "leaf", index: 0 };
  }

  return {
    DOC_LABELS, segText, itemFromSelections, questionrLevels, buildItemsAndLevels,
    DEFAULT_AGREEMENT_PROMPT_PAIR, DEFAULT_AGREEMENT_PROMPT_MULTI,
    buildAgreementPrompt, parseAgreement, parseRegions,
    regionMass, partitionSimilarity, levelSSI, integral,
    DEFAULT_SIGNED_AGREEMENT_PROMPT_PAIR, DEFAULT_SIGNED_AGREEMENT_PROMPT_MULTI,
    buildSignedAgreementPrompt, clampScore, parseSignedAgreement, signedSSI, sharedMassOf, perDocCoverage, resolveCut,
  };
})();

if (typeof module !== "undefined" && module.exports) module.exports = TreemapprSSI;
if (typeof window !== "undefined") window.TreemapprSSI = TreemapprSSI;
