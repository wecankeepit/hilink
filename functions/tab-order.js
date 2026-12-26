/* AUTO-SYNCED from public/tab-order.js by sync-modules.js — DO NOT EDIT here; edit the public/ copy and re-run `node sync-modules.js`. */
/**
 * tab-order — which tab comes first: the one that anyone used most recently.
 *
 * The order is one public Firestore document, site/tabs {order: [...]}. The
 * page reads it straight from Firestore (no function to wake up) and only the
 * tabUse function writes it. A tab counts as used when somebody clicks it or
 * runs it; opening the site does not count, or the first tab would stay first.
 * The order is applied once, before the tabs are shown, so no tab moves while
 * somebody is looking at it.
 *
 * Shared with functions/ (see sync-modules.js).
 */
(function (global) {
  "use strict";

  const TABS = ["contrastr", "vennr", "questionr", "treemappr", "atomizr", "deheadr",
    "factcheckr", "dependr", "transformr", "cleanr", "hilink"];

  /** A saved order made safe: unknown and repeated names dropped, missing tabs added at the end. */
  function cleanOrder(saved) {
    const known = (Array.isArray(saved) ? saved : []).filter((t) => TABS.includes(t));
    return [...new Set([...known, ...TABS])];
  }

  /** The order after `tab` is used. */
  function moveToFront(order, tab) {
    const o = cleanOrder(order);
    return TABS.includes(tab) ? [tab, ...o.filter((t) => t !== tab)] : o;
  }

  /** The order inside a Firestore REST reply, or null. */
  function orderFromReply(reply) {
    const values = reply && reply.fields && reply.fields.order &&
      reply.fields.order.arrayValue && reply.fields.order.arrayValue.values;
    return Array.isArray(values) ? cleanOrder(values.map((v) => v && v.stringValue)) : null;
  }

  const TabOrder = { TABS, cleanOrder, moveToFront, orderFromReply };
  if (typeof module !== "undefined" && module.exports) module.exports = TabOrder;
  if (global && typeof global === "object") global.TabOrder = TabOrder;
})(typeof window !== "undefined" ? window : globalThis);
