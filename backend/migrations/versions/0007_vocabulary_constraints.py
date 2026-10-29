"""Enforce the controlled vocabularies and ranges the application already writes.

Each column below was a free string or float that the code only ever filled from a fixed
set; a CHECK makes any other value a write error instead of a silent illegal state.
If an existing row holds a value outside these sets, the upgrade fails and changes
nothing; find it with the matching `NOT (...)` query and correct it first.

The values are spelled out rather than imported, so later edits to the Python enums
cannot change what this revision did.
"""
from alembic import op

revision = "0007_vocabulary_constraints"
down_revision = "0006_sidebar_arrangement"
branch_labels = None
depends_on = None


def _in(column, values):
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


CONSTRAINTS = {
    "financial_metrics": {
        "ck_financial_metrics_status": _in("status", (
            "reported", "derived", "estimated", "missing", "inconsistent")),
        "ck_financial_metrics_confidence": "confidence >= 0 AND confidence <= 1",
    },
    "catalyst_events": {
        "ck_catalyst_events_outcome": _in("outcome", (
            "pending", "positive", "negative", "mixed", "withdrawn")),
    },
    "signal_runs": {
        "ck_signal_runs_signal": _in("signal", ("long", "short", "watchlist")),
        "ck_signal_runs_score": "score >= -100 AND score <= 100",
        "ck_signal_runs_confidence": "confidence >= 0 AND confidence <= 1",
    },
    "drug_assets": {
        "ck_drug_assets_kind": _in("kind", ("marketed", "pipeline", "royalty")),
        "ck_drug_assets_origin": _in("origin", ("sec_product_line", "filing_pipeline", "manual")),
    },
    "product_revenues": {
        "ck_product_revenues_classification": _in("classification", (
            "product", "royalty_collaboration", "aggregate", "non_drug", "other")),
    },
}


def upgrade():
    for table, checks in CONSTRAINTS.items():
        with op.batch_alter_table(table) as batch:
            for name, condition in checks.items():
                batch.create_check_constraint(name, condition)


def downgrade():
    for table, checks in CONSTRAINTS.items():
        with op.batch_alter_table(table) as batch:
            for name in checks:
                batch.drop_constraint(name, type_="check")
