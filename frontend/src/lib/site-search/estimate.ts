// Run-time estimate for the site search. Pure functions over the worker's
// `SitePlan` (ordered steps + sampled pass fractions) and a per-device
// calibration learnt from previous runs (persisted in the redux slice).
//
//   time ≈ Σ downloads(bytes / bandwidth + decode)
//        + Σ uncached prep (derived structures)
//        + Σ coarse cellsIn × ns/cell + Σ refine sub-points × ns/point
//        + ranking / encoding

import {
    GRID_CELL,
    GRID_CELLS,
    type FunnelEntry,
    type PointSetId,
    type SiteConditionKind,
    type SitePlan,
    type SiteSearchResultData,
} from "./types";

export interface SiteCalibration {
    /** Coarse evaluation cost per cell (ns), by condition kind. */
    nsPerCell: Partial<Record<SiteConditionKind, number>>;
    /** Refinement cost per sub-point (ns), by condition kind. */
    nsPerSub: Partial<Record<SiteConditionKind, number>>;
    /** Derived-structure build time (ms) when not cached, by kind. */
    prepMs: Partial<Record<SiteConditionKind, number>>;
    /** Download throughput (bytes / ms). */
    bytesPerMs: number;
    /** PNG decode cost (ms per MB downloaded). */
    decodeMsPerMB: number;
    /** Completed runs that fed the calibration. */
    runs: number;
}

const DEFAULT_NS_PER_CELL: Record<SiteConditionKind, number> = {
    elevation: 6,
    flatness: 4,
    coast: 8,
    temperature: 30,
    rainfall: 45,
    geoactivity: 6,
    rock: 5,
    stability: 60,
    ocean: 5,
    rapids: 35,
    claimDistance: 260,
    claimDensity: 35,
    traders: 260,
    traderClaims: 260,
    tlTravel: 260,
    spawnDistance: 15,
    anchors: 25,
    forestation: 6,
    coordinates: 4,
};

const DEFAULT_NS_PER_SUB: Record<SiteConditionKind, number> = {
    elevation: 20,
    flatness: 10,
    coast: 20,
    temperature: 45,
    rainfall: 60,
    geoactivity: 10,
    rock: 10,
    stability: 90,
    ocean: 80,
    rapids: 180,
    claimDistance: 320,
    claimDensity: 300,
    traders: 320,
    traderClaims: 320,
    tlTravel: 320,
    spawnDistance: 25,
    anchors: 35,
    forestation: 10,
    coordinates: 8,
};

const DEFAULT_PREP_MS: Partial<Record<SiteConditionKind, number>> = {
    flatness: 250,
    coast: 350,
    rapids: 150,
    claimDistance: 900,
    claimDensity: 200,
    traders: 900,
    traderClaims: 900,
    tlTravel: 1600,
    anchors: 1300,
};

/** Main-thread fetch + parse time of point datasets not yet loaded. */
const POINT_SET_MS: Record<PointSetId, number> = {
    playerClaims: 700,
    traderClaims: 3500,
    traders: 400,
    rapids: 1500,
    tl: 400,
};

export const DEFAULT_CALIBRATION: SiteCalibration = {
    nsPerCell: {},
    nsPerSub: {},
    prepMs: {},
    bytesPerMs: 5000,
    decodeMsPerMB: 25,
    runs: 0,
};

const RANK_BASE_MS = 120;
const RANK_NS_PER_CELL = 60;

export type StepCost = "fast" | "medium" | "heavy";

export interface StepEstimate {
    conditionId: string;
    ms: number;
    cost: StepCost;
    /** Estimated matching area after the step (km²). */
    areaKm2: number;
    source: "probe" | "prior";
}

export interface SiteEstimate {
    ms: number;
    lowMs: number;
    highMs: number;
    downloadBytes: number;
    steps: StepEstimate[];
    /** Estimated matching area at the end (km²). */
    areaKm2: number;
    heavy: boolean;
    bigDownload: boolean;
}

const ns = (cal: SiteCalibration, kind: SiteConditionKind) => cal.nsPerCell[kind] ?? DEFAULT_NS_PER_CELL[kind];
const nsSub = (cal: SiteCalibration, kind: SiteConditionKind) => cal.nsPerSub[kind] ?? DEFAULT_NS_PER_SUB[kind];
const prep = (cal: SiteCalibration, kind: SiteConditionKind) => cal.prepMs[kind] ?? DEFAULT_PREP_MS[kind] ?? 0;
const downloadMs = (cal: SiteCalibration, bytes: number) => bytes / cal.bytesPerMs + (bytes / 1e6) * cal.decodeMsPerMB;

const cellKm2 = (GRID_CELL * GRID_CELL) / 1e6;

function costOf(ms: number): StepCost {
    return ms < 400 ? "fast" : ms < 2500 ? "medium" : "heavy";
}

/** Full-run estimate from a plan. `fromStep`/`cellsAtStep` continue a run in progress. */
export function computeEstimate(
    plan: SitePlan,
    cal: SiteCalibration,
    fromStep = 0,
    cellsAtStep = GRID_CELLS,
    stepFraction = 0,
): SiteEstimate {
    let cells = GRID_CELLS;
    let total = 0;
    let downloadBytes = 0;
    const seenDownloads = new Set<string>();
    const steps: StepEstimate[] = [];

    for (const ps of plan.pendingPointSets) total += POINT_SET_MS[ps] ?? 500;

    plan.steps.forEach((s, i) => {
        if (i === fromStep) cells = cellsAtStep;
        let ms = 0;
        for (const d of s.downloads) {
            if (seenDownloads.has(d.id)) continue;
            seenDownloads.add(d.id);
            downloadBytes += d.bytes;
            ms += downloadMs(cal, d.bytes);
        }
        if (!s.prepCached) ms += prep(cal, s.kind);
        ms += (cells * ns(cal, s.kind)) / 1e6;
        const after = cells * s.passFraction;
        if (i >= fromStep) total += i === fromStep ? ms * (1 - stepFraction) : ms;
        steps.push({ conditionId: s.conditionId, ms, cost: costOf(ms), areaKm2: after * cellKm2, source: s.source });
        cells = after;
    });

    // Refinement: each surviving cell has 9 sub-points (fine pass is skipped above 1.5M cells).
    const refining = plan.steps.filter((s) => s.refines);
    if (cells <= 1_500_000 && refining.length > 0) {
        for (const d of plan.refineDownloads) {
            downloadBytes += d.bytes;
            total += downloadMs(cal, d.bytes);
        }
        let subs = cells * 9;
        for (const s of refining) {
            const ms = (subs * nsSub(cal, s.kind)) / 1e6;
            total += ms;
            const st = steps.find((x) => x.conditionId === s.conditionId);
            if (st) {
                st.ms += ms;
                st.cost = costOf(st.ms);
            }
            subs *= Math.min(1, 0.5 + s.passFraction / 2);
        }
    }
    total += RANK_BASE_MS + (cells * RANK_NS_PER_CELL) / 1e6;

    const calibrated = cal.runs > 0;
    const lowF = calibrated ? 0.75 : 0.6;
    const highF = calibrated ? 1.35 : 1.8;
    return {
        ms: total,
        lowMs: total * lowF,
        highMs: total * highF,
        downloadBytes,
        steps,
        areaKm2: cells * cellKm2,
        heavy: total > 15000,
        bigDownload: downloadBytes > 50e6,
    };
}

function ema(prev: number | undefined, sample: number, alpha = 0.35): number {
    if (prev == null || !Number.isFinite(prev)) return sample;
    return prev + alpha * (sample - prev);
}

/** Fold a finished run's timings into the calibration. */
export function calibrateFromRun(cal: SiteCalibration, plan: SitePlan | null, result: SiteSearchResultData): SiteCalibration {
    const next: SiteCalibration = {
        ...cal,
        nsPerCell: { ...cal.nsPerCell },
        nsPerSub: { ...cal.nsPerSub },
        prepMs: { ...cal.prepMs },
        runs: cal.runs + 1,
    };
    const planned = new Map(plan?.steps.map((s) => [s.conditionId, s]) ?? []);
    for (const f of result.funnel as FunnelEntry[]) {
        if (f.kind === "rank" || f.kind === "encode" || f.conditionId == null) continue;
        const kind = f.kind;
        if (f.phase === "coarse") {
            if (f.cellsIn >= 20000 && f.ms > 1) next.nsPerCell[kind] = ema(next.nsPerCell[kind], (f.ms * 1e6) / f.cellsIn);
            const p = planned.get(f.conditionId);
            if (p && !p.prepCached && p.downloads.length === 0 && f.prepMs > 5) {
                next.prepMs[kind] = ema(next.prepMs[kind], f.prepMs);
            }
        } else if (f.phase === "fine" && f.cellsIn >= 20000 && f.ms > 1) {
            next.nsPerSub[kind] = ema(next.nsPerSub[kind], (f.ms * 1e6) / f.cellsIn);
        }
    }
    let bytes = 0;
    let ms = 0;
    let decodeMs = 0;
    for (const d of result.downloads) {
        bytes += d.bytes;
        ms += d.ms;
        decodeMs += d.decodeMs;
    }
    if (bytes > 500_000 && ms > 20) next.bytesPerMs = ema(next.bytesPerMs, bytes / ms);
    if (bytes > 500_000 && decodeMs > 5) next.decodeMsPerMB = ema(next.decodeMsPerMB, decodeMs / (bytes / 1e6));
    return next;
}

export function normalizeCalibration(raw: Partial<SiteCalibration> | undefined): SiteCalibration {
    const num = (v: unknown, fb: number) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : fb);
    const rec = <T extends object>(v: unknown): T => (v && typeof v === "object" ? (v as T) : ({} as T));
    return {
        nsPerCell: rec(raw?.nsPerCell),
        nsPerSub: rec(raw?.nsPerSub),
        prepMs: rec(raw?.prepMs),
        bytesPerMs: num(raw?.bytesPerMs, DEFAULT_CALIBRATION.bytesPerMs),
        decodeMsPerMB: num(raw?.decodeMsPerMB, DEFAULT_CALIBRATION.decodeMsPerMB),
        runs: typeof raw?.runs === "number" && raw.runs >= 0 ? raw.runs : 0,
    };
}
