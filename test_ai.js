"use strict";
/* Which AI answers a visitor without an OpenRouter key (functions/ai.js), and that a request with a key goes on as before. */
const assert = require("assert");
const fs = require("fs");
process.env.VISITOR_SEAL = "a seal for this test only";
const { aiFetch, withVisitorAi, nextAsk, named, askModel, promptOf } = require("./functions/ai.js");
const { runAtomizr } = require("./functions/atomizr-engine.js");
const { UsedUp } = require("./functions/wikiware/free.js");
const { AccountError } = require("./functions/wikiware/account-error.js");
const { seal } = require("./functions/wikiware/accounts.js")._test;
const settings = require("./functions/wikiware.settings.js");

const HERE = "https://your-project-id.web.app";
async function call(handler, body, { origin = HERE, method = "POST" } = {}) {
  const out = { code: 200 };
  const res = { set: () => res, status: (c) => { out.code = c; return res; }, json: (b) => { out.body = b; return res; } };
  await handler({ method, body, headers: { origin, "x-forwarded-for": "203.0.113.5" } }, res);
  return out;
}
const send = async (res, produce) => {
  try { res.json(named(await Promise.race([produce(), nextAsk()]))); } catch (e) { res.status(500).json({ detail: e.message }); }
};
const asked = [];
const count = async (address) => { asked.push(address); return null; };
const freeSays = (text) => () => async (_prompt, read) => ({ text: read(text), by: "maker/model" });
const ask = (parts) => withVisitorAi((req, res) => askModel(req, res, send), { count, ...parts });
const hello = { messages: [{ role: "user", content: "Hello" }], ai: "free" };

(async () => {
  // Free AI answers, and the ask is counted for that visitor.
  assert.deepStrictEqual((await call(ask({ freeAsker: freeSays("Hi") }), hello)).body, { text: "Hi", by: "maker/model" });
  assert.deepStrictEqual(asked, ["203.0.113.5"]);

  // Refusals reach the visitor in words, and nothing is asked.
  const never = () => async () => assert.fail("asked");
  const usedUp = async () => ({ status: 402, message: "used up" });
  assert.strictEqual((await call(ask({ count: usedUp, freeAsker: never }), hello)).body.detail, "used up");
  assert.match((await call(ask({ freeAsker: never }), { ...hello, messages: [{ role: "user", content: "x".repeat(200_001) }] })).body.detail, /too long/);
  assert.strictEqual((await call(ask({ freeAsker: never }), hello, { origin: "https://example.com" })).code, 403);
  assert.strictEqual((await call(ask({ freeAsker: never }), { messages: hello.messages })).code, 400);
  assert.strictEqual((await call(ask({ freeAsker: never }), { ...hello, messages: [{ role: "user", content: [] }] })).code, 400);
  const quiet = console.error; console.error = () => {};
  assert.match((await call(ask({ freeAsker: () => async () => { throw new UsedUp(); } }), hello)).body.detail, /used up/);
  assert.match((await call(ask({ freeAsker: () => async () => { throw new Error("secret detail"); } }), hello)).body.detail, /^Free AI couldn't/);

  // A prompt that wants JSON does not take an answer without any.
  const json = { ...hello, response_format: { type: "json_object" } };
  assert.match((await call(ask({ freeAsker: freeSays("Sorry, no.") }), json)).body.detail, /couldn't/);
  assert.strictEqual((await call(ask({ freeAsker: freeSays('```json\n{"a":1}\n```') }), json)).code, 200);
  console.error = quiet;

  // The visitor's own plan: with a good pass only, and never counted against free AI.
  const own = { ownAsker: (held) => async () => ({ text: `from ${held.provider}`, by: null }), count: () => assert.fail("counted"), freeAsker: never };
  const pass = seal({ provider: "copilot", key: "token" }, "pass");
  assert.strictEqual((await call(ask(own), { messages: hello.messages, pass })).body.text, "from copilot");
  assert.strictEqual((await call(ask(own), { messages: hello.messages, pass: "x".repeat(60) })).code, 401);
  const warn = console.warn; console.warn = () => {};
  const broke = { ...own, ownAsker: () => async () => { throw new AccountError("credit", "Your plan has no use left."); } };
  assert.strictEqual((await call(ask(broke), { messages: hello.messages, pass })).body.detail, "Your plan has no use left.");
  console.warn = warn;

  // An engine that speaks OpenRouter's language is answered by free AI, once, and two visitors at a time don't mix.
  const atoms = (s) => JSON.stringify({ atoms: [{ ordinal: 0, sentence: s, spans: ["Cats purr."] }], references: [] });
  const tool = (s) => withVisitorAi((req, res) => send(res, () => runAtomizr(req.body.document, req.body.model, req.body.apiKey, {})), { count, freeAsker: freeSays(atoms(s)) });
  const both = await Promise.all(["One.", "Two."].map((s) => call(tool(s), { document: "Cats purr.", ai: "free" })));
  assert.deepStrictEqual(both.map((r) => r.body.atoms[0].sentence), ["One.", "Two."]);
  assert.strictEqual(both[0].body.settings.model, "maker/model");
  assert(!JSON.stringify(both[0].body).includes('"visitor"'));

  // The visitor's subscriptions: each prompt goes back to the browser, and the tool runs again with the answers so far.
  const { tagChunk } = require("./functions/cleanr-v3.js");
  const viaPlans = withVisitorAi((req, res) => send(res, () => tagChunk("Smith 2020 says so.", async (prompt) => {
    const got = await (await aiFetch("https://openrouter.ai/x", { body: JSON.stringify({ messages: [{ role: "user", content: prompt }] }) })).json();
    return { content: got.choices[0].message.content };
  })), { count: () => assert.fail("counted"), freeAsker: never });
  let plans = { answers: [], by: "", kept: {} };
  const prompts = [];
  let last;
  for (const words of ["nothing useful", '[{"text":"Smith 2020","type":"citation","work":"Smith"}]']) {
    last = (await call(viaPlans, { plans })).body;
    assert(last.ask.includes("Smith 2020 says so."));
    prompts.push(last.ask);
    plans = { answers: [...plans.answers, words], by: "Codex", kept: last.kept };
  }
  assert.strictEqual(prompts.length, 2);
  last = (await call(viaPlans, { plans })).body;
  assert.strictEqual(last.items[0].text, "Smith 2020");
  assert.strictEqual((await call(viaPlans, { plans: "yes" })).code, 400);
  assert.strictEqual((await call(viaPlans, { plans }, { origin: "https://example.com" })).code, 403);

  // With a key, the request is OpenRouter's, untouched, whatever else it carries.
  const real = globalThis.fetch;
  let went = null;
  globalThis.fetch = async (url, init) => { went = { url, init }; return new Response("{}"); };
  await call(withVisitorAi(async (req, res) => { await aiFetch("https://openrouter.ai/x", { body: "{}" }); res.json(req.body); }), { apiKey: "k", model: "m", ai: "free" }, { origin: undefined });
  assert.strictEqual(went.url, "https://openrouter.ai/x");
  globalThis.fetch = real;

  assert.strictEqual(promptOf([{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c" }]),
    "[Request]\na\n\n[Your earlier answer]\nb\n\n[Request]\nc");

  // The page and the server name the same app at GitHub, and the page does not name the gateway.
  const page = fs.readFileSync("./public/app.js", "utf8");
  assert.strictEqual(page.match(/const COPILOT = \{ clientId: "(.*)" \}/)[1], settings.copilot.clientId);
  assert(!page.includes(settings.gateway.web.projectId));
  console.log("ai: free AI, own plan and OpenRouter key all pass");
})().catch((e) => { console.error(e); process.exit(1); });
