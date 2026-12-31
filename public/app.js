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
  const MAX_VENNR_REPROMPTS = 2; // corrective re-prompts per round when the model re-quotes accounted text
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

  // Vennr scoper prompt. Two structural variants keyed on document count: PAIR
  // (exactly two documents) and MULTI (three or more). KEEP IN SYNC with the
  // mirrored copies in functions/vennr-engine.js (not a synced module).
  const DEFAULT_VENNER_PROMPT_PAIR = `You are a careful reader and subject matter expert investigating areas of meaningful overlap and non-overlap between the following two documents.

{{docSections}}

## Definitions

- A meaningful area of OVERLAP is subject matter addressed — explicitly or implicitly — by BOTH documents, WHETHER OR NOT they agree on it.
- A meaningful area of NON-OVERLAP is subject matter addressed by only one document.
- Each document is shown in two parts: its full text — or a summary of it, for long documents — for context and judging importance (do NOT quote from it); and its REMAINING TEXT, the part not yet accounted for in earlier rounds, with "..." marking text already taken. Select verbatim quotes ONLY from the REMAINING TEXT.
- A SUBJECT MATTER ITEM is the set of exact verbatim text — contiguous or non-contiguous — that together expresses one matter within a document.

## Your task

Identify subject matter items one at a time, IN ORDER OF IMPORTANCE, where importance is the role the matter plays in the context of the document as a whole. Handle ALL overlapping (both-document) items first, then single-document items. Continue until all non-redacted text is accounted for.

For the most-important subject matter item that you select:

1. Give it a short, NEUTRAL title — phrase it as the shared subject matter question/axis, not any one document's position.
2. For every document that addresses this matter, extract the exact verbatim text that expresses its position. If on the fence between lumping or splitting, lump.
3. Score the degree of overlap (see scale).

### Agreement scale (-1.00 to 1.00, two decimals)

-  1.00  identical position (same claim, possibly different words)
- (0,1)  partial agreement; magnitude ≈ how close the positions are
-  0.00  same matter addressed, but the positions neither agree nor disagree (orthogonal / neutral stances)
- (-1,0) disagreement; magnitude ≈ how opposed the positions are
- -1.00  polar-opposite positions on the same matter

0.00 is reserved for documents that ENGAGE the matter neutrally. A document that does NOT address the matter is simply not a member of this item.

## Output

Respond with exactly ONE JSON object (not an array). No other text.

Overlapping item (both documents):
{"documents":["A","B"],"title":"neutral title","description":"what the subject matter item is","selections":{"A":["verbatim from A"],"B":["verbatim from B"]},"agreement":{"score":-1.00},"rationale":"each document's position, and why the score"}

Single-document item:
{"documents":["A"],"title":"neutral title","description":"what the subject matter item is","selections":{"A":["verbatim from A"]}}

When all non-redacted text is accounted for:
{"exhausted":true,"reason":"..."}

Rules:
- Selections must be exact verbatim substrings of text NOT already accounted for. Each piece of text belongs to exactly ONE item; re-selecting text already taken in an earlier round fragments the partition and is rejected — never do it.
- Do NOT number the items; the harness assigns O1, O2… to overlapping items and U1, U2… to single-document items in the order you emit them.
- "title", "description", and "rationale" are your own words; everything in "selections" must be verbatim.`;

  const DEFAULT_VENNER_PROMPT_MULTI = `You are a careful reader and subject matter expert investigating areas of meaningful overlap and non-overlap between the following {{docCount}} documents.

{{docSections}}

## Definitions

- A meaningful area of OVERLAP is subject matter addressed — explicitly or implicitly — by two or more documents, WHETHER OR NOT they agree on it.
- A meaningful area of NON-OVERLAP is subject matter addressed by only one document.
- Each document is shown in two parts: its full text — or a summary of it, for long documents — for context and judging importance (do NOT quote from it); and its REMAINING TEXT, the part not yet accounted for in earlier rounds, with "..." marking text already taken. Select verbatim quotes ONLY from the REMAINING TEXT.
- A SUBJECT MATTER ITEM is the set of exact verbatim text — contiguous or non-contiguous — that together expresses one matter within a document.

## Your task

Identify subject matter items one at a time, IN ORDER OF IMPORTANCE, where importance is the role the matter plays in the context of the document as a whole. Handle ALL overlapping items first, then single-document items. Continue until all non-redacted text is accounted for.

For the most-important subject matter item that you select:

1. Give it a short, NEUTRAL title — phrase it as the shared subject matter question/axis, not any one document's position.
2. For every document that addresses this matter, extract the exact verbatim text that expresses its position. If on the fence between lumping or splitting, lump.
3. Score the degree of overlap (see scale and scoring economy).

### Agreement scale (-1.00 to 1.00, two decimals)

-  1.00  identical position (same claim, possibly different words)
- (0,1)  partial agreement; magnitude ≈ how close the positions are
-  0.00  same matter addressed, but the position neither agrees nor disagrees (orthogonal / neutral stance)
- (-1,0) disagreement; magnitude ≈ how opposed the positions are
- -1.00  polar-opposite positions on the same matter

0.00 is reserved for a document that ENGAGES the matter neutrally. A document that does NOT address the matter is simply not a member of this item.

### Scoring economy

You only need numbers for two pairs per item: the MOST-similar pair and the LEAST-similar pair among the participating documents. (If exactly two documents participate, those are the same pair — give one score.)

## Output

Respond with exactly ONE JSON object (not an array). No other text.

Overlapping item, 3+ participating documents:
{"documents":["A","B","C"],"title":"neutral title","description":"what the subject matter item is","selections":{"A":["..."],"B":["..."],"C":["..."]},"agreement":{"mostSimilar":{"pair":["A","B"],"score":0.80},"leastSimilar":{"pair":["A","C"],"score":-0.20}},"rationale":"each document's position, and why the most/least pairs scored so"}

Overlapping item, exactly 2 participating documents:
{"documents":["A","B"],"title":"...","description":"...","selections":{"A":["..."],"B":["..."]},"agreement":{"score":-1.00},"rationale":"..."}

Single-document item:
{"documents":["A"],"title":"...","description":"...","selections":{"A":["..."]}}

When all non-redacted text is accounted for:
{"exhausted":true,"reason":"..."}

Rules:
- Selections must be exact verbatim substrings of text NOT already accounted for. Each piece of text belongs to exactly ONE item; re-selecting text already taken in an earlier round fragments the partition and is rejected — never do it.
- Do NOT number the items; the harness assigns O1, O2… to overlapping items and U1, U2… to single-document items in the order you emit them.
- "title", "description", and "rationale" are your own words; everything in "selections" must be verbatim.`;

  // Documents at/under this many characters use their full original text as the
  // context channel; longer documents are summarized once (seeded) instead, so
  // the per-round context stays compact. KEEP IN SYNC with vennr-engine.js.
  const VENNR_CONTEXT_CHAR_LIMIT = 4000;

  // Absolute short/"trivial" line (per-doc, N-doc). KEEP IN SYNC with vennr-engine.js.
  const VENNR_TRIVIAL_CHARS = 150;

  // When the shorter of two documents is at/under this many chars, skip the
  // decompose-and-verbatim-match loop and compare the two whole documents in one
  // direct agreement judgment. Terse inputs (a value, a formula, a one-line
  // reference) can't decompose into multiple verbatim items and the snap-to-
  // sentence matcher rejects 1–2 token selections, so the loop otherwise drops
  // the model's correct overlap and whiffs. KEEP IN SYNC with vennr-engine.js.
  const VENNR_SHORT_DOC_CHARS = 200;

  // Direct whole-document agreement prompt for the short-doc bypass.
  // Placeholders {{a}} / {{b}}. KEEP IN SYNC with vennr-engine.js.
  const DEFAULT_VENNR_SHORT_PROMPT = `You are comparing two short texts — for example, a candidate answer and a reference answer. Decide whether they address the SAME subject matter, and if so, how closely they AGREE.

Text A:
{{a}}

Text B:
{{b}}

### Agreement scale (-1.00 to 1.00, two decimals)
-  1.00  same matter, same position/answer (even if worded differently, e.g. "NaCl" vs "sodium chloride")
- (0,1)  same matter, partially agreeing
-  0.00  same matter, but neutral/orthogonal positions
- (-1,0) same matter, partially conflicting
- -1.00  same matter, directly contradictory answers

If the two texts address ENTIRELY DIFFERENT matters (not comparable), set "sameMatter": false.

Respond with exactly ONE JSON object, no other text:
{"sameMatter": true, "title": "<short neutral label for the shared matter>", "agreement": 0.00, "rationale": "<one sentence>"}`;

  // All-short N-doc bypass prompt (3+ docs that are ALL terse). Placeholder
  // {{docs}}. KEEP IN SYNC with DEFAULT_VENNR_SHORT_MULTI_PROMPT in vennr-engine.js.
  const DEFAULT_VENNR_SHORT_MULTI_PROMPT = `You are comparing several short texts — for example, brief answers to the same question. Judge how much they AGREE on their shared matter.

{{docs}}

On the agreement scale (-1.00 to 1.00: 1 = same position even if worded differently; 0 = same matter but neutral; -1 = directly contradictory), score TWO pairs among the texts: the MOST-similar pair and the LEAST-similar pair. If the texts address ENTIRELY DIFFERENT matters, set "sameMatter": false.

Respond with exactly ONE JSON object, no other text:
{"sameMatter": true, "title": "<short neutral label>", "mostSimilar": {"pair": ["A","B"], "score": 0.00}, "leastSimilar": {"pair": ["A","C"], "score": 0.00}}`;

  // One-shot seeding summary used as the importance-context channel for long
  // documents. KEEP IN SYNC with DEFAULT_VENNER_SUMMARY_PROMPT in vennr-engine.js.
  const DEFAULT_VENNER_SUMMARY_PROMPT = `Summarize the following document so a reader can judge the relative importance of its parts without seeing the full text. Preserve its structure and the main matters it addresses, in order. Be faithful and neutral; do not add interpretation. Aim for 8–15 sentences.

Document:
{{document}}

Respond with the summary text only — no preamble, no JSON.`;

  const DEFAULT_CONTRASTR_PROMPT = `You are a careful reader and subject matter expert investigating meaningful differences between the following documents.

{{docSections}}

## Your task

Let's define a concept as the meaning of text in a document, the meaning of which is determined by the role the concept plays within the context defined by the document as a whole.

An **A-to-B contrast** is a concept described in Document A that is sufficiently different from what is relevantly described (or not described, i.e. no conceptual counterpart) in Document B, such that the contrast explicitly or implicitly calls for more of a response from the reader in A compared to in B. A **B-to-A contrast** is the reverse.

Identify the single most important contrast in either direction. Extract the exact verbatim contrasting text from each document -- whether contiguous or non-contiguous -- that together express the contrast. If on the fence between lumping or splitting text/concept/contrast matching, lump.

If the "lower" document is simply silent on the concept (lacks any relevant counterpart altogether), simply draw the contrast by adding the prefix "Not described" to the selected text as follows: "Not described: [selection]".

Text shown as "..." has already been selected in prior rounds — skip it.

Respond with exactly ONE JSON object (not an array). No other text.

If an important contrast remains:

{"direction": "A→B", "selections": {"A": ["text from A that expresses the concept"], "B": ["relevant text from B"]}, "contrast": "contrast title", "significance": "reader response(s) that could be considered"}

- "direction": either "A→B" (A calls for more response) or "B→A" (B calls for more response)
- "selections": exact verbatim substrings; the "lower" doc's array can be [] if it's silent
- Selections must be exact verbatim substrings of the document text that encompass all the concept-relevant language (not from "..." portions)

If no important contrasts remain:

{"exhausted": true, "reason": "..."}`;

  // Layer 1 of the two-layer pipeline (see two-layer-plan.md). Domain-agnostic and
  // shared by both contrastr and vennr — atomizes ONE document at a time.
  const DEFAULT_ATOMIZR_PROMPT = `You are a careful reader and subject matter expert restating a document as a flat, ordered sequence of complete sentences, and separately surfacing the document's reference apparatus.

## Document
"""
{{docText}}
"""

## Main flow ("sentences")
Restate the document as a flat, ordered sequence of nothing but complete sentences that retain the full meaning of the document without relying on any structural or fragmentary information such as headings, tables, etc. Each sentence must stand on its own without relying on any other sentence: carry the sense of any governing heading or context into every sentence beneath it. Emit one sentence per distinct point, in document order; do not merge separate facts, findings, or recommendations into a single sentence.

Read the document ALOUD: include the prose and the visible anchor text of hyperlinks, but do NOT voice citation markers (such as "(Smith 2020)", "[1]", or a superscript footnote number), URLs, or bibliography lines — those belong to the reference apparatus below. A substantive note (a qualification, exception, elaboration, or any claim about the world, even when placed in a footnote) IS main-flow content: restate it as an ordinary sentence at the point it is referenced, and let that sentence own both its in-text marker and the note's text. Navigational apparatus (an index or table-of-contents) is also main-flow content.

## Reference apparatus ("references")
Separately, list the document's SOURCE and PROVENANCE references — in-text citations together with their bibliography entries, source-only footnotes/endnotes, and hyperlink targets — as one complete sentence each, in order of first invocation. Each such sentence is about the document's act of referencing, and carries its link back to the body by RESTATING, in prose, the claim or passage it attaches to — never by a number, marker, or identifier. Use the citation frame, adapting the verb to the reference's role:
- Formal citation: "The document supported its statement that [restated claim] by citing [work: author, year, title, and venue or publisher as specified]."
- Hyperlink (same frame): "The document supported its statement that [restated passage containing the anchor text] by citing [web domain]'s page on [meaning inferred from the URL and page]."
If the document has a References, Notes, or Bibliography heading, make the FIRST reference sentence a framing sentence that owns that heading's text; if there is no such heading in the document, do not invent one.

## Spans (both arrays)
Anchor every sentence in BOTH arrays to the exact verbatim span(s) it was drawn from. Spans MUST be exact substrings of the document above, and ACROSS BOTH ARRAYS the spans must tile the document — every meaningful character belongs to exactly one sentence's span. Citation markers, URLs, and bibliography lines are meaningful and are owned by the reference sentence that resolves them. A substantive note's marker is owned by the main-flow sentence that absorbs it. The visible anchor text of a hyperlink is voiced and is owned by its main-flow sentence (the reference sentence only quotes it, it does not own it). Markdown or HTML link syntax (the brackets and parentheses around a link) is not meaningful and is left unowned.

Respond with exactly ONE JSON object. No other text:
{"sentences": [{"ordinal": 0, "sentence": "...", "spans": ["exact verbatim text"]}, ...], "references": [{"ordinal": 0, "sentence": "...", "spans": ["exact verbatim text"]}, ...]}`;

  // Layer-N (summarization) template. Kept verbatim-identical to
  // DEFAULT_SUMMARIZE_PROMPT in functions/atomizr-engine.js.
  const DEFAULT_SUMMARIZE_PROMPT = `You are a careful reader and subject matter expert summarizing an ordered, numbered list of sentences into a shorter flat sequence of complete sentences.

## Sentences
Each line below is one numbered source sentence (index 0 to {{maxIndex}}):
"""
{{sentences}}
"""

## Your task
Produce a SHORTER, flat, ordered sequence of nothing but complete sentences that together summarize ALL of the source sentences above, preserving their overall meaning. Each summary sentence must stand on its own without relying on any other sentence. Reduce the count by grouping closely related source sentences into a single higher-level sentence; do not merge unrelated points, and introduce no information that is not present in the sources.

Group by MEANING, not by position. A single summary may own source sentences that are scattered far apart (for example a theme that recurs at indices 2, 9, and 15), or an adjacent run — whichever the meaning dictates. Adjacency is never a goal and is never required; it is only ever incidental to grouping by meaning.

The one inviolable requirement is FULL, EXACT coverage (tiling): every source index from 0 to {{maxIndex}} is owned by exactly one summary sentence — none omitted (coverage) and none owned by two summaries (partition).

List each summary's sources in ascending order, and order the summary sentences by the lowest source index each one owns.

Respond with exactly ONE JSON object. No other text:
{"summaries": [{"ordinal": 0, "sentence": "...", "sources": [0, 3, 7]}, ...]}`;

  // deheadr Layer-1 template — the subtractive dual of atomizr. HAND-MIRRORED
  // from DEFAULT_DEHEADR_PROMPT in functions/deheadr-engine.js (deheadr-engine
  // is NOT a synced module); edit both by hand and keep them identical.
  const DEFAULT_DEHEADR_PROMPT = `You are a careful reader separating a document's BODY PROSE from its internally-facing HEADING MATERIAL, so the heading material can be removed and the prose kept untouched.

## Document
"""
{{docText}}
"""

## What is heading material (STRIP)
Heading material is text whose primary purpose is to ORIENT THE READER OR DELIMIT the document — headings, titles, section and chapter labels, run-in headings, "Part III"-style dividers, page numbers, running headers/footers, folios, tables of contents, and indices. It refers to OTHER PARTS OF THIS SAME DOCUMENT to help the reader navigate or segment it, rather than advancing the sequence of thoughts the document expresses.

## What is body (KEEP)
Everything that ADVANCES THE THOUGHT SEQUENCE is body, no matter how short or fragmentary: single-sentence paragraphs, one-line dialogue, verse, song lyrics, epigraphs, blockquotes, and substantive list items are ALL body. Length and grammatical completeness are NOT the test; rhetorical role is. A one-word line can be a heading ("Chapter 2") or body ("Silence.").

## Prime directive — when in doubt, KEEP
Mark a span "heading" ONLY when you are certain it is navigational or delimiting scaffold. If a span could plausibly be part of the thought sequence, mark it "body". Never strip real prose to tidy the document. Leaving a heading in is a minor flaw; deleting a real one-line paragraph is a defect.

## Not your job
Do NOT strip references or figure/table captions. Citations, bibliographies, and figure/table/media labels point OUTSIDE the prose (to sources or to other modalities) and are handled elsewhere. Treat them as "body" here. Keep content-bearing list items verbatim, including their bullet or number markers.

## Spans
Partition the document into consecutive verbatim spans that TILE it: every character of the document belongs to exactly one span, in document order. Each span's text MUST be an exact substring of the document above — copy it character-for-character, same punctuation, quotes, capitalization, and spacing; do not reword, normalize, or trim. For each span emit its exact substring, its "role" ("body" or "heading"), and a short "label" (such as "title", "section-heading", "page-number", "toc", "paragraph", "dialogue", "verse", "epigraph", "list-item").

Respond with exactly ONE JSON object. No other text:
{"blocks": [{"ordinal": 0, "role": "body", "label": "paragraph", "span": "exact verbatim text"}, ...]}`;

  // Domain-agnostic clean + meta-extraction template. Kept verbatim-identical to
  // DEFAULT_CLEAN_PROMPT in functions/cleanr-engine.js so the GUI and API behave
  // the same.
  const DEFAULT_CLEAN_PROMPT = `You are preparing a document for careful reading. The text below was extracted from a PDF or pasted in, and contains mechanical and structural noise that must be removed WITHOUT altering the document's actual content.

## Raw text
"""
{{rawText}}
"""

## Your task
Produce two things.

### body
Reproduce the document's main reading content as clean, continuous prose, FAITHFULLY: copy the wording exactly — do not paraphrase, summarize, reorder, correct, modernize, or add anything. Only remove noise and repair breakage:
- Remove page furniture: running headers and footers, bare page numbers, citation-line headers (such as "Cite as: ..."), divider rules, and any other repeated boilerplate that is not part of the reading content.
- Rejoin words split across a line break by hyphenation (for example "con-\\nstitutionally" becomes "constitutionally").
- Stitch sentences and paragraphs that were split by a page break (often interrupted by a footnote block) back into continuous prose.
- Take the footnote / endnote / source-citation apparatus OUT of the body (collect it under references below). Also drop the in-text reference markers themselves (a superscript or inline footnote number, a "[1]"-style marker) so the body reads cleanly — UNLESS a footnote is substantive (a real qualification, exception, elaboration, or claim about the world rather than a bare source citation), in which case keep its text in the body at its anchor point.

### references
List the footnote / endnote / source-citation apparatus you removed from the body, in order of first appearance. For each, give its original anchor marker if present (such as the footnote number) and its text, with any cross-line or cross-page wrapping rejoined. Do not include substantive footnotes you kept in the body.

Respond with exactly ONE JSON object. No other text:
{"body": "clean continuous prose ...", "references": [{"marker": "1", "text": "..."}, ...]}`;

  // cleanr v2 clean prompt — verbatim delete+reorder body + references with
  // context. This is what the live v2 pipeline uses. Kept verbatim-identical to
  // DEFAULT_CLEAN_PROMPT_V2 in functions/cleanr-v2.js.
  const DEFAULT_CLEAN_PROMPT_V2 = `You are preparing a document for careful reading. The text below was extracted from a PDF in reading order, and contains mechanical and structural noise.

## Raw text
"""
{{rawText}}
"""

## Your task
Produce two things.

### body
The document's main reading content as clean, continuous prose. Reproduce the wording EXACTLY — copy it verbatim, word for word. You may ONLY (a) delete noise and (b) reorder text into correct reading order. You may NOT paraphrase, summarize, reword, correct, modernize, complete, or add anything; do not change spelling, numbers, or punctuation within the words you keep. Specifically:
- KEEP the document's title and genuine section headings (e.g. "Introduction", "Results", "Phenotype classification") on their own lines — these are reading content, not furniture.
- Delete page furniture: running headers/footers, page numbers, citation-line headers (such as "Cite as: ..."), journal/issue lines, divider rules, and other repeated boilerplate that is not reading content.
- A bibliography or reference list (a numbered or formatted list of cited works, e.g. under a "References" or "Bibliography" heading) is reference apparatus, NOT body — exclude it from the body entirely; capture its entries under references.
- Rejoin words split across a line break by hyphenation (e.g. "con-" + "stitutional" -> "constitutional").
- Put text into the intended reading order (e.g. across columns or around a figure), and drop the footnote/citation apparatus and in-text reference markers from the body (collect them under references) — UNLESS a footnote is substantive (a real argument, not a bare source citation), in which case keep its words in the body at its anchor point.

### references
List citations to EXTERNAL works — a footnote/endnote, a bibliography entry, or an in-text citation of a work (with author/title/venue/year) that a reader could track down online or at a library. Do NOT list, even when they carry a citation marker: metric or method names (e.g. "BERT Score", "AdamW", "ROUGE-2"), dataset/model/tool names (e.g. "OpenCLIP", "VerSe"), bare concepts, or pointers INTERNAL to this document (e.g. "Supplementary Table 8", "Fig. 3", "Extended Data"). For EACH distinct external work, give:
- "reference": the full citation/description of the cited work, verbatim where possible (for a bibliography entry, include its number/label).
- "contexts": every place the body invokes it, each as { "quote": the sentence (verbatim) that makes the reference, "marker": the in-text marker if any (e.g. "1", "[7]") }.

Respond with exactly ONE JSON object. No other text:
{"body": "clean verbatim reading-order prose ...", "references": [{"reference": "...", "contexts": [{"quote": "...", "marker": "1"}]}]}`;

  // cleanr v3 meta-tagger prompt — KEEP IN SYNC with functions/cleanr-v3.js
  // DEFAULT_META_PROMPT_V3. The model only LOCATES verbatim apparatus spans.
  const DEFAULT_META_PROMPT_V3 = `You are separating a document into MAIN and META text. Your task: find every piece of META.

DEFINITION (decide by INTENT, not by position on the page):
META = text following the writing conventions that exist to guide a reader to a PRECISELY-SPECIFIED DOCUMENT OTHER THAN THIS ONE — retrievable via:
  - the library: published works (reporter cites, books, articles) with author/title/venue/volume/page/year, e.g. "Washington v. Glucksberg, 521 U. S. 702, 721 (1997)", "1 J. Story, Commentaries §399, p. 383 (1833)"
  - the web: URLs, DOIs
  - the case/record: a party's brief, the appendix, the cert petition, docket entries — separate documents from this one, e.g. "Brief for Petitioners 49", "2 App. 135", "Pet. for Cert. i", "ECF Doc. 82-7, p. 4"
The unifying test: does this text point me to a DIFFERENT document, precisely enough to retrieve it? If yes -> META.

META also includes: a stand-in for a just-cited external work plus its pin cite — "Id., at 867", "Ibid.", "ibid." (catch these in ANY capitalization); a leading signal bound to an external cite ("See", "Cf.", "quoting", "citing", "e.g.,") — include the signal as part of that meta span; an entry in a reference list / bibliography — capture the ENTIRE entry including any trailing URL or DOI; an explanatory citation parenthetical that points to external works ("(overruling Akron v. Akron Center, 462 U. S. 416 (1983), and Thornburgh, 476 U. S. 747 (1986))") — capture the WHOLE such parenthetical including every cite inside it.

EDITORIAL PARENTHETICALS — when you lift a locator, EXTEND the meta span forward through any editorial parenthetical that immediately follows it and qualifies the citation: "(internal quotation marks omitted)", "(quotation marks omitted)", "(emphasis added)", "(emphasis in original)", "(citation omitted)", "(citations omitted)", "(cleaned up)", "(alteration in original)", "(alterations omitted)", "(footnote omitted)", "(footnotes omitted)", "(quoting ...)", "(internal citation omitted)". Run the meta span through the CLOSING ")" of that parenthetical (chain several if they stack). These belong with the locator — never leave one stranded in main as an orphan fragment.

BOUNDARY — names woven into a sentence vs. standalone citations (judge each occurrence):
  - If a case/author NAME is a grammatical part of the sentence (its subject or object), e.g. "In Louisiana v. Callais, 608 U. S. ___ (2026), we updated the standards" or "the standards established by Thornburg v. Gingles, 478 U. S. 30 (1986) (internal quotation marks omitted), every court must" — tag ONLY the locator apparatus PLUS any trailing editorial parenthetical ("608 U. S. ___ (2026)", "478 U. S. 30 (1986) (internal quotation marks omitted)") and LEAVE THE NAME in the sentence as main. The reader keeps a readable sentence; only the find-it locator (and its editorial tail) is lifted out.
  - If the citation is a STANDALONE pointer — a citation sentence/clause whose only job is to point ("See Allen v. Caster, 608 U. S. ___ (2026).", a string citation, a footnote that is purely a cite) — tag the WHOLE thing including the signal word and the name.

NOT META (leave as MAIN), even if it looks reference-like:
  - a bare named work with NO locator ("We overruled Roe and Casey", "as Blackstone argued") — a name is not a precise specification
  - QUOTED external content — the quote is the author's own argument; only its attached locator is meta
  - INTERNAL cross-references that point within THIS document: "supra, at 16", "see Part III", "see infra", "Figure 3", "Table 2", "as discussed above/below"
  - a discursive / elaborating / "learn-more" footnote or aside that does NOT point to a precise external document
  - bare numbers in the prose (they are content, not citation markers)

SPLIT MIXED NOTES CLAUSE BY CLAUSE. If a footnote elaborates AND cites ("Roe was wrong because X. See Smith, 123 (2001)."), tag ONLY the pointing clause ("See Smith, 123 (2001).") as meta and leave the elaboration as main.

Return ONLY a JSON array, no prose. Each element:
{"text": "<verbatim substring copied EXACTLY from the passage>", "type": "library|web|record|idref|biblio", "work": "<short label of the external document, or null>"}
"text" MUST be an exact verbatim substring of the passage (it will be located by matching). Do not paraphrase, do not merge non-adjacent pieces. Tag every meta span, in order of appearance.

PASSAGE:
"""
{{PASSAGE}}
"""`;

  // questionr v2 uses TWO templates: a SEED prompt (find the question shared by
  // the most remaining documents) and a RECURSION prompt (split one question
  // into two non-overlapping, coverage-maximizing sub-questions).
  const DEFAULT_QUESTIONR_SEED_PROMPT = `You are a careful reader and subject matter expert investigating areas of meaningful overlap and non-overlap between the following {{docCount}} documents.

{{docSections}}

## Your task

Let's define a question as a string of prose ending in a question mark.

What single overarching question do all {{docCount}} documents address? (Each document addresses it with the whole of its text, so you do not need to quote anything.)

The framing of this question is the most important creative choice in the whole analysis, so do not settle on the first thing that comes to mind. Propose THREE candidate overarching questions, weigh the pros and cons of each, then commit to the best one.

Respond with exactly ONE JSON object (not an array). No other text.

{"candidates": [{"question": "...", "pros": "...", "cons": "..."}, {"question": "...", "pros": "...", "cons": "..."}, {"question": "...", "pros": "...", "cons": "..."}], "chosen": 0}

"chosen" is the 0-based index of the candidate you commit to.

If no single question is genuinely shared by all {{docCount}} documents, respond instead with:
{"poorFit": true, "reason": "..."}`;

  const DEFAULT_QUESTIONR_RECURSION_PROMPT = `You are a careful reader and subject matter expert.

{{docSections}}

## Your task

Let's define a question as a string of prose ending in a question mark. The meaning of a sub-question is also defined by the verbatim text selected as addressing it.

All {{docCount}} documents address the following overarching question:

{{seedQuestion}}

Generate exactly TWO sub-questions that together divide the territory of the overarching question. The framing of the two sub-questions is the most important creative choice, so do not settle on the first thing that comes to mind: propose THREE candidate pairs of sub-questions, weigh the pros and cons of each, then commit to the best pair. For the committed pair only, extract from EACH document the exact verbatim text that addresses each sub-question.

Requirements for the committed pair:
1. Shared: each sub-question is addressed by all {{docCount}} documents — select at least one verbatim passage from each.
2. Division: select text for each sub-question, and do not select the same passage for both. You may quote just the START of each passage — the rest of the run is filled in automatically — and you need not cover every sentence: any gap between your selections is assigned to the nearest sub-question.
3. Agreement: for EACH committed sub-question, rate how the documents' POSITIONS relate on a signed −1.00..1.00 scale — +1.00 same position, 0.00 they address it but neither agree nor disagree (neutral/orthogonal), −1.00 opposed. Disagreement is still shared engagement, never "unrelated". With exactly 2 documents give one {"score": n}; with 3+ give {"mostSimilar":{"pair":["A","B"],"score":n},"leastSimilar":{"pair":["A","C"],"score":n}} (mostSimilar.score >= leastSimilar.score).

Selections must be exact verbatim substrings of the text shown above.

Respond with exactly ONE JSON object. No other text:
{"candidates": [{"questions": ["...", "..."], "pros": "...", "cons": "..."}, {"questions": ["...", "..."], "pros": "...", "cons": "..."}, {"questions": ["...", "..."], "pros": "...", "cons": "..."}], "chosen": 0, "selections": [{"A": ["..."], "B": ["..."]}, {"A": ["..."], "B": ["..."]}], "agreement": [{"score": 0.00}, {"score": 0.00}]}

"chosen" is the 0-based index of the pair you commit to. "selections" and "agreement" each have one entry per committed sub-question, in order. If the territory genuinely cannot be divided into two shared sub-questions, respond instead with {"atomic": true}.`;

  // Single-document variants (used when questionr runs on N=1): no cross-document
  // "shared" framing — just the most important question, then a binary split.
  const DEFAULT_QUESTIONR_SEED_PROMPT_1 = `You are a careful reader and subject matter expert of the following document.

{{docSections}}

## Your task

Let's define a question as a string of prose ending in a question mark.

What single overarching question does this document address? (The document addresses it with the whole of its text, so you do not need to quote anything.)

The framing of this question is the most important creative choice in the whole analysis, so do not settle on the first thing that comes to mind. Propose THREE candidate overarching questions, weigh the pros and cons of each, then commit to the best one.

Respond with exactly ONE JSON object (not an array). No other text.

{"candidates": [{"question": "...", "pros": "...", "cons": "..."}, {"question": "...", "pros": "...", "cons": "..."}, {"question": "...", "pros": "...", "cons": "..."}], "chosen": 0}

"chosen" is the 0-based index of the candidate you commit to.`;

  const DEFAULT_QUESTIONR_RECURSION_PROMPT_1 = `You are a careful reader and subject matter expert of the following document.

{{docSections}}

## Your task

Let's define a question as a string of prose ending in a question mark. The meaning of a sub-question is also defined by the verbatim text selected as addressing it.

The document addresses the following overarching question:

{{seedQuestion}}

Generate exactly TWO sub-questions that together divide the territory of the overarching question. The framing of the two sub-questions is the most important creative choice, so do not settle on the first thing that comes to mind: propose THREE candidate pairs of sub-questions, weigh the pros and cons of each, then commit to the best pair. For the committed pair only, extract from the document the exact verbatim text that addresses each sub-question.

Requirements for the committed pair:
1. Division: select text for each sub-question, and do not select the same passage for both. You may quote just the START of each passage — the rest of the run is filled in automatically — and you need not cover every sentence: any gap between your selections is assigned to the nearest sub-question.

Selections must be exact verbatim substrings of the text shown above.

Respond with exactly ONE JSON object. No other text:
{"candidates": [{"questions": ["...", "..."], "pros": "...", "cons": "..."}, {"questions": ["...", "..."], "pros": "...", "cons": "..."}, {"questions": ["...", "..."], "pros": "...", "cons": "..."}], "chosen": 0, "selections": [{"A": ["..."]}, {"A": ["..."]}]}

"chosen" is the 0-based index of the pair you commit to. "selections" has exactly two entries: the verbatim text addressing the first and second committed sub-question respectively. If the territory genuinely cannot be divided into two shared sub-questions, respond instead with {"atomic": true}.`;

  const FIREBASE_CONFIG = {
    apiKey: "YOUR_FIREBASE_API_KEY",
    authDomain: "your-project-id.firebaseapp.com",
    projectId: "your-project-id",
    storageBucket: "your-project-id.firebasestorage.app",
    messagingSenderId: "YOUR_PROJECT_NUMBER",
    appId: "YOUR_FIREBASE_APP_ID",
  };

  // ═════════════════════════════════════════════════════════════════════
  // STATE
  // ═════════════════════════════════════════════════════════════════════

  const state = {
    apiKey: "",
    oauthConnected: false,
    selectedModel: "",
    answeredBy: "",      // the model of the last answer that did not come from an OpenRouter key
    models: [],
    generating: false,
    abortController: null,
    hilinks: [],
    currentGenId: null,
    firestoreAvailable: false,
    highlightsVisible: true,
    aIsFirst: true,
    toggledOff: new Set(),
    mode: "contrastr",
    // Global API settings
    webGrounding: false,
    temperature: 0,
    responseFormat: "json_object",
    atomizrPrompt: "",   // "" = use DEFAULT_ATOMIZR_PROMPT (shared Layer-1 template)
    summarizePrompt: "", // "" = use DEFAULT_SUMMARIZE_PROMPT (Layer-N template)
    deheadrPrompt: "",   // "" = use DEFAULT_DEHEADR_PROMPT (deheadr Layer-1 template)
    cleanrPrompt: "",    // "" = use DEFAULT_CLEAN_PROMPT
    cleanrEffort: "low", // reasoning effort for cleanr: low | medium | high | none
  };

  const vennrState = {
    docCount: 3,
    docs: [],
    redactedDocs: [],
    results: [],
    sidebarChecked: new Set(),
    sidebarExpanded: new Set(),
    nextId: 0,
    nextOId: 0,             // phased importance counter for overlap items (O1, O2…)
    nextUId: 0,             // phased importance counter for single-doc items (U1, U2…)
    intersectionOnly: false,
    complete: false,        // true when generation exhausted all text
    // The extraction surface is ALWAYS the clean ellipsis ("...") view; the
    // model judges importance from a fixed per-doc context channel instead.
    renderOpts: { keep: false, marker: "..." },
    contexts: [],           // fixed per-doc context channel (original text or seeded summary)
    contextModes: [],       // "original" | "summary" per doc (for save/load + status)
    filter: { sign: "both", strength: 0, unique: true }, // sidebar agreement filter
    compliance: { detected: 0, reprompts: 0, enforced: 0 }, // re-quote stats per run
    promptTemplatePair: "", // "" = use DEFAULT_VENNER_PROMPT_PAIR (docCount==2)
    promptTemplateMulti: "",// "" = use DEFAULT_VENNER_PROMPT_MULTI (docCount>=3)
  };

  const contrastrState = {
    docs: [],              // [docA, docB] original text
    redactedDocs: [],      // [redactedA, redactedB]
    results: [],           // { id, direction, groupKey, selections, contrast, significance }
    sidebarChecked: new Set(),
    sidebarExpanded: new Set(),
    nextId: 0,
    complete: false,
    promptTemplate: "",    // "" = use DEFAULT_CONTRASTR_PROMPT
  };

  // Atomizr mode (Layer 1 of the two-layer pipeline): one document in,
  // a flat ordered list of self-contained sentences ("atoms") out, each
  // anchored to verbatim span(s). Shares the vennr/contrastr sidebar +
  // parallax machinery via activeSidebarState().
  const atomizrState = {
    doc: "",               // original document text
    // atomz_main (body): level 1 atoms + summary levels 2..N
    atoms: [],             // level 1: [{ id, ordinal, sentence, spans }]
    levels: [],            // levels 2..N: [{ id, ordinal, sentence, sources:[localIdx] }]
    // atomz_meta (reference appendix): same shape, separate track
    atomsMeta: [],         // level 1 reference atoms: [{ id, ordinal, sentence, spans }]
    levelsMeta: [],        // meta summary levels 2..N
    track: "both",         // "main" | "meta" | "both" — which track(s) to render/summarize
    targetLevel: 1,        // 1..9, shared rounds value applied per selected track
    sidebarChecked: new Set(), // global uids currently visible (across all boxes)
    sidebarExpanded: new Set(),
    complete: false,
  };

  // Cleanr mode: raw text (pasted / extracted) in, a clean faithful body plus a
  // separated reference apparatus out. Standalone — no highlight/sidebar
  // machinery; the result is just body + references, with a handoff to atomizr.
  const cleanrState = {
    pdfFile: null,          // attached PDF File (extracted on Cleanr), or null
    raw: "",               // pasted/dropped text input (paste path)
    spine: null,            // { text, tokens, source } from /spine (kept for the linked view)
    doc: null,              // the canonical .cleanr v2 JSON { main, meta, nonlang, source, metadata }
    complete: false,
  };

  // deheadr mode: the subtractive dual of atomizr. One document in, the same
  // document out with internally-facing heading material (titles, section
  // headings, page numbers, TOC, index) stripped and the body prose kept
  // verbatim. Standalone — no highlight/sidebar machinery; the result is an
  // annotated original (headings struck) beside the clean body.
  const deheadrState = {
    doc: "",               // original document text
    file: null,            // canonical .deheadr JSON { blocks, clean, ... } or null
    complete: false,
  };

  // factcheckr mode: errors-of-commission fact check (GUI client of the live
  // /api/factcheckr/run engine — see factcheckr-plan.md §10, factcheckr-api.md).
  // 1–10 documents + an optional prompt (the two-phase protocol trigger); the
  // full response object IS the .factcheckr file format.
  const factcheckrState = {
    docCount: 1,
    docs: [],              // original document texts (A, B, …)
    prompt: "",            // optional prompt text ("" = phase-1-only run)
    vennrFirst: false,     // 2+ docs: vennr pass seeds cross-doc contradiction checks
    file: null,            // full .factcheckr v1 response object or null
    complete: false,
  };

  // dependr mode: dependency outline over a lone document (dependr-plan.md).
  // Chunks = atomizr atoms at the selected level (main track only); per chunk
  // the model elicits a primary + ≤2 ranked secondary counterfactual
  // dependencies; primary links resolve to a forest rendered as the sidebar
  // outline with root-hue / depth-alpha highlights. Elicitation is
  // client-side (browser → OpenRouter, temperature 0); the substrate comes
  // from the atomizr Cloud Functions or an imported .atomizr file.
  const dependrState = {
    doc: "",               // original document text (post-clean when cleaned first)
    atoms: [],             // main-track level-1 atoms [{ id, ordinal, sentence, spans }]
    levels: [],            // main-track summary levels 2..N [{ id, ordinal, sentence, sources }]
    atomsMeta: [],         // reference track — carried for save round-trip, unused (plan #13)
    levelsMeta: [],
    level: 1,              // outline grain (1 = most granular, the default)
    chunks: [],            // DependrCore chunk table at `level`
    linksByLevel: {},      // level(string) -> resolved link array (re-elicited grains accumulate)
    forest: null,          // { parentOf, roots, subtreeCount, cycleBreaks } for `level`
    sidebarChecked: new Set(), // chunk ordinals (uids) with visible highlights
    selected: null,        // chunk id whose secondary deps are shown, or null
    substrateReady: false, // true after .atomizr import (skip substrate generation)
    source: "paste",       // paste | pdf | atomizr-import
    callCount: { link: 0, retries: 0, atomizr: 0, summarize: 0 },
    _batchErrors: [],      // failed LINK batches from the last elicitation (status display)
    complete: false,
  };

  // transformr mode: per-token surprisal/rank highlighting over a lone document
  // (transformr-plan.md). The ONLY mode that does not call OpenRouter — the
  // model runs in the browser on WebGPU via transformr-engines.js, so there is
  // no API key gate and no model-selector step. Toggling channel/ramp/
  // granularity re-renders from the stored profile without re-scoring.
  const transformrState = {
    doc: "",               // the verbatim document that was scored
    profile: null,         // { text, words, plan, model } from TransformrCore
    device: null,          // { device, maxBindingBytes, shaderF16, ... }
    stability: null,       // the chunk-stability verdict the run was gated on
    modelId: "",           // registry id in use
    dtype: "fp32",
    view: { channel: "rank", ramp: "fade", norm: "percentile", granularity: "token" },
    source: "paste",       // paste | file
    complete: false,
  };

  // questionr v2: interactive recursive decomposition. A binary tree of question
  // nodes grows top-down per tier; the user paces the depth. See QUESTIONR MODE.
  const questionrState = {
    docCount: 3,
    docs: [],
    redactedDocs: [],       // working copy; locked selections become "..."
    nodes: {},              // id -> { id, parentId, tier, level, question, documents, selections, coverage, children:[], locked }
    nextId: 0,
    tierRoots: [],          // root node id per tier, in order
    currentTier: -1,
    sidebarChecked: new Set(),   // node ids whose highlights are visible
    sidebarExpanded: new Set(),  // node ids expanded in the tree (legacy)
    sidebarCollapsed: new Set(), // level group keys ("lvl:N") that are collapsed
    seedTemplate: "",       // "" = DEFAULT_QUESTIONR_SEED_PROMPT (multi-doc)
    recursionTemplate: "",  // "" = DEFAULT_QUESTIONR_RECURSION_PROMPT (multi-doc)
    seedTemplate1: "",      // "" = DEFAULT_QUESTIONR_SEED_PROMPT_1 (single-doc)
    recursionTemplate1: "", // "" = DEFAULT_QUESTIONR_RECURSION_PROMPT_1 (single-doc)
    complete: false,
    callCount: 0,
    _choiceResolve: null,   // pending forced-choice Promise resolver
  };

  const QUESTIONR_MAX_LEVEL = 5;  // level 5 = up to 32 questions per tier

  // treemappr: consumes a .vennr/.contrastr/.questionr output file and re-presents
  // the highlighted material as treemap(s). Each visible checkbox item is a
  // partition sized by the characters it highlights (of the whole corpus, with an
  // unhighlighted remainder tile); within a partition, per-document rectangles are
  // colored by document id and overlap per a model-derived k-way region decomposition.
  const treemapprState = {
    sourceFormat: null,      // "vennr" | "contrastr" | "questionr"
    source: null,            // the loaded source output JSON
    sourceName: "",          // filename of the loaded source (for save metadata)
    docCount: 0,
    docTexts: [],            // ground text per document index
    totalChars: 0,           // normalized char count across all documents
    items: {},               // id(string) -> { id, label, sizes[], segs[][], participating[], totalChars }
    levels: [],              // [{ title, ids:[itemId...] }] (one treemap per level)
    overlaps: {},            // itemId -> { labels:[...], matrix:[[...]] } (cached, persisted)
    sidebarChecked: new Set(), // item ids whose partition is shown
    activeLevel: 0,          // index into levels[] currently shown (one map at a time)
    overlapTemplate: "",     // legacy regions-mode prompt ("" = built-in default)
    agreementPromptPair: "", // editable agreement prompt, 2 docs ("" = built-in default)
    agreementPromptMulti: "",// editable agreement prompt, 3+ docs ("" = built-in default)
    showRemainder: true,     // render the "unhighlighted" remainder tile
    overlapScope: "all",     // "all" present levels (default) | "level" (displayed only)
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
          webGrounding: state.webGrounding,
          temperature: state.temperature,
          responseFormat: state.responseFormat,
          vennrPromptTemplatePair: vennrState.promptTemplatePair,
          vennrPromptTemplateMulti: vennrState.promptTemplateMulti,
          questionrSeedTemplate: questionrState.seedTemplate,
          questionrRecursionTemplate: questionrState.recursionTemplate,
          questionrSeedTemplate1: questionrState.seedTemplate1,
          questionrRecursionTemplate1: questionrState.recursionTemplate1,
          contrastrPromptTemplate: contrastrState.promptTemplate,
          treemapprOverlapTemplate: treemapprState.overlapTemplate,
          treemapprAgreementPromptPair: treemapprState.agreementPromptPair,
          treemapprAgreementPromptMulti: treemapprState.agreementPromptMulti,
          atomizrPrompt: state.atomizrPrompt,
          summarizePrompt: state.summarizePrompt,
          deheadrPrompt: state.deheadrPrompt,
          cleanrPrompt: state.cleanrPrompt,
          cleanrEffort: state.cleanrEffort,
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
      state.webGrounding = saved.webGrounding || false;
      state.temperature = saved.temperature !== undefined ? saved.temperature : 0;
      state.responseFormat = saved.responseFormat || "json_object";
      // Back-compat: a pre-split single override applies to the MULTI template.
      vennrState.promptTemplatePair = saved.vennrPromptTemplatePair || "";
      vennrState.promptTemplateMulti = saved.vennrPromptTemplateMulti || saved.vennrPromptTemplate || "";
      questionrState.seedTemplate = saved.questionrSeedTemplate || "";
      questionrState.recursionTemplate = saved.questionrRecursionTemplate || "";
      questionrState.seedTemplate1 = saved.questionrSeedTemplate1 || "";
      questionrState.recursionTemplate1 = saved.questionrRecursionTemplate1 || "";
      contrastrState.promptTemplate = saved.contrastrPromptTemplate || "";
      treemapprState.overlapTemplate = saved.treemapprOverlapTemplate || "";
      treemapprState.agreementPromptPair = saved.treemapprAgreementPromptPair || "";
      treemapprState.agreementPromptMulti = saved.treemapprAgreementPromptMulti || "";
      state.atomizrPrompt = saved.atomizrPrompt || "";
      state.summarizePrompt = saved.summarizePrompt || "";
      state.deheadrPrompt = saved.deheadrPrompt || "";
      state.cleanrPrompt = saved.cleanrPrompt || "";
      state.cleanrEffort = saved.cleanrEffort || "low";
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
          if (state.mode === "vennr") startVennrGeneration();
          else if (state.mode === "questionr") startQuestionrGeneration();
          else if (state.mode === "contrastr") startContrastrGeneration();
          else if (state.mode === "atomizr") startAtomizrGeneration();
          else if (state.mode === "deheadr") startDeheadrGeneration();
          else if (state.mode === "factcheckr") startFactcheckrGeneration();
          else if (state.mode === "dependr") startDependrGeneration();
          else if (state.mode === "transformr") startTransformrGeneration();
          else if (state.mode === "cleanr") startCleanrGeneration();
          else startGeneration();
        }
      });
    });
  }

  // ═════════════════════════════════════════════════════════════════════
  // HILINK PROMPT (OpenRouter)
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

Selections can also be **discontinuous**: non-adjacent spans from the same document. In your JSON response, represent these as multiple elements in the array.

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
If no remaining connection is genuinely notable and distinct from the existing table — if you would be forcing or stretching to find something — respond with the exhausted JSON format shown below.

This is a correct and expected outcome, not a failure. A table of 3 hilinks for weakly related documents is just as valid as a table of 20 hilinks for deeply intertwined ones. The number of hilinks IS the relatedness metric.

## Response format
Respond with a single JSON object, no other text.

If a genuine connection remains:
{"a": ["exact quote segment 1", "exact quote segment 2"], "b": ["exact quote"], "type": "nest", "score": 85, "description": "..."}

- \`a\` and \`b\`: arrays of exact-quote strings. One element per continuous span; multiple for discontinuous. Use \`["[FULL TEXT]"]\` for full-document.
- \`type\`: "nest", "touch", or "echo"
- \`score\`: integer 1–100
- \`description\`: brief description of the connection

If no genuine connection remains:
{"exhausted": true, "reason": "..."}`;
  }

  function esc(s) {
    return s.replace(/\|/g, "\\|");
  }

  function recoverTruncatedJson(text) {
    const objects = [];
    let depth = 0, start = -1;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '"') {
        i++;
        while (i < text.length && text[i] !== '"') {
          if (text[i] === '\\') i++;
          i++;
        }
        continue;
      }
      if (ch === '{') { if (depth === 0) start = i; depth++; }
      else if (ch === '}') {
        depth--;
        if (depth === 0 && start !== -1) {
          try {
            objects.push(JSON.parse(text.substring(start, i + 1)));
          } catch (_) {}
          start = -1;
        }
      }
    }
    if (objects.length === 0) return null;
    console.log(`Recovered ${objects.length} JSON objects from truncated response`);
    return objects.length === 1 ? objects[0] : objects;
  }

  function stripCodeFences(text) {
    return text.replace(/^```json?\n?/, "").replace(/\n?```$/, "").trim();
  }

  // LLMs frequently emit LaTeX inside JSON strings with lone backslashes
  // (e.g. \mathcal, \dots, \{) which are NOT valid JSON escape sequences,
  // so JSON.parse throws. Double any backslash that isn't part of a valid
  // escape (\" \\ \/ \b \f \n \r \t \uXXXX). Already-doubled backslashes
  // are preserved.
  function sanitizeJsonEscapes(text) {
    return text.replace(/\\(u[0-9a-fA-F]{4}|["\\/bfnrt])|\\/g, (m, valid) =>
      valid ? m : "\\\\"
    );
  }

  // Robust parse of a model JSON response: try plain, then with backslash
  // repair, then truncation recovery. Returns the parsed object or null.
  function parseModelJson(raw) {
    const stripped = stripCodeFences(raw);
    try { return JSON.parse(stripped); } catch (_) {}
    try { return JSON.parse(sanitizeJsonEscapes(stripped)); } catch (_) {}
    return recoverTruncatedJson(sanitizeJsonEscapes(stripped))
      || recoverTruncatedJson(stripped);
  }

  function toArray(val) {
    if (Array.isArray(val)) return val;
    if (typeof val === "string" && val) return val.split(" /// ").map((s) => s.trim());
    return ["(unparsed)"];
  }

  // Stable, surface-noise-insensitive key for a result's selections, used to
  // detect when the model re-selects already-accounted text (a redaction or
  // convergence failure). Strips the "Not described:" prefix, collapses literal
  // "\n" sequences and real whitespace, and lowercases — so trailing-space,
  // escaped-newline, and casing variants of the same span dedup to one key.
  function selectionDedupKey(selections) {
    const norm = (s) =>
      String(s)
        .replace(/^Not described:\s*/i, "")
        .replace(/\\n/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
    return Object.keys(selections || {})
      .sort()
      .map((k) => k + ":" + toArray(selections[k]).map(norm).sort().join("|"))
      .join("||");
  }

  function parseHilinkResponse(text, id) {
    try {
      const obj = JSON.parse(stripCodeFences(text));
      if (obj.exhausted) {
        return { exhausted: true, reason: obj.reason || "" };
      }
      return {
        id,
        a: toArray(obj.a),
        b: toArray(obj.b),
        type: (obj.type || "(unparsed)").toLowerCase(),
        score: parseInt(obj.score, 10) || 0,
        desc: obj.description || "(no description)",
      };
    } catch (e) {
      console.warn("JSON parse failed, falling back to line parser:", e.message);
      if (text.startsWith("EXHAUSTED")) {
        return { exhausted: true, reason: text.replace(/^EXHAUSTED:\s*/, "").trim() };
      }
      return parseHilinkResponseLegacy(text, id);
    }
  }

  function parseHilinkResponseLegacy(text, id) {
    const lines = text.split("\n").filter((l) => l.trim());
    let a = "", b = "", type = "", score = 0, desc = "";
    for (const line of lines) {
      if (line.startsWith("A:")) a = line.replace(/^A:\s*/, "").trim();
      else if (line.startsWith("B:")) b = line.replace(/^B:\s*/, "").trim();
      else if (line.startsWith("TYPE:")) type = line.replace(/^TYPE:\s*/, "").trim().toLowerCase();
      else if (line.startsWith("SCORE:")) score = parseInt(line.replace(/^SCORE:\s*/, "").trim(), 10) || 0;
      else if (line.startsWith("DESCRIPTION:")) desc = line.replace(/^DESCRIPTION:\s*/, "").trim();
    }
    if (!a || !b || !type) {
      const parts = lines.slice(0, 5);
      a = a || parts[0] || "(unparsed)";
      b = b || parts[1] || "(unparsed)";
      type = type || parts[2] || "(unparsed)";
    }
    return { id, a: toArray(a), b: toArray(b), type, score, desc: desc || "(no description)" };
  }

  // ═════════════════════════════════════════════════════════════════════
  // WHICH AI ANSWERS: the visitor's OpenRouter key when there is one, else
  // their GitHub Copilot plan or the subscriptions they ask through onebrowser, in its
  // window, else free AI. All but the first are asked through functions/ai.js.
  // ═════════════════════════════════════════════════════════════════════

  // Free AI is slower and its requests are counted, and subscriptions answer one
  // request at a time, so "Auto" stops earlier on both.
  const SLOW_AUTO_CAP = 10;
  const autoCap = (cap) => (state.apiKey || (ownPlan.on && !ownPlan.plans) ? cap : SLOW_AUTO_CAP);

  // The account in use, for the visitor. Empty on free AI.
  const ownName = () => (state.apiKey ? "OpenRouter" : ownPlan.plans ? "onebrowser" : ownPlan.on ? "GitHub Copilot" : "");

  // `own`: why this tool can't run on free AI, for one that can't.
  // `then`: whether the tab's run starts by itself once there is an account.
  function readyToAsk({ own = "", then = true } = {}) {
    if (state.apiKey ? state.selectedModel : !own) return true;
    state._pendingGeneration = then;
    if (state.apiKey) openModelSelector();
    else openKeyWindow(own);
    return false;
  }

  function openKeyWindow(why) {
    $("auth-why").textContent = why;
    showOverlay("auth-overlay");
  }

  function chooseModel() {
    if (state.apiKey) openModelSelector();
    else accountChoices.open();
  }

  // What a request to one of our functions carries to say which AI answers it.
  async function whoAsks({ model = state.selectedModel, web = state.webGrounding } = {}) {
    if (state.apiKey) return { apiKey: state.apiKey, model: model + (web ? ":online" : "") };
    if (ownPlan.on) return { pass: await ownPlan.pass() };
    return { ai: "free", zone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  }

  // The model named in saved files.
  const modelName = () => (state.apiKey ? state.selectedModel : state.answeredBy);

  // POST to one of our functions, at its direct URL: Hosting ends a request after
  // 60 seconds. A long answer comes with spaces in front, and an error can come
  // with status 200, because the spaces had already been sent.
  async function askFunction(name, body, signal, who) {
    const send = async (paid) => {
      const res = await fetch(`${ATOMIZR_FN_ORIGIN}/${name}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, ...paid }),
        signal,
      });
      const data = await res.json().catch(() => ({ error: `The AI could not be reached (HTTP ${res.status}). Try again.` }));
      if (!res.ok || data.error) throw new Error(data.detail || data.error || `HTTP ${res.status}`);
      return data;
    };
    if (state.apiKey || !ownPlan.plans) return send(await whoAsks(who));
    return inTurn(() => {
      if (!ownPlan.plans) throw new Error("The onebrowser window was closed, so no answer came.");
      return ownPlan.through(send);
    }, signal);
  }

  // That window takes one question at a time. Stopping frees the page at
  // once; the next question waits until the window is done with the one before.
  let lastTurn = Promise.resolve();
  function inTurn(work, signal) {
    const turn = lastTurn.then(() => { signal?.throwIfAborted(); return work(); });
    lastTurn = turn.catch(() => {});
    if (!signal) return turn;
    return Promise.race([turn, new Promise((_, no) => {
      if (signal.aborted) no(signal.reason);
      signal.addEventListener("abort", () => no(signal.reason), { once: true });
    })]);
  }

  async function askVisitorAi(prompt, signal, opts) {
    const messages = Array.isArray(prompt) ? prompt : [{ role: "user", content: prompt }];
    const json = opts.json !== false && state.responseFormat === "json_object";
    const data = await askFunction("askModel", { messages, ...(json ? { response_format: { type: "json_object" } } : {}) }, signal);
    state.answeredBy = data.by || "";
    return data.text;
  }

  // ── Signing in ──────────────────────────────────────────────────────

  // This site's app at GitHub; functions/wikiware.settings.js holds the same id.
  const COPILOT = { clientId: "" };
  const ownPlan = ownAccount({
    label: "your-project-id.web.app",
    copilot: COPILOT,
    back: "/",
    changed: () => updateAuthUI(),
    problem: (words) => alert(words),
  });
  const accountChoices = accountWindow({
    copilot: COPILOT,
    pick: (provider) => {
      if (provider === "plans") return ownPlan.leave(provider);
      keepDraft();
      if (provider === "copilot") ownPlan.leave(provider);
      else startOAuthLogin();
    },
  });

  function leaveAccount() {
    if (state.apiKey) {
      if (!confirm("Disconnect from OpenRouter and go back to free AI?")) return;
      state.apiKey = "";
      state.oauthConnected = false;
      saveState();
      updateAuthUI();
    } else if (confirm(ownPlan.plans ? "Close onebrowser's window and go back to free AI?" : "Sign out of GitHub Copilot and go back to free AI?")) ownPlan.signOut();
  }

  // The same account for the wikiware box at the foot of the page (box.js). It sets `changed`.
  const boxAi = {
    changed: null,
    get on() { return !!state.apiKey || ownPlan.on; },
    get busy() { return ownPlan.busy; },
    get line() { return state.apiKey ? { text: "Using your OpenRouter account.", button: "Go back to free AI" } : ownPlan.line; },
    choose(typed) { boxDraft = typed; accountChoices.open(); },
    signOut: leaveAccount,
    lost() { if (!state.apiKey) ownPlan.lost(); },
    spent(cost) { if (!state.apiKey) ownPlan.spent(cost); },
    // An OpenRouter key stays in this browser, so the page asks: the server writes each prompt and gets the answer.
    async through(send, near) {
      if (!state.apiKey) return ownPlan.plans ? inTurn(() => ownPlan.through(send)) : ownPlan.through(send, near);
      if (!state.selectedModel) { openModelSelector(); throw new Error("Choose a model first. Your words are still here."); }
      const answers = [];
      let kept = {};
      for (;;) {
        const data = await send({ plans: { answers, by: state.selectedModel, kept } });
        if (!data || typeof data.ask !== "string") return data;
        answers.push(await callOpenRouter(data.ask, null, { json: false }));
        kept = data.kept || {};
      }
    },
  };
  let boxDraft = "";
  window.hilinkAi = boxAi;

  // The sign-in page replaces this one: what was typed comes back afterwards.
  const BOX_DRAFT_KEY = "hilink-box-draft";
  const DRAFT_KEY = "hilink-draft";
  const DRAFT_COUNTS = { vennr: "vennr-n-select", questionr: "questionr-n-select", factcheckr: "factcheckr-n-select" };

  function keepDraft() {
    try { if (boxDraft) sessionStorage.setItem(BOX_DRAFT_KEY, boxDraft); } catch (_) { /* not kept */ }
    if (exampleShown.has(state.mode) || !inputsHaveText()) return;
    const texts = [...document.querySelectorAll("#doc-panels textarea")].map((t) => [t.id, t.value]);
    const count = DRAFT_COUNTS[state.mode] ? $(DRAFT_COUNTS[state.mode]).value : null;
    try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ mode: state.mode, count, texts })); } catch (_) { /* too long to keep */ }
  }

  function restoreDraft() {
    try {
      const draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY));
      sessionStorage.removeItem(DRAFT_KEY);
      if (!draft) return;
      switchMode(draft.mode);
      if (draft.count) {
        const select = $(DRAFT_COUNTS[draft.mode]);
        select.value = draft.count;
        select.dispatchEvent(new Event("change"));
      }
      for (const [id, text] of draft.texts) if ($(id)) $(id).value = text;
    } catch (_) { /* nothing usable was kept */ }
  }

  // ═════════════════════════════════════════════════════════════════════
  // OPENROUTER API CALLS
  // ═════════════════════════════════════════════════════════════════════

  async function callOpenRouter(prompt, signal, opts = {}) {
    if (!state.apiKey) return askVisitorAi(prompt, signal, opts);
    const modelId = state.selectedModel + (state.webGrounding ? ":online" : "");
    // `prompt` may be a string (single user turn) or a full messages array
    // (used by the corrective re-prompt conversation).
    const messages = Array.isArray(prompt) ? prompt : [{ role: "user", content: prompt }];

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        const body = {
          model: modelId,
          messages,
          // opts.temperature overrides the global setting (dependr's LINK
          // calls are pinned to 0 per the project constraint).
          temperature: opts.temperature != null ? opts.temperature : state.temperature,
        };
        // opts.json === false → plain prose (e.g. the seeding summary call).
        if (opts.json !== false && state.responseFormat && state.responseFormat !== "none") {
          body.response_format = { type: state.responseFormat };
        }
        // Per-attempt timeout: a stalled connection must never freeze a run
        // (auto scoping makes dozens of sequential calls). Our timeout abort
        // is converted to a plain error so the retry loop treats it like a
        // 5xx; only the caller's signal aborts the run.
        const ctl = new AbortController();
        const onAbort = () => ctl.abort();
        if (signal) signal.addEventListener("abort", onAbort, { once: true });
        const timer = setTimeout(() => ctl.abort(), 120000);
        let res;
        try {
          res = await fetch(OPENROUTER_API_URL, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${state.apiKey}`,
              "Content-Type": "application/json",
              "HTTP-Referer": window.location.origin,
              "X-Title": "hilink",
            },
            body: JSON.stringify(body),
            signal: ctl.signal,
          });
        } catch (e) {
          if (signal && signal.aborted) throw e;
          if (e.name === "AbortError") throw new Error("Request timed out (120s)");
          throw e;
        } finally {
          clearTimeout(timer);
          if (signal) signal.removeEventListener("abort", onAbort);
        }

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

    if (!readyToAsk()) return;

    const selectVal = $("max-hilinks-select").value;
    const autoMode = selectVal === "auto";
    const maxHilinks = autoMode ? autoCap(HARD_CAP) : parseInt(selectVal, 10);
    dismissExampleBanner();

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
      model: modelName() || "free AI",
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
                    `| ${h.id} | ${esc(h.a.join(" /// "))} | ${esc(h.b.join(" /// "))} | ${h.type} | ${h.score} | ${esc(h.desc)} |`
                )
                .join("\n");

        const prompt = buildPrompt(docA, docB, existing);

        if (autoMode) {
          updateStatus(`Generating hilink ${i + 1}...`, null, null);
        } else {
          updateStatus(`Generating hilink ${i + 1}/${maxHilinks}...`, i, maxHilinks);
        }

        const text = await callOpenRouter(prompt, state.abortController.signal);
        const parsed = parseHilinkResponse(text.trim(), i + 1);

        if (parsed.exhausted) {
          stopReason = "exhausted";
          stopDetail = parsed.reason || "Connection space saturated.";
          break;
        }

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
    // Release a questionr forced-choice that's awaiting input (so its loop unwinds).
    if (questionrState._choiceResolve) {
      const r = questionrState._choiceResolve;
      questionrState._choiceResolve = null;
      r(null);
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

  // Escape HTML-like angle brackets so renderMarkdown() renders them as literal text
  // (e.g. <DATE>, <REDACTED>, etc. won't be swallowed by the HTML parser)
  function escapeAngleBrackets(text) {
    return text.replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function renderMarkdown(text) {
    return marked.parse(escapeAngleBrackets(text));
  }

  // The document panels are rendered through marked, which strips markdown
  // markup (**bold**, ## headings, - lists, [links](url)). The model's
  // verbatim selections frequently INCLUDE that markup, so to locate them in
  // the rendered DOM we must strip the markup the same way. Render the query
  // through the identical pipeline and take its textContent.
  function renderedTextOf(md) {
    const div = document.createElement("div");
    div.innerHTML = renderMarkdown(md);
    return div.textContent || "";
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

    // Strip markdown markup from the query to match the rendered document text.
    let normQuery = normalizeWS(renderedTextOf(query));
    if (!normQuery) normQuery = normalizeWS(query);

    function searchNorm(haystack, needle, from) {
      const idx = haystack.indexOf(needle, from);
      if (idx !== -1) return idx;
      return haystack.toLowerCase().indexOf(needle.toLowerCase(), from);
    }

    function makeRange(idx, len) {
      const origStart = normToOrig[idx];
      const origEnd = normToOrig[idx + len - 1];
      if (origStart === undefined || origEnd === undefined) return null;
      const startInfo = map[origStart];
      const endInfo = map[origEnd];
      if (!startInfo || !endInfo) return null;
      try {
        const range = document.createRange();
        range.setStart(startInfo.node, startInfo.offset);
        range.setEnd(endInfo.node, endInfo.offset + 1);
        return range;
      } catch (_) { return null; }
    }

    const ranges = [];
    let searchFrom = 0;

    while (true) {
      const idx = searchNorm(normText, normQuery, searchFrom);
      if (idx === -1) break;
      const range = makeRange(idx, normQuery.length);
      if (range) ranges.push(range);
      searchFrom = idx + normQuery.length;
    }

    // Fallback: strip leading list-number prefix (e.g. "1.  ", "3.  ")
    // marked converts "\n1.  TEXT" into <ol><li>TEXT</li></ol>, stripping the number
    if (ranges.length === 0) {
      const stripped = normQuery.replace(/^\d+\.\s+/, "");
      if (stripped !== normQuery && stripped.length > 0) {
        let sf = 0;
        while (true) {
          const idx = searchNorm(normText, stripped, sf);
          if (idx === -1) break;
          const range = makeRange(idx, stripped.length);
          if (range) ranges.push(range);
          sf = idx + stripped.length;
        }
      }
    }

    if (ranges.length === 0 && normQuery.length > 20) {
      const words = normQuery.split(" ");
      const prefix = words.slice(0, Math.min(6, words.length)).join(" ");
      const suffix = words.slice(-Math.min(6, words.length)).join(" ");
      const pIdx = searchNorm(normText, prefix, 0);
      if (pIdx !== -1) {
        const searchEnd = Math.min(pIdx + normQuery.length * 2, normText.length);
        const sIdx = searchNorm(normText.substring(0, searchEnd), suffix, pIdx);
        if (sIdx !== -1) {
          const totalLen = sIdx + suffix.length - pIdx;
          const range = makeRange(pIdx, totalLen);
          if (range) ranges.push(range);
        }
      }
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

  function highlightSide(containerEl, segments, hilink, idx, color, side) {
    if (segments.length === 1 && segments[0] === "[FULL TEXT]") {
      injectFullTextIndicator(containerEl, hilink, idx, color);
      return;
    }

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
            (side === "A" ? hilink.b : hilink.a).join(" /// ");
          mark.addEventListener("mouseenter", onMarkHover);
          mark.addEventListener("mouseleave", onMarkLeave);
          mark.addEventListener("click", onMarkClick);
          mark.addEventListener("dblclick", onMarkDblClick);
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
    wrapper.dataset.hilinkId = hilink.id;
    wrapper.dataset.hilinkPartner = "[FULL TEXT]";
    wrapper.addEventListener("mouseenter", onMarkHover);
    wrapper.addEventListener("mouseleave", onMarkLeave);
    wrapper.addEventListener("click", onMarkClick);
    wrapper.addEventListener("dblclick", onMarkDblClick);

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

  // ── Interaction: hover, click, double-click, tooltips ───────────────

  let openTooltips = [];

  function isHilinkHidden(hilinkId) {
    return !state.highlightsVisible || state.toggledOff.has(String(hilinkId));
  }

  function onMarkHover(e) {
    const el = e.currentTarget;
    const hilinkId = el.dataset.hilinkId;
    if (isHilinkHidden(hilinkId)) {
      setHilinkMarkColor(hilinkId, colorForHilink(parseInt(el.dataset.hilinkIdx, 10)));
    }
  }

  function onMarkLeave(e) {
    const el = e.currentTarget;
    const hilinkId = el.dataset.hilinkId;
    if (isHilinkHidden(hilinkId)) {
      setHilinkMarkColor(hilinkId, "transparent");
    }
  }

  let lastTap = { id: null, at: 0 };

  function onMarkClick(e) {
    e.stopPropagation();
    const el = e.currentTarget;
    const hilinkId = String(el.dataset.hilinkId);
    toggleHilinkVisibility(hilinkId);
    // Not every touch browser turns two quick taps into a double-click, so count them here.
    if (!matchMedia("(hover: none)").matches) return;
    const again = lastTap.id === hilinkId && e.timeStamp - lastTap.at < 400;
    lastTap = again ? { id: null, at: 0 } : { id: hilinkId, at: e.timeStamp };
    if (again) showTooltipForMark(el);
  }

  function onMarkDblClick(e) {
    e.preventDefault();
    e.stopPropagation();
    if (matchMedia("(hover: none)").matches) return; // onMarkClick counts the taps
    const el = e.currentTarget;
    showTooltipForMark(el);
  }

  function showTooltipForMark(el) {
    const idx = parseInt(el.dataset.hilinkIdx, 10);
    const type = el.dataset.hilinkType;
    const score = el.dataset.hilinkScore;
    const desc = el.dataset.hilinkDesc;
    const partner = el.dataset.hilinkPartner || "[FULL TEXT]";
    const color = opaqueColor(idx);

    const tip = document.createElement("div");
    tip.className = "hilink-tooltip";
    tip.innerHTML = `
      <button class="tooltip-close">&times;</button>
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

    tip.querySelector(".tooltip-close").addEventListener("click", () => {
      removeTooltip(tip);
    });

    tip.addEventListener("mouseleave", () => {
      removeTooltip(tip);
    });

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
    openTooltips.push(tip);
  }

  function removeTooltip(tip) {
    tip.remove();
    openTooltips = openTooltips.filter((t) => t !== tip);
  }

  function dismissAllTooltips() {
    openTooltips.forEach((t) => t.remove());
    openTooltips = [];
  }

  function toggleHilinkVisibility(hilinkId) {
    hilinkId = String(hilinkId);
    const idx = state.hilinks.findIndex((h) => String(h.id) === hilinkId);
    if (idx === -1) return;

    if (state.toggledOff.has(hilinkId)) {
      state.toggledOff.delete(hilinkId);
      const color = colorForHilink(idx);
      setHilinkMarkColor(hilinkId, color);
      syncTableRow(hilinkId, true);
    } else {
      state.toggledOff.add(hilinkId);
      setHilinkMarkColor(hilinkId, "transparent");
      syncTableRow(hilinkId, false);
    }
  }

  function setHilinkMarkColor(hilinkId, color) {
    document.querySelectorAll(`mark.hilink-mark[data-hilink-id="${hilinkId}"]`).forEach((m) => {
      m.style.backgroundColor = color;
    });
  }

  function syncTableRow(hilinkId, on) {
    const row = document.querySelector(`tr[data-hilink-id="${hilinkId}"]`);
    if (!row) return;
    const idx = state.hilinks.findIndex((h) => String(h.id) === String(hilinkId));
    if (on) {
      row.classList.remove("row-off");
      row.style.borderLeftColor = colorForHilink(idx).replace("0.35)", "0.85)");
    } else {
      row.classList.add("row-off");
      row.style.borderLeftColor = "transparent";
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

  // Right-justified per-box "Copy" control for document panel headers.
  function panelCopyBtnHTML() {
    return `<button type="button" class="panel-copy-btn" title="Copy this box's text">Copy</button>`;
  }

  // Copy `text` to the clipboard and flash the button. Falls back to execCommand
  // where the async Clipboard API isn't available.
  async function copyTextToClipboard(text, btn) {
    const flash = () => {
      if (!btn) return;
      const orig = btn.textContent;
      btn.textContent = "Copied";
      btn.classList.add("copied");
      setTimeout(() => { btn.textContent = orig; btn.classList.remove("copied"); }, 1200);
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        flash();
        return;
      }
    } catch (_) { /* fall through */ }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      flash();
    } catch (_) { /* give up silently */ }
  }

  // Wire the copy button inside a freshly-built panel to copy `text`.
  function wirePanelCopy(panelEl, text) {
    const btn = panelEl && panelEl.querySelector(".panel-copy-btn");
    if (btn) btn.addEventListener("click", () => copyTextToClipboard(text || "", btn));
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
    const own = ownName();
    const btn = $("auth-status-btn");
    btn.classList.toggle("connected", !!own);
    btn.querySelector(".auth-label").textContent = own || "free AI";
    btn.title = ownPlan.plans && !state.apiKey ? ownPlan.line.text : own ? `AI runs on your ${own} account` : "AI is free here. Click to use an account of yours";
    $("ai-note").style.display = own || state.mode === "transformr" ? "none" : "";
    updateModelDisplay();
    boxAi.changed?.();
  }

  function updateModelDisplay() {
    const txt = state.apiKey ? state.selectedModel || "select model" : ownName() || "free AI";
    const display = $("model-display");
    if (display) display.textContent = txt;
    const tmDisplay = $("tm-model-display");
    if (tmDisplay) tmDisplay.textContent = txt;
  }

  function switchToRenderedView(doc1, doc2) {
    $("doc1-input").style.display = "none";
    $("doc2-input").style.display = "none";

    const r1 = $("doc1-rendered");
    const r2 = $("doc2-rendered");
    r1.innerHTML = renderMarkdown(doc1);
    r2.innerHTML = renderMarkdown(doc2);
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
    $("generate-btn-text").textContent = "Stop";
    btn.classList.add("stop-mode");
    $("header-stop-btn").style.display = "inline-block";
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
    $("generate-btn-text").textContent = "Reset";
    btn.classList.remove("stop-mode");
    btn.classList.add("reset-mode");
    $("header-stop-btn").style.display = "none";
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

  function addHilinkRow(hilink, scrollTo = true) {
    const tbody = $("hilinks-tbody");
    const tr = document.createElement("tr");
    tr.className = "highlight-row";
    tr.dataset.hilinkId = hilink.id;
    const idx = hilink.id - 1;
    const bgColor = colorForHilink(idx);
    const borderColor = bgColor.replace("0.35)", "0.85)");
    const typeTooltip = TYPE_TOOLTIPS[hilink.type] || "";
    tr.style.borderLeftColor = borderColor;
    tr.innerHTML = `
      <td class="col-id"><span class="hilink-id-swatch" style="background:${bgColor}">${hilink.id}</span></td>
      <td class="col-a"><div class="cell-quote">${escHtml(truncate(hilink.a.join(" /// "), 120))}</div></td>
      <td class="col-b"><div class="cell-quote">${escHtml(truncate(hilink.b.join(" /// "), 120))}</div></td>
      <td class="col-type" title="${escHtml(typeTooltip)}"><span class="type-badge type-${hilink.type}">${hilink.type}</span></td>
      <td class="col-score" title="${escHtml(SCORE_TOOLTIP)}"><span class="score-value">${hilink.score}</span></td>
      <td class="col-desc">${escHtml(hilink.desc)}</td>
    `;
    tr.addEventListener("click", () => {
      toggleHilinkVisibility(hilink.id);
    });
    tbody.appendChild(tr);

    if (scrollTo) tr.scrollIntoView({ behavior: "smooth", block: "nearest" });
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
  // VENNER MODE
  // ═════════════════════════════════════════════════════════════════════

  const DOC_LABELS = "ABCDEFGHIJ";

  // ── Markdown preview for INPUT boxes (all modes) ─────────────────
  // Pasted markdown renders in the panel's existing .doc-rendered sibling on
  // blur; clicking the rendered view returns to the editable textarea. Uses
  // event delegation so dynamically (re)built panels need no re-wiring. The
  // data-input-preview flag scopes click-to-edit to previews created here,
  // never the generation views that share these divs (e.g. hilink results).
  function inputPreviewSibling(ta) {
    if (!ta || !ta.classList || !ta.classList.contains("doc-input")) return null;
    return ta.parentElement ? ta.parentElement.querySelector(".doc-rendered") : null;
  }
  function showInputPreview(ta) {
    const rd = inputPreviewSibling(ta);
    if (!rd || state.generating) return;
    if (typeof prepFiles !== "undefined" && prepFiles.has(ta.id)) return; // a PDF chip owns this box
    if (!ta.value.trim()) return;
    rd.innerHTML = renderMarkdown(ta.value);
    rd.dataset.inputPreview = "1";
    rd.style.display = "block";
    ta.style.display = "none";
  }
  function refreshInputPreviews() {
    for (const ta of document.querySelectorAll("textarea.doc-input")) {
      const rd = inputPreviewSibling(ta);
      if (!rd) continue;
      if (ta.value.trim() && ta.style.display !== "none") showInputPreview(ta);
      else if (!ta.value.trim() && rd.dataset.inputPreview === "1") {
        rd.style.display = "none"; delete rd.dataset.inputPreview; ta.style.display = "";
      }
    }
  }
  document.addEventListener("focusout", (e) => {
    if (e.target && e.target.matches && e.target.matches("textarea.doc-input")) showInputPreview(e.target);
  });
  document.addEventListener("click", (e) => {
    const rd = e.target && e.target.closest ? e.target.closest(".doc-rendered[data-input-preview='1']") : null;
    if (!rd || state.generating) return;
    const ta = rd.parentElement ? rd.parentElement.querySelector("textarea.doc-input") : null;
    if (!ta) return;
    rd.style.display = "none";
    delete rd.dataset.inputPreview;
    ta.style.display = "";
    ta.focus();
  });

  function switchMode(mode) {
    // Deferred so load/restore flows that populate textareas right after
    // switching mode get the rendered-by-default input view.
    requestAnimationFrame(refreshInputPreviews);
    state.mode = mode;
    wirePrepDelegation();
    prepClearFiles();
    $("mode-hilink").classList.toggle("active", mode === "hilink");
    $("mode-vennr").classList.toggle("active", mode === "vennr");
    $("mode-questionr").classList.toggle("active", mode === "questionr");
    $("mode-contrastr").classList.toggle("active", mode === "contrastr");
    $("mode-atomizr").classList.toggle("active", mode === "atomizr");
    $("mode-deheadr").classList.toggle("active", mode === "deheadr");
    $("mode-cleanr").classList.toggle("active", mode === "cleanr");
    $("mode-treemappr").classList.toggle("active", mode === "treemappr");
    $("mode-factcheckr").classList.toggle("active", mode === "factcheckr");
    $("mode-dependr").classList.toggle("active", mode === "dependr");
    $("mode-transformr").classList.toggle("active", mode === "transformr");

    // The hilink tab does not keep its results, so its example starts over.
    if (mode === "hilink") exampleShown.delete("hilink");
    if (exampleShown.has(mode)) showExampleBanner(mode);
    else hideExampleBanner();

    cleanupVennrSidebar();

    // Reset shared layout
    $("vennr-layout").style.display = "none";
    $("vennr-layout").innerHTML = "";
    $("vennr-layout").className = "vennr-layout"; // drop factcheckr's fc-layout variant

    // Hide all mode-specific controls first
    $("max-hilinks-group").style.display = "none";
    $("max-contrastrs-group").style.display = "none";
    $("lucky-btn").style.display = "none";
    $("load-last-btn").style.display = "none";
    $("vennr-load-btn").style.display = "none";
    $("vennr-save-btn").style.display = "none";
    $("intersection-only-group").style.display = "none";
    $("complete-vennr-btn").style.display = "none";
    $("complete-contrastr-btn").style.display = "none";
    $("contrastr-save-btn").style.display = "none";
    $("contrastr-load-btn").style.display = "none";
    $("questionr-save-btn").style.display = "none";
    $("questionr-load-btn").style.display = "none";
    if ($("questionr-scope-select")) $("questionr-scope-select").style.display = "none";
    $("atomizr-save-btn").style.display = "none";
    $("atomizr-load-btn").style.display = "none";
    $("atomizr-level-select").style.display = "none";
    $("atomizr-track-select").style.display = "none";
    $("atomizr-clean-first-group").style.display = "none";
    $("deheadr-save-btn").style.display = "none";
    $("deheadr-load-btn").style.display = "none";
    $("factcheckr-save-btn").style.display = "none";
    $("factcheckr-load-btn").style.display = "none";
    $("factcheckr-vennr-first-group").style.display = "none";
    $("dependr-save-btn").style.display = "none";
    $("dependr-load-btn").style.display = "none";
    $("dependr-import-btn").style.display = "none";
    $("dependr-level-select").style.display = "none";
    $("dependr-clean-first-group").style.display = "none";
    $("transformr-save-btn").style.display = "none";
    $("transformr-load-btn").style.display = "none";
    $("transformr-model-select").style.display = "none";
    $("transformr-dtype-select").style.display = "none";
    $("transformr-channel-select").style.display = "none";
    $("transformr-ramp-select").style.display = "none";
    $("transformr-gran-select").style.display = "none";
    $("ai-note").style.display = ownName() || mode === "transformr" ? "none" : "";
    // The OpenRouter picker is meaningless in transformr mode — the model runs
    // locally — so it is hidden there and restored for every other mode.
    $("model-select-btn").style.display = "";
    $("api-settings-btn").style.display = "";
    $("transformr-local-note").style.display = "none";
    $("cleanr-save-btn").style.display = "none";
    $("cleanr-load-btn").style.display = "none";
    $("cleanr-effort-select").style.display = "none";
    $("treemappr-save-btn").style.display = "none";
    $("treemappr-load-btn").style.display = "none";
    $("treemappr-overlap-btn").style.display = "none";
    $("prep-group").style.display = "none";
    $("hilinks-section").style.display = "none";
    // Clear the generate-button mode up front so each branch's results-view
    // rebuild can re-add "reset-mode"; input views leave it off. (Stripping it at
    // the END would undo the rebuild's add — leaving a "Reset" button with no
    // reset-mode class, which then dispatches to generate instead of reset.)
    $("generate-btn").classList.remove("reset-mode", "stop-mode");
    // Likewise the status line: a results view shows its own again.
    $("generation-status").style.display = "none";

    if (mode === "vennr") {
      $("vennr-load-btn").style.display = "inline-block";
      $("intersection-only-group").style.display = "";
      if (vennrState.results.length > 0 && vennrState.docs.length > 0) {
        rebuildVennrView();
      } else {
        $("doc-panels").style.display = "";
        renderVennrPanels(vennrState.docCount);
        $("prep-group").style.display = "";
        $("load-last-btn").style.display = localStorage.getItem("vennr-last-docs") ? "inline-block" : "none";
        $("vennr-save-btn").style.display = "none";
        $("generate-btn-text").textContent = "Let's Vennrate";
      }
    } else if (mode === "questionr") {
      $("questionr-load-btn").style.display = "inline-block";
      if ($("questionr-scope-select")) $("questionr-scope-select").style.display = "inline-block";
      if (questionrState.tierRoots.length > 0 && questionrState.docs.length > 0) {
        rebuildQuestionrView();
      } else {
        $("doc-panels").style.display = "";
        renderQuestionrPanels(questionrState.docCount);
        $("prep-group").style.display = "";
        $("load-last-btn").style.display = localStorage.getItem("questionr-last-docs") ? "inline-block" : "none";
        $("generate-btn-text").textContent = "Questionr";
      }
    } else if (mode === "contrastr") {
      $("max-contrastrs-group").style.display = "";
      if (contrastrState.results.length > 0 && contrastrState.docs.length === 2) {
        rebuildContrastrView();
      } else {
        $("doc-panels").style.display = "";
        restoreHilinkPanels();
        $("prep-group").style.display = "";
        $("load-last-btn").style.display = localStorage.getItem("contrastr-last-docs") ? "inline-block" : "none";
        $("contrastr-load-btn").style.display = "inline-block";
        $("generate-btn-text").textContent = "Contrastr";
      }
    } else if (mode === "atomizr") {
      $("atomizr-level-select").style.display = "inline-block";
      $("atomizr-level-select").value = String(atomizrState.targetLevel);
      $("atomizr-track-select").style.display = "inline-block";
      $("atomizr-track-select").value = atomizrState.track;
      $("atomizr-clean-first-group").style.display = "";
      if (atomizrState.atoms.length > 0 && atomizrState.doc) {
        rebuildAtomizrView();
      } else {
        $("doc-panels").style.display = "";
        renderAtomizrInput();
        $("load-last-btn").style.display = localStorage.getItem("atomizr-last-doc") ? "inline-block" : "none";
        $("atomizr-load-btn").style.display = "inline-block";
        $("generate-btn-text").textContent = "Atomizr";
      }
    } else if (mode === "deheadr") {
      if (deheadrState.complete && deheadrState.file) {
        rebuildDeheadrView();
      } else {
        $("doc-panels").style.display = "";
        renderDeheadrInput();
        $("load-last-btn").style.display = localStorage.getItem("deheadr-last-doc") ? "inline-block" : "none";
        $("deheadr-load-btn").style.display = "inline-block";
        $("generate-btn-text").textContent = "Deheadr";
      }
    } else if (mode === "factcheckr") {
      $("factcheckr-load-btn").style.display = "inline-block";
      if (factcheckrState.complete && factcheckrState.file) {
        rebuildFactcheckrView();
      } else {
        $("doc-panels").style.display = "";
        renderFactcheckrPanels(factcheckrState.docCount);
        $("load-last-btn").style.display = localStorage.getItem("factcheckr-last-docs") ? "inline-block" : "none";
        $("generate-btn-text").textContent = "Factcheckr";
      }
    } else if (mode === "dependr") {
      $("dependr-level-select").style.display = "inline-block";
      $("dependr-level-select").value = String(dependrState.level);
      $("dependr-clean-first-group").style.display = "";
      $("dependr-load-btn").style.display = "inline-block";
      $("dependr-import-btn").style.display = "inline-block";
      if (dependrState.complete && dependrState.doc) {
        rebuildDependrView();
      } else {
        $("doc-panels").style.display = "";
        renderDependrInput();
        $("load-last-btn").style.display = localStorage.getItem("dependr-last-doc") ? "inline-block" : "none";
        $("generate-btn-text").textContent = "Dependr";
      }
    } else if (mode === "transformr") {
      populateTransformrModels();
      $("transformr-model-select").style.display = "inline-block";
      $("transformr-dtype-select").style.display = "inline-block";
      $("transformr-channel-select").style.display = "inline-block";
      $("transformr-ramp-select").style.display = "inline-block";
      $("transformr-gran-select").style.display = "inline-block";
      $("transformr-load-btn").style.display = "inline-block";
      $("model-select-btn").style.display = "none";
      $("api-settings-btn").style.display = "none";
      $("transformr-local-note").style.display = "inline-block";
      syncTransformrControls();
      if (transformrState.complete && transformrState.profile) {
        rebuildTransformrView();
      } else {
        $("doc-panels").style.display = "";
        renderTransformrInput();
        $("load-last-btn").style.display = localStorage.getItem("transformr-last-doc") ? "inline-block" : "none";
        $("generate-btn-text").textContent = "Transformr";
      }
    } else if (mode === "cleanr") {
      $("cleanr-effort-select").style.display = "inline-block";
      $("cleanr-effort-select").value = state.cleanrEffort;
      if (cleanrState.complete && cleanrState.doc) {
        rebuildCleanrView();
      } else {
        $("doc-panels").style.display = "";
        renderCleanrInput();
        $("load-last-btn").style.display = localStorage.getItem("cleanr-last-doc") ? "inline-block" : "none";
        $("cleanr-load-btn").style.display = "inline-block";
        $("generate-btn-text").textContent = "Cleanr";
      }
    } else if (mode === "treemappr") {
      $("treemappr-load-btn").style.display = "inline-block";
      if (treemapprState.source) {
        rebuildTreemapprView();
      } else {
        $("doc-panels").style.display = "none";
        const layout = $("vennr-layout");
        layout.style.display = "flex";
        layout.innerHTML =
          '<div class="treemappr-empty">Load a <code>.vennr</code>, <code>.contrastr</code>, ' +
          '<code>.questionr</code>, or <code>.treemappr</code> file to build a treemap.</div>';
        $("generate-btn-text").textContent = "Load source";
      }
    } else {
      $("doc-panels").style.display = "";
      restoreHilinkPanels();
      $("max-hilinks-group").style.display = "";
      $("lucky-btn").style.display = "inline-block";
      $("generate-btn-text").textContent = "Generate Hilinks";
    }

    $("clear-btn").style.display = "none";
    $("show-all-btn").style.display = "none";
    if (exampleDismissed.has(mode) && EXAMPLES[mode].empty()) offerExample(mode);

    // treemappr replaces the top controls-bar with a fixed footer so a single
    // treemap can fill the window. Toggle the two surfaces by mode.
    const controlsBar = document.querySelector(".controls-bar");
    const tmFooter = $("treemappr-footer");
    if (mode === "treemappr") {
      if (controlsBar) controlsBar.style.display = "none";
      if (tmFooter) tmFooter.style.display = "flex";
      document.body.classList.add("treemappr-active");
      const hasSrc = !!treemapprState.source;
      ["tm-overlap-btn", "tm-scope-btn", "tm-remainder-btn", "tm-ssi-btn", "tm-save-btn", "tm-reset-btn"].forEach((id) => {
        const b = $(id); if (b) b.style.display = hasSrc ? "" : "none";
      });
      updateTreemapprRemainderBtn();
      updateTreemapprScopeBtn();
      updateTreemapprSSIBtn();
    } else {
      if (controlsBar) controlsBar.style.display = "";
      if (tmFooter) tmFooter.style.display = "none";
      document.body.classList.remove("treemappr-active");
      const ssiPanel = $("treemappr-ssi-panel");
      if (ssiPanel) ssiPanel.style.display = "none";
      const ssiBtn = $("tm-ssi-btn"); if (ssiBtn) ssiBtn.classList.remove("active");
    }
  }

  function restoreHilinkPanels() {
    const container = $("doc-panels");
    container.style.gridTemplateColumns = "1fr 1fr";
    container.innerHTML = "";

    for (let i = 1; i <= 2; i++) {
      const panel = document.createElement("div");
      panel.className = "doc-panel";
      panel.id = `panel-${i}`;
      panel.innerHTML = `
        <div class="panel-header"><span class="panel-label" id="label-${i}">Document ${i}</span></div>
        <textarea id="doc${i}-input" class="doc-input" placeholder="Enter or paste markdown..." spellcheck="false"></textarea>
        <div id="doc${i}-rendered" class="doc-rendered" tabindex="0" role="region" aria-label="Text" style="display:none"></div>
      `;
      container.appendChild(panel);
    }
  }

  function renderVennrPanels(n) {
    vennrState.docCount = n;
    const container = $("doc-panels");
    const cols = n <= 5 ? `repeat(${n}, 1fr)` : `repeat(auto-fit, minmax(220px, 1fr))`;
    container.style.gridTemplateColumns = cols;
    container.innerHTML = "";

    for (let i = 0; i < n; i++) {
      const label = DOC_LABELS[i];
      const panel = document.createElement("div");
      panel.className = "doc-panel";
      panel.id = `vennr-panel-${i}`;
      panel.innerHTML = `
        <div class="panel-header"><span class="panel-label">Document ${label}</span></div>
        <textarea id="vennr-input-${i}" class="doc-input" placeholder="Enter or paste markdown..." spellcheck="false"></textarea>
        <div id="vennr-rendered-${i}" class="doc-rendered" tabindex="0" role="region" aria-label="Text" style="display:none"></div>
      `;
      container.appendChild(panel);
    }
  }

  // Resolve the vennr template for a given doc count: PAIR for exactly two
  // documents, MULTI for three or more, each overridable via API Settings.
  function vennrTemplateFor(n) {
    return n === 2
      ? (vennrState.promptTemplatePair || DEFAULT_VENNER_PROMPT_PAIR)
      : (vennrState.promptTemplateMulti || DEFAULT_VENNER_PROMPT_MULTI);
  }

  // Two-channel doc section: a fixed FULL-DOCUMENT context channel (original
  // text, or a seeded summary for long docs) + the clean REMAINING-TEXT ellipsis
  // surface the model actually selects from.
  function vennrDocSection(label, context, remaining, mode) {
    const header = mode === "summary" ? `Summary of document ${label}` : `Full document ${label}`;
    return `## Document ${label}\n\n` +
      `${header} (context only — do NOT quote from here):\n\`\`\`\n${context}\n\`\`\`\n\n` +
      `Remaining text in ${label} (select verbatim ONLY from here):\n\`\`\`\n${remaining}\n\`\`\``;
  }

  // Seed the fixed per-doc context channel before the loop: short docs use their
  // full original text; long docs are summarized once. Idempotent — skips docs
  // that already have a context (e.g. restored from a loaded .vennr).
  async function seedVennrContexts(ss, signal) {
    ss.contexts = ss.contexts || [];
    ss.contextModes = ss.contextModes || [];
    for (let i = 0; i < ss.docs.length; i++) {
      if (ss.contexts[i]) continue;
      const doc = ss.docs[i];
      if (doc.length <= VENNR_CONTEXT_CHAR_LIMIT) {
        ss.contexts[i] = doc;
        ss.contextModes[i] = "original";
      } else {
        updateStatus(`Summarizing Document ${DOC_LABELS[i]} for context…`, null, null);
        const prompt = DEFAULT_VENNER_SUMMARY_PROMPT.replace(/\{\{document\}\}/g, () => doc);
        const summary = (await callOpenRouter(prompt, signal, { json: false }) || "").trim();
        ss.contexts[i] = summary || doc; // fall back to original if summary failed
        ss.contextModes[i] = summary ? "summary" : "original";
      }
    }
  }

  function buildVennrPrompt(redactedDocs) {
    const n = redactedDocs.length;
    const docSections = redactedDocs.map((remaining, i) =>
      vennrDocSection(DOC_LABELS[i], (vennrState.contexts && vennrState.contexts[i]) || vennrState.docs[i], remaining, vennrState.contextModes && vennrState.contextModes[i])
    ).join("\n\n");

    const template = vennrTemplateFor(n);
    return template
      .replace(/\{\{docCount\}\}/g, String(n))
      .replace(/\{\{docSections\}\}/g, docSections);
  }

  const PP = (typeof PrepPending !== "undefined") ? PrepPending : null;

  // Build the pending-set inventory for a sparse-loop state (vennr/contrastr):
  // ordered segments per doc, all pending, and the rendered (un-redacted) view.
  function pendingInit(ss) {
    ss.inventories = (ss.docs || []).map((d) => PP.inventory(d));
    ss.pending = ss.inventories.map((inv) => PP.fullPending(inv));
    ss.redactedDocs = (ss.docs || []).map((d, i) => PP.render(d, ss.inventories[i], ss.pending[i], ss.renderOpts));
  }

  // Rebuild pending from docs + already-found results (idempotent) — for the
  // "Complete …" continue paths and for resuming a loaded file.
  function pendingReconstruct(ss) {
    pendingInit(ss);
    for (const r of (ss.results || [])) {
      const labels = r.documents || Object.keys(r.selections || {});
      for (const docLabel of labels) {
        const di = DOC_LABELS.indexOf(docLabel);
        if (di === -1 || !r.selections || !r.selections[docLabel]) continue;
        const segs = toArray(r.selections[docLabel]).filter((s) => !String(s).startsWith(NOT_DESCRIBED_PREFIX));
        if (segs.length) applyRedaction(di, segs, ss);
      }
    }
  }

  // Account for the model's selections by SET REMOVAL (the §3 law): locate the
  // verbatim quotes among the still-pending segments via the matcher and drop
  // them from the pending set, then re-render the redacted view. Returns the
  // array of newly-consumed segment ids ([] ⇒ the selection was already
  // accounted). Callers needing a count use `.length`.
  function applyRedaction(docIndex, segments, ss) {
    if (!ss) ss = activeSidebarState();
    if (!PP) return [];
    if (!ss.pending || !ss.inventories) pendingInit(ss);
    const inv = ss.inventories[docIndex], pend = ss.pending[docIndex];
    if (!inv || !pend) return [];
    const { consumed } = PP.consume(segments, inv, pend);
    ss.redactedDocs[docIndex] = PP.render(ss.docs[docIndex], inv, pend, ss.renderOpts);
    return consumed;
  }

  // Coalesced verbatim runs of the given (newly-consumed) segment ids, in
  // document order — the harness-true record of what a round actually accounted
  // for. Storing this (rather than the model's raw selection) guarantees no span
  // can appear in two items: the Venn-partition invariant, enforced by the
  // harness regardless of model compliance.
  function consumedRuns(docIndex, consumedIds, ss) {
    const inv = ss.inventories[docIndex], doc = ss.docs[docIndex];
    if (!inv || !doc) return [];
    const ids = new Set(consumedIds);
    const runs = [];
    let start = -1, end = -1;
    for (const seg of inv) {
      if (ids.has(seg.id)) {
        if (start === -1) start = seg.start;
        end = seg.end;
      } else if (start !== -1) {
        runs.push(doc.slice(start, end)); start = -1;
      }
    }
    if (start !== -1) runs.push(doc.slice(start, end));
    return runs;
  }

  // True while any document still has un-accounted segments.
  function pendingHasContent(ss) {
    return (ss.pending || []).some((p) => p && p.size > 0);
  }

  // Phased importance label: O1, O2… for overlapping (2+ doc) items, U1, U2…
  // for single-document items, assigned in emission order.
  function vennrAssignLabel(documents, ss) {
    const overlap = Array.isArray(documents) && documents.length >= 2;
    if (overlap) { ss.nextOId = (ss.nextOId || 0) + 1; return "O" + ss.nextOId; }
    ss.nextUId = (ss.nextUId || 0) + 1; return "U" + ss.nextUId;
  }

  // Short-doc threshold helpers. KEEP IN SYNC with vennr-engine.js.
  function medianOf(nums) {
    const a = (nums || []).filter((n) => Number.isFinite(n)).slice().sort((x, y) => x - y);
    if (!a.length) return 0;
    const m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }
  // A doc is "short" when ≤ the absolute trivial line OR < 10% of the median doc
  // length in the call (relative shortness). KEEP IN SYNC with vennr-engine.js.
  function shortDocFlags(lens) {
    const med = medianOf(lens);
    return lens.map((L) => L <= VENNR_TRIVIAL_CHARS || L < 0.10 * med);
  }

  // ── Signed-agreement helpers (vennr-owned; KEEP IN SYNC with vennr-engine.js) ──
  // Round a finite number to two decimals clamped to [-1, 1]; null otherwise.
  function clampScore(x) {
    const n = Number(x);
    if (!Number.isFinite(n)) return null;
    return Math.round(Math.max(-1, Math.min(1, n)) * 100) / 100;
  }
  // Normalize a model agreement object against participating docs (null if
  // single-doc/malformed). k==2 → {score}; k>=3 → {mostSimilar,leastSimilar}.
  function normalizeAgreement(obj, documents) {
    const ag = (obj && typeof obj === "object") ? (obj.agreement != null ? obj.agreement : obj) : null;
    const docs = Array.isArray(documents) ? documents : [];
    if (docs.length < 2 || !ag || typeof ag !== "object") return null;
    const validPair = (p) => Array.isArray(p) && p.length === 2 && p[0] !== p[1] && docs.includes(p[0]) && docs.includes(p[1]);
    if (docs.length === 2) {
      let s = clampScore(ag.score);
      if (s === null && ag.mostSimilar) s = clampScore(ag.mostSimilar.score);
      return s === null ? null : { score: s };
    }
    const ms = ag.mostSimilar, ls = ag.leastSimilar;
    if (ms && ls && validPair(ms.pair) && validPair(ls.pair)) {
      let mScore = clampScore(ms.score), lScore = clampScore(ls.score);
      if (mScore === null || lScore === null) return null;
      let mPair = [...ms.pair], lPair = [...ls.pair];
      if (mScore < lScore) { [mScore, lScore] = [lScore, mScore]; [mPair, lPair] = [lPair, mPair]; }
      return { mostSimilar: { pair: mPair, score: mScore }, leastSimilar: { pair: lPair, score: lScore } };
    }
    const s = clampScore(ag.score);
    return s === null ? null : { score: s };
  }

  // [min, max] agreement envelope for rendering; null if no usable score.
  function agreementEnvelope(agreement) {
    if (!agreement) return null;
    if (typeof agreement.score === "number") return { min: agreement.score, max: agreement.score };
    if (agreement.mostSimilar && agreement.leastSimilar) {
      return { min: agreement.leastSimilar.score, max: agreement.mostSimilar.score };
    }
    return null;
  }

  const agFmt = (x) => (x >= 0 ? "+" : "") + Number(x).toFixed(2);

  // One-line plain-English gloss of a signed agreement score.
  function agreementGloss(s) {
    if (s >= 1) return "identical position";
    if (s > 0) return s >= 0.5 ? "substantial agreement" : "partial agreement";
    if (s === 0) return "same matter, neither agrees nor disagrees";
    if (s > -1) return s <= -0.5 ? "substantial disagreement" : "partial disagreement";
    return "polar-opposite positions";
  }

  // For 3+ doc items: "closest A–B (+0.80) · farthest A–C (−0.20)" or "".
  function agreementPairLine(agreement) {
    if (!agreement || !agreement.mostSimilar || !agreement.leastSimilar) return "";
    const ms = agreement.mostSimilar, ls = agreement.leastSimilar;
    return `closest ${ms.pair.join("–")} (${agFmt(ms.score)}) · farthest ${ls.pair.join("–")} (${agFmt(ls.score)})`;
  }

  // Sidebar badge for an agreement score/envelope: { text, cls, title } or null.
  function agreementBadge(agreement) {
    const env = agreementEnvelope(agreement);
    if (!env) return null;
    const single = env.min === env.max;
    const text = single ? agFmt(env.min) : `${agFmt(env.min)}…${agFmt(env.max)}`;
    // Color by sign: wholly-agree (green), wholly-disagree (red), spanning (amber).
    let cls = "agree-mixed";
    if (env.max < 0) cls = "agree-neg";
    else if (env.min > 0) cls = "agree-pos";
    else if (env.min === 0 && env.max === 0) cls = "agree-zero";
    const title = single
      ? `Agreement ${agFmt(env.min)} — ${agreementGloss(env.min)} (click for the model's reasoning)`
      : `Agreement ${agFmt(env.min)}…${agFmt(env.max)} (least…most similar; click for reasoning)`;
    return { text, cls, title };
  }

  // Total verbatim chars of an item across its participating documents.
  function vennrItemMass(result) {
    let m = 0;
    const sel = result.selections || {};
    for (const k of Object.keys(sel)) for (const s of toArray(sel[k] || [])) m += String(s).length;
    return m;
  }

  // Vennr Semantic Similarity Index — ONE construct for any document count:
  // the text-weighted signed mean of per-matter agreement, with unique matter
  // counting as neutral (0). Each matter's agreement aᵢ is the midpoint of its
  // least→most-similar envelope (exact for 2-doc matters). Deterministic; no
  // model calls. vennr-owned. KEEP IN SYNC with vennrSSI in vennr-engine.js.
  function vennrSSI(results) {
    let num = 0, totalMass = 0, overlapMass = 0, spreadNum = 0, posMass = 0, negMass = 0;
    const docTotal = {}, docOverlap = {};
    for (const r of (results || [])) {
      const sel = r.selections || {};
      const labelChars = {};
      let mass = 0;
      for (const label of Object.keys(sel)) {
        let c = 0; for (const s of toArray(sel[label])) c += String(s).length;
        labelChars[label] = c; mass += c;
        docTotal[label] = (docTotal[label] || 0) + c;
      }
      if (mass <= 0) continue;
      totalMass += mass;
      const ag = r.agreement;
      let env = null;
      if (ag) {
        if (typeof ag.score === "number") env = { min: ag.score, max: ag.score };
        else if (ag.mostSimilar && ag.leastSimilar) env = { min: ag.leastSimilar.score, max: ag.mostSimilar.score };
      }
      const isOverlap = env != null || (r.documents && r.documents.length >= 2);
      const a = env ? (env.min + env.max) / 2 : 0;
      num += mass * a;
      if (isOverlap) {
        overlapMass += mass;
        if (env) spreadNum += mass * (env.max - env.min);
        if (a > 0) posMass += mass * a; else if (a < 0) negMass += mass * (-a);
        for (const label of Object.keys(labelChars)) docOverlap[label] = (docOverlap[label] || 0) + labelChars[label];
      }
    }
    if (totalMass <= 0) return null;
    // Per-document directional coverage: fraction of each doc's own text that is
    // shared (vs unique). perDoc[X].coverage = "how much of X is in the other doc."
    const perDoc = {};
    for (const label of Object.keys(docTotal)) {
      const t = docTotal[label];
      perDoc[label] = { chars: t, coverage: t > 0 ? (docOverlap[label] || 0) / t : 0 };
    }
    return {
      value: num / totalMass,
      method: "signed_overlap_midpoint",
      coverage: overlapMass / totalMass,
      perDoc,
      dispersion: overlapMass > 0 ? spreadNum / overlapMass : 0,
      agreementMass: posMass / totalMass,
      disagreementMass: negMass / totalMass,
      totalChars: totalMass,
    };
  }

  // Read-only compliance pass: which selection spans re-quote already-accounted
  // text (a span that hits redacted text with no remaining pending occurrence —
  // legitimate repeats are excluded). Returns [{ doc, quote }] across all items.
  function collectVennrViolations(items, ss) {
    const out = [];
    if (!PP || !PP.classify || !ss.inventories || !ss.pending) return out;
    for (const item of (items || [])) {
      if (!item || item.exhausted || !item.documents || !item.selections) continue;
      const docs = Array.isArray(item.documents) ? item.documents : [item.documents].flat().filter(Boolean);
      for (const docLabel of docs) {
        const di = DOC_LABELS.indexOf(docLabel);
        if (di === -1 || !ss.inventories[di] || !item.selections[docLabel]) continue;
        for (const r of PP.classify(toArray(item.selections[docLabel]), ss.inventories[di], ss.pending[di])) {
          if (r.violation) out.push({ doc: docLabel, quote: r.quote });
        }
      }
    }
    return out;
  }

  // Human-readable per-run compliance summary (empty when nothing re-quoted).
  function vennrComplianceNote(ss) {
    const c = ss.compliance || {};
    if (!c.detected) return "";
    const parts = [`${c.detected} re-quote${c.detected !== 1 ? "s" : ""} detected`];
    if (c.reprompts) parts.push(`${c.reprompts} re-prompt${c.reprompts !== 1 ? "s" : ""}`);
    parts.push(`${c.enforced || 0} enforced by harness`);
    return ` (${parts.join(", ")})`;
  }

  // Corrective follow-up message naming the offending re-quotes (Phase 2).
  function vennrCorrectivePrompt(violations) {
    const list = violations.slice(0, 12).map((v) => {
      const q = String(v.quote).replace(/\s+/g, " ").trim();
      return `- Document ${v.doc}: "${q.length > 120 ? q.slice(0, 120) + "…" : q}"`;
    }).join("\n");
    return `Your previous response selected text that was already accounted for in an earlier round (it is shown as redacted and has no remaining unaccounted occurrence):\n${list}\n\nThat text belongs to exactly one subject matter item and is already taken. Re-emit exactly ONE JSON object for the most important REMAINING item, selecting only verbatim text that is NOT already accounted for. If no unaccounted item remains, respond {"exhausted":true,"reason":"..."}.`;
  }

  // Normalize a parsed model response into a flat list of item objects. Models
  // are told to emit exactly ONE bare object per round, but some (e.g.
  // gemini-3.1-flash-lite) wrap results in an envelope like
  // {"overlapping_items":[…], "single_document_items":[…]}. Accept that shape —
  // and a top-level array, a single object, or a single nested object — so a
  // well-formed answer in the "wrong" container isn't silently dropped (which
  // read as a total whiff → no-results). KEEP IN SYNC with vennr-engine.js.
  function vennrItemsFromResponse(obj) {
    if (Array.isArray(obj)) return obj;
    if (!obj || typeof obj !== "object") return [];
    if (obj.documents || obj.selections) return [obj];   // a bare item object
    const out = [];
    for (const v of Object.values(obj)) {
      if (Array.isArray(v)) {
        for (const el of v) if (el && typeof el === "object") out.push(el);
      } else if (v && typeof v === "object" && (v.documents || v.selections || v.exhausted)) {
        out.push(v);
      }
    }
    // Some models emit a top-level `exhausted` flag ALONGSIDE the items in the
    // same envelope (e.g. {"overlapping_items":[…], "exhausted":true} — a one-shot
    // dump that also declares itself done). Honor it, but AFTER the items so the
    // round ingests them and then terminates — short-circuiting on it first drops
    // every item as a bare "exhausted" round (→ false no-results/whiff).
    if (obj.exhausted && !out.some((it) => it && it.exhausted)) {
      out.push({ exhausted: true, reason: obj.reason || "" });
    }
    return out.length ? out : [obj];
  }

  // Ingest a vennr round's items: account for each via set-removal and record
  // only those that consume new text (set-removal replaces the old surface-key
  // dedup). Returns { exhausted, reason, consumed } — `consumed` drives
  // termination by consumption.
  function vennrIngestItems(items, ss) {
    let exhausted = false, reason = "", consumed = 0;
    for (const item of items) {
      if (item.exhausted) { exhausted = true; reason = item.reason || reason; continue; }
      if (!item.documents && !item.selections) {
        const nested = Object.values(item).find((v) => v && typeof v === "object" && (v.documents || v.selections));
        if (nested) Object.assign(item, nested);
      }
      if (!item.documents || !item.selections) continue;
      if (!Array.isArray(item.documents)) item.documents = [item.documents].flat().filter(Boolean);

      // Account per doc; record only the text this round NEWLY consumed (the
      // harness floor — strips any redacted re-quote the model slipped in).
      const consumedByDoc = {};
      let itemConsumed = 0;
      for (const docLabel of item.documents) {
        const di = DOC_LABELS.indexOf(docLabel);
        if (di === -1 || !item.selections[docLabel]) continue;
        const ids = applyRedaction(di, toArray(item.selections[docLabel]), ss);
        if (ids.length) { consumedByDoc[docLabel] = consumedRuns(di, ids, ss); itemConsumed += ids.length; }
      }
      if (itemConsumed === 0) continue;   // entirely already-accounted
      consumed += itemConsumed;

      // Membership = docs that actually contributed new text. If a claimed
      // overlap doc was entirely a re-quote, it drops out (A∩B can become B-only).
      const docs = item.documents.filter((d) => consumedByDoc[d]);
      const selections = {};
      for (const d of docs) selections[d] = consumedByDoc[d];

      const result = {
        id: ss.nextId++,
        label: vennrAssignLabel(docs, ss),
        groupKey: [...docs].sort().join(","),
        documents: docs,
        title: typeof item.title === "string" && item.title.trim() ? item.title.trim() : "",
        selections,
        description: item.description || "(no description)",
        agreement: normalizeAgreement(item.agreement, docs),
        rationale: typeof item.rationale === "string" ? item.rationale : "",
      };
      ss.results.push(result);
      addVennrResult(result);
      selectOnlySidebarItem(result.id);
    }
    return { exhausted, reason, consumed };
  }

  // Deterministic completion. When the loop converges (a round accounts for no
  // new text, or the model declares itself exhausted) while un-accounted text
  // still remains, sweep each document's leftover segments into a per-document
  // "remainder" item. This preserves the Venn-partition invariant (every char
  // lands in exactly one item) and guarantees no input text is left
  // un-highlighted, so a converged-but-incomplete run can't silently drop the
  // tail. Returns the number of remainder items created. KEEP IN SYNC with
  // sweepRemainder in functions/vennr-engine.js.
  function vennrSweepRemainder(ss) {
    if (!PP || !ss.pending || !ss.inventories) return 0;
    let created = 0;
    for (let di = 0; di < ss.inventories.length; di++) {
      const inv = ss.inventories[di], pend = ss.pending[di];
      if (!inv || !pend || pend.size === 0) continue;
      const ids = [...pend];
      const runs = consumedRuns(di, ids, ss);
      for (const id of ids) pend.delete(id);              // account for all leftover
      ss.redactedDocs[di] = PP.render(ss.docs[di], inv, pend, ss.renderOpts);
      if (!runs.length) continue;
      const docs = [DOC_LABELS[di]];
      const result = {
        id: ss.nextId++,
        label: vennrAssignLabel(docs, ss),
        groupKey: docs[0],
        documents: docs,
        title: "Unaccounted remainder",
        selections: { [docs[0]]: runs },
        description: "Text the model left unassigned; swept in to complete the partition so all document text is accounted for.",
        agreement: normalizeAgreement(null, docs),
        rationale: "",
        swept: true,
      };
      ss.results.push(result);
      addVennrResult(result);
      created++;
    }
    return created;
  }

  // Ingest one contrastr response: account via set-removal; record only if it
  // consumes new text. Returns { consumed, result } (result null ⇒ no progress).
  function contrastrIngest(obj, ss) {
    const result = {
      id: ss.nextId,
      direction: obj.direction,
      groupKey: obj.direction,
      selections: obj.selections,
      contrast: obj.contrast || obj.upread || "(no description)",
      significance: obj.significance || obj.clinicalSignificance || "",
    };
    synthesizeNotDescribed(result);
    let consumed = 0;
    for (const docLabel of ["A", "B"]) {
      const di = DOC_LABELS.indexOf(docLabel);
      const segs = toArray(result.selections[docLabel] || []).filter((s) => !s.startsWith(NOT_DESCRIBED_PREFIX));
      if (segs.length && di !== -1) consumed += applyRedaction(di, segs, ss).length;
    }
    if (consumed === 0) return { consumed: 0, result: null };
    ss.nextId++;
    ss.results.push(result);
    return { consumed, result };
  }

  // ── Vennr Layout Builder ──────────────────────────────────────────

  function activeSidebarState() {
    if (state.mode === "contrastr") return contrastrState;
    if (state.mode === "atomizr") return atomizrState;
    if (state.mode === "questionr") return questionrState;
    if (state.mode === "treemappr") return treemapprState;
    if (state.mode === "dependr") return dependrState;
    return vennrState;
  }

  // A phone has no room beside the text for an open side list: there it starts folded, opens over the text,
  // and the documents stand one below the other (styles.css, "Phones").
  const PHONE = window.matchMedia("(max-width: 768px)");

  function foldSidebarOnPhone() {
    if (PHONE.matches) document.querySelector("#vennr-sidebar:not(.collapsed) .vennr-sidebar-toggle")?.click();
  }

  function setSidebarMargin(width) {
    if (PHONE.matches) width = 36;
    const main = document.querySelector(".main-content");
    if (main) main.style.marginLeft = width + "px";
  }

  function cleanupVennrSidebar() {
    const old = document.getElementById("vennr-sidebar");
    if (old) old.remove();
    document.body.classList.remove("vennr-active");
    const main = document.querySelector(".main-content");
    if (main) main.style.marginLeft = "";
  }

  function buildVennrLayout() {
    $("doc-panels").style.display = "none";
    const layout = $("vennr-layout");
    layout.style.display = "flex";
    layout.innerHTML = "";

    cleanupVennrSidebar();
    document.body.classList.add("vennr-active");

    const sidebar = document.createElement("div");
    sidebar.id = "vennr-sidebar";
    sidebar.className = "vennr-sidebar";

    const sidebarHeader = document.createElement("div");
    sidebarHeader.className = "vennr-sidebar-header";
    const sidebarTitle = document.createElement("span");
    sidebarTitle.className = "vennr-sidebar-title";
    sidebarTitle.textContent = "Selections";
    const sidebarToggle = document.createElement("button");
    sidebarToggle.className = "vennr-sidebar-toggle";
    sidebarToggle.title = "Toggle sidebar";
    sidebarToggle.textContent = "◀";
    let _sidebarExpandedWidth = 280;
    sidebarToggle.addEventListener("click", () => {
      const collapsed = sidebar.classList.toggle("collapsed");
      sidebarToggle.textContent = collapsed ? "▶" : "◀";
      if (collapsed) {
        _sidebarExpandedWidth = parseInt(sidebar.style.width) || 280;
      }
      const w = collapsed ? 36 : _sidebarExpandedWidth;
      sidebar.style.width = w + "px";
      setSidebarMargin(w);
    });
    sidebarHeader.appendChild(sidebarTitle);
    sidebarHeader.appendChild(sidebarToggle);
    sidebar.appendChild(sidebarHeader);

    const sidebarContent = document.createElement("div");
    sidebarContent.className = "vennr-sidebar-content";
    sidebarContent.id = "vennr-sidebar-content";
    sidebar.appendChild(sidebarContent);

    const resizeHandle = document.createElement("div");
    resizeHandle.className = "vennr-sidebar-resize";
    sidebar.appendChild(resizeHandle);

    resizeHandle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      resizeHandle.classList.add("dragging");
      sidebar.style.transition = "none";
      const onMove = (ev) => {
        const w = Math.max(36, Math.min(ev.clientX, window.innerWidth * 0.5));
        sidebar.style.width = w + "px";
        setSidebarMargin(w);
        if (sidebar.classList.contains("collapsed") && w > 80) {
          sidebar.classList.remove("collapsed");
          sidebarToggle.textContent = "◀";
        }
      };
      const onUp = () => {
        resizeHandle.classList.remove("dragging");
        sidebar.style.transition = "";
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });

    document.body.appendChild(sidebar);
    setSidebarMargin(280);
    foldSidebarOnPhone();

    const panelsContainer = document.createElement("div");
    panelsContainer.id = "vennr-doc-panels";
    panelsContainer.className = "vennr-doc-panels";

    for (let i = 0; i < vennrState.docCount; i++) {
      const label = DOC_LABELS[i];
      const panel = document.createElement("div");
      panel.className = "vennr-doc-panel";
      panel.innerHTML = `
        <div class="panel-header"><span class="panel-label">Document ${label}</span>${panelCopyBtnHTML()}</div>
        <div class="doc-rendered" tabindex="0" role="region" aria-label="Text" id="vennr-doc-${i}" style="display:block">${renderMarkdown(displayDoc(vennrState, i))}</div>
      `;
      wirePanelCopy(panel, vennrState.docs[i]);
      panelsContainer.appendChild(panel);
    }
    appendPrepStack(vennrState, panelsContainer);
    layout.appendChild(panelsContainer);

    // Agreement filter bar, between the header and the items list.
    sidebar.insertBefore(buildVennrFilterBar(), sidebarContent);
  }

  // ── Sidebar ──────────────────────────────────────────────────────

  function folderSortKey(groupKey) {
    const size = groupKey.split(",").length;
    return String(99 - size).padStart(2, "0") + ":" + groupKey;
  }

  // Sidebar agreement filter: sign (both / + / −, each inclusive of 0) + minimum
  // strength + a unique-items toggle. Pure client-side; drives both visibility
  // and highlight selection.
  function buildVennrFilterBar() {
    const f = vennrState.filter;
    const bar = document.createElement("div");
    bar.className = "vennr-filter-bar";

    const ssi = document.createElement("div");
    ssi.className = "vennr-ssi-readout";
    ssi.id = "vennr-ssi-readout";
    bar.appendChild(ssi);

    const seg = document.createElement("div");
    seg.className = "vennr-filter-sign";
    for (const [val, lbl] of [["both", "∪ both"], ["pos", "+ agree"], ["neg", "− disagree"]]) {
      const b = document.createElement("button");
      b.className = "vennr-sign-btn" + (f.sign === val ? " active" : "");
      b.dataset.sign = val;
      b.textContent = lbl;
      b.addEventListener("click", () => {
        f.sign = val;
        seg.querySelectorAll(".vennr-sign-btn").forEach((x) => x.classList.toggle("active", x.dataset.sign === val));
        applyVennrFilter();
      });
      seg.appendChild(b);
    }
    bar.appendChild(seg);

    const strRow = document.createElement("label");
    strRow.className = "vennr-filter-strength";
    const fmtStr = (v) => `min |score| ${Number(v).toFixed(2)}`;
    const strLabel = document.createElement("span");
    strLabel.textContent = fmtStr(f.strength);
    const slider = document.createElement("input");
    slider.type = "range"; slider.min = "0"; slider.max = "1"; slider.step = "0.05";
    slider.value = String(f.strength);
    slider.addEventListener("input", () => {
      f.strength = parseFloat(slider.value);
      strLabel.textContent = fmtStr(f.strength);
      applyVennrFilter();
    });
    strRow.appendChild(strLabel);
    strRow.appendChild(slider);
    bar.appendChild(strRow);

    const footer = document.createElement("div");
    footer.className = "vennr-filter-footer";
    const uniq = document.createElement("label");
    uniq.className = "vennr-filter-uniq";
    const uniqCb = document.createElement("input");
    uniqCb.type = "checkbox"; uniqCb.checked = f.unique;
    uniqCb.addEventListener("change", () => { f.unique = uniqCb.checked; applyVennrFilter(); });
    const uniqTxt = document.createElement("span"); uniqTxt.textContent = "unique (U)";
    uniq.appendChild(uniqCb); uniq.appendChild(uniqTxt);
    const count = document.createElement("span");
    count.className = "vennr-filter-count";
    count.id = "vennr-filter-count";
    footer.appendChild(uniq);
    footer.appendChild(count);
    bar.appendChild(footer);

    return bar;
  }

  // Does a result pass the current filter? Overlap items by sign+strength
  // (inclusive for envelopes); unique items by the unique toggle. Zero is
  // included in both + and − (≥ +t / ≤ −t, with t=0 admitting 0.00).
  function vennrItemVisible(result, f) {
    const env = agreementEnvelope(result.agreement);
    if (!env) {
      const isUnique = !result.documents || result.documents.length < 2;
      return isUnique ? f.unique : true; // unscored overlap always shown
    }
    const t = f.strength;
    if (f.sign === "pos") return env.max >= t;
    if (f.sign === "neg") return env.min <= -t;
    return env.max >= t || env.min <= -t; // both
  }

  // Apply the filter: hide non-matching items + emptied folders, drive the
  // highlight selection to the visible set, and update the count.
  function applyVennrFilter() {
    const sidebar = $("vennr-sidebar-content");
    if (!sidebar) return;
    const f = vennrState.filter;
    const byId = new Map(vennrState.results.map((r) => [r.id, r]));
    let shown = 0, total = 0;
    for (const el of sidebar.querySelectorAll(".vennr-item")) {
      const id = parseInt(el.dataset.resultId);
      const r = byId.get(id);
      if (!r) continue;
      total++;
      const vis = vennrItemVisible(r, f);
      el.style.display = vis ? "" : "none";
      const cb = el.querySelector(".vennr-item-checkbox");
      if (cb) cb.checked = vis;
      if (vis) { vennrState.sidebarChecked.add(id); shown++; }
      else vennrState.sidebarChecked.delete(id);
    }
    for (const folder of sidebar.querySelectorAll(".vennr-folder")) {
      const anyVisible = [...folder.querySelectorAll(".vennr-item")].some((el) => el.style.display !== "none");
      folder.style.display = anyVisible ? "" : "none";
      updateFolderCheckboxState(folder);
    }
    const countEl = $("vennr-filter-count");
    if (countEl) countEl.textContent = `${shown} of ${total} shown`;
    updateVennrSSIReadout();
    updateHighlightVisibility();
  }

  // Render the headline SSI + coverage in the sidebar (companions in tooltip).
  function updateVennrSSIReadout() {
    const el = $("vennr-ssi-readout");
    if (!el) return;
    const s = vennrSSI(vennrState.results);
    if (!s) { el.textContent = ""; el.title = ""; el.classList.remove("vennr-ssi-partial"); return; }
    const fmt = (x) => (x >= 0 ? "+" : "") + Number(x).toFixed(2);
    const pct = (x) => Math.round(x * 100) + "%";
    // An incomplete run's SSI is computed over accounted text only, so it
    // overstates completeness — dim it and warn so a partial score isn't read
    // as final. (With the no-progress sweep this is now rare: mainly a run the
    // user stopped, a parse/error stop, or a partial .vennr loaded from the API.)
    const partial = vennrState.results.length > 0 && !vennrState.complete;
    el.classList.toggle("vennr-ssi-partial", partial);
    el.innerHTML = `<span class="vennr-ssi-label">SSI</span> <span class="vennr-ssi-value">${fmt(s.value)}</span>` +
      `<span class="vennr-ssi-cov">· ${pct(s.coverage)} shared</span>` +
      (partial ? `<span class="vennr-ssi-warn">⚠ partial</span>` : "");
    const perDocLine = Object.keys(s.perDoc || {})
      .map((d) => `${d} ${pct(s.perDoc[d].coverage)}`).join(" · ");
    el.title =
      (partial ? "⚠ PARTIAL RUN — not all document text is accounted for; this SSI is computed over the accounted text only and may not be final. Use “Complete Vennration” to finish.\n\n" : "") +
      `Semantic Similarity Index ${fmt(s.value)} (−1 opposed … 0 unrelated/neutral … +1 same)\n` +
      `Overlap coverage: ${pct(s.coverage)} of document text is shared subject matter\n` +
      (perDocLine ? `Per-document shared fraction: ${perDocLine}\n` : "") +
      `Pulling agreement: ${pct(s.agreementMass)} · pulling disagreement: ${pct(s.disagreementMass)}\n` +
      `Mean within-matter spread: ${s.dispersion.toFixed(2)} (how divided participants are per shared matter)`;
  }

  function addSidebarFolder(groupKey) {
    const sidebar = $("vennr-sidebar-content") || $("vennr-sidebar");
    const folder = document.createElement("div");
    folder.className = "vennr-folder";
    folder.dataset.groupKey = groupKey;

    const docs = groupKey.split(",");
    const label = docs.length > 1 ? docs.join(" ∩ ") : docs[0];

    const header = document.createElement("div");
    header.className = "vennr-folder-header";

    const caret = document.createElement("span");
    caret.className = "vennr-folder-caret expanded";
    caret.textContent = "▶";
    pressable(caret, `Items of: ${label}`, true);

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = true;
    checkbox.className = "vennr-folder-checkbox";
    checkbox.setAttribute("aria-label", `Show all of: ${label}`);

    const labelSpan = document.createElement("span");
    labelSpan.className = "vennr-folder-label";
    labelSpan.textContent = label;

    header.appendChild(caret);
    header.appendChild(checkbox);
    header.appendChild(labelSpan);

    const items = document.createElement("div");
    items.className = "vennr-folder-items";

    folder.appendChild(header);
    folder.appendChild(items);

    activeSidebarState().sidebarExpanded.add(groupKey);

    const newKey = folderSortKey(groupKey);
    const existing = sidebar.querySelectorAll(".vennr-folder");
    let inserted = false;
    for (const f of existing) {
      if (folderSortKey(f.dataset.groupKey) > newKey) {
        sidebar.insertBefore(folder, f);
        inserted = true;
        break;
      }
    }
    if (!inserted) sidebar.appendChild(folder);

    caret.addEventListener("click", (e) => {
      e.stopPropagation();
      const expanded = caret.classList.toggle("expanded");
      caret.setAttribute("aria-expanded", expanded);
      items.style.display = expanded ? "" : "none";
      const ss = activeSidebarState();
      if (expanded) ss.sidebarExpanded.add(groupKey);
      else ss.sidebarExpanded.delete(groupKey);
    });

    labelSpan.addEventListener("click", (e) => {
      e.stopPropagation();
      caret.click();
    });

    checkbox.addEventListener("change", () => {
      const itemCheckboxes = items.querySelectorAll(".vennr-item-checkbox");
      const ss = activeSidebarState();
      for (const cb of itemCheckboxes) {
        cb.checked = checkbox.checked;
        const id = parseInt(cb.dataset.resultId);
        if (checkbox.checked) ss.sidebarChecked.add(id);
        else ss.sidebarChecked.delete(id);
      }
      updateHighlightVisibility();
    });

    return folder;
  }

  /** Makes a part that only reacted to a mouse a button for keys, screen readers and AI agents too. */
  function pressable(el, name, expanded) {
    el.setAttribute("role", "button");
    el.tabIndex = 0;
    el.setAttribute("aria-label", name);
    el.setAttribute("aria-expanded", expanded);
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); el.click(); } });
  }

  function addSidebarItem(result) {
    const sidebar = $("vennr-sidebar-content") || $("vennr-sidebar");
    let folder = sidebar.querySelector(`.vennr-folder[data-group-key="${result.groupKey}"]`);
    if (!folder) folder = addSidebarFolder(result.groupKey);
    const items = folder.querySelector(".vennr-folder-items");

    const item = document.createElement("div");
    item.className = "vennr-item";
    item.dataset.resultId = result.id;

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = true;
    checkbox.className = "vennr-item-checkbox";
    checkbox.dataset.resultId = result.id;

    const swatch = document.createElement("span");
    swatch.className = "vennr-item-swatch";
    swatch.style.backgroundColor = colorForHilink(result.id);

    const labelWrap = document.createElement("span");
    labelWrap.className = "vennr-item-label";

    const labelText = document.createElement("span");
    labelText.className = "vennr-item-title";
    const tag = result.label || `#${result.id + 1}`;
    const heading = result.title || result.description;
    labelText.textContent = `${tag} — ${heading}`;
    checkbox.setAttribute("aria-label", `Show ${tag}: ${heading}`);
    labelText.title = result.title ? `${result.title}\n${result.description}` : result.description;
    labelWrap.appendChild(labelText);

    // Expandable agreement reasoning: the model's per-item rationale, plus the
    // closest/farthest pair line for 3+ doc items. Shown on click only.
    const pairLine = agreementPairLine(result.agreement);
    const detailText = [pairLine, (result.rationale || "").trim()].filter(Boolean).join("\n");

    const badge = agreementBadge(result.agreement);
    let detail = null, expandBtn = null;
    if (badge) {
      const ag = document.createElement("span");
      ag.className = `vennr-item-agreement ${badge.cls}`;
      ag.textContent = badge.text;
      ag.title = badge.title;
      if (detailText) ag.style.cursor = "pointer";
      labelWrap.appendChild(ag);
      if (detailText) {
        expandBtn = ag; // clicking the score reveals the reasoning
      }
    }

    if (result.significance) {
      const sig = document.createElement("span");
      sig.className = "vennr-item-significance";
      sig.textContent = result.significance;
      sig.title = result.significance;
      labelWrap.appendChild(sig);
    }

    item.appendChild(checkbox);
    item.appendChild(swatch);
    item.appendChild(labelWrap);

    if (detailText) {
      detail = document.createElement("div");
      detail.className = "vennr-item-detail";
      detail.style.display = "none";
      if (pairLine) {
        const pl = document.createElement("div");
        pl.className = "vennr-item-pairline";
        pl.textContent = pairLine;
        detail.appendChild(pl);
      }
      if (result.rationale) {
        const rat = document.createElement("div");
        rat.className = "vennr-item-rationale";
        rat.textContent = result.rationale;
        detail.appendChild(rat);
      }
      item.appendChild(detail);
    }

    items.appendChild(item);

    activeSidebarState().sidebarChecked.add(result.id);

    const toggleDetail = (e) => {
      e.stopPropagation();
      if (!detail) return;
      const open = detail.style.display === "none";
      detail.style.display = open ? "" : "none";
      item.classList.toggle("expanded", open);
      expandBtn.setAttribute("aria-expanded", open);
    };
    if (expandBtn) { pressable(expandBtn, `Agreement ${expandBtn.textContent}: why`, false); expandBtn.addEventListener("click", toggleDetail); }

    checkbox.addEventListener("change", () => {
      const ss = activeSidebarState();
      if (checkbox.checked) ss.sidebarChecked.add(result.id);
      else ss.sidebarChecked.delete(result.id);
      updateFolderCheckboxState(folder);
      updateHighlightVisibility();
    });

    item.addEventListener("click", (e) => {
      if (e.target === checkbox || (detail && detail.contains(e.target))) return;
      checkbox.checked = !checkbox.checked;
      checkbox.dispatchEvent(new Event("change"));
    });
  }

  function updateFolderCheckboxState(folder) {
    const checkboxes = folder.querySelectorAll(".vennr-item-checkbox");
    const folderCb = folder.querySelector(".vennr-folder-checkbox");
    const total = checkboxes.length;
    const checked = [...checkboxes].filter(cb => cb.checked).length;
    folderCb.checked = checked === total;
    folderCb.indeterminate = checked > 0 && checked < total;
  }

  /**
   * During generation, select only the given result id — uncheck everything
   * else in the sidebar so only the latest round's highlights are visible.
   */
  function selectOnlySidebarItem(resultId) {
    const ss = activeSidebarState();
    ss.sidebarChecked.clear();
    ss.sidebarChecked.add(resultId);
    const sidebar = $("vennr-sidebar-content") || $("vennr-sidebar");
    if (sidebar) {
      for (const cb of sidebar.querySelectorAll(".vennr-item-checkbox")) {
        cb.checked = parseInt(cb.dataset.resultId) === resultId;
      }
      for (const folder of sidebar.querySelectorAll(".vennr-folder")) {
        updateFolderCheckboxState(folder);
      }
    }
    updateHighlightVisibility();
  }

  // ── Incremental Result Addition ──────────────────────────────────

  function addVennrResult(result) {
    const color = colorForHilink(result.id);
    for (const docLabel of result.documents) {
      const docIndex = DOC_LABELS.indexOf(docLabel);
      const el = document.getElementById(`vennr-doc-${docIndex}`);
      if (!el || !result.selections[docLabel]) continue;
      const segments = prepSegs(vennrState, docIndex, toArray(result.selections[docLabel]));
      for (const seg of segments) {
        const ranges = findTextRanges(el, seg);
        if (ranges.length === 0) {
          console.warn(`Highlight miss: doc ${docLabel}, id ${result.id}, query: "${seg.slice(0, 80)}..."`);
        }
        for (const range of ranges) {
          wrapRangeSegmented(range, result.id, color);
        }
      }
      applyStackHighlightsFor(vennrState, docIndex, toArray(result.selections[docLabel]), result.id, color);
    }
    addSidebarItem(result);
    updateHighlightVisibility();
  }

  // ── Highlight Visibility ─────────────────────────────────────────

  let _smartScrollTimer = null;
  let _parallaxCleanup = null;

  function updateHighlightVisibility() {
    const ss = activeSidebarState();
    const marks = document.querySelectorAll("#vennr-doc-panels mark.hilink-mark");
    for (const mark of marks) {
      const id = parseInt(mark.dataset.hilinkId);
      if (ss.sidebarChecked.has(id)) {
        mark.style.backgroundColor = colorForHilink(id);
      } else {
        mark.style.backgroundColor = "transparent";
      }
    }
    if (_smartScrollTimer) clearTimeout(_smartScrollTimer);
    _smartScrollTimer = setTimeout(() => {
      requestAnimationFrame(setupParallax);
    }, 150);
  }

  /**
   * Parallax highlight alignment.
   *
   * The panel with the tallest visible-highlight span is the "anchor" and
   * scrolls normally.  Every other panel's .doc-rendered gets a dynamic
   * translateY so that:
   *   • when the anchor's highlight TOP is at the viewport center,
   *     the other panel's highlight TOP is aligned with it;
   *   • when the anchor's highlight BOTTOM is at the viewport center,
   *     the other panel's highlight BOTTOM is aligned;
   *   • everywhere in-between the offset is linearly interpolated.
   *
   * The effect: shorter highlight regions "stick" alongside the tallest
   * one as the user scrolls through the document.
   */
  function setupParallax() {
    // Tear down previous listener
    if (_parallaxCleanup) { _parallaxCleanup(); _parallaxCleanup = null; }

    const container = document.getElementById("vennr-doc-panels");
    if (!container) return;
    const panels = [...container.querySelectorAll(".vennr-doc-panel")];
    if (panels.length === 0) return;

    // Reset: clear transforms on panels themselves + container padding
    for (const p of panels) {
      p.style.transform = "";
      p.style.willChange = "";
    }
    container.style.paddingBottom = "";

    if (state.generating) return;

    // Anchor = tallest panel (by element height)
    let anchorIdx = -1, anchorPanelH = -1;
    for (let i = 0; i < panels.length; i++) {
      const h = panels[i].offsetHeight;
      if (h > anchorPanelH) {
        anchorPanelH = h;
        anchorIdx = i;
      }
    }
    if (anchorIdx === -1) return;

    // Precompute per-panel offset endpoints:
    //   atTop = 0  →  panel tops aligned (natural position)
    //   atBottom = height difference  →  panel bottoms aligned
    const stacked = PHONE.matches;   // one below the other: nothing to align, but still go to the highlight
    const offsets = panels.map((p, i) => {
      if (stacked || i === anchorIdx) return null;
      const heightDiff = anchorPanelH - p.offsetHeight;
      if (heightDiff <= 0) return null; // same height or taller — no shift needed
      return {
        atTop: 0,                              // tops aligned at scroll top
        atBottom: heightDiff                    // bottoms aligned at scroll bottom
      };
    });

    const hasWork = offsets.some(o => o !== null);
    if (!hasWork && !stacked) return;

    // Prepare non-anchor panels for GPU compositing
    panels.forEach((p, i) => {
      if (offsets[i]) p.style.willChange = "transform";
    });

    function onScroll() {
      // Map scrollbar position directly to progress:
      //   scrollbar at top  → progress 0 → tops align
      //   scrollbar at bottom → progress 1 → bottoms align
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
      const progress = maxScroll > 0
        ? Math.max(0, Math.min(1, window.scrollY / maxScroll))
        : 0;

      for (let i = 0; i < panels.length; i++) {
        if (!offsets[i]) continue;
        const o = offsets[i];
        const ty = Math.round(o.atTop + progress * (o.atBottom - o.atTop));
        panels[i].style.transform = `translateY(${ty}px)`;
      }
    }

    onScroll();  // apply immediately
    window.addEventListener("scroll", onScroll, { passive: true });

    // Scroll to the first visible highlight mark across all panels
    const checkedIds = activeSidebarState().sidebarChecked;
    if (checkedIds.size > 0 && !exampleJustOpened) {
      for (const panel of panels) {
        const rendered = panel.querySelector(".doc-rendered");
        if (!rendered) continue;
        const firstMark = [...rendered.querySelectorAll("mark.hilink-mark")]
          .find(m => checkedIds.has(parseInt(m.dataset.hilinkId)));
        if (firstMark) {
          firstMark.scrollIntoView({ behavior: "smooth", block: "center" });
          break;
        }
      }
    }

    _parallaxCleanup = () => {
      window.removeEventListener("scroll", onScroll);
      for (const p of panels) {
        p.style.transform = "";
        p.style.willChange = "";
      }
      container.style.paddingBottom = "";
    };
  }

  function wrapRangeSegmented(range, hilinkId, color) {
    const nodes = [];
    const walker = document.createTreeWalker(
      range.commonAncestorContainer,
      NodeFilter.SHOW_TEXT
    );
    let node;
    while ((node = walker.nextNode())) {
      if (range.intersectsNode(node)) nodes.push(node);
    }
    if (nodes.length === 0 && range.commonAncestorContainer.nodeType === 3) {
      nodes.push(range.commonAncestorContainer);
    }
    for (const textNode of nodes) {
      let start = 0, end = textNode.textContent.length;
      if (textNode === range.startContainer) start = range.startOffset;
      if (textNode === range.endContainer) end = range.endOffset;
      if (start >= end) continue;
      const target = textNode.splitText(start);
      target.splitText(end - start);
      const mark = document.createElement("mark");
      mark.className = "hilink-mark";
      mark.dataset.hilinkId = hilinkId;
      mark.style.backgroundColor = color;
      target.parentNode.insertBefore(mark, target);
      mark.appendChild(target);
    }
  }

  // switchVennrToRenderedView removed — buildVennrLayout handles rendering

  async function startVennrGeneration() {
    dismissExampleBanner();
    const _ids = [];
    for (let i = 0; i < vennrState.docCount; i++) {
      const id = `vennr-input-${i}`; _ids.push(id);
      const has = ($(id) && $(id).value.trim()) || prepFiles.has(id);
      if (!has) { alert(`Please enter text or drop a PDF in Document ${DOC_LABELS[i]}.`); return; }
    }

    if (!readyToAsk()) return;

    vennrState.results = [];
    vennrState.sidebarChecked = new Set();
    vennrState.sidebarExpanded = new Set();
    vennrState.nextId = 0;
    vennrState.nextOId = 0;
    vennrState.nextUId = 0;
    vennrState.complete = false;
    vennrState.intersectionOnly = $("intersection-only-cb").checked;
    vennrState.renderOpts = { keep: false, marker: "..." };
    vennrState.contexts = [];
    vennrState.contextModes = [];
    vennrState.filter = { sign: "both", strength: 0, unique: true };
    vennrState.compliance = { detected: 0, reprompts: 0, enforced: 0 };
    state.generating = true;
    state.abortController = new AbortController();
    $("generate-btn-text").textContent = "Stop";
    $("generate-btn").classList.add("stop-mode");
    $("header-stop-btn").style.display = "inline-block";
    $("generation-status").style.display = "block";

    // Resolve each input box (dropped PDF or text) through the pre-process chain.
    const _pdocs = await prepDocsOrBail(_ids, "Let's Vennrate");
    if (!_pdocs) return;
    if (_pdocs.some((d) => !d.surface || !d.surface.trim())) { updateStatus("An input produced no usable text after pre-processing.", null, null); prepResetBtns("Let's Vennrate"); return; }
    prepApplyTo(vennrState, _pdocs);
    pendingInit(vennrState);
    try { localStorage.setItem("vennr-last-docs", JSON.stringify({ docCount: vennrState.docCount, docs: vennrState.docs })); } catch (e) { /* ignore */ }

    // Seed the per-doc context channel (original for short docs, summary for long).
    try { await seedVennrContexts(vennrState, state.abortController.signal); }
    catch (e) { if (e.name === "AbortError") { state.generating = false; prepResetBtns("Let's Vennrate"); return; } }

    buildVennrLayout();

    let stopReason = "exhausted";
    let stopDetail = "";
    let round = 0;
    // A round-1 whiff (zero results, model exhausted or first selections didn't
    // match) is a model miss, not a genuine empty — retry a bounded number
    // before concluding. See MAX_EMPTY_RETRIES in functions/vennr-engine.js.
    let emptyRetries = 0;
    const MAX_EMPTY_RETRIES = 2;

    // Short-doc handling: terse inputs don't decompose and are scored
    // nondeterministically by the model, so score them directly. Three routes
    // (2-doc direct / N-doc mixed / N-doc all-short). KEEP IN SYNC with
    // vennr-engine.js.
    const _lens = vennrState.docs.map((d) => String(d || "").trim().length);
    const _shortFlag = shortDocFlags(_lens);
    const _shortIdxs = [], _longIdxs = [];
    _shortFlag.forEach((s, i) => (s ? _shortIdxs : _longIdxs).push(i));
    let usedBypass = false;
    let mixedShort = false;
    const _minLen = Math.min(..._lens);

    try {
      if (vennrState.docs.length === 2 && _minLen <= VENNR_SHORT_DOC_CHARS) {
        usedBypass = true;
        updateStatus("Comparing short inputs directly...", null, null);
        const prompt = DEFAULT_VENNR_SHORT_PROMPT
          .replace("{{a}}", () => vennrState.docs[0])
          .replace("{{b}}", () => vennrState.docs[1]);
        const raw = (await callOpenRouter([{ role: "user", content: prompt }], state.abortController.signal) || "").trim();
        const obj = raw ? parseModelJson(raw) : null;
        if (obj && obj.sameMatter !== false) {
          const score = clampScore(obj.agreement != null ? obj.agreement : obj.score);
          const docs = ["A", "B"];
          const result = {
            id: vennrState.nextId++, label: vennrAssignLabel(docs, vennrState),
            groupKey: "A,B", documents: docs,
            title: (typeof obj.title === "string" && obj.title.trim()) ? obj.title.trim() : "Overall agreement",
            selections: { A: [vennrState.docs[0]], B: [vennrState.docs[1]] },
            description: "Whole-document agreement (short-input direct comparison).",
            agreement: { score: score == null ? 0 : score },
            rationale: typeof obj.rationale === "string" ? obj.rationale : "",
            shortDoc: true,
          };
          vennrState.results.push(result); addVennrResult(result);
          stopReason = "short-doc-direct";
          stopDetail = "Short inputs compared directly as one agreement judgment.";
        } else if (obj) {
          ["A", "B"].forEach((label, i) => {
            const result = {
              id: vennrState.nextId++, label: vennrAssignLabel([label], vennrState),
              groupKey: label, documents: [label],
              title: (i === 0 && typeof obj.title === "string") ? obj.title : "",
              selections: { [label]: [vennrState.docs[i]] },
              description: "", agreement: null, rationale: "", shortDoc: true,
            };
            vennrState.results.push(result); addVennrResult(result);
          });
          stopReason = "short-doc-direct";
          stopDetail = "Short inputs judged to address different matters.";
        } else {
          stopReason = "no-results";
          stopDetail = "Short-input comparison returned no usable judgment.";
        }
      } else if (vennrState.docs.length >= 3 && _shortIdxs.length > 0 && _longIdxs.length >= 2) {
        // MIXED: pre-redact short docs so the loop decomposes ONLY the long ones;
        // force-score + inject short docs after the loop.
        mixedShort = true;
        for (const i of _shortIdxs) {
          vennrState.pending[i] = new Set();
          vennrState.redactedDocs[i] = PP.render(vennrState.docs[i], vennrState.inventories[i], vennrState.pending[i], vennrState.renderOpts);
        }
      } else if (vennrState.docs.length >= 3 && _shortIdxs.length > 0) {
        // ALL-SHORT (fewer than 2 long docs): one N-doc whole-doc envelope judgment.
        usedBypass = true;
        updateStatus("Comparing short inputs directly...", null, null);
        const docsBlock = vennrState.docs.map((d, i) => `Text ${DOC_LABELS[i]}:\n${d}`).join("\n\n");
        const raw = (await callOpenRouter([{ role: "user", content: DEFAULT_VENNR_SHORT_MULTI_PROMPT.replace("{{docs}}", () => docsBlock) }], state.abortController.signal) || "").trim();
        const obj = raw ? parseModelJson(raw) : null;
        if (obj && obj.sameMatter !== false && obj.mostSimilar && obj.leastSimilar) {
          const labels = vennrState.docs.map((_, i) => DOC_LABELS[i]);
          const selections = {}; vennrState.docs.forEach((d, i) => { selections[DOC_LABELS[i]] = [d]; });
          const result = {
            id: vennrState.nextId++, label: vennrAssignLabel(labels, vennrState),
            groupKey: labels.slice().sort().join(","), documents: labels,
            title: (typeof obj.title === "string" && obj.title.trim()) ? obj.title.trim() : "Overall agreement",
            selections, description: "Whole-document envelope agreement (all-short direct comparison).",
            agreement: normalizeAgreement({ mostSimilar: obj.mostSimilar, leastSimilar: obj.leastSimilar }, labels),
            rationale: "", shortDoc: true,
          };
          vennrState.results.push(result); addVennrResult(result);
          stopReason = "short-doc-direct";
          stopDetail = "All-short inputs compared directly as one envelope judgment.";
        } else if (obj) {
          vennrState.docs.forEach((d, i) => {
            const result = { id: vennrState.nextId++, label: vennrAssignLabel([DOC_LABELS[i]], vennrState), groupKey: DOC_LABELS[i], documents: [DOC_LABELS[i]], title: "", selections: { [DOC_LABELS[i]]: [d] }, description: "", agreement: null, rationale: "", shortDoc: true };
            vennrState.results.push(result); addVennrResult(result);
          });
          stopReason = "short-doc-direct";
          stopDetail = "All-short inputs judged to address different matters.";
        } else {
          stopReason = "no-results";
          stopDetail = "All-short comparison returned no usable judgment.";
        }
      }

      while (!usedBypass && state.generating) {
        if (!pendingHasContent(vennrState)) {
          stopReason = "fully-redacted";
          stopDetail = "All document text has been accounted for.";
          break;
        }

        round++;
        updateStatus(`Vennration round ${round}...`, null, null);

        // Compliance loop: ask, and if the model re-quotes already-accounted
        // text, correct it (bounded). The harness floor (record-only-consumed)
        // still guarantees no duplicate ships if corrections are exhausted.
        let messages = [{ role: "user", content: buildVennrPrompt(vennrState.redactedDocs) }];
        let items = null, rawText = "", parseOk = false;
        for (let attempt = 0; attempt <= MAX_VENNR_REPROMPTS; attempt++) {
          rawText = (await callOpenRouter(messages, state.abortController.signal) || "").trim();
          if (!rawText) break;
          const obj = parseModelJson(rawText);
          if (!obj) break;
          parseOk = true;
          items = vennrItemsFromResponse(obj);
          const violations = collectVennrViolations(items, vennrState);
          if (attempt === 0 && violations.length) vennrState.compliance.detected += violations.length;
          if (!violations.length) break;                       // clean (perhaps after a correction)
          if (attempt === MAX_VENNR_REPROMPTS) {               // give up; harness floor will strip them
            vennrState.compliance.enforced += violations.length;
            break;
          }
          vennrState.compliance.reprompts++;
          updateStatus(`Vennration round ${round}... correcting re-quote (${vennrState.compliance.reprompts})`, null, null);
          messages = messages.concat([
            { role: "assistant", content: rawText },
            { role: "user", content: vennrCorrectivePrompt(violations) },
          ]);
        }

        if (!rawText) {
          stopReason = "parse-error";
          stopDetail = "Model returned empty response.";
          break;
        }
        if (!parseOk || !items) {
          stopReason = "parse-error";
          stopDetail = `Model returned invalid JSON. Raw (first 300 chars): ${rawText.slice(0, 300)}`;
          break;
        }

        console.log("Vennr round", round, "items:", items);

        const ing = vennrIngestItems(items, vennrState);

        if (ing.exhausted) {
          // Round-1 whiff (model declared done having extracted nothing): retry
          // a bounded number before believing it.
          if (vennrState.results.length === 0 && emptyRetries < MAX_EMPTY_RETRIES) {
            emptyRetries++;
            continue;
          }
          if (vennrState.results.length === 0) {
            // Zero results after retries is a MODEL FAILURE, not a partition to
            // complete. Do NOT sweep — sweeping the whole input into "remainder"
            // items would fabricate an all-unique SSI=0 that masks the whiff and
            // looks like a legitimate "unrelated documents" verdict.
            stopReason = "no-results";
            stopDetail = "The model produced no usable subject-matter items.";
            break;
          }
          // Real extraction happened; sweep any leftover so the partition is
          // total (skip in ∩-only mode, which excludes unique items).
          if (!vennrState.intersectionOnly && pendingHasContent(vennrState)) vennrSweepRemainder(vennrState);
          stopReason = "exhausted";
          stopDetail = ing.reason || "No more ideas found.";
          break;
        }

        // Termination by consumption: a round that accounts for no new text has
        // converged (the model is re-selecting already-accounted segments, which
        // set-removal turns into no-ops).
        if (ing.consumed === 0) {
          // Round-1 whiff on a real input: retry a bounded number of times.
          if (vennrState.results.length === 0 && emptyRetries < MAX_EMPTY_RETRIES) {
            emptyRetries++;
            continue;
          }
          if (vennrState.results.length === 0) {
            // No real extraction at all — surface as a model failure, not a
            // swept fake-complete (see the exhausted branch above).
            stopReason = "no-results";
            stopDetail = "The model produced no usable subject-matter items.";
            break;
          }
          // Converged with text still remaining after real extraction: sweep the
          // tail into per-doc remainder items, then loop so the next iteration
          // finalizes as fully-redacted (complete). (Skip in ∩-only mode.)
          if (!vennrState.intersectionOnly && pendingHasContent(vennrState)) {
            vennrSweepRemainder(vennrState);
            continue;
          }
          stopReason = "no-progress";
          stopDetail = "Stopped — no new text was accounted for.";
          break;
        }

        // ∩-only mode: stop as soon as a single-doc result appears
        if (vennrState.intersectionOnly) {
          const hasSingleDoc = items.some(item =>
            item.documents && Array.isArray(item.documents) && item.documents.length < 2 && !item.exhausted
          );
          if (hasSingleDoc) {
            stopReason = "intersection-only";
            stopDetail = "Stopped — shared selections complete (∩-only mode).";
            break;
          }
        }

      }

      // MIXED short-doc injection: the loop decomposed the long docs; now score
      // each short doc DETERMINISTICALLY against the long-doc consensus and inject
      // it (scored O# participant carrying only its own verbatim, or U# if
      // off-topic). KEEP IN SYNC with vennr-engine.js.
      if (mixedShort && _longIdxs.length >= 2 && state.generating) {
        const refText = _longIdxs.map((i) => vennrState.docs[i]).join("\n\n");
        const longLabels = _longIdxs.map((i) => DOC_LABELS[i]);
        for (const i of _shortIdxs) {
          const label = DOC_LABELS[i];
          updateStatus(`Scoring short document ${label}...`, null, null);
          const raw = (await callOpenRouter([{ role: "user", content: DEFAULT_VENNR_SHORT_PROMPT.replace("{{a}}", () => refText).replace("{{b}}", () => vennrState.docs[i]) }], state.abortController.signal) || "").trim();
          const obj = raw ? parseModelJson(raw) : null;
          let result;
          if (obj && obj.sameMatter !== false) {
            const score = clampScore(obj.agreement != null ? obj.agreement : obj.score);
            const docs = [label, ...longLabels];
            result = {
              id: vennrState.nextId++, label: vennrAssignLabel(docs, vennrState),
              groupKey: docs.slice().sort().join(","), documents: docs,
              title: (typeof obj.title === "string" && obj.title.trim()) ? obj.title.trim() : "Short-document agreement",
              selections: { [label]: [vennrState.docs[i]] },
              description: "Short document scored against the shared matter of the long documents (direct comparison).",
              agreement: { score: score == null ? 0 : score },
              rationale: typeof obj.rationale === "string" ? obj.rationale : "", shortDoc: true,
            };
          } else {
            result = {
              id: vennrState.nextId++, label: vennrAssignLabel([label], vennrState),
              groupKey: label, documents: [label],
              title: (obj && typeof obj.title === "string") ? obj.title : "",
              selections: { [label]: [vennrState.docs[i]] },
              description: "Short document judged off-topic vs. the long documents.",
              agreement: null, rationale: (obj && typeof obj.rationale === "string") ? obj.rationale : "", shortDoc: true,
            };
          }
          vennrState.results.push(result); addVennrResult(result);
        }
        if (stopReason === "exhausted" || stopReason === "fully-redacted" || (stopReason === "no-results" && vennrState.results.length > 0)) {
          stopReason = "short-doc-mixed";
          stopDetail = "Long documents decomposed; short documents scored against the shared matter.";
        }
      }
    } catch (e) {
      if (e.name === "AbortError") {
        stopReason = "stopped";
        stopDetail = "Stopped by user.";
      } else {
        stopReason = "error";
        stopDetail = e.message;
      }
    }

    state.generating = false;
    vennrState.complete = (stopReason === "exhausted" || stopReason === "fully-redacted" || stopReason === "short-doc-direct" || stopReason === "short-doc-mixed");
    const count = vennrState.results.length;
    updateStatus(
      `Done — ${count} selection${count !== 1 ? "s" : ""}.${vennrComplianceNote(vennrState)} ${stopDetail}`,
      null, null
    );
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.remove("stop-mode");
    $("generate-btn").classList.add("reset-mode");
    $("header-stop-btn").style.display = "none";
    requestAnimationFrame(setupParallax);
    if (vennrState.results.length > 0) {
      $("vennr-save-btn").style.display = "inline-block";
    }
    // Show "Complete Vennration" button if run is incomplete
    $("complete-vennr-btn").style.display = vennrState.complete ? "none" : "inline-block";
    applyVennrFilter();
  }

  async function continueVennrGeneration() {
    if (!readyToAsk()) return;

    // Disable ∩-only so we continue past the intersection boundary
    vennrState.intersectionOnly = false;
    $("intersection-only-cb").checked = false;

    state.generating = true;
    state.abortController = new AbortController();
    $("generate-btn-text").textContent = "Stop";
    $("generate-btn").classList.remove("reset-mode");
    $("generate-btn").classList.add("stop-mode");
    $("header-stop-btn").style.display = "inline-block";
    $("complete-vennr-btn").style.display = "none";
    $("generation-status").style.display = "block";
    $("progress-fill").style.width = "0%";

    pendingReconstruct(vennrState);
    vennrState.renderOpts = { keep: false, marker: "..." };
    if (!vennrState.compliance) vennrState.compliance = { detected: 0, reprompts: 0, enforced: 0 };
    // Reuse stored context channels; seed any missing (idempotent).
    try { await seedVennrContexts(vennrState, state.abortController.signal); }
    catch (e) { if (e.name === "AbortError") { state.generating = false; return; } }

    let stopReason = "exhausted";
    let stopDetail = "";
    let round = vennrState.results.length;
    let emptyRetries = 0;
    const MAX_EMPTY_RETRIES = 2;

    try {
      while (state.generating) {
        if (!pendingHasContent(vennrState)) {
          stopReason = "fully-redacted";
          stopDetail = "All document text has been accounted for.";
          break;
        }

        round++;
        updateStatus(`Vennration round ${round}...`, null, null);

        // Compliance loop (see startVennrGeneration): correct re-quotes, bounded.
        let messages = [{ role: "user", content: buildVennrPrompt(vennrState.redactedDocs) }];
        let items = null, rawText = "", parseOk = false;
        for (let attempt = 0; attempt <= MAX_VENNR_REPROMPTS; attempt++) {
          rawText = (await callOpenRouter(messages, state.abortController.signal) || "").trim();
          if (!rawText) break;
          const obj = parseModelJson(rawText);
          if (!obj) break;
          parseOk = true;
          items = vennrItemsFromResponse(obj);
          const violations = collectVennrViolations(items, vennrState);
          if (attempt === 0 && violations.length) vennrState.compliance.detected += violations.length;
          if (!violations.length) break;
          if (attempt === MAX_VENNR_REPROMPTS) { vennrState.compliance.enforced += violations.length; break; }
          vennrState.compliance.reprompts++;
          updateStatus(`Vennration round ${round}... correcting re-quote (${vennrState.compliance.reprompts})`, null, null);
          messages = messages.concat([
            { role: "assistant", content: rawText },
            { role: "user", content: vennrCorrectivePrompt(violations) },
          ]);
        }

        if (!rawText) {
          stopReason = "parse-error";
          stopDetail = "Model returned empty response.";
          break;
        }
        if (!parseOk || !items) {
          stopReason = "parse-error";
          stopDetail = `Model returned invalid JSON. Raw (first 300 chars): ${rawText.slice(0, 300)}`;
          break;
        }

        console.log("Vennr continue round", round, "items:", items);

        const ing = vennrIngestItems(items, vennrState);

        if (ing.exhausted) {
          if (vennrState.results.length === 0 && emptyRetries < MAX_EMPTY_RETRIES) {
            emptyRetries++;
            continue;
          }
          if (vennrState.results.length === 0) {
            stopReason = "no-results";
            stopDetail = "The model produced no usable subject-matter items.";
            break;
          }
          if (!vennrState.intersectionOnly && pendingHasContent(vennrState)) vennrSweepRemainder(vennrState);
          stopReason = "exhausted";
          stopDetail = ing.reason || "No more ideas found.";
          break;
        }
        if (ing.consumed === 0) {
          if (vennrState.results.length === 0 && emptyRetries < MAX_EMPTY_RETRIES) {
            emptyRetries++;
            continue;
          }
          if (vennrState.results.length === 0) {
            stopReason = "no-results";
            stopDetail = "The model produced no usable subject-matter items.";
            break;
          }
          if (!vennrState.intersectionOnly && pendingHasContent(vennrState)) {
            vennrSweepRemainder(vennrState);
            continue;
          }
          stopReason = "no-progress";
          stopDetail = "Stopped — no new text was accounted for.";
          break;
        }
      }
    } catch (e) {
      if (e.name === "AbortError") {
        stopReason = "stopped";
        stopDetail = "Stopped by user.";
      } else {
        stopReason = "error";
        stopDetail = e.message;
      }
    }

    state.generating = false;
    vennrState.complete = (stopReason === "exhausted" || stopReason === "fully-redacted" || stopReason === "short-doc-direct" || stopReason === "short-doc-mixed");
    const count = vennrState.results.length;
    updateStatus(
      `Done — ${count} selection${count !== 1 ? "s" : ""}.${vennrComplianceNote(vennrState)} ${stopDetail}`,
      null, null
    );
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.remove("stop-mode");
    $("generate-btn").classList.add("reset-mode");
    $("header-stop-btn").style.display = "none";
    requestAnimationFrame(setupParallax);
    if (vennrState.results.length > 0) {
      $("vennr-save-btn").style.display = "inline-block";
    }
    $("complete-vennr-btn").style.display = vennrState.complete ? "none" : "inline-block";
    applyVennrFilter();
  }

  function resetVennrView() {
    if (_parallaxCleanup) { _parallaxCleanup(); _parallaxCleanup = null; }
    dismissExampleBanner();
    vennrState.results = [];
    vennrState.docs = [];
    vennrState.redactedDocs = [];
    vennrState.sidebarChecked = new Set();
    vennrState.sidebarExpanded = new Set();
    vennrState.nextId = 0;
    vennrState.nextOId = 0;
    vennrState.nextUId = 0;
    vennrState.complete = false;
    cleanupVennrSidebar();
    $("vennr-layout").style.display = "none";
    $("vennr-layout").innerHTML = "";
    $("doc-panels").style.display = "";
    renderVennrPanels(vennrState.docCount);
    $("prep-group").style.display = "";
    $("generation-status").style.display = "none";
    $("load-last-btn").style.display = localStorage.getItem("vennr-last-docs") ? "inline-block" : "none";
    $("complete-vennr-btn").style.display = "none";
    const btn = $("generate-btn");
    btn.classList.remove("reset-mode", "stop-mode");
    $("generate-btn-text").textContent = "Let's Vennrate";
  }

  // ── Vennr .vennr file save/load ────────────────────────────────────

  function saveVennrFile() {
    const _prep = prepSaveBlock(vennrState);
    const data = {
      version: 4,
      format: "vennr",
      metadata: {
        createdAt: new Date().toISOString(),
        model: modelName() || "unknown",
        docCount: vennrState.docCount,
        resultCount: vennrState.results.length,
        intersectionOnly: vennrState.intersectionOnly,
        compliance: vennrState.compliance,
        complete: vennrState.complete,
      },
      ssi: vennrSSI(vennrState.results),
      contexts: vennrState.contexts,
      contextModes: vennrState.contextModes,
      settings: {
        promptTemplatePair: vennrState.promptTemplatePair || DEFAULT_VENNER_PROMPT_PAIR,
        promptTemplateMulti: vennrState.promptTemplateMulti || DEFAULT_VENNER_PROMPT_MULTI,
        temperature: state.temperature,
        responseFormat: state.responseFormat,
        webGrounding: state.webGrounding,
      },
      documents: vennrState.docs.map((_, i) => ({
        label: DOC_LABELS[i],
        text: displayDoc(vennrState, i),
      })),
      ...(_prep ? { preprocess: _prep } : {}),
      results: vennrState.results,
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `vennr-${Date.now()}.vennr`;
    a.click();
    URL.revokeObjectURL(url);
  }

  /**
   * Rebuild the vennr results view from existing state (e.g. after mode switch).
   * Does not reset state — just rebuilds the DOM from vennrState.
   */
  function rebuildVennrView() {
    const savedChecked = new Set(vennrState.sidebarChecked);
    const savedExpanded = new Set(vennrState.sidebarExpanded);

    // Populate textareas (hidden, but kept in sync for save/reset)
    for (let i = 0; i < vennrState.docCount; i++) {
      const textarea = $(`vennr-input-${i}`);
      if (textarea) textarea.value = displayDoc(vennrState, i) || "";
    }

    buildVennrLayout();

    for (const result of vennrState.results) {
      addVennrResult(result);
    }

    // Restore saved checked/expanded state
    vennrState.sidebarChecked = savedChecked;
    vennrState.sidebarExpanded = savedExpanded;
    const sidebar = $("vennr-sidebar-content");
    if (sidebar) {
      for (const cb of sidebar.querySelectorAll(".vennr-item-checkbox")) {
        cb.checked = vennrState.sidebarChecked.has(parseInt(cb.dataset.resultId));
      }
      for (const folder of sidebar.querySelectorAll(".vennr-folder")) {
        const gk = folder.dataset.groupKey;
        const caret = folder.querySelector(".vennr-folder-caret");
        const items = folder.querySelector(".vennr-folder-items");
        if (vennrState.sidebarExpanded.has(gk)) {
          if (caret) { caret.classList.add("expanded"); caret.setAttribute("aria-expanded", "true"); }
          if (items) items.style.display = "";
        } else {
          if (caret) { caret.classList.remove("expanded"); caret.setAttribute("aria-expanded", "false"); }
          if (items) items.style.display = "none";
        }
        updateFolderCheckboxState(folder);
      }
    }
    updateHighlightVisibility();

    $("intersection-only-cb").checked = vennrState.intersectionOnly;
    const count = vennrState.results.length;
    updateStatus(`${count} selection${count !== 1 ? "s" : ""}.`, null, null);
    $("generation-status").style.display = "";
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.add("reset-mode");
    $("vennr-save-btn").style.display = "inline-block";
    $("complete-vennr-btn").style.display = vennrState.complete ? "none" : "inline-block";
    applyVennrFilter();
    requestAnimationFrame(setupParallax);
  }

  /**
   * Load a parsed vennr data object into the UI.
   * Used by both file loading and the default example.
   */
  function loadVennrData(data, statusMsg) {
    vennrState.docCount = data.documents.length;
    vennrState.docs = data.documents.map(d => d.text);
    vennrState.redactedDocs = [...vennrState.docs];
    prepLoadApply(vennrState, data);
    vennrState.results = [];
    vennrState.sidebarChecked = new Set();
    vennrState.sidebarExpanded = new Set();
    vennrState.nextId = 0;
    vennrState.nextOId = 0;
    vennrState.nextUId = 0;
    vennrState.intersectionOnly = !!(data.metadata && data.metadata.intersectionOnly);
    vennrState.renderOpts = { keep: false, marker: "..." };
    vennrState.contexts = Array.isArray(data.contexts) ? data.contexts.slice() : [];
    vennrState.contextModes = Array.isArray(data.contextModes) ? data.contextModes.slice() : [];
    vennrState.complete = !!(data.metadata && data.metadata.complete);

    // Restore settings from file (prompt template + API settings). v4 stores
    // pair/multi separately; older files carry a single promptTemplate (→ multi).
    if (data.settings) {
      if (data.settings.promptTemplatePair) {
        vennrState.promptTemplatePair = (data.settings.promptTemplatePair === DEFAULT_VENNER_PROMPT_PAIR) ? "" : data.settings.promptTemplatePair;
      }
      if (data.settings.promptTemplateMulti) {
        vennrState.promptTemplateMulti = (data.settings.promptTemplateMulti === DEFAULT_VENNER_PROMPT_MULTI) ? "" : data.settings.promptTemplateMulti;
      }
      // Pre-v4 files carry a single legacy `promptTemplate`; we intentionally do
      // NOT adopt it as an override (it would resurrect the unscored prompt and,
      // via saveState() below, pollute the user's MULTI override). Old files just
      // display their results and re-run with the current defaults.
      // Do NOT sync global temperature from a loaded file. Temperature is a
      // global sampling preference (default 0); a viewed/continued artifact's
      // historical generation temp shouldn't silently override it. (The
      // auto-loaded default example carries temp 1 — this kept resetting the
      // user's default.) Named presets still set temperature — that's explicit.
      if (data.settings.responseFormat) state.responseFormat = data.settings.responseFormat;
      if (data.settings.webGrounding != null) state.webGrounding = data.settings.webGrounding;
      saveState();
    }

    // Sync the N selector to the loaded doc count
    const nSelect = $("vennr-n-select");
    if (nSelect) nSelect.value = String(vennrState.docCount);

    switchMode("vennr");

    // Populate the textareas
    for (let i = 0; i < vennrState.docCount; i++) {
      const textarea = $(`vennr-input-${i}`);
      if (textarea) textarea.value = displayDoc(vennrState, i);
    }

    buildVennrLayout();

    // Replay results: account for each one via set-removal and render it
    pendingInit(vennrState);
    for (const result of data.results) {
      const id = vennrState.nextId++;
      // Recompute O#/U# labels from emission order so pre-v4 files (no label)
      // and current files both get consistent phased ids.
      const loaded = {
        id,
        label: vennrAssignLabel(result.documents, vennrState),
        groupKey: result.groupKey || [...result.documents].sort().join(","),
        documents: result.documents,
        title: typeof result.title === "string" ? result.title : "",
        selections: result.selections,
        description: result.description || "(no description)",
        agreement: result.agreement ? normalizeAgreement(result.agreement, result.documents) : null,
        rationale: typeof result.rationale === "string" ? result.rationale : "",
      };
      vennrState.results.push(loaded);

      for (const docLabel of loaded.documents) {
        const docIndex = DOC_LABELS.indexOf(docLabel);
        if (docIndex !== -1 && loaded.selections[docLabel]) {
          applyRedaction(docIndex, toArray(loaded.selections[docLabel]), vennrState);
        }
      }

      addVennrResult(loaded);
    }

    $("intersection-only-cb").checked = vennrState.intersectionOnly;
    const count = vennrState.results.length;
    updateStatus(statusMsg || `Loaded ${count} selection${count !== 1 ? "s" : ""} from file.`, null, null);
    $("generation-status").style.display = "";
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.add("reset-mode");
    $("vennr-save-btn").style.display = "inline-block";
    $("complete-vennr-btn").style.display = vennrState.complete ? "none" : "inline-block";
    applyVennrFilter();

    // Default view: only selection #1 checked, only its folder expanded
    if (vennrState.results.length > 0) {
      const firstResult = vennrState.results[0];
      vennrState.sidebarChecked.clear();
      vennrState.sidebarChecked.add(firstResult.id);
      vennrState.sidebarExpanded.clear();
      const sidebar = $("vennr-sidebar-content");
      if (sidebar) {
        for (const cb of sidebar.querySelectorAll(".vennr-item-checkbox")) {
          cb.checked = parseInt(cb.dataset.resultId) === firstResult.id;
        }
        for (const folder of sidebar.querySelectorAll(".vennr-folder")) {
          const gk = folder.dataset.groupKey;
          const caret = folder.querySelector(".vennr-folder-caret");
          const items = folder.querySelector(".vennr-folder-items");
          if (gk === firstResult.groupKey) {
            vennrState.sidebarExpanded.add(gk);
            if (caret) { caret.classList.add("expanded"); caret.setAttribute("aria-expanded", "true"); }
            if (items) items.style.display = "";
          } else {
            if (caret) { caret.classList.remove("expanded"); caret.setAttribute("aria-expanded", "false"); }
            if (items) items.style.display = "none";
          }
          updateFolderCheckboxState(folder);
        }
      }
      updateHighlightVisibility();
    }

    requestAnimationFrame(setupParallax);
  }

  function loadVennrFile(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      let data;
      try {
        data = JSON.parse(e.target.result);
      } catch (err) {
        alert("Invalid file: could not parse JSON.");
        return;
      }
      if (data.format !== "vennr" || !data.documents || !data.results) {
        alert("Invalid .vennr file: missing required fields.");
        return;
      }
      dismissExampleBanner();
      loadVennrData(data);
    };
    reader.readAsText(file);
  }

  // ═════════════════════════════════════════════════════════════════════
  // QUESTIONR MODE
  // ═════════════════════════════════════════════════════════════════════

  function renderQuestionrPanels(n) {
    questionrState.docCount = n;
    const container = $("doc-panels");
    const cols = n <= 5 ? `repeat(${n}, 1fr)` : `repeat(auto-fit, minmax(220px, 1fr))`;
    container.style.gridTemplateColumns = cols;
    container.innerHTML = "";

    for (let i = 0; i < n; i++) {
      const label = DOC_LABELS[i];
      const panel = document.createElement("div");
      panel.className = "doc-panel";
      panel.id = `questionr-panel-${i}`;
      panel.innerHTML = `
        <div class="panel-header"><span class="panel-label">Document ${label}</span></div>
        <textarea id="questionr-input-${i}" class="doc-input" placeholder="Enter or paste markdown..." spellcheck="false"></textarea>
        <div id="questionr-rendered-${i}" class="doc-rendered" tabindex="0" role="region" aria-label="Text" style="display:none"></div>
      `;
      container.appendChild(panel);
    }
  }

  function questionrDocSections(texts, labels) {
    return texts.map((t, i) =>
      `## Document ${labels[i]}\n\`\`\`\n${t}\n\`\`\``
    ).join("\n\n");
  }

  function buildQuestionrSeedPrompt(redactedDocs) {
    const labels = redactedDocs.map((_, i) => DOC_LABELS[i]);
    const single = redactedDocs.length === 1;
    const template = single
      ? (questionrState.seedTemplate1 || DEFAULT_QUESTIONR_SEED_PROMPT_1)
      : (questionrState.seedTemplate || DEFAULT_QUESTIONR_SEED_PROMPT);
    return template
      .replace(/\{\{docCount\}\}/g, String(redactedDocs.length))
      .replace(/\{\{docSections\}\}/g, questionrDocSections(redactedDocs, labels));
  }

  // Recursion is scoped: the model only sees the parent question's selected
  // text per sharing document, so sub-questions partition that text.
  function buildQuestionrRecursionPrompt(node) {
    const labels = node.documents;
    const texts = labels.map((l) => toArray(node.selections[l] || []).join("\n\n"));
    const single = labels.length === 1;
    const template = single
      ? (questionrState.recursionTemplate1 || DEFAULT_QUESTIONR_RECURSION_PROMPT_1)
      : (questionrState.recursionTemplate || DEFAULT_QUESTIONR_RECURSION_PROMPT);
    return template
      .replace(/\{\{docCount\}\}/g, String(labels.length))
      .replace(/\{\{seedQuestion\}\}/g, node.question)
      .replace(/\{\{docSections\}\}/g, questionrDocSections(texts, labels));
  }

  // ── Id-tiling split round (grounding-alignment-plan §6, Phase 3.5) ──
  // The split partitions an existing inventory (non-overlap + maximal
  // coverage by contract), so territory is assigned by segment ID —
  // exhaustive by construction, validated by set arithmetic like atomizr's
  // summarize round — while the QUESTIONS stay language. This is what ends
  // the under-selection that seeded near-duplicate tiers.
  function questionrSegTextFor(docIndex, ids) {
    const segs = questionrState.segments[docIndex];
    const sorted = [...new Set(ids)].filter((j) => j >= 0 && j < segs.length).sort((a, b) => a - b);
    const runs = [];
    for (const j of sorted) {
      const last = runs[runs.length - 1];
      if (last && j === last.end + 1) last.end = j;
      else runs.push({ start: j, end: j });
    }
    return runs.map((r) => segs.slice(r.start, r.end + 1).map((s) => s.trim()).join(" "));
  }
  function buildQuestionrIdRecursionPrompt(node) {
    const sections = node.documents.map((l) => {
      const di = DOC_LABELS.indexOf(l);
      const ids = (node.segmentIds && node.segmentIds[l]) || [];
      const lines = ids.map((j) => `${j}: ${String(questionrState.segments[di][j]).replace(/\s+/g, " ").trim()}`);
      return `## Document ${l} segments\n${lines.join("\n")}`;
    }).join("\n\n");
    const single = node.documents.length === 1;
    const who = single ? "the document" : "ALL documents";
    const segExample = single ? '{"A": [2, 3]}' : '{"A": [2], "B": [3]}';
    const segExample2 = single ? '{"A": [4]}' : '{"A": [4], "B": [5]}';
    return `You are a careful reader and subject matter expert.

${single ? "The document addresses" : `All ${node.documents.length} documents address`} the following overarching question:

${node.question}

Below are the remaining numbered segments of each document.

${sections}

## Your task
Let's define a question as a string of prose ending in a question mark. The meaning of a sub-question is defined partly by the segments assigned to it.

Generate exactly TWO sub-questions that together PARTITION the territory of the overarching question. The framing of the two sub-questions is the most important creative choice, so do not settle on the first thing that comes to mind: propose THREE candidate pairs of sub-questions, weigh the pros and cons of each, then commit to the best pair. For the committed pair only, assign EVERY listed segment id to exactly one of the two sub-questions.

Requirements for the committed pair:
1. Shared: each sub-question is addressed by ${who} — assign it at least one segment id from each.
2. Partition: every listed segment id is assigned to exactly one sub-question — none omitted, none in both.

Respond with exactly ONE JSON object. No other text:
{"candidates": [{"questions": ["...", "..."], "pros": "...", "cons": "..."}, {"questions": ["...", "..."], "pros": "...", "cons": "..."}, {"questions": ["...", "..."], "pros": "...", "cons": "..."}], "chosen": 0, "segments": [${segExample}, ${segExample2}]}

"chosen" is the 0-based index of the pair you commit to. "segments" has exactly two entries: the segment ids assigned to the first and second committed sub-question respectively. If the territory genuinely cannot be divided into two shared sub-questions, respond instead with {"atomic": true}.`;
  }

  function questionrTotalChars() {
    // Normalize whitespace the same way selections are counted, so a root whose
    // selection is the whole document reads ~100%. Measured on the DISPLAYED
    // (grounding) text, which is what coverage means to the reader.
    return questionrState.docs.reduce((s, _, i) => s + displayDoc(questionrState, i).replace(/\s+/g, " ").trim().length, 0) || 1;
  }

  // Coverage = fraction of total displayed document text a node's selections
  // span. When a prep chain is active, selections quote the analysis surface,
  // so they are first resolved to the ground spans they map to.
  function coverageOf(selections) {
    const total = questionrTotalChars();
    let covered = 0;
    for (const label of Object.keys(selections || {})) {
      const docIndex = DOC_LABELS.indexOf(label);
      const segs = toArray(selections[label] || []);
      const p = questionrState.prepInfo && questionrState.prepInfo[docIndex];
      if (p && p.atoms && typeof PrepResolve !== "undefined") {
        covered += PrepResolve.coveredChars(p, segs);
      } else {
        for (const seg of segs) covered += String(seg).replace(/\s+/g, " ").trim().length;
      }
    }
    return Math.min(100, Math.round((covered / total) * 1000) / 10);
  }

  function buildQuestionrLayout() {
    $("doc-panels").style.display = "none";
    const layout = $("vennr-layout");
    layout.style.display = "flex";
    layout.innerHTML = "";

    cleanupVennrSidebar();
    document.body.classList.add("vennr-active");

    const sidebar = document.createElement("div");
    sidebar.id = "vennr-sidebar";
    sidebar.className = "vennr-sidebar";

    const sidebarHeader = document.createElement("div");
    sidebarHeader.className = "vennr-sidebar-header";
    const sidebarTitle = document.createElement("span");
    sidebarTitle.className = "vennr-sidebar-title";
    sidebarTitle.textContent = "Questions";
    const sidebarToggle = document.createElement("button");
    sidebarToggle.className = "vennr-sidebar-toggle";
    sidebarToggle.title = "Toggle sidebar";
    sidebarToggle.textContent = "◀";
    let _sidebarExpandedWidth = 280;
    sidebarToggle.addEventListener("click", () => {
      const collapsed = sidebar.classList.toggle("collapsed");
      sidebarToggle.textContent = collapsed ? "▶" : "◀";
      if (collapsed) {
        _sidebarExpandedWidth = parseInt(sidebar.style.width) || 280;
      }
      const w = collapsed ? 36 : _sidebarExpandedWidth;
      sidebar.style.width = w + "px";
      setSidebarMargin(w);
    });
    sidebarHeader.appendChild(sidebarTitle);
    sidebarHeader.appendChild(sidebarToggle);
    sidebar.appendChild(sidebarHeader);

    const sidebarContent = document.createElement("div");
    sidebarContent.className = "vennr-sidebar-content";
    sidebarContent.id = "vennr-sidebar-content";
    sidebar.appendChild(sidebarContent);

    const resizeHandle = document.createElement("div");
    resizeHandle.className = "vennr-sidebar-resize";
    sidebar.appendChild(resizeHandle);

    resizeHandle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      resizeHandle.classList.add("dragging");
      sidebar.style.transition = "none";
      const onMove = (ev) => {
        const w = Math.max(36, Math.min(ev.clientX, window.innerWidth * 0.5));
        sidebar.style.width = w + "px";
        setSidebarMargin(w);
        if (sidebar.classList.contains("collapsed") && w > 80) {
          sidebar.classList.remove("collapsed");
          sidebarToggle.textContent = "◀";
        }
      };
      const onUp = () => {
        resizeHandle.classList.remove("dragging");
        sidebar.style.transition = "";
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });

    document.body.appendChild(sidebar);
    setSidebarMargin(280);
    foldSidebarOnPhone();

    const panelsContainer = document.createElement("div");
    panelsContainer.id = "vennr-doc-panels";
    panelsContainer.className = "vennr-doc-panels";

    for (let i = 0; i < questionrState.docCount; i++) {
      const label = DOC_LABELS[i];
      const panel = document.createElement("div");
      panel.className = "vennr-doc-panel";
      panel.innerHTML = `
        <div class="panel-header"><span class="panel-label">Document ${label}</span></div>
        <div class="doc-rendered" tabindex="0" role="region" aria-label="Text" id="vennr-doc-${i}" style="display:block">${renderMarkdown(displayDoc(questionrState, i))}</div>
      `;
      panelsContainer.appendChild(panel);
    }
    appendPrepStack(questionrState, panelsContainer);
    appendQuestionrLevelPanels(panelsContainer);
    layout.appendChild(panelsContainer);
  }

  function addQuestionrNode({ parentId, tier, level, question, documents, selections, segmentIds, agreement }) {
    const id = questionrState.nextId++;
    const node = {
      id, parentId, tier, level,
      question: question || "(no question)",
      documents: documents || [],
      selections: selections || {},
      ...(segmentIds ? { segmentIds } : {}),
      ...(agreement ? { agreement } : {}),  // in-round signed score
      coverage: coverageOf(selections),
      children: [],
      locked: false,
    };
    questionrState.nodes[id] = node;
    if (parentId != null && questionrState.nodes[parentId]) {
      questionrState.nodes[parentId].children.push(id);
      questionrState.sidebarExpanded.add(parentId);
    }
    return node;
  }

  // Hierarchical selections overlap (a child's text is a subset of its parent's),
  // so we can't incrementally wrap marks. Instead, re-render each doc panel from
  // the original markdown, then wrap marks for every currently-checked node.
  function applyQuestionrHighlights() {
    for (let i = 0; i < questionrState.docCount; i++) {
      const el = document.getElementById(`vennr-doc-${i}`);
      if (el) el.innerHTML = renderMarkdown(displayDoc(questionrState, i));
    }
    resetPrepStack(questionrState);
    for (const id of questionrState.sidebarChecked) {
      const node = questionrState.nodes[id];
      if (!node) continue;
      const color = colorForHilink(id);
      for (const label of node.documents) {
        const docIndex = DOC_LABELS.indexOf(label);
        const el = document.getElementById(`vennr-doc-${docIndex}`);
        if (!el || !node.selections[label]) continue;
        for (const seg of prepSegs(questionrState, docIndex, toArray(node.selections[label]))) {
          for (const range of findTextRanges(el, seg)) {
            wrapRangeSegmented(range, id, color);
          }
        }
        applyStackHighlightsFor(questionrState, docIndex, toArray(node.selections[label]), id, color);
      }
    }
    updateHighlightVisibility();
    requestAnimationFrame(setupParallax);
  }

  function questionrSetChecked(ids, on) {
    for (const id of ids) {
      if (on) questionrState.sidebarChecked.add(id);
      else questionrState.sidebarChecked.delete(id);
    }
  }

  // A checkbox that supports a tri-state (indeterminate) appearance for group
  // headers that toggle every leaf beneath them.
  function makeQrCheckbox(checked, indeterminate, onChange) {
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.className = "qr-checkbox";
    cb.checked = checked;
    cb.indeterminate = !checked && indeterminate;
    cb.addEventListener("change", () => onChange(cb.checked));
    return cb;
  }

  // A "Level N" group header: collapsible caret + a checkbox that checks/unchecks
  // every question in the level.
  function renderQuestionrLevelHeader(labelText, groupIds, key, indentLevel, container) {
    const row = document.createElement("div");
    row.className = "qr-node qr-group";
    row.style.paddingLeft = (8 + indentLevel * 14) + "px";

    const collapsed = questionrState.sidebarCollapsed.has(key);
    const caret = document.createElement("span");
    caret.className = "qr-caret";
    caret.textContent = collapsed ? "▸" : "▾";
    caret.addEventListener("click", (e) => {
      e.stopPropagation();
      if (collapsed) questionrState.sidebarCollapsed.delete(key);
      else questionrState.sidebarCollapsed.add(key);
      renderQuestionrTree();
    });

    const cnt = groupIds.filter((id) => questionrState.sidebarChecked.has(id)).length;
    const all = groupIds.length > 0 && cnt === groupIds.length;
    const cb = makeQrCheckbox(all, cnt > 0, (on) => {
      questionrSetChecked(groupIds, on);
      renderQuestionrTree();
    });

    const label = document.createElement("span");
    label.className = "qr-label qr-group-label";
    label.textContent = labelText;

    const count = document.createElement("span");
    count.className = "qr-coverage";
    count.textContent = groupIds.length;

    row.append(caret, cb, label, count);
    container.appendChild(row);
    return collapsed;
  }

  // The sidebar is grouped by depth, not lineage: a single "root" row (whose
  // checkbox is the master toggle), then one group per depth ordered deepest
  // first — the deepest (most granular) level is "Level 1". Level labels are
  // derived from the current max depth, so they renumber as the tree grows.
  function renderQuestionrTree() {
    const root = $("vennr-sidebar-content");
    if (root) {
      root.innerHTML = "";
      if (!questionrState.sidebarCollapsed) questionrState.sidebarCollapsed = new Set();

      const nodes = questionrState.nodes;
      const keys = Object.keys(nodes);
      if (keys.length) {
        const allIds = keys.map((k) => nodes[k].id);
        const byLevel = new Map();
        let maxLevel = 0;
        for (const k of keys) {
          const n = nodes[k];
          const lvl = n.level || 0;
          if (lvl > maxLevel) maxLevel = lvl;
          if (!byLevel.has(lvl)) byLevel.set(lvl, []);
          byLevel.get(lvl).push(n);
        }
        const byId = (a, b) => (a.id - b.id);

        // Root group (depth 0). One root in the partition model; its checkbox is
        // the master toggle for every node. Render extra roots (legacy files)
        // beneath a synthetic master header.
        const roots = (byLevel.get(0) || []).sort(byId);
        if (roots.length === 1) {
          appendQuestionrNodeRow(roots[0], 0, allIds, root);
        } else if (roots.length > 1) {
          const cnt = allIds.filter((id) => questionrState.sidebarChecked.has(id)).length;
          const master = document.createElement("div");
          master.className = "qr-node qr-group qr-root-group";
          master.style.paddingLeft = "8px";
          const spacer = document.createElement("span");
          spacer.className = "qr-caret qr-caret-empty";
          const cb = makeQrCheckbox(cnt === allIds.length && allIds.length > 0, cnt > 0, (on) => {
            questionrSetChecked(allIds, on);
            renderQuestionrTree();
          });
          const label = document.createElement("span");
          label.className = "qr-label qr-group-label";
          label.textContent = "root";
          master.append(spacer, cb, label);
          root.appendChild(master);
          for (const rn of roots) appendQuestionrNodeRow(rn, 1, null, root);
        }

        // Depth groups, deepest first → "Level 1" is the most granular level.
        for (let d = maxLevel; d >= 1; d--) {
          const group = (byLevel.get(d) || []).sort(byId);
          if (!group.length) continue;
          const groupIds = group.map((n) => n.id);
          const collapsed = renderQuestionrLevelHeader(
            "Level " + (maxLevel - d + 1), groupIds, "lvl:" + d, 1, root
          );
          if (!collapsed) for (const n of group) appendQuestionrNodeRow(n, 2, null, root);
        }
      }
    }
    applyQuestionrHighlights();
  }

  function appendQuestionrNodeRow(node, indentLevel, masterIds, container) {
    const row = document.createElement("div");
    row.className = "qr-node";
    if (node.locked) row.classList.add("qr-locked");
    row.style.paddingLeft = (8 + indentLevel * 14) + "px";

    const spacer = document.createElement("span");
    spacer.className = "qr-caret qr-caret-empty";

    let cb;
    if (masterIds) {
      const cnt = masterIds.filter((id) => questionrState.sidebarChecked.has(id)).length;
      const all = masterIds.length > 0 && cnt === masterIds.length;
      cb = makeQrCheckbox(all, cnt > 0, (on) => {
        questionrSetChecked(masterIds, on);
        renderQuestionrTree();
      });
    } else {
      cb = makeQrCheckbox(questionrState.sidebarChecked.has(node.id), false, (on) => {
        questionrSetChecked([node.id], on);
        renderQuestionrTree();
      });
    }

    const swatch = document.createElement("span");
    swatch.className = "qr-swatch";
    swatch.style.backgroundColor = colorForHilink(node.id);

    const label = document.createElement("span");
    label.className = "qr-label";
    label.textContent = node.question;
    label.title = node.question;

    const cov = document.createElement("span");
    cov.className = "qr-coverage";
    cov.textContent = node.coverage + "%";
    cov.title = `${node.coverage}% of total document text`;

    row.append(spacer, cb, swatch, label, cov);
    container.appendChild(row);
  }

  // ── Engine ───────────────────────────────────────────────────────

  // Pure partition primitives (parse/validate/repair) live in a node-tested
  // module; loaded as window.QuestionrPartition in the browser.
  const QP = (typeof QuestionrPartition !== "undefined") ? QuestionrPartition
    : (typeof require === "function" ? require("./questionr-partition.js") : null);
  // §3.2 id-injected fallback (the only place segment ids reach the model).
  const PF = (typeof PrepFallback !== "undefined") ? PrepFallback
    : (typeof require === "function" ? require("./prep-fallback.js") : null);

  async function questionrSeed() {
    const prompt = buildQuestionrSeedPrompt(questionrState.redactedDocs);
    let lastRaw = "";
    for (let attempt = 1; attempt <= 2; attempt++) {
      questionrState.callCount++;
      const text = await callOpenRouter(prompt, state.abortController.signal);
      lastRaw = (text || "").trim();
      console.log(`Questionr seed raw (attempt ${attempt}):`, lastRaw);
      const obj = parseModelJson(lastRaw);
      if (obj) {
        if (obj.exhausted) return null;
        if (obj.poorFit) return { poorFit: true, reason: obj.reason || "(no reason given)" };
        // The seed only names the single overarching question; its territory
        // (every participating document, in full) is assigned by the caller.
        const question = QP.pickDeliberatedQuestion(obj);
        if (question) return { question };
      }
      if (!state.generating) return null;  // stopped between attempts
    }
    throw new Error(`Seed round returned invalid JSON. Model said (first 300 chars): ${lastRaw.slice(0, 300) || "(empty response)"}`);
  }

  // Parse the quote-split response into the two committed sub-questions plus
  // each document's two buckets of verbatim quotes. Pure shape extraction (no
  // matching): handles the deliberation envelope ({candidates:[{questions,pros,
  // cons}], chosen, selections:[{A:[...]},{A:[...]}]}) and the legacy
  // {subquestions:[{question, selections}]} shape (custom templates / replays).
  // Returns { questions:[q1,q2], quoteBuckets:[mapA, mapB] } or null.
  function parseQuoteSplit(obj) {
    if (!obj) return null;
    let questions = null, sel = null;
    if (Array.isArray(obj.candidates) && obj.candidates.length) {
      const idx = (Number.isInteger(obj.chosen) && obj.chosen >= 0 && obj.chosen < obj.candidates.length) ? obj.chosen : 0;
      const c = obj.candidates[idx];
      if (c && Array.isArray(c.questions) && c.questions.length >= 2) questions = [c.questions[0], c.questions[1]];
      if (Array.isArray(obj.selections) && obj.selections.length >= 2) sel = [obj.selections[0], obj.selections[1]];
    }
    if ((!questions || !sel) && Array.isArray(obj.subquestions) && obj.subquestions.length >= 2) {
      const sq = obj.subquestions.slice(0, 2);
      if (!questions) questions = [sq[0] && sq[0].question, sq[1] && sq[1].question];
      if (!sel) sel = sq.map((s) => (s && s.selections) || {});
    }
    if (!questions || !Array.isArray(sel) || sel.length < 2) return null;
    // Optional per-sub-question signed agreement (score-at-discovery, in-round).
    const agreements = Array.isArray(obj.agreement) ? [obj.agreement[0], obj.agreement[1]] : null;
    return { questions, quoteBuckets: [sel[0] || {}, sel[1] || {}], agreements };
  }

  // Route the model's per-bucket verbatim quotes through the §3.1 matcher
  // (spanning: true): per document, align the two buckets' quotes against the
  // node's territory inventory, then span-fill the gaps and tie-break any
  // duplicated units across buckets — yielding an exact two-way partition with
  // no model ids. Returns { partition: { [label]: { a:[ids], b:[ids] } },
  // unresolved: [{label, id, text}] } or null when a document's territory
  // degenerates (a bucket would be empty → terminal leaf). `unresolved` holds
  // the duplicate ambiguities the deterministic tie-break could not settle (the
  // §3.2 escalation set — empty in the overwhelming common case).
  function matchQuotePartition(node, territoryByLabel, quoteBuckets) {
    if (typeof PrepAlign === "undefined" || !PrepAlign.match) return null;
    const out = {};
    const unresolved = [];
    for (const label of node.documents) {
      const di = DOC_LABELS.indexOf(label);
      const terr = (territoryByLabel[label] || []).slice().sort((a, b) => a - b);
      if (!terr.length) return null;
      const inventory = terr.map((j) => ({ id: j, text: questionrState.segments[di][j] }));
      const buckets = { a: toArray(quoteBuckets[0][label] || []), b: toArray(quoteBuckets[1][label] || []) };
      const res = PrepAlign.match(buckets, inventory, { spanning: true });
      const a = [], b = [];
      for (const j of terr) {
        if (res.assignment[j] === "b") b.push(j);
        else if (res.assignment[j] === "a") a.push(j);
      }
      if (!a.length || !b.length) return null;
      out[label] = { a, b };
      for (const amb of res.ambiguities) {
        if (amb.resolved) continue;
        for (const id of amb.occurrences) unresolved.push({ label, id, text: questionrState.segments[di][id] });
      }
    }
    return { partition: out, unresolved };
  }

  // Apply §3.2 fallback bindings ("label:segId" → "a"/"b") onto the partition,
  // moving each disambiguated segment to the bucket the model chose by id.
  function applyFallbackBindings(partition, bindings) {
    for (const uid of Object.keys(bindings || {})) {
      const ci = uid.indexOf(":");
      const label = uid.slice(0, ci);
      const seg = Number(uid.slice(ci + 1));
      const p = partition[label];
      if (!p || !Number.isInteger(seg)) continue;
      p.a = p.a.filter((x) => x !== seg);
      p.b = p.b.filter((x) => x !== seg);
      (bindings[uid] === "b" ? p.b : p.a).push(seg);
      p.a.sort((x, y) => x - y);
      p.b.sort((x, y) => x - y);
    }
  }

  async function questionrSplit(node) {
    // Default protocol (grounding-alignment-plan §3 / Phase B): the model
    // quotes verbatim — no segment ids — and the §3.1 matcher recovers the
    // partition by alignment + span-fill + duplicate tie-break. (Id-as-default
    // is retired; the id prompt/parse remain for the §3.2 fallback, Phase C.)
    const prompt = buildQuestionrRecursionPrompt(node);
    const territoryByLabel = {};
    for (const label of node.documents) territoryByLabel[label] = (node.segmentIds && node.segmentIds[label]) || [];

    // Re-ask once if the response is unparseable or the match degenerates
    // (a bucket wins no territory in some doc), then accept the last good match.
    let questions = null, partition = null, unresolved = [], agreements = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      questionrState.callCount++;
      const text = await callOpenRouter(prompt, state.abortController.signal);
      const raw = (text || "").trim();
      const obj = parseModelJson(raw);
      if (!obj) { console.warn("Questionr split: unparseable. Raw (first 200):", raw.slice(0, 200)); continue; }
      if (obj.atomic) return [];  // model declines to divide — terminal leaf
      const parsed = parseQuoteSplit(obj);
      if (!parsed) { console.warn("Questionr split: no usable pair. Raw (first 200):", raw.slice(0, 200)); continue; }
      questions = parsed.questions;
      agreements = parsed.agreements;
      const m = matchQuotePartition(node, territoryByLabel, parsed.quoteBuckets);
      if (m) { partition = m.partition; unresolved = m.unresolved; break; }  // exact tiling when both buckets land
      if (!state.generating) break;
    }
    if (!partition) return [];

    // §3.2 escalation: a duplicate the deterministic tie-break could not settle
    // (more sub-questions claimed it than it has occurrences). Re-ask the SAME
    // round with ids injected at just those passages, echo-verified. Rare — never
    // fires when the model partitions cleanly; the tie-break carries the rest.
    if (unresolved.length && PF && state.generating) {
      try {
        const units = unresolved.map((u) => ({ id: `${u.label}:${u.id}`, text: u.text }));
        questionrState.callCount++;
        const fb = await PF.idInjectedFallback({
          questions, units, bucketKeys: ["a", "b"], temperature: 0,
          callModel: (p) => callOpenRouter(p, state.abortController.signal),
        });
        applyFallbackBindings(partition, fb.bindings);
        if (fb.dropped.length) console.warn("Questionr split: fallback left ambiguities unresolved (kept tie-break guess):", fb.dropped);
      } catch (e) {
        if (e.name === "AbortError") throw e;
        console.warn("Questionr split: id-injected fallback failed; keeping tie-break partition.", e.message);
      }
    }

    const subs = [
      { question: questions[0] || "(no question)", documents: node.documents.slice(), selections: {}, segmentIds: {} },
      { question: questions[1] || "(no question)", documents: node.documents.slice(), selections: {}, segmentIds: {} },
    ];
    // Attach the in-round signed agreement (normalized against the doc labels).
    if (agreements) {
      for (let i = 0; i < 2; i++) {
        const ag = normalizeAgreement(agreements[i], node.documents);
        if (ag) subs[i].agreement = ag;
      }
    }
    for (const label of node.documents) {
      const di = DOC_LABELS.indexOf(label);
      subs[0].segmentIds[label] = partition[label].a;
      subs[1].segmentIds[label] = partition[label].b;
      subs[0].selections[label] = questionrSegTextFor(di, partition[label].a);
      subs[1].selections[label] = questionrSegTextFor(di, partition[label].b);
    }
    // Shared constraint: each sub-question must own territory in every doc.
    if (subs.some((s) => node.documents.some((l) => !(s.segmentIds[l] || []).length))) return [];
    return subs;
  }

  // A node can be partitioned only if every participating doc still has at
  // least two segments to divide into two non-empty, shared sub-questions.
  function canSplitNode(node) {
    if (!node.segmentIds) return true;  // legacy / custom-quote nodes
    return node.documents.every((l) => ((node.segmentIds[l] || []).length) >= 2);
  }

  // Split every current leaf into two; a leaf that won't split (terminal
  // territory, or the model declines) is carried forward unchanged.
  async function questionrExpand(leaves, tier, newLevel) {
    const next = [];
    for (const leaf of leaves) {
      if (!state.generating) break;
      if (!canSplitNode(leaf)) { next.push(leaf); continue; }
      updateStatus(`Level ${newLevel} — partitioning…`, null, null);
      let subs = [];
      try {
        subs = await questionrSplit(leaf);
      } catch (e) {
        if (e.name === "AbortError") throw e;
        subs = [];
      }
      if (subs.length === 2) {
        for (const s of subs) next.push(addQuestionrNode({ parentId: leaf.id, tier, level: newLevel, ...s }));
      } else {
        next.push(leaf);
      }
    }
    return next;
  }

  function questionrAskChoice(level, canDeepen) {
    return new Promise((resolve) => {
      questionrState._choiceResolve = resolve;
      let bar = document.getElementById("questionr-choice-bar");
      if (!bar) {
        bar = document.createElement("div");
        bar.id = "questionr-choice-bar";
        bar.className = "questionr-choice-bar";
        $("vennr-layout").appendChild(bar);
      }
      bar.innerHTML = "";
      const msg = document.createElement("span");
      msg.className = "qc-prompt";
      msg.textContent = canDeepen
        ? `Level ${level} — would you prefer a more granular level of topical scoping?`
        : `Level ${level} (maximum) — lock in this scoping?`;
      const yes = document.createElement("button");
      yes.className = "qc-btn qc-yes";
      yes.textContent = "Yes — go deeper";
      yes.disabled = !canDeepen;
      const no = document.createElement("button");
      no.className = "qc-btn qc-no";
      no.textContent = "No — this level is right";
      const done = (val) => {
        questionrState._choiceResolve = null;
        bar.style.display = "none";
        resolve(val);
      };
      yes.addEventListener("click", () => done(true));
      no.addEventListener("click", () => done(false));
      bar.appendChild(msg);
      bar.appendChild(yes);
      bar.appendChild(no);
      bar.style.display = "flex";
    });
  }

  // ── Segment inventory (grounding-alignment-plan §4.3/§5) ──
  // Each doc's analysis surface is an ordered segment list: atomizr atoms when
  // chained, deterministic sentences otherwise. The root owns every segment;
  // each split partitions a node's segments between its two children, so a
  // node's territory is intrinsic to the tree (no global pending pool).
  function questionrBuildSegments() {
    questionrState.segments = questionrState.docs.map((d, i) => {
      const p = questionrState.prepInfo && questionrState.prepInfo[i];
      if (p && p.atoms && p.atoms.length) return p.atoms.map((a) => a.sentence);
      if (typeof PrepSegment !== "undefined") {
        const segs = PrepSegment.segment(d).map((s) => s.text);
        if (segs.length) return segs;
      }
      return [d];
    });
  }
  // Lock-in is now structural: a leaf's territory is intrinsic to the tree
  // (every node's segments partition its parent's), so "locking" a level just
  // marks those leaves final — no text redaction, no pending pool.
  function lockLeaves(leaves) {
    for (const leaf of leaves) leaf.locked = true;
  }

  function questionrFinishUI() {
    const nodeCount = Object.keys(questionrState.nodes).length;
    if (questionrState._endError) {
      updateStatus(questionrState._endError, null, null);
      questionrState._endError = null;
    } else if (nodeCount > 0) {
      const verb = questionrState.complete ? "Done" : "Stopped";
      updateStatus(`${verb} — ${nodeCount} question${nodeCount !== 1 ? "s" : ""} (${questionrState.callCount} model calls).`, null, null);
    } else {
      // Zero nodes and no error: a stopped/aborted run or a model that
      // declared exhaustion before any question. Never leave the stale
      // "Seeding…" status implying work is still happening.
      updateStatus(`Ended before any question was found (${questionrState.callCount} model call${questionrState.callCount !== 1 ? "s" : ""}) — run stopped or the model returned nothing usable. Check the browser console and retry.`, null, null);
    }
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.remove("stop-mode");
    $("generate-btn").classList.add("reset-mode");
    $("header-stop-btn").style.display = "none";
    const bar = document.getElementById("questionr-choice-bar");
    if (bar) bar.style.display = "none";
    if (nodeCount > 0) $("questionr-save-btn").style.display = "inline-block";
    appendQuestionrLevelPanels(document.getElementById("vennr-doc-panels"));
    renderQuestionrTree();
    updateHighlightVisibility();
    requestAnimationFrame(setupParallax);
  }

  async function startQuestionrGeneration() {
    dismissExampleBanner();
    const _ids = [];
    for (let i = 0; i < questionrState.docCount; i++) {
      const id = `questionr-input-${i}`; _ids.push(id);
      const has = ($(id) && $(id).value.trim()) || prepFiles.has(id);
      if (!has) { alert(`Please enter text or drop a PDF in Document ${DOC_LABELS[i]}.`); return; }
    }

    if (!readyToAsk()) return;

    questionrState.nodes = {};
    questionrState.nextId = 0;
    questionrState.tierRoots = [];
    questionrState.currentTier = -1;
    questionrState.sidebarChecked = new Set();
    questionrState.sidebarExpanded = new Set();
    questionrState.complete = false;
    questionrState.callCount = 0;
    questionrState._endError = null;
    state.generating = true;
    state.abortController = new AbortController();
    $("generate-btn-text").textContent = "Stop";
    $("generate-btn").classList.add("stop-mode");
    $("header-stop-btn").style.display = "inline-block";
    $("generation-status").style.display = "block";

    // Resolve each input box (dropped PDF or text) through the pre-process chain.
    const _pdocs = await prepDocsOrBail(_ids, "Questionr");
    if (!_pdocs) return;
    if (_pdocs.some((d) => !d.surface || !d.surface.trim())) { updateStatus("An input produced no usable text after pre-processing.", null, null); prepResetBtns("Questionr"); return; }
    prepApplyTo(questionrState, _pdocs);
    questionrBuildSegments();
    // The seed sees each document in full (one shared question covers the
    // whole of every doc); the recursion partitions it from there.
    questionrState.redactedDocs = [...questionrState.docs];
    try { localStorage.setItem("questionr-last-docs", JSON.stringify({ docCount: questionrState.docCount, docs: questionrState.docs })); } catch (e) { /* ignore */ }

    buildQuestionrLayout();

    try {
      // Single root: one overarching question shared by all N documents, whose
      // recursive binary partition is the whole output. The user paces the
      // depth; lock-in just marks the current leaves final (territory is
      // structural — no re-seed, no redaction).
      updateStatus("Seeding the overarching question…", null, null);
      const seed = await questionrSeed();
      if (state.generating && seed && seed.poorFit) {
        questionrState.complete = true;
        questionrState._endError = `No single question is shared by all ${questionrState.docCount} documents: ${seed.reason} Try a smaller or more related set of documents.`;
      } else if (state.generating && seed) {
        // The overarching question is addressed by every document in FULL, so
        // the root's territory is each doc's entire segment inventory and the
        // recursion partitions it down the tree.
        const parts = questionrState.docs.map((_, j) => DOC_LABELS[j]).slice(0, questionrState.docCount);
        const seedSelections = {};
        const seedSegmentIds = {};
        for (const l of parts) {
          const di = DOC_LABELS.indexOf(l);
          const allIds = (questionrState.segments[di] || []).map((_, j) => j);
          seedSegmentIds[l] = allIds;
          seedSelections[l] = questionrSegTextFor(di, allIds);
        }

        questionrState.currentTier = 0;
        const tier = 0;
        const root = addQuestionrNode({ parentId: null, tier, level: 0, question: seed.question, documents: parts, selections: seedSelections, segmentIds: seedSegmentIds });
        questionrState.tierRoots = [root.id];

        // Show the overarching question right away, then split it — so the
        // wait for the two sub-questions reads as progress, not a hang.
        questionrState.sidebarChecked = new Set([root.id]);
        renderQuestionrTree();
        updateStatus("Found the overarching question; generating its two sub-questions…", null, null);

        // Level 1 = first partition of the root into two.
        let leaves = await questionrExpand([root], tier, 1);
        let level = (leaves.length > 1 || leaves[0] !== root) ? 1 : 0;
        questionrState.sidebarChecked = new Set(leaves.map((n) => n.id));
        renderQuestionrTree();

        while (state.generating) {
          const covered = leaves.reduce((s, n) => s + n.coverage, 0);
          updateStatus(`Level ${level} — ${leaves.length} question${leaves.length !== 1 ? "s" : ""}, ~${Math.round(covered)}% covered. Awaiting your choice…`, null, null);
          const canDeepen = level < QUESTIONR_MAX_LEVEL && leaves.some((n) => canSplitNode(n));
          // Auto scoping: recurse without asking until no leaf can be
          // partitioned further or the level cap is hit.
          const autoScope = $("questionr-scope-select") && $("questionr-scope-select").value === "auto";
          const deeper = canDeepen && (autoScope || await questionrAskChoice(Math.max(level, 1), canDeepen));
          if (!state.generating) break;
          if (!canDeepen) { lockLeaves(leaves); renderQuestionrTree(); break; }
          if (deeper === null) break;  // user dismissed the choice bar
          if (deeper) {
            const expanded = await questionrExpand(leaves, tier, level + 1);
            if (!state.generating) break;
            const progressed = expanded.length !== leaves.length;
            leaves = expanded;
            level++;
            questionrState.sidebarChecked = new Set(leaves.map((n) => n.id));
            renderQuestionrTree();
            if (!progressed) { lockLeaves(leaves); renderQuestionrTree(); break; }
          } else {
            lockLeaves(leaves);
            renderQuestionrTree();
            break;
          }
        }
        questionrState.complete = true;
      } else if (state.generating && !seed) {
        questionrState.complete = true;
      }
    } catch (e) {
      if (e.name !== "AbortError") questionrState._endError = `Error: ${e.message}`;
    }

    state.generating = false;
    questionrFinishUI();
  }

  function resetQuestionrView() {
    if (_parallaxCleanup) { _parallaxCleanup(); _parallaxCleanup = null; }
    dismissExampleBanner();
    questionrState.docs = [];
    questionrState.redactedDocs = [];
    questionrState.nodes = {};
    questionrState.nextId = 0;
    questionrState.tierRoots = [];
    questionrState.currentTier = -1;
    questionrState.sidebarChecked = new Set();
    questionrState.sidebarExpanded = new Set();
    questionrState.complete = false;
    questionrState.callCount = 0;
    const bar = document.getElementById("questionr-choice-bar");
    if (bar) bar.remove();
    cleanupVennrSidebar();
    $("vennr-layout").style.display = "none";
    $("vennr-layout").innerHTML = "";
    $("doc-panels").style.display = "";
    renderQuestionrPanels(questionrState.docCount);
    $("prep-group").style.display = "";
    $("generation-status").style.display = "none";
    $("load-last-btn").style.display = localStorage.getItem("questionr-last-docs") ? "inline-block" : "none";
    $("questionr-save-btn").style.display = "none";
    const btn = $("generate-btn");
    btn.classList.remove("reset-mode", "stop-mode");
    $("generate-btn-text").textContent = "Questionr";
  }

  function saveQuestionrFile() {
    const _prep = prepSaveBlock(questionrState);
    const data = {
      version: 5,
      format: "questionr",
      metadata: {
        createdAt: new Date().toISOString(),
        model: modelName() || "unknown",
        docCount: questionrState.docCount,
        tierCount: questionrState.tierRoots.length,
        nodeCount: Object.keys(questionrState.nodes).length,
        callCount: questionrState.callCount,
        complete: questionrState.complete,
      },
      // The ordered segment inventory each node's segmentIds index into, so a
      // v5 file is self-describing (no Intl.Segmenter recompute on load).
      segments: questionrState.segments || null,
      settings: {
        seedTemplate: questionrState.seedTemplate || DEFAULT_QUESTIONR_SEED_PROMPT,
        recursionTemplate: questionrState.recursionTemplate || DEFAULT_QUESTIONR_RECURSION_PROMPT,
        temperature: state.temperature,
        responseFormat: state.responseFormat,
        webGrounding: state.webGrounding,
      },
      // documents always hold the GROUNDING text (the user's input surface);
      // when a prep chain ran, the analysis surface + atom tables live in
      // `preprocess` so the file stays replayable and traceable.
      documents: questionrState.docs.map((_, i) => ({
        label: DOC_LABELS[i],
        text: displayDoc(questionrState, i),
      })),
      ...(_prep ? { preprocess: _prep } : {}),
      tierRoots: questionrState.tierRoots,
      nodes: questionrState.nodes,
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `questionr-${Date.now()}.questionr`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function rebuildQuestionrView() {
    buildQuestionrLayout();
    renderQuestionrTree();

    const tiers = questionrState.tierRoots.length;
    const nodeCount = Object.keys(questionrState.nodes).length;
    updateStatus(`${nodeCount} question${nodeCount !== 1 ? "s" : ""} across ${tiers} tier${tiers !== 1 ? "s" : ""}.`, null, null);
    $("generation-status").style.display = "";
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.add("reset-mode");
    $("questionr-save-btn").style.display = "inline-block";
    requestAnimationFrame(setupParallax);
  }

  function loadQuestionrData(data, statusMsg) {
    questionrState.docCount = data.documents.length;
    questionrState.docs = data.documents.map(d => d.text);
    questionrState.redactedDocs = [...questionrState.docs];
    prepLoadApply(questionrState, data);
    questionrState.segments = data.segments || null;
    questionrState.nodes = data.nodes || {};
    questionrState.tierRoots = (data.tierRoots || []).map(Number);
    questionrState.nextId = Object.keys(questionrState.nodes).reduce((m, k) => Math.max(m, Number(k) + 1), 0);
    questionrState.currentTier = questionrState.tierRoots.length - 1;
    questionrState.sidebarChecked = new Set();
    questionrState.sidebarExpanded = new Set(questionrState.tierRoots);
    questionrState.complete = !!(data.metadata && data.metadata.complete);
    questionrState.callCount = (data.metadata && data.metadata.callCount) || 0;

    if (data.settings) {
      if (data.settings.seedTemplate) {
        questionrState.seedTemplate = (data.settings.seedTemplate === DEFAULT_QUESTIONR_SEED_PROMPT) ? "" : data.settings.seedTemplate;
      }
      if (data.settings.recursionTemplate) {
        questionrState.recursionTemplate = (data.settings.recursionTemplate === DEFAULT_QUESTIONR_RECURSION_PROMPT) ? "" : data.settings.recursionTemplate;
      }
      // Do NOT sync global temperature from a loaded file. Temperature is a
      // global sampling preference (default 0); a viewed/continued artifact's
      // historical generation temp shouldn't silently override it. (The
      // auto-loaded default example carries temp 1 — this kept resetting the
      // user's default.) Named presets still set temperature — that's explicit.
      if (data.settings.responseFormat) state.responseFormat = data.settings.responseFormat;
      if (data.settings.webGrounding != null) state.webGrounding = data.settings.webGrounding;
      saveState();
    }

    const nSelect = $("questionr-n-select");
    if (nSelect) nSelect.value = String(questionrState.docCount);

    switchMode("questionr");

    for (let i = 0; i < questionrState.docCount; i++) {
      const textarea = $(`questionr-input-${i}`);
      if (textarea) textarea.value = displayDoc(questionrState, i);
    }

    // Default visibility: the leaf questions (deepest in each branch).
    for (const k of Object.keys(questionrState.nodes)) {
      const node = questionrState.nodes[k];
      if (!node.children || node.children.length === 0) questionrState.sidebarChecked.add(Number(k));
    }

    buildQuestionrLayout();
    renderQuestionrTree();

    const nodeCount = Object.keys(questionrState.nodes).length;
    updateStatus(statusMsg || `Loaded ${nodeCount} question${nodeCount !== 1 ? "s" : ""} from file.`, null, null);
    $("generation-status").style.display = "";
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.add("reset-mode");
    $("questionr-save-btn").style.display = "inline-block";
    requestAnimationFrame(setupParallax);
  }

  function loadQuestionrFile(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      let data;
      try {
        data = JSON.parse(e.target.result);
      } catch (err) {
        alert("Invalid file: could not parse JSON.");
        return;
      }
      if (data.format !== "questionr" || !data.documents) {
        alert("Invalid .questionr file: missing required fields.");
        return;
      }
      if (!(data.version >= 2 && data.version <= 5) || !data.nodes) {
        alert("This .questionr file predates the interactive questionr and can't be loaded. Re-generate to produce a current file.");
        return;
      }
      dismissExampleBanner();
      loadQuestionrData(data);
    };
    reader.readAsText(file);
  }

  // ═════════════════════════════════════════════════════════════════════
  // CONTRASTR MODE
  // ═════════════════════════════════════════════════════════════════════

  function buildContrastrPrompt(redactedDocs) {
    const docSections = redactedDocs.map((doc, i) =>
      `## Document ${DOC_LABELS[i]}\n\`\`\`\n${doc}\n\`\`\``
    ).join("\n\n");
    const template = contrastrState.promptTemplate || DEFAULT_CONTRASTR_PROMPT;
    return template.replace(/\{\{docSections\}\}/g, docSections);
  }

  function buildContrastrLayout() {
    $("doc-panels").style.display = "none";
    const layout = $("vennr-layout");
    layout.style.display = "flex";
    layout.innerHTML = "";

    cleanupVennrSidebar();
    document.body.classList.add("vennr-active");

    // Reuse vennr sidebar building — identical structure
    const sidebar = document.createElement("div");
    sidebar.id = "vennr-sidebar";
    sidebar.className = "vennr-sidebar";

    const sidebarHeader = document.createElement("div");
    sidebarHeader.className = "vennr-sidebar-header";
    const sidebarTitle = document.createElement("span");
    sidebarTitle.className = "vennr-sidebar-title";
    sidebarTitle.textContent = "Contrastrs";
    const sidebarToggle = document.createElement("button");
    sidebarToggle.className = "vennr-sidebar-toggle";
    sidebarToggle.title = "Toggle sidebar";
    sidebarToggle.textContent = "◀";
    let _sidebarExpandedWidth = 280;
    sidebarToggle.addEventListener("click", () => {
      const collapsed = sidebar.classList.toggle("collapsed");
      sidebarToggle.textContent = collapsed ? "▶" : "◀";
      if (collapsed) {
        _sidebarExpandedWidth = parseInt(sidebar.style.width) || 280;
      }
      const w = collapsed ? 36 : _sidebarExpandedWidth;
      sidebar.style.width = w + "px";
      setSidebarMargin(w);
    });
    sidebarHeader.appendChild(sidebarTitle);
    sidebarHeader.appendChild(sidebarToggle);
    sidebar.appendChild(sidebarHeader);

    const sidebarContent = document.createElement("div");
    sidebarContent.className = "vennr-sidebar-content";
    sidebarContent.id = "vennr-sidebar-content";
    sidebar.appendChild(sidebarContent);

    const resizeHandle = document.createElement("div");
    resizeHandle.className = "vennr-sidebar-resize";
    sidebar.appendChild(resizeHandle);

    resizeHandle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      resizeHandle.classList.add("dragging");
      sidebar.style.transition = "none";
      const onMove = (ev) => {
        const w = Math.max(140, Math.min(600, ev.clientX));
        sidebar.style.width = w + "px";
        setSidebarMargin(w);
      };
      const onUp = () => {
        resizeHandle.classList.remove("dragging");
        sidebar.style.transition = "";
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        const w = parseInt(sidebar.style.width);
        if (w > 80) {
          _sidebarExpandedWidth = w;
          sidebar.classList.remove("collapsed");
          sidebarToggle.textContent = "◀";
        }
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });

    document.body.appendChild(sidebar);
    setSidebarMargin(280);
    foldSidebarOnPhone();

    const panelsContainer = document.createElement("div");
    panelsContainer.id = "vennr-doc-panels";
    panelsContainer.className = "vennr-doc-panels";

    for (let i = 0; i < 2; i++) {
      const label = DOC_LABELS[i];
      const panel = document.createElement("div");
      panel.className = "vennr-doc-panel";
      panel.innerHTML = `
        <div class="panel-header"><span class="panel-label">Document ${label}</span>${panelCopyBtnHTML()}</div>
        <div class="doc-rendered" tabindex="0" role="region" aria-label="Text" id="vennr-doc-${i}" style="display:block">${renderMarkdown(displayDoc(contrastrState, i))}</div>
        <div class="not-reported-section" id="not-reported-${i}" style="display:none">
          <h3 class="not-reported-heading">Not Reported</h3>
          <div class="not-reported-content" id="not-reported-content-${i}"></div>
        </div>
      `;
      wirePanelCopy(panel, contrastrState.docs[i]);
      panelsContainer.appendChild(panel);
    }
    appendPrepStack(contrastrState, panelsContainer);
    layout.appendChild(panelsContainer);
  }

  // ── "Not described" prefix helpers ──────────────────────────────────

  const NOT_DESCRIBED_PREFIX = "Not described: ";

  /**
   * Check if a selection string has the "Not described: " prefix.
   * Returns { isNotDescribed: true, text: "..." } or { isNotDescribed: false, text: original }.
   */
  function parseNotDescribed(sel) {
    if (typeof sel === "string" && sel.startsWith(NOT_DESCRIBED_PREFIX)) {
      return { isNotDescribed: true, text: sel.slice(NOT_DESCRIBED_PREFIX.length) };
    }
    return { isNotDescribed: false, text: sel };
  }

  /**
   * For backward compat: given a result with empty selections on one side,
   * synthesize "Not described: ..." entries from the other side's selections.
   * Mutates result.selections in place.
   */
  function synthesizeNotDescribed(result) {
    for (const [lowerLabel, higherLabel] of [["A", "B"], ["B", "A"]]) {
      const lowerSegs = toArray(result.selections[lowerLabel] || []);
      const higherSegs = toArray(result.selections[higherLabel] || []);
      // If lower side is empty and higher side has content, synthesize
      if (lowerSegs.length === 0 && higherSegs.length > 0) {
        result.selections[lowerLabel] = higherSegs.map(s => NOT_DESCRIBED_PREFIX + s);
      }
    }
  }

  /**
   * Append a "Not described" item to the Not Reported section of a doc panel.
   * The text is from the OTHER document and gets highlighted with the contrast color.
   */
  function addNotReportedItem(docIndex, text, resultId, color) {
    const section = document.getElementById(`not-reported-${docIndex}`);
    const content = document.getElementById(`not-reported-content-${docIndex}`);
    if (!section || !content) return;

    section.style.display = "block";

    const item = document.createElement("div");
    item.className = "not-reported-item";
    item.innerHTML = renderMarkdown(text);

    // Wrap all text nodes in highlight marks (same class as wrapRangeSegmented)
    const ranges = findTextRanges(item, text);
    for (const range of ranges) {
      wrapRangeSegmented(range, resultId, color);
    }
    // If findTextRanges missed (e.g. markdown rendering changed it), wrap the whole thing
    if (ranges.length === 0) {
      const mark = document.createElement("mark");
      mark.className = "hilink-mark";
      mark.dataset.hilinkId = resultId;
      mark.style.backgroundColor = color;
      mark.innerHTML = item.innerHTML;
      item.innerHTML = "";
      item.appendChild(mark);
    }

    content.appendChild(item);
  }

  function addContrastrResult(result) {
    const color = colorForHilink(result.id);
    // Apply highlights for both docs (A and B selections)
    for (const docLabel of ["A", "B"]) {
      const docIndex = DOC_LABELS.indexOf(docLabel);
      const el = document.getElementById(`vennr-doc-${docIndex}`);
      if (!el) continue;
      const rawSegs = toArray(result.selections[docLabel] || []);
      const normalSegs = [];
      for (const seg of rawSegs) {
        const parsed = parseNotDescribed(seg);
        if (parsed.isNotDescribed) {
          // This text is from the OTHER document — add to "Not Reported" section
          addNotReportedItem(docIndex, parsed.text, result.id, color);
          continue;
        }
        normalSegs.push(seg);
      }
      for (const seg of prepSegs(contrastrState, docIndex, normalSegs)) {
        const ranges = findTextRanges(el, seg);
        if (ranges.length === 0) {
          console.warn(`Highlight miss: doc ${docLabel}, id ${result.id}, query: "${seg.slice(0, 80)}..."`);
        }
        for (const range of ranges) {
          wrapRangeSegmented(range, result.id, color);
        }
      }
      applyStackHighlightsFor(contrastrState, docIndex, normalSegs, result.id, color);
    }
    // Use the contrast text as the sidebar item label, with significance subtitle
    const sidebarResult = {
      id: result.id,
      groupKey: result.groupKey,
      description: result.contrast || "(no description)",
      significance: result.significance || "",
    };
    addSidebarItem(sidebarResult);
    updateHighlightVisibility();
  }

  async function startContrastrGeneration() {
    dismissExampleBanner();
    const hasA = !!($("doc1-input").value.trim() || prepFiles.has("doc1-input"));
    const hasB = !!($("doc2-input").value.trim() || prepFiles.has("doc2-input"));
    if (!hasA) { alert("Please enter text or drop a PDF in Document A."); return; }
    if (!hasB) { alert("Please enter text or drop a PDF in Document B."); return; }

    if (!readyToAsk()) return;

    contrastrState.results = [];
    contrastrState.sidebarChecked = new Set();
    contrastrState.sidebarExpanded = new Set();
    contrastrState.nextId = 0;
    contrastrState.complete = false;
    state.generating = true;
    state.abortController = new AbortController();
    $("generate-btn-text").textContent = "Stop";
    $("generate-btn").classList.add("stop-mode");
    $("header-stop-btn").style.display = "inline-block";
    $("generation-status").style.display = "block";

    // Resolve each input box (dropped PDF or text) through the pre-process chain.
    const _pdocs = await prepDocsOrBail(["doc1-input", "doc2-input"], "Contrastr");
    if (!_pdocs) return;
    if (_pdocs.some((d) => !d.surface || !d.surface.trim())) { updateStatus("An input produced no usable text after pre-processing.", null, null); prepResetBtns("Contrastr"); return; }
    prepApplyTo(contrastrState, _pdocs);
    pendingInit(contrastrState);
    try { localStorage.setItem("contrastr-last-docs", JSON.stringify({ docs: contrastrState.docs })); } catch (e) { /* ignore */ }

    const contrastrSelectVal = $("max-contrastrs-select").value;
    const autoContrastrMode = contrastrSelectVal === "auto";
    const maxContrastrs = autoContrastrMode ? autoCap(50) : parseInt(contrastrSelectVal, 10);

    buildContrastrLayout();

    let stopReason = "exhausted";
    let stopDetail = "";
    let round = 0;

    try {
      while (state.generating) {
        if (!pendingHasContent(contrastrState)) {
          stopReason = "fully-redacted";
          stopDetail = "All document text has been accounted for.";
          break;
        }

        round++;
        updateStatus(`Contrastr round ${round}...`, null, null);

        const prompt = buildContrastrPrompt(contrastrState.redactedDocs);
        const text = await callOpenRouter(prompt, state.abortController.signal);

        if (!text) {
          stopReason = "parse-error";
          stopDetail = "Model returned empty response.";
          break;
        }

        const raw = (text || "").trim();
        const obj = parseModelJson(raw);
        if (!obj) {
          stopReason = "parse-error";
          stopDetail = `Model returned invalid JSON. Raw (first 300 chars): ${raw.slice(0, 300)}`;
          break;
        }

        console.log("Contrastr round", round, "response:", obj);

        if (obj.exhausted) {
          stopReason = "exhausted";
          stopDetail = obj.reason || "No more contrastrs found.";
          break;
        }

        if (!obj.direction || !obj.selections) {
          stopReason = "parse-error";
          stopDetail = "Model response missing direction or selections.";
          break;
        }

        // Account via set-removal; record only if it consumes new text.
        // Termination by consumption: a contrast that accounts for nothing new
        // means the model has converged.
        const { consumed, result } = contrastrIngest(obj, contrastrState);
        if (consumed === 0) {
          stopReason = "no-progress";
          stopDetail = "Stopped — no new text was accounted for.";
          break;
        }

        addContrastrResult(result);
        selectOnlySidebarItem(result.id);
        updateStatus(
          autoContrastrMode ? `Contrastr round ${round}...` : `Contrastr ${round}/${maxContrastrs}...`,
          autoContrastrMode ? null : round,
          autoContrastrMode ? null : maxContrastrs
        );

        if (contrastrState.results.length >= maxContrastrs) {
          stopReason = "cap";
          stopDetail = `Reached cap of ${maxContrastrs}.`;
          break;
        }
      }
    } catch (e) {
      if (e.name === "AbortError") {
        stopReason = "stopped";
        stopDetail = "Stopped by user.";
      } else {
        stopReason = "error";
        stopDetail = e.message;
      }
    }

    state.generating = false;
    contrastrState.complete = (stopReason === "exhausted" || stopReason === "fully-redacted");
    const count = contrastrState.results.length;
    updateStatus(
      `Done — ${count} contrastr${count !== 1 ? "s" : ""}. ${stopDetail}`,
      null, null
    );
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.remove("stop-mode");
    $("generate-btn").classList.add("reset-mode");
    $("header-stop-btn").style.display = "none";
    if (contrastrState.results.length > 0) {
      $("contrastr-save-btn").style.display = "inline-block";
    }
    $("complete-contrastr-btn").style.display = contrastrState.complete ? "none" : "inline-block";
    requestAnimationFrame(setupParallax);
  }

  async function continueContrastrGeneration() {
    if (!readyToAsk()) return;

    state.generating = true;
    state.abortController = new AbortController();
    $("generate-btn-text").textContent = "Stop";
    $("generate-btn").classList.remove("reset-mode");
    $("generate-btn").classList.add("stop-mode");
    $("header-stop-btn").style.display = "inline-block";
    $("complete-contrastr-btn").style.display = "none";
    $("generation-status").style.display = "block";
    $("progress-fill").style.width = "0%";

    const contrastrSelectVal = $("max-contrastrs-select").value;
    const autoContrastrMode = contrastrSelectVal === "auto";
    const maxContrastrs = autoContrastrMode ? autoCap(50) : parseInt(contrastrSelectVal, 10);

    pendingReconstruct(contrastrState);

    let stopReason = "exhausted";
    let stopDetail = "";
    let round = contrastrState.results.length;

    try {
      while (state.generating) {
        if (!pendingHasContent(contrastrState)) {
          stopReason = "fully-redacted";
          stopDetail = "All document text has been accounted for.";
          break;
        }

        round++;
        updateStatus(
          autoContrastrMode ? `Contrastr round ${round}...` : `Contrastr ${round}/${maxContrastrs}...`,
          autoContrastrMode ? null : round,
          autoContrastrMode ? null : maxContrastrs
        );

        const prompt = buildContrastrPrompt(contrastrState.redactedDocs);
        const text = await callOpenRouter(prompt, state.abortController.signal);

        if (!text) {
          stopReason = "parse-error";
          stopDetail = "Model returned empty response.";
          break;
        }

        const raw = (text || "").trim();
        const obj = parseModelJson(raw);
        if (!obj) {
          stopReason = "parse-error";
          stopDetail = `Model returned invalid JSON. Raw (first 300 chars): ${raw.slice(0, 300)}`;
          break;
        }

        console.log("Contrastr continue round", round, "response:", obj);

        if (obj.exhausted) {
          stopReason = "exhausted";
          stopDetail = obj.reason || "No more contrastrs found.";
          break;
        }

        if (!obj.direction || !obj.selections) {
          stopReason = "parse-error";
          stopDetail = "Model response missing direction or selections.";
          break;
        }

        const { consumed, result } = contrastrIngest(obj, contrastrState);
        if (consumed === 0) {
          stopReason = "no-progress";
          stopDetail = "Stopped — no new text was accounted for.";
          break;
        }

        addContrastrResult(result);
        selectOnlySidebarItem(result.id);
        updateStatus(
          autoContrastrMode ? `Contrastr round ${round}...` : `Contrastr ${round}/${maxContrastrs}...`,
          autoContrastrMode ? null : round,
          autoContrastrMode ? null : maxContrastrs
        );

        if (contrastrState.results.length >= maxContrastrs) {
          stopReason = "cap";
          stopDetail = `Reached cap of ${maxContrastrs}.`;
          break;
        }
      }
    } catch (e) {
      if (e.name === "AbortError") {
        stopReason = "stopped";
        stopDetail = "Stopped by user.";
      } else {
        stopReason = "error";
        stopDetail = e.message;
      }
    }

    state.generating = false;
    contrastrState.complete = (stopReason === "exhausted" || stopReason === "fully-redacted");
    const count = contrastrState.results.length;
    updateStatus(
      `Done — ${count} contrastr${count !== 1 ? "s" : ""}. ${stopDetail}`,
      null, null
    );
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.remove("stop-mode");
    $("generate-btn").classList.add("reset-mode");
    $("header-stop-btn").style.display = "none";
    if (contrastrState.results.length > 0) {
      $("contrastr-save-btn").style.display = "inline-block";
    }
    $("complete-contrastr-btn").style.display = contrastrState.complete ? "none" : "inline-block";
    requestAnimationFrame(setupParallax);
  }

  function resetContrastrView() {
    if (_parallaxCleanup) { _parallaxCleanup(); _parallaxCleanup = null; }
    contrastrState.results = [];
    contrastrState.docs = [];
    contrastrState.redactedDocs = [];
    contrastrState.sidebarChecked = new Set();
    contrastrState.sidebarExpanded = new Set();
    contrastrState.nextId = 0;
    contrastrState.complete = false;
    cleanupVennrSidebar();
    $("vennr-layout").style.display = "none";
    $("vennr-layout").innerHTML = "";
    $("doc-panels").style.display = "";
    restoreHilinkPanels();
    $("prep-group").style.display = "";
    $("generation-status").style.display = "none";
    $("load-last-btn").style.display = localStorage.getItem("contrastr-last-docs") ? "inline-block" : "none";
    $("contrastr-save-btn").style.display = "none";
    $("complete-contrastr-btn").style.display = "none";
    dismissExampleBanner();
    const btn = $("generate-btn");
    btn.classList.remove("reset-mode", "stop-mode");
    $("generate-btn-text").textContent = "Contrastr";
  }

  // ── Worked examples ─────────────────────────────────────────────────
  //
  // Clicking an empty tab fills it with a finished example, so a visitor sees
  // what the tool makes before trying it. Your own work always wins: a tab that
  // holds results, or that you Reset or ran, does not get the example back
  // unless you ask for it. The files are written by scripts/build-examples.js.

  const EXAMPLES = {
    contrastr: {
      file: "default-example.contrastr?v=43",
      banner: "This example compares two poems by William Blake, The Lamb (1789) and The Tyger (1794). To draw a new set of contrasts from scratch, hit Reset.",
      load: (d) => loadContrastrData(d, "Worked example."),
      empty: () => !contrastrState.results.length,
      reset: () => resetContrastrView(),
    },
    vennr: {
      file: "examples/vennr.json?v=1",
      banner: "This example finds what three poems by William Blake share, The Lamb, The Tyger and The Fly, and what each says alone. To compare your own documents, hit Reset.",
      load: (d) => loadVennrData(d, "Worked example."),
      empty: () => !vennrState.results.length,
      reset: () => resetVennrView(),
    },
    questionr: {
      file: "examples/questionr.json?v=1",
      banner: "This example splits three poems by William Blake into the questions that all of them answer, from one broad question to four narrow ones. To question your own documents, hit Reset.",
      load: (d) => loadQuestionrData(d, "Worked example."),
      empty: () => !questionrState.tierRoots.length,
      reset: () => resetQuestionrView(),
    },
    treemappr: {
      file: "examples/questionr.json?v=1",
      banner: "This example maps the questionr example. Each tile is a question that three Blake poems answer, sized by how much of the text it covers, green where they agree and red where they differ. To map your own file, hit Reset.",
      load: (d) => { treemapprLoadData(d, null, "example"); updateStatus("Worked example.", null, null); },
      empty: () => !treemapprState.source,
      reset: () => resetTreemapprView(),
    },
    atomizr: {
      file: "examples/atomizr.json?v=1",
      banner: "This example breaks Lincoln’s Gettysburg Address (1863) into single statements, then sums them up in two shorter levels. To atomize your own document, hit Reset.",
      load: (d) => loadAtomizrData(d, "Worked example."),
      empty: () => !atomizrState.atoms.length,
      reset: () => resetAtomizrView(),
    },
    deheadr: {
      file: "examples/deheadr.json?v=1",
      banner: "This example takes a passage of Darwin’s On the Origin of Species (1859), laid out like a printed book, and strips the headings and page headers from the prose. To strip your own document, hit Reset.",
      load: (d) => loadDeheadrData(d, "Worked example."),
      empty: () => !deheadrState.complete,
      reset: () => resetDeheadrView(),
    },
    factcheckr: {
      file: "examples/factcheckr.json?v=1",
      banner: "This example checks a short biography of William Blake, written for this page with two mistakes planted in it. Click a red passage to see why it is wrong. To check your own document, hit Reset.",
      load: (d) => loadFactcheckrData(d),
      empty: () => !factcheckrState.complete,
      reset: () => resetFactcheckrView(),
    },
    dependr: {
      file: "examples/dependr.json?v=1",
      banner: "This example outlines the argument of the Declaration of Independence (1776). Each claim hangs under the claim it depends on most. To outline your own document, hit Reset.",
      load: (d) => loadDependrData(d),
      empty: () => !dependrState.complete && !dependrState.substrateReady,
      reset: () => resetDependrView(),
    },
    transformr: {
      file: "examples/transformr.json?v=1",
      banner: "In this example a small language model reads Blake’s The Tyger. It knows the poem, so most words fade. Three words were swapped, and those stand out. Hover over a word to see what the model expected. To score your own text, hit Reset.",
      load: (d) => loadTransformrData(d),
      empty: () => !transformrState.complete,
      reset: () => resetTransformrView(),
    },
    cleanr: {
      file: "examples/cleanr.json?v=1",
      banner: "This example cleans two printed pages about William Blake, written for this page. Page headers and line breaks go, and each reference is matched to the sentence that cites it. Tick a reference to follow it. To clean your own PDF or text, hit Reset.",
      load: (d) => loadCleanrData(d),
      empty: () => !cleanrState.complete,
      reset: () => resetCleanrView(),
    },
    hilink: {
      file: "examples/hilink.json?v=1",
      banner: "This example links passages of two poems by William Blake, The Lamb and The Tyger. Click a row to switch its highlight off or on, and double-click a highlight to read the link. To link your own documents, hit Reset.",
      load: (d) => loadHilinkData(d),
      empty: () => !state.generating && $("hilinks-section").style.display === "none",
      reset: () => resetToEditView(),
    },
  };

  const exampleShown = new Set();      // tabs that hold their example now
  const exampleDismissed = new Set();  // tabs where the visitor chose their own work

  // A new example stays at the top of the page, where it says what it is, until the visitor does something.
  let exampleJustOpened = false;
  for (const type of ["pointerdown", "keydown", "wheel"]) {
    document.addEventListener(type, () => { exampleJustOpened = false; }, { capture: true, passive: true });
  }

  function inputsHaveText() {
    if (!$("doc-panels").offsetParent) return false;   // hidden panels hold another tab's text
    return [...document.querySelectorAll("#doc-panels textarea.doc-input")].some((t) => t.value.trim());
  }

  async function showExample(mode) {
    const ex = EXAMPLES[mode];
    const wanted = () => state.mode === mode && !state.generating && !exampleDismissed.has(mode) &&
      ex.empty() && !inputsHaveText();
    if (!ex || !wanted()) return;
    try {
      ex.data = ex.data || fetch(ex.file).then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      });
      const data = structuredClone(await ex.data);
      if (!wanted()) return;          // moved on, or started typing, meanwhile
      delete data.settings;           // an example must not change the visitor's own settings
      exampleShown.add(mode);
      exampleJustOpened = true;
      ex.load(data);
      showExampleBanner(mode);
      window.scrollTo(0, 0);
    } catch (e) {
      ex.data = null;
      exampleShown.delete(mode);
      console.warn(`Could not load the ${mode} example:`, e);
    }
  }

  // Go to a tab to put text in it: an example that sits there makes room.
  function openForInput(mode) {
    switchMode(mode);
    if (!exampleShown.has(mode)) return;
    dismissExampleBanner();
    EXAMPLES[mode].reset();
  }

  function exampleBannerEl() {
    let banner = document.getElementById("example-banner");
    if (!banner) {
      banner = document.createElement("div");
      banner.id = "example-banner";
      banner.className = "example-banner";
      document.querySelector("main").prepend(banner);
    }
    banner.style.display = "";
    return banner;
  }

  function showExampleBanner(mode) {
    // On a touch screen the same steps are taps.
    const words = EXAMPLES[mode].banner;
    exampleBannerEl().textContent = matchMedia("(hover: none) and (pointer: coarse)").matches
      ? words.replace("Click a row", "Tap a row").replace("double-click a", "double-tap a").replace("Hover over a", "Tap a")
      : words;
  }

  // After a Reset, a way back to the example.
  function offerExample(mode) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "Show the worked example";
    btn.addEventListener("click", () => {
      exampleDismissed.delete(mode);
      document.querySelectorAll("#doc-panels textarea.doc-input").forEach((t) => { t.value = ""; });
      showExample(mode);
    });
    exampleBannerEl().replaceChildren(btn);
  }

  function hideExampleBanner() {
    const banner = document.getElementById("example-banner");
    if (banner) banner.style.display = "none";
  }

  // The current tab now belongs to the visitor.
  function dismissExampleBanner() {
    exampleShown.delete(state.mode);
    exampleDismissed.add(state.mode);
    hideExampleBanner();
  }

  // ── Tab order ───────────────────────────────────────────────────────

  async function applyTabOrder() {
    const strip = $("mode-switcher");
    let order = null;
    try {
      const res = await fetch(
        `https://firestore.googleapis.com/v1/projects/${FIREBASE_CONFIG.projectId}/databases/(default)/documents/site/tabs`,
        { signal: AbortSignal.timeout(1500) });
      if (res.ok) order = TabOrder.orderFromReply(await res.json());
      if (order) localStorage.setItem("hilink-tab-order", JSON.stringify(order));
    } catch (e) { /* use the order from the last visit */ }
    if (!order) {
      try { order = JSON.parse(localStorage.getItem("hilink-tab-order")); } catch (e) { /* none saved */ }
    }
    order = TabOrder.cleanOrder(order);
    for (const tab of order) strip.appendChild($(`mode-${tab}`));
    state.mode = order[0];
  }

  function recordTabUse(tab) {
    fetch("/api/tabs/use", {
      method: "POST", keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tab }),
    }).catch(() => { /* the order can wait */ });
  }

  function onTabClick(tab) {
    recordTabUse(tab);
    if (tab === state.mode && inputsHaveText()) return;  // a second click must not clear typed text
    switchMode(tab);
    showExample(tab);
  }

  // ── Contrastr .contrastr file save/load ───────────────────────────────

  function saveContrastrFile() {
    const _prep = prepSaveBlock(contrastrState);
    const data = {
      version: 3,
      format: "contrastr",
      metadata: {
        createdAt: new Date().toISOString(),
        model: modelName() || "unknown",
        resultCount: contrastrState.results.length,
        complete: contrastrState.complete,
      },
      settings: {
        promptTemplate: contrastrState.promptTemplate || DEFAULT_CONTRASTR_PROMPT,
        temperature: state.temperature,
        responseFormat: state.responseFormat,
        webGrounding: state.webGrounding,
      },
      documents: contrastrState.docs.map((_, i) => ({
        label: DOC_LABELS[i],
        text: displayDoc(contrastrState, i),
      })),
      ...(_prep ? { preprocess: _prep } : {}),
      results: contrastrState.results,
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `contrastr-${Date.now()}.contrastr`;
    a.click();
    URL.revokeObjectURL(url);
  }

  /**
   * Rebuild the contrastr results view from existing state (e.g. after mode switch).
   * Does not reset state — just rebuilds the DOM from contrastrState.
   */
  function rebuildContrastrView() {
    // Save checked/expanded state before replay (addSidebarItem overwrites sidebarChecked)
    const savedChecked = new Set(contrastrState.sidebarChecked);
    const savedExpanded = new Set(contrastrState.sidebarExpanded);

    buildContrastrLayout();

    // Replay highlights from existing results
    for (const result of contrastrState.results) {
      addContrastrResult(result);
    }

    // Restore saved state
    contrastrState.sidebarChecked = savedChecked;
    contrastrState.sidebarExpanded = savedExpanded;
    const sidebar = $("vennr-sidebar-content");
    if (sidebar) {
      for (const cb of sidebar.querySelectorAll(".vennr-item-checkbox")) {
        cb.checked = contrastrState.sidebarChecked.has(parseInt(cb.dataset.resultId));
      }
      for (const folder of sidebar.querySelectorAll(".vennr-folder")) {
        const key = folder.dataset.groupKey;
        const items = folder.querySelector(".vennr-folder-items");
        const caret = folder.querySelector(".vennr-folder-caret"), open = contrastrState.sidebarExpanded.has(key);
        if (caret) { caret.classList.toggle("expanded", open); caret.setAttribute("aria-expanded", open); }
        if (open) {
          folder.classList.add("expanded");
          if (items) items.style.display = "";
        } else {
          folder.classList.remove("expanded");
          if (items) items.style.display = "none";
        }
        updateFolderCheckboxState(folder);
      }
    }
    updateHighlightVisibility();

    const count = contrastrState.results.length;
    updateStatus(`${count} contrastr${count !== 1 ? "s" : ""}.`, null, null);
    $("generation-status").style.display = "";
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.add("reset-mode");
    $("contrastr-save-btn").style.display = "inline-block";
    $("contrastr-load-btn").style.display = "inline-block";
    $("complete-contrastr-btn").style.display = contrastrState.complete ? "none" : "inline-block";
  }

  /**
   * Load a parsed contrastr data object into the UI.
   * Used by both file loading and the default example on init.
   */
  function loadContrastrData(data, statusMsg) {
    contrastrState.docs = data.documents.map(d => d.text);
    contrastrState.redactedDocs = [...contrastrState.docs];
    prepLoadApply(contrastrState, data);
    contrastrState.results = [];
    contrastrState.sidebarChecked = new Set();
    contrastrState.sidebarExpanded = new Set();
    contrastrState.nextId = 0;
    contrastrState.complete = !!(data.metadata && data.metadata.complete);

    // Restore settings from file (prompt template + API settings)
    if (data.settings) {
      if (data.settings.promptTemplate) {
        contrastrState.promptTemplate = (data.settings.promptTemplate === DEFAULT_CONTRASTR_PROMPT) ? "" : data.settings.promptTemplate;
      }
      // Do NOT sync global temperature from a loaded file. Temperature is a
      // global sampling preference (default 0); a viewed/continued artifact's
      // historical generation temp shouldn't silently override it. (The
      // auto-loaded default example carries temp 1 — this kept resetting the
      // user's default.) Named presets still set temperature — that's explicit.
      if (data.settings.responseFormat) state.responseFormat = data.settings.responseFormat;
      if (data.settings.webGrounding != null) state.webGrounding = data.settings.webGrounding;
      saveState();
    }

    switchMode("contrastr");

    // Populate the textareas with the grounding text (the user's input)
    $("doc1-input").value = displayDoc(contrastrState, 0) || "";
    $("doc2-input").value = displayDoc(contrastrState, 1) || "";

    buildContrastrLayout();

    // Replay results (account via set-removal)
    pendingInit(contrastrState);
    for (const result of data.results) {
      const id = contrastrState.nextId++;
      const loaded = {
        id,
        direction: result.direction,
        groupKey: result.groupKey || result.direction,
        selections: { ...result.selections },
        contrast: result.contrast || result.upread || "(no description)",
        significance: result.significance || result.clinicalSignificance || "",
      };
      // Backward compat: synthesize "Not described:" for old files with empty arrays
      synthesizeNotDescribed(loaded);
      contrastrState.results.push(loaded);

      for (const docLabel of ["A", "B"]) {
        const docIndex = DOC_LABELS.indexOf(docLabel);
        const segs = toArray(loaded.selections[docLabel] || [])
          .filter(s => !s.startsWith(NOT_DESCRIBED_PREFIX));
        if (segs.length > 0 && docIndex !== -1) {
          applyRedaction(docIndex, segs, contrastrState);
        }
      }

      addContrastrResult(loaded);
    }

    const count = contrastrState.results.length;
    updateStatus(statusMsg || `Loaded ${count} contrastr${count !== 1 ? "s" : ""} from file.`, null, null);
    $("generation-status").style.display = "";
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.add("reset-mode");
    $("contrastr-save-btn").style.display = "inline-block";
    $("complete-contrastr-btn").style.display = contrastrState.complete ? "none" : "inline-block";

    // Default view: only contrast #1 checked, only its folder expanded
    if (contrastrState.results.length > 0) {
      const firstResult = contrastrState.results[0];
      // Uncheck all, then check only the first
      contrastrState.sidebarChecked.clear();
      contrastrState.sidebarChecked.add(firstResult.id);
      const sidebar = $("vennr-sidebar-content");
      if (sidebar) {
        // Update all item checkboxes
        const itemCbs = sidebar.querySelectorAll(".vennr-item-checkbox");
        for (const cb of itemCbs) {
          cb.checked = parseInt(cb.dataset.resultId) === firstResult.id;
        }
        // Collapse all folders, expand only the one with the first result
        const folders = sidebar.querySelectorAll(".vennr-folder");
        contrastrState.sidebarExpanded.clear();
        for (const folder of folders) {
          const gk = folder.dataset.groupKey;
          const caret = folder.querySelector(".vennr-folder-caret");
          const items = folder.querySelector(".vennr-folder-items");
          if (gk === firstResult.groupKey) {
            contrastrState.sidebarExpanded.add(gk);
            if (caret) { caret.classList.add("expanded"); caret.setAttribute("aria-expanded", "true"); }
            if (items) items.style.display = "";
          } else {
            if (caret) { caret.classList.remove("expanded"); caret.setAttribute("aria-expanded", "false"); }
            if (items) items.style.display = "none";
          }
          updateFolderCheckboxState(folder);
        }
      }
      updateHighlightVisibility();
    }

    requestAnimationFrame(setupParallax);
  }

  function loadContrastrFile(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      let data;
      try {
        data = JSON.parse(e.target.result);
      } catch (err) {
        alert("Invalid file: could not parse JSON.");
        return;
      }
      if (data.format !== "contrastr" || !data.documents || !data.results) {
        alert("Invalid .contrastr file: missing required fields.");
        return;
      }
      dismissExampleBanner();
      loadContrastrData(data);
    };
    reader.readAsText(file);
  }

  // ═════════════════════════════════════════════════════════════════════
  // ATOMIZR MODE (Layer 1 of the two-layer pipeline)
  // ═════════════════════════════════════════════════════════════════════

  // Single full-width input panel (one document box, unlike contrastr's two).
  function renderAtomizrInput() {
    const container = $("doc-panels");
    container.style.gridTemplateColumns = "1fr";
    container.innerHTML = `
      <div class="doc-panel" id="atomizr-panel">
        <div class="panel-header"><span class="panel-label">Document</span></div>
        <textarea id="atomizr-doc-input" class="doc-input" placeholder="Enter or paste markdown…" spellcheck="false"></textarea>
        <div id="atomizr-doc-rendered" class="doc-rendered" tabindex="0" role="region" aria-label="Text" style="display:none"></div>
      </div>
    `;
  }

  // Build the atomizr layout: fixed "Atoms" sidebar + two panels
  // (Document A — original, Document B — atomized), mirroring contrastr's
  // shell so the parallax/visibility machinery applies unchanged.
  function buildAtomizrLayout() {
    $("doc-panels").style.display = "none";
    const layout = $("vennr-layout");
    layout.style.display = "flex";
    layout.innerHTML = "";

    cleanupVennrSidebar();
    document.body.classList.add("vennr-active");

    const sidebar = document.createElement("div");
    sidebar.id = "vennr-sidebar";
    sidebar.className = "vennr-sidebar";

    const sidebarHeader = document.createElement("div");
    sidebarHeader.className = "vennr-sidebar-header";
    const sidebarTitle = document.createElement("span");
    sidebarTitle.className = "vennr-sidebar-title";
    sidebarTitle.textContent = "Atoms";
    const sidebarToggle = document.createElement("button");
    sidebarToggle.className = "vennr-sidebar-toggle";
    sidebarToggle.title = "Toggle sidebar";
    sidebarToggle.textContent = "◀";
    let _sidebarExpandedWidth = 280;
    sidebarToggle.addEventListener("click", () => {
      const collapsed = sidebar.classList.toggle("collapsed");
      sidebarToggle.textContent = collapsed ? "▶" : "◀";
      if (collapsed) _sidebarExpandedWidth = parseInt(sidebar.style.width) || 280;
      const w = collapsed ? 36 : _sidebarExpandedWidth;
      sidebar.style.width = w + "px";
      setSidebarMargin(w);
    });
    sidebarHeader.appendChild(sidebarTitle);
    sidebarHeader.appendChild(sidebarToggle);
    sidebar.appendChild(sidebarHeader);

    const sidebarContent = document.createElement("div");
    sidebarContent.className = "vennr-sidebar-content";
    sidebarContent.id = "vennr-sidebar-content";
    sidebar.appendChild(sidebarContent);

    const resizeHandle = document.createElement("div");
    resizeHandle.className = "vennr-sidebar-resize";
    sidebar.appendChild(resizeHandle);
    resizeHandle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      resizeHandle.classList.add("dragging");
      sidebar.style.transition = "none";
      const onMove = (ev) => {
        const w = Math.max(140, Math.min(600, ev.clientX));
        sidebar.style.width = w + "px";
        setSidebarMargin(w);
      };
      const onUp = () => {
        resizeHandle.classList.remove("dragging");
        sidebar.style.transition = "";
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        const w = parseInt(sidebar.style.width);
        if (w > 80) {
          _sidebarExpandedWidth = w;
          sidebar.classList.remove("collapsed");
          sidebarToggle.textContent = "◀";
        }
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });

    document.body.appendChild(sidebar);
    setSidebarMargin(280);
    foldSidebarOnPhone();

    const panelsContainer = document.createElement("div");
    panelsContainer.id = "vennr-doc-panels";
    panelsContainer.className = "vennr-doc-panels";

    // Source panel only; the level-1 atom box and any summary-level boxes are
    // (re)built by renderAtomizrLevels() once atoms/levels exist.
    const panelA = document.createElement("div");
    panelA.className = "vennr-doc-panel";
    panelA.innerHTML = `
      <div class="panel-header"><span class="panel-label">Document A — original</span>${panelCopyBtnHTML()}</div>
      <div class="doc-rendered" tabindex="0" role="region" aria-label="Text" id="vennr-doc-0" style="display:block">${renderMarkdown(atomizrState.doc)}</div>
    `;
    wirePanelCopy(panelA, atomizrState.doc);
    panelsContainer.appendChild(panelA);
    layout.appendChild(panelsContainer);
  }

  // Two-track model with global uids. Each rendered track ("main" / "meta") is a
  // list of levels (index 0 = level-1 atoms, index k = summary level k+1). Every
  // sentence across both tracks and all levels gets a globally-unique uid used
  // for its highlight mark, color, and sidebar membership.
  let _atomizrModel = null;
  let _atomizrGroupSubtrees = new Map(); // groupId -> Set(uids)

  function buildAtomizrModel() {
    const tracks = [];
    if (atomizrWantsMain() && atomizrState.atoms.length) {
      tracks.push({ key: "main", levels: [atomizrState.atoms, ...atomizrState.levels] });
    }
    if (atomizrWantsMeta() && atomizrState.atomsMeta.length) {
      tracks.push({ key: "meta", levels: [atomizrState.atomsMeta, ...atomizrState.levelsMeta] });
    }

    const nodes = new Map();
    const grid = {}; // grid[trackKey][level] = [uids]
    let uid = 0;
    for (const tr of tracks) {
      grid[tr.key] = [];
      for (let lvl = 0; lvl < tr.levels.length; lvl++) {
        const arr = tr.levels[lvl];
        const ids = [];
        for (let i = 0; i < arr.length; i++) {
          const u = uid++;
          ids.push(u);
          nodes.set(u, {
            uid: u, track: tr.key, level: lvl, localIdx: i,
            sentence: arr[i].sentence,
            spans: lvl === 0 ? (arr[i].spans || []) : null,
            sources: lvl >= 1 ? (arr[i].sources || []) : null,
            childrenUids: [], found: true,
          });
        }
        grid[tr.key][lvl] = ids;
      }
    }
    // Summary nodes' children = the prior-level uids they own (same track).
    for (const n of nodes.values()) {
      if (n.level >= 1 && n.sources) {
        const prior = grid[n.track][n.level - 1] || [];
        n.childrenUids = n.sources.map((li) => prior[li]).filter((x) => x !== undefined);
      }
    }
    const maxLevels = tracks.reduce((m, t) => Math.max(m, t.levels.length), 0);
    return { tracks, nodes, grid, maxLevels };
  }

  // Render every atomizr box + the hierarchical sidebar tree from current state.
  // Returns the number of level-1 spans located in the source.
  function renderAtomizrLevels() {
    const container = $("vennr-doc-panels");
    const docA = $("vennr-doc-0");
    if (!container || !docA) return 0;

    const model = buildAtomizrModel();
    _atomizrModel = model;
    const { tracks, nodes, grid, maxLevels } = model;

    // Rebuild the level panels (keep the source panel at index 0).
    [...container.querySelectorAll(".atomizr-level-panel")].forEach((p) => p.remove());
    for (let k = 0; k < maxLevels; k++) {
      let count = 0;
      for (const tr of tracks) count += (grid[tr.key][k] || []).length;
      const panel = document.createElement("div");
      panel.className = "vennr-doc-panel atomizr-level-panel";
      const label = k === 0
        ? `Level 1 — atomized (${count})`
        : `Level ${k + 1} — summarized (${count})`;
      panel.innerHTML =
        `<div class="panel-header"><span class="panel-label">${label}</span>${panelCopyBtnHTML()}</div>` +
        `<div class="doc-rendered" tabindex="0" role="region" aria-label="Text" id="atomizr-doc-${k + 1}" style="display:block"></div>`;
      // Copy = this level's sentences (main then meta), one per line.
      const levelText = tracks
        .flatMap((tr) => (grid[tr.key][k] || []).map((u) => nodes.get(u).sentence))
        .join("\n");
      wirePanelCopy(panel, levelText);
      container.appendChild(panel);
    }

    // Fill each level box: main atoms then a "references" separator + meta atoms.
    for (let k = 0; k < maxLevels; k++) {
      const box = $(`atomizr-doc-${k + 1}`);
      let html = "";
      for (let ti = 0; ti < tracks.length; ti++) {
        const ids = grid[tracks[ti].key][k] || [];
        if (!ids.length) continue;
        if (ti > 0 && html) {
          const lbl = tracks[ti].key === "meta" ? "references" : tracks[ti].key;
          html += `<div class="atomizr-track-sep">${lbl}</div>`;
        }
        html += ids.map((u) => {
          const n = nodes.get(u);
          return `<div class="doc-line"><mark class="hilink-mark" data-hilink-id="${u}" data-level="${k}" style="background-color:${colorForHilink(u)}">${escHtml(n.sentence)}</mark></div>`;
        }).join("");
      }
      box.innerHTML = html;
    }

    // Source doc: wrap every level-1 atom's spans (both tracks), colored by uid.
    let located = 0;
    for (const tr of tracks) {
      for (const u of (grid[tr.key][0] || [])) {
        const n = nodes.get(u);
        if (!n.spans || !n.spans.length) continue;
        const color = colorForHilink(u);
        let any = false;
        for (const span of n.spans) {
          const ranges = findTextRanges(docA, span);
          if (ranges.length) any = true;
          for (const range of ranges) wrapRangeSegmented(range, u, color);
        }
        n.found = any;
        if (any) located++;
      }
    }

    // Visibility: every uid shown by default.
    atomizrState.sidebarChecked = new Set(nodes.keys());

    // Sidebar: one hierarchical tree — root "Atomz (N)" → main subtree, then a
    // "References (M)" group introducing the meta subtree.
    renderAtomizrTree(model);

    return located;
  }

  // Inclusive descendant uids of an atom node (itself + everything below it).
  function atomizrDescendantUids(uid, nodes) {
    const out = new Set([uid]);
    const stack = [uid];
    while (stack.length) {
      const u = stack.pop();
      const n = nodes.get(u);
      if (!n) continue;
      for (const c of n.childrenUids) {
        if (!out.has(c)) { out.add(c); stack.push(c); }
      }
    }
    return out;
  }

  // The set of uids a tree row governs, given its data-result-id.
  function atomizrSubtreeFor(rid) {
    if (!_atomizrModel) return new Set();
    if (rid === "group:root") return new Set(_atomizrModel.nodes.keys());
    if (rid.startsWith("group:")) return _atomizrGroupSubtrees.get(rid.slice(6)) || new Set();
    return atomizrDescendantUids(parseInt(rid), _atomizrModel.nodes);
  }

  // Precompute each group's full uid subtree (for cascade + state aggregation).
  function computeSpecSubtree(spec) {
    if (spec.group) {
      const set = new Set();
      for (const cs of spec.childSpecs) for (const u of computeSpecSubtree(cs)) set.add(u);
      _atomizrGroupSubtrees.set(spec.id, set);
      return set;
    }
    return atomizrDescendantUids(spec.uid, _atomizrModel.nodes);
  }

  // Build the hierarchical sidebar: root "Atomz" → main top level (down to atoms),
  // then a grounded "References" group → meta top level (down to reference atoms).
  function renderAtomizrTree(model) {
    const sidebar = $("vennr-sidebar-content");
    if (!sidebar) return;
    sidebar.innerHTML = "";
    _atomizrGroupSubtrees = new Map();

    const { tracks, grid } = model;
    const mainTrack = tracks.find((t) => t.key === "main");
    const metaTrack = tracks.find((t) => t.key === "meta");

    const rootChildSpecs = [];
    if (mainTrack) {
      const d = mainTrack.levels.length - 1;
      for (const u of grid.main[d]) rootChildSpecs.push({ uid: u });
    }
    if (metaTrack) {
      const d = metaTrack.levels.length - 1;
      const metaTop = grid.meta[d].map((u) => ({ uid: u }));
      if (mainTrack) {
        rootChildSpecs.push({ group: true, id: "refs", label: `References (${atomizrState.atomsMeta.length})`, childSpecs: metaTop });
      } else {
        for (const s of metaTop) rootChildSpecs.push(s);
      }
    }
    const totalLeaves = (mainTrack ? grid.main[0].length : 0) + (metaTrack ? grid.meta[0].length : 0);
    const rootSpec = { group: true, id: "root", label: `Atomz (${totalLeaves})`, childSpecs: rootChildSpecs };

    computeSpecSubtree(rootSpec);

    const rendered = new Set();
    sidebar.appendChild(buildAtomizrTreeNode(rootSpec, 0, rendered));

    // Safety net: any node the tiling left unparented attaches under the root.
    const rootContainer = sidebar.querySelector(".atomizr-node-wrap > .atomizr-children");
    if (rootContainer) {
      for (const u of model.nodes.keys()) {
        if (!rendered.has(u)) rootContainer.appendChild(buildAtomizrTreeNode({ uid: u }, 1, rendered));
      }
    }

    refreshAtomizrTreeStates();
  }

  // Recursively build a tree row + nested children. `spec` is either a group
  // ({group, id, label, childSpecs}) or an atom ({uid}). `rendered` dedupes.
  function buildAtomizrTreeNode(spec, depth, rendered) {
    const isGroup = !!spec.group;
    const node = isGroup ? null : _atomizrModel.nodes.get(spec.uid);
    if (!isGroup) rendered.add(spec.uid);

    const wrap = document.createElement("div");
    wrap.className = "atomizr-node-wrap";

    const row = document.createElement("div");
    row.className = "vennr-item atomizr-node"
      + (isGroup ? " atomizr-group" : "")
      + (!isGroup && !node.found ? " atomizr-missed" : "");
    row.dataset.resultId = isGroup ? ("group:" + spec.id) : String(spec.uid);
    row.style.paddingLeft = (10 + depth * 16) + "px";

    const childSpecs = isGroup
      ? spec.childSpecs
      : node.childrenUids.filter((c) => _atomizrModel.nodes.has(c) && !rendered.has(c)).map((u) => ({ uid: u }));
    const hasChildren = childSpecs.length > 0;

    const caret = document.createElement("span");
    caret.className = "atomizr-node-caret" + (hasChildren ? " expanded" : " leaf");
    caret.textContent = hasChildren ? "▶" : "";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "vennr-item-checkbox";

    const swatch = document.createElement("span");
    swatch.className = "vennr-item-swatch";
    if (isGroup) swatch.style.visibility = "hidden";
    else swatch.style.backgroundColor = colorForHilink(spec.uid);

    const labelWrap = document.createElement("span");
    labelWrap.className = "vennr-item-label";
    const labelText = document.createElement("span");
    labelText.className = "vennr-item-title";
    labelText.textContent = isGroup ? spec.label : node.sentence;
    if (!isGroup) labelText.title = node.found ? node.sentence : node.sentence + "  (span not located in source)";
    labelWrap.appendChild(labelText);

    row.appendChild(caret);
    row.appendChild(checkbox);
    row.appendChild(swatch);
    row.appendChild(labelWrap);
    wrap.appendChild(row);

    if (hasChildren) {
      const childrenContainer = document.createElement("div");
      childrenContainer.className = "atomizr-children";
      for (const cs of childSpecs) childrenContainer.appendChild(buildAtomizrTreeNode(cs, depth + 1, rendered));
      wrap.appendChild(childrenContainer);

      caret.addEventListener("click", (e) => {
        e.stopPropagation();
        const expanded = caret.classList.toggle("expanded");
        childrenContainer.style.display = expanded ? "" : "none";
      });
    }

    // Cascade: toggling a node sets itself + all descendants; refresh then
    // recomputes every checkbox's checked/indeterminate state from membership.
    checkbox.addEventListener("change", () => {
      const checked = checkbox.checked;
      const subtree = atomizrSubtreeFor(row.dataset.resultId);
      for (const u of subtree) {
        if (checked) atomizrState.sidebarChecked.add(u);
        else atomizrState.sidebarChecked.delete(u);
      }
      refreshAtomizrTreeStates();
      updateHighlightVisibility();
    });

    row.addEventListener("click", (e) => {
      if (e.target === checkbox || e.target === caret) return;
      checkbox.checked = !checkbox.checked;
      checkbox.dispatchEvent(new Event("change"));
    });

    return wrap;
  }

  // Recompute every tree row's checkbox: checked when its whole subtree is
  // visible, indeterminate when only some of it is.
  function refreshAtomizrTreeStates() {
    const rows = document.querySelectorAll("#vennr-sidebar-content .atomizr-node");
    for (const row of rows) {
      const cb = row.querySelector("input[type=checkbox]");
      if (!cb) continue;
      const subtree = atomizrSubtreeFor(row.dataset.resultId);
      let checked = 0;
      for (const u of subtree) if (atomizrState.sidebarChecked.has(u)) checked++;
      const total = subtree.size;
      cb.checked = total > 0 && checked === total;
      cb.indeterminate = checked > 0 && checked < total;
    }
  }

  // Atomizr calls go straight to the Cloud Function's direct URL rather than the
  // Firebase Hosting rewrite (/api/...). Hosting caps proxied function calls at a
  // hard 60s; atomization of a real document on a slow model can exceed that. The
  // direct URL honors the function's own 300s timeout (CORS is enabled).
  const ATOMIZR_FN_ORIGIN = "https://us-central1-your-project-id.cloudfunctions.net";
  // cleanr-extract Cloud Run service (Phase 1) — deterministic run.app URL.
  const CLEANR_EXTRACT_URL = "https://cleanr-extract-YOUR_PROJECT_NUMBER.us-central1.run.app";

  // POST to the atomizrGenerate Cloud Function.
  async function callAtomizrApi(docText, signal) {
    return askFunction("atomizrGenerate", {
      document: docText,
      options: {
        temperature: state.temperature,
        promptTemplate: state.atomizrPrompt || null,
        responseFormat: state.responseFormat === "none" ? null : state.responseFormat,
      },
    }, signal);
  }

  // POST to the /api/atomizr/summarize Cloud Function endpoint — one round.
  async function callSummarizeApi(sentences, signal) {
    return askFunction("atomizrSummarize", {
      sentences,
      options: {
        temperature: state.temperature,
        promptTemplate: state.summarizePrompt || null,
        responseFormat: state.responseFormat === "none" ? null : state.responseFormat,
      },
    }, signal);
  }

  // Run summarization rounds 2..targetLevel over one track's level-1 sentences.
  // Stops early on exhaustion (a round collapses to a single sentence) or no
  // progress (a round fails to reduce the count). Returns { levels, stop, unmapped }
  // where unmapped is the total index-tiling shortfall the engine couldn't repair.
  async function runSummaryRoundsFor(initialSentences, signal, label) {
    const levels = [];
    let prior = initialSentences;
    let stop = "target";
    let unmapped = 0;
    for (let level = 2; level <= atomizrState.targetLevel; level++) {
      if (prior.length <= 1) { stop = "single"; break; }
      updateStatus(`Summarizing ${label} — level ${level} of ${atomizrState.targetLevel}…`, null, null);
      const data = await callSummarizeApi(prior, signal);
      const priorLen = prior.length;
      const summaries = (data.summaries || []).map((s, i) => ({
        id: i,
        ordinal: typeof s.ordinal === "number" ? s.ordinal : i,
        sentence: s.sentence || "(none)",
        sources: Array.isArray(s.sources)
          ? s.sources.filter((n) => Number.isInteger(n) && n >= 0 && n < priorLen)
          : [],
      }));
      if (summaries.length === 0) { stop = "empty"; break; }
      if (data.validation && !data.validation.ok) unmapped += (data.validation.unmapped || 0);
      levels.push(summaries);
      prior = summaries.map((s) => s.sentence);
      if (summaries.length <= 1) { stop = "single"; break; }
      if (summaries.length >= priorLen) { stop = "noprogress"; break; }
    }
    return { levels, stop, unmapped };
  }

  // Which tracks the current selection renders/summarizes.
  function atomizrWantsMain() { return atomizrState.track === "main" || atomizrState.track === "both"; }
  function atomizrWantsMeta() { return atomizrState.track === "meta" || atomizrState.track === "both"; }

  async function startAtomizrGeneration() {
    dismissExampleBanner();
    let doc = $("atomizr-doc-input").value.trim();
    const atomPdf = prepFiles.get("atomizr-doc-input") || null;
    if (!doc && !atomPdf) { alert("Please enter a document or drop a PDF to atomize."); return; }
    const cleanFirst = !!($("atomizr-clean-first") && $("atomizr-clean-first").checked);

    if (!readyToAsk()) return;

    atomizrState.doc = doc;
    atomizrState.atoms = [];
    atomizrState.levels = [];
    atomizrState.atomsMeta = [];
    atomizrState.levelsMeta = [];
    atomizrState.sidebarChecked = new Set();
    atomizrState.complete = false;

    if (doc) { try { localStorage.setItem("atomizr-last-doc", JSON.stringify({ doc })); } catch (e) { /* ignore */ } }

    state.generating = true;
    state.abortController = new AbortController();

    buildAtomizrLayout();
    $("generate-btn-text").textContent = "Stop";
    $("generate-btn").classList.add("stop-mode");
    $("header-stop-btn").style.display = "inline-block";
    $("generation-status").style.display = "block";
    updateStatus("Atomizing…", null, null);

    try {
      const sig = state.abortController.signal;
      const mapAtoms = (arr) => (arr || []).map((a, i) => ({
        id: i,
        ordinal: typeof a.ordinal === "number" ? a.ordinal : i,
        sentence: a.sentence || "(none)",
        spans: Array.isArray(a.spans) ? a.spans.filter(Boolean) : (a.spans ? [a.spans] : []),
      }));

      // Clean-first: run the document through cleanr, atomize the clean body,
      // and use cleanr's lifted references as the meta track (the clean body has
      // its in-text markers dropped, so atomizr would otherwise re-derive an
      // empty reference appendix). This is atomizr consuming cleanr output.
      let cleanrRefs = null;
      if (atomPdf) {
        // A PDF was dropped: clean-first → run the cleanr PDF pipeline (main body +
        // lifted references); otherwise extract pdf.txt and atomize it raw.
        if (cleanFirst) {
          updateStatus(`Cleaning ${atomPdf.name} before atomizing…`, null, null);
          const { doc: cdoc } = await runCleanrToStrings(atomPdf, sig);
          doc = (cleanrMainText(cdoc) || "").trim() || doc;
          cleanrRefs = (cdoc.meta || []).map((r) => ({ marker: r.marker, text: r.reference }));
        } else {
          updateStatus(`Extracting ${atomPdf.name}…`, null, null);
          doc = (((await callSpineApi(atomPdf, sig)).text) || "").trim() || doc;
        }
        atomizrState.doc = doc;
        const layoutSrc = $("vennr-doc-0");
        if (layoutSrc) layoutSrc.innerHTML = renderMarkdown(doc);
        updateStatus("Atomizing…", null, null);
      } else if (cleanFirst) {
        updateStatus("Cleaning before atomizing…", null, null);
        const cleaned = await callCleanrApi(doc, sig);
        doc = (cleaned.body || "").trim() || doc;
        atomizrState.doc = doc;
        const layoutSrc = $("vennr-doc-0");
        if (layoutSrc) layoutSrc.innerHTML = renderMarkdown(doc);
        cleanrRefs = Array.isArray(cleaned.references) ? cleaned.references : [];
        updateStatus("Atomizing cleaned body…", null, null);
      }

      const data = await callAtomizrApi(doc, sig);
      // The model always emits both regions; the track selection governs which
      // we render and summarize.
      atomizrState.atoms = mapAtoms(data.atoms);
      atomizrState.atomsMeta = mapAtoms(data.references);
      // When cleaned first, prefer cleanr's reference apparatus for the meta
      // track (mapped to atom shape; no spans — they were lifted from the raw
      // text, not the clean body).
      if (cleanrRefs && cleanrRefs.length) {
        atomizrState.atomsMeta = mapAtoms(cleanrRefs.map((r) => ({
          sentence: (r.marker != null ? r.marker + ". " : "") + (r.text || ""),
          spans: [],
        })));
      }
      // Validation warnings the engine couldn't fully repair (visible degradation).
      const av = data.metadata && data.metadata.validation;
      const spansUnverified = av && !av.ok ? (av.spansUnverified || 0) : 0;
      const alignRepaired = av ? (av.alignRepaired || 0) : 0;
      const alignUnplaced = av ? (av.alignUnplaced || 0) : 0;
      let unmapped = 0;

      // Layers 2..N: summarization rounds, per selected track, independently.
      if (atomizrState.targetLevel >= 2) {
        if (atomizrWantsMain() && atomizrState.atoms.length > 1) {
          const r = await runSummaryRoundsFor(atomizrState.atoms.map((a) => a.sentence), sig, "body");
          atomizrState.levels = r.levels;
          unmapped += r.unmapped || 0;
        }
        if (atomizrWantsMeta() && atomizrState.atomsMeta.length > 1) {
          const r = await runSummaryRoundsFor(atomizrState.atomsMeta.map((a) => a.sentence), sig, "references");
          atomizrState.levelsMeta = r.levels;
          unmapped += r.unmapped || 0;
        }
      }
      atomizrState.complete = true;

      const located = renderAtomizrLevels();
      const nMain = atomizrState.atoms.length;
      const nMeta = atomizrState.atomsMeta.length;
      const parts = [];
      if (atomizrWantsMain()) parts.push(`${nMain} atom${nMain !== 1 ? "s" : ""}`);
      if (atomizrWantsMeta()) parts.push(`${nMeta} reference${nMeta !== 1 ? "s" : ""}`);
      let msg = parts.join(" · ");
      if (atomizrState.targetLevel >= 2) {
        const mainReached = 1 + atomizrState.levels.length;
        const metaReached = 1 + atomizrState.levelsMeta.length;
        const lv = [];
        if (atomizrWantsMain()) lv.push(`body→L${mainReached}`);
        if (atomizrWantsMeta() && nMeta) lv.push(`refs→L${metaReached}`);
        if (lv.length) msg += ` · ${lv.join(", ")}`;
      }
      const warn = [];
      if (spansUnverified) warn.push(`${spansUnverified} span${spansUnverified !== 1 ? "s" : ""} unverified`);
      if (alignUnplaced) warn.push(`${alignUnplaced} span${alignUnplaced !== 1 ? "s" : ""} unplaceable`);
      if (unmapped) warn.push(`${unmapped} index${unmapped !== 1 ? "es" : ""} unmapped`);
      const warnMsg = warn.length ? ` · ⚠ ${warn.join(", ")}` : "";
      const repairedMsg = alignRepaired ? ` (${alignRepaired} align-repaired)` : "";
      updateStatus(`${msg} · ${located} span${located !== 1 ? "s" : ""} located${repairedMsg}${warnMsg}.`, null, null);
    } catch (e) {
      if (e.name === "AbortError") {
        updateStatus("Stopped.", null, null);
      } else {
        console.error("Atomizr error:", e);
        updateStatus("Error: " + e.message, null, null);
      }
    }

    state.generating = false;
    state.abortController = null;
    $("header-stop-btn").style.display = "none";
    $("generation-status").style.display = "";
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.remove("stop-mode");
    $("generate-btn").classList.add("reset-mode");
    $("atomizr-save-btn").style.display = (atomizrState.atoms.length || atomizrState.atomsMeta.length) ? "inline-block" : "none";
    $("atomizr-load-btn").style.display = "inline-block";
    updateHighlightVisibility();
    requestAnimationFrame(setupParallax);
  }

  // Rebuild the atomizr view from existing state (mode switch / file load / track change).
  function rebuildAtomizrView() {
    buildAtomizrLayout();
    const located = renderAtomizrLevels();
    const parts = [];
    if (atomizrWantsMain()) parts.push(`${atomizrState.atoms.length} atoms`);
    if (atomizrWantsMeta()) parts.push(`${atomizrState.atomsMeta.length} references`);
    updateStatus(`${parts.join(" · ")} · ${located} spans located.`, null, null);
    $("generation-status").style.display = "";
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.add("reset-mode");
    $("atomizr-save-btn").style.display = "inline-block";
    $("atomizr-load-btn").style.display = "inline-block";
    updateHighlightVisibility();
    requestAnimationFrame(setupParallax);
  }

  function resetAtomizrView() {
    if (_parallaxCleanup) { _parallaxCleanup(); _parallaxCleanup = null; }
    atomizrState.doc = "";
    atomizrState.atoms = [];
    atomizrState.levels = [];
    atomizrState.atomsMeta = [];
    atomizrState.levelsMeta = [];
    atomizrState.sidebarChecked = new Set();
    atomizrState.complete = false;
    cleanupVennrSidebar();
    $("vennr-layout").style.display = "none";
    $("vennr-layout").innerHTML = "";
    $("doc-panels").style.display = "";
    renderAtomizrInput();
    $("generation-status").style.display = "none";
    $("load-last-btn").style.display = localStorage.getItem("atomizr-last-doc") ? "inline-block" : "none";
    $("atomizr-save-btn").style.display = "none";
    $("atomizr-load-btn").style.display = "inline-block";
    const btn = $("generate-btn");
    btn.classList.remove("reset-mode", "stop-mode");
    $("generate-btn-text").textContent = "Atomizr";
  }

  // ── .atomizr file save/load ───────────────────────────────────────────

  function saveAtomizrFile() {
    const data = {
      schemaVersion: 1,
      mode: "atomizr",
      format: "atomizr",
      metadata: {
        createdAt: new Date().toISOString(),
        model: modelName() || "unknown",
        atomCount: atomizrState.atoms.length,
        referenceCount: atomizrState.atomsMeta.length,
        levelCount: 1 + atomizrState.levels.length,
        targetLevel: atomizrState.targetLevel,
        track: atomizrState.track,
      },
      settings: {
        promptTemplate: state.atomizrPrompt || DEFAULT_ATOMIZR_PROMPT,
        summarizePromptTemplate: state.summarizePrompt || DEFAULT_SUMMARIZE_PROMPT,
        temperature: state.temperature,
        responseFormat: state.responseFormat,
        webGrounding: state.webGrounding,
      },
      document: { text: atomizrState.doc },
      // atomz_main + atomz_meta as two arrays (re-derivable plumbing, not
      // semantic structure — the artifact remains one ordered sequence).
      atoms: atomizrState.atoms,
      levels: atomizrState.levels,
      references: atomizrState.atomsMeta,
      levelsMeta: atomizrState.levelsMeta,
      track: atomizrState.track,
      targetLevel: atomizrState.targetLevel,
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `atomizr-${Date.now()}.atomizr`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // Normalize a level-1 atom/reference array from a loaded file.
  function loadAtomizrAtomArray(arr) {
    return (Array.isArray(arr) ? arr : []).map((a, i) => ({
      id: i,
      ordinal: typeof a.ordinal === "number" ? a.ordinal : i,
      sentence: a.sentence || "(none)",
      spans: Array.isArray(a.spans) ? a.spans.filter(Boolean) : (a.spans ? [a.spans] : []),
    }));
  }

  // Normalize a track's summary levels, clamping sources to in-range integers.
  function loadAtomizrLevels(levelsArr, level1Count) {
    const src = Array.isArray(levelsArr) ? levelsArr : [];
    return src.map((lvl, lvlIdx) => {
      const priorLen = lvlIdx === 0 ? level1Count
        : (Array.isArray(src[lvlIdx - 1]) ? src[lvlIdx - 1].length : 0);
      return (Array.isArray(lvl) ? lvl : []).map((s, i) => ({
        id: i,
        ordinal: typeof s.ordinal === "number" ? s.ordinal : i,
        sentence: s.sentence || "(none)",
        sources: Array.isArray(s.sources)
          ? s.sources.filter((n) => Number.isInteger(n) && n >= 0 && n < priorLen)
          : [],
      }));
    });
  }

  function loadAtomizrData(data, statusMsg) {
    const docText = (data.document && data.document.text) || "";
    atomizrState.doc = docText;
    atomizrState.atoms = loadAtomizrAtomArray(data.atoms);
    atomizrState.atomsMeta = loadAtomizrAtomArray(data.references);
    atomizrState.levels = loadAtomizrLevels(data.levels, atomizrState.atoms.length);
    atomizrState.levelsMeta = loadAtomizrLevels(data.levelsMeta, atomizrState.atomsMeta.length);

    const tr = data.track ?? data.metadata?.track;
    atomizrState.track = (tr === "main" || tr === "meta" || tr === "both") ? tr
      : (atomizrState.atomsMeta.length ? "both" : "main");
    const tl = data.targetLevel ?? data.metadata?.targetLevel;
    atomizrState.targetLevel = Number.isInteger(tl) ? Math.min(9, Math.max(1, tl))
      : Math.max(1, 1 + atomizrState.levels.length);
    atomizrState.sidebarChecked = new Set();
    atomizrState.complete = true;

    if (data.settings) {
      if (data.settings.promptTemplate) {
        state.atomizrPrompt = (data.settings.promptTemplate === DEFAULT_ATOMIZR_PROMPT) ? "" : data.settings.promptTemplate;
      }
      if (data.settings.summarizePromptTemplate) {
        state.summarizePrompt = (data.settings.summarizePromptTemplate === DEFAULT_SUMMARIZE_PROMPT) ? "" : data.settings.summarizePromptTemplate;
      }
      // Do NOT sync global temperature from a loaded file. Temperature is a
      // global sampling preference (default 0); a viewed/continued artifact's
      // historical generation temp shouldn't silently override it. (The
      // auto-loaded default example carries temp 1 — this kept resetting the
      // user's default.) Named presets still set temperature — that's explicit.
      if (data.settings.responseFormat) state.responseFormat = data.settings.responseFormat;
      if (data.settings.webGrounding != null) state.webGrounding = data.settings.webGrounding;
      saveState();
    }

    switchMode("atomizr");
    rebuildAtomizrView();
    if (statusMsg) updateStatus(statusMsg, null, null);
  }

  function loadAtomizrFile(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      let data;
      try {
        data = JSON.parse(e.target.result);
      } catch (err) {
        alert("Invalid file: could not parse JSON.");
        return;
      }
      if (!data.document || (!Array.isArray(data.atoms) && !Array.isArray(data.references))) {
        alert("Invalid .atomizr file: missing document or atoms.");
        return;
      }
      dismissExampleBanner();
      const n = (data.atoms || []).length;
      const m = (data.references || []).length;
      const msg = m ? `Loaded ${n} atoms + ${m} references from file.` : `Loaded ${n} atom${n !== 1 ? "s" : ""} from file.`;
      loadAtomizrData(data, msg);
    };
    reader.readAsText(file);
  }

  // ═════════════════════════════════════════════════════════════════════
  // DEHEADR MODE — the subtractive dual of atomizr
  // ═════════════════════════════════════════════════════════════════════

  // Single full-width input panel (one document box), mirroring atomizr's input.
  function renderDeheadrInput() {
    const container = $("doc-panels");
    container.style.gridTemplateColumns = "1fr";
    container.innerHTML = `
      <div class="doc-panel" id="deheadr-panel">
        <div class="panel-header"><span class="panel-label">Document</span></div>
        <textarea id="deheadr-doc-input" class="doc-input" placeholder="Enter or paste a document — headings, titles, page numbers, and other internally-facing scaffold will be stripped; the body prose is kept verbatim…" spellcheck="false"></textarea>
        <div id="deheadr-doc-rendered" class="doc-rendered" tabindex="0" role="region" aria-label="Text" style="display:none"></div>
      </div>
    `;
  }

  // POST to the deheadrGenerate Cloud Function (direct URL — the Hosting rewrite
  // caps proxied calls at 60s; a real document on a slow model can exceed that).
  async function callDeheadrApi(docText, signal) {
    return askFunction("deheadrGenerate", {
      document: docText,
      options: {
        temperature: state.temperature,
        promptTemplate: state.deheadrPrompt || null,
        responseFormat: state.responseFormat === "none" ? null : state.responseFormat,
      },
    }, signal);
  }

  async function startDeheadrGeneration() {
    dismissExampleBanner();
    const doc = $("deheadr-doc-input") ? $("deheadr-doc-input").value.trim() : "";
    if (!doc) { alert("Please enter a document to de-head."); return; }

    if (!readyToAsk()) return;

    deheadrState.doc = doc;
    deheadrState.file = null;
    deheadrState.complete = false;
    try { localStorage.setItem("deheadr-last-doc", JSON.stringify({ doc })); } catch (e) { /* ignore */ }

    state.generating = true;
    state.abortController = new AbortController();
    $("doc-panels").style.display = "";
    $("generate-btn-text").textContent = "Stop";
    $("generate-btn").classList.add("stop-mode");
    $("header-stop-btn").style.display = "inline-block";
    $("generation-status").style.display = "block";
    updateStatus("De-heading…", null, null);

    try {
      const data = await callDeheadrApi(doc, state.abortController.signal);
      deheadrState.file = data;
      deheadrState.complete = true;
      renderDeheadrResults();
      const m = data.metadata || {};
      const v = m.validation || {};
      const warn = [];
      if (v.ok === false && v.spansUnverified) warn.push(`${v.spansUnverified} span${v.spansUnverified !== 1 ? "s" : ""} unverified`);
      if (v.alignUnplaced) warn.push(`${v.alignUnplaced} span${v.alignUnplaced !== 1 ? "s" : ""} unplaceable`);
      const warnMsg = warn.length ? ` · ⚠ ${warn.join(", ")}` : "";
      updateStatus(`${m.blockCount || 0} blocks · ${m.keptCount || 0} kept · ${m.strippedCount || 0} stripped${warnMsg}.`, null, null);
    } catch (e) {
      if (e.name === "AbortError") updateStatus("Stopped.", null, null);
      else { console.error("Deheadr error:", e); updateStatus("Error: " + e.message, null, null); }
    }

    state.generating = false;
    state.abortController = null;
    $("header-stop-btn").style.display = "none";
    $("generation-status").style.display = "";
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.remove("stop-mode");
    $("generate-btn").classList.add("reset-mode");
    $("deheadr-save-btn").style.display = deheadrState.file ? "inline-block" : "none";
    $("deheadr-load-btn").style.display = "inline-block";
  }

  // Render the annotated original (headings struck) beside the clean body.
  function renderDeheadrResults() {
    const container = $("doc-panels");
    container.style.display = ""; container.style.gridTemplateColumns = "1fr 1fr";
    const file = deheadrState.file || { blocks: [], clean: "", metadata: {} };
    const blocks = file.blocks || [];
    const m = file.metadata || {};

    const annotated = blocks.map((b) => {
      const cls = b.role === "heading" ? "dh-strip" : "dh-keep";
      const title = b.label ? ` title="${escHtml(b.role + " · " + b.label)}"` : "";
      return `<span class="${cls}"${title}>${escHtml(b.span || "")}</span>`;
    }).join("");

    const srcline = `${m.blockCount || blocks.length} blocks · ${m.keptCount || 0} kept · ${m.strippedCount || 0} stripped`;

    container.innerHTML = `
      <div class="deheadr-srcline">
        ${srcline}
        <label class="deheadr-toggle"><input type="checkbox" id="deheadr-hide-stripped"> Hide stripped</label>
      </div>
      <div class="doc-panel dh-box-panel">
        <div class="panel-header"><span class="panel-label">Document — stripped headings struck</span></div>
        <div class="doc-rendered dh-annotated" id="deheadr-annotated">${annotated}</div>
      </div>
      <div class="doc-panel dh-box-panel">
        <div class="panel-header"><span class="panel-label">Clean body</span><button type="button" class="panel-copy-btn" data-copy="clean">Copy</button></div>
        <div class="doc-rendered dh-clean" id="deheadr-clean">${escHtml(file.clean || "")}</div>
      </div>
      <div class="deheadr-handoff">
        <span class="deheadr-handoff-label">Export:</span>
        <button type="button" class="secondary-btn" data-export="clean">⬇ clean.txt</button>
        <span class="deheadr-handoff-label" style="margin-left:12px">Send clean to:</span>
        <button type="button" class="secondary-btn" data-handoff="atomizr">atomizr →</button>
        <button type="button" class="secondary-btn" data-handoff="vennr">vennr →</button>
        <button type="button" class="secondary-btn" data-handoff="contrastr">contrastr →</button>
      </div>`;

    wireDeheadrResults(container);
  }

  function deheadrCleanText() {
    return (deheadrState.file && deheadrState.file.clean) || "";
  }

  function wireDeheadrResults(container) {
    const hide = container.querySelector("#deheadr-hide-stripped");
    const annotated = container.querySelector("#deheadr-annotated");
    if (hide && annotated) {
      hide.addEventListener("change", () => annotated.classList.toggle("dh-hide-stripped", hide.checked));
    }
    container.querySelectorAll(".panel-copy-btn").forEach((btn) => {
      btn.addEventListener("click", () => copyTextToClipboard(deheadrCleanText(), btn));
    });
    container.querySelectorAll("[data-export]").forEach((btn) => {
      btn.addEventListener("click", () => downloadText("clean.txt", deheadrCleanText()));
    });
    container.querySelectorAll("[data-handoff]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const body = deheadrCleanText();
        const target = btn.dataset.handoff;
        if (target === "atomizr") { openForInput("atomizr"); const el = $("atomizr-doc-input"); if (el) el.value = body; }
        else if (target === "vennr") { openForInput("vennr"); const el = $("vennr-input-0"); if (el) el.value = body; }
        else if (target === "contrastr") { openForInput("contrastr"); const el = $("doc1-input"); if (el) el.value = body; }
      });
    });
  }

  function rebuildDeheadrView() {
    $("doc-panels").style.display = "";
    renderDeheadrResults();
    $("generation-status").style.display = "";
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.remove("stop-mode");
    $("generate-btn").classList.add("reset-mode");
    $("deheadr-save-btn").style.display = deheadrState.file ? "inline-block" : "none";
    $("deheadr-load-btn").style.display = "inline-block";
    const m = (deheadrState.file && deheadrState.file.metadata) || {};
    updateStatus(`${m.blockCount || 0} blocks · ${m.keptCount || 0} kept · ${m.strippedCount || 0} stripped.`, null, null);
  }

  function resetDeheadrView() {
    deheadrState.doc = "";
    deheadrState.file = null;
    deheadrState.complete = false;
    $("doc-panels").style.display = "";
    renderDeheadrInput();
    $("generation-status").style.display = "none";
    $("load-last-btn").style.display = localStorage.getItem("deheadr-last-doc") ? "inline-block" : "none";
    $("deheadr-save-btn").style.display = "none";
    $("deheadr-load-btn").style.display = "inline-block";
    const btn = $("generate-btn");
    btn.classList.remove("reset-mode", "stop-mode");
    $("generate-btn-text").textContent = "Deheadr";
  }

  // ── .deheadr file save/load (canonical schema v1) ──
  function saveDeheadrFile() {
    if (!deheadrState.file) return;
    downloadText(`deheadr-${Date.now()}.deheadr`, JSON.stringify(deheadrState.file, null, 2), "application/json");
  }

  function loadDeheadrData(data, statusMsg) {
    deheadrState.doc = (data.document && data.document.text) || "";
    deheadrState.file = data;
    deheadrState.complete = true;
    switchMode("deheadr");
    rebuildDeheadrView();
    if (statusMsg) updateStatus(statusMsg, null, null);
  }

  function loadDeheadrFile(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      let data;
      try { data = JSON.parse(e.target.result); }
      catch (err) { alert("Invalid file: could not parse JSON."); return; }
      if (!data.document || !Array.isArray(data.blocks) || typeof data.clean !== "string") {
        alert("Invalid .deheadr file: missing document, blocks, or clean.");
        return;
      }
      dismissExampleBanner();
      const m = data.metadata || {};
      loadDeheadrData(data, `Loaded ${m.blockCount || data.blocks.length} blocks (${m.keptCount || 0} kept) from file.`);
    };
    reader.readAsText(file);
  }

  // ═════════════════════════════════════════════════════════════════════
  // FACTCHECKR MODE — errors-of-commission fact check (GUI client)
  // ═════════════════════════════════════════════════════════════════════

  // Input view: an optional full-width PROMPT panel (enables the two-phase
  // protocol) above 1–10 document panels.
  function renderFactcheckrPanels(n) {
    factcheckrState.docCount = n;
    // vennr-first only makes sense across documents — offer it at 2+.
    const vfGroup = $("factcheckr-vennr-first-group");
    if (vfGroup) {
      vfGroup.style.display = n >= 2 ? "" : "none";
      const cb = $("factcheckr-vennr-first-cb");
      if (cb) cb.checked = factcheckrState.vennrFirst;
    }
    const container = $("doc-panels");
    const cols = n <= 5 ? `repeat(${n}, 1fr)` : `repeat(auto-fit, minmax(220px, 1fr))`;
    container.style.gridTemplateColumns = cols;
    container.innerHTML = "";

    const promptPanel = document.createElement("div");
    promptPanel.className = "doc-panel fc-prompt-panel";
    promptPanel.id = "factcheckr-prompt-panel";
    promptPanel.innerHTML = `
      <div class="panel-header"><span class="panel-label">Prompt (optional)</span></div>
      <textarea id="factcheckr-prompt-input" class="doc-input fc-prompt-input" placeholder="Optional — the prompt the document(s) responded to. Supplying it enables the two-phase check: internal errors first (prompt redacted), then response↔prompt pairing errors (misread prompt, mis-carried values)." spellcheck="false"></textarea>
      <div id="factcheckr-prompt-rendered" class="doc-rendered" tabindex="0" role="region" aria-label="Text" style="display:none"></div>
    `;
    container.appendChild(promptPanel);

    for (let i = 0; i < n; i++) {
      const label = DOC_LABELS[i];
      const panel = document.createElement("div");
      panel.className = "doc-panel";
      panel.id = `factcheckr-panel-${i}`;
      panel.innerHTML = `
        <div class="panel-header"><span class="panel-label">Document ${label}</span></div>
        <textarea id="factcheckr-input-${i}" class="doc-input" placeholder="Enter or paste a document to fact-check — only provable errors of commission are flagged; the default verdict is no error found…" spellcheck="false"></textarea>
        <div id="factcheckr-rendered-${i}" class="doc-rendered" tabindex="0" role="region" aria-label="Text" style="display:none"></div>
      `;
      container.appendChild(panel);
    }
  }

  // POST to the factcheckrRun Cloud Function (direct URL — runs take minutes;
  // the Hosting rewrite caps proxied calls at ~60s). Long runs stream
  // whitespace heartbeats before the JSON body, and failures after headers
  // flush arrive as a body-level { error } with HTTP 200 — handle both.
  async function callFactcheckrApi(documents, promptText, signal) {
    const res = await fetch(`${ATOMIZR_FN_ORIGIN}/factcheckrRun`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        documents,
        prompt: promptText ? { text: promptText } : undefined,
        model: state.selectedModel,
        apiKey: state.apiKey,
        options: {
          temperature: state.temperature,
          webSearch: !!state.webGrounding,
          vennrFirst: documents.length >= 2 && factcheckrState.vennrFirst ? true : undefined,
        },
      }),
      signal,
    });
    const raw = await res.text();
    if (!res.ok) {
      let err = {};
      try { err = JSON.parse(raw.trim()); } catch (e) { /* non-JSON error body */ }
      throw new Error(err.detail || err.error || `HTTP ${res.status}`);
    }
    let data;
    try { data = JSON.parse(raw.trim()); }
    catch (e) { throw new Error("Invalid response from factcheckr (could not parse JSON)."); }
    if (data && data.error) throw new Error(data.detail || data.error);
    return data;
  }

  async function startFactcheckrGeneration() {
    dismissExampleBanner();
    const docs = [];
    for (let i = 0; i < factcheckrState.docCount; i++) {
      const el = $(`factcheckr-input-${i}`);
      const text = el ? el.value.trim() : "";
      if (!text) { alert(`Please enter text in Document ${DOC_LABELS[i]}.`); return; }
      docs.push(text);
    }
    const promptEl = $("factcheckr-prompt-input");
    const promptText = promptEl ? promptEl.value.trim() : "";

    if (!readyToAsk({ own: "Checking facts takes many requests and web searches, so factcheckr needs an OpenRouter account of yours." })) return;

    factcheckrState.docs = docs;
    factcheckrState.prompt = promptText;
    factcheckrState.file = null;
    factcheckrState.complete = false;
    try {
      localStorage.setItem("factcheckr-last-docs", JSON.stringify({ docCount: docs.length, docs, prompt: promptText, vennrFirst: factcheckrState.vennrFirst }));
    } catch (e) { /* ignore */ }

    state.generating = true;
    state.abortController = new AbortController();
    $("doc-panels").style.display = "";
    $("generate-btn-text").textContent = "Stop";
    $("generate-btn").classList.add("stop-mode");
    $("header-stop-btn").style.display = "inline-block";
    $("generation-status").style.display = "block";

    // One POST does span → detect → verify server-side; surface elapsed time so
    // a multi-minute run (normal when errors are found) doesn't look hung.
    const t0 = Date.now();
    const vennrFirstOn = docs.length >= 2 && factcheckrState.vennrFirst;
    const phases = (vennrFirstOn ? "vennr pass → " : "") + (promptText ? "two-phase (prompt-aware)" : "phase 1 (internal)");
    const tick = () => {
      const s = Math.round((Date.now() - t0) / 1000);
      const mm = s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
      updateStatus(`Fact-checking ${docs.length} document${docs.length !== 1 ? "s" : ""} — ${phases} · span → detect → verify… ${mm} elapsed (clean docs finish in under a minute; verifying candidates can take several)`, null, null);
    };
    tick();
    const ticker = setInterval(tick, 1000);

    try {
      const data = await callFactcheckrApi(docs, promptText, state.abortController.signal);
      clearInterval(ticker);
      factcheckrState.file = data;
      factcheckrState.complete = true;
      renderFactcheckrResults();
      updateStatus(factcheckrHeadline(data), null, null);
    } catch (e) {
      clearInterval(ticker);
      if (e.name === "AbortError") updateStatus("Stopped.", null, null);
      else { console.error("Factcheckr error:", e); updateStatus("Error: " + e.message, null, null); }
    }

    state.generating = false;
    state.abortController = null;
    $("header-stop-btn").style.display = "none";
    $("generation-status").style.display = "";
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.remove("stop-mode");
    $("generate-btn").classList.add("reset-mode");
    $("factcheckr-save-btn").style.display = factcheckrState.file ? "inline-block" : "none";
    $("factcheckr-load-btn").style.display = "inline-block";
  }

  function factcheckrHeadline(file) {
    const sum = file.summary || {};
    const perDoc = sum.perDoc || {};
    const docBits = Object.keys(perDoc).map((k) => {
      const d = perDoc[k];
      return `${k}: ${d.steps || 0} steps, ${d.errors || 0} error${d.errors !== 1 ? "s" : ""}`;
    }).join(" · ");
    const promptBit = sum.prompt ? ` · prompt: ${sum.prompt.errors || 0} error${sum.prompt.errors !== 1 ? "s" : ""}` : "";
    const xdBit = sum.crossDocFindings ? ` · ${sum.crossDocFindings} cross-doc` : "";
    if (sum.clean) return `✓ Clean — no errors found. ${docBits}${promptBit}`;
    return `${sum.errorsTotal || 0} error${sum.errorsTotal !== 1 ? "s" : ""} found${xdBit}. ${docBits}${promptBit}`;
  }

  const FC_VERDICT_META = {
    "error":          { cls: "fc-error",       chip: "error" },
    "no-error-found": { cls: "fc-clean",       chip: "no error found" },
    "uncheckable":    { cls: "fc-uncheckable", chip: "uncheckable" },
    "not-checked":    { cls: "fc-notchecked",  chip: "not checked" },
  };

  function fcStepTitle(step) {
    const parts = [`${step.label} · ${step.verdict}`];
    if (step.verdict === "error") parts.push("click for disproof");
    if (step.verdictReason) parts.push(step.verdictReason);
    if (step.inheritsPromptError) parts.push(`inherits prompt error ${step.inheritsPromptError} (annotation, not an error)`);
    return parts.join(" — ");
  }

  // wrapRangeSegmented, but classed by verdict (styles.css) instead of an
  // inline palette color, and tagged with the step label for click/scroll sync.
  function wrapRangeFactcheckr(range, step) {
    const meta = FC_VERDICT_META[step.verdict] || FC_VERDICT_META["uncheckable"];
    const nodes = [];
    const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (range.intersectsNode(node)) nodes.push(node);
    }
    if (nodes.length === 0 && range.commonAncestorContainer.nodeType === 3) {
      nodes.push(range.commonAncestorContainer);
    }
    for (const textNode of nodes) {
      let start = 0, end = textNode.textContent.length;
      if (textNode === range.startContainer) start = range.startOffset;
      if (textNode === range.endContainer) end = range.endOffset;
      if (start >= end) continue;
      const target = textNode.splitText(start);
      target.splitText(end - start);
      const mark = document.createElement("mark");
      mark.className = `fc-mark ${meta.cls}`;
      mark.dataset.fcStep = step.label;
      mark.title = fcStepTitle(step);
      target.parentNode.insertBefore(mark, target);
      mark.appendChild(target);
    }
  }

  function renderFactcheckrResults() {
    const file = factcheckrState.file;
    if (!file) return;
    $("doc-panels").style.display = "none";
    const layout = $("vennr-layout");
    layout.style.display = "flex";
    layout.innerHTML = "";
    layout.className = "vennr-layout fc-layout";

    const steps = file.steps || [];
    const promptSteps = file.promptSteps || [];
    const documents = file.documents || [];

    // ── Panels: optional prompt panel + one per document ──
    const panelsWrap = document.createElement("div");
    panelsWrap.className = "fc-panels-wrap";

    if (promptSteps.length || (file.metadata && file.metadata.promptProvided)) {
      const promptText = factcheckrState.prompt || "";
      if (promptText) {
        const p = document.createElement("div");
        p.className = "doc-panel fc-doc-panel fc-prompt-result-panel";
        p.innerHTML = `
          <div class="panel-header"><span class="panel-label">Prompt (checked once — labels P-S#)</span></div>
          <div class="doc-rendered" tabindex="0" role="region" aria-label="Text" id="fc-doc-P">${renderMarkdown(promptText)}</div>
        `;
        panelsWrap.appendChild(p);
      }
    }

    const grid = document.createElement("div");
    grid.className = "fc-panels";
    const n = documents.length;
    grid.style.gridTemplateColumns = n <= 3 ? `repeat(${n}, 1fr)` : `repeat(auto-fit, minmax(280px, 1fr))`;
    for (const doc of documents) {
      const panel = document.createElement("div");
      panel.className = "doc-panel fc-doc-panel";
      panel.innerHTML = `
        <div class="panel-header"><span class="panel-label">Document ${escHtml(doc.label)}</span></div>
        <div class="doc-rendered" tabindex="0" role="region" aria-label="Text" id="fc-doc-${escHtml(doc.label)}">${renderMarkdown(doc.text || "")}</div>
      `;
      grid.appendChild(panel);
    }
    panelsWrap.appendChild(grid);

    // ── Sidebar: headline, findings (errors first), full step list ──
    const sidebar = document.createElement("div");
    sidebar.className = "fc-sidebar";
    const sum = file.summary || {};
    const errors = steps.filter((s) => s.verdict === "error")
      .concat(promptSteps.filter((s) => s.verdict === "error"));

    const headline = document.createElement("div");
    headline.className = "fc-headline " + (sum.clean ? "fc-headline-clean" : "fc-headline-errors");
    const xdUpheld = (file.crossDoc || []).filter((x) => x.upheld).length;
    headline.textContent = sum.clean
      ? "✓ Clean — no errors found"
      : errors.length === 0 && xdUpheld
        ? `${xdUpheld} cross-doc contradiction${xdUpheld !== 1 ? "s" : ""} found`
        : `${errors.length} error${errors.length !== 1 ? "s" : ""}${xdUpheld ? ` + ${xdUpheld} cross-doc` : ""} found`;
    sidebar.appendChild(headline);

    const findings = document.createElement("div");
    findings.className = "fc-findings";
    if (errors.length === 0) {
      const none = document.createElement("div");
      none.className = "fc-no-findings";
      none.textContent = "No step survived adversarial verification as a provable error of commission. (“no error found” is not “verified true”.)";
      findings.appendChild(none);
    }
    for (const step of errors) findings.appendChild(fcFindingCard(step));
    sidebar.appendChild(findings);

    const crossDoc = file.crossDoc || [];
    if (crossDoc.length) sidebar.appendChild(fcCrossDocSection(crossDoc));

    sidebar.appendChild(fcAllStepsList(steps, promptSteps, documents));
    sidebar.appendChild(fcLegend());

    layout.appendChild(sidebar);
    layout.appendChild(panelsWrap);

    // ── Highlights: anchor each step's verbatim selections in its panel ──
    const byRoot = (label) => document.getElementById(`fc-doc-${label}`);
    for (const step of steps) {
      const root = byRoot(step.doc);
      if (root) fcHighlightStep(root, step);
    }
    if (promptSteps.length) {
      const root = byRoot("P");
      if (root) for (const step of promptSteps) fcHighlightStep(root, step);
    }
    // Upheld cross-doc findings highlight their verbatim selections in BOTH panels.
    crossDoc.forEach((xd, i) => {
      if (xd.upheld) fcHighlightCrossDoc(byRoot, xd, `XD${i + 1}`);
    });

    // Click an error mark → expand + scroll to its finding card (and back).
    // dataset.fcStep distinguishes real document marks from legend swatches.
    // Attached to the per-render children (not the persistent #vennr-layout)
    // so rebuilds don't accumulate duplicate handlers.
    const onFcClick = (e) => {
      const mark = e.target.closest(".fc-mark.fc-error");
      if (mark && mark.dataset.fcStep) { fcFocusFinding(mark.dataset.fcStep); return; }
      const xdMark = e.target.closest(".fc-mark.fc-xd");
      if (xdMark && xdMark.dataset.fcXd) { fcFocusXdCard(xdMark.dataset.fcXd); return; }
      const xdJump = e.target.closest("[data-fc-xd-jump]");
      if (xdJump) { fcFocusXdMarks(xdJump.dataset.fcXdJump, xdJump.dataset.fcXdDoc); return; }
      const jump = e.target.closest("[data-fc-jump]");
      if (jump) fcFocusMark(jump.dataset.fcJump);
    };
    sidebar.addEventListener("click", onFcClick);
    panelsWrap.addEventListener("click", onFcClick);
  }

  function fcHighlightStep(root, step) {
    for (const sel of (step.selections || [])) {
      const ranges = findTextRanges(root, sel);
      for (const range of ranges) wrapRangeFactcheckr(range, step);
    }
  }

  function fcFocusFinding(label) {
    const card = document.querySelector(`.fc-finding[data-fc-label="${CSS.escape(label)}"]`);
    if (!card) return;
    card.open = true;
    card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    card.classList.add("fc-flash");
    setTimeout(() => card.classList.remove("fc-flash"), 1200);
  }

  function fcFocusMark(label) {
    const mark = document.querySelector(`.fc-mark[data-fc-step="${CSS.escape(label)}"]`);
    if (!mark) return;
    mark.scrollIntoView({ behavior: "smooth", block: "center" });
    document.querySelectorAll(".fc-mark.fc-active").forEach((m) => m.classList.remove("fc-active"));
    document.querySelectorAll(`.fc-mark[data-fc-step="${CSS.escape(label)}"]`).forEach((m) => m.classList.add("fc-active"));
  }

  // ── Cross-doc findings (Phase 7, vennrFirst) ──
  // Each upheld entry highlights its verbatim selections in BOTH panels.
  // inError names the side the world settles; "mutual" = the contradiction
  // itself is the finding — both sides highlighted equally.
  function wrapRangeCrossDoc(range, cls, xdId, doc, title) {
    const nodes = [];
    const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (range.intersectsNode(node)) nodes.push(node);
    }
    if (nodes.length === 0 && range.commonAncestorContainer.nodeType === 3) {
      nodes.push(range.commonAncestorContainer);
    }
    for (const textNode of nodes) {
      let start = 0, end = textNode.textContent.length;
      if (textNode === range.startContainer) start = range.startOffset;
      if (textNode === range.endContainer) end = range.endOffset;
      if (start >= end) continue;
      const target = textNode.splitText(start);
      target.splitText(end - start);
      const mark = document.createElement("mark");
      mark.className = cls;
      mark.dataset.fcXd = xdId;
      mark.dataset.fcXdDoc = doc;
      mark.title = title;
      target.parentNode.insertBefore(mark, target);
      mark.appendChild(target);
    }
  }

  function fcHighlightCrossDoc(byRoot, xd, xdId) {
    const pair = (xd.docs || []).join(" ↔ ");
    for (const doc of (xd.docs || [])) {
      const root = byRoot(doc);
      if (!root) continue;
      const settled = xd.inError === "mutual" || xd.inError === doc;
      const cls = settled ? "fc-mark fc-xd fc-xd-err" : "fc-mark fc-xd";
      const inErrBit = xd.inError === "mutual" ? "mutual contradiction" : `in error: ${xd.inError}`;
      const title = `${xdId} · cross-doc contradiction (${pair}) — ${inErrBit} — click for details`;
      for (const sel of ((xd.selections || {})[doc] || [])) {
        for (const range of findTextRanges(root, sel)) wrapRangeCrossDoc(range, cls, xdId, doc, title);
      }
    }
  }

  function fcCrossDocSection(crossDoc) {
    const section = document.createElement("div");
    section.className = "fc-crossdoc";
    const upheld = [];
    const dismissed = [];
    crossDoc.forEach((xd, i) => (xd.upheld ? upheld : dismissed).push([xd, `XD${i + 1}`]));

    const header = document.createElement("div");
    header.className = "fc-crossdoc-header";
    header.textContent = `Cross-document findings (${upheld.length})`;
    section.appendChild(header);

    for (const [xd, id] of upheld) section.appendChild(fcCrossDocCard(xd, id));

    if (dismissed.length) {
      const dis = document.createElement("details");
      dis.className = "fc-xd-dismissed";
      dis.innerHTML = `<summary>Dismissed seeds (${dismissed.length})</summary>` +
        dismissed.map(([xd, id]) =>
          `<div class="fc-xd-dismissed-row"><span class="fc-step-label">${escHtml(id)}</span> ${escHtml(xd.title || "")}<span class="fc-xd-dismiss-reason">${escHtml(xd.dismissReason || "")}</span></div>`
        ).join("");
      section.appendChild(dis);
    }
    return section;
  }

  function fcCrossDocCard(xd, id) {
    const card = document.createElement("details");
    card.className = "fc-finding fc-xd-card";
    card.dataset.fcXd = id;
    const pair = (xd.docs || []).join(" ↔ ");
    const inErrBit = xd.inError === "mutual" ? "mutual" : `in error: ${xd.inError || "?"}`;
    const disproof = xd.disproof || {};
    const sels = xd.selections || {};
    const jumpBtns = (xd.docs || []).map((d) =>
      `<button type="button" class="fc-jump-btn" data-fc-xd-jump="${escHtml(id)}" data-fc-xd-doc="${escHtml(d)}">Show in ${escHtml(d)} →</button>`
    ).join(" ");
    const quotes = (xd.docs || []).map((d) => {
      const q = (sels[d] || []).join(" /// ");
      return q ? `<div class="fc-field"><span class="fc-field-name">${escHtml(d)} says</span>${escHtml(truncate(q, 220))}</div>` : "";
    }).join("");

    card.innerHTML = `
      <summary>
        <span class="fc-chip fc-chip-xd">cross-doc</span>
        <span class="fc-finding-label">${escHtml(pair)}</span>
        <span class="fc-finding-class">${escHtml(inErrBit)}</span>
      </summary>
      <div class="fc-finding-body">
        ${xd.title ? `<div class="fc-field"><span class="fc-field-name">Contradiction</span>${escHtml(xd.title)}</div>` : ""}
        ${quotes}
        ${disproof.rationale ? `<div class="fc-field"><span class="fc-field-name">Rationale</span>${escHtml(disproof.rationale)}</div>` : ""}
        ${disproof.derivation ? `<div class="fc-field"><span class="fc-field-name">Derivation</span><pre class="fc-derivation">${escHtml(disproof.derivation)}</pre></div>` : ""}
        ${typeof xd.agreement === "number" ? `<div class="fc-field fc-xd-agreement">vennr agreement ${xd.agreement}</div>` : ""}
        <div>${jumpBtns}</div>
      </div>
    `;
    return card;
  }

  function fcFocusXdCard(id) {
    const card = document.querySelector(`.fc-xd-card[data-fc-xd="${CSS.escape(id)}"]`);
    if (!card) return;
    card.open = true;
    card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    card.classList.add("fc-flash");
    setTimeout(() => card.classList.remove("fc-flash"), 1200);
  }

  function fcFocusXdMarks(id, doc) {
    const all = [...document.querySelectorAll(`.fc-mark[data-fc-xd="${CSS.escape(id)}"]`)];
    const inDoc = doc ? all.filter((m) => m.dataset.fcXdDoc === doc) : all;
    if (!inDoc.length) return;
    inDoc[0].scrollIntoView({ behavior: "smooth", block: "center" });
    document.querySelectorAll(".fc-mark.fc-active").forEach((m) => m.classList.remove("fc-active"));
    inDoc.forEach((m) => m.classList.add("fc-active"));
  }

  // Disproof card for a verified error (plan §10): claim, true alternative /
  // existence proof, evidence (sources, premises, derivation).
  function fcFindingCard(step) {
    const card = document.createElement("details");
    card.className = "fc-finding";
    card.dataset.fcLabel = step.label;
    const cand = step.candidate || {};
    const disproof = cand.disproof || {};
    const ev = disproof.evidence || {};

    const sources = (ev.sources || []).map((s) => {
      if (typeof s === "string") return `<div class="fc-ev-source">${escHtml(s)}</div>`;
      const url = s.url || s.link || "";
      const title = s.title || url || "source";
      const quote = s.quote ? `<blockquote>${escHtml(s.quote)}</blockquote>` : "";
      return `<div class="fc-ev-source">${url ? `<a href="${escHtml(url)}" target="_blank" rel="noopener">${escHtml(title)}</a>` : escHtml(title)}${quote}</div>`;
    }).join("");
    const premises = (ev.premises || []).map((p) => `<li>${escHtml(typeof p === "string" ? p : JSON.stringify(p))}</li>`).join("");

    card.innerHTML = `
      <summary>
        <span class="fc-chip fc-chip-error">error</span>
        <span class="fc-finding-label">${escHtml(step.label)}</span>
        ${cand.escalated ? '<span class="fc-chip fc-chip-escalated" title="verification escalated through bounded web-search hops (SAFE)">escalated search</span>' : ""}
        <span class="fc-finding-class">${escHtml(step.class || "")}${step.phase === 2 ? " · phase 2" : ""}</span>
      </summary>
      <div class="fc-finding-body">
        <div class="fc-field"><span class="fc-field-name">Claim</span>${escHtml(step.claim || "")}</div>
        ${cand.summary ? `<div class="fc-field"><span class="fc-field-name">Finding</span>${escHtml(cand.summary)}</div>` : ""}
        ${disproof.trueAlternative ? `<div class="fc-field fc-true-alt"><span class="fc-field-name">True alternative</span>${escHtml(disproof.trueAlternative)}<div class="fc-scope-note">corrects only the disproven sub-claim — not the step's conclusion</div></div>` : ""}
        ${disproof.existenceProof ? `<div class="fc-field"><span class="fc-field-name">Existence proof</span>${escHtml(disproof.existenceProof)}</div>` : ""}
        ${ev.derivation ? `<div class="fc-field"><span class="fc-field-name">Derivation</span><pre class="fc-derivation">${escHtml(ev.derivation)}</pre></div>` : ""}
        ${premises ? `<div class="fc-field"><span class="fc-field-name">Premises</span><ul class="fc-premises">${premises}</ul></div>` : ""}
        ${sources ? `<div class="fc-field"><span class="fc-field-name">Sources</span>${sources}</div>` : ""}
        ${step.prunedDownstream ? `<div class="fc-field fc-pruned-note">${step.prunedDownstream} downstream step${step.prunedDownstream !== 1 ? "s" : ""} not checked in this error's derivation shadow</div>` : ""}
        <button type="button" class="fc-jump-btn" data-fc-jump="${escHtml(step.label)}">Show in document →</button>
      </div>
    `;
    return card;
  }

  // Collapsible full step list, grouped per document, in document order.
  function fcAllStepsList(steps, promptSteps, documents) {
    const wrap = document.createElement("details");
    wrap.className = "fc-all-steps";
    const total = steps.length + promptSteps.length;
    const groups = documents.map((d) => ({
      label: `Document ${d.label}`,
      steps: steps.filter((s) => s.doc === d.label),
    }));
    if (promptSteps.length) groups.push({ label: "Prompt", steps: promptSteps });

    const rows = groups.map((g) => {
      const items = g.steps.map((s) => {
        const meta = FC_VERDICT_META[s.verdict] || FC_VERDICT_META["uncheckable"];
        const reason = s.verdictReason ? ` title="${escHtml(s.verdictReason)}"` : "";
        return `<div class="fc-step-row" data-fc-jump="${escHtml(s.label)}"${reason}>
          <span class="fc-chip fc-chip-${escHtml(s.verdict)}">${escHtml(meta.chip)}</span>
          <span class="fc-step-label">${escHtml(s.label)}</span>
          <span class="fc-step-claim">${escHtml(truncate(s.claim || "", 90))}</span>
        </div>`;
      }).join("");
      return `<div class="fc-step-group"><div class="fc-step-group-title">${escHtml(g.label)}</div>${items}</div>`;
    }).join("");

    wrap.innerHTML = `<summary>All steps (${total})</summary><div class="fc-step-list">${rows}</div>`;
    return wrap;
  }

  function fcLegend() {
    const el = document.createElement("div");
    el.className = "fc-legend";
    el.innerHTML = `
      <span class="fc-mark fc-error">error</span>
      <span class="fc-mark fc-clean">no error found</span>
      <span class="fc-mark fc-uncheckable">uncheckable</span>
      <span class="fc-mark fc-notchecked">not checked</span>
    `;
    return el;
  }

  function rebuildFactcheckrView() {
    renderFactcheckrResults();
    $("generation-status").style.display = "";
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.remove("stop-mode");
    $("generate-btn").classList.add("reset-mode");
    $("factcheckr-save-btn").style.display = factcheckrState.file ? "inline-block" : "none";
    $("factcheckr-load-btn").style.display = "inline-block";
    if (factcheckrState.file) updateStatus(factcheckrHeadline(factcheckrState.file), null, null);
  }

  function resetFactcheckrView() {
    factcheckrState.docs = [];
    factcheckrState.prompt = "";
    factcheckrState.file = null;
    factcheckrState.complete = false;
    const layout = $("vennr-layout");
    layout.style.display = "none";
    layout.innerHTML = "";
    layout.className = "vennr-layout";
    $("doc-panels").style.display = "";
    renderFactcheckrPanels(factcheckrState.docCount);
    $("generation-status").style.display = "none";
    $("load-last-btn").style.display = localStorage.getItem("factcheckr-last-docs") ? "inline-block" : "none";
    $("factcheckr-save-btn").style.display = "none";
    $("factcheckr-load-btn").style.display = "inline-block";
    const btn = $("generate-btn");
    btn.classList.remove("reset-mode", "stop-mode");
    $("generate-btn-text").textContent = "Factcheckr";
  }

  // ── .factcheckr file save/load (the full response object IS the format) ──
  function saveFactcheckrFile() {
    if (!factcheckrState.file) return;
    downloadText(`factcheckr-${Date.now()}.factcheckr`, JSON.stringify(factcheckrState.file, null, 2), "application/json");
  }

  function loadFactcheckrData(data, statusMsg) {
    factcheckrState.docs = (data.documents || []).map((d) => d.text || "");
    factcheckrState.docCount = Math.max(1, factcheckrState.docs.length);
    // The response echoes the prompt since 44e2b2b; _guiPrompt is the legacy
    // GUI-only shim from files saved before that — read it, never write it.
    factcheckrState.prompt = (data.prompt && data.prompt.text) || data._guiPrompt || "";
    factcheckrState.file = data;
    factcheckrState.complete = true;
    switchMode("factcheckr");
    if (statusMsg) updateStatus(statusMsg, null, null);
  }

  function loadFactcheckrFile(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      let data;
      try { data = JSON.parse(e.target.result); }
      catch (err) { alert("Invalid file: could not parse JSON."); return; }
      if (data.format !== "factcheckr" || !Array.isArray(data.documents) || !Array.isArray(data.steps)) {
        alert("Invalid .factcheckr file: missing format, documents, or steps.");
        return;
      }
      dismissExampleBanner();
      loadFactcheckrData(data, `Loaded ${data.steps.length} step${data.steps.length !== 1 ? "s" : ""} across ${data.documents.length} document${data.documents.length !== 1 ? "s" : ""} from file.`);
    };
    reader.readAsText(file);
  }

  // ═════════════════════════════════════════════════════════════════════
  // DEPENDR MODE — dependency outline over atomizr-level chunks
  // (dependr-plan.md; pure logic in public/dependr-core.js)
  // ═════════════════════════════════════════════════════════════════════

  // Single full-width input panel (one document, like atomizr).
  function renderDependrInput() {
    const container = $("doc-panels");
    container.style.gridTemplateColumns = "1fr";
    container.innerHTML = `
      <div class="doc-panel" id="dependr-panel">
        <div class="panel-header"><span class="panel-label">Document</span></div>
        <textarea id="dependr-doc-input" class="doc-input" placeholder="Enter or paste a document (or drop a PDF) — it will be chunked at the selected atomizr level and outlined by logical dependency: independent chunks become roots; each chunk hangs under the one it most depends on…" spellcheck="false"></textarea>
        <div id="dependr-doc-rendered" class="doc-rendered" tabindex="0" role="region" aria-label="Text" style="display:none"></div>
      </div>
    `;
    if (dependrState.substrateReady && dependrState.doc) {
      const ta = $("dependr-doc-input");
      if (ta) ta.value = dependrState.doc;
    }
  }

  // Sidebar ("Outline") + source panel; the chunk panel is (re)built by
  // renderDependrOutline once chunks exist. Mirrors buildAtomizrLayout.
  function buildDependrLayout() {
    $("doc-panels").style.display = "none";
    const layout = $("vennr-layout");
    layout.style.display = "flex";
    layout.innerHTML = "";

    cleanupVennrSidebar();
    document.body.classList.add("vennr-active");

    const sidebar = document.createElement("div");
    sidebar.id = "vennr-sidebar";
    sidebar.className = "vennr-sidebar";

    const sidebarHeader = document.createElement("div");
    sidebarHeader.className = "vennr-sidebar-header";
    const sidebarTitle = document.createElement("span");
    sidebarTitle.className = "vennr-sidebar-title";
    sidebarTitle.textContent = "Outline";
    const sidebarToggle = document.createElement("button");
    sidebarToggle.className = "vennr-sidebar-toggle";
    sidebarToggle.title = "Toggle sidebar";
    sidebarToggle.textContent = "◀";
    let _sidebarExpandedWidth = 300;
    sidebarToggle.addEventListener("click", () => {
      const collapsed = sidebar.classList.toggle("collapsed");
      sidebarToggle.textContent = collapsed ? "▶" : "◀";
      if (collapsed) _sidebarExpandedWidth = parseInt(sidebar.style.width) || 300;
      const w = collapsed ? 36 : _sidebarExpandedWidth;
      sidebar.style.width = w + "px";
      setSidebarMargin(w);
    });
    sidebarHeader.appendChild(sidebarTitle);
    sidebarHeader.appendChild(sidebarToggle);
    sidebar.appendChild(sidebarHeader);

    const sidebarContent = document.createElement("div");
    sidebarContent.className = "vennr-sidebar-content";
    sidebarContent.id = "vennr-sidebar-content";
    sidebar.appendChild(sidebarContent);

    const resizeHandle = document.createElement("div");
    resizeHandle.className = "vennr-sidebar-resize";
    sidebar.appendChild(resizeHandle);
    resizeHandle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      resizeHandle.classList.add("dragging");
      sidebar.style.transition = "none";
      const onMove = (ev) => {
        const w = Math.max(140, Math.min(600, ev.clientX));
        sidebar.style.width = w + "px";
        setSidebarMargin(w);
      };
      const onUp = () => {
        resizeHandle.classList.remove("dragging");
        sidebar.style.transition = "";
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        const w = parseInt(sidebar.style.width);
        if (w > 80) {
          _sidebarExpandedWidth = w;
          sidebar.classList.remove("collapsed");
          sidebarToggle.textContent = "◀";
        }
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });

    document.body.appendChild(sidebar);
    setSidebarMargin(300);
    foldSidebarOnPhone();

    const panelsContainer = document.createElement("div");
    panelsContainer.id = "vennr-doc-panels";
    panelsContainer.className = "vennr-doc-panels";

    const panelA = document.createElement("div");
    panelA.className = "vennr-doc-panel";
    panelA.innerHTML = `
      <div class="panel-header"><span class="panel-label">Document — original</span>${panelCopyBtnHTML()}</div>
      <div class="doc-rendered" tabindex="0" role="region" aria-label="Text" id="vennr-doc-0" style="display:block">${renderMarkdown(dependrState.doc)}</div>
    `;
    wirePanelCopy(panelA, dependrState.doc);
    panelsContainer.appendChild(panelA);
    layout.appendChild(panelsContainer);
  }

  // ── Rendering model: root hues + depth alpha (plan §10) ──
  //
  // Root i of R gets an evenly-spaced hue (max 12 distinct hues; further
  // roots repeat the wheel at stepped-down lightness rather than shrinking
  // hue gaps below ~30°). A chunk's fill alpha decays with primary-link
  // depth: 0.42 × 0.72^d, floored at 0.10. Tree membership and depth stay
  // fully redundant in the sidebar (indentation, counts), so color is never
  // the sole channel.
  let _dependrColorByUid = new Map();   // ordinal -> hsla fill
  let _dependrChunkByUid = new Map();   // ordinal -> chunk
  let _dependrChildren = new Map();     // chunk id -> [child ids]
  let _dependrSecByFrom = new Map();    // chunk id -> [secondary links]

  function dependrColor(rootIdx, rootCount, depth, alphaOverride) {
    const maxHues = Math.min(Math.max(rootCount, 1), 12);
    const hue = Math.round((rootIdx % maxHues) * 360 / maxHues);
    const light = Math.max(30, 50 - 12 * Math.floor(rootIdx / maxHues));
    const alpha = alphaOverride != null ? alphaOverride
      : Math.max(0.42 * Math.pow(0.72, depth || 0), 0.10);
    return `hsla(${hue}, 65%, ${light}%, ${alpha})`;
  }

  function dependrUidOf(chunkId) { return parseInt(String(chunkId).slice(1), 10); }

  // Rebuild source-panel highlights, the chunk panel, the sidebar forest,
  // and the color model from current state. Returns located span count.
  function renderDependrOutline() {
    const container = $("vennr-doc-panels");
    const docA = $("vennr-doc-0");
    if (!container || !docA) return 0;
    const chunks = dependrState.chunks;
    const forest = dependrState.forest || { parentOf: {}, roots: [], subtreeCount: {}, cycleBreaks: [] };
    const links = dependrState.linksByLevel[String(dependrState.level)] || [];

    // Color model: root index + depth per chunk.
    const depths = DependrCore.depthsOf(forest);
    const rootIdx = new Map();
    forest.roots.forEach((r, i) => rootIdx.set(r, i));
    const rootOf = {};
    const rootFor = (id) => {
      if (rootOf[id] !== undefined) return rootOf[id];
      const seen = [];
      let cur = id;
      while (forest.parentOf[cur] !== undefined && rootOf[cur] === undefined) { seen.push(cur); cur = forest.parentOf[cur]; }
      const root = rootOf[cur] !== undefined ? rootOf[cur] : cur;
      for (const s of seen) rootOf[s] = root;
      rootOf[id] = root;
      return root;
    };
    _dependrColorByUid = new Map();
    _dependrChunkByUid = new Map();
    for (const c of chunks) {
      const uid = c.ordinal;
      _dependrChunkByUid.set(uid, c);
      _dependrColorByUid.set(uid,
        dependrColor(rootIdx.get(rootFor(c.id)) || 0, forest.roots.length, depths[c.id] || 0));
    }
    _dependrChildren = new Map();
    for (const child of Object.keys(forest.parentOf)) {
      const p = forest.parentOf[child];
      if (!_dependrChildren.has(p)) _dependrChildren.set(p, []);
      _dependrChildren.get(p).push(child);
    }
    for (const arr of _dependrChildren.values()) arr.sort((a, b) => dependrUidOf(a) - dependrUidOf(b));
    _dependrSecByFrom = new Map();
    const primaryByFrom = new Map();
    for (const l of links) {
      if (l.rank === "secondary") {
        if (!_dependrSecByFrom.has(l.from)) _dependrSecByFrom.set(l.from, []);
        _dependrSecByFrom.get(l.from).push(l);
      } else if (l.rank === "primary") primaryByFrom.set(l.from, l);
    }
    for (const arr of _dependrSecByFrom.values()) arr.sort((a, b) => a.order - b.order);

    // Source panel: fresh markdown, then wrap every chunk's ground spans.
    docA.innerHTML = renderMarkdown(dependrState.doc);
    let located = 0;
    for (const c of chunks) {
      const color = _dependrColorByUid.get(c.ordinal);
      let any = false;
      for (const span of (c.groundSpans || [])) {
        const ranges = findTextRanges(docA, span);
        if (ranges.length) any = true;
        for (const range of ranges) wrapRangeSegmented(range, c.ordinal, color);
      }
      c.found = any;
      if (any) located++;
    }

    // Chunk panel: the selected grain, one colored line per chunk.
    [...container.querySelectorAll(".dependr-chunk-panel")].forEach((p) => p.remove());
    const panel = document.createElement("div");
    panel.className = "vennr-doc-panel dependr-chunk-panel";
    panel.innerHTML =
      `<div class="panel-header"><span class="panel-label">Level ${dependrState.level} chunks (${chunks.length})</span>${panelCopyBtnHTML()}</div>` +
      `<div class="doc-rendered" tabindex="0" role="region" aria-label="Text" id="dependr-chunk-box" style="display:block"></div>`;
    wirePanelCopy(panel, chunks.map((c) => c.id + ": " + c.sentence).join("\n"));
    container.appendChild(panel);
    const box = $("dependr-chunk-box");
    box.innerHTML = chunks.map((c) => {
      const prim = primaryByFrom.get(c.id);
      const title = prim ? `${c.id} ← ${prim.to} · ${prim.why}` : `${c.id} — independent (root)`;
      return `<div class="doc-line"><span class="dependr-chunk-id">${c.id}</span> <mark class="hilink-mark" data-hilink-id="${c.ordinal}" title="${escHtml(title)}" style="background-color:${_dependrColorByUid.get(c.ordinal)}">${escHtml(c.sentence)}</mark></div>`;
    }).join("");

    dependrState.sidebarChecked = new Set(chunks.map((c) => c.ordinal));
    dependrState.selected = null;
    renderDependrTree(primaryByFrom);
    updateDependrHighlights();
    return located;
  }

  // ── Sidebar forest ──

  function dependrSubtreeUids(chunkId) {
    const out = new Set([dependrUidOf(chunkId)]);
    const stack = [chunkId];
    while (stack.length) {
      const id = stack.pop();
      for (const ch of (_dependrChildren.get(id) || [])) {
        out.add(dependrUidOf(ch));
        stack.push(ch);
      }
    }
    return out;
  }

  function renderDependrTree(primaryByFrom) {
    const sidebar = $("vennr-sidebar-content");
    if (!sidebar) return;
    sidebar.innerHTML = "";
    const forest = dependrState.forest;
    const chunks = dependrState.chunks;
    if (!forest || !chunks.length) return;

    const allUids = new Set(chunks.map((c) => c.ordinal));
    const rootWrap = document.createElement("div");
    rootWrap.className = "atomizr-node-wrap";
    const rootRow = document.createElement("div");
    rootRow.className = "vennr-item atomizr-node atomizr-group";
    rootRow.style.paddingLeft = "10px";
    const rootCaret = document.createElement("span");
    rootCaret.className = "atomizr-node-caret expanded";
    rootCaret.textContent = "▶";
    const rootCb = document.createElement("input");
    rootCb.type = "checkbox";
    rootCb.className = "vennr-item-checkbox";
    const rootSwatch = document.createElement("span");
    rootSwatch.className = "vennr-item-swatch";
    rootSwatch.style.visibility = "hidden";
    const rootLabel = document.createElement("span");
    rootLabel.className = "vennr-item-label";
    rootLabel.innerHTML = `<span class="vennr-item-title">Outline (${chunks.length} chunks · ${forest.roots.length} roots)</span>`;
    rootRow.appendChild(rootCaret);
    rootRow.appendChild(rootCb);
    rootRow.appendChild(rootSwatch);
    rootRow.appendChild(rootLabel);
    rootWrap.appendChild(rootRow);
    const rootChildren = document.createElement("div");
    rootChildren.className = "atomizr-children";
    for (const r of forest.roots) rootChildren.appendChild(buildDependrTreeNode(r, 1, primaryByFrom));
    rootWrap.appendChild(rootChildren);
    rootCaret.addEventListener("click", (e) => {
      e.stopPropagation();
      const expanded = rootCaret.classList.toggle("expanded");
      rootChildren.style.display = expanded ? "" : "none";
    });
    rootCb.addEventListener("change", () => {
      dependrState.sidebarChecked = rootCb.checked ? new Set(allUids) : new Set();
      refreshDependrTreeStates();
      updateDependrHighlights();
    });
    rootRow.addEventListener("click", (e) => {
      if (e.target === rootCb || e.target === rootCaret) return;
      rootCb.checked = !rootCb.checked;
      rootCb.dispatchEvent(new Event("change"));
    });
    sidebar.appendChild(rootWrap);
    refreshDependrTreeStates();
  }

  function buildDependrTreeNode(chunkId, depth, primaryByFrom) {
    const uid = dependrUidOf(chunkId);
    const chunk = _dependrChunkByUid.get(uid);
    const forest = dependrState.forest;
    const childIds = _dependrChildren.get(chunkId) || [];
    const secs = _dependrSecByFrom.get(chunkId) || [];
    const prim = primaryByFrom.get(chunkId);
    const count = (forest.subtreeCount && forest.subtreeCount[chunkId]) || 0;

    const wrap = document.createElement("div");
    wrap.className = "atomizr-node-wrap";
    const row = document.createElement("div");
    row.className = "vennr-item atomizr-node dependr-node" + (chunk && !chunk.found ? " atomizr-missed" : "");
    row.dataset.chunkId = chunkId;
    row.style.paddingLeft = (10 + depth * 16) + "px";

    const caret = document.createElement("span");
    caret.className = "atomizr-node-caret" + (childIds.length ? " expanded" : " leaf");
    caret.textContent = childIds.length ? "▶" : "";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "vennr-item-checkbox";

    const swatch = document.createElement("span");
    swatch.className = "vennr-item-swatch";
    swatch.style.backgroundColor = _dependrColorByUid.get(uid) || "transparent";

    const labelWrap = document.createElement("span");
    labelWrap.className = "vennr-item-label";
    const labelText = document.createElement("span");
    labelText.className = "vennr-item-title";
    labelText.textContent = chunk ? chunk.sentence : chunkId;
    const hoverBits = [chunkId];
    if (prim) hoverBits.push(`← ${prim.to}: ${prim.why}`);
    else hoverBits.push("independent (root)");
    if (chunk && !chunk.found) hoverBits.push("(spans not located in source)");
    labelText.title = hoverBits.join("  ·  ");
    labelWrap.appendChild(labelText);
    if (count > 0) {
      const cnt = document.createElement("span");
      cnt.className = "dependr-count";
      cnt.textContent = ` (${count})`;
      cnt.title = `${count} chunk${count !== 1 ? "s" : ""} depend${count === 1 ? "s" : ""} on this one (transitively)`;
      labelWrap.appendChild(cnt);
    }
    if (chunk && chunk.elicitation && chunk.elicitation !== "ok") {
      const flag = document.createElement("span");
      flag.className = "dependr-flag";
      flag.textContent = " ⚠";
      flag.title = chunk.elicitation === "failed"
        ? "Dependency elicitation failed for this chunk's batch — shown as a root, not a guess."
        : "The model omitted this chunk from its reply — shown as a root, not a guess.";
      labelWrap.appendChild(flag);
    }
    if (secs.length) {
      const badge = document.createElement("span");
      badge.className = "dependr-badge";
      badge.textContent = secs.some((l) => l.demoted) ? `⇢${secs.length}↺` : `⇢${secs.length}`;
      badge.title = "Show secondary dependencies (click)";
      badge.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleDependrSelection(chunkId, wrap, prim, secs);
      });
      labelWrap.appendChild(badge);
    }

    row.appendChild(caret);
    row.appendChild(checkbox);
    row.appendChild(swatch);
    row.appendChild(labelWrap);
    wrap.appendChild(row);

    if (childIds.length) {
      const childrenContainer = document.createElement("div");
      childrenContainer.className = "atomizr-children";
      for (const ch of childIds) childrenContainer.appendChild(buildDependrTreeNode(ch, depth + 1, primaryByFrom));
      wrap.appendChild(childrenContainer);
      caret.addEventListener("click", (e) => {
        e.stopPropagation();
        const expanded = caret.classList.toggle("expanded");
        childrenContainer.style.display = expanded ? "" : "none";
      });
    }

    checkbox.addEventListener("change", () => {
      const checked = checkbox.checked;
      for (const u of dependrSubtreeUids(chunkId)) {
        if (checked) dependrState.sidebarChecked.add(u);
        else dependrState.sidebarChecked.delete(u);
      }
      refreshDependrTreeStates();
      updateDependrHighlights();
    });
    row.addEventListener("click", (e) => {
      if (e.target === checkbox || e.target === caret || e.target.classList.contains("dependr-badge")) return;
      checkbox.checked = !checkbox.checked;
      checkbox.dispatchEvent(new Event("change"));
    });
    row.addEventListener("dblclick", (e) => {
      e.preventDefault();
      toggleDependrSelection(chunkId, wrap, prim, secs);
    });

    return wrap;
  }

  // Selecting a node (badge click / row dblclick) reveals its dependency
  // audit trail: primary + secondaries with their one-line counterfactual
  // justifications, and dotted underlines on the secondary targets in the
  // document panel. Selecting again (or another node) dismisses.
  function toggleDependrSelection(chunkId, wrap, prim, secs) {
    document.querySelectorAll(".dependr-sec-detail").forEach((el) => el.remove());
    if (dependrState.selected === chunkId) {
      dependrState.selected = null;
      updateDependrHighlights();
      return;
    }
    dependrState.selected = chunkId;
    const detail = document.createElement("div");
    detail.className = "dependr-sec-detail";
    const line = (l, prefix) => {
      const target = _dependrChunkByUid.get(dependrUidOf(l.to));
      const demoted = l.demoted ? " <span class=\"dependr-demoted\" title=\"Demoted from primary to break a dependency cycle (longest-forward rule)\">↺ cycle-break</span>" : "";
      const promoted = l.promoted ? " <span class=\"dependr-demoted\" title=\"Promoted from secondary after its sibling primary was demoted\">↥ promoted</span>" : "";
      return `<div class="dependr-sec-line">${prefix} <b>${escHtml(l.to)}</b>${demoted}${promoted} — ${escHtml(l.why)}${target ? `<div class="dependr-sec-target">${escHtml(target.sentence)}</div>` : ""}</div>`;
    };
    let html = "";
    if (prim) html += line(prim, "←");
    for (const s of secs) html += line(s, "⇢");
    if (!html) html = "<div class=\"dependr-sec-line\">Independent — no dependencies asserted.</div>";
    detail.innerHTML = html;
    wrap.insertBefore(detail, wrap.querySelector(".atomizr-children"));
    updateDependrHighlights();
  }

  function refreshDependrTreeStates() {
    const rows = document.querySelectorAll("#vennr-sidebar-content .atomizr-node");
    for (const row of rows) {
      const cb = row.querySelector("input[type=checkbox]");
      if (!cb) continue;
      const subtree = row.dataset.chunkId
        ? dependrSubtreeUids(row.dataset.chunkId)
        : new Set(dependrState.chunks.map((c) => c.ordinal));
      let checked = 0;
      for (const u of subtree) if (dependrState.sidebarChecked.has(u)) checked++;
      cb.checked = subtree.size > 0 && checked === subtree.size;
      cb.indeterminate = checked > 0 && checked < subtree.size;
    }
  }

  // Paint all dependr marks (source + chunk panel) from the color model and
  // visibility set; dotted secondary underlines follow the selection. dependr
  // owns its painting — the shared updateHighlightVisibility's palette does
  // not apply here.
  function updateDependrHighlights() {
    const marks = document.querySelectorAll("#vennr-doc-panels mark.hilink-mark");
    const secTargets = new Map(); // uid -> underline color
    if (dependrState.selected) {
      for (const l of (_dependrSecByFrom.get(dependrState.selected) || [])) {
        const uid = dependrUidOf(l.to);
        const fill = _dependrColorByUid.get(uid) || "hsla(0, 0%, 50%, 0.4)";
        secTargets.set(uid, fill.replace(/[\d.]+\)$/, "0.9)"));
      }
    }
    for (const mark of marks) {
      const uid = parseInt(mark.dataset.hilinkId, 10);
      if (!_dependrChunkByUid.has(uid)) continue;
      mark.style.backgroundColor = dependrState.sidebarChecked.has(uid)
        ? _dependrColorByUid.get(uid) : "transparent";
      if (secTargets.has(uid)) {
        mark.classList.add("dependr-sec-underline");
        mark.style.borderBottomColor = secTargets.get(uid);
      } else {
        mark.classList.remove("dependr-sec-underline");
        mark.style.borderBottomColor = "";
      }
    }
  }

  // ── Substrate + elicitation ──

  // Extend the main-track summary levels until 1 + levels.length >= target
  // (or a round exhausts/stops reducing). Returns the effective level.
  async function ensureDependrLevels(target, sig) {
    while (1 + dependrState.levels.length < target) {
      const priorArr = dependrState.levels.length
        ? dependrState.levels[dependrState.levels.length - 1]
        : dependrState.atoms;
      if (priorArr.length <= 1) break;
      updateStatus(`Summarizing to level ${2 + dependrState.levels.length} of ${target}…`, null, null);
      const data = await callSummarizeApi(priorArr.map((a) => a.sentence), sig);
      dependrState.callCount.summarize++;
      const priorLen = priorArr.length;
      const summaries = (data.summaries || []).map((s, i) => ({
        id: i,
        ordinal: typeof s.ordinal === "number" ? s.ordinal : i,
        sentence: s.sentence || "(none)",
        sources: Array.isArray(s.sources)
          ? s.sources.filter((n) => Number.isInteger(n) && n >= 0 && n < priorLen)
          : [],
      }));
      if (!summaries.length || summaries.length >= priorLen) break;
      dependrState.levels.push(summaries);
      if (summaries.length <= 1) break;
    }
    return Math.min(target, 1 + dependrState.levels.length);
  }

  // Elicit links for the current chunks (temperature 0 per the project
  // constraint), resolve the forest, and store both under the level key.
  async function runDependrElicitation(chunks, level, sig) {
    const total = Math.ceil(chunks.length / DependrCore.DEFAULTS.linkBatchK) || 1;
    let done = 0;
    updateStatus(`Mapping dependencies — ${chunks.length} chunks, batch 0/${total}…`, null, null);
    const { links, batchErrors } = await DependrCore.runLink(chunks,
      (p) => callOpenRouter(p, sig, { temperature: 0 }),
      {
        counters: dependrState.callCount,
        onBatchDone: () => {
          done++;
          updateStatus(`Mapping dependencies — ${chunks.length} chunks, batch ${done}/${total}…`, null, null);
        },
      });
    const forest = DependrCore.resolveForest(chunks, links);
    dependrState.linksByLevel[String(level)] = links;
    dependrState.chunks = chunks;
    dependrState.forest = forest;
    dependrState._batchErrors = batchErrors || [];
    return forest;
  }

  function dependrStatusLine() {
    const f = dependrState.forest || { roots: [], cycleBreaks: [] };
    const links = dependrState.linksByLevel[String(dependrState.level)] || [];
    const prim = links.filter((l) => l.rank === "primary").length;
    const sec = links.length - prim;
    const flagged = dependrState.chunks.filter((c) => c.elicitation && c.elicitation !== "ok").length;
    const bits = [
      `${dependrState.chunks.length} chunks @ level ${dependrState.level}`,
      `${f.roots.length} root${f.roots.length !== 1 ? "s" : ""}`,
      `${prim} primary + ${sec} secondary link${sec !== 1 ? "s" : ""}`,
    ];
    if (f.cycleBreaks.length) bits.push(`${f.cycleBreaks.length} cycle${f.cycleBreaks.length !== 1 ? "s" : ""} broken`);
    if (flagged) bits.push(`⚠ ${flagged} unresolved (shown as roots)`);
    const be = dependrState._batchErrors || [];
    if (be.length) bits.push(`⚠ ${be.length} batch${be.length !== 1 ? "es" : ""} failed — first: ${be[0].error}`);
    return bits.join(" · ") + ".";
  }

  async function startDependrGeneration() {
    dismissExampleBanner();
    let doc = $("dependr-doc-input") ? $("dependr-doc-input").value.trim() : "";
    const pdf = prepFiles.get("dependr-doc-input") || null;
    if (!doc && !pdf) { alert("Please enter a document or drop a PDF to outline."); return; }
    const cleanFirst = !!($("dependr-clean-first") && $("dependr-clean-first").checked);

    if (!readyToAsk()) return;

    // Imported .atomizr substrate stays valid only while the text is untouched.
    const useImported = dependrState.substrateReady && !pdf &&
      doc === (dependrState.doc || "").trim();
    if (!useImported) {
      dependrState.substrateReady = false;
      dependrState.atoms = [];
      dependrState.levels = [];
      dependrState.atomsMeta = [];
      dependrState.levelsMeta = [];
      dependrState.source = pdf ? "pdf" : "paste";
    }
    dependrState.doc = doc;
    dependrState.linksByLevel = {};
    dependrState.forest = null;
    dependrState.chunks = [];
    dependrState.selected = null;
    dependrState.callCount = { link: 0, retries: 0, atomizr: 0, summarize: 0 };
    dependrState._batchErrors = [];
    dependrState.complete = false;
    if (doc) { try { localStorage.setItem("dependr-last-doc", JSON.stringify({ doc })); } catch (e) { /* ignore */ } }

    state.generating = true;
    state.abortController = new AbortController();
    buildDependrLayout();
    $("generate-btn-text").textContent = "Stop";
    $("generate-btn").classList.add("stop-mode");
    $("header-stop-btn").style.display = "inline-block";
    $("generation-status").style.display = "block";

    // Stage tag so a failure names where it died ("failed to fetch" alone is
    // undiagnosable — field lesson from the first live test, 2026-07-08).
    let stage = "prep";
    try {
      const sig = state.abortController.signal;
      const mapAtoms = (arr) => (arr || []).map((a, i) => ({
        id: i,
        ordinal: typeof a.ordinal === "number" ? a.ordinal : i,
        sentence: a.sentence || "(none)",
        spans: Array.isArray(a.spans) ? a.spans.filter(Boolean) : (a.spans ? [a.spans] : []),
      }));

      if (!useImported) {
        // Substrate: same prep plumbing as the atomizr mode (PDF ingestion,
        // optional clean-first), then atomize.
        if (pdf) {
          if (cleanFirst) {
            stage = "cleanr (PDF)";
            updateStatus(`Cleaning ${pdf.name} before atomizing…`, null, null);
            const { doc: cdoc } = await runCleanrToStrings(pdf, sig);
            doc = (cleanrMainText(cdoc) || "").trim() || doc;
          } else {
            stage = "PDF extract";
            updateStatus(`Extracting ${pdf.name}…`, null, null);
            doc = (((await callSpineApi(pdf, sig)).text) || "").trim() || doc;
          }
          dependrState.doc = doc;
        } else if (cleanFirst) {
          stage = "cleanr";
          updateStatus("Cleaning before atomizing…", null, null);
          const cleaned = await callCleanrApi(doc, sig);
          doc = (cleaned.body || "").trim() || doc;
          dependrState.doc = doc;
        }
        const src = $("vennr-doc-0");
        if (src) src.innerHTML = renderMarkdown(doc);
        stage = "atomizr";
        updateStatus("Atomizing (level-1 chunks)…", null, null);
        const data = await callAtomizrApi(doc, sig);
        dependrState.callCount.atomizr++;
        dependrState.atoms = mapAtoms(data.atoms);
        dependrState.atomsMeta = mapAtoms(data.references);
      }
      if (!dependrState.atoms.length) throw new Error("Atomizr produced no atoms to outline.");

      stage = "summarize";
      const eff = await ensureDependrLevels(dependrState.level, sig);
      if (eff !== dependrState.level) {
        dependrState.level = eff;
        $("dependr-level-select").value = String(eff);
      }
      const chunks = DependrCore.chunksAtLevel(
        { atoms: dependrState.atoms, levels: dependrState.levels }, dependrState.level);
      stage = "link elicitation";
      await runDependrElicitation(chunks, dependrState.level, sig);
      dependrState.complete = true;
      dependrState.substrateReady = true; // level switches reuse this substrate
      stage = "render";
      const located = renderDependrOutline();
      updateStatus(dependrStatusLine() + ` · ${located} chunk${located !== 1 ? "s" : ""} grounded.`, null, null);
    } catch (e) {
      if (e.name === "AbortError") updateStatus("Stopped.", null, null);
      else { console.error("Dependr error at stage " + stage + ":", e); updateStatus(`Error (${stage}): ${e.message}`, null, null); }
    }

    state.generating = false;
    state.abortController = null;
    $("header-stop-btn").style.display = "none";
    $("generation-status").style.display = "";
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.remove("stop-mode");
    $("generate-btn").classList.add("reset-mode");
    $("dependr-save-btn").style.display = dependrState.complete ? "inline-block" : "none";
    $("dependr-load-btn").style.display = "inline-block";
    $("dependr-import-btn").style.display = "inline-block";
    requestAnimationFrame(setupParallax);
  }

  // Level switch after a run: extend the substrate if needed, reuse cached
  // links for already-elicited grains, otherwise re-elicit (plan §9 —
  // re-elicitation at the displayed grain; the substrate never regenerates).
  async function dependrSwitchLevel(target) {
    if (!dependrState.complete || state.generating) return;
    state.generating = true;
    state.abortController = new AbortController();
    $("generate-btn-text").textContent = "Stop";
    $("generate-btn").classList.remove("reset-mode");
    $("generate-btn").classList.add("stop-mode");
    $("generation-status").style.display = "block";
    let stage = "summarize";
    try {
      const sig = state.abortController.signal;
      const eff = await ensureDependrLevels(target, sig);
      if (eff !== target) $("dependr-level-select").value = String(eff);
      dependrState.level = eff;
      const chunks = DependrCore.chunksAtLevel(
        { atoms: dependrState.atoms, levels: dependrState.levels }, eff);
      const cached = dependrState.linksByLevel[String(eff)];
      if (cached) {
        stage = "render";
        dependrState.chunks = chunks;
        dependrState.forest = DependrCore.resolveForest(chunks, cached);
        dependrState._batchErrors = [];
      } else {
        stage = "link elicitation";
        await runDependrElicitation(chunks, eff, sig);
        stage = "render";
      }
      const located = renderDependrOutline();
      updateStatus(dependrStatusLine() + ` · ${located} chunk${located !== 1 ? "s" : ""} grounded.`, null, null);
    } catch (e) {
      if (e.name === "AbortError") updateStatus("Stopped.", null, null);
      else { console.error("Dependr level switch error at stage " + stage + ":", e); updateStatus(`Error (${stage}): ${e.message}`, null, null); }
    }
    state.generating = false;
    state.abortController = null;
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.remove("stop-mode");
    $("generate-btn").classList.add("reset-mode");
    requestAnimationFrame(setupParallax);
  }

  function rebuildDependrView() {
    buildDependrLayout();
    const located = renderDependrOutline();
    updateStatus(dependrStatusLine() + ` · ${located} chunk${located !== 1 ? "s" : ""} grounded.`, null, null);
    $("generation-status").style.display = "";
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.add("reset-mode");
    $("dependr-save-btn").style.display = "inline-block";
    $("dependr-load-btn").style.display = "inline-block";
    $("dependr-import-btn").style.display = "inline-block";
    requestAnimationFrame(setupParallax);
  }

  function resetDependrView() {
    if (_parallaxCleanup) { _parallaxCleanup(); _parallaxCleanup = null; }
    dependrState.doc = "";
    dependrState.atoms = [];
    dependrState.levels = [];
    dependrState.atomsMeta = [];
    dependrState.levelsMeta = [];
    dependrState.chunks = [];
    dependrState.linksByLevel = {};
    dependrState.forest = null;
    dependrState.sidebarChecked = new Set();
    dependrState.selected = null;
    dependrState.substrateReady = false;
    dependrState._batchErrors = [];
    dependrState.complete = false;
    cleanupVennrSidebar();
    $("vennr-layout").style.display = "none";
    $("vennr-layout").innerHTML = "";
    $("doc-panels").style.display = "";
    renderDependrInput();
    $("generation-status").style.display = "none";
    $("load-last-btn").style.display = localStorage.getItem("dependr-last-doc") ? "inline-block" : "none";
    $("dependr-save-btn").style.display = "none";
    $("dependr-load-btn").style.display = "inline-block";
    $("dependr-import-btn").style.display = "inline-block";
    const btn = $("generate-btn");
    btn.classList.remove("reset-mode", "stop-mode");
    $("generate-btn-text").textContent = "Dependr";
  }

  // ── .dependr save/load + .atomizr import ──

  function saveDependrFile() {
    if (!dependrState.complete) return;
    const file = DependrCore.assembleDependr({
      documentText: dependrState.doc,
      level: dependrState.level,
      chunks: dependrState.chunks,
      linksByLevel: dependrState.linksByLevel,
      forest: dependrState.forest,
      atomizr: {
        atoms: dependrState.atoms,
        levels: dependrState.levels,
        references: dependrState.atomsMeta,
        levelsMeta: dependrState.levelsMeta,
        settings: { model: modelName() || "", temperature: state.temperature },
      },
      model: modelName() || "",
      source: dependrState.source,
      callCount: dependrState.callCount,
    });
    downloadText(`dependr-${Date.now()}.dependr`, JSON.stringify(file, null, 2), "application/json");
  }

  function loadDependrData(data) {
    const v = DependrCore.validateDependrFile(data);
    if (!v.ok) { alert("Invalid .dependr file: " + v.errors.join("; ")); return; }
    dependrState.doc = data.document.text;
    const az = data.atomizr || {};
    dependrState.atoms = loadAtomizrAtomArray(az.atoms);
    dependrState.levels = loadAtomizrLevels(az.levels, dependrState.atoms.length);
    dependrState.atomsMeta = loadAtomizrAtomArray(az.references);
    dependrState.levelsMeta = loadAtomizrLevels(az.levelsMeta, dependrState.atomsMeta.length);
    dependrState.level = (data.forest && data.forest.level) || (data.metadata && data.metadata.level) || 1;
    dependrState.chunks = data.chunks;
    dependrState.linksByLevel = data.links || {};
    dependrState.forest = v.derived; // derivation wins over the stored block
    dependrState.substrateReady = dependrState.atoms.length > 0;
    dependrState.source = (data.metadata && data.metadata.source) || "paste";
    dependrState._batchErrors = [];
    dependrState.complete = true;
    switchMode("dependr");
    if (v.warnings.length) updateStatus(dependrStatusLine() + " · ⚠ " + v.warnings.join("; "), null, null);
  }

  function loadDependrFile(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      let data;
      try { data = JSON.parse(e.target.result); }
      catch (err) { alert("Invalid file: could not parse JSON."); return; }
      dismissExampleBanner();
      loadDependrData(data);
    };
    reader.readAsText(file);
  }

  // Import a saved .atomizr as the chunk substrate (plan decision #7):
  // primes the document + atoms/levels, then a normal Dependr press runs
  // LINK only — the substrate generation cost is zeroed.
  function importAtomizrIntoDependr(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      let data;
      try { data = JSON.parse(e.target.result); }
      catch (err) { alert("Invalid file: could not parse JSON."); return; }
      if (!data.document || !Array.isArray(data.atoms) || !data.atoms.length) {
        alert("Invalid .atomizr file: missing document or atoms (dependr needs the main track).");
        return;
      }
      dismissExampleBanner();
      dependrState.doc = (data.document && data.document.text) || "";
      dependrState.atoms = loadAtomizrAtomArray(data.atoms);
      dependrState.levels = loadAtomizrLevels(data.levels, dependrState.atoms.length);
      dependrState.atomsMeta = loadAtomizrAtomArray(data.references);
      dependrState.levelsMeta = loadAtomizrLevels(data.levelsMeta, dependrState.atomsMeta.length);
      dependrState.substrateReady = true;
      dependrState.source = "atomizr-import";
      dependrState.linksByLevel = {};
      dependrState.forest = null;
      dependrState.chunks = [];
      dependrState.complete = false;
      switchMode("dependr");
      const lv = 1 + dependrState.levels.length;
      updateStatus(`Imported ${dependrState.atoms.length} atoms (levels 1–${lv}) from .atomizr — press Dependr to map dependencies at level ${dependrState.level}.`, null, null);
      $("generation-status").style.display = "block";
    };
    reader.readAsText(file);
  }

  // ═════════════════════════════════════════════════════════════════════
  // CLEANR v2 CLIENT ALIGNER (ported from functions/cleanr-v2.js + cleanr-map.js)
  // Each section's clean body is aligned to its OWN source slice (order-free,
  // progressive). Produces verbatim main runs with { page, bbox, spineRange }.
  // ═════════════════════════════════════════════════════════════════════

  // Folded projection of `s` (whitespace collapsed, intra-word dashes dropped),
  // with maps from each folded char back to the original [start,end) range.
  function clnBuildFold(s) {
    let norm = ""; const startMap = [], endMap = []; const n = s.length; let i = 0;
    const fold1 = (ch) => ch.normalize("NFKC").replace(/[‘’‛′]/g, "'").replace(/[“”‟″]/g, '"').replace(/[–—−]/g, "-");
    while (i < n) {
      if (/[-‐-―−]/.test(s[i]) && norm.length && /[A-Za-z]/.test(norm[norm.length - 1])) {
        let j = i + 1; while (j < n && /\s/.test(s[j])) j++;
        if (j < n && /[A-Za-z]/.test(s[j])) { i = j; continue; }
      }
      if (/\s/.test(s[i])) { const st = i; while (i < n && /\s/.test(s[i])) i++; norm += " "; startMap.push(st); endMap.push(i); continue; }
      const f = fold1(s[i]); for (let k = 0; k < f.length; k++) { norm += f[k]; startMap.push(i); endMap.push(i + 1); } i++;
    }
    return { norm, startMap, endMap };
  }

  function clnFirstTokenFrom(tokens, starts, pos) {
    let lo = 0, hi = starts.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (starts[mid] < pos) lo = mid + 1; else hi = mid; }
    let i = lo > 0 ? lo - 1 : 0;
    while (i < tokens.length && tokens[i].end <= pos) i++;
    return i;
  }
  function clnCoveringTokens(tokens, starts, lo, hi) {
    const out = [];
    for (let i = clnFirstTokenFrom(tokens, starts, lo); i < tokens.length; i++) {
      const tk = tokens[i]; if (tk.start >= hi) break; if (tk.end > lo) out.push(tk);
    }
    return out;
  }
  function clnRegions(tokens) {
    const byPage = new Map();
    for (const tk of tokens) {
      const b = tk.bbox || [0, 0, 0, 0]; let r = byPage.get(tk.page);
      if (!r) { r = { page: tk.page, bbox: [b[0], b[1], b[2], b[3]], nWords: 0 }; byPage.set(tk.page, r); }
      r.bbox[0] = Math.min(r.bbox[0], b[0]); r.bbox[1] = Math.min(r.bbox[1], b[1]);
      r.bbox[2] = Math.max(r.bbox[2], b[2]); r.bbox[3] = Math.max(r.bbox[3], b[3]); r.nWords++;
    }
    const rnd = (n) => Math.round(n * 100) / 100;
    return [...byPage.values()].sort((a, b) => a.page - b.page).map((r) => ({ page: r.page, bbox: r.bbox.map(rnd), nWords: r.nWords }));
  }

  // Align `body` to a sub-spine { text, tokens } (tokens' offsets local to text).
  // Returns { main:[{text,page,bbox,regions,spineRange:[localStart,localEnd]}], inserted, coverageRatio }.
  function clnAlign(body, subSpine, minRun) {
    minRun = minRun || 14;
    const tokens = subSpine.tokens || []; const starts = tokens.map((t) => t.start);
    const fold = clnBuildFold(subSpine.text); const S = fold.norm; const consumed = new Uint8Array(S.length);
    const Bf = clnBuildFold(body); const B = Bf.norm;
    const main = []; const inserted = []; let i = 0, order = 0, matched = 0, runStart = -1;
    const flush = (end) => {
      if (runStart === -1) return;
      const a = Bf.startMap[runStart], b = Bf.endMap[Math.min(end, Bf.endMap.length - 1)];
      const seg = body.slice(a, b).trim();
      if (seg.replace(/[^A-Za-z0-9]/g, "").length >= 6) inserted.push(seg.slice(0, 100));
      runStart = -1;
    };
    const findUnconsumed = (sub) => {
      let from = 0, pos, first = -1;
      while ((pos = S.indexOf(sub, from)) !== -1) {
        if (first === -1) first = pos;
        let used = true; for (let k = pos; k < pos + sub.length; k++) if (!consumed[k]) { used = false; break; }
        if (!used) return pos; from = pos + 1;
      }
      return first;
    };
    while (i < B.length) {
      let lo = minRun, hi = Math.min(B.length - i, 6000), bestL = 0, bestPos = -1;
      while (lo <= hi) { const mid = (lo + hi) >> 1; const pos = findUnconsumed(B.slice(i, i + mid)); if (pos >= 0) { bestL = mid; bestPos = pos; lo = mid + 1; } else hi = mid - 1; }
      if (bestL >= minRun && bestPos >= 0) {
        flush(i);
        for (let k = bestPos; k < bestPos + bestL; k++) consumed[k] = 1;
        const sStart = fold.startMap[bestPos], sEnd = fold.endMap[bestPos + bestL - 1];
        const regions = clnRegions(clnCoveringTokens(tokens, starts, sStart, sEnd));
        const primary = regions[0] || null;
        main.push({ id: order, order, text: subSpine.text.slice(sStart, sEnd).trim(), page: primary ? primary.page : null, bbox: primary ? primary.bbox : null, regions, spineRange: [sStart, sEnd] });
        order++; matched += bestL; i += bestL;
      } else { if (runStart === -1) runStart = i; i++; }
    }
    flush(i);
    return { main, inserted, coverageRatio: B.length ? matched / B.length : 1 };
  }

  // Split spine.text into ~target-char sections at paragraph boundaries; each
  // is a literal slice [start,end) with its tokens (rebased to local offsets).
  function clnSection(spine, target) {
    target = target || 12000;
    const text = spine.text; const tokens = spine.tokens || [];
    const breaks = []; const re = /\n[ \t\f]*\n/g; let m;
    while ((m = re.exec(text))) breaks.push(m.index + m[0].length);
    breaks.push(text.length);
    const cuts = [0]; let last = 0;
    for (const b of breaks) { if (b - last >= target) { cuts.push(b); last = b; } }
    if (cuts[cuts.length - 1] !== text.length) cuts.push(text.length);
    const sections = [];
    for (let k = 0; k + 1 < cuts.length; k++) {
      const start = cuts[k], end = cuts[k + 1];
      if (end <= start) continue;
      // tokens fully inside [start,end), rebased
      const toks = [];
      for (const t of tokens) { if (t.start >= start && t.end <= end) toks.push({ text: t.text, page: t.page, bbox: t.bbox, start: t.start - start, end: t.end - start }); }
      sections.push({ start, end, text: text.slice(start, end), tokens: toks });
    }
    return sections.length ? sections : [{ start: 0, end: text.length, text, tokens: tokens.map((t) => ({ text: t.text, page: t.page, bbox: t.bbox, start: t.start, end: t.end })) }];
  }

  // Char ranges of reference-list / bibliography regions. From each
  // "References"/etc. heading we walk forward only while lines look like
  // reference entries (numbered, year, "et al", arXiv, doi), stopping after a
  // few non-reference lines — so content AFTER a short reference list (e.g.
  // Methods) is NOT dropped. main runs inside these ranges are excluded (→ meta).
  function clnDetectBibRanges(text) {
    const lines = text.split("\n");
    const offs = []; { let p = 0; for (const l of lines) { offs.push(p); p += l.length + 1; } }
    // a numbered reference entry start: "1. Smith", "12 Andrew", "[1] X" → number
    // then a capitalized author. The [A-Z] guard avoids body lines like
    // "300 million CT scans…".
    const entryStart = (l) => /^\s*\[?\d{1,3}[\].]?\s+[A-Z]/.test(l);
    const looksCite = (l) => /\b(19|20)\d\d\b/.test(l) || /\bet al\b/i.test(l) || /arxiv/i.test(l) || /\bdoi\b/i.test(l) || /\bvol\.?\b/i.test(l) || /\bpp?\.\s*\d/.test(l);
    const biblike = (l) => { const x = l.trim(); return !x || entryStart(l) || looksCite(l); };
    const ranges = [];
    // contiguous blocks of reference-like lines containing >=3 numbered entries
    let i = 0;
    while (i < lines.length) {
      if (entryStart(lines[i])) {
        let j = i, entries = 0, last = i;
        while (j < lines.length && biblike(lines[j])) { if (entryStart(lines[j])) { entries++; last = j; } j++; }
        if (entries >= 3) ranges.push([offs[i], last + 1 < lines.length ? offs[last + 1] : text.length]);
        i = Math.max(j, i + 1);
      } else i++;
    }
    return ranges;
  }
  function clnInBib(pos, ranges) { return ranges.some((r) => pos >= r[0] && pos < r[1]); }

  // ═════════════════════════════════════════════════════════════════════
  // CLEANR MODE (raw text → clean body + separated references, for atomizr)
  // ═════════════════════════════════════════════════════════════════════

  // Input panel: paste text/markdown OR drop a file. Dropping a PDF only
  // ATTACHES it (a chip) — extraction + processing happen on Cleanr.
  function renderCleanrInput() {
    const container = $("doc-panels");
    container.style.gridTemplateColumns = "1fr";
    container.innerHTML = `
      <div class="doc-panel" id="cleanr-panel">
        <div class="panel-header"><span class="panel-label">Input</span></div>
        <div id="cleanr-chip-area"></div>
        <textarea id="cleanr-doc-input" class="doc-input" placeholder="Paste text or markdown — or drag a PDF / .txt / .md file here" spellcheck="false"></textarea>
        <div id="cleanr-doc-input-rendered" class="doc-rendered" tabindex="0" role="region" aria-label="Text" style="display:none"></div>
        <div class="cleanr-drop-hint">Drag a PDF to attach it (extracted when you click Cleanr). Or paste / drop text.</div>
      </div>
    `;
    wireCleanrDrop($("cleanr-panel"), "cleanr-doc-input");
    if (cleanrState.pdfFile) renderCleanrChip();
  }

  function wireCleanrDrop(panel, textareaId) {
    if (!panel) return;
    ["dragover", "dragenter"].forEach((ev) =>
      panel.addEventListener(ev, (e) => { e.preventDefault(); panel.classList.add("cleanr-dragover"); }));
    ["dragleave", "dragend"].forEach((ev) =>
      panel.addEventListener(ev, () => panel.classList.remove("cleanr-dragover")));
    panel.addEventListener("drop", (e) => {
      e.preventDefault();
      panel.classList.remove("cleanr-dragover");
      const file = e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) cleanrIngestFile(file, textareaId);
    });
  }

  // PDFs are attached (chip) without processing; text/markdown is read into the
  // textarea immediately.
  function cleanrIngestFile(file, textareaId) {
    if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") {
      cleanrState.pdfFile = file;
      renderCleanrChip();
      return;
    }
    const reader = new FileReader();
    reader.onload = (ev) => { const ta = $(textareaId); if (ta) ta.value = ev.target.result; };
    reader.readAsText(file);
  }

  function renderCleanrChip() {
    const area = $("cleanr-chip-area");
    if (!area) return;
    const f = cleanrState.pdfFile;
    if (!f) { area.innerHTML = ""; return; }
    const mb = (f.size / 1048576).toFixed(1);
    area.innerHTML = `<div class="cleanr-chip"><span class="cleanr-chip-icon">📄</span><span class="cleanr-chip-name">${escHtml(f.name)}</span><span class="cleanr-chip-size">${mb} MB</span><button type="button" class="cleanr-chip-x" title="Remove">✕</button></div>`;
    const ta = $("cleanr-doc-input");
    if (ta) { ta.style.display = "none"; }
    const x = area.querySelector(".cleanr-chip-x");
    if (x) x.addEventListener("click", () => { cleanrState.pdfFile = null; area.innerHTML = ""; if (ta) ta.style.display = ""; });
  }

  function cleanrEffortPayload() {
    return state.cleanrEffort === "none" ? null : { effort: state.cleanrEffort };
  }

  // POST a PDF to the cleanr-extract /spine endpoint → coordinate spine.
  async function callSpineApi(file, signal) {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(`${CLEANR_EXTRACT_URL}/spine`, { method: "POST", body: form, signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.detail || data.error || `HTTP ${res.status}`);
    return data; // { text, tokens, source }
  }

  // POST one section to /cleanr/section → { body, references, truncated }.
  // `override` can swap the model/reasoning (used by the retry fallback).
  async function callSectionApi(sectionText, signal, override) {
    override = override || {};
    return askFunction("cleanrCleanSection", { sectionText, options: { temperature: state.temperature, reasoning: override.reasoning !== undefined ? override.reasoning : cleanrEffortPayload(), promptTemplate: state.cleanrPrompt || null } }, signal, { model: override.model });
  }

  // Clean one section with never-lose-a-section robustness: if the model returns
  // empty/truncated output, retry once with the validated fallback model
  // (gemini-2.5-flash-lite @ low); if STILL empty, keep the raw section verbatim
  // so a page is never silently dropped. Returns { body, references, recovered }.
  async function cleanSectionRobust(sec, signal) {
    let out = await callSectionApi(sec.text, signal);
    let recovered = null;
    if (!out.body || !out.body.trim() || out.truncated) {
      try {
        const retry = await callSectionApi(sec.text, signal, { model: "google/gemini-2.5-flash-lite", reasoning: { effort: "low" } });
        if (retry.body && retry.body.trim() && !retry.truncated) { out = retry; recovered = "retry"; }
        else if (retry.body && retry.body.trim()) { out = retry; recovered = "retry-partial"; }
      } catch (e) { if (e.name === "AbortError") throw e; }
    }
    if (!out.body || !out.body.trim()) { out = { body: sec.text, references: [] }; recovered = "verbatim"; }
    return { body: out.body, references: out.references || [], recovered };
  }

  // POST collected refs to /cleanr/reconcile → { references, bibliographyFound }.
  async function callReconcileApi(references, spineText, signal) {
    return askFunction("cleanrReconcile", { references, spineText, options: { reasoning: cleanrEffortPayload() } }, signal);
  }

  // Concurrency pool with progressive completion; aborts when sig is aborted.
  async function clnPool(items, limit, fn, sig) {
    let next = 0; const out = new Array(items.length);
    async function worker() {
      while (next < items.length) {
        if (sig && sig.aborted) throw new DOMException("aborted", "AbortError");
        const idx = next++; out[idx] = await fn(items[idx], idx);
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out;
  }

  // Map each meta citing quote to {page,bbox} via the spine fold (whitespace/
  // dash tolerant, longest-prefix fallback). Mirrors server mapMetaCoords.
  function clnMapMetaCoords(references, spine) {
    const tokens = spine.tokens || []; const starts = tokens.map((t) => t.start);
    const fold = clnBuildFold(spine.text); const S = fold.norm;
    const match = (quote) => {
      const qf = clnBuildFold(quote).norm.trim(); if (qf.length < 6) return null;
      let idx = S.indexOf(qf), len = qf.length;
      if (idx < 0) {
        let lo = 12, hi = qf.length, bestL = 0, bestPos = -1;
        while (lo <= hi) { const mid = (lo + hi) >> 1; const pos = S.indexOf(qf.slice(0, mid)); if (pos >= 0) { bestL = mid; bestPos = pos; lo = mid + 1; } else hi = mid - 1; }
        if (bestL < 12) return null; idx = bestPos; len = bestL;
      }
      const sStart = fold.startMap[idx], sEnd = fold.endMap[idx + len - 1];
      const regions = clnRegions(clnCoveringTokens(tokens, starts, sStart, sEnd)); const p = regions[0] || null;
      return { page: p ? p.page : null, bbox: p ? p.bbox : null, regions, spineRange: [sStart, sEnd] };
    };
    return references.map((r) => ({
      reference: r.reference, marker: r.marker,
      citedBy: (r.citedBy || []).map((c) => { const m = match(c.quote) || {}; return { quote: c.quote, marker: c.marker, page: m.page != null ? m.page : null, bbox: m.bbox || null, regions: m.regions || [], spineRange: m.spineRange || null }; }),
    }));
  }

  // Client-orchestrated v2 pipeline: spine → concurrent per-section clean +
  // align (progressive) → reconcile → assemble. Renders section-by-section so
  // the wait shows live progress.
  // ── cleanr v3 engine, ported from functions/cleanr-v3.js (browser copy) ──
  // Pure functions only; KEEP IN SYNC with the server module. Char classes use
  // \u escapes to avoid literal special-space corruption.
  const clnV3 = (function () {
    function canon(c) {
      if (/['‘’‛′´`]/.test(c)) return "'";
      if (/["“”‟″]/.test(c)) return '"';
      if (/[‐‑‒–—―−-]/.test(c)) return "-";
      if (/[      ]/.test(c)) return " ";
      return c;
    }
    function buildFold(s) {
      let folded = "", map = [], prevWs = false;
      for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (/\s/.test(c)) { if (!prevWs && folded.length) { folded += " "; map.push(i); } prevWs = true; }
        else { folded += canon(c); map.push(i); prevWs = false; }
      }
      return { folded, map };
    }
    function buildTight(s) {
      let folded = "", map = [];
      for (let i = 0; i < s.length; i++) { const c = s[i]; if (/\s/.test(c)) continue; folded += canon(c); map.push(i); }
      return { folded, map };
    }
    function locate(hay, needle, H, TH) {
      H = H || buildFold(hay);
      const N = buildFold(needle); const nf = N.folded.trim();
      if (!nf) return null;
      let idx = H.folded.indexOf(nf);
      if (idx >= 0) { const start = H.map[idx]; return { start, end: H.map[Math.min(idx + nf.length - 1, H.map.length - 1)] + 1 }; }
      TH = TH || buildTight(hay);
      const tf = buildTight(needle).folded;
      if (tf.length < 3) return null;
      idx = TH.folded.indexOf(tf);
      if (idx < 0) return null;
      return { start: TH.map[idx], end: TH.map[Math.min(idx + tf.length - 1, TH.map.length - 1)] + 1 };
    }
    function chunkText(s, size) {
      const chunks = []; let i = 0;
      while (i < s.length) {
        let end = Math.min(i + size, s.length);
        if (end < s.length) { const nl = s.lastIndexOf("\n", end); if (nl > i + size * 0.5) end = nl; }
        chunks.push({ start: i, text: s.slice(i, end) }); i = end;
      }
      return chunks;
    }
    // locate per-chunk items against the spine, merge overlaps → meta spans
    function locateSpans(spineText, perChunk) {
      const H = buildFold(spineText), TH = buildTight(spineText);
      const spans = []; let returned = 0, located = 0;
      for (const ch of perChunk) {
        const sub = buildFold(ch.text), subT = buildTight(ch.text);
        for (const it of (ch.items || [])) {
          returned++;
          if (!it || typeof it.text !== "string") continue;
          const hit = locate(ch.text, it.text, sub, subT);
          if (!hit) continue;
          located++;
          spans.push({ start: ch.start + hit.start, end: ch.start + hit.end, type: it.type || "?", work: it.work || null, text: it.text });
        }
      }
      spans.sort((a, b) => a.start - b.start || b.end - a.end);
      const merged = [];
      for (const s of spans) { const last = merged[merged.length - 1]; if (last && s.start <= last.end) { last.end = Math.max(last.end, s.end); if (!last.work && s.work) last.work = s.work; } else merged.push({ ...s }); }
      return { spans: merged, stats: { returned, located, unlocatable: returned - located } };
    }
    function spanRegions(tokens, start, end) {
      if (!tokens || !tokens.length) return [];
      const byLine = new Map();
      for (const t of tokens) {
        if (t.end <= start || t.start >= end) continue;
        const key = t.page + ":" + Math.round(t.bbox[1] / 2);
        const r = byLine.get(key);
        if (!r) byLine.set(key, { page: t.page, x0: t.bbox[0], y0: t.bbox[1], x1: t.bbox[2], y1: t.bbox[3] });
        else { r.x0 = Math.min(r.x0, t.bbox[0]); r.y0 = Math.min(r.y0, t.bbox[1]); r.x1 = Math.max(r.x1, t.bbox[2]); r.y1 = Math.max(r.y1, t.bbox[3]); }
      }
      return [...byLine.values()].map((r) => ({ page: r.page, bbox: [Math.round(r.x0 * 100) / 100, Math.round(r.y0 * 100) / 100, Math.round(r.x1 * 100) / 100, Math.round(r.y1 * 100) / 100] }));
    }
    const V3_ABBR_CI = /\b(?:al|et al|e\.?g|i\.?e|etc|v|vs|viz|cf|ibid|id|seq|ca|resp|approx|cap|fig|figs|eq|eqs|ref|refs|tab|tbl|tbls|thm|lem|cor|prop|def|defs|no|nos|vol|vols|ed|eds|pp|ch|chap|sec|sect|para|paras)\.?$/i;
    const V3_ABBR_CS = /\b(?:[A-Z]|Dr|Mr|Mrs|Ms|Prof|St|Rev|Hon|Sen|Rep|Gen|Col|Sgt|Lt|Jr|Sr|Univ|Dept|Inst|Co|Corp|Inc|Ltd|Cong|Stat|Supp|App|Cir|Ct|Dist|Natl|Intl|Assn|Mt|Ave|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec)\.?$/;
    function v3HardStop(text, i) {
      if (!/[.!?]/.test(text[i])) return false;
      const after = text.slice(i + 1, i + 3);
      if (!/^["')\]]?\s/.test(after)) return false;
      const next = (after.match(/\S/) || [""])[0];
      if (next && !/[A-ZÀ-Ý“"(]/.test(next)) return false;
      const pre = text.slice(Math.max(0, i - 9), i + 1);
      if (V3_ABBR_CI.test(pre) || V3_ABBR_CS.test(pre)) return false;
      return true;
    }
    function sentenceRange(spineText, start, end) {
      let a = start;
      while (a > 0) { if (spineText[a - 1] === "\n") break; if (v3HardStop(spineText, a - 1)) break; a--; }
      let b = end;
      while (b < spineText.length) { if (spineText[b] === "\n") break; if (v3HardStop(spineText, b)) { b++; break; } b++; }
      return [a, b];
    }
    function sentenceAround(spineText, start, end) {
      const [a, b] = sentenceRange(spineText, start, end);
      return spineText.slice(a, b).replace(/\s+/g, " ").trim();
    }
    // citing sentence with EVERY meta span excised (unified meta.txt shape:
    // the sentence as it reads in main). Deterministic seam cleanup only.
    function citingSentence(spineText, allSpans, start, end) {
      const [a, b] = sentenceRange(spineText, start, end);
      let s = "", cur = a;
      for (const sp of allSpans) {
        if (sp.end <= a || sp.start >= b || sp.end <= cur) continue;
        if (sp.start > cur) s += spineText.slice(cur, sp.start);
        cur = Math.max(cur, sp.end);
      }
      if (cur < b) s += spineText.slice(cur, b);
      return s.replace(/\s+/g, " ")
        .replace(/[([]\s*[;,]?\s*[)\]]/g, "")
        .replace(/\s+([.,;:!?)\]])/g, "$1")
        .replace(/([([])\s+/g, "$1")
        .replace(/([,;])\s*\1+/g, "$1")
        .replace(/\s+/g, " ").trim();
    }
    const GENERIC_WORK = /^(id|ibid|supra|infra|ibidem)$/;
    function normWork(w) { return (w || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }
    function tokAt(tokens, off) {
      if (!tokens || !tokens.length) return null;
      let lo = 0, hi = tokens.length - 1, best = null;
      while (lo <= hi) { const m = (lo + hi) >> 1; if (tokens[m].end > off) { best = tokens[m]; hi = m - 1; } else lo = m + 1; }
      return best;
    }
    function buildMain(spineText, metaSpans, tokens) {
      const spans = (metaSpans || []).slice().sort((a, b) => a.start - b.start);
      // a span may carry `marker` (e.g. a nonlang region's "⟦nl3 · table · p5⟧"):
      // emitted in the separator space where the span was lifted, never in a run.
      const gaps = []; const gapMarks = []; let pos = 0; let pending = [];
      for (const s of spans) {
        if (s.start > pos) { gaps.push([pos, s.start]); gapMarks.push(pending); pending = []; }
        if (s.marker) pending.push(s.marker);
        pos = Math.max(pos, s.end);
      }
      if (pos < spineText.length) { gaps.push([pos, spineText.length]); gapMarks.push(pending); pending = []; }
      let mainText = ""; const runs = [];
      for (let i = 0; i < gaps.length; i++) {
        let txt = spineText.slice(gaps[i][0], gaps[i][1]);
        if (i === 0) txt = txt.replace(/^\s+/, "");
        if (i > 0) {
          const aTrim = mainText.replace(/\s+$/, ""); let bTrim = txt.replace(/^\s+/, "");
          const lc = aTrim.slice(-1), fc = bTrim.slice(0, 1); let sep = " ";
          if (",;:".includes(lc) && ".;:".includes(fc)) { mainText = aTrim.slice(0, -1); sep = ""; }
          else if (lc === "," && fc === ",") { mainText = aTrim; bTrim = bTrim.slice(1).replace(/^\s+/, ""); sep = " "; }
          else if (lc === "(" && fc === ")") { mainText = aTrim.slice(0, -1); bTrim = bTrim.slice(1); sep = ""; }
          else if (lc === "," && fc === ")") { mainText = aTrim.slice(0, -1); sep = ""; }
          else if (".!?".includes(lc) && fc === "." && !/^\.\s*\./.test(bTrim)) { mainText = aTrim; bTrim = bTrim.slice(1).replace(/^\s+/, ""); sep = bTrim ? " " : ""; }
          else if (".,;:)".includes(fc)) { mainText = aTrim; sep = ""; }
          else if (lc === "(") { mainText = aTrim; sep = ""; }
          else { mainText = aTrim; sep = " "; }
          mainText += sep; txt = bTrim;
        }
        const marks = gapMarks[i] || [];
        if (marks.length) {
          mainText = mainText.replace(/[ \t]+$/, "");
          mainText += (mainText && !mainText.endsWith("\n") ? "\n" : "") + marks.join("\n") + "\n";
        }
        if (!txt) continue;
        const outStart = mainText.length; mainText += txt;
        const tk = tokAt(tokens, gaps[i][0]);
        runs.push({ spineStart: gaps[i][0], spineEnd: gaps[i][1], outStart, outEnd: mainText.length, page: tk ? tk.page : null });
      }
      if (pending.length) mainText += (mainText && !mainText.endsWith("\n") ? "\n" : "") + pending.join("\n") + "\n";
      return { mainText, runs };
    }
    // map detected nonlang regions (page+bbox) to token-run spans; first run of
    // each region carries the reading-order marker. Text-free regions get a
    // zero-width marker span at the extractor's anchorPos.
    function nonlangSpans(tokens, regions) {
      const byPage = new Map();
      (tokens || []).forEach((t, i) => { if (!byPage.has(t.page)) byPage.set(t.page, []); byPage.get(t.page).push(i); });
      const out = [];
      for (const r of (regions || [])) {
        if (!r || !r.bbox) continue;
        const [rx0, ry0, rx1, ry1] = r.bbox;
        const marker = "⟦" + (r.id || "nl?") + " · " + (r.kind || "figure") + " · p" + ((r.page | 0) + 1) + "⟧";
        const idx = (byPage.get(r.page) || []).filter((i) => {
          const b = tokens[i].bbox;
          const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
          return cx >= rx0 && cx <= rx1 && cy >= ry0 && cy <= ry1;
        });
        if (!idx.length) {
          if (r.anchorPos != null) out.push({ start: r.anchorPos, end: r.anchorPos, type: "nonlang", marker, regionId: r.id });
          continue;
        }
        let runStart = idx[0], prev = idx[0]; let first = true;
        for (let k = 1; k <= idx.length; k++) {
          if (k < idx.length && idx[k] === prev + 1) { prev = idx[k]; continue; }
          out.push({ start: tokens[runStart].start, end: tokens[prev].end, type: "nonlang", marker: first ? marker : null, regionId: r.id });
          first = false;
          if (k < idx.length) { runStart = idx[k]; prev = idx[k]; }
        }
      }
      out.sort((a, b) => a.start - b.start || b.end - a.end);
      return out;
    }
    function reconcileMeta(metaSpans, spineText, tokens) {
      const spans = metaSpans.slice().sort((a, b) => a.start - b.start);
      let lastWork = null;
      for (const s of spans) {
        const w = (s.work || "").trim();
        const generic = !w || GENERIC_WORK.test(normWork(w)) || /^\s*(id|ibid)\b/i.test(s.text || "");
        if (generic && lastWork) s._work = lastWork;
        else { s._work = w || null; if (w && !GENERIC_WORK.test(normWork(w))) lastWork = w; }
      }
      const norms = [...new Set(spans.map((s) => normWork(s._work)).filter(Boolean))];
      const mergeTo = new Map();
      for (const a of norms) { const at = a.split(" ").filter(Boolean); const sup = norms.filter((b) => b !== a && b.split(" ").length > at.length && at.every((tk) => b.split(" ").includes(tk))); if (sup.length === 1) mergeTo.set(a, sup[0]); }
      const canonNorm = (n) => { let c = n; const seen = new Set(); while (mergeTo.has(c) && !seen.has(c)) { seen.add(c); c = mergeTo.get(c); } return c; };
      const groups = new Map();
      for (const s of spans) { const base = normWork(s._work); const key = base ? canonNorm(base) : ("~" + s.type + ":" + (s.text || "").slice(0, 24)); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(s); }
      const entries = [];
      for (const [, occ] of groups) {
        occ.sort((a, b) => a.start - b.start);
        const cs = occ.filter((o) => ["library", "record", "biblio"].includes(o.type)).sort((a, b) => (b.text || "").length - (a.text || "").length)[0] || occ[0];
        entries.push({ work: occ.map((o) => o._work).filter(Boolean).sort((a, b) => b.length - a.length)[0] || null, type: cs.type, citation: cs.text, count: occ.length,
          occurrences: occ.map((o) => { const cr = sentenceRange(spineText, o.start, o.end); return { text: o.text, type: o.type, spineStart: o.start, spineEnd: o.end, ctxStart: cr[0], ctxEnd: cr[1], regions: spanRegions(tokens, o.start, o.end), context: spineText.slice(cr[0], cr[1]).replace(/\s+/g, " ").trim(), sentence: citingSentence(spineText, spans, o.start, o.end) }; }) });
      }
      entries.sort((a, b) => a.occurrences[0].spineStart - b.occurrences[0].spineStart);
      entries.forEach((e, i) => { e.id = i + 1; });
      return entries;
    }
    return { canon, buildFold, buildTight, locate, chunkText, locateSpans, spanRegions, sentenceRange, sentenceAround, citingSentence, nonlangSpans, reconcileMeta, buildMain };
  })();

  // ── cleanr v4 linearizer, ported from functions/cleanr-linearize.js ──
  // pdf.txt -> pdf.md: splice each superscript anchor's full reference inline;
  // flag ibid/Id as meta; provenance maps md offsets back to pdf.txt.
  const clnLin = (function () {
    function detectRefEntries(text) {
      const lists = [];
      const scan = (re, scheme) => {
        const cands = [];
        for (const m of text.matchAll(re)) { const ns = m[1]; cands.push({ n: +ns, pos: m.index + m[0].lastIndexOf(ns), scheme }); }
        let best = [], cur = [];
        for (const c of cands) { if (!cur.length || c.n === cur[cur.length - 1].n + 1) cur.push(c); else { if (cur.length > best.length) best = cur; cur = [c]; } }
        if (cur.length > best.length) best = cur;
        if (best.length >= 4) lists.push({ scheme, starts: best });
      };
      scan(/(?:^|[.)\]]\s|\n)\s*(\d{1,3})\.\s+[A-Z]/g, "dot");
      scan(/(?:^|\n)\s*(\d{1,3})\s+[A-Z][a-z]+\s+[A-Z]/g, "space");
      const entries = [], regions = [];
      lists.forEach((list, li) => {
        const s = list.starts;
        for (let i = 0; i < s.length; i++) {
          const start = s[i].pos; let end;
          if (i + 1 < s.length) end = s[i + 1].pos;
          else { const t = text.indexOf("\n\n", start); end = t > start ? Math.min(t, start + 600) : Math.min(text.length, start + 600); }
          entries.push({ num: s[i].n, scheme: list.scheme, start, end, listIdx: li });
        }
        regions.push([s[0].pos, entries.filter((e) => e.listIdx === li).slice(-1)[0].end]);
      });
      return { entries, regions };
    }
    function anchorNumbers(text) {
      const out = [];
      (text || "").split(",").forEach((part) => { const m = part.trim().match(/^(\d+)\s*[–—-]\s*(\d+)$/); if (m) { for (let n = +m[1]; n <= +m[2] && n - m[1] < 80; n++) out.push(n); } else { const k = part.trim().match(/\d+/); if (k) out.push(+k[0]); } });
      return out;
    }
    const entryText = (text, e) => text.slice(e.start, e.end).replace(/\s+$/g, "").replace(/\s{2,}/g, " ").trim();
    function pickEntry(entries, n, pos) { const c = entries.filter((e) => e.num === n); if (!c.length) return null; let b = c[0], s = Infinity; for (const e of c) { const d = e.start >= pos ? e.start - pos : 100000 + (pos - e.start); if (d < s) { s = d; b = e; } } return b; }
    const IBID_RE = /\b(Ibid\.|ibid\.|Id\.,?\s*at\s*[\d_,\s]*(?:\([^)]*\))?|id\.,?\s*at\s*[\d_,\s]*(?:\([^)]*\))?)/g;
    function findApparatusSpans(text) { const out = []; for (const m of (text || "").matchAll(IBID_RE)) out.push({ start: m.index, end: m.index + m[0].length, text: m[0].trim(), kind: "idref" }); return out; }
    function linearize(text, anchors, opts) {
      opts = opts || {};
      const { entries, regions } = detectRefEntries(text);
      const inserts = [];
      for (const a of (anchors || [])) {
        if (a.pos == null) continue;
        const refs = [];
        for (const n of anchorNumbers(a.text)) { const e = pickEntry(entries, n, a.pos); if (e) refs.push({ num: n, start: e.start, end: e.end, text: entryText(text, e) }); }
        if (refs.length) inserts.push({ pos: a.pos, anchorText: a.text, refs });
      }
      for (const lk of (opts.links || [])) { if (lk.end == null || !lk.uri) continue; inserts.push({ pos: lk.end, anchorText: lk.text || "", refs: [{ num: null, text: lk.uri, start: lk.start, end: lk.end }], link: true }); }
      inserts.sort((a, b) => a.pos - b.pos);
      let md = "", cursor = 0; const prov = [];
      function emitVerbatim(from, to) {
        let a = from;
        while (a < to) {
          const reg = regions.find(([s, e]) => a < e && s < to && a >= s);
          if (reg) { a = Math.min(reg[1], to); continue; }
          const nextReg = regions.filter(([s]) => s > a && s < to).map(([s]) => s).sort((x, y) => x - y)[0];
          const end = nextReg != null ? nextReg : to;
          if (end > a) { const ms = md.length; md += text.slice(a, end); prov.push({ mdStart: ms, mdEnd: md.length, txtStart: a, txtEnd: end, kind: "body" }); }
          a = end;
        }
      }
      for (const ins of inserts) {
        emitVerbatim(cursor, ins.pos); cursor = ins.pos;
        for (const r of ins.refs) { if (md && !/\s$/.test(md)) md += " "; const ms = md.length; md += r.text; prov.push({ mdStart: ms, mdEnd: md.length, txtStart: r.start, txtEnd: r.end, kind: "ref", refNum: r.num, anchorPos: ins.pos }); }
      }
      emitVerbatim(cursor, text.length);
      return { md, provenance: prov, regions };
    }
    function mdToTxt(prov, mdOff) {
      for (const p of prov) { if (mdOff >= p.mdStart && mdOff < p.mdEnd) return p.kind === "body" ? p.txtStart + (mdOff - p.mdStart) : (p.anchorPos != null ? p.anchorPos : p.txtStart); }
      let best = 0; for (const p of prov) { if (p.mdStart <= mdOff) best = p.txtEnd; } return best;
    }
    // txt offset -> md position; null when the offset has no body image in
    // pdf.md (inside a removed reference-list region).
    function txtToMd(prov, txtOff) {
      for (const p of prov) { if (p.kind === "body" && txtOff >= p.txtStart && txtOff < p.txtEnd) return p.mdStart + (txtOff - p.txtStart); }
      return null;
    }
    return { detectRefEntries, anchorNumbers, findApparatusSpans, linearize, mdToTxt, txtToMd };
  })();

  // clnRefs — author–year reference reconciliation (port of functions/cleanr-refs.js).
  // Unifies in-text call-outs ("(Smit et al., 2020b)") with their full bibliography
  // entry, then derives: pdf.md (full-ref substituted, bibliography removed), main
  // (cites stripped), and meta (reconciled reference table + citing sentences).
  const clnRefs = (function () {
    const PUBYEAR_TOK = /(?:^|[^:.\d])((?:19|20)\d{2}[a-z]?)\.\s/;
    const PUBYEAR_HAS = /\b(19|20)\d{2}[a-z]?\.\s/;
    const isInitial = (t) => /^[A-Z]\.?$/.test(t);
    const norm = (s) => (s || "").replace(/[^A-Za-zÀ-ÿ-]/g, "").toLowerCase();
    const ENTRY_YEAR = /\b(?:19|20)\d{2}[a-z]?\.(?:\s|$)/;
    function detectBibRegion(lines) {
      let start = -1;
      for (let i = 0; i < lines.length; i++) if (/^\s*references\s*$/i.test(lines[i])) start = i + 1;
      if (start < 0) return null;
      const paras = []; let a = null;
      for (let i = start; i <= lines.length; i++) {
        const blank = i >= lines.length || /^\s*$/.test(lines[i]);
        if (blank) { if (a != null) { paras.push([a, i]); a = null; } }
        else if (a == null) a = i;
      }
      const entryLike = (p) => {
        const t = lines.slice(p[0], p[1]).join(" ").replace(/\s+/g, " ").trim();
        if (!/^[A-ZÀ-Ý"'(]/.test(t)) return false;
        return ENTRY_YEAR.test(t) || (URL_RE.test(t) && t.length < 400);
      };
      let end = -1;
      for (const p of paras) if (entryLike(p)) end = p[1];
      return [start, end < 0 ? lines.length : end];
    }
    function segmentEntries(blockText) {
      const frags = blockText.split(/\n\s*\n/).map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
      const out = [];
      for (const f of frags) {
        const startsName = /^[A-ZÀ-Ý]/.test(f) && !/^(and |in |preprint|proceedings|arxiv|http|pages|volume)/i.test(f);
        const prev = out[out.length - 1];
        if (!prev || (startsName && PUBYEAR_HAS.test(prev))) out.push(f);
        else out[out.length - 1] = prev + " " + f;
      }
      return out;
    }
    const yearOf = (entry) => { const m = entry.match(PUBYEAR_TOK); return m ? m[1] : null; };
    function surnamesOf(entry) {
      const y = yearOf(entry);
      const head = (y ? entry.slice(0, entry.indexOf(y)) : entry).split(/,| and /)[0];
      const toks = head.split(/\s+/).filter((t) => /[A-Za-zÀ-ÿ]/.test(t) && !isInitial(t) && t.length > 1);
      return toks.slice(-2).map(norm).filter(Boolean);
    }
    const URL_RE = /\bhttps?:\/\/[^\s)]+/i;
    const isUrlOnly = (entry) => URL_RE.test(entry) && !yearOf(entry);
    const stripUrl = (u) => (u.match(URL_RE) || [u])[0].replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/[.,;]+$/, "");
    function indexLabel(entry, year, surnames) {
      if (isUrlOnly(entry)) return stripUrl(entry);
      const sn = surnames[surnames.length - 1] || surnames[0] || "?";
      return sn.charAt(0).toUpperCase() + sn.slice(1) + (year ? " " + year : "");
    }
    function parseBibliography(text) {
      const lines = text.split("\n");
      const region = detectBibRegion(lines);
      if (!region) return { entries: [], region: null };
      const block = lines.slice(region[0], region[1]).join("\n");
      const entries = segmentEntries(block).map((full) => {
        const year = yearOf(full), surnames = surnamesOf(full);
        return { full, year, surnames, digital: isUrlOnly(full), index: indexLabel(full, year, surnames) };
      }).filter((e) => (e.year && e.surnames.length) || e.digital);
      return { entries, region };
    }
    function parseCites(body) {
      const cites = [];
      for (const m of body.matchAll(/\(([^()]*\b\d{4}[a-z]?\b[^()]*)\)/g)) {
        const inner = m[1]; let off = m.index + 1;
        for (const part of inner.split(";")) {
          const pm = part.match(/([A-ZÀ-Ý][A-Za-zÀ-ÿ-]+)(?:\s+([A-ZÀ-Ý][A-Za-zÀ-ÿ-]+))?(?:\s+(?:et al\.?|and [A-ZÀ-Ý][A-Za-zÀ-ÿ]+))?,?\s*(\d{4}[a-z]?)/);
          if (pm) { const sIdx = off + part.indexOf(pm[0]); cites.push({ surname: norm(pm[1]), surname2: norm(pm[2] || ""), year: pm[3], start: sIdx, end: sIdx + pm[0].length, raw: pm[0].trim() }); }
          off += part.length + 1;
        }
      }
      for (const m of body.matchAll(/([A-ZÀ-Ý][A-Za-zÀ-ÿ-]+)(?:\s+([A-ZÀ-Ý][A-Za-zÀ-ÿ-]+))?(?:\s+et al\.?|\s+and [A-ZÀ-Ý][A-Za-zÀ-ÿ]+)?\s*\((\d{4}[a-z]?)\)/g))
        cites.push({ surname: norm(m[1]), surname2: norm(m[2] || ""), year: m[3], start: m.index, end: m.index + m[0].length, raw: m[0].trim() });
      return cites.sort((a, b) => a.start - b.start);
    }
    function reconcile(text) {
      const { entries, region } = parseBibliography(text);
      // cites parsed everywhere except inside the bib block (no positional
      // assumption); offsets stay full-text relative.
      const reg = bibRegionChars(text);
      const cites = parseCites(text).filter((c) => !reg || c.start < reg[0] || c.start >= reg[1]);
      const find = (c) => entries.find((e) => e.year === c.year && (e.surnames.includes(c.surname) || (c.surname2 && e.surnames.includes(c.surname2))));
      for (const e of entries) e._spans = [];
      const unmatched = [];
      for (const c of cites) { const e = find(c); if (e) e._spans.push(c); else unmatched.push(c); }
      const refs = entries.filter((e) => e._spans.length).map((e) => ({ full: e.full, index: e.index, digital: e.digital, year: e.year, surnames: e.surnames, spans: e._spans }));
      return { references: refs, unmatched, allEntries: entries, cites, region };
    }
    // reconcile against ENTRIES supplied by the LLM reader (clnRefBlocks) — see
    // functions/cleanr-refs.js reconcileWith. Cites in a region are skipped;
    // output shape mirrors reconcile() so downstream consumers are unchanged.
    function reconcileWith(text, entries, regions) {
      const regs = (regions || []).filter((r) => r && r[1] > r[0]);
      const inRegion = (o) => regs.some((r) => o >= r[0] && o < r[1]);
      const cites = parseCites(text).filter((c) => !inRegion(c.start));
      const find = (c) => entries.find((e) => e.year === c.year && (e.surnames.includes(c.surname) || (c.surname2 && e.surnames.includes(c.surname2))));
      for (const e of entries) e._spans = [];
      const unmatched = [];
      for (const c of cites) { const e = find(c); if (e) e._spans.push(c); else unmatched.push(c); }
      const refs = entries.filter((e) => e._spans.length).map((e) => ({ full: e.full, index: e.index, digital: e.digital, year: e.year, surnames: e.surnames, spans: e._spans }));
      return { references: refs, unmatched, allEntries: entries, cites, regions: regs };
    }
    const ABBR_CI = /\b(?:al|et al|e\.?g|i\.?e|etc|v|vs|viz|cf|ibid|id|seq|ca|resp|approx|cap|fig|figs|eq|eqs|ref|refs|tab|tbl|tbls|thm|lem|cor|prop|def|defs|no|nos|vol|vols|ed|eds|pp|ch|chap|sec|sect|para|paras)\.?$/i;
    const ABBR_CS = /\b(?:[A-Z]|Dr|Mr|Mrs|Ms|Prof|St|Rev|Hon|Sen|Rep|Gen|Col|Sgt|Lt|Jr|Sr|Univ|Dept|Inst|Co|Corp|Inc|Ltd|Cong|Stat|Supp|App|Cir|Ct|Dist|Natl|Intl|Assn|Mt|Ave|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec)\.?$/;
    function isHardStop(text, i) {
      if (!/[.!?]/.test(text[i])) return false;
      const after = text.slice(i + 1, i + 3);
      if (!/^["')\]]?\s/.test(after)) return false;
      const next = (after.match(/\S/) || [""])[0];
      if (next && !/[A-ZÀ-Ý“"(]/.test(next)) return false;
      const pre = text.slice(Math.max(0, i - 9), i + 1);
      if (ABBR_CI.test(pre) || ABBR_CS.test(pre)) return false;
      return true;
    }
    function sentenceAt(body, start, end) {
      let a = start;
      while (a > 0) { if (a >= 2 && /\n\n/.test(body.slice(a - 2, a))) break; if (isHardStop(body, a - 1)) break; a--; }
      let b = end;
      while (b < body.length) { if (/\n\n/.test(body.slice(b, b + 2))) break; if (isHardStop(body, b)) { b++; break; } b++; }
      return body.slice(a, b).replace(/\s+/g, " ").trim();
    }
    function stripMarkers(sentence) {
      return sentence
        .replace(/\s*\([^()]*\b(?:19|20)\d{2}[a-z]?\b[^()]*\)/g, "")
        .replace(/\s*\(\d{4}[a-z]?\)/g, "")
        .replace(/\s{2,}/g, " ").replace(/\s+([.,;:])/g, "$1").trim();
    }
    function citingSentences(body, ref) {
      const seen = new Set(); const out = [];
      for (const sp of ref.spans) {
        const clean = stripMarkers(sentenceAt(body, sp.start, sp.end));
        const key = clean.toLowerCase();
        if (clean && !seen.has(key)) { seen.add(key); out.push(clean); }
      }
      return out;
    }
    function bibRegionChars(text) {
      const lines = text.split("\n");
      const region = detectBibRegion(lines);
      if (!region) return null;
      const before = lines.slice(0, region[0] - 1).join("\n");
      const start = before.length ? before.length + 1 : 0;
      const through = lines.slice(0, region[1]).join("\n");
      return [start, through.length];
    }
    function lineStartChar(lines, L) { if (L <= 0) return 0; return lines.slice(0, L).join("\n").length + 1; }
    const FRONT_BANNER = /^\s*(preprint\b|under review\b|published as\b|accepted (at|to|as)\b|to appear\b|under submission\b|submitted to\b|arxiv:|©|copyright\b|proceedings of\b|technical report\b|draft\b|\d{1,2}(st|nd|rd|th)? [a-z]+ \d{4}\b)/i;
    function looksProse(s) { const m = s.match(/[.!?]["')]?\s+[A-Z]/g); return (m ? m.length : 0) >= 2; }
    function frontMatterRegions(text) {
      const lines = text.split("\n");
      const paras = []; let a = null;
      for (let i = 0; i <= lines.length; i++) {
        const blank = i >= lines.length || !lines[i].trim();
        if (blank) { if (a != null) { paras.push([a, i]); a = null; } }
        else if (a == null) a = i;
      }
      if (!paras.length) return [];
      let p = 0; while (p < paras.length && FRONT_BANNER.test(lines.slice(paras[p][0], paras[p][1]).join(" "))) p++;
      if (p >= paras.length) return [];
      const titlePara = paras[p];
      let abs = -1;
      for (let j = titlePara[1]; j < Math.min(lines.length, titlePara[1] + 80); j++) {
        if (/^\s*abstract\b\s*$/i.test(lines[j]) || /^\s*abstract\s*[.:—–-]/i.test(lines[j])) { abs = j; break; }
      }
      if (abs <= titlePara[1]) return [];
      const authorStart = lineStartChar(lines, titlePara[1]), authorEnd = lineStartChar(lines, abs);
      if (authorEnd <= authorStart) return [];
      if (looksProse(text.slice(authorStart, authorEnd))) return [];
      const out = [];
      const bannerEnd = lineStartChar(lines, titlePara[0]);
      if (bannerEnd > 0) out.push([0, bannerEnd]);
      out.push([authorStart, authorEnd]);
      return out;
    }
    const FRONT_URL_RE = /\b(?:https?:\/\/|www\.)[^\s)>\]]+/gi;
    function frontMatterLocators(text) {
      const out = []; const seen = new Set();
      for (const [s, e] of frontMatterRegions(text)) {
        for (const m of text.slice(s, e).matchAll(FRONT_URL_RE)) {
          const url = m[0].replace(/[.,;]+$/, "");
          const key = url.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "");
          if (key.length < 4 || seen.has(key)) continue;
          seen.add(key);
          out.push({ reference: url, index: stripUrl(url), kind: "digital", citingSentences: [] });
        }
      }
      return out;
    }
    function paragraphRanges(lines) {
      const paras = []; let a = null;
      for (let i = 0; i <= lines.length; i++) {
        const blank = i >= lines.length || !lines[i].trim();
        if (blank) { if (a != null) { paras.push([a, i]); a = null; } }
        else if (a == null) a = i;
      }
      return paras;
    }
    const DATELINE = /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2},\s+\d{4}\s*$/;
    const URL_PARA = /^(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S+$/i;
    const FRONT_CHROME = /^(?:listen|seek\b|you['’]re reading\b|share\b|save\b|gift (?:article|this)\b)/i;
    const PLAYER_TS = /^\s*\d{1,2}:\d{2}\d?:?\d{0,2}\s+(?=[A-Z“"])/;
    function webCanonicalUrl(text) {
      const lines = (text || "").split("\n");
      const paras = paragraphRanges(lines);
      if (paras.length < 3) return null;
      const pt = (p) => lines.slice(paras[p][0], paras[p][1]).join(" ").trim();
      if (!DATELINE.test(pt(0))) return null;
      for (let p = 1; p < Math.min(paras.length, 5); p++) if (URL_PARA.test(pt(p))) return pt(p);
      return null;
    }
    function webFrontMatterRegion(text) {
      const lines = (text || "").split("\n");
      const paras = paragraphRanges(lines);
      if (paras.length < 3) return [];
      const pt = (p) => lines.slice(paras[p][0], paras[p][1]).join(" ").trim();
      if (!DATELINE.test(pt(0))) return [];
      let urlPara = -1;
      for (let p = 1; p < Math.min(paras.length, 5); p++) if (URL_PARA.test(pt(p))) { urlPara = p; break; }
      if (urlPara < 0) return [];
      const out = [[lineStartChar(lines, paras[0][0]), lineStartChar(lines, paras[0][1])]];
      let q = urlPara + 1;
      while (q < paras.length && FRONT_CHROME.test(pt(q)) && pt(q).length < 40) q++;
      let end = q < paras.length ? lineStartChar(lines, paras[q][0]) : text.length;
      const m = text.slice(end).match(PLAYER_TS);
      if (m) end += m[0].length;
      out.push([lineStartChar(lines, paras[urlPara][0]), end]);
      return out;
    }
    const FURNITURE_MARK = /^(?:recommended reading|related stories|related articles|more from\b|most popular\b|most read\b|about the author|about this story|explore more topics|you might also like|sign up for\b|subscribe to\b|follow topics|comments?$|share this (?:article|story)|advertisement$)/i;
    const PHOTO_CREDIT = /^(?:credit\s*\.{2,}|credit:|photo(?:graph)?s? by\b|illustration by\b|image:\s|getty images\b)/i;
    function isProseLine(s) { const t = (s || "").trim(); return /[.!?]["'”’)\]]?$/.test(t) && t.split(/\s+/).length >= 8; }
    function furnitureRegions(text) {
      const lines = (text || "").split("\n");
      const paras = paragraphRanges(lines);
      if (!paras.length) return [];
      const pt = (p) => lines.slice(paras[p][0], paras[p][1]).join(" ").trim();
      const start = (p) => lineStartChar(lines, paras[p][0]);
      const after = (p) => (p + 1 < paras.length ? lineStartChar(lines, paras[p + 1][0]) : text.length);
      const out = [];
      for (let p = 0; p < paras.length; p++) {
        const t = pt(p);
        if (FURNITURE_MARK.test(t) && !isProseLine(t)) {
          if (p >= paras.length * 0.8) { out.push([start(p), text.length]); break; }
          let q = p + 1;
          while (q < paras.length && !isProseLine(pt(q))) q++;
          out.push([start(p), q < paras.length ? start(q) : text.length]);
          p = q - 1; continue;
        }
        if (PHOTO_CREDIT.test(t) && !isProseLine(t)) out.push([start(p), after(p)]);
      }
      return out;
    }
    const PRINT_HEADER = /^\d{1,2}\/\d{1,2}\/\d{2,4},\s*\d{1,2}:\d{2}\s*(?:[AP]M)\b/i;
    function printChromeRegions(text) {
      const lines = (text || "").split("\n");
      const paras = paragraphRanges(lines);
      const out = [];
      for (let p = 0; p < paras.length; p++) {
        const t = lines.slice(paras[p][0], paras[p][1]).join(" ").trim();
        const header = PRINT_HEADER.test(t) && t.length < 140 && !/[.!?:]$/.test(t);
        const footer = /https?:\/\/\S+/.test(t) && /(?:…|\.{2,})?\s*\d+\/\d+\s*$/.test(t) && t.length < 400;
        if (header || footer) out.push([lineStartChar(lines, paras[p][0]), p + 1 < paras.length ? lineStartChar(lines, paras[p + 1][0]) : text.length]);
      }
      return out;
    }
    function boilerplateRegions(text) {
      const regs = [
        ...frontMatterRegions(text), ...webFrontMatterRegion(text),
        ...furnitureRegions(text), ...printChromeRegions(text),
      ].filter((r) => r && r[1] > r[0]).sort((a, b) => a[0] - b[0]);
      const merged = [];
      for (const r of regs) { const last = merged[merged.length - 1]; if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else merged.push([r[0], r[1]]); }
      return merged;
    }
    function refRegions(text, opts) {
      let regs = (opts && opts.regions) || null;
      if (!regs) { const r = bibRegionChars(text); regs = r ? [r] : []; }
      regs = regs.filter((r) => r && r[1] > r[0]).slice().sort((a, b) => a[0] - b[0]);
      const merged = [];
      for (const r of regs) { const last = merged[merged.length - 1]; if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else merged.push([r[0], r[1]]); }
      return merged;
    }
    function mainRegions(text, opts) {
      const refs = refRegions(text, opts);
      const fm = (opts && opts.noFront) ? [] : boilerplateRegions(text);
      return fm.length ? refRegions(text, { regions: refs.concat(fm) }) : refs;
    }
    function exciseRegions(text, regions) {
      const segs = []; let body = "", cursor = 0;
      for (const [s, e] of regions) {
        if (s > cursor) { segs.push([cursor, body.length, s - cursor]); body += text.slice(cursor, s); }
        cursor = Math.max(cursor, e);
      }
      if (cursor < text.length) { segs.push([cursor, body.length, text.length - cursor]); body += text.slice(cursor); }
      const remap = (o) => { for (const [os, bs, len] of segs) if (o >= os && o <= os + len) return bs + (o - os); return null; };
      return { body, remap };
    }
    function linearizeMd(text, rec, opts) {
      rec = rec || reconcile(text);
      const regions = mainRegions(text, opts);
      const { body, remap } = exciseRegions(text, regions);
      const repls = [];
      for (const r of rec.references) for (const sp of r.spans) { const a = remap(sp.start), b = remap(sp.end); if (a != null && b != null) repls.push({ start: a, end: b, full: r.full }); }
      repls.sort((a, b) => b.start - a.start);
      let out = body;
      for (const r of repls) out = out.slice(0, r.start) + "[" + r.full + "]" + out.slice(r.end);
      return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "") + "\n";
    }
    function mainText(text, rec, opts) {
      const regions = mainRegions(text, opts);
      // body = full text with the reference region(s) removed (everything else kept)
      let { body, remap } = exciseRegions(text, regions);
      // opts.nonlang: detected table/figure spans (txt coords) lifted out of
      // main, replaced by their reading-order marker.
      const nl = (((opts || {}).nonlang) || []).map((s) => {
        const a = remap(s.start);
        if (a == null) return null;
        if (s.end <= s.start) return Object.assign({}, s, { start: a, end: a });
        const e = remap(s.end);
        return e == null ? null : Object.assign({}, s, { start: a, end: e });
      }).filter((s) => s && s.end <= body.length)
        .sort((a, b) => b.start - a.start);
      for (const s of nl) body = body.slice(0, s.start) + (s.marker ? "\n" + s.marker + "\n" : "") + body.slice(s.end);
      body = body
        .replace(/\s*\([^()]*\b(?:19|20)\d{2}[a-z]?\b[^()]*\)/g, "")
        .replace(/\s*\(\d{4}[a-z]?\)/g, "")
        .replace(/[ \t]{2,}/g, " ").replace(/[ \t]+([.,;:])/g, "$1")
        .replace(/\n{3,}/g, "\n\n").trim();
      return body;
    }
    function metaEntries(text, rec) {
      rec = rec || reconcile(text);
      const body = text; // citing-sentence offsets are full-text relative
      const sortKey = (r) => r.digital ? "zzz" + r.index.toLowerCase() : (r.surnames[r.surnames.length - 1] || "") + " " + (r.year || "");
      return rec.references.slice().sort((a, b) => sortKey(a).localeCompare(sortKey(b))).map((r, i) => ({
        reference: r.full, index: r.index, marker: null, kind: r.digital ? "digital" : "analog",
        hue: Math.round((i * 137.508) % 360), citingSentences: citingSentences(body, r),
        spans: r.spans.map((s) => ({ start: s.start, end: s.end })),
      }));
    }
    return { reconcile, reconcileWith, renderMetaTxt: (t) => metaEntries(t).map((r) => `<reference index="${r.index}">\n${r.reference}\n</reference>\n` + r.citingSentences.join("\n")).join("\n\n"),
      linearizeMd, mainText, metaEntries, citingSentences, detectBibRegion, bibRegionChars, frontMatterRegions, frontMatterLocators, refRegions, mainRegions, exciseRegions, parseCites, indexLabel,
      webFrontMatterRegion, webCanonicalUrl, furnitureRegions, printChromeRegions, boilerplateRegions, stripUrl };
  })();

  // clnRefBlocks — reference-block READER post-processing (port of
  // functions/cleanr-refblocks.js). The LLM call itself runs server-side
  // (/api/cleanr/refblocks → raw entries); these pure helpers fold-locate the
  // returned entries against the spine, cluster them into region(s), resolve the
  // regions to excise (deterministic block + non-overlapping model extras), and
  // decide whether the fallback is worth invoking. References clnV3 + clnRefs.
  const clnRefBlocks = (function () {
    const URL_RE = /\bhttps?:\/\/[^\s)]+/i;
    const norm = (s) => (s || "").replace(/[^A-Za-zÀ-ÿ-]/g, "").toLowerCase();
    const ANCHOR = 48;
    function locateEntrySpan(text, full, H, TH) {
      const f = (full || "").trim();
      if (f.length < 8) return null;
      const whole = clnV3.locate(text, f, H, TH);
      if (whole) return [whole.start, whole.end];
      const hs = clnV3.locate(text, f.slice(0, ANCHOR), H, TH);
      if (!hs) return null;
      const winEnd = Math.min(text.length, hs.start + Math.max(f.length * 2, 1600));
      const he = clnV3.locate(text.slice(hs.start, winEnd), f.slice(-ANCHOR));
      return [hs.start, he ? hs.start + he.end : Math.min(winEnd, hs.start + Math.round(f.length * 1.2))];
    }
    function clusterRegions(spans, text, gap) {
      const s = spans.filter(Boolean).slice().sort((a, b) => a[0] - b[0]);
      const regions = [];
      for (const sp of s) { const last = regions[regions.length - 1]; if (last && sp[0] - last[1] <= gap) last[1] = Math.max(last[1], sp[1]); else regions.push([sp[0], sp[1]]); }
      return regions.map(([a, b]) => {
        let start = a;
        const lineStart = text.lastIndexOf("\n", start - 1) + 1;
        const prevLineEnd = lineStart - 1;
        const prevLineStart = text.lastIndexOf("\n", prevLineEnd - 1) + 1;
        const prevLine = text.slice(prevLineStart, prevLineEnd).trim();
        if (/^(references|bibliography|works cited|literature cited|notes)\s*$/i.test(prevLine)) start = prevLineStart;
        else start = lineStart;
        return [start, b];
      });
    }
    function buildEntries(text, items, opts) {
      opts = opts || {};
      const H = clnV3.buildFold(text), TH = clnV3.buildTight(text);
      const entries = [];
      for (const it of (items || [])) {
        if (!it || typeof it.full !== "string" || it.full.trim().length < 8) continue;
        const surnames = (Array.isArray(it.surnames) ? it.surnames : (it.surname ? [it.surname] : [])).map(norm).filter(Boolean);
        const ym = it.year != null ? String(it.year).match(/(?:19|20)\d{2}[a-z]?/) : null;
        const year = ym ? ym[0] : null;
        const digital = !!it.digital || URL_RE.test(it.full);
        entries.push({ full: it.full.replace(/\s+/g, " ").trim(), surnames, year, digital, index: clnRefs.indexLabel(it.full, year, surnames), span: locateEntrySpan(text, it.full, H, TH) });
      }
      const located = entries.filter((e) => e.span).length;
      const regions = clusterRegions(entries.map((e) => e.span), text, opts.gap || 400);
      return { entries, regions, stats: { returned: (items || []).length, kept: entries.length, located, regions: regions.length } };
    }
    function resolveRefRegions(text, reader) {
      const det = clnRefs.bibRegionChars(text);
      const model = (reader && reader.regions) || [];
      const all = [];
      if (det) all.push(det);
      for (const m of model) if (!det || m[1] <= det[0] || m[0] >= det[1]) all.push(m);
      return clnRefs.refRegions(text, { regions: all });
    }
    function shouldRead(rec, opts) {
      opts = opts || {};
      const cites = (rec.cites || []).length;
      if (cites < (opts.minCites || 4)) return false;
      return rec.unmatched.length / cites > (opts.maxUnmatchedRatio || 0.2);
    }
    return { locateEntrySpan, clusterRegions, buildEntries, resolveRefRegions, shouldRead, norm };
  })();

  // POST the spine to /api/cleanr/refblocks → raw reader entries
  // ([{full,surnames,year,digital}]); the client fold-locates them itself.
  async function callRefblocksApi(doc, signal) {
    const data = await askFunction("cleanrRefblocks", { doc, options: {
      reasoning: state.cleanrReasoning || { effort: "low" }, temperature: 0,
    } }, signal, { web: false });
    return Array.isArray(data.items) ? data.items : [];
  }

  // POST one spine chunk to /api/cleanr/tag → [{text,type,work}].
  async function callTagApi(chunk, signal) {
    const data = await askFunction("cleanrTag", { chunk, options: {
      reasoning: state.cleanrReasoning || { effort: "low" }, temperature: 0,
      promptTemplate: (state.cleanrPrompt && /\{\{PASSAGE\}\}/.test(state.cleanrPrompt)) ? state.cleanrPrompt : undefined,
    } }, signal, { web: false });
    return Array.isArray(data.items) ? data.items : [];
  }

  // Adapt the v3 engine output into the linked-renderer's doc shape:
  //   main: runs {id, order, text, spineRange, page}; meta: {reference, marker,
  //   citedBy:[{quote, spineRange, page, bbox}]}; plus nonlang regions.
  // Expand a superscript anchor's text into the reference numbers it points at:
  // "1,2" -> [1,2]; "3–6"/"3-6" -> [3,4,5,6]; "17,18" -> [17,18].
  function clnAnchorNumbers(text) {
    const out = [];
    (text || "").split(",").forEach((part) => {
      const m = part.trim().match(/^(\d+)\s*[–—-]\s*(\d+)$/);
      if (m) { for (let n = +m[1]; n <= +m[2] && n - m[1] < 60; n++) out.push(n); }
      else { const k = part.trim().match(/\d+/); if (k) out.push(+k[0]); }
    });
    return out;
  }

  const clnIsDigital = (s) => /https?:\/\/|www\.|doi\.|\bdoi\b|arxiv|\.com\b|\.org\b|\.gov\b|\.net\b|\.edu\b|\bhttps?\b/i.test(s || "");

  // v4: assemble the doc from the LINEARIZED pdf.md + meta spans (in md coords).
  // The left box shows pdf.md (references spliced inline at their citation point),
  // so there is no anchor re-insertion. `coord` = { prov, txtTokens } maps md
  // offsets back to pdf.txt for page coordinates.
  function clnV3ToDoc(mdSpine, layout, metaSpans, opts, coord, nlMd) {
    const text = mdSpine.text || ""; // pdf.md
    // nlMd: nonlang-region spans (md coords) — lifted out of main with their
    // reading-order markers, but NOT meta entries (a table is not a reference).
    const built = clnV3.buildMain(text, (nlMd && nlMd.length) ? [...metaSpans, ...nlMd] : metaSpans, []);
    const txtTokens = (coord && coord.txtTokens) || [];
    const tokAtTxt = (off) => { if (!txtTokens.length) return null; let lo = 0, hi = txtTokens.length - 1, b = null; while (lo <= hi) { const m = (lo + hi) >> 1; if (txtTokens[m].end > off) { b = txtTokens[m]; hi = m - 1; } else lo = m + 1; } return b; };
    const pageAt = (mdOff) => { if (!coord) return null; const tk = tokAtTxt(clnLin.mdToTxt(coord.prov, mdOff)); return tk ? tk.page : null; };
    const main = built.runs.map((r, i) => ({ id: i, order: i, text: text.slice(r.spineStart, r.spineEnd), spineRange: [r.spineStart, r.spineEnd], page: pageAt(r.spineStart), regions: [] }));
    const entries = clnV3.reconcileMeta(metaSpans, text, []);
    const meta = entries.map((e, ri) => ({
      reference: e.citation, marker: null, work: e.work, kind: clnIsDigital(e.citation) ? "digital" : "analog", count: e.count,
      hue: Math.round((ri * 137.508) % 360),
      citedBy: e.occurrences.map((o) => ({ quote: o.context || o.text, sentence: o.sentence, spineRange: [o.spineStart, o.spineEnd], ctxRange: [o.ctxStart, o.ctxEnd], page: pageAt(o.spineStart) })),
    }));
    // ── pdf.txt box data (the original raw spine) ──
    const prov = (coord && coord.prov) || [];
    const txtText = (coord && coord.txtText) || "";
    // main runs in pdf.txt coords (md range -> txt range via provenance)
    const txtRuns = main.map((r) => ({ id: r.id, txtRange: [clnLin.mdToTxt(prov, r.spineRange[0]), clnLin.mdToTxt(prov, r.spineRange[1])] }));
    // pdf.txt anchors -> the meta entries their splices belong to (reliable: via
    // the linearizer's provenance, not a number guess)
    const occOf = (mdPos) => { for (let ri = 0; ri < meta.length; ri++) for (const c of meta[ri].citedBy) if (c.spineRange && mdPos >= c.spineRange[0] && mdPos < c.spineRange[1]) return ri; return -1; };
    const anchTextAt = new Map(((layout && layout.anchors) || []).map((a) => [a.pos, a.text]));
    const byPos = new Map();
    for (const p of prov) {
      if (p.kind !== "ref" || p.anchorPos == null) continue;
      const ri = occOf(p.mdStart);
      const a = byPos.get(p.anchorPos) || { pos: p.anchorPos, text: anchTextAt.get(p.anchorPos) || "•", refs: [] };
      if (ri >= 0 && !a.refs.includes(ri)) a.refs.push(ri);
      byPos.set(p.anchorPos, a);
    }
    const txtAnchors = [...byPos.values()].sort((x, y) => x.pos - y.pos);

    return Object.assign({
      schemaVersion: 4, mode: "cleanr",
      source: Object.assign({ kind: mdSpine.source ? mdSpine.source.kind : "pdf" }, mdSpine.source || {}),
      rawText: text, txtText, txtRuns, txtAnchors, main, meta, anchors: [], nonlang: (layout && layout.nonlang) || [],
      _mainText: built.mainText,
      metadata: { model: modelName() },
    }, opts || {});
  }

  // Author–year reconciliation probe (deterministic, cheap): if the document
  // has a parseable author–year bibliography, the reconciler drives meta
  // (reference headers + citing sentences), pdf.md (full-ref substituted,
  // bibliography removed), and main (all cites stripped, nonlang lifted)
  // directly — the LLM tagging pass is redundant for those artifacts, so the
  // caller skips it. All artifacts are precomputed here so a failure in any
  // of them falls back to the tagger path BEFORE tagging is skipped.
  async function cleanrProbe(spineText, nlSpans, sig) {
    try {
      let r = clnRefs.reconcile(spineText);
      if (r.references.length < 3) return null;
      // Guarded LLM reader fallback: when the deterministic match is low-confidence
      // (many cites unmatched — mis-parsed entry styles like ICLR/arXiv), ask the
      // model to read the reference list robustly and reconcile against its
      // entries. Adopt it only if it matches strictly more cites; otherwise keep
      // the deterministic result. High-confidence docs never invoke the model.
      let regions = null;
      if (clnRefBlocks.shouldRead(r)) {
        try {
          const items = await callRefblocksApi(spineText, sig);
          const built = clnRefBlocks.buildEntries(spineText, items);
          const cand = clnRefs.reconcileWith(spineText, built.entries, clnRefBlocks.resolveRefRegions(spineText, built));
          if (cand.references.length >= 3 && cand.unmatched.length < r.unmatched.length) {
            r = cand; regions = cand.regions;
          }
        } catch (e) { if (e.name === "AbortError") throw e; console.warn("refblocks reader failed (using deterministic):", e.message); }
      }
      const opts = regions ? { regions } : {};
      return {
        references: r.references, unmatched: r.unmatched, readerUsed: !!regions,
        md: clnRefs.linearizeMd(spineText, r, opts),
        mainTxt: clnRefs.mainText(spineText, r, Object.assign({ nonlang: nlSpans }, opts)),
        metas: clnRefs.metaEntries(spineText, r),
      };
    } catch (e) { console.warn("author–year probe failed (using tagger):", e.message); return null; }
  }

  // nonlang spans (txt coords) -> md coords via the linearizer's provenance.
  // Spans with no body image in pdf.md (inside removed reference-list regions)
  // are dropped.
  function cleanrNlToMd(nlSpans, prov) {
    return (nlSpans || []).map((s) => {
      const a = clnLin.txtToMd(prov, s.start);
      if (s.end <= s.start) return a == null ? null : Object.assign({}, s, { start: a, end: a });
      const b = clnLin.txtToMd(prov, s.end - 1);
      return (a == null || b == null) ? null : Object.assign({}, s, { start: a, end: b + 1 });
    }).filter(Boolean);
  }

  // Boilerplate region(s) (txt coords) -> md spans for buildMain: removed from
  // main, carry no marker, and (because they go through the nlMd channel, not
  // metaSpans) are never meta entries. Covers academic front-matter + web
  // preamble + news furniture + print chrome. Used by the tagger path;
  // reconciled docs strip the same via clnRefs.mainText (mainRegions).
  function cleanrFrontMatterMd(spineText, prov) {
    return clnRefs.boilerplateRegions(spineText || "").map(([s, e]) => {
      const a = clnLin.txtToMd(prov, s), b = clnLin.txtToMd(prov, e - 1);
      return (a == null || b == null || b + 1 <= a) ? null : { start: a, end: b + 1, type: "frontmatter" };
    }).filter(Boolean);
  }

  // A footnote is a CITATION footnote (→ meta) when its body is a string
  // citation: it opens with a citation signal (See/Cf./Accord/Compare/E.g.) and
  // carries reference apparatus, or is overwhelmingly cite tokens. Biased HARD
  // toward SUBSTANTIVE (kept as prose in main's Footnotes section): misfiling a
  // discussion footnote into meta loses narrative, whereas a citation left in
  // main is merely untidy.
  const FN_CITE_TOK = /\b\d+\s+[A-Z][A-Za-z.]*\.?\s+\d+|\b[A-Z][A-Za-z.]*\.?\s+v\.\s+[A-Z]|§+|\(\d{4}[a-z]?\)|U\.\s?S\.|F\.\s?\d?d\b|S\.\s?Ct\.|L\.\s?Ed\.|https?:\/\/|\bdoi\b/g;
  function clnFootnoteIsCitation(text) {
    const t = (text || "").replace(/\s+/g, " ").trim();
    if (t.length < 12) return false;
    const tokens = (t.match(FN_CITE_TOK) || []).length;
    if (/^(?:see\b|cf\.|accord\b|compare\b|but see\b|contra\b|see also\b|e\.\s?g\.)/i.test(t) && tokens >= 1) return true;
    return tokens >= 3 && tokens >= t.split(/\s+/).length * 0.18;
  }
  // Match each footnote to the in-text call-site (anchor) carrying the same
  // marker, walking BOTH in document order so per-section marker resets
  // (majority 1…n then dissent 1…n) line up. Returns Map footnoteIndex→anchor.
  function clnFootnoteCallSites(fns, anchors) {
    const anch = (anchors || []).filter((a) => a && a.pos != null).slice().sort((a, b) => a.pos - b.pos);
    const used = new Array(anch.length).fill(false);
    const out = new Map(); let cur = 0;
    for (let i = 0; i < fns.length; i++) {
      const mk = String(fns[i].marker || "").trim();
      if (!mk) continue;
      for (let j = cur; j < anch.length; j++) {
        if (!used[j] && String(anch[j].text || "").trim() === mk) { used[j] = true; out.set(i, anch[j]); cur = j + 1; break; }
      }
    }
    return out;
  }
  // Footnotes — the extractor lifts bottom-of-page footnote blocks out of the
  // inline reading flow (they otherwise break sentences across page bottoms) into
  // layout.footnotes. Citation footnotes are re-homed into meta (with the citing
  // sentence recovered from their call-site marker); substantive footnotes are
  // relocated to a labeled section at the END of main (preserved + readable).
  // All are stashed on doc.footnotes for the .cleanr.
  function cleanrAppendFootnotes(doc, layout, spineText) {
    const all = (((layout || {}).footnotes) || []).filter((f) => f && (f.text || "").trim());
    if (!doc || !all.length) return;
    doc.footnotes = all;
    const callsite = clnFootnoteCallSites(all, (layout || {}).anchors);
    const keep = [], metaAdds = [];
    all.forEach((f, i) => {
      const text = (f.text || "").replace(/\s+/g, " ").trim();
      if (clnFootnoteIsCitation(text)) {
        const a = callsite.get(i);
        const sent = (a && spineText) ? clnV3.sentenceAround(spineText, a.pos, a.pos) : "";
        metaAdds.push({ reference: text, index: undefined, marker: null,
          kind: clnIsDigital(text) ? "digital" : "analog",
          count: sent ? 1 : 0, citingSentences: sent ? [sent] : [],
          citedBy: sent ? [{ quote: sent }] : [] });
      } else keep.push(f);
    });
    if (metaAdds.length) doc.meta = [...(doc.meta || []), ...metaAdds];
    doc.footnotesToMeta = metaAdds.length;
    if (keep.length) {
      const lines = keep.map((f, i) => `${f.marker || (i + 1)}. ${(f.text || "").replace(/\s+/g, " ").trim()}`);
      const section = "\n\nFootnotes\n\n" + lines.join("\n");
      if (typeof doc._mainText === "string") doc._mainText += section;
      if (doc._reconciled && doc.main && doc.main[0]) doc.main[0].text = doc._mainText;
    }
  }
  // Digital locators (repo/project/dataset URLs) sitting in the excised front-
  // matter are pointers to OTHER documents → meta, not dropped prose. Deduped
  // against meta references that already contain the URL.
  function cleanrAddFrontMatterLocators(doc, spineText) {
    if (!doc || !spineText) return;
    const locs = clnRefs.frontMatterLocators(spineText);
    if (!locs.length) return;
    const haveText = (doc.meta || []).map((r) => (r.reference || "").toLowerCase()).join("\n");
    const add = locs.filter((l) => !haveText.includes((l.reference || "").toLowerCase()))
      .map((l) => ({ ...l, marker: null, count: 0, citedBy: [] }));
    if (add.length) doc.meta = [...(doc.meta || []), ...add];
  }

  // In-prose hyperlinks (layout.links) are pointers to OTHER documents → clean
  // digital meta locators. The tagger path's reconcileMeta turns the linearizer's
  // link splices into messy/duplicated URL-only entries with wrong citing
  // sentences; here we replace them with one deduped entry per outbound URL,
  // each carrying the sentence around its real anchor position. Self/canonical
  // and site-navigation links (author/topic/tag pages, homepage) are dropped.
  // Reconciled (academic) docs are untouched — their meta comes from the bib.
  const clnNormUrl = (u) => (u || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[#?].*$/, "").replace(/\/+$/, "");
  const CLN_NAV_PATH = /\/(?:authors?|topics?|tags?|categor(?:y|ies)|section|subscri(?:be|ption)|about|account|newsletters?|sitemap|privacy|terms|contact)(?:\/|$)/i;
  function clnIsNavUrl(u) {
    const n = clnNormUrl(u);
    if (!n) return true;
    const slash = n.indexOf("/");
    if (slash < 0 || slash === n.length - 1) return true; // bare host (homepage)
    return CLN_NAV_PATH.test(n.slice(slash));
  }
  const clnIsBareUrlRef = (s) => { const t = (s || "").trim(); return /^(?:https?:\/\/|www\.)\S+$/i.test(t) || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S+$/i.test(t); };
  function cleanrCleanLinkMeta(doc, layout, spineText) {
    if (!doc || doc._reconciled || !spineText) return;
    const canon = clnNormUrl(clnRefs.webCanonicalUrl(spineText) || "");
    const seen = new Set(); const clean = [];
    for (const l of ((layout || {}).links || [])) {
      if (!l || !l.uri) continue;
      const key = clnNormUrl(l.uri);
      if (!key || key === canon || seen.has(key) || clnIsNavUrl(l.uri)) continue;
      seen.add(key);
      const pos = l.start != null ? l.start : l.pos;
      const sent = (pos != null) ? clnV3.sentenceAround(spineText, pos, l.end != null ? l.end : pos) : "";
      clean.push({ reference: l.uri, index: clnRefs.stripUrl(l.uri), marker: null, kind: "digital",
        count: sent ? 1 : 0, citingSentences: sent ? [sent] : [], citedBy: sent ? [{ quote: sent }] : [] });
    }
    // drop the linearizer-derived URL-only meta entries, keep real (analog) meta
    const kept = (doc.meta || []).filter((r) => !clnIsBareUrlRef(r.reference));
    doc.meta = [...kept, ...clean];
  }

  // Post-assembly overrides shared by startCleanrGeneration and the headless
  // prep chain (runCleanrToStrings). Mutates `doc`; returns a status line.
  //  - rec (author–year): reconciler output drives rawText/main/meta.
  //  - numbered list: deterministic anchor↔entry reference table replaces the
  //    tagger's work-label grouping for spliced works; tagger-only meta kept.
  function cleanrApplyOverrides(doc, { rec, lin, mdText, spans }) {
    if (rec) {
      doc._reconciled = true;
      doc.rawText = rec.md;
      doc._mainText = rec.mainTxt;
      doc.meta = rec.metas.map((r) => ({
        reference: r.reference, index: r.index, marker: null, kind: r.kind, hue: r.hue,
        count: r.citingSentences.length, citingSentences: r.citingSentences,
        citedBy: r.citingSentences.map((s) => ({ quote: s })),
      }));
      doc.main = [{ id: 0, order: 0, text: doc._mainText, spineRange: null, page: null, regions: [] }];
      return `Reconciled ${doc.meta.length} references (author–year) · ${rec.unmatched.length} unmatched cites.`;
    }
    const splicesN = lin.provenance.filter((p) => p.kind === "ref" && p.refNum != null);
    if ((lin.entries || []).length >= 3 && splicesN.length) {
      try {
        const byNum = new Map();
        // drop fragments that are not sentence-like (affiliation-superscript
        // anchors in the author block yield bare name fragments): keep only
        // sentence-final text or runs long enough to read as a clause.
        const sentenceLike = (s) => /[.!?]["”)]?$/.test(s) || s.length >= 60;
        for (const p of splicesN) {
          if (!byNum.has(p.refNum)) byNum.set(p.refNum, { num: p.refNum, reference: mdText.slice(p.mdStart, p.mdEnd).replace(/\s+/g, " ").trim(), sents: [], ctxRanges: [] });
          const e = byNum.get(p.refNum);
          const s = clnV3.citingSentence(mdText, spans, p.mdStart, p.mdEnd);
          if (s && sentenceLike(s) && !e.sents.includes(s)) { e.sents.push(s); e.ctxRanges.push(clnV3.sentenceRange(mdText, p.mdStart, p.mdEnd)); }
        }
        const nums = [...byNum.values()].sort((a, b) => a.num - b.num);
        const numbered = nums.map((e, i) => ({
          reference: e.reference, index: String(e.num), marker: String(e.num),
          kind: clnIsDigital(e.reference) ? "digital" : "analog",
          hue: Math.round((i * 137.508) % 360), count: e.sents.length,
          citingSentences: e.sents,
          citedBy: e.sents.map((s, k) => ({ quote: s, ctxRange: e.ctxRanges[k] })),
        }));
        const spliceRanges = splicesN.map((p) => [p.mdStart, p.mdEnd]);
        const overlapsSplice = (c) => c.spineRange && spliceRanges.some(([s, e]) => c.spineRange[0] < e && c.spineRange[1] > s);
        const extras = (doc.meta || []).filter((r) => !(r.citedBy || []).some(overlapsSplice));
        doc.meta = [...numbered, ...extras];
        // re-point pdf.txt anchors at the new meta order (anchor -> refNum -> index)
        const riOfNum = new Map(nums.map((e, i) => [e.num, i]));
        const byPos = new Map();
        for (const p of splicesN) {
          if (p.anchorPos == null || !riOfNum.has(p.refNum)) continue;
          const a = byPos.get(p.anchorPos) || { pos: p.anchorPos, text: ((doc.txtAnchors || []).find((x) => x.pos === p.anchorPos) || {}).text || "•", refs: [] };
          if (!a.refs.includes(riOfNum.get(p.refNum))) a.refs.push(riOfNum.get(p.refNum));
          byPos.set(p.anchorPos, a);
        }
        doc.txtAnchors = [...byPos.values()].sort((x, y) => x.pos - y.pos);
        doc._numberedRefs = numbered.length;
        return `Numbered reference list: ${numbered.length} entries (+${extras.length} other meta).`;
      } catch (e) { console.warn("numbered reference table skipped:", e.message); }
    }
    return null;
  }

  // ──────────────────────────────────────────────────────────────────────
  // PRE-PROCESSING CHAIN  (input → cleanr → atomizr → mode)
  // Drag-in + cleanr/atomizr toggles for vennr / contrastr / questionr (and
  // PDF drag-in for atomizr). Each input box may carry an attached PDF; at
  // generate-time every box's content is resolved to a plain-text string via
  // the configured chain before the mode consumes it.
  // ──────────────────────────────────────────────────────────────────────

  // boxId (textarea id) -> attached PDF File. Survives panel re-render only if
  // the textarea id is stable; cleared on mode switch.
  const prepFiles = new Map();

  // Current pre-process config from the controls bar (vennr/contrastr/questionr).
  function prepConfig() {
    const ck = (id, dflt) => { const el = $(id); return el ? el.checked : dflt; };
    const lvl = $("prep-atomizr-level");
    return {
      cleanrMain: ck("prep-cleanr-main", true),
      cleanrMeta: ck("prep-cleanr-meta", false),
      atomizr: ck("prep-atomizr", true),
      level: lvl ? (parseInt(lvl.value, 10) || 1) : 1,
    };
  }

  // One delegated drag-in handler on the persistent #doc-panels container — works
  // for every mode's boxes (static contrastr panels + rendered vennr/questionr/
  // atomizr panels) without per-renderer wiring.
  let _prepDelegationWired = false;
  function wirePrepDelegation() {
    if (_prepDelegationWired) return;
    const root = $("doc-panels");
    if (!root) return;
    _prepDelegationWired = true;
    const panelTextarea = (el) => {
      const panel = el && el.closest ? el.closest(".doc-panel") : null;
      if (!panel) return null;
      const ta = panel.querySelector("textarea");
      return ta ? { panel, ta } : null;
    };
    // cleanr wires its own drop; hilink has no pre-process chain. Restrict to the
    // four modes that consume the preprocessing.
    const PREP_MODES = new Set(["vennr", "contrastr", "questionr", "atomizr", "dependr"]);
    ["dragover", "dragenter"].forEach((ev) => root.addEventListener(ev, (e) => {
      if (!PREP_MODES.has(state.mode)) return;
      const hit = panelTextarea(e.target);
      if (hit) { e.preventDefault(); hit.panel.classList.add("prep-dragover"); }
    }));
    ["dragleave", "dragend"].forEach((ev) => root.addEventListener(ev, (e) => {
      const hit = panelTextarea(e.target);
      if (hit) hit.panel.classList.remove("prep-dragover");
    }));
    root.addEventListener("drop", (e) => {
      if (!PREP_MODES.has(state.mode)) return;
      const hit = panelTextarea(e.target);
      if (!hit) return;
      e.preventDefault();
      hit.panel.classList.remove("prep-dragover");
      const file = e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) prepIngestFile(file, hit.panel, hit.ta.id);
    });
  }

  // PDF → attach a chip to its box (processed at generate-time); text/markdown →
  // read straight into the textarea.
  function prepIngestFile(file, panel, textareaId) {
    if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") {
      prepFiles.set(textareaId, file);
      prepRenderChip(panel, textareaId);
      return;
    }
    const reader = new FileReader();
    reader.onload = (ev) => { const ta = $(textareaId); if (ta) ta.value = ev.target.result; };
    reader.readAsText(file);
  }

  function prepRenderChip(panel, textareaId) {
    if (!panel) return;
    let area = panel.querySelector(".prep-chip-area");
    if (!area) {
      area = document.createElement("div");
      area.className = "prep-chip-area";
      const ta = panel.querySelector("textarea");
      panel.insertBefore(area, ta || null);
    }
    const f = prepFiles.get(textareaId);
    const ta = panel.querySelector("textarea");
    if (!f) { area.innerHTML = ""; if (ta) ta.style.display = ""; return; }
    const mb = (f.size / 1048576).toFixed(1);
    area.innerHTML = `<div class="cleanr-chip"><span class="cleanr-chip-icon">📄</span><span class="cleanr-chip-name">${escHtml(f.name)}</span><span class="cleanr-chip-size">${mb} MB</span><button type="button" class="cleanr-chip-x" title="Remove">✕</button></div>`;
    if (ta) ta.style.display = "none";
    const x = area.querySelector(".cleanr-chip-x");
    if (x) x.addEventListener("click", () => { prepFiles.delete(textareaId); area.innerHTML = ""; if (ta) ta.style.display = ""; });
  }

  // Clear attached PDFs (on mode switch / panel-count change).
  function prepClearFiles() {
    prepFiles.clear();
    document.querySelectorAll(".prep-chip-area").forEach((a) => { a.innerHTML = ""; });
    document.querySelectorAll(".doc-panel textarea").forEach((t) => { t.style.display = ""; });
  }

  // Headless cleanr: PDF File → a local .cleanr doc (does NOT touch cleanrState).
  // Mirrors startCleanrGeneration's orchestration without any rendering:
  // author–year probe (skips the LLM tagging pass when it fires), nonlang
  // stripping, and the reconciled/numbered overrides all apply here too.
  async function runCleanrToStrings(file, sig) {
    const spine = await callSpineApi(file, sig);
    const layout = spine.layout || { nonlang: [], anchors: [], furniture: [] };
    const lin = clnLin.linearize(spine.text, layout.anchors || [], { links: layout.links || [] });
    const mdText = lin.md;
    const mdSpine = { text: mdText, source: spine.source };
    const coord = { prov: lin.provenance, txtTokens: spine.tokens || [], txtText: spine.text };
    const apparatus = clnLin.findApparatusSpans(mdText).map((s) => ({ start: s.start, end: s.end, type: "idref", work: null, text: s.text }));
    const splices = lin.provenance.filter((p) => p.kind === "ref").map((p) => ({ start: p.mdStart, end: p.mdEnd, type: "biblio", work: null, text: mdText.slice(p.mdStart, p.mdEnd) }));
    const known = [...apparatus, ...splices];
    const mergeSpans = (spans) => {
      const s = spans.slice().sort((a, b) => a.start - b.start || b.end - a.end); const out = [];
      for (const x of s) { const last = out[out.length - 1]; if (last && x.start < last.end) { last.end = Math.max(last.end, x.end); if (!last.work && x.work) last.work = x.work; } else out.push({ ...x }); } return out;
    };
    const nlSpans = clnV3.nonlangSpans(spine.tokens || [], layout.nonlang || []);
    // front-matter (banner + author/affiliation/email/URL) lifted from main like
    // a nonlang region: into buildMain (removed from main, no marker) but NOT a
    // meta entry. Only affects the tagger path; reconciled docs overwrite main.
    const frontMd = cleanrFrontMatterMd(spine.text, lin.provenance);
    const nlMd = [...cleanrNlToMd(nlSpans, lin.provenance), ...frontMd];
    const rec = await cleanrProbe(spine.text, nlSpans, sig);
    let spans;
    if (rec) {
      spans = mergeSpans(known);
    } else {
      const chunks = clnV3.chunkText(mdText, 7000);
      const perChunk = new Array(chunks.length);
      await clnPool(chunks, 6, async (ch, idx) => {
        let items = [];
        try { items = await callTagApi(ch.text, sig); }
        catch (e) { if (e.name === "AbortError") throw e; }
        perChunk[idx] = { start: ch.start, text: ch.text, items };
      }, sig);
      spans = mergeSpans([...clnV3.locateSpans(mdText, perChunk.filter(Boolean)).spans, ...known]);
    }
    const doc = clnV3ToDoc(mdSpine, layout, spans, {}, coord, nlMd);
    cleanrApplyOverrides(doc, { rec, lin, mdText, spans });
    cleanrCleanLinkMeta(doc, layout, spine.text);
    cleanrAddFrontMatterLocators(doc, spine.text);
    cleanrAppendFootnotes(doc, layout, spine.text);
    return { doc, spineText: spine.text };
  }

  // Clean plain TEXT (no PDF): chunk → cleanSectionRobust each → reconcile refs.
  // Returns { body, references } — the shape atomizr's clean-first + the prep text
  // path expect. (This was referenced but never defined on the branch.)
  async function callCleanrApi(doc, sig) {
    const sections = clnV3.chunkText(doc, 6000);
    const cleaned = await clnPool(sections, 6, async (c) => cleanSectionRobust({ text: c.text }, sig), sig);
    const body = cleaned.map((r) => r.body).join("\n\n");
    let refs = cleaned.flatMap((r) => r.references || []);
    if (refs.length) {
      try { const rc = await callReconcileApi(refs, doc, sig); if (rc && Array.isArray(rc.references)) refs = rc.references; }
      catch (e) { if (e.name === "AbortError") throw e; }
    }
    return { body, references: refs };
  }

  // Headless atomizr: text → atomized text. Level 1 = atomic sentences (joined);
  // higher levels run the summary rounds best-effort and join the target level.
  // Atomize text for the prep chain. Returns { surface, atoms }: `surface` is
  // the sentence text handed to the analysis model; `atoms` is the level-1
  // atom table (sentence + verbatim spans into `text`) that grounds the
  // surface back to its source — null when unmappable (level > 1 summaries).
  async function atomizrToPrep(text, level, sig) {
    if (!text || !text.trim()) return { surface: text || "", atoms: null };
    const data = await callAtomizrApi(text, sig);
    const atoms = (data.atoms || []).filter((a) => a && a.sentence);
    if (!atoms.length) return { surface: text, atoms: null };
    if (level > 1 && typeof runSummaryRoundsFor === "function") {
      try {
        const seed = atoms.map((a, i) => ({ id: i, ordinal: i + 1, sentence: a.sentence }));
        const res = await runSummaryRoundsFor(seed, sig, "prep");
        const levels = (res && res.levels) || [];
        const target = levels[Math.min(level - 2, levels.length - 1)];
        if (target && target.length) {
          // Summary sentences carry no span grounding, so this surface cannot
          // be mapped back; the GUI will display the surface itself.
          return { surface: target.map((x) => x.sentence || x.text).filter(Boolean).join(" "), atoms: null };
        }
      } catch (e) { if (e.name === "AbortError") throw e; /* fall back to level-1 atoms */ }
    }
    return { surface: atoms.map((a) => a.sentence).join(" "), atoms };
  }

  // Resolve one input box (PDF or text + config) through the prep chain.
  // Returns { ground, surface, atoms, chain }:
  //   ground  — grounding text that highlights display against (the raw input
  //             for text boxes; cleanr main(+meta) — the nearest displayable
  //             text layer — for PDFs)
  //   surface — processed text the model analyzes (=== ground when no prep)
  //   atoms   — atom table mapping surface sentences to verbatim spans of the
  //             atomizr input (null when the chain is unmappable)
  //   chain   — prep steps applied, recorded for provenance
  async function clnResolveText(file, text, cfg, sig) {
    const chain = [];
    let composed;
    if (cfg.cleanrMain || cfg.cleanrMeta) {
      let mainTxt = "", metaTxt = "";
      if (file) {
        const { doc } = await runCleanrToStrings(file, sig);
        mainTxt = cleanrMainText(doc); metaTxt = cleanrMetaText(doc);
      } else {
        const r = await callCleanrApi(text, sig);
        mainTxt = r.body || "";
        metaTxt = (r.references || []).map((x) => typeof x === "string" ? x : ((x.marker != null ? x.marker + ". " : "") + (x.text || x.reference || x.citation || ""))).filter(Boolean).join("\n");
      }
      const parts = [];
      if (cfg.cleanrMain) { parts.push(mainTxt); chain.push("cleanr-main"); }
      if (cfg.cleanrMeta && metaTxt) { parts.push(metaTxt); chain.push("cleanr-meta"); }
      composed = parts.join("\n\n").trim();
    } else {
      // both cleanr boxes off: PDF → pdf.txt extraction only; text → as-is.
      composed = file ? ((await callSpineApi(file, sig)).text || "") : text;
      if (file) chain.push("pdf-spine");
    }
    // Grounding surface: the raw pasted text, or for PDFs the cleanr/spine
    // text. Atom spans quote `composed`; for text input with cleanr on they
    // are located in the raw ground via the normalized matcher.
    const ground = file ? composed : text;
    if (!cfg.atomizr) return { ground, surface: composed, atoms: null, chain, cleanText: null };
    const { surface, atoms } = await atomizrToPrep(composed, cfg.level || 1, sig);
    chain.push("atomizr@" + (cfg.level || 1));
    // The cleanr intermediate (atomizr's input) — kept when it is its own
    // layer, i.e. distinct from both the ground and the analysis surface.
    const cleanText = composed !== ground && composed !== surface ? composed : null;
    return { ground, surface, atoms, chain, cleanText };
  }

  // Resolve a list of box ids (in order) to processed document strings, honoring
  // the current prep config. On any per-box error the raw text is kept (input is
  // never lost). Returns array aligned to ids.
  async function prepGather(ids, sig) {
    const cfg = prepConfig();
    const anyFile = ids.some((id) => prepFiles.has(id));
    const rawEntry = (t) => ({ ground: t, surface: t, atoms: null, chain: [] });
    // Nothing to do (no PDFs, both cleanr off, atomizr off) → fast path: raw text.
    if (!anyFile && !cfg.cleanrMain && !cfg.cleanrMeta && !cfg.atomizr) {
      return ids.map((id) => { const ta = $(id); return rawEntry(ta ? ta.value.trim() : ""); });
    }
    if (typeof updateStatus === "function") updateStatus(`Pre-processing ${ids.length} input${ids.length !== 1 ? "s" : ""} in parallel…`, null, null);
    // Each box's chain is independent (cleanr/atomizr per document) — run
    // them concurrently; a per-box failure keeps that box's raw text.
    return Promise.all(ids.map(async (id) => {
      const ta = $(id);
      const file = prepFiles.get(id) || null;
      const text = ta ? ta.value.trim() : "";
      if (!file && !text) return rawEntry("");
      try {
        return await clnResolveText(file, text, cfg, sig);
      } catch (e) {
        if (e.name === "AbortError") throw e;
        console.warn(`prep box ${id} failed, keeping raw:`, e.message);
        return rawEntry(text || "");
      }
    }));
  }

  // ── Prep grounding (see prep-resolve.js) ─────────────────────────
  // A mode's state carries: docs (analysis surface the engine quotes),
  // groundDocs (what panels display), prepInfo ({surface, atoms, chain} per
  // doc, null when raw). Selections always quote `docs`; display resolves
  // them onto `groundDocs` via the atom table.
  function prepDisplayGround(p) {
    // Ground is displayable unless an atomizr step produced an unmappable
    // surface (level > 1 summaries) — then the surface itself is shown.
    return !!p.atoms || !(p.chain || []).some((c) => String(c).indexOf("atomizr") === 0);
  }
  function prepApplyTo(st, pdocs) {
    st.docs = pdocs.map((p) => p.surface);
    st.groundDocs = pdocs.map((p) => (prepDisplayGround(p) ? p.ground : p.surface));
    st.prepInfo = pdocs.map((p) => (p.surface !== p.ground || p.atoms ? { surface: p.surface, atoms: p.atoms, chain: p.chain, cleanText: p.cleanText || null } : null));
  }
  function displayDoc(st, i) {
    return st.groundDocs && st.groundDocs[i] != null ? st.groundDocs[i] : st.docs[i];
  }
  // Map model selections (quotes of the prep surface) to ground-span queries.
  function prepSegs(st, docIndex, segs) {
    const p = st.prepInfo && st.prepInfo[docIndex];
    if (!p || !p.atoms || typeof PrepResolve === "undefined") return segs;
    return PrepResolve.resolveSelections(p, segs);
  }
  // The `preprocess` block written into saved files (null when no prep ran).
  function prepSaveBlock(st) {
    if (!st.prepInfo || !st.prepInfo.some(Boolean)) return null;
    return { docs: st.prepInfo.map((p) => (p ? { chain: p.chain || [], surface: p.surface, atoms: p.atoms || null, cleanText: p.cleanText || null } : null)) };
  }
  // Restore prep state from a loaded file: documents[] hold the ground text;
  // preprocess.docs[] hold the surface + atom table per document.
  function prepLoadApply(st, data) {
    st.groundDocs = undefined; st.prepInfo = undefined;
    const pp = data && data.preprocess;
    if (!pp || !Array.isArray(pp.docs)) return;
    st.groundDocs = st.docs.slice();
    st.prepInfo = pp.docs.map((p) => (p ? { surface: p.surface, atoms: p.atoms || null, chain: p.chain || [], cleanText: p.cleanText || null } : null));
    st.docs = st.docs.map((t, i) => (pp.docs[i] && pp.docs[i].surface != null ? pp.docs[i].surface : t));
    st.redactedDocs = [...st.docs];
  }

  // ── "Show stack" — render the prep layers as extra panels ────────
  // Appended to the right of the ground panels inside #vennr-doc-panels,
  // so parallax, highlight visibility, and sidebar scroll apply unchanged.
  // Pipeline order left→right: ground · cleanr intermediate · atomizr surface.
  function appendPrepStack(st, panelsContainer) {
    if (!st.prepInfo || !st.prepInfo.some(Boolean)) return;
    const layers = [
      { key: "clean", label: "cleanr", textOf: (p) => p.cleanText },
      // Display one atom per block so the regularized grain is visible; the
      // analysis surface (and the saved file) stay space-joined.
      { key: "surface", label: "atomizr", textOf: (p) => (p.atoms ? p.atoms.map((a) => a.sentence).join("\n\n") : null) },
    ];
    const toggle = document.createElement("div");
    toggle.className = "vennr-doc-panel stack-toggle-panel";
    toggle.title = "Show/hide the pre-process layers this analysis ran on";
    toggle.innerHTML = `<span class="stack-toggle-label">${st.showStack ? "stack ◂" : "stack ▸"}</span>`;
    toggle.addEventListener("click", () => {
      st.showStack = !st.showStack;
      toggle.querySelector(".stack-toggle-label").textContent = st.showStack ? "stack ◂" : "stack ▸";
      for (const el of panelsContainer.querySelectorAll(".prep-stack-panel")) {
        el.style.display = st.showStack ? "" : "none";
      }
      requestAnimationFrame(setupParallax);
    });
    panelsContainer.appendChild(toggle);
    for (const layer of layers) {
      for (let i = 0; i < st.prepInfo.length; i++) {
        const p = st.prepInfo[i];
        const text = p && layer.textOf(p);
        if (!text) continue;
        const panel = document.createElement("div");
        panel.className = "vennr-doc-panel prep-stack-panel";
        panel.style.display = st.showStack ? "" : "none";
        panel.innerHTML = `
        <div class="panel-header"><span class="panel-label">Document ${DOC_LABELS[i]} — ${layer.label}</span></div>
        <div class="doc-rendered" tabindex="0" role="region" aria-label="Text" id="prep-${layer.key}-${i}" style="display:block">${renderMarkdown(text)}</div>
      `;
        panelsContainer.appendChild(panel);
      }
    }
  }

  // Re-render the stack boxes' text (clearing old marks). Used by appliers
  // that rebuild highlights from scratch (questionr).
  function resetPrepStack(st) {
    if (!st.prepInfo) return;
    for (let i = 0; i < st.prepInfo.length; i++) {
      const p = st.prepInfo[i];
      if (!p) continue;
      const surfEl = document.getElementById(`prep-surface-${i}`);
      if (surfEl && p.atoms) surfEl.innerHTML = renderMarkdown(p.atoms.map((a) => a.sentence).join("\n\n"));
      const cleanEl = document.getElementById(`prep-clean-${i}`);
      if (cleanEl && p.cleanText) cleanEl.innerHTML = renderMarkdown(p.cleanText);
    }
  }

  // Mirror one result/node's highlights into the stack boxes: the raw
  // selections quote the atomizr surface; the resolved atom spans quote the
  // cleanr intermediate. Same id + color as the ground marks, so visibility
  // toggling and sidebar scroll treat them identically.
  function applyStackHighlightsFor(st, docIndex, rawSegs, id, color) {
    const p = st.prepInfo && st.prepInfo[docIndex];
    if (!p || !rawSegs || !rawSegs.length) return;
    const surfEl = document.getElementById(`prep-surface-${docIndex}`);
    if (surfEl && p.atoms) {
      for (const seg of rawSegs) {
        for (const range of findTextRanges(surfEl, seg)) wrapRangeSegmented(range, id, color);
      }
    }
    const cleanEl = document.getElementById(`prep-clean-${docIndex}`);
    if (cleanEl && p.cleanText && p.atoms && typeof PrepResolve !== "undefined") {
      for (const seg of PrepResolve.resolveSelections(p, rawSegs)) {
        for (const range of findTextRanges(cleanEl, seg)) wrapRangeSegmented(range, id, color);
      }
    }
  }

  // ── Questionr level panels (auto-mode outline view) ──────────────
  // Derive atomizr-style level lists from the question tree: level 1 = the
  // leaf set at exhaustion (most granular), each higher level the partition
  // one split shallower. A branch that stopped early carries its final
  // question down into every more-granular level, so every level tiles the
  // territory. Roots are excluded (the tier root is the sidebar's job).
  function questionrLevelPartitions() {
    const perTier = [];
    for (const rootId of questionrState.tierRoots.map(Number)) {
      const root = questionrState.nodes[rootId];
      if (!root || !root.children || !root.children.length) continue;
      let maxD = 0;
      (function depth(id, d) {
        const n = questionrState.nodes[id];
        if (!n) return;
        maxD = Math.max(maxD, d);
        for (const c of n.children || []) depth(c, d + 1);
      })(rootId, 0);
      const levels = [];
      for (let g = maxD; g >= 1; g--) {
        const ids = [];
        (function collect(id, d) {
          const n = questionrState.nodes[id];
          if (!n) return;
          const isLeaf = !n.children || !n.children.length;
          if (d >= 1 && (d === g || (isLeaf && d < g))) { ids.push(id); return; }
          for (const c of n.children || []) collect(c, d + 1);
        })(rootId, 0);
        levels.push(ids); // levels[0] = most granular
      }
      perTier.push(levels);
    }
    const maxLevels = perTier.reduce((m, l) => Math.max(m, l.length), 0);
    const merged = [];
    for (let i = 0; i < maxLevels; i++) {
      const ids = [];
      // A tier shallower than i contributes its own most-granular partition.
      for (const lv of perTier) ids.push(...lv[Math.min(i, lv.length - 1)]);
      merged.push(ids);
    }
    return merged; // [0] = level 1 (most granular) … last = one short of root
  }

  // Render the level lists as always-visible output panels: for N=1 to the
  // LEFT of the stack control (the outline IS the output); for N>1 to the
  // right of the stack. Marks carry node ids, so sidebar checkbox visibility
  // and colors apply unchanged.
  function appendQuestionrLevelPanels(panelsContainer) {
    if (!panelsContainer) return;
    for (const el of panelsContainer.querySelectorAll(".questionr-level-panel")) el.remove();
    const parts = questionrLevelPartitions();
    if (!parts.length) return;
    const anchor = questionrState.docCount === 1 ? panelsContainer.querySelector(".stack-toggle-panel") : null;
    parts.forEach((ids, i) => {
      const panel = document.createElement("div");
      panel.className = "vennr-doc-panel questionr-level-panel";
      const label = `Questions — level ${i + 1}${i === 0 ? " · most granular" : ""} (${ids.length})`;
      panel.innerHTML =
        `<div class="panel-header"><span class="panel-label">${label}</span>${panelCopyBtnHTML()}</div>` +
        `<div class="doc-rendered" tabindex="0" role="region" aria-label="Text" style="display:block">` +
        ids.map((id) => {
          const n = questionrState.nodes[id];
          return `<div class="doc-line"><mark class="hilink-mark" data-hilink-id="${id}" style="background-color:${colorForHilink(id)}">${escHtml(n ? n.question : "")}</mark></div>`;
        }).join("") +
        `</div>`;
      wirePanelCopy(panel, ids.map((id) => (questionrState.nodes[id] || {}).question || "").join("\n"));
      if (anchor) panelsContainer.insertBefore(panel, anchor);
      else panelsContainer.appendChild(panel);
    });
  }

  // Reset the generate button out of "Stop" mode (used when prep bails early).
  function prepResetBtns(label) {
    state.generating = false; state.abortController = null;
    $("generate-btn-text").textContent = label;
    $("generate-btn").classList.remove("stop-mode");
    $("header-stop-btn").style.display = "none";
  }
  // Run prepGather; on error/abort reset the UI and return null (caller bails).
  async function prepDocsOrBail(ids, resetLabel) {
    try { return await prepGather(ids, state.abortController.signal); }
    catch (e) {
      if (e.name === "AbortError") updateStatus("Stopped.", null, null);
      else { console.error("prep failed:", e); updateStatus("Pre-processing failed: " + e.message, null, null); }
      prepResetBtns(resetLabel);
      return null;
    }
  }

  async function startCleanrGeneration() {
    dismissExampleBanner();
    const pasted = $("cleanr-doc-input") ? $("cleanr-doc-input").value.trim() : "";
    const pdf = cleanrState.pdfFile;
    if (!pdf && !pasted) { alert("Attach a PDF or paste text to clean."); return; }
    if (!readyToAsk()) return;

    cleanrState.raw = pasted; cleanrState.doc = null; cleanrState.complete = false;
    if (!pdf) { try { localStorage.setItem("cleanr-last-doc", JSON.stringify({ doc: pasted })); } catch (e) { /* ignore */ } }

    state.generating = true; state.abortController = new AbortController();
    const sig = state.abortController.signal;
    $("generate-btn-text").textContent = "Stop"; $("generate-btn").classList.add("stop-mode");
    $("header-stop-btn").style.display = "inline-block"; $("generation-status").style.display = "block";
    $("progress-fill").style.width = "0%";

    try {
      let spine;
      if (pdf) { updateStatus(`Extracting ${pdf.name}…`, null, null); spine = await callSpineApi(pdf, sig); }
      else { spine = { text: pasted, tokens: [], layout: { nonlang: [], anchors: [], furniture: [] }, source: { kind: "text", engine: "paste" } }; }
      cleanrState.spine = spine;
      const layout = spine.layout || { nonlang: [], anchors: [], furniture: [] };
      const pages = spine.source && spine.source.pages;

      // v4: LINEARIZE pdf.txt -> pdf.md (splice each superscript's full reference
      // inline at its citation point; remove the reference-list blocks). Then tag
      // pdf.md + deterministically flag ibid/Id apparatus. coord maps md->txt.
      const lin = clnLin.linearize(spine.text, layout.anchors || [], { links: layout.links || [] });
      const mdText = lin.md;
      const mdSpine = { text: mdText, source: spine.source };
      const coord = { prov: lin.provenance, txtTokens: spine.tokens || [], txtText: spine.text };
      const apparatus = clnLin.findApparatusSpans(mdText).map((s) => ({ start: s.start, end: s.end, type: "idref", work: null, text: s.text }));
      // inlined references are KNOWN meta (they came from the reference list) — pre-flag
      // them so they can't slip into main; the tagger then enriches with work labels.
      const splices = lin.provenance.filter((p) => p.kind === "ref").map((p) => ({ start: p.mdStart, end: p.mdEnd, type: "biblio", work: null, text: mdText.slice(p.mdStart, p.mdEnd) }));
      const known = [...apparatus, ...splices];
      const mergeSpans = (spans) => {
        const s = spans.slice().sort((a, b) => a.start - b.start || b.end - a.end); const out = [];
        for (const x of s) { const last = out[out.length - 1]; if (last && x.start < last.end) { last.end = Math.max(last.end, x.end); if (!last.work && x.work) last.work = x.work; } else out.push({ ...x }); } return out;
      };

      const chunks = clnV3.chunkText(mdText, 7000);
      const N = chunks.length;
      const perChunk = new Array(N);
      let done = 0;
      const mkMeta = (extra) => Object.assign({ model: modelName(), chunks: N, nonlang: (layout.nonlang || []).length, splices: lin.provenance.filter((p) => p.kind === "ref").length, apparatus: apparatus.length }, extra || {});
      const collect = () => mergeSpans([...clnV3.locateSpans(mdText, perChunk.filter(Boolean)).spans, ...known]);

      // nonlang regions (tables/figures) -> token-run spans, lifted out of main
      // with reading-order markers (stage-2 language/non-language separation).
      const nlSpans = clnV3.nonlangSpans(spine.tokens || [], layout.nonlang || []);
      // front-matter (banner + author/affiliation/email/URL) lifted from main like
      // a nonlang region: removed from main (no marker), never a meta entry. Only
      // the tagger path consumes this; reconciled docs overwrite main downstream.
      const frontMd = cleanrFrontMatterMd(spine.text, lin.provenance);
      const nlMd = [...cleanrNlToMd(nlSpans, lin.provenance), ...frontMd];

      const rec = await cleanrProbe(spine.text, nlSpans, sig);

      let spans;
      if (rec) {
        spans = mergeSpans(known);
        updateStatus(`Author–year bibliography (${rec.references.length} refs${rec.readerUsed ? ", reader-reconciled" : ""}) — skipping LLM tagging…`, null, null);
      } else {
        cleanrState.doc = clnV3ToDoc(mdSpine, layout, known, { metadata: mkMeta() }, coord, nlMd);
        cleanrState._progress = { done: 0, total: N };
        updateStatus(`Linearized → ${N} chunk${N !== 1 ? "s" : ""}${pages ? ` from ${pages} pages` : ""}; tagging…`, null, null);
        renderCleanrResults();

        await clnPool(chunks, 6, async (ch, idx) => {
          let items = [];
          try { items = await callTagApi(ch.text, sig); }
          catch (e) { if (e.name === "AbortError") throw e; console.warn("tag chunk failed:", e.message); }
          perChunk[idx] = { start: ch.start, text: ch.text, items };
          done++;
          const spansSoFar = collect();
          cleanrState.doc = clnV3ToDoc(mdSpine, layout, spansSoFar, { metadata: mkMeta() }, coord, nlMd);
          cleanrState._progress = { done, total: N };
          updateStatus(`Tagged ${done}/${N} chunks · ${spansSoFar.length} meta spans…`, null, null);
          $("progress-fill").style.width = `${Math.round((done / N) * 94)}%`;
          renderCleanrResults();
        }, sig);

        spans = collect();
      }
      cleanrState._progress = null;
      cleanrState.doc = clnV3ToDoc(mdSpine, layout, spans, {
        metadata: mkMeta({ generatedAt: new Date().toISOString(), metaSpans: spans.length, nonlangStripped: nlSpans.length, tagging: rec ? "skipped (author–year reconciled)" : "llm" }),
      }, coord, nlMd);

      const overrideStatus = cleanrApplyOverrides(cleanrState.doc, { rec, lin, mdText, spans });
      cleanrCleanLinkMeta(cleanrState.doc, layout, spine.text);
      cleanrAddFrontMatterLocators(cleanrState.doc, spine.text);
      cleanrAppendFootnotes(cleanrState.doc, layout, spine.text);
      if (overrideStatus) updateStatus(overrideStatus, null, null);

      cleanrState.complete = true;
      renderCleanrResults();
      const d = cleanrState.doc;
      updateStatus(`${d.main.length} main runs · ${d.meta.length} references · ${(layout.nonlang || []).length} figures · ${spans.length} meta spans (${mkMeta().splices} inlined, ${apparatus.length} ibid).`, null, null);
    } catch (e) {
      if (e.name === "AbortError") updateStatus("Stopped.", null, null);
      else { console.error("Cleanr v3 error:", e); updateStatus("Error: " + e.message, null, null); }
    }

    state.generating = false; state.abortController = null;
    $("header-stop-btn").style.display = "none"; $("generation-status").style.display = "";
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.remove("stop-mode"); $("generate-btn").classList.add("reset-mode");
    $("cleanr-save-btn").style.display = cleanrState.doc ? "inline-block" : "none";
    $("cleanr-load-btn").style.display = "inline-block";
  }

  // ── derived views/exports from the .cleanr JSON ──
  // ── readable reflow of the verbatim main runs (display + export + handoff) ──
  // Content stays word-for-word identical; only whitespace is normalized:
  // line-break hyphenation rejoined, intra-paragraph line-wraps → spaces, blank
  // lines kept as paragraph breaks. Coordinates (spineRange) are untouched.
  function cleanrNormRun(text) {
    return (text || "")
      .replace(/([A-Za-z])-\n[ \t]*([a-z])/g, "$1$2")
      .replace(/([A-Za-z][–—])\n[ \t]*([a-z])/g, "$1$2")
      .replace(/([^.!?:;"'”’)\]\s])[ \t]*\n[ \t\f]*\n+[ \t]*([a-z])/g, "$1 $2") // mid-sentence page/column break -> space
      .split(/\n[ \t\f]*\n+/)
      .map(function (p) { return p.replace(/[ \t]*\n[ \t]*/g, " ").replace(/[ \t]*[—–]{3,}[ \t]*/g, " ").replace(/_{4,}/g, "").replace(/[ \t]{2,}/g, " ").trim(); })
      .filter(function (p) { return p && !/^[\s_–—-]{4,}$/.test(p); }) // drop decorative rule lines
      .join("\n\n")
      .trim();
  }
  // Separator between two adjacent runs: a single space when only an inline gap
  // (a removed marker) sits between them; a paragraph break at a real block break.
  function cleanrRunSep(prev, cur, raw) {
    if (!prev.spineRange || !cur.spineRange || cur.spineRange[0] < prev.spineRange[1]) return "\n\n";
    const gap = raw.slice(prev.spineRange[1], cur.spineRange[0]);
    return /\n[ \t\f]*\n/.test(gap) ? "\n\n" : " ";
  }
  function cleanrReadable(runs, raw) {
    let out = "";
    runs.forEach((r, i) => { if (i) out += cleanrRunSep(runs[i - 1], r, raw); out += cleanrNormRun(r.text); });
    return out.replace(/\n{3,}/g, "\n\n").replace(/[ \t]+\n/g, "\n").trim();
  }
  function cleanrMainText(doc) {
    const d = doc || cleanrState.doc;
    const t = (d && typeof d._mainText === "string") ? d._mainText : cleanrReadable(d?.main || [], d?.rawText || "");
    return t
      .replace(/([^.!?:;"'”’)\]\s])[ \t]*\n[ \t\f]*\n+[ \t]*([a-z])/g, "$1 $2") // mid-sentence page/column break -> space
      .replace(/^[\s_–—-]{4,}$/gm, "")          // decorative rule lines (caption underscores)
      .replace(/_{4,}/g, "")                     // inline underscore runs
      .replace(/[ \t]*[—–]{3,}[ \t]*/g, " ")    // inline em/en-dash rules (footnote separators)
      .replace(/([^\s.])\.{2}(?=\s|$)/g, "$1.") // orphan trailing ".." (lifted citation) -> "." (ellipsis ". . ." spared)
      .replace(/\s+([,;:)])/g, "$1")             // space before , ; : )  (period excluded to spare ellipsis)
      .replace(/\(\s*\)/g, "").replace(/,\s*\)/g, ")").replace(/,(\s*,)+/g, ",") // empty parens, ", )", dup commas
      .replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").replace(/[ \t]+\n/g, "\n")
      .trim();
  }
  function cleanrMetaText(doc) {
    const d = doc || cleanrState.doc;
    const meta = (d && d.meta) || [];
    // Unified format (author–year AND numbered/tagger docs): one <reference>
    // block per external work + its citing sentences (meta spans stripped),
    // alphabetized by index label. Reconciled docs carry index/citingSentences
    // upstream; tagger docs derive them from work labels + excised sentences.
    const rows = meta.map((r) => {
      const label = r.index || r.work || r.marker ||
        (r.reference || "").replace(/\s+/g, " ").trim().split(" ").slice(0, 4).join(" ");
      const sents = (r.citingSentences && r.citingSentences.length)
        ? r.citingSentences
        : [...new Set((r.citedBy || []).map((c) => (c.sentence != null ? c.sentence : c.quote) || "").map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean))];
      return { label, reference: (r.reference || "").replace(/\s+/g, " ").trim(), sents };
    });
    rows.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
    return rows.map((r) => `<reference index="${r.label}">\n${r.reference}\n</reference>\n` + r.sents.join("\n")).join("\n\n");
  }
  function cleanrMapJson() {
    const d = cleanrState.doc || {};
    return JSON.stringify({
      source: d.source,
      main: (d.main || []).map((m) => ({ id: m.id, page: m.page, bbox: m.bbox, regions: m.regions })),
      meta: (d.meta || []).map((r) => ({ reference: r.reference, marker: r.marker, citedBy: (r.citedBy || []).map((c) => ({ page: c.page, bbox: c.bbox, posInQuote: c.posInQuote })) })),
    }, null, 2);
  }
  function downloadText(name, text, mime) {
    const blob = new Blob([text], { type: mime || "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = name; a.click();
    URL.revokeObjectURL(url);
  }
  // Stage 4 (optional, user-gated): describe each figure/table for a reader
  // who cannot see it. Per logical figure (regions grouped by label so
  // multi-panel figures get ONE description), the multimodal model receives
  // the raw region render(s), the label, the legend, the referencing
  // sentences, and — for tables — the machine-extracted cell text so exact
  // values come from text rather than pixel transcription. The description is
  // substituted at the region's ⟦nl…⟧ marker in main and kept on
  // doc.nonlang[].description (and so in the saved .cleanr).
  async function cleanrDescribeFigures(btn) {
    const d = cleanrState.doc;
    if (!d || !(d.nonlang || []).length) return;
    if (!cleanrState.pdfFile) { alert("Descriptions need the original PDF attached."); return; }
    if (!readyToAsk({ own: "Describing figures takes a model that sees pictures, so it needs an OpenRouter account of yours.", then: false })) return;
    const orig = btn.textContent; btn.disabled = true;
    try {
      btn.textContent = "rendering…";
      const form = new FormData(); form.append("file", cleanrState.pdfFile);
      const r = await fetch(`${CLEANR_EXTRACT_URL}/nonlang?format=images`, { method: "POST", body: form });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || data.error) throw new Error(data.detail || data.error || `HTTP ${r.status}`);
      const spine = cleanrState.spine || { text: "", tokens: [] };
      const nlSpans = clnV3.nonlangSpans(spine.tokens || [], d.nonlang || []);
      const textOf = (id) => nlSpans.filter((s) => s.regionId === id && s.end > s.start)
        .map((s) => spine.text.slice(s.start, s.end)).join(" ").replace(/\s+/g, " ").slice(0, 5000);
      const groups = new Map();
      for (const reg of (data.regions || [])) { const k = reg.label || reg.id; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(reg); }
      const items = [...groups.values()];
      // Index regions by source page so an unlabeled region (which the extractor
      // gives no caption/citedBy) can borrow orientation from labeled siblings
      // on its page — typically the parent figure of an anonymous sub-panel.
      const byPage = new Map();
      for (const reg of (data.regions || [])) { if (!byPage.has(reg.srcPage)) byPage.set(reg.srcPage, []); byPage.get(reg.srcPage).push(reg); }
      let done = 0, failed = 0;
      btn.textContent = `describing 0/${items.length}…`;
      await clnPool(items, 4, async (regs) => {
        const r0 = regs[0];
        // Caption-less regions are the weak case: enrich with the page's other
        // prose (widened anchor window) + the captions/labels of any labeled
        // siblings on the same page, so the model can orient an unlabeled panel.
        let anchorContext = null, nearby = null;
        if (!r0.caption) {
          const nl = (d.nonlang || []).find((x) => x.id === r0.id);
          if (nl && nl.anchorPos != null) anchorContext = spine.text.slice(Math.max(0, nl.anchorPos - 700), nl.anchorPos + 700).replace(/\s+/g, " ").trim();
          const groupIds = new Set(regs.map((x) => x.id));
          const sibs = (byPage.get(r0.srcPage) || []).filter((x) => !groupIds.has(x.id) && (x.label || x.caption));
          const seen = new Set();
          nearby = sibs.map((x) => {
            const cap = (x.caption || "").replace(/\s+/g, " ").trim();
            const lab = (x.label || "").trim();
            // caption usually already begins with the label ("Figure 4: …") — don't double it
            return (!lab || (cap && cap.toLowerCase().startsWith(lab.toLowerCase())) ? cap : (cap ? lab + ": " + cap : lab)).slice(0, 300);
          }).filter((s) => s && !seen.has(s) && seen.add(s)).slice(0, 4);
          if (!nearby.length) nearby = null;
        }
        const res = await fetch("/api/cleanr/describe", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            images: regs.map((x) => x.jpegBase64).slice(0, 4),
            kind: r0.kind, label: r0.label, caption: r0.caption, citedBy: r0.citedBy || [],
            regionText: r0.kind === "table" ? regs.map((x) => textOf(x.id)).join(" ") : null,
            anchorContext, nearby, model: state.selectedModel, apiKey: state.apiKey, options: {},
          }),
        });
        const out = await res.json().catch(() => ({}));
        if (!res.ok || out.error || !out.description) { failed++; console.warn("describe failed:", r0.id, out.detail || out.error); return; }
        for (const reg of regs) { const nl = (d.nonlang || []).find((x) => x.id === reg.id); if (nl) nl.description = out.description; }
        regs.forEach((reg, i) => {
          const re = new RegExp("⟦" + reg.id + " · [^⟧]+⟧");
          if (typeof d._mainText === "string") d._mainText = d._mainText.replace(re, i === 0 ? "\n" + out.description + "\n" : "");
        });
        done++;
        btn.textContent = `describing ${done}/${items.length}…`;
      }, null);
      if (d._reconciled && d.main && d.main[0]) d.main[0].text = d._mainText;
      d._described = true;
      renderCleanrResults();
      updateStatus(`Described ${done}/${items.length} figure${items.length !== 1 ? "s" : ""}${failed ? ` · ${failed} failed` : ""} · descriptions substituted in main.`, null, null);
    } catch (e) {
      alert("Describe failed: " + e.message);
      btn.disabled = false; btn.textContent = orig;
    }
  }

  // Render nonlang.pdf (one figure/table/image per page) server-side and download.
  async function cleanrExportNonlang(btn) {
    const pdf = cleanrState.pdfFile;
    if (!pdf) return;
    const orig = btn.textContent; btn.disabled = true; btn.textContent = "rendering…";
    try {
      const form = new FormData(); form.append("file", pdf);
      const res = await fetch(`${CLEANR_EXTRACT_URL}/nonlang?format=pdf`, { method: "POST", body: form });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = url; a.download = "nonlang.pdf"; a.click();
      URL.revokeObjectURL(url);
    } catch (e) { alert("nonlang.pdf render failed: " + e.message); }
    finally { btn.disabled = false; btn.textContent = orig; }
  }

  // ── minimal store-only ZIP writer (no deps) ──
  function clnCrc32(u8) { let c = ~0; for (let i = 0; i < u8.length; i++) { c ^= u8[i]; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); } return (~c) >>> 0; }
  function clnZip(files) { // files: [{name, bytes:Uint8Array}]
    const enc = new TextEncoder(); const parts = []; const central = []; let offset = 0;
    const push = (arr) => { const u = arr instanceof Uint8Array ? arr : new Uint8Array(arr); parts.push(u); return u.length; };
    const u16 = (v) => [v & 255, (v >> 8) & 255];
    const u32 = (v) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
    for (const f of files) {
      const name = enc.encode(f.name), data = f.bytes, crc = clnCrc32(data);
      const lfh = new Uint8Array([...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0), ...name]);
      const n1 = push(lfh); const n2 = push(data);
      central.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset), ...name]));
      offset += n1 + n2;
    }
    const cdStart = offset; let cdLen = 0; for (const c of central) cdLen += c.length;
    const eocd = new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(cdLen), ...u32(cdStart), ...u16(0)]);
    return new Blob([...parts, ...central, eocd], { type: "application/zip" });
  }

  // Bundle every cleanr artifact into one cleanr.zip.
  async function cleanrDownloadZip(btn) {
    const d = cleanrState.doc; if (!d) return;
    const orig = btn.textContent; btn.disabled = true; btn.textContent = "zipping…";
    try {
      const enc = new TextEncoder(); const files = [];
      if (cleanrState.pdfFile) files.push({ name: "input.pdf", bytes: new Uint8Array(await cleanrState.pdfFile.arrayBuffer()) });
      files.push({ name: "pdf.txt", bytes: enc.encode(d.txtText || "") });
      files.push({ name: "pdf.md", bytes: enc.encode(d.rawText || "") });
      files.push({ name: "main.txt", bytes: enc.encode(cleanrMainText()) });
      files.push({ name: "meta.txt", bytes: enc.encode(cleanrMetaText()) });
      files.push({ name: "cleanr.map", bytes: enc.encode(cleanrMapJson()) });
      if ((d.nonlang || []).length && cleanrState.pdfFile) {
        try { const form = new FormData(); form.append("file", cleanrState.pdfFile); const r = await fetch(`${CLEANR_EXTRACT_URL}/nonlang?format=pdf`, { method: "POST", body: form }); if (r.ok) files.push({ name: "nonlang.pdf", bytes: new Uint8Array(await r.arrayBuffer()) }); } catch (e) { /* skip */ }
      }
      const url = URL.createObjectURL(clnZip(files));
      const a = document.createElement("a"); a.href = url; a.download = "cleanr.zip"; a.click(); URL.revokeObjectURL(url);
    } catch (e) { alert("zip failed: " + e.message); }
    finally { btn.disabled = false; btn.textContent = orig; }
  }

  // Render v2 results: main body, references-with-context, fidelity/coords,
  // export buttons (main.txt / meta.txt / cleanr.map / .cleanr), and handoff.
  const CLEANR_REF_HUES = [18, 200, 280, 110, 330, 45, 160, 250, 0, 90];
  const refHue = (ref, ri) => (ref && ref.hue != null) ? ref.hue : Math.round((ri * 137.508) % 360);

  // Tag each main run with the references whose citing SENTENCE (ctxRange)
  // overlaps it — so selecting a reference lights its citing sentence in main
  // (the locator itself was lifted out of main).
  function cleanrTagRefs(runs, meta) {
    runs.forEach((r) => { r._refs = []; });
    (meta || []).forEach((ref, ri) => {
      (ref.citedBy || []).forEach((c) => {
        const cr = c.ctxRange; if (!cr) return;
        runs.forEach((r) => {
          if (r.spineRange && r.spineRange[0] < cr[1] && r.spineRange[1] > cr[0] && !r._refs.includes(ri)) r._refs.push(ri);
        });
      });
    });
  }

  // BOX 1 (pdf.txt — raw spine): kept (main) runs mapped back to pdf.txt coords
  // as marks (shared data-runid), superscript anchors shown (data-refs -> their
  // meta entries via the linearizer), the rest muted. The "before" of pdf.md.
  function cleanrTxtHTML(txtText, txtRuns, txtAnchors) {
    const ivs = (txtRuns || []).filter((r) => r.txtRange && r.txtRange[1] > r.txtRange[0]).map((r) => [r.txtRange[0], r.txtRange[1], r.id]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const pts = (txtAnchors || []).slice().sort((a, b) => a.pos - b.pos);
    let html = "", cursor = 0, ai = 0;
    const anchorMark = (a) => `<sup class="cln-h cln-anchor" data-refs="${(a.refs || []).join(" ")}" title="cites ${escHtml(a.text)}">${escHtml(a.text)}</sup>`;
    function emit(from, to, render) {
      let c = from;
      while (ai < pts.length && pts[ai].pos <= to) { const ap = pts[ai]; if (ap.pos < from) { ai++; continue; } if (ap.pos > c) render(c, ap.pos); html += anchorMark(ap); c = ap.pos; ai++; }
      if (to > c) render(c, to);
    }
    const del = (a, b) => { if (b > a) html += `<span class="cln-del">${escHtml(txtText.slice(a, b))}</span>`; };
    for (const [s, e, id] of ivs) { if (s < cursor) continue; if (s > cursor) emit(cursor, s, del); emit(s, e, (a, b) => { html += `<mark class="cln-h cln-main lit" data-runid="${id}">${escHtml(txtText.slice(a, b))}</mark>`; }); cursor = e; }
    emit(cursor, txtText.length, del);
    return html;
  }

  // BOX 2 (pdf.md — linearized): main runs as kept marks; inline meta locators as
  // colored marks (muted until lit); everything else muted as deleted.
  function cleanrRawHTML(rawText, runs, meta, anchors) {
    // Reconciled (author–year) docs: pdf.md already has full refs spliced inline
    // and the bibliography removed — render plain (no anchor/locator overlay).
    if (cleanrState.doc && cleanrState.doc._reconciled) return escHtml(rawText);
    const ivs = [];
    runs.forEach((r) => { if (r.spineRange) ivs.push([r.spineRange[0], r.spineRange[1], "main", r]); });
    (meta || []).forEach((ref, ri) => (ref.citedBy || []).forEach((c) => { if (c.spineRange && !c.isAnchor) ivs.push([c.spineRange[0], c.spineRange[1], "meta", { ref: ri, hue: refHue(ref, ri) }]); }));
    ivs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const pts = (anchors || []).filter((a) => a.pos != null).slice().sort((a, b) => a.pos - b.pos);
    let html = "", cursor = 0, ai = 0;
    const anchorMark = (a) => `<sup class="cln-h cln-anchor" data-refs="${(a._refs || []).join(" ")}" title="cites ${escHtml(a.text)}">${escHtml(a.text)}</sup>`;
    // emit rawText[from,to) via `render`, inserting any anchors whose pos lands inside
    function emit(from, to, render) {
      let c = from;
      while (ai < pts.length && pts[ai].pos <= to) {
        const ap = pts[ai];
        if (ap.pos < from) { ai++; continue; }
        if (ap.pos > c) render(c, ap.pos);
        html += anchorMark(ap); c = ap.pos; ai++;
      }
      if (to > c) render(c, to);
    }
    const del = (a, b) => { if (b > a) html += `<span class="cln-del">${escHtml(rawText.slice(a, b))}</span>`; };
    for (const [s, e, kind, info] of ivs) {
      if (s < cursor) continue;
      if (s > cursor) emit(cursor, s, del);
      if (kind === "main") emit(s, e, (a, b) => { html += `<mark class="cln-h cln-main lit" data-runid="${info.id}" data-refs="${(info._refs || []).join(" ")}">${escHtml(rawText.slice(a, b))}</mark>`; });
      else emit(s, e, (a, b) => { html += `<mark class="cln-h cln-meta" data-ref="${info.ref}" style="--cln-ref-hue:${info.hue}">${escHtml(rawText.slice(a, b))}</mark>`; });
      cursor = e;
    }
    emit(cursor, rawText.length, del);
    return html;
  }

  // MIDDLE (main) box: runs in reading order, each a highlight mark; data-refs
  // carries the references whose citing sentence this run belongs to.
  function cleanrMainHTML(runs) {
    const raw = cleanrState.doc?.rawText || "";
    let html = "";
    runs.forEach((r, i) => {
      if (i) html += cleanrRunSep(runs[i - 1], r, raw);
      html += `<span class="cln-h cln-main lit cln-mainrun" data-runid="${r.id}" data-refs="${(r._refs || []).join(" ")}" title="${r.page != null ? "source p" + (r.page + 1) : "no coords"}">${escHtml(cleanrNormRun(r.text))}</span>`;
    });
    return html;
  }

  // RIGHT (meta) box: one entry per reference (citation + citing contexts),
  // colored by the reference's hue; lights when its child is toggled.
  function cleanrMetaHTML(meta) {
    if (!meta || !meta.length) return '<span class="cleanr-ref-empty">No references yet…</span>';
    return meta.map((ref, ri) => {
      const hue = refHue(ref, ri);
      const ctx = (ref.citedBy || []).map((c) => `<div class="cln-meta-ctx">${escHtml(c.quote || "")}</div>`).join("");
      return `<div class="cln-meta-entry" data-ref="${ri}" style="--cln-ref-hue:${hue}"><div class="cln-meta-cite"><span class="cln-sw" style="background:hsl(${hue} 70% 52%)"></span>${ref.index ? `<b class="cln-meta-ix">${escHtml(ref.index)}</b> ` : ""}${escHtml(ref.reference || "")}${ref.count > 1 ? ` <span class="cln-meta-n">×${ref.count}</span>` : ""}</div>${ctx}</div>`;
    }).join("");
  }

  // Tri-pane linked view: sidebar (main · meta→references) + raw · main · meta
  // boxes. Selecting a reference lights its locator (raw), citing sentence
  // (main), and entry (meta) in one shared color.
  function renderCleanrResults() {
    const container = $("doc-panels");
    container.style.display = ""; container.style.gridTemplateColumns = "1fr";
    const doc = cleanrState.doc || { main: [], meta: [], metadata: {}, source: {} };
    const raw = doc.rawText || (cleanrState.spine && cleanrState.spine.text) || "";
    const runs = doc.main || []; const meta = doc.meta || []; const nl = doc.nonlang || [];
    const m = doc.metadata || {};
    const src = doc.source || {};
    const prog = cleanrState._progress;
    cleanrTagRefs(runs, meta);

    const srcline = prog
      ? `Tagging ${prog.done}/${prog.total} chunks · ${meta.length} references · ${nl.length} figures · main filling in…`
      : `${src.pages ? src.pages + " pages · " : ""}${runs.length} main runs · ${meta.length} references · ${nl.length} figures${m.unlocatable ? ` · ⚠ ${m.unlocatable} unlocatable` : ""}`;
    const nlItems = nl.map((r) =>
      `<div class="cln-sb-item cln-sb-fig" data-fig="${escHtml(r.id || "")}" title="page ${(r.page != null ? r.page + 1 : "?")}"><span class="cln-sw" style="background:hsl(${r.kind === "table" ? 160 : r.kind === "image" ? 200 : 280} 60% 55%)"></span><span class="cln-sb-txt">${escHtml(r.id || "")} · ${escHtml(r.kind || "")} · p${r.page != null ? r.page + 1 : "?"}</span></div>`).join("");
    const refItems = meta.map((r, ri) =>
      `<label class="cln-sb-item cln-sb-ref"><input type="checkbox" data-ref="${ri}" data-hue="${refHue(r, ri)}"><span class="cln-sw" style="background:hsl(${refHue(r, ri)} 75% 55%)"></span><span class="cln-sb-txt" title="${escHtml(r.reference)}">${escHtml(r.index ? (r.index.length <= 4 ? r.index + " · " + (r.reference || "").slice(0, 46) : r.index) : (r.reference || "").slice(0, 52))}</span></label>`).join("");

    container.innerHTML = `
      <div class="cleanr-srcline">${srcline}</div>
      <div class="cleanr-linked">
        <div class="cleanr-sidebar">
          <div class="cleanr-sb-head">tracks</div>
          <label class="cln-sb-item cln-sb-root"><input type="checkbox" data-track="main" checked><span class="cln-sw cln-sw-main"></span><span class="cln-sb-txt">main (${runs.length})</span></label>
          <label class="cln-sb-item cln-sb-root"><input type="checkbox" data-track="meta"><span class="cln-sw cln-sw-meta"></span><span class="cln-sb-txt">meta (${meta.length})</span></label>
          <div class="cleanr-sb-refs">${refItems || '<div class="cln-sb-empty">—</div>'}</div>
          ${nl.length ? `<div class="cleanr-sb-sub">figures (${nl.length})</div><div class="cleanr-sb-figs">${nlItems}</div>` : ""}
        </div>
        <div class="cleanr-boxes" style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px">
          <div class="doc-panel cln-box-panel">
            <div class="panel-header"><span class="panel-label">pdf.txt — raw</span><button type="button" class="panel-copy-btn" data-copy="txt">Copy</button></div>
            <div class="doc-rendered cln-txtbox" id="cln-txtbox">${cleanrTxtHTML(doc.txtText || "", doc.txtRuns || [], doc.txtAnchors || [])}</div>
          </div>
          <div class="doc-panel cln-box-panel">
            <div class="panel-header"><span class="panel-label">pdf.md — linearized</span><button type="button" class="panel-copy-btn" data-copy="raw">Copy</button></div>
            <div class="doc-rendered cln-rawbox" id="cln-rawbox">${cleanrRawHTML(raw, runs, meta, doc.anchors || [])}</div>
          </div>
          <div class="doc-panel cln-box-panel">
            <div class="panel-header"><span class="panel-label">main.txt</span><button type="button" class="panel-copy-btn" data-copy="main">Copy</button></div>
            <div class="doc-rendered cln-mainbox" id="cln-mainbox">${cleanrMainHTML(runs) || '<span class="cleanr-ref-empty">Waiting for the first chunk…</span>'}</div>
          </div>
          <div class="doc-panel cln-box-panel">
            <div class="panel-header"><span class="panel-label">meta.txt</span><button type="button" class="panel-copy-btn" data-copy="meta">Copy</button></div>
            <div class="doc-rendered cln-metabox" id="cln-metabox">${cleanrMetaHTML(meta)}</div>
          </div>
        </div>
      </div>
      <div class="cleanr-handoff">
        <span class="cleanr-handoff-label">Export:</span>
        <button type="button" class="secondary-btn" data-export="zip">⬇ cleanr.zip</button>
        ${nl.length && cleanrState.pdfFile ? `<button type="button" class="secondary-btn" data-describe="1" title="Stage 4: describe each figure/table for a reader who cannot see it (multimodal model) and substitute the description into main">${doc._described ? "re-describe figures" : "describe figures"}</button>` : ""}
        <span class="cleanr-handoff-label" style="margin-left:12px">Send main to:</span>
        <button type="button" class="secondary-btn" data-handoff="atomizr">atomizr →</button>
        <button type="button" class="secondary-btn" data-handoff="vennr">vennr →</button>
        <button type="button" class="secondary-btn" data-handoff="contrastr">contrastr →</button>
      </div>`;

    wireCleanrLinked(container);
  }

  // Light/clear one reference across all three boxes (raw locator · main citing
  // sentence · meta entry), in its hue.
  function cleanrSetRef(container, ri, on, hue) {
    container.querySelectorAll(`[data-ref="${ri}"]`).forEach((el) => el.classList.toggle("reflit", on)); // inline locators + meta entry (hue baked inline)
    container.querySelectorAll(`[data-refs~="${ri}"]`).forEach((el) => { if (on) { el.style.setProperty("--cln-ref-hue", hue); el.classList.add("reflit"); } else { el.classList.remove("reflit"); } }); // main runs (raw+main) + anchors
  }

  // Toggles, hover-linking, and click-to-align for the tri-pane view.
  function wireCleanrLinked(container) {
    const allMarks = (sel) => [...container.querySelectorAll(sel)];

    const mainCb = container.querySelector('[data-track="main"]');
    if (mainCb) mainCb.addEventListener("change", () => {
      allMarks(".cln-main").forEach((el) => el.classList.toggle("lit", mainCb.checked)); // raw + main kept-tint
    });
    // meta master toggle: turn every reference child on/off at once
    const metaCb = container.querySelector('[data-track="meta"]');
    if (metaCb) metaCb.addEventListener("change", () => {
      container.querySelectorAll("input[data-ref]").forEach((cb) => {
        cb.checked = metaCb.checked;
        cleanrSetRef(container, cb.dataset.ref, metaCb.checked, cb.dataset.hue);
      });
    });
    // reference children: light locator (raw) + citing sentence (main) + entry (meta)
    container.querySelectorAll("input[data-ref]").forEach((cb) => {
      cb.addEventListener("change", () => {
        cleanrSetRef(container, cb.dataset.ref, cb.checked, cb.dataset.hue);
        if (cb.checked) cleanrAlignRef(container, cb.dataset.ref);
      });
    });
    // hover a run → emphasize its twin in the other box (raw↔main by runid)
    // click a main run to scroll-align the boxes (hover flashing was removed as
    // distracting).
    container.querySelectorAll(".cln-h").forEach((el) => {
      if (!el.dataset.runid) return;
      el.addEventListener("click", () => cleanrAlign(el.dataset.runid));
    });

    container.querySelectorAll(".panel-copy-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const k = btn.dataset.copy;
        const d = cleanrState.doc || {};
        const txt = k === "txt" ? (d.txtText || "") : k === "raw" ? (d.rawText || "") : k === "meta" ? cleanrMetaText() : cleanrMainText();
        copyTextToClipboard(txt, btn);
      });
    });
    container.querySelectorAll("[data-export]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const k = btn.dataset.export;
        if (k === "zip") cleanrDownloadZip(btn);
        else if (k === "main") downloadText("main.txt", cleanrMainText());
        else if (k === "meta") downloadText("meta.txt", cleanrMetaText());
        else if (k === "map") downloadText("cleanr.map", cleanrMapJson(), "application/json");
        else if (k === "nonlang") cleanrExportNonlang(btn);
      });
    });
    container.querySelectorAll("[data-handoff]").forEach((btn) => {
      btn.addEventListener("click", () => cleanrHandoff(btn.dataset.handoff));
    });
    container.querySelectorAll("[data-describe]").forEach((btn) => {
      btn.addEventListener("click", () => cleanrDescribeFigures(btn));
    });
  }

  // Scroll raw + main boxes so the run with `runid` is centered.
  function cleanrAlign(runid) {
    ["cln-txtbox", "cln-rawbox", "cln-mainbox"].forEach((id) => {
      const box = $(id); if (!box) return;
      const mk = box.querySelector(`[data-runid="${runid}"]`);
      if (mk) box.scrollTo({ top: mk.offsetTop - box.clientHeight / 2 + mk.clientHeight / 2, behavior: "smooth" });
    });
  }
  // Scroll all three boxes to the first element belonging to reference `ri`.
  function cleanrAlignRef(container, ri) {
    [["cln-txtbox", `[data-refs~="${ri}"]`], ["cln-rawbox", `[data-ref="${ri}"], [data-refs~="${ri}"]`], ["cln-mainbox", `.cln-mainrun[data-refs~="${ri}"]`], ["cln-metabox", `[data-ref="${ri}"]`]].forEach(([id, sel]) => {
      const box = $(id); if (!box) return;
      const mk = box.querySelector(sel);
      if (mk) box.scrollTo({ top: mk.offsetTop - box.clientHeight / 2 + mk.clientHeight / 2, behavior: "smooth" });
    });
  }

  // Hand the main reading flow to another mode's input and switch to it.
  function cleanrHandoff(target) {
    const body = cleanrMainText();
    if (target === "atomizr") { openForInput("atomizr"); const el = $("atomizr-doc-input"); if (el) el.value = body; }
    else if (target === "vennr") { openForInput("vennr"); const el = $("vennr-input-0"); if (el) el.value = body; }
    else if (target === "contrastr") { openForInput("contrastr"); const el = $("doc1-input"); if (el) el.value = body; }
  }

  function rebuildCleanrView() {
    $("doc-panels").style.display = "";
    renderCleanrResults();
    $("generation-status").style.display = "none";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.remove("stop-mode");
    $("generate-btn").classList.add("reset-mode");
    $("cleanr-save-btn").style.display = cleanrState.doc ? "inline-block" : "none";
    $("cleanr-load-btn").style.display = "inline-block";
  }

  function resetCleanrView() {
    cleanrState.pdfFile = null;
    cleanrState.raw = "";
    cleanrState.doc = null;
    cleanrState.complete = false;
    $("doc-panels").style.display = "";
    renderCleanrInput();
    $("generation-status").style.display = "none";
    $("load-last-btn").style.display = localStorage.getItem("cleanr-last-doc") ? "inline-block" : "none";
    $("cleanr-save-btn").style.display = "none";
    $("cleanr-load-btn").style.display = "inline-block";
    const btn = $("generate-btn");
    btn.classList.remove("reset-mode", "stop-mode");
    $("generate-btn-text").textContent = "Cleanr";
  }

  // ── .cleanr file save/load (canonical v2 JSON) ──
  function saveCleanrFile() {
    if (!cleanrState.doc) return;
    downloadText(`cleanr-${Date.now()}.cleanr`, JSON.stringify(cleanrState.doc, null, 2), "application/json");
  }

  function loadCleanrData(data, statusMsg) {
    cleanrState.doc = data;
    cleanrState.pdfFile = null;
    cleanrState.complete = true;
    switchMode("cleanr");
    rebuildCleanrView();
    if (statusMsg) updateStatus(statusMsg, null, null);
  }

  function loadCleanrFile(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      let data;
      try { data = JSON.parse(e.target.result); }
      catch (err) { alert("Invalid file: could not parse JSON."); return; }
      if (!Array.isArray(data.main)) { alert("Invalid .cleanr file: missing main[]."); return; }
      dismissExampleBanner();
      loadCleanrData(data, `Loaded .cleanr — ${data.main.length} main spans, ${(data.meta || []).length} references.`);
    };
    reader.readAsText(file);
  }

  // ═════════════════════════════════════════════════════════════════════
  // EVENT BINDING
  // ═════════════════════════════════════════════════════════════════════

  function resetToEditView() {
    state.hilinks = [];
    state.highlightsVisible = true;
    state.toggledOff.clear();
    dismissAllTooltips();
    switchToEditView();
    $("generation-status").style.display = "none";
    $("hilinks-section").style.display = "none";
    $("hilinks-tbody").innerHTML = "";
    $("hilinks-footer").textContent = "";
    $("clear-btn").style.display = "none";
    $("show-all-btn").style.display = "none";
    $("lucky-btn").style.display = "inline-block";
    const btn = $("generate-btn");
    $("generate-btn-text").textContent = "Generate Hilinks";
    btn.classList.remove("reset-mode", "stop-mode");
  }

  // Show finished hilinks: { documents: [shorter, longer], hilinks: [...] }.
  function loadHilinkData(data) {
    const [doc1, doc2] = data.documents.map((d) => d.text);
    $("doc1-input").value = doc1;
    $("doc2-input").value = doc2;
    $("label-1").textContent = "Document A (shorter)";
    $("label-2").textContent = "Document B (longer)";
    state.aIsFirst = true;
    state.hilinks = [];
    state.highlightsVisible = true;
    state.toggledOff.clear();
    switchToRenderedView(doc1, doc2);
    $("hilinks-section").style.display = "block";
    $("hilinks-tbody").innerHTML = "";
    $("lucky-btn").style.display = "none";
    data.hilinks.forEach((h, i) => {
      state.hilinks.push(h);
      addHilinkRow(h, false);
      highlightHilink(h, i, true);
    });
    $("hilinks-footer").textContent = `${data.hilinks.length} hilinks.`;
    finishGenerationUI();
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
      r.classList.add("row-off");
      r.style.borderLeftColor = "transparent";
    });
    $("clear-btn").classList.add("active-toggle");
    $("show-all-btn").classList.remove("active-toggle");
  }

  function showAllHighlights() {
    state.highlightsVisible = true;
    state.toggledOff.clear();
    state.hilinks.forEach((hilink, idx) => {
      const color = colorForHilink(idx);
      setHilinkMarkColor(hilink.id, color);
      const row = document.querySelector(`tr[data-hilink-id="${hilink.id}"]`);
      if (row) {
        row.classList.remove("row-off");
        row.style.borderLeftColor = color.replace("0.35)", "0.85)");
      }
    });
    document.querySelectorAll(".hilink-fulltext-indicator").forEach((el) => {
      const idx = parseInt(el.dataset.hilinkIdx, 10);
      const color = colorForHilink(idx);
      el.style.borderLeftColor = color.replace("0.35)", "0.7)");
    });
    $("show-all-btn").classList.add("active-toggle");
    $("clear-btn").classList.remove("active-toggle");
  }

  // ═════════════════════════════════════════════════════════════════════
  // TREEMAPPR MODE
  // ═════════════════════════════════════════════════════════════════════
  // Consumes a .vennr / .contrastr / .questionr (or cached .treemappr) file and
  // re-presents the highlighted material as treemap(s). Top level: one tile per
  // visible checkbox item, sized by the characters it highlights (of the whole
  // corpus, with an unhighlighted remainder tile). Within a tile: per-document
  // rectangles colored by document id, overlapping per a model-derived k-way
  // region decomposition (one model call per visible checkbox when docCount > 1).

  const SVGNS = "http://www.w3.org/2000/svg";
  const DOC_COLORS = [
    "#ffca28", "#ec407a", "#66bb6a", "#42a5f5", "#ffa726",
    "#ab47bc", "#26c6da", "#ef5350", "#9ccc65", "#7e57c2",
  ];
  function colorForDoc(i) {
    return DOC_COLORS[((i % DOC_COLORS.length) + DOC_COLORS.length) % DOC_COLORS.length];
  }
  // Average two #rrggbb colors → the blended color used for a shared (overlap)
  // region, so a partition's intersection reads as a genuine mix of both docs.
  function mixHex(h1, h2) {
    const p = (h) => {
      const m = /^#?([0-9a-f]{6})$/i.exec(String(h).trim());
      const n = m ? parseInt(m[1], 16) : 0;
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    };
    const a = p(h1), b = p(h2);
    const c = a.map((v, i) => Math.round((v + b[i]) / 2));
    return "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
  }
  function mixDocColors(docIdxs) {
    if (!docIdxs.length) return "#cccccc";
    return docIdxs.slice(1).reduce((acc, di) => mixHex(acc, colorForDoc(di)), colorForDoc(docIdxs[0]));
  }
  function tmSvg(tag, attrs) {
    const e = document.createElementNS(SVGNS, tag);
    if (attrs) for (const k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  }
  function tmTruncate(s, n) {
    s = String(s);
    return s.length > n ? s.slice(0, Math.max(0, n - 1)) + "\u2026" : s;
  }

  // ── Building items from a loaded source ───────────────────────────────

  function treemapprSegText(segs, ids) { return TreemapprSSI.segText(segs, ids); }

  function treemapprItemFromSelections(id, label, selections, documents) {
    return TreemapprSSI.itemFromSelections(id, label, selections, documents, treemapprState.docCount);
  }

  function treemapprQuestionrLevels(nodes, tierRoots) { return TreemapprSSI.questionrLevels(nodes, tierRoots); }

  function treemapprBuildItems(source) {
    const { items, levels } = TreemapprSSI.buildItemsAndLevels(source);
    treemapprState.items = items;
    treemapprState.levels = levels;
  }

  // ── Overlap matrix lookup + per-item geometry ─────────────────────────

  // The model's k-way region decomposition for an item (members are global
  // document indices), or null if the partition hasn't been treemapped yet.
  function treemapprRegionsFor(item) {
    const o = treemapprState.overlaps[item.id];
    if (!o || !Array.isArray(o.regions) || !o.regions.length) return null;
    return o.regions;
  }

  // Char-conserving mass of one region: each member document contributes the
  // fraction of its own material it devotes to this region. Summed over all
  // regions, this equals the partition's total characters.
  function treemapprRegionMass(item, region) { return TreemapprSSI.regionMass(item, region); }

  // ── Rendering ─────────────────────────────────────────────────────────

  function buildTreemapprLayout() {
    $("doc-panels").style.display = "none";
    const layout = $("vennr-layout");
    layout.style.display = "flex";
    layout.innerHTML = "";
    cleanupVennrSidebar();
    document.body.classList.add("vennr-active");

    const sidebar = document.createElement("div");
    sidebar.id = "vennr-sidebar";
    sidebar.className = "vennr-sidebar";
    const header = document.createElement("div");
    header.className = "vennr-sidebar-header";
    const title = document.createElement("span");
    title.className = "vennr-sidebar-title";
    title.textContent = "Partitions";
    const toggle = document.createElement("button");
    toggle.className = "vennr-sidebar-toggle";
    toggle.title = "Toggle sidebar";
    toggle.textContent = "\u25c0";
    toggle.addEventListener("click", () => {
      const collapsed = sidebar.classList.toggle("collapsed");
      toggle.textContent = collapsed ? "\u25b6" : "\u25c0";
      const w = collapsed ? 36 : 280;
      sidebar.style.width = w + "px";
      setSidebarMargin(w);
    });
    header.appendChild(title);
    header.appendChild(toggle);
    sidebar.appendChild(header);
    const content = document.createElement("div");
    content.className = "vennr-sidebar-content";
    content.id = "vennr-sidebar-content";
    sidebar.appendChild(content);
    document.body.appendChild(sidebar);
    setSidebarMargin(280);
    foldSidebarOnPhone();

    const panels = document.createElement("div");
    panels.id = "vennr-doc-panels";
    panels.className = "vennr-doc-panels treemappr-panels";

    const legend = document.createElement("div");
    legend.className = "treemappr-legend";
    for (let i = 0; i < treemapprState.docCount; i++) {
      const li = document.createElement("span");
      li.className = "treemappr-legend-item";
      li.innerHTML = `<span class="treemappr-legend-swatch" style="background:${colorForDoc(i)}"></span>Document ${DOC_LABELS[i]}`;
      legend.appendChild(li);
    }
    // Shared (multi-doc) cells are colored by SIGNED agreement valence.
    [["agree", 1], ["neutral", 0], ["oppose", -1]].forEach(([name, v]) => {
      const sh = document.createElement("span");
      sh.className = "treemappr-legend-item";
      sh.title = "Shared (multi-document) cells are colored by signed agreement: +1 agree, 0 neutral/orthogonal, -1 oppose.";
      sh.innerHTML = `<span class="treemappr-legend-swatch" style="background:${treemapprValenceColor(v)}"></span>${name}`;
      legend.appendChild(sh);
    });
    const rem = document.createElement("span");
    rem.className = "treemappr-legend-item";
    rem.innerHTML = `<span class="treemappr-legend-swatch treemappr-legend-remainder"></span>unhighlighted`;
    legend.appendChild(rem);
    panels.appendChild(legend);

    const maps = document.createElement("div");
    maps.id = "treemappr-maps";
    maps.className = "treemappr-maps";
    panels.appendChild(maps);
    layout.appendChild(panels);

    treemapprEnsureActiveLevel();
    renderTreemapprSidebar();
    renderTreemapprMaps();
  }

  function renderTreemapprSidebar() {
    const root = $("vennr-sidebar-content");
    if (!root) return;
    root.innerHTML = "";
    treemapprState.levels.forEach((level, li) => {
      const ids = level.ids.filter((id) => treemapprState.items[id] && treemapprState.items[id].totalChars > 0);
      // Only the currently displayed treemap level is selectable; the others
      // are shown for context but locked so the Treemap run is scoped to the
      // visible level's partitions.
      const isActive = li === treemapprState.activeLevel;
      const group = document.createElement("div");
      group.className = "vennr-folder" + (isActive ? "" : " treemappr-level-locked");
      const gh = document.createElement("div");
      gh.className = "vennr-folder-header treemappr-level-header";
      const gcb = document.createElement("input");
      gcb.type = "checkbox";
      gcb.className = "vennr-folder-checkbox";
      gcb.disabled = !isActive;
      gcb.checked = ids.length > 0 && ids.every((id) => treemapprState.sidebarChecked.has(id));
      const glabel = document.createElement("span");
      glabel.className = "vennr-folder-label";
      glabel.textContent = level.title;
      gh.appendChild(gcb);
      gh.appendChild(glabel);
      group.appendChild(gh);
      const itemsWrap = document.createElement("div");
      itemsWrap.className = "vennr-folder-items";
      for (const id of ids) {
        const it = treemapprState.items[id];
        const row = document.createElement("div");
        row.className = "vennr-item treemappr-item";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.className = "vennr-item-checkbox treemappr-item-cb";
        cb.checked = treemapprState.sidebarChecked.has(id);
        cb.disabled = !isActive;
        cb.dataset.itemId = id;
        const swatches = document.createElement("span");
        swatches.className = "treemappr-item-swatches";
        for (const di of it.participating) {
          const s = document.createElement("span");
          s.className = "treemappr-mini-swatch";
          s.style.background = colorForDoc(di);
          swatches.appendChild(s);
        }
        const lab = document.createElement("span");
        lab.className = "vennr-item-label";
        const titleSpan = document.createElement("span");
        titleSpan.className = "vennr-item-title";
        titleSpan.textContent = it.label;
        titleSpan.title = it.label;
        lab.appendChild(titleSpan);
        const pct = document.createElement("span");
        pct.className = "qr-coverage";
        pct.textContent = (it.totalChars / (treemapprState.totalChars || 1) * 100).toFixed(1) + "%";
        row.appendChild(cb);
        row.appendChild(swatches);
        row.appendChild(lab);
        row.appendChild(pct);
        cb.addEventListener("change", () => treemapprSetChecked(id, cb.checked));
        row.addEventListener("click", (e) => {
          if (!isActive || e.target === cb) return;
          cb.checked = !cb.checked;
          cb.dispatchEvent(new Event("change"));
        });
        itemsWrap.appendChild(row);
      }
      group.appendChild(itemsWrap);
      gcb.addEventListener("change", () => {
        if (!isActive) return;
        for (const id of ids) {
          if (gcb.checked) treemapprState.sidebarChecked.add(id);
          else treemapprState.sidebarChecked.delete(id);
        }
        renderTreemapprSidebarSync();
        renderTreemapprMaps();
      });
      root.appendChild(group);
    });
  }

  function renderTreemapprSidebarSync() {
    const root = $("vennr-sidebar-content");
    if (!root) return;
    for (const cb of root.querySelectorAll(".treemappr-item-cb")) {
      cb.checked = treemapprState.sidebarChecked.has(cb.dataset.itemId);
    }
    for (const group of root.querySelectorAll(".vennr-folder")) {
      const cbs = [...group.querySelectorAll(".treemappr-item-cb")];
      const gcb = group.querySelector(".vennr-folder-checkbox");
      if (!gcb) continue;
      const checked = cbs.filter((c) => c.checked).length;
      gcb.checked = cbs.length > 0 && checked === cbs.length;
      gcb.indeterminate = checked > 0 && checked < cbs.length;
    }
  }

  function updateTreemapprRemainderBtn() {
    const b = $("tm-remainder-btn");
    if (!b) return;
    const on = treemapprState.showRemainder !== false;
    b.textContent = on ? "Unhighlighted: on" : "Unhighlighted: off";
    b.classList.toggle("active", on);
  }

  function updateTreemapprScopeBtn() {
    const b = $("tm-scope-btn");
    if (!b) return;
    const all = (treemapprState.overlapScope || "all") !== "level";
    b.textContent = all ? "Levels: all" : "Levels: this";
    b.classList.toggle("active", all);
  }

  // Footer SSI button doubles as the ∫SSI readout (area under the SSI-by-level
  // curve). Shows a value once partitions are treemapped; "~" prefix = partial.
  function updateTreemapprSSIBtn() {
    const b = $("tm-ssi-btn");
    if (!b) return;
    if (!treemapprState.source) { b.textContent = "SSI"; return; }
    const curve = treemapprSSICurve();
    const leaf = curve.find((c) => c.heightFromLeaf === 0) || curve[0] || null;
    if (!leaf || leaf.value == null) { b.textContent = "SSI"; return; }
    b.textContent = "SSI " + (leaf.value >= 0 ? "+" : "") + leaf.value.toFixed(2);
  }

  function treemapprSetChecked(id, on) {
    if (on) treemapprState.sidebarChecked.add(id);
    else treemapprState.sidebarChecked.delete(id);
    renderTreemapprSidebarSync();
    renderTreemapprMaps();
  }

  // Indices of levels that actually contain ≥1 partition with highlighted chars.
  // (A questionr source can yield empty intermediate levels; we skip those.)
  function treemapprPresentLevels() {
    const out = [];
    treemapprState.levels.forEach((level, i) => {
      const has = level.ids.some((id) =>
        treemapprState.items[id] && treemapprState.items[id].totalChars > 0);
      if (has) out.push(i);
    });
    return out;
  }

  // Clamp/default the active level to the leaf level (present[0], the most
  // granular) — consistent with the leaf-level SSI headline.
  function treemapprEnsureActiveLevel() {
    const present = treemapprPresentLevels();
    if (!present.length) return;
    if (present.indexOf(treemapprState.activeLevel) < 0) {
      treemapprState.activeLevel = present[0];
    }
  }

  // Item ids belonging to the currently displayed treemap level.
  function treemapprActiveLevelIds() {
    const level = treemapprState.levels[treemapprState.activeLevel];
    return level ? level.ids : [];
  }

  // ── Semantic Similarity Index (SSI) ───────────────────────────────────
  // Two tiers:
  //  • Within a partition: document-centric, breadth-weighted ("PAIR"). For each
  //    participating document d, a_d = Σ over its regions of share[d] · w(m), with
  //    w(m) = C(m,2)/C(k,2) = m(m-1)/(k(k-1)) (the fraction of document-pairs that
  //    region corroborates). SSI_partition = mean of a_d over participating docs —
  //    so each document counts equally regardless of length, and all-k agreement
  //    outweighs 2-of-k. A single-document partition is unique material → 0.
  //  • Across partitions (a level): weight each partition by its CHARACTER
  //    proportion (item.totalChars). This is the legitimate place for length —
  //    a sub-question covering more material weighs more. Unique (single-doc)
  //    partitions count as 0-agreement mass, so the level reads as the fraction
  //    of its characters that sit in agreement.
  // Returns { value, weight } with weight = the partition's character mass, or
  // null when the partition hasn't been treemapped yet.
  function treemapprRegionsForId(id) {
    const o = treemapprState.overlaps[id];
    return (o && Array.isArray(o.regions) && o.regions.length) ? o.regions : null;
  }
  // Signed agreement for a partition id (envelope object | null = unique/unscored).
  function treemapprAgreementFor(id) {
    const o = treemapprState.overlaps[id];
    return (o && o.agreement) ? o.agreement : null;
  }
  // Units { mass, agreement } for a level, fed to TreemapprSSI.signedSSI.
  function treemapprUnitsForLevel(levelIndex) {
    const level = treemapprState.levels[levelIndex];
    if (!level) return [];
    return level.ids.map((id) => {
      const it = treemapprState.items[id];
      return {
        mass: it ? it.totalChars : 0,
        sharedMass: it ? TreemapprSSI.sharedMassOf(it.sizes, it.participating) : 0,
        sizes: it ? it.sizes : [],
        participating: it ? it.participating : [],
        agreement: treemapprAgreementFor(id),
      };
    });
  }
  function treemapprLevelSSI(levelIndex) {
    return TreemapprSSI.signedSSI(treemapprUnitsForLevel(levelIndex));
  }

  // Signed SSI per present level (leaf→least granular), for the curve.
  function treemapprSSICurve() {
    return treemapprPresentLevels().map((idx) => {
      const agg = treemapprLevelSSI(idx);
      return { levelIndex: idx, title: treemapprState.levels[idx].title,
               heightFromLeaf: treemapprState.levels[idx].heightFromLeaf,
               value: agg ? agg.ssi : null, coverage: agg ? agg.coverage : null,
               dispersion: agg ? agg.dispersion : null };
    });
  }

  function treemapprShortLevelLabel(curvePoint, ordinal) {
    // height-from-leaf: 0 = leaf, then +1, +2, … Falls back to the ordinal.
    const h = curvePoint.heightFromLeaf;
    if (h === 0) return "leaf";
    if (typeof h === "number") return "+" + h;
    return curvePoint.title ? curvePoint.title.slice(0, 6) : "L" + ordinal;
  }

  function renderTreemapprSSI() {
    const body = $("tm-ssi-body");
    if (!body) return;
    body.innerHTML = "";
    if (!treemapprState.source) { body.textContent = "Load a source first."; return; }
    const curve = treemapprSSICurve();
    if (!curve.length) { body.textContent = "No partitions to score."; return; }

    // Headline: signed leaf-level SSI (-1..1) + coverage/dispersion.
    const leaf = curve.find((c) => c.heightFromLeaf === 0) || curve[0] || null;
    const head = document.createElement("div");
    head.className = "tm-ssi-headline";
    if (!leaf || leaf.value == null) {
      head.innerHTML = "SSI <span class=\"tm-ssi-sub\">— run Treemap to compute</span>";
    } else {
      const v = leaf.value, sign = v >= 0 ? "+" : "";
      const cov = leaf.coverage != null ? ` · coverage ${leaf.coverage.toFixed(2)}` : "";
      const disp = leaf.dispersion != null ? ` · dispersion ${leaf.dispersion.toFixed(2)}` : "";
      head.innerHTML = "SSI <b style=\"color:" + treemapprValenceColor(v) + "\">" + sign + v.toFixed(2) + "</b> " +
        "<span class=\"tm-ssi-sub\">leaf level" + cov + disp + "</span>";
    }
    body.appendChild(head);

    const W = 480, H = 260, M = { l: 42, r: 16, t: 14, b: 56 };
    const pw = W - M.l - M.r, ph = H - M.t - M.b;
    const n = curve.length;
    const xAt = (i) => M.l + (n === 1 ? pw / 2 : (pw * i) / (n - 1));
    // Signed scale: -1 (bottom) .. +1 (top), 0 in the middle.
    const yAt = (v) => M.t + ph * ((1 - v) / 2);

    const svg = tmSvg("svg", { class: "tm-ssi-chart", viewBox: `0 0 ${W} ${H}`, width: "100%" });

    // y gridlines + labels (-1..1; the 0 line is emphasized)
    [1, 0.5, 0, -0.5, -1].forEach((g) => {
      const y = yAt(g);
      svg.appendChild(tmSvg("line", { x1: M.l, y1: y, x2: W - M.r, y2: y, class: g === 0 ? "tm-ssi-axis" : "tm-ssi-grid" }));
      const lab = tmSvg("text", { x: M.l - 6, y: y + 3, class: "tm-ssi-axis-y" });
      lab.textContent = (g > 0 ? "+" : "") + g.toFixed(1);
      svg.appendChild(lab);
    });
    // axes
    svg.appendChild(tmSvg("line", { x1: M.l, y1: M.t, x2: M.l, y2: M.t + ph, class: "tm-ssi-axis" }));
    svg.appendChild(tmSvg("line", { x1: M.l, y1: M.t + ph, x2: W - M.r, y2: M.t + ph, class: "tm-ssi-axis" }));

    // line through consecutive non-null points (break on gaps)
    let runPts = [];
    const base = yAt(0);
    const flush = () => {
      if (runPts.length >= 2) {
        const areaPts = [`${runPts[0].x},${base}`]
          .concat(runPts.map((p) => `${p.x},${p.y}`))
          .concat([`${runPts[runPts.length - 1].x},${base}`]).join(" ");
        svg.appendChild(tmSvg("polygon", { points: areaPts, class: "tm-ssi-area" }));
        svg.appendChild(tmSvg("polyline", { points: runPts.map((p) => `${p.x},${p.y}`).join(" "), class: "tm-ssi-line" }));
      }
      runPts = [];
    };
    curve.forEach((c, i) => {
      if (c.value == null) { flush(); return; }
      runPts.push({ x: xAt(i), y: yAt(c.value) });
    });
    flush();

    // points + value labels + x labels
    curve.forEach((c, i) => {
      const x = xAt(i);
      const isActive = c.levelIndex === treemapprState.activeLevel;
      if (c.value == null) {
        const dot = tmSvg("circle", { cx: x, cy: M.t + ph, r: 3, class: "tm-ssi-null" });
        const t = tmSvg("title"); t.textContent = `${c.title}\nno treemapped multi-document partitions`;
        dot.appendChild(t); svg.appendChild(dot);
      } else {
        const y = yAt(c.value);
        const dot = tmSvg("circle", { cx: x, cy: y, r: isActive ? 5 : 3.5,
          class: "tm-ssi-dot" + (isActive ? " active" : "") });
        const t = tmSvg("title");
        t.textContent = `${c.title}\nSSI ${c.value >= 0 ? "+" : ""}${c.value.toFixed(3)}` +
          (c.coverage != null ? ` · coverage ${c.coverage.toFixed(2)}` : "") +
          (c.dispersion != null ? ` · dispersion ${c.dispersion.toFixed(2)}` : "");
        dot.appendChild(t); svg.appendChild(dot);
        const vlab = tmSvg("text", { x, y: y - 8, class: "tm-ssi-val" + (isActive ? " active" : "") });
        vlab.textContent = (c.value >= 0 ? "+" : "") + c.value.toFixed(2);
        svg.appendChild(vlab);
      }
      const xl = tmSvg("text", { x, y: M.t + ph + 16, class: "tm-ssi-axis-x" + (isActive ? " active" : "") });
      xl.textContent = treemapprShortLevelLabel(c, i + 1);
      const xt = tmSvg("title"); xt.textContent = c.title; xl.appendChild(xt);
      svg.appendChild(xl);
    });

    // axis captions
    const xcap = tmSvg("text", { x: M.l + pw / 2, y: H - 6, class: "tm-ssi-cap" });
    xcap.textContent = "level (granular \u2192 broad)";
    svg.appendChild(xcap);

    body.appendChild(svg);

    const note = document.createElement("div");
    note.className = "tm-ssi-note";
    note.innerHTML =
      "Signed agreement, text-weighted: <b>+1</b> documents take the same position, " +
      "<b>0</b> they engage the point neutrally (or agreement and disagreement cancel), " +
      "<b>−1</b> they oppose. Disagreement stays in the union (pushes the score negative); " +
      "only unrelated material lowers <i>coverage</i>. <i>dispersion</i> = how far the most- and " +
      "least-aligned pairs diverge within a point.";
    body.appendChild(note);
  }

  function renderTreemapprMaps() {
    const wrap = document.getElementById("treemappr-maps");
    if (!wrap) return;
    wrap.innerHTML = "";
    const total = treemapprState.totalChars || 1;

    tmHideTooltip();
    const present = treemapprPresentLevels();
    if (!present.length) {
      const note = document.createElement("div");
      note.className = "treemappr-note";
      note.textContent = "No partitions to display.";
      wrap.appendChild(note);
      return;
    }
    treemapprEnsureActiveLevel();
    const li = treemapprState.activeLevel;
    const level = treemapprState.levels[li];
    const multi = present.length >= 2;

    const stage = document.createElement("div");
    stage.className = "treemappr-stage";

    // Fill the area between the legend and the fixed footer.
    const FOOTER_H = 56;
    const rect = wrap.getBoundingClientRect();
    const availW = Math.max(320, Math.floor(wrap.clientWidth || (window.innerWidth - 320)));
    const availH = Math.max(240, Math.floor(window.innerHeight - rect.top - FOOTER_H - 12));

    const visibleIds = level.ids.filter((id) =>
      treemapprState.sidebarChecked.has(id) &&
      treemapprState.items[id] &&
      treemapprState.items[id].totalChars > 0);

    if (visibleIds.length === 0) {
      const note = document.createElement("div");
      note.className = "treemappr-note";
      note.textContent = "No partitions selected in this level.";
      note.style.minHeight = availH + "px";
      stage.appendChild(note);
    } else {
      // Tile area is a partition's total highlighted characters (overlap is
      // shown inside the tile, not by shrinking it), so sizes are stable before
      // and after a Treemap run.
      const charSizes = visibleIds.map((id) => treemapprState.items[id].totalChars);
      const sumU = charSizes.reduce((a, b) => a + b, 0);
      const showRem = treemapprState.showRemainder !== false;
      const remainder = Math.max(0, total - sumU);
      // With the remainder hidden, partitions fill the whole stage.
      const values = showRem ? charSizes.concat([remainder]) : charSizes;

      const GUT = 3;
      const svg = tmSvg("svg", {
        class: "treemappr-svg treemappr-svg-full",
        viewBox: `0 0 ${availW} ${availH}`,
        preserveAspectRatio: "none",
        width: "100%",
      });
      svg.style.height = availH + "px";
      const tiles = Treemappr.squarify(values, { x: GUT, y: GUT, w: availW - 2 * GUT, h: availH - 2 * GUT });
      visibleIds.forEach((id, idx) => drawTreemapprItemTile(svg, treemapprState.items[id], tiles[idx]));
      if (showRem) drawTreemapprRemainderTile(svg, tiles[visibleIds.length], remainder, total);
      stage.appendChild(svg);
    }

    // Centered level label (always) + prev/next chevrons (multi-level only).
    const label = document.createElement("div");
    label.className = "treemappr-level-badge";
    label.textContent = level.title +
      ` \u00b7 ${visibleIds.length} partition${visibleIds.length !== 1 ? "s" : ""}` +
      (multi ? ` \u00b7 ${present.indexOf(li) + 1}/${present.length}` : "");
    stage.appendChild(label);

    // Keep the SSI panel in sync with the current level / latest overlaps.
    const ssiPanel = $("treemappr-ssi-panel");
    if (ssiPanel && ssiPanel.style.display && ssiPanel.style.display !== "none") renderTreemapprSSI();

    if (multi) {
      const pos = present.indexOf(li);
      const mkNav = (dir, targetIdx, glyph, title) => {
        const btn = document.createElement("button");
        btn.className = "treemappr-nav treemappr-nav-" + dir;
        btn.textContent = glyph;
        btn.title = title;
        if (targetIdx == null) {
          btn.disabled = true;
        } else {
          btn.addEventListener("click", () => {
            treemapprState.activeLevel = targetIdx;
            renderTreemapprSidebar();
            renderTreemapprMaps();
          });
        }
        stage.appendChild(btn);
      };
      // Left = more granular (lower index); right = less granular (higher index).
      mkNav("prev", pos > 0 ? present[pos - 1] : null, "\u2039", "More granular level");
      mkNav("next", pos < present.length - 1 ? present[pos + 1] : null, "\u203a", "Less granular level");
    }

    wrap.appendChild(stage);
  }

  function tmClip(s, n) {
    s = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n - 1) + "\u2026" : s;
  }

  function tmEsc(s) {
    return String(s == null ? "" : s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  }

  // A styled, floating HTML tooltip (so section headings are scannable, which a
  // native SVG <title> can't do). One shared element follows the cursor.
  function tmTooltipEl() {
    let el = document.getElementById("treemappr-tooltip");
    if (!el) {
      el = document.createElement("div");
      el.id = "treemappr-tooltip";
      el.className = "treemappr-tooltip";
      el.style.display = "none";
      document.body.appendChild(el);
    }
    return el;
  }
  function tmHideTooltip() { const el = document.getElementById("treemappr-tooltip"); if (el) el.style.display = "none"; }
  function tmMoveTooltip(e) {
    const t = tmTooltipEl();
    if (t.style.display === "none") return;
    const pad = 14;
    const r = t.getBoundingClientRect();
    let x = e.clientX + pad, y = e.clientY + pad;
    if (x + r.width > window.innerWidth - 8) x = Math.max(8, e.clientX - r.width - pad);
    if (y + r.height > window.innerHeight - 8) y = Math.max(8, e.clientY - r.height - pad);
    t.style.left = x + "px";
    t.style.top = y + "px";
  }
  function tmAttachTooltip(el, html) {
    el.addEventListener("mouseenter", (e) => {
      const t = tmTooltipEl();
      t.innerHTML = html;
      t.style.display = "block";
      tmMoveTooltip(e);
    });
    el.addEventListener("mousemove", tmMoveTooltip);
    el.addEventListener("mouseleave", tmHideTooltip);
  }

  // Build the formatted tooltip body for a partition: a region heading line,
  // then labeled sections for the point, each document's highlighted position
  // (what the model compared), and the model's notes.
  function treemapprTooltipHtml(item, regionLine, band) {
    let h = regionLine ? `<div class="tm-tip-region">${tmEsc(regionLine)}</div>` : "";
    const row = (head, body, cls) =>
      `<div class="tm-tip-row${cls ? " " + cls : ""}"><span class="tm-tip-head">${tmEsc(head)}</span>` +
      `<span class="tm-tip-body">${body}</span></div>`;
    h += row("Point", tmEsc(tmClip(item.label, 300)));
    if (band && band.label) h += row("This region", tmEsc(tmClip(band.label, 300)));
    if (band) {
      const letters = band.members.map((di) => DOC_LABELS[di]);
      h += row(band.members.length > 1 ? "Agreement between" : "Unique to",
        tmEsc(letters.join(", ")));
    }
    for (const di of item.participating) {
      const text = (item.segs[di] || []).join(" \u00b7 ");
      h += row(`Document ${DOC_LABELS[di]} position`, tmEsc(tmClip(text, 600)) || "<em>(none)</em>");
    }
    const ov = treemapprState.overlaps[item.id];
    const rationale = ov && (ov.rationale || ov.notes);
    h += row("Model rationale", rationale ? tmEsc(tmClip(rationale, 1200)) : "<em>(run Treemap to generate)</em>", "tm-tip-notes");
    return h;
  }

  function drawTreemapprItemTile(svg, item, rect) {
    if (!rect || rect.w <= 0 || rect.h <= 0) return;
    const total = treemapprState.totalChars || 1;
    // Document colors (and their semantic overlap) only appear once the
    // partition has been treemapped. Until then the tile is a neutral block
    // sized by its character count, so running "Treemap" is a visible change.
    const treemapped = !!treemapprRegionsFor(item);

    const bg = tmSvg("rect", {
      x: rect.x, y: rect.y, width: rect.w, height: rect.h, rx: 3,
      class: "treemappr-tile-bg" + (treemapped ? "" : " treemappr-tile-pending"),
    });
    const pct = (item.totalChars / total * 100).toFixed(1);
    // Treemapped tiles are covered by their band rects (which carry their own
    // tooltips); only the pending (uncovered) tile needs a tooltip on the bg.
    if (!treemapped) {
      const regionLine = `${item.totalChars} chars (${pct}% of corpus) \u00b7 not yet treemapped`;
      tmAttachTooltip(bg, treemapprTooltipHtml(item, regionLine));
    }
    svg.appendChild(bg);

    if (treemapped) {
      const PAD = 2;
      const TOP = 15;
      const inner = {
        x: rect.x + PAD,
        y: rect.y + TOP,
        w: Math.max(0, rect.w - 2 * PAD),
        h: Math.max(0, rect.h - TOP - PAD),
      };
      drawTreemapprBands(svg, item, inner);
    }

    if (rect.w > 40 && rect.h > 16) {
      const lab = tmSvg("text", { x: rect.x + 5, y: rect.y + 11, class: "treemappr-tile-label" });
      lab.textContent = tmTruncate(item.label, Math.floor(rect.w / 6.2));
      svg.appendChild(lab);
    }
  }

  // Draw one filled region of a partition (a set, or a set intersection).
  function drawTreemapprRegion(svg, r, fill, letter, tipHtml, opacity) {
    if (!r || r.w <= 0 || r.h <= 0) return;
    const dr = tmSvg("rect", {
      x: r.x, y: r.y, width: r.w, height: r.h,
      fill, "fill-opacity": opacity == null ? 0.75 : opacity,
      stroke: fill, "stroke-width": 1,
      class: "treemappr-doc-rect",
    });
    if (tipHtml) tmAttachTooltip(dr, tipHtml);
    svg.appendChild(dr);
    if (letter && r.w > 13 && r.h > 13) {
      const lt = tmSvg("text", { x: r.x + 4, y: r.y + 13, class: "treemappr-doc-letter" });
      lt.textContent = letter;
      svg.appendChild(lt);
    }
  }

  // Dashed inner outline marking a band as a shared (multi-document) region.
  function addTreemapprInterOutline(svg, r) {
    if (!r || r.w <= 2 || r.h <= 2) return;
    svg.appendChild(tmSvg("rect", {
      x: r.x + 1, y: r.y + 1,
      width: Math.max(0, r.w - 2), height: Math.max(0, r.h - 2),
      fill: "none", stroke: "#ffffff", "stroke-width": 1, "stroke-dasharray": "3 2",
      "stroke-opacity": 0.85, class: "treemappr-inter-outline",
    }));
  }

  // Render a partition as an n-way Venn from the model's region decomposition:
  // one band per region (a document's unique material or a shared/agreement
  // region), sized by its character mass and filled with the blended color of
  // its document set. Shared regions get a dashed outline and an A∩B∩… label.
  function drawTreemapprBands(svg, item, inner) {
    const regions = treemapprRegionsFor(item);
    if (!regions) return;
    const bands = regions
      .map((r) => ({ members: r.members.slice(), label: r.label, mass: treemapprRegionMass(item, r) }))
      .filter((b) => b.mass > 0 && b.members.length);
    const union = bands.reduce((s, b) => s + b.mass, 0);
    if (!(union > 0)) return;
    // Stable, readable order: group by the lowest-indexed document, unique
    // material before the shared regions it participates in.
    bands.sort((a, b) =>
      (Math.min.apply(null, a.members) - Math.min.apply(null, b.members)) ||
      (a.members.length - b.members.length));
    const placed = Treemappr.bandRects(inner, bands.map((b) => ({ len: b.mass, docs: b.members })), union);
    const ov = treemapprState.overlaps[item.id] || {};
    const valence = ov.valence;
    const vstr = valence == null ? "" : ` \u00b7 agreement ${valence >= 0 ? "+" : ""}${valence.toFixed(2)}`;
    placed.forEach((p, i) => {
      const b = bands[i];
      const docIdxs = b.members;
      const letters = docIdxs.map((di) => DOC_LABELS[di]);
      const shared = docIdxs.length > 1;
      // Shared (union) cells are colored by SIGNED valence (+green / 0 gray / -red);
      // single-doc (unique) cells keep their document color.
      const fill = shared ? treemapprValenceColor(valence) : mixDocColors(docIdxs);
      const chars = Math.round(b.mass);
      const region = shared
        ? `Shared by ${letters.join(", ")}${vstr} \u2014 ~${chars} chars`
        : `Document ${letters[0]} only \u2014 ${chars} chars`;
      const tip = treemapprTooltipHtml(item, region, b);
      drawTreemapprRegion(svg, p.rect, fill, letters.join("\u2229"), tip, shared ? 0.88 : 0.7);
      if (shared) addTreemapprInterOutline(svg, p.rect);
    });
  }

  function drawTreemapprRemainderTile(svg, rect, remainder, total) {
    if (!rect || rect.w <= 0 || rect.h <= 0 || remainder <= 0) return;
    const r = tmSvg("rect", {
      x: rect.x, y: rect.y, width: rect.w, height: rect.h, rx: 3, class: "treemappr-remainder",
    });
    const t = tmSvg("title");
    t.textContent = `unhighlighted\n${Math.round(remainder)} chars (${(remainder / total * 100).toFixed(1)}% of corpus)`;
    r.appendChild(t);
    svg.appendChild(r);
    if (rect.w > 60 && rect.h > 16) {
      const lab = tmSvg("text", { x: rect.x + 5, y: rect.y + 12, class: "treemappr-remainder-label" });
      lab.textContent = "unhighlighted";
      svg.appendChild(lab);
    }
  }

  // ── Overlap model calls ───────────────────────────────────────────────

  const DEFAULT_TREEMAPPR_OVERLAP_PROMPT = `You are comparing how {{k}} documents ({{labels}}) answer the same point:

"{{label}}"

Each document's responsive material is shown below, labeled by document. This is the only material to classify — do not quote it back.

{{materials}}

## Your task
Determine how the documents' material AGREES or DIFFERS, and partition it into regions. Each region is a distinct point or claim, described by:
- "members": the documents that express that point, e.g. ["A","B"]. A region with two or more members is shared agreement; a single-member region is unique to that document.
- "share": for each member, the fraction (0.0–1.0) of THAT document's own material devoted to this region. Each document's shares must sum to 1 across the regions it appears in.
- "label": a short phrase naming the point (your words, not a quote).

Think briefly first: state your reasoning and give a concrete example or two of where the documents agree and where they diverge. This goes in "rationale" for traceability and is not used in the computation.

Respond with exactly ONE JSON object and no other text:
{"regions": [{{example}}], "rationale": "your reasoning and examples"}`;

  // Which model task treemappr asks per partition.
  //   "agreement" = the agreement-continuum prompt (per-doc most/least aligned) —
  //                 the default; upstream modules already scope the claims, so
  //                 treemappr only quantifies agreement on the given scope.
  //   "regions"   = the legacy point-decomposition prompt (opt in via localStorage).
  function treemapprPromptMode() {
    try { return localStorage.getItem("hilink-treemappr-mode") === "regions" ? "regions" : "agreement"; }
    catch (_) { return "agreement"; }
  }

  function buildTreemapprOverlapPrompt(item) {
    // Signed agreement is the single path now (the legacy regions prompt below
    // is retained only for reference / the localStorage "regions" escape hatch).
    if (treemapprPromptMode() !== "regions") return buildTreemapprAgreementPrompt(item);
    const parts = item.participating;
    const k = parts.length;
    const labels = parts.map((di) => DOC_LABELS[di]);
    const sections = parts.map((di) => {
      const lab = DOC_LABELS[di];
      const text = item.segs[di].join("\n");
      return `## Document ${lab}\n${text}`;
    }).join("\n\n");
    const sharedShare = {}; labels.forEach((l) => { sharedShare[l] = 0.5; });
    const exObjs = [{ members: labels, share: sharedShare, label: "point all documents share" }]
      .concat(labels.map((l) => ({ members: [l], share: { [l]: 0.5 }, label: `point only ${l} makes` })));
    const example = exObjs.map((o) => JSON.stringify(o)).join(", ");
    const template = treemapprState.overlapTemplate || DEFAULT_TREEMAPPR_OVERLAP_PROMPT;
    // Function replacements so $-sequences in the material/label are inserted literally.
    return template
      .replace(/\{\{k\}\}/g, () => String(k))
      .replace(/\{\{kMinus1\}\}/g, () => String(k - 1))
      .replace(/\{\{labels\}\}/g, () => labels.join(", "))
      .replace(/\{\{label\}\}/g, () => item.label)
      .replace(/\{\{materials\}\}/g, () => sections)
      .replace(/\{\{example\}\}/g, () => example);
  }

  // Parse the model's region/membership decomposition into
  // [{ members:[di], share:{di:frac}, label }] with each document's shares
  // normalized to sum to 1 across the regions it appears in (char-conserving).
  // `parts` = the item's participating global document indices. null if unusable.
  function treemapprParseRegions(obj, parts) { return TreemapprSSI.parseRegions(obj, parts); }

  // ── Signed agreement prompt + parser ──────────────────────────────────
  // treemappr no longer re-chunks: the upstream module already scoped the claim,
  // so we only ask, on a SIGNED -1..1 scale, how much the documents agree (+),
  // engage neutrally (0), or disagree (-). Disagreement stays in the union.
  // (Shared with the API engine + vennr — see public/treemappr-ssi.js.)
  function buildTreemapprAgreementPrompt(item) {
    return TreemapprSSI.buildSignedAgreementPrompt(item, {
      pair: treemapprState.agreementPromptPair,
      multi: treemapprState.agreementPromptMulti,
    });
  }

  // Signed valence (-1..1) from a parsed agreement object (envelope midpoint).
  function treemapprValence(ag) {
    if (!ag) return null;
    if (typeof ag.score === "number") return ag.score;
    if (ag.mostSimilar && ag.leastSimilar) return (ag.mostSimilar.score + ag.leastSimilar.score) / 2;
    return null;
  }

  // Fill color for a signed valence: +1 green, 0 neutral gray, -1 red.
  function treemapprValenceColor(v) {
    if (v == null) return "#9aa0a6";
    const t = Math.max(-1, Math.min(1, v));
    const g = [154, 160, 166];
    const to = t >= 0 ? [46, 160, 67] : [201, 42, 42];
    const k = Math.abs(t);
    const c = g.map((gc, i) => Math.round(gc + (to[i] - gc) * k));
    return `rgb(${c[0]},${c[1]},${c[2]})`;
  }

  async function startTreemapprOverlap() {
    if (!treemapprState.source) return;
    // Scope: by default every multi-document partition across ALL present levels
    // (so the SSI curve + integral are complete); "level" restricts to the
    // displayed level. Partitions are cached by id, so the all-levels union is
    // deduped and costs one model call each.
    treemapprEnsureActiveLevel();
    const allLevels = (treemapprState.overlapScope || "all") !== "level";
    const scopeIds = new Set();
    if (allLevels) {
      for (const li of treemapprPresentLevels())
        for (const id of treemapprState.levels[li].ids) scopeIds.add(String(id));
    } else {
      for (const id of treemapprActiveLevelIds()) scopeIds.add(String(id));
    }
    const inLevel = (it) => scopeIds.has(String(it.id));
    // Single-document partitions have no overlap to estimate (no model call):
    // colour them trivially so a Treemap run "completes" them too.
    let singles = 0;
    for (const it of Object.values(treemapprState.items)) {
      if (inLevel(it) &&
          it.participating.length === 1 &&
          treemapprState.sidebarChecked.has(it.id) &&
          !treemapprRegionsFor(it)) {
        const di0 = it.participating[0];
        treemapprState.overlaps[it.id] = {
          labels: [DOC_LABELS[di0]],
          regions: [{ members: [di0], share: { [di0]: 1 }, label: "" }],
          ranAt: new Date().toISOString(),
          rationale: "single document \u2014 no model call (all material is its own)",
        };
        singles++;
      }
    }
    const items = Object.values(treemapprState.items).filter((it) =>
      inLevel(it) &&
      it.participating.length >= 2 &&
      treemapprState.sidebarChecked.has(it.id) &&
      !treemapprRegionsFor(it));
    if (!items.length) {
      if (singles) renderTreemapprMaps();
      updateStatus(
        singles
          ? `Treemapped ${singles} single-document partition${singles !== 1 ? "s" : ""}. No multi-document partitions needed the model.`
          : "All visible partitions are already treemapped.",
        null, null);
      return;
    }
    if (!readyToAsk({ then: false })) { renderTreemapprMaps(); return; }
    state.generating = true;
    state.abortController = new AbortController();
    $("header-stop-btn").style.display = "inline-block";
    $("generate-btn-text").textContent = "Stop";
    $("generate-btn").classList.remove("reset-mode");
    $("generate-btn").classList.add("stop-mode");
    let done = 0, ok = 0, failed = 0, lastError = "";
    for (const it of items) {
      if (!state.generating) break;
      updateStatus(`Treemapping ${done + 1}/${items.length}\u2026`, done, items.length);
      const prompt = buildTreemapprOverlapPrompt(it);
      try {
        const raw = await callOpenRouter(prompt, state.abortController.signal);
        const parsed = parseModelJson(raw);
        const agreement = TreemapprSSI.parseSignedAgreement(parsed, it.participating.map((di) => DOC_LABELS[di]));
        if (agreement) {
          // Union model: all participating docs share the partition fully; the
          // signed valence colors it. One shared membership cell (no per-doc
          // "unique" splits — questionr forces all-doc sub-questions).
          const regions = [{
            members: it.participating.slice(),
            share: Object.fromEntries(it.participating.map((di) => [di, 1])),
            label: "shared",
          }];
          // Persist the full trace (prompt + raw response + model rationale) so
          // the .treemappr file is a self-contained record of each model call.
          treemapprState.overlaps[it.id] = {
            labels: it.participating.map((di) => DOC_LABELS[di]),
            agreement,
            valence: treemapprValence(agreement),
            regions,
            model: modelName() || null,
            ranAt: new Date().toISOString(),
            prompt,
            response: typeof raw === "string" ? raw : JSON.stringify(raw),
            rationale: (parsed && typeof parsed.rationale === "string") ? parsed.rationale
              : (parsed && typeof parsed.reasoning === "string") ? parsed.reasoning
              : (parsed && typeof parsed.notes === "string") ? parsed.notes : "",
          };
          ok++;
        } else {
          failed++;
          lastError = "model returned an unparseable signed agreement";
        }
      } catch (e) {
        if (e.name === "AbortError") break;
        failed++;
        lastError = e.message || String(e);
        console.warn("treemappr overlap call failed:", e);
      }
      done++;
      renderTreemapprMaps();
    }
    state.generating = false;
    state.abortController = null;
    $("header-stop-btn").style.display = "none";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.remove("stop-mode");
    $("generate-btn").classList.add("reset-mode");
    let msg;
    const sx = singles ? ` (+${singles} single-doc)` : "";
    if (failed === 0) {
      msg = `Treemapped ${ok} partition${ok !== 1 ? "s" : ""}${sx}.`;
    } else if (ok === 0) {
      msg = `Treemap failed for all ${failed} partition${failed !== 1 ? "s" : ""}${lastError ? ` (${lastError})` : ""}.`;
    } else {
      msg = `Treemapped ${ok}, failed for ${failed}${sx}${lastError ? ` (${lastError})` : ""}.`;
    }
    updateStatus(msg, null, null);
    renderTreemapprMaps();
    updateTreemapprSSIBtn();
    const ssiPanel = $("treemappr-ssi-panel");
    if (ssiPanel && ssiPanel.style.display && ssiPanel.style.display !== "none") renderTreemapprSSI();
  }

  // ── Save / load / rebuild / reset ─────────────────────────────────────

  function saveTreemapprFile() {
    if (!treemapprState.source) return;
    const data = {
      version: 1,
      format: "treemappr",
      metadata: {
        createdAt: new Date().toISOString(),
        model: modelName() || "unknown",
        sourceFormat: treemapprState.sourceFormat,
        sourceName: treemapprState.sourceName || null,
        docCount: treemapprState.docCount,
        itemCount: Object.keys(treemapprState.items).length,
        overlapCount: Object.keys(treemapprState.overlaps).length,
      },
      // The full source output file, so a .treemappr re-renders standalone …
      source: treemapprState.source,
      // … plus the cached overlap matrices so it needs no further model calls.
      overlaps: treemapprState.overlaps,
      // Semantic Similarity Index (SIGNED, -1..1). value = leaf-level signed SSI
      // (headline); perLevel = signed SSI per height-from-leaf level, with
      // coverage/dispersion. +1 = agree, 0 = neutral, -1 = oppose.
      ssi: (() => {
        const curve = treemapprSSICurve();
        const leaf = curve.find((c) => c.heightFromLeaf === 0) || curve[0] || null;
        const leafIdx = treemapprPresentLevels()[0];
        const perDoc = TreemapprSSI.perDocCoverage(leafIdx != null ? treemapprUnitsForLevel(leafIdx) : []);
        const coverageByDoc = {};
        for (const di of Object.keys(perDoc)) coverageByDoc[DOC_LABELS[di]] = perDoc[di];
        return {
          method: "signed_overlap_midpoint",
          value: leaf ? leaf.value : null,
          level: "leaf",
          coverage: leaf ? leaf.coverage : null,
          coverageByDoc,
          dispersion: leaf ? leaf.dispersion : null,
          perLevel: curve,
          description: "signed text-weighted mean agreement (envelope midpoint) per height-from-leaf level; +1 same position, 0 neutral, -1 opposed; coverage = participation-balanced shared fraction; coverageByDoc = directional per-doc shared fraction",
        };
      })(),
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `treemappr-${Date.now()}.treemappr`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function treemapprLoadData(source, overlaps, name) {
    treemapprState.source = source;
    treemapprState.sourceFormat = source.format;
    treemapprState.sourceName = name || "";
    treemapprState.overlaps = overlaps || {};
    treemapprState.docCount = source.documents.length;
    treemapprState.docTexts = source.documents.map((d) => d.text || "");
    treemapprState.totalChars = treemapprState.docTexts.reduce(
      (s, t) => s + String(t).replace(/\s+/g, " ").trim().length, 0) || 1;
    treemapprState.sidebarChecked = new Set();
    treemapprBuildItems(source);
    // Consume signed scores the scoper already produced (questionr in-round node
    // scores; vennr inline result scores) so treemappr renders without a
    // re-scoring pass. Explicit overlaps from a loaded .treemappr file win.
    const agForId = (id) => {
      if (source.format === "questionr") { const n = (source.nodes || {})[id]; return n && n.agreement; }
      if (source.format === "vennr" || source.format === "contrastr") {
        const r = (source.results || []).find((x) => String(x.id) === String(id));
        return r && r.agreement;
      }
      return null;
    };
    for (const id of Object.keys(treemapprState.items)) {
      if (treemapprState.overlaps[id]) continue;
      const it = treemapprState.items[id];
      if (!it || it.totalChars <= 0 || it.participating.length < 2) continue;
      const ag = agForId(id);
      if (!ag) continue;
      treemapprState.overlaps[id] = {
        labels: it.participating.map((di) => DOC_LABELS[di]),
        agreement: ag,
        valence: treemapprValence(ag),
        regions: [{ members: it.participating.slice(), share: Object.fromEntries(it.participating.map((di) => [di, 1])), label: "shared" }],
        ranAt: new Date().toISOString(),
        fromSource: true,
      };
    }
    for (const id of Object.keys(treemapprState.items)) {
      if (treemapprState.items[id].totalChars > 0) treemapprState.sidebarChecked.add(id);
    }
    // Default to the leaf level (most granular) — matches the SSI headline.
    const present = treemapprPresentLevels();
    treemapprState.activeLevel = present.length ? present[0] : 0;
    switchMode("treemappr");
    const itemCount = Object.keys(treemapprState.items).length;
    const cached = Object.keys(treemapprState.overlaps).length;
    updateStatus(
      `Loaded ${itemCount} partition${itemCount !== 1 ? "s" : ""} from .${source.format}. ` +
      (cached ? `${cached} partition${cached !== 1 ? "s" : ""} with cached region structure.`
              : "Click \u201cTreemap\u201d for cross-document structure."),
      null, null);
  }

  function treemapprLoadFile(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      let data;
      try { data = JSON.parse(e.target.result); }
      catch (err) { alert("Invalid file: could not parse JSON."); return; }
      let source = data;
      let overlaps = {};
      if (data.format === "treemappr") {
        source = data.source;
        overlaps = data.overlaps || {};
      }
      if (!source || !source.format || !source.documents) {
        alert("Unsupported file: expected a .vennr, .contrastr, .questionr, or .treemappr file.");
        return;
      }
      if (!["vennr", "contrastr", "questionr"].includes(source.format)) {
        alert("Unsupported source format: " + source.format);
        return;
      }
      dismissExampleBanner();
      treemapprLoadData(source, overlaps, file.name);
    };
    reader.readAsText(file);
  }

  function rebuildTreemapprView() {
    buildTreemapprLayout();
    $("generation-status").style.display = "";
    $("progress-fill").style.width = "100%";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.add("reset-mode");
    $("treemappr-save-btn").style.display = "inline-block";
    $("treemappr-overlap-btn").style.display = "inline-block";
    $("treemappr-load-btn").style.display = "inline-block";
  }

  function resetTreemapprView() {
    treemapprState.source = null;
    treemapprState.sourceFormat = null;
    treemapprState.items = {};
    treemapprState.levels = [];
    treemapprState.overlaps = {};
    treemapprState.sidebarChecked = new Set();
    cleanupVennrSidebar();
    $("treemappr-save-btn").style.display = "none";
    $("treemappr-overlap-btn").style.display = "none";
    $("generate-btn").classList.remove("reset-mode");
    $("generation-status").style.display = "none";
    switchMode("treemappr");
  }

  // ═════════════════════════════════════════════════════════════════════
  // TRANSFORMR MODE — per-token surprisal / rank highlighting
  // (transformr-plan.md; pure logic in public/transformr-core.js, the WebGPU
  // engine in public/transformr-engines.js)
  //
  // The one mode with no OpenRouter call: the model runs locally, so there is
  // no key gate, no model-selector overlay, and no network at score time.
  // ═════════════════════════════════════════════════════════════════════

  function populateTransformrModels() {
    const sel = $("transformr-model-select");
    if (!sel || sel.options.length) return;
    sel.innerHTML = TransformrEngines.REGISTRY.map((m) => {
      const mb = m.sizes[transformrState.dtype] || m.sizes.fp32;
      return `<option value="${escHtml(m.id)}"${m.default ? " selected" : ""}>` +
        `${escHtml(m.label)} · ${mb} MB</option>`;
    }).join("");
    if (!transformrState.modelId) {
      const def = TransformrEngines.REGISTRY.find((m) => m.default);
      transformrState.modelId = def ? def.id : TransformrEngines.REGISTRY[0].id;
    }
    sel.value = transformrState.modelId;
  }

  function syncTransformrControls() {
    const v = transformrState.view;
    if ($("transformr-channel-select")) $("transformr-channel-select").value = v.channel;
    if ($("transformr-ramp-select")) $("transformr-ramp-select").value = v.ramp;
    if ($("transformr-gran-select")) $("transformr-gran-select").value = v.granularity;
    if ($("transformr-dtype-select")) $("transformr-dtype-select").value = transformrState.dtype;
  }

  // Channel/ramp/granularity are display-only: re-render from the stored
  // profile rather than re-scoring the document.
  function setTransformrView(patch) {
    const resolved = TransformrCore.resolveView(Object.assign({}, transformrState.view, patch));
    transformrState.view = resolved.view;
    syncTransformrControls();
    if (transformrState.profile) renderTransformrDoc(resolved.coerced);
  }

  function renderTransformrInput() {
    const container = $("doc-panels");
    container.style.gridTemplateColumns = "1fr";
    container.innerHTML = `
      <div class="doc-panel" id="transformr-panel">
        <div class="panel-header"><span class="panel-label">Document</span></div>
        <textarea id="transformr-doc-input" class="doc-input" placeholder="Enter or paste a document — a language model reads it in the browser and every token is coloured by how surprising it was. Predictable text fades into the background; hover any word for its rank, its surprisal in bits, and what the model would have written instead…" spellcheck="false"></textarea>
        <div id="transformr-doc-rendered" class="doc-rendered" tabindex="0" role="region" aria-label="Text" style="display:none"></div>
      </div>
    `;
    if (transformrState.doc) {
      const ta = $("transformr-doc-input");
      if (ta) ta.value = transformrState.doc;
    }
  }

  function buildTransformrLayout() {
    $("doc-panels").style.display = "none";
    const layout = $("vennr-layout");
    layout.style.display = "block";
    layout.innerHTML = `
      <div class="transformr-wrap">
        <div class="transformr-meta" id="transformr-meta"></div>
        <div class="transformr-doc" id="transformr-doc"></div>
        <div class="transformr-legend" id="transformr-legend"></div>
      </div>
    `;
  }

  // Colour for one span, from core's banding. Fade interpolates toward the
  // page background so predictable text recedes; hue is a cool-to-hot map for
  // when the fade will not survive (screenshots, projectors).
  function transformrSpanStyle(intensity, ramp) {
    if (ramp === "hue") {
      const hue = 210 - intensity * 210;           // 210 = cool blue, 0 = hot red
      return `color: hsl(${hue.toFixed(0)}, 78%, var(--transformr-l, 45%))`;
    }
    const pct = (12 + intensity * 88).toFixed(0);  // 12% .. 100% of the text colour
    return `color: color-mix(in oklab, var(--text-color, currentColor) ${pct}%, transparent)`;
  }

  function transformrTitle(p, i) {
    const alt = p[5] === p[4] ? "— the model's own choice" : `model wanted ${JSON.stringify(p[5])}`;
    // Only say "thin context" when the window actually withheld something.
    const thin = TransformrCore.isThinContext(p, i, TransformrCore.DEFAULTS.thinContext)
      ? ` · thin context (${p[7]} tokens)` : "";
    return `rank ${p[2]} · ${p[3].toFixed(2)} bits · ${alt}${thin}`;
  }

  function renderTransformrDoc(notice) {
    const prof = transformrState.profile;
    if (!prof) return;
    const view = transformrState.view;
    const text = prof.text;
    const pts = prof.model.pts;
    const host = $("transformr-doc");
    if (!host) return;

    let html = "", cursor = 0;
    if (view.granularity === "word") {
      // Word view is bits-only: rank does not aggregate across sub-word tokens
      // (transformr-plan.md §8), and resolveView has already coerced the channel.
      const wb = prof.model.wordBits || [];
      const inten = TransformrCore.bitsIntensities(wb, view.norm, { maxBits: 20 });
      prof.words.forEach((w, i) => {
        if (w[0] > cursor) html += escHtml(text.slice(cursor, w[0]));
        html += `<span class="tr-span" style="${transformrSpanStyle(inten[i] || 0, view.ramp)}" ` +
          `title="${escHtml(wb[i] != null ? wb[i].toFixed(2) + " bits" : "unscored")}">` +
          `${escHtml(text.slice(w[0], w[1]))}</span>`;
        cursor = w[1];
      });
    } else {
      const inten = view.channel === "bits"
        ? TransformrCore.bitsIntensities(pts.map((p) => p[3]), view.norm, { maxBits: 20 })
        : pts.map((p) => TransformrCore.rankIntensity(p[2]));
      pts.forEach((p, i) => {
        if (p[0] > cursor) html += escHtml(text.slice(cursor, p[0]));
        // Zero-width spans are real output wherever a character straddles two
        // tokens; they carry surprisal but nothing to paint.
        if (p[1] > p[0]) {
          html += `<span class="tr-span" style="${transformrSpanStyle(inten[i] || 0, view.ramp)}" ` +
            `title="${escHtml(transformrTitle(p, i)).replace(/"/g, "&quot;")}">${escHtml(text.slice(p[0], p[1]))}</span>`;
        }
        cursor = Math.max(cursor, p[1]);
      });
    }
    if (cursor < text.length) html += escHtml(text.slice(cursor));
    host.innerHTML = html;

    const m = prof.model;
    const dev = transformrState.device || {};
    const chanLabel = view.channel === "rank" ? "rank" : `bits (${view.norm})`;
    $("transformr-meta").innerHTML =
      `<strong>${escHtml(m.label || m.name)}</strong> · ${escHtml(m.dtype)} · ${escHtml(m.engine)}` +
      ` — ${m.scored} of ${m.nTokens} tokens scored, ${m.unscored} unscored` +
      ` · ${m.totalBits} bits total · ${m.bpt} bits/token · perplexity ${m.ppl}` +
      ` · C=${m.window.C}` +
      (m.thinContext ? ` · <span class="tr-warn">${m.thinContext} thin-context</span>` : "") +
      (notice ? `<div class="tr-notice">${escHtml(notice)}</div>` : "");
    $("transformr-legend").innerHTML =
      `<span class="tr-legend-label">${escHtml(chanLabel)}:</span>` +
      (view.channel === "rank"
        ? [1, 5, 50, 500, 5000].map((r) =>
            `<span class="tr-span" style="${transformrSpanStyle(TransformrCore.rankIntensity(r), view.ramp)}">` +
            `rank ${r}</span>`).join("")
        : [0, 0.25, 0.5, 0.75, 1].map((f, i) =>
            `<span class="tr-span" style="${transformrSpanStyle(f, view.ramp)}">` +
            `${i === 0 ? "least surprising" : i === 4 ? "most surprising" : "\u2014"}</span>`).join("")) +
      (dev.device === "wasm" ? `<span class="tr-warn"> · running on WASM (no WebGPU) — slow</span>` : "");
  }

  // A touch screen shows no title on hover, so there a tap shows it beside the word.
  document.addEventListener("click", (e) => {
    document.querySelectorAll(".tr-tip").forEach((el) => el.remove());
    if (!matchMedia("(hover: none)").matches) return;
    const word = e.target.closest?.("#transformr-doc .tr-span[title]");
    if (!word) return;
    const tip = document.createElement("div");
    tip.className = "hilink-tooltip tr-tip";
    tip.setAttribute("role", "status");
    tip.textContent = word.title;
    document.body.appendChild(tip);
    const at = word.getBoundingClientRect(), size = tip.getBoundingClientRect();
    const below = at.bottom + 8;
    tip.style.top = (below + size.height > innerHeight - 16 ? at.top - size.height - 8 : below) + "px";
    tip.style.left = Math.max(8, Math.min(at.left, innerWidth - size.width - 16)) + "px";
  });

  function rebuildTransformrView() {
    buildTransformrLayout();
    renderTransformrDoc();
    $("transformr-save-btn").style.display = "inline-block";
    $("generate-btn-text").textContent = "Reset";
    $("generate-btn").classList.add("reset-mode");
  }

  async function startTransformrGeneration() {
    dismissExampleBanner();
    const doc = $("transformr-doc-input") ? $("transformr-doc-input").value.trim() : "";
    if (!doc) { alert("Please enter a document to profile."); return; }
    if (typeof TransformrEngines === "undefined" || typeof TransformrCore === "undefined") {
      alert("transformr modules failed to load.");
      return;
    }
    // No API key and no model-selector gate: nothing leaves the browser.

    const entry = TransformrEngines.REGISTRY.find((m) => m.id === transformrState.modelId)
      || TransformrEngines.REGISTRY.find((m) => m.default);
    const dtype = transformrState.dtype;

    transformrState.doc = doc;
    transformrState.profile = null;
    transformrState.complete = false;
    try { localStorage.setItem("transformr-last-doc", JSON.stringify({ doc })); } catch (e) { /* ignore */ }

    state.generating = true;
    state.abortController = new AbortController();
    buildTransformrLayout();
    $("generate-btn-text").textContent = "Stop";
    $("generate-btn").classList.add("stop-mode");
    $("header-stop-btn").style.display = "inline-block";
    $("generation-status").style.display = "block";
    updateStatus("Checking device…", null, null);

    try {
      const dev = await TransformrEngines.detectDevice();
      transformrState.device = dev;
      if (!dev.webgpu) {
        updateStatus(dev.note || "WebGPU unavailable — using WASM (slow)", null, null);
      }

      const sizeMB = entry.sizes[dtype];
      updateStatus(`Loading ${entry.label} (${sizeMB} MB, cached after first run)…`, null, null);

      const profile = await TransformrEngines.profile(doc, {
        entry, dtype, deviceInfo: dev,
        signal: state.abortController.signal,
        onProgress: (p) => {
          if (p.status === "progress" && p.file && p.total) {
            updateStatus(`Downloading ${p.file.split("/").pop()}`,
              Math.round((p.loaded || 0) / 1e6), Math.round(p.total / 1e6));
          } else if (p.status === "ready" || p.status === "done") {
            updateStatus("Scoring…", null, null);
          }
        },
      });

      transformrState.profile = profile;
      transformrState.stability = profile.stability || null;
      transformrState.complete = true;
      renderTransformrDoc();
      $("transformr-save-btn").style.display = "inline-block";
    } catch (e) {
      if (e && e.name === "AbortError") {
        updateStatus("Stopped.", null, null);
      } else {
        const msg = (e && e.message) || String(e);
        $("transformr-doc").innerHTML = `<div class="tr-error">${escHtml(msg)}</div>`;
        console.error("[transformr]", e);
      }
    } finally {
      state.generating = false;
      $("header-stop-btn").style.display = "none";
      $("generation-status").style.display = "none";
      $("generate-btn-text").textContent = "Reset";
      $("generate-btn").classList.remove("stop-mode");
      $("generate-btn").classList.add("reset-mode");
    }
  }

  function resetTransformrView() {
    transformrState.doc = "";
    transformrState.profile = null;
    transformrState.stability = null;
    transformrState.complete = false;
    $("vennr-layout").style.display = "none";
    $("vennr-layout").innerHTML = "";
    $("doc-panels").style.display = "";
    $("transformr-save-btn").style.display = "none";
    $("generation-status").style.display = "none";
    $("generate-btn").classList.remove("reset-mode", "stop-mode");
    $("generate-btn-text").textContent = "Transformr";
    renderTransformrInput();
  }

  function saveTransformrFile() {
    const prof = transformrState.profile;
    if (!prof) return;
    const file = TransformrCore.assembleTransformr({
      text: prof.text, words: prof.words, models: [prof.model],
      view: transformrState.view, createdAt: new Date().toISOString(),
    });
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `profile-${(prof.model.name || "model").split("/").pop()}.transformr`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function loadTransformrData(obj) {
    const model = obj.models[0];
    transformrState.doc = obj.text;
    transformrState.profile = { text: obj.text, words: obj.words || [], model, plan: null };
    transformrState.view = TransformrCore.resolveView(obj.view).view;
    transformrState.device = { device: model.engine };
    transformrState.complete = true;
    transformrState.source = "file";
    syncTransformrControls();
    rebuildTransformrView();
  }

  function loadTransformrFile(e) {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      let obj;
      try { obj = JSON.parse(reader.result); }
      catch (err) { alert("Not valid JSON."); return; }
      const v = TransformrCore.validateTransformrFile(obj);
      if (!v.ok) { alert(`Not a usable .transformr file:\n${v.errors.join("\n")}`); return; }
      if (v.warnings.length) console.warn("[transformr]", v.warnings.join("; "));
      dismissExampleBanner();
      loadTransformrData(obj);
    };
    reader.readAsText(f);
    e.target.value = "";
  }

  function bindEvents() {
    on("generate-btn", "click", () => {
      const btn = $("generate-btn");
      if (state.generating) {
        stopGeneration();
      } else if (btn.classList.contains("reset-mode")) {
        const wasExample = exampleShown.has(state.mode);
        dismissExampleBanner();
        if (state.mode === "vennr") resetVennrView();
        else if (state.mode === "questionr") resetQuestionrView();
        else if (state.mode === "contrastr") resetContrastrView();
        else if (state.mode === "atomizr") resetAtomizrView();
        else if (state.mode === "deheadr") resetDeheadrView();
        else if (state.mode === "factcheckr") resetFactcheckrView();
        else if (state.mode === "dependr") resetDependrView();
        else if (state.mode === "transformr") resetTransformrView();
        else if (state.mode === "cleanr") resetCleanrView();
        else if (state.mode === "treemappr") resetTreemapprView();
        else {
          resetToEditView();   // keeps the documents for editing, unless they are the example's
          if (wasExample) $("doc1-input").value = $("doc2-input").value = "";
        }
        offerExample(state.mode);
      } else {
        if (state.mode !== "treemappr") recordTabUse(state.mode);
        if (state.mode === "vennr") startVennrGeneration();
        else if (state.mode === "questionr") startQuestionrGeneration();
        else if (state.mode === "contrastr") startContrastrGeneration();
        else if (state.mode === "atomizr") startAtomizrGeneration();
        else if (state.mode === "deheadr") startDeheadrGeneration();
        else if (state.mode === "factcheckr") startFactcheckrGeneration();
        else if (state.mode === "dependr") startDependrGeneration();
        else if (state.mode === "transformr") startTransformrGeneration();
        else if (state.mode === "cleanr") startCleanrGeneration();
        else if (state.mode === "treemappr") $("treemappr-file-input").click();
        else startGeneration();
      }
    });

    on("header-stop-btn", "click", () => stopGeneration());

    const showTheme = () => document.querySelectorAll("[data-theme-choice]").forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.themeChoice === hilinkTheme.get())));
    on("theme-switch", "click", (e) => {
      const b = e.target.closest("[data-theme-choice]");
      if (!b) return;
      hilinkTheme.set(b.dataset.themeChoice);
      showTheme();
    });
    showTheme();

    on("mode-hilink", "click", () => onTabClick("hilink"));
    on("mode-transformr", "click", (e) => {
      if (e.target.tagName === "SELECT") return;
      onTabClick("transformr");
    });
    on("mode-vennr", "click", (e) => {
      if (e.target.tagName === "SELECT") return;
      onTabClick("vennr");
    });
    $("vennr-n-select").addEventListener("change", (e) => {
      e.stopPropagation();
      if (exampleShown.has("vennr")) openForInput("vennr");
      renderVennrPanels(parseInt(e.target.value, 10));
    });
    $("vennr-n-select").addEventListener("click", (e) => e.stopPropagation());

    on("mode-questionr", "click", (e) => {
      if (e.target.tagName === "SELECT") return;
      onTabClick("questionr");
    });
    $("questionr-n-select").addEventListener("change", (e) => {
      e.stopPropagation();
      if (exampleShown.has("questionr")) openForInput("questionr");
      renderQuestionrPanels(parseInt(e.target.value, 10));
    });
    $("questionr-n-select").addEventListener("click", (e) => e.stopPropagation());

    on("mode-contrastr", "click", () => onTabClick("contrastr"));
    on("mode-atomizr", "click", () => onTabClick("atomizr"));
    on("mode-deheadr", "click", () => onTabClick("deheadr"));
    on("mode-factcheckr", "click", (e) => {
      if (e.target.tagName === "SELECT") return;
      onTabClick("factcheckr");
    });
    $("factcheckr-n-select").addEventListener("change", (e) => {
      e.stopPropagation();
      if (exampleShown.has("factcheckr")) openForInput("factcheckr");
      renderFactcheckrPanels(parseInt(e.target.value, 10));
    });
    $("factcheckr-n-select").addEventListener("click", (e) => e.stopPropagation());
    $("factcheckr-vennr-first-cb").addEventListener("change", (e) => {
      factcheckrState.vennrFirst = e.target.checked;
    });
    on("mode-dependr", "click", () => onTabClick("dependr"));
    on("mode-cleanr", "click", () => onTabClick("cleanr"));
    on("mode-treemappr", "click", () => onTabClick("treemappr"));

    $("dependr-level-select").addEventListener("change", (e) => {
      const lvl = Math.min(9, Math.max(1, parseInt(e.target.value, 10) || 1));
      dependrState.level = lvl;
      // After a run, changing the grain re-elicits (or reuses the cached
      // links) over the existing substrate — the level knob IS the outline
      // granularity control (plan §9).
      if (dependrState.complete && state.mode === "dependr") dependrSwitchLevel(lvl);
    });

    $("cleanr-effort-select").addEventListener("change", (e) => {
      state.cleanrEffort = e.target.value;
      saveState();
    });

    $("atomizr-level-select").addEventListener("change", (e) => {
      atomizrState.targetLevel = parseInt(e.target.value, 10) || 1;
    });

    $("atomizr-track-select").addEventListener("change", (e) => {
      atomizrState.track = e.target.value;
      // Re-render existing results to reflect the new track selection.
      if (atomizrState.complete && (atomizrState.atoms.length || atomizrState.atomsMeta.length)) {
        rebuildAtomizrView();
      }
    });

    on("clear-btn", "click", clearHighlights);
    on("show-all-btn", "click", showAllHighlights);

    on("lucky-btn", "click", () => {
      $("doc1-input").value = LUCKY_DOC_A;
      $("doc2-input").value = LUCKY_DOC_B;
    });

    on("load-last-btn", "click", () => {
      if (state.mode === "atomizr") {
        try {
          const saved = JSON.parse(localStorage.getItem("atomizr-last-doc"));
          if (!saved || !saved.doc) { alert("No saved document found."); return; }
          const el = $("atomizr-doc-input");
          if (el) el.value = saved.doc;
        } catch (e) { alert("No saved document found."); }
      } else if (state.mode === "cleanr") {
        try {
          const saved = JSON.parse(localStorage.getItem("cleanr-last-doc"));
          if (!saved || !saved.doc) { alert("No saved document found."); return; }
          const el = $("cleanr-doc-input");
          if (el) el.value = saved.doc;
        } catch (e) { alert("No saved document found."); }
      } else if (state.mode === "deheadr") {
        try {
          const saved = JSON.parse(localStorage.getItem("deheadr-last-doc"));
          if (!saved || !saved.doc) { alert("No saved document found."); return; }
          const el = $("deheadr-doc-input");
          if (el) el.value = saved.doc;
        } catch (e) { alert("No saved document found."); }
      } else if (state.mode === "factcheckr") {
        try {
          const saved = JSON.parse(localStorage.getItem("factcheckr-last-docs"));
          if (!saved || !saved.docs) { alert("No saved documents found."); return; }
          factcheckrState.docCount = saved.docCount || saved.docs.length;
          factcheckrState.vennrFirst = !!saved.vennrFirst;
          $("factcheckr-n-select").value = String(factcheckrState.docCount);
          renderFactcheckrPanels(factcheckrState.docCount);
          for (let i = 0; i < saved.docs.length; i++) {
            const el = $(`factcheckr-input-${i}`);
            if (el) el.value = saved.docs[i];
          }
          const p = $("factcheckr-prompt-input");
          if (p) p.value = saved.prompt || "";
        } catch (e) { alert("No saved documents found."); }
      } else if (state.mode === "dependr") {
        try {
          const saved = JSON.parse(localStorage.getItem("dependr-last-doc"));
          if (!saved || !saved.doc) { alert("No saved document found."); return; }
          const el = $("dependr-doc-input");
          if (el) el.value = saved.doc;
        } catch (e) { alert("No saved document found."); }
      } else if (state.mode === "questionr") {
        try {
          const saved = JSON.parse(localStorage.getItem("questionr-last-docs"));
          if (!saved || !saved.docs) { alert("No saved documents found."); return; }
          questionrState.docCount = saved.docCount;
          $("questionr-n-select").value = saved.docCount;
          renderQuestionrPanels(saved.docCount);
          for (let i = 0; i < saved.docs.length; i++) {
            const el = $(`questionr-input-${i}`);
            if (el) el.value = saved.docs[i];
          }
        } catch (e) { alert("No saved documents found."); }
      } else if (state.mode === "contrastr") {
        try {
          const saved = JSON.parse(localStorage.getItem("contrastr-last-docs"));
          if (!saved || !saved.docs) { alert("No saved documents found."); return; }
          $("doc1-input").value = saved.docs[0] || "";
          $("doc2-input").value = saved.docs[1] || "";
        } catch (e) { alert("No saved documents found."); }
      } else {
        try {
          const saved = JSON.parse(localStorage.getItem("vennr-last-docs"));
          if (!saved || !saved.docs) { alert("No saved documents found."); return; }
          vennrState.docCount = saved.docCount;
          $("vennr-n-select").value = saved.docCount;
          renderVennrPanels(saved.docCount);
          for (let i = 0; i < saved.docs.length; i++) {
            const el = $(`vennr-input-${i}`);
            if (el) el.value = saved.docs[i];
          }
        } catch (e) { alert("No saved documents found."); }
      }
    });

    on("vennr-save-btn", "click", saveVennrFile);
    on("vennr-load-btn", "click", () => $("vennr-file-input").click());
    $("vennr-file-input").addEventListener("change", (e) => {
      if (e.target.files[0]) loadVennrFile(e.target.files[0]);
      e.target.value = "";
    });

    $("intersection-only-cb").addEventListener("change", (e) => {
      vennrState.intersectionOnly = e.target.checked;
    });

    on("complete-vennr-btn", "click", () => continueVennrGeneration());

    on("complete-contrastr-btn", "click", () => continueContrastrGeneration());
    on("contrastr-save-btn", "click", saveContrastrFile);
    on("contrastr-load-btn", "click", () => $("contrastr-file-input").click());
    $("contrastr-file-input").addEventListener("change", (e) => {
      if (e.target.files[0]) loadContrastrFile(e.target.files[0]);
      e.target.value = "";
    });

    on("questionr-save-btn", "click", saveQuestionrFile);
    on("questionr-load-btn", "click", () => $("questionr-file-input").click());
    $("questionr-file-input").addEventListener("change", (e) => {
      if (e.target.files[0]) loadQuestionrFile(e.target.files[0]);
      e.target.value = "";
    });

    on("atomizr-save-btn", "click", saveAtomizrFile);
    on("atomizr-load-btn", "click", () => $("atomizr-file-input").click());
    $("atomizr-file-input").addEventListener("change", (e) => {
      if (e.target.files[0]) loadAtomizrFile(e.target.files[0]);
      e.target.value = "";
    });

    on("deheadr-save-btn", "click", saveDeheadrFile);
    on("deheadr-load-btn", "click", () => $("deheadr-file-input").click());
    $("deheadr-file-input").addEventListener("change", (e) => {
      if (e.target.files[0]) loadDeheadrFile(e.target.files[0]);
      e.target.value = "";
    });

    on("factcheckr-save-btn", "click", saveFactcheckrFile);
    on("transformr-save-btn", "click", saveTransformrFile);
    on("transformr-load-btn", "click", () => $("transformr-file-input").click());
    on("transformr-file-input", "change", loadTransformrFile);
    on("transformr-model-select", "change", (e) => { transformrState.modelId = e.target.value; });
    on("transformr-dtype-select", "change", (e) => { transformrState.dtype = e.target.value; });
    on("transformr-channel-select", "change", (e) => setTransformrView({ channel: e.target.value }));
    on("transformr-ramp-select", "change", (e) => setTransformrView({ ramp: e.target.value }));
    on("transformr-gran-select", "change", (e) => setTransformrView({ granularity: e.target.value }));
    on("dependr-save-btn", "click", saveDependrFile);
    on("dependr-load-btn", "click", () => $("dependr-file-input").click());
    $("dependr-file-input").addEventListener("change", (e) => {
      const file = e.target.files[0];
      if (file) loadDependrFile(file);
      e.target.value = "";
    });
    on("dependr-import-btn", "click", () => $("dependr-atomizr-file-input").click());
    $("dependr-atomizr-file-input").addEventListener("change", (e) => {
      const file = e.target.files[0];
      if (file) importAtomizrIntoDependr(file);
      e.target.value = "";
    });

    on("factcheckr-load-btn", "click", () => $("factcheckr-file-input").click());
    $("factcheckr-file-input").addEventListener("change", (e) => {
      if (e.target.files[0]) loadFactcheckrFile(e.target.files[0]);
      e.target.value = "";
    });

    on("cleanr-save-btn", "click", saveCleanrFile);
    on("cleanr-load-btn", "click", () => $("cleanr-file-input").click());
    $("cleanr-file-input").addEventListener("change", (e) => {
      if (e.target.files[0]) loadCleanrFile(e.target.files[0]);
      e.target.value = "";
    });

    on("treemappr-save-btn", "click", saveTreemapprFile);
    on("treemappr-load-btn", "click", () => $("treemappr-file-input").click());
    on("treemappr-overlap-btn", "click", () => startTreemapprOverlap());
    $("treemappr-file-input").addEventListener("change", (e) => {
      if (e.target.files[0]) treemapprLoadFile(e.target.files[0]);
      e.target.value = "";
    });

    // treemappr fixed-footer controls (delegate to the same handlers).
    on("tm-model-btn", "click", chooseModel);
    on("tm-settings-btn", "click", () => $("api-settings-btn").click());
    on("tm-prompt-btn", "click", () => $("api-settings-btn").click());
    on("tm-load-btn", "click", () => $("treemappr-file-input").click());
    on("tm-overlap-btn", "click", () => startTreemapprOverlap());
    on("tm-scope-btn", "click", () => {
      treemapprState.overlapScope = (treemapprState.overlapScope === "level") ? "all" : "level";
      updateTreemapprScopeBtn();
    });
    on("tm-ssi-btn", "click", () => {
      const p = $("treemappr-ssi-panel");
      if (!p) return;
      const show = p.style.display === "none" || !p.style.display;
      p.style.display = show ? "flex" : "none";
      $("tm-ssi-btn").classList.toggle("active", show);
      if (show) renderTreemapprSSI();
    });
    on("tm-ssi-close", "click", () => {
      const p = $("treemappr-ssi-panel");
      if (p) p.style.display = "none";
      const b = $("tm-ssi-btn"); if (b) b.classList.remove("active");
    });
    on("tm-remainder-btn", "click", () => {
      treemapprState.showRemainder = !treemapprState.showRemainder;
      updateTreemapprRemainderBtn();
      if (treemapprState.source) renderTreemapprMaps();
    });
    on("tm-save-btn", "click", saveTreemapprFile);
    on("tm-reset-btn", "click", () => {
      dismissExampleBanner();
      resetTreemapprView();   // offers the example again
    });
    window.addEventListener("resize", () => {
      if (state.mode === "treemappr" && treemapprState.source) renderTreemapprMaps();
    });

    on("auth-status-btn", "click", () => {
      if (boxAi.on) leaveAccount();
      else { boxDraft = ""; accountChoices.open(); }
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
            if (state.mode === "vennr") startVennrGeneration();
            else if (state.mode === "questionr") startQuestionrGeneration();
            else if (state.mode === "contrastr") startContrastrGeneration();
            else if (state.mode === "atomizr") startAtomizrGeneration();
            else startGeneration();
          }
        }
      } else {
        showAuthError("Invalid API key. Please check and try again.");
      }

      btn.disabled = false;
      btn.textContent = "Validate & Continue";
    });

    on("oauth-login-btn", "click", () => { keepDraft(); startOAuthLogin(); });
    on("ai-note-btn", "click", () => accountChoices.open());
    let cloneSaid = 0;
    on("clone-btn", "click", async () => {
      const line = $("clone-btn").title.replace("Copy: ", "");
      const copied = await navigator.clipboard.writeText(line).then(() => true, () => false);
      $("clone-said").textContent = copied ? " (copied, paste it into any coding agent)" : ` (${line})`;
      clearTimeout(cloneSaid);
      if (copied) cloneSaid = setTimeout(() => { $("clone-said").textContent = ""; }, 4000);
    });
    on("paste-key-btn", "click", () => {
      closeOverlay("settings-overlay");
      openKeyWindow("What you run here then goes to your account, on the model you choose.");
    });

    on("model-select-btn", "click", chooseModel);

    on("model-close", "click", () => {
      closeOverlay("model-overlay");
      state._pendingGeneration = false;
    });

    on("model-search", "input", (e) => {
      renderModelList(e.target.value);
    });

    // ── API Settings overlay ──────────────────────────────────────────
    on("api-settings-btn", "click", () => {
      // Populate form from current state
      $("setting-grounding").checked = state.webGrounding;
      $("setting-temperature").value = state.temperature;
      $("setting-temp-value").textContent = state.temperature;
      $("setting-response-format").value = state.responseFormat;
      // Each mode shows ONLY its own prompt template(s):
      //   atomizr → the two atomizr templates (initial atomize + subsequent
      //             summarize); vennr/contrastr → their own template.
      // The atomizr Layer-1 template is atomizr-only (vennr/contrastr use their
      // own prompts directly, not the atomize layer).
      const atomizrSection = $("atomizr-prompt-section");
      if (state.mode === "atomizr") {
        atomizrSection.style.display = "";
        atomizrSection.querySelector(".settings-section-title").firstChild.textContent = "Atomizr Prompt — Initial round (atomize) ";
        $("setting-atomizr-prompt").value = state.atomizrPrompt || DEFAULT_ATOMIZR_PROMPT;
      } else {
        atomizrSection.style.display = "none";
      }
      // Summarize template (Layer-N) — atomizr's "subsequent rounds", atomizr only.
      const summarizeSection = $("summarize-prompt-section");
      if (state.mode === "atomizr") {
        summarizeSection.style.display = "";
        $("setting-summarize-prompt").value = state.summarizePrompt || DEFAULT_SUMMARIZE_PROMPT;
      } else {
        summarizeSection.style.display = "none";
      }
      // Deheadr template (Layer-1) — deheadr only.
      const deheadrSection = $("deheadr-prompt-section");
      if (state.mode === "deheadr") {
        deheadrSection.style.display = "";
        $("setting-deheadr-prompt").value = state.deheadrPrompt || DEFAULT_DEHEADR_PROMPT;
      } else {
        deheadrSection.style.display = "none";
      }
      // Cleanr template — cleanr only.
      const cleanrSection = $("cleanr-prompt-section");
      if (state.mode === "cleanr") {
        cleanrSection.style.display = "";
        $("setting-cleanr-prompt").value = state.cleanrPrompt || DEFAULT_META_PROMPT_V3;
      } else {
        cleanrSection.style.display = "none";
      }
      // Questionr templates — seed + recursion, questionr only.
      const questionrSection = $("questionr-prompt-section");
      if (state.mode === "questionr") {
        questionrSection.style.display = "";
        const single = questionrState.docCount === 1;
        const qTitles = questionrSection.querySelectorAll(".settings-section-title");
        if (qTitles[0]) qTitles[0].firstChild.textContent = single
          ? "Questionr Prompt — Seed (single document) "
          : "Questionr Prompt — Seed (most-shared question) ";
        $("setting-questionr-seed").value = single
          ? (questionrState.seedTemplate1 || DEFAULT_QUESTIONR_SEED_PROMPT_1)
          : (questionrState.seedTemplate || DEFAULT_QUESTIONR_SEED_PROMPT);
        $("setting-questionr-recursion").value = single
          ? (questionrState.recursionTemplate1 || DEFAULT_QUESTIONR_RECURSION_PROMPT_1)
          : (questionrState.recursionTemplate || DEFAULT_QUESTIONR_RECURSION_PROMPT);
      } else {
        questionrSection.style.display = "none";
      }
      // App-specific prompt template — vennr/contrastr only.
      const promptSection = $("vennr-prompt-section");
      const promptTitle = promptSection.querySelector(".settings-section-title");
      if (state.mode === "vennr") {
        promptSection.style.display = "";
        // One textarea edits the template matching the current doc count: PAIR
        // for exactly two documents, MULTI for three or more.
        const isPair = vennrState.docCount === 2;
        promptTitle.firstChild.textContent = isPair ? "Vennr Prompt Template (2 docs) " : "Vennr Prompt Template (3+ docs) ";
        $("setting-vennr-prompt").value = isPair
          ? (vennrState.promptTemplatePair || DEFAULT_VENNER_PROMPT_PAIR)
          : (vennrState.promptTemplateMulti || DEFAULT_VENNER_PROMPT_MULTI);
      } else if (state.mode === "contrastr") {
        promptSection.style.display = "";
        promptTitle.firstChild.textContent = "Contrastr Prompt Template ";
        $("setting-vennr-prompt").value = contrastrState.promptTemplate || DEFAULT_CONTRASTR_PROMPT;
      } else {
        promptSection.style.display = "none";
      }
      // Treemappr overlap template — treemappr only.
      const tmPromptSection = $("treemappr-prompt-section");
      if (state.mode === "treemappr") {
        tmPromptSection.style.display = "";
        $("setting-treemappr-agree-pair").value = treemapprState.agreementPromptPair || TreemapprSSI.DEFAULT_SIGNED_AGREEMENT_PROMPT_PAIR;
        $("setting-treemappr-agree-multi").value = treemapprState.agreementPromptMulti || TreemapprSSI.DEFAULT_SIGNED_AGREEMENT_PROMPT_MULTI;
      } else {
        tmPromptSection.style.display = "none";
      }
      // Config presets — show for vennr/contrastr/questionr, populate dropdown
      const presetsSection = $("config-presets-section");
      if (state.mode === "vennr" || state.mode === "contrastr" || state.mode === "questionr") {
        presetsSection.style.display = "";
        populatePresetDropdown();
      } else {
        presetsSection.style.display = "none";
      }
      showOverlay("settings-overlay");
    });

    on("settings-close", "click", () => closeOverlay("settings-overlay"));

    // GLOBAL quick-settings apply LIVE (adjust → applies → persists), so
    // closing the dialog via ✕ can't silently discard them — the previous
    // Save-only commit meant dragging temperature then closing was a no-op.
    // The heavier per-mode prompt templates still commit on Save (and stay
    // cancelable via ✕).
    $("setting-temperature").addEventListener("input", (e) => {
      $("setting-temp-value").textContent = parseFloat(e.target.value).toFixed(1);
    });
    $("setting-temperature").addEventListener("change", (e) => {
      state.temperature = parseFloat(e.target.value);
      saveState();
    });
    $("setting-grounding").addEventListener("change", (e) => {
      state.webGrounding = e.target.checked;
      saveState();
    });
    $("setting-response-format").addEventListener("change", (e) => {
      state.responseFormat = e.target.value;
      saveState();
    });

    on("reset-prompt-btn", "click", () => {
      if (state.mode === "contrastr") {
        $("setting-vennr-prompt").value = DEFAULT_CONTRASTR_PROMPT;
      } else {
        $("setting-vennr-prompt").value = vennrState.docCount === 2
          ? DEFAULT_VENNER_PROMPT_PAIR : DEFAULT_VENNER_PROMPT_MULTI;
      }
    });

    on("reset-questionr-seed-btn", "click", () => {
      $("setting-questionr-seed").value = questionrState.docCount === 1
        ? DEFAULT_QUESTIONR_SEED_PROMPT_1 : DEFAULT_QUESTIONR_SEED_PROMPT;
    });
    on("reset-questionr-recursion-btn", "click", () => {
      $("setting-questionr-recursion").value = questionrState.docCount === 1
        ? DEFAULT_QUESTIONR_RECURSION_PROMPT_1 : DEFAULT_QUESTIONR_RECURSION_PROMPT;
    });

    on("reset-atomizr-btn", "click", () => {
      $("setting-atomizr-prompt").value = DEFAULT_ATOMIZR_PROMPT;
    });

    on("reset-summarize-btn", "click", () => {
      $("setting-summarize-prompt").value = DEFAULT_SUMMARIZE_PROMPT;
    });

    on("reset-deheadr-btn", "click", () => {
      $("setting-deheadr-prompt").value = DEFAULT_DEHEADR_PROMPT;
    });

    on("reset-cleanr-btn", "click", () => {
      $("setting-cleanr-prompt").value = DEFAULT_META_PROMPT_V3;
    });

    on("reset-treemappr-agree-pair-btn", "click", () => {
      $("setting-treemappr-agree-pair").value = TreemapprSSI.DEFAULT_SIGNED_AGREEMENT_PROMPT_PAIR;
    });
    on("reset-treemappr-agree-multi-btn", "click", () => {
      $("setting-treemappr-agree-multi").value = TreemapprSSI.DEFAULT_SIGNED_AGREEMENT_PROMPT_MULTI;
    });

    on("settings-save-btn", "click", () => {
      state.webGrounding = $("setting-grounding").checked;
      state.temperature = parseFloat($("setting-temperature").value);
      state.responseFormat = $("setting-response-format").value;
      // Save only the prompt(s) for the current mode — the other modes' fields
      // are hidden/stale, so writing them would blank a customized template.
      if (state.mode === "vennr") {
        const v = $("setting-vennr-prompt").value.trim();
        if (vennrState.docCount === 2) {
          vennrState.promptTemplatePair = (v === DEFAULT_VENNER_PROMPT_PAIR.trim()) ? "" : v;
        } else {
          vennrState.promptTemplateMulti = (v === DEFAULT_VENNER_PROMPT_MULTI.trim()) ? "" : v;
        }
      } else if (state.mode === "contrastr") {
        const v = $("setting-vennr-prompt").value.trim();
        contrastrState.promptTemplate = (v === DEFAULT_CONTRASTR_PROMPT.trim()) ? "" : v;
      } else if (state.mode === "questionr") {
        const sd = $("setting-questionr-seed").value.trim();
        const rc = $("setting-questionr-recursion").value.trim();
        if (questionrState.docCount === 1) {
          questionrState.seedTemplate1 = (sd === DEFAULT_QUESTIONR_SEED_PROMPT_1.trim()) ? "" : sd;
          questionrState.recursionTemplate1 = (rc === DEFAULT_QUESTIONR_RECURSION_PROMPT_1.trim()) ? "" : rc;
        } else {
          questionrState.seedTemplate = (sd === DEFAULT_QUESTIONR_SEED_PROMPT.trim()) ? "" : sd;
          questionrState.recursionTemplate = (rc === DEFAULT_QUESTIONR_RECURSION_PROMPT.trim()) ? "" : rc;
        }
      } else if (state.mode === "atomizr") {
        const a = $("setting-atomizr-prompt").value.trim();
        state.atomizrPrompt = (a === DEFAULT_ATOMIZR_PROMPT.trim()) ? "" : a;
        const s = $("setting-summarize-prompt").value.trim();
        state.summarizePrompt = (s === DEFAULT_SUMMARIZE_PROMPT.trim()) ? "" : s;
      } else if (state.mode === "deheadr") {
        const d = $("setting-deheadr-prompt").value.trim();
        state.deheadrPrompt = (d === DEFAULT_DEHEADR_PROMPT.trim()) ? "" : d;
      } else if (state.mode === "cleanr") {
        const c = $("setting-cleanr-prompt").value.trim();
        state.cleanrPrompt = (c === DEFAULT_META_PROMPT_V3.trim()) ? "" : c;
      } else if (state.mode === "treemappr") {
        const p = $("setting-treemappr-agree-pair").value.trim();
        treemapprState.agreementPromptPair = (p === TreemapprSSI.DEFAULT_SIGNED_AGREEMENT_PROMPT_PAIR.trim()) ? "" : p;
        const m = $("setting-treemappr-agree-multi").value.trim();
        treemapprState.agreementPromptMulti = (m === TreemapprSSI.DEFAULT_SIGNED_AGREEMENT_PROMPT_MULTI.trim()) ? "" : m;
      }
      saveState();
      closeOverlay("settings-overlay");
    });

    // ── Config Presets ──────────────────────────────────────────────

    function getConfigPresets() {
      try { return JSON.parse(localStorage.getItem("config-presets") || "{}"); }
      catch { return {}; }
    }

    function saveConfigPresets(presets) {
      localStorage.setItem("config-presets", JSON.stringify(presets));
    }

    function populatePresetDropdown() {
      const sel = $("config-preset-select");
      const presets = getConfigPresets();
      const mode = state.mode;
      sel.innerHTML = '<option value="" disabled selected>Select a preset...</option>';
      for (const [name, preset] of Object.entries(presets)) {
        if (preset.mode === mode) {
          const opt = document.createElement("option");
          opt.value = name;
          opt.textContent = name;
          sel.appendChild(opt);
        }
      }
    }

    on("config-preset-save", "click", () => {
      const name = $("config-preset-name").value.trim();
      if (!name) { alert("Please enter a preset name."); return; }
      const presets = getConfigPresets();
      const preset = {
        mode: state.mode,
        temperature: parseFloat($("setting-temperature").value),
        responseFormat: $("setting-response-format").value,
        webGrounding: $("setting-grounding").checked,
      };
      if (state.mode === "questionr") {
        preset.seedTemplate = $("setting-questionr-seed").value;
        preset.recursionTemplate = $("setting-questionr-recursion").value;
      } else {
        preset.promptTemplate = $("setting-vennr-prompt").value;
      }
      presets[name] = preset;
      saveConfigPresets(presets);
      populatePresetDropdown();
      $("config-preset-select").value = name;
      $("config-preset-name").value = "";
    });

    on("config-preset-load", "click", () => {
      const name = $("config-preset-select").value;
      if (!name) { alert("Please select a preset first."); return; }
      const presets = getConfigPresets();
      const preset = presets[name];
      if (!preset) return;
      if (preset.mode === "questionr") {
        $("setting-questionr-seed").value = preset.seedTemplate || "";
        $("setting-questionr-recursion").value = preset.recursionTemplate || "";
      } else {
        $("setting-vennr-prompt").value = preset.promptTemplate || "";
      }
      $("setting-temperature").value = preset.temperature ?? 0;
      $("setting-temp-value").textContent = (preset.temperature ?? 0).toFixed(1);
      $("setting-response-format").value = preset.responseFormat || "json_object";
      $("setting-grounding").checked = !!preset.webGrounding;
    });

    on("config-preset-delete", "click", () => {
      const name = $("config-preset-select").value;
      if (!name) { alert("Please select a preset first."); return; }
      if (!confirm(`Delete preset "${name}"?`)) return;
      const presets = getConfigPresets();
      delete presets[name];
      saveConfigPresets(presets);
      populatePresetDropdown();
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
        closeOverlay("settings-overlay");
        state._pendingGeneration = false;
      }
    });
  }

  // ═════════════════════════════════════════════════════════════════════
  // INITIALIZATION
  // ═════════════════════════════════════════════════════════════════════

  // Built-in presets — always overwritten on load so code updates propagate
  const BUILTIN_PRESETS = {
    "Default": { mode: "contrastr", promptTemplate: DEFAULT_CONTRASTR_PROMPT, temperature: 1.0, responseFormat: "json_object", webGrounding: false },
    "Vennr: Default": { mode: "vennr", promptTemplate: DEFAULT_VENNER_PROMPT_MULTI, temperature: 1.0, responseFormat: "json_object", webGrounding: false },
  };

  function seedDefaultPresets() {
    try {
      const existing = JSON.parse(localStorage.getItem("config-presets") || "{}");
      for (const [name, preset] of Object.entries(BUILTIN_PRESETS)) {
        existing[name] = preset;
      }
      localStorage.setItem("config-presets", JSON.stringify(existing));
    } catch (e) { /* ignore */ }
  }

  async function init() {
    loadState();
    seedDefaultPresets();
    initFirebase();   // not awaited: only saved generations need it
    await applyTabOrder();
    bindEvents();
    switchMode(state.mode);
    $("mode-switcher").classList.remove("ordering");
    updateAuthUI();
    updateModelDisplay();

    // Handle OAuth callback
    restoreDraft();
    ownPlan.start();
    await handleOAuthCallback();

    // Show the opening tab's example on a fresh visit.
    document.body.classList.add("opening");
    const opened = () => document.body.classList.remove("opening");
    setTimeout(opened, 1500);   // a slow line gets the empty tool meanwhile
    showExample(state.mode).finally(opened);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
