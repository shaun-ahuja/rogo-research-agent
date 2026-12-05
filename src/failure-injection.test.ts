import { expect, it, vi } from "vitest";
const { sdkCreate } = vi.hoisted(() => ({ sdkCreate: vi.fn(() => { throw new Error("Paid calls forbidden in offline harness"); }) }));
vi.mock("@anthropic-ai/sdk", () => ({ default: class { messages = { create: sdkCreate }; } }));
vi.mock("node:timers/promises", () => ({ setTimeout: async () => undefined }));
import { runAgent } from "./agent.ts";
import { executeTool } from "./tools.ts";
import { call, injectToolFailures, scriptedModel, text } from "../scripts/failure-injection.ts";
import type { TelemetryEvent } from "./observability.ts";
const company = "Umbrella Health";

it("runs transient recovery against real local tools with correlated privacy-safe recovery telemetry", async () => {
  const injected = injectToolFailures(executeTool, [{ name: "getCompanyDocuments", outcomes: ["transient", "pass"] }]);
  const script = scriptedModel([[call("docs", "getCompanyDocuments", { company })], [text("Offline answer")]]);
  const events: TelemetryEvent[] = [];
  const result = await runAgent("Private question", () => {}, { model: script.model, toolExecutor: injected.execute,
    requestId: "offline-request", onTelemetry: event => events.push(event) });
  expect(result.status).toBe("completed");
  expect(injected.attempts.map(attempt => attempt.outcome)).toEqual(["transient", "pass"]);
  expect(script.requests[1].messages[2].content).toEqual([expect.objectContaining({
    tool_use_id: "docs", content: expect.stringContaining("DOC-UMBR-002"),
  })]);
  expect(events).toContainEqual(expect.objectContaining({ type: "tool_recovery", requestId: "offline-request", toolUseId: "docs", action: "retry", code: "TRANSIENT", attempt: 2 }));
  expect(events.filter(event => event.type === "tool_end")).toEqual([expect.objectContaining({ outcome: "success" })]);
  expect(JSON.stringify(events)).not.toMatch(/Private question|Umbrella Health|Injected transient/);
  expect(sdkCreate).not.toHaveBeenCalled();
});

it("preserves successful siblings and supports a different retrieval path after unavailable discovery", async () => {
  const injected = injectToolFailures(executeTool, [{ name: "getCompanyDocuments", company, outcomes: ["unavailable"] }]);
  const script = scriptedModel([
    [call("failed", "getCompanyDocuments", { company }), call("financials", "getFinancials", { company })],
    [call("fallback", "searchDocuments", { company, query: "acquisition reimbursement" })], [text("Partial evidence answer")],
  ]);
  await runAgent("Risks", () => {}, { model: script.model, toolExecutor: injected.execute });
  const results = script.requests[1].messages[2].content;
  expect(results).toEqual([
    expect.objectContaining({ tool_use_id: "failed", is_error: true, content: expect.stringContaining('"code":"UNAVAILABLE"') }),
    expect.objectContaining({ tool_use_id: "financials", content: expect.stringContaining("computed") }),
  ]);
  expect(script.requests[2].messages[4].content).toEqual([expect.objectContaining({ content: expect.stringContaining("DOC-UMBR-002") })]);
  expect(script.requests[2].tool_choice).toBeUndefined();
  expect(injected.attempts).toHaveLength(3);
});

it("stops persistent failures with synthesis and blocks repeated execution", async () => {
  const injected = injectToolFailures(executeTool, [{ name: "getCompanyDocuments", outcomes: ["transient", "transient"] }]);
  const script = scriptedModel([
    [call("failed", "getCompanyDocuments", { company })], [call("repeat", "getCompanyDocuments", { company })],
    [text("Unable to verify requested evidence.")],
  ]);
  const result = await runAgent("Risks", () => {}, { model: script.model, toolExecutor: injected.execute });
  expect(injected.attempts).toHaveLength(2);
  expect(script.requests).toHaveLength(3);
  expect(script.requests[2].tool_choice).toEqual({ type: "none" });
  expect(script.requests[2].system).toContain("Two consecutive tool turns failed completely");
  expect(script.requests[2].messages[4].content).toEqual([expect.objectContaining({ is_error: true, content: expect.stringContaining("REPEATED_FAILURE") })]);
  expect(result).toMatchObject({ status: "completed", researchLimitReached: false });
});

it("repairs invalid input without executing it, and does not confuse an empty search with failure", async () => {
  const injected = injectToolFailures(executeTool, [{ name: "searchDocuments", outcomes: ["empty"] }]);
  const script = scriptedModel([
    [call("invalid", "getCompanyDocuments", { company: "UMBR" })],
    [call("empty", "searchDocuments", { company, query: "risk" })],
    [call("fixed", "getCompanyDocuments", { company })], [text("Available excerpts only")],
  ]);
  await runAgent("Risks", () => {}, { model: script.model, toolExecutor: injected.execute });
  expect(injected.attempts.map(attempt => attempt.name)).toEqual(["searchDocuments", "getCompanyDocuments"]);
  expect(script.requests[1].messages[2].content).toEqual([expect.objectContaining({ content: expect.stringContaining("INVALID_INPUT"), is_error: true })]);
  expect(script.requests[3].tool_choice).toBeUndefined();
});

it("terminates safely if the failure synthesis still attempts tool calls", async () => {
  const injected = injectToolFailures(executeTool, [{ name: "getCompanyDocuments", outcomes: ["unknown"] }]);
  const script = scriptedModel([
    [call("failed", "getCompanyDocuments", { company })], [call("repeat", "getCompanyDocuments", { company })],
    [call("ignored", "getFinancials", { company })],
  ]);
  expect(await runAgent("Risks", () => {}, { model: script.model, toolExecutor: injected.execute })).toMatchObject({ status: "incomplete" });
  expect(injected.attempts).toHaveLength(1);
});

it("keeps persistent query changes bounded and resets the failure streak after useful success", async () => {
  const injected = injectToolFailures(executeTool, [
    { name: "getCompanyDocuments", outcomes: ["unavailable"] },
    { name: "searchDocuments", outcomes: ["unknown", "unknown"] },
  ]);
  const script = scriptedModel([
    [call("failed", "getCompanyDocuments", { company })],
    [call("useful", "getFinancials", { company })],
    [call("search-one", "searchDocuments", { company, query: "risk" })],
    [call("search-two", "searchDocuments", { company, query: "wages" })],
    [text("Financial evidence available; document research failed.")],
  ]);
  await runAgent("Risks", () => {}, { model: script.model, toolExecutor: injected.execute });
  expect(script.requests[2].tool_choice).toBeUndefined();
  expect(script.requests[3].tool_choice).toBeUndefined();
  expect(script.requests[4].tool_choice).toEqual({ type: "none" });
  expect(script.requests[4].messages[4].content).toEqual([expect.objectContaining({ content: expect.stringContaining("computed") })]);
});
