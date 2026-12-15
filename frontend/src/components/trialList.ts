/** Ordering and filtering for the clinical panel's study list. */

export type EstimateFilter = "all" | "estimated" | "unavailable";

export const ESTIMATE_FILTERS: { value: EstimateFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "estimated", label: "With estimate" },
  { value: "unavailable", label: "No estimate" },
];

type Scored = { probability: number | null };

const matches = (trial: Scored, filter: EstimateFilter) =>
  filter === "all" || (filter === "estimated") === (trial.probability !== null);

/** Highest estimated chance first; studies without one follow in registry order. */
export function orderTrials<T extends Scored>(trials: T[], filter: EstimateFilter = "all"): T[] {
  // Array.prototype.sort is stable, so unscored studies keep the order the registry gave.
  return trials.filter(trial => matches(trial, filter))
    .sort((a, b) => (b.probability ?? -1) - (a.probability ?? -1));
}

export function countTrials(trials: Scored[]): Record<EstimateFilter, number> {
  const estimated = trials.filter(trial => trial.probability !== null).length;
  return { all: trials.length, estimated, unavailable: trials.length - estimated };
}
