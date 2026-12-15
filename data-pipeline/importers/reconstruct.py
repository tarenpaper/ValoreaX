"""Reconstructed landmark snapshots from current ClinicalTrials.gov records.

Use this when no archived copy of the record from before the landmark is
available. As of December 2026 AACT's monthly archives need an account, and
ClinicalTrials.gov's record-history endpoint refuses automated clients.

For each labelled trial, the current record (fetched and cached by
``importers/ctgov.py``) is turned into a stand-in for the record as of the label's ``prediction_at``:

* results posted after that date are removed (``resultsSection``,
  ``hasResults``), as are the document and annotation sections;
* ``retrieved_at`` stays the true retrieval time, and ``effective_at`` carries
  the stand-in date, so the contract marks the row ``reconstructed``;
* ``context`` holds programme and sponsor history registered strictly before
  that date, from the local registry index.

What cannot be undone: later edits to descriptions, eligibility, outcome
measures or design. ``reconstruction.updated_after_landmark`` flags the rows
whose record changed after the landmark so the risk can be measured. The
trainer uses these rows only with ``--allow-reconstructed``, and records how
many it used. An observed snapshot from AACT always takes precedence.
"""
from __future__ import annotations

import argparse
import copy
import json
from pathlib import Path

from .contract import load_contract, load_module
from .ctgov import Client

STRIP = ("resultsSection", "documentSection", "annotationSection")


def reconstruct(study: dict, effective_at: str, contract) -> tuple[dict, dict]:
    study = copy.deepcopy(study)
    cutoff = contract.timestamp(effective_at)
    posted = contract.results_posted_at(study)
    removed = []
    for key in STRIP:
        if key == "resultsSection" and posted is not None and posted <= cutoff:
            continue
        if study.pop(key, None) is not None:
            removed.append(key)
    if "resultsSection" not in study:
        study["hasResults"] = False
    status = study.get("protocolSection", {}).get("statusModule", {})
    last_update = (status.get("lastUpdatePostDateStruct") or {}).get("date")
    info = {"removed": removed, "last_update_posted": last_update,
            "updated_after_landmark": bool(last_update and contract.timestamp(
                (last_update if len(last_update) == 10 else last_update + "-01")
                + "T00:00:00Z") > cutoff)}
    return study, info


def build(labels_paths: list[Path], index_path: Path, cache: Path, output: Path,
          client=None) -> dict:
    contract = load_contract()
    registry = load_module("registry")
    index = registry.RegistryIndex.load(index_path)
    landmarks = {}
    for path in labels_paths:
        for line in path.read_text().splitlines():
            if line.strip():
                label = json.loads(line)
                landmarks[label["nct_id"]] = label["prediction_at"]
    client = client or Client(cache)
    records = client.records(sorted(landmarks))
    written, updated = 0, 0
    output.parent.mkdir(parents=True, exist_ok=True)
    with open(output, "w", encoding="utf-8") as out:
        for nct in sorted(landmarks):
            item = records.get(nct)
            if item is None:
                continue
            study, info = reconstruct(item["study"], landmarks[nct], contract)
            row = contract.snapshot(study, item["retrieved_at"],
                                    query="reconstructed-from-current-record",
                                    effective_at=landmarks[nct])
            row["reconstruction"] = info
            registry.attach_context(row, index, landmarks[nct])
            contract.validate_snapshot(row)
            out.write(json.dumps(row, allow_nan=False) + "\n")
            written += 1
            updated += info["updated_after_landmark"]
    summary = {"snapshots_written": written, "labels_without_record": len(landmarks) - written,
               "updated_after_landmark": updated, "provenance": "reconstructed",
               "registry_index_built_at": index.built_at,
               "note": "retrieved_at is the true retrieval time; effective_at is the landmark "
                       "the snapshot stands in for. Later-posted results are removed; later "
                       "protocol edits cannot be. context is programme history strictly "
                       "before effective_at."}
    output.with_suffix(output.suffix + ".manifest.json").write_text(json.dumps(summary, indent=2))
    print(json.dumps(summary, indent=2))
    return summary


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--labels", action="append", required=True,
                        help="Label JSONL whose prediction_at sets each landmark (repeatable)")
    parser.add_argument("--index", default="data/registry-index.jsonl.gz")
    parser.add_argument("--cache", default="data/cache/ctgov.sqlite")
    parser.add_argument("--output", default="data/snapshots-reconstructed.jsonl")
    args = parser.parse_args(argv)
    build([Path(p) for p in args.labels], Path(args.index), Path(args.cache), Path(args.output))


if __name__ == "__main__":
    main()
