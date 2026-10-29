"""Near-term revenue for a contract research organisation, read from its signed backlog.

A CRO's next year of revenue is mostly already contracted: it sits in remaining performance
obligations (RPO), the work customers have signed but not yet been billed for. Two ratios
describe the backlog, both from XBRL:

* conversion: revenue / opening backlog, the share of backlog worked off in a year;
* book-to-bill: (closing backlog - opening backlog + revenue) / revenue, new contract wins
  per dollar recognised. Above 1x the backlog grows.

Next year's revenue is median conversion x today's backlog, and the growth that implies
replaces trailing revenue growth as the DCF's starting growth. The DCF then fades it to
terminal growth and applies its median cash margin, which also normalises margins across
the funding cycle. Cancellations are already net in reported RPO, and RPO counts only
contracted work, so the read is conservative for a CRO winning share.
"""
from __future__ import annotations

from statistics import median

from app.valuation.dcf import metric_evidence, number

MAX_DRIVER_GROWTH = 0.30


def _annual(metrics, name, year):
    m = metrics.get(name)
    return number(metrics, name) if m is not None and m.fiscal_year == year and m.form in ("10-K", "10-K/A") else None


def backlog_growth(history) -> dict:
    result = {"status": "unavailable", "basis": "backlog", "reason": None, "history": []}
    if not history:
        return {**result, "reason": "Annual financial statements are required."}
    rows = []
    for year in sorted(history):
        revenue = _annual(history[year], "revenue", year)
        closing = _annual(history[year], "remaining_performance_obligation", year)
        opening = _annual(history.get(year - 1, {}), "remaining_performance_obligation", year - 1)
        if revenue is None or revenue <= 0 or closing is None or opening is None or opening <= 0:
            continue
        rows.append({"fiscal_year": year, "revenue": revenue, "opening_backlog": opening,
                     "closing_backlog": closing, "conversion": revenue / opening,
                     "book_to_bill": (closing - opening + revenue) / revenue,
                     "sources": metric_evidence(history[year], ("revenue", "remaining_performance_obligation"))})
    result["history"] = rows
    latest_year = max(history)
    if not rows or rows[-1]["fiscal_year"] != latest_year:
        return {**result, "reason": "Revenue and opening and closing backlog for the latest fiscal year are required."}
    latest = rows[-1]
    conversion = median(row["conversion"] for row in rows)
    next_revenue = conversion * latest["closing_backlog"]
    growth = next_revenue / latest["revenue"] - 1
    warnings = []
    if abs(growth) > MAX_DRIVER_GROWTH:
        warnings.append(f"Backlog implies {growth:+.0%} growth, outside the ±{MAX_DRIVER_GROWTH:.0%} "
                        "this model accepts, so it is capped.")
        growth = max(-MAX_DRIVER_GROWTH, min(MAX_DRIVER_GROWTH, growth))
    if len(rows) < 3:
        warnings.append(f"Only {len(rows)} year(s) support the backlog conversion rate.")
    return {**result, "status": "available", "growth": growth, "conversion": conversion,
            "book_to_bill": latest["book_to_bill"], "median_book_to_bill": median(r["book_to_bill"] for r in rows),
            "backlog": latest["closing_backlog"], "backlog_to_revenue": latest["closing_backlog"] / latest["revenue"],
            "next_year_revenue": next_revenue, "fiscal_year": latest_year, "warnings": warnings,
            "explanation": (f"Next year's revenue is {conversion:.0%} of today's backlog, the median share "
                            f"worked off per year, giving {growth:+.1%} starting growth.")}
