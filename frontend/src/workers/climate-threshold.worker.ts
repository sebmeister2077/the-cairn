/**
 * Climate threshold mask worker. Reads a raw climate PNG (each pixel
 * encodes a scalar via `(R*256+G)/k + offset`) and emits an RGBA buffer
 * where in-range pixels are tinted with `tintColor` and out-of-range
 * pixels are a soft dim ("outsideAlpha") so the underlying map remains
 * legible.
 *
 * Why a worker: the source raster is 2000×2000 (16 MB RGBA), and on
 * pan-and-zoom mid-drag we re-mask with a custom range slider. Doing
 * it on the main thread stalls the map ~20 ms on slower devices.
 */

import { forestationFromRaw, treesFromRaw } from "@/lib/vegetation/decode";
import { extremeOffsetC } from "@/lib/climate/extremes";

/** `forestation`: vegetation search raster, forestation % from R (see lib/vegetation). */
export type ThresholdDecode = "temp" | "unit" | "height" | "forestation";

/** RGB triple, components 0..255. */
export type RgbTriple = [number, number, number];

/** Piecewise-linear gradient stop in the active layer's units (\u00B0C or 0..1). */
export interface ColorStop {
    value: number;
    rgb: RgbTriple;
}

export type ThresholdOp =
    | { kind: "passthrough" }
    | { kind: "min_ge"; threshold: number }
    | { kind: "max_le"; threshold: number }
    | { kind: "avg_band"; lo: number; hi: number }
    | { kind: "custom"; lo: number | null; hi: number | null }
    /** Dual-layer AND mask, intersected across one or more crop bands.
     *  Pass iff for EVERY band, the estimated coldest night
     *  (tempmin − offset) >= minC and hottest day (tempmax + offset) <= maxC,
     *  where offset follows the game's rainfall-dependent day/night swing
     *  (see lib/climate/extremes). tempmin = rawBuffer, tempmax =
     *  secondRawBuffer, rainfall = rainfallRawBuffer (all required). */
    | { kind: "crop_band"; bands: Array<{ minC: number; maxC: number }> }
    /** Render the raw raster as a colorized PNG using a piecewise-linear
     *  gradient. Used to replace the static (and often poorly-stretched)
     *  bundled color asset for unit-range layers like geoactivity, where
     *  the actual data distribution is heavily skewed and the bundled
     *  color anchors waste most of the visible range on near-zero pixels. */
    | { kind: "colorize"; stops: ColorStop[] }
    /** Vegetation range filter (decode `forestation`). Pass iff forestation %
     *  is in [lo, hi] and `woodAllowed[G]` is 1 (G = dominant wood + 1, 0 = no
     *  trees). Passing pixels are coloured by wood (`woodRgb[G]`) or by the
     *  density ramp at the mean trees per chunk, with alpha ≥ `minAlpha`;
     *  passing open land (< 0.5 trees) gets `openRgb` (null = transparent). */
    | {
        kind: "vegetation";
        lo: number;
        hi: number;
        woodAllowed: number[];
        woodRgb: RgbTriple[];
        colorBy: "wood" | "density";
        ramp: Array<{ value: number; rgb: RgbTriple; alpha: number }>;
        openRgb: RgbTriple | null;
        minAlpha: number;
    };

export interface ThresholdRequest {
    requestId: number;
    rawBuffer: ArrayBuffer;
    /** Optional second source raster, used by ops that AND across two
     *  layers (currently only `crop_band`, where the first buffer is
     *  tempmin and the second is tempmax). */
    secondRawBuffer?: ArrayBuffer;
    /** Rainfall raster (unit decode) for `crop_band`'s day/night swing. */
    rainfallRawBuffer?: ArrayBuffer;
    width: number;
    height: number;
    decode: ThresholdDecode;
    secondDecode?: ThresholdDecode;
    op: ThresholdOp;
    /** RGB (0..255) for in-range pixels. Alpha is fixed at 255. */
    tintColor: [number, number, number];
    /** Alpha (0..255) for out-of-range pixels, RGB = 0,0,0. 0 = fully transparent. */
    outsideAlpha: number;
}

export interface ThresholdResponse {
    requestId: number;
    rgba: ArrayBuffer;
}

function decodeFn(kind: ThresholdDecode): (r: number, g: number) => number {
    if (kind === "temp") return (r, g) => (r * 256 + g) / 200 - 100;
    // 8-bit greyscale terrain height (elevation overlay): Y = R.
    if (kind === "height") return (r) => r;
    if (kind === "forestation") return (r) => forestationFromRaw(r);
    return (r, g) => (r * 256 + g) / 65535;
}

function passes(value: number, op: ThresholdOp): boolean {
    switch (op.kind) {
        case "passthrough":
            return true;
        case "min_ge":
            return value >= op.threshold;
        case "max_le":
            return value <= op.threshold;
        case "avg_band":
            return value >= op.lo && value <= op.hi;
        case "custom": {
            if (op.lo != null && value < op.lo) return false;
            if (op.hi != null && value > op.hi) return false;
            return true;
        }
        case "crop_band":
            // Single-layer fallback path is unreachable — `crop_band` is
            // dispatched via the dual-buffer branch in the message handler.
            return false;
        case "colorize":
        case "vegetation":
            // Same — these run in their own branches and never go
            // through this filter helper.
            return false;
    }
}

/** Alpha of passing open land (< 0.5 trees per chunk) in the vegetation filter. */
const VEGETATION_OPEN_ALPHA = 120;

function vegetationMask(
    src: Uint8ClampedArray,
    out: Uint8ClampedArray,
    len: number,
    op: Extract<ThresholdOp, { kind: "vegetation" }>,
    outsideAlpha: number,
): void {
    const ramp = op.ramp;
    for (let i = 0; i < len; i++) {
        const o = i * 4;
        const r = src[o];
        const g = src[o + 1];
        const f = forestationFromRaw(r);
        if (f < op.lo || f > op.hi || op.woodAllowed[g] !== 1) {
            out[o] = 0;
            out[o + 1] = 0;
            out[o + 2] = 0;
            out[o + 3] = outsideAlpha;
            continue;
        }
        const trees = treesFromRaw(r);
        if (trees < 0.5 || g === 0) {
            const open = op.openRgb;
            out[o] = open ? open[0] : 0;
            out[o + 1] = open ? open[1] : 0;
            out[o + 2] = open ? open[2] : 0;
            out[o + 3] = open ? VEGETATION_OPEN_ALPHA : 0;
            continue;
        }
        if (op.colorBy === "wood") {
            const rgb = op.woodRgb[g] ?? [0, 0, 0];
            out[o] = rgb[0];
            out[o + 1] = rgb[1];
            out[o + 2] = rgb[2];
            // The exporter's forest-overlay opacity (full at 100 % forestation).
            out[o + 3] = Math.max(op.minAlpha, 50 + 190 * Math.min(1, f / 100));
            continue;
        }
        const rgb = lerpColor(trees, ramp);
        let alpha = ramp.length ? ramp[ramp.length - 1].alpha : 255;
        for (let k = 0; k < ramp.length; k++) {
            if (trees <= ramp[k].value) {
                if (k === 0) {
                    alpha = ramp[0].alpha;
                } else {
                    const a = ramp[k - 1];
                    const span = ramp[k].value - a.value;
                    alpha = a.alpha + (ramp[k].alpha - a.alpha) * (span > 0 ? (trees - a.value) / span : 0);
                }
                break;
            }
        }
        out[o] = rgb[0];
        out[o + 1] = rgb[1];
        out[o + 2] = rgb[2];
        out[o + 3] = Math.max(op.minAlpha, alpha);
    }
}

/** Find bracketing stops via linear scan (stops are tiny — at most a
 *  few dozen). Returns `[lo, hi, t]` where `t` is the 0..1 lerp parameter
 *  between `lo` and `hi`. Out-of-range values clamp to the endpoints. */
function lerpColor(value: number, stops: ColorStop[]): RgbTriple {
    if (stops.length === 0) return [0, 0, 0];
    if (stops.length === 1) return stops[0].rgb;
    if (value <= stops[0].value) return stops[0].rgb;
    if (value >= stops[stops.length - 1].value) return stops[stops.length - 1].rgb;
    for (let i = 1; i < stops.length; i++) {
        const hi = stops[i];
        if (value <= hi.value) {
            const lo = stops[i - 1];
            const span = hi.value - lo.value;
            const t = span > 0 ? (value - lo.value) / span : 0;
            return [
                Math.round(lo.rgb[0] + (hi.rgb[0] - lo.rgb[0]) * t),
                Math.round(lo.rgb[1] + (hi.rgb[1] - lo.rgb[1]) * t),
                Math.round(lo.rgb[2] + (hi.rgb[2] - lo.rgb[2]) * t),
            ];
        }
    }
    return stops[stops.length - 1].rgb;
}

self.onmessage = (ev: MessageEvent<ThresholdRequest>) => {
    const {
        requestId,
        rawBuffer,
        secondRawBuffer,
        rainfallRawBuffer,
        width,
        height,
        decode,
        secondDecode,
        op,
        tintColor,
        outsideAlpha,
    } = ev.data;
    const src = new Uint8ClampedArray(rawBuffer);
    const out = new Uint8ClampedArray(width * height * 4);
    const dec = decodeFn(decode);
    const [tr, tg, tb] = tintColor;
    const len = width * height;

    if (op.kind === "crop_band") {
        if (!secondRawBuffer || !secondDecode || !rainfallRawBuffer) {
            // Misconfigured request — emit a fully-transparent mask so the
            // UI shows nothing rather than tinting the whole world.
            const response: ThresholdResponse = { requestId, rgba: out.buffer };
            (self as unknown as Worker).postMessage(response, [out.buffer]);
            return;
        }
        const src2 = new Uint8ClampedArray(secondRawBuffer);
        const src3 = new Uint8ClampedArray(rainfallRawBuffer);
        const dec2 = decodeFn(secondDecode);
        const decRain = decodeFn("unit");
        const bands = op.bands;
        for (let i = 0; i < len; i++) {
            const o = i * 4;
            const offset = extremeOffsetC(decRain(src3[o], src3[o + 1]));
            const coldNight = dec(src[o], src[o + 1]) - offset;
            const hotDay = dec2(src2[o], src2[o + 1]) + offset;
            let matched = true;
            for (let b = 0; b < bands.length; b++) {
                if (coldNight < bands[b].minC || hotDay > bands[b].maxC) {
                    matched = false;
                    break;
                }
            }
            if (matched) {
                out[o] = tr;
                out[o + 1] = tg;
                out[o + 2] = tb;
                out[o + 3] = 255;
            } else {
                out[o] = 0;
                out[o + 1] = 0;
                out[o + 2] = 0;
                out[o + 3] = outsideAlpha;
            }
        }
        const response: ThresholdResponse = { requestId, rgba: out.buffer };
        (self as unknown as Worker).postMessage(response, [out.buffer]);
        return;
    }

    if (op.kind === "vegetation") {
        vegetationMask(src, out, len, op, outsideAlpha);
        const response: ThresholdResponse = { requestId, rgba: out.buffer };
        (self as unknown as Worker).postMessage(response, [out.buffer]);
        return;
    }

    if (op.kind === "colorize") {
        const stops = op.stops;
        for (let i = 0; i < len; i++) {
            const o = i * 4;
            const v = dec(src[o], src[o + 1]);
            const rgb = lerpColor(v, stops);
            out[o] = rgb[0];
            out[o + 1] = rgb[1];
            out[o + 2] = rgb[2];
            out[o + 3] = 255;
        }
        const response: ThresholdResponse = { requestId, rgba: out.buffer };
        (self as unknown as Worker).postMessage(response, [out.buffer]);
        return;
    }

    for (let i = 0; i < len; i++) {
        const o = i * 4;
        const r = src[o];
        const g = src[o + 1];
        const v = dec(r, g);
        if (passes(v, op)) {
            out[o] = tr;
            out[o + 1] = tg;
            out[o + 2] = tb;
            out[o + 3] = 255;
        } else {
            out[o] = 0;
            out[o + 1] = 0;
            out[o + 2] = 0;
            out[o + 3] = outsideAlpha;
        }
    }
    const response: ThresholdResponse = { requestId, rgba: out.buffer };
    (self as unknown as Worker).postMessage(response, [out.buffer]);
};
