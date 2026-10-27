import { useEffect, useLayoutEffect, useState } from "react";
import { api } from "../api/client";
import type { IncomeFlowItem, IncomeFlowPeriod, IncomeFlowResponse } from "../types";
import { formatCompactUSD, formatPct, formatUSD } from "../format";
import { ErrorNote } from "./ui";
import { incomeBridgeRows, verticalIncomeFlowLayout } from "./incomeFlowLayout";
import { useSegmentIndicator } from "./segmented";

const colors = {
  subtotal: "rgb(var(--color-primary))",
  expense: "rgb(var(--color-outline))",
  income: "rgb(var(--color-secondary))",
};
/** Laid out at this width until the card has been measured (server render, first paint). */
const UNMEASURED_WIDTH = 560;

/** The income statement as a vertical flow: revenue at the top, net income at the bottom. */
export function IncomeFlowLedger({ period, width, onInspect }: { period: IncomeFlowPeriod; width: number; onInspect: (item: IncomeFlowItem) => void }) {
  const graph = verticalIncomeFlowLayout(period, width || UNMEASURED_WIDTH);
  const [active, setActive] = useState<string | null>(null);
  const inspect = (item: IncomeFlowItem) => { setActive(item.id); onInspect(item); };
  const related = (link: { source: string; target: string }) => link.source === active || link.target === active;
  return <svg viewBox={`0 0 ${graph.width} ${graph.height}`} className="income-flow-ledger" width={width || undefined} role="group"
    aria-label={`FY ${period.fiscal_year} revenue to net income, top to bottom. Focus or select a line for details.`}
    onMouseLeave={() => setActive(null)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setActive(null); }}>
    <line x1={graph.x0} x2={graph.x0} y1={0} y2={graph.height} className="income-flow-baseline" />
    {graph.links.map((link, i) => <path key={i} d={link.path} fill={colors[link.role]} className="income-flow-ribbon" data-role={link.role}
      style={{ fillOpacity: active ? (related(link) ? .55 : .1) : link.role === "income" ? "var(--flow-income-opacity)" : link.role === "subtotal" ? .22 : .16 }}>
      <title>{`${graph.rows.find(r => r.id === link.source)?.label} → ${graph.rows.find(r => r.id === link.target)?.label}: ${formatUSD(link.value)}`}</title>
    </path>)}
    {graph.rows.map((row, i) => {
      const subtotal = row.role === "subtotal";
      const centre = row.y + row.height / 2;
      const firstLine = centre + 4 - (row.lines.length - 1) * 7;
      const sign = subtotal ? "" : row.role === "income" ? "+" : "−";
      return <g key={row.id} tabIndex={0} role="button" className={`income-flow-node income-flow-row-${row.role}`} data-active={active === row.id}
        aria-label={`${row.label}: ${subtotal ? "" : row.role === "income" ? "adds " : "subtracts "}${formatUSD(row.value)}. ${row.basis === "derived" ? "Calculated" : "Reported"}. Select for details.`}
        onMouseEnter={() => inspect(row)} onFocus={() => inspect(row)} onClick={() => inspect(row)}
        onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); inspect(row); } }}>
        <rect className="income-flow-node-hit" x={0} y={row.top} width={graph.width} height={row.rowHeight} rx={6} />
        {subtotal && i > 0 && <line x1={0} x2={graph.text} y1={row.top + .5} y2={row.top + .5} className="income-flow-rule" />}
        <text y={firstLine} className={`income-flow-label ${subtotal ? "income-flow-label-main" : ""}`}>
          {row.lines.map((line, j) => <tspan key={j} x={subtotal ? 0 : 12} dy={j ? 14 : 0}>{line}</tspan>)}
        </text>
        <text x={graph.text} y={centre + 4} textAnchor="end" className={subtotal ? "income-flow-value-main" : "income-flow-amount"}>{sign}{formatCompactUSD(row.value)}</text>
        <path d={`M ${row.barX} ${row.y} h ${row.barLength - 2} q 2 0 2 2 v ${row.height - 4} q 0 2 -2 2 h ${-(row.barLength - 2)} Z`} fill={colors[row.role]} />
      </g>;
    })}
  </svg>;
}

/** Content width of an element, tracked across resizes and remounts; 0 until measured. */
function useElementWidth<T extends HTMLElement>() {
  const [element, setElement] = useState<T | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, width] as const;
}

export function SignedIncomeBridge({ period, width = 0, onInspect }: { period: IncomeFlowPeriod; width?: number; onInspect: (item: IncomeFlowItem) => void }) {
  const rows = incomeBridgeRows(period);
  const lo = Math.min(0, ...rows.flatMap(r => [r.start, r.end]));
  const hi = Math.max(1, ...rows.flatMap(r => [r.start, r.end]));
  // A narrow card puts each label and amount above a full-width bar instead of beside it.
  const compact = width > 0 && width < 850;
  const W = compact ? width : 950;
  const rowH = compact ? 50 : 42;
  const x = compact ? (v: number) => 12 + (v - lo) / (hi - lo) * (W - 24) : (v: number) => 300 + (v - lo) / (hi - lo) * 470;
  return <div className={`income-flow-scroll max-h-[480px] ${compact ? "overflow-y-auto" : "overflow-auto"}`} role="region" aria-label="Scrollable signed earnings bridge" tabIndex={0}>
    <svg viewBox={`0 0 ${W} ${rows.length * rowH + 40}`} className={compact ? "w-full" : "w-full min-w-[850px]"} role="group" aria-label="Earnings bridge showing losses below zero">
      <line x1={x(0)} x2={x(0)} y1={20} y2={rows.length * rowH + 20} stroke="rgb(var(--color-outline))" />
      <text x={x(0)} y={13} textAnchor="middle" fill="rgb(var(--color-on-surface-variant))" fontSize={10}>$0</text>
      {rows.map((row, i) => <g key={i} tabIndex={0} role="button" aria-label={`${row.item.label}: ${formatUSD(row.item.value)}. ${row.subtotal ? "Subtotal" : "Adjustment"}. Select for details.`}
        onMouseEnter={() => onInspect(row.item)} onFocus={() => onInspect(row.item)} onClick={() => onInspect(row.item)}
        onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onInspect(row.item); } }} className="income-flow-bridge-node">
        <rect x={compact ? 2 : 8} y={i * rowH + 24} width={W - (compact ? 4 : 20)} height={rowH - 4} fill={row.subtotal ? "rgb(var(--color-surface-container))" : "transparent"} rx={4} />
        <text x={compact ? 12 : 18} y={i * rowH + (compact ? 40 : 48)} fill="rgb(var(--color-on-surface))" fontSize={11} fontWeight={row.subtotal ? 700 : 400}>{row.item.label}</text>
        <rect x={Math.min(x(row.start), x(row.end))} y={i * rowH + (compact ? 48 : 32)} width={Math.max(1, Math.abs(x(row.end) - x(row.start)))} height={compact ? 14 : 20}
          fill={row.subtotal ? (row.end < 0 ? "rgb(var(--color-error))" : colors.subtotal) : row.item.value < 0 ? colors.income : colors.expense} rx={2} />
        <text x={compact ? W - 12 : 920} y={i * rowH + (compact ? 40 : 48)} textAnchor="end" fill="rgb(var(--color-on-surface))" className="income-flow-amount" fontSize={12}>
          {row.subtotal ? "" : row.item.value > 0 ? "−" : "+"}{formatCompactUSD(row.subtotal ? row.item.value : Math.abs(row.item.value))}
        </text>
      </g>)}
    </svg>
  </div>;
}

export function IncomeBreakdown({ period }: { period: IncomeFlowPeriod }) {
  const rows = incomeBridgeRows(period);
  return <div className="income-flow-scroll max-h-[490px] overflow-auto" tabIndex={0} role="region" aria-label="Income statement breakdown">
    <table className="w-full min-w-[680px] text-left text-xs">
      <thead className="sticky top-0 z-10 bg-surface-container text-on-surface-variant"><tr>
        <th className="px-5 py-3">Line item</th><th className="px-5 py-3 text-right">Subtotal / effect on earnings</th><th className="px-5 py-3">Basis & source</th>
      </tr></thead>
      <tbody>{rows.map((row, i) => <tr key={i} className={`border-t border-outline-variant/40 ${row.subtotal ? "bg-surface-container-low font-semibold" : ""}`}>
        <td className={`px-5 py-3 ${row.subtotal ? "" : "pl-8 text-on-surface-variant"}`}>{row.item.label}</td>
        <td className="whitespace-nowrap px-5 py-3 text-right font-mono">{!row.subtotal && row.item.value < 0 ? "+" : ""}{formatUSD(row.subtotal ? row.item.value : -row.item.value)}</td>
        <td className="max-w-[340px] px-5 py-3 text-on-surface-variant"><span className={row.item.basis === "derived" ? "text-secondary" : "text-primary"}>{row.item.basis === "derived" ? "Calculated" : "Reported"}</span>
          <p className="mt-1 font-normal">{row.item.detail}</p>
          {row.item.evidence.map((source, j) => <p key={j} className="mt-1 break-words font-normal text-[11px]">{source.concept}<br />{source.accession_number ?? source.source}</p>)}
        </td>
      </tr>)}</tbody>
    </table>
  </div>;
}

export function IncomeFlowContent({ data }: { data: IncomeFlowResponse }) {
  const [year, setYear] = useState<number | null>(null);
  const [view, setView] = useState<"flow" | "table">("flow");
  const [inspected, setInspected] = useState<IncomeFlowItem | null>(null);
  const period = data.periods.find(p => p.fiscal_year === year) ?? data.periods[0];
  const available = period?.status === "available" ? period : null;
  const inspect = inspected ?? (available ? available.stages[available.stages.length - 1] : null);
  const [chartRef, chartWidth] = useElementWidth<HTMLDivElement>();
  const viewSwitch = useSegmentIndicator<HTMLDivElement>(view, "underline");
  return <>
    <header className="income-flow-header">
      <div className="income-flow-heading">
        <h2>From revenue to net income</h2>
        <p className="income-flow-meta"><span>{data.ticker}</span><span>Annual financials</span>{available && <span>Year ended <time dateTime={available.period_end}>{available.period_end}</time></span>}</p>
      </div>
      <div className="income-flow-controls">
        {data.periods.length > 0 && <label className="income-flow-year">Fiscal year <select value={period?.fiscal_year} onChange={e => { setYear(Number(e.target.value)); setInspected(null); }}>
          {data.periods.map(p => <option key={p.fiscal_year} value={p.fiscal_year}>FY {p.fiscal_year}</option>)}
        </select></label>}
        <div ref={viewSwitch.group} className="income-flow-switch" role="group" aria-label="Income statement display">
          <span ref={viewSwitch.indicator} className="seg-indicator seg-underline" aria-hidden="true" />
          {(["flow", "table"] as const).map(v => <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}>{v === "flow" ? "Flow" : "Breakdown"}</button>)}
        </div>
      </div>
    </header>
    {!available ? <p className="income-flow-empty">{period?.status === "unavailable" ? period.reason : "Annual income statements are not yet available for this company."}</p> : <>
      <div className="income-flow-context">
        <div className="income-flow-legend" aria-label="Chart key">
          <span><i className="income-flow-swatch" style={{ background: colors.subtotal }} aria-hidden="true" />Revenue & earnings</span>
          <span><i className="income-flow-swatch" style={{ background: colors.expense }} aria-hidden="true" />Costs</span>
          <span><i className="income-flow-swatch" style={{ background: colors.income }} aria-hidden="true" />Income / benefits</span>
        </div>
        <p className="income-flow-margin">Net margin <strong>{formatPct(available.net_margin)}</strong></p>
      </div>
      <div className={`income-flow-chart ${view === "flow" && available.mode === "sankey" ? "income-flow-chart-ledger" : ""}`} ref={chartRef}>
        {view === "table" ? <IncomeBreakdown period={available} /> : available.mode === "sankey"
          ? <IncomeFlowLedger key={available.fiscal_year} period={available} width={chartWidth} onInspect={setInspected} />
          : <><p className="income-flow-notice">Loss-making period. A signed earnings bridge shows costs and losses across zero.</p><SignedIncomeBridge period={available} width={chartWidth} onInspect={setInspected} /></>}
      </div>
      {view === "flow" && inspect && <div className="income-flow-inspector" aria-live="polite" aria-atomic="true">
        <div className="income-flow-inspector-value"><span>{inspect.label}</span><strong>{formatUSD(inspect.value)}</strong></div>
        <p>{inspect.basis === "derived" ? "Calculated" : "Reported"}. {inspect.detail}</p>
      </div>}
      <footer className="income-flow-footer">
        <span className="income-flow-hint">USD. Hover, focus or tap a figure to inspect.</span>
        <details className="income-flow-notes">
          <summary>Sources & accounting notes{available.warnings.length > 0 ? ` (${available.warnings.length} notices)` : ""}</summary>
          <div className="income-flow-notes-body">
            <p>Annual period: {available.period_start} to {available.period_end}. {available.net_income_basis}</p>
            <p>{available.mode === "sankey" ? "Bar length represents USD on one scale from a shared zero line. Offsetting costs and income are netted in the flow; the breakdown preserves each adjustment." : "Bars show the running earnings balance. Costs reduce it; benefits increase it."}</p>
            {inspect && <p>Selected figure: {inspect.label}. {inspect.evidence.map(s => `${s.concept ?? s.source}${s.accession_number ? ` (${s.accession_number})` : ""}`).join("; ")}</p>}
            {available.warnings.map((warning, i) => <p key={i}>{warning}</p>)}
          </div>
        </details>
      </footer>
    </>}
  </>;
}

export default function IncomeFlowPanel({ ticker }: { ticker: string }) {
  const [state, setState] = useState<{ ticker: string; data?: IncomeFlowResponse; error?: string } | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setState(null);
    api.incomeFlow(ticker).then(data => { if (!cancelled) setState({ ticker, data }); })
      .catch(error => { if (!cancelled) setState({ ticker, error: error instanceof Error ? error.message : String(error) }); });
    return () => { cancelled = true; };
  }, [ticker, retry]);
  return <section className="terminal-panel income-flow-panel min-w-0 overflow-hidden border border-outline-variant/50 text-on-surface" aria-label="Revenue to net income">
    {!state || state.ticker !== ticker ? <IncomeFlowLoading />
      : state.error ? <div className="income-flow-empty"><h2>From revenue to net income</h2><ErrorNote message={state.error} /><button type="button" className="income-flow-retry" onClick={() => setRetry(n => n + 1)}>Retry income statement</button></div>
        : state.data && <IncomeFlowContent key={ticker} data={state.data} />}
  </section>;
}

export function IncomeFlowLoading() {
  return <div className="income-flow-loading" role="status" aria-busy="true" aria-label="Loading income statement">
    <header className="income-flow-header"><div className="income-flow-heading"><h2>From revenue to net income</h2><p>Loading annual financials…</p></div></header>
    <div className="income-flow-skeleton" aria-hidden="true">{[0, 1, 2, 3, 4].map(i => <div key={i}><span /><span /><div /></div>)}</div>
  </div>;
}
