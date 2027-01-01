"""Admin endpoints for two additional crowd-sourced / upstream data backups.

* ``/admin/map-features-rapids`` — list / snapshot / restore the merged
  ``map-features.rapids.json`` list (mirrors the map-features-traders flow).
* ``/admin/tops-translocators`` — list / snapshot the upstream TOPS
  translocators + landmarks geojson exports. There is intentionally no
  restore/download: the data is only ever fetched fresh from the upstream
  host and stored as a backup in case that host goes down.
* ``/admin/map-features-broken-translocators``, ``/admin/map-features-player-claims``
  and ``/admin/auction-raw`` — list / snapshot only (no restore). These are
  mounted under ``/admin`` through ``admin_settings.router``.

All endpoints require the admin API key.
"""

from __future__ import annotations

import asyncio
import logging

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from ..auth import require_admin, require_admin_passkey
from ..tasks import weekly_backup


logger = logging.getLogger("uvicorn.error")

rapids_router = APIRouter(
    prefix="/admin/map-features-rapids", tags=["admin-map-features-rapids"]
)
tops_translocators_router = APIRouter(
    prefix="/admin/tops-translocators", tags=["admin-tops-translocators"]
)


class RestoreBackupBody(BaseModel):
    key: str
    confirm: bool = False


# ---------------------------------------------------------------------------
# Merged map-features rapids list
# ---------------------------------------------------------------------------


@rapids_router.get("/backups")
async def list_rapids_backups(_: str = Depends(require_admin)) -> dict:
    backups = await asyncio.to_thread(weekly_backup.list_map_features_rapids_backups)
    return {"backups": backups}


@rapids_router.post("/backups/create")
async def create_rapids_backup(_: str = Depends(require_admin)) -> dict:
    try:
        key = await asyncio.to_thread(
            weekly_backup.create_manual_map_features_rapids_snapshot
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return {"key": key}


@rapids_router.post("/backups/restore")
async def restore_rapids_backup(
    body: RestoreBackupBody,
    _: str = Depends(require_admin_passkey),
) -> dict:
    if not body.confirm:
        raise HTTPException(
            status_code=400,
            detail="confirm must be true — restore overwrites the live file",
        )
    try:
        return await asyncio.to_thread(
            weekly_backup.restore_map_features_rapids_from_backup, body.key
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


# ---------------------------------------------------------------------------
# Upstream TOPS translocators + landmarks geojson (list + snapshot only)
# ---------------------------------------------------------------------------


@tops_translocators_router.get("/backups")
async def list_tops_translocators_backups(_: str = Depends(require_admin)) -> dict:
    def _list_both() -> list:
        rows = (
            weekly_backup.list_tops_translocators_backups()
            + weekly_backup.list_tops_landmarks_backups()
        )
        rows.sort(key=lambda r: r["last_modified"] or "", reverse=True)
        return rows

    backups = await asyncio.to_thread(_list_both)
    return {"backups": backups}


@tops_translocators_router.post("/backups/create")
async def create_tops_translocators_backup(_: str = Depends(require_admin)) -> dict:
    """Snapshot both TOPS exports. Fails only if neither could be fetched."""
    keys: dict = {}
    errors: list = []
    for kind, create in (
        ("translocators", weekly_backup.create_manual_tops_translocators_snapshot),
        ("landmarks", weekly_backup.create_manual_tops_landmarks_snapshot),
    ):
        try:
            keys[kind] = await asyncio.to_thread(create)
        except Exception as exc:  # noqa: BLE001 - upstream fetch can fail many ways
            logger.warning("admin tops-%s: snapshot failed: %r", kind, exc)
            errors.append(kind)
    if not keys:
        raise HTTPException(status_code=502, detail="upstream fetch failed")
    return {
        "key": keys.get("translocators") or keys.get("landmarks"),
        "keys": keys,
        "failed": errors,
    }


# ---------------------------------------------------------------------------
# Broken translocators / player claims / auction raw data (list + manual
# snapshot only, no restore). Mounted under ``/admin`` via admin_settings.
# ---------------------------------------------------------------------------

backup_categories_router = APIRouter(tags=["admin-backup-categories"])


@backup_categories_router.get("/map-features-broken-translocators/backups")
async def list_broken_tls_backups(_: str = Depends(require_admin)) -> dict:
    backups = await asyncio.to_thread(weekly_backup.list_map_features_broken_tls_backups)
    return {"backups": backups}


@backup_categories_router.post("/map-features-broken-translocators/backups/create")
async def create_broken_tls_backup(_: str = Depends(require_admin)) -> dict:
    try:
        key = await asyncio.to_thread(
            weekly_backup.create_manual_map_features_broken_tls_snapshot
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return {"key": key}


@backup_categories_router.get("/map-features-player-claims/backups")
async def list_player_claims_backups(_: str = Depends(require_admin)) -> dict:
    backups = await asyncio.to_thread(weekly_backup.list_map_features_player_claims_backups)
    return {"backups": backups}


@backup_categories_router.post("/map-features-player-claims/backups/create")
async def create_player_claims_backup(_: str = Depends(require_admin)) -> dict:
    try:
        key = await asyncio.to_thread(
            weekly_backup.create_manual_map_features_player_claims_snapshot
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return {"key": key}


@backup_categories_router.get("/auction-raw/backups")
async def list_auction_raw_backups(_: str = Depends(require_admin)) -> dict:
    backups = await asyncio.to_thread(weekly_backup.list_auction_raw_backups)
    return {"backups": backups}


@backup_categories_router.post("/auction-raw/backups/create")
async def create_auction_raw_backup(_: str = Depends(require_admin)) -> dict:
    try:
        key = await asyncio.to_thread(weekly_backup.create_manual_auction_raw_snapshot)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    return {"key": key}
