// Sets or replaces a model provider's API key on your deployed Worker.
//   npm run set-key -- openai
//   npm run set-key -- anthropic
// To switch a direction off: npx wrangler secret delete OPENAI_API_KEY (or ANTHROPIC_API_KEY)
import { PROVIDERS, fail } from "./lib.mjs";
import { requireLogin, requireOwnedDeployment, setProviderKey } from "./deploy-lib.mjs";

const id = process.argv[2];
if (!PROVIDERS[id]) fail("Usage: npm run set-key -- openai|anthropic");
requireOwnedDeployment(requireLogin());
const ok = await setProviderKey(id);
if (ok) console.log("Cloudflare takes up to a minute to roll it out everywhere.");
process.exit(ok ? 0 : 1);
