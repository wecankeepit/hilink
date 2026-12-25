/* AUTO-SYNCED from public/prep-fallback.js by sync-modules.js — DO NOT EDIT here; edit the public/ copy and re-run `node sync-modules.js`. */
"use strict";
/**
 * PrepFallback — the §3.2 id-injected fallback (grounding-alignment-plan).
 *
 * The §3.1 matcher (prep-align) resolves position by content. The ONE thing it
 * cannot resolve is a content-non-unique unit claimed by more distinct buckets
 * than it has occurrences (match → ambiguity with `resolved:false`). That — and
 * only that — escalates here.
 *
 * Resolution order (the law, §3.2):
 *   1. Deterministic tie-break already happened inside match() for the common
 *      interchangeable-refrain case; nothing reaches here unless it was a true
 *      conflict.
 *   2. Re-issue the SAME round with the prior decisions PINNED (the committed
 *      sub-questions) and positional ids injected at the AMBIGUOUS UNITS ONLY —
 *      the unique remainder stays plain prose, never numbered. Low temperature
 *      keeps it a disambiguation, not a re-analysis. One whole-round re-run
 *      clears all of the round's ambiguities at once.
 *   3. Echo: each binding carries a few verbatim words of its unit; the harness
 *      verifies the echo against that id's content → rebind / retry once / drop
 *      loudly. This guards the injected numbering (the one place ids exist).
 *
 * Ids appear ONLY here. The model is id-free for all real analytical work.
 * Pure helpers + one model-calling orchestrator (callModel is injected, so the
 * logic is node-testable with a mock). Browser (window.PrepFallback) + node.
 */
const PrepFallback = (() => {
  function words(s) {
    return (String(s == null ? "" : s).toLowerCase().match(/[A-Za-z0-9À-ɏ'’]+/g)) || [];
  }

  // The echo guards against the model referencing a different / garbled unit:
  // at least 60% of the echo's words must appear in the unit's text. (Identical
  // units share all words, so any of them verifies — which is correct: for
  // truly interchangeable text the id, not the echo, carries the binding.)
  function echoMatches(echo, text) {
    const e = words(echo);
    if (!e.length) return false;
    const t = new Set(words(text));
    let hit = 0;
    for (const w of e) if (t.has(w)) hit++;
    return hit / e.length >= 0.6;
  }

  function safeJson(raw) {
    if (raw == null) return null;
    if (typeof raw === "object") return raw;
    let s = String(raw).trim().replace(/^```json?\n?/, "").replace(/\n?```$/, "").trim();
    try { return JSON.parse(s); } catch (_) {}
    const i = s.indexOf("{"), j = s.lastIndexOf("}");
    if (i >= 0 && j > i) { try { return JSON.parse(s.slice(i, j + 1)); } catch (_) {} }
    return null;
  }

  // Pin the committed sub-questions; inject ids only at the ambiguous units.
  function buildIdDisambiguationPrompt(questions, units) {
    const qlist = questions.map((q, i) => `${i + 1}. ${q}`).join("\n");
    const ulist = units.map((u) => `[${u.id}] ${String(u.text == null ? "" : u.text).replace(/\s+/g, " ").trim()}`).join("\n");
    return `You previously divided a topic into exactly these sub-questions:

${qlist}

A few passages recur verbatim in the source, so they cannot be located by their text alone — only by position. For EACH passage below (each labelled with a stable id in [brackets]), decide which sub-question above it belongs to. Keep the sub-questions exactly as given; do not re-frame them.

${ulist}

Respond with exactly ONE JSON object. No other text:
{"bindings": [{"id": "<the id shown in brackets>", "q": <sub-question number>, "echo": "<the first few words of that passage, verbatim>"}]}

Assign every listed id to exactly one sub-question number.`;
  }

  function parseIdEcho(raw) {
    const obj = safeJson(raw);
    if (!obj || !Array.isArray(obj.bindings)) return null;
    return obj.bindings
      .filter((b) => b && b.id != null)
      .map((b) => ({ id: String(b.id), q: b.q, echo: b.echo }));
  }

  /**
   * Resolve a round's unresolved duplicate ambiguities by a pinned, low-temp
   * re-run with ids on the ambiguous units only, echo-verified.
   *
   *  opts.questions   : committed sub-question strings, index i ↔ bucketKeys[i].
   *  opts.units       : [{ id, text }] — the ambiguous units (whole round; ids
   *                     must be unique across the round, e.g. `${label}:${segId}`).
   *  opts.bucketKeys  : bucket key per sub-question (default [0,1,…]).
   *  opts.callModel   : async (prompt, { temperature }) → model string. Injected.
   *  opts.temperature : default 0. opts.maxRounds : default 2 (initial + 1 retry).
   *
   * Returns { bindings: { [id]: bucketKey }, dropped: [id], rounds }.
   * Never throws: a failed/garbled re-run leaves the unit in `dropped` (the
   * caller keeps the deterministic tie-break guess and surfaces the residual).
   */
  async function idInjectedFallback(opts) {
    const questions = opts.questions || [];
    const bucketKeys = opts.bucketKeys || questions.map((_, i) => i);
    const temperature = opts.temperature == null ? 0 : opts.temperature;
    const maxRounds = opts.maxRounds == null ? 2 : opts.maxRounds;
    const callModel = opts.callModel;

    const byId = new Map((opts.units || []).map((u) => [String(u.id), u]));
    const bindings = {};
    let pending = (opts.units || []).slice();
    let rounds = 0;

    while (pending.length && rounds < maxRounds && typeof callModel === "function") {
      rounds++;
      let raw = null;
      try { raw = await callModel(buildIdDisambiguationPrompt(questions, pending), { temperature }); }
      catch (_) { raw = null; }
      const got = new Map((parseIdEcho(raw) || []).map((b) => [String(b.id), b]));
      const next = [];
      for (const u of pending) {
        const b = got.get(String(u.id));
        const qi = b && Number(b.q);
        const ok = b && Number.isInteger(qi) && qi >= 1 && qi <= questions.length && echoMatches(b.echo, byId.get(String(u.id)).text);
        if (ok) bindings[String(u.id)] = bucketKeys[qi - 1];
        else next.push(u);
      }
      pending = next;
    }
    return { bindings, dropped: pending.map((u) => String(u.id)), rounds };
  }

  return { echoMatches, safeJson, buildIdDisambiguationPrompt, parseIdEcho, idInjectedFallback };
})();

if (typeof module !== "undefined" && module.exports) module.exports = PrepFallback;
if (typeof window !== "undefined") window.PrepFallback = PrepFallback;
