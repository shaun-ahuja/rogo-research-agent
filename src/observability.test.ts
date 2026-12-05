import { afterEach, expect, it, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { createEmitter, createRequestTrace, observeModel, type ModelCreate, type TelemetryEvent } from "./observability.ts";
import { RequestCancelledError, RequestTimeoutError } from "./execution.ts";

afterEach(() => { vi.restoreAllMocks(); });
const params: Anthropic.MessageCreateParamsNonStreaming = { model: "test-model", max_tokens: 10, messages: [{ role: "user", content: "private analyst question" }], tools: [] };
function response(): Anthropic.Message {
  return { content: [{ type: "text", text: "private answer" }], stop_reason: "end_turn",
    usage: { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 30, cache_read_input_tokens: 40 } } as Anthropic.Message;
}

it("correlates model spans and reports duration, usage, model, phase, and stop reason without content", async () => {
  const events: TelemetryEvent[] = [];
  const base = vi.fn<ModelCreate>().mockResolvedValue(response());
  const model = observeModel(base, createEmitter(event => events.push(event), "request-1"));
  const controller = new AbortController();
  await model(params, { signal: controller.signal });
  expect(base).toHaveBeenCalledWith(params, { signal: controller.signal });
  expect(events).toHaveLength(2);
  expect(events[0]).toMatchObject({ type: "model_start", requestId: "request-1", phase: "research", model: "test-model" });
  expect(events[1]).toMatchObject({ type: "model_end", requestId: "request-1", callId: events[0].type === "model_start" ? events[0].callId : "",
    outcome: "success", stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 20, cacheCreationInputTokens: 30, cacheReadInputTokens: 40 } });
  expect(events[1].type === "model_end" && events[1].durationMs).toBeGreaterThanOrEqual(0);
  expect(Number.isNaN(Date.parse(events[0].timestamp))).toBe(false);
  expect(JSON.stringify(events)).not.toMatch(/private analyst question|private answer|messages|content/);
});

it.each(["research", "synthesis", "editor"] as const)("labels %s calls explicitly", async phase => {
  const events: TelemetryEvent[] = [];
  const model = observeModel(async () => response(), createEmitter(event => events.push(event)));
  const { tools: _tools, ...withoutTools } = params;
  await model(phase === "editor" ? withoutTools : { ...params, ...(phase === "synthesis" ? { tool_choice: { type: "none" } } : {}) });
  expect(events[0]).toHaveProperty("phase", phase);
  expect(events[1]).toHaveProperty("phase", phase);
});

it.each([
  [new Error("secret upstream details"), "error"],
  [new RequestTimeoutError(), "timeout"],
  [new RequestCancelledError(), "cancelled"],
] as const)("records a failed model call once without swallowing the original error (%#)", async (reason, outcome) => {
  const events: TelemetryEvent[] = [];
  const controller = new AbortController();
  if (outcome !== "error") controller.abort(reason);
  const model = observeModel(async () => { throw reason; }, createEmitter(event => events.push(event)));
  await expect(model(params, { signal: controller.signal })).rejects.toBe(reason);
  expect(events).toHaveLength(2);
  expect(events[1]).toMatchObject({ type: "model_end", outcome, usage: null, stopReason: null });
  expect(JSON.stringify(events)).not.toContain("secret upstream details");
});

it("aggregates calls, tool failures, and token usage in exactly one summary", async () => {
  const events: TelemetryEvent[] = [];
  const trace = createRequestTrace(event => events.push(event));
  const emit = createEmitter(trace.onTelemetry, trace.requestId);
  const model = observeModel(async () => response(), emit);
  await model(params);
  await model(params);
  emit({ type: "tool_start", toolUseId: "tool-1", name: "getFinancials" });
  emit({ type: "tool_end", toolUseId: "tool-1", name: "getFinancials", durationMs: 5, outcome: "error" });
  trace.finish("completed", 200);
  trace.finish("cancelled", null);
  const summaries = events.filter(event => event.type === "request_summary");
  expect(summaries).toHaveLength(1);
  expect(summaries[0]).toMatchObject({ requestId: trace.requestId, status: "completed", statusCode: 200,
    modelCalls: 2, toolCalls: 1, toolFailures: 1, usageComplete: true,
    usage: { inputTokens: 200, outputTokens: 40, cacheCreationInputTokens: 60, cacheReadInputTokens: 80 } });
});

it("marks usage incomplete when a model call fails", async () => {
  const events: TelemetryEvent[] = [];
  const trace = createRequestTrace(event => events.push(event));
  const model = observeModel(async () => { throw new Error("failure"); }, createEmitter(trace.onTelemetry, trace.requestId));
  await expect(model(params)).rejects.toThrow("failure");
  trace.finish("upstream_error", 502);
  expect(events.at(-1)).toMatchObject({ type: "request_summary", usageComplete: false, modelCalls: 1, usage: { inputTokens: 0, outputTokens: 0 } });
});

it("does not let a broken telemetry sink alter model results or mask errors", async () => {
  const trace = createRequestTrace(() => { throw new Error("logger failed"); });
  const emit = createEmitter(trace.onTelemetry, trace.requestId);
  await expect(observeModel(async () => response(), emit)(params)).resolves.toMatchObject({ stop_reason: "end_turn" });
  const failure = new Error("original failure");
  await expect(observeModel(async () => { throw failure; }, emit)(params)).rejects.toBe(failure);
  expect(() => trace.finish("upstream_error", 502)).not.toThrow();
});
