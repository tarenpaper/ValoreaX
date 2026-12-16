"""Drug-level estimates: matching a valued drug to its trials and shifting the published rate."""
import math

import pytest

from app.services.clinical_programmes import (
    MAX_ODDS_FACTOR,
    UNVALUED_WEIGHT,
    adjust,
    benchmark_pass,
    outlook_factor,
    phase_reference,
    programme_estimate,
    readout_estimate,
    readout_outlook,
    weigh_tree,
)
from app.valuation.rnpv_benchmarks import PHASE_SUCCESS

ARTIFACT = {"status": "research_candidate", "evaluation": {"by_phase": {
    "PHASE1": {"calibration_bins": [{"count": 3, "mean_prediction": 0.3}, {"count": 1, "mean_prediction": 0.5}]},
    "PHASE2": {"calibration_bins": [{"count": 1, "mean_prediction": 0.2}]},
}}}


def trial(nct, probability, interventions=("VX-121",), phase="PHASE2", conditions=("Cystic Fibrosis",)):
    return {"nct_id": f"NCT{nct:08d}", "probability": probability, "phase": phase,
            "interventions": list(interventions), "conditions": list(conditions),
            "source_url": f"https://clinicaltrials.gov/study/NCT{nct:08d}",
            "reasons": [] if probability is not None else ["Programme history is missing."]}


def estimate(trials, **kwargs):
    args = {"name": "VX-121", "aliases": [], "phase": "phase_2", "indication": "cystic fibrosis"}
    return programme_estimate(trials, ARTIFACT, **{**args, **kwargs})


def odds(p):
    return p / (1 - p)


def test_published_pass_rate_is_the_ratio_of_cumulative_rates():
    assert benchmark_pass("phase_2") == pytest.approx(0.151 / 0.524)
    assert benchmark_pass("phase_1_2") == pytest.approx(0.079 / 0.151)


def test_reference_is_the_models_average_held_out_prediction_for_the_phase():
    assert phase_reference(ARTIFACT, "PHASE1") == pytest.approx(0.35)
    assert phase_reference(ARTIFACT, "PHASE3") is None


def test_an_average_trial_keeps_the_published_rate_and_the_shift_is_capped():
    assert adjust(0.29, 0.2, 0.2) == pytest.approx((0.29, 1.0, False))
    raised, factor, capped = adjust(0.29, 0.3, 0.2)
    assert odds(raised) / odds(0.29) == pytest.approx(odds(0.3) / odds(0.2)) and not capped
    assert factor == pytest.approx(odds(0.3) / odds(0.2))
    high, factor, capped = adjust(0.29, 0.9, 0.2)
    assert capped and factor == MAX_ODDS_FACTOR
    assert odds(high) / odds(0.29) == pytest.approx(MAX_ODDS_FACTOR)
    low, factor, capped = adjust(0.29, 0.01, 0.2)
    assert capped and factor == pytest.approx(1 / MAX_ODDS_FACTOR) and low < 0.29


def test_the_next_readout_trial_wins_then_same_indication_trials_then_all():
    trials = [trial(1, 0.4), trial(2, 0.2), trial(3, 0.6, conditions=["Asthma"])]
    by_readout = estimate(trials, readout_nct="NCT00000003")
    assert by_readout["basis"] == "next_readout_trial" and by_readout["model_probability"] == 0.6
    by_indication = estimate(trials)
    assert by_indication["basis"] == "indication_trials"
    assert by_indication["model_probability"] == pytest.approx(0.3)
    assert [t["used"] for t in by_indication["trials"]] == [True, True, False]
    elsewhere = estimate(trials, indication="Bronchiectasis disease")
    assert elsewhere["basis"] == "drug_trials" and elsewhere["model_probability"] == pytest.approx(0.4)
    expected, _, _ = adjust(benchmark_pass("phase_2"), 0.3, 0.2)
    assert by_indication["status"] == "available" and by_indication["pass_probability"] == pytest.approx(expected)


def test_trials_match_on_aliases_and_phase_but_not_on_short_or_other_names():
    trials = [trial(1, 0.4, interventions=["Kalydeco 150 mg"]), trial(2, 0.4, phase="PHASE1"),
              trial(3, 0.4, interventions=["Placebo"])]
    assert [t["nct_id"] for t in estimate(trials, name="ivacaftor")["trials"]] == ["NCT00000001"]
    assert len(estimate(trials, name="Kalydeco")["trials"]) == 1
    missing = estimate(trials, name="VX")
    assert missing["status"] == "unavailable" and "No ingested trial names this drug" in missing["reason"]
    combined = estimate([trial(1, None, phase="PHASE1+PHASE2")], phase="phase_1_2")
    assert "standalone Phase 1 trial" in combined["reason"] and "Phase 1/Phase 2" in combined["reason"]


def test_a_later_phase_trial_in_the_indication_means_the_step_is_taken():
    trials = [trial(1, 0.4), trial(2, None, phase="PHASE3")]
    taken = estimate(trials, phase="phase_2_3")
    assert taken["status"] == "unavailable" and "NCT00000002" in taken["reason"]
    # A combined Phase 2/3 trial is not Phase 3 in the training labels either.
    assert estimate([trial(1, 0.4), trial(2, None, phase="PHASE2+PHASE3")])["status"] == "available"
    elsewhere = [trial(1, 0.4), trial(2, None, phase="PHASE3", conditions=["Asthma"])]
    assert estimate(elsewhere)["status"] == "available"


def test_unavailable_estimates_say_why():
    assert "Phase 1 and Phase 2" in estimate([trial(1, 0.4)], phase="phase_3")["reason"]
    assert estimate([trial(1, 0.4)], phase="phase_3")["benchmark_pass_probability"] is None
    unscored = estimate([trial(1, None)])
    assert unscored["status"] == "unavailable" and "Programme history is missing" in unscored["reason"]
    assert len(unscored["trials"]) == 1
    failed = programme_estimate([trial(1, 0.4)], {**ARTIFACT, "status": "evaluation_failed"},
                                name="VX-121", aliases=[], phase="phase_2", indication=None)
    assert failed["reason"] == "No evaluated clinical model is loaded."


def test_tree_is_weighted_at_both_rates_and_only_with_an_estimate():
    tree = {"pass_probability": 0.25, "success_value_per_share": 30.0, "failure_value_per_share": 10.0}
    weighed = weigh_tree({"status": "available", "pass_probability": 0.5}, tree)
    assert weighed["weighted_value_per_share"] == pytest.approx(15.0)
    assert weighed["model_weighted_value_per_share"] == pytest.approx(20.0)
    assert weigh_tree({"status": "unavailable", "pass_probability": None}, tree)[
        "model_weighted_value_per_share"] is None



def test_a_readout_is_estimated_from_its_own_trial():
    estimate = readout_estimate(trial(7, 0.3), ARTIFACT)
    expected, factor, _ = adjust(benchmark_pass("phase_2"), 0.3, 0.2)
    assert estimate["status"] == "available" and estimate["nct_id"] == "NCT00000007"
    assert estimate["pass_probability"] == pytest.approx(expected) and estimate["next_phase"] == "phase_3"
    assert outlook_factor(estimate) == pytest.approx(math.log(factor) / math.log(MAX_ODDS_FACTOR))
    assert "not been ingested" in readout_estimate(None, ARTIFACT, "Phase 2")["reason"]
    assert "Phase 1 and Phase 2" in readout_estimate(trial(7, 0.3, phase="PHASE3"), ARTIFACT, "Phase 3")["reason"]
    assert readout_estimate(trial(7, None), ARTIFACT, "Phase 2")["reason"] == "Programme history is missing."
    assert readout_estimate(trial(7, 0.3), None, "Phase 2")["reason"] == "No evaluated clinical model is loaded."


def test_a_readout_outside_the_model_is_rated_at_the_published_rate():
    phase_3 = readout_estimate(None, ARTIFACT, "Phase 3")
    assert phase_3["status"] == "published" and phase_3["next_phase"] == "filed"
    assert phase_3["pass_probability"] == pytest.approx(PHASE_SUCCESS["phase_3"] / PHASE_SUCCESS["filed"])
    assert phase_3["odds_factor"] is None and "not been ingested" in phase_3["reason"]
    combined = readout_estimate(trial(7, None, phase="PHASE1_PHASE2"), ARTIFACT, "Phase 1 / Phase 2")
    assert combined["status"] == "published" and combined["pass_probability"] == pytest.approx(benchmark_pass("phase_1"))
    # A standalone trial the model abstains on keeps its own phase's published rate and the reason.
    abstained = readout_estimate(trial(7, None), ARTIFACT, "Phase 2")
    assert abstained["status"] == "published" and abstained["reason"] == "Programme history is missing."
    assert readout_estimate(None, None, "Phase 2")["status"] == "published"
    for label, reason in [("Phase 4", "no next phase"), (None, "no next phase"), ("Early Phase 1", "no published")]:
        unrated = readout_estimate(trial(7, 0.3, phase="PHASE3"), ARTIFACT, label)
        assert unrated["status"] == "unavailable" and unrated["pass_probability"] is None
        assert reason in unrated["reason"]


def readout(program, odds_factor, nct=1):
    estimate = {"odds_factor": odds_factor, "pass_probability": 0.4, "benchmark_pass_probability": 0.29}
    return {"drug_program": program, "nct_id": f"NCT{nct:08d}", "expected_date": "2027-03-01",
            "estimate": estimate}


def test_readouts_count_by_their_drugs_share_of_value():
    assets = [{"name": "VX-121", "aliases": ["vanzacaftor"], "rnpv": 300.0},
              {"name": "VX-993", "aliases": [], "rnpv": 100.0}, {"name": "Old", "aliases": [], "rnpv": -50.0}]
    outlook = readout_outlook([readout("Vanzacaftor 20 mg", 2.0), readout("VX-121 tablets", 1.0, 2),
                               readout("VX-993", 0.5, 3), readout("Unknown-77", 2.0, 4)], assets)
    by_drug = {d["drug"]: d for d in outlook["drugs"]}
    # Two readouts of one drug average: (+1 + 0) / 2.
    assert by_drug["VX-121"]["factor"] == pytest.approx(0.5) and by_drug["VX-121"]["weight"] == pytest.approx(0.75)
    assert by_drug["VX-993"]["factor"] == pytest.approx(-1.0) and by_drug["VX-993"]["weight"] == pytest.approx(0.25)
    assert by_drug["Unknown-77"]["weight"] == UNVALUED_WEIGHT and not by_drug["Unknown-77"]["valued"]
    assert outlook["factor"] == pytest.approx(0.75 * 0.5 - 0.25 + UNVALUED_WEIGHT)
    assert outlook["value_at_stake"] == 1.0
    assert outlook["note"].startswith("VX-121 40% vs 29% published (75% of drug value)")
    assert readout_outlook([], assets) is None


def test_each_readout_carries_its_part_of_the_outlook():
    assets = [{"name": "VX-121", "aliases": [], "rnpv": 300.0}, {"name": "VX-993", "aliases": [], "rnpv": 100.0}]
    outlook = readout_outlook([readout("VX-121", 2.0), readout("VX-121", 1.0, 2), readout("VX-993", 0.5, 3)], assets)
    shares = {r["nct_id"]: r["share"] for d in outlook["drugs"] for r in d["readouts"]}
    assert shares["NCT00000001"] == pytest.approx(0.75 * 1.0 / 2) and shares["NCT00000002"] == pytest.approx(0.0)
    assert sum(shares.values()) == pytest.approx(outlook["factor"])
    # Past the ±1 cap, the parts shrink with the total.
    many = readout_outlook([readout(f"Drug-{i:03d}", 2.0, i) for i in range(60)], [])
    assert many["factor"] == 1.0
    assert sum(r["share"] for d in many["drugs"] for r in d["readouts"]) == pytest.approx(1.0)


def test_a_small_drug_moves_the_outlook_only_as_far_as_its_value():
    assets = [{"name": "Big", "aliases": [], "rnpv": 950.0}, {"name": "Tiny-1", "aliases": [], "rnpv": 50.0}]
    outlook = readout_outlook([readout("Tiny-1", 2.0)], assets)
    assert outlook["factor"] == pytest.approx(0.05) and outlook["value_at_stake"] == pytest.approx(0.05)



def test_readouts_of_an_unvalued_drug_group_under_its_name():
    assets = [{"name": "VX-407", "aliases": [], "rnpv": None}]
    outlook = readout_outlook([readout("14C-VX-407", 1.0), readout("VX-407", 2.0, 2)], assets)
    assert [(d["drug"], d["weight"], len(d["readouts"])) for d in outlook["drugs"]] == [("VX-407", UNVALUED_WEIGHT, 2)]
