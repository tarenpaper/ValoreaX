"""Authenticated historical investment simulation, independent of signal evaluation."""
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from flask import Blueprint, current_app, jsonify
from marshmallow import Schema, ValidationError, fields, validate, validates_schema

from app.api.errors import ApiError
from app.api.v1.helpers import cached_generation, get_company_or_404, get_json_body
from app.extensions import db
from app.providers import get_market_provider
from app.providers.base import ProviderError
from app.providers.factory import get_news_provider
from app.services.cache_service import CacheService
from app.services.investment_backtest import comparison_benchmarks, simulate_comparison
from app.services.llm_backtest import (
    BACKTEST_PROMPT_VERSION,
    backtest_evidence,
    generate_backtest_explanation,
    inflection_points,
    news_evidence_ids,
    news_windows,
)
from app.services.price_cache import cached_series

bp = Blueprint("investment_backtest", __name__)


class BacktestSchema(Schema):
    start_date = fields.Date(required=True)
    end_date = fields.Date(required=True)
    investment = fields.Float(required=True, validate=validate.Range(min=1, max=1_000_000_000))
    explain = fields.Boolean(load_default=False)
    question = fields.String(load_default="", validate=validate.Length(max=1000))

    @validates_schema
    def dates(self, data, **kwargs):
        start, end = data["start_date"], data["end_date"]
        today = datetime.now(ZoneInfo("America/New_York")).date()
        if start >= end:
            raise ValidationError("Start date must be before end date.")
        if end >= today:
            raise ValidationError("End date must be before today to use completed daily sessions.")
        if start < date(1900, 1, 1) or (end - start).days > 365 * 15:
            raise ValidationError("Choose a period of at most 15 years, starting in 1900 or later.")


@bp.post("/companies/<identifier>/backtest")
def investment_backtest(identifier):
    company = get_company_or_404(identifier)
    args = BacktestSchema().load(get_json_body())
    provider = get_market_provider()
    if not provider.supports_history:
        raise ApiError("Configure Twelve Data to run a simulation with real historical prices.", status=422)
    start, end = args["start_date"], args["end_date"]
    warmup = start - timedelta(days=120)
    symbols = [b["symbol"] for b in comparison_benchmarks(current_app.config)]
    benchmark = symbols[0]
    cache = CacheService(db.session)
    cached_flags = []

    def history(symbol):
        series = cached_series(cache, "backtest_history", f"{provider.name}:{symbol}:{warmup}:{end}:splits:v2",
                               300, lambda: provider.get_history(symbol, warmup, end), provider=provider.name)
        cached_flags.append({"symbol": symbol, "cached": series.cached, "fetched_at": series.fetched_at})
        return series.points

    stock_prices = history(company.ticker)
    comparisons = {symbol: stock_prices if company.ticker == symbol else history(symbol)
                   for symbol in symbols}
    try:
        result = simulate_comparison(stock_prices, comparisons, start, end, args["investment"])
    except ValueError as exc:
        raise ApiError(str(exc), status=422) from exc

    payload = {"ticker": company.ticker, "benchmark": benchmark,
               "source": provider.name, "adjustment": "splits", "currency": "USD",
               "retrieval": cached_flags, **result}
    if args["explain"]:
        payload["explanation"] = _explain(company, result, benchmark, args["question"], cache)
    return jsonify(payload)


def _news_for(ticker, result, cache):
    """Headlines bracketing each detected inflection, or None when unavailable.

    News is an enhancement to the explanation, never a precondition: a provider that
    lacks history, errors, or is misconfigured simply yields no citable records.
    """
    pivots = inflection_points(result.get("curve") or [])
    if not pivots:
        return None
    try:
        provider = get_news_provider()
    except (ValueError, ProviderError):
        return None
    if not getattr(provider, "supports_history", False):
        return None
    return news_windows(provider, cache, ticker, pivots,
                        ttl=current_app.config.get("CACHE_TTL_NEWS", 3600) * 24)


def _explain(company, result, benchmark, question, cache):
    """Retrospective Plutus commentary on a finished simulation.

    Never raises: the simulation's numbers are the deliverable, so a Gemini outage or
    a missing key degrades to a status the panel renders instead of losing the result.
    """
    if not current_app.config.get("GEMINI_API_KEY"):
        return {"status": "needs_setup",
                "message": "Gemini explanation is ready to connect."}
    evidence = backtest_evidence(result, company.ticker, benchmark,
                                 news=_news_for(company.ticker, result, cache))
    window = (result["entry_date"], result["exit_date"])
    news_ids = news_evidence_ids(evidence)
    try:
        return cached_generation(
            "gemini_backtest", company, "backtest", BACKTEST_PROMPT_VERSION, evidence, question,
            lambda: generate_backtest_explanation(current_app.config, evidence, question,
                                                  window, news_ids))
    except ProviderError as exc:
        return {"status": "error", "message": str(exc)}
