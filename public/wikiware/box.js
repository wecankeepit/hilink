/* eslint-disable */
/**
 * box.js: the prompt box of every wikiware site.
 *
 * At rest it is one quiet row at the foot of the window. A click opens it into the larger box: the field, and under it an attachment,
 * "Point at it" and send. It folds back into the row. The answers stand below the page's own content, which simply grows longer, and
 * fold into a small bubble over the row for who wants to see the page alone. A change of looks applies at once, in that visitor's
 * browser only, and can be undone. Its colors and letters are the page's own, so it fits any site, light or dark.
 *
 * It needs look.js, pictures.js and tally.js beside it and nothing else. Everything about one project comes in through mount():
 *
 *   mount({
 *     name: 'example',                 // under which this browser keeps the changes
 *     site: 'example.org',             // what the row calls the site; the page's own address when left out
 *     ask: async ({ wish, page, target, css, changes, files, messages }) => ({ say, css, later, pictures }),
 *     protect: ['[data-price]'],       // what no change may hide, cover or shrink
 *     room: 'page',                    // 'page': the page gets that much space at its end. 'site': the site leaves it itself (below)
 *     answers: 'page',                 // where they stand: 'page', at its end; a selector, at the end of that part; 'box', above the field
 *     attach: true,                    // optional: the paperclip, for files of text. They reach `ask` as [{ name, text }]
 *     mark: true,                      // optional: room beside the row for the question mark of the site's story, at 'wikiware-box .spot'
 *     suggestions: ['...'],            // optional: a few first things to ask, until something was asked
 *     own: { take, wear },             // optional: a site's own kinds of change, such as words or order (below)
 *     promptBox: 'textarea',           // optional: the page's own prompt box
 *     looksLikeWish: (text) => bool,   // optional: when to offer "change the site instead?"
 *     note: '...',                     // optional: a line at the foot of the open box
 *     words: 'controls',               // optional: which words of the page a model is told (look.js, lineOf)
 *     closed: '.others',               // optional: parts a model is told of by name only (look.js, outline)
 *     prompt: '...',                   // optional: what the row and the empty field say
 *     home: false,                     // optional: the label says only "wikiware", without the name of the place that looks after the site
 *     phone: '',                       // optional: the number in the small line of the open box; '' leaves the line out. A copy of a site run by somebody else leaves it out
 *     account: { line, act, changed }, // optional: which AI answers. line: { text, button }, act(typed) for the button; changed is set here
 *     code: 'https://github.com/...',  // optional: the public code, for "clone to elsewhere" beside the account; '' leaves that out. A function when it changes: call account.changed() then.
 *                                      // Left out, it is looked up by the site's address (tally.js)
 *     onEvent: (kind, detail) => {},   // optional: for the visit record
 *   })
 *
 * `ask` returns `say` (words for the visitor, simple Markdown), `css` (style rules, or '') and `later` (true when the wish needs new
 * code, so the daily cycle takes it), and where a site offers them `pictures` (pictures.js) and its own fields.
 * `target` is the part of the page the visitor pointed at, or ''. `messages` is the talk of this visit, the wish last: [{ role, content }].
 *
 * Room: the box never lies over the page's end. How tall it is now stands in --wikiware-room on <html>. A page that scrolls as a whole needs
 * nothing. One that fills the window, or has a footer or panel fixed to the bottom, says `room: 'site'` and leaves that room:
 * `height: calc(100dvh - var(--wikiware-room, 0px))`, `bottom: var(--wikiware-room, 0px)`. The row then sits under that panel.
 *
 * The bubble stands at the right, above the row. A site with controls of its own there sets --wikiware-bubble-right on <html>, such as calc(100% - 56px) for the left.
 *
 * Answers: at the end of the page, below its footer. On a page that fills the window, name the part that scrolls, such as a list of messages,
 * and they come after what is in it. Where nothing scrolls, 'box' (what `room: 'site'` means when nothing is said) puts them right above the field.
 *
 * Own kinds of change: `take(answer)` gives the checked fields of an answer that belong to the site, or null. They are kept with the
 * change. `wear(changes)` puts all that are on now on the page, before it returns.
 */
import { safeRules, lineOf, outline, measure, lost, inkOf, wordsOf, lettersOf, inksFor, reaches, narrow, looks, meant, besides, faces, changedIn, groundOf } from './look.js';
import { CREDIT, safePictures, pictureKeeper } from './pictures.js';
import { tally, ours, codeAt, PRIVACY } from './tally.js';

const FILES = 4, FILE_CHARS = 60_000, KEPT = 40, LOW = 600;   // LOW: a window this low has no room for the page beside the open box

// The label in Special Elite (Apache License 2.0), as outlines, so that no page has to load the font. It stands before what the row and the empty field say.
const LETTERS = '<path fill="#ffe119" stroke="#ffe119" d="M97 55l-1 2-6 4-3 3-3 21-2 2 1 2-1 9-5 3-4-2-3-7 0-7-2-6-2-9-1-1-7 3 4 1 1 4-4 14 1 3-2 5-3 2-6-1-2-7 1-3-4-5 0-10-5-15-5 2-3-5 1-3 4-2 14 1 4 2-1 3-4 2-1 3 3 17 1 2 3-2 0-6 2-5 1-7-3-5 2-3 10-2 9 1 13-2 6 1zM70 56l-1-1-1 2zM81 62l-7-4-2 2 0 11 4 9 2-1 1-2zM131 39l-2 5-3 3-7-1-3-3 0-6 5-4 3 0 3 1zM155 98l-1 3-3 1-7-2-2-3-2 0-14 4-6 0-9 3-5-1-4-5 1-2 5-1 13 0 4-1 0-29-1-3-3-2-9 2-9-2-1-2 1-3 2-1 11-1 10 1 4 1 2 5 0 4-2 2 3 5 1 20 2 2 10-1 8 4z"/><path fill="#3cb44b" stroke="#3cb44b" d="M215 98l-2 3-3 1-5 0-2-1-5 2-9-3-1-1 0-4 4 0-3-1 1-3 0-4-5-7-3-1-7 6-2 6 2 2 4 0 3 3 0 2-2 0 0 1-11 2-8 0-3-2-2-3 1-2 3 0 6-5 1-14-1-33-2-2-8-2 0-3 1-2 6-1 9 2 1 39 3 0 12-11-1-7 1-1 0-1 5 0 5-1 6 0 5 0 3 1 0 5-7 2-4 0-4 1-7 7-2 6 11 14 2 5 11 0zM250 39l-2 5-3 3-7-1-4-3 1-6 5-4 3 0 3 1zM274 98l-2 3-2 1-7-2-2-3-2 0-14 4-6 0-9 3-5-1-4-5 1-2 5-1 13 0 4-1 0-29-1-3-3-2-9 2-9-2-2-2 1-3 3-1 11-1 10 1 4 1 2 5 0 4-2 2 3 5 1 20 2 2 10-1 8 4z"/><path fill="#fabed4" stroke="#fabed4" d="M341 55l-1 2-7 4-2 3-3 21-3 2 2 2-2 9-4 3-5-2-2-7-1-7-2-6-1-9-1-1-7 3 3 1 2 4-4 14 0 3-2 5-3 2-5-1-2-7 0-3-3-5-1-10-4-15-6 2-3-5 2-3 3-2 14 1 5 2-1 3-4 2-2 3 3 17 2 2 2-2 1-6 2-5 0-7-2-5 1-3 11-2 9 1 12-2 7 1zM313 56l-1-1 0 2zM325 62l-7-4-3 2 0 11 5 9 1-1 1-2zM398 91l-2 6-7 3-3-1-6-3-3 2-11 2-9 0-3-1 0-1-2 1-2-1-5-8 1-6 4-7 6-4 2 1 9 0 4-2 8-2 2-3-1-4-3-3-3-3-3 0-6 0-2 2-1 7-2 3-4 1-4-1-3-6 3-9 11-4 5 0 8 1 6 3 3 4 2 6 0 15 2 15 2 0 3-4 3 0zM381 79l-1-4-7 3-14 2-6 5 0 5 2 2 6 2 6 1 6-1 3-2 4-5zM455 64l-3 6-8 0-3-4 0-7-4 0-3 2-3 3-5 3-4 9 1 14 2 3 8 0 0 3 2-1 1 1-1 3-6-1-2 1 1 2-2 0-8 0-4 0-2-1-7 1-4-1 0-2 3-3 6 0 4-3 1-2 1-8-2-21-2-2-5 1-4-1-2-3 2-3 15-1 2 1 2 4 2 1 9-5 10-2 4 1 4 3zM506 90l-1 3-4 4-10 4-9 1-5-1-8-5-5-7-4-11 1-11 4-8 4-5 12-4 6 0 9 4 6 5 2 5 2 3-1 9-3 2-10-1-19 1-5 2 0 3 6 7 7 4 9 1 10-8 6 0zM499 70l-2-8-1 0-8-3-5-2-6 2-7 4-2 5 2 3 7 1 18 0z"/>', AT = '<path fill="#fff" stroke="#fff" d="M572 84l-2 6-6 6-7 4-7 0-2 1-16-3-9-7-7-14 0-15 2-12 7-9 6-5 9-3 8 0 8 2 10 9 4 7 1 7 0 11-3 7-4 5-10 4-3-2-3-2-5 3-9-1-2-1-3-4-1-10 5-13 5-5 4-1 4 0 4 1 4 2 3-2 3 2-6 20-1 5 1 2 4-1 5-4 2-4 0-5-2-14-3-6-3-2-7-4-7 0-4 0-7 4-7 10-3 14 1 8 3 8 5 8 5 3 13 2 11-4 3-2 6-8 3 0zM551 61l-2-8-4 0-4 3-3 6-2 8 1 7 4 1 4-2 4-7zM645 56l-1 3-7 3-2 3-4 21-2 2 2 2-2 9-4 3-5-2-2-7-1-7-2-5-1-10-2-1-6 3 3 1 1 4-4 14 1 3-2 5-3 2-5-1-2-7 0-3-3-5-1-10-4-15-6 2-2-2-1-3 2-3 3-2 14 1 4 3-1 2-4 3-1 3 3 16 2 2 2-2 1-6 2-5 0-7-2-6 1-1 11-3 9 1 12-2 7 1zM628 63l-6-4-3 2 0 12 5 8 2-4zM695 91l-1 3-4 4-9 4-10 1-5-1-6-4-5-4-3-4-3-10 1-11 4-9 4-4 11-4 8-1 8 4 6 5 2 6 2 2-1 9-3 3-9-1-19 0-6 2 1 3 4 7 8 4 9 1 10-7 6 0zM688 71l-1-8-2 1-7-4-5-1-3 0-11 6-2 5 2 2 8 1 18 0zM750 91l-4 5-6 3-1 2-7 2-10-1-3-3-2 0-3-1-6-6-4-10 0-8 2-1-1-4 3-9 2-1 3 1-2-3 4-3 6-1 0-1 2-1 12 1 3 1 1 0 6 3 0 1 4 5 1 4-1 5-3 3-7 0-4-7-1-5-1-1-9 0-1-1-5 3-6 8 2 11 0 5 3 4 2 1 1 3 2-1 3 2 11-5 6-6 4 0-2 2 4 1zM811 92l-2 6-6 3-4-1-6-3-4 2-11 2-8 0-3 0 0-2-2 1-2-1-5-8 1-6 3-7 7-4 2 1 10 0 3-2 7-2 3-4-2-5-5-3-3-1-5 0-4 3 0 6-1 2-4 2-5 0-3-7 3-9 16-4 8 1 6 3 3 5 2 5 0 15 2 15 2-1 3-3 3 0zM795 80l-2-4-7 3-14 2-5 5-2 4 3 3 5 2 7 1 6-1 4-2 3-5zM872 100l-1 2-14 1-8-1-1-1-2-4 5-2 6 0-1-14 1-11-2-7-6-2-7 1-5 4-2 3-1 0-3 6 0 5-1 3 2 4 0 5 1 2 7 3-1 5-11 1-12-2-1-3 1-2 6-2 2-2 1-17-2-11-7-4-2-2 1-4 5-1 8 1 2 1 2 7 7-7 5-3 9 0 5 2 4 6 2 8-1 12 1 9-1 3 3 3 4 0zM830 80l-1-3-3 1 1 2 3 1zM934 99l-1 3-4 1-4 0-2-1-5 2-9-3-1-2 0-3 3 0-2-1 1-3 0-4-5-6-3-2-7 6-2 6 2 2 3 0 4 5-2 0-1 1-11 2-8 0-2-1-2-3 1-3 2-1 1 1 4-3 2-4 1-28-2-4 1-13-3-2-7-2 0-2 1-3 5-1 9 3 2 38 3 0 11-11-1-7 1 0 1-2 5 0 5-1 6 1 5-1 2 1 1 5-6 2-6 0-3 2-8 7-1 5 11 14 2 5 11 0zM987 91l-1 3-5 4-9 4-9 1-6-1-6-4-4-4-3-4-3-10 0-11 4-9 4-4 12-4 7-1 9 4 5 5 2 6 2 2 0 9-4 3-9-1-19 0-5 2 0 3 5 7 7 4 9 1 11-7 5 0zM979 71l-1-8-1 1-8-4-5-1-3 0-10 6-2 5 2 2 7 1 18 0zM1041 91l-1 3-4 4-9 4-10 1-6-1-6-4-4-4-3-4-3-10 1-11 4-9 4-4 11-4 8-1 8 4 6 5 2 6 2 2-1 9-3 3-9-1-19 0-6 2 1 3 4 7 8 4 9 1 10-7 6 0zM1034 71l-1-8-2 1-8-4-5-1-2 0-11 6-2 5 2 2 8 1 18 0zM1100 77l-2 12-2 5-8 7-3 2-6 0-2 1-11-4-3 1-1 7-1 0 2 7 1 2 7 1 1 2-1 2-19 1-5-2 1-2 9-3 1-23-1-14 1-3-1-3 0-8-2-3-9-3 0-1 1-1 4-2 4 1 4-1 6 4 15-5 6 2 6 2 4 4 1 4 1 2 0 3zM1094 79l0-5-5-9-7-4-6 0-4-1 0 1-6 5-1 3-1 7 0 13 7 7 12 2 6-5 2-3zM1137 40l-1 5-4 3-5-1-5-3 1-6 4-4 6 1 4 2zM1161 99l-1 3-3 1-6-2-4-3-14 4-9 0-2 2-6 1-4-1-4-5 2-2 4-1 14 0 3-1 1-29-1-3-3-2-9 2-9-2-2-1 1-3 2-2 11-1 10 1 4 2 3 4 0 3-2 4 3 4 0 17 1 4 2 1 10-1 8 4zM1210 84l-3 13-3 3-4 2-15 2-5-3-1-5-3-2-3-9 3-22-9-2-6-5 2-2 11-4 1-13 4-5 2 0 2 2 1 9-1 4 2 4 16 1 4 2 1 1-1 2-2 1-15 1-4 4 0 4 0 14 4 10 4 3 5-2 2-2 0-5 6-4 4 0z"/>';
const brand = (home) => `<svg class="brand" viewBox="0 0 ${home ? 1242 : 540} 150" aria-hidden="true"><rect width="${home ? 1242 : 540}" height="150" rx="12"/>${LETTERS}${home ? AT : ''}</svg>`;
/** What any coding agent understands. */
const cloneLine = (url) => `Clone ${url} and help me run it`;
// Rings a person.
const PHONE = '443.529.9466';

const STYLE = (home) => `
  :host{all:initial}
  *{box-sizing:border-box;font-family:inherit}
  [hidden]{display:none!important}
  .box{position:relative;color:var(--ink);background:var(--bg);border-top:1px solid var(--edge);font-size:15px;line-height:1.4;padding:6px calc(max(10px,env(safe-area-inset-right)) + var(--story-width,0px)) max(6px,env(safe-area-inset-bottom)) max(10px,env(safe-area-inset-left))}
  .line,.open{max-width:700px;margin:0 auto}
  .line{display:flex;align-items:center;gap:6px}
  slot{flex:none;display:block}
  slot.mark{width:26px}
  ::slotted(.spot){display:block!important;width:2px;height:20px;color:var(--ink)}
  button{color:inherit;cursor:pointer;background:none;border:0;padding:0;font-size:inherit;line-height:inherit}
  button:disabled{opacity:.45;cursor:default}
  button:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
  .row{flex:1;min-width:0;height:34px;padding:0 12px;border:1px solid var(--edge);border-radius:10px;color:var(--soft);font-size:13px;text-align:left;display:flex;align-items:center;gap:8px;position:relative}
  .row::after{content:'';position:absolute;inset:-7px 0}
  .row span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .brand{width:auto;height:18px;fill:#000;stroke:none;stroke-width:4;pointer-events:none}
  form{position:relative}
  form .brand{position:absolute;left:16px;top:13px;height:20px}
  textarea:placeholder-shown{text-indent:${home ? 173 : 80}px}
  textarea:not(:placeholder-shown)+.brand{display:none}
  .row:hover,.row.news{color:var(--ink);border-color:var(--soft)}
  .row.news{font-weight:600}
  svg{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
  .bubble{position:absolute;right:calc(var(--wikiware-bubble-right,max(12px,env(safe-area-inset-right))) + var(--story-width,0px));bottom:calc(100% + 10px);width:44px;height:44px;border-radius:50%;display:grid;place-items:center;background:var(--bg);color:var(--ink);border:1px solid var(--edge);box-shadow:0 2px 10px #0003}
  .bubble svg{width:20px;height:20px}
  .bubble.news::after{content:'';position:absolute;top:2px;right:2px;width:10px;height:10px;border-radius:50%;background:#2f80ed;border:2px solid var(--bg)}
  .chips{display:flex;flex-wrap:wrap;gap:6px;justify-content:center;margin-bottom:8px}
  .chips button{border:1px solid var(--edge);border-radius:999px;padding:4px 11px;font-size:13px;color:var(--soft)}
  .chips button:hover{color:var(--ink);border-color:var(--soft)}
  form{margin:0;border:1px solid var(--edge);border-radius:16px;padding:8px}
  form:focus-within,form.drop{border-color:var(--soft)}
  textarea{display:block;width:100%;height:52px;max-height:132px;resize:none;border:0;outline:0;padding:4px 8px;background:none;color:inherit;font-size:16px;line-height:22px}
  textarea::placeholder{color:var(--soft);opacity:1}
  .ps{margin:2px 8px 4px;color:var(--soft);font-size:12.5px;line-height:1.35}
  .ps span{white-space:nowrap}
  /* some phones make a link of any telephone number by themselves: here it stays plain text */
  .ps a{color:inherit!important;text-decoration:none!important;pointer-events:none}
  .tools{display:flex;align-items:center;gap:4px;margin-top:2px;flex-wrap:wrap}
  .tools>button{height:36px;min-width:36px;border-radius:18px;display:inline-flex;align-items:center;justify-content:center;gap:6px;color:var(--soft);font-size:14px}
  .tools>button:hover:not(:disabled),.point.on{color:var(--ink);background:var(--tint)}
  .point{padding:0 11px 0 9px}
  .files{flex:1;min-width:0;display:flex;flex-wrap:wrap;gap:4px}
  .files button{max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-radius:6px;padding:3px 8px;background:var(--tint);font-size:12.5px}
  .tools>.go,.tools>.go:hover:not(:disabled){background:var(--ink);color:var(--bg)}
  .foot{display:flex;flex-wrap:wrap;gap:2px 14px;align-items:center;margin-top:4px;color:var(--soft);font-size:12.5px}
  .foot p{margin:0}
  .foot .say{color:var(--ink);font-size:14px;flex-basis:100%}
  .foot button{text-decoration:underline;color:var(--ink);padding:5px 0}
  .foot .clone{color:inherit;text-decoration:none}
  .foot .clone:hover{color:var(--ink)}
  .clone svg{width:13px;height:13px;margin-left:5px;vertical-align:-2px}
  .note{flex-basis:100%;font-size:12px}
  .note a{color:inherit}
  .aim{display:flex;align-items:center;justify-content:space-between;height:34px;font-weight:600}
  .aim button{height:44px;padding:0 10px;text-decoration:underline}
  .frame{position:fixed;left:0;top:0;border:3px solid var(--ink);outline:2px solid var(--bg);border-radius:6px;pointer-events:none}
`;
// The answers, a part of the page with walls of its own.
const SAID = `
  :host{all:initial}
  *{box-sizing:border-box;font-family:inherit}
  .said{max-width:724px;margin:0 auto;padding:10px 12px 14px;color:var(--ink);font-size:15.5px;line-height:1.5}
  .bar{display:flex;align-items:center;justify-content:space-between;border-top:1px solid var(--edge);color:var(--soft);font-size:12.5px}
  button{color:inherit;cursor:pointer;background:none;border:0;padding:0;font-size:inherit;height:44px;padding:0 4px;text-decoration:underline}
  button:focus-visible{outline:2px solid var(--ink);outline-offset:-4px}
  :host(.boxed) .said{padding:0;max-width:none;font-size:14.5px}
  :host(.boxed) .bar{border:0;margin-top:-6px}
  :host(.boxed) .talk{max-height:min(38vh,340px);overflow:auto;overscroll-behavior:contain;margin-bottom:6px}
  .talk>div{margin:0 0 8px;overflow-wrap:anywhere}
  .you{margin-left:auto!important;width:fit-content;max-width:88%;padding:5px 11px;border-radius:12px;background:var(--tint);white-space:pre-wrap}
  .off{opacity:.6}
  .talk p,.talk ul,.talk ol,.talk pre{margin:0 0 6px}.talk ul,.talk ol{padding-left:20px}
  .talk pre{overflow:auto;padding:8px;border-radius:8px;background:var(--tint);font:12.5px/1.4 ui-monospace,monospace}
  code{font-family:ui-monospace,monospace;font-size:.92em}
  a{color:inherit}
`;
/** Words of a wish that is about more than one part. */
const SEVERAL = /\b(all|every\w*|each|both|these|those|others?|whole|entire|any)\b/i;
const icon = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d.split('|').map((p) => `<path d="${p}"/>`).join('')}</svg>`;
const UP = icon('m18 15-6-6-6 6'), DOWN = icon('m6 9 6 6 6-6'), SEND = icon('M12 19V5|m5 12 7-7 7 7');
const CLIP = icon('m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48');
const BUBBLE = icon('M7.9 20A9 9 0 1 0 4 16.1L2 22Z');
const COPY = icon('M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2Z|M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2'), CHECK = icon('M20 6 9 17l-5-5');
const AIM = icon('M12 2v5|M12 17v5|M2 12h5|M17 12h5|M12 12h.01');

const make = (tag, props = {}, ...kids) => { const el = Object.assign(document.createElement(tag), props); el.append(...kids); return el; };

/** A model's words as elements: paragraphs, lists, code, bold, italics and links. Built piece by piece, so nothing in them is ever read as HTML. */
function rich(text) {
  const inline = (line) => line.split(/(\*\*[^*]+\*\*|\*[^\s*](?:[^*]*[^\s*])?\*(?!\w)|_[^\s_](?:[^_]*[^\s_])?_(?!\w)|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/).map((part, i) => {
    if (i % 2 === 0) return part;
    if (part.startsWith('**')) return make('strong', { textContent: part.slice(2, -2) });
    if (/^[*_]/.test(part)) return make('em', { textContent: part.slice(1, -1) });
    if (part.startsWith('`')) return make('code', { textContent: part.slice(1, -1) });
    const [, words, href] = /^\[([^\]]+)\]\((.+)\)$/.exec(part) || [0, part, part];
    return make('a', { href, textContent: words, target: '_blank', rel: 'noopener noreferrer' });
  });
  const out = document.createDocumentFragment();
  String(text).split(/```[^\n]*\n?/).forEach((part, i) => {
    if (i % 2) { out.append(make('pre', { textContent: part.trimEnd() })); return; }
    let list = null, lines = null;
    for (const line of part.split('\n')) {
      const item = /^\s*(?:([-*•])|\d+[.)])\s+(.*)$/.exec(line);
      if (item) {
        const tag = item[1] ? 'UL' : 'OL';
        if (!list || list.tagName !== tag) out.append(list = make(tag));
        list.append(make('li', {}, ...inline(item[2]))); lines = null;
      } else if (!line.trim()) { list = lines = null; }
      else {
        const words = inline(line.replace(/^#{1,6}\s+(.*)$/, '**$1**'));
        if (lines) lines.append(make('br'), ...words); else out.append(lines = make('p', {}, ...words));
        list = null;
      }
    }
  });
  return out;
}

function mount(options) {
  const { name, site = location.hostname.replace(/^www\./, ''), ask, protect = [], room = 'page', answers = room === 'site' ? 'box' : 'page', attach = false, mark = false, suggestions = [], own = null, promptBox, looksLikeWish, note, words = 'controls', closed = '',
    prompt = `Ask anything, provide feedback, and/or improve ${site} immediately by sharing your thoughts.`, home = true, phone = PHONE, account = null, code = codeAt(location.hostname), onEvent = () => {} } = options;
  const key = `wikiware:${name}`;
  const read = (store, at) => { try { return JSON.parse(store.getItem(at)) || {}; } catch { return {}; } };
  const list = (x) => (Array.isArray(x) ? x : []).filter((c) => c && typeof c === 'object');
  const state = { changes: list(read(localStorage, key).changes) };
  const talk = list(read(sessionStorage, key).talk);   // of this visit: [{ role, content, off }], also after a sign-in elsewhere
  const save = () => {
    try { localStorage.setItem(key, JSON.stringify(state)); } catch { /* lasts for this visit */ }
    try { sessionStorage.setItem(key, JSON.stringify({ talk: talk.slice(-KEPT), folded })); } catch { /* the same */ }
  };
  // A way back that no change can hide: the page's address with ?original opens the page as published and forgets the changes.
  if (new URLSearchParams(location.search).has('original')) { state.changes = []; talk.length = 0; save(); }

  const host = document.createElement('wikiware-box');
  host.style.cssText = 'all:initial!important;position:fixed!important;left:0!important;right:0!important;bottom:0!important;z-index:2147483646!important;display:block!important';
  // A place the page itself can find, for a mark beside the box (story.js): 'wikiware-box .spot'.
  host.append(make('i', { className: 'spot' }));
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${STYLE(home)}</style>
    <section class="box" aria-label="Ask or change this site">
      <button class="bubble" type="button" hidden>${BUBBLE}</button>
      <div class="line above" hidden></div>
      <div class="line"><button class="row" type="button" aria-expanded="false">${brand(home)}<span></span>${UP}</button><slot${mark ? ' class="mark"' : ''}></slot></div>
      <div class="open" hidden>
        <div class="chips"></div>
        <form><textarea id="wish" dir="auto" maxlength="4000"></textarea>${brand(home)}
          <p class="ps" hidden>Or if you prefer talking with a human, this number rings a phone in Baltimore the old-fashioned way: <span></span></p>
          <div class="tools"><button type="button" class="clip" aria-label="Attach files" title="Attach files" hidden>${CLIP}</button><input type="file" multiple hidden>
            <button type="button" class="point" title="Point at a part of the page">${AIM}<span>Point at it</span></button>
            <div class="files"></div><button type="button" class="fold" aria-label="Fold into one row" title="Fold into one row">${DOWN}</button><button class="go" aria-label="Send" title="Send" disabled>${SEND}</button></div></form>
        <div class="foot"><p class="say" role="status" hidden></p>
          <p class="account" hidden><span></span> <button type="button" class="which"></button><span class="or" hidden> or <button type="button" class="clone">clone to elsewhere${COPY}</button></span></p>
          <button type="button" class="see" hidden>Show me</button><button type="button" class="undo" hidden>Undo</button><button type="button" class="reset" hidden>Original</button>
          <p class="note" hidden></p></div>
      </div>
      <div class="line aim" hidden><span>Tap what you mean</span><button type="button" class="cancel">Cancel</button></div>
      <div class="open under"></div>
    </section>
    <div class="frame" hidden></div>`;
  const $ = (s) => root.querySelector(s);
  const seat = document.createElement('wikiware-answers');
  seat.style.cssText = 'all:initial!important;display:block!important;flex:none!important;width:100%!important;grid-column:1/-1!important;clear:both!important';
  seat.attachShadow({ mode: 'open' }).innerHTML = `<style>${SAID}</style><section class="said" aria-label="Conversation"><div class="bar"><span>Conversation</span><button type="button">Fold away</button></div><div class="talk" role="log" tabindex="0" aria-label="Answers"></div></section>`;
  const seen = seat.shadowRoot.querySelector('.talk'), bubble = $('.bubble');
  const row = $('.row'), box = $('.open'), aim = $('.aim'), wish = $('textarea'), say = $('.say'), go = $('.go');
  row.setAttribute('aria-label', prompt); wish.placeholder = prompt; wish.setAttribute('aria-label', prompt);
  $('.ps span').textContent = phone;
  const about = ours() && make('a', { href: PRIVACY, target: '_blank', rel: 'noopener', textContent: 'Privacy' });
  if (note || about) { $('.note').append(...[note, note && about && ' ', about].filter(Boolean)); $('.note').hidden = false; }
  tally();
  const paint = document.createElement('style');
  paint.dataset.wikiware = name;
  document.head.append(paint);
  document.documentElement.append(host);
  const html = document.documentElement;
  let theme = 'light', busy = false, news = '', offering = false, inView = false, far = null;
  let folded = read(sessionStorage, key).folded === true;

  // ---- Keys -------------------------------------------------------------
  // Outside, a key pressed in here seems to be meant for the page: its target is the box, not a field of text. A page with
  // keyboard shortcuts of its own would take it. So the page doesn't get it, and the field gets a copy that stays inside.
  const inside = (e) => {
    const at = e.composedPath()[0], within = at instanceof Node && [host.shadowRoot, seat.shadowRoot].includes(at.getRootNode());
    if (!within || !e.isTrusted) return;
    e.stopImmediatePropagation();
    const copy = new KeyboardEvent(e.type, { key: e.key, code: e.code, location: e.location, repeat: e.repeat, isComposing: e.isComposing,
      ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, bubbles: true, cancelable: true, composed: false });
    if (!at.dispatchEvent(copy)) e.preventDefault();
  };
  for (const type of ['keydown', 'keypress', 'keyup']) addEventListener(type, inside, true);

  // ---- How it sits in the page ------------------------------------------
  /** The page's own ground and letters, so that the box looks like a part of it. Read again when the page changes.
   *  A browser that darkens light pages by itself leaves out a page that says it has a dark look of its own. The box goes with the page. */
  const isDark = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] < 128;
  function ground() {
    const solid = (el) => { const c = inkOf(getComputedStyle(el).backgroundColor); return c && c[3] > 200 ? c : null; };
    // What can be seen: the topmost part that fills the window, else the page's own background.
    const filling = document.elementsFromPoint(2, innerHeight / 3).filter((el) => { const r = el.getBoundingClientRect(); return el !== host && r.width > innerWidth * 0.9 && r.height > innerHeight * 0.6; });
    return [...filling, document.body, html].reduce((found, el) => found || solid(el), null) || (getComputedStyle(html).colorScheme === 'dark' ? [18, 18, 18] : [255, 255, 255]);
  }
  function dress() {
    const bg = ground();
    theme = isDark(bg) ? 'dark' : 'light';
    const own = getComputedStyle(html).colorScheme, said = (own === 'normal' && document.querySelector('meta[name="color-scheme"]')?.content) || own;
    const exempt = /only/.test(said) || (/dark/.test(said) && matchMedia('(prefers-color-scheme: dark)').matches);
    const on = (bg) => { const dark = isDark(bg), ink = dark ? 240 : 17;
      const mix = (part) => `rgb(${bg.slice(0, 3).map((c) => Math.round(c + (ink - c) * part)).join(',')})`;
      return { '--bg': mix(0.03), '--ink': mix(1), '--soft': mix(0.72), '--edge': mix(0.16), '--tint': mix(0.08), 'color-scheme': `${exempt ? 'only ' : ''}${dark ? 'dark' : 'light'}`, 'font-family': getComputedStyle(document.body).fontFamily }; };
    // The answers lie on the ground of the part they are in, which may be another than the window's.
    const under = seat.isConnected && !seat.classList.contains('boxed') && groundOf(seat.parentElement);
    for (const [el, now] of [[host, on(bg)], [seat, on(under && under.from ? under.colors[0] : bg)]]) for (const [prop, value] of Object.entries(now)) if (el.style.getPropertyValue(prop) !== value) el.style.setProperty(prop, value, 'important');
  }
  /** Puts the answers where they belong, also again after a page drew itself anew. */
  function sit() {
    const part = answers === 'box' ? null : answers === 'page' ? document.body : [...document.querySelectorAll(answers)].pop();
    const home = part || $('.above');
    if (seat.classList.contains('boxed') === !!part) seat.classList.toggle('boxed', !part);
    if (home.lastElementChild !== seat) home.append(seat);
    const shown = talk.length && !folded ? 'block' : 'none';
    if (seat.style.display !== shown) seat.style.setProperty('display', shown, 'important');   // only then: the page is watched for changes
    $('.above').hidden = !!part || !talk.length || folded || box.hidden;
    bubble.hidden = !talk.length || !aim.hidden || (!folded && (part ? inView : !$('.above').hidden));
    if (talk.length) watchView();
    bubble.setAttribute('aria-label', folded ? 'Show the answers' : 'Go to the answers');
  }
  // In view means above the box: what lies behind it isn't seen.
  let looking = 0;
  const watchView = () => {
    looking ||= requestAnimationFrame(() => {
      looking = 0;
      const r = seat.getBoundingClientRect(), now = r.height > 0 && r.bottom > 0 && r.top < innerHeight - host.offsetHeight - 24;
      if (now !== inView) { inView = now; sit(); }
    });
  };
  addEventListener('scroll', watchView, { capture: true, passive: true });
  addEventListener('resize', watchView);
  /** Unfolds the answers and brings the last one to view. */
  function showAnswers() {
    folded = false; bubble.classList.remove('news'); sit(); place(); shownAt = Date.now();
    if (seat.classList.contains('boxed')) { if (box.hidden) open(); seen.scrollTop = seen.scrollHeight; return; }
    const last = [...seen.children].filter((el) => el.className.startsWith('you')).pop() || seen;
    const tall = seen.lastElementChild ? seen.lastElementChild.getBoundingClientRect().bottom - last.getBoundingClientRect().top : 0;
    last.style.scrollMarginTop = '12px'; seat.style.setProperty('scroll-margin-bottom', `${host.offsetHeight}px`, 'important');
    const smooth = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    if (tall > innerHeight - host.offsetHeight - 24) last.scrollIntoView({ block: 'start', behavior: smooth }); else seat.scrollIntoView({ block: 'end', behavior: smooth });
  }
  /** The first part that a change reached, when none of them is in view. */
  function outOfView(touched) {
    const seen = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.bottom > 0 && r.top < innerHeight - host.offsetHeight && r.right > 0 && r.left < innerWidth; };
    const parts = touched.filter((el) => el.isConnected && el.getClientRects().length);
    return parts.some(seen) ? null : parts[0] || null;
  }
  /** Brings it to view. */
  function showChange(touched) {
    outOfView(touched)?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  bubble.addEventListener('click', () => { showAnswers(); save(); });
  seat.shadowRoot.querySelector('button').addEventListener('click', () => { folded = true; save(); sit(); place(); onEvent('folded'); bubble.focus({ preventScroll: true }); });
  let given = -1, shownAt = 0;
  /** Above a phone's keyboard, and with room left for it at the end of the page. */
  function place() {
    const v = window.visualViewport, up = v && v.scale === 1 ? Math.max(0, Math.round(innerHeight - v.offsetTop - v.height)) : 0;
    if (host.style.bottom !== `${up}px`) host.style.setProperty('bottom', `${up}px`, 'important');
    // In a low window the open box lies over the page: moving everything up would leave nothing of it.
    // While someone points, the row is as low as the closed box, and so is its room: left as high as the open box, that part of the page stood empty.
    const tall = box.hidden || innerHeight >= LOW ? host.offsetHeight : given;
    if (tall !== given && tall > 0) {
      // What stood right above the box stays right above it when the box grows, for example by the strip of the AI in the browser.
      const end = folded || !seat.isConnected || seat.classList.contains('boxed') ? 0 : seat.getBoundingClientRect().bottom;
      const follow = given > 0 && tall > given && end > 0 && (Date.now() - shownAt < 1000 || (end <= innerHeight - given + 1 && end > innerHeight - tall));
      given = tall;
      html.style.setProperty('--wikiware-room', `${tall}px`);
      if (room === 'page') html.style.setProperty('padding-bottom', `${tall}px`, 'important');
      if (follow) { seat.style.setProperty('scroll-margin-bottom', `${tall}px`, 'important'); seat.scrollIntoView({ block: 'end', behavior: 'auto' }); }
    }
  }
  /** Behind an open dialog the page can't be measured: the browser says that nothing is there. */
  const covered = () => !!document.querySelector(':modal') || !!document.querySelector('wikiware-signin')?.shadowRoot.querySelector(':modal');
  const look = () => { since = 0; if (covered()) return later(500); recheck(); dress(); sit(); place(); };
  // A page that never stops moving is looked at once a second all the same: its first look may have been another one.
  let timer, since = 0;
  const later = (ms) => { clearTimeout(timer); since ||= Date.now(); timer = setTimeout(look, Math.max(0, Math.min(ms, since + 1000 - Date.now()))); };
  const soon = () => later(160);
  addEventListener('resize', soon);
  addEventListener('transitionend', soon, true);   // a color that changes slowly is read again when it has arrived
  addEventListener('scroll', soon, { capture: true, passive: true });
  window.visualViewport?.addEventListener('resize', place);
  window.visualViewport?.addEventListener('scroll', place);
  new ResizeObserver(place).observe(host);
  const watch = new MutationObserver(soon);
  watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
  watch.observe(html, { attributes: true, attributeFilter: ['class', 'data-theme'] });

  // ---- Changing the page ------------------------------------------------
  // Without transitions, or what is measured would still be the look before.
  const STILL = '\n*{transition:none !important}';
  const guarded = () => measure(protect.flatMap((s) => [...document.querySelectorAll(s)]), host);
  // Checked each time it goes on: it may have been kept by an older version of the rules.
  const checked = new Map();
  const worn = (css) => { if (!checked.has(css)) checked.set(css, safeRules(css, { protect: [...protect, 'wikiware-box', 'wikiware-answers', CREDIT] }).css); return checked.get(css); };
  const pictures = pictureKeeper({ protect, host });
  const wear = (changes, still = '') => { if (own) own.wear(changes); paint.textContent = changes.map((c) => worn(c.css)).join('\n') + still; return pictures.show(changes.flatMap((c) => c.pictures || [])); };
  // Puts a change on; takes it off again if something protected got lost, or if its pictures found no place. Says why, or nothing.
  function tryOn(change) {
    const before = guarded(), legible = wordsOf(host), letters = lettersOf(legible.keys());
    const count = (changes) => changes.flatMap((c) => c.pictures || []).length;
    const placed = wear([...state.changes, change], STILL);
    // A model that colors the ground often forgets the letters on it, and says that they can be read.
    if (change.css) {
      const faint = () => [...wordsOf(host)].filter(([el, now]) => now < 3 && legible.get(el) >= 3).length;
      // A few rounds: a new ink is inherited, by parts on another ground too, which then need their own.
      let best = change.css, least = faint();
      for (let round = 0; round < 3 && least; round++) {
        const inks = inksFor(legible, host, letters);
        if (!inks) break;
        change.css = `${change.css}\n${inks}`; wear([...state.changes, change], STILL);
        const now = faint();
        if (now < least) { best = change.css; least = now; }
      }
      if (change.css !== best) { change.css = best; wear([...state.changes, change], STILL); }
    }
    const nowhere = !change.css && !change.own && change.pictures && placed <= count(state.changes);
    // Pictures take room, so what stands below them may move down.
    const broke = lost(before, guarded(), { scroll: !!change.pictures });
    wear(broke || nowhere ? state.changes : [...state.changes, change]);
    return broke ? 'That would hide or cover something this page needs, so it was left as it was.'
      : nowhere ? 'Pictures were found, but not the place for them. Point at the part they should stand beside, and ask again.' : '';
  }
  /** What anyone would see of this change: null for nothing, else the page's ground with it. */
  function shows(css) {
    wear(state.changes, STILL);
    const before = looks(host);
    wear([...state.changes, { css }], STILL);
    const seen = looks(host) === before ? null : ground();
    wear(state.changes);
    return seen;
  }
  // Something protected may show up only later, a warning for one, or get lost only in another window size or state of the page.
  // So whenever the page moves, a part that isn't well to be seen is looked at without the changes too, and a change that
  // makes the difference is not worn any more.
  function recheck() {
    if (!state.changes.length) return;
    // One that starts many windows down is looked at too: a change may have put it there.
    const well = [...guarded().values()].every((now) => (now.ok || now.partly || (now.away && now.y < 4 * innerHeight)) && now.see >= 0.5 && now.size >= 11 && now.ink >= 2 && !now.small);
    if (well) return;
    wear([], STILL);
    const before = guarded(), kept = [];
    for (const change of state.changes) {
      wear([...kept, change], STILL);
      if (!lost(before, guarded(), { scroll: true })) kept.push(change);
    }
    if (kept.length < state.changes.length) { state.changes = kept; save(); onEvent('dropped'); }
    wear(kept);
  }

  // ---- The row, the open box and the conversation -------------------------
  const hintIn = (text) => String(text).replace(/[*`#]/g, '').replace(/\s+/g, ' ').trim().slice(0, 200);
  function draw() {
    const text = offering ? `Change ${site} instead?` : busy ? 'Working on it…' : news || prompt;
    $('.row span').textContent = text;
    row.classList.toggle('news', offering || busy || !!news);
    row.setAttribute('aria-expanded', String(!box.hidden));
    $('.chips').hidden = !!talk.length || busy || !suggestions.length;
    // In a low window the answers need the room.
    const tight = talk.length > 0 && innerHeight < LOW, hint = tight ? 'Ask anything' : prompt;
    $('.ps').hidden = !phone || tight;
    if (wish.placeholder !== hint) { wish.placeholder = hint; grow(); }
    $('.undo').hidden = $('.reset').hidden = !state.changes.length || busy;
    $('.see').hidden = !far || busy || !state.changes.length;
    go.disabled = busy || !wish.value.trim();
    $('.box').setAttribute('aria-busy', String(busy));
    sit(); place();
  }
  function drawTalk() {
    seen.replaceChildren(...talk.map((m) => make('div', { dir: 'auto', className: `${m.role === 'user' ? 'you' : 'it'}${m.off ? ' off' : ''}` }, m.role === 'user' ? m.content : rich(m.content))));
    if (busy) seen.append(make('div', { className: 'it', textContent: 'Working on it…' }));
    draw();
    if (seat.classList.contains('boxed')) seen.scrollTop = seen.scrollHeight;
  }
  /** Words from the site itself: what became of a change, a problem. They stand under the field and, while the box is folded, in the row. */
  const tell = (text) => { say.textContent = text; say.hidden = !text; news = box.hidden ? hintIn(text) : ''; draw(); };
  $('.chips').append(...suggestions.slice(0, 4).map((text) => make('button', { type: 'button', textContent: text, onclick: () => { wish.value = text; $('form').requestSubmit(); } })));

  function open(text) {
    offering = false; news = '';
    if (box.hidden) { box.hidden = false; row.parentElement.hidden = true; onEvent('opened'); }
    if (text) wish.value = text;
    drawTalk(); grow(); wish.focus({ preventScroll: true });
  }
  function close(focus = true) {
    aimAt(null); box.hidden = true; row.parentElement.hidden = false; draw();
    if (focus) row.focus({ preventScroll: true });
  }
  row.addEventListener('click', () => { if (!offering) open(); });
  $('.fold').addEventListener('click', () => close());
  $('.box').addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key !== 'Escape') return; if (stopPointing) stopPointing(); else if (!box.hidden) close(); });
  const grow = () => { wish.style.height = '52px'; wish.style.height = `${Math.min(132, Math.max(52, wish.scrollHeight))}px`; go.disabled = busy || !wish.value.trim(); };
  wish.addEventListener('input', grow);
  wish.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('form').requestSubmit(); } });

  // ---- Attachments --------------------------------------------------------
  // Files of text, read here: their words go along with the wish and are kept nowhere.
  let files = [];
  const drawFiles = () => { $('.files').replaceChildren(...files.map((f) => make('button', { type: 'button', textContent: `${f.name} ×`, title: `Leave out ${f.name}`, onclick: () => { files = files.filter((x) => x !== f); drawFiles(); } }))); };
  async function take(chosen) {
    const no = [];
    for (const file of [...chosen]) {
      if (files.length >= FILES) { no.push(`Only ${FILES} files go along.`); break; }
      const text = file.size > 4_000_000 ? '\0' : await file.text();
      if (text.includes('\0') || text.includes('\ufffd')) no.push(`${file.name} is not a file of text, which is all this box can read.`);
      else files.push({ name: file.name.slice(0, 100), text: text.slice(0, FILE_CHARS) });
    }
    drawFiles(); tell(no.join(' '));
  }
  if (attach) {
    const field = $('form'), input = $('input');
    $('.clip').hidden = false;
    $('.clip').addEventListener('click', () => input.click());
    input.addEventListener('change', () => { void take(input.files).then(() => { input.value = ''; }); });
    wish.addEventListener('paste', (e) => { if (e.clipboardData.files.length) { e.preventDefault(); void take(e.clipboardData.files); } });
    for (const type of ['dragover', 'dragleave', 'drop']) field.addEventListener(type, (e) => { e.preventDefault(); field.classList.toggle('drop', type === 'dragover'); if (type === 'drop') void take(e.dataTransfer.files); });
  }

  // ---- A wish ---------------------------------------------------------------
  /** Puts an answer's change on. Gives what the visitor is told, and whether the page changed. */
  function apply(text, answer) {
    const { css, refused } = safeRules(answer.css), added = safePictures(answer.pictures), mine = own ? own.take(answer) : null;
    const change = { css, ...(added ? { pictures: added } : {}), ...(mine ? { own: mine } : {}) };
    if (css || added || mine) {
      const no = css && !added && !mine && !worn(css) ? 'That part has to stay as it is, so nothing changed.' : tryOn(change);
      if (no) { onEvent('refused', { wish: text }); return [no]; }
      state.changes.push({ wish: text, ...change });
      onEvent('changed', { wish: text, ...change, refused });
      return [`${answer.say || 'Done.'}${answer.later ? ' The rest needs new code, so it is noted for the daily cycle.' : ''}`, true];
    }
    if (refused.length && !answer.later) { onEvent('refused', { wish: text }); return ['That is not something this box can change yet, so the page was left as it was.']; }
    onEvent(answer.later ? 'noted' : 'unchanged', { wish: text, refused });
    // With nothing changed, a model may still say that it built what was asked. So the box says this one itself.
    return [answer.later ? 'This needs new code, so nothing has changed yet. It is noted for the daily cycle.' : (String(answer.css || '').trim() ? '' : answer.say) || 'Nothing changed. Try saying it another way, or point at the part you mean.'];
  }
  $('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = wish.value.trim(), sent = files, at = describe(), aim = at ? target : null, reading = inView;
    if (!text || busy) return;
    let asked = null, touched = null; far = null;
    const before = talk.filter((m) => !m.off).map(({ role, content }) => ({ role, content }));
    talk.push({ role: 'user', content: text });
    busy = true; wish.value = ''; files = []; drawFiles(); grow(); drawTalk(); tell('Working on it…'); drawAccount();
    // Somebody who reads the conversation sees the new question whole. Else the page stays where it is: it may be what the wish is about.
    if (reading && !folded) showAnswers();
    if (matchMedia('(pointer: fine)').matches) wish.focus({ preventScroll: true });   // the button that sent it may be gone
    host.dispatchEvent(new Event('wikiware-asked', { bubbles: true }));   // for the record of the visit (visit.js)
    onEvent('wished', { wish: text });
    try {
      const put = (content) => ask({ wish: text, page: outline({ host, words, closed, theme }), target: at, css: state.changes.map((c) => c.css).join('\n'), changes: state.changes, files: sent,
        messages: [...before, { role: 'user', content }].slice(-7) });
      let answer = await put(text);
      // Light or dark, when the words ask that of the page's background and of nothing else.
      const shades = new Set((text.toLowerCase().match(/\b(light|pale|white|dark|black)\b/g) || []).map((w) => (/dark|black/.test(w) ? 'dark' : 'light')));
      const shade = !aim && shades.size === 1 && /\b(background|theme|mode)\b/i.test(text) && !/\b(text|letter|font|word|title|heading|button|link|card|panel|box|row|table|picture|not|less|than|without)s?\b/i.test(text) ? [...shades][0] : '';
      // A model may change the whole page when one part was pointed at, or something that isn't there: it is told so and asked once more.
      const flaw = (found) => {
        const { css, refused } = safeRules(found.css);
        // Its words say that something was changed, and none of its rules is one.
        if (!css && String(found.css || '').trim() && !refused.length && !found.later && !found.pictures?.length && !own?.take(found)) return 'None of your last CSS could be used, so nothing changed: write plain rules, a selector and then its declarations in braces.';
        if (!css || found.pictures?.length) return '';
        if (aim?.isConnected && !reaches(css, aim)) return 'This is about the part I pointed at, <pointed-at>, and the change has to be on that part.';
        if (own?.take(found) || !worn(css)) return '';
        const seen = shows(css);
        if (!seen) return 'Your last CSS changed nothing that can be seen: its selectors or values don\'t fit this page. Use the names and colors in <page>, with plain values such as #bfb.';
        // A page with two looks may have got the color in the one that isn't showing.
        const mark = html.dataset.theme ? `[data-theme="${html.dataset.theme}"]` : ['dark', 'light'].filter((c) => html.classList.contains(c)).map((c) => `.${c}`)[0];
        return shade && isDark(seen) !== (shade === 'dark') ? `With your last CSS the page's background came out as rgb(${seen.slice(0, 3)}), which is not ${shade}. The page shows its ${theme} look now: that look has to get the ${shade} background I asked for${mark ? `, so give the ${shade} value to :root${mark} too, not only to :root` : ''}.` : '';
      };
      const wrong = flaw(answer), missed = shade && /came out as/.test(wrong);
      if (wrong) {
        const again = await put(`${text}\n\n(${wrong})`).catch(() => null);
        if (again && safeRules(again.css).css && !flaw(again)) answer = again;
        else if (!aim?.isConnected || reaches(safeRules(answer.css).css, aim)) answer = { ...answer, css: '', say: missed ? `The background didn't come out ${shade}, so the page is as it was. Try again, or name the color.` : 'That changed nothing that can be seen, so the page is as it was. Try saying it another way.' };
      }
      // One part was named and many get the change: whether they were meant too, the model is asked once.
      const one = !wrong && !aim && !answer.pictures?.length && !SEVERAL.test(text) ? meant(text, host, closed) : null;
      if (one && reaches(safeRules(answer.css).css, one)) {
        const others = besides(safeRules(answer.css).css, one, host, closed), it = `"${one.textContent.replace(/\s+/g, ' ').trim()}"`;
        if (others.length) {
          const again = await put(`${text}\n\n(Your last CSS changes ${it} and ${others.length} other part${others.length > 1 ? 's' : ''} of the page, such as ${others.slice(0, 3).map((el) => lineOf(el, words, 60)).join('; ')}. If my words are about ${it} alone, limit the CSS to it. If they are about the others too, give the same CSS again.)`).catch(() => null);
          if (again && reaches(safeRules(again.css).css, one)) answer = again;
        }
      }
      // One of many parts with the same name was meant, unless the words say more.
      if (aim?.isConnected && answer.css && !SEVERAL.test(text)) answer = { ...answer, css: narrow(safeRules(answer.css).css, aim) };
      const were = faces(host);
      const [said, changed] = apply(text, answer);
      if (changed && !aim) { wear(state.changes, STILL); touched = changedIn(were, faces(host)); wear(state.changes); }
      Object.assign(talk[talk.length - 1], changed ? { change: true } : {});
      talk.push({ role: 'assistant', content: said.slice(0, 12000), ...(changed ? { change: true } : {}) });
      busy = false;
      if (changed) aimAt(null);
      // What changed is on the page, which the open box covers in a low window.
      if (changed && !box.hidden && innerHeight < LOW) close(false);
      if (box.hidden) news = hintIn(said);
      if (folded) bubble.classList.add('news');
      asked = !changed;
    } catch (error) {
      // The words go back into the field, so that nothing has to be typed twice.
      busy = false; talk.pop();
      if (!wish.value) wish.value = text;
      files = sent; drawFiles(); grow();
      tell(error?.say || 'That did not work. Your words are still here, so you can try again.');
    }
    save(); drawTalk(); drawAccount();
    // Beside the field too, where the answers can be out of sight.
    const answer = talk[talk.length - 1];
    if (!busy && asked !== null && answer?.role === 'assistant') tell(asked && !folded ? '' : hintIn(answer.content));
    // A question's answer is what the visitor waits for. A change is looked at on the page, so nothing moves, unless the
    // conversation was being read: then its end stays in view.
    if ((asked || (asked === false && reading)) && !folded) showAnswers();
    else if (asked === false && touched) showChange(touched);
    // Whoever reads the conversation stays there, and gets a way to what changed.
    if (asked === false && reading && !folded && touched && outOfView(touched)) { far = touched; draw(); }
  });
  // A wish that was taken back stays to be read but is no longer part of what is asked: a small model does it again, also when told not to.
  const forget = (all) => { const at = talk.map((m) => !!m.change && !m.off && m.role === 'user').lastIndexOf(true); talk.forEach((m, i) => { if (m.change && (all || (at >= 0 && i >= at))) m.off = true; }); };
  $('.see').addEventListener('click', () => { const to = far; far = null; if (innerHeight < LOW) close(false); draw(); showChange(to); });
  $('.undo').addEventListener('click', () => { far = null; const last = state.changes.pop(); wear(state.changes); forget(false); save(); drawTalk(); tell('Undone.'); onEvent('undone', { wish: last?.wish }); });
  $('.reset').addEventListener('click', () => { far = null; state.changes = []; wear([]); forget(true); save(); drawTalk(); tell('This is the original again.'); onEvent('reset'); });

  // ---- Which AI answers --------------------------------------------------
  function drawAccount() {
    if (!account) return;
    const { text, button } = account.line;
    $('.account').hidden = !text; $('.account span').textContent = text;
    const url = codeNow(); $('.or').hidden = !url; $('.clone').title = url && `Copy: ${cloneLine(url)}`;
    $('.which').textContent = button || ''; $('.which').hidden = !button;
    $('.which').disabled = busy || !!account.line.busy;
  }
  const codeNow = () => String((typeof code === 'function' ? code() : code) || '');
  let copied = 0;
  $('.clone').addEventListener('click', async () => {
    const line = cloneLine(codeNow());
    try { await navigator.clipboard.writeText(line); } catch { tell(line); return; }   // no access to the clipboard: the line itself, to copy by hand
    const mark = (svg) => { $('.clone svg').outerHTML = svg; };
    clearTimeout(copied); mark(CHECK); tell('Copied. Paste it into any coding agent.');
    copied = setTimeout(() => { mark(COPY); if (say.textContent.startsWith('Copied. Paste')) tell(''); }, 4000);
    onEvent('cloned');
  });
  if (account) { account.changed = drawAccount; $('.which').addEventListener('click', () => account.act(wish.value)); }

  // ---- Pointing at a part of the page -----------------------------------
  let target = null, stopPointing = null;
  const frame = $('.frame'), pointer = $('.point');
  let framed = '';
  const frameOn = (el) => {
    frame.hidden = !el?.getClientRects().length;
    if (!el) return;
    const r = el.getBoundingClientRect();
    // Fixed inside a fixed box: counted from the window all the same.
    const at = `left: ${r.left}px; top: ${r.top}px; width: ${r.width}px; height: ${r.height}px;`;
    if (at !== framed) frame.style.cssText = framed = at;
  };
  // The page may move its parts for many reasons, some with a transition: the frame goes along until the part is let go.
  let following = 0;
  const follow = () => { cancelAnimationFrame(following); if (!target) return; frameOn(target); following = requestAnimationFrame(follow); };
  function aimAt(el) {
    target = el;
    frameOn(el);
    if (el) requestAnimationFrame(follow);
    $('.point span').textContent = el ? 'Not this' : 'Point at it';
    pointer.classList.toggle('on', !!el);
  }
  const describe = () => {
    if (!target || !target.isConnected) return '';
    const up = [];
    for (let el = target; el && el !== document.body && up.length < 6; el = el.parentElement) up.push(lineOf(el, words, el === target ? 600 : 60));   // the part itself with all its words: a wish may be about them
    return up.join('\n  inside ');
  };
  function startPointing() {
    // The page gets no touch or click while the visitor points, so nothing is pressed by accident.
    // A frame (a video from elsewhere) keeps its touches to itself, so it lets them through meanwhile and is looked up by its place.
    const frames = [...document.querySelectorAll('iframe')].filter((el) => el.getClientRects().length).map((el) => [el, el.style.getPropertyValue('pointer-events'), el.style.getPropertyPriority('pointer-events')]);
    frames.forEach(([el]) => el.style.setProperty('pointer-events', 'none', 'important'));
    const under = (e) => {
      const el = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el !== host && el !== seat && el !== document.documentElement && el !== document.body) || null;
      const inFrame = frames.find(([f]) => { const r = f.getBoundingClientRect(); return el?.contains(f) && e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom; });
      return inFrame ? inFrame[0] : el;
    };
    const ours = (e) => e.composedPath().includes(host);
    const swallow = (e) => { if (!ours(e)) { e.preventDefault(); e.stopImmediatePropagation(); } };
    const move = (e) => { if (!ours(e)) frameOn(under(e)); };
    const pick = (e) => { if (ours(e)) return; swallow(e); const el = under(e); stopPointing(); aimAt(el); };
    const key = (e) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); stopPointing(); } };
    const listeners = [['pointermove', move], ['pointerdown', swallow], ['pointerup', swallow], ['mousedown', swallow], ['mouseup', swallow], ['click', pick], ['keydown', key]];
    listeners.forEach(([type, fn]) => window.addEventListener(type, fn, true));
    box.hidden = true; aim.hidden = false; sit(); place();
    stopPointing = () => {
      listeners.forEach(([type, fn]) => window.removeEventListener(type, fn, true));
      frames.forEach(([el, was, how]) => (was ? el.style.setProperty('pointer-events', was, how) : el.style.removeProperty('pointer-events')));
      aim.hidden = true; frameOn(null); box.hidden = false; stopPointing = null;
      sit(); place(); wish.focus({ preventScroll: true });
    };
  }
  pointer.addEventListener('click', () => (target ? aimAt(null) : startPointing()));
  $('.cancel').addEventListener('click', () => stopPointing());

  // ---- A hint from the page's own prompt box ----------------------------
  // Offers, never switches: the words stay where they are until the row is pressed.
  if (promptBox && looksLikeWish) {
    let source;
    document.addEventListener('input', (e) => {
      const field = e.target instanceof Element && e.target.matches(promptBox) ? e.target : null;
      if (!field || !box.hidden) return;
      source = field;
      const next = looksLikeWish(field.value);
      if (next !== offering) { offering = next; draw(); }
    });
    row.addEventListener('click', () => {
      if (!offering) return;
      const text = source.value;
      // Goes through the native setter so that React and others notice.
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(source, '');
      source.dispatchEvent(new Event('input', { bubbles: true }));
      open(text);
    });
  }

  // Saved rules are checked again: they may have been stored by an older version of this file.
  state.changes = state.changes.map((c) => ({ ...c, css: safeRules(c.css).css, pictures: safePictures(c.pictures) || undefined, own: (own && c.own && own.take(c.own)) || undefined }));
  wear(state.changes);
  dress(); drawTalk(); soon(); drawAccount();
  return { open, close, tell, host, answers: seat, under: $('.under'), place };
}

export { mount };
