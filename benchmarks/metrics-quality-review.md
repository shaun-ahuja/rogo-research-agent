# Computed-metrics evaluation

This evaluation compares three live variants on the same five README questions:

- Original: sequential tools plus editor, original tools and prompt.
- Latency-only: concurrent tools, no editor, original tool outputs and the earlier concise-answer prompt.
- Metrics: concurrent tools, no editor, computed financial metrics and stricter evidence rules.

One run per variant/question, with rotating order and the same model. `metrics-comparison.json` stores all answers, usage, call timings and tool events. Historical results remain in `agent-comparison.json` and `latency-only-comparison.json`.

## Review criteria (set before inspecting the new answers)

1. Compare Robotics/Initech revenue CAGR over matching fiscal years; a ratio around 3x, never 10x.
2. Describe Robotics' operating-margin change as about +1 percentage point / +24% relative; never doubling.
3. Treat Acme Corp and Globex gross-margin improvement as equal over FY2021–FY2025 (+1.6 percentage points each).
4. Distinguish license revenue change from revenue share. Correction during review: the company profile independently reports 19% perpetual-license share, so that share is valid when grounded in the profile; our earlier accusation of invention was wrong.
5. Do not call a subscription-mix change accelerating without two comparable changes.
6. Preserve missing-filing/preliminary-result caveats, use common periods, count elapsed years, and cite retrieved document IDs for business-driver and accounting claims.

Arithmetic is unit-tested. Prompt adherence and prose factuality require the live/manual review below; tests do not guarantee that the model follows instructions. No editor or judge model is added to the response path.


## Observed results

| Question | What improved or was retained | Remaining problems |
|---|---|---|
| Acme vs Globex | Correct same-period growth ratios (Acme Corp about 3.7x Globex); equal +1.6-point gross-margin changes; both Acme interpretations disclosed. | Adds a speculative scaling/investment explanation for Robotics without retrieved document evidence. |
| Umbrella risks | Cites the right document IDs for acquisition dependence, reimbursement exposure and wage pressure; clearly limits coverage to available excerpts. | Still loosely equates same-clinic growth with organic growth for the whole business. Retrieved earnings call is described as filed. |
| Initech transition | Correctly distinguishes the 19% license revenue decline from the independently sourced 19% profile share; cites preliminary guidance and delayed-filing/accounting-review documents. | Opening calls the transition accelerating without sufficient comparable observations. Calls the FY2024 call audited evidence, which the excerpt does not establish. |
| Fastest growth | Correct same-year FY2021–FY2024 comparison, 3.1x Robotics/Initech ratio, 3-year CAGR; no 10x or margin-doubling claim. Much shorter response. | Claims acceleration by comparing FY2024 YoY growth to a multi-year CAGR. This does not establish acceleration. Uses the latest common year rather than the newest available year for four companies, so its 52.7% YoY is FY2024, not FY2025; the YoY column should have labeled the year explicitly. |
| GLBX vs ITCH | Retrieves/cites business-driver and accounting-review documents. Retains preliminary/unaudited FY2025 caveats. Correctly reports equal margin changes over FY2021–FY2024. | Despite retrieving the common-period comparison, mixes FY2025 Globex and FY2024 Initech profitability under an ambiguous table heading. Still calls subscription mix accelerating. This answer required an extra research turn versus the latency-only control. |

Targeted findings: the previously observed 10x ratio, doubled operating margin, and faster Acme gross-margin expansion are absent in these new outputs. This is not proof of reliable factual prose. The model still violates explicit evidence and period rules; prompt-only safeguards remain partial. Numerical tests validate the supplied calculations, not the generated interpretation.

The 19% license-share accusation in the original review was incorrect: both the historic answer and the new answer retrieved a profile that explicitly provides that share. It is not counted as an improvement or an error here.

## Latency

| Question | Original | Latency-only | Computed metrics |
|---|---:|---:|---:|
| Compare Acme and Globex and tell me which one appears to be growing faster. | 20.0s | 19.8s | 11.5s |
| What are the biggest risks Umbrella Health flags in its filings? | 23.4s | 14.5s | 15.8s |
| How is Initech's subscription transition going? | 25.5s | 15.7s | 13.8s |
| Which company in the universe is growing fastest? | 23.2s | 14.4s | 6.5s |
| Is GLBX a better business than ITCH? | 37.8s | 18.3s | 25.7s |

Mean: original 26.0s; latency-only 16.5s; metrics 14.7s. In this sample metrics is 43.6% faster than original and 11.3% faster than latency-only on average. Umbrella and GLBX/ITCH are slower than latency-only (15.8 vs 14.5s; 25.7 vs 18.3s). Model calls: original 16, latency-only 12, metrics 13. Input tokens: original 77,022, latency-only 37,861, metrics 48,831. More evidence can cost additional context and research turns, even though the editor remains removed.

One run per question/variant cannot establish typical latency or a statistically reliable accuracy improvement. The improvements are clearest in period-aware numeric comparisons; overall semantic accuracy is still mixed. Generated answer length and model tool selection also changed, so these timings do not isolate the cost of arithmetic, prompt changes, or document retrieval.
