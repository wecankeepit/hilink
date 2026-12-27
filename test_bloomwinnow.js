// functions/bloomwinnow.js against a stand-in: an answer at once, one that is waited for, and a refusal that isn't asked again.
const assert = require("node:assert");
const http = require("node:http");
const { makeBloomwinnowCaller } = require("./functions/bloomwinnow");

(async () => {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    const body = raw ? JSON.parse(raw) : null;
    seen.push({ url: req.url, key: req.headers.authorization, body });
    const send = (status, got) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(got)); };
    if (req.url.startsWith("/ask/")) return send(200, { status: "done", answer: " later " });
    if (body.prompt === "slow") return send(202, { status: "running", run_id: "c/t" });
    if (body.prompt === "out") return send(503, { error: { reason: "allowance", message: "all plans are used up" } });
    return send(200, { status: "done", answer: "now" });
  }).listen(0);
  await new Promise((r) => server.once("listening", r));
  process.env.BLOOMWINNOW_API = `http://127.0.0.1:${server.address().port}`;
  const call = makeBloomwinnowCaller({ key: "k" });

  assert.deepStrictEqual(await call("quick"), { content: "now", finish: "stop" });
  assert.strictEqual(seen[0].key, "Bearer k");
  assert.deepStrictEqual(seen[0].body.need, { out: "text", level: 1 });
  assert.strictEqual((await call("slow")).content, "later");
  assert.strictEqual(seen.at(-1).url, "/ask/c/t?wait=45");
  const before = seen.length;
  await assert.rejects(call("out"), /all plans are used up/);
  assert.strictEqual(seen.length, before + 1);
  server.close();
  console.log("test_bloomwinnow: ok");
})().catch((e) => { console.error(e); process.exit(1); });
