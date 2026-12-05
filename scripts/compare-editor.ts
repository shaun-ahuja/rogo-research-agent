import "dotenv/config";
import Anthropic from "@anthropic-ai/sdk";
import { writeFile } from "node:fs/promises";
import { runAgent } from "./fixtures/agent-before.ts";
import { benchmarkAgent } from "./benchmark.ts";

const client = new Anthropic({ timeout: 30_000, maxRetries: 1 });
const outputPath = new URL("../benchmarks/editor-comparison.json", import.meta.url);
const questions = [
  "Compare Acme and Globex and tell me which one appears to be growing faster.",
  "What are the biggest risks Umbrella Health flags in its filings?",
  "How is Initech's subscription transition going?",
  "Which company in the universe is growing fastest?",
  "Is GLBX a better business than ITCH?",
];
const results = [];
for (const question of questions) {
  console.log(`Starting: ${question}`);
  const measured = await benchmarkAgent(runAgent, question, (params, options) => client.messages.create(params, options));
  const editor = measured.calls.find(call => call.phase === "editor");
  const editorInput = editor?.params?.messages[0]?.content;
  const draft = typeof editorInput === "string"
    ? editorInput.split("\n\nDraft answer:\n")[1]?.split("\n\nRewrite the draft answer.")[0] : undefined;
  const record = {
    ...measured, model: editor?.model, draft, edited: measured.answer,
    researchMs: measured.totalMs - (editor?.ms ?? 0), editorMs: editor?.ms ?? 0,
    calls: measured.calls.map(({ params: _params, ...call }) => call),
  };
  results.push(record);
  await writeFile(outputPath, JSON.stringify({ measuredAt: new Date().toISOString(), results }, null, 2));
  if (measured.error) break;
}
const readable = results.map(record => record.error
  ? `${record.question}\nERROR: ${record.error}`
  : `${record.question}\n${"=".repeat(72)}\nResearch: ${(record.researchMs / 1000).toFixed(2)}s | Editor: ${(record.editorMs / 1000).toFixed(2)}s | Total: ${(record.totalMs / 1000).toFixed(2)}s\n\nWITHOUT EDITOR\n${record.draft}\n\nWITH EDITOR\n${record.edited}`
).join("\n\n\n");
await writeFile(new URL("../benchmarks/editor-comparison.txt", import.meta.url),
  "Paired comparison using shared model telemetry. Single sample per question.\n\n" + readable + "\n");
