// Per-condition evaluators for the site search. Every condition becomes a
// `SiteStep` with:
//  - a *conservative* coarse test per 100-block cell (never rejects a cell
//    that contains a passing point, modulo raster resolution), and
//  - an exact test per fine sub-point (33.3 blocks) used by refinement.
// Steps declare the datasets they need so the engine can load lazily, and a
// selectivity prior so the estimate works before any data is downloaded.

import { adjustRainfallNormForY, adjustTemperatureForY } from "@/lib/climate/altitude";
import { rapidReach } from "@/lib/rapids/reach";
import { TRADER_TYPES } from "@/lib/tops-map-view/trader-types";
import { forestationFromRaw } from "@/lib/vegetation/decode";
import type { DatasetStore, LoadContext, RasterDatasetId } from "./datasets";
import {
    CountSAT,
    PointIndex,
    SeedField,
    cellCenterX,
    cellCenterZ,
    countsPerCell,
    diamondCoverage,
    squareExtreme,
} from "./spatial";
import {
    CELL_HALF_DIAG,
    GRID_CELL,
    GRID_CELLS,
    GRID_N,
    GRID_ORIGIN,
    SEA_LEVEL,
    STABILITY_MAX,
    TRADER_TYPE_INDEX,
    WATER_BELOW_Y,
    inRange,
    rangeOverlaps,
    type PointSetId,
    type SiteAnchor,
    type SiteCandidateMetrics,
    type SiteCondition,
    type SitePointSets,
    type SiteSearchManifest,
    type SiteWarning,
} from "./types";

export interface StepEnv {
    store: DatasetStore;
    manifest: SiteSearchManifest;
    anchors: SiteAnchor[];
    load: LoadContext;
    warnings: SiteWarning[];
}

export interface SiteStep {
    cond: SiteCondition;
    /** 0 = analytic, 1 = raster lookup, 2 = spatial index / field, 3 = heavy. */
    tier: number;
    /** Fine evaluation differs from the coarse one. */
    refines: boolean;
    /** Fine evaluation reads the fine height map. */
    usesFineElevation: boolean;
    datasets(): RasterDatasetId[];
    /** Refine `datasets()` from the probe's surviving sample cells (estimate only). */
    planDatasets?(sample: number[]): void;
    pointSets: PointSetId[];
    /** Cache key of the derived structure `prepare` builds (null = none). */
    prepKey(): string | null;
    prior(): number;
    /** Load datasets + build structures. `active[0..count)` are the surviving cells. */
    prepare(active: Uint32Array, count: number): Promise<void>;
    /** Whether `coarse` can run right now without `prepare` (estimate probe). */
    ready(): boolean;
    coarse(cell: number): boolean;
    /** `fi` = fine height-map index (−1 when the fine raster isn't loaded). */
    fine(x: number, z: number, cell: number, fi: number): boolean;
    describe?(x: number, z: number, cell: number, fi: number, m: SiteCandidateMetrics): void;
}

const H = CELL_HALF_DIAG;
const GRID_AREA = (GRID_N * GRID_CELL) ** 2;

export function surfaceY(store: DatasetStore, cell: number, fi: number): number {
    if (fi >= 0 && store.elevFine) return store.elevFine[fi];
    return store.elevation ? store.elevation[cell] : SEA_LEVEL;
}

function rangePrior(min: number | null, max: number | null, lo: number, hi: number): number {
    const a = Math.max(lo, min ?? lo);
    const b = Math.min(hi, max ?? hi);
    return b <= a ? 0.02 : Math.max(0.02, (b - a) / (hi - lo));
}

function discPrior(r: number, count = 1): number {
    return Math.min(1, (count * Math.PI * r * r) / GRID_AREA);
}

/** Min / max of the altitude-adjusted rainfall over integer Y in [lo, hi]. */
function rainfallRange(v: number, lo: number, hi: number): [number, number] {
    const ys = [lo, hi];
    for (const y of [SEA_LEVEL, SEA_LEVEL + 8]) if (y > lo && y < hi) ys.push(y);
    let mn = Infinity;
    let mx = -Infinity;
    for (const y of ys) {
        const r = adjustRainfallNormForY(v, y);
        if (r < mn) mn = r;
        if (r > mx) mx = r;
    }
    return [mn, mx];
}

/** Coarse height map + (when hosted) the fine one. The fine raster supplies the
 *  per-cell min/max that keeps the coarse pass conservative, so it's loaded up
 *  front instead of at refinement — otherwise first and later runs disagree. */
const ELEVATION_IDS: RasterDatasetId[] = ["elevation", "elevationFine"];

function elevationDatasets(): RasterDatasetId[] {
    return ELEVATION_IDS;
}

async function ensureAll(env: StepEnv, ids: RasterDatasetId[]): Promise<void> {
    for (const id of ids) {
        if (id === "elevationFine") {
            await ensureFineElevation(env);
            continue;
        }
        if (!env.store.available(id, env.manifest)) {
            env.warnings.push({ code: "datasetMissing", dataset: id });
            throw new Error(`Dataset unavailable: ${id}`);
        }
        await env.store.ensure(id, env.manifest, env.load);
    }
}

/** Optional: without it the search still works with single-sample cells. */
async function ensureFineElevation(env: StepEnv): Promise<void> {
    if (!env.store.available("elevationFine", env.manifest)) return;
    try {
        await env.store.ensure("elevationFine", env.manifest, env.load);
    } catch (err) {
        if (env.load.signal.aborted || (err instanceof Error && err.message === "cancelled")) throw err;
        env.warnings.push({ code: "datasetMissing", dataset: "elevationFine" });
    }
}

function noPrep(): string | null {
    return null;
}

// ---------------------------------------------------------------------------

export function createStep(cond: SiteCondition, env: StepEnv): SiteStep {
    const { store } = env;
    switch (cond.kind) {
        case "elevation":
            return {
                cond,
                tier: 1,
                refines: true,
                usesFineElevation: true,
                datasets: elevationDatasets,
                pointSets: [],
                prepKey: noPrep,
                prior: () => rangePrior(cond.min, cond.max, 60, 230),
                prepare: () => ensureAll(env, ELEVATION_IDS),
                ready: () => store.elevation != null,
                coarse: (c) => rangeOverlaps(store.elevMin![c], store.elevMax![c], cond.min, cond.max),
                fine: (_x, _z, c, fi) => inRange(surfaceY(store, c, fi), cond.min, cond.max),
            };

        case "flatness": {
            const r = Math.max(0, Math.ceil(cond.radius / GRID_CELL));
            const key = () => `flat:${r}:${store.elevFine ? "fine" : "coarse"}`;
            let mn: Uint8Array | null = null;
            let mx: Uint8Array | null = null;
            const bind = () => {
                const f = store.getDerived<{ mn: Uint8Array; mx: Uint8Array }>(key());
                if (f) {
                    mn = f.mn;
                    mx = f.mx;
                }
                return f != null;
            };
            return {
                cond,
                tier: 3,
                refines: false,
                usesFineElevation: false,
                datasets: elevationDatasets,
                pointSets: [],
                prepKey: key,
                prior: () => Math.min(0.9, 0.08 + cond.maxDelta / 60),
                prepare: async () => {
                    await ensureAll(env, ELEVATION_IDS);
                    const f = await store.derive(key(), GRID_CELLS * 2, () => ({
                        mn: squareExtreme(store.elevMin!, r, false),
                        mx: squareExtreme(store.elevMax!, r, true),
                    }));
                    mn = f.mn;
                    mx = f.mx;
                },
                ready: () => store.elevation != null && bind(),
                coarse: (c) => mx![c] - mn![c] <= cond.maxDelta,
                fine: (_x, _z, c) => mx![c] - mn![c] <= cond.maxDelta,
                describe: (_x, _z, c, _fi, m) => {
                    if (mn && mx) m.flatness = mx[c] - mn[c];
                },
            };
        }

        case "coast": {
            let dist: Float32Array | null = null;
            return {
                cond,
                tier: 2,
                refines: true,
                usesFineElevation: true,
                datasets: elevationDatasets,
                pointSets: [],
                prepKey: () => "coast",
                prior: () => rangePrior(cond.min, cond.max, 0, 6000),
                prepare: async () => {
                    await ensureAll(env, ELEVATION_IDS);
                    dist = await store.coastDistance();
                },
                ready: () => {
                    dist = store.getDerived<Float32Array>("coast") ?? null;
                    return dist != null;
                },
                coarse: (c) =>
                    store.elevMax![c] >= WATER_BELOW_Y &&
                    rangeOverlaps(dist![c] - H, dist![c] + H, cond.min, cond.max),
                fine: (_x, _z, c, fi) =>
                    surfaceY(store, c, fi) >= WATER_BELOW_Y && inRange(dist![c], cond.min, cond.max),
                describe: (_x, _z, c, _fi, m) => {
                    if (dist) m.coastDistance = Math.round(dist[c]);
                },
            };
        }

        case "temperature": {
            const id: RasterDatasetId = `climate:${cond.layer}`;
            const value = (c: number) => store.climate.get(cond.layer)![c] / 200 - 100;
            return {
                cond,
                tier: 1,
                refines: true,
                usesFineElevation: true,
                datasets: () => [id, ...ELEVATION_IDS],
                pointSets: [],
                prepKey: noPrep,
                prior: () => {
                    const s = env.manifest.climateStats[cond.layer];
                    return rangePrior(cond.min, cond.max, s?.min ?? -30, s?.max ?? 40);
                },
                prepare: () => ensureAll(env, [id, ...ELEVATION_IDS]),
                ready: () => store.climate.has(cond.layer) && store.elevation != null,
                coarse: (c) => {
                    const v = value(c);
                    const hi = adjustTemperatureForY(v, store.elevMin![c]);
                    const lo = adjustTemperatureForY(v, store.elevMax![c]);
                    return rangeOverlaps(lo, hi, cond.min, cond.max);
                },
                fine: (_x, _z, c, fi) => inRange(adjustTemperatureForY(value(c), surfaceY(store, c, fi)), cond.min, cond.max),
            };
        }

        case "rainfall": {
            const value = (c: number) => store.climate.get("rainfall")![c] / 65535;
            return {
                cond,
                tier: 1,
                refines: true,
                usesFineElevation: true,
                datasets: () => ["climate:rainfall", ...ELEVATION_IDS],
                pointSets: [],
                prepKey: noPrep,
                prior: () => rangePrior(cond.min, cond.max, 0, 1),
                prepare: () => ensureAll(env, ["climate:rainfall", ...ELEVATION_IDS]),
                ready: () => store.climate.has("rainfall") && store.elevation != null,
                coarse: (c) => {
                    const [lo, hi] = rainfallRange(value(c), store.elevMin![c], store.elevMax![c]);
                    return rangeOverlaps(lo, hi, cond.min, cond.max);
                },
                fine: (_x, _z, c, fi) => inRange(adjustRainfallNormForY(value(c), surfaceY(store, c, fi)), cond.min, cond.max),
            };
        }

        case "geoactivity": {
            const value = (c: number) => store.climate.get("geoactivity")![c] / 65535;
            return {
                cond,
                tier: 1,
                refines: false,
                usesFineElevation: false,
                datasets: () => ["climate:geoactivity"],
                pointSets: [],
                prepKey: noPrep,
                prior: () => rangePrior(cond.min, cond.max, 0, 0.4),
                prepare: () => ensureAll(env, ["climate:geoactivity"]),
                ready: () => store.climate.has("geoactivity"),
                coarse: (c) => inRange(value(c), cond.min, cond.max),
                fine: (_x, _z, c) => inRange(value(c), cond.min, cond.max),
            };
        }

        case "rock": {
            const lut = new Uint8Array(256);
            const bindLut = () => {
                const codes = store.rock?.codes ?? env.manifest.rock?.legend.map((e) => e.code) ?? [];
                const chosen = new Set(cond.codes);
                const include = cond.mode === "include";
                lut.fill(include ? 0 : 1);
                codes.forEach((code, i) => {
                    if (chosen.has(code)) lut[i] = include ? 1 : 0;
                });
            };
            bindLut();
            return {
                cond,
                tier: 1,
                refines: false,
                usesFineElevation: false,
                datasets: () => ["rock"],
                pointSets: [],
                prepKey: noPrep,
                prior: () => {
                    const legend = env.manifest.rock?.legend ?? [];
                    const total = legend.reduce((s, e) => s + e.pixelCount, 0) || 1;
                    const picked = legend.filter((e) => cond.codes.includes(e.code)).reduce((s, e) => s + e.pixelCount, 0);
                    const f = picked / total;
                    return Math.max(0.01, cond.mode === "include" ? f : 1 - f);
                },
                prepare: async () => {
                    await ensureAll(env, ["rock"]);
                    bindLut();
                },
                ready: () => store.rock != null,
                coarse: (c) => lut[store.rock!.idx[c]] === 1,
                fine: (_x, _z, c) => lut[store.rock!.idx[c]] === 1,
                describe: (_x, _z, c, _fi, m) => {
                    const r = store.rock;
                    if (r && r.idx[c] !== 255) m.rock = r.codes[r.idx[c]];
                },
            };
        }

        case "stability":
            return createStabilityStep(cond, env);

        case "ocean":
            return {
                cond,
                tier: 1,
                refines: true,
                usesFineElevation: false,
                datasets: () => ["oceans"],
                pointSets: [],
                prepKey: noPrep,
                prior: () => (cond.inside ? 0.3 : 0.7),
                prepare: () => ensureAll(env, ["oceans"]),
                ready: () => store.oceans != null,
                coarse: (c) => (cond.inside ? store.oceans!.cover[c] > 0 : store.oceans!.cover[c] < 2),
                fine: (x, z) => store.oceans!.index.contains(x, z) === cond.inside,
            };

        case "rapids": {
            if (cond.mode === "reach") return createRapidsReachStep(cond, env);
            const keyOf = () => {
                const set = store.points.rapids;
                return set ? `rapids:${set.key}:${cond.minLikelihood}:${cond.excludeClaimed}` : null;
            };
            let sat: CountSAT | null = null;
            let index: PointIndex | null = null;
            const bind = () => {
                const k = keyOf();
                if (!k) return false;
                sat = store.getDerived<CountSAT>(`${k}:sat`) ?? null;
                index = store.getDerived<PointIndex>(`${k}:index`) ?? null;
                return sat != null && index != null;
            };
            return {
                cond,
                tier: 2,
                refines: true,
                usesFineElevation: false,
                datasets: () => [],
                pointSets: ["rapids"],
                prepKey: () => (keyOf() ? `${keyOf()}:sat` : null),
                prior: () => Math.max(0.002, Math.min(0.5, 0.15 * discPrior(cond.radius, 2000) / Math.max(1, cond.minCount))),
                prepare: async () => {
                    const set = store.points.rapids;
                    const k = keyOf();
                    if (!set || !k) throw new Error("Rapids data not loaded");
                    const keep = (i: number) =>
                        set.likelihood[i] >= cond.minLikelihood && !(cond.excludeClaimed && set.claimed[i] === 1);
                    sat = await store.derive(`${k}:sat`, (GRID_N + 1) * (GRID_N + 1) * 4, () => new CountSAT(countsPerCell(set.points, keep)));
                    index = store.pointIndex(`${k}:index`, set.points, keep);
                },
                ready: bind,
                coarse: (c) => sat!.upperBound(c, cond.radius + H) >= cond.minCount,
                fine: (x, z) => index!.countWithin(x, z, cond.radius, cond.minCount) >= cond.minCount,
                describe: (x, z, _c, _fi, m) => {
                    if (index) m.rapidsNearby = index.countWithin(x, z, cond.radius);
                },
            };
        }

        case "claimDistance": {
            const keyOf = () => (store.points.playerClaims ? `claims:${store.points.playerClaims.key}:field` : null);
            let field: SeedField | null = null;
            return {
                cond,
                tier: 2,
                refines: true,
                usesFineElevation: false,
                datasets: () => [],
                pointSets: ["playerClaims"],
                prepKey: keyOf,
                prior: () => rangePrior(cond.min, cond.max, 0, 20000),
                prepare: async () => {
                    const set = store.points.playerClaims;
                    const k = keyOf();
                    if (!set || !k) throw new Error("Player claims not loaded");
                    field = await store.derive(k, 32 * 1024 * 1024, () => SeedField.fromRects(set.rects, env.load.tick));
                },
                ready: () => {
                    const k = keyOf();
                    field = k ? store.getDerived<SeedField>(k) ?? null : null;
                    return field != null;
                },
                coarse: (c) => {
                    const d = field!.valueAt(cellCenterX(c), cellCenterZ(c));
                    return rangeOverlaps(d - H, d + H, cond.min, cond.max);
                },
                fine: (x, z) => inRange(field!.valueAt(x, z), cond.min, cond.max),
                describe: (x, z, _c, _fi, m) => {
                    if (field) m.nearestClaim = Math.round(field.valueAt(x, z));
                },
            };
        }

        case "claimDensity": {
            const keyOf = () => (store.points.playerClaims ? `claims:${store.points.playerClaims.key}:density` : null);
            let sat: CountSAT | null = null;
            let index: PointIndex | null = null;
            const bind = () => {
                const k = keyOf();
                if (!k) return false;
                sat = store.getDerived<CountSAT>(`${k}:sat`) ?? null;
                index = store.getDerived<PointIndex>(`${k}:index`) ?? null;
                return sat != null && index != null;
            };
            return {
                cond,
                tier: 2,
                refines: true,
                usesFineElevation: false,
                datasets: () => [],
                pointSets: ["playerClaims"],
                prepKey: () => (keyOf() ? `${keyOf()}:sat` : null),
                prior: () => (cond.min != null && cond.min > 0 ? 0.03 : 0.9),
                prepare: async () => {
                    const k = keyOf();
                    const centers = store.claimCenters();
                    if (!k || !centers) throw new Error("Player claims not loaded");
                    sat = await store.derive(`${k}:sat`, (GRID_N + 1) * (GRID_N + 1) * 4, () => new CountSAT(countsPerCell(centers)));
                    index = store.pointIndex(`${k}:index`, centers);
                },
                ready: bind,
                coarse: (c) =>
                    (cond.min == null || sat!.upperBound(c, cond.radius + H) >= cond.min) &&
                    (cond.max == null || sat!.lowerBound(c, cond.radius - H) <= cond.max),
                fine: (x, z) => inRange(index!.countWithin(x, z, cond.radius), cond.min, cond.max),
                describe: (x, z, _c, _fi, m) => {
                    if (index) m.claimsNearby = index.countWithin(x, z, cond.radius);
                },
            };
        }

        case "traders": {
            const typeGroups = (): number[][] => {
                const idx = (cond.types.length > 0 ? cond.types : [...TRADER_TYPES]).map((t) => TRADER_TYPE_INDEX[t]);
                return cond.mode === "each" && cond.types.length > 0 ? idx.map((i) => [i]) : [idx];
            };
            const keyFor = (group: number[]) =>
                store.points.traders ? `traders:${store.points.traders.key}:${group.slice().sort((a, b) => a - b).join(",")}` : null;
            let fields: SeedField[] = [];
            const bind = () => {
                const out: SeedField[] = [];
                for (const g of typeGroups()) {
                    const k = keyFor(g);
                    const f = k ? store.getDerived<SeedField>(k) : undefined;
                    if (!f) return false;
                    out.push(f);
                }
                fields = out;
                return true;
            };
            const worstAt = (x: number, z: number) => {
                let worst = 0;
                for (const f of fields) worst = Math.max(worst, f.valueAt(x, z));
                return worst;
            };
            return {
                cond,
                tier: 2,
                refines: true,
                usesFineElevation: false,
                datasets: () => [],
                pointSets: ["traders"],
                prepKey: () => keyFor(typeGroups()[0]),
                prior: () => Math.min(0.6, discPrior(cond.maxDistance, 400) / typeGroups().length),
                prepare: async () => {
                    const set = store.points.traders;
                    if (!set) throw new Error("Traders not loaded");
                    const out: SeedField[] = [];
                    for (const g of typeGroups()) {
                        const allowed = new Set(g);
                        const coords: number[] = [];
                        for (let i = 0; i < set.types.length; i++) {
                            if (allowed.has(set.types[i])) coords.push(set.points[i * 2], set.points[i * 2 + 1]);
                        }
                        out.push(await store.derive(keyFor(g)!, 32 * 1024 * 1024, () => SeedField.fromPoints(new Float64Array(coords), null, 1, env.load.tick)));
                    }
                    fields = out;
                },
                ready: bind,
                coarse: (c) => worstAt(cellCenterX(c), cellCenterZ(c)) <= cond.maxDistance + H,
                fine: (x, z) => worstAt(x, z) <= cond.maxDistance,
                describe: (x, z, _c, _fi, m) => {
                    if (fields.length) m.nearestTrader = Math.round(worstAt(x, z));
                },
            };
        }

        case "traderClaims": {
            const keyOf = () => (store.points.traderClaims ? `traderclaims:${store.points.traderClaims.key}:field` : null);
            let field: SeedField | null = null;
            return {
                cond,
                tier: 2,
                refines: true,
                usesFineElevation: false,
                datasets: () => [],
                pointSets: ["traderClaims"],
                prepKey: keyOf,
                prior: () => Math.min(0.8, discPrior(cond.maxDistance, 20000)),
                prepare: async () => {
                    const set = store.points.traderClaims;
                    const k = keyOf();
                    if (!set || !k) throw new Error("Trader claims not loaded");
                    field = await store.derive(k, 32 * 1024 * 1024, () => SeedField.fromPoints(set.points, null, 1, env.load.tick));
                },
                ready: () => {
                    const k = keyOf();
                    field = k ? store.getDerived<SeedField>(k) ?? null : null;
                    return field != null;
                },
                coarse: (c) => field!.valueAt(cellCenterX(c), cellCenterZ(c)) <= cond.maxDistance + H,
                fine: (x, z) => field!.valueAt(x, z) <= cond.maxDistance,
                describe: (x, z, _c, _fi, m) => {
                    if (field) m.nearestTraderClaim = Math.round(field.valueAt(x, z));
                },
            };
        }

        case "tlTravel": {
            let field: SeedField | null = null;
            const speed = () => store.points.tl?.walkSpeed ?? 7;
            const keyOf = () => {
                const set = store.points.tl;
                return set ? `tl:${set.key}:${set.walkSpeed}:${set.tlPenaltySeconds}:${set.kNeighbors}:travel:spawn` : null;
            };
            return {
                cond,
                tier: 3,
                refines: true,
                usesFineElevation: false,
                datasets: () => [],
                pointSets: ["tl"],
                prepKey: keyOf,
                prior: () => Math.min(0.9, 0.02 + cond.maxMinutes / 60),
                prepare: async () => {
                    field = await store.travelField("spawn", { x: 0, z: 0 }, env.load.tick);
                    if (!field) throw new Error("Translocators not loaded");
                },
                ready: () => {
                    const k = keyOf();
                    field = k ? store.getDerived<SeedField>(k) ?? null : null;
                    return field != null;
                },
                coarse: (c) => field!.valueAt(cellCenterX(c), cellCenterZ(c)) <= cond.maxMinutes * 60 + H / speed(),
                fine: (x, z) => field!.valueAt(x, z) <= cond.maxMinutes * 60,
                describe: (x, z, _c, _fi, m) => {
                    if (field) m.travelMinutes = Math.round((field.valueAt(x, z) / 60) * 10) / 10;
                },
            };
        }

        case "spawnDistance":
            return {
                cond,
                tier: 0,
                refines: true,
                usesFineElevation: false,
                datasets: () => [],
                pointSets: [],
                prepKey: noPrep,
                prior: () => {
                    const outer = cond.max == null ? 1 : discPrior(cond.max);
                    const inner = cond.min == null ? 0 : discPrior(cond.min);
                    return Math.max(0.001, outer - inner);
                },
                prepare: async () => { },
                ready: () => true,
                coarse: (c) => {
                    const d = Math.hypot(cellCenterX(c), cellCenterZ(c));
                    return rangeOverlaps(d - H, d + H, cond.min, cond.max);
                },
                fine: (x, z) => inRange(Math.hypot(x, z), cond.min, cond.max),
            };

        case "anchors":
            return cond.metric === "travel" ? createAnchorTravelStep(cond, env) : createAnchorDistanceStep(cond, env);

        case "forestation":
            return createForestationStep(cond, env);

        case "coordinates": {
            const half = GRID_CELL / 2;
            const lo = GRID_ORIGIN;
            const hi = GRID_ORIGIN + GRID_N * GRID_CELL;
            return {
                cond,
                tier: 0,
                refines: true,
                usesFineElevation: false,
                datasets: () => [],
                pointSets: [],
                prepKey: noPrep,
                prior: () =>
                    Math.max(0.001, rangePrior(cond.xMin, cond.xMax, lo, hi) * rangePrior(cond.zMin, cond.zMax, lo, hi)),
                prepare: async () => { },
                ready: () => true,
                coarse: (c) => {
                    const x = cellCenterX(c);
                    const z = cellCenterZ(c);
                    return (
                        rangeOverlaps(x - half, x + half, cond.xMin, cond.xMax) &&
                        rangeOverlaps(z - half, z + half, cond.zMin, cond.zMax)
                    );
                },
                fine: (x, z) => inRange(x, cond.xMin, cond.xMax) && inRange(z, cond.zMin, cond.zMax),
            };
        }
    }
}

/** Selectivity prior from the legend histograms (range share × wood share). */
function forestationPrior(cond: Extract<SiteCondition, { kind: "forestation" }>, manifest: SiteSearchManifest): number {
    const veg = manifest.vegetation;
    if (!veg) return 0.3;
    const hist = veg.forestationHistogram;
    const lo = Math.max(0, Math.ceil(cond.min ?? 0));
    const hi = Math.min(hist.length - 1, Math.floor(cond.max ?? 100));
    let inRangeCells = 0;
    for (let i = lo; i <= hi; i++) inRangeCells += hist[i];
    let woodShare = 1;
    if (cond.woods.length > 0) {
        const keep = new Set(cond.woods);
        let n = 0;
        veg.woods.forEach((code, i) => {
            if (keep.has(code)) n += veg.dominantWoodCells[i] ?? 0;
        });
        woodShare = n / Math.max(1, veg.cells);
    }
    return Math.max(0.002, (inRangeCells / Math.max(1, veg.cells)) * woodShare);
}

/** Forestation is only known per 100-block cell, so the fine pass reuses the cell value. */
function createForestationStep(cond: Extract<SiteCondition, { kind: "forestation" }>, env: StepEnv): SiteStep {
    const { store } = env;
    // Allowed raster G values (dominant wood + 1; 0 = no trees, only allowed without a wood filter).
    const woodOk = new Uint8Array(256);
    const bindWoods = () => {
        const codes = store.vegetation?.woods ?? env.manifest.vegetation?.woods ?? [];
        if (cond.woods.length === 0) {
            woodOk.fill(1);
            return;
        }
        const keep = new Set(cond.woods);
        woodOk.fill(0);
        codes.forEach((code, i) => {
            if (keep.has(code)) woodOk[i + 1] = 1;
        });
    };
    bindWoods();
    const value = (c: number) => forestationFromRaw(store.vegetation!.trees4[c]);
    const pass = (c: number) => woodOk[store.vegetation!.wood[c]] === 1 && inRange(value(c), cond.min, cond.max);
    return {
        cond,
        tier: 1,
        refines: false,
        usesFineElevation: false,
        datasets: () => ["vegetation"],
        pointSets: [],
        prepKey: noPrep,
        prior: () => forestationPrior(cond, env.manifest),
        prepare: async () => {
            await ensureAll(env, ["vegetation"]);
            bindWoods();
        },
        ready: () => store.vegetation != null,
        coarse: pass,
        fine: (_x, _z, c) => pass(c),
        describe: (_x, _z, c, _fi, m) => {
            const v = store.vegetation;
            if (!v) return;
            m.forestation = Math.round(value(c));
            if (v.wood[c] > 0) m.wood = v.woods[v.wood[c] - 1];
        },
    };
}

type RapidsSet = NonNullable<SitePointSets["rapids"]>;

export interface RapidsReach {
    /** Rapids that can reach `minElevation` at all (radius > 0). */
    index: PointIndex;
    /** Reach (blocks) per original rapid index; 0 = filtered out / can't reach. */
    radii: Float32Array;
    maxR: number;
}

export function rapidsReachKey(set: RapidsSet, minLikelihood: number, excludeClaimed: boolean, minElevation: number): string {
    return `rapids:${set.key}:${minLikelihood}:${excludeClaimed}:reach${minElevation}`;
}

/** Per-rapid reach down to `minElevation`, for the likelihood/claim-filtered rapids. */
export function buildRapidsReach(set: RapidsSet, minLikelihood: number, excludeClaimed: boolean, minElevation: number): RapidsReach {
    const n = set.likelihood.length;
    const radii = new Float32Array(n);
    let maxR = 0;
    for (let i = 0; i < n; i++) {
        if (set.likelihood[i] < minLikelihood || (excludeClaimed && set.claimed[i] === 1)) continue;
        const r = rapidReach(set.y[i], minElevation);
        radii[i] = r;
        if (r > maxR) maxR = r;
    }
    return { index: new PointIndex(set.points, (i) => radii[i] > 0), radii, maxR };
}

/** Rapids condition in "reach" mode: counts rapids whose water can be led to the spot at Y `minElevation`. */
function createRapidsReachStep(cond: Extract<SiteCondition, { kind: "rapids" }>, env: StepEnv): SiteStep {
    const { store } = env;
    const keyOf = () => {
        const set = store.points.rapids;
        return set ? rapidsReachKey(set, cond.minLikelihood, cond.excludeClaimed, cond.minElevation) : null;
    };
    let reach: RapidsReach | null = null;
    let cover: Int32Array | null = null;
    const bind = () => {
        const k = keyOf();
        if (!k) return false;
        reach = store.getDerived<RapidsReach>(k) ?? null;
        cover = store.getDerived<Int32Array>(`${k}:cover`) ?? null;
        return reach != null && cover != null;
    };
    // Typical rapid source sits around Y 150; only used for the selectivity prior.
    const typicalR = rapidReach(150, cond.minElevation);
    return {
        cond,
        tier: 2,
        refines: true,
        usesFineElevation: false,
        datasets: () => [],
        pointSets: ["rapids"],
        prepKey: () => (keyOf() ? `${keyOf()}:cover` : null),
        prior: () => Math.max(0.002, Math.min(0.5, 0.15 * discPrior(typicalR, 2000) / Math.max(1, cond.minCount))),
        prepare: async () => {
            const set = store.points.rapids;
            const k = keyOf();
            if (!set || !k) throw new Error("Rapids data not loaded");
            const r = await store.derive(k, set.likelihood.length * 28, () =>
                buildRapidsReach(set, cond.minLikelihood, cond.excludeClaimed, cond.minElevation),
            );
            reach = r;
            cover = await store.derive(`${k}:cover`, GRID_CELLS * 4, () => diamondCoverage(set.points, r.radii, undefined, GRID_CELL));
        },
        ready: bind,
        coarse: (c) => cover![c] >= cond.minCount,
        fine: (x, z) => reach!.index.countCovering(x, z, reach!.radii, reach!.maxR, cond.minCount) >= cond.minCount,
        describe: (x, z, _c, _fi, m) => {
            if (reach) m.rapidsNearby = reach.index.countCovering(x, z, reach.radii, reach.maxR);
        },
    };
}

function createAnchorDistanceStep(cond: Extract<SiteCondition, { kind: "anchors" }>, env: StepEnv): SiteStep {
    const anchors = env.anchors;
    const test = (x: number, z: number, slack: number) => {
        if (anchors.length === 0) return false;
        if (cond.mode === "any") {
            for (const a of anchors) if (Math.hypot(x - a.x, z - a.z) - slack <= cond.maxDistance) return true;
            return false;
        }
        for (const a of anchors) if (Math.hypot(x - a.x, z - a.z) - slack > cond.maxDistance) return false;
        return true;
    };
    return {
        cond,
        tier: 0,
        refines: true,
        usesFineElevation: false,
        datasets: () => [],
        pointSets: [],
        prepKey: noPrep,
        prior: () => discPrior(cond.maxDistance, cond.mode === "any" ? Math.max(1, anchors.length) : 1),
        prepare: async () => { },
        ready: () => true,
        coarse: (c) => test(cellCenterX(c), cellCenterZ(c), H),
        fine: (x, z) => test(x, z, 0),
        describe: (x, z, _c, _fi, m) => {
            if (anchors.length) m.anchorDistance = Math.round(Math.min(...anchors.map((a) => Math.hypot(x - a.x, z - a.z))));
        },
    };
}

function createAnchorTravelStep(cond: Extract<SiteCondition, { kind: "anchors" }>, env: StepEnv): SiteStep {
    const { store, anchors } = env;
    let fields: SeedField[] = [];
    const keys = () => {
        const set = store.points.tl;
        if (!set) return null;
        return anchors.map(
            (a) => `tl:${set.key}:${set.walkSpeed}:${set.tlPenaltySeconds}:${set.kNeighbors}:travel:anchor:${a.x},${a.z}`,
        );
    };
    const limit = cond.maxMinutes * 60;
    const test = (x: number, z: number, slack: number) => {
        if (fields.length === 0) return false;
        if (cond.mode === "any") {
            for (const f of fields) if (f.valueAt(x, z) - slack <= limit) return true;
            return false;
        }
        for (const f of fields) if (f.valueAt(x, z) - slack > limit) return false;
        return true;
    };
    return {
        cond,
        tier: 3,
        refines: true,
        usesFineElevation: false,
        datasets: () => [],
        pointSets: ["tl"],
        prepKey: () => keys()?.[0] ?? null,
        prior: () => Math.min(0.5, 0.01 + cond.maxMinutes / 120),
        prepare: async () => {
            const out: SeedField[] = [];
            for (const a of anchors) {
                const f = await store.travelField(`anchor:${a.x},${a.z}`, { x: a.x, z: a.z }, env.load.tick);
                if (!f) throw new Error("Translocators not loaded");
                out.push(f);
            }
            fields = out;
        },
        ready: () => {
            const ks = keys();
            if (!ks || ks.length === 0) return false;
            const out: SeedField[] = [];
            for (const k of ks) {
                const f = store.getDerived<SeedField>(k);
                if (!f) return false;
                out.push(f);
            }
            fields = out;
            return true;
        },
        coarse: (c) => test(cellCenterX(c), cellCenterZ(c), H / (store.points.tl?.walkSpeed ?? 7)),
        fine: (x, z) => test(x, z, 0),
        describe: (x, z, _c, _fi, m) => {
            if (fields.length) m.travelMinutes = Math.round((Math.min(...fields.map((f) => f.valueAt(x, z))) / 60) * 10) / 10;
        },
    };
}

// ---------------------------------------------------------------------------
// Temporal stability (depth slices)
// ---------------------------------------------------------------------------

function createStabilityStep(cond: Extract<SiteCondition, { kind: "stability" }>, env: StepEnv): SiteStep {
    const { store, manifest } = env;
    const sliceYs = manifest.stability.map((s) => s.y).sort((a, b) => a - b);
    const yMinSlice = sliceYs[0] ?? 0;
    const yMaxSlice = sliceYs[sliceYs.length - 1] ?? 0;
    const threshold = cond.minPct / 100;
    const usesSurface = cond.at !== "absolute";

    const targetRange = (c: number): [number, number] => {
        if (cond.at === "absolute") return [cond.y, cond.y];
        const off = cond.at === "belowSurface" ? cond.depth : 0;
        return [store.elevMin![c] - off, store.elevMax![c] - off];
    };
    const targetY = (c: number, fi: number) =>
        cond.at === "absolute" ? cond.y : surfaceY(store, c, fi) - (cond.at === "belowSurface" ? cond.depth : 0);

    const clampY = (y: number) => (y < yMinSlice ? yMinSlice : y > yMaxSlice ? yMaxSlice : y);
    const bracket = (y: number): [number, number] => {
        const cy = clampY(y);
        let lo = sliceYs[0];
        for (const s of sliceYs) if (s <= cy) lo = s;
        let hi = sliceYs[sliceYs.length - 1];
        for (let k = sliceYs.length - 1; k >= 0; k--) if (sliceYs[k] >= cy) hi = sliceYs[k];
        return [lo, hi];
    };
    const valueAt = (c: number, y: number): number => {
        const cy = clampY(y);
        const [lo, hi] = bracket(cy);
        const a = store.stability.get(lo);
        const b = store.stability.get(hi);
        if (!a || !b) return 0;
        const va = (a[c] / 255) * STABILITY_MAX;
        if (hi === lo) return va;
        const vb = (b[c] / 255) * STABILITY_MAX;
        return va + ((vb - va) * (cy - lo)) / (hi - lo);
    };
    /** Upper bound over y ∈ [ylo, yhi] of the piecewise-linear interpolation. */
    const maxOver = (c: number, ylo: number, yhi: number): number => {
        let best = Math.max(valueAt(c, ylo), valueAt(c, yhi));
        for (const s of sliceYs) if (s > ylo && s < yhi) best = Math.max(best, valueAt(c, s));
        return best;
    };

    const slicesFor = (ylo: number, yhi: number): number[] => {
        const a = bracket(ylo)[0];
        const b = bracket(yhi)[1];
        return sliceYs.filter((s) => s >= a && s <= b);
    };
    let needed: number[] =
        cond.at === "absolute"
            ? slicesFor(cond.y, cond.y)
            : slicesFor(SEA_LEVEL - (cond.at === "belowSurface" ? cond.depth : 0), 200 - (cond.at === "belowSurface" ? cond.depth : 0));

    return {
        cond,
        tier: 3,
        refines: usesSurface,
        usesFineElevation: usesSurface,
        datasets: () => [...(usesSurface ? ELEVATION_IDS : []), ...needed.map((y) => `stability:${y}`)],
        planDatasets: (sample) => {
            if (cond.at === "absolute" || !store.elevation) return;
            if (sample.length === 0) {
                // Earlier steps leave (almost) nothing in the probe sample, so the run will
                // only touch a few cells. Assume the slices already cached cover them
                // rather than predicting a download of the whole default Y range.
                const cached = needed.filter((y) => store.stability.has(y));
                if (cached.length > 0) needed = cached;
                return;
            }
            let ylo = Infinity;
            let yhi = -Infinity;
            for (const c of sample) {
                const [a, b] = targetRange(c);
                if (a < ylo) ylo = a;
                if (b > yhi) yhi = b;
            }
            needed = slicesFor(ylo, yhi);
        },
        pointSets: [],
        prepKey: noPrep,
        prior: () => {
            const ref = cond.at === "absolute" ? cond.y : SEA_LEVEL + 20 - (cond.at === "belowSurface" ? cond.depth : 0);
            const s = manifest.stability.find((x) => x.y === bracket(ref)[0])?.stats;
            if (!s) return 0.5;
            if (threshold <= s.min) return 1;
            if (threshold >= s.max) return 0.01;
            return Math.max(0.01, (s.max - threshold) / (s.max - s.min));
        },
        prepare: async (active, count) => {
            if (sliceYs.length === 0) {
                env.warnings.push({ code: "datasetMissing", dataset: "stability" });
                throw new Error("Stability data unavailable");
            }
            if (usesSurface) await ensureAll(env, ELEVATION_IDS);
            let ylo = Infinity;
            let yhi = -Infinity;
            for (let k = 0; k < count; k++) {
                const [a, b] = targetRange(active[k]);
                if (a < ylo) ylo = a;
                if (b > yhi) yhi = b;
            }
            if (count === 0) return;
            if (yhi > yMaxSlice) env.warnings.push({ code: "stabilityClamped", yMax: yMaxSlice });
            needed = slicesFor(ylo, yhi);
            await ensureAll(env, needed.map((y) => `stability:${y}`));
        },
        ready: () => (!usesSurface || store.elevation != null) && needed.every((y) => store.stability.has(y)),
        coarse: (c) => {
            const [a, b] = targetRange(c);
            return maxOver(c, a, b) >= threshold;
        },
        fine: (_x, _z, c, fi) => valueAt(c, targetY(c, fi)) >= threshold,
        describe: (_x, _z, c, fi, m) => {
            if (needed.every((y) => store.stability.has(y))) {
                m.stabilityPct = Math.round(valueAt(c, targetY(c, fi)) * 100);
            }
        },
    };
}

/** Grid cell bounds helper used by the engine for sub-point coordinates. */
export function cellOrigin(cell: number): [number, number] {
    const i = cell % GRID_N;
    const j = (cell - i) / GRID_N;
    return [GRID_ORIGIN + i * GRID_CELL, GRID_ORIGIN + j * GRID_CELL];
}
