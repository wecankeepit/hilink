/* eslint-disable */
/**
 * visit.js: what a visit looked like, so that a page can be improved by being used, without anyone writing feedback.
 *
 * It keeps the screen as the person had it: where each text, button and picture sat, how large, in which colors, and
 * what it said. What someone types into a password or payment field is never read. Inside a part marked data-private the
 * words are left out and only their shape is kept. So they are inside data-ref="<id>", and the id is kept with them: for a
 * site that has the words in its own database, where the person can delete them. A page full of someone's own things can turn
 * that round: visitWatch(post, { words: 'public' }) keeps words, and names given to one element, only inside a part marked
 * data-public. It leaves a visit alone until a person moves, touches, scrolls or types.
 * visits.js, on the server, takes only what is described here. It needs nothing else and works on any page:
 *
 *   const visit = visitRecorder((part, leaving) => fetch('/api', { method: 'POST', keepalive: leaving,
 *     headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visit: part }) }).catch(() => {}));
 *   visitWatch((m) => visit.take('page', m));
 *
 * A page inside a frame runs visitWatch there and passes each message up to the page that holds the recorder.
 */

/** Runs in the window being watched. Complete in itself, since it is also sent into frames as text. */
function visitWatch(post, { words: kept = 'all' } = {}) {
  const MOST_ROWS = 250, MOST_SKETCHES = 8, MOST_ARRIVALS = 6;
  const signs = ['pointermove', 'pointerdown', 'wheel', 'touchstart', 'keydown'];
  let sketches = 0, arrivals = 0, asked = 0, coming = null, last = 0, at = -1, timer = null;

  const paint = (c) => {
    const m = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(c);
    return !m || Number(m[4] === undefined ? 1 : m[4]) < 0.1 ? '' : [1, 2, 3].map((i) => Number(m[i]).toString(16).padStart(2, '0')).join('');
  };
  /** The element as its code names it. Names holding long numbers may come from someone's data, so they are left out. */
  const nameOf = (el) => {
    const plain = (s) => /^[a-z][a-z0-9_-]{0,30}$/i.test(s) && !/\d{3}/.test(s);
    const id = plain(el.id || '') && (kept !== 'public' || el.closest('[data-public]')) ? `#${el.id}` : '';
    return el.localName.slice(0, 20) + (id || [...el.classList].filter(plain).slice(0, 2).map((c) => `.${c}`).join(''));
  };
  const typed = (el) => {
    const hidden = el.type === 'password' || /password|cc-|one-time/.test(el.autocomplete || '') ;
    return hidden ? '' : String(el.value === undefined ? el.textContent : el.value || el.placeholder || '');
  };
  /** The part of the window that what lies in `el` can show in, as [left, top, right, bottom]: a closed menu or a scrolled list cuts off the rest. */
  function shows(el, known) {
    if (!el || el === document.body || el === document.documentElement) return [-Infinity, -Infinity, Infinity, Infinity];
    if (!known.has(el)) {
      const css = getComputedStyle(el), around = cutBy(el, css, known), b = el.getBoundingClientRect();
      const [x, y] = [css.overflowX !== 'visible', css.overflowY !== 'visible'];
      known.set(el, [x ? Math.max(around[0], b.left) : around[0], y ? Math.max(around[1], b.top) : around[1], x ? Math.min(around[2], b.right) : around[2], y ? Math.min(around[3], b.bottom) : around[3]]);
    }
    return known.get(el);
  }
  /** The same for `el` itself. What is placed freely is cut only by what it is placed in. */
  function cutBy(el, css, known) {
    let up = css.position === 'fixed' ? null : el.parentElement;
    if (css.position === 'absolute') while (up && getComputedStyle(up).position === 'static') up = up.parentElement;
    return shows(up, known);
  }
  /** One row for each thing seen: [x, y, w, h, kind, row it sits in, name, color, background, letter size, lines, letters, roundness, words, ref] */
  function sketch() {
    const rows = [], rowOf = new Map(), known = new Map();
    for (const el of [...document.body.querySelectorAll('*')].slice(0, 4000)) {
      if (rows.length >= MOST_ROWS) break;
      const inside = el.parentElement;
      rowOf.set(el, rowOf.has(inside) ? rowOf.get(inside) : -1);
      if (el.closest('svg') && el.localName !== 'svg') continue;
      const b = el.getBoundingClientRect();
      if (b.width < 2 || b.height < 2 || b.bottom <= 0 || b.top >= innerHeight || b.right <= 0 || b.left >= innerWidth) continue;
      const css = getComputedStyle(el);
      if (css.visibility !== 'visible' || Number(css.opacity) < 0.1) continue;
      const cut = cutBy(el, css, known), top = Math.max(b.top, cut[1]), bottom = Math.min(b.bottom, cut[3]);
      if (Math.min(b.right, cut[2]) - Math.max(b.left, cut[0]) < 2 || bottom - top < 2) continue;
      const own = [...el.childNodes].filter((n) => n.nodeType === 3 && n.data.trim());
      const background = css.backgroundImage !== 'none' ? paint(css.backgroundColor) || '888888' : paint(css.backgroundColor);
      const edge = parseFloat(css.borderTopWidth) > 0 && paint(css.borderTopColor);
      const press = /^(a|button|summary|select)$/.test(el.localName) || el.getAttribute('role') === 'button';
      const kind = press ? (css.display.startsWith('inline') && !background && !edge && el.textContent.trim().length > 3 ? 'link' : 'press') : /^(input|textarea)$/.test(el.localName) || el.isContentEditable ? 'type' : /^(img|svg|canvas|video)$/.test(el.localName) ? 'picture'
        : el.localName === 'iframe' ? 'frame' : background || edge ? 'box' : '';
      const add = (r, k, lines, said) => {
        const marked = el.closest('[data-private], [data-ref]'), open = !marked && (kept !== 'public' || el.closest('[data-public]'));
        rows.push([r.left, r.top, r.width, r.height].map(Math.round).concat(k, rowOf.get(el), nameOf(el), paint(css.color), k === 'text' ? '' : background || (edge ? 'edge' : ''),
          Math.round(parseFloat(css.fontSize)) || 0, lines, said.length, Math.round(Math.min(parseFloat(css.borderTopLeftRadius) || 0, 999)), open ? said.slice(0, 1000) : '', marked ? marked.getAttribute('data-ref') || '' : ''));
        return rows.length - 1;
      };
      if (kind) rowOf.set(el, add({ left: b.left, top, width: b.width, height: bottom - top }, kind, 0, kind === 'type' ? typed(el) : kind === 'picture' ? el.getAttribute('alt') || el.getAttribute('aria-label') || '' : ''));
      if (own.length && rows.length < MOST_ROWS) {
        const range = document.createRange();
        range.setStart(own[0], 0);
        range.setEnd(own[own.length - 1], own[own.length - 1].data.length);
        const lines = [];   // the text's lines, each as wide as its pieces together
        for (const q of range.getClientRects()) {
          const line = lines[lines.length - 1];
          if (q.width < 1) continue;
          if (line && Math.abs(line.top - q.top) < q.height / 2) { line.left = Math.min(line.left, q.left); line.right = Math.max(line.right, q.right); }
          else lines.push({ left: q.left, right: q.right, top: q.top, bottom: q.bottom });
        }
        const words = own.map((t) => t.data.trim()).join(' ').replace(/\s+/g, ' ');
        const inner = shows(el, known), short = css.textOverflow === 'ellipsis';
        // Lines scrolled out of sight are left out, and a line ending in "..." is as wide as it shows.
        const put = (part, words) => {
          const some = part.filter((l) => Math.min(l.bottom, inner[3]) - Math.max(l.top, inner[1]) > 2 && Math.min(l.right, inner[2]) - Math.max(l.left, inner[0]) > 2)
            .map((l) => ({ ...l, top: Math.max(l.top, inner[1]), bottom: Math.min(l.bottom, inner[3]), ...(short && { left: Math.max(l.left, inner[0]), right: Math.min(l.right, inner[2]) }) }));
          if (some.length) add(all(some), 'text', some.length, words);
        };
        const all = (some) => { const left = Math.min(...some.map((l) => l.left)), top = some[0].top; return { left, top, width: Math.max(...some.map((l) => l.right)) - left, height: some[some.length - 1].bottom - top }; };
        if (lines.length > 1 && lines[0].left - lines[1].left > 4) {
          // It starts midway through a line that something else began: that line is told apart from the rest.
          const wide = lines.reduce((n, l) => n + l.right - l.left, 0), near = Math.round((words.length * (lines[0].right - lines[0].left)) / wide);
          const at = [words.lastIndexOf(' ', near), words.indexOf(' ', near)].filter((n) => n > 0).sort((a, b) => Math.abs(a - near) - Math.abs(b - near))[0] || words.length;
          put(lines.slice(0, 1), words.slice(0, at));
          put(lines.slice(1), words.slice(at).trim());
        } else put(lines, words);
      }
    }
    const back = paint(getComputedStyle(document.body).backgroundColor) || paint(getComputedStyle(document.documentElement).backgroundColor);
    return { back, w: innerWidth, h: innerHeight, y: Math.round(scrollY), wide: document.documentElement.scrollWidth, tall: document.documentElement.scrollHeight, rows };
  }
  function later() {
    clearTimeout(timer);
    if (sketches >= MOST_SKETCHES) return;
    timer = setTimeout(() => { sketches += 1; draw(); }, 1200);
  }
  function draw() {
    at = scrollY;
    last = Date.now();
    try { post({ type: 'visit', sketch: sketch() }); } catch (_) { /* a page that can't be drawn is still a visit */ }
  }
  /* What an answer looks like as it comes: the window is drawn each time words are added in the three minutes after a click or the Enter key.
     These have their own number, since a visitor who looked around first had used up the others before asking (26 December 2026). */
  // The box keeps the keys pressed in it to itself, and says when something was asked.
  const ask = (e) => { if (e.type === 'wikiware-asked' || (e.isTrusted && (e.type === 'click' || e.key === 'Enter'))) asked = Date.now(); };
  ['click', 'keydown', 'wikiware-asked'].forEach((s) => window.addEventListener(s, ask, { capture: true, passive: true }));
  new MutationObserver((all) => {
    if (coming || arrivals >= MOST_ARRIVALS || Date.now() - asked > 180_000) return;
    if (!all.some((m) => [...m.addedNodes].some((n) => n.nodeType === 1 && !/^(script|style)$/.test(n.localName) && n.textContent.trim().length >= 12))) return;
    arrivals += 1;
    coming = setTimeout(() => { coming = null; draw(); }, Math.max(400, 1500 - (Date.now() - last)));
  }).observe(document.documentElement, { childList: true, subtree: true });
  function person(e) {
    if (!e.isTrusted) return;
    signs.forEach((s) => window.removeEventListener(s, person, true));
    post({ type: 'visit', person: true });
    later();
  }
  signs.forEach((s) => window.addEventListener(s, person, { capture: true, passive: true }));
  window.addEventListener('scroll', () => {
    clearTimeout(watchScroll.timer);
    watchScroll.timer = setTimeout(watchScroll, 250);
  }, { passive: true });
  function watchScroll() {
    const tall = document.documentElement.scrollHeight;
    post({ type: 'visit', scroll: Math.round(scrollY), seen: Math.min(4, Math.max(1, Math.ceil(((scrollY + innerHeight) / tall) * 4 - 0.05))) });
    if (at >= 0 && Math.abs(scrollY - at) > innerHeight * 0.8) later();
  }
  window.addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    // The thing itself, also inside a part with a shadow root, and where a link there leads: the address without what follows a ? or #.
    const path = e.composedPath().filter((n) => n instanceof Element), link = path.find((n) => n.localName === 'a' && /^https?:$/.test(n.protocol));
    const open = !path.some((n) => n.matches('[data-private], [data-ref]')) && (kept !== 'public' || path.some((n) => n.matches('[data-public]')));
    post({ type: 'visit', click: [Math.round(e.clientX), Math.round(e.clientY), path[0] ? nameOf(path[0]) : '', link && open ? (link.host + link.pathname).slice(0, 200) : ''] });
    later();
  }, { capture: true, passive: true });
  return later;   // to have this window drawn when the person is in another
}

/** Runs once, in the page that can reach the server. send(part, leaving) gets a small object now and then. */
function visitRecorder(send) {
  const MOST_STEPS = 150;
  const id = [...crypto.getRandomValues(new Uint8Array(10))].map((n) => n.toString(16).padStart(2, '0')).join('');   // of this visit, never kept in the browser
  const began = Date.now();
  // A tab that only comes back on screen is no visit: what it adds waits until the person does something in it again.
  let back = false;
  const acted = (e) => { if (e.isTrusted || e.type === 'wikiware-asked') back = false; };
  ['pointerdown', 'click', 'wheel', 'touchmove', 'keydown', 'wikiware-asked'].forEach((s) => window.addEventListener(s, acted, { capture: true, passive: true }));
  let here = false, first = true, since = document.visibilityState === 'visible' ? began : 0, steps = 0, due = null, part = {};
  const none = () => ({ seconds: 0, depth: 0, clicks: 0, undo: 0, reset: 0, steps: [], sketches: [] });
  part = none();
  const from = () => { try { const host = new URL(document.referrer).hostname; return host === location.hostname ? '' : host.slice(0, 80); } catch (_) { return ''; } };

  function flush(leaving) {
    clearTimeout(due);
    due = null;
    if (since) { part.seconds += Math.round((Date.now() - since) / 1000); since = leaving ? 0 : Date.now(); }
    if (!here || navigator.webdriver) return;   // no person yet, or a browser run by a program
    if (back && !first) return;
    if (!first && !part.seconds && !part.clicks && !part.steps.length && !part.sketches.length && !part.undo && !part.reset) return;
    if (leaving) part.sketches = [];   // a request sent while leaving may hold only 64 KB
    const start = first ? { first: true, view: { w: innerWidth, h: innerHeight, dpr: Math.round(devicePixelRatio * 100) / 100, touch: matchMedia('(pointer: coarse)').matches, dark: matchMedia('(prefers-color-scheme: dark)').matches, from: from() } } : { first: false };
    send({ id, ...start, ...part }, leaving);
    first = false;
    part = none();
  }
  const step = (...s) => { if (steps++ < MOST_STEPS) part.steps.push([Date.now() - began, ...s]); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { since = Date.now(); back = true; } else flush(true); });
  window.addEventListener('pagehide', () => flush(true));
  return {
    /** A message from visitWatch in the window called `where`. */
    take(where, m) {
      if (m.person) here = true;
      if (m.click || (where !== 'page' && Number.isInteger(m.scroll))) back = false;   // done in a frame, where the page can't see it
      if (Number.isInteger(m.scroll)) { part.depth = Math.max(part.depth, Number(m.seen) || 0); step('scroll', where, m.scroll); }
      if (Array.isArray(m.click)) { part.clicks += 1; step('click', where, ...m.click.slice(0, 4)); }
      if (m.sketch && part.sketches.length < 4) { part.sketches.push({ where, t: Date.now() - began, ...m.sketch }); if (!due) due = setTimeout(() => flush(false), 1500); }
    },
    /** Something this site has of its own: 'undo' or 'reset'. */
    count(what) { if (what === 'undo' || what === 'reset') part[what] += 1; },
  };
}

export { visitWatch, visitRecorder };
