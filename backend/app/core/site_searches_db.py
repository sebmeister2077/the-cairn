"""DB helpers for the ``site_searches`` analytics table.

The TOPS-map "Find a location" panel reports every search the user starts
with the *Search* button (see :mod:`app.routes.site_search_analytics`). The
admin "Site Search" usage page consumes :func:`bundle`.

Kept separate from :mod:`app.core.planned_routes_db` (route planner) on
purpose — different shape, different dashboard.

Soft-dedup contract: a search by the same identity (api_key_id if signed in,
otherwise ip_hash) with the same ``search_signature`` within the last
``DEDUP_WINDOW_HOURS`` UPDATEs the existing row (``search_count`` + the
outcome counter, refreshed "latest intent" columns, and the result metrics
when the run completed) instead of inserting a new one.
"""

from __future__ import annotations

import hashlib
import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from . import database as db


logger = logging.getLogger("app.site_searches")


DEDUP_WINDOW_HOURS = 24

VALID_OUTCOMES = ("done", "cancelled", "error")
VALID_SORTS = {"area", "anchors", "travel", "spawn", "rapids", "remote", "flat", "stability"}
VALID_PRESETS = {"rapidsFarmer", "remoteHermit", "tradeHub", "undergroundBase", "farmstead"}
VALID_RESOLUTIONS = {"fine", "coarse"}
VALID_WARNINGS = {"fineSkipped", "datasetMissing", "stabilityClamped"}
VALID_FUNNEL_PHASES = {"coarse", "fine", "post"}

# Param whitelist per condition kind (mirrors frontend/src/lib/site-search/types.ts).
#   "range" — number or null (open-ended bound)
#   "num"   — finite number
#   "bool"  — boolean
#   "list"  — list of short strings
#   set     — enum of allowed strings
_RANGE = {"min": "range", "max": "range"}
CONDITION_PARAMS: Dict[str, Dict[str, Any]] = {
    "elevation": dict(_RANGE),
    "flatness": {"radius": "num", "maxDelta": "num"},
    "coast": dict(_RANGE),
    "temperature": {"layer": {"tempavg", "tempmin", "tempmax"}, **_RANGE},
    "rainfall": dict(_RANGE),
    "geoactivity": dict(_RANGE),
    "rock": {"mode": {"include", "exclude"}, "codes": "list"},
    "stability": {
        "at": {"surface", "belowSurface", "absolute"},
        "depth": "num",
        "y": "num",
        "minPct": "num",
    },
    "ocean": {"inside": "bool"},
    "rapids": {
        "minCount": "num",
        "mode": {"radius", "reach"},
        "radius": "num",
        "minElevation": "num",
        "minLikelihood": "num",
        "excludeClaimed": "bool",
    },
    "claimDistance": dict(_RANGE),
    "claimDensity": {"radius": "num", **_RANGE},
    "traders": {"types": "list", "mode": {"any", "each"}, "maxDistance": "num"},
    "traderClaims": {"maxDistance": "num"},
    "tlTravel": {"maxMinutes": "num"},
    "spawnDistance": dict(_RANGE),
    "forestation": {**_RANGE, "woods": "list"},
    "coordinates": {"xMin": "range", "xMax": "range", "zMin": "range", "zMax": "range"},
    "anchors": {
        "mode": {"any", "all"},
        "metric": {"distance", "travel"},
        "maxDistance": "num",
        "maxMinutes": "num",
    },
}
CONDITION_KINDS = frozenset(CONDITION_PARAMS)


def compute_search_signature(
    conditions: List[Dict[str, Any]],
    anchors: List[Dict[str, int]],
    sort: str,
    max_results: int,
    min_spacing: int,
) -> str:
    """Order-independent hash of what was searched for (40 hex chars)."""
    canonical = {
        "c": sorted(json.dumps(c, sort_keys=True) for c in conditions),
        "a": sorted(f"{a['x']},{a['z']}" for a in anchors),
        "s": sort,
        "m": int(max_results),
        "sp": int(min_spacing),
    }
    return hashlib.sha1(
        json.dumps(canonical, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()


# ---------------------------------------------------------------------------
# Insert / soft-dedup
# ---------------------------------------------------------------------------

_INTENT_COLUMNS = (
    "inactive_conditions",
    "preset",
    "preset_modified",
    "from_share_link",
    "auto_run",
    "device_runs",
    "estimated_low_ms",
    "estimated_high_ms",
    "wait_ms",
)

_RESULT_COLUMNS = (
    "elapsed_ms",
    "download_bytes",
    "matched_area_km2",
    "matched_cells",
    "resolution",
    "candidate_count",
    "warnings",
    "top_candidates",
    "funnel",
)


def _db_value(column: str, value: Any) -> Any:
    if column in ("top_candidates", "funnel", "conditions", "anchors"):
        return json.dumps(value) if value is not None else None
    return value


def insert_or_bump(
    *,
    actor_api_key_id: Optional[str],
    ip_hash: Optional[str],
    outcome: str,
    search_signature: str,
    conditions: List[Dict[str, Any]],
    anchors: List[Dict[str, int]],
    sort: str,
    max_results: int,
    min_spacing: int,
    intent: Dict[str, Any],
    result: Optional[Dict[str, Any]],
    error_message: Optional[str],
) -> Tuple[str, int, int]:
    """Insert a new row or bump an existing dedup match.

    ``intent`` holds the :data:`_INTENT_COLUMNS` values, ``result`` the
    :data:`_RESULT_COLUMNS` values (only for completed runs).

    Returns ``(status, row_id, search_count)`` where ``status`` is
    ``"inserted"`` or ``"merged"``.
    """
    if not db.is_available():
        raise RuntimeError("Database not configured")
    if outcome not in VALID_OUTCOMES:
        raise ValueError(f"invalid outcome: {outcome}")

    identity = actor_api_key_id or ip_hash
    cutoff = datetime.now(timezone.utc) - timedelta(hours=DEDUP_WINDOW_HOURS)
    counters = {f"{o}_count": int(o == outcome) for o in VALID_OUTCOMES}
    intent_vals = {c: intent.get(c) for c in _INTENT_COLUMNS}
    result_vals = (
        {c: result.get(c) for c in _RESULT_COLUMNS} if (result and outcome == "done") else {}
    )

    with db.get_conn() as conn:
        with conn.cursor() as cur:
            existing: Optional[Tuple[int, int]] = None
            if identity is not None:
                if actor_api_key_id is not None:
                    cur.execute(
                        """SELECT id, search_count FROM site_searches
                            WHERE actor_api_key_id = %s
                              AND search_signature = %s
                              AND last_searched_at >= %s
                            ORDER BY last_searched_at DESC
                            LIMIT 1
                            FOR UPDATE""",
                        (actor_api_key_id, search_signature, cutoff),
                    )
                else:
                    cur.execute(
                        """SELECT id, search_count FROM site_searches
                            WHERE actor_api_key_id IS NULL
                              AND ip_hash = %s
                              AND search_signature = %s
                              AND last_searched_at >= %s
                            ORDER BY last_searched_at DESC
                            LIMIT 1
                            FOR UPDATE""",
                        (ip_hash, search_signature, cutoff),
                    )
                row = cur.fetchone()
                if row:
                    existing = (int(row[0]), int(row[1]))

            if existing is not None:
                row_id, count = existing
                sets = [
                    "search_count = search_count + 1",
                    "done_count = done_count + %s",
                    "cancelled_count = cancelled_count + %s",
                    "error_count = error_count + %s",
                    "last_searched_at = now()",
                    "last_outcome = %s",
                ]
                params: List[Any] = [
                    counters["done_count"],
                    counters["cancelled_count"],
                    counters["error_count"],
                    outcome,
                ]
                for col, val in {**intent_vals, **result_vals}.items():
                    sets.append(f"{col} = %s")
                    params.append(_db_value(col, val))
                if outcome == "error":
                    sets.append("error_message = %s")
                    params.append(error_message)
                params.append(row_id)
                cur.execute(
                    f"UPDATE site_searches SET {', '.join(sets)} WHERE id = %s",
                    tuple(params),
                )
                return ("merged", row_id, count + 1)

            columns: Dict[str, Any] = {
                "actor_api_key_id": actor_api_key_id,
                "ip_hash": ip_hash,
                "search_signature": search_signature,
                "last_outcome": outcome,
                **counters,
                "conditions": conditions,
                "condition_kinds": sorted({c["kind"] for c in conditions}),
                "condition_count": len(conditions),
                "anchors": anchors,
                "anchor_count": len(anchors),
                "sort": sort,
                "max_results": int(max_results),
                "min_spacing": int(min_spacing),
                **intent_vals,
                **result_vals,
                "error_message": error_message if outcome == "error" else None,
            }
            names = list(columns)
            cur.execute(
                f"""INSERT INTO site_searches ({', '.join(names)})
                   VALUES ({', '.join(['%s'] * len(names))})
                   RETURNING id""",
                tuple(_db_value(n, columns[n]) for n in names),
            )
            new_id = int(cur.fetchone()[0])
            return ("inserted", new_id, 1)


# ---------------------------------------------------------------------------
# Aggregations consumed by the admin "Site Search" usage page
# ---------------------------------------------------------------------------

_WINDOW = "last_searched_at >= %s AND last_searched_at < %s"
_IDENTITY = "COALESCE(actor_api_key_id, ip_hash)"

ELAPSED_BUCKETS = ("<1s", "1–3s", "3–10s", "10–30s", "30–60s", ">60s")
CANDIDATE_BUCKETS = ("0", "1–4", "5–9", "10–19", "20–49", "50+")
AREA_BUCKETS = ("0", "<1", "1–10", "10–100", "100–1k", "1k–10k", ">10k")
ANCHOR_BUCKETS = ("0", "1", "2–4", "5–9", "10+")
_PARAM_TOP_VALUES = 15


def _f(v: Any) -> Optional[float]:
    return float(v) if v is not None else None


def _summary(cur, start: datetime, end: datetime) -> Dict[str, Any]:
    cur.execute(
        f"""SELECT
                COALESCE(SUM(search_count), 0)::bigint,
                COUNT(DISTINCT search_signature)::bigint,
                COUNT(DISTINCT {_IDENTITY})::bigint,
                COALESCE(SUM(done_count), 0)::bigint,
                COALESCE(SUM(cancelled_count), 0)::bigint,
                COALESCE(SUM(error_count), 0)::bigint,
                COALESCE(SUM(done_count) FILTER (WHERE candidate_count = 0), 0)::bigint,
                (SUM(condition_count * search_count)::float
                    / NULLIF(SUM(search_count), 0)),
                COALESCE(SUM(search_count) FILTER (WHERE preset IS NOT NULL), 0)::bigint,
                COALESCE(SUM(search_count) FILTER (WHERE from_share_link), 0)::bigint,
                COALESCE(SUM(search_count) FILTER (WHERE anchor_count > 0), 0)::bigint,
                COALESCE(SUM(search_count) FILTER (WHERE auto_run), 0)::bigint,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY elapsed_ms),
                percentile_cont(0.9) WITHIN GROUP (ORDER BY elapsed_ms),
                AVG(matched_area_km2)::float,
                AVG(candidate_count)::float
              FROM site_searches
             WHERE {_WINDOW}""",
        (start, end),
    )
    r = cur.fetchone() or (0,) * 16
    return {
        "total_searches": int(r[0] or 0),
        "distinct_searches": int(r[1] or 0),
        "distinct_identities": int(r[2] or 0),
        "done": int(r[3] or 0),
        "cancelled": int(r[4] or 0),
        "errors": int(r[5] or 0),
        "zero_result_searches": int(r[6] or 0),
        "avg_conditions": _f(r[7]),
        "preset_searches": int(r[8] or 0),
        "shared_link_searches": int(r[9] or 0),
        "anchor_searches": int(r[10] or 0),
        "auto_run_searches": int(r[11] or 0),
        "p50_elapsed_ms": _f(r[12]),
        "p90_elapsed_ms": _f(r[13]),
        "avg_matched_area_km2": _f(r[14]),
        "avg_candidates": _f(r[15]),
    }


def _timeline(cur, start: datetime, end: datetime, granularity: str) -> List[Dict[str, Any]]:
    trunc = granularity if granularity in ("hour", "day", "week") else "day"
    cur.execute(
        f"""SELECT date_trunc(%s, last_searched_at) AS bucket,
                  COALESCE(SUM(done_count), 0)::bigint,
                  COALESCE(SUM(cancelled_count), 0)::bigint,
                  COALESCE(SUM(error_count), 0)::bigint,
                  COUNT(DISTINCT {_IDENTITY})::bigint
             FROM site_searches
            WHERE {_WINDOW}
         GROUP BY bucket
         ORDER BY bucket""",
        (trunc, start, end),
    )
    return [
        {
            "bucket": r[0].astimezone(timezone.utc).isoformat(),
            "done": int(r[1]),
            "cancelled": int(r[2]),
            "errors": int(r[3]),
            "identities": int(r[4]),
        }
        for r in cur.fetchall()
    ]


def _kinds(cur, start: datetime, end: datetime) -> List[Dict[str, Any]]:
    cur.execute(
        f"""SELECT u.kind,
                  COALESCE(SUM(s.search_count), 0)::bigint,
                  COALESCE(SUM(s.done_count), 0)::bigint,
                  COALESCE(SUM(s.cancelled_count), 0)::bigint,
                  COALESCE(SUM(s.error_count), 0)::bigint,
                  COUNT(DISTINCT COALESCE(s.actor_api_key_id, s.ip_hash))::bigint
             FROM site_searches s
             CROSS JOIN LATERAL unnest(s.condition_kinds) AS u(kind)
            WHERE s.{_WINDOW}
         GROUP BY u.kind
         ORDER BY 2 DESC""",
        (start, end),
    )
    return [
        {
            "kind": r[0],
            "searches": int(r[1]),
            "done": int(r[2]),
            "cancelled": int(r[3]),
            "errors": int(r[4]),
            "identities": int(r[5]),
        }
        for r in cur.fetchall()
    ]


def _params(cur, start: datetime, end: datetime) -> Dict[str, Dict[str, List[Dict[str, Any]]]]:
    """Value distribution of every condition parameter, per kind.

    List params (rock codes, trader types) are unnested so each value counts
    on its own. ``null`` range bounds come back as ``None`` (= open-ended).
    """
    cur.execute(
        f"""WITH c AS (
                SELECT s.search_count AS w, e.elem
                  FROM site_searches s
                  CROSS JOIN LATERAL jsonb_array_elements(s.conditions) AS e(elem)
                 WHERE s.{_WINDOW}
            ), kv AS (
                SELECT c.w, c.elem->>'kind' AS kind, p.key, p.value
                  FROM c
                  CROSS JOIN LATERAL jsonb_each(c.elem) AS p(key, value)
                 WHERE p.key <> 'kind'
            )
            SELECT kv.kind, kv.key, v.val, SUM(kv.w)::bigint AS searches
              FROM kv
              CROSS JOIN LATERAL jsonb_array_elements_text(
                  CASE WHEN jsonb_typeof(kv.value) = 'array'
                       THEN kv.value
                       ELSE jsonb_build_array(kv.value) END
              ) AS v(val)
          GROUP BY kv.kind, kv.key, v.val
          ORDER BY kv.kind, kv.key, searches DESC""",
        (start, end),
    )
    out: Dict[str, Dict[str, List[Dict[str, Any]]]] = {}
    for kind, key, val, searches in cur.fetchall():
        values = out.setdefault(kind, {}).setdefault(key, [])
        if len(values) < _PARAM_TOP_VALUES:
            values.append({"value": val, "searches": int(searches)})
    return out


def _combinations(cur, start: datetime, end: datetime, limit: int) -> List[Dict[str, Any]]:
    cur.execute(
        f"""SELECT array_to_string(condition_kinds, '+') AS combo,
                  COALESCE(SUM(search_count), 0)::bigint,
                  COUNT(DISTINCT {_IDENTITY})::bigint,
                  COALESCE(SUM(done_count) FILTER (WHERE candidate_count = 0), 0)::bigint
             FROM site_searches
            WHERE {_WINDOW}
         GROUP BY combo
         ORDER BY 2 DESC
            LIMIT %s""",
        (start, end, int(limit)),
    )
    return [
        {
            "kinds": [k for k in (r[0] or "").split("+") if k],
            "searches": int(r[1]),
            "identities": int(r[2]),
            "zero_result": int(r[3]),
        }
        for r in cur.fetchall()
    ]


def _value_counts(
    cur, start: datetime, end: datetime, expr: str, weight: str = "search_count",
    extra_where: str = "",
) -> List[Dict[str, Any]]:
    """``expr`` / ``weight`` / ``extra_where`` are trusted, module-local SQL."""
    cur.execute(
        f"""SELECT ({expr})::text AS val, COALESCE(SUM({weight}), 0)::bigint AS n
             FROM site_searches
            WHERE {_WINDOW} {extra_where}
         GROUP BY val
         ORDER BY n DESC""",
        (start, end),
    )
    return [{"value": r[0], "searches": int(r[1])} for r in cur.fetchall() if int(r[1]) > 0]


def _ordered(rows: List[Dict[str, Any]], order: Tuple[str, ...]) -> List[Dict[str, Any]]:
    counts = {r["value"]: r["searches"] for r in rows}
    return [{"value": b, "searches": int(counts.get(b, 0))} for b in order]


def _presets(cur, start: datetime, end: datetime) -> List[Dict[str, Any]]:
    cur.execute(
        f"""SELECT COALESCE(preset, 'none') AS p,
                  COALESCE(SUM(search_count) FILTER (WHERE preset_modified IS NOT TRUE), 0)::bigint,
                  COALESCE(SUM(search_count) FILTER (WHERE preset_modified), 0)::bigint
             FROM site_searches
            WHERE {_WINDOW}
         GROUP BY p""",
        (start, end),
    )
    rows = [
        {"preset": r[0], "as_is": int(r[1]), "modified": int(r[2])} for r in cur.fetchall()
    ]
    rows.sort(key=lambda r: r["as_is"] + r["modified"], reverse=True)
    return rows


def _result_settings(cur, start: datetime, end: datetime) -> Dict[str, Any]:
    anchors_expr = (
        "CASE WHEN anchor_count = 0 THEN '0' WHEN anchor_count = 1 THEN '1' "
        "WHEN anchor_count < 5 THEN '2–4' WHEN anchor_count < 10 THEN '5–9' ELSE '10+' END"
    )
    return {
        "sort": _value_counts(cur, start, end, "sort"),
        "max_results": _value_counts(cur, start, end, "max_results"),
        "min_spacing": _value_counts(cur, start, end, "min_spacing"),
        "condition_count": sorted(
            _value_counts(cur, start, end, "condition_count"),
            key=lambda r: int(r["value"]),
        ),
        "anchor_count": _ordered(_value_counts(cur, start, end, anchors_expr), ANCHOR_BUCKETS),
    }


def _performance(cur, start: datetime, end: datetime) -> Dict[str, Any]:
    elapsed_expr = (
        "CASE WHEN elapsed_ms < 1000 THEN '<1s' WHEN elapsed_ms < 3000 THEN '1–3s' "
        "WHEN elapsed_ms < 10000 THEN '3–10s' WHEN elapsed_ms < 30000 THEN '10–30s' "
        "WHEN elapsed_ms < 60000 THEN '30–60s' ELSE '>60s' END"
    )
    elapsed = _ordered(
        _value_counts(
            cur, start, end, elapsed_expr, weight="done_count",
            extra_where="AND elapsed_ms IS NOT NULL",
        ),
        ELAPSED_BUCKETS,
    )
    cur.execute(
        f"""SELECT COUNT(*)::bigint,
                  AVG(elapsed_ms / NULLIF((estimated_low_ms + estimated_high_ms) / 2, 0))::float,
                  COUNT(*) FILTER (WHERE elapsed_ms < estimated_low_ms)::bigint,
                  COUNT(*) FILTER (WHERE elapsed_ms BETWEEN estimated_low_ms
                                                       AND estimated_high_ms)::bigint,
                  COUNT(*) FILTER (WHERE elapsed_ms > estimated_high_ms)::bigint
             FROM site_searches
            WHERE {_WINDOW}
              AND elapsed_ms IS NOT NULL
              AND estimated_low_ms IS NOT NULL
              AND estimated_high_ms IS NOT NULL""",
        (start, end),
    )
    e = cur.fetchone() or (0, None, 0, 0, 0)
    cur.execute(
        f"""SELECT AVG(download_bytes)::float,
                  AVG(download_bytes) FILTER (WHERE download_bytes > 0)::float,
                  COUNT(*) FILTER (WHERE download_bytes > 0)::bigint,
                  AVG(wait_ms) FILTER (WHERE last_outcome = 'cancelled')::float,
                  AVG(device_runs)::float
             FROM site_searches
            WHERE {_WINDOW}""",
        (start, end),
    )
    d = cur.fetchone() or (None, None, 0, None, None)
    cur.execute(
        f"""SELECT f->>'kind' AS kind,
                  f->>'phase' AS phase,
                  COUNT(*)::bigint,
                  AVG(CASE WHEN (f->>'cells_in')::float > 0
                           THEN (f->>'cells_out')::float / (f->>'cells_in')::float END)::float,
                  AVG((f->>'ms')::float)::float,
                  AVG((f->>'prep_ms')::float)::float
             FROM site_searches s
             CROSS JOIN LATERAL jsonb_array_elements(s.funnel) AS f
            WHERE s.{_WINDOW}
              AND s.funnel IS NOT NULL
         GROUP BY 1, 2
         ORDER BY 1, 2""",
        (start, end),
    )
    steps = [
        {
            "kind": r[0],
            "phase": r[1],
            "runs": int(r[2]),
            "avg_pass_ratio": _f(r[3]),
            "avg_ms": _f(r[4]),
            "avg_prep_ms": _f(r[5]),
        }
        for r in cur.fetchall()
    ]
    return {
        "elapsed_buckets": elapsed,
        "estimate": {
            "runs": int(e[0] or 0),
            "avg_actual_over_estimate": _f(e[1]),
            "faster": int(e[2] or 0),
            "within": int(e[3] or 0),
            "slower": int(e[4] or 0),
        },
        "avg_download_bytes": _f(d[0]),
        "avg_download_bytes_when_downloading": _f(d[1]),
        "searches_with_downloads": int(d[2] or 0),
        "avg_wait_before_cancel_ms": _f(d[3]),
        "avg_device_runs": _f(d[4]),
        "steps": steps,
    }


def _results(cur, start: datetime, end: datetime) -> Dict[str, Any]:
    cand_expr = (
        "CASE WHEN candidate_count = 0 THEN '0' WHEN candidate_count < 5 THEN '1–4' "
        "WHEN candidate_count < 10 THEN '5–9' WHEN candidate_count < 20 THEN '10–19' "
        "WHEN candidate_count < 50 THEN '20–49' ELSE '50+' END"
    )
    area_expr = (
        "CASE WHEN matched_area_km2 <= 0 THEN '0' WHEN matched_area_km2 < 1 THEN '<1' "
        "WHEN matched_area_km2 < 10 THEN '1–10' WHEN matched_area_km2 < 100 THEN '10–100' "
        "WHEN matched_area_km2 < 1000 THEN '100–1k' WHEN matched_area_km2 < 10000 THEN '1k–10k' "
        "ELSE '>10k' END"
    )
    cur.execute(
        f"""SELECT u.code, COALESCE(SUM(s.done_count), 0)::bigint
             FROM site_searches s
             CROSS JOIN LATERAL unnest(s.warnings) AS u(code)
            WHERE s.{_WINDOW}
         GROUP BY u.code
         ORDER BY 2 DESC""",
        (start, end),
    )
    warnings = [{"value": r[0], "searches": int(r[1])} for r in cur.fetchall()]
    return {
        "candidate_buckets": _ordered(
            _value_counts(
                cur, start, end, cand_expr, weight="done_count",
                extra_where="AND candidate_count IS NOT NULL",
            ),
            CANDIDATE_BUCKETS,
        ),
        "area_buckets": _ordered(
            _value_counts(
                cur, start, end, area_expr, weight="done_count",
                extra_where="AND matched_area_km2 IS NOT NULL",
            ),
            AREA_BUCKETS,
        ),
        "resolution": _value_counts(
            cur, start, end, "resolution", weight="done_count",
            extra_where="AND resolution IS NOT NULL",
        ),
        "warnings": warnings,
    }


def _cells(cur, start: datetime, end: datetime, column: str, cell: int) -> List[Dict[str, Any]]:
    """Searches per ``cell``-block square for a JSONB ``[{x, z}]`` column."""
    cur.execute(
        f"""SELECT (floor((p->>'x')::float / %s) * %s)::bigint AS cx,
                  (floor((p->>'z')::float / %s) * %s)::bigint AS cz,
                  COUNT(DISTINCT s.id)::bigint AS n
             FROM site_searches s
             CROSS JOIN LATERAL jsonb_array_elements(s.{column}) AS p
            WHERE s.{_WINDOW}
              AND s.{column} IS NOT NULL
         GROUP BY cx, cz
         ORDER BY n DESC
            LIMIT 50""",
        (cell, cell, cell, cell, start, end),
    )
    return [{"x": int(r[0]), "z": int(r[1]), "searches": int(r[2])} for r in cur.fetchall()]


def _top_searches(cur, start: datetime, end: datetime, limit: int) -> List[Dict[str, Any]]:
    cur.execute(
        f"""WITH agg AS (
                SELECT search_signature,
                       SUM(search_count)::bigint AS searches,
                       COUNT(DISTINCT {_IDENTITY})::bigint AS identities,
                       MAX(last_searched_at) AS last_searched
                  FROM site_searches
                 WHERE {_WINDOW}
              GROUP BY search_signature
            )
            SELECT agg.search_signature, agg.searches, agg.identities, agg.last_searched,
                   s.conditions, s.sort, s.anchor_count, s.preset,
                   s.candidate_count, s.matched_area_km2, s.elapsed_ms
              FROM agg
              JOIN LATERAL (
                  SELECT *
                    FROM site_searches x
                   WHERE x.search_signature = agg.search_signature
                   ORDER BY x.last_searched_at DESC
                   LIMIT 1
              ) s ON true
          ORDER BY agg.searches DESC, agg.last_searched DESC
             LIMIT %s""",
        (start, end, int(limit)),
    )
    return [
        {
            "signature": r[0],
            "searches": int(r[1]),
            "identities": int(r[2]),
            "last_searched_at": r[3].astimezone(timezone.utc).isoformat(),
            "conditions": r[4] if isinstance(r[4], list) else [],
            "sort": r[5],
            "anchor_count": int(r[6] or 0),
            "preset": r[7],
            "candidate_count": int(r[8]) if r[8] is not None else None,
            "matched_area_km2": _f(r[9]),
            "elapsed_ms": _f(r[10]),
        }
        for r in cur.fetchall()
    ]


def _errors(cur, start: datetime, end: datetime) -> List[Dict[str, Any]]:
    cur.execute(
        f"""SELECT error_message,
                  COALESCE(SUM(error_count), 0)::bigint,
                  MAX(last_searched_at)
             FROM site_searches
            WHERE {_WINDOW}
              AND error_message IS NOT NULL
         GROUP BY error_message
         ORDER BY 2 DESC
            LIMIT 20""",
        (start, end),
    )
    return [
        {
            "message": r[0],
            "errors": int(r[1]),
            "last_seen_at": r[2].astimezone(timezone.utc).isoformat(),
        }
        for r in cur.fetchall()
    ]


def bundle(
    start: datetime,
    end: datetime,
    granularity: str,
    top_limit: int = 20,
    heatmap_cell: int = 1000,
) -> Dict[str, Any]:
    """All aggregations for the admin page, over one connection."""
    cell = max(100, int(heatmap_cell))
    with db.get_conn() as conn:
        with conn.cursor() as cur:
            return {
                "summary": _summary(cur, start, end),
                "timeline": _timeline(cur, start, end, granularity),
                "kinds": _kinds(cur, start, end),
                "params": _params(cur, start, end),
                "combinations": _combinations(cur, start, end, top_limit),
                "presets": _presets(cur, start, end),
                "result_settings": _result_settings(cur, start, end),
                "performance": _performance(cur, start, end),
                "results": _results(cur, start, end),
                "heatmap": {
                    "cell_blocks": cell,
                    "candidates": _cells(cur, start, end, "top_candidates", cell),
                    "anchors": _cells(cur, start, end, "anchors", cell),
                },
                "top_searches": _top_searches(cur, start, end, top_limit),
                "errors": _errors(cur, start, end),
            }
