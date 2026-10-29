"""What a cash-burning drug developer's next equity raise does to each existing share.

The drug model already charges the development and overhead spending ahead, and credits the
cash on hand. What it leaves out is who pays for the shortfall. A company that will run out
of money sells new shares, usually at a discount to the market price, so when the modelled
value is above that price the new holders buy part of it cheaply:

    value per existing share = (equity value + raise) / (shares + raise / raise price)

At a raise price equal to value per share the adjustment is zero; below it existing holders
are diluted, above it they gain.

The raise is sized by policy, not forecast: enough to hold two years of runway, or to reach
a year past the next dated catalyst if that is later, because companies raise ahead of
readouts rather than after running dry. VERIFY the discount against recent follow-on
offerings before relying on it; it varies with market conditions and deal size.
"""
from __future__ import annotations

import math
from datetime import date

TARGET_RUNWAY_QUARTERS = 8
QUARTERS_AFTER_CATALYST = 4
RAISE_DISCOUNT = 0.15
DAYS_PER_QUARTER = 365.25 / 4


def financing_adjustment(*, equity_value, shares, cash, price, next_catalyst=None, today=None) -> dict:
    """The raise the runway policy implies, and the value per share after it."""
    today = today or date.today()
    funds, burn = cash["funds"], cash["quarterly_burn"]
    result = {"status": "unavailable", "reason": None, "policy": {
        "target_runway_quarters": TARGET_RUNWAY_QUARTERS,
        "quarters_after_catalyst": QUARTERS_AFTER_CATALYST, "raise_discount": RAISE_DISCOUNT}}

    def unavailable(reason):
        return {**result, "reason": reason}

    if not cash["burning"]:
        return {**result, "status": "not_needed", "reason": "Operations do not burn cash, so no raise is needed."}
    if equity_value is None or not shares or shares <= 0:
        return unavailable("A company value and shares outstanding are required.")
    if funds is None or burn is None or burn <= 0:
        return unavailable("Liquidity and quarterly burn are required to size a raise.")
    runway = funds / burn
    target, catalyst_quarters = TARGET_RUNWAY_QUARTERS, None
    expected = date.fromisoformat(next_catalyst["expected_date"]) if next_catalyst else None
    if expected is not None and expected >= today:
        catalyst_quarters = (expected - today).days / DAYS_PER_QUARTER
        target = max(target, catalyst_quarters + QUARTERS_AFTER_CATALYST)
    shortfall = max(0.0, target * burn - funds)
    result.update(runway_quarters=runway, target_quarters=target, quarters_to_catalyst=catalyst_quarters,
                  next_catalyst=next_catalyst, quarterly_burn=burn, funds=funds, raise_amount=shortfall,
                  burn_note=cash["burn_note"], burn_confidence=cash["burn_confidence"],
                  value_per_share_before=equity_value / shares)
    if shortfall == 0:
        return {**result, "status": "not_needed", "new_shares": 0.0, "value_per_share": equity_value / shares,
                "reason": f"Cash covers the {target:.0f}-quarter target, so no raise is needed."}
    if price is None or not math.isfinite(price) or price <= 0:
        return unavailable("A current share price is required to price the raise.")
    raise_price = price * (1 - RAISE_DISCOUNT)
    new_shares = shortfall / raise_price
    adjusted = (equity_value + shortfall) / (shares + new_shares)
    result.update(status="available", raise_price=raise_price, new_shares=new_shares,
                  dilution=new_shares / shares, value_per_share=adjusted,
                  equity_value=equity_value + shortfall)
    return result
