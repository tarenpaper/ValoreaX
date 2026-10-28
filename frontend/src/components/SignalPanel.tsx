import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api/client";
import type { SignalResponse, SignalRun } from "../types";
import { signalColor } from "../format";
import { ErrorNote, Icon, Spinner, TerminalPanel } from "./ui";

// Short display labels for the engine's component names.
const FACTOR_LABEL: Record<string, string> = {
  valuation: "Valuation",
  catalyst_outcome: "Catalyst path",
  exclusivity_runway: "Patent cliff",
  financial_health: "Financial health",
  analyst_consensus: "Analysts",
  abnormal_return: "Momentum",
  news_sentiment: "News",
};

// The valuation component is only meaningful next to what it was measured against.
const BASIS_LABEL: Record<string, string> = {
  peer_median: "vs peers",
  own_range: "vs usual",
  dcf_value: "vs DCF",
  manual_upside: "manual",
};

const DISCLAIMER = (
  "Educational signal only — not investment advice and not a guaranteed return. "
  + "Scores are a transparent weighted sum of the listed inputs."
);

const signed = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(1)}`;

/** The factors that carry the verdict: the largest pushing its way, or the largest overall when it is undecided. */
export function leadingFactors(result: SignalResponse, count = 2) {
  const direction = result.signal === "long" ? 1 : result.signal === "short" ? -1 : 0;
  return result.components
    .filter(c => direction === 0 ? c.contribution !== 0 : Math.sign(c.contribution) === direction)
    .sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution))
    .slice(0, count)
    .map(c => ({ label: FACTOR_LABEL[c.name] ?? c.name, value: signed(c.contribution) }));
}

/** What the verdict rests on, in one sentence, so the headline is never left to inference. */
export function verdictNote(result: SignalResponse): string | null {
  const lead = leadingFactors(result);
  if (!lead.length) return null;
  const list = lead.map(f => `${f.label.toLowerCase()} (${f.value})`).join(" and ");
  return result.signal === "watchlist"
    ? `Between the ±25 thresholds; the largest factors are ${list}.`
    : `${result.signal === "long" ? "Long" : "Short"} mainly on ${list}.`;
}

/**
 * The valuation factor in words. A sum of the parts carries no terminal value, so price sits
 * above it almost everywhere; the signal judges today's multiple against a reference instead,
 * and this says which, so "price above model" and a Long verdict never read as a contradiction.
 */
export function valuationNote(result: SignalResponse): string | null {
  const used = result.inputs_used;
  const multiple = used.valuation_multiple, reference = used.valuation_reference, basis = used.valuation_basis;
  const factor = result.components.find(c => c.name === "valuation");
  if (typeof multiple !== "number" || !factor) return null;
  const times = (value: number) => `${value.toFixed(2)}×`;
  const effect = factor.contribution > 0 ? "so it counts in favor" : factor.contribution < 0 ? "so it counts against" : "so it is neutral";
  if (basis === "dcf_value") return `Price is ${times(multiple)} the DCF value, ${effect}.`;
  if (typeof reference !== "number") return null;
  const where = basis === "peer_median" ? `the peer median of ${times(reference)}` : `its usual ${times(reference)}`;
  return `Price is ${times(multiple)} the modeled value, ${multiple <= reference ? "below" : "above"} ${where}, ${effect}.`;
}

function fromSavedRun(run: SignalRun, ticker: string): SignalResponse {
  const rationale = run.rationale;
  const signal = run.signal === "long" || run.signal === "short" ? run.signal : "watchlist";
  return {
    company: { id: run.company_id, ticker },
    signal,
    score: run.score,
    confidence: run.confidence,
    components: rationale?.components ?? [],
    skipped: rationale?.skipped ?? [],
    rationale: rationale?.text ?? "",
    warnings: rationale?.warnings ?? [],
    inputs_used: run.inputs_snapshot ?? {},
    auto_derived: {},
    persisted_run_id: run.id,
    disclaimer: DISCLAIMER,
  };
}

export default function SignalPanel({ ticker, className = "", reuseSaved = false, onResult }: {
  ticker: string; className?: string; reuseSaved?: boolean;
  /** Told of every verdict shown, so a summary elsewhere matches this panel. */
  onResult?: (result: SignalResponse | null) => void;
}) {
  const [result, setResult] = useState<SignalResponse | null>(null);
  const onResultRef = useRef(onResult);
  onResultRef.current = onResult;
  useEffect(() => { onResultRef.current?.(result); }, [result]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async (persist: boolean) => {
      setBusy(true);
      setError(null);
      try {
        setResult(await api.runSignal(ticker, { auto_derive: true, persist }));
      } catch (e) {
        setError(e instanceof ApiError ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [ticker],
  );

  useEffect(() => {
    setResult(null);
    if (reuseSaved) {
      let active = true;
      setBusy(true);
      setError(null);
      api.listSignals(ticker).then(data => {
        if (!active) return;
        const run = data.signal_runs[0];
        setResult(run ? fromSavedRun(run, ticker) : null);
      }).catch(e => {
        if (active) setError(e instanceof ApiError ? e.message : String(e));
      }).finally(() => { if (active) setBusy(false); });
      return () => { active = false; };
    }
    run(false); // display-only run on load; the save action persists a run
  }, [ticker, run, reuseSaved]);

  return (
    <TerminalPanel
      title="Signal verdict"
      className={className}
      bodyClassName="p-4 flex-1 flex flex-col min-h-0"
      action={
        <button
          type="button"
          onClick={() => run(true)}
          disabled={busy}
          title="Score again with the latest inputs and save the run to the history"
          className="inline-flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-outline-variant px-3 text-xs font-medium text-on-surface hover:border-primary hover:text-primary active:bg-surface-container disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Icon name={busy ? "progress_activity" : "refresh"} size="sm" className={busy ? "animate-spin" : ""} />
          Re-run and save
        </button>
      }
    >
      {error ? (
        <ErrorNote message={error} />
      ) : busy || (!result && !reuseSaved) ? (
        <Spinner label="Scoring…" />
      ) : !result ? (
        <p className="font-data-sm text-data-sm text-on-surface-variant">
          Save a signal on the dashboard to pin it here.
        </p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
            <div className={`font-display-ticker text-[32px] uppercase leading-none ${signalColor(result.signal)}`}>
              {result.signal}
            </div>
            <div className="text-right">
              <div className="font-data-tabular text-[20px] text-on-surface">
                {result.score > 0 ? "+" : ""}
                {result.score.toFixed(1)}
              </div>
              <div className="font-data-sm text-data-sm text-on-surface-variant">
                {(result.confidence * 100).toFixed(0)}% confidence
              </div>
            </div>
          </div>
          {(verdictNote(result) || valuationNote(result)) && <p className="mb-4 text-pretty text-xs leading-relaxed text-on-surface-variant">
            {verdictNote(result) && <span className="text-on-surface">{verdictNote(result)}</span>}
            {verdictNote(result) && valuationNote(result) && " "}
            {valuationNote(result)}
          </p>}

          <h3 className="mb-2 border-b border-outline-variant pb-1 text-xs font-medium text-on-surface-variant">
            What moved the score
          </h3>

          <div className="flex flex-1 flex-col gap-1 overflow-y-auto pr-1">
            {result.components.map((comp) => {
              const pos = comp.contribution >= 0;
              const width = Math.min(50, (Math.abs(comp.contribution) / comp.weight) * 50);
              return (
                // Each factor opens to its reasoning, so it is reachable without a mouse.
                <details key={comp.name} className="signal-factor group">
                  <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md py-1 hover:bg-surface-container-low">
                    <span className="w-1/3 text-xs leading-snug text-on-surface">
                      {FACTOR_LABEL[comp.name] ?? comp.name}
                      {comp.basis && BASIS_LABEL[comp.basis] && (
                        <span className="ml-1 text-[11px] text-on-surface-variant">
                          {BASIS_LABEL[comp.basis]}
                        </span>
                      )}
                    </span>
                    <span className="relative h-3 flex-1 overflow-hidden rounded-sm bg-surface-container" aria-hidden="true">
                      <span className="absolute left-1/2 z-10 h-full w-[1px] bg-outline-variant" />
                      <span
                        className={`absolute h-full ${pos ? "left-1/2 bg-primary/80" : "right-1/2 bg-error/80"}`}
                        style={{ width: `${width}%` }}
                      />
                    </span>
                    <span
                      className={`w-9 text-right font-data-tabular text-[11px] ${pos ? "text-primary" : "text-error"}`}
                    >
                      {pos ? "+" : ""}
                      {comp.contribution.toFixed(1)}
                    </span>
                  </summary>
                  <p className="pb-2 pl-1 pt-1 text-xs leading-relaxed text-on-surface-variant">{comp.explanation}</p>
                </details>
              );
            })}
            {result.components.length === 0 && (
              <p className="font-data-sm text-data-sm text-on-surface-variant">
                No inputs yet — fetch analyst ratings and catalysts to feed the signal.
              </p>
            )}

            {/* A missing factor is not a neutral one, so say which are absent and why. */}
            {result.skipped?.length > 0 && (
              <details className="mt-2 border-t border-outline-variant pt-2">
                <summary className="cursor-pointer font-data-sm text-[11px] text-on-surface-variant">
                  {result.skipped.length} factor{result.skipped.length === 1 ? "" : "s"} not scored
                </summary>
                <ul className="mt-1.5 space-y-1">
                  {result.skipped.map((entry) => (
                    <li key={entry.name} className="font-data-sm text-[11px] text-on-surface-variant">
                      <span className="text-on-surface">
                        {FACTOR_LABEL[entry.name] ?? entry.name}
                      </span>{" "}
                      — {entry.reason}
                    </li>
                  ))}
                </ul>
              </details>
            )}

            {result.warnings?.length > 0 && (
              <ul className="mt-2 space-y-1">
                {result.warnings.map((warning) => (
                  <li key={warning} className="font-data-sm text-[11px] text-caution">
                    {warning}
                  </li>
                ))}
              </ul>
            )}

            <details className="mt-2 border-t border-outline-variant pt-2">
              <summary className="cursor-pointer font-data-sm text-[11px] text-on-surface-variant">How this is scored</summary>
              <p className="mt-1.5 text-[11px] leading-relaxed text-on-surface-variant">
                Each factor adds or subtracts up to its weight. A total of +25 or more reads Long, −25 or less Short, and anything between is Watchlist.
                Confidence rises with how many of the seven inputs are available and how close the next catalyst is, and falls when most of the value sits in one drug. Below 35% the signal makes no directional call.
              </p>
            </details>
          </div>
        </>
      )}
    </TerminalPanel>
  );
}
