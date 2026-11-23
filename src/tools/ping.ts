// `ping`: a free connectivity check. No network call, nothing stored.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerPing(server: McpServer): void {
  server.registerTool(
    "ping",
    {
      title: "Ping",
      description:
        "Connectivity check. Returns the text \"pong\". Makes no network call, " +
        "stores nothing and has no cost.",
      inputSchema: z.object({
        message: z
          .string()
          .max(200)
          .optional()
          .describe("Optional short text to echo back after \"pong\"."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ message }) => ({
      content: [{ type: "text", text: message ? `pong: ${message}` : "pong" }],
    })
  );
}
