"""Shared training/serving allowlist. No outcomes, dates, IDs or free-text results.

Context features come from the snapshot row's ``context`` block: programme and
sponsor history registered strictly before the snapshot's date (registry.py).
"""
import math
from datetime import date

from .registry import context_features

FEATURE_VERSION = "trial_design_text_context_v4"


def phase(study: dict) -> str:
    return "+".join(sorted((study.get("protocolSection", {}).get("designModule") or {})
                           .get("phases") or [])) or "UNKNOWN"


def _count(value) -> float:
    return math.log1p(len(value or []))


def _years(start: str | None, end: str | None) -> float | None:
    def parse(value):
        if not isinstance(value, str) or not value[:4].isdigit():
            return None
        try:
            return date.fromisoformat(value if len(value) == 10 else value[:7] + "-01")
        except ValueError:
            return None
    a, b = parse(start), parse(end)
    return (b - a).days / 365.25 if a and b and b >= a else None


def features(study: dict) -> dict:
    """Design facts registered for the trial. Enrollment, sites and dates are as
    registered at the snapshot: actual at completion, anticipated while active.

    Oversight fields (FDA-regulated drug, data monitoring committee) are left
    out: the registry added them in 2017, so they mark when a trial was
    registered rather than how it was designed, and shift predictions by era.
    """
    protocol = study.get("protocolSection") or {}
    design = protocol.get("designModule") or {}
    info = design.get("designInfo") or {}
    arms = protocol.get("armsInterventionsModule") or {}
    outcomes = protocol.get("outcomesModule") or {}
    sponsors = protocol.get("sponsorCollaboratorsModule") or {}
    sponsor = sponsors.get("leadSponsor") or {}
    status = protocol.get("statusModule") or {}
    eligibility = protocol.get("eligibilityModule") or {}
    locations = (protocol.get("contactsLocationsModule") or {}).get("locations") or []
    enrollment = design.get("enrollmentInfo") or {}
    count = enrollment.get("count")
    known = type(count) in (int, float) and math.isfinite(count) and 0 < count <= 10_000_000
    duration = _years((status.get("startDateStruct") or {}).get("date"),
                      (status.get("primaryCompletionDateStruct") or {}).get("date"))
    countries = {loc.get("country") for loc in locations if loc.get("country")}
    ages = set(eligibility.get("stdAges") or [])
    arm_types = {a.get("type") for a in arms.get("armGroups") or []}
    interventions = arms.get("interventions") or []
    types = {i.get("type") for i in interventions}
    collaborators = sponsors.get("collaborators") or []
    result = {
        "phase": phase(study),
        "allocation": info.get("allocation") or "UNKNOWN",
        "intervention_model": info.get("interventionModel") or "UNKNOWN",
        "masking": (info.get("maskingInfo") or {}).get("masking") or "UNKNOWN",
        "primary_purpose": info.get("primaryPurpose") or "UNKNOWN",
        "sponsor_class": sponsor.get("class") or "UNKNOWN",
        "enrollment_log": math.log1p(count) if known else 0.0,
        "enrollment_missing": float(not known),
        "duration_years_log": math.log1p(min(duration, 30.0)) if duration is not None else 0.0,
        "duration_missing": float(duration is None),
        "arm_count": float(len(arms.get("armGroups") or [])),
        "arms_missing": float(not arms.get("armGroups")),
        "primary_endpoint_count": float(len(outcomes.get("primaryOutcomes") or [])),
        "secondary_endpoint_count_log": _count(outcomes.get("secondaryOutcomes")),
        "condition_count_log": _count((protocol.get("conditionsModule") or {}).get("conditions")),
        "product_count_log": _count([i for i in interventions
                                     if i.get("type") in {"DRUG", "BIOLOGICAL"}]),
        "site_count_log": _count(locations),
        "sites_missing": float(not locations),
        "country_count_log": math.log1p(len(countries)),
        "site_in_united_states": float("United States" in countries),
        "site_in_china": float("China" in countries),
        "collaborator_count_log": _count(collaborators),
        "collaborator_industry": float(any(c.get("class") == "INDUSTRY" for c in collaborators)),
        "healthy_volunteers": float(eligibility.get("healthyVolunteers") is True),
        "ages_child": float("CHILD" in ages),
        "ages_older_adult": float("OLDER_ADULT" in ages),
        "posted_results_available": float(bool(study.get("resultsSection"))),
    }
    result.update({f"intervention_{t.lower()}": float(t in types)
                   for t in ("DRUG", "BIOLOGICAL", "DEVICE", "PROCEDURE", "RADIATION",
                             "BEHAVIORAL")})
    result.update({f"arm_{t.lower()}": float(t in arm_types)
                   for t in ("PLACEBO_COMPARATOR", "ACTIVE_COMPARATOR", "NO_INTERVENTION",
                             "SHAM_COMPARATOR")})
    return result


def expanded_features(study: dict, context: dict | None = None) -> dict[str, float]:
    out = {f"{key}={value}" if isinstance(value, str) else key:
           1.0 if isinstance(value, str) else value for key, value in features(study).items()}
    out.update(context_features(context))
    return out


def row_features(row: dict) -> dict[str, float]:
    """Features for a snapshot row: the study plus its point-in-time context."""
    return expanded_features(row["study"], row.get("context"))
