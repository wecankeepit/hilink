/**
 * settings.js — finds the settings of the site this engine runs.
 *
 * The engine names nobody. Whose page it is, its addresses, the words and instructions about it, and what is
 * switched on all come from one file: the one WIKIWARE_SETTINGS names, else wikiware.settings.js beside this
 * folder, else the sample's. What the shared files read there:
 *
 *   site      { address: "https://kites.example", label: "kites.example", origins: [every address of the site], back: "/" where a sign-in returns to }
 *   marks     { ip, work, seal }: three short words of the site's own, mixed into its hashes; `work` is what the page's proof of work uses
 *   secrets   names of the environment variables that may hold the sealing words, a long random text; the first one found is used
 *   limits    optional: { address, all }, free turns a day for one visitor and for everybody (limits.js has the usual ones)
 *   gateway   optional: { web: { projectId, apiKey }, catalog }, where free models are asked and listed. Both are public. Without it there is no free AI.
 *             `origin` in it: the address this server gives there, when it isn't the site's own
 *   copilot   { clientId }: the site's app at GitHub, or "" for none
 *   web       { agent: "kites/1.0 (https://kites.example)" }: what the site calls itself when it looks something up
 *   story     optional: story.js
 *   box       for site.js, which says what goes in it
 */
const fs = require("fs");
const path = require("path");

const file = process.env.WIKIWARE_SETTINGS ? path.resolve(process.env.WIKIWARE_SETTINGS)
    : [path.join(__dirname, "..", "wikiware.settings.js"), path.join(__dirname, "sample", "settings.js")].find((f) => fs.existsSync(f));
if (!file) throw new Error("no settings: name a file in WIKIWARE_SETTINGS");

module.exports = require(file);
