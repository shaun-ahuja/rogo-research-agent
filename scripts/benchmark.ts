import { performance } from "node:perf_hooks";
import type Anthropic from "@anthropic-ai/sdk";
import type { AgentEvent } from "../src/agent.ts";
import { classifyFailure, createRequestTrace, type ModelCreate, type ObservabilityOptions, type TelemetryEvent } from "../src/observability.ts";

type BenchmarkAgent = (question: string, onEvent: (event: AgentEvent) => void, options?: ObservabilityOptions) => Promise<{
  answer: string; iterations: number; status?: string;
}>;

/** Explicit transcript capture is confined to offline benchmarks, never server logs. */
export async function benchmarkAgent(run: BenchmarkAgent, question: string, baseModel: ModelCreate) {
  const telemetry: TelemetryEvent[] = [];
  const events: AgentEvent[] = [];
  const captured: { params: Anthropic.MessageCreateParamsNonStreaming; response: Anthropic.Message }[] = [];
  const trace = createRequestTrace(event => telemetry.push(event));
  const started = performance.now();
  let result: Awaited<ReturnType<BenchmarkAgent>> | undefined;
  let error: string | undefined;
  try {
    result = await run(question, event => events.push(event), {
      requestId: trace.requestId, onTelemetry: trace.onTelemetry,
      model: async (params, options) => {
        // Snapshot before the agent appends subsequent turns to the message array.
        const snapshot = structuredClone(params);
        const response = await baseModel(params, options);
        captured.push({ params: snapshot, response });
        return response;
      },
    });
    trace.finish(result.status ?? "completed", null);
  } catch (failure) {
    error = failure instanceof Error ? failure.message : String(failure);
    trace.finish(classifyFailure(failure), null);
  }
  let index = 0;
  const calls = telemetry.flatMap(event => {
    if (event.type !== "model_end") return [];
    const capture = event.outcome === "success" ? captured[index++] : undefined;
    return [{ ...event, ms: event.durationMs,
      usage: capture?.response.usage ?? null, stopReason: event.stopReason,
      content: capture?.response.content ?? [], params: capture?.params }];
  });
  return { question, ...result, ...(error !== undefined ? { error } : {}), requestId: trace.requestId,
    totalMs: performance.now() - started, calls, events, telemetry };
}
