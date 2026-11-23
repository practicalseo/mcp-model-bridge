// The only outbound call this Worker makes: one request to OpenAI's Responses API.
// The URL is fixed and the request never carries tools, so the called model
// cannot reach back into this bridge or anything else.
import { type Env, apiKey as readApiKey, upstreamTimeoutMs } from "./config";
import { type AskRequest, type AskResult, sanitize } from "./sanitize";

export { sanitize };

export const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";

/** Turns an upstream failure into a short message that is safe to show a model. */
function describeHttpError(status: number, body: unknown, apiKey: string): string {
  const upstream = (body as { error?: { message?: unknown } } | null)?.error?.message;
  const detail = typeof upstream === "string" ? sanitize(upstream, apiKey) : "";
  switch (true) {
    case status === 401:
      // OpenAI's own message echoes part of the key, so it is never passed on.
      return "OpenAI rejected the API key (HTTP 401). The bridge owner needs to check OPENAI_API_KEY.";
    case status === 403:
      return "OpenAI refused the request (HTTP 403). The API key may lack access to this model or region.";
    case status === 429:
      return "OpenAI rate limit or quota reached (HTTP 429). Wait and retry, or the bridge owner should check billing.";
    case status === 400 || status === 404 || status === 422:
      return `OpenAI rejected the request (HTTP ${status})${detail ? `: ${detail}` : "."}`;
    case status >= 500:
      return `OpenAI had a server error (HTTP ${status}). Try again shortly.`;
    default:
      return `OpenAI returned an unexpected status (HTTP ${status}).`;
  }
}

/** Sends one prompt to OpenAI and returns the answer or a sanitized error. */
export async function askOpenAI(env: Env, request: AskRequest): Promise<AskResult> {
  const apiKey = readApiKey(env, "openai");
  if (!apiKey) {
    return { ok: false, message: "ask_chatgpt is not configured: the bridge owner has not set an OpenAI API key." };
  }

  const timeoutMs = upstreamTimeoutMs(env, "openai");
  const body: Record<string, unknown> = {
    model: request.model,
    input: request.prompt,
    max_output_tokens: request.maxOutputTokens,
    store: env.OPENAI_STORE === "true",
  };
  if (request.system) body.instructions = request.system;

  let response: Response;
  try {
    response = await fetch(OPENAI_RESPONSES_URL, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    if (name === "TimeoutError" || name === "AbortError") {
      return { ok: false, message: `OpenAI did not answer within ${Math.round(timeoutMs / 1000)} seconds. The request was cancelled.` };
    }
    return { ok: false, message: "Could not reach OpenAI (network error)." };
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
    status?: string;
    incomplete_details?: { reason?: string };
    usage?: { input_tokens?: number; output_tokens?: number };
    output?: { type?: string; content?: { type?: string; text?: string }[] }[];
  };
  const text = (payload.output ?? [])
    .filter((item) => item.type === "message")
    .flatMap((item) => item.content ?? [])
    .filter((part) => part.type === "output_text" && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("\n")
    .trim();

  return {
    ok: true,
    text,
    model: typeof payload.model === "string" ? payload.model : request.model,
    truncated: payload.status === "incomplete" && payload.incomplete_details?.reason === "max_output_tokens",
    inputTokens: payload.usage?.input_tokens,
    outputTokens: payload.usage?.output_tokens,
  };
}
