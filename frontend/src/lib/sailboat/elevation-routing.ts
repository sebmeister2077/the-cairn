// Sailboat route planner — elevation ("terrain") engine.
//
// Instead of streaming per-block WebCartographer tiles, this engine runs A*
// over the world-generation height map (Rapids Exporter `h8` rasters, one
// greyscale byte = Y of the highest solid block per cell). A cell is water
// when its terrain sits below the water surface; land is still traversable,
// priced by how much you'd have to dig:
//
//   water        1                              per block
//   open canal   1 + digCost × (heightAboveWater + 1)
//   tunnel       1 + digCost × (tunnelHeight + 1)   (only when land > tunnelHeight)
//
// so the cheapest route naturally crosses land at its lowest point, and with
// tunnels enabled it bores through high ground instead of cutting a deep
// trench. The whole raster is in memory, so one search takes well under a
// second instead of loading hundreds of map tiles.
//
// Limits (surfaced in the UI): the height map is GenTerra-only — no lakes,
// caves, structures, or anything players dug/built — and coarse (33–100
// blocks per cell), so canal/tunnel suggestions are approximate.

import { WORLD_CENTER_OFFSET } from "@/lib/site-search/types";
import { WC_MAX_ZOOM } from "@/lib/tops-map-view/wc-tiles";
import {
    MinHeap,
    NEIGHBORS,
    makeTlAwareHeuristic,
    type SailboatPoint,
    type SailboatRouteResult,
    type SailboatTL,
    type SailboatWaypoint,
} from "./sailboat-routing";

/** Georef of a height raster (subset of `ElevationWorld`). */
export interface ElevationGeoref {
    /** Absolute (uncentred) block coords of the raster's top-left corner. */
    originBlockX: number;
    originBlockZ: number;
    blocksPerPixelX: number;
    blocksPerPixelZ: number;
    widthPx: number;
    heightPx: number;
    seaLevel: number;
}

/** A decoded height raster ready for routing. */
export interface ElevationGrid {
    /** Row-major terrain heights, `width * height` bytes. */
    heights: Uint8Array;
    width: number;
    height: number;
    /** Centred (TOPS) world coords of cell (0,0)'s top-left corner. */
    originX: number;
    originZ: number;
    blocksPerPixel: number;
    /** Y of the water surface (`seaLevel - 1`); a column is water when its
     *  terrain height is below it. */
    waterSurface: number;
}

export interface ElevationRouteOptions {
    /** Block-equivalents of extra sailing worth avoiding one dug block. */
    digCost: number;
    /** Suggest sea-level tunnels through land higher than `tunnelHeight`. */
    tunnels: boolean;
    /** Blocks above the water surface where a tunnel beats an open canal. */
    tunnelHeight: number;
    /** Extra cost (in blocks) for taking a boat-friendly TL. */
    tlHopCost: number;
    /** Max cells in the search window (bounds memory: ~13 bytes/cell). */
    maxCells: number;
}

export const DEFAULT_ELEVATION_OPTIONS: ElevationRouteOptions = {
    digCost: 2,
    tunnels: true,
    tunnelHeight: 12,
    tlHopCost: 20,
    maxCells: 4_000_000,
};

/** Blocks dug per block of tunnel: 1 water layer + 2 headroom. */
const TUNNEL_SECTION = 3;
/** Cells of padding kept around the start/dest bounding box (detours). */
const MIN_MARGIN_BLOCKS = 3000;
const MARGIN_FRACTION = 0.35;

export interface ElevationWindow {
    x0: number;
    z0: number;
    w: number;
    h: number;
}

function toCell(
    geo: Pick<ElevationGeoref, "originBlockX" | "originBlockZ" | "blocksPerPixelX" | "blocksPerPixelZ">,
    p: SailboatPoint,
): { px: number; pz: number } {
    return {
        px: Math.floor((p.x + WORLD_CENTER_OFFSET - geo.originBlockX) / geo.blocksPerPixelX),
        pz: Math.floor((p.z + WORLD_CENTER_OFFSET - geo.originBlockZ) / geo.blocksPerPixelZ),
    };
}

/** True when a world point lies on the height raster. */
export function isInsideElevation(geo: ElevationGeoref, p: SailboatPoint): boolean {
    const { px, pz } = toCell(geo, p);
    return px >= 0 && pz >= 0 && px < geo.widthPx && pz < geo.heightPx;
}

/**
 * Search window for a start/dest pair: their bounding box padded for detours
 * and clipped to the raster. `fullGrid` returns the whole raster (used for
 * the coarse map, which is small enough and lets every boat-TL take part).
 */
export function elevationSearchWindow(
    geo: ElevationGeoref,
    start: SailboatPoint,
    dest: SailboatPoint,
    fullGrid = false,
): ElevationWindow {
    if (fullGrid) return { x0: 0, z0: 0, w: geo.widthPx, h: geo.heightPx };
    const a = toCell(geo, start);
    const b = toCell(geo, dest);
    const span = Math.max(Math.abs(a.px - b.px), Math.abs(a.pz - b.pz));
    const margin = Math.ceil(
        Math.max(MIN_MARGIN_BLOCKS / geo.blocksPerPixelX, span * MARGIN_FRACTION),
    );
    const x0 = Math.max(0, Math.min(a.px, b.px) - margin);
    const z0 = Math.max(0, Math.min(a.pz, b.pz) - margin);
    const x1 = Math.min(geo.widthPx - 1, Math.max(a.px, b.px) + margin);
    const z1 = Math.min(geo.heightPx - 1, Math.max(a.pz, b.pz) + margin);
    return { x0, z0, w: Math.max(1, x1 - x0 + 1), h: Math.max(1, z1 - z0 + 1) };
}

export interface ElevationProgress {
    visited: number;
    fraction: number;
}

type CellClass = 0 | 1 | 2; // water | canal | tunnel

/**
 * Find a sailboat route over the height map. Synchronous (the whole raster is
 * in memory); call it from a worker. Always resolves — land is traversable —
 * unless an endpoint lies off the raster.
 */
export function findElevationRoute(
    start: SailboatPoint,
    dest: SailboatPoint,
    boatTLs: SailboatTL[],
    grid: ElevationGrid,
    window: ElevationWindow,
    options: ElevationRouteOptions = DEFAULT_ELEVATION_OPTIONS,
    onProgress?: (p: ElevationProgress) => void,
): SailboatRouteResult {
    const bpp = grid.blocksPerPixel;
    const { x0, z0, w: W, h: H } = window;
    const geo = {
        originBlockX: grid.originX + WORLD_CENTER_OFFSET,
        originBlockZ: grid.originZ + WORLD_CENTER_OFFSET,
        blocksPerPixelX: bpp,
        blocksPerPixelZ: bpp,
    };
    const toLocal = (p: SailboatPoint): number => {
        const { px, pz } = toCell(geo, p);
        const lx = px - x0;
        const lz = pz - z0;
        if (lx < 0 || lz < 0 || lx >= W || lz >= H) return -1;
        return lz * W + lx;
    };

    const failure = (reason: "no_data_at_start" | "no_data_at_dest"): SailboatRouteResult => ({
        found: false,
        reason,
        waypoints: [],
        waterBlocks: 0,
        terrainBlocks: 0,
        tlHops: 0,
        tilesLoaded: 0,
        zoom: WC_MAX_ZOOM,
        engine: "elevation",
        resolutionBlocks: bpp,
    });

    const startIdx = toLocal(start);
    const destIdx = toLocal(dest);
    if (startIdx < 0) return failure("no_data_at_start");
    if (destIdx < 0) return failure("no_data_at_dest");

    // Per-height step multiplier + class lookup (heights are 0..255).
    const digCost = Math.max(0, options.digCost);
    const tunnelHeight = Math.max(0, options.tunnelHeight);
    const costOf = new Float64Array(256);
    const classOf = new Uint8Array(256);
    for (let y = 0; y < 256; y++) {
        if (y < grid.waterSurface) {
            costOf[y] = 1;
            classOf[y] = 0;
            continue;
        }
        const above = y - grid.waterSurface;
        if (options.tunnels && above > tunnelHeight) {
            costOf[y] = 1 + digCost * (tunnelHeight + 1);
            classOf[y] = 2;
        } else {
            costOf[y] = 1 + digCost * (above + 1);
            classOf[y] = 1;
        }
    }

    const gw = grid.width;
    const heights = grid.heights;
    const heightAt = (idx: number): number => {
        const lz = (idx / W) | 0;
        const lx = idx - lz * W;
        return heights[(lz + z0) * gw + lx + x0];
    };

    // Boat-TL portals whose both ends lie inside the window.
    const portals = new Map<number, number[]>();
    const epX: number[] = [];
    const epZ: number[] = [];
    for (const tl of boatTLs) {
        const a = toLocal(tl.a);
        const b = toLocal(tl.b);
        if (a < 0 || b < 0 || a === b) continue;
        (portals.get(a) ?? portals.set(a, []).get(a)!).push(b);
        (portals.get(b) ?? portals.set(b, []).get(b)!).push(a);
        epX.push(a % W, b % W);
        epZ.push((a / W) | 0, (b / W) | 0);
    }

    const tlHopCost = Math.max(0, options.tlHopCost);
    const dX = destIdx % W;
    const dZ = (destIdx / W) | 0;
    const h = makeTlAwareHeuristic(epX, epZ, tlHopCost, dX, dZ, bpp);

    const n = W * H;
    const g = new Float64Array(n).fill(Infinity);
    const prev = new Int32Array(n).fill(-1);
    const viaTL = new Uint8Array(n);
    const closed = new Uint8Array(n);
    const heap = new MinHeap();

    const sX = startIdx % W;
    const sZ = (startIdx / W) | 0;
    const D = h(sX, sZ);
    let minH = D;
    g[startIdx] = 0;
    heap.push(D, startIdx);
    let visited = 0;

    while (heap.size > 0) {
        const u = heap.pop()!.node;
        if (closed[u]) continue;
        closed[u] = 1;
        if (u === destIdx) break;
        visited++;
        const ux = u % W;
        const uz = (u / W) | 0;
        if (onProgress) {
            const hu = h(ux, uz);
            if (hu < minH) minH = hu;
            if ((visited & 0xffff) === 0) {
                const f = D > 0 ? 1 - minH / D : 0.99;
                onProgress({ visited, fraction: Math.max(0, Math.min(0.99, f)) });
            }
        }
        const gu = g[u];
        for (let i = 0; i < 8; i++) {
            const nx = ux + NEIGHBORS[i][0];
            const nz = uz + NEIGHBORS[i][1];
            if (nx < 0 || nz < 0 || nx >= W || nz >= H) continue;
            const v = nz * W + nx;
            if (closed[v]) continue;
            const nd = gu + NEIGHBORS[i][2] * bpp * costOf[heightAt(v)];
            if (nd < g[v]) {
                g[v] = nd;
                prev[v] = u;
                viaTL[v] = 0;
                heap.push(nd + h(nx, nz), v);
            }
        }
        const outs = portals.get(u);
        if (outs) {
            for (const v of outs) {
                if (closed[v]) continue;
                const nd = gu + tlHopCost;
                if (nd < g[v]) {
                    g[v] = nd;
                    prev[v] = u;
                    viaTL[v] = 1;
                    heap.push(nd + h(v % W, (v / W) | 0), v);
                }
            }
        }
    }

    // Land is always traversable, so the destination is always reached.
    const chain: number[] = [];
    for (let cur = destIdx; cur !== -1; cur = cur === startIdx ? -1 : prev[cur]) {
        chain.push(cur);
    }
    chain.reverse();

    return buildElevationResult(chain, viaTL, heightAt, classOf, grid, window, start, dest);
}

/** Classify, measure, smooth, and convert the cell chain into waypoints. */
function buildElevationResult(
    chain: number[],
    viaTL: Uint8Array,
    heightAt: (idx: number) => number,
    classOf: Uint8Array,
    grid: ElevationGrid,
    window: ElevationWindow,
    start: SailboatPoint,
    dest: SailboatPoint,
): SailboatRouteResult {
    const W = window.w;
    const bpp = grid.blocksPerPixel;
    type Seg = "water" | "canal" | "tunnel" | "tl";
    const seg: Seg[] = new Array(chain.length);
    let waterBlocks = 0;
    let canalBlocks = 0;
    let tunnelBlocks = 0;
    let digVolume = 0;
    let maxCutHeight = 0;
    let tlHops = 0;

    for (let i = 1; i < chain.length; i++) {
        const v = chain[i];
        if (viaTL[v]) {
            seg[i] = "tl";
            tlHops++;
            continue;
        }
        const u = chain[i - 1];
        const len = Math.hypot((v % W) - (u % W), ((v / W) | 0) - ((u / W) | 0)) * bpp;
        const y = heightAt(v);
        const cls = classOf[y] as CellClass;
        if (cls === 0) {
            seg[i] = "water";
            waterBlocks += len;
        } else if (cls === 1) {
            seg[i] = "canal";
            const above = y - grid.waterSurface;
            canalBlocks += len;
            digVolume += len * (above + 1);
            if (above > maxCutHeight) maxCutHeight = above;
        } else {
            seg[i] = "tunnel";
            tunnelBlocks += len;
            digVolume += len * TUNNEL_SECTION;
        }
    }

    // A straight water leg is "clear" when every cell on the line is water.
    const isWaterCell = (idx: number) => classOf[heightAt(idx)] === 0;
    const clearWaterLine = (a: number, b: number): boolean => {
        let x = a % W;
        let z = (a / W) | 0;
        const x1 = b % W;
        const z1 = (b / W) | 0;
        const dx = Math.abs(x1 - x);
        const dz = -Math.abs(z1 - z);
        const sx = x < x1 ? 1 : -1;
        const sz = z < z1 ? 1 : -1;
        let err = dx + dz;
        for (;;) {
            if (!isWaterCell(z * W + x)) return false;
            if (x === x1 && z === z1) return true;
            const e2 = 2 * err;
            if (e2 >= dz) {
                err += dz;
                x += sx;
            }
            if (e2 <= dx) {
                err += dx;
                z += sz;
            }
        }
    };

    // String-pull water runs (drops grid staircases on open water) and keep
    // every class boundary / TL hop as a hard waypoint.
    const kept: Array<{ idx: number; seg?: Seg }> = [{ idx: chain[0] }];
    const MAX_PULL = 1024;
    let i = 0;
    while (i < chain.length - 1) {
        const s = seg[i + 1];
        let j = i + 1;
        if (s === "water") {
            while (
                j + 1 < chain.length &&
                seg[j + 1] === "water" &&
                j + 1 - i <= MAX_PULL &&
                clearWaterLine(chain[i], chain[j + 1])
            ) {
                j++;
            }
        } else if (s === "canal" || s === "tunnel") {
            // Collapse collinear steps within a dig run.
            const ddx = (chain[j] % W) - (chain[i] % W);
            const ddz = ((chain[j] / W) | 0) - ((chain[i] / W) | 0);
            while (
                j + 1 < chain.length &&
                seg[j + 1] === s &&
                (chain[j + 1] % W) - (chain[j] % W) === ddx &&
                ((chain[j + 1] / W) | 0) - ((chain[j] / W) | 0) === ddz
            ) {
                j++;
            }
        }
        kept.push({ idx: chain[j], seg: s });
        i = j;
    }

    const toWorld = (idx: number) => ({
        x: grid.originX + (window.x0 + (idx % W) + 0.5) * bpp,
        z: grid.originZ + (window.z0 + ((idx / W) | 0) + 0.5) * bpp,
    });
    const waypoints: SailboatWaypoint[] = kept.map((k) => {
        const p = toWorld(k.idx);
        return {
            x: p.x,
            z: p.z,
            tl: k.seg === "tl" ? true : undefined,
            terrain: k.seg === "canal" ? true : undefined,
            tunnel: k.seg === "tunnel" ? true : undefined,
        };
    });
    // Anchor the polyline on the exact picked points rather than cell centres.
    waypoints[0] = { ...waypoints[0], x: start.x, z: start.z };
    if (waypoints.length > 1) {
        const last = waypoints.length - 1;
        if (!waypoints[last].tl) waypoints[last] = { ...waypoints[last], x: dest.x, z: dest.z };
    }

    return {
        found: true,
        waypoints,
        waterBlocks,
        terrainBlocks: canalBlocks,
        tlHops,
        tilesLoaded: 0,
        zoom: WC_MAX_ZOOM,
        engine: "elevation",
        tunnelBlocks,
        digVolume,
        maxCutHeight,
        resolutionBlocks: bpp,
    };
}
