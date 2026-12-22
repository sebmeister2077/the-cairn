// Default conditions, presets, normalisation (persisted / shared settings)
// and the compact `ss=` share-link encoding for the site search.

import { isTraderType } from "@/lib/tops-map-view/trader-types";
import {
    SITE_SORT_KEYS,
    newConditionId,
    type SiteAnchor,
    type SiteCondition,
    type SiteConditionKind,
    type SiteSearchSettings,
    type SiteSortKey,
} from "./types";

export const SITE_CONDITION_GROUPS: ReadonlyArray<{ group: string; kinds: SiteConditionKind[] }> = [
    { group: "terrain", kinds: ["elevation", "flatness", "coast"] },
    { group: "climate", kinds: ["temperature", "rainfall", "geoactivity"] },
    { group: "geology", kinds: ["rock", "stability"] },
    { group: "water", kinds: ["ocean", "rapids"] },
    { group: "neighbours", kinds: ["claimDistance", "claimDensity"] },
    { group: "trade", kinds: ["traders", "traderClaims"] },
    { group: "travel", kinds: ["tlTravel", "spawnDistance", "anchors"] },
    { group: "vegetation", kinds: ["forestation"] },
    { group: "location", kinds: ["coordinates"] },
];

export function defaultCondition(kind: SiteConditionKind): SiteCondition {
    const id = newConditionId();
    const base = { id, enabled: true };
    switch (kind) {
        case "elevation":
            return { ...base, kind, min: 120, max: 160 };
        case "flatness":
            return { ...base, kind, radius: 100, maxDelta: 6 };
        case "coast":
            return { ...base, kind, min: null, max: 500 };
        case "temperature":
            return { ...base, kind, layer: "tempavg", min: 8, max: 24 };
        case "rainfall":
            return { ...base, kind, min: 0.4, max: null };
        case "geoactivity":
            return { ...base, kind, min: null, max: 0.15 };
        case "rock":
            return { ...base, kind, mode: "include", codes: [] };
        case "stability":
            return { ...base, kind, at: "belowSurface", depth: 40, y: 60, minPct: 90 };
        case "ocean":
            return { ...base, kind, inside: false };
        case "rapids":
            return { ...base, kind, minCount: 2, mode: "radius", radius: 300, minElevation: 110, minLikelihood: 0.5, excludeClaimed: true };
        case "claimDistance":
            return { ...base, kind, min: 300, max: null };
        case "claimDensity":
            return { ...base, kind, radius: 1500, min: null, max: 5 };
        case "traders":
            return { ...base, kind, types: ["commodities"], mode: "any", maxDistance: 800 };
        case "traderClaims":
            return { ...base, kind, maxDistance: 500 };
        case "tlTravel":
            return { ...base, kind, maxMinutes: 10 };
        case "spawnDistance":
            return { ...base, kind, min: null, max: 20000 };
        case "anchors":
            return { ...base, kind, mode: "any", metric: "distance", maxDistance: 2000, maxMinutes: 10 };
        case "forestation":
            return { ...base, kind, min: 20, max: 70, woods: [] };
        case "coordinates":
            return { ...base, kind, xMin: null, xMax: null, zMin: null, zMax: null };
    }
}

function withPatch<K extends SiteConditionKind>(kind: K, patch: Partial<Extract<SiteCondition, { kind: K }>>): SiteCondition {
    return { ...defaultCondition(kind), ...patch } as SiteCondition;
}

export type SitePresetId = "rapidsFarmer" | "remoteHermit" | "tradeHub" | "undergroundBase" | "farmstead";

export const SITE_PRESETS: ReadonlyArray<{ id: SitePresetId; build: () => Partial<SiteSearchSettings> }> = [
    {
        id: "rapidsFarmer",
        build: () => ({
            sort: "rapids",
            conditions: [
                withPatch("rapids", { minCount: 3, radius: 300, minLikelihood: 0.5, excludeClaimed: true }),
                withPatch("claimDistance", { min: 300, max: null }),
                withPatch("tlTravel", { maxMinutes: 15 }),
            ],
        }),
    },
    {
        id: "remoteHermit",
        build: () => ({
            sort: "remote",
            conditions: [
                withPatch("claimDistance", { min: 3000, max: null }),
                withPatch("elevation", { min: 112, max: 200 }),
                withPatch("tlTravel", { maxMinutes: 20 }),
            ],
        }),
    },
    {
        id: "tradeHub",
        build: () => ({
            sort: "travel",
            conditions: [
                withPatch("traders", { types: ["commodities", "agriculture"], mode: "each", maxDistance: 1000 }),
                withPatch("claimDistance", { min: 100, max: 1500 }),
                withPatch("tlTravel", { maxMinutes: 8 }),
            ],
        }),
    },
    {
        id: "undergroundBase",
        build: () => ({
            sort: "stability",
            conditions: [
                withPatch("stability", { at: "belowSurface", depth: 40, minPct: 95 }),
                withPatch("geoactivity", { min: null, max: 0.15 }),
                withPatch("claimDistance", { min: 300, max: null }),
            ],
        }),
    },
    {
        id: "farmstead",
        build: () => ({
            sort: "flat",
            conditions: [
                withPatch("temperature", { layer: "tempavg", min: 10, max: 24 }),
                withPatch("rainfall", { min: 0.4, max: null }),
                withPatch("elevation", { min: 112, max: 150 }),
                withPatch("flatness", { radius: 100, maxDelta: 5 }),
                withPatch("claimDistance", { min: 300, max: null }),
            ],
        }),
    },
];

export const DEFAULT_SITE_SETTINGS: SiteSearchSettings = {
    conditions: [],
    anchors: [],
    sort: "area",
    maxResults: 20,
    minSpacing: 500,
};

// ---------------------------------------------------------------------------
// Normalisation (persisted / shared data is untrusted)
// ---------------------------------------------------------------------------

const KINDS = new Set<SiteConditionKind>(SITE_CONDITION_GROUPS.flatMap((g) => g.kinds));

const num = (v: unknown, fb: number, lo = -Infinity, hi = Infinity) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fb;
const optNum = (v: unknown, lo = -Infinity, hi = Infinity) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null;
const COORD_KEYS = new Set(["xMin", "xMax", "zMin", "zMax"]);

export function normalizeCondition(raw: unknown): SiteCondition | null {
    if (!raw || typeof raw !== "object") return null;
    const r = raw as Record<string, unknown>;
    const kind = r.kind as SiteConditionKind;
    if (!KINDS.has(kind)) return null;
    const d = defaultCondition(kind) as unknown as Record<string, unknown>;
    const out: Record<string, unknown> = {
        ...d,
        id: typeof r.id === "string" && r.id ? r.id.slice(0, 24) : d.id,
        enabled: r.enabled !== false,
    };
    for (const key of Object.keys(d)) {
        if (key === "id" || key === "kind" || key === "enabled") continue;
        const def = d[key];
        const v = r[key];
        if (key === "min" || key === "max") out[key] = optNum(v);
        else if (COORD_KEYS.has(key)) out[key] = optNum(v, -1e6, 1e6);
        else if (typeof def === "number") out[key] = num(v, def, 0, 1e7);
        else if (typeof def === "boolean") out[key] = typeof v === "boolean" ? v : def;
        else if (typeof def === "string") out[key] = typeof v === "string" ? v : def;
        else if (Array.isArray(def)) out[key] = Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 64) : def;
    }
    if (kind === "traders") out.types = (out.types as string[]).filter(isTraderType);
    if (kind === "temperature" && !["tempavg", "tempmin", "tempmax"].includes(out.layer as string)) out.layer = "tempavg";
    if (kind === "rock" && out.mode !== "exclude") out.mode = "include";
    if (kind === "stability" && !["surface", "belowSurface", "absolute"].includes(out.at as string)) out.at = "surface";
    if ((kind === "traders" || kind === "anchors") && out.mode !== "each" && out.mode !== "all") out.mode = "any";
    if (kind === "anchors" && out.metric !== "travel") out.metric = "distance";
    if (kind === "rapids") {
        if (out.mode !== "reach") out.mode = "radius";
        out.minElevation = Math.round(num(out.minElevation, 110, 0, 255));
    }
    if (kind === "forestation") {
        if (out.min != null) out.min = num(out.min, 0, 0, 100);
        if (out.max != null) out.max = num(out.max, 100, 0, 100);
    }
    return out as unknown as SiteCondition;
}

export function normalizeAnchor(raw: unknown): SiteAnchor | null {
    if (!raw || typeof raw !== "object") return null;
    const r = raw as Record<string, unknown>;
    const x = optNum(r.x, -1e6, 1e6);
    const z = optNum(r.z, -1e6, 1e6);
    if (x == null || z == null) return null;
    return {
        id: typeof r.id === "string" && r.id ? r.id.slice(0, 24) : newConditionId(),
        x: Math.round(x),
        z: Math.round(z),
        label: typeof r.label === "string" ? r.label.slice(0, 60) : "",
    };
}

export function normalizeSettings(raw: Partial<SiteSearchSettings> | undefined): SiteSearchSettings {
    const conditions = Array.isArray(raw?.conditions)
        ? raw!.conditions.map(normalizeCondition).filter((c): c is SiteCondition => c != null).slice(0, 40)
        : [];
    const anchors = Array.isArray(raw?.anchors)
        ? raw!.anchors.map(normalizeAnchor).filter((a): a is SiteAnchor => a != null).slice(0, 50)
        : [];
    const sort = SITE_SORT_KEYS.includes(raw?.sort as SiteSortKey) ? (raw!.sort as SiteSortKey) : "area";
    return {
        conditions,
        anchors,
        sort,
        maxResults: Math.round(num(raw?.maxResults, 20, 1, 100)),
        minSpacing: Math.round(num(raw?.minSpacing, 500, 0, 20000)),
    };
}

// ---------------------------------------------------------------------------
// Share links (`?ss=`)
// ---------------------------------------------------------------------------

export const SITE_SHARE_PARAM = "ss";
const SHARE_VERSION = 1;

function toBase64Url(s: string): string {
    const bytes = new TextEncoder().encode(s);
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): string {
    const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
}

export function encodeShare(settings: SiteSearchSettings): string {
    return toBase64Url(JSON.stringify({ v: SHARE_VERSION, ...settings }));
}

export function decodeShare(param: string): SiteSearchSettings | null {
    try {
        const parsed = JSON.parse(fromBase64Url(param)) as { v?: number } & Partial<SiteSearchSettings>;
        if (parsed.v !== SHARE_VERSION) return null;
        return normalizeSettings(parsed);
    } catch {
        return null;
    }
}
