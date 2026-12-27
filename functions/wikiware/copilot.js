/**
 * copilot.js — asking a model on the visitor's own GitHub Copilot plan.
 *
 * The visitor signs in with GitHub (OAuth with PKCE) and GitHub's Copilot SDK does the asking, so the use
 * counts toward their plan. accounts.js holds the token. The SDK drives a program of its own, started here on
 * the first request that needs it and shared after that, the way its guide for servers says to: mode "empty",
 * no tools, one session per request under that visitor's token, deleted once answered.
 *
 * The site registers an OAuth app at github.com/settings/developers. Its client id is in the settings; its
 * client secret is the secret COPILOT_CLIENT_SECRET, which only this server has.
 */
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { copilot: SITE_APP, gateway: GATEWAY } = require("./settings");
const { AccountError } = require("./account-error");
const { fileParts } = require("./openrouter")._test;

const OR_FREE = GATEWAY ? ", or go back to free AI" : "";
const GITHUB = () => process.env.GITHUB_WEB || "https://github.com";
const GITHUB_API = () => process.env.GITHUB_API || "https://api.github.com";
const RENEW_BEFORE_MS = 15 * 60_000;
const clientId = () => (SITE_APP && SITE_APP.clientId) || "";
const secret = () => String(process.env.COPILOT_CLIENT_SECRET || "").trim();
const offered = () => Boolean(clientId() && secret());

/* ── The sign-in ── */
async function trade(fields) {
    const res = await fetch(`${GITHUB()}/login/oauth/access_token`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ client_id: clientId(), client_secret: secret(), ...fields }),
        signal: AbortSignal.timeout(20_000),
    });
    // GitHub says no inside a 200.
    const got = await res.json().catch(() => ({}));
    if (typeof got.access_token !== "string" || !got.access_token) {
        console.warn(`[copilot] sign-in refused: ${res.status} ${String(got.error || "").slice(0, 60)}`);
        if (res.status >= 500) throw new Error(`GitHub answered ${res.status}`);
        return null;
    }
    return {
        key: got.access_token,
        ...(got.refresh_token && got.expires_in ? { refresh: got.refresh_token, until: Date.now() + got.expires_in * 1000 } : {}),
    };
}

const exchange = ({ code, verifier, redirect }) => trade({ code, code_verifier: verifier, redirect_uri: redirect });

/** The same sign-in with a fresh token when the old one is about to run out; null when GitHub has ended it. */
async function renew(held) {
    if (!held.refresh || held.until - Date.now() > RENEW_BEFORE_MS) return held;
    try {
        const next = await trade({ grant_type: "refresh_token", refresh_token: held.refresh });
        return next ? { provider: held.provider, ...next } : null;
    } catch (_) {
        return held.until > Date.now() ? held : null;
    }
}

const headers = (auth) => ({ Authorization: auth, Accept: "application/vnd.github+json", "User-Agent": "wikiware" });

/** Null when GitHub no longer takes the token. Whether the account has a Copilot plan shows at the first question. */
async function status(token) {
    const res = await fetch(`${GITHUB_API()}/user`, { headers: headers(`Bearer ${token}`), signal: AbortSignal.timeout(15_000) });
    if (res.status === 401) return null;
    if (!res.ok) throw new Error(`user status ${res.status}`);
    return {};
}

/** Signing out also ends the token at GitHub. */
async function revoke(token) {
    if (!offered()) return;
    await fetch(`${GITHUB_API()}/applications/${clientId()}/token`, {
        method: "DELETE",
        headers: { ...headers(`Basic ${Buffer.from(`${clientId()}:${secret()}`).toString("base64")}`), "Content-Type": "application/json" },
        body: JSON.stringify({ access_token: token }),
        signal: AbortSignal.timeout(10_000),
    });
}

/* ── The program ── */
let running = null;
function program() {
    running = running || (async () => {
        const { CopilotClient, RuntimeConnection } = await import("@microsoft/copilot-sdk");
        const home = fs.mkdtempSync(path.join(os.tmpdir(), "copilot-"));
        const client = new CopilotClient({
            mode: "empty",
            runtime: RuntimeConnection.forSpawnedStdio({
                baseDirectory: home,
                workingDirectory: home,
                sessionIdleTimeoutSeconds: 600,
                // Its own short list: none of this server's keys reach the program.
                env: { PATH: process.env.PATH, HOME: home, TMPDIR: os.tmpdir(), COPILOT_TELEMETRY_DISABLED: "true" },
            }),
            github: { useLoggedInUser: false },
            observability: { logLevel: "error" },
        });
        await client.start();
        return { client, home };
    })().catch((err) => { running = null; throw err; });
    return running;
}

/** For the next request to start it afresh, if it no longer answers. Others may be using it, so it is asked first. */
async function restart() {
    const old = running;
    if (!old) return;
    try { await Promise.race([old.then(({ client }) => client.ping()), new Promise((_, no) => setTimeout(no, 5_000).unref())]); return; } catch (_) { /* it is gone or stuck */ }
    if (running === old) running = null;
    try { const { client, home } = await old; await client.forceStop(); fs.rmSync(home, { recursive: true, force: true }); } catch (_) { /* it was gone */ }
}

/** What went wrong, from the session's own error or from the refusal to open one. */
function wordsFor(type, text) {
    // First, because the program calls a 403 an authentication error as well.
    if (type === "authorization" || /\b40[34]\b|not (?:authorized|licensed|entitled|enabled)|no access to copilot/i.test(text)) {
        return ["credit", `This GitHub account has no Copilot plan this page can use. If the plan comes from an organization, it may have to allow this${OR_FREE}.`];
    }
    if (type === "authentication" || /\b401\b|bad credentials/i.test(text)) return ["signin", `GitHub no longer accepts this sign-in. Sign in again${OR_FREE}.`];
    if (type === "quota" || type === "session_limits" || /\b402\b/.test(text)) return ["credit", `Your GitHub Copilot plan has no use left for now. Wait for it to renew${OR_FREE}.`];
    if (type === "rate_limit" || type === "capacity" || /\b429\b/.test(text)) return ["busy", "GitHub Copilot is limiting requests on your account right now. Try again in a few minutes."];
    if (type === "context_limit") return ["other", "That is more than the Copilot model can read at once. Ask for something smaller."];
    return ["other", `GitHub Copilot couldn't answer that. Try again${OR_FREE}.`];
}

/** The models this account may ask by name, as the SDK describes them. None where GitHub picks the model itself, as on its free plan. */
async function models(token) {
    const { client } = await program();
    const listed = (await client.rpc.models.list({ gitHubToken: token })).models || [];
    return listed.filter((m) => m.id !== "auto" && !(m.policy && m.policy.state === "disabled"));
}

/** Makes ask(prompt) → { text, by, cost } on the visitor's plan. Unless a `model` is named, Copilot picks it, so no name is kept here to go stale. */
function asker(token, { files = [], deadline = Date.now() + 240_000, model = "auto" } = {}) {
    const parts = fileParts(files, "with GitHub Copilot");
    if (parts.some((p) => p.type === "file")) throw new AccountError("file", "GitHub Copilot can't read PDFs here. Pictures and plain text work.");
    const words = parts.filter((p) => p.type === "text").map((p) => `\n\n${p.text}`).join("");
    const attachments = parts.filter((p) => p.type === "image_url").map((p) => {
        const [, mimeType, data] = p.image_url.url.match(/^data:([^;]+);base64,(.*)$/s);
        return { type: "blob", data, mimeType };
    });
    return async function ask(prompt) {
        const left = deadline - Date.now();
        if (left < 5_000) throw new AccountError("other", "That took too long. Try again, or ask for something smaller.", "deadline");
        const sessionId = `ask-${crypto.randomUUID()}`;
        let client = null, failed = null;
        try {
            ({ client } = await program());
            const session = await client.createSession({
                sessionId,
                model,
                tools: { availableTools: [] },
                systemMessage: { mode: "replace", content: "Answer the request below, in the form it asks for." },
                state: { infiniteSessions: { enabled: false } },
                github: { token, telemetryEnabled: false },
                ...(process.env.COPILOT_LOCAL_MODEL ? localModel(token) : {}),
            });
            session.on((event) => { if (event.type === "session.error") failed = event.data; });
            const answer = await session.sendAndWait({ prompt: prompt + words, ...(attachments.length ? { attachments } : {}) }, left);
            if (!answer) throw new Error("no answer");
            return { text: String(answer.data.content || ""), by: answer.data.model || null, cost: null };
        } catch (err) {
            const text = `${(failed && failed.message) || ""} ${err.message || err}`.replace(/\bgh[a-z]_\w+/g, "[token]");
            const detail = `${(failed && [failed.errorType, failed.errorCode].join("/")) || err.name}: ${text.slice(0, 300)}`;
            if (/timeout|timed out/i.test(err.message || "") && !failed) throw new AccountError("other", "That took too long. Try again, or ask for something smaller.", detail);
            const [kind, say] = wordsFor((failed && failed.errorType) || (err.data && err.data.errorType) || "", text);
            if (kind === "other" && !failed) restart();
            throw new AccountError(kind, say, detail);
        } finally {
            // What the visitor asked is not kept, not even in this server's temporary folder.
            if (client) client.deleteSession(sessionId).catch(() => {});
        }
    };
}

/** dev.js only: the same program with a stand-in model, so a local run needs no GitHub account. */
const localModel = (token) => ({
    model: "stub",
    github: { capi: { enabled: false } },
    inference: { defaultProvider: "local", providers: [{ name: "local", type: "openai", baseUrl: process.env.COPILOT_LOCAL_MODEL, apiKey: token }] },
});

module.exports = { name: "GitHub", on: "your GitHub Copilot plan", offered, exchange, renew, status, revoke, models, asker, _test: { wordsFor, restart } };
