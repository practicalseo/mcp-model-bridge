// Connection check over real HTTP. Free: it never calls a model. Prints PASS/FAIL
// lines only; credentials and authenticated URLs are never printed.
//   npm run check         against your deployed Worker
//   npm run check:local   against the local dev server (start it with `npm run dev`)
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { loadTarget, newCredential, redact } from "./lib.mjs";

const prod = process.argv.includes("--deployed");
const { label, base, creds, all, hasModelKeys } = loadTarget(prod);
const secret = creds.CLAUDE_PATH_SECRET;
const token = creds.CLAUDE_BEARER_TOKEN;
const PATH_URL = `${base}/claude/mcp/${secret}`;
const HEADER_URL = `${base}/claude/mcp`;
const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const JSON_HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream" };
const BEARER = { authorization: `Bearer ${token}` };
const V = { "mcp-protocol-version": "2025-06-18" };

let passed = 0, failed = 0, skipped = 0;
function report(name, ok, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${redact(detail, ...all)})` : ""}`);
}

const post = (url, body, headers = {}) =>
  fetch(url, { method: "POST", headers: { ...JSON_HEADERS, ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

/** Reads a JSON or SSE reply and returns the JSON-RPC message it carries. */
async function message(res) {
  const text = await res.text();
  try {
    if ((res.headers.get("content-type") || "").includes("text/event-stream")) {
      const data = text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim());
      return JSON.parse(data[data.length - 1]);
    }
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const initialize = (protocolVersion) => ({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion, capabilities: {}, clientInfo: { name: "smoke", version: "0" } } });
const toolsList = { jsonrpc: "2.0", id: 2, method: "tools/list" };
const ping = { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "ping", arguments: {} } };

console.log(`Target: ${label} at ${new URL(base).host}\n`);

try {
  const health = await fetch(`${base}/`).catch(() => null);
  if (!health) {
    console.error(prod ? "The deployed Worker did not answer." : "Nothing is listening locally. Start the dev server first with `npm run dev`.");
    process.exit(1);
  }
  report("health route returns 200", health.status === 200, `status ${health.status}`);

  // --- Path-secret authentication (claude.ai; ChatGPT uses the same method on its own endpoint) ---
  const wrongPath = await post(`${base}/claude/mcp/${newCredential()}`, toolsList, V);
  report("path auth: wrong secret is rejected with 404", wrongPath.status === 404, `status ${wrongPath.status}`);
  const noSecret = await post(`${base}/claude/mcp/`, toolsList, V);
  report("path auth: missing secret is rejected with 404", noSecret.status === 404, `status ${noSecret.status}`);
  for (const version of LEGACY_VERSIONS) {
    const res = await post(PATH_URL, initialize(version));
    const got = (await message(res))?.result?.protocolVersion;
    report(`path auth: initialize, protocol ${version}`, res.status === 200 && got === version, `status ${res.status}, negotiated ${got}`);
  }
  const listRes = await post(PATH_URL, toolsList, V);
  const tools = (await message(listRes))?.result?.tools ?? [];
  report("path auth: tool discovery lists ask_chatgpt and ping", tools.map((t) => t.name).sort().join(",") === "ask_chatgpt,ping", `status ${listRes.status}`);
  report("`ping` is annotated read-only", tools.find((t) => t.name === "ping")?.annotations?.readOnlyHint === true);
  const pingRes = await post(PATH_URL, ping, V);
  report("path auth: ping returns pong", (await message(pingRes))?.result?.content?.[0]?.text === "pong", `status ${pingRes.status}`);

  // --- Bearer-token authentication (Claude Code) ---
  const noHeader = await post(HEADER_URL, toolsList, V);
  report("bearer auth: missing token is rejected with 404", noHeader.status === 404 && !noHeader.headers.get("www-authenticate"), `status ${noHeader.status}`);
  const wrongToken = await post(HEADER_URL, toolsList, { ...V, authorization: `Bearer ${newCredential()}` });
  report("bearer auth: wrong token is rejected with 404", wrongToken.status === 404, `status ${wrongToken.status}`);
  const initBearer = await post(HEADER_URL, initialize("2025-06-18"), BEARER);
  report("bearer auth: initialize", initBearer.status === 200 && (await message(initBearer))?.result?.protocolVersion === "2025-06-18", `status ${initBearer.status}`);
  const pingBearer = await post(HEADER_URL, ping, { ...V, ...BEARER });
  report("bearer auth: ping returns pong", (await message(pingBearer))?.result?.content?.[0]?.text === "pong", `status ${pingBearer.status}`);

  // --- The two credentials are not interchangeable ---
  const swappedA = await post(HEADER_URL, toolsList, { ...V, authorization: `Bearer ${secret}` });
  const swappedB = await post(`${base}/claude/mcp/${token}`, toolsList, V);
  report("credentials are not interchangeable", swappedA.status === 404 && swappedB.status === 404, `status ${swappedA.status}/${swappedB.status}`);

  // --- Origin policy and limits ---
  const browser = await post(PATH_URL, toolsList, { ...V, origin: "https://evil.example" });
  report("browser origin that is not allow-listed is refused with 403", browser.status === 403, `status ${browser.status}`);
  const big = await post(PATH_URL, JSON.stringify({ ...ping, params: { name: "ping", arguments: { message: "x".repeat(70 * 1024) } } }), V);
  report("oversized request is rejected with 413", big.status === 413, `status ${big.status}`);

  // --- SDK v2 client with default settings: what gets negotiated ---
  for (const [name, url, headers] of [["path auth", PATH_URL, {}], ["bearer auth", HEADER_URL, BEARER]]) {
    const client = new Client({ name: "smoke-client", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
    const negotiated = client.getNegotiatedProtocolVersion();
    const era = client.getProtocolEra?.();
    const pong = await client.callTool({ name: "ping", arguments: { message: "hello" } });
    report(`SDK v2 client (default), ${name}: connect and ping`, pong.content?.[0]?.text === "pong: hello", `negotiated ${negotiated}${era ? `, era ${era}` : ""}`);
    await client.close();

    // The same client asking for the newest revision the server offers.
    const modern = new Client({ name: "smoke-client-modern", version: "0" }, { versionNegotiation: { mode: "auto" } });
    await modern.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
    const modernVersion = modern.getNegotiatedProtocolVersion();
    const modernPong = await modern.callTool({ name: "ping", arguments: {} });
    report(`SDK v2 client (newest revision), ${name}: connect and ping`, modernPong.content?.[0]?.text === "pong" && modernVersion === "2026-07-28", `negotiated ${modernVersion}, era ${modern.getProtocolEra?.()}`);
    await modern.close();
  }

  // --- Audience-scoped endpoints ---
  const CLAUDE = { authorization: `Bearer ${creds.CLAUDE_BEARER_TOKEN}` };
  const names = async (res) => ((await message(res))?.result?.tools ?? []).map((t) => t.name).sort().join(",");
  const claudeList = await post(`${base}/claude/mcp`, toolsList, { ...V, ...CLAUDE });
  const claudeTools = (await message(claudeList))?.result?.tools ?? [];
  report("Claude-facing endpoint (bearer): lists ask_chatgpt and ping", claudeTools.map((t) => t.name).sort().join(",") === "ask_chatgpt,ping", `status ${claudeList.status}`);
  const ask = claudeTools.find((t) => t.name === "ask_chatgpt");
  report("ask_chatgpt is annotated as not read-only, open-world", ask?.annotations?.readOnlyHint === false && ask?.annotations?.openWorldHint === true);
  const claudePath = await post(`${base}/claude/mcp/${creds.CLAUDE_PATH_SECRET}`, toolsList, V);
  report("Claude-facing endpoint (path secret): lists ask_chatgpt and ping", (await names(claudePath)) === "ask_chatgpt,ping", `status ${claudePath.status}`);
  const chatgptList = await post(`${base}/chatgpt/mcp/${creds.CHATGPT_PATH_SECRET}`, toolsList, V);
  const chatgptTools = (await message(chatgptList))?.result?.tools ?? [];
  report("ChatGPT-facing endpoint: lists ask_claude and ping", chatgptTools.map((t) => t.name).sort().join(",") === "ask_claude,ping", `status ${chatgptList.status}`);
  const askClaude = chatgptTools.find((t) => t.name === "ask_claude");
  report("ask_claude is annotated as not read-only, open-world", askClaude?.annotations?.readOnlyHint === false && askClaude?.annotations?.openWorldHint === true);
  const removed = await Promise.all([
    post(`${base}/mcp/${secret}`, toolsList, V),
    post(`${base}/mcp`, toolsList, { ...V, ...BEARER }),
  ]);
  report("the removed /mcp diagnostic path returns 404", removed.every((r) => r.status === 404), `status ${removed.map((r) => r.status).join("/")}`);

  const crossed = await Promise.all([
    post(`${base}/chatgpt/mcp`, toolsList, { ...V, ...CLAUDE }),
    post(`${base}/chatgpt/mcp/${creds.CLAUDE_PATH_SECRET}`, toolsList, V),
    post(`${base}/claude/mcp/${creds.CHATGPT_PATH_SECRET}`, toolsList, V),
  ]);
  report("credentials do not work on another audience's endpoint", crossed.every((r) => r.status === 404), `status ${crossed.map((r) => r.status).join("/")}`);

  const rpcCall = (name) => ({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: { prompt: "hi" } } });
  const refused = async (res) => { const m = await message(res); return Boolean(m?.error ?? m?.result?.isError); };
  const wrongA = await post(`${base}/chatgpt/mcp/${creds.CHATGPT_PATH_SECRET}`, rpcCall("ask_chatgpt"), V);
  report("ask_chatgpt cannot be called through the ChatGPT-facing endpoint", await refused(wrongA));
  const wrongB = await post(`${base}/claude/mcp`, rpcCall("ask_claude"), { ...V, ...CLAUDE });
  report("ask_claude cannot be called through the Claude-facing endpoint", await refused(wrongB));

  // The model tools themselves are only exercised when they provably cannot
  // reach a provider: locally, with no API keys configured. They are never
  // called on the deployed Worker here.
  if (!prod && !hasModelKeys) {
    const notConfigured = async (res) => /not configured/.test((await message(res))?.result?.content?.[0]?.text ?? "");
    const a = await post(`${base}/claude/mcp`, rpcCall("ask_chatgpt"), { ...V, ...CLAUDE });
    report("ask_chatgpt without an API key reports \"not configured\" (no outbound call)", await notConfigured(a));
    const b = await post(`${base}/chatgpt/mcp/${creds.CHATGPT_PATH_SECRET}`, rpcCall("ask_claude"), V);
    report("ask_claude without an API key reports \"not configured\" (no outbound call)", await notConfigured(b));
  } else {
    skipped++;
    console.log("SKIP  ask_chatgpt and ask_claude invocation (they would be billable calls)");
  }
} catch (err) {
  report("unexpected error", false, err?.message ?? String(err));
}

console.log(`\nResult: ${passed} passed, ${failed} failed, ${skipped} skipped.`);
console.log(failed ? `${failed} check(s) failed.` : "All checks passed.");
process.exit(failed ? 1 : 0);
