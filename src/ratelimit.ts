// Rate limiting for model calls. One limiter per audience, so heavy use of one
// endpoint cannot use up the other's allowance.
//
// What this is: a brake on runaway loops and casual abuse.
// What this is not: a spending cap. Cloudflare counts per location and updates
// counts in the background, so the real number of calls can exceed the limit.
// The spend limit on the model provider's API key is the actual cap.
import { type Audience, type Env, MODEL_CALLS_PER_MINUTE, type RateLimiter } from "./config";

function limiterFor(audience: Audience, env: Env): RateLimiter | undefined {
  return audience === "claude" ? env.CLAUDE_RATE_LIMITER : env.CHATGPT_RATE_LIMITER;
}

export type RateDecision = { allowed: true } | { allowed: false; message: string };

/**
 * Asks the audience's limiter whether one more model call may go ahead.
 * - No limiter bound (the owner removed it from the config): allowed.
 * - Limiter says no: refused.
 * - Limiter fails: refused, because a cost control should fail closed.
 */
export async function checkModelCallAllowed(audience: Audience, env: Env): Promise<RateDecision> {
  const limiter = limiterFor(audience, env);
  if (!limiter) return { allowed: true };
  try {
    const { success } = await limiter.limit({ key: `model-call:${audience}` });
    if (success) return { allowed: true };
    return {
      allowed: false,
      message: `Rate limit reached: this endpoint allows about ${MODEL_CALLS_PER_MINUTE} model calls per minute. Wait a minute before trying again. No model call was made.`,
    };
  } catch {
    return { allowed: false, message: "The rate limiter is unavailable, so the call was refused. No model call was made." };
  }
}
