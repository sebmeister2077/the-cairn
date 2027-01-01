"""contribution_work queue + map-features pending inbox key

Revision ID: 0059_contribution_work
Revises: 0058_client_fingerprints
Create Date: 2027-01-01

Splits accepting contributions from processing them. Every instance accepts
VSProxy / VsAuctionExport uploads, but only the instance holding the
``contribution-processor`` lease (a second row in ``instance_leader``) parses,
merges and publishes them.

* ``contribution_work`` — one row per job (``map-features``, ``auction:<dataset>``,
  ``auction-inbox``). Any instance bumps ``requested_seq``; the processor runs
  the job and advances ``handled_seq`` to the seq it saw before starting.
* ``map_features_contrib_state.pending_inbox_key`` — the inbox object holding a
  contributor's current full snapshot until the processor stores it as the base.
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "0059_contribution_work"
down_revision: Union[str, None] = "0058_client_fingerprints"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "contribution_work",
        sa.Column("job", sa.String(), nullable=False),
        sa.Column("requested_seq", sa.BigInteger(), server_default=sa.text("0"), nullable=False),
        sa.Column("handled_seq", sa.BigInteger(), server_default=sa.text("0"), nullable=False),
        sa.Column(
            "requested_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("requested_by", sa.String(), nullable=True),
        sa.Column("handled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.PrimaryKeyConstraint("job"),
    )
    op.execute("ALTER TABLE contribution_work ENABLE ROW LEVEL SECURITY;")
    op.add_column(
        "map_features_contrib_state",
        sa.Column("pending_inbox_key", sa.String(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("map_features_contrib_state", "pending_inbox_key")
    op.drop_table("contribution_work")
