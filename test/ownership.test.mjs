// Deployment ownership: a deploy must never silently replace a Worker that this
// folder does not provably own. These are pure-logic tests; no Cloudflare access.
import { describe, expect, it } from "vitest";
import {
  accountFingerprint,
  assessSavedState,
  candidateAccounts,
  freshInstallAction,
  isValidRecord,
  makeRecord,
  parseWhoami,
  pickFreshAccount,
} from "../scripts/ownership.mjs";

const NAME = "mcp-model-bridge";
const ACCOUNT_A = { id: "a".repeat(32), name: "Account A" };
const ACCOUNT_B = { id: "b".repeat(32), name: "Account B" };
const URL_A = `https://${NAME}.example-sub.workers.dev`;
const recordIn = (account, over = {}) => ({ ...makeRecord({ workerName: NAME, accountId: account.id, url: URL_A }), ...over });
const assess = (over) =>
  assessSavedState({ record: null, recordFound: false, legacyState: false, workerName: NAME, accounts: [ACCOUNT_A], envAccountId: "", ...over });

describe("deployment record", () => {
  it("stores a fingerprint, never the account ID", () => {
    const record = recordIn(ACCOUNT_A);
    expect(JSON.stringify(record)).not.toContain(ACCOUNT_A.id);
    expect(record.account).toMatch(/^[0-9a-f]{64}$/);
    expect(record.account).toBe(accountFingerprint(ACCOUNT_A.id));
    expect(isValidRecord(record)).toBe(true);
  });

  it("gives different accounts different fingerprints", () => {
    expect(accountFingerprint(ACCOUNT_A.id)).not.toBe(accountFingerprint(ACCOUNT_B.id));
  });

  it.each([
    ["null", null],
    ["a string", "x"],
    ["a wrong version", { ...recordIn(ACCOUNT_A), version: 2 }],
    ["a missing worker", { ...recordIn(ACCOUNT_A), worker: "" }],
    ["a raw account ID in place of the fingerprint", { ...recordIn(ACCOUNT_A), account: ACCOUNT_A.id }],
    ["a missing address", { ...recordIn(ACCOUNT_A), url: undefined }],
  ])("rejects %s as a record", (_label, value) => {
    expect(isValidRecord(value)).toBe(false);
  });
});

describe("saved state matches the current login", () => {
  it("is owned when the account and Worker both match", () => {
    expect(assess({ record: recordIn(ACCOUNT_A), recordFound: true })).toEqual({ status: "owned", accountId: ACCOUNT_A.id });
  });

  it("finds the right account when the login can reach several", () => {
    const result = assess({ record: recordIn(ACCOUNT_B), recordFound: true, accounts: [ACCOUNT_A, ACCOUNT_B] });
    expect(result).toEqual({ status: "owned", accountId: ACCOUNT_B.id });
  });

  it("is fresh when nothing has been saved", () => {
    expect(assess({})).toEqual({ status: "fresh" });
  });
});

describe("stale local state", () => {
  it("blocks an address saved without a record (state from an older version, or a copied folder)", () => {
    expect(assess({ legacyState: true })).toEqual({ status: "blocked", reason: "legacy-state" });
  });

  it("blocks a damaged record instead of treating the folder as new", () => {
    expect(assess({ record: null, recordFound: true })).toEqual({ status: "blocked", reason: "unreadable-record" });
    expect(assess({ record: { version: 1 }, recordFound: true })).toEqual({ status: "blocked", reason: "unreadable-record" });
  });

  it("blocks when the Worker name in the configuration has changed since the deploy", () => {
    const result = assess({ record: recordIn(ACCOUNT_A), recordFound: true, workerName: "renamed-bridge" });
    expect(result).toEqual({ status: "blocked", reason: "worker-changed" });
  });

  it.each([
    ["another Worker's address", "https://other-worker.example-sub.workers.dev"],
    ["a look-alike prefix", `https://${NAME}-old.example-sub.workers.dev`],
    ["a non-workers.dev host", `https://${NAME}.example.com`],
    ["not a URL", "nonsense"],
  ])("blocks when the saved address is %s", (_label, url) => {
    expect(assess({ record: recordIn(ACCOUNT_A, { url }), recordFound: true })).toEqual({ status: "blocked", reason: "address-mismatch" });
  });
});

describe("account changes", () => {
  it("blocks when the login now belongs to a different account", () => {
    const result = assess({ record: recordIn(ACCOUNT_A), recordFound: true, accounts: [ACCOUNT_B] });
    expect(result).toEqual({ status: "blocked", reason: "account-mismatch" });
  });

  it("blocks when the accounts could not be listed at all", () => {
    expect(assess({ record: recordIn(ACCOUNT_A), recordFound: true, accounts: [] })).toEqual({ status: "blocked", reason: "account-mismatch" });
  });

  it("blocks when CLOUDFLARE_ACCOUNT_ID points at another account, even though the login can reach the right one", () => {
    const result = assess({ record: recordIn(ACCOUNT_A), recordFound: true, accounts: [ACCOUNT_A, ACCOUNT_B], envAccountId: ACCOUNT_B.id });
    expect(result).toEqual({ status: "blocked", reason: "account-mismatch" });
  });

  it("is owned when CLOUDFLARE_ACCOUNT_ID names the recorded account and no list is available", () => {
    const result = assess({ record: recordIn(ACCOUNT_A), recordFound: true, accounts: [], envAccountId: ACCOUNT_A.id });
    expect(result).toEqual({ status: "owned", accountId: ACCOUNT_A.id });
  });
});

describe("same-named Workers in different accounts", () => {
  // The folder was set up in account A. Account B also has a Worker called
  // mcp-model-bridge. Being logged in to B must never count as owning B's Worker.
  const record = recordIn(ACCOUNT_A);

  it("does not treat account B's Worker as this folder's deployment", () => {
    const result = assess({ record, recordFound: true, accounts: [ACCOUNT_B] });
    expect(result.status).toBe("blocked");
    expect(result.reason).toBe("account-mismatch");
  });

  it("after an explicit fresh install, B's existing Worker still needs a person's decision", () => {
    expect(freshInstallAction({ existence: "yes" })).toBe("confirm");
    expect(freshInstallAction({ existence: "yes", replace: true })).toBe("confirm");
    expect(freshInstallAction({ existence: "yes", assumeYes: true })).toBe("stop");
    expect(freshInstallAction({ existence: "yes", assumeYes: true, replace: true })).toBe("deploy");
  });

  it("a record written for B does not unlock A", () => {
    expect(assess({ record: recordIn(ACCOUNT_B), recordFound: true, accounts: [ACCOUNT_A] }).status).toBe("blocked");
  });
});

describe("first-time install", () => {
  it("deploys without a question only when no Worker of that name exists", () => {
    expect(freshInstallAction({ existence: "no" })).toBe("deploy");
    expect(freshInstallAction({ existence: "no", assumeYes: true })).toBe("deploy");
  });

  it("asks before replacing an existing Worker, even with --replace", () => {
    expect(freshInstallAction({ existence: "yes" })).toBe("confirm");
    expect(freshInstallAction({ existence: "yes", replace: true })).toBe("confirm");
  });

  it("fails closed when the existence check gave no clear answer", () => {
    expect(freshInstallAction({ existence: "unknown" })).toBe("stop");
    expect(freshInstallAction({ existence: "unknown", assumeYes: true })).toBe("stop");
    expect(freshInstallAction({ existence: "unknown", replace: true })).toBe("confirm");
    expect(freshInstallAction({ existence: "unknown", assumeYes: true, replace: true })).toBe("deploy");
  });

  it("pins the only account, asks when there are several, and refuses when there are none", () => {
    expect(pickFreshAccount({ accounts: [ACCOUNT_A] })).toEqual({ status: "pinned", accountId: ACCOUNT_A.id });
    expect(pickFreshAccount({ accounts: [ACCOUNT_A, ACCOUNT_B] })).toEqual({ status: "choose", accounts: [ACCOUNT_A, ACCOUNT_B] });
    expect(pickFreshAccount({ accounts: [] })).toEqual({ status: "unknown" });
  });

  it("lets CLOUDFLARE_ACCOUNT_ID decide, as Wrangler does", () => {
    expect(pickFreshAccount({ accounts: [ACCOUNT_A, ACCOUNT_B], envAccountId: ACCOUNT_B.id })).toEqual({ status: "pinned", accountId: ACCOUNT_B.id });
    expect(candidateAccounts({ accounts: [], envAccountId: "c".repeat(32) })).toEqual([{ id: "c".repeat(32), name: "" }]);
  });
});

describe("reading `wrangler whoami --json`", () => {
  const json = JSON.stringify({ loggedIn: true, authType: "OAuth Token", email: "someone@example.com", accounts: [ACCOUNT_A, ACCOUNT_B], tokenPermissions: ["workers:write"] });

  it("reads the accounts", () => {
    expect(parseWhoami(json)).toEqual({ loggedIn: true, accounts: [ACCOUNT_A, ACCOUNT_B] });
  });

  it("ignores banner and warning lines around the JSON", () => {
    const noisy = `\n ⛅️ wrangler 4.166.0\n▲ [WARNING] Proxy environment variables detected. {not json}\n\n${json}\n`;
    expect(parseWhoami(noisy)).toEqual({ loggedIn: true, accounts: [ACCOUNT_A, ACCOUNT_B] });
  });

  it("reports a logged-out answer", () => {
    expect(parseWhoami('{"loggedIn":false}')).toEqual({ loggedIn: false, accounts: [] });
  });

  it("drops entries without an ID", () => {
    expect(parseWhoami(JSON.stringify({ loggedIn: true, accounts: [{ name: "no id" }, ACCOUNT_A, null] }))).toEqual({ loggedIn: true, accounts: [ACCOUNT_A] });
  });

  it.each([["empty output", ""], ["plain text", "You are logged in"], ["unrelated JSON", '{"ok":true}'], ["broken JSON", '{"loggedIn": tru']])(
    "returns null for %s",
    (_label, output) => {
      expect(parseWhoami(output)).toBeNull();
    }
  );
});
