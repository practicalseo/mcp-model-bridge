// Tests for ask_claude on the ChatGPT-facing endpoint. Anthropic is always
// mocked: nothing here can reach the network, so nothing here can cost money.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANTHROPIC_MESSAGES_URL, ANTHROPIC_VERSION } from "../src/anthropic";
import { HARD_MAX_OUTPUT_TOKENS, MAX_PROMPT_CHARS } from "../src/config";
import worker, { type Env } from "../src/index";

const API_KEY = "sk-ant-test-FAKEKEY0123456789abcdefghijklmnopqrstuv";
const OPENAI_KEY = "sk-test-OTHERKEY0123456789abcdefghijklmnopqrstuv";
const CREDS = {
  CLAUDE_PATH_SECRET: "claude-path-secret-0123456789abcdefghijklmn",
  CLAUDE_BEARER_TOKEN: "claude-bearer-token-0123456789abcdefghijklm",
  CHATGPT_PATH_SECRET: "chatgpt-path-secret-0123456789abcdefghijklm",
  CHATGPT_BEARER_TOKEN: "chatgpt-bearer-token-0123456789abcdefghijkl",
};
const BASE_ENV: Env = {
  ...CREDS,
  ANTHROPIC_API_KEY: API_KEY,
  ANTHROPIC_ALLOWED_MODELS: "claude-default, claude-other",
  ANTHROPIC_MAX_OUTPUT_TOKENS: "500",
  OPENAI_API_KEY: OPENAI_KEY,
  OPENAI_ALLOWED_MODELS: "gpt-default",
};
const ORIGIN = "http://worker.test";
const HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" };
const CHATGPT_PATH = `/chatgpt/mcp/${CREDS.CHATGPT_PATH_SECRET}`;

const env = (overrides: Partial<Env> = {}): Env => ({ ...BASE_ENV, ...overrides });

function rpc(path: string, body: unknown, e: Env, headers: Record<string, string> = {}) {
  return worker.fetch(
    new Request(`${ORIGIN}${path}`, { method: "POST", headers: { ...HEADERS, ...headers }, body: JSON.stringify(body) }),
    e
  );
}

async function message(res: Response): Promise<any> {
  const text = await res.text();
  if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const data = text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim());
    return JSON.parse(data[data.length - 1]!);
  }
  return JSON.parse(text);
}

const toolsList = { jsonrpc: "2.0", id: 1, method: "tools/list" };
const call = (name: string, args: unknown) => ({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } });

/** Calls ask_claude on the ChatGPT-facing endpoint, the way ChatGPT does (path secret). */
async function ask(args: Record<string, unknown>, e: Env = env()) {
  const res = await rpc(CHATGPT_PATH, call("ask_claude", args), e);
  expect(res.status).toBe(200);
  const msg = await message(res);
  const text: string = msg.result?.content?.[0]?.text ?? msg.error?.message ?? "";
  return { msg, text, isError: Boolean(msg.error ?? msg.result?.isError), raw: JSON.stringify(msg) };
}

/** A successful Messages API reply. */
const anthropicOk = (text = "bridge ok", extra: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: "claude-default-20260101",
      content: [{ type: "text", text }],
      stop_reason: "end_turn",
      usage: { input_tokens: 14, output_tokens: 5 },
      ...extra,
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );

const anthropicError = (status: number, type: string, message: string) =>
  new Response(JSON.stringify({ type: "error", error: { type, message } }), { status, headers: { "content-type": "application/json" } });

let fetchMock: ReturnType<typeof vi.fn>;
let consoleSpies: ReturnType<typeof vi.spyOn>[];

beforeEach(() => {
  fetchMock = vi.fn(async () => anthropicOk());
  vi.stubGlobal("fetch", fetchMock);
  consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
});

/** Every line the Worker wrote to the log during the test. */
function logLines(): string[] {
  return consoleSpies.flatMap((spy) => spy.mock.calls.map((args: unknown[]) => args.map(String).join(" ")));
}

afterEach(() => {
  // The Worker may write exactly one kind of line, whatever the test did: the
  // content-free report that an upstream model call was made.
  for (const line of logLines()) {
    const report = JSON.parse(line);
    expect(Object.keys(report).sort()).toEqual(["bridge", "outcome", "tool", "upstream_ms"]);
    expect(report.bridge).toBe("model-call");
    expect(["ask_chatgpt", "ask_claude"]).toContain(report.tool);
    expect(["ok", "failed"]).toContain(report.outcome);
    expect(Number.isInteger(report.upstream_ms)).toBe(true);
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function sentRequest() {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return { url, init, headers: new Headers(init.headers), body: JSON.parse(init.body as string) };
}

describe("ask_claude: successful call", () => {
  it("sends one well-formed request to Anthropic and returns the answer", async () => {
    const { text, isError } = await ask({ prompt: "Reply with exactly: bridge ok", system: "Be terse." });
    expect(isError).toBe(false);
    expect(text).toContain("bridge ok");
    expect(text).toContain("model: claude-default-20260101");
    expect(text).toContain("tokens: 14 in, 5 out");
    expect(text).toMatch(/upstream time: \d+ ms/);

    const { url, init, headers, body } = sentRequest();
    expect(url).toBe(ANTHROPIC_MESSAGES_URL);
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(init.method).toBe("POST");
    expect(body).toEqual({
      model: "claude-default",
      max_tokens: 500,
      messages: [{ role: "user", content: "Reply with exactly: bridge ok" }],
      system: "Be terse.",
    });
  });

  it("sends the correct API version and authentication headers", async () => {
    await ask({ prompt: "hi" });
    const { headers } = sentRequest();
    expect(ANTHROPIC_VERSION).toBe("2023-06-01");
    expect(headers.get("anthropic-version")).toBe("2023-06-01");
    expect(headers.get("x-api-key")).toBe(API_KEY);
    expect(headers.get("content-type")).toBe("application/json");
    // The Anthropic key goes in x-api-key only, and the OpenAI key is never sent to Anthropic.
    expect(headers.get("authorization")).toBeNull();
    expect(JSON.stringify([...headers.entries()])).not.toContain(OPENAI_KEY);
  });

  it("never sends tools, earlier messages or anything beyond the four allowed fields", async () => {
    await ask({ prompt: "hi", tools: [{ name: "x" }], messages: [{ role: "assistant", content: "earlier" }], mcp_servers: [{ url: "https://x" }], thinking: { type: "enabled" } });
    const { body } = sentRequest();
    expect(Object.keys(body).sort()).toEqual(["max_tokens", "messages", "model"]);
    expect(body.messages).toEqual([{ role: "user", content: "hi" }]);
  });

  it("is annotated as a non-read-only, open-world tool with the same inputs as ask_chatgpt", async () => {
    const res = await rpc(CHATGPT_PATH, toolsList, env());
    const tool = (await message(res)).result.tools.find((t: any) => t.name === "ask_claude");
    expect(tool.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true });
    expect(tool.inputSchema.required).toEqual(["prompt"]);
    expect(Object.keys(tool.inputSchema.properties).sort()).toEqual(["max_output_tokens", "model", "prompt", "system"]);
  });
});

describe("ask_claude: model allowlist", () => {
  it("uses the first allowed model by default and accepts another allowed model", async () => {
    await ask({ prompt: "hi" });
    expect(sentRequest().body.model).toBe("claude-default");
    fetchMock.mockClear();
    await ask({ prompt: "hi", model: "claude-other" });
    expect(sentRequest().body.model).toBe("claude-other");
  });

  it("refuses a model that is not allowed, including an OpenAI model, without calling Anthropic", async () => {
    for (const model of ["claude-expensive", "gpt-default"]) {
      const { text, isError } = await ask({ prompt: "hi", model });
      expect(isError).toBe(true);
      expect(text).toContain("not allowed");
      expect(text).toContain("claude-default, claude-other");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses every call when no models are allowed", async () => {
    for (const value of [undefined, "", " , "]) {
      const { text, isError } = await ask({ prompt: "hi" }, env({ ANTHROPIC_ALLOWED_MODELS: value }));
      expect(isError).toBe(true);
      expect(text).toContain("not configured");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("ask_claude: output-token limits", () => {
  it("lets the caller ask for fewer tokens than the owner's cap", async () => {
    await ask({ prompt: "hi", max_output_tokens: 16 });
    expect(sentRequest().body.max_tokens).toBe(16);
  });

  it("never exceeds the owner's cap", async () => {
    await ask({ prompt: "hi", max_output_tokens: 4000 });
    expect(sentRequest().body.max_tokens).toBe(500);
  });

  it("never exceeds the hard ceiling, whatever the environment says", async () => {
    await ask({ prompt: "hi" }, env({ ANTHROPIC_MAX_OUTPUT_TOKENS: "999999" }));
    expect(sentRequest().body.max_tokens).toBe(HARD_MAX_OUTPUT_TOKENS);
    expect(HARD_MAX_OUTPUT_TOKENS).toBe(4096);
  });

  it("defaults to 1,024 when the setting is missing or invalid", async () => {
    await ask({ prompt: "hi" }, env({ ANTHROPIC_MAX_OUTPUT_TOKENS: undefined }));
    expect(sentRequest().body.max_tokens).toBe(1024);
    fetchMock.mockClear();
    await ask({ prompt: "hi" }, env({ ANTHROPIC_MAX_OUTPUT_TOKENS: "abc" }));
    expect(sentRequest().body.max_tokens).toBe(1024);
  });

  it("rejects a request above the hard ceiling at the schema level", async () => {
    expect((await ask({ prompt: "hi", max_output_tokens: HARD_MAX_OUTPUT_TOKENS + 1 })).isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the two providers' caps independent", async () => {
    await ask({ prompt: "hi" }, env({ OPENAI_MAX_OUTPUT_TOKENS: "64", ANTHROPIC_MAX_OUTPUT_TOKENS: "300" }));
    expect(sentRequest().body.max_tokens).toBe(300);
  });
});

describe("ask_claude: prompt-size limits", () => {
  it("accepts a prompt at the limit", async () => {
    expect(MAX_PROMPT_CHARS).toBe(32_000);
    expect((await ask({ prompt: "x".repeat(MAX_PROMPT_CHARS) })).isError).toBe(false);
  });

  it("rejects an oversized, empty or missing prompt and an oversized system instruction", async () => {
    expect((await ask({ prompt: "x".repeat(MAX_PROMPT_CHARS + 1) })).isError).toBe(true);
    expect((await ask({ prompt: "" })).isError).toBe(true);
    expect((await ask({})).isError).toBe(true);
    expect((await ask({ prompt: "hi", system: "x".repeat(4001) })).isError).toBe(true);
    expect((await ask({ prompt: "hi", system: "x".repeat(4000) })).isError).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("ask_claude: configuration and upstream failures", () => {
  it("reports a missing API key without calling anything", async () => {
    for (const value of [undefined, ""]) {
      const { text, isError } = await ask({ prompt: "hi" }, env({ ANTHROPIC_API_KEY: value }));
      expect(isError).toBe(true);
      expect(text).toContain("not configured");
      expect(text).toContain("Anthropic API key");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("works without an OpenAI key, and does not fall back to it", async () => {
    expect((await ask({ prompt: "hi" }, env({ OPENAI_API_KEY: undefined }))).isError).toBe(false);
    fetchMock.mockClear();
    expect((await ask({ prompt: "hi" }, env({ ANTHROPIC_API_KEY: undefined }))).isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports a rejected API key without repeating Anthropic's message", async () => {
    fetchMock.mockResolvedValueOnce(anthropicError(401, "authentication_error", `invalid x-api-key ${API_KEY}`));
    const { text, isError, raw } = await ask({ prompt: "hi" });
    expect(isError).toBe(true);
    expect(text).toContain("HTTP 401");
    expect(raw).not.toContain("sk-ant");
    expect(raw).not.toContain("invalid x-api-key");
  });

  it("reports a rate limit and an overloaded service", async () => {
    fetchMock.mockResolvedValueOnce(anthropicError(429, "rate_limit_error", "Number of request tokens has exceeded your rate limit"));
    expect((await ask({ prompt: "hi" })).text).toContain("HTTP 429");
    fetchMock.mockResolvedValueOnce(anthropicError(529, "overloaded_error", "Overloaded"));
    const overloaded = await ask({ prompt: "hi" });
    expect(overloaded.isError).toBe(true);
    expect(overloaded.text).toContain("HTTP 529");
  });

  it("reports server errors, including a non-JSON body", async () => {
    fetchMock.mockResolvedValueOnce(anthropicError(500, "api_error", `Internal error for key ${API_KEY}`));
    const first = await ask({ prompt: "hi" });
    expect(first.text).toContain("HTTP 500");
    expect(first.raw).not.toContain(API_KEY);
    fetchMock.mockResolvedValueOnce(new Response("<html>bad gateway</html>", { status: 502 }));
    const second = await ask({ prompt: "hi" });
    expect(second.text).toContain("HTTP 502");
    expect(second.raw).not.toContain("<html>");
  });

  it("passes on a sanitized explanation for a bad request", async () => {
    fetchMock.mockResolvedValueOnce(anthropicError(404, "not_found_error", `model: claude-default was not found (key ${API_KEY})`));
    const { text, isError, raw } = await ask({ prompt: "hi" });
    expect(isError).toBe(true);
    expect(text).toContain("HTTP 404");
    expect(text).toContain("was not found");
    expect(raw).not.toContain(API_KEY);
  });

  it("never retries a failed call", async () => {
    fetchMock.mockResolvedValue(anthropicError(529, "overloaded_error", "Overloaded"));
    await ask({ prompt: "hi" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports a timeout when the upstream call is aborted", async () => {
    fetchMock.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
        })
    );
    const started = Date.now();
    const { text, isError } = await ask({ prompt: "hi" }, env({ ANTHROPIC_TIMEOUT_MS: "1" })); // clamped up to 1 second
    expect(isError).toBe(true);
    expect(text).toContain("Anthropic did not answer within 1 seconds");
    expect(Date.now() - started).toBeLessThan(5000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports a network failure without internal detail", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError(`connect ECONNREFUSED 10.0.0.1 with ${API_KEY}`));
    const { text, isError, raw } = await ask({ prompt: "hi" });
    expect(isError).toBe(true);
    expect(text).toContain("Could not reach Anthropic");
    expect(raw).not.toContain("ECONNREFUSED");
    expect(raw).not.toContain(API_KEY);
  });
});

describe("ask_claude: response parsing", () => {
  it("joins several text blocks and ignores non-text blocks", async () => {
    fetchMock.mockResolvedValueOnce(
      anthropicOk("", {
        content: [
          { type: "thinking", thinking: "private reasoning" },
          { type: "text", text: "first" },
          { type: "tool_use", id: "t1", name: "x", input: {} },
          { type: "text", text: "second" },
        ],
      })
    );
    const { text, isError } = await ask({ prompt: "hi" });
    expect(isError).toBe(false);
    expect(text.startsWith("first\nsecond")).toBe(true);
    expect(text).not.toContain("private reasoning");
  });

  it("flags an answer cut off at the token limit", async () => {
    fetchMock.mockResolvedValueOnce(anthropicOk("partial", { stop_reason: "max_tokens" }));
    const { text, isError } = await ask({ prompt: "hi" });
    expect(isError).toBe(false);
    expect(text).toContain("cut off at the output-token limit");
  });

  it("flags a refusal", async () => {
    fetchMock.mockResolvedValueOnce(anthropicOk("", { content: [], stop_reason: "refusal" }));
    const { text, isError } = await ask({ prompt: "hi" });
    expect(isError).toBe(false);
    expect(text).toContain("declined to answer");
  });

  it("handles empty, missing and malformed content", async () => {
    const bodies = [{ content: [] }, {}, { content: "not an array" }, { content: [{ type: "text" }] }];
    for (const body of bodies) {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status: 200 }));
      const { text, isError } = await ask({ prompt: "hi" });
      expect(isError).toBe(false);
      expect(text).toContain("returned no text");
      expect(text).toContain("model: claude-default");
    }
    fetchMock.mockResolvedValueOnce(new Response("not json", { status: 200 }));
    expect((await ask({ prompt: "hi" })).text).toContain("returned no text");
  });
});

describe("ask_claude: credential and audience isolation", () => {
  const names = async (path: string, headers: Record<string, string> = {}) =>
    (await message(await rpc(path, toolsList, env(), headers))).result.tools.map((t: any) => t.name).sort();

  it("is offered only on the ChatGPT-facing endpoint", async () => {
    expect(await names(CHATGPT_PATH)).toEqual(["ask_claude", "ping"]);
    expect(await names("/chatgpt/mcp", { authorization: `Bearer ${CREDS.CHATGPT_BEARER_TOKEN}` })).toEqual(["ask_claude", "ping"]);
    expect(await names("/claude/mcp", { authorization: `Bearer ${CREDS.CLAUDE_BEARER_TOKEN}` })).toEqual(["ask_chatgpt", "ping"]);
  });

  it("cannot be called through the Claude-facing endpoint or the removed /mcp path", async () => {
    const attempts: [string, Record<string, string>][] = [
      ["/claude/mcp", { authorization: `Bearer ${CREDS.CLAUDE_BEARER_TOKEN}` }],
      [`/claude/mcp/${CREDS.CLAUDE_PATH_SECRET}`, {}],
    ];
    for (const [path, headers] of attempts) {
      const msg = await message(await rpc(path, call("ask_claude", { prompt: "hi" }), env(), headers));
      expect(msg.error ?? msg.result?.isError).toBeTruthy();
    }
    for (const credential of Object.values(CREDS)) {
      expect((await rpc(`/mcp/${credential}`, call("ask_claude", { prompt: "hi" }), env())).status).toBe(404);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects Claude-facing credentials on the ChatGPT-facing endpoint", async () => {
    for (const credential of [CREDS.CLAUDE_PATH_SECRET, CREDS.CLAUDE_BEARER_TOKEN]) {
      expect((await rpc(`/chatgpt/mcp/${credential}`, call("ask_claude", { prompt: "hi" }), env())).status).toBe(404);
      expect((await rpc("/chatgpt/mcp", call("ask_claude", { prompt: "hi" }), env(), { authorization: `Bearer ${credential}` })).status).toBe(404);
    }
    expect((await rpc("/chatgpt/mcp", call("ask_claude", { prompt: "hi" }), env())).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("each tool uses only its own provider's key and URL", async () => {
    await ask({ prompt: "hi" });
    const anthropicCall = sentRequest();
    expect(anthropicCall.url).toContain("api.anthropic.com");
    expect(JSON.stringify(anthropicCall.init)).not.toContain(OPENAI_KEY);

    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ status: "completed", output: [] }), { status: 200 }));
    await rpc("/claude/mcp", call("ask_chatgpt", { prompt: "hi" }), env(), { authorization: `Bearer ${CREDS.CLAUDE_BEARER_TOKEN}` });
    const openaiCall = sentRequest();
    expect(openaiCall.url).toContain("api.openai.com");
    expect(JSON.stringify(openaiCall.init)).not.toContain(API_KEY);
  });
});

describe("ask_claude: rate limiting", () => {
  const limiter = (limit: number) => {
    let used = 0;
    const keys: string[] = [];
    return {
      keys,
      limit: vi.fn(async ({ key }: { key: string }) => {
        keys.push(key);
        if (used >= limit) return { success: false };
        used++;
        return { success: true };
      }),
    };
  };

  it("allows five calls and refuses the sixth without calling Anthropic", async () => {
    const chatgpt = limiter(5);
    const e = env({ CHATGPT_RATE_LIMITER: chatgpt });
    for (let i = 0; i < 5; i++) expect((await ask({ prompt: "hi" }, e)).isError).toBe(false);
    const sixth = await ask({ prompt: "hi" }, e);
    expect(sixth.isError).toBe(true);
    expect(sixth.text).toContain("Rate limit reached");
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(chatgpt.keys.every((k) => k === "model-call:chatgpt")).toBe(true);
  });

  it("uses the ChatGPT-facing limiter, never the Claude-facing one", async () => {
    const chatgpt = limiter(5);
    const claude = limiter(0); // the Claude-facing allowance is already used up
    expect((await ask({ prompt: "hi" }, env({ CHATGPT_RATE_LIMITER: chatgpt, CLAUDE_RATE_LIMITER: claude }))).isError).toBe(false);
    expect(chatgpt.limit).toHaveBeenCalledTimes(1);
    expect(claude.limit).not.toHaveBeenCalled();
  });

  it("does not spend the allowance on invalid requests or missing configuration", async () => {
    const chatgpt = limiter(5);
    const withLimiter = (overrides: Partial<Env> = {}) => env({ CHATGPT_RATE_LIMITER: chatgpt, ...overrides });
    await ask({ prompt: "" }, withLimiter());
    await ask({ prompt: "x".repeat(MAX_PROMPT_CHARS + 1) }, withLimiter());
    await ask({ prompt: "hi", system: "x".repeat(4001) }, withLimiter());
    await ask({ prompt: "hi", max_output_tokens: 5000 }, withLimiter());
    await ask({ prompt: "hi", model: "not-allowed" }, withLimiter());
    await ask({ prompt: "hi" }, withLimiter({ ANTHROPIC_API_KEY: undefined }));
    await ask({ prompt: "hi" }, withLimiter({ ANTHROPIC_ALLOWED_MODELS: "" }));
    expect(chatgpt.limit).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses the call when the limiter itself fails", async () => {
    const broken = { limit: vi.fn(async () => { throw new Error("limiter down"); }) };
    const { text, isError } = await ask({ prompt: "hi" }, env({ CHATGPT_RATE_LIMITER: broken }));
    expect(isError).toBe(true);
    expect(text).toContain("rate limiter is unavailable");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("ask_claude: no secret leakage", () => {
  it("never returns either API key or any bridge credential on any error path", async () => {
    const outcomes = [
      () => anthropicError(401, "authentication_error", `bad key ${API_KEY}`),
      () => anthropicError(400, "invalid_request_error", `bad request x-api-key: ${API_KEY} Bearer ${OPENAI_KEY}`),
      () => anthropicError(403, "permission_error", `denied ${API_KEY}`),
      () => anthropicError(429, "rate_limit_error", `slow down ${API_KEY}`),
      () => anthropicError(500, "api_error", `boom ${API_KEY}`),
      () => anthropicError(529, "overloaded_error", `busy ${API_KEY}`),
    ];
    for (const make of outcomes) {
      fetchMock.mockResolvedValueOnce(make());
      const { raw, isError } = await ask({ prompt: "hi" });
      expect(isError).toBe(true);
      expect(raw).not.toContain(API_KEY);
      expect(raw).not.toContain(OPENAI_KEY);
      for (const credential of Object.values(CREDS)) expect(raw).not.toContain(credential);
    }
  });

  it("does not expose keys, credentials or the allowlist in listings or initialize", async () => {
    const init = await rpc(CHATGPT_PATH, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } }, env());
    const list = await rpc(CHATGPT_PATH, toolsList, env());
    const combined = (await init.text()) + (await list.text());
    for (const secret of [API_KEY, OPENAI_KEY, ...Object.values(CREDS)]) expect(combined).not.toContain(secret);
    expect(combined).not.toContain("claude-default");
  });
});

describe("ask_claude: the model-call report in the live log stream", () => {
  it("writes one line for one upstream call, naming only the tool, the outcome and the duration", async () => {
    await ask({ prompt: "A PROMPT THAT MUST NOT BE LOGGED", system: "A SYSTEM TEXT THAT MUST NOT BE LOGGED" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const lines = logLines();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toEqual({ bridge: "model-call", tool: "ask_claude", outcome: "ok", upstream_ms: expect.any(Number) });
  });

  it("carries no prompt, answer, model name, token count, key or credential", async () => {
    fetchMock.mockImplementation(async () => anthropicOk("AN ANSWER THAT MUST NOT BE LOGGED"));
    await ask({ prompt: "A PROMPT THAT MUST NOT BE LOGGED" });
    const line = logLines().join("\n");
    for (const forbidden of ["MUST NOT BE LOGGED", "model-default", "tokens", API_KEY, ...Object.values(CREDS)]) expect(line).not.toContain(forbidden);
  });

  it("reports a failed upstream call as failed, without the provider's message", async () => {
    fetchMock.mockImplementation(async () => anthropicError(500, "api_error", "PROVIDER MESSAGE THAT MUST NOT BE LOGGED"));
    const { isError } = await ask({ prompt: "hi" });
    expect(isError).toBe(true);
    const lines = logLines();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!).outcome).toBe("failed");
    expect(lines[0]).not.toContain("MUST NOT BE LOGGED");
  });

  it("writes nothing when no upstream call is made", async () => {
    await ask({ prompt: "hi" }, env({ ANTHROPIC_API_KEY: undefined }));
    await ask({ prompt: "hi", model: "not-an-allowed-model" });
    await ask({ prompt: "" });
    await rpc(CHATGPT_PATH, toolsList, env());
    await rpc(CHATGPT_PATH, call("ping", {}), env());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(logLines()).toHaveLength(0);
  });
});
