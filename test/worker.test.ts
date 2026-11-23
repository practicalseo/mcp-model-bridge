// Routing, authentication and protocol tests, run against the Claude-facing
// endpoint. They call the Worker's fetch handler directly, so they need no
// server, no network and no Cloudflare account. (These tests originally targeted
// a separate diagnostic endpoint at /mcp, which has been removed; the same
// assertions now run against a real endpoint, and the last block checks that the
// old path is gone.)
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { constantTimeEqual, isUsableBearerToken, isUsableSecret, MIN_SECRET_LENGTH, parseBearer } from "../src/auth";
import worker, { type Env } from "../src/index";
import { MAX_BODY_BYTES } from "../src/mcp";

const SECRET = "test-only-secret-0123456789abcdefghijklmnop";
const TOKEN = "test-only-bearer-ZYXWVUTSRQPONMLKJIHGFEDCBA9876543210";
const ENV: Env = { CLAUDE_PATH_SECRET: SECRET, CLAUDE_BEARER_TOKEN: TOKEN };
const ORIGIN = "http://worker.test";
const HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream" };
const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

function post(path: string, body: unknown, env: Env = ENV, headers: Record<string, string> = {}) {
  return worker.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { ...HEADERS, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    env
  );
}

/** Parses a JSON or SSE response into the JSON-RPC message it carries. */
async function message(res: Response): Promise<any> {
  const text = await res.text();
  if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const data = text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim());
    return JSON.parse(data[data.length - 1]!);
  }
  return JSON.parse(text);
}

const initialize = (protocolVersion: string) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion, capabilities: {}, clientInfo: { name: "test", version: "0" } },
});

describe("secret helpers", () => {
  it("accepts a long path-safe secret and rejects weak ones", () => {
    expect(isUsableSecret(SECRET)).toBe(true);
    expect(isUsableSecret(undefined)).toBe(false);
    expect(isUsableSecret("")).toBe(false);
    expect(isUsableSecret("a".repeat(MIN_SECRET_LENGTH - 1))).toBe(false);
    expect(isUsableSecret(`${"a".repeat(MIN_SECRET_LENGTH)}/x`)).toBe(false);
  });

  it("compares strings correctly whatever their lengths", async () => {
    expect(await constantTimeEqual(SECRET, SECRET)).toBe(true);
    expect(await constantTimeEqual(SECRET, `${SECRET}x`)).toBe(false);
    expect(await constantTimeEqual(SECRET, "")).toBe(false);
    expect(await constantTimeEqual("", "")).toBe(true);
  });
});

describe("routing and authentication", () => {
  it("serves a health route that reveals nothing", async () => {
    const res = await worker.fetch(new Request(`${ORIGIN}/`), ENV);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toBe("ok");
    expect(text).not.toContain(SECRET);
  });

  it("rejects a wrong secret with 404, not 401", async () => {
    const res = await post(`/claude/mcp/${"z".repeat(SECRET.length)}`, initialize("2025-06-18"));
    expect(res.status).toBe(404);
    expect(res.headers.get("www-authenticate")).toBeNull();
  });

  it("rejects a secret that only matches as a prefix or with a suffix", async () => {
    expect((await post(`/claude/mcp/${SECRET.slice(0, -1)}`, {})).status).toBe(404);
    expect((await post(`/claude/mcp/${SECRET}x`, {})).status).toBe(404);
    expect((await post(`/claude/mcp/${SECRET}/extra`, {})).status).toBe(404);
  });

  it("rejects a request with no secret", async () => {
    expect((await post("/claude/mcp", {})).status).toBe(404);
    expect((await post("/claude/mcp/", {})).status).toBe(404);
    expect((await post("/other", {})).status).toBe(404);
  });

  it("fails closed when the secret is missing or too short", async () => {
    for (const env of [{}, { CLAUDE_PATH_SECRET: "" }, { CLAUDE_PATH_SECRET: "short" }] as Env[]) {
      const res = await post("/claude/mcp/short", initialize("2025-06-18"), env);
      expect(res.status).toBe(503);
      expect((await post("/claude/mcp/", initialize("2025-06-18"), env)).status).toBe(503);
    }
  });

  it("never echoes the secret in an error response", async () => {
    const res = await post(`/claude/mcp/${SECRET}`, "this is not json");
    expect(await res.text()).not.toContain(SECRET);
  });
});

describe("request limits", () => {
  it("rejects an oversized body by declared length", async () => {
    const res = await post(`/claude/mcp/${SECRET}`, "x".repeat(MAX_BODY_BYTES + 1));
    expect(res.status).toBe(413);
  });

  it("rejects an oversized streamed body with no declared length", async () => {
    const chunk = new TextEncoder().encode("x".repeat(16 * 1024));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ < 6) controller.enqueue(chunk); // 96 KB in total
        else controller.close();
      },
    });
    const req = new Request(`${ORIGIN}/claude/mcp/${SECRET}`, {
      method: "POST",
      headers: HEADERS,
      body: stream,
      // @ts-expect-error duplex is required by Node for streamed request bodies
      duplex: "half",
    });
    expect((await worker.fetch(req, ENV)).status).toBe(413);
  });

  it("accepts a body just under the limit", async () => {
    const res = await post(
      `/claude/mcp/${SECRET}`,
      { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "ping", arguments: { message: "x".repeat(100) } } },
      ENV,
      { "mcp-protocol-version": "2025-06-18" }
    );
    expect(res.status).toBe(200);
  });
});

describe("MCP protocol", () => {
  it.each(LEGACY_VERSIONS)("initializes with protocol version %s", async (version) => {
    const res = await post(`/claude/mcp/${SECRET}`, initialize(version));
    expect(res.status).toBe(200);
    const msg = await message(res);
    expect(msg.result.protocolVersion).toBe(version);
    expect(msg.result.serverInfo.name).toBe("mcp-model-bridge");
    expect(msg.result.capabilities.tools).toBeDefined();
  });

  it("discovers its tools, with ping marked read-only", async () => {
    const res = await post(`/claude/mcp/${SECRET}`, { jsonrpc: "2.0", id: 2, method: "tools/list" }, ENV, { "mcp-protocol-version": "2025-06-18" });
    const { result } = await message(res);
    expect(result.tools.map((t: any) => t.name).sort()).toEqual(["ask_chatgpt", "ping"]);
    const pingTool = result.tools.find((t: any) => t.name === "ping");
    expect(pingTool.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
  });

  it("answers ping with pong", async () => {
    const res = await post(`/claude/mcp/${SECRET}`, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "ping", arguments: {} } }, ENV, { "mcp-protocol-version": "2025-06-18" });
    const { result } = await message(res);
    expect(result.content).toEqual([{ type: "text", text: "pong" }]);
    expect(result.isError).toBeFalsy();
  });

  it("rejects invalid ping arguments without crashing", async () => {
    const res = await post(`/claude/mcp/${SECRET}`, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "ping", arguments: { message: "x".repeat(201) } } }, ENV, { "mcp-protocol-version": "2025-06-18" });
    const msg = await message(res);
    expect(msg.error ?? msg.result?.isError).toBeTruthy();
  });

  it("makes no outbound network call when ping runs", async () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => { calls++; throw new Error("network is not allowed"); }) as typeof fetch;
    try {
      const res = await post(`/claude/mcp/${SECRET}`, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "ping", arguments: {} } }, ENV, { "mcp-protocol-version": "2025-06-18" });
      expect((await message(res)).result.content[0].text).toBe("pong");
      expect(calls).toBe(0);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("works with the SDK v2 client using its default (current) protocol", async () => {
    const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/claude/mcp/${SECRET}`), {
      fetch: (input, init) => worker.fetch(new Request(input as RequestInfo, init as RequestInit), ENV),
    });
    const client = new Client({ name: "test-client", version: "0" });
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["ask_chatgpt", "ping"]);
    const result = await client.callTool({ name: "ping", arguments: { message: "hello" } });
    expect(result.content).toEqual([{ type: "text", text: "pong: hello" }]);
    await client.close();
  });
});

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const toolsList = { jsonrpc: "2.0", id: 2, method: "tools/list" };
const V = { "mcp-protocol-version": "2025-06-18" };

describe("bearer token authentication", () => {
  it("validates and parses bearer credentials", () => {
    expect(isUsableBearerToken(TOKEN)).toBe(true);
    expect(isUsableBearerToken("short")).toBe(false);
    expect(isUsableBearerToken(`${"a".repeat(MIN_SECRET_LENGTH)} b`)).toBe(false);
    expect(parseBearer(`Bearer ${TOKEN}`)).toBe(TOKEN);
    expect(parseBearer(`bearer ${TOKEN}`)).toBe(TOKEN);
    expect(parseBearer(`Basic ${TOKEN}`)).toBeNull();
    expect(parseBearer("Bearer")).toBeNull();
    expect(parseBearer(null)).toBeNull();
  });

  it("accepts the correct bearer token on /mcp", async () => {
    const res = await post("/claude/mcp", toolsList, ENV, { ...V, ...bearer(TOKEN) });
    expect(res.status).toBe(200);
    expect((await message(res)).result.tools.map((t: any) => t.name)).toContain("ping");
  });

  it("answers ping over bearer auth", async () => {
    const res = await post("/claude/mcp", { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "ping", arguments: {} } }, ENV, { ...V, ...bearer(TOKEN) });
    expect((await message(res)).result.content[0].text).toBe("pong");
  });

  it("rejects a wrong, missing or malformed bearer token with 404, not 401", async () => {
    const attempts: Record<string, string>[] = [
      {},
      bearer("z".repeat(TOKEN.length)),
      bearer(TOKEN.slice(0, -1)),
      bearer(`${TOKEN}x`),
      { authorization: `Basic ${TOKEN}` },
      { authorization: TOKEN },
    ];
    for (const headers of attempts) {
      const res = await post("/claude/mcp", toolsList, ENV, { ...V, ...headers });
      expect(res.status).toBe(404);
      expect(res.headers.get("www-authenticate")).toBeNull();
      expect(await res.text()).not.toContain(TOKEN);
    }
  });

  it("keeps the two credentials separate", async () => {
    // The path secret is not a valid bearer token, and the reverse.
    expect((await post("/claude/mcp", toolsList, ENV, { ...V, ...bearer(SECRET) })).status).toBe(404);
    expect((await post(`/claude/mcp/${TOKEN}`, toolsList, ENV, V)).status).toBe(404);
    // A valid bearer token does not rescue a wrong path secret.
    expect((await post(`/claude/mcp/${"z".repeat(SECRET.length)}`, toolsList, ENV, { ...V, ...bearer(TOKEN) })).status).toBe(404);
  });

  it("fails closed when both credentials are the same value", async () => {
    const same: Env = { CLAUDE_PATH_SECRET: SECRET, CLAUDE_BEARER_TOKEN: SECRET };
    expect((await post(`/claude/mcp/${SECRET}`, toolsList, same, V)).status).toBe(503);
    expect((await post("/claude/mcp", toolsList, same, { ...V, ...bearer(SECRET) })).status).toBe(503);
  });

  it("disables only the method whose credential is missing", async () => {
    const pathOnly: Env = { CLAUDE_PATH_SECRET: SECRET };
    expect((await post(`/claude/mcp/${SECRET}`, toolsList, pathOnly, V)).status).toBe(200);
    expect((await post("/claude/mcp", toolsList, pathOnly, { ...V, ...bearer(TOKEN) })).status).toBe(404);

    const headerOnly: Env = { CLAUDE_BEARER_TOKEN: TOKEN };
    expect((await post("/claude/mcp", toolsList, headerOnly, { ...V, ...bearer(TOKEN) })).status).toBe(200);
    expect((await post(`/claude/mcp/${SECRET}`, toolsList, headerOnly, V)).status).toBe(404);

    const shortToken: Env = { CLAUDE_PATH_SECRET: SECRET, CLAUDE_BEARER_TOKEN: "short" };
    expect((await post("/claude/mcp", toolsList, shortToken, { ...V, ...bearer("short") })).status).toBe(404);
  });
});

describe("origin policy", () => {
  it("allows requests with no Origin header (server and CLI clients)", async () => {
    expect((await post(`/claude/mcp/${SECRET}`, toolsList, ENV, V)).status).toBe(200);
  });

  it("refuses a browser origin that is not allow-listed, even with a valid credential", async () => {
    const evil = { origin: "https://evil.example" };
    expect((await post(`/claude/mcp/${SECRET}`, toolsList, ENV, { ...V, ...evil })).status).toBe(403);
    expect((await post("/claude/mcp", toolsList, ENV, { ...V, ...evil, ...bearer(TOKEN) })).status).toBe(403);
  });

  it("allows an origin listed in ALLOWED_ORIGINS", async () => {
    const env: Env = { ...ENV, ALLOWED_ORIGINS: "https://one.example, https://two.example" };
    expect((await post(`/claude/mcp/${SECRET}`, toolsList, env, { ...V, origin: "https://two.example" })).status).toBe(200);
    expect((await post(`/claude/mcp/${SECRET}`, toolsList, env, { ...V, origin: "https://three.example" })).status).toBe(403);
  });

  it("never sends CORS headers", async () => {
    const res = await post(`/claude/mcp/${SECRET}`, toolsList, ENV, V);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("protocol negotiation", () => {
  it("reports what the SDK v2 client negotiates by default, over both auth methods", async () => {
    const connect = async (path: string, headers: Record<string, string>) => {
      const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}${path}`), {
        requestInit: { headers },
        fetch: (input, init) => worker.fetch(new Request(input as RequestInfo, init as RequestInit), ENV),
      });
      const client = new Client({ name: "negotiation-test", version: "0" });
      await client.connect(transport);
      const version = client.getNegotiatedProtocolVersion();
      const era = client.getProtocolEra();
      const result = await client.callTool({ name: "ping", arguments: {} });
      await client.close();
      return { version, era, text: (result.content as any)[0].text };
    };
    const viaPath = await connect(`/claude/mcp/${SECRET}`, {});
    const viaHeader = await connect("/claude/mcp", bearer(TOKEN));
    console.log(`negotiated (path auth):   ${viaPath.version} [${viaPath.era}]`);
    console.log(`negotiated (bearer auth): ${viaHeader.version} [${viaHeader.era}]`);
    expect(viaPath.text).toBe("pong");
    expect(viaHeader.text).toBe("pong");
    expect(viaHeader.version).toBe(viaPath.version);
  });

  it("serves the current protocol revision (2026-07-28) to a client that asks for it", async () => {
    for (const [path, headers] of [[`/claude/mcp/${SECRET}`, {}], ["/claude/mcp", bearer(TOKEN)]] as const) {
      const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}${path}`), {
        requestInit: { headers },
        fetch: (input, init) => worker.fetch(new Request(input as RequestInfo, init as RequestInit), ENV),
      });
      const client = new Client({ name: "modern-test", version: "0" }, { versionNegotiation: { mode: "auto" } });
      await client.connect(transport);
      expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
      expect(client.getProtocolEra()).toBe("modern");
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(["ask_chatgpt", "ping"]);
      const result = await client.callTool({ name: "ping", arguments: {} });
      expect(result.content).toEqual([{ type: "text", text: "pong" }]);
      await client.close();
    }
  });
});

describe("removed diagnostic endpoint", () => {
  it("no longer serves /mcp, with or without a valid credential", async () => {
    expect((await post("/mcp", toolsList, ENV, V)).status).toBe(404);
    expect((await post("/mcp", toolsList, ENV, { ...V, ...bearer(TOKEN) })).status).toBe(404);
    expect((await post(`/mcp/${SECRET}`, toolsList, ENV, V)).status).toBe(404);
    expect((await post(`/mcp/${TOKEN}`, toolsList, ENV, V)).status).toBe(404);
  });

  it("ignores the old credential names entirely", async () => {
    const old = { BRIDGE_SECRET: SECRET, BRIDGE_BEARER_TOKEN: TOKEN } as unknown as Env;
    expect((await post(`/mcp/${SECRET}`, toolsList, old, V)).status).toBe(404);
    expect((await post("/mcp", toolsList, old, { ...V, ...bearer(TOKEN) })).status).toBe(404);
    // With only the old names set, the real endpoints have no credentials and fail closed.
    expect((await post(`/claude/mcp/${SECRET}`, toolsList, old, V)).status).toBe(503);
  });
});
