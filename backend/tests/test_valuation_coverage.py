"""Company value must reconcile to the scope actually valued, including legacy data."""
import json
from types import SimpleNamespace

import pytest

from app.valuation.rnpv import Asset, Economics, project_asset
from app.valuation.valuation_coverage import assess_coverage


def coverage(revenue, entries, year=2025, status="reported", research=None, excluded_kinds=()):
    metrics = {"revenue": SimpleNamespace(value=revenue, fiscal_year=year, status=status)}
    if research is not None:
        metrics["research_development"] = SimpleNamespace(value=research, fiscal_year=year,
                                                          status="reported")
    built = []
    for name, reported, reported_year, options in entries:
        asset = Asset(name, options.get("kind", "marketed"),
                      base_revenue=options.get("override", reported or 0),
                      peak_sales=100, unvalued_reason=options.get("reason"))
        built.append((asset, {"xbrl_member": options.get("member", name),
                              "values": {"years_reported": options.get("years", [])}, "extracted": {
            "base_revenue": reported, "fiscal_year": reported_year,
            "geography_basis": options.get("geography", "product_only")}}))
    results = [project_asset(asset, Economics(), 0.1, 2026) for asset, _ in built]
    return assess_coverage(metrics, built, results, excluded_kinds)


def test_partial_revenue_does_not_become_a_company_value_even_with_large_overrides():
    result = coverage(44_328e6, [("Drug", 297e6, 2025, {"override": 44_328e6})])
    assert not result["company_value_allowed"]
    assert result["revenue_fraction"] == pytest.approx(297 / 44_328)
    assert result["unmodeled_revenue"] == 44_031e6


@pytest.mark.parametrize("options,year", [({"reason": "Missing inputs"}, 2025),
                                         ({}, 2024),
                                         ({"geography": "single_segment/partial"}, 2025)])
def test_unvalued_stale_and_partial_geography_do_not_establish_coverage(options, year):
    result = coverage(100, [("Drug", 100, year, options)])
    assert not result["company_value_allowed"]
    assert result["modeled_revenue"] == 0
    assert result["omitted"]


def test_current_royalty_revenue_counts_and_small_reconciliation_gaps_are_disclosed():
    result = coverage(100, [("Drug", 80, 2025, {}), ("Royalty", 16, 2025, {"kind": "royalty"})])
    assert result["company_value_allowed"]
    assert result["revenue_fraction"] == 0.96
    assert result["unmodeled_revenue"] == 4
    assert not coverage(100, [("Drug", 94, 2025, {})])["company_value_allowed"]


@pytest.mark.parametrize("entries", [
    [("Drug", 101, 2025, {})],
    [("Drug A", 100, 2025, {"member": "same"}), ("Drug B", 100, 2025, {"member": "same"})],
])
def test_overlap_and_excess_revenue_are_not_capped_into_a_passing_result(entries):
    result = coverage(100, entries)
    assert result["status"] == "inconsistent"
    assert not result["company_value_allowed"]


@pytest.mark.parametrize("value,status", [(None, "missing"), (float("nan"), "reported"),
                                         (-100, "reported"), (0, "missing")])
def test_unknown_revenue_is_not_treated_as_pre_revenue(value, status):
    result = coverage(value, [], status=status)
    assert result["status"] == "unknown"
    assert not result["company_value_allowed"]


def test_explicit_pre_revenue_company_keeps_pipeline_valuation_eligible():
    result = coverage(0, [("Candidate", None, None, {"kind": "pipeline"})])
    assert result["company_value_allowed"]
    assert result["status"] == "pre_revenue"
    assert not coverage(0, [("Drug", 100, 2025, {})])["company_value_allowed"]


def test_clinical_stage_company_with_grant_revenue_keeps_its_pipeline_valuation():
    """Grant or service income is not a drug line and can never be covered."""
    result = coverage(5e6, [("Candidate", None, None, {"kind": "pipeline"})], research=80e6)
    assert result["company_value_allowed"]
    assert result["status"] == "pre_commercial"
    assert result["revenue_fraction"] == 0
    assert "non-product income" in result["note"]


@pytest.mark.parametrize("kwargs,entries", [
    # R&D unknown: absence of evidence is not a clinical-stage profile.
    ({}, []),
    # Revenue above R&D: a large business without a product breakdown.
    ({"research": 1e6}, []),
    # A product line exists, so its revenue must be reconciled as usual.
    ({"research": 80e6}, [("Drug", 1e6, 2025, {})]),
    ({"research": 80e6}, [("Royalty", 1e6, 2025, {"kind": "royalty"})]),
    # Excluding the marketed drug must not unlock the exemption.
    ({"research": 80e6, "excluded_kinds": ["marketed"]}, []),
])
def test_pre_commercial_exemption_does_not_cover_commercial_or_unknown_profiles(kwargs, entries):
    result = coverage(5e6, entries, **kwargs)
    assert result["status"] == "incomplete"
    assert not result["company_value_allowed"]


def test_grant_funded_biotech_gets_a_company_value_through_the_api(app, client):
    from app.extensions import db
    from app.models import Company, DrugAsset
    from app.services.derivations import latest_annual_metrics

    assert client.post("/api/v1/companies", json={"ticker": "VALX"}).status_code == 201
    with app.app_context():
        company = db.session.query(Company).filter_by(ticker="VALX").one()
        for row in list(company.drug_assets):
            db.session.delete(row)
        metrics = latest_annual_metrics(db.session, company.id)
        for key, value in {"revenue": 5e6, "research_development": 80e6, "sga": 20e6}.items():
            metrics[key].value = value
        db.session.add(DrugAsset(
            company_id=company.id, key="cand", name="Candidate", kind="pipeline",
            origin="filing_pipeline", phase="phase_3", extracted=json.dumps({
                "peak_sales": 2_000e6, "probability": 0.5, "launch_year": 2029})))
        db.session.commit()
    result = client.post("/api/v1/companies/VALX/valuation", json={}).get_json()
    assert result["coverage"]["status"] == "pre_commercial"
    assert result["valuation_method"] == "drug_rnpv"
    assert result["equity_value"] is not None
    assert result["overhead_per_year"] is not None


@pytest.mark.parametrize("name", ["COVID-19 Testing", "Unrecognized business"])
def test_abt_shaped_legacy_data_is_blocked_through_the_api_and_signals(app, client, name):
    from app.extensions import db
    from app.models import Company, DrugAsset
    from app.services.derivations import latest_annual_metrics
    from app.services.llm_research import _valuation_evidence
    from app.services.signal_inputs import (
        derive_structural_signal_inputs,
        derive_valuation_signal_inputs,
    )

    assert client.post("/api/v1/companies", json={"ticker": "VALX"}).status_code == 201
    with app.app_context():
        company = db.session.query(Company).filter_by(ticker="VALX").one()
        metrics = latest_annual_metrics(db.session, company.id)
        for key, value in {"revenue": 44_328e6, "sga": 12_332e6,
                           "shares_outstanding": 1_737_682_887}.items():
            metrics[key].value = value
        db.session.add(DrugAsset(company_id=company.id, key="legacy", name=name,
                                 kind="marketed", origin="sec_product_line",
                                 xbrl_member="abt:COVID19TestingMember" if name.startswith("COVID") else "abt:UnknownMember",
                                 extracted=json.dumps({"base_revenue": 297e6, "fiscal_year": 2025,
                                                       "build_version": 5, "years_reported": [2023, 2024, 2025]})))
        db.session.commit()
    result = client.post("/api/v1/companies/VALX/valuation",
                         json={"include_sensitivity": True}).get_json()
    assert result["coverage"]["reported_revenue"] == 44_328e6
    assert result["coverage"]["status"] == "incomplete"
    for field in ("equity_value", "value_per_share", "price_to_sotp", "sensitivity",
                  "overhead_per_year", "overhead_present_value"):
        assert result[field] is None
    if name.startswith("COVID"):
        assert not result["assets"]
        assert "operating-business model" in result["unvalued"][0]["unvalued_reason"]
    else:
        assert result["asset_value"] > 0  # inspectable partial value, never company equity
    with app.app_context():
        company = db.session.query(Company).filter_by(ticker="VALX").one()
        assert derive_structural_signal_inputs(db.session, company, result) == {}
        assert derive_valuation_signal_inputs(db.session, company, valuation=result) == {}
        evidence = _valuation_evidence(db.session, company)
        assert evidence["coverage"]["company_value_allowed"] is False
        assert evidence["value_per_share"] is None


def test_overhead_credits_unvalued_current_products_but_not_retired_ones(app, client, monkeypatch):
    """An unvalued drug contributes neither its revenue nor its selling cost; a retired one sells nothing."""
    from app.extensions import db
    from app.models import Company, DrugAsset
    from app.services.derivations import latest_annual_metrics
    from app.valuation import rnpv_valuation

    assert client.post("/api/v1/companies", json={"ticker": "VALX"}).status_code == 201
    with app.app_context():
        company = db.session.query(Company).filter_by(ticker="VALX").one()
        for row in list(company.drug_assets):
            db.session.delete(row)
        metrics = latest_annual_metrics(db.session, company.id)
        metrics["revenue"].value = 100e6
        year = metrics["revenue"].fiscal_year
        for key, name, extra in [("main", "Main", {}), ("minor", "Minor", {"unvalued_reason": "stub"}),
                                 ("gone", "Gone", {"retired_from_filing": True})]:
            db.session.add(DrugAsset(
                company_id=company.id, key=key, name=name, kind="marketed", origin="sec_product_line",
                xbrl_member=f"valx:{name}Member", extracted=json.dumps({
                    "base_revenue": 97e6 if key == "main" else 2e6, "fiscal_year": year,
                    "years_reported": [year - 2, year - 1, year], **extra})))
        db.session.commit()
    charged = []
    real = rnpv_valuation.overhead_per_year
    monkeypatch.setattr(rnpv_valuation, "overhead_per_year",
                        lambda m, assets, rate, **kw: charged.append([a.name for a in assets]) or real(m, assets, rate, **kw))
    result = client.post("/api/v1/companies/VALX/valuation", json={}).get_json()
    assert result["coverage"]["status"] == "covered"
    assert charged == [["Main", "Minor"]]
    assert result["overhead_per_year"] is not None


ESTABLISHED = [2023, 2024, 2025]


def test_a_coverage_gap_is_filled_at_the_median_multiple_of_the_companys_own_products():
    """The screenshot case: 94.6% covered, the rest valued on comparables, not withheld."""
    result = coverage(100, [("Big", 60, 2025, {"years": ESTABLISHED}),
                            ("Small", 32.6, 2025, {"years": ESTABLISHED}),
                            ("New", 2, 2025, {"years": [2025]}),  # too new to be a comparable
                            ("Unvalued", 3, 2025, {"reason": "Missing inputs"})])
    assert result["status"] == "gap_filled"
    assert result["company_value_allowed"]
    gap = result["gap_fill"]
    assert [c["name"] for c in gap["comparables"]] == ["Big", "Small"]
    assert gap["revenue"] == pytest.approx(100 - 94.6)
    multiples = sorted(c["multiple"] for c in gap["comparables"])
    assert gap["multiple"] == pytest.approx(sum(multiples) / 2)
    assert gap["value"] == pytest.approx(gap["revenue"] * gap["multiple"])
    assert "comparables" in result["note"]


@pytest.mark.parametrize("entries", [
    [("Drug", 49, 2025, {"years": ESTABLISHED})],     # mostly not drugs: comparables would dominate
    [("Drug", 90, 2025, {"years": [2024, 2025]})],     # no established product to compare with
])
def test_gap_is_not_filled_below_half_coverage_or_without_a_comparable(entries):
    result = coverage(100, entries)
    assert result["status"] == "incomplete"
    assert not result["company_value_allowed"]
    assert result["gap_fill"] is None


@pytest.mark.parametrize("minor,credited", [
    # Still on sale but unvalued: its selling costs are already credited as a product.
    ({"unvalued_reason": "stub"}, 0.0),
    # Retired: nothing carries that revenue, so the comparables line takes its selling costs.
    ({"retired_from_filing": True}, 645e6),
])
def test_gap_filled_company_gets_a_sotp_value_through_the_api(app, client, monkeypatch, minor, credited):
    from app.extensions import db
    from app.models import Company, DrugAsset
    from app.services.derivations import latest_annual_metrics
    from app.valuation import rnpv_valuation

    seen = []
    real = rnpv_valuation.overhead_per_year
    monkeypatch.setattr(rnpv_valuation, "overhead_per_year",
                        lambda *a, **kw: seen.append(kw.get("comparable_revenue")) or real(*a, **kw))

    assert client.post("/api/v1/companies", json={"ticker": "VALX"}).status_code == 201
    with app.app_context():
        company = db.session.query(Company).filter_by(ticker="VALX").one()
        for row in list(company.drug_assets):
            db.session.delete(row)
        metrics = latest_annual_metrics(db.session, company.id)
        metrics["revenue"].value = 12_000e6
        year = metrics["revenue"].fiscal_year
        for key, revenue, extra in [("main", 11_355e6, {}), ("minor", 645e6, minor)]:
            db.session.add(DrugAsset(
                company_id=company.id, key=key, name=key.title(), kind="marketed",
                origin="sec_product_line", xbrl_member=f"valx:{key}Member", extracted=json.dumps({
                    "base_revenue": revenue, "fiscal_year": year,
                    "years_reported": [year - 2, year - 1, year], **extra})))
        db.session.commit()
    result = client.post("/api/v1/companies/VALX/valuation", json={"include_sensitivity": True}).get_json()
    assert result["coverage"]["status"] == "gap_filled"
    assert result["valuation_method"] == "drug_rnpv"
    gap = result["comparables_value"]
    main = result["assets"][0]
    assert gap["revenue"] == pytest.approx(645e6)
    assert gap["multiple"] == pytest.approx(main["rnpv"] / 11_355e6)
    assert result["equity_value"] == pytest.approx(
        result["asset_value"] + result["continuing_value"]["value"] + gap["value"]
        - result["overhead_present_value"] + result["net_cash"])
    # The gap's selling costs sit inside its multiple, so they are not overhead, once only.
    assert seen == [pytest.approx(credited)]
    grid = result["sensitivity"]
    centre = grid["value_per_share"][grid["discount_rates"].index(result["discount_rate"])][2]
    assert centre == pytest.approx(result["value_per_share"], abs=0.01)
