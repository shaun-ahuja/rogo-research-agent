import "dotenv/config";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { performance } from "node:perf_hooks";

// Instrument a temporary copy so the production agent and prompts remain unchanged.
const agentPath = new URL("./fixtures/agent-before.ts", import.meta.url);
const instrumentedPath = new URL("./fixtures/.editor-benchmark.ts", import.meta.url);
const outputPath = new URL("../benchmarks/editor-comparison.json", import.meta.url);
const source = await readFile(agentPath, "utf8");
const instrumented = source.replace(
  "const client = new Anthropic();",
  `const client = new Anthropic();
export const calls: any[] = [];
async function recordedCreate(params: any): Promise<Anthropic.Message> {
  const start = performance.now();
  const response = await client.messages.create(params);
  calls.push({ params: structuredClone(params), response, ms: performance.now() - start });
  return response;
}`,
).replaceAll("await client.messages.create({", "await recordedCreate({");
// Undo replacement inside the wrapper if its implementation ever changes.
await writeFile(instrumentedPath, instrumented);
const questions = [
  "Compare Acme and Globex and tell me which one appears to be growing faster.",
  "What are the biggest risks Umbrella Health flags in its filings?",
  "How is Initech's subscription transition going?",
  "Which company in the universe is growing fastest?",
  "Is GLBX a better business than ITCH?",
];
const results: any[] = [];
try {
  const { runAgent, calls } = await import(instrumentedPath.href);
  for (const question of questions) {
    calls.length = 0;
    const events: any[] = [];
    const started = performance.now();
    console.log(`Starting: ${question}`);
    try {
      const result = await runAgent(question, (event: any) => {
        events.push(event);
        if (event.type === "iteration") console.log(`  research iteration ${event.n}`);
      });
      const totalMs = performance.now() - started;
      const editor = calls.at(-1);
      const editorInput = editor.params.messages[0].content as string;
      const draft = editorInput.split("\n\nDraft answer:\n")[1].split("\n\nRewrite the draft answer.")[0];
      const record = {
        question, model: editor.params.model, iterations: result.iterations,
        researchMs: totalMs - editor.ms, editorMs: editor.ms, totalMs,
        draft, edited: result.answer, events,
        calls: calls.map((call: any, i: number) => ({
          phase: i === calls.length - 1 ? "editor" : "research",
          ms: call.ms, usage: call.response.usage, stopReason: call.response.stop_reason,
        })),
      };
      results.push(record);
      console.log(JSON.stringify({ researchSeconds: record.researchMs / 1000, editorSeconds: editor.ms / 1000 }));
    } catch (error) {
      results.push({ question, error: error instanceof Error ? error.message : String(error) });
      console.error("Run failed; details saved to results.");
      break;
    }
    await writeFile(outputPath, JSON.stringify({ measuredAt: new Date().toISOString(), results }, null, 2));
  }
  await writeFile(outputPath, JSON.stringify({ measuredAt: new Date().toISOString(), results }, null, 2));
  const readable = results.map((r) => r.error
    ? `${r.question}\nERROR: ${r.error}`
    : `${r.question}\n${"=".repeat(72)}\nResearch: ${(r.researchMs / 1000).toFixed(2)}s | Editor: ${(r.editorMs / 1000).toFixed(2)}s | Total: ${(r.totalMs / 1000).toFixed(2)}s\n\nWITHOUT EDITOR\n${r.draft}\n\nWITH EDITOR\n${r.edited}`
  ).join("\n\n\n");
  await writeFile(new URL("../benchmarks/editor-comparison.txt", import.meta.url),
    "Paired comparison: one unchanged research run per README example, then the existing editor on that same draft.\nModel: " + (results[0]?.model ?? "unknown") + "\nSingle sample per question; timings include request overhead. Production source unchanged.\n\n" + readable + "\n");
} finally {
  await unlink(instrumentedPath);
}
