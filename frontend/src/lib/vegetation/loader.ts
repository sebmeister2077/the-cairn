// Runtime loader for the prepared Vegetation Exporter rasters
// (tools/prepare-vegetation-export/prepare_vegetation_export.py).
//
// The rasters are small enough to bundle (like the climate layers): Vite emits
// them as hashed assets, so the `?url` imports below are their URLs and the
// file hashes bust caches. Everything is fetched lazily on first use only.
//
// To refresh: re-run the prepare script, then update the base name and the
// imports below to the new `vegetation_<timestamp>` folder.

import forestWebpUrl from "@/assets/Vegetation/vegetation_20261215_141302/vegetation_20261215_141302.forest.webp?url";
import forestWorldJson from "@/assets/Vegetation/vegetation_20261215_141302/vegetation_20261215_141302.forest.world.json";
import searchPngUrl from "@/assets/Vegetation/vegetation_20261215_141302/vegetation_20261215_141302.v100.png?url";
import searchWorldJson from "@/assets/Vegetation/vegetation_20261215_141302/vegetation_20261215_141302.v100.world.json";
import hoverPngUrl from "@/assets/Vegetation/vegetation_20261215_141302/vegetation_20261215_141302.v100b.png?url";
import hoverWorldJson from "@/assets/Vegetation/vegetation_20261215_141302/vegetation_20261215_141302.v100b.world.json";
import legendJson from "@/assets/Vegetation/vegetation_20261215_141302/vegetation_20261215_141302.legend.json";

import { decodePng } from "../tops-map-view/png";
import type { LoadedVegetationRaster, VegetationLegend, VegetationWorld } from "./types";

/** Timestamped export folder name (documentation + cache keys). */
export const VEGETATION_BASE_NAME = "vegetation_20261215_141302";

const FOREST_WORLD = forestWorldJson as VegetationWorld;
const SEARCH_WORLD = searchWorldJson as VegetationWorld;
const HOVER_WORLD = hoverWorldJson as VegetationWorld;
const LEGEND = legendJson as VegetationLegend;

/** Approximate size of the search raster, for the site-search estimate. */
export const VEGETATION_SEARCH_APPROX_BYTES = 7_000_000;

export function getVegetationLegend(): VegetationLegend {
    return LEGEND;
}

/** Georef of the wood-type display raster (64 blocks/px). */
export function getVegetationForestWorld(): VegetationWorld {
    return FOREST_WORLD;
}

/** Georef of the 100-block search raster. */
export function getVegetationSearchWorld(): VegetationWorld {
    return SEARCH_WORLD;
}

/** URL of the wood-type WebP (rendered directly by an `<img>`). */
export function getVegetationForestUrl(): string {
    return forestWebpUrl;
}

/** URL of the 100-block search raster (decoded by the site-search worker). */
export function getVegetationSearchUrl(): string {
    return searchPngUrl;
}

async function fetchRaster(url: string, world: VegetationWorld, what: string): Promise<LoadedVegetationRaster> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to fetch vegetation ${what} (${res.status})`);
    // Decoded from the PNG bytes, never via a canvas, so anti-fingerprinting
    // browsers can't randomize the values (same as the climate loader).
    const decoded = await decodePng(await res.arrayBuffer());
    return { rgba: decoded.rgba, width: decoded.width, height: decoded.height, world };
}

let searchPromise: Promise<LoadedVegetationRaster> | null = null;
let hoverPromise: Promise<LoadedVegetationRaster> | null = null;

/** Search raster: R = mean trees per chunk × 4, G = wood + 1, B = forest cover × 255. */
export function loadVegetationSearch(): Promise<LoadedVegetationRaster> {
    if (!searchPromise) {
        searchPromise = fetchRaster(searchPngUrl, SEARCH_WORLD, "search raster").catch((err: unknown) => {
            searchPromise = null;
            throw err;
        });
    }
    return searchPromise;
}

/** Hover raster: G = dominant species + 1, B = its tree share × 255. */
export function loadVegetationHover(): Promise<LoadedVegetationRaster> {
    if (!hoverPromise) {
        hoverPromise = fetchRaster(hoverPngUrl, HOVER_WORLD, "species raster").catch((err: unknown) => {
            hoverPromise = null;
            throw err;
        });
    }
    return hoverPromise;
}
