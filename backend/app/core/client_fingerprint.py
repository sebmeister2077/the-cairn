"""Client browser fingerprint handling (``X-Client-FP``).

The frontend sends ``X-Client-FP: v1.<fp>.<fp_hw>`` — two SHA-256 hex
digests of browser characteristics (see frontend ``lib/fingerprint``).
Only sent after analytics consent, except on invite-key claims where it's
sent for abuse prevention.

Here we:

* validate + HMAC both digests with the server salt (raw client digests are
  never stored, mirroring :func:`app.auth._hash_ip`);
* expose the current request's fingerprint through a ``ContextVar`` so
  :mod:`app.core.usage_events` can stamp every analytics row without each
  call site having to pass it;
* record *sightings* — (fingerprint, api key, ip hash, day) tuples — which
  the admin dashboards use to link API keys belonging to the same browser.

Everything is best-effort: a malformed header is ignored and DB failures are
logged, never raised. Nothing here blocks a request.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import re
import threading
import time
from contextvars import ContextVar
from datetime import date, datetime, timezone
from typing import Dict, NamedTuple, Optional, Tuple

from ..config import settings


logger = logging.getLogger("app.client_fingerprint")

HEADER_NAME = "X-Client-FP"
_WIRE_RE = re.compile(r"^v1\.([0-9a-f]{64})\.([0-9a-f]{64})$")


class ClientFingerprint(NamedTuple):
    fp_hash: str
    fp_hw_hash: str


_current: ContextVar[Optional[ClientFingerprint]] = ContextVar("client_fingerprint", default=None)


def _salt() -> bytes:
    return settings.IP_HASH_SALT.encode() if settings.IP_HASH_SALT else b"default-salt-change-me"


def _digest(label: str, value: str) -> str:
    # The label keeps fingerprint digests in a different namespace from
    # ip hashes even though they share the salt.
    return hmac.new(_salt(), f"{label}:{value}".encode(), hashlib.sha256).hexdigest()


def parse(raw: Optional[str]) -> Optional[ClientFingerprint]:
    """Validate the wire value and return the HMAC'd pair, or ``None``."""
    if not raw or not isinstance(raw, str) or len(raw) > 200:
        return None
    m = _WIRE_RE.match(raw.strip().lower())
    if not m:
        return None
    return ClientFingerprint(_digest("fp", m.group(1)), _digest("fphw", m.group(2)))


def current() -> Optional[ClientFingerprint]:
    """Fingerprint of the request being handled, if it sent a valid one."""
    return _current.get()


def set_current(fp: Optional[ClientFingerprint]):
    """Bind ``fp`` to the current context. Returns a token for :func:`reset`."""
    return _current.set(fp)


def reset(token) -> None:
    _current.reset(token)


# ---------------------------------------------------------------------------
# Sightings
#
# Writing one row per request would be wasteful, so hits are accumulated in
# memory and upserted at most once per ``_FLUSH_EVERY_SECONDS`` per tuple
# (and always on the first sighting of a tuple in this process). A restart
# can drop a few buffered hits — the counts are indicative, the *links*
# (which tuples exist) are what matter.
# ---------------------------------------------------------------------------

_FLUSH_EVERY_SECONDS = 600.0
_MAX_TRACKED = 50_000

SightingKey = Tuple[str, str, str, str, date]  # fp, fp_hw, raw api key, ip_hash, day

_lock = threading.Lock()
# key -> [pending_hits, last_flush_monotonic]
_state: Dict[SightingKey, list] = {}


def _today() -> date:
    return datetime.now(timezone.utc).date()


def note_sighting(
    fp: ClientFingerprint,
    api_key: Optional[str],
    ip_hash: Optional[str],
) -> Optional[Tuple[SightingKey, int]]:
    """Count one sighting. Returns ``(key, hits)`` when it's time to persist."""
    day = _today()
    key: SightingKey = (fp.fp_hash, fp.fp_hw_hash, api_key or "", ip_hash or "", day)
    now = time.monotonic()
    with _lock:
        entry = _state.get(key)
        if entry is None:
            if len(_state) >= _MAX_TRACKED:
                for stale in [k for k in _state if k[4] != day]:
                    del _state[stale]
                if len(_state) >= _MAX_TRACKED:
                    _state.clear()
            _state[key] = [0, now]
            return key, 1
        entry[0] += 1
        if now - entry[1] < _FLUSH_EVERY_SECONDS:
            return None
        hits, entry[0], entry[1] = entry[0], 0, now
        return key, hits


def persist_sighting(key: SightingKey, hits: int) -> None:
    """Upsert one sighting row. Blocking (DB) — call from a worker thread."""
    fp_hash, fp_hw_hash, api_key, ip_hash, day = key
    try:
        from . import database as db

        if not db.is_available():
            return
        api_key_id = ""
        if api_key:
            from ..auth import resolve_key_id  # lazy: auth -> accounts_db -> usage_events -> here

            resolved = resolve_key_id(api_key)
            api_key_id = str(resolved) if resolved else ""
        with db.get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """INSERT INTO fingerprint_sightings
                            (fp_hash, fp_hw_hash, api_key_id, ip_hash, day, hits)
                       VALUES (%s, %s, %s, %s, %s, %s)
                       ON CONFLICT (fp_hash, api_key_id, ip_hash, day) DO UPDATE
                          SET hits = fingerprint_sightings.hits + EXCLUDED.hits,
                              fp_hw_hash = EXCLUDED.fp_hw_hash,
                              last_seen_at = now()""",
                    (fp_hash, fp_hw_hash, api_key_id, ip_hash, day, hits),
                )
    except Exception as exc:  # pragma: no cover — must never break a request
        logger.warning("persist_sighting failed: %s", exc)


def is_banned(fp_hash: str) -> bool:
    """True if an admin has an active (unlifted, unexpired) ban on ``fp_hash``."""
    try:
        from . import database as db

        if not db.is_available():
            return False
        with db.get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """SELECT 1 FROM fingerprint_bans
                        WHERE fp_hash = %s
                          AND lifted_at IS NULL
                          AND (expires_at IS NULL OR expires_at > now())""",
                    (fp_hash,),
                )
                return cur.fetchone() is not None
    except Exception as exc:  # pragma: no cover
        logger.warning("fingerprint is_banned(%s) failed: %s", fp_hash[:12], exc)
        return False
