"""Map-features contribution ingest — VSProxy → private R2 + rebuild trigger.

POST /api/contribute-map-features — a client-side VSProxy pushes its FULL
combined map export (the ``MapExportDocument``: translocators, traders, rapids,
trader claims, player claims). The server is the only holder of R2 credentials:
it authenticates the contributor, pins the source to the configured game server,
drops implausible features, stores the (filtered) document verbatim as one
private object ``map-features/raw/<key_id>.json.gz``, and signals the debounced
rebuild that union-merges every source and publishes the public per-category
files.

Auth reuses the same per-user API key as the trader-type publisher: a key is
authorised when it is the admin key or carries the ``map_features_publish``
permission — so one key per contributor covers both publishers. There is no
HMAC (parity with ``/trader-claim-types/authoritative``); the server always
recomputes the public artifacts from the stored raw and never trusts them
blindly.

Wire contract (produced by the proxy's ``MapFeaturesContributor.cs``):

* ``POST``; body is JSON, **gzipped** on the wire with ``Content-Encoding: gzip``
  and ``Content-Type: application/json``. Two payload kinds, distinguished by a
  top-level ``type`` field:
    - **full** (``type`` absent or ``"full"``) — a complete ``MapExportDocument``.
      Treated as a REPLACE: a new base is written, the contributor's delta log is
      cleared, ``epoch`` is bumped and ``version`` reset to 0. (The only shape old
      clients send.)
    - **delta** (``type: "delta"``) — an append-only change set
      (``upserts`` + ``removals``) against the ``(baseEpoch, baseVersion)`` the
      client believes the server holds. Appended as one tiny object; a handshake
      mismatch answers ``409`` and the client resends a full snapshot. The server
      never parses the stored full document in the request path.
* Headers:
    - ``X-API-Key``       — the contributor key (admin or ``map_features_publish``).
    - ``X-Upstream-Host`` — the game server the proxy is in front of; must match
      the pinned host when pinning is configured.
    - ``X-Actor-Name``    — optional label for logging.
    - ``If-None-Match``   — the content hash AFTER applying; lets the server 304 an
      unchanged re-upload before it is decoded.
"""

from __future__ import annotations

import asyncio
import functools
import gzip
import io
import json
import logging
import os
import re
import subprocess
import sys
import tempfile
import zlib
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response

from ..auth import is_admin_key, verify_api_key, verify_permission
from ..config import settings
from ..core import contribution_inbox, contribution_processing, database
from ..core import map_features_merge, map_features_raw_store, map_features_rebuild

logger = logging.getLogger("uvicorn.error")
router = APIRouter(tags=["contribute-map-features"])

# backend/ dir — cwd for the short-lived ingest subprocess so ``app`` imports.
_BACKEND_DIR = Path(__file__).resolve().parents[2]

# Machine-readable result line the ingest subprocess prints on its stdout.
_INGEST_RESULT_PREFIX = "__MFINGEST__ "

_PUBLISH_PERMISSION = "map_features_publish"

# Capability flag returned by /status. Old clients ignore it; new clients use
# ``protocol >= 2`` to decide they may send append-only delta uploads instead of
# a full snapshot every time.
PROTOCOL_VERSION = 2

# Coordinate fields that may appear on a feature; any present point is bounds-checked.
_POINT_FIELDS = ("abs", "center", "min", "max")

# Caps how many requests may simultaneously hold a decoded document in RAM.
# Created lazily inside the running loop (avoids binding to the wrong loop).
_ingest_semaphore: asyncio.Semaphore | None = None


def _get_ingest_semaphore() -> asyncio.Semaphore:
    global _ingest_semaphore
    if _ingest_semaphore is None:
        _ingest_semaphore = asyncio.Semaphore(settings.MAP_FEATURES_MAX_CONCURRENT_INGEST)
    return _ingest_semaphore


def _normalize_etag(value: Optional[str]) -> str:
    """Strip an optional weak-validator prefix and surrounding quotes/whitespace
    so ``W/"abc"`` and ``abc`` compare equal to the stored hash."""
    if not value:
        return ""
    v = value.strip()
    if v.startswith("W/"):
        v = v[2:].strip()
    return v.strip('"').strip()


def _check_upstream(x_upstream_host: Optional[str]) -> None:
    pinned = (settings.MAP_FEATURES_PINNED_UPSTREAM_HOST or "").strip().lower()
    if not pinned:
        return
    got = (x_upstream_host or "").strip().lower()
    if got and got != pinned:
        raise HTTPException(
            status_code=422,
            detail=f"upstream host {got!r} is not the pinned server {pinned!r}",
        )


def _decompress_gzip_capped(raw: bytes, cap: int) -> bytes:
    """Inflate a gzip stream incrementally, aborting once output exceeds ``cap``.

    Unlike ``gzip.decompress`` this never materialises more than ~``cap`` bytes,
    so a decompression bomb (tiny body -> multi-GB output) is rejected instead of
    OOMing the process."""
    dec = zlib.decompressobj(16 + zlib.MAX_WBITS)  # 16 => gzip header
    out = bytearray()
    to_feed = raw
    try:
        while True:
            piece = dec.decompress(to_feed, 1 << 20)
            to_feed = dec.unconsumed_tail
            if piece:
                out += piece
                if len(out) > cap:
                    raise HTTPException(status_code=413, detail="contribution body too large")
            elif not to_feed:
                break
        out += dec.flush()
    except zlib.error as exc:
        raise HTTPException(status_code=400, detail=f"invalid gzip body: {exc}")
    if len(out) > cap:
        raise HTTPException(status_code=413, detail="contribution body too large")
    return bytes(out)


async def _read_compressed_body(request: Request) -> bytes:
    """Buffer the raw (still-compressed) request body in the parent, enforcing
    the size cap. Decompression + parsing happen later in the ingest subprocess
    so their large transient allocations never touch the long-lived process."""
    cap = settings.MAP_FEATURES_MAX_BODY_BYTES
    # Reject before buffering the whole body when the client declares its size.
    clen = request.headers.get("content-length")
    if clen and clen.isdigit() and int(clen) > cap:
        raise HTTPException(status_code=413, detail="contribution body too large")
    raw = await request.body()
    # Bound the compressed payload too (request.body() buffers it entirely).
    if len(raw) > cap:
        raise HTTPException(status_code=413, detail="contribution body too large")
    return raw


def _point_ok(pt: Any, cap: float) -> bool:
    if pt is None:
        return True
    if not isinstance(pt, dict):
        return False
    for k in ("x", "y", "z"):
        v = pt.get(k)
        if v is not None and (not isinstance(v, (int, float)) or abs(v) > cap):
            return False
    return True


def _plausible(feat: Any, cap: float) -> bool:
    if not isinstance(feat, dict):
        return False
    return all(_point_ok(feat.get(f), cap) for f in _POINT_FIELDS)


def _filter_document(doc: Dict[str, Any]) -> tuple[Dict[str, Any], int, int]:
    """Keep only plausible features per category; carry envelope metadata."""
    cap = settings.MAP_FEATURES_MAX_WORLD_COORD
    out: Dict[str, Any] = {}
    for meta in ("generatedUtc", "upstream", "worldSpawn"):
        if doc.get(meta) is not None:
            out[meta] = doc[meta]
    claims_date = map_features_merge.observed_date(doc.get(map_features_merge.PLAYER_CLAIMS_DATE_KEY))
    if claims_date:
        out[map_features_merge.PLAYER_CLAIMS_DATE_KEY] = claims_date
    received = accepted = 0
    for doc_key, _cat in map_features_merge.CATEGORIES:
        feats = doc.get(doc_key)
        kept: List[Dict[str, Any]] = []
        if isinstance(feats, list):
            for f in feats:
                received += 1
                if _plausible(f, cap):
                    kept.append(f)
                    accepted += 1
        out[doc_key] = kept
    return out, received, accepted


def _filter_upserts(upserts: Any) -> tuple[Dict[str, Any], int, int]:
    """Keep only plausible upserted features per category (same bounds check as a
    full document). Removals are not bounds-checked — they only carry identity."""
    cap = settings.MAP_FEATURES_MAX_WORLD_COORD
    out: Dict[str, Any] = {}
    received = accepted = 0
    if not isinstance(upserts, dict):
        return out, 0, 0
    for doc_key, _cat in map_features_merge.CATEGORIES:
        feats = upserts.get(doc_key)
        if not isinstance(feats, list):
            continue
        kept: List[Dict[str, Any]] = []
        for f in feats:
            received += 1
            if _plausible(f, cap):
                kept.append(f)
                accepted += 1
        if kept:
            out[doc_key] = kept
    return out, received, accepted


def _sanitize_removals(removals: Any) -> tuple[Dict[str, Any], int]:
    """Pass through removal entries per category, keeping only well-formed ones.

    Feature categories carry identity objects (``{abs}`` / ``{entityId}`` /
    ``{center}``); ``playerClaims`` carries bare ``playerUid`` strings (or
    identity objects). Returns ``(removals, count)``."""
    out: Dict[str, Any] = {}
    count = 0
    if not isinstance(removals, dict):
        return out, 0
    for doc_key, _cat in map_features_merge.CATEGORIES:
        feats = removals.get(doc_key)
        if not isinstance(feats, list):
            continue
        kept: List[Any] = []
        for f in feats:
            if doc_key == "playerClaims":
                if isinstance(f, str) and f:
                    kept.append(f)
                elif isinstance(f, dict) and f.get("playerUid"):
                    kept.append(f)
            elif isinstance(f, dict):
                kept.append(f)
        if kept:
            out[doc_key] = kept
            count += len(kept)
    return out, count


@router.post("/contribute-map-features")
async def receive_map_features(
    request: Request,
    x_api_key: str = Depends(verify_api_key),
    x_upstream_host: Optional[str] = Header(default=None, alias="X-Upstream-Host"),
    x_actor_name: Optional[str] = Header(default=None, alias="X-Actor-Name"),
    content_encoding: Optional[str] = Header(default=None, alias="Content-Encoding"),
    if_none_match: Optional[str] = Header(default=None, alias="If-None-Match"),
) -> Any:
    """Ingest one contributor's full combined map export; trigger a rebuild."""
    if not (is_admin_key(x_api_key) or verify_permission(x_api_key, _PUBLISH_PERMISSION)):
        raise HTTPException(
            status_code=403, detail="This API key cannot publish map features."
        )
    row = database.get_api_key(x_api_key)
    if not row or row.get("revoked"):
        raise HTTPException(status_code=401, detail="invalid API key")

    _check_upstream(x_upstream_host)

    key_id = str(row["id"])
    client_hash = _normalize_etag(if_none_match)
    # Fast path: the proxy re-uploads its full export ~1/min even when nothing
    # changed. If the contributor's declared content hash matches what we last
    # stored for this key, skip the whole decode/parse/re-encode — the body is
    # never read, so the big transient allocations never happen.
    if client_hash:
        prev = database.get_map_features_contrib_state(key_id)
        if prev and prev.get("hash") == client_hash:
            logger.debug(
                "[map-features-ingest] key=%s unchanged (304) hash=%s",
                key_id,
                client_hash[:12],
            )
            return Response(status_code=304)

    # Serialise the memory-heavy decode/parse/re-encode so concurrent uploads
    # can't stack multiple decompressed documents in RAM at once.
    async with _get_ingest_semaphore():
        raw = await _read_compressed_body(request)
        loop = asyncio.get_running_loop()
        try:
            if not contribution_processing.is_processor():
                # Not the processing instance: small bodies are handled as usual,
                # a big full snapshot only goes to the inbox (never parsed here).
                actor_hint = x_actor_name or row.get("name") or ""
                result = await loop.run_in_executor(
                    None,
                    functools.partial(
                        _ingest_light, raw, content_encoding, key_id, client_hash, actor_hint
                    ),
                )
            elif settings.MAP_FEATURES_INGEST_SUBPROCESS:
                try:
                    result = await loop.run_in_executor(
                        None,
                        functools.partial(
                            _run_ingest_child, raw, content_encoding, key_id, client_hash
                        ),
                    )
                except _IngestSubprocessError as exc:
                    logger.warning(
                        "[map-features-ingest] subprocess failed (%s) — running in-process.",
                        exc,
                    )
                    result = await loop.run_in_executor(
                        None,
                        functools.partial(
                            _process_ingest_body, raw, content_encoding, key_id, client_hash
                        ),
                    )
            else:
                result = await loop.run_in_executor(
                    None,
                    functools.partial(
                        _process_ingest_body, raw, content_encoding, key_id, client_hash
                    ),
                )
        finally:
            del raw  # release the compressed body before returning

    actor = x_actor_name or row.get("name") or None
    # Don't audit the upload itself — the proxy re-uploads ~1/min so almost every
    # one changes nothing. Instead remember this contributor so a later *published*
    # change can be attributed to it (see map_features_rebuild).
    map_features_rebuild.note_contributor(key_id, actor)
    # Signal the debounced rebuild from the event-loop thread (the ingest itself
    # may have run in a subprocess, whose request_rebuild() can't reach this loop).
    map_features_rebuild.request_rebuild()
    # Hand any freed parse buffers back to the OS (glibc keeps them in-arena).
    # When the ingest ran in a subprocess the parent never allocated them.
    map_features_rebuild._malloc_trim()
    logger.info(
        "[map-features-ingest] key=%s actor=%s %s rss=%.0fMB",
        key_id,
        actor or "-",
        result.pop("_log", ""),
        map_features_rebuild._rss_mb(),
    )
    return result


class _IngestSubprocessError(RuntimeError):
    """The ingest subprocess failed for an infrastructure reason (couldn't spawn,
    crashed, or produced no result) — distinct from an HTTPException, which is a
    legitimate 4xx the client must see. The former triggers the in-process
    fallback; the latter propagates unchanged."""


def _process_ingest_body(
    raw: bytes, content_encoding: Optional[str], key_id: str, client_hash: str
) -> Dict[str, Any]:
    """Decompress + parse + validate + store one contribution. Runs in the ingest
    subprocess (or in-process on fallback). Raises HTTPException on a bad body so
    the caller answers the right 4xx. Does NOT trigger the rebuild — the parent
    event loop does that after a successful ingest."""
    cap = settings.MAP_FEATURES_MAX_BODY_BYTES
    if content_encoding and "gzip" in content_encoding.lower():
        raw = _decompress_gzip_capped(raw, cap)
    try:
        payload = json.loads(raw.decode("utf-8", errors="replace"))
    except (json.JSONDecodeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"invalid JSON body: {exc}")
    if not isinstance(payload, dict):
        raise HTTPException(status_code=422, detail="body must be a JSON object")

    now_iso = datetime.now(timezone.utc).isoformat()
    is_delta = payload.get("type") == "delta"
    if is_delta:
        result = _ingest_delta(key_id, payload, client_hash, now_iso)
    else:
        result = _ingest_full(key_id, payload, client_hash, now_iso)
    del payload, raw  # release the largest allocations before returning
    return result


def _run_ingest_child(
    raw: bytes,
    content_encoding: Optional[str],
    key_id: str,
    client_hash: str,
    mode: str = "ingest",
) -> Dict[str, Any]:
    """Process one contribution in a short-lived subprocess so the heavy parse/
    filter/re-encode heap — and the arena fragmentation it leaves behind — is
    fully reclaimed by the OS on exit. The compressed body is handed over via a
    temp file (it can be several MB). Returns the ingest result dict; re-raises a
    client-facing HTTPException, or :class:`_IngestSubprocessError` on infra
    failure (so the caller can fall back to in-process). ``mode="promote"`` runs
    :func:`_promote_body` (storing a queued inbox snapshot) instead."""
    tmp = tempfile.NamedTemporaryFile(prefix="mf-ingest-", suffix=".bin", delete=False)
    try:
        tmp.write(raw)
        tmp.close()
        env = dict(os.environ)
        env["MAP_FEATURES_INGEST_RUN_CHILD"] = "1"
        env["MAP_FEATURES_INGEST_MODE"] = mode
        env["MAP_FEATURES_INGEST_BODY_PATH"] = tmp.name
        env["MAP_FEATURES_INGEST_CONTENT_ENCODING"] = content_encoding or ""
        env["MAP_FEATURES_INGEST_KEY_ID"] = key_id
        env["MAP_FEATURES_INGEST_CLIENT_HASH"] = client_hash or ""
        try:
            proc = subprocess.run(
                [sys.executable, "-m", "app.routes.map_features_ingest_child"],
                cwd=str(_BACKEND_DIR),
                env=env,
                capture_output=True,
                text=True,
                timeout=max(60, settings.MAP_FEATURES_REBUILD_MAX_INTERVAL_SECONDS),
            )
        except (OSError, subprocess.SubprocessError) as exc:
            raise _IngestSubprocessError(f"could not run ingest subprocess: {exc}")
    finally:
        try:
            os.unlink(tmp.name)
        except OSError:
            pass

    result_obj: Optional[Dict[str, Any]] = None
    for stream in (proc.stdout, proc.stderr):
        for line in (stream or "").splitlines():
            line = line.rstrip()
            if line.startswith(_INGEST_RESULT_PREFIX):
                try:
                    result_obj = json.loads(line[len(_INGEST_RESULT_PREFIX):])
                except (json.JSONDecodeError, ValueError):
                    result_obj = None
            elif line:
                logger.info("%s", line)

    if result_obj is None:
        if proc.returncode != 0:
            raise _IngestSubprocessError(
                f"ingest subprocess exit {proc.returncode}: "
                f"{(proc.stderr or '').strip()[-300:]}"
            )
        raise _IngestSubprocessError("ingest subprocess produced no result line")
    if not result_obj.get("ok"):
        raise HTTPException(
            status_code=int(result_obj.get("status") or 400),
            detail=result_obj.get("detail") or "ingest failed",
        )
    return result_obj.get("result") or {}


def _as_int(v: Any) -> Optional[int]:
    return v if isinstance(v, int) and not isinstance(v, bool) else None


# --------------------------------------------------------------------------- #
# Non-processing instances: inbox for big full snapshots
# --------------------------------------------------------------------------- #
_DELTA_HEAD_RE = re.compile(rb'^\s*(?:\xef\xbb\xbf)?\{\s*"type"\s*:\s*"delta"')
_INBOX_SUFFIX = ".json.gz"
# An inbox object no state row points at is an in-flight upload for this long,
# then an orphan from a failed request.
_ORPHAN_AGE_SECONDS = 600


def _inbox_prefix() -> str:
    return contribution_inbox.map_features_prefix()


def _body_head(raw: bytes, gzipped: bool, n: int = 256) -> bytes:
    if not gzipped:
        return raw[:n]
    try:
        return zlib.decompressobj(16 + zlib.MAX_WBITS).decompress(raw, n)
    except zlib.error:
        return b""


def _ingest_light(
    raw: bytes,
    content_encoding: Optional[str],
    key_id: str,
    client_hash: str,
    actor: str = "",
) -> Dict[str, Any]:
    """Ingest on an instance that is not the contribution processor. Bodies up
    to ``CONTRIBUTION_LIGHT_MAX_BODY_BYTES`` (uncompressed) are cheap and handled
    normally. A bigger full snapshot is only gzip-checked and stored in the
    inbox; a bigger delta answers 409 so the client sends a full snapshot."""
    gzipped = bool(content_encoding and "gzip" in content_encoding.lower())
    try:
        size = (
            contribution_inbox.check_gzip_stream(raw, settings.MAP_FEATURES_MAX_BODY_BYTES)
            if gzipped
            else len(raw)
        )
    except contribution_inbox.InboxBodyError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)
    if size <= settings.CONTRIBUTION_LIGHT_MAX_BODY_BYTES:
        return _process_ingest_body(raw, content_encoding, key_id, client_hash)
    if _DELTA_HEAD_RE.match(_body_head(raw, gzipped)):
        raise HTTPException(
            status_code=409, detail="delta too large for this server — send a full snapshot"
        )
    gz = raw if gzipped else contribution_inbox.gzip_bytes(raw)
    return _queue_full(key_id, gz, client_hash, actor)


def _queue_full(key_id: str, gz: bytes, client_hash: str, actor: str = "") -> Dict[str, Any]:
    """Store a full snapshot in the inbox and start the new epoch now, so the
    client's deltas apply on top of it. The processor stores it as the base
    later (see :func:`promote_inbox`)."""
    inbox_key = f"{_inbox_prefix()}/{key_id}/{contribution_inbox.new_object_name(_INBOX_SUFFIX)}"
    contribution_inbox.put(inbox_key, gz, {"actor": actor.encode("ascii", "ignore").decode()[:200]})
    # Same order as a direct full upload: data first, then the old deltas, then
    # the state (so a crash never leaves a stored hash without its data).
    now_iso = datetime.now(timezone.utc).isoformat()
    with database.map_features_contrib_lock(key_id):
        map_features_raw_store.delete_deltas(key_id)
        epoch = database.replace_map_features_contrib_state(
            key_id, client_hash or None, now_iso, pending_inbox_key=inbox_key
        )
    return {
        "status": "queued",
        "type": "full",
        "protocol": PROTOCOL_VERSION,
        "epoch": epoch,
        "version": 0,
        "_log": f"full queued for the processor bytes={len(gz)} epoch={epoch}",
    }


def _promote_body(gz: bytes, key_id: str) -> Dict[str, Any]:
    """Filter a queued full snapshot and store it as the contributor's base.
    ``accepted == 0`` means nothing usable was stored. Raises HTTPException for
    an unreadable body."""
    raw = _decompress_gzip_capped(gz, settings.MAP_FEATURES_MAX_BODY_BYTES)
    try:
        doc = json.loads(raw.decode("utf-8", errors="replace"))
    except (json.JSONDecodeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"invalid JSON body: {exc}")
    del raw
    if not isinstance(doc, dict):
        raise HTTPException(status_code=422, detail="body must be a JSON object")
    filtered, received, accepted = _filter_document(doc)
    del doc
    if accepted:
        buf = io.BytesIO()
        with gzip.GzipFile(fileobj=buf, mode="wb", mtime=0) as out:
            out.write(json.dumps(filtered, separators=(",", ":")).encode("utf-8"))
        map_features_raw_store.put_raw(key_id, buf.getvalue())
    return {"received": received, "accepted": accepted}


def _promote_key(key_id: str, inbox_key: str) -> "tuple[Dict[str, Any], Optional[str]]":
    """Store one queued snapshot; returns ``(result, actor)``."""
    obj = contribution_inbox.get(inbox_key)
    if obj is None:
        raise HTTPException(status_code=404, detail="queued snapshot disappeared")
    actor = (obj.get("metadata") or {}).get("actor") or None
    if settings.MAP_FEATURES_INGEST_SUBPROCESS:
        try:
            return _run_ingest_child(obj["body"], "gzip", key_id, "", mode="promote"), actor
        except _IngestSubprocessError as exc:
            logger.warning("[map-features-ingest] promote subprocess failed (%s) — in-process.", exc)
    return _promote_body(obj["body"], key_id), actor


def promote_inbox() -> int:
    """Processor side: store every contributor's pending full snapshot as its
    base (only the one ``pendingInboxKey`` points at) and delete inbox objects
    nothing points at once they are old enough not to be in flight. Returns the
    number of snapshots stored. Transient errors are logged and the snapshot is
    retried on the next rebuild."""
    prefix = _inbox_prefix() + "/"
    by_key: Dict[str, List[Dict[str, Any]]] = {}
    for obj in contribution_inbox.list_objects(prefix):
        rel = obj["key"][len(prefix):]
        if "/" in rel and rel.endswith(_INBOX_SUFFIX):
            by_key.setdefault(rel.split("/", 1)[0], []).append(obj)
    pending_by_key = database.list_map_features_pending_inbox()

    promoted = 0
    now = datetime.now(timezone.utc)
    for key_id in sorted(set(by_key) | set(pending_by_key)):
        objs = by_key.get(key_id, [])
        pending = pending_by_key.get(key_id)
        to_delete = [
            o["key"]
            for o in objs
            if o["key"] != pending
            and hasattr(o.get("last_modified"), "timestamp")
            and (now - o["last_modified"]).total_seconds() > _ORPHAN_AGE_SECONDS
        ]
        if pending and any(o["key"] == pending for o in objs):
            if _promote_pending(key_id, pending):
                promoted += 1
        elif pending and not contribution_inbox.exists(pending):
            logger.warning(
                "[map-features-ingest] key=%s pending snapshot %s is missing; forcing a resync",
                key_id,
                pending,
            )
            database.reject_map_features_pending_inbox(key_id, pending)
        contribution_inbox.delete(to_delete)
    return promoted


def _promote_pending(key_id: str, pending: str) -> bool:
    """Store ``pending`` as the base while holding the contributor's lock, so a
    full snapshot stored directly in the meantime can't be overwritten by it.
    True when it was stored."""
    with database.map_features_contrib_lock(key_id):
        state = database.get_map_features_contrib_state(key_id) or {}
        if state.get("pendingInboxKey") != pending:
            return False  # superseded; the stale object ages out of the inbox
        actor = None
        try:
            result, actor = _promote_key(key_id, pending)
        except HTTPException as exc:
            result = {"accepted": 0, "error": exc.detail}
        except Exception as exc:  # noqa: BLE001 — retried next rebuild
            logger.warning("[map-features-ingest] could not store queued %s: %s", pending, exc)
            return False
        if result.get("accepted"):
            database.clear_map_features_pending_inbox(key_id, pending)
            map_features_rebuild.note_contributor(key_id, actor)
            logger.info(
                "[map-features-ingest] key=%s stored queued full snapshot accepted=%s",
                key_id,
                result.get("accepted"),
            )
        else:
            # Nothing usable: keep the old base and make the client resync.
            database.reject_map_features_pending_inbox(key_id, pending)
            logger.warning(
                "[map-features-ingest] key=%s queued snapshot rejected (%s)",
                key_id,
                result.get("error") or "no plausible features",
            )
    contribution_inbox.delete([pending])
    return bool(result.get("accepted"))


def _str_or_none(v: Any) -> Optional[str]:
    return v if isinstance(v, str) and v else None


def _ingest_full(
    key_id: str, doc: Dict[str, Any], client_hash: str, now_iso: str
) -> Dict[str, Any]:
    """Store a full combined export as the contributor's new base — a REPLACE:
    drop any existing delta stream, bump ``epoch`` and reset ``version`` to 0."""
    filtered, received, accepted = _filter_document(doc)
    if accepted == 0:
        raise HTTPException(status_code=422, detail="no plausible features in contribution")

    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode="wb", mtime=0) as gz:
        gz.write(json.dumps(filtered, separators=(",", ":")).encode("utf-8"))
    gz_bytes = buf.getvalue()

    result_hash = client_hash or _str_or_none(doc.get("resultHash"))
    # Locked so a queued snapshot being promoted can't overwrite this base.
    with database.map_features_contrib_lock(key_id):
        map_features_raw_store.put_raw(key_id, gz_bytes)
        map_features_raw_store.delete_deltas(key_id)
        epoch = database.replace_map_features_contrib_state(key_id, result_hash, now_iso)

    counts = {c: len(filtered.get(k, [])) for k, c in map_features_merge.CATEGORIES}
    return {
        "status": "ok",
        "type": "full",
        "received": received,
        "accepted": accepted,
        "rejected": received - accepted,
        "counts": counts,
        "protocol": PROTOCOL_VERSION,
        "epoch": epoch,
        "version": 0,
        "_log": f"full received={received} accepted={accepted} bytes={len(gz_bytes)} epoch={epoch}",
    }


def _ingest_delta(
    key_id: str, payload: Dict[str, Any], client_hash: str, now_iso: str
) -> Dict[str, Any]:
    """Append one delta object on top of the contributor's base, guarded by the
    ``(epoch, version)`` handshake. A mismatch (or no base yet) answers 409 so the
    client resends a full snapshot."""
    state = database.get_map_features_contrib_state(key_id)
    base_epoch = _as_int(payload.get("baseEpoch"))
    base_version = _as_int(payload.get("baseVersion"))
    if (
        state is None
        or base_epoch is None
        or base_version is None
        or base_epoch != state.get("epoch")
        or base_version != state.get("version")
    ):
        raise HTTPException(
            status_code=409, detail="resync required — send a full snapshot"
        )
    epoch = int(state.get("epoch") or 0)

    upserts, up_received, up_accepted = _filter_upserts(payload.get("upserts"))
    removals, rem_count = _sanitize_removals(payload.get("removals"))
    claims_date = map_features_merge.observed_date(
        payload.get(map_features_merge.PLAYER_CLAIMS_DATE_KEY)
    )
    # A date-only delta is valid: the contributor re-confirmed an unchanged claim set.
    if up_accepted == 0 and rem_count == 0 and not claims_date:
        raise HTTPException(status_code=422, detail="delta carries no changes")

    result_hash = _str_or_none(payload.get("resultHash")) or client_hash
    delta_obj: Dict[str, Any] = {"type": "delta"}
    for meta in ("generatedUtc", "upstream", "worldSpawn"):
        if payload.get(meta) is not None:
            delta_obj[meta] = payload[meta]
    if claims_date:
        delta_obj[map_features_merge.PLAYER_CLAIMS_DATE_KEY] = claims_date
    if result_hash:
        delta_obj["resultHash"] = result_hash
    delta_obj["upserts"] = upserts
    delta_obj["removals"] = removals

    new_version = base_version + 1
    # Crash-safe order: write the delta object FIRST, then commit the version with
    # an optimistic update. If the commit loses the race the object is orphaned
    # (seq > committed version) and reconstruction ignores it.
    map_features_raw_store.put_delta(key_id, new_version, delta_obj)
    committed = database.bump_map_features_contrib_version(
        key_id, base_version, new_version, result_hash, now_iso, epoch
    )
    if not committed:
        raise HTTPException(
            status_code=409, detail="resync required — send a full snapshot"
        )

    return {
        "status": "ok",
        "type": "delta",
        "upserts": up_accepted,
        "removals": rem_count,
        "rejected": up_received - up_accepted,
        "protocol": PROTOCOL_VERSION,
        "epoch": epoch,
        "version": new_version,
        "_log": f"delta upserts={up_accepted} removals={rem_count} v={epoch}.{new_version}",
    }


@router.get("/contribute-map-features/status")
async def map_features_status(
    x_api_key: str = Depends(verify_api_key),
) -> Dict[str, Any]:
    """Report the last contribution this key successfully stored.

    A client preflights this before (re)building its export: when ``lastHash``
    already equals the client's current content hash, nothing changed and the
    upload is skipped entirely. ``lastReceivedUtc`` is the UTC time that stored
    content was last accepted (unchanged re-uploads 304 and do not advance it).

    ``protocol`` is the delta-upload capability flag (>= 2 means the server
    accepts append-only delta payloads); ``epoch``/``version`` are the handshake
    cursor a client sends its next delta against."""
    if not (is_admin_key(x_api_key) or verify_permission(x_api_key, _PUBLISH_PERMISSION)):
        raise HTTPException(
            status_code=403, detail="This API key cannot publish map features."
        )
    row = database.get_api_key(x_api_key)
    if not row or row.get("revoked"):
        raise HTTPException(status_code=401, detail="invalid API key")
    state = database.get_map_features_contrib_state(str(row["id"])) or {}
    return {
        "lastReceivedUtc": state.get("receivedUtc"),
        "lastHash": state.get("hash"),
        "protocol": PROTOCOL_VERSION,
        "epoch": int(state.get("epoch") or 0),
        "version": int(state.get("version") or 0),
    }
