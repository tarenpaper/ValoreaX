import { formatNumber } from "../format";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage } from "../api/client";
import type { ClinicalMLView } from "../types";
import ProgrammeEstimate from "./ProgrammeEstimate";
import { useSegmentIndicator } from "./segmented";
import { countTrials, ESTIMATE_FILTERS, type EstimateFilter, orderTrials } from "./trialList";
import { ErrorNote, Spinner } from "./ui";

export default function ClinicalMLPanel({ ticker, onIngest }: { ticker: string; onIngest?: () => void }) {
  const [data, setData] = useState<ClinicalMLView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(12);
  const [filter, setFilter] = useState<EstimateFilter>("all");
  const generation = useRef(0);
  const filterSwitch = useSegmentIndicator<HTMLDivElement>(`${!!data}-${filter}`);
  const trials = useMemo(() => orderTrials(data?.trials ?? [], filter), [data, filter]);
  const counts = useMemo(() => countTrials(data?.trials ?? []), [data]);

  function choose(value: EstimateFilter) {
    setFilter(value);
    setVisible(12);
  }

  useEffect(() => {
    const current = ++generation.current;
    setData(null);
    setError(null);
    setVisible(12);
    setFilter("all");
    setBusy(false);
    api.clinicalML(ticker).then(result => {
      if (generation.current === current) setData(result);
    }).catch(err => {
      if (generation.current === current) setError(errorMessage(err, "Trial data unavailable."));
    });
    return () => { ++generation.current; };
  }, [ticker]);

  async function ingest() {
    const current = ++generation.current;
    setBusy(true);
    setError(null);
    try {
      const result = await api.ingestClinicalML(ticker);
      if (generation.current === current) {
        setData(result);
        setVisible(12);
        onIngest?.();
      }
    } catch (err) {
      if (generation.current === current) setError(errorMessage(err, "Ingestion failed."));
    } finally {
      if (generation.current === current) setBusy(false);
    }
  }

  return <section className="panel-body min-w-0 rounded-3xl border border-outline-variant/60 bg-surface p-5 sm:p-6" aria-label="Clinical success model">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0"><h2 className="font-editorial text-2xl leading-tight">Clinical phase advancement</h2>
        <p className="mt-1 text-sm text-on-surface-variant">Protocol language and study design inform the estimated chance of Phase 1→2 or Phase 2→3 progression.</p></div>
      <button onClick={ingest} disabled={busy || !data?.ingestion_enabled}
        className="min-h-10 rounded-full border border-outline-variant px-4 py-2 text-sm hover:border-primary hover:text-primary active:bg-surface-container disabled:cursor-not-allowed disabled:opacity-40">
        {busy ? "Ingesting registry data…" : "Ingest trial evidence"}
      </button>
    </div>
    {error && <div className="mt-4"><ErrorNote message={error} /></div>}
    {!data && !error && <Spinner label="Loading clinical model coverage…" />}
    {data && <>
      <div className="mt-5 text-sm">
        <p className="font-semibold">{data.model_status === "research_candidate" ? "Experimental model · research estimates" : data.model_status === "evaluation_failed" ? "Model withheld · evaluation did not pass" : "Awaiting a trained model"}</p>
        <p className="mt-1 text-on-surface-variant">{data.model_error ?? (data.model_status === "not_configured"
          ? "Registry evidence can be collected now. Advancement estimates will appear after a text model is trained on reviewed phase transitions and passes evaluation on later drug programs."
          : "Scores estimate the next clinical phase for the same program and indication. Phase 3 approval is a separate question.")}</p>
        {data.evaluation && <p className="mt-2 text-xs text-on-surface-variant">Held-out trials: {formatNumber(data.evaluation.model.n)}. Brier score: {data.evaluation.model.brier.toFixed(3)}. Phase baseline: {data.evaluation.phase_baseline.brier.toFixed(3)} (lower is better).</p>}
      </div>
      {data.programmes.length > 0 && <div className="mt-5 border-t border-outline-variant pt-4" aria-label="Estimates by drug">
        <h3 className="text-sm font-semibold">By drug in the valuation</h3>
        <p className="mt-1 text-xs text-on-surface-variant">Each Phase 1 or Phase 2 drug from the 10-K, matched to its own registry trials. The published rate stays the anchor; the model only shifts it.</p>
        <div className="mt-2 divide-y divide-outline-variant/60">
          {data.programmes.map(programme => <article key={`${programme.programme}-${programme.indication ?? ""}`} className="py-3">
            <p className="text-sm font-medium">{programme.programme}<span className="font-normal text-on-surface-variant">{programme.indication ? ` · ${programme.indication}` : ""}</span></p>
            <div className="mt-1"><ProgrammeEstimate estimate={programme} /></div>
          </article>)}
        </div>
      </div>}
      {data.trials.length > 0 && <div className="mb-1 mt-5 border-t border-outline-variant pt-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-3 text-xs text-on-surface-variant">
            <span>{data.trials.length} registry studies · highest estimated chance first</span>
            {data.retrieved_at && <span>Retrieved {new Date(data.retrieved_at).toLocaleString()}</span>}
            {data.truncated && <span>Partial cohort; ingestion limit reached</span>}
          </div>
          <div ref={filterSwitch.group} className="relative flex rounded-full bg-surface-container p-1" role="group" aria-label="Show studies">
            <span ref={filterSwitch.indicator} className="seg-indicator seg-pill is-round" aria-hidden="true" />
            {ESTIMATE_FILTERS.map(option => <button key={option.value} type="button" aria-pressed={filter === option.value} onClick={() => choose(option.value)}
              className={`relative z-[1] min-h-8 rounded-full px-3 py-1 text-xs transition-colors ${filter === option.value ? "font-medium text-on-surface" : "text-on-surface-variant hover:text-on-surface"}`}>
              {option.label} <span className="font-mono tabular-nums">{counts[option.value]}</span>
            </button>)}
          </div>
        </div>
        {trials.length === 0 && <p className="mt-3 text-sm text-on-surface-variant">{filter === "estimated" ? "No study has an estimate yet. Each study under No estimate says why." : "Every study has an estimate."}</p>}
      </div>}
      {/* The waiting-model note already invites collecting evidence, so it is not said twice. */}
      {data.trials.length === 0 && !(data.ingestion_enabled && data.model_status === "not_configured") && <p className="mt-3 text-sm text-on-surface-variant">{data.ingestion_enabled ? "Ingest trial evidence to inspect drug interventions, indications, and prediction coverage." : "Enable the ClinicalTrials.gov provider to collect real trial evidence."}</p>}
      <div className="max-h-[580px] overflow-y-auto overscroll-contain pr-1" role="region" aria-label="Clinical trial evidence, scroll for more studies" tabIndex={trials.length > 4 ? 0 : undefined}>
      <div className="divide-y divide-outline-variant/60">
        {trials.slice(0, visible).map(trial => <article key={trial.nct_id} className="py-4">
          <div className="flex items-start justify-between gap-3">
            <span className="text-xs"><a href={trial.source_url} target="_blank" rel="noopener noreferrer" className="font-mono font-semibold text-primary hover:underline">{trial.nct_id}</a>{trial.company_match === "drug_name_search" && <span className="text-on-surface-variant"> · found by drug name</span>}</span>
            <span className="text-xs text-on-surface-variant">{trial.phase.replaceAll("PHASE", "Phase ").replaceAll("+", " / ")}{trial.next_phase ? ` → ${trial.next_phase.replace("PHASE", "Phase ")}` : ""}</span>
          </div>
          <p className="mt-2 text-sm font-medium">{trial.interventions.join(" / ") || trial.title || "Unnamed intervention"}</p>
          <p className="mt-1 text-xs text-on-surface-variant">{trial.conditions.join(", ") || "Indication unavailable"}</p>
          <div className="mt-2">
            {trial.probability !== null ? <p className="font-mono text-base font-semibold tabular-nums">{(trial.probability * 100).toFixed(0)}% <span className="text-xs font-normal text-on-surface-variant">estimated next-phase chance ({trial.evidence_reliability} model reliability)</span></p>
              : <p className="text-sm text-on-surface-variant">Estimate unavailable</p>}
            {trial.reasons.length > 0 && <p className="mt-1 text-xs text-on-surface-variant">{trial.reasons.join(" ")}</p>}
            {trial.drivers.length > 0 && <details className="mt-2 text-xs text-on-surface-variant"><summary className="cursor-pointer">Model factors</summary>
              <p className="mt-2">Protocol words and design features associated with past advancement. They do not establish causes. Training vocabulary covers {(trial.text_vocabulary_coverage * 100).toFixed(0)}% of this trial’s terms.</p>
              <ul className="mt-2 space-y-1">{trial.drivers.map(driver => <li key={driver.feature}>{driver.feature.replaceAll("_", " ")}: {driver.log_odds_contribution > 0 ? "raises" : "lowers"} the estimate</li>)}</ul>
            </details>}
          </div>
        </article>)}
      </div>
      {trials.length > visible && <button onClick={() => setVisible(value => value + 12)} className="mt-4 text-sm font-medium text-primary hover:underline">Show more trials</button>}
      </div>
      <details className="mt-4 text-xs text-on-surface-variant"><summary className="cursor-pointer">Coverage and limitations</summary><ul className="mt-2 list-disc space-y-1 pl-4">{data.limitations.map(note => <li key={note}>{note}</li>)}</ul></details>
    </>}
  </section>;
}
