# Changelog

## Unreleased

- Setup now asks before replacing an existing Worker of the same name that this folder did
  not create (`--replace` to confirm without a prompt).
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
