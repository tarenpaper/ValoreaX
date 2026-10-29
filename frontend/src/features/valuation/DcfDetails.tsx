import { useState } from "react";
import type { DcfAssumptions, DcfAvailable, DcfValuation, GrowthDriver } from "./types";
import { formatCompactUSD, formatNumber, formatPct, formatPrice, formatUSD } from "../../format";

/** Where starting growth came from when a subgroup reads it from backlog or the installed base. */
export function GrowthDriverDetails({ driver, used }: { driver: GrowthDriver; used: boolean }) {
  const title = driver.basis === "backlog" ? "Growth from signed backlog" : "Growth from the installed base";
  if (driver.status !== "available") return <p className="rounded-xl bg-surface-container-low p-4 text-xs leading-relaxed text-on-surface-variant"><strong className="font-semibold text-on-surface">{title}:</strong> unavailable. {driver.reason} Trailing revenue growth is used instead.</p>;
  return <div className="rounded-xl border border-outline-variant p-4">
    <h3 className="text-sm font-semibold">{title}</h3>
    <p className="mt-1 text-xs leading-relaxed text-on-surface-variant">{driver.explanation} {used ? "It replaces trailing revenue growth as starting growth." : "Your growth assumption is applied instead."}</p>
    {driver.basis === "backlog" && <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-xs"><caption className="sr-only">Backlog conversion and book-to-bill by year</caption><thead className="text-on-surface-variant"><tr><th className="py-2">Year</th><th>Opening backlog</th><th>Revenue</th><th>Worked off</th><th>Book-to-bill</th></tr></thead><tbody>{driver.history.map(row => <tr className="border-t border-outline-variant" key={row.fiscal_year}><td className="py-2">FY{row.fiscal_year}</td><td className="font-mono">{formatCompactUSD(row.opening_backlog)}</td><td className="font-mono">{formatCompactUSD(row.revenue)}</td><td className="font-mono">{formatPct(row.conversion, 0)}</td><td className="font-mono">{row.book_to_bill.toFixed(2)}×</td></tr>)}</tbody></table></div>}
    {driver.basis === "installed_base" && <ul className="mt-3 space-y-3 text-xs">{driver.rows.map(row => <li key={`${row.platform}-${row.metric}`}><p><strong>{row.platform}</strong> {row.metric === "procedures" ? "procedures" : "installed base"}: <span className="font-mono">{formatNumber(row.prior)} → {formatNumber(row.current)}</span> ({formatPct(row.current / row.prior - 1, 1)})</p><blockquote className="mt-1 border-l-2 border-outline-variant pl-3 leading-relaxed text-on-surface-variant">“{row.quote}”</blockquote></li>)}</ul>}
    {(driver.warnings ?? []).map(note => <p className="mt-3 text-xs leading-relaxed text-caution" key={note}>{note}</p>)}
  </div>;
}

export function DcfAssumptionForm({ dcf, assumptions, busy, onApply }: {
  dcf: DcfValuation; assumptions: DcfAssumptions; busy: boolean;
  onApply: (assumptions: DcfAssumptions) => Promise<void>;
}) {
  const [growth, setGrowth] = useState(assumptions.dcf_growth_rate == null ? "" : String(assumptions.dcf_growth_rate * 100));
  const [terminal, setTerminal] = useState(String((assumptions.dcf_terminal_growth_rate ?? 0.02) * 100));
  const inputClass = "mt-1 block w-full rounded-xl border border-outline-variant bg-surface px-3 py-2 font-mono text-sm text-on-surface";
  return <form className="rounded-xl border border-outline-variant p-4" onSubmit={event => {
    event.preventDefault();
    void onApply({ dcf_growth_rate: growth.trim() === "" ? null : Number(growth) / 100,
      dcf_terminal_growth_rate: Number(terminal) / 100 });
  }}>
    <h3 className="text-sm font-semibold">DCF growth assumptions</h3>
    <p className="mt-1 text-xs leading-relaxed text-on-surface-variant">Initial growth defaults to historical revenue growth, capped at ±10%, then fades to terminal growth over five years. WACC must exceed terminal growth.</p>
    <div className="mt-4 grid gap-4 sm:grid-cols-2">
      <label className="text-xs text-on-surface-variant">Initial annual growth (%)<input aria-label="DCF initial growth" className={inputClass} type="number" min={-50} max={50} step="any" value={growth} placeholder={dcf.status === "available" ? `Automatic: ${(dcf.growth_rate * 100).toFixed(2)}` : "Automatic"} onChange={e => setGrowth(e.target.value)} /></label>
      <label className="text-xs text-on-surface-variant">Terminal annual growth (%)<input aria-label="DCF terminal growth" className={inputClass} type="number" min={-2} max={4} step="any" required value={terminal} onChange={e => setTerminal(e.target.value)} /></label>
    </div>
    <div className="mt-4 flex flex-wrap items-center gap-3"><button type="submit" disabled={busy} className="valuation-primary-button">Apply assumptions</button><button type="button" disabled={busy} className="valuation-text-button" onClick={() => { setGrowth(""); setTerminal("2"); void onApply({ dcf_growth_rate: null, dcf_terminal_growth_rate: 0.02 }); }}>Reset to defaults</button></div>
  </form>;
}

export default function DcfDetails({ dcf, driver }: { dcf: DcfAvailable; driver?: GrowthDriver | null }) {
  const maxFlow = Math.max(...dcf.years.map(row => row.fcff), 1);
  return <div className="space-y-4">
    {driver && <GrowthDriverDetails driver={driver} used={dcf.growth_basis === driver.basis} />}
    <div className="grid gap-3 sm:grid-cols-3">
      {[['Normalized annual FCFF', formatCompactUSD(dcf.base_fcff)], ['Initial growth', formatPct(dcf.growth_rate, 2)], ['Terminal growth', formatPct(dcf.terminal_growth_rate, 2)]].map(([label, value]) => <div className="rounded-xl bg-surface-container-low p-4" key={label}><p className="text-xs text-on-surface-variant">{label}</p><p className="mt-2 font-mono text-lg">{value}</p></div>)}
    </div>
    <div className="rounded-xl border border-outline-variant p-4">
      <h3 className="text-sm font-semibold">Five-year cash-flow projection</h3>
      <p className="mt-1 text-xs text-on-surface-variant">Future annual periods, based on FY{dcf.fiscal_year} revenue and a {formatPct(dcf.normalized_fcff_margin, 1)} normalized cash-flow margin.</p>
      <div className="mt-5 grid grid-cols-5 gap-2" role="img" aria-label="Projected free cash flow to the firm over five years">
        {dcf.years.map(row => <div key={row.period} className="min-w-0 text-center text-[10px] sm:text-xs"><div className="flex h-32 items-end justify-center"><div className="w-3/5 rounded-t-md bg-primary/75" style={{ height: `${row.fcff / maxFlow * 100}%` }} title={formatUSD(row.fcff)} /></div><p className="mt-2 font-mono">{formatCompactUSD(row.fcff)}</p><p className="mt-1 text-on-surface-variant">Year {row.period}</p></div>)}
      </div>
      <div className="mt-5 overflow-x-auto"><table className="w-full text-left text-xs"><caption className="sr-only">DCF forecast cash flows and discounted values</caption><thead className="text-on-surface-variant"><tr><th className="py-2">Period</th><th>Growth</th><th>FCFF</th><th>Present value</th></tr></thead><tbody>{dcf.years.map(row => <tr className="border-t border-outline-variant" key={row.period}><td className="py-2">Year {row.period}</td><td>{formatPct(row.growth_rate, 2)}</td><td className="font-mono">{formatCompactUSD(row.fcff)}</td><td className="font-mono">{formatCompactUSD(row.present_value)}</td></tr>)}</tbody></table></div>
      <p className="mt-3 text-xs leading-relaxed text-caution">Terminal value contributes {formatPct(dcf.terminal_value_share, 1)} of enterprise value. Test the long-term growth and discount-rate assumptions.</p>
    </div>
    <details className="valuation-disclosure"><summary>Reported cash flows and adjustments</summary><p className="mt-3 text-xs leading-relaxed text-on-surface-variant">FCFF = operating cash flow − capex + after-tax interest − after-tax investment interest income. Operating costs and working-capital changes are already in operating cash flow. The median available FCFF margin is applied to latest revenue.</p>
      <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[580px] text-left text-xs"><caption className="sr-only">Annual cash flow reconciliation</caption><thead><tr>{['Year', 'Operating CF', 'Capex', 'Interest', 'Interest income', 'Tax rate', 'FCFF'].map(label => <th className="py-2 pr-3" key={label}>{label}</th>)}</tr></thead><tbody>{dcf.history.map(row => <tr className="border-t border-outline-variant" key={row.fiscal_year}><td className="py-2">{row.fiscal_year}</td>{[row.operating_cash_flow, row.capex, row.interest, row.interest_income].map((v, i) => <td className="pr-3 font-mono" key={i} title={formatUSD(v)}>{formatCompactUSD(v)}</td>)}<td>{formatPct(row.tax_rate, 1)}</td><td className="font-mono">{formatCompactUSD(row.fcff)}</td></tr>)}</tbody></table></div>
      <ul className="mt-3 space-y-2 text-xs text-on-surface-variant">{dcf.history.map(row => <li key={row.fiscal_year}>FY{row.fiscal_year}: {row.interest_basis === 'interest_paid' ? 'cash interest paid' : row.interest_basis === 'debt_free' ? 'no debt or interest tagged, so interest is zero' : 'interest expense proxy'}; {row.tax_basis === 'assumed' ? 'assumed tax adjustment' : 'reported effective tax rate'}.</li>)}</ul>
      <details className="mt-3 text-xs"><summary className="cursor-pointer">SEC source fields</summary><div className="mt-3 max-h-64 space-y-3 overflow-y-auto break-words">{dcf.history.map(row => <div key={row.fiscal_year}><strong>FY{row.fiscal_year}</strong>{Object.entries(row.sources).map(([key, source]) => <p key={key}>{key.replaceAll('_', ' ')}: {source.concept ?? source.source} · {source.period_end} · {source.accession_number ?? 'Accession unavailable'}</p>)}</div>)}</div></details>
    </details>
    <details className="valuation-disclosure"><summary>DCF limitations and assumptions ({dcf.warnings.length})</summary><ul className="mt-3 space-y-2 text-xs leading-relaxed text-on-surface-variant">{dcf.warnings.map(note => <li key={note}>{note}</li>)}</ul></details>
  </div>;
}

export function DcfSensitivity({ dcf }: { dcf: DcfAvailable }) {
  const grid = dcf.sensitivity;
  if (!grid) return null;
  return <div className="overflow-x-auto"><table className="w-full text-center text-xs"><caption className="mb-3 text-left text-on-surface-variant">Value per share · WACC (rows) × terminal growth (columns). A dash means WACC does not exceed growth.</caption><thead><tr><th className="p-2">WACC / growth</th>{grid.terminal_growth_rates.map(g => <th className="p-2" key={g}>{formatPct(g, 1)}</th>)}</tr></thead><tbody>{grid.discount_rates.map((r, i) => <tr className="border-t border-outline-variant" key={r}><th className="p-2">{formatPct(r, 2)}</th>{grid.value_per_share[i].map((v, j) => <td className={`p-2 font-mono ${Math.abs(r - dcf.discount_rate) < 1e-6 && Math.abs(grid.terminal_growth_rates[j] - dcf.terminal_growth_rate) < 1e-6 ? 'bg-primary/10 font-semibold' : ''}`} key={j}>{formatPrice(v)}</td>)}</tr>)}</tbody></table></div>;
}
