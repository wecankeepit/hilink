# hilink

Bidirectional, subset-to-subset document connections powered by LLMs.

A hilink is a generalized hyperlink: it is bidirectional and connects any
subset of text in one document with any subset of text in another document,
including discontinuous and full-document subsets. Each hilink is classified
by type (Nest, Touch, or Echo) and scored by marginal information value.

For project context and background, see
[wecankeepit.org/hilink](https://wecankeepit.org/hilink).

## Components

- **hilink.js** — Node.js engine that generates hilink tables using the
  Gemini API with iterative self-terminating generation
- **public/** — Web app (Firebase Hosting) that generates hilinks via
  OpenRouter, with inline text highlighting and interactive tooltips
- **lighter/** — Chrome extension that overlays hilink highlights on any
  web page using a side panel UI

## Prerequisites

- **Node.js 20+**
- **Gemini API key** (for the CLI engine)
- **OpenRouter account** (for the web app — no server-side key needed)
- **Firebase project** (optional, for Firestore persistence in the web app)

## Setup

1. Clone the repository:
   ```bash
   git clone https://github.com/wecankeepit/hilink.git
   cd hilink
   ```

2. Install dependencies:
   ```bash
   npm install
   ```

3. Configure environment:
   ```bash
   cp .env.example .env
   # Edit .env and add your Gemini API key
   ```

4. Run the CLI test:
   ```bash
   npm test
   ```

5. (Optional) Deploy the web app:
   ```bash
   # Update .firebaserc with your Firebase project ID
   # Update the FIREBASE_CONFIG block in public/app.js
   firebase deploy
   ```

6. (Optional) Load the Chrome extension:
   - Open `chrome://extensions`
   - Enable Developer Mode
   - Click "Load unpacked" and select the `lighter/` directory

## How it works

The engine sends two documents to an LLM with a structured prompt that asks
it to iteratively identify the single most valuable remaining connection.
Each connection is classified as:

- **Nest** — one selection semantically encompasses the other
- **Touch** — selections have semantic proximity (pull or push)
- **Echo** — selections relate in form more than meaning

Generation terminates when the model signals exhaustion, the score drops
below threshold, or a safety cap is reached. The number of hilinks produced
is itself a relatedness metric.

## Legal / Copyright

This snapshot is released under
[CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/).

Knowledge lives in relationship, not ownership.
