// Builds the site-search worker manifest on the main thread: resolves the
// bundled / R2 / dev-local URLs of every raster dataset plus their georefs.

import oceansUrl from "@/assets/Oceans/oceans.json?url";
import { getClimateRawUrl, getClimateRootMeta, getClimateWorld } from "@/lib/climate/loader";
import type { ClimateLayerKind } from "@/lib/climate/types";
import {
    getElevationFineUrl,
    getElevationFineWorld,
    getElevationRawUrl,
    getElevationRawWorld,
} from "@/lib/elevation/loader";
import { getRockMapSource } from "@/lib/rockstrata/loader";
import { getStabilitySearchSources } from "@/lib/stability/search-loader";
import {
    VEGETATION_SEARCH_APPROX_BYTES,
    getVegetationLegend,
    getVegetationSearchUrl,
    getVegetationSearchWorld,
} from "@/lib/vegetation/loader";
import type { RasterGeoref, SiteSearchManifest } from "./types";

const CLIMATE_KINDS: ClimateLayerKind[] = ["tempavg", "tempmin", "tempmax", "rainfall", "geoactivity"];

// Rough PNG bytes-per-pixel of each export, for download-size estimates.
const BYTES_PER_PX = { elevation: 0.7, elevationFine: 0.6, climate: 1.05, rock: 0.9 };

function georef(w: RasterGeoref): RasterGeoref {
    return {
        originBlockX: w.originBlockX,
        originBlockZ: w.originBlockZ,
        blocksPerPixelX: w.blocksPerPixelX,
        blocksPerPixelZ: w.blocksPerPixelZ,
        widthPx: w.widthPx,
        heightPx: w.heightPx,
    };
}

async function build(): Promise<SiteSearchManifest> {
    const [elevationUrl, fineUrl, stability] = await Promise.all([
        getElevationRawUrl().catch(() => null),
        getElevationFineUrl(),
        getStabilitySearchSources().catch(() => []),
    ]);
    const rawWorld = getElevationRawWorld();
    const fineWorld = getElevationFineWorld();
    const rock = getRockMapSource();
    const rootMeta = getClimateRootMeta();
    const vegLegend = getVegetationLegend();

    const manifest: SiteSearchManifest = {
        elevation: elevationUrl
            ? {
                url: elevationUrl,
                world: georef(rawWorld),
                seaLevel: rawWorld.seaLevel,
                approxBytes: rawWorld.widthPx * rawWorld.heightPx * BYTES_PER_PX.elevation,
            }
            : null,
        elevationFine: fineUrl
            ? {
                url: fineUrl,
                world: georef(fineWorld),
                approxBytes: fineWorld.widthPx * fineWorld.heightPx * BYTES_PER_PX.elevationFine,
            }
            : null,
        climate: {},
        rock: rock
            ? {
                url: rock.url,
                world: georef(rock.world),
                legend: rock.legend.map((e) => ({ code: e.code, hexcolor: e.hexcolor, pixelCount: e.pixelCount })),
                approxBytes: rock.world.widthPx * rock.world.heightPx * BYTES_PER_PX.rock,
            }
            : null,
        stability,
        oceans: { url: oceansUrl, approxBytes: 340_000 },
        vegetation: {
            url: getVegetationSearchUrl(),
            world: georef(getVegetationSearchWorld()),
            approxBytes: VEGETATION_SEARCH_APPROX_BYTES,
            woods: vegLegend.woods.map((w) => w.code),
            forestationHistogram: vegLegend.search.forestationHistogram,
            dominantWoodCells: vegLegend.search.dominantWoodCells,
            cells: vegLegend.search.cells,
        },
        climateStats: {},
    };
    for (const kind of CLIMATE_KINDS) {
        const w = getClimateWorld(kind);
        manifest.climate[kind] = {
            url: getClimateRawUrl(kind),
            world: georef(w),
            approxBytes: w.widthPx * w.heightPx * BYTES_PER_PX.climate,
        };
        const meta = rootMeta.layers.find((l) => l.layer === kind);
        if (meta) manifest.climateStats[kind] = meta.stats;
    }
    return manifest;
}

let manifestPromise: Promise<SiteSearchManifest> | null = null;

export function getSiteSearchManifest(): Promise<SiteSearchManifest> {
    if (!manifestPromise) {
        manifestPromise = build().catch((err: unknown) => {
            manifestPromise = null;
            throw err;
        });
    }
    return manifestPromise;
}
