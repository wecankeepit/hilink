/** What the shared wikiware files (wikiware/, public/wikiware/) need to know about this site. */
const ADDRESS = "https://your-project-id.web.app";

module.exports = {
  site: {
    address: ADDRESS,
    label: "your-project-id.web.app",
    origins: [ADDRESS, "https://www.your-project-id.web.app", "https://your-project-id.web.app", "https://your-project-id.firebaseapp.com"],
    back: "/",
  },

  /* Marks that go into hashes and seals. Changing one signs visitors out or starts their day's count again. */
  marks: { ip: "hilinkip", work: "hilink", seal: "hilink" },
  secrets: ["VISITOR_SEAL"],

  /* For free AI only, counted per request to a model: one run of a tool makes from one to a few dozen. */
  limits: { address: 60, all: 300 },

  /* The gateway to free models. It is asked from the server, so that the page doesn't name it. This is its public web
     configuration, not a secret. */
  gateway: {
    web: { projectId: "bloomwinnow", apiKey: "YOUR_BLOOMWINNOW_FIREBASE_API_KEY" },
    catalog: "https://firestore.googleapis.com/v1/projects/bloomwinnow/databases/(default)/documents/system/catalog?mask.fieldPaths=models",
  },

  /* A visitor's own GitHub Copilot plan: the id of this site's OAuth app, which is public; COPILOT in public/app.js holds the
     same one. Without an id the window says "Coming soon". */
  copilot: { clientId: "" },
};
