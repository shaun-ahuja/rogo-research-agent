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

Repeated-call caching, context trimming, broader tool-input validation, stop-reason handling, synthesis at the research-step limit and stronger runtime enforcement of evidence/period consistency. If tools acquire side effects or external rate limits, revisit unrestricted batch concurrency.
