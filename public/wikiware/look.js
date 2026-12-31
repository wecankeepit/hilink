/* eslint-disable */
/**
 * look.js: a visitor's own look for a page. What a change may hold, whether it broke what must stay, and what a model is
 * told about the page. A change is style rules only, never code: they are read the way the browser reads them, and only plain
 * changes of looks are kept. The model is told the same in words (turn.js, CSS). Change the two together.
 */
const CONTROLS = 'a[href],button,input,select,textarea,summary,[role=button],[contenteditable=true]';
// What a change may set. A list of what is allowed, because a list of what is not can never be complete. Nothing here takes a
// part out of its place, lays it over another, makes it see-through or loads anything.
const ALLOWED = /^(color|background(-color|-image|-size|-position|-repeat)?|border(-(top|right|bottom|left|block|inline))?(-(color|style|width))?|border(-(top|bottom)-(left|right))?-radius|border-collapse|outline(-color|-style|-width|-offset)?|box-shadow|text-shadow|font-(size|family|weight|style|stretch|variant|variant-numeric)|line-height|letter-spacing|word-spacing|text-(align|transform|decoration|decoration-color|decoration-line|decoration-style|decoration-thickness|underline-offset|overflow|wrap)|white-space|word-break|overflow-wrap|hyphens|(margin|padding)(-(top|right|bottom|left|block|inline)(-(start|end))?)?|(row-|column-)?gap|display|order|flex(-(direction|wrap|flow|grow|shrink|basis))?|(justify|align|place)-(content|items|self)|grid-template-columns|grid-auto-flow|(min-|max-)?width|(min-|max-)?height|object-fit|aspect-ratio|accent-color|caret-color|fill|stroke|stroke-width|color-scheme|scrollbar-(color|width)|list-style-type)$/;
const FUNCTIONS = /^(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark|(repeating-)?(linear|radial|conic)-gradient|calc|min|max|clamp|var|minmax|repeat|fit-content|)$/i;
const PSEUDO = /^(root|not|is|where|(first|last|only)-child|(first|last|only)-of-type|nth-(last-)?(child|of-type)|disabled|enabled|placeholder|marker|before|after|first-line|first-letter)$/;
const DISPLAY = /^(none|block|inline|inline-block|flex|inline-flex|grid|inline-grid|flow-root|list-item)$/;
const PICTURES = ':is(img,video,canvas,svg,textarea)';   // the only parts a height may be set for: in others the content would run over what follows
const px = (value) => { const m = /^(\d*\.?\d+)(px|r?em|%|)$/.exec(value); return m ? m[1] * { px: 1, em: 16, rem: 16, '%': 0.16, '': 1 }[m[2]] : NaN; };
const between = (value, least, most) => /^var\(--[\w-]+\)$/.test(value) || (px(value) >= least && px(value) <= most);

const pen = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d', { willReadFrequently: true });
const inks = new Map();
/** A color as [red, green, blue, alpha], 0 to 255, or null for one that only the page can tell, such as var(). */
function inkOf(color) {
  if (!inks.has(color)) {
    if (/var\(|currentcolor/i.test(color) || !CSS.supports('color', color)) return null;
    pen.canvas.width = pen.canvas.height = 1;   // clears it too
    pen.fillStyle = color; pen.fillRect(0, 0, 1, 1);
    inks.set(color, [...pen.getImageData(0, 0, 1, 1).data]);
  }
  return inks.get(color);
}

/** Whether a value is plain: it holds nothing that could end the rule early, start a comment or load something. */
function plain(value) {
  if (!/^[\w\s#%.,()+*/'"-]*$/.test(value) || value.includes('/*')) return false;
  const bare = value.replace(/"[\w\s.-]*"|'[\w\s.-]*'/g, 'x');
  if (/['"]/.test(bare)) return false;
  let depth = 0;
  for (const c of bare) { if (c === '(') depth += 1; if (c === ')') depth -= 1; if (depth < 0) return false; }
  return depth === 0 && [...bare.matchAll(/([\w-]*)\(/g)].every(([, name]) => FUNCTIONS.test(name));
}

/** Whether every length in a value is at most `most` pixels, either way from zero. */
const thin = (value, most) => !/(calc|min|max|clamp|var)\(/.test(value) && value.replace(/\w+\([^()]*\)|#\w+/g, '').split(/\s+/).filter((n) => /\d/.test(n)).every((n) => between(n.replace(/^-/, ''), 0, most));

function mayset(prop, value) {
  if (!plain(value)) return false;
  // A page's own named colors, also as the three bare numbers some pages keep. Other named values could move things.
  if (prop.startsWith('--')) return /^--[\w-]+$/.test(prop) && !prop.startsWith('--tw-') && (CSS.supports('color', value) || /^[\d.]+(deg)?,?\s+[\d.]+%,?\s+[\d.]+%$/.test(value));
  if (!ALLOWED.test(prop) || !CSS.supports(prop, value)) return false;
  const numbers = value.match(/-?\d*\.?\d+[a-z%]*/gi) || [];
  switch (prop) {
    case 'color': { const ink = inkOf(value); return !ink || ink[3] >= 128; }
    case 'display': return DISPLAY.test(value);
    case 'font-family': return !/dings|symbol/i.test(value);
    case 'font-size': {
      const steps = /^clamp\(([^(),]+),[^,]+,([^(),]+)\)$/.exec(value);
      return steps ? between(steps[1].trim(), 9, 96) && between(steps[2].trim(), 9, 96) : /^[a-z-]+$/.test(value) || between(value, 9, 96);
    }
    case 'line-height': return value === 'normal' || (/[a-z]/.test(value) ? between(value, 10, 160) : /%$/.test(value) ? parseFloat(value) >= 90 : between(value, 0.9, 4));
    case 'letter-spacing': case 'word-spacing': return value === 'normal' || between(value.replace(/^-(?=0?\.\d|1px)/, ''), 0, 20);
    // Paint outside of a part's own place: no further than its near surroundings.
    case 'box-shadow': case 'text-shadow': return !/(calc|min|max|clamp|var)\(/.test(value) && value.replace(/\w+\([^()]*\)|#\w+/g, '').split(/[\s,]+/).filter((n) => /\d/.test(n)).every((n) => between(n.replace(/^-/, ''), 0, 48));
    // An outline is drawn over what is next to a part, and a line through or under words passes down into every part inside:
    // thick ones in the color of what lies behind paint the words out.
    case 'outline': case 'outline-width': case 'outline-offset': return thin(value, 4);
    case 'text-decoration': case 'text-decoration-thickness': return thin(value, 3);
    case 'text-underline-offset': return thin(value, 12);
    case 'width': case 'max-width': case 'min-width': case 'min-height':
      return !/calc|\bmin\(|\bmax\(|clamp/.test(value) && numbers.every((n) => parseFloat(n) >= (/%|v[wh]|[a-z]*em$|ch$/.test(n) ? 2 : 24)) && !/v(h|max|min)$/.test(value);
    default: return !(/^margin/.test(prop) && (/calc|clamp|\bmin\(|\bmax\(/.test(value) || numbers.some((n) => n.startsWith('-'))));
  }
}

function declarations(style) {
  // Read from the text and not one by one: a shorthand holding var() lists its parts without their values.
  const text = style.cssText;
  const found = text.match(/(?:"[^"]*"|'[^']*'|[^;"'])+/g) || [];
  // `all` comes back as every property there is: only what the rule sets besides is meant.
  const flood = found.length > 200;
  return found.flatMap((line) => {
    const colon = line.indexOf(':');
    const value = line.slice(colon + 1).replace(/!\s*important/gi, '').trim();
    return colon > 0 && value && !(flood && /^(unset|initial|inherit|revert)/.test(value)) ? [[line.slice(0, colon).trim(), value]] : [];
  });
}

/** A selector list as its selectors, each cut before a pseudo-element, or null when it holds more than names and places. */
function selectors(text) {
  const bare = text.replace(/\\[0-9a-f]{1,6}\s?|\\[^\n]/gi, 'x').replace(/\[(data-[\w-]+|aria-[\w-]+|role|type|class|id|lang|dir)([*^$~|]?="[\w\s./:-]*")?( i)?\]/g, '');
  if (!/^[\w\s.#>+~*,:()\u00a0-\uffff-]*$/.test(bare)) return null;
  if (![...bare.matchAll(/:([\w-]*)/g)].every(([, name]) => !name || PSEUDO.test(name))) return null;
  const parts = [];
  let depth = 0, from = 0, cut = -1;
  const end = (at) => { const stop = cut < 0 ? at : cut; parts.push([text.slice(from, stop).trim(), text.slice(stop, at).trim()]); from = at + 1; cut = -1; };
  for (let i = 0, quoted = false; i < text.length; i += 1) {
    const c = text[i];
    if (c === '\\') i += 1;
    else if (c === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (c === '(' || c === '[') depth += 1;
    else if (c === ')' || c === ']') depth -= 1;
    else if (!depth && c === ',') end(i);
    else if (!depth && c === ':' && text[i + 1] === ':' && cut < 0) { cut = i; i += 1; }
  }
  end(text.length);
  return parts;
}

/**
 * The rules that may be worn, each strong enough to win, and the start of each that may not. Its own answer comes out the same
 * when it is read again, so that is what a site keeps. What goes on the page is made from it with `protect`, the selectors
 * of what must stay: no rule reaches those parts or anything in them, also when they show up later or in another window
 * size, the page as a whole can't be hidden, and a height is set for pictures and text fields only.
 */
function safeRules(text, { protect = null } = {}) {
  const refused = [];
  const refuse = (what) => { refused.push(what.slice(0, 60)); return ''; };
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(String(text || '').slice(0, 20000));
  const spared = protect && protect.length ? `:not(:where(${protect.map((s) => `${s},${s} *`).join(',')}))` : '';
  const ruleOf = (parts, kept) => (kept.length ? `${parts.join(',')}{${kept.map(([p, v]) => `${p}:${v} !important`).join(';')}}` : '');
  const walk = (rules) => [...rules].map((rule) => {
    if (rule instanceof CSSMediaRule) {
      if (!/^[\w\s().,:<>=-]*$/.test(rule.conditionText)) return refuse(rule.cssText);
      const inner = walk(rule.cssRules);
      return inner.trim() && `@media ${rule.conditionText}{${inner}}`;
    }
    const parts = rule instanceof CSSStyleRule && !(rule.cssRules && rule.cssRules.length) && selectors(rule.selectorText);
    if (!parts || rule.style.cssText.includes('/*')) return refuse(rule.cssText);
    const kept = declarations(rule.style).filter(([prop, value]) => mayset(prop, value) || refuse(`${prop}: ${value}`));
    if (!protect) return ruleOf([rule.selectorText], kept);
    if (spared) {
      const hit = [...document.querySelectorAll(parts.map(([s]) => s || '*').join(','))];
      if (hit.length && !hit.some((el) => el.matches(`*${spared}`))) return refuse(`${rule.selectorText} has to stay`);
    }
    const on = (more) => parts.map(([s, pseudo]) => `${/[\s>+~]$/.test(s) || !s ? `${s}*` : s}${more}${spared}${pseudo}`);
    const tall = (p) => p === 'height' || p === 'max-height';
    return [ruleOf(on(''), kept.filter(([p]) => p !== 'display' && !tall(p))), ruleOf(on(':not(html,body)'), kept.filter(([p]) => p === 'display')),
      ruleOf(on(PICTURES), kept.filter(([p]) => tall(p)))].filter(Boolean).join('\n');
  }).filter(Boolean).join('\n');
  return { css: walk(sheet.cssRules).trim(), refused };
}

/**
 * One element as a model is told of it: tag, classes, size, letter size and colors. `words` says which words go along:
 * 'controls' only those on buttons and links (the default), 'public' only inside data-public, 'all' whatever the page shows.
 * What is marked as someone's own (data-private, data-ref) never has any.
 */
function lineOf(el, words = 'controls', most = 60) {
  const box = el.getBoundingClientRect(), style = getComputedStyle(el);
  const names = (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 14).join('.');
  // A control in, or around, a part marked as someone's own is told without any words: its title can repeat them.
  const own = el.closest('[data-ref],[data-private]') || el.querySelector('[data-ref],[data-private]');
  const control = el.matches(CONTROLS);
  let said = '';
  if (!own && words === 'all') said = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data.trim()).join(' ').trim().slice(0, most);
  if (!own && !said && control && (words !== 'public' || el.closest('[data-public]'))) said = (el.title || el.getAttribute('aria-label') || (el.matches('a,button') ? el.textContent : '') || '').trim().slice(0, 40);
  const back = /, 0\)$/.test(style.backgroundColor) ? '' : ` on ${style.backgroundColor}`;
  return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${names ? `.${names}` : ''} ${Math.round(box.width)}x${Math.round(box.height)} ${style.fontSize} ${style.color}${back}${said ? ` "${said}"` : ''}`;
}

/**
 * An outline of what the page shows. `host` is left out; what matches `closed` is named and not opened, for parts that
 * repeat others or hold what visitors wrote. `theme`: what the page looks like now, dark or light.
 */
function outline({ host = null, words, closed = '', theme = '' } = {}) {
  const lines = [];
  const walk = (el, depth) => {
    if (el === host || el.tagName === 'WIKIWARE-ANSWERS' || lines.length > 260 || depth > 22 || /^(SCRIPT|STYLE|NOSCRIPT|IFRAME|svg|path)$/.test(el.tagName)) return;
    const { width, height } = el.getBoundingClientRect();
    if (!width || !height) return;
    const line = ' '.repeat(depth) + lineOf(el, words);
    if (lines[lines.length - 1] !== line) lines.push(line);
    if (closed && el.matches(closed)) return;
    for (const child of el.children) walk(child, depth + 1);
  };
  const root = document.documentElement;
  lines.push(`window ${innerWidth}x${innerHeight}, html${root.dataset.theme ? ` data-theme="${root.dataset.theme}"` : ''}${root.className ? ` class="${root.className}"` : ''}${theme ? `, showing its ${theme} look now` : ''}`);
  walk(document.body, 0);
  return lines.join('\n').slice(0, 24000);
}

/** What is behind a part's letters: the part that has it, and its colors, more than one for a gradient. */
function groundOf(el) {
  for (let up = el; up; up = up.parentElement) {
    const { backgroundColor, backgroundImage } = getComputedStyle(up);
    const colors = [...(backgroundImage.match(/[\w-]+\([^()]*\)/g) || []), backgroundColor].map((c) => inkOf(c)).filter((c) => c && c[3] > 127);
    if (colors.length) return { from: up, colors };
  }
  return { from: null, colors: [[255, 255, 255]] };
}
/** How far an ink stands out from each of these colors, at the least: 1 (not at all) to 21. */
function apart(ink, colors) {
  const light = ([r, g, b]) => [r, g, b].reduce((sum, c, i) => sum + [0.2126, 0.7152, 0.0722][i] * ((c / 255 + 0.055) / 1.055) ** 2.4, 0);
  return Math.min(...colors.map((c) => { const [a, b] = [light(c), light(ink)]; return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); }));
}
/** How far a part's letters stand out from what is behind them, 1 (not at all) to 21. */
function contrastOf(el) {
  const ink = inkOf(getComputedStyle(el).color);
  if (!ink) return 21;
  return ink[3] < 77 ? 1 : apart(ink, groundOf(el).colors);
}

/** Every part with words of its own that can be seen, every icon in the color of the letters around it, and how far they stand out. `host` is left out. */
function wordsOf(host = null) {
  const found = new Map(), walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node && found.size < 1500; node = walk.nextNode()) {
    const el = node.parentElement;
    if (!node.data.trim() || !el || found.has(el) || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName) || (host && host.contains(el)) || !el.getClientRects().length) continue;
    found.set(el, contrastOf(el));
  }
  for (const icon of [...document.querySelectorAll('svg')].slice(0, 300)) {
    if ((host && host.contains(icon)) || !icon.getClientRects().length) continue;
    const { color } = getComputedStyle(icon);
    if ([icon, ...icon.querySelectorAll('*')].slice(0, 20).some((s) => { const { stroke, fill } = getComputedStyle(s); return stroke === color || (fill === color && fill !== 'rgb(0, 0, 0)'); })) found.set(icon, contrastOf(icon));
  }
  return found;
}
/** The exact place of a part, where others share its name. */
function place(el) {
  const steps = [];
  for (let up = el; up && up !== document.body; up = up.parentElement) {
    if (up.id) { steps.unshift(`#${CSS.escape(up.id)}`); break; }
    steps.unshift(`${up.tagName.toLowerCase()}:nth-child(${[...up.parentElement.children].indexOf(up) + 1})`);
  }
  return steps.join('>');
}
/** The same CSS, its rules about `el` or what is in it kept to that one part: a page often gives many parts one name. */
function narrow(css, el) {
  const sheet = new CSSStyleSheet(), at = place(el);
  sheet.replaceSync(css);
  const walk = (rules) => { for (const rule of rules) {
    if (!rule.selectorText) { if (rule.cssRules) walk(rule.cssRules); continue; }
    const parts = selectors(rule.selectorText);
    if (!parts) continue;
    rule.selectorText = parts.map(([s, pseudo]) => {
      const all = [...document.querySelectorAll(s || '*')], here = all.filter((e) => el.contains(e));
      return `${s}${here.length && here.length < all.length ? `:is(${at},${at} *)` : ''}${pseudo}` || '*';
    }).join(',');
  } };
  walk(sheet.cssRules);
  return [...sheet.cssRules].map((rule) => rule.cssText).join('\n');
}
/** The one part whose words, all of them, are in what was asked ("make Open source snapshot larger"), or null when none is, or several are. What is in `closed` repeats others and doesn't count. */
function meant(asked, host = null, closed = '') {
  const plain = (t) => ` ${t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `, wish = plain(asked);
  const quoted = [...asked.matchAll(/["\u201c\u2018']([^"\u201d\u2019']{2,80})["\u201d\u2019']/g)].map((m) => plain(m[1]));
  const named = new Map();
  for (const el of wordsOf(host).keys()) {
    if (closed && el.closest(closed)) continue;
    const words = plain(el.textContent);
    if (words.length < 5 || words.length > 90 || !(quoted.includes(words) || (/\S \S/.test(words) && wish.includes(words)))) continue;
    named.set(words, [...(named.get(words) || []), el]);
  }
  const [first, second] = [...named].sort(([x], [y]) => y.length - x.length);
  return first && first[1].length === 1 && (!second || first[0].includes(second[0])) ? first[1][0] : null;
}
/** Other parts with words of their own that this CSS names besides `el`, what is around it, what is in it, and what is in `closed`. */
function besides(css, el, host = null, closed = '') {
  const sheet = new CSSStyleSheet(), seen = [...wordsOf(host).keys()].filter((e) => !closed || !e.closest(closed)), found = new Set();
  sheet.replaceSync(css);
  const walk = (rules) => { for (const rule of rules) {
    if (!rule.selectorText) { if (rule.cssRules) walk(rule.cssRules); continue; }
    for (const [s] of selectors(rule.selectorText) || []) for (const e of seen) if (e.matches(s || '*') && !e.contains(el) && !el.contains(e)) found.add(e);
  } };
  walk(sheet.cssRules);
  return [...found];
}
/** What each part of the page looks like: { box, face } as text. */
function faces(host = null) {
  const props = ['color', 'backgroundColor', 'backgroundImage', 'borderColor', 'borderWidth', 'borderStyle', 'borderRadius', 'boxShadow', 'textShadow', 'outline', 'opacity', 'transform', 'filter', 'fontSize', 'fontFamily', 'fontWeight',
    'fontStyle', 'textDecoration', 'textTransform', 'letterSpacing', 'textAlign', 'visibility', 'fill', 'stroke', 'content'];
  // A color that nothing is drawn in can't be seen: of a part with no letters of its own (they may lie in parts with colors of their own), of no border, of a pseudo-element that isn't there.
  const drawn = (el, s) => ({ color: /^(input|textarea|select|button|li|summary)$/.test(el.localName) || el.namespaceURI !== 'http://www.w3.org/1999/xhtml' || [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim()),
    borderColor: parseFloat(s.borderTopWidth) + parseFloat(s.borderRightWidth) + parseFloat(s.borderBottomWidth) + parseFloat(s.borderLeftWidth) > 0, outline: s.outlineStyle !== 'none',
    textDecoration: s.textDecorationLine !== 'none', fill: el.namespaceURI !== 'http://www.w3.org/1999/xhtml', stroke: el.namespaceURI !== 'http://www.w3.org/1999/xhtml' });
  const of = (el, pseudo) => {
    const s = getComputedStyle(el, pseudo);
    if (pseudo && /^(none|normal)$/.test(s.content)) return '';
    const shown = pseudo ? {} : drawn(el, s);
    return props.map((p) => (shown[p] === false ? '' : s[p])).join();
  };
  const seen = [...document.body.querySelectorAll('*')].filter((el) => !(host && host.contains(el)) && el.localName !== 'wikiware-answers' && el.getClientRects().length).slice(0, 1500);
  return new Map([document.documentElement, document.body, ...seen].map((el) => { const r = el.getBoundingClientRect(); return [el, { box: [r.x, r.y, r.width, r.height].map(Math.round).join(), face: of(el) + of(el, '::before') + of(el, '::after') }]; }));
}
/** What the page looks like, as one text: the same before and after a change that can't be seen. */
const looks = (host = null) => [...faces(host).values()].map(({ box, face }) => box + face).join('\n');
/** The parts a change gave another look, in the order of the page, or, when it only made room or took some, those of another size. */
function changedIn(before, after) {
  const other = (differs) => [...after].filter(([el, now]) => { const was = before.get(el); return !was || differs(was, now); }).map(([el]) => el);
  const size = (box) => box.split(',').slice(2).join();
  const seen = other((was, now) => was.face !== now.face);
  return seen.length ? seen : other((was, now) => size(was.box) !== size(now.box));
}
const FAINT = 3;
/** The same color, only so much darker or lighter that it can be read on these colors, or null when it is a gray, or none can. */
function shaded(ink, colors) {
  if (!ink || Math.max(...ink.slice(0, 3)) - Math.min(...ink.slice(0, 3)) < 40) return null;
  const ends = [[0, 0, 0], [255, 255, 255]].sort((a, b) => apart(b, colors) - apart(a, colors));
  for (let part = 0.05; part < 0.8; part += 0.05) for (const end of ends) {
    const now = ink.slice(0, 3).map((c, i) => Math.round(c + (end[i] - c) * part));
    if (apart(now, colors) >= FAINT + 0.2) return now;
  }
  return null;
}
/** What color the letters of each of these parts have. */
const lettersOf = (parts) => new Map([...parts].map((el) => [el, getComputedStyle(el).color]));
/** Rules that make letters readable again that a change made hard to read. `before` is wordsOf without the change; what was faint then is
 *  the page's own business. `letters` is lettersOf without it: letters that got a color of their own from the change keep it, in a shade
 *  that can be read, and those that got another ground behind them turn dark or white. '' when nothing is wrong. */
function inksFor(before, host = null, letters = new Map()) {
  const name = (el) => `${el.tagName.toLowerCase()}${[...el.classList].slice(0, 4).map((c) => `.${CSS.escape(c)}`).join('')}`;
  const rules = new Set();
  for (const [el, now] of wordsOf(host)) {
    if (now >= FAINT || !(before.get(el) >= FAINT)) continue;
    const { from, colors } = groundOf(el);
    const dark = apart([17, 17, 17], colors) >= apart([255, 255, 255], colors), was = letters.get(el), color = getComputedStyle(el).color;
    const wished = was && was !== color ? shaded(inkOf(color), colors) : null, ink = wished || (dark ? [17, 17, 17] : [255, 255, 255]);
    const all = `${from && from !== el && from !== document.body && from !== document.documentElement ? `${name(from)} ` : ''}${name(el)}`;
    const spoils = [...document.querySelectorAll(all)].some((other) => other !== el && apart(ink, groundOf(other).colors) < FAINT);
    rules.add(`${spoils ? place(el) : all}{color:${wished ? `rgb(${wished})` : dark ? '#111' : '#fff'}}`);
    if (rules.size >= 40) break;
  }
  return [...rules].join('\n');
}

/** Whether a rule of this CSS is about `el`, or something in it. */
function reaches(css, el) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  const about = (rule) => rule.selectorText
    ? rule.selectorText.split(/,(?![^(]*\))/).some((s) => { try { s = s.replace(/::?(?:before|after|hover|focus|active|focus-visible|focus-within|placeholder|marker|first-letter|first-line)\b/g, '') || '*'; return el.matches(s) || !!el.querySelector(s); } catch { return true; } })
    : [...(rule.cssRules || [])].some(about);
  return [...sheet.cssRules].some(about);
}

/** How well each element that must stay can be seen and used now: before a change and after it, for `lost`. */
function measure(elements, host = null) {
  return new Map([...elements].map((el) => {
    const r = el.getBoundingClientRect(), style = getComputedStyle(el);
    let see = 1;
    for (let up = el; up; up = up.parentElement) see *= Number(getComputedStyle(up).opacity);
    const on = r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight && style.visibility === 'visible';
    const top = on && document.elementsFromPoint(r.x + r.width / 2, r.y + r.height / 2).find((e) => e !== host);
    // Its middle above or below the window but some of it in view, with nothing over that.
    const high = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0), middle = r.y + r.height / 2;
    const edge = on && !top && (middle < 0 || middle >= innerHeight) && high >= Math.min(12, r.height)
      && document.elementsFromPoint(r.x + r.width / 2, Math.max(r.top, 0) + high / 2).find((e) => e !== host);
    const words = [el, ...[...el.querySelectorAll('*')].slice(0, 200)].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) && e.getClientRects().length);
    return [el, {
      ok: !!top && (el.contains(top) || top.contains(el)),
      // Enough after a change for one that was seen before it, not enough to count as seen before.
      partly: !!edge && (el.contains(edge) || edge.contains(el)),
      whole: on && r.left > -2 && r.top > -2 && r.right < innerWidth + 2 && r.bottom < innerHeight + 2,
      // Only further up or down the page than the window shows, where scrolling brings it back.
      away: r.width > 0 && r.height > 0 && r.right > 0 && r.left < innerWidth && r.bottom + scrollY > 0 && (r.bottom < Math.min(12, r.height) || innerHeight - r.top < Math.min(12, r.height)) && style.visibility === 'visible',
      see, size: parseFloat(style.fontSize), small: r.width < 24 || r.height < 12,
      // How far down the page it starts, wherever the page is scrolled to.
      y: r.width > 0 && r.height > 0 ? r.top + scrollY : null,
      ink: Math.min(21, ...(words.length ? words : [el]).map(contrastOf)),
    }];
  }));
}

/** Whether a change took away something that could be seen and used before. `firm`: nor may it leave the window, in part.
    `scroll`: it may be pushed up or down the page. Never more than three windows further down than it was. */
function lost(before, after, { firm = false, scroll = false } = {}) {
  return [...before].some(([el, b]) => {
    const a = after.get(el);
    // Also for one that is out of sight without the change: scrolling would not bring a part back from screens away.
    if (a && a.y != null && b.y != null && a.y - b.y > 3 * innerHeight) return true;
    // Judged: what could be seen, and what was only further up or down the page, which must still be there afterwards.
    if (!(b.ok || b.partly || b.away)) return false;
    return !a || !(a.ok || a.partly || (a.away && (scroll || !b.ok))) || a.see < Math.min(0.5, b.see) || a.size < Math.min(11, b.size) || a.ink < Math.min(2, b.ink) || (a.small && !b.small) || (firm && b.whole && !a.whole);
  });
}

export { CONTROLS, safeRules, lineOf, outline, measure, lost, inkOf, wordsOf, lettersOf, inksFor, reaches, narrow, looks, meant, besides, faces, changedIn, groundOf };
