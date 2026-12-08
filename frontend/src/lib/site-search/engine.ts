// Site-search engine: runs the condition steps over a shrinking active set of
// grid cells (cheap/selective steps first), refines the survivors at 3×3
// sub-points, ranks candidate spots and encodes the match mask. Designed to
// run inside a Web Worker with cooperative cancellation (`rt.checkpoint`).

import { adjustRainfallNormForY, adjustTemperatureForY } from "@/lib/climate/altitude";
import { encodePng } from "@/lib/tops-map-view/png";
import { buildRapidsReach, createStep, rapidsReachKey, surfaceY, type SiteStep, type StepEnv } from "./conditions";
import type { DatasetStore, LoadContext } from "./datasets";
import { CancelledError } from "./datasets";
import { connectedComponents, distanceTransform, SeedField } from "./spatial";
import {
    CELL_AREA_KM2,
    FINE_CELL,
    FINE_N,
    FINE_SUB,
    GRID_CELL,
    GRID_CELLS,
    GRID_N,
    GRID_ORIGIN,
    STABILITY_MAX,
    isConditionActive,
    type FunnelEntry,
    type PlanStep,
    type PointSetId,
    type SiteCandidate,
    type SiteCandidateMetrics,
    type SitePhase,
    type SitePlan,
    type SiteSearchManifest,
    type SiteSearchResultData,
    type SiteSearchSettings,
    type SiteWarning,
} from "./types";

export interface Runtime {
    /** Yield to the event loop (so `cancel` can arrive) and throw if cancelled. */
    checkpoint(): Promise<void>;
    signal: AbortSignal;
    progress(p: {
        phase: SitePhase;
        stepIndex: number;
        stepCount: number;
        conditionId: string | null;
        stepFraction: number;
        cellsActive: number;
        funnel: FunnelEntry[];
    }): void;
}

/** Cells processed between cooperative yields. */
const CHUNK = 1 << 16;
/** Above this many surviving cells the 3×3 refinement is skipped (coarse result). */
const FINE_LIMIT = 1_500_000;
/** Above this many candidate points ranking uses one representative per cell. */
const RANK_POINT_LIMIT = 2_000_000;
/** Fine-mask tile size in cells (1536 px per side). */
const MASK_TILE_CELLS = 512;
const ALL_BITS = (1 << (FINE_SUB * FINE_SUB)) - 1;
const MASK_RGB = [16, 185, 129] as const;

const lastFractions = new Map<string, number>();

function popcount9(v: number): number {
    let c = 0;
    while (v) {
        v &= v - 1;
        c++;
    }
    return c;
}

function subPoint(cell: number, bit: number): { x: number; z: number; fi: number } {
    const i = cell % GRID_N;
    const j = (cell - i) / GRID_N;
    const sx = bit % FINE_SUB;
    const sz = (bit - sx) / FINE_SUB;
    return {
        x: GRID_ORIGIN + i * GRID_CELL + (sx + 0.5) * FINE_CELL,
        z: GRID_ORIGIN + j * GRID_CELL + (sz + 0.5) * FINE_CELL,
        fi: (j * FINE_SUB + sz) * FINE_N + i * FINE_SUB + sx,
    };
}

export function buildSteps(settings: SiteSearchSettings, env: StepEnv): SiteStep[] {
    const steps = settings.conditions
        .filter((c) => isConditionActive(c, settings.anchors))
        .map((c) => createStep(c, env));
    const frac = (s: SiteStep) => lastFractions.get(s.cond.id) ?? s.prior();
    return steps.sort((a, b) => a.tier - b.tier || frac(a) - frac(b));
}

// ---------------------------------------------------------------------------
// Estimate probe
// ---------------------------------------------------------------------------

const PROBE_SIDE = 64;
let probeCells: Uint32Array | null = null;

function getProbeCells(): Uint32Array {
    if (!probeCells) {
        probeCells = new Uint32Array(PROBE_SIDE * PROBE_SIDE);
        const stride = GRID_N / PROBE_SIDE;
        for (let j = 0; j < PROBE_SIDE; j++) {
            for (let i = 0; i < PROBE_SIDE; i++) {
                probeCells[j * PROBE_SIDE + i] = Math.floor((j + 0.5) * stride) * GRID_N + Math.floor((i + 0.5) * stride);
            }
        }
    }
    return probeCells;
}

/** Order steps and measure per-step pass fractions on a stratified sample using already-loaded data. */
export function probe(store: DatasetStore, manifest: SiteSearchManifest, settings: SiteSearchSettings): SitePlan {
    const env: StepEnv = {
        store,
        manifest,
        anchors: settings.anchors,
        load: { signal: new AbortController().signal, downloads: [] },
        warnings: [],
    };
    const steps = buildSteps(settings, env);
    let sample = Array.from(getProbeCells());
    const planSteps: PlanStep[] = [];
    const pending = new Set<PointSetId>();
    for (const step of steps) {
        for (const ps of step.pointSets) if (!store.points[ps]) pending.add(ps);
        step.planDatasets?.(sample);
        let passFraction = step.prior();
        let source: PlanStep["source"] = "prior";
        let canProbe = false;
        try {
            canProbe = step.ready();
        } catch {
            canProbe = false;
        }
        if (canProbe && sample.length > 0) {
            const kept = sample.filter((c) => step.coarse(c));
            // Laplace smoothing keeps a 0/N sample from predicting zero work downstream.
            passFraction = (kept.length + 0.5) / (sample.length + 1);
            source = "probe";
            sample = kept;
            lastFractions.set(step.cond.id, passFraction);
        }
        const prepKey = step.prepKey();
        planSteps.push({
            conditionId: step.cond.id,
            kind: step.cond.kind,
            tier: step.tier,
            passFraction,
            source,
            prepKey,
            prepCached: prepKey == null || store.hasDerived(prepKey),
            downloads: step
                .datasets()
                .filter((id) => !store.has(id) && store.available(id, manifest))
                .map((id) => ({ id, bytes: store.bytesOf(id, manifest) })),
            refines: step.refines,
        });
    }
    // Elevation-based steps list the fine height map among their own downloads now,
    // so refinement has nothing extra to fetch.
    return { steps: planSteps, refineDownloads: [], pendingPointSets: [...pending] };
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

export async function runSearch(
    store: DatasetStore,
    manifest: SiteSearchManifest,
    settings: SiteSearchSettings,
    rt: Runtime,
): Promise<SiteSearchResultData> {
    const t0 = performance.now();
    const warnings: SiteWarning[] = [];
    const load: LoadContext = { signal: rt.signal, downloads: [], tick: () => rt.checkpoint() };
    const env: StepEnv = { store, manifest, anchors: settings.anchors, load, warnings };
    const steps = buildSteps(settings, env);
    const funnel: FunnelEntry[] = [];
    const stepCount = steps.length;

    let active = new Uint32Array(GRID_CELLS);
    for (let c = 0; c < GRID_CELLS; c++) active[c] = c;
    let count = GRID_CELLS;

    const report = (phase: SitePhase, stepIndex: number, conditionId: string | null, frac: number) =>
        rt.progress({ phase, stepIndex, stepCount, conditionId, stepFraction: frac, cellsActive: count, funnel });

    // ---- coarse pass ------------------------------------------------------
    for (let si = 0; si < steps.length && count > 0; si++) {
        const step = steps[si];
        report("loading", si, step.cond.id, 0);
        const p0 = performance.now();
        await step.prepare(active, count);
        await rt.checkpoint();
        const e0 = performance.now();
        const before = count;
        let out = 0;
        for (let k = 0; k < before; k++) {
            const c = active[k];
            if (step.coarse(c)) active[out++] = c;
            if ((k & (CHUNK - 1)) === CHUNK - 1) {
                await rt.checkpoint();
                report("coarse", si, step.cond.id, k / before);
            }
        }
        count = out;
        lastFractions.set(step.cond.id, (count + 0.5) / (before + 1));
        funnel.push({
            conditionId: step.cond.id,
            kind: step.cond.kind,
            phase: "coarse",
            cellsIn: before,
            cellsOut: count,
            areaKm2: count * CELL_AREA_KM2,
            ms: performance.now() - e0,
            prepMs: e0 - p0,
        });
        report("coarse", si, step.cond.id, 1);
    }
    active = active.slice(0, count);

    // ---- refinement -------------------------------------------------------
    let sub = new Uint16Array(count).fill(ALL_BITS);
    const fine = count > 0 && count <= FINE_LIMIT && steps.some((s) => s.refines);
    if (count > FINE_LIMIT) warnings.push({ code: "fineSkipped", cells: count });
    if (fine) {
        const r0 = performance.now();
        if (steps.some((s) => s.refines && s.usesFineElevation) && manifest.elevationFine && !store.elevFine) {
            report("loading", stepCount, null, 0);
            try {
                await store.ensure("elevationFine", manifest, load);
            } catch (err) {
                if (err instanceof CancelledError || rt.signal.aborted) throw err;
                warnings.push({ code: "datasetMissing", dataset: "elevationFine" });
            }
        }
        const prepMs = performance.now() - r0;
        const useFineElev = store.elevFine != null;
        let first = true;
        for (let si = 0; si < steps.length && count > 0; si++) {
            const step = steps[si];
            if (!step.refines) continue;
            const e0 = performance.now();
            const before = count;
            let bitsBefore = 0;
            let bitsAfter = 0;
            let out = 0;
            for (let k = 0; k < before; k++) {
                const c = active[k];
                let bits = sub[k];
                bitsBefore += popcount9(bits);
                for (let b = 0; b < 9; b++) {
                    if (!(bits & (1 << b))) continue;
                    const p = subPoint(c, b);
                    if (!step.fine(p.x, p.z, c, useFineElev ? p.fi : -1)) bits &= ~(1 << b);
                }
                if (bits) {
                    active[out] = c;
                    sub[out] = bits;
                    out++;
                    bitsAfter += popcount9(bits);
                }
                if ((k & (CHUNK - 1)) === CHUNK - 1) {
                    await rt.checkpoint();
                    report("refine", si, step.cond.id, k / before);
                }
            }
            count = out;
            funnel.push({
                conditionId: step.cond.id,
                kind: step.cond.kind,
                phase: "fine",
                cellsIn: bitsBefore,
                cellsOut: bitsAfter,
                areaKm2: (bitsAfter / 9) * CELL_AREA_KM2,
                ms: performance.now() - e0,
                prepMs: first ? prepMs : 0,
            });
            first = false;
        }
        active = active.slice(0, count);
        sub = sub.slice(0, count);
    }

    let bitTotal = 0;
    for (let k = 0; k < count; k++) bitTotal += popcount9(sub[k]);
    const matchedAreaKm2 = (bitTotal / 9) * CELL_AREA_KM2;

    // ---- ranking ----------------------------------------------------------
    report("rank", stepCount, null, 0);
    const rk0 = performance.now();
    const candidates = await rankCandidates(store, steps, settings, active, sub, count, rt);
    funnel.push({
        conditionId: null,
        kind: "rank",
        phase: "post",
        cellsIn: count,
        cellsOut: candidates.length,
        areaKm2: matchedAreaKm2,
        ms: performance.now() - rk0,
        prepMs: 0,
    });

    // ---- mask -------------------------------------------------------------
    report("encode", stepCount, null, 0);
    const en0 = performance.now();
    const masks = count > 0 ? await buildMask(active, sub, count, fine, rt) : [];
    funnel.push({
        conditionId: null,
        kind: "encode",
        phase: "post",
        cellsIn: count,
        cellsOut: count,
        areaKm2: matchedAreaKm2,
        ms: performance.now() - en0,
        prepMs: 0,
    });

    return {
        candidates,
        funnel,
        matchedAreaKm2,
        matchedCells: count,
        resolution: fine ? "fine" : "coarse",
        masks,
        elapsedMs: performance.now() - t0,
        downloads: load.downloads,
        warnings: dedupeWarnings(warnings),
    };
}

function dedupeWarnings(ws: SiteWarning[]): SiteWarning[] {
    const seen = new Set<string>();
    return ws.filter((w) => {
        const k = JSON.stringify(w);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
    });
}

// ---------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------

interface RankPoint {
    cell: number;
    bit: number;
}

async function scoreFunction(
    store: DatasetStore,
    settings: SiteSearchSettings,
): Promise<((x: number, z: number, cell: number, fi: number) => number) | null> {
    const cond = <K extends string>(kind: K) => settings.conditions.find((c) => c.kind === kind && c.enabled);
    switch (settings.sort) {
        case "anchors": {
            const a = settings.anchors;
            if (a.length === 0) return null;
            return (x, z) => {
                let best = Infinity;
                for (const p of a) best = Math.min(best, Math.hypot(x - p.x, z - p.z));
                return best;
            };
        }
        case "spawn":
            return (x, z) => Math.hypot(x, z);
        case "travel": {
            const field = await store.travelField("spawn", { x: 0, z: 0 }).catch(() => null);
            return field ? (x, z) => field.valueAt(x, z) : null;
        }
        case "rapids": {
            const set = store.points.rapids;
            if (!set) return null;
            const rc = cond("rapids") as Extract<SiteSearchSettings["conditions"][number], { kind: "rapids" }> | undefined;
            const radius = rc?.radius ?? 300;
            const minLik = rc?.minLikelihood ?? 0.5;
            const excl = rc?.excludeClaimed ?? true;
            if (rc?.mode === "reach") {
                const minY = rc.minElevation;
                const reach = await store.derive(rapidsReachKey(set, minLik, excl, minY), set.likelihood.length * 28, () =>
                    buildRapidsReach(set, minLik, excl, minY),
                );
                return (x, z) => -reach.index.countCovering(x, z, reach.radii, reach.maxR);
            }
            const index = store.pointIndex(
                `rapids:${set.key}:${minLik}:${excl}:index`,
                set.points,
                (i) => set.likelihood[i] >= minLik && !(excl && set.claimed[i] === 1),
            );
            return (x, z) => -index.countWithin(x, z, radius);
        }
        case "remote": {
            const set = store.points.playerClaims;
            if (!set) return null;
            const field = await store.derive(`claims:${set.key}:field`, 32 * 1024 * 1024, () => SeedField.fromRects(set.rects));
            return (x, z) => -Math.min(field.valueAt(x, z), 1e7);
        }
        case "flat": {
            if (!store.elevation) return null;
            const fine = store.elevFine;
            return (_x, _z, cell, fi) => {
                if (fine && fi >= 0) {
                    const fx = fi % FINE_N;
                    const fz = (fi - fx) / FINE_N;
                    let lo = 255;
                    let hi = 0;
                    for (let dz = -3; dz <= 3; dz++) {
                        const zz = fz + dz;
                        if (zz < 0 || zz >= FINE_N) continue;
                        for (let dx = -3; dx <= 3; dx++) {
                            const xx = fx + dx;
                            if (xx < 0 || xx >= FINE_N) continue;
                            const v = fine[zz * FINE_N + xx];
                            if (v < lo) lo = v;
                            if (v > hi) hi = v;
                        }
                    }
                    return hi - lo;
                }
                return store.elevMax![cell] - store.elevMin![cell];
            };
        }
        case "stability": {
            const ys = [...store.stability.keys()].sort((a, b) => a - b);
            if (ys.length === 0) return null;
            const sc = cond("stability") as Extract<SiteSearchSettings["conditions"][number], { kind: "stability" }> | undefined;
            return (_x, _z, cell, fi) => {
                const y = !sc || sc.at === "surface" ? surfaceY(store, cell, fi) : sc.at === "absolute" ? sc.y : surfaceY(store, cell, fi) - sc.depth;
                let best = ys[0];
                for (const s of ys) if (Math.abs(s - y) < Math.abs(best - y)) best = s;
                return -(store.stability.get(best)![cell] / 255) * STABILITY_MAX;
            };
        }
        default:
            return null;
    }
}

async function rankCandidates(
    store: DatasetStore,
    steps: SiteStep[],
    settings: SiteSearchSettings,
    active: Uint32Array,
    sub: Uint16Array,
    count: number,
    rt: Runtime,
): Promise<SiteCandidate[]> {
    if (count === 0) return [];
    const maxResults = Math.max(1, Math.min(100, settings.maxResults));
    const spacing2 = Math.max(0, settings.minSpacing) ** 2;

    // Connected regions (for region size + the "largest areas" ordering).
    const mask = new Uint8Array(GRID_CELLS);
    const bitsOf = new Map<number, number>();
    for (let k = 0; k < count; k++) {
        mask[active[k]] = 1;
        bitsOf.set(active[k], sub[k]);
    }
    await rt.checkpoint();
    const { labels, sizes } = connectedComponents(mask);
    await rt.checkpoint();
    const regionArea = (cell: number) => {
        const l = labels[cell];
        return l >= 0 ? sizes[l] * CELL_AREA_KM2 : 0;
    };

    const representativeBit = (cell: number) => {
        const bits = bitsOf.get(cell) ?? ALL_BITS;
        if (bits & (1 << 4)) return 4;
        for (let b = 0; b < 9; b++) if (bits & (1 << b)) return b;
        return 4;
    };

    const accepted: Array<{ x: number; z: number; cell: number; bit: number; score: number }> = [];
    const farEnough = (x: number, z: number) => {
        for (const a of accepted) {
            const dx = a.x - x;
            const dz = a.z - z;
            if (dx * dx + dz * dz < spacing2) return false;
        }
        return true;
    };

    const score = settings.sort === "area" ? null : await scoreFunction(store, settings);
    if (!score) {
        // Largest regions first; within a region, its deepest interior cell.
        const inside = distanceTransform(invert(mask));
        const bestCell = new Int32Array(sizes.length).fill(-1);
        for (let k = 0; k < count; k++) {
            const c = active[k];
            const l = labels[c];
            if (bestCell[l] < 0 || inside[c] > inside[bestCell[l]]) bestCell[l] = c;
        }
        const order = sizes.map((_, i) => i).sort((a, b) => sizes[b] - sizes[a]);
        for (const l of order) {
            if (accepted.length >= maxResults) break;
            const c = bestCell[l];
            const p = subPoint(c, representativeBit(c));
            if (!farEnough(p.x, p.z)) continue;
            accepted.push({ x: p.x, z: p.z, cell: c, bit: representativeBit(c), score: sizes[l] * CELL_AREA_KM2 });
        }
    } else {
        let totalBits = 0;
        for (let k = 0; k < count; k++) totalBits += popcount9(sub[k]);
        const perCell = totalBits > RANK_POINT_LIMIT;
        const pts: RankPoint[] = [];
        for (let k = 0; k < count; k++) {
            const c = active[k];
            if (perCell) {
                pts.push({ cell: c, bit: representativeBit(c) });
            } else {
                const bits = sub[k];
                for (let b = 0; b < 9; b++) if (bits & (1 << b)) pts.push({ cell: c, bit: b });
            }
        }
        const fineLoaded = store.elevFine != null;
        const scores = new Float64Array(pts.length);
        for (let k = 0; k < pts.length; k++) {
            const p = subPoint(pts[k].cell, pts[k].bit);
            scores[k] = score(p.x, p.z, pts[k].cell, fineLoaded ? p.fi : -1);
            if ((k & (CHUNK - 1)) === CHUNK - 1) await rt.checkpoint();
        }
        const order = new Uint32Array(pts.length);
        for (let k = 0; k < order.length; k++) order[k] = k;
        order.sort((a, b) => scores[a] - scores[b]);
        await rt.checkpoint();
        for (let k = 0; k < order.length && accepted.length < maxResults; k++) {
            const q = pts[order[k]];
            const p = subPoint(q.cell, q.bit);
            if (!farEnough(p.x, p.z)) continue;
            accepted.push({ x: p.x, z: p.z, cell: q.cell, bit: q.bit, score: scores[order[k]] });
        }
    }

    const fineLoaded = store.elevFine != null;
    return accepted.map((a, i) => {
        const p = subPoint(a.cell, a.bit);
        const fi = fineLoaded ? p.fi : -1;
        const metrics: SiteCandidateMetrics = describeGeneral(store, a.x, a.z, a.cell, fi);
        for (const s of steps) s.describe?.(a.x, a.z, a.cell, fi, metrics);
        return {
            rank: i + 1,
            x: Math.round(a.x),
            z: Math.round(a.z),
            score: a.score,
            regionKm2: regionArea(a.cell),
            metrics,
        };
    });
}

function invert(mask: Uint8Array): Uint8Array {
    const out = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) out[i] = mask[i] ? 0 : 1;
    return out;
}

function describeGeneral(store: DatasetStore, x: number, z: number, cell: number, fi: number): SiteCandidateMetrics {
    const m: SiteCandidateMetrics = { spawnDistance: Math.round(Math.hypot(x, z)) };
    if (store.elevation) m.elevation = surfaceY(store, cell, fi);
    const y = m.elevation;
    const temp = store.climate.get("tempavg");
    if (temp) m.temperature = Math.round(climateTemp(temp[cell], y) * 10) / 10;
    const rain = store.climate.get("rainfall");
    if (rain) m.rainfall = Math.round(climateRain(rain[cell], y) * 100) / 100;
    const geo = store.climate.get("geoactivity");
    if (geo) m.geoactivity = Math.round((geo[cell] / 65535) * 100) / 100;
    if (store.rock && store.rock.idx[cell] !== 255) m.rock = store.rock.codes[store.rock.idx[cell]];
    return m;
}

function climateTemp(raw: number, y: number | undefined): number {
    const v = raw / 200 - 100;
    return y == null ? v : adjustTemperatureForY(v, y);
}

function climateRain(raw: number, y: number | undefined): number {
    const v = raw / 65535;
    return y == null ? v : adjustRainfallNormForY(v, y);
}

// ---------------------------------------------------------------------------
// Mask encoding
// ---------------------------------------------------------------------------

export type MaskTile = NonNullable<SiteSearchResultData["masks"]>[number];

/**
 * Encode the match mask. Refined results are emitted as 33-block tiles
 * (only tiles that contain matches) so scattered matches keep full detail;
 * unrefined results use a single per-cell mask whose alpha encodes the
 * matching fraction.
 */
async function buildMask(
    active: Uint32Array,
    sub: Uint16Array,
    count: number,
    fine: boolean,
    rt: Runtime,
): Promise<MaskTile[]> {
    const [r, g, b] = MASK_RGB;
    const toBuffer = (png: Uint8Array) => png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer;

    if (!fine) {
        let i0 = GRID_N;
        let j0 = GRID_N;
        let i1 = -1;
        let j1 = -1;
        for (let k = 0; k < count; k++) {
            const c = active[k];
            const i = c % GRID_N;
            const j = (c - i) / GRID_N;
            if (i < i0) i0 = i;
            if (i > i1) i1 = i;
            if (j < j0) j0 = j;
            if (j > j1) j1 = j;
        }
        const w = i1 - i0 + 1;
        const h = j1 - j0 + 1;
        const rgba = new Uint8ClampedArray(w * h * 4);
        for (let k = 0; k < count; k++) {
            const c = active[k];
            const o = ((Math.floor(c / GRID_N) - j0) * w + (c % GRID_N) - i0) * 4;
            rgba[o] = r;
            rgba[o + 1] = g;
            rgba[o + 2] = b;
            rgba[o + 3] = Math.round(60 + (140 * popcount9(sub[k])) / 9);
        }
        return [{
            png: toBuffer(await encodePng(rgba, w, h)),
            originX: GRID_ORIGIN + i0 * GRID_CELL,
            originZ: GRID_ORIGIN + j0 * GRID_CELL,
            extentX: w * GRID_CELL,
            extentZ: h * GRID_CELL,
        }];
    }

    // Group survivors by tile.
    const tilesPerSide = Math.ceil(GRID_N / MASK_TILE_CELLS);
    const byTile = new Map<number, number[]>();
    for (let k = 0; k < count; k++) {
        const c = active[k];
        const i = c % GRID_N;
        const j = (c - i) / GRID_N;
        const t = Math.floor(j / MASK_TILE_CELLS) * tilesPerSide + Math.floor(i / MASK_TILE_CELLS);
        let list = byTile.get(t);
        if (!list) byTile.set(t, (list = []));
        list.push(k);
    }
    const tiles: MaskTile[] = [];
    for (const [t, ks] of byTile) {
        const ti = (t % tilesPerSide) * MASK_TILE_CELLS;
        const tj = Math.floor(t / tilesPerSide) * MASK_TILE_CELLS;
        const wCells = Math.min(MASK_TILE_CELLS, GRID_N - ti);
        const hCells = Math.min(MASK_TILE_CELLS, GRID_N - tj);
        const w = wCells * FINE_SUB;
        const h = hCells * FINE_SUB;
        const rgba = new Uint8ClampedArray(w * h * 4);
        for (const k of ks) {
            const c = active[k];
            const i = (c % GRID_N) - ti;
            const j = Math.floor(c / GRID_N) - tj;
            const bits = sub[k];
            for (let bit = 0; bit < 9; bit++) {
                if (!(bits & (1 << bit))) continue;
                const sx = bit % FINE_SUB;
                const sz = (bit - sx) / FINE_SUB;
                const o = ((j * FINE_SUB + sz) * w + i * FINE_SUB + sx) * 4;
                rgba[o] = r;
                rgba[o + 1] = g;
                rgba[o + 2] = b;
                rgba[o + 3] = 200;
            }
        }
        tiles.push({
            png: toBuffer(await encodePng(rgba, w, h)),
            originX: GRID_ORIGIN + ti * GRID_CELL,
            originZ: GRID_ORIGIN + tj * GRID_CELL,
            extentX: wCells * GRID_CELL,
            extentZ: hCells * GRID_CELL,
        });
        await rt.checkpoint();
    }
    return tiles;
}
export { CancelledError };
