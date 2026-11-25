// Guided first-time setup: deploys the bridge to your Cloudflare account and
// configures it. You never edit a source file, and no credential is printed.
//   npm run setup
//   npm run setup -- --yes       skip the confirmation question
//   npm run setup -- --replace   install afresh in the current account (still asks before replacing a Worker;
//                                add --yes to skip that question)
import { PROVIDERS, confirm, run } from "./lib.mjs";
import { deployCode, ensureCredentials, guardAgainstOverwrite, requireLogin, setProviderKey, uploadCredentials, waitUntilLive } from "./deploy-lib.mjs";

console.log(`
This sets up the bridge on your own Cloudflare account (the free Workers plan is enough).

  COST WARNING
  The bridge itself is free to run, but every ask_chatgpt and ask_claude call is
  billed to your own OpenAI or Anthropic API account. The bridge limits each call
  (output tokens, prompt size) and slows runaway use (about 5 model calls a minute
  per assistant), but it has NO overall spending cap. Set a spend limit on each API
  key with your provider before you connect any assistant.
`);

const accounts = requireLogin();
const assumeYes = process.argv.includes("--yes");
const accountId = await guardAgainstOverwrite(accounts, { assumeYes, replace: process.argv.includes("--replace") });
if (!assumeYes && !(await confirm("Deploy the bridge to your Cloudflare account now?"))) {
  console.log("Nothing was changed.");
  process.exit(0);
}

const creds = ensureCredentials();
const base = await deployCode(accountId);
uploadCredentials(creds);
await waitUntilLive(base, creds);
console.log(`\nThe bridge is live at ${base}`);

console.log(`
Next, the model API keys. Each key switches on one direction of the bridge:
  OpenAI key     -> Claude can use ask_chatgpt    (${PROVIDERS.openai.keysUrl})
  Anthropic key  -> ChatGPT can use ask_claude    (${PROVIDERS.anthropic.keysUrl})
You can skip either one now and add it later with \`npm run set-key\`.
`);
let anyKey = false;
for (const id of ["openai", "anthropic"]) {
  if (await confirm(`Set your ${PROVIDERS[id].label} API key now?`)) anyKey = (await setProviderKey(id)) || anyKey;
}
if (anyKey) console.log("\nCloudflare takes up to a minute to roll a new key out everywhere.");

console.log("\nRunning the connection check (free: it never calls a model)...\n");
const check = run("node scripts/check.mjs --deployed");
// Passing lines are left out to keep this short; failures, skips and the totals are shown.
console.log(check.output.split(/\r?\n/).filter((l) => !l.startsWith("PASS")).join("\n").trim());
if (check.status !== 0) console.log("\nRun `npm run check` to see every line.");

console.log(`
Setup finished. Connect your assistants:
  npm run connect -- claude-code    registers the bridge in Claude Code
  npm run connect -- claude-ai      copies the connector URL for claude.ai to your clipboard
  npm run connect -- chatgpt        copies the connector URL for ChatGPT to your clipboard
See the README for where to paste each URL.
`);
process.exit(check.status);
