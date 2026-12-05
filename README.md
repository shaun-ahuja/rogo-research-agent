# Rogo Research Agent — engineering exercise

This is a small, working research agent. An analyst asks a question about a company;
the agent calls a few research tools and answers.

It was prototyped quickly. It works, and it is not finished.

## Your task

**Review the implementation and improve the areas you believe would have the highest impact.**

Possible areas include:

- **Product / UX** — interaction quality, communicating progress, handling ambiguous
  requests, presenting answers clearly, error states
- **Agent behavior** — tool selection, repeated or unnecessary tool calls, loop and
  stopping behavior, handling tool failures, maintaining useful context, answer quality
- **Performance / efficiency** — latency, unnecessary model or tool calls, parallelizing
  independent work, context and token usage
- **Engineering quality** — architecture, reliability, maintainability, testing,
  observability, error handling

You do **not** need to address every area. We care much more about the quality of your
decisions than the amount of code you write. A focused, well-reasoned change to two
areas beats a shallow pass over all four.

**Please spend no more than 60–90 minutes.** Stop when the time is up, even mid-thought.
We would rather see what you chose to do first.

**You may use any AI coding tools you normally use** — Claude Code, Cursor, Codex,
whatever your setup is. We use them too. You will be asked to explain the code you
submit, including code a tool generated for you.

We will discuss your approach and implementation in the interview.

## Setup

Requires Node 22 (or Node 20.19+).

```bash
npm install
cp .env.example .env   # then paste in the API key we sent you
npm run dev
```

Open http://localhost:5173. The agent server logs its tool calls to the terminal,
which is usually the fastest way to see what the agent is actually doing.

## Try it

Some questions to start with:

- "Compare Acme and Globex and tell me which one appears to be growing faster."
- "What are the biggest risks Umbrella Health flags in its filings?"
- "How is Initech's subscription transition going?"
- "Which company in the universe is growing fastest?"
- "Is GLBX a better business than ITCH?"

## The code

Nine files matter:

| File | What it is |
| --- | --- |
| `src/server.ts` | Express server, one `POST /api/chat` endpoint |
| `src/agent.ts` | The agent loop — system prompt, tool-use loop, final answer |
| `src/tools.ts` | Tool schemas and tool execution |
| `src/data.ts` | All the research data. Fictional, local, deterministic |
| `src/ui/App.tsx` | The chat interface |
| `src/ui/main.tsx`, `src/ui/styles.css` | Mount point and styling |
| `vite.config.ts`, `package.json` | Vite dev server proxies `/api` to port 8787 |

There are five fictional companies. The tools are backed entirely by `src/data.ts` —
no network calls, no credentials beyond the model key, nothing to set up. Each tool
sleeps for a few hundred milliseconds to stand in for a real API.

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Runs the agent server and the web UI together |
| `npm run dev:server` | Agent server only, on port 8787 |
| `npm run dev:web` | Web UI only, on port 5173 |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Runs Vitest |

The model defaults to `claude-sonnet-5`. Set `ROGO_MODEL` in `.env` to change it.

## Submitting

Commit your work on a branch and send us the repo (or a zip, or a PR — whatever is
easiest). If you want to leave notes on what you changed and why, add a short
`NOTES.md`. Bullet points are fine; please don't write a design document.

If you noticed something you deliberately chose *not* to fix, that is worth a line
too — we will ask about it either way.

## Current implementation notes

Backend changes and current validation results are documented in [NOTES.md](NOTES.md).
The agent now runs independent tools concurrently, returns answers without an editor
pass, and supplies computed financial comparisons. See
[the latest quality review](benchmarks/metrics-quality-review.md) for measured latency
and remaining answer-quality limitations. Run `npm run typecheck` and `npm test`
to verify the current code; `npx tsx scripts/compare-agent.ts` reruns the live comparison
using the configured model API key.

## Request deadlines and cancellation

Research requests have a 60-second wall-clock deadline covering all model calls, retries, and tools. Set `ROGO_REQUEST_TIMEOUT_MS` in `.env` to change the HTTP request budget (positive integer milliseconds, at most 2147483647). Direct `runAgent` callers can pass `{ signal, timeoutMs }` as the third argument; their default budget is also 60 seconds.

Model requests have a 30-second per-attempt timeout and at most one SDK retry, always within the overall deadline. Closing the browser connection cancels active model calls and tool waits. Cancellation stops further research turns instead of becoming a recoverable tool error. Timers and abort listeners are cleaned up when requests finish.

The API retains the `answer` field and also returns completion metadata (described below). Deadline expiry returns HTTP 504 with `code: "REQUEST_TIMEOUT"`; other upstream failures return HTTP 502 with `code: "UPSTREAM_ERROR"` and a generic message. Disconnected clients receive no further response.

## Completion states and research budget

`runAgent` and `/api/chat` return `status`, `stopReason`, and `researchLimitReached` alongside `answer` (`runAgent` also returns `iterations`). Status values are:

- `completed`: a nonempty answer ended normally.
- `research_limit`: the final synthesis ended normally after the research budget was exhausted. The answer includes a visible limitation notice.
- `truncated`: the model reached its output-token or context-window limit. Available text is preserved with an incomplete-answer notice. Partial tool calls are not executed.
- `refused`: the model refused the request; its text is preserved, with a fallback if it returned no text.
- `incomplete`: an empty, unexpected, or inconsistent response, or a final synthesis that did not finish. The answer includes an incomplete-answer notice.

The total limit remains 12 model calls: up to 11 research calls followed, if needed, by a final synthesis with `tool_choice: none`. Synthesis uses the original question and all prior tool results, preserves evidence caveats, and cannot launch more tools. Ordinary answers return immediately without a synthesis call. `pause_turn` continues within the existing call budget; truncation and refusal terminate immediately without automatic recovery calls. Unexpected stop reasons are treated as incomplete rather than successful.

Completion states return HTTP 200 with explicit metadata; deadline and upstream errors retain their HTTP 504/502 behavior. The final synthesis shares the existing deadline and cancellation signal, and never starts after cancellation. `researchLimitReached` remains true even if synthesis is truncated, refused, or incomplete. The current UI displays limitation notices through the existing `answer` text.

## Runtime input validation

JSON Schemas in `src/input-schemas.ts` are compiled once with Ajv. The same tool schemas are passed to the model and used before tool execution. Validation does not coerce types, drop unknown properties, or insert defaults.

- `/api/chat` requires a JSON object containing only `message`: a nonblank string of at most 10,000 Unicode characters, checked before trimming. Valid messages are trimmed before research starts. Invalid inputs return HTTP 400 with `code: "INVALID_INPUT"` and field-level `issues`. Malformed JSON returns HTTP 400 / `INVALID_JSON`; bodies exceeding Express's 100 KB JSON limit return HTTP 413 / `PAYLOAD_TOO_LARGE`. No research starts for rejected requests.
- Tool inputs must be objects with only the declared fields. Company lookups require exact names from the coverage universe. Search queries must be nonblank strings of at most 200 Unicode characters; document search additionally requires one to six whitespace-separated terms. Comparisons require two to five distinct, supported company names.
- Invalid tool inputs fail before any simulated tool wait, with field-level corrective messages returned through the existing isolated tool-error path. Valid sibling tools can still complete.

## Structured observability

Each `POST /api/chat` receives a generated UUID in its `X-Request-ID` response header. Client-supplied IDs are not trusted. JSON log events carry that request ID and a UTC timestamp:

- `model_start` / `model_end`: unique call ID, model, research/synthesis/editor phase, monotonic elapsed milliseconds, outcome, stop reason, and reported input/output/cache token counts. Each span covers one SDK invocation, including retries and backoff, rather than individual HTTP attempts.
- `tool_start` / `tool_end`: tool-use ID, name, elapsed milliseconds, and success/error/timeout/cancelled outcome. Concurrent tools remain distinguishable.
- `request_summary`: one terminal record with total duration, completion/failure status, HTTP status (null for disconnected clients), model/tool call counts, tool failures, token totals, and `usageComplete`. Failed calls may have unreported token consumption: recorded totals are known usage only, not a billing estimate. Invalid requests and disconnected uploads also receive summaries.

Production telemetry excludes questions, tool arguments, model content, and raw exception messages. Logger failures do not change agent results. `createApp` accepts an optional third-argument telemetry sink for integration with another logger. Direct `runAgent` callers can supply `requestId` and `onTelemetry` to collect spans; HTTP and benchmark wrappers own the terminal request summary.

Both comparison scripts use `scripts/benchmark.ts` and the same model telemetry through an injectable model function. They no longer rewrite source or create temporary modules. Historical fixtures retain their original research/editor behavior with instrumentation hooks. Benchmarks explicitly capture transcripts in local output artifacts for quality review; that capture is separate from production logging. All variants use an injected 30-second model-attempt timeout and one retry; the current agent additionally retains its 60-second overall default deadline. TypeScript checks now include benchmark scripts.

## Document discovery

For broad company questions, `getCompanyDocuments` returns all locally available
research excerpts with IDs, source types, dates, full text and coverage limits.
Keyword search remains available for targeted lookups; no matches do not mean no
risks or evidence exist. After complete company discovery, redundant document calls
are blocked for that request. A wholly redundant document turn triggers a final
synthesis with tools disabled; mixed turns can continue researching uncovered data.
See [the behavior eval cases](benchmarks/document-behavior-cases.md) for expected
model behavior and manual review criteria. No live evaluation of this change has
been run.

## Bounded tool failure recovery (offline demo)

Run `npm run demo:recovery` to exercise transient recovery, unavailable evidence
with search fallback, invalid-argument repair, empty search recovery, and persistent
failure stopping. It uses scripted model responses and real deterministic local
tools with injected failures; it makes no model API calls and needs no API key.
The command asserts scenario outcomes and prints attempt counts. Scripted answers
illustrate control flow; they do not evaluate model reasoning or factual prose.

The runtime retries only explicitly typed `TRANSIENT` failures: once per logical
call, at most three automatic retries across the request, with a cancellable 100ms
backoff inside the existing total deadline. Invalid arguments, unavailable evidence,
and unknown exceptions are not automatically retried. Model-facing errors include
codes and corrective guidance; unknown exception text is withheld. Failed identical
requests are blocked for the rest of the request; unavailable evidence also blocks
query variations for the same tool/company scope. Other tools and scopes remain
available. Concurrent identical calls share execution and retry allowance.

After two consecutive turns in which every tool result is an error, the agent
synthesizes with tools disabled, preserves successful evidence, and adds a visible
limitation notice. A normally ended synthesis has `completed` status; this does not
assert evidence completeness. Mixed successful turns and empty searches reset the
failure streak. Existing refusal/truncation handling and total call/deadline caps
still apply. Recovery does not automatically replace one source with another:
choosing an alternative and writing an honest interpretation remain model behavior.

`AgentOptions.toolExecutor` supports explicit in-process injection; no failure mode
is exposed through `/api/chat`. `scripts/failure-injection.ts` provides reusable
fault rules and a scripted model that fails if its response sequence is exhausted.
The `tool_recovery` telemetry event records retry/blocked action, failure code,
attempt number and tool-use ID without arguments or raw exception messages. Existing
tool spans/counts describe logical calls (including blocked calls), not adapter
attempts; retry events account for automatic second attempts.
