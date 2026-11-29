"""Public ingestion endpoint for "Find a location" (site search) analytics.

The TOPS-map site-search panel POSTs one event per search the user starts
with the *Search* button, once that run ends (completed, cancelled or
failed). Each accepted request inserts into ``site_searches`` or bumps an
existing soft-dedup match (see :mod:`app.core.site_searches_db`). A mirror
row is written into ``usage_events`` only on the *insert* path.

Everything is whitelisted / clamped: unknown condition kinds or params are
dropped, never stored. Anonymous requests are allowed; per-IP and per-key
rate limits guard against abuse.
"""

from __future__ import annotations

import logging
import math
import re
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Header, HTTPException, Request

from ..auth import _get_client_ip, _hash_ip, resolve_key_id
from ..core import site_searches_db, usage_events
from ..rate_limiter import check_scoped_rate_limit


logger = logging.getLogger("uvicorn.error")

router = APIRouter(prefix="/site-search-analytics", tags=["site-search-analytics"])


_COORD_LIMIT = 2_000_000
_MAX_CONDITIONS = 40
_MAX_ANCHORS = 50
_MAX_LIST_ITEMS = 64
_MAX_LIST_ITEM_LEN = 40
_MAX_TOP_CANDIDATES = 10
_MAX_FUNNEL = 120
_MAX_ERROR_LEN = 300
_MAX_MS = 24 * 3600 * 1000.0
_MAX_NUM = 1e9

_STRIP_RE = re.compile(r"[\x00-\x1f<>]")

_IP_RATE_MAX = 60
_IP_RATE_WINDOW = 3600
_KEY_RATE_MAX = 120
_KEY_RATE_WINDOW = 3600


# ---------------------------------------------------------------------------
# Sanitisers
# ---------------------------------------------------------------------------


def _num(raw: Any, lo: float = -_MAX_NUM, hi: float = _MAX_NUM) -> Optional[float]:
    if isinstance(raw, bool) or raw is None:
        return None
    try:
        v = float(raw)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(v):
        return None
    v = float(min(hi, max(lo, v)))
    return int(v) if v.is_integer() else round(v, 4)


def _int(raw: Any, lo: int, hi: int) -> Optional[int]:
    v = _num(raw, lo, hi)
    return int(round(v)) if v is not None else None


def _short_str(raw: Any, max_len: int = _MAX_LIST_ITEM_LEN) -> Optional[str]:
    if not isinstance(raw, str):
        return None
    cleaned = _STRIP_RE.sub("", raw).strip()
    return cleaned[:max_len] or None


def sanitize_condition(raw: Any) -> Optional[Dict[str, Any]]:
    """Whitelist one condition's params; ``None`` for unknown kinds."""
    if not isinstance(raw, dict):
        return None
    kind = raw.get("kind")
    spec = site_searches_db.CONDITION_PARAMS.get(kind) if isinstance(kind, str) else None
    if spec is None:
        return None
    out: Dict[str, Any] = {"kind": kind}
    for key, typ in spec.items():
        val = raw.get(key)
        if typ == "range":
            out[key] = _num(val)
        elif typ == "num":
            n = _num(val)
            if n is not None:
                out[key] = n
        elif typ == "bool":
            if isinstance(val, bool):
                out[key] = val
        elif typ == "list":
            items = val if isinstance(val, list) else []
            cleaned = sorted(
                {s for s in (_short_str(x) for x in items[:_MAX_LIST_ITEMS]) if s}
            )
            out[key] = cleaned
        elif isinstance(typ, set):
            if isinstance(val, str) and val in typ:
                out[key] = val
    # Drop params that don't apply to the chosen mode so the admin value
    # distributions aren't polluted by hidden defaults.
    if kind == "stability":
        if out.get("at") != "belowSurface":
            out.pop("depth", None)
        if out.get("at") != "absolute":
            out.pop("y", None)
    elif kind == "anchors":
        if out.get("metric") == "travel":
            out.pop("maxDistance", None)
        else:
            out.pop("maxMinutes", None)
    return out


def _sanitize_points(raw: Any, limit: int, extra: Optional[Dict[str, Any]] = None) -> List[Dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    out: List[Dict[str, Any]] = []
    for p in raw[:limit]:
        if not isinstance(p, dict):
            continue
        x = _int(p.get("x"), -_COORD_LIMIT, _COORD_LIMIT)
        z = _int(p.get("z"), -_COORD_LIMIT, _COORD_LIMIT)
        if x is None or z is None:
            continue
        entry: Dict[str, Any] = {"x": x, "z": z}
        for key, (lo, hi) in (extra or {}).items():
            v = _num(p.get(key), lo, hi)
            if v is not None:
                entry[key] = v
        out.append(entry)
    return out


def _sanitize_funnel(raw: Any) -> Optional[List[Dict[str, Any]]]:
    if not isinstance(raw, list):
        return None
    valid_kinds = site_searches_db.CONDITION_KINDS | {"rank", "encode"}
    out: List[Dict[str, Any]] = []
    for f in raw[:_MAX_FUNNEL]:
        if not isinstance(f, dict):
            continue
        kind = f.get("kind")
        phase = f.get("phase")
        if kind not in valid_kinds or phase not in site_searches_db.VALID_FUNNEL_PHASES:
            continue
        out.append(
            {
                "kind": kind,
                "phase": phase,
                "cells_in": _num(f.get("cells_in"), 0, _MAX_NUM) or 0,
                "cells_out": _num(f.get("cells_out"), 0, _MAX_NUM) or 0,
                "area_km2": _num(f.get("area_km2"), 0, _MAX_NUM) or 0,
                "ms": _num(f.get("ms"), 0, _MAX_MS) or 0,
                "prep_ms": _num(f.get("prep_ms"), 0, _MAX_MS) or 0,
            }
        )
    return out


def _sanitize_result(payload: Dict[str, Any]) -> Dict[str, Any]:
    resolution = payload.get("resolution")
    warnings = payload.get("warnings")
    return {
        "elapsed_ms": _num(payload.get("elapsed_ms"), 0, _MAX_MS),
        "download_bytes": _int(payload.get("download_bytes"), 0, 10**12),
        "matched_area_km2": _num(payload.get("matched_area_km2"), 0, _MAX_NUM),
        "matched_cells": _int(payload.get("matched_cells"), 0, 10**9),
        "resolution": resolution if resolution in site_searches_db.VALID_RESOLUTIONS else None,
        "candidate_count": _int(payload.get("candidate_count"), 0, 10_000),
        "warnings": sorted(
            {w for w in (warnings if isinstance(warnings, list) else [])
             if w in site_searches_db.VALID_WARNINGS}
        ),
        "top_candidates": _sanitize_points(
            payload.get("top_candidates"),
            _MAX_TOP_CANDIDATES,
            {"region_km2": (0, _MAX_NUM), "score": (-_MAX_NUM, _MAX_NUM)},
        ),
        "funnel": _sanitize_funnel(payload.get("funnel")),
    }


# ---------------------------------------------------------------------------
# Endpoint
# ---------------------------------------------------------------------------


@router.post("/search")
async def record_search(
    request: Request,
    payload: dict,
    x_api_key: Optional[str] = Header(default=None, alias="X-API-Key"),
) -> dict:
    """Record one button-started site search and how it ended."""
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="invalid payload")

    outcome = payload.get("outcome")
    if outcome not in site_searches_db.VALID_OUTCOMES:
        raise HTTPException(status_code=400, detail="invalid outcome")

    raw_conditions = payload.get("conditions")
    if not isinstance(raw_conditions, list):
        raise HTTPException(status_code=400, detail="conditions must be a list")
    conditions = [
        c for c in (sanitize_condition(r) for r in raw_conditions[:_MAX_CONDITIONS]) if c
    ]
    if not conditions:
        raise HTTPException(status_code=400, detail="at least one known condition is required")

    anchors = _sanitize_points(payload.get("anchors"), _MAX_ANCHORS)
    sort = payload.get("sort") if payload.get("sort") in site_searches_db.VALID_SORTS else "area"
    max_results = _int(payload.get("max_results"), 1, 100) or 20
    min_spacing = _int(payload.get("min_spacing"), 0, 20_000)
    if min_spacing is None:
        min_spacing = 500

    preset = payload.get("preset") if payload.get("preset") in site_searches_db.VALID_PRESETS else None
    preset_modified = payload.get("preset_modified")
    intent = {
        "inactive_conditions": _int(payload.get("inactive_conditions"), 0, _MAX_CONDITIONS) or 0,
        "preset": preset,
        "preset_modified": bool(preset_modified) if preset and isinstance(preset_modified, bool) else None,
        "from_share_link": payload.get("from_share_link") is True,
        "auto_run": payload.get("auto_run") is True,
        "device_runs": _int(payload.get("device_runs"), 0, 1_000_000),
        "estimated_low_ms": _num(payload.get("estimated_low_ms"), 0, _MAX_MS),
        "estimated_high_ms": _num(payload.get("estimated_high_ms"), 0, _MAX_MS),
        "wait_ms": _num(payload.get("wait_ms"), 0, _MAX_MS),
    }
    result = _sanitize_result(payload) if outcome == "done" else None
    error_message = (
        _short_str(payload.get("error_message"), _MAX_ERROR_LEN) if outcome == "error" else None
    )

    client_ip = _get_client_ip(request)
    ip_hash = _hash_ip(client_ip)
    check_scoped_rate_limit(ip_hash, "site-search-analytics", _IP_RATE_MAX, _IP_RATE_WINDOW)

    actor_id: Optional[str] = None
    if x_api_key:
        try:
            resolved = resolve_key_id(x_api_key)
            if resolved is not None:
                actor_id = str(resolved)
                check_scoped_rate_limit(
                    actor_id, "site-search-analytics-key", _KEY_RATE_MAX, _KEY_RATE_WINDOW
                )
        except HTTPException:
            raise
        except Exception:  # pragma: no cover — never block on resolve failure
            actor_id = None

    signature = site_searches_db.compute_search_signature(
        conditions, anchors, sort, max_results, min_spacing
    )

    try:
        status, row_id, search_count = site_searches_db.insert_or_bump(
            actor_api_key_id=actor_id,
            ip_hash=ip_hash,
            outcome=outcome,
            search_signature=signature,
            conditions=conditions,
            anchors=anchors,
            sort=sort,
            max_results=max_results,
            min_spacing=min_spacing,
            intent=intent,
            result=result,
            error_message=error_message,
        )
    except RuntimeError:
        raise HTTPException(status_code=503, detail="Database not configured")
    except Exception as exc:
        logger.exception("site_searches insert_or_bump failed: %s", exc)
        raise HTTPException(status_code=500, detail="failed to record search") from exc

    if status == "inserted":
        usage_events.record(
            "site_search.searched",
            actor_api_key_id=actor_id,
            category="site_search",
            metadata={
                "row_id": row_id,
                "outcome": outcome,
                "kinds": sorted({c["kind"] for c in conditions}),
                "sort": sort,
                "preset": preset,
                "candidate_count": result["candidate_count"] if result else None,
            },
            ip_hash=ip_hash,
        )

    return {"status": status, "search_count": search_count}
