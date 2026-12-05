/**
 * The research agent: a tool-use loop over the mocked research tools.
 */

import { performance } from "node:perf_hooks";
import { createEmitter, observeModel, type ObservabilityOptions } from "../../src/observability.ts";
import Anthropic from "@anthropic-ai/sdk";
import { companies } from "../../src/data.ts";
import { executeTool, toolSchemas } from "./tools-before.ts";

const MODEL = process.env.ROGO_MODEL ?? "claude-sonnet-5";
const MAX_ITERATIONS = 12;

const client = new Anthropic();

const SYSTEM_PROMPT = `You are Rogo Research, an assistant that answers questions about companies for financial analysts.

Use the tools to look up companies, profiles, financials and source documents. Answer the analyst's question.

Our coverage universe:
${companies
  .map(
    (c) =>
      `- ${c.name} (${c.ticker}) — ${c.sector}, HQ ${c.hq}, ${c.employees} employees. ${c.description}`,
  )
  .join("\n")}
`;

const EDITOR_PROMPT = `You are an editor. Rewrite the analyst's draft answer so that it reads clearly and is easy to follow. Keep it brief and conversational. Return only the rewritten answer.`;

export type AgentEvent =
  | { type: "iteration"; n: number }
  | { type: "tool_start"; name: string; input: unknown }
  | { type: "tool_end"; name: string; ms: number }
  | { type: "tool_failed"; name: string; message: string };

export interface AgentResult {
  answer: string;
  iterations: number;
}

function textOf(message: Anthropic.Message): string {
  return message.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

export async function runAgent(
  question: string,
  onEvent: (event: AgentEvent) => void,
  options: ObservabilityOptions = {},
): Promise<AgentResult> {
  const emit = createEmitter(options.onTelemetry, options.requestId);
  const model = observeModel(options.model ?? ((params, requestOptions) => client.messages.create(params, requestOptions)), emit);
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: question }];

  let draft = "";
  let iterations = 0;

  while (iterations < MAX_ITERATIONS) {
    iterations++;
    onEvent({ type: "iteration", n: iterations });

    const response = await model({
      model: MODEL,
      max_tokens: 16000,
      system: SYSTEM_PROMPT,
      tools: toolSchemas,
      messages,
    });

    messages.push({ role: "assistant", content: response.content });

    const toolUses = response.content.filter(
      (block): block is Anthropic.ToolUseBlock => block.type === "tool_use",
    );

    if (toolUses.length === 0) {
      draft = textOf(response);
      break;
    }

    const toolResults: Anthropic.ToolResultBlockParam[] = [];

    for (const use of toolUses) {
      const startedAt = performance.now();
      emit({ type: "tool_start", toolUseId: use.id, name: use.name });
      onEvent({ type: "tool_start", name: use.name, input: use.input });

      let content: string;
      let isError = false;
      try {
        const output = await executeTool(use.name, use.input as Record<string, unknown>);
        content = JSON.stringify(output);
      } catch (err) {
        isError = true;
        const message = err instanceof Error ? err.message : String(err);
        content = `${use.name} returned: ${message}`;
        onEvent({ type: "tool_failed", name: use.name, message });
      }

      emit({ type: "tool_end", toolUseId: use.id, name: use.name, durationMs: performance.now() - startedAt, outcome: isError ? "error" : "success" });
      onEvent({ type: "tool_end", name: use.name, ms: performance.now() - startedAt });
      toolResults.push({ type: "tool_result", tool_use_id: use.id, content });
    }

    messages.push({ role: "user", content: toolResults });
  }

  if (!draft) {
    draft =
      "I looked at a number of sources but ran out of research steps before I could pull the answer together. Try asking a narrower question.";
  }

  // Polish the draft before showing it to the analyst.
  const edited = await model({
    model: MODEL,
    max_tokens: 16000,
    system: EDITOR_PROMPT,
    messages: [
      {
        role: "user",
        content: `Research transcript:\n${JSON.stringify(messages)}\n\nDraft answer:\n${draft}\n\nRewrite the draft answer.`,
      },
    ],
  });

  return { answer: textOf(edited), iterations };
}
