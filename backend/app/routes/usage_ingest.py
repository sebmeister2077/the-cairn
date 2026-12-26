"""Public ingestion endpoint for client-side page-view telemetry.

POSTs from the React app land here. Each request becomes a
``page.view`` row in ``usage_events`` (best-effort). Anonymous
requests are recorded with ``actor_api_key_id=NULL`` and an HMAC-SHA256
digest of the client IP for de-duplication only — raw IPs are never
stored. Per-IP rate limited so a hostile client can't fill the table.

The frontend is expected to normalize dynamic path segments (UUIDs,
numeric ids, slugs) into a small set of route templates before posting;
the server stores exactly what arrives, after a strict regex check, so
the cardinality of the ``metadata->>'path'`` index stays bounded.
"""

from __future__ import annotations

import re
import threading
import time
from datetime import datetime, timezone
from typing import Any, Optional, Tuple

from fastapi import APIRouter, Header, HTTPException, Request, Response

from ..auth import _get_client_ip, _hash_ip, resolve_key_id
from ..core import client_fingerprint, database as db, usage_events
from ..rate_limiter import check_scoped_rate_limit


router = APIRouter(prefix="/usage", tags=["usage"])


_PATH_RE = re.compile(r"^/[A-Za-z0-9/_\-:.]{0,127}$")
_MAX_PATH_LEN = 128

# ``ref`` is the raw entity id (numeric item id / player uid) that the route
# normalizer strips before sending. Kept deliberately narrow so it can't be
# abused to smuggle arbitrary strings into the metadata index. The charset
# covers base64 (VS player uids are base64: ``+`` / ``/`` / ``=``) plus common
# id punctuation.
_REF_RE = re.compile(r"^[A-Za-z0-9:_.+/=-]{1,64}$")
_MAX_REF_LEN = 64
_MAX_LABEL_LEN = 80

_PAGE_VIEW_MAX_PER_WINDOW = 120
_PAGE_VIEW_WINDOW_SECONDS = 60

# The label-upsert endpoint is called at most once per distinct entity per
# browser session, so a modest per-IP cap is plenty.
_PAGE_LABEL_MAX_PER_WINDOW = 60
_PAGE_LABEL_WINDOW_SECONDS = 60

# Batch endpoint: each request can carry up to this many events. With the
# default frontend buffer (max 20, flush every 15s) one user generates at
# most ~4 batches/min, so the per-IP cap of 30 batches/min leaves plenty
# of headroom for shared NATs.
_PAGE_VIEW_BATCH_MAX_EVENTS = 50
_PAGE_VIEW_BATCH_MAX_PER_WINDOW = 30


# ---------------------------------------------------------------------------
# Map-layer (TOPS map "Advanced Layers") usage telemetry.
#
# The frontend coalesces a user's advanced-overlay toggles + settings into a
# single daily upload (see frontend `lib/mapLayerTelemetry.ts`): one
# ``snapshot`` row capturing the whole config plus per-layer
# enable/disable/adjust rows carrying the dwell time of the previous state.
# Everything lands in ``usage_events`` as ``layer.<action>`` under category
# ``map_layer``. Only signed-in, consent-accepted users send these.
# ---------------------------------------------------------------------------

# Fixed allow-list of advanced-overlay layer ids. Kept explicit so a hostile
# client can't inflate the ``metadata->>'layer'`` index cardinality. Mirrors
# the advanced-layer fields of the frontend mapView slice.
_LAYER_IDS = frozenset(
    {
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
    }
)
_LAYER_ACTIONS = frozenset({"snapshot", "enable", "disable", "adjust"})
# Bound on a single dwell interval: one day in ms. Longer values are clamped.
_LAYER_MAX_DURATION_MS = 24 * 60 * 60 * 1000
# Settings are a tiny sanitized dict; cap keys + value sizes so the JSONB
# payload stays small regardless of what the client sends.
_LAYER_MAX_SETTINGS_KEYS = 24
_LAYER_MAX_SETTING_VALUE_LEN = 64
_LAYER_SETTING_KEY_RE = re.compile(r"^[A-Za-z0-9_]{1,32}$")

_LAYER_EVENTS_BATCH_MAX_EVENTS = 60
_LAYER_EVENTS_MAX_PER_WINDOW = 20
_LAYER_EVENTS_WINDOW_SECONDS = 60


def _body_fingerprint(payload: object, ip_hash: str):
    """Fingerprint for beacon posts, which can't carry ``X-Client-FP``.

    The header (already bound by the middleware) wins; otherwise accept an
    ``fp`` field in the JSON body and count it as a sighting too.
    """
    header_fp = client_fingerprint.current()
    if header_fp is not None:
        return header_fp
    raw = payload.get("fp") if isinstance(payload, dict) else None
    fp = client_fingerprint.parse(raw) if isinstance(raw, str) else None
    if fp is not None:
        due = client_fingerprint.note_sighting(fp, None, ip_hash)
        if due is not None:
            client_fingerprint.persist_sighting(*due)
    return fp


def _validate_layer_id(raw: object) -> Optional[str]:
    if not isinstance(raw, str):
        return None
    v = raw.strip()
    return v if v in _LAYER_IDS else None


def _sanitize_layer_settings(raw: object) -> dict:
    """Coerce a client ``settings`` object into a small JSON-safe dict.

    Only scalar values (bool / number / short string) survive. Lists of
    scalars are kept but capped. Anything else is dropped. Keys must match
    ``_LAYER_SETTING_KEY_RE``. The whole object is capped at
    ``_LAYER_MAX_SETTINGS_KEYS`` keys.
    """
    if not isinstance(raw, dict):
        return {}
    out: dict = {}
    for key, value in raw.items():
        if len(out) >= _LAYER_MAX_SETTINGS_KEYS:
            break
        if not isinstance(key, str) or not _LAYER_SETTING_KEY_RE.match(key):
            continue
        coerced = _coerce_setting_value(value)
        if coerced is not None:
            out[key] = coerced
    return out


def _coerce_setting_value(value: object):
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        # Reject non-finite floats which are not valid JSON.
        if isinstance(value, float) and (value != value or value in (float("inf"), float("-inf"))):
            return None
        return value
    if isinstance(value, str):
        return value[:_LAYER_MAX_SETTING_VALUE_LEN]
    if isinstance(value, list):
        items = []
        for item in value[:_LAYER_MAX_SETTINGS_KEYS]:
            if isinstance(item, bool) or isinstance(item, (int, float)):
                items.append(item)
            elif isinstance(item, str):
                items.append(item[:_LAYER_MAX_SETTING_VALUE_LEN])
        return items
    return None


def _clamp_duration_ms(raw: object) -> Optional[int]:
    if raw is None:
        return None
    try:
        ms = int(round(float(raw)))
    except (TypeError, ValueError):
        return None
    if ms < 0:
        return 0
    return min(ms, _LAYER_MAX_DURATION_MS)



def _validate_path(raw: object) -> Optional[str]:
    """Return a sanitized path or ``None`` if invalid."""
    if not isinstance(raw, str):
        return None
    p = raw.strip()
    if not p or len(p) > _MAX_PATH_LEN or not _PATH_RE.match(p):
        return None
    return p


def _validate_ref(raw: object) -> Optional[str]:
    """Return a sanitized entity ref or ``None`` if invalid / absent."""
    if not isinstance(raw, str):
        return None
    r = raw.strip()
    if not r or len(r) > _MAX_REF_LEN or not _REF_RE.match(r):
        return None
    return r


def _validate_label(raw: object) -> Optional[str]:
    """Return a trimmed, control-char-free display label or ``None``."""
    if not isinstance(raw, str):
        return None
    # Drop control chars, collapse whitespace, clamp length.
    cleaned = "".join(ch for ch in raw if ch.isprintable()).strip()
    if not cleaned:
        return None
    return cleaned[:_MAX_LABEL_LEN]


@router.post("/page-view", status_code=204)
async def record_page_view(
    request: Request,
    payload: dict,
    x_api_key: Optional[str] = Header(default=None, alias="X-API-Key"),
) -> None:
    """Record a single ``page.view`` event. Returns 204 on success.

    The body is a tiny JSON object ``{"path": "/some/route"}``. Any
    other fields are ignored. Bad input returns 400 and is NOT
    recorded.

    Kept for backwards compatibility / sendBeacon fallbacks; the
    frontend now prefers :func:`record_page_views` (batch).
    """
    raw_path = payload.get("path") if isinstance(payload, dict) else None
    path = _validate_path(raw_path)
    if not path:
        raise HTTPException(status_code=400, detail="invalid path")
    ref = _validate_ref(payload.get("ref")) if isinstance(payload, dict) else None

    client_ip = _get_client_ip(request)
    ip_hash = _hash_ip(client_ip)

    # Per-IP throttle. Use the hash so we don't bucket on raw IPs.
    check_scoped_rate_limit(
        ip_hash,
        "page-view",
        _PAGE_VIEW_MAX_PER_WINDOW,
        _PAGE_VIEW_WINDOW_SECONDS,
    )

    actor_id = None
    if x_api_key:
        try:
            actor_id = resolve_key_id(x_api_key)
        except Exception:
            actor_id = None

    metadata = {"path": path}
    if ref:
        metadata["ref"] = ref
    usage_events.record(
        "page.view",
        actor_api_key_id=actor_id,
        category="page",
        metadata=metadata,
        ip_hash=ip_hash,
    )


@router.post("/page-views", status_code=204)
async def record_page_views(
    request: Request,
    payload: dict,
    x_api_key: Optional[str] = Header(default=None, alias="X-API-Key"),
) -> None:
    """Record many ``page.view`` events in one round-trip.

    Body shape::

        {"events": [{"path": "/foo"}, {"path": "/bar", "ref": "123"}, ...]}

    The optional ``ref`` carries the raw entity id (item id / player uid)
    for routes that opt into per-entity analytics. Up to 50 events per
    request. Invalid entries are silently dropped; the batch as a whole
    succeeds as long as at least one valid event is present. Empty /
    malformed bodies return 400.
    """
    raw_events = payload.get("events") if isinstance(payload, dict) else None
    if not isinstance(raw_events, list) or not raw_events:
        raise HTTPException(status_code=400, detail="events must be a non-empty list")
    if len(raw_events) > _PAGE_VIEW_BATCH_MAX_EVENTS:
        raise HTTPException(
            status_code=400,
            detail=f"too many events (max {_PAGE_VIEW_BATCH_MAX_EVENTS})",
        )

    client_ip = _get_client_ip(request)
    ip_hash = _hash_ip(client_ip)

    # One throttle decision per batch — much friendlier than per-event.
    check_scoped_rate_limit(
        ip_hash,
        "page-view-batch",
        _PAGE_VIEW_BATCH_MAX_PER_WINDOW,
        _PAGE_VIEW_WINDOW_SECONDS,
    )

    actor_id = None
    if x_api_key:
        try:
            actor_id = resolve_key_id(x_api_key)
        except Exception:
            actor_id = None

    rows = []
    for raw in raw_events:
        is_dict = isinstance(raw, dict)
        path = _validate_path(raw.get("path") if is_dict else None)
        if not path:
            continue
        metadata = {"path": path}
        ref = _validate_ref(raw.get("ref")) if is_dict else None
        if ref:
            metadata["ref"] = ref
        rows.append(
            {
                "event_type": "page.view",
                "category": "page",
                "actor_api_key_id": actor_id,
                "metadata": metadata,
                "ip_hash": ip_hash,
            }
        )

    if not rows:
        raise HTTPException(status_code=400, detail="no valid events in batch")

    fp = _body_fingerprint(payload, ip_hash)
    if fp is not None:
        for row in rows:
            row["fingerprint"] = fp
    usage_events.record_batch(rows)


@router.post("/map-layer-events", status_code=204)
async def record_map_layer_events(
    request: Request,
    payload: dict,
    x_api_key: Optional[str] = Header(default=None, alias="X-API-Key"),
) -> None:
    """Record a batch of TOPS-map advanced-layer usage events.

    Body shape::

        {"events": [
            {"layer": "rock_strata", "action": "enable",
             "settings": {"kind": "rock", "opacity": 0.6}},
            {"layer": "climate", "action": "disable", "duration_ms": 42000},
            {"layer": "__snapshot__", "action": "snapshot",
             "settings": {"oceans": true, "rock_strata": false, ...}}
        ]}

    Each event becomes a ``layer.<action>`` row under category ``map_layer``.
    Only signed-in users are attributed (``actor_api_key_id``); anonymous
    posts are still accepted but recorded without an actor. Invalid entries
    are dropped; the batch succeeds if at least one valid event remains.
    """
    raw_events = payload.get("events") if isinstance(payload, dict) else None
    if not isinstance(raw_events, list) or not raw_events:
        raise HTTPException(status_code=400, detail="events must be a non-empty list")
    if len(raw_events) > _LAYER_EVENTS_BATCH_MAX_EVENTS:
        raise HTTPException(
            status_code=400,
            detail=f"too many events (max {_LAYER_EVENTS_BATCH_MAX_EVENTS})",
        )

    client_ip = _get_client_ip(request)
    ip_hash = _hash_ip(client_ip)
    check_scoped_rate_limit(
        ip_hash,
        "map-layer-events",
        _LAYER_EVENTS_MAX_PER_WINDOW,
        _LAYER_EVENTS_WINDOW_SECONDS,
    )

    actor_id = None
    if x_api_key:
        try:
            actor_id = resolve_key_id(x_api_key)
        except Exception:
            actor_id = None

    rows = []
    for raw in raw_events:
        if not isinstance(raw, dict):
            continue
        action = raw.get("action")
        if not isinstance(action, str) or action not in _LAYER_ACTIONS:
            continue
        settings = _sanitize_layer_settings(raw.get("settings"))
        metadata: dict = {}
        if action == "snapshot":
            # A snapshot describes the whole config; the per-layer id is not
            # meaningful, so it lives entirely in ``settings``.
            metadata["settings"] = settings
        else:
            layer = _validate_layer_id(raw.get("layer"))
            if not layer:
                continue
            metadata["layer"] = layer
            if settings:
                metadata["settings"] = settings
            duration_ms = _clamp_duration_ms(raw.get("duration_ms"))
            if duration_ms is not None:
                metadata["duration_ms"] = duration_ms
        rows.append(
            {
                "event_type": f"layer.{action}",
                "category": "map_layer",
                "actor_api_key_id": actor_id,
                "metadata": metadata,
                "ip_hash": ip_hash,
            }
        )

    if not rows:
        raise HTTPException(status_code=400, detail="no valid events in batch")

    fp = _body_fingerprint(payload, ip_hash)
    if fp is not None:
        for row in rows:
            row["fingerprint"] = fp
    usage_events.record_batch(rows)


@router.post("/page-entity-label", status_code=204)
async def record_page_entity_label(
    request: Request,
    payload: dict,
) -> None:
    """Upsert a human-readable label for a viewed entity.

    Body shape::

        {"path": "/market/players/:uid", "ref": "abc123", "label": "SomePlayer"}

    Powers the admin "Items & Players" tab: ``page.view`` events only carry the
    raw ``ref`` (numeric item id / opaque player uid), so the item/player pages
    report the display name here once they know it. Best-effort — this never
    counts a view, it only names one. Bad input returns 400.
    """
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="invalid body")
    path = _validate_path(payload.get("path"))
    ref = _validate_ref(payload.get("ref"))
    label = _validate_label(payload.get("label"))
    if not path or not ref or not label:
        raise HTTPException(status_code=400, detail="invalid path/ref/label")

    client_ip = _get_client_ip(request)
    ip_hash = _hash_ip(client_ip)
    check_scoped_rate_limit(
        ip_hash,
        "page-entity-label",
        _PAGE_LABEL_MAX_PER_WINDOW,
        _PAGE_LABEL_WINDOW_SECONDS,
    )

    try:
        with db.get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """INSERT INTO page_entity_labels (path, ref, label, updated_at)
                            VALUES (%s, %s, %s, now())
                       ON CONFLICT (path, ref)
                       DO UPDATE SET label = EXCLUDED.label,
                                     updated_at = now()""",
                    (path, ref, label),
                )
    except Exception:  # best-effort — naming must never surface an error
        pass


# Fixed allow-list of promo-banner interactions. Kept explicit (rather than a
# free-form string) so a hostile client can't inflate the ``usage_events``
# event_type cardinality. Stored as ``promo.<action>`` under category ``promo``.
_PROMO_ACTIONS = frozenset(
    {"impression", "details_open", "dismiss", "announcement_click", "map_click"}
)
# Matches the ``PROMO.id`` string shipped by the frontend banner.
_PROMO_ID_RE = re.compile(r"^[A-Za-z0-9._:-]{1,64}$")

_PROMO_MAX_PER_WINDOW = 60
_PROMO_WINDOW_SECONDS = 60


@router.post("/promo-event", status_code=204)
async def record_promo_event(
    request: Request,
    payload: dict,
    x_api_key: Optional[str] = Header(default=None, alias="X-API-Key"),
) -> None:
    """Record one promo-banner interaction into ``usage_events``.

    Body shape::

        {"promo_id": "tops-chisel-competition-2026-09",
         "action": "dismiss",
         "after_details": true}

    ``action`` must be one of :data:`_PROMO_ACTIONS`; anything else is a 400
    and is not recorded. ``after_details`` is optional and only meaningful for
    the ``dismiss`` action (lets the dashboard split "dismissed outright" from
    "dismissed after opening the details"). Best-effort and rate limited.
    """
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="invalid body")

    action = payload.get("action")
    if not isinstance(action, str) or action not in _PROMO_ACTIONS:
        raise HTTPException(status_code=400, detail="invalid action")

    promo_id = payload.get("promo_id")
    if not isinstance(promo_id, str) or not _PROMO_ID_RE.match(promo_id.strip()):
        raise HTTPException(status_code=400, detail="invalid promo_id")
    promo_id = promo_id.strip()

    client_ip = _get_client_ip(request)
    ip_hash = _hash_ip(client_ip)
    check_scoped_rate_limit(
        ip_hash,
        "promo-event",
        _PROMO_MAX_PER_WINDOW,
        _PROMO_WINDOW_SECONDS,
    )

    actor_id = None
    if x_api_key:
        try:
            actor_id = resolve_key_id(x_api_key)
        except Exception:
            actor_id = None

    metadata: dict = {"promo_id": promo_id}
    if action == "dismiss" and isinstance(payload.get("after_details"), bool):
        metadata["after_details"] = payload["after_details"]

    usage_events.record(
        f"promo.{action}",
        actor_api_key_id=actor_id,
        category="promo",
        metadata=metadata,
        ip_hash=ip_hash,
    )


def _optional_actor_id(x_api_key: Optional[str]):
    if not x_api_key:
        return None
    try:
        return resolve_key_id(x_api_key)
    except Exception:
        return None


def _bounded_int(raw: object, lo: int, hi: int) -> Optional[int]:
    # bool is an int subclass; reject it so `true` isn't stored as 1.
    if isinstance(raw, bool) or not isinstance(raw, int):
        return None
    return raw if lo <= raw <= hi else None


# ---------------------------------------------------------------------------
# Onboarding-guide telemetry (generic across guides).
#
# Stored as ``guide.<action>`` under category ``guide`` with the guide id in
# ``metadata.guide_id``, so new guides need no backend change. ``shown`` is
# logged when a guide starts (auto on first open, or manually re-opened);
# ``completed`` / ``skipped`` carry the step the user was on. Guides that were
# shown but neither completed nor skipped were abandoned (drawer closed).
# ---------------------------------------------------------------------------

_GUIDE_ACTIONS = frozenset({"shown", "completed", "skipped"})
_GUIDE_TRIGGERS = frozenset({"auto", "manual"})
_GUIDE_ID_RE = re.compile(r"^[a-z0-9_-]{1,48}$")
_GUIDE_MAX_STEPS = 50
_GUIDE_MAX_PER_WINDOW = 30
_GUIDE_WINDOW_SECONDS = 60


@router.post("/guide-event", status_code=204)
async def record_guide_event(
    request: Request,
    payload: dict,
    x_api_key: Optional[str] = Header(default=None, alias="X-API-Key"),
) -> None:
    """Record one onboarding-guide interaction into ``usage_events``.

    Body shape::

        {"guide_id": "tl_groupings", "action": "shown", "trigger": "auto"}
        {"guide_id": "tl_groupings", "action": "skipped", "step": 2, "total": 5}

    ``step`` is 1-based (the step visible when the guide was closed).
    """
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="invalid body")

    action = payload.get("action")
    if not isinstance(action, str) or action not in _GUIDE_ACTIONS:
        raise HTTPException(status_code=400, detail="invalid action")

    guide_id = payload.get("guide_id")
    if not isinstance(guide_id, str) or not _GUIDE_ID_RE.match(guide_id):
        raise HTTPException(status_code=400, detail="invalid guide_id")

    metadata: dict = {"guide_id": guide_id}
    if action == "shown":
        trigger = payload.get("trigger")
        if isinstance(trigger, str) and trigger in _GUIDE_TRIGGERS:
            metadata["trigger"] = trigger
    else:
        step = _bounded_int(payload.get("step"), 1, _GUIDE_MAX_STEPS)
        total = _bounded_int(payload.get("total"), 1, _GUIDE_MAX_STEPS)
        if step is not None:
            metadata["step"] = step
        if total is not None:
            metadata["total"] = total

    ip_hash = _hash_ip(_get_client_ip(request))
    check_scoped_rate_limit(ip_hash, "guide-event", _GUIDE_MAX_PER_WINDOW, _GUIDE_WINDOW_SECONDS)

    usage_events.record(
        f"guide.{action}",
        actor_api_key_id=_optional_actor_id(x_api_key),
        category="guide",
        metadata=metadata,
        ip_hash=ip_hash,
    )


# ---------------------------------------------------------------------------
# TL groupings file import/export telemetry.
#
# Stored as ``grouping.<action>`` under category ``grouping``. Groupings live
# in the browser, so these client-side events are the only signal that the
# backup/share flow is used.
# ---------------------------------------------------------------------------

_GROUPING_ACTIONS = frozenset({"export", "import", "import_invalid"})
_GROUPING_IMPORT_MODES = frozenset({"merge", "replace"})
_GROUPING_MAX_COUNT = 10_000
_GROUPING_MAX_PER_WINDOW = 30
_GROUPING_WINDOW_SECONDS = 60


@router.post("/grouping-event", status_code=204)
async def record_grouping_event(
    request: Request,
    payload: dict,
    x_api_key: Optional[str] = Header(default=None, alias="X-API-Key"),
) -> None:
    """Record one TL-groupings file import/export into ``usage_events``.

    Body shape::

        {"action": "export", "count": 3}
        {"action": "import", "mode": "merge", "count": 2}
        {"action": "import_invalid"}

    ``count`` is the number of groupings in the file.
    """
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="invalid body")

    action = payload.get("action")
    if not isinstance(action, str) or action not in _GROUPING_ACTIONS:
        raise HTTPException(status_code=400, detail="invalid action")

    metadata: dict = {}
    count = _bounded_int(payload.get("count"), 0, _GROUPING_MAX_COUNT)
    if count is not None and action != "import_invalid":
        metadata["count"] = count
    if action == "import":
        mode = payload.get("mode")
        if isinstance(mode, str) and mode in _GROUPING_IMPORT_MODES:
            metadata["mode"] = mode

    ip_hash = _hash_ip(_get_client_ip(request))
    check_scoped_rate_limit(
        ip_hash, "grouping-event", _GROUPING_MAX_PER_WINDOW, _GROUPING_WINDOW_SECONDS
    )

    usage_events.record(
        f"grouping.{action}",
        actor_api_key_id=_optional_actor_id(x_api_key),
        category="grouping",
        metadata=metadata or None,
        ip_hash=ip_hash,
    )


# ---------------------------------------------------------------------------
# Market Item Converter telemetry.
#
# Stored as ``converter.<action>`` under category ``converter``. ``convert`` is
# sent once per distinct item selection after the result settles (the frontend
# debounces + dedupes), so it measures "conversions people actually looked at"
# rather than keystrokes. Items are carried as ``{id, name}`` so the dashboard
# can label them without loading market data.
# ---------------------------------------------------------------------------

_CONVERTER_ACTIONS = frozenset({"convert", "quick_pick", "swap", "shared_open"})
# Mirrors ``PriceBasis`` / ``INSIGHTS_WINDOWS`` keys on the frontend.
_CONVERTER_BASES = frozenset({"weighted", "median", "mean", "p25", "p75"})
_CONVERTER_WINDOWS = frozenset({"7", "14", "30", "90", "recording", "all", "smart"})
_CONVERTER_MAX_LINES = 20
_CONVERTER_MAX_ITEM_ID = 10**9
_CONVERTER_MAX_GEARS = 10**12
_CONVERTER_MAX_PER_WINDOW = 60
_CONVERTER_WINDOW_SECONDS = 60


def _converter_item(raw: object) -> Optional[dict]:
    if not isinstance(raw, dict):
        return None
    item_id = _bounded_int(raw.get("id"), 0, _CONVERTER_MAX_ITEM_ID)
    name = _validate_label(raw.get("name"))
    if item_id is None or name is None:
        return None
    return {"id": item_id, "name": name}


@router.post("/converter-event", status_code=204)
async def record_converter_event(
    request: Request,
    payload: dict,
    x_api_key: Optional[str] = Header(default=None, alias="X-API-Key"),
) -> None:
    """Record one Item Converter interaction into ``usage_events``.

    Body shape::

        {"action": "convert",
         "have": [{"id": 42, "name": "Resin"}],
         "want": {"id": 108, "name": "Gold ingot"},
         "basis": "median", "window": "30", "gears": 120}
        {"action": "quick_pick", "want": {"id": 108, "name": "Gold ingot"}}
        {"action": "swap"}
        {"action": "shared_open", "lines": 2, "has_want": true}
    """
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="invalid body")

    action = payload.get("action")
    if not isinstance(action, str) or action not in _CONVERTER_ACTIONS:
        raise HTTPException(status_code=400, detail="invalid action")

    metadata: dict = {}
    if action in ("convert", "quick_pick"):
        want = _converter_item(payload.get("want"))
        if want is None:
            raise HTTPException(status_code=400, detail="invalid want")
        metadata["want_id"] = want["id"]
        metadata["want_name"] = want["name"]

    if action == "convert":
        raw_have = payload.get("have")
        if not isinstance(raw_have, list):
            raise HTTPException(status_code=400, detail="invalid have")
        have: list = []
        seen: set = set()
        for entry in raw_have[:_CONVERTER_MAX_LINES]:
            item = _converter_item(entry)
            if item is None or item["id"] in seen:
                continue
            seen.add(item["id"])
            have.append(item)
        if not have:
            raise HTTPException(status_code=400, detail="invalid have")
        metadata["have"] = have
        metadata["lines"] = len(have)
        basis = payload.get("basis")
        if isinstance(basis, str) and basis in _CONVERTER_BASES:
            metadata["basis"] = basis
        window = payload.get("window")
        if isinstance(window, str) and window in _CONVERTER_WINDOWS:
            metadata["window"] = window
        gears = _bounded_int(payload.get("gears"), 0, _CONVERTER_MAX_GEARS)
        if gears is not None:
            metadata["gears"] = gears
    elif action == "shared_open":
        lines = _bounded_int(payload.get("lines"), 0, _CONVERTER_MAX_LINES)
        if lines is not None:
            metadata["lines"] = lines
        if isinstance(payload.get("has_want"), bool):
            metadata["has_want"] = payload["has_want"]

    ip_hash = _hash_ip(_get_client_ip(request))
    check_scoped_rate_limit(
        ip_hash, "converter-event", _CONVERTER_MAX_PER_WINDOW, _CONVERTER_WINDOW_SECONDS
    )

    usage_events.record(
        f"converter.{action}",
        actor_api_key_id=_optional_actor_id(x_api_key),
        category="converter",
        metadata=metadata or None,
        ip_hash=ip_hash,
    )


# ---------------------------------------------------------------------------
# Market Item Search (/market/items) telemetry.
#
# Stored as ``item_search.<action>`` under category ``item_search``. Answers
# "what do people do on the item search page": ``search`` is sent once per
# settled query (the frontend debounces + dedupes per visit) with its result
# count, ``filter`` when a dropdown / sort / reset changes, ``result_click``
# when a result row is opened (with the active query, so click-through per
# query can be computed), and ``recent_click`` / ``recent_clear`` for the
# "Recently viewed" chips.
# ---------------------------------------------------------------------------

_ITEM_SEARCH_ACTIONS = frozenset(
    {"search", "filter", "result_click", "recent_click", "recent_clear"}
)
_ITEM_SEARCH_FILTERS = frozenset(
    {"category", "custom_category", "rarity", "sort", "sort_dir", "reset"}
)
# Mirrors ``ItemSort`` on the frontend.
_ITEM_SEARCH_SORTS = frozenset({"gears", "sold", "listings", "views", "name", "rarity"})
_ITEM_SEARCH_SORT_DIRS = frozenset({"asc", "desc"})
_ITEM_SEARCH_MAX_QUERY_LEN = 64
_ITEM_SEARCH_MAX_RESULTS = 100_000
_ITEM_SEARCH_MAX_POSITION = 1_000
_ITEM_SEARCH_MAX_RECENT = 100
_ITEM_SEARCH_MAX_PER_WINDOW = 60
_ITEM_SEARCH_WINDOW_SECONDS = 60


def _item_search_query(raw: object) -> Optional[str]:
    """Normalize a search box value: printable, whitespace-collapsed, lower-case."""
    if not isinstance(raw, str):
        return None
    label = _validate_label(" ".join(raw.split()))
    if label is None:
        return None
    q = " ".join(label.split()).lower()[:_ITEM_SEARCH_MAX_QUERY_LEN].strip()
    return q or None


@router.post("/item-search-event", status_code=204)
async def record_item_search_event(
    request: Request,
    payload: dict,
    x_api_key: Optional[str] = Header(default=None, alias="X-API-Key"),
) -> None:
    """Record one Item Search page interaction into ``usage_events``.

    Body shape::

        {"action": "search", "q": "iron", "results": 12, "filtered": false}
        {"action": "filter", "filter": "rarity", "value": "rare"}
        {"action": "filter", "filter": "reset"}
        {"action": "result_click", "item": {"id": 42, "name": "Iron ingot"},
         "position": 1, "q": "iron", "sort": "gears", "filtered": false}
        {"action": "recent_click", "item": {"id": 42, "name": "Iron ingot"}, "position": 2}
        {"action": "recent_clear", "count": 6}
    """
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="invalid body")

    action = payload.get("action")
    if not isinstance(action, str) or action not in _ITEM_SEARCH_ACTIONS:
        raise HTTPException(status_code=400, detail="invalid action")

    metadata: dict = {}
    if action == "search":
        q = _item_search_query(payload.get("q"))
        if q is None:
            raise HTTPException(status_code=400, detail="invalid q")
        metadata["q"] = q
        results = _bounded_int(payload.get("results"), 0, _ITEM_SEARCH_MAX_RESULTS)
        if results is not None:
            metadata["results"] = results
        if isinstance(payload.get("filtered"), bool):
            metadata["filtered"] = payload["filtered"]
    elif action == "filter":
        kind = payload.get("filter")
        if not isinstance(kind, str) or kind not in _ITEM_SEARCH_FILTERS:
            raise HTTPException(status_code=400, detail="invalid filter")
        metadata["filter"] = kind
        if kind == "sort":
            value = payload.get("value")
            value = value if isinstance(value, str) and value in _ITEM_SEARCH_SORTS else None
        elif kind == "sort_dir":
            value = payload.get("value")
            value = value if isinstance(value, str) and value in _ITEM_SEARCH_SORT_DIRS else None
        elif kind == "reset":
            value = None
        else:
            value = _validate_label(payload.get("value"))
        if value is not None:
            metadata["value"] = value
    elif action in ("result_click", "recent_click"):
        item = _converter_item(payload.get("item"))
        if item is None:
            raise HTTPException(status_code=400, detail="invalid item")
        metadata["item_id"] = item["id"]
        metadata["item_name"] = item["name"]
        position = _bounded_int(payload.get("position"), 1, _ITEM_SEARCH_MAX_POSITION)
        if position is not None:
            metadata["position"] = position
        if action == "result_click":
            q = _item_search_query(payload.get("q"))
            if q is not None:
                metadata["q"] = q
            sort = payload.get("sort")
            if isinstance(sort, str) and sort in _ITEM_SEARCH_SORTS:
                metadata["sort"] = sort
            if isinstance(payload.get("filtered"), bool):
                metadata["filtered"] = payload["filtered"]
    else:  # recent_clear
        count = _bounded_int(payload.get("count"), 0, _ITEM_SEARCH_MAX_RECENT)
        if count is not None:
            metadata["count"] = count

    ip_hash = _hash_ip(_get_client_ip(request))
    check_scoped_rate_limit(
        ip_hash, "item-search-event", _ITEM_SEARCH_MAX_PER_WINDOW, _ITEM_SEARCH_WINDOW_SECONDS
    )

    usage_events.record(
        f"item_search.{action}",
        actor_api_key_id=_optional_actor_id(x_api_key),
        category="item_search",
        metadata=metadata or None,
        ip_hash=ip_hash,
    )


# ---------------------------------------------------------------------------
# Market Overview charts + Market Insights telemetry.
#
# Stored as ``market.<action>`` under category ``market``. ``control`` is one
# settings change (chart metric, time window, filter, sort, …) identified by an
# allow-listed ``<widget>.<setting>`` id per page, so the dashboard can show
# which statistics people actually look at. Sliders / text inputs are debounced
# on the frontend. ``item_open`` and ``export`` cover the Insights screener.
# ---------------------------------------------------------------------------

_MARKET_CONTROLS = {
    "overview": frozenset(
        {
            "trends.metric",
            "trends.cumulative",
            "wealth.window",
            "wealth.mode",
            "wealth.percent",
            "wealth.threshold",
            "wealth.over_time_cumulative",
            "wealth.roster",
        }
    ),
    "insights": frozenset(
        {
            "settings.window",
            "settings.volume_mode",
            "settings.price_mode",
            "economy.group_by",
            "economy.category",
            "economy.drill",
            "filter.q",
            "filter.custom_category",
            "filter.category",
            "filter.demand",
            "filter.volatility",
            "filter.liquidity",
            "filter.confidence",
            "filter.concentration",
            "filter.trend",
            "filter.price",
            "filter.volume",
            "filter.sell_through",
            "filter.favorites_only",
            "filter.shortage_only",
            "filter.deals_only",
            "filter.upper_bound_unknown",
            "filter.external_trades",
            "filter.reset",
            "screener.sort",
            "screener.column",
            "screener.columns_reset",
            "highlight.show_all",
        }
    ),
}
_MARKET_ACTIONS = frozenset({"control", "item_open", "export"})
_MARKET_OPEN_SOURCES = frozenset({"screener", "highlight"})
_MARKET_MAX_POSITION = 10_000
_MARKET_MAX_EXPORT_ROWS = 100_000
_MARKET_MAX_PER_WINDOW = 90
_MARKET_WINDOW_SECONDS = 60


@router.post("/market-event", status_code=204)
async def record_market_event(
    request: Request,
    payload: dict,
    x_api_key: Optional[str] = Header(default=None, alias="X-API-Key"),
) -> None:
    """Record one Market Overview / Insights interaction into ``usage_events``.

    Body shape::

        {"page": "overview", "action": "control", "control": "trends.metric",
         "value": "gearsTraded"}
        {"page": "insights", "action": "item_open", "source": "highlight",
         "detail": "Most volatile", "item": {"id": 42, "name": "Iron ingot"}, "position": 3}
        {"page": "insights", "action": "export", "rows": 120}
    """
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="invalid body")

    page = payload.get("page")
    if not isinstance(page, str) or page not in _MARKET_CONTROLS:
        raise HTTPException(status_code=400, detail="invalid page")
    action = payload.get("action")
    if not isinstance(action, str) or action not in _MARKET_ACTIONS:
        raise HTTPException(status_code=400, detail="invalid action")

    metadata: dict = {"page": page}
    if action == "control":
        control = payload.get("control")
        if not isinstance(control, str) or control not in _MARKET_CONTROLS[page]:
            raise HTTPException(status_code=400, detail="invalid control")
        metadata["control"] = control
        raw_value = payload.get("value")
        value = (
            _item_search_query(raw_value) if control == "filter.q" else _validate_label(raw_value)
        )
        if value is not None:
            metadata["value"] = value
    elif action == "item_open":
        source = payload.get("source")
        if not isinstance(source, str) or source not in _MARKET_OPEN_SOURCES:
            raise HTTPException(status_code=400, detail="invalid source")
        item = _converter_item(payload.get("item"))
        if item is None:
            raise HTTPException(status_code=400, detail="invalid item")
        metadata["source"] = source
        metadata["item_id"] = item["id"]
        metadata["item_name"] = item["name"]
        position = _bounded_int(payload.get("position"), 1, _MARKET_MAX_POSITION)
        if position is not None:
            metadata["position"] = position
        detail = _validate_label(payload.get("detail"))
        if detail is not None:
            metadata["detail"] = detail
    else:  # export
        rows = _bounded_int(payload.get("rows"), 0, _MARKET_MAX_EXPORT_ROWS)
        if rows is not None:
            metadata["rows"] = rows

    ip_hash = _hash_ip(_get_client_ip(request))
    check_scoped_rate_limit(
        ip_hash, "market-event", _MARKET_MAX_PER_WINDOW, _MARKET_WINDOW_SECONDS
    )

    usage_events.record(
        f"market.{action}",
        actor_api_key_id=_optional_actor_id(x_api_key),
        category="market",
        metadata=metadata,
        ip_hash=ip_hash,
    )


# ---------------------------------------------------------------------------
# Public per-item view counts (powers the Item Search "Most views" sort).
#
# Aggregating every ``page.view`` row for the item route is comparatively
# slow, so the result is cached in-process here and the frontend caches it in
# localStorage for a week. Only ``{itemId: views}`` is exposed — no actors,
# IP hashes or timestamps.
# ---------------------------------------------------------------------------

_ITEM_VIEWS_PATH = "/market/items/:itemId"
_ITEM_VIEWS_CACHE_TTL_SECONDS = 60 * 60
_ITEM_VIEWS_MAX_PER_WINDOW = 30
_ITEM_VIEWS_WINDOW_SECONDS = 60
_ITEM_REF_RE = re.compile(r"^\d{1,12}$")

_item_views_lock = threading.Lock()
_item_views_cache: Optional[Tuple[float, Any]] = None


def _query_item_views() -> dict:
    with db.get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """SELECT metadata->>'ref' AS ref, COUNT(*)::int AS views
                     FROM usage_events
                    WHERE event_type = 'page.view'
                      AND metadata->>'path' = %s
                      AND metadata ? 'ref'
                 GROUP BY metadata->>'ref'""",
                (_ITEM_VIEWS_PATH,),
            )
            rows = cur.fetchall()
    views: dict = {}
    for ref, count in rows:
        # Refs are client-supplied; keep only numeric item ids.
        if isinstance(ref, str) and _ITEM_REF_RE.match(ref):
            views[ref] = int(count)
    return {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "views": views,
    }


@router.get("/item-views")
def item_views(request: Request, response: Response) -> dict:
    """All-time page-view counts per market item.

    Response shape::

        {"generatedAt": "2026-11-19T07:44:55+00:00", "views": {"123": 42, ...}}

    Items with no recorded views are omitted.
    """
    global _item_views_cache
    if not db.is_available():
        raise HTTPException(status_code=503, detail="Database not configured")

    ip_hash = _hash_ip(_get_client_ip(request))
    check_scoped_rate_limit(
        ip_hash,
        "item-views",
        _ITEM_VIEWS_MAX_PER_WINDOW,
        _ITEM_VIEWS_WINDOW_SECONDS,
    )

    response.headers["Cache-Control"] = f"public, max-age={_ITEM_VIEWS_CACHE_TTL_SECONDS}"
    # Serialise rebuilds so a burst of cold requests runs the aggregate once.
    with _item_views_lock:
        cached = _item_views_cache
        if cached is not None and time.monotonic() - cached[0] < _ITEM_VIEWS_CACHE_TTL_SECONDS:
            return cached[1]
        payload = _query_item_views()
        _item_views_cache = (time.monotonic(), payload)
        return payload

