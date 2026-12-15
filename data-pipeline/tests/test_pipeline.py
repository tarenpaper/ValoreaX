"""Registry index, candidates, adjudication, review, holdout and runner (no network)."""
import csv
import json
from collections import Counter
from datetime import UTC, datetime

import pytest

from importers import candidates, cto, reconstruct
from importers.contract import load_contract, load_module
from labels import adjudicate, holdout, review

NOW = datetime(2026, 12, 1, tzinfo=UTC)
registry = load_module("registry")


def ct_study(nct, phases, products, conditions, *, completion="2015-06-01",
             completion_type="ACTUAL", submitted="2014-01-01", posted=None,
             sponsor="Example Pharma", condition_mesh=(), ancestors=(), intervention_mesh=()):
    """A v2-shaped study with the fields the index reads."""
    return {
        "protocolSection": {
            "identificationModule": {"nctId": nct},
            "statusModule": {
                "overallStatus": "COMPLETED",
                "primaryCompletionDateStruct": {"date": completion, "type": completion_type},
                "studyFirstSubmitDate": submitted,
                "studyFirstPostDateStruct": {"date": posted or submitted}},
            "sponsorCollaboratorsModule": {"leadSponsor": {"name": sponsor, "class": "INDUSTRY"}},
            "conditionsModule": {"conditions": list(conditions)},
            "designModule": {"studyType": "INTERVENTIONAL", "phases": list(phases)},
            "armsInterventionsModule": {"interventions": [
                {"type": "DRUG", "name": name, "otherNames": list(others)}
                for name, others in products]},
        },
        "derivedSection": {
            "conditionBrowseModule": {
                "meshes": [{"id": m, "term": m} for m in condition_mesh],
                "ancestors": [{"id": a, "term": a} for a in ancestors]},
            "interventionBrowseModule": {"meshes": [{"id": m, "term": m} for m in intervention_mesh]},
        },
    }


def make_index(*studies):
    return registry.RegistryIndex([registry.compact(s) for s in studies], "2026-12-01T00:00:00Z")


def candidate_for(index, nct, cto_row=None, now=NOW):
    return candidates.build_candidate(index.records[nct], index, registry, cto_row, now)


# ------------------------------------------------------------ CTO readers

def test_parse_links_sorts_by_score_and_drops_bad_ids():
    value = ("[{'trial': 'NCT00000002', 'cross_encoder_score': 0.5}, "
             "{'trial': 'NCT00000003', 'cross_encoder_score': 2.5}, {'trial': 'bad'}]")
    assert [link["nct_id"] for link in cto.parse_links(value)] == ["NCT00000003", "NCT00000002"]
    assert cto.parse_links("[]") == []


# ------------------------------------------------------------ registry index

def test_aliases_need_two_trials_and_join_code_and_generic_names():
    once = make_index(
        ct_study("NCT00000001", ["PHASE1"], [("Olaparib", ["AZD2281"])], ["Cancer"]),
        ct_study("NCT00000002", ["PHASE2"], [("AZD2281", [])], ["Cancer"]))
    assert once.key("olaparib") != once.key("azd2281")
    twice = make_index(
        ct_study("NCT00000001", ["PHASE1"], [("Olaparib", ["AZD2281"])], ["Cancer"]),
        ct_study("NCT00000003", ["PHASE1"], [("Olaparib", ["AZD2281", "Lynparza"])], ["Cancer"]),
        ct_study("NCT00000002", ["PHASE2"], [("AZD2281", [])], ["Cancer"]))
    assert twice.key("olaparib") == twice.key("azd2281")
    assert twice.product_keys(twice.records["NCT00000002"]) & twice.product_keys(
        twice.records["NCT00000001"])


def test_combination_names_are_separate_components_and_comparators_drop():
    index = make_index(ct_study("NCT00000001", ["PHASE1"],
                                [("OSI-930 and erlotinib", []), ("Placebo", [])], ["Cancer"]))
    assert index.component_keys(index.records["NCT00000001"]) == [{"osi-930"}, {"erlotinib"}]


def test_indication_needs_shared_or_nested_mesh_not_a_broad_ancestor():
    breast = registry.compact(ct_study("NCT1", ["PHASE2"], [], ["Breast cancer"],
                                       condition_mesh=["BREAST"], ancestors=["NEOPLASMS"]))
    tnbc = registry.compact(ct_study("NCT2", ["PHASE3"], [], ["TNBC"],
                                     condition_mesh=["TNBC"], ancestors=["BREAST", "NEOPLASMS"]))
    prostate = registry.compact(ct_study("NCT3", ["PHASE3"], [], ["Prostate cancer"],
                                         condition_mesh=["PROSTATE"], ancestors=["NEOPLASMS"]))
    index = registry.RegistryIndex([breast, tnbc, prostate], "2026-12-01T00:00:00Z")
    assert index.same_indication(breast, tnbc)["nested_condition_mesh"] == ["BREAST"]
    assert index.same_indication(tnbc, breast)["same_indication"]
    assert not index.same_indication(breast, prostate)["same_indication"]


def test_dose_and_generic_words_are_not_product_names():
    assert registry.name_tokens("Examplumab 100mg tumor agent") == {"examplumab"}


def test_context_counts_only_trials_registered_before_the_date():
    index = make_index(
        ct_study("NCT00000001", ["PHASE1"], [("EX-101", [])], ["Asthma"], submitted="2010-01-01"),
        ct_study("NCT00000002", ["PHASE2"], [("EX-101", [])], ["Asthma"], submitted="2012-01-01"),
        ct_study("NCT00000003", ["PHASE3"], [("EX-101", [])], ["Asthma"], submitted="2016-01-01"),
        ct_study("NCT00000004", ["PHASE2"], [("Other-9", [])], ["Gout"], submitted="2011-01-01"))
    ctx = index.context(index.records["NCT00000002"], "2015-06-01")
    assert ctx["product_prior_trials"] == 1          # NCT1 only: not itself, not the 2016 trial
    assert ctx["product_prior_max_phase"] == 1
    assert ctx["sponsor_prior_trials"] == 3          # the 2010, 2011 and 2012 registrations
    assert ctx["product_prior_sponsors"] == 1 and ctx["product_prior_same_phase"] == 0
    assert ctx["product_prior_trials_2y"] == 0     # NCT1 was five years earlier
    assert ctx["sponsor_prior_trials_2y"] == 0
    later = index.context(index.records["NCT00000002"], "2017-01-01")
    assert later["product_prior_max_phase"] == 3
    assert later["product_prior_trials_2y"] == 1   # the 2016 Phase 3
    assert registry.context_features(later)["ctx_product_marketed"] == 0.0
    assert set(registry.context_features(ctx)) >= {"ctx_product_prior_trials_log",
                                                   "ctx_sponsor_prior_trials_log"}


def test_index_round_trips_through_gzip(tmp_path):
    path = tmp_path / "index.jsonl.gz"
    recs = [registry.compact(ct_study("NCT00000001", ["PHASE1"], [("EX-1", [])], ["Asthma"]))]
    registry.RegistryIndex.write(path, recs, "2026-12-01T00:00:00Z")
    loaded = registry.RegistryIndex.load(path)
    assert loaded.built_at == "2026-12-01T00:00:00Z" and "NCT00000001" in loaded.records


# ------------------------------------------------------------ candidates

def _programme(next_phases=("PHASE3",), next_sponsor="Example Pharma", product="Examplumab",
               next_submitted="2016-02-01"):
    return make_index(
        ct_study("NCT00000010", ["PHASE2"], [(product, [])], ["Asthma"]),
        ct_study("NCT00000020", list(next_phases), [(product, [])], ["Asthma"],
                 sponsor=next_sponsor, submitted=next_submitted))


def test_index_finds_positive_without_cto():
    c = candidate_for(_programme(), "NCT00000010")
    assert c["candidate"] == "positive"
    assert c["draft_label"]["next_trial_nct"] == "NCT00000020"
    assert c["draft_label"]["prediction_at"] == "2015-06-01T00:00:00Z"
    assert c["draft_label"]["outcome_at"] == "2016-02-01T00:00:00Z"
    assert c["links"][0]["sources"] == ["index"]


def test_trial_registered_before_landmark_is_not_advancement():
    c = candidate_for(_programme(next_submitted="2015-01-01"), "NCT00000010")
    assert c["skip_reason"] == "programme_already_beyond" and "candidate" not in c


def test_negative_needs_whole_registry_absence_within_the_horizon():
    index = make_index(ct_study("NCT00000010", ["PHASE1"], [("GLPG0001", [])], ["Osteoarthritis"]))
    c = candidate_for(index, "NCT00000010")
    assert c["candidate"] == "negative" and c["negative_basis"] == "none_within_horizon"
    assert c["draft_label"]["outcome_at"] == "2018-05-31T00:00:00Z"
    assert c["draft_label"]["horizon_years"] == 3
    recent = make_index(ct_study("NCT00000010", ["PHASE1"], [("GLPG0001", [])], ["Osteoarthritis"],
                                 completion="2025-01-01"))
    c = candidate_for(recent, "NCT00000010")
    assert c["candidate"] == "censored" and c["observed_until"] == "2026-12-01"
    assert adjudicate.decide(c) == (None, "open_horizon:censored")
    record, reason = adjudicate.decide(c, follow_up=True)
    assert reason == "censored" and record["event_at"] is None
    assert record["observed_until"] == "2026-12-01T00:00:00Z"
    other_indication = make_index(
        ct_study("NCT00000010", ["PHASE1"], [("GLPG0001", [])], ["Osteoarthritis"]),
        ct_study("NCT00000020", ["PHASE2"], [("GLPG0001", [])], ["Psoriasis"], submitted="2017-01-01"))
    assert candidate_for(other_indication, "NCT00000010")["candidate"] == "ambiguous"
    cto_link = {"cto_outcome": "Failure", "links": [{"nct_id": "NCT00000099", "score": 1.0}],
                "weak_links": []}
    assert candidate_for(index, "NCT00000010", cto_link)["candidate"] == "ambiguous"


def test_advancing_after_the_horizon_is_a_negative_within_it():
    c = candidate_for(_programme(next_submitted="2019-01-01"), "NCT00000010")
    assert c["candidate"] == "negative"
    late_cto = {"cto_outcome": "Failure", "links": [{"nct_id": "NCT00000020", "score": 1.0}],
                "weak_links": []}
    c = candidate_for(_programme(next_submitted="2019-01-01"), "NCT00000010", late_cto)
    assert c["candidate"] == "negative"
    assert not c["links"][0]["checks"]["within_horizon"]


def test_every_label_is_known_when_its_horizon_closes():
    c = candidate_for(_programme(), "NCT00000010")
    assert c["draft_label"]["outcome_at"] == "2016-02-01T00:00:00Z"
    assert c["draft_label"]["known_at"] == "2018-05-31T00:00:00Z"


def test_trial_naming_no_product_is_skipped_not_negative():
    index = make_index(ct_study("NCT00000010", ["PHASE2"], [("Placebo tablets", [])], ["Asthma"]))
    assert candidate_for(index, "NCT00000010")["skip_reason"] == "no_named_product"
    regimen = make_index(ct_study("NCT00000011", ["PHASE2"],
                                  [("Fixed dose", []), ("Variable dose", [])], ["Thrombosis"]))
    assert candidate_for(regimen, "NCT00000011")["skip_reason"] == "no_named_product"


def test_retrospectively_registered_trial_is_skipped():
    index = make_index(ct_study("NCT00000010", ["PHASE1"], [("GLPG0001", [])], ["Osteoarthritis"],
                                submitted="2016-01-01"))
    assert candidate_for(index, "NCT00000010")["skip_reason"] == "registered_after_landmark"


def test_negative_when_product_moved_on_only_in_another_therapeutic_area():
    def study(nct, phase, conditions, ancestors, submitted="2014-01-01"):
        s = ct_study(nct, [phase], [("GLPG0001", [])], conditions, submitted=submitted,
                     condition_mesh=[conditions[0]], ancestors=[ancestors])
        s["derivedSection"]["conditionBrowseModule"]["ancestors"] = [
            {"id": ancestors, "term": ancestors}]
        return s

    asthma = study("NCT00000010", "PHASE2", ["Asthma"], "Respiratory Tract Diseases")
    cancer = study("NCT00000020", "PHASE3", ["Lung cancer"], "Neoplasms", submitted="2017-01-01")
    c = candidate_for(make_index(asthma, cancer), "NCT00000010")
    assert c["candidate"] == "negative" and c["negative_basis"] == "only_other_areas"
    label, reason = adjudicate.decide(c)
    assert reason == "negative" and "outside this trial's therapeutic area" in label["rationale"]
    copd = study("NCT00000030", "PHASE3", ["COPD"], "Respiratory Tract Diseases",
                 submitted="2017-01-01")
    assert candidate_for(make_index(asthma, copd), "NCT00000010")["candidate"] == "ambiguous"


def test_healthy_volunteer_phase1_advances_into_any_indication():
    index = make_index(
        ct_study("NCT00000010", ["PHASE1"], [("EX-101", [])], ["Healthy Volunteers"]),
        ct_study("NCT00000020", ["PHASE2"], [("EX-101", [])], ["Psoriasis"], submitted="2016-01-01"))
    c = candidate_for(index, "NCT00000010")
    assert c["candidate"] == "positive" and c["healthy_volunteers"]
    assert c["draft_label"]["indication"] == "any (healthy-volunteer Phase 1)"


def test_landmark_falls_back_to_actual_completion():
    study = ct_study("NCT00000010", ["PHASE2"], [("X-1", [])], ["Asthma"], completion_type="ESTIMATED")
    study["protocolSection"]["statusModule"]["completionDateStruct"] = {"date": "2016-03",
                                                                        "type": "ACTUAL"}
    c = candidate_for(make_index(study), "NCT00000010")
    assert c["landmark_source"] == "completion"
    assert c["draft_label"]["prediction_at"] == "2016-03-01T00:00:00Z"
    no_date = ct_study("NCT00000011", ["PHASE2"], [("X-1", [])], ["Asthma"],
                       completion_type="ESTIMATED")
    assert candidate_for(make_index(no_date), "NCT00000011")["skip_reason"] == "no_actual_completion"


def test_trial_behind_the_programme_frontier_is_skipped():
    index = make_index(
        ct_study("NCT00000005", ["PHASE3"], [("EX-101", [])], ["Asthma"], submitted="2012-01-01"),
        ct_study("NCT00000010", ["PHASE1"], [("EX-101", [])], ["Asthma"]),
        ct_study("NCT00000011", ["PHASE1"], [("EX-101", [])], ["Gout"]))
    assert candidate_for(index, "NCT00000010")["skip_reason"] == "programme_already_beyond"
    assert candidate_for(index, "NCT00000011").get("skip_reason") is None


def test_combined_phase_source_is_out_of_scope():
    index = make_index(ct_study("NCT00000010", ["PHASE1", "PHASE2"], [("X-1", [])], ["Asthma"]))
    assert candidate_for(index, "NCT00000010") is None


# ------------------------------------------------------------ adjudication

def test_adjudicator_requires_sponsor_or_code_name_and_exact_next_phase():
    label, reason = adjudicate.decide(candidate_for(_programme(), "NCT00000010"))
    assert reason == "positive" and "same lead sponsor" in label["rationale"]
    label, reason = adjudicate.decide(candidate_for(_programme(next_sponsor="Licensee Co"),
                                                    "NCT00000010"))
    assert reason == "positive" and "no more than five sponsors" in label["rationale"]
    crowded = _programme(next_sponsor="Generic Co")
    for i in range(6):
        rec = registry.compact(ct_study(f"NCT0000030{i}", ["PHASE2"], [("Examplumab", [])],
                                        ["Gout"], sponsor=f"Sponsor {i}", submitted="2012-01-01"))
        crowded = registry.RegistryIndex([*crowded.records.values(), rec], crowded.built_at)
    label, reason = adjudicate.decide(candidate_for(crowded, "NCT00000010"))
    assert label is None and "no_sponsor_or_code_name_match" in reason
    label, reason = adjudicate.decide(candidate_for(
        _programme(next_sponsor="Generic Co", product="EX-101"), "NCT00000010"))
    assert reason == "positive" and "shared code name" in label["rationale"]
    assert adjudicate.decide(candidate_for(_programme(next_phases=("PHASE2", "PHASE3")),
                                           "NCT00000010"))[0] is None
    phase1 = make_index(
        ct_study("NCT00000010", ["PHASE1"], [("Examplumab", [])], ["Asthma"]),
        ct_study("NCT00000020", ["PHASE2", "PHASE3"], [("Examplumab", [])], ["Asthma"],
                 submitted="2016-02-01"))
    assert adjudicate.decide(candidate_for(phase1, "NCT00000010"))[1] == "positive"


def test_code_name_of_a_widely_used_drug_is_not_programme_evidence():
    studies = [ct_study("NCT00000010", ["PHASE2"], [("Examplinib", ["EX-1234"])], ["Asthma"],
                        sponsor="Academic Centre"),
               ct_study("NCT00000020", ["PHASE3"], [("Examplinib", ["EX-1234"])], ["Asthma"],
                        sponsor="Big Pharma", submitted="2016-02-01")]
    novel = make_index(*studies)
    assert candidate_for(novel, "NCT00000010")["links"][0]["checks"]["shared_code_name"]
    others = [ct_study(f"NCT0000010{i}", ["PHASE2"], [("Examplinib", [])], ["Gout"],
                       sponsor=f"Sponsor {i}", submitted="2012-01-01") for i in range(6)]
    crowded = make_index(*studies, *others)
    c = candidate_for(crowded, "NCT00000010")
    link = next(x for x in c["links"] if x["nct_id"] == "NCT00000020")
    assert not link["checks"]["shared_code_name"]
    assert adjudicate.decide(c)[0] is None


def test_backbone_only_overlap_is_not_a_positive():
    index = make_index(
        ct_study("NCT00000010", ["PHASE1"], [("CAN04", []), ("FOLFIRINOX", [])], ["Pancreatic Cancer"]),
        ct_study("NCT00000020", ["PHASE2"], [("FOLFIRINOX", [])], ["Pancreatic Cancer"],
                 submitted="2016-01-01"))
    c = candidate_for(index, "NCT00000010")
    assert c["candidate"] != "positive"
    assert adjudicate.decide(c)[0] is None


def test_adjudicator_negative_defers_to_cto_success():
    index = make_index(ct_study("NCT00000010", ["PHASE1"], [("GLPG0001", [])], ["Osteoarthritis"]))
    label, reason = adjudicate.decide(candidate_for(index, "NCT00000010"))
    assert reason == "negative" and label["negative_reason"] == "reviewed_no_transition"
    success = {"cto_outcome": "Success", "links": [], "weak_links": []}
    assert adjudicate.decide(candidate_for(index, "NCT00000010", success)) == (
        None, "negative_rule:cto_calls_it_a_success")
    # A success that the programme's late advance explains stays a negative within the horizon.
    late = _programme(next_submitted="2019-01-01")
    label, reason = adjudicate.decide(candidate_for(late, "NCT00000010", success))
    assert reason == "negative" and "after the horizon: NCT00000020" in label["rationale"]


def test_drug_groups_join_shared_keys_but_not_common_backbones():
    def item(nct, keys):
        return {"nct_id": nct, "outcome": 0}, {"product_keys": keys}

    items = [item("NCT00000001", ["examplinib", "carboplatin"]),
             item("NCT00000002", ["examplinib"]),
             item("NCT00000003", ["othermab", "carboplatin"]),
             item("NCT00000004", ["carboplatin"])]
    df = Counter({"examplinib": 2, "othermab": 1, "carboplatin": 5000})
    adjudicate.assign_drug_groups(items, df, n_trials=100_000)
    groups = {label["nct_id"]: label["drug_group"] for label, _ in items}
    assert groups["NCT00000001"] == groups["NCT00000002"] == "family:examplinib"
    assert groups["NCT00000003"] == "family:othermab"
    assert groups["NCT00000004"] == "generic:carboplatin"


# ------------------------------------------------------------ review sheet

def _candidates_file(tmp_path):
    index = make_index(
        ct_study("NCT00000010", ["PHASE2"], [("Examplumab", [])], ["Asthma"]),
        ct_study("NCT00000020", ["PHASE2", "PHASE3"], [("Examplumab", [])], ["Asthma"],
                 sponsor="Other Co", submitted="2016-02-01"),
        ct_study("NCT00000040", ["PHASE2"], [("Otherinib", [])], ["Gout"]))
    rows = [candidate_for(index, "NCT00000010"), candidate_for(index, "NCT00000040")]
    path = tmp_path / "candidates.jsonl"
    path.write_text("".join(json.dumps(r) + "\n" for r in rows))
    return path


def _fill(sheet, decisions):
    with open(sheet, newline="") as fh:
        rows = list(csv.DictReader(fh))
        fields = list(rows[0])
    for row in rows:
        row.update(decisions.get(row["nct_id"], {}))
    with open(sheet, "w", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)


def test_review_sheet_holds_open_cases_and_an_audit_sample(tmp_path):
    sheet = tmp_path / "sheet.csv"
    assert review.export(_candidates_file(tmp_path), sheet) == 1      # the negative is automated
    with open(sheet, newline="") as fh:
        [row] = list(csv.DictReader(fh))
    assert row["nct_id"] == "NCT00000010"
    assert row["open_because"] == "positive_rule:combined_next_phase"
    assert review.export(_candidates_file(tmp_path), sheet, audit_share=1.0) == 2


def test_review_round_trip_writes_only_accepted_valid_labels(tmp_path):
    sheet = tmp_path / "sheet.csv"
    review.export(_candidates_file(tmp_path), sheet, audit_share=1.0)
    _fill(sheet, {"NCT00000010": {"decision": "accept", "reviewer": "Test reviewer",
                                  "rationale": "Same antibody after licensing to Other Co.",
                                  "drug_group": "examplumab"},
                  "NCT00000040": {"decision": "reject"}})
    labels = tmp_path / "labels.jsonl"
    counts = review.promote(sheet, labels, now="2026-12-01T00:00:00Z")
    assert counts["accept"] == 1 and counts["reject"] == 1
    [written] = [json.loads(line) for line in labels.read_text().splitlines()]
    assert written["outcome"] == 1 and written["next_trial_nct"] == "NCT00000020"
    assert "negative_reason" not in written
    assert review.promote(sheet, labels, now="2026-12-01T00:00:00Z")["already_labelled"] == 1


def test_promote_writes_nothing_when_an_accepted_row_is_invalid(tmp_path):
    sheet = tmp_path / "sheet.csv"
    review.export(_candidates_file(tmp_path), sheet, audit_share=1.0)
    _fill(sheet, {"NCT00000010": {"decision": "accept", "reviewer": "R", "rationale": "ok",
                                  "drug_group": "examplumab"},
                  "NCT00000040": {"decision": "accept", "reviewer": "", "rationale": "x",
                                  "drug_group": "otherinib"}})
    labels = tmp_path / "labels.jsonl"
    with pytest.raises(ValueError, match="NCT00000040"):
        review.promote(sheet, labels)
    assert not labels.exists()


# ------------------------------------------------------------ holdout, snapshots, cache, runner

def test_holdout_is_drug_group_disjoint_and_stable(tmp_path):
    rows = [{"nct_id": f"NCT{i:08d}", "drug_group": f"family-{i % 40}",
             "from_phase": "PHASE2", "outcome": i % 2} for i in range(400)]
    labels = tmp_path / "labels.jsonl"
    labels.write_text("".join(json.dumps(r) + "\n" for r in rows))
    first = holdout.split(labels, tmp_path / "a", fraction=0.25)
    second = holdout.split(labels, tmp_path / "b", fraction=0.25)
    assert first["holdout_membership_sha256"] == second["holdout_membership_sha256"]
    dev = {json.loads(line)["drug_group"] for line in
           (tmp_path / "a" / "labels-development.jsonl").read_text().splitlines()}
    held = {json.loads(line)["drug_group"] for line in
            (tmp_path / "a" / "labels-holdout.jsonl").read_text().splitlines()}
    assert held and dev and not dev & held


class FakeClient:
    def __init__(self, studies):
        self.studies = studies

    def records(self, ncts):
        return {n: {"retrieved_at": "2026-12-01T00:00:00Z", "study": self.studies[n]}
                for n in ncts if n in self.studies}


def test_reconstruction_strips_later_results_and_attaches_context(tmp_path):
    study = ct_study("NCT00000010", ["PHASE2"], [("XB-101", [])], ["Asthma"])
    status = study["protocolSection"]["statusModule"]
    status["resultsFirstPostDateStruct"] = {"date": "2017-01-05"}
    status["lastUpdatePostDateStruct"] = {"date": "2018-01-01"}
    study["protocolSection"]["descriptionModule"] = {"briefSummary": "A study of X-1."}
    study["resultsSection"] = {"outcomeMeasuresModule": {"outcomeMeasures": []}}
    prior = ct_study("NCT00000001", ["PHASE1"], [("XB-101", [])], ["Asthma"], submitted="2012-01-01")
    index_path = tmp_path / "index.jsonl.gz"
    registry.RegistryIndex.write(index_path, [registry.compact(study), registry.compact(prior)])
    labels = tmp_path / "labels.jsonl"
    labels.write_text(json.dumps({"nct_id": "NCT00000010",
                                  "prediction_at": "2015-06-01T00:00:00Z"}) + "\n")
    out = tmp_path / "snaps.jsonl"
    summary = reconstruct.build([labels], index_path, tmp_path / "cache.sqlite", out,
                                client=FakeClient({"NCT00000010": study}))
    [row] = [json.loads(line) for line in out.read_text().splitlines()]
    assert summary["snapshots_written"] == 1 and summary["updated_after_landmark"] == 1
    assert row["provenance"] == "reconstructed" and row["effective_at"] == "2015-06-01T00:00:00Z"
    assert "resultsSection" not in row["study"]
    assert row["context"]["product_prior_trials"] == 1 and row["context"]["as_of"] == "2015-06-01"
    load_contract().validate_snapshot(row)


def test_client_serves_cached_records_without_network(tmp_path, monkeypatch):
    from importers import ctgov
    monkeypatch.setattr(ctgov, "MIN_INTERVAL", 0.0)
    calls = []

    class Resp:
        status_code = 200

        def __init__(self, ids):
            self.ids = ids

        def raise_for_status(self):
            pass

        def json(self):
            return {"studies": [ct_study(n, ["PHASE2"], [], []) for n in self.ids]}

    class Session:
        def get(self, url, params, timeout):
            calls.append(params)
            return Resp(params["filter.ids"].split(","))

    client = ctgov.Client(tmp_path / "cache.sqlite", session=Session())
    assert set(client.records(["NCT00000001", "NCT00000002"])) == {"NCT00000001", "NCT00000002"}
    again = ctgov.Client(tmp_path / "cache.sqlite", session=Session())
    assert set(again.records(["NCT00000001"])) == {"NCT00000001"}
    assert len(calls) == 1


def test_runner_boundaries_use_dates_only_and_humans_override():
    import pipeline
    labels = [{"nct_id": f"NCT{i:08d}", "prediction_at": f"{2005 + i // 10}-06-01T00:00:00Z",
               "known_at": f"{2005 + i // 10 + 3 * (i % 2)}-06-01T00:00:00Z",
               "outcome": i % 2} for i in range(100)]
    train_until, calibrate_until = pipeline.boundaries(labels)
    assert train_until < calibrate_until
    assert min(pipeline.partition_sizes(labels, train_until, calibrate_until).values()) > 0
    flipped = [{**label, "outcome": 1 - label["outcome"]} for label in labels]
    assert pipeline.boundaries(flipped) == (train_until, calibrate_until)
    merged = pipeline.merge_labels(
        [{"nct_id": "NCT1", "prediction_at": "2010", "adjudication": "automated"}],
        [{"nct_id": "NCT1", "prediction_at": "2010", "reviewer": "Person"}])
    assert merged == [{"nct_id": "NCT1", "prediction_at": "2010", "reviewer": "Person"}]


# ------------------------------------------------------------ point-in-time follow-up

def test_as_of_view_hides_later_trials_cto_links_and_cto_calls():
    index = _programme(next_submitted="2019-01-01")
    cto_rows = {"NCT00000010": {"nct_id": "NCT00000010", "cto_outcome": "Success",
                                "links": [{"nct_id": "NCT00000020", "score": 3.0}],
                                "weak_links": []}}
    visible, view = candidates.as_of_view(registry, index, cto_rows, "2018-01-01")
    assert set(visible.records) == {"NCT00000010"}
    assert view["NCT00000010"]["links"] == [] and view["NCT00000010"]["cto_outcome"] is None
    now = datetime(2018, 1, 1, tzinfo=UTC)
    c = candidates.build_candidate(visible.records["NCT00000010"], visible, registry,
                                   view["NCT00000010"], now)
    assert c["candidate"] == "censored" and c["observed_until"] == "2018-01-01"


def test_positive_inside_an_open_horizon_is_follow_up_only():
    early = datetime(2017, 1, 1, tzinfo=UTC)          # next trial (2016-02-01) already known
    c = candidates.build_candidate(_programme().records["NCT00000010"], _programme(), registry,
                                   None, early)
    assert c["candidate"] == "positive" and not c["horizon_elapsed"]
    assert adjudicate.decide(c) == (None, "open_horizon:positive")
    record, reason = adjudicate.decide(c, follow_up=True)
    assert reason == "positive" and record["event_at"] == "2016-02-01T00:00:00Z"
    assert record["next_trial_nct"] == "NCT00000020"
    assert load_contract().validate_follow_up(record | {
        "drug_group": "g", "reviewer": "r", "reviewed_at": "2017-01-01T00:00:00Z"})


def test_follow_up_cohort_is_reviewed_as_of_the_cutoff(tmp_path):
    rows = [candidates.build_candidate(_programme().records["NCT00000010"], _programme(),
                                       registry, None, datetime(2017, 1, 1, tzinfo=UTC))]
    path = tmp_path / "candidates-followup.jsonl"
    path.write_text("".join(json.dumps(r) + "\n" for r in rows))
    summary = adjudicate.adjudicate({"followup": path}, tmp_path,
                                    follow_up_as_of="2017-01-01T00:00:00Z")
    [record] = [json.loads(line) for line in (tmp_path / "followup-records.jsonl").open()]
    assert record["reviewed_at"] == "2017-01-01T00:00:00Z"
    assert summary["followup"]["by_phase_outcome"] == {"PHASE2:event": 1}
