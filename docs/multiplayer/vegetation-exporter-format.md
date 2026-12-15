# Vegetation Exporter format (forests)

> Mod: `vintagestory-vegetation-exporter` (`/vegetation export`), see its README.
> Prepare script: [tools/prepare-vegetation-export/prepare_vegetation_export.py](../../tools/prepare-vegetation-export/prepare_vegetation_export.py)
> Frontend: [frontend/src/lib/vegetation/](../../frontend/src/lib/vegetation/) (loader, decode, types)
> Overlay: [VegetationPanel.tsx](../../frontend/src/components/tops-map/VegetationPanel.tsx), [useVegetationOverlay.ts](../../frontend/src/hooks/useVegetationOverlay.ts)
> Site search: `kind: "forestation"` in [lib/site-search/](../../frontend/src/lib/site-search/)

The Vegetation Exporter computes, **from the world seed**, how many trees and shrubs grow in
every chunk, and which species and wood types they are. It does not generate or scan chunks.
The TOPS map shows the result as the **Forests** overlay, and the site search uses it for the
**Forestation** condition.

## What the numbers mean

- **Trees per chunk** are **expected values** of the vanilla tree generator
  (`GenVegetationAndPatches`) per 32 × 32 chunk: trees that really grow after crowding (attempts
  that land under an earlier canopy or shrub fail).
- Validated against generated chunks (`/vegetation verify`, 784 chunks):
  - correlation **0.91** per chunk;
  - correlation **0.96** per 4 × 4-chunk area.

  So the overlay shows **where to expect forest**, not individual trees.
- **Not included:**
  - trees players cut down;
  - lakes, structures and story locations that suppress trees;
  - surface blocks without fertility (sand, gravel, rock).
- TOPS export: about **3.8 trees per chunk** on average, max 33.5. 6.1 M of 39 M chunks have
  ≥ 10 trees.
- Wood mix of all trees:

  | Wood | Share |
  |---|---|
  | Pine | 35 % |
  | Larch | 24 % |
  | Maple | 13 % |
  | Birch | 6 % |
  | Bamboo | 5 % |
  | Redwood | 4 % |
  | Tree fern | 3 % |
  | Oak | 3 % |
  | Acacia | 2 % |
  | Kapok | 2 % |
  | Others | rare |

## Forestation %

```
forestation % = min(100, treesPerChunk × 100 / FULL_FOREST_TREES)    FULL_FOREST_TREES = 20
```

- **Where it comes from:** 20 is the exporter's `FullOpacityTreesPerChunk`, the density at which
  its forest overlay becomes fully opaque. So the percentage matches what the overlay shows.
- **Where it's defined:** the single constant `FULL_FOREST_TREES` in `lib/vegetation/types.ts`.
  The prepare script uses the same value for the legend histogram.
- **What the scale means:**
  - 100 % = 20+ trees per chunk (dense forest);
  - 50 % = 10 trees per chunk, the exporter's `ForestTreesPerChunk` "forest" threshold;
  - 0 % = open land.
- **Order of operations:** the formula multiplies before dividing, so values like `R = 16` → 20 %
  are exact and inclusive bounds behave.

Related values shown in the hover readout:

- **Forest cover**: the share of the cell's 32-block chunks with ≥ 10 trees.
- **Dominant wood**: tree-weighted (see below).

## Source export

`ModData/vegetationexporter/<savegame-id>/vegetation_<timestamp>/`

| File | Size (TOPS) | Content |
|---|---|---|
| `<base>.json` | 15 KB | Summary and legend: `species[]` (`index`, `rawValue` = index + 1, `code`, `wood`, `color`, `shrubColor`, `treeShare`, `shrubShare`), `woods[]` (`code`, `color`, `share`), `densityRamp`, `stats`, `crowding` |
| `<base>.forest.png` + `.forest.world.json` | 43 MB | RGBA. Color = dominant **wood** (`woods[].color`), alpha = `50 + 190 × min(1, trees / 20)`, transparent below 0.5 trees per chunk |
| `<base>.density.png` + `.density.world.json` | 79 MB | RGBA green ramp of trees per chunk (`densityRamp`) |
| `<base>.shrubs.png` + `.shrubs.world.json` | 39 MB | RGBA. Color = dominant shrub. Not used by the webmap |
| `<base>.raw.png` | 54 MB | Opaque. `treesPerChunk = R / 2`, `dominantTreeSpecies = species[G − 1]` (G = 0: none), `dominantTreeShare = B / 255` |
| `<base>.raw2.png` | 64 MB | Opaque. `shrubsPerChunk = R / 2`, `dominantShrubSpecies = species[G − 1]`, `forestDensity = B / 255` |
| `<base>.rects.json` | 104 MB | 512-block rectangles with the full wood/species mix. **Not shipped** |

TOPS export `vegetation_20261215_141302` (terrain mode):

- seed `421943594`, `cellBlocks` 32, 6250 × 6250 px;
- origin `412000` absolute: the same 200k × 200k square as the climate and elevation rasters.

Coordinates:

- Pixel `(px, pz)` covers absolute blocks `412000 + px × 32 …`.
- Viewer (spawn-relative) coordinates use `abs − 512000`, the shared `*_WORLD_CENTER_OFFSET`
  convention. **Don't use `originRel` / `worldSpawn`**: this export was made without the TOPS
  spawn override, so its `worldSpawn` is 512000/512000 instead of TOPS's 511997.

## Prepared files

`python tools/prepare-vegetation-export/prepare_vegetation_export.py <export-or-savegame-folder>`
writes to `frontend/src/assets/Vegetation/<base>/`. All files are **bundled and committed**, like
the climate rasters (about 18 MB in total); there is no R2 upload. The script runs in about
2.5 minutes. `--check ABSX,ABSZ` compares the 100-block raster with a brute-force area-weighted
mean of the 32-block source cells at those positions.

| File | Size | Content |
|---|---|---|
| `<base>.forest.webp` + `.forest.world.json` | 7.1 MB | Lossless RGBA WebP, 3125 px at **64 blocks/px**. Color = `woods[].color` of the tree-weighted dominant wood of the 2 × 2 source cells. Alpha = `50 + 190 × min(1, meanTrees / 20)`, 0 below 0.5. The plain "Wood type" view. |
| `<base>.v100.png` + `.v100.world.json` | 7.0 MB | **Search raster**, RGB PNG, 2000 px at **100 blocks/px** on the climate/elevation grid (origin 412000). See below. Also drives the overlay's density view and the range filter. |
| `<base>.v100b.png` + `.v100b.world.json` | 4.3 MB | Hover raster, same grid. See below. |
| `<base>.legend.json` | 11 KB | Trimmed legend: woods, species, `densityRamp`, `crowding`, `stats`, `fullForestTreesPerChunk`, `forestTreesPerChunk`, and `search.forestationHistogram` (cells per whole forestation %, 0..100) and `search.dominantWoodCells` (cells per dominant wood), used as selectivity priors. |

### Channel encodings (`rawDecodeFormula` in each world.json)

`v100.png`:

| Channel | Meaning |
|---|---|
| R | `meanTreesPerChunk × 4`, rounded (0..~134), so the resolution is 0.25 trees (1.25 % forestation) |
| G | Dominant wood index + 1 (`woods[G − 1]`), 0 = no trees |
| B | Forest cover × 255 (share of chunks with ≥ 10 trees) |
| A | 255 (RGB PNG) |

`v100b.png`:

| Channel | Meaning |
|---|---|
| R | 0 (reserved) |
| G | Dominant tree species index + 1 (`species[G − 1]`) |
| B | That species' tree share × 255, in 5 % steps |

### Resampling

100 / 32 isn't an integer, so every 100-block value is an **area-weighted** mean of the
overlapping 32-block cells. Each target pixel overlaps up to 5 × 5 source cells with fractional
weights, done as a separable resample. The script never averages RGBA. Instead:

- **Mean trees:** the area-weighted mean of `R / 2`.
- **Forest cover:** the area-weighted mean of `trees ≥ 10`.
- **Dominant wood:**
  - Per source cell, the exact dominant wood is read back from the `forest.png` color. Below
    0.5 trees it falls back to the dominant species' wood.
  - Per target pixel, the wood with the largest sum of `trees × area` wins.
- **Dominant species:** per source cell, `trees × dominantTreeShare` is credited to its dominant
  species, and the largest sum wins.
  - The share is that sum ÷ the cell's trees.
  - It's a lower bound, because minority species in a chunk are only known through the dominant
    one.

Checks on the TOPS export:

- Spot checks at three absolute positions match the brute-force mean within 0.1 tree (the ×4
  quantization).
- Whole-raster mean: 3.82 trees per chunk, against 3.84 in the legend stats.
- Mean forest cover: 16.1 %, against 15.7 % of chunks.

## Frontend

- **`lib/vegetation/loader.ts`**:
  - imports the files with Vite `?url` (bundled, hashed);
  - lazily decodes `v100` / `v100b` with `decodePng` (no canvas);
  - exposes the georefs and the legend;
  - `VEGETATION_BASE_NAME` names the export.
- **Overlay** (World data → *Forests*, WebCartographer + advanced options):
  - It's in the one-raster-at-a-time group with climate, rock strata, stability and elevation.
  - **Wood type** shows the WebP.
  - **Density** colors `v100` with `densityRamp` in `workers/climate-threshold.worker.ts`
    (`decode: "forestation"`, op `vegetation`).
  - **Filter by forestation** (min / max %, presets) and the **wood chips** (multi-select legend)
    mask `v100` in the same worker. In-range cells keep the wood or density color, in-range open
    land is pale wheat, and the rest is dimmed.
  - The hover readout shows: trees per chunk, forestation %, dominant wood, top species and its
    share, and forest cover.
- **Site search**, `forestation` condition:
  - `{ min, max }` forestation % plus an optional `woods` include list (the dominant wood must be
    one of them).
  - It evaluates the cell's mean forestation on the 100-block grid.
  - It is **coarse-only**: the 33-block refinement reuses the cell value.
  - The dataset `vegetation` (the `v100` raster) is loaded lazily and cached in the worker.
  - Priors come from the legend histograms.

## Refreshing the data

1. Run `/vegetation export 100000` (terrain mode) on a TOPS-seed world.
2. Run the prepare script on the export.
3. In `lib/vegetation/loader.ts`, update `VEGETATION_BASE_NAME` and the imports.
4. Delete the old `assets/Vegetation/<old base>/` folder.
5. If the exporter's `FullOpacityTreesPerChunk` changed, update `FULL_FOREST_TREES` in
   `lib/vegetation/types.ts` and `FULL_FOREST_TREES` in the script together.
