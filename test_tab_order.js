"use strict";
/* Tab order: the tab anyone used last comes first (tab-order.js, functions/tab-use.js). */
const assert = require("assert");
const fs = require("fs");
const { TABS, cleanOrder, moveToFront, orderFromReply } = require("./public/tab-order.js");
const { saveTabUse, handleTabUse } = require("./functions/tab-use.js");

const html = fs.readFileSync("./public/index.html", "utf8");
assert.deepStrictEqual([...html.matchAll(/id="mode-(\w+)"/g)].map((m) => m[1]).filter((t) => t !== "switcher"), TABS);

assert.deepStrictEqual(cleanOrder(undefined), TABS);
assert.deepStrictEqual(cleanOrder(["hilink", "nonsense", "hilink", null]), ["hilink", ...TABS.slice(0, -1)]);
assert.deepStrictEqual(moveToFront(null, "vennr").slice(0, 3), ["vennr", "contrastr", "questionr"]);
assert.deepStrictEqual(moveToFront(moveToFront(null, "vennr"), "cleanr").slice(0, 3), ["cleanr", "vennr", "contrastr"]);
assert.deepStrictEqual(moveToFront(null, "nonsense"), TABS);
assert.strictEqual(orderFromReply({ error: {} }), null);
assert.strictEqual(orderFromReply({ fields: { order: { arrayValue: { values: [{ stringValue: "dependr" }] } } } })[0], "dependr");

function fakeDb() {
  const db = { data: null, writes: 0, doc: (path) => path };
  db.runTransaction = (fn) => fn({
    get: async () => ({ exists: !!db.data, data: () => db.data }),
    set: (_ref, data) => { db.data = data; db.writes++; },
  });
  return db;
}
const call = async (db, method, body) => {
  const out = { code: 200 };
  const res = { status: (c) => { out.code = c; return res; }, json: (b) => { out.body = b; return res; } };
  await handleTabUse({ method, body }, res, () => db);
  return out;
};

(async () => {
  const db = fakeDb();
  assert.strictEqual(await saveTabUse(db, "vennr"), "saved");
  assert.strictEqual(await saveTabUse(db, "vennr"), "already first");
  assert.strictEqual(db.writes, 1);
  assert.strictEqual((await call(db, "POST", { tab: "cleanr" })).code, 200);
  assert.deepStrictEqual(db.data.order.slice(0, 2), ["cleanr", "vennr"]);
  assert.strictEqual((await call(db, "GET")).code, 405);
  for (const body of [undefined, {}, { tab: "x" }, { tab: ["vennr"] }]) {
    assert.strictEqual((await call(db, "POST", body)).code, 400);
  }
  assert.strictEqual(db.writes, 2);
  console.log("test_tab_order: ok");
})();
