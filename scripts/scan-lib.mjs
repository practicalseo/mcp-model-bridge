// The rules shared by the secret scanner and the package verifier.
//
// Two kinds of check exist, and they are deliberately separate:
//
//   GENERIC rules (below) are part of the public repository. They run everywhere:
//   on a contributor's machine, in CI and on release archives. They recognise the
//   *shape* of a secret: API keys, bridge credentials, authenticated URLs,
//   account hostnames and personal paths.
//
//   OWNER-SPECIFIC terms are never part of the repository. Each maintainer keeps
//   their own list (their domain, Cloudflare subdomain, user name) in
//   .scan-denylist.local, which is git-ignored and excluded from archives. CI has
//   no such list, so CI can never catch them: run the scan locally before pushing.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const DENYLIST_FILE = ".scan-denylist.local";

const SKIP_DIRS = new Set(["node_modules", ".wrangler", ".git", ".bridge", "dist"]);
/** Not scanned for content: generated lock data, the licence text, and the denylist itself. */
const SKIP_CONTENT = new Set(["package-lock.json", "LICENSE", DENYLIST_FILE]);
const TEXT = /\.(ts|mts|js|mjs|json|jsonc|md|yml|yaml|toml|txt|example|vars|env|local)$|^\.[A-Za-z.]+$|^[A-Z]+$/;

export const RULES = [
  // A value that is plainly a fixture is allowed, but it must say so in the value itself.
  { name: "API key", pattern: /sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}/g, allow: (m) => /FAKE|OTHERKEY|test-/i.test(m) },
  { name: "authenticated URL (secret in path)", pattern: /\/mcp\/[A-Za-z0-9_-]{32,}/g, allow: () => false },
  { name: "64-character hex value (looks like a credential)", pattern: /\b[0-9a-f]{64}\b/g, allow: () => false },
  { name: "48-character hex value (looks like a credential)", pattern: /\b[0-9a-f]{48}\b/g, allow: () => false },
  { name: "workers.dev hostname with an account subdomain", pattern: /\b[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev\b/gi, allow: (m) => /<|your-|example|\byou\b/i.test(m) },
  { name: "Windows user path", pattern: /[A-Za-z]:\\+Users\\+[^\\\s"'`]+/g, allow: (m) => /<|you\b|username/i.test(m) },
  { name: "home directory path", pattern: /\/(?:home|Users)\/[a-z][a-z0-9._-]+\//g, allow: (m) => /\/(you|user|username)\//.test(m) },
  { name: "Bearer token", pattern: /Bearer\s+[A-Za-z0-9._~+/-]{24,}/g, allow: () => false },
  { name: "private key block", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g, allow: () => false },
];

/** Paths that must never be committed or shipped, whatever they contain. */
const FORBIDDEN = [
  { test: (f) => /(^|\/)\.dev\.vars(\.(?!example$)[^/]*)?$/.test(f), why: "local development credentials" },
  { test: (f) => /(^|\/)\.env(\.[^/]*)?$/.test(f), why: "environment file" },
  { test: (f) => /(^|\/)\.bridge\//.test(f), why: "deployment credentials and address" },
  { test: (f) => f.endsWith(DENYLIST_FILE), why: "the owner's private term list" },
  { test: (f) => /(^|\/)node_modules\//.test(f), why: "installed dependencies" },
  { test: (f) => /(^|\/)\.wrangler\//.test(f), why: "local Wrangler state" },
  { test: (f) => /(^|\/)\.git\//.test(f), why: "git internals" },
  { test: (f) => /\.log$/.test(f), why: "log file" },
  { test: (f) => /(^|\/)(credentials|secrets?)\.json$/i.test(f), why: "credentials file" },
  { test: (f) => /\.(pem|key|p12|pfx)$/i.test(f), why: "key material" },
];

export function forbiddenReason(file) {
  return FORBIDDEN.find((rule) => rule.test(file.replace(/\\/g, "/")))?.why ?? null;
}

/** Owner-specific terms, from the git-ignored list next to the working tree. Empty in CI. */
export function loadDenylist(root) {
  const file = path.join(root, DENYLIST_FILE);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
}

/** Every file under root, relative, skipping dependency and state folders. */
export function walk(root, { skipDirs = SKIP_DIRS } = {}) {
  const out = [];
  const visit = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.posix.join(dir, entry.name);
      if (entry.isDirectory()) { if (!skipDirs.has(entry.name)) visit(rel); }
      else out.push(rel);
    }
  };
  visit("");
  return out;
}

/** Files git tracks or would track in root, or null when root is not a git repository. */
export function gitFiles(root) {
  const git = spawnSync("git ls-files --cached --others --exclude-standard", { shell: true, cwd: root, encoding: "utf8" });
  return git.status === 0 && git.stdout.trim() ? git.stdout.trim().split(/\r?\n/) : null;
}

/**
 * Scans the given files. Returns findings as { file, line, rule }.
 * The matched text is never returned, so a scan cannot leak what it finds.
 */
export function scanFiles(root, files, { denylist = [], checkForbidden = false } = {}) {
  const findings = [];
  let scanned = 0;
  for (const file of files) {
    if (checkForbidden) {
      const why = forbiddenReason(file);
      if (why) findings.push({ file, line: 0, rule: `must not be included (${why})` });
    }
    const base = path.basename(file);
    if (SKIP_CONTENT.has(base) || !TEXT.test(base)) continue;
    let text;
    try { text = fs.readFileSync(path.join(root, file), "utf8"); } catch { continue; }
    scanned++;
    text.split(/\r?\n/).forEach((line, i) => {
      for (const rule of RULES) {
        for (const match of line.matchAll(rule.pattern)) {
          if (!rule.allow(match[0])) findings.push({ file, line: i + 1, rule: rule.name });
        }
      }
      const lower = line.toLowerCase();
      for (const term of denylist) {
        if (lower.includes(term.toLowerCase())) findings.push({ file, line: i + 1, rule: "owner-specific private term" });
      }
    });
  }
  return { findings, scanned };
}

export function printFindings(findings) {
  for (const f of findings) console.log(`  ${f.file}${f.line ? `:${f.line}` : ""}  ${f.rule}`);
}
