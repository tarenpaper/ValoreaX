"""Run with python -m app.ml: ingest, train, predict or evaluate. No web DB required."""
import argparse
import hashlib
import json
import os
import tempfile
from datetime import UTC, datetime
from pathlib import Path

from app.providers.base import ProviderError
from app.providers.clinicaltrials import ClinicalTrialsCatalystProvider

from .data import snapshot, validate_snapshot
from .prediction import load_artifact, predict


def read_jsonl(path):
    rows = []
    for line_number, line in enumerate(Path(path).read_text().splitlines(), 1):
        if line.strip():
            try:
                row = json.loads(line)
                if not isinstance(row, dict):
                    raise ValueError("Expected an object")
                rows.append(row)
            except ValueError as exc:
                raise ValueError(f"Invalid JSONL at {path}:{line_number}") from exc
    return rows


def write_atomic(path, content):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as output:
            temporary = output.name
            output.write(content)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
    finally:
        if temporary and os.path.exists(temporary):
            os.unlink(temporary)


def bundle(model_path: str, index_path: str, output_dir: str | None = None) -> dict:
    """Write the files the deployed backend loads: the model and a serving index."""
    from app.config import BUNDLED_INDEX, BUNDLED_MODEL, CLINICAL_MODEL_BUNDLE

    from .registry import RegistryIndex, ServingIndex

    artifact = load_artifact(model_path)
    if artifact["status"] != "research_candidate":
        raise ValueError("Only a model that passed held-out evaluation is bundled.")
    index = RegistryIndex.load(index_path)
    out = Path(output_dir) if output_dir else CLINICAL_MODEL_BUNDLE
    out.mkdir(parents=True, exist_ok=True)
    write_atomic(out / BUNDLED_MODEL, Path(model_path).read_text())
    tmp = out / (BUNDLED_INDEX + ".tmp")
    ServingIndex.write(tmp, index)
    tmp.replace(out / BUNDLED_INDEX)
    manifest = {
        "model_id": artifact["model_id"], "status": artifact["status"],
        "feature_version": artifact["feature_version"], "model_as_of": artifact["as_of"],
        "registry_index_built_at": index.built_at, "registry_trials": len(index.records),
        "sha256": {name: hashlib.sha256((out / name).read_bytes()).hexdigest()
                   for name in (BUNDLED_MODEL, BUNDLED_INDEX)},
    }
    write_atomic(out / "manifest.json", json.dumps(manifest, indent=2) + "\n")
    for name in (BUNDLED_MODEL, BUNDLED_INDEX, "manifest.json"):
        # Readable by the deployed process whatever user it runs as.
        os.chmod(out / name, 0o644)
    return manifest


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    ingest = commands.add_parser("ingest", help="Append full live snapshots without backdating")
    ingest.add_argument("--query", required=True)
    ingest.add_argument("--limit", type=int, default=1000)
    ingest.add_argument("--output", required=True)
    ingest.add_argument("--registry-index", default=os.getenv("CLINICAL_ML_REGISTRY_INDEX", ""),
                        help="Attach point-in-time programme context (needed for scoring)")
    train_parser = commands.add_parser("train", help="Fit and evaluate with adjudicated outcomes")
    for name in ("snapshots", "labels", "train-until", "calibrate-until", "as-of", "output"):
        train_parser.add_argument(f"--{name}", required=True)
    train_parser.add_argument(
        "--allow-reconstructed", action="store_true",
        help="Use reconstructed snapshots when no observed snapshot precedes a label")
    train_parser.add_argument(
        "--follow-up",
        help="Follow-up records reviewed as of --calibrate-until; they form the training pool "
             "and --labels supply only the test")
    predict_parser = commands.add_parser("predict", help="Score fresh snapshots using a JSON model")
    for name in ("snapshots", "model", "output"):
        predict_parser.add_argument(f"--{name}", required=True)
    evaluate_parser = commands.add_parser(
        "evaluate", help="Score a model on a locked holdout or an external benchmark")
    for name in ("snapshots", "model", "output"):
        evaluate_parser.add_argument(f"--{name}", required=True)
    cohort = evaluate_parser.add_mutually_exclusive_group(required=True)
    cohort.add_argument("--holdout-labels", help="Reviewed labels locked away before training")
    cohort.add_argument("--benchmark", help="External benchmark JSONL (nct_id, from_phase, "
                                            "outcome, completion_date)")
    evaluate_parser.add_argument("--as-of", help="Required with --holdout-labels")
    evaluate_parser.add_argument("--allow-reconstructed", action="store_true")
    evaluate_parser.add_argument("--kind", default="locked_holdout",
                                 help="Report name for a reviewed-label cohort")
    bundle_parser = commands.add_parser(
        "bundle", help="Package a passing model and the serving slice of a registry index")
    bundle_parser.add_argument("--model", required=True)
    bundle_parser.add_argument("--registry-index", required=True, help="The full registry index")
    bundle_parser.add_argument("--output-dir", default=None,
                               help="Defaults to the backend's clinical_model directory")
    args = parser.parse_args(argv)
    try:
        if args.command == "bundle":
            print(json.dumps(bundle(args.model, args.registry_index, args.output_dir), indent=2))
            return 0
        if args.command == "ingest":
            existing = read_jsonl(args.output) if Path(args.output).exists() else []
            for row in existing:
                validate_snapshot(row)
            provider = ClinicalTrialsCatalystProvider(
                user_agent=os.getenv("CLINICALTRIALS_USER_AGENT", "ValoreaX-Research"))
            batch = provider.fetch_studies(query=args.query, limit=args.limit)
            observed = datetime.now(UTC).isoformat()
            # Preserve the earliest observation of each content version on reruns.
            keys = {(r["nct_id"], r["content_hash"]) for r in existing}
            added = 0
            index = None
            if args.registry_index:
                from .registry import attach_context, load_index
                index = load_index(args.registry_index)
            for study in batch.studies:
                row = snapshot(study, observed, query=args.query)
                if index is not None:
                    attach_context(row, index, observed)
                key = (row["nct_id"], row["content_hash"])
                if key not in keys:
                    existing.append(row)
                    keys.add(key)
                    added += 1
            write_atomic(args.output, "".join(json.dumps(r, allow_nan=False) + "\n" for r in existing))
            manifest = {"retrieved_at": observed, "query": args.query, "limit": args.limit,
                        "fetched": len(batch.studies), "added": added, "truncated": batch.truncated}
            write_atomic(args.output + ".manifest.json", json.dumps(manifest, indent=2))
            print(json.dumps(manifest))
        elif args.command == "train":
            from .training import train
            artifact = train(read_jsonl(args.snapshots), read_jsonl(args.labels),
                             train_until=args.train_until, calibrate_until=args.calibrate_until,
                             as_of=args.as_of, allow_reconstructed=args.allow_reconstructed,
                             follow_up=read_jsonl(args.follow_up) if args.follow_up else None)
            write_atomic(args.output, json.dumps(artifact, indent=2, allow_nan=False))
            print(json.dumps({"model_id": artifact["model_id"], "status": artifact["status"],
                              "provenance": artifact["provenance"],
                              "evaluation": artifact["evaluation"]}))
        elif args.command == "evaluate":
            from .validation import evaluate_benchmark, evaluate_holdout
            artifact = load_artifact(args.model)
            snapshots = read_jsonl(args.snapshots)
            if args.holdout_labels:
                if not args.as_of:
                    raise ValueError("--as-of is required with --holdout-labels.")
                report = evaluate_holdout(artifact, snapshots, read_jsonl(args.holdout_labels),
                                          args.as_of, allow_reconstructed=args.allow_reconstructed,
                                          kind=args.kind)
            else:
                report = evaluate_benchmark(artifact, snapshots, read_jsonl(args.benchmark))
            write_atomic(args.output, json.dumps(report, indent=2, allow_nan=False))
            print(json.dumps({k: report.get(k) for k in ("kind", "model_id", "metrics",
                                                         "exclusions")}))
        else:
            artifact = load_artifact(args.model)
            predictions = [predict(row, artifact) for row in read_jsonl(args.snapshots)]
            write_atomic(args.output, "".join(json.dumps(p, allow_nan=False) + "\n" for p in predictions))
            print(json.dumps({"predictions": len(predictions), "output": args.output}))
    except (ValueError, KeyError, TypeError, OSError, ProviderError, ImportError) as exc:
        parser.exit(2, f"Clinical ML: {exc}\n")


if __name__ == "__main__":
    main()
