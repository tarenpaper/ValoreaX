"""One DB-cached shape for every daily price series fetched from a market provider."""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime
from zoneinfo import ZoneInfo

from app.providers import PricePoint, ProviderError


@dataclass(frozen=True)
class CachedSeries:
    points: list[PricePoint]
    cached: bool
    fetched_at: str | None
    # True when the provider failed and the failure itself was cached (see `failure_ttl`).
    unavailable: bool = False


def _encode(points: list[PricePoint]) -> dict:
    return {"points": [{"date": p.date.isoformat(), "close": p.close, "volume": p.volume}
                       for p in points],
            "fetched_at": datetime.now(ZoneInfo("UTC")).isoformat()}


def _decode(payload: dict) -> list[PricePoint]:
    return [PricePoint(date=date.fromisoformat(p["date"]), close=p["close"], volume=p.get("volume"))
            for p in payload["points"]]


def cached_series(cache, namespace: str, key: str, ttl: int,
                  fetch: Callable[[], list[PricePoint]], *, provider: str,
                  failure_ttl: int | None = None) -> CachedSeries:
    """Return the series under (namespace, key), calling `fetch` only on a miss.

    A ProviderError propagates unless `failure_ttl` is given; then the failure is cached
    for that long, so a failing provider is not asked again on every request.
    """
    try:
        payload, cached = cache.get_or_set(namespace, key, ttl, lambda: _encode(fetch()),
                                           provider=provider)
    except ProviderError:
        if failure_ttl is None:
            raise
        payload, cached = {"points": [], "fetched_at": None, "unavailable": True}, False
        cache.set(namespace, key, payload, failure_ttl, provider=provider)
    return CachedSeries(points=_decode(payload), cached=cached,
                        fetched_at=payload.get("fetched_at"),
                        unavailable=bool(payload.get("unavailable")))
