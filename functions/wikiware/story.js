/**
 * story.js: reads a site's story, the passages that tell in plain prose how the site came to be, and makes of it what
 * the pages get. browser/story.js shows it: a small question mark beside a part opens the passages behind that part.
 *
 * The passages are one list in the site's repository, annotations.json, in the order things happened:
 *
 *   [{ "id": "…", "date": "2026-02-01", "subject": "human", "ai", "human or ai" or "agent", "text": "…",
 *      "about": [{ "part": "prompt-box" }, { "entry": "3fa1c0" }, { "section": "work-history" }, { "project": true }],
 *      "approximate": true }]
 *
 * The subject is who the prose is about: "human", "ai" or "human or ai" for whoever asked, as far as what was asked shows it, and
 * "agent" for what the nightly maintainer did of itself. The prose says it too, and nothing else depends on it.
 *
 * A target may also hold "code", the path of a file that the site publishes. `id`, `date`, `subject` and `approximate`
 * stay in the repository: they are for whoever writes the list. Readers get the prose in its order and no dates.
 *
 * Which part is where on the page is the site's to say, as { "prompt-box": { in: 'box', at: '#chatForm', side: 'beside', name: 'the prompt box' } }:
 * `in` names the document (a site of one document uses one name), `side` is 'beside', 'before' or 'after' the words. A part that
 * nobody can see, such as the build, has only a name: the panel leads to it from the whole story. `whole: true` marks the part whose
 * question mark opens all of it. `control: true` marks the place beside the wikiware box: its question mark is the only one at first, and
 * shows and hides the others. Every site with marks has one. It opens no passages; the whole story leads to those about the box. Either of
 * the two moves to the window's upper right corner when its part is gone, unless the site says `corner: false` because something else is
 * there, or because the part can't go. Where `at` fits several elements, the mark sits beside the first that can be seen.
 */
const KEYS = ['id', 'date', 'subject', 'text', 'about', 'approximate'], SUBJECTS = ['human', 'ai', 'human or ai', 'agent'];

/** A target's part on the page, or null when it has none. */
function placeOf(target, parts) {
    if (typeof target.entry === 'string' && /^[a-z0-9-]+$/.test(target.entry)) return { in: 'page', at: `[data-entry="${target.entry}"]`, side: 'beside', name: 'this entry' };
    if (typeof target.section === 'string' && /^[a-z0-9-]+$/.test(target.section)) return { in: 'page', at: `[data-heading="section"][data-section="${target.section}"]`, side: 'after', name: 'this section' };
    if (typeof target.part === 'string' && Object.hasOwn(parts, target.part)) return parts[target.part];
    if (target.project === true) return null;   // it is in the whole story
    throw new Error(`no such part: ${JSON.stringify(target)}`);
}

/**
 * @param {string} text   annotations.json
 * @param {object} parts  the site's parts, by name
 * @param {string[]} files  the paths of the code the site publishes
 * @param {string} note   a line the site wants above the passages, if any
 * @returns {{ story: { note?: string, places: object[], passages: object[] }, warnings: string[] }}  for the pages, and what the builder should know
 */
function readStory(text, parts, files = [], note = '') {
    const list = JSON.parse(text);
    if (!Array.isArray(list)) throw new Error('annotations.json is not a list');
    const places = [], passages = [], warnings = [], ids = new Set();
    const numberOf = (place) => {
        const known = places.findIndex((p) => (place.at ? p.in === place.in && p.at === place.at : !p.at && p.name === place.name));
        return known >= 0 ? known : places.push({ ...(place.at ? { in: place.in, at: place.at, side: place.side || 'beside' } : {}), name: place.name || 'this', ...(place.whole ? { whole: true } : {}), ...(place.control ? { control: true } : {}), ...(place.corner === false ? { corner: false } : {}) }) - 1;
    };
    for (const part of Object.values(parts)) if (part && (part.whole || part.control)) numberOf(part);
    if (!places.some((p) => p.control)) throw new Error('no part has `control: true`, so nothing would show the question marks');
    let last = '';
    for (const [i, item] of list.entries()) {
        const fault = (what) => { throw new Error(`annotations.json, passage ${i + 1}: ${what}`); };
        const extra = Object.keys(item).find((k) => !KEYS.includes(k));
        if (extra) fault(`"${extra}" is not a field`);
        if (typeof item.id !== 'string' || !item.id || ids.has(item.id)) fault('its id is missing or used before');
        ids.add(item.id);
        const when = Date.parse(item.date);
        if (typeof item.date !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(item.date) || Number.isNaN(when)) fault('its date is not a date');
        // A date without a time says nothing about the order within its day.
        const day = item.date.slice(0, 10), before = last.slice(0, 10);
        if (last && (day < before || (day === before && item.date.length > 10 && last.length > 10 && when < Date.parse(last)))) fault('it is older than the one before it');
        last = item.date;
        if (!SUBJECTS.includes(item.subject)) fault(`its subject is none of ${SUBJECTS.map((s) => `"${s}"`).join(', ')}`);
        if (typeof item.text !== 'string' || !item.text.trim()) fault('it has no text');
        if (!Array.isArray(item.about) || !item.about.length) fault('it is about nothing');
        const at = new Set(), code = new Set();
        for (const target of item.about) {
            if (target.code && files.includes(target.code)) code.add(target.code);
            else if (target.code) warnings.push(`passage ${i + 1} names code that the site does not publish: ${target.code}`);
            if (target.code && Object.keys(target).length === 1) continue;
            let place;
            try { place = placeOf(target, parts); } catch (err) { fault(err.message); }
            if (place) at.add(numberOf(place));
        }
        passages.push({ text: item.text.trim(), at: [...at], ...(code.size ? { code: [...code] } : {}) });
    }
    return { story: { ...(note ? { note } : {}), places, passages }, warnings };
}

module.exports = { readStory };

// In a site's build: node wikiware/story.js <annotations.json> <its parts, a .json file> <where the page's story.json goes>
// The file of parts: { "note": "…", "parts": { "prompt-box": { "at": "…", "name": "…" }, … } }. A site of one page need not name it.
if (require.main === module) {
    const fs = require('node:fs'), path = require('node:path'), [from, map, to] = process.argv.slice(2);
    if (!to) { console.error('node story.js <annotations.json> <parts.json> <story.json>'); process.exit(2); }
    const { note, parts } = JSON.parse(fs.readFileSync(map, 'utf8'));
    for (const part of Object.values(parts)) if (part?.at) part.in ??= 'page';
    const { story, warnings } = readStory(fs.readFileSync(from, 'utf8'), parts, [], note);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, `${JSON.stringify(story)}\n`);
    warnings.forEach((w) => console.warn(`story: ${w}`));
    console.log(`story.json: ${story.passages.length} passages, ${story.places.length} places`);
}
