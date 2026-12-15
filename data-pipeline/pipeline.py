"""Run the whole clinical-ML data pipeline: public data in, validated model out.

    python pipeline.py                 # every stage, reusing finished network stages
    python pipeline.py --refresh       # re-pull CTO and ClinicalTrials.gov data
    python pipeline.py --from adjudicate

Stages (outputs in data/):

1. download     CTO phase linkage and expert labels (MIT; ~30 MB)
2. index        every interventional drug trial on ClinicalTrials.gov, compacted
                to registry-index.jsonl.gz (~230 cached requests)
3. candidates   every eligible Phase 1/2 trial, linked through the index and
                CTO; CTO's expert-annotated trials form the benchmark cohort
4. adjudicate   automated labels for the clear-cut cases; human labels in
                data/reviewed-transitions.jsonl override them trial by trial
5. boundaries   the deployment cut-off and training end, from label dates only
6. followup     the training pool as it could be known at the cut-off: the
                registry and CTO linkage cut to that day, candidates drafted
                and adjudicated as of then, including trials still inside
                their three-year horizon (censored follow-up)
7. holdout      lock ~20% of development drug families away from training
8. snapshots    observed AACT snapshots if present (data/snapshots-aact*.jsonl),
                otherwise reconstructed landmark snapshots; both get
                point-in-time programme context from the index
9. train        discrete-time hazard model: pool before the cut-off, test after
10. evaluate    locked holdout and the re-labelled benchmark
11. report      data/pipeline-report.json and .md

Every ClinicalTrials.gov response is cached in data/cache/ctgov.sqlite, so an
interrupted run resumes where it stopped.

Period boundaries are year ends chosen from label *dates* only (prediction
and known dates, never outcomes) to best fill the trainer's minimum partition
sizes, and are written to the report.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
BACKEND = HERE.parent / "backend"
STAGES = ["download", "index", "candidates", "adjudicate", "boundaries", "followup", "holdout",
          "snapshots", "train", "evaluate", "report"]


def run(cmd: list[str], cwd: Path = HERE) -> None:
    print("$ " + " ".join(cmd), file=sys.stderr, flush=True)
    subprocess.run(cmd, cwd=cwd, check=True)


def read_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def write_jsonl(path: Path, rows: list[dict]) -> None:
    path.write_text("".join(json.dumps(r, allow_nan=False) + "\n" for r in rows))


def merge_labels(auto: list[dict], human: list[dict]) -> list[dict]:
    """A human decision on a trial replaces the automated one."""
    by_nct = {label["nct_id"]: label for label in auto}
    by_nct.update({label["nct_id"]: label for label in human})
    return sorted(by_nct.values(), key=lambda label: (label["prediction_at"], label["nct_id"]))


def partition_sizes(labels: list[dict], train_until: str, calibrate_until: str,
                    as_of: str | None = None) -> dict:
    """Mirror the trainer's date rule (prediction and known dates only).

    Every trial up to the cut-off is in the pool: the hazard model uses the
    follow-up observed by then, complete or not.
    """
    sizes = {"train": 0, "calibration": 0, "test": 0}
    for label in labels:
        p, k = label["prediction_at"], label["known_at"]
        if p <= train_until:
            sizes["train"] += 1
        elif p <= calibrate_until:
            sizes["calibration"] += 1
        elif as_of is None or k <= as_of:
            sizes["test"] += 1
    return sizes


MINIMUMS = {"train": 100, "calibration": 40, "test": 40}
# 15%: keeps the 2021-23 test cohort of the previous runs, so they compare.
TEST_SHARE = 0.15
CALIBRATION_SHARE = 0.25


def boundaries(labels: list[dict]) -> tuple[str, str]:
    """Year-end cut points chosen from label dates alone; outcomes are never read.

    The deployment cut-off (``calibrate_until``) is the latest year end that
    still leaves at least 15% of the trials for the test, so the model learns
    from as much history as possible. Within the history, the training period
    ends where about a quarter of it is left for calibration. If no pair meets
    the minimum sizes that way, the pair that best fills the trainer's
    minimums is kept.
    """
    years = sorted({int(label["prediction_at"][:4]) for label in labels})
    if len(labels) < 10 or len(years) < 3:
        raise SystemExit("Too few labels to choose period boundaries.")
    preferred, fallback = [], []
    for train in years:
        for calibrate in years:
            if calibrate <= train:
                continue
            cut = (f"{train}-12-31T23:59:59Z", f"{calibrate}-12-31T23:59:59Z")
            n = partition_sizes(labels, *cut)
            used = sum(n.values())
            fill = min(n[k] / MINIMUMS[k] for k in MINIMUMS)
            fallback.append(((fill, calibrate), cut))
            if fill >= 1 and n["test"] >= TEST_SHARE * used:
                history = n["train"] + n["calibration"]
                preferred.append(((calibrate, -abs(n["calibration"] / history
                                                   - CALIBRATION_SHARE)), cut))
    return max(preferred or fallback)[1]


def stage_download(args):
    cto = DATA / "external" / "cto"
    if args.refresh or not (cto / "linkage.csv").exists():
        run([sys.executable, "-m", "importers.cto", "download"])


def stage_index(args):
    if args.refresh or not (DATA / "registry-index.jsonl.gz").exists():
        run([sys.executable, "-m", "importers.ctgov", "index"])


def stage_candidates(args):
    run([sys.executable, "-m", "importers.candidates", "--limit", str(args.limit),
         "--seed", str(args.seed)])


def stage_adjudicate(args, cohorts: list[str] | None = None, follow_up_as_of: str | None = None):
    cmd = [sys.executable, "-m", "labels.adjudicate"]
    for cohort in cohorts or []:
        cmd += ["--cohort", f"{cohort}=data/candidates-{cohort}.jsonl"]
    if follow_up_as_of:
        cmd += ["--follow-up-as-of", follow_up_as_of]
    run(cmd)
    human = read_jsonl(DATA / "reviewed-transitions.jsonl")
    benchmark_ids = {r["nct_id"] for r in read_jsonl(DATA / "auto-labels-benchmark.jsonl")}
    write_jsonl(DATA / "labels-all.jsonl", merge_labels(
        read_jsonl(DATA / "auto-labels-development.jsonl"),
        [h for h in human if h["nct_id"] not in benchmark_ids]))
    write_jsonl(DATA / "labels-benchmark.jsonl", merge_labels(
        read_jsonl(DATA / "auto-labels-benchmark.jsonl"),
        [h for h in human if h["nct_id"] in benchmark_ids]))


def stage_boundaries(args):
    train_until, calibrate_until = boundaries(read_jsonl(DATA / "labels-all.jsonl"))
    (DATA / "pipeline-boundaries.json").write_text(json.dumps(
        {"train_until": train_until, "calibrate_until": calibrate_until,
         "rule": "latest deployment cut-off leaving 15% of trials for test; a quarter of "
                 "the history calibrates (label dates only)",
         "expected_sizes": partition_sizes(read_jsonl(DATA / "labels-all.jsonl"),
                                           train_until, calibrate_until)}, indent=2))


def stage_followup(args):
    cut = json.loads((DATA / "pipeline-boundaries.json").read_text())["calibrate_until"]
    run([sys.executable, "-m", "importers.candidates", "--as-of", cut[:10]])
    # Adjudicate all three cohorts together so drug families share names
    # across them, and the holdout's family hash means the same thing.
    stage_adjudicate(args, ["development", "benchmark", "followup"], cut)


def stage_holdout(args):
    run([sys.executable, "-m", "labels.holdout", "--labels", "data/labels-all.jsonl",
         "--out-dir", "data", "--fraction", str(args.holdout_fraction)])
    from labels import holdout
    manifest = json.loads((DATA / "holdout.manifest.json").read_text())
    benchmark = {r["nct_id"] for r in read_jsonl(DATA / "labels-benchmark.jsonl")}
    records = read_jsonl(DATA / "followup-records.jsonl")
    kept = [r for r in records if r["nct_id"] not in benchmark
            and not holdout.in_holdout(r["drug_group"], manifest["fraction"], manifest["salt"])]
    write_jsonl(DATA / "followup-development.jsonl", kept)
    print(f"follow-up pool: {len(kept)} of {len(records)} records outside the holdout",
          file=sys.stderr)


def stage_snapshots(args):
    run([sys.executable, "-m", "importers.reconstruct",
         "--labels", "data/labels-all.jsonl", "--labels", "data/labels-benchmark.jsonl",
         "--labels", "data/followup-records.jsonl",
         "--output", "data/snapshots-reconstructed.jsonl"])
    observed = sorted(DATA.glob("snapshots-aact*.jsonl"))
    combined = read_jsonl(DATA / "snapshots-reconstructed.jsonl")
    if observed:
        from importers.contract import load_module
        registry = load_module("registry")
        index = registry.RegistryIndex.load(DATA / "registry-index.jsonl.gz")
        for path in observed:
            combined += [registry.attach_context(row, index, row["retrieved_at"])
                         for row in read_jsonl(path)]
    write_jsonl(DATA / "snapshots-all.jsonl", combined)


def stage_train(args):
    chosen = json.loads((DATA / "pipeline-boundaries.json").read_text())
    as_of = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    chosen.update({"as_of": as_of, "expected_sizes": partition_sizes(
        read_jsonl(DATA / "labels-development.jsonl"), chosen["train_until"],
        chosen["calibrate_until"], as_of)})
    (DATA / "pipeline-boundaries.json").write_text(json.dumps(chosen, indent=2))
    run([args.backend_python, "-m", "app.ml", "train",
         "--snapshots", str(DATA / "snapshots-all.jsonl"),
         "--labels", str(DATA / "labels-development.jsonl"),
         "--follow-up", str(DATA / "followup-development.jsonl"),
         "--train-until", chosen["train_until"], "--calibrate-until", chosen["calibrate_until"],
         "--as-of", as_of, "--allow-reconstructed",
         "--output", str(DATA / "phase-transition-model.json")], cwd=BACKEND)


def stage_evaluate(args):
    as_of = json.loads((DATA / "pipeline-boundaries.json").read_text())["as_of"]
    for kind, labels in (("locked_holdout", "labels-holdout.jsonl"),
                         ("benchmark_relabelled", "labels-benchmark.jsonl")):
        run([args.backend_python, "-m", "app.ml", "evaluate",
             "--model", str(DATA / "phase-transition-model.json"),
             "--snapshots", str(DATA / "snapshots-all.jsonl"),
             "--holdout-labels", str(DATA / labels), "--as-of", as_of,
             "--allow-reconstructed", "--kind", kind,
             "--output", str(DATA / f"report-{kind}.json")], cwd=BACKEND)


def _fmt(m: dict | None, ci: dict | None = None) -> str:
    if not m:
        return "n/a"
    auc = f"{m['roc_auc']:.3f}" if m.get("roc_auc") is not None else "n/a"
    if ci and "roc_auc" in ci:
        auc += f" [{ci['roc_auc'][0]:.3f}–{ci['roc_auc'][1]:.3f}]"
    brier = f"{m['brier']:.3f}"
    if ci and "brier" in ci:
        brier += f" [{ci['brier'][0]:.3f}–{ci['brier'][1]:.3f}]"
    return (f"n={m['n']} (pos {m['positive']}), Brier {brier}, "
            f"log loss {m['log_loss']:.3f}, ROC-AUC {auc}")


def _gain(ci: dict | None, name: str) -> str:
    if not ci or f"brier_gain_vs_{name}" not in ci:
        return "n/a"
    low, high = ci[f"brier_gain_vs_{name}"]
    return f"[{low:+.4f}, {high:+.4f}]"


def stage_report(args):
    model = json.loads((DATA / "phase-transition-model.json").read_text())
    reports = {k: json.loads((DATA / f"report-{k}.json").read_text())
               for k in ("locked_holdout", "benchmark_relabelled")}
    adjudication = json.loads((DATA / "auto-labels.manifest.json").read_text())
    boundaries_used = json.loads((DATA / "pipeline-boundaries.json").read_text())
    summary = {
        "generated_at": datetime.now(UTC).isoformat(), "model_id": model["model_id"],
        "status": model["status"], "boundaries": boundaries_used,
        "label_horizon_years": model.get("label_horizon_years"),
        "splits": {k: v["n"] for k, v in model["splits"].items()},
        "provenance": model["provenance"], "exclusions": model["exclusions"],
        "adjudication": adjudication,
        "internal_test": model["evaluation"],
        "locked_holdout": {k: v for k, v in reports["locked_holdout"].items()
                           if k != "predictions"},
        "benchmark_relabelled": {k: v for k, v in reports["benchmark_relabelled"].items()
                                 if k != "predictions"},
    }
    (DATA / "pipeline-report.json").write_text(json.dumps(summary, indent=2))
    ev = model["evaluation"]
    hold = reports["locked_holdout"]
    late = hold.get("out_of_time") or {}
    bench = reports["benchmark_relabelled"]
    agree = bench.get("cto_human_label_agreement")
    hyper = ev.get("hyperparameters", {}).get("selected", {})
    lines = [
        "# Clinical ML pipeline report", "",
        f"Model `{model['model_id'][:12]}`: **{model['status']}**", "",
        (f"Target: next-phase trial registered within "
         f"{', '.join(str(h) for h in model.get('label_horizon_years') or ['?'])} "
         "years of the trial's completion, same product and indication."), "",
        (f"Deployment simulated at {boundaries_used['calibrate_until'][:10]}: trials to "
         f"{boundaries_used['train_until'][:10]} fit a discrete-time hazard model, later ones "
         "recalibrate its slope and per-period baseline on the follow-up observed by the "
         "cut-off, and trials after it are the tests."), "",
        ("Training pool, as adjudicated at the cut-off: " + "; ".join(
            f"{k} {v['trials']} trials ({v['censored']} still inside their horizon, "
            f"{v['person_periods']} half-year periods, {v['events']} advances)"
            for k, v in (model.get("follow_up") or {}).items()) + "."), "",
        f"Selected: C={hyper.get('C')}, text weight {hyper.get('text_weight')}.", "",
        "Brackets are 95% intervals from resampling whole drug families.", "",
        "| Cohort | Model | Prevalence baseline |", "|---|---|---|",
        (f"| Internal temporal test | {_fmt(ev['model'], ev.get('model_ci95'))} | "
         f"{_fmt(ev['training_prevalence_baseline'])} |"),
        (f"| Locked holdout, after cut-off | {_fmt(late.get('metrics'), late.get('ci95'))} | "
         f"{_fmt(late.get('training_prevalence_baseline'))} |"),
        (f"| Locked holdout, all years | {_fmt(hold.get('metrics'), hold.get('ci95'))} | "
         f"{_fmt(hold.get('training_prevalence_baseline'))} |"),
        (f"| Benchmark (re-labelled) | {_fmt(bench.get('metrics'), bench.get('ci95'))} | "
         f"{_fmt(bench.get('training_prevalence_baseline'))} |"), "",
        f"Design-only baseline on the internal test: {_fmt(ev['design_only_baseline'])}", "",
        f"Phase baseline on the internal test: {_fmt(ev['phase_baseline'])}", "",
        ("Recent phase baseline (calibration-period rate by phase) on the internal test: "
         f"{_fmt(ev.get('recent_phase_baseline'))}"), "",
        ("Brier gain on the internal test (baseline minus model, 95% interval): "
         f"vs prevalence {_gain(ev.get('model_ci95'), 'training_prevalence')}, "
         f"vs phase {_gain(ev.get('model_ci95'), 'phase')}, "
         f"vs recent phase {_gain(ev.get('model_ci95'), 'recent_phase')}, "
         f"vs design-only {_gain(ev.get('model_ci95'), 'design_only')}."), "",
        "Calibration on the internal test (mean predicted → observed):", "",
    ]
    lines += [f"- {b['lower']:.1f}–{b['lower'] + 0.2:.1f}: n={b['count']}, "
              f"{b['mean_prediction']:.2f} → {b['observed_success_rate']:.2f}"
              for b in ev["model"]["calibration_bins"]]
    lines += ["", "Provenance per split: `" + json.dumps(model["provenance"]) + "`", ""]
    if agree:
        lines += [(f"CTO expert label agreed with our transition label on "
                  f"{agree['same_outcome']}/{agree['n']} benchmark trials."), ""]
    lines += ["Limitations:", ""] + [f"- {item}" for item in model["limitations"]]
    (DATA / "pipeline-report.md").write_text("\n".join(lines) + "\n")
    print("\n".join(lines))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--from", dest="start", choices=STAGES, default=STAGES[0])
    parser.add_argument("--to", dest="stop", choices=STAGES, default=STAGES[-1])
    parser.add_argument("--refresh", action="store_true")
    parser.add_argument("--limit", type=int, default=0,
                        help="Uniform random sample of trials for candidates (0 = all)")
    parser.add_argument("--holdout-fraction", type=float, default=0.2)
    parser.add_argument("--seed", type=int, default=17)
    default_python = BACKEND / ".venv" / "bin" / "python"
    parser.add_argument("--backend-python",
                        default=str(default_python) if default_python.exists() else sys.executable)
    args = parser.parse_args(argv)
    for name in STAGES[STAGES.index(args.start):STAGES.index(args.stop) + 1]:
        print(f"== {name}", file=sys.stderr, flush=True)
        globals()[f"stage_{name}"](args)


if __name__ == "__main__":
    main()
