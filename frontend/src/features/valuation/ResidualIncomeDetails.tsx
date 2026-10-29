import type { ResidualIncomeAvailable } from "./types";
import { formatCompactUSD, formatPct, formatPrice, formatUSD } from "../../format";

/** Managed care: what book equity earns above its cost, and the claims ratio behind it. */
export default function ResidualIncomeDetails({ ri }: { ri: ResidualIncomeAvailable }) {
  const tiles: Array<[string, string]> = [
    ["Book equity", formatCompactUSD(ri.book_value)],
    ["Normalized return on equity", formatPct(ri.normalized_roe, 1)],
    [ri.cost_of_equity_basis === "override" ? "Cost of equity (yours)" : "Cost of equity", formatPct(ri.cost_of_equity, 2)],
    ["Growth", formatPct(ri.growth_rate, 1)],
  ];
  return <div className="space-y-4">
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {tiles.map(([label, value]) => <div className="rounded-xl bg-surface-container-low p-4" key={label}><p className="text-xs text-on-surface-variant">{label}</p><p className="mt-2 font-mono text-lg">{value}</p></div>)}
    </div>
    <div className="rounded-xl border border-outline-variant p-4">
      <h3 className="text-sm font-semibold">What the value implies</h3>
      <dl className="mt-3 grid gap-3 text-xs sm:grid-cols-3">
        <div><dt className="text-on-surface-variant">Justified price to book</dt><dd className="mt-1 font-mono">{ri.justified_price_to_book.toFixed(2)}×</dd></div>
        <div><dt className="text-on-surface-variant">Implied P/E on FY{ri.fiscal_year} earnings</dt><dd className="mt-1 font-mono">{ri.implied_pe == null ? "N/A" : `${ri.implied_pe.toFixed(1)}×`}</dd></div>
        <div><dt className="text-on-surface-variant">Payout the growth implies</dt><dd className="mt-1 font-mono">{formatPct(ri.implied_payout, 0)}</dd></div>
      </dl>
      <p className="mt-3 text-xs leading-relaxed text-on-surface-variant">Payout covers dividends and buybacks together: earnings not retained to grow book equity at {formatPct(ri.growth_rate, 1)} are returned to shareholders.</p>
    </div>
    <div className="rounded-xl border border-outline-variant p-4">
      <h3 className="text-sm font-semibold">Return on equity</h3>
      <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-xs"><caption className="sr-only">Net income on average book equity by year</caption><thead className="text-on-surface-variant"><tr><th className="py-2">Year</th><th>Net income</th><th>Average equity</th><th>Return</th></tr></thead><tbody>{ri.history.map(row => <tr className="border-t border-outline-variant" key={row.fiscal_year}><td className="py-2">FY{row.fiscal_year}</td><td className="font-mono" title={formatUSD(row.net_income)}>{formatCompactUSD(row.net_income)}</td><td className="font-mono">{formatCompactUSD((row.opening_equity + row.closing_equity) / 2)}</td><td className="font-mono">{formatPct(row.roe, 1)}</td></tr>)}</tbody></table></div>
      <details className="mt-3 text-xs"><summary className="cursor-pointer">SEC source fields</summary><div className="mt-3 max-h-64 space-y-3 overflow-y-auto break-words">{ri.history.map(row => <div key={row.fiscal_year}><strong>FY{row.fiscal_year}</strong>{Object.entries(row.sources).map(([key, source]) => <p key={key}>{key.replaceAll("_", " ")}: {source.concept ?? source.source} · {source.period_end} · {source.accession_number ?? "Accession unavailable"}</p>)}</div>)}</div></details>
    </div>
    {ri.medical_loss_ratio.length > 0 && <div className="rounded-xl border border-outline-variant p-4">
      <h3 className="text-sm font-semibold">Medical loss ratio</h3>
      <p className="mt-1 text-xs text-on-surface-variant">Medical costs as a share of premiums. Each point is a point of premium margin.</p>
      <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-xs"><caption className="sr-only">Medical costs over premiums by year</caption><thead className="text-on-surface-variant"><tr><th className="py-2">Year</th><th>Premiums</th><th>Medical costs</th><th>Ratio</th></tr></thead><tbody>{ri.medical_loss_ratio.map(row => <tr className="border-t border-outline-variant" key={row.fiscal_year}><td className="py-2">FY{row.fiscal_year}</td><td className="font-mono">{formatCompactUSD(row.premiums)}</td><td className="font-mono">{formatCompactUSD(row.medical_costs)}</td><td className="font-mono">{formatPct(row.ratio, 1)}</td></tr>)}</tbody></table></div>
    </div>}
    <details className="valuation-disclosure"><summary>Residual income limitations and assumptions ({ri.warnings.length})</summary><ul className="mt-3 space-y-2 text-xs leading-relaxed text-on-surface-variant">{ri.warnings.map(note => <li key={note}>{note}</li>)}</ul></details>
  </div>;
}

export function ResidualIncomeSensitivity({ ri }: { ri: ResidualIncomeAvailable }) {
  const grid = ri.sensitivity;
  if (!grid) return null;
  return <div className="overflow-x-auto"><table className="w-full text-center text-xs"><caption className="mb-3 text-left text-on-surface-variant">Value per share · cost of equity (rows) × growth (columns). A dash means cost of equity does not exceed growth.</caption><thead><tr><th className="p-2">Cost of equity / growth</th>{grid.terminal_growth_rates.map(g => <th className="p-2" key={g}>{formatPct(g, 1)}</th>)}</tr></thead><tbody>{grid.discount_rates.map((r, i) => <tr className="border-t border-outline-variant" key={r}><th className="p-2">{formatPct(r, 2)}</th>{grid.value_per_share[i].map((v, j) => <td className={`p-2 font-mono ${Math.abs(r - ri.cost_of_equity) < 1e-6 && Math.abs(grid.terminal_growth_rates[j] - ri.growth_rate) < 1e-6 ? "bg-primary/10 font-semibold" : ""}`} key={j}>{formatPrice(v)}</td>)}</tr>)}</tbody></table></div>;
}
