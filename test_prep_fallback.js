"use strict";
// Tests for public/prep-fallback.js — the §3.2 id-injected fallback. The model
// is mocked, so the echo rebind / retry / drop logic is exercised offline
// (grounding-alignment-plan.md, Phase C gate).
const PF = require("./public/prep-fallback.js");
const PA = require("./public/prep-align.js");

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ok  ${name}`); return; }
  failures++;
  console.error(`FAIL  ${name}${detail !== undefined ? `\n      ${JSON.stringify(detail)}` : ""}`);
}
const done = (p) => p; // tests are async; run sequentially below

const QUESTIONS = ["What inquiries are made of the lamb?", "What revelations are made to the lamb?"];
const UNITS = [
  { id: "A:0", text: "Little Lamb who made thee" },
  { id: "A:8", text: "Little Lamb who made thee" },
];

// A mock model: returns whatever the script for the current call provides.
function scriptedModel(responses) {
  let n = 0;
  const calls = [];
  const fn = async (prompt) => { calls.push(prompt); const r = responses[Math.min(n, responses.length - 1)]; n++; return typeof r === "function" ? r(prompt) : r; };
  fn.calls = calls;
  return fn;
}

(async () => {
  // 1. Echo verification primitive.
  check("echoMatches: good echo passes", PF.echoMatches("Little Lamb who", "Little Lamb who made thee"));
  check("echoMatches: foreign echo fails", PF.echoMatches("the quarterly revenue figures", "Little Lamb who made thee") === false);
  check("echoMatches: empty echo fails", PF.echoMatches("", "anything here") === false);

  // 2. parseIdEcho tolerates fences / junk.
  check("parseIdEcho: parses fenced bindings",
    JSON.stringify(PF.parseIdEcho('```json\n{"bindings":[{"id":"A:0","q":1,"echo":"Little Lamb"}]}\n```'))
      === JSON.stringify([{ id: "A:0", q: 1, echo: "Little Lamb" }]));
  check("parseIdEcho: junk → null", PF.parseIdEcho("not json at all") === null);

  // 3. Clean run: valid bindings + good echoes → accepted, mapped to bucketKeys.
  {
    const model = scriptedModel(['{"bindings":[{"id":"A:0","q":1,"echo":"Little Lamb who"},{"id":"A:8","q":2,"echo":"Little Lamb who"}]}']);
    const r = await PF.idInjectedFallback({ questions: QUESTIONS, units: UNITS, bucketKeys: ["a", "b"], callModel: model });
    check("fallback: clean run binds all (one round)",
      r.rounds === 1 && r.dropped.length === 0 && r.bindings["A:0"] === "a" && r.bindings["A:8"] === "b", r);
  }

  // 4. Bad echo on one unit → that one retries; second round good → accepted.
  {
    const model = scriptedModel([
      '{"bindings":[{"id":"A:0","q":1,"echo":"Little Lamb who"},{"id":"A:8","q":2,"echo":"quarterly revenue analyst"}]}', // A:8 echo is foreign
      '{"bindings":[{"id":"A:8","q":2,"echo":"Little Lamb who"}]}',                                                       // retry good
    ]);
    const r = await PF.idInjectedFallback({ questions: QUESTIONS, units: UNITS, bucketKeys: ["a", "b"], callModel: model });
    check("fallback: bad echo retried then accepted",
      r.rounds === 2 && r.dropped.length === 0 && r.bindings["A:8"] === "b" && model.calls.length === 2, r);
    // The retry prompt must contain ONLY the still-pending unit.
    check("fallback: retry prompt is scoped to the pending unit",
      model.calls[1].includes("[A:8]") && !model.calls[1].includes("[A:0]"), model.calls[1].slice(0, 0));
  }

  // 5. Persistent bad echo → dropped (loud), never throws.
  {
    const model = scriptedModel(['{"bindings":[{"id":"A:0","q":1,"echo":"totally foreign words here"},{"id":"A:8","q":2,"echo":"more foreign words"}]}']);
    const r = await PF.idInjectedFallback({ questions: QUESTIONS, units: UNITS, bucketKeys: ["a", "b"], callModel: model });
    check("fallback: persistent bad echo dropped after retries",
      r.dropped.length === 2 && Object.keys(r.bindings).length === 0 && r.rounds === 2, r);
  }

  // 6. Unparseable model output → dropped, no throw.
  {
    const model = scriptedModel(["sorry I can't do that"]);
    const r = await PF.idInjectedFallback({ questions: QUESTIONS, units: UNITS, bucketKeys: ["a", "b"], callModel: model });
    check("fallback: unparseable response → all dropped, no throw",
      r.dropped.length === 2 && Object.keys(r.bindings).length === 0, r);
  }

  // 7. Out-of-range / missing q rejected.
  {
    const model = scriptedModel(['{"bindings":[{"id":"A:0","q":9,"echo":"Little Lamb who"},{"id":"A:8","echo":"Little Lamb who"}]}']);
    const r = await PF.idInjectedFallback({ questions: QUESTIONS, units: UNITS, bucketKeys: ["a", "b"], callModel: model });
    check("fallback: invalid q values dropped", r.dropped.length === 2, r);
  }

  // 8. Integration: the §3.1 matcher flags a conflict (resolved:false) → those
  // occurrences become the fallback's units → the model binds them by id+echo.
  // (Two near-identical units both quoted by both buckets: content can't place
  // it, so it escalates — exactly the synthetic case the gate expects.)
  {
    const inv = [
      { id: 0, text: "alpha beta gamma delta epsilon zeta one" },
      { id: 1, text: "alpha beta gamma delta epsilon zeta two" },
      { id: 2, text: "a distinct closing remark" },
    ];
    const m = PA.match(
      { a: ["alpha beta gamma delta epsilon zeta one"], b: ["alpha beta gamma delta epsilon zeta one"] },
      inv, { spanning: false });
    const unresolved = m.ambiguities.filter((x) => !x.resolved);
    check("integration: matcher flags the conflict for escalation",
      unresolved.length === 1 && JSON.stringify(unresolved[0].occurrences) === "[0]", m.ambiguities);
    const units = unresolved.flatMap((a) => a.occurrences.map((id) => ({ id: `A:${id}`, text: inv[id].text })));
    const model = scriptedModel(['{"bindings":[{"id":"A:0","q":2,"echo":"alpha beta gamma"}]}']);
    const fb = await PF.idInjectedFallback({ questions: QUESTIONS, units, bucketKeys: ["a", "b"], callModel: model });
    check("integration: fallback resolves the escalated unit by id+echo",
      fb.bindings["A:0"] === "b" && fb.dropped.length === 0, fb);
  }

  if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
  console.log("\nAll prep-fallback tests passed.");
})();
