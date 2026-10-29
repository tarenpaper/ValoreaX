"""Signal endpoints: run + persist, history, and a directional-agreement backtest stub."""
from __future__ import annotations

import json
from dataclasses import asdict
from datetime import date

from flask import Blueprint, current_app, jsonify, request
from sqlalchemy import select

from app.api.schemas import SignalHistoryQuerySchema, SignalRequestSchema
from app.api.v1.helpers import get_company_or_404, get_json_body
from app.extensions import db
from app.models import SignalRun
from app.models.serializers import signal_run_to_dict
from app.services import SignalInputs, score_signal
from app.services.evaluation import METHODOLOGY, evaluate_company
from app.services.signal_inputs import assemble_signal_inputs

bp = Blueprint("signals", __name__)

DISCLAIMER = (
    "Educational signal only — not investment advice and not a guaranteed return. "
    "Scores are a transparent weighted sum of the listed inputs."
)

_INPUT_KEYS = [
    "valuation_upside", "catalyst_outcome", "event_type", "days_to_next_catalyst",
    "abnormal_return", "cash_runway_quarters", "fcf_margin", "dilution_yoy",
    "analyst_consensus", "manual_confidence",
]


@bp.post("/companies/<identifier>/signals")
def run_signal(identifier: str):
    company = get_company_or_404(identifier)
    data = SignalRequestSchema().load(get_json_body())
    as_of = data["as_of_date"]
    calculation_as_of = as_of or date.today()

    kwargs = {key: data.get(key) for key in _INPUT_KEYS}
    derived_from = {}
    if data["auto_derive"]:
        kwargs, derived_from = assemble_signal_inputs(
            db.session, company, kwargs, current_app.config, calculation_as_of)

    inputs = SignalInputs(**kwargs)
    result = score_signal(inputs)

    run = None
    if data["persist"]:
        run = SignalRun(
            company_id=company.id, signal=result.signal, score=result.score,
            confidence=result.confidence, as_of_date=as_of, engine_version=result.engine_version,
            inputs_snapshot=json.dumps(asdict(inputs)),
            rationale=json.dumps({
                "text": result.rationale,
                "components": result.components,
                "warnings": result.warnings,
                "skipped": result.skipped,
            }),
        )
        db.session.add(run)
        db.session.commit()

    return jsonify({
        "company": {"id": company.id, "ticker": company.ticker},
        "signal": result.signal,
        "score": result.score,
        "confidence": result.confidence,
        "components": result.components,
        "rationale": result.rationale,
        "warnings": result.warnings,
        "skipped": result.skipped,
        "inputs_used": asdict(inputs),
        "auto_derived": derived_from,
        "persisted_run_id": run.id if run else None,
        "disclaimer": DISCLAIMER,
    }), (201 if run else 200)


@bp.get("/companies/<identifier>/signals")
def list_signals(identifier: str):
    company = get_company_or_404(identifier)
    limit = SignalHistoryQuerySchema().load(request.args)["limit"]
    runs = db.session.execute(
        select(SignalRun).where(SignalRun.company_id == company.id)
        .order_by(SignalRun.created_at.desc())
        .limit(limit)
    ).scalars().all()
    return jsonify({
        "company_id": company.id,
        "ticker": company.ticker,
        "count": len(runs),
        "signal_runs": [signal_run_to_dict(run) for run in runs],
    })


@bp.get("/companies/<identifier>/signals/backtest")
def backtest(identifier: str):
    """Directional-agreement scaffold (look-ahead-safe)."""
    company = get_company_or_404(identifier)
    stats = evaluate_company(db.session, company.id)
    agreement_rate = stats.pop("directional_agreement_rate")
    stats.pop("agreements", None)
    return jsonify({
        "company_id": company.id,
        "ticker": company.ticker,
        "methodology": METHODOLOGY,
        "directional_agreement_rate": agreement_rate,
        **stats,
    })
