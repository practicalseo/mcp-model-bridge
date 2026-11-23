// The shared shape of the two model tools. Both take the same inputs, apply the
// same limits in the same order, and format their answer the same way.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  type Audience,
  type Env,
  HARD_MAX_OUTPUT_TOKENS,
  MAX_PROMPT_CHARS,
  MAX_SYSTEM_CHARS,
  MIN_OUTPUT_TOKENS,
  type Provider,
  allowedModels,
  apiKey,
  outputTokenCap,
} from "../config";
import { checkModelCallAllowed } from "../ratelimit";
import type { AskRequest, AskResult } from "../sanitize";

const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

export interface ModelToolSpec {
  name: string;
  title: string;
  description: string;
  provider: Provider;
  /** How the provider is named in messages, for example "an OpenAI". */
  keyLabel: string;
  call: (env: Env, request: AskRequest) => Promise<AskResult>;
}

export function registerModelTool(server: McpServer, env: Env, audience: Audience, spec: ModelToolSpec): void {
  server.registerTool(
    spec.name,
    {
      title: spec.title,
      description: spec.description,
      inputSchema: z.object({
        prompt: z.string().min(1).max(MAX_PROMPT_CHARS).describe("The message to send."),
        system: z
          .string()
          .max(MAX_SYSTEM_CHARS)
          .optional()
          .describe("Optional instructions that set the model's role or style for this request."),
        model: z
          .string()
          .max(100)
          .optional()
          .describe("Optional model ID. It must be one the bridge owner has allowed; omit it to use the default."),
        max_output_tokens: z
          .number()
          .int()
          .min(MIN_OUTPUT_TOKENS)
          .max(HARD_MAX_OUTPUT_TOKENS)
          .optional()
          .describe("Optional lower limit on the length of the answer, in tokens."),
      }),
      // Each call costs money, is never repeated identically, and sends the
      // prompt to a third party. Nothing is deleted or overwritten.
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ prompt, system, model, max_output_tokens }) => {
      // The order matters: everything that can be rejected for free is rejected
      // before the rate limiter is consulted, so only calls that will really be
      // sent use up the allowance. (Invalid arguments never reach this point:
      // the schema above has already refused them.)

      // 1. Configuration: models allowed, and an API key present.
      const models = allowedModels(env, spec.provider);
      if (models.length === 0) {
        return fail(`${spec.name} is not configured: the bridge owner has not allowed any models.`);
      }
      if (!apiKey(env, spec.provider)) {
        return fail(`${spec.name} is not configured: the bridge owner has not set ${spec.keyLabel} API key.`);
      }

      // 2. Model: only from the owner's allowlist. The first entry is the default.
      const chosen = model ?? models[0]!;
      if (!models.includes(chosen)) {
        return fail(`Model "${chosen.slice(0, 100)}" is not allowed. Allowed models: ${models.join(", ")}.`);
      }

      // 3. Output tokens: the caller may ask for fewer than the owner's cap, never more.
      const cap = outputTokenCap(env, spec.provider);
      const maxOutputTokens = Math.min(max_output_tokens ?? cap, cap);

      // 4. Rate limit, then the one upstream call. No retries.
      const decision = await checkModelCallAllowed(audience, env);
      if (!decision.allowed) return fail(decision.message);

      const started = Date.now();
      const result = await spec.call(env, { model: chosen, prompt, system, maxOutputTokens });
      const elapsed = Date.now() - started;
      if (!result.ok) return fail(result.message);

      const usage =
        result.inputTokens !== undefined && result.outputTokens !== undefined
          ? `\ntokens: ${result.inputTokens} in, ${result.outputTokens} out`
          : "";
      const notes =
        (result.truncated ? "\nnote: the answer was cut off at the output-token limit" : "") +
        (result.refused ? "\nnote: the model declined to answer this request" : "");
      return {
        content: [
          {
            type: "text" as const,
            text: `${result.text || "(The model returned no text.)"}\n\n---\nmodel: ${result.model}${usage}\nupstream time: ${elapsed} ms${notes}`,
          },
        ],
      };
    }
  );
}
