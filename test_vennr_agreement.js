"use strict";
// Tests for vennr agreement normalization, redaction marker, and phased O#/U#
// labels — the signed-overlap revision of the vennr scoper.
const V = require("./functions/vennr-engine.js");
const PP = require("./public/prep-pending.js");

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ok  ${name}`); return; }
  failures++;
  console.error(`FAIL  ${name}${detail !== undefined ? `\n      ${JSON.stringify(detail)}` : ""}`);
}

// ── clampScore ──
check("clamp: rounds to two decimals", V.clampScore(0.804) === 0.8 && V.clampScore(0.806) === 0.81);
check("clamp: clamps out-of-range", V.clampScore(2) === 1 && V.clampScore(-5) === -1);
check("clamp: non-numeric → null", V.clampScore("x") === null && V.clampScore(undefined) === null);

// ── normalizeAgreement: single-doc and malformed ──
check("agree: single doc → null", V.normalizeAgreement({ score: 1 }, ["A"]) === null);
check("agree: missing object → null", V.normalizeAgreement(null, ["A", "B"]) === null);

// ── k == 2 → flat score ──
{
  const a = V.normalizeAgreement({ score: -1 }, ["A", "B"]);
  check("agree k2: flat score kept", a && a.score === -1, a);
  const b = V.normalizeAgreement({ mostSimilar: { score: 0.5 } }, ["A", "B"]);
  check("agree k2: falls back to mostSimilar.score", b && b.score === 0.5, b);
  const c = V.normalizeAgreement({ nope: 1 }, ["A", "B"]);
  check("agree k2: no usable score → null", c === null, c);
}

// ── k >= 3 → envelope, with validation ──
{
  const a = V.normalizeAgreement({
    mostSimilar: { pair: ["A", "B"], score: 0.8 },
    leastSimilar: { pair: ["A", "C"], score: -0.2 },
  }, ["A", "B", "C"]);
  check("agree k3: envelope preserved", a && a.mostSimilar.score === 0.8 && a.leastSimilar.score === -0.2, a);

  // Inverted ordering should be swapped so mostSimilar >= leastSimilar.
  const b = V.normalizeAgreement({
    mostSimilar: { pair: ["A", "B"], score: -0.5 },
    leastSimilar: { pair: ["A", "C"], score: 0.4 },
  }, ["A", "B", "C"]);
  check("agree k3: inverted scores swapped",
    b && b.mostSimilar.score === 0.4 && b.mostSimilar.pair[1] === "C" && b.leastSimilar.score === -0.5, b);

  // A pair member not in documents → reject envelope, fall back to flat score (none here → null).
  const c = V.normalizeAgreement({
    mostSimilar: { pair: ["A", "Z"], score: 0.9 },
    leastSimilar: { pair: ["A", "C"], score: 0.1 },
  }, ["A", "B", "C"]);
  check("agree k3: pair member outside docs rejected", c === null, c);

  // 3+ docs but only a scalar provided → flat score fallback.
  const d = V.normalizeAgreement({ score: 0.3 }, ["A", "B", "C"]);
  check("agree k3: scalar fallback", d && d.score === 0.3, d);
}

// ── render modes: shrink (default) vs keep (tag-wrapped) ──
{
  const doc = "The mitochondrion powers the cell. Chloroplasts conduct photosynthesis. Ribosomes assemble proteins.";
  const segs = PP.inventory(doc);
  const pend = PP.fullPending(segs);
  PP.consume(["Chloroplasts conduct photosynthesis."], segs, pend);

  // shrink (default): accounted run collapses to "...", text gone
  const shrink = PP.render(doc, segs, pend);
  check("shrink: default still '...'", shrink.includes("...") && !shrink.includes("<redacted>"), shrink);
  check("shrink: accounted text removed", !shrink.includes("Chloroplasts conduct photosynthesis."), shrink);

  // keep: full document preserved, accounted span wrapped in one tag pair
  const keep = PP.render(doc, segs, pend, { keep: true });
  check("keep: accounted text wrapped, not removed", keep.includes("<redacted>") && keep.includes("Chloroplasts conduct photosynthesis."), keep);
  check("keep: surrounding text intact", keep.includes("The mitochondrion powers the cell.") && keep.includes("Ribosomes assemble proteins."), keep);
}

// ── keep mode: contiguous accounted segments coalesce into ONE tag pair ──
{
  const doc = "Sentence one is here. Sentence two is here. Sentence three is here. Sentence four is here.";
  const segs = PP.inventory(doc);
  const pend = PP.fullPending(segs);
  // Account two ADJACENT segments (2 and 3) in separate consume calls.
  PP.consume(["Sentence two is here."], segs, pend);
  PP.consume(["Sentence three is here."], segs, pend);
  const keep = PP.render(doc, segs, pend, { keep: true });
  const opens = (keep.match(/<redacted>/g) || []).length;
  check("coalesce: adjacent accounted runs → exactly one tag pair", opens === 1, { opens, keep });
  check("coalesce: both sentences inside the single tag", keep.includes("Sentence two is here.") && keep.includes("Sentence three is here."), keep);
  check("coalesce: no nested/adjacent dup tags", !keep.includes("</redacted><redacted>"), keep);
}

// ── prompt: PAIR vs MULTI, two-section layout, context channel ──
{
  const pair = V.buildVennrPrompt(["doc one", "doc two"]);
  check("prompt: 2 docs → PAIR (both documents)", pair.includes("following two documents") && !pair.includes("Scoring economy"), pair.slice(0, 80));
  const multi = V.buildVennrPrompt(["a", "b", "c"]);
  check("prompt: 3 docs → MULTI (scoring economy)", multi.includes("Scoring economy") && multi.includes("following 3 documents"), multi.slice(0, 80));
  check("prompt: scale has -1.00 anchor, not duplicate 1", multi.includes("-1.00  polar-opposite"), true);
  check("prompt: no leftover placeholder", !multi.includes("{{"), true);

  // Two-section layout per document.
  check("prompt: full-document context section present", pair.includes("context only — do NOT quote from here"), pair.slice(0, 120));
  check("prompt: remaining-text section present", pair.includes("select verbatim ONLY from here"), true);

  // Context channel: a provided context fills the full-document section; the
  // remaining surface is shown separately.
  const withCtx = V.buildVennrPrompt(["REMAIN_A", "REMAIN_B"], { contexts: ["CONTEXT_A", "CONTEXT_B"] });
  check("prompt: provided context fills the context section", withCtx.includes("CONTEXT_A") && withCtx.includes("REMAIN_A"), true);

  // Without a context, the section defaults to the remaining surface (so the
  // remaining text appears in BOTH sections).
  const noCtx = V.buildVennrPrompt(["ONLY_A", "ONLY_B"]);
  check("prompt: context defaults to remaining when absent", (noCtx.split("ONLY_A").length - 1) === 2, noCtx.split("ONLY_A").length - 1);
}

// ── classify: re-quote detection vs legitimate repeats vs hallucination ──
{
  // Lexically DISTINCT sentences (so the fuzzy matcher can't conflate them),
  // plus one genuinely REPEATED sentence (appears twice).
  const doc = "Photosynthesis occurs in green chloroplasts. Water is essential for all life. Volcanoes erupt molten basaltic lava. Water is essential for all life. Tectonic plates drift across the mantle.";
  const segs = PP.inventory(doc);
  const pend = PP.fullPending(segs);

  // Round 1: account a UNIQUE sentence and the FIRST occurrence of the repeat.
  PP.consume(["Photosynthesis occurs in green chloroplasts."], segs, pend);
  PP.consume(["Water is essential for all life."], segs, pend); // removes one of the two occurrences

  // True re-quote: the unique sentence has no remaining pending occurrence.
  const requote = PP.classify(["Photosynthesis occurs in green chloroplasts."], segs, pend);
  check("classify: re-quoted unique text flagged", requote[0].violation === true && requote[0].hitsRedacted, requote[0]);

  // Legitimate repeat: still has a pending occurrence → NOT a violation.
  const repeat = PP.classify(["Water is essential for all life."], segs, pend);
  check("classify: legitimate repeat NOT flagged", repeat[0].violation === false && repeat[0].hitsPending, repeat[0]);

  // Fresh pending text → not a violation.
  const fresh = PP.classify(["Volcanoes erupt molten basaltic lava."], segs, pend);
  check("classify: fresh pending text not flagged", fresh[0].violation === false && fresh[0].hitsPending, fresh[0]);

  // Hallucinated text (not in doc) → not flagged as a re-quote (different problem).
  const halluc = PP.classify(["Penguins waddle across the antarctic ice."], segs, pend);
  check("classify: hallucination not flagged as re-quote", halluc[0].violation === false && !halluc[0].hitsRedacted, halluc[0]);
}

// ── consumedRuns: a partial re-quote records ONLY the new text ──
{
  const doc = "Gravity bends light around massive stars. Enzymes catalyze biochemical reactions. Comets originate in the Oort cloud.";
  const segs = PP.inventory(doc);
  const pend = PP.fullPending(segs);
  // Round 1 accounts the first fact.
  PP.consume(["Gravity bends light around massive stars."], segs, pend);
  // Round 2: model re-selects the (already-taken) first fact AND a new third fact.
  const { consumed } = PP.consume(["Gravity bends light around massive stars.", "Comets originate in the Oort cloud."], segs, pend);
  const runs = V.consumedRuns(segs, doc, consumed);
  check("consumedRuns: partial re-quote keeps only new text",
    runs.length === 1 && runs[0] === "Comets originate in the Oort cloud.", runs);
}

// ── sweep-remainder core: leftover pending → coalesced runs, pending emptied ──
// The no-progress/exhausted sweep accounts for ALL still-pending segments by
// running consumedRuns over them; this guarantees full coverage (no input text
// left un-highlighted). Here two of three facts are accounted; the sweep must
// recover exactly the remaining fact and leave nothing pending.
{
  const doc = "Gravity bends light around massive stars. Enzymes catalyze biochemical reactions. Comets originate in the Oort cloud.";
  const segs = PP.inventory(doc);
  const pend = PP.fullPending(segs);
  PP.consume(["Gravity bends light around massive stars."], segs, pend);
  PP.consume(["Comets originate in the Oort cloud."], segs, pend);
  const leftoverIds = [...pend];                       // what the sweep would grab
  const runs = V.consumedRuns(segs, doc, leftoverIds);
  check("sweep: recovers exactly the un-accounted text",
    runs.length === 1 && runs[0].trim() === "Enzymes catalyze biochemical reactions.", runs);
  for (const id of leftoverIds) pend.delete(id);       // sweep empties pending
  check("sweep: nothing pending after sweep", pend.size === 0, pend.size);
}

// ── sweep-remainder: non-contiguous leftover coalesces into multiple runs ──
{
  const doc = "Saturn has a prominent ring system. Jupiter is the largest planet. Mars appears red from iron oxide. Venus has a runaway greenhouse atmosphere.";
  const segs = PP.inventory(doc);
  const pend = PP.fullPending(segs);
  PP.consume(["Jupiter is the largest planet."], segs, pend);   // account a MIDDLE sentence
  const runs = V.consumedRuns(segs, doc, [...pend]);
  check("sweep: non-contiguous remainder splits into 2 runs", runs.length === 2, runs);
}

// ── itemsFromResponse: unwrap envelope shapes some models return ──
{
  const item = { documents: ["A", "B"], selections: { A: ["x"], B: ["y"] } };
  const single = { documents: ["A"], selections: { A: ["z"] } };
  // Wrapper shape (gemini-3.1-flash-lite): {"overlapping_items":[…], "single_document_items":[…]}
  const wrapped = V.itemsFromResponse({ overlapping_items: [item], single_document_items: [single] });
  check("itemsFromResponse: unwraps array-valued envelope", wrapped.length === 2 && wrapped[0].documents[0] === "A" && wrapped[1].selections.A[0] === "z", wrapped);
  // Bare single object → [obj]
  check("itemsFromResponse: bare object → singleton", V.itemsFromResponse(item).length === 1, null);
  // Top-level array → as-is
  check("itemsFromResponse: array passes through", V.itemsFromResponse([item, single]).length === 2, null);
  // Nested single object under a key
  check("itemsFromResponse: nested single object", V.itemsFromResponse({ result: item }).length === 1 && V.itemsFromResponse({ result: item })[0].documents[0] === "A", null);
  // Exhausted sentinel preserved
  check("itemsFromResponse: exhausted preserved", V.itemsFromResponse({ exhausted: true, reason: "done" })[0].exhausted === true, null);
  // Envelope with items AND a sibling exhausted flag (gemini-3.1-flash-lite's
  // one-shot dump): must yield the items FIRST, then the exhausted sentinel —
  // not drop the items by short-circuiting on exhausted.
  {
    const both = V.itemsFromResponse({ overlapping_items: [item], exhausted: true, reason: "all done" });
    check("itemsFromResponse: items survive a sibling exhausted flag",
      both.length === 2 && both[0].documents && both[0].documents[0] === "A" && both[1].exhausted === true, both);
  }
}

// ── shortDocFlags: absolute trivial line OR relative <10% of median ──
{
  check("median: odd", V.medianOf([1, 5, 2]) === 2);
  check("median: even", V.medianOf([1, 2, 3, 4]) === 2.5);
  // Mixed: one tiny doc among two long → only C flagged (absolute).
  check("shortFlags: absolute trivial", JSON.stringify(V.shortDocFlags([874, 922, 64])) === JSON.stringify([false, false, true]));
  // Relative: C=155 is ABOVE 150 absolute but BELOW 10% of median (1797) → flagged.
  check("shortFlags: relative <10% median", JSON.stringify(V.shortDocFlags([1797, 1797, 155])) === JSON.stringify([false, false, true]));
  // Borderline: C=274 is above both lines (10% of 874 = 87.4) → NOT flagged.
  check("shortFlags: borderline not short", JSON.stringify(V.shortDocFlags([874, 922, 274])) === JSON.stringify([false, false, false]));
  // All short → all flagged.
  check("shortFlags: all short", JSON.stringify(V.shortDocFlags([40, 59, 68])) === JSON.stringify([true, true, true]));
}

// ── engine collectViolations + correctivePrompt ──
{
  const segs = PP.inventory("Saturn has a prominent ring system. Jupiter is the largest planet. Mars appears red from iron oxide.");
  const inv = [segs];
  const pend = [PP.fullPending(segs)];
  PP.consume(["Saturn has a prominent ring system."], inv[0], pend[0]); // account it
  const items = [{ documents: ["A"], selections: { A: ["Saturn has a prominent ring system."] } }];
  const violations = V.collectViolations(items, inv, pend);
  check("engine: collectViolations flags re-quote", violations.length === 1 && violations[0].doc === "A", violations);
  const msg = V.correctivePrompt(violations);
  check("engine: correctivePrompt names the offending span", msg.includes("Saturn has a prominent ring system.") && msg.includes("already accounted for"), msg.slice(0, 60));
}

// ── vennrSSI: text-weighted signed mean, unique=0, envelope midpoint ──
{
  const mk = (docs, sel, agreement) => ({ documents: docs, selections: sel, agreement });
  // Two 2-doc matters of equal mass: one perfect agreement (+1), one polar (−1).
  // Equal weight → SSI = 0; coverage = 100%.
  const r1 = [
    mk(["A", "B"], { A: ["xxxxx"], B: ["xxxxx"] }, { score: 1 }),
    mk(["A", "B"], { A: ["yyyyy"], B: ["yyyyy"] }, { score: -1 }),
  ];
  const s1 = V.vennrSSI(r1);
  check("ssi: equal +1 / −1 matters cancel to 0", Math.abs(s1.value) < 1e-9, s1);
  check("ssi: both shared → coverage 1", Math.abs(s1.coverage - 1) < 1e-9, s1);
  check("ssi: polarity split surfaces both sides", s1.agreementMass > 0 && s1.disagreementMass > 0, s1);

  // Unique text dilutes toward 0: one +1 overlap (mass 10) + one unique (mass 10).
  const r2 = [
    mk(["A", "B"], { A: ["xxxxx"], B: ["xxxxx"] }, { score: 1 }), // mass 10
    mk(["A"], { A: ["uuuuuuuuuu"] }, null),                        // mass 10, unique → 0
  ];
  const s2 = V.vennrSSI(r2);
  check("ssi: unique halves the agreement", Math.abs(s2.value - 0.5) < 1e-9, s2);
  check("ssi: coverage reflects shared fraction", Math.abs(s2.coverage - 0.5) < 1e-9, s2);

  // 3-doc envelope → midpoint feeds aᵢ; spread is the dispersion.
  const r3 = [mk(["A", "B", "C"], { A: ["xx"], B: ["xx"], C: ["xx"] },
    { mostSimilar: { pair: ["A", "B"], score: 0.8 }, leastSimilar: { pair: ["A", "C"], score: -0.2 } })];
  const s3 = V.vennrSSI(r3);
  check("ssi: 3-doc uses envelope midpoint (0.3)", Math.abs(s3.value - 0.3) < 1e-9, s3);
  check("ssi: dispersion = envelope spread (1.0)", Math.abs(s3.dispersion - 1.0) < 1e-9, s3);

  check("ssi: empty results → null", V.vennrSSI([]) === null, true);

  // Per-document directional coverage: superset A vs B=A+extra → A fully covered
  // (1.0), B partially (shared core / B's total). Asymmetry = containment signal.
  const sup = [
    mk(["A", "B"], { A: ["xxxxx"], B: ["xxxxx"] }, { score: 1 }), // core: A 5, B 5
    mk(["B"], { B: ["uuuuuuuuuu"] }, null),                        // B extra 10, unique
  ];
  const ssup = V.vennrSSI(sup);
  check("perDoc: A fully contained (coverage 1.0)", Math.abs(ssup.perDoc.A.coverage - 1) < 1e-9, ssup.perDoc);
  check("perDoc: B partially shared (5/15 ≈ 0.333)", Math.abs(ssup.perDoc.B.coverage - (5 / 15)) < 1e-9, ssup.perDoc);
  check("perDoc: asymmetry is the containment signal", ssup.perDoc.A.coverage > ssup.perDoc.B.coverage, ssup.perDoc);
}

// ── looksLikeCode: non-prose detector for the contentWarning flag ──
{
  check("code: HTML flagged", V.looksLikeCode("<!DOCTYPE html><html><body><div>hi</div></body></html>") === true);
  check("code: JS flagged", V.looksLikeCode("function f(x) { return x + 1; }\nconst y = f(2);") === true);
  check("code: fenced block flagged", V.looksLikeCode("Here is code:\n```js\nlet a = 1;\n```") === true);
  check("code: plain prose NOT flagged",
    V.looksLikeCode("The backstory of duckpin bowling is a mix of baseball legend and regional rivalry in New England.") === false);
  check("code: empty NOT flagged", V.looksLikeCode("") === false);
}

if (failures) { console.error(`\n${failures} failure(s).`); process.exit(1); }
console.log("\nAll vennr agreement tests passed.");
