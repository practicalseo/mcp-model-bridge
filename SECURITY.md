# Security

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's private
vulnerability reporting for this repository (**Security → Report a vulnerability**).
Include what you found, how to reproduce it, and what an attacker could do with it.

This is a volunteer-maintained project with no guaranteed response time.

## What the bridge protects

Each deployment belongs to one person. It holds that person's OpenAI and Anthropic API
keys, and anyone who can call a model tool spends that person's money. The security goal is
therefore simple: only the owner's own assistants can call the tools.

## How access is controlled

| Control | Detail |
| --- | --- |
| Separate credentials | One random 256-bit credential per assistant and method, generated at setup |
| Two endpoints only | `/claude/mcp` and `/chatgpt/mcp`. Every other path, including `/mcp`, returns 404 |
| Audience isolation | A credential works only on its own endpoint. If any two share a value, every endpoint returns 503 |
| Fail closed | An endpoint with no usable credential (missing, or shorter than 32 characters) returns 503 |
| No sign-in prompt | A wrong or missing credential returns 404, never 401, so it looks like any unknown path |
| Constant-time comparison | Credentials are compared without leaking how much matched |
| Origin policy | Requests carrying an `Origin` header (web pages) are refused unless allow-listed. No CORS headers are sent |
| Request limit | Bodies over 64 KB are rejected before parsing |
| No recursion | Requests to model providers go to a fixed URL and never carry tools |
| No storage | The Worker keeps no prompt or answer. Cloudflare's stored request logs are disabled in the configuration |
| One log line | For each model call it attempts, the Worker writes a single line to Cloudflare's live stream: tool name, `ok` or `failed`, and the provider's response time. It contains no prompt, answer, model name, token count, key or credential, and tests enforce that nothing else is ever logged. It records an attempt, not a charge |
| Sanitized errors | Provider error text is reduced to a short message. A provider's 401 text is never passed on |

## Limitations you should know about

### Secrets in URLs

ChatGPT and claude.ai offer no way to send a custom header, so they authenticate with a
secret in the URL path. This is weaker than a header:

- Both products display the full URL in their settings, so it can end up in a screenshot.
- The URL is stored by the product you paste it into.
- Anything that records URLs (a proxy, a terminal log) can capture it.

Treat a connector URL like a password. The scripts copy it to the clipboard and never print
it. Claude Code uses a Bearer token in a header, which avoids these problems; prefer it
where you can. If a URL may have leaked, run `npm run rotate`.

Cloudflare's live log stream (`wrangler tail`) was observed to redact both the path secret
and the `Authorization` header. That is Cloudflare's behaviour, not a guarantee made by
this project.

### No global spending cap

The bridge caps each call (output tokens, prompt size) and rate-limits model calls to about
5 a minute per assistant. Cloudflare applies that limit per location and updates counts in
the background, so the real number can be higher. Nothing in the bridge stops total spend.
**Set a spend limit on each API key with your provider.**

### Model output is not filtered

API keys are stripped from error messages. A model's answer is returned as it is. A model
can repeat anything you put in the prompt.

### Rate limiting scope

Only model calls are rate-limited. Protocol requests and `ping` are not, because a single
client connection needs several of them. Unauthenticated requests are rejected cheaply but
are not rate-limited by the bridge.

### Origin policy

MCP clients that run on a server or in a terminal send no `Origin` header and are allowed.
A request with an `Origin` header is treated as coming from a web page and refused unless
that origin is listed in `ALLOWED_ORIGINS`. This was verified with ChatGPT, claude.ai and
Claude Code. If a future client sends an `Origin` header, add its origin to that setting.

## Rotation and revocation

| Situation | Action |
| --- | --- |
| A connector URL or token may have leaked | `npm run rotate`, then reconnect every assistant |
| An API key may have leaked | Revoke it with the provider, create a new one, `npm run set-key -- <provider>` |
| Stop one direction immediately | `npx wrangler secret delete OPENAI_API_KEY` or `ANTHROPIC_API_KEY`; the tool then reports "not configured" |
| Stop everything immediately | `npx wrangler delete` |

Changes to secrets take up to about a minute to reach all of Cloudflare's locations.

## What must never be committed

`.dev.vars`, `.env` files and the `.bridge/` folder hold credentials and your Worker's
address. `.scan-denylist.local` holds your private terms. All are git-ignored and are left
out of release archives.

Run `npm run scan` before committing. CI runs the same generic rules plus gitleaks over the
full history, but CI cannot check your owner-specific terms, because that list is never
committed. See [CONTRIBUTING.md](CONTRIBUTING.md) for which check runs where.
