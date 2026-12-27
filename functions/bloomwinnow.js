/**
 * A caller like makeOpenRouterCaller() that asks bloomwinnow instead (its docs/run-contract.md §15.22): the answers come from the
 * subscriptions of the person whose bloomwinnow key it is given. The key is used for this request only and never kept or logged.
 */
const { randomUUID } = require("node:crypto");

const API = () => process.env.BLOOMWINNOW_API || "https://bloomwinnow.web.app/v1";
const WAIT_S = 45; // the longest it holds a request
const ASK_MS = 8 * 60_000;

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

function makeBloomwinnowCaller({ key, level = 1, ms = ASK_MS }) {
  const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  return async (prompt) => {
    const body = JSON.stringify({ need: { out: "text", level }, prompt, requestId: randomUUID(), wait: WAIT_S });
    const until = Date.now() + ms;
    let run = "";
    let misses = 0;
    while (Date.now() < until && misses < 5) {
      let status = 0;
      let got = {};
      try {
        const signal = AbortSignal.timeout((WAIT_S + 15) * 1000);
        // The same requestId goes with every try, so nothing is asked twice.
        const r = run
          ? await fetch(`${API()}/ask/${run}?wait=${WAIT_S}`, { headers, signal })
          : await fetch(`${API()}/ask`, { method: "POST", headers, body, signal });
        status = r.status;
        got = await r.json().catch(() => ({}));
      } catch (_) { /* not reached: tried again below */ }
      if (status === 200 || status === 202) {
        misses = 0;
        if (got.status === "done") return { content: String(got.answer || "").trim(), finish: "stop" };
        if (got.status === "failed") throw new Error("bloomwinnow could not answer");
        run = run || got.run_id || "";
        if (status === 202) await pause(2000);
        continue;
      }
      // Out of allowance for a while, or something this ask got wrong: asking again would not help.
      if ((status >= 400 && status < 500 && status !== 429) || got.error?.reason === "allowance") {
        throw new Error(got.error?.message || `bloomwinnow: HTTP ${status}`);
      }
      misses += 1;
      await pause(misses * 2000);
    }
    throw new Error("bloomwinnow took too long");
  };
}

module.exports = { makeBloomwinnowCaller };
