"""Application settings loaded from environment variables."""

import os
from pathlib import Path
from typing import List, Optional

from dotenv import dotenv_values, load_dotenv

# Load env file from the backend directory based on APP_ENV.
#   APP_ENV=local -> .env.local   (default)
#   APP_ENV=prod  -> .env.prod
#
# APP_ENV resolution order (first hit wins):
#   1. Real shell environment variable (e.g. `$env:APP_ENV='prod'`)
#   2. APP_ENV= line inside backend/.env  (acts as the local "default switch")
#   3. Hard-coded fallback: "local"
_BACKEND_DIR = Path(__file__).resolve().parent.parent
_DEFAULT_ENV_FILE = _BACKEND_DIR / ".env"

_APP_ENV = os.environ.get("APP_ENV")
if not _APP_ENV and _DEFAULT_ENV_FILE.exists():
    # Peek at .env without mutating os.environ so we can find APP_ENV
    # before deciding which env file to actually load.
    _APP_ENV = (dotenv_values(_DEFAULT_ENV_FILE).get("APP_ENV") or "").strip()
_APP_ENV = (_APP_ENV or "local").strip().lower()

print(f"Loading environment variables for APP_ENV='{_APP_ENV}'...")
_env_file = _BACKEND_DIR / f".env.{_APP_ENV}"
if not _env_file.exists():
    _env_file = _DEFAULT_ENV_FILE
load_dotenv(_env_file, override=True)


class Settings:
    """Central configuration — reads from env vars with sensible defaults."""

    # Deployment environment, resolved in the module header above from APP_ENV
    # / the selected .env file. ``"local"`` (default) or ``"prod"``.
    APP_ENV: str = _APP_ENV
    IS_PRODUCTION: bool = _APP_ENV == "prod"

    # Comma-separated list of valid API keys
    API_KEYS: List[str] = [
        k.strip()
        for k in os.environ.get("API_KEYS", "").split(",")
        if k.strip()
    ]

    # Rate limiting
    RATE_LIMIT_MAX: int = int(os.environ.get("RATE_LIMIT_MAX", "5"))
    RATE_LIMIT_WINDOW: int = int(os.environ.get("RATE_LIMIT_WINDOW", "3600"))  # seconds

    # CORS
    ALLOWED_ORIGINS: List[str] = [
        o.strip().rstrip("/")
        for o in os.environ.get("ALLOWED_ORIGINS", "http://localhost:5173").split(",")
        if o.strip()
    ]
    ALLOWED_ORIGIN_REGEX: Optional[str] = os.environ.get("ALLOWED_ORIGIN_REGEX", "").strip() or None

    # Upload limit (bytes). Default 15 GiB. Files >5 GiB MUST go through the
    # multipart upload path (R2/S3 hard-cap single PUTs at 5 GiB); the
    # frontend switches automatically above ~4 GiB.
    MAX_UPLOAD_SIZE: int = int(os.environ.get("MAX_UPLOAD_SIZE", str(15 * 1024 * 1024 * 1024)))  # 15 GiB

    # Map render limit (pixels) to bound RGBA buffer size in memory
    MAP_RENDER_MAX_DIM: int = int(os.environ.get("MAP_RENDER_MAX_DIM", "8192"))

    # Contribute feature
    CONTRIBUTE_MAP_ID: str = os.environ.get(
        "CONTRIBUTE_MAP_ID", "48bd1c98-4ee0-414a-b584-a3628278d99d"
    )
    CONTRIBUTE_DATA_DIR: str = os.environ.get(
        "CONTRIBUTE_DATA_DIR",
        str(Path(__file__).resolve().parent.parent / "contribute-data"),
    )
    ADMIN_API_KEY: str = os.environ.get("ADMIN_API_KEY", "")

    # Kill-switch: the terrain webmap is now served from an external API and
    # contributions are disabled. When true, the app deletes any cached
    # combined-map .db artefacts at startup and skips every map/contribution
    # background worker. Auction ingest is unaffected.
    MAP_DATA_DISABLED: bool = os.environ.get(
        "MAP_DATA_DISABLED", "false"
    ).strip().lower() in ("1", "true", "yes", "on")

    # PEM PKCS#8 private key (P-256) used to sign VSProxy license tokens.
    # The client embeds the matching public key. Keep secret; never commit.
    LICENSE_SIGNING_PRIVATE_KEY: str = os.environ.get(
        "LICENSE_SIGNING_PRIVATE_KEY", ""
    ).replace("\\n", "\n")

    # VSProxy client version gating + auto-update advertisement. All optional;
    # empty values disable the corresponding behaviour. These are folded into the
    # signed license token so the client can trust them (and enforce them offline
    # from its cached token). Change them any time via the Railway dashboard —
    # they take effect on the next client activation/validate.
    #   * MIN_SUPPORTED_VERSION: clients strictly below this refuse to start.
    #   * LATEST_VERSION: clients below this are offered an (optional) update.
    #   * UPDATE_URL_WIN/LINUX: direct download of the published single-file build
    #     for that platform; the client picks by the platform it reports.
    #   * UPDATE_MESSAGE / BLOCKED_MESSAGE: human text shown on update / block.
    VSPROXY_MIN_SUPPORTED_VERSION: str = os.environ.get(
        "VSPROXY_MIN_SUPPORTED_VERSION", ""
    ).strip()
    VSPROXY_LATEST_VERSION: str = os.environ.get("VSPROXY_LATEST_VERSION", "").strip()
    VSPROXY_UPDATE_URL_WIN: str = os.environ.get("VSPROXY_UPDATE_URL_WIN", "").strip()
    VSPROXY_UPDATE_URL_LINUX: str = os.environ.get(
        "VSPROXY_UPDATE_URL_LINUX", ""
    ).strip()
    VSPROXY_UPDATE_MESSAGE: str = os.environ.get("VSPROXY_UPDATE_MESSAGE", "").strip()
    VSPROXY_BLOCKED_MESSAGE: str = os.environ.get(
        "VSPROXY_BLOCKED_MESSAGE", ""
    ).strip()

    # Dedicated machine secret for the headless build-publish endpoints
    # (deploy/publish.ps1). Separate from ADMIN_API_KEY so a CI/CLI publisher
    # never needs a WebAuthn session and can be rotated independently.
    PROGRAM_PUBLISH_TOKEN: str = os.environ.get("PROGRAM_PUBLISH_TOKEN", "").strip()

    # Per-contribution archived .db retention (days). Recent Contributions
    # grid previews are kept forever; these values govern only the
    # ``archived/<id>.db`` lifetime in R2 (used to power per-contribution
    # revert). Admin uploads get the longer window so the team can audit.
    HISTORY_RETENTION_DAYS: int = int(os.environ.get("HISTORY_RETENTION_DAYS", "14"))
    ADMIN_HISTORY_RETENTION_DAYS: int = int(
        os.environ.get("ADMIN_HISTORY_RETENTION_DAYS", "90")
    )
    # Hard limit on withdrawals per ISO calendar week per non-admin key.
    WITHDRAW_LIMIT_PER_WEEK: int = int(os.environ.get("WITHDRAW_LIMIT_PER_WEEK", "3"))
    # Background cleanup interval for the history sweeper (seconds).
    HISTORY_CLEANUP_INTERVAL_SECONDS: int = int(
        os.environ.get("HISTORY_CLEANUP_INTERVAL_SECONDS", str(24 * 60 * 60))
    )
    # How often the heavy-compute poller wakes up to check for pending
    # validation / match-score work. Cheap when there's nothing to do.
    HEAVY_COMPUTE_POLL_INTERVAL_SECONDS: int = int(
        os.environ.get("HEAVY_COMPUTE_POLL_INTERVAL_SECONDS", "30")
    )

    # Phase 4a — weekly backups of the combined map .db.
    # How many of each kind to retain in R2 (cleanup is application-side).
    BACKUP_KEEP_SCHEDULED: int = int(os.environ.get("BACKUP_KEEP_SCHEDULED", "4"))
    BACKUP_KEEP_MANUAL: int = int(os.environ.get("BACKUP_KEEP_MANUAL", "8"))
    # How often the scheduler thread wakes up to check whether a new ISO week
    # has begun. Hourly is plenty — a snapshot fires at most once per week.
    BACKUP_CHECK_INTERVAL_SECONDS: int = int(
        os.environ.get("BACKUP_CHECK_INTERVAL_SECONDS", str(60 * 60))
    )
    # Externally visible base URL of the backend API (e.g. ``https://api.example.com``).
    # Used to render shareable backup-download links. When empty, the create
    # endpoint falls back to the request's own base URL.
    PUBLIC_BASE_URL: str = os.environ.get("PUBLIC_BASE_URL", "").strip().rstrip("/")

    # Externally visible base URL of the FRONTEND (e.g. ``https://vs-waypoints.example.com``).
    # Used to render friendly program-download links that point at the SPA
    # ``/download/<token>`` page instead of the raw backend API. Falls back to
    # ``PUBLIC_BASE_URL`` and then the request's own base URL when empty.
    FRONTEND_BASE_URL: str = os.environ.get("FRONTEND_BASE_URL", "").strip().rstrip("/")

    # --- Multi-instance coordination (leader election + geojson lock) ---
    # Whether this instance should run scheduled jobs (weekly backup,
    # history cleanup) that write shared R2 keys:
    #   "auto"   — compete for leadership, only the leader runs them
    #              (recommended for production deployments).
    #   "always" — fire them regardless of leadership (legacy single-
    #              instance behaviour).
    #   "never"  — never fire them. Set this on a local dev / map-render
    #              instance that points at production Postgres + R2 so it
    #              cannot race the production scheduler.
    RUN_SCHEDULED_JOBS: str = os.environ.get("RUN_SCHEDULED_JOBS", "auto").strip().lower()
    # Human-readable label for this instance (shown in admin diagnostics
    # and used as the ``instance_label`` recorded on the leader-election
    # lease row). Defaults to ``<hostname>:<pid>`` when empty.
    INSTANCE_LABEL: str = os.environ.get("INSTANCE_LABEL", "").strip()

    # --- Contribution processing (VSProxy / VsAuctionExport uploads) ---
    # Whether this instance may parse, merge and publish the big auction +
    # map-features contributions. Instances with this off still ACCEPT uploads:
    # they store the raw gzipped body in a private R2 inbox and queue the work in
    # Postgres for the processing instance. Set it to false on small hosts that
    # would run out of memory. When several instances have it on, a Postgres
    # lease picks one active processor.
    PROCESS_CONTRIBUTIONS: bool = os.environ.get(
        "PROCESS_CONTRIBUTIONS", "true"
    ).strip().lower() not in ("0", "false", "no", "off")
    # How often the processor polls the work queue (seconds).
    CONTRIBUTION_POLL_SECONDS: int = max(
        2, int(os.environ.get("CONTRIBUTION_POLL_SECONDS", "15"))
    )
    # How often the processor also lists the R2 inboxes directly, as a safety net
    # for work whose queue row was lost (e.g. the database was down at upload).
    CONTRIBUTION_INBOX_SWEEP_SECONDS: int = max(
        30, int(os.environ.get("CONTRIBUTION_INBOX_SWEEP_SECONDS", "600"))
    )
    # Largest map-features DELTA a non-processing instance parses itself. A bigger
    # one answers 409 so the client sends a full snapshot, which goes to the inbox.
    CONTRIBUTION_LIGHT_MAX_BODY_BYTES: int = int(
        os.environ.get("CONTRIBUTION_LIGHT_MAX_BODY_BYTES", str(2 * 1024 * 1024))
    )

    # --- Phase 4b: per-contribution revert ---
    # How long after approval a contribution can still be reverted (days).
    # Beyond this admins must restore from a Phase-4a backup.
    REVERT_WINDOW_DAYS: int = int(os.environ.get("REVERT_WINDOW_DAYS", "14"))
    # Hard cap on the size of the per-contribution ``undo/<id>.added.bin``
    # stream. Each entry is 8 bytes (little-endian uint64), so the default
    # 64 MiB == ~8M positions, which is well above any realistic upload.
    # When a merge would exceed this, the capture is skipped and the
    # contribution is marked ``revert_supported = false`` (admins still have
    # the weekly-backup restore as the fallback).
    REVERT_ADDED_BIN_MAX_BYTES: int = int(
        os.environ.get("REVERT_ADDED_BIN_MAX_BYTES", str(64 * 1024 * 1024))
    )
    # Symmetric key used to encrypt TOTP secrets at rest. Must be a
    # urlsafe-base64 32-byte Fernet key. Generate with:
    #   python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
    # If unset, TOTP enrolment is disabled and restore endpoints reject with
    # 503 "totp_not_configured".
    TOTP_ENCRYPTION_KEY: str = os.environ.get("TOTP_ENCRYPTION_KEY", "")
    # Display label shown in the user's authenticator app.
    TOTP_ISSUER: str = os.environ.get("TOTP_ISSUER", "Cairn Admin")

    # --- Phase 4c: WebAuthn (passkey) admin 2FA ---
    # Relying-Party ID — the eTLD+1 the passkey is bound to. MUST exactly match
    # the hostname of the frontend admin UI (e.g. "vs-waypoints.example.com",
    # "localhost" for local dev). Browsers refuse the registration if RP ID
    # does not match the page origin's effective domain.
    WEBAUTHN_RP_ID: str = os.environ.get("WEBAUTHN_RP_ID", "").strip()
    # Friendly name shown in the OS/browser passkey UI ("Sign in to <NAME>").
    WEBAUTHN_RP_NAME: str = os.environ.get("WEBAUTHN_RP_NAME", "Cairn Admin")
    # Comma-separated list of allowed origins (full https URLs incl. scheme +
    # port). The browser sends the origin in clientDataJSON; the server rejects
    # any assertion whose origin is not in this list. If empty, falls back to
    # ALLOWED_ORIGINS so a single-host deployment Just Works.
    _wa_origins_env: str = os.environ.get("WEBAUTHN_ORIGINS", "").strip()
    WEBAUTHN_ORIGINS: List[str] = (
        [o.strip().rstrip("/") for o in _wa_origins_env.split(",") if o.strip()]
        if _wa_origins_env
        else []
    )
    # Lifetime of the post-assertion admin session token in seconds. After this
    # the admin must complete another passkey gesture. Default 8 hours = one
    # workday.
    WEBAUTHN_SESSION_TTL_SECONDS: int = int(
        os.environ.get("WEBAUTHN_SESSION_TTL_SECONDS", str(8 * 60 * 60))
    )
    # When TRUE and an admin has at least one passkey registered, all admin
    # routes require a valid X-Admin-Session header in addition to the API key.
    # When FALSE, passkeys remain optional and act as a self-service hardening
    # the admin can enable per-machine. Default TRUE so leaked keys are
    # immediately useless once any passkey is registered.
    WEBAUTHN_ENFORCE: bool = os.environ.get("WEBAUTHN_ENFORCE", "true").lower() in ("1", "true", "yes")

    # --- Phase 2: region-restricted updates ---
    # Hard cap on the rectangle a non-admin contributor with the
    # ``region_overwrite`` permission may select, expressed in TILES (each
    # tile is TILE_SIZE blocks square; default 256×256 tiles ≡ 8192×8192
    # blocks). Admins are exempt. Enforced server-side in
    # ``/contribute/region-preview`` and ``/contribute/complete``.
    MAX_REGION_TILES_NON_ADMIN: int = int(
        os.environ.get("MAX_REGION_TILES_NON_ADMIN", str(256 * 256))
    )

    # Secret salt used to hash IP addresses before storing them (GDPR)
    IP_HASH_SALT: str = os.environ.get("IP_HASH_SALT", "")

    # Terms of service version. Bump to force re-acceptance on next /me load.
    TERMS_VERSION: str = os.environ.get("TERMS_VERSION", "2026-04-23")

    # Per-key sub-limit defaults (account system)
    RATE_LIMIT_REGEN_NAME_MAX: int = int(os.environ.get("RATE_LIMIT_REGEN_NAME_MAX", "3"))
    RATE_LIMIT_REGEN_NAME_WINDOW: int = int(os.environ.get("RATE_LIMIT_REGEN_NAME_WINDOW", "86400"))
    RATE_LIMIT_PROFILE_MAX: int = int(os.environ.get("RATE_LIMIT_PROFILE_MAX", "10"))
    RATE_LIMIT_PROFILE_WINDOW: int = int(os.environ.get("RATE_LIMIT_PROFILE_WINDOW", "3600"))

    # Default duration of an IP ban (days). Admins can override per-ban.
    IP_BAN_DEFAULT_DAYS: int = int(os.environ.get("IP_BAN_DEFAULT_DAYS", "365"))

    # --- Resources overlay (admin-only) ---
    # Identifies the single canonical world the offline exporter ran against.
    # Uploaded bundles MUST declare a manifest whose ``seed`` and
    # ``vs_version`` match these exactly, otherwise the upload is rejected.
    # Bumping either value here is the signal for the admin to re-run the
    # offline exporter and re-upload a fresh bundle.
    CANONICAL_WORLD_SEED: str = os.environ.get("CANONICAL_WORLD_SEED", "")
    CANONICAL_WORLD_VS_VERSION: str = os.environ.get("CANONICAL_WORLD_VS_VERSION", "")
    # Hard cap on the resources-overlay bundle .zip size. Default 1 GiB is
    # well above the realistic worst case (~mapped-area * a few MB per layer).
    RESOURCES_BUNDLE_MAX_BYTES: int = int(
        os.environ.get("RESOURCES_BUNDLE_MAX_BYTES", str(1 * 1024 * 1024 * 1024))
    )
    # Per-page cap on /admin/resources/deposits results. Server-side filter
    # plus pagination keeps the response payload bounded regardless of how
    # large a region the admin pans across.
    RESOURCES_DEPOSITS_PAGE_LIMIT: int = int(
        os.environ.get("RESOURCES_DEPOSITS_PAGE_LIMIT", "5000")
    )

    # --- VsAuctionExport webhook receiver ---
    # Shared secret for HMAC-SHA256 auth of the auction snapshot webhook
    # (matches the mod's ``Auth.HmacSecret``). When set, incoming requests
    # must carry a valid ``X-Signature`` / ``X-Timestamp`` pair.
    AUCTION_WEBHOOK_HMAC_SECRET: str = os.environ.get("AUCTION_WEBHOOK_HMAC_SECRET", "")
    # Optional static bearer token (matches the mod's ``Auth.BearerToken``).
    # When set, incoming requests must carry ``Authorization: Bearer <token>``.
    AUCTION_WEBHOOK_BEARER_TOKEN: str = os.environ.get("AUCTION_WEBHOOK_BEARER_TOKEN", "")
    # When ``true``, reject unauthenticated requests even if neither secret
    # nor token is configured. Leave ``false`` for local testing so the mod
    # can POST with ``Auth.Mode = None``.
    AUCTION_WEBHOOK_REQUIRE_AUTH: bool = (
        os.environ.get("AUCTION_WEBHOOK_REQUIRE_AUTH", "false").strip().lower()
        in ("1", "true", "yes", "on")
    )
    # Max accepted (uncompressed) snapshot body size in bytes. Default 64 MiB.
    AUCTION_WEBHOOK_MAX_BODY_BYTES: int = int(
        os.environ.get("AUCTION_WEBHOOK_MAX_BODY_BYTES", str(64 * 1024 * 1024))
    )
    # Allowed clock skew (seconds) between the mod's ``X-Timestamp`` and the
    # server, guarding against replay of captured requests.
    AUCTION_WEBHOOK_MAX_SKEW_SECONDS: int = int(
        os.environ.get("AUCTION_WEBHOOK_MAX_SKEW_SECONDS", "300")
    )

    # Cloudflare R2
    R2_ACCOUNT_ID: str = os.environ.get("R2_ACCOUNT_ID", "")
    R2_ACCESS_KEY_ID: str = os.environ.get("R2_ACCESS_KEY_ID", "")
    R2_SECRET_ACCESS_KEY: str = os.environ.get("R2_SECRET_ACCESS_KEY", "")
    R2_BUCKET_NAME: str = os.environ.get("R2_BUCKET_NAME", "vs-waypoints")

    @property
    def R2_ENDPOINT_URL(self) -> str:
        return f"https://{self.R2_ACCOUNT_ID}.r2.cloudflarestorage.com"

    # --- Auction contribution ingest + rebuild ---
    # PRIVATE bucket holding per-contributor raw auction-events files. These
    # carry player UIDs + item RawHex and must never be publicly readable; only
    # the computed artifacts go to the public bucket.
    R2_PRIVATE_BUCKET_NAME: str = os.environ.get(
        "R2_PRIVATE_BUCKET_NAME", "vs-tops-auction-raw"
    )
    # Public bucket the rebuild publishes computed listings/summary/items to
    # (server-side path; the local dev flow still uses .env.local/.env.prod).
    AUCTION_PUBLIC_BUCKET: str = os.environ.get(
        "AUCTION_PUBLIC_BUCKET", os.environ.get("R2_BUCKET_NAME", "vs-waypoints")
    )
    AUCTION_RAW_PREFIX: str = os.environ.get("AUCTION_RAW_PREFIX", "auction/raw")
    # Source pinning: the only game server we accept auction data from. The
    # proxy asserts its upstream host via X-Upstream-Host; a mismatch is
    # rejected. Empty disables the check.
    AUCTION_PINNED_UPSTREAM_HOST: str = os.environ.get(
        "AUCTION_PINNED_UPSTREAM_HOST", "tops.vintagestory.at"
    )
    # VsAuctionExport ServerId of the pinned server. Its snapshots join the
    # primary dataset (seed + VSProxy contributors) published at auction/. Every
    # other ServerId is an independent economy with its own dataset, published
    # at auction/servers/<serverId>/. Empty = no mod upload joins the primary.
    AUCTION_PRIMARY_SERVER_ID: str = os.environ.get("AUCTION_PRIMARY_SERVER_ID", "")
    # Plausibility bound: absolute world coordinate cap (blocks). tops' world is
    # ~1.024M blocks per side; anything well outside is fabricated/garbage.
    AUCTION_MAX_WORLD_COORD: float = float(
        os.environ.get("AUCTION_MAX_WORLD_COORD", "1100000")
    )
    # Rebuild coalescer: quiet window after the last ingest before rebuilding,
    # and a hard cap so a steady stream still rebuilds periodically.
    AUCTION_REBUILD_DEBOUNCE_SECONDS: int = int(
        os.environ.get("AUCTION_REBUILD_DEBOUNCE_SECONDS", "45")
    )
    AUCTION_REBUILD_MAX_INTERVAL_SECONDS: int = int(
        os.environ.get("AUCTION_REBUILD_MAX_INTERVAL_SECONDS", "600")
    )

    # --- Map-features contribution pipeline (translocators/traders/claims) ----
    # Public bucket the merged per-category map-features files are published to
    # (defaults to the same public bucket the auction artifacts use).
    MAP_FEATURES_PUBLIC_BUCKET: str = os.environ.get(
        "MAP_FEATURES_PUBLIC_BUCKET",
        os.environ.get("AUCTION_PUBLIC_BUCKET", os.environ.get("R2_BUCKET_NAME", "vs-waypoints")),
    )
    # Folder prefix in both the public bucket and the private raw store.
    MAP_FEATURES_PREFIX: str = os.environ.get("MAP_FEATURES_PREFIX", "map-features")
    MAP_FEATURES_RAW_PREFIX: str = os.environ.get(
        "MAP_FEATURES_RAW_PREFIX", "map-features/raw"
    )
    # Only accept map-features uploads pinned to this game server (empty = off).
    MAP_FEATURES_PINNED_UPSTREAM_HOST: str = os.environ.get(
        "MAP_FEATURES_PINNED_UPSTREAM_HOST",
        os.environ.get("AUCTION_PINNED_UPSTREAM_HOST", "tops.vintagestory.at"),
    )
    # Upstream TOPS translocators geojson, snapshotted into ``backups/`` so we
    # keep a copy in case the upstream map host goes down. Full URL to the
    # geojson file served by the WebCartographer host.
    TOPS_TRANSLOCATORS_BACKUP_URL: str = os.environ.get(
        "TOPS_TRANSLOCATORS_BACKUP_URL",
        "https://map.tops.vintagestory.at/data/geojson/translocators.geojson",
    )
    # Upstream TOPS landmarks geojson, snapshotted alongside the translocators
    # (same ``tops_translocators`` backup cadence).
    TOPS_LANDMARKS_BACKUP_URL: str = os.environ.get(
        "TOPS_LANDMARKS_BACKUP_URL",
        "https://map.tops.vintagestory.at/data/geojson/landmarks.geojson",
    )
    # Absolute world-coordinate cap for plausibility filtering.
    MAP_FEATURES_MAX_WORLD_COORD: float = float(
        os.environ.get(
            "MAP_FEATURES_MAX_WORLD_COORD", os.environ.get("AUCTION_MAX_WORLD_COORD", "1100000")
        )
    )
    # Max UNCOMPRESSED contribution size (bytes). The combined map export is a
    # few MB of JSON; allow generous headroom. The compressed body is capped at
    # the same value, and gzip is inflated incrementally so a decompression bomb
    # can't materialise more than this in RAM.
    MAP_FEATURES_MAX_BODY_BYTES: int = int(
        os.environ.get("MAP_FEATURES_MAX_BODY_BYTES", str(64 * 1024 * 1024))
    )
    # Max simultaneous ingest requests that may hold a decoded document in RAM.
    # Bounds peak heap = this * (decompressed + parsed) instead of unbounded.
    # Default 1: for a handful of contributors uploads rarely overlap, so serialising
    # them keeps only one decoded document in RAM at a time (raise for busier servers).
    MAP_FEATURES_MAX_CONCURRENT_INGEST: int = max(
        1, int(os.environ.get("MAP_FEATURES_MAX_CONCURRENT_INGEST", "1"))
    )
    # Rebuild coalescer timings (same shape as the auction coalescer).
    MAP_FEATURES_REBUILD_DEBOUNCE_SECONDS: int = int(
        os.environ.get("MAP_FEATURES_REBUILD_DEBOUNCE_SECONDS", "120")
    )
    MAP_FEATURES_REBUILD_MAX_INTERVAL_SECONDS: int = int(
        os.environ.get("MAP_FEATURES_REBUILD_MAX_INTERVAL_SECONDS", "600")
    )
    # Run each rebuild's merge/publish in a short-lived subprocess so the OS
    # reclaims all transient heap on exit (glibc keeps freed arenas otherwise).
    # Falls back to in-process automatically if the subprocess can't be spawned.
    MAP_FEATURES_REBUILD_SUBPROCESS: bool = os.environ.get(
        "MAP_FEATURES_REBUILD_SUBPROCESS", "1"
    ).strip().lower() not in ("0", "false", "no", "")

    # Decode/filter/re-encode each ingested contribution in a short-lived
    # subprocess so the heavy transient heap (a full export is tens of MB of
    # parsed objects) — and the arena fragmentation it leaves behind — never
    # accumulates in the long-lived API process. Falls back to in-process
    # automatically if the subprocess can't be spawned.
    MAP_FEATURES_INGEST_SUBPROCESS: bool = os.environ.get(
        "MAP_FEATURES_INGEST_SUBPROCESS", "1"
    ).strip().lower() not in ("0", "false", "no", "")


    # Supabase PostgreSQL
    SUPABASE_DB_URL: str = os.environ.get("SUPABASE_DB_URL", "")


settings = Settings()
