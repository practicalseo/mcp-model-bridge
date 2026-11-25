// Tests for ask_chatgpt and for audience isolation. OpenAI is always mocked:
// nothing here can reach the network, so nothing here can cost money.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HARD_MAX_OUTPUT_TOKENS, MAX_PROMPT_CHARS } from "../src/config";
import worker, { type Env } from "../src/index";
import { OPENAI_RESPONSES_URL, sanitize } from "../src/openai";

const API_KEY = "sk-test-FAKEKEY0123456789abcdefghijklmnopqrstuv";
const CREDS = {
  CLAUDE_PATH_SECRET: "claude-path-secret-0123456789abcdefghijklmn",
  CLAUDE_BEARER_TOKEN: "claude-bearer-token-0123456789abcdefghijklm",
  CHATGPT_PATH_SECRET: "chatgpt-path-secret-0123456789abcdefghijklm",
  CHATGPT_BEARER_TOKEN: "chatgpt-bearer-token-0123456789abcdefghijkl",
};
const BASE_ENV: Env = {
  ...CREDS,
  OPENAI_API_KEY: API_KEY,
  OPENAI_ALLOWED_MODELS: "model-default, model-other",
  OPENAI_MAX_OUTPUT_TOKENS: "500",
};
const ALL_SECRETS = [API_KEY, ...Object.values(CREDS)];
const ORIGIN = "http://worker.test";
const HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" };

/** A fresh copy each time, because handlers are cached per environment object. */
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

const claudeAuth = { authorization: `Bearer ${CREDS.CLAUDE_BEARER_TOKEN}` };
const toolsList = { jsonrpc: "2.0", id: 1, method: "tools/list" };
const call = (name: string, args: unknown) => ({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } });

/** Calls ask_chatgpt on the Claude-facing endpoint and returns the tool result (or JSON-RPC error). */
async function ask(args: Record<string, unknown>, e: Env = env()) {
  const res = await rpc("/claude/mcp", call("ask_chatgpt", args), e, claudeAuth);
  expect(res.status).toBe(200);
  const msg = await message(res);
  const text: string = msg.result?.content?.[0]?.text ?? msg.error?.message ?? "";
  return { msg, text, isError: Boolean(msg.error ?? msg.result?.isError), raw: JSON.stringify(msg) };
}

/** A successful Responses API reply. */
const openaiOk = (text = "bridge ok", extra: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({
      id: "resp_test",
      model: "model-default-2026-01-01",
      status: "completed",
      output: [
        { type: "reasoning", content: [] },
        { type: "message", content: [{ type: "output_text", text }] },
      ],
      usage: { input_tokens: 12, output_tokens: 3 },
      ...extra,
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );

const openaiError = (status: number, message: string) =>
  new Response(JSON.stringify({ error: { message, type: "error" } }), { status, headers: { "content-type": "application/json" } });

let fetchMock: ReturnType<typeof vi.fn>;
let consoleSpies: ReturnType<typeof vi.spyOn>[];

beforeEach(() => {
  fetchMock = vi.fn(async () => openaiOk());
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

/** The single request the mock received, parsed. */
function sentRequest() {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return { url, init, headers: new Headers(init.headers), body: JSON.parse(init.body as string) };
}

describe("ask_chatgpt: successful call", () => {
  it("sends one well-formed request to OpenAI and returns the answer", async () => {
    const { text, isError } = await ask({ prompt: "Reply with exactly: bridge ok", system: "Be terse." });
    expect(isError).toBe(false);
    expect(text).toContain("bridge ok");
    expect(text).toContain("model: model-default-2026-01-01");
    expect(text).toContain("tokens: 12 in, 3 out");

    const { url, init, headers, body } = sentRequest();
    expect(url).toBe(OPENAI_RESPONSES_URL);
    expect(init.method).toBe("POST");
    expect(headers.get("authorization")).toBe(`Bearer ${API_KEY}`);
    expect(body).toEqual({
      model: "model-default",
      input: "Reply with exactly: bridge ok",
      instructions: "Be terse.",
      max_output_tokens: 500,
      store: false,
    });
  });

  it("never sends tools, web search or conversation chaining", async () => {
    await ask({ prompt: "hi", web_search: true, previous_response_id: "resp_1", tools: [{ type: "mcp" }] });
    const { body } = sentRequest();
    expect(Object.keys(body).sort()).toEqual(["input", "max_output_tokens", "model", "store"]);
    expect(body.store).toBe(false);
  });

  it("stores responses only when the owner opts in", async () => {
    await ask({ prompt: "hi" }, env({ OPENAI_STORE: "true" }));
    expect(sentRequest().body.store).toBe(true);
  });

  it("is annotated as a non-read-only, open-world tool", async () => {
    const res = await rpc("/claude/mcp", toolsList, env(), claudeAuth);
    const tool = (await message(res)).result.tools.find((t: any) => t.name === "ask_chatgpt");
    expect(tool.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true });
    expect(tool.inputSchema.required).toEqual(["prompt"]);
    expect(Object.keys(tool.inputSchema.properties).sort()).toEqual(["max_output_tokens", "model", "prompt", "system"]);
  });
});

describe("ask_chatgpt: model allowlist", () => {
  it("uses the first allowed model by default", async () => {
    await ask({ prompt: "hi" });
    expect(sentRequest().body.model).toBe("model-default");
  });

  it("accepts another allowed model", async () => {
    await ask({ prompt: "hi", model: "model-other" });
    expect(sentRequest().body.model).toBe("model-other");
  });

  it("refuses a model that is not allowed, without calling OpenAI", async () => {
    const { text, isError } = await ask({ prompt: "hi", model: "expensive-model" });
    expect(isError).toBe(true);
    expect(text).toContain("not allowed");
    expect(text).toContain("model-default, model-other");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses every call when no models are allowed", async () => {
    for (const value of [undefined, "", " , "]) {
      const { text, isError } = await ask({ prompt: "hi" }, env({ OPENAI_ALLOWED_MODELS: value }));
      expect(isError).toBe(true);
      expect(text).toContain("not configured");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("ask_chatgpt: output-token limits", () => {
  it("lets the caller ask for fewer tokens than the owner's cap", async () => {
    await ask({ prompt: "hi", max_output_tokens: 64 });
    expect(sentRequest().body.max_output_tokens).toBe(64);
  });

  it("never exceeds the owner's cap", async () => {
    await ask({ prompt: "hi", max_output_tokens: 4000 });
    expect(sentRequest().body.max_output_tokens).toBe(500);
  });

  it("never exceeds the hard ceiling, whatever the environment says", async () => {
    await ask({ prompt: "hi" }, env({ OPENAI_MAX_OUTPUT_TOKENS: "999999" }));
    expect(sentRequest().body.max_output_tokens).toBe(HARD_MAX_OUTPUT_TOKENS);
  });

  it("falls back to a safe default when the setting is missing or invalid", async () => {
    await ask({ prompt: "hi" }, env({ OPENAI_MAX_OUTPUT_TOKENS: "not-a-number" }));
    expect(sentRequest().body.max_output_tokens).toBe(1024);
  });

  it("rejects a request above the hard ceiling at the schema level", async () => {
    const { isError } = await ask({ prompt: "hi", max_output_tokens: HARD_MAX_OUTPUT_TOKENS + 1 });
    expect(isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("tells the caller when the answer was cut off", async () => {
    fetchMock.mockResolvedValueOnce(openaiOk("partial", { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }));
    const { text, isError } = await ask({ prompt: "hi" });
    expect(isError).toBe(false);
    expect(text).toContain("cut off at the output-token limit");
  });
});

describe("ask_chatgpt: prompt-size limits", () => {
  it("accepts a prompt at the limit", async () => {
    const { isError } = await ask({ prompt: "x".repeat(MAX_PROMPT_CHARS) });
    expect(isError).toBe(false);
  });

  it("rejects a prompt over the limit, without calling OpenAI", async () => {
    const { isError } = await ask({ prompt: "x".repeat(MAX_PROMPT_CHARS + 1) });
    expect(isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an empty or missing prompt and an oversized system instruction", async () => {
    expect((await ask({ prompt: "" })).isError).toBe(true);
    expect((await ask({})).isError).toBe(true);
    expect((await ask({ prompt: "hi", system: "x".repeat(4001) })).isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("ask_chatgpt: configuration and upstream failures", () => {
  it("reports a missing API key without calling anything", async () => {
    const { text, isError } = await ask({ prompt: "hi" }, env({ OPENAI_API_KEY: undefined }));
    expect(isError).toBe(true);
    expect(text).toContain("not configured");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports a rejected API key without repeating OpenAI's message", async () => {
    fetchMock.mockResolvedValueOnce(openaiError(401, `Incorrect API key provided: sk-test-FAK*******rstuv. Find your key at platform.openai.com.`));
    const { text, isError, raw } = await ask({ prompt: "hi" });
    expect(isError).toBe(true);
    expect(text).toContain("HTTP 401");
    expect(raw).not.toContain("sk-");
    expect(raw).not.toContain("Incorrect API key");
  });

  it("reports a rate limit or quota error", async () => {
    fetchMock.mockResolvedValueOnce(openaiError(429, "You exceeded your current quota."));
    const { text, isError } = await ask({ prompt: "hi" });
    expect(isError).toBe(true);
    expect(text).toContain("HTTP 429");
  });

  it("passes on a sanitized explanation for a bad request", async () => {
    fetchMock.mockResolvedValueOnce(openaiError(400, `The model does not exist. Key ${API_KEY} was used.`));
    const { text, isError, raw } = await ask({ prompt: "hi" });
    expect(isError).toBe(true);
    expect(text).toContain("HTTP 400");
    expect(text).toContain("The model does not exist");
    expect(raw).not.toContain(API_KEY);
  });

  it("reports an OpenAI server error and a non-JSON error body", async () => {
    fetchMock.mockResolvedValueOnce(new Response("<html>bad gateway</html>", { status: 502 }));
    const { text, isError, raw } = await ask({ prompt: "hi" });
    expect(isError).toBe(true);
    expect(text).toContain("HTTP 502");
    expect(raw).not.toContain("<html>");
  });

  it("reports a timeout when the upstream call is aborted", async () => {
    fetchMock.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
        })
    );
    const started = Date.now();
    const { text, isError } = await ask({ prompt: "hi" }, env({ OPENAI_TIMEOUT_MS: "1" })); // clamped up to 1 second
    expect(isError).toBe(true);
    expect(text).toContain("did not answer within 1 seconds");
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("reports a network failure without internal detail", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError(`connect ECONNREFUSED 10.0.0.1 with ${API_KEY}`));
    const { text, isError, raw } = await ask({ prompt: "hi" });
    expect(isError).toBe(true);
    expect(text).toContain("Could not reach OpenAI");
    expect(raw).not.toContain("ECONNREFUSED");
    expect(raw).not.toContain(API_KEY);
  });

  it("handles a success reply with no text", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ status: "completed", output: [] }), { status: 200 }));
    const { text, isError } = await ask({ prompt: "hi" });
    expect(isError).toBe(false);
    expect(text).toContain("returned no text");
  });
});

describe("no secrets in responses", () => {
  it("never returns the API key or any bridge credential, in success or failure", async () => {
    const outcomes = [
      () => openaiOk(`echo ${API_KEY}`).clone(),
      () => openaiError(401, `bad key ${API_KEY}`),
      () => openaiError(400, `bad request Bearer ${API_KEY}`),
      () => openaiError(429, "slow down"),
      () => openaiError(500, `boom ${API_KEY}`),
    ];
    for (const [i, make] of outcomes.entries()) {
      fetchMock.mockResolvedValueOnce(make());
      const { raw } = await ask({ prompt: "hi" });
      // A model that echoes the key in its own answer is the one case passed through verbatim.
      if (i > 0) expect(raw).not.toContain(API_KEY);
      for (const credential of Object.values(CREDS)) expect(raw).not.toContain(credential);
    }
  });

  it("sanitize() removes keys and bearer values and truncates long text", () => {
    expect(sanitize(`key ${API_KEY} here`, API_KEY)).toBe("key [redacted] here");
    expect(sanitize("used sk-proj-abc123DEF456 today")).toBe("used [redacted] today");
    expect(sanitize("Authorization: Bearer abc.def.ghi")).toBe("Authorization: Bearer [redacted]");
    expect(sanitize("x".repeat(1000)).length).toBeLessThanOrEqual(303);
  });

  it("does not expose configuration in tool listings or initialize", async () => {
    const init = await rpc("/claude/mcp", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } }, env(), claudeAuth);
    const list = await rpc("/claude/mcp", toolsList, env(), claudeAuth);
    const combined = (await init.text()) + (await list.text());
    for (const secret of ALL_SECRETS) expect(combined).not.toContain(secret);
    expect(combined).not.toContain("model-default");
  });
});

describe("audience isolation", () => {
  const names = async (path: string, headers: Record<string, string>, e: Env = env()) => {
    const res = await rpc(path, toolsList, e, headers);
    expect(res.status).toBe(200);
    return (await message(res)).result.tools.map((t: any) => t.name).sort();
  };

  it("exposes ask_chatgpt only on the Claude-facing endpoint", async () => {
    expect(await names("/claude/mcp", claudeAuth)).toEqual(["ask_chatgpt", "ping"]);
    expect(await names(`/claude/mcp/${CREDS.CLAUDE_PATH_SECRET}`, {})).toEqual(["ask_chatgpt", "ping"]);
    // The ChatGPT-facing endpoint offers ask_claude instead, and never ask_chatgpt.
    expect(await names(`/chatgpt/mcp/${CREDS.CHATGPT_PATH_SECRET}`, {})).toEqual(["ask_claude", "ping"]);
    expect(await names("/chatgpt/mcp", { authorization: `Bearer ${CREDS.CHATGPT_BEARER_TOKEN}` })).toEqual(["ask_claude", "ping"]);
  });

  it("cannot call ask_chatgpt through the ChatGPT-facing endpoint or the removed /mcp path", async () => {
    const msg = await message(await rpc(`/chatgpt/mcp/${CREDS.CHATGPT_PATH_SECRET}`, call("ask_chatgpt", { prompt: "hi" }), env()));
    expect(msg.error ?? msg.result?.isError).toBeTruthy();
    for (const credential of Object.values(CREDS)) {
      expect((await rpc(`/mcp/${credential}`, call("ask_chatgpt", { prompt: "hi" }), env())).status).toBe(404);
      expect((await rpc("/mcp", call("ask_chatgpt", { prompt: "hi" }), env(), { authorization: `Bearer ${credential}` })).status).toBe(404);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects every credential on every endpoint except its own", async () => {
    const endpoints = { claude: "/claude/mcp", chatgpt: "/chatgpt/mcp" } as const;
    const owners = {
      CLAUDE_PATH_SECRET: "claude", CLAUDE_BEARER_TOKEN: "claude",
      CHATGPT_PATH_SECRET: "chatgpt", CHATGPT_BEARER_TOKEN: "chatgpt",
    } as const;
    for (const [name, credential] of Object.entries(CREDS)) {
      for (const [audience, base] of Object.entries(endpoints)) {
        const isBearer = name.includes("BEARER");
        const asPath = await rpc(`${base}/${credential}`, toolsList, env());
        const asHeader = await rpc(base, toolsList, env(), { authorization: `Bearer ${credential}` });
        const own = owners[name as keyof typeof owners] === audience;
        expect(asPath.status).toBe(own && !isBearer ? 200 : 404);
        expect(asHeader.status).toBe(own && isBearer ? 200 : 404);
      }
    }
  });

  it("fails closed everywhere when two audiences share a credential", async () => {
    const shared = env({ CHATGPT_PATH_SECRET: CREDS.CLAUDE_PATH_SECRET });
    expect((await rpc(`/claude/mcp/${CREDS.CLAUDE_PATH_SECRET}`, toolsList, shared)).status).toBe(503);
    expect((await rpc(`/chatgpt/mcp/${CREDS.CLAUDE_PATH_SECRET}`, toolsList, shared)).status).toBe(503);
    const sharedToken = env({ CLAUDE_BEARER_TOKEN: CREDS.CHATGPT_BEARER_TOKEN });
    expect((await rpc("/claude/mcp", toolsList, sharedToken, { authorization: `Bearer ${CREDS.CHATGPT_BEARER_TOKEN}` })).status).toBe(503);
    expect((await rpc(`/chatgpt/mcp/${CREDS.CHATGPT_PATH_SECRET}`, toolsList, sharedToken)).status).toBe(503);
  });

  it("turns off only the audience that has no credentials", async () => {
    const noClaude = env({ CLAUDE_PATH_SECRET: undefined, CLAUDE_BEARER_TOKEN: undefined });
    expect((await rpc("/claude/mcp", toolsList, noClaude, claudeAuth)).status).toBe(503);
    expect((await rpc(`/chatgpt/mcp/${CREDS.CHATGPT_PATH_SECRET}`, toolsList, noClaude)).status).toBe(200);
  });

  it("applies the Origin policy and body limit on the new endpoints", async () => {
    expect((await rpc("/claude/mcp", toolsList, env(), { ...claudeAuth, origin: "https://evil.example" })).status).toBe(403);
    const big = await rpc("/claude/mcp", call("ask_chatgpt", { prompt: "x".repeat(70 * 1024) }), env(), claudeAuth);
    expect(big.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still answers ping on the Claude-facing endpoint without any outbound call", async () => {
    const msg = await message(await rpc("/claude/mcp", call("ping", {}), env(), claudeAuth));
    expect(msg.result.content[0].text).toBe("pong");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("rate limiting of model calls", () => {
  /** A stand-in for Cloudflare's binding: allows `limit` calls, then refuses. */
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

  it("allows five model calls and refuses the sixth without calling OpenAI", async () => {
    const claude = limiter(5);
    const e = env({ CLAUDE_RATE_LIMITER: claude });
    for (let i = 0; i < 5; i++) expect((await ask({ prompt: "hi" }, e)).isError).toBe(false);
    const sixth = await ask({ prompt: "hi" }, e);
    expect(sixth.isError).toBe(true);
    expect(sixth.text).toContain("Rate limit reached");
    expect(sixth.text).toContain("No model call was made");
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(claude.keys.every((k) => k === "model-call:claude")).toBe(true);
  });

  it("uses a separate limiter for each audience", async () => {
    const claude = limiter(5);
    const chatgpt = limiter(0); // the ChatGPT-facing allowance is already used up
    const e = env({ CLAUDE_RATE_LIMITER: claude, CHATGPT_RATE_LIMITER: chatgpt });
    expect((await ask({ prompt: "hi" }, e)).isError).toBe(false);
    expect(claude.limit).toHaveBeenCalledTimes(1);
    expect(chatgpt.limit).not.toHaveBeenCalled();
  });

  it("does not spend the allowance on requests that were never going to be sent", async () => {
    const claude = limiter(5);
    const e = env({ CLAUDE_RATE_LIMITER: claude });
    await ask({ prompt: "hi", model: "not-allowed" }, e);
    await ask({ prompt: "" }, e);
    await ask({ prompt: "x".repeat(MAX_PROMPT_CHARS + 1) }, e);
    expect(claude.limit).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never rate-limits ping or protocol requests", async () => {
    const claude = limiter(0);
    const e = env({ CLAUDE_RATE_LIMITER: claude });
    for (let i = 0; i < 8; i++) {
      expect((await message(await rpc("/claude/mcp", call("ping", {}), e, claudeAuth))).result.content[0].text).toBe("pong");
      expect((await rpc("/claude/mcp", toolsList, e, claudeAuth)).status).toBe(200);
    }
    expect(claude.limit).not.toHaveBeenCalled();
  });

  it("refuses the call when the limiter itself fails", async () => {
    const broken = { limit: vi.fn(async () => { throw new Error(`limiter down ${API_KEY}`); }) };
    const { text, isError, raw } = await ask({ prompt: "hi" }, env({ CLAUDE_RATE_LIMITER: broken }));
    expect(isError).toBe(true);
    expect(text).toContain("rate limiter is unavailable");
    expect(raw).not.toContain(API_KEY);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not spend the allowance when the tool is not configured", async () => {
    const claude = limiter(5);
    await ask({ prompt: "hi" }, env({ CLAUDE_RATE_LIMITER: claude, OPENAI_API_KEY: undefined }));
    await ask({ prompt: "hi" }, env({ CLAUDE_RATE_LIMITER: claude, OPENAI_API_KEY: "" }));
    await ask({ prompt: "hi" }, env({ CLAUDE_RATE_LIMITER: claude, OPENAI_ALLOWED_MODELS: "" }));
    expect(claude.limit).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allows calls when the owner has removed the limiter binding", async () => {
    expect((await ask({ prompt: "hi" }, env({ CLAUDE_RATE_LIMITER: undefined }))).isError).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports the upstream time in the tool output", async () => {
    const { text } = await ask({ prompt: "hi" });
    expect(text).toMatch(/upstream time: \d+ ms/);
  });
});

describe("ask_chatgpt: the model-call report in the live log stream", () => {
  it("writes one line for one upstream call, naming only the tool, the outcome and the duration", async () => {
    await ask({ prompt: "A PROMPT THAT MUST NOT BE LOGGED", system: "A SYSTEM TEXT THAT MUST NOT BE LOGGED" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const lines = logLines();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toEqual({ bridge: "model-call", tool: "ask_chatgpt", outcome: "ok", upstream_ms: expect.any(Number) });
  });

  it("carries no prompt, answer, model name, token count, key or credential", async () => {
    fetchMock.mockImplementation(async () => openaiOk("AN ANSWER THAT MUST NOT BE LOGGED"));
    await ask({ prompt: "A PROMPT THAT MUST NOT BE LOGGED" });
    const line = logLines().join("\n");
    for (const forbidden of ["MUST NOT BE LOGGED", "model-default", "tokens", ...ALL_SECRETS]) expect(line).not.toContain(forbidden);
  });

  it("reports a failed upstream call as failed, without the provider's message", async () => {
    fetchMock.mockImplementation(async () => openaiError(500, "PROVIDER MESSAGE THAT MUST NOT BE LOGGED"));
    const { isError } = await ask({ prompt: "hi" });
    expect(isError).toBe(true);
    const lines = logLines();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!).outcome).toBe("failed");
    expect(lines[0]).not.toContain("MUST NOT BE LOGGED");
  });

  it("writes nothing when no upstream call is made", async () => {
    await ask({ prompt: "hi" }, env({ OPENAI_API_KEY: undefined }));
    await ask({ prompt: "hi", model: "not-an-allowed-model" });
    await ask({ prompt: "" });
    await rpc("/claude/mcp", toolsList, env(), { authorization: `Bearer ${CREDS.CLAUDE_BEARER_TOKEN}` });
    await rpc("/claude/mcp", call("ping", {}), env(), { authorization: `Bearer ${CREDS.CLAUDE_BEARER_TOKEN}` });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(logLines()).toHaveLength(0);
  });
});
