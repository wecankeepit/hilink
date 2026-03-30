require("dotenv").config();
const { GoogleGenAI } = require("@google/genai");
const fs = require("fs");
const path = require("path");

const ai = new GoogleGenAI(process.env.GEMINI_API_KEY);
const MODELS = ["gemini-3.1-pro-preview", "gemini-3-pro-preview"];
const MAX_RETRIES = 4;
const DEFAULT_MAX_HILINKS = 50;
const DEFAULT_SCORE_THRESHOLD = 40;

async function callWithRetry(contents, config = {}) {
  config.httpOptions = { timeout: 600_000 };
  for (const model of MODELS) {
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        const res = await ai.models.generateContent({ model, contents, config });
        return res;
      } catch (e) {
        const code = e.status || "unknown";
        const isApiRetriable =
          code === 503 || code === 500 || code === 504 || code === 429;
        const isNetworkError =
          e.message?.includes("fetch failed") ||
          e.cause?.code === "UND_ERR_HEADERS_TIMEOUT";
        if (!isApiRetriable && !isNetworkError) throw e;
        const reason = isNetworkError ? "timeout" : `HTTP ${code}`;
        if (attempt === MAX_RETRIES) {
          console.log(`    ${model}: exhausted ${MAX_RETRIES} retries (${reason}), trying next model …`);
          break;
        }
        const wait = Math.min(3000 * Math.pow(2, attempt - 1), 30000);
        console.log(`    ${model}: retry ${attempt}/${MAX_RETRIES} (${reason}), waiting ${wait}ms …`);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }
  throw new Error(`All models exhausted: ${MODELS.join(", ")}`);
}

/**
 * Generate hilinks between two documents until the model signals exhaustion.
 *
 * @param {string} doc1 - First document (full text).
 * @param {string} doc2 - Second document (full text).
 * @param {object} [opts] - Options.
 * @param {number} [opts.maxHilinks=50] - Safety cap on number of hilinks.
 * @param {number} [opts.scoreThreshold=40] - Stop when score drops below this.
 * @returns {Promise<string>} Markdown content for the A_B.md file.
 */
async function generateHilinks(doc1, doc2, opts = {}) {
  const maxHilinks = opts.maxHilinks ?? DEFAULT_MAX_HILINKS;
  const scoreThreshold = opts.scoreThreshold ?? DEFAULT_SCORE_THRESHOLD;

  const aIsFirst = doc1.length <= doc2.length;
  const docA = aIsFirst ? doc1 : doc2;
  const docB = aIsFirst ? doc2 : doc1;

  const hilinks = [];
  let stopReason = "cap";
  let stopDetail = `Reached safety cap of ${maxHilinks}.`;

  for (let i = 0; i < maxHilinks; i++) {
    const existing =
      hilinks.length === 0
        ? "None yet."
        : hilinks
            .map(
              (h) => `| ${h.id} | ${esc(h.a)} | ${esc(h.b)} | ${h.type} | ${h.score} | ${esc(h.desc)} |`
            )
            .join("\n");

    const prompt = buildPrompt(docA, docB, existing, i + 1);

    console.log(`Generating hilink ${i + 1} (cap: ${maxHilinks}, threshold: ${scoreThreshold}) …`);
    const response = await callWithRetry(prompt, {
      tools: [{ googleSearch: {} }],
      temperature: 1.0,
    });

    const text = response.text.trim();

    if (text.startsWith("EXHAUSTED")) {
      stopReason = "exhausted";
      stopDetail = text.replace(/^EXHAUSTED:\s*/, "").trim() || "No justification provided.";
      console.log(`  ✓ EXHAUSTED after ${hilinks.length} hilinks: ${stopDetail}`);
      break;
    }

    const parsed = parseHilinkResponse(text, i + 1);

    if (parsed.score < scoreThreshold) {
      stopReason = "score";
      stopDetail = `Score dropped to ${parsed.score} (threshold: ${scoreThreshold}). Last proposed: "${parsed.desc}"`;
      console.log(`  ✓ Score ${parsed.score} < threshold ${scoreThreshold}. Stopping after ${hilinks.length} hilinks.`);
      break;
    }

    hilinks.push(parsed);
    console.log(`  → [${parsed.type}] (${parsed.score}) ${parsed.desc.slice(0, 65)}…`);
  }

  if (stopReason === "cap") {
    console.log(`  ⚠ ${stopDetail}`);
  }

  console.log(`\nGenerated ${hilinks.length} hilinks. Stop reason: ${stopReason}.`);
  return renderMarkdown(docA, docB, hilinks, stopReason, stopDetail);
}

function buildPrompt(docA, docB, existingTable, hilinkNum) {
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
Consider the full landscape of genuine connections between Document A and Document B, calibrated to the structural depth you identified. Use Google Search grounding for world knowledge when helpful. For structurally flat documents, prioritize systematic coverage of the dominant level. For structurally deep documents, think broadly across all scales.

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

function parseHilinkResponse(text, id) {
  const lines = text.split("\n").filter((l) => l.trim());
  let a = "";
  let b = "";
  let type = "";
  let score = 0;
  let desc = "";

  for (const line of lines) {
    if (line.startsWith("A:")) {
      a = line.replace(/^A:\s*/, "").trim();
    } else if (line.startsWith("B:")) {
      b = line.replace(/^B:\s*/, "").trim();
    } else if (line.startsWith("TYPE:")) {
      type = line.replace(/^TYPE:\s*/, "").trim().toLowerCase();
    } else if (line.startsWith("SCORE:")) {
      score = parseInt(line.replace(/^SCORE:\s*/, "").trim(), 10) || 0;
    } else if (line.startsWith("DESCRIPTION:")) {
      desc = line.replace(/^DESCRIPTION:\s*/, "").trim();
    }
  }

  if (!a || !b || !type) {
    console.warn(`  ⚠ Unexpected response format, using raw text as fallback`);
    const parts = lines.slice(0, 5);
    a = a || parts[0] || "(unparsed)";
    b = b || parts[1] || "(unparsed)";
    type = type || parts[2] || "(unparsed)";
  }
  desc = desc || "(no description)";

  return { id, a, b, type, score, desc };
}

function esc(s) {
  return s.replace(/\|/g, "\\|");
}

function renderMarkdown(docA, docB, hilinks, stopReason, stopDetail) {
  const rows = hilinks
    .map((h) => `| ${h.id} | ${esc(h.a)} | ${esc(h.b)} | ${h.type} | ${h.score} | ${esc(h.desc)} |`)
    .join("\n");

  return `# Hilink Table

## Document A
\`\`\`
${docA}
\`\`\`

## Document B
\`\`\`
${docB}
\`\`\`

## Hilinks

| ID | A | B | TYPE | SCORE | DESCRIPTION |
|----|---|---|------|-------|-------------|
${rows}

---
*${hilinks.length} hilinks generated. Stop reason: ${stopReason}. ${stopDetail}*
`;
}

module.exports = { generateHilinks };
