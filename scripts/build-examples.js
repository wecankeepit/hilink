"use strict";
/**
 * Writes the worked examples in public/examples/. Run: node scripts/build-examples.js
 *
 * Every tab of hilink opens with one of these. The texts are in the public
 * domain (Blake, Lincoln, Darwin, the Declaration of Independence), except the
 * two short pieces about Blake (factcheckr, cleanr), which were written for
 * hilink. The findings were written by hand, not by a model run, so
 * metadata.model says "a worked example". The exception is transformr.json: its
 * scores come from a real run of SmolLM2 135M in the browser and it is not
 * built here. contrastr's example is public/default-example.contrastr.
 *
 * test_examples.js checks that every quoted passage is in its document.
 */
const fs = require("fs");
const path = require("path");
const PUBLIC = path.join(__dirname, "..", "public");
const DependrCore = require("../public/dependr-core.js");
const { buildDeheadrFile } = require("../functions/deheadr-engine.js");

const CREATED = "2026-12-26T00:00:00.000Z";
const meta = (more) => ({ createdAt: CREATED, model: "a worked example", complete: true, ...more });
const lines = (s) => s.split("\n").map((l) => l.trim()).filter(Boolean);

// ── Three poems by William Blake ──────────────────────────────────────

const [lamb, tyger] = JSON.parse(
  fs.readFileSync(path.join(PUBLIC, "default-example.contrastr"), "utf8")).documents.map((d) => d.text);
const fly = `# The Fly
## William Blake (Songs of Experience, 1794)

Little Fly,
Thy summer's play
My thoughtless hand
Has brushed away.

Am not I
A fly like thee?
Or art not thou
A man like me?

For I dance,
And drink, and sing,
Till some blind hand
Shall brush my wing.

If thought is life
And strength and breath,
And the want
Of thought is death;

Then am I
A happy fly.
If I live,
Or if I die.`;
const poems = [{ label: "A", text: lamb }, { label: "B", text: tyger }, { label: "C", text: fly }];

const three = (best, high, worst, low) => ({
  mostSimilar: { pair: best.split(""), score: high }, leastSimilar: { pair: worst.split(""), score: low },
});

const vennr = {
  version: 4, format: "vennr",
  metadata: meta({ docCount: 3, resultCount: 9, intersectionOnly: false }),
  documents: poems,
  results: [
    {
      title: "Speaking to an animal", description: "A speaker addresses a creature that cannot answer.",
      selections: { A: ["Little Lamb who made thee"], B: ["Tyger Tyger, burning bright,"], C: ["Little Fly,"] },
      agreement: three("AC", 0.9, "AB", 0.4),
      rationale: "All three open by naming a creature to its face. The lamb and the fly are called little; the tiger is called burning.",
    },
    {
      title: "Who made the creature", description: "Whether the maker can be known.",
      selections: {
        A: ["Dost thou know who made thee", "He is called by thy name,", "For he calls himself a Lamb:"],
        B: ["What immortal hand or eye,", "Did he who made the Lamb make thee?"],
      },
      agreement: { score: -0.5 },
      rationale: "Both ask who the maker is. The Lamb answers. The Tyger asks from start to finish and gets no answer.",
    },
    {
      title: "Speaker and creature are alike", description: "The speaker sees himself in the animal.",
      selections: {
        A: ["I a child & thou a lamb,", "We are called by his name."],
        C: ["Am not I", "A fly like thee?", "Or art not thou", "A man like me?"],
      },
      agreement: { score: 0.8 },
      rationale: "Both put speaker and creature on the same footing. The Lamb says so because they share a maker; The Fly, because they share a fate.",
    },
    {
      title: "A hand with power over a life", description: "A hand stands for whatever makes or ends the creature.",
      selections: {
        B: ["What the hand, dare seize the fire?", "What dread hand? & what dread feet?"],
        C: ["My thoughtless hand", "Has brushed away.", "Till some blind hand", "Shall brush my wing."],
      },
      agreement: { score: -0.3 },
      rationale: "Both picture power as a hand. The Tyger's hand is daring and skilled, and it makes. The Fly's is thoughtless and blind, and it kills.",
    },
    {
      title: "Gifts to the lamb", description: "Life, food, clothing and a voice are all given.",
      selections: { A: ["Gave thee life & bid thee feed.", "Gave thee clothing of delight,", "Softest clothing wooly bright;", "Gave thee such a tender voice,"] },
    },
    {
      title: "A blessing", description: "The Lamb closes by blessing the creature.",
      selections: { A: ["Little Lamb God bless thee."] },
    },
    {
      title: "The maker as a blacksmith", description: "The tiger is forged with hammer, chain, furnace and anvil.",
      selections: { B: ["What the hammer? what the chain,", "In what furnace was thy brain?", "What the anvil? what dread grasp,"] },
    },
    {
      title: "The stars weep", description: "Heaven reacts to the tiger, and the poem asks whether its maker was pleased.",
      selections: { B: ["When the stars threw down their spears", "And water'd heaven with their tears:", "Did he smile his work to see?"] },
    },
    {
      title: "Thought as life", description: "If thinking is living, the speaker is content either way.",
      selections: { C: ["If thought is life", "And strength and breath,", "Then am I", "A happy fly.", "If I live,", "Or if I die."] },
    },
  ].map((r, id) => ({ id, documents: Object.keys(r.selections), groupKey: Object.keys(r.selections).join(","), ...r })),
};

// questionr: each question owns whole passages; a parent owns what its two children own.
const passages = (doc, ...ranges) => {
  const l = lines(doc).slice(2);   // without the title lines
  return ranges.map(([from, to]) => l.slice(from - 1, to).join("\n"));
};
const leaves = {
  3: {
    question: "Whose hand is at work on the creature?",
    selections: {
      A: passages(lamb, [1, 2], [9, 14]), B: passages(tyger, [1, 8]), C: passages(fly, [1, 4]),
    },
    agreement: three("AB", 0.2, "AC", -0.7),
  },
  4: {
    question: "What does that hand do?",
    selections: { A: passages(lamb, [3, 8]), B: passages(tyger, [9, 16]), C: passages(fly, [11, 12]) },
    agreement: three("AB", 0.4, "AC", -0.8),
  },
  5: {
    question: "What does the creature share with its maker or with the speaker?",
    selections: { A: passages(lamb, [15, 18]), B: passages(tyger, [17, 20]), C: passages(fly, [5, 10]) },
    agreement: three("AC", 0.8, "AB", -0.5),
  },
  6: {
    question: "How does the poem come to rest?",
    selections: { A: passages(lamb, [19, 20]), B: passages(tyger, [21, 24]), C: passages(fly, [13, 20]) },
    agreement: three("AC", 0.5, "AB", -0.7),
  },
};
const join = (a, b) => Object.fromEntries(["A", "B", "C"].map((k) => [k, [...a[k], ...b[k]]]));
const branch = (question, a, b, agreement) =>
  ({ question, selections: join(leaves[a].selections, leaves[b].selections), agreement, children: [a, b] });
const nodes = {
  1: branch("Who has power over the creature, and what do they do with it?", 3, 4, three("AB", 0.3, "AC", -0.7)),
  2: branch("What does the creature mean to the one who speaks?", 5, 6, three("AC", 0.7, "AB", -0.6)),
  ...leaves,
};
nodes[0] = {
  question: "What do we learn by asking an animal who holds its life?",
  selections: join(nodes[1].selections, nodes[2].selections), children: [1, 2],
};
const size = (s) => s.replace(/\s+/g, " ").trim().length;
const total = poems.reduce((n, p) => n + size(p.text), 0);
const parentOf = { 1: 0, 2: 0, 3: 1, 4: 1, 5: 2, 6: 2 };
const questionr = {
  version: 5, format: "questionr",
  metadata: meta({ docCount: 3, level: 2, tierCount: 1, nodeCount: 7, callCount: 0, stopReason: "complete", scored: true }),
  documents: poems,
  tierRoots: [0],
  nodes: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((id) => {
    const n = nodes[id];
    const own = Object.values(n.selections).flat().reduce((sum, s) => sum + size(s), 0);
    return [id, {
      id, parentId: parentOf[id] ?? null, tier: 0, level: id === 0 ? 0 : id < 3 ? 1 : 2,
      question: n.question, documents: ["A", "B", "C"], selections: n.selections,
      coverage: Math.round((own / total) * 1000) / 10, children: n.children || [], locked: false,
      ...(n.agreement ? { agreement: n.agreement } : {}),
    }];
  })),
};

const hilink = {
  format: "hilink", metadata: meta(),
  documents: poems.slice(0, 2),
  hilinks: [
    { a: ["Little Lamb who made thee"], b: ["Did he who made the Lamb make thee?"], type: "touch", score: 96,
      desc: "The Tyger answers The Lamb by name. One poem asks who made the lamb; the other asks whether the same maker could have made the tiger." },
    { a: ["Gave thee clothing of delight,", "Softest clothing wooly bright;"], b: ["What the hammer? what the chain,", "What the anvil? what dread grasp,"], type: "touch", score: 82,
      desc: "Two pictures of making. The lamb is dressed; the tiger is forged." },
    { a: ["Little Lamb I'll tell thee,"], b: ["Tyger Tyger, burning bright,"], type: "echo", score: 71,
      desc: "The same way of speaking: a short, sung address to an animal that cannot reply." },
    { a: ["He is called by thy name,"], b: ["What immortal hand or eye,"], type: "nest", score: 64,
      desc: "The Tyger's open question about the maker has room for The Lamb's one named answer." },
    { a: ["Making all the vales rejoice!"], b: ["And water'd heaven with their tears:"], type: "echo", score: 55,
      desc: "In both, the world around the creature responds. The valleys rejoice at the lamb, and the stars weep over the tiger." },
  ].map((h, i) => ({ id: i + 1, ...h })),
};

// ── atomizr: the Gettysburg Address (Bliss copy) ──────────────────────

const gettysburg = `Four score and seven years ago our fathers brought forth on this continent, a new nation, conceived in Liberty, and dedicated to the proposition that all men are created equal.

Now we are engaged in a great civil war, testing whether that nation, or any nation so conceived and so dedicated, can long endure. We are met on a great battle-field of that war. We have come to dedicate a portion of that field, as a final resting place for those who here gave their lives that that nation might live. It is altogether fitting and proper that we should do this.

But, in a larger sense, we can not dedicate -- we can not consecrate -- we can not hallow -- this ground. The brave men, living and dead, who struggled here, have consecrated it, far above our poor power to add or detract. The world will little note, nor long remember what we say here, but it can never forget what they did here. It is for us the living, rather, to be dedicated here to the unfinished work which they who fought here have thus far so nobly advanced. It is rather for us to be here dedicated to the great task remaining before us -- that from these honored dead we take increased devotion to that cause for which they gave the last full measure of devotion -- that we here highly resolve that these dead shall not have died in vain -- that this nation, under God, shall have a new birth of freedom -- and that government of the people, by the people, for the people, shall not perish from the earth.`;
const atoms = (pairs) => pairs.map(([sentence, ...spans], i) => ({ id: i, ordinal: i, sentence, spans }));
const level = (pairs) => pairs.map(([sentence, ...sources], i) => ({ id: i, ordinal: i, sentence, sources }));

const atomizr = {
  schemaVersion: 1, mode: "atomizr", format: "atomizr",
  metadata: meta({ atomCount: 17, referenceCount: 0, levelCount: 3, targetLevel: 3, track: "main" }),
  document: { text: gettysburg },
  atoms: atoms([
    ["Eighty-seven years before this speech, the founders created a new nation in North America.", "Four score and seven years ago our fathers brought forth on this continent, a new nation,"],
    ["The nation was conceived in liberty.", "conceived in Liberty,"],
    ["The nation was dedicated to the proposition that all men are created equal.", "and dedicated to the proposition that all men are created equal."],
    ["The nation is now fighting a great civil war.", "Now we are engaged in a great civil war,"],
    ["The war tests whether a nation with those founding commitments can last.", "testing whether that nation, or any nation so conceived and so dedicated, can long endure."],
    ["The speaker and the audience are gathered on a great battlefield of that war.", "We are met on a great battle-field of that war."],
    ["They have come to dedicate part of the battlefield as a cemetery for the soldiers who died to save the nation.", "We have come to dedicate a portion of that field, as a final resting place for those who here gave their lives that that nation might live."],
    ["Dedicating the cemetery is fitting and proper.", "It is altogether fitting and proper that we should do this."],
    ["In a larger sense, the living cannot dedicate, consecrate or hallow the battlefield.", "But, in a larger sense, we can not dedicate -- we can not consecrate -- we can not hallow -- this ground."],
    ["The men who fought there have already consecrated it, beyond the power of the living to add or detract.", "The brave men, living and dead, who struggled here, have consecrated it, far above our poor power to add or detract."],
    ["The world will take little notice of the words spoken at the ceremony.", "The world will little note, nor long remember what we say here,"],
    ["The world can never forget what the soldiers did there.", "but it can never forget what they did here."],
    ["The living should dedicate themselves to the work the soldiers left unfinished.", "It is for us the living, rather, to be dedicated here to the unfinished work which they who fought here have thus far so nobly advanced."],
    ["The living should take from the dead a greater devotion to the cause they died for.", "It is rather for us to be here dedicated to the great task remaining before us -- that from these honored dead we take increased devotion to that cause for which they gave the last full measure of devotion"],
    ["The living should resolve that the soldiers did not die in vain.", "that we here highly resolve that these dead shall not have died in vain"],
    ["The nation should have a new birth of freedom under God.", "that this nation, under God, shall have a new birth of freedom"],
    ["Government of the people, by the people and for the people should not perish.", "and that government of the people, by the people, for the people, shall not perish from the earth."],
  ]),
  levels: [
    level([
      ["The nation was founded on liberty and equality.", 0, 1, 2],
      ["The civil war tests whether such a nation can last.", 3, 4],
      ["It is right to give the soldiers who died a cemetery on the battlefield.", 5, 6, 7],
      ["What the soldiers did honors the ground more than any words could.", 8, 9, 10, 11],
      ["The living must finish the soldiers' work, so that freedom and government by the people survive.", 12, 13, 14, 15, 16],
    ]),
    level([
      ["The war tests whether a nation founded on liberty and equality can last.", 0, 1],
      ["The way to honor the dead is to finish their work.", 2, 3, 4],
    ]),
  ],
  references: [], levelsMeta: [], track: "main", targetLevel: 3,
};

// ── dependr: the Declaration of Independence, second paragraph ────────

const declaration = `We hold these truths to be self-evident, that all men are created equal, that they are endowed by their Creator with certain unalienable Rights, that among these are Life, Liberty and the pursuit of Happiness.--That to secure these rights, Governments are instituted among Men, deriving their just powers from the consent of the governed, --That whenever any Form of Government becomes destructive of these ends, it is the Right of the People to alter or to abolish it, and to institute new Government, laying its foundation on such principles and organizing its powers in such form, as to them shall seem most likely to effect their Safety and Happiness. Prudence, indeed, will dictate that Governments long established should not be changed for light and transient causes; and accordingly all experience hath shewn, that mankind are more disposed to suffer, while evils are sufferable, than to right themselves by abolishing the forms to which they are accustomed. But when a long train of abuses and usurpations, pursuing invariably the same Object evinces a design to reduce them under absolute Despotism, it is their right, it is their duty, to throw off such Government, and to provide new Guards for their future security.--Such has been the patient sufferance of these Colonies; and such is now the necessity which constrains them to alter their former Systems of Government. The history of the present King of Great Britain is a history of repeated injuries and usurpations, all having in direct object the establishment of an absolute Tyranny over these States. To prove this, let Facts be submitted to a candid world.`;
const claims = atoms([
  ["All men are created equal.", "all men are created equal,"],
  ["All men have certain unalienable rights, given by their Creator.", "that they are endowed by their Creator with certain unalienable Rights,"],
  ["These rights include life, liberty and the pursuit of happiness.", "that among these are Life, Liberty and the pursuit of Happiness."],
  ["Governments exist to secure these rights.", "That to secure these rights, Governments are instituted among Men,"],
  ["Governments get their just powers from the consent of the governed.", "deriving their just powers from the consent of the governed,"],
  ["When a government destroys these ends, the people have the right to alter or abolish it.", "That whenever any Form of Government becomes destructive of these ends, it is the Right of the People to alter or to abolish it,"],
  ["The people may then set up a new government in the form they think likeliest to keep them safe and happy.", "and to institute new Government, laying its foundation on such principles and organizing its powers in such form, as to them shall seem most likely to effect their Safety and Happiness."],
  ["Long-established governments should not be changed for light and passing causes.", "Prudence, indeed, will dictate that Governments long established should not be changed for light and transient causes;"],
  ["Experience shows that people put up with evils they can bear rather than abolish the government they are used to.", "and accordingly all experience hath shewn, that mankind are more disposed to suffer, while evils are sufferable, than to right themselves by abolishing the forms to which they are accustomed."],
  ["A long train of abuses aimed at absolute despotism gives the people the right and the duty to throw that government off.", "But when a long train of abuses and usurpations, pursuing invariably the same Object evinces a design to reduce them under absolute Despotism, it is their right, it is their duty, to throw off such Government,"],
  ["The people must then provide new guards for their future security.", "and to provide new Guards for their future security."],
  ["The colonies have suffered such abuses patiently.", "Such has been the patient sufferance of these Colonies;"],
  ["The colonies must now change their system of government.", "and such is now the necessity which constrains them to alter their former Systems of Government."],
  ["The King of Great Britain has repeatedly injured the colonies in order to set up an absolute tyranny over them.", "The history of the present King of Great Britain is a history of repeated injuries and usurpations, all having in direct object the establishment of an absolute Tyranny over these States."],
  ["The facts that follow prove what the King has done.", "To prove this, let Facts be submitted to a candid world."],
]);
const links = [
  [1, 0, "Rights that belong to everyone follow from everyone being created equal."],
  [2, 1, "It names some of the rights just claimed."],
  [3, 1, "Without rights to secure, governments would lack this purpose."],
  [4, 3, "The source of just power matters once governments have a purpose."],
  [5, 3, "A government that defeats its purpose loses its reason to exist."],
  [5, 4, "Power that rests on consent can be withdrawn."],
  [6, 5, "A new government is called for only once the old one can be abolished."],
  [7, 5, "It limits the right to abolish a government."],
  [7, 8, "Experience shows how people treat bearable evils."],
  [9, 5, "It says when the right to abolish becomes a duty."],
  [9, 7, "It is the exception to the call for prudence."],
  [10, 9, "New guards are needed only after the old government is thrown off."],
  [11, 13, "There is patience only if there were abuses to suffer."],
  [11, 8, "The colonies are a case of what experience shows."],
  [12, 9, "The general duty, applied to the colonies."],
  [12, 13, "The King's record is what makes the duty apply."],
  [14, 13, "The facts are offered as proof of this charge."],
].map(([from, to, why], i, all) => {
  const order = all.slice(0, i).filter((l) => l[0] === from).length;
  return { from: `C${from}`, to: `C${to}`, rank: order ? "secondary" : "primary", order: order ? order - 1 : 0, why };
});
const chunks = DependrCore.chunksAtLevel({ atoms: claims, levels: [] }, 1);
const dependr = DependrCore.assembleDependr({
  documentText: declaration, level: 1, chunks, linksByLevel: { 1: links },
  forest: DependrCore.resolveForest(chunks, links.map((l) => ({ ...l }))),
  atomizr: { atoms: claims, levels: [], references: [], levelsMeta: [] },
  model: "a worked example", metadata: { createdAt: CREATED },
});

// ── deheadr: Darwin, On the Origin of Species, chapter III ────────────

const body = (span) => ["body", "paragraph", span];
const head = (label, span) => ["heading", label, span];
const pages = [
  head("title", "ON THE ORIGIN OF SPECIES\n\n"),
  head("chapter heading", "CHAPTER III.\nSTRUGGLE FOR EXISTENCE.\n\n"),
  head("chapter contents", "Bears on natural selection.\n\n"),
  body("Before entering on the subject of this chapter, I must make a few preliminary remarks, to show how the struggle for existence bears on Natural Selection. It has been seen in the last chapter that amongst organic beings in a state of nature there is some individual variability; indeed I am not aware that this has ever been disputed.\n\n"),
  head("page number", "60\n\n"),
  head("running head", "CHAP. III.          STRUGGLE FOR EXISTENCE.          61\n\n"),
  body("Again, it may be asked, how is it that varieties, which I have called incipient species, become ultimately converted into good and distinct species, which in most cases obviously differ from each other far more than do the varieties of the same species?\n\n"),
  body("All these results, as we shall more fully see in the next chapter, follow inevitably from the struggle for life. Owing to this struggle for life, any variation, however slight and from whatever cause proceeding, if it be in any degree profitable to an individual of any species, in its infinitely complex relations to other organic beings and to external nature, will tend to the preservation of that individual, and will generally be inherited by its offspring."),
].map(([role, label, span], i) => ({ id: i, ordinal: i, role, label, span }));
const deheadr = buildDeheadrFile({
  document: pages.map((b) => b.span).join(""), blocks: pages, model: "a worked example",
  metadata: { generatedAt: CREATED },
});
delete deheadr.settings;

// ── factcheckr: a short life of Blake with two planted mistakes ───────

const life = `William Blake was born in London on 28 November 1757. At fourteen he was apprenticed to the engraver James Basire. He married Catherine Boucher in 1782.

He published Songs of Innocence in 1789. Songs of Experience followed eight years later, in 1794. The Tyger, the best-known poem in Songs of Innocence, asks what kind of maker could frame so fearful an animal.

Blake died on 12 August 1827, aged 69. No English poet has written anything more beautiful.`;
const ok = (selection, claim) => ({ verdict: "no-error-found", class: "external", selections: [selection], claim });
const steps = [
  ok("William Blake was born in London on 28 November 1757.", "Blake was born in London on 28 November 1757."),
  ok("At fourteen he was apprenticed to the engraver James Basire.", "Blake was apprenticed to James Basire at fourteen."),
  ok("He married Catherine Boucher in 1782.", "Blake married Catherine Boucher in 1782."),
  ok("He published Songs of Innocence in 1789.", "Songs of Innocence was published in 1789."),
  {
    verdict: "error", class: "arithmetic", selections: ["Songs of Experience followed eight years later, in 1794."],
    claim: "Songs of Experience came out in 1794, eight years after Songs of Innocence.",
    candidate: {
      summary: "The gap does not match the two dates in the text.",
      disproof: {
        trueAlternative: "Songs of Experience followed five years later.",
        evidence: { premises: ["Songs of Innocence: 1789", "Songs of Experience: 1794"], derivation: "1794 − 1789 = 5, not 8" },
      },
    },
  },
  {
    verdict: "error", class: "external", selections: ["The Tyger, the best-known poem in Songs of Innocence,"],
    claim: "The Tyger is in Songs of Innocence.",
    candidate: {
      summary: "The poem is in the other book.",
      disproof: {
        trueAlternative: "The Tyger is in Songs of Experience.",
        existenceProof: "The table of contents lists The Tyger under Songs of Experience.",
        evidence: { sources: [{ title: "Songs of Innocence and of Experience, Project Gutenberg", url: "https://www.gutenberg.org/ebooks/1934" }] },
      },
    },
  },
  ok("asks what kind of maker could frame so fearful an animal.", "The Tyger asks what kind of maker could frame the animal."),
  ok("Blake died on 12 August 1827, aged 69.", "Blake died on 12 August 1827 at the age of 69."),
  {
    verdict: "uncheckable", class: "uncheckable", selections: ["No English poet has written anything more beautiful."],
    claim: "No English poet has written anything more beautiful.", verdictReason: "a matter of taste",
  },
].map((s, i) => ({ label: `A-S${i + 1}`, doc: "A", phase: 1, ...s }));
const factcheckr = {
  format: "factcheckr", schemaVersion: 1, metadata: meta(),
  documents: [{ label: "A", text: life }], steps, promptSteps: [], crossDoc: [],
  summary: { clean: false, errorsTotal: 2, perDoc: { A: { steps: steps.length, errors: 2 } } },
};

// ── cleanr: two printed pages about Blake, with notes ─────────────────

// The page as printed: page headers, line breaks, words cut in two. ¹²³⁴ mark where a note is cited.
const printed = `BLAKE'S TWO CONTRARY STATES                                  27

William Blake published Songs of Innocence in 1789, print-
ing and coloring the pages himself.¹ In 1794 he issued it
together with Songs of Experience, so that The Lamb and
The Tyger could be read as a pair.²

                               27
\f
28                                              WILLIAM BLAKE

Few people bought the book while he lived. A biography by
Alexander Gilchrist, published in 1863, brought him to a wid-
er public.³ Swinburne's critical essay followed five years
later.⁴

NOTES
1. W. Blake, Songs of Innocence (London, 1789).
2. W. Blake, Songs of Innocence and of Experience (London, 1794).
3. A. Gilchrist, Life of William Blake (London, 1863).
4. A. C. Swinburne, William Blake: A Critical Essay (London, 1868).`;
const notes = ["¹", "²", "³", "⁴"];
// Takes the note marks out of a text and remembers where they were.
function liftMarks(marked) {
  const anchors = [];
  let text = "";
  for (const ch of marked) {
    const n = notes.indexOf(ch);
    if (n < 0) text += ch;
    else anchors.push({ pos: text.length, text: String(n + 1), refs: [n], _refs: [n] });
  }
  return { text, anchors };
}
const txt = liftMarks(printed);
const joined = liftMarks(printed
  .replace(/([a-z])-\n([a-z])/g, "$1$2")
  .replace(/ {3,}/g, "  ")
  .replace(/\f\n/g, "\n")
  .replace(/([^\n.])\n(?=[A-Za-z])(?!NOTES)/g, "$1 "));
const sentences = [
  ["William Blake published", "pages himself.", 0],
  ["In 1794 he issued", "as a pair.", 0],
  ["Few people bought", "while he lived.", 1],
  ["A biography by", "er public.", 1],
  ["Swinburne's critical", "later.", 1],
];
const rangeIn = (text, from, to) => {
  const start = text.indexOf(from);
  return [start, text.indexOf(to, start) + to.length];
};
const runs = sentences.map(([from, to, page], id) => {
  const spineRange = rangeIn(joined.text, from, to);
  return { id, page, spineRange, text: joined.text.slice(...spineRange) };
});
const citing = [0, 1, 3, 4];   // the sentence that cites each note
const cleanr = {
  format: "cleanr", schemaVersion: 2, metadata: meta(), source: { pages: 2 },
  txtText: txt.text, txtAnchors: txt.anchors,
  txtRuns: sentences.map(([from, to], id) => ({ id, txtRange: rangeIn(txt.text, from, to) })),
  rawText: joined.text, anchors: joined.anchors,
  main: runs,
  meta: citing.map((run, n) => ({
    index: `${n + 1}.`, count: 1,
    reference: txt.text.split("\n").find((l) => l.startsWith(`${n + 1}. `)).slice(3),
    citedBy: [{ quote: runs[run].text, ctxRange: runs[run].spineRange, isAnchor: true }],
  })),
  nonlang: [],
};

// ──────────────────────────────────────────────────────────────────────

if (require.main === module) {
  const files = { vennr, questionr, hilink, atomizr, dependr, deheadr, factcheckr, cleanr };
  for (const [name, data] of Object.entries(files)) {
    fs.writeFileSync(path.join(PUBLIC, "examples", `${name}.json`), JSON.stringify(data, null, 1) + "\n");
    console.log(`wrote public/examples/${name}.json`);
  }
}
