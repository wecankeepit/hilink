/**
 * Questionr engine (v3) — strict-partition recursive decomposition, server
 * side.
 *
 * The browser GUI drives this interactively (the user paces the depth). The
 * server can't gate mid-call, so this endpoint AUTO-EXPANDS: it seeds the ONE
 * overarching question shared by all documents, then recursively PARTITIONS
 * that question's territory into a binary tree of depth `level` (1 -> 2
 * questions, 2 -> 4, ...). Territory is assigned by segment id and validated
 * by set arithmetic; there is no re-seed and no text redaction. Output matches
 * the .questionr v5 file shape (segments + tierRoots + nodes).
 *
 * No DOM, no browser APIs.
 */

const PrepSegment = require("./prep-segment.js");
const PrepAlign = require("./prep-align.js");
const PrepFallback = require("./prep-fallback.js");
const QP = require("./questionr-partition.js");
const TreemapprSSI = require("./treemappr-ssi.js");

const DOC_LABELS = "ABCDEFGHIJ";

const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
const MAX_RETRIES = 3;

// ── Utility functions (shared with vennr-engine) ──

function stripCodeFences(text) {
  return text.replace(/^```json?\n?/, "").replace(/\n?```$/, "").trim();
}

function sanitizeJsonEscapes(text) {
  return text.replace(/\\(u[0-9a-fA-F]{4}|["\\/bfnrt])|\\/g, (m, valid) =>
    valid ? m : "\\\\"
  );
}

function toArray(val) {
  if (Array.isArray(val)) return val;
  if (typeof val === "string" && val) return val.split(" /// ").map((s) => s.trim());
  return [];
}

function recoverTruncatedJson(text) {
  const objects = [];
  let depth = 0, start = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\') i++;
        i++;
      }
      continue;
    }
    if (ch === '{') { if (depth === 0) start = i; depth++; }
    else if (ch === '}') {
      depth--;
      if (depth === 0 && start !== -1) {
        try { objects.push(JSON.parse(text.substring(start, i + 1))); } catch (_) {}
        start = -1;
      }
    }
  }
  if (objects.length === 0) return null;
  return objects.length === 1 ? objects[0] : objects;
}

function parseModelJson(text) {
  if (!text) return null;
  const stripped = stripCodeFences(String(text).trim());
  let obj = null;
  try { obj = JSON.parse(stripped); } catch (_) {}
  if (!obj) { try { obj = JSON.parse(sanitizeJsonEscapes(stripped)); } catch (_) {} }
  if (!obj) obj = recoverTruncatedJson(sanitizeJsonEscapes(stripped)) || recoverTruncatedJson(stripped);
  return obj;
}

// ── Prompt construction ──

function docSectionsOf(texts, labels) {
  return texts
    .map((t, i) => `### Document ${labels[i]}\n\`\`\`\n${t}\n\`\`\``)
    .join("\n\n");
}

// Seed: name the SINGLE overarching question all documents share, via an
// explicit propose-three-and-commit deliberation (question framing is the
// load-bearing creative choice).
function buildQuestionrSeedPrompt(documents) {
  const labels = documents.map((_, i) => DOC_LABELS[i]);
  const single = documents.length === 1;
  const subject = single ? "the following document" : `the following ${documents.length} documents`;
  const ask = single
    ? "What single overarching question does this document address? (The document addresses it with the whole of its text, so you do not need to quote anything.)"
    : `What single overarching question do all ${documents.length} documents address? (Each document addresses it with the whole of its text, so you do not need to quote anything.)`;
  const poorFit = single ? "" : `

If no single question is genuinely shared by all ${documents.length} documents, respond instead with:
{"poorFit": true, "reason": "..."}`;
  return `You are a careful reader and subject matter expert of ${subject}.

${docSectionsOf(documents, labels)}

## Your task

Let's define a question as a string of prose ending in a question mark.

${ask}

The framing of this question is the most important creative choice in the whole analysis, so do not settle on the first thing that comes to mind. Propose THREE candidate overarching questions, weigh the pros and cons of each, then commit to the best one.

Respond with exactly ONE JSON object (not an array). No other text.

{"candidates": [{"question": "...", "pros": "...", "cons": "..."}, {"question": "...", "pros": "...", "cons": "..."}, {"question": "...", "pros": "...", "cons": "..."}], "chosen": 0}

"chosen" is the 0-based index of the candidate you commit to.${poorFit}`;
}

// Recursion: PARTITION the node's territory (its numbered segments) into two
// shared sub-questions, again via propose-three-and-commit; assign EVERY id to
// exactly one sub-question.
function buildQuestionrIdRecursionPrompt(node, segments) {
  const sections = node.documents.map((l) => {
    const di = DOC_LABELS.indexOf(l);
    const ids = (node.segmentIds && node.segmentIds[l]) || [];
    const lines = ids.map((j) => `${j}: ${String(segments[di][j]).replace(/\s+/g, " ").trim()}`);
    return `## Document ${l} segments\n${lines.join("\n")}`;
  }).join("\n\n");
  const single = node.documents.length === 1;
  const who = single ? "the document" : "ALL documents";
  const segExample = single ? '{"A": [2, 3]}' : '{"A": [2], "B": [3]}';
  const segExample2 = single ? '{"A": [4]}' : '{"A": [4], "B": [5]}';
  return `You are a careful reader and subject matter expert.

${single ? "The document addresses" : `All ${node.documents.length} documents address`} the following overarching question:

${node.question}

Below are the remaining numbered segments of each document.

${sections}

## Your task
Let's define a question as a string of prose ending in a question mark. The meaning of a sub-question is defined partly by the segments assigned to it.

Generate exactly TWO sub-questions that together PARTITION the territory of the overarching question. The framing of the two sub-questions is the most important creative choice, so do not settle on the first thing that comes to mind: propose THREE candidate pairs of sub-questions, weigh the pros and cons of each, then commit to the best pair. For the committed pair only, assign EVERY listed segment id to exactly one of the two sub-questions.

Requirements for the committed pair:
1. Shared: each sub-question is addressed by ${who} — assign it at least one segment id from each.
2. Partition: every listed segment id is assigned to exactly one sub-question — none omitted, none in both.

Respond with exactly ONE JSON object. No other text:
{"candidates": [{"questions": ["...", "..."], "pros": "...", "cons": "..."}, {"questions": ["...", "..."], "pros": "...", "cons": "..."}, {"questions": ["...", "..."], "pros": "...", "cons": "..."}], "chosen": 0, "segments": [${segExample}, ${segExample2}]}

"chosen" is the 0-based index of the pair you commit to. "segments" has exactly two entries: the segment ids assigned to the first and second committed sub-question respectively. If the territory genuinely cannot be divided into two shared sub-questions, respond instead with {"atomic": true}.`;
}

// Recursion (default, grounding-alignment-plan §3 / Phase B): the model quotes
// verbatim from the node's territory text — NO segment ids — and the §3.1
// matcher recovers the partition by alignment + span-fill + duplicate tie-break.
// (buildQuestionrIdRecursionPrompt is retained for the §3.2 fallback, Phase C.)
function buildQuestionrQuoteRecursionPrompt(node, scoreInRound) {
  const texts = node.documents.map((l) => toArray(node.selections[l] || []).join("\n\n"));
  const sections = docSectionsOf(texts, node.documents);
  const single = node.documents.length === 1;
  const k = node.documents.length;
  const selExample = single
    ? '[{"A": ["..."]}, {"A": ["..."]}]'
    : '[{"A": ["..."], "B": ["..."]}, {"A": ["..."], "B": ["..."]}]';
  const sharedReq = single ? "" : `
1. Shared: each sub-question is addressed by all ${node.documents.length} documents — select at least one verbatim passage from each.`;
  const divisionNum = single ? "1" : "2";
  // Score-at-discovery: rate each committed sub-question's signed agreement in
  // this same round (multi-doc only). No separate downstream scoring pass.
  const scoreOn = scoreInRound && !single;
  const labels = node.documents;
  const agrReq = !scoreOn ? "" : `
${divisionNum === "1" ? "2" : "3"}. Agreement: for EACH committed sub-question, rate how the documents' POSITIONS relate on a signed −1.00..1.00 scale — +1.00 same position, 0.00 they address it but neither agree nor disagree (neutral/orthogonal), −1.00 opposed. Disagreement is still shared engagement, never "unrelated".${k === 2 ? ' Give one "score" per sub-question.' : ` Give the MOST-similar and LEAST-similar pair among ${labels.join(", ")} per sub-question (mostSimilar.score >= leastSimilar.score).`}`;
  const agrExample = !scoreOn ? "" : (k === 2
    ? ', "agreement": [{"score":0.00}, {"score":0.00}]'
    : `, "agreement": [{"mostSimilar":{"pair":["${labels[0]}","${labels[1]}"],"score":0.00},"leastSimilar":{"pair":["${labels[0]}","${labels[2] || labels[1]}"],"score":0.00}}, {"mostSimilar":{"pair":["${labels[0]}","${labels[1]}"],"score":0.00},"leastSimilar":{"pair":["${labels[0]}","${labels[2] || labels[1]}"],"score":0.00}}]`);
  return `You are a careful reader and subject matter expert${single ? " of the following document" : ""}.

${sections}

## Your task

Let's define a question as a string of prose ending in a question mark. The meaning of a sub-question is also defined by the verbatim text selected as addressing it.

${single ? "The document addresses" : `All ${node.documents.length} documents address`} the following overarching question:

${node.question}

Generate exactly TWO sub-questions that together divide the territory of the overarching question. The framing of the two sub-questions is the most important creative choice, so do not settle on the first thing that comes to mind: propose THREE candidate pairs of sub-questions, weigh the pros and cons of each, then commit to the best pair. For the committed pair only, extract ${single ? "from the document" : "from EACH document"} the exact verbatim text that addresses each sub-question.

Requirements for the committed pair:${sharedReq}
${divisionNum}. Division: select text for each sub-question, and do not select the same passage for both. You may quote just the START of each passage — the rest of the run is filled in automatically — and you need not cover every sentence: any gap between your selections is assigned to the nearest sub-question.${agrReq}

Selections must be exact verbatim substrings of the text shown above.

Respond with exactly ONE JSON object. No other text:
{"candidates": [{"questions": ["...", "..."], "pros": "...", "cons": "..."}, {"questions": ["...", "..."], "pros": "...", "cons": "..."}, {"questions": ["...", "..."], "pros": "...", "cons": "..."}], "chosen": 0, "selections": ${selExample}${agrExample}}

"chosen" is the 0-based index of the pair you commit to. "selections" has exactly two entries: the verbatim text addressing the first and second committed sub-question respectively.${scoreOn ? ' "agreement" has one entry per committed sub-question, in the same order.' : ""} If the territory genuinely cannot be divided into two shared sub-questions, respond instead with {"atomic": true}.`;
}

// Pure shape extraction of the quote-split response (mirrors the client). Handles
// the deliberation envelope and the legacy {subquestions:[...]} shape.
function parseQuoteSplit(obj) {
  if (!obj) return null;
  let questions = null, sel = null;
  if (Array.isArray(obj.candidates) && obj.candidates.length) {
    const idx = (Number.isInteger(obj.chosen) && obj.chosen >= 0 && obj.chosen < obj.candidates.length) ? obj.chosen : 0;
    const c = obj.candidates[idx];
    if (c && Array.isArray(c.questions) && c.questions.length >= 2) questions = [c.questions[0], c.questions[1]];
    if (Array.isArray(obj.selections) && obj.selections.length >= 2) sel = [obj.selections[0], obj.selections[1]];
  }
  if ((!questions || !sel) && Array.isArray(obj.subquestions) && obj.subquestions.length >= 2) {
    const sq = obj.subquestions.slice(0, 2);
    if (!questions) questions = [sq[0] && sq[0].question, sq[1] && sq[1].question];
    if (!sel) sel = sq.map((s) => (s && s.selections) || {});
  }
  if (!questions || !Array.isArray(sel) || sel.length < 2) return null;
  // Optional per-sub-question signed agreement (score-at-discovery). Raw here;
  // normalized against the node's doc labels by the caller.
  const agreements = Array.isArray(obj.agreement) ? [obj.agreement[0], obj.agreement[1]] : null;
  return { questions, quoteBuckets: [sel[0] || {}, sel[1] || {}], agreements };
}

// ── OpenRouter API call ──

async function callOpenRouter(prompt, apiKey, model, options = {}) {
  const temperature = options.temperature ?? 1.0;
  const modelId = model.includes(":") ? model : model + ":online";

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const res = await fetch(OPENROUTER_API_URL, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://your-project-id.web.app",
        "X-Title": "hilink-questionr-api",
      },
      body: JSON.stringify({
        model: modelId,
        messages: [{ role: "user", content: prompt }],
        temperature,
        response_format: { type: "json_object" },
      }),
    });

    if (res.status === 429 || res.status >= 500) {
      if (attempt === MAX_RETRIES) {
        throw new Error(`API error ${res.status} after ${MAX_RETRIES} retries`);
      }
      const wait = Math.min(3000 * Math.pow(2, attempt - 1), 15000);
      await new Promise(r => setTimeout(r, wait));
      continue;
    }

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error?.message || `HTTP ${res.status}`);
    }

    const data = await res.json();
    if (!data.choices || data.choices.length === 0) {
      throw new Error("No response from model");
    }
    return (data.choices[0].message?.content || "").trim();
  }
}

// ── Main questionr function (auto-expand) ──

/**
 * Auto-expand questionr decomposition (single-root strict partition).
 *
 * @param {string[]} documents - Array of 1-10 document texts
 * @param {string} model - OpenRouter model ID
 * @param {string} apiKey - OpenRouter API key
 * @param {object} [options]
 * @param {number} [options.level=2]       - tree depth (1 -> 2 questions, 2 -> 4, ...)
 * @param {number} [options.temperature=1.0]
 * @param {number} [options.timeoutMs=480000]
 * @returns {Promise<object>} .questionr v5 format object
 */
async function runQuestionr(documents, model, apiKey, options = {}) {
  const timeoutMs = options.timeoutMs ?? 480000;
  const level = Math.max(1, Math.min(options.level ?? 2, 6));
  // Score-at-discovery (default on): the division round also returns each
  // sub-question's signed agreement, so no separate downstream pass.
  // options.score === false suppresses scoring (bare tree). ssiLevel picks the
  // headline cut.
  const scoreInRound = options.score !== false;
  const startTime = Date.now();

  if (!Array.isArray(documents) || documents.length < 1 || documents.length > 10) {
    throw new Error("documents must be an array of 1-10 strings");
  }

  // Ordered segment inventory per document (deterministic; no model call).
  const segments = documents.map((d) => {
    const segs = PrepSegment.segment(d).map((s) => s.text);
    return segs.length ? segs : [d];
  });
  // Reconstruct the contiguous text of a set of segment ids (runs joined).
  const segTextFor = (di, ids) => {
    const segs = segments[di];
    const sorted = [...new Set(ids)].filter((j) => j >= 0 && j < segs.length).sort((a, b) => a - b);
    const runs = [];
    for (const j of sorted) {
      const last = runs[runs.length - 1];
      if (last && j === last.end + 1) last.end = j;
      else runs.push({ start: j, end: j });
    }
    return runs.map((r) => segs.slice(r.start, r.end + 1).map((s) => s.trim()).join(" "));
  };

  const totalChars = documents.reduce((s, d) => s + d.replace(/\s+/g, " ").trim().length, 0) || 1;
  const coverageOf = (sel) => {
    let c = 0;
    for (const l of Object.keys(sel || {})) {
      for (const seg of toArray(sel[l] || [])) c += String(seg).replace(/\s+/g, " ").trim().length;
    }
    return Math.min(100, Math.round((c / totalChars) * 1000) / 10);
  };

  const nodes = {};
  let nextId = 0;
  let callCount = 0;
  let stopReason = "complete";

  const addNode = (parentId, t, lvl, q) => {
    const id = nextId++;
    const node = {
      id, parentId, tier: t, level: lvl,
      question: q.question || "(no question)",
      documents: q.documents || [],
      selections: q.selections || {},
      segmentIds: q.segmentIds || {},
      coverage: coverageOf(q.selections),
      children: [],
      locked: false,
    };
    if (q.agreement) node.agreement = q.agreement; // in-round signed score

    nodes[id] = node;
    if (parentId != null && nodes[parentId]) nodes[parentId].children.push(id);
    return node;
  };

  // Route the model's per-bucket verbatim quotes through the §3.1 matcher
  // (spanning: true) → an exact two-way partition of each doc's territory, with
  // span-fill covering gaps and the tie-break splitting duplicated units. Returns
  // { partition: { [label]: { a:[ids], b:[ids] } }, unresolved: [{label,id,text}] }
  // or null when a bucket wins no territory. `unresolved` is the §3.2 escalation
  // set (duplicates the tie-break could not settle; empty in the common case).
  const matchQuotePartition = (leaf, territoryByLabel, quoteBuckets) => {
    const out = {};
    const unresolved = [];
    for (const l of leaf.documents) {
      const di = DOC_LABELS.indexOf(l);
      const terr = (territoryByLabel[l] || []).slice().sort((a, b) => a - b);
      if (!terr.length) return null;
      const inventory = terr.map((j) => ({ id: j, text: segments[di][j] }));
      const buckets = { a: toArray(quoteBuckets[0][l] || []), b: toArray(quoteBuckets[1][l] || []) };
      const res = PrepAlign.match(buckets, inventory, { spanning: true });
      const a = [], b = [];
      for (const j of terr) {
        if (res.assignment[j] === "b") b.push(j);
        else if (res.assignment[j] === "a") a.push(j);
      }
      if (!a.length || !b.length) return null;
      out[l] = { a, b };
      for (const amb of res.ambiguities) {
        if (amb.resolved) continue;
        for (const id of amb.occurrences) unresolved.push({ label: l, id, text: segments[di][id] });
      }
    }
    return { partition: out, unresolved };
  };

  const applyFallbackBindings = (partition, bindings) => {
    for (const uid of Object.keys(bindings || {})) {
      const ci = uid.indexOf(":");
      const label = uid.slice(0, ci), seg = Number(uid.slice(ci + 1));
      const p = partition[label];
      if (!p || !Number.isInteger(seg)) continue;
      p.a = p.a.filter((x) => x !== seg);
      p.b = p.b.filter((x) => x !== seg);
      (bindings[uid] === "b" ? p.b : p.a).push(seg);
      p.a.sort((x, y) => x - y); p.b.sort((x, y) => x - y);
    }
  };

  // Partition one leaf's territory into two shared sub-questions via the
  // id-free quote protocol (re-ask once, then accept the last good match).
  const splitLeaf = async (leaf, territoryByLabel) => {
    const prompt = buildQuestionrQuoteRecursionPrompt(leaf, scoreInRound);
    let questions = null, partition = null, unresolved = [], agreements = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const obj = parseModelJson(await callOpenRouter(prompt, apiKey, model, options));
      callCount++;
      if (!obj) continue;
      if (obj.atomic) return [];
      const parsed = parseQuoteSplit(obj);
      if (!parsed) continue;
      questions = parsed.questions;
      agreements = parsed.agreements;
      const m = matchQuotePartition(leaf, territoryByLabel, parsed.quoteBuckets);
      if (m) { partition = m.partition; unresolved = m.unresolved; break; }
    }
    if (!partition) return [];

    // §3.2 escalation for duplicates the tie-break could not settle (rare).
    if (unresolved.length) {
      try {
        const units = unresolved.map((u) => ({ id: `${u.label}:${u.id}`, text: u.text }));
        callCount++;
        const fb = await PrepFallback.idInjectedFallback({
          questions, units, bucketKeys: ["a", "b"], temperature: 0,
          callModel: (p) => callOpenRouter(p, apiKey, model, { ...options, temperature: 0 }),
        });
        applyFallbackBindings(partition, fb.bindings);
      } catch (_) { /* keep the tie-break partition */ }
    }
    const subs = [
      { question: questions[0] || "(no question)", documents: leaf.documents.slice(), selections: {}, segmentIds: {} },
      { question: questions[1] || "(no question)", documents: leaf.documents.slice(), selections: {}, segmentIds: {} },
    ];
    // Attach the in-round signed agreement (normalized against the doc labels).
    if (scoreInRound && agreements) {
      for (let i = 0; i < 2; i++) {
        const ag = TreemapprSSI.parseSignedAgreement(agreements[i], leaf.documents);
        if (ag) subs[i].agreement = ag;
      }
    }
    for (const l of leaf.documents) {
      const di = DOC_LABELS.indexOf(l);
      subs[0].segmentIds[l] = partition[l].a;
      subs[1].segmentIds[l] = partition[l].b;
      subs[0].selections[l] = segTextFor(di, subs[0].segmentIds[l]);
      subs[1].selections[l] = segTextFor(di, subs[1].segmentIds[l]);
    }
    if (subs.some((s) => leaf.documents.some((l) => !(s.segmentIds[l] || []).length))) return [];
    return subs;
  };

  // Seed: one overarching question for all documents (full territory).
  const seedObj = parseModelJson(await callOpenRouter(buildQuestionrSeedPrompt(documents), apiKey, model, options));
  callCount++;
  const question = (seedObj && !seedObj.exhausted && !seedObj.poorFit) ? QP.pickDeliberatedQuestion(seedObj) : null;
  const tierRoots = [];
  if (question) {
    const parts = documents.map((_, j) => DOC_LABELS[j]);
    const rootSelections = {};
    const rootSegmentIds = {};
    for (const l of parts) {
      const di = DOC_LABELS.indexOf(l);
      const allIds = segments[di].map((_, j) => j);
      rootSegmentIds[l] = allIds;
      rootSelections[l] = segTextFor(di, allIds);
    }
    const root = addNode(null, 0, 0, { question, documents: parts, selections: rootSelections, segmentIds: rootSegmentIds });
    tierRoots.push(root.id);

    // Recursively partition to the requested depth.
    let leaves = [root];
    for (let lvl = 1; lvl <= level; lvl++) {
      if (Date.now() - startTime > timeoutMs) { stopReason = "timeout"; break; }
      const next = [];
      for (const leaf of leaves) {
        if (Date.now() - startTime > timeoutMs) { next.push(leaf); continue; }
        const territoryByLabel = {};
        for (const l of leaf.documents) territoryByLabel[l] = leaf.segmentIds[l] || [];
        if (!QP.canSplit(territoryByLabel)) { next.push(leaf); continue; }
        const subs = await splitLeaf(leaf, territoryByLabel);
        if (subs.length === 2) {
          for (const s of subs) next.push(addNode(leaf.id, 0, lvl, s));
        } else {
          next.push(leaf);
        }
      }
      leaves = next;
    }
    for (const leaf of leaves) leaf.locked = true;
  } else {
    stopReason = seedObj && seedObj.poorFit ? "poor-fit" : "no-question";
  }

  // ── Signed SSI from the in-round node scores (no extra model calls) ──
  // Scores were attached to nodes during the division rounds; here we just
  // aggregate over the chosen cut. ssiLevel: "leaf" (default) | "root" | int X.
  let ssi = null;
  if (scoreInRound && Object.keys(nodes).length) {
    const partialSource = {
      format: "questionr",
      documents: documents.map((text, i) => ({ label: DOC_LABELS[i], text })),
      segments, tierRoots, nodes,
    };
    const { items, levels } = TreemapprSSI.buildItemsAndLevels(partialSource);
    const cut = TreemapprSSI.resolveCut(levels, partialSource, options.ssiLevel != null ? options.ssiLevel : "leaf");
    const units = cut.ids.map((id) => {
      const it = items[id];
      return {
        mass: it ? it.totalChars : 0,
        sharedMass: it ? TreemapprSSI.sharedMassOf(it.sizes, it.participating) : 0,
        sizes: it ? it.sizes : [],
        participating: it ? it.participating : [],
        agreement: (nodes[id] && nodes[id].agreement) || null,
      };
    });
    const agg = TreemapprSSI.signedSSI(units);
    if (agg) {
      const perDoc = TreemapprSSI.perDocCoverage(units);
      const coverageByDoc = {};
      for (const di of Object.keys(perDoc)) coverageByDoc[DOC_LABELS[di]] = perDoc[di];
      ssi = { ...agg, method: "signed_overlap_midpoint", level: cut.name, coverageByDoc };
    }
  }

  const complete = stopReason === "complete";

  return {
    version: 5,
    format: "questionr",
    metadata: {
      createdAt: new Date().toISOString(),
      model,
      docCount: documents.length,
      level,
      tierCount: tierRoots.length,
      nodeCount: Object.keys(nodes).length,
      callCount,
      stopReason,
      complete,
      scored: scoreInRound,
      ssiLevel: scoreInRound ? (options.ssiLevel != null ? options.ssiLevel : "leaf") : null,
      generationTimeMs: Date.now() - startTime,
    },
    documents: documents.map((text, i) => ({ label: DOC_LABELS[i], text })),
    segments,
    tierRoots,
    nodes,
    ssi,
  };
}

module.exports = { runQuestionr, buildQuestionrSeedPrompt, buildQuestionrIdRecursionPrompt, buildQuestionrQuoteRecursionPrompt, parseQuoteSplit, DOC_LABELS };
