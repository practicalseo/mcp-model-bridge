// Builds a release archive containing only the files that belong in the
// repository, then verifies it. The archive is never built from a raw copy of
// the working folder, so local credentials, state and the owner's private term
// list cannot end up in it.
//   npm run package
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT, fail } from "./lib.mjs";
import { forbiddenReason, gitFiles, walk } from "./scan-lib.mjs";

const { name, version } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const label = `${name}-${version}`;
const outDir = path.join(ROOT, "dist");
const stage = path.join(outDir, label);

// Inside git, ship exactly what git tracks or would track. Outside git, take the
// directory walk and drop everything on the forbidden list.
const source = gitFiles(ROOT) ?? walk(ROOT);
const files = source.filter((f) => !forbiddenReason(f) && !f.startsWith("dist/"));
const dropped = source.length - files.length;

fs.rmSync(outDir, { recursive: true, force: true });
for (const file of files) {
  const to = path.join(stage, file);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(path.join(ROOT, file), to);
}

const archive = path.join(outDir, `${label}.tar.gz`);
const tar = spawnSync(`tar -czf "${archive}" -C "${outDir}" "${label}"`, { shell: true, encoding: "utf8" });
if (tar.status !== 0) fail(`Could not create the archive (needs \`tar\`): ${tar.stderr}`);
fs.rmSync(stage, { recursive: true, force: true });

console.log(`Packaged ${files.length} file(s) into dist/${label}.tar.gz${dropped ? ` (${dropped} local file(s) left out)` : ""}.\n`);
const verify = spawnSync(`node scripts/verify-package.mjs "${archive}"`, { shell: true, cwd: ROOT, stdio: "inherit" });
if (verify.status !== 0) {
  fs.rmSync(archive, { force: true });
  fail("The archive was deleted because it failed verification.");
}
