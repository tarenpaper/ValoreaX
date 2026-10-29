import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../../api/client";
import type { DrugAsset, DcfAssumptions, ValuationResponse } from "./types";
import { useSegmentIndicator } from "../../components/segmented";
import { formatCompactUSD, formatNumber, formatPct } from "../../format";
import { ErrorNote, Icon, Spinner } from "../../components/ui";
import ValuationOverview from "./ValuationOverview";
import DrugValueChart from "./DrugValueChart";
import DcfDetails, { DcfAssumptionForm, DcfSensitivity } from "./DcfDetails";
import ResidualIncomeDetails, { ResidualIncomeSensitivity } from "./ResidualIncomeDetails";
import { syncForValuation } from "./valuationSync";
import { AssetCard, Unvalued } from "./DrugCards";
import Sensitivity from "./Sensitivity";
import "./valuation.css";

/**
 * Drug rNPV with a whole-company DCF fallback when drug coverage cannot support an
 * equity estimate. DCF cash flows and terminal value are kept separate from drug values.
 *
 * The panel builds itself: it syncs the drug models from the latest 10-K on load, so the
 * user never enters data. Everything the filing supplied stays editable, and an edit is
 * kept apart from the extracted value so a newer filing never erases it.
 */

const DEFAULT_DISCOUNT_RATE = 0.1;

/** A short drug list takes its own height; only a long one scrolls inside the panel. */
const SCROLL_AFTER = 8;

export default function ValuationPanel({
  ticker,
  className = "",
  onChange,
  onValuation,
}: {
  ticker: string;
  className?: string;
  /** Fires when the models change, so research can re-read the same valuation. */
  onChange?: (discountRate: number, dcfAssumptions: DcfAssumptions) => void;
  /** Told of each valuation shown, so a summary elsewhere matches this panel. */
  onValuation?: (result: ValuationResponse) => void;
}) {
  const [result, setResult] = useState<ValuationResponse | null>(null);
  const [drugs, setDrugs] = useState<DrugAsset[]>([]);
  const [automatic, setAutomatic] = useState(true);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onValuationRef = useRef(onValuation);
  onValuationRef.current = onValuation;
  const [discountRate, setDiscountRate] = useState(DEFAULT_DISCOUNT_RATE);
  const [status, setStatus] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncProblem, setSyncProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [section, setSection] = useState<"model" | "drugs" | "assumptions">("model");
  const [dcfAssumptions, setDcfAssumptions] = useState<DcfAssumptions>({});
  const dcfOptionsRef = useRef<DcfAssumptions>({});
  // The ranked list reads at any size; a donut of one dominant drug says little, so it is opt-in.
  const [breakdownView, setBreakdownView] = useState<"chart" | "list">("list");
  const viewSwitch = useSegmentIndicator<HTMLDivElement>(`${!!result}-${section}`);
  const breakdownSwitch = useSegmentIndicator<HTMLDivElement>(`${!!result}-${section}-${breakdownView}`);
  const [kind, setKind] = useState("all");
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestVersion = useRef(0);

  const value = useCallback(
    async (rate: number | null, includeSensitivity = false) => {
      const version = ++requestVersion.current;
      const dcfOptions = { ...dcfOptionsRef.current };
      const [valuation, listing] = await Promise.all([
        api.valuation(ticker, { discount_rate: rate, include_sensitivity: includeSensitivity, ...dcfOptions }),
        api.drugs(ticker),
      ]);
      if (version !== requestVersion.current) return;
      setAutomatic(rate === null);
      setDiscountRate(valuation.discount_rate);
      if (!includeSensitivity) onChangeRef.current?.(valuation.discount_rate, dcfOptions);
      setResult(valuation);
      onValuationRef.current?.(valuation);
      setDrugs(listing.drugs);
    },
    [ticker],
  );

  // Build the models from the filing, then value them. The sync is cheap after the first
  // run: the backend skips it until the company files a new 10-K.
  useEffect(() => {
    let active = true;
    setResult(null);
    setDrugs([]);
    setError(null);
    setSyncProblem(null);
    setOpen(null);
    setKind("all");
    setSection("model");
    setDcfAssumptions({});
    dcfOptionsRef.current = {};
    setBreakdownView("list");
    setStatus("Reading the latest 10-K…");
    (async () => {
      try {
        const sync = await syncForValuation(ticker);
        if (!active) return;
        setWarnings(sync.warnings);
        setSyncProblem(sync.problem);
        setStatus("Calculating valuation…");
        await value(null);
      } catch (e) {
        if (active) setError(errorMessage(e));
      } finally {
        if (active) setStatus(null);
      }
    })();
    return () => {
      active = false;
      requestVersion.current += 1;
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
    // The discount rate re-values through `revalue`, not by rebuilding the models.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticker]);

  useEffect(() => () => { if (debounceRef.current) clearTimeout(debounceRef.current); }, []);

  const revalue = (rate: number) => {
    const bounds = result?.discount_rate_bounds;
    if (!bounds || !Number.isFinite(rate) || rate < bounds.min || rate > bounds.max) return;
    setError(null);
    setAutomatic(false);
    setDiscountRate(rate);
    setBusy(true);
    requestVersion.current += 1;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      setBusy(true);
      try {
        await value(rate);
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setBusy(false);
      }
    }, 400);
  };

  const edit = async (
    id: number,
    payload: Parameters<typeof api.updateDrug>[1],
  ) => {
    setBusy(true);
    setError(null);
    try {
      await api.updateDrug(id, payload);
      await value(automatic ? null : discountRate);
    } catch (e) {
      setError(errorMessage(e));
      throw e;
    } finally {
      setBusy(false);
    }
  };

  const total = result?.asset_value ?? 0;
  const dcf = result?.valuation_method === "dcf" ? result.dcf : null;
  const ri = result?.valuation_method === "residual_income" ? result.residual_income : null;
  // Residual income discounts at the cost of equity; the rate control edits that instead of WACC.
  const equityRate = result?.classification?.method === "residual_income";
  const sortedAssets = [...(result?.assets ?? [])].sort((a, b) => (b.rnpv ?? 0) - (a.rnpv ?? 0));
  const visibleAssets = sortedAssets.filter(asset => kind === "all" || asset.kind === kind);
  const maxAsset = Math.max(1, ...sortedAssets.map(asset => Math.abs(asset.rnpv ?? 0)));

  async function restoreAutomatic() {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setBusy(true); setError(null);
    try { await value(null); }
    catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  async function applyDcf(assumptions: DcfAssumptions) {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    dcfOptionsRef.current = assumptions;
    setDcfAssumptions(assumptions);
    setBusy(true); setError(null);
    try { await value(automatic ? null : discountRate); }
    catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  return (
    <section className={`terminal-panel valuation-panel min-w-0 overflow-hidden border border-outline-variant/50 ${className}`} aria-label="Company valuation" data-vt="valuation">
      <header className="flex flex-wrap items-start justify-between gap-3 px-5 pt-6 sm:px-6">
        <div className="min-w-0">
          <h2 className="font-headline-panel text-headline-panel text-on-surface">{dcf ? "Discounted cash-flow valuation" : equityRate ? "Residual income valuation" : "Sum-of-the-parts valuation"}</h2>
          <p className="mt-1 text-xs leading-relaxed text-on-surface-variant">{dcf ? "The whole operating business, valued from its reported cash flows." : equityRate ? "Book equity plus the earnings it makes above its cost." : "Each drug’s future cash flows, brought together."}</p>
        </div>
        {/* The chip only appears while the model is changing; at rest the heading names the method. */}
        <span role="status" aria-live="polite" className={busy || status ? "flex items-center gap-1.5 rounded-full bg-surface-container px-3 py-1.5 text-xs text-on-surface-variant" : "sr-only"}>
          {(busy || status) && <Icon name="sync" size="xs" className="animate-spin" />}
          {busy ? "Updating…" : status ? "Building model…" : ""}
        </span>
      </header>
      <div className="panel-body min-w-0 space-y-5 p-5 sm:p-6">
        {error && <ErrorNote message={error} />}
        {syncProblem && <p role="status" className="rounded-xl bg-caution/10 p-3 text-xs leading-relaxed text-caution">The latest 10-K could not be processed ({syncProblem}). The valuation uses the most recently stored drug models.</p>}
        {status && !result && <div className="rounded-2xl bg-surface-container-low p-6"><Spinner label={status} /></div>}
        {result && <>
          <ValuationOverview result={result} />
          <div ref={viewSwitch.group} className="valuation-view-switch" role="group" aria-label="Valuation view">
            <span ref={viewSwitch.indicator} className="seg-indicator seg-pill" aria-hidden="true" />
            <button type="button" aria-pressed={section === "model"} onClick={() => setSection("model")}>{dcf ? "Cash-flow projection" : ri ? "Return on equity" : "Drug breakdown"} {!dcf && !ri && <span>{result.assets.length}</span>}</button>
            {(dcf || (ri && result.assets.length > 0)) && <button type="button" aria-pressed={section === "drugs"} onClick={() => setSection("drugs")}>Drug references <span>{result.assets.length}</span></button>}
            <button type="button" aria-pressed={section === "assumptions"} onClick={() => setSection("assumptions")}>Assumptions <span className="font-mono">{formatPct(discountRate, 2)}</span></button>
          </div>
          {section === "model" && dcf && <DcfDetails dcf={dcf} driver={result.dcf?.growth_driver} />}
          {section === "model" && ri && <ResidualIncomeDetails ri={ri} />}
          {(section === "drugs" || (section === "model" && !dcf && !ri)) && <div className="space-y-4">
            {(dcf || ri) && <p className="rounded-xl bg-surface-container-low p-3 text-xs text-on-surface-variant">These partial drug estimates are reference information. They are not added to the {dcf ? "DCF" : "residual income value"} or used to infer company concentration.</p>}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div ref={breakdownSwitch.group} className="valuation-breakdown-switch" role="group" aria-label="Drug value display">
                <span ref={breakdownSwitch.indicator} className="seg-indicator seg-pill" aria-hidden="true" />
                <button type="button" aria-pressed={breakdownView === "list"} onClick={() => setBreakdownView("list")}><Icon name="view_list" size="xs" /> List</button>
                <button type="button" aria-pressed={breakdownView === "chart"} onClick={() => setBreakdownView("chart")}><Icon name="donut_large" size="xs" /> Chart</button>
              </div>
              <label className="flex items-center gap-2 text-xs text-on-surface-variant">Show
                <select aria-label="Filter drug contributions" value={kind} onChange={event => setKind(event.target.value)} className="rounded-lg border border-outline-variant bg-surface px-2 py-2 text-on-surface focus-visible:outline-primary">
                  <option value="all">All drugs</option><option value="marketed">Marketed</option><option value="pipeline">Pipeline</option><option value="royalty">Royalties</option>
                </select>
              </label>
            </div>
            {visibleAssets.length > 0 && breakdownView === "chart" && <DrugValueChart key={ticker} assets={visibleAssets} filtered={kind !== "all"} onInspect={asset => {
              setOpen(asset.name);
              setBreakdownView("list");
            }} />}
            {visibleAssets.length > 0 && breakdownView === "list" ? <div className={`valuation-asset-list ${visibleAssets.length > SCROLL_AFTER ? "is-long" : ""}`} {...(visibleAssets.length > SCROLL_AFTER ? { tabIndex: 0, role: "region", "aria-label": "Drug value contributions, scroll for more drugs" } : {})}>
              {visibleAssets.map(asset => <AssetCard key={asset.provenance?.id ?? asset.name} asset={asset}
                share={total > 0 ? (asset.rnpv ?? 0) / total : null} maxAsset={maxAsset}
                drug={drugs.find(drug => drug.id === asset.provenance?.id) ?? null}
                open={open === asset.name} busy={busy}
                onToggle={() => setOpen(open === asset.name ? null : asset.name)} onEdit={edit} />)}
            </div> : visibleAssets.length === 0 ? <div className="rounded-2xl border border-dashed border-outline-variant p-6 text-center text-sm text-on-surface-variant">
              {result.assets.length ? "No drugs in this category. Choose another filter." : "No drugs have enough inputs to be valued yet. Review the missing inputs below."}
            </div> : null}
            {breakdownView === "list" && sortedAssets.some(asset => (asset.rnpv ?? 0) < 0) && <p className="text-xs text-on-surface-variant">Bars compare absolute drug values. Negative values reduce the total.</p>}
            <Unvalued assets={result.unvalued} drugs={drugs} busy={busy} onEdit={edit} />
            {result.excluded.length > 0 && <details className="valuation-disclosure">
              <summary>{result.excluded.length} excluded drug{result.excluded.length === 1 ? "" : "s"}</summary>
              <p className="mt-3 text-xs text-on-surface-variant">These drugs do not contribute to the current total.</p>
              <ul className="mt-3 space-y-2">{result.excluded.map(name => {
                const drug = drugs.find(drug => drug.name === name && !drug.included);
                return <li key={name} className="flex items-center justify-between gap-3 text-sm"><span>{name}</span>{drug && <button type="button" disabled={busy} onClick={() => { void edit(drug.id, { included: true }).catch(() => {}); }} className="valuation-text-button">Include in model</button>}</li>;
              })}</ul>
            </details>}
          </div>}
          {section === "assumptions" && <div className="space-y-5">
            {result.dcf && <DcfAssumptionForm key={ticker} dcf={result.dcf} assumptions={dcfAssumptions} busy={busy || !!status} onApply={applyDcf} />}
            <div className="valuation-assumptions rounded-2xl border border-outline-variant p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div><h3 className="text-sm font-semibold">{equityRate ? "Discounting excess returns" : "Discounting future cash flows"}</h3><p className="mt-1 max-w-lg text-xs leading-relaxed text-on-surface-variant">{equityRate ? "Earnings above book belong to shareholders, so they are discounted at the estimated cost of equity, not WACC. Explore your own rate." : "Use the company’s estimated weighted average cost of capital (WACC), or explore your own rate."}</p></div>
                <label className="text-xs text-on-surface-variant">{equityRate ? "Cost of equity (%)" : "Discount rate (%)"}<input type="number" step={0.5} min={result.discount_rate_bounds.min * 100} max={result.discount_rate_bounds.max * 100} disabled={!!status} value={+(discountRate * 100).toFixed(1)} onChange={event => revalue(Number(event.target.value) / 100)} className="mt-1 block w-24 rounded-xl border border-outline-variant bg-background px-3 py-2 font-mono text-sm text-on-surface focus-visible:outline-primary" /></label>
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-container-low p-3 text-xs">
                <span>{equityRate ? "Estimated cost of equity" : result.wacc.status === "fallback" ? "Fallback rate" : "Estimated company WACC"}: <strong>{formatPct(equityRate ? result.wacc.cost_of_equity : result.wacc.rate, 2)}</strong></span>
                {!automatic ? <button type="button" disabled={busy} className="valuation-text-button" onClick={restoreAutomatic}>{equityRate ? "Use automatic cost of equity" : "Use automatic WACC"}</button> : <span className="text-primary">Automatic rate applied</span>}
              </div>
              <details className="mt-4 text-xs text-on-surface-variant"><summary className="cursor-pointer font-medium text-on-surface">How WACC is calculated</summary>
                <p className="mt-3 leading-relaxed">WACC = equity weight × cost of equity + debt weight × cost of debt × (1 − tax rate).</p>
                <dl className="valuation-wacc-grid mt-4">
                  <WaccFact label="Risk-free rate" value={formatPct(result.wacc.risk_free_rate, 2)} note={`${result.wacc.risk_free_source}${result.wacc.risk_free_as_of ? ` · ${result.wacc.risk_free_as_of}` : ""}`} />
                  <WaccFact label="Beta" value={result.wacc.beta.toFixed(2)} note={`${result.wacc.beta_source} · ${formatNumber(result.wacc.beta_observations)} returns`} />
                  <WaccFact label="Equity risk premium" value={formatPct(result.wacc.equity_risk_premium, 1)} note="Assumed" />
                  <WaccFact label="Cost of equity" value={formatPct(result.wacc.cost_of_equity, 2)} />
                  <WaccFact label="Cost of debt" value={formatPct(result.wacc.cost_of_debt, 2)} note={result.wacc.debt_source} />
                  <WaccFact label="Tax shield rate" value={formatPct(result.wacc.tax_rate, 0)} />
                  <WaccFact label="Equity / debt weights" value={result.wacc.equity_weight == null || result.wacc.debt_weight == null ? "Unavailable" : `${formatPct(result.wacc.equity_weight, 1)} / ${formatPct(result.wacc.debt_weight, 1)}`} />
                  <WaccFact label="Market equity / book debt" value={`${formatCompactUSD(result.wacc.market_equity)} / ${formatCompactUSD(result.wacc.book_debt)}`} />
                </dl>
                <p className="mt-3">Financial year: {result.wacc.fiscal_year ?? "Unavailable"} · Price date: {result.wacc.price_as_of ?? "Unavailable"}</p>
              </details>
              {result.wacc.warnings.length > 0 && <ul className="mt-4 space-y-2 border-t border-outline-variant pt-3 text-xs leading-relaxed text-caution">{result.wacc.warnings.map((note, i) => <li key={i}>{note}</li>)}</ul>}
            </div>
            <div className="rounded-2xl border border-outline-variant p-4 sm:p-5">
              <div className="mb-4"><h3 className="text-sm font-semibold">Explore different outcomes</h3><p className="mt-1 text-xs leading-relaxed text-on-surface-variant">{dcf ? "See how value per share changes with WACC and terminal growth." : ri ? "See how value per share changes with the cost of equity and growth." : "See how value per share changes when discount rates and drug sales change together."}</p></div>
              {!result.sensitivity && !dcf?.sensitivity && !ri?.sensitivity ? <button type="button" disabled={busy || !!status || result.equity_value == null} className="valuation-primary-button" onClick={async () => {
                setBusy(true); setError(null);
                try { await value(automatic ? null : discountRate, true); }
                catch (e) { setError(errorMessage(e)); }
                finally { setBusy(false); }
              }}><Icon name="grid_on" size="xs" />{busy ? "Calculating…" : "Calculate sensitivity"}</button> : dcf ? <DcfSensitivity dcf={dcf} /> : ri ? <ResidualIncomeSensitivity ri={ri} /> : result.sensitivity && <Sensitivity grid={result.sensitivity} rate={discountRate} />}
            </div>
            <details className="valuation-disclosure"><summary>Valuation methodology</summary><p className="mt-3 text-xs leading-relaxed text-on-surface-variant">{result.method} {!dcf && !equityRate && "Clinical risk sits in each drug’s probability, so the discount rate must not also carry a clinical risk premium."}</p></details>
          </div>}
          {(result.note || warnings.length > 0) && <details className="valuation-disclosure">
            <summary>Data coverage & model notes <span className="text-caution">({warnings.length + (result.note ? 1 : 0)})</span></summary>
            <div className="mt-3 space-y-2 text-xs leading-relaxed text-on-surface-variant">{result.note && <p>{result.note}</p>}{warnings.map(warning => <p key={warning} className="text-caution">{warning}</p>)}</div>
          </details>}
          <p className="border-t border-outline-variant pt-4 text-[11px] leading-relaxed text-on-surface-variant">Model estimates depend on disclosed data and assumptions. {dcf ? "DCF includes a terminal value and is sensitive to long-term growth and reinvestment." : equityRate ? "Residual income holds return on equity at its normalized level indefinitely and is sensitive to the cost of equity and growth." : "Drug cash flows end with exclusivity; no terminal value is added to drug rNPV."}</p>
        </>}
      </div>
    </section>
  );
}

function WaccFact({ label, value, note }: { label: string; value: string; note?: string }) {
  return <div><dt className="text-on-surface-variant">{label}</dt><dd className="mt-1 font-mono text-sm text-on-surface">{value}</dd>{note && <dd className="mt-1 text-[11px] leading-relaxed">{note}</dd>}</div>;
}
