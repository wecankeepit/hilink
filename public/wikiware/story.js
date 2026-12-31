/* eslint-disable */
/**
 * story.js: lets a reader trace each part of a page back to how it came to be. At first there is one faint question mark, beside the
 * wikiware box (the place with `control`). It shows and hides all the others, one beside each part that has a story. Each of those opens
 * a panel with the passages behind its part, oldest first, and what happened before, between and after them one press away.
 * server/story.js makes `story` out of the site's annotations.json: { places, passages }, and a note above them if the site has one.
 *
 *   const panel = storyPanel({ story, show: (place) => marks.show(place), closed: (place) => marks.focus(place) });
 *   const marks = storyMarks((m) => panel.take('page', m), story.places.map((p, i) => ({ ...p, id: i })));
 *
 * A page in a frame runs storyMarks there and passes each message up; `show` and `closed` then go down to it as the messages
 * { wikiware: 1, type: 'story-show' or 'story-focus', place }. Where the parts are in several documents, `marks` goes to each of them as
 * { wikiware: 1, type: 'story-marks', shown }, so that the one control reaches them all.
 *
 * Both stand apart from the page's own styles and are drawn outside its body, so that a visitor's changes to the page leave them alone:
 * the marks take their color from the part they belong to, and go where it goes. The page sets the panel's colors with --story-bg,
 * --story-ink, --story-soft, --story-edge and --story-link.
 */

/** Runs in the window with the parts. Complete in itself, since it is also sent into frames as text. */
function storyMarks(post, places) {
  const root = document.documentElement;
  const host = document.createElement('wikiware-story-marks');
  // As inline styles that nothing in the page can outrank.
  for (const [k, v] of Object.entries({ all: 'initial', display: 'block', position: 'absolute', left: '0', top: '0', width: '0', height: '0', 'z-index': '2147483646' })) host.style.setProperty(k, v, 'important');
  const inside = host.attachShadow({ mode: 'closed' });
  const HIT = matchMedia('(pointer: coarse)').matches ? 30 : 24, SEEN = 15, GAP = 5;
  inside.innerHTML = `<style>
    button { position: absolute; width: ${HIT}px; height: ${HIT}px; margin: 0; padding: 0; border: 0; background: none; cursor: help; display: grid; place-items: center; touch-action: manipulation; }
    button[hidden] { display: none; }
    b { display: block; border-radius: 50%; }
    span { display: block; box-sizing: border-box; width: ${SEEN}px; height: ${SEEN}px; border: 1px solid; border-radius: 50%; font: 10px/${SEEN - 2}px Arial, sans-serif; text-align: center; opacity: 0.5; transition: opacity 0.15s; }
    button:hover span, button:focus-visible span, button[aria-pressed=true] span { opacity: 1; }
    button:focus-visible { outline: 2px solid; outline-offset: -2px; border-radius: 50%; }
    i { position: absolute; box-sizing: border-box; border: 2px solid; border-radius: 6px; pointer-events: none; opacity: 0; animation: seen 1.8s ease-out; }
    @keyframes seen { 0%, 60% { opacity: 0.8; } 100% { opacity: 0; } }
    @media (prefers-reduced-motion: reduce) { span { transition: none; } }
    @media print { button, i { display: none; } }
  </style>`;

  const CONTROL_NAME = 'Question marks that tell how each part of this site came to be', CONTROL = ['Show how each part of this site came to be', 'Hide the question marks'];
  let shown = false;   // the marks other than the control
  const marks = places.map((place) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.hidden = true;
    const label = place.whole ? 'How this site came to be' : `How ${place.name} came to be`;
    button.title = place.control ? CONTROL[0] : label;
    button.setAttribute('aria-label', place.control ? CONTROL_NAME : label);
    if (place.control) button.setAttribute('aria-pressed', 'false');
    button.innerHTML = '<b><span aria-hidden="true">?</span></b>';
    button.addEventListener('click', () => { if (place.control) all(!shown); else post({ type: 'story', place: place.id }); });
    inside.append(button);
    return { place, button, was: '' };
  });
  const matching = (place) => { try { return [...document.querySelectorAll(place.at)]; } catch (_) { return []; } };
  /** Where a part's mark goes: beside the first of the elements that can be seen now, when a page has several for one part. */
  function find(place) {
    let first = null;
    for (const el of matching(place)) {
      const at = spot(el, place.side);
      if (at && !at.away) return { el, at };
      if (at && !first) first = { el, at };
    }
    return first || {};
  }

  /** Where a part's words end: right of the last line. Words that are hidden for now don't count. */
  function lastLine(el) {
    const range = document.createRange(), words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let last = null;
    while (words.nextNode()) {
      const node = words.currentNode;
      if (!node.data.trim() || getComputedStyle(node.parentElement).visibility !== 'visible') continue;
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) {
        if (r.width < 1 || r.height < 1) continue;
        const middle = r.top + r.height / 2, sameLine = last && middle > last.top && middle < last.bottom;
        if (last && (sameLine ? r.right <= last.right : middle < last.top)) continue;
        // Words on a ground of their own end where that ground ends.
        const block = node.parentElement, edge = block !== el && !shut(getComputedStyle(block).backgroundColor) ? block.getBoundingClientRect().right : 0;
        last = { top: r.top, bottom: r.bottom, height: r.height, right: Math.max(r.right, edge) };
      }
    }
    return last;
  }
  const shut = (c) => /^rgba\(.*, 0\)$|^transparent$/.test(c);

  /** The place for a mark, in the window: its middle, whether it moves with the page, and the ground it needs where it sits on a line. `away` when the part is scrolled away or lies under something, null when it can't be seen at all. */
  function spot(el, side) {
    const box = el.getBoundingClientRect(), css = getComputedStyle(el);
    if (box.width < 2 || box.height < 2 || css.visibility !== 'visible' || box.right <= 0 || box.left >= root.clientWidth) return null;
    let wide = root.clientWidth, room = Infinity;
    for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
      const s = getComputedStyle(up), right = up.getBoundingClientRect().right;
      if (parseFloat(s.borderRightWidth) || !shut(s.backgroundColor)) room = Math.min(room, right - box.right);
      // A panel's mark stays inside the panel.
      if (s.position === 'fixed') { wide = Math.min(wide, right); break; }
    }
    const half = SEEN / 2;
    let x, y, own = Math.max(box.right - 4, box.left + box.width / 2);   // `own`: a point of the part itself, at the mark's height
    if (side === 'before') [x, y, own] = [box.left - GAP - half, box.top + box.height / 2, Math.min(box.left + 4, box.left + box.width / 2)];
    else if (side === 'after') {
      const line = lastLine(el) || box;
      [x, y, own] = [line.right + GAP + half, line.top + line.height / 2, line.right - 2];
    } else {
      [x, y] = [box.right + GAP + half, box.top + Math.min(box.height / 2, 12)];
      if (room > SEEN && room < SEEN + GAP * 2) x = box.right + room / 2;   // in the middle of a card's narrow edge, not across its line
    }
    const top = document.elementsFromPoint(own, y).find((e) => e !== host);
    if (top && !top.contains(el) && !el.contains(top)) return { away: true };
    // A narrow margin is enough. With none, the mark sits on the part's upper right corner.
    if (side !== 'before' && x + half > wide - 1 && wide - 1 - half * 2 >= box.right - 2) x = wide - 1 - half;
    const corner = x + half > wide - 1 || x - half < 1;
    if (corner) [x, y] = [Math.min(box.right - half - 4, wide - 1 - half), Math.max(box.top, half + 1)];
    let fixed = false, ground = '';
    for (let up = el; up; up = up.parentElement) {
      const s = getComputedStyle(up);
      if (!ground && !shut(s.backgroundColor)) ground = s.backgroundColor;
      if (s.position === 'fixed') { fixed = true; break; }
      if (up === el || up === document.body || up === root || s.overflowY === 'visible') continue;
      const b = up.getBoundingClientRect();
      if (y < b.top || y > b.bottom) return { away: true };   // scrolled out of a part that scrolls by itself
    }
    const beside = corner || side === 'after' || !el.parentElement ? el : el.parentElement;
    return { x, y, fixed, color: legible(getComputedStyle(beside).color, beside), ground: corner ? ground || 'Canvas' : '' };
  }

  // A visitor's change may give the page a ground that the letters' own color can't be read on.
  function legible(color, el) {
    const parts = (c) => (/^rgba?\(/.test(c) ? c.match(/[\d.]+/g).map(Number) : null), light = (n) => n && n[0] * 0.3 + n[1] * 0.59 + n[2] * 0.11;
    const clear = (s) => s.backgroundImage === 'none' && (parts(s.backgroundColor) || [])[3] < 0.5;
    let up = el;
    // The place beside the wikiware box lies within the box, so its ground is the box's.
    while (up && clear(getComputedStyle(up))) up = up.assignedSlot || up.parentElement || up.getRootNode().host;
    const under = up && getComputedStyle(up);
    const at = !under ? 255 : under.backgroundImage === 'none' ? light(parts(under.backgroundColor)) : null, ink = light(parts(color));
    return at == null || ink == null || Math.abs(at - ink) > 70 ? color : at > 128 ? '#111' : '#fff';
  }

  let there = null, due = false;
  function draw() {
    due = false;
    if (host.parentNode !== root) root.append(host);
    const zero = host.getBoundingClientRect(), found = [];
    for (const m of marks) {
      if (!shown && !m.place.control) { m.button.hidden = true; continue; }
      const { at } = find(m.place);
      // The control and the mark for the whole story stay, in the corner, when a visitor's change took their part away. A box that is folded away takes the control along.
      const lost = m.place.control ? !matching(m.place).length : m.place.whole;
      const s = at || (lost && m.place.corner !== false ? { x: root.clientWidth - 16, y: 16, fixed: true, color: getComputedStyle(document.body || root).color, ground: '' } : null);
      if (at) found.push(m.place.id);
      m.button.hidden = !s || Boolean(s.away);
      if (m.button.hidden) continue;
      // At the window's edge the part to press moves inward and the sign stays, so that the page grows no wider.
      const edge = Math.max(0, s.x + HIT / 2 - root.clientWidth);
      const left = s.x - edge - HIT / 2 - (s.fixed ? 0 : zero.left), top = s.y - HIT / 2 - (s.fixed ? 0 : zero.top);
      const now = [s.fixed, left.toFixed(1), top.toFixed(1), edge, s.color, s.ground].join();
      if (now === m.was) continue;
      m.was = now;
      Object.assign(m.button.style, { position: s.fixed ? 'fixed' : 'absolute', left: `${left}px`, top: `${top}px`, color: s.color });
      Object.assign(m.button.firstChild.style, { background: s.ground, transform: edge ? `translateX(${edge}px)` : '' });
    }
    if (there !== `${shown} ${found}`) { there = `${shown} ${found}`; post({ type: 'story-places', there: found, shown }); }
  }
  /** At the next frame, once for however much changed. A fault here is never the page's fault, so it is kept from the page's own reports. */
  const soon = () => { if (!due) { due = true; requestAnimationFrame(() => { try { draw(); } catch (err) { console.warn('[story]', err); } }); } };
  let settled = null;
  const change = () => { soon(); clearTimeout(settled); settled = setTimeout(soon, 450); };   // and again when colors have finished fading

  /** Shows or hides every mark but the control. `told`: by the page around, which then knows already. */
  function all(on, told = false) {
    if (on === shown) return;
    shown = on;
    for (const m of marks) if (m.place.control) { m.button.setAttribute('aria-pressed', String(on)); m.button.title = CONTROL[on ? 1 : 0]; }
    draw();
    if (!told) post({ type: 'story-marks', shown });
  }

  const markOf = (id) => marks.find((m) => m.place.id === id);
  function show(id) {
    const m = markOf(id), { el } = m ? find(m.place) : {};
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    const b = el.getBoundingClientRect(), zero = host.getBoundingClientRect(), ring = document.createElement('i');
    Object.assign(ring.style, { left: `${b.left - 4 - zero.left}px`, top: `${b.top - 4 - zero.top}px`, width: `${b.width + 8}px`, height: `${b.height + 8}px`, color: getComputedStyle(el).color });
    ring.addEventListener('animationend', () => ring.remove());
    inside.append(ring);
  }
  function focus(id) { draw(); const m = markOf(id); if (m && !m.button.hidden) m.button.focus({ preventScroll: true }); }

  function start() {
    root.append(host);
    draw();
    // childList of the root too: a page that rewrites itself gets the marks back.
    new MutationObserver(change).observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    new ResizeObserver(soon).observe(document.body);
    window.addEventListener('resize', change);
    window.addEventListener('load', change);
    window.addEventListener('scroll', soon, { capture: true, passive: true });
    // A window that opens or closes within a shadow root changes nothing that can be observed from here.
    for (const type of ['click', 'keyup']) window.addEventListener(type, change, { capture: true, passive: true });
    window.addEventListener('message', (e) => {
      const m = e.data;
      if (!m || m.wikiware !== 1 || (e.source !== parent && e.source !== parent.parent)) return;
      if (m.type === 'story-show') show(m.place);
      if (m.type === 'story-focus') focus(m.place);
      if (m.type === 'story-marks') all(Boolean(m.shown), true);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  return { show, focus, all };
}

/**
 * The panel. `show(place)` points at a part on the page, `closed(place)` gives the focus back to the mark it was opened from, `size(px)` says how
 * much of the window's right side it takes (0 when closed, and on a narrow screen, where it lies over the lower part), `marks(shown)` passes on
 * whether the marks are shown, for parts in several documents, and `code(path)` gives the address of a published file.
 */
function storyPanel({ story, show = () => {}, closed = () => {}, size = () => {}, marks = () => {}, code = (path) => `source/${path}.txt` }) {
  const { places, passages, note = '' } = story;
  const host = document.createElement('wikiware-story');
  const root = host.attachShadow({ mode: 'open' });
  const narrow = matchMedia('(max-width: 767px)');
  root.innerHTML = `<style>
    aside { position: fixed; z-index: 2147483647; top: 0; right: 0; bottom: 0; width: min(380px, 40vw); box-sizing: border-box; display: flex; flex-direction: column; outline: none;
      background: var(--story-bg, #fff); color: var(--story-ink, #111); border-left: 1px solid var(--story-edge, #ddd); font: 15px/1.55 Arial, sans-serif; }
    aside[hidden] { display: none; }
    header { flex: none; display: flex; align-items: center; justify-content: space-between; padding: 6px 6px 2px 20px; font-size: 13px; color: var(--story-soft, #666); }
    .body { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 4px 20px 28px; overflow-wrap: break-word; }
    p { margin: 0; white-space: pre-line; }
    .note, .only { margin: 0 0 18px; font-size: 13px; color: var(--story-soft, #666); }
    .only button { color: var(--story-link, #1155cc); text-decoration: underline; min-height: 24px; text-align: left; }
    .passage { margin: 0 0 18px; outline: none; }
    .passage.around p { color: var(--story-soft, #666); }
    button { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; }
    button:focus-visible, a:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; border-radius: 3px; }
    .close { width: 40px; height: 40px; font-size: 21px; line-height: 1; border-radius: 50%; }
    .more, .links { font-size: 13px; color: var(--story-link, #1155cc); }
    .more { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 28px; margin: 0 0 18px; }
    .more::before, .more::after { content: ''; flex: 1; border-top: 1px solid var(--story-edge, #ddd); }
    .links { display: flex; flex-wrap: wrap; gap: 2px 16px; margin-top: 4px; }
    .links a, .links button { min-height: 24px; line-height: 24px; color: inherit; text-decoration: underline; overflow-wrap: anywhere; text-align: left; }
    @media (max-width: 767px) { aside { top: auto; left: 0; width: auto; height: 60vh; height: 60dvh; border-left: 0; border-top: 1px solid var(--story-edge, #ddd); border-radius: 14px 14px 0 0; box-shadow: 0 -8px 30px rgba(0, 0, 0, 0.18); } }
    @media print { aside { display: none; } }
  </style>
  <aside role="dialog" aria-labelledby="title" tabindex="-1" hidden>
    <header><span id="title"></span><button type="button" class="close" aria-label="Close">\u00d7</button></header>
    <div class="body"></div>
  </aside>`;
  const [aside, body, title] = ['aside', '.body', '#title'].map((s) => root.querySelector(s));
  const seen = new Map();   // document → the places that can be seen in it now
  let from = null, opener = null, marked = false, own = new Set(), open = new Set(), listed = false;

  const make = (tag, props, ...kids) => { const el = Object.assign(document.createElement(tag), props); el.append(...kids); return el; };
  const canSee = (id) => [...seen.values()].some((list) => list.includes(id));

  function passage(i) {
    const { text, at, code: files = [] } = passages[i];
    const links = [];
    for (const id of at) if (id !== from && places[id].at) {
      const go = make('button', { type: 'button', textContent: `Show ${places[id].name}`, onclick: () => show(id) });
      go.dataset.place = id;
      links.push(go);
    }
    for (const path of files) links.push(make('a', { href: code(path), target: '_blank', rel: 'noopener', textContent: path.split('/').pop(), title: path }));
    const el = make('div', { className: `passage${own.has(i) ? '' : ' around'}`, tabIndex: -1 }, make('p', { textContent: text }));
    if (links.length) el.append(make('div', { className: 'links' }, ...links));
    return el;
  }
  /** The passages that are open, always in the order they happened, and a line to press wherever some are left out. */
  function draw(focusOn = -1) {
    const rows = [];
    for (let i = 0; i < passages.length; i += 1) {
      if (open.has(i)) { const el = passage(i); el.dataset.n = i; rows.push(el); continue; }
      const start = i;
      while (i + 1 < passages.length && !open.has(i + 1)) i += 1;
      const run = Array.from({ length: i - start + 1 }, (_, k) => start + k);
      rows.push(make('button', { type: 'button', className: 'more', textContent: start === 0 ? 'What came before' : i === passages.length - 1 ? 'What came after' : '\u2026', title: 'Show what happened here',
        ariaLabel: start === 0 || i === passages.length - 1 ? null : 'What came in between',
        onclick: () => { run.forEach((n) => open.add(n)); draw(start); } }));
    }
    // The whole story also leads to the parts that have no question mark of their own, or none that can be seen now. Every other view leads to the whole.
    const unseen = places.map((p, id) => ({ ...p, id })).filter((p) => !p.whole && (p.control || !canSee(p.id)) && passages.some((q) => q.at.includes(p.id)));
    if (places[from].whole && unseen.length) {
      const only = make('div', { className: 'only' });
      const list = () => only.replaceChildren('Or read only about ', ...unseen.flatMap((p, k) => [
        k === 0 ? '' : k === unseen.length - 1 ? ' or ' : ', ', make('button', { type: 'button', textContent: p.name, onclick: () => openAt(p.id) })]), '.');
      // A long list waits until it is asked for.
      if (unseen.length > 6 && !listed) only.append(make('button', { type: 'button', textContent: 'Or read only about one part', onclick: () => { listed = true; list(); only.querySelector('button').focus({ preventScroll: true }); } }));
      else list();
      rows.unshift(only);
    }
    const whole = places.findIndex((p) => p.whole);
    if (!places[from].whole && whole >= 0) rows.unshift(make('div', { className: 'only' }, make('button', { type: 'button', textContent: 'The whole story', onclick: () => openAt(whole) })));
    if (note) rows.unshift(make('p', { className: 'note', textContent: note }));
    const top = body.scrollTop;
    body.replaceChildren(...rows);
    body.scrollTop = top;
    reach();
    const next = focusOn >= 0 && body.querySelector(`[data-n="${focusOn}"]`);
    if (next) next.focus({ preventScroll: true });
  }
  /** Only parts that can be seen now can be shown. */
  function reach() { for (const b of body.querySelectorAll('[data-place]')) b.hidden = !canSee(Number(b.dataset.place)); }
  const room = () => size(aside.hidden || narrow.matches ? 0 : aside.offsetWidth);

  function openAt(id) {
    const place = places[id];
    if (!place) return;
    from = id;
    listed = false;
    if (place.at) opener = id;
    const all = passages.map((_, i) => i), about = all.filter((i) => passages[i].at.includes(id));
    own = new Set(place.whole || !about.length ? all : about);
    open = new Set(own);
    title.textContent = place.whole ? 'How this site came to be' : `How ${place.name} came to be`;
    if (aside.hidden) document.documentElement.append(host);   // last, so that it lies over whatever else floats there
    aside.hidden = false;
    host.setAttribute('open', '');   // the marks look again at what lies under the panel
    draw();
    body.scrollTop = 0;
    room();
    aside.focus({ preventScroll: true });
  }
  function close() {
    if (aside.hidden) return;
    aside.hidden = true;
    host.removeAttribute('open');
    room();
    closed(opener);
  }
  root.querySelector('.close').addEventListener('click', close);
  // What is pressed in here is not the page's business.
  for (const type of ['keydown', 'keyup', 'keypress']) aside.addEventListener(type, (e) => { e.stopPropagation(); if (type === 'keydown' && e.key === 'Escape') close(); });
  window.addEventListener('resize', room);

  return {
    open: openAt, close, host,
    /** A message of storyMarks, from the document it runs in. */
    take(where, m) {
      if (m.type === 'story' && Number.isInteger(m.place)) { if (!aside.hidden && from === m.place) close(); else openAt(m.place); }
      if (m.type === 'story-marks') { marked = Boolean(m.shown); marks(marked); if (!marked) close(); }
      if (m.type === 'story-places' && Array.isArray(m.there)) {
        seen.set(where, m.there.filter(Number.isInteger));
        reach();
        if (Boolean(m.shown) !== marked) marks(marked);   // a document that was opened since
      }
    },
  };
}

export { storyMarks, storyPanel };
