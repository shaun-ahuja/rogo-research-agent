import { request, type Server } from "node:http";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("./agent.ts", () => ({ runAgent: vi.fn() }));
import { createApp } from "./app.ts";
import { createEmitter, observeModel, type TelemetryEvent, type TelemetrySink } from "./observability.ts";
import type Anthropic from "@anthropic-ai/sdk";
import { MAX_MESSAGE_LENGTH } from "./input-schemas.ts";
import type { runAgent } from "./agent.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.map(server => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  })));
  servers.length = 0;
});
async function serve(runner: typeof runAgent, timeoutMs = 1000, log?: TelemetrySink) {
  const server = createApp(runner, timeoutMs, log).listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No address");
  return `http://127.0.0.1:${address.port}/api/chat`;
}
const abortable: typeof runAgent = (_question, _events, options) => new Promise((_resolve, reject) => {
  options!.signal!.throwIfAborted();
  options!.signal!.addEventListener("abort", () => reject(options!.signal!.reason), { once: true });
});

it("returns the answer and completion metadata on success", async () => {
  const url = await serve(async () => ({ answer: "Done", iterations: 1, status: "completed", stopReason: "end_turn", researchLimitReached: false }));
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: "Question" }) });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ answer: "Done", status: "completed", stopReason: "end_turn", researchLimitReached: false });
});

it("returns a 504 with a stable timeout code and aborts the runner", async () => {
  const runner = vi.fn(abortable);
  const url = await serve(runner, 20);
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: "Question" }) });
  expect(response.status).toBe(504);
  expect(await response.json()).toEqual({ error: "Research request timed out.", code: "REQUEST_TIMEOUT" });
  expect(runner.mock.calls[0][2]!.signal!.aborted).toBe(true);
});

it("aborts research when the client disconnects after sending its body", async () => {
  let started!: () => void;
  const startedPromise = new Promise<void>(resolve => { started = resolve; });
  let cancelled!: (reason: unknown) => void;
  const cancelledPromise = new Promise<unknown>(resolve => { cancelled = resolve; });
  const url = await serve((question, events, options) => {
    options!.signal!.addEventListener("abort", () => cancelled(options!.signal!.reason), { once: true });
    started();
    return abortable(question, events, options);
  });
  const req = request(url, { method: "POST", headers: { "Content-Type": "application/json" } });
  req.on("error", () => {});
  req.end(JSON.stringify({ message: "Question" }));
  await startedPromise;
  req.destroy();
  await expect(cancelledPromise).resolves.toMatchObject({ name: "RequestCancelledError" });
});

it("does not expose upstream exception details", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const url = await serve(async () => { throw new Error("private upstream details"); });
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: "Question" }) });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "Research service unavailable.", code: "UPSTREAM_ERROR" });
  } finally { log.mockRestore(); }
});

it.each([
  ["truncated", "max_tokens"], ["refused", "refusal"],
  ["research_limit", "end_turn"], ["incomplete", "pause_turn"],
] as const)("exposes %s completion metadata without dropping answer text", async (status, stopReason) => {
  const result = { answer: "An explicitly limited answer", iterations: 12, status, stopReason, researchLimitReached: true };
  const url = await serve(async () => result);
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: "Question" }) });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ answer: result.answer, status, stopReason: result.stopReason, researchLimitReached: true });
});

it.each([
  {}, null, [], "Question", { message: 42 }, { message: {} }, { message: [] },
  { message: "" }, { message: " \n\t" }, { message: "x".repeat(MAX_MESSAGE_LENGTH + 1) },
  { message: "Question", extra: true },
])("rejects malformed HTTP input before starting research (%#)", async body => {
  const runner = vi.fn<typeof runAgent>();
  const url = await serve(runner);
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  expect(response.status).toBe(400);
  expect(await response.json()).toHaveProperty("code", (body === null || typeof body === "string") ? "INVALID_JSON" : "INVALID_INPUT");
  expect(runner).not.toHaveBeenCalled();
});

it("rejects a missing body before starting research", async () => {
  const runner = vi.fn<typeof runAgent>();
  const url = await serve(runner);
  const response = await fetch(url, { method: "POST" });
  expect(response.status).toBe(400);
  expect(await response.json()).toHaveProperty("code", "INVALID_INPUT");
  expect(runner).not.toHaveBeenCalled();
});

it("returns structured JSON for malformed JSON and rejects oversized payloads", async () => {
  const runner = vi.fn<typeof runAgent>();
  const url = await serve(runner);
  for (const [body, status, code] of [["{broken", 400, "INVALID_JSON"], [JSON.stringify({ message: "x".repeat(110_000) }), 413, "PAYLOAD_TOO_LARGE"]] as const) {
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body });
    expect(response.status).toBe(status);
    expect(await response.json()).toHaveProperty("code", code);
  }
  expect(runner).not.toHaveBeenCalled();
});

it("passes only the trimmed, validated question to research", async () => {
  const runner = vi.fn<typeof runAgent>().mockResolvedValue({ answer: "Done", iterations: 1, status: "completed", stopReason: "end_turn", researchLimitReached: false });
  const url = await serve(runner);
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: "  Question\n " }) });
  expect(response.status).toBe(200);
  expect(runner.mock.calls[0][0]).toBe("Question");
});

it("correlates concurrent HTTP requests while excluding private text from structured logs", async () => {
  const logs: TelemetryEvent[] = [];
  const runner: typeof runAgent = async (_question, _events, options) => {
    const emit = createEmitter(options!.onTelemetry, options!.requestId);
    const model = observeModel(async () => ({ content: [{ type: "text", text: "private model output" }], stop_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } as Anthropic.Message), emit);
    await model({ model: "test", max_tokens: 10, messages: [{ role: "user", content: _question }], tools: [] });
    emit({ type: "tool_start", name: "getFinancials", toolUseId: "same-tool-id" });
    emit({ type: "tool_end", name: "getFinancials", toolUseId: "same-tool-id", durationMs: 1, outcome: "success" });
    return { answer: "private model output", iterations: 1, status: "completed", stopReason: "end_turn", researchLimitReached: false };
  };
  const url = await serve(runner, 1000, event => logs.push(event));
  const responses = await Promise.all(["private question one", "private question two"].map(message => fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Request-ID": "untrusted-client-id" }, body: JSON.stringify({ message }),
  })));
  const ids = responses.map(response => response.headers.get("X-Request-ID"));
  expect(new Set(ids).size).toBe(2);
  expect(ids).not.toContain("untrusted-client-id");
  for (const id of ids) {
    const events = logs.filter(event => event.requestId === id);
    expect(events.filter(event => event.type === "request_summary")).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "request_summary", status: "completed", statusCode: 200, modelCalls: 1, toolCalls: 1, usage: { inputTokens: 10, outputTokens: 2 } });
    const modelEvents = events.filter(event => event.type === "model_start" || event.type === "model_end");
    expect(modelEvents[0].callId).toBe(modelEvents[1].callId);
  }
  expect(JSON.stringify(logs)).not.toMatch(/private question|private model output|untrusted-client-id/);
});

it.each([
  ["invalid", 400, "invalid_input"], ["malformed", 400, "invalid_json"],
  ["oversized", 413, "payload_too_large"], ["upstream", 502, "upstream_error"],
  ["timeout", 504, "timeout"],
] as const)("emits one summary for %s requests", async (kind, statusCode, status) => {
  const logs: TelemetryEvent[] = [];
  const runner: typeof runAgent = kind === "timeout" ? abortable : async () => { throw new Error("secret upstream exception"); };
  const url = await serve(runner, 20, event => logs.push(event));
  const body = kind === "malformed" ? "{" : JSON.stringify({ message: kind === "invalid" ? "" : kind === "oversized" ? "x".repeat(110_000) : "Question" });
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body });
  expect(response.status).toBe(statusCode);
  expect(logs).toHaveLength(1);
  expect(logs[0]).toMatchObject({ type: "request_summary", requestId: response.headers.get("X-Request-ID"), status, statusCode });
  expect(JSON.stringify(logs)).not.toContain("secret upstream exception");
});

it("emits one cancelled summary when the HTTP client disconnects", async () => {
  const logs: TelemetryEvent[] = [];
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  let summarized!: () => void;
  const done = new Promise<void>(resolve => { summarized = resolve; });
  const url = await serve((question, events, options) => {
    started();
    return abortable(question, events, options);
  }, 1000, event => { logs.push(event); if (event.type === "request_summary") summarized(); });
  const req = request(url, { method: "POST", headers: { "Content-Type": "application/json" } });
  req.on("error", () => {});
  req.end(JSON.stringify({ message: "Question" }));
  await ready;
  req.destroy();
  await done;
  expect(logs).toHaveLength(1);
  expect(logs[0]).toMatchObject({ type: "request_summary", status: "cancelled", statusCode: null });
});

it("summarizes cancellation during a partially uploaded JSON body", async () => {
  const logs: TelemetryEvent[] = [];
  let summarized!: () => void;
  const done = new Promise<void>(resolve => { summarized = resolve; });
  const runner = vi.fn<typeof runAgent>();
  const url = await serve(runner, 1000, event => { logs.push(event); if (event.type === "request_summary") summarized(); });
  const incoming = once(servers.at(-1)!, "request");
  const req = request(url, { method: "POST", headers: { "Content-Type": "application/json" } });
  req.on("error", () => {});
  req.write('{"message":"unfinished');
  await incoming;
  req.destroy();
  await done;
  expect(logs).toHaveLength(1);
  expect(logs[0]).toMatchObject({ type: "request_summary", status: "cancelled", statusCode: null, modelCalls: 0 });
  expect(runner).not.toHaveBeenCalled();
});
