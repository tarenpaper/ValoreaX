"""Filing extraction runs inside the drug-sync request, so it must fit the function limit."""
from __future__ import annotations

import threading
import time
from types import SimpleNamespace

import pytest

from app.providers.base import ProviderError
from app.services.cache_service import CacheService
from app.valuation import drug_sync

DELAY = 0.4
COMPANY = SimpleNamespace(id=1)
REPORT = SimpleNamespace(primary_html="<p>10-K</p>")


@pytest.fixture
def gemini(monkeypatch):
    """Stub both Gemini calls with a fixed latency; record what each one was asked."""
    monkeypatch.setattr(drug_sync, "html_to_text", lambda html: "text")
    monkeypatch.setattr(drug_sync, "select_business_passages", lambda *a: ["business passage"])
    monkeypatch.setattr(drug_sync, "select_exclusivity_passages", lambda *a: ["exclusivity passage"])
    monkeypatch.setattr(drug_sync, "as_evidence", lambda passages, label: [{"text": p} for p in passages])
    calls, failing = [], set()

    def stub(name, payload):
        def generate(config, evidence):
            calls.append((name, threading.current_thread().name))
            time.sleep(DELAY)
            if name in failing:
                raise ProviderError("Gemini is temporarily unavailable. Please retry.")
            return payload
        return generate

    monkeypatch.setattr("app.valuation.drug_sync.generate_filing_business",
                        stub("business", {"pipeline": [{"name": "VLX-1"}]}))
    monkeypatch.setattr("app.valuation.drug_sync.generate_filing_exclusivity",
                        stub("exclusivity", {"rows": [{"product": "Valexor"}]}))
    return SimpleNamespace(calls=calls, failing=failing)


def extract(db, config=None, accession="0001-26-000001"):
    warnings: list[str] = []
    business, exclusivity = drug_sync._extract(
        CacheService(db.session), COMPANY, accession, REPORT,
        config or {"GEMINI_API_KEY": "test-key"}, warnings, ["Valexor"])
    return business, exclusivity, warnings


def test_both_extractions_run_side_by_side_and_are_cached(db, gemini):
    start = time.monotonic()
    business, exclusivity, warnings = extract(db)
    elapsed = time.monotonic() - start
    # In parallel the sync waits for the slower call, not the sum of both.
    assert elapsed < DELAY * 1.8
    assert {name for name, _ in gemini.calls} == {"business", "exclusivity"}
    assert all(thread != threading.main_thread().name for _, thread in gemini.calls)
    assert business["extraction_complete"] and exclusivity["rows"] == [{"product": "Valexor"}]
    assert not warnings

    gemini.calls.clear()
    assert extract(db)[:2] == (business, exclusivity)
    assert gemini.calls == []  # a filing's extraction is reused, never re-requested


def test_a_failed_extraction_warns_keeps_the_other_and_is_not_cached(db, gemini):
    gemini.failing.add("business")
    business, exclusivity, warnings = extract(db)
    assert business["extraction_complete"] is False
    assert exclusivity["rows"] == [{"product": "Valexor"}]
    assert warnings == ["Business extraction failed: Gemini is temporarily unavailable. Please retry."]

    # The next sync retries only what failed.
    gemini.failing.clear()
    gemini.calls.clear()
    business, _, warnings = extract(db)
    assert [name for name, _ in gemini.calls] == ["business"]
    assert business["extraction_complete"] and not warnings


@pytest.mark.parametrize("configured,expected", [(None, 120), (45, 45)])
def test_filing_read_timeout_stays_inside_the_function_limit(monkeypatch, configured, expected):
    from app.valuation import llm_filing

    seen = []
    monkeypatch.setattr("app.providers.gemini.generate",
                        lambda *a, read_timeout, **kw: seen.append(read_timeout) or {})
    config = {"GEMINI_FILING_TIMEOUT": configured} if configured else {}
    llm_filing.generate_filing_business(config, [])
    llm_filing.generate_filing_exclusivity(config, [])
    assert seen == [expected, expected]
    # vercel.json allows 300s; a read timeout that long is killed by the platform before
    # the sync can fall back, and nothing is cached, so every visit would repeat it.
    assert llm_filing.FILING_READ_TIMEOUT < 300
