"""Drug-level estimates: matching a valued drug to its trials and shifting the published rate."""
import pytest

from app.services.clinical_programmes import (
    MAX_ODDS_FACTOR,
    adjust,
    benchmark_pass,
    phase_reference,
    programme_estimate,
    weigh_tree,
)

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
