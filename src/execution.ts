export const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

export class RequestTimeoutError extends Error {
  constructor() { super("Research request timed out."); this.name = "RequestTimeoutError"; }
}
export class RequestCancelledError extends Error {
  constructor() { super("Research request cancelled."); this.name = "RequestCancelledError"; }
}

/** One wall-clock budget, including model retries and tool execution. */
export function createExecutionScope(parent?: AbortSignal, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
    throw new Error("Request timeout must be a positive integer in milliseconds, at most 2147483647.");
  }
  const controller = new AbortController();
  const cancel = () => controller.abort(parent?.reason ?? new RequestCancelledError());
  if (parent?.aborted) cancel();
  else parent?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => controller.abort(new RequestTimeoutError()), timeoutMs);
  timer.unref?.();
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      parent?.removeEventListener("abort", cancel);
    },
  };
}
