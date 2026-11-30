"""Admin endpoints for browser fingerprints (observe + manual ban only).

GET    /api/admin/users/{api_key}/fingerprints            — the key's fingerprints + linked keys
GET    /api/admin/users/{api_key}/fingerprint-ban-preview — blast radius of a fingerprint ban
POST   /api/admin/users/{api_key}/fingerprint-ban         — ban the key's fingerprints
GET    /api/admin/fingerprint-bans                        — list bans
DELETE /api/admin/fingerprint-bans/{fp_hash}              — lift a ban

Linking is *never* enforced automatically. A ban blocks new invite-key claims
from that browser and (optionally) revokes the keys linked to it. Fingerprints
can collide between identical devices, so always review the preview first.

"Linked" means a key was seen with the same full fingerprint (``match =
"fingerprint"``). Keys that share only the coarse hardware digest *and* an IP
hash are listed separately (``match = "hardware_ip"``) as weaker evidence and
are never revoked by a ban.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional

import psycopg2.extras
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from ..auth import require_admin, resolve_key_id
from ..config import settings
from ..core import accounts_db, api_key_cache
from ..core import database as db


router = APIRouter(prefix="/admin", tags=["admin-fingerprints"])

VALID_FP_BAN_REASONS = {"spam", "abuse", "duplicate_account", "ban_evasion", "other"}


class FingerprintBanRequest(BaseModel):
    reason_code: str = Field(..., description="One of VALID_FP_BAN_REASONS")
    note: Optional[str] = Field(None, max_length=2000)
    duration_days: Optional[int] = Field(None, ge=1, le=3650)
    revoke_linked_keys: bool = True


def _iso(value) -> Optional[str]:
    return value.isoformat() if value is not None and hasattr(value, "isoformat") else value


def _ensure_db() -> None:
    if not db.is_available():
        raise HTTPException(status_code=503, detail="Database not configured")


def _key_id_or_404(api_key: str) -> str:
    key_id = resolve_key_id(api_key)
    if key_id is None:
        raise HTTPException(status_code=404, detail="API key not found")
    return str(key_id)


def _fingerprints_for(cur, key_id: str) -> List[dict]:
    cur.execute(
        """SELECT s.fp_hash,
                  MIN(s.first_seen_at) AS first_seen,
                  MAX(s.last_seen_at) AS last_seen,
                  SUM(s.hits)::int AS hits,
                  (SELECT COUNT(DISTINCT NULLIF(o.api_key_id, ''))
                     FROM fingerprint_sightings o
                    WHERE o.fp_hash = s.fp_hash)::int AS key_count,
                  EXISTS (SELECT 1 FROM fingerprint_bans b
                           WHERE b.fp_hash = s.fp_hash AND b.lifted_at IS NULL
                             AND (b.expires_at IS NULL OR b.expires_at > now())) AS banned
             FROM fingerprint_sightings s
            WHERE s.api_key_id = %s
         GROUP BY s.fp_hash
         ORDER BY last_seen DESC""",
        (key_id,),
    )
    return [
        {
            "fp_hash": r["fp_hash"],
            "fp": r["fp_hash"][:12],
            "first_seen": _iso(r["first_seen"]),
            "last_seen": _iso(r["last_seen"]),
            "hits": int(r["hits"] or 0),
            "key_count": int(r["key_count"] or 0),
            "banned": bool(r["banned"]),
        }
        for r in cur.fetchall()
    ]


def _linked_keys(cur, key_id: str) -> List[dict]:
    cur.execute(
        """WITH mine AS (
               SELECT DISTINCT fp_hash, fp_hw_hash, ip_hash
                 FROM fingerprint_sightings WHERE api_key_id = %(me)s
           ),
           strong AS (
               SELECT s.api_key_id, COUNT(DISTINCT s.fp_hash)::int AS shared,
                      MAX(s.last_seen_at) AS last_seen
                 FROM fingerprint_sightings s
                WHERE s.api_key_id NOT IN ('', %(me)s)
                  AND s.fp_hash IN (SELECT fp_hash FROM mine)
             GROUP BY s.api_key_id
           ),
           weak AS (
               SELECT s.api_key_id, COUNT(DISTINCT s.fp_hash)::int AS shared,
                      MAX(s.last_seen_at) AS last_seen
                 FROM fingerprint_sightings s
                 JOIN mine m ON m.fp_hw_hash = s.fp_hw_hash
                            AND m.ip_hash = s.ip_hash AND m.ip_hash <> ''
                WHERE s.api_key_id NOT IN ('', %(me)s)
                  AND s.api_key_id NOT IN (SELECT api_key_id FROM strong)
             GROUP BY s.api_key_id
           ),
           linked AS (
               SELECT api_key_id, shared, last_seen, 'fingerprint' AS match FROM strong
               UNION ALL
               SELECT api_key_id, shared, last_seen, 'hardware_ip' FROM weak
           )
           SELECT l.api_key_id, l.shared, l.last_seen, l.match,
                  ak.key AS api_key, ak.name, ak.created_at, ak.revoked,
                  COALESCE(ak.is_admin, FALSE) AS is_admin,
                  u.display_name, u.deleted_at
             FROM linked l
             LEFT JOIN api_keys ak ON ak.id::text = l.api_key_id
             LEFT JOIN users u ON u.api_key_id = ak.id
         ORDER BY (l.match = 'fingerprint') DESC, l.last_seen DESC""",
        {"me": key_id},
    )
    return [
        {
            "api_key_id": r["api_key_id"],
            "api_key": r["api_key"],
            "name": r["name"],
            "display_name": r["display_name"],
            "created_at": _iso(r["created_at"]),
            "last_seen": _iso(r["last_seen"]),
            "revoked": bool(r["revoked"]),
            "deleted": r["deleted_at"] is not None,
            "is_admin": bool(r["is_admin"]),
            "match": r["match"],
            "shared_fingerprints": int(r["shared"] or 0),
        }
        for r in cur.fetchall()
    ]


@router.get("/users/{api_key}/fingerprints")
async def user_fingerprints(api_key: str, _: str = Depends(require_admin)) -> dict:
    _ensure_db()
    key_id = _key_id_or_404(api_key)
    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            return {
                "fingerprints": _fingerprints_for(cur, key_id),
                "linked_keys": _linked_keys(cur, key_id),
            }


@router.get("/users/{api_key}/fingerprint-ban-preview")
async def fingerprint_ban_preview(api_key: str, _: str = Depends(require_admin)) -> dict:
    _ensure_db()
    key_id = _key_id_or_404(api_key)
    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            fps = _fingerprints_for(cur, key_id)
            linked = [k for k in _linked_keys(cur, key_id) if k["match"] == "fingerprint"]
    return {
        "fingerprints": fps,
        "affected_keys": [k for k in linked if not k["is_admin"]],
    }


@router.post("/users/{api_key}/fingerprint-ban")
async def fingerprint_ban(
    api_key: str,
    payload: FingerprintBanRequest,
    admin_key: str = Depends(require_admin),
) -> dict:
    if payload.reason_code not in VALID_FP_BAN_REASONS:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid reason_code. Must be one of {sorted(VALID_FP_BAN_REASONS)}",
        )
    _ensure_db()
    key_id = _key_id_or_404(api_key)
    duration_days = payload.duration_days or settings.IP_BAN_DEFAULT_DAYS
    expires_at = datetime.now(timezone.utc) + timedelta(days=duration_days)

    revoked_keys: List[str] = []
    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            fps = _fingerprints_for(cur, key_id)
            if not fps:
                raise HTTPException(status_code=400, detail="No fingerprints recorded for this key")
            for fp in fps:
                cur.execute(
                    """INSERT INTO fingerprint_bans
                            (fp_hash, reason, note, source_api_key_id, expires_at)
                       VALUES (%s, %s, %s, %s, %s)
                       ON CONFLICT (fp_hash) DO UPDATE
                          SET reason = EXCLUDED.reason, note = EXCLUDED.note,
                              source_api_key_id = EXCLUDED.source_api_key_id,
                              created_at = now(), expires_at = EXCLUDED.expires_at,
                              lifted_at = NULL""",
                    (fp["fp_hash"], payload.reason_code, payload.note, key_id, expires_at),
                )
            if payload.revoke_linked_keys:
                targets = [key_id] + [
                    k["api_key_id"] for k in _linked_keys(cur, key_id) if k["match"] == "fingerprint"
                ]
                cur.execute(
                    """UPDATE api_keys SET revoked = TRUE
                        WHERE id::text = ANY(%s)
                          AND NOT COALESCE(is_admin, FALSE)
                          AND NOT revoked
                    RETURNING key""",
                    (targets,),
                )
                revoked_keys = [r["key"] for r in cur.fetchall()]

    for key in revoked_keys:
        if key == settings.ADMIN_API_KEY:
            continue
        api_key_cache.invalidate(key)

    accounts_db.audit_log(
        admin_key, "ban_fingerprint",
        target=api_key,
        metadata={
            "reason_code": payload.reason_code,
            "fingerprints": [fp["fp"] for fp in fps],
            "revoked_keys": len(revoked_keys),
            "expires_at": expires_at.isoformat(),
        },
    )
    return {
        "banned_fingerprints": len(fps),
        "revoked_keys": len(revoked_keys),
        "expires_at": expires_at.isoformat(),
    }


@router.get("/fingerprint-bans")
async def list_fingerprint_bans(
    include_inactive: bool = False,
    limit: int = Query(100, ge=1, le=500),
    _: str = Depends(require_admin),
) -> dict:
    _ensure_db()
    where = "" if include_inactive else (
        "WHERE b.lifted_at IS NULL AND (b.expires_at IS NULL OR b.expires_at > now())"
    )
    with db.get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"""SELECT b.*, u.display_name AS source_display_name
                       FROM fingerprint_bans b
                       LEFT JOIN users u ON u.api_key_id::text = b.source_api_key_id
                       {where}
                   ORDER BY b.created_at DESC
                      LIMIT %s""",
                (int(limit),),
            )
            rows = cur.fetchall()
    bans: List[Dict] = []
    for r in rows:
        bans.append(
            {
                "fp_hash": r["fp_hash"],
                "fp": r["fp_hash"][:12],
                "reason": r["reason"],
                "note": r["note"],
                "source_display_name": r["source_display_name"],
                "created_at": _iso(r["created_at"]),
                "expires_at": _iso(r["expires_at"]),
                "lifted_at": _iso(r["lifted_at"]),
            }
        )
    return {"bans": bans}


@router.delete("/fingerprint-bans/{fp_hash}")
async def lift_fingerprint_ban(fp_hash: str, admin_key: str = Depends(require_admin)) -> dict:
    """Lift a ban. Keys revoked by it stay revoked (reactivate them from the
    user page if appropriate)."""
    _ensure_db()
    with db.get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """UPDATE fingerprint_bans SET lifted_at = now()
                    WHERE fp_hash = %s AND lifted_at IS NULL""",
                (fp_hash,),
            )
            if not cur.rowcount:
                raise HTTPException(status_code=404, detail="Ban not found")
    accounts_db.audit_log(admin_key, "unban_fingerprint", target=fp_hash[:12])
    return {"ok": True}
