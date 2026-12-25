/* AUTO-SYNCED from public/questionr-partition.js by sync-modules.js — DO NOT EDIT here; edit the public/ copy and re-run `node sync-modules.js`. */
"use strict";
/**
 * QuestionrPartition — pure set logic for questionr's strict-partition
 * decomposition (questionr partition redesign).
 *
 * A node owns a territory (segment ids per doc). A split divides that
 * territory into exactly two non-empty, disjoint, fully-covering child
 * territories. The model assigns ids; the harness validates the partition by
 * set arithmetic and repairs imperfect responses deterministically.
 *
 * Pure functions; no DOM, no app state. Browser (window.QuestionrPartition)
 * + node (module.exports).
 */
const QuestionrPartition = (() => {
  function toArr(v) {
    if (Array.isArray(v)) return v;
    if (typeof v === "string" && v) return v.split(" /// ").map((s) => s.trim());
    return [];
  }

  // Pull the committed question out of a deliberation envelope
  // ({candidates:[{question,pros,cons}], chosen}); fall back to a bare
  // {question} for robustness / legacy responses.
  function pickDeliberatedQuestion(obj) {
    if (!obj) return null;
    if (Array.isArray(obj.candidates) && obj.candidates.length) {
      const idx = (Number.isInteger(obj.chosen) && obj.chosen >= 0 && obj.chosen < obj.candidates.length) ? obj.chosen : 0;
      const c = obj.candidates[idx];
      if (c && c.question) return c.question;
    }
    return obj.question || null;
  }

  // Normalize a {label: [ids]} map to integers, clamped to each doc's
  // territory (out-of-range or non-integer ids are dropped).
  function normIdMap(m, territoryByLabel) {
    const out = {};
    for (const label of Object.keys(territoryByLabel)) {
      const allowed = new Set(territoryByLabel[label]);
      const ids = [];
      for (const v of toArr((m || {})[label] || [])) {
        const j = Number(v);
        if (Number.isInteger(j) && allowed.has(j)) ids.push(j);
      }
      out[label] = ids;
    }
    return out;
  }

  /**
   * Parse the id-partition deliberation envelope into the two committed
   * sub-questions plus each document's two assigned id buckets. Tolerates the
   * legacy {subquestions:[{question, segments}]} shape for replay. Returns
   * { questions:[q1,q2], buckets:[mapA, mapB] } or null.
   */
  function parseIdSplit(obj, territoryByLabel) {
    if (!obj) return null;
    let questions = null;
    if (Array.isArray(obj.candidates) && obj.candidates.length) {
      const idx = (Number.isInteger(obj.chosen) && obj.chosen >= 0 && obj.chosen < obj.candidates.length) ? obj.chosen : 0;
      const c = obj.candidates[idx];
      if (c && Array.isArray(c.questions) && c.questions.length >= 2) questions = [c.questions[0], c.questions[1]];
    }
    let seg = Array.isArray(obj.segments) ? obj.segments : null;
    if ((!questions || !seg) && Array.isArray(obj.subquestions) && obj.subquestions.length >= 2) {
      const sq = obj.subquestions.slice(0, 2);
      if (!questions) questions = [sq[0].question, sq[1].question];
      if (!seg) seg = sq.map((s) => s.segments || {});
    }
    if (!questions || !Array.isArray(seg) || seg.length < 2) return null;
    return { questions, buckets: [normIdMap(seg[0], territoryByLabel), normIdMap(seg[1], territoryByLabel)] };
  }

  /**
   * True iff buckets[0]/buckets[1] form an exact partition of the territory in
   * EVERY doc: union == territory, intersection empty, both non-empty.
   */
  function isPerfectPartition(territoryByLabel, buckets) {
    for (const label of Object.keys(territoryByLabel)) {
      const terr = territoryByLabel[label] || [];
      const a = new Set(buckets[0][label] || []);
      const b = new Set(buckets[1][label] || []);
      if (!a.size || !b.size) return false;
      for (const j of a) if (b.has(j)) return false;
      if (a.size + b.size !== terr.length) return false;
      for (const j of terr) if (!a.has(j) && !b.has(j)) return false;
    }
    return true;
  }

  /**
   * Force a/b into an exact partition of `territory`: overlaps resolve
   * first-wins (bucket A), unassigned ids attach to the adjacent bucket in
   * document order. Returns { a, b } as Sets, or null if either bucket would
   * be empty (the territory can't be split — the node is terminal).
   */
  function repairPartition(territory, a, b) {
    const terr = [...new Set(territory)].sort((x, y) => x - y);
    const inTerr = new Set(terr);
    const A = new Set([...a].filter((j) => inTerr.has(j)));
    const B = new Set([...b].filter((j) => inTerr.has(j) && !A.has(j)));
    for (let i = 0; i < terr.length; i++) {
      const j = terr[i];
      if (A.has(j) || B.has(j)) continue;
      let owner = null;
      for (let k = i - 1; k >= 0 && !owner; k--) owner = A.has(terr[k]) ? "A" : (B.has(terr[k]) ? "B" : null);
      for (let k = i + 1; k < terr.length && !owner; k++) owner = A.has(terr[k]) ? "A" : (B.has(terr[k]) ? "B" : null);
      (owner === "B" ? B : A).add(j);
    }
    if (!A.size || !B.size) return null;
    return { a: A, b: B };
  }

  // A territory can be partitioned only if every participating doc still has
  // at least two segments to divide into two non-empty shared sub-questions.
  function canSplit(territoryByLabel) {
    return Object.keys(territoryByLabel).every((l) => (territoryByLabel[l] || []).length >= 2);
  }

  return { toArr, pickDeliberatedQuestion, normIdMap, parseIdSplit, isPerfectPartition, repairPartition, canSplit };
})();

if (typeof module !== "undefined" && module.exports) module.exports = QuestionrPartition;
if (typeof window !== "undefined") window.QuestionrPartition = QuestionrPartition;
