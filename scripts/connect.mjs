// Connects an assistant to your deployed bridge without printing a credential.
//   npm run connect -- claude-code            registers it in Claude Code (token sent in a header)
//   npm run connect -- claude-code --remove   removes that registration
//   npm run connect -- claude-ai              copies the Claude-facing connector URL to the clipboard
//   npm run connect -- chatgpt                copies the ChatGPT-facing connector URL to the clipboard
//   add --show to print a URL instead of copying it (it contains a secret)
import { copyToClipboard, fail, loadTarget, redact, run } from "./lib.mjs";

const target = process.argv[2];
const NAME = "model-bridge";

if (target === "claude-code") {
  if (process.argv.includes("--remove")) {
    const removed = run(`claude mcp remove ${NAME} -s user`);
    console.log(removed.status === 0 ? `Removed "${NAME}" from Claude Code.` : `Nothing to remove (no "${NAME}" entry found).`);
    process.exit(0);
  }
  const { base, creds, all } = loadTarget(true);
  run(`claude mcp remove ${NAME} -s user`); // replace any earlier entry, so re-running is safe
  const result = run(`claude mcp add --transport http ${NAME} ${base}/claude/mcp --header "Authorization: Bearer ${creds.CLAUDE_BEARER_TOKEN}" -s user`);
  if (result.status !== 0) {
    console.error(`The claude command failed (exit ${result.status}). Is Claude Code installed?`);
    fail(redact(result.output.trim(), ...all));
  }
  console.log(`Registered "${NAME}" in Claude Code (user scope). Start a new session and type /mcp to see it.`);
} else if (target === "claude-ai" || target === "chatgpt") {
  const { base, creds } = loadTarget(true);
  const url = target === "chatgpt" ? `${base}/chatgpt/mcp/${creds.CHATGPT_PATH_SECRET}` : `${base}/claude/mcp/${creds.CLAUDE_PATH_SECRET}`;
  const where = target === "chatgpt"
    ? "ChatGPT: Plugins > + > Add custom MCP server > paste as the server URL > No authentication."
    : "claude.ai: Customize > Connectors > + > Add custom connector > paste as the URL.";
  if (process.argv.includes("--show")) {
    console.log(url);
  } else if (copyToClipboard(url)) {
    console.log(`The connector URL is on your clipboard (not shown, because it contains a secret).\n${where}`);
  } else {
    fail("Could not reach the clipboard. Add `--show` to print the URL instead.");
  }
} else {
  fail("Usage: npm run connect -- claude-code|claude-ai|chatgpt [--remove] [--show]");
}
