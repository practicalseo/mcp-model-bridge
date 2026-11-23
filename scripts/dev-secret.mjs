// Creates local development credentials in .dev.vars. Values are never printed.
//   npm run dev:secret              add whichever credentials are missing
//   npm run dev:secret -- --force   replace all of them
// Any other line in .dev.vars is kept.
import fs from "node:fs";
import { CREDENTIAL_NAMES, DEV_VARS, newCredential, parseEnvFile } from "./lib.mjs";

const force = process.argv.includes("--force");
const current = parseEnvFile(DEV_VARS);
const made = [];
for (const name of CREDENTIAL_NAMES) {
  if (force || !current[name]) {
    current[name] = newCredential();
    made.push(name);
  }
}
if (!made.length) {
  console.log(".dev.vars already has every credential; left unchanged. Use `npm run dev:secret -- --force` to replace them.");
} else {
  const body = Object.entries(current).map(([k, v]) => `${k}=${v}`).join("\n");
  fs.writeFileSync(DEV_VARS, `${body}\n`, { mode: 0o600 });
  console.log(`Wrote ${made.length} credential(s) to .dev.vars (values not shown).`);
}
