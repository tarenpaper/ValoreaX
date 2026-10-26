import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { IncomeFlowItem, IncomeFlowPeriod, IncomeFlowResponse } from "../types";
import { formatCompactUSD, formatPct, formatUSD } from "../format";
import { ErrorNote, Spinner } from "./ui";
import { incomeBridgeRows, incomeFlowLayout } from "./incomeFlowLayout";

const colors = {
  subtotal: "rgb(var(--color-primary))",
  expense: "rgb(var(--color-tertiary))",
  income: "rgb(var(--color-secondary))",
};
function wrapLabel(label: string) {
  const words = label.split(" ");
  const lines = [""];
  words.forEach(word => {
    if (lines[lines.length - 1].length + word.length > 24) lines.push(word);
    else lines[lines.length - 1] += `${lines[lines.length - 1] ? " " : ""}${word}`;
  });
  return lines;
}

export function IncomeSankey({ period, onInspect }: { period: IncomeFlowPeriod; onInspect: (item: IncomeFlowItem) => void }) {
  const graph = incomeFlowLayout(period);
  const [active, setActive] = useState<string | null>(null);
  const inspect = (item: IncomeFlowItem) => { setActive(item.id); onInspect(item); };
  return <div className="overflow-x-auto" role="region" aria-label="Scrollable revenue flow diagram" tabIndex={0}>
    <svg viewBox={`0 0 ${graph.width} ${graph.height}`} className="w-full min-w-[900px]" role="group" aria-label={`FY ${period.fiscal_year} revenue to net income. Focus or select a node for details.`}>
      {graph.links.map((link, i) => <path key={i} d={link.path} fill={colors[link.role]}
        fillOpacity={active ? (link.source === active || link.target === active ? .48 : .08) : .22} style={{ transition: "fill-opacity 150ms" }}>
        <title>{`${graph.nodes.find(n => n.id === link.source)?.label} → ${graph.nodes.find(n => n.id === link.target)?.label}: ${formatUSD(link.value)}`}</title>
      </path>)}
      {graph.nodes.map(node => {
        const lines = wrapLabel(node.label);
        const labelY = node.y + Math.max(10, Math.min(node.height / 2 - 8, node.height - 36));
        return <g key={node.id} tabIndex={0} role="button" aria-label={`${node.label}: ${formatUSD(node.value)}. ${node.basis}. Select for details.`}
          onMouseEnter={() => inspect(node)} onFocus={() => inspect(node)} onClick={() => inspect(node)}
          onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); inspect(node); } }}
          className="cursor-pointer outline-none" >
          <rect x={node.x - 5} y={node.y - 5} width={180} height={Math.max(48, node.height + 10)} fill="transparent"
            stroke={active === node.id ? colors[node.role] : "transparent"} strokeOpacity={.4} rx={4} />
          <rect x={node.x} y={node.y} width={9} height={Math.max(2, node.height)} fill={colors[node.role]} rx={3} />
          <text x={node.x + 17} y={labelY} fill="rgb(var(--color-on-surface))" fontSize={11} fontWeight={600}
            stroke="rgb(var(--color-surface))" strokeWidth={4} paintOrder="stroke" strokeLinejoin="round">
            {lines.map((line, i) => <tspan key={i} x={node.x + 17} dy={i ? 14 : 0}>{line}</tspan>)}
            <tspan x={node.x + 17} dy={19} fontSize={14} fontFamily="ui-monospace, monospace" fill={colors[node.role]}>{formatCompactUSD(node.value)}</tspan>
          </text>
        </g>;
      })}
    </svg>
  </div>;
}

export function SignedIncomeBridge({ period, onInspect }: { period: IncomeFlowPeriod; onInspect: (item: IncomeFlowItem) => void }) {
  const rows = incomeBridgeRows(period);
  const lo = Math.min(0, ...rows.flatMap(r => [r.start, r.end]));
  const hi = Math.max(1, ...rows.flatMap(r => [r.start, r.end]));
  const x = (v: number) => 300 + (v - lo) / (hi - lo) * 470;
  return <div className="max-h-[480px] overflow-auto" role="region" aria-label="Scrollable signed earnings bridge" tabIndex={0}>
    <svg viewBox={`0 0 950 ${rows.length * 42 + 40}`} className="w-full min-w-[850px]" role="group" aria-label="Earnings bridge showing losses below zero">
      <line x1={x(0)} x2={x(0)} y1={20} y2={rows.length * 42 + 20} stroke="rgb(var(--color-outline))" strokeDasharray="3 3" />
      <text x={x(0)} y={13} textAnchor="middle" fill="rgb(var(--color-on-surface-variant))" fontSize={10}>$0</text>
      {rows.map((row, i) => <g key={i} tabIndex={0} role="button" aria-label={`${row.item.label}: ${formatUSD(row.item.value)}. ${row.subtotal ? "Subtotal" : "Adjustment"}. Select for details.`}
        onMouseEnter={() => onInspect(row.item)} onFocus={() => onInspect(row.item)} onClick={() => onInspect(row.item)}
        onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onInspect(row.item); } }} className="cursor-pointer focus:outline focus:outline-1 focus:outline-primary">
        <rect x={8} y={i * 42 + 24} width={930} height={38} fill={row.subtotal ? "rgb(var(--color-surface-container))" : "transparent"} rx={4} />
        <text x={18} y={i * 42 + 48} fill="rgb(var(--color-on-surface))" fontSize={11} fontWeight={row.subtotal ? 700 : 400}>{row.item.label}</text>
        <rect x={Math.min(x(row.start), x(row.end))} y={i * 42 + 32} width={Math.max(1, Math.abs(x(row.end) - x(row.start)))} height={20}
          fill={row.subtotal ? (row.end < 0 ? "rgb(var(--color-error))" : colors.subtotal) : row.item.value < 0 ? colors.income : colors.expense} rx={2} />
        <text x={920} y={i * 42 + 48} textAnchor="end" fill="rgb(var(--color-on-surface))" fontFamily="ui-monospace, monospace" fontSize={12}>
          {row.subtotal ? "" : row.item.value > 0 ? "−" : "+"}{formatCompactUSD(row.subtotal ? row.item.value : Math.abs(row.item.value))}
        </text>
      </g>)}
    </svg>
  </div>;
}

export function IncomeBreakdown({ period }: { period: IncomeFlowPeriod }) {
  const rows = incomeBridgeRows(period);
  return <div className="max-h-[490px] overflow-auto" tabIndex={0} role="region" aria-label="Income statement breakdown">
    <table className="w-full min-w-[680px] text-left text-xs">
      <thead className="sticky top-0 z-10 bg-surface-container text-on-surface-variant"><tr>
        <th className="px-5 py-3">Line item</th><th className="px-5 py-3 text-right">Subtotal / effect on earnings</th><th className="px-5 py-3">Basis & source</th>
      </tr></thead>
      <tbody>{rows.map((row, i) => <tr key={i} className={`border-t border-outline-variant/40 ${row.subtotal ? "bg-surface-container-low font-semibold" : ""}`}>
        <td className={`px-5 py-3 ${row.subtotal ? "" : "pl-8 text-on-surface-variant"}`}>{row.item.label}</td>
        <td className="whitespace-nowrap px-5 py-3 text-right font-mono">{!row.subtotal && row.item.value < 0 ? "+" : ""}{formatUSD(row.subtotal ? row.item.value : -row.item.value)}</td>
        <td className="max-w-[340px] px-5 py-3 text-on-surface-variant"><span className={row.item.basis === "derived" ? "text-secondary" : "text-primary"}>{row.item.basis === "derived" ? "Calculated" : "Reported"}</span>
          <p className="mt-1 font-normal">{row.item.detail}</p>
          {row.item.evidence.map((source, j) => <p key={j} className="mt-1 break-words font-normal text-[10px]">{source.concept} · {source.accession_number ?? source.source}</p>)}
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
  return <>
    <div className="flex flex-wrap items-start justify-between gap-5 px-5 pb-4 pt-5 sm:px-7">
      <div><p className="mb-1 text-[10px] font-bold uppercase tracking-[.16em] text-primary">Income statement · {data.ticker}</p>
        <h2 className="font-editorial text-2xl text-on-surface sm:text-3xl">From revenue to net income</h2>
        <p className="mt-2 text-xs text-on-surface-variant">Follow what the company earns, spends and keeps.</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {data.periods.length > 0 && <label className="text-xs text-on-surface-variant">Fiscal year <select value={period?.fiscal_year} onChange={e => { setYear(Number(e.target.value)); setInspected(null); }} className="ml-2 rounded-md border border-outline-variant bg-surface px-2 py-2 text-on-surface focus:outline-primary">
          {data.periods.map(p => <option key={p.fiscal_year} value={p.fiscal_year}>FY {p.fiscal_year}</option>)}
        </select></label>}
        <div className="inline-flex rounded-md bg-surface-container p-1" role="group" aria-label="Income statement display">
          {(["flow", "table"] as const).map(v => <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className={`rounded px-3 py-1.5 text-xs ${view === v ? "bg-surface text-on-surface shadow-sm" : "text-on-surface-variant"}`}>{v === "flow" ? "Flow" : "Breakdown"}</button>)}
        </div>
      </div>
    </div>
    {!available ? <p className="px-7 py-8 text-sm text-on-surface-variant">{period?.status === "unavailable" ? period.reason : "Annual income statements are not yet available for this company."}</p> : <>
      <div className="mx-5 flex flex-wrap items-center justify-between gap-4 border-y border-outline-variant py-3 sm:mx-7">
        <p className="text-xs text-on-surface-variant">FY {available.fiscal_year} · {available.period_start} — {available.period_end} · USD</p>
        <p className="text-xs text-on-surface-variant">Net margin <strong className={`ml-2 font-mono text-base ${available.net_margin !== null && available.net_margin < 0 ? "text-error" : "text-primary"}`}>{formatPct(available.net_margin)}</strong></p>
      </div>
      <div className="py-3">
        {view === "table" ? <IncomeBreakdown period={available} /> : available.mode === "sankey"
          ? <IncomeSankey key={available.fiscal_year} period={available} onInspect={setInspected} />
          : <><p className="px-7 pb-3 pt-2 text-xs text-on-surface-variant">Loss-making period · A signed earnings bridge shows costs and losses across zero.</p><SignedIncomeBridge period={available} onInspect={setInspected} /></>}
      </div>
      {view === "flow" && inspect && <div className="mx-5 mb-4 min-h-[76px] rounded-lg bg-surface-container-low p-4 sm:mx-7" aria-live="polite" aria-atomic="true">
        <div className="flex flex-wrap items-baseline justify-between gap-2"><span className="text-sm font-semibold">{inspect.label}</span><span className="font-mono text-sm">{formatUSD(inspect.value)}</span></div>
        <p className="mt-1 text-xs leading-relaxed text-on-surface-variant">{inspect.basis === "derived" ? "Calculated" : "Reported"} · {inspect.detail}</p>
        <p className="mt-1 break-words text-[10px] text-on-surface-variant">{inspect.evidence.map(s => `${s.concept ?? s.source}${s.accession_number ? ` · ${s.accession_number}` : ""}`).join(" / ")}</p>
      </div>}
      <div className="border-t border-outline-variant px-5 py-4 text-[11px] leading-relaxed text-on-surface-variant sm:px-7">
        <div className="mb-2 flex flex-wrap gap-5"><span className="text-primary">● Revenue & earnings</span><span className="text-tertiary">● Costs</span><span className="text-secondary">● Other income / benefits</span></div>
        <p>{available.net_income_basis} {available.mode === "sankey" ? "Ribbon width represents USD. Offsetting costs and income are netted in the flow; the breakdown preserves each adjustment." : "Bars show the running earnings balance. Costs reduce it; benefits increase it."} Hover, focus or tap a figure for details.</p>
        {available.warnings.map((warning, i) => <p key={i} className="mt-1">{warning}</p>)}
      </div>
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
  return <section className="min-w-0 overflow-hidden rounded-xl border border-outline-variant bg-surface text-on-surface" aria-label="Revenue to net income">
    {!state || state.ticker !== ticker ? <div className="p-7"><Spinner label="Loading income statement…" /></div>
      : state.error ? <div className="p-7"><ErrorNote message={state.error} /><button type="button" className="mt-3 text-sm text-primary underline" onClick={() => setRetry(n => n + 1)}>Retry income statement</button></div>
        : state.data && <IncomeFlowContent key={ticker} data={state.data} />}
  </section>;
}
