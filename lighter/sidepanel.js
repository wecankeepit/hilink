/**
 * sidepanel.js — Lighter side panel
 * Loads connected documents for side-by-side viewing.
 */

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "loadInSidePanel") {
    const frame = document.getElementById("frame");
    const placeholder = document.getElementById("placeholder");
    const title = document.getElementById("title");

    title.textContent = msg.title || "Connected Document";
    frame.src = msg.url;
    frame.style.display = "block";
    placeholder.style.display = "none";
  }
});
