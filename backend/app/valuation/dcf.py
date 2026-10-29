"""Consolidated FCFF fallback for cash-generative operating companies.

US-GAAP CFO already includes operating costs, taxes and working-capital changes.
FCFF = CFO - capex + after-tax interest paid - after-tax investment interest income.
Interest expense is a disclosed proxy when cash interest is unavailable. No drug rNPV,
extra SG&A deduction or pipeline analog is added to this whole-company value.
"""
from __future__ import annotations

import json
import math
from collections import OrderedDict
from datetime import date
from statistics import median
from threading import Lock

from sqlalchemy import select

from app.models import RawProviderResponse
from app.services.cache_service import CacheService
from app.services.normalization import (
    DEBT_FREE_CONCEPT,
    NORMALIZATION_VERSION,
    normalize_company_facts,
)

FORECAST_YEARS = 5
METHOD = (
    "Whole-company DCF: normalize free cash flow to the firm using the median available "
    "annual cash-flow margin (up to three years), applied to latest revenue. Forecast five "
    "annual periods, fading initial growth to terminal growth. Discount FCFF and a Gordon-growth "
    "terminal value at WACC, then add reported liquidity and subtract book debt. "
    "Drug rNPV and pipeline estimates are not added. This is a scenario, not a forecast guarantee."
)


def number(metrics, name):
    m = metrics.get(name)
    if (m is None or m.status not in ("reported", "derived") or m.value is None
            or not math.isfinite(m.value)):
        return None
    return m.value


_INTEREST_CONCEPTS = ("interest_expense", "interest_paid", "interest_income")
# Stored payloads are content-addressed and never rewritten, so parsed interest rows are
# keyed by content hash (row ids repeat across databases). A large filer's company facts
# run to tens of MB; this keeps re-parsing to once per payload per process.
_INTEREST_CACHE: OrderedDict[str, list] = OrderedDict()
_INTEREST_CACHE_SIZE = 32
_INTEREST_LOCK = Lock()


def _interest_metrics(session, raw_id) -> list:
    row = session.execute(select(RawProviderResponse.resource_type, RawProviderResponse.content_hash)
                          .where(RawProviderResponse.id == raw_id)).one_or_none()
    if row is None or row.resource_type != "company_facts":
        return []
    if row.content_hash:
        with _INTEREST_LOCK:
            if (hit := _INTEREST_CACHE.get(row.content_hash)) is not None:
                _INTEREST_CACHE.move_to_end(row.content_hash)
                return hit
    raw = session.get(RawProviderResponse, raw_id)
    try:
        normalized = normalize_company_facts(json.loads(raw.payload), source=raw.provider)
    except (ValueError, TypeError, KeyError):
        return []
    found = [m for m in normalized.metrics if m.concept in _INTEREST_CONCEPTS]
    if row.content_hash:
        with _INTEREST_LOCK:
            _INTEREST_CACHE[row.content_hash] = found
            while len(_INTEREST_CACHE) > _INTEREST_CACHE_SIZE:
                _INTEREST_CACHE.popitem(last=False)
    return found


def supplement_interest(session, history, raw_id, company_id=None):
    """Upgrade old normalized rows in memory from their own stored filing; no HTTP or writes.

    Skipped when the company's rows were already normalized from this payload at the
    current version: they then carry every interest concept the filing reports.
    """
    if raw_id is None:
        return history
    if company_id is not None and CacheService(session).get("normalization_version", str(company_id)) == {
            "raw_id": raw_id, "version": NORMALIZATION_VERSION}:
        return history
    found = _interest_metrics(session, raw_id)
    if not found:
        return history
    updated = {year: dict(metrics) for year, metrics in history.items()}
    for m in found:
        metrics = updated.get(m.fiscal_year)
        if metrics is not None and (m.concept not in metrics or metrics[m.concept].status == "missing"):
            metrics[m.concept] = m
    return updated


def metric_evidence(metrics, names):
    return {name: {"value": m.value, "source": m.source, "concept": m.xbrl_concept,
                   "fiscal_year": m.fiscal_year, "period_end": str(m.period_end),
                   "accession_number": m.accession_number}
            for name in names if (m := metrics.get(name)) is not None}


def annual_cash_flow(metrics, year):
    warnings = []
    required = ("revenue", "operating_cash_flow", "capex")
    for name in required:
        m = metrics.get(name)
        if (number(metrics, name) is None or m.fiscal_year != year or m.unit != "USD"
                or m.form not in ("10-K", "10-K/A") or m.period_start is None or m.period_end is None
                or not 300 <= (m.period_end - m.period_start).days <= 400):
            return None, [f"FY{year}: usable annual US-GAAP {name.replace('_', ' ')} is required."]
    end = metrics["revenue"].period_end
    if any(metrics[name].period_end != end for name in required):
        return None, [f"FY{year}: cash flow, capex and revenue periods do not match."]
    revenue, ocf, capex = (number(metrics, name) for name in required)
    if revenue <= 0 or capex < 0:
        return None, [f"FY{year}: positive revenue and nonnegative reported capex are required."]

    def aligned(name):
        m = metrics.get(name)
        return (number(metrics, name) if m is not None and m.fiscal_year == year
                and m.period_end == end and m.unit == "USD" and m.period_start is not None
                and 300 <= (m.period_end - m.period_start).days <= 400
                and m.form in ("10-K", "10-K/A") else None)

    interest = aligned("interest_paid")
    interest_basis = "interest_paid"
    if interest is None:
        interest = aligned("interest_expense")
        interest_basis = "interest_expense"
        if interest is not None:
            warnings.append(f"FY{year}: interest expense proxies cash interest paid.")
    debt = metrics.get("total_debt")
    if (interest is None and debt is not None and debt.xbrl_concept == DEBT_FREE_CONCEPT
            and debt.value == 0 and debt.fiscal_year == year and debt.period_end == end):
        # Zero on evidence: the year's 10-K tags its liabilities and no borrowing or interest.
        interest, interest_basis = 0.0, "debt_free"
        warnings.append(f"FY{year}: no borrowing or interest is tagged, so interest is zero on that evidence.")
    if interest is None or interest < 0:
        return None, [f"FY{year}: reported interest paid or expense is required; missing interest is not zero."]
    income = aligned("interest_income")
    if income is None:
        income = 0.0
        warnings.append(f"FY{year}: investment interest income is unavailable; no adjustment is made.")
    if income < 0:
        return None, [f"FY{year}: investment interest income is inconsistent."]
    pretax, tax_expense = aligned("pretax_income"), aligned("income_tax_expense")
    tax = tax_expense / pretax if pretax is not None and pretax > 0 and tax_expense is not None else None
    if tax is None or not 0 <= tax <= 0.35:
        tax = 0.21 if pretax is not None and pretax > 0 else 0.0
        tax_basis = "assumed"
        warnings.append(f"FY{year}: tax adjustment uses an assumed {tax:.0%}; effective tax is unavailable or unusual.")
    else:
        tax_basis = "reported_effective_rate"
    fcff = ocf - capex + (interest - income) * (1 - tax)
    return {"fiscal_year": year, "period_end": end.isoformat(), "revenue": revenue,
            "operating_cash_flow": ocf, "capex": capex, "interest": interest,
            "interest_basis": interest_basis, "interest_income": income, "tax_rate": tax,
            "tax_basis": tax_basis, "fcff": fcff, "fcff_margin": fcff / revenue,
            "sources": metric_evidence(metrics, (*required, "total_debt" if interest_basis == "debt_free" else interest_basis, "interest_income",
                                                  "pretax_income", "income_tax_expense"))}, warnings


def project(base_fcff, growth, terminal_growth, rate, net_cash, shares):
    if not math.isfinite(rate) or rate <= terminal_growth or rate <= 0:
        return None
    flows = []
    flow = base_fcff
    for period in range(1, FORECAST_YEARS + 1):
        step_growth = growth + (terminal_growth - growth) * (period - 1) / (FORECAST_YEARS - 1)
        flow *= 1 + step_growth
        flows.append({"period": period, "growth_rate": step_growth, "fcff": flow,
                      "present_value": flow / (1 + rate) ** period})
    forecast_pv = sum(row["present_value"] for row in flows)
    terminal = flow * (1 + terminal_growth) / (rate - terminal_growth)
    terminal_pv = terminal / (1 + rate) ** FORECAST_YEARS
    enterprise = forecast_pv + terminal_pv
    equity = enterprise + net_cash
    return {"years": flows, "forecast_present_value": forecast_pv, "terminal_value": terminal,
            "terminal_present_value": terminal_pv, "enterprise_value": enterprise,
            "terminal_value_share": terminal_pv / enterprise,
            "equity_value": equity, "value_per_share": equity / shares}


def value_dcf(history, rate, *, growth_rate=None, terminal_growth_rate=0.02,
              include_sensitivity=False, as_of=None, industry=None, growth_basis="override"):
    """`growth_basis` labels a supplied `growth_rate`: a user override, or a subgroup driver."""
    today = as_of or date.today()
    result = {"status": "unavailable", "reason": None, "warnings": [], "history": [],
              "method": METHOD, "sensitivity": None, "forecast_years": FORECAST_YEARS}

    def unavailable(reason):
        return {**result, "reason": reason}

    if not history:
        return unavailable("Annual financial statements are required for DCF.")
    if any(term in (industry or "").casefold()
           for term in ("bank", "insurance", "credit institution", "medical service plans")):
        return unavailable("This operating-company DCF does not support financial institutions.")
    latest_year = max(history)
    metrics = history[latest_year]
    current, warnings = annual_cash_flow(metrics, latest_year)
    result["warnings"].extend(warnings)
    if current is None:
        return unavailable(" ".join(warnings))
    end = date.fromisoformat(current["period_end"])
    if not 0 <= (today - end).days <= 550:
        return unavailable("Latest annual cash flows are future-dated or more than 18 months old. Refresh financials.")
    rows = [current]
    for year in range(latest_year - 1, latest_year - 3, -1):
        if year not in history:
            continue
        row, warnings = annual_cash_flow(history[year], year)
        result["warnings"].extend(warnings)
        if row is not None:
            rows.append(row)
    rows.sort(key=lambda row: row["fiscal_year"])
    result["history"] = rows
    margin = median(row["fcff_margin"] for row in rows)
    base = current["revenue"] * margin
    if current["fcff"] <= 0 or base <= 0:
        return unavailable("Reported and normalized free cash flow must be positive. A cash-burning business needs an explicit turnaround forecast.")

    cash_key = "liquidity" if number(metrics, "liquidity") is not None else "cash"
    for name in (cash_key, "total_debt", "shares_outstanding"):
        m = metrics.get(name)
        if (number(metrics, name) is None or m.fiscal_year != latest_year or m.period_end is None
                or number(metrics, name) < 0
                or m.unit != ("shares" if name == "shares_outstanding" else "USD")
                or (name != "shares_outstanding" and m.period_end != end)
                or (name == "shares_outstanding" and not 0 <= (today - m.period_end).days <= 550)):
            return unavailable(f"A usable {name.replace('_', ' ')} value from the latest reporting period is required.")
    shares = number(metrics, "shares_outstanding")
    if shares <= 0:
        return unavailable("Positive shares outstanding are required.")
    cash, debt = number(metrics, cash_key), number(metrics, "total_debt")
    net_cash = cash - debt
    historical_growth = ((current["revenue"] / rows[0]["revenue"]) **
                         (1 / (latest_year - rows[0]["fiscal_year"])) - 1 if len(rows) > 1 else None)
    growth = (max(-0.10, min(0.10, historical_growth)) if historical_growth is not None else 0.0)
    if growth_rate is not None:
        growth = growth_rate
    if not math.isfinite(growth) or not -0.5 <= growth <= 0.5 or not math.isfinite(terminal_growth_rate) or not -0.02 <= terminal_growth_rate <= 0.04:
        return unavailable("Growth assumptions are outside the supported range.")
    result.update(base_fcff=base, normalized_fcff_margin=margin, growth_rate=growth,
                  growth_basis=growth_basis if growth_rate is not None else "revenue_cagr_capped_at_10pct",
                  historical_revenue_growth=historical_growth, terminal_growth_rate=terminal_growth_rate,
                  discount_rate=rate, fiscal_year=latest_year, net_cash=net_cash, liquidity=cash,
                  total_debt=debt, shares_outstanding=shares,
                  balance_sheet_sources=metric_evidence(metrics, (cash_key, "total_debt", "shares_outstanding")))
    outcome = project(base, growth, terminal_growth_rate, rate, net_cash, shares)
    if outcome is None:
        return unavailable("WACC must exceed terminal growth; adjust the assumptions to calculate DCF.")
    if len(rows) < 3:
        result["warnings"].append(f"Only {len(rows)} usable year(s) support the cash-flow margin; normalization is limited.")
    if historical_growth is None:
        result["warnings"].append("No comparable revenue history; initial growth defaults to 0%.")
    result["warnings"].extend([
        "Growth and stable cash conversion are assumptions, not management guidance. Future reinvestment is implicit in the historical cash-flow margin.",
        "Reported liquidity is treated as non-operating cash; book debt proxies market debt. Interest income uses an accounting proxy. Noncontrolling interests and preferred equity are not separately modeled.",
        "Historical cash flows may include one-offs and stock-based compensation. The model does not separately forecast acquisitions, dilution or a restructuring.",
    ])
    if outcome["terminal_value_share"] > 0.7:
        result["warnings"].append("More than 70% of enterprise value comes from the terminal value; review WACC and terminal growth sensitivity.")
    result.update(outcome, status="available")
    if include_sensitivity:
        rates = [round(rate + step, 6) for step in (-.02, -.01, 0, .01, .02)]
        growths = [round(terminal_growth_rate + step, 6) for step in (-.01, -.005, 0, .005, .01)]
        rates = [r for r in rates if r > 0]
        growths = [g for g in growths if -.02 <= g <= .04]
        result["sensitivity"] = {"discount_rates": rates, "terminal_growth_rates": growths,
            "value_per_share": [[round(scenario["value_per_share"], 2)
                                 if (scenario := project(base, growth, g, r, net_cash, shares)) else None
                                 for g in growths] for r in rates]}
    return result
