// Measures your deployed Worker and checks what Cloudflare's live log stream shows.
//   npm run measure
// It listens to `wrangler tail`, sends a batch of free ping requests through both
// authentication methods, then reports CPU time and whether either credential
// appeared anywhere in the stream. Credentials are never printed.
import { spawn } from "node:child_process";
import { ROOT, killTree, loadTarget, newCredential } from "./lib.mjs";

const ROUNDS = 15;
const { base, creds } = loadTarget(true);
const secret = creds.CLAUDE_PATH_SECRET;
const token = creds.CLAUDE_BEARER_TOKEN;
const JSON_HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" };
const body = (method, params) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log(`Target: ${new URL(base).host}`);
console.log("Opening the live log stream (wrangler tail)...");
const tail = spawn("npx wrangler tail --format json", { shell: true, cwd: ROOT });
let raw = "";
tail.stdout.on("data", (d) => { raw += d; });
tail.stderr.on("data", (d) => { raw += d; });
await sleep(12000);

console.log(`Sending ${ROUNDS} rounds of free requests (initialize, tools/list, ping, one rejected; no model calls)...`);
const latencies = [];
let errors = 0;
for (let i = 0; i < ROUNDS; i++) {
  const requests = [
    [`${base}/claude/mcp/${secret}`, {}, body("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "measure", version: "0" } })],
    [`${base}/claude/mcp/${secret}`, {}, body("tools/list")],
    [`${base}/claude/mcp/${secret}`, {}, body("tools/call", { name: "ping", arguments: {} })],
    [`${base}/claude/mcp`, { authorization: `Bearer ${token}` }, body("tools/call", { name: "ping", arguments: {} })],
    [`${base}/claude/mcp/${newCredential()}`, {}, body("tools/list")],
    [`${base}/chatgpt/mcp/${creds.CHATGPT_PATH_SECRET}`, {}, body("tools/list")],
  ];
  for (const [url, headers, payload] of requests) {
    const started = Date.now();
    const res = await fetch(url, { method: "POST", headers: { ...JSON_HEADERS, ...headers }, body: payload });
    await res.text();
    latencies.push(Date.now() - started);
    if (res.status >= 500) errors++;
  }
}
await sleep(8000);
killTree(tail);

// Parse the stream. wrangler prints each event as a JSON object that may span
// several lines, so pull out every balanced top-level {...} block.
function extractObjects(text) {
  const found = [];
  let depth = 0, start = -1, inString = false, escaped = false;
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
        start = -1;
      }
    }
  }
  return found;
}
const events = extractObjects(raw).filter((e) => e && typeof e === "object" && ("outcome" in e || "event" in e));
const pct = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
};
const cpu = events.map((e) => e.cpuTime).filter((n) => typeof n === "number");
const outcomes = {};
for (const e of events) outcomes[e.outcome ?? "unknown"] = (outcomes[e.outcome ?? "unknown"] ?? 0) + 1;

console.log("\n--- Results ---");
console.log(`Requests sent: ${latencies.length}; server errors (5xx): ${errors}`);
console.log(`Round-trip time from this computer: median ${pct(latencies, 50)} ms, p95 ${pct(latencies, 95)} ms`);
console.log(`Log events captured: ${events.length}; outcomes: ${JSON.stringify(outcomes)}`);
if (cpu.length) {
  console.log(`CPU time per request: median ${pct(cpu, 50)} ms, p95 ${pct(cpu, 95)} ms, max ${Math.max(...cpu)} ms (free plan limit: 10 ms)`);
} else if (events.length) {
  console.log("CPU time: not reported in the stream. Read it from the Cloudflare dashboard (Worker > Metrics > CPU time).");
} else {
  console.log("No log events were captured, so CPU time and the log check are inconclusive. Is `npx wrangler login` done?");
  console.log(`The stream produced ${raw.length} characters. Its first lines, with credentials removed:`);
  console.log(raw.split(secret).join("<secret>").split(token).join("<token>").slice(0, 600) || "(nothing)");
}
if (events.length) {
  const sample = events.find((e) => e.event?.request?.url);
  const shownPath = sample ? new URL(sample.event.request.url).pathname.split(secret).join("<the real secret>") : "(none)";
  console.log(`Path secret visible in the live stream: ${raw.includes(secret) ? "YES" : "no"}`);
  console.log(`Bearer token visible in the live stream: ${raw.includes(token) ? "YES" : "no"}`);
  console.log(`Example of how a request path appears: ${shownPath}`);
  const auth = events.map((e) => e.event?.request?.headers?.authorization).find(Boolean);
  console.log(`How the Authorization header appears: ${auth ? String(auth).split(token).join("<the real token>") : "(not present in events)"}`);
}
