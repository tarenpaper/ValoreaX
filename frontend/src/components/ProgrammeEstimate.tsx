import { formatNumber, formatPct } from "../format";
import type { ClinicalMLProgramme } from "../types";

const phaseName = (phase: string | null) => phase ? phase.replace("phase_", "Phase ").replace("_", "/") : "this phase";

const BASIS: Record<NonNullable<ClinicalMLProgramme["basis"]>, string> = {
  next_readout_trial: "the trial behind the next dated readout",
  indication_trials: "this drug's trials in the same indication",
  drug_trials: "this drug's trials at this phase (none named the filing's indication)",
};

/** How the model shifts the published pass rate for one drug, with the trials behind it. */
export default function ProgrammeEstimate({ estimate, compact = false }: { estimate: ClinicalMLProgramme; compact?: boolean }) {
  if (estimate.status !== "available" || estimate.pass_probability === null || estimate.model_probability === null
    || estimate.reference_probability === null || estimate.odds_factor === null || !estimate.basis) {
    return <p className="text-xs text-on-surface-variant">{estimate.reason ?? "No model estimate for this drug."}</p>;
  }
  const used = estimate.trials.filter(trial => trial.used);
  const direction = estimate.odds_factor >= 1 ? "raises" : "lowers";
  const factor = estimate.odds_factor >= 1 ? estimate.odds_factor : 1 / estimate.odds_factor;
  return <div className="text-xs text-on-surface-variant">
    <p>
      <span className="font-mono tabular-nums">{formatPct(estimate.benchmark_pass_probability, 0)}</span> published rate
      {" → "}<span className="font-mono text-sm font-semibold tabular-nums text-on-surface">{formatPct(estimate.pass_probability, 0)}</span> for this drug
      {" "}of reaching {phaseName(estimate.next_phase)}
    </p>
    <p className="mt-1 leading-relaxed">
      The model scores {used.length === 1 ? "its trial" : `its ${used.length} trials`} at {formatPct(estimate.model_probability, 0)} against {formatPct(estimate.reference_probability, 0)} for the average recent trial at this phase, which {direction} the published odds {formatNumber(factor, 1)}×{estimate.capped ? `, the most it is allowed to (${formatNumber(estimate.max_odds_factor, 0)}×)` : ""}. Based on {BASIS[estimate.basis]}.
    </p>
    {!compact && estimate.trials.length > 0 && <details className="mt-2"><summary className="cursor-pointer">Registry trials matched ({estimate.trials.length})</summary>
      <ul className="mt-2 space-y-1">{estimate.trials.map(trial => <li key={trial.nct_id}>
        {trial.source_url ? <a href={trial.source_url} target="_blank" rel="noopener noreferrer" className="font-mono text-primary hover:underline">{trial.nct_id}</a> : <span className="font-mono">{trial.nct_id}</span>}
        {" "}{trial.probability !== null ? formatPct(trial.probability, 0) : "not scored"}
        {trial.used ? " · used" : ""}{trial.indication_match ? "" : " · different indication"}
        {trial.conditions.length > 0 && <span> · {trial.conditions.slice(0, 3).join(", ")}</span>}
      </li>)}</ul>
    </details>}
  </div>;
}
