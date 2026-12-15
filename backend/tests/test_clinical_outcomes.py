"""Financing dilution and the lead programme's catalyst tree for drug developers."""
from dataclasses import asdict
from datetime import date, timedelta
from types import SimpleNamespace

import pytest

from app.valuation.catalyst_tree import catalyst_tree, next_catalyst
from app.valuation.financing import RAISE_DISCOUNT, TARGET_RUNWAY_QUARTERS, financing_adjustment
from app.valuation.rnpv import Asset, Economics, project_asset

TODAY = date(2026, 10, 28)


def cash(funds=400.0, burn=100.0, burning=True):
    return {"funds": funds, "quarterly_burn": burn if burning else None, "burning": burning,
            "burn_note": "note", "burn_confidence": 1.0}


def test_raise_restores_target_runway_and_dilutes_at_the_discounted_price():
    result = financing_adjustment(equity_value=2000.0, shares=100.0, cash=cash(), price=15.0, today=TODAY)
    shortfall = TARGET_RUNWAY_QUARTERS * 100 - 400
    raise_price = 15 * (1 - RAISE_DISCOUNT)
    assert result["status"] == "available" and result["raise_amount"] == shortfall
    assert result["value_per_share"] == pytest.approx((2000 + shortfall) / (100 + shortfall / raise_price))
    assert result["value_per_share"] < result["value_per_share_before"] == 20


def test_raising_above_value_is_accretive_and_a_raise_at_value_changes_nothing():
    above = financing_adjustment(equity_value=1000.0, shares=100.0, cash=cash(), price=20.0, today=TODAY)
    assert above["value_per_share"] > 10
    at_value = financing_adjustment(equity_value=1000.0, shares=100.0, cash=cash(), price=10 / (1 - RAISE_DISCOUNT), today=TODAY)
    assert at_value["value_per_share"] == pytest.approx(10)


def test_a_later_catalyst_extends_the_target_a_year_past_it():
    catalyst = {"expected_date": (TODAY + timedelta(days=730)).isoformat(), "drug_program": "X"}
    result = financing_adjustment(equity_value=2000.0, shares=100.0, cash=cash(), price=30.0,
                                  next_catalyst=catalyst, today=TODAY)
    assert result["target_quarters"] == pytest.approx(730 / (365.25 / 4) + 4)


@pytest.mark.parametrize("kwargs, status", [
    ({"cash": cash(burning=False)}, "not_needed"),
    ({"cash": cash(funds=1000.0)}, "not_needed"),
    ({"price": None}, "unavailable"),
    ({"equity_value": None}, "unavailable"),
])
def test_no_raise_without_burn_or_shortfall_and_no_price_means_no_number(kwargs, status):
    args = {"equity_value": 2000.0, "shares": 100.0, "cash": cash(), "price": 30.0, "today": TODAY, **kwargs}
    assert financing_adjustment(**args)["status"] == status


def event(program, days, kind="phase_readout", outcome="pending"):
    return SimpleNamespace(drug_program=program, event_type=kind, outcome=outcome,
                           expected_date=TODAY + timedelta(days=days), trial_phase=None,
                           source="clinicaltrials", source_url=None, external_id=None)


def test_next_catalyst_matches_names_and_skips_past_resolved_and_non_readouts():
    events = [event("VX-993 extension", -5), event("VX-993", 40, outcome="positive"),
              event("VX-993", 60, kind="trial_start"), event("vx 993 study", 90), event("Other", 10)]
    assert next_catalyst(events, ["VX-993"], TODAY)["drug_program"] == "vx 993 study"
    assert next_catalyst(events, None, TODAY)["drug_program"] == "Other"


ECONOMICS = Economics(0.8, 0.25, 0.21, 100e6)


def pipeline(name="VX-1", probability=0.151, peak=8e9):
    return Asset(name=name, kind="pipeline", base_revenue=0, peak_sales=peak, launch_year=2031,
                 years_to_peak=5, loe_year=2043, probability=probability, growth_rate=0, growth_years=3,
                 modality=None, unvalued_reason=None, development_cost_per_year=120e6)


def tree(assets, phases, **kwargs):
    built = [(asset, {"phase": phase, "indication": "pain", "values": {}}) for asset, phase in zip(assets, phases, strict=True)]
    results = [project_asset(asset, ECONOMICS, 0.1, 2026, 25) for asset in assets]
    return catalyst_tree(built, results, ECONOMICS, 0.1, 2026, 25, equity_value=5e9, shares=100e6,
                         catalysts=kwargs.pop("catalysts", []), today=TODAY, **kwargs), results


def test_success_lifts_probability_to_the_next_phase_and_failure_removes_the_programme():
    result, results = tree([pipeline()], ["phase_2"])
    assert result["pass_probability"] == pytest.approx(0.151 / 0.524)
    success = project_asset(Asset(**{**asdict(pipeline()), "probability": 0.524}), ECONOMICS, 0.1, 2026, 25).rnpv
    assert result["success_value_per_share"] == pytest.approx((5e9 - results[0].rnpv + success) / 100e6)
    assert result["failure_value_per_share"] == pytest.approx((5e9 - results[0].rnpv) / 100e6)
    assert result["failure_value_per_share"] < result["value_per_share"] < result["success_value_per_share"]


def test_lead_is_the_most_valuable_programme_and_overrides_scale_by_the_pass_rate():
    result, _ = tree([pipeline("small", peak=4e9), pipeline("big", probability=0.3)], ["phase_2", "phase_2"])
    assert result["programme"] == "big" and "30% to" in result["note"]
    # The clinical model finds the programme's trials under any of its names.
    assert result["aliases"] == []


def test_without_a_disclosed_lead_the_continuing_value_analog_stands_in():
    unvalued = Asset(**{**asdict(pipeline("undisclosed")), "peak_sales": None, "unvalued_reason": "no population"})
    continuing = {"programmes": [{"name": "undisclosed", "rnpv": 1e8, "assumed_peak_sales": 1e9}]}
    result, _ = tree([unvalued], ["phase_3"], continuing=continuing)
    assert result["programme"] == "undisclosed" and result["peak_sales_basis"] == "company_median_product"
    assert result["next_phase"] == "filed"
    assert tree([unvalued], ["phase_3"])[0] is None
