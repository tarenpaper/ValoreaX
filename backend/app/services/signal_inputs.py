"""Signal-engine inputs assembled from stored data.

Each `derive_*` helper reads one source (analyst coverage, catalysts, the per-drug
valuation, SEC metrics, stored news); `assemble_signal_inputs` combines them for a run.
"""
from __future__ import annotations

import logging
from datetime import UTC, date, datetime, time, timedelta
from statistics import median

from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError

from app.models import (
    AnalystConsensus,
    CatalystEvent,
    Company,
    NewsArticle,
)
from app.models.drug import PIPELINE
from app.services.cache_service import CacheService
from app.services.clinical_ml import outlook_for_signal
from app.services.derivations import biotech_profile
from app.services.market_returns import (
    PriceHistory,
    latest_catalyst_abnormal_return,
    trailing_benchmark_adjusted_return,
)
from app.services.signals import (
    BASIS_DCF,
    BASIS_OWN_RANGE,
    BASIS_PEER,
    BASIS_RESIDUAL_INCOME,
    MODEL_CATALYST_SHARE,
    W_CATALYST,
)
from app.valuation.rnpv_valuation import value_company

log = logging.getLogger("valorea.signal_inputs")

def consensus_rating_score(sb: int, b: int, h: int, s: int, ss: int) -> float | None:
    """Normalize a rating distribution to a tilt in [-1, +1] for the signal engine."""
    total = sb + b + h + s + ss
    if not total:
        return None
    return round((sb * 1.0 + b * 0.5 - s * 0.5 - ss * 1.0) / total, 4)


def derive_analyst_signal_inputs(session, company_id: int) -> dict:
    """Return {analyst_consensus, analyst_label, analyst_target_upside} from stored coverage.

    analyst_target_upside is the consensus price target vs. current price, used to
    auto-fill the signal's valuation_upside when the user hasn't supplied one.
    """
    row = session.execute(
        select(AnalystConsensus).where(AnalystConsensus.company_id == company_id)
    ).scalar_one_or_none()
    if row is None:
        return {}
    score = consensus_rating_score(row.strong_buy, row.buy, row.hold, row.sell, row.strong_sell)
    upside = None
    if row.target_consensus and row.current_price and row.current_price > 0:
        upside = round(row.target_consensus / row.current_price - 1.0, 6)
    return {
        "analyst_consensus": score,
        "analyst_label": row.consensus_label,
        "analyst_target_upside": upside,
    }


def next_catalyst_context(session, company_id: int, as_of: date | None = None) -> dict:
    """Return outcome/event_type/days_to_next for the signal engine."""
    as_of = as_of or date.today()
    catalysts = session.execute(
        select(CatalystEvent).where(CatalystEvent.company_id == company_id)
    ).scalars().all()

    resolved = [c for c in catalysts if c.outcome and c.outcome != "pending"]
    resolved.sort(key=lambda c: c.actual_date or c.expected_date or date.min, reverse=True)
    upcoming = [
        c for c in catalysts
        if c.outcome == "pending" and c.expected_date and c.expected_date >= as_of
    ]
    upcoming.sort(key=lambda c: c.expected_date)

    outcome = resolved[0].outcome if resolved else ("pending" if upcoming else None)
    event_type = resolved[0].event_type if resolved else (upcoming[0].event_type if upcoming else None)
    days_to_next = (upcoming[0].expected_date - as_of).days if upcoming else None
    resolved_on = (resolved[0].actual_date or resolved[0].expected_date) if resolved else None
    return {"catalyst_outcome": outcome, "event_type": event_type, "days_to_next_catalyst": days_to_next,
            "resolved_on": resolved_on,
            "next_event_type": upcoming[0].event_type if upcoming else None}


def _recent_outcome(context: dict, as_of: date) -> bool:
    return context["resolved_on"] is not None and (as_of - context["resolved_on"]).days <= RECENT_OUTCOME_DAYS


def readout_signal(session, company, config, as_of: date | None = None) -> dict:
    """How the clinical model's readout ratings move the signal's catalyst factor today.

    The same outlook the signal scores, in signal points: in total and for each readout
    by catalyst NCT ID. ``blocked`` says why the ratings do not count, when they do not.
    """
    as_of = as_of or date.today()
    most = W_CATALYST * MODEL_CATALYST_SHARE
    result = {"points": 0.0, "max_points": most, "value_at_stake": 0.0, "by_nct": {}, "blocked": None}
    if _recent_outcome(next_catalyst_context(session, company.id, as_of=as_of), as_of):
        result["blocked"] = "A recorded outcome from the last six months sets the catalyst factor instead."
        return result
    try:
        valuation = value_company(session, company, include_sensitivity=False)
    except SQLAlchemyError:
        raise
    except Exception:
        # Without the valuation every drug counts as unvalued; the list still loads.
        log.exception("Valuation failed for %s; readouts weighed as unvalued", company.ticker)
        valuation = None
    outlook = outlook_for_signal(session, company, config, as_of, valuation)
    if outlook is None:
        result["blocked"] = "No readout due within a year has a model rating."
        return result
    result.update(points=outlook["factor"] * most, value_at_stake=outlook["value_at_stake"])
    for drug in outlook["drugs"]:
        for readout in drug["readouts"]:
            result["by_nct"][readout["nct_id"]] = result["by_nct"].get(readout["nct_id"], 0.0) + readout["share"] * most
    return result


# --- Signal inputs derived from the drug valuation, filings and news ----------------

PEER_SET_MIN = 3                  # fewer valued peers than this and the median means nothing
OWN_RANGE_MIN_OBSERVATIONS = 30   # a trailing median needs a real window, not a few closes
NEWS_WINDOW_DAYS = 90
# A resolved catalyst outcome older than this no longer outranks the model's view of
# the readouts ahead.
RECENT_OUTCOME_DAYS = 180
NEWS_IMPACT_TIERS = ("critical", "high")
# A provider's own sentiment score is trusted above our keyword heuristic.
NEWS_METHOD_WEIGHT = {"provider": 1.0, "heuristic": 0.6}
PEER_CACHE_TTL = 300


def peer_valuation_multiples(session, company, cache=None, own=None) -> dict[str, float]:
    """price ÷ sum-of-the-parts value per share for every valued company this owner holds.

    Includes `company` itself, so the median is the premium the whole set carries. Each
    valuation costs a few milliseconds, so the result is cached briefly per owner.
    Pass ``own`` to reuse a valuation already computed for ``company``.
    """

    def compute() -> dict[str, float]:
        peers = session.execute(
            select(Company).where(Company.owner_id == company.owner_id, Company.archived.is_(False))
        ).scalars().all() if company.owner_id else [company]
        multiples: dict[str, float] = {}
        for peer in peers:
            try:
                result = (own if own is not None and peer.id == company.id
                          else value_company(session, peer, include_sensitivity=False))
            except SQLAlchemyError:
                # A failed statement leaves the session unusable until rollback, so a
                # database error is never a reason to skip on to the next peer.
                raise
            except Exception:
                # One peer's broken data must not sink another company's signal, but it
                # is a defect to fix, so it is logged rather than skipped silently.
                log.exception("Skipping peer %s: its valuation failed", peer.ticker)
                continue
            if result.get("coverage", {}).get("company_value_allowed", True) and result["price_to_sotp"]:
                multiples[peer.ticker] = round(result["price_to_sotp"], 4)
        return multiples

    if cache is None:
        return compute()
    key = f"coverage-v2:{company.owner_id}:{date.today().isoformat()}"
    payload, _ = cache.get_or_set("signal_peer_multiples", key, PEER_CACHE_TTL, compute)
    return payload


def _own_range_reference(session, company_id: int, value_per_share: float,
                         benchmark_symbol: str | None = None, *,
                         price_history: PriceHistory | None = None) -> tuple[float, str] | None:
    """The company's own trailing multiple median, for when there are too few peers.

    Each historical close is carried forward by the benchmark's move since that day, so
    the reference answers "what would this have been worth had it merely tracked the
    market?". Without that control a sector-wide rally reads as the company becoming
    expensive, which is exactly the move the momentum component reports as *nothing
    company-specific* — one fact scored twice, in opposite directions.

    Peer comparison needs no such correction: a market-wide move lifts the peer median
    too. Only this basis, judging a company against its own past, is exposed.
    """
    price_history = price_history or PriceHistory(session, company_id, benchmark_symbol)
    aligned = price_history.aligned if benchmark_symbol else []
    if len(aligned) >= OWN_RANGE_MIN_OBSERVATIONS:
        _, _, benchmark_now = aligned[-1]
        carried = [close * (benchmark_now / benchmark) / value_per_share
                   for _, close, benchmark in aligned if benchmark > 0]
        reference = median(carried) if carried else None
        if reference:
            return reference, (f"{len(carried)} daily closes, carried at "
                               f"{benchmark_symbol.upper()}")

    # No aligned benchmark history: fall back to the raw median and say which it is,
    # rather than dropping the largest component in the engine.
    closes = [row.close for row in price_history.company_rows if row.close and row.close > 0]
    if len(closes) < OWN_RANGE_MIN_OBSERVATIONS:
        return None
    reference = median([close / value_per_share for close in closes])
    return (reference, f"{len(closes)} daily closes, no benchmark to adjust against") if reference else None


def derive_valuation_signal_inputs(session, company, cache=None,
                                   benchmark_symbol: str | None = None,
                                   valuation=None, *, price_history: PriceHistory | None = None) -> dict:
    """The valuation multiple and the reference it should be judged against.

    Sum-of-the-parts value carries no terminal value, so the multiple is above 1× almost
    everywhere; only the deviation from a reference is informative.
    """

    own = valuation
    if own is None:
        own = value_company(session, company, include_sensitivity=False)
    if own.get("valuation_method") == "dcf":
        multiple = own.get("price_to_value")
        if not multiple or multiple <= 0:
            return {}
        return {"valuation_multiple": multiple, "valuation_reference": 1.0,
                "valuation_basis": BASIS_DCF,
                "valuation_basis_detail": "whole-company DCF, sensitive to growth and WACC assumptions"}
    if own.get("valuation_method") == "residual_income":
        multiple = own.get("price_to_value")
        if not multiple or multiple <= 0:
            return {}
        return {"valuation_multiple": multiple, "valuation_reference": 1.0,
                "valuation_basis": BASIS_RESIDUAL_INCOME,
                "valuation_basis_detail": "residual income, sensitive to return on equity and cost of equity"}
    if not own.get("coverage", {}).get("company_value_allowed", True):
        return {}
    multiple, value_per_share = own["price_to_sotp"], own["value_per_share"]
    if not multiple or not value_per_share:
        return {}

    multiples = peer_valuation_multiples(session, company, cache, own=own)
    if len(multiples) >= PEER_SET_MIN:
        reference = median(multiples.values())
        return {"valuation_multiple": multiple, "valuation_reference": reference,
                "valuation_basis": BASIS_PEER,
                "valuation_basis_detail": f"{len(multiples)} valued companies"}

    own_range = _own_range_reference(session, company.id, value_per_share, benchmark_symbol,
                                     price_history=price_history)
    if own_range is None:
        return {}
    reference, detail = own_range
    return {"valuation_multiple": multiple, "valuation_reference": reference,
            "valuation_basis": BASIS_OWN_RANGE, "valuation_basis_detail": detail}


def derive_structural_signal_inputs(session, company, valuation=None) -> dict:
    """Patent-cliff exposure and value concentration from the per-drug valuation."""

    result = valuation
    if result is None:
        result = value_company(session, company, include_sensitivity=False)
    if (result.get("valuation_method") in ("dcf", "residual_income")
            or not result.get("coverage", {}).get("company_value_allowed", True)):
        return {}
    valued = [a for a in result["assets"] if a["rnpv"]]
    total = result["asset_value"]
    if not valued or not total:
        return {}

    start_year = result["start_year"]
    weighted = [(a["rnpv"], max(0.0, a["loe_year"] - start_year)) for a in valued if a["loe_year"]]
    inputs: dict = {}
    if weighted:
        weight_sum = sum(rnpv for rnpv, _ in weighted)
        if weight_sum:
            inputs["exclusivity_years"] = round(
                sum(rnpv * years for rnpv, years in weighted) / weight_sum, 3)

    pipeline = sum(a["rnpv"] for a in valued if a["kind"] == PIPELINE)
    inputs["pipeline_value_share"] = round(max(0.0, pipeline) / total, 4)

    top = max(valued, key=lambda a: a["rnpv"])
    inputs["value_concentration"] = round(top["rnpv"] / total, 4)
    inputs["top_asset_name"] = top["name"]
    return inputs


def derive_financial_health_inputs(session, company_id: int) -> dict:
    """Runway, free cash flow margin and dilution, whichever the filings support."""
    profile = biotech_profile(session, company_id)
    if not profile:
        return {}
    figures = profile["figures"]

    def usable(name: str) -> float | None:
        figure = figures.get(name) or {}
        return figure.get("value") if figure.get("status") in ("reported", "derived") else None

    return {key: value for key, value in (
        ("cash_runway_quarters", usable("runway_quarters")),
        ("fcf_margin", usable("fcf_margin")),
        ("dilution_yoy", usable("dilution_yoy")),
    ) if value is not None}


def derive_news_signal_inputs(session, company_id: int, as_of: date | None = None) -> dict:
    """Sentiment from high-impact articles only, weighted by recency and by method.

    Low-impact headlines are excluded rather than averaged in: a run of routine PR would
    otherwise dilute a genuine readout. The classification is a labelled heuristic and the
    component says so.
    """
    as_of = as_of or date.today()
    cutoff = as_of - timedelta(days=NEWS_WINDOW_DAYS)
    articles = session.execute(
        select(NewsArticle).where(
            NewsArticle.company_id == company_id,
            func.lower(NewsArticle.impact).in_(NEWS_IMPACT_TIERS),
            NewsArticle.published_at >= datetime.combine(cutoff, time.min, tzinfo=UTC),
            NewsArticle.published_at < datetime.combine(as_of + timedelta(days=1), time.min, tzinfo=UTC),
        ).order_by(NewsArticle.id)
    ).scalars().all()

    weighted_sum = 0.0
    weight_total = 0.0
    counted = 0
    for article in articles:
        if (article.impact or "").lower() not in NEWS_IMPACT_TIERS:
            continue
        timestamp = article.published_at
        published = (timestamp.astimezone(UTC).date() if timestamp and timestamp.tzinfo
                     else timestamp.date() if timestamp else None)
        if published is None or published < cutoff or published > as_of:
            continue
        age = (as_of - published).days
        recency = 1.0 - (age / NEWS_WINDOW_DAYS) * 0.5      # oldest article counts half
        weight = recency * NEWS_METHOD_WEIGHT.get((article.sentiment_method or "").lower(), 0.6)
        weighted_sum += (article.sentiment_score or 0.0) * weight
        weight_total += weight
        counted += 1

    if not counted or not weight_total:
        return {}
    return {"news_sentiment": round(weighted_sum / weight_total, 4), "news_article_count": counted}


def assemble_signal_inputs(session, company, given: dict, config, as_of: date) -> tuple[dict, dict]:
    """Fill every input `given` leaves empty from stored data; (inputs, where each came from).

    One sum-of-the-parts run feeds valuation, patent-cliff and concentration, and one
    price history serves every return, so a run values the company and loads prices once.
    """
    kwargs, derived_from = dict(given), {}
    benchmark = config["MARKET_BENCHMARK_TICKER"]
    price_history = PriceHistory(session, company.id, benchmark)
    # Analyst coverage drives its own component and nothing else. It used to also
    # auto-fill valuation_upside, which let one opinion reach the score twice.
    analyst = derive_analyst_signal_inputs(session, company.id)
    if kwargs["analyst_consensus"] is None and analyst.get("analyst_consensus") is not None:
        kwargs["analyst_consensus"] = analyst["analyst_consensus"]
        derived_from["analyst_consensus"] = "analyst_coverage"
    if analyst.get("analyst_label"):
        kwargs["analyst_label"] = analyst["analyst_label"]

    own_valuation = value_company(session, company, include_sensitivity=False)

    # Valuation: the drug model's multiple against the premium its peers carry.
    if kwargs["valuation_upside"] is None:
        valuation = derive_valuation_signal_inputs(
            session, company, CacheService(session), benchmark_symbol=benchmark,
            valuation=own_valuation, price_history=price_history)
        if valuation:
            kwargs.update(valuation)
            model = {BASIS_DCF: "dcf", BASIS_RESIDUAL_INCOME: "residual_income"}.get(
                valuation["valuation_basis"], "sum_of_the_parts")
            derived_from["valuation"] = (
                f"{model} ({valuation['valuation_basis']}: {valuation['valuation_basis_detail']})")

    # Patent-cliff exposure and concentration come from the same valuation.
    structural = derive_structural_signal_inputs(session, company, valuation=own_valuation)
    if structural:
        kwargs.update(structural)
        derived_from["exclusivity_runway"] = "drug_valuation"

    for key, value in derive_financial_health_inputs(session, company.id).items():
        if kwargs.get(key) is None:
            kwargs[key] = value
            derived_from[key] = "sec_metrics"

    news = derive_news_signal_inputs(session, company.id, as_of=as_of)
    if news:
        kwargs.update(news)
        derived_from["news_sentiment"] = "news_articles (high impact only)"

    context = next_catalyst_context(session, company.id, as_of=as_of)
    # A real outcome from the last six months decides the catalyst component. Otherwise
    # the clinical model's view of the coming year's readouts does, if it has one.
    if kwargs["catalyst_outcome"] is None and not _recent_outcome(context, as_of):
        outlook = outlook_for_signal(session, company, config, as_of, own_valuation)
        if outlook is not None:
            kwargs.update(catalyst_outcome="pending", event_type=context["next_event_type"],
                          readout_outlook=round(outlook["factor"], 4),
                          readout_outlook_note=outlook["note"])
            derived_from["catalyst_outcome"] = (
                f"clinical model (experimental) on readouts due within a year; "
                f"{outlook['value_at_stake']:.0%} of drug value at stake")
    for key in ("catalyst_outcome", "event_type", "days_to_next_catalyst"):
        if kwargs[key] is None and context[key] is not None:
            kwargs[key] = context[key]
            derived_from[key] = "catalysts"
    if kwargs["abnormal_return"] is None:
        market_result = latest_catalyst_abnormal_return(
            session, company.id, benchmark, as_of,
            window_trading_days=config["MARKET_EVENT_WINDOW_TRADING_DAYS"],
            price_history=price_history)
        if market_result is None:
            market_result = trailing_benchmark_adjusted_return(
                session, company.id, benchmark, lookback_trading_days=20,
                price_history=price_history)
        if market_result is not None:
            kwargs["abnormal_return"] = market_result["abnormal_return"]
            derived_from["abnormal_return"] = (
                f"market_prices ({market_result['methodology']}; "
                f"benchmark={market_result['benchmark']}; "
                f"{market_result['start_date']} to {market_result['end_date']})"
            )
    return kwargs, derived_from
