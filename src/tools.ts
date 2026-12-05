/**
 * The agent's tools. These stand in for the real research APIs — same shapes,
 * local data, plus a little latency so the app behaves like the real thing.
 */

import { ToolFailure } from "./tool-recovery.ts";
import { setTimeout as delay } from "node:timers/promises";
import type Anthropic from "@anthropic-ai/sdk";
import { companies, documents, financials } from "./data.ts";
import { toolInputSchemas, validateToolInput } from "./input-schemas.ts";
import { compareFinancialRecords, computeFinancialMetrics } from "./financial-metrics.ts";

/** Thrown when a tool cannot service a request. */
export class ToolError extends ToolFailure {
  constructor(message: string) { super("UNAVAILABLE", message); }
}

const sleep = (ms: number, signal?: AbortSignal) => delay(ms, undefined, { signal });

export const toolSchemas: Anthropic.Tool[] = [
  {
    name: "searchCompanies",
    description:
      "Search the coverage universe for companies matching a name. Returns the company name, ticker and sector for each match.",
    input_schema: toolInputSchemas.searchCompanies,
  },
  {
    name: "getCompanyProfile",
    description:
      "Get a company's profile: description, sector, headquarters, headcount, business segments and the filings we hold.",
    input_schema: toolInputSchemas.getCompanyProfile,
  },
  {
    name: "getFinancials",
    description:
      "Get annual and quarterly financials plus computed revenue CAGR, latest YoY growth, margins and margin changes with explicit units and periods.",
    input_schema: toolInputSchemas.getFinancials,
  },
  {
    name: "compareFinancials",
    description: "Compare named companies over common available fiscal years. Returns computed growth, margins, margin changes and pairwise revenue CAGR ratios. Use for numerical company comparisons; null means unavailable. Also use getFinancials when raw figures are needed.",
    input_schema: toolInputSchemas.compareFinancials,
  },
  {
    name: "getCompanyDocuments",
    description: "Retrieve all available research excerpts for one company, including full text, IDs, source types and dates. Prefer for broad risks, business drivers or transition questions. Coverage is the local excerpt collection only, not full filings or exhaustive real-world evidence.",
    input_schema: toolInputSchemas.getCompanyDocuments,
  },
  {
    name: "searchDocuments",
    description:
      "Targeted keyword search over earnings call transcripts, filing excerpts and press releases. Matches any keyword as a case-insensitive substring; returns at most five documents. Empty results mean no keyword matches, not absence of risks or evidence. Prefer getCompanyDocuments for broad company research or after an empty search.",
    input_schema: toolInputSchemas.searchDocuments,
  },
];

async function searchCompanies(query: string, signal?: AbortSignal) {
  await sleep(250, signal);
  const needle = query.trim().toLowerCase();
  const matches = companies.filter((c) => c.name.toLowerCase().includes(needle));
  return matches.map((c) => ({
    name: c.name,
    ticker: c.ticker,
    sector: c.sector,
  }));
}

async function getCompanyProfile(company: string, signal?: AbortSignal) {
  await sleep(450, signal);
  const match = companies.find((c) => c.name === company);
  if (!match) {
    throw new ToolError(`no profile found for "${company}"`);
  }
  return match;
}

async function getFinancials(company: string, signal?: AbortSignal) {
  await sleep(800, signal);
  const record = financials.find((f) => f.company === company);
  if (!record) {
    throw new ToolError(`no financials found for "${company}"`);
  }
  return { ...record, computed: computeFinancialMetrics(record) };
}

async function searchDocuments(query: string, company?: string, signal?: AbortSignal) {
  await sleep(700, signal);

  const terms = query.trim().split(/\s+/).filter(Boolean);

  const pool = company
    ? documents.filter((d) => d.company === company)
    : documents;

  const scored = pool.map((doc) => {
    const haystack = `${doc.title} ${doc.body}`.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (haystack.includes(term.toLowerCase())) score += 1;
    }
    return { doc, score };
  });

  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((s) => s.doc);
}

export async function executeTool(
  name: string,
  input: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  signal?.throwIfAborted();
  switch (name) {
    case "searchCompanies": {
      const parsed = validateToolInput("searchCompanies", input);
      return searchCompanies(parsed.query, signal);
    }
    case "getCompanyProfile": {
      const parsed = validateToolInput("getCompanyProfile", input);
      return getCompanyProfile(parsed.company, signal);
    }
    case "getCompanyDocuments": {
      const { company } = validateToolInput("getCompanyDocuments", input);
      await sleep(700, signal);
      return {
        company,
        documents: documents.filter(doc => doc.company === company),
        coverage: { complete: true, scope: "local research excerpts only",
          limitation: "Not full filings or an exhaustive review. Profile filing references do not imply full text is available." },
      };
    }
    case "getFinancials": {
      const parsed = validateToolInput("getFinancials", input);
      return getFinancials(parsed.company, signal);
    }
    case "compareFinancials": {
      const { companies: names } = validateToolInput("compareFinancials", input);
      const records = names.map(name => {
        const record = financials.find(f => f.company === name);
        if (!record) throw new ToolError(`no financials found for "${name}"`);
        return record;
      });
      await sleep(800, signal);
      return compareFinancialRecords(records);
    }
    case "searchDocuments": {
      const parsed = validateToolInput("searchDocuments", input);
      return searchDocuments(parsed.query, parsed.company, signal);
    }
    default:
      throw new ToolError(`unknown tool "${name}"`);
  }
}
