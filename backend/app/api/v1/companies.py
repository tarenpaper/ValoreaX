"""Company endpoints: list, ingest, detail, dashboard summary, refresh, sidebar arrangement."""
from __future__ import annotations

from flask import Blueprint, current_app, g, jsonify, request
from sqlalchemy import or_, select

from app.api.errors import ApiError
from app.api.schemas import IngestRequestSchema
from app.api.v1.helpers import get_company_or_404, get_json_body
from app.extensions import db
from app.models import Company
from app.models.serializers import company_to_dict, metric_to_dict
from app.providers import sample_tickers
from app.providers.base import CompanyNotFound, ProviderError
from app.services import PRIMARY_CONCEPTS, ingest_company, sidebar
from app.services.cache_service import CacheService
from app.services.derivations import annual_metrics_by_year, biotech_profile, latest_annual_metrics

bp = Blueprint("companies", __name__)


@bp.get("")
def list_companies():
    q = (request.args.get("query") or "").strip()
    if q:
        like = f"%{q}%"
        stmt = (select(Company).where(Company.owner_id == g.user_id, Company.archived.is_(False),
                                      or_(Company.ticker.ilike(like), Company.name.ilike(like)))
                .order_by(Company.ticker))
        companies = db.session.execute(stmt).scalars().all()
    else:
        # The sidebar: pinned first, then the saved order. Removed companies are hidden.
        companies = sidebar.sidebar_companies(db.session, g.user_id)

    provider = current_app.config.get("SEC_PROVIDER", "mock")
    suggestions = sample_tickers()
    if suggestions:
        ingested = set(db.session.execute(
            select(Company.ticker).where(Company.owner_id == g.user_id, Company.archived.is_(False))).scalars())
        suggestions = [t for t in suggestions if t not in ingested]
    # List payloads skip relationship counts: `len(c.filings)` lazy-loads four
    # collections per row. Detail/ingest still include them.
    return jsonify({
        "companies": [company_to_dict(c) for c in companies],
        "provider": provider,
        "available_mock_tickers": suggestions,
    })


@bp.post("")
def create_company():
    """Ingest a company by ticker (fetch SEC data, normalize, persist)."""
    body = IngestRequestSchema().load(get_json_body())
    ticker = body["ticker"].upper()
    try:
        result = ingest_company(db.session, ticker, CacheService(db.session), current_app.config,
                                owner_id=g.user_id)
    except CompanyNotFound as exc:
        raise ApiError(str(exc), status=404, code="not_found") from exc
    except ProviderError as exc:
        raise ApiError(f"Data provider error: {exc}", status=502, code="upstream_error") from exc
    # Adding a removed ticker back reuses everything stored for it.
    sidebar.restore(result.company)
    db.session.commit()

    return jsonify({
        "company": company_to_dict(result.company, include_counts=True),
        "ingestion": {
            "provider": result.provider,
            "metric_count": result.metric_count,
            "filing_count": result.filing_count,
            "was_cached": result.was_cached,
            "warnings": result.warnings,
        },
    }), 201


@bp.delete("")
def clear_sidebar():
    """Remove every company from the sidebar; their stored data is kept."""
    if request.args.get("all") != "true":
        raise ApiError("Pass ?all=true to remove every company from the sidebar.", status=422)
    companies = sidebar.sidebar_companies(db.session, g.user_id)
    for company in companies:
        sidebar.remove(company)
    db.session.commit()
    return jsonify({"removed": [c.ticker for c in companies], "companies": []})


@bp.put("/order")
def reorder_sidebar():
    body = get_json_body()
    tickers = body.get("tickers")
    if not isinstance(tickers, list) or not all(isinstance(t, str) for t in tickers):
        raise ApiError("Send the sidebar order as a list of tickers.", status=422)
    try:
        companies = sidebar.reorder(db.session, g.user_id, tickers)
    except ValueError as exc:
        raise ApiError(str(exc), status=409, code="stale_order") from exc
    db.session.commit()
    return jsonify({"companies": [company_to_dict(c) for c in companies]})


@bp.patch("/<identifier>")
def update_company(identifier: str):
    """Pin or unpin a company in the sidebar."""
    company = get_company_or_404(identifier)
    pinned = get_json_body().get("pinned")
    if not isinstance(pinned, bool):
        raise ApiError("Send pinned as true or false.", status=422)
    if company.archived:
        raise ApiError(f"{company.ticker} is not in the sidebar. Add it back first.", status=409)
    sidebar.set_pinned(db.session, company, pinned)
    db.session.commit()
    return jsonify({"companies": [company_to_dict(c) for c in sidebar.sidebar_companies(db.session, g.user_id)]})


@bp.delete("/<identifier>")
def remove_company(identifier: str):
    """Remove a company from the sidebar and watchlist; its stored data is kept."""
    company = get_company_or_404(identifier)
    sidebar.remove(company)
    db.session.commit()
    return jsonify({"ticker": company.ticker, "removed": True,
                    "note": "Removed from the sidebar. Its filings, drug models and valuation are "
                            "kept, so adding it back costs no download."})


@bp.get("/<identifier>")
def get_company(identifier: str):
    company = get_company_or_404(identifier)
    return jsonify(company_to_dict(company, include_counts=True))


@bp.get("/<identifier>/summary")
def company_summary(identifier: str):
    """Dashboard payload: profile + latest key financials + data-quality warnings."""
    company = get_company_or_404(identifier)
    by_year = annual_metrics_by_year(db.session, company.id, latest_n=2)
    # Undated metrics still belong in the financial table, but cannot classify a year.
    metrics = (by_year[max(by_year)] if by_year
               else latest_annual_metrics(db.session, company.id))
    key = {c: metric_to_dict(metrics[c]) for c in PRIMARY_CONCEPTS if c in metrics}
    latest_fy = next((m.fiscal_year for m in metrics.values() if m.fiscal_year), None)

    warnings = [
        f"{m.concept}: {m.quality_note}"
        for m in metrics.values()
        if m.status in {"missing", "inconsistent"} and m.quality_note
    ]
    return jsonify({
        "company": company_to_dict(company),
        "latest_fiscal_year": latest_fy,
        "key_metrics": key,
        # Stage-aware biotech figures; `key_metrics` stays for the financial table.
        "biotech_profile": biotech_profile(db.session, company.id, by_year=by_year),
        "data_quality_warnings": warnings,
    })


@bp.post("/<identifier>/refresh")
def refresh_company(identifier: str):
    """Re-ingest, bypassing the cache for this company's facts."""
    company = get_company_or_404(identifier)
    cache = CacheService(db.session)
    cache.invalidate("company_facts", f"{current_app.config['SEC_PROVIDER']}:{company.cik or company.ticker}")
    try:
        result = ingest_company(db.session, company.ticker, cache, current_app.config,
                                owner_id=g.user_id)
    except (CompanyNotFound, ProviderError) as exc:
        raise ApiError(f"Refresh failed: {exc}", status=502) from exc
    return jsonify({
        "company": company_to_dict(result.company, include_counts=True),
        "ingestion": {"metric_count": result.metric_count, "warnings": result.warnings},
    })
