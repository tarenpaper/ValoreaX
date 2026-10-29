"""Marshmallow request schemas (input validation).

Output serialization lives in app/models/serializers.py; these schemas only validate and
coerce inbound JSON, raising ValidationError (→ HTTP 422) on bad input.
"""
from __future__ import annotations

from marshmallow import EXCLUDE, Schema, fields, validate

from app.models.common import CatalystOutcome
from app.services.baskets import MAX_MEMBERS

_OUTCOMES = [o.value for o in CatalystOutcome]


class _Base(Schema):
    class Meta:
        unknown = EXCLUDE  # ignore unexpected keys rather than 500


class DiscountRateSchema(_Base):
    """The discount rate, shared by every endpoint that runs or cites a valuation.

    It lives here rather than on the valuation blueprint because research validates the
    same input; a blueprint importing another blueprint's schema couples them to defaults
    they do not otherwise share.
    """

    discount_rate = fields.Float(load_default=None, allow_none=True,
                                 validate=validate.Range(min=0.01, max=0.5))


class ValuationAssumptionsSchema(DiscountRateSchema):
    """Shared DCF scenario inputs, also passed to research to keep its evidence aligned."""
    dcf_growth_rate = fields.Float(load_default=None, allow_none=True,
                                  validate=validate.Range(min=-0.5, max=0.5))
    dcf_terminal_growth_rate = fields.Float(load_default=0.02,
                                           validate=validate.Range(min=-0.02, max=0.04))


class IngestRequestSchema(_Base):
    ticker = fields.String(required=True, validate=validate.Length(min=1, max=16))


class WatchRequestSchema(_Base):
    ticker = fields.String(required=True, validate=validate.Length(min=1, max=16))


class BasketSchema(_Base):
    """A basket's name must be an anagram of its members' initials; `baskets.py` checks."""

    name = fields.String(required=True, validate=validate.Length(min=2, max=32))
    tickers = fields.List(fields.String(validate=validate.Length(min=1, max=16)),
                          required=True, validate=validate.Length(min=2, max=MAX_MEMBERS))


class CatalystCreateSchema(_Base):
    drug_program = fields.String(required=True, validate=validate.Length(min=1, max=256))
    event_type = fields.String(required=True, validate=validate.Length(min=1, max=32))
    indication = fields.String(load_default=None, validate=validate.Length(max=256), allow_none=True)
    trial_phase = fields.String(load_default=None, validate=validate.Length(max=32), allow_none=True)
    expected_date = fields.Date(load_default=None, allow_none=True)
    actual_date = fields.Date(load_default=None, allow_none=True)
    outcome = fields.String(load_default="pending", validate=validate.OneOf(_OUTCOMES))
    source_url = fields.Url(load_default=None, allow_none=True, require_tld=False)
    notes = fields.String(load_default=None, allow_none=True)


class CatalystUpdateSchema(_Base):
    """All fields optional for PATCH-style updates."""

    drug_program = fields.String(validate=validate.Length(min=1, max=256))
    event_type = fields.String(validate=validate.Length(min=1, max=32))
    indication = fields.String(allow_none=True)
    trial_phase = fields.String(allow_none=True)
    expected_date = fields.Date(allow_none=True)
    actual_date = fields.Date(allow_none=True)
    outcome = fields.String(validate=validate.OneOf(_OUTCOMES))
    source_url = fields.Url(allow_none=True, require_tld=False)
    notes = fields.String(allow_none=True)



class SignalRequestSchema(_Base):
    # Any subset may be supplied; missing inputs simply lower confidence.
    valuation_upside = fields.Float(load_default=None, allow_none=True)
    catalyst_outcome = fields.String(load_default=None, allow_none=True,
                                     validate=validate.OneOf(_OUTCOMES))
    event_type = fields.String(load_default=None, allow_none=True)
    days_to_next_catalyst = fields.Integer(load_default=None, allow_none=True)
    abnormal_return = fields.Float(load_default=None, allow_none=True)
    cash_runway_quarters = fields.Float(load_default=None, allow_none=True)
    fcf_margin = fields.Float(load_default=None, allow_none=True)
    dilution_yoy = fields.Float(load_default=None, allow_none=True)
    analyst_consensus = fields.Float(load_default=None, allow_none=True,
                                     validate=validate.Range(min=-1.0, max=1.0))
    manual_confidence = fields.Float(load_default=None, allow_none=True,
                                     validate=validate.Range(min=0.0, max=1.0))
    as_of_date = fields.Date(load_default=None, allow_none=True)
    auto_derive = fields.Boolean(load_default=True)  # fill gaps from stored data
    persist = fields.Boolean(load_default=True)
