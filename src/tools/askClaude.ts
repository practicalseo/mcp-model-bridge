// `ask_claude`: sends one prompt to Anthropic and returns the answer.
// Offered on the ChatGPT-facing endpoint.
import type { McpServer } from "@modelcontextprotocol/server";
import { askAnthropic } from "../anthropic";
import type { Audience, Env } from "../config";
import { registerModelTool } from "./modelTool";

export function registerAskClaude(server: McpServer, env: Env, audience: Audience): void {
  registerModelTool(server, env, audience, {
    name: "ask_claude",
    title: "Ask Claude",
    description:
      "Send one prompt to an Anthropic Claude model and return its answer. Use for a second " +
      "opinion or to compare answers between models. Each call is independent: include all the " +
      "context the model needs in the prompt. Every call is billed to the bridge owner's " +
      "Anthropic account and sends the prompt to Anthropic.",
    provider: "anthropic",
    keyLabel: "an Anthropic",
    call: askAnthropic,
  });
}
