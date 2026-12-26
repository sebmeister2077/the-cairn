"""Admin "Usage" dashboard — read-only analytics endpoints.

All routes are protected by :func:`app.auth.require_admin` (admin key +
WebAuthn session when enrolled) and live under ``/api/admin/usage``.

Aggregations run against the ``usage_events`` fact table created by Alembic
migration ``0016_usage_events`` and populated by:
  * :mod:`app.core.usage_events` — explicit ``record()`` calls in domain
    insert helpers (contributions, landmarks, translocators, traders,
    TL screenshot requests, backup downloads).
  * :func:`app.core.accounts_db.audit_log` — mirrors every admin action.

The dashboard is **read-only**. No endpoint here mutates state.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import logging
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

import psycopg2.extras
from fastapi import APIRouter, Depends, HTTPException, Query

from ..auth import require_admin, require_permission, resolve_key_id
from ..core import database as db
from ..core import identity_merge


logger = logging.getLogger("uvicorn.error")

router = APIRouter(prefix="/admin/usage", tags=["admin-usage"])


# ---------------------------------------------------------------------------
# Constants & helpers
# ---------------------------------------------------------------------------

_MAX_WINDOW_DAYS = 360
_DEFAULT_WINDOW_DAYS = 30
_VALID_GRANULARITIES = {"hour", "day", "week"}
_CACHE_TTL_SECONDS = 60.0
_TOP_N_CAP = 50
# Route templates are bounded-cardinality (see frontend pageTracking.ts), so
# the Pages tab can afford to return every route rather than a top-N slice.
_PAGES_TOP_N_CAP = 500


def _parse_iso(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    try:
        # Tolerate trailing 'Z'.
        if value.endswith("Z"):
            value = value[:-1] + "+00:00"
        dt = datetime.fromisoformat(value)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"invalid datetime: {exc}") from exc


def _resolve_window(
    frm: Optional[str], to: Optional[str]
) -> Tuple[datetime, datetime]:
    """Clamp the request window to ``[max-180d, now]``. Defaults to last 30d."""
    end = _parse_iso(to) or datetime.now(timezone.utc)
    start = _parse_iso(frm) or (end - timedelta(days=_DEFAULT_WINDOW_DAYS))
    if start >= end:
        raise HTTPException(status_code=400, detail="`from` must be before `to`")
    span = end - start
    if span > timedelta(days=_MAX_WINDOW_DAYS):
        raise HTTPException(
            status_code=400,
            detail=f"window may not exceed {_MAX_WINDOW_DAYS} days",
        )
    return start, end


def _resolve_granularity(value: str) -> str:
    if value not in _VALID_GRANULARITIES:
        raise HTTPException(
            status_code=400,
            detail=f"granularity must be one of {sorted(_VALID_GRANULARITIES)}",
        )
    return value


# ---------------------------------------------------------------------------
# Tiny per-process cache. Bounded by simple TTL and a small eviction cap.
# ---------------------------------------------------------------------------

_cache_lock = threading.Lock()
_cache: Dict[Tuple, Tuple[float, Any]] = {}
_CACHE_MAX_ENTRIES = 256


def _cache_get(key: Tuple) -> Optional[Any]:
    with _cache_lock:
        entry = _cache.get(key)
        if entry is None:
            return None
        ts, value = entry
        if (time.monotonic() - ts) > _CACHE_TTL_SECONDS:
            _cache.pop(key, None)
            return None
        return value


def _cache_put(key: Tuple, value: Any) -> None:
    with _cache_lock:
        if len(_cache) >= _CACHE_MAX_ENTRIES:
            # Drop oldest half. Cheap enough at this size.
            for k in sorted(_cache, key=lambda k: _cache[k][0])[: _CACHE_MAX_ENTRIES // 2]:
                _cache.pop(k, None)
        _cache[key] = (time.monotonic(), value)


def _iso(dt: Optional[datetime]) -> Optional[str]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat()


def _ensure_db() -> None:
    if not db.is_available():
        raise HTTPException(status_code=503, detail="Database not configured")


def _identity_rollup(cur, start: datetime, end: datetime, gran: str):
    """Distinct keys / IPs / fingerprints / merged identities per bucket and
    for the whole window (see :mod:`app.core.identity_merge`). Activity is
    the union of ``usage_events`` and ``fingerprint_sightings`` (the latter
    also covers requests that produced no analytics event)."""
    cur.execute(
        """SELECT NULLIF(api_key_id, '') AS key, fp_hash AS fp, fp_hw_hash AS fp_hw,
                  NULLIF(ip_hash, '') AS ip
             FROM fingerprint_sightings
            WHERE day >= (%s AT TIME ZONE 'UTC')::date
              AND day <= (%s AT TIME ZONE 'UTC')::date
           UNION
           SELECT actor_api_key_id, fp_hash, fp_hw_hash, ip_hash
             FROM usage_events
            WHERE fp_hash IS NOT NULL
              AND created_at >= %s AND created_at < %s""",
        (start, end, start, end),
    )
    uf = identity_merge.build_links(
        (r["key"], r["fp"], r["fp_hw"], r["ip"]) for r in cur.fetchall()
    )
    cur.execute(
        """SELECT date_trunc(%s, created_at) AS bucket, actor_api_key_id AS key,
                  fp_hash AS fp, ip_hash AS ip
             FROM usage_events
            WHERE created_at >= %s AND created_at < %s
              AND (actor_api_key_id IS NOT NULL OR fp_hash IS NOT NULL OR ip_hash IS NOT NULL)
         GROUP BY 1, 2, 3, 4
           UNION
           SELECT date_trunc(%s, day::timestamp AT TIME ZONE 'UTC'), NULLIF(api_key_id, ''),
                  fp_hash, NULLIF(ip_hash, '')
             FROM fingerprint_sightings
            WHERE day >= (%s AT TIME ZONE 'UTC')::date
              AND day <= (%s AT TIME ZONE 'UTC')::date""",
        (gran, start, end, gran, start, end),
    )
    activity = [(r["bucket"], r["key"], r["fp"], r["ip"]) for r in cur.fetchall()]
    per_bucket = identity_merge.count_identities(activity, uf)
    totals = identity_merge.count_identities(
        (("all", k, f, i) for _, k, f, i in activity), uf
    ).get("all", {"keys": 0, "ips": 0, "fingerprints": 0, "merged": 0})
    return per_bucket, totals, uf


# ---------------------------------------------------------------------------
# Schemas (returned as plain dicts; no Pydantic models — matches repo style)
# ---------------------------------------------------------------------------


def _empty_window_payload(start: datetime, end: datetime, granularity: str) -> dict:
    return {
        "from": _iso(start),
        "to": _iso(end),
        "granularity": granularity,
        "buckets": [],
    }


# ---------------------------------------------------------------------------
# /summary  — headline counters + deltas vs previous equal-length window.
# ---------------------------------------------------------------------------


@router.get("/summary")
async def usage_summary(
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
) -> dict:
    _ensure_db()
    start, end = _resolve_window(frm, to)
    span = end - start
    prev_start = start - span
    prev_end = start
    cache_key = ("summary", _iso(start), _iso(end))
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """SELECT category, COUNT(*)::int AS n,
                          COUNT(DISTINCT actor_api_key_id)
                              FILTER (WHERE actor_api_key_id IS NOT NULL)::int
                              AS distinct_actors
                       FROM usage_events
                      WHERE created_at >= %s AND created_at < %s
                   GROUP BY category""",
                (start, end),
            )
            current_rows = list(cur.fetchall())
            cur.execute(
                """SELECT category, COUNT(*)::int AS n
                       FROM usage_events
                      WHERE created_at >= %s AND created_at < %s
                   GROUP BY category""",
                (prev_start, prev_end),
            )
            prev_rows = list(cur.fetchall())
            cur.execute(
                """SELECT COUNT(*)::int AS total,
                          COUNT(DISTINCT actor_api_key_id)
                              FILTER (WHERE actor_api_key_id IS NOT NULL)::int AS actors
                       FROM usage_events
                      WHERE created_at >= %s AND created_at < %s""",
                (start, end),
            )
            cur_totals = dict(cur.fetchone() or {"total": 0, "actors": 0})
            cur.execute(
                """SELECT COUNT(*)::int AS total
                       FROM usage_events
                      WHERE created_at >= %s AND created_at < %s""",
                (prev_start, prev_end),
            )
            prev_totals = dict(cur.fetchone() or {"total": 0})
            _, identity_totals, _ = _identity_rollup(cur, start, end, "day")

    by_cat_curr = {r["category"]: r["n"] for r in current_rows}
    by_cat_prev = {r["category"]: r["n"] for r in prev_rows}
    categories = sorted(set(by_cat_curr) | set(by_cat_prev))
    per_category = [
        {
            "category": c,
            "count": int(by_cat_curr.get(c, 0)),
            "previous_count": int(by_cat_prev.get(c, 0)),
        }
        for c in categories
    ]

    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "previous_from": _iso(prev_start),
        "previous_to": _iso(prev_end),
        "totals": {
            "events": int(cur_totals.get("total") or 0),
            "previous_events": int(prev_totals.get("total") or 0),
            "distinct_actors": int(cur_totals.get("actors") or 0),
            # Identity counts (see /identities). ``estimated_users`` merges
            # keys that share a browser fingerprint — an estimate.
            "distinct_ips": int(identity_totals["ips"]),
            "distinct_fingerprints": int(identity_totals["fingerprints"]),
            "estimated_users": int(identity_totals["merged"]),
        },
        "per_category": per_category,
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /timeline  — generic bucketed counts, optionally filtered.
# ---------------------------------------------------------------------------


@router.get("/timeline")
async def usage_timeline(
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    granularity: str = Query("day"),
    group_by: str = Query("category", pattern="^(category|event_type)$"),
    category: Optional[str] = Query(None, max_length=64),
    event_type: Optional[str] = Query(None, max_length=128),
) -> dict:
    _ensure_db()
    start, end = _resolve_window(frm, to)
    gran = _resolve_granularity(granularity)
    cache_key = (
        "timeline", _iso(start), _iso(end), gran, group_by, category or "", event_type or "",
    )
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    where = ["created_at >= %s", "created_at < %s"]
    params: List[Any] = [start, end]
    if category:
        where.append("category = %s")
        params.append(category)
    if event_type:
        where.append("event_type = %s")
        params.append(event_type)
    where_sql = " AND ".join(where)

    group_col = "category" if group_by == "category" else "event_type"
    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"""SELECT date_trunc(%s, created_at) AS bucket,
                           {group_col} AS series,
                           COUNT(*)::int AS count
                       FROM usage_events
                      WHERE {where_sql}
                   GROUP BY bucket, series
                   ORDER BY bucket ASC, series ASC""",
                [gran, *params],
            )
            rows = list(cur.fetchall())

    buckets = [
        {
            "bucket": _iso(r["bucket"]),
            "series": r["series"],
            "count": int(r["count"]),
        }
        for r in rows
    ]
    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "granularity": gran,
        "group_by": group_by,
        "buckets": buckets,
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /heatmap — events by hour-of-day × day-of-week, UTC.
# ---------------------------------------------------------------------------


@router.get("/heatmap")
async def usage_heatmap(
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    category: Optional[str] = Query(None, max_length=64),
) -> dict:
    _ensure_db()
    start, end = _resolve_window(frm, to)
    cache_key = ("heatmap", _iso(start), _iso(end), category or "")
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    where = ["created_at >= %s", "created_at < %s"]
    params: List[Any] = [start, end]
    if category:
        where.append("category = %s")
        params.append(category)
    where_sql = " AND ".join(where)

    with db.get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""SELECT EXTRACT(DOW  FROM created_at AT TIME ZONE 'UTC')::int AS dow,
                           EXTRACT(HOUR FROM created_at AT TIME ZONE 'UTC')::int AS hour,
                           COUNT(*)::int AS count
                       FROM usage_events
                      WHERE {where_sql}
                   GROUP BY dow, hour
                   ORDER BY dow, hour""",
                params,
            )
            rows = list(cur.fetchall())

    cells = [
        {"day_of_week": int(d), "hour": int(h), "count": int(c)}
        for (d, h, c) in rows
    ]
    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "cells": cells,
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /contributions — bucketed counts grouped by sub-type.
# ---------------------------------------------------------------------------


_CONTRIBUTION_EVENT_TYPES = (
    "contribution.submitted",
    "landmark.add",
    "translocator.add",
    "trader.add",
    "tl_screenshot.uploaded",
    "admin.contribution.approve",
    "admin.contribution.reject",
    "admin.contribution.revert",
)


@router.get("/contributions")
async def usage_contributions(
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    granularity: str = Query("day"),
) -> dict:
    _ensure_db()
    start, end = _resolve_window(frm, to)
    gran = _resolve_granularity(granularity)
    cache_key = ("contributions", _iso(start), _iso(end), gran)
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """SELECT date_trunc(%s, created_at) AS bucket,
                          event_type,
                          COUNT(*)::int AS count
                       FROM usage_events
                      WHERE created_at >= %s AND created_at < %s
                        AND (category = 'contribution'
                             OR event_type LIKE 'admin.contribution.%%')
                   GROUP BY bucket, event_type
                   ORDER BY bucket, event_type""",
                (gran, start, end),
            )
            rows = list(cur.fetchall())

    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "granularity": gran,
        "buckets": [
            {
                "bucket": _iso(r["bucket"]),
                "event_type": r["event_type"],
                "count": int(r["count"]),
            }
            for r in rows
        ],
        "known_event_types": list(_CONTRIBUTION_EVENT_TYPES),
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /admin-activity — admin actions over time.
# ---------------------------------------------------------------------------


@router.get("/admin-activity")
async def usage_admin_activity(
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    granularity: str = Query("day"),
    limit_recent: int = Query(50, ge=1, le=200),
    actor_api_key_id: Optional[str] = Query(None, max_length=64),
) -> dict:
    _ensure_db()
    start, end = _resolve_window(frm, to)
    gran = _resolve_granularity(granularity)
    actor = (actor_api_key_id or "").strip() or None
    cache_key = ("admin-activity", _iso(start), _iso(end), gran, int(limit_recent), actor or "")
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    actor_sql = " AND actor_api_key_id = %s" if actor else ""
    actor_params: List[Any] = [actor] if actor else []

    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # Admins active in the window (unfiltered) so the UI can offer
            # them as filter options alongside a display name when known.
            cur.execute(
                """SELECT ue.actor_api_key_id AS actor_api_key_id,
                          u.display_name AS display_name,
                          COUNT(*)::int AS count
                       FROM usage_events ue
                       LEFT JOIN users u ON u.api_key_id::text = ue.actor_api_key_id
                      WHERE ue.category = 'admin'
                        AND ue.created_at >= %s AND ue.created_at < %s
                        AND ue.actor_api_key_id IS NOT NULL
                   GROUP BY ue.actor_api_key_id, u.display_name
                   ORDER BY count DESC""",
                (start, end),
            )
            actors = [
                {
                    "actor_api_key_id": str(r["actor_api_key_id"]),
                    "display_name": r["display_name"],
                    "count": int(r["count"]),
                }
                for r in cur.fetchall()
            ]
            cur.execute(
                f"""SELECT date_trunc(%s, created_at) AS bucket,
                          event_type AS action,
                          COUNT(*)::int AS count
                       FROM usage_events
                      WHERE category = 'admin'
                        AND created_at >= %s AND created_at < %s{actor_sql}
                   GROUP BY bucket, action
                   ORDER BY bucket, action""",
                [gran, start, end, *actor_params],
            )
            buckets = [
                {
                    "bucket": _iso(r["bucket"]),
                    "action": r["action"],
                    "count": int(r["count"]),
                }
                for r in cur.fetchall()
            ]
            cur.execute(
                f"""SELECT id, created_at, event_type AS action,
                          actor_api_key_id, metadata
                       FROM usage_events
                      WHERE category = 'admin'
                        AND created_at >= %s AND created_at < %s{actor_sql}
                   ORDER BY created_at DESC
                      LIMIT %s""",
                [start, end, *actor_params, int(limit_recent)],
            )
            recent = [
                {
                    "id": int(r["id"]),
                    "created_at": _iso(r["created_at"]),
                    "action": r["action"],
                    "actor_api_key_id": str(r["actor_api_key_id"]) if r["actor_api_key_id"] else None,
                    "metadata": r["metadata"],
                }
                for r in cur.fetchall()
            ]

    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "granularity": gran,
        "actor_api_key_id": actor,
        "actors": actors,
        "buckets": buckets,
        "recent": recent,
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /queue-velocity — median + p90 review latency + current backlog.
# ---------------------------------------------------------------------------


@router.get("/queue-velocity")
async def usage_queue_velocity(
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
) -> dict:
    _ensure_db()
    start, end = _resolve_window(frm, to)
    cache_key = ("queue-velocity", _iso(start), _iso(end))
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    out: Dict[str, Any] = {
        "from": _iso(start),
        "to": _iso(end),
        "queues": {},
        "backlog": {},
    }
    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # Map contributions: created_at -> approved_at.
            cur.execute(
                """SELECT
                        percentile_cont(0.5) WITHIN GROUP (
                            ORDER BY EXTRACT(EPOCH FROM (approved_at - created_at))
                        )::float AS median_seconds,
                        percentile_cont(0.9) WITHIN GROUP (
                            ORDER BY EXTRACT(EPOCH FROM (approved_at - created_at))
                        )::float AS p90_seconds,
                        COUNT(*)::int AS reviewed
                       FROM contributions
                      WHERE approved_at IS NOT NULL
                        AND approved_at >= %s AND approved_at < %s""",
                (start, end),
            )
            out["queues"]["map_contributions"] = dict(cur.fetchone() or {})
            # Landmark edit requests.
            cur.execute(
                """SELECT
                        percentile_cont(0.5) WITHIN GROUP (
                            ORDER BY EXTRACT(EPOCH FROM (reviewed_at - created_at))
                        )::float AS median_seconds,
                        percentile_cont(0.9) WITHIN GROUP (
                            ORDER BY EXTRACT(EPOCH FROM (reviewed_at - created_at))
                        )::float AS p90_seconds,
                        COUNT(*)::int AS reviewed
                       FROM landmark_edit_requests
                      WHERE reviewed_at IS NOT NULL
                        AND reviewed_at >= %s AND reviewed_at < %s""",
                (start, end),
            )
            out["queues"]["landmark_edits"] = dict(cur.fetchone() or {})
            # TL screenshot requests.
            cur.execute(
                """SELECT
                        percentile_cont(0.5) WITHIN GROUP (
                            ORDER BY EXTRACT(EPOCH FROM (decision_at - created_at))
                        )::float AS median_seconds,
                        percentile_cont(0.9) WITHIN GROUP (
                            ORDER BY EXTRACT(EPOCH FROM (decision_at - created_at))
                        )::float AS p90_seconds,
                        COUNT(*)::int AS reviewed
                       FROM translocator_screenshot_requests
                      WHERE decision_at IS NOT NULL
                        AND decision_at >= %s AND decision_at < %s""",
                (start, end),
            )
            out["queues"]["tl_screenshots"] = dict(cur.fetchone() or {})

            # Backlog snapshots (current "pending" counts; cheap COUNT each).
            cur.execute(
                "SELECT COUNT(*)::int AS n FROM contributions WHERE status = 'pending'"
            )
            out["backlog"]["map_contributions"] = int((cur.fetchone() or {}).get("n", 0))
            cur.execute(
                "SELECT COUNT(*)::int AS n FROM landmark_edit_requests WHERE status = 'pending'"
            )
            out["backlog"]["landmark_edits"] = int((cur.fetchone() or {}).get("n", 0))
            cur.execute(
                "SELECT COUNT(*)::int AS n "
                "FROM translocator_screenshot_requests WHERE status = 'pending'"
            )
            out["backlog"]["tl_screenshots"] = int((cur.fetchone() or {}).get("n", 0))

    _cache_put(cache_key, out)
    return out


# ---------------------------------------------------------------------------
# /downloads — backup link redemptions per bucket + recent rows.
# ---------------------------------------------------------------------------


@router.get("/downloads")
async def usage_downloads(
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    granularity: str = Query("day"),
    limit_recent: int = Query(50, ge=1, le=200),
) -> dict:
    _ensure_db()
    start, end = _resolve_window(frm, to)
    gran = _resolve_granularity(granularity)
    cache_key = ("downloads", _iso(start), _iso(end), gran, int(limit_recent))
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """SELECT date_trunc(%s, redeemed_at) AS bucket,
                          success,
                          COUNT(*)::int AS count
                       FROM backup_download_log
                      WHERE redeemed_at >= %s AND redeemed_at < %s
                   GROUP BY bucket, success
                   ORDER BY bucket""",
                (gran, start, end),
            )
            buckets = [
                {
                    "bucket": _iso(r["bucket"]),
                    "success": bool(r["success"]),
                    "count": int(r["count"]),
                }
                for r in cur.fetchall()
            ]
            cur.execute(
                """SELECT id, link_id, redeemed_at, ip_hash, user_agent,
                          success, failure_reason
                       FROM backup_download_log
                      WHERE redeemed_at >= %s AND redeemed_at < %s
                   ORDER BY redeemed_at DESC
                      LIMIT %s""",
                (start, end, int(limit_recent)),
            )
            recent = []
            for r in cur.fetchall():
                row = dict(r)
                row["redeemed_at"] = _iso(row.get("redeemed_at"))
                # Truncate ip_hash for display — the FE shouldn't need the
                # full digest, and the short prefix is plenty to dedupe.
                if row.get("ip_hash"):
                    row["ip_hash"] = row["ip_hash"][:12]
                recent.append(row)

    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "granularity": gran,
        "buckets": buckets,
        "recent": recent,
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /moderation — ip bans created/expired and user flags created/resolved.
# ---------------------------------------------------------------------------


@router.get("/moderation")
async def usage_moderation(
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    granularity: str = Query("day"),
) -> dict:
    _ensure_db()
    start, end = _resolve_window(frm, to)
    gran = _resolve_granularity(granularity)
    cache_key = ("moderation", _iso(start), _iso(end), gran)
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """SELECT date_trunc(%s, banned_at) AS bucket,
                          COUNT(*)::int AS count
                       FROM ip_bans
                      WHERE banned_at >= %s AND banned_at < %s
                   GROUP BY bucket
                   ORDER BY bucket""",
                (gran, start, end),
            )
            bans_created = [
                {"bucket": _iso(r["bucket"]), "count": int(r["count"])}
                for r in cur.fetchall()
            ]
            cur.execute(
                """SELECT date_trunc(%s, created_at) AS bucket,
                          COUNT(*)::int AS count
                       FROM user_flags
                      WHERE created_at >= %s AND created_at < %s
                   GROUP BY bucket
                   ORDER BY bucket""",
                (gran, start, end),
            )
            flags_created = [
                {"bucket": _iso(r["bucket"]), "count": int(r["count"])}
                for r in cur.fetchall()
            ]
            cur.execute(
                """SELECT date_trunc(%s, resolved_at) AS bucket,
                          COUNT(*)::int AS count
                       FROM user_flags
                      WHERE resolved_at IS NOT NULL
                        AND resolved_at >= %s AND resolved_at < %s
                   GROUP BY bucket
                   ORDER BY bucket""",
                (gran, start, end),
            )
            flags_resolved = [
                {"bucket": _iso(r["bucket"]), "count": int(r["count"])}
                for r in cur.fetchall()
            ]

    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "granularity": gran,
        "bans_created": bans_created,
        "flags_created": flags_created,
        "flags_resolved": flags_resolved,
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /api-keys — new keys per bucket + active key counts + top actors.
# ---------------------------------------------------------------------------


@router.get("/api-keys")
async def usage_api_keys(
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    granularity: str = Query("day"),
    exclude_unused: bool = Query(False),
    min_activity_gap_seconds: int = Query(0, ge=0),
) -> dict:
    _ensure_db()
    start, end = _resolve_window(frm, to)
    gran = _resolve_granularity(granularity)
    gap_seconds = max(0, int(min_activity_gap_seconds))
    cache_key = (
        "api-keys",
        _iso(start),
        _iso(end),
        gran,
        exclude_unused,
        gap_seconds,
    )
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    # When excluding unused keys, only count keys that made at least one request.
    unused_filter = "AND usage_count > 0" if exclude_unused else ""

    # When a minimum activity gap is requested, only count accounts whose last
    # recorded activity was at least `gap_seconds` after they were created
    # (``last_used_at - created_at``). ``last_used_at``/``usage_count`` update on
    # every authenticated request — the same signal the "new" base count uses —
    # so this catches accounts that kept being used without emitting telemetry.
    # It filters out keys only ever used right after creation (e.g. a user
    # clearing their browser cache) from those that kept returning.
    new_keys_params: list = [gran, start, end]
    active_keys_params: list = [gran, start, end]
    gap_filter = ""
    active_gap_filter = ""
    if gap_seconds > 0:
        gap_filter = """
                        AND last_used_at IS NOT NULL
                        AND last_used_at - created_at >= make_interval(secs => %s)"""
        new_keys_params.append(gap_seconds)
        # Mirror the filter onto the "active" line so both series describe the
        # same population of legitimate accounts: only count an actor in a
        # bucket if its account's lifespan (last_used_at - created_at) is at
        # least `gap_seconds`.
        active_gap_filter = """
                        AND EXISTS (
                            SELECT 1
                              FROM api_keys ak
                             WHERE ak.id::text = ue.actor_api_key_id
                               AND ak.last_used_at IS NOT NULL
                               AND ak.last_used_at - ak.created_at
                                       >= make_interval(secs => %s)
                        )"""
        active_keys_params.append(gap_seconds)

    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"""SELECT date_trunc(%s, created_at) AS bucket,
                          COUNT(*)::int AS count
                       FROM api_keys
                      WHERE created_at >= %s AND created_at < %s
                        {unused_filter}
                        {gap_filter}
                   GROUP BY bucket
                   ORDER BY bucket""",
                tuple(new_keys_params),
            )
            new_keys = [
                {"bucket": _iso(r["bucket"]), "count": int(r["count"])}
                for r in cur.fetchall()
            ]
            cur.execute(
                f"""SELECT date_trunc(%s, ue.created_at) AS bucket,
                          COUNT(DISTINCT ue.actor_api_key_id)::int AS count
                       FROM usage_events ue
                      WHERE ue.created_at >= %s AND ue.created_at < %s
                        AND ue.actor_api_key_id IS NOT NULL
                        {active_gap_filter}
                   GROUP BY bucket
                   ORDER BY bucket""",
                tuple(active_keys_params),
            )
            active_keys = [
                {"bucket": _iso(r["bucket"]), "count": int(r["count"])}
                for r in cur.fetchall()
            ]

    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "granularity": gran,
        "min_activity_gap_seconds": gap_seconds,
        "new_keys": new_keys,
        "active_keys": active_keys,
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /top-actors — top N actors in window by event count.
# ---------------------------------------------------------------------------


@router.get("/top-actors")
async def usage_top_actors(
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    category: Optional[str] = Query(None, max_length=64),
    limit: int = Query(10, ge=1, le=_TOP_N_CAP),
) -> dict:
    _ensure_db()
    start, end = _resolve_window(frm, to)
    cache_key = ("top-actors", _iso(start), _iso(end), category or "", int(limit))
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    where = [
        "ue.created_at >= %s",
        "ue.created_at < %s",
        "ue.actor_api_key_id IS NOT NULL",
    ]
    params: List[Any] = [start, end]
    if category:
        where.append("ue.category = %s")
        params.append(category)
    where_sql = " AND ".join(where)

    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # LEFT JOIN against users so we can surface a display name when
            # one exists. Falls back to the bare actor_api_key_id (UUID) for
            # legacy / env-var keys with no users row. Never returns the raw
            # api_key string.
            cur.execute(
                f"""SELECT ue.actor_api_key_id AS actor_api_key_id,
                           u.display_name AS display_name,
                           COUNT(*)::int AS count
                       FROM usage_events ue
                       LEFT JOIN users u ON u.api_key_id::text = ue.actor_api_key_id
                      WHERE {where_sql}
                   GROUP BY ue.actor_api_key_id, u.display_name
                   ORDER BY count DESC
                      LIMIT %s""",
                [*params, int(limit)],
            )
            rows = [
                {
                    "actor_api_key_id": str(r["actor_api_key_id"]),
                    "display_name": r["display_name"],
                    "count": int(r["count"]),
                }
                for r in cur.fetchall()
            ]

    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "category": category,
        "actors": rows,
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /pages — most-visited route templates and per-path timeline.
# ---------------------------------------------------------------------------


@router.get("/pages")
async def usage_pages(
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    granularity: str = Query("day"),
    limit: int = Query(20, ge=1, le=_PAGES_TOP_N_CAP),
    path: Optional[str] = Query(None, max_length=128),
) -> dict:
    """Return top routes by ``page.view`` event count plus a bucketed
    timeline. When ``path`` is given the timeline is filtered to that
    single route; otherwise it stacks the top-5 routes.
    """
    _ensure_db()
    start, end = _resolve_window(frm, to)
    gran = _resolve_granularity(granularity)
    cache_key = ("pages", _iso(start), _iso(end), gran, int(limit), path or "")
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """SELECT metadata->>'path' AS path,
                          COUNT(*)::int AS views,
                          COUNT(DISTINCT actor_api_key_id)::int AS distinct_actors,
                          COUNT(DISTINCT ip_hash)::int AS distinct_ips,
                          COUNT(DISTINCT fp_hash)::int AS distinct_fps
                       FROM usage_events
                      WHERE event_type = 'page.view'
                        AND created_at >= %s AND created_at < %s
                        AND metadata ? 'path'
                   GROUP BY metadata->>'path'
                   ORDER BY views DESC
                      LIMIT %s""",
                (start, end, int(limit)),
            )
            top_rows = [
                {
                    "path": r["path"],
                    "views": int(r["views"]),
                    "distinct_actors": int(r["distinct_actors"] or 0),
                    "distinct_ips": int(r["distinct_ips"] or 0),
                    "distinct_fps": int(r["distinct_fps"] or 0),
                }
                for r in cur.fetchall()
            ]

            timeline_paths: List[str]
            if path:
                timeline_paths = [path]
            else:
                timeline_paths = [r["path"] for r in top_rows[:5] if r["path"]]

            buckets: List[Dict[str, Any]] = []
            if timeline_paths:
                cur.execute(
                    """SELECT date_trunc(%s, created_at) AS bucket,
                              metadata->>'path' AS path,
                              COUNT(*)::int AS count
                           FROM usage_events
                          WHERE event_type = 'page.view'
                            AND created_at >= %s AND created_at < %s
                            AND metadata->>'path' = ANY(%s)
                       GROUP BY bucket, path
                       ORDER BY bucket, path""",
                    (gran, start, end, timeline_paths),
                )
                buckets = [
                    {
                        "bucket": _iso(r["bucket"]),
                        "path": r["path"],
                        "count": int(r["count"]),
                    }
                    for r in cur.fetchall()
                ]

    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "granularity": gran,
        "selected_path": path,
        "top": top_rows,
        "timeline": buckets,
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /page-entities — most-viewed individual items / player profiles.
# ---------------------------------------------------------------------------

# Route templates that opt into per-entity (``metadata->>'ref'``) analytics.
# Keep in sync with ``REF_ROUTES`` in the frontend ``lib/pageTracking.ts``.
_ENTITY_PATHS = {
    "/market/items/:itemId",
    "/market/players/:uid",
}


@router.get("/page-entities")
async def usage_page_entities(
    _: str = Depends(require_admin),
    path: str = Query(..., max_length=128),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    limit: int = Query(20, ge=1, le=_TOP_N_CAP),
) -> dict:
    """Return the most-viewed entities for a ref-enabled route template.

    ``page.view`` rows for these routes carry the raw entity id in
    ``metadata->>'ref'``; this groups by that ref, counts views / distinct
    actors / distinct IPs / views with no actor (``anonymous_views`` —
    ``distinct_actors`` ignores those), and joins :data:`page_entity_labels`
    for the human-readable name reported by the item/player pages.
    """
    if path not in _ENTITY_PATHS:
        raise HTTPException(status_code=400, detail="unsupported entity path")
    _ensure_db()
    start, end = _resolve_window(frm, to)
    cache_key = ("page-entities", path, _iso(start), _iso(end), int(limit))
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """SELECT e.ref AS ref,
                          e.views AS views,
                          e.distinct_actors AS distinct_actors,
                          e.distinct_ips AS distinct_ips,
                          e.distinct_fps AS distinct_fps,
                          e.anonymous_views AS anonymous_views,
                          l.label AS label
                     FROM (
                        SELECT metadata->>'ref' AS ref,
                               COUNT(*)::int AS views,
                               COUNT(DISTINCT actor_api_key_id)::int AS distinct_actors,
                               COUNT(DISTINCT ip_hash)::int AS distinct_ips,
                               COUNT(DISTINCT fp_hash)::int AS distinct_fps,
                               COUNT(*) FILTER (WHERE actor_api_key_id IS NULL)::int
                                   AS anonymous_views
                          FROM usage_events
                         WHERE event_type = 'page.view'
                           AND created_at >= %s AND created_at < %s
                           AND metadata->>'path' = %s
                           AND metadata ? 'ref'
                      GROUP BY metadata->>'ref'
                      ORDER BY views DESC
                         LIMIT %s
                     ) e
                     LEFT JOIN page_entity_labels l
                            ON l.path = %s AND l.ref = e.ref
                 ORDER BY e.views DESC""",
                (start, end, path, int(limit), path),
            )
            rows = [
                {
                    "ref": r["ref"],
                    "label": r["label"],
                    "views": int(r["views"]),
                    "distinct_actors": int(r["distinct_actors"] or 0),
                    "distinct_ips": int(r["distinct_ips"] or 0),
                    "distinct_fps": int(r["distinct_fps"] or 0),
                    "anonymous_views": int(r["anonymous_views"] or 0),
                }
                for r in cur.fetchall()
            ]

    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "path": path,
        "top": rows,
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /saved-routes — Route planner "save for road workers" analytics.
# ---------------------------------------------------------------------------


@router.get("/saved-routes")
async def usage_saved_routes(
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    granularity: str = Query("day"),
    top_limit: int = Query(20, ge=1, le=100),
    recent_limit: int = Query(50, ge=1, le=500),
    recent_offset: int = Query(0, ge=0),
    heatmap_cell: int = Query(128, ge=16, le=1024),
) -> dict:
    """Bundle of aggregations powering the admin "Saved Routes" tab.

    Returns ``summary``, ``timeline``, ``top_routes``, ``top_tl_edges``,
    ``top_start_hops``, ``endpoint_heatmap``, and ``recent`` in one
    call to minimise round-trips. The public road-worker endpoint reuses
    the same helpers but drops ``recent`` and the actor-bearing fields.
    """
    from ..core import saved_routes_db

    _ensure_db()
    start, end = _resolve_window(frm, to)
    gran = _resolve_granularity(granularity)
    cache_key = (
        "saved_routes",
        _iso(start),
        _iso(end),
        gran,
        top_limit,
        recent_limit,
        recent_offset,
        heatmap_cell,
    )
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "granularity": gran,
        "summary": saved_routes_db.summary(start, end),
        "timeline": saved_routes_db.timeline(start, end, gran),
        "top_routes": saved_routes_db.top_routes(start, end, top_limit),
        "top_tl_edges": saved_routes_db.top_tl_edges(start, end, top_limit),
        "top_start_hops": saved_routes_db.top_start_hops(start, end, top_limit),
        "endpoint_heatmap": saved_routes_db.endpoint_heatmap(start, end, heatmap_cell),
        "recent": saved_routes_db.list_recent(
            start, end, limit=recent_limit, offset=recent_offset
        ),
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /promo — promotion-banner interaction analytics.
# ---------------------------------------------------------------------------

# The interactions recorded by the frontend promo banner. Order defines the
# funnel (top → bottom) shown in the dashboard.
_PROMO_ACTIONS = (
    "impression",
    "details_open",
    "map_click",
    "announcement_click",
    "dismiss",
)


@router.get("/promo")
async def usage_promo(
    # Readable by admins AND non-admin holders of the ``manage_promos``
    # permission, so promo managers can see analytics for their banners.
    _: str = Depends(require_permission("manage_promos")),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    granularity: str = Query("day"),
    promo_id: Optional[str] = Query(None, max_length=64),
    recent_limit: int = Query(50, ge=1, le=200),
) -> dict:
    """Bundle of aggregations powering the admin "Promo" tab.

    Every row is a ``category = 'promo'`` event (``promo.<action>``). Returns
    per-action totals, the dismiss after-details split, a per-promo breakdown,
    a bucketed timeline, and a recent-events feed — all in one call. When
    ``promo_id`` is supplied every aggregate is scoped to that promotion.
    """
    _ensure_db()
    start, end = _resolve_window(frm, to)
    gran = _resolve_granularity(granularity)
    cache_key = ("promo", _iso(start), _iso(end), gran, promo_id or "", int(recent_limit))
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    # Shared WHERE clause. ``promo_id`` is an optional scope filter.
    base_where = ["category = 'promo'", "created_at >= %s", "created_at < %s"]
    recent_where = ["ue.category = 'promo'", "ue.created_at >= %s", "ue.created_at < %s"]
    base_params: List[Any] = [start, end]
    if promo_id:
        base_where.append("metadata->>'promo_id' = %s")
        recent_where.append("ue.metadata->>'promo_id' = %s")
        base_params.append(promo_id)
    where_sql = " AND ".join(base_where)
    recent_where_sql = " AND ".join(recent_where)

    def _action(event_type: str) -> str:
        return event_type[len("promo.") :] if event_type.startswith("promo.") else event_type

    summary: Dict[str, Dict[str, int]] = {
        a: {"count": 0, "distinct_actors": 0, "distinct_ips": 0, "distinct_fps": 0} for a in _PROMO_ACTIONS
    }
    dismiss_split = {"after_details": 0, "outright": 0, "unknown": 0}
    by_promo_map: Dict[str, Dict[str, int]] = {}
    promo_ids: List[str] = []
    timeline: List[Dict[str, Any]] = []
    recent: List[Dict[str, Any]] = []

    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # Per-action totals.
            cur.execute(
                f"""SELECT event_type,
                           COUNT(*)::int AS count,
                           COUNT(DISTINCT actor_api_key_id)::int AS distinct_actors,
                           COUNT(DISTINCT ip_hash)::int AS distinct_ips,
                           COUNT(DISTINCT fp_hash)::int AS distinct_fps
                        FROM usage_events
                       WHERE {where_sql}
                    GROUP BY event_type""",
                base_params,
            )
            for r in cur.fetchall():
                summary[_action(r["event_type"])] = {
                    "count": int(r["count"]),
                    "distinct_actors": int(r["distinct_actors"] or 0),
                    "distinct_ips": int(r["distinct_ips"] or 0),
                    "distinct_fps": int(r["distinct_fps"] or 0),
                }

            # Dismiss after-details split.
            cur.execute(
                f"""SELECT metadata->>'after_details' AS after_details,
                           COUNT(*)::int AS count
                        FROM usage_events
                       WHERE {where_sql} AND event_type = 'promo.dismiss'
                    GROUP BY 1""",
                base_params,
            )
            for r in cur.fetchall():
                val = r["after_details"]
                if val == "true":
                    dismiss_split["after_details"] = int(r["count"])
                elif val == "false":
                    dismiss_split["outright"] = int(r["count"])
                else:
                    dismiss_split["unknown"] = int(r["count"])

            # Per-promo breakdown (always across all promos in the window so the
            # tab's promo picker can list them, even when scoped).
            cur.execute(
                """SELECT metadata->>'promo_id' AS promo_id,
                          event_type,
                          COUNT(*)::int AS count
                       FROM usage_events
                      WHERE category = 'promo'
                        AND created_at >= %s AND created_at < %s
                        AND metadata ? 'promo_id'
                   GROUP BY 1, 2""",
                [start, end],
            )
            for r in cur.fetchall():
                pid = r["promo_id"]
                bucket = by_promo_map.setdefault(pid, {a: 0 for a in _PROMO_ACTIONS})
                bucket[_action(r["event_type"])] = int(r["count"])
            promo_ids = sorted(by_promo_map.keys())

            # Bucketed timeline per action.
            cur.execute(
                f"""SELECT date_trunc(%s, created_at) AS bucket,
                           event_type,
                           COUNT(*)::int AS count
                        FROM usage_events
                       WHERE {where_sql}
                    GROUP BY bucket, event_type
                    ORDER BY bucket""",
                [gran, *base_params],
            )
            for r in cur.fetchall():
                timeline.append(
                    {
                        "bucket": _iso(r["bucket"]),
                        "series": _action(r["event_type"]),
                        "count": int(r["count"]),
                    }
                )

            # Recent events feed. Joins users for a display name; anonymous
            # visitors surface as ``actor = null``.
            cur.execute(
                f"""SELECT ue.created_at AS created_at,
                           ue.event_type AS event_type,
                           ue.metadata->>'promo_id' AS promo_id,
                           ue.metadata->>'after_details' AS after_details,
                           u.display_name AS display_name
                        FROM usage_events ue
                        LEFT JOIN users u ON u.api_key_id::text = ue.actor_api_key_id
                       WHERE {recent_where_sql}
                    ORDER BY ue.created_at DESC
                       LIMIT %s""",
                [*base_params, int(recent_limit)],
            )
            for r in cur.fetchall():
                after = r["after_details"]
                recent.append(
                    {
                        "created_at": _iso(r["created_at"]),
                        "action": _action(r["event_type"]),
                        "promo_id": r["promo_id"],
                        "after_details": True if after == "true" else False if after == "false" else None,
                        "actor": r["display_name"],
                    }
                )

    by_promo = [
        {"promo_id": pid, "actions": by_promo_map[pid]} for pid in promo_ids
    ]

    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "granularity": gran,
        "selected_promo_id": promo_id,
        "promo_ids": promo_ids,
        "summary": summary,
        "dismiss_split": dismiss_split,
        "by_promo": by_promo,
        "timeline": timeline,
        "recent": recent,
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /guides — onboarding-guide funnel (generic across guides).
#
# Sourced from ``guide.*`` rows (category ``guide``) recorded by
# ``usage_ingest.record_guide_event``. "Visitors" are approximated as distinct
# COALESCE(api key, browser fingerprint, IP hash).
# ---------------------------------------------------------------------------

_VISITOR_SQL = "COALESCE(actor_api_key_id, fp_hash, ip_hash)"


@router.get("/guides")
async def usage_guides(
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    granularity: str = Query("day"),
    guide_id: Optional[str] = Query(None, max_length=48),
) -> dict:
    """Per-guide shown/completed/skipped counts, where people skip, and a
    timeline. ``skip_steps`` and ``timeline`` are scoped to ``guide_id`` when
    given; ``by_guide`` always lists every guide seen in the window."""
    _ensure_db()
    start, end = _resolve_window(frm, to)
    gran = _resolve_granularity(granularity)
    cache_key = ("guides", _iso(start), _iso(end), gran, guide_id or "")
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    scope_sql = "category = 'guide' AND created_at >= %s AND created_at < %s"
    scope_params: List[Any] = [start, end]
    if guide_id:
        scope_sql += " AND metadata->>'guide_id' = %s"
        scope_params.append(guide_id)

    by_guide: List[Dict[str, Any]] = []
    skip_steps: List[Dict[str, Any]] = []
    timeline: List[Dict[str, Any]] = []

    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"""SELECT metadata->>'guide_id' AS guide_id,
                          COUNT(*) FILTER (WHERE event_type = 'guide.shown')::int AS shown,
                          COUNT(*) FILTER (WHERE event_type = 'guide.shown'
                                           AND metadata->>'trigger' = 'auto')::int AS shown_auto,
                          COUNT(*) FILTER (WHERE event_type = 'guide.shown'
                                           AND metadata->>'trigger' = 'manual')::int AS shown_manual,
                          COUNT(*) FILTER (WHERE event_type = 'guide.completed')::int AS completed,
                          COUNT(*) FILTER (WHERE event_type = 'guide.skipped')::int AS skipped,
                          COUNT(DISTINCT {_VISITOR_SQL})
                              FILTER (WHERE event_type = 'guide.shown')::int AS visitors_shown,
                          COUNT(DISTINCT {_VISITOR_SQL})
                              FILTER (WHERE event_type = 'guide.completed')::int AS visitors_completed,
                          COUNT(DISTINCT {_VISITOR_SQL})
                              FILTER (WHERE event_type = 'guide.skipped')::int AS visitors_skipped
                     FROM usage_events
                    WHERE category = 'guide'
                      AND created_at >= %s AND created_at < %s
                      AND metadata ? 'guide_id'
                 GROUP BY 1
                 ORDER BY 1""",
                [start, end],
            )
            by_guide = [dict(r) for r in cur.fetchall()]

            cur.execute(
                f"""SELECT (metadata->>'step')::int AS step, COUNT(*)::int AS count
                     FROM usage_events
                    WHERE {scope_sql}
                      AND event_type = 'guide.skipped'
                      AND metadata ? 'step'
                 GROUP BY 1
                 ORDER BY 1""",
                scope_params,
            )
            skip_steps = [{"step": int(r["step"]), "count": int(r["count"])} for r in cur.fetchall()]

            cur.execute(
                f"""SELECT date_trunc(%s, created_at) AS bucket,
                          event_type,
                          COUNT(*)::int AS count
                     FROM usage_events
                    WHERE {scope_sql}
                 GROUP BY 1, 2
                 ORDER BY 1""",
                [gran, *scope_params],
            )
            for r in cur.fetchall():
                timeline.append(
                    {
                        "bucket": _iso(r["bucket"]),
                        "series": r["event_type"].split(".", 1)[-1],
                        "count": int(r["count"]),
                    }
                )

    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "granularity": gran,
        "selected_guide_id": guide_id,
        "by_guide": by_guide,
        "skip_steps": skip_steps,
        "timeline": timeline,
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /groupings — TL groupings file import/export usage.
#
# Sourced from ``grouping.*`` rows (category ``grouping``) recorded by
# ``usage_ingest.record_grouping_event``.
# ---------------------------------------------------------------------------


@router.get("/groupings")
async def usage_groupings(
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    granularity: str = Query("day"),
    recent_limit: int = Query(50, ge=1, le=200),
) -> dict:
    """Import/export counters, a timeline, and a recent-events feed."""
    _ensure_db()
    start, end = _resolve_window(frm, to)
    gran = _resolve_granularity(granularity)
    cache_key = ("groupings", _iso(start), _iso(end), gran, int(recent_limit))
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    summary: Dict[str, Dict[str, int]] = {
        a: {"count": 0, "visitors": 0, "groupings": 0}
        for a in ("export", "import", "import_invalid")
    }
    import_modes = {"merge": 0, "replace": 0}
    timeline: List[Dict[str, Any]] = []
    recent: List[Dict[str, Any]] = []

    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"""SELECT event_type,
                          COUNT(*)::int AS count,
                          COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors,
                          COALESCE(SUM((metadata->>'count')::int)
                              FILTER (WHERE metadata ? 'count'), 0)::int AS groupings
                     FROM usage_events
                    WHERE category = 'grouping'
                      AND created_at >= %s AND created_at < %s
                 GROUP BY 1""",
                [start, end],
            )
            for r in cur.fetchall():
                action = r["event_type"].split(".", 1)[-1]
                if action in summary:
                    summary[action] = {
                        "count": int(r["count"]),
                        "visitors": int(r["visitors"] or 0),
                        "groupings": int(r["groupings"] or 0),
                    }

            cur.execute(
                """SELECT metadata->>'mode' AS mode, COUNT(*)::int AS count
                     FROM usage_events
                    WHERE event_type = 'grouping.import'
                      AND created_at >= %s AND created_at < %s
                 GROUP BY 1""",
                [start, end],
            )
            for r in cur.fetchall():
                if r["mode"] in import_modes:
                    import_modes[r["mode"]] = int(r["count"])

            cur.execute(
                """SELECT date_trunc(%s, created_at) AS bucket,
                          event_type,
                          COUNT(*)::int AS count
                     FROM usage_events
                    WHERE category = 'grouping'
                      AND created_at >= %s AND created_at < %s
                 GROUP BY 1, 2
                 ORDER BY 1""",
                [gran, start, end],
            )
            for r in cur.fetchall():
                timeline.append(
                    {
                        "bucket": _iso(r["bucket"]),
                        "series": r["event_type"].split(".", 1)[-1],
                        "count": int(r["count"]),
                    }
                )

            cur.execute(
                """SELECT ue.created_at AS created_at,
                          ue.event_type AS event_type,
                          ue.metadata->>'mode' AS mode,
                          (ue.metadata->>'count')::int AS count,
                          u.display_name AS display_name
                     FROM usage_events ue
                     LEFT JOIN users u ON u.api_key_id::text = ue.actor_api_key_id
                    WHERE ue.category = 'grouping'
                      AND ue.created_at >= %s AND ue.created_at < %s
                 ORDER BY ue.created_at DESC
                    LIMIT %s""",
                [start, end, int(recent_limit)],
            )
            for r in cur.fetchall():
                recent.append(
                    {
                        "created_at": _iso(r["created_at"]),
                        "action": r["event_type"].split(".", 1)[-1],
                        "mode": r["mode"],
                        "count": r["count"],
                        "actor": r["display_name"],
                    }
                )

    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "granularity": gran,
        "summary": summary,
        "import_modes": import_modes,
        "timeline": timeline,
        "recent": recent,
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /converter — market Item Converter usage.
#
# Sourced from ``converter.*`` rows (category ``converter``) recorded by
# ``usage_ingest.record_converter_event``, plus the existing ``page.view``
# rows for the converter route so the dashboard can show a view → convert
# funnel.
# ---------------------------------------------------------------------------

_CONVERTER_PATH = "/market/converter"
_CONVERTER_ACTIONS = ("convert", "quick_pick", "swap", "shared_open")
# ``have`` is written by our own ingest endpoint, but guard the lateral
# expansion so a malformed row can never fail the whole bundle.
_CONVERTER_HAVE_SQL = (
    "jsonb_array_elements(CASE WHEN jsonb_typeof(ue.metadata->'have') = 'array' "
    "THEN ue.metadata->'have' ELSE '[]'::jsonb END)"
)


@router.get("/converter")
async def usage_converter(
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    granularity: str = Query("day"),
    top_limit: int = Query(15, ge=1, le=100),
    recent_limit: int = Query(50, ge=1, le=200),
) -> dict:
    """Funnel, most-converted items/pairs, setting mix, timeline and a recent
    feed for the market Item Converter page, in one call."""
    _ensure_db()
    start, end = _resolve_window(frm, to)
    gran = _resolve_granularity(granularity)
    cache_key = ("converter", _iso(start), _iso(end), gran, int(top_limit), int(recent_limit))
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    window_params: List[Any] = [start, end]
    scope_sql = "ue.category = 'converter' AND ue.created_at >= %s AND ue.created_at < %s"
    convert_sql = f"{scope_sql} AND ue.event_type = 'converter.convert'"

    summary: Dict[str, Dict[str, int]] = {
        a: {"count": 0, "visitors": 0} for a in _CONVERTER_ACTIONS
    }
    page_views = {"count": 0, "visitors": 0}
    basket_sizes: List[Dict[str, int]] = []
    bases: List[Dict[str, Any]] = []
    windows: List[Dict[str, Any]] = []
    timeline: List[Dict[str, Any]] = []
    recent: List[Dict[str, Any]] = []

    def _item_rows(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        return [
            {
                "item_id": int(r["item_id"]),
                "name": r["name"],
                "count": int(r["count"]),
                "visitors": int(r["visitors"] or 0),
            }
            for r in rows
        ]

    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"""SELECT event_type,
                          COUNT(*)::int AS count,
                          COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors
                     FROM usage_events ue
                    WHERE {scope_sql}
                 GROUP BY 1""",
                window_params,
            )
            for r in cur.fetchall():
                action = r["event_type"].split(".", 1)[-1]
                if action in summary:
                    summary[action] = {
                        "count": int(r["count"]),
                        "visitors": int(r["visitors"] or 0),
                    }

            cur.execute(
                f"""SELECT COUNT(*)::int AS count,
                          COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors
                     FROM usage_events
                    WHERE event_type = 'page.view'
                      AND metadata->>'path' = %s
                      AND created_at >= %s AND created_at < %s""",
                [_CONVERTER_PATH, start, end],
            )
            r = cur.fetchone()
            if r:
                page_views = {"count": int(r["count"] or 0), "visitors": int(r["visitors"] or 0)}

            cur.execute(
                f"""SELECT LEAST((ue.metadata->>'lines')::int, 5) AS lines,
                          COUNT(*)::int AS count
                     FROM usage_events ue
                    WHERE {convert_sql} AND ue.metadata ? 'lines'
                 GROUP BY 1
                 ORDER BY 1""",
                window_params,
            )
            basket_sizes = [
                {"lines": int(r["lines"]), "count": int(r["count"])} for r in cur.fetchall()
            ]

            for key, out in (("basis", bases), ("window", windows)):
                cur.execute(
                    f"""SELECT ue.metadata->>%s AS value, COUNT(*)::int AS count
                         FROM usage_events ue
                        WHERE {convert_sql} AND ue.metadata ? %s
                     GROUP BY 1
                     ORDER BY 2 DESC""",
                    [key, *window_params, key],
                )
                out.extend({"value": r["value"], "count": int(r["count"])} for r in cur.fetchall())

            def _top_by_want(event_type: str) -> List[Dict[str, Any]]:
                cur.execute(
                    f"""SELECT (ue.metadata->>'want_id')::int AS item_id,
                              MAX(ue.metadata->>'want_name') AS name,
                              COUNT(*)::int AS count,
                              COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors
                         FROM usage_events ue
                        WHERE {scope_sql}
                          AND ue.event_type = %s
                          AND ue.metadata ? 'want_id'
                     GROUP BY 1
                     ORDER BY 3 DESC, 4 DESC
                        LIMIT %s""",
                    [*window_params, event_type, int(top_limit)],
                )
                return _item_rows(cur.fetchall())

            top_targets = _top_by_want("converter.convert")
            top_quick_picks = _top_by_want("converter.quick_pick")

            cur.execute(
                f"""SELECT (h->>'id')::int AS item_id,
                          MAX(h->>'name') AS name,
                          COUNT(*)::int AS count,
                          COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors
                     FROM usage_events ue
                     CROSS JOIN LATERAL {_CONVERTER_HAVE_SQL} AS h
                    WHERE {convert_sql}
                 GROUP BY 1
                 ORDER BY 3 DESC, 4 DESC
                    LIMIT %s""",
                [*window_params, int(top_limit)],
            )
            top_inputs = _item_rows(cur.fetchall())

            cur.execute(
                f"""SELECT (h->>'id')::int AS from_id,
                          MAX(h->>'name') AS from_name,
                          (ue.metadata->>'want_id')::int AS to_id,
                          MAX(ue.metadata->>'want_name') AS to_name,
                          COUNT(*)::int AS count,
                          COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors
                     FROM usage_events ue
                     CROSS JOIN LATERAL {_CONVERTER_HAVE_SQL} AS h
                    WHERE {convert_sql} AND ue.metadata ? 'want_id'
                 GROUP BY 1, 3
                 ORDER BY 5 DESC, 6 DESC
                    LIMIT %s""",
                [*window_params, int(top_limit)],
            )
            top_pairs = [
                {
                    "from_id": int(r["from_id"]),
                    "from_name": r["from_name"],
                    "to_id": int(r["to_id"]),
                    "to_name": r["to_name"],
                    "count": int(r["count"]),
                    "visitors": int(r["visitors"] or 0),
                }
                for r in cur.fetchall()
            ]

            cur.execute(
                f"""SELECT date_trunc(%s, ue.created_at) AS bucket,
                          ue.event_type,
                          COUNT(*)::int AS count
                     FROM usage_events ue
                    WHERE {scope_sql}
                 GROUP BY 1, 2
                 UNION ALL
                   SELECT date_trunc(%s, created_at) AS bucket,
                          event_type,
                          COUNT(*)::int AS count
                     FROM usage_events
                    WHERE event_type = 'page.view'
                      AND metadata->>'path' = %s
                      AND created_at >= %s AND created_at < %s
                 GROUP BY 1, 2
                 ORDER BY 1""",
                [gran, *window_params, gran, _CONVERTER_PATH, start, end],
            )
            for r in cur.fetchall():
                series = "view" if r["event_type"] == "page.view" else r["event_type"].split(".", 1)[-1]
                timeline.append(
                    {"bucket": _iso(r["bucket"]), "series": series, "count": int(r["count"])}
                )

            cur.execute(
                f"""SELECT ue.created_at AS created_at,
                          ue.event_type AS event_type,
                          ue.metadata AS metadata,
                          u.display_name AS display_name
                     FROM usage_events ue
                     LEFT JOIN users u ON u.api_key_id::text = ue.actor_api_key_id
                    WHERE {scope_sql}
                 ORDER BY ue.created_at DESC
                    LIMIT %s""",
                [*window_params, int(recent_limit)],
            )
            for r in cur.fetchall():
                meta = r["metadata"] if isinstance(r["metadata"], dict) else {}
                have = meta.get("have")
                recent.append(
                    {
                        "created_at": _iso(r["created_at"]),
                        "action": r["event_type"].split(".", 1)[-1],
                        "have": [h.get("name") for h in have if isinstance(h, dict)]
                        if isinstance(have, list)
                        else [],
                        "want": meta.get("want_name"),
                        "basis": meta.get("basis"),
                        "window": meta.get("window"),
                        "gears": meta.get("gears"),
                        "actor": r["display_name"],
                    }
                )

    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "granularity": gran,
        "page_views": page_views,
        "summary": summary,
        "basket_sizes": basket_sizes,
        "bases": bases,
        "windows": windows,
        "top_targets": top_targets,
        "top_inputs": top_inputs,
        "top_pairs": top_pairs,
        "top_quick_picks": top_quick_picks,
        "timeline": timeline,
        "recent": recent,
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /item-search — market Item Search (/market/items) usage.
#
# Sourced from ``item_search.*`` rows (category ``item_search``) recorded by
# ``usage_ingest.record_item_search_event``, plus ``page.view`` rows for the
# search route. The key question is *how* people leave the page towards an
# item: a "Recently viewed" chip, a result after typing a query, or a result
# picked while just browsing the (sorted / filtered) list.
# ---------------------------------------------------------------------------

_ITEM_SEARCH_PATH = "/market/items"
_ITEM_SEARCH_ACTIONS = ("search", "filter", "result_click", "recent_click", "recent_clear")
_ITEM_SEARCH_POSITION_BUCKETS = ("1", "2", "3", "4-5", "6-10", "11-25", "26+")


@router.get("/item-search")
async def usage_item_search(
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    granularity: str = Query("day"),
    top_limit: int = Query(20, ge=1, le=100),
    recent_limit: int = Query(50, ge=1, le=200),
) -> dict:
    """Funnel, click sources, top / zero-result queries, clicked items, filter
    mix, click positions, timeline and a recent feed for the Item Search page."""
    _ensure_db()
    start, end = _resolve_window(frm, to)
    gran = _resolve_granularity(granularity)
    cache_key = ("item_search", _iso(start), _iso(end), gran, int(top_limit), int(recent_limit))
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    window_params: List[Any] = [start, end]
    scope_sql = "ue.category = 'item_search' AND ue.created_at >= %s AND ue.created_at < %s"
    search_sql = f"{scope_sql} AND ue.event_type = 'item_search.search'"
    click_sql = f"{scope_sql} AND ue.event_type = 'item_search.result_click'"

    summary: Dict[str, Dict[str, int]] = {
        a: {"count": 0, "visitors": 0} for a in _ITEM_SEARCH_ACTIONS
    }
    page_views = {"count": 0, "visitors": 0}
    click_sources: List[Dict[str, Any]] = []
    top_queries: List[Dict[str, Any]] = []
    zero_result_queries: List[Dict[str, Any]] = []
    filters: List[Dict[str, Any]] = []
    positions: Dict[str, Dict[str, int]] = {}
    timeline: List[Dict[str, Any]] = []
    recent: List[Dict[str, Any]] = []

    def _item_rows(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        return [
            {
                "item_id": int(r["item_id"]),
                "name": r["name"],
                "count": int(r["count"]),
                "visitors": int(r["visitors"] or 0),
            }
            for r in rows
        ]

    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"""SELECT event_type,
                          COUNT(*)::int AS count,
                          COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors
                     FROM usage_events ue
                    WHERE {scope_sql}
                 GROUP BY 1""",
                window_params,
            )
            for r in cur.fetchall():
                action = r["event_type"].split(".", 1)[-1]
                if action in summary:
                    summary[action] = {
                        "count": int(r["count"]),
                        "visitors": int(r["visitors"] or 0),
                    }

            cur.execute(
                f"""SELECT COUNT(*)::int AS count,
                          COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors
                     FROM usage_events
                    WHERE event_type = 'page.view'
                      AND metadata->>'path' = %s
                      AND created_at >= %s AND created_at < %s""",
                [_ITEM_SEARCH_PATH, start, end],
            )
            r = cur.fetchone()
            if r:
                page_views = {"count": int(r["count"] or 0), "visitors": int(r["visitors"] or 0)}

            # recent = chip, search = result opened while a query was typed,
            # filter = no query but a dropdown filter active, browse = neither.
            cur.execute(
                f"""SELECT CASE
                             WHEN ue.event_type = 'item_search.recent_click' THEN 'recent'
                             WHEN ue.metadata ? 'q' THEN 'search'
                             WHEN (ue.metadata->>'filtered')::boolean IS TRUE THEN 'filter'
                             ELSE 'browse'
                          END AS source,
                          COUNT(*)::int AS count,
                          COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors
                     FROM usage_events ue
                    WHERE {scope_sql}
                      AND ue.event_type IN ('item_search.result_click', 'item_search.recent_click')
                 GROUP BY 1
                 ORDER BY 2 DESC""",
                window_params,
            )
            click_sources = [
                {
                    "source": r["source"],
                    "count": int(r["count"]),
                    "visitors": int(r["visitors"] or 0),
                }
                for r in cur.fetchall()
            ]

            cur.execute(
                f"""WITH s AS (
                        SELECT ue.metadata->>'q' AS q,
                               COUNT(*)::int AS count,
                               COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors,
                               ROUND(AVG((ue.metadata->>'results')::int))::int AS avg_results
                          FROM usage_events ue
                         WHERE {search_sql} AND ue.metadata ? 'q'
                      GROUP BY 1
                    ), c AS (
                        SELECT ue.metadata->>'q' AS q, COUNT(*)::int AS clicks
                          FROM usage_events ue
                         WHERE {click_sql} AND ue.metadata ? 'q'
                      GROUP BY 1
                    )
                    SELECT s.q, s.count, s.visitors, s.avg_results,
                           COALESCE(c.clicks, 0)::int AS clicks
                      FROM s LEFT JOIN c ON c.q = s.q
                  ORDER BY s.count DESC, s.visitors DESC, s.q
                     LIMIT %s""",
                [*window_params, *window_params, int(top_limit)],
            )
            top_queries = [
                {
                    "q": r["q"],
                    "count": int(r["count"]),
                    "visitors": int(r["visitors"] or 0),
                    "avg_results": r["avg_results"],
                    "clicks": int(r["clicks"]),
                }
                for r in cur.fetchall()
            ]

            cur.execute(
                f"""SELECT ue.metadata->>'q' AS q,
                          COUNT(*)::int AS count,
                          COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors
                     FROM usage_events ue
                    WHERE {search_sql}
                      AND ue.metadata ? 'q'
                      AND (ue.metadata->>'results')::int = 0
                 GROUP BY 1
                 ORDER BY 2 DESC, 3 DESC, 1
                    LIMIT %s""",
                [*window_params, int(top_limit)],
            )
            zero_result_queries = [
                {"q": r["q"], "count": int(r["count"]), "visitors": int(r["visitors"] or 0)}
                for r in cur.fetchall()
            ]

            def _top_items(event_type: str) -> List[Dict[str, Any]]:
                cur.execute(
                    f"""SELECT (ue.metadata->>'item_id')::int AS item_id,
                              MAX(ue.metadata->>'item_name') AS name,
                              COUNT(*)::int AS count,
                              COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors
                         FROM usage_events ue
                        WHERE {scope_sql}
                          AND ue.event_type = %s
                          AND ue.metadata ? 'item_id'
                     GROUP BY 1
                     ORDER BY 3 DESC, 4 DESC
                        LIMIT %s""",
                    [*window_params, event_type, int(top_limit)],
                )
                return _item_rows(cur.fetchall())

            top_result_items = _top_items("item_search.result_click")
            top_recent_items = _top_items("item_search.recent_click")

            cur.execute(
                f"""SELECT ue.metadata->>'filter' AS filter,
                          ue.metadata->>'value' AS value,
                          COUNT(*)::int AS count,
                          COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors
                     FROM usage_events ue
                    WHERE {scope_sql}
                      AND ue.event_type = 'item_search.filter'
                      AND ue.metadata ? 'filter'
                 GROUP BY 1, 2
                 ORDER BY 3 DESC""",
                window_params,
            )
            filters = [
                {
                    "filter": r["filter"],
                    "value": r["value"],
                    "count": int(r["count"]),
                    "visitors": int(r["visitors"] or 0),
                }
                for r in cur.fetchall()
            ]

            cur.execute(
                f"""SELECT CASE
                             WHEN p = 1 THEN '1'
                             WHEN p = 2 THEN '2'
                             WHEN p = 3 THEN '3'
                             WHEN p <= 5 THEN '4-5'
                             WHEN p <= 10 THEN '6-10'
                             WHEN p <= 25 THEN '11-25'
                             ELSE '26+'
                          END AS bucket,
                          COUNT(*) FILTER (WHERE has_q)::int AS search,
                          COUNT(*) FILTER (WHERE NOT has_q)::int AS browse
                     FROM (
                        SELECT (ue.metadata->>'position')::int AS p,
                               ue.metadata ? 'q' AS has_q
                          FROM usage_events ue
                         WHERE {click_sql} AND ue.metadata ? 'position'
                     ) x
                 GROUP BY 1""",
                window_params,
            )
            positions = {
                r["bucket"]: {"search": int(r["search"]), "browse": int(r["browse"])}
                for r in cur.fetchall()
            }

            cur.execute(
                f"""SELECT date_trunc(%s, ue.created_at) AS bucket,
                          ue.event_type,
                          COUNT(*)::int AS count
                     FROM usage_events ue
                    WHERE {scope_sql}
                 GROUP BY 1, 2
                 UNION ALL
                   SELECT date_trunc(%s, created_at) AS bucket,
                          event_type,
                          COUNT(*)::int AS count
                     FROM usage_events
                    WHERE event_type = 'page.view'
                      AND metadata->>'path' = %s
                      AND created_at >= %s AND created_at < %s
                 GROUP BY 1, 2
                 ORDER BY 1""",
                [gran, *window_params, gran, _ITEM_SEARCH_PATH, start, end],
            )
            for r in cur.fetchall():
                series = "view" if r["event_type"] == "page.view" else r["event_type"].split(".", 1)[-1]
                timeline.append(
                    {"bucket": _iso(r["bucket"]), "series": series, "count": int(r["count"])}
                )

            cur.execute(
                f"""SELECT ue.created_at AS created_at,
                          ue.event_type AS event_type,
                          ue.metadata AS metadata,
                          u.display_name AS display_name
                     FROM usage_events ue
                     LEFT JOIN users u ON u.api_key_id::text = ue.actor_api_key_id
                    WHERE {scope_sql}
                 ORDER BY ue.created_at DESC
                    LIMIT %s""",
                [*window_params, int(recent_limit)],
            )
            for r in cur.fetchall():
                meta = r["metadata"] if isinstance(r["metadata"], dict) else {}
                recent.append(
                    {
                        "created_at": _iso(r["created_at"]),
                        "action": r["event_type"].split(".", 1)[-1],
                        "q": meta.get("q"),
                        "results": meta.get("results"),
                        "item": meta.get("item_name"),
                        "item_id": meta.get("item_id"),
                        "position": meta.get("position"),
                        "filter": meta.get("filter"),
                        "value": meta.get("value"),
                        "count": meta.get("count"),
                        "actor": r["display_name"],
                    }
                )

    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "granularity": gran,
        "page_views": page_views,
        "summary": summary,
        "click_sources": click_sources,
        "top_queries": top_queries,
        "zero_result_queries": zero_result_queries,
        "top_result_items": top_result_items,
        "top_recent_items": top_recent_items,
        "filters": filters,
        "positions": [
            {"bucket": b, **positions.get(b, {"search": 0, "browse": 0})}
            for b in _ITEM_SEARCH_POSITION_BUCKETS
        ],
        "timeline": timeline,
        "recent": recent,
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /market-controls — Market Overview charts / Market Insights usage.
#
# Sourced from ``market.*`` rows (category ``market``) recorded by
# ``usage_ingest.record_market_event``, scoped to one page via
# ``metadata.page``, plus that page's ``page.view`` rows. A control id is
# ``<widget>.<setting>``; the widget drives the timeline series.
# ---------------------------------------------------------------------------

_MARKET_PAGE_PATHS = {"overview": "/market", "insights": "/market/insights"}
_MARKET_ACTIONS = ("control", "item_open", "export")


@router.get("/market-controls")
async def usage_market_controls(
    _: str = Depends(require_admin),
    page: str = Query(..., pattern="^(overview|insights)$"),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    granularity: str = Query("day"),
    values_limit: int = Query(10, ge=1, le=50),
    top_limit: int = Query(15, ge=1, le=100),
    recent_limit: int = Query(50, ge=1, le=200),
) -> dict:
    """Per-control usage (with the values people pick), item opens, exports,
    timeline and a recent feed for one market page, in one call."""
    _ensure_db()
    start, end = _resolve_window(frm, to)
    gran = _resolve_granularity(granularity)
    cache_key = (
        "market_controls", page, _iso(start), _iso(end), gran,
        int(values_limit), int(top_limit), int(recent_limit),
    )
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    path = _MARKET_PAGE_PATHS[page]
    scope_params: List[Any] = [page, start, end]
    scope_sql = (
        "ue.category = 'market' AND ue.metadata->>'page' = %s "
        "AND ue.created_at >= %s AND ue.created_at < %s"
    )
    control_sql = f"{scope_sql} AND ue.event_type = 'market.control' AND ue.metadata ? 'control'"
    open_sql = f"{scope_sql} AND ue.event_type = 'market.item_open'"

    summary: Dict[str, Dict[str, int]] = {
        a: {"count": 0, "visitors": 0} for a in _MARKET_ACTIONS
    }
    interacted_visitors = 0
    page_views = {"count": 0, "visitors": 0}
    controls: List[Dict[str, Any]] = []
    open_sources: List[Dict[str, Any]] = []
    top_opened_items: List[Dict[str, Any]] = []
    highlight_opens: List[Dict[str, Any]] = []
    timeline: List[Dict[str, Any]] = []
    recent: List[Dict[str, Any]] = []

    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"""SELECT event_type,
                          COUNT(*)::int AS count,
                          COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors
                     FROM usage_events ue
                    WHERE {scope_sql}
                 GROUP BY 1""",
                scope_params,
            )
            for r in cur.fetchall():
                action = r["event_type"].split(".", 1)[-1]
                if action in summary:
                    summary[action] = {
                        "count": int(r["count"]),
                        "visitors": int(r["visitors"] or 0),
                    }

            cur.execute(
                f"""SELECT COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors
                     FROM usage_events ue
                    WHERE {scope_sql}""",
                scope_params,
            )
            r = cur.fetchone()
            interacted_visitors = int((r or {}).get("visitors") or 0)

            cur.execute(
                f"""SELECT COUNT(*)::int AS count,
                          COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors
                     FROM usage_events
                    WHERE event_type = 'page.view'
                      AND metadata->>'path' = %s
                      AND created_at >= %s AND created_at < %s""",
                [path, start, end],
            )
            r = cur.fetchone()
            if r:
                page_views = {"count": int(r["count"] or 0), "visitors": int(r["visitors"] or 0)}

            cur.execute(
                f"""SELECT ue.metadata->>'control' AS control,
                          COUNT(*)::int AS count,
                          COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors
                     FROM usage_events ue
                    WHERE {control_sql}
                 GROUP BY 1
                 ORDER BY 2 DESC""",
                scope_params,
            )
            by_control: Dict[str, Dict[str, Any]] = {}
            for r in cur.fetchall():
                entry = {
                    "control": r["control"],
                    "count": int(r["count"]),
                    "visitors": int(r["visitors"] or 0),
                    "values": [],
                }
                by_control[r["control"]] = entry
                controls.append(entry)

            cur.execute(
                f"""SELECT control, value, count, visitors FROM (
                        SELECT ue.metadata->>'control' AS control,
                               ue.metadata->>'value' AS value,
                               COUNT(*)::int AS count,
                               COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors,
                               ROW_NUMBER() OVER (
                                   PARTITION BY ue.metadata->>'control'
                                   ORDER BY COUNT(*) DESC, ue.metadata->>'value'
                               ) AS rn
                          FROM usage_events ue
                         WHERE {control_sql} AND ue.metadata ? 'value'
                      GROUP BY 1, 2
                    ) v
                   WHERE rn <= %s
                ORDER BY control, count DESC""",
                [*scope_params, int(values_limit)],
            )
            for r in cur.fetchall():
                entry = by_control.get(r["control"])
                if entry is not None:
                    entry["values"].append(
                        {
                            "value": r["value"],
                            "count": int(r["count"]),
                            "visitors": int(r["visitors"] or 0),
                        }
                    )

            cur.execute(
                f"""SELECT ue.metadata->>'source' AS source,
                          COUNT(*)::int AS count,
                          COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors
                     FROM usage_events ue
                    WHERE {open_sql}
                 GROUP BY 1
                 ORDER BY 2 DESC""",
                scope_params,
            )
            open_sources = [
                {"source": r["source"], "count": int(r["count"]), "visitors": int(r["visitors"] or 0)}
                for r in cur.fetchall()
            ]

            cur.execute(
                f"""SELECT (ue.metadata->>'item_id')::int AS item_id,
                          MAX(ue.metadata->>'item_name') AS name,
                          COUNT(*)::int AS count,
                          COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors
                     FROM usage_events ue
                    WHERE {open_sql} AND ue.metadata ? 'item_id'
                 GROUP BY 1
                 ORDER BY 3 DESC, 4 DESC
                    LIMIT %s""",
                [*scope_params, int(top_limit)],
            )
            top_opened_items = [
                {
                    "item_id": int(r["item_id"]),
                    "name": r["name"],
                    "count": int(r["count"]),
                    "visitors": int(r["visitors"] or 0),
                }
                for r in cur.fetchall()
            ]

            cur.execute(
                f"""SELECT ue.metadata->>'detail' AS detail,
                          COUNT(*)::int AS count,
                          COUNT(DISTINCT {_VISITOR_SQL})::int AS visitors
                     FROM usage_events ue
                    WHERE {open_sql}
                      AND ue.metadata->>'source' = 'highlight'
                      AND ue.metadata ? 'detail'
                 GROUP BY 1
                 ORDER BY 2 DESC""",
                scope_params,
            )
            highlight_opens = [
                {"detail": r["detail"], "count": int(r["count"]), "visitors": int(r["visitors"] or 0)}
                for r in cur.fetchall()
            ]

            cur.execute(
                f"""SELECT date_trunc(%s, ue.created_at) AS bucket,
                          CASE WHEN ue.event_type = 'market.control'
                               THEN split_part(COALESCE(ue.metadata->>'control', ''), '.', 1)
                               ELSE split_part(ue.event_type, '.', 2)
                          END AS series,
                          COUNT(*)::int AS count
                     FROM usage_events ue
                    WHERE {scope_sql}
                 GROUP BY 1, 2
                 UNION ALL
                   SELECT date_trunc(%s, created_at) AS bucket,
                          'view' AS series,
                          COUNT(*)::int AS count
                     FROM usage_events
                    WHERE event_type = 'page.view'
                      AND metadata->>'path' = %s
                      AND created_at >= %s AND created_at < %s
                 GROUP BY 1, 2
                 ORDER BY 1""",
                [gran, *scope_params, gran, path, start, end],
            )
            timeline = [
                {"bucket": _iso(r["bucket"]), "series": r["series"], "count": int(r["count"])}
                for r in cur.fetchall()
            ]

            cur.execute(
                f"""SELECT ue.created_at AS created_at,
                          ue.event_type AS event_type,
                          ue.metadata AS metadata,
                          u.display_name AS display_name
                     FROM usage_events ue
                     LEFT JOIN users u ON u.api_key_id::text = ue.actor_api_key_id
                    WHERE {scope_sql}
                 ORDER BY ue.created_at DESC
                    LIMIT %s""",
                [*scope_params, int(recent_limit)],
            )
            for r in cur.fetchall():
                meta = r["metadata"] if isinstance(r["metadata"], dict) else {}
                recent.append(
                    {
                        "created_at": _iso(r["created_at"]),
                        "action": r["event_type"].split(".", 1)[-1],
                        "control": meta.get("control"),
                        "value": meta.get("value"),
                        "source": meta.get("source"),
                        "detail": meta.get("detail"),
                        "item": meta.get("item_name"),
                        "item_id": meta.get("item_id"),
                        "position": meta.get("position"),
                        "rows": meta.get("rows"),
                        "actor": r["display_name"],
                    }
                )

    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "granularity": gran,
        "page": page,
        "page_views": page_views,
        "summary": summary,
        "interacted_visitors": interacted_visitors,
        "controls": controls,
        "open_sources": open_sources,
        "top_opened_items": top_opened_items,
        "highlight_opens": highlight_opens,
        "timeline": timeline,
        "recent": recent,
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /map-layers — TOPS map "Advanced Layers" usage aggregation.
#
# Sourced from ``layer.*`` rows (category ``map_layer``) recorded by
# ``usage_ingest.record_map_layer_events``. Per-layer enable counts + dwell
# come from the enable/disable/adjust event stream; the "how many users have
# it on" measure comes from the daily ``layer.snapshot`` rows whose settings
# object carries each layer id as a boolean.
# ---------------------------------------------------------------------------

# Advanced-layer ids, kept in sync with ``_LAYER_IDS`` in usage_ingest and the
# frontend telemetry builder. Drives the timeline's fixed series order.
_MAP_LAYER_IDS = [
    "oceans",
    "broken_tls",
    "rapids",
    "trader_claims",
    "player_claims",
    "rock_strata",
    "climate",
    "temporal_stability",
    "elevation",
    "vegetation",
    "auction_heatmap",
]


@router.get("/map-layers")
async def usage_map_layers(
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    granularity: str = Query("day"),
    settings_limit: int = Query(50, ge=1, le=200),
    min_activity_gap_seconds: int = Query(0, ge=0),
) -> dict:
    """Aggregate advanced-layer usage: per-layer enable counts + dwell, the
    daily-snapshot "on" counts, an enable timeline, and the most common
    per-layer setting values."""
    _ensure_db()
    start, end = _resolve_window(frm, to)
    gran = _resolve_granularity(granularity)
    gap_seconds = max(0, int(min_activity_gap_seconds))
    cache_key = (
        "map-layers",
        _iso(start),
        _iso(end),
        gran,
        int(settings_limit),
        gap_seconds,
    )
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    # When a minimum activity gap is requested, keep a row only if it is
    # anonymous (no account) or its account's lifespan
    # (``last_used_at - created_at``) is at least `gap_seconds` — i.e. the
    # telemetry of throwaway accounts (used only right after creation) is
    # dropped. Mirrors the Accounts section filter. The clause carries a
    # single %s (the gap).
    if gap_seconds > 0:
        gap_clause = (
            "\n                        AND (actor_api_key_id IS NULL OR EXISTS ("
            "SELECT 1 FROM api_keys ak "
            "WHERE ak.id::text = usage_events.actor_api_key_id "
            "AND ak.last_used_at IS NOT NULL "
            "AND ak.last_used_at - ak.created_at >= make_interval(secs => %s)))"
        )
        gap_param: list = [gap_seconds]
    else:
        gap_clause = ""
        gap_param = []

    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # Per-layer counters from the change-event stream (excludes snapshots).
            cur.execute(
                """SELECT metadata->>'layer' AS layer,
                          COUNT(*) FILTER (WHERE event_type = 'layer.enable')::int
                              AS enable_count,
                          COUNT(DISTINCT actor_api_key_id)
                              FILTER (WHERE actor_api_key_id IS NOT NULL)::int
                              AS distinct_actors,
                          COALESCE(SUM((metadata->>'duration_ms')::bigint)
                              FILTER (WHERE metadata ? 'duration_ms'), 0)::bigint
                              AS total_dwell_ms,
                          COUNT(*) FILTER (WHERE metadata ? 'duration_ms')::int
                              AS dwell_samples,
                          percentile_cont(0.5) WITHIN GROUP (
                              ORDER BY (metadata->>'duration_ms')::bigint)
                              FILTER (WHERE metadata ? 'duration_ms')
                              AS median_dwell_ms,
                          percentile_cont(0.9) WITHIN GROUP (
                              ORDER BY (metadata->>'duration_ms')::bigint)
                              FILTER (WHERE metadata ? 'duration_ms')
                              AS p90_dwell_ms
                       FROM usage_events
                      WHERE category = 'map_layer'
                        AND event_type <> 'layer.snapshot'
                        AND created_at >= %s AND created_at < %s
                        AND metadata ? 'layer'""" + gap_clause + """
                   GROUP BY metadata->>'layer'""",
                [start, end] + gap_param,
            )
            change_rows = {r["layer"]: r for r in cur.fetchall()}

            # Snapshot "on" counts: how many daily snapshots had each layer on.
            cur.execute(
                """SELECT kv.key AS layer,
                          COUNT(*) FILTER (WHERE kv.value = 'true')::int AS on_count,
                          COUNT(DISTINCT actor_api_key_id)
                              FILTER (WHERE kv.value = 'true'
                                      AND actor_api_key_id IS NOT NULL)::int
                              AS distinct_on_actors
                       FROM usage_events,
                            jsonb_each_text(metadata->'settings') AS kv(key, value)
                      WHERE event_type = 'layer.snapshot'
                        AND created_at >= %s AND created_at < %s
                        AND kv.key = ANY(%s)""" + gap_clause + """
                   GROUP BY kv.key""",
                [start, end, _MAP_LAYER_IDS] + gap_param,
            )
            snap_rows = {r["layer"]: r for r in cur.fetchall()}

            cur.execute(
                """SELECT COUNT(*)::int AS n
                       FROM usage_events
                      WHERE event_type = 'layer.snapshot'
                        AND created_at >= %s AND created_at < %s""" + gap_clause + """""",
                [start, end] + gap_param,
            )
            snapshot_total = int((cur.fetchone() or {}).get("n") or 0)

            # Enable timeline, stacked per layer.
            cur.execute(
                """SELECT date_trunc(%s, created_at) AS bucket,
                          metadata->>'layer' AS layer,
                          COUNT(*)::int AS count
                       FROM usage_events
                      WHERE event_type = 'layer.enable'
                        AND created_at >= %s AND created_at < %s
                        AND metadata ? 'layer'""" + gap_clause + """
                   GROUP BY bucket, layer
                   ORDER BY bucket""",
                [gran, start, end] + gap_param,
            )
            timeline = [
                {
                    "bucket": _iso(r["bucket"]),
                    "series": r["layer"],
                    "count": int(r["count"]),
                }
                for r in cur.fetchall()
            ]

            # Snapshots-on timeline: how many daily snapshots had each layer on
            # per bucket. Unlike the enable timeline, this reflects sustained
            # usage (a layer left on for days keeps counting).
            cur.execute(
                """SELECT date_trunc(%s, created_at) AS bucket,
                          kv.key AS layer,
                          COUNT(*)::int AS count
                       FROM usage_events,
                            jsonb_each_text(metadata->'settings') AS kv(key, value)
                      WHERE event_type = 'layer.snapshot'
                        AND created_at >= %s AND created_at < %s
                        AND kv.value = 'true'
                        AND kv.key = ANY(%s)""" + gap_clause + """
                   GROUP BY bucket, layer
                   ORDER BY bucket""",
                [gran, start, end, _MAP_LAYER_IDS] + gap_param,
            )
            snapshot_timeline = [
                {
                    "bucket": _iso(r["bucket"]),
                    "series": r["layer"],
                    "count": int(r["count"]),
                }
                for r in cur.fetchall()
            ]

            # Most common per-layer setting values across enable/adjust rows.
            cur.execute(
                """SELECT metadata->>'layer' AS layer,
                          kv.key AS setting,
                          kv.value AS value,
                          COUNT(*)::int AS count
                       FROM usage_events,
                            jsonb_each_text(metadata->'settings') AS kv(key, value)
                      WHERE category = 'map_layer'
                        AND event_type IN ('layer.enable', 'layer.adjust')
                        AND created_at >= %s AND created_at < %s
                        AND metadata ? 'layer'""" + gap_clause + """
                   GROUP BY layer, setting, value
                   ORDER BY count DESC
                      LIMIT %s""",
                [start, end] + gap_param + [int(settings_limit)],
            )
            top_settings = [
                {
                    "layer": r["layer"],
                    "setting": r["setting"],
                    "value": r["value"],
                    "count": int(r["count"]),
                }
                for r in cur.fetchall()
            ]

    layers = []
    for lid in _MAP_LAYER_IDS:
        c = change_rows.get(lid) or {}
        s = snap_rows.get(lid) or {}
        total_dwell = int(c.get("total_dwell_ms") or 0)
        samples = int(c.get("dwell_samples") or 0)
        layers.append(
            {
                "layer": lid,
                "enable_count": int(c.get("enable_count") or 0),
                "distinct_actors": int(c.get("distinct_actors") or 0),
                "total_dwell_ms": total_dwell,
                "avg_dwell_ms": int(total_dwell / samples) if samples else 0,
                "median_dwell_ms": int(c.get("median_dwell_ms") or 0),
                "p90_dwell_ms": int(c.get("p90_dwell_ms") or 0),
                "snapshot_on_count": int(s.get("on_count") or 0),
                "snapshot_on_actors": int(s.get("distinct_on_actors") or 0),
            }
        )

    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "granularity": gran,
        "min_activity_gap_seconds": gap_seconds,
        "snapshot_total": snapshot_total,
        "layers": layers,
        "timeline": timeline,
        "snapshot_timeline": snapshot_timeline,
        "top_settings": top_settings,
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /identities — "how many real users?" (keys vs IPs vs fingerprints vs merged)
# ---------------------------------------------------------------------------


@router.get("/identities")
async def usage_identities(
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    granularity: str = Query("day"),
    limit: int = Query(20, ge=1, le=_TOP_N_CAP),
) -> dict:
    """Distinct API keys / IP hashes / browser fingerprints / merged
    identities per bucket, plus the biggest multi-key clusters (people who
    keep minting new keys) and fingerprints by number of keys.

    Fingerprints only exist for requests made after the feature shipped and,
    outside of key claims, only for users who accepted analytics consent —
    see ``data_since`` and treat ``merged`` as an estimate.
    """
    _ensure_db()
    start, end = _resolve_window(frm, to)
    gran = _resolve_granularity(granularity)
    cache_key = ("identities", _iso(start), _iso(end), gran, int(limit))
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            per_bucket, totals, uf = _identity_rollup(cur, start, end, gran)
            clusters = identity_merge.multi_key_clusters(uf, limit=int(limit))

            cur.execute("SELECT MIN(first_seen_at) AS since FROM fingerprint_sightings")
            data_since = (cur.fetchone() or {}).get("since")

            cur.execute(
                """SELECT fp_hash,
                          COUNT(DISTINCT NULLIF(api_key_id, ''))::int AS keys,
                          COUNT(DISTINCT NULLIF(ip_hash, ''))::int AS ips,
                          SUM(hits)::int AS hits,
                          MIN(first_seen_at) AS first_seen,
                          MAX(last_seen_at) AS last_seen
                     FROM fingerprint_sightings
                    WHERE day >= (%s AT TIME ZONE 'UTC')::date
                      AND day <= (%s AT TIME ZONE 'UTC')::date
                 GROUP BY fp_hash
                   HAVING COUNT(DISTINCT NULLIF(api_key_id, '')) > 1
                 ORDER BY keys DESC, last_seen DESC
                    LIMIT %s""",
                (start, end, int(limit)),
            )
            top_fps = [
                {
                    "fp": r["fp_hash"][:12],
                    "keys": int(r["keys"]),
                    "ips": int(r["ips"]),
                    "hits": int(r["hits"] or 0),
                    "first_seen": _iso(r["first_seen"]),
                    "last_seen": _iso(r["last_seen"]),
                }
                for r in cur.fetchall()
            ]

            key_ids = sorted({k for c in clusters for k in c["api_key_ids"]})
            key_info: Dict[str, dict] = {}
            if key_ids:
                cur.execute(
                    """SELECT ak.id::text AS id, ak.key, ak.name, ak.created_at,
                              ak.last_used_at, ak.revoked, u.display_name
                         FROM api_keys ak
                         LEFT JOIN users u ON u.api_key_id = ak.id
                        WHERE ak.id::text = ANY(%s)""",
                    (key_ids,),
                )
                key_info = {r["id"]: r for r in cur.fetchall()}

    def _key(kid: str) -> dict:
        info = key_info.get(kid) or {}
        return {
            "api_key_id": kid,
            "api_key": info.get("key"),
            "name": info.get("name"),
            "display_name": info.get("display_name"),
            "created_at": _iso(info.get("created_at")),
            "last_used_at": _iso(info.get("last_used_at")),
            "revoked": bool(info.get("revoked")),
        }

    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "granularity": gran,
        "data_since": _iso(data_since),
        "totals": totals,
        "timeline": [
            {"bucket": _iso(b), **counts}
            for b, counts in sorted(per_bucket.items(), key=lambda kv: kv[0])
        ],
        "clusters": [
            {"keys": [_key(k) for k in c["api_key_ids"]], "fingerprints": len(c["fingerprints"])}
            for c in clusters
        ],
        "top_fingerprints": top_fps,
    }
    _cache_put(cache_key, payload)
    return payload


# ---------------------------------------------------------------------------
# /actor/{api_key} — per-account activity history (pages + map layers).
#
# Signed-in ``page.view`` and ``layer.*`` rows tied to one account, newest
# first. Used by the admin per-user "History" dialog. Not cached — admin
# traffic is low volume and freshness matters here.
# ---------------------------------------------------------------------------


@router.get("/actor/{api_key}")
async def usage_actor_history(
    api_key: str,
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
) -> dict:
    """Return one account's recent page-view + map-layer activity, newest
    first. ``api_key`` is the user's full key string (as elsewhere in the
    admin API); it is resolved to its ``api_keys.id`` internally and never
    echoed back."""
    _ensure_db()
    start, end = _resolve_window(frm, to)
    actor_id = resolve_key_id(api_key)
    if actor_id is None:
        raise HTTPException(status_code=404, detail="Unknown API key")
    actor_str = str(actor_id)

    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                "SELECT display_name FROM users WHERE api_key_id::text = %s",
                (actor_str,),
            )
            urow = cur.fetchone()
            display_name = urow["display_name"] if urow else None

            cur.execute(
                """SELECT created_at, event_type, category, metadata
                       FROM usage_events
                      WHERE actor_api_key_id = %s
                        AND category IN ('page', 'map_layer')
                        AND created_at >= %s AND created_at < %s
                   ORDER BY created_at DESC
                      LIMIT %s OFFSET %s""",
                (actor_str, start, end, int(limit) + 1, int(offset)),
            )
            rows = list(cur.fetchall())

    has_more = len(rows) > int(limit)
    events = [
        {
            "created_at": _iso(r["created_at"]),
            "event_type": r["event_type"],
            "category": r["category"],
            "metadata": r["metadata"] or {},
        }
        for r in rows[: int(limit)]
    ]

    return {
        "from": _iso(start),
        "to": _iso(end),
        "display_name": display_name,
        "events": events,
        "limit": int(limit),
        "offset": int(offset),
        "has_more": has_more,
    }



