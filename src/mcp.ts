// MCP server definitions, one per audience. Handlers are stateless: a fresh
// server instance is built for every request.
import { McpServer, type McpHttpHandler, createMcpHandler } from "@modelcontextprotocol/server";
import { type Audience, type Env, MAX_BODY_BYTES } from "./config";
import { registerAskChatgpt } from "./tools/askChatgpt";
import { registerAskClaude } from "./tools/askClaude";
import { registerPing } from "./tools/ping";

export { MAX_BODY_BYTES };
export const SERVER_INFO = { name: "mcp-model-bridge", version: "0.9.0-rc.2" } as const;

/** Builds the server for one audience. This is where each audience's tool set is decided. */
export function createServer(audience: Audience, env: Env): McpServer {
  const server = new McpServer(SERVER_INFO);
  registerPing(server);
  // Each assistant is offered the tool that reaches the *other* model, never its own.
  if (audience === "claude") registerAskChatgpt(server, env, audience);
  if (audience === "chatgpt") registerAskClaude(server, env, audience);
  return server;
}

// One handler per (environment, audience). In production the environment object
// is constant for the life of the isolate, so this builds each handler once.
const handlers = new WeakMap<Env, Partial<Record<Audience, McpHttpHandler>>>();

export function handlerFor(audience: Audience, env: Env): McpHttpHandler {
  let perEnv = handlers.get(env);
  if (!perEnv) {
    perEnv = {};
    handlers.set(env, perEnv);
  }
  return (perEnv[audience] ??= createMcpHandler(() => createServer(audience, env), {
    maxRequestBodySize: MAX_BODY_BYTES,
  }));
}
