"""Temporal, drug-group-disjoint fitting of a discrete-time hazard model.

The outcome is "the programme registers its next-phase trial within the
horizon" (three years). Instead of a single yes/no per trial, each trial is
split into ``INTERVALS`` equal periods of the horizon, and the model learns
the chance of advancing in each period given the programme had not advanced
before it. That lets trials still inside their horizon at the deployment
cut-off contribute the periods already observed, so the model learns from the
most recent cohorts rather than ignoring the last three years before the cut.
The three-year probability is 1 - prod(1 - hazard_k).
"""
import warnings
from collections import Counter
from datetime import UTC, datetime

from .data import (
    TARGET,
    build_dataset,
    digest,
    horizon_days,
    timestamp,
    validate_follow_up,
)
from .features import FEATURE_VERSION, phase, row_features
from .text_features import protocol_text

INTERVALS = 6
# Interval dummies are multiplied by this before fitting, so the L2 penalty
# hardly shrinks the baseline hazard (penalty on them falls by its square).
INTERVAL_SCALE = 10.0


def temporal_split(rows, train_until: str, calibrate_until: str, as_of: str | None = None,
                   follow_up_rows=None):
    """Simulate deploying the model at ``calibrate_until``.

    The pool before the cut-off: trials up to ``train_until`` fit the model and
    later ones calibrate it, so calibration sees the most recent drift. With
    ``follow_up_rows`` (records reviewed as of the cut-off), the pool comes from
    them, including trials still inside their horizon. Without, it comes from
    labels whose outcome was known by the cut-off. Trials after
    ``calibrate_until`` are the test, scored only once their outcome is known
    by ``as_of``.
    """
    train_end, cal_end = timestamp(train_until), timestamp(calibrate_until)
    if train_end >= cal_end:
        raise ValueError("train_until must precede calibrate_until.")
    as_of_at = timestamp(as_of) if as_of else None
    splits = {"train": [], "calibration": [], "test": []}
    excluded = Counter()

    def pool(row):
        prediction = timestamp(row["label"]["prediction_at"])
        splits["train" if prediction <= train_end else "calibration"].append(row)

    for row in follow_up_rows or []:
        record = row["label"]
        if timestamp(record["prediction_at"]) > cal_end:
            continue
        if timestamp(record["reviewed_at"]) > cal_end:
            excluded["follow_up_reviewed_after_cutoff"] += 1
            continue
        pool(row)
    for row in rows:
        label = row["label"]
        prediction, known = timestamp(label["prediction_at"]), timestamp(label["known_at"])
        if prediction <= cal_end:
            if follow_up_rows is not None:
                continue  # the pool comes from records reviewed at the cut-off
            if known > cal_end:
                excluded["outcome_unavailable_at_fit_boundary"] += 1
            else:
                pool(row)
        elif as_of_at is not None and known > as_of_at:
            excluded["outcome_not_known_as_of"] += 1
        else:
            splits["test"].append(row)
    # Purge a drug family (across indications, aliases, sponsors and combinations)
    # from later partitions if its curator-assigned group is already in an earlier one.
    prior_groups = set()
    for key in splits:
        retained = []
        for row in splits[key]:
            if row["label"]["drug_group"] in prior_groups:
                excluded["drug_group_overlap"] += 1
            else:
                retained.append(row)
        splits[key] = retained
        prior_groups.update(r["label"]["drug_group"] for r in retained)
    return splits, dict(excluded)


def follow_up_of(record: dict, cutoff: str | None = None) -> tuple[float | None, float]:
    """(days to the event or None, days observed), both within the horizon.

    A label is complete: observed for the whole horizon. A follow-up record is
    observed until ``observed_until`` (and never past ``cutoff``).
    """
    start = timestamp(record["prediction_at"])
    horizon = horizon_days(record)
    if "observed_until" in record:
        end = timestamp(record["observed_until"])
        if cutoff is not None:
            end = min(end, timestamp(cutoff))
        observed = min(horizon, (end - start).total_seconds() / 86400)
        event = record.get("event_at")
    else:
        observed = horizon
        event = record.get("outcome_at") if record["outcome"] == 1 else None
    days = (timestamp(event) - start).total_seconds() / 86400 if event else None
    if days is not None and (days >= horizon or days > observed):
        days = None
    return days, observed


def person_periods(record: dict, cutoff: str | None = None) -> list[tuple[int, int]]:
    """(interval, advanced in it) for every interval observed to its end.

    An interval still open at the end of follow-up is dropped, event or not:
    keeping events from open intervals but not their quiet neighbours would
    inflate the hazard.
    """
    event, observed = follow_up_of(record, cutoff)
    width = horizon_days(record) / INTERVALS
    periods = []
    for k in range(INTERVALS):
        if (k + 1) * width > observed + 1e-9:
            break
        if event is not None and event < (k + 1) * width:
            periods.append((k, 1))
            break
        periods.append((k, 0))
    return periods


def hazard_probability(z, interval_intercepts, slope, calibration_intercepts):
    """P(advance within the horizon) from the linear predictor z (array-like)."""
    import numpy as np

    z = np.asarray(z, dtype=float)
    survive = np.ones_like(z)
    for a, c in zip(interval_intercepts, calibration_intercepts, strict=True):
        survive *= 1 - 1 / (1 + np.exp(-np.clip(slope * (z + a) + c, -40, 40)))
    return 1 - survive


def kaplan_meier(rows) -> float:
    """Horizon probability from period counts alone (no features)."""
    events, at_risk = [0] * INTERVALS, [0] * INTERVALS
    for row in rows:
        for k, y in row["periods"]:
            at_risk[k] += 1
            events[k] += y
    survive = 1.0
    for e, n in zip(events, at_risk, strict=True):
        survive *= 1 - (e + 0.5) / (n + 1)  # smoothed so an empty interval is not 0
    return 1 - survive


def metrics(y, probabilities):
    import numpy as np
    from sklearn.metrics import average_precision_score, brier_score_loss, log_loss, roc_auc_score

    p, y = np.asarray(probabilities), np.asarray(y)
    bins = []
    for lower in (0.0, 0.2, 0.4, 0.6, 0.8):
        selected = (p >= lower) & (p < lower + 0.2 if lower < 0.8 else p <= 1)
        if selected.any():
            bins.append({"lower": lower, "count": int(selected.sum()),
                         "mean_prediction": float(p[selected].mean()),
                         "observed_success_rate": float(y[selected].mean())})
    return {"n": len(y), "positive": int(y.sum()), "brier": float(brier_score_loss(y, p)),
            "log_loss": float(log_loss(y, p, labels=[0, 1])),
            "roc_auc": float(roc_auc_score(y, p)) if len(set(y)) == 2 else None,
            "average_precision": float(average_precision_score(y, p)) if len(set(y)) == 2 else None,
            "calibration_bins": bins}


def bootstrap(y, p, groups, baselines: dict | None = None, n: int = 1000, seed: int = 17) -> dict:
    """95% intervals from resampling whole drug families, since trials of one
    family are not independent. ``baselines`` maps a name to its predictions;
    the interval for "brier_gain_vs_<name>" is the baseline's Brier minus the
    model's (positive means the model is better)."""
    import numpy as np
    from sklearn.metrics import roc_auc_score

    y, p = np.asarray(y, dtype=float), np.asarray(p, dtype=float)
    baselines = {k: np.asarray(v, dtype=float) for k, v in (baselines or {}).items()}
    families = sorted(set(groups))
    members = {g: [] for g in families}
    for i, g in enumerate(groups):
        members[g].append(i)
    index = [np.array(members[g]) for g in families]
    rng = np.random.default_rng(seed)
    draws = {"roc_auc": [], "brier": [], **{f"brier_gain_vs_{k}": [] for k in baselines}}
    for _ in range(n):
        ix = np.concatenate([index[j] for j in rng.integers(0, len(index), len(index))])
        yy, pp = y[ix], p[ix]
        if len(set(yy)) == 2:
            draws["roc_auc"].append(roc_auc_score(yy, pp))
        brier = float(np.mean((pp - yy) ** 2))
        draws["brier"].append(brier)
        for k, b in baselines.items():
            draws[f"brier_gain_vs_{k}"].append(float(np.mean((b[ix] - yy) ** 2)) - brier)
    return {k: [float(np.percentile(v, 2.5)), float(np.percentile(v, 97.5))]
            for k, v in draws.items() if v} | {"resamples": n, "families": len(families)}


def provenance(rows) -> dict:
    """How the cohort's evidence was obtained, so the artifact can say so plainly."""
    return {
        "snapshots": dict(Counter(r["snapshot"].get("provenance", "observed") for r in rows)),
        "labels": dict(Counter(r["label"].get("adjudication", "human") for r in rows)),
    }


C_GRID = (0.01, 0.03, 0.1, 0.3, 1.0)
TEXT_WEIGHTS = (0.5, 1.0, 2.0)


def train(snapshots, labels, *, train_until: str, calibrate_until: str, as_of: str,
          allow_reconstructed: bool = False, follow_up=None):
    """Fit and evaluate. ``follow_up``: records reviewed as of ``calibrate_until``
    (data.validate_follow_up) that form the pre-cut-off pool; ``labels`` then
    supply only the test."""
    import numpy as np
    import sklearn
    from scipy.sparse import csr_matrix, hstack
    from sklearn.exceptions import ConvergenceWarning
    from sklearn.feature_extraction import DictVectorizer
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.linear_model import LogisticRegression
    from sklearn.metrics import log_loss
    from sklearn.preprocessing import StandardScaler

    if not timestamp(train_until) < timestamp(calibrate_until) < timestamp(as_of):
        raise ValueError("Require train_until < calibrate_until < as_of.")
    if timestamp(as_of) > datetime.now(UTC):
        raise ValueError("as_of cannot be in the future.")
    rows, exclusions = build_dataset(snapshots, labels, as_of,
                                     allow_reconstructed=allow_reconstructed)
    follow_rows = None
    if follow_up is not None:
        follow_rows, follow_exclusions = build_dataset(
            snapshots, follow_up, as_of, allow_reconstructed=allow_reconstructed,
            validate=validate_follow_up)
        exclusions = dict(Counter(exclusions) + Counter(
            {f"follow_up_{k}": v for k, v in follow_exclusions.items()}))
    everything = rows + (follow_rows or [])
    missing_context = sum(1 for r in everything if not r["snapshot"].get("context"))
    if missing_context:
        raise ValueError(f"{missing_context} snapshots lack the registry context block; "
                         "attach it with the registry index before training.")
    splits, split_exclusions = temporal_split(rows, train_until, calibrate_until, as_of,
                                              follow_up_rows=follow_rows)
    for key in ("train", "calibration"):
        for row in splits[key]:
            row["periods"] = person_periods(row["label"], calibrate_until)
        quiet = [r for r in splits[key] if not r["periods"]]
        if quiet:
            exclusions = dict(Counter(exclusions) + Counter({"no_complete_interval": len(quiet)}))
            splits[key] = [r for r in splits[key] if r["periods"]]
    for key, minimum in (("train", 100), ("calibration", 40)):
        ys = Counter(y for r in splits[key] for _, y in r["periods"])
        if len(splits[key]) < minimum or min(ys.get(0, 0), ys.get(1, 0)) < 10:
            raise ValueError(f"Insufficient {key} data after exclusions: {len(splits[key])} trials, "
                             f"periods {dict(ys)}. Need {minimum} trials and 10 per class. "
                             f"Exclusions: {exclusions | split_exclusions}")
    counts = Counter(r["label"]["outcome"] for r in splits["test"])
    if len(splits["test"]) < 40 or min(counts.get(0, 0), counts.get(1, 0)) < 10:
        raise ValueError(f"Insufficient test data after exclusions: {len(splits['test'])} "
                         f"trials, classes {dict(counts)}. Need 40 trials and 10 per class.")

    def encoder(fit_rows, text_weight):
        """Fit the design and text encoders on ``fit_rows``; return a transform."""
        vec = DictVectorizer(sparse=False)
        scaler = StandardScaler(with_mean=False)
        scaler.fit(vec.fit_transform([row_features(r["snapshot"]) for r in fit_rows]))
        text_vec = TfidfVectorizer(ngram_range=(1, 2), min_df=2, max_df=0.95,
                                   max_features=5000, sublinear_tf=True)
        text_vec.fit([protocol_text(r["snapshot"]["study"]) for r in fit_rows])

        def transform(subset, with_text=True):
            design = csr_matrix(scaler.transform(vec.transform(
                [row_features(r["snapshot"]) for r in subset])))
            if not with_text:
                return design
            text = text_vec.transform([protocol_text(r["snapshot"]["study"]) for r in subset])
            return hstack([design, text * text_weight], format="csr")
        return vec, scaler, text_vec, transform

    def fit(x, y, c):
        model = LogisticRegression(C=c, max_iter=5000, random_state=17)
        with warnings.catch_warnings():
            warnings.simplefilter("error", ConvergenceWarning)
            model.fit(x, y)
        return model

    def expand(x, subset, scale=INTERVAL_SCALE):
        """Trial rows → person-period rows, with interval dummies (interval 0 is the base)."""
        index, ks, ys = [], [], []
        for i, row in enumerate(subset):
            for k, y in row["periods"]:
                index.append(i)
                ks.append(k)
                ys.append(y)
        dummies = np.zeros((len(ks), INTERVALS - 1))
        for j, k in enumerate(ks):
            if k:
                dummies[j, k - 1] = scale
        return x[index], csr_matrix(dummies), np.asarray(ks), np.asarray(ys)

    def fit_hazard(x, subset, c):
        xs, dummies, _, ys = expand(x, subset)
        model = fit(hstack([xs, dummies], format="csr"), ys, c)
        n = x.shape[1]
        beta = model.coef_[0][:n]
        intercepts = [float(model.intercept_[0])] + [
            float(model.intercept_[0] + INTERVAL_SCALE * b) for b in model.coef_[0][n:]]
        return beta, intercepts

    def calibrate(z_trials, subset, intercepts):
        """Refit a slope on the linear predictor and each interval's baseline on
        the calibration trials' observed periods (the most recent hazard level)."""
        index, ks, ys = [], [], []
        for i, row in enumerate(subset):
            for k, y in row["periods"]:
                index.append(i)
                ks.append(k)
                ys.append(y)
        lp = np.asarray([z_trials[i] + intercepts[k] for i, k in zip(index, ks, strict=True)])
        dummies = np.zeros((len(ks), INTERVALS - 1))
        for j, k in enumerate(ks):
            if k:
                dummies[j, k - 1] = 1.0
        model = fit(np.column_stack([lp, dummies]), np.asarray(ys), 1e6)
        slope = float(model.coef_[0][0])
        base = float(model.intercept_[0])
        return slope, [base] + [base + float(b) for b in model.coef_[0][1:]]

    def period_log_loss(x_val, val_rows, beta, intercepts):
        xs, _, ks, ys = expand(x_val, val_rows)
        logits = xs @ beta + np.asarray(intercepts)[ks]
        return float(log_loss(ys, 1 / (1 + np.exp(-logits)), labels=[0, 1]))

    # Regularisation and the text block's weight are chosen on the last quarter
    # of the training period, never on calibration or test trials.
    ordered = sorted(splits["train"], key=lambda r: (r["label"]["prediction_at"],
                                                     r["label"]["nct_id"]))
    inner_fit, inner_val = ordered[:len(ordered) * 3 // 4], ordered[len(ordered) * 3 // 4:]
    selection = {"full": [], "design_only": []}

    def events(subset):
        return {y for r in subset for _, y in r["periods"]}
    if events(inner_fit) == {0, 1} and events(inner_val) == {0, 1}:
        for weight in TEXT_WEIGHTS:
            *_, transform = encoder(inner_fit, weight)
            x_fit, x_val = transform(inner_fit), transform(inner_val)
            for c in C_GRID:
                beta, intercepts = fit_hazard(x_fit, inner_fit, c)
                selection["full"].append({"C": c, "text_weight": weight, "log_loss":
                                          period_log_loss(x_val, inner_val, beta, intercepts)})
        *_, transform = encoder(inner_fit, 1.0)
        x_fit, x_val = transform(inner_fit, False), transform(inner_val, False)
        for c in C_GRID:
            beta, intercepts = fit_hazard(x_fit, inner_fit, c)
            selection["design_only"].append({"C": c, "log_loss": period_log_loss(
                x_val, inner_val, beta, intercepts)})
    best = min(selection["full"], key=lambda r: r["log_loss"],
               default={"C": 1.0, "text_weight": 1.0})
    best_design = min(selection["design_only"], key=lambda r: r["log_loss"], default={"C": 1.0})

    vec, scaler, text_vec, transform = encoder(splits["train"], best["text_weight"])
    beta, intercepts = fit_hazard(transform(splits["train"]), splits["train"], best["C"])
    beta_d, intercepts_d = fit_hazard(transform(splits["train"], False), splits["train"],
                                      best_design["C"])
    z_cal = transform(splits["calibration"]) @ beta
    slope, cal_intercepts = calibrate(z_cal, splits["calibration"], intercepts)
    slope_d, cal_intercepts_d = calibrate(transform(splits["calibration"], False) @ beta_d,
                                          splits["calibration"], intercepts_d)
    p_test = hazard_probability(transform(splits["test"]) @ beta, intercepts, slope,
                                cal_intercepts)
    p_design = hazard_probability(transform(splits["test"], False) @ beta_d, intercepts_d,
                                  slope_d, cal_intercepts_d)
    y_test = [r["label"]["outcome"] for r in splits["test"]]
    prior = kaplan_meier(splits["train"])
    phases = sorted({phase(r["snapshot"]["study"]) for r in splits["train"]})

    def by_phase(subset):
        return {key: kaplan_meier([r for r in subset if phase(r["snapshot"]["study"]) == key])
                for key in phases}
    phase_rates, recent_rates = by_phase(splits["train"]), by_phase(splits["calibration"])
    test_phase = [phase(r["snapshot"]["study"]) for r in splits["test"]]
    p_prior = [prior] * len(y_test)
    p_phase = [phase_rates.get(k, prior) for k in test_phase]
    p_recent = [recent_rates.get(k, prior) for k in test_phase]
    report = {"model": metrics(y_test, p_test),
              "design_only_baseline": metrics(y_test, p_design),
              "training_prevalence_baseline": metrics(y_test, p_prior),
              "phase_baseline": metrics(y_test, p_phase),
              "recent_phase_baseline": metrics(y_test, p_recent),
              "model_ci95": bootstrap(
                  y_test, p_test, [r["label"]["drug_group"] for r in splits["test"]],
                  {"training_prevalence": p_prior, "phase": p_phase,
                   "recent_phase": p_recent, "design_only": p_design}),
              "hyperparameters": {"selected": best, "design_only_selected": best_design,
                                  "search": selection,
                                  "rule": "lowest period log loss on the last quarter of the "
                                          "training period, fitted on the first three"},
              "by_phase": {}}
    for key in sorted(set(test_phase)):
        ix = [i for i, k in enumerate(test_phase) if k == key]
        report["by_phase"][key] = metrics([y_test[i] for i in ix], p_test[ix])
    model_metrics = report["model"]
    baselines = ("training_prevalence_baseline", "phase_baseline", "recent_phase_baseline",
                 "design_only_baseline")
    passes = all(model_metrics[m] < report[b][m] for m in ("brier", "log_loss")
                 for b in baselines)
    # Better than guessing the base rate with 95% confidence, not just on average.
    passes = bool(passes and model_metrics["roc_auc"] >= 0.55 and slope > 0
                  and report["model_ci95"]["brier_gain_vs_training_prevalence"][0] > 0)

    def follow_up_summary(subset):
        periods = Counter(y for r in subset for _, y in r["periods"])
        complete = sum(1 for r in subset if follow_up_of(r["label"], calibrate_until)[1]
                       >= horizon_days(r["label"]) - 1e-9 or any(y for _, y in r["periods"]))
        return {"trials": len(subset), "complete_or_event": complete,
                "censored": len(subset) - complete,
                "person_periods": sum(periods.values()), "events": periods.get(1, 0)}
    artifact = {
        "artifact_version": 3, "feature_version": FEATURE_VERSION, "target": TARGET,
        "algorithm": ("protocol_tfidf_plus_design_discrete_time_hazard_logistic_regression_"
                      "with_recent_period_calibration"),
        "label_horizon_years": sorted({r["label"].get("horizon_years") for r in everything},
                                      key=str),
        "status": "research_candidate" if passes else "evaluation_failed",
        "trained_at": datetime.now(UTC).isoformat(), "sklearn_version": sklearn.__version__,
        "registry_index_built_at": sorted({r["snapshot"]["context"]["index_built_at"]
                                           for r in everything})[-1],
        "train_until": train_until, "calibrate_until": calibrate_until, "as_of": as_of,
        "feature_names": ([f"design:{name}" for name in vec.get_feature_names_out()] +
                          [f"text:{name}" for name in text_vec.get_feature_names_out()]),
        # Text columns were multiplied by the chosen text weight before fitting;
        # serving divides by scale, so the weight is stored as its reciprocal.
        "scale": scaler.scale_.tolist() + [1.0 / best["text_weight"]] * len(text_vec.idf_),
        "meta_feature_count": len(scaler.scale_),
        "text_vocabulary": text_vec.get_feature_names_out().tolist(),
        "text_idf": text_vec.idf_.tolist(),
        "coefficients": beta.tolist(), "intercept": 0.0,
        "calibration_slope": slope, "calibration_intercept": 0.0,
        "hazard": {"intervals": INTERVALS,
                   "interval_days": horizon_days({}) / INTERVALS,
                   "interval_intercepts": intercepts,
                   "calibration_interval_intercepts": cal_intercepts},
        "supported_phases": phases, "training_prevalence": prior,
        "splits": {key: {"n": len(group),
                         "nct_ids": [r["label"]["nct_id"] for r in group],
                         "drug_groups": sorted({r["label"]["drug_group"] for r in group})}
                   for key, group in splits.items()},
        "follow_up": {key: follow_up_summary(splits[key]) for key in ("train", "calibration")},
        "pool_source": "follow_up_records" if follow_rows is not None else "labels",
        "dataset_hash": digest([r["label"] for r in everything]),
        "exclusions": {**exclusions, **split_exclusions},
        "provenance": {key: provenance(group) for key, group in splits.items()},
        "evaluation": report,
        "confidence_definition": (
            "The displayed percentage is the calibrated estimated probability of a program "
            "entering the next phase within the label horizon, conditional on the reviewed "
            "cohort. It is not a confidence interval or a probability of approval."
        ),
        "limitations": [
            "Research baseline for Phase 1→2 and Phase 2→3 progression in the same indication.",
            "A trial's language alone cannot establish that a sponsor will advance a program.",
            "No prospective validation. Minimum sample gates do not establish clinical validity.",
            "Registered narratives may contain sponsor or drug names and are susceptible to changes over time.",
            "Phase 3→approval requires a separate model and is not estimated here.",
            "Drug-family grouping and outcome labels require independent human adjudication.",
            "Retrospective label curation may introduce selection and reporting bias.",
            "Do not repeatedly tune on this test cohort; reserve a new untouched cohort for model changes.",
            "The hazard model assumes a programme's features shift its chance of advancing by "
            "the same odds ratio in every period of the horizon.",
        ],
    }
    used = [r for group in splits.values() for r in group]
    if any(r["snapshot"].get("provenance") == "reconstructed" for r in used):
        artifact["limitations"].append(
            "Some snapshots are reconstructed from records retrieved after the prediction "
            "date: later-posted results were removed, but later edits to descriptions, "
            "eligibility or outcomes could not be, so held-out metrics may be optimistic.")
    if any(r["label"].get("adjudication") == "automated" for r in used):
        artifact["limitations"].append(
            "Some labels were assigned by fixed automated rules over CTO phase linkage and "
            "registry searches rather than by a human reviewer; see provenance. Those rules "
            "leave unclear cases unlabelled, and a positive whose next trial has a different "
            "sponsor needs a product few sponsors had used, so widely used products are "
            "under-represented among positives.")
    horizons = {r["label"].get("horizon_years") for r in used} - {None}
    if horizons:
        artifact["limitations"].append(
            f"The outcome counts a next-phase trial registered within {max(horizons)} years of "
            "the trial's completion; a programme that advanced later is a negative.")
    # JSON coefficients are sufficient for serving; no executable pickle is loaded.
    if not np.isfinite(beta).all() or not np.isfinite(intercepts + cal_intercepts).all():
        raise ValueError("Non-finite model coefficients.")
    artifact["model_id"] = digest(artifact)
    return artifact
