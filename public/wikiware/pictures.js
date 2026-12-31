/* eslint-disable */
/**
 * pictures.js: the pictures a visitor's change puts on a page, each with its credit under it.
 *
 * What a change holds is data (turn.js, `pictures`): an address on Wikimedia Commons, what it shows, its credit, and the part of the page it stands
 * beside. The elements are made here, from that data and nothing else. A page that draws itself anew loses what others put in it, so the
 * pictures are put back whenever that happens. Needs, in the page's Content-Security-Policy, img-src for the two HOSTS.
 */
const HOSTS = ['upload.wikimedia.org', 'thumb.wikimedia.org'];
/** The credit is what makes the picture free to use: give this to safeRules with what else must stay. */
const CREDIT = '.wikiware-picture figcaption';
const LOOK = `:where(figure.wikiware-picture){display:block;margin:12px auto;max-width:min(100%,480px)}:where(.wikiware-picture img){display:block;width:100%;height:auto;max-height:70vh;object-fit:contain;border-radius:8px}
:where(.wikiware-picture figcaption){font:12px/1.35 system-ui,sans-serif;opacity:.8;margin-top:4px;text-align:center;overflow-wrap:anywhere}`;

const said = (x, most) => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim().slice(0, most) : '');
const at = (address, hosts) => { try { const url = new URL(address); return url.protocol === 'https:' && hosts.includes(url.hostname) ? url.href : ''; } catch { return ''; } };

/** The pictures of a change that may be shown, or null when there are none. What comes back can be stored and checked again. */
function safePictures(list) {
  if (!Array.isArray(list)) return null;
  const out = list.slice(0, 6).flatMap((p) => {
    const url = p && at(p.url, HOSTS);
    if (!url) return [];
    const size = (n) => (Number.isInteger(n) && n > 0 && n < 10000 ? n : undefined);
    return [{ url, width: size(p.width), height: size(p.height), alt: said(p.alt, 300), by: said(p.by, 80) || 'maker unknown', license: said(p.license, 40), page: at(p.page, ['commons.wikimedia.org']),
      beside: said(p.beside, 300), where: ['before', 'inside'].includes(p.where) ? p.where : 'after' }];
  });
  return out.length ? out : null;
}

function figureOf(p) {
  const figure = document.createElement('figure'), img = document.createElement('img'), credit = document.createElement('figcaption');
  figure.className = 'wikiware-picture';
  img.referrerPolicy = 'no-referrer'; img.decoding = 'async'; img.alt = p.alt;
  if (p.width && p.height) { img.width = p.width; img.height = p.height; }
  img.src = p.url;
  const words = `${p.by}, ${p.license}, Wikimedia Commons`;
  if (p.page) {
    const link = document.createElement('a');
    link.href = p.page; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = words;
    credit.append(link);
  } else credit.textContent = words;
  figure.append(img, credit);
  return figure;
}

/**
 * Keeps the pictures of a page's changes on it: `show(list)` puts exactly these there and gives how many of them found their place. `protect`: selectors of what must stay,
 * into which none goes. `host`: an element that is not part of the page.
 */
function pictureKeeper({ protect = [], host = null } = {}) {
  let shown = [];
  const kept = [...protect, '.wikiware-picture'].join(',');
  const style = document.createElement('style');
  style.textContent = LOOK;
  const placeOf = (p) => {
    let found = [];
    try { found = [...document.body.querySelectorAll(p.beside)]; } catch { return null; }
    return found.find((el) => el !== host && el.getClientRects().length && !(p.where === 'inside' ? el : el.parentElement).closest(kept) && !el.matches(kept)
      && !/^(img|video|input|textarea|select|button|svg|canvas|iframe|script|style)$/i.test(p.where === 'inside' ? el.tagName : '')) || null;
  };
  /** Puts back what is not on the page. A picture whose place isn't there now waits for it. */
  function settle() {
    if (shown.length && !style.isConnected) document.head.append(style);
    for (const one of shown) {
      if (one.figure.isConnected) continue;
      let place = placeOf(one.p);
      if (!place) continue;
      // Several beside the same part stand in the order they came.
      if (one.p.where === 'after') while (place.nextElementSibling?.matches('.wikiware-picture')) place = place.nextElementSibling;
      place[{ before: 'before', after: 'after', inside: 'append' }[one.p.where]](one.figure);
    }
  }
  let timer;
  new MutationObserver(() => { if (shown.some((s) => !s.figure.isConnected)) { clearTimeout(timer); timer = setTimeout(settle, 120); } }).observe(document.body, { childList: true, subtree: true });
  return {
    show(list) {
      const next = (list || []).map((p) => { const key = JSON.stringify(p); return shown.find((s) => s.key === key) || { key, p, figure: figureOf(p) }; });
      for (const old of shown) if (!next.includes(old)) old.figure.remove();
      shown = next;
      settle();
      return shown.filter((s) => s.figure.isConnected).length;
    },
  };
}

export { HOSTS, CREDIT, safePictures, pictureKeeper };
