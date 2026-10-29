"""Date parsing shared by the provider-payload ingesters."""
from __future__ import annotations

from datetime import date, datetime


def parse_ymd(value: str | None) -> date | None:
    """A strict YYYY-MM-DD date, or None for an empty or malformed value."""
    if not value:
        return None
    try:
        return datetime.strptime(value, "%Y-%m-%d").date()
    except (ValueError, TypeError):
        return None
