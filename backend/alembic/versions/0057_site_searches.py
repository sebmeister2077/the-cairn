"""site_searches table for "Find a location" (site search) usage analytics

Revision ID: 0057_site_searches
Revises: 0056_process_lifecycle
Create Date: 2026-11-29

Records every site search a user starts with the panel's *Search* button
(populated by ``POST /api/site-search-analytics/search``). Kept separate from
``planned_routes`` (route planner) on purpose.

One row per distinct (identity, search_signature) within a 24h soft-dedup
window; repeats bump ``search_count`` + the matching outcome counter
(``done_count`` / ``cancelled_count`` / ``error_count``) and refresh the
latest result metrics.

Columns of note:
  * ``conditions``      — JSONB array of the *active* conditions, each
    ``{kind, ...params}`` (ids / enabled flags stripped, params whitelisted)
  * ``condition_kinds`` — sorted distinct kinds (cheap ``unnest`` aggregations)
  * ``anchors``         — JSONB ``[{x, z}]`` (labels are not stored)
  * ``preset`` / ``preset_modified`` / ``from_share_link`` — how the
    conditions were set up
  * result metrics (``elapsed_ms``, ``matched_area_km2``, ``candidate_count``,
    ``resolution``, ``warnings``, ``top_candidates``, ``funnel``) — refreshed
    from the latest *completed* run only
  * ``wait_ms``         — client-measured click → outcome time (also for
    cancelled / failed runs)

No FK on ``actor_api_key_id`` — matches ``usage_events`` / ``planned_routes``.
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql


revision: str = "0057_site_searches"
down_revision: Union[str, None] = "0056_process_lifecycle"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "site_searches",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "last_searched_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("search_count", sa.Integer(), nullable=False, server_default=sa.text("1")),
        sa.Column("done_count", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("cancelled_count", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("error_count", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("actor_api_key_id", sa.String(), nullable=True),
        sa.Column("ip_hash", sa.String(), nullable=True),
        sa.Column("search_signature", sa.String(length=40), nullable=False),
        sa.Column("last_outcome", sa.String(length=16), nullable=False),
        sa.Column("conditions", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("condition_kinds", postgresql.ARRAY(sa.Text()), nullable=False),
        sa.Column("condition_count", sa.Integer(), nullable=False),
        sa.Column("inactive_conditions", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("anchors", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("anchor_count", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("sort", sa.String(length=16), nullable=False),
        sa.Column("max_results", sa.Integer(), nullable=False),
        sa.Column("min_spacing", sa.Integer(), nullable=False),
        sa.Column("preset", sa.String(length=32), nullable=True),
        sa.Column("preset_modified", sa.Boolean(), nullable=True),
        sa.Column("from_share_link", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("auto_run", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("device_runs", sa.Integer(), nullable=True),
        sa.Column("estimated_low_ms", sa.Float(), nullable=True),
        sa.Column("estimated_high_ms", sa.Float(), nullable=True),
        sa.Column("wait_ms", sa.Float(), nullable=True),
        sa.Column("elapsed_ms", sa.Float(), nullable=True),
        sa.Column("download_bytes", sa.BigInteger(), nullable=True),
        sa.Column("matched_area_km2", sa.Float(), nullable=True),
        sa.Column("matched_cells", sa.Integer(), nullable=True),
        sa.Column("resolution", sa.String(length=8), nullable=True),
        sa.Column("candidate_count", sa.Integer(), nullable=True),
        sa.Column("warnings", postgresql.ARRAY(sa.Text()), nullable=True),
        sa.Column("top_candidates", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("funnel", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("idx_site_searches_signature", "site_searches", ["search_signature"])
    op.create_index(
        "idx_site_searches_last_searched",
        "site_searches",
        [sa.text("last_searched_at DESC")],
    )
    op.create_index(
        "idx_site_searches_actor_last",
        "site_searches",
        ["actor_api_key_id", sa.text("last_searched_at DESC")],
    )
    op.create_index(
        "idx_site_searches_ip_last",
        "site_searches",
        ["ip_hash", sa.text("last_searched_at DESC")],
    )
    op.execute("ALTER TABLE site_searches ENABLE ROW LEVEL SECURITY;")


def downgrade() -> None:
    op.drop_index("idx_site_searches_ip_last", table_name="site_searches")
    op.drop_index("idx_site_searches_actor_last", table_name="site_searches")
    op.drop_index("idx_site_searches_last_searched", table_name="site_searches")
    op.drop_index("idx_site_searches_signature", table_name="site_searches")
    op.drop_table("site_searches")
