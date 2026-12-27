/**
 * openrouter.js — asking a model on the visitor's own OpenRouter account (OAuth with PKCE).
 * accounts.js holds the key it gives; OpenRouter's guide says page scripts must never be able to read it.
 */
const { site: SITE, gateway: GATEWAY } = require("./settings");
const { AccountError } = require("./account-error");
const OR_FREE = GATEWAY ? ", or go back to free AI" : "";   // a site without a gateway has none to go back to

const API = () => process.env.OPENROUTER_API || "https://openrouter.ai/api/v1";
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const MAX_FILES = 5;
const MAX_FILES_BYTES = 12 * 1024 * 1024;
const MAX_TEXT_FILE_CHARS = 60_000;
const MAX_ANSWER_TOKENS = 12_000;

/** What is left of the limit the visitor set, or null when the key no longer works. */
async function keyStatus(key) {
    const res = await fetch(`${API()}/key`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
    if (res.status === 401 || res.status === 403) return null;
    if (!res.ok) throw new Error(`key status ${res.status}`);
    const data = (await res.json()).data || {};
    const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    return { limit: num(data.limit), remaining: num(data.limit_remaining) };
}

/** The sign-in's code for a key, or null when OpenRouter refuses it. */
async function exchange({ code, verifier }) {
    const res = await fetch(`${API()}/auth/keys`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: "S256" }),
        signal: AbortSignal.timeout(20_000),
    });
    const got = await res.json().catch(() => ({}));
    if (res.ok && typeof got.key === "string" && got.key) return { key: got.key };
    console.warn(`[openrouter] sign-in refused: ${res.status}`);
    return null;
}

/* ── Asking a model ── */

/** The visitor's files as chat parts. Throws what to tell the visitor when one cannot be sent. */
function fileParts(files, where = "on your OpenRouter account") {
    if (!Array.isArray(files) || !files.length) return [];
    if (files.length > MAX_FILES) throw new AccountError("file", `At most ${MAX_FILES} files a message.`);
    let total = 0;
    return files.map((f) => {
        const name = String(f?.name || "file").replace(/[\r\n"]/g, " ").slice(0, 120);
        const type = String(f?.type || "").toLowerCase().split(";")[0];
        const data = typeof f?.data === "string" && /^[A-Za-z0-9+/]+=*$/.test(f.data) ? f.data : "";
        if (!data) throw new AccountError("file", `${name} could not be read. Attach it again.`);
        total += data.length * 0.75;
        if (total > MAX_FILES_BYTES) throw new AccountError("file", `Those files are too large together. The limit is 12 MB a message ${where}.`);
        if (IMAGE_TYPES.includes(type)) return { type: "image_url", image_url: { url: `data:${type};base64,${data}` } };
        if (type === "application/pdf") return { type: "file", file: { filename: name, file_data: `data:application/pdf;base64,${data}` } };
        const text = Buffer.from(data, "base64").toString("utf8");
        if (text.includes("\u0000") || text.includes("\ufffd")) {
            throw new AccountError("file", `${name} is a kind of file this page can't send. Pictures, PDFs and plain text work.`);
        }
        return { type: "text", text: `=== ATTACHED FILE: ${name} ===\n${text.slice(0, MAX_TEXT_FILE_CHARS)}` };
    });
}

function wordsFor(status) {
    if (status === 401) return ["signin", `OpenRouter no longer accepts this sign-in. Sign in again${OR_FREE}.`];
    if (status === 402) return ["credit", `Your OpenRouter account, or the limit you set for this site, is out of credit. Add credit at openrouter.ai${OR_FREE}.`];
    if (status === 429) return ["busy", "OpenRouter is limiting requests on your account right now. Try again in a minute."];
    return ["other", `OpenRouter couldn't answer that. Try again${OR_FREE}.`];
}

/**
 * Makes ask(prompt) → { text, by, cost } on the visitor's key. The model is OpenRouter's own auto
 * router, so no model name is kept here to go stale; `tier` is how much it may spend per answer.
 */
function asker(key, { files = [], tier = "medium", deadline = Date.now() + 240_000 } = {}) {
    const parts = fileParts(files);
    const hasPdf = parts.some((p) => p.type === "file");
    return async function ask(prompt) {
        const left = deadline - Date.now();
        if (left < 5_000) throw new AccountError("other", "That took too long. Try again, or ask for something smaller.", "deadline");
        let res, data;
        try {
            res = await fetch(`${API()}/chat/completions`, {
                method: "POST",
                headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "HTTP-Referer": SITE.address, "X-OpenRouter-Title": SITE.label },
                body: JSON.stringify({
                    model: "openrouter/auto",
                    max_tokens: MAX_ANSWER_TOKENS,
                    messages: [{ role: "user", content: [{ type: "text", text: prompt }, ...parts] }],
                    plugins: [
                        { id: "auto-router", cost_tier: tier },
                        // The free reader: OpenRouter's default for PDFs bills by the page.
                        ...(hasPdf ? [{ id: "file-parser", pdf: { engine: "cloudflare-ai" } }] : []),
                    ],
                }),
                signal: AbortSignal.timeout(left),
            });
            data = await res.json();
        } catch (err) {
            if (err.name === "TimeoutError") throw new AccountError("other", "That took too long. Try again, or ask for something smaller.", "timeout");
            throw new AccountError("other", wordsFor(0)[1], `network: ${err.name}`);
        }
        // An error can also come inside a 200.
        const choice = data?.choices?.[0];
        const error = data?.error || choice?.error;
        if (!res.ok || error) {
            const status = res.ok ? Number(error?.code) : res.status;
            const [kind, words] = wordsFor(status);
            throw new AccountError(kind, words, `${status}: ${String(error?.message || "").replace(/sk-or-\S+/g, "[key]").slice(0, 160)}`);
        }
        const content = choice?.message?.content;
        const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((p) => p?.text || "").join("") : "";
        return { text, by: typeof data.model === "string" ? data.model : null, cost: typeof data.usage?.cost === "number" ? data.usage.cost : null, usage: data.usage || null };
    };
}

module.exports = { name: "OpenRouter", on: "your OpenRouter account", offered: () => true, exchange, status: keyStatus, asker, _test: { fileParts } };
