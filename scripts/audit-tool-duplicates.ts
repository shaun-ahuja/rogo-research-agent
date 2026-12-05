import { readFile, writeFile } from "node:fs/promises";
import { executeTool } from "../src/tools.ts";

// Replay deterministic local tools only: no model calls or credentials needed.
const keyOf = (name: string, input: Record<string, unknown>) =>
  JSON.stringify([name, Object.fromEntries(Object.entries(input).sort(([a], [b]) => a.localeCompare(b)))]);
const results = [];
for (const file of ["editor-comparison.json", "agent-comparison.json"]) {
  const dataset = JSON.parse(await readFile(new URL(`../benchmarks/${file}`, import.meta.url), "utf8"));
  for (const run of dataset.results) {
    const starts = (run.events ?? []).filter((e: any) => e.type === "tool_start");
    const seenCalls = new Set<string>();
    const duplicates = starts.filter((e: any) => {
      const key = keyOf(e.name, e.input);
      if (seenCalls.has(key)) return true;
      seenCalls.add(key);
      return false;
    });
    const searches = starts.filter((e: any) => e.name === "searchDocuments");
    const outputs = await Promise.all(searches.map(async (e: any) => {
      try { return { input: e.input, docs: await executeTool(e.name, e.input) as { id: string }[] }; }
      catch (err) { return { input: e.input, error: String(err), docs: [] }; }
    }));
    const seenDocs = new Set<string>();
    const searchResults = outputs.map(({ input, docs, ...rest }: any) => {
      const ids = docs.map((d: any) => d.id);
      const newIds = ids.filter((id: string) => !seenDocs.has(id));
      ids.forEach((id: string) => seenDocs.add(id));
      return { input, ids, newIds, ...rest };
    });
    const result = { dataset: file, variant: run.variant ?? "original", question: run.question,
      toolCalls: starts.length, exactDuplicates: duplicates, searchResults };
    results.push(result);
    console.log(JSON.stringify(result));
  }
}
await writeFile(new URL("../benchmarks/tool-duplicate-audit.json", import.meta.url), JSON.stringify({
  method: "Exact duplicates compare tool name and arguments with sorted object keys, within each request. Document overlap replays current deterministic tools in original call order; parallel calls may be intentional coverage, not avoidable repeats.", results,
}, null, 2));
