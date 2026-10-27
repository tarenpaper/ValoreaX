"""Sidebar arrangement: pinned companies, a saved order, and removal that keeps data."""
import sqlalchemy as sa
from alembic import op

revision = "0006_sidebar_arrangement"
down_revision = "0005_watchlist_baskets"
branch_labels = None
depends_on = None


def upgrade():
    # Every existing company stays in the sidebar, unpinned, in the current ticker order
    # (a NULL position sorts by ticker), so nothing moves on deploy.
    op.add_column("companies",
                  sa.Column("archived", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("companies",
                  sa.Column("pinned", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("companies", sa.Column("sidebar_position", sa.Integer(), nullable=True))


def downgrade():
    op.drop_column("companies", "sidebar_position")
    op.drop_column("companies", "pinned")
    op.drop_column("companies", "archived")
