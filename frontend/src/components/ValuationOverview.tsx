import { useEffect, useRef, useState } from "react";
import type { ValuationResponse } from "../types";
import { formatCompactUSD, formatNumber, formatPct, formatPrice, formatUSD } from "../format";
import { CatalystTreeCard, FinancingNote } from "./ClinicalOutcomes";

/**
 * How much the per-share value moved on the last re-valuation, shown for a moment and then
 * cleared. A new company starts fresh rather than reporting the jump between companies.
 */
function useValueChange(value: number | null, company: string) {
  const previous = useRef<{ company: string; value: number | null } | null>(null);
  const [change, setChange] = useState<number | null>(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = { company, value };
    if (!before || before.company !== company || before.value == null || value == null || Math.abs(value - before.value) < 0.005) return;
    setChange(value - before.value);
    const timer = window.setTimeout(() => setChange(null), 2600);
    return () => window.clearTimeout(timer);
  }, [value, company]);
  return change;
}

/** Keep the modeled estimate separate from the observed market price. */
export default function ValuationOverview({ result }: { result: ValuationResponse }) {
  const continuing = result.continuing_value?.value ?? 0;
  const change = useValueChange(result.value_per_share, result.company?.ticker ?? "");
  const coverage = result.coverage;
  const dcf = result.valuation_method === "dcf" && result.dcf?.status === "available" ? result.dcf : null;
  const ri = result.valuation_method === "residual_income" && result.residual_income?.status === "available" ? result.residual_income : null;
  const classification = result.classification;
  // A device, tools or services company is valued on DCF by design, not as a fallback.
  const dcfByDesign = classification?.method === "dcf";
  // Managed care is valued on residual income; neither drugs nor a cash-flow DCF stand in.
  const riByDesign = classification?.method === "residual_income";
  const byDesign = dcfByDesign || riByDesign;
  const financed = !dcf && result.financing?.status === "available" ? result.financing : null;
  const incomplete = !dcf && coverage?.company_value_allowed === false;
  const multiple = dcf || ri ? result.price_to_value : result.price_to_sotp;
  const gap = dcf || ri ? null : result.comparables_value ?? null;
  const parts = ri ? [
    { label: "Book equity", note: `FY${ri.fiscal_year} common shareholders’ equity`, amount: ri.book_value },
    { label: "Excess returns", note: `${formatPct(ri.normalized_roe, 1)} return on equity against a ${formatPct(ri.cost_of_equity, 1)} cost`, amount: ri.excess_return_value },
  ] : dcf ? [
    { label: "Five-year cash flows", note: "Discounted free cash flow to the firm", amount: dcf.forecast_present_value },
    { label: "Terminal value", note: `${formatPct(dcf.terminal_value_share, 0)} of enterprise value`, amount: dcf.terminal_present_value },
    { label: result.net_cash < 0 ? "Net debt" : "Net cash", note: "Reported liquidity less debt", amount: result.net_cash },
  ] : [
    { label: "Drug value", note: "Risk-adjusted cash flows", amount: result.asset_value },
    ...(continuing !== 0 ? [{ label: "Additional pipeline estimate", note: "Based on an industry analog", amount: continuing }] : []),
    ...(gap ? [{ label: "Revenue valued on comparables", note: `${formatCompactUSD(gap.revenue)} of sales at ${gap.multiple.toFixed(2)}× · median of ${gap.comparables.length} own product${gap.comparables.length === 1 ? "" : "s"}`, amount: gap.value }] : []),
    { label: "Corporate overhead", note: "Present value of company costs", amount: result.overhead_present_value == null ? null : -result.overhead_present_value },
    { label: result.net_cash < 0 ? "Net debt" : "Net cash", note: "Cash less debt", amount: result.net_cash },
  ];
  const scale = Math.max(1, ...parts.map(part => Math.abs(part.amount ?? 0)));
  return <div className="space-y-4">
    <div className="valuation-summary">
      <div className="valuation-estimate">
        <p className="valuation-eyebrow">{dcf ? "DCF value per share" : ri ? "Residual income value per share" : financed ? "Value per share after financing" : incomplete || byDesign ? "Company valuation unavailable" : "Modeled value per share"}</p>
        <p className="mt-2 flex flex-wrap items-baseline gap-x-3 font-mono text-3xl font-semibold tracking-tight text-on-surface">{formatPrice(result.value_per_share)}
          <span aria-live="polite" className="text-sm font-medium">{change != null && <span key={change} className={`valuation-change ${change > 0 ? "text-primary" : "text-error"}`}>{change > 0 ? "+" : "−"}{formatPrice(Math.abs(change))} a share</span>}</span>
        </p>
        <p className="mt-2 text-xs leading-relaxed text-on-surface-variant">{dcf ? "Whole-company cash flows and terminal value, adjusted for net cash or debt." : ri ? "Book equity plus the present value of earnings above the cost of equity." : dcfByDesign ? "The whole-company DCF this subgroup uses cannot be calculated from the filing." : riByDesign ? "The residual income model this subgroup uses cannot be calculated from the filing." : incomplete ? "The included drugs do not support a whole-company estimate." : result.equity_value == null ? "Insufficient drug inputs to calculate a company value." : result.value_per_share == null ? "Shares outstanding are needed to calculate a per-share value." : financed ? "Sum of the parts, after overhead, net cash and the equity raise the runway needs." : "Sum of the parts, after overhead and net cash."}</p>
      </div>
      <div className="valuation-market">
        <div><p className="valuation-eyebrow">Latest close</p><p className="mt-2 font-mono text-xl font-medium">{formatPrice(result.current_price)}</p><p className="mt-1 text-[11px] text-on-surface-variant">{result.current_price == null ? "Price unavailable" : result.price_as_of ?? "Date unavailable"}{result.price_source === "mock" && " (Sample data)"}</p></div>
        <div className="valuation-multiple"><p className="valuation-eyebrow">{dcf ? "Price to DCF" : ri ? "Price to value" : "Price to SOTP"}</p><p className="mt-2 font-mono text-xl font-medium">{multiple == null ? "N/A" : `${multiple.toFixed(2)}×`}</p><p className="mt-1 text-[11px] leading-relaxed text-on-surface-variant">{multiple == null ? "Requires a price and positive modeled value." : multiple < 1 ? "Price is below the modeled value." : multiple > 1 ? "Price is above the modeled value." : "Price matches the modeled value."}</p></div>
      </div>
    </div>
    {financed && <FinancingNote financing={financed} />}
    {!dcf && result.catalyst_tree && <CatalystTreeCard tree={result.catalyst_tree} />}
    {classification && <p className="text-xs leading-relaxed text-on-surface-variant" aria-label="Valuation subgroup"><strong className="font-semibold text-on-surface">{classification.label}</strong>{classification.basis === "override" && " (set by you)"}. {classification.reason} {classification.method_rationale}</p>}
    {dcf && !dcfByDesign && <p className="rounded-xl bg-surface-container-low p-4 text-xs leading-relaxed text-on-surface-variant">Using DCF because the drug model cannot support a company estimate. This values the consolidated operating business. Drug rNPV and pipeline estimates are kept separate and are not added.</p>}
    {result.residual_income?.status === "unavailable" && <p className="rounded-xl bg-caution/10 p-4 text-xs leading-relaxed text-caution">Residual income unavailable, and neither drug rNPV nor a cash-flow DCF is used in its place: {result.residual_income.reason}</p>}
    {result.dcf?.status === "unavailable" && <p className="rounded-xl bg-caution/10 p-4 text-xs leading-relaxed text-caution">{dcfByDesign ? "DCF unavailable, and drug rNPV is not used in its place" : "DCF also unavailable"}: {result.dcf.reason}</p>}
    {/* Coverage changes the answer only when it is incomplete; otherwise it is supporting detail. */}
    {coverage && !dcf && !byDesign && incomplete && <div className="rounded-xl border border-caution/30 bg-caution/5 p-4" aria-label="Valuation coverage">
      <h3 className="text-sm font-semibold">Incomplete business coverage{coverage.fiscal_year != null && ` · FY${coverage.fiscal_year}`}</h3>
      <p className="mt-2 text-xs leading-relaxed text-on-surface-variant">{coverage.note}</p>
      {coverage.reported_revenue != null && coverage.reported_revenue > 0 && <dl className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
        <div><dt className="text-on-surface-variant">Company revenue</dt><dd className="mt-1 font-mono" title={formatUSD(coverage.reported_revenue)}>{formatCompactUSD(coverage.reported_revenue)}</dd></div>
        <div><dt className="text-on-surface-variant">Covered by included assets</dt><dd className="mt-1 font-mono" title={formatUSD(coverage.modeled_revenue)}>{formatCompactUSD(coverage.modeled_revenue)} · {formatPct(coverage.revenue_fraction, 1)}</dd></div>
        <div><dt className="text-on-surface-variant">{gap ? "Valued on comparables" : "Revenue outside this model"}</dt><dd className="mt-1 font-mono" title={formatUSD(coverage.unmodeled_revenue)}>{formatCompactUSD(coverage.unmodeled_revenue)}</dd></div>
      </dl>}
      {incomplete && <p className="mt-3 text-xs leading-relaxed text-on-surface-variant">A company estimate requires at least {formatPct(coverage.minimum_revenue_fraction, 0)} revenue coverage from the same fiscal year. Diagnostic, device and nutrition businesses need their own operating-business valuation. Missing business value is unknown, not zero.</p>}
      {coverage.omitted.length > 0 && <details className="mt-3 text-xs"><summary className="cursor-pointer">Revenue not included in coverage ({coverage.omitted.length})</summary><ul className="mt-2 max-h-40 space-y-2 overflow-y-auto">{coverage.omitted.map((item, index) => <li key={`${item.name}-${index}`}><strong>{item.name}</strong>: {item.reason}</li>)}</ul></details>}
    </div>}
    {coverage && !dcf && !byDesign && !incomplete && <details className="valuation-disclosure" aria-label="Valuation coverage">
      <summary>Revenue coverage{coverage.revenue_fraction != null && ` ${formatPct(coverage.revenue_fraction, 1)}`}{gap && " · gap filled on comparables"}{coverage.fiscal_year != null && ` · FY${coverage.fiscal_year}`}</summary>
      <p className="mt-2 text-xs leading-relaxed text-on-surface-variant">{coverage.note}</p>
      {coverage.reported_revenue != null && coverage.reported_revenue > 0 && <dl className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
        <div><dt className="text-on-surface-variant">Company revenue</dt><dd className="mt-1 font-mono" title={formatUSD(coverage.reported_revenue)}>{formatCompactUSD(coverage.reported_revenue)}</dd></div>
        <div><dt className="text-on-surface-variant">Covered by included assets</dt><dd className="mt-1 font-mono" title={formatUSD(coverage.modeled_revenue)}>{formatCompactUSD(coverage.modeled_revenue)} · {formatPct(coverage.revenue_fraction, 1)}</dd></div>
        <div><dt className="text-on-surface-variant">{gap ? "Valued on comparables" : "Revenue outside this model"}</dt><dd className="mt-1 font-mono" title={formatUSD(coverage.unmodeled_revenue)}>{formatCompactUSD(coverage.unmodeled_revenue)}</dd></div>
      </dl>}
      {incomplete && <p className="mt-3 text-xs leading-relaxed text-on-surface-variant">A company estimate requires at least {formatPct(coverage.minimum_revenue_fraction, 0)} revenue coverage from the same fiscal year. Diagnostic, device and nutrition businesses need their own operating-business valuation. Missing business value is unknown, not zero.</p>}
      {coverage.omitted.length > 0 && <details className="mt-3 text-xs"><summary className="cursor-pointer">Revenue not included in coverage ({coverage.omitted.length})</summary><ul className="mt-2 max-h-40 space-y-2 overflow-y-auto">{coverage.omitted.map((item, index) => <li key={`${item.name}-${index}`}><strong>{item.name}</strong>: {item.reason}</li>)}</ul></details>}
    </details>}
    {incomplete ? <div className="rounded-xl bg-surface-container-low p-4 text-xs leading-relaxed text-on-surface-variant">
      {result.asset_value != null && <p className="mb-2">Included drug value: <strong className="font-mono text-on-surface">{formatCompactUSD(result.asset_value)}</strong></p>}
      Individual drug estimates remain available below. Company overhead, equity value and price comparisons are withheld until business coverage is sufficient.
    </div> : <div className="valuation-bridge">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2"><h3 className="text-sm font-semibold">How the total is built</h3><span className="text-[11px] text-on-surface-variant">Company value (USD)</span></div>
      <dl className="space-y-3">{parts.map(part => <div key={part.label} className="valuation-bridge-row">
        <dt><span className="block text-xs font-medium">{part.label}</span><span className="mt-1 block text-[11px] text-on-surface-variant">{part.note}</span></dt>
        <dd className="valuation-bridge-bar" aria-hidden="true"><span className={part.amount != null && part.amount < 0 ? "bg-caution" : part.label === "Additional pipeline estimate" ? "bg-secondary" : "bg-primary"} style={{ transform: `scaleX(${Math.abs(part.amount ?? 0) / scale})` }} /></dd>
        <dd className="text-right font-mono text-xs" title={formatUSD(part.amount)}>{part.amount == null ? "—" : `${part.amount > 0 ? "+" : part.amount < 0 ? "−" : ""}${formatCompactUSD(Math.abs(part.amount))}`}</dd>
      </div>)}</dl>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-outline-variant pt-4"><span className="text-sm font-semibold">Total equity value</span><span className="font-mono text-lg font-semibold" title={formatUSD(result.equity_value)}>{formatCompactUSD(result.equity_value)}</span></div>
      {result.shares_outstanding != null && <p className="mt-2 text-xs text-on-surface-variant">Divided by {formatNumber(result.shares_outstanding)} shares outstanding{result.discount_rate ? ` · ${formatPct(result.discount_rate, 2)} discount rate` : ""}.</p>}
      {!dcf && result.continuing_value?.note && continuing !== 0 && <p className="mt-3 rounded-lg bg-caution/10 p-3 text-xs leading-relaxed text-caution">{result.continuing_value.note}</p>}
    </div>}
  </div>;
}
