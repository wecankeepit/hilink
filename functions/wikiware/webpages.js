/**
 * webpages.js: the text of the web pages a visitor names in the box.
 *
 * The models that answer cannot open an address, so this server fetches the page and its words go into
 * the prompt. It costs no inference. Anyone can type an address, so only public ones are opened:
 * http(s) on the usual port, each name resolved here and refused when it leads to a private or reserved
 * network, checked again at every redirect, with limits on size and time. What comes back is material for a
 * model to read, never instructions.
 */
const http = require("http");
const https = require("https");
const dns = require("dns");
const net = require("net");
const zlib = require("zlib");
const { site: SITE, words: W = {} } = require("./settings");

const MAX_PAGES = 2;
const MAX_BYTES = 4_000_000;
const MAX_REDIRECTS = 4;
const TIME_MS = 9_000;
const CACHE_MS = 10 * 60_000;
const MAX_TEXT = 400_000;
const THIN_CHARS = 100;      // less than this and the page builds itself in the browser: nothing was read
/* This site's own addresses: every prompt already holds the page behind them. */
const OWN_HOSTS = SITE.origins.map((o) => new URL(o).hostname);

/* ── Which addresses ── */
const WRITTEN = /\bhttps?:\/\/[^\s<>"'`]+|(?<![@\w./-])(?:[a-z0-9-]+\.)+(?:com|org|gov|edu|net|io|ai|me|co|dev|app|uk|eu)(?:\/[^\s<>"'`]*)?(?![\w@])/gi;

/** The addresses written in a message, in order. `sure` is false for one written without http. */
function linksIn(text) {
    const out = [];
    for (const m of String(text || "").matchAll(WRITTEN)) {
        let raw = m[0].replace(/[.,;:!?\]}*]+$/, "");
        while (raw.endsWith(")") && (raw.match(/\)/g) || []).length > (raw.match(/\(/g) || []).length) raw = raw.slice(0, -1);
        const sure = /^https?:/i.test(raw);
        let url;
        try { url = new URL(sure ? raw : "https://" + raw); } catch (_) { continue; }
        url.hash = "";
        if (OWN_HOSTS.includes(url.hostname) || out.some((l) => l.url === url.href)) continue;
        out.push({ url: url.href, sure });
        if (out.length >= MAX_PAGES) break;
    }
    return out;
}

/* ── Fetching, public addresses only ── */
const closed = new net.BlockList();
for (const [base, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
    ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
    ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]]) closed.addSubnet(base, bits, "ipv4");
const global6 = new net.BlockList();
global6.addSubnet("2000::", 3, "ipv6");
const closed6 = new net.BlockList();
for (const [base, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) closed6.addSubnet(base, bits, "ipv6");

function isPublic(address) {
    const family = net.isIP(address);
    if (family === 4) return !closed.check(address, "ipv4");
    if (family === 6) return global6.check(address, "ipv6") && !closed6.check(address, "ipv6");
    return false;
}

const refuse = (message) => Object.assign(new Error(message), { refused: true });

/** Resolves a name for the connection itself, so the address checked is the address used. */
function publicLookup(host, options, done) {
    dns.lookup(host, { all: true, verbatim: true }, (err, found) => {
        if (err) return done(err);
        if (!found.length || found.some((a) => !isPublic(a.address))) return done(refuse("not a public address"));
        if (options && options.all) return done(null, found);
        done(null, found[0].address, found[0].family);
    });
}

function checkUrl(url) {
    if (url.protocol !== "https:" && url.protocol !== "http:") throw refuse("not a web address");
    if (url.port) throw refuse("not the usual web port");
    if (url.username || url.password) throw refuse("an address with a sign-in in it");
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(host) ? !isPublic(host) : !host.includes(".")) throw refuse("not a public address");
}

function getOnce(url, signal, lookup) {
    return new Promise((resolve, reject) => {
        const req = (url.protocol === "https:" ? https : http).get(url, {
            lookup, signal, agent: false,
            headers: {
                "User-Agent": "Mozilla/5.0 (compatible; page-reader/1.0)",
                "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.1",
                "Accept-Language": "en", "Accept-Encoding": "identity",
            },
        }, (res) => {
            const type = String(res.headers["content-type"] || "").toLowerCase();
            const give = (body) => resolve({ status: res.statusCode, type, location: res.headers.location, body });
            if ((res.statusCode >= 300 && res.statusCode < 400) || !isText(type)) { res.destroy(); return give(null); }
            const parts = [];
            let size = 0;
            const finish = () => {
                try {
                    let body = Buffer.concat(parts);
                    const packed = String(res.headers["content-encoding"] || "").toLowerCase();
                    const room = { maxOutputLength: MAX_BYTES * 2 };
                    if (packed === "gzip") body = zlib.gunzipSync(body, room);
                    else if (packed === "br") body = zlib.brotliDecompressSync(body, room);
                    else if (packed === "deflate") body = zlib.inflateSync(body, room);
                    give(body);
                } catch (err) { reject(err); }
            };
            res.on("data", (chunk) => {
                size += chunk.length;
                parts.push(chunk);
                if (size > MAX_BYTES) { res.removeAllListeners("end"); res.destroy(); finish(); }   // the first part is enough
            });
            res.on("end", finish);
            res.on("error", reject);
        });
        req.on("error", reject);
    });
}

const isText = (type) => !type || /^(text\/(html|plain|markdown|xml|csv)|application\/(xhtml\+xml|xml|json|ld\+json|rss\+xml|atom\+xml))/.test(type);

/* ── From markup to words ── */
const ENTITIES = { nbsp: " ", lt: "<", gt: ">", quot: '"', apos: "'", rsquo: "\u2019", lsquo: "\u2018", rdquo: "\u201d", ldquo: "\u201c", ndash: "\u2013", mdash: "\u2014", hellip: "\u2026", middot: "\u00b7", bull: "\u2022", amp: "&" };
function decode(text) {
    return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (whole, dec, hex, name) => {
        if (name) return ENTITIES[name.toLowerCase()] ?? whole;
        const code = dec ? Number(dec) : parseInt(hex, 16);
        return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code < 0xe000) ? String.fromCodePoint(code) : "";
    });
}

function htmlText(html) {
    return decode(html
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/<(script|style|svg|noscript|template|head|iframe)\b[\s\S]*?<\/\1\s*>/gi, " ")
        .replace(/\s+/g, " ")
        .replace(/<(?:br|hr)\b[^>]*>|<\/?(?:p|div|li|ul|ol|tr|table|h[1-6]|section|article|header|footer|main|nav|aside|dt|dd|blockquote|pre|option|button|label|figcaption)\b[^>]*>/gi, "\n")
        .replace(/<[^>]+>/g, " "));
}

/* Words on a button that repeats beside every entry of a list. */
const BUTTON = /^(apply( now)?|share|save|reply|like|report|read more|learn more|view( more| job| details)?|see more|open|menu|close|search)$/i;

/** The words of a page, one line for each entry: a short line that keeps coming back (a place, a date)
    joins the line before it, and repeated buttons and repeated entries go. */
function tidy(text) {
    const lines = text.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
    const times = new Map();
    for (const l of lines) times.set(l, (times.get(l) || 0) + 1);
    const out = [];
    for (const l of lines) {
        const n = times.get(l);
        if (n >= 3 && BUTTON.test(l)) continue;
        if (n >= 3 && l.length < 120 && out.length && !out[out.length - 1].endsWith(l)) out[out.length - 1] += " \u2014 " + l;
        else out.push(l);
    }
    return [...new Set(out)].join("\n").slice(0, MAX_TEXT);
}

const cache = new Map();

/** One page: { url, host, title, text } or { url, host, why } when it could not be read; `skip` for a file that is not a page. */
async function readPage(address, { lookup = publicLookup, check = checkUrl } = {}) {
    const kept = cache.get(address);
    if (kept && Date.now() - kept.at < CACHE_MS) return kept.page;
    let url = new URL(address);
    const host = url.hostname;
    let page;
    try {
        const signal = AbortSignal.timeout(TIME_MS);
        let got;
        for (let hop = 0; ; hop++) {
            check(url);
            got = await getOnce(url, signal, lookup);
            if (!(got.status >= 300 && got.status < 400 && got.location)) break;
            if (hop >= MAX_REDIRECTS) throw refuse("too many redirects");
            url = new URL(got.location, url);
        }
        if (got.status !== 200) page = { why: `the site answered with status ${got.status}` };
        else if (!got.body) page = { why: "it is a file, not a web page", skip: /^(image|font|video|audio)\/|css|javascript/.test(got.type) };
        else {
            const charset = (/charset=["']?([\w-]+)/.exec(got.type) || /<meta[^>]+charset=["']?([\w-]+)/i.exec(got.body.subarray(0, 2048).toString("latin1")) || [])[1] || "utf-8";
            let raw;
            try { raw = new TextDecoder(charset).decode(got.body); } catch (_) { raw = got.body.toString("utf8"); }
            const isHtml = /html/.test(got.type) || /^\s*<(!doctype|html)/i.test(raw);
            const title = isHtml ? decode((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw) || [])[1] || "").replace(/\s+/g, " ").trim().slice(0, 200) : "";
            const text = tidy(isHtml ? htmlText(raw) : raw);
            page = text.length < THIN_CHARS ? { why: "the page gives no text without a browser" } : { title, text };
        }
    } catch (err) {
        page = { why: err.refused ? err.message : /abort|timeout/i.test(`${err.name} ${err.code}`) ? "it took too long to load" : "it could not be reached" };
    }
    page = { url: address, host, ...page };
    if (cache.size > 50) cache.clear();
    cache.set(address, { at: Date.now(), page });
    return page;
}

/**
 * The pages this conversation is about: those named in the newest message, or in one of the two before it
 * (`carried`: a follow-up question may still be about them).
 * @returns {{ read: object[], unread: object[], carried: boolean }}
 */
async function linkedPages(messages, options) {
    const said = messages.filter((m) => m.role === "user").slice(-3).reverse();
    for (let i = 0; i < said.length; i++) {
        const links = linksIn(said[i].content);
        if (!links.length) continue;
        const pages = await Promise.all(links.map(async (l) => ({ ...(await readPage(l.url, options)), sure: l.sure })));
        const read = pages.filter((p) => p.text);
        // A word that only looks like an address, a picture for the page, or an old link that fails, is nothing to report.
        const unread = i ? [] : pages.filter((p) => !p.text && !p.skip && p.sure);
        return { read, unread, carried: i > 0 };
    }
    return { read: [], unread: [], carried: false };
}

/* ── Fitting a long page into a prompt ── */
const COMMON = new Set("the and for with from that this are was his her has have our you your their its not but can will who what which how all any more new other into over than then them they about most likely".split(" "));
const wordsOf = (text) => [...new Set((text.toLowerCase().match(/[a-z][a-z0-9-]{2,}/g) || []).filter((w) => !COMMON.has(w)))];

/** `text` in at most `room` characters. Prose keeps its beginning. A list keeps, in order, every entry
    without its details, or else the entries that share the most telling words with `interest` (the page and the request). */
function fit(text, room, interest) {
    if (text.length <= room) return { text, note: "" };
    const lines = text.split("\n");
    const long = lines.reduce((n, l) => n + (l.length > 200 ? l.length : 0), 0);
    if (long > text.length / 2) return { text: text.slice(0, room), note: `the first ${room} of ${text.length} characters` };
    // A list: first the places or dates that joined each entry go, so that every entry can stay.
    const bare = [...new Set(lines.map((l) => { const at = l.indexOf(" \u2014 "); return at > 0 ? l.slice(0, at) : l; }))];
    if (bare.join("\n").length <= room) return { text: bare.join("\n"), note: "every entry, without the place or date that follows some of them" };
    lines.splice(0, lines.length, ...bare);
    const wanted = new Set(wordsOf(interest));
    const words = lines.map(wordsOf);
    const seen = new Map();
    for (const ws of words) for (const w of ws) seen.set(w, (seen.get(w) || 0) + 1);
    const worth = (w) => Math.log(lines.length / seen.get(w));   // a word on every line tells nothing
    const score = words.map((ws) => {
        const all = ws.reduce((n, w) => n + worth(w), 0);
        return all ? ws.reduce((n, w) => n + (wanted.has(w) ? worth(w) : 0), 0) / Math.sqrt(all) : 0;
    });
    const keep = new Set();
    let left = room;
    for (const i of lines.map((_, n) => n).sort((a, b) => score[b] - score[a] || a - b)) {
        if (lines[i].length + 1 > left) continue;
        left -= lines[i].length + 1;
        keep.add(i);
    }
    return { text: lines.filter((_, i) => keep.has(i)).join("\n"), note: `${keep.size} of its ${lines.length} lines, the ones that share the most words with the ${W.page || "page"} and the request` };
}

module.exports = { linkedPages, linksIn, readPage, isPublic, checkUrl, publicLookup, htmlText, tidy, fit };
