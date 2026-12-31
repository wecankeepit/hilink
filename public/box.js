/**
 * The wikiware box at the foot of the page: a visitor asks about hilink, says what they think of it or changes how it looks, in their own
 * browser only. It is shared with the sibling sites (wikiware/, never edited here) and asks through the same AI account as the tools.
 *
 * The page holds people's own documents. So a model gets only the words on controls outside data-private, and the record of a visit
 * holds shapes and no words.
 */
import { BLOOMWINNOW } from "./wikiware/account.js";
import { startSite } from "./wikiware/site.js";

const DRAFT_KEY = "hilink-box-draft";

const box = startSite({
  name: "hilink",
  server: "https://us-central1-your-project-id.cloudfunctions.net/wikiware",
  ai: window.hilinkAi,
  tab: BLOOMWINNOW.tab,
  answers: ".main-content",
  words: "controls",
  watch: { words: "public" },
  protect: ["#auth-status-btn", "#ai-note", "#auth-overlay", "#header-stop-btn", ".settings-footer"],
  suggestions: ["What does treemappr show?", "Make the text larger", "Give it a warm paper look"],
});

try {
  const draft = sessionStorage.getItem(DRAFT_KEY);
  sessionStorage.removeItem(DRAFT_KEY);
  if (draft) box.open(draft);
} catch (_) { /* nothing was kept */ }
