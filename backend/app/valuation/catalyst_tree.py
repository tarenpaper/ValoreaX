"""The lead programme's next readout as two outcomes: what a share is worth if it succeeds or fails.

rNPV is linear in the probability of reaching market, so one readout splits cleanly. Passing
the current phase moves the cumulative probability up to the next phase's; failing ends the
programme, and with it the spending still to come. The chance of passing is the ratio of
the two cumulative rates (Phase 2 at 15.1% over Phase 3 at 52.4% is 29%, the published
Phase II-to-III transition).

When no programme has a disclosed population, the lead is taken from the continuing value
line instead, on the same median-product analog that line uses, and is labelled as such.

The development cost of later phases is charged with certainty in the base model, the
conservative reading. In the tree a failure stops that spending, so the probability-weighted
outcome is somewhat above the base value. Both branches are before any equity raise.
"""
from __future__ import annotations

import re
from dataclasses import asdict
from datetime import date

from app.models.drug import PIPELINE
from app.valuation.rnpv import Asset, project_asset
from app.valuation.rnpv_benchmarks import PHASE_SUCCESS

NEXT_PHASE = {"phase_1": "phase_2", "phase_1_2": "phase_2", "phase_2": "phase_3",
              "phase_2_3": "phase_3", "phase_3": "filed", "filed": "approved"}
READOUT_TYPES = {"phase_readout", "pdufa", "adcomm", "trial_completion"}


def _key(text):
    return re.sub(r"[^a-z0-9]", "", (text or "").casefold())


def next_catalyst(catalysts, names=None, today=None) -> dict | None:
    """Earliest pending readout on or after today, for these programme names if given."""
    today = today or date.today()
    keys = [k for k in (_key(n) for n in names or []) if len(k) >= 3]
    dated = []
    for event in catalysts:
        if (event.outcome != "pending" or event.expected_date is None or event.expected_date < today
                or event.event_type not in READOUT_TYPES):
            continue
        if keys and not any(k in _key(event.drug_program) for k in keys):
            continue
        dated.append(event)
    if not dated:
        return None
    event = min(dated, key=lambda e: e.expected_date)
    return {"drug_program": event.drug_program, "event_type": event.event_type,
            "expected_date": event.expected_date.isoformat(), "trial_phase": event.trial_phase,
            "source": event.source, "source_url": event.source_url, "external_id": event.external_id}


def _lead(built, results, continuing):
    """(asset, provenance, rnpv, basis) of the most valuable pipeline programme, or None."""
    disclosed = [(asset, provenance, result.rnpv, "disclosed_population")
                 for (asset, provenance), result in zip(built, results, strict=True)
                 if asset.kind == PIPELINE and result.rnpv is not None and result.rnpv > 0
                 and provenance.get("phase") in NEXT_PHASE]
    if disclosed:
        return max(disclosed, key=lambda c: c[2])
    by_name = {asset.name: (asset, provenance) for (asset, provenance), result in zip(built, results, strict=True)
               if result.rnpv is None}
    analog = []
    for programme in (continuing or {}).get("programmes", []):
        found = by_name.get(programme["name"])
        if found is None or found[1].get("phase") not in NEXT_PHASE or programme["rnpv"] <= 0:
            continue
        asset = Asset(**{**asdict(found[0]), "peak_sales": programme["assumed_peak_sales"], "unvalued_reason": None})
        analog.append((asset, found[1], programme["rnpv"], "company_median_product"))
    return max(analog, key=lambda c: c[2]) if analog else None


def catalyst_tree(built, results, economics, discount_rate, start_year, horizon, *,
                  equity_value, shares, catalysts, continuing=None, today=None) -> dict | None:
    """Success and failure value per share for the most valuable pipeline programme."""
    if equity_value is None or not shares:
        return None
    lead = _lead(built, results, continuing)
    if lead is None:
        return None
    asset, provenance, rnpv, basis = lead
    phase = provenance["phase"]
    following = NEXT_PHASE[phase]
    pass_probability = PHASE_SUCCESS[phase] / PHASE_SUCCESS[following]
    # A user's probability override is respected: success scales it by the same ratio.
    success_asset = Asset(**{**asdict(asset), "probability": min(1.0, asset.probability / pass_probability)})
    success = project_asset(success_asset, economics, discount_rate, start_year, horizon).rnpv
    if success is None:
        return None
    aliases = (provenance.get("values") or {}).get("aliases") or []
    catalyst = next_catalyst(catalysts, [asset.name, *aliases], today)
    without = equity_value - rnpv
    return {
        "programme": asset.name, "aliases": aliases, "indication": provenance.get("indication"), "phase": phase,
        "next_phase": following, "pass_probability": pass_probability, "peak_sales_basis": basis,
        "rnpv": rnpv, "success_rnpv": success, "catalyst": catalyst,
        "value_per_share": equity_value / shares,
        "success_value_per_share": (without + success) / shares,
        "failure_value_per_share": without / shares,
        "note": (f"Passing {phase.replace('_', ' ')} lifts the chance of reaching market from "
                 f"{asset.probability:.0%} to {success_asset.probability:.0%}; failing ends the programme. "
                 + ("" if basis == "disclosed_population" else
                    "The filing gives no patient population, so peak sales use the company's median "
                    "product halved, as on the continuing value line. ")
                 + ("" if catalyst else "No dated readout for this programme is on file.")),
    }
