/**
 * json.js: reads the JSON object a model was asked for, also when it is wrapped in words or written a little wrong.
 */

/** Doubles each backslash that does not begin a valid JSON escape. A model that
 *  writes \( is writing its code's own escapes, so its \/ is kept as the regex's
 *  \/ too, which plain JSON would flatten to a bare slash that ends the regex. */
function mendBackslashes(text) {
    return text.replace(/\\(u[0-9a-fA-F]{4}|[\s\S])/g, (pair, c) =>
        (c.length === 5 || '"\\bfnrt'.includes(c) ? pair : "\\\\" + c));
}

/** Writes raw line breaks and tabs that sit inside a JSON string as their escapes. */
function mendLineBreaks(text) {
    let out = "";
    let inString = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (inString && c === "\\") { out += c + (text[i + 1] ?? ""); i += 1; continue; }
        if (c === '"') inString = !inString;
        if (inString && c === "\n") out += "\\n";
        else if (inString && c === "\r") out += "\\r";
        else if (inString && c === "\t") out += "\\t";
        else out += c;
    }
    return out;
}

/** The value, or null when there is none to read. */
function parseJson(text) {
    if (typeof text !== "string") return null;
    const trimmed = text.trim();
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
    const candidates = [trimmed, fenced && fenced[1]];
    const first = trimmed.indexOf("{");
    const last = trimmed.lastIndexOf("}");
    if (first !== -1 && last > first) candidates.push(trimmed.slice(first, last + 1));
    for (const c of candidates) {
        if (!c) continue;
        try { return JSON.parse(c); } catch (_) { /* try the next shape */ }
    }
    /* A model writing code inside a JSON string often leaves a lone backslash where
       JSON allows none (a regex's \( for one; the first real visitor change failed
       on exactly that). Doubling those is what the model meant. */
    for (const c of candidates) {
        if (!c) continue;
        try { return JSON.parse(mendBackslashes(c)); } catch (_) { /* try the next shape */ }
    }
    /* A reply written over several lines, with the line breaks typed as they are
       inside the JSON string, where JSON wants them written as \n. */
    for (const c of candidates) {
        if (!c) continue;
        try { return JSON.parse(mendBackslashes(mendLineBreaks(c))); } catch (_) { /* try the next shape */ }
    }
    return null;
}

module.exports = { parseJson, mendLineBreaks };
