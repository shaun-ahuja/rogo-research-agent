import { expect, it, vi } from "vitest";
import { createToolRecovery, ToolFailure, type RecoveryEvent } from "./tool-recovery.ts";
const signal = () => new AbortController().signal;
const input = { company: "Umbrella Health" };

it("retries an explicitly transient error once and returns the result", async () => {
  const execute = vi.fn().mockRejectedValueOnce(new ToolFailure("TRANSIENT")).mockResolvedValueOnce({ evidence: true });
  const events: RecoveryEvent[] = [];
  expect(await createToolRecovery(execute)("getCompanyDocuments", input, signal(), event => events.push(event))).toEqual({ evidence: true });
  expect(execute).toHaveBeenCalledTimes(2);
  expect(events).toEqual([{ action: "retry", code: "TRANSIENT", attempt: 2 }]);
});

it("caps a persistent transient failure at two attempts and blocks a later repeat", async () => {
  const execute = vi.fn().mockRejectedValue(new ToolFailure("TRANSIENT"));
  const recover = createToolRecovery(execute);
  await expect(recover("getCompanyDocuments", input, signal())).rejects.toMatchObject({ code: "TRANSIENT" });
  await expect(recover("getCompanyDocuments", input, signal())).rejects.toMatchObject({ code: "REPEATED_FAILURE" });
  expect(execute).toHaveBeenCalledTimes(2);
});

it("shares a maximum of three automatic retries across the entire request", async () => {
  const execute = vi.fn().mockRejectedValue(new ToolFailure("TRANSIENT"));
  const recover = createToolRecovery(execute);
  for (const query of ["one", "two", "three", "four"]) {
    await expect(recover("searchDocuments", { query }, signal())).rejects.toMatchObject({ code: "TRANSIENT" });
  }
  expect(execute).toHaveBeenCalledTimes(7);
});

it("does not retry unavailable evidence and blocks query changes for the same tool/company scope", async () => {
  const execute = vi.fn().mockRejectedValue(new ToolFailure("UNAVAILABLE"));
  const recover = createToolRecovery(execute);
  await expect(recover("searchDocuments", { ...input, query: "risk" }, signal())).rejects.toMatchObject({ code: "UNAVAILABLE" });
  await expect(recover("searchDocuments", { ...input, query: "wages" }, signal())).rejects.toMatchObject({ code: "REPEATED_FAILURE" });
  expect(execute).toHaveBeenCalledTimes(1);
});

it("keeps alternative tools and other company scopes available", async () => {
  const execute = vi.fn().mockRejectedValueOnce(new ToolFailure("UNAVAILABLE")).mockResolvedValue([]);
  const recover = createToolRecovery(execute);
  await expect(recover("getCompanyDocuments", input, signal())).rejects.toMatchObject({ code: "UNAVAILABLE" });
  expect(await recover("searchDocuments", { ...input, query: "risk" }, signal())).toEqual([]);
  expect(await recover("getCompanyDocuments", { company: "Initech" }, signal())).toEqual([]);
});

it("returns validation issues without executing and permits corrected arguments", async () => {
  const execute = vi.fn().mockResolvedValue({ evidence: true });
  const recover = createToolRecovery(execute);
  await expect(recover("getCompanyDocuments", { company: "UMBR" }, signal())).rejects.toMatchObject({ code: "INVALID_INPUT", issues: [expect.objectContaining({ path: "/company" })] });
  expect(execute).not.toHaveBeenCalled();
  expect(await recover("getCompanyDocuments", input, signal())).toEqual({ evidence: true });
});

it("recognizes identical failed arguments independent of object key order", async () => {
  const execute = vi.fn().mockRejectedValue(new Error("secret failure"));
  const recover = createToolRecovery(execute);
  await expect(recover("searchDocuments", { query: "risk", ...input }, signal())).rejects.toMatchObject({ code: "UNKNOWN" });
  await expect(recover("searchDocuments", { ...input, query: "risk" }, signal())).rejects.toMatchObject({ code: "REPEATED_FAILURE" });
  expect(execute).toHaveBeenCalledTimes(1);
});

it("sanitizes unknown failures and never guesses they are transient", async () => {
  const execute = vi.fn().mockRejectedValue(new Error("secret upstream credentials"));
  const recover = createToolRecovery(execute);
  await expect(recover("getFinancials", input, signal())).rejects.toMatchObject({ code: "UNKNOWN", message: expect.not.stringContaining("secret") });
  expect(execute).toHaveBeenCalledTimes(1);
});

it("treats empty searches as successes without consuming recovery or blocking another search", async () => {
  const execute = vi.fn().mockResolvedValue([]);
  const recover = createToolRecovery(execute);
  expect(await recover("searchDocuments", { query: "risk" }, signal())).toEqual([]);
  expect(await recover("searchDocuments", { query: "risk" }, signal())).toEqual([]);
  expect(execute).toHaveBeenCalledTimes(2);
});

it("coalesces concurrent identical calls so they cannot multiply retries", async () => {
  const execute = vi.fn().mockRejectedValueOnce(new ToolFailure("TRANSIENT")).mockResolvedValue({ evidence: true });
  const recover = createToolRecovery(execute);
  const results = await Promise.all([recover("getCompanyDocuments", input, signal()), recover("getCompanyDocuments", input, signal())]);
  expect(results).toEqual([{ evidence: true }, { evidence: true }]);
  expect(execute).toHaveBeenCalledTimes(2);
});

it("cancels retry backoff without another attempt or recoverable failure", async () => {
  const execute = vi.fn().mockRejectedValue(new ToolFailure("TRANSIENT"));
  const controller = new AbortController();
  const reason = new Error("cancelled");
  const pending = createToolRecovery(execute)("getCompanyDocuments", input, controller.signal, () => controller.abort(reason));
  await expect(pending).rejects.toBe(reason);
  expect(execute).toHaveBeenCalledTimes(1);
});

it("does not execute when already cancelled", async () => {
  const controller = new AbortController();
  controller.abort(new Error("cancelled"));
  const execute = vi.fn();
  await expect(createToolRecovery(execute)("getCompanyDocuments", input, controller.signal)).rejects.toThrow("cancelled");
  expect(execute).not.toHaveBeenCalled();
});

it("resets failure and retry state for each request", async () => {
  const execute = vi.fn().mockRejectedValueOnce(new ToolFailure("UNAVAILABLE")).mockResolvedValue({ evidence: true });
  await expect(createToolRecovery(execute)("getFinancials", input, signal())).rejects.toMatchObject({ code: "UNAVAILABLE" });
  expect(await createToolRecovery(execute)("getFinancials", input, signal())).toEqual({ evidence: true });
});

it("keeps retry backoff inside the total deadline", async () => {
  const { createExecutionScope } = await import("./execution.ts");
  const scope = createExecutionScope(undefined, 10);
  const execute = vi.fn().mockRejectedValue(new ToolFailure("TRANSIENT"));
  try {
    await expect(createToolRecovery(execute)("getFinancials", input, scope.signal)).rejects.toMatchObject({ name: "RequestTimeoutError" });
    expect(execute).toHaveBeenCalledTimes(1);
  } finally { scope.dispose(); }
});

it("does not conflate unavailable comparisons over different company sets", async () => {
  const execute = vi.fn().mockRejectedValueOnce(new ToolFailure("UNAVAILABLE")).mockResolvedValue({ evidence: true });
  const recover = createToolRecovery(execute);
  await expect(recover("compareFinancials", { companies: ["Globex Inc", "Initech"] }, signal())).rejects.toMatchObject({ code: "UNAVAILABLE" });
  expect(await recover("compareFinancials", { companies: ["Acme Corp", "Umbrella Health"] }, signal())).toEqual({ evidence: true });
});

it("rejects undeclared tools before execution and blocks repeated malformed input", async () => {
  const execute = vi.fn();
  const recover = createToolRecovery(execute);
  await expect(recover("constructor", {}, signal())).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(recover("getFinancials", { company: "UMBR" }, signal())).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(recover("getFinancials", { company: "UMBR" }, signal())).rejects.toMatchObject({ code: "REPEATED_FAILURE" });
  expect(execute).not.toHaveBeenCalled();
});
