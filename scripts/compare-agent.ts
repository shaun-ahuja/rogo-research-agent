import "dotenv/config";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { performance } from "node:perf_hooks";

// Run unchanged baseline and updated implementation with identical model settings.
// Instrument copies to keep benchmark details out of the production API.
const variants = [
  { name: "before", source: "./fixtures/agent-before.ts", temp: "./fixtures/.benchmark-before.ts" },
  { name: "latency-only", source: "./fixtures/agent-latency.ts", temp: "./fixtures/.benchmark-latency.ts" },
  { name: "after", source: "../src/agent.ts", temp: "../src/.benchmark-after.ts" },
];
const questions = [
  "Compare Acme and Globex and tell me which one appears to be growing faster.",
  "What are the biggest risks Umbrella Health flags in its filings?",
  "How is Initech's subscription transition going?",
  "Which company in the universe is growing fastest?",
  "Is GLBX a better business than ITCH?",
];
const results: unknown[] = [];
const output = new URL("../benchmarks/metrics-comparison.json", import.meta.url);
const loaded = [];
try {
  for (const variant of variants) {
    const source = await readFile(new URL(variant.source, import.meta.url), "utf8");
    const instrumented = source.replaceAll("await client.messages.create({", "await recordedCreate({")
      .replace("const client = new Anthropic();", `const client = new Anthropic();
export const calls: any[] = [];
async function recordedCreate(params: any): Promise<Anthropic.Message> {
  const start = performance.now();
  const response = await client.messages.create(params);
  calls.push({ ms: performance.now() - start, usage: response.usage, stopReason: response.stop_reason,
    phase: params.tools ? "research" : "editor", content: response.content });
  return response;
}`);
    await writeFile(new URL(variant.temp, import.meta.url), instrumented);
    loaded.push({ ...variant, agent: await import(new URL(variant.temp, import.meta.url).href) });
  }
  for (const [index, question] of questions.entries()) {
    // Rotate ordering to reduce a systematic warm-up/time-of-run advantage.
    const order = [...loaded.slice(index % loaded.length), ...loaded.slice(0, index % loaded.length)];
    for (const variant of order) {
      variant.agent.calls.length = 0;
      const events: unknown[] = [];
      const start = performance.now();
      console.log(`Starting ${variant.name}: ${question}`);
      try {
        const result = await variant.agent.runAgent(question, (event: unknown) => events.push(event));
        const totalMs = performance.now() - start;
        results.push({ variant: variant.name, question, ...result, totalMs, calls: [...variant.agent.calls], events });
        console.log(`${variant.name}: ${(totalMs / 1000).toFixed(1)}s, ${variant.agent.calls.length} model calls`);
      } catch (error) {
        results.push({ variant: variant.name, question, error: error instanceof Error ? error.message : String(error) });
        console.log(`${variant.name}: failed`);
      }
      await writeFile(output, JSON.stringify({ measuredAt: new Date().toISOString(), model: process.env.ROGO_MODEL ?? "claude-sonnet-5", results }, null, 2));
    }
  }
} finally {
  for (const variant of variants) await unlink(new URL(variant.temp, import.meta.url)).catch(() => {});
}
