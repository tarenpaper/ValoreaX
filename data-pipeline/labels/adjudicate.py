"""Automated, precision-first adjudication of candidates into transition labels.

Human review (``labels/review.py``) remains the gold path. This module labels
only the cases whose evidence is unambiguous by fixed rules, and leaves every
other candidate for a person. Each label it writes says so:
``adjudication: "automated"``, ``reviewer: "automated-adjudicator/v4"``, and a
rationale listing the evidence that satisfied each rule.

The outcome is "registered a next-phase trial within three years of the
landmark" (``horizon_years``). Only trials registered before their landmark,
with the full three years behind them, are candidates (importers/candidates.py).

Positive (outcome 1), all of:
  * a linked trial from CTO's cross-encoder (not marked weak) or from the
    registry index's product match;
  * the linked trial is in exactly the next phase (not a combined phase) and
    was registered after the landmark and within the three-year horizon;
  * every investigational component of the source trial recurs in it
    (through registry alias groups), and the indication matches; Phase 1
    trials in healthy volunteers count advancement into any indication;
  * the same lead sponsor, a shared code name (e.g. ``abt-126``), or a
    product no more than five sponsors had used (a licensing deal or an
    NCI-run trial of a company's drug), so a shared generic backbone alone
    can never make a positive;
  * a Phase 2/3 trial counts as entering Phase 2, not as reaching Phase 3.

Negative (outcome 0, ``reviewed_no_transition``), all of:
  * no trial of the same product at the next phase or beyond, in any
    indication, registered within the horizon (whole-registry search), or
    such trials only outside this trial's therapeutic areas;
  * CTO found no strong link within the horizon, and CTO does not call the
    trial a success unless the programme advanced after the horizon;
  * every source component resolves to a product name.

Drug families: trials sharing a product alias key are joined (union-find);
keys found in more than 0.5% of candidate trials are generic backbones and
don't join families. Trials with only generic products are grouped by them.
"""
from __future__ import annotations

import argparse
import json
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path

from importers.contract import load_contract

RULES_VERSION = "automated-adjudicator/v4"


def decide(candidate: dict, follow_up: bool = False) -> tuple[dict | None, str]:
    """Return (label without drug_group/reviewed_at, reason) or (None, why unresolved).

    With ``follow_up``, return a follow-up record instead (see follow_up_record),
    which may also come from a trial still inside its horizon.
    """
    if candidate.get("status") != "needs_review":
        return None, f"skipped:{candidate.get('skip_reason')}"
    kind = candidate["candidate"]
    if not candidate.get("horizon_elapsed", True) and not follow_up and kind in (
            "positive", "censored"):
        return None, f"open_horizon:{kind}"
    if kind == "censored":
        if not follow_up:
            return None, "open_horizon:censored"
        names = sorted({p["name"] for p in candidate["source_record"]["products"]})
        start = candidate["draft_label"]["prediction_at"][:10]
        record = follow_up_record(candidate, None)
        record["rationale"] = (
            f"Automated: no trial of {', '.join(names[:4])} at {candidate['to_phase']} or "
            f"beyond, in any indication, registered between {start} and "
            f"{candidate['observed_until']} (whole-registry search through product aliases); "
            "follow-up continues.")
        return record, "censored"
    label, reason = _decide_complete(candidate)
    if label is None or not follow_up:
        return label, reason
    record = follow_up_record(candidate, label.get("outcome_at") if label["outcome"] else None)
    record.update({k: label[k] for k in ("rationale", "next_trial_nct", "source_url")
                   if k in label})
    return record, reason


FOLLOW_UP_FIELDS = ("nct_id", "target", "from_phase", "to_phase", "prediction_at",
                    "indication", "source_url", "horizon_years")


def follow_up_record(candidate: dict, event_at: str | None) -> dict:
    """What the hazard model needs: when follow-up began, when it stopped, and
    the event date if the programme advanced within the horizon by then."""
    draft = candidate["draft_label"]
    record = {k: draft[k] for k in FOLLOW_UP_FIELDS if k in draft}
    record.update({"observed_until": candidate["observed_until"] + "T00:00:00Z",
                   "event_at": event_at})
    return record


def _decide_complete(candidate: dict) -> tuple[dict | None, str]:
    draft = dict(candidate["draft_label"])
    kind = candidate["candidate"]
    src = candidate["source_record"]
    landmark = f"{candidate['landmark_source'].replace('_', ' ')} {draft['prediction_at'][:10]}"
    if kind == "positive":
        chosen = next(link for link in candidate["links"]
                      if link["nct_id"] == draft["next_trial_nct"])
        checks = chosen["checks"]
        failed = [name for name, ok in (
            ("weak_link_only", set(chosen["sources"]) - {"cto_weak"}),
            # A Phase 1 programme in a Phase 2/3 trial has entered Phase 2; a
            # Phase 2 programme in one may not have reached Phase 3.
            ("combined_next_phase", not checks["next_phase_is_combined"]
             or candidate["from_phase"] == "PHASE1"),
            ("not_every_component_recurs", checks["covers_every_source_product"]),
            ("no_sponsor_or_code_name_match", checks["same_sponsor"] or checks["shared_code_name"]
             or checks.get("proprietary_product", False)),
        ) if not ok]
        if failed:
            return None, "positive_rule:" + ",".join(failed)
        evidence = chosen["checks"]["indication_evidence"]
        how = ("CTO cross-encoder link" + (f" (score {chosen['score']:.2f})" if chosen["score"] else "")
               if "cto" in chosen["sources"] else "registry product match")
        draft["rationale"] = (
            f"Automated: {how} to {chosen['nct_id']} ({'+'.join(chosen['record']['phases'])}), "
            f"registered {chosen['record']['submitted']}, within three years of {landmark}. Every source "
            f"component recurs (shared: {', '.join(checks['shared_product_terms'][:6])}); "
            + ("indication not required for a healthy-volunteer Phase 1; "
               if candidate["healthy_volunteers"] else
               f"indication match (MeSH {evidence['shared_condition_mesh'][:3]}, nested "
               f"{evidence['nested_condition_mesh'][:3]}, word overlap "
               f"{evidence['condition_jaccard']}); ")
            + ("same lead sponsor." if checks["same_sponsor"] else
               "shared code name." if checks["shared_code_name"] else
               "different sponsor, but no more than five sponsors had used the product."))
        return draft, "positive"
    if kind == "negative":
        if candidate.get("cto_outcome") == "Success" and not candidate.get("advanced_after_horizon"):
            # CTO's success call is unexplained unless the programme advanced late.
            return None, "negative_rule:cto_calls_it_a_success"
        names = sorted({p["name"] for p in src["products"]})
        if candidate.get("negative_basis") == "only_other_areas":
            others = [link["nct_id"] for link in candidate["links"]][:5]
            draft["rationale"] = (
                f"Automated: {', '.join(names[:4])} reached {candidate['to_phase']} or beyond "
                f"within three years only outside this trial's therapeutic area "
                f"({', '.join(candidate['therapeutic_areas'])}): {', '.join(others)}. No "
                f"same-indication trial at the next phase was registered in the three years "
                f"after {landmark} (whole-registry search through product aliases).")
            return draft, "negative"
        late = candidate.get("advanced_after_horizon") or []
        after = (f" It advanced later, after the horizon: {', '.join(late[:3])}."
                 if late else "")
        draft["rationale"] = (
            f"Automated: no trial of {', '.join(names[:4])} at {candidate['to_phase']} or "
            f"beyond, in any indication, was registered in the three years after {landmark} "
            f"(whole-registry search through product aliases"
            + ("; CTO phase linkage also found none)." if candidate.get("cto_outcome")
               else ").") + after)
        return draft, "negative"
    return None, f"not_automatable:{kind}"


def _horizon_end(record: dict) -> str:
    from importers.candidates import horizon_end
    return horizon_end(record["prediction_at"][:10]) + "T00:00:00Z"


class _Families:
    def __init__(self):
        self.parent = {}

    def find(self, x):
        self.parent.setdefault(x, x)
        while self.parent[x] != x:
            self.parent[x] = self.parent[self.parent[x]]
            x = self.parent[x]
        return x

    def union(self, a, b):
        self.parent[self.find(a)] = self.find(b)


def assign_drug_groups(items: list[tuple[dict, dict]], key_df: Counter, n_trials: int,
                       generic_share: float = 0.005) -> None:
    """Set label["drug_group"] for (label, candidate) pairs by alias-key union-find."""
    limit = max(5, generic_share * n_trials)
    families = _Families()
    for label, candidate in items:
        families.find(f"trial:{label['nct_id']}")
        for key in candidate["product_keys"]:
            if key_df[key] <= limit:
                families.union(f"trial:{label['nct_id']}", f"key:{key}")
    members: dict[str, list[tuple[dict, dict]]] = {}
    for label, candidate in items:
        members.setdefault(families.find(f"trial:{label['nct_id']}"), []).append((label, candidate))
    for group in members.values():
        rare = Counter(k for _, c in group for k in c["product_keys"] if key_df[k] <= limit)
        if rare:
            name = "family:" + min(rare, key=lambda k: (-rare[k], k))
        else:
            generic = sorted({k for _, c in group for k in c["product_keys"]})
            name = "generic:" + "+".join(generic) if generic else f"unnamed:{group[0][0]['nct_id']}"
        for label, _ in group:
            label["drug_group"] = name


def adjudicate(cohorts: dict[str, Path], out_dir: Path, now: str | None = None,
               follow_up_as_of: str | None = None) -> dict:
    """Adjudicate candidate files together so drug families are named consistently.

    The ``followup`` cohort (an as-of run of importers/candidates.py) becomes
    follow-up records reviewed as of ``follow_up_as_of``, written to
    ``followup-records.jsonl``; every other cohort becomes contract labels.
    """
    contract = load_contract()
    now = now or datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    decided, summary, key_df, n_trials = {}, {"rules": RULES_VERSION, "reviewed_at": now}, Counter(), 0
    for cohort, path in cohorts.items():
        reasons = Counter()
        decided[cohort] = []
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                candidate = json.loads(line)
                if candidate.get("status") == "needs_review":
                    key_df.update(set(candidate["product_keys"]))
                    n_trials += 1
                follow_up = cohort == "followup"
                label, reason = decide(candidate, follow_up=follow_up)
                reasons[reason] += 1
                if label is not None:
                    label.update({"reviewer": RULES_VERSION,
                                  "reviewed_at": follow_up_as_of if follow_up else now,
                                  "adjudication": "automated",
                                  "evidence_source": "registry-index+cto-linkage"})
                    if "cto_human_label" in candidate:
                        label["cto_human_label"] = candidate["cto_human_label"]
                    slim = {"product_keys": candidate["product_keys"]}
                    decided[cohort].append((label, slim))
        summary[cohort] = {"decisions": dict(sorted(reasons.items()))}
    assign_drug_groups([item for items in decided.values() for item in items], key_df, n_trials)
    out_dir.mkdir(parents=True, exist_ok=True)
    for cohort, items in decided.items():
        if cohort == "followup":
            labels = [contract.validate_follow_up(label) for label, _ in items]
            path = out_dir / "followup-records.jsonl"
            outcome = [f"{r['from_phase']}:" + ("event" if r["event_at"] else
                       "complete" if r["observed_until"] >= _horizon_end(r) else "censored")
                       for r in labels]
        else:
            labels = [contract.validate_label(label) for label, _ in items]
            path = out_dir / f"auto-labels-{cohort}.jsonl"
            outcome = [f"{label['from_phase']}:{label['outcome']}" for label in labels]
        path.write_text("".join(json.dumps(label, allow_nan=False) + "\n" for label in labels))
        summary[cohort].update({
            "path": str(path), "labels": len(labels),
            "by_phase_outcome": dict(sorted(Counter(outcome).items())),
            "drug_groups": len({label["drug_group"] for label in labels}),
        })
    (out_dir / "auto-labels.manifest.json").write_text(json.dumps(summary, indent=2))
    print(json.dumps(summary, indent=2))
    return summary


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--cohort", action="append", metavar="NAME=CANDIDATES",
                        help="e.g. development=data/candidates-development.jsonl (repeatable)")
    parser.add_argument("--out-dir", default="data")
    parser.add_argument("--follow-up-as-of",
                        help="ISO time the followup cohort was drafted as of (its reviewed_at)")
    args = parser.parse_args(argv)
    cohorts = dict(item.split("=", 1) for item in (args.cohort or [
        "development=data/candidates-development.jsonl",
        "benchmark=data/candidates-benchmark.jsonl"]))
    if "followup" in cohorts and not args.follow_up_as_of:
        parser.error("--follow-up-as-of is required with a followup cohort")
    adjudicate({k: Path(v) for k, v in cohorts.items()}, Path(args.out_dir),
               follow_up_as_of=args.follow_up_as_of)


if __name__ == "__main__":
    main()
