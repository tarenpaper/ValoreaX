"""Benchmark-adjusted issuer returns from stored daily closes.

Every helper uses only price observations available on or before the requested endpoint
and never labels a raw return as an abnormal return without subtracting the benchmark.
"""
from __future__ import annotations

from datetime import date
from functools import cached_property

from sqlalchemy import select

from app.models import (
    BenchmarkPrice,
    CatalystEvent,
    MarketPrice,
)


class PriceHistory:
    """Lazy snapshot for one company's calculation; discard after the request.

    Retain all observations: old catalyst windows and the own-range median may
    require data beyond the recent display window. Never store this on the session.
    """

    def __init__(self, session, company_id: int, benchmark_symbol: str | None):
        self.session = session
        self.company_id = company_id
        self.benchmark_symbol = benchmark_symbol.upper() if benchmark_symbol else None

    @cached_property
    def company_rows(self):
        return self.session.execute(
            select(MarketPrice.date, MarketPrice.close)
            .where(MarketPrice.company_id == self.company_id)
        ).all()

    @cached_property
    def aligned(self) -> list[tuple[date, float, float]]:
        if not self.benchmark_symbol:
            return []
        company_by_date = {r.date: r.close for r in self.company_rows if r.close > 0}
        benchmark_rows = self.session.execute(
            select(BenchmarkPrice.date, BenchmarkPrice.close)
            .where(BenchmarkPrice.symbol == self.benchmark_symbol)
        ).all()
        benchmark_by_date = {r.date: r.close for r in benchmark_rows if r.close > 0}
        return [(day, company_by_date[day], benchmark_by_date[day])
                for day in sorted(company_by_date.keys() & benchmark_by_date.keys())]


def _return(start: float, end: float) -> float | None:
    if start <= 0:
        return None
    return end / start - 1.0


def event_window_abnormal_return(
    session,
    company_id: int,
    benchmark_symbol: str,
    event_date: date,
    window_trading_days: int = 5,
    *, price_history: PriceHistory | None = None,
) -> dict | None:
    """Calculate close-to-close benchmark-adjusted return around a dated event.

    The window begins at the close immediately preceding the first trading session
    on or after ``event_date`` and ends ``window_trading_days`` sessions later.
    This captures the event-day move plus the following sessions. The calculation
    is a simple excess return (issuer return minus benchmark return), not a
    market-model alpha or total-return series.
    """
    if window_trading_days < 1:
        raise ValueError("window_trading_days must be at least 1")
    aligned = (price_history or PriceHistory(session, company_id, benchmark_symbol)).aligned
    event_index = next((i for i, row in enumerate(aligned) if row[0] >= event_date), None)
    if event_index is None or event_index == 0:
        return None
    exit_index = event_index + window_trading_days
    if exit_index >= len(aligned):
        return None

    start_date, start_company, start_benchmark = aligned[event_index - 1]
    end_date, end_company, end_benchmark = aligned[exit_index]
    company_return = _return(start_company, end_company)
    benchmark_return = _return(start_benchmark, end_benchmark)
    if company_return is None or benchmark_return is None:
        return None
    abnormal_return = company_return - benchmark_return
    return {
        "event_date": event_date.isoformat(),
        "start_date": start_date.isoformat(),
        "end_date": end_date.isoformat(),
        "window_trading_days": window_trading_days,
        "benchmark": benchmark_symbol.upper(),
        "company_return": round(company_return, 6),
        "benchmark_return": round(benchmark_return, 6),
        "abnormal_return": round(abnormal_return, 6),
        "methodology": "close-to-close issuer return minus benchmark return",
    }


def trailing_benchmark_adjusted_return(
    session,
    company_id: int,
    benchmark_symbol: str,
    lookback_trading_days: int = 20,
    *, price_history: PriceHistory | None = None,
) -> dict | None:
    """Calculate a recent benchmark-adjusted return when no resolved catalyst exists."""
    if lookback_trading_days < 1:
        raise ValueError("lookback_trading_days must be at least 1")
    aligned = (price_history or PriceHistory(session, company_id, benchmark_symbol)).aligned
    if len(aligned) <= lookback_trading_days:
        return None
    start_date, start_company, start_benchmark = aligned[-(lookback_trading_days + 1)]
    end_date, end_company, end_benchmark = aligned[-1]
    company_return = _return(start_company, end_company)
    benchmark_return = _return(start_benchmark, end_benchmark)
    if company_return is None or benchmark_return is None:
        return None
    return {
        "start_date": start_date.isoformat(),
        "end_date": end_date.isoformat(),
        "window_trading_days": lookback_trading_days,
        "benchmark": benchmark_symbol.upper(),
        "company_return": round(company_return, 6),
        "benchmark_return": round(benchmark_return, 6),
        "abnormal_return": round(company_return - benchmark_return, 6),
        "methodology": "trailing close-to-close issuer return minus benchmark return",
    }


def latest_catalyst_abnormal_return(
    session,
    company_id: int,
    benchmark_symbol: str,
    as_of: date,
    window_trading_days: int = 5,
    *, price_history: PriceHistory | None = None,
) -> dict | None:
    """Return the latest fully observable resolved-catalyst excess return."""
    resolved = session.execute(
        select(CatalystEvent).where(
            CatalystEvent.company_id == company_id,
            CatalystEvent.actual_date.is_not(None),
            CatalystEvent.actual_date <= as_of,
            CatalystEvent.outcome != "pending",
        )
    ).scalars().all()
    resolved.sort(key=lambda catalyst: catalyst.actual_date or date.min, reverse=True)
    price_history = price_history or PriceHistory(session, company_id, benchmark_symbol)
    for catalyst in resolved:
        result = event_window_abnormal_return(
            session, company_id, benchmark_symbol, catalyst.actual_date, window_trading_days,
            price_history=price_history,
        )
        if result is not None:
            result["catalyst_id"] = catalyst.id
            result["catalyst_event_type"] = catalyst.event_type
            return result
    return None
