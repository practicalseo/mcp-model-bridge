// The deployment steps shared by `setup`, `deploy` and `rotate`.
import fs from "node:fs";
import { CREDENTIALS_FILE, CREDENTIAL_NAMES, PROVIDERS, STATE_DIR, URL_FILE, confirm, fail, newCredential, prompt, readCredentials, redact, run, runLive, sleep, writeCredentials } from "./lib.mjs";

/** Stops with instructions unless Wrangler is logged in to a Cloudflare account. */
export function requireLogin() {
  const who = run("npx wrangler whoami");
  if (who.status !== 0 || /not authenticated/i.test(who.output)) {
    fail("You are not logged in to Cloudflare. Run `npx wrangler login`, approve it in the browser, then run this again.");
  }
}

/** The Worker name that `wrangler deploy` will use, read from wrangler.jsonc. */
export function workerName() {
  const match = /^\s*"name"\s*:\s*"([^"]+)"/m.exec(fs.readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
  if (!match) fail("Could not read the Worker name from wrangler.jsonc.");
  return match[1];
}

/**
 * Deploying replaces whatever Worker already has this name. Reports whether one
 * exists in the logged-in account: "yes", "no", or "unknown" if Cloudflare's
 * answer could not be understood.
 */
export function existingWorker(name) {
  const result = run(`npx wrangler deployments list --name ${name}`);
  if (result.status === 0) return "yes";
  if (/\b10007\b|does not exist|not found/i.test(result.output)) return "no";
  return "unknown";
}

/**
 * First-time setup must not silently replace a Worker this folder did not create.
 * Returns normally when it is safe to deploy; otherwise asks, or stops.
 */
export async function guardAgainstOverwrite({ assumeYes = false, replace = false } = {}) {
  if (fs.existsSync(URL_FILE)) return; // this folder deployed it before
  const name = workerName();
  const state = existingWorker(name);
  if (state === "no") return;
  const problem = state === "yes"
    ? `Your Cloudflare account already has a Worker named "${name}" that this folder did not create.\nDeploying would replace its code and its bridge credentials.`
    : `Could not check whether your Cloudflare account already has a Worker named "${name}".\nIf it does, deploying would replace its code and its bridge credentials.`;
  console.log(`\n${problem}`);
  if (replace) return console.log("Continuing because --replace was given.");
  if (assumeYes) fail("Stopped. Run setup again with --replace if you mean to replace it, or change \"name\" in wrangler.jsonc.");
  if (!(await confirm(state === "yes" ? "Replace that Worker?" : "Deploy anyway?"))) {
    console.log("Nothing was changed. To install alongside it, change \"name\" in wrangler.jsonc and run setup again.");
    process.exit(0);
  }
}

/** Makes sure every bridge credential exists locally. With replace=true, all of them are new. */
export function ensureCredentials({ replace = false } = {}) {
  const creds = replace ? {} : readCredentials();
  const made = [];
  for (const name of CREDENTIAL_NAMES) {
    if (!creds[name]) {
      creds[name] = newCredential();
      made.push(name);
    }
  }
  writeCredentials(creds);
  console.log(made.length ? `Generated ${made.length} bridge credential(s) (values not shown).` : "Bridge credentials already exist; kept as they are.");
  return creds;
}

/** Uploads the Worker code and records its address. Returns the base URL. */
export async function deployCode() {
  console.log("\nDeploying to Cloudflare...\n");
  const deploy = await runLive("npx wrangler deploy");
  if (deploy.status !== 0) fail("\nDeployment failed. Nothing further was changed.");
  const match = /https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/i.exec(deploy.output);
  if (!match) fail("\nDeployed, but the workers.dev address was not found in the output above.");
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(URL_FILE, `${match[0]}\n`);
  return match[0];
}

/** Sends the bridge credentials from the local file to Cloudflare's secret store. */
export function uploadCredentials(creds) {
  console.log("\nSetting the bridge credentials as Worker secrets...");
  const result = run(`npx wrangler secret bulk "${CREDENTIALS_FILE}"`);
  if (result.status !== 0) {
    console.error("Setting secrets failed:");
    fail(redact(result.output, ...Object.values(creds)));
  }
}

/**
 * Cloudflare rolls a change out over several seconds. Waits until every endpoint
 * has answered correctly many times in a row.
 */
export async function waitUntilLive(base, creds) {
  console.log("Waiting for the credentials to be live everywhere...");
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" };
  const probe = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const endpoints = [
    [`${base}/claude/mcp/${creds.CLAUDE_PATH_SECRET}`, {}],
    [`${base}/claude/mcp`, { authorization: `Bearer ${creds.CLAUDE_BEARER_TOKEN}` }],
    [`${base}/chatgpt/mcp/${creds.CHATGPT_PATH_SECRET}`, {}],
  ];
  let streak = 0;
  const deadline = Date.now() + 120_000;
  while (streak < 8 && Date.now() < deadline) {
    const statuses = await Promise.all(
      endpoints.map(([url, extra]) => fetch(url, { method: "POST", headers: { ...headers, ...extra }, body: probe }).then((r) => r.status, () => 0))
    );
    streak = statuses.every((s) => s === 200) ? streak + 1 : 0;
    await sleep(1500);
  }
  if (streak < 8) fail("The endpoints did not settle within two minutes. Run `npm run check` in a minute.");
}

/**
 * Asks for a provider's API key at a hidden prompt and stores it as a Worker
 * secret under the correct name. The key never appears on screen, in a command
 * line or in a file. Returns true if a key was set.
 */
export async function setProviderKey(providerId) {
  const provider = PROVIDERS[providerId];
  const key = await prompt(`Paste your ${provider.label} API key and press Enter (nothing will be shown): `, { hidden: true });
  if (!key) {
    console.log("No key entered. Skipped.");
    return false;
  }
  const looksRight = key.startsWith(provider.prefix) && !(providerId === "openai" && key.startsWith("sk-ant-"));
  if (!looksRight) {
    console.error(`That does not look like an ${provider.label} key (expected it to start with "${provider.prefix}"). Nothing was changed.`);
    return false;
  }
  // The key goes to wrangler on standard input, never as a command-line argument.
  const result = run(`npx wrangler secret put ${provider.secret}`, key);
  if (result.status !== 0) {
    console.error(`Setting ${provider.secret} failed:`);
    console.error(redact(result.output.trim(), key));
    return false;
  }
  console.log(`${provider.secret} is set (${key.length} characters, value not shown).`);
  return true;
}
