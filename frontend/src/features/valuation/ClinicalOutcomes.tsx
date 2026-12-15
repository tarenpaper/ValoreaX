import type { CatalystTree, Financing } from "./types";
import { formatCompactUSD, formatNumber, formatPct, formatPrice } from "../../format";
import ProgrammeEstimate from "../../components/ProgrammeEstimate";

const phaseLabel = (phase: string) => phase === "filed" ? "filing" : phase === "approved" ? "approval" : phase.replace("phase_", "Phase ").replace("_", "/");

/** The raise a cash-burning developer needs before its value reaches existing shareholders. */
export function FinancingNote({ financing }: { financing: Financing }) {
  if (financing.status !== "available") return null;
  const catalyst = financing.next_catalyst;
  return <div className="rounded-xl border border-outline-variant p-4" aria-label="Financing adjustment">
    <h3 className="text-sm font-semibold">After the next equity raise</h3>
    <p className="mt-1 text-xs leading-relaxed text-on-surface-variant">
      Cash lasts about {formatNumber(financing.runway_quarters ?? 0, 1)} quarters. Holding {formatNumber(financing.target_quarters ?? 0, 0)} quarters{catalyst ? `, a year past the ${catalyst.drug_program} readout on ${catalyst.expected_date},` : ""} needs new shares sold at a {formatPct(financing.policy.raise_discount, 0)} discount to the latest close.
    </p>
    <dl className="mt-3 grid gap-3 text-xs sm:grid-cols-4">
      <div><dt className="text-on-surface-variant">Raise</dt><dd className="mt-1 font-mono">{formatCompactUSD(financing.raise_amount ?? null)}</dd></div>
      <div><dt className="text-on-surface-variant">At</dt><dd className="mt-1 font-mono">{formatPrice(financing.raise_price ?? null)} a share</dd></div>
      <div><dt className="text-on-surface-variant">New shares</dt><dd className="mt-1 font-mono">{formatPct(financing.dilution ?? null, 1)}</dd></div>
      <div><dt className="text-on-surface-variant">Before the raise</dt><dd className="mt-1 font-mono">{formatPrice(financing.value_per_share_before ?? null)}</dd></div>
    </dl>
    {financing.burn_note && <p className="mt-3 text-[11px] leading-relaxed text-on-surface-variant">{financing.burn_note}</p>}
  </div>;
}

/** The lead programme's next readout: value per share if it passes and if it fails. */
export function CatalystTreeCard({ tree }: { tree: CatalystTree }) {
  const span = Math.max(tree.success_value_per_share - tree.failure_value_per_share, 1e-9);
  const marker = (value: number) => `${Math.min(100, Math.max(0, (value - tree.failure_value_per_share) / span * 100))}%`;
  return <div className="rounded-xl border border-outline-variant p-4" aria-label="Lead programme readout">
    <h3 className="text-sm font-semibold">{tree.programme} {phaseLabel(tree.phase)}{tree.indication ? ` · ${tree.indication}` : ""}</h3>
    <p className="mt-1 text-xs leading-relaxed text-on-surface-variant">
      {tree.catalyst ? `Next readout: ${tree.catalyst.event_type.replaceAll("_", " ")} expected ${tree.catalyst.expected_date}.` : "No dated readout is on file."} {formatPct(tree.pass_probability, 0)} of programmes at this stage reach {phaseLabel(tree.next_phase)}.
    </p>
    <dl className="mt-3 grid gap-3 text-xs sm:grid-cols-3">
      <div><dt className="text-on-surface-variant">If it fails</dt><dd className="mt-1 font-mono text-base">{formatPrice(tree.failure_value_per_share)}</dd></div>
      <div><dt className="text-on-surface-variant">Today’s value</dt><dd className="mt-1 font-mono text-base">{formatPrice(tree.value_per_share)}</dd></div>
      <div><dt className="text-on-surface-variant">If it succeeds</dt><dd className="mt-1 font-mono text-base">{formatPrice(tree.success_value_per_share)}</dd></div>
    </dl>
    <div className="relative mt-3 h-1.5 rounded-full bg-surface-container" role="img" aria-label={`Today’s value sits between ${formatPrice(tree.failure_value_per_share)} and ${formatPrice(tree.success_value_per_share)}`}>
      <span className="absolute top-1/2 h-3 w-0.5 -translate-y-1/2 rounded bg-on-surface" style={{ left: marker(tree.value_per_share) }} />
    </div>
    {tree.model && <div className="mt-3 border-t border-outline-variant/60 pt-3" aria-label="Clinical model estimate">
      <h4 className="text-xs font-semibold">Clinical model · experimental</h4>
      <div className="mt-1"><ProgrammeEstimate estimate={tree.model} compact /></div>
      {tree.model.model_weighted_value_per_share !== null && <p className="mt-2 text-xs text-on-surface-variant">
        Weighted by the chance of passing: <span className="font-mono text-on-surface">{formatPrice(tree.model.weighted_value_per_share)}</span> at the published rate, <span className="font-mono text-on-surface">{formatPrice(tree.model.model_weighted_value_per_share)}</span> at this drug's. Today’s value still uses the published rate.
      </p>}
    </div>}
    <p className="mt-3 text-[11px] leading-relaxed text-on-surface-variant">{tree.note} Both outcomes are before any equity raise.</p>
  </div>;
}
