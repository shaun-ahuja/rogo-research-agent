import { setTimeout as delay } from "node:timers/promises";
import { InputValidationError, toolInputSchemas, validateToolInput, type ToolName } from "./input-schemas.ts";

export type ToolExecutor = (name: string, input: unknown, signal?: AbortSignal) => Promise<unknown>;
export type FailureCode = "TRANSIENT" | "UNAVAILABLE" | "INVALID_INPUT" | "UNKNOWN" | "REPEATED_FAILURE";
/** Adapters must explicitly identify retryable failures; unknown exceptions never retry. */
export class ToolFailure extends Error {
  constructor(readonly code: "TRANSIENT" | "UNAVAILABLE", message = "Tool data is unavailable.") {
    super(message);
    this.name = "ToolFailure";
  }
}
export class ToolRecoveryError extends Error {
  constructor(readonly code: FailureCode, readonly guidance: string,
    readonly issues?: InputValidationError["issues"]) {
    super(guidance);
    this.name = "ToolRecoveryError";
  }
  toJSON() { return { code: this.code, message: this.guidance, ...(this.issues ? { issues: this.issues } : {}) }; }
}
export type RecoveryEvent = { action: "retry" | "blocked"; code: FailureCode; attempt: number };

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
}

/** Request-local state; no cross-request cache, no implicit retry of generic errors. */
export function createToolRecovery(execute: ToolExecutor) {
  const failed = new Set<string>();
  const unavailable = new Set<string>();
  const active = new Map<string, Promise<unknown>>();
  let retries = 0;
  return async (name: string, input: unknown, signal: AbortSignal,
    onRecovery: (event: RecoveryEvent) => void = () => {}): Promise<unknown> => {
    signal.throwIfAborted();
    const key = canonical([name, input]);
    const company = input && typeof input === "object" && "company" in input ? input.company : undefined;
    const compared = input && typeof input === "object" && "companies" in input ? input.companies : undefined;
    const scope = canonical([name, company ?? compared]);
    if (failed.has(key) || unavailable.has(scope)) {
      onRecovery({ action: "blocked", code: "REPEATED_FAILURE", attempt: 0 });
      throw new ToolRecoveryError("REPEATED_FAILURE", "This request already failed. Do not repeat it. Correct invalid arguments, use a different available tool or scope, or answer with an explicit evidence limitation.");
    }
    // Concurrent identical requests share execution, including its retry allowance.
    const existing = active.get(key);
    if (existing) return existing;
    const run = async () => {
      try {
        if (!Object.hasOwn(toolInputSchemas, name)) {
          throw new ToolRecoveryError("INVALID_INPUT", "Unknown tool. Choose a declared tool.");
        }
        validateToolInput(name as ToolName, input);
        for (let attempt = 1; ; attempt++) {
          signal.throwIfAborted();
          try {
            const result = await execute(name, input, signal);
            signal.throwIfAborted();
            return result;
          } catch (error) {
            signal.throwIfAborted();
            if (error instanceof ToolFailure && error.code === "TRANSIENT" && attempt === 1 && retries < 3) {
              retries++;
              onRecovery({ action: "retry", code: "TRANSIENT", attempt: 2 });
              await delay(100, undefined, { signal });
              continue;
            }
            if (error instanceof ToolFailure) {
              if (error.code === "UNAVAILABLE") unavailable.add(scope);
              throw new ToolRecoveryError(error.code, "Tool evidence is unavailable after bounded recovery. Use another available retrieval path or disclose the gap; do not repeat this request.");
            }
            throw error;
          }
        }
      } catch (error) {
        signal.throwIfAborted();
        failed.add(key);
        if (error instanceof ToolRecoveryError) throw error;
        if (error instanceof InputValidationError) {
          throw new ToolRecoveryError("INVALID_INPUT", "Correct the tool arguments using these validation issues; do not repeat the unchanged request.", error.issues);
        }
        throw new ToolRecoveryError("UNKNOWN", "The tool failed unexpectedly. No automatic retry was made. Use another retrieval path or disclose the evidence gap.");
      }
    };
    const pending = run();
    active.set(key, pending);
    try { return await pending; }
    finally { active.delete(key); }
  };
}
