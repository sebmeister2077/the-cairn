// Runtime loader for the site-search temporal-stability stack: one small
// 2000 px raster per Y slice (100 blocks/px) storing the min (R) and avg (G)
// stability of each cell, quantised as `value / 1.5 * 255`. Produced by
// `tools/prepare-stability-search/prepare_stability_search.py` (from the
// display slices) or the exporter mod's `/exporttempstabilitysearch`.
//
// Like the display slices, the PNGs live in the public R2 bucket, under
// `stability-search/<basename>/` (the display slices use `stability/`); only the
// georef + summary JSON are bundled.
// During `vite dev`, local copies under `src/assets/StabilitySearch/` are
// served directly so the search works before the R2 upload.

import summaryJson from "@/assets/StabilitySearch/tempstabsearch_20261129_144909/tempstabsearch_20261129_144909.json";

import type { SiteStabilitySource } from "@/lib/site-search/types";

/** Timestamped export folder name; also the R2 path segment + cache-buster. */
export const STABILITY_SEARCH_BASE_NAME = "tempstabsearch_20261129_144909";

interface SearchSummary {
    outputPx: number;
    halfSizeBlocks: number;
    center: { x: number; z: number };
    slices: Array<{ y: number; png: string; bytes?: number; stats: { min: number; avg: number; max: number } }>;
}

const SUMMARY = summaryJson as SearchSummary;

const publicBucketOrigin = import.meta.env.VITE_PUBLIC_BUCKET_ORIGIN?.replace(/\/+$/, "");

const LOCAL_RASTERS: Record<string, () => Promise<unknown>> = import.meta.env.DEV
    ? import.meta.glob("/src/assets/StabilitySearch/*/*.png", { query: "?url", import: "default" })
    : {};

async function sliceUrl(file: string): Promise<string | null> {
    const local = LOCAL_RASTERS[`/src/assets/StabilitySearch/${STABILITY_SEARCH_BASE_NAME}/${file}`];
    if (local) return (await local()) as string;
    if (!publicBucketOrigin) return null;
    return `${publicBucketOrigin}/stability-search/${STABILITY_SEARCH_BASE_NAME}/${file}`;
}

let sourcesPromise: Promise<SiteStabilitySource[]> | null = null;

/** Every available slice with its URL + georef (empty when not hosted). */
export function getStabilitySearchSources(): Promise<SiteStabilitySource[]> {
    if (!sourcesPromise) {
        sourcesPromise = (async () => {
            const px = SUMMARY.outputPx;
            const bpp = (2 * SUMMARY.halfSizeBlocks) / px;
            const out: SiteStabilitySource[] = [];
            for (const s of SUMMARY.slices) {
                const url = await sliceUrl(s.png);
                if (!url) continue;
                out.push({
                    y: s.y,
                    url,
                    stats: s.stats,
                    approxBytes: s.bytes ?? px * px * 2,
                    world: {
                        originBlockX: SUMMARY.center.x - SUMMARY.halfSizeBlocks,
                        originBlockZ: SUMMARY.center.z - SUMMARY.halfSizeBlocks,
                        blocksPerPixelX: bpp,
                        blocksPerPixelZ: bpp,
                        widthPx: px,
                        heightPx: px,
                    },
                });
            }
            return out;
        })();
    }
    return sourcesPromise;
}
