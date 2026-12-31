/**
 * free.js: free models, at no cost to anyone, through the gateway the settings name (`gateway`).
 *
 * Two ways lead there, and both ask the same models, chosen here:
 *  - the visitor's own browser signs in to the gateway without a name and asks (pages/chat.html). Then this server only
 *    says which models to ask for.
 *  - this server asks for all its visitors, as one account without a name: `member` and `asker`. For a page that doesn't name
 *    the gateway, or whose prompt is written on the server in several steps. The gateway then sees one visitor, so its
 *    entry for the site has to allow one visitor as much as the whole site, and the site limits each visitor itself (limits.js).
 *
 * The gateway's own contract wins over what is written here.
 */
const crypto = require("node:crypto");
const secret = require("./secret");
const { site: SITE, gateway: GATEWAY } = require("./settings");

const CATALOG_KEPT_MS = 60 * 60_000;
const MIN_CONTEXT = 100_000;
const MIN_TOKENS_A_MINUTE = 60_000;
const OFFERED = 4;
const ONE_ASK_MS = 75_000;
const LOOK_EVERY_MS = 2_000;

/* Catalog ids measured not to answer in time. The catalog marks every free model as reasoning, so it cannot tell these
   apart; only a run can. nemotron-3.5-super-vl: 2026-12-22, two sources, each still reasoning with no answer text after 90 s. */
const AVOID = ["nvidia/nemotron-3.5-super-vl:free"];
/* How to order the models for a request. No names stand here: the catalog knows how good each model is and how often it really answered in the
   last 7 days, and is made anew every night. A list of names from December 2026 still put one first after 40 of its 42 calls had failed. */
/** A short request, such as a change of looks: a model that is proven and fast. The best one may give only 20 answers a day to all sites together, and those are kept for CAREFUL. */
const QUICK = "quick";
/** The request takes judgment, such as comparing a long page with another: the catalog's own order. */
const CAREFUL = "careful";

/** Time zones of the EEA, the UK and Switzerland, where Google's free models may not serve visitors. Every Europe/ zone counts; the others are parts of the EEA. */
const EEA_ZONE = /^(Europe\/|Atlantic\/(Reykjavik|Canary|Madeira|Azores)|Arctic\/Longyearbyen|Asia\/(Nicosia|Famagusta)|Africa\/Ceuta|America\/(Cayenne|Martinique|Guadeloupe|Marigot)|Indian\/(Reunion|Mayotte))/;

/** The day's free runs are used up. */
class UsedUp extends Error {}

/** A Firestore REST value as a plain one. */
function fromFirestore(v) {
    if (!v || typeof v !== "object") return null;
    if ("mapValue" in v) {
        const out = {};
        for (const [k, x] of Object.entries(v.mapValue.fields || {})) out[k] = fromFirestore(x);
        return out;
    }
    if ("arrayValue" in v) return (v.arrayValue.values || []).map(fromFirestore);
    if ("integerValue" in v) return Number(v.integerValue);
    if ("doubleValue" in v) return Number(v.doubleValue);
    if ("booleanValue" in v) return v.booleanValue;
    if ("stringValue" in v) return v.stringValue;
    return null;
}

/* ── Which models ── */

/** Whether a catalog row can take a page's prompt on a free source. */
function fits(m) {
    if (!m || typeof m.id !== "string" || m.alive !== true || m.gen || m.out || m.router || m.coupling) return false;
    return (m.sources || []).some((src) => src && src.free === true &&
        (src.context || m.context || 0) >= MIN_CONTEXT &&
        (src.tpm == null || src.tpm >= MIN_TOKENS_A_MINUTE));
}

/** How often a model answered lately, with three good answers given in advance, as the catalog counts it. */
const answerRate = ({ live }) => ((live?.okAnswers || 0) + 3) / ((live?.okAnswers || 0) + (live?.errors || 0) + 3);
/** A model's worth to a visitor, as the catalog sorts by it: how good it is, times how often it answers. */
const worth = (m) => (typeof m.iq === "number" ? 0.5 + Math.min(m.iq, 100) / 100 : 0.4) * answerRate(m);

const SCARCE_A_DAY = 100;
/** Whether a model gives only a few answers a day, wherever it is free. */
const scarce = (m) => (m.sources || []).filter((s) => s.free).every((s) => s.rpd < SCARCE_A_DAY);
/** A model's worth when it has to be quick. A failed ask is time a visitor waits, so failures count twice, and a model with few answers so far has yet to prove itself.
    `medianAnswerS` is how many seconds its good answers took; until the catalog says so, 15. */
function quickWorth(m) {
    const { okAnswers = 0, errors = 0, medianAnswerS = 15 } = m.live || {};
    return worth(m) / answerRate(m) * (okAnswers / (okAnswers + errors + 3)) ** 2 * 30 / (30 + medianAnswerS);
}

/** Models in the order for a request, QUICK or CAREFUL. One that gave no answer in the last days comes after all that did. */
function inOrder(models, how) {
    const answered = (m) => Number(m.live?.okAnswers > 0);
    return [...models].sort((a, b) => answered(b) - answered(a) ||
        (how === QUICK ? Number(scarce(a)) - Number(scarce(b)) || quickWorth(b) - quickWorth(a) : 0) || worth(b) - worth(a));
}

/** Catalog ids to ask for, best first. `first`: QUICK, CAREFUL, or names that go before the catalog's own order.
    `needs`: what the attached files ask of a model, in the catalog's words ("image", "file" for a PDF). */
function choose(models, first, avoid = AVOID, needs = []) {
    const fit = (models || []).filter(fits).filter((m) => !avoid.includes(m.id) && needs.every((n) => Array.isArray(m.in) && m.in.includes(n)));
    const ids = (typeof first === "string" ? inOrder(fit, first) : fit).map((m) => m.id);
    const named = Array.isArray(first) ? first.filter((id) => ids.includes(id)) : [];
    return [...named, ...ids.filter((id) => !named.includes(id))].slice(0, OFFERED);
}

let kept = null;
/** The gateway's public list of models. Empty when there is no gateway, or it can't be read and never was. */
async function catalog() {
    if (!GATEWAY) return [];
    if (kept && Date.now() - kept.at < CATALOG_KEPT_MS) return kept.models;
    try {
        const res = await fetch(GATEWAY.catalog, { signal: AbortSignal.timeout(15_000) });
        if (!res.ok) throw new Error(`status ${res.status}`);
        kept = { at: Date.now(), models: fromFirestore((await res.json()).fields?.models) || [] };
    } catch (err) {
        console.warn("[free] could not read the gateway's catalog:", err.message);
        if (!kept) return [];
    }
    return kept.models;
}

/* ── Asking from this server ── */

/** What Google's sign-in says when an account is gone for good. Accounts without a name don't last forever. */
const GONE = /USER_NOT_FOUND|USER_DISABLED|TOKEN_EXPIRED|INVALID_REFRESH_TOKEN/;

/**
 * This server's account without a name at the gateway: made once, then renewed, and made again when it is gone. `store` keeps what renews it ({ load, save }),
 * where only the server can read. Returns a function that gives a token good for the next minutes.
 */
function member({ store, fetch: get = fetch }) {
    let token = "", until = 0, coming = null;
    const post = (url, body) => get(`${url}?key=${GATEWAY.web.apiKey}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
    });
    const renew = async (saved) => {
        const res = saved ? await post("https://securetoken.googleapis.com/v1/token", { grant_type: "refresh_token", refresh_token: saved })
            : await post("https://identitytoolkit.googleapis.com/v1/accounts:signUp", { returnSecureToken: true });
        const data = await res.json().catch(() => ({}));
        const got = data.id_token || data.idToken;
        if (saved && GONE.test(data.error?.message)) return renew(null);
        if (!res.ok || !got) throw new Error(`the gateway's sign-in answered ${res.status}: ${String(data.error?.message || "").slice(0, 100)}`);
        const refresh = data.refresh_token || data.refreshToken;
        if (refresh && refresh !== saved) await store.save(refresh);
        token = got;
        until = Date.now() + Number(data.expires_in || data.expiresIn || 3600) * 1000 - 5 * 60_000;
    };
    return async () => {
        if (Date.now() >= until) await (coming ||= Promise.resolve(store.load()).then(renew).finally(() => { coming = null; }));
        return token;
    };
}

/**
 * What shows the gateway that this site's own server asks: anybody can send the site's address. Made from the site's sealing words, so there is no further
 * secret to keep, and they can't be found from it. The gateway keeps a hash of it with the site's entry (tools/site-key.js prints that hash).
 */
function siteKey() {
    const words = secret();
    return words ? crypto.createHmac("sha256", words).update(`free gateway, ${SITE.address}`).digest("base64url") : "";
}

/** A ticket for one wish at the gateway's harness (browser/harness.js), so that it may use the gateway's own free models. "" when there is none to be had: then the harness finds a model by itself. */
async function workTicket({ address, origin = (GATEWAY && GATEWAY.origin) || SITE.address, fetch: get = fetch }) {
    try {
        const res = await get(address, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin, "X-Site-Key": siteKey() }, body: "{}", signal: AbortSignal.timeout(15_000) });
        const { ticket } = res.ok ? await res.json() : {};
        return typeof ticket === "string" && ticket.length <= 200 ? ticket : "";
    } catch (err) {
        console.warn("[free] no ticket for the harness:", err.message);
        return "";
    }
}

/**
 * Makes ask(prompt, read) → { text, by, cost, value }: `value` is what `read` makes of the text. A model that fails, or that `read`
 * can't follow, is not asked again by the same asker. Without `models`, the gateway's catalog is asked for them.
 * `zone` is the visitor's time zone, as their browser names it: some free sources don't serve Europe, and the gateway leaves them out when told.
 */
function asker({ signIn, models, zone, first = QUICK, origin = SITE.address, deadline = Date.now() + 200_000, log = () => {}, fetch: get = fetch, every = LOOK_EVERY_MS }) {
    const { projectId } = GATEWAY.web;
    const documents = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
    let left = null;

    async function call(name, data) {
        const res = await get(`https://us-central1-${projectId}.cloudfunctions.net/${name}`, {
            method: "POST",
            headers: { Authorization: `Bearer ${await signIn()}`, "Content-Type": "application/json", Origin: origin, "X-Site-Key": siteKey() },
            body: JSON.stringify({ data }),
            signal: AbortSignal.timeout(30_000),
        });
        const body = await res.json().catch(() => ({}));
        if (body.error?.status === "RESOURCE_EXHAUSTED") throw new UsedUp(String(body.error.message || "").slice(0, 200));
        if (!res.ok || !body.result) throw new Error(`${name} ${res.status} ${String(body.error?.message || "").slice(0, 200)}`);
        return body.result;
    }

    async function look(path) {
        const res = await get(`${documents}/${path}`, { headers: { Authorization: `Bearer ${await signIn()}` }, signal: AbortSignal.timeout(15_000) });
        if (!res.ok) throw new Error(`reading the run answered ${res.status}`);
        return res.json();
    }
    const fieldsOf = (doc) => fromFirestore({ mapValue: { fields: doc.fields } });

    async function run(model, prompt, time) {
        const until = Date.now() + time;
        const { cid, tid } = await call("runTurn", {
            prompt,
            ...(EEA_ZONE.test(zone) ? { region: "eea" } : {}),
            council: {
                peers: [{ id: "a", role: "council", color: "#4f46e5", root: "free", model }],
                secretary: { id: "secretary", role: "secretary", color: "#64748b" },
                grounding: "off", level: 1, stop: 1,
            },
        });
        const turn = `conversations/${cid}/turns/${tid}`;
        let state;
        do {
            if (Date.now() > until) {
                await call("cancelTurn", { cid, tid }).catch(() => {});
                throw new Error("took too long");
            }
            await new Promise((r) => setTimeout(r, every));
            state = fieldsOf(await look(turn).catch(() => ({})));
        } while (state.status !== "done" && state.status !== "error");
        const events = ((await look(`${turn}/events?pageSize=100`)).documents || []).map(fieldsOf);
        const answer = events
            .filter((e) => e.step === "respond" && !e.error && !e.errorKind && typeof e.response?.text === "string" && e.response.text.trim())
            .sort((a, b) => Number(b.seq || 0) - Number(a.seq || 0))[0];
        if (!answer) throw new Error(String(state.error || events.find((e) => e.error)?.error || "no text").slice(0, 200));
        // The gateway asks the next model by itself when this one refuses or is over its limit
        return { text: answer.response.text, by: answer.to?.entry || model };
    }

    return async function ask(prompt, read = (text) => text) {
        left ||= models && models.length ? models.filter((m) => typeof m === "string" && m) : choose(await catalog(), first);
        while (left.length) {
            const model = left[0];
            const time = Math.min(ONE_ASK_MS, deadline - Date.now());
            if (time < 10_000) break;
            const began = Date.now();
            try {
                const { text, by } = await run(model, prompt, time);
                const value = read(text);
                log({ model, ...(by === model ? {} : { by }), ms: Date.now() - began, ok: true });
                return { text, by, cost: null, value };
            } catch (error) {
                log({ model, ms: Date.now() - began, ok: false, error: error.message });
                if (error instanceof UsedUp) throw error;
                left.shift();
            }
        }
        throw new Error("no free model answered");
    };
}

module.exports = { choose, catalog, member, asker, siteKey, workTicket, fromFirestore, EEA_ZONE, AVOID, QUICK, CAREFUL, UsedUp };
