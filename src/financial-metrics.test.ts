import { expect, it, vi } from "vitest";
import { financials, type FinancialRecord } from "./data.ts";
import { cagr, compareFinancialRecords, computeFinancialMetrics, percentChange } from "./financial-metrics.ts";
import { executeTool } from "./tools.ts";
const get = (name: string) => financials.find(f => f.company === name)!;

it("computes about 3x growth, not 10x, using the same period for Robotics and Initech", () => {
  const comparison = compareFinancialRecords([get("Acme Robotics"), get("Initech")]);
  expect(comparison.startYear).toBe(2021);
  expect(comparison.endYear).toBe(2024);
  expect(comparison.elapsedYears).toBe(3);
  expect(comparison.ratios[0].revenueCagrRatio).toBeGreaterThan(3);
  expect(comparison.ratios[0].revenueCagrRatio).toBeLessThan(3.2);
  expect(comparison.companies[1].warnings).toContain("FY2025 has not been filed yet; the 8-K dated 2026-01-30 gives preliminary revenue guidance only.");
});
it("distinguishes a one-point operating-margin increase from doubling", () => {
  const metrics = computeFinancialMetrics(get("Acme Robotics"));
  expect(metrics.marginChange!.operatingPercentagePoints).toBeCloseTo(0.96, 1);
  expect(metrics.marginChange!.operatingRelativePercent).toBeGreaterThan(23);
  expect(metrics.marginChange!.operatingRelativePercent).toBeLessThan(25);
});
it("reports equal gross-margin improvement for Acme and Globex", () => {
  for (const name of ["Acme Corp", "Globex Inc"]) {
    expect(computeFinancialMetrics(get(name)).marginChange!.grossPercentagePoints).toBeCloseTo(1.6);
  }
});
it("uses three elapsed years for Initech and leaves missing previous-year growth unavailable", () => {
  const record = get("Initech");
  const metrics = computeFinancialMetrics(record);
  expect(metrics.revenue.elapsedYears).toBe(3);
  expect(metrics.revenue.cagrPercent).toBeCloseTo(((988 / 640) ** (1 / 3) - 1) * 100);
  const sparse = { ...record, annual: record.annual.filter(row => row.fiscalYear !== 2023) };
  expect(computeFinancialMetrics(sparse).revenue.latestYoYPercent).toBeNull();
});
it("does not manufacture percentages for null, zero, negative or absent bases", () => {
  expect(percentChange(null, 10)).toBeNull();
  expect(percentChange(0, 10)).toBeNull();
  expect(percentChange(-10, 10)).toBeNull();
  expect(cagr(10, null, 3)).toBeNull();
  expect(cagr(10, -10, 3)).toBeNull();
  expect(cagr(10, 10, 0)).toBeNull();
  expect(cagr(10, 0, 1)).toBe(-100);
  const empty: FinancialRecord = { ...get("Initech"), annual: [] };
  expect(computeFinancialMetrics(empty).latestMarginsPercent).toBeNull();
  expect(compareFinancialRecords([empty, get("Acme Corp")]).ratios[0].revenueCagrRatio).toBeNull();
});
it("attaches computed metrics through the real tool and rejects invalid comparisons", async () => {
  vi.useFakeTimers();
  try {
    const pending = executeTool("getFinancials", { company: "Initech" });
    await vi.runAllTimersAsync();
    const result = await pending as FinancialRecord & { computed: ReturnType<typeof computeFinancialMetrics> };
    expect(result.computed.revenue.endYear).toBe(2024);
    expect(result.annual.at(-1)!.revenue).toBeNull();
    const comparison = executeTool("compareFinancials", { companies: ["Acme Corp", "Globex Inc"] });
    await vi.runAllTimersAsync();
    expect(await comparison).toMatchObject({ startYear: 2021, endYear: 2025 });
    await expect(executeTool("compareFinancials", { companies: ["Initech", "Initech"] })).rejects.toThrow("distinct");
    await expect(executeTool("compareFinancials", { companies: ["Initech", "unknown"] })).rejects.toThrow("must be one of");
  } finally { vi.useRealTimers(); }
});

it("does not compare different fiscal-year endpoints when no common interval exists", () => {
  const a = get("Acme Corp");
  const b = get("Globex Inc");
  const oneYear = compareFinancialRecords([
    { ...a, annual: a.annual.filter(r => r.fiscalYear === 2024) }, b,
  ]);
  expect(oneYear.elapsedYears).toBe(0);
  expect(oneYear.ratios[0].revenueCagrRatio).toBeNull();
  const disjoint = compareFinancialRecords([
    { ...a, annual: a.annual.filter(r => r.fiscalYear === 2021) },
    { ...b, annual: b.annual.filter(r => r.fiscalYear === 2025) },
  ]);
  expect(disjoint.startYear).toBeNull();
  expect(disjoint.endYear).toBeNull();
  expect(disjoint.ratios[0].revenueCagrRatio).toBeNull();
});
