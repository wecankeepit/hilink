/**
 * transformr-engines — the browser engine for transformr (transformr-plan.md §5).
 *
 * Owns everything transformr-core deliberately does not: the lazy dynamic import
 * of transformers.js, WebGPU detection and the adapter's binding limit, the
 * model registry, weight loading with progress, the KV-cached chunk runner, and
 * the per-model chunk-stability gate.
 *
 * The runner is where the spike's two landmines live (plan §5.4): past_key_values
 * must be passed as a NESTED object so the library derives absolute position_ids,
 * and attention_mask must span past + current. Getting either wrong returns
 * correctly-shaped, WRONG logits.
 *
 * Browser-only (dynamic import, navigator.gpu). Loaded by app.js; never by
 * functions/. Requires public/transformr-core.js.
 */
(function (global) {
  "use strict";

  const Core = (typeof TransformrCore !== "undefined") ? TransformrCore
    : (typeof require === "function" ? require("./transformr-core.js") : null);

  // Pinned: the package's browser build ships unresolved bare specifiers
  // ("onnxruntime-web/webgpu", then "onnxruntime-common"), so a plain import of
  // the dist file fails. jsDelivr's +esm flavour resolves them. Pinned rather
  // than floating because the ORT dev build it depends on is not a stable target.
  const LIB_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.2.0/+esm";

  /**
   * Registry. Verified 2026-07-27 against the HF API: every id exists, is a BASE
   * (non-instruct) export, and carries the dtype claimed. Sizes are the real
   * `.onnx_data` payloads — these models store weights externally, so the
   * `.onnx` graph file is ~0 MB and the number that matters is the data file.
   *
   * Qwen3 is deliberately absent: onnx-community publishes no Qwen3 *base* text
   * export (only instruct variants), and an instruct model reading bare prose is
   * off-distribution — some of the surprisal would be the model missing its chat
   * template rather than reacting to content (plan §, kinship note 4).
   */
  const REGISTRY = [
    {
      id: "onnx-community/SmolLM2-135M-ONNX", label: "SmolLM2 135M (base)",
      vocab: 49152, maxContext: 8192, params: "135M", default: true,
      sizes: { fp32: 515, fp16: 258 },
      stability: { fp32: "unverified", fp16: "unverified" },
    },
    {
      id: "onnx-community/SmolLM2-360M-ONNX", label: "SmolLM2 360M (base)",
      vocab: 49152, maxContext: 8192, params: "360M",
      sizes: { fp32: 1381, fp16: 691 },
      stability: { fp32: "unverified", fp16: "unverified" },
    },
    {
      id: "onnx-community/Qwen2.5-0.5B", label: "Qwen2.5 0.5B (base)",
      vocab: 151936, maxContext: 32768, params: "494M",
      sizes: { fp32: 1901, fp16: 951 },
      // Measured in the Phase-0 spikes, 2026-07-27.
      stability: {
        fp32: "stable",     // bit-identical chunked vs prefill (onnxruntime-node)
        fp16: "unstable",   // 52.2% of ranks moved with chunk size (webgpu)
      },
    },
    {
      id: "onnx-community/Llama-3.2-1B", label: "Llama 3.2 1B (base)",
      vocab: 128256, maxContext: 131072, params: "1.2B", heavy: true,
      sizes: { fp32: 4714, fp16: 2357 },
      stability: { fp32: "unverified", fp16: "unverified" },
    },
  ];

  const DTYPES = ["fp32", "fp16"];   // q8 is not offered: plan decision 10

  const state = { lib: null, loaded: null };   // loaded = { key, tokenizer, model, entry, dtype }

  // ── device ────────────────────────────────────────────────────────────

  /**
   * Read the adapter's limit rather than assume it: `maxStorageBufferBindingSize`
   * caps a single logit tensor, and a device smaller than the one measured in the
   * spike exists and would otherwise fail mid-document (plan §5.3).
   */
  async function detectDevice() {
    if (typeof navigator === "undefined" || !navigator.gpu) {
      return { device: "wasm", maxBindingBytes: 128 * 1024 * 1024, webgpu: false, shaderF16: false,
        note: "WebGPU unavailable — falling back to WASM, which is roughly 10-15x slower." };
    }
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) throw new Error("requestAdapter() returned null");
      const dev = await adapter.requestDevice();
      return {
        device: "webgpu", webgpu: true,
        maxBindingBytes: dev.limits.maxStorageBufferBindingSize,
        maxBufferSize: dev.limits.maxBufferSize,
        shaderF16: adapter.features.has("shader-f16"),
      };
    } catch (e) {
      return { device: "wasm", maxBindingBytes: 128 * 1024 * 1024, webgpu: false, shaderF16: false,
        note: `WebGPU init failed (${e.message}); using WASM.` };
    }
  }

  /** Largest C this device can materialise for a given vocabulary. */
  function maxChunkFor(vocab, maxBindingBytes) {
    return Math.floor(maxBindingBytes / (vocab * 4));
  }

  // ── library + model loading ───────────────────────────────────────────

  async function loadLib(opts) {
    if (state.lib) return state.lib;
    const o = opts || {};
    const lib = await import(/* webpackIgnore: true */ o.libUrl || LIB_URL);
    // ORT fetches its wasm binaries from a CDN by default, even on the WebGPU
    // path. Point this at a self-hosted copy to make "the document never leaves
    // your machine" literally true (plan §5.2).
    if (o.wasmPaths) lib.env.backends.onnx.wasm.wasmPaths = o.wasmPaths;
    if (o.allowRemoteModels === false) lib.env.allowRemoteModels = false;
    state.lib = lib;
    return lib;
  }

  async function loadModel(entry, dtype, opts) {
    const o = opts || {};
    const key = `${entry.id}::${dtype}::${o.device || "webgpu"}`;
    if (state.loaded && state.loaded.key === key) return state.loaded;

    const lib = await loadLib(o);
    const tokenizer = await lib.AutoTokenizer.from_pretrained(entry.id);
    const model = await lib.AutoModelForCausalLM.from_pretrained(entry.id, {
      dtype, device: o.device || "webgpu",
      progress_callback: o.onProgress || undefined,
    });
    state.loaded = { key, tokenizer, model, entry, dtype, lib };
    return state.loaded;
  }

  // ── the chunk runner ──────────────────────────────────────────────────

  /**
   * Build a runChunk for transformr-core, holding the KV cache across chunks.
   *
   * LANDMINE (plan §5.4): `past_key_values` goes in as a nested object, because
   * the library's decoder_forward only slices the attention-mask cumsum into
   * absolute position_ids when that binding is present. Pass the flattened
   * `past_key_values.N.key` entries at the top level instead and you get either
   * an out-of-bounds Gather (loud, fine) or — with a C-length mask — a clean run
   * whose positions restart at 0 every chunk. The second is silent and wrong.
   */
  function makeRunner(loaded, vocab) {
    const { model, lib } = loaded;
    const cache = { past: null, start: -1, through: -1 };
    const i64 = (arr) => new lib.Tensor("int64",
      BigInt64Array.from(arr, (v) => BigInt(v)), [1, arr.length]);
    const ones = (n) => i64(new Array(n).fill(1));
    const presentToPast = (out) => {
      const past = Object.create(null);
      for (const k of Object.keys(out)) {
        if (k.startsWith("present")) past[k.replace(/^present/, "past_key_values")] = out[k];
      }
      return past;
    };

    return async function runChunk({ start, end, contextStart, contextIds, inputIds }) {
      // Rebuild the cache when the window has slid (or on the first chunk).
      if (cache.start !== contextStart || cache.through !== start) {
        cache.past = null; cache.start = contextStart; cache.through = contextStart;
        if (contextIds.length) {
          const warm = await model({
            input_ids: i64(contextIds), attention_mask: ones(contextIds.length),
          });
          cache.past = presentToPast(warm);
          cache.through = start;
        }
      }

      const feeds = {
        input_ids: i64(inputIds),
        attention_mask: ones(end - contextStart),   // past + current, NOT just current
      };
      if (cache.past) feeds.past_key_values = cache.past;   // nested — see above

      const out = await model(feeds);
      const got = out.logits.dims[1];
      if (got !== inputIds.length) {
        throw new Error(
          `transformr: the with-past branch returned ${got} logit rows for ${inputIds.length} ` +
          `input tokens. This export cannot do chunked teacher forcing ` +
          `(transformr-plan.md §5.4, outcome 2 or 3).`);
      }
      cache.past = presentToPast(out);
      cache.through = end;
      return out.logits.data;
    };
  }

  // ── the stability gate ────────────────────────────────────────────────

  /**
   * What "stable" has to mean, precisely. Rank must be IDENTICAL — it is the
   * default colour channel and an ordinal, so any movement is visible. Bits get
   * a tolerance: a GPU reduction may differ in the last ulp between shapes even
   * at fp32, and the first real run of this gate measured 2.5e-5 bits of drift
   * with zero rank movement. Bits render to two decimals, so 1e-3 is three
   * orders of magnitude below anything displayable — while still being ~4 orders
   * of magnitude tighter than the 1.53-bit drift q8 produced (plan §5.4).
   */
  const BITS_TOLERANCE = 1e-3;

  const STABILITY_FIXTURE =
    "The committee approved the budget after a long debate. Several members " +
    "objected to the timeline, but the chair insisted that the deadline was immovable.";

  /**
   * A model+dtype pair is offered only if chunked scoring reproduces its own
   * full-prefill bits and ranks EXACTLY, on the device it will run on (plan §7).
   * q8 moved 47.8% of ranks and fp16 52.2% on Qwen2.5-0.5B, while gpt2/fp16 was
   * exact — so this is a property of the model, not the dtype, and cannot be
   * assumed from a sibling entry.
   */
  async function verifyStability(entry, dtype, opts) {
    const o = opts || {};
    const loaded = await loadModel(entry, dtype, o);
    const enc = await loaded.tokenizer(STABILITY_FIXTURE);
    const ids = Array.from(enc.input_ids.data, Number);
    const decode = (a) => loaded.tokenizer.decode(a);
    const spans = Core.tokenOffsets(STABILITY_FIXTURE, ids, decode);
    const common = {
      text: STABILITY_FIXTURE, ids, vocab: entry.vocab, decode, spans,
      maxContext: entry.maxContext,
    };
    const runner = makeRunner(loaded, entry.vocab);

    const chunked = await Core.profileDocument(Object.assign({}, common,
      { runChunk: runner, requestedC: 4 }));
    const whole = await Core.profileDocument(Object.assign({}, common,
      { runChunk: makeRunner(loaded, entry.vocab), requestedC: ids.length }));

    const a = chunked.model.pts, b = whole.model.pts;
    let rankDiff = 0, bitsMax = 0;
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      if (a[i][2] !== b[i][2]) rankDiff++;
      bitsMax = Math.max(bitsMax, Math.abs(a[i][3] - b[i][3]));
    }
    const verdict = (rankDiff === 0 && bitsMax <= BITS_TOLERANCE) ? "stable" : "unstable";
    const reason = rankDiff > 0
      ? `${rankDiff} of ${a.length} ranks move with chunk size`
      : (bitsMax > BITS_TOLERANCE ? `bits drift by ${bitsMax.toFixed(4)} with chunk size` : null);
    const result = { verdict, reason, rankDiff, scored: a.length, bitsMax,
      model: entry.id, dtype, gateVersion: GATE_VERSION, tolerance: BITS_TOLERANCE };
    // Write through, so a direct verification and a profile can never disagree.
    if (o.device) rememberStability(entry, dtype, o.device, result);
    return result;
  }

  /**
   * Bump whenever the pass/fail criteria change. A cached verdict is only
   * meaningful under the rules that produced it: the first run of this gate
   * demanded bit-exactness, recorded "unstable" for a model that is in fact
   * stable, and then kept refusing to profile from cache after the criteria
   * were corrected. Versioning the key retires those records instead of
   * requiring anyone to know to clear storage.
   */
  const GATE_VERSION = 2;

  const cacheKey = (entry, dtype, device) =>
    `transformr.stability.v${GATE_VERSION}.${entry.id}.${dtype}.${device}`;

  function recallStability(entry, dtype, device) {
    if (entry.stability && entry.stability[dtype] && entry.stability[dtype] !== "unverified") {
      return { verdict: entry.stability[dtype], source: "registry" };
    }
    try {
      const raw = global.localStorage && global.localStorage.getItem(cacheKey(entry, dtype, device));
      if (raw) return Object.assign(JSON.parse(raw), { source: "cached" });
    } catch (e) { /* storage unavailable — re-verify */ }
    return null;
  }

  function rememberStability(entry, dtype, device, result) {
    try {
      global.localStorage && global.localStorage.setItem(
        cacheKey(entry, dtype, device), JSON.stringify(result));
    } catch (e) { /* non-fatal */ }
  }

  // ── the public entry point ────────────────────────────────────────────

  /**
   * Profile one document. Refuses rather than rendering numbers it cannot
   * stand behind: an unstable model+dtype is not scored at all.
   */
  async function profile(text, opts) {
    const o = opts || {};
    const entry = o.entry || REGISTRY.find((e) => e.default);
    const dtype = o.dtype || "fp32";
    if (DTYPES.indexOf(dtype) < 0) {
      throw new Error(`transformr: dtype ${dtype} is not offered (plan decision 10)`);
    }

    const dev = o.deviceInfo || await detectDevice();
    const loadOpts = Object.assign({}, o, { device: dev.device });

    let stability = recallStability(entry, dtype, dev.device);
    if (!stability && o.verifyStability !== false) {
      const res = await verifyStability(entry, dtype, loadOpts);
      rememberStability(entry, dtype, dev.device, res);
      stability = Object.assign(res, { source: "measured" });
    }
    if (stability && stability.verdict === "unstable") {
      throw new Error(
        `transformr: ${entry.id} at ${dtype} is not chunk-stable on ${dev.device}` +
        `${stability.reason ? ` — ${stability.reason}` : ""}, so the highlighting would depend ` +
        `on an internal parameter rather than on the document.` +
        (dtype !== "fp32" ? " Try fp32 (transformr-plan.md §7)." : ""));
    }

    const loaded = await loadModel(entry, dtype, loadOpts);
    const enc = await loaded.tokenizer(text);
    const ids = Array.from(enc.input_ids.data, Number);
    const decode = (a) => loaded.tokenizer.decode(a);
    const spans = Core.tokenOffsets(text, ids, decode);

    const check = Core.verifyOffsets(text, spans);
    if (!check.ok) {
      throw new Error(`transformr: token offsets do not reconstruct the document — ${check.errors[0]}`);
    }

    const capC = maxChunkFor(entry.vocab, dev.maxBindingBytes);
    const result = await Core.profileDocument({
      text, ids, vocab: entry.vocab, decode, spans,
      runChunk: makeRunner(loaded, entry.vocab),
      requestedC: Math.min(o.requestedC || Core.DEFAULTS.chunkTokens, capC),
      maxBindingBytes: dev.maxBindingBytes,
      maxContext: entry.maxContext,
      signal: o.signal,
      modelMeta: {
        name: entry.id, label: entry.label, engine: dev.device, dtype,
        vocab: entry.vocab,
        stabilityVerified: !!stability && stability.verdict === "stable",
        stabilitySource: stability ? stability.source : null,
      },
    });
    return Object.assign(result, { device: dev, stability });
  }

  const TransformrEngines = {
    LIB_URL, REGISTRY, DTYPES,
    detectDevice, maxChunkFor,
    loadLib, loadModel, makeRunner,
    verifyStability, recallStability, rememberStability,
    profile,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = TransformrEngines;
  if (global && typeof global === "object") global.TransformrEngines = TransformrEngines;
})(typeof window !== "undefined" ? window : globalThis);
