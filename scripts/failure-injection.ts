import type Anthropic from "@anthropic-ai/sdk";
import type { ModelCreate } from "../src/observability.ts";
import { ToolFailure, type ToolExecutor } from "../src/tool-recovery.ts";

export type Fault = "transient" | "unavailable" | "unknown" | "empty" | "pass";
export interface FaultRule { name: string; company?: string; outcomes: Fault[]; }

/** Explicit offline injection only. Rules consume outcomes in invocation order. */
export function injectToolFailures(base: ToolExecutor, rules: readonly FaultRule[]) {
  const cursors = rules.map(() => 0);
  const attempts: { name: string; input: unknown; outcome: Fault }[] = [];
  const execute: ToolExecutor = async (name, input, signal) => {
    signal?.throwIfAborted();
    const company = input && typeof input === "object" && "company" in input ? input.company : undefined;
    const index = rules.findIndex(rule => rule.name === name && (rule.company === undefined || rule.company === company));
    const outcome = index < 0 ? "pass" : rules[index].outcomes[cursors[index]++] ?? "pass";
    attempts.push({ name, input: structuredClone(input), outcome });
    if (outcome === "transient") throw new ToolFailure("TRANSIENT", "Injected transient failure");
    if (outcome === "unavailable") throw new ToolFailure("UNAVAILABLE", "Injected unavailable evidence");
    if (outcome === "unknown") throw new Error("Injected unexpected failure");
    if (outcome === "empty") {
      if (name !== "searchDocuments" && name !== "searchCompanies") throw new Error("Empty injection requires a search tool");
      return [];
    }
    return base(name, input, signal);
  };
  return { execute, attempts };
}

/** Scripted responses exercise orchestration, never model judgment or prose quality. */
export function scriptedModel(steps: readonly Anthropic.ContentBlock[][]) {
  const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const model: ModelCreate = async (params, options) => {
    options?.signal?.throwIfAborted();
    requests.push(structuredClone(params));
    const content = steps[requests.length - 1];
    if (!content) throw new Error("Offline model script exhausted");
    return { id: `offline-${requests.length}`, type: "message", role: "assistant", model: "offline-script",
      content, stop_reason: content.some(block => block.type === "tool_use") ? "tool_use" : "end_turn",
      stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } as Anthropic.Message;
  };
  return { model, requests };
}
export const call = (id: string, name: string, input: unknown): Anthropic.ToolUseBlock => ({ type: "tool_use", id, name, input, caller: { type: "direct" } });
export const text = (value: string): Anthropic.TextBlock => ({ type: "text", text: value, citations: null });
