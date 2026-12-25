/**
 * dependr-core — pure logic for the dependr module (dependr-plan.md).
 *
 * Chunk table from atomizr substrate (levels ground to verbatim level-1
 * spans via sources chains), LINK prompt builder, lenient JSON parsing,
 * per-link mechanical validation (precision bias: drop, never invent),
 * batched elicitation driver with format-enforced retry and flagged-root
 * failure handling, cycle resolution (demote-longest-forward + safe
 * promotion), forest derivation with transitive-descendant counts, and
 * .dependr v1 file assembly/validation.
 *
 * No DOM, no fetch, no model calls (callModel is injected). GUI-only module:
 * lives in public/ only — NOT in sync-modules.js (nothing in functions/
 * consumes it; see dependr-plan.md §4).
 */
(function (global) {
  "use strict";

  const DEPENDR_SCHEMA_VERSION = 1;

  const DEFAULTS = {
    linkBatchK: 12,      // chunks assigned per LINK call
    maxSecondaries: 2,   // ranked secondary links kept per chunk
    concurrency: 4,      // parallel LINK batches
    maxLevel: 9,         // atomizr's level range
  };

  // ── LINK prompt (plan §5 draft; Phase 0 iterates on real cases) ──

  const DEFAULT_LINK_PROMPT = `You are a dependency mapper. Below is the complete, ordered list of chunks of ONE document. For each chunk listed under "Assign now", identify the one OTHER chunk it most depends on, where "X depends on Y" means exactly this counterfactual: if Y were falsified or deleted, X would be falsified or rendered nonsensical. Not topical similarity, not adjacency, not shared vocabulary — X's own claim must REST on Y.

- "primary": the single most load-bearing dependency, or null. null is a normal, correct answer — independent chunks are the document's roots, and a real document has several.
- "secondary": up to TWO more chunks passing the SAME counterfactual test, strongest first. Fewer is better than doubtful.
- Each link needs "why": one line stating the counterfactual concretely ("C7's percentage is computed from the total C2 establishes"). If you cannot state it concretely, do not emit the link.
- Direction check: elaborations, examples, and restatements depend on the claim they elaborate — never the reverse. A summary chunk depends on nothing merely for summarizing.
- Dependencies may point FORWARD (a lemma stated after first use) as well as backward.
- NEVER invent a link. An omitted link costs little; a fabricated one corrupts the outline. When in doubt, omit — or record as secondary rather than primary.

All chunks (context):
{{chunkList}}

Assign now: {{batchLabels}}

Respond with exactly ONE JSON object, no other text:
{"deps":[{"chunk":"C7","primary":{"on":"C2","why":"…"},"secondary":[{"on":"C5","why":"…"}]}, …]}
Use "primary": null when the chunk depends on no other chunk.`;

  const RETRY_SUFFIX = "\n\nYour previous reply was not valid JSON. Respond again now with exactly the ONE JSON object specified above — no prose, no code fences, nothing else.";

  // ── Lenient JSON parsing (small, reimplemented — plan decision #4) ──

  function stripCodeFences(text) {
    return String(text || "").replace(/^```json?\n?/, "").replace(/\n?```$/, "").trim();
  }

  function sanitizeJsonEscapes(text) {
    return String(text || "").replace(/\\(u[0-9a-fA-F]{4}|["\\/bfnrt])|\\/g, (m, valid) =>
      valid ? m : "\\\\");
  }

  // String-aware balanced-object scan; best-effort-closes a trailing
  // unterminated object (truncation salvage).
  function extractJsonObjects(text) {
    const out = [];
    let depth = 0, start = -1, i = 0;
    for (; i < text.length; i++) {
      const ch = text[i];
      if (ch === '"') {
        i++;
        while (i < text.length && text[i] !== '"') { if (text[i] === "\\") i++; i++; }
        continue;
      }
      if (ch === "{") { if (depth === 0) start = i; depth++; }
      else if (ch === "}") {
        depth--;
        if (depth === 0 && start !== -1) { out.push(text.slice(start, i + 1)); start = -1; }
        if (depth < 0) depth = 0;
      }
    }
    if (depth > 0 && start !== -1) {
      const frag = text.slice(start).replace(/,\s*("[^"]*"?\s*:?\s*)?$/, "");
      out.push(frag + "}".repeat(depth));
    }
    return out;
  }

  function parseJsonLenient(raw) {
    const s = stripCodeFences(String(raw || "").trim());
    if (!s) return null;
    try { return JSON.parse(s); } catch (_) {}
    try { return JSON.parse(sanitizeJsonEscapes(s)); } catch (_) {}
    for (const cand of [s, sanitizeJsonEscapes(s)]) {
      const objs = extractJsonObjects(cand);
      for (let i = objs.length - 1; i >= 0; i--) {
        try { return JSON.parse(objs[i]); } catch (_) {}
        try { return JSON.parse(sanitizeJsonEscapes(objs[i])); } catch (_) {}
      }
    }
    return null;
  }

  // ── Chunk table (plan §1/§3) ──
  //
  // substrate = { atoms: [{sentence, spans}], levels: [[{sentence, sources}]] }
  // (atomizr main track; levels[k] is atomizr level k+2). Level L chunks are
  // the atoms (L=1) or levels[L-2] entries; groundSpans resolve through
  // sources chains down to level-1 verbatim spans.

  function levelEntries(substrate, level) {
    if (level === 1) return substrate.atoms || [];
    const arr = (substrate.levels || [])[level - 2];
    return Array.isArray(arr) ? arr : [];
  }

  function groundSpansOf(substrate, level, idx, seen) {
    if (level === 1) {
      const a = (substrate.atoms || [])[idx];
      return a && Array.isArray(a.spans) ? a.spans.filter((s) => typeof s === "string" && s) : [];
    }
    const e = levelEntries(substrate, level)[idx];
    if (!e || !Array.isArray(e.sources)) return [];
    // Guard malformed source maps (cycles impossible in well-formed files,
    // but never loop on a corrupt one).
    const key = level + ":" + idx;
    const s = seen || new Set();
    if (s.has(key)) return [];
    s.add(key);
    const below = levelEntries(substrate, level - 1);
    const out = [];
    for (const li of e.sources) {
      if (!Number.isInteger(li) || li < 0 || li >= below.length) continue;
      for (const sp of groundSpansOf(substrate, level - 1, li, s)) out.push(sp);
    }
    return out;
  }

  function chunksAtLevel(substrate, level) {
    const entries = levelEntries(substrate, level);
    return entries.map((e, i) => ({
      id: "C" + i,
      level,
      ordinal: i,
      sentence: typeof e.sentence === "string" ? e.sentence : "",
      groundSpans: groundSpansOf(substrate, level, i),
      elicitation: "ok",
    }));
  }

  // ── Prompt builder ──

  const fill = (tpl, vars) =>
    tpl.replace(/\{\{(\w+)\}\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));

  function chunkListText(chunks) {
    return chunks.map((c) => c.id + ": " + c.sentence).join("\n");
  }

  function buildLinkPrompt(chunks, batchLabels, template) {
    return fill(template || DEFAULT_LINK_PROMPT, {
      chunkList: chunkListText(chunks),
      batchLabels: batchLabels.join(", "),
    });
  }

  // ── Per-link mechanical validation (plan §5B / §6) ──
  //
  // FP-safe drops only — the harness never repairs a link into existence:
  // unknown target, self-reference, duplicate target, or empty "why" ⇒ the
  // LINK is dropped (a dropped primary makes the chunk a root; promotion is
  // reserved for cycle-breaking). Secondaries truncate to maxSecondaries
  // preserving the model's order. Items for labels outside the assigned
  // batch are ignored. Returns { links, answered }.

  function normalizeDeps(obj, assignedLabels, validLabels, maxSecondaries) {
    const cap = maxSecondaries != null ? maxSecondaries : DEFAULTS.maxSecondaries;
    const assigned = new Set(assignedLabels);
    const valid = new Set(validLabels);
    const links = [];
    const answered = new Set();
    const items = obj && Array.isArray(obj.deps) ? obj.deps : [];
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const from = typeof item.chunk === "string" ? item.chunk.trim() : "";
      if (!assigned.has(from) || answered.has(from)) continue;
      answered.add(from);
      const targets = new Set();
      const keep = (raw, rank, order) => {
        if (!raw || typeof raw !== "object") return;
        const to = typeof raw.on === "string" ? raw.on.trim() : "";
        const why = typeof raw.why === "string" ? raw.why.trim() : "";
        if (!to || !valid.has(to) || to === from || targets.has(to) || !why) return;
        targets.add(to);
        links.push({ from, to, rank, order, why, demoted: null, promoted: false });
      };
      keep(item.primary, "primary", 0);
      const secs = Array.isArray(item.secondary) ? item.secondary : [];
      let order = 0;
      for (const s of secs) {
        if (order >= cap) break;
        const before = links.length;
        keep(s, "secondary", order);
        if (links.length > before) order++;
      }
    }
    return { links, answered };
  }

  // ── Elicitation driver (plan §5A/B) ──
  //
  // callModel(prompt, meta) → raw text, injected (GUI: callOpenRouter;
  // tests: stub). Batches are independent; a bad batch's blast radius is its
  // own K chunks: unparseable after ONE format-enforced retry ⇒ every chunk
  // in the batch becomes a flagged root ("elicitation": "failed"); chunks
  // the model skipped ⇒ "omitted-by-model". No re-ask loop beyond the retry.

  async function runLink(chunks, callModel, opts) {
    const o = opts || {};
    const K = o.linkBatchK || DEFAULTS.linkBatchK;
    const conc = Math.max(1, o.concurrency || DEFAULTS.concurrency);
    const counters = o.counters || { link: 0, retries: 0 };
    const validLabels = chunks.map((c) => c.id);
    const batches = [];
    for (let i = 0; i < chunks.length; i += K) {
      batches.push(chunks.slice(i, i + K).map((c) => c.id));
    }
    const perBatch = new Array(batches.length);

    async function doBatch(bi) {
      const labels = batches[bi];
      const prompt = buildLinkPrompt(chunks, labels, o.promptTemplate);
      try {
        let raw = await callModel(prompt, { stage: "link", batch: bi, labels });
        counters.link++;
        let obj = parseJsonLenient(raw);
        if (!obj) {
          raw = await callModel(prompt + RETRY_SUFFIX, { stage: "link", batch: bi, labels, retry: true });
          counters.link++;
          counters.retries++;
          obj = parseJsonLenient(raw);
        }
        if (!obj) {
          perBatch[bi] = { links: [], answered: new Set(), failed: true, error: "unparseable response" };
        } else {
          perBatch[bi] = Object.assign(
            normalizeDeps(obj, labels, validLabels, o.maxSecondaries), { failed: false });
        }
      } catch (e) {
        // Abort is the user's stop — propagate. Anything else THROWN by the
        // model call (a network-level "Failed to fetch", an HTTP error) is
        // contained to this batch per plan §5B: its chunks become flagged
        // roots, and the other batches' work survives. Whether every batch
        // threw is judged after the pool drains.
        if (e && e.name === "AbortError") throw e;
        perBatch[bi] = {
          links: [], answered: new Set(), failed: true, thrown: true,
          error: (e && e.message) || String(e),
        };
      }
      if (o.onBatchDone) { try { o.onBatchDone(bi, batches.length); } catch (_) { /* progress only */ } }
    }

    // Small promise pool — batches are disjoint, results integrate
    // order-independently.
    let next = 0;
    async function worker() {
      while (next < batches.length) {
        const bi = next++;
        await doBatch(bi);
      }
    }
    const workers = [];
    for (let w = 0; w < Math.min(conc, batches.length); w++) workers.push(worker());
    await Promise.all(workers);

    // Every batch THREW (nothing ever reached the model — bad key, network
    // fully down): an all-flagged-roots "outline" would be a lie; fail the
    // run honestly with the underlying error. All-garbage-text failures keep
    // the graceful flagged-roots path (the model was reachable; §5B).
    if (batches.length && perBatch.every((b) => b && b.failed && b.thrown)) {
      throw new Error(perBatch[0].error || "every link batch failed");
    }

    const links = [];
    const elicitation = {};
    const batchErrors = [];
    for (let bi = 0; bi < batches.length; bi++) {
      const res = perBatch[bi];
      if (res.failed && res.error) batchErrors.push({ batch: bi, labels: batches[bi], error: res.error });
      for (const label of batches[bi]) {
        elicitation[label] = res.failed ? "failed"
          : (res.answered.has(label) ? "ok" : "omitted-by-model");
      }
      for (const l of res.links) links.push(l);
    }
    for (const c of chunks) c.elicitation = elicitation[c.id] || "ok";
    return { links, elicitation, counters, batchErrors };
  }

  // ── Forest resolution (plan §7) ──
  //
  // Primary links form a functional graph (out-degree ≤ 1). Every cycle must
  // contain a forward edge (all-backward cycles are positionally impossible),
  // so demote-the-longest-forward is total: demote it to a secondary flagged
  // "cycle-break", then promote the chunk's highest-ranked model-asserted
  // secondary that doesn't create a cycle, else the chunk is a root. Each
  // demotion permanently removes an edge; promotions are acyclicity-checked
  // against the current graph — termination and determinism are structural.
  //
  // Mutates the link records (rank/demoted/promoted/order) and returns
  // { parentOf, roots, subtreeCount, cycleBreaks }.

  function positionsOf(chunks) {
    const pos = new Map();
    chunks.forEach((c, i) => pos.set(c.id, i));
    return pos;
  }

  // Would setting parentOf[from] = to create a cycle through `from`?
  // Walk to's ancestor chain; visited-set-bounded so a pre-existing,
  // not-yet-resolved cycle elsewhere can't hang the walk (reaching one
  // without hitting `from` means no NEW cycle through `from`).
  function wouldCycle(parentOf, from, to) {
    const seen = new Set();
    let cur = to;
    while (cur != null) {
      if (cur === from) return true;
      if (seen.has(cur)) return false;
      seen.add(cur);
      cur = parentOf.get(cur);
    }
    return false;
  }

  // Find one cycle in the functional graph, or null. Deterministic: scans
  // nodes in chunk order, follows parent pointers with three-state marks.
  function findCycle(chunkIds, parentOf) {
    const state = new Map(); // 0/undef = unvisited, 1 = on current path, 2 = done
    for (const start of chunkIds) {
      if (state.get(start)) continue;
      const path = [];
      let cur = start;
      while (cur != null && !state.get(cur)) {
        state.set(cur, 1);
        path.push(cur);
        cur = parentOf.get(cur);
      }
      if (cur != null && state.get(cur) === 1) {
        return path.slice(path.indexOf(cur)); // the cycle nodes, in walk order
      }
      for (const n of path) state.set(n, 2);
    }
    return null;
  }

  function resolveForest(chunks, links) {
    const pos = positionsOf(chunks);
    const chunkIds = chunks.map((c) => c.id);
    const linkByPair = new Map(); // "from→to" -> link (for mutation on demote)
    const parentOf = new Map();
    const secondariesOf = new Map(); // from -> [links, model order]
    for (const l of links) {
      if (!pos.has(l.from) || !pos.has(l.to)) continue;
      linkByPair.set(l.from + "→" + l.to, l);
      if (l.rank === "primary" && !parentOf.has(l.from)) parentOf.set(l.from, l.to);
      else if (l.rank === "secondary") {
        if (!secondariesOf.has(l.from)) secondariesOf.set(l.from, []);
        secondariesOf.get(l.from).push(l);
      }
    }
    for (const arr of secondariesOf.values()) arr.sort((a, b) => a.order - b.order);

    const cycleBreaks = [];
    for (;;) {
      const cycle = findCycle(chunkIds, parentOf);
      if (!cycle) break;
      // Cycle edges: node → parentOf[node]. Pick the longest forward edge
      // (guaranteed to exist); tie → latest source in document order.
      let victim = null, victimDist = -Infinity;
      for (const n of cycle) {
        const p = parentOf.get(n);
        const dist = pos.get(p) - pos.get(n);
        if (dist > 0 && (dist > victimDist ||
            (dist === victimDist && pos.get(n) > pos.get(victim)))) {
          victim = n;
          victimDist = dist;
        }
      }
      if (victim == null) {
        // Structurally unreachable (all-backward cycle); break deterministically
        // rather than loop forever on a corrupt input.
        victim = cycle.reduce((a, b) => (pos.get(a) > pos.get(b) ? a : b));
      }
      const to = parentOf.get(victim);
      parentOf.delete(victim);
      const edge = linkByPair.get(victim + "→" + to);
      if (edge) {
        edge.rank = "secondary";
        edge.demoted = "cycle-break";
        edge.order = (secondariesOf.get(victim) || []).length;
      }
      // Promotion: highest-ranked model-asserted secondary that stays acyclic.
      let resolution = "root";
      for (const cand of (secondariesOf.get(victim) || [])) {
        if (cand.demoted) continue; // never re-promote a cycle-break demotion
        if (wouldCycle(parentOf, victim, cand.to)) continue;
        cand.rank = "primary";
        cand.promoted = true;
        parentOf.set(victim, cand.to);
        secondariesOf.set(victim, (secondariesOf.get(victim) || []).filter((l) => l !== cand));
        resolution = "promoted:" + cand.to;
        break;
      }
      if (edge) {
        if (!secondariesOf.has(victim)) secondariesOf.set(victim, []);
        secondariesOf.get(victim).push(edge);
      }
      cycleBreaks.push({ edge: [victim, to], rule: "longest-forward", resolution });
    }

    // Roots (document order), children, transitive-descendant counts.
    const childrenOf = new Map();
    for (const [child, parent] of parentOf) {
      if (!childrenOf.has(parent)) childrenOf.set(parent, []);
      childrenOf.get(parent).push(child);
    }
    for (const arr of childrenOf.values()) arr.sort((a, b) => pos.get(a) - pos.get(b));
    const roots = chunkIds.filter((id) => !parentOf.has(id));
    const subtreeCount = {};
    const countOf = (id) => {
      let n = 0;
      for (const ch of (childrenOf.get(id) || [])) n += 1 + countOf(ch);
      subtreeCount[id] = n;
      return n;
    };
    for (const r of roots) countOf(r);

    const parentObj = {};
    for (const [k, v] of parentOf) parentObj[k] = v;
    return { parentOf: parentObj, roots, subtreeCount, cycleBreaks };
  }

  // Depth map for rendering (root = 0), derived from a resolved forest.
  function depthsOf(forest) {
    const depth = {};
    const kids = new Map();
    for (const c of Object.keys(forest.parentOf || {})) {
      const p = forest.parentOf[c];
      if (!kids.has(p)) kids.set(p, []);
      kids.get(p).push(c);
    }
    const stack = (forest.roots || []).map((r) => [r, 0]);
    while (stack.length) {
      const [id, d] = stack.pop();
      depth[id] = d;
      for (const ch of (kids.get(id) || [])) stack.push([ch, d + 1]);
    }
    return depth;
  }

  // ── File assembly / validation (plan §11) ──

  function assembleDependr(opts) {
    const o = opts || {};
    const links = o.linksByLevel || {};
    const chunks = o.chunks || [];
    const forest = o.forest || { parentOf: {}, roots: [], subtreeCount: {}, cycleBreaks: [] };
    let linkCount = 0;
    for (const lvl of Object.keys(links)) linkCount += (links[lvl] || []).length;
    return {
      schemaVersion: DEPENDR_SCHEMA_VERSION,
      format: "dependr",
      metadata: Object.assign({
        createdAt: new Date().toISOString(),
        model: o.model || "",
        level: o.level || 1,
        chunkCount: chunks.length,
        rootCount: (forest.roots || []).length,
        linkCount,
        cycleBreaks: (forest.cycleBreaks || []).length,
        callCount: o.callCount || { link: 0, retries: 0, atomizr: 0, summarize: 0 },
        generationTimeMs: o.generationTimeMs || 0,
        source: o.source || "paste",
      }, o.metadata || {}),
      document: { text: o.documentText || "" },
      preprocess: o.preprocess || null,
      atomizr: o.atomizr || null,
      chunks,
      links,
      forest: Object.assign({ level: o.level || 1 }, forest),
    };
  }

  // Structural validation + forest/links consistency (derivation is the
  // source of truth; a mismatched stored forest is a warning, not a lie the
  // renderer repeats). Returns { ok, errors, warnings, derived } — `derived`
  // is the recomputed forest when links for the file's level exist.
  function validateDependrFile(file) {
    const errors = [];
    const warnings = [];
    if (!file || typeof file !== "object") return { ok: false, errors: ["not an object"], warnings, derived: null };
    if (file.format !== "dependr") errors.push("format is not \"dependr\"");
    if (file.schemaVersion !== DEPENDR_SCHEMA_VERSION) warnings.push("unknown schemaVersion " + file.schemaVersion);
    if (!file.document || typeof file.document.text !== "string" || !file.document.text) errors.push("missing document.text");
    if (!Array.isArray(file.chunks) || !file.chunks.length) errors.push("missing chunks");
    if (!file.links || typeof file.links !== "object") errors.push("missing links");
    if (errors.length) return { ok: false, errors, warnings, derived: null };

    const level = (file.forest && file.forest.level) || (file.metadata && file.metadata.level) || 1;
    const stored = file.forest || {};
    const levelLinks = (file.links[String(level)] || []).map((l) => Object.assign({}, l));
    const derived = resolveForest(file.chunks, levelLinks);
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    if (!same(derived.parentOf, stored.parentOf || {})) warnings.push("stored forest.parentOf differs from derivation — derivation wins");
    if (!same(derived.roots, stored.roots || [])) warnings.push("stored forest.roots differ from derivation — derivation wins");
    return { ok: true, errors, warnings, derived };
  }

  const DependrCore = {
    DEPENDR_SCHEMA_VERSION, DEFAULTS, DEFAULT_LINK_PROMPT, RETRY_SUFFIX,
    stripCodeFences, sanitizeJsonEscapes, extractJsonObjects, parseJsonLenient,
    levelEntries, groundSpansOf, chunksAtLevel,
    chunkListText, buildLinkPrompt,
    normalizeDeps, runLink,
    findCycle, wouldCycle, resolveForest, depthsOf,
    assembleDependr, validateDependrFile,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = DependrCore;
  if (global && typeof global === "object") global.DependrCore = DependrCore;
})(typeof window !== "undefined" ? window : globalThis);
