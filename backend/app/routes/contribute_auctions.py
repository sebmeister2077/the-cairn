"""VsAuctionExport webhook receiver.

POST /api/contribute-auctions — ingest a full auction-house snapshot pushed
by the server-side `VsAuctionExport` mod (see
``repos\\VsAuctionExport``).

Wire contract (produced by the mod's ``Net/WebhookClient.cs``):

* Method ``POST``; body is the UTF-8 JSON :class:`SnapshotEnvelope`
  **gzipped** on the wire with ``Content-Encoding: gzip`` and
  ``Content-Type: application/json; charset=utf-8``.
* Headers:
    - ``X-Snapshot-Id``  — opaque id of this snapshot (also inside the body).
    - HMAC mode (default): ``X-Timestamp`` (unix seconds) +
      ``X-Signature: sha256=<hex>`` where the signature is
      ``HMAC-SHA256(secret, f"{timestamp}." + rawJson)`` computed over the
      **uncompressed** JSON bytes.
    - Bearer mode: ``Authorization: Bearer <token>``.
    - None mode: no auth headers (allowed only when the receiver has no
      secret/token configured and ``AUCTION_WEBHOOK_REQUIRE_AUTH`` is off).

The accepted auctions are converted to the shared record schema and lattice-merged
into one private object per server (``auction/raw/mod-<serverId>.jsonl.gz``); the
envelope's ``serverId`` + ``serverName`` are kept in ``auction/servers/mod-<serverId>.json``.
Each server is an independent economy: its uploads are rebuilt and published on
their own at ``auction/servers/<serverId>/``. Only the pinned server
(``AUCTION_PRIMARY_SERVER_ID``) joins the primary dataset at ``auction/``, merged
with the VSProxy contributions (which post JSONL to
``/api/contribute-auction-events`` with a per-key ``X-API-Key`` instead of HMAC).

Unlike a VSProxy contribution (a cumulative file that may simply overwrite its
object), a mod snapshot only holds what is currently in the game server's auction
dictionary plus auctions settled since the last delivered snapshot — vanilla
deletes fully-settled auctions. By default (``?mode=append``) each snapshot is
therefore MERGED into the stored object (``auction_merge.merge_events``) so
history accumulates instead of being replaced. ``?mode=full`` replaces the stored
object with the snapshot (for re-uploading a complete history). The query string
is not covered by the HMAC signature.
"""

from __future__ import annotations

import gzip
import hashlib
import hmac
import io
import json
import logging
import time
from datetime import datetime, timezone
from typing import Any, List, Optional

from fastapi import APIRouter, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from ..config import settings
from ..core import auction_merge, auction_raw_store, auction_rebuild
from ..core import contribution_inbox, contribution_processing
from ..core import database as db
from ..core.rebuild_memory import REBUILD_MEMORY_LOCK


logger = logging.getLogger("uvicorn.error")
router = APIRouter(tags=["contribute-auctions"])


# --------------------------------------------------------------------------- #
# Payload models — mirror the mod's Dto/AuctionDto.cs so validation matches
# the exact envelope the mod emits. Unknown fields are ignored (forward-compat).
# --------------------------------------------------------------------------- #
class AuctionItem(BaseModel):
    ClassId: int = 0
    Id: int = 0
    StackSize: int = 0
    Code: Optional[str] = None
    Name: Optional[str] = None
    RawHex: Optional[str] = None
    Attributes: Optional[dict[str, str]] = None


class Auction(BaseModel):
    AuctionId: int
    State: str = ""
    MoneyCollected: bool = False
    WithDelivery: bool = False
    Price: Optional[int] = None
    TraderCut: Optional[int] = None
    PostedTotalHours: Optional[float] = None
    ExpireTotalHours: Optional[float] = None
    RetrievableTotalHours: Optional[float] = None
    InitialDurationHours: Optional[float] = None
    SellerName: Optional[str] = None
    SellerUid: Optional[str] = None
    SellerEntityId: Optional[int] = None
    BuyerName: Optional[str] = None
    BuyerUid: Optional[str] = None
    SrcX: Optional[float] = None
    SrcY: Optional[float] = None
    SrcZ: Optional[float] = None
    SrcAuctioneerEntityId: Optional[int] = None
    DstX: Optional[float] = None
    DstY: Optional[float] = None
    DstZ: Optional[float] = None
    DstAuctioneerEntityId: Optional[int] = None
    Item: Optional[AuctionItem] = None
    observedUtc: str = ""
    lastObservedUtc: str = ""


class SnapshotEnvelope(BaseModel):
    schemaVersion: int = 1
    serverId: str = ""
    serverName: str = ""
    snapshotUtc: str = ""
    snapshotId: str = ""
    count: int = 0
    configFingerprint: str = ""
    auctions: List[Auction] = Field(default_factory=list)


# --------------------------------------------------------------------------- #
# Auth
# --------------------------------------------------------------------------- #
def _verify_auth(
    raw_json: bytes,
    x_timestamp: Optional[str],
    x_signature: Optional[str],
    authorization: Optional[str],
) -> None:
    """Authenticate the request against whichever mode is configured.

    Precedence: HMAC secret > bearer token > open (local testing). Raises
    :class:`HTTPException` (401) on any failure.
    """
    secret = settings.AUCTION_WEBHOOK_HMAC_SECRET
    bearer = settings.AUCTION_WEBHOOK_BEARER_TOKEN

    if secret:
        _verify_hmac(raw_json, x_timestamp, x_signature, secret)
        return

    if bearer:
        _verify_bearer(authorization, bearer)
        return

    # No credentials configured. Allow for local testing unless explicitly
    # locked down.
    if settings.AUCTION_WEBHOOK_REQUIRE_AUTH:
        raise HTTPException(status_code=401, detail="auction webhook auth required but not configured")
    logger.warning(
        "[auctions] accepting UNAUTHENTICATED webhook (no secret/token configured; local-test mode)"
    )


def _check_hmac_headers(x_timestamp: Optional[str], x_signature: Optional[str]) -> str:
    """Validate the HMAC headers + timestamp skew; return the provided hex digest."""
    if not x_timestamp or not x_signature:
        raise HTTPException(status_code=401, detail="missing X-Timestamp / X-Signature")

    # Reject stale timestamps to blunt replay of a captured request.
    try:
        ts = int(x_timestamp)
    except ValueError:
        raise HTTPException(status_code=401, detail="invalid X-Timestamp")
    skew = abs(int(time.time()) - ts)
    if skew > settings.AUCTION_WEBHOOK_MAX_SKEW_SECONDS:
        raise HTTPException(status_code=401, detail="stale X-Timestamp")

    # Signature format: "sha256=<hex>". The mod signs "<ts>." + rawJson.
    provided = x_signature.split("=", 1)[1] if "=" in x_signature else x_signature
    return provided.lower()


def _verify_hmac(raw_json: bytes, x_timestamp: Optional[str], x_signature: Optional[str], secret: str) -> None:
    provided = _check_hmac_headers(x_timestamp, x_signature)
    signed = x_timestamp.encode("utf-8") + b"." + raw_json
    expected = hmac.new(secret.encode("utf-8"), signed, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(provided, expected):
        raise HTTPException(status_code=401, detail="bad signature")


def _verify_bearer(authorization: Optional[str], bearer: str) -> None:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="missing bearer token")
    token = authorization[len("Bearer "):].strip()
    if not hmac.compare_digest(token, bearer):
        raise HTTPException(status_code=401, detail="bad bearer token")


# --------------------------------------------------------------------------- #
# Body decode
# --------------------------------------------------------------------------- #
async def _read_json_body(request: Request, content_encoding: Optional[str]) -> bytes:
    """Return the uncompressed UTF-8 JSON body, honouring gzip.

    Starlette does not transparently decompress request bodies, so we do it
    here. The uncompressed bytes are what the HMAC signature is computed over.
    """
    raw = await request.body()
    if content_encoding and "gzip" in content_encoding.lower():
        try:
            raw = gzip.decompress(raw)
        except (OSError, EOFError, gzip.BadGzipFile) as exc:
            raise HTTPException(status_code=400, detail=f"invalid gzip body: {exc}")

    if len(raw) > settings.AUCTION_WEBHOOK_MAX_BODY_BYTES:
        raise HTTPException(status_code=413, detail="snapshot body too large")
    return raw


# --------------------------------------------------------------------------- #
# Handler — persist the snapshot into the shared raw-store + trigger a rebuild
# --------------------------------------------------------------------------- #
_SAMPLE_LOG_COUNT = 5
# The mod authenticates with the GLOBAL webhook secret (not a per-key API key),
# so its snapshots are merged into a stable, trusted source id derived from the
# server id (one cumulative object per server, its own economy/dataset unless it
# is AUCTION_PRIMARY_SERVER_ID — see auction_rebuild).

# Max seconds an ingest waits for the shared rebuild memory lock before answering
# 503 (the mod then spools and retries). Keeps the request well inside the mod's
# default 30s HTTP timeout.
_INGEST_LOCK_TIMEOUT_SECONDS = 20


def _source_id_for(server_id: str) -> str:
    try:
        return auction_raw_store.mod_source_id(server_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="serverId is required")


def _record_server(source_id: str, envelope: SnapshotEnvelope, stored: int) -> None:
    """Keep the server's ServerId + name (and last snapshot) next to its history."""
    now = datetime.now(timezone.utc).isoformat()
    try:
        prev = auction_raw_store.get_server_meta(source_id) or {}
        auction_raw_store.put_server_meta(
            source_id,
            {
                "serverId": envelope.serverId,
                "serverName": envelope.serverName or prev.get("serverName") or "",
                "sourceId": source_id,
                "firstSeenUtc": prev.get("firstSeenUtc") or now,
                "lastSnapshotUtc": envelope.snapshotUtc,
                "lastSnapshotId": envelope.snapshotId,
                "lastReceivedUtc": now,
                "storedAuctions": stored,
            },
        )
    except Exception:  # noqa: BLE001 — metadata must never fail ingest
        logger.warning("[auctions] failed to record server meta for %s", source_id, exc_info=True)


def _plausible(rec: dict) -> bool:
    """Cheap sanity gate anchored to the pinned world; drops obvious garbage."""
    if not isinstance(rec.get("AuctionId"), int):
        return False
    cap = settings.AUCTION_MAX_WORLD_COORD
    for k in ("SrcX", "SrcZ", "DstX", "DstZ"):
        v = rec.get(k)
        if v is not None and (not isinstance(v, (int, float)) or abs(v) > cap):
            return False
    return True


def _to_record(a: Auction) -> dict:
    rec = a.model_dump(exclude_none=True)
    # Older mod builds don't send the listing duration; it is derivable because
    # vanilla sets ExpireTotalHours once at creation (Posted + chosen duration).
    if "InitialDurationHours" not in rec:
        posted, expire = rec.get("PostedTotalHours"), rec.get("ExpireTotalHours")
        if posted is not None and expire is not None and expire > posted:
            rec["InitialDurationHours"] = expire - posted
    return rec


def _merge_into_stored(source_id: str, accepted: List[dict]) -> List[dict]:
    """Lattice-merge this snapshot into the server's stored cumulative object.

    Raises 503 if the stored object can't be read, so the existing history is
    never overwritten by a partial snapshot (the mod spools and retries)."""
    try:
        existing = auction_merge.iter_json_lines(auction_raw_store.iter_raw_lines(source_id))
        return auction_merge.merge_events([existing, accepted])
    except Exception as exc:  # noqa: BLE001 — surface as retryable
        logger.warning("[auctions] could not read stored %s for merge: %s", source_id, exc)
        raise HTTPException(status_code=503, detail="auction store temporarily unavailable")


MODE_APPEND = "append"
MODE_FULL = "full"
_MODES = (MODE_APPEND, MODE_FULL)


def _persist_snapshot(
    envelope: SnapshotEnvelope,
    snapshot_id_header: Optional[str],
    mode: str = MODE_APPEND,
) -> dict[str, Any]:
    """Convert the snapshot's auctions to the shared record schema and store them
    in the server's gzipped private object: merged into the existing history
    (``append``) or replacing it (``full``). Runs in a worker thread; the caller
    signals the rebuild coalescer when ``stored`` is present in the result."""
    source_id = _source_id_for(envelope.serverId)
    accepted: List[dict] = []
    states: dict[str, int] = {}
    for a in envelope.auctions:
        states[a.State] = states.get(a.State, 0) + 1
        rec = _to_record(a)
        if _plausible(rec):
            accepted.append(rec)

    logger.info(
        "[auctions] snapshot serverId=%s snapshotId=%s (header=%s) mode=%s count=%d accepted=%d states=%s",
        envelope.serverId,
        envelope.snapshotId,
        snapshot_id_header or "-",
        mode,
        len(envelope.auctions),
        len(accepted),
        ", ".join(f"{k}={v}" for k, v in sorted(states.items())) or "(none)",
    )

    # Never store an empty object, even in full mode: an empty snapshot is far
    # more likely a misconfigured export than an intentional wipe.
    if not accepted:
        return {"received": len(envelope.auctions), "accepted": 0, "mode": mode}

    # Serialized against the rebuilds: the stored object is read-modify-written,
    # and the merge briefly holds the server's whole history in memory.
    if not REBUILD_MEMORY_LOCK.acquire(timeout=_INGEST_LOCK_TIMEOUT_SECONDS):
        raise HTTPException(status_code=503, detail="auction rebuild in progress, retry later")
    try:
        if mode == MODE_FULL:
            # Still run through the merge so duplicates collapse and records are
            # normalized exactly like an appended snapshot.
            merged = auction_merge.merge_events([accepted])
        else:
            merged = _merge_into_stored(source_id, accepted)
        buf = io.BytesIO()
        with gzip.GzipFile(fileobj=buf, mode="wb", mtime=0) as gz:
            for rec in merged:
                gz.write((json.dumps(rec, separators=(",", ":")) + "\n").encode("utf-8"))
        auction_raw_store.put_raw(source_id, buf.getvalue())
        stored = len(merged)
        del merged, buf
    finally:
        REBUILD_MEMORY_LOCK.release()

    _record_server(source_id, envelope, stored)
    dataset = auction_rebuild.dataset_for_source(source_id)

    try:
        db.insert_auction_audit(
            action="contribute",
            actor_display_name=envelope.serverId or None,
            source_id=source_id,
            received=len(envelope.auctions),
            accepted=len(accepted),
        )
    except Exception:  # noqa: BLE001 — audit must never fail ingest
        logger.warning("[auctions] failed to write contribute audit row", exc_info=True)
    logger.info(
        "[auctions] %s %d record(s) into %s (%d stored); rebuild of %s requested",
        "replaced history with" if mode == MODE_FULL else "merged",
        len(accepted),
        source_id,
        stored,
        dataset,
    )
    return {
        "received": len(envelope.auctions),
        "accepted": len(accepted),
        "stored": stored,
        "mode": mode,
        "source": source_id,
        "dataset": dataset,
        "publicPath": auction_rebuild.public_prefix(dataset) + "/",
    }


@router.post("/contribute-auctions")
async def receive_auction_snapshot(
    request: Request,
    mode: str = Query(
        default=MODE_APPEND,
        description="append = merge into the stored history (default); "
        "full = replace the stored history with this snapshot",
    ),
    x_snapshot_id: Optional[str] = Header(default=None, alias="X-Snapshot-Id"),
    x_timestamp: Optional[str] = Header(default=None, alias="X-Timestamp"),
    x_signature: Optional[str] = Header(default=None, alias="X-Signature"),
    authorization: Optional[str] = Header(default=None, alias="Authorization"),
    content_encoding: Optional[str] = Header(default=None, alias="Content-Encoding"),
) -> dict[str, Any]:
    """Receive one auction snapshot from the VsAuctionExport mod.

    On success returns ``200`` with ``{"status": "ok", "received": <n>, ...}``.
    The snapshot is converted to the shared record schema and, depending on
    ``?mode=``, merged into (``append``, default) or replaces (``full``) the
    server's private object; then the public rebuild is triggered.
    Answers 503 (retryable) when the store is busy or unreadable.
    """
    mode = (mode or MODE_APPEND).strip().lower()
    if mode not in _MODES:
        raise HTTPException(status_code=400, detail=f"invalid mode {mode!r}; expected 'append' or 'full'")

    if not contribution_processing.is_processor():
        try:
            raw = await contribution_inbox.read_body(request, settings.AUCTION_WEBHOOK_MAX_BODY_BYTES)
        except contribution_inbox.InboxBodyError as exc:
            raise HTTPException(status_code=exc.status, detail=exc.detail)
        result = await run_in_threadpool(
            _queue_snapshot,
            raw,
            content_encoding,
            mode,
            x_snapshot_id,
            x_timestamp,
            x_signature,
            authorization,
        )
        await run_in_threadpool(
            contribution_processing.enqueue, contribution_processing.JOB_AUCTION_INBOX
        )
        return result

    raw_json = await _read_json_body(request, content_encoding)

    # Auth is verified against the uncompressed JSON bytes (matches the mod).
    _verify_auth(raw_json, x_timestamp, x_signature, authorization)

    try:
        payload = json.loads(raw_json.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=400, detail=f"invalid JSON: {exc}")

    try:
        envelope = SnapshotEnvelope.model_validate(payload)
    except Exception as exc:  # pydantic ValidationError → 422-style 400
        raise HTTPException(status_code=400, detail=f"schema validation failed: {exc}")

    result = await run_in_threadpool(_persist_snapshot, envelope, x_snapshot_id, mode)
    if "stored" in result:
        # asyncio.Event — must be set from the event loop, not the worker thread.
        auction_rebuild.request_rebuild(result["dataset"])

    return {"status": "ok", **result}


# --------------------------------------------------------------------------- #
# Inbox (instances that don't process contributions)
# --------------------------------------------------------------------------- #
def _inbox_prefix() -> str:
    return f"{contribution_inbox.auction_prefix()}/mod"


def _queue_snapshot(
    raw: bytes,
    content_encoding: Optional[str],
    mode: str,
    x_snapshot_id: Optional[str],
    x_timestamp: Optional[str],
    x_signature: Optional[str],
    authorization: Optional[str],
) -> dict[str, Any]:
    """Authenticate the snapshot while streaming through the gzip body (the
    HMAC covers the uncompressed JSON, which is never held in memory) and store
    it unchanged in the inbox for the processing instance."""
    secret = settings.AUCTION_WEBHOOK_HMAC_SECRET
    mac = None
    provided = ""
    if secret:
        provided = _check_hmac_headers(x_timestamp, x_signature)
        mac = hmac.new(secret.encode("utf-8"), x_timestamp.encode("utf-8") + b".", hashlib.sha256)
    else:
        # Bearer / open modes don't depend on the body.
        _verify_auth(b"", x_timestamp, x_signature, authorization)
    try:
        gz = contribution_inbox.prepare_body(
            raw,
            content_encoding,
            settings.AUCTION_WEBHOOK_MAX_BODY_BYTES,
            mac.update if mac is not None else None,
        )
    except contribution_inbox.InboxBodyError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)
    if mac is not None and not hmac.compare_digest(provided, mac.hexdigest()):
        raise HTTPException(status_code=401, detail="bad signature")

    key = f"{_inbox_prefix()}/{contribution_inbox.new_object_name(f'-{mode}.json.gz')}"
    contribution_inbox.put(key, gz, {"snapshot-id": (x_snapshot_id or "")[:200]})
    logger.info("[auctions] snapshot queued (%d bytes, mode=%s) for the processing instance", len(gz), mode)
    return {"status": "queued", "queued": True, "mode": mode}


def _mode_from_key(key: str) -> str:
    for m in _MODES:
        if key.endswith(f"-{m}.json.gz"):
            return m
    return MODE_APPEND


def promote_inbox() -> List[str]:
    """Processor side: merge queued snapshots in arrival order. Returns the
    datasets that changed. Stops (and raises) at the first snapshot that could
    not be stored for a retryable reason, so later ones never overtake it."""
    datasets: List[str] = []
    objects = sorted(contribution_inbox.list_objects(_inbox_prefix()), key=contribution_inbox.arrival_order)
    for obj in objects:
        key = obj["key"]
        if not key.endswith(".json.gz"):
            continue
        try:
            stored = contribution_inbox.get(key)
        except Exception as exc:  # noqa: BLE001 — retried on the next drain
            raise contribution_processing.PartialDrainError(f"{key}: {exc}", datasets)
        if stored is None:
            continue
        try:
            envelope = SnapshotEnvelope.model_validate(
                json.loads(
                    contribution_inbox.inflate(
                        stored["body"], settings.AUCTION_WEBHOOK_MAX_BODY_BYTES
                    ).decode("utf-8")
                )
            )
        except Exception as exc:  # noqa: BLE001 — unusable body: drop it
            logger.warning("[auctions] dropping queued snapshot %s: %s", key, exc)
            contribution_inbox.delete([key])
            continue
        snapshot_id = (stored.get("metadata") or {}).get("snapshot-id") or None
        try:
            result = _persist_snapshot(envelope, snapshot_id, _mode_from_key(key))
        except HTTPException as exc:
            if exc.status_code == 503:
                raise contribution_processing.PartialDrainError(f"{key}: {exc.detail}", datasets)
            logger.warning("[auctions] dropping queued snapshot %s: %s", key, exc.detail)
            contribution_inbox.delete([key])
            continue
        except Exception as exc:  # noqa: BLE001 — retried on the next drain
            raise contribution_processing.PartialDrainError(f"{key}: {exc}", datasets)
        contribution_inbox.delete([key])
        if "stored" in result and result["dataset"] not in datasets:
            datasets.append(result["dataset"])
    return datasets
