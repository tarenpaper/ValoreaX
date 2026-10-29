import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import type { SignalResponse } from "../types";
import type { ValuationResponse } from "../features/valuation/types";
import { formatFigure, formatPct, formatPrice } from "../format";
import { Icon } from "./ui";
import { reducedMotion } from "./motion";
import { nextCatalyst, type CompanySnapshot } from "./companySnapshot";
import { leadingFactors } from "./SignalPanel";

export type KpiDestination = "financials" | "clinical" | "news" | "backtest" | "signal";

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

/**
 * What a figure means, as a colour family that follows DESIGN.md's meaning-only rule: teal is
 * good, amber needs attention, red is bad, and neutral says nothing. Every tone is also written in
 * words on the card, so colour is never the only cue.
 */
export type KpiTone = "positive" | "caution" | "negative" | "neutral";

function KpiCard({ label, value, sub, tone = "neutral", pending = false, open, onOpen, target, className = "" }: {
  label: string; value: ReactNode; sub: ReactNode; tone?: KpiTone; open: string; onOpen: () => void; target: string; className?: string;
  /** Still loading: quiet bars hold the figure's place, and the figure settles in when it lands. */
  pending?: boolean;
}) {
  return <button type="button" onClick={event => openFrom(event.currentTarget, target, onOpen)} title={`Open ${open}`} data-tone={tone} className={`kpi-card group flex min-w-0 flex-col rounded-2xl border px-4 py-3 text-left ${className}`}>
    <span className="flex items-center justify-between gap-2 whitespace-nowrap text-xs font-medium text-on-surface-variant">
      <span className="min-w-0 truncate">{label}</span>
      <span className="kpi-card-open flex shrink-0" aria-hidden="true"><Icon name="arrow_forward" size="xs" /></span>
      <span className="sr-only">, open {open}</span>
    </span>
    {pending
      ? <span className="mt-2 font-mono text-base leading-tight sm:text-lg" aria-label="Loading"><span className="kpi-pending" /></span>
      : <span key="value" className="kpi-card-value settle mt-2 min-w-0 truncate font-mono text-base font-medium sm:text-lg tabular-nums leading-tight">{value}</span>}
    {pending
      ? <span className="mt-1 min-h-8 text-[11px] leading-4 sm:min-h-0" aria-hidden="true"><span className="kpi-pending kpi-pending-sub" /></span>
      : <span key="sub" className="settle mt-1 min-h-8 min-w-0 line-clamp-2 text-[11px] leading-4 text-on-surface-variant sm:min-h-0 sm:line-clamp-none sm:truncate">{sub}</span>}
  </button>;
}

/** Cash runway in quarters: under a year is red, one to two years amber, longer teal. */
function runwayTone(quarters: number): { tone: KpiTone; words: string } {
  if (quarters < 4) return { tone: "negative", words: "Under a year" };
  if (quarters <= 8) return { tone: "caution", words: "1–2 years" };
  return { tone: "positive", words: "Over 2 years" };
}

/**
 * The dashboard's summary row: valuation, the next catalyst, funding, news tone and the
 * signal, each a doorway into its page and each tinted by what its figure means. A figure that
 * has not loaded says so instead of leaving an empty card.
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
  const runwayKnown = runway?.value != null && runway.status !== "not_meaningful" && runway.status !== "missing";
  const funding = runwayKnown
    ? { label: "Cash runway", value: formatFigure(runway!.value, runway!.unit), ...runwayTone(runway!.value!) }
    : profile?.stage === "cash_generative" ? { label: "Funding", value: "Self-funding", tone: "positive" as KpiTone, words: "" }
    : liquidity?.value != null ? { label: "Liquidity", value: formatFigure(liquidity.value, liquidity.unit), tone: "neutral" as KpiTone, words: "" } : null;
  const catalyst = nextCatalyst(snapshot?.catalysts ?? null);
  const catalystDays = catalyst ? daysUntil(catalyst.expected_date!) : null;
  const news = snapshot?.news?.summary;
  const newsTone = !news ? null : news.total === 0 ? "No news"
    : news.bullish > news.bearish * 1.5 ? "Positive" : news.bearish > news.bullish * 1.5 ? "Negative" : "Mixed";
  const multiple = valuation ? (valuation.valuation_method === "dcf" || valuation.valuation_method === "residual_income" ? valuation.price_to_value : valuation.price_to_sotp) : null;
  // A sum of the parts carries no terminal value, so price sits above it almost everywhere; the
  // signal judges the multiple against the stock's usual one (or its peers'), and so does this card.
  const used = signal?.inputs_used;
  const reference = typeof used?.valuation_reference === "number" && used.valuation_basis !== "dcf_value" ? used.valuation_reference : null;
  const referenceWord = used?.valuation_basis === "peer_median" ? "peers" : "usual";
  // Against a reference, only a multiple clearly above it needs attention; without one, fall back
  // to the plain comparison with the model.
  const valueTone: KpiTone = multiple == null ? "neutral"
    : reference != null ? (multiple > reference * 1.1 ? "caution" : "neutral")
    : multiple <= 1 ? "positive" : "caution";

  // Five cards: two per row on phones (the last spans both), three over two on tablets, one row on desktop.
  const top = "md:col-span-2 xl:col-span-1", bottom = "md:col-span-3 xl:col-span-1";
  return <div className="kpi-strip grid grid-cols-2 gap-3 md:grid-cols-6 xl:grid-cols-5" aria-label="Key figures">
    <KpiCard label="Modeled value" open="Valuation" onOpen={() => onOpen("financials")} target="valuation" className={top} tone={valueTone} pending={!valuation}
      value={valuation ? formatPrice(valuation.value_per_share) : "…"}
      sub={!valuation ? "Building the model" : multiple == null ? "Per share, before a price comparison"
        : reference != null ? `Price ${multiple.toFixed(2)}× model · ${referenceWord} ${reference.toFixed(2)}×`
        : `Price ${multiple <= 1 ? "at or below" : "above"} model · ${multiple.toFixed(2)}×`} />
    <KpiCard label="Next catalyst" open="Pipeline" onOpen={() => onOpen("clinical")} target="catalysts" className={top} pending={loading}
      tone={catalystDays != null && catalystDays <= 90 ? "caution" : "neutral"}
      value={loading ? "…" : catalyst ? catalystDays === 0 ? "Today" : `${catalystDays} day${catalystDays === 1 ? "" : "s"}` : "None"}
      sub={loading ? "Loading" : catalyst ? `${catalystDays! <= 90 ? "Within 90 days · " : ""}${catalyst.drug_program}${catalyst.trial_phase ? ` · ${catalyst.trial_phase}` : ""}` : snapshot.catalysts == null ? "Catalysts unavailable" : "No upcoming readouts on file"} />
    <KpiCard label={funding?.label ?? "Funding"} open="Financials" onOpen={() => onOpen("financials")} target="funding" className={top} pending={loading}
      tone={funding?.tone ?? "neutral"}
      value={loading ? "…" : funding?.value ?? "No data"}
      sub={loading ? "Loading" : [funding?.words, profile?.stage_label ?? "Stage unavailable"].filter(Boolean).join(" · ")} />
    <KpiCard label="News tone" open="News" onOpen={() => onOpen("news")} target="news" className={bottom} pending={loading}
      tone={newsTone === "Positive" ? "positive" : newsTone === "Negative" ? "negative" : newsTone === "Mixed" ? "caution" : "neutral"}
      value={loading ? "…" : newsTone ?? "Unavailable"}
      sub={loading ? "Loading" : news && news.total > 0 ? `${news.bullish} positive · ${news.bearish} negative · ${news.total} stories` : "Ingest news on the News page"} />
    <KpiCard label="Signal" open="Signal verdict" onOpen={() => onOpen("signal")} target="signal" className={`col-span-2 ${bottom}`} pending={!signal}
      tone={signal?.signal === "long" ? "positive" : signal?.signal === "short" ? "negative" : signal ? "caution" : "neutral"}
      value={signal ? SIGNAL_LABEL[signal.signal] : "…"}
      sub={!signal ? "Scoring inputs" : `${leadingFactors(signal, 1).map(f => `Mainly ${f.label.toLowerCase()} ${f.value} · `).join("")}${formatPct(signal.confidence, 0)} confidence`} />
  </div>;
}
