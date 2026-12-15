"""Draft transition candidates for every eligible trial in the local registry index.

The universe is every standalone Phase 1 or Phase 2 interventional
drug/biological trial with an actual primary completion date, or failing that
an actual overall completion date. That date is the prediction landmark.

For each trial, later-phase trials of the same product come from two sources:

* the registry index itself, matching products through the alias groups in
  ``backend/app/ml/registry.py``, so no network calls are needed; and
* CTO's cross-encoder phase linkage, where CTO covers the trial.

Each link is checked: same product (every component), same indication (MeSH,
nested MeSH, or word overlap; any indication for Phase 1 trials in healthy
volunteers), exactly the next phase, registered after the landmark and within
the horizon, and same sponsor. The candidate is drafted as positive, negative
or ambiguous; ``labels/adjudicate.py`` decides what becomes a label.

The target has a fixed horizon: did the programme register its next-phase
trial within ``HORIZON`` (three years) of the landmark? Without one, how long a
trial has been followed decides its label (recent trials can only be positive,
old ones had decades to advance), and prevalence drifts with calendar time.
So every candidate needs the full horizon behind it, and links registered
after it count as advancing late, which is a negative within the horizon.

Trials first registered after their landmark are skipped: retrospective
registration is mostly of programmes that continued, so those trials are
biased towards success, and no snapshot of them existed at the landmark.
"""
from __future__ import annotations

import argparse
import json
import random
import re
import sys
from collections import Counter
from contextlib import ExitStack
from datetime import UTC, datetime, timedelta
from pathlib import Path

from .contract import load_module
from .cto import benchmark_cohort, linkage_rows

TRANSITIONS = {"PHASE1": "PHASE2", "PHASE2": "PHASE3"}
HORIZON = timedelta(days=365 * 3)
HORIZON_YEARS = 3
MAX_LINKS = 12


def _iso(day: str | None) -> str | None:
    return f"{day}T00:00:00Z" if day else None


CODE_NAME = re.compile(r"^[a-z]{1,6}-?\d{2,}[a-z0-9-]*$")
ATC = re.compile(r"^[a-z]\d{2}[a-z]{2}\d{2}$")
MAX_CODE_SPONSORS = 5


def code_names(tokens: set[str]) -> set[str]:
    """Development code names (JNJ-53718678, OPA-15406, PEP005), not ATC codes."""
    return {t for t in tokens if CODE_NAME.match(t) and not ATC.match(t)}


def horizon_end(landmark: str) -> str:
    """First day after the horizon: a link counts if registered strictly before it."""
    return (datetime.fromisoformat(landmark) + HORIZON).date().isoformat()


def check_link(index, registry, src: dict, nxt: dict, to_phase: str, landmark: str,
               any_indication: bool) -> dict:
    src_components = index.component_keys(src)
    nxt_keys = index.product_keys(nxt)
    shared = set().union(*src_components) & nxt_keys if src_components else set()
    raw_shared = ({t for p in src["products"] for n in [p["name"], *p["other_names"]]
                   for t in registry.name_tokens(n)}
                  & {t for p in nxt["products"] for n in [p["name"], *p["other_names"]]
                     for t in registry.name_tokens(n)})
    indication = index.same_indication(src, nxt)
    proprietary = bool(shared) and index.sponsor_count(
        shared, before=nxt.get("submitted") or landmark,
        stop_after=MAX_CODE_SPONSORS) <= MAX_CODE_SPONSORS
    checks = {
        "same_product": bool(shared),
        "covers_every_source_product": bool(src_components) and all(c & nxt_keys for c in src_components),
        "shared_product_terms": sorted(raw_shared | {k for k in shared if not k.startswith("mesh:")})[:12],
        # A code name both trials list, while few sponsors use the product: the
        # old code name of an established generic says nothing about a programme.
        "shared_code_name": bool(code_names(raw_shared)) and proprietary,
        # A product few sponsors had used is one programme even when the next
        # trial's sponsor differs (a licensing deal, an NCI-run Phase 2).
        "proprietary_product": proprietary,
        "same_indication": indication["same_indication"] or any_indication,
        "indication_evidence": indication,
        "next_phase_matches": to_phase in nxt["phases"],
        "next_phase_is_combined": len(nxt["phases"]) > 1,
        "after_landmark": bool(nxt.get("submitted") and nxt["submitted"] > landmark),
        "within_horizon": bool(nxt.get("submitted") and nxt["submitted"] < horizon_end(landmark)),
        "same_sponsor": bool(src.get("sponsor") and src["sponsor"] == nxt.get("sponsor")),
    }
    checks["all_required_pass"] = all(checks[k] for k in (
        "same_product", "covers_every_source_product", "same_indication",
        "next_phase_matches", "after_landmark", "within_horizon"))
    return checks


def _already_beyond(index, registry, rec, components, keys, day, to_rank, healthy) -> bool:
    """Any earlier trial with every source component at the next phase or later,
    in the same indication (any indication for a healthy-volunteer Phase 1)."""
    for other in index.trials_of(keys, before=day):
        if other["nct"] == rec["nct"]:
            continue
        if max((registry.PHASE_RANK.get(p, 0) for p in other["phases"]), default=0) < to_rank:
            continue
        other_keys = index.product_keys(other)
        if all(c & other_keys for c in components) and (
                healthy or index.same_indication(rec, other)["same_indication"]):
            return True
    return False


def build_candidate(rec: dict, index, registry, cto: dict | None, now: datetime) -> dict | None:
    phases = rec["phases"]
    if rec.get("type") != "INTERVENTIONAL" or len(phases) != 1 or phases[0] not in TRANSITIONS:
        return None
    if not rec["products"]:
        return None
    from_phase, to_phase = phases[0], TRANSITIONS[phases[0]]
    base = {"nct_id": rec["nct"], "from_phase": from_phase, "to_phase": to_phase,
            "source_record": _brief(rec), "cto_outcome": cto["cto_outcome"] if cto else None,
            "source_url": f"https://clinicaltrials.gov/study/{rec['nct']}"}
    day, which = registry.landmark(rec)
    if day is None:
        return {**base, "status": "skipped", "skip_reason": "no_actual_completion"}
    if not rec.get("submitted") or rec["submitted"] > day:
        return {**base, "status": "skipped", "skip_reason": "registered_after_landmark"}
    today = now.date().isoformat()
    if day >= today:
        return {**base, "status": "skipped", "skip_reason": "not_completed_by_as_of"}
    end = horizon_end(day)
    # Followed until the horizon closes or until ``now``, whichever is first. A
    # trial still inside its horizon is censored: a positive is already certain,
    # a negative is not yet, so only the hazard model may use it.
    elapsed = end <= today
    observed_until = end if elapsed else today
    healthy = from_phase == "PHASE1" and registry.healthy_only(rec["conditions"])
    to_rank = registry.PHASE_RANK[to_phase]
    components = index.component_keys(rec)
    keys = index.product_keys(rec)
    if not components:
        # Only comparators or generic words: nothing to search the registry for.
        return {**base, "status": "skipped", "skip_reason": "no_named_product"}
    if all(components) and _already_beyond(index, registry, rec, components, keys, day,
                                           to_rank, healthy):
        # A Phase 1 interaction study of a drug already in Phase 3 is not the
        # programme's frontier: whether it "advances" is meaningless.
        return {**base, "status": "skipped", "skip_reason": "programme_already_beyond"}

    links: dict[str, dict] = {}
    for source, items in (("cto", (cto or {}).get("links", [])),
                          ("cto_weak", (cto or {}).get("weak_links", []))):
        for item in items:
            if item["nct_id"] in index.records and item["nct_id"] != rec["nct"]:
                links.setdefault(item["nct_id"], {"nct_id": item["nct_id"], "sources": [],
                                                  "score": item["score"]})["sources"].append(source)
    for other in index.trials_of(keys, after=day):
        rank = max((registry.PHASE_RANK.get(p, 0) for p in other["phases"]), default=0)
        if other["nct"] != rec["nct"] and rank >= to_rank:
            links.setdefault(other["nct"], {"nct_id": other["nct"], "sources": [],
                                            "score": None})["sources"].append("index")
    checked = []
    for link in links.values():
        nxt = index.records[link["nct_id"]]
        checked.append({**link, "record": nxt,
                        "checks": check_link(index, registry, rec, nxt, to_phase, day, healthy)})
    order = {"cto": 0, "index": 1, "cto_weak": 2}
    checked.sort(key=lambda c: (not c["checks"]["all_required_pass"],
                                min(order[s] for s in c["sources"]),
                                -(c["score"] or 0), c["record"].get("submitted") or ""))

    draft = {"nct_id": rec["nct"], "target": "next_phase_transition", "from_phase": from_phase,
             "to_phase": to_phase, "prediction_at": _iso(day), "source_url": base["source_url"],
             "indication": ("any (healthy-volunteer Phase 1)" if healthy
                            else "; ".join(rec["conditions"][:3]) or "unspecified")}
    best = checked[0] if checked and checked[0]["checks"]["all_required_pass"] else None
    beyond = [c for c in checked if c["checks"]["same_product"] and c["checks"]["after_landmark"]
              and c["checks"]["within_horizon"]
              and max((registry.PHASE_RANK.get(p, 0) for p in c["record"]["phases"]),
                      default=0) >= to_rank]
    # Later trials only in other therapeutic areas: the product moved on, this
    # indication's programme did not. Same-area cases stay for a reviewer.
    areas = set(registry.therapeutic_areas(rec))
    # CTO links registered after the horizon say nothing about advancing within
    # it; one the index can't date still blocks a negative.
    strong_cto = {item["nct_id"] for item in (cto or {}).get("links", [])
                  if item["nct_id"] not in index.records
                  or (index.records[item["nct_id"]].get("submitted") or "") < end}
    elsewhere_only = bool(
        beyond and areas and not healthy
        and strong_cto <= {c["nct_id"] for c in beyond}
        and all(not c["checks"]["same_indication"]
                and not areas & set(registry.therapeutic_areas(c["record"])) for c in beyond))
    # Same programme, but registered after the horizon: a negative within it.
    late = [c["nct_id"] for c in checked
            if not c["checks"]["within_horizon"]
            and all(v for k, v in c["checks"].items()
                    if k in ("same_product", "covers_every_source_product", "same_indication",
                             "next_phase_matches", "after_landmark"))]
    checked = checked[:MAX_LINKS]
    resolvable = all(components)
    negative_basis = None
    draft["horizon_years"] = HORIZON_YEARS
    if best:
        nxt = best["record"]
        # Every label becomes known when its horizon closes, whatever the
        # outcome, so a temporal split never sees positives earlier than negatives.
        draft.update({"outcome": 1, "next_trial_nct": nxt["nct"],
                      "outcome_at": _iso(nxt["submitted"]),
                      "known_at": _iso(max(end, nxt.get("posted") or nxt["submitted"])),
                      "source_url": f"https://clinicaltrials.gov/study/{nxt['nct']}"})
        kind = "positive"
    elif resolvable and ((not beyond and not strong_cto) or elsewhere_only):
        negative_basis = "only_other_areas" if beyond else "none_within_horizon"
        if elapsed:
            draft.update({"outcome": 0, "negative_reason": "reviewed_no_transition",
                          "outcome_at": _iso(end), "known_at": _iso(end)})
            kind = "negative"
        else:
            kind = "censored"
    else:
        kind = "ambiguous"
    links_out = [{**c, "record": _brief(c["record"])} for c in checked]
    return {**base, "status": "needs_review", "candidate": kind, "landmark_source": which,
            "horizon_elapsed": elapsed, "observed_until": observed_until,
            "healthy_volunteers": healthy, "product_keys": sorted(keys),
            "resolvable_products": resolvable, "negative_basis": negative_basis,
            "advanced_after_horizon": late[:5],
            "therapeutic_areas": sorted(areas), "links": links_out, "draft_label": draft}


BRIEF_FIELDS = ("nct", "phases", "status", "submitted", "posted", "sponsor", "products",
                "conditions")


def _brief(rec: dict) -> dict:
    """What a reviewer reads about a linked trial; the index holds the rest."""
    return {k: rec.get(k) for k in BRIEF_FIELDS}


def as_of_view(registry, index, cto: dict, day: str):
    """The registry and CTO linkage as they could be known on ``day``.

    Only trials registered by then are visible (aliases are rebuilt from them),
    CTO links to trials registered later are dropped, and CTO's outcome call,
    made years later, is withheld. Current records still carry later edits.
    """
    visible = registry.RegistryIndex(
        [r for r in index.records.values() if r.get("submitted") and r["submitted"] <= day],
        index.built_at)

    def known(link):
        rec = index.records.get(link["nct_id"])
        return rec is None or (rec.get("submitted") or "") <= day
    view = {nct: {**row, "cto_outcome": None,
                  "links": [x for x in row["links"] if known(x)],
                  "weak_links": [x for x in row["weak_links"] if known(x)]}
            for nct, row in cto.items()}
    return visible, view


def build(index_path: Path, linkage: Path, human_labels: Path, out_dir: Path, *,
          limit: int = 0, seed: int = 17, now: datetime | None = None,
          as_of: str | None = None) -> dict:
    """Candidates for every trial; with ``as_of`` (YYYY-MM-DD), as known on that day.

    An ``as_of`` run writes one ``followup`` cohort (benchmark trials left out)
    for the hazard model's point-in-time training pool.
    """
    registry = load_module("registry")
    index = registry.RegistryIndex.load(index_path)
    cto = {r["nct_id"]: r for r in linkage_rows(linkage)} if linkage.exists() else {}
    bench = benchmark_cohort(human_labels) if human_labels.exists() else {}
    if as_of:
        now = datetime.fromisoformat(as_of[:10]).replace(tzinfo=UTC)
        index, cto = as_of_view(registry, index, cto, as_of[:10])
    now = now or datetime.now(UTC)
    universe = sorted(index.records)
    if limit:
        rng = random.Random(seed)
        keep = set(rng.sample([n for n in universe if n not in bench], limit)) | set(bench)
        universe = [n for n in universe if n in keep]
    summary = {"generated_at": now.isoformat(), "index_built_at": index.built_at,
               "as_of": as_of, "visible_trials": len(index.records),
               "cto_rows": len(cto), "sampling": "all" if not limit else f"uniform:{limit}:{seed}"}
    counts = {c: Counter() for c in (("followup",) if as_of else ("development", "benchmark"))}
    with ExitStack() as stack:
        outputs = {c: stack.enter_context(open(out_dir / f"candidates-{c}.jsonl", "w",
                                               encoding="utf-8")) for c in counts}
        for i, nct in enumerate(universe):
            cand = build_candidate(index.records[nct], index, registry, cto.get(nct), now)
            if cand is None or (as_of and nct in bench):
                continue
            cohort = "followup" if as_of else "benchmark" if nct in bench else "development"
            if cohort == "benchmark":
                cand["cto_human_label"] = bench[nct]
            outputs[cohort].write(json.dumps(cand, separators=(",", ":")) + "\n")
            counts[cohort][cand.get("candidate") or f"skipped:{cand['skip_reason']}"] += 1
            if i % 20000 == 0:
                print(f"candidates: {i}/{len(universe)} trials scanned", file=sys.stderr, flush=True)
    summary.update({c: dict(sorted(n.items())) for c, n in counts.items()})
    name = "candidates-followup.manifest.json" if as_of else "candidates.manifest.json"
    (out_dir / name).write_text(json.dumps(summary, indent=2))
    print(json.dumps(summary, indent=2))
    return summary


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--index", default="data/registry-index.jsonl.gz")
    parser.add_argument("--linkage", default="data/external/cto/linkage.csv")
    parser.add_argument("--human-labels", default="data/external/cto/human_labels_2020_2024.csv")
    parser.add_argument("--out-dir", default="data")
    parser.add_argument("--limit", type=int, default=0,
                        help="Uniform random sample of development trials (0 = all)")
    parser.add_argument("--seed", type=int, default=17)
    parser.add_argument("--as-of", help="YYYY-MM-DD: draft the follow-up cohort as known that day")
    args = parser.parse_args(argv)
    build(Path(args.index), Path(args.linkage), Path(args.human_labels), Path(args.out_dir),
          limit=args.limit, seed=args.seed, as_of=args.as_of)


if __name__ == "__main__":
    main()
