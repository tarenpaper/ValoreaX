"""Reconcile the drug model's scope to the company's reported annual revenue.

Revenue coverage is a necessary guard, not proof that every future programme is known.
The 95% floor is an explicit model policy (not an accounting materiality standard).
Overrides change projections, never the reported revenue used to prove coverage.

A clinical-stage company often reports grant, service or milestone income with no product
sales. That revenue is not a drug line, so it can never be covered. It is exempt only when
the company has no product or royalty line at all (excluded rows count, so excluding a
drug cannot unlock it) and spends more on R&D than it earns: a large business that simply
does not break revenue down by product stays blocked.

Between 50% and 95% coverage the remaining revenue is filled in on comparables: the
median value-to-sales multiple of the company's own established, valued marketed drugs.
They are its closest comparables (same economics, same discount rate, no terminal value)
and the multiple is net of their selling costs, so the filled revenue's selling costs are
not charged again as overhead. Below 50% the headline would mostly be comparables rather
than drugs, so company value stays withheld.
"""
from __future__ import annotations

import math
from statistics import median

from app.services.drug_assets import ESTABLISHED_YEARS

MIN_REVENUE_COVERAGE = 0.95
RECONCILIATION_TOLERANCE = 0.005  # rounded filing amounts, not permission to double count
COMMERCIAL_KINDS = ("marketed", "royalty")
MIN_DRUG_COVERAGE = 0.50


def _reported(metrics, name):
    metric = metrics.get(name)
    return (metric.value if metric is not None and metric.status != "missing"
            and metric.value is not None and math.isfinite(metric.value) else None)


def comparable_multiples(built, results) -> list[dict]:
    """Value-to-sales of each established, valued, current marketed product."""
    found = []
    for (asset, provenance), result in zip(built, results, strict=True):
        values = provenance.get("values") or {}
        if (asset.kind == "marketed" and result.rnpv is not None and result.rnpv > 0
                and asset.base_revenue > 0 and not values.get("retired_from_filing")
                and len(values.get("years_reported") or []) >= ESTABLISHED_YEARS):
            found.append({"name": asset.name, "multiple": result.rnpv / asset.base_revenue})
    return found


def gap_fill_value(built, results, gap_revenue) -> float | None:
    """Gap revenue at the median comparable multiple; None when there is no comparable."""
    multiples = [c["multiple"] for c in comparable_multiples(built, results)]
    return gap_revenue * median(multiples) if multiples else None


def assess_coverage(metrics, built, results, excluded_kinds=()) -> dict:
    """`excluded_kinds` are the kinds of the company's excluded drug rows."""
    metric = metrics.get("revenue")
    revenue = _reported(metrics, "revenue")
    year = metric.fiscal_year if metric is not None else None
    modeled = 0.0
    seen = set()
    duplicate = False
    has_current_sales = False
    omitted = []
    for (asset, provenance), result in zip(built, results, strict=True):
        if asset.kind not in COMMERCIAL_KINDS:
            continue
        reported = provenance["extracted"]
        amount = reported.get("base_revenue")
        has_current_sales = has_current_sales or (result.rnpv is not None and asset.base_revenue > 0)
        reason = None
        if result.rnpv is None:
            reason = result.unvalued_reason
        elif reported.get("fiscal_year") != year or year is None:
            reason = "Product revenue does not match the company's fiscal year."
        elif amount is None or not math.isfinite(amount) or amount < 0:
            reason = "No usable reported revenue; an override cannot establish filing coverage."
        elif any(marker in (reported.get("geography_basis") or "")
                 for marker in ("partial", "regions_unverified")):
            reason = "The product's worldwide revenue is not reconciled."
        identity = provenance.get("xbrl_member") or asset.name.casefold().strip()
        if reason:
            omitted.append({"name": asset.name, "reason": reason})
        elif identity in seen:
            duplicate = True
            omitted.append({"name": asset.name, "reason": "The same revenue line appears more than once."})
        else:
            seen.add(identity)
            modeled += amount

    fraction = modeled / revenue if revenue is not None and revenue > 0 else None
    research = _reported(metrics, "research_development")
    pre_commercial = (revenue is not None and revenue > 0 and research is not None
                      and research > revenue
                      and not any(asset.kind in COMMERCIAL_KINDS for asset, _ in built)
                      and not any(kind in COMMERCIAL_KINDS for kind in excluded_kinds))
    allowed = False
    gap_fill = None
    if revenue is None or revenue < 0 or year is None:
        status = "unknown"
        note = "Company value is unavailable because annual revenue cannot be reconciled to the drug model."
    elif duplicate or (revenue == 0 and has_current_sales) or (
            fraction is not None and fraction > 1 + RECONCILIATION_TOLERANCE):
        status = "inconsistent"
        note = "Company value is unavailable because modeled revenue overlaps or exceeds the reported company total."
    elif revenue == 0:
        status = "pre_revenue"
        allowed = True
        note = "No reported revenue to reconcile; value depends on the included pipeline and its disclosed assumptions."
    elif pre_commercial:
        status = "pre_commercial"
        allowed = True
        note = (f"No product sales are reported; FY{year} revenue is below R&D spending and is "
                "treated as non-product income (grants, services or milestones). It is not "
                "valued separately; value depends on the included pipeline.")
    elif fraction < MIN_REVENUE_COVERAGE:
        comparables = comparable_multiples(built, results) if fraction >= MIN_DRUG_COVERAGE else []
        if comparables:
            status = "gap_filled"
            allowed = True
            gap = revenue - modeled
            multiple = median(c["multiple"] for c in comparables)
            gap_fill = {"revenue": gap, "multiple": multiple, "value": gap * multiple,
                        "basis": "own_marketed_median", "comparables": comparables}
            note = (f"The drug model covers {fraction:.1%} of FY{year} revenue. The remaining "
                    f"{1 - fraction:.1%} is valued at {multiple:.2f}× sales, the median value-to-sales "
                    f"of {len(comparables)} established marketed product(s) of this company. It is an "
                    "estimate on comparables, not a drug model, and is shown on its own line.")
        else:
            status = "incomplete"
            why = (f"below the {MIN_DRUG_COVERAGE:.0%} needed to fill the rest on comparables"
                   if fraction < MIN_DRUG_COVERAGE else
                   "and no established marketed product is available as a comparable")
            note = (f"The drug model covers {fraction:.1%} of FY{year} revenue, {why}. Company value is "
                    "withheld because the remaining businesses are not valued. Their operating costs "
                    "cannot be charged to this partial drug model.")
    else:
        status = "covered"
        allowed = True
        note = (f"Included assets reconcile to {fraction:.1%} of FY{year} revenue. "
                "Revenue coverage does not establish completeness of the future pipeline.")
    return {"status": status, "company_value_allowed": allowed, "fiscal_year": year,
            "reported_revenue": revenue, "modeled_revenue": modeled,
            "unmodeled_revenue": max(0.0, revenue - modeled) if revenue is not None and revenue >= 0 else None,
            "revenue_fraction": fraction, "minimum_revenue_fraction": MIN_REVENUE_COVERAGE,
            "minimum_drug_fraction": MIN_DRUG_COVERAGE, "gap_fill": gap_fill,
            "omitted": omitted, "note": note}
