// Fetches translocators + landmarks GeoJSON for a WebCartographer
// (https://gitlab.com/th3dilli_vintagestory/WebCartographer) host so the WC
// map source can be rendered with its own waypoints instead of our
// backend's. WC exports these files alongside the tile pyramid:
//   ${baseUrl}/data/geojson/translocators.geojson
//   ${baseUrl}/data/geojson/landmarks.geojson
//
// We can't `fetch()` them directly from the browser because WC's webserver
// doesn't send CORS headers (PNG tiles work over `<img>` which bypasses
// CORS, but JSON has to be read by JS). Instead we route through our own
// backend proxy at `/api/webcartographer/geojson` which forwards the
// request server-side and returns the JSON with our normal CORS policy.
// The proxy also forwards the upstream `Last-Modified` response header so
// callers can use the export's snapshot date as a freshness cutoff (e.g.
// when merging in user-contributed TLs added after the last regen).
//
// The GeoJSON feature format matches what `parseLandmarks` /
// `parseTranslocators` already accept (Z is south-positive in the file and
// gets flipped on parse), so we reuse those parsers verbatim.
//
// Caching: these exports are regenerated infrequently, so we keep entries
// in the persisted query cache for ~3 months and always refetch on mount.
// If the upstream `Last-Modified` hasn't advanced the payload is identical
// anyway; if it has, the cache is transparently replaced.
//
// Fallback: for the official TOPS host, a failed proxy fetch (backend
// unreachable or upstream 5xx) falls back to the newest R2 snapshot of the
// export (see `wc-geojson-backup.ts`). The payload's `backup` field is set
// so the page can tell the user they're looking at a snapshot.

import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { WorldLineSegment, WorldPointMarker } from "@/components/tops-map-viewer/MapViewer";
import { apiFetch } from "@/lib/helpers/http";
import { normaliseBaseUrl } from "@/lib/tops-map-view/wc-tiles";
import {
    fetchWCGeojsonBackup,
    hasWCGeojsonBackup,
    refreshWCGeojsonBackupIndex,
} from "@/lib/tops-map-view/wc-geojson-backup";
import { parseLandmarks, parseTranslocators } from "./useOverlayData";

const THREE_MONTHS_MS = 90 * 24 * 60 * 60 * 1000;

/** Set when the payload came from an R2 snapshot instead of the live export. */
export interface WebCartographerBackupInfo {
    /** ISO timestamp the snapshot was taken, if known. */
    takenAt: string | null;
    /** HTTP status of the failed live fetch (`null` = backend unreachable). */
    upstreamStatus: number | null;
}

/** Parsed WC overlay data plus the upstream export's `Last-Modified` header
 *  (RFC 1123, e.g. "Fri, 29 May 2026 12:44:24 GMT"), or `null` if absent. */
export interface WebCartographerOverlayPayload<T> {
    data: T;
    lastModified: string | null;
    backup?: WebCartographerBackupInfo | null;
}

/**
 * Thrown when an upstream WC geojson fetch fails. The numeric `status`
 * lets callers (e.g. the page-level "official WC host appears down"
 * modal) distinguish a proxy-bubbled 502/504 from other errors without
 * string-matching the message.
 */
export class WebCartographerOverlayError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
        super(message);
        this.name = "WebCartographerOverlayError";
        this.status = status;
    }
}

async function fetchLiveGeoJson<T>(
    baseUrl: string,
    kind: "translocators" | "landmarks",
    parse: (json: unknown) => T,
    direct: boolean,
): Promise<WebCartographerOverlayPayload<T>> {
    // Direct mode talks straight to the WC host (works for the Cairn
    // backup mirror, which sends CORS headers). Proxy mode goes through
    // our backend for hosts that don't expose CORS (the official TOPS WC).
    const res = direct
        ? await fetch(`${baseUrl}/data/geojson/${kind}.geojson`)
        : await apiFetch(
            `/webcartographer/geojson?base_url=${encodeURIComponent(baseUrl)}&kind=${kind}`,
            { auth: false },
        );
    if (!res.ok) {
        // 404 is normal for hosts that haven't exported structures; treat as
        // empty rather than surfacing an error to the UI. The backend also
        // collapses upstream 404s to an empty FeatureCollection, so this
        // branch mostly catches proxy-side errors.
        if (res.status === 404) return { data: parse({ features: [] }), lastModified: null };
        throw new WebCartographerOverlayError(
            res.status,
            `WebCartographer overlay fetch failed (${res.status})`,
        );
    }
    const json: unknown = await res.json();
    return { data: parse(json), lastModified: res.headers.get("Last-Modified") };
}

async function fetchGeoJson<T>(
    baseUrl: string,
    kind: "translocators" | "landmarks",
    parse: (json: unknown) => T,
    direct: boolean,
    /** When the cached live data was fetched (ms); a backup older than this
     *  is not worth swapping in — the cached data stays on screen instead. */
    cachedLiveAt: number | null,
): Promise<WebCartographerOverlayPayload<T>> {
    if (direct || !hasWCGeojsonBackup(baseUrl)) {
        return fetchLiveGeoJson(baseUrl, kind, parse, direct);
    }
    try {
        const live = await fetchLiveGeoJson(baseUrl, kind, parse, direct);
        // Backend is reachable: keep the remembered snapshot keys fresh
        // (no-op unless the stored index is older than a month).
        void refreshWCGeojsonBackupIndex();
        return live;
    } catch (err) {
        const status = err instanceof WebCartographerOverlayError ? err.status : null;
        // 4xx means the request itself is wrong; a backup won't help.
        if (status != null && status < 500) throw err;
        const backup = await fetchWCGeojsonBackup(kind);
        if (!backup) throw err;
        const takenAtMs = backup.entry.lastModified ? Date.parse(backup.entry.lastModified) : NaN;
        if (cachedLiveAt != null && !(takenAtMs > cachedLiveAt)) throw err;
        return {
            data: parse(backup.json),
            // Unknown for a snapshot; the hooks keep the previous value so the
            // tile-cache version and the user-TL merge cutoff stay stable.
            lastModified: null,
            backup: { takenAt: backup.entry.lastModified, upstreamStatus: status },
        };
    }
}

/** `dataUpdatedAt` of cached *live* data for `queryKey`, if any. */
function cachedLiveFetchedAt(
    queryClient: ReturnType<typeof useQueryClient>,
    queryKey: readonly unknown[],
): number | null {
    const state = queryClient.getQueryState<WebCartographerOverlayPayload<unknown>>(queryKey);
    if (!state?.data || state.data.backup) return null;
    return state.dataUpdatedAt || null;
}

export function useWebCartographerTranslocators(
    baseUrl: string,
    enabled: boolean,
    direct: boolean = false,
): UseQueryResult<WebCartographerOverlayPayload<WorldLineSegment[]>> {
    const normalised = normaliseBaseUrl(baseUrl);
    const queryClient = useQueryClient();
    // Include `direct` in the cache key so flipping between proxy/CORS
    // modes for the same host doesn't share entries (they may diverge,
    // e.g. if the backup mirror is a stale snapshot).
    const queryKey = ["overlay", "wc-translocators", normalised, direct ? "direct" : "proxy"];
    return useQuery<WebCartographerOverlayPayload<WorldLineSegment[]>>({
        queryKey,
        queryFn: async () => {
            const previous = queryClient.getQueryData<
                WebCartographerOverlayPayload<WorldLineSegment[]>
            >(queryKey);
            const next = await fetchGeoJson(
                normalised,
                "translocators",
                parseTranslocators,
                direct,
                cachedLiveFetchedAt(queryClient, queryKey),
            );
            // Prefer the cached Last-Modified if the upstream omitted one
            // on this refetch, so the cutoff stays stable across visits.
            if (!next.lastModified && previous?.lastModified) {
                return { ...next, lastModified: previous.lastModified };
            }
            return next;
        },
        enabled: enabled && normalised.length > 0,
        staleTime: 0,
        gcTime: THREE_MONTHS_MS,
        refetchOnMount: "always",
        meta: { persist: true },
    });
}

export function useWebCartographerLandmarks(
    baseUrl: string,
    enabled: boolean,
    direct: boolean = false,
): UseQueryResult<WebCartographerOverlayPayload<WorldPointMarker[]>> {
    const normalised = normaliseBaseUrl(baseUrl);
    const queryClient = useQueryClient();
    const queryKey = ["overlay", "wc-landmarks", normalised, direct ? "direct" : "proxy"];
    return useQuery<WebCartographerOverlayPayload<WorldPointMarker[]>>({
        queryKey,
        queryFn: async () => {
            const previous = queryClient.getQueryData<
                WebCartographerOverlayPayload<WorldPointMarker[]>
            >(queryKey);
            const next = await fetchGeoJson(
                normalised,
                "landmarks",
                (json) => parseLandmarks(json, { includeMisc: true }),
                direct,
                cachedLiveFetchedAt(queryClient, queryKey),
            );
            if (!next.lastModified && previous?.lastModified) {
                return { ...next, lastModified: previous.lastModified };
            }
            return next;
        },
        enabled: enabled && normalised.length > 0,
        staleTime: 0,
        gcTime: THREE_MONTHS_MS,
        refetchOnMount: "always",
        meta: { persist: true },
    });
}
