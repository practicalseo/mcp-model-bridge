// Scans the files that would be committed for secrets and personal details.
//   npm run scan             scan the working tree
//   npm run scan:selftest    prove the scanner catches planted credentials
//
// See scripts/scan-lib.mjs for the difference between the generic rules (run
// everywhere, including CI) and the owner-specific term list (local only).
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROOT } from "./lib.mjs";
import { DENYLIST_FILE, RULES, forbiddenReason, gitFiles, loadDenylist, printFindings, scanFiles, walk } from "./scan-lib.mjs";

if (process.argv.includes("--selftest")) {
  // Credentials are generated here, at run time, in a temporary folder. Nothing
  // resembling a secret is ever stored in the repository to make this test work.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scan-selftest-"));
  const hex = (n) => crypto.randomBytes(n).toString("hex");
  const planted = {
    "API key": `const k = "${["sk", "proj", hex(16)].join("-")}";`,
    "authenticated URL (secret in path)": `fetch("https://bridge.invalid/claude/mcp/${crypto.randomBytes(24).toString("base64url")}");`,
    "64-character hex value (looks like a credential)": `TOKEN=${hex(32)}`,
    "48-character hex value (looks like a credential)": `OLD=${hex(24)}`,
    "workers.dev hostname with an account subdomain": `url: https://${["my-bridge", "acme-team", "workers", "dev"].join(".")}`,
    "Windows user path": `cwd: ${["C:", "Users", "alice", "bridge"].join("\\")}`,
    "home directory path": `cwd: ${["", "home", "alice", "bridge", ""].join("/")}`,
    "Bearer token": `Authorization: ${"Bearer"} ${crypto.randomBytes(24).toString("base64url")}`,
    "private key block": ["-----BEGIN", "PRIVATE KEY-----"].join(" "),
  };
  try {
    fs.writeFileSync(path.join(dir, "clean.txt"), "const answer = 42;\nurl: https://your-worker.your-subdomain.workers.dev\n");
    const clean = scanFiles(dir, ["clean.txt"]);
    let ok = clean.findings.length === 0;
    console.log(`${ok ? "PASS" : "FAIL"}  a clean file produces no findings`);
    for (const rule of RULES) {
      fs.writeFileSync(path.join(dir, "planted.txt"), `${planted[rule.name] ?? ""}\n`);
      const caught = scanFiles(dir, ["planted.txt"]).findings.some((f) => f.rule === rule.name);
      console.log(`${caught ? "PASS" : "FAIL"}  detects a planted ${rule.name}`);
      ok &&= caught;
    }
    fs.writeFileSync(path.join(dir, "notes.txt"), "deployed for acme-internal\n");
    const term = scanFiles(dir, ["notes.txt"], { denylist: ["acme-internal"] }).findings.length === 1;
    console.log(`${term ? "PASS" : "FAIL"}  detects an owner-specific term when a list is supplied`);
    const forbidden = scanFiles(dir, [".dev.vars", ".bridge/credentials.json", DENYLIST_FILE, ".dev.vars.example"], { checkForbidden: true }).findings;
    const names = forbidden.map((f) => f.file).sort().join(",");
    const fOk = names === [".bridge/credentials.json", ".dev.vars", DENYLIST_FILE].sort().join(",");
    console.log(`${fOk ? "PASS" : "FAIL"}  flags forbidden files and allows .dev.vars.example`);
    ok = ok && term && fOk;
    console.log(ok ? "\nScanner self-test passed." : "\nScanner self-test FAILED.");
    process.exit(ok ? 0 : 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const tracked = gitFiles(ROOT);
// Outside git there is no ignore list to consult, so local-only files (your
// .dev.vars, the .bridge folder, the private term list) are left out the same way.
const files = tracked ?? walk(ROOT).filter((f) => !forbiddenReason(f));
const denylist = loadDenylist(ROOT);
// Inside git, anything tracked or about to be tracked must not be a forbidden file.
const { findings, scanned } = scanFiles(ROOT, files, { denylist, checkForbidden: tracked !== null });

console.log(`Scanned ${scanned} file(s) with ${RULES.length} generic rules (${tracked ? "git file list" : "directory walk"}).`);
console.log(
  denylist.length
    ? `Owner-specific list: ${denylist.length} private term(s) loaded from ${DENYLIST_FILE}.`
    : `Owner-specific list: none found (${DENYLIST_FILE}). Generic rules only, which is what CI runs.`
);
if (findings.length) {
  printFindings(findings);
  console.error(`\n${findings.length} finding(s). Fix them before committing.`);
  process.exit(1);
}
console.log("No secrets, private hostnames or local paths found.");
