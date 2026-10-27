import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { api } from "../api/client";
import type { IncomeFlowPeriod, IncomeFlowResponse } from "../types";
import { formatCompactUSD, formatPct, formatUSD } from "../format";
import { ErrorNote } from "./ui";
import { incomeBridgeRows, incomeWaterfall, type WaterfallRow } from "./incomeFlowLayout";
import { useSegmentIndicator } from "./segmented";

const colors = {
  subtotal: "rgb(var(--color-primary))",
  expense: "rgb(var(--color-outline))",
  income: "rgb(var(--color-secondary))",
  loss: "rgb(var(--color-error))",
};

function rowAmount(row: WaterfallRow) {
  if (row.kind === "subtotal") return formatCompactUSD(row.end);
  return `${row.kind === "cost" ? "−" : "+"}${formatCompactUSD(Math.abs(row.item.value))}`;
}

/**
 * The income statement as a waterfall, revenue at the top and net income at the bottom. Each
 * line is a button: hovering only tints its row, and selecting it (click, tap, Enter) keeps it in
 * the details below until another line is chosen, so moving the pointer never changes what you
 * are reading. Arrow keys, Home and End move between lines.
 */
export function IncomeWaterfall({ period, selected, onSelect }: { period: IncomeFlowPeriod; selected: string; onSelect: (id: string) => void }) {
  const { rows, zero, hasLoss } = incomeWaterfall(period);
  const list = useRef<HTMLOListElement>(null);
  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = rows.length - 1;
    const next = event.key === "ArrowDown" ? Math.min(last, index + 1) : event.key === "ArrowUp" ? Math.max(0, index - 1)
      : event.key === "Home" ? 0 : event.key === "End" ? last : null;
    if (next === null) return;
    event.preventDefault();
    list.current?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
    onSelect(rows[next].item.id);
  }
  return <ol ref={list} className="income-waterfall" aria-label={`FY ${period.fiscal_year}, revenue to net income, top to bottom. Select a line for details.`}>
    {rows.map((row, i) => {
      const subtotal = row.kind === "subtotal";
      return <li key={`${row.item.id}-${i}`} className={`income-waterfall-row is-${row.kind}`}>
        <button type="button" aria-pressed={selected === row.item.id} onClick={() => onSelect(row.item.id)} onKeyDown={event => move(event, i)}
          aria-label={`${row.item.label}: ${subtotal ? formatUSD(row.end) : `${row.kind === "cost" ? "subtracts" : "adds"} ${formatUSD(Math.abs(row.item.value))}`}`}>
          <span className="income-waterfall-label">{row.item.label}</span>
          <span className="income-waterfall-track" aria-hidden="true">
            {hasLoss && <span className="income-waterfall-zero" style={{ left: `${zero}%` }} />}
            {i > 0 && <span className="income-waterfall-carry is-in" style={{ left: `${row.carryIn}%` }} />}
            {i < rows.length - 1 && <span className="income-waterfall-carry is-out" style={{ left: `${row.carryOut}%` }} />}
            <span className={`income-waterfall-bar${row.loss ? " is-loss" : ""}`} style={{ left: `${row.left}%`, width: `${row.width}%` }} />
          </span>
          <span className="income-waterfall-amount">{rowAmount(row)}</span>
        </button>
      </li>;
    })}
  </ol>;
}

/** What a line means for earnings, in one sentence. */
function effectOf(row: WaterfallRow, revenue: number) {
  const share = revenue > 0 ? ` · ${formatPct(Math.abs(row.kind === "subtotal" ? row.end : row.item.value) / revenue)} of revenue` : "";
  if (row.kind === "subtotal") return `${row.loss ? "A loss" : "Running total"}${share}`;
  return row.kind === "cost" ? `Reduces earnings${share}` : `Adds to earnings${share}`;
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
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const period = data.periods.find(p => p.fiscal_year === year) ?? data.periods[0];
  const available = period?.status === "available" ? period : null;
  const waterfall = available ? incomeWaterfall(available) : null;
  // Net income is selected until the reader picks another line.
  const selected = waterfall ? waterfall.rows.find(row => row.item.id === selectedId) ?? waterfall.rows[waterfall.rows.length - 1] : null;
  const viewSwitch = useSegmentIndicator<HTMLDivElement>(view, "underline");
  return <>
    <header className="income-flow-header">
      <div className="income-flow-heading">
        <h2>From revenue to net income</h2>
        <p className="income-flow-meta"><span>{data.ticker}</span><span>Annual financials</span>{available && <span>Year ended <time dateTime={available.period_end}>{available.period_end}</time></span>}</p>
      </div>
      <div className="income-flow-controls">
        {data.periods.length > 0 && <label className="income-flow-year">Fiscal year <select value={period?.fiscal_year} onChange={e => { setYear(Number(e.target.value)); setSelectedId(null); }}>
          {data.periods.map(p => <option key={p.fiscal_year} value={p.fiscal_year}>FY {p.fiscal_year}</option>)}
        </select></label>}
        <div ref={viewSwitch.group} className="income-flow-switch" role="group" aria-label="Income statement display">
          <span ref={viewSwitch.indicator} className="seg-indicator seg-underline" aria-hidden="true" />
          {(["flow", "table"] as const).map(v => <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}>{v === "flow" ? "Flow" : "Breakdown"}</button>)}
        </div>
      </div>
    </header>
    {!available || !waterfall || !selected ? <p className="income-flow-empty">{period?.status === "unavailable" ? period.reason : "Annual income statements are not yet available for this company."}</p> : <>
      <div className="income-flow-context">
        <div className="income-flow-legend" aria-label="Chart key">
          <span><i className="income-flow-swatch" style={{ background: colors.subtotal }} aria-hidden="true" />Revenue & earnings</span>
          <span><i className="income-flow-swatch" style={{ background: colors.expense }} aria-hidden="true" />Costs</span>
          <span><i className="income-flow-swatch" style={{ background: colors.income }} aria-hidden="true" />Income / benefits</span>
          {waterfall.hasLoss && <span><i className="income-flow-swatch" style={{ background: colors.loss }} aria-hidden="true" />Loss</span>}
        </div>
        <p className="income-flow-margin">Net margin <strong>{formatPct(available.net_margin)}</strong></p>
      </div>
      <div className="income-flow-chart">
        {view === "table" ? <IncomeBreakdown period={available} /> : <IncomeWaterfall key={available.fiscal_year} period={available} selected={selected.item.id} onSelect={setSelectedId} />}
      </div>
      {view === "flow" && <div className="income-flow-inspector" aria-live="polite" aria-atomic="true">
        <div className="income-flow-inspector-value"><span>{selected.item.label}</span><strong>{formatUSD(selected.kind === "subtotal" ? selected.end : -selected.item.value)}</strong></div>
        <p className="income-flow-inspector-effect">{effectOf(selected, available.stages[0].value)}</p>
        <p>{selected.item.basis === "derived" ? "Calculated" : "Reported"}. {selected.item.detail}</p>
      </div>}
      <footer className="income-flow-footer">
        <span className="income-flow-hint">USD. Select a line for its details; arrow keys move between lines.</span>
        <details className="income-flow-notes">
          <summary>Sources & accounting notes{available.warnings.length > 0 ? ` (${available.warnings.length} notices)` : ""}</summary>
          <div className="income-flow-notes-body">
            <p>Annual period: {available.period_start} to {available.period_end}. {available.net_income_basis}</p>
            <p>Bars share one scale. Subtotals start at zero; each cost or income line runs from the earnings before it to the earnings after it{waterfall.hasLoss ? ", and losses extend left of the zero line" : ""}.</p>
            <p>Selected line: {selected.item.label}. {selected.item.evidence.map(s => `${s.concept ?? s.source}${s.accession_number ? ` (${s.accession_number})` : ""}`).join("; ")}</p>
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
