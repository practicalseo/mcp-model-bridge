// Configuration: environment shape, audiences and hard limits.

/** The part of Cloudflare's rate-limit binding this Worker uses. */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  // --- Claude-facing endpoint (/claude/mcp): exposes ask_chatgpt ---
  CLAUDE_PATH_SECRET?: string;
  CLAUDE_BEARER_TOKEN?: string;
  // --- ChatGPT-facing endpoint (/chatgpt/mcp): will expose ask_claude ---
  CHATGPT_PATH_SECRET?: string;
  CHATGPT_BEARER_TOKEN?: string;

  // --- Rate limiters for model calls, one per audience (Cloudflare bindings) ---
  CLAUDE_RATE_LIMITER?: RateLimiter;
  CHATGPT_RATE_LIMITER?: RateLimiter;

  /** Optional comma-separated list of browser origins allowed to call the endpoints. */
  ALLOWED_ORIGINS?: string;

  // --- ask_chatgpt ---
  /** OpenAI API key. Without it the tool reports "not configured" and calls nothing. */
  OPENAI_API_KEY?: string;
  /** Comma-separated model IDs callers may use. The first one is the default. */
  OPENAI_ALLOWED_MODELS?: string;
  /** Deployer's cap on output tokens per call (clamped to the hard limits below). */
  OPENAI_MAX_OUTPUT_TOKENS?: string;
  /** Upstream timeout in milliseconds (clamped to the hard limits below). */
  OPENAI_TIMEOUT_MS?: string;
  /** Set to "true" to let OpenAI store responses. Off by default. */
  OPENAI_STORE?: string;

  // --- ask_claude ---
  /** Anthropic API key. Without it the tool reports "not configured" and calls nothing. */
  ANTHROPIC_API_KEY?: string;
  /** Comma-separated model IDs callers may use. The first one is the default. */
  ANTHROPIC_ALLOWED_MODELS?: string;
  /** Deployer's cap on output tokens per call (clamped to the hard limits below). */
  ANTHROPIC_MAX_OUTPUT_TOKENS?: string;
  /** Upstream timeout in milliseconds (clamped to the hard limits below). */
  ANTHROPIC_TIMEOUT_MS?: string;
}

/** Who an endpoint is for. Each audience has its own credentials and its own tools. */
export type Audience = "claude" | "chatgpt";

type CredentialName =
  | "CLAUDE_PATH_SECRET" | "CLAUDE_BEARER_TOKEN"
  | "CHATGPT_PATH_SECRET" | "CHATGPT_BEARER_TOKEN";

export interface AudienceConfig {
  /** URL prefix; the MCP route is `${prefix}/mcp`. */
  prefix: string;
  pathSecret: CredentialName;
  bearerToken: CredentialName;
}

export const AUDIENCES: Record<Audience, AudienceConfig> = {
  claude: { prefix: "/claude", pathSecret: "CLAUDE_PATH_SECRET", bearerToken: "CLAUDE_BEARER_TOKEN" },
  chatgpt: { prefix: "/chatgpt", pathSecret: "CHATGPT_PATH_SECRET", bearerToken: "CHATGPT_BEARER_TOKEN" },
};

/** Model calls allowed per audience, per minute, per Cloudflare location. Set in wrangler.jsonc. */
export const MODEL_CALLS_PER_MINUTE = 5;

// ---- Hard limits. Environment settings can lower these, never raise them. ----

/** Largest request body accepted, in bytes (about 64 KB). */
export const MAX_BODY_BYTES = 64 * 1024;
/** Longest prompt accepted by ask_chatgpt, in characters. */
export const MAX_PROMPT_CHARS = 32_000;
/** Longest system instruction accepted by ask_chatgpt, in characters. */
export const MAX_SYSTEM_CHARS = 4_000;
/** Absolute ceiling on output tokens per call, whatever the environment says. */
export const HARD_MAX_OUTPUT_TOKENS = 4_096;
/** Smallest output-token value accepted (the OpenAI API's minimum; used for both providers). */
export const MIN_OUTPUT_TOKENS = 16;
export const DEFAULT_MAX_OUTPUT_TOKENS = 1_024;
export const DEFAULT_TIMEOUT_MS = 60_000;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 120_000;

function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = raw === undefined ? NaN : Number.parseInt(raw, 10);
  const value = Number.isFinite(parsed) ? parsed : fallback;
  return Math.min(max, Math.max(min, value));
}

/** Which model provider a setting belongs to. */
export type Provider = "openai" | "anthropic";

const SETTINGS = {
  openai: { key: "OPENAI_API_KEY", models: "OPENAI_ALLOWED_MODELS", tokens: "OPENAI_MAX_OUTPUT_TOKENS", timeout: "OPENAI_TIMEOUT_MS" },
  anthropic: { key: "ANTHROPIC_API_KEY", models: "ANTHROPIC_ALLOWED_MODELS", tokens: "ANTHROPIC_MAX_OUTPUT_TOKENS", timeout: "ANTHROPIC_TIMEOUT_MS" },
} as const;

/** The provider's API key, or undefined when the owner has not set one. */
export function apiKey(env: Env, provider: Provider): string | undefined {
  return env[SETTINGS[provider].key] || undefined;
}

/** Models callers may use, in order. Empty means the tool is not configured. */
export function allowedModels(env: Env, provider: Provider): string[] {
  return (env[SETTINGS[provider].models] ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
}

/** The deployer's output-token cap, always within the hard limits. */
export function outputTokenCap(env: Env, provider: Provider): number {
  return clampInt(env[SETTINGS[provider].tokens], DEFAULT_MAX_OUTPUT_TOKENS, MIN_OUTPUT_TOKENS, HARD_MAX_OUTPUT_TOKENS);
}

export function upstreamTimeoutMs(env: Env, provider: Provider): number {
  return clampInt(env[SETTINGS[provider].timeout], DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
}
