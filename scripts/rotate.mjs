// Replaces every bridge credential. Use it if a connector URL or token may have
// leaked, or on a schedule. The old credentials stop working, so every assistant
// has to be connected again afterwards. Model API keys are not touched.
//   npm run rotate
import { confirm, loadTarget } from "./lib.mjs";
import { ensureCredentials, requireLogin, requireOwnedDeployment, uploadCredentials, waitUntilLive } from "./deploy-lib.mjs";

requireOwnedDeployment(requireLogin());
const { base } = loadTarget(true);
console.log("This replaces all bridge credentials. Every connected assistant will stop working until you reconnect it.");
if (!process.argv.includes("--yes") && !(await confirm("Rotate now?"))) {
  console.log("Nothing was changed.");
  process.exit(0);
}
const creds = ensureCredentials({ replace: true });
uploadCredentials(creds);
await waitUntilLive(base, creds);
console.log(`
Rotated. The old credentials no longer work. Reconnect each assistant:
  npm run connect -- claude-code
  npm run connect -- claude-ai     then replace the connector in claude.ai
  npm run connect -- chatgpt       then replace the plugin in ChatGPT
`);
