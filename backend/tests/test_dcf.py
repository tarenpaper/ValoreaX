"""DCF identities, eligibility, legacy SEC fields and whole-company API routing."""
import json
from datetime import date
from types import SimpleNamespace

import pytest

from app.valuation.dcf import project, supplement_interest, value_dcf


def metric(name, value, year=2025, **overrides):
    return SimpleNamespace(**{
        "concept": name, "value": value, "fiscal_year": year, "status": "reported",
        "unit": "shares" if name == "shares_outstanding" else "USD", "fiscal_period": "FY",
        "form": "10-K", "period_start": date(year, 1, 1), "period_end": date(year, 12, 31),
        "source": "sec_edgar", "accession_number": f"test-{year}", "xbrl_concept": name,
        **overrides,
    })


def history():
    return {year: {name: metric(name, value, year) for name, value in {
        "revenue": revenue, "operating_cash_flow": revenue * .3, "capex": revenue * .1,
        "interest_paid": 3, "interest_income": 1, "pretax_income": 10, "income_tax_expense": 2,
        "liquidity": 40, "total_debt": 30, "shares_outstanding": 10,
    }.items()} for year, revenue in [(2023, 100), (2024, 110), (2025, 121)]}


def value(rows=None, **options):
    return value_dcf(history() if rows is None else rows, .1, as_of=date(2026, 10, 25), **options)


def test_constant_growth_matches_a_single_perpetuity_and_cash_bridge_exactly():
    result = project(100, .02, .02, .1, 10, 5)
    enterprise = 100 * 1.02 / (.1 - .02)
    assert result["enterprise_value"] == pytest.approx(enterprise)
    assert result["forecast_present_value"] + result["terminal_present_value"] == pytest.approx(enterprise)
    assert result["value_per_share"] == pytest.approx((enterprise + 10) / 5)
    assert result["terminal_value"] / 1.1 ** 5 == pytest.approx(result["terminal_present_value"])


def test_normalization_uses_median_cash_margin_and_adds_after_tax_financing_only_once():
    result = value()
    assert result["status"] == "available"
    assert result["history"][-1]["fcff"] == pytest.approx(36.3 - 12.1 + (3 - 1) * .8)
    assert result["normalized_fcff_margin"] == pytest.approx((33 - 11 + 1.6) / 110)
    assert result["base_fcff"] == pytest.approx(121 * (23.6 / 110))
    assert result["growth_rate"] == pytest.approx(.1)
    assert result["years"][0]["growth_rate"] == pytest.approx(.1)
    assert result["years"][-1]["growth_rate"] == pytest.approx(.02)


@pytest.mark.parametrize("key", ["capex", "operating_cash_flow", "interest_paid", "total_debt",
                                 "shares_outstanding", "liquidity"])
def test_missing_required_data_never_silently_becomes_zero(key):
    rows = history()
    del rows[2025][key]
    rows[2025]["free_cash_flow"] = metric("free_cash_flow", 999)
    result = value(rows)
    assert result["status"] == "unavailable"
    assert "required" in result["reason"]


@pytest.mark.parametrize("change", ["negative_fcf", "negative_capex", "bad_currency", "bad_period",
                                    "quarterly_interest", "inconsistent", "future", "stale"])
def test_unsupported_data_cannot_produce_a_dcf(change):
    rows = history()
    if change == "negative_fcf":
        rows[2025]["operating_cash_flow"].value = -10
    elif change == "negative_capex":
        rows[2025]["capex"].value = -10
    elif change == "bad_currency":
        rows[2025]["capex"].unit = "EUR"
    elif change == "bad_period":
        rows[2025]["capex"].period_end = date(2025, 11, 30)
    elif change == "quarterly_interest":
        rows[2025]["interest_paid"].period_start = date(2025, 10, 1)
    elif change == "inconsistent":
        rows[2025]["total_debt"].status = "inconsistent"
    elif change == "future":
        return assert_unavailable(value_dcf(rows, .1, as_of=date(2025, 1, 1)))
    else:
        return assert_unavailable(value_dcf(rows, .1, as_of=date(2028, 1, 1)))
    assert_unavailable(value(rows))


def assert_unavailable(result):
    assert result["status"] == "unavailable"
    assert result["reason"]


def test_invalid_terminal_spread_is_unavailable_and_sensitivity_marks_invalid_cells():
    rows = history()
    assert_unavailable(value_dcf(rows, .02, terminal_growth_rate=.02, as_of=date(2026, 10, 25)))
    result = value_dcf(rows, .03, terminal_growth_rate=.02, include_sensitivity=True,
                       as_of=date(2026, 10, 25))
    grid = result["sensitivity"]
    assert grid["value_per_share"][2][2] == round(result["value_per_share"], 2)
    assert grid["value_per_share"][0][0] is None
    for i, rate in enumerate(grid["discount_rates"]):
        for j, growth in enumerate(grid["terminal_growth_rates"]):
            full = value_dcf(rows, rate, terminal_growth_rate=growth, as_of=date(2026, 10, 25))
            assert grid["value_per_share"][i][j] == (round(full["value_per_share"], 2)
                if full["status"] == "available" else None)


def test_cash_interest_is_preferred_and_expense_proxy_is_disclosed():
    rows = history()
    rows[2025]["interest_expense"] = metric("interest_expense", 100)
    assert value(rows)["history"][-1]["interest"] == 3
    del rows[2025]["interest_paid"]
    result = value(rows)
    assert result["history"][-1]["interest"] == 100
    assert any("proxies" in note for note in result["warnings"])


def test_tax_benefit_is_not_extrapolated_and_one_year_is_disclosed():
    rows = {2025: history()[2025]}
    rows[2025]["income_tax_expense"].value = -100
    result = value(rows)
    assert result["history"][0]["tax_rate"] == .21
    assert result["growth_rate"] == 0
    assert any("Only 1" in note for note in result["warnings"])


def setup_company(app, client):
    from app.extensions import db
    from app.models import Company, DrugAsset, FinancialMetric, MarketPrice
    client.post('/api/v1/companies', json={'ticker': 'VALX'})
    with app.app_context():
        company = db.session.query(Company).filter_by(ticker='VALX').one()
        db.session.query(FinancialMetric).filter_by(company_id=company.id).delete()
        for rows in history().values():
            for m in rows.values():
                db.session.add(FinancialMetric(company_id=company.id, **vars(m)))
        db.session.add(DrugAsset(company_id=company.id, key="partial", name="One small drug",
                                 kind="marketed", origin="sec_product_line",
                                 extracted=json.dumps({"base_revenue": 1, "fiscal_year": 2025})))
        db.session.add(MarketPrice(company_id=company.id, date=date.today(), close=25, source="mock"))
        db.session.commit()


def test_fallback_api_never_adds_drugs_or_overhead_and_uses_distinct_signals(app, client):
    from app.extensions import db
    from app.models import Company
    from app.services.signal_inputs import (
        derive_structural_signal_inputs,
        derive_valuation_signal_inputs,
    )
    from app.services.signals import SignalInputs, score_signal
    setup_company(app, client)
    result = client.post('/api/v1/companies/VALX/valuation', json={'include_sensitivity': True}).get_json()
    assert result['valuation_method'] == 'dcf'
    assert result['coverage']['company_value_allowed'] is False
    assert result['asset_value'] > 0
    assert result['equity_value'] == result['dcf']['enterprise_value'] + result['net_cash']
    assert result['overhead_present_value'] is None
    assert result['price_to_sotp'] is None
    assert result['price_to_value'] == 25 / result['value_per_share']
    assert result['sensitivity'] is None and result['dcf']['sensitivity']
    with app.app_context():
        company = db.session.query(Company).filter_by(ticker='VALX').one()
        assert derive_structural_signal_inputs(db.session, company, result) == {}
        inputs = derive_valuation_signal_inputs(db.session, company, valuation=result)
        assert inputs['valuation_basis'] == 'dcf_value'
        signal = score_signal(SignalInputs(**inputs))
        assert any('DCF value' in c['explanation'] for c in signal.components)


def test_historical_edits_and_assumptions_invalidate_dcf_cache(app, client):
    from app.extensions import db
    from app.models import FinancialMetric
    setup_company(app, client)
    url = '/api/v1/companies/VALX/valuation'
    baseline = client.post(url, json={}).get_json()
    higher = client.post(url, json={'dcf_growth_rate': .2}).get_json()
    assert higher['value_per_share'] > baseline['value_per_share']
    with app.app_context():
        row = db.session.query(FinancialMetric).filter_by(concept='operating_cash_flow', fiscal_year=2024).one()
        row.value = 25
        db.session.commit()
    lower = client.post(url, json={}).get_json()
    assert lower['value_per_share'] < baseline['value_per_share']
    for invalid in ({'dcf_growth_rate': 2}, {'dcf_terminal_growth_rate': .5},
                    {'dcf_growth_rate': 'nan'}, {'dcf_terminal_growth_rate': None}):
        assert client.post(url, json=invalid).status_code == 422


def test_research_reads_the_selected_dcf_scenario(app, client, monkeypatch):
    setup_company(app, client)
    app.config['GEMINI_API_KEY'] = 'test'
    monkeypatch.setattr('app.api.v1.research.generate_research', lambda *args: {})
    options = {'discount_rate': .12, 'dcf_growth_rate': .03, 'dcf_terminal_growth_rate': .01}
    dashboard = client.post('/api/v1/companies/VALX/valuation', json=options).get_json()
    research = client.post('/api/v1/companies/VALX/research', json=options).get_json()
    evidence = next(r['data'] for r in research['evidence'] if r['label'] == 'Whole-company DCF valuation')
    assert evidence['dcf']['growth_rate'] == .03
    assert evidence['value_per_share'] == round(dashboard['value_per_share'], 4)


def test_legacy_stored_sec_payload_recovers_new_interest_fields_without_writes(db):
    from app.models import RawProviderResponse
    rows = history()
    del rows[2025]['interest_paid']
    facts = {concept: {'units': {'USD': [{'val': val, 'start': '2025-01-01', 'end': '2025-12-31',
        'fy': 2025, 'fp': 'FY', 'form': '10-K', 'filed': '2026-02-01', 'accn': 'test-2025'}]}}
        for concept, val in [('Revenues', 121), ('InterestExpenseNonoperating', 4), ('InterestPaidNet', 3)]}
    raw = RawProviderResponse(provider='sec_edgar', resource_type='company_facts', resource_key='test',
                               payload=json.dumps({'facts': {'us-gaap': facts}}))
    db.session.add(raw)
    db.session.commit()
    enriched = supplement_interest(db.session, rows, raw.id)
    assert enriched[2025]['interest_paid'].value == 3
    assert enriched[2025]['interest_expense'].value == 4
    assert 'interest_paid' not in rows[2025]
    assert not db.session.new and not db.session.dirty
    assert value(enriched)['status'] == 'available'


def _legacy_payload(db):
    from app.models import RawProviderResponse
    facts = {concept: {'units': {'USD': [{'val': val, 'start': '2025-01-01', 'end': '2025-12-31',
        'fy': 2025, 'fp': 'FY', 'form': '10-K', 'filed': '2026-02-01', 'accn': 'test-2025'}]}}
        for concept, val in [('Revenues', 121), ('InterestPaidNet', 3)]}
    raw = RawProviderResponse(provider='sec_edgar', resource_type='company_facts', resource_key='test',
                               content_hash='a' * 64, payload=json.dumps({'facts': {'us-gaap': facts}}))
    db.session.add(raw)
    db.session.commit()
    return raw


def _count_parses(monkeypatch):
    from collections import OrderedDict

    from app.valuation import dcf
    calls = []
    real = dcf.normalize_company_facts
    monkeypatch.setattr(dcf, '_INTEREST_CACHE', OrderedDict())
    monkeypatch.setattr(dcf, 'normalize_company_facts', lambda *a, **k: calls.append(1) or real(*a, **k))
    return calls


def test_a_stored_payload_is_parsed_once_for_interest_fields(db, monkeypatch):
    calls = _count_parses(monkeypatch)
    raw = _legacy_payload(db)
    for _ in range(3):
        rows = history()
        del rows[2025]['interest_paid']
        assert supplement_interest(db.session, rows, raw.id)[2025]['interest_paid'].value == 3
    assert len(calls) == 1


def test_current_normalization_skips_the_stored_payload_entirely(db, monkeypatch):
    from app.services.cache_service import CacheService
    from app.services.normalization import NORMALIZATION_VERSION
    calls = _count_parses(monkeypatch)
    raw = _legacy_payload(db)
    rows = history()
    del rows[2025]['interest_paid']
    cache = CacheService(db.session)
    cache.set('normalization_version', '7', {'raw_id': raw.id, 'version': NORMALIZATION_VERSION}, None)
    assert supplement_interest(db.session, rows, raw.id, company_id=7) is rows
    assert not calls
    # An older version, or a different payload, still upgrades in memory.
    cache.set('normalization_version', '7', {'raw_id': raw.id, 'version': NORMALIZATION_VERSION - 1}, None)
    assert supplement_interest(db.session, rows, raw.id, company_id=7)[2025]['interest_paid'].value == 3
    assert len(calls) == 1


def test_a_debt_free_filer_is_valued_with_zero_interest_on_evidence_only():
    from app.services.normalization import DEBT_FREE_CONCEPT
    rows = history()
    for year, metrics in rows.items():
        for name in ("interest_paid", "interest_income"):
            del metrics[name]
        metrics["total_debt"] = metric("total_debt", 0, year, status="derived", xbrl_concept=DEBT_FREE_CONCEPT,
                                       period_start=None)
    result = value(rows)
    assert result["status"] == "available"
    assert all(row["interest"] == 0 and row["interest_basis"] == "debt_free" for row in result["history"])
    assert result["net_cash"] == 40 and any("zero on that evidence" in w for w in result["warnings"])
    # A zero debt balance without that evidence is not enough to set interest to zero.
    for metrics in rows.values():
        metrics["total_debt"].xbrl_concept = "LongTermDebtNoncurrent"
    assert "missing interest is not zero" in value(rows)["reason"]
