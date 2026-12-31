/* eslint-disable */
/**
 * account.js: an AI account of the visitor's own, in the browser: the sign-in and the window that offers it. accounts.js is its
 * other half, on the server. Signing in at OpenRouter or GitHub gives the site's server a key to ask models with, on the
 * visitor's account. The key never reaches a page: the server keeps it in a cookie page scripts cannot read, and lends a pass
 * good for five minutes. Sending that pass with a question is the page's own work.
 *
 *   const own = ownAccount({ label: 'example.org', copilot: { clientId }, free: true, changed: () => draw(), problem: (words) => say(words) });
 *   own.start();                       once, when the page can show something; own.luggage is what leave() was given before
 *   accountWindow({ copilot, free: true, pick: (provider) => own.leave(provider, { draft }) }).open();
 */
const ACCOUNTS = {
  openrouter: { name: 'OpenRouter', on: 'your OpenRouter account' },
  copilot: { name: 'GitHub', on: 'your GitHub Copilot plan' },
};
/** For `gateway`, in both functions below: asks the subscriptions a person already has, through onebrowser, open-source software on a computer of their own. Bloomwinnow carries the
 *  questions to that computer, so the window that opens and its sign-in are Bloomwinnow's, and it says so there. A site that passes this posts through `through`. */
const BLOOMWINNOW = { title: 'onebrowser', window: 'https://bloomwinnow.web.app/ask-for.html', tab: 'https://bloomwinnow.firebaseapp.com/work-on.html', lead: 'Subscribe to Gemini, Claude, ChatGPT, etc?', needs: 'Runs on a computer of your own',
  icon: "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2032%2032'%3E%3Crect%20width='32'%20height='32'%20rx='5'%20fill='%23111'/%3E%3Crect%20x='5'%20y='6'%20width='22'%20height='20'%20rx='2.5'%20fill='none'%20stroke='%23fff'%20stroke-width='2'/%3E%3Cpath%20d='M5%2011.5h22M14%2016l2.5-1.5v8.5'%20fill='none'%20stroke='%23fff'%20stroke-width='2'/%3E%3C/svg%3E" };

const TAB_MS = 60_000;    // free AI in the browser gets this long for a question with all it looks up
const SLOW_MS = 25_000;   // after this long without an answer from the site's server, the browser asks as well

/**
 * The gateway's own small window, which signs a person in, asks their subscriptions and hands the answer back. The sign-in stays in
 * there: this page only sends words and gets words. It lasts while that window is open. Null when the browser blocked it.
 */
function gatewayWindow(address, { changed, closed, problem }) {
  const place = new URL(address).origin, win = window.open(address, 'wikiware-gateway', 'popup,width=460,height=680');
  if (!win) return null;
  const waiting = new Map();
  let ready = false, over = '', doing = '', count = 0, open;
  const opened = new Promise((done) => { open = done; });
  const say = (message) => { if (!win.closed) win.postMessage(message, place); };
  function end(words) {
    if (over) return;
    over = words; clearInterval(watch); removeEventListener('message', hear); open();
    for (const { no } of waiting.values()) no(new Error(words));
    waiting.clear(); closed();
  }
  function hear({ source, origin, data }) {
    if (source !== win || origin !== place || !data || typeof data !== 'object') return;
    if (data.type === 'bw-ready') { if (!ready) { ready = true; open(); changed(); } return; }
    // Nothing of theirs to ask yet: the window stays open and explains, and this page goes back to what it had.
    if (data.type === 'bw-failed' && data.kind === 'not_paired') { const words = 'onebrowser asks your subscriptions from a computer of yours. It is open-source software, and the window that opened says how to get it.'; if (!ready) problem(words); return end(words); }
    // Turned away before anything was asked. Somebody who said no there needs no word about it here; any other reason is told.
    if (data.type === 'bw-failed' && !data.id) { const words = String(data.say || 'This site was not allowed to ask.').slice(0, 200); if (!ready && data.kind !== 'denied') problem(words); return end(words); }
    const one = waiting.get(data.id);
    if (!one) return;
    if (data.type === 'bw-progress') { if (data.council) one.heard?.(data.council); doing = typeof data.plan === 'string' && data.plan ? `${data.plan.slice(0, 40)} is ${data.state === 'queued' ? 'next' : 'working on it'}` : ''; changed(); return; }
    if (data.type !== 'bw-answer' && data.type !== 'bw-failed') return;
    waiting.delete(data.id); doing = ''; changed();
    if (data.type === 'bw-answer' && typeof data.text === 'string') one.yes({ text: data.text, by: String(data.by || '').slice(0, 80), ...(data.council ? { council: data.council } : {}) });
    else one.no(new Error(String(data.say || 'No answer came.').slice(0, 400)));
  }
  addEventListener('message', hear);
  const watch = setInterval(() => { if (win.closed) end('onebrowser\u2019s window was closed, so no answer came.'); else if (!ready) say({ type: 'bw-hello' }); }, 400);
  return {
    get ready() { return ready; },
    get doing() { return doing; },
    /** `ais`: how many of their plans to ask, up to three, which then grade each other. `heard` gets how far they are, `stop` (an AbortSignal) ends it. */
    async put(prompt, { ais = 1, heard, stop } = {}) {
      if (!ready) win.focus();
      await opened;
      if (over) throw new Error(over);
      const id = `${Date.now()}-${count += 1}`;
      return new Promise((yes, no) => {
        waiting.set(id, { yes, no, heard }); say({ type: 'bw-ask', id, prompt, ...(ais > 1 ? { ais } : {}) });
        stop?.addEventListener('abort', () => say({ type: 'bw-stop', id }), { once: true });
      });
    },
    close() { end('The question was stopped.'); win.close(); },
  };
}

/**
 * `label`: the site as OpenRouter shows it. `copilot`: { clientId }, or null where it isn't offered. `free`: whether there is free AI to go
 * back to. `gateway`: the one whose window asks a person's own subscriptions. `back`: the page a sign-in comes back to, this one when left out. With it, the address is put back to
 * where the visitor was, before a page's own code reads it: GitHub returns only to addresses its app lists. `call`: how the server is reached, where it isn't POST /or/<what>.
 * `pages`: other addresses for the sign-in pages, for a test.
 */
function ownAccount({ label, copilot = null, free = true, gateway = null, back = null, call = null, pages = {}, changed = () => {}, problem = () => {} }) {
  const FLAG = 'wikiware:openrouter';        // this browser signed in before, so ask the server at load
  const TRIP = 'wikiware:openrouter-trip';   // what to pick up again after the visit to the sign-in page
  const BACK = ['code', 'state', 'error', 'error_description', 'error_uri', 'iss'];   // what a sign-in page adds to the address
  const TROUBLE = 'The sign-in could not be checked. Try again.';
  let state = { signedIn: false }, lastCost = null, busy = false, plans = null;

  const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const random = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));
  const money = (n) => '$' + (n >= 0.995 || n === 0 ? n.toFixed(2) : n >= 0.01 ? n.toFixed(3) : n.toFixed(4));
  const who = (provider) => ACCOUNTS[provider] || ACCOUNTS.openrouter;
  const flagged = () => { try { return localStorage.getItem(FLAG) === 'true'; } catch (_) { return false; } };

  // Read at once, before a page's own code tidies the address: a sign-in that is coming back.
  const query = new URLSearchParams(location.search);
  const code = query.get('code');
  let trip = null;
  try { trip = JSON.parse(sessionStorage.getItem(TRIP)); sessionStorage.removeItem(TRIP); } catch (_) { /* nothing to pick up */ }
  const mine = Boolean(trip && code && trip.state === query.get('state'));   // else not a sign-in this tab began
  // Tidied only for a sign-in of ours: another page may use these words for its own.
  if (trip && (code || query.has('error'))) {
    for (const name of BACK) query.delete(name);
    history.replaceState(history.state, '', (trip.from || location.pathname) + (query.size ? '?' + query : '') + location.hash);
  }

  async function ask(what, body = {}) {
    let data;
    try {
      if (call) data = await call(what, body);
      else {
        const res = await fetch('/or/' + what, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        data = await res.json().catch(() => ({}));
        if (!res.ok && !data.error) data.error = TROUBLE;
      }
    } catch (_) { data = { error: TROUBLE }; }
    if (data.error) throw Object.assign(new Error(data.error), { account: data.account });
    return data;
  }
  function set(next) {
    state = next && next.signedIn ? next : { signedIn: false };
    if (!state.signedIn) lastCost = null;
    try { localStorage.setItem(FLAG, JSON.stringify(state.signedIn)); } catch (_) { /* private mode */ }
    changed();
  }
  async function during(work) {
    if (busy) return;
    busy = true; changed();
    try { await work(); } catch (err) { problem(err.message); }
    busy = false; changed();
  }

  function openPlans() {
    plans?.close();
    const mine = gatewayWindow(gateway.window, { changed, problem, closed: () => { if (plans === mine) { plans = null; changed(); } } });
    plans = mine;
    if (!mine) problem(`The browser blocked ${gateway.title}\u2019s window. Allow pop-ups for this site and try again.`);
    changed();
  }

  return {
    get on() { return !!plans || state.signedIn; },
    /** Whether the gateway's window answers now, so that there is no pass to lend. */
    get plans() { return !!plans; },
    /** Whether it can be asked already: the person has signed in and allowed this site there. */
    get ready() { return !!plans?.ready; },
    get busy() { return busy; },
    get using() { return plans ? 'your own subscriptions' : who(state.provider).on; },
    get state() { return state; },
    /** What leave() was given before the visit to the sign-in page, or null. */
    luggage: trip ? trip.luggage || null : null,
    /** Known at once, before the server has answered. */
    get expected() { return state.signedIn || mine || flagged(); },
    /** Which AI answers, for the visitor, and what the button beside it does. */
    get line() {
      if (plans) return { text: !plans.ready ? `Finish in ${gateway.title}\u2019s window to use your own subscriptions.`
        : plans.doing ? `${plans.doing}, on your own subscriptions. Keep ${gateway.title}\u2019s window open.`
          : `Using your own subscriptions through ${gateway.title}. Keep its window open.`, button: free ? 'Go back to free AI' : 'Stop using them' };
      if (state.signedIn) return {
        text: `Using ${who(state.provider).on}` + (typeof state.remaining === 'number' ? `, ${money(state.remaining)} left of the limit you set` : '')
          + (lastCost === null ? '.' : `. The last answer cost ${money(lastCost)}.`), button: free ? 'Go back to free AI' : 'Sign out' };
      return free ? { text: 'Using free AI, which can be unreliable.', button: 'Use your own AI here' }
        : { text: 'This page has no AI of its own: it works with an account of yours.', button: 'Use your own AI, free or paid' };
    },
    /** At load: finishes a sign-in that is coming back, or sees whether an earlier one still holds. */
    async start() {
      if (mine) return during(async () => set(await ask('session', { provider: trip.provider, code, verifier: trip.verifier, ...(trip.back ? { back: trip.back } : {}) })));
      if (trip) problem(`The ${who(trip.provider).name} sign-in was not finished` + (free ? ', so this page is still on free AI.' : '.'));
      if (flagged()) { try { set(await ask('status')); } catch (_) { /* as if signed out, for this visit */ } }
    },
    /** Off to the provider's sign-in page. It comes back here with a code. `luggage` is what the page wants back then. */
    leave: (provider, luggage = null) => provider === 'plans' ? Promise.resolve(openPlans()) : during(async () => {
      const here = back || location.pathname;
      const verifier = random(32), mark = random(16);
      try { sessionStorage.setItem(TRIP, JSON.stringify({ provider, verifier, state: mark, back: back ? '' : here, from: location.pathname, luggage })); }
      catch (_) { throw new Error('This browser is not letting the page keep what the sign-in needs.'); }
      const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
      const pkce = { code_challenge: challenge, code_challenge_method: 'S256', state: mark };
      const to = location.origin + here;
      const q = new URLSearchParams(provider === 'copilot' ? { ...pkce, client_id: copilot.clientId, redirect_uri: to, scope: 'read:user' }
        : { ...pkce, callback_url: to, key_label: label, limit: '5', expiration: '30-days' });
      const page = provider === 'copilot' ? pages.copilot || 'https://github.com/login/oauth/authorize' : pages.openrouter || 'https://openrouter.ai/auth';
      location.assign(page + (page.includes('?') ? '&' : '?') + q);
    }),
    signOut: () => plans ? Promise.resolve(plans.close()) : during(async () => { await ask('signout'); set(null); }),
    /** Lends the key for one question. */
    async pass() {
      try { return (await ask('pass')).pass; } catch (err) { if (err.account === 'signin') set(null); throw err; }
    },
    /**
     * Sends a question to the site's server with whatever pays for it: `send(more)` posts `more` along and gives back what the server said. On
     * their own subscriptions the server answers with a prompt, which goes to the gateway's window and comes back with the next post.
     * `tab` (tab.js) does the same for free AI in the visitor's browser: when the server has no answer, its free calls for the day being used up
     * for one, or when it takes long. The first answer counts.
     */
    async through(send, tab = null) {
      if (!plans && !state.signedIn && tab?.ready) {
        const far = send({});
        let served = false, timer;
        const near = new Promise((go) => { timer = setTimeout(go, SLOW_MS); far.catch(go); }).then(async () => {
          const began = Date.now(), answers = [];
          let kept = {}, by = '';
          while (Date.now() - began < TAB_MS && !served) {
            const data = await send({ plans: { answers, by, kept } });
            if (typeof data?.ask !== 'string') return data;
            const got = await tab.put(data.ask);
            answers.push(got.text); kept = data.kept || {}; by = got.by;
          }
          throw new Error('no answer in time');
        });
        // Whichever has an answer first. When neither has one, what the server said counts.
        const [data, good] = await Promise.any([far.then((data) => [data]), near.then((data) => [data, true])]).catch(() => far.finally(() => tab.over(false)));
        served = true; clearTimeout(timer); tab.over(good);
        return data;
      }
      if (!plans) return send(state.signedIn ? { pass: await this.pass() } : {});
      const asker = plans, answers = [];
      let kept = {}, by = '';
      for (;;) {
        const data = await send({ plans: { answers, by, kept } });
        if (!data || typeof data.ask !== 'string') return data;
        const got = await asker.put(data.ask).catch((err) => { throw Object.assign(err, { say: `${err.message} Your words are still here, so you can try again.`, account: 'plans' }); });
        answers.push(got.text); kept = data.kept || {}; by = got.by;
      }
    },
    /**
     * One question to several of the person's own plans, for a site that compares AIs: { text, by, council }. `council` is { stage, seats, answers, grades, writer? }
     * as the gateway tells it (bloomwinnow, src/ask/protocol.ts). With one plan there is one answer and no grades.
     */
    council(prompt, how) { return plans ? plans.put(prompt, how) : Promise.reject(new Error(`${gateway.title}\u2019s window is closed.`)); },
    /** After an answer: what it cost, and what is left. */
    spent(cost) {
      if (plans) return;
      lastCost = typeof cost === 'number' ? cost : null;
      changed();
      ask('status').then((now) => { if (state.signedIn) set(now); }).catch(() => {});
    },
    /** The server or the provider no longer takes the sign-in. */
    lost() { set(null); },
  };
}

/**
 * The window with the accounts to choose from. `copilot` is listed only with a client id; `gateway` ({ title, icon, lead?, needs? }) when given. `pick(provider)` gets "openrouter", "copilot" or "plans" (the gateway's). It stands apart from the page's own styles; the page sets
 * its colors with --signin-bg, --signin-ink, --signin-soft, --signin-edge and --signin-hover.
 */
function accountWindow({ copilot = null, gateway = null, free = true, pick }) {
  const host = document.createElement('wikiware-signin');
  const root = host.attachShadow({ mode: 'open' });
  const icon = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  root.innerHTML = `<style>
    dialog { position: fixed; width: min(380px, 92vw); max-height: 92vh; box-sizing: border-box; margin: auto; padding: 28px 24px 22px; border: 1px solid var(--signin-edge, #ccc); border-radius: 16px;
      background: var(--signin-bg, #fff); color: var(--signin-ink, #111); text-align: center; box-shadow: 0 16px 48px rgba(0, 0, 0, 0.35); line-height: 1.15; }
    dialog::backdrop { background: rgba(0, 0, 0, 0.5); }
    h2 { margin: 0 20px 8px; outline: none; font-size: 20px; line-height: 1.3; text-wrap: balance; }
    p { margin: 0; font-size: 13.6px; line-height: 1.45; color: var(--signin-soft, #666); }
    button { font: inherit; cursor: pointer; }
    button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
    .close { position: absolute; top: 6px; right: 6px; width: 40px; height: 40px; padding: 0; font-size: 21px; line-height: 1; color: var(--signin-soft, #666); background: none; border: 0; border-radius: 50%; }
    .list { display: grid; gap: 10px; margin: 20px 0 16px; }
    .choice { position: relative; min-height: 46px; padding: 10px 36px; font-size: 15px; color: inherit; background: none; border: 1px solid var(--signin-edge, #ccc); border-radius: 10px; }
    .close:hover, .choice:hover { background: var(--signin-hover, #f1f5f9); }
    .choice svg, .choice img { position: absolute; left: 14px; top: 50%; width: 20px; height: 20px; margin-top: -10px; fill: currentColor; }
    .lead { display: block; margin-bottom: 3px; font-size: 13px; line-height: 1.3; text-wrap: balance; color: var(--signin-soft, #666); }
    small { display: block; margin-top: 3px; font-size: 12px; line-height: 1.3; color: var(--signin-soft, #666); }
  </style>
  <dialog aria-labelledby="title" aria-describedby="text">
    <button type="button" class="close" aria-label="Close">\u00d7</button>
    <h2 id="title" tabindex="-1" autofocus>Use your own AI, free or paid</h2>
    <p id="text">Sign in to an account you have. What you ask here then runs on it.</p>
    <div class="list">
      <button type="button" class="choice" data-account="openrouter">${icon('M16.778 1.844v1.919q-.569-.026-1.138-.032-.708-.008-1.415.037c-1.93.126-4.023.728-6.149 2.237-2.911 2.066-2.731 1.95-4.14 2.75-.396.223-1.342.574-2.185.798-.841.225-1.753.333-1.751.333v4.229s.768.108 1.61.333c.842.224 1.789.575 2.185.799 1.41.798 1.228.683 4.14 2.75 2.126 1.509 4.22 2.11 6.148 2.236.88.058 1.716.041 2.555.005v1.918l7.222-4.168-7.222-4.17v2.176c-.86.038-1.611.065-2.278.021-1.364-.09-2.417-.357-3.979-1.465-2.244-1.593-2.866-2.027-3.68-2.508.889-.518 1.449-.906 3.822-2.59 1.56-1.109 2.614-1.377 3.978-1.466.667-.044 1.418-.017 2.278.02v2.176L24 6.014Z')}Continue with OpenRouter</button>
      ${copilot?.clientId ? `<button type="button" class="choice" data-account="copilot">${icon('M23.922 16.997C23.061 18.492 18.063 22.02 12 22.02 5.937 22.02.939 18.492.078 16.997A.641.641 0 0 1 0 16.741v-2.869a.883.883 0 0 1 .053-.22c.372-.935 1.347-2.292 2.605-2.656.167-.429.414-1.055.644-1.517a10.098 10.098 0 0 1-.052-1.086c0-1.331.282-2.499 1.132-3.368.397-.406.89-.717 1.474-.952C7.255 2.937 9.248 1.98 11.978 1.98c2.731 0 4.767.957 6.166 2.093.584.235 1.077.546 1.474.952.85.869 1.132 2.037 1.132 3.368 0 .368-.014.733-.052 1.086.23.462.477 1.088.644 1.517 1.258.364 2.233 1.721 2.605 2.656a.841.841 0 0 1 .053.22v2.869a.641.641 0 0 1-.078.256Zm-11.75-5.992h-.344a4.359 4.359 0 0 1-.355.508c-.77.947-1.918 1.492-3.508 1.492-1.725 0-2.989-.359-3.782-1.259a2.137 2.137 0 0 1-.085-.104L4 11.746v6.585c1.435.779 4.514 2.179 8 2.179 3.486 0 6.565-1.4 8-2.179v-6.585l-.098-.104s-.033.045-.085.104c-.793.9-2.057 1.259-3.782 1.259-1.59 0-2.738-.545-3.508-1.492a4.359 4.359 0 0 1-.355-.508Zm2.328 3.25c.549 0 1 .451 1 1v2c0 .549-.451 1-1 1-.549 0-1-.451-1-1v-2c0-.549.451-1 1-1Zm-5 0c.549 0 1 .451 1 1v2c0 .549-.451 1-1 1-.549 0-1-.451-1-1v-2c0-.549.451-1 1-1Zm3.313-6.185c.136 1.057.403 1.913.878 2.497.442.544 1.134.938 2.344.938 1.573 0 2.292-.337 2.657-.751.384-.435.558-1.15.558-2.361 0-1.14-.243-1.847-.705-2.319-.477-.488-1.319-.862-2.824-1.025-1.487-.161-2.192.138-2.533.529-.269.307-.437.808-.438 1.578v.021c0 .265.021.562.063.893Zm-1.626 0c.042-.331.063-.628.063-.894v-.02c-.001-.77-.169-1.271-.438-1.578-.341-.391-1.046-.69-2.533-.529-1.505.163-2.347.537-2.824 1.025-.462.472-.705 1.179-.705 2.319 0 1.211.175 1.926.558 2.361.365.414 1.084.751 2.657.751 1.21 0 1.902-.394 2.344-.938.475-.584.742-1.44.878-2.497Z')}Continue with GitHub Copilot</button>` : ''}
    </div>
    <p>You can go back${free ? ' to free AI' : ''} at any time.</p>
  </dialog>`;
  if (gateway) {
    const choice = document.createElement('button');
    Object.assign(choice, { type: 'button', className: 'choice' });
    choice.dataset.account = 'plans';
    const image = Object.assign(document.createElement('img'), { src: gateway.icon, alt: '' });
    choice.append(image, ...(gateway.lead ? [Object.assign(document.createElement('span'), { className: 'lead', textContent: `${gateway.lead} ` })] : []), `Continue with ${gateway.title}`,
      ...(gateway.needs ? [Object.assign(document.createElement('small'), { textContent: ` ${gateway.needs}` })] : []));
    root.querySelector('.list').append(choice);
  }
  const dialog = root.querySelector('dialog');
  dialog.addEventListener('click', (e) => {
    const choice = e.target.closest('[data-account]');
    if (choice) { dialog.close(); pick(choice.dataset.account); return; }
    if (e.target.closest('.close')) return dialog.close();
    if (e.target !== dialog) return;   // on the page behind the window
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
  });
  // What is typed or pressed in here is not the page's business.
  for (const type of ['keydown', 'keyup', 'keypress']) dialog.addEventListener(type, (e) => e.stopPropagation());
  return {
    open() { if (!host.isConnected) document.body.append(host); if (!dialog.open) dialog.showModal(); },
    close() { dialog.close(); },
    host,
  };
}

export { ownAccount, accountWindow, BLOOMWINNOW };
