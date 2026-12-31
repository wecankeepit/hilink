/**
 * site.js: the whole server part of a site's prompt box, for a site that needs nothing special. Its other half is browser/site.js.
 *
 *   // functions/index.js
 *   const { onRequest } = require("firebase-functions/v2/https");
 *   require("firebase-admin").initializeApp();
 *   const site = require("./wikiware/site");
 *   exports.wikiware = onRequest(site.options, site.handler);
 *
 * One address takes a wish, a part of a visit ({ visit }) and, as /or/*, a sign-in to an AI account of the visitor's own.
 * Who pays: that account when there is one, else free models. Never the site.
 *
 * What it knows of the site comes from its settings, `box`:
 *
 *   about     what the site is, what it is for and what its parts are called, in plain words: facts, no rules for single questions
 *   look      optional: what a model should know to change its looks, such as the names of its colors
 *   source    optional: { repo: "owner/name", files: /regex/ }, the public code a model may open. Only what is on GitHub for everyone
 *   database  optional: a Firestore database of its own, for a site that shares a Firebase project with others
 *   report    optional: { project, address }, where it says that someone visited (visits.js)
 */
const admin = require("firebase-admin");
const SET = require("./settings");
const accounts = require("./accounts");
const free = require("./free");
const limits = require("./limits");
const record = require("./record");
const turns = require("./turn");
const visits = require("./visits");
const web = require("./web");

const { site: SITE, gateway: GATEWAY, copilot = {}, secrets = [], box: BOX = {} } = SET;
const FILE_CHARS = 60_000;
const LIGHT_MAX = 60;    // a minute, for calls that ask no model
const LIST_MS = 6 * 3_600_000;
const USED_UP = "Today\u2019s free AI is used up. It comes back at midnight UTC, or you can use your own AI, free or paid.";
const NAME = new URL(SITE.address).hostname.replace(/^www\./, "");

if (BOX.database) {
    const { getFirestore } = require("firebase-admin/firestore");
    const own = admin.firestore;
    Object.defineProperty(admin, "firestore", { value: Object.assign(() => getFirestore(BOX.database), { FieldValue: own.FieldValue, FieldPath: own.FieldPath, Timestamp: own.Timestamp }) });
}

const INSTRUCTIONS = `You are the prompt box at the foot of ${NAME}. A visitor writes to you to ask about the site, to say what they think of it, or to change it. \
A change shows only in that visitor's own browser, at once, and can be undone.

${BOX.about || ""}

Answer with one JSON object and nothing else.

To look something up${BOX.source ? ' in the source first: {"read": ["<path from source-files>"]},' : ' first, answer with only {"read": [...]},'} ${turns.READ}

To answer a question: {"say": "..."}. Short and plain; Markdown is fine. If you don't know, say so; never invent a feature, a price or a link.

To change the site's looks: {"say": "one short plain sentence about what changed", and one or both of:
- ${turns.CSS} ${BOX.look || ""}
- ${turns.LATER}}
Change only what was asked, and make it plain to see.`;

/* ── The site's public code ── */
let paths = [], listedAt = 0;
async function sourceFiles() {
    if (!BOX.source || Date.now() - listedAt < LIST_MS) return paths;
    listedAt = Date.now();
    try {
        const res = await fetch(`https://api.github.com/repos/${BOX.source.repo}/git/trees/main?recursive=1`, { signal: AbortSignal.timeout(5000) });
        if (!res.ok) throw new Error(`answered ${res.status}`);
        paths = (await res.json()).tree.filter((f) => f.type === "blob").map((f) => f.path).filter((p) => !BOX.source.files || BOX.source.files.test(p)).slice(0, 600);
    } catch (err) {
        listedAt = Date.now() - LIST_MS + 10 * 60_000;   // tried again in ten minutes; the page is enough for most
        console.warn("[wikiware] no list of source files:", err.message);
    }
    return paths;
}
const openFiles = async (names) => (await Promise.all(names.map(async (path) => {
    const body = !paths.includes(path) ? undefined
        : await fetch(`https://raw.githubusercontent.com/${BOX.source.repo}/main/${path.split("/").map(encodeURIComponent).join("/")}`, { signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.text() : undefined), () => undefined);
    return turns.openedFile(path, body, FILE_CHARS);
}))).join("\n");

/* ── Free models ── */
const gatewayDoc = () => admin.firestore().doc("wikiwarePrivate/gateway");   // what renews the site's nameless account, where only the server can read
const signIn = GATEWAY && free.member({ store: { load: async () => (await gatewayDoc().get()).data()?.refresh, save: (refresh) => gatewayDoc().set({ refresh }) } });

const text = turns.text;
/** The talk as the browser sent it, checked: the visitor's words last. */
const talkOf = (messages) => (Array.isArray(messages) ? messages : []).slice(-7).filter((m) => m && typeof m.content === "string" && m.content.trim())
    .map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.content.slice(0, 4000) }));

class Refusal extends Error { constructor(status, words, account) { super(words); Object.assign(this, { status, account }); } }

async function wish(body, address, started) {
    const messages = talkOf(body.messages), last = messages[messages.length - 1];
    if (!last || last.role !== "user") throw new Refusal(400, "Say what you think, or what should change.");
    // On their own subscriptions one question comes here several times.
    if (!(body.plans ? limits.burstRateLimit(`own:${address}`, 20) : limits.burstRateLimit(address))) throw new Refusal(429, "Too many requests. Try again in a minute.");
    const work = limits.verifyProofOfWork(body.pow);
    if (!work.valid) throw new Refusal(403, work.reason);
    const held = accounts.openPass(body.pass);
    if (body.pass && !held) throw new Refusal(401, "Your sign-in has run out. Sign in again.", "signin");
    const over = held ? null : turns.viaBrowser(body.plans), own = held || over;
    if (!own && !GATEWAY) throw new Refusal(503, "This site has no free AI: use your own AI, free or paid.");
    if (!own && !(await limits.checkDailyIpLimit(address) && await limits.checkGlobalDailyCap())) throw new Refusal(503, USED_UP);

    const target = text(body.target, 3000), deadline = started + 240_000;
    const more = target ? { pointedAt: target.split("\n")[0] } : {};
    const ask = over || (held ? accounts.asker(held, { deadline })
        : free.asker({ signIn, deadline, ...(GATEWAY.origin ? { origin: GATEWAY.origin } : {}), zone: text(body.zone, 60), log: (line) => console.log("[wikiware] model", JSON.stringify(line)) }));
    const files = await sourceFiles();
    try {
        const answer = await turns.answerTurn({
            messages, instructions: INSTRUCTIONS, open: files.length ? openFiles : null, web, pictures: true, files: body.files, zone: text(body.zone, 60),
            context: [
                ["pointed-at", target],
                ["page", text(body.page, 24_000), "tag#id.classes, width x height, letter size, color"],
                ["page-text", text(body.text, 16_000)],
                ["earlier-changes", text(body.css, 20_000)],
                ["source-files", files.join("\n")],
            ],
        }, ask);
        if (answer.ask) return { ask: answer.ask, kept: answer.kept };
        await record.keep(record.rowOf(last.content, answer, more));
        const { say, css, pictures, later, cost } = answer;
        return { say, css, pictures, later, ...(held && cost !== null ? { cost } : {}) };
    } catch (error) {
        const usedUp = error instanceof free.UsedUp;
        await record.keep(record.rowOf(last.content, null, { ...more, ...(error.account || usedUp ? { failed: error.account || "free runs used up" } : {}) }));
        console.warn("[wikiware] no answer:", error.message, error.detail || "");
        if (usedUp) throw new Refusal(503, USED_UP);
        if (error.account) throw new Refusal(502, error.message, held ? error.account : undefined);
        throw new Refusal(503, own ? "No answer came. Your words are still here, so you can try again." : "Free AI can\u2019t answer right now. Try again later, or use your own AI, free or paid.");
    }
}

async function handler(req, res) {
    const started = Date.now(), address = limits.addressOf(req), body = req.body && typeof req.body === "object" ? req.body : {};
    res.set("Cache-Control", "private, no-store");
    if (req.method !== "POST") return res.status(405).json({ error: "POST only." });
    const what = /^\/or\/(\w+)$/.exec(req.path)?.[1];
    try {
        if ((what || body.visit) && !limits.burstRateLimit(`light:${address}`, LIGHT_MAX)) throw new Refusal(429, "Too many requests. Try again in a minute.");
        if (what) {
            const out = await accounts.account(what, { origin: req.headers.origin, cookie: req.headers.cookie, body });
            if (out.cookie) res.set("Set-Cookie", out.cookie);
            return res.status(out.status).json(out.body);
        }
        if (body.visit) {
            const kept = SITE.origins.includes(req.headers.origin) && await visits.add(body.visit, { agent: req.headers["user-agent"] });
            if (kept && BOX.report) await visits.report(BOX.report);
            return res.status(204).end();
        }
        return res.json(await wish(body, address, started));
    } catch (error) {
        if (error instanceof Refusal) return res.status(error.status).json({ error: error.message, ...(error.account ? { account: error.account } : {}) });
        console.error("[wikiware]", error);
        return res.status(503).json({ error: what ? "The sign-in could not be checked. Try again." : "That did not work. Try again." });
    }
}

const options = {
    cors: [...SITE.origins, /^http:\/\/localhost(:\d+)?$/], timeoutSeconds: 300, memory: "1GiB", maxInstances: 5, invoker: "public",
    // A deploy stops at a secret that doesn't exist: Copilot's only when the site has an app at GitHub.
    secrets: [...(BOX.secrets || secrets), ...(copilot.clientId ? ["COPILOT_CLIENT_SECRET"] : [])],
};

module.exports = { handler, options, INSTRUCTIONS };
