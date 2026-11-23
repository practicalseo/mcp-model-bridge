# Contributing

Thanks for your interest. This is a small project with a narrow goal: a safe, minimal bridge
between two assistants. Changes that keep it small and safe are the most welcome.

## Before you start

- For anything beyond a small fix, open an issue first so the approach can be agreed.
- Security problems go through private reporting, not public issues. See [SECURITY.md](SECURITY.md).

## Development setup

```
npm install
npm run dev:secret
npm run dev
```

In a second terminal:

```
npm run check:local
```

## Checks to run before opening a pull request

```
npm run typecheck
npm test
npm run scan
```

All three run in CI.

## Secret scanning: what runs where

There are three separate checks. They catch different things.

| Check | Where it runs | What it catches |
| --- | --- | --- |
| `npm run scan`, generic rules | Your machine and CI | The *shape* of a secret: API keys, bridge credentials, authenticated URLs, account hostnames, personal paths, files that must never be committed |
| gitleaks | CI only | Known credential formats across the full git history |
| `npm run scan`, owner-specific terms | Your machine only | Your own private terms: your domain, your Cloudflare subdomain, your user name |

The owner-specific check reads `.scan-denylist.local`, one term per line. That file is
git-ignored and left out of release archives, so the terms themselves never become public.
**CI has no such list and can never catch those terms.** If you maintain a deployment, create
the file and run `npm run scan` before every push.

`npm run scan:selftest` proves the scanner still detects each kind of secret. It generates
its test credentials at run time; none are stored in the repository.

## Release archives

Build archives with `npm run package`, never by zipping the working folder. It ships only
the files git tracks, then runs `npm run verify-package`, which fails if the archive contains
secrets, local configuration, personal paths, dependencies or the private term list.

## Ground rules

- **No billable calls in tests.** Model APIs are always mocked. A test must never be able to
  reach a provider.
- **Do not weaken a security test** to make a change pass. If behaviour must change, explain
  why in the pull request and update the test deliberately.
- **Nothing is logged.** The test suite fails if the Worker writes to the console, because
  request URLs and headers carry credentials.
- **Keep checks in order.** In a model tool, everything that can be rejected for free is
  rejected before the rate limiter is consulted.
- **Pin dependencies exactly.** No version ranges.
- **No new infrastructure** (databases, queues, paid services) without discussion. The bridge
  is stateless on purpose.
- **Never commit credentials,** real hostnames or local paths. Put your own private terms in
  `.scan-denylist.local` so `npm run scan` catches them.

## Licence of contributions

By contributing, you agree that your contribution is licensed under the Apache License 2.0,
the same licence as the project.
