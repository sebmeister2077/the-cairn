// Shape of the Vegetation Exporter assets after
// `tools/prepare-vegetation-export/prepare_vegetation_export.py`:
//  - two RGBA WebP display rasters (wood type, density ramp), 64 blocks/px
//  - a 2000 px search raster on the climate/elevation grid (100 blocks/px):
//    R = mean trees per chunk × 4, G = dominant wood + 1, B = forest cover × 255
//  - a 2000 px hover raster: R = forest-map density × 255,
//    G = dominant species + 1, B = its tree share × 255
//  - a trimmed legend JSON (woods, species, density ramp, stats, histograms)
// See docs/multiplayer/vegetation-exporter-format.md.

export type VegetationMode = "wood" | "density";

/**
 * Trees per chunk that count as 100 % forestation. Matches the exporter's
 * `FullOpacityTreesPerChunk` (the overlay is fully opaque from there on), so
 * forestation % = min(100, treesPerChunk / 20 × 100) mirrors what the overlay
 * shows. The densest chunks on TOPS reach ~33 trees.
 */
export const FULL_FOREST_TREES = 20;
/** The search raster stores `round(meanTreesPerChunk × TREES_SCALE)` in R. */
export const VEGETATION_TREES_SCALE = 4;

export function forestationPct(treesPerChunk: number): number {
    // Multiply first: R / 4 × 100 / 20 stays exact, so inclusive bounds like 20 % hold.
    return Math.min(100, (treesPerChunk * 100) / FULL_FOREST_TREES);
}

/** Pale wheat used for open land (< 0.5 trees per chunk) that passes the forestation filter. */
export const VEGETATION_OPEN_LAND_RGB: [number, number, number] = [233, 216, 166];

export interface VegetationWorld {
    originBlockX: number;
    originBlockZ: number;
    blocksPerPixelX: number;
    blocksPerPixelZ: number;
    widthPx: number;
    heightPx: number;
    imagePngRelative: string;
    rawDecodeFormula?: string;
    generatedUtc?: string;
}

export interface VegetationWood {
    index: number;
    code: string;
    color: string;
    /** Share of all expected trees in the export. */
    share: number;
}

export interface VegetationSpecies {
    index: number;
    /** Tree generator code, e.g. `scotspine`. */
    code: string;
    wood: string;
    tree: boolean;
    color: string;
    treeShare: number;
}

export interface VegetationLegend {
    source: string;
    seed: number;
    fullForestTreesPerChunk: number;
    forestTreesPerChunk: number;
    woods: VegetationWood[];
    species: VegetationSpecies[];
    densityRamp: Array<{ treesPerChunk: number; color: string; alpha: number }>;
    stats: {
        cells: number;
        landCells: number;
        forestCells: number;
        avgTreesPerChunk: number;
        maxTreesPerChunk: number;
    };
    search: {
        cells: number;
        /** Cells of the 100-block search grid per whole forestation % (0..100). */
        forestationHistogram: number[];
        /** Cells per dominant wood (legend `woods` order). */
        dominantWoodCells: number[];
        noWoodCells: number;
    };
}

export interface LoadedVegetationRaster {
    /** Decoded RGBA (see the channel layout above). */
    rgba: Uint8ClampedArray;
    width: number;
    height: number;
    world: VegetationWorld;
}

export interface VegetationOverlayBounds {
    /** Centered (TOPS) world-block coords of the overlay rectangle. */
    originX: number;
    originZ: number;
    extentX: number;
    extentZ: number;
}

export interface VegetationSample {
    treesPerChunk: number;
    forestationPct: number;
    /** Share of the cell's chunks with at least `forestTreesPerChunk` trees (0..1). */
    forestCover: number;
    wood: VegetationWood | null;
    species: VegetationSpecies | null;
    /** Tree share of the dominant species (0..1, a lower bound). */
    speciesShare: number | null;
    /** Mean game forest-map value (0..1). */
    forestDensity: number | null;
    resolutionBlocks: number;
}

export interface VegetationFilter {
    /** Forestation % range, inclusive. */
    min: number;
    max: number;
    /** Wood codes to keep; empty = all woods. */
    woods: string[];
}
