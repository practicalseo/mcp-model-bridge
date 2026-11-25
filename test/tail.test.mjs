// How `npm run watch` reads Cloudflare's live log stream. Pure-logic tests.
import { describe, expect, it } from "vitest";
import { MODEL_CALL_MARKER as WORKER_MARKER } from "../src/tools/modelTool";
import { MODEL_CALL_MARKER, describeEvent, extractObjects, formatRow, isRequestEvent, modelCallsIn, summarize } from "../scripts/tail-lib.mjs";

const report = (tool, outcome = "ok", upstream_ms = 2395) => JSON.stringify({ bridge: "model-call", tool, outcome, upstream_ms });
const event = ({ path = "/claude/mcp", cpu = 3, wall = 5, logs = [], outcome = "ok" } = {}) => ({
  outcome,
  cpuTime: cpu,
  wallTime: wall,
  eventTimestamp: Date.UTC(2026, 10, 24, 23, 40, 51),
  logs: logs.map((message) => ({ message: [message], level: "log", timestamp: 0 })),
  event: { request: { url: `https://bridge.example-sub.workers.dev${path}`, method: "POST", headers: {} } },
});

describe("identifying model calls", () => {
  it("uses the same marker as the Worker", () => {
    expect(MODEL_CALL_MARKER).toBe(WORKER_MARKER);
  });

  it("recognises a call the Worker reported", () => {
    expect(modelCallsIn(event({ wall: 2400, logs: [report("ask_chatgpt")] }))).toEqual([{ tool: "ask_chatgpt", outcome: "ok", upstreamMs: 2395 }]);
  });

  it("recognises a reported call however short it was", () => {
    const row = describeEvent(event({ wall: 40, logs: [report("ask_claude", "ok", 31)] }));
    expect(row.modelCalls).toEqual([{ tool: "ask_claude", outcome: "ok", upstreamMs: 31 }]);
    expect(formatRow(row)).toContain("MODEL CALL ATTEMPT ask_claude ok, upstream 31 ms");
  });

  it("recognises a failed call", () => {
    expect(modelCallsIn(event({ logs: [report("ask_chatgpt", "failed", 120)] }))[0]).toMatchObject({ outcome: "failed" });
  });

  it("never calls a request a model call because it was slow", () => {
    const row = describeEvent(event({ path: "/chatgpt/mcp/REDACTED", wall: 60000 }));
    expect(row.modelCalls).toEqual([]);
    expect(formatRow(row)).not.toContain("MODEL CALL");
  });

  it("never calls a request a model call because of its endpoint, method or CPU time", () => {
    for (const path of ["/claude/mcp", "/chatgpt/mcp/REDACTED"]) {
      expect(describeEvent(event({ path, cpu: 25, wall: 900 })).modelCalls).toEqual([]);
    }
  });

  it.each([
    ["text that only mentions the marker", "model-call happened"],
    ["JSON with a different marker", JSON.stringify({ bridge: "something-else", tool: "ask_chatgpt", outcome: "ok" })],
    ["JSON without a tool", JSON.stringify({ bridge: "model-call", outcome: "ok" })],
    ["an unknown outcome", JSON.stringify({ bridge: "model-call", tool: "ask_chatgpt", outcome: "maybe" })],
    ["broken JSON", '{"bridge":"model-call","tool":'],
    ["an unrelated log line", "hello"],
  ])("ignores %s", (_label, line) => {
    expect(modelCallsIn(event({ logs: [line] }))).toEqual([]);
  });

  it("copes with events that have no logs, or logs in an unexpected form", () => {
    expect(modelCallsIn({ outcome: "ok" })).toEqual([]);
    expect(modelCallsIn({ outcome: "ok", logs: "nope" })).toEqual([]);
    expect(modelCallsIn({ outcome: "ok", logs: [null, { message: null }, { message: report("ask_chatgpt") }] })).toHaveLength(1);
  });
});

describe("summary", () => {
  it("lists reported calls with their CPU time", () => {
    const rows = [event({ cpu: 1 }), event({ cpu: 3, wall: 2400, logs: [report("ask_chatgpt")] })].map((e) => describeEvent(e));
    const text = summarize(rows).join("\n");
    expect(text).toContain("2 request(s) seen.");
    expect(text).toContain("Upstream model-call attempts reported by the Worker: 1");
    expect(text).toContain("ask_chatgpt ok  cpu 3 ms, wall 2400 ms, upstream 2395 ms");
    expect(text).not.toContain("no model-call report was observed");
  });

  it("says neutrally that no report was observed for a slow request", () => {
    const text = summarize([describeEvent(event({ wall: 2400 }))]).join("\n");
    expect(text).toContain("Upstream model-call attempts reported by the Worker: none");
    expect(text).toContain("1 request(s) waited more than 500 ms and no model-call report was observed for them.");
    expect(text).toContain("They are not counted as model calls, and this does not show whether one was made.");
  });

  it("draws no conclusion about the deployed version and never recommends a redeploy", () => {
    const quiet = summarize([describeEvent(event({ wall: 2400 }))]).join("\n");
    const mixed = summarize([describeEvent(event({ wall: 2400 })), describeEvent(event({ wall: 2400, logs: [report("ask_chatgpt")] }))]).join("\n");
    for (const text of [quiet, mixed, summarize([]).join("\n")]) {
      expect(text).not.toMatch(/deploy|older|before this version|update it/i);
    }
  });

  it("always says the stream can be incomplete and that the provider's records decide billing", () => {
    for (const rows of [[], [describeEvent(event({ wall: 2400, logs: [report("ask_chatgpt")] }))]]) {
      const text = summarize(rows).join("\n");
      expect(text).toContain("The live stream can be incomplete");
      expect(text).toContain("An attempt is not a bill. Your provider's usage page is the record of what was charged.");
    }
  });

  it("calls a report an attempt, not a billed call", () => {
    const text = [formatRow(describeEvent(event({ logs: [report("ask_chatgpt", "failed", 90)] }))), ...summarize([describeEvent(event({ logs: [report("ask_chatgpt", "failed", 90)] }))])].join("\n");
    expect(text).toContain("MODEL CALL ATTEMPT ask_chatgpt failed");
    expect(text).not.toMatch(/billable|billed call/i);
  });
});

describe("reading the stream", () => {
  it("finds objects that span several lines and ignores text around them", () => {
    const text = `banner line\n${JSON.stringify(event(), null, 2)}\nnoise\n${JSON.stringify(event({ cpu: 9 }), null, 2)}\n`;
    const { found, rest } = extractObjects(text);
    expect(found.map((e) => e.cpuTime)).toEqual([3, 9]);
    expect(rest.includes("{")).toBe(false);
  });

  it("keeps an unfinished object for the next chunk", () => {
    const whole = JSON.stringify(event({ logs: [report("ask_chatgpt")] }), null, 2);
    const cut = Math.floor(whole.length / 2);
    const first = extractObjects(whole.slice(0, cut));
    expect(first.found).toEqual([]);
    const second = extractObjects(first.rest + whole.slice(cut));
    expect(second.found).toHaveLength(1);
    expect(modelCallsIn(second.found[0])).toHaveLength(1);
  });

  it("is not confused by braces inside strings", () => {
    const { found } = extractObjects(JSON.stringify({ outcome: "ok", note: 'a } and a { and a " quote'  }));
    expect(found).toHaveLength(1);
  });

  it("tells request events from other objects", () => {
    expect(isRequestEvent(event())).toBe(true);
    expect(isRequestEvent({ hello: 1 })).toBe(false);
    expect(isRequestEvent(null)).toBe(false);
  });

  it("applies the redaction it is given to the path", () => {
    const row = describeEvent(event({ path: "/chatgpt/mcp/abc123" }), (p) => p.replace("abc123", "<hidden>"));
    expect(row.path).toBe("/chatgpt/mcp/<hidden>");
  });
});
