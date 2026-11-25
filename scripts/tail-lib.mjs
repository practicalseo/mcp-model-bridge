// Reads Cloudflare's live log stream (`wrangler tail --format json`).
// Pure functions, so they can be tested without Cloudflare.

/** The marker the Worker writes for each upstream model call (src/tools/modelTool.ts). */
export const MODEL_CALL_MARKER = "model-call";

/**
 * Pulls every complete top-level JSON object out of a chunk of stream text.
 * Wrangler prints each event as an object that may span several lines, and a
 * chunk can end in the middle of one. Returns the objects found and the
 * unfinished remainder, to be put in front of the next chunk.
 */
export function extractObjects(text) {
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
  return { found, rest: start >= 0 ? text.slice(start) : text.slice(end) };
}

/** True for an object that is a request event from the stream. */
export const isRequestEvent = (e) => !!e && typeof e === "object" && "outcome" in e;

/**
 * The upstream model-call attempts a request made, as reported by the Worker
 * itself. This is the only evidence used: a request is never called a model
 * call because of how long it took, which endpoint it used, or anything else.
 *
 * A report means the Worker sent one request to a model provider and whether
 * the provider answered successfully. It does not say what was billed; only
 * the provider's usage records do.
 * Returns [{ tool, outcome, upstreamMs }], normally with zero or one entry.
 */
export function modelCallsIn(event) {
  const calls = [];
  for (const entry of Array.isArray(event?.logs) ? event.logs : []) {
    const parts = Array.isArray(entry?.message) ? entry.message : [entry?.message];
    for (const part of parts) {
      if (typeof part !== "string" || !part.includes(MODEL_CALL_MARKER)) continue;
      let report;
      try { report = JSON.parse(part); } catch { continue; }
      if (!report || report.bridge !== MODEL_CALL_MARKER || typeof report.tool !== "string") continue;
      if (report.outcome !== "ok" && report.outcome !== "failed") continue;
      calls.push({ tool: report.tool, outcome: report.outcome, upstreamMs: Number.isFinite(report.upstream_ms) ? report.upstream_ms : null });
    }
  }
  return calls;
}

/** One stream event reduced to what `npm run watch` shows. `redactPath` removes credentials. */
export function describeEvent(event, redactPath = (p) => p) {
  const request = event.event?.request;
  let path = "(no url)";
  try { if (request?.url) path = redactPath(new URL(request.url).pathname); } catch { /* keep the placeholder */ }
  return {
    time: new Date(event.eventTimestamp ?? Date.now()).toISOString().slice(11, 19),
    method: request?.method ?? "",
    path,
    outcome: String(event.outcome),
    cpu: typeof event.cpuTime === "number" ? event.cpuTime : null,
    wall: typeof event.wallTime === "number" ? event.wallTime : null,
    modelCalls: modelCallsIn(event),
  };
}

/** The line printed for one request. */
export function formatRow(row) {
  const base = `${row.time}  ${row.method.padEnd(4)} ${row.path.padEnd(28)} ${row.outcome.padEnd(9)} cpu ${row.cpu ?? "?"} ms   wall ${row.wall ?? "?"} ms`;
  const calls = row.modelCalls.map((c) => `MODEL CALL ATTEMPT ${c.tool} ${c.outcome}${c.upstreamMs === null ? "" : `, upstream ${c.upstreamMs} ms`}`);
  return calls.length ? `${base}   <- ${calls.join("; ")}` : base;
}

/** How long a request must have waited before the summary mentions it as unexplained. */
export const SLOW_WALL_MS = 500;

/** The closing lines for a set of rows. */
export function summarize(rows) {
  const lines = [`${rows.length} request(s) seen.`];
  const cpu = rows.map((r) => r.cpu).filter((n) => n !== null).sort((a, b) => a - b);
  if (cpu.length) lines.push(`CPU time: median ${cpu[Math.floor(cpu.length / 2)]} ms, max ${cpu[cpu.length - 1]} ms (free plan limit: 10 ms)`);
  const calls = rows.flatMap((r) => r.modelCalls.map((c) => ({ ...c, row: r })));
  if (calls.length) {
    lines.push(`Upstream model-call attempts reported by the Worker: ${calls.length}`);
    for (const c of calls) lines.push(`  ${c.row.time}  ${c.tool} ${c.outcome}  cpu ${c.row.cpu ?? "?"} ms, wall ${c.row.wall ?? "?"} ms${c.upstreamMs === null ? "" : `, upstream ${c.upstreamMs} ms`}`);
  } else {
    lines.push("Upstream model-call attempts reported by the Worker: none in the requests seen.");
  }
  const unexplained = rows.filter((r) => !r.modelCalls.length && r.wall !== null && r.wall > SLOW_WALL_MS);
  if (unexplained.length) {
    lines.push(`${unexplained.length} request(s) waited more than ${SLOW_WALL_MS} ms and no model-call report was observed for them. They are not counted as model calls, and this does not show whether one was made.`);
  }
  lines.push(
    "The live stream can be incomplete: it may miss requests or their reports, so an attempt that is not listed may still have happened.",
    "An attempt is not a bill. Your provider's usage page is the record of what was charged."
  );
  return lines;
}
