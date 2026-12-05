"""Admin endpoints for distributing pre-configured VSProxy builds.

Workflow
--------
1. ``POST /admin/program-downloads/build/upload-url`` — mint a presigned R2
   PUT URL so the browser can upload the compiled ``VSProxy.exe`` (built
   locally with its non-secret baked args) straight to storage.
2. ``POST /admin/program-downloads/build/finalize`` — register the uploaded
   object as the new *current* build.
3. ``POST /admin/program-downloads`` — mint a per-recipient license + an API
   key carrying the ``map_features_publish`` permission, and return a friendly
   ``FRONTEND_BASE_URL/download/<token>`` link. The recipient's zip (assembled
   on download, see ``public_program_download.py``) ships the exe plus
   ``license.key`` + ``publish.key`` next to it.

All routes require the env-var admin key (``require_admin``). The generated
license mirrors the options of ``POST /admin/licenses`` — the ``label`` is the
key field for tracking *who* a link was handed to.
"""

from __future__ import annotations

import logging
import re
import secrets
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from ..auth import require_admin, require_publish_token
from ..config import settings
from ..core import accounts_db
from ..core import database as db
from ..core import r2_storage


logger = logging.getLogger("uvicorn.error")
router = APIRouter(prefix="/admin/program-downloads", tags=["admin-program"])

_LABEL_MAX_LEN = 200
_NOTES_MAX_LEN = 1000
# Permission granted to every key minted here — the VSProxy map-export ingest.
_MAP_FEATURES_PERMISSION = "map_features_publish"
# Presigned PUT lifetime for the browser → R2 build upload.
_UPLOAD_URL_TTL_SECONDS = 15 * 60
# Hard ceiling on the declared build size (self-contained single-file exe is
# well under this; guards against a bogus finalize registering a huge object).
_MAX_BUILD_BYTES = 300 * 1024 * 1024
# Platforms we publish a build for. Values match the .NET runtime identifiers
# the publish script and the VSProxy client report.
_ALLOWED_PLATFORMS = ("win-x64", "linux-x64")
# Editable version-gate keys held in the program_settings table.
_GATE_KEYS = (
    "min_supported_version",
    "blocked_message",
    "update_message",
    "cleared_game_version",
    "uncleared_version_message",
)
# Vintage Story game version, e.g. "1.22.7" or "1.23.0-rc.1".
_GAME_VERSION_RE = re.compile(r"^\d+(\.\d+){1,3}(-[0-9A-Za-z.]+)?$")


def _default_filename(platform: str) -> str:
    return "VSProxy.exe" if platform.startswith("win") else "VSProxy"


def _latest_raw_url(request: Request, platform: str) -> str:
    """Public, unauthenticated raw-exe URL the VSProxy auto-updater downloads."""
    base = settings.PUBLIC_BASE_URL or str(request.base_url).rstrip("/")
    return f"{base}/api/public/program/latest/{platform}"


def _iso(dt: Optional[datetime]) -> Optional[str]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat()


def _download_url(request: Request, token: str) -> str:
    """Friendly, frontend-facing URL a recipient opens to fetch their build."""
    base = (
        settings.FRONTEND_BASE_URL
        or settings.PUBLIC_BASE_URL
        or str(request.base_url).rstrip("/")
    )
    return f"{base}/download/{token}"


def _serialize_build(build: Optional[dict]) -> Optional[dict]:
    if not build:
        return None
    return {
        "id": build["id"],
        "platform": build.get("platform"),
        "original_filename": build.get("original_filename"),
        "version_label": build.get("version_label"),
        "size_bytes": build.get("size_bytes"),
        "sha256": build.get("sha256"),
        "uploaded_at": _iso(build.get("uploaded_at")),
        "is_current": bool(build.get("is_current")),
        "r2_deleted": bool(build.get("r2_deleted")),
    }


def _serialize_link(
    link: dict,
    *,
    request: Optional[Request] = None,
    build: Optional[dict] = None,
) -> dict:
    now = datetime.now(timezone.utc)
    expires_at = link.get("expires_at")
    revoked_at = link.get("revoked_at")
    if revoked_at is not None:
        status = "revoked"
    elif expires_at is not None and expires_at <= now:
        status = "expired"
    else:
        status = "active"
    out = {
        "id": link["id"],
        "token": link["token"],
        "label": link.get("label"),
        "license_code": link.get("license_code"),
        "api_key": link.get("api_key"),
        "max_activations": link.get("max_activations"),
        "expires_at": _iso(expires_at),
        "notes": link.get("notes"),
        "created_at": _iso(link.get("created_at")),
        "revoked_at": _iso(revoked_at),
        "redeem_count": int(link.get("redeem_count") or 0),
        "success_count": int(link.get("success_count") or 0),
        "last_redeem_at": _iso(link.get("last_redeem_at")),
        "status": status,
        "build_filename": (build or {}).get("original_filename"),
        "active_activations": int(link.get("active_activations") or 0),
        "over_limit_attempts": int(link.get("over_limit_attempts") or 0),
        "include_keys": bool(link.get("include_keys", True)),
    }
    if request is not None:
        out["url"] = _download_url(request, link["token"])
    return out


# ---------------------------------------------------------------------------
# Build upload
# ---------------------------------------------------------------------------
class BuildUploadUrlBody(BaseModel):
    filename: str = Field(..., max_length=260)
    platform: str = Field("win-x64", max_length=32)


@router.post("/build/upload-url")
async def create_build_upload_url(
    body: BuildUploadUrlBody, _pub: str = Depends(require_publish_token)
):
    if body.platform not in _ALLOWED_PLATFORMS:
        raise HTTPException(status_code=400, detail="invalid_platform")
    # Opaque, unguessable object key so a leaked URL can't enumerate builds.
    token = secrets.token_urlsafe(16)
    r2_key = f"program/builds/{body.platform}/{token}.bin"
    try:
        upload_url = r2_storage.generate_presigned_upload_url(
            r2_key,
            expires_seconds=_UPLOAD_URL_TTL_SECONDS,
            content_type="application/octet-stream",
        )
    except Exception as exc:
        logger.exception("program build upload-url failed")
        raise HTTPException(status_code=500, detail="presign_failed") from exc
    return {
        "token": token,
        "r2_key": r2_key,
        "upload_url": upload_url,
        "content_type": "application/octet-stream",
        "expires_in": _UPLOAD_URL_TTL_SECONDS,
    }


class BuildFinalizeBody(BaseModel):
    r2_key: str = Field(..., max_length=300)
    platform: str = Field("win-x64", max_length=32)
    original_filename: Optional[str] = Field(None, max_length=260)
    version_label: Optional[str] = Field(None, max_length=100)
    sha256: Optional[str] = Field(None, max_length=64)


@router.post("/build/finalize")
async def finalize_build(
    body: BuildFinalizeBody, _pub: str = Depends(require_publish_token)
):
    if body.platform not in _ALLOWED_PLATFORMS:
        raise HTTPException(status_code=400, detail="invalid_platform")
    # Only accept keys we minted, to stop a finalize pointing at an arbitrary
    # object elsewhere in the bucket.
    if not body.r2_key.startswith(f"program/builds/{body.platform}/"):
        raise HTTPException(status_code=400, detail="invalid_r2_key")
    try:
        size_bytes = r2_storage.get_object_size(body.r2_key)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="upload_not_found")
    if size_bytes <= 0:
        raise HTTPException(status_code=400, detail="upload_empty")
    if size_bytes > _MAX_BUILD_BYTES:
        raise HTTPException(status_code=413, detail="upload_too_large")

    result = db.create_program_build(
        body.r2_key,
        platform=body.platform,
        original_filename=(body.original_filename or _default_filename(body.platform)),
        version_label=body.version_label,
        size_bytes=size_bytes,
        sha256=body.sha256,
        uploaded_by=None,
    )
    build = result["build"]
    previous = result["previous"]
    # Purge the superseded blob from R2 but keep its audit row (with size +
    # sha256) so a compromised version stays traceable.
    if previous and previous.get("r2_key") and not previous.get("r2_deleted"):
        try:
            r2_storage.delete_object(previous["r2_key"])
            db.mark_program_build_r2_deleted(previous["id"])
        except Exception:
            logger.exception(
                "program build: failed to purge superseded blob %s",
                previous.get("r2_key"),
            )

    # Actor is the publish token (a machine), not an admin key → null actor.
    accounts_db.audit_log(
        "",
        "program.build_upload",
        target=body.r2_key,
        metadata={
            "build_id": build["id"],
            "platform": body.platform,
            "filename": body.original_filename,
            "version": body.version_label,
            "size_bytes": size_bytes,
            "superseded_build_id": (previous or {}).get("id"),
        },
        admin_key_id="",
    )
    return {"build": _serialize_build(build)}


@router.get("/build")
async def get_current_builds(_admin: str = Depends(require_admin)):
    """Current build per platform, keyed by runtime identifier."""
    current = {b.get("platform"): b for b in db.list_current_program_builds()}
    return {
        "builds": {
            p: _serialize_build(current.get(p)) for p in _ALLOWED_PLATFORMS
        }
    }


@router.get("/builds")
async def list_build_history(
    platform: Optional[str] = Query(None, max_length=32),
    offset: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=200),
    _admin: str = Depends(require_admin),
):
    if platform is not None and platform not in _ALLOWED_PLATFORMS:
        raise HTTPException(status_code=400, detail="invalid_platform")
    result = db.list_program_builds(platform=platform, offset=offset, limit=limit)
    items = [_serialize_build(b) for b in result["items"]]
    total = result["total"]
    next_offset = offset + len(items) if offset + len(items) < total else None
    return {"builds": items, "total": total, "next_offset": next_offset}


# ---------------------------------------------------------------------------
# Version gate (client min-version block + auto-update messages)
# ---------------------------------------------------------------------------
class VersionGateBody(BaseModel):
    min_supported_version: Optional[str] = Field(None, max_length=64)
    blocked_message: Optional[str] = Field(None, max_length=500)
    update_message: Optional[str] = Field(None, max_length=500)
    # Highest Vintage Story game version (installed client and TOPS server) the
    # team has verified VSProxy is safe on. Clients prompt Continue/Abort above it.
    cleared_game_version: Optional[str] = Field(None, max_length=64)
    uncleared_version_message: Optional[str] = Field(None, max_length=500)
    # Master switch for the clearance check; off keeps the cleared version stored
    # but stops signing it into license tokens, so clients skip the check.
    game_version_check_enabled: Optional[bool] = None


def game_version_check_enabled(stored: dict) -> bool:
    """Clearance check switch from program_settings; unset means enabled."""
    return (stored.get("game_version_check_enabled") or "").strip().lower() != "false"


def _serialize_gate(request: Request) -> dict:
    stored = db.get_program_settings()
    current = {b.get("platform"): b for b in db.list_current_program_builds()}
    return {
        "min_supported_version": stored.get("min_supported_version") or "",
        "blocked_message": stored.get("blocked_message") or "",
        "update_message": stored.get("update_message") or "",
        "cleared_game_version": stored.get("cleared_game_version") or "",
        "uncleared_version_message": stored.get("uncleared_version_message") or "",
        "game_version_check_enabled": game_version_check_enabled(stored),
        # Read-only, auto-derived from the latest published build per platform.
        "latest": {
            p: (
                {
                    "version_label": current[p].get("version_label"),
                    "size_bytes": current[p].get("size_bytes"),
                    "uploaded_at": _iso(current[p].get("uploaded_at")),
                    "update_url": _latest_raw_url(request, p),
                }
                if p in current
                else None
            )
            for p in _ALLOWED_PLATFORMS
        },
    }


@router.get("/version-gate")
async def get_version_gate(request: Request, _admin: str = Depends(require_admin)):
    return _serialize_gate(request)


@router.put("/version-gate")
async def set_version_gate(
    body: VersionGateBody, request: Request, admin_key: str = Depends(require_admin)
):
    cleared = (body.cleared_game_version or "").strip()
    if cleared and not _GAME_VERSION_RE.match(cleared):
        raise HTTPException(status_code=400, detail="invalid_cleared_game_version")
    # Only keys present in the request are written (blank clears), so an older
    # admin UI that doesn't know a field can't wipe it.
    values = {k: getattr(body, k) for k in _GATE_KEYS if k in body.model_fields_set}
    if body.game_version_check_enabled is not None:
        values["game_version_check_enabled"] = (
            "true" if body.game_version_check_enabled else "false"
        )
    db.set_program_settings(values, updated_by=admin_key)
    accounts_db.audit_log(
        admin_key,
        "program.set_version_gate",
        target="version-gate",
        metadata={
            k: (values[k] or "").strip()
            for k in (
                "min_supported_version",
                "cleared_game_version",
                "game_version_check_enabled",
            )
            if k in values
        },
    )
    return _serialize_gate(request)


# ---------------------------------------------------------------------------
# Link generation
# ---------------------------------------------------------------------------
class CreateLinkBody(BaseModel):
    label: Optional[str] = Field(None, max_length=_LABEL_MAX_LEN)
    max_activations: int = Field(2, ge=1, le=20)
    expires_at: Optional[datetime] = None
    notes: Optional[str] = Field(None, max_length=_NOTES_MAX_LEN)
    # When false, the link is an "update only" link: the zip ships just the exe,
    # with no minted license / API key (nothing to activate or track).
    include_keys: bool = True


@router.post("")
async def create_download_link(
    body: CreateLinkBody, request: Request, admin_key: str = Depends(require_admin)
):
    if not db.list_current_program_builds():
        raise HTTPException(
            status_code=409,
            detail={
                "code": "no_build",
                "message": "Publish a VSProxy build before generating links.",
            },
        )

    label = (body.label or "").strip() or None

    license_code: Optional[str] = None
    api_key: Optional[str] = None
    if body.include_keys:
        # 1. Mint the API key and grant the map-export publish permission.
        api_key = secrets.token_urlsafe(32)
        key_row = db.create_api_key(
            api_key,
            name=f"VSProxy map-export — {label or 'unlabelled'}",
            permissions="contribute",
            consume_once=False,
        )
        if not db.set_api_key_extra_permission(
            api_key, _MAP_FEATURES_PERMISSION, True
        ):
            logger.warning(
                "program link: failed to grant %s to freshly minted key",
                _MAP_FEATURES_PERMISSION,
            )

        # 2. Mint the license, mapped to the key it contributes through so
        #    moderation views (e.g. the map-features audit) can label a
        #    contribution with this license's friendly label.
        license_code = "vsp_" + secrets.token_urlsafe(24)
        db.create_license(
            license_code,
            label,
            body.max_activations,
            body.expires_at,
            body.notes,
            api_key_id=str(key_row["id"]),
        )

    # 3. Record the link. Its expiry tracks the license expiry (may be None).
    #    Links are platform-agnostic — the recipient chooses win/linux at
    #    download time and always gets that platform's current build.
    token = secrets.token_urlsafe(24)
    link = db.create_program_download_link(
        token=token,
        label=label,
        license_code=license_code,
        api_key=api_key,
        build_id=None,
        max_activations=body.max_activations,
        expires_at=body.expires_at,
        notes=body.notes,
        created_by=admin_key,
        include_keys=body.include_keys,
    )
    accounts_db.audit_log(
        admin_key,
        "program.create_download_link",
        target=label or token,
        metadata={
            "link_id": link["id"],
            "license_code": license_code,
            "include_keys": body.include_keys,
        },
    )
    return _serialize_link(link, request=request, build=None)


@router.get("")
async def list_download_links(
    request: Request,
    status: str = Query("all", pattern="^(all|active|expired|revoked)$"),
    q: Optional[str] = Query(None, max_length=200),
    min_machines: Optional[int] = Query(None, ge=0),
    max_machines: Optional[int] = Query(None, ge=0),
    offset: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=200),
    _admin: str = Depends(require_admin),
):
    result = db.list_program_download_links(
        status=status,
        q=(q or "").strip() or None,
        min_machines=min_machines,
        max_machines=max_machines,
        offset=offset,
        limit=limit,
    )
    rows = result["items"]
    builds: dict = {}

    def _build_for(bid):
        if bid is None:
            return None
        if bid not in builds:
            builds[bid] = db.get_program_build(bid)
        return builds[bid]

    links = [
        _serialize_link(r, request=request, build=_build_for(r.get("build_id")))
        for r in rows
    ]
    total = result["total"]
    next_offset = offset + len(links) if offset + len(links) < total else None
    return {"links": links, "total": total, "next_offset": next_offset}


@router.get("/{link_id}/redemptions")
async def list_link_redemptions(link_id: int, _admin: str = Depends(require_admin)):
    if not db.get_program_download_link(link_id):
        raise HTTPException(status_code=404, detail="link_not_found")
    rows = db.list_program_download_redemptions(link_id)
    return {
        "redemptions": [
            {
                "id": r["id"],
                "redeemed_at": _iso(r.get("redeemed_at")),
                "ip_hash_short": (r.get("ip_hash") or "")[:12] or None,
                "user_agent": r.get("user_agent"),
                "success": bool(r.get("success")),
                "failure_reason": r.get("failure_reason"),
            }
            for r in rows
        ]
    }


@router.delete("/{link_id}")
async def revoke_download_link(link_id: int, admin_key: str = Depends(require_admin)):
    existing = db.get_program_download_link(link_id)
    if not existing:
        raise HTTPException(status_code=404, detail="link_not_found")
    updated = db.revoke_program_download_link(link_id, admin_key)
    if updated is None:
        # Already revoked — idempotent.
        return {"revoked": False, "link": _serialize_link(existing)}
    accounts_db.audit_log(
        admin_key,
        "program.revoke_download_link",
        target=existing.get("label") or existing["token"],
        metadata={"link_id": link_id},
    )
    return {"revoked": True, "link": _serialize_link(updated)}
