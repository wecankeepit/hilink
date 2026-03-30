/* ═══════════════════════════════════════════════════════════════════════
   hilink web app — main application logic
   ═══════════════════════════════════════════════════════════════════════ */

(() => {
  "use strict";

  // ═════════════════════════════════════════════════════════════════════
  // CONFIGURATION
  // ═════════════════════════════════════════════════════════════════════

  const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
  const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
  const OR_AUTH_URL = "https://openrouter.ai/auth";
  const OR_KEY_EXCHANGE_URL = "https://openrouter.ai/api/v1/auth/keys";

  const DEFAULT_MAX_HILINKS = 50;
  const HARD_CAP = 50;
  const MAX_RETRIES = 3;
  const STORAGE_KEY = "hilink-state";

  const TYPE_TOOLTIPS = {
    nest: "Nest — One selection is semantically broader and encompasses the other.\nCovers: part-whole, type-instance, abstraction-concretization, category membership, structural containment.\nExamples: \"Bird\" nests inside \"Animal.\" A stanza nests inside a poem.",
    touch: "Touch — Selections have semantic proximity that tends to align (pull) or repulse (push).\nCovers: referential identity, synonymy, antonymy, causation, co-occurrence, domain association, narrative adjacency.\nPull: \"Rain\" and \"umbrella\" co-occur causally. Push: \"Innocence\" and \"experience\" are semantic opposites.",
    echo: "Echo — Selections relate in form more than semantics, such that the feeling, sound, or look evoked by each has proximity.\nCovers: rhyme, meter, visual isomorphism, structural parallelism, emotional resonance, metaphorical mapping.\nExamples: \"Moon\" / \"June\" (rhyme). A lullaby's rhythm vs. a war march's rhythm (formal contrast).",
  };

  const SCORE_TOOLTIP = "Aims to estimate marginal connection strength added by hilink (scale 1 to 100)";

  const LUCKY_DOC_A = `# The Lamb
## William Blake (Songs of Innocence, 1789)

Little Lamb who made thee
Dost thou know who made thee
Gave thee life & bid thee feed.
By the stream & o'er the mead;
Gave thee clothing of delight,
Softest clothing wooly bright;
Gave thee such a tender voice,
Making all the vales rejoice!
Little Lamb who made thee
Dost thou know who made thee

Little Lamb I'll tell thee,
Little Lamb I'll tell thee!
He is called by thy name,
For he calls himself a Lamb:
He is meek & he is mild,
He became a little child:
I a child & thou a lamb,
We are called by his name.
Little Lamb God bless thee.
Little Lamb God bless thee.`;

  const LUCKY_DOC_B = `# The Tyger
## William Blake (Songs of Experience, 1794)

Tyger Tyger, burning bright,
In the forests of the night;
What immortal hand or eye,
Could frame thy fearful symmetry?

In what distant deeps or skies,
Burnt the fire of thine eyes?
On what wings dare he aspire?
What the hand, dare seize the fire?

And what shoulder, & what art,
Could twist the sinews of thy heart?
And when thy heart began to beat,
What dread hand? & what dread feet?

What the hammer? what the chain,
In what furnace was thy brain?
What the anvil? what dread grasp,
Dare its deadly terrors clasp!

When the stars threw down their spears
And water'd heaven with their tears:
Did he smile his work to see?
Did he who made the Lamb make thee?

Tyger Tyger burning bright,
In the forests of the night:
What immortal hand or eye,
Dare frame thy fearful symmetry?`;

  const FIREBASE_CONFIG = {
    apiKey: "YOUR_FIREBASE_API_KEY",
    authDomain: "your-project-id.firebaseapp.com",
    projectId: "your-project-id",
    storageBucket: "your-project-id.firebasestorage.app",
    messagingSenderId: "YOUR_SENDER_ID",
    appId: "YOUR_FIREBASE_APP_ID",
  };

  // ═════════════════════════════════════════════════════════════════════
  // STATE
  // ═════════════════════════════════════════════════════════════════════

  const state = {
    apiKey: "",
    oauthConnected: false,
    selectedModel: "",
    models: [],
    generating: false,
    abortController: null,
    hilinks: [],
    currentGenId: null,
    firestoreAvailable: false,
    highlightsVisible: true,
    aIsFirst: true,
    toggledOff: new Set(),
  };

  let db = null;

  // ═════════════════════════════════════════════════════════════════════
  // PERSISTENCE
  // ═════════════════════════════════════════════════════════════════════

  function saveState() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          apiKey: state.apiKey,
          oauthConnected: state.oauthConnected,
          selectedModel: state.selectedModel,
        })
      );
    } catch (_) {}
  }

  function loadState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      state.apiKey = saved.apiKey || "";
      state.oauthConnected = saved.oauthConnected || false;
      state.selectedModel = saved.selectedModel || "";
    } catch (_) {}
  }

  // ═════════════════════════════════════════════════════════════════════
  // FIREBASE
  // ═════════════════════════════════════════════════════════════════════

  async function initFirebase() {
    if (!FIREBASE_CONFIG.apiKey) {
      console.log("[Firebase] No config — running without persistence.");
      return;
    }
    try {
      firebase.initializeApp(FIREBASE_CONFIG);
      db = firebase.firestore();
      await firebase.auth().signInAnonymously();
      state.firestoreAvailable = true;
      console.log("[Firebase] Initialized with anonymous auth.");
    } catch (e) {
      console.warn("[Firebase] Init failed:", e.message);
    }
  }

  async function createGeneration(data) {
    if (!db) return null;
    try {
      const uid = firebase.auth().currentUser?.uid;
      const ref = await db.collection("generations").add({
        ...data,
        userId: uid || null,
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
      return ref.id;
    } catch (e) {
      console.warn("[Firestore] Create failed:", e.message);
      return null;
    }
  }

  async function updateGeneration(id, data) {
    if (!db || !id) return;
    try {
      await db.collection("generations").doc(id).update({
        ...data,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
    } catch (e) {
      console.warn("[Firestore] Update failed:", e.message);
    }
  }

  // ═════════════════════════════════════════════════════════════════════
  // OPENROUTER AUTH
  // ═════════════════════════════════════════════════════════════════════

  function generateCodeVerifier(length = 128) {
    const chars =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
    const arr = crypto.getRandomValues(new Uint8Array(length));
    return Array.from(arr, (b) => chars[b % chars.length]).join("");
  }

  async function generateCodeChallenge(verifier) {
    const data = new TextEncoder().encode(verifier);
    const digest = await crypto.subtle.digest("SHA-256", data);
    return btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  }

  async function startOAuthLogin() {
    try {
      const codeVerifier = generateCodeVerifier();
      sessionStorage.setItem("or_code_verifier", codeVerifier);

      const codeChallenge = await generateCodeChallenge(codeVerifier);
      const callbackUrl =
        window.location.origin + window.location.pathname;
      sessionStorage.setItem("or_callback_url", callbackUrl);

      const authUrl = `${OR_AUTH_URL}?callback_url=${encodeURIComponent(callbackUrl)}&code_challenge=${codeChallenge}&code_challenge_method=S256`;
      window.location.href = authUrl;
    } catch (err) {
      showAuthError("Failed to start OpenRouter login: " + err.message);
    }
  }

  async function handleOAuthCallback() {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    if (!code) return false;

    const cleanUrl = window.location.origin + window.location.pathname;
    window.history.replaceState({}, "", cleanUrl);

    const codeVerifier = sessionStorage.getItem("or_code_verifier");
    if (!codeVerifier) {
      console.warn("[OAuth] Code present but no verifier — stale callback.");
      return false;
    }

    sessionStorage.removeItem("or_code_verifier");
    sessionStorage.removeItem("or_callback_url");

    try {
      const res = await fetch(OR_KEY_EXCHANGE_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code,
          code_verifier: codeVerifier,
          code_challenge_method: "S256",
        }),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        showAuthError(
          `Key exchange failed (${res.status}). Try pasting your key manually.`
        );
        return false;
      }

      const data = await res.json();
      if (!data.key) {
        showAuthError("No key received from OpenRouter.");
        return false;
      }

      state.apiKey = data.key;
      state.oauthConnected = true;
      saveState();
      updateAuthUI();
      console.log("[OAuth] Connected via OpenRouter OAuth.");
      return true;
    } catch (err) {
      showAuthError("Key exchange error: " + err.message);
      return false;
    }
  }

  async function validateApiKey(key) {
    try {
      const res = await fetch(OPENROUTER_MODELS_URL, {
        headers: {
          Authorization: `Bearer ${key}`,
          "HTTP-Referer": window.location.origin,
          "X-Title": "hilink",
        },
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  // ═════════════════════════════════════════════════════════════════════
  // MODEL FETCHING & SELECTION
  // ═════════════════════════════════════════════════════════════════════

  async function fetchModels() {
    try {
      const res = await fetch(OPENROUTER_MODELS_URL, {
        headers: {
          Authorization: `Bearer ${state.apiKey}`,
          "HTTP-Referer": window.location.origin,
          "X-Title": "hilink",
        },
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const data = await res.json();
      state.models = data.data
        .map((m) => ({
          id: m.id,
          name: m.name || m.id,
          context: m.context_length || 0,
          pricing: m.pricing,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));

      return state.models;
    } catch (e) {
      console.error("[Models] Fetch failed:", e);
      throw e;
    }
  }

  function renderModelList(filter = "") {
    const listEl = $("model-list");
    const query = filter.toLowerCase().trim();

    const filtered = query
      ? state.models.filter(
          (m) =>
            m.id.toLowerCase().includes(query) ||
            m.name.toLowerCase().includes(query)
        )
      : state.models;

    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="model-list-loading">${
        state.models.length === 0 ? "Loading models..." : "No models match your search."
      }</div>`;
      return;
    }

    listEl.innerHTML = filtered
      .map(
        (m) => `
      <div class="model-item${m.id === state.selectedModel ? " selected" : ""}"
           data-model-id="${escHtml(m.id)}">
        <div>
          <div class="model-item-name">${escHtml(m.name)}</div>
          <div class="model-item-id">${escHtml(m.id)}</div>
        </div>
        <div class="model-item-context">${
          m.context ? Math.round(m.context / 1000) + "k ctx" : ""
        }</div>
      </div>
    `
      )
      .join("");

    listEl.querySelectorAll(".model-item").forEach((el) => {
      el.addEventListener("click", () => {
        state.selectedModel = el.dataset.modelId;
        saveState();
        updateModelDisplay();
        closeOverlay("model-overlay");

        if (state._pendingGeneration) {
          state._pendingGeneration = false;
          startGeneration();
        }
      });
    });
  }

  // ═════════════════════════════════════════════════════════════════════
  // HILINK PROMPT (adapted from hilink.js for OpenRouter)
  // ═════════════════════════════════════════════════════════════════════

  function buildPrompt(docA, docB, existingTable) {
    return `You are building a "hilink table" — a structured table of bidirectional connections between two documents. A hilink is a generalized hyperlink: it is bidirectional and connects any subset of text in Document A with any subset of text in Document B (including discontinuous and full-document subsets).

## Document A (shorter)
\`\`\`
${docA}
\`\`\`

## Document B (longer)
\`\`\`
${docB}
\`\`\`

## Existing hilinks so far
| ID | A | B | TYPE | SCORE | DESCRIPTION |
|----|---|---|------|-------|-------------|
${existingTable}

## Connection types
Classify each hilink by working through these questions **in order**. Stop at the first "yes":

**1. Nest** — Do these selections relate to each other semantically, such that one is broader and encompasses the other?
Covers: part-whole, type-instance, abstraction-concretization, category membership, structural containment.
- Examples: "Bird" nests inside "Animal." A stanza nests inside a poem. A specific API parameter nests inside the tool's description.

**2. Touch** — Do these selections relate to each other semantically, such that their meanings have proximity that tends to **align (pull)** or **repulse (push)**?
Covers: referential identity (same entity/concept), synonymy, antonymy, causation, co-occurrence, domain association, narrative adjacency.
- Pull examples: "Crossref" in A and "Crossref" in B refer to the same entity. "Rain" and "umbrella" co-occur causally. "Meek" and "mild" are near-synonyms.
- Push examples: "Innocence" and "experience" are semantic opposites. "Creation as gift" vs. "creation as forging" are contrasting conceptions of the same concept.
- Key rule: When two selections refer to the same entity, concept, or closely related meaning — even if their phrasing is also similar — classify as **touch**, not echo.

**3. Echo** — Do these selections relate to each other in **form more than semantics**, such that the feeling, sound, or look evoked by each has proximity that tends to **align (pull)** or **repulse (push)**?
Covers: rhyme, meter, visual isomorphism, structural parallelism, emotional resonance, metaphorical mapping between unrelated domains.
- Pull examples: "Moon" / "June" (rhyme). A spiral galaxy / a hurricane (visual isomorphism). Identical sentence structure used for different content.
- Push examples: A lullaby's rhythm vs. a war march's rhythm (formal contrast). Gentle pastoral imagery vs. industrial imagery used in parallel positions.
- Key rule: Echo is for connections where the *meanings* diverge but the *forms* resonate. If the meanings also align, it's probably touch.

## Selection scale
Each selection (A and B independently) operates at one of these scale levels:
1. **Word** — a single word or token
2. **Phrase** — a phrase, clause, or fragment (sub-sentence)
3. **Line/Sentence** — one or more complete lines or sentences
4. **Block** — a paragraph, stanza, section, or multi-paragraph span
5. **Full text** — the entire document (represented as \`[FULL TEXT]\`)

Selections can also be **discontinuous**: non-adjacent spans from the same document, joined by \`///\` in the output.

The A and B selections do NOT need to be the same scale. A single word in A can connect to [FULL TEXT] of B.

## Your task

### Step 1: Assess structural depth
Before searching for connections, assess how many **distinct levels of organization** carry independent semantic or aesthetic content in each document. A structurally deep document (e.g., a novel, a poem, an essay) has many nested levels — individual word choices, phrases, sentences, paragraphs, sections, and the whole — where each level carries meaning that the others don't. A structurally flat document (e.g., a list of names, a table of values) has one dominant level where nearly all the semantic payload lives (e.g., the row).

The structural depth of the document pair **bounds** the useful range of connection scales. When both documents are structurally flat with a single dominant level, most hilinks should operate at that level, achieving breadth by covering different items. Connections that group across items at a level the documents don't natively encode (e.g., "these rows share a property") are analytical commentary *about* the documents rather than structural mappings *between* them — valid but lower priority than covering the dominant level first. When documents are structurally deep, hilinks should span the full range of levels that carry independent meaning.

### Step 2: Reflect
Consider the full landscape of genuine connections between Document A and Document B, calibrated to the structural depth you identified. Use web search grounding for world knowledge when helpful. For structurally flat documents, prioritize systematic coverage of the dominant level. For structurally deep documents, think broadly across all scales.

### Step 3: Evaluate and select
From that landscape, identify the single connection that would add the most **marginal information value** to the table — the one that, if added, would most improve a reader's understanding of the relationship between these two documents, given what the table already captures.

**Scoring guidance (SCORE: 1–100):**
- **90–100**: A connection that is central to understanding the relationship between these documents. Highly specific, non-obvious, or structurally important.
- **70–89**: A clearly genuine and informative connection that adds meaningful new understanding.
- **50–69**: A real connection, but one that adds only modest new understanding — perhaps because it's partially redundant with existing hilinks, or because it's a secondary/minor relationship.
- **30–49**: A technically valid connection that adds little new understanding. The table is nearing saturation for these documents.
- **1–29**: A stretch, trivial, or nearly redundant connection. The table is effectively complete.

**Critical scoring principle**: Score reflects how much NEW understanding this hilink provides given what's already in the table. Merely descriptive surface observations (e.g., "both are lists," "both are poems") have low value because they tell the reader nothing beyond what is immediately visible. However, **explanatory full-text connections** that reveal *why* the documents share content — a common origin, shared purpose, causal relationship, or overarching structural parallel — can be highly valuable even at the whole-document scale. The distinction is between description ("these look alike") and explanation ("these share a common origin/purpose").

**Non-redundancy** is a hard constraint: never duplicate a connection already in the table, even in different words. **Scale and type diversity** are soft preferences calibrated to structural depth: for deep documents, prefer connections that fill scale gaps; for flat documents, prefer connections that fill coverage gaps at the dominant level.

### Step 4: Decide whether to continue or stop
If no remaining connection is genuinely notable and distinct from the existing table — if you would be forcing or stretching to find something — respond in this format:
EXHAUSTED: <brief justification explaining why the connection space is saturated>

This is a correct and expected outcome, not a failure. A table of 3 hilinks for weakly related documents is just as valid as a table of 20 hilinks for deeply intertwined ones. The number of hilinks IS the relatedness metric.

## Response format
If a genuine connection remains, respond with EXACTLY five lines, no other text:
A: <exact quote(s) from Document A, joined by " /// " if discontinuous, or [FULL TEXT]>
B: <exact quote(s) from Document B, joined by " /// " if discontinuous, or [FULL TEXT]>
TYPE: <nest, touch, or echo>
SCORE: <1–100 integer>
DESCRIPTION: <brief description of the nature of this connection>

If no genuine connection remains, respond with exactly:
EXHAUSTED: <brief justification>`;
  }

  function esc(s) {
    return s.replace(/\|/g, "\\|");
  }

  function parseHilinkResponse(text, id) {
    const lines = text.split("\n").filter((l) => l.trim());
    let a = "", b = "", type = "", score = 0, desc = "";

    for (const line of lines) {
      if (line.startsWith("A:")) a = line.replace(/^A:\s*/, "").trim();
      else if (line.startsWith("B:")) b = line.replace(/^B:\s*/, "").trim();
      else if (line.startsWith("TYPE:"))
        type = line.replace(/^TYPE:\s*/, "").trim().toLowerCase();
      else if (line.startsWith("SCORE:"))
        score = parseInt(line.replace(/^SCORE:\s*/, "").trim(), 10) || 0;
      else if (line.startsWith("DESCRIPTION:"))
        desc = line.replace(/^DESCRIPTION:\s*/, "").trim();
    }

    if (!a || !b || !type) {
      const parts = lines.slice(0, 5);
      a = a || parts[0] || "(unparsed)";
      b = b || parts[1] || "(unparsed)";
      type = type || parts[2] || "(unparsed)";
    }
    desc = desc || "(no description)";

    return { id, a, b, type, score, desc };
  }

  // ═════════════════════════════════════════════════════════════════════
  // OPENROUTER API CALLS
  // ═════════════════════════════════════════════════════════════════════

  async function callOpenRouter(prompt, signal) {
    const modelId = state.selectedModel + ":online";

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        const res = await fetch(OPENROUTER_API_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${state.apiKey}`,
            "Content-Type": "application/json",
            "HTTP-Referer": window.location.origin,
            "X-Title": "hilink",
          },
          body: JSON.stringify({
            model: modelId,
            messages: [{ role: "user", content: prompt }],
            temperature: 1.0,
          }),
          signal,
        });

        if (res.status === 429 || res.status >= 500) {
          if (attempt === MAX_RETRIES) {
            throw new Error(`API error ${res.status} after ${MAX_RETRIES} retries`);
          }
          const wait = Math.min(3000 * Math.pow(2, attempt - 1), 15000);
          await sleep(wait);
          continue;
        }

        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(
            errData.error?.message || `HTTP ${res.status}`
          );
        }

        const data = await res.json();
        if (!data.choices || data.choices.length === 0) {
          throw new Error("No response from model");
        }

        return data.choices[0].message.content;
      } catch (e) {
        if (e.name === "AbortError") throw e;
        if (attempt === MAX_RETRIES) throw e;
        const wait = Math.min(3000 * Math.pow(2, attempt - 1), 15000);
        await sleep(wait);
      }
    }
  }

  // ═════════════════════════════════════════════════════════════════════
  // GENERATION ENGINE
  // ═════════════════════════════════════════════════════════════════════

  async function startGeneration() {
    const doc1 = $("doc1-input").value.trim();
    const doc2 = $("doc2-input").value.trim();

    if (!doc1 || !doc2) {
      alert("Please enter text in both document fields.");
      return;
    }

    if (!state.apiKey) {
      state._pendingGeneration = true;
      showOverlay("auth-overlay");
      return;
    }

    if (!state.selectedModel) {
      state._pendingGeneration = true;
      openModelSelector();
      return;
    }

    const selectVal = $("max-hilinks-select").value;
    const autoMode = selectVal === "auto";
    const maxHilinks = autoMode ? HARD_CAP : parseInt(selectVal, 10);

    const aIsFirst = doc1.length <= doc2.length;
    state.aIsFirst = aIsFirst;
    const docA = aIsFirst ? doc1 : doc2;
    const docB = aIsFirst ? doc2 : doc1;

    state.generating = true;
    state.hilinks = [];
    state.highlightsVisible = true;
    state.abortController = new AbortController();

    $("label-1").textContent = aIsFirst ? "Document A (shorter)" : "Document B (longer)";
    $("label-2").textContent = aIsFirst ? "Document B (longer)" : "Document A (shorter)";

    switchToRenderedView(doc1, doc2);
    showGenerationUI(autoMode ? null : maxHilinks);

    const genId = await createGeneration({
      doc1,
      doc2,
      docA,
      docB,
      aIsDoc1: aIsFirst,
      model: state.selectedModel,
      maxHilinks: autoMode ? "auto" : maxHilinks,
      status: "generating",
      hilinks: [],
    });
    state.currentGenId = genId;

    let stopReason = "cap";
    let stopDetail = `Reached cap of ${maxHilinks}.`;

    try {
      for (let i = 0; i < maxHilinks; i++) {
        if (!state.generating) {
          stopReason = "stopped";
          stopDetail = "Stopped by user.";
          break;
        }

        const existing =
          state.hilinks.length === 0
            ? "None yet."
            : state.hilinks
                .map(
                  (h) =>
                    `| ${h.id} | ${esc(h.a)} | ${esc(h.b)} | ${h.type} | ${h.score} | ${esc(h.desc)} |`
                )
                .join("\n");

        const prompt = buildPrompt(docA, docB, existing);

        if (autoMode) {
          updateStatus(`Generating hilink ${i + 1}...`, null, null);
        } else {
          updateStatus(`Generating hilink ${i + 1}/${maxHilinks}...`, i, maxHilinks);
        }

        const text = await callOpenRouter(prompt, state.abortController.signal);
        const trimmed = text.trim();

        if (trimmed.startsWith("EXHAUSTED")) {
          stopReason = "exhausted";
          stopDetail =
            trimmed.replace(/^EXHAUSTED:\s*/, "").trim() ||
            "Connection space saturated.";
          break;
        }

        const parsed = parseHilinkResponse(trimmed, i + 1);

        state.hilinks.push(parsed);

        addHilinkRow(parsed);
        highlightHilink(parsed, i, aIsFirst);

        await updateGeneration(genId, {
          hilinks: state.hilinks,
        });
      }
    } catch (e) {
      if (e.name === "AbortError") {
        stopReason = "stopped";
        stopDetail = "Stopped by user.";
      } else {
        stopReason = "error";
        stopDetail = e.message;
        console.error("[Generation] Error:", e);
      }
    }

    state.generating = false;

    await updateGeneration(genId, {
      hilinks: state.hilinks,
      status: stopReason === "error" ? "error" : "completed",
      stopReason,
      stopDetail,
    });

    updateStatus(
      `Done — ${state.hilinks.length} hilinks. ${stopReason}: ${stopDetail}`,
      state.hilinks.length,
      state.hilinks.length
    );
    showFooter(state.hilinks.length, stopReason, stopDetail);
    finishGenerationUI();
  }

  function stopGeneration() {
    state.generating = false;
    if (state.abortController) {
      state.abortController.abort();
    }
  }

  // ═════════════════════════════════════════════════════════════════════
  // SELECTION MATCHER (adapted from lighter/selectionMatcher.js)
  // ═════════════════════════════════════════════════════════════════════

  function buildTextMap(root) {
    const map = [];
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

  function normalizeWS(str) {
    return str.replace(/\s+/g, " ").trim();
  }

  function findTextRanges(root, query) {
    if (!query || query === "[FULL TEXT]") return [];

    const { flatText, map } = buildTextMap(root);

    const normToOrig = [];
    let normText = "";
    let inSpace = false;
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
        } catch (_) {}
      }

      searchFrom = idx + normQuery.length;
    }

    return ranges;
  }

  function wrapRange(range, hilinkId, color) {
    const mark = document.createElement("mark");
    mark.className = "hilink-mark";
    mark.dataset.hilinkId = hilinkId;
    mark.style.backgroundColor = color;

    try {
      range.surroundContents(mark);
    } catch (_) {
      try {
        const fragment = range.extractContents();
        mark.appendChild(fragment);
        range.insertNode(mark);
      } catch (_2) {
        return null;
      }
    }
    return mark;
  }

  // ═════════════════════════════════════════════════════════════════════
  // HIGHLIGHTING
  // ═════════════════════════════════════════════════════════════════════

  const PALETTE = [
    "rgba(255, 235, 59, 0.35)",
    "rgba(244, 143, 177, 0.35)",
    "rgba(129, 199, 132, 0.35)",
    "rgba(100, 181, 246, 0.35)",
    "rgba(255, 183, 77, 0.35)",
    "rgba(186, 104, 200, 0.35)",
    "rgba(77, 208, 225, 0.35)",
    "rgba(239, 108, 108, 0.35)",
    "rgba(174, 213, 129, 0.35)",
    "rgba(149, 117, 205, 0.35)",
    "rgba(255, 213, 79, 0.35)",
    "rgba(77, 182, 172, 0.35)",
    "rgba(240, 98, 146, 0.35)",
    "rgba(121, 134, 203, 0.35)",
    "rgba(255, 138, 101, 0.35)",
  ];

  function colorForHilink(idx) {
    return PALETTE[idx % PALETTE.length];
  }

  function opaqueColor(idx) {
    return PALETTE[idx % PALETTE.length].replace("0.35)", "0.85)");
  }

  function highlightHilink(hilink, idx, aIsFirst) {
    const color = colorForHilink(idx);

    const docAEl = aIsFirst ? $("doc1-rendered") : $("doc2-rendered");
    const docBEl = aIsFirst ? $("doc2-rendered") : $("doc1-rendered");

    highlightSide(docAEl, hilink.a, hilink, idx, color, "A");
    highlightSide(docBEl, hilink.b, hilink, idx, color, "B");
  }

  function highlightSide(containerEl, selectionStr, hilink, idx, color, side) {
    if (selectionStr === "[FULL TEXT]") {
      injectFullTextIndicator(containerEl, hilink, idx, color);
      return;
    }

    const segments = selectionStr.split(" /// ").map((s) => s.trim());

    for (const seg of segments) {
      const ranges = findTextRanges(containerEl, seg);
      for (const range of ranges) {
        const mark = wrapRange(range, hilink.id, color);
        if (mark) {
          mark.dataset.hilinkIdx = idx;
          mark.dataset.hilinkType = hilink.type;
          mark.dataset.hilinkScore = hilink.score;
          mark.dataset.hilinkDesc = hilink.desc;
          mark.dataset.hilinkSide = side;
          mark.dataset.hilinkPartner =
            side === "A" ? hilink.b : hilink.a;
          mark.addEventListener("mouseenter", onMarkHover);
          mark.addEventListener("mouseleave", onMarkLeave);
          mark.addEventListener("click", onMarkClick);
        }
      }
    }
  }

  function injectFullTextIndicator(containerEl, hilink, idx, color) {
    const wrapper = document.createElement("div");
    wrapper.className = "hilink-fulltext-indicator";
    wrapper.style.borderLeftColor = color.replace("0.35)", "0.7)");
    wrapper.dataset.hilinkIdx = idx;
    wrapper.dataset.hilinkType = hilink.type;
    wrapper.dataset.hilinkScore = hilink.score;
    wrapper.dataset.hilinkDesc = hilink.desc;
    wrapper.title = `[FULL TEXT] ${hilink.type} (${hilink.score})`;
    wrapper.addEventListener("mouseenter", onMarkHover);
    wrapper.addEventListener("mouseleave", onMarkLeave);

    const children = Array.from(containerEl.children).filter(
      (el) => !el.classList.contains("hilink-fulltext-indicator")
    );
    if (children.length > 0) {
      containerEl.insertBefore(wrapper, children[0]);
      for (const child of children) {
        wrapper.appendChild(child);
      }
    }
  }

  // ── Tooltips ────────────────────────────────────────────────────────

  let activeTooltip = null;

  function isHilinkHidden(hilinkId) {
    return !state.highlightsVisible || state.toggledOff.has(String(hilinkId));
  }

  function onMarkHover(e) {
    const el = e.currentTarget;
    dismissTooltip();

    const idx = parseInt(el.dataset.hilinkIdx, 10);
    const type = el.dataset.hilinkType;
    const score = el.dataset.hilinkScore;
    const desc = el.dataset.hilinkDesc;
    const partner = el.dataset.hilinkPartner || "[FULL TEXT]";
    const color = opaqueColor(idx);
    const bgColor = colorForHilink(idx);
    const hilinkId = el.dataset.hilinkId;

    if (isHilinkHidden(hilinkId)) {
      setHilinkMarkColor(hilinkId, bgColor);
    }

    const tip = document.createElement("div");
    tip.className = "hilink-tooltip";
    tip.innerHTML = `
      <div class="tooltip-header">
        <span class="tooltip-swatch" style="background:${color}"></span>
        <span class="tooltip-type type-label-${type}">${type}</span>
        <span class="tooltip-score">(${score})</span>
      </div>
      <div class="tooltip-desc">${escHtml(desc)}</div>
      ${
        partner !== "[FULL TEXT]"
          ? `<div class="tooltip-partner">"${escHtml(truncate(partner, 120))}"</div>`
          : ""
      }
    `;

    document.body.appendChild(tip);

    const rect = el.getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();
    let top = rect.bottom + 8;
    let left = rect.left;

    if (left + tipRect.width > window.innerWidth - 16) {
      left = window.innerWidth - tipRect.width - 16;
    }
    if (left < 8) left = 8;
    if (top + tipRect.height > window.innerHeight - 16) {
      top = rect.top - tipRect.height - 8;
    }

    tip.style.top = top + "px";
    tip.style.left = left + "px";
    activeTooltip = tip;
  }

  function onMarkLeave(e) {
    dismissTooltip();
    const el = e.currentTarget;
    const hilinkId = el.dataset.hilinkId;
    if (isHilinkHidden(hilinkId)) {
      setHilinkMarkColor(hilinkId, "transparent");
    }
  }

  function onMarkClick(e) {
    const el = e.currentTarget;
    const hilinkId = String(el.dataset.hilinkId);
    toggleHilinkVisibility(hilinkId);
  }

  function toggleHilinkVisibility(hilinkId) {
    hilinkId = String(hilinkId);
    const idx = state.hilinks.findIndex((h) => String(h.id) === hilinkId);
    if (idx === -1) return;

    if (state.toggledOff.has(hilinkId)) {
      state.toggledOff.delete(hilinkId);
      const color = colorForHilink(idx);
      setHilinkMarkColor(hilinkId, color);
      dimTableRow(hilinkId, false);
    } else {
      state.toggledOff.add(hilinkId);
      setHilinkMarkColor(hilinkId, "transparent");
      dimTableRow(hilinkId, true);
    }
  }

  function setHilinkMarkColor(hilinkId, color) {
    document.querySelectorAll(`mark.hilink-mark[data-hilink-id="${hilinkId}"]`).forEach((m) => {
      m.style.backgroundColor = color;
    });
  }

  function dimTableRow(hilinkId, dim) {
    const row = document.querySelector(`tr[data-hilink-id="${hilinkId}"]`);
    if (row) {
      row.classList.toggle("row-dimmed", dim);
    }
  }

  function dismissTooltip() {
    if (activeTooltip) {
      activeTooltip.remove();
      activeTooltip = null;
    }
  }

  // ═════════════════════════════════════════════════════════════════════
  // UI HELPERS
  // ═════════════════════════════════════════════════════════════════════

  function $(id) {
    return document.getElementById(id);
  }

  function on(id, event, handler) {
    const el = $(id);
    if (el) el.addEventListener(event, handler);
    else console.warn(`[hilink] Element #${id} not found`);
  }

  function escHtml(str) {
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  function truncate(str, max) {
    return str.length > max ? str.slice(0, max) + "…" : str;
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function showOverlay(id) {
    $(id).style.display = "flex";
  }

  function closeOverlay(id) {
    $(id).style.display = "none";
  }

  function showAuthError(msg) {
    const el = $("auth-error");
    el.textContent = msg;
    el.style.display = "block";
  }

  function hideAuthError() {
    $("auth-error").style.display = "none";
  }

  function updateAuthUI() {
    const btn = $("auth-status-btn");
    if (state.apiKey) {
      btn.classList.add("connected");
      btn.classList.remove("disconnected");
      btn.querySelector(".auth-label").textContent = "connected";
    } else {
      btn.classList.remove("connected");
      btn.classList.add("disconnected");
      btn.querySelector(".auth-label").textContent = "not connected";
    }
  }

  function updateModelDisplay() {
    const display = $("model-display");
    if (state.selectedModel) {
      display.textContent = state.selectedModel;
    } else {
      display.textContent = "select model";
    }
  }

  function switchToRenderedView(doc1, doc2) {
    $("doc1-input").style.display = "none";
    $("doc2-input").style.display = "none";

    const r1 = $("doc1-rendered");
    const r2 = $("doc2-rendered");
    r1.innerHTML = marked.parse(doc1);
    r2.innerHTML = marked.parse(doc2);
    r1.style.display = "block";
    r2.style.display = "block";
  }

  function switchToEditView() {
    $("doc1-input").style.display = "block";
    $("doc2-input").style.display = "block";
    $("doc1-rendered").style.display = "none";
    $("doc2-rendered").style.display = "none";
    $("label-1").textContent = "Document 1";
    $("label-2").textContent = "Document 2";
  }

  function showGenerationUI(maxHilinks) {
    const btn = $("generate-btn");
    btn.textContent = "Stop";
    btn.classList.add("stop-mode");
    $("clear-btn").style.display = "none";
    $("show-all-btn").style.display = "none";
    $("lucky-btn").style.display = "none";
    $("generation-status").style.display = "block";
    $("hilinks-section").style.display = "block";
    $("hilinks-tbody").innerHTML = "";
    $("hilinks-footer").textContent = "";
    updateStatus("Starting...", maxHilinks != null ? 0 : null, maxHilinks);
  }

  function finishGenerationUI() {
    const btn = $("generate-btn");
    btn.textContent = "Reset";
    btn.classList.remove("stop-mode");
    btn.classList.add("reset-mode");
    $("clear-btn").style.display = "inline-block";
    $("show-all-btn").style.display = "inline-block";
  }

  function updateStatus(text, current, total) {
    $("status-text").textContent = text;
    if (total != null && total > 0) {
      $("status-progress").textContent = `${current}/${total}`;
      const pct = (current / total) * 100;
      $("progress-fill").style.width = pct + "%";
    } else if (current != null && total === current) {
      $("status-progress").textContent = `${current}`;
      $("progress-fill").style.width = "100%";
    } else {
      $("status-progress").textContent = current != null ? `${current}` : "";
      $("progress-fill").style.width = "0%";
    }
  }

  function addHilinkRow(hilink) {
    const tbody = $("hilinks-tbody");
    const tr = document.createElement("tr");
    tr.className = "highlight-row";
    tr.dataset.hilinkId = hilink.id;
    const idx = hilink.id - 1;
    const bgColor = colorForHilink(idx);
    const typeTooltip = TYPE_TOOLTIPS[hilink.type] || "";
    tr.innerHTML = `
      <td class="col-id"><span class="hilink-id-swatch" style="background:${bgColor}">${hilink.id}</span></td>
      <td class="col-a"><div class="cell-quote">${escHtml(truncate(hilink.a, 120))}</div></td>
      <td class="col-b"><div class="cell-quote">${escHtml(truncate(hilink.b, 120))}</div></td>
      <td class="col-type" title="${escHtml(typeTooltip)}"><span class="type-badge type-${hilink.type}">${hilink.type}</span></td>
      <td class="col-score" title="${escHtml(SCORE_TOOLTIP)}"><span class="score-value">${hilink.score}</span></td>
      <td class="col-desc">${escHtml(hilink.desc)}</td>
    `;
    tr.addEventListener("click", () => {
      toggleHilinkVisibility(hilink.id);
    });
    tbody.appendChild(tr);

    tr.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function showFooter(count, stopReason, stopDetail) {
    $("hilinks-footer").textContent =
      `${count} hilinks generated. Stop reason: ${stopReason}. ${stopDetail}`;
  }

  async function openModelSelector() {
    showOverlay("model-overlay");
    $("model-search").value = "";

    if (state.models.length === 0) {
      $("model-list").innerHTML =
        '<div class="model-list-loading">Loading models...</div>';
      try {
        await fetchModels();
        renderModelList();
      } catch (e) {
        const errEl = $("model-error");
        errEl.textContent = "Failed to load models: " + e.message;
        errEl.style.display = "block";
      }
    } else {
      renderModelList();
    }
  }

  // ═════════════════════════════════════════════════════════════════════
  // EVENT BINDING
  // ═════════════════════════════════════════════════════════════════════

  function resetToEditView() {
    state.hilinks = [];
    state.highlightsVisible = true;
    state.toggledOff.clear();
    switchToEditView();
    $("generation-status").style.display = "none";
    $("hilinks-section").style.display = "none";
    $("hilinks-tbody").innerHTML = "";
    $("hilinks-footer").textContent = "";
    $("clear-btn").style.display = "none";
    $("show-all-btn").style.display = "none";
    $("lucky-btn").style.display = "inline-block";
    const btn = $("generate-btn");
    btn.textContent = "Generate Hilinks";
    btn.classList.remove("reset-mode", "stop-mode");
  }

  function clearHighlights() {
    state.highlightsVisible = false;
    state.toggledOff.clear();
    document.querySelectorAll("mark.hilink-mark").forEach((m) => {
      m.style.backgroundColor = "transparent";
    });
    document.querySelectorAll(".hilink-fulltext-indicator").forEach((el) => {
      el.style.borderLeftColor = "transparent";
    });
    document.querySelectorAll("tr[data-hilink-id]").forEach((r) => {
      r.classList.remove("row-dimmed");
    });
    $("clear-btn").classList.add("active-toggle");
    $("show-all-btn").classList.remove("active-toggle");
  }

  function showAllHighlights() {
    state.highlightsVisible = true;
    state.toggledOff.clear();
    state.hilinks.forEach((hilink, idx) => {
      const color = colorForHilink(idx);
      document.querySelectorAll(`mark.hilink-mark[data-hilink-id="${hilink.id}"]`).forEach((m) => {
        m.style.backgroundColor = color;
      });
    });
    document.querySelectorAll(".hilink-fulltext-indicator").forEach((el) => {
      const idx = parseInt(el.dataset.hilinkIdx, 10);
      const color = colorForHilink(idx);
      el.style.borderLeftColor = color.replace("0.35)", "0.7)");
    });
    document.querySelectorAll("tr[data-hilink-id]").forEach((r) => {
      r.classList.remove("row-dimmed");
    });
    $("show-all-btn").classList.add("active-toggle");
    $("clear-btn").classList.remove("active-toggle");
  }

  function bindEvents() {
    on("generate-btn", "click", () => {
      const btn = $("generate-btn");
      if (state.generating) {
        stopGeneration();
      } else if (btn.classList.contains("reset-mode")) {
        resetToEditView();
      } else {
        startGeneration();
      }
    });

    on("clear-btn", "click", clearHighlights);
    on("show-all-btn", "click", showAllHighlights);

    on("lucky-btn", "click", () => {
      $("doc1-input").value = LUCKY_DOC_A;
      $("doc2-input").value = LUCKY_DOC_B;
    });

    on("auth-status-btn", "click", () => {
      if (state.apiKey) {
        if (confirm("Disconnect from OpenRouter?")) {
          state.apiKey = "";
          state.oauthConnected = false;
          saveState();
          updateAuthUI();
        }
      } else {
        showOverlay("auth-overlay");
      }
    });

    on("auth-close", "click", () => {
      closeOverlay("auth-overlay");
      state._pendingGeneration = false;
    });

    on("toggle-key-vis", "click", () => {
      const input = $("api-key-input");
      input.type = input.type === "password" ? "text" : "password";
    });

    on("validate-key-btn", "click", async () => {
      hideAuthError();
      const key = $("api-key-input").value.trim();
      if (!key) {
        showAuthError("Please enter an API key.");
        return;
      }

      const btn = $("validate-key-btn");
      btn.disabled = true;
      btn.textContent = "Validating...";

      const valid = await validateApiKey(key);

      if (valid) {
        state.apiKey = key;
        state.oauthConnected = false;
        saveState();
        updateAuthUI();
        closeOverlay("auth-overlay");

        if (state._pendingGeneration) {
          if (!state.selectedModel) {
            openModelSelector();
          } else {
            state._pendingGeneration = false;
            startGeneration();
          }
        }
      } else {
        showAuthError("Invalid API key. Please check and try again.");
      }

      btn.disabled = false;
      btn.textContent = "Validate & Continue";
    });

    on("oauth-login-btn", "click", startOAuthLogin);

    on("model-select-btn", "click", () => {
      if (!state.apiKey) {
        showOverlay("auth-overlay");
        return;
      }
      openModelSelector();
    });

    on("model-close", "click", () => {
      closeOverlay("model-overlay");
      state._pendingGeneration = false;
    });

    on("model-search", "input", (e) => {
      renderModelList(e.target.value);
    });

    document.querySelectorAll(".overlay-backdrop").forEach((el) => {
      el.addEventListener("click", () => {
        el.parentElement.style.display = "none";
        state._pendingGeneration = false;
      });
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeOverlay("auth-overlay");
        closeOverlay("model-overlay");
        state._pendingGeneration = false;
      }
    });
  }

  // ═════════════════════════════════════════════════════════════════════
  // INITIALIZATION
  // ═════════════════════════════════════════════════════════════════════

  async function init() {
    loadState();
    await initFirebase();
    bindEvents();
    updateAuthUI();
    updateModelDisplay();

    // Handle OAuth callback
    const oauthSuccess = await handleOAuthCallback();
    if (oauthSuccess) {
      updateAuthUI();
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
