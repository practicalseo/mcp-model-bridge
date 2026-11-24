// Redeploys the Worker code after you change it or pull an update. Keeps your
// existing bridge credentials and API keys.
//   npm run deploy
import { loadTarget } from "./lib.mjs";
import { deployCode, requireLogin, requireOwnedDeployment, uploadCredentials, waitUntilLive } from "./deploy-lib.mjs";

const accountId = requireOwnedDeployment(requireLogin());
const { creds } = loadTarget(true);
const base = await deployCode(accountId);
uploadCredentials(creds);
await waitUntilLive(base, creds);
console.log(`\nDeployed and live: ${base}\nRun \`npm run check\` to verify.`);
