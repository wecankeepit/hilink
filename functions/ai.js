/**
 * Which AI answers a visitor who has given no OpenRouter key: free models, their own GitHub Copilot plan, or the subscriptions
 * their browser asks through the gateway's window.
 *
 * The engines keep speaking OpenRouter's language. withVisitorAi() wraps an endpoint: when a request from this site's own
 * page carries `ai: "free"` or a `pass` (wikiware/accounts.js) instead of an apiKey, every aiFetch() made while it is
 * answered goes to that AI and comes back shaped like OpenRouter's reply. Any other request goes on as it came.
 * With `plans` (wikiware/plans.js) the reply is { ask, kept } instead, a prompt for the browser to have answered, until the
 * browser has sent every answer the tool needs. So a tool must ask one thing after the other, and the same things each time.
 */
const { AsyncLocalStorage } = require("node:async_hooks");
const accounts = require("./wikiware/accounts");
const free = require("./wikiware/free");
const limits = require("./wikiware/limits");
const { viaBrowser } = require("./wikiware/plans");
const { site: SITE, copilot: COPILOT } = require("./wikiware/settings");

const visitor = new AsyncLocalStorage();
const ASK_MS = 240_000;
const FREE_MAX_CHARS = 200_000;
const PER_MINUTE = 40;
const NO_MODEL = "visitor";
const LOCALHOST = /^http:\/\/localhost(:\d+)?$/;

const USED_UP = "Today's free AI is used up. It comes back at midnight UTC, or you can use AI you've already paid for.";
const NONE_ANSWERED = "Free AI couldn't answer that just now. Try again in a while, or use AI you've already paid for.";
const TOO_LONG = "That is too long for free AI. Use a shorter text, or AI you've already paid for.";
const TOO_FAST = "Too many requests. Try again in a minute.";

/** What a function that asks for visitors needs. The Copilot secret only once the site has its app: a deploy stops at one that doesn't exist. */
const OPTIONS = { memory: "1GiB", secrets: ["VISITOR_SEAL", ...(COPILOT.clientId ? ["COPILOT_CLIENT_SECRET"] : [])] };

const local = () => process.env.FUNCTIONS_EMULATOR === "true";
const fromHere = (origin) => SITE.origins.includes(origin) || (local() && LOCALHOST.test(origin || ""));

function firestore() {
  const admin = require("firebase-admin");
  if (!admin.apps.length) admin.initializeApp();
  return admin.firestore();
}

/** What renews this site's nameless account at the gateway, kept where only the server can read. */
const gatewayDoc = () => firestore().doc("config/gateway");
const signIn = free.member({
  store: {
    load: async () => (await gatewayDoc().get()).data()?.refresh,
    save: (refresh) => gatewayDoc().set({ refresh }),
  },
});

/** One prompt from a chat: the models behind this take no list of messages. */
function promptOf(messages) {
  if (messages.length === 1) return String(messages[0].content);
  return messages.map((m) => `[${m.role === "assistant" ? "Your earlier answer" : "Request"}]\n${m.content}`).join("\n\n");
}

/** Throws when JSON was asked for and none is there, so that the next free model is asked. */
function readerFor(body, prompt) {
  const wantsJson = body.response_format?.type === "json_object" || /\bJSON\b/.test(prompt);
  return (text) => {
    if (wantsJson && !/[[{][\s\S]*[\]}]/.test(text)) throw new Error("no JSON in the answer");
    return text;
  };
}

/** Counts one ask against the visitor's day and the site's. A count that can't be kept stops the free ask. */
async function countFree(address) {
  firestore();
  if (!limits.burstRateLimit(`ai:${address}`, PER_MINUTE)) return { status: 400, message: TOO_FAST };
  if (!(await limits.checkDailyIpLimit(address)) || !(await limits.checkGlobalDailyCap())) return { status: 402, message: USED_UP };
  return null;
}

const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
// Never 429 or 5xx: the engines would ask again, and the free route has already tried its models.
const refusal = (status, message) => reply(status, { error: { message } });

/** Asks for one visitor. `parts` lets a test put its own in. */
async function answer(who, body, parts = {}) {
  const { count = countFree, freeAsker = free.asker, ownAsker = accounts.asker } = parts;
  const prompt = promptOf(body.messages);
  const deadline = Date.now() + ASK_MS;
  try {
    let got;
    if (who.plans) {
      got = await who.plans.carry(() => who.plans(prompt));
      if (typeof got.ask === "string") {
        who.next.give(got);
        return new Promise(() => {});   // the reply has gone; this run of the tool ends here
      }
    } else if (who.held) {
      got = await ownAsker(who.held, { deadline })(prompt);
    } else {
      if (prompt.length > FREE_MAX_CHARS) return refusal(413, TOO_LONG);
      const no = await count(who.address);
      if (no) return refusal(no.status, no.message);
      const log = (line) => console.log("[ai] free", JSON.stringify(line));
      got = await freeAsker({ signIn, zone: who.zone, first: free.CAREFUL_FIRST, deadline, log })(prompt, readerFor(body, prompt));
    }
    if (got.by) who.by?.add(got.by);
    return reply(200, { model: got.by, choices: [{ message: { role: "assistant", content: got.text }, finish_reason: "stop" }] });
  } catch (error) {
    if (error.account) {
      console.warn(`[ai] own account: ${error.account} ${error.detail}`);
      return refusal(error.account === "signin" ? 401 : 400, error.message);
    }
    if (error instanceof free.UsedUp) return refusal(402, USED_UP);
    console.error("[ai]", error.message);
    return refusal(424, NONE_ANSWERED);
  }
}

/** fetch() for a chat completion: to the visitor's AI inside withVisitorAi, else to the address as given. */
function aiFetch(url, init) {
  const who = visitor.getStore();
  return who ? answer(who, JSON.parse(init.body), who.parts) : fetch(url, init);
}

/** What the browser is to have answered next. Never, for an AI that this server asks itself. */
const nextAsk = () => visitor.getStore()?.next.promise ?? new Promise(() => {});

/** A tool's result, with the AIs that answered in place of the name the engines were given. */
function named(result) {
  const who = visitor.getStore();
  if (!who) return result;
  const by = [...who.by].join(", ") || (who.held ? "GitHub Copilot" : "free AI");
  return JSON.parse(JSON.stringify(result, (key, value) => (value === NO_MODEL && /model/i.test(key) ? by : value)));
}

/** Wraps an endpoint that takes `apiKey` and `model` in its body. */
function withVisitorAi(handler, parts) {
  return async (req, res) => {
    const body = req.body || {};
    if (req.method !== "POST" || body.apiKey || (body.ai !== "free" && !body.pass && !body.plans)) return handler(req, res);
    if (!fromHere(req.headers.origin)) return res.status(403).json({ error: "Not from this site." });
    const held = body.pass ? accounts.openPass(body.pass) : null;
    if (body.pass && !held) return res.status(401).json({ error: "Your sign-in has run out. Sign in again." });
    const plans = viaBrowser(body.plans);
    if (body.plans && !plans) return res.status(400).json({ error: "plans must hold a list of answers" });
    const next = {};
    next.promise = new Promise((give) => { next.give = give; });
    const who = { held, plans, next, address: limits.addressOf(req), zone: typeof body.zone === "string" ? body.zone.slice(0, 60) : "", parts, by: new Set() };
    // The engines want a key and a model named; aiFetch uses neither.
    req.body = { ...body, apiKey: "visitor", model: NO_MODEL };
    return visitor.run(who, () => handler(req, res));
  };
}

/** POST { messages, response_format?, ai | pass | plans } → { text, by }: the tools that write their prompts in the page. */
async function askModel(req, res, send) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed. Use POST." });
  const { messages, response_format } = req.body || {};
  if (!visitor.getStore()) return res.status(400).json({ error: "ai, pass or plans is required" });
  if (!Array.isArray(messages) || !messages.length || messages.length > 20 || !messages.every((m) => m && typeof m.content === "string" && m.content)) {
    return res.status(400).json({ error: "messages must be 1-20 { role, content } with text" });
  }
  return send(res, async () => {
    const got = await aiFetch(null, { body: JSON.stringify({ messages, response_format }) });
    const data = await got.json();
    if (!got.ok) throw new Error(data.error.message);
    return { text: data.choices[0].message.content, by: data.model };
  }, "No answer");
}

/** The visitor's sign-in to an account of their own, reached as /or/* on the site's address, so that its cookie is the site's. */
async function ownAccount(req, res) {
  res.set("Cache-Control", "private, no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only." });
  if (!limits.burstRateLimit(`or:${limits.addressOf(req)}`, PER_MINUTE)) return res.status(429).json({ error: TOO_FAST });
  try {
    const out = await accounts.account(req.path.replace(/^\/or\//, ""), { origin: req.headers.origin, cookie: req.headers.cookie, body: req.body, local: local() });
    if (out.cookie) res.set("Set-Cookie", out.cookie);
    return res.status(out.status).json(out.body);
  } catch (error) {
    console.error("[ownAccount]", error.message);
    return res.status(502).json({ error: "The sign-in could not be checked. Try again." });
  }
}

module.exports = { OPTIONS, aiFetch, withVisitorAi, nextAsk, named, askModel, ownAccount, promptOf };
