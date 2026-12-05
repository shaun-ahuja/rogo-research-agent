import assert from "node:assert/strict";
import { runAgent } from "../src/agent.ts";
import { executeTool } from "../src/tools.ts";
import { call, injectToolFailures, scriptedModel, text, type FaultRule } from "./failure-injection.ts";

// Both dependencies are explicitly injected. No SDK model invocation is possible.
const company = "Umbrella Health";
const scenarios: { name: string; rules: FaultRule[]; steps: Parameters<typeof scriptedModel>[0] }[] = [
  { name: "transient recovery", rules: [{ name: "getCompanyDocuments", outcomes: ["transient", "pass"] }],
    steps: [[call("docs", "getCompanyDocuments", { company })], [text("Scripted: recovered local excerpts are available.")]] },
  { name: "unavailable discovery with search fallback", rules: [{ name: "getCompanyDocuments", outcomes: ["unavailable"] }],
    steps: [[call("docs", "getCompanyDocuments", { company })],
      [call("fallback", "searchDocuments", { company, query: "acquisition reimbursement" })],
      [text("Scripted: use retrieved search evidence, disclose incomplete discovery.")]] },
  { name: "invalid argument repair", rules: [], steps: [[call("bad", "getCompanyDocuments", { company: "UMBR" })],
    [call("fixed", "getCompanyDocuments", { company })], [text("Scripted: corrected company lookup succeeded.")]] },
  { name: "empty search discovery", rules: [{ name: "searchDocuments", outcomes: ["empty"] }],
    steps: [[call("empty", "searchDocuments", { company, query: "risk" })],
      [call("discover", "getCompanyDocuments", { company })], [text("Scripted: empty keyword results did not establish absence of risk.")]] },
  { name: "persistent failure stopping", rules: [{ name: "getCompanyDocuments", outcomes: ["transient", "transient"] }],
    steps: [[call("docs", "getCompanyDocuments", { company })], [call("repeat", "getCompanyDocuments", { company })],
      [text("Scripted: requested evidence unavailable; no supported risk assessment can be made.")]] },
];
for (const scenario of scenarios) {
  const injected = injectToolFailures(executeTool, scenario.rules);
  const script = scriptedModel(scenario.steps);
  const result = await runAgent("What risks does Umbrella disclose?", () => {}, { model: script.model, toolExecutor: injected.execute });
  assert.equal(result.status, "completed");
  assert.equal(script.requests.length, scenario.steps.length);
  const expectedAttempts = scenario.name === "invalid argument repair" ? 1 : 2;
  assert.equal(injected.attempts.length, expectedAttempts);
  assert.equal(script.requests.at(-1)?.tool_choice?.type === "none", scenario.name === "persistent failure stopping");
  console.log(JSON.stringify({ scenario: scenario.name, status: result.status, modelCalls: script.requests.length,
    finalToolsDisabled: script.requests.at(-1)?.tool_choice?.type === "none",
    attempts: injected.attempts.map(attempt => ({ name: attempt.name, outcome: attempt.outcome })) }));
}
