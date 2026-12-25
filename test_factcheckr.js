"use strict";
// Unit tests for factcheckr-core (factcheckr-plan.md Phases 0–1): step
// normalization, dep resolution, chain extraction, FP-safe pruning,
// mechanical disproof validation, summary/assembly, prompt builders.
// No model calls.
const F = require("./public/factcheckr-core.js");

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ok  ${name}`); return; }
  failures++;
  console.error(`FAIL  ${name}${detail !== undefined ? `\n      ${JSON.stringify(detail)}` : ""}`);
}

// ── parseJsonLenient salvage (field bug: unparseable post-tool-loop finals) ──
{
  const wrapped = F.parseJsonLenient('Based on my analysis, here is the verdict:\n{"verdict":"Contradicted","confidence":"certain"}\nLet me know if you need more.');
  check("parse salvage: prose-wrapped object extracted", wrapped && wrapped.verdict === "Contradicted", wrapped);
  const truncated = F.parseJsonLenient('{"verdict":"Contradicted","trueAlternative":"$748","confidence":"certain"');
  check("parse salvage: truncated object auto-closed", truncated && truncated.trueAlternative === "$748", truncated);
  const multi = F.parseJsonLenient('First I considered {"draft":true} but my final answer is {"verdict":"Inconclusive"}');
  check("parse salvage: last object wins", multi && multi.verdict === "Inconclusive" && multi.draft === undefined, multi);
  check("parse salvage: pure prose still null", F.parseJsonLenient("no json here at all") === null);
}

// ── normalizeSteps ──
{
  const raw = [
    { selections: ["The first premise."], claim: "P1", class: "external", deps: [] },
    { selections: [], claim: "dropped — no selections", class: "logical" },
    null,
    { selections: ["so x = 4"], claim: "x = 4", class: "bogus-class" },
    { selections: ["I think it is nice."], class: "uncheckable" },
  ];
  const steps = F.normalizeSteps(raw, "A", 0);
  check("normalize: junk filtered", steps.length === 3, steps.length);
  check("normalize: labels sequential", steps[0].label === "A-S1" && steps[2].label === "A-S3");
  check("normalize: unknown class → uncheckable/unclassified",
    steps[1].class === "uncheckable" && steps[1].reason === "unclassified", steps[1]);
  check("normalize: uncheckable without reason → unspecified",
    steps[2].class === "uncheckable" && steps[2].reason === "unspecified", steps[2]);
}

// ── resolveDeps ──
{
  const raw = [
    { selections: ["a"], claim: "a", class: "external", deps: [] },
    { selections: ["b"], claim: "b", class: "logical",
      deps: [{ step: "A-S1", kind: "derivation" }, { step: "A-S9", kind: "derivation" },
             { step: "A-S2", kind: "derivation" }, { step: "A-S1", kind: "weird" }] },
  ];
  const steps = F.resolveDeps(F.normalizeSteps(raw, "A", 0));
  const d = steps[1].deps;
  check("deps: unknown label dropped", !d.some((x) => x.step === "A-S9"), d);
  check("deps: self-reference dropped", !d.some((x) => x.step === "A-S2"), d);
  check("deps: unknown kind → context (FP-safe)", d.some((x) => x.step === "A-S1" && x.kind === "context"), d);
  check("deps: derivation kept", d.some((x) => x.step === "A-S1" && x.kind === "derivation"), d);
}

// Fixture: two independent chains + a singleton.
//   chain α: S1 →(deriv) S2 →(deriv) S3 ; S5 derives S2 but is external
//   chain β: S4 →(deriv) S6
//   singleton: S7 (context-only dep on S1 does NOT join chain α)
function fixtureSteps() {
  const raw = [
    { selections: ["premise one"], claim: "p1", class: "internal" },                                     // A-S1
    { selections: ["therefore q = 12"], claim: "q=12", class: "computational",
      deps: [{ step: "A-S1", kind: "derivation" }] },                                                    // A-S2
    { selections: ["hence total is 24"], claim: "total 24", class: "logical",
      deps: [{ step: "A-S2", kind: "derivation" }] },                                                    // A-S3
    { selections: ["water boils at 100C"], claim: "boiling point", class: "external" },                  // A-S4
    { selections: ["the GDP figure is 2.1%"], claim: "gdp", class: "external",
      deps: [{ step: "A-S2", kind: "derivation" }] },                                                    // A-S5
    { selections: ["so the trend continues"], claim: "trend", class: "logical",
      deps: [{ step: "A-S4", kind: "derivation" }] },                                                    // A-S6
    { selections: ["as noted above"], claim: "note", class: "internal",
      deps: [{ step: "A-S1", kind: "context" }] },                                                       // A-S7
  ];
  return F.resolveDeps(F.normalizeSteps(raw, "A", 0));
}

// ── chainsOf ──
{
  const steps = fixtureSteps();
  const { chains, chainOf } = F.chainsOf(steps);
  check("chains: S1,S2,S3,S5 share a chain",
    chainOf["A-S1"] === chainOf["A-S2"] && chainOf["A-S2"] === chainOf["A-S3"] && chainOf["A-S3"] === chainOf["A-S5"], chainOf);
  check("chains: S4,S6 share a different chain",
    chainOf["A-S4"] === chainOf["A-S6"] && chainOf["A-S4"] !== chainOf["A-S1"], chainOf);
  check("chains: context-only dep does not merge (S7 singleton)",
    chainOf["A-S7"] !== chainOf["A-S1"] && chainOf["A-S7"] !== chainOf["A-S4"], chainOf);
  check("chains: 3 components", chains.length === 3, chains);
  const alpha = chains.find((c) => c.steps.indexOf("A-S1") !== -1).steps;
  check("chains: topological order (S1 before S2 before S3)",
    alpha.indexOf("A-S1") < alpha.indexOf("A-S2") && alpha.indexOf("A-S2") < alpha.indexOf("A-S3"), alpha);
}

// ── pruneSet (first-error semantics) ──
{
  const steps = fixtureSteps();
  const pruned = F.pruneSet(steps, ["A-S2"]);
  check("prune: sole-derivation descendant pruned (S3)", pruned.has("A-S3"), [...pruned]);
  check("prune: external descendant NOT pruned (S5 keeps own basis)", !pruned.has("A-S5"), [...pruned]);
  check("prune: other chain untouched (S4,S6)", !pruned.has("A-S4") && !pruned.has("A-S6"), [...pruned]);
  check("prune: broken step itself not in pruned set", !pruned.has("A-S2"), [...pruned]);
  // Mixed support: add S8 deriving from BOTH broken S2 and healthy S4 → kept.
  const raw8 = F.resolveDeps(F.normalizeSteps([{ selections: ["mix"], claim: "m", class: "logical",
    deps: [{ step: "A-S2", kind: "derivation" }, { step: "A-S4", kind: "derivation" }] }], "A", 7));
  // splice into a combined list with resolved labels (A-S8)
  const all = fixtureSteps();
  const s8 = { ...raw8[0], deps: [{ step: "A-S2", kind: "derivation" }, { step: "A-S4", kind: "derivation" }] };
  const pruned2 = F.pruneSet([...all, s8], ["A-S2"]);
  check("prune: partial healthy support → kept (S8)", !pruned2.has("A-S8"), [...pruned2]);
  // Transitive: S9 derives solely from pruned S3 → pruned too.
  const s9 = { label: "A-S9", doc: "A", selections: ["deep"], claim: "d", class: "logical",
    deps: [{ step: "A-S3", kind: "derivation" }], reason: null };
  const pruned3 = F.pruneSet([...all, s9], ["A-S2"]);
  check("prune: transitive through pruned ancestor (S9)", pruned3.has("A-S9"), [...pruned3]);
}

// ── validateDisproof ──
{
  const base = { verdict: "Contradicted", trueAlternative: "x = 5", existenceProof: null,
    evidence: { sources: [], premises: ["A-S1"], derivation: "from A-S1, 2+3=5" }, confidence: "certain" };
  check("disproof: logical upheld with premises+derivation",
    F.validateDisproof(base, "logical", { usedOnline: false, codeRuns: [] }).upheld === true);
  check("disproof: Inconclusive never fires (no dismissal either)",
    (() => { const r = F.validateDisproof({ ...base, verdict: "Inconclusive" }, "logical", {}); return !r.upheld && r.dismissReason === null; })());
  check("disproof: Supported never fires",
    F.validateDisproof({ ...base, verdict: "Supported" }, "logical", {}).upheld === false);
  check("disproof: confidence below certain → insufficient-confidence",
    F.validateDisproof({ ...base, confidence: "high" }, "logical", {}).dismissReason === "insufficient-confidence");
  check("disproof: no alternative and no existence proof → insufficient",
    F.validateDisproof({ ...base, trueAlternative: null }, "logical", {}).dismissReason === "insufficient-disproof");
  check("disproof: logical with :online trace → inadmissible-evidence",
    F.validateDisproof(base, "logical", { usedOnline: true, codeRuns: [] }).dismissReason === "inadmissible-evidence");
  check("disproof: logical citing web sources → inadmissible-evidence",
    F.validateDisproof({ ...base, evidence: { ...base.evidence, sources: [{ url: "https://x", quote: "q" }] } },
      "logical", {}).dismissReason === "inadmissible-evidence");
  check("disproof: external without sources → insufficient",
    F.validateDisproof(base, "external", {}).dismissReason === "insufficient-disproof");
  check("disproof: external with a source upheld",
    F.validateDisproof({ ...base, evidence: { sources: [{ url: "https://x", quote: "q" }], premises: [], derivation: "" } },
      "external", { usedOnline: true, codeRuns: [] }).upheld === true);
  check("disproof: computational needs code run or derivation",
    F.validateDisproof({ ...base, evidence: { sources: [], premises: [], derivation: "" } },
      "computational", { usedOnline: false, codeRuns: [] }).dismissReason === "insufficient-disproof" &&
    F.validateDisproof({ ...base, evidence: { sources: [], premises: [], derivation: "" } },
      "computational", { usedOnline: false, codeRuns: [{ code: "print(2+3)", stdout: "5" }] }).upheld === true);
  check("disproof: pairing rejects web, needs derivation",
    F.validateDisproof(base, "pairing", { usedOnline: false, codeRuns: [] }).upheld === true &&
    F.validateDisproof(base, "pairing", { usedOnline: true, codeRuns: [] }).dismissReason === "inadmissible-evidence");
  check("disproof: non-web pseudo-source (url:'prompt') admissible for pairing/logical",
    F.validateDisproof({ ...base, evidence: { ...base.evidence, sources: [{ url: "prompt", quote: "7 dollars" }] } },
      "pairing", { usedOnline: false, codeRuns: [] }).upheld === true &&
    F.validateDisproof({ ...base, evidence: { ...base.evidence, sources: [{ url: "prompt", quote: "x" }] } },
      "logical", { usedOnline: false, codeRuns: [] }).upheld === true);
  check("disproof: http source still inadmissible for pairing",
    F.validateDisproof({ ...base, evidence: { ...base.evidence, sources: [{ url: "https://x.com", quote: "q" }] } },
      "pairing", { usedOnline: false, codeRuns: [] }).dismissReason === "inadmissible-evidence");
}

// ── summarize + assembleFactcheckr ──
{
  const steps = fixtureSteps();
  const verdicts = { "A-S1": "no-error-found", "A-S2": "error", "A-S3": "not-checked",
    "A-S4": "no-error-found", "A-S5": "no-error-found", "A-S6": "no-error-found", "A-S7": "no-error-found" };
  for (const st of steps) st.verdict = verdicts[st.label];
  const out = F.assembleFactcheckr({
    documents: [{ label: "A", text: "…" }],
    stepsByDoc: { A: steps },
    model: "deepseek/deepseek-v4-flash",
  });
  check("assemble: format/version", out.format === "factcheckr" && out.version === 1);
  const d = out.summary.perDoc.A;
  check("summary: counts", d.steps === 7 && d.errors === 1 && d.notChecked === 1 && d.checked === 6, d);
  check("summary: chains counted", d.chains === 3 && d.chainsWithErrors === 1, d);
  check("summary: coverage in (0,1]", d.checkedCoverage > 0 && d.checkedCoverage <= 1, d);
  check("summary: not clean with an error", out.summary.clean === false);
  check("assemble: promptSteps null when absent", out.promptSteps === null && out.metadata.promptProvided === false);
  const clean = F.assembleFactcheckr({ documents: [{ label: "A", text: "x" }],
    stepsByDoc: { A: steps.map((s) => ({ ...s, verdict: "no-error-found" })) } });
  check("summary: clean when no errors", clean.summary.clean === true);
}

// ── prompt builders ──
{
  const sp = F.buildSpanPrompt("A", "CTX", "REMAINING", 8);
  check("span prompt: filled", sp.indexOf("{{") === -1 && sp.indexOf("REMAINING") !== -1 && sp.indexOf("cannot-be-disambiguated") !== -1);
  check("span prompt: ambiguity≠vagueness stated", /vagueness and generality are not ambiguity/i.test(sp));
  const steps = fixtureSteps();
  const dp = F.buildDetectPrompt("CTX", steps.filter((s) => s.class !== "uncheckable"));
  check("detect prompt: lists steps + empty-candidates norm", dp.indexOf("A-S1") !== -1 && /empty "candidates" array is the expected answer/i.test(dp));
  check("detect prompt: recompute discipline present", /RECOMPUTE DISCIPLINE/.test(dp) && /boundary/.test(dp));
  const vp = F.buildVerifyPrompt(steps[2], { summary: "s" }, "CTX");
  check("verify prompt: logical rubric forbids external evidence", /INADMISSIBLE/.test(vp) && vp.indexOf("{{") === -1);
  check("verify prompt: trueAlternative scope rule present",
    /SCOPE RULE/.test(vp) && /ONLY the exact sub-claim/.test(vp));
  const vpx = F.buildVerifyPrompt({ ...steps[2], class: "external" }, "s", "CTX");
  check("verify prompt: external rubric mentions sources", /reliable source/i.test(vpx));
  const pp = F.buildPairingIntroPrompt("A", "THE DOC TEXT", "THE PROMPT", ["att1"],
    [steps[4]], [steps[0], steps[1]]);
  check("pairing prompt: filled with doc text, prompt, attachments, step content",
    pp.indexOf("THE PROMPT") !== -1 && pp.indexOf("THE DOC TEXT") !== -1 && pp.indexOf("att1") !== -1 &&
    pp.indexOf("A-S5") !== -1 && pp.indexOf("premise one") !== -1 && pp.indexOf("{{") === -1, pp.slice(0, 200));
}

// ═══ Phase 2 — orchestration driver with a scripted stub model ═══
//
// Fixture document (one broken chain + one independent external claim):
//   s1 "Each CD costs $15 with a 40% discount."          internal premise
//   s2 "So the discounted price is $10."                  computational, deps s1 (PLANTED ERROR: $9)
//   s3 "Ten CDs therefore cost $100."                     logical, deps s2
//   s4 "The store opened in 1999."                        external, independent
const PrepPending = require("./public/prep-pending.js");
const DOC = "Each CD costs $15 with a 40% discount. So the discounted price is $10. Ten CDs therefore cost $100. The store opened in 1999.";

function spanResponse() {
  return JSON.stringify({ steps: [
    { selections: ["Each CD costs $15 with a 40% discount."], claim: "CD price $15, discount 40%", class: "internal", deps: [] },
    { selections: ["So the discounted price is $10."], claim: "discounted price is $10", class: "computational", deps: [{ step: "A-S1", kind: "derivation" }] },
    { selections: ["Ten CDs therefore cost $100."], claim: "ten CDs cost $100", class: "logical", deps: [{ step: "A-S2", kind: "derivation" }] },
    { selections: ["The store opened in 1999."], claim: "store opened 1999", class: "external", deps: [] },
  ], exhausted: true });
}

function makeStub(script) {
  const log = [];
  const fn = async (prompt, meta) => {
    log.push({ stage: meta.stage, step: meta.step || null, online: !!meta.online });
    return script(prompt, meta, log);
  };
  fn.log = log;
  return fn;
}

const CONTRADICTED_S2 = JSON.stringify({
  verdict: "Contradicted", trueAlternative: "the discounted price is $9",
  existenceProof: null,
  evidence: { sources: [], premises: ["A-S1"], derivation: "from A-S1: $15 * (1 - 0.40) = $9, not $10" },
  confidence: "certain", rationale: "…",
});

// ── promptless run: error found, shadow pruned, detect candidates on pruned steps never verified ──
(async () => {
  {
    const stub = makeStub((prompt, meta) => {
      if (meta.stage === "span") return spanResponse();
      if (meta.stage === "detect") return JSON.stringify({ candidates: [
        { step: "A-S2", summary: "wrong discount arithmetic", candidateTrueAlternative: "$9", resource: "derivation" },
        { step: "A-S3", summary: "depends on S2", candidateTrueAlternative: "$90", resource: "derivation" },
      ] });
      if (meta.stage === "verify" && meta.step === "A-S2") return CONTRADICTED_S2;
      return JSON.stringify({ verdict: "Inconclusive" });
    });
    const out = await F.runFactcheckr([DOC], stub, { PrepPending }, { model: "stub" });
    const v = Object.fromEntries(out.steps.map((s) => [s.label, s.verdict]));
    check("driver: planted error upheld (S2)", v["A-S2"] === "error", v);
    check("driver: shadow pruned (S3 not-checked, never verified)",
      v["A-S3"] === "not-checked" && !stub.log.some((l) => l.stage === "verify" && l.step === "A-S3"),
      { v, log: stub.log });
    check("driver: prune reason names the broken link",
      out.steps.find((s) => s.label === "A-S3").verdictReason === "downstream-of-broken-link:A-S2");
    check("driver: independent external unaffected (S4 no-error-found)", v["A-S4"] === "no-error-found", v);
    check("driver: premise clean (S1 no-error-found)", v["A-S1"] === "no-error-found", v);
    check("driver: verify ran exactly once", out.metadata.callCount.verify === 1, out.metadata.callCount);
    check("driver: verify was offline (promptless, non-external)",
      !stub.log.some((l) => l.stage === "verify" && l.online), stub.log);
    check("driver: summary counts errors/chains", out.summary.perDoc.A.errors === 1 && out.summary.perDoc.A.chainsWithErrors === 1, out.summary.perDoc.A);
    check("driver: dismissed nowhere, S3 candidate cancelled (no candidate record)",
      out.steps.find((s) => s.label === "A-S3").candidate === undefined);

    // compact errors-only view (options.output:"errors" at the API layer)
    const compact = F.compactErrors(out);
    check("compact: mode + single error entry",
      compact.mode === "errors" && compact.errors.length === 1 && compact.errors[0].label === "A-S2", compact.errors);
    check("compact: prunedDownstream counts the shadow",
      compact.errors[0].prunedDownstream === 1, compact.errors[0]);
    check("compact: disproof carried, summary/metadata carried",
      compact.errors[0].disproof.trueAlternative === "the discounted price is $9" &&
      compact.summary.errorsTotal === 1 && compact.metadata.callCount.verify === 1);
    check("compact: promptErrors null when no prompt", compact.promptErrors === null);
  }

  // ── dismissal path: verify says Contradicted but with inadmissible/insufficient disproof ──
  {
    const stub = makeStub((prompt, meta) => {
      if (meta.stage === "span") return spanResponse();
      if (meta.stage === "detect") return JSON.stringify({ candidates: [
        { step: "A-S2", summary: "wrong", candidateTrueAlternative: "$9", resource: "derivation" } ] });
      if (meta.stage === "verify") return JSON.stringify({
        verdict: "Contradicted", trueAlternative: "$9", evidence: { sources: [], premises: [], derivation: "" }, confidence: "certain" });
      return "{}";
    });
    const out = await F.runFactcheckr([DOC], stub, { PrepPending }, { model: "stub" });
    const s2 = out.steps.find((s) => s.label === "A-S2");
    check("driver: insufficient disproof → dismissed, NOT an error",
      s2.verdict === "no-error-found" && s2.candidate.dismissReason === "insufficient-disproof", s2);
    check("driver: dismissal leaves shadow unpruned (S3 checked-clean)",
      out.steps.find((s) => s.label === "A-S3").verdict === "no-error-found");
    check("driver: clean summary despite candidate", out.summary.clean === true);
  }

  // ── two-phase prompt-aware run ──
  //   Phase 1: S2 error breaks chain {S1,S2,S3}; external S4-candidate DEFERRED.
  //   S4 survives (own chain) → pairing round grounds it in the prompt and
  //   nominates it; pairing verify upholds → phase-2 error, offline.
  {
    const stub = makeStub((prompt, meta) => {
      if (meta.stage === "span" && meta.doc === "A") return spanResponse();
      if (meta.stage === "span") return JSON.stringify({ steps: [
        { selections: ["The store opened in 1998, remember."], claim: "prompt says store opened 1998", class: "internal", deps: [] },
      ], exhausted: true });
      if (meta.stage === "detect" && meta.doc === "A") return JSON.stringify({ candidates: [
        { step: "A-S2", summary: "wrong arithmetic", candidateTrueAlternative: "$9", resource: "derivation" },
        { step: "A-S4", summary: "opening year suspect", candidateTrueAlternative: "1998", resource: "web" },
      ] });
      if (meta.stage === "detect") return JSON.stringify({ candidates: [] });
      if (meta.stage === "verify" && meta.step === "A-S2") return CONTRADICTED_S2;
      if (meta.stage === "pairing") return JSON.stringify({
        grounding: [{ step: "A-S4", promptGrounded: true, where: "The store opened in 1998, remember." }],
        candidates: [{ step: "A-S4", summary: "prompt says 1998, response says 1999", candidateTrueAlternative: "1998", promptQuote: "opened in 1998" }],
      });
      if (meta.stage === "verify" && meta.step === "A-S4") return JSON.stringify({
        verdict: "Contradicted", trueAlternative: "the store opened in 1998 (per the prompt)",
        existenceProof: null,
        evidence: { sources: [], premises: [], derivation: "prompt states verbatim: 'The store opened in 1998, remember.' — response says 1999" },
        confidence: "certain" });
      return JSON.stringify({ verdict: "Inconclusive" });
    });
    const out = await F.runFactcheckr([DOC], stub, { PrepPending },
      { model: "stub", prompt: { text: "The store opened in 1998, remember. Compute the discounted CD price." } });
    const v = Object.fromEntries(out.steps.map((s) => [s.label, s.verdict]));
    check("two-phase: phase-1 error still lands (S2)", v["A-S2"] === "error", v);
    const s4 = out.steps.find((s) => s.label === "A-S4");
    check("two-phase: deferred external becomes phase-2 pairing error",
      s4.verdict === "error" && s4.phase === 2 && s4.promptGrounded === true, s4);
    check("two-phase: pairing verify was OFFLINE (no :online for pairing)",
      !stub.log.some((l) => l.stage === "verify" && l.step === "A-S4" && l.online), stub.log);
    check("two-phase: no phase-1 verify of the external (deferral honored)",
      stub.log.filter((l) => l.stage === "verify" && l.step === "A-S4").length === 1, stub.log);
    check("two-phase: prompt itself spanned and checked (promptSteps present, sweep totalizes)",
      Array.isArray(out.promptSteps) && out.promptSteps.length === 2 && out.promptSteps[0].label === "P-S1" &&
      out.promptSteps[1].swept === true, out.promptSteps);
    check("two-phase: metadata.promptProvided", out.metadata.promptProvided === true);
    check("two-phase: prompt echoed for self-contained save/load",
      out.prompt && out.prompt.text.indexOf("store opened in 1998") !== -1, out.prompt);
    check("two-phase: summary prompt rollup", out.summary.prompt && out.summary.prompt.steps === 2 && out.summary.prompt.errors === 0, out.summary);
  }

  // ── phase2-skipped: deferred external candidate stuck in a broken chain ──
  {
    const DOC2 = "Assume the rate is five percent. So the total fee comes out to fifty dollars. The rate was set in 2001.";
    const stub = makeStub((prompt, meta) => {
      if (meta.stage === "span" && meta.doc === "A") return JSON.stringify({ steps: [
        { selections: ["Assume the rate is five percent."], claim: "rate 5%", class: "internal", deps: [] },
        { selections: ["So the total fee comes out to fifty dollars."], claim: "fee $50", class: "computational", deps: [{ step: "A-S1", kind: "derivation" }] },
        { selections: ["The rate was set in 2001."], claim: "rate set 2001", class: "external", deps: [{ step: "A-S1", kind: "derivation" }] },
      ], exhausted: true });
      if (meta.stage === "span") return JSON.stringify({ steps: [], exhausted: true });
      if (meta.stage === "detect" && meta.doc === "A") return JSON.stringify({ candidates: [
        { step: "A-S2", summary: "fee wrong", candidateTrueAlternative: "$5", resource: "derivation" },
        { step: "A-S3", summary: "year suspect", candidateTrueAlternative: "2002", resource: "web" },
      ] });
      if (meta.stage === "detect") return JSON.stringify({ candidates: [] });
      if (meta.stage === "verify" && meta.step === "A-S2") return JSON.stringify({
        verdict: "Contradicted", trueAlternative: "$5", existenceProof: null,
        evidence: { sources: [], premises: ["A-S1"], derivation: "5% of $100 stated base = $5" }, confidence: "certain" });
      return JSON.stringify({ verdict: "Inconclusive" });
    });
    const out = await F.runFactcheckr([DOC2], stub, { PrepPending },
      { model: "stub", prompt: { text: "irrelevant prompt" }, checkPrompt: false });
    const s3 = out.steps.find((s) => s.label === "A-S3");
    check("phase2-skip: external candidate in broken chain → not-checked/phase2-skipped",
      s3.verdict === "not-checked" && s3.verdictReason === "phase2-skipped:chain-broken", s3);
    check("phase2-skip: external not pruned as derivation-shadow (distinct reason)",
      s3.verdictReason !== "downstream-of-broken-link:A-S2");
    check("phase2-skip: no pairing round fired (no surviving chains)",
      !stub.log.some((l) => l.stage === "pairing"), stub.log);
    check("phase2-skip: promptSteps null when checkPrompt false", out.promptSteps === null);
  }

  // ── Phase 5: recomputeAll (detect-by-execution) + tool-loop verify ──
  //
  // Detect MISSES the planted error (empty candidates); recomputeAll runs a
  // mechanical run_python recomputation of the un-nominated computational
  // step, finds the mismatch, nominates it, and tool-loop verify upholds with
  // harness-captured codeRuns as the (only) evidence — no written derivation.
  {
    const runCodeCalls = [];
    const runCode = async (code) => { runCodeCalls.push(code); return { ok: true, stdout: "9.0" }; };
    const toolCall = (id, code) => ({ id, name: "run_python", arguments: JSON.stringify({ code }) });
    const callModelTools = async (messages, meta) => {
      const hasToolMsg = messages.some((m) => m.role === "tool");
      if (meta.stage === "recompute") {
        if (!hasToolMsg) return { content: "", toolCalls: [toolCall("t1", "print(15*0.6)")],
          assistantMessage: { role: "assistant", content: "", tool_calls: [] } };
        return { content: JSON.stringify({ matches: false, stated: "$10", recomputed: "$9", note: "15*0.6=9" }), toolCalls: [] };
      }
      if (meta.stage === "verify") {
        if (!hasToolMsg) return { content: "", toolCalls: [toolCall("t2", "print(15*(1-0.40))")],
          assistantMessage: { role: "assistant", content: "", tool_calls: [] } };
        return { content: JSON.stringify({
          verdict: "Contradicted", trueAlternative: "$9", existenceProof: null,
          evidence: { sources: [], premises: [], derivation: "" },   // NO derivation — codeRuns must carry it
          confidence: "certain" }), toolCalls: [] };
      }
      return { content: "{}", toolCalls: [] };
    };
    const stub = makeStub((prompt, meta) => {
      if (meta.stage === "span") return spanResponse();
      if (meta.stage === "detect") return JSON.stringify({ candidates: [] }); // detect whiffs
      return "{}";
    });
    const out = await F.runFactcheckr([DOC], stub, { PrepPending, callModelTools, runCode },
      { model: "stub", recomputeAll: true });
    const s2 = out.steps.find((s) => s.label === "A-S2");
    check("recomputeAll: detect miss recovered by execution (S2 error)",
      s2.verdict === "error" && /recomputation mismatch/.test(s2.candidate.summary), s2);
    check("recomputeAll: harness codeRuns are the disproof evidence",
      s2.candidate.disproof.evidence.codeRuns.length === 1 &&
      s2.candidate.disproof.evidence.codeRuns[0].stdout === "9.0", s2.candidate.disproof);
    check("recomputeAll: shadow pruned off the recovered error (S3)",
      out.steps.find((s) => s.label === "A-S3").verdict === "not-checked");
    check("recomputeAll: matching/uninvolved steps untouched (S1, S4 clean)",
      out.steps.find((s) => s.label === "A-S1").verdict === "no-error-found" &&
      out.steps.find((s) => s.label === "A-S4").verdict === "no-error-found");
    check("recomputeAll: counters (1 recompute over the S2 miss, toolRuns=2)",
      out.metadata.callCount.recompute >= 1 && out.metadata.callCount.toolRuns === 2 &&
      runCodeCalls.length === 2, out.metadata.callCount);
  }

  // Tool-loop verify emits unparseable final → format-enforced retry rescues
  // the computed disproof (field bug: SciBench-41 solo run, both candidates
  // dismissed "unparseable" after 7 real tool executions).
  {
    let retried = false;
    const callModelTools = async (messages, meta) => {
      const hasToolMsg = messages.some((m) => m.role === "tool");
      const isRetry = /not valid JSON/.test(String(messages[messages.length - 1].content || ""));
      if (isRetry) {
        retried = true;
        return { content: JSON.stringify({ verdict: "Contradicted", trueAlternative: "$9", existenceProof: null,
          evidence: { sources: [], premises: [], derivation: "" }, confidence: "certain" }), toolCalls: [] };
      }
      if (!hasToolMsg) return { content: "", toolCalls: [{ id: "t1", name: "run_python", arguments: '{"code":"print(9)"}' }],
        assistantMessage: { role: "assistant", content: "" } };
      return { content: "So in conclusion the payment is wrong, as my execution showed.", toolCalls: [] }; // no JSON at all
    };
    const stub = makeStub((prompt, meta) => {
      if (meta.stage === "span") return spanResponse();
      if (meta.stage === "detect") return JSON.stringify({ candidates: [
        { step: "A-S2", summary: "wrong", candidateTrueAlternative: "$9", resource: "computation" } ] });
      return "{}";
    });
    const out = await F.runFactcheckr([DOC], stub, { PrepPending, callModelTools, runCode: async () => ({ ok: true, stdout: "9" }) },
      { model: "stub" });
    const s2 = out.steps.find((s) => s.label === "A-S2");
    check("json retry: unparseable tool-loop final rescued to error",
      retried && s2.verdict === "error" && s2.candidate.dismissReason === null, s2);
    check("json retry: harness codeRuns still attached",
      s2.candidate.disproof.evidence.codeRuns.length === 1, s2.candidate.disproof);
    check("json retry: retry counted as a verify call", out.metadata.callCount.verify === 2, out.metadata.callCount);
  }

  // recomputeAll: a matching recomputation nominates nothing (no verify).
  {
    const callModelTools = async (messages, meta) => {
      const hasToolMsg = messages.some((m) => m.role === "tool");
      if (meta.stage === "recompute") {
        if (!hasToolMsg) return { content: "", toolCalls: [{ id: "t1", name: "run_python", arguments: '{"code":"print(1)"}' }],
          assistantMessage: { role: "assistant", content: "" } };
        return { content: JSON.stringify({ matches: true, stated: "$10", recomputed: "$10", note: "ok" }), toolCalls: [] };
      }
      return { content: "{}", toolCalls: [] };
    };
    const stub = makeStub((prompt, meta) => {
      if (meta.stage === "span") return spanResponse();
      if (meta.stage === "detect") return JSON.stringify({ candidates: [] });
      return "{}";
    });
    const out = await F.runFactcheckr([DOC], stub, { PrepPending, callModelTools, runCode: async () => ({ ok: true, stdout: "1" }) },
      { model: "stub", recomputeAll: true });
    check("recomputeAll: matches:true → no candidate, no verify, clean",
      out.metadata.callCount.verify === 0 && out.summary.clean === true, out.metadata.callCount);
  }

  // ── Phase 4: SAFE escalation — Inconclusive external → hops → adjudication ──
  {
    const stub = makeStub((prompt, meta) => {
      if (meta.stage === "span") return spanResponse();
      if (meta.stage === "detect") return JSON.stringify({ candidates: [
        { step: "A-S4", summary: "opening year suspect", candidateTrueAlternative: "1998", resource: "web" } ] });
      if (meta.stage === "escalate") return JSON.stringify({
        question: "When did the store open?",
        finding: "Registry and press archive both give 1998.",
        sources: [{ url: "https://registry.example/store", quote: "opened 1998" }],
        settled: true });
      if (meta.stage === "verify" && /ACCUMULATED WEB FINDINGS/.test(prompt)) return JSON.stringify({
        verdict: "Contradicted", trueAlternative: "the store opened in 1998", existenceProof: null,
        evidence: { sources: [{ url: "https://registry.example/store", quote: "opened 1998" }], premises: [], derivation: "" },
        confidence: "certain" });
      if (meta.stage === "verify") return JSON.stringify({ verdict: "Inconclusive" });
      return "{}";
    });
    const out = await F.runFactcheckr([DOC], stub, { PrepPending }, { model: "stub" });
    const s4 = out.steps.find((s) => s.label === "A-S4");
    check("escalation: Inconclusive external adjudicated to error after hops",
      s4.verdict === "error" && s4.candidate.escalated === true, s4);
    check("escalation: hop counted, hop + initial verify were online",
      out.metadata.callCount.escalationHops === 1 &&
      stub.log.filter((l) => l.online).length === 2, out.metadata.callCount);
    check("escalation: adjudication was OFFLINE (findings only)",
      stub.log.filter((l) => l.stage === "verify" && l.step === "A-S4").every((l, i, a) => i === 0 ? l.online : !l.online),
      stub.log);
    check("escalation: unaffected steps stay clean", out.steps.find((s) => s.label === "A-S1").verdict === "no-error-found");
  }

  // escalation abstains: hops produce findings, adjudication stays Inconclusive → no error
  {
    const stub = makeStub((prompt, meta) => {
      if (meta.stage === "span") return spanResponse();
      if (meta.stage === "detect") return JSON.stringify({ candidates: [
        { step: "A-S4", summary: "year suspect", candidateTrueAlternative: "1998", resource: "web" } ] });
      if (meta.stage === "escalate") return JSON.stringify({ question: "q", finding: "sources conflict", sources: [], settled: false });
      return JSON.stringify({ verdict: "Inconclusive" });
    });
    const out = await F.runFactcheckr([DOC], stub, { PrepPending }, { model: "stub", maxEscalationHops: 2 });
    const s4 = out.steps.find((s) => s.label === "A-S4");
    check("escalation: adjudicated Inconclusive stays no-error-found (never fires)",
      s4.verdict === "no-error-found" && s4.candidate.escalated === true, s4);
    check("escalation: hop cap respected", out.metadata.callCount.escalationHops === 2, out.metadata.callCount);
  }

  // ── Phase 7: cross-doc seeding + verification ──
  {
    const vennrOut = { results: [
      { label: "O1", documents: ["A", "B"], title: "launch year",
        selections: { A: ["launched in 2019"], B: ["launched in 2021"] }, agreement: { score: -0.8 } },
      { label: "O2", documents: ["A", "B"], title: "mild difference",
        selections: { A: ["x"], B: ["y"] }, agreement: { score: -0.2 } },
      { label: "O3", documents: ["A", "B", "C"], title: "capacity",
        selections: { A: ["cap 100"], B: ["cap 100"], C: ["cap 40"] },
        agreement: { mostSimilar: { pair: ["A", "B"], score: 0.9 }, leastSimilar: { pair: ["A", "C"], score: -0.7 } } },
      { label: "U1", documents: ["A"], title: "unique", selections: { A: ["solo"] } },
    ] };
    const seeds = F.seedCrossDocFromVennr(vennrOut);
    check("crossdoc seeds: k2 below threshold seeds, mild does not, k3 uses leastSimilar pair",
      seeds.length === 2 && seeds[0].vennrItem === "O1" &&
      seeds[1].vennrItem === "O3" && seeds[1].docs.join(",") === "A,C", seeds);
    const stub = makeStub((prompt, meta) => {
      if (/launch year/.test(prompt)) return JSON.stringify({
        contradictory: true, confidence: "certain", inError: "B",
        derivation: "A: 'launched in 2019' vs B: 'launched in 2021' — same event, incompatible years.",
        rationale: "…" });
      return JSON.stringify({ contradictory: true, confidence: "high", inError: "mutual", derivation: "d" });
    });
    const counters = { verify: 0 };
    const crossDoc = await F.runCrossDoc(seeds, stub, {}, counters);
    check("crossdoc: certain contradiction upheld with side attribution",
      crossDoc[0].upheld === true && crossDoc[0].inError === "B" && /2019/.test(crossDoc[0].disproof.derivation), crossDoc[0]);
    check("crossdoc: high-but-not-certain dismissed (insufficient-confidence)",
      crossDoc[1].upheld === false && crossDoc[1].dismissReason === "insufficient-confidence", crossDoc[1]);
    check("crossdoc: verifies were offline", stub.log.every((l) => !l.online), stub.log);
    const out = F.assembleFactcheckr({
      documents: [{ label: "A", text: "a" }, { label: "B", text: "b" }, { label: "C", text: "c" }],
      stepsByDoc: { A: [], B: [], C: [] }, crossDoc, vennrFirst: true,
    });
    check("crossdoc: summary counts upheld findings, not clean",
      out.summary.crossDocFindings === 1 && out.summary.clean === false, out.summary);
    const compact = F.compactErrors(out);
    check("crossdoc: compact mode carries upheld findings only",
      compact.crossDoc.length === 1 && compact.crossDoc[0].vennrItem === "O1", compact.crossDoc);
  }

  // ── sweep: unspanned text becomes uncheckable remainder ──
  {
    const stub = makeStub((prompt, meta) => {
      if (meta.stage === "span") return JSON.stringify({ steps: [
        { selections: ["Each CD costs $15 with a 40% discount."], claim: "p", class: "internal", deps: [] },
      ], exhausted: true });
      if (meta.stage === "detect") return JSON.stringify({ candidates: [] });
      return "{}";
    });
    const out = await F.runFactcheckr([DOC], stub, { PrepPending }, { model: "stub" });
    const swept = out.steps.filter((s) => s.swept);
    check("sweep: leftover text swept as uncheckable/unspanned",
      swept.length >= 1 && swept.every((s) => s.verdict === "uncheckable" && s.verdictReason === "unspanned"), swept);
    const totalMass = out.steps.reduce((m, s) => m + F.stepMass(s), 0);
    check("sweep: partition total (mass covers whole doc)", totalMass >= DOC.length - 10, { totalMass, doc: DOC.length });
  }

  if (failures) { console.error(`\n${failures} factcheckr test(s) FAILED`); process.exit(1); }
  console.log("\nAll factcheckr-core tests passed.");
})().catch((e) => { console.error("FAIL  driver tests threw:", e); process.exit(1); });
