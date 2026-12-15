"""Derive webmap assets from a Vegetation Exporter mod output folder.

Input: a `vegetation_<timestamp>/` export folder (or the savegame folder that
holds them; the newest export is used). See
docs/multiplayer/vegetation-exporter-format.md.

The export is 32 blocks/px (one pixel per chunk). This script recomputes, never
averages RGBA:
  - the wood-type display raster (default 64 blocks/px): colour = tree-weighted
    dominant wood of the covered cells, alpha = exporter opacity of the mean
    trees per chunk;
  - search rasters on the 100-block climate/elevation grid (origin 412000):
    area-weighted from the 32-block cells, since 100/32 is not an integer.

Outputs (under frontend/src/assets/Vegetation/<base>/, all bundled and committed):
  <base>.forest.webp   + .forest.world.json    wood-type overlay (lossless RGBA)
  <base>.v100.png      + .v100.world.json      search raster: R = mean trees x 4,
                                               G = dominant wood + 1, B = forest cover x 255
                                               (also drives the density and filter views)
  <base>.v100b.png     + .v100b.world.json     hover raster: G = dominant species + 1,
                                               B = its tree share x 255 (5 % steps)
  <base>.legend.json                           trimmed legend + histograms for the UI / priors

After running, update VEGETATION_BASE_NAME and the imports in
frontend/src/lib/vegetation/loader.ts.

Usage:
  python prepare_vegetation_export.py <export-folder> [--display-blocks 64] [--webp-quality 100]
  python prepare_vegetation_export.py <export-folder> --check 512000,512000 --check 530000,498000

Requires Pillow + numpy.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None

REPO_ROOT = Path(__file__).resolve().parents[2]
ASSETS = REPO_ROOT / "frontend" / "src" / "assets"
TOPS_SEED = 421943594

SEARCH_ORIGIN = 412000
SEARCH_CELL = 100
SEARCH_PX = 2000
# The exporter's config: overlay opacity is full at 20 trees per chunk
# (FullOpacityTreesPerChunk), a chunk counts as forest from 10
# (ForestTreesPerChunk), and pixels below 0.5 are transparent.
FULL_FOREST_TREES = 20.0
FOREST_TREES = 10.0
MIN_TREES_FOR_PIXEL = 0.5
TREES_SCALE = 4
SHARE_STEPS = 20


def find_export(src: Path) -> Path:
    if (src / f"{src.name}.json").is_file():
        return src
    folders = sorted(p for p in src.glob("vegetation_*") if p.is_dir() and (p / f"{p.name}.json").is_file())
    if not folders:
        sys.exit(f"no vegetation_<timestamp>/ export found in {src}")
    return folders[-1]


def load_rgba(path: Path) -> np.ndarray:
    print(f"  reading {path.name} ({path.stat().st_size / 1e6:.0f} MB)")
    return np.asarray(Image.open(path).convert("RGBA"))


def hex_rgb(h: str) -> tuple[int, int, int]:
    h = h.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def overlap_weights(n_src: int, src_cell: float, n_dst: int, dst_cell: float) -> tuple[np.ndarray, np.ndarray]:
    """Per target pixel, the overlapping source cells and their overlap fraction.

    Both grids start at the same origin. Returns (idx, w), each (K, n_dst); padded
    entries have weight 0.
    """
    k_max = int(math.ceil(dst_cell / src_cell)) + 1
    idx = np.zeros((k_max, n_dst), dtype=np.int64)
    w = np.zeros((k_max, n_dst), dtype=np.float32)
    for p in range(n_dst):
        a, b = p * dst_cell, (p + 1) * dst_cell
        first = int(a // src_cell)
        for k in range(k_max):
            s = first + k
            if s >= n_src:
                break
            lo, hi = max(a, s * src_cell), min(b, (s + 1) * src_cell)
            if hi <= lo:
                break
            idx[k, p] = s
            w[k, p] = (hi - lo) / dst_cell
    return idx, w


class Resampler:
    """Separable area-weighted mean from the source grid onto a target grid."""

    def __init__(self, n_src: int, src_cell: float, n_dst: int, dst_cell: float):
        self.idx, self.w = overlap_weights(n_src, src_cell, n_dst, dst_cell)

    def __call__(self, a: np.ndarray) -> np.ndarray:
        a = a.astype(np.float32, copy=False)
        cols = np.zeros((a.shape[0], self.idx.shape[1]), dtype=np.float32)
        for k in range(self.idx.shape[0]):
            cols += a[:, self.idx[k]] * self.w[k]
        out = np.zeros((self.idx.shape[1], self.idx.shape[1]), dtype=np.float32)
        for k in range(self.idx.shape[0]):
            out += cols[self.idx[k], :] * self.w[k][:, None]
        return out


def dominant(rs: Resampler, weights: np.ndarray, labels: np.ndarray, n_labels: int) -> tuple[np.ndarray, np.ndarray]:
    """Label with the largest resampled weight per target pixel (−1 where all are 0) + that weight."""
    n_dst = rs.idx.shape[1]
    best = np.full((n_dst, n_dst), -1, dtype=np.int16)
    best_w = np.zeros((n_dst, n_dst), dtype=np.float32)
    for lab in range(n_labels):
        mask = labels == lab
        if not mask.any():
            continue
        wsum = rs(np.where(mask, weights, np.float32(0)))
        take = wsum > best_w
        best[take] = lab
        best_w[take] = wsum[take]
    return best, best_w


def opacity(trees: np.ndarray) -> np.ndarray:
    return (50 + 190 * np.clip(trees / FULL_FOREST_TREES, 0, 1)).astype(np.uint8)


def save_webp(path: Path, rgba: np.ndarray, quality: int) -> None:
    img = Image.fromarray(rgba, "RGBA")
    if quality >= 100:
        img.save(path, "WEBP", lossless=True, method=6)
    else:
        img.save(path, "WEBP", quality=quality, alpha_quality=100, method=6)
    print(f"  -> {path.relative_to(REPO_ROOT)} ({path.stat().st_size / 1e6:.1f} MB)")


def save_png(path: Path, rgb: np.ndarray) -> None:
    Image.fromarray(rgb, "RGB").save(path, optimize=True)
    print(f"  -> {path.relative_to(REPO_ROOT)} ({path.stat().st_size / 1e6:.1f} MB)")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("export_folder", type=Path)
    ap.add_argument("--display-blocks", type=int, default=64, help="display raster resolution (multiple of the export's 32)")
    ap.add_argument("--webp-quality", type=int, default=100, help="100 = lossless")
    ap.add_argument(
        "--check",
        action="append",
        default=[],
        metavar="ABSX,ABSZ",
        help="compare the 100-block raster against the 32-block source at these absolute positions",
    )
    args = ap.parse_args()

    folder = find_export(args.export_folder)
    base = folder.name
    legend = json.loads((folder / f"{base}.json").read_text(encoding="utf-8"))
    world = json.loads((folder / f"{base}.forest.world.json").read_text(encoding="utf-8"))
    if legend.get("seed") != TOPS_SEED:
        sys.exit(f"seed {legend.get('seed')} != TOPS seed {TOPS_SEED}; refusing to convert")
    cell = float(world["blocksPerPixelX"])
    n = int(world["widthPx"])
    if world["heightPx"] != n or world["originBlockX"] != SEARCH_ORIGIN or world["originBlockZ"] != SEARCH_ORIGIN:
        sys.exit("export must be square with origin 412000 (radius 100000 around 512000)")
    if abs(n * cell - SEARCH_PX * SEARCH_CELL) > 1e-6:
        sys.exit(f"export extent {n * cell} != {SEARCH_PX * SEARCH_CELL} blocks")
    if args.display_blocks % cell != 0:
        sys.exit(f"--display-blocks must be a multiple of {cell}")
    print(f"{base}: {n}x{n} px at {cell:g} blocks/px")

    woods = legend["woods"]
    species = legend["species"]
    wood_index = {w["code"]: w["index"] for w in woods}
    species_wood = np.array([wood_index.get(s["wood"], -1) for s in species], dtype=np.int16)

    raw = load_rgba(folder / f"{base}.raw.png")
    trees = raw[..., 0].astype(np.float32) / 2
    top_species = raw[..., 1].astype(np.int16) - 1
    top_share = raw[..., 2].astype(np.float32) / 255
    del raw

    # forest.png holds the exact dominant wood (the exporter's topWood) as its colour
    # wherever trees >= 0.5; below that, fall back to the dominant species' wood.
    forest = load_rgba(folder / f"{base}.forest.png")
    packed = (forest[..., 0].astype(np.int32) << 16) | (forest[..., 1].astype(np.int32) << 8) | forest[..., 2]
    visible = forest[..., 3] > 0
    del forest
    wood = np.full(trees.shape, -1, dtype=np.int16)
    for w in woods:
        r, g, b = hex_rgb(w["color"])
        wood[visible & (packed == ((r << 16) | (g << 8) | b))] = w["index"]
    del packed
    unmatched = int((visible & (wood < 0)).sum())
    if unmatched:
        print(f"  WARNING {unmatched} forest pixels have a colour outside the wood legend")
    fallback = (wood < 0) & (top_species >= 0)
    wood[fallback] = species_wood[top_species[fallback]]
    del visible, fallback

    out_dir = ASSETS / "Vegetation" / base
    out_dir.mkdir(parents=True, exist_ok=True)

    # ---- display rasters ---------------------------------------------------
    disp_n = int(round(n * cell / args.display_blocks))
    print(f"display rasters: {disp_n}x{disp_n} px at {args.display_blocks} blocks/px")
    rs_disp = Resampler(n, cell, disp_n, args.display_blocks)
    mean_disp = rs_disp(trees)
    dom_disp, _ = dominant(rs_disp, trees, wood, len(woods))
    wood_rgb = np.array([hex_rgb(w["color"]) for w in woods], dtype=np.uint8)
    forest_rgba = np.zeros((disp_n, disp_n, 4), dtype=np.uint8)
    show = (mean_disp >= MIN_TREES_FOR_PIXEL) & (dom_disp >= 0)
    forest_rgba[..., :3] = wood_rgb[np.clip(dom_disp, 0, None)]
    forest_rgba[..., 3] = np.where(show, opacity(mean_disp), 0)
    forest_rgba[~show, :3] = 0
    forest_out = out_dir / f"{base}.forest.webp"
    save_webp(forest_out, forest_rgba, args.webp_quality)
    del forest_rgba, mean_disp, dom_disp

    # ---- search rasters (100-block grid) -----------------------------------
    print(f"search rasters: {SEARCH_PX}x{SEARCH_PX} px at {SEARCH_CELL} blocks/px (area-weighted)")
    rs = Resampler(n, cell, SEARCH_PX, SEARCH_CELL)
    mean_trees = rs(trees)
    cover = rs((trees >= FOREST_TREES).astype(np.float32))
    dom_wood, _ = dominant(rs, trees, wood, len(woods))
    v100 = np.zeros((SEARCH_PX, SEARCH_PX, 3), dtype=np.uint8)
    v100[..., 0] = np.clip(np.rint(mean_trees * TREES_SCALE), 0, 255)
    v100[..., 1] = np.where(dom_wood >= 0, dom_wood + 1, 0)
    v100[..., 2] = np.clip(np.rint(cover * 255), 0, 255)
    v100_out = out_dir / f"{base}.v100.png"
    save_png(v100_out, v100)

    species_weight = trees * top_share
    dom_species, dom_species_w = dominant(rs, species_weight, top_species, len(species))
    share = np.where(mean_trees > 0, dom_species_w / np.maximum(mean_trees, 1e-6), 0)
    v100b = np.zeros((SEARCH_PX, SEARCH_PX, 3), dtype=np.uint8)
    v100b[..., 1] = np.where(dom_species >= 0, dom_species + 1, 0)
    # 5 % steps: the share is a lower bound anyway, and the noise would double the file.
    v100b[..., 2] = np.clip(np.rint(np.rint(share * SHARE_STEPS) * 255 / SHARE_STEPS), 0, 255)
    v100b_out = out_dir / f"{base}.v100b.png"
    save_png(v100b_out, v100b)
    del species_weight, dom_species, dom_species_w, share

    # ---- georefs -----------------------------------------------------------
    def georef(px: int, bpp: float, image: str, formula: str, layer: str) -> dict:
        return {
            "originBlockX": world["originBlockX"],
            "originBlockZ": world["originBlockZ"],
            "blocksPerPixelX": bpp,
            "blocksPerPixelZ": bpp,
            "widthPx": px,
            "heightPx": px,
            "imagePngRelative": image,
            "rawDecodeFormula": formula,
            "legendRelative": f"{base}.legend.json",
            "layer": layer,
            "seed": world["seed"],
            "sourceBlocksPerPixel": cell,
            "sourceWidthPx": n,
            "generatedUtc": world.get("generatedUtc"),
        }

    disp_bpp = float(args.display_blocks)
    georefs = {
        "forest": georef(
            disp_n,
            disp_bpp,
            forest_out.name,
            "RGB = legend woods[].color of the tree-weighted dominant wood; "
            f"A = 50 + 190 * min(1, meanTreesPerChunk / {FULL_FOREST_TREES:g}) (0 below {MIN_TREES_FOR_PIXEL} trees per chunk)",
            "forest: dominant wood type, opacity = expected trees per chunk",
        ),
        "v100": georef(
            SEARCH_PX,
            float(SEARCH_CELL),
            v100_out.name,
            f"meanTreesPerChunk = R / {TREES_SCALE}; dominantWood = woods[G - 1] (G = 0: none, tree-weighted); "
            f"forestCover = B / 255 (share of 32-block chunks with >= {FOREST_TREES:g} trees); A = 255. "
            "Area-weighted from the 32-block cells.",
            "vegetation search raster",
        ),
        "v100b": georef(
            SEARCH_PX,
            float(SEARCH_CELL),
            v100b_out.name,
            "R = 0 (reserved); dominantTreeSpecies = species[G - 1] (G = 0: none, weighted by trees x dominant share); "
            f"dominantTreeShare = B / 255 in {100 // SHARE_STEPS} % steps (lower bound: counts only chunks where it is "
            "the dominant species); A = 255.",
            "vegetation hover raster",
        ),
    }
    for key, doc in georefs.items():
        (out_dir / f"{base}.{key}.world.json").write_text(json.dumps(doc, indent=2), encoding="utf-8")

    # ---- trimmed legend ----------------------------------------------------
    forestation = np.clip(np.rint(np.minimum(100.0, (v100[..., 0] / TREES_SCALE) / FULL_FOREST_TREES * 100)), 0, 100).astype(np.int64)
    hist = np.bincount(forestation.ravel(), minlength=101)
    wood_cells = np.bincount(v100[..., 1].ravel(), minlength=len(woods) + 1)
    trimmed = {
        "generatedUtc": datetime.now(timezone.utc).isoformat(),
        "source": base,
        "sourceGeneratedUtc": legend.get("generatedUtc"),
        "seed": legend["seed"],
        "mode": legend.get("mode"),
        "cellBlocks": legend.get("cellBlocks"),
        "fullForestTreesPerChunk": FULL_FOREST_TREES,
        "forestTreesPerChunk": FOREST_TREES,
        "woods": [{"index": w["index"], "code": w["code"], "color": w["color"], "share": w["share"]} for w in woods],
        "species": [
            {
                "index": s["index"],
                "code": s["code"],
                "wood": s["wood"],
                "tree": s["tree"],
                "color": s["color"],
                "treeShare": s["treeShare"],
            }
            for s in species
        ],
        "densityRamp": legend["densityRamp"],
        "crowding": legend.get("crowding"),
        "stats": legend["stats"],
        "search": {
            "cells": SEARCH_PX * SEARCH_PX,
            "forestationHistogram": hist.tolist(),
            "dominantWoodCells": wood_cells[1:].tolist(),
            "noWoodCells": int(wood_cells[0]),
        },
        "note": legend.get("note"),
    }
    legend_out = out_dir / f"{base}.legend.json"
    legend_out.write_text(json.dumps(trimmed, indent=2), encoding="utf-8")
    print(f"  -> {legend_out.relative_to(REPO_ROOT)} ({legend_out.stat().st_size / 1e3:.0f} KB)")

    # ---- spot checks -------------------------------------------------------
    for spec in args.check:
        ax, az = (float(v) for v in spec.split(","))
        px = int((ax - SEARCH_ORIGIN) // SEARCH_CELL)
        pz = int((az - SEARCH_ORIGIN) // SEARCH_CELL)
        x0, z0 = SEARCH_ORIGIN + px * SEARCH_CELL, SEARCH_ORIGIN + pz * SEARCH_CELL
        # Brute-force area-weighted mean straight from the 32-block cells.
        total = 0.0
        area = 0.0
        for sz in range(int((z0 - SEARCH_ORIGIN) // cell), int(math.ceil((z0 + SEARCH_CELL - SEARCH_ORIGIN) / cell))):
            for sx in range(int((x0 - SEARCH_ORIGIN) // cell), int(math.ceil((x0 + SEARCH_CELL - SEARCH_ORIGIN) / cell))):
                cx0, cz0 = SEARCH_ORIGIN + sx * cell, SEARCH_ORIGIN + sz * cell
                ox = max(0.0, min(x0 + SEARCH_CELL, cx0 + cell) - max(x0, cx0))
                oz = max(0.0, min(z0 + SEARCH_CELL, cz0 + cell) - max(z0, cz0))
                total += float(trees[sz, sx]) * ox * oz
                area += ox * oz
        expected = total / area
        got = v100[pz, px, 0] / TREES_SCALE
        g = int(v100[pz, px, 1])
        print(
            f"check abs ({ax:.0f}, {az:.0f}) -> px ({px}, {pz}): expected {expected:.3f} trees/chunk, "
            f"raster {got:.2f} (diff {got - expected:+.3f}), wood {woods[g - 1]['code'] if g else '-'}, "
            f"cover {v100[pz, px, 2] / 255:.2f}"
        )

    print(f'set VEGETATION_BASE_NAME = "{base}" in frontend/src/lib/vegetation/loader.ts')


if __name__ == "__main__":
    main()
