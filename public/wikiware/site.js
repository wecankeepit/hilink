/* eslint-disable */
/**
 * site.js: the prompt box with everything around it, for a site that needs nothing special: the visitor's own AI account, the record
 * of the visit, and the asking. Its other half is server/site.js. A site calls it once, when its page is there:
 *
 *   startSite({ name: 'kites', server: 'https://...cloudfunctions.net/wikiware', protect: ['#pay'], suggestions: ['...'] })
 *
 * `server` is the function's own address, because Hosting ends a request after 60 seconds. /or/** on the site's address must lead to the
 * same function (a rewrite), so that a sign-in's cookie is the site's. `mark` is `marks.work` of the settings. All else is what box.js takes.
 * `ai`: the page's own AI account, for a page that has one already: what ownAccount() gives, started by the page, plus `choose(typed)`, which opens the page's window
 * to pick one. Its `changed` is set here: the page calls it whenever that account changes.
 * `changed` is called when the visitor's AI account changes, and `choose()` of what comes back opens the window to pick one: for a page with questions of its own.
 * `tab: BLOOMWINNOW.tab` lets free AI answer in the visitor's own browser when this server has no answer or is slow (tab.js). A Content-Security-Policy then needs that address in `frame-src`.
 * `story: '/story.json'` shows how the site came to be: one question mark beside the row, which shows and hides those beside the other parts (story.js).
 * The build makes that file with server/story.js. The page may leave the panel its room at the right: `margin-right: var(--story-width, 0px)`.
 * The page's words go to the model with each question. On a page that shows someone's own things, mark those data-private, or pass
 * `words: 'public'` and `watch: { words: 'public' }` and mark what may go along data-public.
 */
import { mount } from './box.js';
import { ownAccount, accountWindow } from './account.js';
import { tabAI } from './tab.js';
import { visitRecorder, visitWatch } from './visit.js';
import { storyMarks, storyPanel } from './story.js';

/** A little work before each question, so that asking by the thousand costs something: a hash that begins with four zeros. */
async function work(mark) {
  const t = Date.now(), encoder = new TextEncoder();
  for (let base = 0; ; base += 500) {
    const hashes = await Promise.all(Array.from({ length: 500 }, (_, i) => crypto.subtle.digest('SHA-256', encoder.encode(`${t}:${mark}:${base + i}`))));
    const at = hashes.findIndex((h) => { const b = new Uint8Array(h); return !b[0] && !b[1]; });
    if (at >= 0) return { t, n: base + at };
  }
}

/** What the page says now, for questions about it. Never what is marked as someone's own. */
function pageText() {
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), out = [];
  for (let node = walk.nextNode(), length = 0; node && length < 16_000; node = walk.nextNode()) {
    const text = node.data.replace(/\s+/g, ' ').trim(), el = node.parentElement;
    if (!text || el.closest('script,style,noscript,textarea,[data-private],[data-ref]') || !el.getClientRects().length) continue;
    out.push(text); length += text.length + 1;
  }
  return out.join('\n').slice(0, 16_000);
}

/** The question marks, and the panel in the box's own colors, which follow the page's. */
async function startStory(address, home) {
  const answer = await fetch(address, { cache: 'no-cache' }).catch(() => null);
  // An address that isn't there may answer with the page itself.
  const story = answer?.ok ? await answer.json().catch(() => null) : null;
  if (!story?.places) return;
  const panel = storyPanel({
    story,
    show: (place) => marks.show(place),
    closed: (place) => marks.focus(place),
    size: (px) => document.documentElement.style.setProperty('--story-width', `${px}px`),
  });
  const dress = () => {
    for (const [to, from] of [['--story-bg', '--bg'], ['--story-ink', '--ink'], ['--story-soft', '--soft'], ['--story-edge', '--edge'], ['--story-link', '--ink']]) panel.host.style.setProperty(to, home.style.getPropertyValue(from));
  };
  dress();
  new MutationObserver(dress).observe(home, { attributes: true, attributeFilter: ['style'] });
  const marks = storyMarks((message) => panel.take('page', message), story.places.map((place, id) => ({ ...place, id })).filter((place) => place.at));
}

function startSite({ name, server, mark = name, site = location.hostname.replace(/^www\./, ''), copilot = null, gateway = null, tab = null, story = null, back = '/', ai = null, words = 'all', watch = {}, changed = () => {}, onEvent = () => {}, ...more }) {
  const post = (body, leaving = false) => fetch(server, { method: 'POST', keepalive: leaving, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const visit = visitRecorder((part, leaving) => { post({ visit: part }, leaving).catch(() => {}); });
  visitWatch((message) => visit.take('page', message), watch);

  let box = null, near = null;
  const own = ai || ownAccount({ label: site, copilot, gateway, back, changed: () => { account.changed?.(); changed(); }, problem: (said) => box?.tell(said) });
  let draft = '';
  const choices = ai ? null : accountWindow({ copilot, gateway, pick: (provider) => { void own.leave(provider, { draft }); } });
  const account = {
    get line() { return { ...own.line, busy: own.busy }; },
    act(typed) { if (own.on) void own.signOut(); else if (ai) ai.choose(typed); else { draft = typed; choices.open(); } },
  };
  if (ai) ai.changed = () => account.changed?.();

  box = mount({
    name, site, account, words, attach: true,
    note: 'Only you see your changes. What you type is saved to help improve the site and goes to AI models, some of them free services that may keep it.',
    ...more,
    mark: Boolean(story),
    onEvent(kind, detail) { if (kind === 'opened') near?.start(); if (kind === 'undone') visit.count('undo'); if (kind === 'reset') visit.count('reset'); onEvent(kind, detail); },
    async ask({ page, target, css, files, messages }) {
      const say = (words) => Object.assign(new Error(words), { say: words });
      let data;
      try {
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        data = await own.through(async (more) => {
          const res = await post({ page, text: words === 'all' ? pageText() : '', target, css, files, messages, ...more, pow: await work(mark), zone });
          const got = await res.json().catch(() => ({}));
          if (got.account === 'signin') own.lost();
          if (!res.ok) throw say(got.error || 'That did not work. Your words are still here, so you can try again.');
          return got;
        }, near);
      } catch (error) { throw error.say ? error : say(error instanceof TypeError ? 'The connection was lost. Your words are still here, so you can try again.' : error.message); }
      if (own.on) own.spent(data.cost);
      return data;
    },
  });
  if (tab) near = tabAI({ address: tab, home: box.under });
  if (own.luggage?.draft) box.open(own.luggage.draft);
  if (!ai) void own.start();
  if (story) void startStory(story, box.host);
  return { ...box, own, choose: () => (ai ? ai.choose('') : choices.open()) };
}

export { startSite };
