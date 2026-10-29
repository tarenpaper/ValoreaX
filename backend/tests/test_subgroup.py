"""Subgroup classification from economics, and the valuation method each subgroup routes to."""
import json
from types import SimpleNamespace

import pytest

from app.models import DrugAsset
from app.valuation.subgroup import DCF, DRUG_RNPV, classify, industry_hint


def metrics(**values):
    return {name: SimpleNamespace(value=value, status="reported") for name, value in values.items()}


def drug(kind, base_revenue=0, name="Drugamab", included=True):
    return DrugAsset(kind=kind, name=name, xbrl_member=None, included=included,
                     extracted=json.dumps({"base_revenue": base_revenue}), overrides=None)


def company(industry):
    return SimpleNamespace(industry=industry)


@pytest.mark.parametrize("industry, hint", [
    ("Pharmaceutical Preparations", "drug"),
    ("Biological Products, (No Diagnostic Substances)", "drug"),
    ("Surgical & Medical Instruments & Apparatus", "medtech"),
    ("In Vitro & In Vivo Diagnostic Substances", "medtech"),
    ("Laboratory Analytical Instruments", "tools"),
    ("Services-Commercial Physical & Biological Research", "research"),
    ("Hospital & Medical Service Plans", "managed_care"),
    ("Services-Hospitals", "services"),
    ("Medical Devices", "medtech"),
    ("Biotechnology", "drug"),
    (None, None),
])
def test_sec_industry_descriptions_map_to_hints(industry, hint):
    assert industry_hint(industry) == hint


def test_a_drug_company_with_nothing_on_the_market_is_clinical_stage():
    result = classify(company("Biological Products, (No Diagnostic Substances)"),
                      metrics(revenue=5e6, research_development=200e6, operating_cash_flow=-180e6),
                      [drug("pipeline")])
    assert result["subgroup"] == "clinical_biotech" and result["method"] == DRUG_RNPV
    assert result["terminal_value"] is False


def test_same_sic_splits_pharma_from_biotech_on_rd_intensity_and_cash():
    # Amgen and a loss-making launcher share SIC 2836; their economics differ.
    pharma = classify(company("Biological Products, (No Diagnostic Substances)"),
                      metrics(revenue=33e9, research_development=6e9, operating_cash_flow=11e9),
                      [drug("marketed", 5e9)])
    assert pharma["subgroup"] == "pharma" and "18%" in pharma["reason"]
    biotech = classify(company("Biological Products, (No Diagnostic Substances)"),
                       metrics(revenue=400e6, research_development=300e6, operating_cash_flow=-50e6),
                       [drug("marketed", 400e6)])
    assert biotech["subgroup"] == "commercial_biotech" and "do not yet generate cash" in biotech["reason"]
    heavy = classify(company("Pharmaceutical Preparations"),
                     metrics(revenue=1e9, research_development=500e6, operating_cash_flow=100e6),
                     [drug("marketed", 1e9)])
    assert heavy["subgroup"] == "commercial_biotech" and "50%" in heavy["reason"]


def test_research_lab_sic_is_split_into_biotech_and_cro_by_economics():
    lab = company("Services-Commercial Physical & Biological Research")
    biotech = classify(lab, metrics(revenue=0, research_development=90e6), [drug("pipeline")])
    assert biotech["subgroup"] == "clinical_biotech" and biotech["basis"] == "economics"
    cro = classify(lab, metrics(revenue=4e9, research_development=50e6, operating_cash_flow=500e6), [])
    assert cro["subgroup"] == "life_science_tools" and cro["method"] == DCF


def test_excluded_retired_and_non_drug_lines_do_not_make_a_company_commercial():
    retired = drug("marketed", 1e9)
    retired.extracted = json.dumps({"base_revenue": 1e9, "retired_from_filing": True})
    rows = [drug("marketed", 1e9, included=False), retired,
            drug("marketed", 1e9, name="Diagnostic test kits")]
    result = classify(company("Pharmaceutical Preparations"),
                      metrics(revenue=1e6, research_development=80e6), rows)
    assert result["subgroup"] == "clinical_biotech"


def test_devices_tools_and_services_route_to_dcf_with_terminal_value():
    for industry, key in (("Electromedical & Electrotherapeutic Apparatus", "medtech"),
                          ("Laboratory Analytical Instruments", "life_science_tools"),
                          ("Services-Health Services", "healthcare_services")):
        result = classify(company(industry), metrics(revenue=1e9), [])
        assert (result["subgroup"], result["method"], result["terminal_value"]) == (key, DCF, True)


def test_unknown_industry_uses_the_filing_then_the_default():
    described = classify(company(None), metrics(revenue=0, research_development=10e6), [drug("pipeline")])
    assert described["subgroup"] == "clinical_biotech"
    unknown = classify(company("Retail-Drug Stores"), metrics(revenue=1e9), [])
    assert unknown["subgroup"] is None and unknown["method"] == DRUG_RNPV and unknown["basis"] == "default"


def test_override_wins_and_keeps_the_evidence():
    result = classify(company("Pharmaceutical Preparations"), metrics(revenue=1e9), [],
                      override="medtech")
    assert result["subgroup"] == "medtech" and result["basis"] == "override"
    assert result["evidence"]["industry_hint"] == "drug"


def test_a_device_maker_is_valued_on_dcf_even_when_its_drug_lines_could_be(app, client):
    from app.extensions import db
    from app.models import Company
    from tests.test_dcf import setup_company
    setup_company(app, client)
    url = "/api/v1/companies/VALX/valuation"
    drug_view = client.post(url, json={"subgroup": "pharma"}).get_json()
    with app.app_context():
        db.session.query(Company).filter_by(ticker="VALX").one().industry = "Surgical & Medical Instruments & Apparatus"
        db.session.commit()
    result = client.post(url, json={}).get_json()
    assert result["classification"]["subgroup"] == "medtech"
    assert result["valuation_method"] == "dcf"
    assert result["value_per_share"] == result["dcf"]["value_per_share"]
    assert "valued as a whole company on free cash flow" in result["note"]
    assert result["price_to_sotp"] is None
    # The override is part of the cache key, so the drug view is not served for the device.
    assert drug_view["classification"]["subgroup"] == "pharma"
    assert client.post(url, json={"subgroup": "bogus"}).status_code == 422


def test_managed_care_routes_to_residual_income_and_is_refused_by_the_dcf():
    from app.valuation.dcf import value_dcf
    from app.valuation.subgroup import RESIDUAL_INCOME
    result = classify(company("Hospital & Medical Service Plans"), metrics(revenue=400e9), [])
    assert (result["subgroup"], result["method"], result["terminal_value"]) == ("managed_care", RESIDUAL_INCOME, True)
    assert "financial institutions" in value_dcf({2025: {}}, .1, industry="Hospital & Medical Service Plans")["reason"]


def test_backlog_of_a_years_revenue_marks_contract_research():
    lab = company("Services-Commercial Physical & Biological Research")
    cro = classify(lab, metrics(revenue=16e9, research_development=0, operating_cash_flow=2e9,
                                remaining_performance_obligation=34e9), [])
    assert cro["subgroup"] == "contract_research" and "2.1x" in cro["reason"]
    tools = classify(company("Measuring & Controlling Devices, NEC"),
                     metrics(revenue=44e9, remaining_performance_obligation=28e9), [])
    assert tools["subgroup"] == "life_science_tools"
    danaher = classify(company("Industrial Instruments For Measurement, Display, and Control"), metrics(revenue=24e9), [])
    assert danaher["subgroup"] == "life_science_tools"
