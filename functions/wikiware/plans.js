/**
 * plans.js: a turn on the visitor's own subscriptions, which their browser asks through the gateway's window (browser/account.js).
 *
 * This server never holds their sign-in. It writes the prompt; the browser brings the answer back with all the answers before it, and the
 * turn is gone through again up to the next question. What was opened or looked up on the way goes along too, so that it is fetched
 * once and stays the same. All of it is the visitor's own to make up: it only ever answers themselves.
 *
 *   const ask = viaBrowser(body.plans);              null when the browser sent none
 *   const look = ask.once("look", web.look);         the same work, done once in a turn
 *   await ask.carry(() => work(ask));                what the work gives, or { ask, kept } for the browser
 */
class Next extends Error { constructor(prompt) { super("the browser asks this one"); this.prompt = prompt; } }
const ANSWERS = 8, ANSWER_CHARS = 200_000;

function viaBrowser(plans) {
    if (!plans || typeof plans !== "object" || !Array.isArray(plans.answers)) return null;
    const answers = plans.answers.slice(0, ANSWERS).map((a) => (typeof a === "string" ? a.slice(0, ANSWER_CHARS) : ""));
    const by = typeof plans.by === "string" && plans.by ? plans.by.slice(0, 80) : "own subscriptions";
    const kept = plans.kept && typeof plans.kept === "object" ? plans.kept : {};
    let at = 0;
    return Object.assign(async (prompt) => {
        if (at < answers.length) return { text: answers[at++], by, cost: null };
        if (at >= ANSWERS) throw Object.assign(new Error("No answer came that could be used. Try again, or say it another way."), { account: "other" });
        throw new Next(prompt);
    }, {
        kept,
        once: (name, work) => async (names, ...rest) => {
            const key = JSON.stringify([name, names]);
            if (!Object.hasOwn(kept, key)) kept[key] = await work(names, ...rest);
            return kept[key];
        },
        async carry(work) {
            try { return await work(); } catch (error) {
                if (error instanceof Next) return { ask: error.prompt, kept };
                throw error;
            }
        },
    });
}

module.exports = { viaBrowser };
