/**
 * accounts.js — an AI account of the visitor's own: OpenRouter (openrouter.js) or GitHub Copilot (copilot.js).
 *
 * A visitor may sign in to one of these and have their questions and page changes run on it, at their own
 * cost. The provider gives this server a key for that. Such a key must never be kept where page scripts can
 * read it, so:
 *
 *  - this server swaps the sign-in code for the key, seals it (AES-256-GCM) and hands it to the
 *    browser as an HttpOnly cookie that only comes back to /or/*. Nothing is stored here.
 *  - for each request the page asks /or/pass for a pass: the same key, sealed again, good for five
 *    minutes and only at this server. (The answer takes longer than Hosting lets a request last,
 *    so the page calls the function directly, where the cookie does not go.)
 *
 * The key is never logged, recorded, or returned to the page.
 */
const crypto = require("crypto");
const { site: SITE, marks: MARKS } = require("./settings");
const { AccountError } = require("./account-error");
const secretWords = require("./secret");

const PROVIDERS = { openrouter: require("./openrouter"), copilot: require("./copilot") };
const COOKIE = "__session"; // the only cookie Firebase Hosting passes on to a function
const COOKIE_TTL_MS = 30 * 24 * 60 * 60_000;
const PASS_TTL_MS = 5 * 60_000;
const BACK = SITE.back || "/chat.html"; // the page a sign-in comes back to, unless the browser names another

/* ── Sealing ── */
function sealKey() {
    const secret = secretWords();
    if (!secret) throw new Error("no secret to seal with");
    return Buffer.from(crypto.hkdfSync("sha256", secret, MARKS.seal, "openrouter-key-seal-v1", 32));
}

/** `held` is { provider, key, … }. `use` ("cookie" or "pass") is bound in, so neither passes for the other. */
function seal(held, use) {
    const { provider, key, ...more } = held;
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv("aes-256-gcm", sealKey(), iv);
    c.setAAD(Buffer.from(use));
    const body = Buffer.concat([c.update(JSON.stringify({ k: key, t: Date.now(), p: provider, ...(use === "cookie" ? more : {}) }), "utf8"), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64url");
}

function unseal(sealed, use) {
    if (typeof sealed !== "string" || sealed.length < 40 || sealed.length > 3000) return null;
    try {
        const raw = Buffer.from(sealed, "base64url");
        const d = crypto.createDecipheriv("aes-256-gcm", sealKey(), raw.subarray(0, 12), { authTagLength: 16 });
        d.setAAD(Buffer.from(use));
        d.setAuthTag(raw.subarray(12, 28));
        // A cookie from before there was a second provider names none: it is OpenRouter's.
        const { k, t, p = "openrouter", ...more } = JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8"));
        if (typeof k !== "string" || typeof t !== "number" || !Object.hasOwn(PROVIDERS, p)) return null;
        return Date.now() - t > (use === "pass" ? PASS_TTL_MS : COOKIE_TTL_MS) ? null : { provider: p, key: k, ...more };
    } catch (_) {
        return null;
    }
}

const openPass = (pass) => unseal(pass, "pass");

function cookieOf(header) {
    for (const part of String(header || "").split(";")) {
        const at = part.indexOf("=");
        if (at > 0 && part.slice(0, at).trim() === COOKIE) return part.slice(at + 1).trim();
    }
    return null;
}

const cookieLine = (value, maxAgeS) => `${COOKIE}=${value}; Path=/or; Max-Age=${maxAgeS}; HttpOnly; Secure; SameSite=Strict`;
const keep = (held) => cookieLine(seal(held, "cookie"), COOKIE_TTL_MS / 1000);
const DROP = cookieLine("", 0);

/**
 * Answers POST /or/<what>. Returns { status, body, cookie? }.
 * `origin` must be the site's own: with SameSite=Strict that keeps other sites from using the cookie.
 */
async function account(what, { origin, cookie, body, local = false }) {
    if (!SITE.origins.includes(origin) && !(local && /^http:\/\/localhost(:\d+)?$/.test(origin || ""))) {
        return { status: 403, body: { error: "Not from this site." } };
    }
    if (what === "session") {
        const { code, verifier, provider = "openrouter", back = BACK } = body || {};
        const from = typeof provider === "string" && Object.hasOwn(PROVIDERS, provider) ? PROVIDERS[provider] : null;
        if (!from || !from.offered() || typeof code !== "string" || !code || code.length > 500 || typeof verifier !== "string" || !/^[\w.~-]{43,128}$/.test(verifier)
            || typeof back !== "string" || !/^\/(?!\/)[\w./~-]{0,200}$/.test(back)) {
            return { status: 400, body: { error: "The sign-in did not come back complete. Try again." } };
        }
        const got = await from.exchange({ code, verifier, redirect: origin + back });
        if (!got) return { status: 400, body: { error: `${from.name} did not accept that sign-in. Try again.` } };
        const status = await from.status(got.key).catch(() => null);
        return { status: 200, body: { signedIn: true, provider, ...(status || {}) }, cookie: keep({ provider, ...got }) };
    }

    const sealed = cookieOf(cookie);
    let held = sealed ? unseal(sealed, "cookie") : null;
    if (what === "signout") {
        if (held && PROVIDERS[held.provider].revoke) await PROVIDERS[held.provider].revoke(held.key).catch(() => {});
        return { status: 200, body: { signedIn: false }, cookie: DROP };
    }
    if (what !== "status" && what !== "pass") return { status: 404, body: { error: "No such thing here." } };

    // A key that runs out within hours is traded for a new one shortly before.
    let renewed = null;
    if (held && PROVIDERS[held.provider].renew) {
        const next = await PROVIDERS[held.provider].renew(held);
        if (next !== held) { held = next; renewed = held ? keep(held) : DROP; }
    }
    if (what === "pass") {
        return held ? { status: 200, body: { pass: seal(held, "pass") }, ...(renewed ? { cookie: renewed } : {}) }
            : { status: 401, body: { error: "Your sign-in has run out. Sign in again.", account: "signin" }, ...(renewed ? { cookie: renewed } : {}) };
    }
    const gone = { signedIn: false };
    if (!held) return { status: 200, body: gone, ...(sealed ? { cookie: DROP } : {}) };
    const { provider } = held;
    const cookieToo = renewed ? { cookie: renewed } : {};
    let status;
    try { status = await PROVIDERS[provider].status(held.key); } catch (_) { return { status: 200, body: { signedIn: true, provider }, ...cookieToo }; }
    // Revoked or expired at the provider.
    return status ? { status: 200, body: { signedIn: true, provider, ...status }, ...cookieToo } : { status: 200, body: gone, cookie: DROP };
}

/** ask(prompt) → { text, by, cost } on the account a pass is for. `ask.provider` and `ask.on` say which. */
function asker({ provider, key }, options) {
    const from = PROVIDERS[provider];
    return Object.assign(from.asker(key, options), { provider, on: from.on });
}

module.exports = { account, asker, openPass, AccountError, _test: { seal, unseal, cookieOf } };
