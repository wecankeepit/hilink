/* eslint-disable */
/**
 * visited.js: counts a visit, for a site that keeps no record of its own (visit.js). It says once that somebody is here, and whether on a phone or tablet.
 *
 *   visited('hilink', ['your-project-id.web.app']);      the site's name in the public list, and the only addresses it runs at
 *
 * It waits until a person moves, touches, scrolls or types, as visit.js does. Nothing else is sent: not what was opened, not where somebody came
 * from, and no number that would know them again. The list adds one to the day's sum and forgets the rest; it takes this only from addresses it knows.
 * A Content-Security-Policy needs LIST in connect-src.
 */
const LIST = 'https://us-central1-wecankeepit.cloudfunctions.net/recordVisit';

function visited(name, addresses, { host = location.hostname, call = (...x) => fetch(...x) } = {}) {
  if (!addresses.includes(host) || navigator.webdriver || window.top !== window) return false;
  const signs = ['pointermove', 'pointerdown', 'wheel', 'touchstart', 'keydown'], how = { capture: true, passive: true };
  const tell = () => {
    signs.forEach((s) => removeEventListener(s, tell, how));
    // As plain text, so that the browser needn't ask the list first.
    call(LIST, { method: 'POST', keepalive: true, credentials: 'omit', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ opened: name, phone: matchMedia('(pointer: coarse)').matches }) }).catch(() => {});
  };
  signs.forEach((s) => addEventListener(s, tell, how));
  return true;
}

export { visited };
