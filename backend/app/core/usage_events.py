"""Append-only analytics event recorder backing the admin "Usage" dashboard.

This module is intentionally thin and best-effort: callers from hot request
paths should be able to `record(...)` without worrying about latency or
errors. Failures are logged and swallowed.

The table is created by Alembic migration ``0016_usage_events``. Aggregation
queries live in :mod:`app.routes.admin_usage`.

Event-type naming convention: ``<noun>.<verb>`` (lower-case, dot-separated).
Examples::

    contribution.submitted
    contribution.approved
    contribution.rejected
    contribution.reverted
    landmark.added
    translocator.added
    trader.added
    tl_screenshot.uploaded
    backup.redeemed
    admin.<audit_action>   # auto-mirrored from accounts_db.audit_log()

The leading noun is also used as the default *category* if the caller does
not pass one explicitly.
"""

from __future__ import annotations

import json
import logging
from typing import Any, Dict, Optional

from . import client_fingerprint
from . import database as db


logger = logging.getLogger("app.usage_events")


# Coarse category buckets used by the overview chart's stacking. Anything
# not matched here falls through to ``system``.
_CATEGORY_BY_PREFIX = {
    "contribution": "contribution",
    "landmark": "contribution",
    "translocator": "contribution",
    "trader": "contribution",
    "tl_screenshot": "contribution",
    "admin": "admin",
    "ban": "moderation",
    "flag": "moderation",
    "backup": "download",
    "download": "download",
    "auth": "auth",
    "page": "page",
    "route": "route",
    "site_search": "site_search",
    "promo": "promo",
    "layer": "map_layer",
    "guide": "guide",
    "grouping": "grouping",
    "converter": "converter",
    "item_search": "item_search",
    "market": "market",
}


def _infer_category(event_type: str) -> str:
    head = event_type.split(".", 1)[0] if event_type else ""
    return _CATEGORY_BY_PREFIX.get(head, "system")


def _fp_columns(fingerprint: Optional[client_fingerprint.ClientFingerprint]):
    fp = fingerprint or client_fingerprint.current()
    return (fp.fp_hash, fp.fp_hw_hash) if fp else (None, None)


def record(
    event_type: str,
    *,
    actor_api_key_id: Optional[Any] = None,
    category: Optional[str] = None,
    metadata: Optional[Dict[str, Any]] = None,
    ip_hash: Optional[str] = None,
    fingerprint: Optional[client_fingerprint.ClientFingerprint] = None,
) -> None:
    """Insert one row into ``usage_events``. Best-effort: never raises.

    Parameters
    ----------
    event_type:
        Fine-grained dotted label (e.g. ``contribution.submitted``).
    actor_api_key_id:
        Resolved ``api_keys.id`` (UUID or str). Pass ``None`` for system /
        anonymous events. No FK is enforced.
    category:
        Override the inferred category. Use one of: ``contribution`` |
        ``admin`` | ``moderation`` | ``download`` | ``auth`` | ``system``.
    metadata:
        Optional small JSON payload — keep it tiny.
    ip_hash:
        Optional HMAC-SHA256 IP digest (see :func:`app.auth._hash_ip`).
    fingerprint:
        Optional browser fingerprint. Defaults to the current request's
        ``X-Client-FP`` (see :mod:`app.core.client_fingerprint`).
    """
    if not event_type:
        return
    try:
        if not db.is_available():
            return
        cat = category or _infer_category(event_type)
        actor_str = str(actor_api_key_id) if actor_api_key_id else None
        fp_hash, fp_hw_hash = _fp_columns(fingerprint)
        with db.get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """INSERT INTO usage_events
                            (event_type, category, actor_api_key_id, metadata, ip_hash,
                             fp_hash, fp_hw_hash)
                       VALUES (%s, %s, %s, %s, %s, %s, %s)""",
                    (
                        event_type,
                        cat,
                        actor_str,
                        json.dumps(metadata) if metadata else None,
                        ip_hash,
                        fp_hash,
                        fp_hw_hash,
                    ),
                )
    except Exception as exc:  # pragma: no cover — recorder must not block
        logger.warning("usage_events.record(%s) failed: %s", event_type, exc)


def record_batch(events: list) -> int:
    """Insert many rows in a single statement. Best-effort: never raises.

    ``events`` is a list of dicts with the same keys as :func:`record`
    (``event_type`` required; ``actor_api_key_id``, ``category``,
    ``metadata``, ``ip_hash``, ``fingerprint`` optional). Returns the number
    of rows that were actually inserted (zero on any failure).
    """
    if not events:
        return 0
    try:
        if not db.is_available():
            return 0
        import psycopg2.extras  # local import keeps cold-start cheap

        rows = []
        for ev in events:
            et = ev.get("event_type") if isinstance(ev, dict) else None
            if not et:
                continue
            cat = ev.get("category") or _infer_category(et)
            actor = ev.get("actor_api_key_id")
            actor_str = str(actor) if actor else None
            meta = ev.get("metadata")
            fp_hash, fp_hw_hash = _fp_columns(ev.get("fingerprint"))
            rows.append(
                (
                    et,
                    cat,
                    actor_str,
                    json.dumps(meta) if meta else None,
                    ev.get("ip_hash"),
                    fp_hash,
                    fp_hw_hash,
                )
            )
        if not rows:
            return 0
        with db.get_conn() as conn:
            with conn.cursor() as cur:
                psycopg2.extras.execute_values(
                    cur,
                    """INSERT INTO usage_events
                            (event_type, category, actor_api_key_id, metadata, ip_hash,
                             fp_hash, fp_hw_hash)
                       VALUES %s""",
                    rows,
                )
        return len(rows)
    except Exception as exc:  # pragma: no cover — recorder must not block
        logger.warning("usage_events.record_batch(n=%d) failed: %s", len(events), exc)
        return 0
