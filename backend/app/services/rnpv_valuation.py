"""Value a company from its stored drugs and its SEC cost structure.

The engine in `rnpv.py` is pure; this module supplies it with real inputs: each drug's
extracted values merged with any overrides, and the company's own margins, tax rate and
balance sheet from normalized SEC metrics.

Every input carries a provenance label so the dashboard can show where a number came from:
`sec` (reported), `sec_quoted` (quoted from the filing text), `derived`, `benchmark`, or
`override`.
"""
from __future__ import annotations

import hashlib
import json
import math
from dataclasses import asdict
from datetime import date

from sqlalchemy import select

from app.models import Filing, MarketPrice
from app.services.backlog import backlog_growth
from app.services.biotech_profile import cash_and_burn
from app.services.cache_service import CacheService
from app.services.catalyst_tree import catalyst_tree, next_catalyst
from app.services.dcf import supplement_interest, value_dcf
from app.services.derivations import annual_metrics_by_year, latest_annual_metrics
from app.services.drug_assets import CONTINUING_VALUE_ELIGIBLE, ESTABLISHED_YEARS
from app.services.financing import financing_adjustment
from app.services.installed_base import growth_driver, stored_extraction
from app.services.product_revenue import non_drug_reason
from app.services.residual_income import value_residual_income
from app.services.rnpv import Asset, Economics, aggregate, project_asset, sensitivity
from app.services.rnpv_benchmarks import (
    CONTINUING_VALUE_HAIRCUT,
    DEFAULT_COMMERCIAL_COST_RATE,
    DEFAULT_DEVELOPMENT_COST_PER_YEAR,
    DEFAULT_GROSS_MARGIN,
    EXCLUSIVITY_YEARS_FROM_LAUNCH,
    HORIZON_YEARS,
    MAX_EFFECTIVE_TAX_RATE,
    US_STATUTORY_TAX_RATE,
    YEARS_TO_PEAK,
    development_cost_for,
)
from app.services.subgroup import DCF, RESIDUAL_INCOME, classify
from app.services.valuation_coverage import assess_coverage, gap_fill_value


def _value(metrics, concept):
    metric = metrics.get(concept)
    return metric.value if metric is not None and metric.value is not None and metric.status != "missing" else None


def company_economics(metrics) -> tuple[Economics, dict]:
    """Cost structure from SEC metrics, with a provenance note per input."""
    revenue = _value(metrics, "revenue") or 0.0
    cost_of_revenue = _value(metrics, "cost_of_revenue")
    sga = _value(metrics, "sga")
    research = _value(metrics, "research_development") or 0.0
    tax_expense = _value(metrics, "income_tax_expense")
    pretax = _value(metrics, "pretax_income")

    sources = {}
    if revenue > 0 and cost_of_revenue is not None:
        gross_margin = max(0.0, min(0.95, 1 - cost_of_revenue / revenue))
        sources["gross_margin"] = "derived"
    else:
        gross_margin = DEFAULT_GROSS_MARGIN
        sources["gross_margin"] = "benchmark"

    if revenue > 0 and sga is not None:
        commercial = max(0.0, min(0.6, sga / revenue))
        sources["commercial_cost_rate"] = "derived"
    else:
        commercial = DEFAULT_COMMERCIAL_COST_RATE
        sources["commercial_cost_rate"] = "benchmark"

    if pretax and pretax > 0 and tax_expense is not None:
        tax = max(0.0, min(MAX_EFFECTIVE_TAX_RATE, tax_expense / pretax))
        sources["tax_rate"] = "derived"
    else:
        tax = US_STATUTORY_TAX_RATE
        sources["tax_rate"] = "benchmark"

    # Development cost is per programme by phase (see `rnpv_benchmarks`), not a share of
    # the company's R&D budget. R&D beyond the modelled programmes is not subtracted: the
    # model also omits the future programmes it will create.
    sources["development_cost_per_year"] = "benchmark"
    return (Economics(gross_margin, commercial, tax, DEFAULT_DEVELOPMENT_COST_PER_YEAR),
            {"sources": sources, "revenue": revenue, "sga": sga, "research_development": research,
             "research_development_note": (
                 "Reported R&D is shown for context. Each modeled program is charged the "
                 "published annual cost for its phase instead, and unallocated R&D is not "
                 "subtracted.")})


def overhead_per_year(metrics, assets: list[Asset], commercial_rate: float,
                      comparable_revenue: float = 0.0) -> float:
    """Corporate overhead: selling and admin spending not already charged to a drug.

    `comparable_revenue` is revenue valued on comparables: its multiple is net of selling
    costs, so those costs are not overhead either.
    """
    sga = _value(metrics, "sga") or 0.0
    marketed = sum(a.base_revenue for a in assets if a.kind == "marketed")
    allocated = (marketed + comparable_revenue) * commercial_rate
    return max(0.0, sga - allocated)


def _merged(row) -> dict:
    extracted = json.loads(row.extracted) if row.extracted else {}
    overrides = json.loads(row.overrides) if row.overrides else {}
    return {**extracted, **overrides}, extracted, overrides


def build_asset(row, start_year: int) -> tuple[Asset, dict]:
    """One stored drug as an engine input, plus the provenance of each value."""
    values, extracted, overrides = _merged(row)
    reason = values.get("unvalued_reason")
    # An explicit user estimate can supply what extraction could not derive.
    if row.kind == "pipeline" and {"peak_sales", "probability"} & overrides.keys():
        reason = None
    if values.get("retired_from_filing"):
        reason = "This asset is absent from the latest successfully processed filing."
    # Protect existing database rows immediately, before the next SEC re-sync. Projection
    # overrides cannot turn a diagnostic test or a medical device into a drug.
    if non_drug := non_drug_reason(row.name, row.xbrl_member):
        reason = non_drug
    launch_year = values.get("launch_year") or start_year
    loe_year = values.get("loe_year")
    assumed_loe = False
    if row.kind == "pipeline":
        if values.get("peak_sales") is None:
            reason = reason or "No peak sales could be derived for this program."
        if values.get("probability") is None:
            reason = reason or "No published success rate applies to this stage."
        if loe_year is None:
            # A drug still in development has no patent table entry. Holding sales flat to
            # the end of the horizon instead would be a perpetual-value assumption.
            loe_year = launch_year + EXCLUSIVITY_YEARS_FROM_LAUNCH
            assumed_loe = True
    asset = Asset(
        name=row.name, kind=row.kind,
        base_revenue=values.get("base_revenue") or 0.0,
        peak_sales=values.get("peak_sales"),
        launch_year=launch_year,
        years_to_peak=values.get("years_to_peak") or YEARS_TO_PEAK,
        loe_year=loe_year,
        probability=values.get("probability") if values.get("probability") is not None else 1.0,
        growth_rate=values.get("growth_rate") or 0.0,
        growth_years=values.get("growth_years") or 3,
        modality=values.get("modality") or row.modality,
        unvalued_reason=reason,
        base_revenue_year=values.get("fiscal_year"),
        development_cost_per_year=(development_cost_for(row.phase)
                                   if row.kind == "pipeline" else 0.0),
    )
    provenance = {
        "id": row.id, "key": row.key, "indication": row.indication, "phase": row.phase,
        "origin": row.origin, "included": row.included, "xbrl_member": row.xbrl_member,
        "overrides": sorted(overrides), "values": values, "extracted": extracted,
        "sources": {field: ("override" if field in overrides else default)
                    for field, default in (("base_revenue", "sec"), ("growth_rate", "derived"),
                                           ("peak_sales", "derived"), ("probability", "benchmark"),
                                           ("launch_year", "benchmark"), ("years_to_peak", "benchmark"),
                                           ("loe_year", "sec_quoted"), ("modality", "benchmark"),
                                           ("development_cost_per_year", "benchmark"))},
    }
    if "modality" not in overrides and extracted.get("modality_quote"):
        provenance["sources"]["modality"] = "sec_quoted"
    if assumed_loe:
        provenance["sources"]["loe_year"] = "benchmark"
        provenance["loe_note"] = (
            f"The filing states no expiry for a drug still in development, so exclusivity is "
            f"assumed to run {EXCLUSIVITY_YEARS_FROM_LAUNCH} years from launch, to "
            f"{asset.loe_year}.")
    elif asset.loe_year is None:
        provenance["loe_note"] = ("No exclusivity date was found in the filing, so sales are held "
                                  "flat to the end of the projection.")
    return asset, provenance


def _median(values: list[float]) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    middle = len(ordered) // 2
    return ordered[middle] if len(ordered) % 2 else (ordered[middle - 1] + ordered[middle]) / 2


def continuing_value(built, results, economics, discount_rate, start_year, horizon) -> dict:
    """Value the programmes the filing gives no population for, on a weaker analog.

    Most large pharma discloses no patient populations at all — Lilly's 10-K contains none,
    so nine Phase 3 programmes come back worth nothing. That is a gap in disclosure, not in
    the pipeline, and recording it as zero understates those companies systematically.

    The stand-in is the company's own *median* marketed product, halved: a successful
    programme is assumed to sell like a typical drug of this company's, not like its
    flagship. It is still risk-weighted by phase and still ends at a patent cliff, so it is
    a sum of finite drug models rather than a terminal value — and it is reported on its own
    line so drug value stays the number the filings support.

    Programmes excluded for cannibalisation or for having no published success rate get
    nothing: those are real absences of value, not undisclosed ones.
    """
    # Only *established* products, on the same three-year rule the population analog uses.
    # A drug in its launch year earns a fraction of what it eventually will, so including
    # one drags the median far below any plausible peak: Vertex's median across all four
    # products is $0.5B, because Casgevy and Journavx have barely started selling.
    marketed = [asset.base_revenue for asset, provenance in built
                if asset.kind == "marketed" and asset.base_revenue > 0
                and not asset.unvalued_reason
                and len(provenance["values"].get("years_reported") or []) >= ESTABLISHED_YEARS]
    analog = _median(marketed)
    eligible = [(asset, provenance) for (asset, provenance), result in zip(built, results, strict=True)
                if result.rnpv is None
                and (provenance["values"].get("unvalued_code") in CONTINUING_VALUE_ELIGIBLE)
                and provenance["values"].get("probability") is not None
                and not non_drug_reason(asset.name, provenance.get("xbrl_member"))
                # A programme the latest filing no longer names is not undisclosed, it is
                # gone. Its stored code would otherwise still make it eligible.
                and not provenance["values"].get("retired_from_filing")]

    detail = {"value": 0.0, "programmes": [], "abandoned": 0, "analog_peak_sales": analog,
              "basis": "company_median_product", "haircut": CONTINUING_VALUE_HAIRCUT}
    if analog is None or not eligible:
        detail["note"] = (
            "No program needed a stand-in." if not eligible else
            "This company has no established marketed product to use as an analog, so its "
            "undisclosed programs stay at no value.")
        return detail

    peak = analog * CONTINUING_VALUE_HAIRCUT
    total = 0.0
    abandoned = 0
    for asset, provenance in eligible:
        stand_in = Asset(**{**asdict(asset), "peak_sales": peak, "unvalued_reason": None})
        result = project_asset(stand_in, economics, discount_rate, start_year, horizon)
        if result.rnpv is None:
            continue
        # A programme worth less than it costs to finish would be discontinued rather than
        # funded to the end, so its downside is bounded at zero. Counting it as negative
        # would also make an undisclosed pipeline *subtract* from a company's value, which
        # is the opposite of what this line exists to correct.
        if result.rnpv <= 0:
            abandoned += 1
            continue
        total += result.rnpv
        detail["programmes"].append({
            "name": asset.name, "phase": provenance.get("phase"),
            "probability": asset.probability, "rnpv": round(result.rnpv, 2),
            "assumed_peak_sales": peak,
        })
    detail["value"] = total
    detail["abandoned"] = abandoned
    dropped = (f" {abandoned} more would cost more to finish than a median drug returns, so "
               f"they are treated as discontinued rather than counted against the company."
               if abandoned else "")
    count = len(detail['programmes'])
    detail["note"] = (
        f"{count} program{'' if count == 1 else 's'} the filing gives no patient population "
        f"for, valued on this company's median marketed product "
        f"(${analog / 1e9:,.1f}B) halved. A weaker basis than a disclosed population, so it "
        f"is kept out of drug value and can be switched off.{dropped}")
    return detail


SOTP_CACHE_TTL = 3600
SOTP_CACHE_NS = "sotp_valuation"
SOTP_MODEL_VERSION = 9


def _sotp_cache_key(company, metrics, quote, discount_rate, start_year, horizon,
                    include_sensitivity, include_continuing_value, history, raw_id,
                    dcf_growth_rate, dcf_terminal_growth_rate, subgroup=None,
                    cost_of_equity=None, extras=None) -> str:
    """Hash of every input that changes the projection, fits in cache_entries.key."""
    payload = {
        "model_version": SOTP_MODEL_VERSION,
        "as_of": date.today().isoformat(),
        "dcf": [dcf_growth_rate, dcf_terminal_growth_rate, raw_id, company.industry],
        "history": [[year, [[c, m.value, m.status, str(m.period_start), str(m.period_end),
                             m.unit, m.form, m.xbrl_concept, m.source, m.accession_number]
                            for c, m in sorted(rows.items())]] for year, rows in sorted(history.items())],
        "id": company.id,
        "start_year": start_year,
        "horizon": horizon,
        "rate": round(discount_rate, 6),
        "sensitivity": include_sensitivity,
        "continuing": include_continuing_value,
        "subgroup": subgroup,
        "cost_of_equity": None if cost_of_equity is None else round(cost_of_equity, 6),
        "extras": extras,
        "assets": [
            [row.id, bool(row.included), row.name, row.kind, row.xbrl_member,
             row.phase, row.modality, row.extracted or "", row.overrides or ""]
            for row in sorted(company.drug_assets, key=lambda r: r.id or 0)
        ],
        "metrics": [[c, m.value, m.fiscal_year, m.status] for c, m in sorted(metrics.items())],
        "price": [quote.date.isoformat(), quote.close] if quote else None,
    }
    return hashlib.sha256(json.dumps(payload, separators=(",", ":")).encode()).hexdigest()


def value_company(session, company, discount_rate: float | None = None,
                  start_year: int | None = None, horizon: int = HORIZON_YEARS,
                  include_sensitivity: bool = False,
                  include_continuing_value: bool = True,
                  dcf_growth_rate: float | None = None,
                  dcf_terminal_growth_rate: float = 0.02,
                  subgroup: str | None = None) -> dict:
    """Value one company on the method its subgroup calls for, with inputs and provenance.

    Drug developers get the sum-of-the-parts rNPV, falling back to a whole-company DCF when
    the drugs cannot support a value. Medtech, tools and services get the DCF as their
    headline, and managed care gets residual income; drug rNPV is never substituted for
    either. `subgroup` overrides the classifier.
    """
    start_year = start_year or date.today().year
    metrics = latest_annual_metrics(session, company.id)
    # Four years: residual income needs an opening balance for each of three returns on
    # equity. The DCF reads only the latest three.
    history = annual_metrics_by_year(session, company.id, latest_n=4)
    raw_id = session.execute(select(Filing.raw_response_id).where(
        Filing.company_id == company.id, Filing.raw_response_id.is_not(None)
    ).order_by(Filing.fiscal_year.desc(), Filing.id.desc()).limit(1)).scalar_one_or_none()
    quote = session.execute(select(MarketPrice).where(
        MarketPrice.company_id == company.id, MarketPrice.date <= date.today()
    ).order_by(MarketPrice.date.desc()).limit(1)).scalar_one_or_none()
    from app.services.wacc import company_wacc
    wacc = company_wacc(session, company, metrics, quote)
    rate_mode = "automatic" if discount_rate is None else "manual"
    discount_rate = wacc["rate"] if discount_rate is None else discount_rate
    # Residual income discounts at the cost of equity, not WACC. A manual rate is taken as it.
    cost_of_equity = wacc["cost_of_equity"] if rate_mode == "automatic" else discount_rate
    catalysts = sorted(company.catalysts, key=lambda e: e.id or 0)
    installed = stored_extraction(CacheService(session), company)
    key = _sotp_cache_key(
        company, metrics, quote, discount_rate, start_year, horizon,
        include_sensitivity, include_continuing_value, history, raw_id,
        dcf_growth_rate, dcf_terminal_growth_rate, subgroup, cost_of_equity,
        extras={"catalysts": [[e.id, e.drug_program, e.event_type, str(e.expected_date), e.outcome]
                              for e in catalysts],
                "installed_base": installed},
    )

    def compute() -> dict:
        rows = [row for row in company.drug_assets if row.included]
        excluded_rows = [row for row in company.drug_assets if not row.included]
        excluded = [row.name for row in excluded_rows]

        classification = classify(company, metrics, company.drug_assets, subgroup)
        dcf_primary = classification["method"] == DCF
        residual_primary = classification["method"] == RESIDUAL_INCOME
        built = [build_asset(row, start_year) for row in rows]
        assets = [asset for asset, _ in built]
        economics, economics_detail = company_economics(metrics)

        liquidity = _value(metrics, "liquidity") or _value(metrics, "cash") or 0.0
        net_cash = liquidity - (_value(metrics, "total_debt") or 0.0)
        shares = _value(metrics, "shares_outstanding")

        results = [project_asset(asset, economics, discount_rate, start_year, horizon)
                   for asset in assets]
        coverage = assess_coverage(metrics, built, results, [row.kind for row in excluded_rows])
        # Selling costs of every current product, valued or not, belong to that product rather
        # than to corporate overhead: an unvalued drug contributes neither its revenue nor its
        # selling cost. Retired products no longer sell. When coverage fails, the omitted
        # businesses' costs are not overhead either, so none is charged.
        active_assets = [asset for asset, provenance in built
                         if not provenance["values"].get("retired_from_filing")]
        gap = coverage["gap_fill"]
        gap_revenue = gap["revenue"] if gap else 0.0
        # Only gap revenue no current product already carries: an unvalued product's selling
        # costs are credited through `active_assets` and must not be credited twice.
        carried = sum(a.base_revenue for a in active_assets if a.kind in ("marketed", "royalty"))
        comparable_revenue = (max(0.0, min(gap_revenue, coverage["reported_revenue"] - carried))
                              if gap else 0.0)
        overhead = (overhead_per_year(metrics, active_assets, economics.commercial_cost_rate,
                                      comparable_revenue=comparable_revenue)
                    if coverage["company_value_allowed"] else None)
        continuing = (continuing_value(built, results, economics, discount_rate, start_year, horizon)
                      if include_continuing_value
                      else {"value": 0.0, "programmes": [], "note": "Switched off for this run."})
        comparables_value = gap["value"] if gap else 0.0
        outcome = aggregate(results, overhead or 0.0, net_cash, shares, discount_rate,
                            continuing_value=continuing["value"] + comparables_value)
        if not coverage["company_value_allowed"]:
            outcome.equity_value = None
            outcome.value_per_share = None
            outcome.note = " ".join(filter(None, (outcome.note, coverage["note"])))

        # Match by position, not name: the same drug appears once per indication, and
        # `aggregate` keeps valued and unvalued drugs in their original order.
        valued_positions = [i for i, r in enumerate(results) if r.rnpv is not None]
        unvalued_positions = [i for i, r in enumerate(results) if r.rnpv is None]
        for entry, position in zip(outcome.assets, valued_positions, strict=True):
            entry["provenance"] = built[position][1]
        for entry, position in zip(outcome.unvalued, unvalued_positions, strict=True):
            entry["provenance"] = built[position][1]

        dcf = None
        if dcf_primary or (not residual_primary and outcome.value_per_share is None):
            # Subgroups with a better read on next year than trailing growth supply it. A
            # user's growth override still wins.
            driver = (backlog_growth(history) if classification["subgroup"] == "contract_research"
                      else growth_driver(installed) if classification["subgroup"] == "medtech" else None)
            driven = dcf_growth_rate is None and driver is not None and driver["status"] == "available"
            dcf = value_dcf(supplement_interest(session, history, raw_id, company.id), discount_rate,
                            growth_rate=driver["growth"] if driven else dcf_growth_rate,
                            growth_basis=driver["basis"] if driven else "override",
                            terminal_growth_rate=dcf_terminal_growth_rate,
                            include_sensitivity=include_sensitivity, industry=company.industry)
            dcf["growth_driver"] = driver
        using_dcf = dcf is not None and dcf["status"] == "available"
        residual = (value_residual_income(history, cost_of_equity, growth_rate=dcf_terminal_growth_rate,
                                          include_sensitivity=include_sensitivity,
                                          cost_of_equity_basis="capm" if rate_mode == "automatic" else "override")
                    if residual_primary else None)
        using_residual = residual is not None and residual["status"] == "available"
        # The headline is a whole-company model rather than the sum of the drugs.
        whole_company = using_dcf or using_residual
        if (dcf_primary and not using_dcf) or (residual_primary and not using_residual):
            outcome.equity_value = outcome.value_per_share = None
        valuation_method = ("dcf" if using_dcf else "residual_income" if using_residual
                            else "drug_rnpv" if outcome.equity_value is not None else "unavailable")
        if using_residual:
            outcome.equity_value, outcome.value_per_share = residual["equity_value"], residual["value_per_share"]
            shares = residual["shares_outstanding"]
            outcome.note = (f"{classification['label']} is valued on residual income: book equity plus "
                            f"earnings above the cost of equity. Drug values are not added.")
        elif residual_primary:
            outcome.note = (f"{classification['label']} is valued on residual income, which is unavailable: "
                            f"{residual['reason']} Neither drug rNPV nor a cash-flow DCF is used in its place.")
        elif using_dcf:
            outcome.equity_value, outcome.value_per_share = dcf["equity_value"], dcf["value_per_share"]
            net_cash, shares = dcf["net_cash"], dcf["shares_outstanding"]
            outcome.note = (f"{classification['label']} is valued as a whole company on free cash flow; drug values are not added."
                            if dcf_primary else
                            "Drug rNPV cannot support a company estimate. The headline uses a separate whole-company DCF; drug values are not added.")
        elif dcf_primary:
            outcome.note = (f"{classification['label']} is valued on a whole-company DCF, which is unavailable: "
                            f"{dcf['reason']} Drug rNPV is not used in its place.")
        elif dcf is not None:
            outcome.note = " ".join(filter(None, (outcome.note, f"DCF unavailable: {dcf['reason']}")))

        current_price = quote.close if quote and math.isfinite(quote.close) and quote.close > 0 else None
        # A drug developer burning cash is worth less per existing share than its sum of
        # parts when it must sell new shares below that value to fund the plan.
        tree = financing = None
        if valuation_method == "drug_rnpv" and classification["subgroup"] in ("clinical_biotech", "commercial_biotech"):
            tree = catalyst_tree(built, results, economics, discount_rate, start_year, horizon,
                                 equity_value=outcome.equity_value, shares=shares, catalysts=catalysts,
                                 continuing=continuing if include_continuing_value else None)
            financing = financing_adjustment(equity_value=outcome.equity_value, shares=shares,
                                             cash=cash_and_burn(metrics), price=current_price,
                                             next_catalyst=next_catalyst(catalysts))
            if financing["status"] == "available":
                outcome.value_per_share = financing["value_per_share"]
                outcome.note = " ".join(filter(None, (outcome.note, (
                    f"Value per share is after the raise needed to hold {financing['target_quarters']:.0f} "
                    f"quarters of runway: ${financing['raise_amount'] / 1e6:,.0f}M at a "
                    f"{financing['policy']['raise_discount']:.0%} discount to the latest close."))))
        price_to_sotp = (current_price / outcome.value_per_share
                         if current_price is not None and outcome.value_per_share is not None
                         and math.isfinite(outcome.value_per_share) and outcome.value_per_share > 0 else None)

        grid = None
        if include_sensitivity and outcome.equity_value is not None and not whole_company:
            def scenario_continuing_value(scaled, scenario_results, rate):
                # Use the scenario's marketed revenue to derive its analog, then re-project
                # development costs and the abandonment floor at the scenario's discount rate.
                scenario_built = [(asset, provenance) for asset, (_, provenance)
                                  in zip(scaled, built, strict=True)]
                value = (continuing_value(scenario_built, scenario_results, economics, rate,
                                          start_year, horizon)["value"]
                         if include_continuing_value else 0.0)
                if gap:
                    # Comparables move with the scenario: same sales shift, re-derived multiple.
                    shift = (sum(a.base_revenue for a in scaled) /
                             (sum(a.base_revenue for a in assets) or 1.0))
                    value += gap_fill_value(scenario_built, scenario_results,
                                            gap_revenue * shift) or 0.0
                return value

            rates = [round(discount_rate + step, 4) for step in (-0.02, -0.01, 0, 0.01, 0.02)]
            grid = sensitivity(assets, economics, overhead, net_cash, shares, start_year,
                               [r for r in rates if r > 0], [0.8, 0.9, 1.0, 1.1, 1.2], horizon,
                               continuing_value_for=(scenario_continuing_value
                                                     if include_continuing_value or gap else None))

        return {
            "company": {"id": company.id, "ticker": company.ticker, "name": company.name},
            # The rate the headline was discounted at, so the rate control edits the right one.
            "discount_rate": cost_of_equity if residual_primary else discount_rate,
            "valuation_method": valuation_method, "classification": classification, "dcf": dcf,
            "residual_income": residual, "financing": financing, "catalyst_tree": tree,
            "start_year": start_year, "horizon_years": horizon,
            "assets": outcome.assets, "unvalued": outcome.unvalued, "excluded": excluded,
            "asset_value": outcome.asset_value, "continuing_value": continuing,
            "comparables_value": gap if gap and not whole_company else None,
            "overhead_present_value": (outcome.overhead_present_value if overhead is not None and not whole_company else None),
            "overhead_per_year": overhead if not whole_company else None, "net_cash": net_cash, "equity_value": outcome.equity_value,
            "value_per_share": outcome.value_per_share, "shares_outstanding": shares,
            "current_price": current_price,
            "price_as_of": quote.date.isoformat() if quote else None,
            "price_source": quote.source if quote else None,
            "price_to_sotp": price_to_sotp if not whole_company else None,
            "price_to_value": price_to_sotp,
            "coverage": coverage,
            "note": outcome.note, "economics": {**economics_detail, **economics.__dict__},
            "sensitivity": grid,
            "method": dcf["method"] if using_dcf else residual["method"] if using_residual else ("Each drug is valued on its own: sales ramp to peak, hold, then erode when "
                       "exclusivity ends. There is no terminal value. Pipeline drugs are weighted by "
                       "the published probability of reaching market for their phase. Programmes the "
                       "filing gives no patient population for are carried on a separate continuing "
                       "value line, on a weaker analog. Revenue the drugs do not cover (when they "
                       "cover at least half) is valued on the company's own marketed products as "
                       "comparables, on its own line."),
        }

    cached, _ = CacheService(session).get_or_set(SOTP_CACHE_NS, key, SOTP_CACHE_TTL, compute)
    return {**cached, "discount_rate_mode": rate_mode, "wacc": wacc}
