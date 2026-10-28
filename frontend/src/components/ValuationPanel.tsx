import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api/client";
import type {
  DrugAsset,
  DcfAssumptions,
  Provenance,
  ValuationResponse,
  ValuedAsset,
} from "../types";
import { useSegmentIndicator } from "./segmented";
import { formatCompactUSD, formatNumber, formatPct, formatPrice, formatUSD } from "../format";
import { Badge, ErrorNote, Icon, Spinner } from "./ui";
import ValuationOverview from "./ValuationOverview";
import DrugValueChart from "./DrugValueChart";
import GroupedNumberInput from "./GroupedNumberInput";
import DcfDetails, { DcfAssumptionForm, DcfSensitivity } from "./DcfDetails";
import ResidualIncomeDetails, { ResidualIncomeSensitivity } from "./ResidualIncomeDetails";
import { syncForValuation } from "./valuationSync";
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

const KIND_STYLE: Record<string, string> = {
  marketed: "text-primary border-primary/30 bg-primary/10",
  pipeline:
    "text-secondary border-secondary-container/50 bg-secondary-container/20",
  royalty: "text-caution border-caution/40 bg-caution/10",
};

/** How each modelled number was arrived at. Nothing derived may read as reported. */
const PROVENANCE_LABEL: Record<Provenance, string> = {
  sec: "Reported in XBRL",
  sec_quoted: "Quoted from the filing text",
  derived: "Derived from the company's own figures",
  benchmark: "Published industry benchmark",
  override: "Your edit",
};
const PROVENANCE_STYLE: Record<Provenance, string> = {
  sec: "text-primary border-primary/30 bg-primary/10",
  sec_quoted: "text-primary border-primary/30 bg-primary/10",
  derived:
    "text-secondary border-secondary-container/50 bg-secondary-container/20",
  benchmark: "text-caution border-caution/40 bg-caution/10",
  override: "text-on-surface border-outline bg-surface-container",
};

/** Editable inputs, shown in the drawer. Ratios are edited as whole percentages. */
const OVERRIDE_FIELDS = [
  { key: "base_revenue", label: "Current sales", kind: "usd" },
  { key: "peak_sales", label: "Peak sales", kind: "usd" },
  { key: "probability", label: "Chance of reaching market", kind: "pct" },
  { key: "loe_year", label: "Exclusivity ends", kind: "year" },
  { key: "launch_year", label: "Launch year", kind: "year" },
  { key: "years_to_peak", label: "Years to peak", kind: "int" },
] as const;

const phaseLabel = (phase: string | null) =>
  phase ? phase.replace(/_/g, " ") : "—";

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
        if (active) setError(e instanceof ApiError ? e.message : String(e));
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
    if (!Number.isFinite(rate) || rate < 0.01 || rate > 0.5) return;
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
        setError(e instanceof ApiError ? e.message : String(e));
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
      setError(e instanceof ApiError ? e.message : String(e));
      throw e;
    } finally {
      setBusy(false);
    }
  };

  const total = result?.asset_value ?? 0;
  const dcf = result?.valuation_method === "dcf" && result.dcf?.status === "available" ? result.dcf : null;
  const ri = result?.valuation_method === "residual_income" && result.residual_income?.status === "available" ? result.residual_income : null;
  // Residual income discounts at the cost of equity; the rate control edits that instead of WACC.
  const equityRate = result?.classification?.method === "residual_income";
  const sortedAssets = [...(result?.assets ?? [])].sort((a, b) => (b.rnpv ?? 0) - (a.rnpv ?? 0));
  const visibleAssets = sortedAssets.filter(asset => kind === "all" || asset.kind === kind);
  const maxAsset = Math.max(1, ...sortedAssets.map(asset => Math.abs(asset.rnpv ?? 0)));

  async function restoreAutomatic() {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setBusy(true); setError(null);
    try { await value(null); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  async function applyDcf(assumptions: DcfAssumptions) {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    dcfOptionsRef.current = assumptions;
    setDcfAssumptions(assumptions);
    setBusy(true); setError(null);
    try { await value(automatic ? null : discountRate); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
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
                <label className="text-xs text-on-surface-variant">{equityRate ? "Cost of equity (%)" : "Discount rate (%)"}<input type="number" step={0.5} min={1} max={50} disabled={!!status} value={+(discountRate * 100).toFixed(1)} onChange={event => revalue(Number(event.target.value) / 100)} className="mt-1 block w-24 rounded-xl border border-outline-variant bg-background px-3 py-2 font-mono text-sm text-on-surface focus-visible:outline-primary" /></label>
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
                catch (e) { setError(e instanceof Error ? e.message : String(e)); }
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

function AssetCard({ asset, share, maxAsset, drug, open, busy, onToggle, onEdit }: {
  asset: ValuedAsset; share: number | null; maxAsset: number; drug: DrugAsset | null;
  open: boolean; busy: boolean; onToggle: () => void;
  onEdit: (id: number, payload: Parameters<typeof api.updateDrug>[1]) => Promise<void>;
}) {
  const drawerId = `drug-model-${drug?.id ?? encodeURIComponent(asset.name)}`;
  return <article className="valuation-asset-card">
    <button type="button" aria-expanded={open} aria-controls={drawerId} onClick={onToggle} className="valuation-asset-toggle">
      <span className="valuation-asset-heading flex min-w-0 flex-wrap items-center justify-between gap-3">
        <span className="min-w-0 flex-1"><span className="block break-words text-sm font-semibold">{asset.name}</span><span className="mt-1.5 flex flex-wrap items-center gap-2"><Badge className={KIND_STYLE[asset.kind]}>{asset.kind === "pipeline" ? `Pipeline · ${phaseLabel(asset.provenance?.phase ?? null)}` : asset.kind}</Badge>{drug && Object.keys(drug.overrides).length > 0 && <span className="text-[11px] text-on-surface-variant">Edited assumptions</span>}</span></span>
        <span className="flex items-center gap-3"><span className="text-right"><span title={formatUSD(asset.rnpv)} className={`block font-mono text-base font-semibold ${(asset.rnpv ?? 0) < 0 ? "text-caution" : "text-on-surface"}`}>{formatCompactUSD(asset.rnpv)}</span><span className="mt-1 block text-[11px] text-on-surface-variant">{share == null ? "Risk-adjusted value" : `${formatPct(share, 1)} of drug value`}</span></span><Icon name={open ? "expand_less" : "expand_more"} size="base" /></span>
      </span>
      <span className="my-3 block h-1.5 overflow-hidden rounded-full bg-surface-container-high" aria-hidden="true"><span className={`block h-full rounded-full ${asset.kind === "pipeline" ? "bg-secondary" : asset.kind === "royalty" || (asset.rnpv ?? 0) < 0 ? "bg-caution" : "bg-primary"}`} style={{ width: `${Math.abs(asset.rnpv ?? 0) / maxAsset * 100}%` }} /></span>
      <span className="valuation-asset-stats"><span><span>Peak sales</span><strong title={formatUSD(asset.peak_revenue)}>{formatCompactUSD(asset.peak_revenue)}</strong></span><span><span>Market success</span><strong>{formatPct(asset.probability, 0)}</strong></span><span><span>Exclusivity ends</span><strong>{asset.loe_year ?? "—"}</strong></span></span>
    </button>
    {open && <div id={drawerId} className="border-t border-outline-variant p-4"><Drawer asset={asset} drug={drug} busy={busy} onEdit={onEdit} /></div>}
  </article>;
}

/** Everything behind one drug: its quotes, where each input came from, and the model. */
function Drawer({
  asset,
  drug,
  busy,
  onEdit,
}: {
  asset: ValuedAsset;
  drug: DrugAsset | null;
  busy: boolean;
  onEdit: (id: number, payload: Parameters<typeof api.updateDrug>[1]) => Promise<void>;
}) {
  const provenance = asset.provenance;
  const values = (provenance?.values ?? {}) as Record<string, unknown>;
  const quotes = [
    ["Exclusivity", values.loe_quote],
    ["Drug type", values.modality_quote],
    ["Indication", values.indication_quote],
    ["Patient population", values.population_quote],
    ["Pipeline program", values.pipeline_quote],
  ].filter(([, quote]) => typeof quote === "string" && quote) as [
    string,
    string,
  ][];
  const caveats = Array.isArray(values.loe_caveats)
    ? (values.loe_caveats as string[])
    : [];
  const warning = typeof values.warning === "string" ? values.warning : null;

  return (
    <div className="space-y-4">
      {drug && <Overrides key={`${drug.id}-${JSON.stringify(drug.overrides)}-${JSON.stringify(drug.extracted)}`} drug={drug} busy={busy} onEdit={onEdit} />}
      <details className="valuation-disclosure"><summary>Sources & filing evidence</summary>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {provenance?.indication && (
          <span className="text-xs text-on-surface-variant">
            {provenance.indication}
          </span>
        )}
        {drug?.modality && <Badge className="text-on-surface border-outline-variant bg-surface-container">
          {drug.modality === "small_molecule" ? "Small molecule" : drug.modality === "biologic" ? "Biologic" : drug.modality}
        </Badge>}
        {Object.entries(provenance?.sources ?? {}).map(([field, source]) => (
          <Badge
            key={field}
            className={PROVENANCE_STYLE[source]}
            title={PROVENANCE_LABEL[source]}
          >
            {field.replace(/_/g, " ")}: {source.replace("_", " ")}
          </Badge>
        ))}
      </div>

      {warning && (
        <p className="text-xs text-caution">{warning}</p>
      )}
      {provenance?.loe_note && (
        <p className="text-xs text-caution">
          {provenance.loe_note}
        </p>
      )}

      {quotes.map(([label, quote]) => (
        <blockquote
          key={label}
          className="border-l-2 border-outline-variant pl-2 text-xs italic text-on-surface-variant"
        >
          <span className="not-italic font-medium">{label}: </span>“
          {quote}”
        </blockquote>
      ))}
      {caveats.map((caveat) => (
        <p
          key={caveat}
          className="text-xs text-on-surface-variant"
        >
          {caveat}
        </p>
      ))}

      </details>

      {asset.years.length > 0 && <details className="valuation-disclosure"><summary>Annual cash flow projections</summary>
        <div className="mt-3 overflow-x-auto" tabIndex={0} role="region" aria-label={`${asset.name} annual cash flow projections`}>
          <table className="w-full border-collapse whitespace-nowrap text-right text-xs"><caption className="pb-3 text-left text-xs text-on-surface-variant">Projected drug cash flows in USD. Risk-weighted cash flow includes the probability of reaching market.</caption>
            <thead className="text-on-surface-variant"><tr><th scope="col" className="p-2 text-left font-medium">Year</th><th scope="col" className="p-2 font-medium">Revenue</th><th scope="col" className="p-2 font-medium">Cash flow</th><th scope="col" className="p-2 font-medium">Risk-weighted</th><th scope="col" className="p-2 font-medium">Present value</th></tr></thead>
            <tbody>{asset.years.map(year => <tr key={year.year} className="border-t border-outline-variant"><th scope="row" className="p-2 text-left font-mono font-normal">{year.year}</th>{(["revenue", "cash_flow", "risked_cash_flow", "present_value"] as const).map(field => <td key={field} className="p-2 font-mono">{formatUSD(year[field])}</td>)}</tr>)}</tbody>
          </table>
        </div>
      </details>}
    </div>
  );
}

/** Edits save together; all currency inputs use full USD amounts. */
function Overrides({ drug, busy, onEdit }: {
  drug: DrugAsset; busy: boolean;
  onEdit: (id: number, payload: Parameters<typeof api.updateDrug>[1]) => Promise<void>;
}) {
  const original = Object.fromEntries(OVERRIDE_FIELDS.map(field => {
    const raw = drug.overrides[field.key] ?? drug.extracted[field.key];
    return [field.key, typeof raw === "number" ? String(field.kind === "pct" ? +(raw * 100).toFixed(1) : raw) : ""];
  }));
  const [draft, setDraft] = useState(original);
  const changed = OVERRIDE_FIELDS.some(field => draft[field.key] !== original[field.key]);
  return <form className="rounded-2xl bg-surface-container-low p-4" onSubmit={async event => {
    event.preventDefault();
    const overrides: Record<string, number> = {};
    for (const field of OVERRIDE_FIELDS) {
      if (draft[field.key] === "" || draft[field.key] === original[field.key]) continue;
      overrides[field.key] = Number(draft[field.key]) / (field.kind === "pct" ? 100 : 1);
    }
    if (!Object.keys(overrides).length) return;
    try { await onEdit(drug.id, { overrides }); }
    catch { /* The panel shows the error; retain the draft for retry. */ }
  }}>
    <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="text-[13px] font-semibold text-on-surface-variant">Drug assumptions</h4><button type="button" disabled={busy} onClick={() => { void onEdit(drug.id, { included: !drug.included }).catch(() => {}); }} className="valuation-text-button">{drug.included ? "Exclude from model" : "Include in model"}</button></div>
    <p className="mt-1 text-xs leading-relaxed text-on-surface-variant">Currency amounts are in full US dollars. Changes are applied when you save.</p>
    <div className="valuation-input-grid mt-4">{OVERRIDE_FIELDS.map(field => <label key={field.key} className="text-xs text-on-surface-variant">
      {field.label}{field.kind === "usd" ? " (USD)" : field.kind === "pct" ? " (%)" : ""}
      {field.kind === "usd" ? <GroupedNumberInput disabled={busy} value={draft[field.key]} min={0} step="any" required={original[field.key] !== ""} placeholder="Not disclosed" onChange={raw => setDraft(previous => ({ ...previous, [field.key]: raw }))} className="mt-1.5 w-full min-w-0 rounded-lg border border-outline-variant bg-surface px-3 py-2 font-mono text-xs text-on-surface focus-visible:outline-primary disabled:opacity-50" /> : <input type="number" disabled={busy} value={draft[field.key]} min={field.kind === "year" ? 1990 : field.kind === "int" ? 1 : 0} max={field.kind === "pct" ? 100 : field.kind === "year" ? 2100 : field.kind === "int" ? 20 : undefined} step={field.kind === "year" || field.kind === "int" ? 1 : "any"} required={original[field.key] !== ""} placeholder="Not disclosed" onChange={event => setDraft(previous => ({ ...previous, [field.key]: event.target.value }))} className="mt-1.5 w-full min-w-0 rounded-lg border border-outline-variant bg-surface px-3 py-2 font-mono text-xs text-on-surface focus-visible:outline-primary disabled:opacity-50" />}
    </label>)}</div>
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
      <span className="text-xs text-on-surface-variant" role="status">{busy ? "Applying changes…" : changed ? "Unsaved changes" : "Saved assumptions"}</span>
      <div className="flex flex-wrap items-center gap-3">{Object.keys(drug.overrides).length > 0 && <button type="button" disabled={busy} onClick={() => { void onEdit(drug.id, { reset_overrides: true }).catch(() => {}); }} className="valuation-text-button">Reset to filing</button>}<button type="submit" disabled={busy || !changed} className="valuation-primary-button">Save assumptions</button></div>
    </div>
  </form>;
}

function Unvalued({ assets, drugs, busy, onEdit }: { assets: ValuedAsset[]; drugs: DrugAsset[]; busy: boolean; onEdit: (id: number, payload: Parameters<typeof api.updateDrug>[1]) => Promise<void> }) {
  if (!assets.length) return null;
  return <details className="valuation-disclosure"><summary>{assets.length} program{assets.length === 1 ? "" : "s"} without a standalone value</summary>
    <p className="mt-3 text-xs leading-relaxed text-on-surface-variant">These programs do not contribute to the drug total. Any separate pipeline estimate is shown in the company breakdown above.</p>
    <div className="mt-3 space-y-3">{assets.map((asset, index) => {
      const drug = drugs.find(drug => drug.id === asset.provenance?.id);
      // Two programmes can share a name (different indications), so the model id keys the row.
      return <div key={asset.provenance?.id ?? `${asset.name}-${index}`} className="rounded-xl bg-surface-container-low p-3"><p className="text-sm font-medium">{asset.name}</p><p className="mt-1 text-xs leading-relaxed text-on-surface-variant">{asset.provenance?.phase && `${phaseLabel(asset.provenance.phase)} · `}{asset.unvalued_reason ?? "Additional model inputs are needed."}</p>{drug && <details className="mt-3"><summary className="cursor-pointer text-xs font-medium text-primary">Review inputs</summary><div className="mt-3"><Overrides key={`${drug.id}-${JSON.stringify(drug.overrides)}`} drug={drug} busy={busy} onEdit={onEdit} /></div></details>}</div>;
    })}</div>
  </details>;
}

/** Value per share across discount rates and a proportional shift in every drug's sales. */
function Sensitivity({
  grid,
  rate,
}: {
  grid: NonNullable<ValuationResponse["sensitivity"]>;
  rate: number;
}) {
  const flat = grid.value_per_share
    .flat()
    .filter((v): v is number => v !== null);
  if (!flat.length) return <p className="text-xs text-on-surface-variant">Sensitivity values are unavailable because the model has no value per share.</p>;
  const min = Math.min(...flat);
  const max = Math.max(...flat);
  const baseRow = grid.discount_rates.reduce(
    (best, value, index) =>
      Math.abs(value - rate) < Math.abs(grid.discount_rates[best] - rate)
        ? index
        : best,
    0,
  );
  const baseCol = grid.revenue_multipliers.indexOf(1);
  const shade = (v: number) => {
    if (max === min) return "rgb(var(--color-primary) / 0.15)";
    const t = (v - min) / (max - min);
    return t >= 0.5
      ? `rgb(var(--color-primary) / ${0.08 + 0.4 * (t - 0.5) * 2})`
      : `rgb(var(--color-caution) / ${0.08 + 0.4 * (0.5 - t) * 2})`;
  };

  return (
    <div>
      <span className="mb-1 block text-xs font-medium text-on-surface-variant">
        Value per share (USD)
      </span>
      <p className="mb-3 text-xs leading-relaxed text-on-surface-variant">Columns scale drug sales; rows change the discount rate. The outlined cell is the closest rate to your current model with unchanged sales.</p>
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Valuation sensitivity table">
        <table className="w-full min-w-[320px] border-collapse text-xs">
          <thead>
            <tr className="text-on-surface-variant">
              <th scope="col" className="bg-surface-container p-2 text-left font-sans text-[11px] font-normal">Rate / sales</th>
              {grid.revenue_multipliers.map((multiplier, column) => (
                <th
                  key={multiplier}
                  className={`bg-surface-container p-2 font-normal ${column === baseCol ? "text-primary" : ""}`}
                >
                  {multiplier.toFixed(1)}×
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.value_per_share.map((row, i) => (
              <tr key={grid.discount_rates[i]}>
                <th scope="row"
                  className={`bg-surface-container p-2 font-normal text-on-surface-variant ${i === baseRow ? "text-primary" : ""}`}
                >
                  {formatPct(grid.discount_rates[i], 1)}
                </th>
                {row.map((cell, j) => (
                  <td
                    key={grid.revenue_multipliers[j]}
                    className={`p-2 text-center text-on-surface ${
                      i === baseRow && j === baseCol
                        ? "font-bold text-primary ring-1 ring-inset ring-primary"
                        : ""
                    }`}
                    style={{
                      backgroundColor:
                        cell === null ? "transparent" : shade(cell),
                    }}
                  >
                    {cell === null ? "—" : formatPrice(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
