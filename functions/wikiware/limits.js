/**
 * limits.js — who may ask, how often, and how much at once.
 *
 * Five layers, cheapest first: a burst limit in memory, a daily limit for each address, a daily cap for the
 * whole site, a small proof of work, and checks on the messages themselves.
 */
const admin = require("firebase-admin");
const crypto = require("crypto");
const net = require("net");
const { marks: MARKS, limits: OWN = {} } = require("./settings");
const secretWords = require("./secret");

/* ── Rate-limit tunables: a site's settings may name its own (limits: { address, all }) ── */
const BURST_WINDOW_MS = 60_000;
const BURST_MAX = 5;
const IP_DAILY_MAX = OWN.address || 100;
const GLOBAL_DAILY_MAX = OWN.all || 500;
const RATE_LIMIT_COL = '_rateLimits';
const DAILY_USAGE_DOC = 'config/dailyUsage';

/* ── Input-size tunables ─────────────────────────────────── */
const MAX_MESSAGES = 20;
const MAX_MESSAGE_CHARS = 4000;

/* ── Proof-of-work tunables ──────────────────────────────── */
const POW_DIFFICULTY = 4;
const POW_MAX_AGE_MS = 120_000;

// Without a secret in the environment (a local run), one that lasts as long as this process.
const LONE = crypto.randomBytes(32).toString('hex');

/* ─────────────────────────────────────────────────────────── *
 *  Layer 1 — In-memory burst limiter (fast, per-instance)    *
 * ─────────────────────────────────────────────────────────── */
const ipHits = new Map();

/* Google's own networks, in which Firebase Hosting's proxies stand. Rented machines at Google Cloud have other addresses. */
const GOOGLE = new net.BlockList();
for (const [range, bits] of [["64.233.160.0", 19], ["66.102.0.0", 20], ["66.249.64.0", 19], ["72.14.192.0", 18], ["74.125.0.0", 16], ["108.177.0.0", 17], ["142.250.0.0", 15],
    ["172.217.0.0", 16], ["172.253.0.0", 16], ["173.194.0.0", 16], ["192.178.0.0", 15], ["209.85.128.0", 17], ["216.58.192.0", 19], ["216.239.32.0", 19]]) GOOGLE.addSubnet(range, bits, "ipv4");
for (const range of ["2001:4860::", "2607:f8b0::", "2a00:1450::", "2404:6800::", "2800:3f0::", "2c0f:fb50::"]) GOOGLE.addSubnet(range, 32, "ipv6");
const isGoogle = (ip) => net.isIP(ip) > 0 && GOOGLE.check(ip, net.isIPv6(ip) ? "ipv6" : "ipv4");

/** An IPv6 address as the first half of it: one home has all addresses that share it, and could use a new one for each request. */
function household(ip) {
    if (!net.isIPv6(ip) || /\./.test(ip)) return ip;
    const [head, tail] = ip.toLowerCase().split("::").map((half) => (half ? half.split(":") : []));
    const parts = tail ? [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail] : head;
    return `${parts.slice(0, 4).map((part) => parseInt(part, 16).toString(16)).join(":")}::`;
}

/**
 * The address a request came from. Google's front end adds the caller's address at the end of x-forwarded-for; whatever stands before it, the caller may have
 * written. Through Firebase Hosting the caller is one of its proxies, and the visitor stands just before it: Hosting throws away what a visitor wrote there.
 * Measured on a live site on 27 December 2026, both ways, with and without made-up headers.
 */
function addressOf(req) {
    const chain = String(req.headers["x-forwarded-for"] || "").split(",").map((x) => x.trim()).filter(Boolean);
    const last = chain.at(-1), before = chain.at(-2);
    const ip = before && net.isIP(before) && req.headers["x-forwarded-host"] && isGoogle(last) ? before : last;
    return household(ip || req.ip || req.socket?.remoteAddress || "unknown");
}

function burstRateLimit(ip, most = BURST_MAX) {
    const now = Date.now();
    // Periodic cleanup
    if (ipHits.size > 500) {
        for (const [k, v] of ipHits) {
            if (now - v.windowStart > BURST_WINDOW_MS * 2) ipHits.delete(k);
        }
    }
    const entry = ipHits.get(ip);
    if (!entry || now - entry.windowStart > BURST_WINDOW_MS) {
        ipHits.set(ip, { count: 1, windowStart: now });
        return true;
    }
    if (entry.count >= most) return false;
    entry.count += 1;
    return true;
}

/* ─────────────────────────────────────────────────────────── *
 *  Layer 2 — Firestore daily per-IP limit (persistent)       *
 * ─────────────────────────────────────────────────────────── */
/** A visitor's address as this server keeps it, for a day's count and in its log. There are few enough internet addresses
    to try them all, so it is mixed with this server's own secret, and with the date: tomorrow the same visitor has another. */
function hashIp(ip, now = new Date()) {
    const secret = secretWords() || LONE;
    return crypto
        .createHmac('sha256', secret)
        .update(`${MARKS.ip}:${now.toISOString().slice(0, 10)}:${ip}`)
        .digest('hex')
        .slice(0, 16);
}

/** `who` is an address, or whatever else a site knows one visitor by. */
async function checkDailyIpLimit(who, most = IP_DAILY_MAX) {
    const db = admin.firestore();
    const ref = db.collection(RATE_LIMIT_COL).doc(hashIp(who));
    const today = new Date().toISOString().slice(0, 10);
    const ttl = admin.firestore.Timestamp.fromDate(
        new Date(Date.now() + 48 * 3600_000),
    );
    return db.runTransaction(async (t) => {
        const doc = await t.get(ref);
        const data = doc.data() || {};
        if (data.date !== today) {
            t.set(ref, { count: 1, date: today, expireAt: ttl });
            return true;
        }
        if (data.count >= most) return false;
        t.update(ref, {
            count: admin.firestore.FieldValue.increment(1),
            expireAt: ttl,
        });
        return true;
    });
}

/* ─────────────────────────────────────────────────────────── *
 *  Layer 3 — Firestore global daily cap (budget guard)       *
 * ─────────────────────────────────────────────────────────── */
async function checkGlobalDailyCap() {
    const db = admin.firestore();
    const ref = db.doc(DAILY_USAGE_DOC);
    const today = new Date().toISOString().slice(0, 10);
    return db.runTransaction(async (t) => {
        const doc = await t.get(ref);
        const data = doc.data() || {};
        if (data.date !== today) {
            t.set(ref, { count: 1, date: today });
            return true;
        }
        if (data.count >= GLOBAL_DAILY_MAX) return false;
        t.update(ref, {
            count: admin.firestore.FieldValue.increment(1),
        });
        return true;
    });
}

/* ─────────────────────────────────────────────────────────── *
 *  Layer 4 — Proof-of-work verification (bot deterrent)      *
 * ─────────────────────────────────────────────────────────── */
/** `mark` ties the work to this site, or to one place on it. */
function verifyProofOfWork(pow, mark = MARKS.work) {
    if (!pow || typeof pow.t !== 'number' || typeof pow.n !== 'number') {
        return { valid: false, reason: 'Missing proof-of-work.' };
    }
    if (Math.abs(Date.now() - pow.t) > POW_MAX_AGE_MS) {
        return { valid: false, reason: 'Proof-of-work expired.' };
    }
    const hex = crypto
        .createHash('sha256')
        .update(`${pow.t}:${mark}:${pow.n}`)
        .digest('hex');
    if (!hex.startsWith('0'.repeat(POW_DIFFICULTY))) {
        return { valid: false, reason: 'Invalid proof-of-work.' };
    }
    return { valid: true };
}

/* ─────────────────────────────────────────────────────────── *
 *  Layer 5 — Input validation (cost containment)             *
 * ─────────────────────────────────────────────────────────── */
function validateMessages(messages) {
    if (!Array.isArray(messages) || messages.length === 0) {
        return 'messages array is required.';
    }
    if (messages.length > MAX_MESSAGES) {
        return `Too many messages (max ${MAX_MESSAGES}). Clear your chat and try again.`;
    }
    for (let i = 0; i < messages.length; i++) {
        const m = messages[i];
        if (!m || typeof m.content !== 'string' || typeof m.role !== 'string') {
            return `Invalid message at index ${i}.`;
        }
        if (m.content.length > MAX_MESSAGE_CHARS) {
            return `Message ${i + 1} is too long (max ${MAX_MESSAGE_CHARS} characters).`;
        }
    }
    return null;
}

module.exports = { addressOf, burstRateLimit, checkDailyIpLimit, checkGlobalDailyCap, verifyProofOfWork, validateMessages, hashIp };
