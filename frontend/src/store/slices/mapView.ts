// TOPS map view UI state shared between TOPSMapViewPage and the drawers.

import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { lsRead, lsReadJson, lsWrite, lsWriteJson } from "../persistence";
import { hydrateRoot } from "../rootActions";
import {
    DEFAULT_RAPIDS_STYLE,
    DEFAULT_TERMINUS_STYLE,
    DEFAULT_TL_STYLE,
    DEFAULT_TRADER_STYLE,
    DEFAULT_LANDMARK_STYLE,
    DEFAULT_MISC_STYLE,
    type LandmarkStyle,
    type MiscStyle,
    type RapidsStyle,
    type TerminusStyle,
    type TLStyle,
    type TraderStyle,
} from "@/lib/tops-map-view/markerStyles";
import {
    isHexColor,
    isTraderType,
    sanitizeTraderColors,
    type TraderColorOverrides,
    type TraderType,
} from "@/lib/tops-map-view/trader-types";
import type {
    ClimateSubToggle,
    ClimateTempVariant,
    ClimateThresholdMode,
    CropId,
} from "@/lib/climate/types";
import type { StabilityYSlice } from "@/lib/stability/types";
import {
    ELEVATION_Y_MAX,
    RAPID_MIN_Y,
    type ElevationMode,
} from "@/lib/elevation/types";
import type { VegetationMode } from "@/lib/vegetation/types";

/** World sea level = the Y the climate rasters are baked at (anchorY in
 *  the export manifest). Default for the altitude readout = no adjustment. */
const CLIMATE_SEA_LEVEL = 110;

export type RapidsReachMode = "max" | "elevation";

const SELECTED_LEVEL_LS = "tops-map-selected-level";
const VIEW_MODE_LS = "tops-map-tl-groupings-view-mode";
const ACTIVE_LS = "tops-map-tl-groupings-active";
const SHOW_LANDMARKS_LS = "tops-map-show-landmarks";
const SHOW_TRANSLOCATORS_LS = "tops-map-show-translocators";
const STARFIELD_ENABLED_LS = "tops-map-starfield-enabled";
const MAP_SOURCE_LS = "tops-map-source";
const WC_URL_LS = "tops-map-webcartographer-url";
/**
 * Wall-clock ms timestamp after which the "official WC host appears down"
 * modal is allowed to surface again. Written when the user picks the
 * "Don't ask for 10 minutes" option in {@link WCOfficialDownDialog}.
 */
export const WC_DOWN_SNOOZE_UNTIL_LS = "tops-map-wc-down-snooze-until";
/** Snooze window for the WC-down modal, in milliseconds. */
export const WC_DOWN_SNOOZE_MS = 10 * 60 * 1000;

export type TLGroupingsViewMode = "all" | "highlight" | "filter";

/**
 * Which tile source backs the TOPS map viewer.
 *  - "webcartographer":  the official WebCartographer-style host (default;
 *                        currently https://map.tops.vintagestory.at). Geojson
 *                        is fetched through our `/api/webcartographer/geojson`
 *                        proxy because the upstream lacks CORS.
 *  - "cairn":            our own "Cairn backup" mirror served from the public
 *                        bucket origin. Identical WC tile + geojson layout,
 *                        but with CORS enabled so the frontend can fetch
 *                        geojson directly without the proxy hop.
 */
export type MapSource = "cairn" | "webcartographer";

/** Default WebCartographer host used when the user has not entered a URL. */
export const DEFAULT_WEBCARTOGRAPHER_URL = "https://map.tops.vintagestory.at";

/**
 * Base URL for the Cairn-hosted backup mirror of the official WC export.
 * Only honoured when the operator explicitly sets `VITE_CAIRN_BACKUP_MAP_URL`
 * to a host that actually serves the WC tile pyramid + geojson with CORS.
 *
 * Note: `VITE_PUBLIC_BUCKET_ORIGIN` is intentionally NOT consulted here —
 * that origin hosts unrelated assets (landmarks/translocators/traders
 * geojson, climate maps, etc.) and does not expose a WC tile pyramid, so
 * treating it as a Cairn backup would point the viewer at 404s.
 *
 * Empty string when the env var is unset: the dedicated Cairn tab stays
 * disabled and the "Switch to backup" recovery flow instead swaps the WC
 * host URL to {@link FALLBACK_BACKUP_WC_URL} (see TOPSMapViewPage).
 */
export const CAIRN_BACKUP_MAP_URL: string =
    import.meta.env.VITE_CAIRN_BACKUP_MAP_URL?.replace(/\/+$/, "") ?? "";

/**
 * Known-good alternative WebCartographer host the "Switch to backup" flow
 * falls back to when no Cairn-hosted mirror is configured. Still goes
 * through the `/api/webcartographer/geojson` proxy (no CORS on this host),
 * but its tile pyramid is independent from the official one, so it
 * keeps the viewer functional during a primary-host outage.
 */
export const FALLBACK_BACKUP_WC_URL = "https://tops-map.translocator.moe";

/** Tile image format served by a WC-style host. */
export type WCTileFormat = "png" | "webp";

/**
 * Pick the tile image extension for a WC host. Stock WebCartographer
 * exports PNG, but the translocator.moe mirror serves the same pyramid
 * as WebP — sniff the hostname so the viewer requests the right URL
 * without per-tile probing.
 */
export function inferWCTileFormat(baseUrl: string): WCTileFormat {
    try {
        const host = new URL(baseUrl).hostname.toLowerCase();
        if (host.endsWith("translocator.moe")) return "webp";
    } catch {
        // Malformed URL — fall through to the safe PNG default.
    }
    return "png";
}

/**
 * ISO-8601 timestamp of the last known refresh of the external
 * WebCartographer (TOPS) translocator export. When WC mode is active,
 * any user-contributed TL whose `added_at` is strictly newer than this
 * cutoff is merged into the WC set so the map shows official TLs plus
 * anything submitted on our site after that snapshot.
 *
 * Bump this whenever the external export is known to have been
 * regenerated. Player-added TLs older than the cutoff will then drop
 * back out of the merge (they're assumed to be present in the new WC
 * export).
 */
export const TOPS_MAP_LAST_UPDATE = "2026-05-29T00:00:00Z";

/** Built-in preset hosts shown in the source selector dropdown. */
export const WEBCARTOGRAPHER_PRESETS: Array<{ label: string; url: string, disabled?: boolean }> = [
    { label: "TOPS", url: "https://map.tops.vintagestory.at" },
    { label: "Translocator.moe (backup)", url: "https://tops-map.translocator.moe" },
    { label: "Old TOPS", url: "https://map.oldtops.vintagestory.at", disabled: true },
];

export interface GoToPoint {
    x: number;
    z: number;
}

export const MAX_RECENT_GO_TO = 5;

function sanitizeRecentGoTo(value: unknown): GoToPoint[] {
    if (!Array.isArray(value)) return [];
    return value
        .filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.z))
        .slice(0, MAX_RECENT_GO_TO)
        .map((p) => ({ x: p.x, z: p.z }));
}

export interface MapViewState {
    selectedLevel: number | null;
    groupingsViewMode: TLGroupingsViewMode;
    activeGroupingIds: string[];
    showLandmarks: boolean;
    /**
     * Independent toggle for the always-on "Server"-kind landmarks (lore
     * POIs) that render regardless of {@link showLandmarks}. When false,
     * every Server landmark is hidden EXCEPT the "Spawn" marker (kept as a
     * permanent anchor). Default true (current behaviour). Only surfaced in
     * the fullscreen controls overlay.
     */
    showServerLandmarks: boolean;
    /**
     * Independent toggle for "Misc" waypoints. These only come from the
     * WebCartographer source and are hidden by default (hence a dedicated
     * toggle + separate search). Persisted via the root envelope.
     */
    showMisc: boolean;
    /**
     * Independent toggle for Terminus (one-way death-return teleporter)
     * markers. Decoupled from `showLandmarks` so users can surface
     * Terminus points without the rest of the landmark overlay (and vice
     * versa). Persisted via the root envelope.
     */
    showTerminus: boolean;
    showTranslocators: boolean;
    /**
     * Show-only filter for elk-friendly TL connections: when on, the TL
     * overlay is narrowed to just the translocators that participate in a
     * community-confirmed elk-walkable edge, and those edges are drawn as
     * black/white walkable connection lines. Lets the user cut through the
     * ~8000-TL overlay to navigate the elk-friendly network. Implies
     * {@link showTranslocators} (the connections anchor onto visible TLs).
     */
    showElkConnections: boolean;
    showTraders: boolean;
    /** When non-empty, restrict trader markers to these trader_type values. */
    traderTypeFilter: string[];
    showRecentlyAdded: boolean;
    /**
     * When true, the WC map viewer only renders translocators whose
     * endpoints are within {@link tlRadiusBlocks} world blocks of the
     * mouse cursor. TLs that are part of an active grouping (highlight
     * or filter mode) and TLs of the grouping currently being edited
     * are always rendered regardless of this filter. Pure render-time
     * cull — lets the page stay responsive with thousands of TL pairs.
     */
    showTLsInRadius: boolean;
    /** Radius (world blocks) used by {@link showTLsInRadius}. */
    tlRadiusBlocks: number;
    /**
     * When true, render a translucent "oceans" raster background behind
     * the Tops map tiles so users can see roughly where oceans exist in
     * still-unexplored regions. Asset is shipped from the frontend bundle
     * (see `frontend/src/assets/Oceans/`). Default OFF — opt-in.
     */
    showOceans: boolean;
    /**
     * When true, render the recorded (in-game session export) *broken
     * translocators* as point markers on the map. Data ships from the
     * frontend bundle (`frontend/src/assets/MapFeaturesJson/`). Gated
     * behind {@link showAdvancedMapOptions}. Default OFF — opt-in.
     */
    showRecordedBrokenTLs: boolean;
    /**
     * When true, render the recorded (in-game session export) *rapids*
     * sources as point markers on the map, coloured by their `claimed`
     * state (claimed vs unclaimed). Data ships from the frontend bundle
     * (`map-features.rapids.json`) / public R2. Gated behind {@link
     * showAdvancedMapOptions}. Default OFF — opt-in.
     */
    showRapids: boolean;
    /** Include predicted (generated-only) rapids in the Rapids overlay.
     *  Recorded + confirmed rapids always show while Rapids is on. */
    rapidsShowPredicted: boolean;
    /** Hide predicted rapids whose existence likelihood is below this (0..1). */
    rapidsMinLikelihood: number;
    /** When false, rapids inside a player land claim are hidden. */
    rapidsShowClaimed: boolean;
    /** Draw each individual (non-clustered) rapid's reach radius. */
    rapidsShowReach: boolean;
    /** `"max"`: reach down to RAPID_REACH_FLOOR_Y. `"elevation"`: down to {@link rapidsReachMinY}. */
    rapidsReachMode: RapidsReachMode;
    /** Target Y for the `"elevation"` reach mode. */
    rapidsReachMinY: number;
    /** Last rapid clicked on the map (relative X/Z, absolute Y). Transient —
     *  never persisted (see `PERSIST_FIELD_BLACKLIST`). */
    selectedRapid: { x: number; y: number; z: number } | null;
    /**
     * When true, render the static trader *claim* boxes (from the frontend
     * bundle, `map-features.traderclaims.json`) as small dots — white/grey
     * when unclassified, or the trader-type colour once a type has been
     * assigned (via the type overlay). Gated behind {@link
     * showAdvancedMapOptions}. Default OFF — opt-in.
     */
    showTraderClaims: boolean;
    /**
     * When true, render the player land-claim overlay (from the frontend
     * bundle, `map-features.playerclaims.json`). Has two mutually-exclusive
     * sub-modes ({@link playerClaimsMode}). Fullscreen-only + gated behind
     * {@link showAdvancedMapOptions}. Default OFF — opt-in.
     */
    showPlayerClaims: boolean;
    /**
     * Player-claims render mode. "density" paints a precomputed claim
     * concentration heatmap; "search" filters claims by owner name
     * ({@link playerClaimsSearch}) and draws only the matches as markers;
     * "all" draws every claim as a marker (owner label on hover only).
     */
    playerClaimsMode: "density" | "search" | "all";
    /** Case-insensitive owner-name filter used when `playerClaimsMode === "search"`. */
    playerClaimsSearch: string;
    /** Player-claims density heatmap opacity (0..1). */
    playerClaimsOpacity: number;
    /** Rock-strata overlay enable flag (rockstratafinder mod export). */
    showRockStrata: boolean;
    /** Which rockstratafinder layer to render: rocks vs geological provinces. */
    rockStrataKind: "rock" | "geo";
    /** Legend codes to keep visible. `null` = all on (default). */
    rockStrataKeepCodes: string[] | null;
    /** Display window half-size in world blocks. Spec hard-clamped to ≤12000. */
    rockStrataHalfBlocks: number;
    /** Rock-strata overlay opacity (0..1). */
    rockStrataOpacity: number;
    /**
     * Climate overlay sub-toggle. Mutually exclusive with the rock-strata
     * overlay (turning either on disables the other). "off" hides the
     * climate raster entirely; the other variants pick which scalar layer
     * to render. Only visible in fullscreen + WebCartographer mode + with
     * `showAdvancedMapOptions` enabled.
     */
    climateSubToggle: ClimateSubToggle;
    /** Which temperature layer to render when `climateSubToggle === "temperature"`. */
    climateTempVariant: ClimateTempVariant;
    /** Active threshold/preset for the Temperature panel. */
    climateThresholdMode: ClimateThresholdMode;
    /** Selected crop ids when `climateThresholdMode === "crop"`. Empty outside
     *  crop mode. Each crop's per-species min/max temps drive a dual-layer
     *  AND mask (tempmin >= cropMin AND tempmax <= cropMax); with multiple
     *  crops selected the overlay highlights only land where EVERY one of
     *  them can grow (AND intersection across each crop's mask). */
    climateCropIds: CropId[];
    /** Custom-mode lower bound (active layer's units, e.g. °C). `null` = unbounded. */
    climateCustomMin: number | null;
    /** Custom-mode upper bound. `null` = unbounded. */
    climateCustomMax: number | null;
    /** World Y the hover readout restates temperature/rainfall for. The
     *  rasters are baked at sea level; this lets users see what to expect
     *  at their own build height. Defaults to sea level (no adjustment). */
    climateAltitudeY: number;
    /** Climate overlay opacity (0..1). */
    climateOpacity: number;
    /**
     * Temporal-stability overlay enable flag. Mutually exclusive with the
     * climate and rock-strata overlays (enabling any one disables the
     * others). Renders a single depth-slice stability raster selected by
     * {@link stabilityYSlice}. WebCartographer + advanced-options only.
     */
    stabilityEnabled: boolean;
    /** Which depth slice (world Y) the stability raster renders. */
    stabilityYSlice: StabilityYSlice;
    /** Temporal-stability overlay opacity (0..1). */
    stabilityOpacity: number;
    /**
     * Terrain elevation overlay enable flag (Rapids Exporter height map).
     * Part of the same one-raster-at-a-time group as climate, rock strata
     * and stability. WebCartographer + advanced-options only.
     */
    elevationEnabled: boolean;
    /** "relief" shows the shaded height map; "band" tints a Y range. */
    elevationMode: ElevationMode;
    /** Inclusive terrain-Y range highlighted in band mode. */
    elevationBandMin: number;
    elevationBandMax: number;
    /** Elevation overlay opacity (0..1). */
    elevationOpacity: number;
    /**
     * Forest / vegetation overlay (Vegetation Exporter). Same
     * one-raster-at-a-time group as climate, rock strata, stability and
     * elevation. WebCartographer + advanced-options only.
     */
    vegetationEnabled: boolean;
    /** "wood" colours by dominant wood type; "density" uses the green ramp. */
    vegetationMode: VegetationMode;
    /** Masks the overlay to the forestation % range + wood selection below. */
    vegetationFilterEnabled: boolean;
    /** Inclusive forestation % range (0..100) kept while filtering. */
    vegetationMin: number;
    vegetationMax: number;
    /** Wood codes kept while filtering; empty = all woods. */
    vegetationWoods: string[];
    /** Vegetation overlay opacity (0..1). */
    vegetationOpacity: number;
    /**
     * Auction House "trade density" heatmap overlay intensity (0..1).
     * Drives the overlay opacity via the Intensity slider in
     * {@link AuctionHeatmapControl}. Persisted so the chosen intensity
     * survives reloads.
     */
    auctionHeatmapOpacity: number;
    /**
     * Account-level preference ("Show additional options on Map") that
     * gates advanced/experimental map controls. When OFF, the
     * fullscreen Oceans toggle is hidden and the Oceans overlay image is
     * never rendered, regardless of `showOceans`. Defaults to ON. Toggled
     * from the Account → Appearance panel.
     */
    showAdvancedMapOptions: boolean;
    isFullscreen: boolean;
    /**
     * When true, the floating control panels in fullscreen mode (the
     * right-side layer toggles and the bottom-left landmark search) are
     * collapsed away on `sm+` viewports, leaving a clean map with only the
     * essential top-left navigation and a "Show controls" affordance.
     * On phones the FABs already govern panel visibility, so this flag is
     * a no-op there. Persisted so the preference survives reloads.
     */
    fullscreenControlsCollapsed: boolean;
    /**
     * Declutter toggle for the bottom planning-board toolbar, independent of
     * `fullscreenControlsCollapsed`. Persisted so the preference survives
     * reloads (the board itself is restored from IndexedDB).
     */
    boardControlsCollapsed: boolean;
    /**
     * When true, the TOPS map viewer renders an animated starfield behind
     * the tiles instead of a flat dark background. Pure-CSS; persists
     * across reloads. Default ON.
     */
    starfieldEnabled: boolean;
    /**
     * When true, the WebCartographer map viewer registers a service
     * worker that persistently caches tile PNGs in Cache Storage across
     * reloads. Cache invalidation is driven by the upstream
     * landmarks/translocators `Last-Modified`. Default ON — the user can
     * disable it from Account → Appearance if they'd rather always pull
     * fresh tiles (or are debugging the network layer).
     */
    wcTileCacheEnabled: boolean;
    /**
     * User's preferred "home" location on the TOPS map. When set, the page
     * uses this as the initial viewport on first paint (instead of spawn
     * 0,0) and exposes a "Jump home" button. Persisted via the root
     * envelope so it survives reloads + cross-tab.
     */
    favoriteStartingPosition: { x: number; z: number; zoom?: number } | null;
    /** Last few "Go to coordinate" targets, newest first (max {@link MAX_RECENT_GO_TO}). */
    recentGoTo: GoToPoint[];
    /**
     * User-picked icon styles for the three special marker kinds on the
     * map. Picked from the Account → Appearance panel. Persisted via the
     * root envelope so they survive reloads + cross-tab sync.
     */
    traderStyle: TraderStyle;
    tlStyle: TLStyle;
    terminusStyle: TerminusStyle;
    /** User-picked icon style for rapids source markers. */
    rapidsStyle: RapidsStyle;
    /** User-picked marker shapes for Landmark + Misc point markers. */
    landmarkStyle: LandmarkStyle;
    miscStyle: MiscStyle;
    /**
     * User overrides for the per-trader-type marker colors. Sparse — only
     * types the user explicitly recoloured appear here; everything else
     * falls back to the default palette (`TRADER_TYPE_COLORS`). Edited from
     * the Preferences → Appearance panel and persisted via the root
     * envelope (so it only survives reloads once storage consent is given).
     */
    traderColors: TraderColorOverrides;
    /** Active map tile source. See {@link MapSource}. */
    mapSource: MapSource;
    /** Configured WebCartographer host URL (used when mapSource === "webcartographer"). */
    webCartographerUrl: string;
}

function readSelectedLevel(): number | null {
    const raw = lsRead(SELECTED_LEVEL_LS);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
}

function readViewMode(): TLGroupingsViewMode {
    const raw = lsRead(VIEW_MODE_LS);
    return raw === "filter" || raw === "highlight" || raw === "all" ? raw : "all";
}

function readActive(): string[] {
    const arr = lsReadJson<unknown>(ACTIVE_LS, []);
    if (!Array.isArray(arr)) return [];
    return arr.filter((v): v is string => typeof v === "string");
}

function readMapSource(): MapSource {
    const raw = lsRead(MAP_SOURCE_LS);
    return raw === "cairn" || raw === "webcartographer" ? raw : "webcartographer";
}

function readWebCartographerUrl(): string {
    const raw = lsRead(WC_URL_LS);
    return raw && raw.trim().length > 0 ? raw : DEFAULT_WEBCARTOGRAPHER_URL;
}


export function loadInitialMapViewState(): MapViewState {
    return {
        selectedLevel: readSelectedLevel(),
        groupingsViewMode: readViewMode(),
        activeGroupingIds: readActive(),
        showLandmarks: true,
        showServerLandmarks: true,
        showMisc: false,
        showTerminus: false,
        showTranslocators: false,
        showElkConnections: false,
        showTraders: false,
        traderTypeFilter: [],
        showRecentlyAdded: false,
        showTLsInRadius: false,
        tlRadiusBlocks: 1000,
        showOceans: false,
        showRecordedBrokenTLs: false,
        showRapids: false,
        rapidsShowPredicted: true,
        rapidsMinLikelihood: 0.5,
        rapidsShowClaimed: true,
        rapidsShowReach: false,
        rapidsReachMode: "max",
        rapidsReachMinY: CLIMATE_SEA_LEVEL,
        selectedRapid: null,
        showTraderClaims: false,
        showPlayerClaims: false,
        playerClaimsMode: "density",
        playerClaimsSearch: "",
        playerClaimsOpacity: 0.7,
        showRockStrata: false,
        rockStrataKind: "rock",
        rockStrataKeepCodes: null,
        rockStrataHalfBlocks: 10000,
        rockStrataOpacity: 0.85,
        climateSubToggle: "off",
        climateTempVariant: "tempavg",
        climateThresholdMode: "none",
        climateCropIds: [],
        climateCustomMin: null,
        climateCustomMax: null,
        climateAltitudeY: CLIMATE_SEA_LEVEL,
        climateOpacity: 0.7,
        stabilityEnabled: false,
        stabilityYSlice: 110,
        stabilityOpacity: 0.7,
        elevationEnabled: false,
        elevationMode: "relief",
        elevationBandMin: RAPID_MIN_Y,
        elevationBandMax: ELEVATION_Y_MAX,
        elevationOpacity: 0.7,
        vegetationEnabled: false,
        vegetationMode: "wood",
        vegetationFilterEnabled: false,
        vegetationMin: 20,
        vegetationMax: 70,
        vegetationWoods: [],
        vegetationOpacity: 0.8,
        auctionHeatmapOpacity: 0.75,
        showAdvancedMapOptions: true,
        isFullscreen: false,
        fullscreenControlsCollapsed: false,
        boardControlsCollapsed: false,
        starfieldEnabled: true,
        wcTileCacheEnabled: true,
        favoriteStartingPosition: null,
        recentGoTo: [],
        traderStyle: DEFAULT_TRADER_STYLE,
        tlStyle: DEFAULT_TL_STYLE,
        terminusStyle: DEFAULT_TERMINUS_STYLE,
        rapidsStyle: DEFAULT_RAPIDS_STYLE,
        landmarkStyle: DEFAULT_LANDMARK_STYLE,
        miscStyle: DEFAULT_MISC_STYLE,
        traderColors: {},
        mapSource: readMapSource(),
        webCartographerUrl: readWebCartographerUrl(),
    };
}

export const mapViewSlice = createSlice({
    name: "mapView",
    initialState: loadInitialMapViewState(),
    reducers: {
        setSelectedLevel(state, action: PayloadAction<number | null>) {
            state.selectedLevel = action.payload;
        },
        setGroupingsViewMode(state, action: PayloadAction<TLGroupingsViewMode>) {
            state.groupingsViewMode = action.payload;
        },
        setActiveGroupingIds(state, action: PayloadAction<string[]>) {
            // Deduplicate defensively so callers can pass in the result of
            // toggling without first checking.
            state.activeGroupingIds = Array.from(new Set(action.payload));
        },
        toggleActiveGrouping(state, action: PayloadAction<string>) {
            const id = action.payload;
            const i = state.activeGroupingIds.indexOf(id);
            if (i >= 0) state.activeGroupingIds.splice(i, 1);
            else state.activeGroupingIds.push(id);
        },
        setShowLandmarks(state, action: PayloadAction<boolean>) {
            state.showLandmarks = action.payload;
        },
        setShowServerLandmarks(state, action: PayloadAction<boolean>) {
            state.showServerLandmarks = action.payload;
        },
        setShowMisc(state, action: PayloadAction<boolean>) {
            state.showMisc = action.payload;
        },
        setShowTerminus(state, action: PayloadAction<boolean>) {
            state.showTerminus = action.payload;
        },
        setShowTranslocators(state, action: PayloadAction<boolean>) {
            state.showTranslocators = action.payload;
            if (!state.showTranslocators) {
                state.showRecentlyAdded = false;
                state.showElkConnections = false;
            }
        },
        setShowElkConnections(state, action: PayloadAction<boolean>) {
            state.showElkConnections = action.payload;
            // The connections are drawn anchored onto the TL overlay, so
            // emphasising them implies the TL overlay is visible.
            if (state.showElkConnections) {
                state.showTranslocators = true;
            }
        },
        setShowTraders(state, action: PayloadAction<boolean>) {
            state.showTraders = action.payload;
        },
        setTraderTypeFilter(state, action: PayloadAction<string[]>) {
            state.traderTypeFilter = Array.from(new Set(action.payload));
        },
        toggleTraderTypeFilter(state, action: PayloadAction<string>) {
            const t = action.payload;
            const i = state.traderTypeFilter.indexOf(t);
            if (i >= 0) state.traderTypeFilter.splice(i, 1);
            else state.traderTypeFilter.push(t);
        },
        toggleShowRecentlyAdded(state, action: PayloadAction<boolean | undefined>) {
            if (action.payload !== undefined) {
                state.showRecentlyAdded = action.payload;
            } else {
                state.showRecentlyAdded = !state.showRecentlyAdded;
            }
        },
        setShowTLsInRadius(state, action: PayloadAction<boolean>) {
            state.showTLsInRadius = action.payload;
        },
        setTLRadiusBlocks(state, action: PayloadAction<number>) {
            const v = Math.round(action.payload);
            if (!Number.isFinite(v)) return;
            state.tlRadiusBlocks = Math.max(50, Math.min(20000, v));
        },
        setShowOceans(state, action: PayloadAction<boolean>) {
            state.showOceans = action.payload;
        },
        setShowRecordedBrokenTLs(state, action: PayloadAction<boolean>) {
            state.showRecordedBrokenTLs = action.payload;
        },
        setShowRapids(state, action: PayloadAction<boolean>) {
            state.showRapids = action.payload;
            if (!action.payload) state.selectedRapid = null;
        },
        setRapidsShowPredicted(state, action: PayloadAction<boolean>) {
            state.rapidsShowPredicted = action.payload;
        },
        setRapidsMinLikelihood(state, action: PayloadAction<number>) {
            const v = action.payload;
            if (!Number.isFinite(v)) return;
            state.rapidsMinLikelihood = Math.max(0, Math.min(1, v));
        },
        setRapidsShowClaimed(state, action: PayloadAction<boolean>) {
            state.rapidsShowClaimed = action.payload;
        },
        setRapidsShowReach(state, action: PayloadAction<boolean>) {
            state.rapidsShowReach = action.payload;
        },
        setRapidsReachMode(state, action: PayloadAction<RapidsReachMode>) {
            state.rapidsReachMode = action.payload === "elevation" ? "elevation" : "max";
        },
        setRapidsReachMinY(state, action: PayloadAction<number>) {
            const v = action.payload;
            if (!Number.isFinite(v)) return;
            state.rapidsReachMinY = Math.round(Math.max(0, Math.min(ELEVATION_Y_MAX, v)));
        },
        setSelectedRapid(state, action: PayloadAction<{ x: number; y: number; z: number } | null>) {
            state.selectedRapid = action.payload;
        },
        setShowTraderClaims(state, action: PayloadAction<boolean>) {
            state.showTraderClaims = action.payload;
        },
        setShowPlayerClaims(state, action: PayloadAction<boolean>) {
            state.showPlayerClaims = action.payload;
        },
        setPlayerClaimsMode(state, action: PayloadAction<"density" | "search" | "all">) {
            state.playerClaimsMode = action.payload;
        },
        setPlayerClaimsSearch(state, action: PayloadAction<string>) {
            state.playerClaimsSearch = action.payload;
        },
        setPlayerClaimsOpacity(state, action: PayloadAction<number>) {
            const v = action.payload;
            if (!Number.isFinite(v)) return;
            state.playerClaimsOpacity = Math.max(0, Math.min(1, v));
        },
        setShowRockStrata(state, action: PayloadAction<boolean>) {
            state.showRockStrata = action.payload;
            // Mutually exclusive with the climate + stability overlays —
            // flipping rock strata on hides any active raster (and vice versa).
            if (state.showRockStrata) {
                state.climateSubToggle = "off";
                state.stabilityEnabled = false;
                state.elevationEnabled = false;
                state.vegetationEnabled = false;
            }
        },
        setRockStrataKind(state, action: PayloadAction<"rock" | "geo">) {
            state.rockStrataKind = action.payload;
        },
        setRockStrataKeepCodes(state, action: PayloadAction<string[] | null>) {
            state.rockStrataKeepCodes =
                action.payload == null ? null : Array.from(new Set(action.payload));
        },
        setRockStrataHalfBlocks(state, action: PayloadAction<number>) {
            // Spec hard cap at 12000.
            const v = Math.round(action.payload);
            state.rockStrataHalfBlocks = Math.max(1, Math.min(12000, v));
        },
        setRockStrataOpacity(state, action: PayloadAction<number>) {
            const v = action.payload;
            if (!Number.isFinite(v)) return;
            state.rockStrataOpacity = Math.max(0, Math.min(1, v));
        },
        setClimateSubToggle(state, action: PayloadAction<ClimateSubToggle>) {
            state.climateSubToggle = action.payload;
            if (state.climateSubToggle !== "off") {
                state.showRockStrata = false;
                state.stabilityEnabled = false;
                state.elevationEnabled = false;
                state.vegetationEnabled = false;
            }
            // Switching away from Temperature clears any temp-only preset so
            // the next activation starts on a clean raster.
            if (state.climateSubToggle !== "temperature") {
                state.climateThresholdMode = "none";
                state.climateCropIds = [];
            }
        },
        setClimateTempVariant(state, action: PayloadAction<ClimateTempVariant>) {
            state.climateTempVariant = action.payload;
        },
        setClimateThresholdMode(state, action: PayloadAction<ClimateThresholdMode>) {
            state.climateThresholdMode = action.payload;
            if (action.payload !== "crop") {
                state.climateCropIds = [];
            }
        },
        /** Toggle one crop in/out of the multi-select. Selecting the first
         *  crop enters crop mode; clearing the last one drops back to "none". */
        toggleClimateCropId(state, action: PayloadAction<CropId>) {
            const id = action.payload;
            const idx = state.climateCropIds.indexOf(id);
            if (idx >= 0) {
                state.climateCropIds.splice(idx, 1);
            } else {
                state.climateCropIds.push(id);
            }
            if (state.climateCropIds.length === 0) {
                // Clearing every crop drops back to the raw temperature
                // gradient. Don't auto-switch the variant — the user may
                // have been viewing tempmin/avg/max independently.
                if (state.climateThresholdMode === "crop") {
                    state.climateThresholdMode = "none";
                }
            } else {
                state.climateThresholdMode = "crop";
                // Crop mask is variant-independent (always uses tempmin AND
                // tempmax internally), so we leave climateTempVariant alone
                // and let the user freely browse the avg/min/max legend.
                // Custom inputs are a separate flow; clearing them prevents
                // "why are my numbers ignored" confusion when toggling back.
                state.climateCustomMin = null;
                state.climateCustomMax = null;
            }
        },
        clearClimateCropIds(state) {
            state.climateCropIds = [];
            if (state.climateThresholdMode === "crop") {
                state.climateThresholdMode = "none";
            }
        },
        setClimateCustomRange(
            state,
            action: PayloadAction<{ min: number | null; max: number | null }>,
        ) {
            const { min, max } = action.payload;
            state.climateCustomMin = min == null || !Number.isFinite(min) ? null : min;
            state.climateCustomMax = max == null || !Number.isFinite(max) ? null : max;
        },
        setClimateAltitudeY(state, action: PayloadAction<number>) {
            const v = action.payload;
            if (!Number.isFinite(v)) return;
            // Clamp to a sane world-height window (below-sea caves .. peaks).
            state.climateAltitudeY = Math.max(-100, Math.min(400, Math.round(v)));
        },
        setClimateOpacity(state, action: PayloadAction<number>) {
            const v = action.payload;
            if (!Number.isFinite(v)) return;
            state.climateOpacity = Math.max(0, Math.min(1, v));
        },
        setStabilityEnabled(state, action: PayloadAction<boolean>) {
            state.stabilityEnabled = action.payload;
            // Mutually exclusive with the climate + rock-strata overlays.
            if (state.stabilityEnabled) {
                state.climateSubToggle = "off";
                state.showRockStrata = false;
                state.elevationEnabled = false;
                state.vegetationEnabled = false;
            }
        },
        setStabilityYSlice(state, action: PayloadAction<StabilityYSlice>) {
            state.stabilityYSlice = action.payload;
        },
        setStabilityOpacity(state, action: PayloadAction<number>) {
            const v = action.payload;
            if (!Number.isFinite(v)) return;
            state.stabilityOpacity = Math.max(0, Math.min(1, v));
        },
        setElevationEnabled(state, action: PayloadAction<boolean>) {
            state.elevationEnabled = action.payload;
            // Mutually exclusive with the climate, rock-strata + stability overlays.
            if (state.elevationEnabled) {
                state.climateSubToggle = "off";
                state.showRockStrata = false;
                state.stabilityEnabled = false;
                state.vegetationEnabled = false;
            }
        },
        setElevationMode(state, action: PayloadAction<ElevationMode>) {
            state.elevationMode = action.payload;
        },
        setElevationBand(state, action: PayloadAction<{ min: number; max: number }>) {
            const { min, max } = action.payload;
            if (!Number.isFinite(min) || !Number.isFinite(max)) return;
            const lo = Math.max(0, Math.min(ELEVATION_Y_MAX, Math.round(Math.min(min, max))));
            const hi = Math.max(0, Math.min(ELEVATION_Y_MAX, Math.round(Math.max(min, max))));
            state.elevationBandMin = lo;
            state.elevationBandMax = hi;
        },
        setElevationOpacity(state, action: PayloadAction<number>) {
            const v = action.payload;
            if (!Number.isFinite(v)) return;
            state.elevationOpacity = Math.max(0, Math.min(1, v));
        },
        setVegetationEnabled(state, action: PayloadAction<boolean>) {
            state.vegetationEnabled = action.payload;
            // Mutually exclusive with the other raster overlays.
            if (state.vegetationEnabled) {
                state.climateSubToggle = "off";
                state.showRockStrata = false;
                state.stabilityEnabled = false;
                state.elevationEnabled = false;
            }
        },
        setVegetationMode(state, action: PayloadAction<VegetationMode>) {
            state.vegetationMode = action.payload === "density" ? "density" : "wood";
        },
        setVegetationFilterEnabled(state, action: PayloadAction<boolean>) {
            state.vegetationFilterEnabled = action.payload;
        },
        setVegetationRange(state, action: PayloadAction<{ min: number; max: number }>) {
            const { min, max } = action.payload;
            if (!Number.isFinite(min) || !Number.isFinite(max)) return;
            state.vegetationMin = Math.max(0, Math.min(100, Math.round(Math.min(min, max))));
            state.vegetationMax = Math.max(0, Math.min(100, Math.round(Math.max(min, max))));
        },
        /** Toggle one wood code in/out of the filter selection (and start filtering). */
        toggleVegetationWood(state, action: PayloadAction<string>) {
            const code = action.payload;
            const idx = state.vegetationWoods.indexOf(code);
            if (idx >= 0) state.vegetationWoods.splice(idx, 1);
            else state.vegetationWoods.push(code);
            if (state.vegetationWoods.length > 0) state.vegetationFilterEnabled = true;
        },
        clearVegetationWoods(state) {
            state.vegetationWoods = [];
        },
        setVegetationOpacity(state, action: PayloadAction<number>) {
            const v = action.payload;
            if (!Number.isFinite(v)) return;
            state.vegetationOpacity = Math.max(0, Math.min(1, v));
        },
        setAuctionHeatmapOpacity(state, action: PayloadAction<number>) {
            const v = action.payload;
            if (!Number.isFinite(v)) return;
            state.auctionHeatmapOpacity = Math.max(0, Math.min(1, v));
        },
        setShowAdvancedMapOptions(state, action: PayloadAction<boolean>) {
            state.showAdvancedMapOptions = action.payload;
        },
        setShowFullscreen(state, action: PayloadAction<boolean>) {
            state.isFullscreen = action.payload;
        },
        setFullscreenControlsCollapsed(state, action: PayloadAction<boolean>) {
            state.fullscreenControlsCollapsed = action.payload;
        },
        setBoardControlsCollapsed(state, action: PayloadAction<boolean>) {
            state.boardControlsCollapsed = action.payload;
        },
        setStarfieldEnabled(state, action: PayloadAction<boolean>) {
            state.starfieldEnabled = action.payload;
        },
        setWCTileCacheEnabled(state, action: PayloadAction<boolean>) {
            state.wcTileCacheEnabled = action.payload;
        },
        setFavoriteStartingPosition(
            state,
            action: PayloadAction<{ x: number; z: number; zoom?: number } | null>,
        ) {
            state.favoriteStartingPosition = action.payload;
        },
        clearFavoriteStartingPosition(state) {
            state.favoriteStartingPosition = null;
        },
        /** Move a point to the front of the recent list, dropping the oldest. */
        addRecentGoTo(state, action: PayloadAction<GoToPoint>) {
            const { x, z } = action.payload;
            state.recentGoTo = [
                { x, z },
                ...state.recentGoTo.filter((p) => p.x !== x || p.z !== z),
            ].slice(0, MAX_RECENT_GO_TO);
        },
        setTraderStyle(state, action: PayloadAction<TraderStyle>) {
            state.traderStyle = action.payload;
        },
        setTLStyle(state, action: PayloadAction<TLStyle>) {
            state.tlStyle = action.payload;
        },
        setTerminusStyle(state, action: PayloadAction<TerminusStyle>) {
            state.terminusStyle = action.payload;
        },
        setRapidsStyle(state, action: PayloadAction<RapidsStyle>) {
            state.rapidsStyle = action.payload;
        },
        setLandmarkStyle(state, action: PayloadAction<LandmarkStyle>) {
            state.landmarkStyle = action.payload;
        },
        setMiscStyle(state, action: PayloadAction<MiscStyle>) {
            state.miscStyle = action.payload;
        },
        /**
         * Set or clear one trader type's custom color. A `null`/invalid color
         * removes the override so the type reverts to its palette default.
         */
        setTraderColor(
            state,
            action: PayloadAction<{ type: TraderType; color: string | null }>,
        ) {
            const { type, color } = action.payload;
            if (!isTraderType(type)) return;
            if (color && isHexColor(color)) {
                state.traderColors[type] = color;
            } else {
                delete state.traderColors[type];
            }
        },
        /** Drop every custom trader color, reverting to the default palette. */
        resetTraderColors(state) {
            state.traderColors = {};
        },
        setMapSource(state, action: PayloadAction<MapSource>) {
            state.mapSource = action.payload;
        },
        setWebCartographerUrl(state, action: PayloadAction<string>) {
            const trimmed = action.payload.trim();
            state.webCartographerUrl = trimmed.length > 0 ? trimmed : DEFAULT_WEBCARTOGRAPHER_URL;
        },
    },
    extraReducers: (builder) => {
        builder.addCase(hydrateRoot, (state, action) => {
            // Merge the persisted payload over the current (default-initialised)
            // state so newly-added fields fall back to their defaults for
            // users whose envelope was written before the field existed.
            // Without this, `return next` would leave `starfieldEnabled` (and
            // any future additions) as `undefined` on existing accounts.
            const next = action.payload.mapView as Partial<MapViewState> | undefined;
            if (!next) return state;
            const merged = { ...state, ...next };
            // Coerce any unknown persisted MapSource value (e.g. an older
            // build that stored a renamed/removed variant) back to the
            // default so downstream code can rely on the union exhaustively.
            if (merged.mapSource !== "cairn" && merged.mapSource !== "webcartographer") {
                merged.mapSource = "webcartographer";
            }
            // Strip any malformed trader-color overrides a hand-edited or
            // older/newer envelope may carry.
            merged.traderColors = sanitizeTraderColors(merged.traderColors);
            merged.recentGoTo = sanitizeRecentGoTo(merged.recentGoTo);
            return merged;
        });
    },
});

export const {
    setSelectedLevel,
    setGroupingsViewMode,
    setActiveGroupingIds,
    toggleActiveGrouping,
    setShowLandmarks,
    setShowServerLandmarks,
    setShowMisc,
    setShowTerminus,
    setShowTranslocators,
    setShowElkConnections,
    setShowTraders,
    setTraderTypeFilter,
    toggleTraderTypeFilter,
    toggleShowRecentlyAdded,
    setShowTLsInRadius,
    setTLRadiusBlocks,
    setShowOceans,
    setShowRecordedBrokenTLs,
    setShowRapids,
    setRapidsShowPredicted,
    setRapidsMinLikelihood,
    setRapidsShowClaimed,
    setRapidsShowReach,
    setRapidsReachMode,
    setRapidsReachMinY,
    setSelectedRapid,
    setShowTraderClaims,
    setShowPlayerClaims,
    setPlayerClaimsMode,
    setPlayerClaimsSearch,
    setPlayerClaimsOpacity,
    setShowRockStrata,
    setRockStrataKind,
    setRockStrataKeepCodes,
    setRockStrataHalfBlocks,
    setRockStrataOpacity,
    setClimateSubToggle,
    setClimateTempVariant,
    setClimateThresholdMode,
    toggleClimateCropId,
    clearClimateCropIds,
    setClimateCustomRange,
    setClimateAltitudeY,
    setClimateOpacity,
    setStabilityEnabled,
    setStabilityYSlice,
    setStabilityOpacity,
    setElevationEnabled,
    setElevationMode,
    setElevationBand,
    setElevationOpacity,
    setVegetationEnabled,
    setVegetationMode,
    setVegetationFilterEnabled,
    setVegetationRange,
    toggleVegetationWood,
    clearVegetationWoods,
    setVegetationOpacity,
    setAuctionHeatmapOpacity,
    setShowAdvancedMapOptions,
    setShowFullscreen,
    setFullscreenControlsCollapsed,
    setBoardControlsCollapsed,
    setStarfieldEnabled,
    setWCTileCacheEnabled,
    setFavoriteStartingPosition,
    clearFavoriteStartingPosition,
    addRecentGoTo,
    setTraderStyle,
    setTLStyle,
    setTerminusStyle,
    setRapidsStyle,
    setLandmarkStyle,
    setMiscStyle,
    setTraderColor,
    resetTraderColors,
    setMapSource,
    setWebCartographerUrl,
} = mapViewSlice.actions;

export function persistMapView(getSlice: () => MapViewState, prev: MapViewState) {
    const s = getSlice();
    if (s.selectedLevel !== prev.selectedLevel && s.selectedLevel != null) {
        lsWrite(SELECTED_LEVEL_LS, String(s.selectedLevel));
    }
    if (s.groupingsViewMode !== prev.groupingsViewMode) {
        lsWrite(VIEW_MODE_LS, s.groupingsViewMode);
    }
    if (s.activeGroupingIds !== prev.activeGroupingIds) {
        lsWriteJson(ACTIVE_LS, s.activeGroupingIds);
    }
    if (s.mapSource !== prev.mapSource) {
        lsWrite(MAP_SOURCE_LS, s.mapSource);
    }
    if (s.webCartographerUrl !== prev.webCartographerUrl) {
        lsWrite(WC_URL_LS, s.webCartographerUrl);
    }
}

export function reconcileMapViewFromStorage(key: string) {
    switch (key) {
        case SELECTED_LEVEL_LS:
            return setSelectedLevel(readSelectedLevel());
        case VIEW_MODE_LS:
            return setGroupingsViewMode(readViewMode());
        case ACTIVE_LS:
            return setActiveGroupingIds(readActive());
        case MAP_SOURCE_LS:
            return setMapSource(readMapSource());
        case WC_URL_LS:
            return setWebCartographerUrl(readWebCartographerUrl());
        default:
            return null;
    }
}
