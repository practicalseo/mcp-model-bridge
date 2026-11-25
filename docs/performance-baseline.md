# Performance baseline: release candidate 0.9.0-rc.2

This records what was measured on the release candidate, so later versions can be compared
with it. It separates what was verified from what is only suspected.

- **Worker:** `mcp-model-bridge` 0.9.0-rc.2, deployed from `main` at `9c4a1da`
- **Plan:** Cloudflare Workers Free
- **Dates:** 24 and 25 November 2026
- **Method:** Cloudflare's live log stream (`wrangler tail`), which reports CPU time and
  outcome per request. The stream does not show every request, so each figure covers the
  requests it captured.

## Summary

| Measure | Result |
| --- | --- |
| Warm protocol requests | 0–6 ms CPU, typically 2 ms |
| Model calls (`ask_chatgpt`, `ask_claude`) | 3 ms and 6 ms CPU; the wait for the provider is not CPU time |
| Highest CPU seen on any request | 45 ms |
| Requests cut off by Cloudflare (`exceededCpu`, Error 1102) | none |
| Server errors (5xx) | none |

Cloudflare's stated limit on the free plan is 10 ms of CPU per request. Some requests went
over it, and none failed.

## What was measured

### 24 November: `npm run measure` (free requests)

90 requests (initialize, tools/list, ping and one rejected request per round); 27 captured
by the stream.

| | |
| --- | --- |
| Server errors | 0 of 90 |
| Outcomes | 27 of 27 `ok` |
| CPU | median 2 ms, 95th percentile 5 ms, maximum 17 ms |
| Round trip from the test computer | median 127 ms, 95th percentile 149 ms |

### 24 November: `npm run watch` during the connection check and two model calls

29 requests captured, all with outcome `ok`.

- Five were at or over 10 ms: 10, 14, 23, 25 and 25 ms. All were protocol requests.
- The two model calls:

| Tool | Model | CPU | Wall time | Provider time |
| --- | --- | --- | --- | --- |
| `ask_chatgpt` | gpt-6.2-sol | 3 ms | 2,395 ms | 2,395 ms |
| `ask_claude` | claude-sonnet-5-5 | 6 ms | 641 ms | 637 ms |

### 25 November: labelled probe (free requests)

A probe sent labelled health, rejected, initialize, tools/list and ping requests in three
phases: every type in rotation, pings after idle gaps of 15 to 90 seconds, and bursts of
simultaneous pings. Summary of that run, as accepted in review:

- Warm requests used 0–6 ms of CPU.
- Occasional peaks reached 45 ms.
- No request failed or was cut off.

The probe's full output is not reproduced here.

### Local profile (not Cloudflare)

The deployable bundle was run in fresh Node.js 22 processes, one process per trial, to see
how a new instance behaves. These timings are from a different runtime and machine, so only
the pattern carries over, not the numbers.

- The first protocol request on a new instance cost about six times a warm one (about
  17 ms against 3 ms), whichever method it was: initialize, tools/list or a tool call.
- Health checks and rejected requests did not pay that cost.
- A CPU profile attributed it to the MCP SDK building its protocol schemas on first use.
- A first request on the second endpoint of an already-warm instance cost no more than any
  other warm request.

At deploy, Cloudflare reported a Worker startup time of 48 ms, against a separate startup
limit of one second.

## What Cloudflare's documentation says

From the Workers limits page (read 25 November 2026):

- The free plan allows 10 ms of CPU per HTTP request. Time spent waiting on the network
  does not count.
- Each isolate has some built-in flexibility, so an occasional overrun is not necessarily
  stopped. A Worker that consistently exceeds the limit is terminated.
- A request that is stopped returns Error 1102 and has the outcome `exceededCpu`.
- Startup is a separate limit of one second.
- The page gives no figure for how much overrun is tolerated or how often.

## Findings

**Verified**

- Warm requests are well inside the limit.
- Model calls are cheap on CPU.
- Some protocol requests exceed 10 ms, by up to 4.5 times in the highest case seen.
- Cloudflare tolerated every overrun observed. No request failed.
- Locally, the first protocol request on a new instance is several times dearer than later
  ones, because of schema building in the SDK.

**Suspected, not confirmed**

- That the peaks on Cloudflare are that same first-request cost on newly started instances.
  The local pattern fits, but nothing measured on Cloudflare ties a peak to a new instance.

**Unknown**

- How much overrun Cloudflare tolerates, and whether that could change.
- How often new instances start under real use.

## Decision

Accepted for the release candidate without changes: no startup instrumentation, no change
of SDK and no paid plan. The README tells users what was observed and what to watch for.

## Watching for a problem

- In the Cloudflare dashboard, open the Worker's Metrics and look at Errors for
  "Exceeded CPU Time Limits".
- A client would see Error 1102, "Worker exceeded resource limits".
- `npm run measure` and `npm run watch` print the outcome of each request; anything other
  than `ok` is worth investigating.
