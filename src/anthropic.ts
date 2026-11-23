// The only outbound call ask_claude makes: one request to Anthropic's Messages API.
// The URL is fixed and the request never carries tools, so the called model
// cannot reach back into this bridge or anything else. One user message per
// call: nothing is chained, and the Worker keeps no copy of prompt or answer.
import { type Env, apiKey as readApiKey, upstreamTimeoutMs } from "./config";
import { type AskRequest, type AskResult, sanitize } from "./sanitize";

export const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_VERSION = "2023-06-01";

/** Turns an upstream failure into a short message that is safe to show a model. */
function describeHttpError(status: number, body: unknown, apiKey: string): string {
  const upstream = (body as { error?: { message?: unknown } } | null)?.error?.message;
  const detail = typeof upstream === "string" ? sanitize(upstream, apiKey) : "";
  switch (true) {
    case status === 401:
      // The provider's own message can echo part of the key, so it is never passed on.
      return "Anthropic rejected the API key (HTTP 401). The bridge owner needs to check ANTHROPIC_API_KEY.";
    case status === 403:
      return "Anthropic refused the request (HTTP 403). The API key may lack access to this model or region.";
    case status === 429:
      return "Anthropic rate limit or quota reached (HTTP 429). Wait and retry, or the bridge owner should check billing.";
    case status === 529:
      return "Anthropic is overloaded (HTTP 529). Try again shortly.";
    case status === 400 || status === 404 || status === 413 || status === 422:
      return `Anthropic rejected the request (HTTP ${status})${detail ? `: ${detail}` : "."}`;
    case status >= 500:
      return `Anthropic had a server error (HTTP ${status}). Try again shortly.`;
    default:
      return `Anthropic returned an unexpected status (HTTP ${status}).`;
  }
}

/** Sends one prompt to Anthropic and returns the answer or a sanitized error. No retries. */
export async function askAnthropic(env: Env, request: AskRequest): Promise<AskResult> {
  const apiKey = readApiKey(env, "anthropic");
  if (!apiKey) {
    return { ok: false, message: "ask_claude is not configured: the bridge owner has not set an Anthropic API key." };
  }

  const timeoutMs = upstreamTimeoutMs(env, "anthropic");
  const body: Record<string, unknown> = {
    model: request.model,
    max_tokens: request.maxOutputTokens,
    messages: [{ role: "user", content: request.prompt }],
  };
  if (request.system) body.system = request.system;

  let response: Response;
  try {
    response = await fetch(ANTHROPIC_MESSAGES_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    if (name === "TimeoutError" || name === "AbortError") {
      return { ok: false, message: `Anthropic did not answer within ${Math.round(timeoutMs / 1000)} seconds. The request was cancelled.` };
    }
    return { ok: false, message: "Could not reach Anthropic (network error)." };
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) return { ok: false, message: describeHttpError(response.status, data, apiKey) };

  const payload = (data ?? {}) as {
    model?: string;
    stop_reason?: string;
    usage?: { input_tokens?: number; output_tokens?: number };
    content?: { type?: string; text?: string }[];
  };
  const text = (Array.isArray(payload.content) ? payload.content : [])
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("\n")
    .trim();

  return {
    ok: true,
    text,
    model: typeof payload.model === "string" ? payload.model : request.model,
    truncated: payload.stop_reason === "max_tokens",
    refused: payload.stop_reason === "refusal",
    inputTokens: payload.usage?.input_tokens,
    outputTokens: payload.usage?.output_tokens,
  };
}
