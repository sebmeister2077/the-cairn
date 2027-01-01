"""Private R2 "inbox" for contributions an instance accepted but did not process.

Instances with ``PROCESS_CONTRIBUTIONS`` off (small hosts) never parse the big
uploads. They check the gzip stream while reading it (bounded memory), store the
compressed body here unchanged, and queue the work; the processing instance
later reads it, runs the normal filter/merge code and deletes it.

Layout in the PRIVATE bucket (next to the raw stores, never under them, so the
raw listings never see inbox objects):

* ``auction/inbox/vsproxy/<key_id>/<ts>-<rand>.jsonl.gz``  VSProxy auction events
* ``auction/inbox/mod/<ts>-<rand>-<mode>.json.gz``         VsAuctionExport snapshots
* ``map-features/inbox/<key_id>/<ts>-<rand>.json.gz``      map-features full snapshots

``<ts>`` is a zero-padded nanosecond timestamp, so within one instance a
lexical listing is in arrival order; across instances ``LastModified`` decides.
"""

from __future__ import annotations

import gzip
import io
import itertools
import logging
import secrets
import threading
import time
import zlib
from typing import Any, Callable, Dict, List, Optional

import boto3
from botocore.config import Config as BotoConfig
from botocore.exceptions import ClientError

from ..config import settings

logger = logging.getLogger("uvicorn.error")

_client_singleton = None
_client_lock = threading.Lock()


class InboxBodyError(ValueError):
    """The uploaded body is not a usable gzip stream (``status`` = HTTP code)."""

    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


def _client():
    global _client_singleton
    if _client_singleton is not None:
        return _client_singleton
    if not (
        settings.R2_ACCOUNT_ID
        and settings.R2_ACCESS_KEY_ID
        and settings.R2_SECRET_ACCESS_KEY
    ):
        raise RuntimeError("R2 credentials not configured (R2_ACCOUNT_ID/KEY/SECRET)")
    with _client_lock:
        if _client_singleton is None:
            _client_singleton = boto3.client(
                "s3",
                endpoint_url=settings.R2_ENDPOINT_URL,
                aws_access_key_id=settings.R2_ACCESS_KEY_ID,
                aws_secret_access_key=settings.R2_SECRET_ACCESS_KEY,
                config=BotoConfig(
                    signature_version="s3v4",
                    retries={"max_attempts": 3, "mode": "standard"},
                ),
                region_name="auto",
            )
    return _client_singleton


def _bucket() -> str:
    b = (settings.R2_PRIVATE_BUCKET_NAME or "").strip()
    if not b:
        raise RuntimeError("R2_PRIVATE_BUCKET_NAME not configured")
    return b


def _sibling_prefix(raw_prefix: str, default: str) -> str:
    prefix = (raw_prefix or default).strip("/")
    base = prefix.rsplit("/", 1)[0] if "/" in prefix else prefix
    return f"{base}/inbox"


def auction_prefix() -> str:
    return _sibling_prefix(settings.AUCTION_RAW_PREFIX, "auction/raw")


def map_features_prefix() -> str:
    return _sibling_prefix(settings.MAP_FEATURES_RAW_PREFIX, "map-features/raw")


_name_counter = itertools.count()


def new_object_name(suffix: str) -> str:
    """Collision-free object name ``<ts>-<n>-<rand><suffix>``, in arrival order
    within this process (the counter covers coarse clocks). Across instances,
    order by R2's ``LastModified`` first — see :func:`arrival_order`."""
    return f"{time.time_ns():020d}-{next(_name_counter) % 1000000:06d}-{secrets.token_hex(4)}{suffix}"


def arrival_order(obj: Dict[str, Any]) -> tuple:
    """Sort key for listed objects: R2's own clock first, then the name."""
    lm = obj.get("last_modified")
    return (lm.timestamp() if hasattr(lm, "timestamp") else 0.0, obj["key"])


# --------------------------------------------------------------------------- #
# Body handling (bounded memory — never holds the decompressed body)
# --------------------------------------------------------------------------- #
def check_gzip_stream(
    raw: bytes,
    cap: int,
    on_chunk: Optional[Callable[[bytes], None]] = None,
) -> int:
    """Inflate ``raw`` chunk by chunk without keeping the output, enforcing
    ``cap`` on the decompressed size. ``on_chunk`` sees every decompressed piece
    (e.g. to feed an HMAC). Handles multi-member streams like ``gzip.decompress``.
    Returns the decompressed size."""
    total = 0
    data = raw
    try:
        while True:
            dec = zlib.decompressobj(16 + zlib.MAX_WBITS)
            to_feed = data
            while True:
                piece = dec.decompress(to_feed, 1 << 20)
                to_feed = dec.unconsumed_tail
                if piece:
                    total += len(piece)
                    if total > cap:
                        raise InboxBodyError(413, "contribution body too large")
                    if on_chunk is not None:
                        on_chunk(piece)
                elif not to_feed:
                    break
            tail = dec.flush()
            if tail:
                total += len(tail)
                if total > cap:
                    raise InboxBodyError(413, "contribution body too large")
                if on_chunk is not None:
                    on_chunk(tail)
            if not dec.eof:
                raise InboxBodyError(400, "invalid gzip body: truncated stream")
            data = dec.unused_data
            if not data.strip(b"\x00"):
                break
    except zlib.error as exc:
        raise InboxBodyError(400, f"invalid gzip body: {exc}")
    return total


def gzip_bytes(data: bytes) -> bytes:
    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode="wb", mtime=0) as gz:
        gz.write(data)
    return buf.getvalue()


def prepare_body(
    raw: bytes,
    content_encoding: Optional[str],
    cap: int,
    on_chunk: Optional[Callable[[bytes], None]] = None,
) -> bytes:
    """Return the gzipped body to store: a gzip upload is checked (and passed to
    ``on_chunk``) without inflating it into memory; a plain one is size-checked
    and compressed."""
    if len(raw) > cap:
        raise InboxBodyError(413, "contribution body too large")
    if content_encoding and "gzip" in content_encoding.lower():
        check_gzip_stream(raw, cap, on_chunk)
        return raw
    if on_chunk is not None:
        on_chunk(raw)
    return gzip_bytes(raw)


def inflate(gz: bytes, cap: int) -> bytes:
    """Decompress a stored inbox object (processor side), enforcing ``cap``."""
    out = bytearray()
    check_gzip_stream(gz, cap, out.extend)
    return bytes(out)


async def read_body(request: Any, cap: int) -> bytes:
    """Buffer the still-compressed request body, refusing one over ``cap``
    before reading it when the client declares its size."""
    clen = request.headers.get("content-length")
    if clen and clen.isdigit() and int(clen) > cap:
        raise InboxBodyError(413, "contribution body too large")
    raw = await request.body()
    if len(raw) > cap:
        raise InboxBodyError(413, "contribution body too large")
    return raw


# --------------------------------------------------------------------------- #
# Object access
# --------------------------------------------------------------------------- #
def put(key: str, gz_bytes: bytes, metadata: Optional[Dict[str, str]] = None) -> None:
    _client().put_object(
        Bucket=_bucket(),
        Key=key,
        Body=gz_bytes,
        ContentType="application/octet-stream",
        CacheControl="no-store",
        Metadata={k: v for k, v in (metadata or {}).items() if v},
    )


def exists(key: str) -> bool:
    try:
        _client().head_object(Bucket=_bucket(), Key=key)
        return True
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") in ("NoSuchKey", "404", "NotFound"):
            return False
        raise


def get(key: str) -> Optional[Dict[str, Any]]:
    """``{"body": bytes, "metadata": {...}}`` or None when the object is gone."""
    try:
        resp = _client().get_object(Bucket=_bucket(), Key=key)
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") in ("NoSuchKey", "404"):
            return None
        raise
    return {"body": resp["Body"].read(), "metadata": resp.get("Metadata") or {}}


def list_objects(prefix: str) -> List[Dict[str, Any]]:
    """Every object under ``prefix`` as ``{key, size, last_modified}``, sorted by key."""
    client = _client()
    prefix = prefix.rstrip("/") + "/"
    out: List[Dict[str, Any]] = []
    token = None
    while True:
        kwargs = {"Bucket": _bucket(), "Prefix": prefix}
        if token:
            kwargs["ContinuationToken"] = token
        resp = client.list_objects_v2(**kwargs)
        for obj in resp.get("Contents", []):
            out.append(
                {
                    "key": obj["Key"],
                    "size": obj.get("Size"),
                    "last_modified": obj.get("LastModified"),
                }
            )
        if resp.get("IsTruncated"):
            token = resp.get("NextContinuationToken")
        else:
            break
    out.sort(key=lambda o: o["key"])
    return out


def delete(keys: List[str]) -> None:
    if not keys:
        return
    client = _client()
    for i in range(0, len(keys), 1000):
        batch = [{"Key": k} for k in keys[i: i + 1000]]
        client.delete_objects(Bucket=_bucket(), Delete={"Objects": batch, "Quiet": True})
