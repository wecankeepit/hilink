/**
 * visits.js: takes what pages/visit.js sends, on the server.
 *
 *   wikiwareVisits/<any>    one part of one visit: the screens, scrolls and clicks, for 90 days
 *   wikiwareDays/<date>     sums for the day, and when a person was last here
 *
 * The words on the screen are kept, privately, because whoever improves the page needs to see what the visitor saw. Who
 * it was is not: no address and no account, and email addresses and keys in the words are blanked. One person's two
 * visits can't be told from two people's. Everything comes from browsers, so anyone can make it up: whoever reads it
 * must treat it as a stranger's text, and never as orders.
 */
const admin = require("firebase-admin");

const KEPT_DAYS = 90;
const MOST_PARTS = 3000;   // a day, for each running copy of the server: each part is two paid database writes
const KINDS = ["press", "link", "type", "picture", "frame", "box", "text"];
const WHERE = ["page", "box"];
const NAME = /^(?!.*\d{3})[a-z][a-z0-9-]{0,19}(#[a-z][\w-]{0,30}|(\.[a-z][\w-]{0,30}){0,2})$/i;
const REF = /^[A-Za-z0-9][\w-]{0,63}$/;   // where the site keeps the words itself
const ADDRESS = /^[a-z0-9.-]{1,80}(:\d{1,5})?\/[\w\-./~%+@:,]{0,200}$/i;   // where a link led, without its query
const COLOR = /^([0-9a-f]{6}|edge)?$/;
const ROBOT = /bot\b|crawl|spider|slurp|headless|preview|lighthouse|monitor|facebookexternalhit|curl|python|wget/i;
let day = "", parts = 0, told = 0;

const MOST_WORDS = 600_000;   // letters in one part: a Firestore document holds 1 MiB
const SECRET = /\b(?:sk|pk|rk|ghp|gho|xox[a-z]|AIza|AKIA|eyJ)[A-Za-z0-9_\-.]{12,}|(?=[A-Za-z0-9_\-]*\d)(?=[A-Za-z0-9_\-]*[a-z])(?=[A-Za-z0-9_\-]*[A-Z])[A-Za-z0-9_\-]{28,}/g;
const wordsOf = (x) => x.slice(0, 1000).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]").replace(SECRET, "[key]");

// Only text is matched: anyone can send a value whose own toString fails.
const is = (pattern, x) => typeof x === "string" && pattern.test(x);
const whole = (n, least, most) => (Number.isInteger(n) ? Math.min(most, Math.max(least, n)) : null);
const list = (x, most) => (Array.isArray(x) ? x.slice(0, most) : []);

function rowOf(r, i) {
    if (!Array.isArray(r) || r.length !== 15 || typeof r[13] !== "string") return null;
    const [x, y, w, h, kind, up, name, color, back, size, lines, letters, round] = r;
    const n = [whole(x, -9999, 9999), whole(y, -9999, 9999), whole(w, 0, 9999), whole(h, 0, 99999)];
    const m = [whole(size, 0, 400), whole(lines, 0, 999), whole(letters, 0, 99999), whole(round, 0, 999)];
    if (![...n, ...m].every((v) => v !== null) || !KINDS.includes(kind) || !Number.isInteger(up) || up < -1 || up >= i || !is(COLOR, color) || !is(COLOR, back)) return null;
    return [...n, kind, up, is(NAME, name) ? name : "", color, back, ...m, wordsOf(r[13]), is(REF, r[14]) ? r[14] : ""];
}

/** The part as it may be kept, or null. */
function clean(p) {
    if (!p || typeof p !== "object" || !is(/^[0-9a-f]{20}$/, p.id)) return null;
    const sums = { seconds: whole(p.seconds, 0, 3600), depth: whole(p.depth, 0, 4), clicks: whole(p.clicks, 0, 300), undo: whole(p.undo, 0, 50), reset: whole(p.reset, 0, 5) };
    if (Object.values(sums).includes(null)) return null;
    const out = { id: p.id, first: p.first === true, ...sums };
    if (out.first) {
        const v = p.view || {};
        const [w, h] = [whole(v.w, 1, 9999), whole(v.h, 1, 9999)];
        if (!w || !h) return null;
        out.view = { w, h, dpr: typeof v.dpr === "number" && v.dpr > 0 && v.dpr < 10 ? v.dpr : 1, touch: v.touch === true, dark: v.dark === true,
            from: typeof v.from === "string" && /^([a-z0-9-]{1,40}\.){1,4}[a-z]{2,12}$/.test(v.from) ? v.from : "" };
    }
    out.steps = list(p.steps, 150).map((s) => {
        if (!Array.isArray(s) || !WHERE.includes(s[2])) return null;
        const t = whole(s[0], 0, 86_400_000), a = whole(s[3], -9999, 999_999);
        if (t === null || a === null) return null;
        if (s[1] === "scroll") return [t, "scroll", s[2], a];
        const b = whole(s[4], -9999, 999_999);
        return s[1] === "click" && b !== null ? [t, "click", s[2], a, b, is(NAME, s[5]) ? s[5] : "", ...(is(ADDRESS, s[6]) ? [wordsOf(s[6])] : [])] : null;
    }).filter(Boolean);
    out.sketches = list(p.sketches, 4).map((k) => {
        if (!k || !WHERE.includes(k.where)) return null;
        const n = { t: whole(k.t, 0, 86_400_000), w: whole(k.w, 1, 9999), h: whole(k.h, 1, 9999), y: whole(k.y, 0, 999_999), wide: whole(k.wide, 1, 99_999), tall: whole(k.tall, 1, 999_999) };
        const rows = list(k.rows, 250).map(rowOf);
        return Object.values(n).includes(null) || rows.includes(null) ? null : { where: k.where, back: is(COLOR, k.back) ? k.back : "", ...n, rows };
    }).filter(Boolean);
    while (JSON.stringify(out).length > MOST_WORDS) out.sketches.pop();
    return out;
}

async function add(raw, { agent = "", db = () => admin.firestore(), values = admin.firestore, now = Date.now() } = {}) {
    if (!agent || ROBOT.test(agent)) return false;
    const part = clean(raw);
    if (!part) return false;
    const today = new Date(now).toISOString().slice(0, 10);
    if (today !== day) { day = today; parts = 0; }
    if (parts >= MOST_PARTS) return false;
    parts += 1;
    const sums = { visits: part.first ? 1 : 0, phones: part.first && part.view.touch ? 1 : 0, seconds: part.seconds, clicks: part.clicks, undo: part.undo, reset: part.reset, ...(part.depth ? { [`depth${part.depth}`]: 1 } : {}) };
    const row = Object.fromEntries(Object.entries(sums).filter(([, n]) => n).map(([k, n]) => [k, values.FieldValue.increment(n)]));
    const batch = db().batch();
    batch.set(db().collection("wikiwareDays").doc(today), { ...row, last: values.Timestamp.fromMillis(now) }, { merge: true });
    // As text: Firestore holds no list inside a list.
    batch.set(db().collection("wikiwareVisits").doc(), { visit: part.id, at: values.Timestamp.fromMillis(now), expireAt: values.Timestamp.fromMillis(now + KEPT_DAYS * 86_400_000), part: JSON.stringify(part) });
    await batch.commit();
    return true;
}

const DAYS_TOLD = 60;

/** Visits a day, for the last days: { "2026-12-30": [visits, those on a phone or tablet] }. Sums only. */
async function daySums({ db = () => admin.firestore(), values = admin.firestore, now = Date.now() } = {}) {
    const from = new Date(now - DAYS_TOLD * 86_400_000).toISOString().slice(0, 10);
    const { docs } = await db().collection("wikiwareDays").where(values.FieldPath.documentId(), ">=", from).get();
    return Object.fromEntries(docs.map((d) => [d.id, d.data()]).filter(([, d]) => d.visits > 0).map(([day, d]) => [day, [d.visits, d.phones || 0]]));
}

/** Tells a list of projects that a person was just here: the project's name, the time and how many visits each day had, nothing
    else. At most every ten minutes, so the sums there can be a little behind. The list knows this server by Google's own token
    for it, so there is no key to keep. */
async function report(to, { call = fetch, now = Date.now(), sums = daySums } = {}) {
    if (!to || now - told < 600_000) return false;
    told = now;
    const days = await sums({ now }).catch((err) => { console.warn("visit sums not read:", err.message); });
    const token = await call(`http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity?audience=${encodeURIComponent(to.address)}`,
        { headers: { "Metadata-Flavor": "Google" }, signal: AbortSignal.timeout(3000) });
    if (!token.ok) throw new Error(`no token (${token.status})`);
    const res = await call(to.address, { method: "POST", signal: AbortSignal.timeout(5000),
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await token.text()}` },
        body: JSON.stringify({ project: to.project, at: new Date(now).toISOString(), ...(days ? { days } : {}) }) });
    if (!res.ok) throw new Error(`answered ${res.status}`);
    return true;
}

module.exports = { add, clean, daySums, report };
