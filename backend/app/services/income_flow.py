"""Reconciled annual income statements for Sankey / signed earnings bridges.

Only reported/derived annual USD inputs for the same fiscal period are combined.
Residuals are explicitly calculated, never presented as separately reported costs.
This view reads existing filings; it does not trigger provider requests or writes.
"""
from __future__ import annotations

import json
import math
from collections import OrderedDict
from threading import Lock

from sqlalchemy import select

from app.models import Filing, RawProviderResponse
from app.services.derivations import annual_metrics_by_year
from app.services.normalization import NORMALIZATION_VERSION, normalize_company_facts

CONCEPTS = {
    "revenue", "gross_profit", "cost_of_revenue", "operating_income",
    "research_development", "sga", "interest_expense", "pretax_income",
    "income_tax_expense", "net_income",
}
# Cache only small normalized rows, not the large SEC JSON. Content hashes prevent
# stale results after a filing refresh or collisions between databases/companies.
_PARSED: OrderedDict[tuple, list] = OrderedDict()
_LOCK = Lock()


def _supplement(session, history, raw_id):
    if raw_id is None:
        return history
    row = session.execute(select(RawProviderResponse.resource_type, RawProviderResponse.content_hash)
                          .where(RawProviderResponse.id == raw_id)).one_or_none()
    if row is None or row.resource_type != "company_facts":
        return history
    key = (row.content_hash, NORMALIZATION_VERSION)
    with _LOCK:
        found = _PARSED.get(key) if row.content_hash else None
        if found is not None:
            _PARSED.move_to_end(key)
    if found is None:
        raw = session.get(RawProviderResponse, raw_id)
        try:
            normalized = normalize_company_facts(json.loads(raw.payload), source=raw.provider)
        except (ValueError, TypeError, KeyError):
            return history
        found = [m for m in normalized.metrics if m.concept in CONCEPTS]
        if row.content_hash:
            with _LOCK:
                _PARSED[key] = found
                while len(_PARSED) > 16:
                    _PARSED.popitem(last=False)
    updated = {year: dict(metrics) for year, metrics in history.items()}
    for m in found:
        metrics = updated.get(m.fiscal_year)
        if metrics is not None and (m.concept not in metrics or metrics[m.concept].status == "missing"):
            metrics[m.concept] = m
    return updated


def company_income_flow(session, company):
    history = annual_metrics_by_year(session, company.id, latest_n=4)
    raw_id = session.execute(select(Filing.raw_response_id).where(
        Filing.company_id == company.id, Filing.raw_response_id.is_not(None)
    ).order_by(Filing.fiscal_year.desc(), Filing.id.desc()).limit(1)).scalar_one_or_none()
    history = _supplement(session, history, raw_id)
    return {"ticker": company.ticker, "periods": [
        build_income_flow(metrics, year) for year, metrics in sorted(history.items(), reverse=True)
    ]}


def build_income_flow(metrics, year):
    warnings = []

    def annual(m):
        return (m is not None and m.status in ("reported", "derived")
                and m.value is not None and math.isfinite(m.value) and m.unit == "USD"
                and m.fiscal_year == year and m.form in ("10-K", "10-K/A")
                and m.period_start is not None and m.period_end is not None
                and 300 <= (m.period_end - m.period_start).days <= 400)

    revenue = metrics.get("revenue")
    if not annual(revenue) or revenue.value < 0:
        return {"status": "unavailable", "fiscal_year": year,
                "reason": "A nonnegative reported annual revenue total in USD is required."}

    def get(name):
        m = metrics.get(name)
        if (annual(m) and m.period_start == revenue.period_start and m.period_end == revenue.period_end):
            return m.value
        if m is not None and m.value is not None:
            warnings.append(f"{name.replace('_', ' ').capitalize()} excluded: annual period, currency or quality does not match revenue.")
        return None

    values = {name: get(name) for name in CONCEPTS}
    if values["net_income"] is None or metrics["net_income"].status != "reported":
        return {"status": "unavailable", "fiscal_year": year,
                "reason": "Reported annual net income matching the revenue period is unavailable. Missing earnings are not assumed to be zero."}

    def item(name, label, value, detail=None, evidence_names=None):
        derived = detail is not None
        names = evidence_names if evidence_names is not None else [name]
        evidence = [{"concept": m.xbrl_concept, "source": m.source,
                     "accession_number": m.accession_number, "period_end": str(m.period_end)}
                    for n in names if (m := metrics.get(n)) is not None and values.get(n) is not None]
        return {"id": name, "label": label, "value": value,
                "basis": "derived" if derived else metrics[name].status,
                "detail": detail or (getattr(metrics[name], "quality_note", None) or "Annual SEC filing."),
                "evidence": evidence}

    stages = [item("revenue", "Revenue", revenue.value)]
    gross, cost = values["gross_profit"], values["cost_of_revenue"]
    if cost is not None and cost < 0:
        warnings.append("Negative cost of revenue is not treated as a normal cost breakdown.")
        cost = None
    if gross is not None and cost is not None and not math.isclose(
            revenue.value - cost, gross, rel_tol=1e-5, abs_tol=1):
        warnings.append("Reported gross profit and cost of revenue do not reconcile; the gross-profit stage is omitted.")
        gross, cost = None, None
    if gross is not None:
        stages.append(item("gross_profit", "Gross profit" if gross >= 0 else "Gross loss", gross))
    elif cost is not None:
        gross = revenue.value - cost
        stages.append(item("gross_profit", "Gross profit" if gross >= 0 else "Gross loss", gross,
                           "Revenue less cost of revenue.", ["revenue", "cost_of_revenue"]))
    else:
        warnings.append("Gross-profit breakdown unavailable; costs are reconciled to the next reported subtotal.")
    for name, label, loss_label in [("operating_income", "Operating income", "Operating loss"),
                                   ("pretax_income", "Pretax income", "Pretax loss"),
                                   ("net_income", "Net income", "Net loss")]:
        v = values[name]
        if v is not None:
            stages.append(item(name, label if v >= 0 else loss_label, v))
        else:
            warnings.append(f"{label} unavailable; the bridge skips this subtotal.")

    transitions = []
    for before, after in zip(stages, stages[1:], strict=False):
        a, b = before["id"], after["id"]
        total = before["value"] - after["value"]
        adjustments = []

        def residual(label, total=total, adjustments=adjustments, a=a, b=b):
            v = total - sum(x["value"] for x in adjustments)
            # Keep even small residuals so the underlying unrounded arithmetic reconciles.
            if v != 0:
                adjustments.append(item(f"{a}_{b}_residual", label, v,
                                        "Calculated difference between subtotals after the separately shown adjustments. Positive values reduce earnings; negative values increase earnings.",
                                        [a, b, *[x["id"] for x in adjustments]]))

        if a == "revenue" and b == "gross_profit":
            if cost is not None and total == cost:
                adjustments.append(item("cost_of_revenue", "Cost of revenue", cost))
            else:
                residual("Cost of revenue, net")
        elif b == "operating_income":
            # Without gross profit, COGS is unknown: don't pretend all costs are OpEx.
            rd, sga = values["research_development"], values["sga"]
            known = [("research_development", "Research & development", rd),
                     ("sga", "Selling, general & admin", sga)]
            if all(v is None or v >= 0 for _, _, v in known) and sum(v or 0 for _, _, v in known) <= total:
                for n, label, v in known:
                    if v is not None:
                        if n == "sga" and (metrics[n].xbrl_concept or "").split(":")[-1] == "GeneralAndAdministrativeExpense":
                            label = "General & administrative"
                        adjustments.append(item(n, label, v))
            else:
                warnings.append("R&D and SG&A cannot be separated reliably from the operating-cost total; shown as a combined amount.")
            residual("Other operating costs, net" if a == "gross_profit" else "Other costs to operating income, net")
        elif a == "operating_income" and b == "pretax_income":
            interest = values["interest_expense"]
            if interest is not None and interest >= 0:
                adjustments.append(item("interest_expense", "Interest expense", interest))
            residual("Other non-operating costs / income, net")
        elif a == "pretax_income" and b == "net_income":
            tax = values["income_tax_expense"]
            if tax is not None:
                adjustments.append(item("income_tax_expense", "Income tax" if tax >= 0 else "Income tax benefit", tax))
            residual("Other below-tax adjustments" if tax is not None else "Tax and other below-tax adjustments, net")
        else:
            residual("Other costs / income, net")
        transitions.append({"source": a, "target": b, "adjustments": adjustments})

    net_tag = metrics["net_income"].xbrl_concept or ""
    net_basis = ("Net income attributable to the parent company." if net_tag.split(":")[-1] == "NetIncomeLoss"
                 else "Consolidated net income, including noncontrolling interests where reported.")
    return {"status": "available", "fiscal_year": year, "period_start": str(revenue.period_start),
            "period_end": str(revenue.period_end), "currency": "USD", "stages": stages,
            "transitions": transitions, "warnings": warnings, "net_income_basis": net_basis,
            "net_margin": values["net_income"] / revenue.value if revenue.value > 0 else None,
            "mode": "bridge" if any(s["value"] < 0 for s in stages) else "sankey"}
