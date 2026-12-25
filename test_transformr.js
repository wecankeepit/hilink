"use strict";
// Unit tests for transformr-core (transformr-plan.md Phase 1): chunk planning
// with the GPU binding clamp, the teacher-forced scoring loop and its chunk
// invariance, logit reduction, character offsets via cumulative prefix decoding
// against the unicode fixtures that broke the naive implementation in the R2
// spike, word aggregation with the rank prohibition, colour banding, and
// .transformr assembly/validation.
// No model and no tokenizer — runChunk and decode are stubbed throughout.
const T = require("./public/transformr-core.js");

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ok  ${name}`); return; }
  failures++;
  console.error(`FAIL  ${name}${detail !== undefined ? `\n      ${JSON.stringify(detail)}` : ""}`);
}

// ── a fake byte-level tokenizer ───────────────────────────────────────────
// Reproduces the hazard R2 found in the real one: tokens are groups of UTF-8
// BYTES, so multi-byte characters get split across token boundaries. Decoding a
// single token can therefore yield replacement characters, while decoding a
// PREFIX is always exact. That is precisely the property tokenOffsets relies on.
function makeByteTokenizer(text, groupSize) {
  const bytes = Buffer.from(text, "utf8");
  const table = [];
  for (let i = 0; i < bytes.length; i += groupSize) {
    table.push(bytes.subarray(i, Math.min(i + groupSize, bytes.length)));
  }
  const ids = table.map((_, i) => i);
  // Like the real byte-level decoder: an incomplete trailing UTF-8 sequence
  // decodes to nothing rather than to U+FFFD, so a token that only carries part
  // of a character contributes zero characters until the next one completes it.
  const decode = (idArr) => completePrefix(Buffer.concat(idArr.map((i) => table[i])));
  return { ids, decode, vocab: table.length };
}
function completePrefix(buf) {
  let end = buf.length;
  for (let back = 1; back <= 4 && back <= buf.length; back++) {
    const b = buf[buf.length - back];
    if (b < 0x80) break;                                  // ASCII — complete
    if ((b & 0xC0) === 0xC0) {                            // a lead byte
      const need = (b & 0xF8) === 0xF0 ? 4 : (b & 0xF0) === 0xE0 ? 3 : 2;
      if (back < need) end = buf.length - back;           // truncated — drop it
      break;
    }
  }
  return buf.subarray(0, end).toString("utf8");
}

// ── planChunks ────────────────────────────────────────────────────────────
{
  const p = T.planChunks({ nTokens: 1000, vocab: 151936, requestedC: 128, maxContext: 4096 });
  check("plan: requested C honoured when it fits", p.C === 128 && !p.clamped, p);
  check("plan: chunks cover every token exactly once",
    p.chunks[0].start === 0 &&
    p.chunks[p.chunks.length - 1].end === 1000 &&
    p.chunks.every((c, i) => i === 0 || c.start === p.chunks[i - 1].end), p.chunks.length);

  // The measured WebGPU limit is 128 MiB (134217728 B): /(151936*4) = 220 positions.
  const clamped = T.planChunks({
    nTokens: 1000, vocab: 151936, requestedC: 512, maxBindingBytes: 134217728,
  });
  check("plan: C clamped by the GPU binding limit to 220", clamped.C === 220, clamped.C);
  check("plan: clamp is reported, not silent",
    clamped.clamped && clamped.capReason === "gpu-binding-limit", clamped.capReason);

  // Same limit, SmolLM2's smaller vocab: /(49152*4) = 682.
  const small = T.planChunks({
    nTokens: 5000, vocab: 49152, requestedC: 1024, maxBindingBytes: 134217728,
  });
  check("plan: smaller vocab permits a larger C (682)", small.C === 682, small.C);

  check("plan: peak logit bytes stay under the binding limit",
    clamped.peakLogitBytes <= 134217728 && small.peakLogitBytes <= 134217728,
    [clamped.peakLogitBytes, small.peakLogitBytes]);

  const slid = T.planChunks({ nTokens: 500, vocab: 100, requestedC: 50, maxContext: 200 });
  check("plan: context window slides once the document exceeds maxContext",
    slid.slides && slid.chunks[0].contextStart === 0 &&
    slid.chunks[slid.chunks.length - 1].contextStart === 300, slid.chunks.slice(-1));
  check("plan: pastTokens never implies more context than maxContext allows",
    slid.chunks.every((c) => c.pastTokens + (c.end - c.start) <= 200), slid.chunks.slice(-1));

  let threw = false;
  try { T.planChunks({ nTokens: 10, vocab: 151936, maxBindingBytes: 1000 }); }
  catch (e) { threw = true; }
  check("plan: a binding limit too small for even one position throws", threw);
}

// ── reduceRow ─────────────────────────────────────────────────────────────
{
  const row = [Math.log(0.5), Math.log(0.25), Math.log(0.125), Math.log(0.125)];
  const r0 = T.reduceRow(row, 0);
  check("reduce: p=0.5 is exactly 1 bit", Math.abs(r0.bits - 1) < 1e-9, r0.bits);
  check("reduce: the most likely token is rank 1", r0.rank === 1 && r0.topId === 0, r0);
  const r2 = T.reduceRow(row, 2);
  check("reduce: p=0.125 is exactly 3 bits", Math.abs(r2.bits - 3) < 1e-9, r2.bits);
  check("reduce: rank counts strictly-greater logits", r2.rank === 3, r2.rank);
  check("reduce: topProb reports the max, not the observed", Math.abs(r2.topProb - 0.5) < 1e-9, r2.topProb);

  // An exactly-tied token still reports rank 1 — the honest reading of
  // "the model would have written this".
  const tied = T.reduceRow([1, 1, 0], 1);
  check("reduce: an exact tie is still rank 1", tied.rank === 1, tied);

  let threw = false;
  try { T.reduceRow(row, 99); } catch (e) { threw = true; }
  check("reduce: an out-of-vocab observed id throws", threw);
}

// ── the scoring loop, and chunk invariance ────────────────────────────────
{
  const VOCAB = 26;   // injective decode: one distinct letter per id
  const ids = [];
  for (let i = 0; i < 60; i++) ids.push((i * 7 + 3) % VOCAB);
  const decode = (idArr) => idArr.map((i) => String.fromCharCode(97 + (i % 26))).join("");
  const text = decode(ids);

  // Logits depend on the ABSOLUTE position. A correct chunked implementation
  // therefore gives identical results at any C; one that restarts positions per
  // chunk — the §5.4 landmine — does not.
  const logitsAt = (p) => {
    const row = new Float32Array(VOCAB);
    for (let v = 0; v < VOCAB; v++) row[v] = Math.sin((p + 1) * 0.7 + v * 1.3) * 3 + Math.cos(v * 0.11) * 2;
    return row;
  };
  const runner = (positionOf) => async ({ start, end }) => {
    const flat = new Float32Array((end - start) * VOCAB);
    for (let p = start; p < end; p++) flat.set(logitsAt(positionOf(p, start)), (p - start) * VOCAB);
    return flat;
  };
  const correct = runner((p) => p);           // absolute — right
  const buggy = runner((p, start) => p - start); // restarts each chunk — the landmine

  const run = async (C, runChunk) => T.profileDocument({
    text, ids, vocab: VOCAB, decode, runChunk, requestedC: C, maxContext: 4096,
  });

  (async () => {
    const a = await run(1, correct);
    const b = await run(8, correct);
    const c = await run(1000, correct);   // one unchunked pass

    const same = (x, y) => JSON.stringify(x.model.pts) === JSON.stringify(y.model.pts);
    check("invariance: C=1 and C=8 agree exactly", same(a, b));
    check("invariance: C=8 and unchunked agree exactly", same(b, c));
    check("invariance: bits and ranks are identical, not merely close",
      a.model.totalBits === c.model.totalBits &&
      a.model.pts.every((p, i) => p[2] === c.model.pts[i][2]), [a.model.totalBits, c.model.totalBits]);

    // The test must have teeth: the landmine returns correctly-SHAPED logits,
    // so a shape assertion would pass. Values must be what is compared.
    const bad8 = await run(8, buggy);
    const bad1000 = await run(1000, buggy);
    check("invariance: the position-restart bug IS caught by comparing values",
      JSON.stringify(bad8.model.pts) !== JSON.stringify(bad1000.model.pts));
    check("invariance: ...and it would NOT be caught by comparing shapes",
      bad8.model.pts.length === bad1000.model.pts.length);

    // Alignment: token 0 unscored, last row has no successor to score.
    check("loop: exactly n-1 tokens scored", a.model.pts.length === ids.length - 1, a.model.pts.length);
    check("loop: token 0 reported unscored", a.model.unscored === 1);
    check("loop: ctxTokens grows with position", a.model.pts[0][7] === 1 && a.model.pts[10][7] === 11,
      [a.model.pts[0][7], a.model.pts[10][7]]);
    // A short document is not a thin-context document: nothing was withheld,
    // because there was nothing to withhold.
    check("loop: a document shorter than the floor reports NO thin context",
      a.model.thinContext === 0, a.model.thinContext);
    check("loop: thin context is flagged only when the window truncated",
      T.isThinContext([0, 1, 1, 0, "x", "x", 1, 3], 40, 64) === true &&
      T.isThinContext([0, 1, 1, 0, "x", "x", 1, 3], 2, 64) === false);
    check("loop: rank==1 implies token==top on every token", T.rankSanity(a.model.pts).length === 0,
      T.rankSanity(a.model.pts).slice(0, 3));
    check("loop: stats are finite and consistent",
      a.model.scored === ids.length - 1 && isFinite(a.model.bpt) &&
      Math.abs(Math.pow(2, a.model.bpt) - a.model.ppl) < 0.02, {
        bpt: a.model.bpt, ppl: a.model.ppl });

    // A chunk returning the wrong number of logits must fail loudly.
    let threw = false;
    try {
      await T.profileDocument({ text, ids, vocab: VOCAB, decode, requestedC: 8,
        runChunk: async ({ start, end }) => new Float32Array((end - start) * VOCAB - 1) });
    } catch (e) { threw = /returned \d+ logits/.test(e.message); }
    check("loop: a short logit return throws rather than scoring garbage", threw);

    // Abort propagates rather than yielding a half-profile.
    let aborted = false;
    try {
      await T.profileDocument({ text, ids, vocab: VOCAB, decode, requestedC: 8,
        runChunk: correct, signal: { aborted: true } });
    } catch (e) { aborted = e.name === "AbortError"; }
    check("loop: an aborted signal raises AbortError", aborted);

    finish();
  })().catch((e) => { console.error("FAIL  unhandled:", e); process.exit(1); });
}

// ── offsets, against the R2 unicode fixtures ──────────────────────────────
const FIXTURES = {
  ascii: "The committee approved the budget after a long debate.",
  punct: `  The committee's "budget" — approved 3–2 — was immovable.`,
  crlf: "Line one.\r\nLine two.\r\n\tIndented third.",
  accents: "Naïve café résumé… Zürich, Ångström, façade.",
  emoji: "Emoji: 👨‍👩‍👧‍👦 family, 🇯🇵 flag, 🏳️‍🌈 pride.",
  math: "Math: ∫f(x)dx ≤ ∞ and ∀ε>0 ∃δ.",
  cjk: "委員会は予算を承認した。会議は終了。",
  mixed: "A 👨‍👩‍👧‍👦 in café — 予算 ≤ ∞\r\n\tdone.",
};
{
  let allExact = true, sawZeroWidth = false, naiveBroke = false;
  for (const [name, text] of Object.entries(FIXTURES)) {
    const { ids, decode } = makeByteTokenizer(text, 3);
    const spans = T.tokenOffsets(text, ids, decode);
    const v = T.verifyOffsets(text, spans);
    if (!v.ok) { allExact = false; check(`offsets: ${name}`, false, v.errors); }
    if (spans.some(([s, e]) => s === e)) sawZeroWidth = true;

    // The naive method R2 caught: decode each token alone and concatenate.
    if (ids.map((i) => decode([i])).join("") !== text) naiveBroke = true;
  }
  check("offsets: exact and contiguous across all eight unicode fixtures", allExact);
  check("offsets: multi-byte splits produce zero-width spans, as expected", sawZeroWidth);
  check("offsets: the naive per-token decode DOES corrupt these fixtures (R2 regression)", naiveBroke);

  const gapped = T.verifyOffsets("abcdef", [[0, 2], [3, 6]]);
  check("offsets: a gap between spans is rejected", !gapped.ok && /previous ended/.test(gapped.errors[0]),
    gapped.errors);
  const short = T.verifyOffsets("abcdef", [[0, 2], [2, 4]]);
  check("offsets: spans that do not cover the text are rejected", !short.ok, short.errors);
}

// ── words, and the rank prohibition ───────────────────────────────────────
{
  const text = "alpha beta gamma";
  const words = T.wordSpans(text);
  check("words: \\S+ runs with exact offsets", words.length === 3 &&
    words[1].start === 6 && text.slice(words[1].start, words[1].end) === "beta", words);

  // Two tokens inside "alpha", one in "beta": bits sum per word.
  const pts = [[0, 3, 5, 2.0], [3, 5, 9, 1.5], [6, 10, 1, 0.25]];
  const wb = T.wordBits(words, pts);
  check("words: bits sum across a word's tokens", Math.abs(wb[0] - 3.5) < 1e-9, wb);
  check("words: a word with no tokens gets zero, not NaN", wb[2] === 0, wb);

  let threw = false;
  try { T.wordRank(); } catch (e) { threw = /does not aggregate/.test(e.message); }
  check("words: wordRank refuses — the prohibition is enforced, not just documented", threw);

  const coerced = T.resolveView({ channel: "rank", granularity: "word" });
  check("view: the word view coerces rank to bits", coerced.view.channel === "bits", coerced.view);
  check("view: ...and says so rather than changing silently", !!coerced.coerced, coerced.coerced);
  const kept = T.resolveView({ channel: "rank", granularity: "token" });
  check("view: the token view keeps rank", kept.view.channel === "rank" && !kept.coerced);
}

// ── colour banding ────────────────────────────────────────────────────────
{
  check("bands: rank 1 is the most-faded band", T.rankBand(1) === 0 && T.rankIntensity(1) === 0);
  check("bands: log-scaled edges", [1, 2, 11, 101, 1001].map(T.rankBand).join(",") === "0,1,2,3,4",
    [1, 2, 11, 101, 1001].map(T.rankBand));
  check("bands: intensity is monotonic in rank",
    [1, 5, 50, 500, 5000].map(T.rankIntensity).every((v, i, a) => i === 0 || v > a[i - 1]));

  const pct = T.bitsIntensities([1, 2, 3, 100], "percentile");
  check("bits: percentile uses the full ramp", pct[0] === 0 && pct[3] === 1, pct);
  const abs = T.bitsIntensities([0, 10, 40], "absolute", { maxBits: 20 });
  check("bits: absolute is a fixed scale and clamps", abs[0] === 0 && abs[1] === 0.5 && abs[2] === 1, abs);
  check("bits: a single value does not divide by zero",
    T.bitsIntensities([4], "percentile")[0] === 1);
}

// ── .transformr assembly and validation ───────────────────────────────────
{
  const pts = [[0, 3, 1, 0.5, "the", "the", 0.7, 12], [3, 7, 9, 4.25, "cat", "dog", 0.4, 13]];
  const file = T.assembleTransformr({
    text: "the cat", words: [[0, 3, "the"], [4, 7, "cat"]],
    models: [{ name: "onnx-community/SmolLM2-135M-ONNX", engine: "webgpu", dtype: "fp32",
      stabilityVerified: true, vocab: 49152, pts }],
    view: { channel: "rank" },
  });
  const round = JSON.parse(JSON.stringify(file));
  const v = T.validateTransformrFile(round);
  check("file: clean round-trip validates", v.ok && v.warnings.length === 0, [v.errors, v.warnings]);
  check("file: models is an array from day one (rev-2 overlay)", Array.isArray(round.models));
  check("file: context reserved for rev 2's second document", round.context === null);
  check("file: the view is saved so a reload reproduces the picture",
    round.view.channel === "rank" && round.view.ramp === "fade", round.view);

  const noStability = T.validateTransformrFile(Object.assign({}, round, {
    models: [Object.assign({}, round.models[0], { dtype: "fp16", stabilityVerified: false })],
  }));
  check("file: fp16 without a recorded stability verdict warns (plan §7)",
    noStability.ok && /chunk-stability/.test(noStability.warnings.join(" ")), noStability.warnings);

  const badSpan = T.validateTransformrFile(Object.assign({}, round, {
    models: [Object.assign({}, round.models[0], { pts: [[5, 2, 1, 0.5, "a", "a", 0.9, 1]] })],
  }));
  check("file: an inverted span is rejected", !badSpan.ok, badSpan.errors);

  const overrun = T.validateTransformrFile(Object.assign({}, round, {
    models: [Object.assign({}, round.models[0], { pts: [[0, 999, 1, 0.5, "a", "a", 0.9, 1]] })],
  }));
  check("file: a span past the end of the text is rejected", !overrun.ok, overrun.errors);

  const liar = T.validateTransformrFile(Object.assign({}, round, {
    models: [Object.assign({}, round.models[0], { pts: [[0, 3, 1, 0.5, "the", "dog", 0.7, 1]] })],
  }));
  check("file: rank 1 with a different top token is rejected", !liar.ok, liar.errors);

  check("file: junk is rejected", !T.validateTransformrFile({ format: "transformr" }).ok);
}

// ── the engine registry (the pure parts; the rest needs a GPU) ────────────
{
  const E = require("./public/transformr-engines.js");

  check("registry: q8 is not offered at all (decision 10)",
    E.DTYPES.indexOf("q8") < 0 && E.DTYPES.indexOf("fp32") >= 0, E.DTYPES);
  check("registry: exactly one default model",
    E.REGISTRY.filter((m) => m.default).length === 1,
    E.REGISTRY.filter((m) => m.default).map((m) => m.id));
  check("registry: ids are unique",
    new Set(E.REGISTRY.map((m) => m.id)).size === E.REGISTRY.length);
  check("registry: no -Instruct export slipped in",
    E.REGISTRY.every((m) => !/instruct/i.test(m.id)), E.REGISTRY.map((m) => m.id));
  check("registry: every entry declares vocab, context, and both dtype sizes",
    E.REGISTRY.every((m) => m.vocab > 0 && m.maxContext > 0 && m.sizes.fp32 > 0 && m.sizes.fp16 > 0));
  check("registry: every entry carries a stability verdict per offered dtype",
    E.REGISTRY.every((m) => E.DTYPES.every((d) => typeof m.stability[d] === "string")));
  check("registry: the measured Qwen2.5-0.5B verdicts are recorded (spike, 2026-07-27)",
    E.REGISTRY.find((m) => m.id === "onnx-community/Qwen2.5-0.5B").stability.fp16 === "unstable" &&
    E.REGISTRY.find((m) => m.id === "onnx-community/Qwen2.5-0.5B").stability.fp32 === "stable");

  // The C ceiling the GPU imposes, which planChunks must be given.
  check("engine: maxChunkFor matches the measured WebGPU limit",
    E.maxChunkFor(151936, 134217728) === 220 && E.maxChunkFor(49152, 134217728) === 682,
    [E.maxChunkFor(151936, 134217728), E.maxChunkFor(49152, 134217728)]);
  check("engine: a registry entry's C never exceeds what its vocab allows",
    E.REGISTRY.every((m) => {
      const cap = E.maxChunkFor(m.vocab, 134217728);
      return T.planChunks({ nTokens: 4096, vocab: m.vocab, requestedC: T.DEFAULTS.chunkTokens,
        maxBindingBytes: 134217728, maxContext: m.maxContext }).C <= cap;
    }));
}

function finish() {
  if (failures > 0) {
    console.error(`\n${failures} transformr test(s) FAILED.`);
    process.exit(1);
  }
  console.log("\nAll transformr-core tests passed.");
}
