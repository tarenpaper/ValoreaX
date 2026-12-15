"""Lock away a validation cohort before any model sees the labels.

The trainer already carves calibration and test partitions out of the labels
it is given, and those get looked at while developing a model. This module
sets aside a *second*, untouched cohort for the final check:

* membership is decided by a salted hash of ``drug_group``, so a drug family
  lands wholly on one side and stays there as more labels arrive;
* ``labels-development.jsonl`` goes to ``python -m app.ml train``;
* ``labels-holdout.jsonl`` goes only to ``python -m app.ml evaluate
  --holdout-labels``, ideally once per model you intend to ship.

The manifest records the salt, the fraction and a hash of the holdout
membership, so a later run can show the split was not redrawn after seeing
results. Changing the salt or fraction redraws it; don't, once it is in use.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from collections import Counter
from pathlib import Path

DEFAULT_SALT = "valoreax-holdout-v1"


def in_holdout(drug_group: str, fraction: float, salt: str) -> bool:
    key = f"{salt}:{drug_group.strip().casefold()}".encode()
    bucket = int.from_bytes(hashlib.sha256(key).digest()[:8], "big") / 2 ** 64
    return bucket < fraction


def split(labels_path: Path, out_dir: Path, fraction: float = 0.2,
          salt: str = DEFAULT_SALT) -> dict:
    if not 0 < fraction < 0.5:
        raise ValueError("The holdout fraction must be between 0 and 0.5.")
    rows = [json.loads(line) for line in labels_path.read_text().splitlines() if line.strip()]
    sides = {"development": [], "holdout": []}
    for row in rows:
        sides["holdout" if in_holdout(row["drug_group"], fraction, salt) else "development"].append(row)
    out_dir.mkdir(parents=True, exist_ok=True)
    summary = {"source": str(labels_path), "salt": salt, "fraction": fraction}
    for side, items in sides.items():
        path = out_dir / f"labels-{side}.jsonl"
        path.write_text("".join(json.dumps(r, allow_nan=False) + "\n" for r in items))
        summary[side] = {
            "path": str(path), "n": len(items),
            "by_phase_outcome": dict(Counter(f"{r['from_phase']}:{r['outcome']}" for r in items)),
            "drug_groups": len({r["drug_group"].strip().casefold() for r in items}),
        }
    membership = sorted(r["nct_id"] for r in sides["holdout"])
    summary["holdout_membership_sha256"] = hashlib.sha256(
        json.dumps(membership).encode()).hexdigest()
    (out_dir / "holdout.manifest.json").write_text(json.dumps(summary, indent=2))
    print(json.dumps(summary, indent=2))
    return summary


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--labels", default="data/reviewed-transitions.jsonl")
    parser.add_argument("--out-dir", default="data")
    parser.add_argument("--fraction", type=float, default=0.2)
    parser.add_argument("--salt", default=DEFAULT_SALT)
    args = parser.parse_args(argv)
    split(Path(args.labels), Path(args.out_dir), args.fraction, args.salt)


if __name__ == "__main__":
    main()
