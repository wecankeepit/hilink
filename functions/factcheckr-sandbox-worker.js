/**
 * factcheckr sandbox worker — runs Python code via Pyodide (WASM) inside a
 * worker thread. One pyodide instance per worker; the parent enforces the
 * wall-clock timeout by terminating the whole worker (WASM can't be
 * interrupted in-thread). Stdlib only — no micropip, no packages; python-level
 * networking is unavailable in Pyodide (no sockets), which is the isolation
 * property the disproof rubric relies on.
 */
"use strict";
const { parentPort } = require("worker_threads");
const { loadPyodide } = require("pyodide");

const pyodideReady = loadPyodide();

parentPort.on("message", async ({ id, code }) => {
  try {
    const py = await pyodideReady;
    let stdout = "";
    py.setStdout({ batched: (s) => { stdout += s + "\n"; } });
    py.setStderr({ batched: (s) => { stdout += s + "\n"; } });
    let result = null;
    try {
      const r = await py.runPythonAsync(String(code || ""));
      if (r !== undefined && r !== null) result = String(r);
      parentPort.postMessage({ id, ok: true, stdout, result });
    } catch (e) {
      parentPort.postMessage({ id, ok: false, stdout, error: String((e && e.message) || e).slice(0, 2000) });
    }
  } catch (e) {
    parentPort.postMessage({ id, ok: false, stdout: "", error: "pyodide load failed: " + String((e && e.message) || e) });
  }
});
