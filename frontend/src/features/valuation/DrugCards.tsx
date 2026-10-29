import { useState } from "react";
import { api } from "../../api/client";
import type { DrugAsset, Provenance, ValuedAsset } from "./types";
import { formatCompactUSD, formatPct, formatUSD } from "../../format";
import { Badge, Icon } from "../../components/ui";
import GroupedNumberInput from "../../components/GroupedNumberInput";

/** A valued drug's card, its drawer of provenance and edits, and the drugs not yet valued. */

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

export function AssetCard({ asset, share, maxAsset, drug, open, busy, onToggle, onEdit }: {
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

export function Unvalued({ assets, drugs, busy, onEdit }: { assets: ValuedAsset[]; drugs: DrugAsset[]; busy: boolean; onEdit: (id: number, payload: Parameters<typeof api.updateDrug>[1]) => Promise<void> }) {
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
