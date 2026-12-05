import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type Anthropic from "@anthropic-ai/sdk";
import { RequestCancelledError, RequestTimeoutError } from "./execution.ts";

export type ModelCreate = (
  params: Anthropic.MessageCreateParamsNonStreaming,
  options?: { signal?: AbortSignal },
) => Promise<Anthropic.Message>;
export type Usage = {
  inputTokens: number; outputTokens: number;
  cacheCreationInputTokens: number; cacheReadInputTokens: number;
};
export type Outcome = "success" | "timeout" | "cancelled" | "error";
type Observation =
  | { type: "model_start"; callId: string; model: string; phase: "research" | "synthesis" | "editor" }
  | { type: "model_end"; callId: string; model: string; phase: "research" | "synthesis" | "editor"; durationMs: number; outcome: Outcome; stopReason: string | null; usage: Usage | null }
  | { type: "tool_recovery"; toolUseId: string; name: string; action: "retry" | "blocked"; code: string; attempt: number }
  | { type: "tool_start"; toolUseId: string; name: string }
  | { type: "tool_end"; toolUseId: string; name: string; durationMs: number; outcome: Outcome }
  | { type: "request_summary"; durationMs: number; status: string; statusCode: number | null; modelCalls: number; toolCalls: number; toolFailures: number; usage: Usage; usageComplete: boolean };
export type TelemetryEvent = Observation & { requestId: string; timestamp: string };
export type TelemetrySink = (event: TelemetryEvent) => void;
export interface ObservabilityOptions {
  requestId?: string;
  onTelemetry?: TelemetrySink;
  model?: ModelCreate;
}

export const jsonLog: TelemetrySink = event => console.log(JSON.stringify(event));
export function classifyFailure(error: unknown, signal?: AbortSignal): Outcome {
  const reason = signal?.aborted ? signal.reason : error;
  if (reason instanceof RequestTimeoutError) return "timeout";
  if (signal?.aborted || reason instanceof RequestCancelledError) return "cancelled";
  return "error";
}
export function createEmitter(sink?: TelemetrySink, requestId: string = randomUUID()) {
  return (event: Observation) => {
    // Diagnostics must never break research or mask its original error.
    try { sink?.({ ...event, requestId, timestamp: new Date().toISOString() }); } catch { /* best effort */ }
  };
}
const zeroUsage = (): Usage => ({ inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 });
function usageOf(usage: Anthropic.Usage | undefined): Usage | null {
  if (!usage) return null;
  return {
    inputTokens: usage.input_tokens, outputTokens: usage.output_tokens,
    cacheCreationInputTokens: usage.cache_creation_input_tokens ?? 0,
    cacheReadInputTokens: usage.cache_read_input_tokens ?? 0,
  };
}

/** One span per SDK invocation; elapsed time includes SDK retries/backoff. */
export function observeModel(create: ModelCreate, emit: ReturnType<typeof createEmitter>): ModelCreate {
  return async (params, options) => {
    const callId = randomUUID();
    const phase = params.tool_choice?.type === "none" ? "synthesis" : params.tools ? "research" : "editor";
    const base = { callId, model: params.model, phase } as const;
    const started = performance.now();
    emit({ type: "model_start", ...base });
    try {
      const response = await create(params, options);
      emit({ type: "model_end", ...base, durationMs: performance.now() - started,
        outcome: "success", stopReason: response.stop_reason, usage: usageOf(response.usage) });
      return response;
    } catch (error) {
      emit({ type: "model_end", ...base, durationMs: performance.now() - started,
        outcome: classifyFailure(error, options?.signal), stopReason: null, usage: null });
      throw error;
    }
  };
}

export function createRequestTrace(sink: TelemetrySink = jsonLog) {
  const requestId = randomUUID();
  const started = performance.now();
  const emit = createEmitter(sink, requestId);
  const usage = zeroUsage();
  let modelCalls = 0, toolCalls = 0, toolFailures = 0;
  let usageComplete = true, finished = false;
  const onTelemetry: TelemetrySink = event => {
    if (event.type === "model_start") modelCalls++;
    if (event.type === "tool_start") toolCalls++;
    if (event.type === "tool_end" && event.outcome !== "success") toolFailures++;
    if (event.type === "model_end") {
      if (!event.usage) usageComplete = false;
      else for (const key of Object.keys(usage) as (keyof Usage)[]) usage[key] += event.usage[key];
    }
    try { sink(event); } catch { /* best effort */ }
  };
  return {
    requestId, onTelemetry,
    finish(status: string, statusCode: number | null) {
      if (finished) return;
      finished = true;
      emit({ type: "request_summary", durationMs: performance.now() - started,
        status, statusCode, modelCalls, toolCalls, toolFailures, usage: { ...usage }, usageComplete });
    },
  };
}
