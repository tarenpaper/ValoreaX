"""Market-price endpoints and benchmark-adjusted event returns."""
from __future__ import annotations

from datetime import date

from flask import Blueprint, current_app, jsonify, request
from sqlalchemy import delete, select

from app.api.errors import ApiError
from app.api.serializers import price_to_dict
from app.api.v1.helpers import get_company_or_404
from app.extensions import db
from app.models import BenchmarkPrice, CatalystEvent, MarketPrice
from app.providers import PricePoint, ProviderError, get_market_provider
from app.services.cache_service import CacheService
from app.services.derivations import event_window_abnormal_return

bp = Blueprint("prices", __name__)


def _benchmark_symbol() -> str:
    return current_app.config["MARKET_BENCHMARK_TICKER"].upper()


def _company_prices_match(session, company_id: int, points: list[PricePoint], source: str) -> bool:
    stored = set(session.execute(
        select(MarketPrice.date, MarketPrice.close, MarketPrice.volume, MarketPrice.source)
        .where(MarketPrice.company_id == company_id)
    ).all())
    return stored == {(p.date, p.close, p.volume, source) for p in points}


def _replace_company_prices(session, company_id: int, points: list[PricePoint], source: str) -> None:
    session.execute(delete(MarketPrice).where(MarketPrice.company_id == company_id))
    for point in points:
        session.add(MarketPrice(
            company_id=company_id,
            date=point.date,
            close=point.close,
            volume=point.volume,
            source=source,
        ))


def _upsert_benchmark(session, symbol: str, points: list[PricePoint], source: str) -> None:
    """Write the shared benchmark without deleting the series other issuers rely on."""
    existing = {
        row.date: row
        for row in session.execute(
            select(BenchmarkPrice).where(BenchmarkPrice.symbol == symbol)
        ).scalars()
    }
    for point in points:
        row = existing.get(point.date)
        if row is None:
            session.add(BenchmarkPrice(
                symbol=symbol,
                date=point.date,
                close=point.close,
                volume=point.volume,
                source=source,
            ))
        elif (row.close != point.close or row.volume != point.volume or row.source != source):
            row.close = point.close
            row.volume = point.volume
            row.source = source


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
def sync_prices(identifier: str, *, synced_benchmarks: dict | None = None):
    """Refresh issuer and benchmark closes from the configured market-data provider."""
    company = get_company_or_404(identifier)
    provider = get_market_provider()
    benchmark = _benchmark_symbol()
    lookback_days = current_app.config["MARKET_PRICE_LOOKBACK_DAYS"]
    cache = CacheService(db.session)
    benchmark_key = (provider.name, benchmark, lookback_days)
    benchmark_count = (synced_benchmarks.get(benchmark_key)
                       if synced_benchmarks is not None else None)

    def recent(symbol):
        def loader():
            points = provider.get_prices(symbol, lookback_days=lookback_days)
            if not points:
                raise ProviderError(f"No daily prices returned for {symbol}.")
            return {"points": [{"date": p.date.isoformat(), "close": p.close, "volume": p.volume}
                               for p in points]}
        payload, was_cached = cache.get_or_set(
            "recent_prices", f"{provider.name}:{symbol}:{lookback_days}",
            300, loader, provider=provider.name)
        points = [PricePoint(date=date.fromisoformat(p["date"]), close=p["close"], volume=p["volume"])
                  for p in payload["points"]]
        return points, was_cached

    # A benchmark already synced earlier in this navigation counts as cached.
    benchmark_cached = True
    try:
        company_points, company_cached = recent(company.ticker)
        if benchmark_count is None:
            benchmark_points, benchmark_cached = recent(benchmark)
    except ProviderError as exc:
        raise ApiError(str(exc), status=502, code="upstream_error") from exc

    company_cached = company_cached and _company_prices_match(db.session, company.id, company_points, provider.name)
    if not company_cached:
        _replace_company_prices(db.session, company.id, company_points, provider.name)
    if benchmark_count is None:
        _upsert_benchmark(db.session, benchmark, benchmark_points, provider.name)
        benchmark_count = len(benchmark_points)
    db.session.commit()
    # Share only successfully committed work within this navigation operation.
    if synced_benchmarks is not None:
        synced_benchmarks[benchmark_key] = benchmark_count

    is_sample = provider.name == "mock"
    return jsonify({
        "company_id": company.id,
        "ticker": company.ticker,
        "benchmark": benchmark,
        "synced": len(company_points),
        "benchmark_synced": benchmark_count,
        "source": provider.name,
        "is_sample": is_sample,
        # Served from the five-minute price cache, so nothing on screen needs reloading.
        "cached": company_cached and benchmark_cached,
        "note": (
            "Synthetic sample prices — not real market data."
            if is_sample
            else "Recent daily closing prices; not a total-return series."
        ),
    }), 201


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
