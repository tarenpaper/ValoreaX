import { useMemo, useRef, useState } from "react";
import { scaleLinear } from "d3-scale";
import { monthTicks, niceValueAxis } from "../chartAxes";
import { formatCompactUSD, formatNumber, formatPct } from "../format";
import { drawdownSpan, gapAreas } from "./backtestChart";
import { useMorph } from "./motion";

/** A summary card being looked at: the drawdown span, or the gap to one benchmark. */
export type Highlight = "drawdown" | `vs:${string}`;

export type Series = { name: string; color: string; values: Array<{ value: number; return_pct: number; drawdown: number }> };
export type ChartMarker = { number: number; context: number; index: number; sourced: boolean; text: string };

export default function ComparisonChart({ series, field, dates, selected, onSelect, highlight = null, span = null, markers = [], onMarker, measuring = false, range = null, onRange }: {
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
          {formatPct(span.depth, 2)} · {span.recovery === null ? "not recovered by the end" : `recovered in ${formatNumber(span.recovery - span.peak)} sessions`}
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
          {(() => { const v = series[0].values; const change = v[measured[1]].value / v[measured[0]].value - 1; return `${change > 0 ? "+" : ""}${formatPct(change, 2)} · ${formatNumber(measured[1] - measured[0])} sessions`; })()}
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
