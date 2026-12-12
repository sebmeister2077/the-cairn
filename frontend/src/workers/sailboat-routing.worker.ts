// Sailboat route planner Web Worker.
//
// Runs either engine off the main thread:
//  - `map`: water-mask Dijkstra/A* loading WC tiles on demand through the
//    backend proxy (follows player-made canals, slow).
//  - `elevation`: A* over the world-generation height map (fast; the decoded
//    raster is cached here so repeat searches skip the download).
// Protocol: one request → progress ticks → one final response. Requests carry
// a `requestId` so the client can ignore stale replies (cancellation is
// cooperative).

import {
    findSailboatRoute,
    DEFAULT_SAILBOAT_OPTIONS,
    type SailboatPathEngine,
    type SailboatPoint,
    type SailboatRouteOptions,
    type SailboatRouteResult,
    type SailboatTL,
} from "@/lib/sailboat/sailboat-routing";
import {
    findElevationRoute,
    elevationSearchWindow,
    DEFAULT_ELEVATION_OPTIONS,
    type ElevationGeoref,
    type ElevationGrid,
    type ElevationRouteOptions,
} from "@/lib/sailboat/elevation-routing";
import { createProxyTileSource } from "@/lib/sailboat/tile-loader";
import type { WaterColor } from "@/lib/sailboat/water-mask";
import { decodePngSamples } from "@/lib/tops-map-view/png";
import { WORLD_CENTER_OFFSET } from "@/lib/site-search/types";

export interface SailboatElevationSource {
    url: string;
    world: ElevationGeoref;
    /** Search the whole raster instead of a padded start/dest window. */
    fullGrid: boolean;
}

export interface SailboatWorkerRequest {
    requestId: number;
    /** Defaults to `map`. */
    engine?: SailboatPathEngine;
    proxyBase: string;
    baseUrl: string;
    ext: "png" | "webp";
    start: SailboatPoint;
    dest: SailboatPoint;
    boatTLs: SailboatTL[];
    options?: Partial<SailboatRouteOptions>;
    colors?: WaterColor[];
    tolerance?: number;
    /** Required when `engine === "elevation"`. */
    elevation?: SailboatElevationSource;
    elevationOptions?: Partial<ElevationRouteOptions>;
}

/** `download` = fetching/decoding the height map; `search` = pathfinding. */
export type SailboatProgressPhase = "download" | "search";

export type SailboatWorkerResponse =
    | {
          kind: "progress";
          requestId: number;
          phase: SailboatProgressPhase;
          visited: number;
          tilesLoaded: number;
          tiles: string[];
          fraction: number;
          zoom: number;
      }
    | {
          kind: "ok";
          requestId: number;
          result: SailboatRouteResult;
          elapsedMs: number;
      }
    | { kind: "error"; requestId: number; message: string };

const gridCache = new Map<string, Promise<ElevationGrid>>();

function loadGrid(src: SailboatElevationSource): Promise<ElevationGrid> {
    let p = gridCache.get(src.url);
    if (!p) {
        p = (async () => {
            const res = await fetch(src.url);
            if (!res.ok) throw new Error(`Failed to fetch height map (${res.status})`);
            const img = await decodePngSamples(await res.arrayBuffer());
            if (img.width !== src.world.widthPx || img.height !== src.world.heightPx) {
                throw new Error("Height map size does not match its georef");
            }
            const ch = img.channels;
            let heights: Uint8Array;
            if (ch === 1) {
                heights = img.samples;
            } else {
                heights = new Uint8Array(img.width * img.height);
                for (let i = 0; i < heights.length; i++) heights[i] = img.samples[i * ch];
            }
            return {
                heights,
                width: img.width,
                height: img.height,
                originX: src.world.originBlockX - WORLD_CENTER_OFFSET,
                originZ: src.world.originBlockZ - WORLD_CENTER_OFFSET,
                blocksPerPixel: src.world.blocksPerPixelX,
                waterSurface: src.world.seaLevel - 1,
            };
        })();
        p.catch(() => gridCache.delete(src.url));
        gridCache.set(src.url, p);
    }
    return p;
}

self.onmessage = async (ev: MessageEvent<SailboatWorkerRequest>) => {
    const req = ev.data;
    const post = (msg: SailboatWorkerResponse) => (self as unknown as Worker).postMessage(msg);
    try {
        const started = performance.now();
        let result: SailboatRouteResult;
        if (req.engine === "elevation") {
            if (!req.elevation) throw new Error("Missing height map source");
            const src = req.elevation;
            const zoom = DEFAULT_SAILBOAT_OPTIONS.zoom;
            const progress = (phase: SailboatProgressPhase, visited: number, fraction: number) =>
                post({
                    kind: "progress",
                    requestId: req.requestId,
                    phase,
                    visited,
                    tilesLoaded: 0,
                    tiles: [],
                    fraction,
                    zoom,
                });
            if (!gridCache.has(src.url)) progress("download", 0, 0);
            const grid = await loadGrid(src);
            const window = elevationSearchWindow(src.world, req.start, req.dest, src.fullGrid);
            const options: ElevationRouteOptions = { ...DEFAULT_ELEVATION_OPTIONS, ...req.elevationOptions };
            progress("search", 0, 0);
            result = findElevationRoute(req.start, req.dest, req.boatTLs, grid, window, options, (p) =>
                progress("search", p.visited, p.fraction),
            );
        } else {
            const options: SailboatRouteOptions = { ...DEFAULT_SAILBOAT_OPTIONS, ...req.options };
            const source = createProxyTileSource({
                proxyBase: req.proxyBase,
                baseUrl: req.baseUrl,
                ext: req.ext,
                zoom: options.zoom,
                colors: req.colors,
                tolerance: req.tolerance,
            });
            result = await findSailboatRoute(
                req.start,
                req.dest,
                req.boatTLs,
                source,
                options,
                (p) => post({ kind: "progress", requestId: req.requestId, phase: "search", visited: p.visited, tilesLoaded: p.tilesLoaded, tiles: p.tiles, fraction: p.fraction, zoom: p.zoom }),
            );
        }
        post({ kind: "ok", requestId: req.requestId, result, elapsedMs: performance.now() - started });
    } catch (err) {
        post({
            kind: "error",
            requestId: req.requestId,
            message: err instanceof Error ? err.message : String(err),
        });
    }
};
