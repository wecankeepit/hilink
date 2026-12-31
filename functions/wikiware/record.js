/**
 * record.js: what was asked and answered, kept for the daily improvement of the page. It says what was wanted, never who
 * wanted it: no address and no account. Firestore deletes it at `expireAt`.
 *
 * The daily reader takes: at, prompt, reply, patch, type, failed, opened. A site may keep more beside them.
 */
const admin = require("firebase-admin");

const COLLECTION = "wikiwareEvents";
const KEPT_DAYS = 90;

/** What a turn of turn.js became, in the reader's words. */
function kindOf(answer) {
    if (!answer) return "nothing";
    const { say, later, changes, opened, by, cost, ...look } = answer;
    const looks = Object.values(look).some(Boolean);
    return !changes ? "question" : !looks ? "wish" : later ? "look and wish" : "look";
}

/** `answer` is what turn.js gave, or null when nothing answered; `more` is what else the site keeps. */
function rowOf(prompt, answer, more = {}) {
    const { say, later, changes, opened, by, cost, ...look } = answer || {};
    const patch = Object.fromEntries(Object.entries(look).filter(([, v]) => v));
    return {
        prompt, type: kindOf(answer), reply: say || null, patch: Object.keys(patch).length ? JSON.stringify(patch) : null,
        opened: opened || [], by: by || null, failed: answer ? null : "no model answered", ...more,
    };
}

/** Best effort: a turn never fails on its record. */
async function keep(row, db = admin.firestore()) {
    const now = Date.now();
    try {
        await db.collection(COLLECTION).add({ ...row, at: admin.firestore.Timestamp.fromMillis(now), expireAt: admin.firestore.Timestamp.fromMillis(now + KEPT_DAYS * 86_400_000) });
    } catch (err) {
        console.warn("[wikiware] could not record the turn:", err.message);
    }
}

module.exports = { keep, rowOf, kindOf };
