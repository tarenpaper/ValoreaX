"""One advancement estimate per drug, matched to the drugs the valuation models.

The model scores single registry trials. A valued drug is a programme: a name, its
aliases, a phase and an indication from the 10-K. This module finds the drug's own trials
at its current phase, prefers the trial behind its next readout and then the trials whose
conditions share words with the indication, and averages their scores.

The model's numbers are not used as a pass rate directly. Its labels are stricter than
the published phase-transition rates (advancing within three years, same indication,
automated review), so its averages run lower: on recent held-out trials it predicts about
36% for Phase 1 and 17% for Phase 2, against published transitions of 52% and 29%. What it
does measure is how a drug's trial compares with others at the same phase. So the published
rate stays the anchor and is shifted by that comparison, as an odds ratio against the
model's own average for the phase, capped at MAX_ODDS_FACTOR either way. The comparison
also cancels the model's known tendency to over-predict, which applies to every trial.
"""
from __future__ import annotations

import math
import re

from app.valuation.drug_aliases import expand_aliases
from app.valuation.rnpv_benchmarks import PHASE_SUCCESS

# Valuation phase -> registry phase of the trials that decide the next step, and that step.
MODEL_PHASE = {"phase_1": "PHASE1", "phase_1_2": "PHASE1", "phase_2": "PHASE2", "phase_2_3": "PHASE2"}
NEXT_PHASE = {"phase_1": "phase_2", "phase_1_2": "phase_2", "phase_2": "phase_3", "phase_2_3": "phase_3"}
# The model may move the published pass rate's odds by at most this factor either way.
MAX_ODDS_FACTOR = 2.0
# Registry phase of a scored trial -> the valuation phase whose published rate applies.
TRIAL_PHASE = {"PHASE1": "phase_1", "PHASE2": "phase_2"}
# A readout's registry phases -> the valuation phase whose published rate rates it when
# the model cannot. Phase 4 and unphased studies have no next phase; Early Phase 1 has
# no published rate.
READOUT_PHASE = {("Phase 1",): "phase_1", ("Phase 1", "Phase 2"): "phase_1_2", ("Phase 2",): "phase_2",
                 ("Phase 2", "Phase 3"): "phase_2_3", ("Phase 3",): "phase_3"}
READOUT_NEXT = {**NEXT_PHASE, "phase_3": "filed"}
# Readouts this far ahead count toward the signal's catalyst component.
OUTLOOK_HORIZON_DAYS = 365
# A drug with no value in the valuation still counts, a little: 2% of the company.
UNVALUED_WEIGHT = 0.02
# Shorter names match too much by substring ("ab" is inside many drug names).
MIN_NAME_LENGTH = 4
# Words that say nothing about which disease a trial studies.
GENERIC_WORDS = {
    "acute", "adult", "adults", "advanced", "cancer", "cancers", "carcinoma", "children",
    "chronic", "disease", "diseases", "disorder", "disorders", "healthy", "infection",
    "metastatic", "neoplasm", "neoplasms", "patients", "primary", "refractory", "relapsed",
    "severe", "solid", "subjects", "syndrome", "therapy", "treatment", "tumor", "tumors",
    "tumour", "tumours", "type", "volunteers", "with", "without",
}

BASIS_TEXT = {
    "next_readout_trial": "the trial behind the next dated readout",
    "indication_trials": "this drug's trials in the same indication",
    "drug_trials": "this drug's trials at this phase; none named the same indication",
}


def _compact(text: str | None) -> str:
    return re.sub(r"[^a-z0-9]", "", (text or "").casefold())


def _words(text: str | None) -> set[str]:
    return {w for w in re.findall(r"[a-z]+", (text or "").casefold())
            if len(w) >= 4 and w not in GENERIC_WORDS}


def drug_keys(name: str, aliases: list[str] | None = None) -> set[str]:
    """Compact forms of every name the drug goes by; aliasing never invents a name."""
    names = {name, *(aliases or [])}
    for known in list(names):
        names |= expand_aliases(known)
    return {k for k in (_compact(n) for n in names) if len(k) >= MIN_NAME_LENGTH}


def _first_phase(registry_phase: str | None) -> int:
    """Lowest phase number in a registry phase such as "PHASE2+PHASE3"; 0 when none."""
    return min((int(n) for n in re.findall(r"PHASE(\d)", registry_phase or "")), default=0)


def names_drug(trial: dict, keys: set[str]) -> bool:
    return any(key in _compact(intervention) for intervention in trial.get("interventions") or []
               for key in keys)


def benchmark_pass(phase: str) -> float:
    """Published chance of reaching the next phase: the ratio of the cumulative rates."""
    return PHASE_SUCCESS[phase] / PHASE_SUCCESS[NEXT_PHASE[phase]]


def phase_reference(artifact: dict, model_phase: str) -> float | None:
    """The model's average prediction for recent held-out trials of this phase."""
    bins = ((artifact.get("evaluation") or {}).get("by_phase") or {}).get(model_phase, {}).get(
        "calibration_bins") or []
    count = sum(b["count"] for b in bins)
    if not count:
        return None
    return sum(b["count"] * b["mean_prediction"] for b in bins) / count


def _logit(p: float) -> float:
    p = min(max(p, 1e-6), 1 - 1e-6)
    return math.log(p / (1 - p))


def adjust(benchmark: float, model_probability: float, reference: float) -> tuple[float, float, bool]:
    """(adjusted pass rate, odds factor applied, whether the cap bound it)."""
    shift = _logit(model_probability) - _logit(reference)
    cap = math.log(MAX_ODDS_FACTOR)
    bounded = max(-cap, min(cap, shift))
    adjusted = 1 / (1 + math.exp(-(_logit(benchmark) + bounded)))
    return adjusted, math.exp(bounded), bounded != shift


def programme_estimate(trials: list[dict], artifact: dict | None, *, name: str,
                       aliases: list[str] | None, phase: str | None, indication: str | None,
                       readout_nct: str | None = None) -> dict:
    """The drug's chance of reaching its next phase, from its own scored trials."""
    model_phase = MODEL_PHASE.get(phase or "")
    result = {
        "programme": name, "indication": indication, "phase": phase,
        "next_phase": NEXT_PHASE.get(phase or ""), "status": "unavailable", "reason": None,
        "benchmark_pass_probability": benchmark_pass(phase) if model_phase else None,
        "model_probability": None, "reference_probability": None, "odds_factor": None,
        "capped": False, "pass_probability": None, "basis": None, "trials": [],
        "max_odds_factor": MAX_ODDS_FACTOR,
    }
    if model_phase is None:
        result["reason"] = "The model covers Phase 1 and Phase 2 programmes only."
        return result
    if artifact is None or artifact.get("status") != "research_candidate":
        result["reason"] = "No evaluated clinical model is loaded."
        return result
    keys = drug_keys(name, aliases)
    indication_words = _words(indication)
    named = [t for t in trials if names_drug(t, keys)]
    matched = [t for t in named if t.get("phase") == model_phase]
    # Once the drug has a later-phase trial in this indication, the step the model predicts
    # has been taken, and an old trial's score would only restate it. As in the training
    # labels, a combined trial (Phase 1/2, Phase 2/3) does not count as the next phase.
    later = [t for t in named if _first_phase(t.get("phase")) > _first_phase(model_phase)
             and (not indication_words or indication_words & _words(" ".join(t.get("conditions") or [])))]
    if later:
        result["reason"] = (f"This drug already has a later-phase trial in this indication ({later[0]['nct_id']}), "
                            "so the step the model predicts has been taken.")
        return result
    result["trials"] = [{
        "nct_id": t["nct_id"], "source_url": t.get("source_url"), "probability": t.get("probability"),
        "conditions": t.get("conditions") or [], "registry_status": t.get("registry_status"),
        "indication_match": bool(indication_words & _words(" ".join(t.get("conditions") or []))),
        "reasons": t.get("reasons") or [], "used": False,
    } for t in matched]
    if not matched:
        label = model_phase.replace("PHASE", "Phase ")
        other = sorted({t.get("phase") or "UNKNOWN" for t in named})
        result["reason"] = (
            f"None of this drug's {len(named)} ingested trials is a standalone {label} trial "
            f"(registered as {', '.join(p.replace('PHASE', 'Phase ').replace('+', '/') for p in other)}); "
            "the model scores standalone Phase 1 and Phase 2 trials only." if named else
            "No ingested trial names this drug. Ingest trial evidence again after the drug list changes, "
            "or the drug may be registered under a name the filing does not give.")
        return result
    scored = [t for t in result["trials"] if t["probability"] is not None]
    if not scored:
        result["reason"] = ("This drug's trials were found but none could be scored: "
                            + (result["trials"][0]["reasons"] or ["no reason recorded"])[0])
        return result
    reference = phase_reference(artifact, model_phase)
    if reference is None:
        result["reason"] = "The model has no held-out average for this phase to compare against."
        return result
    chosen = [t for t in scored if t["nct_id"] == readout_nct]
    basis = "next_readout_trial"
    if not chosen:
        chosen = [t for t in scored if t["indication_match"]]
        basis = "indication_trials"
    if not chosen:
        chosen, basis = scored, "drug_trials"
    for t in chosen:
        t["used"] = True
    result["basis"] = basis
    return _shifted(result, sum(t["probability"] for t in chosen) / len(chosen), reference)


def _shifted(result: dict, probability: float, reference: float) -> dict:
    """Fill in the model's view: its score, the phase average and the shifted pass rate."""
    adjusted, factor, capped = adjust(result["benchmark_pass_probability"], probability, reference)
    result.update(status="available", model_probability=probability, reference_probability=reference,
                  odds_factor=factor, capped=capped, pass_probability=adjusted)
    return result


def readout_phases(label: str | None) -> tuple[str, ...]:
    """A catalyst's phase label ("Phase 1 / Phase 2") as its sorted parts."""
    return tuple(sorted(part.strip() for part in (label or "").split("/") if part.strip()))


def readout_estimate(trial: dict | None, artifact: dict | None, trial_phase: str | None = None) -> dict:
    """The chance that the drug reaches its next phase after this readout.

    The model's view of the readout's own trial when it can score it ("available");
    otherwise the published pass rate for the readout's phase label ``trial_phase``
    ("published"), which says nothing about this trial in particular and so never
    moves the signal; otherwise nothing ("unavailable").
    """
    phase = TRIAL_PHASE.get((trial or {}).get("phase") or "")
    parts = readout_phases(trial_phase)
    published = phase or READOUT_PHASE.get(parts)
    result = {
        "nct_id": (trial or {}).get("nct_id"), "phase": published,
        "next_phase": READOUT_NEXT.get(published or ""),
        "status": "unavailable", "reason": None,
        "benchmark_pass_probability": (PHASE_SUCCESS[published] / PHASE_SUCCESS[READOUT_NEXT[published]]
                                       if published else None),
        "model_probability": None, "reference_probability": None, "odds_factor": None,
        "capped": False, "pass_probability": None, "max_odds_factor": MAX_ODDS_FACTOR,
    }
    if artifact is None or artifact.get("status") != "research_candidate":
        result["reason"] = "No evaluated clinical model is loaded."
    elif trial is None:
        result["reason"] = ("This readout's trial has not been ingested yet: use Ingest trial evidence "
                            "under Clinical phase advancement.")
    elif phase is None:
        result["reason"] = "The model covers standalone Phase 1 and Phase 2 trials only."
    elif trial.get("probability") is None:
        result["reason"] = (trial.get("reasons") or ["The model abstained for this trial."])[0]
    elif (reference := phase_reference(artifact, trial["phase"])) is None:
        result["reason"] = "The model has no held-out average for this phase to compare against."
    else:
        return _shifted(result, trial["probability"], reference)
    if published:
        result.update(status="published", pass_probability=result["benchmark_pass_probability"])
    elif "Early Phase 1" in parts:
        result["reason"] = "Early Phase 1 studies have no published pass rate and are outside the model."
    elif not parts or "Phase 4" in parts:
        result["reason"] = "Phase 4 and unphased studies have no next phase to reach."
    return result


def outlook_factor(estimate: dict) -> float:
    """-1..+1: how far the model moves the published odds, as a share of the most it may."""
    return math.log(estimate["odds_factor"]) / math.log(MAX_ODDS_FACTOR)


def readout_outlook(readouts: list[dict], assets: list[dict]) -> dict | None:
    """Value-weighted model view of a company's upcoming readouts, or None without one.

    ``readouts`` carry drug_program, nct_id, expected_date and an available estimate;
    ``assets`` are the valued drugs (name, aliases, rnpv). Each drug counts by its share
    of the company's drug value, so the outlook also says how much value is at stake:
    readouts for a drug worth 5% of the company move it a twentieth as far as readouts
    for the whole company. Several readouts of one drug are averaged first.
    """
    if not readouts:
        return None
    total = sum(max(a["rnpv"] or 0.0, 0.0) for a in assets)
    drugs: dict[str, dict] = {}
    for readout in readouts:
        program = _compact(readout["drug_program"])
        asset = next((a for a in assets if any(k in program for k in drug_keys(a["name"], a.get("aliases")))),
                     None)
        name = asset["name"] if asset else readout["drug_program"]
        share = (max(asset["rnpv"] or 0.0, 0.0) / total) if asset and total else 0.0
        entry = drugs.setdefault(name, {"drug": name, "value_share": share,
                                        "weight": share if share > 0 else UNVALUED_WEIGHT,
                                        "valued": share > 0, "readouts": []})
        estimate = readout["estimate"]
        entry["readouts"].append({
            "nct_id": readout["nct_id"], "expected_date": readout["expected_date"],
            "pass_probability": estimate["pass_probability"],
            "benchmark_pass_probability": estimate["benchmark_pass_probability"],
            "odds_factor": estimate["odds_factor"], "factor": outlook_factor(estimate)})
    for entry in drugs.values():
        n = len(entry["readouts"])
        entry["factor"] = sum(r["factor"] for r in entry["readouts"]) / n
        entry["pass_probability"] = sum(r["pass_probability"] for r in entry["readouts"]) / n
        entry["benchmark_pass_probability"] = sum(r["benchmark_pass_probability"] for r in entry["readouts"]) / n
    weight = min(1.0, sum(e["weight"] for e in drugs.values()))
    # Weights are shares of one company, so they sum to at most 1; the cap guards the
    # small fixed weight of unvalued drugs.
    raw = sum(e["weight"] * e["factor"] for e in drugs.values())
    factor = max(-1.0, min(1.0, raw))
    # Each readout's part of the factor, so a row can say how far it moves the signal.
    scale = factor / raw if raw else 0.0
    for entry in drugs.values():
        for readout in entry["readouts"]:
            readout["share"] = entry["weight"] * readout["factor"] / len(entry["readouts"]) * scale
    ranked = sorted(drugs.values(), key=lambda e: -e["weight"])
    note = "; ".join(
        f"{e['drug']} {e['pass_probability']:.0%} vs {e['benchmark_pass_probability']:.0%} published"
        + (f" ({e['value_share']:.0%} of drug value)" if e["valued"] else " (not valued)")
        + (f" over {len(e['readouts'])} readouts" if len(e["readouts"]) > 1 else "")
        for e in ranked[:3]) + (f"; {len(ranked) - 3} more" if len(ranked) > 3 else "")
    return {"factor": factor, "value_at_stake": weight, "drugs": ranked, "note": note}


def weigh_tree(estimate: dict, tree: dict) -> dict:
    """Probability-weighted value per share at the published and the model-adjusted rate."""
    def weighted(p):
        return p * tree["success_value_per_share"] + (1 - p) * tree["failure_value_per_share"]
    benchmark = tree["pass_probability"]
    return {**estimate,
            "weighted_value_per_share": weighted(benchmark),
            "model_weighted_value_per_share": (weighted(estimate["pass_probability"])
                                               if estimate["status"] == "available" else None)}
