"""Synthetic fixtures verify mechanics only; never evidence of clinical accuracy."""
import copy
import json
from datetime import UTC, datetime
from unittest.mock import Mock

import pytest
from conftest import ACCOUNT_ID

from app.ml.__main__ import main, read_jsonl
from app.ml.data import (
    build_dataset,
    digest,
    validate_follow_up,
    validate_label,
    validate_snapshot,
)
from app.ml.data import snapshot as bare_snapshot
from app.ml.features import features, row_features
from app.ml.prediction import predict, validate_artifact
from app.ml.text_features import protocol_text, tfidf_values
from app.ml.training import hazard_probability, person_periods, temporal_split, train
from app.models import Company, DrugAsset, RawProviderResponse
from app.providers.base import ProviderError
from app.providers.clinicaltrials import ClinicalTrialsCatalystProvider, StudyBatch
from app.services.llm_clinical import clinical_evidence_for

CONTEXT = {"as_of": "2020-01-01", "index_version": 1, "index_built_at": "2026-12-01T00:00:00Z",
           "product_resolved": True, "product_prior_trials": 2, "product_prior_max_phase": 1,
           "product_prior_beyond_own_phase": 0, "product_years_since_first_trial": 1.5,
           "sponsor_prior_trials": 40, "sponsor_prior_late_phase_trials": 5,
           "therapeutic_areas": ["oncology"]}


def snapshot(*args, context=CONTEXT, **kwargs):
    """Test rows carry a fixed registry context unless a test says otherwise."""
    row = bare_snapshot(*args, **kwargs)
    if context is not None:
        row["context"] = dict(context)
    return row


def study(n=1, allocation="RANDOMIZED", narrative="synthetic trial treatment study"):
    return {"protocolSection": {
        "identificationModule": {"nctId": f"NCT{n:08d}", "briefTitle": "Synthetic trial"},
        "statusModule": {"overallStatus": "RECRUITING"},
        "descriptionModule": {"briefSummary": narrative,
                              "detailedDescription": "Registered protocol hypothesis"},
        "designModule": {"studyType": "INTERVENTIONAL", "phases": ["PHASE2"],
                         "enrollmentInfo": {"count": 100, "type": "ESTIMATED"},
                         "designInfo": {"allocation": allocation}},
        "armsInterventionsModule": {"interventions": [{"name": "Synthetic drug", "type": "DRUG"}]},
        "outcomesModule": {"primaryOutcomes": [{"measure": "Synthetic primary endpoint"}]},
    }}


def label(n=1, year=2020, outcome=1):
    result = {"nct_id": f"NCT{n:08d}", "target": "next_phase_transition", "outcome": outcome,
            "from_phase": "PHASE2", "to_phase": "PHASE3", "indication": "Synthetic condition",
            "drug_group": f"synthetic-family-{n}", "prediction_at": f"{year}-02-01T00:00:00Z",
            "outcome_at": f"{year}-06-01T00:00:00Z", "known_at": f"{year}-07-01T00:00:00Z",
            "reviewed_at": "2024-01-01T00:00:00Z", "reviewer": "Synthetic test curator",
            "source_url": "https://example.com/synthetic-fixture", "rationale": "Synthetic test only"}
    if outcome:
        result["next_trial_nct"] = f"NCT{n + 10000000:08d}"
    else:
        result["negative_reason"] = "documented_discontinuation"
    return result


def test_features_use_posted_results_but_exclude_later_status_and_identity():
    original = study()
    changed = copy.deepcopy(original)
    changed["resultsSection"] = {"outcomeMeasuresModule": {"outcomeMeasures": [
        {"type": "PRIMARY", "title": "Response", "analyses": [{"pValue": "0.01"}]}
    ]}}
    changed["hasResults"] = True
    p = changed["protocolSection"]
    p["statusModule"] = {"overallStatus": "TERMINATED", "whyStopped": "efficacy"}
    p["identificationModule"]["nctId"] = "NCT99999999"
    assert features(original) | {"posted_results_available": 1.0} == features(changed)
    assert protocol_text(original) != protocol_text(changed)
    assert "efficacy" not in protocol_text(changed)
    # The landmark is completion, so the enrollment registered by then counts.
    p["designModule"]["enrollmentInfo"] = {"count": 999, "type": "ACTUAL"}
    assert features(changed)["enrollment_log"] > 0
    assert features(changed)["enrollment_missing"] == 0


def test_snapshot_integrity_and_temporal_join():
    old = snapshot(study(), "2020-01-01T00:00:00Z")
    future = snapshot(study(), "2020-03-01T00:00:00Z")
    rows, counts = build_dataset([future, old], [label()], "2025-01-01T00:00:00Z")
    assert not counts
    assert rows[0]["snapshot"] == old
    rows, counts = build_dataset([future], [label()], "2025-01-01T00:00:00Z")
    assert rows == [] and counts == {"no_snapshot_before_prediction": 1}
    old["study"]["hasResults"] = True
    with pytest.raises(ValueError, match="hash"):
        build_dataset([old], [label()], "2025-01-01T00:00:00Z")


@pytest.mark.parametrize("change", [{"target": "approval"}, {"outcome": True}, {"outcome": "completed"},
                                   {"reviewer": ""}, {"known_at": "2019-01-01T00:00:00Z"},
                                   {"prediction_at": "2020-01-01"}, {"source_url": "javascript:bad"},
                                   {"to_phase": "PHASE4"}, {"next_trial_nct": "NCT00000001"}])
def test_invalid_labels_rejected(change):
    with pytest.raises(ValueError):
        validate_label(label() | change)


def test_no_progression_needs_reviewed_followup():
    negative = label(outcome=0)
    with pytest.raises(ValueError, match="three years"):
        validate_label(negative | {"negative_reason": "reviewed_no_transition"})
    with pytest.raises(ValueError, match="negative_reason"):
        validate_label(negative | {"negative_reason": "COMPLETED"})


def test_unknown_unavailable_duplicate_and_resolved_outcomes():
    s = snapshot(study(), "2020-01-01T00:00:00Z")
    assert build_dataset([s], [], "2025-01-01T00:00:00Z") == ([], {})
    assert build_dataset([s], [label()], "2023-01-01T00:00:00Z")[1] == {"label_not_available_as_of": 1}
    with pytest.raises(ValueError, match="Duplicate"):
        build_dataset([s], [label(), label()], "2025-01-01T00:00:00Z")
    terminal = study()
    terminal["protocolSection"]["statusModule"]["overallStatus"] = "TERMINATED"
    assert build_dataset([snapshot(terminal, s["retrieved_at"])], [label()],
                         "2025-01-01T00:00:00Z")[1] == {"ineligible_snapshot": 1}


def test_temporal_split_purges_drug_groups_and_late_outcomes():
    rows = [{"label": label(1, 2020)}, {"label": label(2, 2021) | {"drug_group": "synthetic-family-1"}},
            {"label": label(3, 2021)}, {"label": label(4, 2022)},
            {"label": label(5, 2020) | {"known_at": "2022-01-01T00:00:00Z"}},
            {"label": label(6, 2020) | {"known_at": "2021-06-01T00:00:00Z"}},
            {"label": label(7, 2023) | {"known_at": "2026-01-01T00:00:00Z"}}]
    split, excluded = temporal_split(rows, "2020-12-31T23:59:59Z", "2021-12-31T23:59:59Z",
                                     "2025-01-01T00:00:00Z")
    # Trial 6 became known after train_until but before the deployment cut-off: usable.
    assert [[r["label"]["nct_id"] for r in s] for s in split.values()] == [
        [label(1, 2020)["nct_id"], label(6, 2020)["nct_id"]], [label(3, 2021)["nct_id"]],
        [label(4, 2022)["nct_id"]]]
    assert excluded == {"outcome_unavailable_at_fit_boundary": 1, "drug_group_overlap": 1,
                        "outcome_not_known_as_of": 1}


@pytest.fixture(scope="module")
def trained():
    pytest.importorskip("sklearn")
    snapshots, labels = [], []
    for year, count in ((2020, 120), (2021, 50), (2022, 50)):
        for i in range(count):
            n = len(labels) + 1
            allocation = "RANDOMIZED" if i % 3 else "NON_RANDOMIZED"
            narrative = ("promising biomarker response expected" if i % 2 else
                         "dose limiting toxicity concerns expected")
            snapshots.append(snapshot(study(n, allocation, narrative),
                                      f"{year}-01-01T00:00:00Z"))
            labels.append(label(n, year, int(i % 2 == 1)))
    return train(snapshots, labels, train_until="2020-12-31T23:59:59Z",
                 calibrate_until="2021-12-31T23:59:59Z", as_of="2025-01-01T00:00:00Z")


def test_training_metrics_and_json_inference_agree(trained):
    import numpy as np
    validate_artifact(trained)
    assert trained["status"] == "research_candidate"
    assert trained["evaluation"]["model"]["brier"] < trained["evaluation"]["phase_baseline"]["brier"]
    assert trained["evaluation"]["model"]["brier"] < trained["evaluation"]["design_only_baseline"]["brier"]
    fresh = snapshot(study(999, narrative="promising biomarker response expected"),
                     "2025-06-01T00:00:00Z")
    output = predict(fresh, json.loads(json.dumps(trained)))
    f = row_features(fresh)
    meta = [f.get(name.removeprefix("design:"), 0) / scale for name, scale in zip(
        trained["feature_names"][:trained["meta_feature_count"]],
        trained["scale"][:trained["meta_feature_count"]], strict=True)]
    text, coverage = tfidf_values(protocol_text(fresh["study"]), trained["text_vocabulary"],
                                  trained["text_idf"])
    weighted = [value / scale for value, scale in zip(
        text, trained["scale"][trained["meta_feature_count"]:], strict=True)]
    assert coverage > 0.15
    vector = np.array([meta + weighted])
    raw = (vector @ np.array(trained["coefficients"]) + trained["intercept"]).item()
    hazard = trained["hazard"]
    expected = hazard_probability([raw], hazard["interval_intercepts"],
                                  trained["calibration_slope"],
                                  hazard["calibration_interval_intercepts"])[0]
    assert output["probability"] == pytest.approx(expected)
    # The same hazards by hand: survive every period, then take the complement.
    survive = 1.0
    for a, c in zip(hazard["interval_intercepts"], hazard["calibration_interval_intercepts"],
                    strict=True):
        survive *= 1 - 1 / (1 + np.exp(-(trained["calibration_slope"] * (raw + a) + c)))
    assert output["probability"] == pytest.approx(1 - survive)
    assert output["drivers"]
    from sklearn.feature_extraction.text import TfidfVectorizer
    vec = TfidfVectorizer(ngram_range=(1, 2), sublinear_tf=True,
                          vocabulary=trained["text_vocabulary"])
    vec.idf_ = np.array(trained["text_idf"])
    assert text == pytest.approx(vec.transform([protocol_text(fresh["study"])]).toarray()[0])


def test_prediction_abstains_when_not_supported(trained):
    sample = study(999, narrative="promising biomarker response expected")
    assert predict(snapshot(sample, "2025-06-01T00:00:00Z"), None)["probability"] is None
    assert predict(snapshot(study(1), "2025-06-01T00:00:00Z"), trained)["probability"] is None
    assert predict(snapshot(sample, "2024-06-01T00:00:00Z"), trained)["probability"] is None
    unseen = study(999, "NEW_ALLOCATION", "promising biomarker response expected")
    assert predict(snapshot(unseen, "2025-06-01T00:00:00Z"), trained)["probability"] is None
    completed = copy.deepcopy(sample)
    completed["protocolSection"]["statusModule"]["overallStatus"] = "COMPLETED"
    completed["resultsSection"] = {"outcomeMeasuresModule": {"outcomeMeasures": [
        {"type": "PRIMARY", "title": "Biomarker response", "analyses": [{"pValue": "0.03"}]}
    ]}}
    assert protocol_text(completed) != protocol_text(sample)
    completed_prediction = predict(snapshot(completed, "2025-06-01T00:00:00Z"), trained)
    assert completed_prediction["probability"] is not None
    assert completed_prediction["next_phase"] == "PHASE3"
    phase3 = copy.deepcopy(sample)
    phase3["protocolSection"]["designModule"]["phases"] = ["PHASE3"]
    assert predict(snapshot(phase3, "2025-06-01T00:00:00Z"), trained)["probability"] is None
    failed = copy.deepcopy(trained)
    failed["status"] = "evaluation_failed"
    failed["model_id"] = digest({k: v for k, v in failed.items() if k != "model_id"})
    assert predict(snapshot(sample, "2025-06-01T00:00:00Z"), failed)["probability"] is None
    failed["intercept"] = 999
    with pytest.raises(ValueError, match="integrity"):
        validate_artifact(failed)
    legacy = copy.deepcopy(trained)
    legacy["artifact_version"] = 1
    legacy["model_id"] = digest({k: v for k, v in legacy.items() if k != "model_id"})
    with pytest.raises(ValueError, match="Unsupported"):
        validate_artifact(legacy)


def test_training_rejects_small_dataset():
    pytest.importorskip("sklearn")
    with pytest.raises(ValueError, match="Insufficient train data"):
        train([], [], train_until="2020-12-31T23:59:59Z", calibrate_until="2021-12-31T23:59:59Z",
              as_of="2025-01-01T00:00:00Z")


def response(payload):
    r = Mock()
    r.json.return_value = payload
    return r


def test_full_ingestion_paginates_deduplicates_and_discloses_truncation():
    provider = ClinicalTrialsCatalystProvider("test")
    provider._session = Mock()
    provider._session.get.side_effect = [response({"studies": [study(1)], "nextPageToken": "page2"}),
                                         response({"studies": [study(1), study(2)], "nextPageToken": "page3"})]
    batch = provider.fetch_studies(query="AREA[StudyType]INTERVENTIONAL", limit=2)
    assert len(batch.studies) == 2 and batch.truncated
    assert provider._session.get.call_count == 2
    # No milestone date is required for ML ingestion.
    assert not batch.studies[0]["protocolSection"]["statusModule"].get("startDateStruct")


def test_pagination_rejects_repeated_token_and_malformed_page():
    provider = ClinicalTrialsCatalystProvider("test")
    provider._session = Mock()
    provider._session.get.return_value = response({"studies": [study()], "nextPageToken": "same"})
    with pytest.raises(ProviderError, match="pagination"):
        provider.fetch_studies(query="drug")
    provider._session.get.return_value = response({"studies": [None]})
    with pytest.raises(ProviderError, match="malformed"):
        provider.fetch_studies(query="drug")


def test_cli_ingest_is_idempotent_and_preserves_first_observation(tmp_path, monkeypatch):
    monkeypatch.setattr(ClinicalTrialsCatalystProvider, "fetch_studies",
                        lambda *a, **k: StudyBatch([study()], False))
    path = str(tmp_path / "snapshots.jsonl")
    main(["ingest", "--query", "test", "--output", path])
    first = read_jsonl(path)
    main(["ingest", "--query", "test", "--output", path])
    assert read_jsonl(path) == first
    assert datetime.fromisoformat(first[0]["retrieved_at"]).date() == datetime.now(UTC).date()
    assert json.loads((tmp_path / "snapshots.jsonl.manifest.json").read_text())["added"] == 0


def test_clinical_ml_api_is_account_scoped_and_no_model_is_explicit(client, db, app, monkeypatch):
    c = Company(ticker="TEST", name="Test sponsor", owner_id=ACCOUNT_ID)
    other = Company(ticker="SECRET", name="Other", owner_id="other-user")
    db.session.add_all([c, other])
    db.session.commit()
    app.config["CLINICAL_ML_MODEL_PATH"] = ""
    assert client.get("/api/v1/companies/SECRET/clinical-ml").status_code == 404
    assert client.post(f"/api/v1/companies/{other.id}/clinical-ml/ingest").status_code == 404
    result = client.get("/api/v1/companies/TEST/clinical-ml").get_json()
    assert result["model_status"] == "not_configured" and result["trials"] == []
    assert result["programmes"] == []
    assert client.post("/api/v1/companies/TEST/clinical-ml/ingest").status_code == 422
    app.config["CATALYST_PROVIDER"] = "clinicaltrials"
    monkeypatch.setattr(ClinicalTrialsCatalystProvider, "fetch_studies",
                        lambda *a, **k: StudyBatch([study()], True))
    response = client.post("/api/v1/companies/TEST/clinical-ml/ingest")
    assert response.status_code == 201
    data = response.get_json()
    assert data["truncated"] and data["trials"][0]["probability"] is None
    evidence = clinical_evidence_for(db.session, c)
    assert evidence[0]["data"]["cohort_truncated"] is True
    assert evidence[1]["data"]["study"]["protocolSection"]["outcomesModule"]
    assert "model_id" not in json.dumps(evidence)
    assert clinical_evidence_for(db.session, other)[0]["data"]["total_trials"] == 0
    assert db.session.query(RawProviderResponse).filter_by(resource_type="clinical_ml_cohort").count() == 1
    # Empty refresh clears latest coverage without deleting history.
    monkeypatch.setattr(ClinicalTrialsCatalystProvider, "fetch_studies",
                        lambda *a, **k: StudyBatch([], False))
    assert client.post("/api/v1/companies/TEST/clinical-ml/ingest").get_json()["trials"] == []
    assert clinical_evidence_for(db.session, c)[0]["data"]["total_trials"] == 0
    app.config["CLINICAL_ML_MODEL_PATH"] = "/missing/model.json"
    assert client.get("/api/v1/companies/TEST/clinical-ml").get_json()["model_error"]


def test_holdout_evaluation_scores_unseen_cohort_and_refuses_used_trials(trained):
    from app.ml.validation import evaluate_holdout
    snapshots, labels = [], []
    for i in range(30):
        n = 5000 + i
        narrative = ("promising biomarker response expected" if i % 2 else
                     "dose limiting toxicity concerns expected")
        snapshots.append(snapshot(study(n, "RANDOMIZED", narrative), "2019-01-01T00:00:00Z"))
        labels.append(label(n, 2020, int(i % 2 == 1)))
    used = trained["splits"]["train"]["nct_ids"][0]
    reused = label(int(used[3:]), 2020, 1)
    reused["drug_group"] = "fresh-family"
    snapshots.append(snapshot(study(int(used[3:])), "2019-01-01T00:00:00Z"))
    report = evaluate_holdout(trained, snapshots, labels + [reused], "2025-01-01T00:00:00Z")
    assert report["kind"] == "locked_holdout"
    assert report["metrics"]["n"] == 30
    assert report["exclusions"]["trial_used_in_development"] == 1
    assert report["metrics"]["roc_auc"] > 0.9
    probabilities = {p["nct_id"]: p["probability"] for p in report["predictions"]}
    fresh = snapshot(study(5001, "RANDOMIZED", "promising biomarker response expected"),
                     "2025-06-01T00:00:00Z")
    assert predict(fresh, trained)["probability"] == pytest.approx(probabilities["NCT00005001"])


def test_benchmark_uses_only_snapshots_from_before_completion(trained):
    from app.ml.validation import evaluate_benchmark
    snapshots = [snapshot(study(6001, narrative="promising biomarker response expected"),
                          "2021-01-01T00:00:00Z"),
                 snapshot(study(6002, narrative="dose limiting toxicity concerns expected"),
                          "2023-01-01T00:00:00Z")]
    benchmark = [{"nct_id": "NCT00006001", "from_phase": "PHASE2", "outcome": 1,
                  "completion_date": "2022-03-01", "label_definition": "external"},
                 {"nct_id": "NCT00006002", "from_phase": "PHASE2", "outcome": 0,
                  "completion_date": "2022-03-01", "label_definition": "external"},
                 {"nct_id": "NCT00006003", "from_phase": "PHASE3", "outcome": 0,
                  "completion_date": "2022-03-01"}]
    report = evaluate_benchmark(trained, snapshots, benchmark)
    assert report["metrics"]["n"] == 1
    assert report["exclusions"] == {"no_snapshot_before_completion": 1, "invalid_benchmark_row": 1}
    assert report["label_definitions"] == {"external": 1}


def test_cli_evaluate_writes_report(trained, tmp_path):
    model = tmp_path / "model.json"
    model.write_text(json.dumps(trained))
    snaps = tmp_path / "snapshots.jsonl"
    snaps.write_text(json.dumps(snapshot(study(7001), "2021-01-01T00:00:00Z")) + "\n")
    bench = tmp_path / "bench.jsonl"
    bench.write_text(json.dumps({"nct_id": "NCT00007001", "from_phase": "PHASE2", "outcome": 1,
                                 "completion_date": "2022-01-01"}) + "\n")
    out = tmp_path / "report.json"
    main(["evaluate", "--snapshots", str(snaps), "--model", str(model),
          "--benchmark", str(bench), "--output", str(out)])
    assert json.loads(out.read_text())["metrics"]["n"] == 1
    with pytest.raises(SystemExit):
        main(["evaluate", "--snapshots", str(snaps), "--model", str(model),
              "--holdout-labels", str(bench), "--output", str(out)])


def test_reconstructed_snapshots_only_join_when_allowed_and_observed_wins():
    s = study(8001)
    reconstructed = snapshot(s, "2026-01-01T00:00:00Z", effective_at="2020-01-15T00:00:00Z")
    lab = label(8001, 2020, 1)
    assert reconstructed["provenance"] == "reconstructed"
    rows, excluded = build_dataset([reconstructed], [lab], "2025-01-01T00:00:00Z")
    assert not rows and excluded == {"no_snapshot_before_prediction": 1}
    rows, _ = build_dataset([reconstructed], [lab], "2025-01-01T00:00:00Z",
                            allow_reconstructed=True)
    assert rows[0]["snapshot"]["provenance"] == "reconstructed"
    observed = snapshot(study(8001, narrative="observed wording"), "2019-12-01T00:00:00Z")
    rows, _ = build_dataset([reconstructed, observed], [lab], "2025-01-01T00:00:00Z",
                            allow_reconstructed=True)
    assert rows[0]["snapshot"]["provenance"] == "observed"


def test_reconstructed_snapshot_rejects_later_results_and_tampering():
    s = study(8002)
    s["resultsSection"] = {"outcomeMeasuresModule": {"outcomeMeasures": []}}
    with pytest.raises(ValueError, match="results posted later"):
        snapshot(s, "2026-01-01T00:00:00Z", effective_at="2020-01-15T00:00:00Z")
    with pytest.raises(ValueError, match="earlier date"):
        snapshot(study(8002), "2020-01-01T00:00:00Z", effective_at="2021-01-15T00:00:00Z")
    row = snapshot(study(8002), "2026-01-01T00:00:00Z", effective_at="2020-01-15T00:00:00Z")
    row["provenance"] = "observed"
    with pytest.raises(ValueError):
        validate_snapshot(row)


def test_training_records_provenance_and_limitations():
    pytest.importorskip("sklearn")
    snapshots, labels = [], []
    for year, count in ((2020, 120), (2021, 50), (2022, 50)):
        for i in range(count):
            n = len(labels) + 1
            narrative = ("promising biomarker response expected" if i % 2 else
                         "dose limiting toxicity concerns expected")
            snapshots.append(snapshot(study(n, "RANDOMIZED", narrative), "2024-06-01T00:00:00Z",
                                      effective_at=f"{year}-01-01T00:00:00Z"))
            lab = label(n, year, int(i % 2 == 1))
            lab["adjudication"] = "automated"
            labels.append(lab)
    artifact = train(snapshots, labels, train_until="2020-12-31T23:59:59Z",
                     calibrate_until="2021-12-31T23:59:59Z", as_of="2025-01-01T00:00:00Z",
                     allow_reconstructed=True)
    assert artifact["provenance"]["train"] == {"snapshots": {"reconstructed": 120},
                                               "labels": {"automated": 120}}
    assert any("reconstructed" in item for item in artifact["limitations"])
    assert any("automated rules" in item for item in artifact["limitations"])
    validate_artifact(artifact)


def follow_up(n=1, start="2019-01-01", until="2020-12-31", event=None):
    record = {"nct_id": f"NCT{n:08d}", "target": "next_phase_transition",
              "from_phase": "PHASE2", "to_phase": "PHASE3", "horizon_years": 3,
              "prediction_at": f"{start}T00:00:00Z", "observed_until": f"{until}T00:00:00Z",
              "event_at": event and f"{event}T00:00:00Z", "drug_group": f"synthetic-family-{n}",
              "reviewed_at": "2020-12-31T00:00:00Z", "reviewer": "Synthetic test curator",
              "rationale": "Synthetic test only", "adjudication": "automated"}
    if event:
        record["next_trial_nct"] = f"NCT{n + 10000000:08d}"
    return record


def test_follow_up_records_are_point_in_time():
    assert validate_follow_up(follow_up())["observed_until"] == "2020-12-31T00:00:00Z"
    for bad in ({"event_at": "2021-03-01T00:00:00Z"},            # after follow-up stopped
                {"observed_until": "2022-06-01T00:00:00Z"},      # after it was reviewed
                {"prediction_at": "2016-01-01T00:00:00Z"},       # follow-up past the horizon
                {"horizon_years": "3"}):
        with pytest.raises(ValueError):
            validate_follow_up(follow_up() | bad)


def test_person_periods_use_only_intervals_observed_to_their_end():
    # Two years observed: four half-year periods, no event.
    assert person_periods(follow_up()) == [(0, 0), (1, 0), (2, 0), (3, 0)]
    # An event in the second half-year ends follow-up there.
    assert person_periods(follow_up(event="2019-09-01")) == [(0, 0), (1, 1)]
    # Censored mid-period: the open period is dropped even though nothing happened in it.
    assert person_periods(follow_up(until="2019-10-01")) == [(0, 0)]
    # An event in a period still open at the cut-off is not used either.
    assert person_periods(follow_up(until="2020-11-01", event="2020-10-15")) == [
        (0, 0), (1, 0), (2, 0)]
    # A complete label is observed for the whole horizon.
    negative = label(outcome=0) | {"outcome_at": "2023-03-01T00:00:00Z"}
    assert person_periods(negative) == [(k, 0) for k in range(6)]
    assert person_periods(label(outcome=1)) == [(0, 1)]


def test_split_takes_the_pool_from_follow_up_reviewed_by_the_cutoff():
    pool = [{"label": validate_follow_up(follow_up(1, "2019-01-01"))},
            {"label": validate_follow_up(follow_up(2, "2020-03-01"))},
            {"label": validate_follow_up(follow_up(3, "2020-03-01")
                                         | {"reviewed_at": "2026-01-01T00:00:00Z"})}]
    rows = [{"label": label(4, 2019)}, {"label": label(5, 2022)}]
    split, excluded = temporal_split(rows, "2019-12-31T23:59:59Z", "2020-12-31T23:59:59Z",
                                     "2025-01-01T00:00:00Z", follow_up_rows=pool)
    assert [[r["label"]["nct_id"] for r in s] for s in split.values()] == [
        ["NCT00000001"], ["NCT00000002"], ["NCT00000005"]]
    assert excluded == {"follow_up_reviewed_after_cutoff": 1}


def test_hazard_probability_is_one_minus_survival():
    assert hazard_probability([0.0], [0.0, 0.0], 1.0, [0.0, 0.0])[0] == pytest.approx(0.75)


def test_ingestion_also_searches_each_valued_drug_by_name(client, db, app, monkeypatch):
    company = Company(ticker="NAMED", name="Named sponsor", owner_id=ACCOUNT_ID)
    db.session.add(company)
    db.session.flush()
    db.session.add_all([
        DrugAsset(company_id=company.id, key="vx121", name="VX-121", kind="pipeline", phase="phase_2"),
        # Descriptions, late-stage drugs and excluded drugs are not searched.
        DrugAsset(company_id=company.id, key="desc", name="investigational pandemic influenza vaccine",
                  kind="pipeline", phase="phase_1"),
        DrugAsset(company_id=company.id, key="late", name="VX-999", kind="pipeline", phase="phase_3"),
        DrugAsset(company_id=company.id, key="off", name="VX-555", kind="pipeline", phase="phase_1",
                  included=False),
    ])
    db.session.commit()
    app.config["CATALYST_PROVIDER"] = "clinicaltrials"
    app.config["CLINICAL_ML_MODEL_PATH"] = ""
    calls = []

    def fetch(self, **kwargs):
        calls.append(kwargs)
        # The drug search finds the sponsor's trial again and one run by a partner.
        return StudyBatch([study(1)] if "sponsor" in kwargs else [study(1), study(2)], False)

    monkeypatch.setattr(ClinicalTrialsCatalystProvider, "fetch_studies", fetch)
    data = client.post("/api/v1/companies/NAMED/clinical-ml/ingest").get_json()
    assert [c.get("intervention") for c in calls] == [None, "VX-121"]
    assert [(t["nct_id"], t["company_match"]) for t in data["trials"]] == [
        ("NCT00000001", "unverified_sponsor_name"), ("NCT00000002", "drug_name_search")]
    assert [p["programme"] for p in data["programmes"]] == [
        "VX-121", "investigational pandemic influenza vaccine"]
    assert data["programmes"][0]["reason"] == "No evaluated clinical model is loaded."


def index_record(n, product, sponsor, submitted, phases, other_names=()):
    return {"nct": f"NCT{n:08d}", "phases": list(phases), "submitted": submitted, "sponsor": sponsor,
            "products": [{"name": product, "other_names": list(other_names)}],
            "intervention_mesh": [], "conditions": ["Asthma"], "condition_mesh": [],
            "condition_ancestors": [], "condition_ancestor_terms": ["Respiratory Tract Diseases"]}


def registry_index():
    from app.ml.registry import RegistryIndex
    records = [
        # Two single-product entries join the code name to its generic name.
        index_record(1, "VX-121", "Vertex", "2015-01-10", ["PHASE1"], ["vanzacaftor"]),
        index_record(2, "vanzacaftor", "Vertex", "2016-05-01", ["PHASE2"], ["VX-121"]),
        index_record(3, "VX-121", "Vertex", "2019-03-03", ["PHASE3"]),
        index_record(4, "vanzacaftor", "Partner Bio", "2020-02-02", ["PHASE2"]),
        index_record(5, "otherumab", None, "2018-08-08", ["PHASE1", "PHASE2"]),
        index_record(6, "otherumab", "Vertex", "2021-01-01", ["PHASE3"]),
    ]
    return RegistryIndex(records, "2026-12-01T00:00:00Z")


def test_serving_index_gives_the_same_context_as_the_full_index(tmp_path):
    from app.ml.registry import ServingIndex, load_index
    full = registry_index()
    path = tmp_path / "serving.json.gz"
    ServingIndex.write(path, full)
    serving = load_index(str(path))
    assert isinstance(serving, ServingIndex) and serving.records == {}
    probes = [*full.records.values(), index_record(9, "VX-121", "vertex", "2024-01-01", ["PHASE2"]),
              index_record(10, "unknown", "Nobody", "2024-01-01", ["PHASE1"])]
    for day in ("2015-01-10", "2016-06-01", "2020-02-02", "2026-12-15"):
        for rec in probes:
            assert serving.context(rec, day) == full.context(rec, day), (rec["nct"], day)
    late = serving.context(probes[6], "2026-12-15")
    assert late["product_prior_trials"] == 4 and late["product_prior_sponsors"] == 2
    assert late["sponsor_prior_trials"] == 4 and late["sponsor_prior_late_phase_trials"] == 2


def test_serving_index_version_is_checked(tmp_path):
    import gzip

    from app.ml.registry import load_index
    path = tmp_path / "future.json.gz"
    with gzip.open(path, "wt") as fh:
        fh.write(json.dumps({"index_version": 1, "serving_version": 99, "built_at": "x"}) + "\n{}\n")
    with pytest.raises(ValueError, match="serving index version"):
        load_index(str(path))


def test_a_stale_registry_copy_makes_predictions_abstain(trained):
    fresh = snapshot(study(900), "2026-02-01T00:00:00Z",
                     context={**CONTEXT, "index_built_at": "2025-12-01T00:00:00Z"})
    stale = snapshot(study(901), "2026-02-01T00:00:00Z",
                     context={**CONTEXT, "index_built_at": "2025-06-01T00:00:00Z"})
    reasons = [r for r in predict(stale, trained)["reasons"] if "registry copy" in r]
    assert reasons and not [r for r in predict(fresh, trained)["reasons"] if "registry copy" in r]


def test_config_uses_the_shipped_bundle_unless_overridden(tmp_path, monkeypatch):
    from app import config
    monkeypatch.setattr(config, "CLINICAL_MODEL_BUNDLE", tmp_path)
    monkeypatch.delenv("CLINICAL_ML_MODEL_PATH", raising=False)
    assert config._bundled("CLINICAL_ML_MODEL_PATH", config.BUNDLED_MODEL) == ""
    (tmp_path / config.BUNDLED_MODEL).write_text("{}")
    assert config._bundled("CLINICAL_ML_MODEL_PATH", config.BUNDLED_MODEL) == str(tmp_path / config.BUNDLED_MODEL)
    monkeypatch.setenv("CLINICAL_ML_MODEL_PATH", "")
    assert config._bundled("CLINICAL_ML_MODEL_PATH", config.BUNDLED_MODEL) == ""


def test_bundle_ships_only_a_passing_model_with_the_serving_index(trained, tmp_path):
    from app.ml.__main__ import bundle
    from app.ml.registry import RegistryIndex, ServingIndex, load_index
    full = registry_index()
    index_path = tmp_path / "full.jsonl.gz"
    RegistryIndex.write(index_path, list(full.records.values()), full.built_at)
    passing = {**trained, "status": "research_candidate"}
    passing["model_id"] = digest({k: v for k, v in passing.items() if k != "model_id"})
    model_path = tmp_path / "model.json"
    model_path.write_text(json.dumps(passing))
    manifest = bundle(str(model_path), str(index_path), str(tmp_path / "out"))
    assert manifest["model_id"] == passing["model_id"] and manifest["registry_trials"] == 6
    assert isinstance(load_index(str(tmp_path / "out" / "registry-serving.json.gz")), ServingIndex)
    assert json.loads((tmp_path / "out" / "phase-transition-model.json").read_text()) == passing
    failed = {**trained, "status": "evaluation_failed"}
    failed["model_id"] = digest({k: v for k, v in failed.items() if k != "model_id"})
    model_path.write_text(json.dumps(failed))
    with pytest.raises(ValueError, match="passed held-out evaluation"):
        bundle(str(model_path), str(index_path), str(tmp_path / "out2"))


def test_readouts_are_fetched_by_id_and_estimated_point_in_time(client, db, app, monkeypatch):
    from datetime import date, timedelta

    from app.models import CatalystEvent
    from app.services.clinical_ml import readout_estimates
    company = Company(ticker="READ", name="Readout sponsor", owner_id=ACCOUNT_ID)
    db.session.add(company)
    db.session.flush()
    soon = date.today() + timedelta(days=60)
    db.session.add_all([
        CatalystEvent(company_id=company.id, drug_program="VX-121", event_type="phase_readout",
                      trial_phase="Phase 2", expected_date=soon, outcome="pending",
                      source="clinicaltrials", external_id="NCT00000003"),
        # Past, resolved and manual events are not readouts to fetch.
        CatalystEvent(company_id=company.id, drug_program="VX-121", event_type="phase_readout",
                      trial_phase="Phase 2", expected_date=date.today() - timedelta(days=5), outcome="pending",
                      source="clinicaltrials", external_id="NCT00000004"),
        CatalystEvent(company_id=company.id, drug_program="VX-121", event_type="pdufa",
                      expected_date=soon, outcome="pending", source="manual"),
    ])
    db.session.commit()
    app.config["CATALYST_PROVIDER"] = "clinicaltrials"
    calls = []

    def fetch(self, **kwargs):
        calls.append(kwargs)
        return StudyBatch([study(3)] if kwargs.get("ids") else [study(1)], False)

    monkeypatch.setattr(ClinicalTrialsCatalystProvider, "fetch_studies", fetch)
    data = client.post("/api/v1/companies/READ/clinical-ml/ingest").get_json()
    assert [c.get("ids") for c in calls] == [None, ["NCT00000003"]]
    assert {t["nct_id"]: t["company_match"] for t in data["trials"]}["NCT00000003"] == "catalyst_readout"
    listed = client.get("/api/v1/companies/READ/catalysts").get_json()["catalysts"]
    by_id = {c["external_id"]: c["advancement"] for c in listed}
    assert by_id["NCT00000003"]["reason"] == "No evaluated clinical model is loaded."
    assert by_id["NCT00000004"] is None and by_id[None] is None
    # With a passing model, the readout is estimated from its own trial, but a signal run
    # for a date before the cohort was retrieved could not have seen that trial.
    from app.services import clinical_ml
    artifact = {"status": "research_candidate", "evaluation": {"by_phase": {
        "PHASE2": {"calibration_bins": [{"count": 1, "mean_prediction": 0.2}]}}}}
    monkeypatch.setattr(clinical_ml, "load_model", lambda config: (artifact, None))
    monkeypatch.setattr(clinical_ml, "scored_trials", lambda payload, model: [
        {"nct_id": row["nct_id"], "phase": "PHASE2", "probability": 0.3, "reasons": []}
        for row in payload.get("snapshots", [])])
    db.session.refresh(company)
    today = readout_estimates(db.session, company, app.config, date.today())
    assert [e["status"] for e in today.values()] == ["available"]
    past = readout_estimates(db.session, company, app.config, date.today() - timedelta(days=30))
    assert all("not been ingested" in e["reason"] for e in past.values())
    # The cohort's time is UTC, already tomorrow in a US evening; a run for today still uses it.
    real_cohort = clinical_ml._cohort
    monkeypatch.setattr(clinical_ml, "_cohort", lambda session, c: {
        **real_cohort(session, c), "retrieved_at": f"{date.today() + timedelta(days=1)}T01:00:00+00:00"})
    assert [e["status"] for e in readout_estimates(db.session, company, app.config, date.today()).values()] == [
        "available"]
    monkeypatch.setattr(clinical_ml, "_cohort", real_cohort)
    # The catalyst list says how far each rated readout moves the signal, and in total.
    listed = client.get("/api/v1/companies/READ/catalysts").get_json()
    rated = {c["external_id"]: c["advancement"] for c in listed["catalysts"]}["NCT00000003"]
    assert rated["status"] == "available" and rated["signal_points"] > 0
    assert listed["readout_signal"]["blocked"] is None
    assert listed["readout_signal"]["points"] == pytest.approx(rated["signal_points"])
    assert listed["readout_signal"]["max_points"] == 10.0
