import type { AnnualFigures, FinancialRecord } from "./data.ts";

const finite = (n: number | null): n is number => n !== null && Number.isFinite(n);
// Null is deliberately different from zero: unavailable/undefined ratios are not estimates.
export function percentChange(start: number | null, end: number | null): number | null {
  return finite(start) && finite(end) && start > 0 ? (end / start - 1) * 100 : null;
}
export function cagr(start: number | null, end: number | null, years: number): number | null {
  return finite(start) && finite(end) && start > 0 && end >= 0 && years > 0
    ? ((end / start) ** (1 / years) - 1) * 100 : null;
}
export function marginPercent(income: number | null, revenue: number | null): number | null {
  return finite(income) && finite(revenue) && revenue > 0 ? income / revenue * 100 : null;
}
function margins(row: AnnualFigures) {
  return {
    gross: finite(row.grossMargin) ? row.grossMargin * 100 : null,
    operating: marginPercent(row.operatingIncome, row.revenue),
    net: marginPercent(row.netIncome, row.revenue),
    freeCashFlow: marginPercent(row.freeCashFlow, row.revenue),
  };
}
export function computeFinancialMetrics(record: FinancialRecord) {
  const rows = [...record.annual].sort((a, b) => a.fiscalYear - b.fiscalYear);
  const available = rows.filter(r => finite(r.revenue));
  const first = available[0];
  const last = available.at(-1);
  const previous = last && rows.find(r => r.fiscalYear === last.fiscalYear - 1);
  const firstMargins = first && margins(first);
  const lastMargins = last && margins(last);
  return {
    units: "Growth and margins in percent; margin changes in percentage points. Null means unavailable, not zero.",
    revenue: {
      startYear: first?.fiscalYear ?? null, endYear: last?.fiscalYear ?? null,
      elapsedYears: first && last ? last.fiscalYear - first.fiscalYear : null,
      cagrPercent: first && last ? cagr(first.revenue, last.revenue, last.fiscalYear - first.fiscalYear) : null,
      latestYoYPercent: previous && last ? percentChange(previous.revenue, last.revenue) : null,
    },
    latestMarginsPercent: lastMargins ?? null,
    marginChange: firstMargins && lastMargins ? {
      startYear: first.fiscalYear, endYear: last.fiscalYear,
      grossPercentagePoints: firstMargins.gross !== null && lastMargins.gross !== null ? lastMargins.gross - firstMargins.gross : null,
      operatingPercentagePoints: firstMargins.operating !== null && lastMargins.operating !== null ? lastMargins.operating - firstMargins.operating : null,
      operatingRelativePercent: percentChange(firstMargins.operating, lastMargins.operating),
    } : null,
  };
}

// Compare like-for-like endpoints. Initech's missing FY2025 must not silently become zero.
export function compareFinancialRecords(records: FinancialRecord[]) {
  const commonYears = records.length < 2 ? [] : records[0].annual
    .filter(row => finite(row.revenue) && records.every(record => record.annual.some(r => r.fiscalYear === row.fiscalYear && finite(r.revenue))))
    .map(row => row.fiscalYear).sort((a, b) => a - b);
  const startYear = commonYears[0] ?? null;
  const endYear = commonYears.at(-1) ?? null;
  const summaries = records.map(record => {
    const commonRecord = { ...record, annual: record.annual.filter(row => commonYears.includes(row.fiscalYear)) };
    return { company: record.company, ...computeFinancialMetrics(commonRecord), warnings: record.warnings ?? [] };
  });
  const ratios = summaries.flatMap((left, i) => summaries.slice(i + 1).map(right => {
    const a = left.revenue.cagrPercent;
    const b = right.revenue.cagrPercent;
    return {
      numeratorCompany: left.company, denominatorCompany: right.company,
      revenueCagrRatio: a !== null && b !== null && a > 0 && b > 0 ? a / b : null,
    };
  }));
  return { startYear, endYear, elapsedYears: startYear !== null && endYear !== null ? endYear - startYear : null, companies: summaries, ratios };
}
