import { beforeEach, expect, it, vi } from "vitest";
const { delay } = vi.hoisted(() => ({ delay: vi.fn().mockResolvedValue(undefined) }));
vi.mock("node:timers/promises", () => ({ setTimeout: delay }));
import { companies } from "./data.ts";
import { executeTool, toolSchemas } from "./tools.ts";
import { InputValidationError, MAX_MESSAGE_LENGTH, toolInputSchemas, validateChatInput, validateToolInput, type ToolName } from "./input-schemas.ts";

beforeEach(() => { delay.mockClear(); });

it.each([
  undefined, null, [], "Question", 1, true, {}, { message: null }, { message: 123 },
  { message: {} }, { message: [] }, { message: "" }, { message: " \t\n" },
  { message: "x".repeat(MAX_MESSAGE_LENGTH + 1) }, { message: "Question", extra: true },
])("rejects malformed chat input %#", input => {
  expect(() => validateChatInput(input)).toThrow(InputValidationError);
});

it("trims a valid question and accepts the exact length limit without mutating input", () => {
  const input = { message: "  Question?\n" };
  expect(validateChatInput(input)).toEqual({ message: "Question?" });
  expect(input.message).toBe("  Question?\n");
  expect(validateChatInput({ message: "x".repeat(MAX_MESSAGE_LENGTH) }).message).toHaveLength(MAX_MESSAGE_LENGTH);
});

const invalidTools: [ToolName, unknown][] = [
  ["searchCompanies", null], ["searchCompanies", []], ["searchCompanies", "Acme"],
  ["searchCompanies", {}], ["searchCompanies", { query: 12 }],
  ["searchCompanies", { query: " \n" }], ["searchCompanies", { query: "x".repeat(201) }],
  ["searchCompanies", { query: "Acme", extra: true }],
  ["getCompanyProfile", {}], ["getCompanyProfile", { company: ["Acme Corp"] }],
  ["getCompanyProfile", { company: "Unknown" }], ["getCompanyProfile", { company: "" }],
  ["getFinancials", { company: null }], ["getFinancials", { company: "ACME" }],
  ["compareFinancials", {}], ["compareFinancials", { companies: "Acme Corp" }],
  ["compareFinancials", { companies: ["Acme Corp"] }],
  ["compareFinancials", { companies: [...companies.map(c => c.name), "Acme Corp"] }],
  ["compareFinancials", { companies: ["Acme Corp", "Acme Corp"] }],
  ["compareFinancials", { companies: ["Acme Corp", 12] }],
  ["compareFinancials", { companies: ["Acme Corp", "Unknown"] }],
  ["searchDocuments", { query: "one two three four five six seven" }],
  ["searchDocuments", { query: "\n \t" }], ["searchDocuments", { query: {} }],
  ["searchDocuments", { query: "revenue", company: null }],
  ["searchDocuments", { query: "revenue", company: "Unknown" }],
  ["searchDocuments", { query: "revenue", extra: "ignored?" }],
];
it.each(invalidTools)("rejects invalid %s arguments before any tool wait (%#)", async (name, input) => {
  await expect(executeTool(name, input)).rejects.toBeInstanceOf(InputValidationError);
  expect(delay).not.toHaveBeenCalled();
});

it("returns field-level corrective errors without echoing the invalid value", () => {
  try {
    validateToolInput("searchDocuments", { query: "one two three four five six seven" });
    throw new Error("Expected invalid input");
  } catch (error) {
    expect(error).toBeInstanceOf(InputValidationError);
    expect((error as InputValidationError).issues).toEqual([{ path: "/query", message: "must contain 1–6 whitespace-separated keywords" }]);
  }
});

it("uses the same schemas for all model-facing tools", () => {
  expect(toolSchemas.map(tool => tool.name).sort()).toEqual(Object.keys(toolInputSchemas).sort());
  for (const tool of toolSchemas) {
    expect(tool.input_schema).toBe(toolInputSchemas[tool.name as ToolName]);
  }
});

it("accepts the six-keyword boundary and whitespace-separated terms", async () => {
  await expect(executeTool("searchDocuments", { query: "  revenue\tmargin\ngrowth risk demand costs  " })).resolves.toBeInstanceOf(Array);
  expect(delay).toHaveBeenCalledTimes(1);
});

it("accepts valid inputs through every real tool handler", async () => {
  expect(await executeTool("searchCompanies", { query: "Acme" })).toHaveLength(2);
  expect(await executeTool("getCompanyProfile", { company: "Acme Corp" })).toMatchObject({ name: "Acme Corp" });
  expect(await executeTool("getFinancials", { company: "Initech" })).toHaveProperty("computed");
  expect(await executeTool("compareFinancials", { companies: companies.map(company => company.name) })).toHaveProperty("companies");
  expect(await executeTool("searchDocuments", { query: "revenue", company: "Initech" })).toBeInstanceOf(Array);
  expect(delay).toHaveBeenCalledTimes(5);
});

it("rejects unknown tool names without waiting", async () => {
  await expect(executeTool("constructor", {})).rejects.toThrow("unknown tool");
  expect(delay).not.toHaveBeenCalled();
});

it.each([{}, { company: "UMBR" }, { company: "Umbrella Health", query: "risk" }])("validates document discovery before waiting (%#)", async input => {
  await expect(executeTool("getCompanyDocuments", input)).rejects.toBeInstanceOf(InputValidationError);
  expect(delay).not.toHaveBeenCalled();
});

it("retrieves the complete company excerpt corpus even when risk keywords do not match", async () => {
  expect(await executeTool("searchDocuments", { company: "Umbrella Health", query: "risk factors" })).toEqual([]);
  const result = await executeTool("getCompanyDocuments", { company: "Umbrella Health" });
  expect(result).toMatchObject({ company: "Umbrella Health", coverage: { complete: true, scope: "local research excerpts only" },
    documents: [
      { id: "DOC-UMBR-001", form: "Earnings Call", body: expect.stringContaining("wage inflation") },
      { id: "DOC-UMBR-002", form: "10-K Excerpt", body: expect.stringContaining("reimbursement") },
    ] });
});

it("preserves source metadata and preliminary caveats without exposing other companies", async () => {
  const { documents: corpus } = await import("./data.ts");
  for (const company of companies) {
    const result = await executeTool("getCompanyDocuments", { company: company.name });
    expect(result).toMatchObject({ documents: corpus.filter(doc => doc.company === company.name) });
  }
  expect(await executeTool("getCompanyDocuments", { company: "Initech" })).toMatchObject({
    documents: expect.arrayContaining([expect.objectContaining({ id: "DOC-ITCH-001", date: "2026-01-30",
      body: expect.stringContaining("preliminary unaudited") })]),
  });
});
