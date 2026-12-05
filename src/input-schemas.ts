import Ajv, { type ErrorObject, type ValidateFunction } from "ajv";
import type Anthropic from "@anthropic-ai/sdk";
import { companies } from "./data.ts";

export const MAX_MESSAGE_LENGTH = 10_000;
const MAX_QUERY_LENGTH = 200;
const companyName = {
  type: "string",
  enum: companies.map(company => company.name),
  description: "An exact company name from the coverage universe.",
} as const;
const query = {
  type: "string", minLength: 1, maxLength: MAX_QUERY_LENGTH, pattern: "\\S",
  description: "A company name or part of one.",
} as const;

// These JSON Schemas are used unchanged for runtime validation and model tools.
export const chatInputSchema = {
  type: "object",
  properties: { message: { type: "string", minLength: 1, maxLength: MAX_MESSAGE_LENGTH, pattern: "\\S" } },
  required: ["message"],
  additionalProperties: false,
} as const;

export const toolInputSchemas = {
  searchCompanies: {
    type: "object", properties: { query }, required: ["query"], additionalProperties: false,
  },
  getCompanyProfile: {
    type: "object", properties: { company: companyName }, required: ["company"], additionalProperties: false,
  },
  getCompanyDocuments: {
    type: "object", properties: { company: companyName }, required: ["company"], additionalProperties: false,
  },
  getFinancials: {
    type: "object", properties: { company: companyName }, required: ["company"], additionalProperties: false,
  },
  compareFinancials: {
    type: "object",
    properties: { companies: {
      type: "array", items: companyName, minItems: 2, maxItems: 5, uniqueItems: true,
      description: "2–5 distinct exact company names from the coverage universe.",
    } },
    required: ["companies"], additionalProperties: false,
  },
  searchDocuments: {
    type: "object",
    properties: {
      query: { ...query, pattern: "^\\s*\\S+(?:\\s+\\S+){0,5}\\s*$", description: "One to six whitespace-separated keywords." },
      company: companyName,
    },
    required: ["query"], additionalProperties: false,
  },
} as const satisfies Record<string, Anthropic.Tool["input_schema"]>;

interface ToolInputs {
  searchCompanies: { query: string };
  getCompanyProfile: { company: string };
  getCompanyDocuments: { company: string };
  getFinancials: { company: string };
  compareFinancials: { companies: string[] };
  searchDocuments: { query: string; company?: string };
}
export type ToolName = keyof ToolInputs;
export interface ValidationIssue { path: string; message: string; }
export class InputValidationError extends Error {
  readonly code = "INVALID_INPUT";
  constructor(readonly issues: ValidationIssue[]) {
    super(issues.map(issue => `${issue.path}: ${issue.message}`).join("; "));
    this.name = "InputValidationError";
  }
}

// No coercion, removal of unknown properties, or default injection.
const ajv = new Ajv({ allErrors: true, coerceTypes: false, removeAdditional: false, useDefaults: false });
const chatValidator = ajv.compile<{ message: string }>(chatInputSchema);
const validators: { [K in ToolName]: ValidateFunction<ToolInputs[K]> } = {
  searchCompanies: ajv.compile<ToolInputs["searchCompanies"]>(toolInputSchemas.searchCompanies),
  getCompanyProfile: ajv.compile<ToolInputs["getCompanyProfile"]>(toolInputSchemas.getCompanyProfile),
  getCompanyDocuments: ajv.compile<ToolInputs["getCompanyDocuments"]>(toolInputSchemas.getCompanyDocuments),
  getFinancials: ajv.compile<ToolInputs["getFinancials"]>(toolInputSchemas.getFinancials),
  compareFinancials: ajv.compile<ToolInputs["compareFinancials"]>(toolInputSchemas.compareFinancials),
  searchDocuments: ajv.compile<ToolInputs["searchDocuments"]>(toolInputSchemas.searchDocuments),
};
function issueOf(error: ErrorObject): ValidationIssue {
  const suffix = error.keyword === "required" ? error.params.missingProperty
    : error.keyword === "additionalProperties" ? error.params.additionalProperty : undefined;
  return {
    path: `${error.instancePath}${suffix ? `/${suffix}` : ""}` || "/",
    message: error.keyword === "enum" ? `must be one of: ${error.params.allowedValues.join(", ")}`
      : error.keyword === "uniqueItems" ? "must contain distinct company names"
      : error.keyword === "pattern" ? (error.params.pattern === toolInputSchemas.searchDocuments.properties.query.pattern
        ? "must contain 1–6 whitespace-separated keywords" : "must contain a non-whitespace character")
      : error.message ?? "is invalid",
  };
}
function parse<T>(validator: ValidateFunction<T>, input: unknown): T {
  if (!validator(input)) throw new InputValidationError((validator.errors ?? []).map(issueOf));
  return input;
}
export function validateChatInput(input: unknown) {
  const result = parse(chatValidator, input);
  return { message: result.message.trim() };
}
export function validateToolInput<K extends ToolName>(name: K, input: unknown): ToolInputs[K] {
  return parse<ToolInputs[K]>(validators[name], input);
}
