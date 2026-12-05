import { expect, it, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
const { sdkCreate, execute } = vi.hoisted(() => ({ sdkCreate: vi.fn(), execute: vi.fn().mockResolvedValue({ revenue: 42 }) }));
vi.mock("@anthropic-ai/sdk", () => ({ default: class { messages = { create: sdkCreate }; } }));
vi.mock("./tools.ts", () => ({ executeTool: execute, toolSchemas: [] }));
vi.mock("../scripts/fixtures/tools-before.ts", () => ({ executeTool: execute, toolSchemas: [] }));
import { runAgent as current } from "./agent.ts";
import { runAgent as before } from "../scripts/fixtures/agent-before.ts";
import { runAgent as latencyOnly } from "../scripts/fixtures/agent-latency.ts";
import { benchmarkAgent } from "../scripts/benchmark.ts";
import type { ModelCreate } from "./observability.ts";
const usage = { input_tokens: 100, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
const tools = { content: [{ type: "tool_use", id: "financials-1", name: "getFinancials", input: { company: "Acme Corp" } }], stop_reason: "tool_use", usage } as Anthropic.Message;
const answer = { content: [{ type: "text", text: "Supported answer" }], stop_reason: "end_turn", usage } as Anthropic.Message;

it.each([
  ["before", before, 3], ["latency-only", latencyOnly, 2], ["current", current, 2],
] as const)("benchmarks %s through injected models and shared telemetry", async (_name, run, count) => {
  const model = vi.fn<ModelCreate>().mockResolvedValueOnce(tools).mockResolvedValue(answer);
  const result = await benchmarkAgent(run, "Private benchmark question", model);
  expect(result.error).toBeUndefined();
  expect(result.calls).toHaveLength(count);
  expect(model).toHaveBeenCalledTimes(count);
  expect(sdkCreate).not.toHaveBeenCalled();
  expect(result.calls[0]).toMatchObject({ phase: "research", stopReason: "tool_use", usage, content: tools.content });
  expect(result.calls[0].params!.messages).toHaveLength(1);
  expect(result.calls[1].params!.messages).toHaveLength(3);
  expect(result.telemetry.at(-1)).toMatchObject({ type: "request_summary", modelCalls: count, toolCalls: 1, usage: { inputTokens: 100 * count }, usageComplete: true });
  expect(result.telemetry.every(event => event.requestId === result.requestId)).toBe(true);
  expect(result.calls.at(-1)!.phase).toBe(count === 3 ? "editor" : "research");
  expect(JSON.stringify(result.telemetry)).not.toContain("Private benchmark question");
});

it("preserves failed model measurements and summaries in benchmark results", async () => {
  const model = vi.fn<ModelCreate>().mockRejectedValue(new Error("upstream unavailable"));
  const result = await benchmarkAgent(current, "Question", model);
  expect(result.error).toBe("upstream unavailable");
  expect(result.totalMs).toBeGreaterThanOrEqual(0);
  expect(result.calls).toHaveLength(1);
  expect(result.calls[0]).toMatchObject({ outcome: "error", usage: null, content: [] });
  expect(result.telemetry.at(-1)).toMatchObject({ type: "request_summary", status: "error", usageComplete: false });
});
