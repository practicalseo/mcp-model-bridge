// Watches the deployed Worker's live log stream while you use it from a real
// client, and prints CPU and wall time for each request. A request is marked as
// a model-call attempt only when the Worker itself reported one; what was billed
// is for the provider's usage page to say. Credentials are never
// printed (Cloudflare redacts them, and this script redacts them again).
//   npm run watch            watch for 5 minutes
//   npm run watch -- 120     watch for 120 seconds
import { spawn } from "node:child_process";
import { ROOT, killTree, loadTarget, redact } from "./lib.mjs";
import { describeEvent, extractObjects, formatRow, isRequestEvent, summarize } from "./tail-lib.mjs";

const seconds = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 300);
const { base, all } = loadTarget(true);

console.log(`Watching ${new URL(base).host} for ${seconds} seconds. Use the bridge from your client now.`);
console.log("Each line is one request. Press Ctrl+C to stop early.\n");

const tail = spawn("npx wrangler tail --format json", { shell: true, cwd: ROOT });
const rows = [];
let buffer = "";
tail.stdout.on("data", (chunk) => {
  buffer += chunk;
  const { found, rest } = extractObjects(buffer);
  buffer = rest;
  for (const e of found) {
    if (!isRequestEvent(e)) continue;
    const row = describeEvent(e, (p) => redact(p, ...all));
    rows.push(row);
    console.log(formatRow(row));
  }
});

const finish = () => {
  killTree(tail);
  console.log(`\n${summarize(rows).join("\n")}`);
  process.exit(0);
};
process.on("SIGINT", finish);
setTimeout(finish, seconds * 1000);
