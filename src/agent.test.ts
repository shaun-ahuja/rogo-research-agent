import { beforeEach, expect, it, vi } from "vitest";

const { create, execute } = vi.hoisted(() => ({ create: vi.fn(), execute: vi.fn() }));
vi.mock("@anthropic-ai/sdk", () => ({ default: class { messages = { create }; } }));
vi.mock("./tools.ts", () => ({ executeTool: execute, toolSchemas: [] }));
import { runAgent, type AgentEvent } from "./agent.ts";

const answer = { stop_reason: "end_turn", content: [{ type: "text", text: "Supported answer." }] };
const tools = { stop_reason: "tool_use", content: [
  { type: "tool_use", id: "first", name: "getFinancials", input: { company: "Acme Corp" } },
  { type: "tool_use", id: "second", name: "getFinancials", input: { company: "Globex Inc" } },
] };
beforeEach(() => { vi.resetAllMocks(); });

it("returns the research answer directly without an editor request", async () => {
  create.mockResolvedValueOnce(answer);
  expect(await runAgent("Question", () => {})).toEqual({ answer: "Supported answer.", iterations: 1, status: "completed", stopReason: "end_turn", researchLimitReached: false });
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
    { type: "tool_result", tool_use_id: "first", content: expect.stringContaining('"code":"UNKNOWN"'), is_error: true },
    { type: "tool_result", tool_use_id: "second", content: '{"revenue":20}' },
  ]);
  expect(events).toContainEqual({ type: "tool_failed", name: "getFinancials", message: expect.stringContaining('"code":"UNKNOWN"') });
  expect(events.filter(e => e.type === "tool_end")).toHaveLength(2);
});

it("reserves call 12 for synthesis using all prior tool results without executing more tools", async () => {
  for (let i = 0; i < 11; i++) create.mockResolvedValueOnce({ ...tools, content: [tools.content[0]] });
  create.mockResolvedValueOnce(answer);
  execute.mockResolvedValue({ revenue: 42 });
  const result = await runAgent("Keep researching", () => {});
  expect(result).toMatchObject({ iterations: 12, status: "research_limit", stopReason: "end_turn", researchLimitReached: true });
  expect(result.answer).toContain("Research limit reached");
  expect(result.answer).toContain("Supported answer.");
  expect(create).toHaveBeenCalledTimes(12);
  expect(execute).toHaveBeenCalledTimes(11);
  const final = create.mock.calls[11][0];
  expect(final.tool_choice).toEqual({ type: "none" });
  expect(final.system).toContain("using only evidence already retrieved");
  expect(final.messages[0]).toEqual({ role: "user", content: "Keep researching" });
  expect(final.messages[22].content[0]).toMatchObject({ type: "tool_result", content: '{"revenue":42}' });
  expect(create.mock.calls[10][0].tool_choice).toBeUndefined();
});

it("does not start a model call when already cancelled", async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled");
  controller.abort(reason);
  await expect(runAgent("Question", () => {}, { signal: controller.signal })).rejects.toBe(reason);
  expect(create).not.toHaveBeenCalled();
});

it("aborts an in-flight model request when the deadline expires", async () => {
  create.mockImplementation((_params, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("SDK abort")), { once: true });
  }));
  await expect(runAgent("Question", () => {}, { timeoutMs: 10 })).rejects.toMatchObject({ name: "RequestTimeoutError" });
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0][1].signal.aborted).toBe(true);
});

it("cancels all active sibling tools without reporting ordinary tool failures or starting another turn", async () => {
  create.mockResolvedValueOnce(tools);
  execute.mockImplementation((_name, _input, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("tool abort")), { once: true });
  }));
  const controller = new AbortController();
  const events: AgentEvent[] = [];
  const pending = runAgent("Compare", event => events.push(event), { signal: controller.signal });
  const reason = new Error("browser disconnected");
  const assertion = expect(pending).rejects.toBe(reason);
  await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
  controller.abort(reason);
  await assertion;
  expect(execute.mock.calls.every(call => call[2].aborted)).toBe(true);
  expect(create).toHaveBeenCalledTimes(1);
  expect(events.some(event => event.type === "tool_failed")).toBe(false);
});

it("stops active tools at the deadline without another model request", async () => {
  create.mockResolvedValueOnce(tools);
  execute.mockImplementation((_name, _input, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("tool abort")), { once: true });
  }));
  await expect(runAgent("Compare", () => {}, { timeoutMs: 20 })).rejects.toMatchObject({ name: "RequestTimeoutError" });
  expect(execute).toHaveBeenCalledTimes(2);
  expect(create).toHaveBeenCalledTimes(1);
});

it.each(["max_tokens", "model_context_window_exceeded"])("marks %s as truncated and does not execute partial tool calls", async stop_reason => {
  create.mockResolvedValueOnce({ stop_reason, content: [{ type: "text", text: "Partial answer" }, ...tools.content] });
  const result = await runAgent("Question", () => {});
  expect(result).toMatchObject({ status: "truncated", stopReason: stop_reason, researchLimitReached: false });
  expect(result.answer).toContain("Incomplete answer");
  expect(result.answer).toContain("Partial answer");
  expect(execute).not.toHaveBeenCalled();
  expect(create).toHaveBeenCalledTimes(1);
});

it.each([{ content: [] }, { content: [{ type: "text", text: "I cannot help with that." }] }])("handles refusal with or without answer text", async ({ content }) => {
  create.mockResolvedValueOnce({ stop_reason: "refusal", content });
  const result = await runAgent("Question", () => {});
  expect(result.status).toBe("refused");
  expect(result.answer).toBe(content.length ? "I cannot help with that." : "The model declined to answer this request.");
  expect(create).toHaveBeenCalledTimes(1);
  expect(execute).not.toHaveBeenCalled();
});

it.each([
  { stop_reason: "end_turn", content: [] },
  { stop_reason: "end_turn", content: [{ type: "text", text: "  " }] },
  { stop_reason: "end_turn", content: tools.content },
  { stop_reason: "tool_use", content: [] },
  { stop_reason: "stop_sequence", content: answer.content },
  { stop_reason: null, content: answer.content },
  { stop_reason: "unexpected_future_reason", content: answer.content },
])("does not label an empty or unexpected response as completed: $stop_reason", async response => {
  create.mockResolvedValueOnce(response);
  const result = await runAgent("Question", () => {});
  expect(result.status).toBe("incomplete");
  expect(result.answer).toContain("Incomplete answer");
  expect(execute).not.toHaveBeenCalled();
  expect(create).toHaveBeenCalledTimes(1);
});

it("continues pause_turn rather than presenting its interim text as a final answer", async () => {
  create.mockResolvedValueOnce({ stop_reason: "pause_turn", content: [{ type: "text", text: "Still working" }] })
    .mockResolvedValueOnce(answer);
  const result = await runAgent("Question", () => {});
  expect(result).toMatchObject({ status: "completed", iterations: 2 });
  expect(result.answer).toBe("Supported answer.");
  expect(create.mock.calls[1][0].messages[1]).toEqual({ role: "assistant", content: [{ type: "text", text: "Still working" }] });
  expect(execute).not.toHaveBeenCalled();
});

it.each([
  ["max_tokens", answer.content, "truncated"],
  ["model_context_window_exceeded", [], "truncated"],
  ["refusal", [], "refused"],
  ["pause_turn", answer.content, "incomplete"],
  ["tool_use", tools.content, "incomplete"],
  ["end_turn", [], "incomplete"],
] as const)("preserves %s during final synthesis without exceeding the call budget", async (stop_reason, content, status) => {
  for (let i = 0; i < 11; i++) create.mockResolvedValueOnce({ ...tools, content: [tools.content[0]] });
  create.mockResolvedValueOnce({ stop_reason, content });
  execute.mockResolvedValue({});
  const result = await runAgent("Keep researching", () => {});
  expect(result).toMatchObject({ status, stopReason: stop_reason, iterations: 12, researchLimitReached: true });
  expect(create).toHaveBeenCalledTimes(12);
  expect(execute).toHaveBeenCalledTimes(11);
});

it("propagates upstream errors during synthesis instead of claiming completion", async () => {
  for (let i = 0; i < 11; i++) create.mockResolvedValueOnce({ ...tools, content: [tools.content[0]] });
  create.mockRejectedValueOnce(new Error("service unavailable"));
  execute.mockResolvedValue({});
  await expect(runAgent("Keep researching", () => {})).rejects.toThrow("service unavailable");
  expect(create).toHaveBeenCalledTimes(12);
});

it("keeps final synthesis inside the existing request deadline", async () => {
  vi.useFakeTimers();
  try {
    for (let i = 0; i < 11; i++) create.mockResolvedValueOnce({ ...tools, content: [tools.content[0]] });
    create.mockImplementationOnce((_params, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("SDK abort")), { once: true });
    }));
    execute.mockResolvedValue({});
    const pending = runAgent("Keep researching", () => {}, { timeoutMs: 100 });
    const assertion = expect(pending).rejects.toMatchObject({ name: "RequestTimeoutError" });
    await vi.advanceTimersByTimeAsync(99);
    expect(create).toHaveBeenCalledTimes(12);
    expect(create.mock.calls[11][1].signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await assertion;
    expect(create.mock.calls[11][1].signal.aborted).toBe(true);
  } finally { vi.useRealTimers(); }
});

it("returns schema validation errors to the model while preserving valid sibling results", async () => {
  const { validateToolInput } = await import("./input-schemas.ts");
  create.mockResolvedValueOnce({
    ...tools,
    content: [{ ...tools.content[0], input: {} }, tools.content[1]],
  }).mockResolvedValueOnce(answer);
  execute.mockImplementation((_name, input) => {
    validateToolInput("getFinancials", input);
    return { revenue: 20 };
  });
  const result = await runAgent("Compare", () => {});
  expect(result.status).toBe("completed");
  const results = create.mock.calls[1][0].messages[2].content;
  expect(results[0]).toMatchObject({ tool_use_id: "first", is_error: true });
  expect(results[0].content).toContain("/company");
  expect(results[1]).toEqual({ type: "tool_result", tool_use_id: "second", content: '{"revenue":20}' });
});

it("emits correlated tool spans for successful and failed sibling tools without raw arguments", async () => {
  create.mockResolvedValueOnce(tools).mockResolvedValueOnce(answer);
  execute.mockRejectedValueOnce(new Error("private tool exception")).mockResolvedValueOnce({ revenue: 20 });
  const telemetry: import("./observability.ts").TelemetryEvent[] = [];
  await runAgent("private question", () => {}, { requestId: "request-tools", onTelemetry: event => telemetry.push(event) });
  expect(telemetry.every(event => event.requestId === "request-tools")).toBe(true);
  const endings = telemetry.filter(event => event.type === "tool_end");
  expect(endings).toHaveLength(2);
  expect(endings).toEqual(expect.arrayContaining([
    expect.objectContaining({ toolUseId: "first", name: "getFinancials", outcome: "error" }),
    expect.objectContaining({ toolUseId: "second", name: "getFinancials", outcome: "success" }),
  ]));
  expect(JSON.stringify(telemetry)).not.toMatch(/private question|private tool exception|Acme Corp|Globex Inc/);
});

it("emits terminal cancelled spans for every active tool", async () => {
  create.mockResolvedValueOnce(tools);
  execute.mockImplementation((_name, _input, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("tool abort")), { once: true });
  }));
  const telemetry: import("./observability.ts").TelemetryEvent[] = [];
  const controller = new AbortController();
  const pending = runAgent("Compare", () => {}, { signal: controller.signal, onTelemetry: event => telemetry.push(event) });
  const assertion = expect(pending).rejects.toBeDefined();
  await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
  controller.abort();
  await assertion;
  const endings = telemetry.filter(event => event.type === "tool_end");
  expect(endings).toHaveLength(2);
  expect(endings.every(event => event.outcome === "cancelled")).toBe(true);
});

const documentCall = (id: string, name = "getCompanyDocuments", input: unknown = { company: "Umbrella Health" }) => ({
  stop_reason: "tool_use", content: [{ type: "tool_use", id, name, input }],
});

it("blocks document calls after complete discovery but allows other companies and financials", async () => {
  create.mockResolvedValueOnce(documentCall("discovery"))
    .mockResolvedValueOnce({ stop_reason: "tool_use", content: [
      documentCall("repeat").content[0],
      documentCall("search", "searchDocuments", { company: "Umbrella Health", query: "wages" }).content[0],
      documentCall("other", "getCompanyDocuments", { company: "Initech" }).content[0],
      documentCall("financials", "getFinancials", { company: "Umbrella Health" }).content[0],
    ] }).mockResolvedValueOnce(answer);
  execute.mockResolvedValue({ documents: [{ id: "DOC-UMBR-001", body: "Evidence" }], coverage: { complete: true } });
  await runAgent("Risks", () => {});
  expect(execute).toHaveBeenCalledTimes(3);
  expect(create.mock.calls[2][0].tool_choice).toBeUndefined();
  const results = create.mock.calls[2][0].messages[4].content;
  expect(results.slice(0, 2)).toEqual([
    expect.objectContaining({ tool_use_id: "repeat", is_error: true, content: expect.stringContaining("already in context") }),
    expect.objectContaining({ tool_use_id: "search", is_error: true }),
  ]);
  expect(results.slice(2).every((result: { is_error?: boolean }) => !result.is_error)).toBe(true);
  expect(create.mock.calls[2][0].messages[2].content[0].content).toContain("Evidence");
});

it("does not treat failed discovery or empty keyword searches as complete coverage", async () => {
  create.mockResolvedValueOnce(documentCall("empty", "searchDocuments", { company: "Umbrella Health", query: "risk" }))
    .mockResolvedValueOnce(documentCall("failed"))
    .mockResolvedValueOnce(documentCall("fallback", "searchDocuments", { company: "Umbrella Health", query: "reimbursement" }))
    .mockResolvedValueOnce(answer);
  execute.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce({ documents: [], coverage: { complete: true } });
  await runAgent("Risks", () => {});
  expect(execute).toHaveBeenCalledTimes(3);
  expect(create.mock.calls[3][0].messages[6].content[0].is_error).toBeUndefined();
});

it("keeps document coverage scoped to a single request", async () => {
  create.mockResolvedValueOnce(documentCall("first")).mockResolvedValueOnce(answer)
    .mockResolvedValueOnce(documentCall("second")).mockResolvedValueOnce(answer);
  execute.mockResolvedValue({ documents: [], coverage: { complete: true } });
  await runAgent("Risks", () => {});
  await runAgent("Risks again", () => {});
  expect(execute).toHaveBeenCalledTimes(2);
});

it("ends a wholly redundant document turn with one tools-disabled synthesis", async () => {
  create.mockResolvedValueOnce(documentCall("discovery"))
    .mockResolvedValueOnce(documentCall("repeat", "searchDocuments", { company: "Umbrella Health", query: "reimbursement" }))
    .mockResolvedValueOnce(answer);
  execute.mockResolvedValue({ documents: [{ id: "DOC-UMBR-002", body: "Available evidence" }], coverage: { complete: true } });
  const result = await runAgent("Risks", () => {});
  expect(result).toMatchObject({ status: "completed", iterations: 3, researchLimitReached: false });
  expect(execute).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[2][0].tool_choice).toEqual({ type: "none" });
  expect(create.mock.calls[2][0].system).toContain("disclose any unresolved gaps");
  expect(create.mock.calls[2][0].messages[2].content[0].content).toContain("Available evidence");
});

it("does not execute tools when early coverage synthesis ignores tool disabling", async () => {
  create.mockResolvedValueOnce(documentCall("discovery"))
    .mockResolvedValueOnce(documentCall("repeat"))
    .mockResolvedValueOnce(documentCall("ignored", "getFinancials", { company: "Initech" }));
  execute.mockResolvedValue({ documents: [], coverage: { complete: true } });
  expect(await runAgent("Risks", () => {})).toMatchObject({ status: "incomplete", researchLimitReached: false });
  expect(execute).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledTimes(3);
});

it("allows global searches with uncovered companies and blocks them only after full universe discovery", async () => {
  const { companies } = await import("./data.ts");
  create.mockResolvedValueOnce(documentCall("umbrella"))
    .mockResolvedValueOnce(documentCall("global-open", "searchDocuments", { query: "revenue" }))
    .mockResolvedValueOnce({ stop_reason: "tool_use", content: companies
      .filter(company => company.name !== "Umbrella Health")
      .map((company, index) => documentCall(`company-${index}`, "getCompanyDocuments", { company: company.name }).content[0]) })
    .mockResolvedValueOnce(documentCall("global-covered", "searchDocuments", { query: "revenue" }))
    .mockResolvedValueOnce(answer);
  execute.mockImplementation((name: string) => name === "searchDocuments" ? [] : { documents: [], coverage: { complete: true } });
  await runAgent("Research the universe", () => {});
  expect(execute).toHaveBeenCalledTimes(6);
  expect(execute.mock.calls.filter(call => call[0] === "searchDocuments")).toHaveLength(1);
  expect(create.mock.calls[2][0].tool_choice).toBeUndefined();
  expect(create.mock.calls[4][0].tool_choice).toEqual({ type: "none" });
});
