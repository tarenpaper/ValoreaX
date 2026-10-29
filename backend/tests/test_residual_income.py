"""Residual income identities, eligibility, and the managed care valuation route."""
from datetime import date
from types import SimpleNamespace

import pytest

from app.valuation.residual_income import project, value_residual_income

AS_OF = date(2026, 10, 25)


def metric(name, value, year, **overrides):
    instant = name in ("common_equity", "shares_outstanding")
    return SimpleNamespace(**{
        "concept": name, "value": value, "fiscal_year": year, "status": "reported",
        "unit": "shares" if name == "shares_outstanding" else "USD", "fiscal_period": "FY",
        "form": "10-K", "period_start": None if instant else date(year, 1, 1),
        "period_end": date(year, 12, 31), "source": "sec_edgar", "accession_number": f"test-{year}",
        "xbrl_concept": "StockholdersEquity" if name == "common_equity" else name, **overrides,
    })


def history(equity=(80, 90, 100, 110), income=(None, 17, 19, 21), **extra):
    rows = {}
    for year, book, earned in zip(range(2022, 2026), equity, income, strict=True):
        values = {"common_equity": book, "shares_outstanding": 10, "premiums": 200, "medical_costs": 170}
        if earned is not None:
            values["net_income_common"] = earned
            values["net_income"] = earned + 1
        values.update(extra.get(year, {}))
        rows[year] = {name: metric(name, value, year) for name, value in values.items()}
    return rows


def value(rows=None, cost_of_equity=.09, **options):
    return value_residual_income(history() if rows is None else rows, cost_of_equity, as_of=AS_OF, **options)


def test_value_is_book_plus_excess_returns_at_the_justified_price_to_book():
    result = project(100, .15, .09, .02, 10)
    assert result["equity_value"] == pytest.approx(100 * (.15 - .02) / (.09 - .02))
    assert result["equity_value"] == pytest.approx(100 + result["excess_return_value"])
    assert result["value_per_share"] == pytest.approx(result["equity_value"] / 10)


def test_roe_is_the_median_of_income_on_average_equity():
    result = value()
    assert result["status"] == "available"
    roes = [17 / 85, 19 / 95, 21 / 105]
    assert [row["roe"] for row in result["history"]] == pytest.approx(roes)
    assert result["normalized_roe"] == pytest.approx(sorted(roes)[1])
    assert result["book_value"] == 110 and result["income_basis"] == "net_income_common"
    assert result["implied_payout"] == pytest.approx(1 - .02 / result["normalized_roe"])
    assert result["implied_pe"] == pytest.approx(result["value_per_share"] / 2.1)
    assert [row["ratio"] for row in result["medical_loss_ratio"]] == pytest.approx([.85] * 4)


def test_equity_including_nci_is_paired_with_income_including_nci():
    rows = history()
    for year in rows:
        rows[year]["common_equity"].xbrl_concept = "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"
    result = value(rows)
    assert result["income_basis"] == "net_income"
    assert result["history"][-1]["net_income"] == 22
    assert any("noncontrolling" in note for note in result["warnings"])


@pytest.mark.parametrize("rows, reason", [
    (history(equity=(80, 90, 100, -5)), "negative"),
    (history(income=(None, -5, -4, -3)), "not positive"),
    (history(income=(None, 17, 19, None)), "latest fiscal year"),
    ({2025: {}}, "Book equity"),
])
def test_unsupported_data_cannot_produce_a_value(rows, reason):
    result = value(rows)
    assert result["status"] == "unavailable" and reason in result["reason"]


def test_cost_of_equity_must_exceed_growth_and_grid_marks_invalid_cells():
    assert "exceed growth" in value(cost_of_equity=.02, growth_rate=.02)["reason"]
    result = value(cost_of_equity=.03, growth_rate=.02, include_sensitivity=True)
    grid = result["sensitivity"]
    assert grid["discount_rates"][0] == pytest.approx(.01)
    assert grid["value_per_share"][0][0] is None


def test_stale_book_equity_is_refused():
    assert "18 months" in value_residual_income(history(), .09, as_of=date(2028, 1, 1))["reason"]


def setup_insurer(app, client):
    from app.extensions import db
    from app.models import Company, FinancialMetric, MarketPrice
    client.post('/api/v1/companies', json={'ticker': 'VALX'})
    with app.app_context():
        company = db.session.query(Company).filter_by(ticker='VALX').one()
        company.industry = "Hospital & Medical Service Plans"
        db.session.query(FinancialMetric).filter_by(company_id=company.id).delete()
        today = date.today()
        for year, rows in history().items():
            for m in rows.values():
                # Shift so the latest year is recent enough to be usable.
                shift = today.year - 1 - 2025
                m = SimpleNamespace(**{**vars(m), "fiscal_year": year + shift,
                                       "period_start": m.period_start and m.period_start.replace(year=year + shift),
                                       "period_end": m.period_end.replace(year=year + shift)})
                db.session.add(FinancialMetric(company_id=company.id, **vars(m)))
        db.session.add(MarketPrice(company_id=company.id, date=today, close=20, source="mock"))
        db.session.commit()


def test_managed_care_is_valued_on_residual_income_at_the_cost_of_equity(app, client):
    from app.extensions import db
    from app.models import Company
    from app.services.signal_inputs import derive_valuation_signal_inputs
    from app.services.signals import SignalInputs, score_signal
    setup_insurer(app, client)
    url = '/api/v1/companies/VALX/valuation'
    result = client.post(url, json={'include_sensitivity': True}).get_json()
    assert result['classification']['subgroup'] == 'managed_care'
    assert result['valuation_method'] == 'residual_income'
    ri = result['residual_income']
    assert result['value_per_share'] == ri['value_per_share']
    assert result['discount_rate'] == ri['cost_of_equity'] == result['wacc']['cost_of_equity']
    assert result['dcf'] is None and result['price_to_sotp'] is None
    assert result['price_to_value'] == pytest.approx(20 / ri['value_per_share'])
    assert ri['sensitivity'] and result['sensitivity'] is None

    manual = client.post(url, json={'discount_rate': .12}).get_json()
    assert manual['residual_income']['cost_of_equity'] == .12
    assert manual['residual_income']['cost_of_equity_basis'] == 'override'
    assert manual['value_per_share'] < result['value_per_share']

    with app.app_context():
        company = db.session.query(Company).filter_by(ticker='VALX').one()
        inputs = derive_valuation_signal_inputs(db.session, company, valuation=result)
        assert inputs['valuation_basis'] == 'residual_income_value'
        signal = score_signal(SignalInputs(**inputs))
        assert any('residual income value' in c['explanation'] for c in signal.components)


def test_managed_care_never_falls_back_to_drugs_or_dcf(app, client):
    from app.extensions import db
    from app.models import FinancialMetric
    setup_insurer(app, client)
    with app.app_context():
        db.session.query(FinancialMetric).filter_by(concept='common_equity').delete()
        db.session.commit()
    result = client.post('/api/v1/companies/VALX/valuation', json={}).get_json()
    assert result['valuation_method'] == 'unavailable' and result['value_per_share'] is None
    assert "Neither drug rNPV nor a cash-flow DCF" in result['note']
