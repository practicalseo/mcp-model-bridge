// Verifies a release archive (or an unpacked folder) before it is shared.
// Fails if it contains secrets, local configuration, personal paths, the
// owner's private term list, dependencies or local state.
//   npm run verify-package -- path/to/archive.zip
//   npm run verify-package -- path/to/archive.tar.gz
//   npm run verify-package -- path/to/folder
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROOT } from "./lib.mjs";
import { RULES, loadDenylist, printFindings, scanFiles, walk } from "./scan-lib.mjs";

const target = process.argv[2];
if (!target || !fs.existsSync(target)) {
  console.error("Usage: npm run verify-package -- <archive.zip | archive.tar.gz | folder>");
  process.exit(1);
}

let dir = path.resolve(target);
let temp = null;
if (!fs.statSync(dir).isDirectory()) {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "verify-package-"));
  const archive = dir;
  const attempts = /\.zip$/i.test(archive)
    ? [`unzip -q "${archive}" -d "${temp}"`, `tar -xf "${archive}" -C "${temp}"`]
    : [`tar -xf "${archive}" -C "${temp}"`];
  const extracted = attempts.some((command) => spawnSync(command, { shell: true }).status === 0);
  if (!extracted) {
    fs.rmSync(temp, { recursive: true, force: true });
    console.error("Could not unpack the archive (needs `tar`, or `unzip` for .zip files).");
    process.exit(1);
  }
  dir = temp;
}

try {
  // Nothing is skipped here: an archive must not contain node_modules, .git or state folders at all.
  const files = walk(dir, { skipDirs: new Set() });
  // The owner's list is read from the working tree, never from the archive being checked.
  const denylist = loadDenylist(ROOT);
  const { findings, scanned } = scanFiles(dir, files, { denylist, checkForbidden: true });

  console.log(`Package: ${path.basename(target)}`);
  console.log(`${files.length} file(s) in the package; ${scanned} scanned with ${RULES.length} generic rules.`);
  console.log(denylist.length ? `Owner-specific list: ${denylist.length} private term(s) applied.` : "Owner-specific list: none available here; generic rules only.");
  if (findings.length) {
    printFindings(findings);
    console.error(`\nPackage verification FAILED: ${findings.length} finding(s). Do not share this archive.`);
    process.exit(1);
  }
  console.log("Package verification passed: no secrets, local configuration, personal paths or private lists.");
} finally {
  if (temp) fs.rmSync(temp, { recursive: true, force: true });
}
