import express, { type ErrorRequestHandler, type Request } from "express";
import { InputValidationError, validateChatInput } from "./input-schemas.ts";
import { createRequestTrace, jsonLog, type TelemetrySink } from "./observability.ts";
import { runAgent } from "./agent.ts";
import { createExecutionScope, DEFAULT_REQUEST_TIMEOUT_MS, RequestCancelledError, RequestTimeoutError } from "./execution.ts";

export function createApp(runner = runAgent, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, log: TelemetrySink = jsonLog) {
  const app = express();
  const traces = new WeakMap<Request, ReturnType<typeof createRequestTrace>>();
  const activeRequests = new WeakSet<Request>();
  app.use((req, res, next) => {
    if (req.method === "POST" && req.path === "/api/chat") {
      const trace = createRequestTrace(log);
      traces.set(req, trace);
      res.setHeader("X-Request-ID", trace.requestId);
      res.once("close", () => {
        if (!activeRequests.has(req) && !res.writableFinished) trace.finish("cancelled", null);
      });
    }
    next();
  });
  app.use(express.json());

  app.post("/api/chat", async (req, res) => {
    activeRequests.add(req);
    const trace = traces.get(req)!;
    let status = "upstream_error";
    let message: string;
    try {
      ({ message } = validateChatInput(req.body));
    } catch (error) {
      if (!(error instanceof InputValidationError)) throw error;
      trace.finish("invalid_input", 400);
      res.status(400).json({ error: "Invalid chat request.", code: error.code, issues: error.issues });
      return;
    }
    const controller = new AbortController();
    const cancel = () => {
      if (!res.writableFinished) controller.abort(new RequestCancelledError());
    };
    req.once("aborted", cancel);
    res.once("close", cancel);
    const scope = createExecutionScope(controller.signal, timeoutMs);

    try {
      const result = await runner(message, () => {}, {
        signal: scope.signal, timeoutMs, requestId: trace.requestId, onTelemetry: trace.onTelemetry,
      });

      scope.signal.throwIfAborted();
      status = result.status;
      res.json({
        answer: result.answer,
        status: result.status,
        stopReason: result.stopReason,
        researchLimitReached: result.researchLimitReached,
      });
    } catch (err) {
      if (controller.signal.aborted || res.destroyed) { status = "cancelled"; return; }
      const failure = scope.signal.aborted ? scope.signal.reason : err;
      if (failure instanceof RequestTimeoutError) {
        status = "timeout";
        res.status(504).json({ error: failure.message, code: "REQUEST_TIMEOUT" });
      } else {
        res.status(502).json({ error: "Research service unavailable.", code: "UPSTREAM_ERROR" });
      }
    } finally {
      trace.finish(status, status === "cancelled" ? null : res.statusCode);
      scope.dispose();
      req.off("aborted", cancel);
      res.off("close", cancel);
    }
  });

  // Body-parser errors occur before the route; keep their responses JSON too.
  const handleBodyError: ErrorRequestHandler = (error, req, res, next) => {
    if (error?.type === "entity.parse.failed") {
      traces.get(req)?.finish("invalid_json", 400);
      res.status(400).json({ error: "Malformed JSON request body.", code: "INVALID_JSON" });
    } else if (error?.type === "entity.too.large") {
      traces.get(req)?.finish("payload_too_large", 413);
      res.status(413).json({ error: "Request body is too large.", code: "PAYLOAD_TOO_LARGE" });
    } else if (error?.type === "request.aborted" || res.destroyed) {
      traces.get(req)?.finish("cancelled", null);
    } else if (res.headersSent) {
      next(error);
    } else {
      const statusCode = error?.status >= 400 && error?.status < 500 ? error.status : 500;
      traces.get(req)?.finish("request_error", statusCode);
      res.status(statusCode).json({ error: "Request could not be processed.", code: "REQUEST_ERROR" });
    }
  };
  app.use(handleBodyError);
  return app;
}
