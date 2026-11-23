// Local timing comparison, to spot performance regressions between versions.
// Runs against the local dev server (`npm run dev`). It measures wall-clock time
// per request in the local Workers runtime, which is a proxy for CPU time, not the
// same thing. It never calls a model tool.
import { loadTarget } from "./lib.mjs";

const { base, creds } = loadTarget(false);
const N = 300;
const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" };
const claude = { authorization: `Bearer ${creds.CLAUDE_BEARER_TOKEN}` };
const chatgpt = `${base}/chatgpt/mcp/${creds.CHATGPT_PATH_SECRET}`;
const rpc = (method, params) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) });

const cases = [
  ["claude endpoint (bearer): ping", `${base}/claude/mcp`, claude, rpc("tools/call", { name: "ping", arguments: {} })],
  ["claude endpoint (bearer): tools/list", `${base}/claude/mcp`, claude, rpc("tools/list")],
  ["chatgpt endpoint (path secret): ping", chatgpt, {}, rpc("tools/call", { name: "ping", arguments: {} })],
  ["chatgpt endpoint (path secret): tools/list", chatgpt, {}, rpc("tools/list")],
  ["rejected request (wrong secret)", `${base}/claude/mcp/${"0".repeat(64)}`, {}, rpc("tools/list")],
];

const pct = (values, p) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor((p / 100) * values.length))];
console.log(`${N} sequential requests per case, local Workers runtime\n`);
for (const [name, url, extra, body] of cases) {
  for (let i = 0; i < 30; i++) await (await fetch(url, { method: "POST", headers: { ...headers, ...extra }, body })).text(); // warm-up
  const times = [];
  for (let i = 0; i < N; i++) {
    const t = performance.now();
    await (await fetch(url, { method: "POST", headers: { ...headers, ...extra }, body })).text();
    times.push(performance.now() - t);
  }
  console.log(`${name.padEnd(62)} median ${pct(times, 50).toFixed(2)} ms   p95 ${pct(times, 95).toFixed(2)} ms`);
}
