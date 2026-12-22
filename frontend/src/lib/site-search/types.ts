// Shared model for the TOPS map "Find a location" multi-criteria site search.
// Pure types + small helpers only: imported by the worker, the engine, the
// redux slice and the UI alike.

import type { ClimateLayerKind } from "@/lib/climate/types";
import { TRADER_TYPES, type TraderType } from "@/lib/tops-map-view/trader-types";

export type ClimateTempLayer = "tempavg" | "tempmin" | "tempmax";

export type SiteConditionKind =
    | "elevation"
    | "flatness"
    | "coast"
    | "temperature"
    | "rainfall"
    | "geoactivity"
    | "rock"
    | "stability"
    | "ocean"
    | "rapids"
    | "claimDistance"
    | "claimDensity"
    | "traders"
    | "traderClaims"
    | "tlTravel"
    | "spawnDistance"
    | "anchors"
    | "forestation"
    | "coordinates";

interface ConditionBase {
    id: string;
    enabled: boolean;
}

/** `null` bounds are open-ended. */
export interface OpenRange {
    min: number | null;
    max: number | null;
}

export type ElevationCondition = ConditionBase & OpenRange & { kind: "elevation" };
/** Max − min surface Y within `radius` blocks (square window) ≤ `maxDelta`. */
export type FlatnessCondition = ConditionBase & { kind: "flatness"; radius: number; maxDelta: number };
/** Blocks from a land cell to the nearest sea cell. */
export type CoastCondition = ConditionBase & OpenRange & { kind: "coast" };
export type TemperatureCondition = ConditionBase & OpenRange & { kind: "temperature"; layer: ClimateTempLayer };
/** 0..1 (UI shows %). */
export type RainfallCondition = ConditionBase & OpenRange & { kind: "rainfall" };
/** 0..1 (UI shows %). */
export type GeoactivityCondition = ConditionBase & OpenRange & { kind: "geoactivity" };
export type RockCondition = ConditionBase & { kind: "rock"; mode: "include" | "exclude"; codes: string[] };
export type StabilityCondition = ConditionBase & {
    kind: "stability";
    at: "surface" | "belowSurface" | "absolute";
    /** Blocks below the surface (`belowSurface`). */
    depth: number;
    /** Absolute Y (`absolute`). */
    y: number;
    /** Minimum stability in percent (100 = full). */
    minPct: number;
};
export type OceanCondition = ConditionBase & { kind: "ocean"; inside: boolean };
export type RapidsCondition = ConditionBase & {
    kind: "rapids";
    minCount: number;
    /** `"radius"`: rapids within `radius` blocks. `"reach"`: rapids whose water
     *  can be led to the spot at Y `minElevation` (see lib/rapids/reach.ts). */
    mode: "radius" | "reach";
    radius: number;
    minElevation: number;
    /** 0..1; recorded (seen in-game) rapids count as 1. */
    minLikelihood: number;
    excludeClaimed: boolean;
};
/** Distance to the nearest player-claim footprint (0 = inside a claim). */
export type ClaimDistanceCondition = ConditionBase & OpenRange & { kind: "claimDistance" };
/** Number of player claims (centres) within `radius` blocks. */
export type ClaimDensityCondition = ConditionBase & OpenRange & { kind: "claimDensity"; radius: number };
export type TradersCondition = ConditionBase & {
    kind: "traders";
    /** Empty = any trader type. */
    types: TraderType[];
    /** "any": one trader of any selected type within range; "each": every selected type within range. */
    mode: "any" | "each";
    maxDistance: number;
};
export type TraderClaimsCondition = ConditionBase & { kind: "traderClaims"; maxDistance: number };
export type TLTravelCondition = ConditionBase & { kind: "tlTravel"; maxMinutes: number };
export type SpawnDistanceCondition = ConditionBase & OpenRange & { kind: "spawnDistance" };
export type AnchorsCondition = ConditionBase & {
    kind: "anchors";
    mode: "any" | "all";
    metric: "distance" | "travel";
    maxDistance: number;
    maxMinutes: number;
};
/**
 * Mean predicted forestation % of the 100-block cell (0..100, see
 * lib/vegetation/types.ts `forestationPct`), optionally restricted to cells
 * whose dominant wood is one of `woods` (empty = any). Coarse-only: the fine
 * pass reuses the cell value.
 */
export type ForestationCondition = ConditionBase & OpenRange & { kind: "forestation"; woods: string[] };
/** Spawn-relative X / Z bounds (`null` = open-ended), as shown in-game and on the map. */
export type CoordinatesCondition = ConditionBase & {
    kind: "coordinates";
    xMin: number | null;
    xMax: number | null;
    zMin: number | null;
    zMax: number | null;
};

export type SiteCondition =
    | ElevationCondition
    | FlatnessCondition
    | CoastCondition
    | TemperatureCondition
    | RainfallCondition
    | GeoactivityCondition
    | RockCondition
    | StabilityCondition
    | OceanCondition
    | RapidsCondition
    | ClaimDistanceCondition
    | ClaimDensityCondition
    | TradersCondition
    | TraderClaimsCondition
    | TLTravelCondition
    | SpawnDistanceCondition
    | AnchorsCondition
    | ForestationCondition
    | CoordinatesCondition;

export interface SiteAnchor {
    id: string;
    x: number;
    z: number;
    label: string;
}

export type SiteSortKey =
    | "area"
    | "anchors"
    | "travel"
    | "spawn"
    | "rapids"
    | "remote"
    | "flat"
    | "stability";

export const SITE_SORT_KEYS: ReadonlyArray<SiteSortKey> = [
    "area",
    "anchors",
    "travel",
    "spawn",
    "rapids",
    "remote",
    "flat",
    "stability",
];

export interface SiteSearchSettings {
    conditions: SiteCondition[];
    anchors: SiteAnchor[];
    sort: SiteSortKey;
    maxResults: number;
    /** Minimum spacing between returned candidates (blocks). */
    minSpacing: number;
}

// ---------------------------------------------------------------------------
// Search grid (spawn-relative). Matches the climate / elevation rasters:
// 2000 × 2000 cells of 100 blocks spanning ±100k blocks around spawn.
// ---------------------------------------------------------------------------

export const GRID_N = 2000;
export const GRID_CELL = 100;
export const GRID_ORIGIN = -100000;
export const GRID_CELLS = GRID_N * GRID_N;
/** Fine refinement: 3 × 3 sub-points per cell (33.3 blocks, the native height-map resolution). */
export const FINE_SUB = 3;
export const FINE_N = GRID_N * FINE_SUB;
export const FINE_CELL = GRID_CELL / FINE_SUB;
/** Half the cell diagonal: max distance from a cell centre to any point in the cell. */
export const CELL_HALF_DIAG = (GRID_CELL * Math.SQRT2) / 2;
export const CELL_AREA_KM2 = (GRID_CELL * GRID_CELL) / 1e6;
/** VS-absolute ↔ spawn-relative offset shared by every georeferenced raster. */
export const WORLD_CENTER_OFFSET = 512000;
export const SEA_LEVEL = 110;
/** Columns whose surface Y is below this are water (matches the elevation readout). */
export const WATER_BELOW_Y = SEA_LEVEL - 1;

export const STABILITY_MAX = 1.5;

// ---------------------------------------------------------------------------
// Worker manifest: where the raster datasets live. Built on the main thread
// (asset URLs / R2 origin) because the worker can't resolve Vite globs.
// ---------------------------------------------------------------------------

export interface RasterGeoref {
    originBlockX: number;
    originBlockZ: number;
    blocksPerPixelX: number;
    blocksPerPixelZ: number;
    widthPx: number;
    heightPx: number;
}

export interface RasterSource {
    url: string;
    world: RasterGeoref;
    /** Approximate download size, for the run-time estimate. */
    approxBytes: number;
}

export interface SiteStabilitySource extends RasterSource {
    y: number;
    stats: { min: number; avg: number; max: number };
}

export interface SiteSearchManifest {
    elevation: (RasterSource & { seaLevel: number }) | null;
    elevationFine: RasterSource | null;
    climate: Partial<Record<ClimateLayerKind, RasterSource>>;
    rock: (RasterSource & { legend: Array<{ code: string; hexcolor: string; pixelCount: number }> }) | null;
    stability: SiteStabilitySource[];
    oceans: { url: string; approxBytes: number } | null;
    /** Vegetation search raster (R = trees × 4, G = wood + 1) + legend stats for priors. */
    vegetation:
        | (RasterSource & {
            woods: string[];
            /** Cells per whole forestation % (0..100). */
            forestationHistogram: number[];
            /** Cells per dominant wood (`woods` order). */
            dominantWoodCells: number[];
            cells: number;
        })
        | null;
    /** Per-layer stats for selectivity priors. */
    climateStats: Partial<Record<ClimateLayerKind, { min: number; avg: number; max: number }>>;
}

// ---------------------------------------------------------------------------
// Point datasets (built on the main thread from the React Query caches).
// ---------------------------------------------------------------------------

export interface SitePointSets {
    /** Spawn-relative footprints, 4 numbers per claim: minX, minZ, maxX, maxZ. */
    playerClaims?: { key: string; rects: Float64Array };
    /** Spawn-relative trader-claim centres, x/z pairs. */
    traderClaims?: { key: string; points: Float64Array };
    /** Typed trader positions (official + recorded + classified claims). */
    traders?: { key: string; points: Float64Array; types: Uint8Array };
    rapids?: { key: string; points: Float64Array; likelihood: Float32Array; claimed: Uint8Array; y: Float32Array };
    tl?: {
        key: string;
        /** x1, z1, x2, z2 per segment. */
        segments: Float64Array;
        walkSpeed: number;
        tlPenaltySeconds: number;
        kNeighbors: number;
    };
}

export type PointSetId = keyof SitePointSets;

export const TRADER_TYPE_INDEX: Record<TraderType, number> = Object.fromEntries(
    TRADER_TYPES.map((t, i) => [t, i]),
) as Record<TraderType, number>;

// ---------------------------------------------------------------------------
// Worker protocol
// ---------------------------------------------------------------------------

export type SitePhase = "loading" | "coarse" | "refine" | "rank" | "encode";

export interface FunnelEntry {
    conditionId: string | null;
    kind: SiteConditionKind | "rank" | "encode";
    phase: "coarse" | "fine" | "post";
    cellsIn: number;
    cellsOut: number;
    /** Matching area after this step. */
    areaKm2: number;
    /** Time spent evaluating cells (excludes `prepMs`). */
    ms: number;
    /** Dataset load + derived-structure build time. */
    prepMs: number;
}

export interface SiteCandidateMetrics {
    elevation?: number;
    temperature?: number;
    rainfall?: number;
    geoactivity?: number;
    rock?: string;
    stabilityPct?: number;
    nearestClaim?: number;
    claimsNearby?: number;
    rapidsNearby?: number;
    nearestTrader?: number;
    nearestTraderClaim?: number;
    travelMinutes?: number;
    spawnDistance?: number;
    anchorDistance?: number;
    coastDistance?: number;
    flatness?: number;
    /** Mean forestation % of the cell. */
    forestation?: number;
    /** Dominant wood code of the cell. */
    wood?: string;
}

export interface SiteCandidate {
    rank: number;
    x: number;
    z: number;
    score: number;
    /** Size of the connected matching region the candidate sits in. */
    regionKm2: number;
    metrics: SiteCandidateMetrics;
}

export type SiteWarning =
    | { code: "fineSkipped"; cells: number }
    | { code: "datasetMissing"; dataset: string }
    | { code: "stabilityClamped"; yMax: number };

export interface DownloadTiming {
    id: string;
    bytes: number;
    ms: number;
    decodeMs: number;
}

export interface SiteSearchResultData {
    candidates: SiteCandidate[];
    funnel: FunnelEntry[];
    matchedAreaKm2: number;
    matchedCells: number;
    resolution: "fine" | "coarse";
    /** Match mask: 33-block tiles when refined, one per-cell image otherwise. */
    masks: Array<{
        png: ArrayBuffer;
        originX: number;
        originZ: number;
        extentX: number;
        extentZ: number;
    }>;
    elapsedMs: number;
    downloads: DownloadTiming[];
    warnings: SiteWarning[];
}

/** Per-step planning info returned by the estimate probe. */
export interface PlanStep {
    conditionId: string;
    kind: SiteConditionKind;
    tier: number;
    passFraction: number;
    source: "probe" | "prior";
    /** Key of the derived structure this step builds (seed field, filter…), cached in the worker. */
    prepKey: string | null;
    prepCached: boolean;
    downloads: Array<{ id: string; bytes: number }>;
    /** Evaluates per fine sub-point during refinement. */
    refines: boolean;
}

export interface SitePlan {
    steps: PlanStep[];
    /** Datasets needed by refinement (fine elevation) that aren't cached. */
    refineDownloads: Array<{ id: string; bytes: number }>;
    /** Point datasets a step needs that the main thread hasn't delivered yet. */
    pendingPointSets: PointSetId[];
}

export type SiteWorkerRequest =
    | { type: "points"; sets: SitePointSets }
    | { type: "run"; requestId: number; settings: SiteSearchSettings; manifest: SiteSearchManifest }
    | { type: "estimate"; requestId: number; settings: SiteSearchSettings; manifest: SiteSearchManifest }
    | { type: "cancel"; requestId: number };

export type SiteWorkerResponse =
    | {
        type: "progress";
        requestId: number;
        phase: SitePhase;
        stepIndex: number;
        stepCount: number;
        conditionId: string | null;
        /** 0..1 within the current step. */
        stepFraction: number;
        cellsActive: number;
        funnel: FunnelEntry[];
    }
    | { type: "result"; requestId: number; result: SiteSearchResultData }
    | { type: "plan"; requestId: number; plan: SitePlan }
    | { type: "cancelled"; requestId: number }
    | { type: "error"; requestId: number; message: string };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Whether a condition currently constrains anything (enabled + configured). */
export function isConditionActive(c: SiteCondition, anchors: ReadonlyArray<SiteAnchor>): boolean {
    if (!c.enabled) return false;
    switch (c.kind) {
        case "elevation":
        case "coast":
        case "temperature":
        case "rainfall":
        case "geoactivity":
        case "claimDistance":
        case "claimDensity":
        case "spawnDistance":
            return c.min != null || c.max != null;
        case "rock":
            return c.codes.length > 0;
        case "forestation":
            return c.min != null || c.max != null || c.woods.length > 0;
        case "coordinates":
            return c.xMin != null || c.xMax != null || c.zMin != null || c.zMax != null;
        case "anchors":
            return anchors.length > 0;
        default:
            return true;
    }
}

export function newConditionId(): string {
    return Math.random().toString(36).slice(2, 10);
}

export function inRange(v: number, min: number | null, max: number | null): boolean {
    return (min == null || v >= min) && (max == null || v <= max);
}

/** True when the interval [lo, hi] overlaps the open range. */
export function rangeOverlaps(lo: number, hi: number, min: number | null, max: number | null): boolean {
    return (min == null || hi >= min) && (max == null || lo <= max);
}
