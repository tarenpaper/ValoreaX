"""Market-price endpoints and benchmark-adjusted event returns."""
from __future__ import annotations

from datetime import date

from flask import Blueprint, current_app, jsonify, request
from sqlalchemy import select

from app.api.errors import ApiError
from app.api.v1.helpers import get_company_or_404
from app.extensions import db
from app.models import BenchmarkPrice, CatalystEvent, MarketPrice
from app.models.serializers import price_to_dict
from app.services.derivations import event_window_abnormal_return
from app.services.price_sync import sync_prices

bp = Blueprint("prices", __name__)


def _benchmark_symbol() -> str:
    return current_app.config["MARKET_BENCHMARK_TICKER"].upper()


@bp.get("/<identifier>/prices")
def list_prices(identifier: str):
    company = get_company_or_404(identifier)
    benchmark = _benchmark_symbol()
    prices = db.session.execute(
        select(MarketPrice).where(MarketPrice.company_id == company.id).order_by(MarketPrice.date)
    ).scalars().all()
    benchmark_prices = db.session.execute(
        select(BenchmarkPrice).where(BenchmarkPrice.symbol == benchmark).order_by(BenchmarkPrice.date)
    ).scalars().all()
    return jsonify({
        "company_id": company.id,
        "ticker": company.ticker,
        "count": len(prices),
        "prices": [price_to_dict(price) for price in prices],
        "benchmark": {
            "symbol": benchmark,
            "count": len(benchmark_prices),
            "prices": [price_to_dict(price) for price in benchmark_prices],
        },
    })


@bp.post("/<identifier>/prices/sync")
def sync_company_prices(identifier: str):
    """Refresh issuer and benchmark closes from the configured market-data provider."""
    company = get_company_or_404(identifier)
    return jsonify(sync_prices(
        db.session, company, benchmark=_benchmark_symbol(),
        lookback_days=current_app.config["MARKET_PRICE_LOOKBACK_DAYS"])), 201


@bp.get("/<identifier>/prices/abnormal-return")
def get_abnormal_return(identifier: str):
    """Return a close-to-close issuer excess return for a catalyst/event date."""
    company = get_company_or_404(identifier)
    raw_event_date = request.args.get("event_date")
    if raw_event_date:
        try:
            event_date = date.fromisoformat(raw_event_date)
        except ValueError as exc:
            raise ApiError("event_date must use YYYY-MM-DD format.", status=422) from exc
    else:
        latest = db.session.execute(
            select(CatalystEvent).where(
                CatalystEvent.company_id == company.id,
                CatalystEvent.actual_date.is_not(None),
            ).order_by(CatalystEvent.actual_date.desc())
        ).scalars().first()
        if latest is None or latest.actual_date is None:
            raise ApiError(
                "Provide event_date or add a catalyst with an actual_date first.",
                status=422,
            )
        event_date = latest.actual_date

    window = current_app.config["MARKET_EVENT_WINDOW_TRADING_DAYS"]
    result = event_window_abnormal_return(
        db.session,
        company.id,
        _benchmark_symbol(),
        event_date,
        window_trading_days=window,
    )
    if result is None:
        raise ApiError(
            "Insufficient aligned issuer and benchmark prices for that event window. "
            "Sync recent prices or select a more recent event.",
            status=422,
        )
    return jsonify({
        "company_id": company.id,
        "ticker": company.ticker,
        **result,
        "disclaimer": (
            "Educational research metric only. This is a close-to-close excess return, "
            "not investment advice, a total return, or a market-model alpha."
        ),
    })
