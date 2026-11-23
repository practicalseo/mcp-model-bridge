// `ask_chatgpt`: sends one prompt to OpenAI and returns the answer.
// Offered on the Claude-facing endpoint.
import type { McpServer } from "@modelcontextprotocol/server";
import type { Audience, Env } from "../config";
import { askOpenAI } from "../openai";
import { registerModelTool } from "./modelTool";

export function registerAskChatgpt(server: McpServer, env: Env, audience: Audience): void {
  registerModelTool(server, env, audience, {
    name: "ask_chatgpt",
    title: "Ask ChatGPT",
    description:
      "Send one prompt to an OpenAI model and return its answer. Use for a second opinion or " +
      "to compare answers between models. Each call is independent: include all the context " +
      "the model needs in the prompt. Every call is billed to the bridge owner's OpenAI " +
      "account and sends the prompt to OpenAI.",
    provider: "openai",
    keyLabel: "an OpenAI",
    call: askOpenAI,
  });
}
