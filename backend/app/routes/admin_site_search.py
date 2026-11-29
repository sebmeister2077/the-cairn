"""Admin "Site Search" analytics — read-only endpoint.

Protected by :func:`app.auth.require_admin`, lives under
``/api/admin/site-search``. Aggregates the ``site_searches`` table
(migration ``0057_site_searches``, populated by
``POST /api/site-search-analytics/search``).
"""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, Query

from ..auth import require_admin
from ..core import site_searches_db
from .admin_route_planner import (
    _cache_get,
    _cache_put,
    _ensure_db,
    _iso,
    _resolve_granularity,
    _resolve_window,
)


router = APIRouter(prefix="/admin/site-search", tags=["admin-site-search"])


@router.get("")
async def site_search_bundle(
    _: str = Depends(require_admin),
    frm: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    granularity: str = Query("day"),
    top_limit: int = Query(20, ge=1, le=100),
    heatmap_cell: int = Query(1000, ge=100, le=20000),
) -> dict:
    """Bundle of aggregations powering the admin "Site Search" usage tab."""
    _ensure_db()
    start, end = _resolve_window(frm, to)
    gran = _resolve_granularity(granularity)
    cache_key = ("ss_bundle", _iso(start), _iso(end), gran, top_limit, heatmap_cell)
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    payload = {
        "from": _iso(start),
        "to": _iso(end),
        "granularity": gran,
        **site_searches_db.bundle(start, end, gran, top_limit, heatmap_cell),
    }
    _cache_put(cache_key, payload)
    return payload
