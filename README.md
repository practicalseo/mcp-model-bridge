# mcp-model-bridge

A small, self-hosted bridge that lets two AI assistants ask each other questions.
It runs on your own Cloudflare account as a single Worker and speaks the
[Model Context Protocol](https://modelcontextprotocol.io) (MCP) over Streamable HTTP.

- **Claude** (Claude Code, claude.ai) gets a tool called `ask_chatgpt`.
- **ChatGPT** gets a tool called `ask_claude`.

Each tool sends one prompt to the other vendor's API and returns the answer.

> **Unofficial project.** This is an independent open-source project. It is not affiliated
> with, endorsed by or supported by OpenAI, Anthropic or Cloudflare. "ChatGPT" and "Claude"
> are trademarks of their respective owners and are used here only to describe what the
> tools connect to. You use each provider's API under that provider's own terms.

## Cost warning

The bridge is free to run on Cloudflare's free Workers plan, but **every `ask_chatgpt` and
`ask_claude` call is billed to your own OpenAI or Anthropic API account.** API usage is
separate from a ChatGPT or Claude subscription.

The bridge limits each call and slows runaway use, but it has **no overall spending cap**.
Before connecting an assistant, limit spending with each provider. That is your real
protection. Check which kind of limit you are setting:

- **OpenAI:** a *spend alert* only sends an email and calls keep working. A *hard* spend
  limit (for the organization or a project, with **Enforce a hard limit** switched on)
  makes further calls fail once it is reached.
- **Anthropic:** set a monthly spend limit for the organization, or for a workspace made for
  the bridge, in the Console's limits settings.
- With either provider, keeping only a small prepaid credit balance also limits how much can
  be spent.

None of these is a guaranteed cap. Providers count usage after each request, so requests
already in progress, or several at once, can take spending a little past a limit or a
balance before calls stop.

## What it does and does not do

| It does | It does not |
| --- | --- |
| Send one prompt to the other model and return the text | Reach an existing ChatGPT or Claude conversation |
| Cap output tokens and prompt size on every call | Let the called model use tools or browse |
| Keep the two directions separate, with separate credentials | Remember anything between calls |
| Run without any server of your own | Cap your total spending |

## Before you start

You need:

- **A copy of this project** on your computer: clone it with git, or download it as a ZIP
  and unpack it. All commands below run in that folder.
- **[Node.js](https://nodejs.org) 20 or newer.** Check with `node --version`.
- **A Cloudflare account** (the free plan is enough) **with a workers.dev subdomain.** A new
  account does not have one yet. Open the Cloudflare dashboard, go to **Workers & Pages**
  and follow the prompt to choose a subdomain. It applies to your whole account, appears in
  every connector URL (`https://mcp-model-bridge.<your-subdomain>.workers.dev/...`) and is
  public, so do not use anything private in it. A new subdomain can take a few minutes to
  start working.
- **An OpenAI API key, an Anthropic API key, or both.** Each key switches on one direction.
  See [Where to get API keys](#where-to-get-api-keys).
- **To connect ChatGPT or claude.ai:** a plan that allows custom MCP servers or connectors.

## Quick start

Run these in a terminal, in the project folder. On Windows, use Command Prompt; if PowerShell
refuses to run `npm`, type `npm.cmd` instead.

```
npm install
npx wrangler login
npm run setup
```

There is no one-click installer: setup takes a few commands in a terminal.
`npm run setup` is a guided script. It:

1. Shows the cost warning and asks you to confirm.
   If your account already has a Worker named `mcp-model-bridge` that this folder did not
   create, setup stops and asks before replacing it.
2. Generates a separate random credential for each assistant.
3. Remembers which Cloudflare account and Worker it deployed to (as a one-way fingerprint,
   not the account ID). Later runs of `setup`, `deploy`, `rotate` and `set-key` refuse to
   act if you are logged in to a different account, or if that record is missing or does
   not match, so a deploy can never quietly land on someone else's Worker.
4. Deploys the Worker and waits until it is live.
5. Asks for your OpenAI and Anthropic API keys at a hidden prompt (you can skip either).
6. Runs a free connection check.

You never edit a source file, and no credential or authenticated URL is printed.

### Interactive and scripted setup

Run `npm run setup` in a terminal and answer its questions. That is the recommended way.

It can also run without questions, for example from a script:

| Option | Effect |
| --- | --- |
| `--yes` | Accepts the cost warning. It still stops, instead of guessing, if your login reaches several Cloudflare accounts or if a Worker of the same name already exists. |
| `--replace` | Starts a new installation in the current account, with new credentials. It still asks before replacing an existing Worker. |
| `--yes --replace` | Replaces an existing Worker of the same name without asking. Use with care. |

Pass options after `--`, for example `npm run setup -- --yes`.

When setup's input does not come from a terminal, Wrangler cannot ask its own questions
either. A question it would normally ask, such as which workers.dev subdomain to register,
then makes the deploy stop with Wrangler's message. Register the subdomain first (see
[Before you start](#before-you-start)) and run setup again.

### Where to get API keys

| Key | Where | Switches on |
| --- | --- | --- |
| OpenAI | https://platform.openai.com/api-keys | `ask_chatgpt` for Claude |
| Anthropic | https://console.anthropic.com/settings/keys | `ask_claude` for ChatGPT |

**Create a new key for the bridge; do not look for an old one.** OpenAI and Anthropic show
a key's value only once, at the moment you create it. A key you made earlier can still be
listed on those pages, but its value cannot be read back, so unless you saved it somewhere
you cannot reuse it. Creating a key is free.

1. Open the provider's page from the table and create a key. Name it after the bridge so
   you can find it later, and set a spend limit on it.
2. Copy the value while it is on screen.
3. Paste it at the hidden prompt in `npm run setup` (or `npm run set-key -- openai` /
   `npm run set-key -- anthropic`). Nothing appears while you paste.

Do this one provider at a time, so the key never needs to be saved anywhere in between.
A dedicated key also means you can revoke it later without affecting anything else. The
bridge cannot show you a key either: once set, it is stored as a Cloudflare secret and can
only be replaced.

## Connect your assistants

### Claude Code

```
npm run connect -- claude-code
```

This registers the bridge with a token sent in a header, so the credential is not part of
the URL. Start a new Claude Code session and type `/mcp` to see `model-bridge`.

### claude.ai

```
npm run connect -- claude-ai
```

The connector URL is now on your clipboard. In claude.ai, open **Customize → Connectors →
+ → Add custom connector** and paste it as the URL.

### ChatGPT

```
npm run connect -- chatgpt
```

The connector URL is now on your clipboard. In ChatGPT on the web, open **Plugins → + →
Add custom MCP server**, paste it as the server URL and choose **No authentication**.
ChatGPT will usually ask you to confirm each `ask_claude` call, because the tool is honestly
marked as not read-only.

Menu names in these products change. If a path above is out of date, look for "custom
connector" or "custom MCP server" in that product's settings.

## Test the connection

```
npm run check
```

This checks every endpoint and never calls a model, so it is free. In an assistant, ask it
to use the `ping` tool; it should answer "pong".

To prove a full round trip with one tiny billable call (16 output tokens):

```
npm run live-test -- openai --one-paid-call
npm run live-test -- anthropic --one-paid-call
```

## Troubleshooting

**`npx wrangler login` opens the browser but never finishes.** Wrangler waits for the browser
to report back to your own computer on port 8976. A firewall, VPN or a browser on another
machine can block that. Use the login flow that needs no local callback:

```
npx wrangler login --device
```

It shows a code to enter on a Cloudflare page. Check the result with `npx wrangler whoami`.

**Logged in to the wrong Cloudflare account.** Run `npx wrangler logout`, then
`npx wrangler login` again, and check with `npx wrangler whoami`.

**Your login reaches more than one account.** Interactive setup asks which one to use.
Scripted setup (`--yes`) stops instead; set the `CLOUDFLARE_ACCOUNT_ID` environment variable
to the account you want, or run setup without `--yes`.

**PowerShell refuses to run `npm`.** Use Command Prompt, or type `npm.cmd` instead of `npm`.

**"You need to register a workers.dev subdomain".** Your account has no subdomain yet. See
[Before you start](#before-you-start), then run setup again.

**"The endpoints did not settle within two minutes".** Cloudflare can take a little longer
to roll out a new Worker or new credentials, especially on a new subdomain. Wait a minute and
run `npm run check`.

**Setup was interrupted.** Run `npm run setup` again. It reuses credentials it had already
made. If it finds the Worker it had started deploying, it asks before replacing it; answer
yes to finish the installation.

**`setup`, `deploy`, `rotate` or `set-key` stops with "Nothing was changed".** The folder's
saved deployment does not match your current login or configuration, so the command refuses
to touch a Worker it cannot prove it created. The message says why. Usually the fix is to log
back in to the account you set up with. To start a separate installation in the current
account instead, run `npm run setup -- --replace`; the old saved state is kept aside in the
`.bridge` folder.

**A model tool says "not configured".** No API key is set for that direction. Run
`npm run set-key -- openai` (or `anthropic`) and wait a minute.

## How it works

```
Claude Code ──(Bearer token)──┐
claude.ai ───(secret in URL)──┤──▶ /claude/mcp   ── ask_chatgpt ──▶ OpenAI Responses API
                              │
ChatGPT ─────(secret in URL)──┴──▶ /chatgpt/mcp  ── ask_claude ───▶ Anthropic Messages API

                      one stateless Cloudflare Worker
```

| Endpoint | For | Tools | Credential |
| --- | --- | --- | --- |
| `/claude/mcp` | Claude Code, claude.ai | `ask_chatgpt`, `ping` | `CLAUDE_BEARER_TOKEN` (header) or `CLAUDE_PATH_SECRET` (path) |
| `/chatgpt/mcp` | ChatGPT | `ask_claude`, `ping` | `CHATGPT_PATH_SECRET` (path) |

- Each assistant is only offered the tool that reaches the *other* model.
- Each credential works on its own endpoint only. If any two share a value, every endpoint
  switches off.
- The Worker is stateless: no database, no key-value store, no queue. It stores no prompt,
  no answer and no log line.
- Each model call is one independent message to a fixed URL, with no tools attached and no
  retries.

## The model tools

Both tools take the same inputs.

| Input | Rule |
| --- | --- |
| `prompt` (required) | 1 to 32,000 characters |
| `system` | Up to 4,000 characters |
| `model` | Must be in your allowlist; the first entry is the default |
| `max_output_tokens` | 16 to 4,096; can lower your cap, never raise it |

## Configuration

Settings live in `wrangler.jsonc` under `vars`. After changing one, run `npm run deploy`.

| Setting | Default | Meaning |
| --- | --- | --- |
| `OPENAI_ALLOWED_MODELS` | one current model | Comma-separated model IDs for `ask_chatgpt`; the first is the default |
| `ANTHROPIC_ALLOWED_MODELS` | one current model | The same for `ask_claude` |
| `OPENAI_MAX_OUTPUT_TOKENS`, `ANTHROPIC_MAX_OUTPUT_TOKENS` | 1024 | Cap on output tokens per call; the code enforces a ceiling of 4,096 |
| `OPENAI_TIMEOUT_MS`, `ANTHROPIC_TIMEOUT_MS` | 60000 | How long to wait for the provider |
| `OPENAI_STORE` | not set | Set to `"true"` to let OpenAI store responses; off by default |
| `ALLOWED_ORIGINS` | not set | Browser origins allowed to call the bridge; leave unset unless you need it |

Model IDs change over time. If a call fails with "model not found", update the allowlist.

## Limits and known limitations

- **No spending cap.** See the cost warning.
- **Rate limit:** about 5 model calls a minute for each assistant, counted separately for the
  Claude-facing and ChatGPT-facing endpoints. Cloudflare counts this per location and
  approximately, so in a quick burst a few more calls can get through before refusals start.
  A refused call says "Rate limit reached" and "No model call was made"; the allowance comes
  back after about a minute. It is a brake, not a guarantee. The counters belong to
  rate-limit namespaces `73041801` and `73041802`. Cloudflare shares a namespace across
  your whole account, so another Worker of yours using the same numbers would share the
  limit; the numbers are deliberately unusual to make that unlikely. Change the
  `namespace_id` values in `wrangler.jsonc` if it applies to you.
- **Secrets in URLs:** ChatGPT and claude.ai can only authenticate with a secret in the URL.
  Both show that URL in their settings. Treat the URL like a password. See
  [SECURITY.md](SECURITY.md).
- **Free-plan CPU limit:** the bridge has been tested successfully on Cloudflare's free
  plan, which allows 10 ms of CPU per request. Warm requests typically used 0–6 ms.
  Occasional peaks of up to 45 ms were observed, and none of them failed. Cold starts are
  the suspected cause; that has not been confirmed. Cloudflare tolerates occasional
  overruns but does not say how many, so watch for the outcome `exceededCpu` or Error 1102
  ("Worker exceeded resource limits") in the Worker's Metrics page or in `npm run watch`.
  The measurements are in [docs/performance-baseline.md](docs/performance-baseline.md).
- **Answers are not filtered.** The bridge removes API keys from error messages, but a
  model's answer is passed on as it is.
- **Retention:** OpenAI requests are sent with `store: false`. Anthropic's API has no
  per-request storage setting; retention follows your Anthropic account's policy.
- **Cloudflare logs:** stored request logs are switched off in the configuration, because
  request URLs contain secrets. The Worker writes one line to Cloudflare's live stream for
  each model call it attempts: the tool name, whether the provider answered successfully
  and how long it took. Nothing else is in it, and it is not stored. `npm run watch` uses
  it to show which requests reached a model provider.
- **The live stream is incomplete.** `npm run watch` and `npm run measure` read Cloudflare's
  live stream, which is best-effort: it can miss requests and their model-call lines,
  especially in quick bursts or in the first seconds after it starts. A missing line does not
  prove that no call was made.
- **Attempts are not bills.** A model-call line means the bridge sent a request to the
  provider. The provider may still refuse it (for example an invalid key, which is not
  charged), and the line does not show tokens or cost. Your provider's usage page is the
  record of what was billed, and it may be delayed and rounded to the cent.

## Maintenance

| Task | Command |
| --- | --- |
| Deploy an update or a configuration change | `npm run deploy` |
| Replace all bridge credentials | `npm run rotate`, then reconnect each assistant |
| Replace an API key | `npm run set-key -- openai` (or `anthropic`) |
| Switch one direction off | `npx wrangler secret delete OPENAI_API_KEY` (or `ANTHROPIC_API_KEY`); see the note below first |
| Remove the bridge completely | See [Remove the bridge](#remove-the-bridge) |
| See CPU time per request | `npm run measure` |
| Watch requests live and see which attempted a model call | `npm run watch` |

**Check before running `npx wrangler` commands directly.** `npx wrangler secret delete` and
`npx wrangler delete` act on whichever Cloudflare account you are logged in to and on the
Worker named in this folder's `wrangler.jsonc`. They do not go through the bridge's ownership
checks. Before using them, run `npx wrangler whoami` to confirm the account, and make sure
you are in this bridge's project folder.

The `.bridge` folder holds the bridge credentials and the record of where this folder
deployed. Keep it private, and keep it: without it, this folder cannot manage the Worker.

### Rotate credentials

Rotate if a connector URL or token may have leaked, or on a schedule:

```
npm run rotate
```

The old credentials stop working, usually within a minute. Then connect each assistant
again: `npm run connect -- claude-code`, and replace the connector in claude.ai and the
custom MCP server in ChatGPT with the new URLs from `npm run connect -- claude-ai` and
`npm run connect -- chatgpt`. Rotation does not touch your provider API keys.

### Recover

- **Lost the `.bridge` folder, or moved to a new computer without it:** this folder can no
  longer prove it owns the Worker. Run `npm run setup`; it finds the existing Worker and asks
  before replacing it. Answering yes installs it afresh with new credentials, so reconnect
  each assistant afterwards. Provider API keys already set on the Worker stay in place.
- **An API key may have leaked:** revoke it with the provider (see below), create a new one
  and set it with `npm run set-key`.

### Remove the bridge

1. **Disconnect the assistants:**
   - Claude Code: `npm run connect -- claude-code --remove`
   - claude.ai: remove the connector in its connector settings.
   - ChatGPT: remove the custom MCP server in its settings.
2. **Delete the Worker**, with its credentials and API keys. First confirm the account with
   `npx wrangler whoami`, and check that you are in this bridge's project folder (see the
   note under [Maintenance](#maintenance)). Then run `npx wrangler delete`.
3. **Revoke the provider API keys** you made for the bridge, on the OpenAI and Anthropic key
   pages listed in [Where to get API keys](#where-to-get-api-keys). Deleting the Worker
   removes its copy of a key, but the key itself stays valid until you revoke it.
4. **Delete the `.bridge` folder**, or the whole project folder.

Your workers.dev subdomain stays on your Cloudflare account; it costs nothing.

## Development

```
npm run dev:secret     # local credentials in .dev.vars (not printed)
npm run dev            # local Worker on http://127.0.0.1:8790
npm run check:local    # connection check against the local Worker
npm test               # unit and protocol tests; model APIs are always mocked
npm run typecheck
npm run scan           # look for secrets and personal details before committing
npm run package        # build a verified release archive
```

No test or local command can reach a model API unless you add an API key to `.dev.vars`
yourself. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
