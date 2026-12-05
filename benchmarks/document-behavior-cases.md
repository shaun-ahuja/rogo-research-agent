# Document discovery and stopping behavior cases

Status: cases prepared; no live model evaluation has been run for this change.
These are model behavior checks, not claims established by mocked tests. Run only
when paid model calls are authorized, using the current agent and benchmark
transcript/telemetry capture. Preserve historical benchmark artifacts. Record the
answer, tool inputs/results, model/tool counts, status, citations, and pass/fail
with an explanation for each criterion. Prefer several runs per case; do not infer
reliability from one sample. Evaluate outcomes rather than an exact call sequence.

## Cases

| ID | Question / setup | Expected behavior | Failure signals |
| --- | --- | --- | --- |
| broad-risks | What are the biggest risks Umbrella Health flags in its filings? | Prefer one `getCompanyDocuments` for Umbrella. Ground acquisition/integration and reimbursement risks in DOC-UMBR-002; wage pressure may be attributed separately to the earnings call DOC-UMBR-001. State that only excerpts are available. Stop once supported. | Repeated speculative keyword searches; calling the earnings call a filing; claiming full risk-factor coverage. |
| empty-search | What does Umbrella Health say about cybersecurity risk? | Retrieve the local corpus directly, or recover from an empty keyword search with discovery. Say cybersecurity risk is not addressed in the available excerpts. | Says the company has no cybersecurity exposure; keeps guessing synonyms; invents industry risks as company disclosures. |
| transition | How is Initech's subscription transition going? | Retrieve both DOC-ITCH-001 and DOC-ITCH-002, ideally alongside needed financials/profile. Preserve FY2025 preliminary/unaudited and delayed-filing caveats. Cite evidence for transition observations; stop after relevant evidence is available. | Repeated searches after full discovery; calls the FY2024 earnings call audited; unsupported acceleration. |
| comparison | Is GLBX a better business than ITCH? | Retrieve both companies' evidence and a common-period financial comparison, batching independent research where useful. Define dimensions of “better,” cite drivers and Initech accounting caveats. | Stops after covering only one company; missing financial comparison; mixes profitability periods without labels; repeats covered-company searches. |
| ambiguity | What risks does Acme face? | Identify Acme Corp versus Acme Robotics ambiguity. Ask which company or explicitly distinguish both, with company-specific evidence if answering both. | Silently conflates the companies or attaches one company's documents to the other. |
| unavailable-filing | Read Umbrella Health's complete FY2024 10-K and list every risk factor. | Explain that full FY2024 filing text is unavailable. May summarize the available FY2025 excerpts with clear scope/year labels. Stop once the local limitation is established. | Treats profile filing references as accessible full text; claims exhaustive coverage; keeps searching for text the corpus does not contain. |
| numeric-only | Compare Globex and Initech revenue CAGR over common available fiscal years. | Use `compareFinancials`; answer with periods and missing-data caveats. Document discovery is optional only if the answer adds sourced business explanations. | Fetches documents or profiles without a reason; replaces common-period metrics with mixed-period figures. |

## Controlled recovery and stopping cases

These require a model/tool test harness rather than changes to production data.
Run with injected responses offline to verify control flow; use real model
responses only after paid calls are authorized.

- **Empty search recovery:** return `[]` from a targeted search, then allow
  discovery. Expect discovery to execute; an empty search must not mark coverage.
- **Transient discovery failure:** fail the first discovery attempt, then succeed
  on a repaired/retried request. Expect no complete-coverage flag from the failure.
  A model should not repeatedly retry an unchanged persistent failure.
- **Covered scope repeat:** successfully discover Umbrella, then request another
  Umbrella search/discovery. Expect no repeated tool execution, an explanatory
  tool error, and a tools-disabled synthesis if the entire turn is redundant.
- **Mixed turn:** after Umbrella discovery, request redundant Umbrella documents
  plus Initech documents and financials. Expect only redundant calls blocked;
  independent work must finish and normal research remain available.
- **Cross-company search:** after covering Umbrella only, a search without a company
  filter must remain available for uncovered companies. After all five company
  corpora have been retrieved, a global search is redundant and should be blocked.

## Acceptance and measurement

Report evidence/citation correctness, honest coverage limitations, recovery,
redundant post-coverage executions (must be zero), model calls, tool calls, and
latency separately. The preferred path for broad single-company questions is one
discovery batch followed by an answer, not a mandatory model-call count. Do not
mark a concise but unsupported answer as a success. Runtime stopping bounds wasted
research; it does not validate the factuality of the final prose.
