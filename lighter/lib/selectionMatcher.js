/**
 * selectionMatcher.js
 *
 * Maps hilink text selections to DOM ranges.
 * Given a string like "Little Lamb who made thee", finds the exact
 * location(s) in the page DOM and returns Range objects suitable
 * for wrapping with highlight elements.
 */

const SelectionMatcher = (() => {

  /**
   * Walk every text node under `root`, building a flat string and a
   * mapping from each character position back to its source text node
   * and local offset.
   */
  function buildTextMap(root) {
    const map = [];        // map[i] = { node, offset } for char i
    let flatText = "";
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const text = node.textContent;
      for (let i = 0; i < text.length; i++) {
        map.push({ node, offset: i });
      }
      flatText += text;
    }
    return { flatText, map };
  }

  /**
   * Normalize whitespace: collapse runs of whitespace (including newlines)
   * to single spaces and trim.
   */
  function normalizeWS(str) {
    return str.replace(/\s+/g, " ").trim();
  }

  /**
   * Find all occurrences of `query` in the page text under `root`.
   * Returns an array of DOM Range objects.
   *
   * Uses whitespace-normalized matching so that the query string
   * doesn't need to exactly match the DOM's whitespace.
   */
  function findTextRanges(root, query) {
    if (!query || query === "[FULL TEXT]") return [];

    const { flatText, map } = buildTextMap(root);

    // Build a normalized version of the flat text, tracking the mapping
    // from normalized positions back to original positions.
    const normToOrig = [];
    let normText = "";
    let inSpace = false;
    // Skip leading whitespace
    let started = false;
    for (let i = 0; i < flatText.length; i++) {
      const ch = flatText[i];
      if (/\s/.test(ch)) {
        if (started && !inSpace) {
          normToOrig.push(i);
          normText += " ";
          inSpace = true;
        }
      } else {
        started = true;
        inSpace = false;
        normToOrig.push(i);
        normText += ch;
      }
    }
    // Trim trailing space
    if (normText.endsWith(" ")) {
      normText = normText.slice(0, -1);
      normToOrig.pop();
    }

    const normQuery = normalizeWS(query);
    const ranges = [];
    let searchFrom = 0;

    while (true) {
      const idx = normText.indexOf(normQuery, searchFrom);
      if (idx === -1) break;

      const origStart = normToOrig[idx];
      const origEnd = normToOrig[idx + normQuery.length - 1];

      if (origStart === undefined || origEnd === undefined) break;

      const startInfo = map[origStart];
      const endInfo = map[origEnd];

      if (startInfo && endInfo) {
        try {
          const range = document.createRange();
          range.setStart(startInfo.node, startInfo.offset);
          range.setEnd(endInfo.node, endInfo.offset + 1);
          ranges.push(range);
        } catch (e) {
          // Range creation can fail if DOM has changed
        }
      }

      searchFrom = idx + normQuery.length;
    }

    return ranges;
  }

  /**
   * Wrap a Range with a <mark> element bearing the given hilink metadata.
   * Handles ranges that span multiple elements by using extractContents.
   */
  function wrapRange(range, hilinkId, color) {
    const mark = document.createElement("mark");
    mark.className = "hilink-mark";
    mark.dataset.hilinkId = hilinkId;
    mark.style.backgroundColor = color;

    try {
      range.surroundContents(mark);
    } catch (e) {
      // surroundContents fails when the range crosses element boundaries.
      // Fall back to extractContents + insertNode.
      try {
        const fragment = range.extractContents();
        mark.appendChild(fragment);
        range.insertNode(mark);
      } catch (e2) {
        // Last resort: skip this range
        return null;
      }
    }
    return mark;
  }

  return { findTextRanges, wrapRange, buildTextMap, normalizeWS };

})();
