import { beforeEach, expect, it, vi } from "vitest";

const { create, execute } = vi.hoisted(() => ({ create: vi.fn(), execute: vi.fn() }));
vi.mock("@anthropic-ai/sdk", () => ({ default: class { messages = { create }; } }));
vi.mock("./tools.ts", () => ({ executeTool: execute, toolSchemas: [] }));
import { runAgent, type AgentEvent } from "./agent.ts";

const answer = { content: [{ type: "text", text: "Supported answer." }] };
const tools = { content: [
  { type: "tool_use", id: "first", name: "getFinancials", input: { company: "Acme Corp" } },
  { type: "tool_use", id: "second", name: "getFinancials", input: { company: "Globex Inc" } },
] };
beforeEach(() => { vi.resetAllMocks(); });

it("returns the research answer directly without an editor request", async () => {
  create.mockResolvedValueOnce(answer);
  expect(await runAgent("Question", () => {})).toEqual({ answer: "Supported answer.", iterations: 1 });
  expect(create).toHaveBeenCalledTimes(1);
});

it("starts both tools before either completes and preserves result IDs and order", async () => {
  create.mockResolvedValueOnce(tools).mockResolvedValueOnce(answer);
  let finishFirst!: (value: unknown) => void;
  let finishSecond!: (value: unknown) => void;
  execute.mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { finishSecond = resolve; }));
  const events: AgentEvent[] = [];
  const pending = runAgent("Compare", event => events.push(event));
  await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
  expect(create).toHaveBeenCalledTimes(1);
  finishSecond({ revenue: 20 });
  await Promise.resolve();
  expect(create).toHaveBeenCalledTimes(1);
  finishFirst({ revenue: 10 });
  await pending;
  expect(create.mock.calls[1][0].messages[2].content).toEqual([
    { type: "tool_result", tool_use_id: "first", content: '{"revenue":10}' },
    { type: "tool_result", tool_use_id: "second", content: '{"revenue":20}' },
  ]);
  expect(events.filter(e => e.type === "tool_start")).toHaveLength(2);
  expect(events.filter(e => e.type === "tool_end")).toHaveLength(2);
  expect(create).toHaveBeenCalledTimes(2);
});

it("reports one failed tool without losing successful sibling results", async () => {
  create.mockResolvedValueOnce(tools).mockResolvedValueOnce(answer);
  execute.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce({ revenue: 20 });
  const events: AgentEvent[] = [];
  await runAgent("Compare", event => events.push(event));
  expect(create.mock.calls[1][0].messages[2].content).toEqual([
    { type: "tool_result", tool_use_id: "first", content: "getFinancials returned: unavailable", is_error: true },
    { type: "tool_result", tool_use_id: "second", content: '{"revenue":20}' },
  ]);
  expect(events).toContainEqual({ type: "tool_failed", name: "getFinancials", message: "unavailable" });
  expect(events.filter(e => e.type === "tool_end")).toHaveLength(2);
});

it("returns the step-limit fallback without making an editor call", async () => {
  create.mockResolvedValue({ content: [tools.content[0]] });
  execute.mockResolvedValue({});
  const result = await runAgent("Keep researching", () => {});
  expect(result.iterations).toBe(12);
  expect(result.answer).toContain("ran out of research steps");
  expect(create).toHaveBeenCalledTimes(12);
});
