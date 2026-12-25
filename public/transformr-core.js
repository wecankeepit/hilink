/**
 * transformr-core — pure logic for the transformr module (transformr-plan.md).
 *
 * One document in, per-token surprisal/rank out. Chunk planning with the GPU
 * binding-size clamp, the teacher-forced scoring loop (runChunk is injected),
 * logit reduction to {bits, rank, topId, topProb}, character offsets by
 * cumulative prefix decoding, word aggregation with the rank prohibition
 * enforced, rank/bits colour banding, and .transformr v1 assembly/validation.
 *
 * No DOM, no fetch, no model calls (runChunk and decode are injected). GUI-only
 * module: lives in public/ only — NOT in sync-modules.js (nothing in functions/
 * consumes it; see transformr-plan.md §4).
 */
(function (global) {
  "use strict";

  const TRANSFORMR_SCHEMA_VERSION = 1;

  const DEFAULTS = {
    chunkTokens: 128,     // C — positions whose logits are materialised at once
    bytesPerLogit: 4,     // fp32
    thinContext: 64,      // below this many preceding tokens, flag the token
    maxContext: 2048,     // conservative default until the engine reports one
  };

  // Rank is heavy-tailed: linear banding puts ~95% of tokens in one swatch, so
  // the bands are log-scaled (plan §9.1). Band 0 = the model would have written
  // this; band 4 = it never saw it coming.
  const RANK_BAND_EDGES = [1, 10, 100, 1000];
  const BAND_INTENSITY = [0.0, 0.25, 0.5, 0.75, 1.0]; // 0 = faded into --bg

  const DEFAULT_VIEW = {
    channel: "rank",       // "rank" | "bits"
    ramp: "fade",          // "fade" | "hue"
    norm: "percentile",    // bits only: "percentile" | "absolute"
    granularity: "token",  // "token" | "word"
  };

  const _WORD = /\S+/g;    // hardez/profile.py's word rule, verbatim

  // ── chunk planning ────────────────────────────────────────────────────

  /**
   * Decide C and lay out the chunks. C is clamped by the GPU's single-binding
   * limit, NOT assumed: a device with a smaller limit exists and would
   * otherwise fail mid-document (plan §5.3).
   */
  function planChunks(opts) {
    const o = opts || {};
    const nTokens = o.nTokens | 0;
    const vocab = o.vocab | 0;
    const bytesPerLogit = o.bytesPerLogit || DEFAULTS.bytesPerLogit;
    const maxContext = o.maxContext || DEFAULTS.maxContext;
    const requested = o.requestedC || DEFAULTS.chunkTokens;
    if (nTokens <= 0) throw new Error("planChunks: nTokens must be > 0");
    if (vocab <= 0) throw new Error("planChunks: vocab must be > 0");

    const reasons = [];
    let C = requested;

    if (o.maxBindingBytes) {
      const cap = Math.floor(o.maxBindingBytes / (vocab * bytesPerLogit));
      if (cap < 1) {
        throw new Error(
          `planChunks: vocab ${vocab} needs ${vocab * bytesPerLogit} bytes per position, ` +
          `over the ${o.maxBindingBytes}-byte binding limit`);
      }
      if (C > cap) { C = cap; reasons.push("gpu-binding-limit"); }
    }
    if (C > maxContext) { C = maxContext; reasons.push("max-context"); }
    if (C > nTokens) { C = nTokens; reasons.push("document-shorter-than-chunk"); }
    C = Math.max(1, C);

    // Context is everything preceding, until maxContext forces the window to
    // slide. contextStart is where the KV cache has to begin for this chunk.
    const chunks = [];
    for (let start = 0; start < nTokens; start += C) {
      const end = Math.min(start + C, nTokens);
      const contextStart = Math.max(0, end - maxContext);
      chunks.push({ start, end, contextStart, pastTokens: start - contextStart });
    }
    return {
      C,
      chunks,
      clamped: reasons.length > 0,
      capReason: reasons.length ? reasons.join(",") : null,
      slides: chunks.some((c) => c.contextStart > 0),
      peakLogitBytes: C * vocab * bytesPerLogit,
    };
  }

  // ── character offsets ─────────────────────────────────────────────────

  /**
   * Offsets by CUMULATIVE PREFIX decoding (plan §8). Decoding tokens
   * individually and concatenating corrupts multi-byte characters — BPE splits
   * emoji across token boundaries — so this decodes prefixes instead.
   * `decode` takes an array of ids and returns a string.
   *
   * Tokens that do not complete a character get charStart === charEnd. They are
   * kept, not dropped: their surprisal is real and, bits being additive, sums
   * into the character that completes.
   */
  function tokenOffsets(text, ids, decode) {
    if (typeof decode !== "function") throw new Error("tokenOffsets: decode fn required");
    const spans = new Array(ids.length);
    let prev = 0;
    for (let i = 0; i < ids.length; i++) {
      const len = decode(ids.slice(0, i + 1)).length;
      spans[i] = [prev, len];
      prev = len;
    }
    return spans;
  }

  /** Grounding check: spans must be contiguous, in range, and cover the text. */
  function verifyOffsets(text, spans) {
    const errors = [];
    if (!spans.length) { errors.push("no spans"); return { ok: false, errors }; }
    if (spans[0][0] !== 0) errors.push(`first span starts at ${spans[0][0]}, not 0`);
    for (let i = 0; i < spans.length; i++) {
      const [s, e] = spans[i];
      if (e < s) errors.push(`span ${i} inverted: [${s},${e})`);
      if (i > 0 && s !== spans[i - 1][1]) {
        errors.push(`span ${i} starts at ${s}, previous ended at ${spans[i - 1][1]}`);
      }
    }
    const last = spans[spans.length - 1][1];
    if (last !== text.length) errors.push(`spans cover ${last} chars, text is ${text.length}`);
    return { ok: errors.length === 0, errors };
  }

  // ── logit reduction ───────────────────────────────────────────────────

  /**
   * Reduce one position's logit row against the observed token.
   * Rank counts strictly-greater logits, so an exactly-tied token still reports
   * rank 1 — the honest reading of "the model would have written this".
   */
  function reduceRow(row, observedId) {
    const V = row.length;
    if (observedId < 0 || observedId >= V) {
      throw new Error(`reduceRow: observedId ${observedId} outside vocab ${V}`);
    }
    let max = -Infinity;
    for (let v = 0; v < V; v++) if (row[v] > max) max = row[v];
    let sum = 0;
    for (let v = 0; v < V; v++) sum += Math.exp(row[v] - max);
    const logZ = max + Math.log(sum);
    const bits = -(row[observedId] - logZ) / Math.LN2;

    const obs = row[observedId];
    let rank = 1, topId = 0, best = -Infinity;
    for (let v = 0; v < V; v++) {
      if (row[v] > obs) rank++;
      if (row[v] > best) { best = row[v]; topId = v; }
    }
    return { bits, rank, topId, topProb: Math.exp(best - logZ) };
  }

  // ── the scoring loop ──────────────────────────────────────────────────

  /**
   * Teacher-forced profile of one document. `runChunk` is injected and must
   * return the flat logits for exactly the chunk's positions:
   *
   *   runChunk({ start, end, contextStart, inputIds, contextIds })
   *     -> Float32Array | number[]  of length (end - start) * vocab
   *
   * Alignment: the row at absolute position p predicts token p+1. So token 0 is
   * unscored (no left context) and the final row has no successor to score.
   */
  async function profileDocument(opts) {
    const { text, ids, vocab, decode, runChunk } = opts;
    if (!text || !ids || !ids.length) throw new Error("profileDocument: text and ids required");
    if (typeof runChunk !== "function") throw new Error("profileDocument: runChunk fn required");

    const plan = planChunks({
      nTokens: ids.length, vocab,
      maxBindingBytes: opts.maxBindingBytes,
      requestedC: opts.requestedC,
      maxContext: opts.maxContext,
      bytesPerLogit: opts.bytesPerLogit,
    });
    const spans = opts.spans || tokenOffsets(text, ids, decode);
    const thin = opts.thinContext || DEFAULTS.thinContext;

    const pts = [];
    for (const ch of plan.chunks) {
      if (opts.signal && opts.signal.aborted) {
        const e = new Error("aborted"); e.name = "AbortError"; throw e;
      }
      const flat = await runChunk({
        start: ch.start, end: ch.end, contextStart: ch.contextStart,
        inputIds: ids.slice(ch.start, ch.end),
        contextIds: ids.slice(ch.contextStart, ch.start),
      });
      const wanted = (ch.end - ch.start) * vocab;
      if (!flat || flat.length !== wanted) {
        throw new Error(
          `profileDocument: chunk [${ch.start},${ch.end}) returned ${flat ? flat.length : 0} ` +
          `logits, expected ${wanted}`);
      }
      for (let p = ch.start; p < ch.end; p++) {
        const scored = p + 1;                 // the token this row predicts
        if (scored >= ids.length) break;      // last row has no successor
        const off = (p - ch.start) * vocab;
        const row = flat.subarray ? flat.subarray(off, off + vocab) : flat.slice(off, off + vocab);
        const r = reduceRow(row, ids[scored]);
        pts.push([
          spans[scored][0], spans[scored][1],
          r.rank, r.bits,
          decode ? decode([ids[scored]]) : null,
          decode ? decode([r.topId]) : null,
          r.topProb,
          p - ch.contextStart + 1,            // ctxTokens visible to this row
        ]);
      }
    }

    const words = wordSpans(text);
    const model = Object.assign({
      nTokens: ids.length,
      unscored: 1,                            // token 0, always
      window: { C: plan.C, maxContext: opts.maxContext || DEFAULTS.maxContext },
      thinContext: pts.filter((p, i) => isThinContext(p, i, thin)).length,
      pts,
      wordBits: wordBits(words, pts),
    }, docStats(pts), opts.modelMeta || {});

    return { text, words: words.map((w) => [w.start, w.end, w.text]), plan, model };
  }

  /**
   * A token is thin-context only when the window WITHHELD context that exists —
   * not merely because the document is short. The i-th scored token sits at
   * absolute position i+1, so full context is i+1 preceding tokens; anything
   * less means the sliding window dropped some. Without this, every token of a
   * 45-token document reports "thin context" against a 64-token floor, which is
   * both alarming and false: nothing was withheld, there was nothing to withhold.
   */
  function isThinContext(pt, index, floor) {
    const ctx = pt[7];
    if (ctx == null) return false;
    const available = index + 1;
    return ctx < available && ctx < (floor || DEFAULTS.thinContext);
  }

  // ── words ─────────────────────────────────────────────────────────────

  function wordSpans(text) {
    const out = [];
    let m, i = 0;
    _WORD.lastIndex = 0;
    while ((m = _WORD.exec(text)) !== null) {
      out.push({ index: i++, start: m.index, end: m.index + m[0].length, text: m[0] });
    }
    return out;
  }

  /**
   * Surprisal summed over the tokens inside each word. A token is assigned to
   * the word containing its first character; tokens landing in whitespace
   * attach to the word they precede (hardez/profile.py's rule).
   */
  function wordBits(words, pts) {
    const out = new Array(words.length).fill(0);
    if (!words.length) return out;
    let wi = 0;
    for (const p of pts) {
      const charStart = p[0];
      while (wi < words.length - 1 && charStart >= words[wi].end) wi++;
      out[wi] += p[3];
    }
    return out;
  }

  /**
   * THE RANK PROHIBITION. Surprisal aggregates because log-probs add; rank does
   * not — a word emitted as un|bel|ievable has three ranks and no principled way
   * to combine them (plan §8). This function exists to be called and to refuse,
   * so the prohibition is enforced rather than merely documented.
   */
  function wordRank() {
    throw new Error(
      "wordRank: rank does not aggregate across tokens — use bits for the word view " +
      "(transformr-plan.md §8)");
  }

  /** Word granularity forces the bits channel; the caller is told, not overridden silently. */
  function resolveView(view) {
    const v = Object.assign({}, DEFAULT_VIEW, view || {});
    let coerced = null;
    if (v.granularity === "word" && v.channel === "rank") {
      v.channel = "bits";
      coerced = "Rank does not aggregate across tokens; the word view shows bits.";
    }
    return { view: v, coerced };
  }

  // ── colour banding ────────────────────────────────────────────────────

  function rankBand(rank) {
    let b = 0;
    while (b < RANK_BAND_EDGES.length && rank > RANK_BAND_EDGES[b]) b++;
    return b;
  }

  /** 0 = fully faded into the background, 1 = full contrast. */
  function rankIntensity(rank) {
    return BAND_INTENSITY[rankBand(rank)];
  }

  /**
   * Bits need a normalisation before they can be a colour; rank does not
   * (plan §7, decision 7). Percentile always uses the full ramp but is not
   * comparable across documents; absolute is comparable and usually flat.
   */
  function bitsIntensities(values, mode, opts) {
    const o = opts || {};
    const n = values.length;
    const out = new Array(n).fill(0);
    if (!n) return out;
    if (mode === "absolute") {
      const max = o.maxBits || 20;           // ~1 in a million
      for (let i = 0; i < n; i++) out[i] = Math.min(1, Math.max(0, values[i] / max));
      return out;
    }
    const order = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
    for (let r = 0; r < order.length; r++) out[order[r][1]] = n === 1 ? 1 : r / (n - 1);
    return out;
  }

  // ── stats and invariants ──────────────────────────────────────────────

  function docStats(pts) {
    const scored = pts.length;
    const totalBits = pts.reduce((s, p) => s + p[3], 0);
    const bpt = scored ? totalBits / scored : NaN;
    return {
      scored,
      totalBits: round(totalBits, 2),
      bpt: round(bpt, 4),
      ppl: scored ? round(Math.pow(2, bpt), 2) : NaN,
    };
  }

  /**
   * rank === 1 must mean the observed token IS the top token. Only this
   * direction is enforced: the converse (token === top implies rank 1) does not
   * hold universally, because `pts` stores decoded STRINGS and real
   * vocabularies contain distinct ids that decode identically — byte-fallback
   * tokens especially. Rejecting those would fail a valid profile.
   */
  function rankSanity(pts) {
    const bad = [];
    for (let i = 0; i < pts.length; i++) {
      if (pts[i][2] === 1 && pts[i][4] !== pts[i][5]) {
        bad.push({ i, rank: pts[i][2], token: pts[i][4], top: pts[i][5] });
      }
    }
    return bad;
  }

  function round(x, places) {
    if (!isFinite(x)) return x;
    const f = Math.pow(10, places);
    return Math.round(x * f) / f;
  }

  // ── .transformr v1 ────────────────────────────────────────────────────

  function assembleTransformr(opts) {
    const { text, words, models } = opts;
    const resolved = resolveView(opts.view);
    return {
      format: "transformr",
      version: TRANSFORMR_SCHEMA_VERSION,
      createdAt: opts.createdAt || null,
      text,
      words,
      context: null,                          // reserved: rev 2's second document
      models: models.slice(),
      view: resolved.view,
    };
  }

  function validateTransformrFile(obj) {
    const errors = [], warnings = [];
    if (!obj || typeof obj !== "object") { errors.push("not an object"); return done(); }
    if (obj.format !== "transformr") errors.push(`format is ${JSON.stringify(obj.format)}`);
    if (obj.version !== TRANSFORMR_SCHEMA_VERSION) {
      errors.push(`version ${obj.version} != ${TRANSFORMR_SCHEMA_VERSION}`);
    }
    if (typeof obj.text !== "string" || !obj.text) errors.push("text missing");
    if (!Array.isArray(obj.models) || !obj.models.length) errors.push("models missing");
    if (errors.length) return done();

    obj.models.forEach((m, mi) => {
      if (!Array.isArray(m.pts)) { errors.push(`models[${mi}].pts missing`); return; }
      if (!m.dtype) warnings.push(`models[${mi}] has no dtype — profiles are only comparable when it matches`);
      if (m.dtype && m.dtype !== "fp32" && !m.stabilityVerified) {
        warnings.push(
          `models[${mi}] uses ${m.dtype} without a recorded chunk-stability verdict ` +
          `(transformr-plan.md §7)`);
      }
      for (const p of m.pts) {
        if (p[0] > p[1]) { errors.push(`models[${mi}] has an inverted span [${p[0]},${p[1]})`); break; }
        if (p[1] > obj.text.length) { errors.push(`models[${mi}] span exceeds text length`); break; }
      }
      const bad = rankSanity(m.pts);
      if (bad.length) errors.push(`models[${mi}]: ${bad.length} token(s) violate rank==1 <=> token==top`);
    });
    return done();

    function done() { return { ok: errors.length === 0, errors, warnings }; }
  }

  const TransformrCore = {
    TRANSFORMR_SCHEMA_VERSION, DEFAULTS, DEFAULT_VIEW, RANK_BAND_EDGES, BAND_INTENSITY,
    planChunks,
    tokenOffsets, verifyOffsets,
    reduceRow, profileDocument,
    wordSpans, wordBits, wordRank, resolveView, isThinContext,
    rankBand, rankIntensity, bitsIntensities,
    docStats, rankSanity,
    assembleTransformr, validateTransformrFile,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = TransformrCore;
  if (global && typeof global === "object") global.TransformrCore = TransformrCore;
})(typeof window !== "undefined" ? window : globalThis);
