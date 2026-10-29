import { useState } from "react";
import { arc, pie, type PieArcDatum } from "d3-shape";
import type { ValuedAsset } from "./types";
import { formatCompactUSD, formatPct, formatUSD } from "../../format";
import { useMorph } from "../../components/motion";

const MAX_SLICES = 6;
const RADIUS = 76;
const RING = 35;
const ACTIVE_RING = 40;

type Slice = { key: string; label: string; value: number; assets: ValuedAsset[] };

/** Slices keep the breakdown's order, clockwise from twelve o'clock, with a hairline gap between them. */
const layoutSlices = pie<Slice>().value(slice => slice.value).sort(null).padAngle(0.012);
const sliceArc = (ring: number) => arc<PieArcDatum<Slice>>().innerRadius(RADIUS - ring / 2).outerRadius(RADIUS + ring / 2).cornerRadius(1.5);
const restingArc = sliceArc(RING);
const activeArc = sliceArc(ACTIVE_RING);

/** A pie can represent only positive contributions; negative rNPV is reconciled below it. */
export function buildDrugValueBreakdown(assets: ValuedAsset[]) {
  const positive = assets.filter(asset => asset.rnpv != null && Number.isFinite(asset.rnpv) && asset.rnpv > 0)
    .sort((a, b) => (b.rnpv ?? 0) - (a.rnpv ?? 0));
  const negative = assets.filter(asset => asset.rnpv != null && Number.isFinite(asset.rnpv) && asset.rnpv < 0);
  const positiveTotal = positive.reduce((sum, asset) => sum + (asset.rnpv ?? 0), 0);
  const deductions = negative.reduce((sum, asset) => sum + Math.abs(asset.rnpv ?? 0), 0);
  const named = positive.slice(0, MAX_SLICES).map((asset, index): Slice => ({
    key: `asset-${asset.provenance?.id ?? index}`,
    label: asset.name,
    value: asset.rnpv ?? 0,
    assets: [asset],
  }));
  const remainder = positive.slice(MAX_SLICES);
  const slices: Slice[] = remainder.length ? [...named, {
    key: "other", label: `Other ${remainder.length} drug${remainder.length === 1 ? "" : "s"}`,
    value: remainder.reduce((sum, asset) => sum + (asset.rnpv ?? 0), 0), assets: remainder,
  }] : named;
  return { slices, positiveTotal, deductions, net: positiveTotal - deductions, negative };
}

export default function DrugValueChart({ assets, filtered, onInspect }: {
  assets: ValuedAsset[];
  filtered: boolean;
  onInspect: (asset: ValuedAsset) => void;
}) {
  const { slices, positiveTotal, deductions, net, negative } = buildDrugValueBreakdown(assets);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const selected = slices.find(slice => slice.key === selectedKey) ?? null;
  const active = slices.find(slice => slice.key === (hoveredKey ?? selectedKey)) ?? null;
  // When the model is re-valued, each slice glides from its old angles to its new ones; a new
  // slice grows out of its own start angle.
  const pies = positiveTotal > 0 ? layoutSlices(slices) : [];
  const angles = useMorph(
    pies.map(datum => ({ key: datum.data.key, value: [datum.startAngle, datum.endAngle] })),
    pies.map(datum => `${datum.data.key}:${datum.startAngle.toFixed(4)}:${datum.endAngle.toFixed(4)}`).join("|"),
    ([start]) => [start, start],
  );

  return <div className="valuation-drug-chart">
    <h4 className="text-[13px] font-semibold text-on-surface-variant">Drug value mix <span className="font-normal text-on-surface-variant">· share of positive risk-adjusted value</span></h4>
    {positiveTotal > 0 ? <>
      <div className="valuation-chart-grid mt-5">
        <div className="valuation-donut-wrap">
          <svg className="valuation-donut" viewBox="0 0 220 220" aria-hidden="true">
            <circle cx="110" cy="110" r={RADIUS} fill="none" stroke="rgb(var(--color-surface-container))" strokeWidth={RING} />
            <g transform="translate(110 110)">
              {pies.map(datum => {
                const slice = datum.data;
                const [startAngle, endAngle] = angles.values.get(slice.key) ?? [datum.startAngle, datum.endAngle];
                const shown = { ...datum, startAngle, endAngle };
                return <path key={slice.key} className={`valuation-donut-slice valuation-slice-${datum.index + 1}${active && active.key !== slice.key ? " is-muted" : ""}`}
                  d={(active?.key === slice.key ? activeArc : restingArc)(shown) ?? undefined}
                  onMouseEnter={() => setHoveredKey(slice.key)} onMouseLeave={() => setHoveredKey(null)}
                  onClick={() => setSelectedKey(selectedKey === slice.key ? null : slice.key)}>
                  <title>{`${slice.label}: ${formatCompactUSD(slice.value)} (${formatPct(slice.value / positiveTotal, 1)})`}</title>
                </path>;
              })}
            </g>
          </svg>
          <div className="valuation-donut-center" aria-live="polite">
            <span className="text-[11px] text-on-surface-variant">{active ? formatPct(active.value / positiveTotal, 1) + " of positive" : "Positive drug value"}</span>
            <strong className="mt-1 font-mono text-xl tracking-tight" title={formatUSD(active?.value ?? positiveTotal)}>{formatCompactUSD(active?.value ?? positiveTotal)}</strong>
            {active && <span className="mt-1 max-w-[135px] truncate text-[11px] text-on-surface-variant" title={active.label}>{active.label}</span>}
          </div>
        </div>
        <div className="valuation-chart-legend" role="group" aria-label="Select a drug contribution">
          {slices.map((slice, index) => <button key={slice.key} type="button"
            className="valuation-chart-legend-row" aria-pressed={selectedKey === slice.key}
            onMouseEnter={() => setHoveredKey(slice.key)} onMouseLeave={() => setHoveredKey(null)}
            onFocus={() => setHoveredKey(slice.key)} onBlur={() => setHoveredKey(null)}
            onClick={() => setSelectedKey(selectedKey === slice.key ? null : slice.key)}>
            <span className={`valuation-legend-dot valuation-slice-${index + 1}`} aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-left text-xs font-medium" title={slice.label}>{slice.label}</span>
            <span className="font-mono text-xs tabular-nums" title={formatUSD(slice.value)}>{formatCompactUSD(slice.value)}</span>
            <span className="w-12 text-right font-mono text-[11px] tabular-nums text-on-surface-variant">{formatPct(slice.value / positiveTotal, 1)}</span>
          </button>)}
        </div>
      </div>
      {selected && <div className="valuation-chart-detail mt-4 rounded-xl bg-surface-container-low p-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs font-semibold">{selected.label}</span><span className="font-mono text-xs" title={formatUSD(selected.value)}>{formatCompactUSD(selected.value)}</span></div>
        {selected.assets.length === 1 ? <button type="button" className="valuation-text-button mt-2" onClick={() => onInspect(selected.assets[0])}>Inspect model and assumptions →</button>
          : <div className="valuation-chart-other mt-2" role="list" aria-label="Other drug contributions">{selected.assets.map((asset, index) => <div key={asset.provenance?.id ?? `${asset.name}-${index}`} role="listitem" className="flex items-center justify-between gap-2 border-t border-outline-variant py-2 text-xs"><button type="button" className="valuation-text-button min-w-0 truncate text-left" onClick={() => onInspect(asset)}>{asset.name}</button><span className="shrink-0 font-mono" title={formatUSD(asset.rnpv)}>{formatCompactUSD(asset.rnpv)}</span></div>)}</div>}
      </div>}
    </> : <div className="mt-5 rounded-xl border border-dashed border-outline-variant px-4 py-8 text-center text-xs text-on-surface-variant">No positive drug rNPV to chart. Switch to the drug list to inspect individual models.</div>}
    {/* Positive, negative and net only differ when a drug subtracts value; otherwise the centre says it all. */}
    {deductions > 0 && <div className="valuation-chart-reconcile mt-5 border-t border-outline-variant pt-4 text-xs">
      <div className="flex items-center justify-between gap-3 text-on-surface-variant"><span>Positive drug value</span><span className="font-mono text-on-surface" title={formatUSD(positiveTotal)}>{formatCompactUSD(positiveTotal)}</span></div>
      {deductions > 0 && <details className="mt-2"><summary className="flex cursor-pointer items-center justify-between gap-3 text-caution"><span>Negative rNPV · {negative.length} drug{negative.length === 1 ? "" : "s"}</span><span className="font-mono" title={formatUSD(-deductions)}>−{formatCompactUSD(deductions)}</span></summary><div className="mt-2 space-y-1.5 pl-3 text-on-surface-variant">{negative.map((asset, index) => <div key={asset.provenance?.id ?? `${asset.name}-${index}`} className="flex justify-between gap-2"><span className="min-w-0 truncate" title={asset.name}>{asset.name}</span><span className="shrink-0 font-mono" title={formatUSD(asset.rnpv)}>{formatCompactUSD(asset.rnpv)}</span></div>)}</div></details>}
      <div className="mt-3 flex items-center justify-between gap-3 border-t border-outline-variant pt-3 font-semibold"><span>Net drug value{filtered ? " · selected filter" : ""}</span><span className="font-mono text-sm" title={formatUSD(net)}>{formatCompactUSD(net)}</span></div>
    </div>}
  </div>;
}
