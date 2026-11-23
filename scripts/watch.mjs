// Watches the deployed Worker's live log stream while you use it from a real
// client, and prints CPU and wall time for each request. Credentials are never
// printed (Cloudflare redacts them, and this script redacts them again).
//   npm run watch            watch for 5 minutes
//   npm run watch -- 120     watch for 120 seconds
import { spawn } from "node:child_process";
import { ROOT, killTree, loadTarget, redact } from "./lib.mjs";

const seconds = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 300);
const { base, all } = loadTarget(true);

function extractObjects(text) {
  const found = [];
  let depth = 0, start = -1, inString = false, escaped = false, end = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"' && depth > 0) inString = true;
    else if (ch === "{") { if (depth === 0) start = i; depth++; }
    else if (ch === "}" && depth > 0) {
      depth--;
      if (depth === 0 && start >= 0) {
        try { found.push(JSON.parse(text.slice(start, i + 1))); } catch { /* not JSON */ }
        end = i + 1;
        start = -1;
      }
    }
  }
  return { found, rest: text.slice(end) };
}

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
    if (!e || typeof e !== "object" || !("outcome" in e)) continue;
    const request = e.event?.request;
    const path = request?.url ? redact(new URL(request.url).pathname, ...all) : "(no url)";
    const row = { time: new Date(e.eventTimestamp ?? Date.now()).toISOString().slice(11, 19), method: request?.method ?? "", path, outcome: e.outcome, cpu: e.cpuTime, wall: e.wallTime };
    rows.push(row);
    console.log(`${row.time}  ${row.method.padEnd(4)} ${row.path.padEnd(28)} ${String(row.outcome).padEnd(9)} cpu ${row.cpu ?? "?"} ms   wall ${row.wall ?? "?"} ms`);
  }
});

const finish = () => {
  killTree(tail);
  const cpu = rows.map((r) => r.cpu).filter((n) => typeof n === "number").sort((a, b) => a - b);
  console.log(`\n${rows.length} request(s) seen.`);
  if (cpu.length) {
    console.log(`CPU time: median ${cpu[Math.floor(cpu.length / 2)]} ms, max ${cpu[cpu.length - 1]} ms (free plan limit: 10 ms)`);
    // A model call is a completed request on a model endpoint that waited on the provider.
    const calls = rows.filter((r) => /^\/(claude|chatgpt)\/mcp/.test(r.path) && r.outcome === "ok" && typeof r.wall === "number" && r.wall > 500);
    for (const r of calls) console.log(`Likely model call: ${r.path}  cpu ${r.cpu} ms, wall ${r.wall} ms`);
    if (!calls.length) console.log("No model call was captured. The live stream only shows a sample of requests.");
  }
  process.exit(0);
};
process.on("SIGINT", finish);
setTimeout(finish, seconds * 1000);
