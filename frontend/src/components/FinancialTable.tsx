import type { Metric } from "../types";
import { conceptLabel, formatCompactUSD, formatUSD } from "../format";
import { TerminalPanel } from "./ui";

const ORDER = [
  "revenue", "cost_of_revenue", "gross_profit", "operating_income", "pretax_income", "income_tax_expense", "net_income",
  "ebitda", "operating_cash_flow", "capex", "free_cash_flow",
  "research_development", "sga", "cash", "marketable_securities_current",
  "marketable_securities_noncurrent", "liquidity", "total_debt", "shares_outstanding",
];

function provChip(source: string, status: string) {
  if (status === "missing") {
    return { label: "MISSING", cls: "border-error/30 bg-error/10 text-error" };
  }
  if (source === "derived" || status === "derived") {
    return { label: "CALC", cls: "border-secondary-container/50 bg-secondary-container/20 text-secondary" };
  }
  if (source === "sec_edgar") {
    return { label: "SEC", cls: "border-outline-variant bg-surface-container text-on-surface-variant" };
  }
  return { label: source.toUpperCase(), cls: "border-outline-variant bg-surface-container text-on-surface-variant" };
}

// Financial inputs pivoted to concept × fiscal-year, every row carrying its
// source + extraction status — the transparency core of the product.
export default function FinancialTable({ metrics, className = "" }: { metrics: Metric[]; className?: string }) {
  const years = [...new Set(metrics.map((m) => m.fiscal_year).filter((y): y is number => y !== null))]
    .sort((a, b) => b - a)
    .slice(0, 4);

  const byConcept = (concept: string) => metrics.filter((m) => m.concept === concept);
  const cell = (concept: string, year: number) =>
    byConcept(concept).find((m) => m.fiscal_year === year) ?? null;
  const latest = (concept: string) => cell(concept, years[0]) ?? byConcept(concept)[0] ?? null;

  const rows = ORDER.map((c) => ({ concept: c, latest: latest(c) })).filter((r) => r.latest);

  return (
    <TerminalPanel
      title="FINANCIALS (SEC NORMALIZED)"
      className={className}
      bodyClassName="flex-1 min-h-0 overflow-auto p-0"
    >
      <table className="w-full whitespace-nowrap text-left font-data-tabular text-data-tabular">
        <thead className="sticky top-0 z-10 bg-surface-container font-label-caps text-[10px] text-on-surface-variant">
          <tr>
            <th className="border-b border-outline-variant py-2 pl-4 pr-2 font-normal">CONCEPT</th>
            {years.map((y) => (
              <th key={y} className="border-b border-outline-variant px-1.5 py-2 text-right font-normal">
                FY {y}
              </th>
            ))}
            <th className="border-b border-outline-variant px-2 py-2 text-center font-normal">PROV</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-outline-variant/30 text-on-surface">
          {rows.map(({ concept, latest: lm }) => {
            const chip = provChip(lm!.source, lm!.quality.status);
            return (
              <tr
                key={concept}
                className="h-8 hover:bg-surface-container-high"
                title={
                  lm!.provenance.xbrl_concept
                    ? `${lm!.provenance.xbrl_concept}${
                        lm!.provenance.accession_number
                          ? ` · ${lm!.provenance.form ?? ""} ${lm!.provenance.accession_number}`
                          : ""
                      }`
                    : undefined
                }
              >
                <td className="min-w-[8rem] whitespace-normal py-1 pl-4 pr-2 leading-snug text-on-surface">{conceptLabel(concept)}</td>
                {years.map((y, i) => {
                  const m = cell(concept, y);
                  const isLatest = i === 0;
                  return (
                    <td
                      key={y}
                      className={`px-1.5 py-1 text-right ${
                        isLatest ? "font-bold text-primary" : "text-on-surface"
                      } ${m && m.value !== null && m.value < 0 ? "text-error" : ""}`}
                    >
                      {m && m.value !== null && m.quality.status !== "missing"
                        // Compact so all four years fit beside the income flow; the exact figure stays one hover
                        // away. The share row's label already names its unit, so its cells drop " sh".
                        ? <span title={[formatUSD(m.value, m.unit), m.quality.note].filter(Boolean).join(". ")}>{formatCompactUSD(m.value, m.unit, 2).replace(/ sh$/, "")}</span>
                        : <span title={m?.quality.note ?? undefined}>—</span>}
                    </td>
                  );
                })}
                <td className="px-2 py-1 text-center">
                  <span
                    className={`inline-flex items-center rounded-sm border px-1 py-[2px] font-data-sm text-[9px] ${chip.cls}`}
                    title={lm!.quality.note ?? undefined}
                  >
                    {chip.label}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TerminalPanel>
  );
}
