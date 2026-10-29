"""Backlog-driven CRO growth, installed-base medtech growth, and their DCF routing."""
import json
from datetime import date
from types import SimpleNamespace

import pytest

from app.valuation.backlog import backlog_growth
from app.valuation.installed_base import (
    evidence_from_filing,
    growth_driver,
    sync_installed_base,
    validate,
)


def metric(name, value, year):
    return SimpleNamespace(concept=name, value=value, fiscal_year=year, status="reported", form="10-K",
                           unit="USD", period_end=date(year, 12, 31), source="sec_edgar",
                           xbrl_concept=name, accession_number=f"a{year}")


def history(revenue=(90, 100, 110), backlog=(180, 190, 200, 215)):
    rows = {2022: {"remaining_performance_obligation": metric("remaining_performance_obligation", backlog[0], 2022)}}
    for year, rev, rpo in zip((2023, 2024, 2025), revenue, backlog[1:], strict=True):
        rows[year] = {"revenue": metric("revenue", rev, year),
                      "remaining_performance_obligation": metric("remaining_performance_obligation", rpo, year)}
    return rows


def test_backlog_converts_at_the_median_rate_into_next_years_revenue():
    result = backlog_growth(history())
    conversions = [90 / 180, 100 / 190, 110 / 200]
    assert result["conversion"] == pytest.approx(sorted(conversions)[1])
    assert result["next_year_revenue"] == pytest.approx(result["conversion"] * 215)
    assert result["growth"] == pytest.approx(result["conversion"] * 215 / 110 - 1)
    assert result["book_to_bill"] == pytest.approx((215 - 200 + 110) / 110)


def test_backlog_growth_is_capped_and_missing_backlog_is_unavailable():
    capped = backlog_growth(history(backlog=(100, 100, 100, 400)))
    assert capped["growth"] == 0.30 and capped["warnings"]
    rows = history()
    del rows[2025]["remaining_performance_obligation"]
    assert backlog_growth(rows)["status"] == "unavailable"


CHUNK = ("Approximately 3,153,000 da Vinci procedures were performed during the year ended December 31, "
         "2025, an increase of 18% compared to approximately 2,683,000 da Vinci procedures for the year "
         "ended December 31, 2024. As of December 31, 2025, we had a da Vinci surgical system installed "
         "base of approximately 11,106 systems, an increase of 12% compared to the installed base of "
         "approximately 9,902 systems as of December 31, 2024.")
EVIDENCE = [{"id": "E1", "text": CHUNK}]


def row(metric_name="procedures", current="3,153,000", prior="2,683,000", quote=None):
    return {"platform": "da Vinci", "metric": metric_name, "current_text": current, "prior_text": prior,
            "fiscal_year": 2025, "evidence_id": "E1", "quote": quote or CHUNK.split(". ")[0]}


def test_validator_keeps_only_verbatim_quotes_holding_both_figures_as_written():
    raw = json.dumps({"rows": [
        row(),
        row("installed_base", "11,106", "9,902", CHUNK.split(". ")[1]),
        row(current="3,200,000"),                                  # not in the quote
        row(quote="Approximately 3,153,000 procedures and 2,683,000 before."),  # not verbatim
        row(prior="3,153,000"),                                    # same figure twice
        {**row(), "metric": "placements"},
    ]})
    rows = validate(raw, EVIDENCE)["rows"]
    assert [(r["metric"], r["current"], r["prior"]) for r in rows] == [
        ("procedures", 3153000, 2683000), ("installed_base", 11106, 9902)]


def test_procedures_drive_growth_before_the_installed_base():
    rows = validate(json.dumps({"rows": [row(), row("installed_base", "11,106", "9,902", CHUNK.split(". ")[1])]}), EVIDENCE)["rows"]
    driver = growth_driver({"rows": rows})
    assert driver["metric"] == "procedures" and driver["growth"] == pytest.approx(3153000 / 2683000 - 1)
    base_only = growth_driver({"rows": [r for r in rows if r["metric"] == "installed_base"]})
    assert base_only["metric"] == "installed_base" and base_only["warnings"]
    assert growth_driver(None)["status"] == growth_driver({"rows": []})["status"] == "unavailable"


def test_passage_selection_prefers_volume_narrative_over_number_heavy_tables():
    table = "<table>" + "".join(f"<tr><td>Line {i}:</td><td>1,{i:03d},000;</td></tr>" for i in range(2000)) + "</table>"
    evidence = evidence_from_filing(f"<html>{table}<p>{CHUNK}</p>{table}</html>")
    assert any("3,153,000" in e["text"] for e in evidence)


def test_sync_reads_once_per_filing_and_keeps_the_last_read_on_failure(db, monkeypatch):
    from app.providers.base import ProviderError
    from app.services.cache_service import CacheService
    calls = []

    def generate(config, evidence):
        calls.append(1)
        return {"rows": validate(json.dumps({"rows": [row()]}), [{"id": "E1", "text": evidence[0]["text"]}])["rows"]}

    monkeypatch.setattr("app.valuation.installed_base.generate_filing_installed_base", generate)
    provider = SimpleNamespace(latest_annual_report_id=lambda ticker: "acc-1",
                               get_annual_report=lambda ticker: SimpleNamespace(accession_number="acc-1", primary_html=f"<p>{CHUNK}</p>"))
    company, cache, config = SimpleNamespace(id=1, ticker="ISRG"), CacheService(db.session), {"GEMINI_API_KEY": "k"}
    first = sync_installed_base(cache, company, provider, config, [])
    assert first["accession_number"] == "acc-1" and len(first["rows"]) == 1
    assert sync_installed_base(cache, company, provider, config, []) == first and len(calls) == 1

    def broken(config, evidence):
        raise ProviderError("down")
    monkeypatch.setattr("app.valuation.installed_base.generate_filing_installed_base", broken)
    provider.latest_annual_report_id = lambda ticker: "acc-2"
    warnings = []
    assert sync_installed_base(cache, company, provider, config, warnings) == first and warnings


def test_contract_research_dcf_starts_from_backlog_unless_growth_is_overridden(app, client):
    from app.extensions import db
    from app.models import Company, FinancialMetric
    from tests.test_dcf import setup_company
    setup_company(app, client)
    with app.app_context():
        company = db.session.query(Company).filter_by(ticker="VALX").one()
        company.industry = "Services-Commercial Physical & Biological Research"
        # A CRO develops no drugs of its own; the shared fixture's product line would make it one.
        for asset in company.drug_assets:
            db.session.delete(asset)
        rows = db.session.query(FinancialMetric).filter_by(company_id=company.id, concept="revenue").all()
        for m in rows:
            db.session.add(FinancialMetric(company_id=company.id, concept="remaining_performance_obligation",
                                           value=m.value * 2, unit="USD", fiscal_year=m.fiscal_year, fiscal_period="FY",
                                           form="10-K", period_end=m.period_end, source="sec_edgar", status="reported"))
        db.session.commit()
    url = "/api/v1/companies/VALX/valuation"
    result = client.post(url, json={}).get_json()
    assert result["classification"]["subgroup"] == "contract_research"
    driver = result["dcf"]["growth_driver"]
    assert driver["status"] == "available" and result["dcf"]["growth_basis"] == "backlog"
    assert result["dcf"]["growth_rate"] == pytest.approx(driver["growth"])
    overridden = client.post(url, json={"dcf_growth_rate": 0.05}).get_json()
    assert overridden["dcf"]["growth_basis"] == "override" and overridden["dcf"]["growth_rate"] == 0.05
