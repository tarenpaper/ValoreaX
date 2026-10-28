"""Place a healthcare company in an industry subgroup, and pick the valuation method for it.

The subgroups differ in where their value comes from, so they are valued differently:

* Drug developers (clinical biotech, commercial biotech, pharma) own drugs that end at a
  patent cliff. Each drug is its own rNPV with no terminal value (`rnpv_valuation`).
* Medtech, life-science tools and healthcare services own franchises that iterate rather
  than expire: devices are replaced by the next generation, consumables recur. They are
  valued as a whole company on free cash flow, with a terminal value (`dcf`). Contract
  research organisations are split out because signed backlog, not past growth, sets their
  next year's revenue (`backlog`); medtech growth follows the installed base when the
  filing states it (`installed_base`).
* Managed care insurers hold float and regulated capital, so their cash flow follows claims
  reserves rather than the business. They are valued on earnings above their cost of
  equity (`residual_income`).

SIC codes are only a starting hint. The SEC assigns them once and they are coarse: Amgen and
a pre-revenue startup share SIC 2836, and many clinical-stage biotechs file under 8731
"commercial physical & biological research" alongside the contract research organisations.
So the stage and the drug-developer split are decided from the company's own economics:
whether it sells drugs, how much of its revenue goes to R&D, and whether operations
generate cash. Every classification states the reason behind it and can be overridden.
"""
from __future__ import annotations

import json
import math

from app.services.product_revenue import non_drug_reason

DRUG_RNPV = "drug_rnpv"
DCF = "dcf"
RESIDUAL_INCOME = "residual_income"

# R&D above this share of revenue marks a company still reinvesting like a biotech rather
# than harvesting a portfolio like a pharma. Large pharma runs at roughly 15-30%.
PHARMA_MAX_RD_INTENSITY = 0.30
# Backlog of at least a year's revenue marks a business that sells multi-year contracts.
# CROs hold 1.6-2x (IQVIA, Medpace, Fortrea); tools makers 0.1-0.6x (Thermo, Agilent).
CRO_MIN_BACKLOG_TO_REVENUE = 1.0

SUBGROUPS = {
    "clinical_biotech": {"label": "Clinical-stage biotech", "family": "drug", "method": DRUG_RNPV},
    "commercial_biotech": {"label": "Commercial biotech", "family": "drug", "method": DRUG_RNPV},
    "pharma": {"label": "Pharma", "family": "drug", "method": DRUG_RNPV},
    "medtech": {"label": "Medical devices & diagnostics", "family": "medtech", "method": DCF},
    "life_science_tools": {"label": "Life-science tools & services", "family": "tools", "method": DCF},
    "contract_research": {"label": "Contract research", "family": "tools", "method": DCF},
    "healthcare_services": {"label": "Healthcare services", "family": "services", "method": DCF},
    "managed_care": {"label": "Managed care", "family": "insurance", "method": RESIDUAL_INCOME},
}

METHOD_RATIONALE = {
    DRUG_RNPV: ("Drugs lose exclusivity, so each one is valued on its own to its patent cliff, "
                "risk-weighted by phase, with no terminal value."),
    DCF: ("Products iterate rather than expire and revenue recurs, so the whole company is "
          "valued on normalized free cash flow with a terminal value."),
    RESIDUAL_INCOME: ("An insurer's cash flow follows claims reserves and regulated capital, so it "
                      "is valued on book equity plus the earnings it makes above its cost of equity."),
}

# Keyword hints in the SEC SIC description (or a provider's industry label), checked in
# order. Research labs are ambiguous on purpose: the economics decide. Managed care goes
# first: SIC 6324 reads "Hospital & Medical Service Plans", which would otherwise match
# hospitals.
_INDUSTRY_HINTS = (
    ("managed_care", ("medical service plans", "accident & health insurance", "health insurance",
                      "managed care", "healthcare plans")),
    ("research", ("commercial physical & biological research", "commercial physical and biological research")),
    ("tools", ("laboratory analytical", "laboratory apparatus", "medical laboratories",
               "testing laboratories", "measuring & controlling", "instruments for measurement",
               "life science tools")),
    # Drugs before devices: SIC 2836 reads "Biological Products, (No Diagnostic Substances)".
    ("drug", ("pharmaceutical", "biological products", "medicinal chemicals", "biotechnology",
              "biopharma")),
    ("medtech", ("in vitro", "surgical", "medical instruments", "electromedical", "orthopedic",
                 "x-ray", "dental", "ophthalmic", "medical device", "medical equipment",
                 "diagnostics")),
    ("services", ("health services", "hospital", "medical service plans", "nursing",
                  "home health", "health care")),
)


def industry_hint(industry: str | None) -> str | None:
    text = (industry or "").casefold()
    for hint, phrases in _INDUSTRY_HINTS:
        if any(phrase in text for phrase in phrases):
            return hint
    return None


def _number(metrics, name):
    metric = metrics.get(name)
    if (metric is None or metric.status == "missing" or metric.value is None
            or not math.isfinite(metric.value)):
        return None
    return metric.value


def _drug_assets(rows) -> tuple[int, int]:
    """(selling drugs, pipeline programmes) among included rows that are really drugs."""
    selling = pipeline = 0
    for row in rows:
        if not row.included or non_drug_reason(row.name, row.xbrl_member):
            continue
        values = {**json.loads(row.extracted or "{}"), **json.loads(row.overrides or "{}")}
        if values.get("retired_from_filing"):
            continue
        if row.kind in ("marketed", "royalty") and (values.get("base_revenue") or 0) > 0:
            selling += 1
        elif row.kind == "pipeline":
            pipeline += 1
    return selling, pipeline


def _result(key, basis, reason, evidence):
    subgroup = SUBGROUPS[key]
    return {"subgroup": key, "label": subgroup["label"], "family": subgroup["family"],
            "method": subgroup["method"], "terminal_value": subgroup["method"] != DRUG_RNPV,
            "method_rationale": METHOD_RATIONALE[subgroup["method"]],
            "basis": basis, "reason": reason, "evidence": evidence}


def _drug_stage(evidence) -> tuple[str, str]:
    revenue, research, ocf = evidence["revenue"], evidence["research_development"], evidence["operating_cash_flow"]
    if evidence["selling_drugs"] == 0 and not (revenue and research is not None and revenue > research):
        return "clinical_biotech", (
            "No drug on the market earns revenue"
            + (", and R&D spending exceeds revenue." if revenue and research else "."))
    intensity = research / revenue if research is not None and revenue else None
    evidence["rd_intensity"] = intensity
    if ocf is not None and ocf > 0 and intensity is not None and intensity <= PHARMA_MAX_RD_INTENSITY:
        return "pharma", (
            f"Sells drugs, generates operating cash and spends {intensity:.0%} of revenue on R&D "
            f"(pharma runs at {PHARMA_MAX_RD_INTENSITY:.0%} or less).")
    if ocf is None or ocf <= 0:
        why = "operations do not yet generate cash"
    elif intensity is None:
        why = "R&D spending is not reported, so it cannot be shown to be at pharma levels"
    else:
        why = f"R&D takes {intensity:.0%} of revenue, above the {PHARMA_MAX_RD_INTENSITY:.0%} pharma level"
    return "commercial_biotech", f"Sells drugs, but {why}."


def _tools(evidence, reason, basis="economics"):
    ratio = evidence["backlog_to_revenue"]
    if ratio is not None and ratio >= CRO_MIN_BACKLOG_TO_REVENUE:
        return _result("contract_research", "economics",
                       f"{reason} Signed backlog is {ratio:.1f}x a year's revenue, so it sells "
                       f"multi-year contracts and backlog sets its near-term revenue.", evidence)
    return _result("life_science_tools", basis, reason, evidence)


def classify(company, metrics, drug_rows, override: str | None = None) -> dict:
    """The subgroup, the valuation method it implies, and the reason for both."""
    selling, pipeline = _drug_assets(drug_rows)
    evidence = {
        "industry": company.industry, "industry_hint": industry_hint(company.industry),
        "revenue": _number(metrics, "revenue"),
        "research_development": _number(metrics, "research_development"),
        "operating_cash_flow": _number(metrics, "operating_cash_flow"),
        "selling_drugs": selling, "pipeline_programmes": pipeline,
        "remaining_performance_obligation": _number(metrics, "remaining_performance_obligation"),
    }
    backlog, revenue_now = evidence["remaining_performance_obligation"], evidence["revenue"]
    evidence["backlog_to_revenue"] = backlog / revenue_now if backlog is not None and revenue_now else None
    if override is not None:
        return _result(override, "override", "Set by you; the automatic classification is ignored.", evidence)

    hint = evidence["industry_hint"]
    revenue, research = evidence["revenue"], evidence["research_development"]
    if hint == "research":
        # Clinical-stage biotechs and contract research organisations share SIC 8731.
        if pipeline or selling or (research is not None and research >= (revenue or 0) and research > 0):
            key, reason = _drug_stage(evidence)
            return _result(key, "economics", f"Files as a research lab but develops its own drugs. {reason}", evidence)
        return _tools(evidence, "Files as a research lab, has no drug programmes of its own and "
                                "earns more than it spends on R&D, so it sells research as a service.")
    if hint == "drug":
        key, reason = _drug_stage(evidence)
        return _result(key, "economics", reason, evidence)
    if hint == "tools":
        return _tools(evidence, f"SEC industry: {company.industry}.", basis="industry")
    if hint in ("medtech", "services", "managed_care"):
        key = {"medtech": "medtech", "tools": "life_science_tools", "services": "healthcare_services",
               "managed_care": "managed_care"}[hint]
        return _result(key, "industry", f"SEC industry: {company.industry}.", evidence)
    if pipeline or selling:
        key, reason = _drug_stage(evidence)
        return _result(key, "economics",
                       f"The industry label does not say, but the filing describes drugs. {reason}", evidence)
    return {"subgroup": None, "label": "Unclassified", "family": None, "method": DRUG_RNPV,
            "terminal_value": False, "method_rationale": METHOD_RATIONALE[DRUG_RNPV],
            "basis": "default",
            "reason": ("Neither the industry label nor the filing places this company, so it is "
                       "valued as a drug developer, falling back to a whole-company DCF when the "
                       "drugs cannot support a value."),
            "evidence": evidence}
