// Fallback source for the official TOPS WebCartographer geojson exports.
//
// The live translocators / landmarks exports only reach the browser through
// our backend proxy (`/api/webcartographer/geojson`, the upstream has no
// CORS). When that proxy — or the upstream host behind it — is down, the map
// and route planner would have no TLs at all. The backend snapshots both
// exports into the public bucket under `backups/tops-*.json`, so we remember
// the newest snapshot keys (refreshed at most once a month while the backend
// is reachable) and load them straight from the CDN as a fallback.

import { apiFetch } from "@/lib/helpers/http";

const PUBLIC_BUCKET_ORIGIN =
    import.meta.env.VITE_PUBLIC_BUCKET_ORIGIN?.replace(/\/+$/, "") ?? "";
const LS_KEY = "wcGeojsonBackups.v1";
const REFRESH_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000;

/** Only the official TOPS host is snapshotted by the backend. */
export const TOPS_WC_HOSTNAME = "map.tops.vintagestory.at";

export type WCGeojsonKind = "translocators" | "landmarks";

export interface WCBackupEntry {
    /** R2 key under the public bucket, e.g. `backups/tops-landmarks-2026-W47.json`. */
    key: string;
    /** ISO timestamp the snapshot was taken (R2 LastModified). */
    lastModified: string | null;
}

interface StoredIndex {
    fetchedAt: number;
    translocators: WCBackupEntry | null;
    landmarks: WCBackupEntry | null;
}

/** Whether a CDN backup can stand in for `baseUrl`'s geojson exports. */
export function hasWCGeojsonBackup(baseUrl: string): boolean {
    if (!PUBLIC_BUCKET_ORIGIN) return false;
    try {
        return new URL(baseUrl).hostname === TOPS_WC_HOSTNAME;
    } catch {
        return false;
    }
}

function parseEntry(raw: unknown): WCBackupEntry | null {
    if (!raw || typeof raw !== "object") return null;
    const { key, last_modified, lastModified } = raw as Record<string, unknown>;
    if (typeof key !== "string" || !key.startsWith("backups/")) return null;
    const lm = last_modified ?? lastModified;
    return { key, lastModified: typeof lm === "string" ? lm : null };
}

function readIndex(): StoredIndex | null {
    try {
        const raw = window.localStorage.getItem(LS_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<StoredIndex>;
        if (typeof parsed.fetchedAt !== "number") return null;
        return {
            fetchedAt: parsed.fetchedAt,
            translocators: parseEntry(parsed.translocators),
            landmarks: parseEntry(parsed.landmarks),
        };
    } catch {
        return null;
    }
}

function writeIndex(index: StoredIndex): void {
    try {
        window.localStorage.setItem(LS_KEY, JSON.stringify(index));
    } catch {
        /* quota / disabled storage — fallback just won't be remembered */
    }
}

let inflight: Promise<StoredIndex | null> | null = null;

/**
 * Ask the backend for the newest snapshot keys and persist them. No-op while
 * the stored index is younger than a month unless `force` is set. Never
 * throws — on failure the previously stored index (if any) is returned.
 */
export function refreshWCGeojsonBackupIndex(force = false): Promise<StoredIndex | null> {
    const current = readIndex();
    if (!force && current && Date.now() - current.fetchedAt < REFRESH_INTERVAL_MS) {
        return Promise.resolve(current);
    }
    if (inflight) return inflight;
    inflight = (async () => {
        try {
            const res = await apiFetch("/webcartographer/backups/latest", {
                auth: false,
                globalHeaders: false,
            });
            if (!res.ok) return current;
            const json = (await res.json()) as Record<string, unknown>;
            const next: StoredIndex = {
                fetchedAt: Date.now(),
                translocators: parseEntry(json.translocators),
                landmarks: parseEntry(json.landmarks),
            };
            writeIndex(next);
            return next;
        } catch {
            return current;
        } finally {
            inflight = null;
        }
    })();
    return inflight;
}

/**
 * Load the remembered snapshot for `kind` from the public bucket. If none is
 * remembered yet, tries one forced index refresh first (works when only the
 * upstream host is down but our backend is up). Returns `null` when no
 * backup is available.
 */
export async function fetchWCGeojsonBackup(
    kind: WCGeojsonKind,
): Promise<{ json: unknown; entry: WCBackupEntry } | null> {
    if (!PUBLIC_BUCKET_ORIGIN) return null;
    let entry = readIndex()?.[kind] ?? null;
    if (!entry) entry = (await refreshWCGeojsonBackupIndex(true))?.[kind] ?? null;
    if (!entry) return null;
    try {
        const res = await fetch(`${PUBLIC_BUCKET_ORIGIN}/${entry.key}`);
        if (!res.ok) return null;
        return { json: await res.json(), entry };
    } catch {
        return null;
    }
}
