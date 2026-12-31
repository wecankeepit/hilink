/* eslint-disable */
/**
 * tally.js: tells Google Analytics that a page was opened, so that the site can show from which countries, sites and browsers people come.
 *
 * box.js calls it on every site with the box. It runs only at the addresses below: a copy of a site that somebody else runs reports nothing.
 * Google gets the name of the site and of the site someone came from, never the rest of an address, since that may say what a person looked at.
 * Nothing is loaded for someone whose clock says Europe: there a cookie needs a question first, and no site here asks one. The site's own
 * record (visit.js) counts them all the same. The page about it is PRIVACY; the box links to it wherever this can run.
 *
 * A Content-Security-Policy needs: script-src https://www.googletagmanager.com; img-src and connect-src https://www.googletagmanager.com
 * https://*.google-analytics.com; and connect-src also https://*.google.com.
 */
const PROPERTY = 'G-79JQMP2Y1S', PRIVACY = 'https://wecankeepit.org/privacy.html';
// Some public copies may not name the other projects, so what a rule covers isn't listed here by name.
const OURS = /^(www\.)?(wecankeepit\.org|(ionoff|bloomwinnow|[a-z-]+-aichatbot)\.com|hilink\.app)$|^([a-z0-9-]+-wecankeepit|bitsin|bloomwinnow|googlong|vid2lang)\.web\.app$/;

const ours = (host = location.hostname) => OURS.test(host);

/** The public code behind one of those addresses, for "clone to elsewhere" in the box: it has the name of the site. Any other address gets none, unless its page passes `code`. */
const codeAt = (host = location.hostname) => (ours(host) && !host.endsWith('.org') ? `https://github.com/wecankeepit/${host.replace(/^www\./, '').replace(/(-wecankeepit)?\.(web\.app|com|app)$/, '')}` : '');

/** Whether a clock is set to a place where European rules on cookies hold, or says nothing of where it is. */
const askFirst = (zone) => !zone || /^(Europe|Arctic|Etc)\/|^(UTC|GMT)$|^Atlantic\/(Azores|Canary|Faeroe|Faroe|Madeira|Reykjavik)$|^Asia\/(Famagusta|Nicosia)$|^America\/(Cayenne|Guadeloupe|Marigot|Martinique|St_Barthelemy)$|^Indian\/(Mayotte|Reunion)$|^Africa\/Ceuta$/.test(zone);

function tally({ host = location.hostname, zone = Intl.DateTimeFormat().resolvedOptions().timeZone, from = document.referrer } = {}) {
  if (!ours(host) || askFirst(zone) || navigator.webdriver || window.top !== window || window.wikiwareTally) return false;
  window.wikiwareTally = true;
  const place = (address) => { try { return `${new URL(address).origin}/`; } catch { return ''; } };
  window.dataLayer = window.dataLayer || [];
  function tell() { window.dataLayer.push(arguments); }   // Google's script reads the arguments object itself, not a list
  tell('consent', 'default', { analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
  tell('js', new Date());
  tell('config', PROPERTY, { page_location: `https://${host}/`, page_title: host, page_referrer: place(from), allow_google_signals: false, allow_ad_personalization_signals: false });
  const load = () => document.head.append(Object.assign(document.createElement('script'), { async: true, src: `https://www.googletagmanager.com/gtag/js?id=${PROPERTY}` }));
  if (document.readyState === 'complete') load(); else addEventListener('load', load, { once: true });
  return true;
}

export { tally, ours, codeAt, askFirst, PRIVACY };
