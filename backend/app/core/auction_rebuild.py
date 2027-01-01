"""Debounced, single-flight rebuild of the public Auction House artifacts.

Triggered after each contribution ingest (and by the admin rebuild / source
revoke endpoints). Coalesces a burst of contributions into one rebuild: it waits
for a quiet window after the last request, capped by a hard max interval so a
steady stream still refreshes periodically.

Each game server's economy is an independent DATASET:

* ``primary`` — the pinned server: the seed + every non-revoked VSProxy
  contributor + the VsAuctionExport uploads of ``AUCTION_PRIMARY_SERVER_ID``.
  Published at ``auction/`` (what the Auction Cairn Analytics mod reads).
* ``mod-<serverId>`` — any other server running VsAuctionExport: only its own
  uploads. Published at ``auction/servers/<serverId>/``.

A rebuild of one dataset reads only that dataset's raw objects from the private
bucket, N-way merges them, recomputes listings/summary/items via
``process_auction_data.build_artifacts``, and publishes only those computed
artifacts to the PUBLIC bucket. The raw files never leave the private bucket.
"""

from __future__ import annotations

import asyncio
import gzip
import json
import logging
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

from ..config import settings
from . import auction_merge, auction_raw_store, contribution_processing, database
from .rebuild_memory import REBUILD_MEMORY_LOCK, reclaim

logger = logging.getLogger("uvicorn.error")

# backend/ dir holds the standalone process_auction_data.py / auction_r2_publish.py
_BACKEND_DIR = Path(__file__).resolve().parents[2]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

_request_event: asyncio.Event | None = None
_worker_task: asyncio.Task | None = None
# Created lazily inside the running loop (avoids binding to the wrong loop on 3.9).
_build_lock: asyncio.Lock | None = None
# Datasets with a pending rebuild request (only touched on the event loop).
_pending: Set[str] = set()

PRIMARY_DATASET = "primary"
_PUBLIC_BASE = "auction"


def primary_mod_source() -> Optional[str]:
    """Raw source id of the pinned server's VsAuctionExport uploads, if configured."""
    sid = (settings.AUCTION_PRIMARY_SERVER_ID or "").strip()
    return auction_raw_store.mod_source_id(sid) if sid else None


def dataset_for_source(source_id: str) -> str:
    """The dataset (economy) a raw source belongs to."""
    if auction_raw_store.is_mod_source(source_id) and source_id != primary_mod_source():
        return source_id
    return PRIMARY_DATASET


def public_prefix(dataset: str) -> str:
    """Public bucket folder a dataset is published to."""
    if dataset == PRIMARY_DATASET:
        return _PUBLIC_BASE
    return f"{_PUBLIC_BASE}/servers/{auction_raw_store.server_slug(dataset)}"


# --------------------------------------------------------------------------- #
# Source gathering + merge (sync — runs in a thread executor)
# --------------------------------------------------------------------------- #
def _has_publish_permission(row: Dict[str, Any]) -> bool:
    extras = row.get("extra_permissions")
    if isinstance(extras, str):
        try:
            extras = json.loads(extras)
        except ValueError:
            extras = None
    return bool(isinstance(extras, dict) and extras.get("map_features_publish"))


def _active_source_ids(exclude_ids: Set[str], dataset: str = PRIMARY_DATASET) -> List[str]:
    """Raw object ids belonging to ``dataset``.

    Primary: the seed + every non-revoked contributor (a key with the
    ``map_features_publish`` permission or a legacy ``auction_contributor``) + the
    pinned server's VsAuctionExport uploads. Any other dataset: only its own
    ``mod-<serverId>`` object, so separate economies never mix."""
    raw_ids = auction_raw_store.list_raw_ids()
    if dataset != PRIMARY_DATASET:
        return [dataset] if dataset in raw_ids and dataset not in exclude_ids else []

    primary_mod = primary_mod_source()
    out: List[str] = []
    for sid in raw_ids:
        if sid in exclude_ids:
            continue
        if sid == auction_raw_store.SEED_ID:
            out.append(sid)
            continue
        # VsAuctionExport uploads are trusted (written only by the authenticated
        # webhook) but join the primary dataset only for the pinned server.
        if auction_raw_store.is_mod_source(sid):
            if sid == primary_mod:
                out.append(sid)
            continue
        row = database.get_api_key_by_id(sid)
        if not row or row.get("revoked"):
            continue
        if not (row.get("auction_contributor") or _has_publish_permission(row)):
            continue
        out.append(sid)
    return out


def _merge(exclude_ids: Set[str] | None = None, dataset: str = PRIMARY_DATASET) -> List[Dict[str, Any]]:
    exclude_ids = exclude_ids or set()
    sids = _active_source_ids(exclude_ids, dataset)
    sources: Iterable[Iterable[Dict[str, Any]]] = [
        auction_merge.iter_json_lines(auction_raw_store.iter_raw_lines(sid))
        for sid in sids
    ]
    merged = auction_merge.merge_events(sources)
    logger.info(
        "[auction-rebuild] %s: merged %d sources -> %d unique auctions",
        dataset,
        len(sids),
        len(merged),
    )
    return merged


def _load_registry(pad) -> Optional[Dict[str, Any]]:
    """Fetch the shared game registry from the private bucket and shape it for the
    decoder. Returns None when it hasn't been seeded, so ``build_artifacts`` uses
    its local-file fallback (which is empty on the API host, i.e. id-only names)."""
    try:
        gz = auction_raw_store.get_registry_bytes()
    except Exception as exc:  # noqa: BLE001 — never fail a rebuild over telemetry
        logger.warning("[auction-rebuild] registry fetch failed (names fall back to ids): %s", exc)
        return None
    if not gz:
        logger.warning(
            "[auction-rebuild] no registry object in the private bucket — item names "
            "will fall back to ids. Seed it with seed_auction_raw.py --registry <file>."
        )
        return None
    try:
        data = json.loads(gzip.decompress(gz).decode("utf-8"))
    except (OSError, ValueError) as exc:
        logger.warning("[auction-rebuild] registry decode failed (names fall back to ids): %s", exc)
        return None
    registry = pad.registry_from_dict(data)
    logger.info(
        "[auction-rebuild] registry loaded: %d items, %d blocks",
        len(registry.get("Item", {})),
        len(registry.get("Block", {})),
    )
    return registry


def _load_known_codes(pad) -> Optional[Set[str]]:
    """Fetch the curated GameData datasets from the private bucket and derive the
    bare item codes used to augment the catalogue with never-auctioned loot/trader
    items. Returns None when none are seeded, so ``build_artifacts`` falls back to
    its local-file lookup (empty on the API host, i.e. no augmentation)."""
    datasets: List[Dict[str, Any]] = []
    for name in ("item-sources", "trader-wares"):
        try:
            gz = auction_raw_store.get_gamedata_bytes(name)
        except Exception as exc:  # noqa: BLE001 — never fail a rebuild over this
            logger.warning("[auction-rebuild] gamedata %s fetch failed: %s", name, exc)
            continue
        if not gz:
            continue
        try:
            datasets.append(json.loads(gzip.decompress(gz).decode("utf-8")))
        except (OSError, ValueError) as exc:
            logger.warning("[auction-rebuild] gamedata %s decode failed: %s", name, exc)
    if not datasets:
        logger.warning(
            "[auction-rebuild] no curated GameData objects in the private bucket — "
            "never-auctioned loot/trader items will be absent from the catalogue. "
            "Seed them with seed_auction_raw.py --gamedata."
        )
        return None
    codes = pad.known_codes_from_datasets(datasets)
    logger.info("[auction-rebuild] curated GameData loaded: %d known item codes", len(codes))
    return codes


def _server_info(dataset: str) -> Optional[Dict[str, Any]]:
    """ServerId + server name recorded for a per-server dataset's VsAuctionExport server."""
    source = dataset
    try:
        meta = auction_raw_store.get_server_meta(source)
    except Exception as exc:  # noqa: BLE001 — informational only
        logger.warning("[auction-rebuild] server meta fetch for %s failed: %s", source, exc)
        meta = None
    return {
        "serverId": (meta or {}).get("serverId") or auction_raw_store.server_slug(source),
        "serverName": (meta or {}).get("serverName") or None,
    }


def _build_and_publish(dataset: str = PRIMARY_DATASET) -> Dict[str, Any]:
    import auction_r2_publish  # noqa: WPS433 — backend/ module
    import process_auction_data as pad  # noqa: WPS433 — backend/ module

    prefix = public_prefix(dataset)
    # Serialize the heavy section against the map-features rebuild: both briefly
    # allocate large in-memory artifacts and their peaks must not overlap on the
    # 1GB container, or the combined RSS trips the cgroup OOM-killer.
    with REBUILD_MEMORY_LOCK:
        merged = _merge(dataset=dataset)
        if not merged and dataset != PRIMARY_DATASET:
            logger.info("[auction-rebuild] %s: no data, nothing published", dataset)
            return {"dataset": dataset, "auctions": 0, "listings": 0, "items": 0}
        registry = _load_registry(pad)
        known_codes = _load_known_codes(pad)
        records, summary, items = pad.build_artifacts(
            merged, registry=registry, known_codes=known_codes
        )
        # Snapshot the counts up front so the big object graphs can be released
        # before the publish step (which only reads the files back from disk).
        result: Dict[str, Any] = {
            "dataset": dataset,
            "auctions": len(merged),
            "listings": len(records),
            "items": len(items),
        }
        del merged, registry, known_codes

        with tempfile.TemporaryDirectory(prefix="auction-rebuild-") as tmp:
            out = Path(tmp)
            listings_path = out / "listings.json"
            summary_path = out / "summary.json"
            items_path = out / "items.json"
            # Encode each artifact to disk then drop it immediately: the full
            # listings graph alone is ~80MB+ of live objects, and nothing needs
            # to stay resident while we gzip-upload the files.
            pad.write_json(listings_path, records)
            del records
            pad.write_json(summary_path, summary)
            del summary
            pad.write_json(items_path, items)
            del items
            reclaim()
            manifest_path = pad.write_manifest(out, [listings_path, summary_path, items_path])
            # Only per-server datasets carry server info; the primary manifest stays
            # exactly as before (it is what the published analytics mod reads).
            server = _server_info(dataset) if dataset != PRIMARY_DATASET else None
            if server:
                manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
                manifest["server"] = server
                manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
            auction_r2_publish.publish_files_to_bucket(
                [listings_path, summary_path, items_path, manifest_path],
                bucket=settings.AUCTION_PUBLIC_BUCKET,
                prefix=prefix,
                log=lambda m: logger.info("%s", m),
            )
    try:
        database.insert_auction_audit(
            action="rebuild_publish",
            actor_display_name="rebuild",
            auctions=result["auctions"],
            listings=result["listings"],
            items=result["items"],
            note=None if dataset == PRIMARY_DATASET else f"dataset {dataset} -> {prefix}/",
        )
    except Exception:  # noqa: BLE001 — audit must never fail a publish
        logger.exception("[auction-rebuild] failed to write publish audit row")
    return result


def source_impact(key_id: str) -> Dict[str, int]:
    """Dry-run: how a rebuild WITHOUT ``key_id`` would differ from WITH it.

    Returns counts of auction ids that would be removed (only that source
    provided them) and changed (a different record would win). Does not publish.
    """
    with_src = {r["AuctionId"]: r for r in _merge()}
    without_src = {r["AuctionId"]: r for r in _merge({key_id})}
    removed = set(with_src) - set(without_src)
    changed = sum(
        1 for aid in set(with_src) & set(without_src) if with_src[aid] != without_src[aid]
    )
    return {
        "total_with_source": len(with_src),
        "total_without_source": len(without_src),
        "removed": len(removed),
        "changed": changed,
    }


# --------------------------------------------------------------------------- #
# Async coalescer
# --------------------------------------------------------------------------- #
async def rebuild_now(dataset: str = PRIMARY_DATASET) -> Dict[str, Any]:
    """Rebuild one dataset immediately (single-flight). Awaitable; used by admin ops."""
    global _build_lock
    if _build_lock is None:
        _build_lock = asyncio.Lock()
    async with _build_lock:
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(None, _build_and_publish, dataset)


async def _worker() -> None:
    assert _request_event is not None
    while True:
        await _request_event.wait()
        first_requested = time.monotonic()
        debounce = max(1, settings.AUCTION_REBUILD_DEBOUNCE_SECONDS)
        max_interval = max(debounce, settings.AUCTION_REBUILD_MAX_INTERVAL_SECONDS)
        # Absorb a burst: reset the quiet window on each new request, but never
        # wait longer than max_interval since the first request in this batch.
        while True:
            _request_event.clear()
            try:
                await asyncio.wait_for(_request_event.wait(), timeout=debounce)
            except asyncio.TimeoutError:
                break
            if time.monotonic() - first_requested >= max_interval:
                break
        datasets = sorted(_pending) or [PRIMARY_DATASET]
        _pending.clear()
        for dataset in datasets:
            job = contribution_processing.auction_job(dataset)
            seq = await asyncio.to_thread(contribution_processing.snapshot_seq, job)
            try:
                result = await rebuild_now(dataset)
                # Release any residual encode/merge graph and hand the freed heap
                # back to the OS — glibc otherwise keeps it in-arena and RSS ratchets
                # up across rebuilds.
                reclaim()
                logger.info("[auction-rebuild] published %s", result)
                await asyncio.to_thread(contribution_processing.mark_handled, job, seq)
            except Exception as exc:  # noqa: BLE001 — never crash the worker loop
                logger.warning(
                    "[auction-rebuild] %s failed (will retry on next request): %s", dataset, exc
                )
                await asyncio.to_thread(contribution_processing.mark_failed, job, str(exc))


def request_rebuild(dataset: str = PRIMARY_DATASET) -> None:
    """Request a rebuild of ``dataset`` (non-blocking, best-effort). Queued in
    Postgres so the processing instance picks it up; on the processor itself the
    local coalescer is signalled directly. Must be called on the event loop."""
    job = contribution_processing.auction_job(dataset)
    contribution_processing.request(job, lambda: signal_local(dataset))


def signal_local(dataset: str = PRIMARY_DATASET) -> None:
    """Signal this process's coalescer that ``dataset`` needs a rebuild. Must be
    called on the event loop."""
    if _request_event is not None:
        _pending.add(dataset)
        _request_event.set()


def start() -> None:
    """Start the background coalescer. Call once from the app lifespan."""
    global _request_event, _worker_task
    if _worker_task is not None:
        return
    _request_event = asyncio.Event()
    _worker_task = asyncio.create_task(_worker())


async def stop() -> None:
    global _worker_task
    if _worker_task is not None:
        _worker_task.cancel()
        try:
            await _worker_task
        except (asyncio.CancelledError, Exception):  # noqa: BLE001
            pass
        _worker_task = None
