"""Company-scoped registry snapshot ingestion and model serving."""
import json
import os
import re
from datetime import UTC, date, datetime, timedelta

from sqlalchemy import select

from app.ml.data import TARGET, digest, snapshot
from app.ml.prediction import load_artifact, predict
from app.ml.registry import attach_context, load_index
from app.models import RawProviderResponse
from app.models.drug import PIPELINE
from app.providers.clinicaltrials import ClinicalTrialsCatalystProvider
from app.services.clinical_programmes import (
    MODEL_PHASE,
    OUTLOOK_HORIZON_DAYS,
    programme_estimate,
    readout_estimate,
    readout_outlook,
    weigh_tree,
)


def _resource_key(company):
    # Include owner and ticker so recycled numeric IDs cannot recover another cohort.
    return "clinical_ml:" + digest([company.owner_id, company.id, company.ticker])[:48]


def latest_cohort(session, company):
    return session.execute(select(RawProviderResponse).where(
        RawProviderResponse.provider == "clinicaltrials",
        RawProviderResponse.resource_type == "clinical_ml_cohort",
        RawProviderResponse.resource_key == _resource_key(company),
    ).order_by(RawProviderResponse.id.desc()).limit(1)).scalar_one_or_none()


# Registry sponsor names often differ from the SEC issuer name ("ModernaTX, Inc." for
# Moderna, Inc.), and partners run trials under their own names, so each valued drug is
# also searched by name. Bounded so one ingest stays a few dozen requests.
MAX_DRUG_SEARCHES = 25
DRUG_SEARCH_LIMIT = 50
# Upcoming readouts on the catalyst timeline are fetched by their own trial IDs.
MAX_READOUTS = 100


def pending_readouts(company, as_of: date | None = None) -> list:
    """Registry catalysts still pending on or after as_of, soonest first."""
    as_of = as_of or date.today()
    events = [c for c in company.catalysts
              if c.source == "clinicaltrials" and c.outcome == "pending" and c.external_id
              and re.fullmatch(r"NCT\d{8}", c.external_id)
              and c.expected_date is not None and c.expected_date >= as_of]
    return sorted(events, key=lambda c: (c.expected_date, c.id or 0))


def drug_search_names(company) -> list[str]:
    """Names of the Phase 1/2 drugs the valuation models, specific enough to search by."""
    names = []
    for row in sorted(company.drug_assets, key=lambda r: r.id or 0):
        if not (row.included and row.kind == PIPELINE and row.phase in MODEL_PHASE):
            continue
        for name in [row.name, *(row.effective_values.get("aliases") or [])]:
            # A description ("investigational pandemic influenza vaccine") is not a name.
            if (isinstance(name, str) and len(re.sub(r"[^a-z0-9]", "", name.casefold())) >= 4
                    and len(name.split()) <= 3 and name.casefold() not in {n.casefold() for n in names}):
                names.append(name)
    return names[:MAX_DRUG_SEARCHES]


def ingest(session, company, config):
    provider = ClinicalTrialsCatalystProvider(
        user_agent=config["CLINICALTRIALS_USER_AGENT"],
        base_url=config["CLINICALTRIALS_BASE_URL"],
        timeout=config["CLINICALTRIALS_TIMEOUT_SECONDS"],
    )
    batch = provider.fetch_studies(sponsor=company.name,
                                   limit=config["CLINICAL_ML_MAX_STUDIES"])
    observed = datetime.now(UTC).isoformat()
    rows = [snapshot(study, observed, query=f"sponsor:{company.name}") for study in batch.studies]
    seen = {row["nct_id"] for row in rows}
    truncated = batch.truncated
    searches = [(f"intervention:{name}", provider.fetch_studies(intervention=name, limit=DRUG_SEARCH_LIMIT))
                for name in drug_search_names(company)]
    readouts = sorted({c.external_id for c in pending_readouts(company)} - seen)[:MAX_READOUTS]
    if readouts:
        searches.append(("readout", provider.fetch_studies(ids=readouts, limit=len(readouts))))
    for query, found in searches:
        truncated = truncated or found.truncated
        for study in found.studies:
            row = snapshot(study, observed, query=query)
            if row["nct_id"] not in seen:
                seen.add(row["nct_id"])
                rows.append(row)
    index_path = config.get("CLINICAL_ML_REGISTRY_INDEX", "")
    if index_path:
        # Programme history as of retrieval; without it, predictions abstain.
        index = load_index(index_path)
        rows = [attach_context(row, index, observed) for row in rows]
    payload = {"snapshots": rows, "retrieved_at": observed, "truncated": truncated,
               "query": f"sponsor:{company.name}", "drug_searches": drug_search_names(company)}
    # Each successful pull records the full cohort, including an empty result;
    # latest views must not silently fall back to stale or unrelated studies.
    session.add(RawProviderResponse(
        provider="clinicaltrials", resource_type="clinical_ml_cohort",
        resource_key=_resource_key(company), content_hash=digest(payload),
        payload=json.dumps(payload, allow_nan=False),
    ))
    session.commit()
    return {"fetched": len(rows), "truncated": truncated, "retrieved_at": observed}


# path -> (modification time, artifact). Parsing and checking the integrity hash of a
# 0.8 MB artifact on every valuation request is wasted work while the file is unchanged.
_ARTIFACTS: dict[str, tuple[int, dict | None]] = {}


def load_model(config) -> tuple[dict | None, str | None]:
    """(artifact, error): the configured model, or None with the reason it is absent."""
    path = config.get("CLINICAL_ML_MODEL_PATH", "")
    if not path:
        return None, None
    try:
        mtime = os.stat(path).st_mtime_ns
        cached = _ARTIFACTS.get(path)
        if cached is None or cached[0] != mtime:
            _ARTIFACTS[path] = cached = (mtime, load_artifact(path))
        return cached[1], None
    except (OSError, ValueError, TypeError, KeyError):
        return None, "The configured model could not be loaded or validated."


def scored_trials(payload: dict, artifact: dict | None) -> list[dict]:
    """Every ingested trial with its prediction, or the reasons it has none."""
    trials = []
    for row in payload.get("snapshots", []):
        protocol = row["study"].get("protocolSection") or {}
        arms = protocol.get("armsInterventionsModule") or {}
        drugs = [i.get("name") for i in arms.get("interventions") or []
                 if i.get("type") in {"DRUG", "BIOLOGICAL"} and i.get("name")]
        trials.append({**predict(row, artifact),
                       "title": (protocol.get("identificationModule") or {}).get("briefTitle"),
                       "interventions": drugs,
                       "conditions": (protocol.get("conditionsModule") or {}).get("conditions") or [],
                       "registry_status": (protocol.get("statusModule") or {}).get("overallStatus"),
                       "company_match": ("drug_name_search" if row.get("query", "").startswith("intervention:")
                                         else "catalyst_readout" if row.get("query") == "readout"
                                         else "unverified_sponsor_name")})
    return trials


def _cohort(session, company) -> dict:
    raw = latest_cohort(session, company)
    return json.loads(raw.payload) if raw else {}


def programmes(company, trials, artifact) -> list[dict]:
    """An estimate for each included Phase 1 or Phase 2 drug the valuation models."""
    rows = sorted((row for row in company.drug_assets
                   if row.included and row.kind == PIPELINE and row.phase in MODEL_PHASE),
                  key=lambda r: r.id or 0)
    return [programme_estimate(trials, artifact, name=row.name,
                               aliases=row.effective_values.get("aliases") or [],
                               phase=row.phase, indication=row.indication)
            for row in rows]


def tree_estimate(session, company, config, tree: dict) -> dict:
    """The model's chance that the catalyst tree's lead programme passes its phase."""
    artifact, _ = load_model(config)
    catalyst = tree.get("catalyst") or {}
    readout = catalyst.get("external_id") if catalyst.get("source") == "clinicaltrials" else None
    estimate = programme_estimate(scored_trials(_cohort(session, company), artifact), artifact,
                                  name=tree["programme"], aliases=tree.get("aliases"),
                                  phase=tree["phase"], indication=tree.get("indication"),
                                  readout_nct=readout)
    return weigh_tree(estimate, tree)


def readout_estimates(session, company, config, as_of: date | None = None) -> dict[int, dict]:
    """Model estimate for each pending registry readout, by catalyst ID.

    Point in time: a cohort retrieved after ``as_of`` was not available then, so a
    signal run for an earlier date gets no estimates.
    """
    payload = _cohort(session, company)
    retrieved = payload.get("retrieved_at")
    # A run for today uses the latest cohort: retrieval times are UTC, which is already
    # tomorrow during a US evening, so comparing dates would drop a cohort fetched today.
    if as_of is not None and as_of < date.today() and (
            retrieved is None or datetime.fromisoformat(retrieved).date() > as_of):
        payload = {}
    artifact, _ = load_model(config)
    trials = {t["nct_id"]: t for t in scored_trials(payload, artifact)}
    return {c.id: {**readout_estimate(trials.get(c.external_id), artifact, c.trial_phase), "nct_id": c.external_id}
            for c in pending_readouts(company, as_of)}


def outlook_for_signal(session, company, config, as_of: date, valuation: dict | None) -> dict | None:
    """The value-weighted model view of readouts due within a year of as_of, if any."""
    horizon = as_of + timedelta(days=OUTLOOK_HORIZON_DAYS)
    estimates = readout_estimates(session, company, config, as_of)
    readouts = [{"drug_program": c.drug_program, "nct_id": c.external_id,
                 "expected_date": c.expected_date.isoformat(), "estimate": estimates[c.id]}
                for c in pending_readouts(company, as_of)
                if c.expected_date <= horizon and estimates[c.id]["status"] == "available"]
    # Unvalued drugs carry no weight of their own, but still group a drug's readouts
    # under one name ("14C-VX-407" with "VX-407").
    assets = [{"name": a["name"], "rnpv": a.get("rnpv"),
               "aliases": ((a.get("provenance") or {}).get("values") or {}).get("aliases") or []}
              for a in [*((valuation or {}).get("assets") or []), *((valuation or {}).get("unvalued") or [])]]
    return readout_outlook(readouts, assets)


def view(session, company, config):
    payload = _cohort(session, company)
    artifact, model_error = load_model(config)
    trials = scored_trials(payload, artifact)
    return {"ticker": company.ticker, "target": TARGET,
            "model_status": artifact["status"] if artifact else "not_configured",
            "model_error": model_error, "model_id": artifact["model_id"] if artifact else None,
            "evaluation": artifact["evaluation"] if artifact else None,
            "retrieved_at": payload.get("retrieved_at"),
            "truncated": payload.get("truncated", False), "trials": trials,
            "programmes": programmes(company, trials, artifact),
            "limitations": [
                "Scores estimate same-indication Phase 1→2 or Phase 2→3 advancement, not endpoint success or drug approval.",
                "The percentage is a calibrated advancement estimate; model reliability is shown separately.",
                "Trials come from a sponsor-name search plus a search for each valued Phase 1/2 drug's name; "
                "both need verification, and comparators may appear in drug names.",
                "A drug's estimate averages its scored trials at its current phase, preferring the trial behind "
                "its next readout, then trials whose conditions share words with the filing's indication.",
                "Drug estimates shift the published pass rate by the model's comparison with the average trial "
                "at that phase, at most two-fold in odds; they do not replace it.",
                "The model learned from completed trials. For trials still running it reads planned enrolment "
                "and estimated dates.",
            ] + (artifact["limitations"] if artifact else [
                "No validated outcome dataset or trained model is bundled. Predictions remain unavailable."]),
            "ingestion_enabled": config.get("CATALYST_PROVIDER") == "clinicaltrials"}
