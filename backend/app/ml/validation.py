"""Score a fitted artifact on cohorts it never saw: a locked holdout or an external benchmark.

The trainer's own calibration and test partitions are for fitting and model
selection. These evaluations are separate and read-only: they refuse any trial
or drug family that the artifact already used, and they never change the
artifact's status.
"""
from collections import Counter

from .data import TRANSITIONS, build_dataset, eligibility, timestamp, validate_snapshot
from .features import phase
from .prediction import score, validate_artifact
from .training import bootstrap, metrics


def _used(artifact: dict) -> tuple[set[str], set[str]]:
    splits = artifact["splits"].values()
    return ({n for s in splits for n in s["nct_ids"]},
            {g for s in splits for g in s["drug_groups"]})


def _report(rows, artifact, excluded, kind):
    y = [r["outcome"] for r in rows]
    p = [r["probability"] for r in rows]
    report = {"kind": kind, "model_id": artifact["model_id"], "model_status": artifact["status"],
              "exclusions": dict(excluded)}
    if not rows:
        report["metrics"] = None
        return report
    prior = artifact["training_prevalence"]
    report["metrics"] = metrics(y, p)
    report["training_prevalence_baseline"] = metrics(y, [prior] * len(y))
    report["ci95"] = bootstrap(y, p, [r["drug_group"] for r in rows],
                               {"training_prevalence": [prior] * len(y)})
    report["by_phase"] = {}
    for key in sorted({r["phase"] for r in rows}):
        ix = [i for i, r in enumerate(rows) if r["phase"] == key]
        report["by_phase"][key] = metrics([y[i] for i in ix], [p[i] for i in ix])
    report["predictions"] = [{k: r[k] for k in ("nct_id", "phase", "outcome", "probability")}
                             for r in rows]
    # Out of time as well as out of family: what deploying at calibrate_until
    # would actually have faced. The rest of the cohort shares years with training.
    cutoff = timestamp(artifact["calibrate_until"])
    later = [r for r in rows if r.get("prediction_at") and timestamp(r["prediction_at"]) > cutoff]
    if later and len({r["outcome"] for r in later}) == 2:
        yl, pl = [r["outcome"] for r in later], [r["probability"] for r in later]
        report["out_of_time"] = {
            "after": artifact["calibrate_until"], "metrics": metrics(yl, pl),
            "training_prevalence_baseline": metrics(yl, [prior] * len(yl)),
            "ci95": bootstrap(yl, pl, [r["drug_group"] for r in later],
                              {"training_prevalence": [prior] * len(yl)})}
    return report


def evaluate_holdout(artifact: dict, snapshots: list[dict], labels: list[dict], as_of: str, *,
                     allow_reconstructed: bool = False, kind: str = "locked_holdout") -> dict:
    """Labels from a cohort kept away from training: the locked holdout or a re-labelled benchmark."""
    validate_artifact(artifact)
    rows, excluded = build_dataset(snapshots, labels, as_of,
                                   allow_reconstructed=allow_reconstructed)
    excluded = Counter(excluded)
    used_ncts, used_groups = _used(artifact)
    scored = []
    for row in rows:
        label, study = row["label"], row["snapshot"]["study"]
        if label["nct_id"] in used_ncts:
            excluded["trial_used_in_development"] += 1
        elif label["drug_group"] in used_groups:
            excluded["drug_group_used_in_development"] += 1
        elif phase(study) not in artifact["supported_phases"]:
            excluded["phase_not_supported"] += 1
        else:
            scored.append({"nct_id": label["nct_id"], "phase": phase(study),
                           "outcome": label["outcome"], "probability": score(row["snapshot"], artifact),
                           "drug_group": label["drug_group"], "prediction_at": label["prediction_at"],
                           "snapshot_provenance": row["snapshot"].get("provenance", "observed"),
                           "cto_human_label": label.get("cto_human_label")})
    report = _report(scored, artifact, excluded, kind)
    report["snapshot_provenance"] = dict(Counter(r["snapshot_provenance"] for r in scored))
    agreement = [r for r in scored if r["cto_human_label"] is not None]
    if agreement:
        # CTO's expert label judges trial success; agreement shows how far the two targets differ.
        report["cto_human_label_agreement"] = {
            "n": len(agreement),
            "same_outcome": sum(r["cto_human_label"] == r["outcome"] for r in agreement),
            "model_vs_cto_label": metrics([r["cto_human_label"] for r in agreement],
                                          [r["probability"] for r in agreement]),
        }
    return report


def evaluate_benchmark(artifact: dict, snapshots: list[dict], benchmark: list[dict]) -> dict:
    """An external labelled set with its own label definition, e.g. CTO human labels.

    Each trial is scored from its latest snapshot retrieved on or before the
    trial's completion date, so posted results from later cannot leak in. The
    result says how the model ranks an outside cohort; it is not a measure of
    next-phase calibration when the benchmark's labels define success differently.
    """
    validate_artifact(artifact)
    used_ncts, _ = _used(artifact)
    by_nct: dict[str, list[dict]] = {}
    for row in snapshots:
        validate_snapshot(row)
        by_nct.setdefault(row["nct_id"], []).append(row)
    excluded, scored, definitions = Counter(), [], Counter()
    for item in benchmark:
        nct, outcome = item.get("nct_id"), item.get("outcome")
        if type(outcome) is not int or outcome not in (0, 1) or item.get("from_phase") not in TRANSITIONS:
            excluded["invalid_benchmark_row"] += 1
            continue
        if nct in used_ncts:
            excluded["trial_used_in_development"] += 1
            continue
        if not item.get("completion_date"):
            excluded["no_completion_date"] += 1
            continue
        cutoff = timestamp(item["completion_date"][:10] + "T23:59:59Z")
        candidates = [s for s in by_nct.get(nct, []) if timestamp(s["retrieved_at"]) <= cutoff]
        if not candidates:
            excluded["no_snapshot_before_completion"] += 1
            continue
        chosen = max(candidates, key=lambda s: timestamp(s["retrieved_at"]))
        study = chosen["study"]
        if eligibility(study) or phase(study) != item["from_phase"]:
            excluded["ineligible_snapshot"] += 1
            continue
        if phase(study) not in artifact["supported_phases"]:
            excluded["phase_not_supported"] += 1
            continue
        definitions[item.get("label_definition", "unspecified")] += 1
        scored.append({"nct_id": nct, "phase": phase(study), "outcome": outcome,
                       "probability": score(chosen, artifact), "drug_group": nct})
    report = _report(scored, artifact, excluded, "external_benchmark")
    report["label_definitions"] = dict(definitions)
    return report
