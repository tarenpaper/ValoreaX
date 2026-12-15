import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "../api/client";
import { formatNumber, formatPct } from "../format";
import type { Catalyst, CatalystOutcome, ReadoutEstimate } from "../types";
import { ErrorNote, Icon, Spinner, TerminalPanel } from "./ui";

const OUTCOMES: CatalystOutcome[] = ["pending", "positive", "negative", "mixed", "withdrawn"];

/** The outcome reads as plain text; only a decided outcome takes a meaning colour. */
const OUTCOME_TEXT: Record<CatalystOutcome, string> = {
  positive: "text-primary",
  negative: "text-error",
  mixed: "text-caution",
  withdrawn: "text-on-surface-variant",
  pending: "text-on-surface-variant",
};

const nextPhase = (phase: string | null) => phase ? phase.replace("phase_", "Phase ") : "the next phase";

/** The model's chance this readout leads on, beside the published rate it shifts. */
export function ReadoutChance({ estimate, trialPhase }: { estimate: ReadoutEstimate; trialPhase: string | null }) {
  if (estimate.status !== "available" || estimate.pass_probability === null || estimate.odds_factor === null
    || estimate.model_probability === null || estimate.reference_probability === null) {
    // Later-phase readouts are outside the model, so they need no note.
    return trialPhase === "Phase 1" || trialPhase === "Phase 2"
      ? <p className="mt-1 text-[11px] leading-relaxed text-on-surface-variant">No model estimate: {estimate.reason}</p>
      : null;
  }
  const up = estimate.odds_factor >= 1;
  const factor = up ? estimate.odds_factor : 1 / estimate.odds_factor;
  return <details className="mt-1 text-xs text-on-surface-variant">
    <summary className="cursor-pointer list-none">
      <span className="font-mono font-semibold tabular-nums text-on-surface">{formatPct(estimate.pass_probability, 0)}</span> chance of reaching {nextPhase(estimate.next_phase)}
      {" · "}published {formatPct(estimate.benchmark_pass_probability, 0)} · experimental model
    </summary>
    <p className="mt-1 leading-relaxed">
      The model scores this trial {formatPct(estimate.model_probability, 0)} against {formatPct(estimate.reference_probability, 0)} for the average recent trial at its phase, which {up ? "raises" : "lowers"} the published odds {formatNumber(factor, 1)}×{estimate.capped ? `, the most it may (${formatNumber(estimate.max_odds_factor, 0)}×)` : ""}. It feeds the signal's catalyst factor, weighted by the drug's share of the valuation.
    </p>
  </details>;
}

export default function CatalystTimeline({
  ticker,
  catalystProvider,
  className = "",
}: {
  ticker: string;
  catalystProvider: string | null;
  className?: string;
}) {
  const [items, setItems] = useState<Catalyst[]>([]);
  const [ingesting, setIngesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const canIngest = catalystProvider === "clinicaltrials" || catalystProvider === "mock";

  const refresh = useCallback(async (t: string) => {
    setLoading(true);
    try {
      setItems((await api.listCatalysts(t)).catalysts);
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh(ticker);
  }, [ticker, refresh]);

  async function ingest() {
    setIngesting(true);
    setError(null);
    try {
      await api.ingestCatalysts(ticker);
      await refresh(ticker);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setIngesting(false);
    }
  }

  async function setOutcome(c: Catalyst, outcome: CatalystOutcome) {
    try {
      setError(null);
      await api.updateCatalyst(c.id, { outcome });
      await refresh(ticker);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  // The next readout matters most, so upcoming events run soonest first and past ones follow,
  // most recent first.
  const today = new Date().toISOString().slice(0, 10);
  const date = (c: Catalyst) => c.actual_date ?? c.expected_date ?? "";
  const upcoming = items.filter(c => !c.actual_date && date(c) >= today).sort((a, b) => date(a).localeCompare(date(b)));
  const past = items.filter(c => !upcoming.includes(c)).sort((a, b) => date(b).localeCompare(date(a)));

  const row = (c: Catalyst) => (
    <li key={c.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 py-3 sm:grid-cols-[5.5rem_minmax(0,1fr)_auto]">
      {/* Phones give the date its own line, so the name keeps the full width. */}
      <span className="col-span-2 font-mono text-xs tabular-nums text-on-surface-variant sm:col-span-1">
        {date(c) || "TBD"}
        <span className="ml-2 font-sans text-[11px] sm:ml-0 sm:block">{c.actual_date ? "Actual" : "Estimated"}</span>
      </span>
      <div className="min-w-0 break-words">
        <p className="text-sm font-medium text-on-surface">{c.drug_program}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-on-surface-variant">
          {c.event_type.replace(/_/g, " ")}
          {c.trial_phase ? `, ${c.trial_phase}` : ""}
          {c.indication ? `: ${c.indication}` : ""}
          {c.source_url && <>{" · "}<a href={c.source_url} target="_blank" rel="noopener noreferrer" className="font-mono hover:text-primary hover:underline">{c.external_id ?? "Source record"}</a></>}
        </p>
        {c.advancement && upcoming.includes(c) && <ReadoutChance estimate={c.advancement} trialPhase={c.trial_phase} />}
      </div>
      <select
        aria-label={`Outcome for ${c.drug_program}`}
        value={c.outcome}
        onChange={(e) => setOutcome(c, e.target.value as CatalystOutcome)}
        className={`cursor-pointer rounded-md border-0 bg-transparent py-0.5 pl-1 text-right text-xs capitalize hover:bg-surface-container focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary ${c.outcome === "pending" ? "" : "font-medium"} ${OUTCOME_TEXT[c.outcome]}`}
      >
        {OUTCOMES.map((o) => (
          <option key={o} value={o} className="bg-surface text-on-surface">
            {o}
          </option>
        ))}
      </select>
    </li>
  );
  const group = (label: string, list: Catalyst[]) => list.length > 0 && (
    <section aria-label={`${label} catalysts`}>
      <h3 className="pb-1 pt-4 text-xs font-medium text-on-surface-variant first:pt-0">{label}</h3>
      <ul className="divide-y divide-outline-variant/60">{list.map(row)}</ul>
    </section>
  );

  return (
    <TerminalPanel
      title="Clinical catalysts"
      className={className}
      bodyClassName="flex-1 min-h-0 overflow-y-auto overscroll-contain px-6 pb-4"
      action={
        <button
          type="button"
          onClick={ingest}
          disabled={!canIngest || ingesting}
          title={canIngest ? `Fetch trials (${catalystProvider})` : "Set CATALYST_PROVIDER to enable"}
          className="inline-flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-outline-variant px-3 text-xs font-medium text-on-surface hover:border-primary hover:text-primary active:bg-surface-container disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Icon name={ingesting ? "progress_activity" : "download"} size="sm" className={ingesting ? "animate-spin" : ""} />
          {ingesting ? "Fetching…" : "Fetch trials"}
        </button>
      }
    >
      {error && <ErrorNote message={error} />}
      {loading && items.length === 0 ? (
        <Spinner label="Loading catalysts…" />
      ) : items.length === 0 ? (
        <p className="grid h-full place-items-center text-center font-data-sm text-data-sm text-on-surface-variant">
          {canIngest ? "No catalysts yet. Fetch trials to build the timeline." : "No catalysts. Enable a provider to fetch."}
        </p>
      ) : (
        <>
          {group("Upcoming", upcoming)}
          {group("Past", past)}
        </>
      )}
    </TerminalPanel>
  );
}
