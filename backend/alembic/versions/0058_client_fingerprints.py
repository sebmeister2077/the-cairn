"""client browser fingerprints: usage_events columns, sightings, bans

Revision ID: 0058_client_fingerprints
Revises: 0057_site_searches
Create Date: 2026-11-30

The frontend sends ``X-Client-FP: v1.<fp>.<fp_hw>`` (see frontend
``lib/fingerprint``). Both parts are HMAC'd server-side with the IP salt
before being stored (same scheme as ``ip_hash``), so the raw client digests
never reach the database.

  * ``usage_events.fp_hash`` / ``fp_hw_hash`` — fingerprint of the request
    that produced the event (filled automatically from the request context
    by ``usage_events.record``). Lets the Usage dashboard count by
    fingerprint / merged identity.
  * ``fingerprint_sightings`` — one row per (fingerprint, api key, ip hash,
    UTC day), bumped on every request. This is the graph the admin
    "linked keys" and "estimated real users" views are built from. The
    anonymous key / missing IP are stored as ``''`` so the unique key works
    without NULL semantics.
  * ``fingerprint_bans`` — manual admin bans (no automatic enforcement).
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "0058_client_fingerprints"
down_revision: Union[str, None] = "0057_site_searches"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("usage_events", sa.Column("fp_hash", sa.String(), nullable=True))
    op.add_column("usage_events", sa.Column("fp_hw_hash", sa.String(), nullable=True))
    op.create_index(
        "idx_usage_events_fp_created",
        "usage_events",
        ["fp_hash", sa.text("created_at DESC")],
        postgresql_where=sa.text("fp_hash IS NOT NULL"),
    )

    op.create_table(
        "fingerprint_sightings",
        sa.Column("fp_hash", sa.String(), nullable=False),
        sa.Column("fp_hw_hash", sa.String(), nullable=False),
        sa.Column("api_key_id", sa.String(), nullable=False, server_default=sa.text("''")),
        sa.Column("ip_hash", sa.String(), nullable=False, server_default=sa.text("''")),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("hits", sa.Integer(), nullable=False, server_default=sa.text("1")),
        sa.Column(
            "first_seen_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "last_seen_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("fp_hash", "api_key_id", "ip_hash", "day"),
    )
    op.create_index("idx_fp_sightings_day", "fingerprint_sightings", ["day"])
    op.create_index("idx_fp_sightings_key", "fingerprint_sightings", ["api_key_id"])
    op.create_index("idx_fp_sightings_hw_ip", "fingerprint_sightings", ["fp_hw_hash", "ip_hash"])
    op.execute("ALTER TABLE fingerprint_sightings ENABLE ROW LEVEL SECURITY;")

    op.create_table(
        "fingerprint_bans",
        sa.Column("fp_hash", sa.String(), nullable=False),
        sa.Column("reason", sa.String(), nullable=False),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("source_api_key_id", sa.String(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("lifted_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("fp_hash"),
    )
    op.execute("ALTER TABLE fingerprint_bans ENABLE ROW LEVEL SECURITY;")


def downgrade() -> None:
    op.drop_table("fingerprint_bans")
    op.drop_index("idx_fp_sightings_hw_ip", table_name="fingerprint_sightings")
    op.drop_index("idx_fp_sightings_key", table_name="fingerprint_sightings")
    op.drop_index("idx_fp_sightings_day", table_name="fingerprint_sightings")
    op.drop_table("fingerprint_sightings")
    op.drop_index("idx_usage_events_fp_created", table_name="usage_events")
    op.drop_column("usage_events", "fp_hw_hash")
    op.drop_column("usage_events", "fp_hash")
