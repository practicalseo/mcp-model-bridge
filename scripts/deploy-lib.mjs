// The deployment steps shared by `setup`, `deploy` and `rotate`.
import fs from "node:fs";
import path from "node:path";
import { CREDENTIALS_FILE, CREDENTIAL_NAMES, PROVIDERS, RECORD_FILE, STATE_DIR, URL_FILE, confirm, fail, newCredential, prompt, readCredentials, redact, run, runLive, sleep, writeCredentials } from "./lib.mjs";
import { assessSavedState, freshInstallAction, makeRecord, parseWhoami, pickFreshAccount } from "./ownership.mjs";

/**
 * Asks Wrangler who is logged in. Stops with instructions if nobody is.
 * Returns the accounts this login can reach; the list is empty if Wrangler's
 * answer could not be read.
 */
export function requireLogin() {
  const who = run("npx wrangler whoami --json");
  const parsed = parseWhoami(who.output);
  if (parsed?.loggedIn === false || (!parsed && (who.status !== 0 || /not authenticated/i.test(who.output)))) {
    fail("You are not logged in to Cloudflare. Run `npx wrangler login`, approve it in the browser, then run this again.");
  }
  return parsed?.accounts ?? [];
}

/** The Worker name that `wrangler deploy` will use, read from wrangler.jsonc. */
export function workerName() {
  const match = /^\s*"name"\s*:\s*"([^"]+)"/m.exec(fs.readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
  if (!match) fail("Could not read the Worker name from wrangler.jsonc.");
  return match[1];
}

/** Reads the saved deployment record. `found` says whether the file exists at all. */
function readRecord() {
  if (!fs.existsSync(RECORD_FILE)) return { found: false, record: null };
  try {
    return { found: true, record: JSON.parse(fs.readFileSync(RECORD_FILE, "utf8")) };
  } catch {
    return { found: true, record: null };
  }
}

/** Every later Wrangler command in this run goes to this account and no other. */
function pinAccount(accountId) {
  process.env.CLOUDFLARE_ACCOUNT_ID = accountId;
  return accountId;
}

const BLOCKED = {
  "unreadable-record": "The saved deployment record in the .bridge folder is damaged, so it is unclear which Cloudflare account this folder belongs to.",
  "legacy-state": "This folder has a saved Worker address but no record of which Cloudflare account it was deployed to.",
  "worker-changed": "This folder's saved deployment is for a Worker with a different name from the one in wrangler.jsonc.",
  "address-mismatch": "This folder's saved Worker address does not belong to the Worker named in wrangler.jsonc.",
  "account-mismatch": "This folder's saved deployment belongs to a different Cloudflare account from the one you are logged in to.",
};

/** Compares the saved state with the current login. See ownership.mjs. */
function assess(accounts) {
  const { found, record } = readRecord();
  return assessSavedState({
    record,
    recordFound: found,
    legacyState: fs.existsSync(URL_FILE),
    workerName: workerName(),
    accounts,
    envAccountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? "",
  });
}

/**
 * For `deploy`, `rotate` and `set-key`: these act on a deployment this folder
 * already made, so they refuse unless the saved record matches the current
 * Cloudflare account and Worker name. Returns the account ID to record.
 */
export function requireOwnedDeployment(accounts) {
  const state = assess(accounts);
  if (state.status === "owned") return pinAccount(state.accountId);
  if (state.status === "fresh") fail("No deployment found. Run `npm run setup` first.");
  fail(`${BLOCKED[state.reason]}\nNothing was changed. Log in to the account this folder was set up with (\`npx wrangler login\`), or run \`npm run setup\` for what to do next.`);
}

/** Whether a Worker of this name exists in the pinned account: "yes", "no" or "unknown". */
function existingWorker(name) {
  const result = run(`npx wrangler deployments list --name ${name}`);
  if (result.status === 0) return "yes";
  if (/\b10007\b|does not exist on your account/i.test(result.output)) return "no";
  return "unknown";
}

/** Several accounts are reachable: a person picks one by name. No account ID is shown. */
async function chooseAccount(accounts) {
  console.log("\nYour Cloudflare login can reach more than one account:");
  accounts.forEach((a, i) => console.log(`  ${i + 1}. ${a.name || "(unnamed account)"}`));
  const answer = Number((await prompt(`Which one should the bridge be installed in? (1-${accounts.length}): `)).trim());
  if (!Number.isInteger(answer) || answer < 1 || answer > accounts.length) fail("No account chosen. Nothing was changed.");
  return accounts[answer - 1].id;
}

/**
 * For `setup`. Decides which Cloudflare account to deploy to and whether it is
 * safe, and never lets a deploy silently replace a Worker this folder does not
 * provably own. Returns the account ID to record after a successful deploy.
 */
export async function guardAgainstOverwrite(accounts, { assumeYes = false, replace = false } = {}) {
  const name = workerName();
  const state = assess(accounts);
  if (state.status === "owned") return pinAccount(state.accountId);

  if (state.status === "blocked") {
    console.log(`\n${BLOCKED[state.reason]}`);
    if (!replace) {
      fail(
        "Stopped, and nothing was changed. Deploying could replace a Worker that this folder did not create.\n" +
          "  - If you changed Cloudflare accounts, log back in to the original one with `npx wrangler login`.\n" +
          "  - To install afresh in the current account instead, run `npm run setup -- --replace`. That makes new\n" +
          "    bridge credentials and replaces any Worker of this name there. The other installation is not touched,\n" +
          "    and its saved state is kept aside in the .bridge folder."
      );
    }
    console.log("Continuing as a new installation because --replace was given.");
  }

  const pick = pickFreshAccount({ accounts, envAccountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? "" });
  if (pick.status === "unknown") {
    fail("Could not tell which Cloudflare account you are logged in to, so it is not safe to deploy.\nSet the CLOUDFLARE_ACCOUNT_ID environment variable to your account ID and run this again.");
  }
  if (pick.status === "choose" && assumeYes) {
    fail("Your Cloudflare login can reach more than one account. Run setup without --yes to choose one, or set CLOUDFLARE_ACCOUNT_ID.");
  }
  const accountId = pinAccount(pick.status === "choose" ? await chooseAccount(pick.accounts) : pick.accountId);

  const existence = existingWorker(name);
  const action = freshInstallAction({ existence, assumeYes, replace });
  if (existence !== "no") {
    console.log(
      existence === "yes"
        ? `\nThat Cloudflare account already has a Worker named "${name}" that this folder did not create.\nDeploying would replace its code and its bridge credentials.`
        : `\nCould not check whether that Cloudflare account already has a Worker named "${name}".\nIf it does, deploying would replace its code and its bridge credentials.`
    );
  }
  if (action === "stop") {
    fail(`Stopped, and nothing was changed. Run \`npm run setup -- --replace\` if you mean to replace it${assumeYes ? " (with --yes as well, to skip the question)" : ""}, or change "name" in wrangler.jsonc to install alongside it.`);
  }
  if (action === "confirm" && !(await confirm(existence === "yes" ? "Replace that Worker?" : "Deploy anyway?"))) {
    console.log(`Nothing was changed. To install alongside it, change "name" in wrangler.jsonc and run setup again.`);
    process.exit(0);
  }
  if (existence !== "no" && assumeYes) console.log("Continuing because --yes and --replace were both given.");
  // A new installation starts from a clean slate: stale state must not be reused.
  // The old files are kept aside, since they may still be the only copy of the
  // credentials for an installation in another account.
  if (state.status === "blocked") {
    const aside = path.join(STATE_DIR, `previous-${Date.now()}`);
    fs.mkdirSync(aside, { recursive: true });
    for (const file of [RECORD_FILE, URL_FILE, CREDENTIALS_FILE]) {
      if (fs.existsSync(file)) fs.renameSync(file, path.join(aside, path.basename(file)));
    }
    console.log("The previous saved state was moved to a `previous-...` folder inside .bridge.");
  }
  return accountId;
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

/**
 * Uploads the Worker code, then records its address together with which account
 * and Worker it went to. Returns the base URL.
 */
export async function deployCode(accountId) {
  console.log("\nDeploying to Cloudflare...\n");
  const deploy = await runLive("npx wrangler deploy");
  if (deploy.status !== 0) fail("\nDeployment failed. Nothing further was changed.");
  const match = /https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/i.exec(deploy.output);
  if (!match) fail("\nDeployed, but the workers.dev address was not found in the output above.");
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(URL_FILE, `${match[0]}\n`);
  fs.writeFileSync(RECORD_FILE, `${JSON.stringify(makeRecord({ workerName: workerName(), accountId, url: match[0] }), null, 2)}\n`);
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
