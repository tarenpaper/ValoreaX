import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, ApiError, errorMessage } from "../api/client";
import type { BacktestExplanation, InvestmentBacktest, Meta } from "../types";
import GroupedNumberInput from "../components/GroupedNumberInput";
import BacktestIssue from "../components/BacktestIssue";
import { formatCompactUSD, formatNumber, formatPrice, formatPct } from "../format";
import { numberInputError } from "../numberInput";
import { monthTicks, niceValueAxis } from "../chartAxes";
import { scaleLinear } from "d3-scale";
import { drawdownSpan, gapAreas, sessionForDate } from "../components/backtestChart";
import { useSegmentIndicator } from "../components/segmented";
import { useMorph } from "../components/motion";
import { ErrorNote, Panel, Icon } from "../components/ui";

const money = formatPrice;
const compactMoney = (value: number) => Math.abs(value) < 1e6 ? money(value) : formatCompactUSD(value);
const pct = (value: number) => formatPct(value, 2);
const label = (value: string) => value === "insufficient_history" ? "Insufficient history" : value[0].toUpperCase() + value.slice(1);
function priorDate(days: number) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const value = (type: string) => parts.find(part => part.type === type)!.value;
  const date = new Date(`${value("year")}-${value("month")}-${value("day")}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}
/** Holding periods ending at the last completed session; Max stays inside the 15-year limit. */
const PERIODS = [["1M", 30], ["6M", 182], ["1Y", 365], ["3Y", 1095], ["5Y", 1826], ["Max", 5475]] as const;
const AMOUNTS = [["$1K", "1000"], ["$10K", "10000"], ["$100K", "100000"]] as const;
const chip = (active: boolean) => `rounded-full px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-40 ${active ? "bg-primary text-on-primary" : "bg-surface-container text-on-surface hover:bg-surface-container-high"}`;

function PeriodChips({ start, end, disabled, onPick }: { start: string; end: string; disabled: boolean; onPick: (start: string, end: string) => void }) {
  const last = priorDate(1);
  return <div className="flex flex-wrap gap-1.5" role="group" aria-label="Holding period">
    {PERIODS.map(([name, days]) => {
      const from = priorDate(1 + days);
      return <button key={name} type="button" disabled={disabled} aria-pressed={start === from && end === last} className={chip(start === from && end === last)} onClick={() => onPick(from, last)}>{name}</button>;
    })}
  </div>;
}

const input = "mt-2 w-full rounded-xl border border-outline-variant bg-surface-container-low px-3 py-2.5 font-mono text-xs text-on-surface focus:outline-primary";

export default function Backtest({ ticker, meta = null, refreshKey = 0 }: { ticker: string | null; meta?: Meta | null; refreshKey?: number }) {
  const benchmarks = meta?.comparison_benchmarks ?? [];
  const [start, setStart] = useState(() => priorDate(366));
  const [end, setEnd] = useState(() => priorDate(1));
  const [amount, setAmount] = useState("10000");
  const [explain, setExplain] = useState(false);
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<InvestmentBacktest | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; source: "input" | "request" } | null>(null);
  const generation = useRef(0);
  useEffect(() => {
    generation.current++; setResult(null); setError(null); setBusy(false);
    return () => { generation.current++; };
  }, [ticker]);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (refreshKey && result) void run();
  }, [refreshKey]);
  /** Runs with the form's values, or with a period or amount picked from a chip. */
  async function run(overrides: { start?: string; end?: string; amount?: string } = {}) {
    if (!ticker || busy) return;
    const from = overrides.start ?? start, to = overrides.end ?? end, capital = overrides.amount ?? amount;
    if (overrides.start) setStart(from);
    if (overrides.end) setEnd(to);
    if (overrides.amount) setAmount(capital);
    const amountError = numberInputError(capital, { min: 1, max: 1_000_000_000, step: 0.01 });
    if (!capital || amountError) { setError({ message: amountError || "Enter a starting investment.", source: "input" }); return; }
    if (from >= to) { setError({ message: "Start date must be before end date.", source: "input" }); return; }
    const requestId = ++generation.current;
    // The previous result stays on screen, dimmed, until the new one arrives.
    setBusy(true); setError(null);
    try {
      const data = await api.simulateInvestment(ticker, {
        start_date: from, end_date: to, investment: Number(capital),
        explain, question: explain ? question.trim() : "",
      });
      if (generation.current === requestId) { setResult(data); setEditing(false); }
    } catch (err) {
      const details = err instanceof ApiError && err.details && typeof err.details === "object"
        ? Object.values(err.details).flat().filter(value => typeof value === "string").join(" ") : "";
      if (generation.current === requestId) {
        setResult(null);
        setError({ message: details || (errorMessage(err, "Unable to run simulation.")), source: "request" });
      }
    } finally { if (generation.current === requestId) setBusy(false); }
  }
  const configuration = (<Panel className="backtest-config" title="Setup">
      {!ticker && <p className="mb-4 text-xs text-on-surface-variant">Choose a company in the sidebar to begin.</p>}
      <form onSubmit={event => { event.preventDefault(); void run(); }} id="backtest-configuration" className="space-y-4">
        <div><p className="mb-2 text-xs font-semibold">Holding period</p><PeriodChips start={start} end={end} disabled={busy} onPick={(from, to) => { setStart(from); setEnd(to); }} /></div>
        <label className="block text-xs font-semibold">Investment date<input className={input} type="date" required min="1900-01-01" max={end} value={start} disabled={busy} onChange={e => setStart(e.target.value)} /></label>
        <label className="block text-xs font-semibold">End date<input className={input} type="date" required min={start} max={priorDate(1)} value={end} disabled={busy} onChange={e => setEnd(e.target.value)} /></label>
        <label className="block text-xs font-semibold">Starting investment (USD)<GroupedNumberInput className={input} required min={1} max={1_000_000_000} step={0.01} value={amount} disabled={busy} onChange={setAmount} /></label>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Starting investment presets">{AMOUNTS.map(([name, value]) => <button key={name} type="button" disabled={busy} aria-pressed={Number(amount) === Number(value)} className={chip(Number(amount) === Number(value))} onClick={() => setAmount(value)}>{name}</button>)}</div>

      </form>
      {/* The benchmarks are fixed, so they are stated rather than drawn as options. */}
      {benchmarks.length > 0 && <p className="mt-4 text-xs text-on-surface-variant">Compared with {benchmarks.map((b, i) => <span key={b.symbol}>{i > 0 && (i === benchmarks.length - 1 ? " and " : ", ")}<span className="font-mono text-on-surface">{b.symbol}</span> ({b.role})</span>)}.</p>}
      <div className="mt-4 border-t border-outline-variant pt-4">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-primary" checked={explain} disabled={busy} onChange={e => setExplain(e.target.checked)} />Explain this result with Plutus</label>
        {explain && <>
          <label className="mt-3 block text-sm">Optional question about the result<input className={input} type="text" maxLength={1000} placeholder="e.g. What does the drawdown say about the holding period?" value={question} disabled={busy} onChange={e => setQuestion(e.target.value)} /></label>
          <p className="mt-2 text-xs text-on-surface-variant">Plutus describes what the finished simulation shows and looks up headlines published around each detected trough and crest to explain them. Where no coverage exists it may fall back on its training data, clearly marked unverified. Not a forecast.</p>
        </>}
      </div>
      <div className="mt-5"><button disabled={!ticker || busy} type="submit" form="backtest-configuration" className="w-full rounded-xl bg-ink px-4 py-3 text-xs font-semibold text-white disabled:opacity-50">{busy ? "Loading prices…" : result ? "Run again" : "Run simulation"}</button></div>
      <p className="mt-4 text-xs text-on-surface-variant">Buy and hold, up to 15 years, on daily closing prices. Excludes dividends, fees and taxes.</p>
    </Panel>);
  function reset() {
    generation.current++; setResult(null); setError(null); setBusy(false); setEditing(false);
    setStart(priorDate(366)); setEnd(priorDate(1)); setAmount("10000"); setQuestion(""); setExplain(false);
  }
  return <div className="backtest-page space-y-6">
    <header className="flex flex-wrap items-end justify-between gap-4" data-vt="backtest">
      <div className="min-w-0 space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight lg:text-3xl">Backtest</h1>
        <p className="max-w-3xl text-sm text-on-surface-variant">What a one-time investment{ticker ? ` in ${ticker}` : ""} would have become{benchmarks.length ? `, next to the same amount in ${benchmarks.map(b => b.symbol).join(" and ")}` : ""}.</p>
      </div>
      {result && <div className="flex gap-2">
        <button disabled={busy} onClick={() => downloadBacktest(result)} className="flex items-center gap-2 rounded-xl border border-outline-variant bg-surface px-3 py-2 text-xs font-medium disabled:opacity-40"><Icon name="file_download" size="xs" />Export CSV</button>
        <button disabled={busy} onClick={reset} className="flex items-center gap-2 rounded-xl bg-primary px-3 py-2 text-xs font-medium text-on-primary disabled:opacity-40"><Icon name="restart_alt" size="xs" />Start over</button>
      </div>}
    </header>
    {error?.source === "input" && <div role="alert"><ErrorNote message={error.message} /></div>}
    {busy && !result && <p role="status" className="text-sm text-on-surface-variant">Retrieving stock and benchmark records for your selected period…</p>}
    {result && result.ticker === ticker && <div className="backtest-toolbar flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border border-outline-variant/70 bg-surface px-4 py-3 text-sm shadow-sm" aria-label="Current simulation">
      <span className="font-mono text-xs font-semibold">{result.ticker}</span>
      <span className="font-mono text-xs tabular-nums">{money(result.investment)}</span>
      <span className="font-mono text-xs text-on-surface-variant">{result.entry_date} → {result.exit_date}</span>
      <PeriodChips start={start} end={end} disabled={busy} onPick={(from, to) => { void run({ start: from, end: to }); }} />
      {busy && <span className="text-xs text-on-surface-variant" role="status">Updating…</span>}
      <button type="button" onClick={() => setEditing(value => !value)} aria-expanded={editing} className="ml-auto flex items-center gap-1 rounded-full border border-outline-variant px-3 py-1.5 text-xs font-medium hover:bg-surface-container"><Icon name={editing ? "close" : "tune"} size="xs" />{editing ? "Close setup" : "Edit setup"}</button>
    </div>}
    {result && result.ticker === ticker ? <div aria-busy={busy} className={`transition-opacity ${busy ? "opacity-60" : ""}`}><Results key={`${result.entry_date}-${result.exit_date}-${result.investment}`} result={result} configuration={editing ? configuration : null} /></div> : <div className="grid gap-6 xl:grid-cols-12"><div className="xl:col-span-4">{configuration}</div><Panel className="xl:col-span-8" title={error?.source === "request" ? "Simulation status" : "Portfolio growth"}>{error?.source === "request" ? <BacktestIssue message={error.message} onRetry={() => { void run(); }} busy={busy} /> : <div className="flex min-h-80 flex-col items-center justify-center gap-4 text-center text-on-surface-variant"><Icon name="query_stats" className="text-primary" /><p>{busy ? "Loading prices for the period…" : "No simulation yet"}</p><p className="max-w-sm text-sm">Pick a holding period and amount, then select Run simulation.</p></div>}</Panel></div>}
  </div>;
}

function PlutusExplanation({ explanation: e, flashed }: { explanation: BacktestExplanation; flashed: number | null }) {
  if (e.status !== "ready") {
    return <Panel title="Plutus explanation">
      {e.status === "error" ? <ErrorNote message={e.message} />
        : <p className="text-sm text-on-surface-variant">{e.message} The simulation results below are unaffected.</p>}
    </Panel>;
  }
  const sections = [
    ["What the result shows", e.observations],
    ["What could mislead", e.cautions],
    ["Tensions in the figures", e.tensions],
  ] as const;
  return <Panel title="Plutus explanation">
    <p className="mb-2 text-sm text-on-surface-variant">{e.model} · {new Date(e.generated_at).toLocaleString()}{e.cached ? " · Cached" : ""}</p>
    <p className="text-base leading-relaxed">{e.summary}</p>
    <div className="mt-5 grid gap-5 lg:grid-cols-3">
      {sections.map(([title, points]) => points.length > 0 && <div key={title}>
        <h3 className="mb-2 text-sm font-semibold">{title}</h3>
        <ul className="space-y-2 text-sm">{points.map((p, i) => <li key={i}>{p.text}<span className="ml-1 text-on-surface-variant">{p.evidence_ids.map(id => `[${id}]`).join(" ")}</span></li>)}</ul>
      </div>)}
    </div>
    {e.context.length > 0 && <div className="mt-5 rounded-md border border-outline-variant bg-background p-4">
      <h3 className="text-sm font-semibold">Possible reasons for the moves</h3>
      <p className="mt-1 text-sm text-on-surface-variant">Entries marked <strong>Sourced</strong> cite headlines published around that move — open them to check. <strong>Unverified</strong> entries come from the model's training data with no source, and may be wrong or mis-dated. Confidence grades how well the event explains the move, not whether it happened.</p>
      <ul className="mt-3 space-y-3 text-sm">{e.context.map((item, i) => {
        const articles = item.evidence_ids.flatMap(id => {
          const record = e.evidence.find(r => r.id === id);
          const data = record?.data as { articles?: Array<{ headline: string; source: string | null; url: string | null }> } | undefined;
          return (data?.articles ?? []).map(a => ({ ...a, id }));
        });
        return <li key={i} id={`plutus-context-${i}`} className={`backtest-context rounded-md p-3 ${item.sourced ? "bg-surface-container-low" : "border border-dashed border-outline-variant"} ${flashed === i ? "is-flashed" : ""}`}>
          <div className="flex flex-wrap items-baseline gap-2">
            <span className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold ${item.sourced ? "bg-primary text-on-primary" : "border border-dashed border-error text-error"}`} aria-label={`Marker ${i + 1}`}>{i + 1}</span>
            <span className="rounded bg-surface-container px-2 py-0.5 font-mono text-xs">{item.approximate_date}</span>
            <span className={`rounded px-2 py-0.5 text-xs font-semibold ${item.sourced ? "bg-primary/15 text-primary" : "bg-error/10 text-error"}`}>{item.sourced ? "Sourced" : "Unverified"}</span>
            <span className="rounded bg-surface-container px-2 py-0.5 text-xs text-on-surface-variant">{item.confidence} confidence</span>
          </div>
          <p className="mt-2">{item.text}</p>
          {articles.length > 0 && <ul className="mt-2 space-y-1 text-xs text-on-surface-variant">{articles.slice(0, 4).map((a, j) => <li key={j}>
            {a.url ? <a href={a.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{a.headline}</a> : a.headline}
            {a.source ? ` · ${a.source}` : ""}
          </li>)}</ul>}
        </li>;
      })}</ul>
    </div>}
    {e.limitations.length > 0 && <div className="mt-5">
      <h3 className="text-sm font-semibold">What this cannot tell you</h3>
      <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-on-surface-variant">{e.limitations.map((item, i) => <li key={i}>{item}</li>)}</ul>
    </div>}
    <details className="mt-5 border-t border-outline-variant pt-3">
      <summary className="cursor-pointer text-sm text-primary">Inspect evidence used ({e.evidence.length} records)</summary>
      <div className="mt-3 space-y-2">{e.evidence.map(item => <details key={item.id} className="rounded border border-outline-variant p-2">
        <summary className="cursor-pointer text-sm">[{item.id}] {item.label}</summary>
        <pre className="mt-2 whitespace-pre-wrap break-words text-xs text-on-surface-variant">{JSON.stringify(item.data, null, 2)}</pre>
      </details>)}</div>
    </details>
    <p className="mt-4 text-sm text-on-surface-variant">AI-generated description of a completed simulation. Findings are derived from the cited evidence; reasons for the moves are cited to published headlines where news coverage exists, and marked unverified where it does not. Not a forecast and not a recommendation. Past results do not indicate future performance.</p>
  </Panel>;
}

type Highlight = "drawdown" | `vs:${string}`;

function Results({ result: r, configuration }: { result: InvestmentBacktest; configuration: ReactNode }) {
  const [selected, setSelected] = useState(r.curve.length - 1);
  const [page, setPage] = useState(0);
  const row = r.curve[selected];
  const [mode, setMode] = useState<"value" | "return_pct">("value");
  const modeSwitch = useSegmentIndicator<HTMLDivElement>(mode);
  // A card shows its figure on the chart while hovered or focused; a click pins it.
  const [hovered, setHovered] = useState<Highlight | null>(null);
  const [pinned, setPinned] = useState<Highlight | null>(null);
  const highlight = hovered ?? pinned;
  const [measuring, setMeasuring] = useState(false);
  const [range, setRange] = useState<[number, number] | null>(null);
  const [flashed, setFlashed] = useState<number | null>(null);
  // Derived once per run: moving through the period must not rebuild thousands of points.
  const { series, dates, span, markers } = useMemo(() => {
    const series = [
      { name: r.ticker, color: "text-primary", values: r.curve },
      ...r.benchmarks.map((b, i) => ({ name: b.symbol, color: i === 0 ? "text-secondary" : "text-caution", values: r.curve.map(p => p.comparisons[b.symbol]) })),
    ];
    const dates = r.curve.map(p => p.date);
    const explanation = r.explanation?.status === "ready" ? r.explanation : null;
    const markers = (explanation?.context ?? []).flatMap((item, i) => {
      const index = sessionForDate(dates, item.approximate_date);
      return index === null ? [] : [{ number: i + 1, context: i, index, sourced: item.sourced, text: item.text }];
    });
    return { series, dates, span: drawdownSpan(r.curve), markers };
  }, [r]);
  const hasCagr = r.annualized_return !== null || r.benchmarks.some(b => b.annualized_return !== null);
  const summaries = [{ symbol: r.ticker, final_value: r.final_value, profit_loss: r.profit_loss, total_return: r.total_return, annualized_return: r.annualized_return, max_drawdown: r.max_drawdown }, ...r.benchmarks];
  const linked = (id: Highlight) => ({
    active: highlight === id, pinned: pinned === id,
    onHover: (on: boolean) => setHovered(on ? id : null),
    onPin: () => setPinned(current => current === id ? null : id),
  });
  function openMarker(context: number) {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    document.getElementById(`plutus-context-${context}`)?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "center" });
    setFlashed(context);
    window.setTimeout(() => setFlashed(current => current === context ? null : current), 1600);
  }
  const measured = range && range[0] !== range[1] ? [Math.min(...range), Math.max(...range)] as const : null;
  return <>
    {/* Four cards, or five when the run is long enough for CAGR; the fifth fills a row on phones. */}
    <div className={`grid grid-cols-2 gap-3 ${r.annualized_return !== null ? "lg:grid-cols-5" : "lg:grid-cols-4"}`}>
      <Kpi label="Ending balance" value={compactMoney(r.final_value)} sub={`${pct(r.total_return)} return · Started ${compactMoney(r.investment)}`} />
      {r.annualized_return !== null && <Kpi label="Yearly return (CAGR)" value={pct(r.annualized_return)} sub="Compounded over the holding period" />}
      {r.benchmarks.map(b => <Kpi key={b.symbol} label={`${b.excess_return >= 0 ? "Ahead of" : "Behind"} ${b.symbol}`} value={`${b.excess_return > 0 ? "+" : b.excess_return < 0 ? "−" : ""}${Math.abs(b.excess_return * 100).toFixed(1)} pts`} color={b.excess_return < 0 ? "text-error" : "text-primary"} sub={`${b.symbol} returned ${pct(b.total_return)}, ending at ${compactMoney(b.final_value)}`} link={linked(`vs:${b.symbol}`)} />)}
      <Kpi label="Worst drop" value={pct(r.max_drawdown)} color="text-error" sub="Largest fall from a previous high" link={span ? linked("drawdown") : undefined} className={r.annualized_return !== null ? "col-span-2 lg:col-span-1" : ""} />
    </div>
    <div className="grid min-w-0 gap-6 xl:grid-cols-12">
    {configuration && <div className="min-w-0 xl:col-span-4">{configuration}</div>}
    <Panel className={`min-w-0 ${configuration ? "xl:col-span-8" : "xl:col-span-12"}`} title="Portfolio growth">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-on-surface-variant">{formatNumber(r.trading_sessions)} trading days</p>
        <div className="flex flex-wrap gap-2">
          <div ref={modeSwitch.group} className="relative flex rounded-full bg-surface-container p-1" role="group" aria-label="Chart units">
            <span ref={modeSwitch.indicator} className="seg-indicator seg-pill is-round" aria-hidden="true" />
            {([['value', 'Dollar value'], ['return_pct', 'Return %']] as const).map(([value, name]) => <button key={value} type="button" aria-pressed={mode === value} onClick={() => setMode(value)} className={`relative z-[1] rounded-full px-3 py-1.5 text-sm transition-colors ${mode === value ? "font-medium text-on-surface" : "text-on-surface-variant hover:text-on-surface"}`}>{name}</button>)}
          </div>
          <button type="button" aria-pressed={measuring} onClick={() => { setMeasuring(value => !value); setRange(null); }} className={`flex items-center gap-1 rounded-full px-3 py-2 text-sm ${measuring ? "bg-ink text-white" : "bg-surface-container"}`}><Icon name="straighten" size="xs" />Measure</button>
        </div>
      </div>
      <ComparisonChart series={series} field={mode} dates={dates} selected={selected} onSelect={setSelected}
        highlight={highlight} span={span} markers={markers} onMarker={openMarker}
        measuring={measuring} range={range} onRange={setRange} />
      {measuring ? <div className="mt-3 flex flex-wrap items-center gap-4 rounded-xl bg-surface-container-low p-4 text-sm" aria-live="polite">
        {measured ? <><strong>{dates[measured[0]]} → {dates[measured[1]]} · {formatNumber(measured[1] - measured[0])} sessions</strong>
          {series.map((s, i) => { const change = s.values[measured[1]].value / s.values[measured[0]].value - 1; return <span key={i} className={s.color}>{s.name}: {change > 0 ? "+" : ""}{pct(change)}</span>; })}
          <button type="button" className="ml-auto text-xs text-primary hover:underline" onClick={() => setRange(null)}>Clear</button></>
          : <span className="text-on-surface-variant">Drag across the chart to measure the change between two sessions.</span>}
      </div> : <>
        <label className="mt-3 block text-sm">Move through the period<input type="range" className="mt-2 w-full accent-primary" min="0" max={r.curve.length - 1} value={selected} onChange={e => setSelected(Number(e.target.value))} aria-valuetext={`${row.date}: ${money(row.value)}`} /></label>
        <div className="mt-3 flex flex-wrap gap-4 rounded-xl bg-surface-container-low p-4 text-sm" aria-live="polite"><strong>{row.date}</strong>{series.map((s, i) => <span key={i} className={s.color}>{s.name}: {money(s.values[selected].value)} ({pct(s.values[selected].return_pct)})</span>)}</div>
      </>}
      <p className="mt-3 text-xs text-on-surface-variant">Hover or select the cards marked with an eye to see them on the chart.{markers.length > 0 && " Numbered markers are Plutus’s possible reasons for the moves; select one to read it."}</p>
    </Panel>
    <Panel className="backtest-drawdown xl:col-span-12" title="Drops from previous highs">
      <ComparisonChart series={series} field="drawdown" dates={dates} selected={selected} onSelect={setSelected} span={span} />
      <div className="mt-3 flex flex-wrap gap-4 text-sm"><span>{row.date}</span>{series.map((s, i) => <span key={i} className={s.color}>{s.name}: {pct(s.values[selected].drawdown)}</span>)}</div>
      <p className="mt-3 text-xs text-on-surface-variant">0% means the investment was at its highest value so far. Highs are counted from the investment date.</p>
    </Panel>
    <Panel className="min-w-0 xl:col-span-7" title="Side-by-side comparison">
      {/* A CAGR column of dashes says nothing, so it appears only once the run is long enough. */}
      <div className="overflow-x-auto"><table className="w-full min-w-[520px] text-left text-sm"><thead><tr className="border-b border-outline-variant">{['Investment', 'Ending value', 'Profit / loss', 'Return', ...(hasCagr ? ['CAGR'] : []), 'Worst drop'].map(h => <th key={h} className="py-3 pr-4">{h}</th>)}</tr></thead><tbody>{summaries.map((s, i) => <tr key={i} className="border-b border-outline-variant/40"><th className={`py-4 pr-4 ${series[i].color}`}>{s.symbol}</th><td>{money(s.final_value)}</td><td>{money(s.profit_loss)}</td><td>{pct(s.total_return)}</td>{hasCagr && <td>{s.annualized_return === null ? "—" : pct(s.annualized_return)}</td>}<td>{pct(s.max_drawdown)}</td></tr>)}</tbody></table></div>
      <p className="mt-3 text-xs text-on-surface-variant">Same amount and period for each.{hasCagr ? "" : " CAGR appears for runs of a year or more."}</p>
    </Panel>
    <Panel className="min-w-0 xl:col-span-5" title="Monthly returns">
      <MonthlyReturns series={series} dates={dates} />
      <p className="mt-3 text-xs text-on-surface-variant">First and last months may be partial. Each month starts at the previous included month-end close; the first starts at entry.</p>
    </Panel>
    {r.explanation && <div className="xl:col-span-12"><PlutusExplanation explanation={r.explanation} flashed={flashed} /></div>}
    <details className="rounded-3xl border border-outline-variant bg-surface xl:col-span-12"><summary className="cursor-pointer px-6 py-4 text-sm font-semibold">Price trend at the start and end <span className="font-normal text-on-surface-variant">· {label(r.entry_outlook.label)} → {label(r.exit_outlook.label)}</span></summary><div className="px-6 pb-6">
      <div className="grid gap-4 sm:grid-cols-2">
        {([['Before investing', r.entry_outlook], ['At the end', r.exit_outlook]] as const).map(([title, o]) => <div key={title} className="rounded-md border border-outline-variant p-4"><p className="text-sm text-on-surface-variant">{title} · {o.as_of ?? "No earlier history"}</p><p className="mt-2 text-xl font-semibold">{label(o.label)}</p><p className="mt-2 text-sm">20-session average: {o.sma20 === null ? "—" : money(o.sma20)} · 60-session average: {o.sma60 === null ? "—" : money(o.sma60)}</p></div>)}
      </div>
      <p className="mt-4 text-sm leading-relaxed text-on-surface-variant">{r.outlook_methodology}</p>
    </div></details>
    <details className="rounded-3xl border border-outline-variant bg-surface xl:col-span-12"><summary className="cursor-pointer px-6 py-4 text-sm font-semibold">Daily records <span className="font-normal text-on-surface-variant">· {formatNumber(r.trading_sessions)} trading days</span></summary><Panel>
      <button onClick={() => downloadBacktest(r)} className="mb-3 text-sm text-primary hover:underline">Download as CSV</button>
      <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b border-outline-variant"><th className="py-2">Date</th><th>Adjusted close</th><th>Portfolio</th>{r.benchmarks.map(b => <th key={b.symbol}>{b.symbol}</th>)}<th>Return</th><th>Trend at close</th></tr></thead><tbody>{r.curve.slice(page * 50, (page + 1) * 50).map(point => <tr key={point.date} className="border-b border-outline-variant/40"><td className="py-2 pr-3">{point.date}</td><td>{money(point.close)}</td><td>{money(point.value)}</td>{r.benchmarks.map(b => <td key={b.symbol}>{money(point.comparisons[b.symbol].value)}</td>)}<td>{pct(point.return_pct)}</td><td>{label(point.outlook)}</td></tr>)}</tbody></table></div>
      <div className="mt-4 flex items-center justify-between text-sm"><button className="text-primary disabled:opacity-40" disabled={page === 0} onClick={() => setPage(n => n - 1)}>Previous</button><span>Page {page + 1} of {Math.ceil(r.curve.length / 50)}</span><button className="text-primary disabled:opacity-40" disabled={(page + 1) * 50 >= r.curve.length} onClick={() => setPage(n => n + 1)}>Next</button></div>
    </Panel>
    </details>
    <Panel className="xl:col-span-12" title="Method and data">
      <p className="text-sm leading-relaxed text-on-surface-variant">{r.methodology}</p>
      {!!r.warnings.length && <ul className="mt-3 list-inside list-disc space-y-1 text-sm">{r.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>}
      <p className="mt-3 text-sm text-on-surface-variant">Source: Twelve Data · USD · Split-adjusted prices, excluding dividend returns.</p>
      {r.retrieval.map(source => <p key={source.symbol} className="mt-1 text-sm text-on-surface-variant">{source.symbol}: retrieved {new Date(source.fetched_at).toLocaleString()}{source.cached ? " (cached)" : ""}</p>)}
    </Panel>
    </div>
  </>;
}

/** Each month's change per line, newest first. Kept apart so moving the cursor leaves it alone. */
const MonthlyReturns = memo(function MonthlyReturns({ series, dates }: { series: Series[]; dates: string[] }) {
  const months = new Map<string, { start: number; end: number }>();
  dates.forEach((date, i) => { const key = date.slice(0, 7); const prior = months.get(key); months.set(key, { start: prior?.start ?? Math.max(0, i - 1), end: i }); });
  return <div className="max-h-80 overflow-auto"><table className="w-full text-left text-sm"><thead className="sticky top-0 bg-surface"><tr><th className="whitespace-nowrap p-3">Month</th>{series.map((s, i) => <th key={i} className={`p-3 ${s.color}`}>{s.name}</th>)}</tr></thead><tbody>{[...months].reverse().map(([month, range]) => <tr key={month}><th className="whitespace-nowrap p-3 font-normal">{month}</th>{series.map((s, i) => { const value = s.values[range.end].value / s.values[range.start].value - 1; return <td key={i} className="p-1"><div className={`rounded-md p-3 font-mono ${value > 0 ? "bg-primary/10 text-primary" : value < 0 ? "bg-error/10 text-error" : "bg-surface-container"}`}>{value > 0 ? "+" : ""}{pct(value)}</div></td>; })}</tr>)}</tbody></table></div>;
});

type Series = { name: string; color: string; values: Array<{ value: number; return_pct: number; drawdown: number }> };
type ChartMarker = { number: number; context: number; index: number; sourced: boolean; text: string };

function ComparisonChart({ series, field, dates, selected, onSelect, highlight = null, span = null, markers = [], onMarker, measuring = false, range = null, onRange }: {
  series: Series[];
  field: "value" | "return_pct" | "drawdown"; dates: string[]; selected: number; onSelect: (index: number) => void;
  /** A summary card being looked at: the drawdown span, or the gap to one benchmark. */
  highlight?: Highlight | null;
  span?: ReturnType<typeof drawdownSpan>;
  markers?: ChartMarker[];
  onMarker?: (context: number) => void;
  measuring?: boolean;
  range?: [number, number] | null;
  onRange?: (range: [number, number] | null) => void;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const anchor = useRef<number | null>(null);
  const index = hover ?? selected;
  // Everything below depends on the run and the units, not the cursor, so moving through the
  // period or hovering redraws only the cursor rather than thousands of points per line.
  const bottom = field === "drawdown" ? 150 : 290;
  // Markers sit in a band above the plot, so it starts lower when there are any.
  const top = markers.length ? 44 : 25;
  const { y, ticks, format, left, x } = useMemo(() => {
    let low = field === "value" ? Infinity : 0, high = 0;
    for (const s of series) for (const p of s.values) { low = Math.min(low, p[field]); high = Math.max(high, p[field]); }
    const pad = Math.max((high - low) * .03, field === "value" ? 1 : .005);
    const { scale: y, ticks, decimals } = niceValueAxis(low - pad, high + pad, [bottom, top], field === "drawdown" ? 3 : 5);
    // Returns are fractions, so a 0.05 step is a whole percent.
    const format = (v: number) => field === "value" ? formatCompactUSD(v) : formatPct(v, Math.max(0, decimals - 2));
    const left = Math.max(80, ...ticks.map(v => format(v).length * 8 + 16));
    const x = scaleLinear().domain([0, Math.max(1, dates.length - 1)]).range([left, 970]);
    return { y, ticks, format, left, x };
  }, [series, field, dates.length, bottom, top]);
  const toIndex = (event: React.PointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(dates.length - 1, Math.round(x.invert((event.clientX - bounds.left) / bounds.width * 1000))));
  };
  const benchmark = highlight?.startsWith("vs:") ? series.findIndex(s => s.name === highlight.slice(3)) : -1;
  const showSpan = span && (field === "drawdown" || highlight === "drawdown");
  const spanEnd = span ? span.recovery ?? dates.length - 1 : 0;
  const measured = range && range[0] !== range[1] ? [Math.min(...range), Math.max(...range)] : null;
  // Each line's screen positions glide to the new units when the field changes.
  const targets = useMemo(() => series.map((s, i) => ({ key: String(i), value: s.values.map(p => y(p[field])) })), [series, field, y]);
  const morph = useMorph(targets, field);
  const py = series.map((_, i) => morph.values.get(String(i))!);
  // At rest the morph hands back `targets` itself, so the line paths are built once per run.
  const paths = useMemo(() => py.map(line => line.map((v, j) => `${j ? "L" : "M"}${x(j)},${v}`).join("")),
    [morph.morphing ? py : targets, x]);
  const gaps = useMemo(() => benchmark > 0 ? gapAreas(series[0].values.map(p => p[field]), series[benchmark].values.map(p => p[field]), x, y) : [],
    [series, benchmark, field, x, y]);
  const months = useMemo(() => monthTicks(dates), [dates]);
  return <>
    <div className="mb-3 flex flex-wrap gap-5 text-sm">{series.map((s, i) => <span key={i} className={s.color}>{i === 0 ? "━━" : i === 1 ? "┄┄" : "····"} {s.name}</span>)}</div>
    <svg viewBox={`0 0 1000 ${bottom + 40}`} role="img" aria-label={`${field === "drawdown" ? "Drawdown" : field === "value" ? "Investment value" : "Cumulative return"}: ${series.map(s => s.name).join(', ')}`}
      className={`backtest-chart w-full ${measuring ? "touch-none cursor-crosshair select-none" : "touch-pan-y"}`}
      onPointerDown={event => {
        if (!measuring) return;
        // A drag that starts on an axis label measures rather than selecting its text.
        event.preventDefault();
        const i = toIndex(event);
        anchor.current = i;
        event.currentTarget.setPointerCapture(event.pointerId);
        onRange?.([i, i]);
      }}
      onPointerMove={event => {
        const i = toIndex(event);
        setHover(i);
        if (measuring && anchor.current !== null) onRange?.([anchor.current, i]);
      }}
      onPointerUp={() => { anchor.current = null; }}
      onPointerLeave={() => setHover(null)} onClick={() => { if (!measuring && hover != null) onSelect(hover); }}>
      {/* Annotations hold still at their new places, so they step aside while the lines move. */}
      <g className={`backtest-overlays ${morph.morphing ? "is-morphing" : ""}`}>
      {showSpan && <g className="backtest-span text-error">
        <rect x={x(span.peak)} y={top} width={Math.max(2, x(spanEnd) - x(span.peak))} height={bottom - top} fill="currentColor" opacity={field === "drawdown" && highlight !== "drawdown" ? .06 : .12} />
        <line x1={x(span.trough)} x2={x(span.trough)} y1={top} y2={bottom} stroke="currentColor" strokeDasharray="3 4" opacity=".6" />
        <text x={Math.min(x(span.peak) + 8, 820)} y={top + 16} fontSize="12" fill="currentColor" fontWeight="600">
          {pct(span.depth)} · {span.recovery === null ? "not recovered by the end" : `recovered in ${formatNumber(span.recovery - span.peak)} sessions`}
        </text>
      </g>}
      </g>
      <g key={field} className="backtest-axis">{ticks.map(v => { return <g key={v}><line x1={left} x2="970" y1={y(v)} y2={y(v)} stroke="currentColor" opacity=".12"/><text x={left - 10} y={y(v)+4} textAnchor="end" fill="currentColor" fontSize="12">{format(v)}</text></g>; })}</g>
      {y.domain()[0] <= 0 && <line x1={left} x2="970" y1={y(0)} y2={y(0)} stroke="currentColor" opacity=".3" />}
      <g className={`backtest-overlays ${morph.morphing ? "is-morphing" : ""}`}>
      {benchmark > 0 && <g className="backtest-gap" aria-hidden="true">{gaps.map((area, i) =>
        <path key={i} d={area.d} className={area.ahead ? "text-primary" : "text-error"} fill="currentColor" opacity=".18" />)}</g>}
      {measured && <g className="text-primary">
        <rect x={x(measured[0])} y={top} width={Math.max(1, x(measured[1]) - x(measured[0]))} height={bottom - top} fill="currentColor" opacity=".1" />
        {measured.map(i => <line key={i} x1={x(i)} x2={x(i)} y1={top} y2={bottom} stroke="currentColor" opacity=".7" />)}
        <text x={(x(measured[0]) + x(measured[1])) / 2} y={top + 16} textAnchor="middle" fontSize="12" fontWeight="600" fill="currentColor">
          {(() => { const v = series[0].values; const change = v[measured[1]].value / v[measured[0]].value - 1; return `${change > 0 ? "+" : ""}${pct(change)} · ${formatNumber(measured[1] - measured[0])} sessions`; })()}
        </text>
      </g>}
      </g>
      {series.map((s, i) => <g key={i} className={s.color} opacity={benchmark > 0 && i !== 0 && i !== benchmark ? .3 : 1}><path d={paths[i]} stroke="currentColor" fill="none" strokeWidth="2.5" strokeDasharray={i === 1 ? "8 5" : i === 2 ? "2 4" : undefined}/><circle cx={x(index)} cy={py[i][index]} r="4" fill="currentColor"/></g>)}
      <line x1={x(index)} x2={x(index)} y1={top} y2={bottom} stroke="currentColor" opacity=".4"/>
      {markers.map(m => <g key={m.number} role="button" tabIndex={0} className={`backtest-marker ${m.sourced ? "text-primary" : "text-error"}`}
        aria-label={`Plutus marker ${m.number}, ${dates[m.index]}${m.sourced ? "" : ", unverified"}: ${m.text}`}
        onPointerDown={event => event.stopPropagation()}
        onClick={event => { event.stopPropagation(); onMarker?.(m.context); }}
        onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onMarker?.(m.context); } }}>
        <title>{`${dates[m.index]}${m.sourced ? "" : " · unverified"}: ${m.text}`}</title>
        <line x1={x(m.index)} x2={x(m.index)} y1={top - 8} y2={bottom} stroke="currentColor" strokeDasharray={m.sourced ? "2 3" : "4 4"} opacity=".45" />
        <circle cx={x(m.index)} cy={top - 18} r="10" fill={m.sourced ? "currentColor" : "rgb(var(--color-surface))"} stroke="currentColor" strokeWidth="1.5" strokeDasharray={m.sourced ? undefined : "3 2"} />
        <text x={x(m.index)} y={top - 14} textAnchor="middle" fontSize="11" fontWeight="700" fill={m.sourced ? "rgb(var(--color-on-primary))" : "currentColor"}>{m.number}</text>
      </g>)}
      {months.map(t => <text key={t.index} x={x(t.index)} y={bottom + 30} textAnchor={t.anchor} fontSize="12" fill="currentColor">{t.label}</text>)}
    </svg>
  </>;
}

type KpiLink = { active: boolean; pinned: boolean; onHover: (on: boolean) => void; onPin: () => void };

function Kpi({ label, value, sub, color = "text-on-surface", link, className = "" }: { label: string; value: string; sub: string; color?: string; link?: KpiLink; className?: string }) {
  const body = <><p className="flex items-center justify-between gap-2 text-[11px] font-medium uppercase tracking-wide text-on-surface-variant"><span className="min-w-0 truncate">{label}</span>{link && <Icon name={link.pinned ? "keep" : "visibility"} size="xs" className={link.active ? "text-primary" : "opacity-50"} />}</p><p className={`mt-2 overflow-x-auto whitespace-nowrap font-mono text-lg font-semibold tabular-nums ${color}`}>{value}</p><p className="mt-2 text-[11px] leading-relaxed text-on-surface-variant">{sub}</p></>;
  if (!link) return <div className={`min-w-0 rounded-2xl border border-outline-variant/70 bg-surface p-4 shadow-sm ${className}`}>{body}</div>;
  return <button type="button" aria-pressed={link.pinned} title={link.pinned ? "Unpin from the chart" : "Show on the chart; select to pin"}
    onMouseEnter={() => link.onHover(true)} onMouseLeave={() => link.onHover(false)} onFocus={() => link.onHover(true)} onBlur={() => link.onHover(false)} onClick={link.onPin}
    className={`backtest-kpi min-w-0 rounded-2xl border bg-surface p-4 text-left shadow-sm ${link.active ? "border-primary/60 ring-2 ring-primary/20" : "border-outline-variant/70"} ${className}`}>{body}</button>;
}

function downloadBacktest(r: InvestmentBacktest) {
  const symbols = [r.ticker, ...r.benchmarks.map(b => b.symbol)];
  const rows = [["Date", ...symbols.flatMap(s => [`${s} value`, `${s} return`, `${s} drawdown`])], ...r.curve.map(p => [p.date, ...[p, ...r.benchmarks.map(b => p.comparisons[b.symbol])].flatMap(v => [v.value, v.return_pct, v.drawdown])])];
  const url = URL.createObjectURL(new Blob([rows.map(row => row.join(",")).join("\n")], { type: "text/csv" }));
  const link = document.createElement("a"); link.href = url; link.download = `${symbols.join("-")}-backtest.csv`; link.click(); URL.revokeObjectURL(url);
}
