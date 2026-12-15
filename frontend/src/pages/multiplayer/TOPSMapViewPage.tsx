import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getTopsMapStats,
  getTopsMapLevel,
  getMyAccountSafe,
  adminRoutePlanner,
  type TopsMapLevelChunks,
} from "@/lib/helpers/api";
import {
  STALE_TIME,
  RECENT_TL_WINDOW_MS,
  levelInfoStaleTimeMs,
  isLevelInfoExpired,
  levelToTileSet,
  type TopsMapStatsResponse,
} from "@/lib/tops-map-view/level-info";
import { buildLandmarkPoints } from "@/lib/tops-map-view/landmark-points";
import { mergeLandmarks } from "@/lib/tops-map-view/merge-landmarks";
import { buildLandmarkSuggestions, findLandmarkByLabel } from "@/lib/tops-map-view/landmark-search";
import { buildRouteOverlay } from "@/lib/tops-map-view/route-overlay";
import { computePreviewFocus } from "@/lib/tops-map-view/preview-focus";
import { useAppDispatch, useAppSelector, useReduxState } from "@/store/hooks";
import {
  setSelectedLevel as setSelectedLevelAction,
  setGroupingsViewMode as setGroupingsViewModeAction,
  setActiveGroupingIds as setActiveGroupingIdsAction,
  toggleActiveGrouping as toggleActiveGroupingAction,
  setShowLandmarks as setShowLandmarksAction,
  setShowServerLandmarks as setShowServerLandmarksAction,
  setShowMisc as setShowMiscAction,
  setShowTerminus as setShowTerminusAction,
  setShowTranslocators as setShowTranslocatorsAction,
  setShowElkConnections as setShowElkConnectionsAction,
  setShowTraders as setShowTradersAction,
  setShowOceans as setShowOceansAction,
  setShowRecordedBrokenTLs as setShowRecordedBrokenTLsAction,
  setShowTraderClaims as setShowTraderClaimsAction,
  setShowRockStrata as setShowRockStrataAction,
  setRockStrataKind as setRockStrataKindAction,
  setRockStrataKeepCodes as setRockStrataKeepCodesAction,
  setRockStrataHalfBlocks as setRockStrataHalfBlocksAction,
  setRockStrataOpacity as setRockStrataOpacityAction,
  setAuctionHeatmapOpacity as setAuctionHeatmapOpacityAction,
  toggleTraderTypeFilter as toggleTraderTypeFilterAction,
  setShowFullscreen as setShowFullscreenAction,
  toggleShowRecentlyAdded as toggleShowRecentlyAddedAction,
  setFavoriteStartingPosition as setFavoriteStartingPositionAction,
  clearFavoriteStartingPosition as clearFavoriteStartingPositionAction,
  setMapSource as setMapSourceAction,
  setWebCartographerUrl as setWebCartographerUrlAction,
  CAIRN_BACKUP_MAP_URL,
  FALLBACK_BACKUP_WC_URL,
  WC_DOWN_SNOOZE_UNTIL_LS,
  WC_DOWN_SNOOZE_MS,
  inferWCTileFormat,
} from "@/store/slices/mapView";
import { stitchChunksToBlob } from "@/lib/tops-map-view/stitch-chunks";
import {
  MapViewer,
  type MapStats,
  type MapTileSet,
  type RouteOverlay,
  type ConnectionSegment,
  type WorldLineSegment,
  type WorldPointMarker,
} from "@/components/tops-map-viewer/MapViewer";
import { AdminResolutionPanel } from "@/components/admin/AdminResolutionPanel";
import { MaintenanceChip } from "@/components/other/MaintenanceChip";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Download,
  Home,
  Loader2,
  Maximize2,
  Minimize2,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
} from "lucide-react";
import { Combobox } from "@/components/ui/combobox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  TLGroupingsDrawer,
  type TLGroupingsViewMode,
} from "@/components/tops-map/TLGroupingsDrawer";
import { useTLRoute } from "@/hooks/useTLRoute";
import { useElkWalkable } from "@/hooks/useElkWalkable";
import { useMapLayerTelemetry } from "@/hooks/useMapLayerTelemetry";
import { useBoatFriendlyTLs, useToggleBoatFriendlyTL } from "@/hooks/useBoatFriendlyTLs";
import { SailboatRoutePlannerPanel } from "@/components/tops-map/SailboatRoutePlannerPanel";
import { tlIdForSegment } from "@/lib/routing/tl-routing";
import type { SailboatTL } from "@/lib/sailboat/sailboat-routing";
import { setSailboatFrom, setSailboatPickMode, setSailboatTo } from "@/store/slices/sailboatRoute";
import {
  setRouteFrom,
  setRoutePickMode,
  setRoutePlannerOpen,
  setRoutePlayer,
  setRouteTo,
  hydrateRoutePlannerFromShare,
  setRouteFocusRequest,
  setRouteShowMovementHeatmap,
} from "@/store/slices/routePlanner";
import {
  exitPreview as exitPreviewAction,
  setPickedEpicenter,
} from "@/store/slices/topsMapPreview";
import { PreviewEpicenterOverlay } from "@/components/tops-map/PreviewEpicenterOverlay";
import { ResourcesDrawer } from "@/components/tops-map/ResourcesDrawer";
import { ResourcesOverlayLayer } from "@/components/tops-map/ResourcesOverlayLayer";
import { OceansOverlayLayer } from "@/components/tops-map/OceansOverlayLayer";
import { AuctionHeatmapOverlayLayer } from "@/components/tops-map/AuctionHeatmapOverlayLayer";
import { type AuctionLayer } from "@/components/tops-map/AuctionHeatmapControl";
import { useAuctionSummary } from "@/lib/market/auction";
import { RockStrataOverlayLayer } from "@/components/tops-map/RockStrataOverlayLayer";
import { useRockStrataOverlay } from "@/hooks/useRockStrataOverlay";
import { ClimateOverlayLayer } from "@/components/tops-map/ClimateOverlayLayer";
import { ClimateHoverReadout } from "@/components/tops-map/ClimateHoverReadout";
import { useClimateOverlay } from "@/hooks/useClimateOverlay";
import { TemporalStabilityOverlayLayer } from "@/components/tops-map/TemporalStabilityOverlayLayer";
import { useTemporalStabilityOverlay } from "@/hooks/useTemporalStabilityOverlay";
import { useElevationOverlay } from "@/hooks/useElevationOverlay";
import { ElevationHoverReadout } from "@/components/tops-map/ElevationHoverReadout";
import { useVegetationOverlay } from "@/hooks/useVegetationOverlay";
import { VegetationHoverReadout } from "@/components/tops-map/VegetationHoverReadout";
import { LandmarkManagementCard } from "@/components/tops-map/landmarks/LandmarkManagementCard";
import { useResourcesOverlay } from "@/hooks/useResourcesOverlay";
import { useActiveTranslocators } from "@/hooks/useActiveTranslocators";
import { useRecordedMapFeatures } from "@/hooks/useRecordedMapFeatures";
import { useRapidsOverlay } from "@/hooks/useRapidsOverlay";
import {
  buildRapidsClusterLevels,
  filterRapids,
  withRapidsReach,
  type RapidsViewport,
} from "@/lib/tops-map-view/rapids-clusters";
import { RAPID_REACH_FLOOR_Y } from "@/lib/rapids/reach";
import { buildBrokenTLClusterLevels } from "@/lib/tops-map-view/broken-tl-clusters";
import { filterFixedBrokenTLs } from "@/lib/tops-map-view/broken-tl-fixed";
import { useTraderClaims } from "@/hooks/useTraderClaims";
import { useTraderColors } from "@/hooks/useTraderColors";
import { usePlayerClaims, buildPlayerClaimDensity } from "@/hooks/usePlayerClaims";
import {
  buildWeightedDensity,
  type MovementOverlayData,
} from "@/lib/tops-map-view/movement-overlay";
import {
  useLandmarksOverlay,
  useTranslocatorsOverlay,
  useTradersOverlay,
  useTraderClaimTypesOverlay,
  useTraderClaimEmptyOverlay,
  LANDMARKS_QUERY_KEY,
} from "@/hooks/useOverlayData";
import {
  useWebCartographerLandmarks,
  useWebCartographerTranslocators,
  WebCartographerOverlayError,
} from "@/hooks/useWebCartographerOverlays";
import { notifyWCTileCacheVersion } from "@/lib/tops-map-view/wcTileCache";
import { type TraderType } from "@/lib/tops-map-view/trader-types";
import type { ResourceDeposit } from "@/lib/helpers/api";
import { tlIdFor, useTLGroupings } from "@/lib/routing/tl-groupings";
import { MapStatsHeader } from "@/components/tops-map-viewer/MapStats";
import { SelectedTranslocatorHeader } from "@/components/tops-map-viewer/SelectedTranslocator";
import { ResolutionSelector } from "@/components/tops-map-viewer/ResolutionSelector";
import { FullscreenControlsOverlay } from "@/components/tops-map/FullScreenOverlay";
import { CenterCrosshair } from "@/components/tops-map/CenterCrosshair";
import { AdminTraderAreaPanel } from "@/components/tops-map/AdminTraderAreaPanel";
import { AdminTraderAreaOverlay } from "@/components/tops-map/AdminTraderAreaOverlay";
import { useAdminTraderAreaTool } from "@/hooks/useAdminTraderAreaTool";
import { HomePositionControls } from "@/components/tops-map/HomePositionControls";
import { MapSourceStatus, type MapSourceConnection } from "@/components/tops-map/MapSourceStatus";
import { WebCartographerMapViewer } from "@/components/tops-map/WebCartographerMapViewer";
import { WCOfficialDownDialog } from "@/components/tops-map/WCOfficialDownDialog";
import { useDrawingViewerProps } from "@/components/tops-map/drawing/useDrawingViewerProps";
import { MapDrawingUi } from "@/components/tops-map/drawing/MapDrawingUi";
import { usePlanningBoardAvailable } from "@/components/tops-map/drawing/usePlanningBoardAvailable";
import { useTranslation } from "@/lib/i18n";
import { RoutePlannerPanel } from "@/components/tops-map/RoutePlannerPanel";
import { SiteFinderPanel } from "@/components/tops-map/site-search/SiteFinderPanel";
import { SiteSearchOverlayLayer } from "@/components/tops-map/site-search/SiteSearchOverlayLayer";
import { useSiteSearch } from "@/hooks/useSiteSearch";
import { addSiteAnchors, openSiteSearchPanel, setSitePickAnchor } from "@/store/slices/siteSearch";
import { decodeRouteShareParams, ROUTE_SHARE_PARAM_KEYS } from "@/lib/routing/route-share";
import { GoToDialog } from "@/components/tops-map-viewer/GoToDialog";
import { ExitPreviewButton } from "@/components/tops-map-viewer/ExitPreviewButton";
import { AdvancedLayersSection } from "@/components/tops-map-viewer/AdvancedLayersSection";
import { LayersSection } from "@/components/tops-map-viewer/LayersSection";
import { AdminSelectedDepositBar } from "@/components/tops-map-viewer/AdminSelectedDepositBar";

export function TOPSMapViewPage() {
  const queryClient = useQueryClient();
  const isAdmin = useReduxState("auth.isAdmin");
  const apiKey = useReduxState("auth.apiKey");
  const mapSource = useReduxState("mapView.mapSource");
  const webCartographerUrl = useReduxState("mapView.webCartographerUrl");
  // Tile imagery flag: only the Cairn source has resolution levels and a
  // per-level fetch lifecycle. The WebCartographer path is a thin static
  // tile pyramid loaded directly from the configured remote host.
  const usingWebCartographer = true; // mapSource === "webcartographer";
  // Both `webcartographer` and `cairn` route through the WC viewer; only
  // the base URL and the geojson fetch path (proxied vs direct CORS)
  // differ. The Cairn backup mirror lives on our public bucket, which
  // already serves the live landmarks/translocators/traders geojson with
  // permissive CORS, so we can `fetch()` it without the backend proxy.
  const usingCairnBackup = mapSource === "cairn" && CAIRN_BACKUP_MAP_URL.length > 0;
  const effectiveWcUrl = usingCairnBackup ? CAIRN_BACKUP_MAP_URL : webCartographerUrl;
  // Stock WC exports PNG; the translocator.moe mirror serves WebP. The
  // viewer picks the right extension when building tile URLs so both
  // hosts work without per-tile probing.
  const effectiveTileFormat = useMemo(() => inferWCTileFormat(effectiveWcUrl), [effectiveWcUrl]);
  // Planning-board drawing surface: bridges the `drawing` slice to the viewer.
  const drawingProps = useDrawingViewerProps();
  const planningBoardAvailable = usePlanningBoardAvailable();
  const [searchParams, setSearchParams] = useSearchParams();

  // Snapshot the URL params present on first render. They are *not* the
  // source of truth (panning the map every frame against react-router would
  // be expensive); they only seed the initial level + viewport so a shared
  // link can be opened to the exact same view. Subsequent in-page state
  // changes flow back into the URL via `setSearchParams({ replace: true })`.
  const initialUrlParamsRef = useRef<{
    level: number | null;
    initialView: { centerWorldX: number; centerWorldZ: number; pixelsPerBlock: number } | undefined;
  } | null>(null);
  if (initialUrlParamsRef.current === null) {
    const lvlRaw = searchParams.get("level");
    const xRaw = searchParams.get("x");
    const zRaw = searchParams.get("z");
    const zoomRaw = searchParams.get("zoom");
    const lvl = lvlRaw != null ? Number(lvlRaw) : NaN;
    const x = xRaw != null ? Number(xRaw) : NaN;
    const z = zRaw != null ? Number(zRaw) : NaN;
    const zm = zoomRaw != null ? Number(zoomRaw) : NaN;
    initialUrlParamsRef.current = {
      level: Number.isFinite(lvl) && lvl > 0 ? Math.trunc(lvl) : null,
      initialView:
        Number.isFinite(x) && Number.isFinite(z) && Number.isFinite(zm) && zm > 0
          ? { centerWorldX: x, centerWorldZ: z, pixelsPerBlock: zm }
          : undefined,
    };
  }
  const initialUrlParams = initialUrlParamsRef.current;

  // Auction "trade density" heatmap overlay. Seeded from a `?auction=`
  // deep-link (sell|buy|both|1) so the Auction House "Trade Map" tab can
  // hand off into the full pan/zoom/route-planner map experience. Defaults
  // to off for regular TOPS users so nothing extra loads.
  const [auctionLayer, setAuctionLayer] = useState<AuctionLayer>(() => {
    const a = new URLSearchParams(window.location.search).get("auction");
    if (a === "sell" || a === "buy" || a === "both") return a;
    if (a === "1" || a === "true") return "both";
    return "off";
  });
  const auctionActive = auctionLayer !== "off";
  const { data: auctionSummary } = useAuctionSummary({ enabled: auctionActive });
  const showAuctionSell = auctionLayer === "sell" || auctionLayer === "both";
  const showAuctionBuy = auctionLayer === "buy" || auctionLayer === "both";
  const auctionOpacity = useAppSelector((s) => s.mapView.auctionHeatmapOpacity);

  // Record advanced-layer usage (daily snapshot + per-layer dwell) for the
  // admin "Map Layers" analytics. Signed-in + consent-gated; inert otherwise.
  useMapLayerTelemetry(auctionLayer);

  // Single helper that merges param changes into the existing search string.
  // and replaces the history entry (so panning doesn't fill back-button
  // history). Wrapped in useCallback so it's stable for downstream effects.
  const updateUrlParams = useCallback(
    (updates: Record<string, string | null>) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(updates)) {
            if (v == null) next.delete(k);
            else next.set(k, v);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const setAuctionOpacity = useCallback(
    (next: number) => dispatch(setAuctionHeatmapOpacityAction(next)),
    [dispatch],
  );
  // One-shot rehydrate of a shared route-planner link. Runs in an effect
  // (not during render) so the dispatch and the URL strip don't race
  // with other mount-time effects that read/write `searchParams`. The
  // ref guard makes it idempotent across React Strict Mode double-mounts.
  const shareHydratedRef = useRef(false);
  useEffect(() => {
    if (shareHydratedRef.current) return;
    shareHydratedRef.current = true;
    // Read the URL directly rather than the captured `searchParams`
    // closure, since the effect might run a tick after other URL
    // writers have already shifted the params.
    const liveParams = new URLSearchParams(window.location.search);
    const payload = decodeRouteShareParams(liveParams);
    if (!payload) return;
    dispatch(hydrateRoutePlannerFromShare(payload));
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const k of ROUTE_SHARE_PARAM_KEYS) next.delete(k);
        return next;
      },
      { replace: true },
    );
    // Intentionally a once-on-mount effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Overlay-visibility toggles are persisted in the mapView slice so the
  // user's preference survives reloads and cross-tab navigation.
  const showTranslocators = useAppSelector((s) => s.mapView.showTranslocators);
  const setShowTranslocators = useCallback(
    (next: boolean) => dispatch(setShowTranslocatorsAction(next)),
    [dispatch],
  );
  const showElkConnections = useAppSelector((s) => s.mapView.showElkConnections);
  const setShowElkConnections = useCallback(
    (next: boolean) => dispatch(setShowElkConnectionsAction(next)),
    [dispatch],
  );
  const showLandmarks = useAppSelector((s) => s.mapView.showLandmarks);
  const setShowLandmarks = useCallback(
    (next: boolean) => dispatch(setShowLandmarksAction(next)),
    [dispatch],
  );
  const showServerLandmarks = useAppSelector((s) => s.mapView.showServerLandmarks);
  const setShowServerLandmarks = useCallback(
    (next: boolean) => dispatch(setShowServerLandmarksAction(next)),
    [dispatch],
  );
  const showMisc = useAppSelector((s) => s.mapView.showMisc);
  const setShowMisc = useCallback((next: boolean) => dispatch(setShowMiscAction(next)), [dispatch]);
  const showTerminus = useAppSelector((s) => s.mapView.showTerminus);
  const setShowTerminus = useCallback(
    (next: boolean) => dispatch(setShowTerminusAction(next)),
    [dispatch],
  );
  const showOceans = useAppSelector((s) => s.mapView.showOceans);
  const setShowOceans = useCallback(
    (next: boolean) => dispatch(setShowOceansAction(next)),
    [dispatch],
  );
  // Account-level gate for advanced map controls. When OFF (default),
  // the Oceans overlay image is suppressed regardless of `showOceans`.
  const showAdvancedMapOptions = useAppSelector((s) => s.mapView.showAdvancedMapOptions);
  const oceansVisible = showOceans && showAdvancedMapOptions;

  // Recorded (in-game session export) overlays. Broken translocators are an
  // advanced-only opt-in layer; recorded traders are merged into the standard
  // Traders overlay (see the `showTraders` handling below). Both are sourced
  // from a bundled JSON asset (lazy-loaded via `useRecordedMapFeatures`).
  const showRecordedBrokenTLs = useAppSelector((s) => s.mapView.showRecordedBrokenTLs);
  const setShowRecordedBrokenTLs = useCallback(
    (next: boolean) => dispatch(setShowRecordedBrokenTLsAction(next)),
    [dispatch],
  );
  const recordedBrokenTLsVisible = showRecordedBrokenTLs && showAdvancedMapOptions;

  // Rapids (recorded + generated) — advanced-only opt-in point layer,
  // coloured by claimed state. The assets only load once the toggle is on
  // (see `useRapidsOverlay`); the toggle itself lives in `RapidsControl`.
  const showRapids = useAppSelector((s) => s.mapView.showRapids);
  const rapidsVisible = showRapids && showAdvancedMapOptions;
  // "All trader claims" overlay: the full static claim-box set, coloured by
  // any assigned type. Advanced-only opt-in; the (large) asset + the type
  // overlay only load once the toggle is on.
  const showTraderClaims = useAppSelector((s) => s.mapView.showTraderClaims);
  const setShowTraderClaims = useCallback(
    (next: boolean) => dispatch(setShowTraderClaimsAction(next)),
    [dispatch],
  );
  const traderClaimsVisible = showTraderClaims && showAdvancedMapOptions;
  // Load claim positions + types whenever either the dedicated claims layer OR
  // the Traders layer is on: classified claims render as normal trader markers
  // under Show Traders, so their data must be available there too.
  const showTradersForClaims = useAppSelector((s) => s.mapView.showTraders);
  const claimsDataEnabled = traderClaimsVisible || showTradersForClaims;
  const traderClaimsQuery = useTraderClaims(claimsDataEnabled);
  const traderClaimTypesQuery = useTraderClaimTypesOverlay(claimsDataEnabled);
  const traderClaimEmptyQuery = useTraderClaimEmptyOverlay(claimsDataEnabled);
  // Viewport-culling for the recorded broken-TL overlay: only markers inside
  // the current viewport (plus a margin) are rendered. Fed from MapViewer's
  // already-debounced `onViewportChange`. `viewportBoundsRef` mirrors the
  // latest bounds without a re-render so we can seed the state when the layer
  // is toggled on without an intervening pan.
  const viewportBoundsRef = useRef<RapidsViewport | null>(null);
  const [brokenTLViewportBounds, setBrokenTLViewportBounds] = useState<RapidsViewport | null>(null);
  // Seed / clear the culling bounds when the broken-TL layer toggles on.
  useEffect(() => {
    if (recordedBrokenTLsVisible && viewportBoundsRef.current) {
      setBrokenTLViewportBounds(viewportBoundsRef.current);
    }
  }, [recordedBrokenTLsVisible]);
  // The rapids layer reuses the same shared viewport bounds for culling.
  useEffect(() => {
    if (rapidsVisible && viewportBoundsRef.current) {
      setBrokenTLViewportBounds(viewportBoundsRef.current);
    }
  }, [rapidsVisible]);
  // Viewport-culling bounds for the oceans body overlay (separate state so
  // panning only churns re-renders while that layer is on).
  const [oceansViewportBounds, setOceansViewportBounds] = useState<{
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  } | null>(null);
  // Seed the culling bounds when the oceans layer toggles on.
  useEffect(() => {
    if (oceansVisible && viewportBoundsRef.current) {
      setOceansViewportBounds(viewportBoundsRef.current);
    }
  }, [oceansVisible]);

  // Rock-strata overlay (rockstratafinder mod export). Optional opt-in
  // layer with its own legend filter, debounced re-crop on pan, and a
  // worker-side keep-color filter. State lives in the mapView slice so
  // toggles persist across reloads.
  const showRockStrata = useAppSelector((s) => s.mapView.showRockStrata);
  const setShowRockStrata = useCallback(
    (next: boolean) => dispatch(setShowRockStrataAction(next)),
    [dispatch],
  );
  const rockStrataKind = useAppSelector((s) => s.mapView.rockStrataKind);
  const setRockStrataKind = useCallback(
    (next: "rock" | "geo") => dispatch(setRockStrataKindAction(next)),
    [dispatch],
  );
  const rockStrataKeepCodes = useAppSelector((s) => s.mapView.rockStrataKeepCodes);
  const setRockStrataKeepCodes = useCallback(
    (next: string[] | null) => dispatch(setRockStrataKeepCodesAction(next)),
    [dispatch],
  );
  const rockStrataHalfBlocks = useAppSelector((s) => s.mapView.rockStrataHalfBlocks);
  const setRockStrataHalfBlocks = useCallback(
    (next: number) => dispatch(setRockStrataHalfBlocksAction(next)),
    [dispatch],
  );
  const rockStrataOpacity = useAppSelector((s) => s.mapView.rockStrataOpacity);
  const setRockStrataOpacity = useCallback(
    (next: number) => dispatch(setRockStrataOpacityAction(next)),
    [dispatch],
  );
  // Rock-strata is gated by the same advanced-map-options account toggle
  // as the Oceans overlay: the persisted `showRockStrata` preference is
  // honoured only when advanced options are enabled. When OFF, the
  // overlay image, hook fetches, and the legend/toggle panel are all
  // suppressed without touching the persisted preference.
  const rockStrataVisible = showRockStrata && showAdvancedMapOptions;
  // Viewport center fed into the rock-strata hook so panning regenerates
  // the cropped overlay. Updated only while the layer is enabled to keep
  // re-render churn near zero when it's off.
  const [rockStrataCenter, setRockStrataCenter] = useState<{ x: number; z: number } | null>(null);
  const rockStrataOverlay = useRockStrataOverlay({
    enabled: rockStrataVisible,
    layerKind: rockStrataKind,
    keepCodes: rockStrataKeepCodes,
    halfBlocks: rockStrataHalfBlocks,
    center: rockStrataCenter,
  });

  // Climate overlay (WebCartographer-only). Mutually exclusive with the
  // rock-strata overlay at the slice-reducer level, so we don't need a
  // separate UI guard — only one of the two raster URLs will be set at
  // any given time. State lives in the mapView slice and is gated by
  // `showAdvancedMapOptions` (account preference) so the controls and
  // hook fetches are suppressed for users who haven't opted in.
  const climateSubToggle = useAppSelector((s) => s.mapView.climateSubToggle);
  const climateTempVariant = useAppSelector((s) => s.mapView.climateTempVariant);
  const climateThresholdMode = useAppSelector((s) => s.mapView.climateThresholdMode);
  const climateCropIds = useAppSelector((s) => s.mapView.climateCropIds);
  const climateCustomMin = useAppSelector((s) => s.mapView.climateCustomMin);
  const climateCustomMax = useAppSelector((s) => s.mapView.climateCustomMax);
  const climateAltitudeY = useAppSelector((s) => s.mapView.climateAltitudeY);
  const climateOpacity = useAppSelector((s) => s.mapView.climateOpacity);
  const climateVisible = climateSubToggle !== "off" && showAdvancedMapOptions;
  const climateOverlay = useClimateOverlay({
    enabled: climateVisible,
    subToggle: climateSubToggle,
    tempVariant: climateTempVariant,
    thresholdMode: climateThresholdMode,
    cropIds: climateCropIds,
    customMin: climateCustomMin,
    customMax: climateCustomMax,
    altitudeY: climateAltitudeY,
  });
  // Cursor coords (centered TOPS world space) for the climate hover
  // readout. Mirrored out of WebCartographerMapViewer's internal hover
  // state via `onHoverCoords`.
  const [climateHoverCoords, setClimateHoverCoords] = useState<{ x: number; z: number } | null>(
    null,
  );
  const climateSampleAt = climateOverlay.sampleAt;
  const climateHoverSample = useMemo(() => {
    if (!climateVisible || !climateHoverCoords) return null;
    return climateSampleAt(climateHoverCoords.x, climateHoverCoords.z);
    // `climateAltitudeY` is read via a ref inside `sampleAt`; list it here
    // so the readout re-samples live while the altitude slider is dragged.
  }, [climateVisible, climateHoverCoords, climateSampleAt, climateAltitudeY]);

  // Temporal-stability overlay (WebCartographer-only). Shares the same
  // one-raster-at-a-time exclusivity group as climate + rock-strata at the
  // slice-reducer level, gated by `showAdvancedMapOptions`.
  const stabilityEnabled = useAppSelector((s) => s.mapView.stabilityEnabled);
  const stabilityYSlice = useAppSelector((s) => s.mapView.stabilityYSlice);
  const stabilityOpacity = useAppSelector((s) => s.mapView.stabilityOpacity);
  const stabilityVisible = stabilityEnabled && showAdvancedMapOptions;
  const stabilityOverlay = useTemporalStabilityOverlay({
    enabled: stabilityVisible,
    ySlice: stabilityYSlice,
  });

  // Terrain elevation overlay (WebCartographer-only, Rapids Exporter height
  // map). Same one-raster-at-a-time group as climate/rock-strata/stability.
  // Its hover readout reuses the cursor coords mirrored for climate.
  const elevationEnabled = useAppSelector((s) => s.mapView.elevationEnabled);
  const elevationMode = useAppSelector((s) => s.mapView.elevationMode);
  const elevationBandMin = useAppSelector((s) => s.mapView.elevationBandMin);
  const elevationBandMax = useAppSelector((s) => s.mapView.elevationBandMax);
  const elevationOpacity = useAppSelector((s) => s.mapView.elevationOpacity);
  const elevationVisible = elevationEnabled && showAdvancedMapOptions;
  const elevationOverlay = useElevationOverlay({
    enabled: elevationVisible,
    mode: elevationMode,
    bandMin: elevationBandMin,
    bandMax: elevationBandMax,
  });
  const elevationSampleAt = elevationOverlay.sampleAt;
  const elevationRawReady = elevationOverlay.rawReady;
  const elevationHoverSample = useMemo(() => {
    if (!elevationVisible || !climateHoverCoords || !elevationRawReady) return null;
    return elevationSampleAt(climateHoverCoords.x, climateHoverCoords.z);
  }, [elevationVisible, climateHoverCoords, elevationSampleAt, elevationRawReady]);

  // Forest / vegetation overlay (WebCartographer-only, Vegetation Exporter).
  // Same one-raster-at-a-time group; its hover readout reuses the climate cursor.
  const vegetationEnabled = useAppSelector((s) => s.mapView.vegetationEnabled);
  const vegetationMode = useAppSelector((s) => s.mapView.vegetationMode);
  const vegetationFilterEnabled = useAppSelector((s) => s.mapView.vegetationFilterEnabled);
  const vegetationMin = useAppSelector((s) => s.mapView.vegetationMin);
  const vegetationMax = useAppSelector((s) => s.mapView.vegetationMax);
  const vegetationWoods = useAppSelector((s) => s.mapView.vegetationWoods);
  const vegetationOpacity = useAppSelector((s) => s.mapView.vegetationOpacity);
  const vegetationVisible = vegetationEnabled && showAdvancedMapOptions;
  const vegetationOverlay = useVegetationOverlay({
    enabled: vegetationVisible,
    mode: vegetationMode,
    filterEnabled: vegetationFilterEnabled,
    min: vegetationMin,
    max: vegetationMax,
    woods: vegetationWoods,
  });
  const vegetationSampleAt = vegetationOverlay.sampleAt;
  const vegetationRawReady = vegetationOverlay.rawReady;
  const vegetationHoverSample = useMemo(() => {
    if (!vegetationVisible || !climateHoverCoords || !vegetationRawReady) return null;
    return vegetationSampleAt(climateHoverCoords.x, climateHoverCoords.z);
  }, [vegetationVisible, climateHoverCoords, vegetationSampleAt, vegetationRawReady]);

  // Fullscreen mode (local, not persisted): hides the page chrome and renders
  // the map at viewport size with floating control panels.
  // const [isFullscreen, setIsFullscreen] = useState(false);
  const isFullscreen = useReduxState("mapView.isFullscreen");
  // Center crosshair hides together with the fullscreen "Hide controls" toggle.
  const controlsCollapsed = useReduxState("mapView.fullscreenControlsCollapsed");
  // Player-claims overlay (fullscreen-only): a claim-concentration heatmap
  // (density mode) or an owner-name filter (search mode). Advanced-only
  // opt-in; the bundled JSON only loads once visible, and the density raster
  // is precomputed once so panning stays cheap.
  const showPlayerClaims = useAppSelector((s) => s.mapView.showPlayerClaims);
  const playerClaimsMode = useAppSelector((s) => s.mapView.playerClaimsMode);
  const playerClaimsSearch = useAppSelector((s) => s.mapView.playerClaimsSearch);
  const playerClaimsOpacity = useAppSelector((s) => s.mapView.playerClaimsOpacity);
  const playerClaimsVisible = showPlayerClaims && showAdvancedMapOptions;
  const playerClaimsQuery = usePlayerClaims(playerClaimsVisible);
  const playerClaimDensity = useMemo(() => {
    if (!playerClaimsVisible || playerClaimsMode !== "density") return null;
    // Drop claims within 1000 blocks of spawn (centres are spawn-relative, so
    // spawn is 0,0) — the dense spawn cluster otherwise dominates the ramp.
    const R2 = 1000 * 1000;
    const claims = (playerClaimsQuery.data ?? []).filter((c) => c.x * c.x + c.z * c.z > R2);
    const built = buildPlayerClaimDensity(claims);
    return built ? { ...built, opacity: playerClaimsOpacity } : null;
  }, [playerClaimsVisible, playerClaimsMode, playerClaimsQuery.data, playerClaimsOpacity]);
  const playerClaimMarkers = useMemo(() => {
    if (!playerClaimsVisible) return undefined;
    if (playerClaimsMode === "all") return playerClaimsQuery.data ?? undefined;
    if (playerClaimsMode !== "search") return undefined;
    const q = playerClaimsSearch.trim().toLowerCase();
    if (!q) return undefined;
    return (playerClaimsQuery.data ?? []).filter((c) => c.owner.toLowerCase().includes(q));
  }, [playerClaimsVisible, playerClaimsMode, playerClaimsSearch, playerClaimsQuery.data]);
  const playerClaimLabelMode = playerClaimsMode === "all" ? "hover" : "always";
  // Animated cosmos background behind the map tiles. User-toggleable from
  // the AccountPage Appearance card; persisted in localStorage.
  const starfieldEnabled = useReduxState("mapView.starfieldEnabled");
  // "Emphasize recently added TLs" augments the favourites filter. When ON, the
  // visible TL set is the union of (active grouping members) and TLs whose
  // `meta.addedAt` falls inside RECENT_TL_WINDOW_MS — so a user can keep
  // their favourite groupings *and* still see freshly contributed segments
  // from the community.
  const showRecentlyAddedTLsRaw = useAppSelector((s) => s.mapView.showRecentlyAdded);
  // WebCartographer's geojson exports don't carry an `addedAt` timestamp, so
  // the "recently added" augmentation has no signal to work with there.
  // Force-off in WC mode (the toggle UI is also hidden) without touching
  // the persisted preference, so it comes back when switching to cairn.
  const showRecentlyAddedTLs = showRecentlyAddedTLsRaw; // && !usingWebCartographer;
  const toggleShowRecentlyAddedTLs = useCallback(
    () => dispatch(toggleShowRecentlyAddedAction()),
    [dispatch],
  );

  // Cursor-radius cull preference \u2014 when on, the WC viewer only renders
  // TLs near the mouse plus any TLs in active / being-edited groupings.
  // Lets the page stay snappy with thousands of TL pairs visible.
  const showTLsInRadius = useAppSelector((s) => s.mapView.showTLsInRadius);
  const tlRadiusBlocks = useAppSelector((s) => s.mapView.tlRadiusBlocks);

  const [selectedTranslocator, setSelectedTranslocator] = useState<WorldLineSegment | null>(null);
  // When pinned, the displayed TL info stays put even if the user left-clicks
  // empty space. Cleared by clicking the pin icon, or by clicking any other TL
  // (which then becomes the new selection — pinned only if right-clicked).
  const [translocatorPinned, setTranslocatorPinned] = useState(false);
  const [landmarkSearch, setLandmarkSearch] = useState("");
  const [landmarkFocusPoint, setLandmarkFocusPoint] = useState<
    { x: number; z: number } | undefined
  >(undefined);
  // Optional world-space span the viewer should fit when flying to the
  // current focus point. Set by the route planner so long TL pairs zoom
  // out enough to keep both endpoints in frame; landmark search and
  // "jump home" leave this `undefined` to use the viewer's default zoom.
  const [landmarkFocusSpanBlocks, setLandmarkFocusSpanBlocks] = useState<number | undefined>(
    undefined,
  );
  const [goToDialogOpen, setGoToDialogOpen] = useState(false);
  const [goToXInput, setGoToXInput] = useState("");
  const [goToZInput, setGoToZInput] = useState("");
  const [goToError, setGoToError] = useState<string | null>(null);

  // The route planner publishes a "fly here" request via Redux whenever the
  // user clicks the locate icon on a leg row. We mirror it into the shared
  // `landmarkFocusPoint` state so the MapViewer's existing focus-on-change
  // animation fires — no extra prop wiring needed.
  const routeFocusRequest = useAppSelector((s) => s.routePlanner.focusRequest);
  useEffect(() => {
    if (!routeFocusRequest) return;
    setLandmarkFocusSpanBlocks(routeFocusRequest.spanBlocks);
    setLandmarkFocusPoint({ x: routeFocusRequest.x, z: routeFocusRequest.z });
  }, [routeFocusRequest]);

  // Persisted, etag-aware overlay loaders. React Query handles dedupe,
  // persistence (via the global persister), and re-fetch when the URL
  // endpoint reports either a new etag or an expired window.
  const landmarksQuery = useLandmarksOverlay();
  const translocatorsQuery = useTranslocatorsOverlay();
  const tradersQuery = useTradersOverlay();
  // Effective per-type trader colors (defaults + user Preferences overrides).
  const traderColors = useTraderColors();
  // When the WebCartographer source is selected we fetch translocators and
  // landmarks from the WC host's own geojson exports instead of using ours.
  // Our backend landmarks are still loaded so we can surface Terminus
  // teleporters and Server spawn points (WC has no Terminus concept and
  // usually exports only a single "Spawn" Server landmark). Traders always
  // come from the backend regardless of map source.
  const wcTranslocatorsQuery = useWebCartographerTranslocators(
    effectiveWcUrl,
    usingWebCartographer,
    usingCairnBackup,
  );
  const wcLandmarksQuery = useWebCartographerLandmarks(
    effectiveWcUrl,
    usingWebCartographer,
    usingCairnBackup,
  );
  // Notify the WC tile service worker whenever the upstream content
  // version changes. We treat the combined `Last-Modified` of the
  // landmarks + translocators exports as a proxy for "the WC server
  // re-ran its world export" — when a re-export happens the rendered
  // tile pyramid is regenerated alongside the geojson, so the cache
  // should be wiped. Including `webCartographerUrl` ensures switching
  // hosts also invalidates so we never serve cached tiles from a
  // different world under the same key.
  const wcTranslocatorsLastModified = wcTranslocatorsQuery.data?.lastModified ?? null;
  const wcLandmarksLastModified = wcLandmarksQuery.data?.lastModified ?? null;
  const wcTileCacheEnabled = useReduxState("mapView.wcTileCacheEnabled");
  useEffect(() => {
    if (!wcTileCacheEnabled) return;
    if (!usingWebCartographer || !effectiveWcUrl) return;
    if (!wcTranslocatorsLastModified && !wcLandmarksLastModified) return;
    const version = `${effectiveWcUrl}|${wcTranslocatorsLastModified ?? ""}|${wcLandmarksLastModified ?? ""}`;
    notifyWCTileCacheVersion(version);
  }, [
    wcTileCacheEnabled,
    usingWebCartographer,
    effectiveWcUrl,
    wcTranslocatorsLastModified,
    wcLandmarksLastModified,
  ]);

  // ── "Official WebCartographer is down" prompt ────────────────────────────
  // When the proxied geojson fetch bubbles a 5xx from the upstream host,
  // surface a modal offering to swap to the Cairn backup mirror. Snooze
  // state is persisted to localStorage so a brief outage doesn't keep
  // re-nagging the user after a soft refresh.
  const [wcDownOpen, setWcDownOpen] = useState(false);
  const wcUpstreamStatus = useMemo<number | null>(() => {
    if (mapSource !== "webcartographer") return null;
    for (const q of [wcTranslocatorsQuery, wcLandmarksQuery]) {
      const err = q.error;
      if (err instanceof WebCartographerOverlayError && err.status >= 500) {
        return err.status;
      }
      // Overlays were rescued by an R2 snapshot, but the upstream host itself
      // is failing — its tiles are likely down too, so still offer the switch.
      const backupStatus = q.data?.backup?.upstreamStatus;
      if (backupStatus != null && backupStatus >= 500) return backupStatus;
    }
    return null;
  }, [mapSource, wcTranslocatorsQuery, wcLandmarksQuery]);
  // Oldest snapshot timestamp among overlays currently served from an R2
  // backup (`undefined` = all live).
  const wcBackupTakenAt = useMemo<string | null | undefined>(() => {
    const takenAts = [wcTranslocatorsQuery, wcLandmarksQuery]
      .map((q) => q.data?.backup)
      .filter((b): b is NonNullable<typeof b> => b != null)
      .map((b) => b.takenAt);
    if (takenAts.length === 0) return undefined;
    const known = takenAts.filter((t): t is string => t != null).sort();
    return known[0] ?? null;
  }, [wcTranslocatorsQuery, wcLandmarksQuery]);
  // Live reachability of the active map source for the header status chip.
  // Prioritise a hard error (e.g. a proxied 502) so we never falsely claim
  // "Connected"; otherwise show "Connected" only once both overlay fetches
  // have actually resolved, and "Connecting" during the initial load.
  const wcConnectionStatus = useMemo<MapSourceConnection>(() => {
    const queries = [wcTranslocatorsQuery, wcLandmarksQuery];
    if (queries.some((q) => q.isError)) return "down";
    if (queries.every((q) => q.isSuccess)) {
      return wcBackupTakenAt !== undefined ? "backup" : "connected";
    }
    return "connecting";
  }, [wcTranslocatorsQuery, wcLandmarksQuery, wcBackupTakenAt]);
  useEffect(() => {
    if (wcUpstreamStatus == null) {
      setWcDownOpen(false);
      return;
    }
    let snoozedUntil = 0;
    try {
      const raw = window.localStorage.getItem(WC_DOWN_SNOOZE_UNTIL_LS);
      const n = raw ? Number(raw) : 0;
      if (Number.isFinite(n)) snoozedUntil = n;
    } catch {
      // localStorage can throw in private-mode Safari etc. — fail open.
    }
    if (Date.now() < snoozedUntil) return;
    setWcDownOpen(true);
  }, [wcUpstreamStatus]);
  const handleSwitchToBackup = useCallback(() => {
    if (CAIRN_BACKUP_MAP_URL.length > 0) {
      // Dedicated Cairn mirror is configured — swap to that tab so the
      // overlay hooks pick up the direct-CORS fetch path.
      dispatch(setMapSourceAction("cairn"));
    } else {
      // No Cairn host configured: fall back to the public translocator.moe
      // mirror via the proxy. Stay on the WebCartographer tab so the
      // overlay hooks keep going through `/api/webcartographer/geojson`
      // (translocator.moe doesn't expose CORS, so a direct fetch would
      // fail). The viewer infers the WebP tile extension from the
      // hostname automatically.
      dispatch(setMapSourceAction("webcartographer"));
      dispatch(setWebCartographerUrlAction(FALLBACK_BACKUP_WC_URL));
    }
    setWcDownOpen(false);
    try {
      window.localStorage.removeItem(WC_DOWN_SNOOZE_UNTIL_LS);
    } catch {
      /* ignore */
    }
  }, [dispatch]);
  const handleSnoozeWcDown = useCallback(() => {
    setWcDownOpen(false);
    try {
      window.localStorage.setItem(WC_DOWN_SNOOZE_UNTIL_LS, String(Date.now() + WC_DOWN_SNOOZE_MS));
    } catch {
      /* ignore */
    }
  }, []);

  const backendLandmarks = landmarksQuery.data?.data;
  const allLandmarks = useMemo<WorldPointMarker[] | undefined>(
    () =>
      mergeLandmarks({
        usingWebCartographer,
        backendLandmarks,
        wcLandmarks: wcLandmarksQuery.data?.data,
      }),
    [usingWebCartographer, wcLandmarksQuery.data, backendLandmarks],
  );
  // Single source of truth for the TL set we draw + route against. In WC
  // mode this merges the external snapshot with any recently-contributed
  // backend TLs (see `useActiveTranslocators` + `TOPS_MAP_LAST_UPDATE`).
  const { segments: activeTranslocators } = useActiveTranslocators();
  const allTranslocators = activeTranslocators ?? undefined;
  const allTraders = tradersQuery.data?.data;
  // "Landmarks found" excludes Terminus — Terminus is surfaced via its own
  // toggle/count below.
  const landmarkCount = useMemo(
    () => (allLandmarks ?? []).filter((p) => p.kind !== "Terminus").length,
    [allLandmarks],
  );
  const terminusCount = useMemo(
    () => (allLandmarks ?? []).filter((p) => p.kind === "Terminus").length,
    [allLandmarks],
  );
  // Server-kind lore POIs excluding the permanent "Spawn" anchor. Drives
  // the badge next to the fullscreen "Server landmarks" toggle.
  const serverLandmarkCount = useMemo(
    () =>
      (allLandmarks ?? []).filter(
        (p) => p.kind === "Server" && (p.label ?? "").trim().toLowerCase() !== "spawn",
      ).length,
    [allLandmarks],
  );
  // "Misc" waypoints are hidden by default and come only from the
  // WebCartographer export; they're kept out of `allLandmarks` (see
  // `mergeLandmarks`) and surfaced through a dedicated toggle + search.
  const miscLandmarks = useMemo<WorldPointMarker[]>(
    () =>
      usingWebCartographer
        ? (wcLandmarksQuery.data?.data ?? []).filter((p) => p.kind === "Misc")
        : [],
    [usingWebCartographer, wcLandmarksQuery.data],
  );
  const miscCount = miscLandmarks.length;
  const translocatorCount = allTranslocators?.length ?? 0;
  // Claims assigned a (non-empty) trader type in trader_claim_types.json are
  // surfaced as trader markers too, so fold their count into the trader total.
  const claimTypeCount = useMemo(
    () => Object.keys(traderClaimTypesQuery.data?.data ?? {}).length,
    [traderClaimTypesQuery.data],
  );
  const traderCount = (allTraders?.length ?? 0) + claimTypeCount;
  const showTraders = useAppSelector((s) => s.mapView.showTraders);
  const setShowTraders = useCallback(
    (next: boolean) => dispatch(setShowTradersAction(next)),
    [dispatch],
  );
  const traderTypeFilter = useAppSelector((s) => s.mapView.traderTypeFilter);
  const traderTypeFilterSet = useMemo(() => new Set<string>(traderTypeFilter), [traderTypeFilter]);
  const toggleTraderType = useCallback(
    (t: TraderType) => dispatch(toggleTraderTypeFilterAction(t)),
    [dispatch],
  );
  // Recorded traders are merged into the standard Traders overlay, so the
  // bundled asset is loaded whenever Traders are shown (or the broken-TL
  // layer is on). Deduped against the official traders in `landmarkPoints`.
  const recordedFeaturesQuery = useRecordedMapFeatures(recordedBrokenTLsVisible || showTraders);
  const recordedFeatures = recordedFeaturesQuery.data;
  // Recorded broken TLs that haven't been repaired since the export — a TL
  // colocated with a working TL endpoint is already fixed, so it's hidden.
  const unfixedBrokenTLs = useMemo(
    () =>
      recordedFeatures
        ? filterFixedBrokenTLs(recordedFeatures.brokenTLs, allTranslocators)
        : undefined,
    [recordedFeatures, allTranslocators],
  );
  // Zoomed-out cluster levels for the broken-TL layer; only built while it's on.
  const brokenTLClusterLevels = useMemo(
    () =>
      recordedBrokenTLsVisible && unfixedBrokenTLs
        ? buildBrokenTLClusterLevels(unfixedBrokenTLs)
        : null,
    [recordedBrokenTLsVisible, unfixedBrokenTLs],
  );

  // Rapids (advanced-only, own toggle): recorded + generated, merged in the
  // hook. Filters apply here so toggling them never refetches, and the
  // zoomed-out cluster levels are rebuilt only when the filtered set changes.
  const rapidsQuery = useRapidsOverlay(rapidsVisible);
  const rapidsShowPredicted = useAppSelector((s) => s.mapView.rapidsShowPredicted);
  const rapidsMinLikelihood = useAppSelector((s) => s.mapView.rapidsMinLikelihood);
  const rapidsShowClaimed = useAppSelector((s) => s.mapView.rapidsShowClaimed);
  const rapidsShowReach = useAppSelector((s) => s.mapView.rapidsShowReach);
  const rapidsReachMode = useAppSelector((s) => s.mapView.rapidsReachMode);
  const rapidsReachMinY = useAppSelector((s) => s.mapView.rapidsReachMinY);
  const rapidsReachTargetY = !rapidsShowReach
    ? null
    : rapidsReachMode === "elevation"
      ? rapidsReachMinY
      : RAPID_REACH_FLOOR_Y;
  const rapidsMarkers = useMemo(() => {
    if (!rapidsQuery.data) return undefined;
    const filtered = filterRapids(rapidsQuery.data.markers, {
      showPredicted: rapidsShowPredicted,
      minLikelihood: rapidsMinLikelihood,
      showClaimed: rapidsShowClaimed,
    });
    return rapidsReachTargetY == null ? filtered : withRapidsReach(filtered, rapidsReachTargetY);
  }, [rapidsQuery.data, rapidsShowPredicted, rapidsMinLikelihood, rapidsShowClaimed, rapidsReachTargetY]);
  const rapidsClusterLevels = useMemo(
    () => (rapidsMarkers ? buildRapidsClusterLevels(rapidsMarkers) : null),
    [rapidsMarkers],
  );

  // Favorite TL groupings (local-only). The groupings themselves persist via
  // `useTLGroupings`; view-mode + active-selection live in the Redux
  // mapView slice (which preloaded them from localStorage on store
  // construction). Selectors keep this component re-rendering only when
  // those specific fields change.
  const groupingsStore = useTLGroupings();
  const [groupingsOpen, setGroupingsOpen] = useState(false);
  const openGroupings = useCallback(() => setGroupingsOpen(true), []);
  const groupingsViewMode = useAppSelector((s) => s.mapView.groupingsViewMode);
  const setGroupingsViewMode = useCallback(
    (mode: TLGroupingsViewMode) => dispatch(setGroupingsViewModeAction(mode)),
    [dispatch],
  );
  const activeGroupingIdsArray = useAppSelector((s) => s.mapView.activeGroupingIds);
  // Many call sites want O(1) `.has()` lookups; memoise a Set view derived
  // from the slice array. The Set identity changes only when the array
  // reference does (i.e. on dispatch), keeping downstream effects stable.
  const activeGroupingIds = useMemo(
    () => new Set<string>(activeGroupingIdsArray),
    [activeGroupingIdsArray],
  );
  const setActiveGroupingIds = useCallback(
    (next: Set<string> | ((prev: Set<string>) => Set<string>)) => {
      const resolved =
        typeof next === "function" ? next(new Set<string>(activeGroupingIdsArray)) : next;
      dispatch(setActiveGroupingIdsAction(Array.from(resolved)));
    },
    [dispatch, activeGroupingIdsArray],
  );
  const [editingGroupingId, setEditingGroupingId] = useState<string | null>(null);

  // Resources overlay (admin-only). The hook is inert when `enabled` is false.
  const resourcesOverlay = useResourcesOverlay({ enabled: false });
  const [resourcesDrawerOpen, setResourcesDrawerOpen] = useState(false);
  const [selectedDeposit, setSelectedDeposit] = useState<ResourceDeposit | null>(null);

  // Favorite "home" position — persisted in the mapView slice so it survives
  // reload + cross-tab. Used as the initial viewport when the URL has no
  // explicit x/z, and reachable on demand via the Home button.
  const favoriteStartingPosition = useAppSelector((s) => s.mapView.favoriteStartingPosition);
  const setFavoriteStartingPosition = useCallback(
    (pos: { x: number; z: number; zoom?: number } | null) =>
      dispatch(setFavoriteStartingPositionAction(pos)),
    [dispatch],
  );
  const clearFavoriteStartingPosition = useCallback(
    () => dispatch(clearFavoriteStartingPositionAction()),
    [dispatch],
  );
  // Most recently reported viewport center (from MapViewer's onViewportChange).
  // Kept in a ref so handlers can capture "set current view as home" without
  // re-rendering on every pan.
  const lastViewportRef = useRef<{
    centerWorldX: number;
    centerWorldZ: number;
    pixelsPerBlock: number;
  } | null>(null);
  // Snapshot of the favorite position frozen at first render — used as the
  // one-shot `initialView` seed for MapViewer when the URL has no explicit
  // x/z. Subsequent changes to the favorite don't reseed the viewport.
  const favoriteInitialViewRef = useRef<
    { centerWorldX: number; centerWorldZ: number; pixelsPerBlock: number } | undefined
  >(
    favoriteStartingPosition
      ? {
          centerWorldX: favoriteStartingPosition.x,
          centerWorldZ: favoriteStartingPosition.z,
          pixelsPerBlock: favoriteStartingPosition.zoom ?? 1,
        }
      : undefined,
  );

  const toggleActiveGrouping = useCallback(
    (id: string) => {
      dispatch(toggleActiveGroupingAction(id));
    },
    [dispatch],
  );

  // Stop editing if the grouping disappears (e.g. deleted from the drawer).
  useEffect(() => {
    if (editingGroupingId == null) return;
    if (!groupingsStore.groupings.some((g) => g.id === editingGroupingId)) {
      setEditingGroupingId(null);
    }
  }, [editingGroupingId, groupingsStore.groupings]);

  // Drop any active ids that no longer correspond to a stored grouping.
  useEffect(() => {
    setActiveGroupingIds((prev) => {
      const valid = new Set(groupingsStore.groupings.map((g) => g.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [groupingsStore.groupings]);

  // Auto-enable the translocator overlay when the user enters edit mode —
  // otherwise there'd be nothing to click on.
  useEffect(() => {
    if (editingGroupingId != null && !showTranslocators) setShowTranslocators(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingGroupingId]);

  // Drop the cached landmarks payload so the next render re-fetches the
  // file. React Query handles dedupe + persistence; the new etag from the
  // URL endpoint will skip the actual GET if the file body is unchanged.
  const reloadLandmarks = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: [...LANDMARKS_QUERY_KEY] });
  }, [queryClient]);

  // Translocator segments to render. When the overlay is on we use the
  // full set; otherwise we expose an empty array so the groupings drawer
  // still has the data via `allTranslocators` directly.
  const translocatorSegments = allTranslocators ?? [];

  // ── Sailboat route planner state (declared early so TL-click handling,
  //    the radius cull, and segment colouring can all reference it) ─────────
  const { idSet: boatFriendlyIdSet } = useBoatFriendlyTLs();
  const toggleBoatTL = useToggleBoatFriendlyTL();
  const sailboatPickMode = useAppSelector((s) => s.sailboatRoute.pickMode);
  const boatTLEditMode = useAppSelector((s) => s.sailboatRoute.boatTLEditMode);
  const sailboatRouteResult = useAppSelector((s) => s.sailboatRoute.route);

  // Boat-friendly TLs (both endpoints) for the routing engine's portals.
  const boatTLs = useMemo<SailboatTL[]>(() => {
    if (boatFriendlyIdSet.size === 0) return [];
    const out: SailboatTL[] = [];
    for (const seg of translocatorSegments) {
      const id = tlIdForSegment(seg);
      if (boatFriendlyIdSet.has(id)) {
        out.push({ id, a: { x: seg.x1, z: seg.z1 }, b: { x: seg.x2, z: seg.z2 } });
      }
    }
    return out;
  }, [boatFriendlyIdSet, translocatorSegments]);

  // Raw-order ids (matching the viewer's segment keys) of boat-friendly TLs,
  // so they can be force-shown past the radius cull and tinted a boat colour.
  const boatFriendlyRawIds = useMemo(() => {
    const ids = new Set<string>();
    if (boatFriendlyIdSet.size === 0) return ids;
    for (const seg of translocatorSegments) {
      if (boatFriendlyIdSet.has(tlIdForSegment(seg))) ids.add(tlIdFor(seg));
    }
    return ids;
  }, [boatFriendlyIdSet, translocatorSegments]);

  // The computed route as a world-space polyline for the overlay (carrying
  // terrain/tunnel/TL flags so land crossings render dotted/dashed).
  const waterRoutePoints = useMemo(() => {
    if (!sailboatRouteResult?.found || sailboatRouteResult.waypoints.length < 2) return null;
    return sailboatRouteResult.waypoints.map((w) => ({
      x: w.x,
      z: w.z,
      terrain: w.terrain,
      tl: w.tl,
      tunnel: w.tunnel,
    }));
  }, [sailboatRouteResult]);

  // Sailboat endpoint pins (shown on the map while picking / after a route).
  const sailboatFrom = useAppSelector((s) => s.sailboatRoute.from);
  const sailboatTo = useAppSelector((s) => s.sailboatRoute.to);
  const sailboatOpen = useAppSelector((s) => s.sailboatRoute.isOpen);
  const sailboatDebugTiles = useAppSelector((s) => s.sailboatRoute.debugTiles);
  const sailboatScannedTiles = useAppSelector((s) => s.sailboatRoute.scannedTiles);
  const sailboatScannedTilesZoom = useAppSelector((s) => s.sailboatRoute.scannedTilesZoom);
  const sailboatScannedTileSet = useMemo(
    () => new Set(sailboatScannedTiles),
    [sailboatScannedTiles],
  );
  const waterRouteFrom = useMemo(
    () => (sailboatOpen && sailboatFrom ? sailboatFrom.point : null),
    [sailboatOpen, sailboatFrom],
  );
  const waterRouteTo = useMemo(
    () => (sailboatOpen && sailboatTo ? sailboatTo.point : null),
    [sailboatOpen, sailboatTo],
  );

  const statsQuery = useQuery<TopsMapStatsResponse>({
    queryKey: ["tops-map-stats"],
    queryFn: getTopsMapStats,
    staleTime: STALE_TIME,
    gcTime: 7 * 24 * 60 * 60 * 1000,
    // Always re-validate on page (re)load so the user sees fresh stats /
    // resolutions if anything changed server-side, while still rendering
    // the persisted cached payload immediately.
    refetchOnMount: "always",
    enabled: Boolean(apiKey),
    meta: { persist: true },
  });

  // Resolution selection. Defaults to whatever the user picked last, falling
  // back to the server-recommended default level.
  const completedLevels = useMemo(
    () =>
      (statsQuery.data?.resolutions ?? [])
        .filter((r) => r.status === "complete")
        .map((r) => r.level)
        .sort((a, b) => a - b),
    [statsQuery.data?.resolutions],
  );

  // Selected level lives in the mapView slice so cross-tab sync + central
  // persistence apply. URL parameter still wins on first paint and is
  // re-applied on each change below.
  const selectedLevel = useAppSelector((s) => s.mapView.selectedLevel);
  const setSelectedLevel = useCallback(
    (level: number | null) => dispatch(setSelectedLevelAction(level)),
    [dispatch],
  );
  // If a `?level=` query param was provided on the *initial* navigation,
  // override whatever the slice loaded from storage so deep links win.
  const initialLevelAppliedRef = useRef(false);
  useEffect(() => {
    if (initialLevelAppliedRef.current) return;
    initialLevelAppliedRef.current = true;
    if (initialUrlParams.level != null && initialUrlParams.level !== selectedLevel) {
      setSelectedLevel(initialUrlParams.level);
    }
    // Intentional one-shot: only applies the URL value at mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pick a sensible level once the resolution list is known.
  useEffect(() => {
    if (!statsQuery.data) return;
    if (completedLevels.length === 0) {
      setSelectedLevel(null);
      return;
    }
    const desired =
      selectedLevel ?? statsQuery.data.default_level ?? completedLevels[completedLevels.length - 1];
    if (desired && completedLevels.includes(desired)) {
      if (selectedLevel !== desired) setSelectedLevel(desired);
      return;
    }
    // Fall back to nearest lower available level, else lowest available.
    const lower = completedLevels.filter((l) => l <= (desired ?? 0));
    const next = lower.length > 0 ? Math.max(...lower) : completedLevels[0];
    setSelectedLevel(next);
  }, [completedLevels, statsQuery.data, selectedLevel, setSelectedLevel]);

  // Mirror selected level into the URL so the page is shareable. Persistence
  // itself is handled by the slice's reducer subscriber.
  useEffect(() => {
    if (selectedLevel != null) {
      updateUrlParams({ level: String(selectedLevel) });
    }
  }, [selectedLevel, updateUrlParams]);

  // Mirror viewport pan/zoom into the URL (debounced inside MapViewer). World
  // coords are rounded to whole blocks; the on-screen scale is kept to a few
  // decimals so the share is reproducible without bloating the URL.
  //
  // We pull `reportViewport` out of the resources hook into a stable ref so
  // the callback identity doesn't change every time the hook re-renders
  // (the hook returns a fresh object literal each render — depending on the
  // whole object would otherwise create an infinite report→fetch→setState→
  // re-render loop that hammers the deposits endpoint).
  const reportResourcesViewport = resourcesOverlay.reportViewport;
  const reportResourcesViewportRef = useRef(reportResourcesViewport);
  useEffect(() => {
    reportResourcesViewportRef.current = reportResourcesViewport;
  }, [reportResourcesViewport]);
  const handleViewportChange = useCallback(
    (info: {
      centerWorldX: number;
      centerWorldZ: number;
      pixelsPerBlock: number;
      worldMinX: number;
      worldMaxX: number;
      worldMinZ: number;
      worldMaxZ: number;
    }) => {
      lastViewportRef.current = {
        centerWorldX: info.centerWorldX,
        centerWorldZ: info.centerWorldZ,
        pixelsPerBlock: info.pixelsPerBlock,
      };
      // Cache the visible world rectangle for viewport-culled overlays. The
      // ref update is free (no re-render); we only push it into state (which
      // drives the broken-TL cull) while that layer is on, to avoid churning
      // re-renders on every pan when it's off. MapViewer already debounces
      // this callback (~300ms) so no extra debounce is needed here.
      const bounds = {
        minX: info.worldMinX,
        maxX: info.worldMaxX,
        minZ: info.worldMinZ,
        maxZ: info.worldMaxZ,
        pixelsPerBlock: info.pixelsPerBlock,
      };
      viewportBoundsRef.current = bounds;
      if (recordedBrokenTLsVisible || rapidsVisible) {
        setBrokenTLViewportBounds(bounds);
      }
      if (oceansVisible) {
        setOceansViewportBounds(bounds);
      }
      // Feed the rock-strata hook only while the overlay is on; setting
      // state every pan when the layer is off would just churn re-renders.
      if (rockStrataVisible) {
        setRockStrataCenter({ x: info.centerWorldX, z: info.centerWorldZ });
      }
      updateUrlParams({
        x: String(Math.round(info.centerWorldX)),
        z: String(Math.round(info.centerWorldZ)),
        zoom: info.pixelsPerBlock.toFixed(4),
      });
      // Notify resources hook so it can debounce-fetch deposits for the
      // visible bounding box. No-op when not admin / no bundle active.
      reportResourcesViewportRef.current({
        worldMinX: info.worldMinX,
        worldMaxX: info.worldMaxX,
        worldMinZ: info.worldMinZ,
        worldMaxZ: info.worldMaxZ,
      });
    },
    [updateUrlParams, rockStrataVisible, recordedBrokenTLsVisible, rapidsVisible, oceansVisible],
  );

  const levelInfoQuery = useQuery<TopsMapLevelChunks>({
    queryKey: ["tops-map-level", selectedLevel],
    queryFn: () => {
      if (selectedLevel == null) {
        throw new Error("No resolution level available yet");
      }
      return getTopsMapLevel(selectedLevel);
    },
    // Reuse the persisted cached URLs while they're still valid; refresh a
    // couple of minutes before R2's signature expires. React Query auto-fetches
    // when an enabled query has stale data, so when staleTime returns 0 (URLs
    // already expired) we get exactly one refetch on mount; when it returns a
    // positive value we serve the persisted entry with no network call.
    staleTime: ({ state }) => levelInfoStaleTimeMs(state.data as TopsMapLevelChunks | undefined),
    gcTime: 7 * 24 * 60 * 60 * 1000,
    // Always re-validate on page (re)load. The cached payload still renders
    // immediately (so a server outage stays viewable for the lifetime of the
    // signed URLs); this just kicks off a background refresh so any newly
    // contributed tiles show up on reload.
    refetchOnMount: "always",
    meta: { persist: true },
    enabled: !usingWebCartographer,
  });

  const tileSet = useMemo(() => {
    const info = levelInfoQuery.data;
    if (!info) return null;
    // Cached data with already-expired URLs would render as a blank map
    // (every <img> 403s against R2). Treat it as missing so the user sees
    // the loading state until the background refetch arrives.
    if (isLevelInfoExpired(info)) return null;
    return levelToTileSet(info);
  }, [levelInfoQuery.data]);

  // Display the currently selected level's generation time from already
  // loaded query payloads. No extra request is needed.
  const selectedLevelGeneratedAt = useMemo(() => {
    const fromLevelInfo = levelInfoQuery.data?.generated_at;
    if (fromLevelInfo) return fromLevelInfo;
    if (selectedLevel == null) return null;
    const match = statsQuery.data?.resolutions?.find((r) => r.level === selectedLevel);
    return match?.generated_at ?? null;
  }, [levelInfoQuery.data?.generated_at, selectedLevel, statsQuery.data?.resolutions]);

  // Prefer the backend stats payload (richer: tile count, size). When that
  // request fails (server down, etc.) but we still have a cached level-info
  // payload, derive a minimal MapStats from it so overlay projection (which
  // needs start_x/start_z/width_blocks/height_blocks) keeps working.
  //
  // IMPORTANT: when both are present, the *bounds* (start_x/start_z + width/
  // height in blocks) must come from the per-level payload, not the global
  // stats. The global stats reflect the current map database; older
  // resolutions that haven't been regenerated since the last merge still
  // have their original (smaller / shifted) bounds baked into their tile
  // images. Using the global bounds for those levels misaligns every world-
  // space overlay (spawn marker, landmarks, translocators).
  const stats = useMemo<MapStats | null>(() => {
    const info = levelInfoQuery.data;
    const infoUsable = info && !isLevelInfoExpired(info);
    if (statsQuery.data) {
      if (!infoUsable) return statsQuery.data;
      return {
        ...statsQuery.data,
        width_blocks: info.width_blocks,
        height_blocks: info.height_blocks,
        start_x: info.start_x,
        start_z: info.start_z,
      };
    }
    if (!infoUsable) return null;
    return {
      pieces: 0,
      size_mb: 0,
      width_chunks: 0,
      height_chunks: 0,
      width_blocks: info.width_blocks,
      height_blocks: info.height_blocks,
      start_x: info.start_x,
      start_z: info.start_z,
    };
  }, [statsQuery.data, levelInfoQuery.data]);
  const hasMap = tileSet != null;
  const [downloading, setDownloading] = useState(false);

  // Derive loading / error from query states. Only surface the loading chip
  // when we have nothing to render yet — background revalidations (triggered
  // on every reload by `refetchOnMount: "always"`) shouldn't replace the
  // cached map with a spinner.
  const loading =
    statsQuery.isFetching && !statsQuery.data
      ? t("topsMap.readingGlobalServerMap")
      : levelInfoQuery.isFetching && !tileSet
        ? t("topsMap.loadingMapChunks")
        : "";
  const error =
    statsQuery.error instanceof Error
      ? statsQuery.error.message
      : levelInfoQuery.error instanceof Error
        ? levelInfoQuery.error.message
        : "";

  // Background-refresh indicator for the Reload button. Distinct from
  // `loading` (which is only set when we have nothing to render yet); this
  // is true while a refetch is in flight *and* the map is already visible,
  // so the user sees a subtle spinner instead of the whole map blanking out.
  const isReloading = (statsQuery.isFetching || levelInfoQuery.isFetching) && hasMap;

  useEffect(() => {
    if (!showTranslocators) {
      setSelectedTranslocator(null);
      setTranslocatorPinned(false);
    }
  }, [showTranslocators]);

  const handleTranslocatorClick = useCallback(
    (seg: WorldLineSegment | null) => {
      // Admin boat-friendly edit mode: clicking a TL toggles its boat-friendly
      // state on the server (takes priority over selection / grouping edits).
      if (boatTLEditMode && seg) {
        const id = tlIdForSegment(seg);
        const enabled = !boatFriendlyIdSet.has(id);
        toggleBoatTL.mutate({ tlId: id, enabled });
        return;
      }
      // Edit mode: clicks toggle membership of the editing grouping rather
      // than selecting / pinning.
      if (editingGroupingId && seg) {
        groupingsStore.toggleTL(editingGroupingId, tlIdFor(seg));
        return;
      }
      // While a TL is pinned, ignore all map clicks (empty space or other TLs)
      // — only the explicit unpin button can clear the selection.
      if (translocatorPinned) return;
      if (!seg) {
        setSelectedTranslocator(null);
        return;
      }
      setSelectedTranslocator(seg);
    },
    [
      editingGroupingId,
      groupingsStore,
      translocatorPinned,
      boatTLEditMode,
      boatFriendlyIdSet,
      toggleBoatTL,
    ],
  );

  const handleTranslocatorRightClick = useCallback((seg: WorldLineSegment) => {
    // Right-click always pins the clicked TL — including when another TL is
    // already pinned (the new selection replaces the previous pin).
    setSelectedTranslocator(seg);
    setTranslocatorPinned(true);
  }, []);

  const handleUnpinTranslocator = useCallback(() => {
    setTranslocatorPinned(false);
  }, []);

  // Landmark points fed to the viewer. The Landmarks toggle controls
  // every kind *except* Terminus (which has its own independent toggle).
  // When the Landmarks toggle is off we still surface "Server"-kind
  // landmarks (always-on POIs) — unless the dedicated Server-landmarks
  // toggle is off, in which case every Server landmark is hidden except
  // the "Spawn" anchor.
  const landmarkPoints = useMemo<WorldPointMarker[]>(
    () =>
      buildLandmarkPoints({
        allLandmarks,
        showLandmarks,
        showServerLandmarks,
        showTerminus,
        showMisc,
        miscLandmarks,
        showTraders,
        allTraders,
        traderColors,
        traderTypeFilterSet,
        recordedBrokenTLsVisible,
        recordedFeatures,
        unfixedBrokenTLs,
        brokenTLClusterLevels,
        rapidsVisible,
        rapidsMarkers,
        rapidsClusterLevels,
        claimList: traderClaimsQuery.data,
        claimTypeMap: traderClaimTypesQuery.data?.data,
        emptyClaimSet: traderClaimEmptyQuery.data?.data,
        brokenTLViewportBounds,
        favoriteStartingPosition,
      }),
    [
      allLandmarks,
      showLandmarks,
      showServerLandmarks,
      showTerminus,
      showMisc,
      miscLandmarks,
      showTraders,
      allTraders,
      traderColors,
      traderTypeFilterSet,
      recordedBrokenTLsVisible,
      recordedFeatures,
      unfixedBrokenTLs,
      brokenTLClusterLevels,
      rapidsVisible,
      rapidsMarkers,
      rapidsClusterLevels,
      traderClaimsQuery.data,
      traderClaimTypesQuery.data,
      traderClaimEmptyQuery.data,
      brokenTLViewportBounds,
      favoriteStartingPosition,
    ],
  );

  function handleReload() {
    queryClient.invalidateQueries({ queryKey: ["tops-map-stats"] });
    queryClient.invalidateQueries({ queryKey: ["tops-map-level"] });
  }

  const landmarkSuggestions = useMemo(() => buildLandmarkSuggestions(allLandmarks), [allLandmarks]);
  const miscSuggestions = useMemo(() => buildLandmarkSuggestions(miscLandmarks), [miscLandmarks]);
  // Unified search: landmarks + Misc in a single list. Misc-only entries are
  // appended (deduped against landmark labels) and tagged with a "Misc" badge
  // so one search field covers both without a second input.
  const searchSuggestions = useMemo(() => {
    if (miscSuggestions.length === 0) return landmarkSuggestions;
    const seen = new Set(landmarkSuggestions.map((s) => s.toLowerCase()));
    const miscOnly = miscSuggestions.filter((s) => !seen.has(s.toLowerCase()));
    return [...landmarkSuggestions, ...miscOnly];
  }, [landmarkSuggestions, miscSuggestions]);
  const searchBadges = useMemo(() => {
    if (miscSuggestions.length === 0) return undefined;
    const seen = new Set(landmarkSuggestions.map((s) => s.toLowerCase()));
    const map: Record<string, string> = {};
    for (const s of miscSuggestions) {
      if (!seen.has(s.toLowerCase())) map[s] = t("topsMap.miscTag");
    }
    return map;
  }, [landmarkSuggestions, miscSuggestions, t]);

  function handleLandmarkSelect(name: string) {
    setLandmarkSearch(name);
    const match = findLandmarkByLabel(allLandmarks, name);
    if (match) {
      setLandmarkFocusSpanBlocks(undefined);
      setLandmarkFocusPoint({ x: match.x, z: match.z });
      setShowLandmarks(true);
      return;
    }
    // Fall back to the Misc set and reveal that layer when the picked name is
    // a Misc waypoint (Misc is hidden by default).
    const miscMatch = findLandmarkByLabel(miscLandmarks, name);
    if (miscMatch) {
      setLandmarkFocusSpanBlocks(undefined);
      setLandmarkFocusPoint({ x: miscMatch.x, z: miscMatch.z });
      setShowMisc(true);
    }
  }

  const handleOpenGoToDialog = useCallback(() => {
    const view = lastViewportRef.current;
    if (view) {
      setGoToXInput(String(Math.round(view.centerWorldX)));
      setGoToZInput(String(Math.round(view.centerWorldZ)));
    } else {
      const fallback = favoriteStartingPosition ?? { x: 0, z: 0 };
      setGoToXInput(String(fallback.x));
      setGoToZInput(String(fallback.z));
    }
    setGoToError(null);
    setGoToDialogOpen(true);
  }, [favoriteStartingPosition]);

  const handleGoToSubmit = useCallback(
    (e?: React.FormEvent<HTMLFormElement>) => {
      e?.preventDefault();
      const x = Number(goToXInput.trim());
      const z = Number(goToZInput.trim());
      if (!Number.isFinite(x) || !Number.isFinite(z)) {
        setGoToError(t("topsMap.enterValidNumericCoordinates"));
        return;
      }
      setLandmarkFocusSpanBlocks(undefined);
      setLandmarkFocusPoint({ x, z });
      setGoToDialogOpen(false);
      setGoToError(null);
    },
    [goToXInput, goToZInput],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "g") return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      handleOpenGoToDialog();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleOpenGoToDialog]);

  /**
   * Fly to the user's saved starting position (or spawn 0,0 as a fallback).
   * A fresh object reference is required — MapViewer flies only when the
   * `focusPoint` identity changes.
   */
  const handleJumpHome = useCallback(() => {
    const pos = favoriteStartingPosition ?? { x: 0, z: 0 };
    setLandmarkFocusSpanBlocks(undefined);
    setLandmarkFocusPoint({ x: pos.x, z: pos.z });
  }, [favoriteStartingPosition]);

  /** Save the current viewport center (and zoom) as the favorite start. */
  const handleSetCurrentAsHome = useCallback(() => {
    const v = lastViewportRef.current;
    if (!v) return;
    setFavoriteStartingPosition({
      x: Math.round(v.centerWorldX),
      z: Math.round(v.centerWorldZ),
      zoom: v.pixelsPerBlock,
    });
  }, [setFavoriteStartingPosition]);

  async function handleDownload() {
    if (!levelInfoQuery.data || downloading) return;
    setDownloading(true);
    try {
      // Lazy-stitch only on explicit user request — avoids the giant canvas
      // round-trip during normal viewing.
      const blob = await stitchChunksToBlob(levelInfoQuery.data);
      const url = URL.createObjectURL(blob);
      try {
        const a = document.createElement("a");
        a.href = url;
        a.download = "tops-server-map.png";
        a.click();
      } finally {
        // Give the browser a tick to start the download before revoking.
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (err) {
      console.error("Failed to assemble PNG for download", err);
    } finally {
      setDownloading(false);
    }
  }

  // Auto-enhance: when zoomed in past current resolution, fetch a higher
  // completed level; when zoomed out past current resolution, fetch a lower
  // one. Either direction hands its tile set to the viewer (no stitching).
  const selectLevelForZoom = useCallback(
    async (targetMaxDim: number): Promise<MapTileSet> => {
      const resolutions = statsQuery.data?.resolutions ?? [];
      const completed = resolutions
        .filter((r) => r.status === "complete")
        .slice()
        .sort((a, b) => a.max_dimension - b.max_dimension);
      // Pick the smallest completed level whose max_dimension covers the
      // requested target; fall back to the highest completed level.
      const candidate =
        completed.find((r) => r.max_dimension >= targetMaxDim) ?? completed[completed.length - 1];
      if (!candidate) {
        throw new Error("No completed resolution available");
      }
      const info = await queryClient.fetchQuery<TopsMapLevelChunks>({
        queryKey: ["tops-map-level", candidate.level],
        queryFn: () => getTopsMapLevel(candidate.level),
        staleTime: ({ state }) =>
          levelInfoStaleTimeMs(state.data as TopsMapLevelChunks | undefined),
        gcTime: 7 * 24 * 60 * 60 * 1000,
        meta: { persist: true },
      });
      if (!info.chunks?.length) throw new Error("Resolution chunks unavailable");
      // Note: we deliberately do NOT call setSelectedLevel here. The parent
      // updating its `tileSet` prop in the middle of MapViewer's async swap
      // causes both sides to apply scale compensation (the prop-change effect
      // *and* the post-await branch of auto-enhance), leaving pan/zoom
      // double-scaled and the viewport outside all chunks — the map appears
      // blank until "Center view" is pressed. Defer the level update to
      // `onTileSetEnhanced` (fires after the internal swap is done) so the
      // tileSet?.id effect takes the Case-1 fast path and just drops the
      // override without touching pan/zoom.
      return levelToTileSet(info);
    },
    [statsQuery.data?.resolutions, queryClient],
  );

  // Derived: the editing grouping object, the union of TLIds across all
  // currently-active groupings, and the segments / highlight set the viewer
  // should actually render given the current view mode + edit state.
  const editingGrouping = useMemo(
    () =>
      editingGroupingId == null
        ? null
        : (groupingsStore.groupings.find((g) => g.id === editingGroupingId) ?? null),
    [editingGroupingId, groupingsStore.groupings],
  );

  const activeTLIdSet = useMemo(() => {
    const set = new Set<string>();
    for (const g of groupingsStore.groupings) {
      if (!activeGroupingIds.has(g.id)) continue;
      for (const id of g.tlIds) set.add(id);
    }
    return set;
  }, [activeGroupingIds, groupingsStore.groupings]);

  // Elk-walkable edges: hydrate the slice + read the server-confirmed edge
  // set. Used both to narrow the visible TL set to connection participants
  // and to draw the black/white walkable connection lines.
  useElkWalkable();
  const elkEdges = useAppSelector((s) => s.elkWalkable.edges);

  // Walkable connection overlay: resolve each community-confirmed elk-walkable
  // edge to the world coordinates of the two TL endpoints it links, so the
  // viewer can draw black/white connection lines between them. Edges reference
  // TLs by their stable `properties.id`, so we index the segment list by `id`.
  // Also collect the canonical TLIds of every TL that participates in a
  // connection so the overlay can narrow the visible TL set down to just
  // those (avoiding the lag of rendering all ~8000 TLs).
  const elkConnections = useMemo(() => {
    const empty = {
      segments: undefined as ConnectionSegment[] | undefined,
      tlIdSet: new Set<string>(),
    };
    if (!showElkConnections) return empty;
    const edges = Object.values(elkEdges);
    if (edges.length === 0) return empty;
    const byId = new Map<string, WorldLineSegment>();
    for (const seg of translocatorSegments) {
      if (seg.id) byId.set(seg.id, seg);
    }
    const endpointOf = (ref: { tl_id: string; ep: 0 | 1 }) => {
      const seg = byId.get(ref.tl_id);
      if (!seg) return null;
      return ref.ep === 0 ? { x: seg.x1, z: seg.z1 } : { x: seg.x2, z: seg.z2 };
    };
    const segments: ConnectionSegment[] = [];
    const tlIdSet = new Set<string>();
    for (const edge of edges) {
      const segA = byId.get(edge.a.tl_id);
      const segB = byId.get(edge.b.tl_id);
      const from = endpointOf(edge.a);
      const to = endpointOf(edge.b);
      if (!from || !to) continue;
      segments.push({ from, to });
      if (segA) tlIdSet.add(tlIdFor(segA));
      if (segB) tlIdSet.add(tlIdFor(segB));
    }
    return { segments: segments.length > 0 ? segments : undefined, tlIdSet };
  }, [showElkConnections, elkEdges, translocatorSegments]);
  const elkConnectionSegments = elkConnections.segments;
  const elkConnectionTLIdSet = elkConnections.tlIdSet;

  // Set of TLIds whose `meta.addedAt` is within the recent-window. Only user-
  // contributed segments carry `meta`, so seeded TLs naturally never appear
  // here. Memoised on the segment list so it only recomputes when the
  // overlay payload actually changes.
  const recentTLIdSet = useMemo(() => {
    const cutoff = Date.now() - RECENT_TL_WINDOW_MS;
    const set = new Set<string>();
    for (const seg of translocatorSegments) {
      const addedAt = seg.meta?.addedAt;
      if (!addedAt) continue;
      const t = Date.parse(addedAt);
      if (Number.isFinite(t) && t >= cutoff) set.add(tlIdFor(seg));
    }
    return set;
  }, [translocatorSegments]);

  // Segments the viewer renders. In edit mode we always show every TL so the
  // user can click any of them; otherwise filter mode narrows the set,
  // optionally augmented with recently-added TLs.
  const visibleTranslocatorSegments = useMemo(() => {
    if (!showTranslocators) return undefined;
    if (editingGrouping) return translocatorSegments;
    const filterByGroupings = groupingsViewMode === "filter" && activeTLIdSet.size > 0;
    if (!filterByGroupings && !showRecentlyAddedTLs && !showElkConnections) {
      return translocatorSegments;
    }
    return translocatorSegments.filter((seg) => {
      const id = tlIdFor(seg);
      if (filterByGroupings && activeTLIdSet.has(id)) return true;
      if (showRecentlyAddedTLs && recentTLIdSet.has(id)) return true;
      if (showElkConnections && elkConnectionTLIdSet.has(id)) return true;
      return false;
    });
  }, [
    showTranslocators,
    editingGrouping,
    groupingsViewMode,
    activeTLIdSet,
    translocatorSegments,
    showRecentlyAddedTLs,
    recentTLIdSet,
    showElkConnections,
    elkConnectionTLIdSet,
  ]);

  // Segments the viewer should highlight. In edit mode = current grouping's
  // members; in highlight mode = active grouping union; recently-added TLs
  // are highlighted additively whenever the toggle is on (regardless of mode)
  // so freshly contributed segments visually stand out.
  const highlightedTranslocatorSegments = useMemo(() => {
    if (!showTranslocators) return undefined;
    if (editingGrouping) {
      const memberSet = new Set(editingGrouping.tlIds);
      const out = translocatorSegments.filter((seg) => memberSet.has(tlIdFor(seg)));
      return out.length > 0 ? out : undefined;
    }
    const highlightByGroupings = groupingsViewMode === "highlight" && activeTLIdSet.size > 0;
    if (!highlightByGroupings && !showRecentlyAddedTLs) return undefined;
    const seen = new Set<string>();
    const out: WorldLineSegment[] = [];
    for (const seg of translocatorSegments) {
      const id = tlIdFor(seg);
      if (seen.has(id)) continue;
      const matchGroup = highlightByGroupings && activeTLIdSet.has(id);
      const matchRecent = showRecentlyAddedTLs && recentTLIdSet.has(id);
      if (matchGroup || matchRecent) {
        out.push(seg);
        seen.add(id);
      }
    }
    return out.length > 0 ? out : undefined;
  }, [
    showTranslocators,
    editingGrouping,
    groupingsViewMode,
    activeTLIdSet,
    translocatorSegments,
    showRecentlyAddedTLs,
    recentTLIdSet,
  ]);

  // Filtering is active when the visible TL list has actually been narrowed
  // — by the favourites filter, the include-recently-added filter, or the
  // elk-friendly connections filter.
  const filteringActive =
    !editingGrouping &&
    ((groupingsViewMode === "filter" && activeTLIdSet.size > 0) ||
      showRecentlyAddedTLs ||
      showElkConnections) &&
    visibleTranslocatorSegments != null &&
    visibleTranslocatorSegments.length !== translocatorSegments.length;

  // Per-TL color override map for "Only selected" mode. When a TL belongs to
  // exactly one active grouping, it inherits that grouping's saved color. TLs
  // that appear in two or more active groupings render as white so it's
  // visually obvious they're shared. Only computed in `filter` mode — the
  // other modes leave segment colors untouched.
  const groupingSegmentColors = useMemo(() => {
    if (editingGrouping) return undefined;
    if (groupingsViewMode !== "filter") return undefined;
    if (activeGroupingIds.size === 0) return undefined;
    const idCounts = new Map<string, number>();
    for (const g of groupingsStore.groupings) {
      if (!activeGroupingIds.has(g.id)) continue;
      for (const id of g.tlIds) {
        idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
      }
    }
    const map = new Map<string, string>();
    for (const [id, count] of idCounts) {
      if (count >= 2) map.set(id, "#ffffff");
    }
    for (const g of groupingsStore.groupings) {
      if (!activeGroupingIds.has(g.id)) continue;
      if (!g.color) continue;
      for (const id of g.tlIds) {
        if (map.has(id)) continue; // shared TLs stay white
        map.set(id, g.color);
      }
    }
    return map.size > 0 ? map : undefined;
  }, [editingGrouping, groupingsViewMode, activeGroupingIds, groupingsStore.groupings]);

  // Boat-friendly TLs render in a distinct boat-blue, merged on top of any
  // grouping colours (grouping colours win if a TL is in both).
  const finalSegmentColors = useMemo(() => {
    if (boatFriendlyRawIds.size === 0) return groupingSegmentColors;
    const map = new Map<string, string>(groupingSegmentColors ?? []);
    for (const id of boatFriendlyRawIds) {
      if (!map.has(id)) map.set(id, "#0ea5e9"); // sky-500
    }
    return map;
  }, [groupingSegmentColors, boatFriendlyRawIds]);

  // Cursor-radius filter passed into the WC map viewer. When active, the
  // viewer culls drawn TLs to those within `tlRadiusBlocks` of the mouse,
  // plus any TLs whose canonical id is in `alwaysShowTLIds`. Always-show
  // covers (a) all members of active groupings while in highlight / filter
  // mode and (b) every member of the grouping currently being edited \u2014
  // so users keep clear sight of their selections regardless of where
  // the cursor is. In "all" mode with no editing grouping the set is
  // empty and the cursor radius is the only gate.
  const radiusFilter = useMemo(() => {
    if (!showTLsInRadius) return null;
    if (!showTranslocators) return null;
    const ids = new Set<string>();
    if (groupingsViewMode === "highlight" || groupingsViewMode === "filter") {
      for (const id of activeTLIdSet) ids.add(id);
    }
    if (editingGrouping) {
      for (const id of editingGrouping.tlIds) ids.add(id);
    }
    // A pinned TL stays visible regardless of cursor distance, so its detail
    // card never refers to a culled segment.
    if (translocatorPinned && selectedTranslocator) {
      ids.add(tlIdFor(selectedTranslocator));
    }
    // Boat-friendly TLs are always shown so admins can click each one past the
    // radius cull (and so the sailboat planner's portals are visible).
    for (const id of boatFriendlyRawIds) ids.add(id);
    return { radiusBlocks: tlRadiusBlocks, alwaysShowTLIds: ids };
  }, [
    showTLsInRadius,
    showTranslocators,
    tlRadiusBlocks,
    groupingsViewMode,
    activeTLIdSet,
    editingGrouping,
    translocatorPinned,
    selectedTranslocator,
    boatFriendlyRawIds,
  ]);

  // ---------------------------------------------------------------------
  // Route planner integration
  // ---------------------------------------------------------------------
  // Drive route compute from the slice + segment list. The hook handles
  // debouncing, idle-callback scheduling, and graph caching internally;
  // it sources translocators directly from the overlay query so no arg
  // is needed here — mounting the hook is what activates it.
  useTLRoute();

  const routePickMode = useAppSelector((s) => s.routePlanner.pickMode);
  const routePlannerOpen = useAppSelector((s) => s.routePlanner.isOpen);

  const toggleRoutePlanner = useCallback(
    () => dispatch(setRoutePlannerOpen(!routePlannerOpen)),
    [dispatch, routePlannerOpen],
  );
  // Admin-only "movement" overlay: aggregated planned-route heatmap + flows.
  const showMovementHeatmap = useAppSelector((s) => s.routePlanner.showMovementHeatmap);
  const toggleMovementHeatmap = useCallback(
    () => dispatch(setRouteShowMovementHeatmap(!showMovementHeatmap)),
    [dispatch, showMovementHeatmap],
  );
  const movementMapQuery = useQuery({
    queryKey: ["route-planner-map"],
    queryFn: ({ signal }) => adminRoutePlanner.map({ heatmap_cell: 128, flow_limit: 600 }, signal),
    enabled: Boolean(isAdmin) && showMovementHeatmap,
    staleTime: 60_000,
    retry: false,
  });
  const movementOverlay = useMemo<MovementOverlayData | null>(() => {
    if (!isAdmin || !showMovementHeatmap) return null;
    const data = movementMapQuery.data;
    if (!data) return null;
    const points = [
      ...data.endpoint_heatmap.from.map((c) => ({ x: c.x, z: c.z, weight: c.plans })),
      ...data.endpoint_heatmap.to.map((c) => ({ x: c.x, z: c.z, weight: c.plans })),
    ];
    const flows = data.route_flows.map((f) => ({
      from: f.from,
      to: f.to,
      kind: f.kind,
      weight: f.plans,
    }));
    const maxWeight = flows.reduce((m, f) => Math.max(m, f.weight), 1);
    return {
      density: buildWeightedDensity(points),
      densityOpacity: 0.65,
      flows,
      maxWeight,
    };
  }, [isAdmin, showMovementHeatmap, movementMapQuery.data]);
  const routeFrom = useAppSelector((s) => s.routePlanner.from);
  const routeTo = useAppSelector((s) => s.routePlanner.to);
  const routes = useAppSelector((s) => s.routePlanner.routes);
  const routeSelectedIndex = useAppSelector((s) => s.routePlanner.selectedIndex);
  const routePlannerMode = useAppSelector((s) => s.routePlanner.mode);
  const rendezvousResult = useAppSelector((s) => s.routePlanner.rendezvousResult);

  // Elk-walkable: hydrate slice + read draft/server state so the route
  // overlay can recolour walk legs based on community attestation.
  const elkPendingAttest = useAppSelector((s) => s.elkWalkable.pendingAttest);
  const elkPendingUnattest = useAppSelector((s) => s.elkWalkable.pendingUnattest);
  const accountMeQuery = useQuery({
    queryKey: ["account-me", apiKey ?? ""],
    queryFn: getMyAccountSafe,
    staleTime: 60_000,
    retry: false,
  });
  const selfUserId = accountMeQuery.data?.user?.id ?? null;
  const elkPendingAttestKeys = useMemo(
    () => new Set(elkPendingAttest.map((p) => p.key)),
    [elkPendingAttest],
  );
  const elkPendingUnattestKeys = useMemo(
    () => new Set(elkPendingUnattest.map((p) => p.key)),
    [elkPendingUnattest],
  );

  // Build the visual overlay handed to MapViewer. In route mode this
  // mirrors the selected route's TL + walk legs with the From/To pins.
  // In rendezvous mode we flatten every per-player route into a single
  // combined overlay (highlighting every TL anyone uses) and pin the
  // meeting point as `to`; individual player positions are intentionally
  // not pinned for now (would require a separate marker layer).
  const routeOverlay: RouteOverlay | null = useMemo(
    () =>
      buildRouteOverlay({
        routes,
        routeSelectedIndex,
        routeFrom,
        routeTo,
        routePlannerMode,
        rendezvousResult,
        elkEdges,
        elkPendingAttestKeys,
        elkPendingUnattestKeys,
        selfUserId,
      }),
    [
      routes,
      routeSelectedIndex,
      routeFrom,
      routeTo,
      routePlannerMode,
      rendezvousResult,
      elkEdges,
      elkPendingAttestKeys,
      elkPendingUnattestKeys,
      selfUserId,
    ],
  );

  // ---------------------------------------------------------------
  // Bulk-attest-elk PREVIEW MODE
  //
  // The MarkGroupingElkDialog can hand control off to a fullscreen-ish
  // preview that hides every other overlay layer and renders only the
  // walks of one TL grouping. The slice carries the precomputed
  // segments + an optional focus key (Jump-to per row); we fly to that
  // edge's midpoint via the existing `routeFocusRequest` channel so we
  // don't reinvent the camera mechanism.
  const previewActive = useAppSelector((s) => s.topsMapPreview.active);
  const previewSegments = useAppSelector((s) => s.topsMapPreview.segments);
  const previewFocusEdgeKey = useAppSelector((s) => s.topsMapPreview.focusEdgeKey);
  const previewGroupingId = useAppSelector((s) => s.topsMapPreview.groupingId);
  const previewPickEpicenter = useAppSelector((s) => s.topsMapPreview.pickEpicenter);
  const previewEpicenter = useAppSelector((s) => s.topsMapPreview.epicenter);
  const previewEpicenterRadius = useAppSelector((s) => s.topsMapPreview.epicenterRadius);

  // The grouping's member TLs are rendered alongside the walk edges in
  // preview mode so the user can see which translocators the walks are
  // connecting. Every other TL is hidden to keep the focus on the grouping.
  const previewGroupingSegments = useMemo(() => {
    if (!previewActive || !previewGroupingId) return undefined;
    const grouping = groupingsStore.groupings.find((g) => g.id === previewGroupingId);
    if (!grouping) return undefined;
    const memberSet = new Set(grouping.tlIds);
    return translocatorSegments.filter((seg) => memberSet.has(tlIdFor(seg)));
  }, [previewActive, previewGroupingId, groupingsStore.groupings, translocatorSegments]);

  useEffect(() => {
    if (!previewActive || previewSegments.length === 0) return;
    const focus = computePreviewFocus(previewSegments, previewFocusEdgeKey);
    if (focus) {
      dispatch(setRouteFocusRequest(focus));
    }
  }, [previewActive, previewFocusEdgeKey, previewSegments, dispatch]);

  // Preview-aware overlay overrides. Every layer that can occlude the
  // walk preview is force-empty while preview is active; the route
  // overlay is replaced with one that contains *only* the preview
  // walks so MapViewer's existing dashed-polyline path renders them.
  // The grouping's member TLs are still drawn (and highlighted) so the
  // walks have a visible context to attach to.
  const finalOverlaySegments = previewActive
    ? previewGroupingSegments
    : visibleTranslocatorSegments;
  const finalOverlayPoints = previewActive ? [] : landmarkPoints;
  const finalConnectionSegments = previewActive ? undefined : elkConnectionSegments;
  const finalHighlightedSegments = previewActive
    ? previewGroupingSegments
    : highlightedTranslocatorSegments;
  const finalRouteOverlay: RouteOverlay | null = previewActive
    ? {
        tlSegments: [],
        walkLegs: previewSegments.map((s) => ({
          key: s.key,
          from: { x: s.fromX, z: s.fromZ },
          to: { x: s.toX, z: s.toZ },
          elkState: s.elkState,
          ignored: s.ignored,
        })),
        from: null,
        to: null,
        focusedWalkLegKey: previewFocusEdgeKey,
      }
    : routeOverlay;

  // Click-on-map endpoint capture. Writes to the slot indicated by
  // `pickMode`, then clears pick mode so a single click ends the gesture.
  // `pickMode` is either `"from"` / `"to"` (route mode) or the string
  // `"player:N"` (rendezvous mode).
  const handleRouteWorldClick = useCallback(
    (x: number, z: number) => {
      if (routePickMode === "from") {
        dispatch(setRouteFrom({ point: { x, z }, label: `${x}, ${z}`, source: "map-click" }));
      } else if (routePickMode === "to") {
        dispatch(setRouteTo({ point: { x, z }, label: `${x}, ${z}`, source: "map-click" }));
      } else if (typeof routePickMode === "string" && routePickMode.startsWith("player:")) {
        const index = parseInt(routePickMode.slice("player:".length), 10);
        if (Number.isFinite(index)) {
          dispatch(
            setRoutePlayer({
              index,
              pick: { point: { x, z }, label: `${x}, ${z}`, source: "map-click" },
            }),
          );
        }
      }
      dispatch(setRoutePickMode(null));
    },
    [dispatch, routePickMode],
  );

  // ESC cancels pick mode without closing the panel — matches typical
  // map-editor expectations.
  useEffect(() => {
    if (!routePickMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") dispatch(setRoutePickMode(null));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [routePickMode, dispatch]);

  // Admin "remove traders from this area" tool. When its pick mode is active
  // it takes over the map cursor + click; otherwise the route planner keeps
  // it. Only meaningful for admins (the panel + hook are gated on `isAdmin`).
  const areaTool = useAdminTraderAreaTool(isAdmin);
  const areaPickActive = isAdmin && areaTool.picking;

  // "Find a location" multi-criteria site search (worker-driven).
  const siteSearch = useSiteSearch();
  const siteSearchOpen = useAppSelector((s) => s.siteSearch.isOpen);
  const sitePickAnchor = useAppSelector((s) => s.siteSearch.pickAnchor);
  const siteAnchors = useAppSelector((s) => s.siteSearch.settings.anchors);
  const siteOpacity = useAppSelector((s) => s.siteSearch.opacity);
  const toggleSiteSearch = useCallback(
    () => openSiteSearchPanel(dispatch, !siteSearchOpen),
    [dispatch, siteSearchOpen],
  );
  const siteMasks = siteSearch.result?.masks ?? [];
  const siteLayerVisible =
    !previewActive &&
    (siteSearchOpen || siteAnchors.length > 0) &&
    (siteMasks.length > 0 || siteAnchors.length > 0);
  useEffect(() => {
    if (!sitePickAnchor) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") dispatch(setSitePickAnchor(false));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sitePickAnchor, dispatch]);

  const handleMapWorldClick = useCallback(
    (x: number, z: number) => {
      if (previewPickEpicenter) {
        dispatch(setPickedEpicenter({ x: Math.round(x), z: Math.round(z) }));
        return;
      }
      if (sitePickAnchor) {
        dispatch(addSiteAnchors([{ x: Math.round(x), z: Math.round(z), label: "" }]));
        dispatch(setSitePickAnchor(false));
        return;
      }
      if (areaPickActive) {
        areaTool.handleWorldClick(x, z);
        return;
      }
      // Sailboat planner endpoint capture takes priority over the walking
      // route planner when its pick mode is active.
      if (sailboatPickMode === "from" || sailboatPickMode === "to") {
        const pick = { point: { x, z }, label: `${x}, ${z}`, source: "map-click" as const };
        dispatch(sailboatPickMode === "from" ? setSailboatFrom(pick) : setSailboatTo(pick));
        dispatch(setSailboatPickMode(null));
        return;
      }
      handleRouteWorldClick(x, z);
    },
    [
      previewPickEpicenter,
      dispatch,
      sitePickAnchor,
      areaPickActive,
      areaTool,
      handleRouteWorldClick,
      sailboatPickMode,
    ],
  );

  return (
    <Card
      className={
        isFullscreen
          ? "fixed inset-0 z-50 m-0 rounded-none border-0 bg-background overflow-hidden"
          : undefined
      }
    >
      {/* The active sub-tab already names the page, so the heading is screen-reader only. */}
      {!isFullscreen && <h1 className="sr-only">{t("topsMap.viewerTitle")}</h1>}
      <CardContent className={isFullscreen ? "absolute inset-0 p-0" : "@container/topsmap"}>
        {/* Windowed layout. Narrow: toolbar → map → sections, single column.
            Wide (@4xl): toolbar + sections in a left sidebar that scrolls on
            its own, map spanning the full height on the right. The map slot
            keeps the same tree position in fullscreen (wrapper becomes
            `contents`) so toggling fullscreen never remounts the viewer. */}
        <div
          className={
            isFullscreen
              ? "contents"
              : "grid grid-cols-1 gap-4 [--tops-map-h:max(22rem,62dvh)] @4xl/topsmap:grid-cols-[minmax(18rem,22rem)_minmax(0,1fr)] @4xl/topsmap:grid-rows-[auto_minmax(0,1fr)] @4xl/topsmap:[--tops-map-h:max(24rem,calc(100dvh-19rem))]"
          }
        >
          {!isFullscreen && (
            <div className="flex min-w-0 flex-col gap-3 @4xl/topsmap:col-start-1 @4xl/topsmap:row-start-1">
              <MaintenanceChip component="tops_map_viewer" className="self-start" />
              <MapSourceStatus
                status={wcConnectionStatus}
                statusCode={wcUpstreamStatus}
                backupTakenAt={wcBackupTakenAt ?? null}
              />
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-muted/30 p-2">
                {loading && !usingWebCartographer && (
                  <Button disabled>
                    <Loader2 className="size-4 mr-1 animate-spin" />
                    {loading}
                  </Button>
                )}
                {!loading && hasMap && !usingWebCartographer && (
                  <>
                    {/* Group 1 — Map data actions */}
                    <div className="inline-flex flex-wrap items-center gap-1">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleDownload}
                        disabled={downloading}
                      >
                        {downloading ? (
                          <Loader2 className="size-4 mr-1 animate-spin" />
                        ) : (
                          <Download className="size-4 mr-1" />
                        )}
                        {downloading ? t("topsMap.buildingPng") : t("topsMap.downloadPng")}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleReload}
                        disabled={isReloading}
                        title={
                          isReloading ? t("topsMap.refreshingMapData") : t("topsMap.refreshMapData")
                        }
                        aria-busy={isReloading}
                      >
                        <RefreshCw
                          className={`size-4 mr-1 transition-transform animate-spin ${
                            isReloading ? "running" : "paused"
                          }`}
                        />
                        {t("topsMap.reload")}
                      </Button>
                    </div>

                    <div aria-hidden="true" className="hidden sm:block h-6 w-px bg-border" />

                    {/* Group 2 — Navigation */}
                    <div className="inline-flex flex-wrap items-center gap-1">
                      <HomePositionControls
                        favorite={favoriteStartingPosition}
                        canSaveCurrent={lastViewportRef.current != null}
                        onJumpHome={handleJumpHome}
                        onSaveCurrent={handleSetCurrentAsHome}
                        onClear={clearFavoriteStartingPosition}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleOpenGoToDialog}
                        title={t("topsMap.jumpToCoordinateShortcut")}
                      >
                        <Search className="size-4 mr-1" />
                        {t("topsMap.goToCoordinate")}
                      </Button>
                    </div>
                  </>
                )}
                {/* WebCartographer mode: no download/reload (it's an external host),
                    but navigation is still useful. */}
                {usingWebCartographer && (
                  <div className="inline-flex flex-wrap items-center gap-1">
                    <HomePositionControls
                      favorite={favoriteStartingPosition}
                      canSaveCurrent={lastViewportRef.current != null}
                      onJumpHome={handleJumpHome}
                      onSaveCurrent={handleSetCurrentAsHome}
                      onClear={clearFavoriteStartingPosition}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleOpenGoToDialog}
                      title={t("topsMap.jumpToCoordinateShortcut")}
                    >
                      <Search className="size-4 mr-1" />
                      {t("topsMap.goToCoordinate")}
                    </Button>
                  </div>
                )}
                {!loading && !hasMap && error && (
                  <Button type="button" onClick={handleReload}>
                    {t("topsMap.retry")}
                  </Button>
                )}

                {/* Resolution selector — visible whenever multiple completed levels exist. */}
                {!usingWebCartographer && completedLevels.length > 1 && (
                  <>
                    <div aria-hidden="true" className="hidden sm:block h-6 w-px bg-border" />
                    <ResolutionSelector
                      selectedLevel={selectedLevel}
                      setSelectedLevel={setSelectedLevel}
                      resolutionLevels={statsQuery.data?.resolutions}
                    />
                  </>
                )}

                {isAdmin && !usingWebCartographer && (
                  <div className="ml-auto inline-flex items-center gap-1 rounded-md border border-dashed bg-background/60 px-1.5 py-1">
                    <span className="px-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                      {t("topsMap.admin")}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setResourcesDrawerOpen(true)}
                      title={t("topsMap.worldgenResourcesOverlay")}
                    >
                      <Sparkles className="size-4 mr-1" />
                      {t("topsMap.resources")}
                      {resourcesOverlay.depositsLoading && (
                        <Loader2 className="size-3 ml-1 animate-spin" />
                      )}
                    </Button>
                    <Dialog>
                      <DialogTrigger
                        render={
                          <Button type="button" variant="outline" size="sm">
                            <Settings className="size-4 mr-1" />
                            {t("topsMap.mapCache")}
                          </Button>
                        }
                      />
                      <DialogContent className="sm:max-w-5xl lg:max-w-6xl">
                        <DialogHeader>
                          <DialogTitle>{t("topsMap.topsMapResolutionCache")}</DialogTitle>
                        </DialogHeader>
                        <AdminResolutionPanel
                          onLevelComplete={() => {
                            queryClient.invalidateQueries({ queryKey: ["tops-map-stats"] });
                            queryClient.invalidateQueries({ queryKey: ["tops-map-level"] });
                          }}
                        />
                      </DialogContent>
                    </Dialog>
                  </div>
                )}
              </div>
              {hasMap && (
                <div className="flex flex-col gap-1">
                  <Label htmlFor="landmark-search" className="text-sm">
                    {t("topsMap.searchLandmark")}
                  </Label>
                  <Combobox
                    id="landmark-search"
                    placeholder={t("topsMap.typeToSearch")}
                    value={landmarkSearch}
                    suggestions={searchSuggestions}
                    badges={searchBadges}
                    onChange={setLandmarkSearch}
                    onSelect={handleLandmarkSelect}
                  />
                </div>
              )}
              {error && <p className="text-red-500 text-sm">{error}</p>}
            </div>
          )}
          <div
            className={
              isFullscreen
                ? "absolute inset-0"
                : "relative min-w-0 @4xl/topsmap:col-start-2 @4xl/topsmap:row-span-2 @4xl/topsmap:row-start-1"
            }
          >
            {previewActive && <ExitPreviewButton />}
            {previewPickEpicenter && (
              <div className="pointer-events-none absolute inset-x-0 top-14 z-50 flex justify-center">
                <div className="pointer-events-none rounded-md bg-emerald-600/90 px-3 py-1.5 text-xs font-medium text-white shadow-lg">
                  {t("topsMap.markGroupingElk.pickEpicenterHint")}
                </div>
              </div>
            )}
            {usingWebCartographer ? (
              <WebCartographerMapViewer
                baseUrl={effectiveWcUrl}
                tileFormat={effectiveTileFormat}
                alt="TOPS global server map"
                viewportOverlay={controlsCollapsed ? undefined : <CenterCrosshair />}
                height={isFullscreen ? "calc(100vh - 3rem)" : "var(--tops-map-h, 70vh)"}
                showTLLegend={showTranslocators}
                tlLegendShowBoatFriendlyColor
                showFullscreenControl
                starfield={starfieldEnabled}
                overlaySegments={finalOverlaySegments}
                overlayPoints={finalOverlayPoints}
                onOverlaySegmentClick={showTranslocators ? handleTranslocatorClick : undefined}
                onOverlaySegmentRightClick={
                  showTranslocators && !editingGrouping ? handleTranslocatorRightClick : undefined
                }
                highlightedSegment={
                  showTranslocators && !editingGrouping && translocatorPinned
                    ? selectedTranslocator
                    : undefined
                }
                highlightedSegments={finalHighlightedSegments}
                segmentColors={finalSegmentColors}
                claimMarkers={traderClaimsVisible ? traderClaimsQuery.data : undefined}
                claimTypes={traderClaimTypesQuery.data?.data}
                emptyClaims={traderClaimEmptyQuery.data?.data}
                claimMarkingEnabled={traderClaimsVisible}
                claimMarkingHasAccount={Boolean(accountMeQuery.data?.user)}
                claimDensity={playerClaimDensity}
                movementOverlay={movementOverlay}
                playerClaimMarkers={playerClaimMarkers}
                playerClaimLabelMode={playerClaimLabelMode}
                radiusFilter={previewActive ? null : radiusFilter}
                focusPoint={landmarkFocusPoint}
                focusSpanBlocks={landmarkFocusSpanBlocks}
                initialView={initialUrlParams.initialView ?? favoriteInitialViewRef.current}
                onViewportChange={handleViewportChange}
                // For WC we use `overlayRender` so the overlay layers can size
                // themselves to the synthetic WC image without the parent peeking
                // into the wrapper's internal tileSet. Oceans render *below* the
                // tile canvas (only visible in unexplored cells); rock-strata
                // renders *above* via `overlayRenderAbove` so it covers terrain.
                overlayRender={({ imgNatural, stats: wcStats }) =>
                  wcStats && imgNatural.w > 0 && imgNatural.h > 0 && oceansVisible ? (
                    <OceansOverlayLayer
                      stats={wcStats}
                      imageWidth={imgNatural.w}
                      imageHeight={imgNatural.h}
                      viewportBounds={oceansViewportBounds}
                    />
                  ) : null
                }
                overlayRenderAbove={({ zoom, imgNatural, stats: wcStats }) =>
                  wcStats && imgNatural.w > 0 && imgNatural.h > 0 ? (
                    <>
                      {siteLayerVisible ? (
                        <SiteSearchOverlayLayer
                          stats={wcStats}
                          imageWidth={imgNatural.w}
                          imageHeight={imgNatural.h}
                          zoom={zoom}
                          masks={siteMasks}
                          opacity={siteOpacity}
                          candidates={siteSearch.result?.data.candidates ?? []}
                          anchors={siteAnchors}
                          selectedRank={siteSearch.selectedRank}
                        />
                      ) : null}
                      {rockStrataVisible ? (
                        <RockStrataOverlayLayer
                          bounds={rockStrataOverlay.overlayBounds}
                          overlayUrl={rockStrataOverlay.overlayUrl}
                          stats={wcStats}
                          imageWidth={imgNatural.w}
                          imageHeight={imgNatural.h}
                          opacity={rockStrataOpacity}
                        />
                      ) : null}
                      {climateVisible ? (
                        <ClimateOverlayLayer
                          bounds={climateOverlay.overlayBounds}
                          overlayUrl={climateOverlay.overlayUrl}
                          stats={wcStats}
                          imageWidth={imgNatural.w}
                          imageHeight={imgNatural.h}
                          opacity={climateOpacity}
                        />
                      ) : null}
                      {stabilityVisible ? (
                        <TemporalStabilityOverlayLayer
                          bounds={stabilityOverlay.overlayBounds}
                          overlayUrl={stabilityOverlay.overlayUrl}
                          stats={wcStats}
                          imageWidth={imgNatural.w}
                          imageHeight={imgNatural.h}
                          opacity={stabilityOpacity}
                        />
                      ) : null}
                      {elevationVisible ? (
                        <ClimateOverlayLayer
                          bounds={elevationOverlay.overlayBounds}
                          overlayUrl={elevationOverlay.overlayUrl}
                          stats={wcStats}
                          imageWidth={imgNatural.w}
                          imageHeight={imgNatural.h}
                          opacity={elevationOpacity}
                          imageRendering={elevationMode === "relief" ? "auto" : "pixelated"}
                        />
                      ) : null}
                      {vegetationVisible ? (
                        <ClimateOverlayLayer
                          bounds={vegetationOverlay.overlayBounds}
                          overlayUrl={vegetationOverlay.overlayUrl}
                          stats={wcStats}
                          imageWidth={imgNatural.w}
                          imageHeight={imgNatural.h}
                          opacity={vegetationOpacity}
                          imageRendering={vegetationOverlay.imageRendering}
                        />
                      ) : null}
                      {auctionActive && auctionSummary ? (
                        <>
                          {showAuctionBuy ? (
                            <AuctionHeatmapOverlayLayer
                              stats={wcStats}
                              imageWidth={imgNatural.w}
                              imageHeight={imgNatural.h}
                              bins={auctionSummary.buyHeatmap}
                              binSize={auctionSummary.heatmapBin}
                              variant="buy"
                              opacity={auctionOpacity}
                            />
                          ) : null}
                          {showAuctionSell ? (
                            <AuctionHeatmapOverlayLayer
                              stats={wcStats}
                              imageWidth={imgNatural.w}
                              imageHeight={imgNatural.h}
                              bins={auctionSummary.sellHeatmap}
                              binSize={auctionSummary.heatmapBin}
                              variant="sell"
                              opacity={auctionOpacity}
                            />
                          ) : null}
                        </>
                      ) : null}
                      {isAdmin && areaTool.active ? (
                        <AdminTraderAreaOverlay
                          stats={wcStats}
                          imageWidth={imgNatural.w}
                          imageHeight={imgNatural.h}
                          box={areaTool.box}
                        />
                      ) : null}
                      {previewActive && previewEpicenter ? (
                        <PreviewEpicenterOverlay
                          stats={wcStats}
                          imageWidth={imgNatural.w}
                          imageHeight={imgNatural.h}
                          center={previewEpicenter}
                          radiusBlocks={previewEpicenterRadius}
                        />
                      ) : null}
                    </>
                  ) : null
                }
                cursorMode={
                  previewPickEpicenter
                    ? "pick"
                    : sitePickAnchor || areaPickActive
                      ? "pick"
                      : routePickMode || sailboatPickMode
                        ? "pick"
                        : planningBoardAvailable && drawingProps.enabled
                          ? "draw"
                          : "default"
                }
                onWorldClick={handleMapWorldClick}
                routeOverlay={finalRouteOverlay}
                connectionSegments={finalConnectionSegments}
                waterRoutePoints={waterRoutePoints}
                waterRouteFrom={waterRouteFrom}
                waterRouteTo={waterRouteTo}
                debugTileOutlines={sailboatDebugTiles}
                debugScannedTiles={sailboatDebugTiles ? sailboatScannedTileSet : undefined}
                debugScannedTilesZoom={sailboatScannedTilesZoom}
                onHoverCoords={setClimateHoverCoords}
                drawing={planningBoardAvailable ? drawingProps : undefined}
              />
            ) : (
              <MapViewer
                tileSet={tileSet}
                stats={stats}
                alt="TOPS global server map"
                viewportOverlay={controlsCollapsed ? undefined : <CenterCrosshair />}
                height={isFullscreen ? "calc(100vh - 3rem)" : "var(--tops-map-h, 70vh)"}
                showTLLegend={showTranslocators}
                showFullscreenControl
                starfield={starfieldEnabled}
                overlaySegments={finalOverlaySegments}
                overlayPoints={finalOverlayPoints}
                onOverlaySegmentClick={showTranslocators ? handleTranslocatorClick : undefined}
                onOverlaySegmentRightClick={
                  showTranslocators && !editingGrouping ? handleTranslocatorRightClick : undefined
                }
                highlightedSegment={
                  showTranslocators && !editingGrouping && translocatorPinned
                    ? selectedTranslocator
                    : undefined
                }
                highlightedSegments={finalHighlightedSegments}
                segmentColors={finalSegmentColors}
                focusPoint={landmarkFocusPoint}
                focusSpanBlocks={landmarkFocusSpanBlocks}
                enhanceTilesFn={
                  hasMap && completedLevels.length > 1 ? selectLevelForZoom : undefined
                }
                initialView={initialUrlParams.initialView ?? favoriteInitialViewRef.current}
                onViewportChange={handleViewportChange}
                onTileSetEnhanced={(next) => {
                  // Persist the upgrade so future page loads start at the higher
                  // level. Runs after MapViewer's internal swap, so the resulting
                  // tileSet prop change is recognised as already-adopted (Case 1
                  // in the tileSet?.id effect) and doesn't re-scale pan/zoom.
                  const lvl = typeof next.id === "number" ? next.id : Number(next.id);
                  if (Number.isFinite(lvl)) setSelectedLevel(lvl);
                }}
                overlay={
                  tileSet ? (
                    <>
                      {oceansVisible ? (
                        <OceansOverlayLayer
                          stats={stats}
                          imageWidth={tileSet.imageWidth}
                          imageHeight={tileSet.imageHeight}
                          viewportBounds={oceansViewportBounds}
                        />
                      ) : null}
                      {rockStrataVisible ? (
                        <RockStrataOverlayLayer
                          bounds={rockStrataOverlay.overlayBounds}
                          overlayUrl={rockStrataOverlay.overlayUrl}
                          stats={stats}
                          imageWidth={tileSet.imageWidth}
                          imageHeight={tileSet.imageHeight}
                          opacity={rockStrataOpacity}
                        />
                      ) : null}
                      {isAdmin ? (
                        <ResourcesOverlayLayer
                          state={resourcesOverlay}
                          stats={stats}
                          imageWidth={tileSet.imageWidth}
                          imageHeight={tileSet.imageHeight}
                          onDepositClick={setSelectedDeposit}
                          selectedDeposit={selectedDeposit}
                        />
                      ) : null}
                      {auctionActive && auctionSummary ? (
                        <>
                          {showAuctionBuy ? (
                            <AuctionHeatmapOverlayLayer
                              stats={stats}
                              imageWidth={tileSet.imageWidth}
                              imageHeight={tileSet.imageHeight}
                              bins={auctionSummary.buyHeatmap}
                              binSize={auctionSummary.heatmapBin}
                              variant="buy"
                              opacity={auctionOpacity}
                            />
                          ) : null}
                          {showAuctionSell ? (
                            <AuctionHeatmapOverlayLayer
                              stats={stats}
                              imageWidth={tileSet.imageWidth}
                              imageHeight={tileSet.imageHeight}
                              bins={auctionSummary.sellHeatmap}
                              binSize={auctionSummary.heatmapBin}
                              variant="sell"
                              opacity={auctionOpacity}
                            />
                          ) : null}
                        </>
                      ) : null}
                      {isAdmin && areaTool.active ? (
                        <AdminTraderAreaOverlay
                          stats={stats}
                          imageWidth={tileSet.imageWidth}
                          imageHeight={tileSet.imageHeight}
                          box={areaTool.box}
                        />
                      ) : null}
                      {previewActive && previewEpicenter ? (
                        <PreviewEpicenterOverlay
                          stats={stats}
                          imageWidth={tileSet.imageWidth}
                          imageHeight={tileSet.imageHeight}
                          center={previewEpicenter}
                          radiusBlocks={previewEpicenterRadius}
                        />
                      ) : null}
                    </>
                  ) : null
                }
                cursorMode={
                  previewPickEpicenter || areaPickActive || routePickMode || sailboatPickMode
                    ? "pick"
                    : "default"
                }
                onWorldClick={handleMapWorldClick}
                routeOverlay={finalRouteOverlay}
                connectionSegments={finalConnectionSegments}
              />
            )}
            {showTranslocators && selectedTranslocator && (
              <SelectedTranslocatorHeader
                selectedTranslocator={selectedTranslocator}
                translocatorPinned={translocatorPinned}
                handleUnpinTranslocator={handleUnpinTranslocator}
                onClose={() => {
                  handleUnpinTranslocator();
                  setSelectedTranslocator(null);
                }}
              />
            )}
            {isFullscreen && climateVisible && (
              <ClimateHoverReadout
                hoverCoords={climateHoverCoords}
                sample={climateHoverSample}
                visible={climateVisible}
                altitudeY={climateAltitudeY}
                floating
              />
            )}
            {isFullscreen && elevationVisible && usingWebCartographer && (
              <ElevationHoverReadout
                hoverCoords={climateHoverCoords}
                sample={elevationHoverSample}
                floating
              />
            )}
            {isFullscreen && vegetationVisible && usingWebCartographer && (
              <VegetationHoverReadout
                hoverCoords={climateHoverCoords}
                sample={vegetationHoverSample}
                floating
              />
            )}
            {isFullscreen && isAdmin && !areaTool.active && (
              <button
                type="button"
                onClick={areaTool.open}
                className="pointer-events-auto absolute left-3 top-28 z-30 rounded-md border border-destructive/40 bg-background/95 px-3 py-1.5 text-xs font-medium text-destructive shadow-md backdrop-blur hover:bg-destructive/10 sm:left-6"
              >
                Remove traders in area
              </button>
            )}
            {isFullscreen && isAdmin && areaTool.active && <AdminTraderAreaPanel tool={areaTool} />}
            {isFullscreen && (
              <FullscreenControlsOverlay
                translocatorCount={translocatorCount}
                visibleTranslocatorCount={visibleTranslocatorSegments?.length ?? translocatorCount}
                elkConnectionCount={elkConnectionSegments?.length ?? 0}
                filteringActive={filteringActive}
                landmarkCount={landmarkCount}
                serverLandmarkCount={serverLandmarkCount}
                miscCount={miscCount}
                terminusCount={terminusCount}
                traderCount={traderCount}
                recentTLCount={recentTLIdSet.size}
                activeGroupingCount={activeGroupingIds.size}
                onOpenGroupings={openGroupings}
                landmarkSearch={landmarkSearch}
                landmarkSuggestions={searchSuggestions}
                landmarkSuggestionBadges={searchBadges}
                onLandmarkSearchChange={setLandmarkSearch}
                onLandmarkSelect={handleLandmarkSelect}
                favoriteStartingPosition={favoriteStartingPosition}
                canSaveCurrentAsHome={lastViewportRef.current != null}
                onJumpHome={handleJumpHome}
                onSaveCurrentAsHome={handleSetCurrentAsHome}
                onClearHome={clearFavoriteStartingPosition}
                onOpenGoToDialog={handleOpenGoToDialog}
                auctionLayer={auctionLayer}
                onAuctionLayerChange={setAuctionLayer}
                auctionOpacity={auctionOpacity}
                onAuctionOpacityChange={setAuctionOpacity}
                rockStrataLegend={rockStrataOverlay.legend}
                climateLayerMeta={climateOverlay.layerMeta}
                climateStatus={climateOverlay.status}
                climateError={climateOverlay.error}
                stabilitySliceMeta={stabilityOverlay.sliceMeta}
                stabilityStatus={stabilityOverlay.status}
                stabilityError={stabilityOverlay.error}
                elevationStatus={elevationOverlay.status}
                elevationError={elevationOverlay.error}
                vegetationStatus={vegetationOverlay.status}
                vegetationError={vegetationOverlay.error}
              />
            )}
            <MapDrawingUi worldKey={effectiveWcUrl} />
          </div>
          {!isFullscreen && (
            <div className="flex min-w-0 flex-col gap-4 *:shrink-0 @4xl/topsmap:col-start-1 @4xl/topsmap:row-start-2 @4xl/topsmap:overflow-y-auto @4xl/topsmap:overscroll-contain @4xl/topsmap:pr-1 @4xl/topsmap:[contain:size] px-1">
              <LayersSection
                showTranslocators={showTranslocators}
                setShowTranslocators={setShowTranslocators}
                showElkConnections={showElkConnections}
                setShowElkConnections={setShowElkConnections}
                elkConnectionCount={elkConnectionSegments?.length ?? 0}
                filteringActive={filteringActive}
                visibleTranslocatorCount={visibleTranslocatorSegments?.length ?? 0}
                translocatorCount={translocatorCount}
                activeGroupingCount={activeGroupingIds.size}
                onOpenGroupings={openGroupings}
                routes={routes}
                routePlannerOpen={routePlannerOpen}
                routeSelectedIndex={routeSelectedIndex}
                routeFrom={routeFrom}
                routeTo={routeTo}
                onToggleRoutePlanner={toggleRoutePlanner}
                isAdmin={Boolean(isAdmin)}
                showMovementHeatmap={showMovementHeatmap}
                onToggleMovementHeatmap={toggleMovementHeatmap}
                showRecentlyAddedTLs={showRecentlyAddedTLs}
                toggleShowRecentlyAddedTLs={toggleShowRecentlyAddedTLs}
                recentTLCount={recentTLIdSet.size}
                editingGrouping={editingGrouping}
                setEditingGroupingId={setEditingGroupingId}
                showLandmarks={showLandmarks}
                setShowLandmarks={setShowLandmarks}
                landmarkCount={landmarkCount}
                showMisc={showMisc}
                setShowMisc={setShowMisc}
                miscCount={miscCount}
                showTerminus={showTerminus}
                setShowTerminus={setShowTerminus}
                terminusCount={terminusCount}
                tradersLoaded={Boolean(tradersQuery.data)}
                showTraders={showTraders}
                setShowTraders={setShowTraders}
                traderCount={traderCount}
                traderColors={traderColors}
                traderTypeFilterSet={traderTypeFilterSet}
                toggleTraderType={toggleTraderType}
              />
              {showAdvancedMapOptions && (
                <AdvancedLayersSection
                  showAdvancedMapOptions={showAdvancedMapOptions}
                  showOceans={showOceans}
                  setShowOceans={setShowOceans}
                  showRecordedBrokenTLs={showRecordedBrokenTLs}
                  setShowRecordedBrokenTLs={setShowRecordedBrokenTLs}
                  recordedBrokenTLsCount={unfixedBrokenTLs?.length ?? 0}
                  hasAccount={Boolean(accountMeQuery.data?.user)}
                  showTraderClaims={showTraderClaims}
                  setShowTraderClaims={setShowTraderClaims}
                  traderClaimsCount={traderClaimsQuery.data?.length ?? 0}
                  auctionLayer={auctionLayer}
                  setAuctionLayer={setAuctionLayer}
                  auctionOpacity={auctionOpacity}
                  setAuctionOpacity={setAuctionOpacity}
                  showRockStrata={showRockStrata}
                  setShowRockStrata={setShowRockStrata}
                  rockStrataKind={rockStrataKind}
                  setRockStrataKind={setRockStrataKind}
                  rockStrataKeepCodes={rockStrataKeepCodes}
                  setRockStrataKeepCodes={setRockStrataKeepCodes}
                  rockStrataHalfBlocks={rockStrataHalfBlocks}
                  setRockStrataHalfBlocks={setRockStrataHalfBlocks}
                  rockStrataOpacity={rockStrataOpacity}
                  setRockStrataOpacity={setRockStrataOpacity}
                  rockStrataLegend={rockStrataOverlay.legend}
                  rockStrataWarnBlocky={rockStrataOverlay.warnBlocky}
                  rockStrataSourceBlocksPerPixel={rockStrataOverlay.sourceBlocksPerPixel}
                  rockStrataStatus={rockStrataOverlay.status}
                  rockStrataError={rockStrataOverlay.error}
                  usingWebCartographer={usingWebCartographer}
                  climateLayerMeta={climateOverlay.layerMeta}
                  climateStatus={climateOverlay.status}
                  climateError={climateOverlay.error}
                  climateVisible={climateVisible}
                  climateHoverCoords={climateVisible ? climateHoverCoords : null}
                  climateHoverSample={climateHoverSample}
                  climateAltitudeY={climateAltitudeY}
                  stabilitySliceMeta={stabilityOverlay.sliceMeta}
                  stabilityStatus={stabilityOverlay.status}
                  stabilityError={stabilityOverlay.error}
                  elevationStatus={elevationOverlay.status}
                  elevationError={elevationOverlay.error}
                  elevationVisible={elevationVisible}
                  elevationHoverCoords={elevationVisible ? climateHoverCoords : null}
                  elevationHoverSample={elevationHoverSample}
                  vegetationStatus={vegetationOverlay.status}
                  vegetationError={vegetationOverlay.error}
                  vegetationVisible={vegetationVisible}
                  vegetationHoverCoords={vegetationVisible ? climateHoverCoords : null}
                  vegetationHoverSample={vegetationHoverSample}
                  siteSearchOpen={siteSearchOpen}
                  onToggleSiteSearch={toggleSiteSearch}
                />
              )}
              {!usingWebCartographer && stats && statsQuery.data && (
                <MapStatsHeader stats={statsQuery.data} generatedAt={selectedLevelGeneratedAt} />
              )}
              {isAdmin && selectedDeposit && (
                <AdminSelectedDepositBar
                  selectedDeposit={selectedDeposit}
                  onDismiss={() => setSelectedDeposit(null)}
                />
              )}
              <LandmarkManagementCard onLandmarksChanged={reloadLandmarks} />
            </div>
          )}
        </div>
        <TLGroupingsDrawer
          open={groupingsOpen}
          onOpenChange={setGroupingsOpen}
          store={groupingsStore}
          allSegments={translocatorSegments}
          viewMode={groupingsViewMode}
          onViewModeChange={setGroupingsViewMode}
          activeGroupingIds={activeGroupingIds}
          onToggleActive={toggleActiveGrouping}
          editingGroupingId={editingGroupingId}
          onStartEditing={(id) => {
            setEditingGroupingId(id);
            setGroupingsOpen(false);
          }}
          onStopEditing={() => setEditingGroupingId(null)}
        />
        <RoutePlannerPanel />
        <SiteFinderPanel search={siteSearch} traderColors={traderColors} />
        <SailboatRoutePlannerPanel
          baseUrl={effectiveWcUrl}
          ext={effectiveTileFormat}
          boatTLs={boatTLs}
        />
        {/* {isAdmin && (
          <ResourcesDrawer
            open={resourcesDrawerOpen}
            onOpenChange={setResourcesDrawerOpen}
            state={resourcesOverlay}
          />
        )} */}
        <GoToDialog
          open={goToDialogOpen}
          onOpenChange={setGoToDialogOpen}
          goToError={goToError}
          goToXInput={goToXInput}
          goToZInput={goToZInput}
          setGoToXInput={setGoToXInput}
          setGoToZInput={setGoToZInput}
          handleGoToSubmit={handleGoToSubmit}
          lastViewportRef={lastViewportRef}
          setGoToError={setGoToError}
        />
        <WCOfficialDownDialog
          open={wcDownOpen}
          onOpenChange={setWcDownOpen}
          onSwitchToBackup={handleSwitchToBackup}
          onSnooze={handleSnoozeWcDown}
          backupAvailable={
            CAIRN_BACKUP_MAP_URL.length > 0 || webCartographerUrl !== FALLBACK_BACKUP_WC_URL
          }
          backupKind={CAIRN_BACKUP_MAP_URL.length > 0 ? "cairn" : "alternate-host"}
          statusCode={wcUpstreamStatus}
        />
      </CardContent>
    </Card>
  );
}
