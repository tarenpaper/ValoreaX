"""Residual income valuation for managed care, priced on earnings and book equity.

An insurer's operating cash flow moves with claims reserves and premium timing, and most of
its cash is regulated capital it cannot pay out, so free cash flow to the firm says little
about its value. Residual income values it on what it earns above its cost of equity:

    value = book equity + present value of (ROE - cost of equity) x book equity

With return on equity and growth held at normalized levels this is the justified
price-to-book, V = B x (ROE - g) / (ke - g). Clean-surplus accounting then fixes the payout
(dividends plus buybacks) at 1 - g / ROE, so no dividend or buyback forecast is needed.

ROE is the median over up to three years of net income on average book equity. The medical
loss ratio (claims over premiums) is reported for context; it drives earnings but the model
takes earnings as reported rather than rebuilding them from it.
"""
from __future__ import annotations

import math
from datetime import date
from statistics import median

from app.valuation.dcf import metric_evidence, number

METHOD = (
    "Residual income: book equity plus the present value of earnings above the cost of "
    "equity. Return on equity is the median of up to three years of net income on average "
    "book equity, held constant and growing at the stated rate (the justified price-to-book). "
    "The payout that growth implies covers dividends and buybacks together. This is a "
    "scenario, not a forecast guarantee."
)
ROE_YEARS = 3
PARENT_EQUITY_CONCEPT = "StockholdersEquity"


def _annual(metrics, name, year):
    m = metrics.get(name)
    if (number(metrics, name) is None or m.fiscal_year != year or m.unit != "USD"
            or m.form not in ("10-K", "10-K/A")):
        return None
    if m.period_start is not None and not 300 <= (m.period_end - m.period_start).days <= 400:
        return None
    return m.value


def project(book, roe, cost_of_equity, growth, shares):
    if not all(math.isfinite(v) for v in (roe, cost_of_equity, growth)) or cost_of_equity <= growth:
        return None
    excess = book * (roe - cost_of_equity) / (cost_of_equity - growth)
    equity = book + excess
    return {"excess_return_value": excess, "equity_value": equity,
            "value_per_share": equity / shares, "justified_price_to_book": equity / book}


def medical_loss_ratios(history) -> list[dict]:
    rows = []
    for year in sorted(history):
        premiums = _annual(history[year], "premiums", year)
        claims = _annual(history[year], "medical_costs", year)
        if premiums and premiums > 0 and claims is not None:
            rows.append({"fiscal_year": year, "premiums": premiums, "medical_costs": claims,
                         "ratio": claims / premiums})
    return rows


def value_residual_income(history, cost_of_equity, *, growth_rate=0.02, include_sensitivity=False,
                          as_of=None, cost_of_equity_basis="capm"):
    """Pure model with explicit eligibility and provenance, as `dcf.value_dcf` is."""
    today = as_of or date.today()
    result = {"status": "unavailable", "reason": None, "warnings": [], "history": [],
              "method": METHOD, "sensitivity": None, "medical_loss_ratio": medical_loss_ratios(history or {})}

    def unavailable(reason):
        return {**result, "reason": reason}

    if not history:
        return unavailable("Annual financial statements are required for residual income.")
    latest_year = max(history)
    metrics = history[latest_year]
    equity_metric = metrics.get("common_equity")
    book = _annual(metrics, "common_equity", latest_year)
    if book is None or equity_metric.period_end is None:
        return unavailable("Book equity from the latest annual report is required.")
    if book <= 0:
        return unavailable("Book equity is negative, so returns on it have no meaning.")
    if not 0 <= (today - equity_metric.period_end).days <= 550:
        return unavailable("Latest book equity is future-dated or more than 18 months old. Refresh financials.")

    # Income must cover the same owners as the equity it is measured against.
    parent_only = (equity_metric.xbrl_concept or "").endswith(PARENT_EQUITY_CONCEPT)
    income_name = "net_income_common" if parent_only else "net_income"
    if not parent_only:
        result["warnings"].append(
            "The filing tags only equity including noncontrolling interests, so returns are "
            "measured on that total with income that also includes them.")

    rows = []
    for year in sorted(history, reverse=True)[:ROE_YEARS]:
        income = _annual(history[year], income_name, year)
        closing = _annual(history[year], "common_equity", year)
        opening = _annual(history.get(year - 1, {}), "common_equity", year - 1)
        if income is None or closing is None or opening is None or closing <= 0 or opening <= 0:
            result["warnings"].append(f"FY{year}: net income and opening and closing book equity are required for a return on equity.")
            continue
        average = (opening + closing) / 2
        rows.append({"fiscal_year": year, "net_income": income, "opening_equity": opening,
                     "closing_equity": closing, "roe": income / average,
                     "sources": metric_evidence(history[year], (income_name, "common_equity"))})
    rows.sort(key=lambda row: row["fiscal_year"])
    result["history"] = rows
    if not rows or rows[-1]["fiscal_year"] != latest_year:
        return unavailable("A return on equity for the latest fiscal year is required.")
    roe = median(row["roe"] for row in rows)
    if roe <= 0:
        return unavailable("Normalized return on equity is not positive. A loss-making insurer needs an explicit recovery forecast.")

    shares_metric = metrics.get("shares_outstanding")
    shares = number(metrics, "shares_outstanding")
    if (shares is None or shares <= 0 or shares_metric.unit != "shares" or shares_metric.period_end is None
            or not 0 <= (today - shares_metric.period_end).days <= 550):
        return unavailable("A usable shares outstanding value from the latest reporting period is required.")
    if (not math.isfinite(cost_of_equity) or not 0 < cost_of_equity <= 0.5
            or not math.isfinite(growth_rate) or not -0.02 <= growth_rate <= 0.04):
        return unavailable("Cost of equity or growth is outside the supported range.")
    outcome = project(book, roe, cost_of_equity, growth_rate, shares)
    if outcome is None:
        return unavailable("Cost of equity must exceed growth; adjust the assumptions to calculate residual income.")

    latest_income = rows[-1]["net_income"]
    eps = latest_income / shares
    result.update(
        fiscal_year=latest_year, book_value=book, normalized_roe=roe, latest_roe=rows[-1]["roe"],
        cost_of_equity=cost_of_equity, cost_of_equity_basis=cost_of_equity_basis,
        growth_rate=growth_rate, implied_payout=1 - growth_rate / roe, shares_outstanding=shares,
        earnings_per_share=eps, implied_pe=outcome["value_per_share"] / eps if eps > 0 else None,
        income_basis=income_name,
        balance_sheet_sources=metric_evidence(metrics, ("common_equity", "shares_outstanding")))
    if len(rows) < ROE_YEARS:
        result["warnings"].append(f"Only {len(rows)} year(s) support the return on equity; normalization is limited.")
    if abs(rows[-1]["roe"] - roe) > 0.05:
        result["warnings"].append(
            f"Latest return on equity ({rows[-1]['roe']:.1%}) is far from the normalized "
            f"{roe:.1%}; the model assumes earnings return to the normalized level.")
    if not result["medical_loss_ratio"]:
        result["warnings"].append("The filing tags no premium and medical cost lines in standard form, so the medical loss ratio is unavailable.")
    result["warnings"].extend([
        "Return on equity is held at its normalized level indefinitely; a franchise whose excess returns erode is overvalued by this.",
        "Book equity includes goodwill from acquisitions, so the return measured on it is lower than on tangible equity.",
    ])
    result.update(outcome, status="available")
    if include_sensitivity:
        rates = [r for r in (round(cost_of_equity + step, 6) for step in (-.02, -.01, 0, .01, .02)) if r > 0]
        growths = [g for g in (round(growth_rate + step, 6) for step in (-.01, -.005, 0, .005, .01))
                   if -.02 <= g <= .04]
        result["sensitivity"] = {"discount_rates": rates, "terminal_growth_rates": growths,
            "value_per_share": [[round(scenario["value_per_share"], 2)
                                 if (scenario := project(book, roe, r, g, shares)) else None
                                 for g in growths] for r in rates]}
    return result
