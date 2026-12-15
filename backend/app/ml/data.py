"""Auditable registry snapshots and strict, point-in-time outcome joins."""
import hashlib
import json
import re
from collections import Counter
from datetime import UTC, datetime
from urllib.parse import urlparse

TARGET = "next_phase_transition"
SNAPSHOT_VERSION = 1
TRANSITIONS = {"PHASE1": "PHASE2", "PHASE2": "PHASE3"}
ACTIVE = {"NOT_YET_RECRUITING", "RECRUITING", "ENROLLING_BY_INVITATION",
          "ACTIVE_NOT_RECRUITING", "COMPLETED"}


def timestamp(value: str) -> datetime:
    if not isinstance(value, str):
        raise ValueError("Timestamps must be ISO-8601 strings with a timezone.")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError("Invalid ISO-8601 timestamp.") from exc
    if parsed.tzinfo is None:
        raise ValueError("Timestamps must include a timezone, e.g. 2024-01-01T00:00:00Z.")
    return parsed.astimezone(UTC)


def digest(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, allow_nan=False).encode()).hexdigest()


def results_posted_at(study: dict) -> datetime | None:
    value = ((study.get("protocolSection") or {}).get("statusModule") or {}).get(
        "resultsFirstPostDateStruct", {}).get("date")
    if not value:
        return None
    return timestamp((value if len(value) == 10 else value + "-01") + "T00:00:00Z")


def snapshot(study: dict, retrieved_at: str, *, query: str = "",
             effective_at: str | None = None) -> dict:
    """Retrieval time is evidence availability; never backdate to a registry event.

    ``effective_at`` marks a *reconstructed* snapshot: a record retrieved later,
    with later-posted results removed, standing in for the record as of an
    earlier date. ``retrieved_at`` stays the true retrieval time; the stand-in
    date is carried separately so it can never be mistaken for observed history.
    """
    timestamp(retrieved_at)
    nct = study.get("protocolSection", {}).get("identificationModule", {}).get("nctId", "")
    if not isinstance(nct, str) or not re.fullmatch(r"NCT\d{8}", nct):
        raise ValueError("A snapshot requires a valid NCT identifier.")
    row = {"schema_version": SNAPSHOT_VERSION, "nct_id": nct,
           "retrieved_at": retrieved_at, "source": "clinicaltrials.gov",
           "source_url": f"https://clinicaltrials.gov/study/{nct}",
           "query": query, "content_hash": digest(study), "study": study,
           "provenance": "observed"}
    if effective_at is not None:
        if not timestamp(effective_at) < timestamp(retrieved_at):
            raise ValueError("A reconstructed snapshot must stand in for an earlier date.")
        posted = results_posted_at(study)
        if study.get("resultsSection") and (posted is None or posted > timestamp(effective_at)):
            raise ValueError("A reconstructed snapshot cannot contain results posted later.")
        row.update({"provenance": "reconstructed", "effective_at": effective_at})
    return row


def validate_snapshot(row: dict) -> dict:
    expected = snapshot(row["study"], row["retrieved_at"], effective_at=row.get("effective_at"))
    if any(row.get(key, default) != expected[key] for key, default in (
        ("schema_version", None), ("nct_id", None), ("source", None), ("source_url", None),
        ("content_hash", None), ("provenance", "observed")
    )):
        raise ValueError("Snapshot identity, source, schema or content hash is invalid.")
    if timestamp(row["retrieved_at"]) > datetime.now(UTC):
        raise ValueError("Snapshot retrieval time cannot be in the future.")
    return row


def available_at(row: dict, allow_reconstructed: bool) -> datetime | None:
    """When a snapshot's content counts as known for a point-in-time join."""
    if row.get("provenance", "observed") == "observed":
        return timestamp(row["retrieved_at"])
    return timestamp(row["effective_at"]) if allow_reconstructed else None


def eligibility(study: dict) -> list[str]:
    protocol = study.get("protocolSection") or {}
    design = protocol.get("designModule") or {}
    status = protocol.get("statusModule") or {}
    interventions = (protocol.get("armsInterventionsModule") or {}).get("interventions") or []
    reasons = []
    if design.get("studyType") != "INTERVENTIONAL":
        reasons.append("Only interventional trials are supported.")
    if not any(i.get("type") in {"DRUG", "BIOLOGICAL"} for i in interventions):
        reasons.append("No drug or biological intervention is registered.")
    phases = design.get("phases") or []
    if len(phases) != 1 or phases[0] not in TRANSITIONS:
        reasons.append("The model covers standalone Phase 1 and Phase 2 drug trials.")
    if status.get("overallStatus") not in ACTIVE:
        reasons.append("This trial is not active or completed at the snapshot date.")
    if not (protocol.get("descriptionModule") or {}).get("briefSummary") and not (
        protocol.get("descriptionModule") or {}).get("detailedDescription"):
        reasons.append("Pre-outcome trial description is missing.")
    return reasons


def validate_label(label: dict) -> dict:
    """A reviewed program/indication transition, not a trial registry status."""
    if label.get("target") != TARGET:
        raise ValueError(f"Label target must be {TARGET}.")
    if type(label.get("outcome")) is not int or label["outcome"] not in (0, 1):
        raise ValueError("Outcome must be integer 0 or 1; ambiguous outcomes stay unlabeled.")
    if not re.fullmatch(r"NCT\d{8}", str(label.get("nct_id", ""))):
        raise ValueError("Label requires a valid NCT identifier.")
    if label.get("from_phase") not in TRANSITIONS or label.get("to_phase") != TRANSITIONS.get(
        label.get("from_phase")
    ):
        raise ValueError("Only PHASE1→PHASE2 and PHASE2→PHASE3 labels are supported.")
    for key in ("drug_group", "indication", "reviewer", "rationale", "source_url"):
        if not isinstance(label.get(key), str) or not label[key].strip():
            raise ValueError(f"Label requires {key}.")
    if label["outcome"] == 1:
        next_id = label.get("next_trial_nct")
        if not isinstance(next_id, str) or not re.fullmatch(r"NCT\d{8}", next_id):
            raise ValueError("A positive transition needs the next-phase NCT ID.")
        if next_id == label["nct_id"]:
            raise ValueError("A next-phase trial needs a distinct NCT ID.")
    elif label.get("negative_reason") not in {"documented_discontinuation", "reviewed_no_transition"}:
        raise ValueError("A negative transition needs an adjudicated negative_reason.")
    source = urlparse(label["source_url"])
    if source.scheme not in ("https", "http") or not source.netloc:
        raise ValueError("Label source must be an HTTP(S) evidence URL.")
    prediction, event, known, reviewed = [timestamp(label.get(k)) for k in (
        "prediction_at", "outcome_at", "known_at", "reviewed_at")]
    if not prediction < event <= known <= reviewed:
        raise ValueError("Require prediction_at < outcome_at <= known_at <= reviewed_at.")
    if label["outcome"] == 0 and label["negative_reason"] == "reviewed_no_transition":
        from datetime import timedelta
        if event < prediction + timedelta(days=365 * 3):
            raise ValueError("No-transition labels require at least three years of follow-up.")
    return {**label, "drug_group": label["drug_group"].strip().casefold()}


DEFAULT_HORIZON_YEARS = 3


def horizon_days(record: dict) -> int:
    """The outcome window in days; labels without ``horizon_years`` use three years."""
    return 365 * int(record.get("horizon_years") or DEFAULT_HORIZON_YEARS)


def validate_follow_up(record: dict) -> dict:
    """A trial followed from ``prediction_at`` to ``observed_until``, as reviewed then.

    ``event_at`` is the next-phase registration if the programme advanced within
    the horizon by ``observed_until``, else null. Unlike a label, a record may
    stop before the horizon closes (censored): the hazard model uses the
    stretch that was observed and nothing after it.
    """
    from datetime import timedelta
    if record.get("target") != TARGET:
        raise ValueError(f"Follow-up target must be {TARGET}.")
    if not re.fullmatch(r"NCT\d{8}", str(record.get("nct_id", ""))):
        raise ValueError("Follow-up requires a valid NCT identifier.")
    if record.get("from_phase") not in TRANSITIONS or record.get("to_phase") != TRANSITIONS.get(
        record.get("from_phase")
    ):
        raise ValueError("Only PHASE1→PHASE2 and PHASE2→PHASE3 follow-up is supported.")
    horizon = record.get("horizon_years")
    if type(horizon) is not int or not 1 <= horizon <= 10:
        raise ValueError("Follow-up requires an integer horizon_years.")
    for key in ("drug_group", "reviewer", "rationale"):
        if not isinstance(record.get(key), str) or not record[key].strip():
            raise ValueError(f"Follow-up requires {key}.")
    start, until, reviewed = [timestamp(record.get(k)) for k in (
        "prediction_at", "observed_until", "reviewed_at")]
    if not start < until <= reviewed:
        raise ValueError("Require prediction_at < observed_until <= reviewed_at.")
    if until > start + timedelta(days=horizon_days(record)):
        raise ValueError("observed_until cannot pass the horizon.")
    if record.get("event_at") is not None:
        event = timestamp(record["event_at"])
        if not start < event <= until:
            raise ValueError("Require prediction_at < event_at <= observed_until.")
        if not re.fullmatch(r"NCT\d{8}", str(record.get("next_trial_nct", ""))):
            raise ValueError("An event needs the next-phase NCT ID.")
    return {**record, "drug_group": record["drug_group"].strip().casefold()}


def build_dataset(snapshots: list[dict], labels: list[dict], as_of: str, *,
                  allow_reconstructed: bool = False, validate=validate_label):
    """One trial per dataset. Earliest known eligible data is not invented from latest data.

    Observed snapshots always win; a reconstructed one is used only when allowed
    and no observed snapshot precedes the prediction date.
    """
    cutoff = timestamp(as_of)
    by_nct = {}
    versions = {}
    for row in snapshots:
        validate_snapshot(row)
        key = (row["nct_id"], timestamp(row["retrieved_at"]))
        if key in versions and versions[key] != row["content_hash"]:
            raise ValueError("Conflicting snapshot versions share the same retrieval time.")
        versions[key] = row["content_hash"]
        by_nct.setdefault(row["nct_id"], []).append(row)
    rows, excluded, seen = [], Counter(), set()
    for item in labels:
        label = validate(item)
        nct = label["nct_id"]
        if nct in seen:
            raise ValueError(f"Duplicate labels for {nct}; adjudicate to one outcome first.")
        seen.add(nct)
        if timestamp(label["reviewed_at"]) > cutoff:
            excluded["label_not_available_as_of"] += 1
            continue
        prediction = timestamp(label["prediction_at"])
        timed = [(available_at(s, allow_reconstructed), s) for s in by_nct.get(nct, [])]
        timed = [(when, s) for when, s in timed if when is not None and when <= prediction]
        observed = [(when, s) for when, s in timed if s.get("provenance", "observed") == "observed"]
        if not timed:
            excluded["no_snapshot_before_prediction"] += 1
            continue
        selected = max(observed or timed, key=lambda pair: pair[0])[1]
        if eligibility(selected["study"]):
            excluded["ineligible_snapshot"] += 1
            continue
        phase = (selected["study"].get("protocolSection", {}).get("designModule") or {}).get(
            "phases") or []
        if phase != [label["from_phase"]]:
            excluded["phase_mismatch"] += 1
            continue
        rows.append({"label": label, "snapshot": selected})
    return sorted(rows, key=lambda r: (timestamp(r["label"]["prediction_at"]),
                                      r["label"]["nct_id"])), dict(excluded)
