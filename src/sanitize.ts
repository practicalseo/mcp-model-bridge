// Makes upstream text safe to show to a model or a user.

/** Removes anything that looks like an API key, and the real key, from text. */
export function sanitize(text: string, apiKey?: string): string {
  let out = text;
  if (apiKey) out = out.split(apiKey).join("[redacted]");
  out = out.replace(/sk-[A-Za-z0-9_\-*.]{4,}/g, "[redacted]");
  out = out.replace(/Bearer\s+\S+/gi, "Bearer [redacted]");
  return out.length > 300 ? `${out.slice(0, 300)}...` : out;
}

/** What a model call returns to the tool that made it. */
export type AskResult =
  | { ok: true; text: string; model: string; truncated: boolean; refused?: boolean; inputTokens?: number; outputTokens?: number }
  | { ok: false; message: string };

export interface AskRequest {
  model: string;
  prompt: string;
  system?: string;
  maxOutputTokens: number;
}
