"""Turn review candidates into a spreadsheet, and accepted rows into training labels.

``export``  candidates.jsonl -> review-sheet.csv (open in any spreadsheet app).
            Each row carries the draft label and the evidence a reviewer needs;
            ``decision``, ``reviewer`` and ``rationale`` are left blank.
``promote`` review-sheet.csv -> reviewed-transitions.jsonl. Only rows marked
            ``accept`` are written, each checked by the backend's
            ``validate_label``. Nothing is written if any accepted row fails,
            so a half-promoted sheet never exists.

The reviewer may overwrite any draft field in the sheet (drug_group,
indication, dates, next_trial_nct, source_url) before accepting it.
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import random
import sys
from datetime import UTC, datetime
from pathlib import Path

from importers.contract import load_contract

LABEL_FIELDS = ["nct_id", "from_phase", "to_phase", "outcome", "next_trial_nct",
                "negative_reason", "indication", "drug_group", "prediction_at", "outcome_at",
                "known_at", "source_url"]
EVIDENCE_FIELDS = ["candidate", "open_because", "cto_outcome", "source_conditions",
                   "source_products", "source_sponsor", "next_trial_phases",
                   "next_trial_conditions", "next_trial_products", "next_trial_sponsor",
                   "link_sources", "checks", "other_leads"]
# Rows the rules nearly settled come first: one failed check is quickest to resolve.
PRIORITY = ("positive_rule:no_sponsor_or_code_name_match", "positive_rule:not_every_component_recurs",
            "negative_rule:cto_calls_it_a_success", "positive_rule", "automated",
            "not_automatable:ambiguous")
REVIEW_FIELDS = ["decision", "reviewer", "rationale", "reviewed_at"]
DECISIONS = {"accept", "reject", "unresolved", ""}


def _products(rec: dict) -> str:
    return "; ".join(p["name"] + (f" ({', '.join(p['other_names'])})" if p["other_names"] else "")
                     for p in rec.get("products", []))


def sheet_row(candidate: dict, open_because: str) -> dict:
    draft = candidate["draft_label"]
    src = candidate["source_record"]
    chosen = next((link for link in candidate["links"]
                   if link["nct_id"] == draft.get("next_trial_nct")), None)
    others = [link["nct_id"] for link in candidate["links"] if link is not chosen][:8]
    row = {key: draft.get(key, "") for key in LABEL_FIELDS}
    row.update({
        "candidate": candidate["candidate"], "open_because": open_because,
        "cto_outcome": candidate["cto_outcome"] or "",
        "source_conditions": "; ".join(src["conditions"]),
        "source_products": _products(src), "source_sponsor": src["sponsor"] or "",
        "next_trial_phases": "+".join(chosen["record"]["phases"]) if chosen else "",
        "next_trial_conditions": "; ".join(chosen["record"]["conditions"]) if chosen else "",
        "next_trial_products": _products(chosen["record"]) if chosen else "",
        "next_trial_sponsor": (chosen["record"]["sponsor"] or "") if chosen else "",
        "link_sources": "+".join(chosen["sources"]) if chosen else "",
        "checks": json.dumps(chosen["checks"]) if chosen else "",
        "other_leads": " ".join(others),
    })
    row.update(dict.fromkeys(REVIEW_FIELDS, ""))
    return row


def export(candidates: Path, output: Path, *, audit_share: float = 0.0, seed: int = 17) -> int:
    """Every candidate the rules left open, plus an optional random audit of automated labels."""
    from labels.adjudicate import decide

    rng = random.Random(seed)
    rows = []
    with open(candidates, encoding="utf-8") as fh:
        for line in fh:
            candidate = json.loads(line)
            if candidate.get("status") != "needs_review":
                continue
            label, reason = decide(candidate)
            if label is None:
                rows.append(sheet_row(candidate, reason))
            elif rng.random() < audit_share:
                rows.append(sheet_row(candidate, "automated (audit sample)"))

    def rank(row):
        return next((i for i, p in enumerate(PRIORITY) if row["open_because"].startswith(p)),
                    len(PRIORITY))

    rows.sort(key=lambda r: (rank(r), r["from_phase"], r["nct_id"]))
    output.parent.mkdir(parents=True, exist_ok=True)
    with open(output, "w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=LABEL_FIELDS + EVIDENCE_FIELDS + REVIEW_FIELDS)
        writer.writeheader()
        writer.writerows(rows)
    print(f"wrote {len(rows)} rows to {output}", file=sys.stderr)
    return len(rows)


def to_label(row: dict, now: str) -> dict:
    label = {"target": "next_phase_transition", "reviewer": row["reviewer"].strip(),
             "rationale": row["rationale"].strip(),
             "reviewed_at": row["reviewed_at"].strip() or now}
    for key in LABEL_FIELDS:
        value = (row.get(key) or "").strip()
        if value:
            label[key] = value
    if "outcome" in label:
        label["outcome"] = int(float(label["outcome"]))
    if label.get("outcome") == 1:
        label.pop("negative_reason", None)
    else:
        label.pop("next_trial_nct", None)
    return label


def promote(sheet: Path, labels_path: Path, now: str | None = None) -> dict:
    contract = load_contract()
    now = now or datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    existing = set()
    if labels_path.exists():
        for line in labels_path.read_text().splitlines():
            if line.strip():
                existing.add(json.loads(line)["nct_id"])
    with open(sheet, newline="", encoding="utf-8") as fh:
        rows = list(csv.DictReader(fh))
    accepted, errors, counts = [], [], {"accept": 0, "reject": 0, "unresolved": 0, "blank": 0,
                                        "already_labelled": 0}
    for line_number, row in enumerate(rows, 2):
        decision = (row.get("decision") or "").strip().lower()
        if decision not in DECISIONS:
            errors.append(f"line {line_number} {row.get('nct_id')}: unknown decision '{decision}'")
            continue
        if decision != "accept":
            counts[decision or "blank"] += 1
            continue
        if row["nct_id"] in existing:
            counts["already_labelled"] += 1
            continue
        try:
            label = to_label(row, now)
            contract.validate_label(label)
        except (ValueError, TypeError, KeyError) as exc:
            errors.append(f"line {line_number} {row.get('nct_id')}: {exc}")
            continue
        existing.add(label["nct_id"])
        accepted.append(label)
        counts["accept"] += 1
    if errors:
        raise ValueError("No labels written; fix these rows first:\n  " + "\n  ".join(errors))
    labels_path.parent.mkdir(parents=True, exist_ok=True)
    with open(labels_path, "a", encoding="utf-8") as fh:
        for label in accepted:
            fh.write(json.dumps(label, allow_nan=False) + "\n")
        fh.flush()
        os.fsync(fh.fileno())
    print(json.dumps(counts))
    return counts


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    e = sub.add_parser("export")
    e.add_argument("--candidates", default="data/candidates-development.jsonl")
    e.add_argument("--output", default="data/review-sheet.csv")
    e.add_argument("--audit-share", type=float, default=0.05,
                   help="Share of automated labels to include for a human audit")
    p = sub.add_parser("promote")
    p.add_argument("--sheet", default="data/review-sheet.csv")
    p.add_argument("--labels", default="data/reviewed-transitions.jsonl")
    args = parser.parse_args(argv)
    try:
        if args.command == "export":
            export(Path(args.candidates), Path(args.output), audit_share=args.audit_share)
        else:
            promote(Path(args.sheet), Path(args.labels))
    except ValueError as exc:
        parser.exit(2, f"{exc}\n")


if __name__ == "__main__":
    main()
