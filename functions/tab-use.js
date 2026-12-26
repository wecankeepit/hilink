/**
 * Remembers which tab was used last (see tab-order.js). POST {"tab": "vennr"}.
 * Nothing about the visitor is kept, only the resulting order.
 */
const TabOrder = require("./tab-order");

/** Returns "saved" or "already first". */
async function saveTabUse(db, tab) {
  const ref = db.doc("site/tabs");
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const order = snap.exists ? snap.data().order : null;
    if (Array.isArray(order) && order[0] === tab) return "already first";
    tx.set(ref, { order: TabOrder.moveToFront(order, tab) });
    return "saved";
  });
}

async function handleTabUse(req, res, getDb) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed. Use POST." });
  const tab = req.body && req.body.tab;
  if (!TabOrder.TABS.includes(tab)) return res.status(400).json({ error: "Unknown tab" });
  return res.json({ result: await saveTabUse(getDb(), tab) });
}

module.exports = { saveTabUse, handleTabUse };
