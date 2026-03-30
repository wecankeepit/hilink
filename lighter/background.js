/**
 * background.js — Lighter service worker
 *
 * Handles cross-tab navigation and side panel management.
 */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "navigate") {
    handleNavigate(msg, sender);
  }
});

async function handleNavigate(msg, sender) {
  const currentTab = sender.tab;
  if (!currentTab) return;

  // Open the connected document in a new tab next to the current one
  chrome.tabs.create({
    url: msg.url,
    index: currentTab.index + 1,
    active: true,
  });
}

// Enable side panel (for future side-by-side view)
chrome.sidePanel?.setOptions?.({
  enabled: true,
});
