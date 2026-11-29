"""Derive the lightweight temporal-stability *search* export used by the TOPS
map "Find a location" site search.

The display slices (`frontend/src/assets/Stability/<base>/`) are 8000 px
(25 blocks/px) per Y level, i.e. 60-120 MB PNGs that decode to ~256 MB of
RGBA each, far too heavy to scan in the browser. The search only needs the
100 blocks/px grid shared by the climate/elevation rasters, so each output
pixel aggregates its `factor x factor` block of source pixels into:

    R = round(min / 1.5 * 255)   (worst-case stability inside the cell)
    G = round(avg / 1.5 * 255)   (mean stability inside the cell)
    B = 0

The output layout matches the in-game exporter's `/exporttempstabilitysearch`
command (vintagestory-temporalstability-exporter), so either source can feed
the frontend:

    StabilitySearch/<base>/<base>_y<Y>.png         R2 (gitignored)
    StabilitySearch/<base>/<base>_y<Y>.world.json  tracked
    StabilitySearch/<base>/<base>.json             tracked (summary)

After running, bump STABILITY_SEARCH_BASE_NAME in
frontend/src/lib/stability/search-loader.ts and upload the PNGs to R2 under
`stability-search/<base>/`.

Usage:
  python prepare_stability_search.py [<stability-display-folder>] [--out-px 2000]

Requires Pillow + numpy.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None

REPO_ROOT = Path(__file__).resolve().parents[2]
ASSETS = REPO_ROOT / "frontend" / "src" / "assets"
MAX_STABILITY = 1.5
RAW_SCALE = 10000.0


def newest(paths: list[Path]) -> Path | None:
    return max(paths, key=lambda p: p.name) if paths else None


def quantise(values: np.ndarray) -> np.ndarray:
    return np.clip(np.rint(values / MAX_STABILITY * 255.0), 0, 255).astype(np.uint8)


def slice_y(path: Path) -> int:
    m = re.search(r"_y(\d+)\.world\.json$", path.name)
    return int(m.group(1)) if m else -1


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("source", type=Path, nargs="?", help="display export folder (default: newest under assets/Stability)")
    ap.add_argument("--out-px", type=int, default=2000)
    args = ap.parse_args()

    src: Path | None = args.source or newest([p for p in (ASSETS / "Stability").glob("tempstab_*") if p.is_dir()])
    if src is None or not src.is_dir():
        sys.exit("no stability display export folder found")
    src_base = src.name
    root = json.loads((src / f"{src_base}.json").read_text(encoding="utf-8"))

    base = f"tempstabsearch_{src_base.removeprefix('tempstab_')}"
    out_dir = ASSETS / "StabilitySearch" / base
    out_dir.mkdir(parents=True, exist_ok=True)

    slices = []
    for world_path in sorted(src.glob(f"{src_base}_y*.world.json"), key=slice_y):
        world = json.loads(world_path.read_text(encoding="utf-8"))
        y = int(world["y"])
        raw_path = src / world["imageRawPngRelative"]
        if not raw_path.exists():
            print(f"y={y}: missing {raw_path.name}, skipping")
            continue
        width, height = world["widthPx"], world["heightPx"]
        if width != height or width % args.out_px != 0:
            sys.exit(f"y={y}: {width}x{height} must be square and a multiple of --out-px {args.out_px}")
        factor = width // args.out_px

        rgb = np.asarray(Image.open(raw_path).convert("RGB"))
        values = (rgb[..., 0].astype(np.float32) * 256.0 + rgb[..., 1]) / RAW_SCALE
        del rgb
        blocks = values.reshape(args.out_px, factor, args.out_px, factor)
        vmin = blocks.min(axis=(1, 3))
        vavg = blocks.mean(axis=(1, 3))
        del values, blocks

        out = np.zeros((args.out_px, args.out_px, 3), dtype=np.uint8)
        out[..., 0] = quantise(vmin)
        out[..., 1] = quantise(vavg)
        png_name = f"{base}_y{y}.png"
        Image.fromarray(out, "RGB").save(out_dir / png_name, optimize=True)

        out_world = {
            "originBlockX": world["originBlockX"],
            "originBlockZ": world["originBlockZ"],
            "blocksPerPixelX": world["blocksPerPixelX"] * factor,
            "blocksPerPixelZ": world["blocksPerPixelZ"] * factor,
            "widthPx": args.out_px,
            "heightPx": args.out_px,
            "y": y,
            "imagePngRelative": png_name,
            "subsamples": factor,
            "rawDecodeFormula": "minStability = R / 255 * 1.5; avgStability = G / 255 * 1.5",
        }
        (out_dir / f"{base}_y{y}.world.json").write_text(json.dumps(out_world, indent=2), encoding="utf-8")
        stats = {"min": float(vmin.min()), "avg": float(vavg.mean()), "max": float(vavg.max())}
        size = (out_dir / png_name).stat().st_size
        slices.append({"y": y, "png": png_name, "bytes": size, "stats": stats})
        print(f"y={y:<4} -> {png_name} ({size / 1e6:.1f} MB)  min={stats['min']:.3f} avg={stats['avg']:.3f}")

    summary = {
        "seed": root.get("seed"),
        "center": root.get("center"),
        "halfSizeBlocks": root.get("halfSizeBlocks"),
        "outputPx": args.out_px,
        "seaLevel": root.get("seaLevel"),
        "mapSizeY": root.get("mapSizeY"),
        "worldBox": root.get("worldBox"),
        "source": src_base,
        "rawDecodeFormula": "minStability = R / 255 * 1.5; avgStability = G / 255 * 1.5",
        "stabilityRange": {"min": 0.0, "max": MAX_STABILITY},
        "slices": slices,
    }
    (out_dir / f"{base}.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(f"set STABILITY_SEARCH_BASE_NAME = \"{base}\"")
    print(f"upload {out_dir.relative_to(REPO_ROOT)}/*.png to R2 under stability-search/{base}/")


if __name__ == "__main__":
    main()
