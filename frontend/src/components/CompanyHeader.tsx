import type { BiotechProfile, CompanySummary, Metric } from "../types";
import { conceptLabel, formatFigure, formatCompactUSD } from "../format";

// Fallback headline when no biotech profile is available.
const TILES: Array<{ concept: string; label: string }> = [
  { concept: "revenue", label: "Revenue" },
  { concept: "ebitda", label: "EBITDA" },
  { concept: "operating_income", label: "Operating income" },
  { concept: "cash", label: "Cash & equiv." },
  { concept: "total_debt", label: "Total debt" },
  { concept: "shares_outstanding", label: "Shares out." },
];

const FIGURE_LABELS: Record<string, string> = {
  revenue: "Revenue",
  liquidity: "Liquidity",
  free_cash_flow: "Free cash flow",
  research_development: "R&D expense",
  quarterly_burn: "Quarterly burn",
  runway_quarters: "Cash runway",
  fcf_margin: "FCF margin",
  rd_intensity: "R&D intensity",
  rd_share_of_spend: "R&D share of spend",
  dilution_yoy: "Dilution (YoY)",
};

// Figures that are changes rather than shares, so a positive value shows "+".
const SIGNED_FIGURES = new Set(["dilution_yoy"]);

function sourceLabel(src: string | undefined): string {
  if (src === "sec_edgar") return "SEC";
  if (src === "derived") return "Calculated";
  if (src === "mock") return "Sample";
  return src ?? "Unknown source";
}

type TileProps = {
  label: string;
  value: string | null;
  status: string;
  source: string | undefined;
  confidence: number;
  note: string | null | undefined;
  inputs?: string[];
};

function Tile({ label, value, status, source, confidence, note, inputs = [] }: TileProps) {
  const missing = value === null || status === "missing";
  const notMeaningful = status === "not_meaningful";
  const sourceText = notMeaningful ? "Not applicable" : missing ? "Missing" : status === "estimated" ? "Estimated" : sourceLabel(source);
  const sourceClass = missing || status === "inconsistent" ? "text-error" : notMeaningful ? "text-on-surface-variant" : status === "estimated" ? "text-caution" : status === "derived" ? "text-secondary" : "text-primary";
  return (
    <div className="flex min-h-[112px] min-w-0 flex-col rounded-2xl border border-outline-variant/60 bg-surface px-4 py-3">
      <div className="text-xs font-medium leading-snug text-on-surface-variant">{label}</div>
      <div className="mt-2 min-w-0 break-words font-mono text-lg font-medium tabular-nums leading-tight text-on-surface">
        {notMeaningful ? <span className="text-on-surface-variant">N/A</span> : value === null ? <span className="text-on-surface-variant">No data</span> : value}
      </div>
      <div className="mt-auto flex flex-wrap items-center justify-between gap-x-2 gap-y-1 pt-3 text-[11px] leading-4">
        {/* Full confidence is the norm, so only a lower figure is worth stating. */}
        <span className={sourceClass}>{sourceText}{!missing && !notMeaningful && confidence < 1 && ` ${Math.round(confidence * 100)}%`}</span>
        {(note || inputs.length > 0) && <details className="min-w-0 text-on-surface-variant">
          <summary className="cursor-pointer rounded text-primary hover:underline active:opacity-70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">{missing || notMeaningful ? "Why?" : "Sources"}<span className="sr-only"> for {label}</span></summary>
          <div className="mt-2 space-y-1 text-xs leading-relaxed text-on-surface-variant">
            {note && <p>{note}</p>}
            {inputs.length > 0 && <p>Inputs: {inputs.map(conceptLabel).join(", ")}.</p>}
            {!missing && !notMeaningful && <p>Confidence describes the source data, not the likelihood of a future outcome.</p>}
          </div>
        </details>}
      </div>
    </div>
  );
}

function ProfileTiles({ profile, keys = profile.headline }: { profile: BiotechProfile; keys?: string[] }) {
  return (
    <>
      {keys.map((key) => {
        const f = profile.figures[key];
        const shown = f && f.value !== null && f.status !== "not_meaningful" && f.status !== "missing";
        return (
          <Tile
            key={key}
            label={FIGURE_LABELS[key] ?? key}
            value={shown ? formatFigure(f.value, f.unit, SIGNED_FIGURES.has(key)) : null}
            status={f?.status ?? "missing"}
            source={f?.source}
            confidence={f?.confidence ?? 0}
            note={f?.note}
            inputs={f?.inputs}
          />
        );
      })}
    </>
  );
}

function MetricTiles({ metrics }: { metrics: Record<string, Metric> }) {
  return (
    <>
      {TILES.map(({ concept, label }) => {
        const m: Metric | undefined = metrics[concept];
        const present = m && m.value !== null && m.quality.status !== "missing";
        return (
          <Tile
            key={concept}
            label={label}
            value={present ? formatCompactUSD(m.value, m.unit) : null}
            status={m?.quality.status ?? "missing"}
            source={m?.source}
            confidence={m?.quality.confidence ?? 0}
            note={m?.quality.note}
          />
        );
      })}
    </>
  );
}

/**
 * The company card, its headline figures and data notes. Pages under the app's company bar
 * pass `identity={false}`: the bar already names the company, so only the stage line, the
 * figures and the notes remain.
 */
export default function CompanyHeader({ summary, compact = false, identity = true }: { summary: CompanySummary; compact?: boolean; identity?: boolean }) {
  const c = summary.company;
  const km = summary.key_metrics;
  const profile = summary.biotech_profile;
  const filingDate = km.revenue?.period_end ?? km.cash?.period_end ?? null;
  const isLive = c.source === "sec_edgar";

  return (
    <section className={compact ? "space-y-2" : "space-y-4"} aria-label={identity ? undefined : "Financial health"} data-vt={identity ? undefined : "funding"}>
      {!identity && <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-1">
        <p className="min-w-0 text-sm"><span className="font-semibold text-on-surface">{profile?.stage_label ?? "Financial snapshot"}</span>{profile && <span className="ml-2 text-on-surface-variant">{profile.stage_reason}</span>}</p>
        <p className="text-xs text-on-surface-variant">{summary.latest_fiscal_year ? `FY ${summary.latest_fiscal_year}` : ""}{filingDate ? ` · period ending ${filingDate}` : ""}</p>
      </div>}
      {identity && <div className={`rounded-3xl border border-outline-variant/60 bg-surface px-5 sm:px-6 ${compact ? "py-4" : "py-5"}`}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-on-surface-variant">
              <span className="font-mono font-semibold text-on-surface">{c.exchange ? `${c.exchange.toUpperCase()}:` : ""} {c.ticker}</span>
              <span>{c.sector || "Sector unavailable"}</span>
              <span className={isLive ? "text-primary" : "text-caution"}>{isLive ? "SEC sourced" : "Sample company"}</span>
            </div>
            <h2 className={`mt-2 min-w-0 break-words font-editorial leading-tight text-on-surface ${compact ? "text-2xl sm:text-3xl" : "text-3xl sm:text-4xl"}`}>{c.name}</h2>
            <p className="mt-1 text-xs text-on-surface-variant">{c.industry || "Company research and intelligence"}{c.cik && <span className="ml-2">CIK {c.cik}</span>}</p>
          </div>
          <div className="shrink-0 text-left sm:text-right">
            <p className="text-sm font-semibold text-on-surface">{summary.latest_fiscal_year ? `FY ${summary.latest_fiscal_year}` : "Financial snapshot"}</p>
            <p className="mt-1 text-xs text-on-surface-variant">{filingDate ? `Period ending ${filingDate}` : profile ? "Annual filing data" : "No filings available"}</p>
          </div>
        </div>
        {profile && <div className={`flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-outline-variant/70 text-sm ${compact ? "mt-3 pt-2" : "mt-4 pt-3"}`}>
          <span className="font-semibold text-on-surface">{profile.stage_label}</span>
          <span className="text-on-surface-variant">{profile.stage_reason}</span>
        </div>}
      </div>}

      {!compact && <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-6">
        {profile ? <ProfileTiles profile={profile} /> : <MetricTiles metrics={km} />}
      </div>}

      {!compact && profile && Object.keys(profile.figures).some(key => !profile.headline.includes(key)) && <details className="rounded-2xl border border-outline-variant/70 bg-surface-container-low px-4 py-3">
        <summary className="cursor-pointer text-sm font-medium text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">More cash-flow and financing figures</summary>
        <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <ProfileTiles profile={profile} keys={Object.keys(profile.figures).filter(key => !profile.headline.includes(key))} />
        </div>
      </details>}

      {summary.data_quality_warnings.length > 0 && (
        <div className="border-t border-outline-variant px-1 py-2">
          <p className="mb-1 text-xs font-medium text-on-surface-variant">Data notes</p>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-caution">
            {summary.data_quality_warnings.map((w, i) => (
              <li key={i}>{w.replace(/^([a-z_]+):/, (_, key: string) => `${conceptLabel(key)}:`)}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
