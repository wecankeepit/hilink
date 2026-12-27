/**
 * secret.js: the long random words this server seals and hashes with, from its environment and never from the code.
 * A site's settings may name the variables to look in (`secrets`), first found first used.
 */
const { secrets: NAMES = ["OPENROUTER_SEAL", "GEMINI_API_KEY"] } = require("./settings");

module.exports = () => NAMES.map((name) => process.env[name]).find(Boolean) || "";
