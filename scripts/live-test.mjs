// A tightly controlled live test: ONE billable model call through your deployed
// Worker, capped at 16 output tokens (a fraction of a cent). It refuses to run
// without an explicit flag and makes exactly one model call per run.
//   npm run live-test -- openai --one-paid-call      Claude-facing endpoint, ask_chatgpt
//   npm run live-test -- anthropic --one-paid-call   ChatGPT-facing endpoint, ask_claude
import { PROVIDERS, fail, loadTarget, redact } from "./lib.mjs";

const id = process.argv[2];
const provider = PROVIDERS[id];
if (!provider) fail("Usage: npm run live-test -- openai|anthropic --one-paid-call");
if (!process.argv.includes("--one-paid-call")) {
  console.error(`Not running: this makes one billable ${provider.label} call (a fraction of a cent).`);
  fail(`To go ahead, run:\n  npm run live-test -- ${id} --one-paid-call`);
}

const { base, creds, all } = loadTarget(true);
const viaClaude = id === "openai";
const url = viaClaude ? `${base}/claude/mcp` : `${base}/chatgpt/mcp/${creds.CHATGPT_PATH_SECRET}`;
const headers = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
  "mcp-protocol-version": "2025-06-18",
  ...(viaClaude ? { authorization: `Bearer ${creds.CLAUDE_BEARER_TOKEN}` } : {}),
};
const rpc = async (body) => {
  const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  const text = await res.text();
  const data = text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim());
  let message;
  try { message = JSON.parse(data.length ? data[data.length - 1] : text); } catch { message = undefined; }
  return { status: res.status, message };
};

console.log(`Target: ${new URL(base).host} (${viaClaude ? "Claude" : "ChatGPT"}-facing endpoint, ${provider.tool})\n`);

// Free pre-check: the tool must be listed before any money is spent.
const list = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
const tools = (list.message?.result?.tools ?? []).map((t) => t.name);
if (list.status !== 200 || !tools.includes(provider.tool)) {
  fail(`Pre-check failed (status ${list.status}; tools: ${tools.join(", ") || "none"}). No model call was made.`);
}
console.log(`Pre-check passed: ${provider.tool} is listed. Making ONE model call (max 16 output tokens)...\n`);

const started = Date.now();
const call = await rpc({
  jsonrpc: "2.0",
  id: 2,
  method: "tools/call",
  params: { name: provider.tool, arguments: { prompt: "Reply with exactly: bridge ok", max_output_tokens: 16 } },
});
const result = call.message?.result;
console.log(`HTTP status: ${call.status}; round trip: ${Date.now() - started} ms`);
console.log(`Tool reported an error: ${result?.isError ? "yes" : "no"}`);
console.log("--- tool output ---");
console.log(redact(result?.content?.[0]?.text ?? JSON.stringify(call.message?.error ?? {}), ...all));
console.log("-------------------");
const ok = Boolean(result && !result.isError);
console.log(ok ? "\nLive test passed. One model call was made." : "\nLive test did not pass. At most one model call was made. If it says \"not configured\", no call was made: set the key with `npm run set-key` and wait a minute.");
process.exit(ok ? 0 : 1);
