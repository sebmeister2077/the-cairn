// Worker-side dataset store for the site search: fetches + decodes rasters
// onto the shared search grid, keeps the latest point datasets sent by the
// main thread, and memoises derived structures (indexes, seed fields,
// filters) across runs so tweaking a condition and re-running is cheap.

import type { ClimateLayerKind } from "@/lib/climate/types";
import { decodePngSamples, type DecodedSamples } from "@/lib/tops-map-view/png";
import { buildTLGraph, isWithinSpawnClaim, travelSecondsFromPoint, type TLGraph } from "@/lib/routing/tl-routing";
import type { WorldLineSegment } from "@/components/tops-map-viewer/MapViewer";
import {
    FINE_N,
    FINE_SUB,
    GRID_CELL,
    GRID_CELLS,
    GRID_N,
    GRID_ORIGIN,
    WATER_BELOW_Y,
    WORLD_CENTER_OFFSET,
    type DownloadTiming,
    type RasterGeoref,
    type SitePointSets,
    type SiteSearchManifest,
} from "./types";
import { distanceTransform, PointIndex, RectIndex, SeedField } from "./spatial";

export class CancelledError extends Error {
    constructor() {
        super("cancelled");
    }
}

function abortPromise(signal: AbortSignal): Promise<never> {
    return new Promise((_, reject) => {
        if (signal.aborted) reject(new CancelledError());
        else signal.addEventListener("abort", () => reject(new CancelledError()), { once: true });
    });
}

export interface LoadContext {
    signal: AbortSignal;
    downloads: DownloadTiming[];
    /** Cooperative yield (+ cancellation check) for long synchronous builds. */
    tick?: () => Promise<void>;
}

export type RasterDatasetId = string;

interface DerivedEntry {
    value: unknown;
    bytes: number;
    usedAt: number;
}

/** Derived structures kept across runs; evicted least-recently-used beyond this. */
const DERIVED_BUDGET_BYTES = 420 * 1024 * 1024;

function sameGeoref(w: RasterGeoref, n: number, bpp: number): boolean {
    return (
        w.widthPx === n &&
        w.heightPx === n &&
        Math.abs(w.blocksPerPixelX - bpp) < 1e-6 &&
        Math.abs(w.blocksPerPixelZ - bpp) < 1e-6 &&
        w.originBlockX - WORLD_CENTER_OFFSET === GRID_ORIGIN &&
        w.originBlockZ - WORLD_CENTER_OFFSET === GRID_ORIGIN
    );
}

/**
 * Nearest-neighbour resample of a decoded raster onto the search grid.
 * `read(pixelIndex)` returns the value at a raster pixel.
 */
function resampleToGrid<T extends Uint8Array | Uint16Array>(
    img: DecodedSamples,
    world: RasterGeoref,
    out: T,
    read: (pixel: number) => number,
    fallback = 0,
): T {
    if (sameGeoref(world, GRID_N, GRID_CELL) && img.width === GRID_N && img.height === GRID_N) {
        for (let c = 0; c < GRID_CELLS; c++) out[c] = read(c);
        return out;
    }
    for (let j = 0; j < GRID_N; j++) {
        const absZ = GRID_ORIGIN + (j + 0.5) * GRID_CELL + WORLD_CENTER_OFFSET;
        const pz = Math.floor((absZ - world.originBlockZ) / world.blocksPerPixelZ);
        for (let i = 0; i < GRID_N; i++) {
            const absX = GRID_ORIGIN + (i + 0.5) * GRID_CELL + WORLD_CENTER_OFFSET;
            const px = Math.floor((absX - world.originBlockX) / world.blocksPerPixelX);
            out[j * GRID_N + i] =
                px < 0 || pz < 0 || px >= img.width || pz >= img.height ? fallback : read(pz * img.width + px);
        }
    }
    return out;
}

export interface OceansData {
    rects: Float64Array;
    index: RectIndex;
    /** 0 = no ocean, 1 = partially covered, 2 = fully inside an ocean body. */
    cover: Uint8Array;
}

export interface RockData {
    /** Legend index per grid cell (255 = unknown colour). */
    idx: Uint8Array;
    codes: string[];
}

export interface VegetationData {
    /** Mean trees per chunk × 4 per grid cell (raster R). */
    trees4: Uint8Array;
    /** Dominant wood index + 1 per grid cell (0 = no trees; raster G). */
    wood: Uint8Array;
    /** Wood codes, index = G − 1. */
    woods: string[];
}

export class DatasetStore {
    points: SitePointSets = {};

    elevation: Uint8Array | null = null;
    /** Surface Y per fine sub-cell (FINE_N²). */
    elevFine: Uint8Array | null = null;
    /** Per-cell min/max of the fine sub-cells (falls back to `elevation`). */
    elevMin: Uint8Array | null = null;
    elevMax: Uint8Array | null = null;
    readonly climate = new Map<ClimateLayerKind, Uint16Array>();
    rock: RockData | null = null;
    /** Min stability byte (value / 1.5 × 255) per cell, per Y slice. */
    readonly stability = new Map<number, Uint8Array>();
    oceans: OceansData | null = null;
    vegetation: VegetationData | null = null;

    private readonly pending = new Map<string, Promise<void>>();
    private readonly derived = new Map<string, DerivedEntry>();
    private derivedBytes = 0;

    has(id: RasterDatasetId): boolean {
        if (id === "elevation") return this.elevation != null;
        if (id === "elevationFine") return this.elevFine != null;
        if (id === "rock") return this.rock != null;
        if (id === "oceans") return this.oceans != null;
        if (id === "vegetation") return this.vegetation != null;
        if (id.startsWith("climate:")) return this.climate.has(id.slice(8) as ClimateLayerKind);
        if (id.startsWith("stability:")) return this.stability.has(Number(id.slice(10)));
        return false;
    }

    /** Approximate download size of a raster dataset, for estimates. */
    bytesOf(id: RasterDatasetId, manifest: SiteSearchManifest): number {
        if (id === "elevation") return manifest.elevation?.approxBytes ?? 0;
        if (id === "elevationFine") return manifest.elevationFine?.approxBytes ?? 0;
        if (id === "rock") return manifest.rock?.approxBytes ?? 0;
        if (id === "oceans") return manifest.oceans?.approxBytes ?? 0;
        if (id === "vegetation") return manifest.vegetation?.approxBytes ?? 0;
        if (id.startsWith("climate:")) return manifest.climate[id.slice(8) as ClimateLayerKind]?.approxBytes ?? 0;
        if (id.startsWith("stability:")) {
            const y = Number(id.slice(10));
            return manifest.stability.find((s) => s.y === y)?.approxBytes ?? 0;
        }
        return 0;
    }

    available(id: RasterDatasetId, manifest: SiteSearchManifest): boolean {
        if (id === "elevation") return manifest.elevation != null;
        if (id === "elevationFine") return manifest.elevationFine != null;
        if (id === "rock") return manifest.rock != null;
        if (id === "oceans") return manifest.oceans != null;
        if (id === "vegetation") return manifest.vegetation != null;
        if (id.startsWith("climate:")) return manifest.climate[id.slice(8) as ClimateLayerKind] != null;
        if (id.startsWith("stability:")) return manifest.stability.some((s) => s.y === Number(id.slice(10)));
        return false;
    }

    async ensure(id: RasterDatasetId, manifest: SiteSearchManifest, ctx: LoadContext): Promise<void> {
        if (this.has(id)) return;
        let p = this.pending.get(id);
        if (!p) {
            p = this.load(id, manifest, ctx).finally(() => this.pending.delete(id));
            this.pending.set(id, p);
        }
        // A load may be shared with a background prefetch that has its own
        // signal; race it against ours so cancelling never waits on it.
        await Promise.race([p, abortPromise(ctx.signal)]);
    }

    private async fetchDecode(id: string, url: string, ctx: LoadContext): Promise<DecodedSamples> {
        const t0 = performance.now();
        const res = await fetch(url, { signal: ctx.signal });
        if (!res.ok) throw new Error(`Failed to fetch ${id} (${res.status})`);
        const buf = await res.arrayBuffer();
        const t1 = performance.now();
        const img = await decodePngSamples(buf);
        ctx.downloads.push({ id, bytes: buf.byteLength, ms: t1 - t0, decodeMs: performance.now() - t1 });
        return img;
    }

    private async load(id: RasterDatasetId, manifest: SiteSearchManifest, ctx: LoadContext): Promise<void> {
        if (id === "elevation") {
            const src = manifest.elevation;
            if (!src) throw new Error("Elevation data unavailable");
            const img = await this.fetchDecode(id, src.url, ctx);
            const ch = img.channels;
            this.elevation = resampleToGrid(img, src.world, new Uint8Array(GRID_CELLS), (p) => img.samples[p * ch]);
            if (!this.elevFine) {
                this.elevMin = this.elevation;
                this.elevMax = this.elevation;
            }
            return;
        }
        if (id === "elevationFine") {
            const src = manifest.elevationFine;
            if (!src) throw new Error("Fine elevation data unavailable");
            const img = await this.fetchDecode(id, src.url, ctx);
            if (!sameGeoref(src.world, FINE_N, GRID_CELL / FINE_SUB) || img.width !== FINE_N) {
                throw new Error("Fine elevation raster does not match the search grid");
            }
            const ch = img.channels;
            const fine = new Uint8Array(FINE_N * FINE_N);
            for (let p = 0; p < fine.length; p++) fine[p] = img.samples[p * ch];
            const mn = new Uint8Array(GRID_CELLS);
            const mx = new Uint8Array(GRID_CELLS);
            for (let j = 0; j < GRID_N; j++) {
                for (let i = 0; i < GRID_N; i++) {
                    let lo = 255;
                    let hi = 0;
                    for (let sz = 0; sz < FINE_SUB; sz++) {
                        const row = (j * FINE_SUB + sz) * FINE_N + i * FINE_SUB;
                        for (let sx = 0; sx < FINE_SUB; sx++) {
                            const v = fine[row + sx];
                            if (v < lo) lo = v;
                            if (v > hi) hi = v;
                        }
                    }
                    mn[j * GRID_N + i] = lo;
                    mx[j * GRID_N + i] = hi;
                }
            }
            this.elevFine = fine;
            this.elevMin = mn;
            this.elevMax = mx;
            return;
        }
        if (id.startsWith("climate:")) {
            const kind = id.slice(8) as ClimateLayerKind;
            const src = manifest.climate[kind];
            if (!src) throw new Error(`Climate layer ${kind} unavailable`);
            const img = await this.fetchDecode(id, src.url, ctx);
            const ch = img.channels;
            const s = img.samples;
            this.climate.set(
                kind,
                resampleToGrid(img, src.world, new Uint16Array(GRID_CELLS), (p) => s[p * ch] * 256 + s[p * ch + 1]),
            );
            return;
        }
        if (id === "rock") {
            const src = manifest.rock;
            if (!src) throw new Error("Rock strata data unavailable");
            const img = await this.fetchDecode(id, src.url, ctx);
            const lut = new Map<number, number>();
            src.legend.forEach((e, i) => {
                const hex = parseInt(e.hexcolor.replace("#", ""), 16);
                if (!lut.has(hex)) lut.set(hex, i);
            });
            const s = img.samples;
            const ch = img.channels;
            const pal = img.palette;
            const readRgb =
                img.colorType === 3 && pal
                    ? (p: number) => {
                        const k = s[p] * 3;
                        return (pal[k] << 16) | (pal[k + 1] << 8) | pal[k + 2];
                    }
                    : (p: number) => (s[p * ch] << 16) | (s[p * ch + 1] << 8) | s[p * ch + 2];
            const idx = resampleToGrid(img, src.world, new Uint8Array(GRID_CELLS), (p) => lut.get(readRgb(p)) ?? 255, 255);
            this.rock = { idx, codes: src.legend.map((e) => e.code) };
            return;
        }
        if (id.startsWith("stability:")) {
            const y = Number(id.slice(10));
            const src = manifest.stability.find((s) => s.y === y);
            if (!src) throw new Error(`Stability slice Y=${y} unavailable`);
            const img = await this.fetchDecode(id, src.url, ctx);
            const ch = img.channels;
            this.stability.set(y, resampleToGrid(img, src.world, new Uint8Array(GRID_CELLS), (p) => img.samples[p * ch]));
            return;
        }
        if (id === "vegetation") {
            const src = manifest.vegetation;
            if (!src) throw new Error("Vegetation data unavailable");
            const img = await this.fetchDecode(id, src.url, ctx);
            const ch = img.channels;
            const s = img.samples;
            this.vegetation = {
                trees4: resampleToGrid(img, src.world, new Uint8Array(GRID_CELLS), (p) => s[p * ch]),
                wood: resampleToGrid(img, src.world, new Uint8Array(GRID_CELLS), (p) => s[p * ch + 1]),
                woods: src.woods,
            };
            return;
        }
        if (id === "oceans") {
            const src = manifest.oceans;
            if (!src) throw new Error("Ocean data unavailable");
            const t0 = performance.now();
            const res = await fetch(src.url, { signal: ctx.signal });
            if (!res.ok) throw new Error(`Failed to fetch oceans (${res.status})`);
            const text = await res.text();
            const t1 = performance.now();
            const json = JSON.parse(text) as { bodies?: Array<{ minX: number; minZ: number; maxX: number; maxZ: number }> };
            const bodies = json.bodies ?? [];
            const rects = new Float64Array(bodies.length * 4);
            bodies.forEach((b, i) => {
                rects[i * 4] = b.minX - WORLD_CENTER_OFFSET;
                rects[i * 4 + 1] = b.minZ - WORLD_CENTER_OFFSET;
                rects[i * 4 + 2] = b.maxX - WORLD_CENTER_OFFSET;
                rects[i * 4 + 3] = b.maxZ - WORLD_CENTER_OFFSET;
            });
            const cover = new Uint8Array(GRID_CELLS);
            for (let r = 0; r < bodies.length; r++) {
                const [x0, z0, x1, z1] = [rects[r * 4], rects[r * 4 + 1], rects[r * 4 + 2], rects[r * 4 + 3]];
                const i0 = Math.max(0, Math.floor((x0 - GRID_ORIGIN) / GRID_CELL));
                const j0 = Math.max(0, Math.floor((z0 - GRID_ORIGIN) / GRID_CELL));
                const i1 = Math.min(GRID_N - 1, Math.floor((x1 - GRID_ORIGIN) / GRID_CELL));
                const j1 = Math.min(GRID_N - 1, Math.floor((z1 - GRID_ORIGIN) / GRID_CELL));
                for (let j = j0; j <= j1; j++) {
                    const cz0 = GRID_ORIGIN + j * GRID_CELL;
                    const zFull = cz0 >= z0 && cz0 + GRID_CELL <= z1;
                    for (let i = i0; i <= i1; i++) {
                        const cx0 = GRID_ORIGIN + i * GRID_CELL;
                        const full = zFull && cx0 >= x0 && cx0 + GRID_CELL <= x1;
                        const c = j * GRID_N + i;
                        if (full) cover[c] = 2;
                        else if (cover[c] === 0) cover[c] = 1;
                    }
                }
            }
            this.oceans = { rects, index: new RectIndex(rects), cover };
            ctx.downloads.push({ id, bytes: text.length, ms: t1 - t0, decodeMs: performance.now() - t1 });
            return;
        }
        throw new Error(`Unknown dataset ${id}`);
    }

    // -----------------------------------------------------------------------
    // Derived structures
    // -----------------------------------------------------------------------

    hasDerived(key: string): boolean {
        return this.derived.has(key);
    }

    getDerived<T>(key: string): T | undefined {
        const e = this.derived.get(key);
        if (!e) return undefined;
        e.usedAt = performance.now();
        return e.value as T;
    }

    async derive<T>(key: string, bytes: number, build: () => T | Promise<T>): Promise<T> {
        const hit = this.getDerived<T>(key);
        if (hit !== undefined) return hit;
        const value = await build();
        this.derived.set(key, { value, bytes, usedAt: performance.now() });
        this.derivedBytes += bytes;
        this.evict(key);
        return value;
    }

    private evict(keep: string): void {
        while (this.derivedBytes > DERIVED_BUDGET_BYTES && this.derived.size > 1) {
            let oldestKey: string | null = null;
            let oldest = Infinity;
            for (const [k, e] of this.derived) {
                if (k !== keep && e.usedAt < oldest) {
                    oldest = e.usedAt;
                    oldestKey = k;
                }
            }
            if (!oldestKey) break;
            this.derivedBytes -= this.derived.get(oldestKey)!.bytes;
            this.derived.delete(oldestKey);
        }
    }

    /** Drop derived structures built from a point set whose key changed. */
    invalidatePointSet(prefix: string): void {
        for (const [k, e] of this.derived) {
            if (k.startsWith(prefix)) {
                this.derivedBytes -= e.bytes;
                this.derived.delete(k);
            }
        }
    }

    // ---- point-set derived helpers (keys embed the dataset key) -----------

    claimRects(): RectIndex | null {
        const set = this.points.playerClaims;
        if (!set) return null;
        const key = `claims:${set.key}:rects`;
        let idx = this.getDerived<RectIndex>(key);
        if (!idx) {
            idx = new RectIndex(set.rects);
            this.derived.set(key, { value: idx, bytes: set.rects.byteLength * 3, usedAt: performance.now() });
            this.derivedBytes += set.rects.byteLength * 3;
        }
        return idx;
    }

    claimCenters(): Float64Array | null {
        const set = this.points.playerClaims;
        if (!set) return null;
        const key = `claims:${set.key}:centers`;
        let pts = this.getDerived<Float64Array>(key);
        if (!pts) {
            const n = set.rects.length >> 2;
            pts = new Float64Array(n * 2);
            for (let i = 0; i < n; i++) {
                pts[i * 2] = (set.rects[i * 4] + set.rects[i * 4 + 2]) / 2;
                pts[i * 2 + 1] = (set.rects[i * 4 + 1] + set.rects[i * 4 + 3]) / 2;
            }
            this.derived.set(key, { value: pts, bytes: pts.byteLength, usedAt: performance.now() });
            this.derivedBytes += pts.byteLength;
        }
        return pts;
    }

    pointIndex(key: string, coords: Float64Array, keep?: (i: number) => boolean): PointIndex {
        let idx = this.getDerived<PointIndex>(key);
        if (!idx) {
            idx = new PointIndex(coords, keep);
            const bytes = idx.size * 20 + 4 * 1024 * 1024;
            this.derived.set(key, { value: idx, bytes, usedAt: performance.now() });
            this.derivedBytes += bytes;
            this.evict(key);
        }
        return idx;
    }

    tlGraph(): TLGraph | null {
        const set = this.points.tl;
        if (!set) return null;
        const key = `tl:${set.key}:${set.walkSpeed}:${set.tlPenaltySeconds}:${set.kNeighbors}:graph`;
        let g = this.getDerived<TLGraph>(key);
        if (!g) {
            const n = set.segments.length >> 2;
            const segs: WorldLineSegment[] = new Array(n);
            for (let i = 0; i < n; i++) {
                segs[i] = {
                    x1: set.segments[i * 4],
                    z1: set.segments[i * 4 + 1],
                    x2: set.segments[i * 4 + 2],
                    z2: set.segments[i * 4 + 3],
                };
            }
            g = buildTLGraph(segs, {
                walkSpeed: set.walkSpeed,
                tlPenaltySeconds: set.tlPenaltySeconds,
                kNeighbors: set.kNeighbors,
            });
            const bytes = g.baseEdgeCount * 32 + g.numNodes * 64;
            this.derived.set(key, { value: g, bytes, usedAt: performance.now() });
            this.derivedBytes += bytes;
        }
        return g;
    }

    /** Travel-seconds field from `source` (walk + TLs) over the grid. */
    async travelField(
        sourceKey: string,
        source: { x: number; z: number },
        tick?: () => Promise<void>,
    ): Promise<SeedField | null> {
        const set = this.points.tl;
        const graph = this.tlGraph();
        if (!set || !graph) return null;
        const key = `tl:${set.key}:${set.walkSpeed}:${set.tlPenaltySeconds}:${set.kNeighbors}:travel:${sourceKey}`;
        return this.derive(key, 32 * 1024 * 1024, () => {
            const dist = travelSecondsFromPoint(graph, source);
            const coords: number[] = [source.x, source.z];
            const weights: number[] = [0];
            for (let n = 0; n < graph.numNodes; n++) {
                const d = dist[n];
                // Spawn-claim endpoints are dead ends for walking (no tunnels), so
                // they never seed walking time onward.
                if (!Number.isFinite(d) || isWithinSpawnClaim(graph.xs[n], graph.zs[n])) continue;
                coords.push(graph.xs[n], graph.zs[n]);
                weights.push(d);
            }
            return SeedField.fromPoints(new Float64Array(coords), new Float64Array(weights), set.walkSpeed, tick);
        });
    }

    /** Distance (blocks) from each cell centre to the nearest sea cell. */
    async coastDistance(): Promise<Float32Array> {
        const elev = this.elevation;
        if (!elev) throw new Error("Elevation not loaded");
        return this.derive("coast", GRID_CELLS * 4, () => {
            const water = new Uint8Array(GRID_CELLS);
            for (let c = 0; c < GRID_CELLS; c++) water[c] = elev[c] < WATER_BELOW_Y ? 1 : 0;
            const d = distanceTransform(water);
            for (let c = 0; c < GRID_CELLS; c++) d[c] *= GRID_CELL;
            return d;
        });
    }
}
