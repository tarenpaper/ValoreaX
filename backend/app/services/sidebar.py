"""The sidebar's arrangement of an account's companies: pinned first, then a saved order.

Removing a company archives it rather than deleting it. It leaves the sidebar, the
watchlist (and its price refreshes), the peer set and news sentiment, but every stored
filing, drug model, override and valuation stays, so adding the ticker back is instant
and costs no SEC download or Gemini extraction.
"""
from __future__ import annotations

from sqlalchemy import select

from app.models import Company


def sidebar_companies(session, owner_id: str) -> list[Company]:
    """Visible companies in display order: pinned, then by saved position, then ticker."""
    return session.execute(
        select(Company).where(Company.owner_id == owner_id, Company.archived.is_(False))
        .order_by(Company.pinned.desc(), Company.sidebar_position.is_(None),
                  Company.sidebar_position, Company.ticker)
    ).scalars().all()


def _renumber(companies: list[Company]) -> None:
    for position, company in enumerate(companies):
        company.sidebar_position = position


def set_pinned(session, company: Company, pinned: bool) -> None:
    """Pin to the bottom of the pinned group, or unpin to the top of the rest."""
    order = [c for c in sidebar_companies(session, company.owner_id) if c.id != company.id]
    group_end = sum(1 for c in order if c.pinned)
    company.pinned = pinned
    order.insert(group_end, company)
    _renumber(order)


def reorder(session, owner_id: str, tickers: list[str]) -> list[Company]:
    """Save a new order. Pins are kept, so each group keeps its own relative order.

    `tickers` must name each visible company exactly once: a stale client that missed an
    addition or a removal is refused rather than silently reshuffling the rest.
    """
    current = sidebar_companies(session, owner_id)
    by_ticker = {c.ticker: c for c in current}
    wanted = [t.upper() for t in tickers]
    if sorted(wanted) != sorted(by_ticker):
        raise ValueError("The order must list every company in the sidebar exactly once.")
    ordered = [by_ticker[t] for t in wanted]
    _renumber([c for c in ordered if c.pinned] + [c for c in ordered if not c.pinned])
    return sidebar_companies(session, owner_id)


def remove(company: Company) -> None:
    company.archived = True
    company.watched = False
    company.pinned = False
    company.sidebar_position = None


def restore(company: Company) -> None:
    """Bring an archived company back exactly as a fresh add would place it."""
    if company.archived:
        company.archived = False
        company.watched = True
        company.sidebar_position = None
