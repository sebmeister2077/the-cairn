"""Auction contribution ingest — VSProxy → private R2 + rebuild trigger.

POST /api/contribute-auction-events — a client-side VSProxy pushes its FULL
cumulative ``auction-events.jsonl`` (one collapsed record per AuctionId). The
server is the only holder of R2 credentials: it authenticates the contributor,
pins the source to the configured game server, drops implausible records, stores
the (filtered) file verbatim as one private object ``auction/raw/<key_id>.jsonl.gz``,
and signals the debounced rebuild that recomputes + publishes the public data.

Wire contract (produced by the proxy's ``AuctionContributor.cs``):

* ``POST``; body is the UTF-8 JSONL contribution, **gzipped** on the wire with
  ``Content-Encoding: gzip`` and ``Content-Type: application/x-ndjson``.
* Headers:
    - ``X-API-Key``    — identifies the contributor key (must be an enabled,
      non-revoked auction contributor).
    - ``X-Timestamp``  — unix seconds; rejected if too far from server time.
    - ``X-Signature``  — ``sha256=<hex>`` = HMAC-SHA256(key's secret,
      ``f"{ts}." + rawJsonl``) over the **uncompressed** bytes. The secret is
      per-key and secret; a public value (upstream host / server id) is NEVER
      used as the key.
    - ``X-Snapshot-Id`` — opaque nonce; replays within the skew window are
      rejected.
    - ``X-Upstream-Host`` — the game server the proxy is in front of; must match
      the pinned host when pinning is configured.
    - ``X-Server-Fingerprint`` — optional JSON describing the observed server
      (stored for audit).
"""

from __future__ import annotations

import base64
import gzip
import io
import json
import logging
from collections import defaultdict
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from ..auth import is_admin_key, verify_api_key, verify_permission
from ..config import settings
from ..core import auction_raw_store, contribution_inbox, contribution_processing, database
from ..core import auction_rebuild

logger = logging.getLogger("uvicorn.error")
router = APIRouter(tags=["contribute-auction-events"])

_VALID_STATES = {"", "Active", "Sold", "SoldRetrieved", "Expired"}
_PUBLISH_PERMISSION = "map_features_publish"
_INBOX_SUFFIX = ".jsonl.gz"


def _inbox_prefix() -> str:
    return f"{contribution_inbox.auction_prefix()}/vsproxy"


def _may_contribute(x_api_key: str, row: Dict[str, Any]) -> bool:
    return bool(
        is_admin_key(x_api_key)
        or verify_permission(x_api_key, _PUBLISH_PERMISSION)
        or row.get("auction_contributor")
    )


def _resolve_contributor(x_api_key: str) -> Dict[str, Any]:
    row = database.get_api_key(x_api_key)
    if not row or row.get("revoked"):
        raise HTTPException(status_code=401, detail="invalid API key")
    if not _may_contribute(x_api_key, row):
        raise HTTPException(status_code=403, detail="key cannot contribute auctions")
    return row


def _check_upstream(x_upstream_host: Optional[str]) -> None:
    pinned = (settings.AUCTION_PINNED_UPSTREAM_HOST or "").strip().lower()
    if not pinned:
        return
    got = (x_upstream_host or "").strip().lower()
    if got and got != pinned:
        raise HTTPException(
            status_code=422,
            detail=f"upstream host {got!r} is not the pinned server {pinned!r}",
        )


async def _read_body(request: Request, content_encoding: Optional[str]) -> bytes:
    raw = await request.body()
    if content_encoding and "gzip" in content_encoding.lower():
        try:
            raw = gzip.decompress(raw)
        except (OSError, EOFError, gzip.BadGzipFile) as exc:
            raise HTTPException(status_code=400, detail=f"invalid gzip body: {exc}")
    if len(raw) > settings.AUCTION_WEBHOOK_MAX_BODY_BYTES:
        raise HTTPException(status_code=413, detail="contribution body too large")
    return raw


def _plausible(rec: Dict[str, Any]) -> bool:
    """Cheap sanity gate anchored to the pinned world; drops obvious garbage."""
    if not isinstance(rec, dict) or not isinstance(rec.get("AuctionId"), int):
        return False
    if rec.get("State") not in _VALID_STATES:
        return False
    price = rec.get("Price")
    if price is not None and (not isinstance(price, (int, float)) or price < 0):
        return False
    cap = settings.AUCTION_MAX_WORLD_COORD
    for k in ("SrcX", "SrcZ", "DstX", "DstZ"):
        v = rec.get(k)
        if v is not None and (not isinstance(v, (int, float)) or abs(v) > cap):
            return False
    item = rec.get("Item")
    if item is not None:
        if not isinstance(item, dict):
            return False
        ss = item.get("StackSize")
        if ss is not None and (not isinstance(ss, (int, float)) or ss < 0):
            return False
    return True


@router.post("/contribute-auction-events")
async def receive_auction_events(
    request: Request,
    x_api_key: str = Depends(verify_api_key),
    x_upstream_host: Optional[str] = Header(default=None, alias="X-Upstream-Host"),
    x_server_fingerprint: Optional[str] = Header(
        default=None, alias="X-Server-Fingerprint"
    ),
    content_encoding: Optional[str] = Header(default=None, alias="Content-Encoding"),
) -> Dict[str, Any]:
    """Ingest one contributor's full auction-events file; trigger a rebuild.

    On an instance that is not the contribution processor the body is only
    checked and stored in the inbox; the processor filters + stores it later."""
    row = _resolve_contributor(x_api_key)
    _check_upstream(x_upstream_host)
    if not contribution_processing.is_processor():
        try:
            raw = await contribution_inbox.read_body(request, settings.AUCTION_WEBHOOK_MAX_BODY_BYTES)
        except contribution_inbox.InboxBodyError as exc:
            raise HTTPException(status_code=exc.status, detail=exc.detail)
        result = await run_in_threadpool(
            _queue_contribution, row, raw, content_encoding, x_upstream_host, x_server_fingerprint
        )
        await run_in_threadpool(
            contribution_processing.enqueue, contribution_processing.JOB_AUCTION_INBOX
        )
        return result

    raw_jsonl = await _read_body(request, content_encoding)
    result = _store_contribution(
        row, raw_jsonl, x_upstream_host, _parse_fingerprint(x_server_fingerprint, x_upstream_host)
    )
    auction_rebuild.request_rebuild()
    return result


def _parse_fingerprint(header: Optional[str], upstream_host: Optional[str]) -> Optional[dict]:
    fingerprint: Optional[dict] = None
    if header:
        try:
            fingerprint = json.loads(header)
        except (json.JSONDecodeError, ValueError):
            fingerprint = {"raw": header[:256]}
    if upstream_host:
        fingerprint = {**(fingerprint or {}), "upstreamHost": upstream_host}
    return fingerprint


def _store_contribution(
    row: Dict[str, Any],
    raw_jsonl: bytes,
    x_upstream_host: Optional[str],
    fingerprint: Optional[dict],
) -> Dict[str, Any]:
    """Filter one contribution and store it as the contributor's raw object.
    Raises 422 when nothing plausible is left. Does not request the rebuild."""
    received = 0
    accepted: List[Dict[str, Any]] = []
    for line in raw_jsonl.decode("utf-8", errors="replace").splitlines():
        line = line.strip()
        if not line:
            continue
        received += 1
        try:
            rec = json.loads(line)
        except (json.JSONDecodeError, ValueError):
            continue
        if _plausible(rec):
            accepted.append(rec)

    if not accepted:
        raise HTTPException(status_code=422, detail="no plausible records in contribution")

    # Store the filtered contribution as one gzipped private object.
    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode="wb", mtime=0) as gz:
        for rec in accepted:
            gz.write((json.dumps(rec, separators=(",", ":")) + "\n").encode("utf-8"))
    gz_bytes = buf.getvalue()

    key_id = str(row["id"])
    auction_raw_store.put_raw(key_id, gz_bytes)
    try:
        database.update_auction_source_stats(
            key_id,
            id_count=len(accepted),
            size_bytes=len(gz_bytes),
            fingerprint=fingerprint,
        )
    except Exception as exc:  # noqa: BLE001 — telemetry must not fail ingest
        logger.warning("[auction-ingest] stat update failed (non-fatal): %s", exc)

    try:
        database.insert_auction_audit(
            action="contribute",
            actor_api_key_id=key_id,
            actor_display_name=row.get("auction_label") or row.get("name") or None,
            source_id=key_id,
            upstream_host=x_upstream_host,
            received=received,
            accepted=len(accepted),
        )
    except Exception as exc:  # noqa: BLE001 — audit must not fail ingest
        logger.warning("[auction-ingest] audit write failed (non-fatal): %s", exc)
    logger.info(
        "[auction-ingest] key=%s label=%s received=%d accepted=%d rejected=%d bytes=%d",
        key_id,
        row.get("auction_label") or row.get("name") or "-",
        received,
        len(accepted),
        received - len(accepted),
        len(gz_bytes),
    )
    return {
        "status": "ok",
        "received": received,
        "accepted": len(accepted),
        "rejected": received - len(accepted),
        "id_count": len(accepted),
    }


# --------------------------------------------------------------------------- #
# Inbox (instances that don't process contributions)
# --------------------------------------------------------------------------- #
def _b64(value: Optional[str], limit: int = 1500) -> str:
    if not value:
        return ""
    return base64.urlsafe_b64encode(value.encode("utf-8")).decode("ascii")[:limit]


def _unb64(value: Optional[str]) -> Optional[str]:
    if not value:
        return None
    try:
        return base64.urlsafe_b64decode(value.encode("ascii") + b"==").decode("utf-8")
    except (ValueError, UnicodeDecodeError):
        return None


def _queue_contribution(
    row: Dict[str, Any],
    raw: bytes,
    content_encoding: Optional[str],
    x_upstream_host: Optional[str],
    x_server_fingerprint: Optional[str],
) -> Dict[str, Any]:
    """Check the gzip stream (without inflating it into memory) and store the
    body unchanged in the inbox for the processing instance."""
    try:
        gz = contribution_inbox.prepare_body(
            raw, content_encoding, settings.AUCTION_WEBHOOK_MAX_BODY_BYTES
        )
    except contribution_inbox.InboxBodyError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)
    key_id = str(row["id"])
    key = f"{_inbox_prefix()}/{key_id}/{contribution_inbox.new_object_name(_INBOX_SUFFIX)}"
    contribution_inbox.put(
        key,
        gz,
        {"upstream-host": _b64(x_upstream_host, 300), "fingerprint": _b64(x_server_fingerprint)},
    )
    logger.info(
        "[auction-ingest] key=%s queued %d bytes for the processing instance", key_id, len(gz)
    )
    return {"status": "queued", "queued": True, "bytes": len(gz)}


def promote_inbox() -> List[str]:
    """Processor side: store the newest queued contribution of every key (each
    one is the contributor's full cumulative file, so older ones are dropped).
    Returns the datasets that changed. Raises when a contribution could not be
    stored for a retryable reason (it stays in the inbox)."""
    by_key: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    prefix = _inbox_prefix() + "/"
    for obj in contribution_inbox.list_objects(prefix):
        rel = obj["key"][len(prefix):]
        if "/" in rel and rel.endswith(_INBOX_SUFFIX):
            by_key[rel.split("/", 1)[0]].append(obj)

    changed = False
    failures: List[str] = []
    for key_id, objs in by_key.items():
        newest = max(objs, key=contribution_inbox.arrival_order)["key"]
        try:
            stored = _promote_one(key_id, newest)
        except Exception as exc:  # noqa: BLE001 — keep it for the next drain
            logger.warning("[auction-ingest] could not store queued %s: %s", newest, exc)
            failures.append(f"{key_id}: {exc}")
            continue
        contribution_inbox.delete([o["key"] for o in objs])
        changed = changed or stored
    datasets = [auction_rebuild.PRIMARY_DATASET] if changed else []
    if failures:
        raise contribution_processing.PartialDrainError("; ".join(failures), datasets)
    return datasets


def _promote_one(key_id: str, inbox_key: str) -> bool:
    """Store one queued contribution. False when it was dropped (revoked key,
    bad body, nothing plausible); exceptions mean "retry later"."""
    row = database.get_api_key_by_id(key_id)
    if not row or row.get("revoked") or not _may_contribute(row.get("key") or "", row):
        logger.info("[auction-ingest] dropping queued contribution of revoked key %s", key_id)
        return False
    obj = contribution_inbox.get(inbox_key)
    if obj is None:
        return False
    try:
        raw_jsonl = contribution_inbox.inflate(obj["body"], settings.AUCTION_WEBHOOK_MAX_BODY_BYTES)
    except contribution_inbox.InboxBodyError as exc:
        logger.warning("[auction-ingest] dropping queued %s: %s", inbox_key, exc.detail)
        return False
    meta = obj.get("metadata") or {}
    upstream = _unb64(meta.get("upstream-host"))
    fingerprint = _parse_fingerprint(_unb64(meta.get("fingerprint")), upstream)
    try:
        _store_contribution(row, raw_jsonl, upstream, fingerprint)
    except HTTPException as exc:
        logger.warning("[auction-ingest] dropping queued %s: %s", inbox_key, exc.detail)
        return False
    return True
