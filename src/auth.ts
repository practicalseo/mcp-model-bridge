// Credential handling for the bridge endpoint.
//
// Each endpoint accepts two independent kinds of credential:
//   1. Path secret   POST /<audience>/mcp/<secret>      for ChatGPT and claude.ai,
//      which offer no way to send a custom header.
//   2. Bearer token  POST /<audience>/mcp + Authorization: Bearer <token>
//      for clients that can send headers (Claude Code). Keeps the credential
//      out of the URL, so it does not show up in logs or settings screens.

/** Minimum length of a usable credential. Shorter values disable that method. */
export const MIN_SECRET_LENGTH = 32;

/** URL-path-safe characters only, so the path secret never needs escaping. */
const PATH_SECRET_PATTERN = /^[A-Za-z0-9_-]+$/;

/** RFC 6750 "token68" characters, the set allowed in a Bearer credential. */
const BEARER_TOKEN_PATTERN = /^[A-Za-z0-9\-._~+/]+=*$/;

/** True when the configured path secret is present, long enough and path-safe. */
export function isUsableSecret(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= MIN_SECRET_LENGTH &&
    PATH_SECRET_PATTERN.test(value)
  );
}

/** True when the configured bearer token is present, long enough and well formed. */
export function isUsableBearerToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= MIN_SECRET_LENGTH &&
    BEARER_TOKEN_PATTERN.test(value)
  );
}

/** Extracts the credential from an `Authorization: Bearer <token>` header. */
export function parseBearer(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer +(\S+)$/i.exec(header.trim());
  return match ? match[1]! : null;
}

/**
 * Compare two strings without leaking, through timing, how much of them matches.
 * Both sides are hashed first, so the loop always runs over 32 bytes whatever
 * the input lengths are.
 */
export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [da, db] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const va = new Uint8Array(da);
  const vb = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i]! ^ vb[i]!;
  return diff === 0;
}
