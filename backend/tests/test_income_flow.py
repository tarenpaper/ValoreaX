"""Accounting identities, annual-period integrity and legacy filing recovery."""
import hashlib
import json
from datetime import date
from types import SimpleNamespace

import pytest

from app.models import Company, Filing, FinancialMetric, RawProviderResponse
from app.services.income_flow import build_income_flow
from app.services.normalization import normalize_company_facts

VALUES = {"revenue": 1000, "cost_of_revenue": 400, "operating_income": 300,
          "research_development": 100, "sga": 150, "pretax_income": 280,
          "interest_expense": 30, "income_tax_expense": 60, "net_income": 210}


def metrics(**changes):
    return {name: SimpleNamespace(concept=name, value=value, unit="USD", fiscal_year=2025,
        fiscal_period="FY", period_start=date(2025, 1, 1), period_end=date(2025, 12, 31),
        status="reported", form="10-K", source="sec_edgar", quality_note=None,
        xbrl_concept="NetIncomeLoss" if name == "net_income" else name, accession_number="test-2025")
        for name, value in {**VALUES, **changes}.items() if value is not None}


def assert_reconciles(result):
    assert result["status"] == "available"
    stages = {s["id"]: s["value"] for s in result["stages"]}
    for t in result["transitions"]:
        assert stages[t["source"]] - sum(a["value"] for a in t["adjustments"]) == pytest.approx(stages[t["target"]])
    assert sum(a["value"] for t in result["transitions"] for a in t["adjustments"]) == pytest.approx(stages["revenue"] - stages["net_income"])


def test_reconciles_subtotals_and_labels_calculated_residuals():
    result = build_income_flow(metrics(), 2025)
    assert_reconciles(result)
    assert result["mode"] == "sankey" and result["net_margin"] == .21
    assert [s["value"] for s in result["stages"]] == [1000, 600, 300, 280, 210]
    assert result["stages"][1]["basis"] == "derived"
    assert [a["value"] for a in result["transitions"][1]["adjustments"]] == [100, 150, 50]
    residual = result["transitions"][-1]["adjustments"][-1]
    assert residual["value"] == 10 and residual["label"] == "Other below-tax adjustments"
    assert residual["basis"] == "derived"
    assert "parent company" in result["net_income_basis"]


@pytest.mark.parametrize("overrides", [
    {"income_tax_expense": -60, "net_income": 340}, {"pretax_income": 350, "net_income": 290},
    {"operating_income": -100, "pretax_income": -120, "net_income": -150},
    {"revenue": 0, "cost_of_revenue": 0, "operating_income": -300, "pretax_income": -320, "net_income": -330},
    {"revenue": 0, "cost_of_revenue": 0, "operating_income": 0, "pretax_income": 0, "income_tax_expense": 0, "net_income": 0},
    {"cost_of_revenue": 1200, "operating_income": -300, "pretax_income": -350, "net_income": -300},
    {"gross_profit": 610}, {"gross_profit": 600, "cost_of_revenue": None},
    {"cost_of_revenue": None, "pretax_income": None}, {"operating_income": None, "pretax_income": None},
    {"research_development": 1000, "sga": 500}, {"income_tax_expense": None},
])
def test_gains_losses_missing_subtotals_and_conflicting_costs(overrides):
    result = build_income_flow(metrics(**overrides), 2025)
    assert_reconciles(result)
    assert result["mode"] == ("bridge" if any(s["value"] < 0 for s in result["stages"]) else "sankey")
    if overrides.get("revenue") == 0:
        assert result["net_margin"] is None
    if overrides.get("gross_profit") == 610:
        assert "gross_profit" not in [s["id"] for s in result["stages"]]
        assert any("do not reconcile" in w for w in result["warnings"])
    if overrides.get("research_development") == 1000:
        assert [a["value"] for a in result["transitions"][1]["adjustments"]] == [300]


@pytest.mark.parametrize("field,value", [("unit", "EUR"), ("status", "inconsistent"),
    ("value", float("nan")), ("fiscal_year", 2024), ("form", "10-Q"),
    ("period_start", date(2025, 10, 1)), ("period_end", date(2025, 12, 30))])
def test_misaligned_or_invalid_net_income_is_unavailable(field, value):
    rows = metrics()
    setattr(rows["net_income"], field, value)
    assert build_income_flow(rows, 2025)["status"] == "unavailable"


def test_missing_core_data_not_inferred_or_set_to_zero():
    for change in ({"net_income": None}, {"revenue": None}, {"revenue": -1}):
        assert build_income_flow(metrics(**change), 2025)["status"] == "unavailable"


def test_mismatched_optional_metric_is_omitted():
    rows = metrics()
    rows["research_development"].period_end = date(2024, 12, 31)
    result = build_income_flow(rows, 2025)
    assert_reconciles(result)
    assert not any(a["id"] == "research_development" for t in result["transitions"] for a in t["adjustments"])
    assert any("does not match" in w for w in result["warnings"])


def payload(net_income=210):
    facts = {concept: {"units": {"USD": [{"val": value, "start": "2025-01-01", "end": "2025-12-31",
        "fy": 2025, "fp": "FY", "form": "10-K", "filed": "2026-02-20", "accn": "test-2025"}]}}
        for concept, value in {"Revenues": 1000, "GrossProfit": 600, "ProfitLoss": net_income, "NetIncomeLoss": 200}.items()}
    return {"entityName": "Test", "cik": 1, "facts": {"us-gaap": facts}}


def test_normalization_persists_gross_profit_and_prefers_consolidated_earnings():
    rows = {m.concept: m for m in normalize_company_facts(payload(), "sec_edgar").metrics}
    assert rows["gross_profit"].value == 600 and rows["net_income"].value == 210
    assert rows["net_income"].xbrl_concept == "ProfitLoss"
    p = payload()
    del p["facts"]["us-gaap"]["ProfitLoss"]
    rows = {m.concept: m for m in normalize_company_facts(p, "sec_edgar").metrics}
    assert rows["net_income"].value == 200


def test_endpoint_recovers_legacy_fields_without_network_or_db_writes(client, db, monkeypatch):
    monkeypatch.setattr("requests.sessions.Session.request", lambda *a, **k: pytest.fail("No provider calls permitted"))
    company = Company(ticker="FLOW", name="Flow", owner_id="11111111-1111-4111-8111-111111111111")
    db.session.add(company)
    db.session.flush()
    for m in metrics(net_income=None).values():
        db.session.add(FinancialMetric(company_id=company.id, **vars(m)))
    body = json.dumps(payload())
    raw = RawProviderResponse(provider="sec_edgar", resource_type="company_facts", resource_key="1",
        content_hash=hashlib.sha256(body.encode()).hexdigest(), payload=body)
    db.session.add(raw)
    db.session.flush()
    db.session.add(Filing(company_id=company.id, raw_response_id=raw.id, accession_number="test-2025",
        fiscal_year=2025, fiscal_period="FY", form="10-K", period_end=date(2025, 12, 31), source="sec_edgar"))
    db.session.commit()
    count = db.session.query(FinancialMetric).count()
    for _ in range(2):
        response = client.get("/api/v1/companies/FLOW/income-flow")
        assert response.status_code == 200
        result = response.get_json()["periods"][0]
        assert_reconciles(result)
        assert result["stages"][-1]["value"] == 210
        assert result["stages"][-1]["basis"] == "reported"
        assert "including noncontrolling" in result["net_income_basis"]
        assert db.session.query(FinancialMetric).count() == count
    new_body = json.dumps(payload(220))
    raw.payload, raw.content_hash = new_body, hashlib.sha256(new_body.encode()).hexdigest()
    db.session.commit()
    assert client.get("/api/v1/companies/FLOW/income-flow").get_json()["periods"][0]["stages"][-1]["value"] == 220
