import "dotenv/config";
import Anthropic from "@anthropic-ai/sdk";
import { writeFile } from "node:fs/promises";
import { runAgent as before } from "./fixtures/agent-before.ts";
import { runAgent as latencyOnly } from "./fixtures/agent-latency.ts";
import { runAgent as after } from "../src/agent.ts";
import { benchmarkAgent } from "./benchmark.ts";

// The same transport policy is injected into every variant; agent behavior differs.
const client = new Anthropic({ timeout: 30_000, maxRetries: 1 });
const variants = [
  { name: "before", run: before },
  { name: "latency-only", run: latencyOnly },
  { name: "after", run: after },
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
for (const [index, question] of questions.entries()) {
  const order = [...variants.slice(index % variants.length), ...variants.slice(0, index % variants.length)];
  for (const variant of order) {
    console.log(`Starting ${variant.name}: ${question}`);
    const measured = await benchmarkAgent(variant.run, question, (params, options) => client.messages.create(params, options));
    // Request transcripts are explicitly saved only in this offline artifact.
    const calls = measured.calls.map(({ params: _params, ...call }) => call);
    results.push({ variant: variant.name, ...measured, calls });
    console.log(`${variant.name}: ${(measured.totalMs / 1000).toFixed(1)}s, ${calls.length} model calls${measured.error ? ", failed" : ""}`);
    await writeFile(output, JSON.stringify({ measuredAt: new Date().toISOString(), model: process.env.ROGO_MODEL ?? "claude-sonnet-5", results }, null, 2));
  }
}
