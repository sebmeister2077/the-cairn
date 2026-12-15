import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ThresholdWorker from "@/workers/climate-threshold.worker.ts?worker";
import type { RgbTriple, ThresholdRequest, ThresholdResponse } from "@/workers/climate-threshold.worker";
import { encodeRgbaToPngUrl } from "@/lib/rockstrata/crop";
import {
    getVegetationForestUrl,
    getVegetationForestWorld,
    getVegetationLegend,
    loadVegetationHover,
    loadVegetationSearch,
} from "@/lib/vegetation/loader";
import { VEGETATION_WORLD_CENTER_OFFSET, sampleVegetation } from "@/lib/vegetation/decode";
import { VEGETATION_OPEN_LAND_RGB } from "@/lib/vegetation/types";
import type {
    LoadedVegetationRaster,
    VegetationLegend,
    VegetationMode,
    VegetationOverlayBounds,
    VegetationSample,
    VegetationWorld,
} from "@/lib/vegetation/types";

/** Alpha of the dim veil over out-of-range cells while filtering (0..255). */
const FILTER_OUTSIDE_ALPHA = 110;
const FILTER_MIN_ALPHA = 150;

export interface UseVegetationOverlayParams {
    enabled: boolean;
    mode: VegetationMode;
    filterEnabled: boolean;
    /** Forestation % range. */
    min: number;
    max: number;
    /** Wood codes to keep while filtering; empty = all. */
    woods: string[];
    debounceMs?: number;
}

export interface UseVegetationOverlayResult {
    status: "idle" | "loading" | "ready" | "error";
    error: string | null;
    overlayUrl: string | null;
    overlayBounds: VegetationOverlayBounds | null;
    /** Crisp cells for the categorical wood raster, smooth for the density ramp. */
    imageRendering: "pixelated" | "auto";
    legend: VegetationLegend;
    sampleAt: (worldX: number, worldZ: number) => VegetationSample | null;
    /** Flips true once the search raster is decoded, so readouts re-sample. */
    rawReady: boolean;
}

function hexToRgb(hex: string): RgbTriple {
    const n = parseInt(hex.replace("#", ""), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function boundsOf(w: VegetationWorld): VegetationOverlayBounds {
    return {
        originX: w.originBlockX - VEGETATION_WORLD_CENTER_OFFSET,
        originZ: w.originBlockZ - VEGETATION_WORLD_CENTER_OFFSET,
        extentX: w.widthPx * w.blocksPerPixelX,
        extentZ: w.heightPx * w.blocksPerPixelZ,
    };
}

let workerSingleton: Worker | null = null;
let nextRequestId = 1;

interface MaskSpec {
    colorBy: VegetationMode;
    lo: number;
    hi: number;
    woods: string[];
    filtering: boolean;
}

function runMask(
    raw: LoadedVegetationRaster,
    legend: VegetationLegend,
    spec: MaskSpec,
    abortFlag: { aborted: boolean },
): Promise<Uint8ClampedArray> {
    if (!workerSingleton) workerSingleton = new ThresholdWorker();
    const worker = workerSingleton;
    const requestId = nextRequestId++;
    const keep = new Set(spec.woods);
    // Index = raster G value (dominant wood + 1; 0 = no trees).
    const woodAllowed = [keep.size === 0 ? 1 : 0, ...legend.woods.map((w) => (keep.size === 0 || keep.has(w.code) ? 1 : 0))];
    const woodRgb: RgbTriple[] = [[0, 0, 0], ...legend.woods.map((w) => hexToRgb(w.color))];
    return new Promise((resolve, reject) => {
        function onMessage(ev: MessageEvent<ThresholdResponse>) {
            if (ev.data.requestId !== requestId) return;
            worker.removeEventListener("message", onMessage);
            if (abortFlag.aborted) {
                reject(new Error("aborted"));
                return;
            }
            resolve(new Uint8ClampedArray(ev.data.rgba));
        }
        worker.addEventListener("message", onMessage);
        // Transfer a copy: the cached raster must stay intact for later re-runs.
        const copy = new Uint8ClampedArray(raw.rgba);
        const req: ThresholdRequest = {
            requestId,
            rawBuffer: copy.buffer,
            width: raw.width,
            height: raw.height,
            decode: "forestation",
            op: {
                kind: "vegetation",
                lo: spec.lo,
                hi: spec.hi,
                woodAllowed,
                woodRgb,
                colorBy: spec.colorBy,
                ramp: legend.densityRamp.map((s) => ({ value: s.treesPerChunk, rgb: hexToRgb(s.color), alpha: s.alpha })),
                openRgb: spec.filtering ? VEGETATION_OPEN_LAND_RGB : null,
                minAlpha: spec.filtering ? FILTER_MIN_ALPHA : 0,
            },
            tintColor: [0, 0, 0],
            outsideAlpha: spec.filtering ? FILTER_OUTSIDE_ALPHA : 0,
        };
        worker.postMessage(req, [copy.buffer]);
    });
}

export function useVegetationOverlay({
    enabled,
    mode,
    filterEnabled,
    min,
    max,
    woods,
    debounceMs = 200,
}: UseVegetationOverlayParams): UseVegetationOverlayResult {
    const legend = getVegetationLegend();
    const [overlayUrl, setOverlayUrl] = useState<string | null>(null);
    const [status, setStatus] = useState<UseVegetationOverlayResult["status"]>("idle");
    const [error, setError] = useState<string | null>(null);
    const [rawReady, setRawReady] = useState(false);
    const searchRef = useRef<LoadedVegetationRaster | null>(null);
    const hoverRef = useRef<LoadedVegetationRaster | null>(null);
    /** Blob URL of the last worker-rendered mask, revoked when replaced. */
    const lastDerivedUrlRef = useRef<string | null>(null);

    // Debounce filter edits so dragging a slider doesn't re-encode per frame.
    const woodsKey = woods.join(",");
    const [filter, setFilter] = useState({ lo: min, hi: max, woodsKey });
    useEffect(() => {
        const handle = window.setTimeout(() => setFilter({ lo: min, hi: max, woodsKey }), debounceMs);
        return () => window.clearTimeout(handle);
    }, [min, max, woodsKey, debounceMs]);

    // The plain wood view is the bundled WebP; everything else is rendered from the search raster.
    const usesWebp = mode === "wood" && !filterEnabled;
    const spec = useMemo<MaskSpec | null>(() => {
        if (usesWebp) return null;
        return filterEnabled
            ? { colorBy: mode, lo: filter.lo, hi: filter.hi, woods: filter.woodsKey ? filter.woodsKey.split(",") : [], filtering: true }
            : { colorBy: mode, lo: 0, hi: 100, woods: [], filtering: false };
    }, [usesWebp, filterEnabled, mode, filter]);

    const overlayBounds = useMemo<VegetationOverlayBounds | null>(
        () => (enabled ? boundsOf(getVegetationForestWorld()) : null),
        [enabled],
    );

    // The search raster backs the hover readout in every mode; species come from the hover raster.
    useEffect(() => {
        if (!enabled) return;
        let aborted = false;
        loadVegetationSearch()
            .then((raw) => {
                if (aborted) return;
                searchRef.current = raw;
                setRawReady(true);
            })
            .catch(() => {
                // Surfaced by the overlay effect below when it matters.
            });
        loadVegetationHover()
            .then((raw) => {
                if (!aborted) hoverRef.current = raw;
            })
            .catch(() => {
                // The readout simply omits the species.
            });
        return () => {
            aborted = true;
        };
    }, [enabled]);

    useEffect(() => {
        if (!enabled) {
            // eslint-disable-next-line react-hooks/set-state-in-effect
            setOverlayUrl(null);
            setStatus("idle");
            setError(null);
            return;
        }
        const abortFlag = { aborted: false };
        setStatus("loading");
        setError(null);

        if (!spec) {
            setOverlayUrl(getVegetationForestUrl());
            setStatus("ready");
            if (lastDerivedUrlRef.current) {
                URL.revokeObjectURL(lastDerivedUrlRef.current);
                lastDerivedUrlRef.current = null;
            }
            return;
        }
        loadVegetationSearch()
            .then((raw) =>
                runMask(raw, legend, spec, abortFlag).then((rgba) => encodeRgbaToPngUrl(rgba, raw.width, raw.height)),
            )
            .then((url) => {
                if (abortFlag.aborted) {
                    URL.revokeObjectURL(url);
                    return;
                }
                if (lastDerivedUrlRef.current) URL.revokeObjectURL(lastDerivedUrlRef.current);
                lastDerivedUrlRef.current = url;
                setOverlayUrl(url);
                setStatus("ready");
            })
            .catch((e: unknown) => {
                if (abortFlag.aborted) return;
                if (e instanceof Error && e.message === "aborted") return;
                setError(e instanceof Error ? e.message : String(e));
                setStatus("error");
            });
        return () => {
            abortFlag.aborted = true;
        };
    }, [enabled, spec, legend]);

    useEffect(() => {
        return () => {
            if (lastDerivedUrlRef.current) {
                URL.revokeObjectURL(lastDerivedUrlRef.current);
                lastDerivedUrlRef.current = null;
            }
        };
    }, []);

    const sampleAt = useCallback(
        (worldX: number, worldZ: number): VegetationSample | null => {
            const search = searchRef.current;
            if (!search) return null;
            return sampleVegetation(search, hoverRef.current, legend, worldX, worldZ);
        },
        [legend],
    );

    return {
        status,
        error,
        overlayUrl: enabled ? overlayUrl : null,
        overlayBounds,
        imageRendering: mode === "density" && !filterEnabled ? "auto" : "pixelated",
        legend,
        sampleAt,
        rawReady,
    };
}
