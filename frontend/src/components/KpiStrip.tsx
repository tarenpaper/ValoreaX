import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import type { SignalResponse, ValuationResponse } from "../types";
import { formatFigure, formatPct, formatPrice } from "../format";
import { Icon } from "./ui";
import { reducedMotion } from "./motion";
import { nextCatalyst, type CompanySnapshot } from "./companySnapshot";

export type KpiDestination = "financials" | "clinical" | "news" | "backtest";

const SIGNAL_LABEL = { long: "Long", short: "Short", watchlist: "Watchlist" } as const;

function daysUntil(date: string) {
  return Math.round((new Date(`${date}T00:00:00`).getTime() - new Date(new Date().toDateString()).getTime()) / 86_400_000);
}

/** One headline figure that opens the page holding its detail. */
type ViewTransitionDocument = Document & { startViewTransition?: (update: () => void) => { finished: Promise<void> } };

/**
 * Opens a page so the clicked card grows into the part of the page it summarised (`target`,
 * a `data-vt` name), while the rest cross-fades. Without View Transitions, or under reduced
 * motion, the page simply changes. Only one element carries the shared name at a time:
 * the card before the change, the destination after it.
 */
function openFrom(card: HTMLElement, target: string, go: () => void) {
  const doc = document as ViewTransitionDocument;
  if (!doc.startViewTransition || reducedMotion()) { go(); return; }
  const destinations = () => [...document.querySelectorAll<HTMLElement>(`[data-vt="${target}"]`)];
  card.style.viewTransitionName = "kpi-target";
  const transition = doc.startViewTransition(() => {
    flushSync(go);
    card.style.viewTransitionName = "";
    const destination = destinations().find(element => element.offsetParent !== null);
    if (destination) destination.style.viewTransitionName = "kpi-target";
  });
  transition.finished.finally(() => destinations().forEach(element => { element.style.viewTransitionName = ""; }));
}

function KpiCard({ label, value, sub, tone = "", open, onOpen, target, className = "" }: {
  label: string; value: ReactNode; sub: ReactNode; tone?: string; open: string; onOpen: () => void; target: string; className?: string;
}) {
  return <button type="button" onClick={event => openFrom(event.currentTarget, target, onOpen)} title={`Open ${open}`} className={`kpi-card group flex min-w-0 flex-col rounded-2xl border border-outline-variant/60 bg-surface px-4 py-3 text-left ${className}`}>
    <span className="flex items-center justify-between gap-2 whitespace-nowrap text-xs font-medium text-on-surface-variant">
      <span className="min-w-0 truncate">{label}</span>
      <span className="kpi-card-open flex shrink-0 text-primary" aria-hidden="true"><Icon name="arrow_forward" size="xs" /></span>
      <span className="sr-only">, open {open}</span>
    </span>
    <span className={`mt-2 min-w-0 truncate font-mono text-lg font-medium tabular-nums leading-tight ${tone}`}>{value}</span>
    <span className="mt-1 min-w-0 truncate text-[11px] text-on-surface-variant">{sub}</span>
  </button>;
}

/**
 * The dashboard's summary row: valuation, the next catalyst, funding, news tone and the
 * signal, each a doorway into its page. A figure that has not loaded says so instead of
 * leaving an empty card.
 */
export default function KpiStrip({ snapshot, valuation, signal, onOpen }: {
  snapshot: CompanySnapshot | null;
  valuation: ValuationResponse | null;
  signal: SignalResponse | null;
  onOpen: (destination: KpiDestination) => void;
}) {
  const loading = !snapshot;
  const profile = snapshot?.summary?.biotech_profile ?? null;
  const runway = profile?.figures.runway_quarters;
  const liquidity = profile?.figures.liquidity;
  const funding = runway?.value != null && runway.status !== "not_meaningful" && runway.status !== "missing"
    ? { label: "Cash runway", value: formatFigure(runway.value, runway.unit) }
    : liquidity?.value != null ? { label: "Liquidity", value: formatFigure(liquidity.value, liquidity.unit) } : null;
  const catalyst = nextCatalyst(snapshot?.catalysts ?? null);
  const tone = snapshot?.news?.summary;
  const toneLabel = !tone ? null : tone.total === 0 ? "No news"
    : tone.bullish > tone.bearish * 1.5 ? "Positive" : tone.bearish > tone.bullish * 1.5 ? "Negative" : "Mixed";
  const multiple = valuation ? (valuation.valuation_method === "dcf" ? valuation.price_to_value : valuation.price_to_sotp) : null;

  // Five cards: two per row on phones (the last spans both), three over two on tablets, one row on desktop.
  const top = "md:col-span-2 xl:col-span-1", bottom = "md:col-span-3 xl:col-span-1";
  return <div className="kpi-strip grid grid-cols-2 gap-3 md:grid-cols-6 xl:grid-cols-5" aria-label="Key figures">
    <KpiCard label="Modeled value" open="Valuation" onOpen={() => onOpen("financials")} target="valuation" className={top}
      value={valuation ? formatPrice(valuation.value_per_share) : "…"}
      sub={!valuation ? "Building the model" : multiple != null ? `${multiple.toFixed(2)}× price to value · close ${formatPrice(valuation.current_price)}` : "Per share, before a price comparison"} />
    <KpiCard label="Next catalyst" open="Pipeline" onOpen={() => onOpen("clinical")} target="catalysts" className={top}
      value={loading ? "…" : catalyst ? `${daysUntil(catalyst.expected_date!)} days` : "None"}
      sub={loading ? "Loading" : catalyst ? `${catalyst.drug_program}${catalyst.trial_phase ? ` · ${catalyst.trial_phase}` : ""} · ${catalyst.expected_date}` : snapshot.catalysts == null ? "Catalysts unavailable" : "No upcoming readouts on file"} />
    <KpiCard label={funding?.label ?? "Funding"} open="Financials" onOpen={() => onOpen("financials")} target="funding" className={top}
      value={loading ? "…" : funding?.value ?? "No data"}
      sub={loading ? "Loading" : profile?.stage_label ?? "Stage unavailable"} />
    <KpiCard label="News tone" open="News" onOpen={() => onOpen("news")} target="news" className={bottom}
      tone={toneLabel === "Positive" ? "text-primary" : toneLabel === "Negative" ? "text-error" : ""}
      value={loading ? "…" : toneLabel ?? "Unavailable"}
      sub={loading ? "Loading" : tone && tone.total > 0 ? `${tone.bullish} positive · ${tone.bearish} negative · ${tone.total} stories` : "Ingest news on the News page"} />
    <KpiCard label="Signal" open="Backtest" onOpen={() => onOpen("backtest")} target="backtest" className={`col-span-2 ${bottom}`}
      tone={signal?.signal === "long" ? "text-primary" : signal?.signal === "short" ? "text-error" : ""}
      value={signal ? SIGNAL_LABEL[signal.signal] : "…"}
      sub={signal ? `Score ${signal.score.toFixed(1)} · ${formatPct(signal.confidence, 0)} confidence` : "Scoring inputs"} />
  </div>;
}
