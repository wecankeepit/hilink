/* eslint-disable */
/**
 * tab.js: free AI in the visitor's own browser, for the prompt box.
 *
 * The gateway's page stands in a small frame and runs an open-source program there that asks free models and can look things up on the web. Which program
 * and which models is the gateway's choice; its run contract describes the messages. What it uses is the visitor's own share of free calls, so a site whose
 * free calls for the day are used up still answers. The site's server is asked first, since it is about as quick (measured 2026-12-28: 14 to 26 seconds, the
 * browser 7 to 45). When it has no answer, or none after 25 seconds, the browser asks (`through` in account.js), and the first answer counts. The server still
 * writes each prompt and checks each answer (plans.js on the server).
 *
 *   const tab = tabAI({ address: GATEWAY.tab, home: box.under });   // the gateway of account.js
 *   tab.start();                     puts the frame in `home` and asks what it can do; call it when somebody opens the box, not at every page view
 *   tab.ready                        whether it can be asked now
 *   await tab.put(prompt)            { text, by }; throws when no answer came
 *   tab.over(good)                   once the turn is over: whether its answers could be used, for the gateway's ranking; nothing when that wasn't seen
 *
 * The frame says what runs in it and whose software that is, so it is in sight whenever it works.
 */
const REST_MS = 60 * 60_000;   // the free calls of an internet address come back within the hour
const PATIENCE = 2;            // after this many failures in a row, the server answers for the rest of the visit
const ONE_MS = 45_000;
const MOST_CHARS = 250_000;    // the gateway takes no longer question

function tabAI({ address, home, height = 44 }) {
  const place = new URL(address).origin, waiting = new Map();
  let frame = null, can = false, count = 0, failures = 0, restUntil = 0, given = [];
  const tell = (message) => frame.contentWindow?.postMessage(message, place);
  const show = (on) => { home.style.cssText = `height:${on ? height : 0}px;overflow:hidden;${on ? '' : 'visibility:hidden'}`; };
  function hear({ source, origin, data }) {
    if (origin !== place || source !== frame.contentWindow || !data || typeof data !== 'object') return;
    if (data.type === 'bw-ready') can = Array.isArray(data.jobs) && data.jobs.includes('answer');
    const one = waiting.get(data.id);
    if (!one) return;
    // Cut off by a limit, it only said what it was about to do.
    if (data.type === 'bw-done' && data.reply && !data.cut) one.yes({ text: String(data.reply), by: String(data.by?.model || 'free AI').slice(0, 80) });
    else if (data.type === 'bw-done' || data.type === 'bw-failed') one.no(data.kind === 'allowance');
  }
  return {
    get ready() { return can && failures < PATIENCE && Date.now() > restUntil; },
    start() {
      if (frame) return;
      frame = Object.assign(document.createElement('iframe'), { title: 'Free AI at work in your browser', src: address });
      frame.style.cssText = `display:block;width:100%;height:${height}px;border:0`;
      addEventListener('message', hear);
      show(false); home.append(frame);
      let tries = 0;
      const ask = setInterval(() => { if (can || ++tries > 40) clearInterval(ask); else tell({ type: 'bw-hello' }); }, 300);
    },
    put(prompt) {
      if (prompt.length > MOST_CHARS) return Promise.reject(new Error('too long for the browser'));
      const id = `q${++count}`;
      return new Promise((yes, no) => {
        const end = (how) => { clearTimeout(late); waiting.delete(id); show(waiting.size > 0); how(); };
        const failed = (usedUp) => end(() => { if (usedUp) restUntil = Date.now() + REST_MS; else failures += 1; no(new Error('no answer in the browser')); });
        const late = setTimeout(() => { tell({ type: 'bw-stop', id }); failed(false); }, ONE_MS);
        waiting.set(id, { yes: (got) => end(() => { failures = 0; given.push(id); yes(got); }), no: failed, end: () => end(() => no(new Error('not needed'))) });
        show(true); tell({ type: 'bw-work', id, job: 'answer', wish: prompt });
      });
    },
    over(good) {
      // The server was sooner: what still runs here is ended.
      for (const [id, one] of [...waiting]) { tell({ type: 'bw-stop', id }); one.end(); }
      if (good !== undefined) for (const id of given) tell({ type: 'bw-outcome', id, good });
      given = [];
    },
  };
}

export { tabAI };
