// Decoders for the prepared vegetation rasters (channel layout in ./types.ts).

import {
    VEGETATION_TREES_SCALE,
    forestationPct,
    type LoadedVegetationRaster,
    type VegetationLegend,
    type VegetationSample,
} from "./types";

/** VS-absolute ↔ spawn-relative offset shared by every georeferenced raster. */
export const VEGETATION_WORLD_CENTER_OFFSET = 512_000;

export function treesFromRaw(r: number): number {
    return r / VEGETATION_TREES_SCALE;
}

export function forestationFromRaw(r: number): number {
    return forestationPct(treesFromRaw(r));
}

/** Pixel index of a spawn-relative world position, or -1 outside the raster. */
export function vegetationPixelAt(raster: LoadedVegetationRaster, worldX: number, worldZ: number): number {
    const w = raster.world;
    const px = Math.floor((worldX + VEGETATION_WORLD_CENTER_OFFSET - w.originBlockX) / w.blocksPerPixelX);
    const pz = Math.floor((worldZ + VEGETATION_WORLD_CENTER_OFFSET - w.originBlockZ) / w.blocksPerPixelZ);
    if (px < 0 || pz < 0 || px >= raster.width || pz >= raster.height) return -1;
    return pz * raster.width + px;
}

/** Hover sample from the search raster (+ the species raster when decoded). */
export function sampleVegetation(
    search: LoadedVegetationRaster,
    hover: LoadedVegetationRaster | null,
    legend: VegetationLegend,
    worldX: number,
    worldZ: number,
): VegetationSample | null {
    const p = vegetationPixelAt(search, worldX, worldZ);
    if (p < 0) return null;
    const o = p * 4;
    const trees = treesFromRaw(search.rgba[o]);
    const g = search.rgba[o + 1];
    const sample: VegetationSample = {
        treesPerChunk: trees,
        forestationPct: forestationPct(trees),
        forestCover: search.rgba[o + 2] / 255,
        wood: g > 0 ? (legend.woods[g - 1] ?? null) : null,
        species: null,
        speciesShare: null,
        forestDensity: null,
        resolutionBlocks: Math.round(search.world.blocksPerPixelX),
    };
    if (hover) {
        const h = vegetationPixelAt(hover, worldX, worldZ);
        if (h >= 0) {
            const ho = h * 4;
            const s = hover.rgba[ho + 1];
            sample.forestDensity = hover.rgba[ho] / 255;
            sample.species = s > 0 ? (legend.species[s - 1] ?? null) : null;
            sample.speciesShare = s > 0 ? hover.rgba[ho + 2] / 255 : null;
        }
    }
    return sample;
}
