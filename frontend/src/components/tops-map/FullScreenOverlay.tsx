import {
  Compass,
  Flame,
  Layers,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  Route,
  Sailboat,
  Search,
  SlidersHorizontal,
  Waypoints,
  X,
} from "lucide-react";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { Slider } from "../ui/slider";
import { Combobox } from "../ui/combobox";
import { useAppDispatch, useAppSelector, useReduxState } from "@/store/hooks";
import { useCallback, useMemo, useState } from "react";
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
  setRockStrataKeepCodes as setRockStrataKeepCodesAction,
  toggleTraderTypeFilter as toggleTraderTypeFilterAction,
  setShowFullscreen as setShowFullscreenAction,
  toggleShowRecentlyAdded as toggleShowRecentlyAddedAction,
  setShowTLsInRadius as setShowTLsInRadiusAction,
  setTLRadiusBlocks as setTLRadiusBlocksAction,
  setFullscreenControlsCollapsed as setFullscreenControlsCollapsedAction,
} from "@/store/slices/mapView";
import { setRoutePlannerOpen, setRouteShowMovementHeatmap } from "@/store/slices/routePlanner";
import { setSailboatOpen, setSailboatBoatTLEditMode } from "@/store/slices/sailboatRoute";
import { openSiteSearchPanel } from "@/store/slices/siteSearch";
import { useRecordedMapFeatures } from "@/hooks/useRecordedMapFeatures";
import { useActiveTranslocators } from "@/hooks/useActiveTranslocators";
import { filterFixedBrokenTLs } from "@/lib/tops-map-view/broken-tl-fixed";
import { useTraderClaims } from "@/hooks/useTraderClaims";
import { formatDuration } from "@/lib/formatting/format-duration";
import { useTranslation } from "@/lib/i18n";

// Static count of ocean bodies in the canonical server snapshot
// (`frontend/src/assets/Oceans/oceans.json` -> `bodies.length`). Hardcoded
// because server size is fixed and we don't want to ship the ~1 MB JSON
// to clients just to read its length.
export const OCEANS_TOTAL_COUNT = 1236;
import {
  TRADER_TYPES,
  TRADER_TYPE_LABELS,
  type TraderType,
} from "@/lib/tops-map-view/trader-types";
import { useTraderColors } from "@/hooks/useTraderColors";
import { HomePositionControls } from "./HomePositionControls";
import { ClimateControlsPanel } from "./ClimateControlsPanel";
import { TemporalStabilityPanel } from "./TemporalStabilityPanel";
import { ElevationPanel } from "./ElevationPanel";
import { VegetationPanel } from "./VegetationPanel";
import { PlayerClaimsControl } from "./PlayerClaimsControl";
import { RapidsControl } from "./RapidsControl";
import { CollapsibleSection } from "./CollapsibleSection";
import { WorldDataIcon } from "./WorldDataIcon";
import { AuctionHeatmapControl, type AuctionLayer } from "./AuctionHeatmapControl";
import type { LegendEntry } from "@/lib/rockstrata/types";
import type { ClimateLayerMeta } from "@/lib/climate/types";
import type { StabilitySliceMeta } from "@/lib/stability/types";
import { cn } from "@/lib/helpers/utils";

type FullscreenControlsOverlayProps = {
  translocatorCount: number;
  visibleTranslocatorCount: number;
  elkConnectionCount: number;
  filteringActive: boolean;
  landmarkCount: number;
  serverLandmarkCount: number;
  miscCount: number;
  terminusCount: number;
  traderCount: number;
  recentTLCount: number;
  activeGroupingCount: number;
  onOpenGroupings: () => void;
  landmarkSearch: string;
  landmarkSuggestions: string[];
  landmarkSuggestionBadges?: Record<string, string>;
  onLandmarkSearchChange: (next: string) => void;
  onLandmarkSelect: (name: string) => void;
  favoriteStartingPosition: { x: number; z: number; zoom?: number } | null;
  canSaveCurrentAsHome: boolean;
  onJumpHome: () => void;
  onSaveCurrentAsHome: () => void;
  onClearHome: () => void;
  onOpenGoToDialog: () => void;
  auctionLayer: AuctionLayer;
  onAuctionLayerChange: (next: AuctionLayer) => void;
  auctionOpacity: number;
  onAuctionOpacityChange: (next: number) => void;
  /** Rock-strata legend (null while disabled / loading). */
  rockStrataLegend: LegendEntry[] | null;
  /** Climate active-layer metadata (null while disabled / loading). */
  climateLayerMeta: ClimateLayerMeta | null;
  /** Climate overlay status pill (loading / error). */
  climateStatus: "idle" | "loading" | "ready" | "error";
  climateError: string | null;
  /** Temporal-stability active-slice metadata (null while disabled / loading). */
  stabilitySliceMeta: StabilitySliceMeta | null;
  /** Temporal-stability overlay status pill (loading / error). */
  stabilityStatus: "idle" | "loading" | "ready" | "error";
  stabilityError: string | null;
  /** Elevation overlay status pill (loading / error). */
  elevationStatus: "idle" | "loading" | "ready" | "error";
  elevationError: string | null;
  /** Vegetation (forest) overlay status pill (loading / error). */
  vegetationStatus: "idle" | "loading" | "ready" | "error";
  vegetationError: string | null;
};

/**
 * Floating control surfaces rendered over the map while in fullscreen mode.
 * Kept to the minimum required interactions (exit, groupings, TL/landmark
 * toggles, recently-added filter, landmark search) so the map itself stays
 * the focus. The panel is `pointer-events-none` at the root and individual
 * controls re-enable pointer events, allowing the user to pan the map
 * through the gaps between panels.
 */
export function FullscreenControlsOverlay({
  translocatorCount,
  visibleTranslocatorCount,
  elkConnectionCount,
  filteringActive,
  landmarkCount,
  serverLandmarkCount,
  miscCount,
  terminusCount,
  traderCount,
  recentTLCount,
  activeGroupingCount,
  onOpenGroupings,
  landmarkSearch,
  landmarkSuggestions,
  landmarkSuggestionBadges,
  onLandmarkSearchChange,
  onLandmarkSelect,
  favoriteStartingPosition,
  canSaveCurrentAsHome,
  onJumpHome,
  onSaveCurrentAsHome,
  onClearHome,
  onOpenGoToDialog,
  auctionLayer,
  onAuctionLayerChange,
  auctionOpacity,
  onAuctionOpacityChange,
  rockStrataLegend,
  climateLayerMeta,
  climateStatus,
  climateError,
  stabilitySliceMeta,
  stabilityStatus,
  stabilityError,
  elevationStatus,
  elevationError,
  vegetationStatus,
  vegetationError,
}: FullscreenControlsOverlayProps) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const traderColors = useTraderColors();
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
  const showTraders = useAppSelector((s) => s.mapView.showTraders);
  const setShowTraders = useCallback(
    (next: boolean) => dispatch(setShowTradersAction(next)),
    [dispatch],
  );

  // Oceans overlay is a special case: it's very expensive to render, so we want to keep it off by default and let users explicitly opt in when they want to see it. Because of this, its visibility state is kept local and not synced to the Redux store (unlike the other overlays), so it won't affect users who don't care about oceans and won't be accidentally toggled on by users who do.
  // const [showOceans, setShowOceans] = useState(false);
  const showOceans = useAppSelector((s) => s.mapView.showOceans);
  const setShowOceans = useCallback(
    (next: boolean) => dispatch(setShowOceansAction(next)),
    [dispatch],
  );
  const showRecordedBrokenTLs = useAppSelector((s) => s.mapView.showRecordedBrokenTLs);
  const setShowRecordedBrokenTLs = useCallback(
    (next: boolean) => dispatch(setShowRecordedBrokenTLsAction(next)),
    [dispatch],
  );
  const showTraderClaims = useAppSelector((s) => s.mapView.showTraderClaims);
  const setShowTraderClaims = useCallback(
    (next: boolean) => dispatch(setShowTraderClaimsAction(next)),
    [dispatch],
  );
  const showRockStrata = useAppSelector((s) => s.mapView.showRockStrata);
  const setShowRockStrata = useCallback(
    (next: boolean) => dispatch(setShowRockStrataAction(next)),
    [dispatch],
  );
  const rockStrataKeepCodes = useAppSelector((s) => s.mapView.rockStrataKeepCodes);
  const setRockStrataKeepCodes = useCallback(
    (next: string[] | null) => dispatch(setRockStrataKeepCodesAction(next)),
    [dispatch],
  );
  const rockStrataAllCodes = useMemo(
    () => rockStrataLegend?.map((e) => e.code) ?? [],
    [rockStrataLegend],
  );
  const rockStrataKeptSet = useMemo(
    () =>
      rockStrataKeepCodes == null ? new Set(rockStrataAllCodes) : new Set(rockStrataKeepCodes),
    [rockStrataKeepCodes, rockStrataAllCodes],
  );
  const toggleRockStrataCode = useCallback(
    (code: string) => {
      const next = new Set(rockStrataKeptSet);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      setRockStrataKeepCodes(Array.from(next));
    },
    [rockStrataKeptSet, setRockStrataKeepCodes],
  );
  // Account-level gate: the Oceans toggle in fullscreen is only visible
  // when the user has opted into "Show additional options on Map" from
  // their account preferences. Default OFF.
  const showAdvancedMapOptions = useAppSelector((s) => s.mapView.showAdvancedMapOptions);
  const recordedFeaturesQuery = useRecordedMapFeatures(
    showTraders || (showAdvancedMapOptions && showRecordedBrokenTLs),
  );
  const recordedFeatures = recordedFeaturesQuery.data;
  const { segments: activeTranslocators } = useActiveTranslocators();
  const unfixedBrokenTLCount = useMemo(
    () =>
      recordedFeatures
        ? filterFixedBrokenTLs(recordedFeatures.brokenTLs, activeTranslocators).length
        : 0,
    [recordedFeatures, activeTranslocators],
  );
  const traderClaimsQuery = useTraderClaims(showAdvancedMapOptions && showTraderClaims);
  const traderTypeFilter = useAppSelector((s) => s.mapView.traderTypeFilter);
  const traderTypeFilterSet = useMemo(() => new Set<string>(traderTypeFilter), [traderTypeFilter]);
  const toggleTraderType = useCallback(
    (t: TraderType) => dispatch(toggleTraderTypeFilterAction(t)),
    [dispatch],
  );
  // Fullscreen mode (local, not persisted): hides the page chrome and renders
  // the map at viewport size with floating control panels.
  // const [isFullscreen, setIsFullscreen] = useState(false);
  const isFullscreen = useReduxState("mapView.isFullscreen");
  const setIsFullscreen = useCallback(
    (next: boolean) => dispatch(setShowFullscreenAction(next)),
    [dispatch],
  );
  // "Emphasize recently added TLs" augments the favourites filter. When ON, the
  // visible TL set is the union of (active grouping members) and TLs whose
  // `meta.addedAt` falls inside RECENT_TL_WINDOW_MS — so a user can keep
  // their favourite groupings *and* still see freshly contributed segments
  // from the community.
  const showRecentlyAddedTLsRaw = useAppSelector((s) => s.mapView.showRecentlyAdded);
  // WC geojson exports lack `addedAt` timestamps so the recently-added
  // augmentation has no signal there. Mirror the gate in TOPSMapViewPage
  // so the FS overlay matches: hide the toggle and force the effect off
  // without clobbering the persisted preference.
  const usingWebCartographer = true; // useAppSelector((s) => s.mapView.mapSource) === "webcartographer";
  const showRecentlyAddedTLs = showRecentlyAddedTLsRaw; //&& !usingWebCartographer;
  const toggleShowRecentlyAddedTLs = useCallback(
    (next?: boolean) => dispatch(toggleShowRecentlyAddedAction(next)),
    [dispatch],
  );
  // Cursor-radius cull for the TL overlay — keeps the page snappy when
  // 4000+ TL pairs are visible by only drawing TLs near the mouse plus
  // any TLs that belong to active / being-edited groupings.
  const showTLsInRadius = useAppSelector((s) => s.mapView.showTLsInRadius);
  const tlRadiusBlocks = useAppSelector((s) => s.mapView.tlRadiusBlocks);
  const setShowTLsInRadius = useCallback(
    (next: boolean) => dispatch(setShowTLsInRadiusAction(next)),
    [dispatch],
  );
  const setTLRadiusBlocks = useCallback(
    (next: number) => dispatch(setTLRadiusBlocksAction(next)),
    [dispatch],
  );
  // Route planner state — the open button mirrors the non-fullscreen one
  // so users can summon the planner sheet without leaving fullscreen.
  const routePlannerOpen = useAppSelector((s) => s.routePlanner.isOpen);
  const isAdmin = useReduxState("auth.isAdmin");
  const showMovementHeatmap = useAppSelector((s) => s.routePlanner.showMovementHeatmap);
  // Sailboat (water) route planner: an open toggle + the admin "mark
  // boat-friendly TLs" edit mode.
  const sailboatOpen = useAppSelector((s) => s.sailboatRoute.isOpen);
  const siteSearchOpen = useAppSelector((s) => s.siteSearch.isOpen);
  const boatTLEditMode = useAppSelector((s) => s.sailboatRoute.boatTLEditMode);
  const sailboatRoute = useAppSelector((s) => s.sailboatRoute.route);
  // Active-route signals so the fullscreen Route button can advertise an
  // active route the same way the non-fullscreen toolbar button does.
  const routes = useAppSelector((s) => s.routePlanner.routes);
  const routeSelectedIndex = useAppSelector((s) => s.routePlanner.selectedIndex);
  const routeFrom = useAppSelector((s) => s.routePlanner.from);
  const routeTo = useAppSelector((s) => s.routePlanner.to);
  const activeRoute = routes.length > 0 ? (routes[routeSelectedIndex] ?? routes[0]) : null;
  // On phones the floating panels cover most of the map, so they collapse
  // behind FABs by default. On `sm+` viewports they're always shown and the
  // FABs are hidden (see the `sm:` utility classes below).
  const [controlsOpen, setControlsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  // Persisted "declutter" toggle for `sm+` (small laptop) screens: hides the
  // right-side layer toggles and the bottom-left landmark search so the map
  // is unobstructed, without disabling any active overlays. A no-op on
  // phones, where the FABs already govern panel visibility.
  const controlsCollapsed = useAppSelector((s) => s.mapView.fullscreenControlsCollapsed);
  const setControlsCollapsed = useCallback(
    (next: boolean) => dispatch(setFullscreenControlsCollapsedAction(next)),
    [dispatch],
  );
  return (
    <div className="pointer-events-none absolute inset-0 z-10">
      {/* Top-left: exit fullscreen. */}
      <div className="pointer-events-auto absolute top-16 left-3 sm:left-6 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="default"
          onClick={() => setIsFullscreen(false)}
          title={t("topsMap.exitFullscreen")}
          className="shadow-lg ring-2 ring-primary/40 ring-offset-2 ring-offset-background font-semibold"
        >
          <Minimize2 className="size-5 mr-1.5" />
          {t("topsMap.exitFullscreen")}
        </Button>
        <HomePositionControls
          favorite={favoriteStartingPosition}
          canSaveCurrent={canSaveCurrentAsHome}
          onJumpHome={onJumpHome}
          onSaveCurrent={onSaveCurrentAsHome}
          onClear={onClearHome}
          compact
        />
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={onOpenGoToDialog}
          title={t("topsMap.jumpToCoordinateShortcut")}
          className="shadow-md"
        >
          <Search className="size-4 mr-1" />
          {t("topsMap.goToCoordinate")}
        </Button>
        {/* `sm+` declutter toggle: collapses the layer-toggle panel + landmark
            search so the map is unobstructed. Hidden on phones, where the
            bottom-right FABs already serve this role. */}
        <Button
          type="button"
          variant={controlsCollapsed ? "default" : "secondary"}
          size="sm"
          onClick={() => setControlsCollapsed(!controlsCollapsed)}
          title={controlsCollapsed ? t("topsMap.showControls") : t("topsMap.hideControls")}
          aria-pressed={controlsCollapsed}
          className="hidden sm:inline-flex shadow-md"
        >
          {controlsCollapsed ? (
            <PanelRightOpen className="size-4 mr-1" />
          ) : (
            <PanelRightClose className="size-4 mr-1" />
          )}
          {controlsCollapsed ? t("topsMap.showControls") : t("topsMap.hideControls")}
        </Button>
      </div>

      {/* Top-right: stacked toggles + groupings. Capped height + internal
          scroll so the column never runs off-screen (e.g. zoomed in on a
          laptop); width shrinks on small viewports. On phones it's collapsed
          behind the FAB below and only shown when `controlsOpen`. */}
      <div
        className={cn(
          "pointer-events-auto absolute top-16 right-3 sm:right-6 flex-col gap-2 overflow-y-auto overscroll-contain [scrollbar-gutter:stable] pb-2 pr-1",
          "max-h-[calc(100dvh-8rem)] w-[min(85vw,20rem)]",
          controlsOpen ? "flex" : "hidden",
          controlsCollapsed ? "sm:hidden" : "sm:flex",
        )}
      >
        {/* Mobile-only header to dismiss the panel. */}
        <div className="flex sm:hidden justify-end">
          <Button
            type="button"
            variant="secondary"
            size="icon-sm"
            className="shadow-md"
            onClick={() => setControlsOpen(false)}
            aria-label={t("common.close")}
          >
            <X className="size-4" />
          </Button>
        </div>
        <CollapsibleSection
          title={t("topsMap.layerGroups.navigate")}
          icon={<Compass className="size-4 text-muted-foreground" />}
          className="shadow-md backdrop-blur"
          contentClassName="px-2 pb-2"
          defaultOpen
        >
          <div
            onClick={() => setShowServerLandmarks(!showServerLandmarks)}
            className="cursor-pointer flex items-center gap-2 rounded-md border bg-background/95 px-3 py-2 text-sm shadow-md backdrop-blur"
          >
            <Switch
              checked={showServerLandmarks}
              aria-label={t("topsMap.showServerLandmarksOverlay")}
            />
            <Label className="cursor-pointer text-xs leading-tight">
              {t("topsMap.showServerLandmarks")}
              <span className="block text-[10px] text-muted-foreground">
                {t("topsMap.showServerLandmarksSubtitle")}
              </span>
            </Label>
            <span className="ml-auto text-xs text-muted-foreground select-none">
              {serverLandmarkCount.toLocaleString()}
            </span>
          </div>
          <div
            onClick={() => setShowTranslocators(!showTranslocators)}
            className="cursor-pointer flex items-center gap-2 rounded-md border bg-background/95 px-3 py-2 text-sm shadow-md backdrop-blur"
          >
            <Switch checked={showTranslocators} aria-label={t("topsMap.showTranslocatorOverlay")} />
            <Label className="cursor-pointer">{t("topsMap.showTranslocators")}</Label>
            <span className="ml-auto text-xs text-muted-foreground select-none">
              {filteringActive
                ? `${visibleTranslocatorCount.toLocaleString()} / ${translocatorCount.toLocaleString()}`
                : translocatorCount.toLocaleString()}
            </span>
          </div>
          <div
            onClick={() => setShowElkConnections(!showElkConnections)}
            className="cursor-pointer flex items-center gap-2 rounded-md border bg-background/95 px-3 py-2 text-sm shadow-md backdrop-blur"
          >
            <Switch
              checked={showElkConnections}
              aria-label={t("topsMap.emphasizeElkConnectionsOverlay")}
            />
            <Label className="cursor-pointer text-xs leading-tight">
              {t("topsMap.emphasizeElkConnections")}
            </Label>
            <span className="ml-auto text-xs text-muted-foreground select-none">
              {elkConnectionCount.toLocaleString()}
            </span>
          </div>
          <div
            onClick={() => showTranslocators && toggleShowRecentlyAddedTLs(!showRecentlyAddedTLs)}
            className={cn(
              "flex items-center gap-2 rounded-md border bg-background/95 px-3 py-2 text-sm shadow-md backdrop-blur",
              {
                "opacity-50": !showTranslocators,
                "cursor-pointer": showTranslocators,
                // "hidden": usingWebCartographer,
              },
            )}
          >
            <Switch
              disabled={!showTranslocators}
              checked={showRecentlyAddedTLs}
              aria-label={t("topsMap.emphasizeRecentlyAddedTranslocators")}
            />
            <Label
              className={cn(" text-xs leading-tight", {
                "cursor-pointer": showTranslocators,
              })}
            >
              {t("topsMap.recentlyAddedTitle")}
              <span className="block text-[10px] text-muted-foreground">
                {t("topsMap.recentlyAddedSubtitle", { days: 14 })}
              </span>
            </Label>
            <span className="ml-auto text-xs text-muted-foreground select-none">
              {recentTLCount.toLocaleString()}
            </span>
          </div>
          <div
            className={cn(
              "flex flex-col gap-2 rounded-md border bg-background/95 px-3 py-2 text-sm shadow-md backdrop-blur",
              {
                "opacity-50": !showTranslocators,
              },
            )}
          >
            <div
              onClick={() => showTranslocators && setShowTLsInRadius(!showTLsInRadius)}
              className={cn("flex items-center gap-2", {
                "cursor-pointer": showTranslocators,
              })}
            >
              <Switch
                disabled={!showTranslocators}
                checked={showTLsInRadius}
                aria-label={t("topsMap.showTLsInRadius")}
              />
              <Label
                className={cn("text-xs leading-tight", {
                  "cursor-pointer": showTranslocators,
                })}
              >
                {t("topsMap.showTLsInRadiusTitle")}
                <span className="block text-[10px] text-muted-foreground">
                  {t("topsMap.showTLsInRadiusSubtitle")}
                </span>
              </Label>
            </div>
            {showTLsInRadius && showTranslocators && (
              <div className="flex flex-col gap-1 pl-6">
                <div className="flex items-center justify-between text-xs">
                  <Label className="text-xs">{t("topsMap.tlRadiusBlocks")}</Label>
                  <span className="font-medium text-foreground tabular-nums">
                    {tlRadiusBlocks.toLocaleString()} {t("topsMap.blocks")}
                  </span>
                </div>
                <Slider
                  value={tlRadiusBlocks}
                  min={100}
                  max={5000}
                  step={50}
                  onValueChange={setTLRadiusBlocks}
                  aria-label={t("topsMap.tlRadiusBlocks")}
                />
              </div>
            )}
          </div>
          <div
            onClick={() => setShowLandmarks(!showLandmarks)}
            className="cursor-pointer flex items-center gap-2 rounded-md border bg-background/95 px-3 py-2 text-sm shadow-md backdrop-blur"
          >
            <Switch checked={showLandmarks} aria-label={t("topsMap.showLandmarksOverlay")} />
            <Label className="cursor-pointer">{t("topsMap.showLandmarks")}</Label>
            <span className="ml-auto text-xs text-muted-foreground select-none">
              {landmarkCount.toLocaleString()}
            </span>
          </div>
          {miscCount > 0 && (
            <div
              onClick={() => setShowMisc(!showMisc)}
              className="cursor-pointer flex items-center gap-2 rounded-md border bg-background/95 px-3 py-2 text-sm shadow-md backdrop-blur"
            >
              <Switch checked={showMisc} aria-label={t("topsMap.showMiscOverlay")} />
              <Label className="cursor-pointer text-xs leading-tight">
                {t("topsMap.showMisc")}
                <span className="block text-[10px] text-muted-foreground">
                  {t("topsMap.showMiscSubtitle")}
                </span>
              </Label>
              <span className="ml-auto text-xs text-muted-foreground select-none">
                {miscCount.toLocaleString()}
              </span>
            </div>
          )}
          <div
            onClick={() => setShowTerminus(!showTerminus)}
            className="cursor-pointer flex items-center gap-2 rounded-md border bg-background/95 px-3 py-2 text-sm shadow-md backdrop-blur"
          >
            <Switch
              checked={showTerminus}
              aria-label={t("topsMap.showTerminusTeleportersOverlay")}
            />
            <Label className="cursor-pointer">{t("topsMap.showTerminusTeleporters")}</Label>
            <span className="ml-auto text-xs text-muted-foreground select-none">
              {terminusCount.toLocaleString()}
            </span>
          </div>
          <div className="flex flex-col rounded-md border bg-background/95 px-3 py-2 text-sm shadow-md backdrop-blur">
            <div
              onClick={() => setShowTraders(!showTraders)}
              className="cursor-pointer flex items-center gap-2"
            >
              <Switch checked={showTraders} aria-label={t("topsMap.showTradersOverlay")} />
              <Label className="cursor-pointer">{t("topsMap.showTraders")}</Label>
              <span className="ml-auto text-xs text-muted-foreground select-none">
                {traderCount.toLocaleString()}
              </span>
            </div>
            <div
              className="grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none"
              style={{
                gridTemplateRows: showTraders && traderCount > 0 ? "1fr" : "0fr",
              }}
              aria-hidden={!(showTraders && traderCount > 0)}
              inert={!(showTraders && traderCount > 0)}
            >
              <div className="overflow-hidden min-h-0">
                <div className="flex flex-wrap gap-1 pt-2">
                  {TRADER_TYPES.map((t, i) => {
                    const active = traderTypeFilterSet.has(t);
                    return (
                      <button
                        key={t}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleTraderType(t);
                        }}
                        tabIndex={showTraders && traderCount > 0 ? 0 : -1}
                        className={cn(
                          "select-none rounded-full border px-2 py-0.5 text-xs cursor-pointer",
                          showTraders &&
                            traderCount > 0 &&
                            "animate-in fade-in-0 slide-in-from-top-1 fill-mode-both",
                          "transition-colors duration-150",
                          active ? "bg-foreground text-background" : "bg-background",
                        )}
                        style={{
                          borderColor: traderColors[t],
                          animationDelay: `${i * 35}ms`,
                          animationDuration: "260ms",
                        }}
                        aria-pressed={active}
                        title={TRADER_TYPE_LABELS[t]}
                      >
                        <span
                          aria-hidden
                          className="mr-1 inline-block h-2 w-2 rounded-full align-middle"
                          style={{ backgroundColor: traderColors[t] }}
                        />
                        {TRADER_TYPE_LABELS[t]}
                      </button>
                    );
                  })}
                  {traderTypeFilterSet.size > 0 && (
                    <span
                      className={cn(
                        "text-[10px] text-muted-foreground ml-1 self-center",
                        showTraders && traderCount > 0 && "animate-in fade-in-0 fill-mode-both",
                      )}
                      style={{
                        animationDelay: `${TRADER_TYPES.length * 35}ms`,
                        animationDuration: "260ms",
                      }}
                    >
                      {t("topsMap.showingTypes", {
                        shown: traderTypeFilterSet.size,
                        total: TRADER_TYPES.length,
                      })}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </CollapsibleSection>
        {showAdvancedMapOptions && (
          <CollapsibleSection
            title={t("topsMap.layerGroups.worldData")}
            icon={<SlidersHorizontal className="size-4 text-muted-foreground" />}
            className="shadow-md backdrop-blur"
            contentClassName="px-2 pb-2"
          >
            {showAdvancedMapOptions && (
              <Button
                type="button"
                variant={siteSearchOpen ? "default" : "secondary"}
                size="sm"
                className="shadow-md"
                onClick={() => openSiteSearchPanel(dispatch, !siteSearchOpen)}
                title={t("siteSearch.openTooltip")}
              >
                <Search className="size-4 mr-1" />
                {t("siteSearch.openButton")}
              </Button>
            )}
            <AuctionHeatmapControl
              variant="fullscreen"
              layer={auctionLayer}
              onLayerChange={onAuctionLayerChange}
              opacity={auctionOpacity}
              onOpacityChange={onAuctionOpacityChange}
            />
            <div
              onClick={() => setShowOceans(!showOceans)}
              className={cn(
                "cursor-pointer flex items-center gap-2 rounded-md border bg-background/95 px-3 py-2 text-sm shadow-md backdrop-blur",
                !showAdvancedMapOptions && "hidden",
              )}
            >
              <Switch checked={showOceans} aria-label={t("topsMap.showOceansOverlay")} />
              <WorldDataIcon layer="oceans" />
              <Label className="cursor-pointer">{t("topsMap.oceans")}</Label>
              <span className="text-xs text-muted-foreground">
                {t("topsMap.totalCount", { count: OCEANS_TOTAL_COUNT.toLocaleString() })}
              </span>
            </div>
            <div
              onClick={() => setShowRecordedBrokenTLs(!showRecordedBrokenTLs)}
              className={cn(
                "cursor-pointer flex items-center gap-2 rounded-md border bg-background/95 px-3 py-2 text-sm shadow-md backdrop-blur",
                !showAdvancedMapOptions && "hidden",
              )}
            >
              <Switch
                checked={showRecordedBrokenTLs}
                aria-label={t("topsMap.showRecordedBrokenTLsOverlay")}
              />
              <WorldDataIcon layer="brokenTLs" />
              <Label className="cursor-pointer">{t("topsMap.showRecordedBrokenTLs")}</Label>
              <span className="text-xs text-muted-foreground">
                {t("topsMap.totalCount", {
                  count: unfixedBrokenTLCount.toLocaleString(),
                })}
              </span>
            </div>
            <RapidsControl variant="fullscreen" />
            <div
              onClick={() => setShowTraderClaims(!showTraderClaims)}
              className={cn(
                "cursor-pointer flex items-center gap-2 rounded-md border bg-background/95 px-3 py-2 text-sm shadow-md backdrop-blur",
                !showAdvancedMapOptions && "hidden",
              )}
            >
              <Switch
                checked={showTraderClaims}
                aria-label={t("topsMap.showTraderClaimsOverlay")}
              />
              <WorldDataIcon layer="traderClaims" />
              <Label className="cursor-pointer">{t("topsMap.showTraderClaims")}</Label>
              <span className="text-xs text-muted-foreground">
                {t("topsMap.totalCount", {
                  count: (traderClaimsQuery.data?.length ?? 0).toLocaleString(),
                })}
              </span>
            </div>
            <div className={cn(!showAdvancedMapOptions && "hidden")}>
              <PlayerClaimsControl variant="fullscreen" />
            </div>
            <div
              className={cn(
                "flex flex-col rounded-md border bg-background/95 px-3 py-2 text-sm shadow-md backdrop-blur",
                !showAdvancedMapOptions && "hidden",
              )}
            >
              <div
                onClick={() => setShowRockStrata(!showRockStrata)}
                className="cursor-pointer flex items-center gap-2"
              >
                <Switch checked={showRockStrata} aria-label={t("topsMap.showRockStrataOverlay")} />
                <WorldDataIcon layer="rockStrata" />
                <Label className="cursor-pointer">{t("topsMap.rockStrata")}</Label>
              </div>
              <div
                className="grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none"
                style={{
                  gridTemplateRows:
                    showRockStrata && rockStrataLegend && rockStrataLegend.length > 0
                      ? "1fr"
                      : "0fr",
                }}
                aria-hidden={!(showRockStrata && rockStrataLegend && rockStrataLegend.length > 0)}
                inert={!(showRockStrata && rockStrataLegend && rockStrataLegend.length > 0)}
              >
                <div className="overflow-hidden min-h-0">
                  <div className="flex flex-wrap gap-1 pt-2 max-h-56 overflow-y-auto pr-1">
                    {(rockStrataLegend ?? []).map((e, i) => {
                      const active = rockStrataKeptSet.has(e.code);
                      return (
                        <button
                          key={e.code}
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            toggleRockStrataCode(e.code);
                          }}
                          tabIndex={showRockStrata ? 0 : -1}
                          className={cn(
                            "select-none rounded-full border px-2 py-0.5 text-xs cursor-pointer",
                            showRockStrata &&
                              "animate-in fade-in-0 slide-in-from-top-1 fill-mode-both",
                            "transition-colors duration-150",
                            active ? "bg-foreground text-background" : "bg-background",
                          )}
                          style={{
                            borderColor: e.hexcolor,
                            animationDelay: `${i * 15}ms`,
                            animationDuration: "260ms",
                          }}
                          aria-pressed={active}
                          title={`${e.code} — ${e.pixelCount.toLocaleString()}`}
                        >
                          <span
                            aria-hidden
                            className="mr-1 inline-block h-2 w-2 rounded-full align-middle"
                            style={{ backgroundColor: e.hexcolor }}
                          />
                          {e.code}
                        </button>
                      );
                    })}
                    {(rockStrataLegend ?? []).length > 0 && (
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setRockStrataKeepCodes(rockStrataKeepCodes == null ? [] : null);
                        }}
                        tabIndex={showRockStrata ? 0 : -1}
                        className="select-none rounded-full border px-2 py-0.5 text-xs cursor-pointer text-muted-foreground hover:bg-muted"
                        title={
                          rockStrataKeepCodes == null
                            ? t("topsMap.rockStrataClearAll")
                            : t("topsMap.rockStrataSelectAll")
                        }
                      >
                        {rockStrataKeepCodes == null
                          ? t("topsMap.rockStrataClearAll")
                          : t("topsMap.rockStrataSelectAll")}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
            <div
              className={cn(!showAdvancedMapOptions && "hidden", !usingWebCartographer && "hidden")}
            >
              <ClimateControlsPanel
                layerMeta={climateLayerMeta}
                status={climateStatus}
                error={climateError}
              />
            </div>
            <div
              className={cn(!showAdvancedMapOptions && "hidden", !usingWebCartographer && "hidden")}
            >
              <TemporalStabilityPanel
                sliceMeta={stabilitySliceMeta}
                status={stabilityStatus}
                error={stabilityError}
              />
            </div>
            <div
              className={cn(!showAdvancedMapOptions && "hidden", !usingWebCartographer && "hidden")}
            >
              <ElevationPanel status={elevationStatus} error={elevationError} />
            </div>
            <div
              className={cn(!showAdvancedMapOptions && "hidden", !usingWebCartographer && "hidden")}
            >
              <VegetationPanel status={vegetationStatus} error={vegetationError} />
            </div>
          </CollapsibleSection>
        )}
        <CollapsibleSection
          title={t("topsMap.layerGroups.routes")}
          icon={<Route className="size-4 text-muted-foreground" />}
          className="shadow-md backdrop-blur"
          contentClassName="px-2 pb-2"
          defaultOpen
        >
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onOpenGroupings}
            className="shadow-md"
          >
            <Layers className="size-4 mr-1" />
            {t("topsMap.groupings")}
            {activeGroupingCount > 0 && (
              <span className="ml-1 rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-medium text-primary-foreground select-none">
                {activeGroupingCount}
              </span>
            )}
          </Button>
          <Button
            type="button"
            variant={activeRoute || routePlannerOpen ? "default" : "secondary"}
            size="sm"
            onClick={() => {
              const next = !routePlannerOpen;
              dispatch(setRoutePlannerOpen(next));
              // Both planner panels are right-anchored — keep them mutually
              // exclusive so they never overlap.
              if (next && sailboatOpen) dispatch(setSailboatOpen(false));
            }}
            className={cn(
              "shadow-md",
              activeRoute &&
                "bg-emerald-600 text-white hover:bg-emerald-700 focus-visible:ring-emerald-500 dark:bg-emerald-600 dark:hover:bg-emerald-700",
            )}
            aria-label={
              activeRoute
                ? t("routePlanner.routeActiveAria", {
                    duration: formatDuration(activeRoute.totalSeconds),
                    action: routePlannerOpen
                      ? t("routePlanner.routePlannerHide")
                      : t("routePlanner.routePlannerShow"),
                  })
                : routePlannerOpen
                  ? t("routePlanner.routePlannerHide")
                  : t("routePlanner.routePlannerShow")
            }
            title={
              activeRoute
                ? t("routePlanner.routeActiveTitle", {
                    duration: formatDuration(activeRoute.totalSeconds),
                    count: t("routePlanner.tlHops", { count: activeRoute.tlHops }),
                  })
                : undefined
            }
          >
            <Waypoints className="size-4 mr-1" />
            {t("routePlanner.routeButton")}
            {activeRoute ? (
              <span className="ml-1.5 rounded-full bg-white/25 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums leading-none">
                {formatDuration(activeRoute.totalSeconds)}
              </span>
            ) : routeFrom || routeTo ? (
              <span
                className="ml-1.5 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500"
                aria-hidden="true"
              />
            ) : null}
          </Button>
          <Button
            type="button"
            variant={sailboatRoute?.found || sailboatOpen ? "default" : "secondary"}
            size="sm"
            onClick={() => {
              const next = !sailboatOpen;
              dispatch(setSailboatOpen(next));
              // Keep the two right-anchored planner panels mutually exclusive.
              if (next && routePlannerOpen) dispatch(setRoutePlannerOpen(false));
            }}
            className={cn(
              "shadow-md",
              sailboatRoute?.found &&
                "bg-sky-600 text-white hover:bg-sky-700 focus-visible:ring-sky-500 dark:bg-sky-600 dark:hover:bg-sky-700",
            )}
            title={t("sailboatPlanner.buttonTooltip")}
          >
            <Sailboat className="size-4 mr-1" />
            {t("sailboatPlanner.button")}
          </Button>
        </CollapsibleSection>
        {isAdmin && (
          <CollapsibleSection
            title={"Admin"}
            className="shadow-md backdrop-blur"
            contentClassName="px-2 pb-2"
          >
            <Button
              type="button"
              variant={showMovementHeatmap ? "default" : "secondary"}
              size="sm"
              className="shadow-md"
              onClick={() => dispatch(setRouteShowMovementHeatmap(!showMovementHeatmap))}
              title={t("topsMap.movementHeatmap.tooltip")}
            >
              <Flame className="size-4 mr-1" />
              {t("topsMap.movementHeatmap.button")}
            </Button>

            <Button
              type="button"
              variant={boatTLEditMode ? "default" : "secondary"}
              size="sm"
              className="shadow-md"
              onClick={() => dispatch(setSailboatBoatTLEditMode(!boatTLEditMode))}
              title={t("sailboatPlanner.adminToggleTooltip")}
              aria-pressed={boatTLEditMode}
            >
              <Sailboat className="size-4 mr-1" />
              {t("sailboatPlanner.adminToggle")}
            </Button>
          </CollapsibleSection>
        )}
      </div>

      {/* Bottom-left: landmark search. Collapsed behind a FAB on phones. */}
      <div
        className={cn(
          "pointer-events-auto absolute bottom-6 left-3 sm:left-6 w-[min(90vw,18rem)] rounded-md border bg-background/95 p-2 shadow-md backdrop-blur",
          searchOpen ? "block" : "hidden",
          controlsCollapsed ? "sm:hidden" : "sm:block",
        )}
      >
        <div className="mb-1 flex items-center justify-between">
          <Label
            htmlFor="landmark-search-fullscreen"
            className="flex items-center gap-1 text-xs text-muted-foreground"
          >
            <Search className="size-3" />
            {t("topsMap.searchLandmark")}
          </Label>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="sm:hidden -mr-1"
            onClick={() => setSearchOpen(false)}
            aria-label={t("common.close")}
          >
            <X className="size-4" />
          </Button>
        </div>
        <Combobox
          id="landmark-search-fullscreen"
          placeholder={t("topsMap.typeToSearch")}
          value={landmarkSearch}
          suggestions={landmarkSuggestions}
          badges={landmarkSuggestionBadges}
          onChange={onLandmarkSearchChange}
          onSelect={(name) => {
            onLandmarkSelect(name);
            setSearchOpen(false);
          }}
          dropUp
        />
      </div>

      {/* Mobile-only FABs: toggle the map controls panel and the landmark
          search. Hidden on `sm+` where the panels are always visible. */}
      <div className="pointer-events-auto absolute bottom-6 right-4 flex flex-col gap-3 sm:hidden">
        <Button
          type="button"
          variant="secondary"
          size="icon"
          className="size-12 rounded-full shadow-lg"
          onClick={() => {
            setSearchOpen((v) => !v);
            setControlsOpen(false);
          }}
          aria-label={t("topsMap.searchLandmark")}
          aria-pressed={searchOpen}
        >
          <Search className="size-5" />
        </Button>
        <Button
          type="button"
          variant="default"
          size="icon"
          className="size-12 rounded-full shadow-lg"
          onClick={() => {
            setControlsOpen((v) => !v);
            setSearchOpen(false);
          }}
          aria-label={t("topsMap.layerGroups.layers")}
          aria-pressed={controlsOpen}
        >
          <SlidersHorizontal className="size-5" />
        </Button>
      </div>
    </div>
  );
}
