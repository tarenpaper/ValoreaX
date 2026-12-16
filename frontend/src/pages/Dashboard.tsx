import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { Meta, Metric, SignalResponse } from "../types";
import type { DcfAssumptions, ValuationResponse } from "../features/valuation/types";
import ResearchPanel from "../components/ResearchPanel";
import ClinicalMLPanel from "../components/ClinicalMLPanel";
import CompanyHeader from "../components/CompanyHeader";
import FinancialTable from "../components/FinancialTable";
import IncomeFlowPanel from "../components/IncomeFlowPanel";
import ValuationPanel from "../features/valuation/ValuationPanel";
import CatalystTimeline from "../components/CatalystTimeline";
import SignalPanel from "../components/SignalPanel";
import AnalystPanel from "../components/AnalystPanel";
import KpiStrip, { type KpiDestination } from "../components/KpiStrip";
import type { CompanySnapshot } from "../components/companySnapshot";
import { ErrorNote, Icon, Spinner } from "../components/ui";

/** The fixed company bar's height plus a gap, for anything that sticks below it. */
const BELOW_BAR = 80;

/**
 * A sidebar that scrolls with the page until its bottom reaches the bottom of the window, then
 * holds there, so a shorter column stays beside a long one instead of leaving a blank stretch.
 * A column shorter than the window simply sticks below the company bar.
 */
function useStickySide(layoutKey: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const place = () => element.style.setProperty("--side-top", `${Math.min(BELOW_BAR, window.innerHeight - element.offsetHeight - 24)}px`);
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    window.addEventListener("resize", place);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); };
  }, [layoutKey]);
  return ref;
}

export default function Dashboard({ ticker, meta, focus = "dashboard", snapshot, onNavigate }: {
  ticker: string | null; meta: Meta | null; focus?: "dashboard" | "clinical" | "financials";
  /** Summary, news and catalysts, read once by the app for the company bar and shared here. */
  snapshot: CompanySnapshot | null;
  /** Pages the KPI cards open; the Signal card stays on this page. */
  onNavigate: (destination: Exclude<KpiDestination, "signal">) => void;
}) {
  const [metrics, setMetrics] = useState<Metric[]>([]);
  const [clinicalRevision, setClinicalRevision] = useState(0);
  // Bumped when catalysts change, so the signal re-scores with the new readout ratings.
  const [catalystRevision, setCatalystRevision] = useState(0);
  // Bumped whenever the drug models change, so Plutus re-reads the same valuation the
  // user is looking at rather than a stale one.
  const [valuationDiscountRate, setValuationDiscountRate] = useState<number | null>(null);
  const [dcfAssumptions, setDcfAssumptions] = useState<DcfAssumptions>({});
  const [valuationRevision, setValuationRevision] = useState(0);
  // What the valuation and signal panels are showing, for the KPI strip above them.
  const [valuation, setValuation] = useState<ValuationResponse | null>(null);
  const [signal, setSignal] = useState<SignalResponse | null>(null);
  // Re-attached whenever the column mounts: a company is chosen or the page returns to the dashboard.
  const side = useStickySide(`${ticker}-${focus}`);

  useEffect(() => {
    setMetrics([]);
    if (ticker) api.metrics(ticker).then(m => setMetrics(m.metrics)).catch(() => setMetrics([]));
  }, [ticker]);

  if (!ticker) {
    return (
      <div className="grid h-full place-items-center text-center text-on-surface-variant">
        <div className="flex flex-col items-center gap-3">
          <Icon name="query_stats" className="text-4xl text-outline" size="base" />
          <p className="font-body-main text-lg text-on-surface">Select or load a company to begin.</p>
          <p className="font-data-sm text-data-sm">
            Search a ticker in the sidebar. US filers load live from SEC EDGAR.
          </p>
        </div>
      </div>
    );
  }

  const summary = snapshot?.summary ?? null;
  const header = (compact: boolean) => summary
    ? <CompanyHeader summary={summary} compact={compact} />
    : snapshot?.summaryError
      ? <ErrorNote message={snapshot.summaryError} />
      : <Spinner label={`Loading ${ticker}…`} />;

  // The company bar already names the company, so the pipeline page opens on the catalysts: the
  // next readout first, with Plutus and the advancement model beside them.
  if (focus === "clinical") return <div className="space-y-6">
    {snapshot?.summaryError && <ErrorNote message={snapshot.summaryError} />}
    <header className="space-y-1">
      <h1 className="text-2xl font-semibold tracking-tight lg:text-3xl">Clinical pipeline</h1>
      <p className="text-sm text-on-surface-variant">Trial readouts and registry milestones for {ticker}, soonest first.</p>
    </header>
    <div className="grid items-start gap-6 xl:grid-cols-12">
      <div className="min-w-0 xl:col-span-7" data-vt="catalysts"><CatalystTimeline key={`catalysts-${ticker}-${clinicalRevision}`} ticker={ticker} catalystProvider={meta?.catalyst_provider ?? null} className="max-h-[760px]" onChange={() => setCatalystRevision(value => value + 1)} /></div>
      <div className="min-w-0 space-y-6 xl:col-span-5">
        <ResearchPanel key={`clinical-${ticker}-${clinicalRevision}`} ticker={ticker} scope="clinical" />
        <ClinicalMLPanel key={`ml-${ticker}`} ticker={ticker} onIngest={() => setClinicalRevision(value => value + 1)} />
      </div>
    </div>
  </div>;

  // The financials page answers "what is it worth?" first, then shows the figures and the
  // statements behind it. The company bar names the company, so no name card repeats it. The
  // income flow takes the full width so its Sankey has room, with the statements table below.
  if (focus === "financials") return <div className="space-y-7">
    <ValuationPanel ticker={ticker} />
    {summary ? <CompanyHeader summary={summary} identity={false} /> : header(false)}
    <IncomeFlowPanel ticker={ticker} />
    <FinancialTable metrics={metrics} className="min-w-0" />
  </div>;

  const analystProvider = meta?.analyst_provider ?? null;
  // The Signal card's detail is on this page, so it brings the panel into view rather than leaving.
  const openSignal = () => {
    const panel = document.getElementById("signal-verdict");
    panel?.scrollIntoView({ block: "start", behavior: "auto" });
    panel?.focus({ preventScroll: true });
  };

  // The dashboard summarizes; each full table and list lives on its own page. The income flow
  // spans both columns below them, so its Sankey has room and neither column trails off alone.
  return (
    <div className="space-y-6">
      <h1 className="sr-only">{ticker} dashboard</h1>
      {snapshot?.summaryError && <ErrorNote message={snapshot.summaryError} />}
      <KpiStrip snapshot={snapshot} onOpen={destination => destination === "signal" ? openSignal() : onNavigate(destination)}
        valuation={valuation?.company.ticker === ticker ? valuation : null}
        signal={signal?.company.ticker === ticker ? signal : null} />
      <div className="grid items-start gap-6 xl:grid-cols-12">
        <div className="min-w-0 xl:col-span-7">
          <ValuationPanel ticker={ticker} onValuation={setValuation} onChange={(rate, assumptions) => { setValuationDiscountRate(rate); setDcfAssumptions(assumptions); setValuationRevision(value => value + 1); }} />
        </div>
        <div ref={side} className="min-w-0 space-y-6 xl:sticky xl:top-[var(--side-top,80px)] xl:col-span-5">
          <ResearchPanel ticker={ticker} revision={valuationRevision} discountRate={valuationDiscountRate} dcfAssumptions={dcfAssumptions} />
          <div id="signal-verdict" data-vt="signal" tabIndex={-1} className="scroll-mt-20 outline-none"><SignalPanel key={`signal-${ticker}-${clinicalRevision}-${catalystRevision}`} ticker={ticker} onResult={setSignal} /></div>
          <AnalystPanel ticker={ticker} analystProvider={analystProvider} className="max-h-[540px]" />
        </div>
      </div>
      <IncomeFlowPanel ticker={ticker} />
    </div>
  );
}
