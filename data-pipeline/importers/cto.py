"""CTO benchmark data (Gao et al., MIT licence): download and readers.

Source: https://huggingface.co/datasets/chufangao/CTO (arXiv 2406.10292).

* ``linkage.csv``: for each trial, the later-phase trials CTO's embedding
  retrieval and cross-encoder linked it to. ``importers/candidates.py`` uses
  these links as one strand of evidence alongside the local registry index.
* ``human_labels_2020_2024.csv``: CTO's expert-annotated trials. Their label
  judges trial success, a different target, so the trials form the benchmark
  *cohort* (re-labelled under our target) and CTO's label is kept only for an
  agreement check.
"""

from __future__ import annotations

import argparse
import ast
import csv
import re
import sys
from pathlib import Path

CTO_BASE = "https://huggingface.co/datasets/chufangao/CTO/resolve/main"
CTO_FILES = {
    "linkage": "Merged_all_trial_linkage_outcome_df__FDA_updated/"
               "Merged_all_trial_linkage_outcome_df__FDA_updated.csv",
    "human_labels": "human_labels_2020_2024/human_labels_2020_2024.csv",
}
TRANSITIONS = {"PHASE1": "PHASE2", "PHASE2": "PHASE3"}
CTO_PHASES = {"phase1": "PHASE1", "phase2": "PHASE2"}


def download(kind: str, dest: Path) -> Path:
    """Fetch one CTO file. The CSVs are 10-20 MB; nothing else is pulled."""
    import requests

    dest.parent.mkdir(parents=True, exist_ok=True)
    url = f"{CTO_BASE}/{CTO_FILES[kind]}"
    print(f"downloading {url}", file=sys.stderr)
    with requests.get(url, stream=True, timeout=60) as resp:
        resp.raise_for_status()
        tmp = dest.with_suffix(dest.suffix + ".part")
        with open(tmp, "wb") as fh:
            fh.writelines(resp.iter_content(chunk_size=1 << 20))
    tmp.replace(dest)
    return dest


_LAST_REQUEST = [0.0]
MIN_INTERVAL = 1.3  # seconds between ClinicalTrials.gov requests (~46/min, under its limit)


def read_csv(path: Path) -> list[dict]:
    csv.field_size_limit(1 << 30)
    with open(path, newline="", encoding="utf-8") as fh:
        return list(csv.DictReader(fh))


def parse_links(value: str) -> list[dict]:
    """CTO stores links as a Python-literal list of {'trial', 'cross_encoder_score'}."""
    if not value or value == "[]":
        return []
    links = ast.literal_eval(value)
    return sorted(
        ({"nct_id": link["trial"], "score": float(link["cross_encoder_score"])}
         for link in links if re.fullmatch(r"NCT\d{8}", str(link.get("trial", "")))),
        key=lambda link: -link["score"])


def linkage_rows(path: Path) -> list[dict]:
    """Standalone Phase 1 / Phase 2 rows with a decided CTO outcome."""
    rows = []
    for row in read_csv(path):
        phase = CTO_PHASES.get(row["phase"])
        if phase is None or row["outcome"] not in {"Success", "Failure"}:
            continue
        rows.append({"nct_id": row["nctid"], "from_phase": phase,
                     "cto_outcome": row["outcome"],
                     "links": parse_links(row["connected next phase"]),
                     "weak_links": parse_links(row["weakly connected next phase"])})
    return rows


def benchmark_cohort(human_labels: Path) -> dict[str, int]:
    """CTO's expert-annotated 2020-2024 Phase 1/2 trials: NCT id -> CTO's own label.

    CTO's label judges trial success, so it is kept only for an agreement
    check. The benchmark itself is re-labelled under our target by the same
    adjudication rules as training, and kept disjoint from training.
    """
    cohort = {}
    for row in read_csv(human_labels):
        if row["phase"] in TRANSITIONS and row["labels"] in {"0.0", "1.0"}:
            cohort[row["nct_id"]] = int(float(row["labels"]))
    return cohort


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    dl = sub.add_parser("download", help="Fetch the CTO linkage and human-label CSVs")
    dl.add_argument("--dest", default="data/external/cto")
    args = parser.parse_args(argv)
    dest = Path(args.dest)
    download("linkage", dest / "linkage.csv")
    download("human_labels", dest / "human_labels_2020_2024.csv")


if __name__ == "__main__":
    main()
