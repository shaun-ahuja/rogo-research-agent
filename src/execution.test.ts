import { expect, it, vi } from "vitest";
import { createExecutionScope, RequestTimeoutError } from "./execution.ts";
import { executeTool } from "./tools.ts";

it("cleans up the deadline and parent listener on completion", () => {
  vi.useFakeTimers();
  try {
    const parent = new AbortController();
    const remove = vi.spyOn(parent.signal, "removeEventListener");
    const scope = createExecutionScope(parent.signal, 100);
    scope.dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    parent.abort();
    expect(scope.signal.aborted).toBe(false);
  } finally { vi.useRealTimers(); }
});

it("sets a typed deadline reason and preserves parent cancellation reasons", () => {
  vi.useFakeTimers();
  try {
    const scope = createExecutionScope(undefined, 100);
    vi.advanceTimersByTime(100);
    expect(scope.signal.reason).toBeInstanceOf(RequestTimeoutError);
    scope.dispose();
    const parent = new AbortController();
    const reason = new Error("disconnected");
    parent.abort(reason);
    const cancelled = createExecutionScope(parent.signal);
    expect(cancelled.signal.reason).toBe(reason);
    cancelled.dispose();
  } finally { vi.useRealTimers(); }
});

it.each([
  ["searchCompanies", { query: "Acme" }],
  ["getCompanyProfile", { company: "Acme Corp" }],
  ["getFinancials", { company: "Acme Corp" }],
  ["searchDocuments", { query: "revenue" }],
  ["compareFinancials", { companies: ["Acme Corp", "Globex Inc"] }],
])("interrupts the actual %s tool wait", async (name, input) => {
  const controller = new AbortController();
  const pending = executeTool(name, input, controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});

it.each([0, -1, NaN, Infinity, 1.5, 2_147_483_648])("rejects invalid deadline %s", timeout => {
  expect(() => createExecutionScope(undefined, timeout)).toThrow("positive integer");
});
