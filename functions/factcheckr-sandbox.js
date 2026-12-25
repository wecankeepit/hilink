/**
 * factcheckr sandbox — node-side Pyodide runner (plan §6, Phase 5).
 *
 * createSandbox() → { run(code) → { ok, stdout, error }, destroy() }.
 * Runs are serialized per sandbox. A run that exceeds the timeout terminates
 * the worker (WASM can't be interrupted) and a fresh worker is spawned for
 * the next run, so a runaway loop can't contaminate later executions.
 */
"use strict";
const path = require("path");
const { Worker } = require("worker_threads");

const DEFAULT_TIMEOUT_MS = 15000;

function createSandbox(opts) {
  const timeoutMs = (opts && opts.timeoutMs) || DEFAULT_TIMEOUT_MS;
  let worker = null;
  let nextId = 1;
  let destroyed = false;
  let chain = Promise.resolve(); // serialize runs

  const spawn = () => new Worker(path.join(__dirname, "factcheckr-sandbox-worker.js"));

  const runOne = (code) => new Promise((resolve) => {
    if (destroyed) { resolve({ ok: false, stdout: "", error: "sandbox destroyed" }); return; }
    if (!worker) worker = spawn();
    const w = worker;
    const id = nextId++;
    const timer = setTimeout(() => {
      cleanup();
      try { w.terminate(); } catch (_) { /* ignore */ }
      if (worker === w) worker = null; // respawn lazily on next run
      resolve({ ok: false, stdout: "", error: `timeout after ${timeoutMs}ms (execution terminated)` });
    }, timeoutMs);
    const onMessage = (msg) => {
      if (!msg || msg.id !== id) return;
      cleanup();
      resolve({ ok: !!msg.ok, stdout: msg.stdout || "", result: msg.result || null, error: msg.error || null });
    };
    const onError = (e) => {
      cleanup();
      if (worker === w) worker = null;
      resolve({ ok: false, stdout: "", error: "worker error: " + String((e && e.message) || e) });
    };
    const cleanup = () => {
      clearTimeout(timer);
      w.off("message", onMessage);
      w.off("error", onError);
    };
    w.on("message", onMessage);
    w.on("error", onError);
    w.postMessage({ id, code });
  });

  return {
    run(code) {
      const p = chain.then(() => runOne(code));
      chain = p.then(() => undefined, () => undefined);
      return p;
    },
    destroy() {
      destroyed = true;
      if (worker) { try { worker.terminate(); } catch (_) { /* ignore */ } worker = null; }
    },
  };
}

module.exports = { createSandbox, DEFAULT_TIMEOUT_MS };
