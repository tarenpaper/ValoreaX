"""Sidebar arrangement: pin, reorder, remove and clear, per account, without losing data."""
from __future__ import annotations

import pytest

V1 = "/api/v1"
TICKERS = ["CARO", "HELX", "VALX"]


def sidebar(client):
    return [c["ticker"] for c in client.get(f"{V1}/companies").get_json()["companies"]]


@pytest.fixture()
def three(client):
    for ticker in TICKERS:
        assert client.post(f"{V1}/companies", json={"ticker": ticker}).status_code == 201
    return client


def test_new_companies_list_by_ticker_and_report_pin_state(three):
    companies = three.get(f"{V1}/companies").get_json()["companies"]
    assert [c["ticker"] for c in companies] == TICKERS
    assert all(c["pinned"] is False for c in companies)


def test_pinning_moves_to_the_top_and_unpinning_returns_to_the_rest(three):
    assert three.patch(f"{V1}/companies/VALX", json={"pinned": True}).status_code == 200
    assert sidebar(three) == ["VALX", "CARO", "HELX"]
    # A second pin joins the bottom of the pinned group.
    body = three.patch(f"{V1}/companies/HELX", json={"pinned": True}).get_json()
    assert [(c["ticker"], c["pinned"]) for c in body["companies"]] == [
        ("VALX", True), ("HELX", True), ("CARO", False)]
    # Unpinning puts it at the top of the unpinned group.
    three.patch(f"{V1}/companies/VALX", json={"pinned": False})
    assert sidebar(three) == ["HELX", "VALX", "CARO"]


def test_reorder_is_saved_and_pins_stay_on_top(three):
    three.patch(f"{V1}/companies/CARO", json={"pinned": True})
    response = three.put(f"{V1}/companies/order", json={"tickers": ["valx", "CARO", "HELX"]})
    assert response.status_code == 200
    # The pinned company stays first; the rest keep the requested relative order.
    assert [c["ticker"] for c in response.get_json()["companies"]] == ["CARO", "VALX", "HELX"]
    assert sidebar(three) == ["CARO", "VALX", "HELX"]


@pytest.mark.parametrize("tickers", [["VALX", "CARO"], ["VALX", "CARO", "HELX", "HELX"],
                                     ["VALX", "CARO", "NOPE"]])
def test_a_stale_or_partial_order_is_refused_and_changes_nothing(three, tickers):
    response = three.put(f"{V1}/companies/order", json={"tickers": tickers})
    assert response.status_code == 409
    assert sidebar(three) == TICKERS


def test_removing_hides_everywhere_but_keeps_data_and_re_adding_restores_it(three):
    three.patch(f"{V1}/companies/HELX", json={"pinned": True})
    assert three.delete(f"{V1}/companies/HELX").status_code == 200
    assert sidebar(three) == ["CARO", "VALX"]
    watchlist = three.get(f"{V1}/watchlist").get_json()
    assert "HELX" not in [c["ticker"] for c in watchlist["companies"]]
    # The stored data is still there for a direct look-up.
    detail = three.get(f"{V1}/companies/HELX").get_json()
    assert detail["counts"]["metrics"] > 0
    # Adding it back restores the same company, unpinned, at the end of the list.
    added = three.post(f"{V1}/companies", json={"ticker": "HELX"})
    assert added.status_code == 201 and added.get_json()["company"]["id"] == detail["id"]
    assert sidebar(three) == ["CARO", "VALX", "HELX"]
    assert "HELX" in [c["ticker"] for c in three.get(f"{V1}/watchlist").get_json()["companies"]]


def test_watching_a_removed_company_brings_it_back_to_the_sidebar(three):
    three.delete(f"{V1}/companies/CARO")
    assert three.post(f"{V1}/watchlist", json={"ticker": "CARO"}).status_code == 201
    assert "CARO" in sidebar(three)


def test_clear_requires_an_explicit_flag_and_keeps_data(three):
    assert three.delete(f"{V1}/companies").status_code == 422
    assert sidebar(three) == TICKERS
    response = three.delete(f"{V1}/companies?all=true")
    assert response.status_code == 200 and sorted(response.get_json()["removed"]) == TICKERS
    assert sidebar(three) == []
    assert three.get(f"{V1}/watchlist").get_json()["count"] == 0
    assert three.get(f"{V1}/companies/VALX").status_code == 200


def test_pinning_a_removed_company_is_refused(three):
    three.delete(f"{V1}/companies/VALX")
    assert three.patch(f"{V1}/companies/VALX", json={"pinned": True}).status_code == 409
    assert three.patch(f"{V1}/companies/CARO", json={"pinned": "yes"}).status_code == 422


def test_arrangement_is_per_account(app, three, token_for):
    bob = app.test_client()
    bob.environ_base["HTTP_AUTHORIZATION"] = f"Bearer {token_for('22222222-2222-4222-8222-222222222222')}"
    assert bob.post(f"{V1}/companies", json={"ticker": "VALX"}).status_code == 201
    three.patch(f"{V1}/companies/VALX", json={"pinned": True})
    three.delete(f"{V1}/companies?all=true")
    # Bob's VALX is his own row: neither pinned nor removed by Alice.
    assert [(c["ticker"], c["pinned"]) for c in bob.get(f"{V1}/companies").get_json()["companies"]] == [("VALX", False)]
    assert bob.delete(f"{V1}/companies/CARO").status_code == 404
