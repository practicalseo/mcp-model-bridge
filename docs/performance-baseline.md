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
| Warm protocol requests | 0–7 ms CPU, typically 2 ms |
| Model calls (`ask_chatgpt`, `ask_claude`) | 3 ms and 6 ms CPU; the wait for the provider is not CPU time |
| Highest CPU seen on any request | 45 ms |
| Share of captured probe requests at or above 10 ms | 12 of 71 (17%) |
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

**These are reported measurements, not raw terminal output.** The figures below are taken
from the investigation report written from that run and accepted in review. The probe's
literal output was not kept, so nothing here is a transcript, and individual request lines
cannot be checked against it.

The probe sent labelled health, rejected, initialize, tools/list and ping requests in three
phases: every type in rotation (A), three pings after each of four idle gaps (B), and two
bursts of twelve simultaneous pings (C). No model API call was made.

| | |
| --- | --- |
| Worker version | `971a1281-3556-4864-8985-8857cb458aae` |
| Requests sent | 106 |
| HTTP 200 | 96 |
| HTTP 404 (expected: deliberately rejected requests) | 10 |
| Events captured by the stream | 71 of 106 |
| Outcome of captured events | 71 of 71 `ok` |
| Captured requests at or above 10 ms CPU | 12 of 71 (17%) |

| Situation | CPU | At or above 10 ms |
| --- | --- | --- |
| Health and rejected requests, warm | 0 ms | 0 |
| Initialize, warm | median 2 ms | 0 |
| tools/list, Claude endpoint | 6 ms (2 samples) | 0 |
| tools/list, ChatGPT endpoint | median 3 ms | 0 |
| Ping, bearer and path secret | median 2 ms, maximum 4 ms | 0 |
| First initialize | 14 ms | 1 |
| First ping after 15 s idle | 45 ms | 1 |
| First ping after 30 s idle | 2 ms | 0 |
| First ping after 60 s idle | 21 ms | 1 |
| First ping after 90 s idle | 33 ms | 1 |
| Second and third ping after each gap | 2–7 ms | 0 |
| Burst 1, 12 simultaneous pings | 2–39 ms | 8 |
| Burst 2, 12 simultaneous pings | 1–6 ms | 0 |

Limits of this evidence:

- Capture was partial: 71 of 106 requests. Phase A captured 35 of its 70; phases B and C
  were captured in full.
- It was one run from one location.
- Sustained traffic to cold instances was not tested.
- No model API call was made during the probe.
- The run shows when peaks happened, not why. See Findings.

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
- Some protocol requests exceed 10 ms: 12 of the 71 captured in the probe, by up to
  4.5 times the limit in the highest case.
- Cloudflare tolerated every overrun observed. No request failed.
- Every peak in the probe was on a first request (the first initialize, or the first ping
  after an idle gap) or in the first burst of simultaneous requests. The requests that
  followed straight after were back at 1–7 ms.
- Locally, the first protocol request on a new instance is several times dearer than later
  ones, because of schema building in the SDK.

**Suspected, not confirmed**

- That the peaks on Cloudflare are cold starts: that same first-request cost on newly
  started instances. The timing of the peaks and the local pattern both fit, but nothing
  measured on Cloudflare shows that a peak landed on a new instance. The first ping after
  the 30-second gap was not a peak, so idle time alone does not predict one.

**Unknown**

- How much overrun Cloudflare tolerates, and whether that could change.
- How often new instances start under real use, and what happens under sustained traffic
  to cold instances.
- What the 35 uncaptured phase A requests cost.

## Decision

Accepted for the release candidate without changes: no startup instrumentation, no change
of SDK and no paid plan. The README tells users what was observed and what to watch for.

## Watching for a problem

- In the Cloudflare dashboard, open the Worker's Metrics and look at Errors for
  "Exceeded CPU Time Limits".
- A client would see Error 1102, "Worker exceeded resource limits".
- `npm run measure` and `npm run watch` print the outcome of each request; anything other
  than `ok` is worth investigating.
