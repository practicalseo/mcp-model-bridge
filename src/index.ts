// Worker entry point: routing, authentication, Origin policy and request limits.
// Nothing here logs or echoes the request URL or headers, because they carry
// the credentials. (The only log line in the Worker is the content-free
// model-call report in tools/modelTool.ts.)
import { constantTimeEqual, isUsableBearerToken, isUsableSecret, parseBearer } from "./auth";
import { AUDIENCES, type Audience, type Env, MAX_BODY_BYTES } from "./config";
import { handlerFor } from "./mcp";

export type { Env };

function plain(status: number, text: string): Response {
  return new Response(text, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

const notFound = () => plain(404, "Not found");
const unavailable = () => plain(503, "Service unavailable");

interface Route {
  audience: Audience;
  /** The secret presented in the path, or null when the request uses the header route. */
  pathCredential: string | null;
}

/** Maps a URL path to an audience and authentication method, or null for unknown paths. */
function matchRoute(path: string): Route | null {
  for (const audience of Object.keys(AUDIENCES) as Audience[]) {
    const base = `${AUDIENCES[audience].prefix}/mcp`;
    if (path === base) return { audience, pathCredential: null };
    if (path.startsWith(`${base}/`)) return { audience, pathCredential: path.slice(base.length + 1) };
  }
  return null;
}

/** Every usable credential across all audiences, for the distinctness check. */
function usableCredentials(env: Env): string[] {
  const all: string[] = [];
  for (const config of Object.values(AUDIENCES)) {
    const secret = env[config.pathSecret];
    const token = env[config.bearerToken];
    if (isUsableSecret(secret)) all.push(secret);
    if (isUsableBearerToken(token)) all.push(token);
  }
  return all;
}

/**
 * Origin policy. MCP clients that run on a server or in a terminal (ChatGPT,
 * claude.ai, Claude Code) send no Origin header and are allowed. A request that
 * does carry one comes from a web page, and is refused unless that origin is
 * listed in ALLOWED_ORIGINS. No CORS headers are ever sent, so a page could not
 * read a response anyway.
 */
function originAllowed(request: Request, env: Env): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return true;
  const allowed = (env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  return allowed.includes(origin);
}

/**
 * Read the request body, giving up as soon as it passes the limit.
 * Returns null when the body is too large.
 */
async function readBodyCapped(request: Request, limit: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // Health check: confirms the Worker is up and reveals nothing else.
    if (path === "/") {
      return request.method === "GET" || request.method === "HEAD" ? plain(200, "ok") : notFound();
    }

    const route = matchRoute(path);
    if (!route) return notFound();

    // Fail closed. Each audience and method works only with a usable credential
    // of its own. Any two credentials sharing a value turns every endpoint off,
    // because audiences would no longer be isolated from each other.
    const config = AUDIENCES[route.audience];
    const rawSecret = env[config.pathSecret];
    const rawToken = env[config.bearerToken];
    const pathSecret = isUsableSecret(rawSecret) ? rawSecret : null;
    const bearerToken = isUsableBearerToken(rawToken) ? rawToken : null;
    if (!pathSecret && !bearerToken) return unavailable();
    const all = usableCredentials(env);
    if (new Set(all).size !== all.length) return unavailable();

    if (!originAllowed(request, env)) return plain(403, "Forbidden");

    // A wrong or missing credential looks exactly like any other unknown path.
    // 404, never 401: MCP clients treat 401 as "start a sign-in flow".
    if (route.pathCredential === null) {
      const presented = parseBearer(request.headers.get("authorization"));
      if (!bearerToken || !presented || !(await constantTimeEqual(presented, bearerToken))) return notFound();
    } else {
      if (!pathSecret || !(await constantTimeEqual(route.pathCredential, pathSecret))) return notFound();
    }

    // Request size limit, checked before anything is parsed.
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      return plain(413, "Request body too large");
    }

    try {
      const hasBody = request.method !== "GET" && request.method !== "HEAD";
      const body = hasBody ? await readBodyCapped(request, MAX_BODY_BYTES) : undefined;
      if (body === null) return plain(413, "Request body too large");

      // Hand the MCP handler a request with the credentials stripped out.
      const headers = new Headers(request.headers);
      headers.delete("authorization");
      const forwarded = new Request(`${url.origin}/mcp`, {
        method: request.method,
        headers,
        body: hasBody ? body : undefined,
      });
      return await handlerFor(route.audience, env).fetch(forwarded);
    } catch {
      return plain(500, "Internal error");
    }
  },
};
