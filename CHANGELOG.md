# Changelog

## 0.9.0 (2026-11-30)

First public release.

- Requires Node.js 22 or newer (was 20). CI tests Node 22 and 24 on Ubuntu and Windows.

- README: onboarding and maintenance guidance. Adds the workers.dev subdomain step and other
  prerequisites, interactive versus scripted setup, a troubleshooting section (including
  `wrangler login --device` for Windows and other setups where the browser login cannot
  finish), credential rotation and recovery, complete removal with provider key revocation,
  and clearer notes on spend limits, the approximate rate limit, the live stream's gaps and
  the difference between model-call attempts and billed usage.
- `setup` no longer stalls before deploying when its answers come from a pipe or a script
  instead of a terminal. On Windows, the `wrangler deploy` it started could wait until setup
  itself was stopped, leaving the folder with new credentials but no deployment record. The
  deploy now shares the keyboard only in a terminal, and gets no input otherwise.
- `npm run watch` marks a request as a model-call attempt only when the Worker reported
  one, and shows it on the request's own line. It no longer guesses from how long a request
  took. For this the Worker now writes one content-free line per attempted model call to
  Cloudflare's live stream (tool name, ok or failed, provider response time). An attempt is
  not a bill: the provider's usage page remains the record of what was charged.
- The connection check ends with totals (passed, failed, skipped), and setup shows them.
- README: explains that provider API keys cannot be read back, so a new dedicated key is
  usually needed.
- README states what was observed on the free plan's CPU limit and what to watch for;
  `docs/performance-baseline.md` records the measurements for this release candidate.

- Setup now asks before replacing an existing Worker of the same name that this folder did
  not create.
- Each deploy records which Cloudflare account and Worker it went to. `setup`, `deploy`,
  `rotate` and `set-key` stop if the login has changed to another account or the record is
  missing, damaged or for another Worker. `--replace` starts a new installation; replacing
  an existing Worker still needs a yes at the prompt, or `--yes --replace` together.
- Rate-limit namespaces changed from `2001`/`2002` to `73041801`/`73041802` to avoid
  sharing counters with other Workers in the same account.
- The hidden key prompt ignores stray control characters, so a mis-paste cannot store a
  corrupted key.
- CI scans the entire git history with gitleaks and runs the checks on Windows as well.

## 0.9.0-rc.2 (release candidate)

- Removed the diagnostic `/mcp` endpoint and its two credentials. Only `/claude/mcp` and
  `/chatgpt/mcp` remain; its tests now run against the Claude-facing endpoint.
- Added `npm run package` and `npm run verify-package` for verified release archives.
- Added a scanner self-test and documented generic versus owner-specific scanning.

## 0.9.0-rc.1 (release candidate)

First release candidate.

- `ask_chatgpt` on the Claude-facing endpoint and `ask_claude` on the ChatGPT-facing endpoint.
- Separate, audience-scoped credentials; Bearer-token and path-secret authentication.
- Per-call limits: model allowlist, output-token cap, prompt-size limit.
- Rate limit of about 5 model calls a minute per assistant.
- Guided setup, credential rotation and a free connection check.
