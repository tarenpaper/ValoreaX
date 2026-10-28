import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { DcfAssumptions, Meta, Metric, SignalResponse, ValuationResponse } from "../types";
import ResearchPanel from "../components/ResearchPanel";
import ClinicalMLPanel from "../components/ClinicalMLPanel";
import CompanyHeader from "../components/CompanyHeader";
import FinancialTable from "../components/FinancialTable";
import IncomeFlowPanel from "../components/IncomeFlowPanel";
import ValuationPanel from "../components/ValuationPanel";
import CatalystTimeline from "../components/CatalystTimeline";
import SignalPanel from "../components/SignalPanel";
import AnalystPanel from "../components/AnalystPanel";
import KpiStrip, { type KpiDestination } from "../components/KpiStrip";
import type { CompanySnapshot } from "../components/companySnapshot";
import { ErrorNote, Icon, Spinner } from "../components/ui";

/** Extra height a column must gain before the flow moves, so it never flips back and forth. */
const SWITCH_MARGIN = 200;

/**
 * Which of two stacks is shorter, for a panel that can sit under either. The panels above
 * grow as their data loads, so the answer follows them, but only on a clear difference.
 */
function useShorterColumn(layoutKey: string) {
  const left = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  const [side, setSide] = useState<"left" | "right">("right");
  useLayoutEffect(() => {
    if (!left.current || !right.current || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const difference = left.current!.offsetHeight - right.current!.offsetHeight;
      setSide(current => current === "right" && difference < -SWITCH_MARGIN ? "left"
        : current === "left" && difference > SWITCH_MARGIN ? "right" : current);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(left.current);
    observer.observe(right.current);
    return () => observer.disconnect();
  }, [layoutKey]);
  return { left, right, side };
}

export default function Dashboard({ ticker, meta, focus = "dashboard", snapshot, onNavigate }: {
  ticker: string | null; meta: Meta | null; focus?: "dashboard" | "clinical" | "financials";
  /** Summary, news and catalysts, read once by the app for the company bar and shared here. */
  snapshot: CompanySnapshot | null;
  onNavigate: (destination: KpiDestination) => void;
}) {
  const [metrics, setMetrics] = useState<Metric[]>([]);
  const [clinicalRevision, setClinicalRevision] = useState(0);
  // Bumped whenever the drug models change, so Plutus re-reads the same valuation the
  // user is looking at rather than a stale one.
  const [valuationDiscountRate, setValuationDiscountRate] = useState<number | null>(null);
  const [dcfAssumptions, setDcfAssumptions] = useState<DcfAssumptions>({});
  const [valuationRevision, setValuationRevision] = useState(0);
  // What the valuation and signal panels are showing, for the KPI strip above them.
  const [valuation, setValuation] = useState<ValuationResponse | null>(null);
  const [signal, setSignal] = useState<SignalResponse | null>(null);
  // Re-measured whenever the columns mount: a company is chosen or the page returns to the dashboard.
  const columns = useShorterColumn(`${ticker}-${focus}`);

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
      <div className="min-w-0 xl:col-span-7" data-vt="catalysts"><CatalystTimeline ticker={ticker} catalystProvider={meta?.catalyst_provider ?? null} className="max-h-[760px]" /></div>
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

  // The dashboard summarizes; each full table and list lives on its own page. The valuation
  // panel's height depends on how many drugs a company has, so the income flow goes under
  // whichever column is shorter to keep the two ending close together.
  const flow = <IncomeFlowPanel ticker={ticker} />;
  return (
    <div className="space-y-6">
      {snapshot?.summaryError && <ErrorNote message={snapshot.summaryError} />}
      <KpiStrip snapshot={snapshot} onOpen={onNavigate}
        valuation={valuation?.company.ticker === ticker ? valuation : null}
        signal={signal?.company.ticker === ticker ? signal : null} />
      <div className="grid items-start gap-6 xl:grid-cols-12">
        <div className="min-w-0 space-y-6 xl:col-span-7">
          <div ref={columns.left}>
            <ValuationPanel ticker={ticker} onValuation={setValuation} onChange={(rate, assumptions) => { setValuationDiscountRate(rate); setDcfAssumptions(assumptions); setValuationRevision(value => value + 1); }} />
          </div>
          {columns.side === "left" && flow}
        </div>
        <div className="min-w-0 space-y-6 xl:col-span-5">
          <div ref={columns.right} className="space-y-6">
            <ResearchPanel ticker={ticker} revision={valuationRevision} discountRate={valuationDiscountRate} dcfAssumptions={dcfAssumptions} />
            <SignalPanel ticker={ticker} onResult={setSignal} />
            <AnalystPanel ticker={ticker} analystProvider={analystProvider} className="max-h-[540px]" />
          </div>
          {columns.side === "right" && flow}
        </div>
      </div>
    </div>
  );
}
