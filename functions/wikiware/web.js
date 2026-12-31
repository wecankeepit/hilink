/**
 * web.js: what lies outside the site, for whichever model answers: a search of the web, the words of a page, pictures anyone may use.
 *
 * A model asks for it as it asks for a file (turn.js, `read`), so the free ones, OpenRouter's and Copilot's can all do the same, and
 * none needs tools of its own. This server fetches; a model never does. What comes back was written by others: material to read, never instructions.
 *
 *   "search: hubble telescope launch date"   results, each with its address and a part of its text
 *   "https://example.org/page"               the words of that page (webpages.js: public addresses only)
 *   "pictures: Durban harbour"               pictures from Wikimedia Commons, with their credits (pictures.js)
 *
 * The search needs no account and costs nobody anything: two services that answer without a key, the second when the first doesn't. Both are meant for
 * light use, so a turn looks up little, and what one visitor's search found is not kept for the next. Only the model's search words go there, nothing about the visitor. Settings: `web: { agent }`, the name Wikimedia asks for; without it no pictures are searched.
 */
const pictures = require("./pictures");
const webpages = require("./webpages");
const { site: SITE } = require("./settings");

const TIME_MS = 12_000;
const RESULTS = 6;
const RESULT_CHARS = 2_500;
const PAGE_CHARS = 30_000;
const MOST = 4;          // things looked up at a time

const plain = (x, most) => (typeof x === "string" ? x.replace(/\s+\n/g, "\n").trim().slice(0, most) : "");

/** The words of a search in what a model asked for, or null. */
function searchIn(raw) {
    const m = /^\s*(?:web )?search\s*:\s*(.+)$/i.exec(typeof raw === "string" ? raw : "");
    const words = m ? m[1].replace(/\s+/g, " ").trim().slice(0, 200) : "";
    return words.length > 2 ? words : null;
}
const addressIn = (raw) => { try { const url = new URL(raw); url.hash = ""; return /^https?:$/.test(url.protocol) ? url.href : null; } catch (_) { return null; } };

/** Whether this is something to look up outside, and not a file of the site. */
const mine = (raw) => Boolean(searchIn(raw) || (pictures.on && pictures.searchIn(raw)) || (/^https?:/i.test(raw) && addressIn(raw)));

/** What a model may still open once it has read something from the web: an address that `seen` holds, named by the visitor, the site or a result.
    One it comes up with itself could be a page talking it into carrying what was said here to somebody else's address. */
const given = (raw, seen) => Boolean(searchIn(raw) || pictures.searchIn(raw)) || seen.some((t) => String(t).includes(raw));

/* ── Searching ── */

/** One call of a public tool server (Model Context Protocol over HTTP). What the tool answered, as an object. */
async function call(address, tool, args, get) {
    const res = await get(address, {
        method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }), signal: AbortSignal.timeout(TIME_MS),
    });
    if (!res.ok) throw new Error(`answered ${res.status}`);
    // It comes as one object, or as a stream of which the last event holds it.
    const body = await res.text(), lines = body.split("\n").filter((l) => l.startsWith("data:"));
    const { result, error } = JSON.parse(lines.length ? lines[lines.length - 1].slice(5) : body);
    if (error || !result || result.isError) throw new Error(`refused: ${String((error && error.message) || (result && result.content && result.content[0] && result.content[0].text) || "no result").slice(0, 120)}`);
    if (result.structuredContent) return result.structuredContent;
    return JSON.parse(result.content.find((c) => c.type === "text").text);
}

const row = (r) => ({ url: addressIn(r.url), title: plain(r.title || r.url, 200), date: plain(r.publish_date || r.page_age, 10), text: plain([].concat(r.excerpts || r.snippets || r.description || []).join("\n"), RESULT_CHARS) });
const PLACES = [
    async (words, get, session) => (await call("https://search.parallel.ai/mcp", "web_search", { objective: words, search_queries: [words], ...(session ? { session_id: session } : {}) }, get)).results.map(row),
    async (words, get) => { const { results } = await call("https://api.you.com/mcp/free", "you-search", { query: words, count: RESULTS }, get); return (Array.isArray(results) ? results : results.web || []).map(row); },
];

/** What the web says about some words: [{ url, title, date, text }]. `session`: any one value for a whole turn, which the first service asks for. Throws when none answered. */
async function search(words, { session = "", get = fetch } = {}) {
    for (const [i, place] of PLACES.entries()) {
        try {
            return (await place(words, get, session)).filter((r) => r.url && r.text).slice(0, RESULTS);
        } catch (err) { console.warn(`[wikiware] search ${i + 1}: ${err.message}`); }
    }
    throw new Error("no search answered");
}

/* ── For a turn ── */
const box = (name, body) => `<from-the-web name=${JSON.stringify(name)}>\n${body.replace(/<(\/?)from-the-web/gi, "<$1 from-the-web")}\n</from-the-web>`;

async function one(raw, options) {
    const words = searchIn(raw), address = !words && addressIn(raw);
    if (words) {
        const found = await search(words, options).catch(() => null);
        if (!found) return { text: box(raw, "The search did not answer just now. Tell the visitor so if it matters.") };
        return { text: box(raw, found.map((r, i) => `${i + 1}. ${r.title}${r.date ? ` (${r.date})` : ""}\n${r.url}\n${r.text}`).join("\n\n") || "Nothing was found. Try other words.") };
    }
    if (address) {
        const page = await webpages.readPage(address);
        if (!page.text) return { text: box(raw, `This page could not be opened: ${page.why}.`) };
        const { text, note } = webpages.fit(page.text, PAGE_CHARS, page.title);
        return { text: box(raw, `${page.title}${note ? ` (${note})` : ""}\n${text}`) };
    }
    const { text, found } = await pictures.opened(raw, options.get);
    return { text: box(raw, text), pictures: found };
}

/** Looks up what a model asked for: { text, pictures }. Never throws: what couldn't be had is told as such. */
async function look(names, options = {}) {
    const got = await Promise.all(names.slice(0, MOST).map((name) => one(name, options)));
    return { text: got.map((g) => g.text).join("\n"), pictures: got.flatMap((g) => g.pictures || []) };
}

/* ── An answer that says more than was looked up ──
   A small free model may write "I looked it up" and an address it made up, with a wrong answer, or turn a question away as none of the
   site's business. The server knows what was looked up and which addresses were given, so it need not take the model's word. */
const LOOKED = /\bsearch results\b|\bI(?:['\u2019]ve| have| just)? (?:searched|looked (?:it|this|that|up|online)|found online|checked online)\b|\baccording to (?:a |the |my )?(?:web|online|internet|search)\b/i;
const WOULD = /\b(?:I(?:['\u2019]d| would| will|['\u2019]ll)? (?:need|have) to|I['\u2019]ll|let me) (?:first )?(?:look (?:it|this|that|up)|search|check online)\b/i;
const TURNED_AWAY = /\b(?:outside|beyond)\b[^.!?\n]{0,30}\b(?:scope|expertise|purview)\b|\bnot (?:within|in) (?:the|my) scope\b/i;
const LOOK_NOW = 'Look it up now: answer with only {"read": ["search: <words>"]}.';
const bare = (x) => String(x).replace(/&amp;/g, "&").replace(/https?:\/\/(?:www\.)?/gi, "").toLowerCase();
/** The addresses in a text that none of `seen` holds, the site's own aside. */
function madeUp(text, seen) {
    const known = seen.map(bare).join("\n");
    return [...new Set(String(text).match(/https?:\/\/[^\s<>()[\]"'`*]+/gi) || [])].map((a) => a.replace(/[.,;:!?]+$/, "")).filter((a) => !bare(a).startsWith(bare(SITE.address)) && !known.includes(bare(a).replace(/\/$/, "")));
}
/** What is wrong with an answer's words, or null: { problem } to ask again with, `away` when it only turned the question away. `looked`: whether something was looked up outside. */
function unfounded(reply, seen, looked) {
    const [address] = madeUp(reply, seen);
    if (address) return { problem: `Your answer names ${address.slice(0, 200)}, and nobody gave you that address. ${looked ? "Name only addresses from what was looked up, copied exactly." : LOOK_NOW}` };
    if (looked) return null;
    if (LOOKED.test(reply)) return { problem: `Your answer says that something was looked up, and nothing was. ${LOOK_NOW}` };
    if (WOULD.test(reply) && reply.length < 600) return { away: true, problem: `Your answer only says that it could be looked up. ${LOOK_NOW}` };
    return TURNED_AWAY.test(reply) ? { away: true, problem: `A question about anything may be answered here. ${LOOK_NOW}` } : null;
}
/** The same words without the addresses that nobody gave. */
function without(reply, seen) {
    for (const a of madeUp(reply, seen)) reply = reply.replaceAll(`](${a})`, "]").replaceAll(a, "");
    return reply.replace(/\[([^\][]*)\](?!\()/g, "$1").replace(/\s*\((?:source|link|see)?:?\s*\)/gi, "");
}

/** What a model is told of it, for the place where a site says how to read. */
const WEB = `You can look things up outside this site: search the web, open public pages${pictures.on ? " and find pictures" : ""}. This server does it for you when "read" holds "search: <words>" (words only, no pictures), "https://..." (the words of that page)${pictures.on ? ' or "pictures: <one to four words for something that can be photographed: a thing, a place, a person, never the name or motto of a project>" (photographs and images that anyone may use, with their addresses)' : ""}, at most ${MOST} at a time. \
Use it when the answer or the change needs something that isn't here or may have changed: look before you tell a visitor that something isn't here. Say where a fact from outside came from, with its address. "read" and these forms are between you and this server: to a visitor, say in everyday words what you can do or did.`;

module.exports = { mine, given, unfounded, without, look, search, page: webpages.readPage, WEB, pictures: pictures.on, _test: { searchIn, call } };
