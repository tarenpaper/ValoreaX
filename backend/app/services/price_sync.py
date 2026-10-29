"""Refresh an issuer's and the benchmark's recent daily closes from the market provider."""
from __future__ import annotations

from datetime import date

from sqlalchemy import delete, select

from app.models import BenchmarkPrice, MarketPrice
from app.providers import PricePoint, ProviderError, get_market_provider
from app.services.cache_service import CacheService

RECENT_PRICES_TTL = 300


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


def sync_prices(session, company, *, benchmark: str, lookback_days: int,
                synced_benchmarks: dict | None = None) -> dict:
    """Store the latest closes for `company` and `benchmark`; raises ProviderError.

    `synced_benchmarks` lets one navigation share a benchmark already synced for an
    earlier company, keyed by (provider, symbol, lookback).
    """
    provider = get_market_provider()
    cache = CacheService(session)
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
            RECENT_PRICES_TTL, loader, provider=provider.name)
        points = [PricePoint(date=date.fromisoformat(p["date"]), close=p["close"], volume=p["volume"])
                  for p in payload["points"]]
        return points, was_cached

    # A benchmark already synced earlier in this navigation counts as cached.
    benchmark_cached = True
    company_points, company_cached = recent(company.ticker)
    if benchmark_count is None:
        benchmark_points, benchmark_cached = recent(benchmark)

    company_cached = company_cached and _company_prices_match(session, company.id, company_points, provider.name)
    if not company_cached:
        _replace_company_prices(session, company.id, company_points, provider.name)
    if benchmark_count is None:
        _upsert_benchmark(session, benchmark, benchmark_points, provider.name)
        benchmark_count = len(benchmark_points)
    session.commit()
    # Share only successfully committed work within this navigation operation.
    if synced_benchmarks is not None:
        synced_benchmarks[benchmark_key] = benchmark_count

    is_sample = provider.name == "mock"
    return {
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
    }
