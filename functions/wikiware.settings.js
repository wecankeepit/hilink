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

  web: { agent: "hilink/1.0 (https://your-project-id.web.app)" },

  /* What the box at the foot of the page tells a model about the site. */
  box: {
    source: { repo: "wecankeepit/hilink", files: /^(public\/[\w.-]+\.(js|css|html)|functions\/[\w.-]+\.js|[\w.-]+-api\.md)$/ },
    about: `hilink takes documents apart and compares them with AI. Each tab of the header is one tool; the tabs stand in the order they were last used. \
hilink links passages of two documents. contrastr finds the contrasts between two documents that matter most. vennr shows what 2 to 10 documents share and what only one says. \
questionr divides what documents cover into a tree of questions. treemappr draws agreement and overlap as a map, with one similarity score. atomizr breaks a document into its smallest \
complete statements. deheadr, factcheckr, dependr and transformr work on single texts: read their code in public/app.js before you say how. cleanr turns a PDF into clean reading text.

Parts of the page: the header with the tabs, the light and dark switch and the button that says which AI answers; the document fields; under them a bar with the model, the settings \
and the button that starts the tool; below that the result. A new visit shows a finished example on each tab. Results can be saved to a file and loaded again.

The documents and results on the page belong to the visitor and are not in what you get: only the words on its buttons are. If a question is about their contents, say so. \
The code is at github.com/wecankeepit/hilink. Contact: ionoff.com@proton.me.`,
    look: "Colors are variables on :root, and on :root[data-theme=\"dark\"] for the dark look: --bg, --surface, --text, --text-secondary, --text-muted, --border, --accent. --font is the letters.",
  },
};
