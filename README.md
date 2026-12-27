# hilink

**Source snapshot** — a point-in-time copy of the working hilink codebase with
secrets and project-specific identifiers removed.

For an introduction: **[wecankeepit.org/hilink](https://wecankeepit.org/hilink)**

A hilink is a generalized hyperlink: it is bidirectional, and it connects any
subset of text in one document with any subset of text in another. The project
has grown from drawing those links into a set of ways to take documents apart
and compare them. Models quote and judge; ordinary code checks that every quote
is really in the text and that nothing was skipped.

This is not a maintained open-source project. There is no issue tracker, no PR
workflow, and no guarantee of updates.

## What it does

| Mode | Purpose |
|---|---|
| **hilink** | links between passages of two documents: nest, touch, or echo |
| **contrastr** | the contrasts between two documents that matter most |
| **vennr** | what 2–10 documents share, and what only one of them says |
| **questionr** | a tree of questions that divides up what the documents cover |
| **treemappr** | agreement and overlap drawn as a map, with one similarity score |
| **atomizr** | a document as its smallest complete statements, summarized in levels |
| **deheadr** | removes titles, headings and page numbers, keeps the prose |
| **cleanr** | a PDF as clean reading text, with notes, references and figures set aside |
| **factcheckr** | looks for claims it can disprove, and shows the disproof |
| **dependr** | an outline of which statements rest on which |
| **transformr** | how surprising each word is to a small model that runs in your browser |

Every tab opens on a finished example, so you can see what a mode makes before
you try it. Reset clears the example. The tab that anyone clicked or ran most
recently comes first. A switch in the header sets light, dark, or whatever your
device uses.

A further measure, **testr**, is available only as an API: it hides a passage and
tests how well the other documents predict it.

## What is in the repo

- **public/** — the web app. With an OpenRouter key, most modes call it straight from the browser. Without one, free models answer.
- **functions/** — the same engines as an HTTP API. A call from elsewhere brings its own OpenRouter key.
  `ai.js` decides who answers a visitor without a key: free models, or their own GitHub Copilot plan. See `vennr-api.md`, `treemappr-api.md` and `factcheckr-api.md`.
- **scripts/build-examples.js** — writes the examples in `public/examples/`, except transformr's,
  which is a real run of the model.
- **cleanr-extract/** — a small Cloud Run service that reads the layout of a PDF.
- **lighter/** — a Chrome extension that shows hilinks on any web page.
- **test_*.js** — tests that need no network and no key: `npm test`.

Files in `functions/` that start with "AUTO-SYNCED" are copies: edit the one in
`public/` and run `npm run sync`. Some comments point to planning notes that are
not in this snapshot.

## Run your own

You need Node.js 22, an OpenRouter account, the Firebase CLI, and a Firebase
project (the API needs the Blaze plan).

1. Put your project's name in `.firebaserc`, and replace `your-project-id` across the repo.
2. In `public/app.js`, fill in `YOUR_FIREBASE_API_KEY`, `YOUR_FIREBASE_APP_ID` and `YOUR_PROJECT_NUMBER`.
3. For cleanr, run `CLEANR_PROJECT=<your project> ./deploy.sh` in `cleanr-extract/`. That service
   accepts calls from anyone who has its address, and you pay for it.
4. Make the secret that seals visitors' sign-ins: `firebase functions:secrets:set VISITOR_SEAL`, any long random text.
5. Free AI comes from the Bloomwinnow named under `gateway` in `functions/wikiware.settings.js`. Name
   [one of your own](https://github.com/wecankeepit/bloomwinnow), or set `gateway: null`: visitors then need a key or an account.
   For GitHub Copilot, make an OAuth app at GitHub, put its id there and in `COPILOT` in `public/app.js`, and set `COPILOT_CLIENT_SECRET`.
6. `cd functions && npm install && cd ..`, then `npm run deploy`.

To load the extension, open `chrome://extensions`, turn on Developer Mode, choose
"Load unpacked" and select `lighter/`.

## License

[CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/)

Knowledge lives in relationship, not ownership.
