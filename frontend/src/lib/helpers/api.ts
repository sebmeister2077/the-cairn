import type { QueryFunction } from "@tanstack/react-query";
import { store } from "@/store";
import {
    setApiKey as setApiKeyAction,
    setIsAdmin as setIsAdminAction,
    setCanContribute as setCanContributeAction,
    clearAuthFlags as clearAuthFlagsAction,
    setAdminSession as setAdminSessionAction,
    markCurrentKeyRejected,
} from "@/store/slices/auth";
import type { TLContributionPayload, TLContributionResult, TLManualContributionPayload } from "@/models/contributeTLs";
import {
    API_BASE,
    apiFetch,
    authHeaders,
    buildGlobalHeaders,
    clearAdminSession,
    getAdminSession,
    getApiKey,
} from "@/lib/helpers/http";

// Request plumbing (base URL, global headers, auth) lives in ./http.ts;
// re-exported here so existing imports keep working.
export { API_BASE, apiFetch, authHeaders, clearAdminSession, getAdminSession };

// For large uploads, use the same API base. In dev this is usually "/api" via Vite proxy.
const UPLOAD_API_BASE = API_BASE;

/**
 * The auth state's `rejectedApiKey` field is the canonical "this key was
 * just rejected" marker (see [store/slices/auth.ts]). It's an in-memory
 * back-pressure signal: while it equals the current `apiKey`, any
 * `authHeaders()`-driven request short-circuits in `handleResponse` so a
 * react-query refetch storm doesn't busy-loop after `queryClient.clear()`.
 *
 * The empty string is a meaningful sentinel for "no key was stored when we
 * got rejected" and must not collapse to `null`; the rejected marker resets
 * to `null` only when `setApiKey` actually changes the stored value.
 */
export function isCurrentApiKeyRejected(): boolean {
    const { apiKey, rejectedApiKey } = store.getState().auth;
    return rejectedApiKey !== null && rejectedApiKey === apiKey;
}

/**
 * Structured error payload returned by FastAPI when a route raises
 * ``HTTPException(detail={"code": "...", "message": "..."})``. Extra
 * keys are preserved verbatim so callers can read e.g. ``retry_after``.
 */
export interface ApiErrorDetail {
    code?: string;
    message?: string;
    [key: string]: unknown;
}

/**
 * Error thrown by ``handleResponse`` when the backend returns a non-2xx
 * status. Carries the HTTP ``status`` so callers (including the React Query
 * retry logic in App.tsx) can react differently to auth errors vs. transient
 * failures without falling back to brittle string parsing.
 *
 * When the backend returns a structured ``{detail: {code, message, ...}}``
 * body the parsed object is preserved on ``detail`` and the human-readable
 * ``message`` is used as the Error ``message`` (so logging / instanceof-Error
 * paths still show useful text instead of ``"[object Object]"``).
 */
export class ApiError extends Error {
    public readonly status: number;
    public readonly detail: ApiErrorDetail | string | null;
    public readonly code: string | null;
    constructor(
        detail: ApiErrorDetail | string | null,
        status: number,
    ) {
        const message =
            typeof detail === "string"
                ? detail
                : (detail && typeof detail.message === "string" && detail.message) ||
                (detail && typeof detail.code === "string" && detail.code) ||
                `HTTP ${status}`;
        super(message);
        this.name = "ApiError";
        this.status = status;
        this.detail = detail;
        this.code =
            detail && typeof detail === "object" && typeof detail.code === "string"
                ? detail.code
                : null;
    }
}
export const API_KEY_CHANGE_EVENT = "api-key-change";
export function setApiKey(key: string) {
    const previous = store.getState().auth.apiKey;
    if (previous && previous !== key) {
        // The session was bound to the old key — drop it so the new key has
        // to assert its own passkey.
        clearAdminSession();
    }
    store.dispatch(setApiKeyAction(key));
    if (previous !== key) {
        // Notify in-process listeners (banners, gating UI) that the stored
        // key changed. The browser only fires native ``storage`` events for
        // OTHER tabs, so we dispatch our own for this tab.
        // (Phase 4 cleanup: drop this once every consumer reads via the
        // store; kept for parity with the legacy contract.)
        try {
            window.dispatchEvent(new CustomEvent(API_KEY_CHANGE_EVENT, { detail: { key } }));
        } catch {
            // Older browsers / non-window environments — ignore.
        }
    }
}

export function getStoredApiKey(): string {
    return getApiKey();
}

// --- Admin passkey session (Phase 4c) ---
//
// After a successful WebAuthn assertion the server returns an opaque session
// token. The frontend stores it here and forwards it via X-Admin-Session on
// every admin request. Tokens expire server-side (default 8 h) — the backend
// then returns 401 ``passkey_session_expired`` and the UI re-prompts.
// ``getAdminSession`` / ``clearAdminSession`` live in ./http.ts.

export function setAdminSession(token: string, ttlSeconds: number) {
    store.dispatch(
        setAdminSessionAction({
            token,
            expiresAt: Date.now() + ttlSeconds * 1000,
        }),
    );
    window.dispatchEvent(new Event("admin-session-changed"));
}

export function getAdminSessionExpiresAt(): number | null {
    return store.getState().auth.adminSessionExpiresAt;
}

export function getStoredIsAdmin(): boolean {
    return store.getState().auth.isAdmin;
}

/**
 * Storage key used by the React Query persister (kept in sync with App.tsx).
 * Exposed here so logout / 401 / account-deletion paths can wipe the
 * persisted cache without pulling in a react-query dependency.
 */
export const PERSISTED_QUERY_CACHE_KEY = "vs-waypoints-query-cache";

/** Wipe the persisted React Query cache from localStorage. */
export function clearPersistedQueryCache() {
    try {
        localStorage.removeItem(PERSISTED_QUERY_CACHE_KEY);
    } catch {
        // ignore — storage may be unavailable
    }
}

export type AuthStatus = {
    is_admin: boolean;
    can_contribute: boolean;
    can_manage_promos: boolean;
}

const NO_AUTH_STATUS: AuthStatus = { is_admin: false, can_contribute: false, can_manage_promos: false };

/**
 * Ask the backend which permissions the current key has. Returns ``null`` when
 * the answer is unknown (network error, rate limit, 5xx) so callers can keep
 * the flags they already have instead of demoting the user on a blip.
 */
export async function fetchAuthStatus(signal?: AbortSignal): Promise<AuthStatus | null> {
    try {
        const res = await apiFetch(`${API_BASE}/me`, { signal });
        if (!res.ok) {
            return res.status === 401 || res.status === 403 ? NO_AUTH_STATUS : null;
        }
        const data = await res.json();
        return {
            is_admin: !!data.is_admin,
            can_contribute: !!data.can_contribute,
            can_manage_promos: !!data.can_manage_promos,
        };
    } catch {
        return null;
    }
}

export async function checkAuthStatus(): Promise<AuthStatus> {
    return (await fetchAuthStatus()) ?? NO_AUTH_STATUS;
}

export async function checkAdminStatus(): Promise<boolean> {
    const status = await checkAuthStatus();
    return status.is_admin;
}

export async function handleResponse(res: Response) {
    if (!res.ok) {
        if (res.status === 401) {
            // The API key is no longer accepted (revoked, expired, or the
            // backing account was deleted/banned). The key itself is left
            // in place — an admin may have only temporarily disabled it —
            // but any admin passkey session is invalidated and listeners
            // are notified so they can purge cached data and redirect.
            // Remember the rejected key so subsequent calls short-circuit
            // instead of busy-looping after ``queryClient.clear()`` causes
            // active observers to refetch (see ``isCurrentApiKeyRejected``).
            // Note: the empty string is a meaningful sentinel for "no key
            // was stored", so we record it as-is rather than coercing to
            // null. That distinction is what stops anonymous-user 401s
            // from re-firing the auth-rejected event in a loop.
            const currentKey = getApiKey();
            const alreadyRejected =
                store.getState().auth.rejectedApiKey === currentKey;
            store.dispatch(markCurrentKeyRejected());
            clearAdminSession();
            if (!alreadyRejected) {
                window.dispatchEvent(new Event("auth-rejected"));
            }
        }
        const body = await res.json().catch(() => ({ detail: res.statusText }));
        throw new ApiError(body?.detail ?? `HTTP ${res.status}`, res.status);
    }
    return res;
}

export async function extractWaypoints(formData: FormData) {
    const res = await apiFetch(`${API_BASE}/extract`, {
        method: "POST",
        body: formData,
    });
    return (await handleResponse(res)).json();
}

export async function importWaypoints(formData: FormData) {
    const res = await apiFetch(`${API_BASE}/import`, {
        method: "POST",
        body: formData,
    });
    await handleResponse(res);
    const blob = await res.blob();
    return {
        blob,
        existing: Number(res.headers.get("X-Existing-Count") ?? 0),
        imported: Number(res.headers.get("X-Imported-Count") ?? 0),
    };
}

export async function deleteWaypoints(formData: FormData) {
    const res = await apiFetch(`${API_BASE}/delete`, {
        method: "POST",
        body: formData,
    });
    await handleResponse(res);

    const contentType = res.headers.get("content-type") ?? "";
    if (contentType.includes("application/octet-stream")) {
        const blob = await res.blob();
        return {
            modified: true,
            blob,
            deleted: Number(res.headers.get("X-Deleted-Count") ?? 0),
            remaining: Number(res.headers.get("X-Remaining-Count") ?? 0),
        };
    }
    return { modified: false, ...(await res.json()) };
}

export async function generateCommands(formData: FormData) {
    const res = await apiFetch(`${API_BASE}/commands`, {
        method: "POST",
        body: formData,
    });
    return (await handleResponse(res)).json();
}

export async function getMapStats(formData: FormData) {
    const res = await apiFetch(`${API_BASE}/map-stats`, {
        method: "POST",
        body: formData,
    });
    return (await handleResponse(res)).json();
}

export async function renderMap(
    formData: FormData,
    maxDimension?: number,
    fastPreview?: boolean,
): Promise<Blob> {
    if (maxDimension) {
        formData.set("max_dimension", String(maxDimension));
    }
    if (fastPreview !== undefined) {
        formData.set("fast_preview", fastPreview ? "true" : "false");
    }
    const res = await apiFetch(`${API_BASE}/map-render`, {
        method: "POST",
        body: formData,
    });
    await handleResponse(res);
    return res.blob();
}

export async function getTopsMapStats() {
    const res = await apiFetch(`${API_BASE}/tops-map-stats`);
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Landmarks / translocators presigned URL endpoints
// ---------------------------------------------------------------------------

export interface MarkerFileUrlResponse {
    url: string;
    etag: string;
    /** Conservative reuse window in seconds. Frontend should re-request the
     *  endpoint after this many seconds even if the URL still appears valid. */
    expires_in_seconds: number;
}

const publicBucketOrigin = import.meta.env.VITE_PUBLIC_BUCKET_ORIGIN?.replace(/\/+$/, "");

/** Get a presigned GET URL for the live landmarks.geojson on R2.
 *  No auth header required to redeem the returned URL — it's self-contained. */
export async function getLandmarksUrl(): Promise<MarkerFileUrlResponse> {
    // const res = await fetch(`${API_BASE}/landmarks/url`, {
    //     headers: authHeaders(),
    // });
    // return (await handleResponse(res)).json();
    return { url: `${publicBucketOrigin}/landmarks.geojson`, etag: "", expires_in_seconds: 0 };
}


/** Get a presigned GET URL for the live translocators.geojson on R2. */
export async function getTranslocatorsUrl(): Promise<MarkerFileUrlResponse> {
    //     const res = await fetch(`${API_BASE}/translocators/url`, {
    //         headers: authHeaders(),
    //     });
    //     return (await handleResponse(res)).json();

    return { url: `${publicBucketOrigin}/translocators.geojson`, etag: "", expires_in_seconds: 0 };

}

// ---------------------------------------------------------------------------
// Elk-walkable edges
// ---------------------------------------------------------------------------

/** Response shape from `/api/elk-walkable/url`. Identical to
 *  `MarkerFileUrlResponse` except for the `empty` flag the backend
 *  sets when the live file does not yet exist (no attestations ever
 *  recorded) — in that case `url` is the empty string and the caller
 *  should treat the edge set as empty without fetching. */
export interface ElkWalkableUrlResponse extends MarkerFileUrlResponse {
    empty?: boolean;
}

export async function getElkWalkableUrl(): Promise<ElkWalkableUrlResponse> {
    // const res = await fetch(`${API_BASE}/elk-walkable/url`, {
    //     headers: authHeaders(),
    // });
    // return (await handleResponse(res)).json();
    return { url: `${publicBucketOrigin}/elk_walkable.json`, etag: "", expires_in_seconds: 0, empty: false };
}

export interface ElkWalkableSubmitPayload {
    attest: Array<{ a: { tl_id: string; ep: 0 | 1 }; b: { tl_id: string; ep: 0 | 1 } }>;
    unattest: Array<{ a: { tl_id: string; ep: 0 | 1 }; b: { tl_id: string; ep: 0 | 1 } }>;
    note?: string;
}

export interface ElkWalkableSubmitResult {
    change_id: string;
    applied_count: number;
    audit_ids: number[];
}

export async function submitElkWalkable(
    payload: ElkWalkableSubmitPayload,
): Promise<ElkWalkableSubmitResult> {
    const res = await apiFetch(`${API_BASE}/elk-walkable/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
    });
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Boat-friendly translocators (sailboat route planner)
// ---------------------------------------------------------------------------

export interface BoatFriendlyTLsResponse {
    /** Orientation-agnostic TL ids (`"x1,z1,x2,z2"`, see `tlIdForSegment`). */
    tl_ids: string[];
}

/** Public: the admin-curated list of boat-friendly TL ids. */
export async function getBoatFriendlyTLs(): Promise<BoatFriendlyTLsResponse> {
    const res = await apiFetch(`${API_BASE}/boat-tls`, { auth: false });
    if (!res.ok) {
        throw new Error(`Failed to load boat-friendly TLs (${res.status})`);
    }
    return res.json();
}

/** Admin: add or remove one TL from the boat-friendly list. */
export async function toggleBoatFriendlyTL(
    tlId: string,
    enabled: boolean,
): Promise<BoatFriendlyTLsResponse> {
    const res = await apiFetch(`${API_BASE}/admin/boat-tls/toggle`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tl_id: tlId, enabled }),
    });
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Elk-walkable reports (user-facing)
// ---------------------------------------------------------------------------

export type ElkWalkableReportReason =
    | "not_walkable"
    | "dangerous_terrain"
    | "incorrect_endpoints"
    | "other";

export interface ElkWalkableReportPayload {
    reason: ElkWalkableReportReason;
    details?: string;
}

export interface ElkWalkableReportSubmitResult {
    report_id: number;
    status: "open";
}

export async function submitElkWalkableReport(
    edgeKey: string,
    payload: ElkWalkableReportPayload,
): Promise<ElkWalkableReportSubmitResult> {
    const res = await apiFetch(
        `${API_BASE}/elk-walkable/edges/${encodeURIComponent(edgeKey)}/report`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        },
    );
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Admin: elk-walkable audit + snapshots
// ---------------------------------------------------------------------------

export interface AdminElkWalkableAuditEntry {
    id: number;
    change_id: string | null;
    action: string;
    edge_key: string | null;
    actor_api_key_id: string | null;
    actor_display_name: string | null;
    snapshot_key: string | null;
    before_payload: unknown;
    after_payload: unknown;
    created_at: string;
}

export interface AdminElkWalkableSnapshot {
    key: string;
}

export async function adminListElkWalkableAudit(
    opts: {
        action?: string;
        edge_key?: string;
        limit?: number;
        offset?: number;
    } = {},
): Promise<{
    audit: AdminElkWalkableAuditEntry[];
    limit: number;
    offset: number;
}> {
    const params = new URLSearchParams();
    if (opts.action) params.set("action", opts.action);
    if (opts.edge_key) params.set("edge_key", opts.edge_key);
    if (opts.limit != null) params.set("limit", String(opts.limit));
    if (opts.offset != null) params.set("offset", String(opts.offset));
    const qs = params.toString();
    const res = await apiFetch(
        `${API_BASE}/admin/elk-walkable/audit${qs ? `?${qs}` : ""}`,
    );
    return (await handleResponse(res)).json();
}

export async function adminRevertElkWalkableAudit(
    auditId: number,
): Promise<{
    change_id: string;
    snapshot_key: string;
    audit_id: number;
    reverted_audit_id: number;
}> {
    const res = await apiFetch(
        `${API_BASE}/admin/elk-walkable/audit/${encodeURIComponent(String(auditId))}/revert`,
        { method: "POST" },
    );
    return (await handleResponse(res)).json();
}

export async function adminBulkRevertElkWalkableAudit(
    auditIds: number[],
): Promise<{
    change_id: string;
    snapshot_key: string;
    audit_ids: number[];
    reverted_audit_ids: number[];
}> {
    const res = await apiFetch(`${API_BASE}/admin/elk-walkable/audit/bulk-revert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audit_ids: auditIds }),
    });
    return (await handleResponse(res)).json();
}

export async function adminListElkWalkableSnapshots(
    limit = 200,
): Promise<{ snapshots: AdminElkWalkableSnapshot[] }> {
    const res = await apiFetch(
        `${API_BASE}/admin/elk-walkable/snapshots?limit=${limit}`,
    );
    return (await handleResponse(res)).json();
}

export async function adminRestoreElkWalkableSnapshot(
    snapshotKey: string,
): Promise<{
    change_id: string;
    snapshot_key: string;
    audit_id: number;
    restored_from: string;
}> {
    const res = await apiFetch(`${API_BASE}/admin/elk-walkable/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ snapshot_key: snapshotKey }),
    });
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Admin: elk-walkable reports queue
// ---------------------------------------------------------------------------

export interface AdminElkWalkableReport {
    id: number;
    edge_key: string;
    reporter_api_key_id: string | null;
    reporter_display_name: string | null;
    reason: ElkWalkableReportReason;
    details: string | null;
    status: "open" | "resolved" | "dismissed";
    created_at: string;
    resolved_at: string | null;
    resolved_by_api_key_id: string | null;
    resolution_note: string | null;
}

export async function adminListElkWalkableReports(
    opts: {
        status?: "open" | "resolved" | "dismissed" | "all";
        edge_key?: string;
        limit?: number;
        offset?: number;
    } = {},
): Promise<{
    reports: AdminElkWalkableReport[];
    limit: number;
    offset: number;
    open_total: number;
}> {
    const params = new URLSearchParams();
    if (opts.status && opts.status !== "all") params.set("status", opts.status);
    if (opts.edge_key) params.set("edge_key", opts.edge_key);
    if (opts.limit != null) params.set("limit", String(opts.limit));
    if (opts.offset != null) params.set("offset", String(opts.offset));
    const qs = params.toString();
    const res = await apiFetch(
        `${API_BASE}/admin/elk-walkable/reports${qs ? `?${qs}` : ""}`,
    );
    return (await handleResponse(res)).json();
}

export type AdminResolveElkReportAction = "dismiss" | "remove_attestations";

export async function adminResolveElkWalkableReport(
    reportId: number,
    action: AdminResolveElkReportAction,
    note?: string,
): Promise<{
    report_id: number;
    status: "dismissed" | "resolved";
    audit_id: number | null;
    removed_attesters: number;
}> {
    const res = await apiFetch(
        `${API_BASE}/admin/elk-walkable/reports/${encodeURIComponent(String(reportId))}/resolve`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action, note: note ?? null }),
        },
    );
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Contribute Translocators (Phase: frontend-only stub).
// The backend endpoint is not implemented yet — callers should be prepared
// for a 404 or 501 response and surface the error gracefully.
// ---------------------------------------------------------------------------

export async function contributeTLs(
    payload: TLContributionPayload,
): Promise<TLContributionResult> {
    const res = await apiFetch(`${API_BASE}/contribute-tls`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
    });
    return (await handleResponse(res)).json();
}

/**
 * Manual TL contribution. Mirrors `contributeTLs` but hits a separate
 * endpoint that is gated by its own feature flag (`manual_translocators`)
 * and daily cap (`translocators_manual_daily_cap`). Submissions are
 * instant — they merge into the live translocators.geojson with no
 * admin review.
 */
export async function contributeTLsManual(
    payload: TLManualContributionPayload,
): Promise<TLContributionResult> {
    const res = await apiFetch(`${API_BASE}/contribute-tls/manual`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
    });
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// User-contributed translocators: read endpoints (account-required)
// ---------------------------------------------------------------------------

export interface MyTranslocatorContribution {
    segment_id: string;
    label?: string | null;
    coordinates: number[][]; // [[x1, z1_geojson], [x2, z2_geojson]] (server convention, +Z = south)
    submission_stats: Record<string, unknown> | null;
    created_at: string;
}

export async function getMyTranslocatorContributions(): Promise<{
    contributions: MyTranslocatorContribution[];
}> {
    const res = await apiFetch(`${API_BASE}/account/contribute-tls`);
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Screenshot-based TL contributions (account-required, flag-gated)
// ---------------------------------------------------------------------------

import type {
    TLScreenshotRequest,
    TLScreenshotUploadUrlResponse,
} from "@/models/tlScreenshots";

export async function requestTLScreenshotUploadUrls(): Promise<TLScreenshotUploadUrlResponse> {
    const res = await apiFetch(`${API_BASE}/contribute-tls/screenshots/upload-url`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

/** Direct PUT of a PNG to a presigned R2 URL (no auth header on the PUT). */
export async function uploadScreenshotToR2(
    presignedUrl: string,
    blob: Blob,
): Promise<void> {
    const res = await fetch(presignedUrl, {
        method: "PUT",
        headers: { "Content-Type": "image/png" },
        body: blob,
    });
    if (!res.ok) {
        throw new ApiError(`R2 upload failed: ${res.status}`, res.status);
    }
}

export async function completeTLScreenshotUpload(
    requestId: string,
    label: string | null,
): Promise<TLScreenshotRequest> {
    const res = await apiFetch(`${API_BASE}/contribute-tls/screenshots/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request_id: requestId, label }),
    });
    return (await handleResponse(res)).json();
}

export async function listMyTLScreenshotRequests(): Promise<{
    items: TLScreenshotRequest[];
    total: number;
}> {
    const res = await apiFetch(`${API_BASE}/contribute-tls/screenshots/mine`);
    return (await handleResponse(res)).json();
}

export async function withdrawTLScreenshotRequest(
    requestId: string,
): Promise<{ withdrawn: string }> {
    const res = await apiFetch(
        `${API_BASE}/contribute-tls/screenshots/${requestId}/withdraw`,
        { method: "POST" },
    );
    return (await handleResponse(res)).json();
}

// --- Admin endpoints --------------------------------------------------------

export interface AdminPendingCounts {
    map_contributions: number;
    landmark_renames: number;
    translocator_screenshots: number;
}

/** Aggregated counts of admin review queues. Used to badge nav items on entry. */
export async function getAdminPendingCounts(): Promise<AdminPendingCounts> {
    const res = await apiFetch(`${API_BASE}/admin/pending-counts`);
    return (await handleResponse(res)).json();
}

export async function listAdminTLScreenshotRequests(params: {
    status?: string;
    limit?: number;
    offset?: number;
} = {}): Promise<{
    items: TLScreenshotRequest[];
    total: number;
    limit: number;
    offset: number;
    next_offset: number | null;
}> {
    const qs = new URLSearchParams();
    if (params.status) qs.set("status", params.status);
    if (params.limit != null) qs.set("limit", String(params.limit));
    if (params.offset != null) qs.set("offset", String(params.offset));
    const url = `${API_BASE}/admin/translocators/screenshots${qs.toString() ? `?${qs}` : ""}`;
    const res = await apiFetch(url);
    return (await handleResponse(res)).json();
}

export async function getAdminTLScreenshotRequest(
    id: string,
): Promise<TLScreenshotRequest> {
    const res = await apiFetch(`${API_BASE}/admin/translocators/screenshots/${id}`);
    return (await handleResponse(res)).json();
}

export async function patchAdminTLScreenshotRequest(
    id: string,
    body: {
        coords_a?: { x: number | null; y?: number | null; z: number | null };
        coords_b?: { x: number | null; y?: number | null; z: number | null };
        label?: string | null;
    },
): Promise<TLScreenshotRequest> {
    const res = await apiFetch(`${API_BASE}/admin/translocators/screenshots/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    return (await handleResponse(res)).json();
}

export async function retryAdminTLScreenshotAnalysis(
    id: string,
): Promise<{
    retried: string;
    worker_spawned: boolean;
    request: TLScreenshotRequest;
}> {
    const res = await apiFetch(
        `${API_BASE}/admin/translocators/screenshots/${id}/retry-analysis`,
        {
            method: "POST",
        },
    );
    return (await handleResponse(res)).json();
}

export async function approveAdminTLScreenshotRequest(
    id: string,
    label: string | null,
): Promise<{
    approved: string;
    segment_id: string;
    feature: unknown;
    request: TLScreenshotRequest | null;
}> {
    const res = await apiFetch(
        `${API_BASE}/admin/translocators/screenshots/${id}/approve`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ label }),
        },
    );
    return (await handleResponse(res)).json();
}

export async function rejectAdminTLScreenshotRequest(
    id: string,
    reason: string,
): Promise<{ rejected: string; request: TLScreenshotRequest | null }> {
    const res = await apiFetch(
        `${API_BASE}/admin/translocators/screenshots/${id}/reject`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ reason }),
        },
    );
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Admin translocators (account + admin-only)
// ---------------------------------------------------------------------------

export interface AdminTranslocatorEntry {
    segment_id: string;
    actor_api_key_id: string | null;
    actor_display_name: string | null;
    label: string | null;
    coordinates: number[][];
    submission_stats: Record<string, unknown> | null;
    still_present: boolean;
    created_at: string;
}

export interface AdminTranslocatorContributor {
    id: string;
    name: string;
    submission_count: number;
}

export interface TranslocatorAuditEntry {
    id: number;
    segment_id: string;
    action: string;
    actor_api_key_id: string | null;
    actor_display_name: string | null;
    before_payload: unknown;
    after_payload: unknown;
    submission_stats: Record<string, unknown> | null;
    created_at: string;
}

export async function adminListTranslocators(
    opts: {
        actor_api_key_id?: string;
        limit?: number;
        offset?: number;
    } = {},
): Promise<{
    translocators: AdminTranslocatorEntry[];
    contributors: AdminTranslocatorContributor[];
    total: number;
    limit: number;
    offset: number;
    next_offset: number | null;
}> {
    const params = new URLSearchParams();
    if (opts.actor_api_key_id) params.set("actor_api_key_id", opts.actor_api_key_id);
    if (opts.limit != null) params.set("limit", String(opts.limit));
    if (opts.offset != null) params.set("offset", String(opts.offset));
    const qs = params.toString();
    const res = await apiFetch(`${API_BASE}/admin/translocators${qs ? `?${qs}` : ""}`);
    return (await handleResponse(res)).json();
}

export async function adminListTranslocatorAudit(
    opts: {
        segment_id?: string;
        actor_api_key_id?: string;
        action?: string;
        limit?: number;
        offset?: number;
    } = {},
): Promise<{
    audit: TranslocatorAuditEntry[];
    total: number;
    limit: number;
    offset: number;
    next_offset: number | null;
}> {
    const params = new URLSearchParams();
    if (opts.segment_id) params.set("segment_id", opts.segment_id);
    if (opts.actor_api_key_id) params.set("actor_api_key_id", opts.actor_api_key_id);
    if (opts.action) params.set("action", opts.action);
    if (opts.limit != null) params.set("limit", String(opts.limit));
    if (opts.offset != null) params.set("offset", String(opts.offset));
    const qs = params.toString();
    const res = await apiFetch(
        `${API_BASE}/admin/translocators/audit${qs ? `?${qs}` : ""}`,
    );
    return (await handleResponse(res)).json();
}

export async function adminDeleteTranslocator(
    segmentId: string,
): Promise<{ deleted: string; feature: unknown }> {
    const res = await apiFetch(
        `${API_BASE}/admin/translocators/${encodeURIComponent(segmentId)}`,
        { method: "DELETE" },
    );
    return (await handleResponse(res)).json();
}

export async function adminDeleteTranslocatorsByUser(
    actorApiKeyId: string,
): Promise<{ deleted: number; segment_ids: string[] }> {
    const res = await apiFetch(
        `${API_BASE}/admin/translocators/by-user/${encodeURIComponent(actorApiKeyId)}`,
        { method: "DELETE" },
    );
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Landmarks write endpoints (account-required)
// ---------------------------------------------------------------------------

export interface LandmarkFeature {
    type: "Feature";
    properties: {
        id: string;
        type: "Base" | "Server" | "Misc" | "Terminus";
        label: string;
        origin?: "seed" | "user" | string;
        added_by?: string | null;
        added_by_user_id?: string | null;
        added_at?: string | null;
        z?: number; // elevation (Y)
        [key: string]: unknown;
    };
    geometry: { type: "Point"; coordinates: [number, number] };
}

export interface LandmarkEditRequest {
    id: string;
    landmark_id: string;
    current_label: string;
    proposed_label: string;
    status: "pending" | "approved" | "rejected" | "superseded";
    submitted_by_display_name: string;
    created_at: string;
    reviewed_at?: string | null;
    review_note?: string | null;
}

export interface AddLandmarkBody {
    label: string;
    type: "Base" | "Server" | "Misc" | "Terminus";
    x: number;
    z: number;
    y?: number;
}

export interface RenameLandmarkResponse {
    applied: boolean;
    landmark?: LandmarkFeature;
    edit_request?: LandmarkEditRequest;
    noop?: boolean;
}

export async function addLandmark(body: AddLandmarkBody): Promise<{ landmark: LandmarkFeature }> {
    const res = await apiFetch(`${API_BASE}/landmarks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    return (await handleResponse(res)).json();
}

export async function renameLandmark(
    landmarkId: string,
    label: string,
): Promise<RenameLandmarkResponse> {
    const res = await apiFetch(`${API_BASE}/landmarks/${encodeURIComponent(landmarkId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label }),
    });
    return (await handleResponse(res)).json();
}

export async function listMyLandmarkEditRequests(
    limit = 50,
): Promise<{ edit_requests: LandmarkEditRequest[] }> {
    const res = await apiFetch(
        `${API_BASE}/landmarks/my-edit-requests?limit=${limit}`,
    );
    return (await handleResponse(res)).json();
}

export async function deleteLandmark(
    landmarkId: string,
): Promise<{ deleted: string; feature: LandmarkFeature }> {
    const res = await apiFetch(`${API_BASE}/landmarks/${encodeURIComponent(landmarkId)}`, {
        method: "DELETE",
    });
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Admin landmarks endpoints
// ---------------------------------------------------------------------------

export interface LandmarkAuditEntry {
    id: number;
    landmark_id: string;
    action: string;
    actor_api_key: string | null;
    actor_display_name: string | null;
    before_payload: unknown;
    after_payload: unknown;
    created_at: string;
}

export interface GeojsonBackupEntry {
    key: string;
    asset: "landmarks" | "translocators" | "traders";
    kind: "scheduled" | "manual";
    size: number;
    last_modified: string | null;
}

export async function adminListLandmarkEditRequests(
    status: "pending" | "approved" | "rejected" | "superseded" | "all" = "pending",
): Promise<{ edit_requests: LandmarkEditRequest[] }> {
    const res = await apiFetch(
        `${API_BASE}/admin/landmarks/edit-requests?status=${status}`,
    );
    return (await handleResponse(res)).json();
}

export async function adminApproveLandmarkEditRequest(
    requestId: string,
    note?: string,
): Promise<{ edit_request: LandmarkEditRequest; landmark: LandmarkFeature }> {
    const res = await apiFetch(
        `${API_BASE}/admin/landmarks/edit-requests/${encodeURIComponent(requestId)}/approve`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ note: note ?? null }),
        },
    );
    return (await handleResponse(res)).json();
}

export async function adminRejectLandmarkEditRequest(
    requestId: string,
    note?: string,
): Promise<{ edit_request: LandmarkEditRequest }> {
    const res = await apiFetch(
        `${API_BASE}/admin/landmarks/edit-requests/${encodeURIComponent(requestId)}/reject`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ note: note ?? null }),
        },
    );
    return (await handleResponse(res)).json();
}

export async function adminListLandmarkAudit(
    opts: { landmark_id?: string; actor_api_key?: string; limit?: number; offset?: number } = {},
): Promise<{ audit: LandmarkAuditEntry[] }> {
    const params = new URLSearchParams();
    if (opts.landmark_id) params.set("landmark_id", opts.landmark_id);
    if (opts.actor_api_key) params.set("actor_api_key", opts.actor_api_key);
    if (opts.limit != null) params.set("limit", String(opts.limit));
    if (opts.offset != null) params.set("offset", String(opts.offset));
    const qs = params.toString();
    const res = await apiFetch(
        `${API_BASE}/admin/landmarks/audit${qs ? `?${qs}` : ""}`,
    );
    return (await handleResponse(res)).json();
}

export async function adminDeleteLandmark(
    landmarkId: string,
): Promise<{ deleted: string; feature: LandmarkFeature }> {
    const res = await apiFetch(
        `${API_BASE}/admin/landmarks/${encodeURIComponent(landmarkId)}`,
        { method: "DELETE" },
    );
    return (await handleResponse(res)).json();
}

export async function adminListGeojsonBackups(): Promise<{ backups: GeojsonBackupEntry[] }> {
    const res = await apiFetch(`${API_BASE}/admin/landmarks/backups`);
    return (await handleResponse(res)).json();
}

export async function adminCreateGeojsonBackup(
    asset: "landmarks" | "translocators" | "traders",
): Promise<{ key: string }> {
    const res = await apiFetch(`${API_BASE}/admin/landmarks/backups/create`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ asset }),
    });
    return (await handleResponse(res)).json();
}

export async function adminRestoreGeojsonBackup(
    asset: "landmarks" | "translocators" | "traders",
    key: string,
): Promise<{ restored: string; from_key: string; live_key: string }> {
    const res = await apiFetch(`${API_BASE}/admin/landmarks/backups/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ asset, key, confirm: true }),
    });
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Merged map-features traders list (map-features.traders.json): read-only audit
// feed + biweekly backup snapshots. No revert — the merged data is authoritative.
// ---------------------------------------------------------------------------

export interface AdminMapFeaturesTradersAuditEntry {
    id: number;
    action: string;
    category: string | null;
    actor_api_key_id: string | null;
    actor_display_name: string | null;
    license_label: string | null;
    upstream_host: string | null;
    traders_received: number | null;
    traders_accepted: number | null;
    total_accepted: number | null;
    count: number | null;
    published_version: string | null;
    note: string | null;
    created_at: string;
}

export interface MapFeaturesTradersBackupEntry {
    key: string;
    kind: "scheduled" | "manual";
    size: number;
    last_modified: string | null;
}

export async function adminListMapFeaturesTradersAudit(
    opts: { action?: string; category?: string; limit?: number; offset?: number } = {},
): Promise<{
    audit: AdminMapFeaturesTradersAuditEntry[];
    total: number;
    limit: number;
    offset: number;
}> {
    const params = new URLSearchParams();
    if (opts.action) params.set("action", opts.action);
    if (opts.category) params.set("category", opts.category);
    if (opts.limit != null) params.set("limit", String(opts.limit));
    if (opts.offset != null) params.set("offset", String(opts.offset));
    const qs = params.toString();
    const res = await apiFetch(
        `${API_BASE}/admin/map-features-traders/audit${qs ? `?${qs}` : ""}`,
    );
    return (await handleResponse(res)).json();
}

export async function adminListMapFeaturesTradersBackups(): Promise<{
    backups: MapFeaturesTradersBackupEntry[];
}> {
    const res = await apiFetch(`${API_BASE}/admin/map-features-traders/backups`);
    return (await handleResponse(res)).json();
}

export async function adminCreateMapFeaturesTradersBackup(): Promise<{ key: string }> {
    const res = await apiFetch(`${API_BASE}/admin/map-features-traders/backups/create`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

export async function adminRestoreMapFeaturesTradersBackup(
    key: string,
): Promise<{ restored: string; from_key: string; live_key: string }> {
    const res = await apiFetch(`${API_BASE}/admin/map-features-traders/backups/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, confirm: true }),
    });
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Auction house audit: read-only feed over the merged auction data lifecycle.
// ---------------------------------------------------------------------------

export interface AdminAuctionAuditEntry {
    id: number;
    action: string;
    actor_api_key_id: string | null;
    actor_display_name: string | null;
    source_id: string | null;
    upstream_host: string | null;
    received: number | null;
    accepted: number | null;
    auctions: number | null;
    listings: number | null;
    items: number | null;
    note: string | null;
    created_at: string;
}

export async function adminListAuctionAudit(
    opts: { action?: string; limit?: number; offset?: number } = {},
): Promise<{
    audit: AdminAuctionAuditEntry[];
    total: number;
    limit: number;
    offset: number;
}> {
    const params = new URLSearchParams();
    if (opts.action) params.set("action", opts.action);
    if (opts.limit != null) params.set("limit", String(opts.limit));
    if (opts.offset != null) params.set("offset", String(opts.offset));
    const qs = params.toString();
    const res = await apiFetch(`${API_BASE}/admin/auction-audit${qs ? `?${qs}` : ""}`);
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Map-features rapids: list + snapshot + restore (mirrors traders).
// ---------------------------------------------------------------------------

export async function adminListMapFeaturesRapidsBackups(): Promise<{
    backups: MapFeaturesTradersBackupEntry[];
}> {
    const res = await apiFetch(`${API_BASE}/admin/map-features-rapids/backups`);
    return (await handleResponse(res)).json();
}

export async function adminCreateMapFeaturesRapidsBackup(): Promise<{ key: string }> {
    const res = await apiFetch(`${API_BASE}/admin/map-features-rapids/backups/create`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

export async function adminRestoreMapFeaturesRapidsBackup(
    key: string,
): Promise<{ restored: string; from_key: string; live_key: string }> {
    const res = await apiFetch(`${API_BASE}/admin/map-features-rapids/backups/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, confirm: true }),
    });
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Upstream TOPS translocators: list + snapshot only (no restore / download).
// ---------------------------------------------------------------------------

export async function adminListTopsTranslocatorsBackups(): Promise<{
    backups: MapFeaturesTradersBackupEntry[];
}> {
    const res = await apiFetch(`${API_BASE}/admin/tops-translocators/backups`);
    return (await handleResponse(res)).json();
}

export async function adminCreateTopsTranslocatorsBackup(): Promise<{ key: string }> {
    const res = await apiFetch(`${API_BASE}/admin/tops-translocators/backups/create`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Broken translocators / player claims / auction raw data: list + snapshot
// only (no restore).
// ---------------------------------------------------------------------------

export async function adminListMapFeaturesBrokenTranslocatorsBackups(): Promise<{
    backups: MapFeaturesTradersBackupEntry[];
}> {
    const res = await apiFetch(`${API_BASE}/admin/map-features-broken-translocators/backups`);
    return (await handleResponse(res)).json();
}

export async function adminCreateMapFeaturesBrokenTranslocatorsBackup(): Promise<{ key: string }> {
    const res = await apiFetch(
        `${API_BASE}/admin/map-features-broken-translocators/backups/create`,
        { method: "POST" },
    );
    return (await handleResponse(res)).json();
}

export async function adminListMapFeaturesPlayerClaimsBackups(): Promise<{
    backups: MapFeaturesTradersBackupEntry[];
}> {
    const res = await apiFetch(`${API_BASE}/admin/map-features-player-claims/backups`);
    return (await handleResponse(res)).json();
}

export async function adminCreateMapFeaturesPlayerClaimsBackup(): Promise<{ key: string }> {
    const res = await apiFetch(`${API_BASE}/admin/map-features-player-claims/backups/create`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

/** One auction raw backup = one folder in the private bucket. */
export interface AuctionRawBackupEntry {
    key: string;
    kind: "scheduled" | "manual";
    size: number;
    file_count: number;
    last_modified: string | null;
}

export async function adminListAuctionRawBackups(): Promise<{
    backups: AuctionRawBackupEntry[];
}> {
    const res = await apiFetch(`${API_BASE}/admin/auction-raw/backups`);
    return (await handleResponse(res)).json();
}

export async function adminCreateAuctionRawBackup(): Promise<{ key: string }> {
    const res = await apiFetch(`${API_BASE}/admin/auction-raw/backups/create`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Elk-walkable: manual snapshot creation (list + restore live elsewhere).
// ---------------------------------------------------------------------------

export async function adminCreateElkWalkableSnapshot(): Promise<{
    change_id: string;
    snapshot_key: string;
    audit_id: number;
}> {
    const res = await apiFetch(`${API_BASE}/admin/elk-walkable/snapshots/create`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Per-category backup schedule (Audit → Backups page)
// ---------------------------------------------------------------------------

export type BackupInterval = "weekly" | "biweekly" | "monthly" | "disabled";

export interface BackupSchedule {
    traders: BackupInterval;
    map_features_traders: BackupInterval;
    elk_walkable: BackupInterval;
    map_features_rapids: BackupInterval;
    tops_translocators: BackupInterval;
    map_features_broken_tls: BackupInterval;
    map_features_player_claims: BackupInterval;
    auction_raw: BackupInterval;
}

export async function adminGetBackupSchedule(): Promise<BackupSchedule> {
    const res = await apiFetch(`${API_BASE}/admin/backup-schedule`);
    return (await handleResponse(res)).json();
}

export async function adminPatchBackupSchedule(
    patch: Partial<BackupSchedule>,
): Promise<BackupSchedule> {
    const res = await apiFetch(`${API_BASE}/admin/backup-schedule`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
    });
    return (await handleResponse(res)).json();
}

/**
 * Fetch an image from a presigned URL (no auth header � the URL is self-contained).
 * Falls back to null on network error or non-200 status so callers can degrade gracefully.
 */
export async function fetchImageFromSignedUrl(signedUrl: string): Promise<Blob | null> {
    try {
        const res = await fetch(signedUrl);
        if (!res.ok) return null;
        return res.blob();
    } catch {
        return null;
    }
}

export async function renderTopsMap(maxDimension?: number): Promise<Blob> {
    const params = new URLSearchParams();
    if (maxDimension) params.set("max_dimension", String(maxDimension));
    const qs = params.toString();
    const res = await apiFetch(`${API_BASE}/tops-map-render${qs ? `?${qs}` : ""}`);
    await handleResponse(res);
    return res.blob();
}

export interface TopsMapResolutionMeta {
    level: number;
    max_dimension: number;
    status: "complete" | "generating" | "not_generated" | "failed";
    generated_at?: string | null;
    size_bytes?: number | null;
    progress?: number;
}

export async function getTopsMapLevel(level: number): Promise<TopsMapLevelChunks> {
    const res = await apiFetch(`${API_BASE}/tops-map-level/${level}`);
    return (await handleResponse(res)).json();
}

export interface TopsMapChunkRef {
    cx: number;
    cy: number;
    url: string;
}

export interface TopsMapLevelChunks {
    level: number;
    max_dimension: number;
    status: "complete" | "generating" | "not_generated" | "failed";
    progress: number;
    generated_at?: string | null;
    size_bytes?: number | null;
    chunk_grid: number;
    image_w: number;
    image_h: number;
    chunk_w: number;
    chunk_h: number;
    scale: number;
    width_blocks: number;
    height_blocks: number;
    start_x: number;
    start_z: number;
    chunks: TopsMapChunkRef[];
    url_expires_in: number;
    /** Absolute UTC ISO timestamp of the soonest URL expiry in `chunks`. */
    expires_at: string | null;
}

// ---------------------------------------------------------------------------
// Admin � TOPS map multi-resolution generation
// ---------------------------------------------------------------------------

export interface MapGenerationLevelStatus {
    status: "complete" | "generating" | "not_generated" | "failed" | "pending_activation";
    generated_at: string | null;
    started_at: string | null;
    progress: number;
    current_chunk: string | null;
    total_chunks: number;
    completed_chunks: number;
    size_bytes: number | null;
    error: string | null;
    /** Version subprefix currently served (null = legacy unprefixed layout). */
    live_version?: string | null;
    /** Version retained for one-step rollback (null when none). */
    previous_version?: string | null;
    /** Staged version waiting for admin activation (null when none). */
    pending_version?: string | null;
    /** Size on disk of the staged bundle in bytes. */
    pending_size_bytes?: number | null;
    /** ISO timestamp the staged bundle finished uploading. */
    pending_generated_at?: string | null;
}

export interface MapGenerationStatus {
    levels: Record<string, MapGenerationLevelStatus>;
    configured_levels: { level: number; max_dimension: number }[];
    is_running: boolean;
    /** True if a stop has been requested but the worker hasn't observed it yet. */
    stop_requested?: boolean;
}

export async function getMapGenerationStatus(): Promise<MapGenerationStatus> {
    const res = await apiFetch(`${API_BASE}/admin/tops-map/generation-status`);
    return (await handleResponse(res)).json();
}

export async function requestMapGeneration(
    levels?: number[],
    affectedBounds?: { min_x: number; max_x: number; min_z: number; max_z: number },
): Promise<MapGenerationStatus> {
    const res = await apiFetch(`${API_BASE}/admin/tops-map/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            levels: levels ?? null,
            affected_bounds: affectedBounds ?? null,
        }),
    });
    return (await handleResponse(res)).json();
}

export async function deleteMapLevel(level: number): Promise<void> {
    const res = await apiFetch(`${API_BASE}/admin/tops-map/level/${level}`, {
        method: "DELETE",
    });
    if (res.status === 204) return;
    await handleResponse(res);
}

export async function markMapLevelStatus(
    level: number,
    status: "complete" | "failed",
    error?: string,
): Promise<MapGenerationStatus> {
    const res = await apiFetch(`${API_BASE}/admin/tops-map/level/${level}/mark`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, error: error ?? null }),
    });
    return (await handleResponse(res)).json();
}

/** Cooperative stop: signal the generation worker to abort after its
 *  current chunk and discard any queued requests. */
export async function stopMapGeneration(): Promise<MapGenerationStatus> {
    const res = await apiFetch(`${API_BASE}/admin/tops-map/stop`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

/** Promote a single level's staged ``pending_version`` to live and retain
 *  the previous live bundle for one-step rollback. Refused while a
 *  generation job is running. */
export async function activateMapLevel(level: number): Promise<MapGenerationStatus> {
    const res = await apiFetch(`${API_BASE}/admin/tops-map/level/${level}/activate`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

/** Activate every level that currently has a staged ``pending_version``. */
export async function activateAllPendingMapLevels(): Promise<MapGenerationStatus> {
    const res = await apiFetch(`${API_BASE}/admin/tops-map/activate-all`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

/** Restore a level's ``previous_version`` (one-step undo of an activate). */
export async function rollbackMapLevel(level: number): Promise<MapGenerationStatus> {
    const res = await apiFetch(`${API_BASE}/admin/tops-map/level/${level}/rollback`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

export interface RefreshedLevelMetadata {
    level: number;
    start_x: number;
    start_z: number;
    width_blocks: number;
    height_blocks: number;
    image_w: number;
    image_h: number;
    scale: number;
}

/** Recompute and re-upload per-level ``metadata.json`` from the current
 *  combined.db without re-rendering any chunks. Cheap repair for when
 *  per-level bounds drift out of sync with the underlying tiles. */
export async function refreshMapMetadata(
    levels?: number[],
): Promise<{ refreshed: RefreshedLevelMetadata[] }> {
    const res = await apiFetch(`${API_BASE}/admin/tops-map/refresh-metadata`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ levels: levels ?? null }),
    });
    return (await handleResponse(res)).json();
}
export async function getContributeInfo(signal?: AbortSignal) {
    const res = await apiFetch(`${API_BASE}/contribute/info`, {
        signal,
    });
    return (await handleResponse(res)).json();
}

interface ContributeUploadSession {
    contribution_id: string;
    upload_method: string;
    upload_url: string;
    upload_headers?: Record<string, string>;
}

// Phase 2 � region-restricted contribution. World-block coordinates,
// inclusive on both ends. Send as part of the /contribute/complete body.
export interface ContributionRegion {
    min_x: number;
    max_x: number;
    min_z: number;
    max_z: number;
}

/** Wire form the backend uses for ``update_region`` on contribution
 *  responses: a 4-tuple in [min_x, max_x, min_z, max_z] order. */
export type ContributionRegionTuple = [number, number, number, number];

/**
 * Accepts either the object or 4-tuple shape and returns an object (or
 * null). Centralised here so every UI surface treats the wire format
 * identically — the backend currently emits the tuple form.
 */
export function normalizeContributionRegion(
    r: ContributionRegion | ContributionRegionTuple | null | undefined,
): ContributionRegion | null {
    if (!r) return null;
    if (Array.isArray(r)) {
        const [min_x, max_x, min_z, max_z] = r;
        return { min_x, max_x, min_z, max_z };
    }
    return r;
}

/**
 * Error thrown by the upload helpers when the failure looks transient and
 * the caller should retry (network reset, 5xx, 408, 429, expired URL).
 * Distinct from generic ``Error`` so the retry loops can decide whether to
 * back off or bail immediately.
 */
class TransientUploadError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "TransientUploadError";
    }
}

/** HTTP status codes that are worth retrying when seen on a presigned PUT. */
function isRetriableStatus(status: number): boolean {
    if (status === 408 || status === 425 || status === 429) return true;
    if (status >= 500 && status < 600) return true;
    // 403 from R2 on a presigned PUT after a long stall is almost always
    // "Request has expired" — re-signing on the retry will fix it.
    if (status === 403) return true;
    return false;
}

/** Sleep with jitter, but wake early if the browser reports ``online``. */
function backoffDelay(attempt: number): Promise<void> {
    const baseMs = Math.min(30_000, 1000 * 2 ** attempt);
    const jitterMs = Math.random() * 500;
    const totalMs = baseMs + jitterMs;
    return new Promise((resolve) => {
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            window.removeEventListener("online", finish);
            clearTimeout(timer);
            resolve();
        };
        const timer = setTimeout(finish, totalMs);
        // If the browser was offline (e.g. VPN dropped), wake as soon as it
        // reports the link is back instead of waiting out the full backoff.
        window.addEventListener("online", finish, { once: true });
    });
}

function uploadFileToUrl(
    session: ContributeUploadSession,
    file: File,
    onProgress?: (percent: number) => void,
): Promise<void> {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open(session.upload_method || "PUT", session.upload_url);

        for (const [headerName, headerValue] of Object.entries(session.upload_headers ?? {})) {
            xhr.setRequestHeader(headerName, headerValue);
        }

        xhr.upload.onprogress = (e) => {
            if (e.lengthComputable && onProgress) {
                onProgress(Math.min(Math.round((e.loaded / e.total) * 95), 95));
            }
        };

        xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) {
                resolve();
                return;
            }

            let detail = `Upload failed (${xhr.status})`;
            try {
                const body = JSON.parse(xhr.responseText) as { detail?: string };
                if (body.detail) detail = body.detail;
            } catch {
                if (xhr.responseText) {
                    detail = xhr.responseText;
                }
            }
            const err = isRetriableStatus(xhr.status)
                ? new TransientUploadError(detail)
                : new Error(detail);
            reject(err);
        };

        // ``onerror`` fires for any transport-level failure — DNS / TLS / TCP
        // reset / VPN reconnect — so it's always classified as transient.
        xhr.onerror = () =>
            reject(new TransientUploadError("Network error during direct upload"));
        xhr.ontimeout = () =>
            reject(new TransientUploadError("Upload timed out"));
        xhr.send(file);
    });
}

export async function contributeMap(
    file: File,
    contributor: string,
    onProgress?: (percent: number) => void,
    region?: ContributionRegion | null,
): Promise<Record<string, unknown>> {
    // R2/S3 single-PUT is hard-capped at 5 GiB. The threshold is set well
    // below that so most non-trivial uploads go through the multipart path,
    // which gives us per-chunk retry on transient failures (VPN reconnect,
    // Wi-Fi roam, ISP NAT timeout) instead of restarting the whole transfer.
    // Backend ``MULTIPART_PART_SIZE`` is 64 MiB; uploads at or below that
    // would be a single part anyway, so the single-PUT path is fine for
    // smaller files where a full restart is cheap.
    const MULTIPART_THRESHOLD_BYTES = 100 * 1024 * 1024; // 100 MiB
    if (file.size > MULTIPART_THRESHOLD_BYTES) {
        return contributeMapMultipart(file, contributor, onProgress, region);
    }

    // Small file: single-PUT with a small retry loop. Each retry re-issues
    // ``/contribute/upload-url`` so the presigned URL is fresh; the file is
    // re-uploaded from byte 0 (the cost is tolerable below the multipart
    // threshold).
    const SINGLE_PUT_MAX_ATTEMPTS = 3;
    let attempt = 0;
    let lastErr: unknown;
    let session: ContributeUploadSession | null = null;
    while (attempt < SINGLE_PUT_MAX_ATTEMPTS) {
        try {
            const initRes = await apiFetch(`${UPLOAD_API_BASE}/contribute/upload-url`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    contributor,
                    file_name: file.name,
                    size_bytes: file.size,
                }),
            });
            session = (await (await handleResponse(initRes)).json()) as ContributeUploadSession;

            // Reset progress on retry so the bar doesn't look stuck.
            if (attempt > 0) onProgress?.(0);
            await uploadFileToUrl(session, file, onProgress);
            break;
        } catch (err) {
            lastErr = err;
            attempt += 1;
            if (
                attempt >= SINGLE_PUT_MAX_ATTEMPTS ||
                !(err instanceof TransientUploadError)
            ) {
                throw err;
            }
            await backoffDelay(attempt);
        }
    }
    if (!session) throw lastErr ?? new Error("Upload failed");
    onProgress?.(98);

    const completeBody: Record<string, unknown> = {
        contribution_id: session.contribution_id,
        contributor,
    };
    if (region) {
        completeBody.update_region_min_x = region.min_x;
        completeBody.update_region_max_x = region.max_x;
        completeBody.update_region_min_z = region.min_z;
        completeBody.update_region_max_z = region.max_z;
    }

    const completeRes = await apiFetch(`${UPLOAD_API_BASE}/contribute/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(completeBody),
    });

    onProgress?.(100);
    return (await handleResponse(completeRes)).json();
}

// ---------- Multipart upload path (files >4 GiB) ----------

interface MultipartInitResponse {
    contribution_id: string;
    upload_id: string;
    key: string;
    part_size: number;
    expected_parts: number;
    max_parts: number;
    expires_in_seconds: number;
}

interface MultipartSignPartResponse {
    url: string;
    method: string;
    part_number: number;
    expires_in_seconds: number;
}

/** PUT one slice to its presigned URL and return the part's ETag.
 *
 *  Browser CORS on the R2 bucket MUST include ``ExposeHeaders: ["ETag"]``;
 *  otherwise ``getResponseHeader("ETag")`` returns null and the upload
 *  cannot be completed. */
function uploadOnePart(
    url: string,
    method: string,
    blob: Blob,
    onChunkProgress?: (loaded: number, total: number) => void,
): Promise<string> {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open(method || "PUT", url);
        xhr.upload.onprogress = (e) => {
            if (e.lengthComputable && onChunkProgress) {
                onChunkProgress(e.loaded, e.total);
            }
        };
        xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) {
                const etag = xhr.getResponseHeader("ETag");
                if (!etag) {
                    // Missing ETag is a CORS misconfiguration on the bucket,
                    // not a transient failure — surface it as a hard error so
                    // the caller doesn't loop pointlessly.
                    reject(new Error(
                        "Upload succeeded but server did not return an ETag header. " +
                        "The R2 bucket CORS policy must expose the ETag header.",
                    ));
                    return;
                }
                resolve(etag);
                return;
            }
            let detail = `Part upload failed (${xhr.status})`;
            try {
                const body = JSON.parse(xhr.responseText) as { detail?: string };
                if (body.detail) detail = body.detail;
            } catch {
                if (xhr.responseText) detail = xhr.responseText;
            }
            const err = isRetriableStatus(xhr.status)
                ? new TransientUploadError(detail)
                : new Error(detail);
            reject(err);
        };
        xhr.onerror = () =>
            reject(new TransientUploadError("Network error during part upload"));
        xhr.ontimeout = () =>
            reject(new TransientUploadError("Part upload timed out"));
        xhr.send(blob);
    });
}

/** Sign + PUT a single part with retry on transient failures (network drop,
 *  5xx, expired URL, 429). Re-signs every attempt so a stale presigned URL
 *  isn't reused after a long backoff (e.g. VPN reconnect). The per-part
 *  progress counter is reset on each retry so the UI doesn't show a stale
 *  partial value. */
async function uploadOnePartWithRetry(
    contributionId: string,
    partNumber: number,
    blob: Blob,
    onChunkProgress: (loaded: number) => void,
    maxAttempts = 5,
): Promise<string> {
    let attempt = 0;
    let lastErr: unknown;
    while (attempt < maxAttempts) {
        try {
            const signRes = await apiFetch(
                `${UPLOAD_API_BASE}/contribute/multipart/sign-part`,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        contribution_id: contributionId,
                        part_number: partNumber,
                    }),
                },
            );
            const signed = (await (await handleResponse(signRes)).json()) as MultipartSignPartResponse;

            // Reset this part's progress: any partial value from the prior
            // attempt is no longer accurate.
            onChunkProgress(0);

            return await uploadOnePart(signed.url, signed.method, blob, (loaded) => {
                onChunkProgress(loaded);
            });
        } catch (err) {
            lastErr = err;
            attempt += 1;
            if (
                attempt >= maxAttempts ||
                !(err instanceof TransientUploadError)
            ) {
                throw err;
            }
            await backoffDelay(attempt);
        }
    }
    throw lastErr ?? new Error("Part upload failed");
}

async function contributeMapMultipart(
    file: File,
    contributor: string,
    onProgress?: (percent: number) => void,
    region?: ContributionRegion | null,
): Promise<Record<string, unknown>> {
    const initRes = await apiFetch(`${UPLOAD_API_BASE}/contribute/multipart/init`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            contributor,
            file_name: file.name,
            size_bytes: file.size,
        }),
    });
    const session = (await (await handleResponse(initRes)).json()) as MultipartInitResponse;

    const partSize = session.part_size;
    const totalParts = session.expected_parts;
    const partLoaded = new Array<number>(totalParts).fill(0);
    const reportProgress = () => {
        if (!onProgress) return;
        let sum = 0;
        for (const n of partLoaded) sum += n;
        // Cap part-upload progress at 95% so the /complete round-trip
        // accounts for the final 3% (matching the single-PUT path).
        const percent = Math.min(Math.round((sum / file.size) * 95), 95)
        onProgress(percent);
    };

    const parts: { PartNumber: number; ETag: string }[] = [];

    try {
        // Sequential upload keeps memory + bandwidth predictable. (Could
        // be parallelised later with a small worker pool.)
        for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
            const start = (partNumber - 1) * partSize;
            const end = Math.min(start + partSize, file.size);
            const blob = file.slice(start, end);

            const partIndex = partNumber - 1;
            const etag = await uploadOnePartWithRetry(
                session.contribution_id,
                partNumber,
                blob,
                (loaded) => {
                    partLoaded[partIndex] = loaded;
                    reportProgress();
                },
            );
            // Ensure the part is recorded as fully uploaded even if the
            // final ``progress`` event lagged.
            partLoaded[partIndex] = blob.size;
            reportProgress();

            parts.push({ PartNumber: partNumber, ETag: etag });
        }
    } catch (err) {
        // Best-effort cleanup. Server is also swept by
        // ``abort_stale_multipart_uploads`` periodically.
        try {
            await apiFetch(`${UPLOAD_API_BASE}/contribute/multipart/abort`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ contribution_id: session.contribution_id }),
            });
        } catch {
            /* ignore */
        }
        throw err;
    }

    onProgress?.(96);

    const completeBody: Record<string, unknown> = {
        contribution_id: session.contribution_id,
        contributor,
        parts,
    };
    if (region) {
        completeBody.update_region_min_x = region.min_x;
        completeBody.update_region_max_x = region.max_x;
        completeBody.update_region_min_z = region.min_z;
        completeBody.update_region_max_z = region.max_z;
    }

    const completeRes = await apiFetch(
        `${UPLOAD_API_BASE}/contribute/multipart/complete`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(completeBody),
        },
    );

    onProgress?.(100);
    return (await handleResponse(completeRes)).json();
}

export async function getContributePreview(contributionId: string): Promise<Blob> {
    const res = await apiFetch(`${API_BASE}/contribute/preview/${contributionId}`);
    await handleResponse(res);
    return res.blob();
}

export async function approveContribution(contributionId: string) {
    const res = await apiFetch(`${API_BASE}/contribute/${contributionId}/approve`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

export async function rejectContribution(contributionId: string) {
    const res = await apiFetch(`${API_BASE}/contribute/${contributionId}/reject`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

export async function withdrawContribution(contributionId: string) {
    const res = await apiFetch(`${API_BASE}/contribute/${contributionId}/withdraw`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

// Phase 4b � admin-only surgical undo of a single approved contribution.
// Backend rejects with HTTP 423 if the global map lock is held by another
// mutation, 409 if the contribution is no longer eligible (out of window,
// not approved, no undo data captured), 410 if the undo blob has been
// pruned, or 404 if the per_contribution_revert flag is off.
export async function revertContribution(contributionId: string) {
    const res = await apiFetch(
        `${API_BASE}/admin/contributions/${contributionId}/revert`,
        {
            method: "POST",
        },
    );
    return (await handleResponse(res)).json();
}

// Phase 1 � admin re-enqueue of match-score computation when a row is stuck.
export async function recomputeMatchScore(contributionId: string) {
    const res = await apiFetch(
        `${API_BASE}/contribute/${contributionId}/recompute-match-score`,
        {
            method: "POST",
        },
    );
    return (await handleResponse(res)).json();
}

// Phase 2 � preview the in-region tile counts for a candidate region against
// an already-uploaded pending file. Returns 404 when the
// ``region_overwrite`` feature flag is off.
export interface RegionPreviewResult {
    tiles_in_region: number;
    tiles_total: number;
    region_tile_area: number;
    region_tile_cap: number | null;
}

export async function previewRegionContribution(
    contributionId: string,
    region: ContributionRegion,
): Promise<RegionPreviewResult> {
    const res = await apiFetch(`${API_BASE}/contribute/region-preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            contribution_id: contributionId,
            update_region_min_x: region.min_x,
            update_region_max_x: region.max_x,
            update_region_min_z: region.min_z,
            update_region_max_z: region.max_z,
        }),
    });
    return (await handleResponse(res)).json();
}

// Phase 2 / Phase C — fetch the cached side-by-side region preview PNG.
// ``side`` is "before" (combined map cropped to region) or "after"
// (combined merged with upload, with green/orange tints on the changed
// tiles). When ``paddingChunks > 0`` the backend renders an admin-only
// padded variant (cached at a distinct R2 key).
export async function getRegionPreviewImage(
    contributionId: string,
    side: "before" | "after",
    paddingChunks: number = 0,
): Promise<Blob> {
    const pad =
        paddingChunks > 0 ? `&padding_chunks=${Math.floor(paddingChunks)}` : "";
    const res = await apiFetch(
        `${API_BASE}/contribute/preview-region/${contributionId}?side=${side}${pad}`,
    );
    await handleResponse(res);
    return res.blob();
}

// Phase B / Phase C — admin-only PATCH that edits the recorded region
// bounds for a pending contribution. The backend enforces a per-edge
// expansion cap and invalidates any cached region previews on success.
export interface AdminRegionEditResult {
    contribution_id: string;
    old_region: ContributionRegion;
    new_region: ContributionRegion;
    in_region_upload_tiles: number;
    region_chunk_area: number;
}

export async function adminEditContributionRegion(
    contributionId: string,
    region: ContributionRegion,
): Promise<AdminRegionEditResult> {
    const res = await apiFetch(`${API_BASE}/contribute/${contributionId}/region`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            update_region_min_x: region.min_x,
            update_region_max_x: region.max_x,
            update_region_min_z: region.min_z,
            update_region_max_z: region.max_z,
        }),
    });
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Admin � dynamic API key management
// ---------------------------------------------------------------------------

export interface ApiKeyRecord {
    key: string;
    name: string;
    permissions: "read" | "contribute";
    consume_once: boolean;
    bound_identity: string | null;
    /** display_name from the linked user account (if one exists). */
    display_name?: string | null;
    /** in_game_name from the linked user account (if one exists). */
    in_game_name?: string | null;
    revoked: boolean;
    usage_count: number;
    created_at: string;
    last_used_at: string | null;
    /** True when this key has been promoted to admin (DB-backed). The env-var
     *  super-admin key is also reported as true. */
    is_admin?: boolean;
}

export type ApiKeySort =
    | "created_at"
    | "last_used_at"
    | "usage_count"
    | "bound_identity"
    | "name";

export type ApiKeySortOrder = "asc" | "desc";

/** Filter token for the ``bound_identity`` query param.
 *
 * Designed so new filter values can be added without changing the request
 * shape: pass any other string to filter by exact identity match.
 */
export type ApiKeyBoundIdentityFilter = "any" | "bound" | "unbound" | (string & {});

export async function listApiKeys(params: {
    status?: "all" | "active" | "revoked";
    q?: string;
    offset?: number;
    limit?: number;
    sort?: ApiKeySort;
    order?: ApiKeySortOrder;
    bound_identity?: ApiKeyBoundIdentityFilter;
} = {}): Promise<{ items: ApiKeyRecord[]; total: number; next_offset: number | null }> {
    const search = new URLSearchParams();
    search.set("status", params.status ?? "all");
    if (params.q) search.set("q", params.q);
    search.set("offset", String(params.offset ?? 0));
    search.set("limit", String(params.limit ?? 50));
    if (params.sort) search.set("sort", params.sort);
    if (params.order) search.set("order", params.order);
    if (params.bound_identity && params.bound_identity !== "any") {
        search.set("bound_identity", params.bound_identity);
    }
    const res = await apiFetch(`${API_BASE}/admin/keys?${search.toString()}`);
    return (await handleResponse(res)).json();
}

export async function createApiKey(data: {
    name: string;
    permissions: "read" | "contribute";
    consume_once: boolean;
}): Promise<ApiKeyRecord> {
    const res = await apiFetch(`${API_BASE}/admin/keys`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
    });
    return (await handleResponse(res)).json();
}

export async function revokeApiKey(key: string): Promise<void> {
    const res = await apiFetch(`${API_BASE}/admin/keys/${encodeURIComponent(key)}`, {
        method: "DELETE",
    });
    if (res.status === 204) return;
    await handleResponse(res);
}

/**
 * Promote or demote an API key to/from admin. Privileged action — the backend
 * requires the acting admin to have a passkey + valid X-Admin-Session,
 * regardless of strict-mode state. Returns the updated key record.
 */
export async function setApiKeyAdmin(key: string, isAdmin: boolean): Promise<ApiKeyRecord> {
    const res = await apiFetch(`${API_BASE}/admin/keys/${encodeURIComponent(key)}/admin`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_admin: isAdmin }),
    });
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Admin — VSProxy licenses
// ---------------------------------------------------------------------------

export interface License {
    license_code: string;
    label: string | null;
    status: string;
    max_activations: number;
    expires_at: string | null;
    created_at: string;
    active_activations: number;
    /** Most recent check-in across this key's bound machines. */
    last_seen_at: string | null;
    /** Distinct client versions last reported by this key's bound machines. */
    app_versions: string[];
    over_limit_attempts: number;
    notes: string | null;
    parameter_overrides: Record<string, unknown> | null;
    overrides_updated_at: string | null;
}

export interface LicenseActivation {
    license_code: string;
    fingerprint: string;
    app_version: string | null;
    revoked: boolean;
    first_seen: string;
    last_seen: string;
    parameters: Record<string, unknown> | null;
    parameters_prev: Record<string, unknown> | null;
    params_changed: boolean;
    params_changed_at: string | null;
}

export interface LicenseAttempt {
    id: number;
    license_code: string;
    fingerprint: string | null;
    app_version: string | null;
    ip_hash_short: string | null;
    user_agent: string | null;
    reason: string;
    attempted_at: string | null;
}

export async function adminListLicenses(
    params: {
        status?: "all" | "active" | "revoked";
        q?: string;
        min_machines?: number | null;
        max_machines?: number | null;
        offset?: number;
        limit?: number;
    } = {},
): Promise<{ items: License[]; total: number; next_offset: number | null }> {
    const search = new URLSearchParams();
    search.set("status", params.status ?? "all");
    if (params.q) search.set("q", params.q);
    if (params.min_machines != null) search.set("min_machines", String(params.min_machines));
    if (params.max_machines != null) search.set("max_machines", String(params.max_machines));
    search.set("offset", String(params.offset ?? 0));
    search.set("limit", String(params.limit ?? 50));
    const res = await apiFetch(`${API_BASE}/admin/licenses?${search.toString()}`);
    return (await handleResponse(res)).json();
}

export type LicenseVersionStatus = "latest" | "outdated" | "blocked" | "unknown";

export interface LicenseVersionUsage {
    version: string | null;
    machines: number;
    licenses: number;
    last_seen: string | null;
    status: LicenseVersionStatus;
}

export interface LicenseStats {
    window_days: number;
    since: string;
    generated_at: string;
    /** Newest published build version, or the newest seen when nothing is published. */
    latest_version: string | null;
    latest_version_source: "build" | "observed" | null;
    min_supported_version: string | null;
    licenses: {
        total: number;
        active: number;
        revoked: number;
        expired: number;
        unused: number;
        with_overrides: number;
        created_in_window: number;
    };
    machines: {
        bound: number;
        seen_in_window: number;
        seen_24h: number;
        new_in_window: number;
        params_flagged: number;
        licenses_seen_in_window: number;
    };
    over_limit: { attempts: number; licenses: number };
    /** Machines seen in the window, split by version status. */
    adoption: Record<LicenseVersionStatus, number>;
    adoption_licenses: Record<LicenseVersionStatus, number>;
    versions: LicenseVersionUsage[];
}

export async function adminGetLicenseStats(days = 7): Promise<LicenseStats> {
    const res = await apiFetch(`${API_BASE}/admin/licenses/stats?days=${days}`);
    return (await handleResponse(res)).json();
}

export async function adminCreateLicense(data: {
    label?: string | null;
    max_activations: number;
    expires_at?: string | null;
    notes?: string | null;
}): Promise<{
    license_code: string;
    label: string | null;
    max_activations: number;
    expires_at: string | null;
}> {
    const res = await apiFetch(`${API_BASE}/admin/licenses`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
    });
    return (await handleResponse(res)).json();
}

export async function adminListLicenseActivations(
    licenseCode: string,
): Promise<{ items: LicenseActivation[] }> {
    const res = await apiFetch(
        `${API_BASE}/admin/licenses/${encodeURIComponent(licenseCode)}/activations`,
    );
    return (await handleResponse(res)).json();
}

export async function adminListLicenseAttempts(
    licenseCode: string,
    params: { offset?: number; limit?: number } = {},
): Promise<{ items: LicenseAttempt[]; total: number; next_offset: number | null }> {
    const search = new URLSearchParams();
    search.set("offset", String(params.offset ?? 0));
    search.set("limit", String(params.limit ?? 50));
    const res = await apiFetch(
        `${API_BASE}/admin/licenses/${encodeURIComponent(licenseCode)}/attempts?${search.toString()}`,
    );
    return (await handleResponse(res)).json();
}

export async function adminRevokeLicense(licenseCode: string): Promise<void> {
    const res = await apiFetch(
        `${API_BASE}/admin/licenses/${encodeURIComponent(licenseCode)}/revoke`,
        { method: "POST" },
    );
    await handleResponse(res);
}

export async function adminRevokeLicenseActivation(
    licenseCode: string,
    fingerprint: string,
): Promise<void> {
    const res = await apiFetch(
        `${API_BASE}/admin/licenses/${encodeURIComponent(licenseCode)}/activations/${encodeURIComponent(fingerprint)}/revoke`,
        { method: "POST" },
    );
    await handleResponse(res);
}

export async function adminDismissActivationFlag(
    licenseCode: string,
    fingerprint: string,
): Promise<void> {
    const res = await apiFetch(
        `${API_BASE}/admin/licenses/${encodeURIComponent(licenseCode)}/activations/${encodeURIComponent(fingerprint)}/dismiss-flag`,
        { method: "POST" },
    );
    await handleResponse(res);
}

export async function adminSetLicenseParameters(
    licenseCode: string,
    parameters: Record<string, unknown> | null,
): Promise<{
    ok: boolean;
    license_code: string;
    parameter_overrides: Record<string, unknown> | null;
    overrides_updated_at: string | null;
}> {
    const res = await apiFetch(
        `${API_BASE}/admin/licenses/${encodeURIComponent(licenseCode)}/parameters`,
        {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ parameters }),
        },
    );
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Program download links (admin: distribute a pre-configured VSProxy build)
// ---------------------------------------------------------------------------
export type ProgramPlatform = "win-x64" | "linux-x64";

export interface ProgramBuild {
    id: number;
    platform: ProgramPlatform | string | null;
    original_filename: string | null;
    version_label: string | null;
    size_bytes: number | null;
    sha256: string | null;
    uploaded_at: string | null;
    is_current: boolean;
    r2_deleted: boolean;
}

export interface ProgramVersionGate {
    min_supported_version: string;
    blocked_message: string;
    update_message: string;
    /** Highest VS game version cleared as safe; blank = clearance prompt off. */
    cleared_game_version: string;
    uncleared_version_message: string;
    /** Off = clients skip the clearance check (cleared version stays stored). */
    game_version_check_enabled: boolean;
    latest: Record<
        string,
        {
            version_label: string | null;
            size_bytes: number | null;
            uploaded_at: string | null;
            update_url: string;
        } | null
    >;
}

export interface ProgramDownloadLink {
    id: number;
    token: string;
    label: string | null;
    license_code: string | null;
    api_key: string | null;
    max_activations: number;
    expires_at: string | null;
    notes: string | null;
    created_at: string | null;
    revoked_at: string | null;
    redeem_count: number;
    success_count: number;
    last_redeem_at: string | null;
    status: "active" | "expired" | "revoked";
    build_filename: string | null;
    active_activations: number;
    over_limit_attempts: number;
    include_keys: boolean;
    url?: string;
}

export interface ProgramDownloadRedemption {
    id: number;
    redeemed_at: string | null;
    ip_hash_short: string | null;
    user_agent: string | null;
    success: boolean;
    failure_reason: string | null;
}

/** Current build for each platform (keys: "win-x64", "linux-x64"). */
export async function adminGetProgramBuilds(): Promise<{
    builds: Record<string, ProgramBuild | null>;
}> {
    const res = await apiFetch(`${API_BASE}/admin/program-downloads/build`);
    return (await handleResponse(res)).json();
}

/** Paginated build history (audit trail). */
export async function adminListProgramBuilds(
    params: { platform?: string; offset?: number; limit?: number } = {},
): Promise<{ builds: ProgramBuild[]; total: number; next_offset: number | null }> {
    const search = new URLSearchParams();
    if (params.platform) search.set("platform", params.platform);
    search.set("offset", String(params.offset ?? 0));
    search.set("limit", String(params.limit ?? 50));
    const res = await apiFetch(
        `${API_BASE}/admin/program-downloads/builds?${search.toString()}`,
    );
    return (await handleResponse(res)).json();
}

export async function adminGetProgramVersionGate(): Promise<ProgramVersionGate> {
    const res = await apiFetch(`${API_BASE}/admin/program-downloads/version-gate`);
    return (await handleResponse(res)).json();
}

export async function adminSetProgramVersionGate(data: {
    min_supported_version?: string | null;
    blocked_message?: string | null;
    update_message?: string | null;
    cleared_game_version?: string | null;
    uncleared_version_message?: string | null;
    game_version_check_enabled?: boolean;
}): Promise<ProgramVersionGate> {
    const res = await apiFetch(`${API_BASE}/admin/program-downloads/version-gate`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
    });
    return (await handleResponse(res)).json();
}

export async function adminCreateProgramDownloadLink(data: {
    label?: string | null;
    max_activations: number;
    expires_at?: string | null;
    notes?: string | null;
    include_keys?: boolean;
}): Promise<ProgramDownloadLink> {
    const res = await apiFetch(`${API_BASE}/admin/program-downloads`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
    });
    return (await handleResponse(res)).json();
}

export async function adminListProgramDownloadLinks(
    params: {
        status?: "all" | "active" | "expired" | "revoked";
        q?: string;
        min_machines?: number | null;
        max_machines?: number | null;
        offset?: number;
        limit?: number;
    } = {},
): Promise<{
    links: ProgramDownloadLink[];
    total: number;
    next_offset: number | null;
}> {
    const search = new URLSearchParams();
    search.set("status", params.status ?? "all");
    if (params.q) search.set("q", params.q);
    if (params.min_machines != null) search.set("min_machines", String(params.min_machines));
    if (params.max_machines != null) search.set("max_machines", String(params.max_machines));
    search.set("offset", String(params.offset ?? 0));
    search.set("limit", String(params.limit ?? 50));
    const res = await apiFetch(`${API_BASE}/admin/program-downloads?${search.toString()}`);
    return (await handleResponse(res)).json();
}

export async function adminListProgramDownloadRedemptions(
    linkId: number,
): Promise<{ redemptions: ProgramDownloadRedemption[] }> {
    const res = await apiFetch(
        `${API_BASE}/admin/program-downloads/${linkId}/redemptions`,
    );
    return (await handleResponse(res)).json();
}

export async function adminRevokeProgramDownloadLink(
    linkId: number,
): Promise<{ revoked: boolean; link: ProgramDownloadLink }> {
    const res = await apiFetch(`${API_BASE}/admin/program-downloads/${linkId}`, {
        method: "DELETE",
    });
    return (await handleResponse(res)).json();
}

export interface ProgramDownloadPlatform {
    platform: string;
    label: string;
    filename: string;
    size_bytes: number | null;
    version_label: string | null;
}

export interface ProgramDownloadInfo {
    label: string | null;
    status: "active" | "expired" | "revoked";
    expires_at: string | null;
    include_keys: boolean;
    platforms: ProgramDownloadPlatform[];
}

/** Public (no auth): metadata for the /download/<token> landing page. */
export async function getProgramDownloadInfo(
    token: string,
): Promise<ProgramDownloadInfo> {
    const res = await apiFetch(
        `${API_BASE}/public/program-download/${encodeURIComponent(token)}/info`, { auth: false },
    );
    return (await handleResponse(res)).json();
}

/** Public: the direct URL that streams the zip for a platform (browser navigates here). */
export function programDownloadUrl(token: string, platform: string): string {
    return `${API_BASE}/public/program-download/${encodeURIComponent(token)}?platform=${encodeURIComponent(platform)}`;
}

/**
 * Friendly, shareable link to the SPA ``/download/<token>`` landing page.
 * Built from the current frontend origin so it always points at the SPA,
 * regardless of the backend's ``FRONTEND_BASE_URL`` configuration.
 */
export function programDownloadPageUrl(token: string): string {
    const origin =
        typeof window !== "undefined" && window.location?.origin
            ? window.location.origin
            : "";
    return `${origin}/download/${encodeURIComponent(token)}`;
}

// ---------------------------------------------------------------------------
// Admin � invite links
// ---------------------------------------------------------------------------

export interface InviteLinkRecord {
    token: string;
    name: string;
    permissions: "read" | "contribute";
    max_uses: number | null;
    use_count: number;
    expires_at: string | null;
    created_at: string;
    revoked: boolean;
    is_default_public: boolean;
}

export async function listInviteLinks(params: {
    status?: "all" | "active" | "revoked";
    q?: string;
    offset?: number;
    limit?: number;
} = {}): Promise<{ items: InviteLinkRecord[]; total: number; next_offset: number | null }> {
    const search = new URLSearchParams();
    search.set("status", params.status ?? "all");
    if (params.q) search.set("q", params.q);
    search.set("offset", String(params.offset ?? 0));
    search.set("limit", String(params.limit ?? 50));
    const res = await apiFetch(`${API_BASE}/admin/invite-links?${search.toString()}`);
    return (await handleResponse(res)).json();
}

export async function createInviteLink(data: {
    name: string;
    permissions: "read" | "contribute";
    max_uses: number | null;
    expires_in_hours: number | null;
}): Promise<InviteLinkRecord> {
    const res = await apiFetch(`${API_BASE}/admin/invite-links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
    });
    return (await handleResponse(res)).json();
}

export async function revokeInviteLink(token: string): Promise<void> {
    const res = await apiFetch(`${API_BASE}/admin/invite-links/${encodeURIComponent(token)}`, {
        method: "DELETE",
    });
    if (res.status === 204) return;
    await handleResponse(res);
}

export async function setInviteLinkDefaultPublic(
    token: string,
    isDefaultPublic: boolean,
): Promise<InviteLinkRecord> {
    const res = await apiFetch(`${API_BASE}/admin/invite-links/${encodeURIComponent(token)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_default_public: isDefaultPublic }),
    });
    return (await handleResponse(res)).json();
}

export interface InviteLinkKeyRecord extends ApiKeyRecord {
    display_name: string | null;
    in_game_name: string | null;
    user_joined_at: string | null;
    user_deleted_at: string | null;
}

export async function listInviteLinkKeys(token: string): Promise<InviteLinkKeyRecord[]> {
    const res = await apiFetch(
        `${API_BASE}/admin/invite-links/${encodeURIComponent(token)}/keys`,
    );
    return (await handleResponse(res)).json();
}

export async function claimInvite(token: string): Promise<{ key: string; permissions: string; invite_name: string }> {
    const res = await apiFetch(`${API_BASE}/invite/${encodeURIComponent(token)}/claim`, {
        auth: false,
        // Anti-abuse: lets the backend link keys repeatedly minted by the
        // same browser, so it's sent even before analytics consent.
        fingerprint: "always",
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

export interface DefaultInviteRecord {
    token: string;
    name: string;
    permissions: "read" | "contribute";
}

/** Returns the active default-public invite, or null if none configured. */
export async function getDefaultPublicInvite(): Promise<DefaultInviteRecord | null> {
    const res = await apiFetch(`${API_BASE}/invite/default`, { auth: false });
    if (res.status === 404) return null;
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Account system
// ---------------------------------------------------------------------------

export interface AccountUser {
    id: string | null;
    /** The caller's `api_keys.id` — matches the `author_api_key_id` stored on
     *  content they create (orders, negotiations, etc.). */
    api_key_id: string | null;
    display_name: string;
    in_game_name: string | null;
    use_in_game_name: boolean;
    is_hireable: boolean;
    is_leaderboard_visible: boolean;
    show_contributions: boolean;
    genesis_for_ip: boolean;
    joined_at: string;
    terms_version: string;
    terms_accepted_at: string;
    deleted_at: string | null;
    name_regen_count: number;
    last_name_change_at: string | null;
    last_used_at: string | null;
    is_banned: boolean;
    flag_count: number;
    api_key?: string;
}

export interface AccountMeResponse {
    user: AccountUser | null;
    is_admin: boolean;
    /** Granular per-key permission flags (e.g. ``manage_promos``). */
    extra_permissions?: { manage_promos?: boolean };
    terms_version_current: string;
    terms_accepted_current: boolean;
}

export async function registerAccount(): Promise<{ user: AccountUser; created: boolean }> {
    const res = await apiFetch(`${API_BASE}/account/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accept_terms: true }),
    });
    return (await handleResponse(res)).json();
}

export async function getMyAccount(): Promise<AccountMeResponse> {
    if (isCurrentApiKeyRejected()) {
        // The backend already rejected this key in this session. Throw
        // synchronously instead of issuing another network request \u2014 the
        // observer would otherwise be re-triggered every ~300ms by the
        // ``auth-rejected`` cache purge in App.tsx.
        throw new Error("auth_rejected");
    }
    const res = await apiFetch(`${API_BASE}/account/me`);
    return (await handleResponse(res)).json();
}

/**
 * Variant of {@link getMyAccount} that swallows the 403 "No account
 * associated with this API key" response and returns a synthetic
 * unregistered shape (`user: null`). Other errors still throw.
 *
 * Used by both the AccountPage and the header indicator so the
 * react-query cache (keyed on ["account-me"]) is consistent.
 */
export async function getMyAccountSafe(): Promise<AccountMeResponse> {
    try {
        return await getMyAccount();
    } catch (e) {
        const msg = e instanceof Error ? e.message : "";
        if (msg.toLowerCase().includes("no account")) {
            return {
                user: null,
                is_admin: false,
                terms_version_current: "",
                terms_accepted_current: false,
            };
        }
        throw e;
    }
}

export async function updateMyAccount(payload: {
    in_game_name?: string;
    clear_in_game_name?: boolean;
    is_hireable?: boolean;
    is_leaderboard_visible?: boolean;
    show_contributions?: boolean;
    use_in_game_name?: boolean;
}): Promise<{ user: AccountUser }> {
    const res = await apiFetch(`${API_BASE}/account/me`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
    });
    return (await handleResponse(res)).json();
}

export async function regenerateMyDisplayName(): Promise<{ user: AccountUser }> {
    const res = await apiFetch(`${API_BASE}/account/regenerate-name`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

export async function exportMyData(): Promise<unknown> {
    const res = await apiFetch(`${API_BASE}/account/export`);
    return (await handleResponse(res)).json();
}

export async function deleteMyAccount(): Promise<{ ok: boolean; tombstone: string }> {
    const res = await apiFetch(`${API_BASE}/account/me`, {
        method: "DELETE",
    });
    return (await handleResponse(res)).json();
}

// --- Admin: users ---

export interface AdminUserStats {
    total: number;
    active: number;
    hireable: number;
    deleted: number;
    banned: number;
    active_last_7_days: number;
    flagged: number;
}

export interface AdminUserListItem extends AccountUser {
    api_key: string;
}

export async function adminListUsers(params: {
    q?: string;
    sort?: string;
    cursor?: number | null;
    limit?: number;
    flagged?: boolean;
    banned?: boolean;
    genesis?: boolean;
    include_deleted?: boolean;
}): Promise<{ users: AdminUserListItem[]; next_cursor: number | null }> {
    const qs = new URLSearchParams();
    if (params.q) qs.set("q", params.q);
    if (params.sort) qs.set("sort", params.sort);
    if (params.cursor != null) qs.set("cursor", String(params.cursor));
    if (params.limit != null) qs.set("limit", String(params.limit));
    if (params.flagged) qs.set("flagged", "true");
    if (params.banned) qs.set("banned", "true");
    if (params.genesis) qs.set("genesis", "true");
    if (params.include_deleted === false) qs.set("include_deleted", "false");
    const res = await apiFetch(`${API_BASE}/admin/users?${qs.toString()}`);
    return (await handleResponse(res)).json();
}

export async function adminGetUserStats(refresh: boolean = false): Promise<{ stats: AdminUserStats; cached: boolean }> {
    const qs = refresh ? "?refresh=true" : "";
    const res = await apiFetch(`${API_BASE}/admin/users/stats${qs}`);
    return (await handleResponse(res)).json();
}

export async function adminGetUser(apiKey: string): Promise<{ user: AdminUserListItem }> {
    const res = await apiFetch(`${API_BASE}/admin/users/${encodeURIComponent(apiKey)}`);
    return (await handleResponse(res)).json();
}

export async function adminGetSiblings(apiKey: string): Promise<{ siblings: AdminUserListItem[] }> {
    const res = await apiFetch(`${API_BASE}/admin/users/${encodeURIComponent(apiKey)}/siblings`);
    return (await handleResponse(res)).json();
}

export async function adminRegenerateName(apiKey: string): Promise<{ user: AdminUserListItem }> {
    const res = await apiFetch(`${API_BASE}/admin/users/${encodeURIComponent(apiKey)}/regenerate-name`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

export async function adminRekeyUser(apiKey: string): Promise<{ new_api_key: string; user: AdminUserListItem }> {
    const res = await apiFetch(`${API_BASE}/admin/users/${encodeURIComponent(apiKey)}/rekey`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

export async function adminReactivateUser(apiKey: string): Promise<{ user: AdminUserListItem }> {
    const res = await apiFetch(`${API_BASE}/admin/users/${encodeURIComponent(apiKey)}/reactivate`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

export async function adminSoftDeleteUser(apiKey: string): Promise<{ ok: boolean; tombstone: string }> {
    const res = await apiFetch(`${API_BASE}/admin/users/${encodeURIComponent(apiKey)}`, {
        method: "DELETE",
    });
    return (await handleResponse(res)).json();
}

export async function adminBanPreview(apiKey: string): Promise<{ ip_hash: string | null; affected_users: AdminUserListItem[] }> {
    const res = await apiFetch(`${API_BASE}/admin/users/${encodeURIComponent(apiKey)}/ban-preview`);
    return (await handleResponse(res)).json();
}

export type BanReasonCode =
    | "spam" | "impersonation" | "abuse" | "harassment"
    | "duplicate_account" | "provocative_name" | "other";

export async function adminBanUser(apiKey: string, payload: {
    reason_code: BanReasonCode;
    reason: string;
    admin_notes?: string;
    duration_days?: number;
}): Promise<{ ban: IpBan; revoked_keys: number; deleted_users: number }> {
    const res = await apiFetch(`${API_BASE}/admin/users/${encodeURIComponent(apiKey)}/ban`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
    });
    return (await handleResponse(res)).json();
}

// --- Admin: IP bans ---

export interface IpBan {
    ip_hash: string;
    reason_code: string;
    reason: string;
    admin_notes: string | null;
    banned_by_suffix: string | null;
    banned_at: string;
    expires_at: string;
}

export async function adminListIpBans(cursor: number | null = null): Promise<{ bans: IpBan[]; next_cursor: number | null }> {
    const qs = new URLSearchParams();
    if (cursor != null) qs.set("cursor", String(cursor));
    const res = await apiFetch(`${API_BASE}/admin/ip-bans?${qs.toString()}`);
    return (await handleResponse(res)).json();
}

export async function adminUnbanIp(ipHash: string): Promise<{ ok: boolean }> {
    const res = await apiFetch(`${API_BASE}/admin/ip-bans/${encodeURIComponent(ipHash)}`, {
        method: "DELETE",
    });
    return (await handleResponse(res)).json();
}

// --- Admin: browser fingerprints (observe + manual ban) ---

export interface AdminFingerprint {
    fp_hash: string;
    /** Short display prefix of ``fp_hash``. */
    fp: string;
    first_seen: string | null;
    last_seen: string | null;
    hits: number;
    key_count: number;
    banned: boolean;
}

export interface AdminLinkedKey {
    api_key_id: string;
    api_key: string | null;
    name: string | null;
    display_name: string | null;
    created_at: string | null;
    last_seen: string | null;
    revoked: boolean;
    deleted: boolean;
    is_admin: boolean;
    /** ``fingerprint`` = same browser fingerprint; ``hardware_ip`` = same
     *  hardware digest on the same IP (weaker evidence, never auto-revoked). */
    match: "fingerprint" | "hardware_ip";
    shared_fingerprints: number;
}

export type FingerprintBanReason = "spam" | "abuse" | "duplicate_account" | "ban_evasion" | "other";

export interface FingerprintBan {
    fp_hash: string;
    fp: string;
    reason: FingerprintBanReason;
    note: string | null;
    source_display_name: string | null;
    created_at: string;
    expires_at: string | null;
    lifted_at: string | null;
}

export async function adminGetUserFingerprints(
    apiKey: string,
): Promise<{ fingerprints: AdminFingerprint[]; linked_keys: AdminLinkedKey[] }> {
    const res = await apiFetch(`${API_BASE}/admin/users/${encodeURIComponent(apiKey)}/fingerprints`);
    return (await handleResponse(res)).json();
}

export async function adminFingerprintBanPreview(
    apiKey: string,
): Promise<{ fingerprints: AdminFingerprint[]; affected_keys: AdminLinkedKey[] }> {
    const res = await apiFetch(
        `${API_BASE}/admin/users/${encodeURIComponent(apiKey)}/fingerprint-ban-preview`,
    );
    return (await handleResponse(res)).json();
}

export async function adminBanFingerprint(
    apiKey: string,
    payload: {
        reason_code: FingerprintBanReason;
        note?: string;
        duration_days?: number;
        revoke_linked_keys: boolean;
    },
): Promise<{ banned_fingerprints: number; revoked_keys: number; expires_at: string }> {
    const res = await apiFetch(`${API_BASE}/admin/users/${encodeURIComponent(apiKey)}/fingerprint-ban`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
    });
    return (await handleResponse(res)).json();
}

export async function adminListFingerprintBans(): Promise<{ bans: FingerprintBan[] }> {
    const res = await apiFetch(`${API_BASE}/admin/fingerprint-bans`);
    return (await handleResponse(res)).json();
}

export async function adminLiftFingerprintBan(fpHash: string): Promise<{ ok: boolean }> {
    const res = await apiFetch(`${API_BASE}/admin/fingerprint-bans/${encodeURIComponent(fpHash)}`, {
        method: "DELETE",
    });
    return (await handleResponse(res)).json();
}

// --- Admin: flags ---

export interface UserFlag {
    id: number;
    flagged_user: string;
    related_user: string | null;
    reason: string;
    metadata: Record<string, unknown> | null;
    created_at: string;
    resolved_at: string | null;
    resolved_by: string | null;
    resolution: string | null;
    flagged_display_name: string | null;
    related_display_name: string | null;
}

export async function adminListFlags(params: {
    unresolved_only?: boolean;
    reason?: string;
    flagged_user?: string;
    cursor?: number | null;
}): Promise<{ flags: UserFlag[]; next_cursor: number | null }> {
    const qs = new URLSearchParams();
    if (params.unresolved_only !== false) qs.set("unresolved_only", "true");
    else qs.set("unresolved_only", "false");
    if (params.reason) qs.set("reason", params.reason);
    if (params.flagged_user) qs.set("flagged_user", params.flagged_user);
    if (params.cursor != null) qs.set("cursor", String(params.cursor));
    const res = await apiFetch(`${API_BASE}/admin/flags?${qs.toString()}`);
    return (await handleResponse(res)).json();
}

export async function adminResolveFlag(flagId: number, resolution: "valid" | "abuse" | "dismissed"): Promise<{ flag: UserFlag }> {
    const res = await apiFetch(`${API_BASE}/admin/flags/${flagId}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resolution }),
    });
    return (await handleResponse(res)).json();
}
// --- Admin: feature flags & map lock (Phase 0) ---

export interface FeatureFlag {
    key: string;
    enabled: boolean;
    value_int: number | null;
    updated_at: string;
    updated_by_suffix: string | null;
}

export interface FeatureFlagPatch {
    enabled?: boolean;
    value_int?: number | null;
}

export async function adminListFeatureFlags(): Promise<{ flags: FeatureFlag[] }> {
    const res = await apiFetch(`${API_BASE}/admin/feature-flags`);
    return (await handleResponse(res)).json();
}

export async function adminSetFeatureFlag(
    key: string,
    patch: FeatureFlagPatch,
): Promise<{ flag: FeatureFlag }> {
    const res = await apiFetch(`${API_BASE}/admin/feature-flags/${encodeURIComponent(key)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
    });
    return (await handleResponse(res)).json();
}

// --- Admin: zstd compression settings (gated by compress_artefacts flag) ---

export type CompressionThreadsPreset = "single" | "half" | "all";

export interface CompressionSettings {
    level: number;
    threads_preset: CompressionThreadsPreset;
    resolved_threads: number;
    cpu_count: number;
}

export interface CompressionEstimate {
    db_size_bytes: number;
    threads: number;
    input_bytes: number;
    output_bytes: number;
    elapsed_seconds: number;
    estimated_compress_seconds: number;
    estimated_compressed_bytes: number;
    estimated_decompress_seconds: number;
    ratio: number;
}

export interface CompressionStatus {
    kind: string | null;
    started_at: number | null;
    finished_at: number | null;
    input_bytes: number;
    output_bytes: number;
    elapsed_seconds: number;
    error: string | null;
}

export interface CompressionMigrationStatus {
    phase: "idle" | "running" | "done" | "error";
    total: number;
    processed: number;
    skipped: number;
    failed: number;
    started_at: number | null;
    finished_at: number | null;
    error: string | null;
}

export interface SystemCpuInfo {
    cpu_count: number;
    presets: { single: number; half: number; all: number };
}

export async function adminGetCompressionSettings(): Promise<CompressionSettings> {
    const res = await apiFetch(`${API_BASE}/admin/settings/compression`);
    return (await handleResponse(res)).json();
}

export async function adminSetCompressionSettings(
    level: number,
    threads_preset: CompressionThreadsPreset,
): Promise<CompressionSettings> {
    const res = await apiFetch(`${API_BASE}/admin/settings/compression`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ level, threads_preset }),
    });
    return (await handleResponse(res)).json();
}

export async function adminEstimateCompression(
    level: number,
    threads_preset: CompressionThreadsPreset,
    input_bytes?: number,
): Promise<CompressionEstimate> {
    const res = await apiFetch(`${API_BASE}/admin/settings/compression/estimate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ level, threads_preset, input_bytes }),
    });
    return (await handleResponse(res)).json();
}

export async function adminGetCompressionStatus(): Promise<CompressionStatus> {
    const res = await apiFetch(`${API_BASE}/admin/settings/compression/status`);
    return (await handleResponse(res)).json();
}

export async function adminGetCompressionMigrationStatus(): Promise<CompressionMigrationStatus> {
    const res = await apiFetch(
        `${API_BASE}/admin/settings/compression/migration-status`,
    );
    return (await handleResponse(res)).json();
}

export async function adminGetSystemCpuInfo(): Promise<SystemCpuInfo> {
    const res = await apiFetch(`${API_BASE}/admin/system/cpu-info`);
    return (await handleResponse(res)).json();
}

export interface RegionOverwriteSettings {
    max_chunks_area_non_admin: number;
    admin_expand_chunks_max: number;
}

export async function adminGetRegionOverwriteSettings(): Promise<RegionOverwriteSettings> {
    const res = await apiFetch(`${API_BASE}/admin/settings/region-overwrite`);
    return (await handleResponse(res)).json();
}

export async function adminSetRegionOverwriteSettings(
    body: RegionOverwriteSettings,
): Promise<RegionOverwriteSettings> {
    const res = await apiFetch(`${API_BASE}/admin/settings/region-overwrite`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    return (await handleResponse(res)).json();
}

export interface MapLockInfo {
    holder_action: string;
    acquired_at: string;
    expires_at: string;
}

export async function adminGetMapLock(): Promise<{ lock: MapLockInfo | null }> {
    const res = await apiFetch(`${API_BASE}/admin/map-lock`);
    return (await handleResponse(res)).json();
}

export async function adminForceReleaseMapLock(): Promise<{ released: boolean }> {
    const res = await apiFetch(`${API_BASE}/admin/map-lock/force-release`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

// --- Admin: heavy-compute bulk-run (gated by heavy_compute_enabled flag) ---

export interface HeavyComputeStatus {
    running: boolean;
    started_at: number | null;
    finished_at: number | null;
    started_by: string | null;
    validations_revived: number;
    validation_worker_started: boolean;
    match_score_worker_started: boolean;
    match_score_skipped_reason: string | null;
    previews_total: number;
    previews_rendered: number;
    previews_already_cached: number;
    previews_failed: number;
    previews_failures: string[];
    current_preview_id: string | null;
    error: string | null;
}

export async function adminRunHeavyComputeNow(): Promise<{
    started: boolean;
    reason?: string;
    status: HeavyComputeStatus;
}> {
    const res = await apiFetch(`${API_BASE}/admin/heavy-compute/run-now`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

export async function adminGetHeavyComputeStatus(): Promise<HeavyComputeStatus> {
    const res = await apiFetch(`${API_BASE}/admin/heavy-compute/status`);
    return (await handleResponse(res)).json();
}

export interface AuctionRebuildResult {
    auctions: number;
    listings: number;
    items: number;
}

/**
 * Force the auction-house merge/publish flow to run immediately. On the
 * processing server the request blocks until the single-flight rebuild finishes
 * and returns the resulting record counts; on any other server the rebuild is
 * queued for the processing server (`queued: true`, no counts). Admin only.
 */
export async function adminAuctionRebuild(): Promise<{
    status: string;
    queued?: boolean;
    rebuild?: AuctionRebuildResult;
}> {
    const res = await apiFetch(`${API_BASE}/admin/auction-rebuild`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

// --- Maintenance notices ---

export interface MaintenanceNotice {
    component: string;
    active: boolean;
    message: string;
    started_at: string;
    eta_at: string | null;
    updated_at: string;
    updated_by_suffix: string | null;
}

export interface KnownMaintenanceComponent {
    id: string;
    label: string;
}

export async function listActiveMaintenanceNotices(): Promise<{
    notices: MaintenanceNotice[];
}> {
    // Public endpoint — does NOT require auth so we can show the chip even
    // to anonymous viewers. Don't use authHeaders() here so a missing /
    // invalid X-API-Key never trips the global 401 handler.
    const res = await apiFetch(`${API_BASE}/maintenance/notices`, { auth: false });
    if (!res.ok) return { notices: [] };
    return res.json();
}

export async function adminListMaintenanceNotices(): Promise<{
    notices: MaintenanceNotice[];
    known_components: KnownMaintenanceComponent[];
}> {
    const res = await apiFetch(`${API_BASE}/admin/maintenance/notices`);
    return (await handleResponse(res)).json();
}

export async function adminUpsertMaintenanceNotice(
    component: string,
    body: {
        active: boolean;
        message?: string;
        eta_at?: string | null;
        duration_hours?: number | null;
    },
): Promise<{ notice: MaintenanceNotice }> {
    const res = await apiFetch(
        `${API_BASE}/admin/maintenance/notices/${encodeURIComponent(component)}`,
        {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        },
    );
    return (await handleResponse(res)).json();
}

export async function adminClearMaintenanceNotice(
    component: string,
): Promise<{ notice: MaintenanceNotice | null }> {
    const res = await apiFetch(
        `${API_BASE}/admin/maintenance/notices/${encodeURIComponent(component)}`,
        {
            method: "DELETE",
        },
    );
    return (await handleResponse(res)).json();
}

// --- Admin: per-key granular permissions (Phase 0c) ---

export type KeyPermission = "region_overwrite" | "map_features_publish" | "manage_promos";

export async function adminGetKeyPermissions(
    apiKey: string,
): Promise<{ key: string; extra_permissions: Record<string, boolean> }> {
    const res = await apiFetch(
        `${API_BASE}/admin/users/${encodeURIComponent(apiKey)}/permissions`,
    );
    return (await handleResponse(res)).json();
}

export async function adminSetKeyPermission(
    apiKey: string,
    permission: KeyPermission,
    enabled: boolean,
): Promise<{ key: string; extra_permissions: Record<string, boolean> }> {
    const res = await apiFetch(
        `${API_BASE}/admin/users/${encodeURIComponent(apiKey)}/permissions`,
        {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ permission, enabled }),
        },
    );
    return (await handleResponse(res)).json();
}

// --- Promo events (admin-managed promotion banners) ---

export interface PromoScheduleRow {
    label: string;
    value: string;
}

/**
 * Free-form rich content for a promo's banner + details dialog. Every field is
 * optional — the banner renders whatever is present. Mirrors the backend's
 * ``content`` JSONB document.
 */
export interface PromoContent {
    /** Short line appended after the title in the banner (desktop only). */
    subtitle?: string;
    summary?: string;
    prize?: string;
    hosts?: string;
    hostedBy?: string;
    registration?: string;
    /** External announcement link (e.g. Discord). */
    discordUrl?: string;
    /** In-app deep link (e.g. the TOPS map centered on a spot). */
    mapUrl?: string;
    schedule?: PromoScheduleRow[];
}

export interface PromoEvent {
    id: string;
    title: string;
    content: PromoContent;
    active: boolean;
    /** ISO-8601 string, or null for "never auto-expires". */
    expires_at: string | null;
    has_image: boolean;
    /**
     * Cache-busted path relative to {@link API_BASE} (or null when no image).
     * Use {@link promoImageSrc} to build the full ``<img src>``.
     */
    image_url: string | null;
    created_at: string;
    updated_at: string;
    created_by_suffix: string | null;
}

/** Full ``<img src>`` for a promo's banner image, or null when it has none. */
export function promoImageSrc(promo: Pick<PromoEvent, "image_url">): string | null {
    return promo.image_url ? `${API_BASE}${promo.image_url}` : null;
}

export interface PromoCreateBody {
    title: string;
    content?: PromoContent;
    expires_at?: string | null;
    active?: boolean;
}

export interface PromoPatchBody {
    title?: string;
    content?: PromoContent;
    expires_at?: string | null;
    active?: boolean;
}

/** Public: the currently active, non-expired promo (requires an API key). */
export async function getActivePromo(): Promise<{ promo: PromoEvent | null }> {
    const res = await apiFetch(`${API_BASE}/promos/active`);
    return (await handleResponse(res)).json();
}

export async function adminListPromos(): Promise<{ promos: PromoEvent[] }> {
    const res = await apiFetch(`${API_BASE}/admin/promos`);
    return (await handleResponse(res)).json();
}

export async function adminCreatePromo(
    body: PromoCreateBody,
): Promise<{ promo: PromoEvent }> {
    const res = await apiFetch(`${API_BASE}/admin/promos`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    return (await handleResponse(res)).json();
}

export async function adminUpdatePromo(
    id: string,
    patch: PromoPatchBody,
): Promise<{ promo: PromoEvent }> {
    const res = await apiFetch(`${API_BASE}/admin/promos/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
    });
    return (await handleResponse(res)).json();
}

export async function adminUploadPromoImage(
    id: string,
    file: File,
): Promise<{ promo: PromoEvent }> {
    const form = new FormData();
    form.append("file", file);
    const res = await apiFetch(
        `${API_BASE}/admin/promos/${encodeURIComponent(id)}/image`,
        {
            method: "POST",
            body: form,
        },
    );
    return (await handleResponse(res)).json();
}

export async function adminDeletePromo(id: string): Promise<{ deleted: boolean }> {
    const res = await apiFetch(`${API_BASE}/admin/promos/${encodeURIComponent(id)}`, {
        method: "DELETE",
    });
    return (await handleResponse(res)).json();
}

// --- Admin: TOTP enrolment (Phase 4a) ---

export interface TotpStatus {
    enrolled: boolean;
    configured: boolean;
}

export async function adminTotpStatus(): Promise<TotpStatus> {
    const res = await apiFetch(`${API_BASE}/admin/totp/status`);
    return (await handleResponse(res)).json();
}

export async function adminTotpEnroll(): Promise<{ secret: string; otpauth_uri: string }> {
    const res = await apiFetch(`${API_BASE}/admin/totp/enroll`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

export async function adminTotpConfirm(code: string): Promise<{ enrolled: boolean }> {
    const res = await apiFetch(`${API_BASE}/admin/totp/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
    });
    return (await handleResponse(res)).json();
}

// --- Admin: weekly backups (Phase 4a) ---

export interface BackupRecord {
    key: string;
    kind: "scheduled" | "manual";
    size: number;
    last_modified: string | null;
}

export interface BackupListResponse {
    backups: BackupRecord[];
    retention: { scheduled: number; manual: number };
}

export async function adminListBackups(): Promise<BackupListResponse> {
    const res = await apiFetch(`${API_BASE}/admin/backups`);
    return (await handleResponse(res)).json();
}

export async function adminCreateBackup(): Promise<{ created: string }> {
    const res = await apiFetch(`${API_BASE}/admin/backups/create`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

export async function adminCleanupBackups(): Promise<{ deleted: number }> {
    const res = await apiFetch(`${API_BASE}/admin/backups/cleanup-now`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

export async function adminRestoreBackup(
    key: string,
    totpCode: string,
): Promise<{ restored_from: string; orphaned_contributions: number; backup_taken_at: string | null }> {
    const res = await apiFetch(`${API_BASE}/admin/backups/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, confirm: true, totp_code: totpCode }),
    });
    return (await handleResponse(res)).json();
}

export interface LastRestoreInfo {
    admin_key_suffix: string;
    backup_key: string;
    restored_at: string;
    orphaned_contributions: number;
}

export async function adminLastBackupRestore(): Promise<{ last_restore: LastRestoreInfo | null }> {
    const res = await apiFetch(`${API_BASE}/admin/backups/last-restore`);
    return (await handleResponse(res)).json();
}


// --- Admin: shareable backup download links ---

export type BackupDownloadLinkStatus = "active" | "expired" | "revoked";

export interface BackupDownloadLink {
    id: number;
    token: string;
    backup_key: string;
    label: string | null;
    created_by_suffix: string;
    created_at: string | null;
    expires_at: string | null;
    revoked_at: string | null;
    revoked_by_suffix: string | null;
    redeem_count: number;
    success_count: number;
    last_redeem_at: string | null;
    status: BackupDownloadLinkStatus;
    url: string;
    /** Only present on the create response. */
    size?: number;
}

export interface BackupDownloadRedemption {
    id: number;
    redeemed_at: string | null;
    ip_hash_short: string | null;
    user_agent: string | null;
    success: boolean;
    failure_reason: string | null;
}

export async function adminCreateBackupDownloadLink(args: {
    key: string;
    ttl_seconds: number;
    label?: string;
}): Promise<BackupDownloadLink> {
    const res = await apiFetch(`${API_BASE}/admin/backups/download-links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            key: args.key,
            ttl_seconds: args.ttl_seconds,
            label: args.label?.trim() || undefined,
        }),
    });
    return (await handleResponse(res)).json();
}

export async function adminListBackupDownloadLinks(): Promise<{ links: BackupDownloadLink[] }> {
    const res = await apiFetch(`${API_BASE}/admin/backups/download-links`);
    return (await handleResponse(res)).json();
}

// ---------------------------------------------------------------------------
// Traders (user-contributed POIs) — viewer, contribute, account stats, admin
// ---------------------------------------------------------------------------

import type { TraderType } from "@/lib/tops-map-view/trader-types";

/**
 * Response shape for ``GET /api/traders/url``. ``url`` is null when the
 * viewer flag is off (``disabled: true``) or when no traders have been
 * contributed yet (``empty: true``); callers should treat both as "no
 * overlay" and not retry.
 */
export interface TradersUrlResponse {
    url: string | null;
    etag?: string;
    expires_in_seconds?: number;
    disabled?: boolean;
    empty?: boolean;
}

export async function getTradersUrl(): Promise<TradersUrlResponse> {
    // const res = await fetch(`${API_BASE}/traders/url`, {
    //     headers: authHeaders(),
    // });
    // return (await handleResponse(res)).json();
    return { url: `${publicBucketOrigin}/traders.geojson`, etag: "", expires_in_seconds: 0 };
}

/**
 * Merged trader-*claim* type overlay (``trader_claim_types.json``). Same
 * public-bucket shortcut as {@link getTradersUrl}: the object is public-read
 * so we skip the presigned ``/trader-claim-types/url`` endpoint on the read
 * path and hit the bucket origin directly.
 */
export interface TraderClaimTypesUrlResponse {
    url: string | null;
    etag?: string;
    expires_in_seconds?: number;
    disabled?: boolean;
    empty?: boolean;
}

export async function getTraderClaimTypesUrl(): Promise<TraderClaimTypesUrlResponse> {
    return { url: `${publicBucketOrigin}/trader_claim_types.json`, etag: "", expires_in_seconds: 0 };
}

export interface ClaimTypeSubmitItem {
    claim_id: string;
    trader_type: TraderType;
    center?: { x: number; y: number; z: number };
}

export interface ClaimTypeSubmitResult {
    accepted: number;
    submitted: number;
}

/** Manual (logged-in) claim-type assignment. Cannot override an
 *  authoritative (proxy) value; rate-limited server-side. */
export async function submitTraderClaimTypes(
    items: ClaimTypeSubmitItem[],
): Promise<ClaimTypeSubmitResult> {
    const res = await apiFetch(`${API_BASE}/trader-claim-types`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }),
    });
    return (await handleResponse(res)).json();
}

/**
 * Merged "no-trader" claim overlay (``trader_claim_empty.json``). Same
 * public-bucket shortcut as {@link getTraderClaimTypesUrl}: the object is
 * public-read so we hit the bucket origin directly on the read path.
 */
export interface TraderClaimEmptyUrlResponse {
    url: string | null;
    etag?: string;
    expires_in_seconds?: number;
    disabled?: boolean;
    empty?: boolean;
}

export async function getTraderClaimEmptyUrl(): Promise<TraderClaimEmptyUrlResponse> {
    return { url: `${publicBucketOrigin}/trader_claim_empty.json`, etag: "", expires_in_seconds: 0 };
}

export interface EmptyClaimSubmitItem {
    claim_id: string;
    /** True marks the claim empty (no trader); false clears it. Defaults true. */
    empty?: boolean;
    center?: { x: number; y: number; z: number };
}

export interface EmptyClaimSubmitResult {
    accepted: number;
    submitted: number;
}

/** Manual (logged-in / admin) empty-claim marking. Cannot override an
 *  authoritative (proxy) value unless the caller is an admin; rate-limited. */
export async function submitTraderClaimEmpty(
    items: EmptyClaimSubmitItem[],
): Promise<EmptyClaimSubmitResult> {
    const res = await apiFetch(`${API_BASE}/trader-claim-empty`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }),
    });
    return (await handleResponse(res)).json();
}

export interface TraderContributionItem {
    x: number;
    z: number;
    y?: number;
    label?: string;
    trader_type: TraderType;
}

export interface TraderContributionPayload {
    traders: TraderContributionItem[];
    source: "chatlog" | "manual";
    stats?: {
        chatlog_parsed_count?: number;
        inferred_confidence_avg?: number;
        existing_match_count?: number;
        existing_match_pct?: number;
    };
    client_batch_id?: string;
}

export interface TraderContributionResult {
    accepted: number;
    duplicate_flagged_count: number;
    batch_id: string;
}

export async function contributeTraders(
    payload: TraderContributionPayload,
): Promise<TraderContributionResult> {
    const res = await apiFetch(`${API_BASE}/contribute-traders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
    });
    return (await handleResponse(res)).json();
}

export interface TraderAuditMapEntry {
    added_by: string | null;
    added_at: string | null;
    trader_type: TraderType | null;
    source: "chatlog" | "manual" | null;
}

export async function getTradersAuditIndex(): Promise<{
    traders: Record<string, TraderAuditMapEntry>;
}> {
    const res = await apiFetch(`${API_BASE}/traders/audit`, { auth: false });
    return (await handleResponse(res)).json();
}

export interface MyTraderContribution {
    id: number;
    trader_id: string;
    action: string;
    source: "chatlog" | "manual" | null;
    trader_type: TraderType | null;
    after_payload: Record<string, unknown> | null;
    submission_stats: Record<string, unknown> | null;
    duplicate_flagged: boolean;
    created_at: string;
}

export interface MyTraderContributionStats {
    total_added: number;
    added_last_7d: number;
    chatlog_added: number;
    manual_added: number;
    last_submission_at: string | null;
}

export async function getMyTraderContributions(params: {
    limit?: number;
    offset?: number;
} = {}): Promise<{
    items: MyTraderContribution[];
    total: number;
    stats: MyTraderContributionStats;
}> {
    const qs = new URLSearchParams();
    if (params.limit != null) qs.set("limit", String(params.limit));
    if (params.offset != null) qs.set("offset", String(params.offset));
    const suffix = qs.toString() ? `?${qs}` : "";
    const res = await apiFetch(`${API_BASE}/account/contribute-traders${suffix}`);
    return (await handleResponse(res)).json();
}

// --- Admin Traders ----------------------------------------------------------

export interface AdminTraderAuditRow {
    id: number;
    trader_id: string;
    action: string;
    source: "chatlog" | "manual" | "admin" | null;
    trader_type: TraderType | null;
    actor_api_key_id: string | null;
    actor_display_name: string | null;
    before_payload: Record<string, unknown> | null;
    after_payload: Record<string, unknown> | null;
    submission_stats: Record<string, unknown> | null;
    duplicate_flagged: boolean;
    created_at: string;
}

export async function adminListTraderAudit(params: {
    trader_id?: string;
    actor_api_key_id?: string;
    action?: string;
    trader_type?: TraderType;
    source?: string;
    duplicate_flagged?: boolean;
    limit?: number;
    offset?: number;
} = {}): Promise<{
    audit: AdminTraderAuditRow[];
    total: number;
    limit: number;
    offset: number;
    next_offset: number | null;
}> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v != null) qs.set(k, String(v));
    }
    const suffix = qs.toString() ? `?${qs}` : "";
    const res = await apiFetch(`${API_BASE}/admin/traders/audit${suffix}`);
    return (await handleResponse(res)).json();
}

export interface AdminTraderRow {
    trader_id: string;
    actor_api_key_id: string | null;
    actor_display_name: string | null;
    label: string | null;
    trader_type: TraderType | null;
    source: "chatlog" | "manual" | null;
    coordinates: number[];
    submission_stats: Record<string, unknown> | null;
    duplicate_flagged: boolean;
    still_present: boolean;
    created_at: string;
}

export interface AdminTraderContributor {
    id: string;
    name: string;
    total_added: number;
    added_last_7d: number;
    last_submission_at: string | null;
}

export async function adminListTraders(params: {
    actor_api_key_id?: string;
    trader_type?: TraderType;
    limit?: number;
    offset?: number;
} = {}): Promise<{
    traders: AdminTraderRow[];
    total: number;
    limit: number;
    offset: number;
    next_offset: number | null;
    contributors: AdminTraderContributor[];
}> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v != null) qs.set(k, String(v));
    }
    const suffix = qs.toString() ? `?${qs}` : "";
    const res = await apiFetch(`${API_BASE}/admin/traders${suffix}`);
    return (await handleResponse(res)).json();
}

export async function adminEditTrader(
    traderId: string,
    body: { label?: string; trader_type?: TraderType; x?: number; z?: number },
): Promise<{ updated: string; feature: unknown }> {
    const res = await apiFetch(`${API_BASE}/admin/traders/${encodeURIComponent(traderId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    return (await handleResponse(res)).json();
}

export async function adminDeleteTrader(traderId: string): Promise<{
    deleted: string;
    feature: unknown;
}> {
    const res = await apiFetch(`${API_BASE}/admin/traders/${encodeURIComponent(traderId)}`, {
        method: "DELETE",
    });
    return (await handleResponse(res)).json();
}

export async function adminDeleteTradersByUser(actorApiKeyId: string): Promise<{
    deleted: number;
    trader_ids: string[];
}> {
    const res = await apiFetch(
        `${API_BASE}/admin/traders/by-user/${encodeURIComponent(actorApiKeyId)}`,
        { method: "DELETE" },
    );
    return (await handleResponse(res)).json();
}

export interface AdminTraderInArea {
    trader_id: string;
    label: string | null;
    trader_type: TraderType | null;
    x: number;
    z: number;
    actor_api_key_id: string | null;
    actor_display_name: string | null;
    source: "chatlog" | "manual" | null;
    created_at: string | null;
}

/**
 * Traders whose live position falls inside the world-coordinate box
 * (frontend +Z = north convention), joined with who/when/method metadata so
 * an admin can review before deleting from the map area tool.
 */
export async function adminListTradersInArea(box: {
    min_x: number;
    max_x: number;
    min_z: number;
    max_z: number;
}): Promise<{ traders: AdminTraderInArea[]; count: number }> {
    const qs = new URLSearchParams({
        min_x: String(Math.round(box.min_x)),
        max_x: String(Math.round(box.max_x)),
        min_z: String(Math.round(box.min_z)),
        max_z: String(Math.round(box.max_z)),
    });
    const res = await apiFetch(`${API_BASE}/admin/traders/in-area?${qs}`);
    return (await handleResponse(res)).json();
}

/** Hard-delete an explicit set of traders (map area tool). */
export async function adminBulkDeleteTraders(traderIds: string[]): Promise<{
    deleted: number;
    trader_ids: string[];
    not_found: string[];
}> {
    const res = await apiFetch(`${API_BASE}/admin/traders/bulk-delete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trader_ids: traderIds, confirm: true }),
    });
    return (await handleResponse(res)).json();
}

export async function adminRevertTraderAudit(auditId: number): Promise<{
    reverted: string;
    audit_id: number;
    still_present: boolean;
}> {
    const res = await apiFetch(`${API_BASE}/admin/traders/audit/${auditId}/revert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
    });
    return (await handleResponse(res)).json();
}


export async function adminListBackupDownloadRedemptions(
    linkId: number,
): Promise<{ redemptions: BackupDownloadRedemption[] }> {
    const res = await apiFetch(
        `${API_BASE}/admin/backups/download-links/${linkId}/redemptions`,
    );
    return (await handleResponse(res)).json();
}

export async function adminRevokeBackupDownloadLink(
    linkId: number,
): Promise<{ revoked: boolean; link: BackupDownloadLink }> {
    const res = await apiFetch(
        `${API_BASE}/admin/backups/download-links/${linkId}`,
        { method: "DELETE" },
    );
    return (await handleResponse(res)).json();
}


// ---------------------------------------------------------------------------
// Admin � WebAuthn / passkey 2FA (Phase 4c)
// ---------------------------------------------------------------------------

export interface WebAuthnStatus {
    configured: boolean;
    enrolled: boolean;
    enforced: boolean;
    /** Global strict-mode toggle (admin-controlled, stored server-side). */
    strict_mode?: boolean;
    session_ttl_seconds: number;
}

export interface StrictModeStatus {
    enabled: boolean;
    /** True when the acting admin has enrolled at least one passkey. */
    self_enrolled: boolean;
    /** True when this admin may toggle strict mode (i.e. is self_enrolled). */
    can_toggle: boolean;
}

export interface WebAuthnCredential {
    id: number;
    name: string;
    created_at: string | null;
    last_used_at: string | null;
}

export async function adminWebauthnStatus(): Promise<WebAuthnStatus> {
    const res = await apiFetch(`${API_BASE}/admin/webauthn/status`);
    return (await handleResponse(res)).json();
}

export async function adminWebauthnGetStrictMode(): Promise<StrictModeStatus> {
    const res = await apiFetch(`${API_BASE}/admin/webauthn/strict-mode`);
    return (await handleResponse(res)).json();
}

export async function adminWebauthnSetStrictMode(enabled: boolean): Promise<{ enabled: boolean }> {
    const res = await apiFetch(`${API_BASE}/admin/webauthn/strict-mode`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
    });
    return (await handleResponse(res)).json();
}

export async function adminWebauthnListCredentials(): Promise<{ credentials: WebAuthnCredential[] }> {
    const res = await apiFetch(`${API_BASE}/admin/webauthn/credentials`);
    return (await handleResponse(res)).json();
}

export async function adminWebauthnDeleteCredential(id: number): Promise<void> {
    const res = await apiFetch(`${API_BASE}/admin/webauthn/credentials/${id}`, {
        method: "DELETE",
    });
    await handleResponse(res);
}

export async function adminWebauthnRegisterBegin(name: string): Promise<{ options: unknown }> {
    const res = await apiFetch(`${API_BASE}/admin/webauthn/register/begin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
    });
    return (await handleResponse(res)).json();
}

export async function adminWebauthnRegisterComplete(name: string, credential: unknown): Promise<{ registered: boolean; id: number }> {
    const res = await apiFetch(`${API_BASE}/admin/webauthn/register/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, credential }),
    });
    return (await handleResponse(res)).json();
}

export async function adminWebauthnAuthBegin(): Promise<{ options: unknown }> {
    const res = await apiFetch(`${API_BASE}/admin/webauthn/auth/begin`, {
        method: "POST",
    });
    return (await handleResponse(res)).json();
}

export async function adminWebauthnAuthComplete(credential: unknown): Promise<{ session_token: string; expires_in: number }> {
    const res = await apiFetch(`${API_BASE}/admin/webauthn/auth/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credential }),
    });
    return (await handleResponse(res)).json();
}

export async function adminWebauthnLogout(): Promise<void> {
    try {
        await apiFetch(`${API_BASE}/admin/webauthn/logout`, {
            method: "POST",
        });
    } catch {
        // best effort � clear locally regardless
    }
    clearAdminSession();
}

// --- Admin: Resources overlay (worldgen reconstruction) ---

export interface ResourcesActiveBundle {
    seed: string;
    vs_version: string;
    generated_at: string | null;
    world_bounds: { min_x: number; max_x: number; min_z: number; max_z: number } | null;
    size_bytes: number;
    deposit_type_count: number;
    layer_count: number;
}

export interface ResourcesStatus {
    active_bundle: ResourcesActiveBundle | null;
    canonical: { seed: string; vs_version: string };
}

export async function getResourcesStatus(): Promise<ResourcesStatus> {
    const res = await apiFetch(`${API_BASE}/admin/resources/status`);
    return (await handleResponse(res)).json();
}

/**
 * Stream a resources-overlay bundle (.zip) to the backend, reporting
 * percentage progress as bytes are uploaded. The backend spools the file
 * to local disk and returns ``{job_id}`` immediately (HTTP 202); the
 * actual unpack into R2 then runs in a background worker. Poll
 * ``getResourcesUploadJob`` for live progress.
 */
export async function uploadResourcesBundle(
    file: File,
    onProgress?: (percent: number) => void,
): Promise<{ job_id: string; size_bytes: number }> {
    const url = `${UPLOAD_API_BASE}/admin/resources/upload`;
    const globalHeaders = await buildGlobalHeaders(url);
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", url);
        for (const [headerName, headerValue] of Object.entries(globalHeaders)) {
            xhr.setRequestHeader(headerName, headerValue);
        }
        xhr.setRequestHeader("Content-Type", "application/zip");
        xhr.upload.onprogress = (e) => {
            if (e.lengthComputable && onProgress) {
                onProgress(Math.min(Math.round((e.loaded / e.total) * 100), 100));
            }
        };
        xhr.onload = () => {
            if (xhr.status === 401) {
                clearAdminSession();
                window.dispatchEvent(new Event("auth-rejected"));
            }
            if (xhr.status >= 200 && xhr.status < 300) {
                onProgress?.(100);
                try {
                    resolve(JSON.parse(xhr.responseText));
                } catch (e) {
                    reject(new Error(`Invalid JSON in response: ${e}`));
                }
                return;
            }
            let detail: ApiErrorDetail | string = `Upload failed (${xhr.status})`;
            try {
                const body = JSON.parse(xhr.responseText);
                if (body && body.detail !== undefined && body.detail !== null) {
                    detail = body.detail;
                }
            } catch {
                // ignore
            }
            reject(new ApiError(detail, xhr.status));
        };
        xhr.onerror = () => reject(new Error("Network error during bundle upload"));
        xhr.send(file);
    });
}

export type ResourcesUploadJobStatus = "unpacking" | "swapping" | "complete" | "failed";

export interface ResourcesUploadJob {
    id: string;
    seed: string;
    vs_version: string;
    status: ResourcesUploadJobStatus;
    phase: string | null;
    total_files: number;
    processed_files: number;
    total_bytes: number;
    uploaded_bytes: number;
    error: string | null;
    created_at: string | null;
    updated_at: string | null;
    completed_at: string | null;
}

export async function getResourcesUploadJob(jobId: string): Promise<ResourcesUploadJob> {
    const res = await apiFetch(`${API_BASE}/admin/resources/jobs/${encodeURIComponent(jobId)}`);
    return (await handleResponse(res)).json();
}

export async function getActiveResourcesUploadJob(): Promise<ResourcesUploadJob | null> {
    const res = await apiFetch(`${API_BASE}/admin/resources/jobs/active`);
    const body = await (await handleResponse(res)).json();
    return body.job ?? null;
}

export interface ResourcesManifest {
    schema_version: number;
    seed: string;
    vs_version: string;
    generated_at: string | null;
    world_bounds: { min_x: number; max_x: number; min_z: number; max_z: number } | null;
    layers: Array<{
        id: string;
        kind: "heatmap" | string;
        legend?: { values: Array<{ id: string; label: string; color: string }> };
        scale?: { min: number; max: number; unit: string };
        levels: number[];
    }>;
    deposit_types: Array<{ id: string; label: string; color: string }>;
    presigned_tiles: Record<string, Record<string, Array<{ cx: number; cy: number; url: string }>>>;
    presigned_tiles_expires_at: string;
}

export async function getResourcesManifest(): Promise<ResourcesManifest> {
    const res = await apiFetch(`${API_BASE}/admin/resources/manifest`);
    return (await handleResponse(res)).json();
}

export interface ResourceDeposit {
    type: string;
    x: number;
    y: number;
    z: number;
    qty: number | null;
    richness: number | null;
}

export async function getResourcesDeposits(opts: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    types?: string[];
    cursor?: number | null;
    signal?: AbortSignal;
}): Promise<{ deposits: ResourceDeposit[]; next_cursor: number | null; page_limit: number }> {
    const params = new URLSearchParams({
        min_x: String(opts.minX),
        max_x: String(opts.maxX),
        min_z: String(opts.minZ),
        max_z: String(opts.maxZ),
    });
    if (opts.types && opts.types.length > 0) params.set("types", opts.types.join(","));
    if (opts.cursor != null) params.set("cursor", String(opts.cursor));
    const res = await apiFetch(`${API_BASE}/admin/resources/deposits?${params.toString()}`, {
        signal: opts.signal,
    });
    return (await handleResponse(res)).json();
}


// --- Admin Usage dashboard --------------------------------------------------

export type UsageGranularity = "hour" | "day" | "week";

export interface UsageWindow {
    from: string;
    to: string;
}

export interface UsageSummary extends UsageWindow {
    previous_from: string;
    previous_to: string;
    totals: {
        events: number;
        previous_events: number;
        distinct_actors: number;
        distinct_ips: number;
        distinct_fingerprints: number;
        /** Keys merged via shared browser fingerprints ? an estimate. */
        estimated_users: number;
    };
    per_category: Array<{ category: string; count: number; previous_count: number }>;
}

export interface UsageTimeline extends UsageWindow {
    granularity: UsageGranularity;
    group_by: "category" | "event_type";
    buckets: Array<{ bucket: string; series: string; count: number }>;
}

export interface UsageHeatmap extends UsageWindow {
    cells: Array<{ day_of_week: number; hour: number; count: number }>;
}

export interface UsageContributions extends UsageWindow {
    granularity: UsageGranularity;
    buckets: Array<{ bucket: string; event_type: string; count: number }>;
    known_event_types: string[];
}

export interface UsageAdminActivity extends UsageWindow {
    granularity: UsageGranularity;
    /** Echo of the applied actor filter; ``null`` = all admins. */
    actor_api_key_id: string | null;
    /** Admins active in the window (ignores the actor filter). */
    actors: Array<{ actor_api_key_id: string; display_name: string | null; count: number }>;
    buckets: Array<{ bucket: string; action: string; count: number }>;
    recent: Array<{
        id: number;
        created_at: string;
        action: string;
        actor_api_key_id: string | null;
        metadata: Record<string, unknown> | null;
    }>;
}

export interface UsageQueueVelocity extends UsageWindow {
    queues: {
        map_contributions?: { median_seconds: number | null; p90_seconds: number | null; reviewed: number };
        landmark_edits?: { median_seconds: number | null; p90_seconds: number | null; reviewed: number };
        tl_screenshots?: { median_seconds: number | null; p90_seconds: number | null; reviewed: number };
    };
    backlog: { map_contributions: number; landmark_edits: number; tl_screenshots: number };
}

export interface UsageDownloads extends UsageWindow {
    granularity: UsageGranularity;
    buckets: Array<{ bucket: string; success: boolean; count: number }>;
    recent: Array<{
        id: number;
        link_id: number;
        redeemed_at: string | null;
        ip_hash: string | null;
        user_agent: string | null;
        success: boolean;
        failure_reason: string | null;
    }>;
}

export interface UsageModeration extends UsageWindow {
    granularity: UsageGranularity;
    bans_created: Array<{ bucket: string; count: number }>;
    flags_created: Array<{ bucket: string; count: number }>;
    flags_resolved: Array<{ bucket: string; count: number }>;
}

export interface UsageApiKeys extends UsageWindow {
    granularity: UsageGranularity;
    min_activity_gap_seconds?: number;
    new_keys: Array<{ bucket: string; count: number }>;
    active_keys: Array<{ bucket: string; count: number }>;
}

export interface UsageTopActors extends UsageWindow {
    category: string | null;
    actors: Array<{
        actor_api_key_id: string;
        display_name: string | null;
        count: number;
    }>;
}

export interface UsagePages extends UsageWindow {
    granularity: UsageGranularity;
    selected_path: string | null;
    top: Array<{
        path: string;
        views: number;
        distinct_actors: number;
        distinct_ips: number;
        distinct_fps: number;
    }>;
    timeline: Array<{ bucket: string; path: string; count: number }>;
}

export interface UsagePageEntities extends UsageWindow {
    path: string;
    top: Array<{
        ref: string;
        label: string | null;
        views: number;
        distinct_actors: number;
        distinct_ips: number;
        distinct_fps: number;
        /** Views with no signed-in actor (not reflected in ``distinct_actors``). */
        anonymous_views: number;
    }>;
}

export interface UsageMapLayers extends UsageWindow {
    granularity: UsageGranularity;
    min_activity_gap_seconds?: number;
    snapshot_total: number;
    layers: Array<{
        layer: string;
        enable_count: number;
        distinct_actors: number;
        total_dwell_ms: number;
        avg_dwell_ms: number;
        median_dwell_ms: number;
        p90_dwell_ms: number;
        snapshot_on_count: number;
        snapshot_on_actors: number;
    }>;
    timeline: Array<{ bucket: string; series: string; count: number }>;
    snapshot_timeline: Array<{ bucket: string; series: string; count: number }>;
    top_settings: Array<{ layer: string; setting: string; value: string; count: number }>;
}

export interface UsageIdentityCounts {
    keys: number;
    ips: number;
    fingerprints: number;
    /** Keys / fingerprints merged into estimated real users. */
    merged: number;
}

export interface UsageIdentityKey {
    api_key_id: string;
    api_key: string | null;
    name: string | null;
    display_name: string | null;
    created_at: string | null;
    last_used_at: string | null;
    revoked: boolean;
}

export interface UsageIdentities extends UsageWindow {
    granularity: UsageGranularity;
    /** First fingerprint ever recorded; earlier data has no fingerprints. */
    data_since: string | null;
    totals: UsageIdentityCounts;
    timeline: Array<{ bucket: string } & UsageIdentityCounts>;
    clusters: Array<{ keys: UsageIdentityKey[]; fingerprints: number }>;
    top_fingerprints: Array<{
        fp: string;
        keys: number;
        ips: number;
        hits: number;
        first_seen: string | null;
        last_seen: string | null;
    }>;
}

export interface UsageActorHistory {
    from: string;
    to: string;
    display_name: string | null;
    events: Array<{
        created_at: string;
        event_type: string;
        category: string;
        metadata: Record<string, unknown>;
    }>;
    limit: number;
    offset: number;
    has_more: boolean;
}

export type PromoAction =
    | "impression"
    | "details_open"
    | "map_click"
    | "announcement_click"
    | "dismiss";

export interface UsagePromoActionStat {
    count: number;
    distinct_actors: number;
    distinct_ips: number;
    distinct_fps: number;
}

export interface UsagePromo extends UsageWindow {
    granularity: UsageGranularity;
    selected_promo_id: string | null;
    promo_ids: string[];
    summary: Record<PromoAction, UsagePromoActionStat>;
    dismiss_split: { after_details: number; outright: number; unknown: number };
    by_promo: Array<{ promo_id: string; actions: Record<PromoAction, number> }>;
    timeline: Array<{ bucket: string; series: PromoAction; count: number }>;
    recent: Array<{
        created_at: string;
        action: PromoAction;
        promo_id: string | null;
        after_details: boolean | null;
        actor: string | null;
    }>;
}

export type GuideUsageAction = "shown" | "completed" | "skipped";

export interface UsageGuideRow {
    guide_id: string;
    shown: number;
    shown_auto: number;
    shown_manual: number;
    completed: number;
    skipped: number;
    visitors_shown: number;
    visitors_completed: number;
    visitors_skipped: number;
}

export interface UsageGuides extends UsageWindow {
    granularity: UsageGranularity;
    selected_guide_id: string | null;
    by_guide: UsageGuideRow[];
    skip_steps: Array<{ step: number; count: number }>;
    timeline: Array<{ bucket: string; series: GuideUsageAction; count: number }>;
}

export type GroupingFileUsageAction = "export" | "import" | "import_invalid";

export interface UsageGroupings extends UsageWindow {
    granularity: UsageGranularity;
    summary: Record<GroupingFileUsageAction, { count: number; visitors: number; groupings: number }>;
    import_modes: { merge: number; replace: number };
    timeline: Array<{ bucket: string; series: GroupingFileUsageAction; count: number }>;
    recent: Array<{
        created_at: string;
        action: GroupingFileUsageAction;
        mode: "merge" | "replace" | null;
        count: number | null;
        actor: string | null;
    }>;
}

export interface UsageWindowParams {
    from?: string;
    to?: string;
}

export type ConverterUsageAction = "convert" | "quick_pick" | "swap" | "shared_open";

export interface UsageConverterItemRow {
    item_id: number;
    name: string | null;
    count: number;
    visitors: number;
}

export interface UsageConverter extends UsageWindow {
    granularity: UsageGranularity;
    page_views: { count: number; visitors: number };
    summary: Record<ConverterUsageAction, { count: number; visitors: number }>;
    /** `lines` is capped at 5 (= "5+"). */
    basket_sizes: Array<{ lines: number; count: number }>;
    bases: Array<{ value: string; count: number }>;
    windows: Array<{ value: string; count: number }>;
    top_targets: UsageConverterItemRow[];
    top_inputs: UsageConverterItemRow[];
    top_pairs: Array<{
        from_id: number;
        from_name: string | null;
        to_id: number;
        to_name: string | null;
        count: number;
        visitors: number;
    }>;
    top_quick_picks: UsageConverterItemRow[];
    /** `view` = page views of /market/converter. */
    timeline: Array<{ bucket: string; series: ConverterUsageAction | "view"; count: number }>;
    recent: Array<{
        created_at: string;
        action: ConverterUsageAction;
        have: string[];
        want: string | null;
        basis: string | null;
        window: string | null;
        gears: number | null;
        actor: string | null;
    }>;
}

export interface UsageGranularityParams extends UsageWindowParams {
    granularity?: UsageGranularity;
}

export type MarketUsageAction = "control" | "item_open" | "export";

export interface UsageMarketControls extends UsageWindow {
    granularity: UsageGranularity;
    page: "overview" | "insights";
    page_views: { count: number; visitors: number };
    summary: Record<MarketUsageAction, { count: number; visitors: number }>;
    /** Distinct visitors with any recorded interaction on the page. */
    interacted_visitors: number;
    /** Sorted by `count` desc; `values` = most-picked values (top N). */
    controls: Array<{
        control: string;
        count: number;
        visitors: number;
        values: Array<{ value: string; count: number; visitors: number }>;
    }>;
    open_sources: Array<{ source: "screener" | "highlight"; count: number; visitors: number }>;
    top_opened_items: UsageConverterItemRow[];
    highlight_opens: Array<{ detail: string; count: number; visitors: number }>;
    /** `series` = "view", a control widget (e.g. "trends", "filter"), "item_open" or "export". */
    timeline: Array<{ bucket: string; series: string; count: number }>;
    recent: Array<{
        created_at: string;
        action: MarketUsageAction;
        control: string | null;
        value: string | null;
        source: string | null;
        detail: string | null;
        item: string | null;
        item_id: number | null;
        position: number | null;
        rows: number | null;
        actor: string | null;
    }>;
}

export type ItemSearchUsageAction =
    | "search"
    | "filter"
    | "result_click"
    | "recent_click"
    | "recent_clear";

/** How a visitor left the Item Search page towards an item. */
export type ItemSearchClickSource = "recent" | "search" | "filter" | "browse";

export interface UsageItemSearch extends UsageWindow {
    granularity: UsageGranularity;
    page_views: { count: number; visitors: number };
    summary: Record<ItemSearchUsageAction, { count: number; visitors: number }>;
    click_sources: Array<{ source: ItemSearchClickSource; count: number; visitors: number }>;
    top_queries: Array<{
        q: string;
        count: number;
        visitors: number;
        avg_results: number | null;
        clicks: number;
    }>;
    zero_result_queries: Array<{ q: string; count: number; visitors: number }>;
    top_result_items: UsageConverterItemRow[];
    top_recent_items: UsageConverterItemRow[];
    filters: Array<{ filter: string; value: string | null; count: number; visitors: number }>;
    /** Result-click positions (1-based, bucketed), split by whether a query was typed. */
    positions: Array<{ bucket: string; search: number; browse: number }>;
    /** `view` = page views of /market/items. */
    timeline: Array<{ bucket: string; series: ItemSearchUsageAction | "view"; count: number }>;
    recent: Array<{
        created_at: string;
        action: ItemSearchUsageAction;
        q: string | null;
        results: number | null;
        item: string | null;
        item_id: number | null;
        position: number | null;
        filter: string | null;
        value: string | null;
        count: number | null;
        actor: string | null;
    }>;
}

function _usageQS(params: Record<string, string | number | undefined | null>): string {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v == null || v === "") continue;
        qs.set(k, String(v));
    }
    const s = qs.toString();
    return s ? `?${s}` : "";
}

async function _usageGet<T>(path: string, params: Record<string, string | number | undefined | null>, signal?: AbortSignal): Promise<T> {
    const res = await apiFetch(`${API_BASE}/admin/usage/${path}${_usageQS(params)}`, {
        signal,
    });
    return (await handleResponse(res)).json();
}

export const adminUsage = {
    summary: (p: UsageWindowParams, signal?: AbortSignal) =>
        _usageGet<UsageSummary>("summary", { from: p.from, to: p.to }, signal),
    timeline: (p: UsageGranularityParams & { group_by?: "category" | "event_type"; category?: string; event_type?: string }, signal?: AbortSignal) =>
        _usageGet<UsageTimeline>("timeline", { from: p.from, to: p.to, granularity: p.granularity, group_by: p.group_by, category: p.category, event_type: p.event_type }, signal),
    heatmap: (p: UsageWindowParams & { category?: string }, signal?: AbortSignal) =>
        _usageGet<UsageHeatmap>("heatmap", { from: p.from, to: p.to, category: p.category }, signal),
    contributions: (p: UsageGranularityParams, signal?: AbortSignal) =>
        _usageGet<UsageContributions>("contributions", { from: p.from, to: p.to, granularity: p.granularity }, signal),
    adminActivity: (p: UsageGranularityParams & { limit_recent?: number; actor_api_key_id?: string | null }, signal?: AbortSignal) =>
        _usageGet<UsageAdminActivity>("admin-activity", { from: p.from, to: p.to, granularity: p.granularity, limit_recent: p.limit_recent, actor_api_key_id: p.actor_api_key_id }, signal),
    queueVelocity: (p: UsageWindowParams, signal?: AbortSignal) =>
        _usageGet<UsageQueueVelocity>("queue-velocity", { from: p.from, to: p.to }, signal),
    downloads: (p: UsageGranularityParams & { limit_recent?: number }, signal?: AbortSignal) =>
        _usageGet<UsageDownloads>("downloads", { from: p.from, to: p.to, granularity: p.granularity, limit_recent: p.limit_recent }, signal),
    moderation: (p: UsageGranularityParams, signal?: AbortSignal) =>
        _usageGet<UsageModeration>("moderation", { from: p.from, to: p.to, granularity: p.granularity }, signal),
    apiKeys: (p: UsageGranularityParams & { exclude_unused?: boolean; min_activity_gap_seconds?: number }, signal?: AbortSignal) =>
        _usageGet<UsageApiKeys>("api-keys", { from: p.from, to: p.to, granularity: p.granularity, exclude_unused: p.exclude_unused ? "true" : undefined, min_activity_gap_seconds: p.min_activity_gap_seconds ? p.min_activity_gap_seconds : undefined }, signal),
    topActors: (p: UsageWindowParams & { category?: string; limit?: number }, signal?: AbortSignal) =>
        _usageGet<UsageTopActors>("top-actors", { from: p.from, to: p.to, category: p.category, limit: p.limit }, signal),
    pages: (p: UsageGranularityParams & { limit?: number; path?: string }, signal?: AbortSignal) =>
        _usageGet<UsagePages>("pages", { from: p.from, to: p.to, granularity: p.granularity, limit: p.limit, path: p.path }, signal),
    pageEntities: (p: UsageWindowParams & { path: string; limit?: number }, signal?: AbortSignal) =>
        _usageGet<UsagePageEntities>("page-entities", { from: p.from, to: p.to, path: p.path, limit: p.limit }, signal),
    mapLayers: (p: UsageGranularityParams & { settings_limit?: number; min_activity_gap_seconds?: number }, signal?: AbortSignal) =>
        _usageGet<UsageMapLayers>("map-layers", { from: p.from, to: p.to, granularity: p.granularity, settings_limit: p.settings_limit, min_activity_gap_seconds: p.min_activity_gap_seconds ? p.min_activity_gap_seconds : undefined }, signal),
    identities: (p: UsageGranularityParams & { limit?: number }, signal?: AbortSignal) =>
        _usageGet<UsageIdentities>("identities", { from: p.from, to: p.to, granularity: p.granularity, limit: p.limit }, signal),
    actorHistory: (
        p: UsageWindowParams & { api_key: string; limit?: number; offset?: number },
        signal?: AbortSignal,
    ) =>
        _usageGet<UsageActorHistory>(
            `actor/${encodeURIComponent(p.api_key)}`,
            { from: p.from, to: p.to, limit: p.limit, offset: p.offset },
            signal,
        ),
    promo: (
        p: UsageGranularityParams & { promo_id?: string; recent_limit?: number },
        signal?: AbortSignal,
    ) =>
        _usageGet<UsagePromo>("promo", {
            from: p.from,
            to: p.to,
            granularity: p.granularity,
            promo_id: p.promo_id,
            recent_limit: p.recent_limit,
        }, signal),
    guides: (p: UsageGranularityParams & { guide_id?: string }, signal?: AbortSignal) =>
        _usageGet<UsageGuides>("guides", {
            from: p.from,
            to: p.to,
            granularity: p.granularity,
            guide_id: p.guide_id,
        }, signal),
    groupings: (p: UsageGranularityParams & { recent_limit?: number }, signal?: AbortSignal) =>
        _usageGet<UsageGroupings>("groupings", {
            from: p.from,
            to: p.to,
            granularity: p.granularity,
            recent_limit: p.recent_limit,
        }, signal),
    converter: (
        p: UsageGranularityParams & { top_limit?: number; recent_limit?: number },
        signal?: AbortSignal,
    ) =>
        _usageGet<UsageConverter>("converter", {
            from: p.from,
            to: p.to,
            granularity: p.granularity,
            top_limit: p.top_limit,
            recent_limit: p.recent_limit,
        }, signal),
    itemSearch: (
        p: UsageGranularityParams & { top_limit?: number; recent_limit?: number },
        signal?: AbortSignal,
    ) =>
        _usageGet<UsageItemSearch>("item-search", {
            from: p.from,
            to: p.to,
            granularity: p.granularity,
            top_limit: p.top_limit,
            recent_limit: p.recent_limit,
        }, signal),
    marketControls: (
        p: UsageGranularityParams & {
            page: "overview" | "insights";
            values_limit?: number;
            top_limit?: number;
            recent_limit?: number;
        },
        signal?: AbortSignal,
    ) =>
        _usageGet<UsageMarketControls>("market-controls", {
            page: p.page,
            from: p.from,
            to: p.to,
            granularity: p.granularity,
            values_limit: p.values_limit,
            top_limit: p.top_limit,
            recent_limit: p.recent_limit,
        }, signal),
    savedRoutes: (
        p: UsageGranularityParams & {
            top_limit?: number;
            recent_limit?: number;
            recent_offset?: number;
            heatmap_cell?: number;
        },
        signal?: AbortSignal,
    ) =>
        _usageGet<SavedRoutesBundle>("saved-routes", {
            from: p.from,
            to: p.to,
            granularity: p.granularity,
            top_limit: p.top_limit,
            recent_limit: p.recent_limit,
            recent_offset: p.recent_offset,
            heatmap_cell: p.heatmap_cell,
        }, signal),
};


// --- Saved route analytics (route planner) ---------------------------------

export interface SavedRouteLeg {
    kind: "walk" | "tl";
    from: { x: number; z: number };
    to: { x: number; z: number };
    seconds: number;
    blocks?: number;
    tlId?: string;
}

export interface RouteAnalyticsSavePayload {
    from: { x: number; z: number };
    to: { x: number; z: number };
    from_label?: string | null;
    to_label?: string | null;
    legs: SavedRouteLeg[];
    total_seconds: number;
    walk_blocks: number;
    tl_hops: number;
    walk_speed?: number | null;
    tl_penalty_seconds?: number | null;
    k_neighbors?: number | null;
}

export interface RouteAnalyticsSaveResponse {
    status: "inserted" | "merged";
    save_count: number;
}

export type RouteEndpointSource = "map-click" | "landmark" | "paste" | "favorite" | "url";
export type RoutePlannerModeKind = "route" | "rendezvous" | "sailboat";

export interface RouteAnalyticsPlanPayload {
    mode: RoutePlannerModeKind;
    from: { x: number; z: number };
    to: { x: number; z: number };
    from_label?: string | null;
    to_label?: string | null;
    from_source?: RouteEndpointSource | null;
    to_source?: RouteEndpointSource | null;
    legs: SavedRouteLeg[];
    total_seconds: number;
    walk_blocks: number;
    tl_hops: number;
    walk_speed?: number | null;
    tl_penalty_seconds?: number | null;
    k_neighbors?: number | null;
    number_of_routes?: number | null;
    elk_friendly_only?: boolean | null;
    /** Only the settings that differ from client defaults. */
    settings?: Record<string, string | number | boolean>;
    selected_index?: number | null;
    num_alternatives?: number | null;
}

export interface RouteAnalyticsPlanResponse {
    status: "inserted" | "merged";
    plan_count: number;
}

export type RouteAnalyticsInteractionPayload =
    | { type: "segment_focused"; leg_kind: "walk" | "tl" }
    | { type: "selected"; selected_index: number; num_alternatives?: number };

export const routeAnalytics = {
    async save(payload: RouteAnalyticsSavePayload, signal?: AbortSignal): Promise<RouteAnalyticsSaveResponse> {
        const res = await apiFetch(`${API_BASE}/route-analytics/save`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            signal,
        });
        return (await handleResponse(res)).json();
    },
    async plan(payload: RouteAnalyticsPlanPayload, signal?: AbortSignal): Promise<RouteAnalyticsPlanResponse> {
        const res = await apiFetch(`${API_BASE}/route-analytics/plan`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            signal,
        });
        return (await handleResponse(res)).json();
    },
    async interaction(payload: RouteAnalyticsInteractionPayload, signal?: AbortSignal): Promise<{ status: string }> {
        const res = await apiFetch(`${API_BASE}/route-analytics/interaction`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            signal,
        });
        return (await handleResponse(res)).json();
    },
};


// --- Saved Routes admin bundle + public road-workers page ------------------

export interface SavedRoutesSummary {
    total_saves: number;
    distinct_routes: number;
    distinct_identities: number;
    avg_detour_ratio: number | null;
}

export interface SavedRoutesTimelineBucket {
    bucket: string;
    saves: number;
    distinct_routes: number;
}

export interface SavedRouteTopRow {
    saves: number;
    from: { x: number; z: number };
    to: { x: number; z: number };
    from_label: string | null;
    to_label: string | null;
    total_seconds: number;
    walk_blocks: number;
    tl_hops: number;
    straight_line_blocks: number;
    detour_ratio: number | null;
}

export interface SavedRouteEdgeRow {
    edge: string;
    from: { x: number; z: number };
    to: { x: number; z: number };
    saves: number;
}

export interface SavedRouteHeatmap {
    cell_blocks: number;
    from: Array<{ x: number; z: number; saves: number }>;
    to: Array<{ x: number; z: number; saves: number }>;
}

export interface SavedRouteRecentRow {
    id: number;
    created_at: string;
    last_saved_at: string;
    save_count: number;
    actor_api_key_id: string | null;
    ip_hash_short: string | null;
    from: { x: number; z: number };
    to: { x: number; z: number };
    from_label: string | null;
    to_label: string | null;
    total_seconds: number;
    walk_blocks: number;
    tl_hops: number;
    straight_line_blocks: number;
    detour_ratio: number | null;
}

export interface SavedRoutesBundle extends UsageWindow {
    granularity: UsageGranularity;
    summary: SavedRoutesSummary;
    timeline: SavedRoutesTimelineBucket[];
    top_routes: SavedRouteTopRow[];
    top_tl_edges: SavedRouteEdgeRow[];
    top_start_hops: SavedRouteEdgeRow[];
    endpoint_heatmap: SavedRouteHeatmap;
    recent: SavedRouteRecentRow[];
}

export interface PublicRoadWorkersBundle extends UsageWindow {
    window_days: number;
    summary: SavedRoutesSummary;
    timeline: SavedRoutesTimelineBucket[];
    top_routes: SavedRouteTopRow[];
    top_tl_edges: SavedRouteEdgeRow[];
    top_start_hops: SavedRouteEdgeRow[];
    endpoint_heatmap: SavedRouteHeatmap;
}

export const publicRoadWorkers = {
    async get(days?: number, signal?: AbortSignal): Promise<PublicRoadWorkersBundle> {
        const qs = days != null ? `?days=${encodeURIComponent(days)}` : "";
        const res = await apiFetch(`${API_BASE}/public/road-workers${qs}`, {
            auth: false,
            signal,
        });
        return (await handleResponse(res)).json();
    },
};


// --- Admin Route Planner analytics (planned_routes) ------------------------

export interface RoutePlannerSummary {
    total_plans: number;
    distinct_routes: number;
    distinct_identities: number;
    route_plans: number;
    rendezvous_plans: number;
    sailboat_plans: number;
    avg_detour_ratio: number | null;
}

export interface RoutePlannerTimelineBucket {
    bucket: string;
    plans: number;
    rendezvous_plans: number;
    sailboat_plans: number;
}

export interface RoutePlannerSourceRow {
    source: string;
    plans: number;
}

export interface RoutePlannerSourceBreakdown {
    from: RoutePlannerSourceRow[];
    to: RoutePlannerSourceRow[];
}

export interface RoutePlannerSettingValue {
    value: string | null;
    plans: number;
}

export interface RoutePlannerSettingRow {
    key: string;
    changed_plans: number;
    values: RoutePlannerSettingValue[];
}

export interface RoutePlannerSettingsBreakdown {
    total_plans: number;
    settings: RoutePlannerSettingRow[];
}

export interface RoutePlannerRankRow {
    rank: number;
    plans: number;
}

export interface RoutePlannerSelectedRankBreakdown {
    total_plans: number;
    overrode_best: number;
    ranks: RoutePlannerRankRow[];
}

export interface RoutePlannerInteractionCounts {
    segment_focused: number;
    selected: number;
}

export interface RoutePlannerTopRoute {
    route_signature: string;
    plans: number;
    last_planned_at: string;
    from: { x: number; z: number };
    to: { x: number; z: number };
    from_label: string | null;
    to_label: string | null;
    total_seconds: number;
    walk_blocks: number;
    tl_hops: number;
    straight_line_blocks: number;
    detour_ratio: number | null;
    mode: string;
}

export interface RoutePlannerEdgeRow {
    edge: string;
    from: { x: number; z: number };
    to: { x: number; z: number };
    plans: number;
}

export interface RoutePlannerEndpointHeatmap {
    cell_blocks: number;
    from: Array<{ x: number; z: number; plans: number }>;
    to: Array<{ x: number; z: number; plans: number }>;
}

export interface RoutePlannerBundle extends UsageWindow {
    granularity: UsageGranularity;
    summary: RoutePlannerSummary;
    timeline: RoutePlannerTimelineBucket[];
    source_breakdown: RoutePlannerSourceBreakdown;
    settings_breakdown: RoutePlannerSettingsBreakdown;
    selected_rank_breakdown: RoutePlannerSelectedRankBreakdown;
    interaction_counts: RoutePlannerInteractionCounts;
    top_routes: RoutePlannerTopRoute[];
    top_tl_edges: RoutePlannerEdgeRow[];
    endpoint_heatmap: RoutePlannerEndpointHeatmap;
}

export interface RoutePlannerFlowSegment {
    from: { x: number; z: number };
    to: { x: number; z: number };
    kind: "walk" | "tl";
    plans: number;
}

export interface RoutePlannerMapBundle {
    from: string;
    to: string;
    endpoint_heatmap: RoutePlannerEndpointHeatmap;
    route_flows: RoutePlannerFlowSegment[];
}

async function _routePlannerGet<T>(
    path: string,
    params: Record<string, string | number | undefined | null>,
    signal?: AbortSignal,
): Promise<T> {
    const res = await apiFetch(`${API_BASE}/admin/route-planner${path}${_usageQS(params)}`, {
        signal,
    });
    return (await handleResponse(res)).json();
}

export const adminRoutePlanner = {
    bundle: (
        p: UsageGranularityParams & { top_limit?: number; heatmap_cell?: number },
        signal?: AbortSignal,
    ) =>
        _routePlannerGet<RoutePlannerBundle>(
            "",
            {
                from: p.from,
                to: p.to,
                granularity: p.granularity,
                top_limit: p.top_limit,
                heatmap_cell: p.heatmap_cell,
            },
            signal,
        ),
    map: (
        p: UsageWindowParams & { heatmap_cell?: number; flow_limit?: number },
        signal?: AbortSignal,
    ) =>
        _routePlannerGet<RoutePlannerMapBundle>(
            "/map",
            {
                from: p.from,
                to: p.to,
                heatmap_cell: p.heatmap_cell,
                flow_limit: p.flow_limit,
            },
            signal,
        ),
};

// --- Site search ("Find a location") analytics ------------------------------

export type SiteSearchOutcome = "done" | "cancelled" | "error";

export interface SiteSearchAnalyticsPayload {
    outcome: SiteSearchOutcome;
    /** Active conditions only: `{ kind, ...params }` (no ids / enabled flags). */
    conditions: Array<{ kind: string } & Record<string, unknown>>;
    inactive_conditions: number;
    anchors: Array<{ x: number; z: number }>;
    sort: string;
    max_results: number;
    min_spacing: number;
    preset: string | null;
    preset_modified: boolean | null;
    from_share_link: boolean;
    auto_run: boolean;
    /** Completed runs this device had before this search. */
    device_runs: number;
    estimated_low_ms: number | null;
    estimated_high_ms: number | null;
    /** Click → outcome, measured on the client. */
    wait_ms: number;
    // Completed runs only.
    elapsed_ms?: number;
    download_bytes?: number;
    matched_area_km2?: number;
    matched_cells?: number;
    resolution?: "fine" | "coarse";
    candidate_count?: number;
    warnings?: string[];
    top_candidates?: Array<{ x: number; z: number; region_km2: number; score: number }>;
    funnel?: Array<{
        kind: string;
        phase: string;
        cells_in: number;
        cells_out: number;
        area_km2: number;
        ms: number;
        prep_ms: number;
    }>;
    error_message?: string;
}

export const siteSearchAnalytics = {
    async search(
        payload: SiteSearchAnalyticsPayload,
        signal?: AbortSignal,
    ): Promise<{ status: "inserted" | "merged"; search_count: number }> {
        const res = await apiFetch(`${API_BASE}/site-search-analytics/search`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            signal,
            keepalive: true,
        });
        return (await handleResponse(res)).json();
    },
};

export interface SiteSearchValueCount {
    value: string | null;
    searches: number;
}

export interface SiteSearchAdminSummary {
    total_searches: number;
    distinct_searches: number;
    distinct_identities: number;
    done: number;
    cancelled: number;
    errors: number;
    zero_result_searches: number;
    avg_conditions: number | null;
    preset_searches: number;
    shared_link_searches: number;
    anchor_searches: number;
    auto_run_searches: number;
    p50_elapsed_ms: number | null;
    p90_elapsed_ms: number | null;
    avg_matched_area_km2: number | null;
    avg_candidates: number | null;
}

export interface SiteSearchTimelineBucket {
    bucket: string;
    done: number;
    cancelled: number;
    errors: number;
    identities: number;
}

export interface SiteSearchKindRow {
    kind: string;
    searches: number;
    done: number;
    cancelled: number;
    errors: number;
    identities: number;
}

export interface SiteSearchCombinationRow {
    kinds: string[];
    searches: number;
    identities: number;
    zero_result: number;
}

export interface SiteSearchPresetRow {
    preset: string;
    as_is: number;
    modified: number;
}

export interface SiteSearchStepRow {
    kind: string;
    phase: string;
    runs: number;
    avg_pass_ratio: number | null;
    avg_ms: number | null;
    avg_prep_ms: number | null;
}

export interface SiteSearchTopRow {
    signature: string;
    searches: number;
    identities: number;
    last_searched_at: string;
    conditions: Array<{ kind: string } & Record<string, unknown>>;
    sort: string;
    anchor_count: number;
    preset: string | null;
    candidate_count: number | null;
    matched_area_km2: number | null;
    elapsed_ms: number | null;
}

export interface SiteSearchBundle extends UsageWindow {
    granularity: UsageGranularity;
    summary: SiteSearchAdminSummary;
    timeline: SiteSearchTimelineBucket[];
    kinds: SiteSearchKindRow[];
    /** kind → param → top values (null = open-ended bound). */
    params: Record<string, Record<string, SiteSearchValueCount[]>>;
    combinations: SiteSearchCombinationRow[];
    presets: SiteSearchPresetRow[];
    result_settings: {
        sort: SiteSearchValueCount[];
        max_results: SiteSearchValueCount[];
        min_spacing: SiteSearchValueCount[];
        condition_count: SiteSearchValueCount[];
        anchor_count: SiteSearchValueCount[];
    };
    performance: {
        elapsed_buckets: SiteSearchValueCount[];
        estimate: {
            runs: number;
            avg_actual_over_estimate: number | null;
            faster: number;
            within: number;
            slower: number;
        };
        avg_download_bytes: number | null;
        avg_download_bytes_when_downloading: number | null;
        searches_with_downloads: number;
        avg_wait_before_cancel_ms: number | null;
        avg_device_runs: number | null;
        steps: SiteSearchStepRow[];
    };
    results: {
        candidate_buckets: SiteSearchValueCount[];
        area_buckets: SiteSearchValueCount[];
        resolution: SiteSearchValueCount[];
        warnings: SiteSearchValueCount[];
    };
    heatmap: {
        cell_blocks: number;
        candidates: Array<{ x: number; z: number; searches: number }>;
        anchors: Array<{ x: number; z: number; searches: number }>;
    };
    top_searches: SiteSearchTopRow[];
    errors: Array<{ message: string; errors: number; last_seen_at: string }>;
}

export const adminSiteSearch = {
    async bundle(
        p: UsageGranularityParams & { top_limit?: number; heatmap_cell?: number },
        signal?: AbortSignal,
    ): Promise<SiteSearchBundle> {
        const qs = _usageQS({
            from: p.from,
            to: p.to,
            granularity: p.granularity,
            top_limit: p.top_limit,
            heatmap_cell: p.heatmap_cell,
        });
        const res = await apiFetch(`${API_BASE}/admin/site-search${qs}`, {
            signal,
        });
        return (await handleResponse(res)).json();
    },
};

// ---------------------------------------------------------------------------
// Community Groupings Library
//
// Mirrors backend/app/routes/grouping_library.py. Every endpoint 404s when the
// `grouping_library_enabled` feature flag is OFF, so callers should treat a 404
// as "feature unavailable" rather than an error.
// ---------------------------------------------------------------------------

export type GroupingLibrarySort = "popular" | "installs" | "recent" | "official";

/** The viewer's install state for a grouping, when installed. */
export interface LibraryViewerInstall {
    mode: "fork" | "subscribe";
    forked_from_version: number | null;
    synced_version: number | null;
}

/** A grouping "card" as returned by browse / detail / mine endpoints. */
export interface LibraryGroupingCard {
    id: string;
    content_type: string;
    name: string;
    description: string | null;
    color: string | null;
    tags: string[];
    tl_count: number;
    /** Present on detail / mine responses; omitted from browse list rows. */
    tlIds?: string[];
    author: string | null;
    author_api_key_id: string | null;
    author_reputation: number;
    is_official: boolean;
    /** "published" | "deprecated" | "removed" — callers should treat "deprecated"
     *  as read-only-but-still-installed. */
    status: string;
    /** When the grouping is deprecated, points at a replacement library id. */
    successor_id?: string | null;
    version: number;
    install_count: number;
    upvote_count: number;
    viewer_voted: boolean;
    viewer_subscribed: boolean;
    viewer_install: LibraryViewerInstall | null;
    created_at: string | null;
    updated_at: string | null;
    last_edited_at: string | null;
}

export interface LibraryBrowseResult {
    items: LibraryGroupingCard[];
    total: number;
    page: number;
    page_size: number;
}

/** A single version row as returned by the history list. */
export interface LibraryHistoryEntry {
    version: number;
    name: string;
    change_note: string | null;
    tl_count: number;
    editor: string | null;
    created_at: string | null;
}

/** A full version snapshot (includes the TL ids) for fork-from-history. */
export interface LibraryVersionSnapshot {
    version: number;
    name: string;
    description: string | null;
    color: string | null;
    tags: string[];
    tlIds: string[];
    created_at: string | null;
}

export interface LibrarySubscription {
    id: string;
    name: string;
    description: string | null;
    color: string | null;
    tags: string[];
    tlIds: string[];
    author: string | null;
    head_version: number;
    synced_version: number | null;
    /** "published" | "deprecated" | "removed". */
    status: string;
    /** Set when the publisher retired the grouping in favour of another. */
    successor_id?: string | null;
    has_update: boolean;
}

export interface UserReputation {
    api_key_id: string;
    display_name: string | null;
    reputation_score: number;
    published_count: number;
    total_upvotes_received: number;
    total_installs_received: number;
    official_count: number;
    updated_at?: string | null;
}

export interface LibraryInstallResult {
    ok: boolean;
    mode: "fork" | "subscribe";
    grouping: {
        libraryId: string;
        name: string;
        description: string | null;
        color: string | null;
        tags: string[];
        tlIds: string[];
        author: string | null;
        version: number;
    };
}

export interface PublishGroupingPayload {
    name: string;
    description?: string | null;
    color?: string | null;
    tlIds: string[];
    tags?: string[];
    /** Bypass the per-author duplicate-tlIds check. */
    allowDuplicate?: boolean;
}

export interface EditGroupingPayload {
    name?: string;
    description?: string | null;
    color?: string | null;
    tlIds?: string[];
    tags?: string[];
    changeNote?: string;
    allowDuplicate?: boolean;
}

/** A {tag, count} entry from the popular-tags autocomplete endpoint. */
export interface PopularTag {
    tag: string;
    count: number;
}

export const groupingLibrary = {
    async browse(
        opts: {
            q?: string;
            tag?: string;
            sort?: GroupingLibrarySort;
            officialOnly?: boolean;
            page?: number;
            pageSize?: number;
        } = {},
        signal?: AbortSignal,
    ): Promise<LibraryBrowseResult> {
        const params = new URLSearchParams();
        if (opts.q) params.set("q", opts.q);
        if (opts.tag) params.set("tag", opts.tag);
        if (opts.sort) params.set("sort", opts.sort);
        if (opts.officialOnly) params.set("official_only", "true");
        if (opts.page != null) params.set("page", String(opts.page));
        if (opts.pageSize != null) params.set("page_size", String(opts.pageSize));
        const qs = params.toString();
        const res = await apiFetch(`${API_BASE}/groupings/library${qs ? `?${qs}` : ""}`, {
            signal,
        });
        return (await handleResponse(res)).json();
    },

    async get(id: string, signal?: AbortSignal): Promise<LibraryGroupingCard> {
        const res = await apiFetch(`${API_BASE}/groupings/library/${encodeURIComponent(id)}`, {
            signal,
        });
        return (await handleResponse(res)).json();
    },

    async history(id: string, signal?: AbortSignal): Promise<{ items: LibraryHistoryEntry[] }> {
        const res = await apiFetch(
            `${API_BASE}/groupings/library/${encodeURIComponent(id)}/history`,
            { signal },
        );
        return (await handleResponse(res)).json();
    },

    async version(id: string, version: number, signal?: AbortSignal): Promise<LibraryVersionSnapshot> {
        const res = await apiFetch(
            `${API_BASE}/groupings/library/${encodeURIComponent(id)}/versions/${version}`,
            { signal },
        );
        return (await handleResponse(res)).json();
    },

    async mine(signal?: AbortSignal): Promise<{ items: LibraryGroupingCard[] }> {
        const res = await apiFetch(`${API_BASE}/groupings/library/mine`, {
            signal,
        });
        return (await handleResponse(res)).json();
    },

    async subscriptions(signal?: AbortSignal): Promise<{ items: LibrarySubscription[] }> {
        const res = await apiFetch(`${API_BASE}/groupings/library/subscriptions`, {
            signal,
        });
        return (await handleResponse(res)).json();
    },

    async userReputation(apiKeyId: string, signal?: AbortSignal): Promise<UserReputation> {
        const res = await apiFetch(
            `${API_BASE}/users/${encodeURIComponent(apiKeyId)}/reputation`,
            { signal },
        );
        return (await handleResponse(res)).json();
    },

    async publish(payload: PublishGroupingPayload): Promise<LibraryGroupingCard> {
        const res = await apiFetch(`${API_BASE}/groupings/library`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        });
        return (await handleResponse(res)).json();
    },

    async edit(id: string, payload: EditGroupingPayload): Promise<LibraryGroupingCard> {
        const res = await apiFetch(`${API_BASE}/groupings/library/${encodeURIComponent(id)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        });
        return (await handleResponse(res)).json();
    },

    async unpublish(
        id: string,
        opts: { successorId?: string } = {},
    ): Promise<{ ok: boolean; status?: string; successor_id?: string | null }> {
        const res = await apiFetch(`${API_BASE}/groupings/library/${encodeURIComponent(id)}`, {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ successorId: opts.successorId ?? null }),
        });
        return (await handleResponse(res)).json();
    },

    async popularTags(q?: string, signal?: AbortSignal): Promise<{ items: PopularTag[] }> {
        const params = new URLSearchParams();
        if (q) params.set("q", q);
        const qs = params.toString();
        const res = await apiFetch(
            `${API_BASE}/groupings/library/tags/popular${qs ? `?${qs}` : ""}`,
            { signal },
        );
        return (await handleResponse(res)).json();
    },

    async upvote(id: string): Promise<LibraryGroupingCard> {
        const res = await apiFetch(`${API_BASE}/groupings/library/${encodeURIComponent(id)}/vote`, {
            method: "POST",
        });
        return (await handleResponse(res)).json();
    },

    async removeUpvote(id: string): Promise<LibraryGroupingCard> {
        const res = await apiFetch(`${API_BASE}/groupings/library/${encodeURIComponent(id)}/vote`, {
            method: "DELETE",
        });
        return (await handleResponse(res)).json();
    },

    async install(
        id: string,
        mode: "fork" | "subscribe",
        version?: number,
    ): Promise<LibraryInstallResult> {
        const res = await apiFetch(`${API_BASE}/groupings/library/${encodeURIComponent(id)}/install`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ mode, version }),
        });
        return (await handleResponse(res)).json();
    },

    async uninstall(id: string): Promise<{ ok: boolean }> {
        const res = await apiFetch(`${API_BASE}/groupings/library/${encodeURIComponent(id)}/install`, {
            method: "DELETE",
        });
        return (await handleResponse(res)).json();
    },

    async report(
        id: string,
        reason: string,
        details?: string,
    ): Promise<{ ok: boolean }> {
        const res = await apiFetch(`${API_BASE}/groupings/library/${encodeURIComponent(id)}/report`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ reason, details }),
        });
        return (await handleResponse(res)).json();
    },
};

export interface AdminGroupingReport {
    id: number;
    grouping_id: string;
    grouping_name: string | null;
    grouping_status: string | null;
    reason: string;
    details: string | null;
    reporter: string | null;
    created_at: string | null;
}

export const adminGroupingLibrary = {
    async reports(signal?: AbortSignal): Promise<{ items: AdminGroupingReport[] }> {
        const res = await apiFetch(`${API_BASE}/admin/groupings/reports`, {
            signal,
        });
        return (await handleResponse(res)).json();
    },

    async remove(id: string, reason?: string): Promise<{ ok: boolean }> {
        const res = await apiFetch(`${API_BASE}/admin/groupings/${encodeURIComponent(id)}/remove`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ reason }),
        });
        return (await handleResponse(res)).json();
    },

    async setOfficial(id: string, official: boolean): Promise<{ ok: boolean }> {
        const res = await apiFetch(`${API_BASE}/admin/groupings/${encodeURIComponent(id)}/official`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ official }),
        });
        return (await handleResponse(res)).json();
    },

    async resolveReport(reportId: number, dismiss: boolean): Promise<{ ok: boolean }> {
        const res = await apiFetch(
            `${API_BASE}/admin/groupings/reports/${reportId}/resolve`,
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ dismiss }),
            },
        );
        return (await handleResponse(res)).json();
    },
};

