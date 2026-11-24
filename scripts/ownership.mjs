// Decides whether this folder may deploy to the Worker it is about to touch.
//
// Deploying replaces whatever Worker has the configured name in the targeted
// Cloudflare account. Local state alone proves nothing: the folder may have been
// copied, the login may have changed, or another account may hold a Worker with
// the same name. So every successful deploy saves a small record of *which
// account* and *which Worker* it went to, and later runs compare against it.
//
// Everything here is a pure function with no I/O, so it can be tested directly.
// Nothing here returns or formats an account ID for display.
import crypto from "node:crypto";

export const RECORD_VERSION = 1;

/**
 * A one-way fingerprint of a Cloudflare account ID. The record stores this
 * instead of the ID, so the state file identifies an account only to someone
 * who can already list that account.
 */
export function accountFingerprint(accountId) {
  return crypto.createHash("sha256").update(`mcp-model-bridge/account/${accountId}`).digest("hex");
}

/**
 * Reads the output of `wrangler whoami --json`, ignoring any banner or warning
 * lines around the JSON. Returns { loggedIn, accounts: [{ id, name }] }, or null
 * if the output cannot be understood.
 */
export function parseWhoami(output) {
  const text = String(output ?? "");
  for (let start = text.indexOf("{"); start !== -1; start = text.indexOf("{", start + 1)) {
    const end = text.lastIndexOf("}");
    if (end <= start) break;
    let parsed;
    try {
      parsed = JSON.parse(text.slice(start, end + 1));
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || typeof parsed.loggedIn !== "boolean") continue;
    const accounts = Array.isArray(parsed.accounts)
      ? parsed.accounts
          .filter((a) => a && typeof a.id === "string" && a.id.length > 0)
          .map((a) => ({ id: a.id, name: typeof a.name === "string" ? a.name : "" }))
      : [];
    return { loggedIn: parsed.loggedIn, accounts };
  }
  return null;
}

/** Builds the record saved after a successful deploy. */
export function makeRecord({ workerName, accountId, url }) {
  return { version: RECORD_VERSION, worker: workerName, account: accountFingerprint(accountId), url };
}

/** True if a parsed record has every field in the expected form. */
export function isValidRecord(record) {
  return (
    !!record &&
    typeof record === "object" &&
    record.version === RECORD_VERSION &&
    typeof record.worker === "string" &&
    record.worker.length > 0 &&
    typeof record.account === "string" &&
    /^[0-9a-f]{64}$/.test(record.account) &&
    typeof record.url === "string"
  );
}

/**
 * The accounts a deploy could go to. An explicit CLOUDFLARE_ACCOUNT_ID wins,
 * exactly as it does inside Wrangler; otherwise it is every account the login
 * can see.
 */
export function candidateAccounts({ accounts = [], envAccountId = "" }) {
  if (envAccountId) {
    const known = accounts.find((a) => a.id === envAccountId);
    return [known ?? { id: envAccountId, name: "" }];
  }
  return accounts;
}

/**
 * Compares saved state with the current login and configuration.
 *
 *   record      parsed .bridge/deployment.json, or null if absent/unreadable
 *   recordFound whether that file exists at all
 *   legacyState whether an address was saved by a version that kept no record
 *   workerName  the name `wrangler deploy` will use now
 *   accounts, envAccountId  see candidateAccounts
 *
 * Returns one of:
 *   { status: "owned", accountId }   saved state matches; deploy to this account
 *   { status: "fresh" }              no saved deployment; first-time rules apply
 *   { status: "blocked", reason }    do not deploy; reason is one of
 *        "unreadable-record"   the record exists but is damaged
 *        "legacy-state"        an address is saved but nothing says whose it is
 *        "worker-changed"      the record is for a Worker with another name
 *        "address-mismatch"    the saved address is not that Worker's address
 *        "account-mismatch"    no reachable account matches the record
 */
export function assessSavedState({ record, recordFound, legacyState, workerName, accounts, envAccountId }) {
  if (!recordFound) return legacyState ? { status: "blocked", reason: "legacy-state" } : { status: "fresh" };
  if (!isValidRecord(record)) return { status: "blocked", reason: "unreadable-record" };
  if (record.worker !== workerName) return { status: "blocked", reason: "worker-changed" };
  let host = "";
  try {
    host = new URL(record.url).hostname.toLowerCase();
  } catch {
    return { status: "blocked", reason: "address-mismatch" };
  }
  if (!host.startsWith(`${workerName.toLowerCase()}.`) || !host.endsWith(".workers.dev")) {
    return { status: "blocked", reason: "address-mismatch" };
  }
  const match = candidateAccounts({ accounts, envAccountId }).find((a) => accountFingerprint(a.id) === record.account);
  if (!match) return { status: "blocked", reason: "account-mismatch" };
  return { status: "owned", accountId: match.id };
}

/**
 * Picks the account for a first-time install.
 *   { status: "pinned", accountId }   exactly one possibility
 *   { status: "choose", accounts }    several; a person has to pick
 *   { status: "unknown" }             none could be determined
 */
export function pickFreshAccount({ accounts = [], envAccountId = "" }) {
  const candidates = candidateAccounts({ accounts, envAccountId });
  if (candidates.length === 1) return { status: "pinned", accountId: candidates[0].id };
  if (candidates.length > 1) return { status: "choose", accounts: candidates };
  return { status: "unknown" };
}

/**
 * First-time install: what to do given whether a Worker of this name already
 * exists in the chosen account ("yes" | "no" | "unknown").
 *   "deploy"   go ahead
 *   "confirm"  ask the person, naming the consequence
 *   "stop"     refuse
 *
 * A Worker that exists, or might, is only ever replaced after a person agrees:
 * at the prompt, or with `--yes --replace` together when there is no prompt.
 * `--replace` alone still asks. If the check gave no clear answer and
 * `--replace` was not given, it stops.
 */
export function freshInstallAction({ existence, assumeYes = false, replace = false }) {
  if (existence === "no") return "deploy";
  if (assumeYes) return replace ? "deploy" : "stop";
  if (existence === "yes") return "confirm";
  return replace ? "confirm" : "stop";
}
