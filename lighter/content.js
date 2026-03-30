/**
 * content.js — Lighter content script
 *
 * Injected into every page. Checks if the page has hilinks.
 * Spacebar toggles highlight mode; arrow keys navigate connections;
 * hover shows tooltips.
 */

(() => {
  // ── State ──────────────────────────────────────────────────────────────
  let hilinkMode = false;
  let hilinkData = null;       // { role, docId, tables, connections }
  let injectedMarks = [];      // DOM elements we created
  let activeTooltip = null;
  let connectedDocs = { longer: [], shorter: [] }; // B's and Z's
  let longerIdx = 0;
  let shorterIdx = 0;

  // ── Highlighter color palette ──────────────────────────────────────────
  // Distinct pastel highlighter colors with good contrast.
  // Alpha handled via CSS; these are the base hues.
  const PALETTE = [
    "rgba(255, 235, 59, 0.35)",   // yellow
    "rgba(244, 143, 177, 0.35)",  // pink
    "rgba(129, 199, 132, 0.35)",  // green
    "rgba(100, 181, 246, 0.35)",  // blue
    "rgba(255, 183, 77, 0.35)",   // orange
    "rgba(186, 104, 200, 0.35)",  // purple
    "rgba(77, 208, 225, 0.35)",   // cyan
    "rgba(239, 108, 108, 0.35)",  // red
    "rgba(174, 213, 129, 0.35)",  // lime
    "rgba(149, 117, 205, 0.35)",  // deep purple
    "rgba(255, 213, 79, 0.35)",   // amber
    "rgba(77, 182, 172, 0.35)",   // teal
    "rgba(240, 98, 146, 0.35)",   // deep pink
    "rgba(121, 134, 203, 0.35)",  // indigo
    "rgba(255, 138, 101, 0.35)",  // deep orange
  ];

  function colorForHilink(idx) {
    return PALETTE[idx % PALETTE.length];
  }

  // Opaque versions for the tooltip color swatch
  function opaqueColorForHilink(idx) {
    return PALETTE[idx % PALETTE.length].replace("0.35)", "0.85)");
  }

  // ── Initialization ─────────────────────────────────────────────────────

  async function init() {
    try {
      // Try extension context first, fall back to relative path (standalone mode)
      let url;
      if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.getURL) {
        url = chrome.runtime.getURL("data/hilinks.json");
      } else {
        url = new URL("../data/hilinks.json", document.baseURI).href;
      }
      const resp = await fetch(url);
      const data = await resp.json();
      hilinkData = resolvePageRole(data);
    } catch (e) {
      // No hilink data available or fetch failed — extension is inert
      return;
    }

    if (!hilinkData) return;

    document.addEventListener("keydown", onKeyDown);
    showStatusBadge();
  }

  /**
   * Determine this page's role in the hilink graph.
   * Returns { role: "A"|"B", docId, tables, connections } or null.
   */
  function resolvePageRole(data) {
    const pageUrl = window.location.pathname;
    const pageTitle = document.title;

    for (const table of data.tables) {
      const matchesA =
        pageUrl.includes(table.docA.urlPattern) ||
        pageTitle.toLowerCase().includes(table.docA.title.toLowerCase());
      const matchesB =
        pageUrl.includes(table.docB.urlPattern) ||
        pageTitle.toLowerCase().includes(table.docB.title.toLowerCase());

      if (matchesA) {
        const partnerUrl = resolvePartnerUrl(table.docB.urlPattern);
        connectedDocs.longer.push({
          table,
          role: "A",
          partnerId: table.docB.id,
          partnerTitle: table.docB.title,
          partnerUrl,
        });
      }
      if (matchesB) {
        const partnerUrl = resolvePartnerUrl(table.docA.urlPattern);
        connectedDocs.shorter.push({
          table,
          role: "B",
          partnerId: table.docA.id,
          partnerTitle: table.docA.title,
          partnerUrl,
        });
      }
    }

    const allConnections = [...connectedDocs.longer, ...connectedDocs.shorter];
    if (allConnections.length === 0) return null;

    return {
      connections: allConnections,
      longer: connectedDocs.longer,
      shorter: connectedDocs.shorter,
    };
  }

  function resolvePartnerUrl(urlPattern) {
    return window.location.origin + urlPattern;
  }

  // ── Status badge ───────────────────────────────────────────────────────

  function showStatusBadge() {
    const nLinks =
      hilinkData.longer.length + hilinkData.shorter.length;
    const totalHilinks = hilinkData.connections.reduce(
      (sum, c) => sum + c.table.hilinks.length, 0
    );

    const badge = document.createElement("div");
    badge.id = "lighter-badge";
    badge.innerHTML = `
      <span class="lighter-badge-icon">◈</span>
      <span class="lighter-badge-text">
        ${totalHilinks} hilinks across ${nLinks} doc${nLinks > 1 ? "s" : ""}
        — press <kbd>Space</kbd>
      </span>
    `;
    document.body.appendChild(badge);
  }

  // ── Keyboard handler ───────────────────────────────────────────────────

  function onKeyDown(e) {
    // Ignore if user is typing in an input/textarea
    const tag = (e.target.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    if (e.target.isContentEditable) return;

    if (e.code === "Space" && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      toggleHilinkMode();
      return;
    }

    if (!hilinkMode) return;

    if (e.code === "ArrowRight") {
      e.preventDefault();
      if (e.getModifierState("Shift") || e.getModifierState("Alt")) {
        // Down+Right: cycle to next longer doc
        longerIdx = (longerIdx + 1) % Math.max(1, hilinkData.longer.length);
      }
      navigateTo("longer");
      return;
    }

    if (e.code === "ArrowLeft") {
      e.preventDefault();
      if (e.getModifierState("Shift") || e.getModifierState("Alt")) {
        shorterIdx = (shorterIdx + 1) % Math.max(1, hilinkData.shorter.length);
      }
      navigateTo("shorter");
      return;
    }
  }

  // ── Toggle highlight mode ──────────────────────────────────────────────

  function toggleHilinkMode() {
    hilinkMode = !hilinkMode;

    if (hilinkMode) {
      injectHighlights();
      updateBadgeState(true);
    } else {
      removeHighlights();
      updateBadgeState(false);
    }
  }

  function updateBadgeState(active) {
    const badge = document.getElementById("lighter-badge");
    if (!badge) return;
    if (active) {
      badge.classList.add("lighter-badge-active");
      const text = badge.querySelector(".lighter-badge-text");
      if (text) {
        const arrows = [];
        if (hilinkData.longer.length > 0) arrows.push("<kbd>→</kbd> " + hilinkData.longer[longerIdx].partnerTitle);
        if (hilinkData.shorter.length > 0) arrows.push("<kbd>←</kbd> " + hilinkData.shorter[shorterIdx].partnerTitle);
        text.innerHTML = arrows.join(" &nbsp;·&nbsp; ") + " &nbsp;·&nbsp; <kbd>Space</kbd> off";
      }
    } else {
      badge.classList.remove("lighter-badge-active");
      const nLinks = hilinkData.longer.length + hilinkData.shorter.length;
      const totalHilinks = hilinkData.connections.reduce(
        (sum, c) => sum + c.table.hilinks.length, 0
      );
      const text = badge.querySelector(".lighter-badge-text");
      if (text) {
        text.innerHTML = `${totalHilinks} hilinks across ${nLinks} doc${nLinks > 1 ? "s" : ""} — press <kbd>Space</kbd>`;
      }
    }
  }

  // ── Highlight injection ────────────────────────────────────────────────

  function injectHighlights() {
    removeHighlights();

    let globalIdx = 0;

    for (const conn of hilinkData.connections) {
      const hilinks = conn.table.hilinks;
      const side = conn.role === "A" ? "a" : "b";

      for (const hilink of hilinks) {
        const selections = hilink[side];
        const color = colorForHilink(globalIdx);
        const isFullText = selections.length === 1 && selections[0] === "[FULL TEXT]";

        if (isFullText) {
          injectFullTextHighlight(hilink, conn, globalIdx, color);
        } else {
          for (const sel of selections) {
            const ranges = SelectionMatcher.findTextRanges(document.body, sel);
            for (const range of ranges) {
              const mark = SelectionMatcher.wrapRange(range, hilink.id, color);
              if (mark) {
                mark.dataset.hilinkIdx = globalIdx;
                mark.dataset.hilinkTableSide = conn.role;
                mark.dataset.hilinkType = hilink.type;
                mark.dataset.hilinkScore = hilink.score;
                mark.dataset.hilinkDesc = hilink.description;
                mark.dataset.hilinkPartner = conn.role === "A"
                  ? hilink.b.join(" /// ")
                  : hilink.a.join(" /// ");
                mark.dataset.hilinkPartnerDoc = conn.role === "A"
                  ? conn.table.docB.title
                  : conn.table.docA.title;
                mark.addEventListener("mouseenter", onMarkHover);
                mark.addEventListener("mouseleave", onMarkLeave);
                injectedMarks.push(mark);
              }
            }
          }
        }

        globalIdx++;
      }
    }
  }

  function injectFullTextHighlight(hilink, conn, globalIdx, color) {
    // For [FULL TEXT], add a subtle left-border indicator rather than
    // highlighting everything (which would be unreadable).
    const indicator = document.createElement("div");
    indicator.className = "hilink-fulltext-indicator";
    indicator.dataset.hilinkIdx = globalIdx;
    indicator.dataset.hilinkType = hilink.type;
    indicator.dataset.hilinkScore = hilink.score;
    indicator.dataset.hilinkDesc = hilink.description;
    indicator.dataset.hilinkPartnerDoc = conn.role === "A"
      ? conn.table.docB.title
      : conn.table.docA.title;
    indicator.style.borderLeftColor = color.replace("0.35)", "0.7)");
    indicator.title = `[FULL TEXT] ${hilink.type} (${hilink.score})`;
    indicator.addEventListener("mouseenter", onMarkHover);
    indicator.addEventListener("mouseleave", onMarkLeave);

    // Wrap the body content
    const bodyChildren = Array.from(document.body.children).filter(
      (el) => !el.id?.startsWith("lighter-") && !el.classList?.contains("hilink-fulltext-indicator")
    );
    if (bodyChildren.length > 0) {
      const first = bodyChildren[0];
      document.body.insertBefore(indicator, first);
      for (const child of bodyChildren) {
        indicator.appendChild(child);
      }
    }
    injectedMarks.push(indicator);
  }

  function removeHighlights() {
    // Remove full-text indicators (unwrap their children back to body)
    const fullTextIndicators = document.querySelectorAll(".hilink-fulltext-indicator");
    for (const indicator of fullTextIndicators) {
      const parent = indicator.parentNode;
      while (indicator.firstChild) {
        parent.insertBefore(indicator.firstChild, indicator);
      }
      parent.removeChild(indicator);
    }

    // Unwrap <mark> elements
    const marks = document.querySelectorAll("mark.hilink-mark");
    for (const mark of marks) {
      const parent = mark.parentNode;
      while (mark.firstChild) {
        parent.insertBefore(mark.firstChild, mark);
      }
      parent.removeChild(mark);
      parent.normalize(); // merge adjacent text nodes
    }

    injectedMarks = [];
    dismissTooltip();
  }

  // ── Hover tooltips ─────────────────────────────────────────────────────

  function onMarkHover(e) {
    const el = e.currentTarget;
    dismissTooltip();

    const idx = parseInt(el.dataset.hilinkIdx, 10);
    const type = el.dataset.hilinkType;
    const score = el.dataset.hilinkScore;
    const desc = el.dataset.hilinkDesc;
    const partner = el.dataset.hilinkPartner || "[FULL TEXT]";
    const partnerDoc = el.dataset.hilinkPartnerDoc;
    const color = opaqueColorForHilink(idx);

    const tooltip = document.createElement("div");
    tooltip.id = "lighter-tooltip";
    tooltip.innerHTML = `
      <div class="lighter-tooltip-header">
        <span class="lighter-tooltip-swatch" style="background:${color}"></span>
        <span class="lighter-tooltip-type">${type}</span>
        <span class="lighter-tooltip-score">(${score})</span>
        <span class="lighter-tooltip-doc">→ ${partnerDoc}</span>
      </div>
      <div class="lighter-tooltip-desc">${desc}</div>
      ${partner !== "[FULL TEXT]" ? `<div class="lighter-tooltip-partner">"${truncate(partner, 120)}"</div>` : ""}
    `;

    document.body.appendChild(tooltip);
    positionTooltip(tooltip, el);
    activeTooltip = tooltip;
  }

  function onMarkLeave() {
    dismissTooltip();
  }

  function dismissTooltip() {
    if (activeTooltip) {
      activeTooltip.remove();
      activeTooltip = null;
    }
  }

  function positionTooltip(tooltip, anchor) {
    const rect = anchor.getBoundingClientRect();
    const tooltipRect = tooltip.getBoundingClientRect();

    let top = rect.bottom + window.scrollY + 8;
    let left = rect.left + window.scrollX;

    // Keep within viewport
    if (left + tooltipRect.width > window.innerWidth - 16) {
      left = window.innerWidth - tooltipRect.width - 16;
    }
    if (left < 8) left = 8;

    tooltip.style.top = top + "px";
    tooltip.style.left = left + "px";
  }

  function truncate(str, maxLen) {
    return str.length > maxLen ? str.slice(0, maxLen) + "…" : str;
  }

  // ── Navigation ─────────────────────────────────────────────────────────

  function navigateTo(direction) {
    const list = direction === "longer" ? hilinkData.longer : hilinkData.shorter;
    const idx = direction === "longer" ? longerIdx : shorterIdx;
    if (list.length === 0) return;

    const conn = list[idx];

    // Extension mode: message the background script
    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
      chrome.runtime.sendMessage({
        type: "navigate",
        url: conn.partnerUrl,
        title: conn.partnerTitle,
      });
    } else {
      // Standalone mode: navigate directly
      window.location.href = conn.partnerUrl;
    }
  }

  // ── Boot ───────────────────────────────────────────────────────────────

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

})();
