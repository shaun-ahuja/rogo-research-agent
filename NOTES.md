# Backend improvements

- Removed the full-transcript editor model call. The research model writes the final answer directly.
- Execute independent read-only tools concurrently within each model turn. Preserve tool-result IDs/order and isolate failures with `is_error: true`.
- `getFinancials` preserves raw data/warnings and attaches computed revenue CAGR, latest YoY growth, margins and margin changes with explicit units/periods.
- Added `compareFinancials` for deterministic same-period company comparisons and pairwise revenue CAGR ratios. Common-year comparisons involving Initech end in FY2024. It uses local calculations and the existing 800ms financial-tool simulation; no editor or judge pass is added.
- Null means unavailable, never zero. CAGR counts elapsed years; missing previous-year revenue cannot produce a YoY rate. Invalid company lists fail explicitly.
- Tightened the prompt on computed figures, percentages versus percentage points, comparable periods, revenue shares versus changes, sourced explanations, preliminary data, and unsupported acceleration. Document-search schema now exposes the existing six-term limit.
- Backend only: frontend, chat API response shape, model, output-token limit and research-step limit remain unchanged.

## Validation

`npm run typecheck` and `npm test` pass: 11 tests cover concurrency, ID/order preservation, isolated failures, no editor request, the step-limit fallback, actual growth/margin regressions, missing values/periods, undefined ratios and tool integration. Prose adherence is evaluated live; mock tests cannot establish that a model follows a prompt.

## Live comparison

`npx tsx scripts/compare-agent.ts` runs all five README questions against original, latency-only and metrics variants in rotating order. The earlier variants use frozen original tools. Full outputs, usage and timings: `benchmarks/metrics-comparison.json`. Per-question accuracy findings: `benchmarks/metrics-quality-review.md`. Prior run results remain in `benchmarks/agent-comparison.json` and `benchmarks/latency-only-comparison.json`.

| Question | Original | Latency-only | Computed metrics |
|---|---:|---:|---:|
| Compare Acme and Globex and tell me which one appears to be growing faster. | 20.0s | 19.8s | 11.5s |
| What are the biggest risks Umbrella Health flags in its filings? | 23.4s | 14.5s | 15.8s |
| How is Initech's subscription transition going? | 25.5s | 15.7s | 13.8s |
| Which company in the universe is growing fastest? | 23.2s | 14.4s | 6.5s |
| Is GLBX a better business than ITCH? | 37.8s | 18.3s | 25.7s |

Mean latency: 26.0s original, 16.5s latency-only, 14.7s metrics (43.6% below original; 11.3% below latency-only). Not every question improved: additional evidence retrieval made GLBX/ITCH slower than latency-only. Model calls were 16 / 12 / 13. These are single live samples, not guaranteed speedups or a controlled isolation of each change.

The new answers avoid the previously observed 10x-growth, doubled-margin and faster-Acme-margin claims. Semantic quality remains mixed: unsupported acceleration and a mixed-year profitability table persist despite explicit instructions. Equivalent overall accuracy is not established. Computed tools improve numerical grounding; the model can still misinterpret or ignore it.

Correction to the earlier review: Initech's profile independently supplies a 19% perpetual-license revenue share. It was wrong to call that share invented; the separate 19% revenue decline is a different fact.

## Deliberately deferred

Repeated-call caching, context trimming, stronger runtime enforcement of evidence/period consistency. If tools acquire side effects or external rate limits, revisit unrestricted batch concurrency.

## Completion handling and bounded synthesis

- Interpret model stop reasons explicitly; distinguish completed, refused, truncated, research-limit, and incomplete results. Return completion metadata through the chat API, and include visible notices in limited answer text.
- Keep the 12-call cap, reserving call 12 for synthesis with tools disabled. Summarize accumulated evidence instead of executing a final unused tool batch and discarding the research. Normal requests incur no extra synthesis call.
- Refusal/truncation terminate without tool execution or automatic retry; paused turns continue within the same budget. Empty or inconsistent terminal responses cannot be reported as complete. Synthesis shares the request deadline and cancellation signal.
- Validation: 56 tests pass, along with TypeScript checks. Coverage includes completion states, synthesis evidence and call limits, unexpected responses, synthesis failures/deadlines, API metadata, and prior cancellation/financial regressions. Model behavior was mocked; no new live benchmark or paid model calls were run.

## Shared runtime input validation

- Added Ajv and shared JSON Schemas used for both tool definitions and runtime validation. Tool dispatch accepts unknown inputs and validates before executing; unchecked input casts and duplicate comparison/search validation were removed.
- Validate the chat body before allocating an agent execution scope. Reject blank, non-string, overlong, or unexpected fields, trim valid messages, and return structured JSON errors for invalid requests, malformed JSON, and oversized bodies.
- Cover tool argument types, required/unknown fields, company membership, duplicate comparisons, query boundaries, API rejection without agent calls, and unchanged valid behavior. No new paid model calls or live benchmarks were run.

## Structured observability and benchmark instrumentation

- Added request IDs, structured model/tool spans, token usage, and one request summary for success, incomplete results, invalid requests, upstream errors, deadlines, and disconnects. No questions, arguments, answers, or raw exceptions are logged by the HTTP server.
- Model spans use monotonic timings and unique call IDs; tool spans use tool-use IDs. Token totals distinguish reported usage from unavailable usage on failed calls. Logger failures cannot fail research.
- Replaced source-string rewriting in both benchmark scripts with explicit model injection and the shared telemetry path. Benchmark-only transcript capture and historic research/editor behavior remain available. Script files are included in TypeScript checks. No stored live benchmark results were overwritten.
- Validation includes correlation under concurrent requests, usage aggregation, failure classification, privacy, logger failure isolation, HTTP summaries, and mocked runs of all three benchmark variants. No paid model calls were made.
