import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { Button } from "@/components/ui/button";
import { ZoomIn, ZoomOut, RotateCcw, Crosshair } from "lucide-react";
import { FullscreenCtaButton } from "@/components/tops-map/FullscreenCtaButton";
import { TLLegendButton } from "@/components/tops-map-viewer/TLLegendButton";
import { useAppDispatch, useReduxState } from "@/store/hooks";
import {
  setShowFullscreen as setShowFullscreenAction,
  setSelectedRapid as setSelectedRapidAction,
} from "@/store/slices/mapView";
import {
  drawClaimDot,
  drawEmptyClaimMarker,
  hitRapidReach,
  RAPIDS_REACH_CENTER_HIT_PX,
  RAPIDS_REACH_EDGE_HIT_PX,
} from "@/lib/tops-map-view/markerStyles";
import { useTranslation } from "@/lib/i18n";
import { copyTextToClipboard } from "@/lib/component-helpers/copyToClipboard";
import { toast } from "@/lib/toast";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  TRADER_TYPES,
  TRADER_TYPE_LABELS,
  CLAIM_UNCLASSIFIED_COLOR,
  type TraderType,
} from "@/lib/tops-map-view/trader-types";
import type { TraderClaimMarker } from "@/hooks/useTraderClaims";
import type { PlayerClaim, PlayerClaimDensity } from "@/hooks/usePlayerClaims";
import type { MovementOverlayData } from "@/lib/tops-map-view/movement-overlay";
import {
  type ClaimTypeMap,
  type EmptyClaimSet,
  type CachedOverlay,
  TRADER_CLAIM_TYPES_QUERY_KEY,
  TRADER_CLAIM_EMPTY_QUERY_KEY,
} from "@/hooks/useOverlayData";
import { useTraderColors } from "@/hooks/useTraderColors";
import {
  submitTraderClaimTypes,
  submitTraderClaimEmpty,
  type ClaimTypeSubmitItem,
  type EmptyClaimSubmitItem,
} from "@/lib/helpers/api";
import { registerWCTileServiceWorker, disableWCTileCache } from "@/lib/tops-map-view/wcTileCache";
import type {
  MapStats,
  RouteOverlay,
  ConnectionSegment,
  PointTooltip,
  ProjectedPointMarker,
  WorldLineSegment,
  WorldPointMarker,
} from "@/components/tops-map-viewer/MapViewer";
import {
  PointTooltipCard,
  type HoveredPointTooltip,
} from "@/components/tops-map-viewer/PointTooltipCard";
import { useMapDrawing } from "@/hooks/useMapDrawing";
import { drawElements } from "@/lib/drawing/render";
import { translateElement as translateDrawElement } from "@/lib/drawing/elements";
import { hitTestElement as hitTestDrawElement } from "@/lib/drawing/elements";
import {
  elementResizeHandles,
  elementsBBox,
  groupResizeHandles,
  rotateHandlePos,
} from "@/lib/drawing/elements";
import { DEFAULT_TOOL_STYLE, type ToolStyle } from "@/store/slices/drawing";
import type { DrawElement, DrawTool } from "@/lib/drawing/types";
import {
  WC_EXTENT_HALF_BLOCKS,
  WC_WORLD_BLOCKS,
  WC_TILE_SIZE_PX,
  WC_RESOLUTIONS,
  WC_MAX_ZOOM,
  wcZoomLevelForPpb,
  INITIAL_PIXELS_PER_BLOCK,
  MIN_PIXELS_PER_BLOCK,
  MAX_PIXELS_PER_BLOCK,
  CLAIM_MIN_PIXELS_PER_BLOCK,
  CLAIM_EMPTY_COLOR,
  WHEEL_ZOOM_FACTOR,
  BUTTON_ZOOM_FACTOR,
  TILE_OVERSCAN_TILES,
  TILE_CACHE_LIMIT,
  TILE_FALLBACK_PARENT_LEVELS,
  WC_STATS,
  TILE_FADE_MS,
  normaliseBaseUrl,
  type TileEntry,
} from "@/lib/tops-map-view/wc-tiles";
import {
  drawOverlaysScreenSpace,
  drawPointLabels,
  segmentHasEndpointInView,
  SEGMENT_VIEWPORT_MARGIN_PX,
  type ProjectedTLSegment,
} from "@/lib/tops-map-view/overlay-draw";
import { cn } from "@/lib/helpers/utils";
import { WebmapHoverDisplay } from "./WebmapHoverDisplay";

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const EMPTY_INDEX_SET = new Set<number>();
const EMPTY_TL_SEGMENTS: ProjectedTLSegment[] = [];

/** Extra area (fraction of the view size, per side) covered by the buffered
 *  TL candidate list and the cached low-zoom TL bitmap. */
const TL_BUFFER_FRACTION = 0.5;
/** At or below this zoom (px/block) — where most TLs are on screen at once —
 *  the TL layer is drawn into a cached bitmap that is only shifted/scaled
 *  while panning/zooming and redrawn by a debounced job. */
const TL_LAYER_MAX_PPB = 0.15;
/** Redraw the cached TL bitmap this long after the view stops moving… */
const TL_LAYER_DEBOUNCE_MS = 150;
/** …but at least this often during a long continuous pan/zoom. */
const TL_LAYER_MAX_WAIT_MS = 400;

/** Props for the {@link WebCartographerMapViewer} planning-board surface. */
export interface MapDrawingProps {
  enabled: boolean;
  tool: DrawTool;
  style: ToolStyle;
  /** Committed elements of the active board (world coords). */
  elements: DrawElement[];
  /** Marquee-selected element ids (dashed highlight). */
  selectedIds: ReadonlySet<string>;
  /** Ids on locked layers: rendered but not selectable / erasable. */
  lockedIds: ReadonlySet<string>;
  /** Blueprint being stamped (origin-normalised elements), or null. */
  pasteBlueprint: { elements: DrawElement[] } | null;
  onCommit: (el: DrawElement) => void;
  onCommitMany: (els: DrawElement[]) => void;
  onErase: (ids: string[]) => void;
  onSelect: (ids: string[]) => void;
  onMove: (ids: string[], dx: number, dz: number) => void;
  /** Commit a single element's resized geometry (handle drag). */
  onResize: (el: DrawElement) => void;
  /** Commit a uniform scale of the selection about a world-space origin (group
   *  corner-resize). */
  onScaleGroup: (factor: number, origin: { x: number; z: number }) => void;
  /** Commit a rotation of the current selection by `angleDelta` radians. */
  onRotate: (angleDelta: number) => void;
  onRequestText: (world: { x: number; z: number }) => void;
  /** Double-click on an existing text element requests an edit of its content. */
  onEditText: (id: string) => void;
}

interface WebCartographerMapViewerProps {
  /** WC host (with or without trailing slash). Tiles served at
   * `${baseUrl}/data/world/{z}/{x}_{y}.${tileFormat}`. */
  baseUrl: string;
  /** Tile image extension served by the host. Stock WebCartographer uses
   * `png`; the translocator.moe mirror serves the same pyramid as `webp`.
   * Defaults to `png` when omitted. */
  tileFormat?: "png" | "webp";

  // ── Visual / layout ─────────────────────────────────────────────────────
  height?: string;
  alt?: string;
  bordered?: boolean;
  starfield?: boolean;
  showFullscreenControl?: boolean;
  showTLLegend?: boolean;
  tlLegendShowContributeColors?: boolean;
  /** Show the boat-friendly translocator entry in the TL legend (TOPS map). */
  tlLegendShowBoatFriendlyColor?: boolean;
  toolbarStart?: React.ReactNode;
  legend?: React.ReactNode;

  // ── Overlay data ────────────────────────────────────────────────────────
  overlaySegments?: WorldLineSegment[];
  overlayPoints?: WorldPointMarker[];
  /**
   * Static trader-claim boxes rendered as small dots. Projected + culled +
   * hit-tested internally so the parent can pass the full (deduped) set. When
   * {@link claimMarkingEnabled} is on, clicking a dot opens a type picker.
   */
  claimMarkers?: TraderClaimMarker[];
  /** Claim id → assigned trader type, used to colour classified claim dots. */
  claimTypes?: ClaimTypeMap;
  /** Claim ids known to have NO actual trader (rendered flagged). */
  emptyClaims?: EmptyClaimSet;
  /** Enable the click-to-mark type picker on claim dots. */
  claimMarkingEnabled?: boolean;
  /**
   * Whether the current user has an account. Marking a claim type requires a
   * real account (the API key's contribute permission is not enough — the
   * backend `/trader-claim-types` route returns 403 without a user), so the
   * picker only opens when this is true.
   */
  claimMarkingHasAccount?: boolean;
  /**
   * Player-claim concentration heatmap (density mode). A precomputed raster
   * blitted once per frame — panning/zooming only re-scales the image. */
  claimDensity?: (PlayerClaimDensity & { opacity: number }) | null;
  /**
   * Admin-only aggregated movement overlay (planned-route analytics):
   * an endpoint density raster blitted beneath weighted route-flow lines.
   */
  movementOverlay?: MovementOverlayData | null;
  /** Filtered player claims drawn as footprint boxes + dots (search mode). */
  playerClaimMarkers?: PlayerClaim[];
  /** "always" labels every marker (search); "hover" labels only the hovered
   *  claim (all mode). */
  playerClaimLabelMode?: "always" | "hover";
  routeOverlay?: RouteOverlay | null;
  /**
   * Optional world-space walkable connections (elk-friendly TL links),
   * drawn as black/white barber-stripe lines beneath the route overlay.
   */
  connectionSegments?: ConnectionSegment[];
  /**
   * Optional sailboat route polyline (ordered world-space waypoints). Water
   * legs draw as a solid blue path; `terrain`-flagged legs (land / tunnel
   * crossings, or canals to dig in the elevation planner) draw dotted amber;
   * `tunnel`-flagged legs (elevation planner) draw dashed violet.
   * Independent of `routeOverlay` so the walking
   * planner and the sailboat planner can show their routes at the same time.
   */
  waterRoutePoints?: Array<{ x: number; z: number; terrain?: boolean; tl?: boolean; tunnel?: boolean }> | null;
  /** Start / destination pins for the sailboat planner (world space). */
  waterRouteFrom?: { x: number; z: number } | null;
  waterRouteTo?: { x: number; z: number } | null;
  /**
   * Admin sailboat debug: outline each rendered WebCartographer tile so the
   * admin can see tile boundaries (and which tiles the water detection reads).
   */
  debugTileOutlines?: boolean;
  /**
   * Admin sailboat debug: finest-level tile keys (`"cx_cy"`) the routing
   * search has loaded so far. Highlighted (filled) so the admin can watch
   * which chunks are being scanned live.
   */
  debugScannedTiles?: ReadonlySet<string>;
  /** Pyramid level the scanned tiles were loaded at, so the overlay can size
   *  each tile rect correctly (a coarser tile covers more world blocks). */
  debugScannedTilesZoom?: number;
  highlightedSegment?: WorldLineSegment | null;
  highlightedSegments?: WorldLineSegment[];
  /**
   * Optional per-segment color override keyed by canonical TL id
   * (`${x1},${z1},${x2},${z2}` — see `tlIdFor`). When a key is present, the
   * matching segment is drawn with that color (and a derived translucent
   * glow) instead of the default purple/blue. Used by the favorites "Only
   * selected" view to surface per-grouping colors and a shared-white for
   * TLs that belong to multiple active groupings.
   */
  segmentColors?: Map<string, string>;

  // ── Interaction ─────────────────────────────────────────────────────────
  onOverlaySegmentClick?: (segment: WorldLineSegment | null) => void;
  onOverlaySegmentRightClick?: (segment: WorldLineSegment) => void;
  cursorMode?: "default" | "pick" | "draw";
  onWorldClick?: (x: number, z: number) => void;
  interactionsLocked?: boolean;
  /** Receives the cursor's centered (TOPS) world coordinate on every
   *  mousemove, and `null` on mouseleave. Used by overlays (climate
   *  probe, etc.) that need a live readout. */
  onHoverCoords?: (coords: { x: number; z: number } | null) => void;

  /**
   * Planning-board drawing surface. When `enabled`, single-pointer gestures
   * paint elements (world-anchored) instead of panning; two-finger gestures
   * still pan/zoom. All committed elements come from Redux; the viewer only
   * owns the in-progress gesture + rendering.
   */
  drawing?: MapDrawingProps;

  /**
   * Optional cursor-radius cull for the translocator overlay. When set,
   * only TLs whose `tlId` is in `alwaysShowTLIds` OR with at least one
   * endpoint within `radiusBlocks` world blocks of the mouse cursor are
   * drawn. When the cursor is outside the map, only the always-show set
   * renders. Drawing a soft circle outline at the cursor visualises the
   * active radius. Pure render-time cull — the parent is free to keep
   * passing the full segment list for stable memos and hit-testing.
   */
  radiusFilter?: {
    radiusBlocks: number;
    alwaysShowTLIds: ReadonlySet<string>;
  } | null;

  // ── Navigation ──────────────────────────────────────────────────────────
  focusPoint?: { x: number; z: number };
  focusZoom?: number;
  focusSpanBlocks?: number;
  initialView?: {
    centerWorldX: number;
    centerWorldZ: number;
    pixelsPerBlock: number;
  };
  centerTarget?: { x: number; z: number } | null;
  onViewportChange?: (info: {
    centerWorldX: number;
    centerWorldZ: number;
    pixelsPerBlock: number;
    worldMinX: number;
    worldMaxX: number;
    worldMinZ: number;
    worldMaxZ: number;
  }) => void;

  // ── Extra render slots ──────────────────────────────────────────────────
  /**
   * JSX rendered inside a transformed `<div>` above the canvas. Coordinates
   * are in image-space pixels (sized to the synthetic WC image). Used for
   * SVG-based layers like the oceans overlay.
   */
  overlay?: React.ReactNode;
  overlayRender?: (info: {
    zoom: number;
    imgNatural: { w: number; h: number };
    stats: MapStats | null;
  }) => React.ReactNode;
  /**
   * Same as {@link overlay} / {@link overlayRender} but rendered in a
   * transformed `<div>` *above* the tile canvas. Used for layers that
   * should sit on top of explored terrain (e.g. rock-strata raster),
   * unlike the regular overlay slot which sits below the canvas so
   * background imagery (oceans) only shows through unexplored cells.
   */
  overlayAbove?: React.ReactNode;
  /** Screen-space content rendered inside the canvas container (not
   *  pan/zoom-transformed), e.g. a center crosshair that must line up with
   *  the canvas rather than the whole viewer including its toolbar. */
  viewportOverlay?: React.ReactNode;
  overlayRenderAbove?: (info: {
    zoom: number;
    imgNatural: { w: number; h: number };
    stats: MapStats | null;
  }) => React.ReactNode;
}

/**
 * Canvas-based viewer for WebCartographer-style external map hosts.
 *
 * Unlike {@link MapViewer} (which renders one DOM `<img>` per visible tile),
 * this viewer paints all tiles into a single full-viewport `<canvas>` per
 * frame. That:
 *   - Avoids the per-frame DOM reconciliation cost of ~150 image elements,
 *     which is the dominant cost when panning across a busy region.
 *   - Lets us draw lower-pyramid-level tiles underneath while higher-level
 *     tiles are still in flight, so panning never reveals blank gaps.
 *   - Silently drops 404 tiles instead of rendering the browser's
 *     broken-image glyph (WC pyramids are sparse — every unexplored cell
 *     returns 404 and there's no JSON manifest of "which exist").
 *
 * Overlays (TLs, points, route, labels) are drawn on the same canvas after
 * the tiles; the JSX-style `overlayRender` slot is still supported via a
 * transformed `<div>` above the canvas for SVG/HTML overlays such as the
 * oceans layer.
 */
export function WebCartographerMapViewer({
  baseUrl,
  tileFormat,
  alt = "Map",
  height = "70vh",
  bordered = true,
  starfield = false,
  showFullscreenControl = false,
  showTLLegend = false,
  tlLegendShowContributeColors = false,
  tlLegendShowBoatFriendlyColor = false,
  toolbarStart,
  legend,
  overlaySegments,
  overlayPoints,
  claimMarkers,
  claimTypes,
  emptyClaims,
  claimMarkingEnabled = false,
  claimMarkingHasAccount = false,
  claimDensity = null,
  movementOverlay = null,
  playerClaimMarkers,
  playerClaimLabelMode = "always",
  routeOverlay = null,
  connectionSegments,
  waterRoutePoints = null,
  waterRouteFrom = null,
  waterRouteTo = null,
  debugTileOutlines = false,
  debugScannedTiles,
  debugScannedTilesZoom,
  highlightedSegment,
  highlightedSegments,
  segmentColors,
  radiusFilter = null,
  onOverlaySegmentClick,
  onOverlaySegmentRightClick,
  cursorMode = "default",
  onWorldClick,
  interactionsLocked = false,
  onHoverCoords,
  drawing,
  focusPoint,
  focusZoom = 1,
  focusSpanBlocks,
  initialView,
  centerTarget = null,
  onViewportChange,
  overlay,
  viewportOverlay,
  overlayRender,
  overlayAbove,
  overlayRenderAbove,
}: WebCartographerMapViewerProps) {
  const { t } = useTranslation();
  const normalisedUrl = useMemo(() => normaliseBaseUrl(baseUrl), [baseUrl]);
  const tileExt: "png" | "webp" = tileFormat ?? "png";
  // Mirror through a ref so the stable `requestTile` callback (deps: [])
  // always reads the latest extension. Without this, switching from the
  // default PNG host to the translocator.moe WebP mirror at runtime would
  // keep requesting `.png` because the closure captured the initial value.
  const tileExtRef = useRef<"png" | "webp">(tileExt);
  useEffect(() => {
    tileExtRef.current = tileExt;
  }, [tileExt]);

  const dispatch = useAppDispatch();
  const isFullscreen = useReduxState("mapView.isFullscreen");
  const traderStyle = useReduxState("mapView.traderStyle");
  const tlStyle = useReduxState("mapView.tlStyle");
  const terminusStyle = useReduxState("mapView.terminusStyle");
  const rapidsStyle = useReduxState("mapView.rapidsStyle");
  const landmarkStyle = useReduxState("mapView.landmarkStyle");
  const miscStyle = useReduxState("mapView.miscStyle");
  const traderColors = useTraderColors();
  const setIsFullscreen = useCallback(
    (next: boolean) => dispatch(setShowFullscreenAction(next)),
    [dispatch],
  );

  // ── Trader-claim marking ──────────────────────────────────────────────────
  const isAdminUser = useReduxState("auth.isAdmin");
  // Marking a claim type needs a real account (admins have one too); the
  // API key's contribute permission alone yields a 403 from the backend.
  // Mirrored into a ref so the stable `handleClick` closure can gate the
  // type-picker on auth without needing these as deps.
  const canMarkClaims = claimMarkingHasAccount || isAdminUser;
  const canMarkClaimsRef = useRef(canMarkClaims);
  useEffect(() => {
    canMarkClaimsRef.current = canMarkClaims;
  }, [canMarkClaims]);
  const claimQueryClient = useQueryClient();
  // Screen-projected claim dots from the last draw, for click/hover hit-tests.
  const projectedClaimsRef = useRef<
    Array<{ claimId: string; sx: number; sy: number; center: { x: number; y: number; z: number } }>
  >([]);
  const [hoveredClaimId, setHoveredClaimId] = useState<string | null>(null);
  const hoveredClaimIdRef = useRef<string | null>(null);
  const [hoveredRapidKey, setHoveredRapidKey] = useState<string | null>(null);
  const hoveredRapidKeyRef = useRef<string | null>(null);
  // Screen-projected player-claim markers from the last draw + the currently
  // hovered one (all-mode owner-label-on-hover).
  const projectedPlayerClaimsRef = useRef<
    Array<{ sx: number; sy: number; x: number; z: number; label: string }>
  >([]);
  const [hoveredPlayerClaim, setHoveredPlayerClaim] = useState<{
    x: number;
    z: number;
    label: string;
  } | null>(null);
  const hoveredPlayerClaimRef = useRef<{ x: number; z: number; label: string } | null>(null);
  const [claimPopover, setClaimPopover] = useState<{
    claimId: string;
    center: { x: number; y: number; z: number };
    left: number;
    top: number;
  } | null>(null);
  const claimMutation = useMutation({
    mutationFn: (item: ClaimTypeSubmitItem) => submitTraderClaimTypes([item]),
    onSuccess: (_result, item) => {
      // Patch the in-memory claim-type overlay so the dot recolours instantly,
      // instead of reloading the whole trader_claim_types.json (which the R2
      // bucket may not even reflect yet).
      claimQueryClient.setQueryData<CachedOverlay<ClaimTypeMap>>(
        [...TRADER_CLAIM_TYPES_QUERY_KEY],
        (prev) => {
          const next: ClaimTypeMap = {
            ...(prev?.data ?? {}),
            [item.claim_id]: { trader_type: item.trader_type, source: "manual" },
          };
          return {
            etag: prev?.etag ?? "__empty__",
            expiresAt: prev?.expiresAt ?? Date.now() + 5 * 60_000,
            data: next,
          };
        },
      );
      setClaimPopover(null);
    },
  });

  // Empty (no-trader) marking: toggles a claim in/out of the no-trader set.
  const emptyMutation = useMutation({
    mutationFn: (item: EmptyClaimSubmitItem) => submitTraderClaimEmpty([item]),
    onSuccess: (_result, item) => {
      // Patch the in-memory no-trader overlay so the dot restyles instantly.
      claimQueryClient.setQueryData<CachedOverlay<EmptyClaimSet>>(
        [...TRADER_CLAIM_EMPTY_QUERY_KEY],
        (prev) => {
          const next = new Set(prev?.data ?? []);
          if (item.empty === false) next.delete(item.claim_id);
          else next.add(item.claim_id);
          return {
            etag: prev?.etag ?? "__empty__",
            expiresAt: prev?.expiresAt ?? Date.now() + 5 * 60_000,
            data: next,
          };
        },
      );
      setClaimPopover(null);
    },
  });

  // ── Refs ─────────────────────────────────────────────────────────────────
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Second canvas stacked above `canvasRef`, used purely for the dynamic
  // overlays (TLs, points, route, labels). Splitting tiles vs overlays
  // into separate canvases lets the parent slot a DOM-based layer (e.g.
  // rock-strata raster) between them, so it covers the terrain tiles
  // but stays beneath translocators / landmarks / traders.
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const tileCacheRef = useRef<{
    baseUrl: string;
    tileExt: "png" | "webp";
    cache: Map<string, TileEntry>;
  }>({
    baseUrl: normalisedUrl,
    tileExt,
    cache: new Map(),
  });
  if (tileCacheRef.current.baseUrl !== normalisedUrl || tileCacheRef.current.tileExt !== tileExt) {
    // Host or tile-format change: abandon old images (browser GCs them)
    // and start fresh so we don't serve stale `.png` blobs for a host
    // that now wants `.webp` (or vice versa).
    for (const entry of tileCacheRef.current.cache.values()) {
      if (entry.img) entry.img.src = "";
    }
    tileCacheRef.current = { baseUrl: normalisedUrl, tileExt, cache: new Map() };
  }

  /** Triggers a canvas redraw on the next animation frame. */
  const redrawRequestedRef = useRef(false);
  const redrawHandleRef = useRef<number | null>(null);

  // ── Viewport state ───────────────────────────────────────────────────────
  // `pixelsPerBlock` is the on-screen scale: 1 world block occupies this
  // many CSS pixels in the viewer. `centerWorldX/Z` is the world coordinate
  // currently under the viewport centre. Together they fully describe pan +
  // zoom in a way that's invariant under container resizes.
  const [pixelsPerBlock, setPixelsPerBlock] = useState(INITIAL_PIXELS_PER_BLOCK);
  const [centerWorldX, setCenterWorldX] = useState(0);
  const [centerWorldZ, setCenterWorldZ] = useState(0);

  const pixelsPerBlockRef = useRef(pixelsPerBlock);
  const centerWorldXRef = useRef(centerWorldX);
  const centerWorldZRef = useRef(centerWorldZ);
  useEffect(() => {
    pixelsPerBlockRef.current = pixelsPerBlock;
  }, [pixelsPerBlock]);
  useEffect(() => {
    centerWorldXRef.current = centerWorldX;
  }, [centerWorldX]);
  useEffect(() => {
    centerWorldZRef.current = centerWorldZ;
  }, [centerWorldZ]);

  // ── Container size (CSS px) ──────────────────────────────────────────────
  const [containerSize, setContainerSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const sync = () => setContainerSize({ w: el.clientWidth, h: el.clientHeight });
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ── UI state ─────────────────────────────────────────────────────────────
  const [dragging, setDragging] = useState(false);
  const dragStartRef = useRef<{ x: number; y: number; cwX: number; cwZ: number } | null>(null);
  // Largest cursor displacement (CSS px) since the most recent mousedown.
  // Used to suppress an accidental overlay-segment click when the user was
  // really just panning the map — spawn-dense regions have almost no
  // empty space to drag from. Reset on each mousedown.
  const dragMaxDistRef = useRef(0);
  // Active pointers (touch/pen/mouse) keyed by pointerId — drives both
  // single-pointer pan and two-finger pinch-zoom on touch devices.
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  // Live pinch gesture: distance + per-block scale captured when the second
  // finger lands, so subsequent moves scale relative to the gesture start.
  const pinchRef = useRef<{ startDist: number; startPpb: number } | null>(null);
  const [hoverCoords, setHoverCoords] = useState<{ x: number; z: number } | null>(null);
  const [hoveredSegmentIndex, setHoveredSegmentIndex] = useState<number | null>(null);
  // Per-marker hover tooltip (X/Y/Z) for point markers that carry a `tooltip`
  // payload (recorded broken translocators). `left`/`top` are container-
  // relative pixel coordinates of the cursor.
  const [hoveredPointTooltip, setHoveredPointTooltip] = useState<HoveredPointTooltip | null>(null);
  // Live cursor world position kept in a ref so the per-frame draw can
  // read it without forcing a re-render on every mousemove. Set to `null`
  // whenever the cursor is outside the canvas.
  const cursorWorldRef = useRef<{ x: number; z: number } | null>(null);
  // Mirror the radiusFilter prop into a ref so the draw routine can
  // consult the latest value without becoming a memo dep.
  const radiusFilterRef = useRef<typeof radiusFilter>(radiusFilter);
  useEffect(() => {
    radiusFilterRef.current = radiusFilter;
    // Filter on/off transitions need an immediate redraw so the visible
    // set updates without waiting for the next mousemove.
    drawRef.current?.();
    scheduleRedraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [radiusFilter]);
  const interactionsLockedRef = useRef(interactionsLocked);
  const cursorModeRef = useRef(cursorMode);
  useEffect(() => {
    interactionsLockedRef.current = interactionsLocked;
  }, [interactionsLocked]);
  useEffect(() => {
    cursorModeRef.current = cursorMode;
  }, [cursorMode]);

  // ── Pyramid level selection ──────────────────────────────────────────────
  // Pick the level whose native resolution is nearest the current on-screen
  // scale (see `wcZoomLevelForPpb`), matching the upstream WebCartographer's
  // constrained-resolution tile economy so the viewport is covered by roughly
  // the same tile count instead of up to 4x more.
  const currentZoomLevel = useMemo(() => wcZoomLevelForPpb(pixelsPerBlock), [pixelsPerBlock]);

  // ── Tile loading ─────────────────────────────────────────────────────────
  /**
   * Look up (or kick off a fetch of) the tile at the given pyramid coords.
   * Returns the cached entry — caller should `status === "loaded"` check
   * before drawing.
   */
  const requestTile = useCallback(
    (z: number, cx: number, cy: number): TileEntry => {
      const cache = tileCacheRef.current.cache;
      const key = `${z}/${cx}/${cy}`;
      const hit = cache.get(key);
      if (hit) {
        // Touch for LRU.
        cache.delete(key);
        cache.set(key, hit);
        return hit;
      }
      const entry: TileEntry = { status: "loading" };
      const img = new Image();
      img.decoding = "async";
      // No `crossOrigin` — we only `drawImage` these tiles, never read
      // pixels back, so tainting the canvas is fine. Requesting CORS would
      // force the WC host to send Access-Control-Allow-Origin headers and
      // images would fail to load entirely when those are absent.
      img.onload = () => {
        // Guard against an entry that was evicted while the request was in
        // flight — re-inserting here would silently bypass the cap.
        if (!cache.has(key)) return;
        entry.status = "loaded";
        entry.img = img;
        entry.loadedAt = performance.now();
        scheduleRedraw();
      };
      img.onerror = () => {
        if (!cache.has(key)) return;
        entry.status = "error";
        // Don't re-request — sparse WC pyramids have empty cells everywhere
        // and retrying would be a perpetual storm of 404s.
        scheduleRedraw();
      };
      img.src = `${tileCacheRef.current.baseUrl}/data/world/${z}/${cx}_${cy}.${tileExtRef.current}`;
      cache.set(key, entry);

      // LRU eviction: drop oldest entries when over budget. Abort in-flight
      // requests so we don't hold onto network resources we'll never use.
      while (cache.size > TILE_CACHE_LIMIT) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey === undefined) break;
        const oldest = cache.get(oldestKey);
        cache.delete(oldestKey);
        if (oldest?.img && oldest.status === "loading") {
          oldest.img.src = "";
        }
      }
      return entry;
    },
    // scheduleRedraw is stable (defined below with refs) — eslint may warn
    // here but we deliberately keep this callback identity stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  /**
   * Debounced loader for the current viewport. Called from the draw routine
   * each frame, but it only kicks off network fetches once the view has
   * been idle for ~120ms — so a fast wheel-zoom across many levels (or a
   * fling-pan) doesn't fire requests for every intermediate state. Right
   * before fetching, it cancels any still-in-flight request that's no
   * longer relevant (different level, or outside the new viewport) so the
   * browser's network queue isn't clogged with stale tiles.
   *
   * This is what OpenLayers (and therefore the upstream WebCartographer
   * UI) does internally — its `TileQueue` only loads tiles after movement
   * has settled, which is why their zoom-from-min-to-max produces ~120
   * requests instead of 1000+.
   */
  const fetchTimeoutRef = useRef<number | null>(null);
  const scheduleTileFetch = useCallback(() => {
    if (fetchTimeoutRef.current != null) {
      window.clearTimeout(fetchTimeoutRef.current);
    }
    fetchTimeoutRef.current = window.setTimeout(() => {
      fetchTimeoutRef.current = null;
      const container = containerRef.current;
      if (!container) return;
      const cw = container.clientWidth;
      const ch = container.clientHeight;
      if (cw <= 0 || ch <= 0) return;
      const ppb = pixelsPerBlockRef.current;
      const cWx = centerWorldXRef.current;
      const cWz = centerWorldZRef.current;
      const level = wcZoomLevelForPpb(ppb);
      const resolution = WC_RESOLUTIONS[level];
      const tileSpanBlocks = WC_TILE_SIZE_PX * resolution;
      const tilesPerSide = Math.ceil(WC_WORLD_BLOCKS / resolution / WC_TILE_SIZE_PX);
      const halfWBlocks = cw / 2 / ppb;
      const halfHBlocks = ch / 2 / ppb;
      const startX = -WC_EXTENT_HALF_BLOCKS;
      const startZ = -WC_EXTENT_HALF_BLOCKS;
      const cxMin = Math.max(
        0,
        Math.floor((cWx - halfWBlocks - startX) / tileSpanBlocks) - TILE_OVERSCAN_TILES,
      );
      const cyMin = Math.max(
        0,
        Math.floor((cWz - halfHBlocks - startZ) / tileSpanBlocks) - TILE_OVERSCAN_TILES,
      );
      const cxMax = Math.min(
        tilesPerSide - 1,
        Math.floor((cWx + halfWBlocks - startX) / tileSpanBlocks) + TILE_OVERSCAN_TILES,
      );
      const cyMax = Math.min(
        tilesPerSide - 1,
        Math.floor((cWz + halfHBlocks - startZ) / tileSpanBlocks) + TILE_OVERSCAN_TILES,
      );

      // Cancel obsolete in-flight requests (different level or outside the
      // settled viewport). Setting `img.src = ""` aborts the network fetch
      // in all major browsers.
      const cache = tileCacheRef.current.cache;
      for (const [key, entry] of cache) {
        if (entry.status !== "loading" || !entry.img) continue;
        const slash1 = key.indexOf("/");
        const slash2 = key.indexOf("/", slash1 + 1);
        const kz = +key.slice(0, slash1);
        const kx = +key.slice(slash1 + 1, slash2);
        const ky = +key.slice(slash2 + 1);
        const inViewport = kz === level && kx >= cxMin && kx <= cxMax && ky >= cyMin && ky <= cyMax;
        if (inViewport) continue;
        entry.img.src = "";
        cache.delete(key);
      }

      for (let cy = cyMin; cy <= cyMax; cy++) {
        for (let cx = cxMin; cx <= cxMax; cx++) {
          requestTile(level, cx, cy);
        }
      }
    }, 120);
  }, [requestTile]);

  // ── Projection helpers (world ↔ image) ───────────────────────────────────
  const imgNatural = useMemo(() => {
    const resolution = WC_RESOLUTIONS[currentZoomLevel];
    const size = WC_WORLD_BLOCKS / resolution;
    return { w: size, h: size };
  }, [currentZoomLevel]);

  /**
   * Project world-block coords (x, z) into screen-space (CSS px) coords.
   * Both axes use the same scale factor `pixelsPerBlock`. Origin is at
   * the canvas top-left; +x = east, +z = south.
   */
  const projectWorld = useCallback(
    (wx: number, wz: number) => {
      return {
        x: (wx - centerWorldX) * pixelsPerBlock + containerSize.w / 2,
        y: (wz - centerWorldZ) * pixelsPerBlock + containerSize.h / 2,
      };
    },
    [centerWorldX, centerWorldZ, pixelsPerBlock, containerSize.w, containerSize.h],
  );

  /** Inverse of {@link projectWorld}. */
  const unprojectScreen = useCallback(
    (sx: number, sy: number) => {
      const ppb = pixelsPerBlockRef.current;
      return {
        x: (sx - containerSize.w / 2) / ppb + centerWorldXRef.current,
        z: (sy - containerSize.h / 2) / ppb + centerWorldZRef.current,
      };
    },
    [containerSize.w, containerSize.h],
  );

  // ── Projected overlay data ───────────────────────────────────────────────
  // Pan-independent per-segment metadata, so panning (which re-runs the
  // projection below every frame) doesn't rebuild thousands of id strings.
  const segmentMeta = useMemo(() => {
    if (!overlaySegments) return [] as Array<{ tlId: string; color?: string }>;
    return overlaySegments.map((s) => {
      const tlId = `${s.x1},${s.z1},${s.x2},${s.z2}`;
      return { tlId, color: segmentColors?.get(tlId) };
    });
  }, [overlaySegments, segmentColors]);

  const projectedPoints = useMemo(() => {
    if (!overlayPoints || overlayPoints.length === 0) {
      return [] as ProjectedPointMarker[];
    }
    const out: ProjectedPointMarker[] = [];
    for (const p of overlayPoints) {
      const s = projectWorld(p.x, p.z);
      if (!Number.isFinite(s.x) || !Number.isFinite(s.y)) continue;
      out.push({
        x: s.x,
        y: s.y,
        label: p.label,
        kind: p.kind,
        color: p.color,
        tooltip: p.tooltip,
        claimed: p.claimed,
        likelihood: p.likelihood,
        confirmed: p.confirmed,
        clusterCount: p.clusterCount,
        reachRadius: p.reachRadius ? p.reachRadius * pixelsPerBlock : undefined,
      });
    }
    return out;
  }, [overlayPoints, projectWorld, pixelsPerBlock]);

  const projectedRoute = useMemo(() => {
    if (!routeOverlay) return null;
    const tlSegs: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    for (const s of routeOverlay.tlSegments) {
      const a = projectWorld(s.x1, s.z1);
      const b = projectWorld(s.x2, s.z2);
      if (![a.x, a.y, b.x, b.y].every(Number.isFinite)) continue;
      tlSegs.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
    }
    const walkLegs: Array<{
      key?: string;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      elkState?: RouteOverlay["walkLegs"][number]["elkState"];
      ignored?: boolean;
    }> = [];
    for (const leg of routeOverlay.walkLegs) {
      const a = projectWorld(leg.from.x, leg.from.z);
      const b = projectWorld(leg.to.x, leg.to.z);
      if (![a.x, a.y, b.x, b.y].every(Number.isFinite)) continue;
      walkLegs.push({
        key: leg.key,
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        elkState: leg.elkState,
        ignored: leg.ignored,
      });
    }
    const pin = (p: { x: number; z: number } | null | undefined) => {
      if (!p) return null;
      const s = projectWorld(p.x, p.z);
      if (!Number.isFinite(s.x) || !Number.isFinite(s.y)) return null;
      return s;
    };
    const tlIdSet = new Set<string>();
    for (const s of routeOverlay.tlSegments) {
      tlIdSet.add(`${s.x1},${s.z1},${s.x2},${s.z2}`);
      tlIdSet.add(`${s.x2},${s.z2},${s.x1},${s.z1}`);
    }
    return {
      tlSegs,
      walkLegs,
      from: pin(routeOverlay.from),
      to: pin(routeOverlay.to),
      tlIdSet,
      focusedWalkLegKey: routeOverlay.focusedWalkLegKey ?? null,
    };
  }, [routeOverlay, projectWorld]);

  const projectedConnections = useMemo(() => {
    if (!connectionSegments || connectionSegments.length === 0) return null;
    const out: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    for (const c of connectionSegments) {
      const a = projectWorld(c.from.x, c.from.z);
      const b = projectWorld(c.to.x, c.to.z);
      if (![a.x, a.y, b.x, b.y].every(Number.isFinite)) continue;
      out.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
    }
    return out.length > 0 ? out : null;
  }, [connectionSegments, projectWorld]);

  const projectedWaterRoute = useMemo(() => {
    if (!waterRoutePoints || waterRoutePoints.length < 2) return null;
    const out: Array<{ x: number; y: number; terrain?: boolean; tl?: boolean; tunnel?: boolean }> = [];
    for (const p of waterRoutePoints) {
      const s = projectWorld(p.x, p.z);
      if (!Number.isFinite(s.x) || !Number.isFinite(s.y)) continue;
      out.push({ x: s.x, y: s.y, terrain: p.terrain, tl: p.tl, tunnel: p.tunnel });
    }
    return out.length >= 2 ? out : null;
  }, [waterRoutePoints, projectWorld]);

  const projectedWaterPins = useMemo(() => {
    const pin = (p: { x: number; z: number } | null) => {
      if (!p) return null;
      const s = projectWorld(p.x, p.z);
      return Number.isFinite(s.x) && Number.isFinite(s.y) ? s : null;
    };
    const from = pin(waterRouteFrom);
    const to = pin(waterRouteTo);
    return from || to ? { from, to } : null;
  }, [waterRouteFrom, waterRouteTo, projectWorld]);

  const highlightedSegmentIndices = useMemo(() => {
    if (!overlaySegments || overlaySegments.length === 0) return new Set<number>();
    const targets = new Set<string>();
    if (highlightedSegment) {
      targets.add(
        `${highlightedSegment.x1},${highlightedSegment.z1},${highlightedSegment.x2},${highlightedSegment.z2}`,
      );
    }
    if (highlightedSegments) {
      for (const s of highlightedSegments) {
        targets.add(`${s.x1},${s.z1},${s.x2},${s.z2}`);
      }
    }
    if (targets.size === 0) return new Set<number>();
    const out = new Set<number>();
    for (let i = 0; i < overlaySegments.length; i++) {
      const s = overlaySegments[i];
      if (targets.has(`${s.x1},${s.z1},${s.x2},${s.z2}`)) out.add(i);
    }
    return out;
  }, [highlightedSegment, highlightedSegments, overlaySegments]);

  const routeTLBaseSkipIndices = useMemo(() => {
    if (!overlaySegments || !projectedRoute) return new Set<number>();
    const out = new Set<number>();
    for (let i = 0; i < overlaySegments.length; i++) {
      const s = overlaySegments[i];
      if (projectedRoute.tlIdSet.has(`${s.x1},${s.z1},${s.x2},${s.z2}`)) out.add(i);
    }
    return out;
  }, [overlaySegments, projectedRoute]);

  // ── TL projection (lazy, buffered) ───────────────────────────────────────
  // Instead of re-projecting every TL on each React render (i.e. every pan
  // pointermove), consumers ask for screen-space segments on demand.
  //  - Candidates: indices of TLs with an endpoint inside the view padded by
  //    TL_BUFFER_FRACTION per side. Rebuilt only when the view leaves that
  //    buffer, zooms in far enough that it's mostly wasted, or data changes.
  //  - Projection: candidates projected for one exact view, reused until the
  //    view changes (so hover hit-tests on a still map cost nothing extra).
  const tlCandidatesRef = useRef<{
    source: WorldLineSegment[];
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    indices: number[];
  } | null>(null);
  const tlProjectionRef = useRef<{
    cWx: number;
    cWz: number;
    ppb: number;
    cw: number;
    ch: number;
    indices: number[];
    meta: typeof segmentMeta;
    highlighted: Set<number>;
    segs: ProjectedTLSegment[];
  } | null>(null);

  const projectTLSegment = useCallback(
    (i: number, cWx: number, cWz: number, ppb: number, cw: number, ch: number) => {
      const s = overlaySegments?.[i];
      const meta = segmentMeta[i];
      if (!s || !meta) return null;
      const x1 = (s.x1 - cWx) * ppb + cw / 2;
      const y1 = (s.z1 - cWz) * ppb + ch / 2;
      const x2 = (s.x2 - cWx) * ppb + cw / 2;
      const y2 = (s.z2 - cWz) * ppb + ch / 2;
      if (!Number.isFinite(x1 + y1 + x2 + y2)) return null;
      const out: ProjectedTLSegment = {
        x1,
        y1,
        x2,
        y2,
        index: i,
        tlId: meta.tlId,
        kind: s.kind,
        color: meta.color,
      };
      return out;
    },
    [overlaySegments, segmentMeta],
  );

  const getProjectedSegments = useCallback(
    (cWx: number, cWz: number, ppb: number, cw: number, ch: number): ProjectedTLSegment[] => {
      const segs = overlaySegments;
      if (!segs || segs.length === 0 || !(ppb > 0) || cw <= 0 || ch <= 0) {
        return EMPTY_TL_SEGMENTS;
      }
      const marginBlocks = SEGMENT_VIEWPORT_MARGIN_PX / ppb;
      const halfW = cw / 2 / ppb + marginBlocks;
      const halfH = ch / 2 / ppb + marginBlocks;
      const vMinX = cWx - halfW;
      const vMaxX = cWx + halfW;
      const vMinZ = cWz - halfH;
      const vMaxZ = cWz + halfH;

      let cand = tlCandidatesRef.current;
      if (
        !cand ||
        cand.source !== segs ||
        vMinX < cand.minX ||
        vMaxX > cand.maxX ||
        vMinZ < cand.minZ ||
        vMaxZ > cand.maxZ ||
        // Zoomed in far past the buffer it was built for.
        cand.maxX - cand.minX > 4 * halfW * (1 + 2 * TL_BUFFER_FRACTION)
      ) {
        const padX = 2 * halfW * TL_BUFFER_FRACTION;
        const padZ = 2 * halfH * TL_BUFFER_FRACTION;
        const minX = vMinX - padX;
        const maxX = vMaxX + padX;
        const minZ = vMinZ - padZ;
        const maxZ = vMaxZ + padZ;
        const indices: number[] = [];
        for (let i = 0; i < segs.length; i++) {
          const s = segs[i];
          if (
            (s.x1 >= minX && s.x1 <= maxX && s.z1 >= minZ && s.z1 <= maxZ) ||
            (s.x2 >= minX && s.x2 <= maxX && s.z2 >= minZ && s.z2 <= maxZ)
          ) {
            indices.push(i);
          }
        }
        cand = { source: segs, minX, maxX, minZ, maxZ, indices };
        tlCandidatesRef.current = cand;
      }

      const prev = tlProjectionRef.current;
      if (
        prev &&
        prev.cWx === cWx &&
        prev.cWz === cWz &&
        prev.ppb === ppb &&
        prev.cw === cw &&
        prev.ch === ch &&
        prev.indices === cand.indices &&
        prev.meta === segmentMeta &&
        prev.highlighted === highlightedSegmentIndices
      ) {
        return prev.segs;
      }

      const out: ProjectedTLSegment[] = [];
      for (const i of cand.indices) {
        const p = projectTLSegment(i, cWx, cWz, ppb, cw, ch);
        if (p) out.push(p);
      }
      // Highlighted TLs are always drawn, even when far outside the buffer.
      const { minX, maxX, minZ, maxZ } = cand;
      for (const i of highlightedSegmentIndices) {
        const s = segs[i];
        if (!s) continue;
        const inBuffer =
          (s.x1 >= minX && s.x1 <= maxX && s.z1 >= minZ && s.z1 <= maxZ) ||
          (s.x2 >= minX && s.x2 <= maxX && s.z2 >= minZ && s.z2 <= maxZ);
        if (inBuffer) continue;
        const p = projectTLSegment(i, cWx, cWz, ppb, cw, ch);
        if (p) out.push(p);
      }
      tlProjectionRef.current = {
        cWx,
        cWz,
        ppb,
        cw,
        ch,
        indices: cand.indices,
        meta: segmentMeta,
        highlighted: highlightedSegmentIndices,
        segs: out,
      };
      return out;
    },
    [overlaySegments, segmentMeta, highlightedSegmentIndices, projectTLSegment],
  );

  // ── Cached low-zoom TL layer ─────────────────────────────────────────────
  // Below TL_LAYER_MAX_PPB nearly every TL is on screen, so even culled
  // drawing (thousands of lines + portal dots) is too heavy to repeat every
  // animation frame. The TLs are drawn once into an offscreen bitmap covering
  // the view plus TL_BUFFER_FRACTION per side; frames in between just
  // shift/scale that bitmap, and a debounced job redraws it for the new view.
  const tlLayerRef = useRef<{
    canvas: HTMLCanvasElement;
    /** View the bitmap was rendered for. */
    cWx: number;
    cWz: number;
    ppb: number;
    /** Bitmap size in CSS px (view + padding). */
    w: number;
    h: number;
    /** Inputs it was rendered from; any change forces an immediate redraw. */
    source: WorldLineSegment[] | undefined;
    meta: typeof segmentMeta;
    skip: Set<number>;
    tlStyle: string;
    dpr: number;
    cw: number;
    ch: number;
  } | null>(null);
  const tlLayerDirtyRef = useRef(false);
  const tlLayerTimerRef = useRef<number | null>(null);
  const tlLayerPendingSinceRef = useRef<number | null>(null);

  // ── Redraw scheduler (rAF-coalesced) ─────────────────────────────────────
  const drawRef = useRef<() => void>(() => {});
  const scheduleRedraw = useCallback(() => {
    if (redrawRequestedRef.current) return;
    redrawRequestedRef.current = true;
    redrawHandleRef.current = requestAnimationFrame(() => {
      redrawRequestedRef.current = false;
      redrawHandleRef.current = null;
      drawRef.current();
    });
  }, []);

  // ── Planning-board drawing surface ────────────────────────────────────────
  // Committed elements + tool/style come from props; the hook owns only the
  // in-progress gesture. Mirror props through refs so the stable pointer
  // handlers and draw loop read the latest values without re-subscribing.
  const drawingPropsRef = useRef(drawing);
  const drawEnabledRef = useRef<boolean>(drawing?.enabled ?? false);
  const drawToolRef = useRef<DrawTool>(drawing?.tool ?? "pen");
  const drawStyleRef = useRef<ToolStyle>(drawing?.style ?? DEFAULT_TOOL_STYLE);
  const drawPasteRef = useRef<{ elements: DrawElement[] } | null>(drawing?.pasteBlueprint ?? null);
  const drawElementsRef = useRef<DrawElement[]>(drawing?.elements ?? []);
  const drawSelectedRef = useRef<ReadonlySet<string>>(drawing?.selectedIds ?? EMPTY_STRING_SET);
  const drawLockedRef = useRef<ReadonlySet<string>>(drawing?.lockedIds ?? EMPTY_STRING_SET);
  useEffect(() => {
    drawingPropsRef.current = drawing;
    drawEnabledRef.current = drawing?.enabled ?? false;
    drawToolRef.current = drawing?.tool ?? "pen";
    drawStyleRef.current = drawing?.style ?? DEFAULT_TOOL_STYLE;
    drawPasteRef.current = drawing?.pasteBlueprint ?? null;
    drawElementsRef.current = drawing?.elements ?? [];
    drawSelectedRef.current = drawing?.selectedIds ?? EMPTY_STRING_SET;
    drawLockedRef.current = drawing?.lockedIds ?? EMPTY_STRING_SET;
    scheduleRedraw();
  }, [drawing, scheduleRedraw]);

  const mapDrawing = useMapDrawing({
    enabledRef: drawEnabledRef,
    toolRef: drawToolRef,
    styleRef: drawStyleRef,
    pasteRef: drawPasteRef,
    elementsRef: drawElementsRef,
    lockedRef: drawLockedRef,
    selectedRef: drawSelectedRef,
    ppbRef: pixelsPerBlockRef,
    unproject: unprojectScreen,
    scheduleRedraw,
    onCommit: useCallback((el: DrawElement) => drawingPropsRef.current?.onCommit(el), []),
    onCommitMany: useCallback(
      (els: DrawElement[]) => drawingPropsRef.current?.onCommitMany(els),
      [],
    ),
    onErase: useCallback((ids: string[]) => drawingPropsRef.current?.onErase(ids), []),
    onSelect: useCallback((ids: string[]) => drawingPropsRef.current?.onSelect(ids), []),
    onMove: useCallback(
      (ids: string[], dx: number, dz: number) => drawingPropsRef.current?.onMove(ids, dx, dz),
      [],
    ),
    onResize: useCallback((el: DrawElement) => drawingPropsRef.current?.onResize(el), []),
    onScaleGroup: useCallback(
      (factor: number, origin: { x: number; z: number }) =>
        drawingPropsRef.current?.onScaleGroup(factor, origin),
      [],
    ),
    onRotate: useCallback(
      (angleDelta: number) => drawingPropsRef.current?.onRotate(angleDelta),
      [],
    ),
    onRequestText: useCallback(
      (world: { x: number; z: number }) => drawingPropsRef.current?.onRequestText(world),
      [],
    ),
  });
  const mapDrawingRef = useRef(mapDrawing);
  useEffect(() => {
    mapDrawingRef.current = mapDrawing;
  });

  // ── The draw routine ─────────────────────────────────────────────────────
  drawRef.current = () => {
    const canvas = canvasRef.current;
    const overlayCanvas = overlayCanvasRef.current;
    const container = containerRef.current;
    if (!canvas || !overlayCanvas || !container) return;

    const cw = container.clientWidth;
    const ch = container.clientHeight;
    if (cw <= 0 || ch <= 0) return;

    const dpr = window.devicePixelRatio || 1;
    const sizeCanvas = (c: HTMLCanvasElement) => {
      if (c.width !== Math.round(cw * dpr) || c.height !== Math.round(ch * dpr)) {
        c.width = Math.round(cw * dpr);
        c.height = Math.round(ch * dpr);
        c.style.width = `${cw}px`;
        c.style.height = `${ch}px`;
      }
    };
    sizeCanvas(canvas);
    sizeCanvas(overlayCanvas);

    const ctx = canvas.getContext("2d");
    const octx = overlayCanvas.getContext("2d");
    if (!ctx || !octx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Starfield is provided by the parent CSS class; clear to transparent
    // so it shows through where tiles are missing.
    ctx.clearRect(0, 0, cw, ch);
    octx.clearRect(0, 0, cw, ch);

    // ── Tiles ─────────────────────────────────────────────────────────────
    const ppb = pixelsPerBlockRef.current;
    const cWx = centerWorldXRef.current;
    const cWz = centerWorldZRef.current;
    const level = currentZoomLevel;
    const resolution = WC_RESOLUTIONS[level];
    /** Source tile span in world blocks. */
    const tileSpanBlocks = WC_TILE_SIZE_PX * resolution;
    /** Destination tile size in CSS px (what we draw to canvas). */
    const tileSpanScreen = tileSpanBlocks * ppb;

    // Total tiles per axis at this pyramid level.
    const tilesPerSide = Math.ceil(WC_WORLD_BLOCKS / resolution / WC_TILE_SIZE_PX);

    // World coords of the viewport corners.
    const halfWBlocks = cw / 2 / ppb;
    const halfHBlocks = ch / 2 / ppb;
    const viewWMinX = cWx - halfWBlocks;
    const viewWMinZ = cWz - halfHBlocks;
    const viewWMaxX = cWx + halfWBlocks;
    const viewWMaxZ = cWz + halfHBlocks;

    // Translate to tile coords (origin top-left = world (-512000, -512000)).
    const startX = -WC_EXTENT_HALF_BLOCKS;
    const startZ = -WC_EXTENT_HALF_BLOCKS;
    const cxMin = Math.max(
      0,
      Math.floor((viewWMinX - startX) / tileSpanBlocks) - TILE_OVERSCAN_TILES,
    );
    const cyMin = Math.max(
      0,
      Math.floor((viewWMinZ - startZ) / tileSpanBlocks) - TILE_OVERSCAN_TILES,
    );
    const cxMax = Math.min(
      tilesPerSide - 1,
      Math.floor((viewWMaxX - startX) / tileSpanBlocks) + TILE_OVERSCAN_TILES,
    );
    const cyMax = Math.min(
      tilesPerSide - 1,
      Math.floor((viewWMaxZ - startZ) / tileSpanBlocks) + TILE_OVERSCAN_TILES,
    );

    // Pixelated upsampling when stretched far beyond native resolution; a
    // smooth filter when downscaling so far-zoomed views don't shimmer.
    ctx.imageSmoothingEnabled = tileSpanScreen < WC_TILE_SIZE_PX * 1.2;
    ctx.imageSmoothingQuality = "low";

    // Optional parent-level fill-in: for every visible tile at the current
    // level that isn't loaded yet, walk up the pyramid and draw the
    // appropriate sub-rect of the first cached ancestor we find. This is
    // what OpenLayers (and therefore the upstream WebCartographer UI) does
    // — it means the moment the user crosses a zoom threshold, the screen
    // is filled by a coarser cached version while the higher-resolution
    // tiles stream in, instead of going blank. We do this BEFORE the main
    // pass so freshly-loaded current-level tiles paint over the fallback.
    //
    // We also record which tiles had fallback coverage so the main pass
    // can skip the fade-in animation for them — crossfading a sharper
    // image over an already-visible blurry version of the same area looks
    // muddy. Fading should only happen for genuinely-blank tiles.
    const tilesWithFallback = new Set<number>();
    const fallbackKey = (cx: number, cy: number) => cx * 100000 + cy;
    for (let cy = cyMin; cy <= cyMax; cy++) {
      for (let cx = cxMin; cx <= cxMax; cx++) {
        const maxUp = Math.min(level, TILE_FALLBACK_PARENT_LEVELS);
        for (let up = 1; up <= maxUp; up++) {
          const pz = level - up;
          const factor = 1 << up;
          const pcx = cx >> up;
          const pcy = cy >> up;
          const pKey = `${pz}/${pcx}/${pcy}`;
          const pEntry = tileCacheRef.current.cache.get(pKey);
          if (!pEntry || pEntry.status !== "loaded" || !pEntry.img) continue;

          // Source sub-rect inside the ancestor that covers this tile.
          const srcSize = WC_TILE_SIZE_PX / factor;
          const srcX = (cx & (factor - 1)) * srcSize;
          const srcY = (cy & (factor - 1)) * srcSize;

          const wx0 = startX + cx * tileSpanBlocks;
          const wz0 = startZ + cy * tileSpanBlocks;
          const sx = (wx0 - cWx) * ppb + cw / 2;
          const sy = (wz0 - cWz) * ppb + ch / 2;
          ctx.drawImage(
            pEntry.img,
            srcX,
            srcY,
            srcSize,
            srcSize,
            sx,
            sy,
            tileSpanScreen,
            tileSpanScreen,
          );
          tilesWithFallback.add(fallbackKey(cx, cy));
          break;
        }
      }
    }

    // Also try one level DOWN (children) — when zooming OUT we usually have
    // higher-resolution tiles still cached from before. Drawing those at a
    // smaller scale fills the viewport instantly while the new coarser
    // tiles load. Cheap because there are only 4 child tiles per parent.
    if (level < WC_MAX_ZOOM) {
      const childRes = WC_RESOLUTIONS[level + 1];
      const childSpanBlocks = WC_TILE_SIZE_PX * childRes;
      const childSpanScreen = childSpanBlocks * ppb;
      for (let cy = cyMin; cy <= cyMax; cy++) {
        for (let cx = cxMin; cx <= cxMax; cx++) {
          let drewChild = false;
          for (let dy = 0; dy < 2; dy++) {
            for (let dx = 0; dx < 2; dx++) {
              const ccx = cx * 2 + dx;
              const ccy = cy * 2 + dy;
              const cKey = `${level + 1}/${ccx}/${ccy}`;
              const cEntry = tileCacheRef.current.cache.get(cKey);
              if (!cEntry || cEntry.status !== "loaded" || !cEntry.img) continue;
              const wx0 = startX + ccx * childSpanBlocks;
              const wz0 = startZ + ccy * childSpanBlocks;
              const sx = (wx0 - cWx) * ppb + cw / 2;
              const sy = (wz0 - cWz) * ppb + ch / 2;
              ctx.drawImage(cEntry.img, sx, sy, childSpanScreen, childSpanScreen);
              drewChild = true;
            }
          }
          if (drewChild) tilesWithFallback.add(fallbackKey(cx, cy));
        }
      }
    }

    // Main level pass. Reads from the cache only — actual `new Image()`
    // fetches are kicked off by `scheduleTileFetch` after a short idle so
    // a fast wheel-zoom across many levels doesn't fire 1000+ requests for
    // intermediate levels the user blows past.
    //
    // Tiles fade in over TILE_FADE_MS once they finish decoding so newly-
    // arrived imagery dissolves smoothly into genuinely-empty regions.
    // We skip the fade when a coarser/finer fallback was already drawn
    // for the same area — crossfading a sharper version over an existing
    // blurry version of the same imagery looks muddy; a hard swap reads
    // as a crisp focus-in instead. While anything is mid-fade we request
    // another animation frame so the alpha keeps progressing.
    const now = performance.now();
    let anyFading = false;
    for (let cy = cyMin; cy <= cyMax; cy++) {
      for (let cx = cxMin; cx <= cxMax; cx++) {
        const entry = tileCacheRef.current.cache.get(`${level}/${cx}/${cy}`);
        if (!entry || entry.status !== "loaded" || !entry.img) continue;
        const hadFallback = tilesWithFallback.has(fallbackKey(cx, cy));
        const age = entry.loadedAt != null ? now - entry.loadedAt : TILE_FADE_MS;
        const alpha = hadFallback || age >= TILE_FADE_MS ? 1 : Math.max(0, age / TILE_FADE_MS);
        if (alpha < 1) anyFading = true;
        const wx0 = startX + cx * tileSpanBlocks;
        const wz0 = startZ + cy * tileSpanBlocks;
        const sx = (wx0 - cWx) * ppb + cw / 2;
        const sy = (wz0 - cWz) * ppb + ch / 2;
        if (alpha < 1) {
          ctx.globalAlpha = alpha;
          ctx.drawImage(entry.img, sx, sy, tileSpanScreen, tileSpanScreen);
          ctx.globalAlpha = 1;
        } else {
          ctx.drawImage(entry.img, sx, sy, tileSpanScreen, tileSpanScreen);
        }
      }
    }

    if (anyFading) scheduleRedraw();

    // ── Admin sailboat debug: tile outlines ───────────────────────────────
    // Outline every tile cell currently in view at the active level so the
    // admin can see tile boundaries + the per-tile grid the water detection
    // samples. Loaded tiles get a bright outline + coord label; cells with
    // no data get a dim dashed box.
    if (debugTileOutlines) {
      ctx.save();
      ctx.lineWidth = 1;
      ctx.font = "10px ui-monospace, monospace";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";

      // Scanned-chunk highlight: the routing search runs at a chosen pyramid
      // level (`debugScannedTilesZoom`); a tile there covers
      // 256·WC_RESOLUTIONS[zoom] world blocks. Draw those as filled world-space
      // rects so they're visible and correctly sized at any view zoom.
      if (debugScannedTiles && debugScannedTiles.size > 0) {
        const scanRes = WC_RESOLUTIONS[debugScannedTilesZoom ?? WC_MAX_ZOOM] ?? 1;
        const SCAN_SPAN_BLOCKS = WC_TILE_SIZE_PX * scanRes;
        const spanScreen = SCAN_SPAN_BLOCKS * ppb;
        ctx.fillStyle = "rgba(251, 146, 60, 0.28)"; // orange-400
        ctx.strokeStyle = "rgba(234, 88, 12, 0.9)"; // orange-600
        ctx.setLineDash([]);
        for (const key of debugScannedTiles) {
          const us = key.indexOf("_");
          if (us < 0) continue;
          const scx = +key.slice(0, us);
          const scy = +key.slice(us + 1);
          if (!Number.isFinite(scx) || !Number.isFinite(scy)) continue;
          const wx0 = startX + scx * SCAN_SPAN_BLOCKS;
          const wz0 = startZ + scy * SCAN_SPAN_BLOCKS;
          const sx = (wx0 - cWx) * ppb + cw / 2;
          const sy = (wz0 - cWz) * ppb + ch / 2;
          if (sx + spanScreen < 0 || sy + spanScreen < 0 || sx > cw || sy > ch) continue;
          ctx.fillRect(sx, sy, spanScreen, spanScreen);
          ctx.strokeRect(sx + 0.5, sy + 0.5, spanScreen - 1, spanScreen - 1);
        }
      }

      for (let cy = cyMin; cy <= cyMax; cy++) {
        for (let cx = cxMin; cx <= cxMax; cx++) {
          const wx0 = startX + cx * tileSpanBlocks;
          const wz0 = startZ + cy * tileSpanBlocks;
          const sx = (wx0 - cWx) * ppb + cw / 2;
          const sy = (wz0 - cWz) * ppb + ch / 2;
          const entry = tileCacheRef.current.cache.get(`${level}/${cx}/${cy}`);
          const loaded = entry?.status === "loaded" && !!entry.img;
          if (loaded) {
            ctx.setLineDash([]);
            ctx.strokeStyle = "rgba(14, 165, 233, 0.9)"; // sky-500
            ctx.strokeRect(sx + 0.5, sy + 0.5, tileSpanScreen - 1, tileSpanScreen - 1);
            if (tileSpanScreen > 48) {
              const label = `${level}/${cx}_${cy}`;
              const tw = ctx.measureText(label).width;
              ctx.fillStyle = "rgba(2, 132, 199, 0.85)";
              ctx.fillRect(sx + 1, sy + 1, tw + 6, 13);
              ctx.fillStyle = "rgba(248, 250, 252, 0.98)";
              ctx.fillText(label, sx + 4, sy + 2);
            }
          } else {
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = "rgba(148, 163, 184, 0.45)"; // slate-400
            ctx.strokeRect(sx + 0.5, sy + 0.5, tileSpanScreen - 1, tileSpanScreen - 1);
          }
        }
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    scheduleTileFetch();

    // ── Overlays ──────────────────────────────────────────────────────────
    // Painted on a separate canvas stacked above the tile canvas (and
    // above any DOM overlay slotted between the two — e.g. rock-strata),
    // so dynamic markers always stay on top regardless of overlay state.
    // From here on, all coordinates are already in screen-space px (the
    // projected* memos handle the world → screen conversion), so no
    // `ctx.translate / scale` is needed. Line widths and radii are
    // therefore quoted directly in screen pixels.
    const activeRadiusFilter = radiusFilterRef.current;
    let radiusCull: {
      cursorX: number;
      cursorY: number;
      radiusScreen: number;
      alwaysShowTLIds: ReadonlySet<string>;
    } | null = null;
    if (activeRadiusFilter) {
      const cursor = cursorWorldRef.current;
      const radiusScreen = activeRadiusFilter.radiusBlocks * ppb;
      // When the cursor is outside the canvas we still want to cull —
      // place the centre off-screen so only `alwaysShowTLIds` survive.
      const cursorX = cursor ? (cursor.x - cWx) * ppb + cw / 2 : -1e9;
      const cursorY = cursor ? (cursor.z - cWz) * ppb + ch / 2 : -1e9;
      radiusCull = {
        cursorX,
        cursorY,
        radiusScreen,
        alwaysShowTLIds: activeRadiusFilter.alwaysShowTLIds,
      };
    }
    // ── Player-claim density heatmap ──────────────────────────────────────
    // Precomputed raster (spawn-relative), blitted once. Panning only
    // re-scales the image, so this stays cheap however far you roam.
    if (claimDensity && claimDensity.opacity > 0) {
      const { canvas: dcanvas, originX, originZ, blocksPerCell, cols, rows } = claimDensity;
      const left = (originX - cWx) * ppb + cw / 2;
      const top = (originZ - cWz) * ppb + ch / 2;
      const w = cols * blocksPerCell * ppb;
      const h = rows * blocksPerCell * ppb;
      if (left < cw && top < ch && left + w > 0 && top + h > 0) {
        octx.save();
        octx.globalAlpha = claimDensity.opacity;
        octx.imageSmoothingEnabled = true;
        octx.drawImage(dcanvas, left, top, w, h);
        octx.restore();
      }
    }

    // ── Movement overlay (admin: planned-route analytics) ─────────────────
    // Endpoint density raster first, then weighted route-flow lines on top.
    if (movementOverlay) {
      const md = movementOverlay.density;
      if (md && movementOverlay.densityOpacity > 0) {
        const left = (md.originX - cWx) * ppb + cw / 2;
        const top = (md.originZ - cWz) * ppb + ch / 2;
        const w = md.cols * md.blocksPerCell * ppb;
        const h = md.rows * md.blocksPerCell * ppb;
        if (left < cw && top < ch && left + w > 0 && top + h > 0) {
          octx.save();
          octx.globalAlpha = movementOverlay.densityOpacity;
          octx.imageSmoothingEnabled = true;
          octx.drawImage(md.canvas, left, top, w, h);
          octx.restore();
        }
      }
      const flows = movementOverlay.flows;
      if (flows.length > 0) {
        const maxW = Math.max(1, movementOverlay.maxWeight);
        octx.save();
        octx.lineCap = "round";
        for (const f of flows) {
          const x1 = (f.from.x - cWx) * ppb + cw / 2;
          const y1 = (f.from.z - cWz) * ppb + ch / 2;
          const x2 = (f.to.x - cWx) * ppb + cw / 2;
          const y2 = (f.to.z - cWz) * ppb + ch / 2;
          // Cull segments wholly outside the viewport.
          if (
            (x1 < 0 && x2 < 0) ||
            (x1 > cw && x2 > cw) ||
            (y1 < 0 && y2 < 0) ||
            (y1 > ch && y2 > ch)
          ) {
            continue;
          }
          const t = Math.sqrt(f.weight / maxW);
          octx.globalAlpha = 0.18 + 0.62 * t;
          octx.lineWidth = 1 + 5 * t;
          // TL hops in violet, walking legs in amber.
          octx.strokeStyle = f.kind === "tl" ? "#a855f7" : "#f59e0b";
          octx.beginPath();
          octx.moveTo(x1, y1);
          octx.lineTo(x2, y2);
          octx.stroke();
        }
        octx.restore();
      }
    }

    // ── Player-claim markers (search / all modes) ──────────────────────
    // In "search" the set is a single owner (labels always on); in "all" it's
    // every claim (owner label on hover only). Viewport-culled; hover-mode
    // positions are stashed for the pointer hit-test.
    if (playerClaimMarkers && playerClaimMarkers.length > 0) {
      const alwaysLabel = playerClaimLabelMode === "always" && playerClaimMarkers.length <= 60;
      const projected: Array<{ sx: number; sy: number; x: number; z: number; label: string }> = [];
      octx.save();
      octx.font = "600 11px system-ui, sans-serif";
      octx.textAlign = "center";
      octx.textBaseline = "bottom";
      for (const m of playerClaimMarkers) {
        const sx = (m.x - cWx) * ppb + cw / 2;
        const sy = (m.z - cWz) * ppb + ch / 2;
        if (sx < -40 || sx > cw + 40 || sy < -40 || sy > ch + 40) continue;
        const bx = (m.minX - cWx) * ppb + cw / 2;
        const by = (m.minZ - cWz) * ppb + ch / 2;
        const bw = Math.max(4, (m.maxX - m.minX) * ppb);
        const bh = Math.max(4, (m.maxZ - m.minZ) * ppb);
        octx.fillStyle = "rgba(244, 114, 182, 0.28)";
        octx.fillRect(bx, by, bw, bh);
        octx.lineWidth = 1.5;
        octx.strokeStyle = "rgba(236, 72, 153, 0.95)";
        octx.strokeRect(bx, by, bw, bh);
        octx.beginPath();
        octx.arc(sx, sy, 3, 0, Math.PI * 2);
        octx.fillStyle = "rgba(236, 72, 153, 1)";
        octx.fill();
        octx.lineWidth = 1;
        octx.strokeStyle = "rgba(255, 255, 255, 0.9)";
        octx.stroke();
        const label = m.owner || m.description;
        if (alwaysLabel && label) {
          const tw = octx.measureText(label).width;
          octx.fillStyle = "rgba(15, 23, 42, 0.78)";
          octx.fillRect(sx - tw / 2 - 4, sy - 20, tw + 8, 15);
          octx.fillStyle = "#fff";
          octx.fillText(label, sx, sy - 6);
        }
        if (playerClaimLabelMode === "hover" && label) {
          projected.push({ sx, sy, x: m.x, z: m.z, label });
        }
      }
      // Hovered owner label on top (all-mode).
      if (playerClaimLabelMode === "hover" && hoveredPlayerClaim) {
        const hsx = (hoveredPlayerClaim.x - cWx) * ppb + cw / 2;
        const hsy = (hoveredPlayerClaim.z - cWz) * ppb + ch / 2;
        const label = hoveredPlayerClaim.label;
        const tw = octx.measureText(label).width;
        octx.fillStyle = "rgba(15, 23, 42, 0.9)";
        octx.fillRect(hsx - tw / 2 - 4, hsy - 20, tw + 8, 15);
        octx.fillStyle = "#fff";
        octx.fillText(label, hsx, hsy - 6);
      }
      octx.restore();
      projectedPlayerClaimsRef.current = projected;
    } else {
      projectedPlayerClaimsRef.current = [];
    }

    // ── Trader-claim dots ─────────────────────────────────────────────────
    // Drawn under the TL/trader overlays so real trader markers stay on top.
    // Projected + viewport-culled here (rather than in a memo) so panning a
    // large claim field never allocates thousands of objects per frame, and
    // zoom-gated so the world isn't a wall of dots when fully zoomed out.
    {
      const claims = claimMarkers;
      const projected: Array<{
        claimId: string;
        sx: number;
        sy: number;
        center: { x: number; y: number; z: number };
      }> = [];
      if (claims && claims.length > 0 && ppb >= CLAIM_MIN_PIXELS_PER_BLOCK) {
        const margin = 8;
        // zoom = 1 → constant on-screen size, matching the trader markers
        // (which pass zoom = 1). Previously scaled with ppb, so the dots
        // shrank the further you zoomed out.
        const zoom = 1;
        const types = claimTypes;
        for (const c of claims) {
          const sx = (c.x - cWx) * ppb + cw / 2;
          const sy = (c.z - cWz) * ppb + ch / 2;
          if (sx < -margin || sx > cw + margin || sy < -margin || sy > ch + margin) continue;
          const assigned = types?.[c.claimId];
          const isEmpty = emptyClaims?.has(c.claimId) ?? false;
          const isHot = c.claimId === hoveredClaimId || c.claimId === claimPopover?.claimId;
          if (isEmpty) {
            // "No trader" claims get a small hollow no-entry glyph instead of a
            // filled dot, so they don't read as a real trader marker.
            drawEmptyClaimMarker(octx, sx, sy, zoom, isHot);
          } else {
            const color = assigned ? traderColors[assigned.trader_type] : CLAIM_UNCLASSIFIED_COLOR;
            drawClaimDot(octx, sx, sy, zoom, color, isHot);
          }
          projected.push({ claimId: c.claimId, sx, sy, center: c.center });
        }
      }
      projectedClaimsRef.current = projected;
    }

    // ── Translocator layer ────────────────────────────────────────────────
    // Low zoom: blit the cached TL bitmap (redrawn by a debounced job) and
    // only draw hover/highlight outlines live. Otherwise draw the buffered,
    // viewport-culled TLs directly. The radius cull depends on the live
    // cursor, so it always takes the direct path.
    let tlSegments: ProjectedTLSegment[];
    let tlDrawBase = true;
    if (ppb < TL_LAYER_MAX_PPB && !radiusCull && overlaySegments && overlaySegments.length > 0) {
      let layer = tlLayerRef.current;
      const inputsChanged =
        !layer ||
        layer.source !== overlaySegments ||
        layer.meta !== segmentMeta ||
        layer.skip !== routeTLBaseSkipIndices ||
        layer.tlStyle !== tlStyle ||
        layer.dpr !== dpr ||
        layer.cw !== cw ||
        layer.ch !== ch;
      if (inputsChanged || tlLayerDirtyRef.current) {
        if (tlLayerTimerRef.current !== null) window.clearTimeout(tlLayerTimerRef.current);
        tlLayerTimerRef.current = null;
        tlLayerPendingSinceRef.current = null;
        tlLayerDirtyRef.current = false;

        const padX = Math.round(cw * TL_BUFFER_FRACTION);
        const padY = Math.round(ch * TL_BUFFER_FRACTION);
        const w = cw + 2 * padX;
        const h = ch + 2 * padY;
        const lcanvas = layer?.canvas ?? document.createElement("canvas");
        // Assigning width/height also clears the bitmap.
        lcanvas.width = Math.round(w * dpr);
        lcanvas.height = Math.round(h * dpr);
        const lctx = lcanvas.getContext("2d");
        if (lctx) {
          lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          const segs: ProjectedTLSegment[] = [];
          for (let i = 0; i < overlaySegments.length; i++) {
            const p = projectTLSegment(i, cWx, cWz, ppb, w, h);
            if (p) segs.push(p);
          }
          drawOverlaysScreenSpace(lctx, {
            segments: segs,
            points: [],
            route: null,
            connections: null,
            hoveredSegmentIndex: null,
            highlightedSegmentIndices: EMPTY_INDEX_SET,
            routeTLBaseSkipIndices,
            tlStyle,
            traderStyle,
            terminusStyle,
            rapidsStyle,
            landmarkStyle,
            miscStyle,
            viewport: { width: w, height: h },
          });
        }
        layer = {
          canvas: lcanvas,
          cWx,
          cWz,
          ppb,
          w,
          h,
          source: overlaySegments,
          meta: segmentMeta,
          skip: routeTLBaseSkipIndices,
          tlStyle,
          dpr,
          cw,
          ch,
        };
        tlLayerRef.current = layer;
      } else if (layer && (layer.cWx !== cWx || layer.cWz !== cWz || layer.ppb !== ppb)) {
        // View moved since the bitmap was drawn: (re)arm the debounced
        // redraw, capped so a long drag still refreshes periodically.
        const now = performance.now();
        if (tlLayerPendingSinceRef.current === null) tlLayerPendingSinceRef.current = now;
        if (tlLayerTimerRef.current !== null) window.clearTimeout(tlLayerTimerRef.current);
        const wait = Math.max(
          0,
          Math.min(
            TL_LAYER_DEBOUNCE_MS,
            tlLayerPendingSinceRef.current + TL_LAYER_MAX_WAIT_MS - now,
          ),
        );
        tlLayerTimerRef.current = window.setTimeout(() => {
          tlLayerTimerRef.current = null;
          tlLayerPendingSinceRef.current = null;
          tlLayerDirtyRef.current = true;
          scheduleRedraw();
        }, wait);
      }
      if (layer) {
        const k = ppb / layer.ppb;
        const dx = (layer.cWx - cWx) * ppb + cw / 2 - (layer.w / 2) * k;
        const dy = (layer.cWz - cWz) * ppb + ch / 2 - (layer.h / 2) * k;
        octx.drawImage(layer.canvas, dx, dy, layer.w * k, layer.h * k);
      }
      tlDrawBase = false;
      tlSegments = [];
      if (hoveredSegmentIndex !== null) {
        const p = projectTLSegment(hoveredSegmentIndex, cWx, cWz, ppb, cw, ch);
        if (p) tlSegments.push(p);
      }
      for (const i of highlightedSegmentIndices) {
        if (i === hoveredSegmentIndex) continue;
        const p = projectTLSegment(i, cWx, cWz, ppb, cw, ch);
        if (p) tlSegments.push(p);
      }
    } else {
      tlSegments = getProjectedSegments(cWx, cWz, ppb, cw, ch);
    }

    drawOverlaysScreenSpace(octx, {
      segments: tlSegments,
      drawSegmentBase: tlDrawBase,
      points: projectedPoints,
      route: projectedRoute,
      connections: projectedConnections,
      hoveredSegmentIndex,
      highlightedSegmentIndices,
      routeTLBaseSkipIndices,
      tlStyle,
      traderStyle,
      terminusStyle,
      rapidsStyle,
      landmarkStyle,
      miscStyle,
      hotRapidKey: hoveredRapidKey,
      radiusCull,
      viewport: { width: cw, height: ch },
    });

    // Subtle outline showing the active radius. Drawn after the TL
    // overlays so it sits above the lines/dots; only when the cursor is
    // actually over the canvas (the off-screen sentinel above would
    // otherwise paint a circle at -1e9, but that's culled by the canvas
    // anyway — we skip drawing for clarity).
    if (radiusCull && cursorWorldRef.current) {
      octx.save();
      octx.beginPath();
      octx.arc(radiusCull.cursorX, radiusCull.cursorY, radiusCull.radiusScreen, 0, Math.PI * 2);
      octx.lineWidth = 1.5;
      octx.strokeStyle = "rgba(255, 255, 255, 0.55)";
      octx.setLineDash([6, 4]);
      octx.stroke();
      octx.setLineDash([]);
      octx.lineWidth = 1;
      octx.strokeStyle = "rgba(15, 23, 42, 0.45)";
      octx.stroke();
      octx.restore();
    }

    // ── Hover-point labels ────────────────────────────────────────────────
    if (projectedPoints.length > 0) {
      drawPointLabels(octx, projectedPoints, cw, ch);
    }

    // ── Sailboat route polyline + pins ────────────────────────────────────
    if (projectedWaterRoute && projectedWaterRoute.length >= 2) {
      octx.save();
      octx.lineJoin = "round";
      octx.lineCap = "round";

      // Soft white halo beneath the whole path (water + terrain) for contrast.
      octx.beginPath();
      octx.moveTo(projectedWaterRoute[0].x, projectedWaterRoute[0].y);
      for (let i = 1; i < projectedWaterRoute.length; i++) {
        octx.lineTo(projectedWaterRoute[i].x, projectedWaterRoute[i].y);
      }
      octx.lineWidth = 6;
      octx.strokeStyle = "rgba(255, 255, 255, 0.5)";
      octx.stroke();

      // Solid blue for water legs.
      octx.beginPath();
      for (let i = 1; i < projectedWaterRoute.length; i++) {
        const seg = projectedWaterRoute[i];
        if (seg.terrain || seg.tl || seg.tunnel) continue;
        const a = projectedWaterRoute[i - 1];
        octx.moveTo(a.x, a.y);
        octx.lineTo(seg.x, seg.y);
      }
      octx.setLineDash([]);
      octx.lineWidth = 3;
      octx.strokeStyle = "rgba(2, 132, 199, 0.95)"; // sky-600
      octx.stroke();

      // Dotted amber for terrain (land / tunnel) crossings.
      octx.beginPath();
      for (let i = 1; i < projectedWaterRoute.length; i++) {
        const seg = projectedWaterRoute[i];
        if (!seg.terrain) continue;
        const a = projectedWaterRoute[i - 1];
        octx.moveTo(a.x, a.y);
        octx.lineTo(seg.x, seg.y);
      }
      octx.setLineDash([3, 4]);
      octx.lineWidth = 2.5;
      octx.strokeStyle = "rgba(217, 119, 6, 0.95)"; // amber-600
      octx.stroke();

      // Dashed violet for suggested tunnels (elevation planner).
      octx.beginPath();
      for (let i = 1; i < projectedWaterRoute.length; i++) {
        const seg = projectedWaterRoute[i];
        if (!seg.tunnel) continue;
        const a = projectedWaterRoute[i - 1];
        octx.moveTo(a.x, a.y);
        octx.lineTo(seg.x, seg.y);
      }
      octx.setLineDash([10, 4]);
      octx.lineWidth = 3;
      octx.strokeStyle = "rgba(139, 92, 246, 0.95)"; // violet-500
      octx.stroke();

      // Dashed green for boat-TL hops.
      octx.beginPath();
      for (let i = 1; i < projectedWaterRoute.length; i++) {
        const seg = projectedWaterRoute[i];
        if (!seg.tl) continue;
        const a = projectedWaterRoute[i - 1];
        octx.moveTo(a.x, a.y);
        octx.lineTo(seg.x, seg.y);
      }
      octx.setLineDash([8, 5]);
      octx.lineWidth = 2.5;
      octx.strokeStyle = "rgba(16, 185, 129, 0.95)"; // emerald-500
      octx.stroke();

      octx.setLineDash([]);
      octx.restore();
    }

    if (projectedWaterPins) {
      const pinRadius = 7.5;
      const drawPin = (cx: number, cy: number, fill: string, label: string) => {
        octx.beginPath();
        octx.arc(cx, cy - pinRadius, pinRadius, Math.PI * 0.2, Math.PI * 0.8, true);
        octx.lineTo(cx, cy);
        octx.closePath();
        octx.fillStyle = fill;
        octx.fill();
        octx.strokeStyle = "rgba(15, 23, 42, 0.9)";
        octx.lineWidth = 1;
        octx.stroke();
        octx.fillStyle = "rgba(248, 250, 252, 0.98)";
        octx.font = `bold ${pinRadius * 1.1}px system-ui, sans-serif`;
        octx.textAlign = "center";
        octx.textBaseline = "middle";
        octx.fillText(label, cx, cy - pinRadius);
      };
      if (projectedWaterPins.from)
        drawPin(
          projectedWaterPins.from.x,
          projectedWaterPins.from.y,
          "rgba(34, 197, 94, 0.98)",
          "A",
        );
      if (projectedWaterPins.to)
        drawPin(projectedWaterPins.to.x, projectedWaterPins.to.y, "rgba(239, 68, 68, 0.98)", "B");
    }

    // ── Planning-board drawings ───────────────────────────────────────────
    // World-anchored strokes/shapes/text/stamps, painted above the map + its
    // overlays. Elements + the in-progress preview all project through the
    // same world→screen transform so they scale with zoom.
    if (drawEnabledRef.current || drawElementsRef.current.length > 0) {
      const project = (wx: number, wz: number) => ({
        x: (wx - cWx) * ppb + cw / 2,
        y: (wz - cWz) * ppb + ch / 2,
      });
      const pendingErase = mapDrawingRef.current.getPendingErase();
      const resizePreview = mapDrawingRef.current.getResizePreview();
      const groupResizePreview = mapDrawingRef.current.getGroupResizePreview();
      const rotatePreview = mapDrawingRef.current.getRotatePreview();
      let committed =
        pendingErase.size > 0
          ? drawElementsRef.current.filter((el) => !pendingErase.has(el.id))
          : drawElementsRef.current;
      // Substitute the element being resized with its live preview geometry.
      if (resizePreview) {
        committed = committed.map((el) => (el.id === resizePreview.id ? resizePreview.el : el));
      }
      // Substitute the group being corner-resized with its live scaled preview.
      if (groupResizePreview) {
        const map = new Map(groupResizePreview.map((el) => [el.id, el]));
        committed = committed.map((el) => map.get(el.id) ?? el);
      }
      // Substitute the elements being rotated with their live preview geometry.
      if (rotatePreview) {
        const map = new Map(rotatePreview.map((el) => [el.id, el]));
        committed = committed.map((el) => map.get(el.id) ?? el);
      }
      drawElements(octx, committed, project, ppb, mapDrawingRef.current.getPreview(), {
        highlightIds: drawSelectedRef.current,
        moveOffset: mapDrawingRef.current.getMoveOffset() ?? undefined,
      });

      // Selection handles (Select tool): resize handles + a rotate handle for a
      // single element; just a rotate handle (at the group's top-centre) for a
      // multi-element selection so the whole group can be spun about its centre.
      if (
        drawEnabledRef.current &&
        drawToolRef.current === "select" &&
        drawSelectedRef.current.size >= 1
      ) {
        const selIds = drawSelectedRef.current;
        const selEls = committed.filter((el) => selIds.has(el.id));
        octx.save();
        octx.fillStyle = "#ffffff";
        octx.strokeStyle = "#38bdf8";
        octx.lineWidth = 1.5;
        if (selEls.length === 1) {
          const selEl = selEls[0];
          for (const h of elementResizeHandles(selEl)) {
            const p = project(h.world.x, h.world.z);
            octx.beginPath();
            octx.rect(p.x - 4, p.y - 4, 8, 8);
            octx.fill();
            octx.stroke();
          }
          // Rotate handle above the element (stem down to its rotated top edge).
          const rotWorld = rotateHandlePos(selEl, 22 / ppb);
          if (rotWorld) {
            const rp = project(rotWorld.x, rotWorld.z);
            const stemWorld = rotateHandlePos(selEl, 6 / ppb);
            if (stemWorld) {
              const sp = project(stemWorld.x, stemWorld.z);
              octx.beginPath();
              octx.moveTo(sp.x, sp.y);
              octx.lineTo(rp.x, rp.y);
              octx.stroke();
            }
            octx.beginPath();
            octx.arc(rp.x, rp.y, 5, 0, Math.PI * 2);
            octx.fill();
            octx.stroke();
          }
        } else if (selEls.length > 1) {
          // Group corner handles (uniform resize) + a rotate handle above the
          // top-centre of the selection's bounding box.
          const bb = elementsBBox(selEls);
          if (bb) {
            for (const h of groupResizeHandles(bb)) {
              const p = project(h.world.x, h.world.z);
              octx.beginPath();
              octx.rect(p.x - 4, p.y - 4, 8, 8);
              octx.fill();
              octx.stroke();
            }
            const cx = (bb.minX + bb.maxX) / 2;
            const top = project(cx, bb.minZ);
            const knob = { x: top.x, y: top.y - 22 };
            octx.beginPath();
            octx.moveTo(top.x, top.y);
            octx.lineTo(knob.x, knob.y);
            octx.stroke();
            octx.beginPath();
            octx.arc(knob.x, knob.y, 5, 0, Math.PI * 2);
            octx.fill();
            octx.stroke();
          }
        }
        octx.restore();
      }

      // Paste ghost: a translucent blueprint clone tracking the cursor.
      const paste = drawPasteRef.current;
      const cursor = cursorWorldRef.current;
      if (drawEnabledRef.current && paste && cursor) {
        const ghost = paste.elements.map((el) => translateDrawElement(el, cursor.x, cursor.z));
        drawElements(octx, ghost, project, ppb, null, { ghost: true });
      }

      // Marquee selection rectangle (screen-space).
      const marquee = mapDrawingRef.current.getMarquee();
      if (marquee) {
        octx.save();
        octx.strokeStyle = "#38bdf8";
        octx.fillStyle = "rgba(56, 189, 248, 0.12)";
        octx.lineWidth = 1;
        octx.setLineDash([5, 3]);
        const rx = Math.min(marquee.x0, marquee.x1);
        const ry = Math.min(marquee.y0, marquee.y1);
        const rw = Math.abs(marquee.x1 - marquee.x0);
        const rh = Math.abs(marquee.y1 - marquee.y0);
        octx.fillRect(rx, ry, rw, rh);
        octx.strokeRect(rx, ry, rw, rh);
        octx.setLineDash([]);
        octx.restore();
      }
    }
  };

  // Trigger redraw whenever anything that affects the picture changes.
  useEffect(() => {
    scheduleRedraw();
  }, [
    scheduleRedraw,
    pixelsPerBlock,
    centerWorldX,
    centerWorldZ,
    containerSize.w,
    containerSize.h,
    currentZoomLevel,
    getProjectedSegments,
    projectTLSegment,
    projectedPoints,
    projectedRoute,
    projectedConnections,
    projectedWaterRoute,
    projectedWaterPins,
    debugTileOutlines,
    debugScannedTiles,
    debugScannedTilesZoom,
    hoveredSegmentIndex,
    highlightedSegmentIndices,
    routeTLBaseSkipIndices,
    tlStyle,
    traderStyle,
    terminusStyle,
    rapidsStyle,
    landmarkStyle,
    miscStyle,
    traderColors,
    claimMarkers,
    claimTypes,
    emptyClaims,
    claimDensity,
    movementOverlay,
    playerClaimMarkers,
    playerClaimLabelMode,
    hoveredPlayerClaim,
    hoveredClaimId,
    hoveredRapidKey,
    claimPopover,
  ]);

  // Continuous redraw while a focused walk leg exists, so its pulsing
  // highlight animates. The draw itself derives phase from
  // `performance.now()`, so we just need to keep scheduling frames.
  useEffect(() => {
    const key = projectedRoute?.focusedWalkLegKey;
    if (!key) return;
    let raf = 0;
    const tick = () => {
      scheduleRedraw();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [projectedRoute?.focusedWalkLegKey, scheduleRedraw]);

  // Cleanup any pending rAF on unmount.
  useEffect(() => {
    return () => {
      if (redrawHandleRef.current != null) {
        cancelAnimationFrame(redrawHandleRef.current);
      }
      if (fetchTimeoutRef.current != null) {
        window.clearTimeout(fetchTimeoutRef.current);
      }
      if (tlLayerTimerRef.current != null) {
        window.clearTimeout(tlLayerTimerRef.current);
      }
    };
  }, []);

  // Register the WC tile service worker on mount when the user has the
  // preference enabled (Account → Appearance → "Cache map tiles"). The
  // SW transparently caches `<img>` requests for
  // `*/data/world/{z}/{x}_{y}.png` in a persistent Cache Storage bucket
  // so reloads (and even re-visits days later) skip the network for
  // already-seen tiles. Cache invalidation is driven by the page via
  // `notifyWCTileCacheVersion(...)` whenever the upstream
  // landmarks/translocators `Last-Modified` advances. When the user
  // turns the toggle off we unregister + wipe so subsequent tile
  // requests go straight to the network.
  const wcTileCacheEnabled = useReduxState("mapView.wcTileCacheEnabled");
  useEffect(() => {
    if (wcTileCacheEnabled) {
      void registerWCTileServiceWorker();
    } else {
      void disableWCTileCache();
    }
  }, [wcTileCacheEnabled]);

  // ── Smooth camera animation ──────────────────────────────────────────────
  // Used by focusPoint / Reset / Centre / search-landmark navigation so the
  // viewport eases to the target instead of teleporting. Cancels itself the
  // moment the user touches the wheel / starts a drag so input always wins.
  const flyAnimRef = useRef<number | null>(null);
  const cancelFlyAnim = useCallback(() => {
    if (flyAnimRef.current != null) {
      cancelAnimationFrame(flyAnimRef.current);
      flyAnimRef.current = null;
    }
  }, []);
  const animateCameraTo = useCallback(
    (targetCx: number, targetCz: number, targetPpb: number) => {
      cancelFlyAnim();
      const clampedPpb = Math.min(MAX_PIXELS_PER_BLOCK, Math.max(MIN_PIXELS_PER_BLOCK, targetPpb));
      const startCx = centerWorldXRef.current;
      const startCz = centerWorldZRef.current;
      const startPpb = pixelsPerBlockRef.current;
      const dCx = targetCx - startCx;
      const dCz = targetCz - startCz;
      // Animate scale in log-space so each frame's perceived zoom change is
      // constant — linear-in-ppb feels glacial at low zooms and abrupt at
      // high zooms.
      const startLog = Math.log(startPpb);
      const endLog = Math.log(clampedPpb);
      const dLog = endLog - startLog;

      // Screen-space distance the centre will traverse, in *target* px.
      // Used to size the animation duration so long jumps still feel snappy.
      const screenDist = Math.hypot(dCx * clampedPpb, dCz * clampedPpb);
      const prefersReducedMotion =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      const negligible =
        Math.abs(dCx) * clampedPpb < 0.5 &&
        Math.abs(dCz) * clampedPpb < 0.5 &&
        Math.abs(dLog) < 0.001;
      if (prefersReducedMotion || negligible) {
        setCenterWorldX(targetCx);
        setCenterWorldZ(targetCz);
        setPixelsPerBlock(clampedPpb);
        return;
      }
      const duration = Math.min(700, Math.max(260, screenDist * 0.5));
      const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
      const startTs = performance.now();
      const step = (now: number) => {
        const tNorm = Math.min(1, (now - startTs) / duration);
        const k = ease(tNorm);
        setCenterWorldX(startCx + dCx * k);
        setCenterWorldZ(startCz + dCz * k);
        setPixelsPerBlock(Math.exp(startLog + dLog * k));
        if (tNorm < 1) {
          flyAnimRef.current = requestAnimationFrame(step);
        } else {
          flyAnimRef.current = null;
        }
      };
      flyAnimRef.current = requestAnimationFrame(step);
    },
    [cancelFlyAnim],
  );
  useEffect(() => () => cancelFlyAnim(), [cancelFlyAnim]);

  // ── Initial view ─────────────────────────────────────────────────────────
  const initialViewAppliedRef = useRef(false);
  useEffect(() => {
    if (initialViewAppliedRef.current) return;
    if (containerSize.w === 0 || containerSize.h === 0) return;
    if (!initialView) {
      initialViewAppliedRef.current = true;
      return;
    }
    const { centerWorldX: cx, centerWorldZ: cz, pixelsPerBlock: ppb } = initialView;
    if (![cx, cz, ppb].every(Number.isFinite) || ppb <= 0) {
      initialViewAppliedRef.current = true;
      return;
    }
    setCenterWorldX(cx);
    setCenterWorldZ(cz);
    setPixelsPerBlock(Math.min(MAX_PIXELS_PER_BLOCK, Math.max(MIN_PIXELS_PER_BLOCK, ppb)));
    initialViewAppliedRef.current = true;
  }, [initialView, containerSize.w, containerSize.h]);

  // ── focusPoint navigation ────────────────────────────────────────────────
  const prevFocusPointRef = useRef<{ x: number; z: number } | undefined>(undefined);
  useEffect(() => {
    if (!focusPoint) return;
    if (prevFocusPointRef.current === focusPoint) return;
    prevFocusPointRef.current = focusPoint;
    if (containerSize.w === 0 || containerSize.h === 0) return;

    let targetPpb: number;
    if (focusSpanBlocks && focusSpanBlocks > 0) {
      const minViewportPx = Math.min(containerSize.w, containerSize.h);
      targetPpb = (minViewportPx * 0.85) / Math.max(1, focusSpanBlocks);
      targetPpb = Math.min(MAX_PIXELS_PER_BLOCK, Math.max(MIN_PIXELS_PER_BLOCK, targetPpb));
    } else {
      // `focusZoom` from the legacy API: a multiplier vs the initial scale.
      targetPpb = Math.max(pixelsPerBlockRef.current, INITIAL_PIXELS_PER_BLOCK * focusZoom);
    }
    animateCameraTo(focusPoint.x, focusPoint.z, targetPpb);
  }, [focusPoint, focusSpanBlocks, focusZoom, containerSize.w, containerSize.h, animateCameraTo]);

  // ── Viewport-change reporting (debounced) ────────────────────────────────
  useEffect(() => {
    if (!onViewportChange) return;
    if (containerSize.w === 0 || containerSize.h === 0) return;
    const handle = setTimeout(() => {
      const halfWBlocks = containerSize.w / 2 / pixelsPerBlock;
      const halfHBlocks = containerSize.h / 2 / pixelsPerBlock;
      onViewportChange({
        centerWorldX,
        centerWorldZ,
        pixelsPerBlock,
        worldMinX: centerWorldX - halfWBlocks,
        worldMaxX: centerWorldX + halfWBlocks,
        worldMinZ: centerWorldZ - halfHBlocks,
        worldMaxZ: centerWorldZ + halfHBlocks,
      });
    }, 300);
    return () => clearTimeout(handle);
  }, [
    onViewportChange,
    pixelsPerBlock,
    centerWorldX,
    centerWorldZ,
    containerSize.w,
    containerSize.h,
  ]);

  // ── Zoom helpers ─────────────────────────────────────────────────────────
  /**
   * Zoom toward a screen-space focal point — pinning the world coord under
   * `(focalX, focalY)` so it stays put while the scale changes.
   */
  const zoomToward = useCallback(
    (focalX: number, focalY: number, nextPpb: number) => {
      const clamped = Math.min(MAX_PIXELS_PER_BLOCK, Math.max(MIN_PIXELS_PER_BLOCK, nextPpb));
      if (clamped === pixelsPerBlockRef.current) return;
      const oldPpb = pixelsPerBlockRef.current;
      const w = containerSize.w || 1;
      const h = containerSize.h || 1;
      // World coord under the focal point before the zoom change.
      const worldX = (focalX - w / 2) / oldPpb + centerWorldXRef.current;
      const worldZ = (focalY - h / 2) / oldPpb + centerWorldZRef.current;
      // Recompute centre so that the same world point lands at the same
      // screen coord with the new scale.
      const newCx = worldX - (focalX - w / 2) / clamped;
      const newCz = worldZ - (focalY - h / 2) / clamped;
      setPixelsPerBlock(clamped);
      setCenterWorldX(newCx);
      setCenterWorldZ(newCz);
    },
    [containerSize.w, containerSize.h],
  );

  const zoomIn = useCallback(() => {
    zoomToward(
      containerSize.w / 2,
      containerSize.h / 2,
      pixelsPerBlockRef.current * BUTTON_ZOOM_FACTOR,
    );
  }, [zoomToward, containerSize.w, containerSize.h]);

  const zoomOut = useCallback(() => {
    zoomToward(
      containerSize.w / 2,
      containerSize.h / 2,
      pixelsPerBlockRef.current / BUTTON_ZOOM_FACTOR,
    );
  }, [zoomToward, containerSize.w, containerSize.h]);

  const resetView = useCallback(() => {
    animateCameraTo(0, 0, INITIAL_PIXELS_PER_BLOCK);
  }, [animateCameraTo]);

  const centerOnOrigin = useCallback(() => {
    const target =
      centerTarget && Number.isFinite(centerTarget.x) && Number.isFinite(centerTarget.z)
        ? centerTarget
        : { x: 0, z: 0 };
    animateCameraTo(target.x, target.z, pixelsPerBlockRef.current);
  }, [animateCameraTo, centerTarget]);

  // ── Wheel zoom (non-passive so we can preventDefault) ────────────────────
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      cancelFlyAnim();
      const rect = el.getBoundingClientRect();
      const focalX = e.clientX - rect.left;
      const focalY = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? WHEEL_ZOOM_FACTOR : 1 / WHEEL_ZOOM_FACTOR;
      zoomToward(focalX, focalY, pixelsPerBlockRef.current * factor);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomToward, cancelFlyAnim]);

  // ── Pointer interaction (mouse / touch / pen) ────────────────────────────
  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      // Mouse: left button draws/pans; the middle or right button always pans
      // (so you can move around the map even while drawing). Others are ignored.
      const isPanButton = e.pointerType === "mouse" && (e.button === 1 || e.button === 2);
      if (e.pointerType === "mouse" && e.button !== 0 && !isPanButton) return;
      if (interactionsLockedRef.current) return;
      if (cursorModeRef.current === "pick") return;
      // Middle-click would otherwise trigger the OS autoscroll cursor.
      if (isPanButton) e.preventDefault();
      const container = containerRef.current;
      container?.setPointerCapture?.(e.pointerId);
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      cancelFlyAnim();

      if (pointersRef.current.size >= 2) {
        // Second finger down — start a pinch and suspend panning.
        const pts = Array.from(pointersRef.current.values());
        const dx = pts[0].x - pts[1].x;
        const dy = pts[0].y - pts[1].y;
        pinchRef.current = {
          startDist: Math.hypot(dx, dy) || 1,
          startPpb: pixelsPerBlockRef.current,
        };
        // A second finger converts an in-progress stroke into a pinch.
        if (drawEnabledRef.current) mapDrawingRef.current.cancel();
        setDragging(false);
        dragStartRef.current = null;
        // Treat the gesture as a drag so the trailing click (fired on the
        // last finger's release) doesn't pin a random TL / claim.
        dragMaxDistRef.current = 999;
        return;
      }

      // Draw mode: the left button paints; a pan button falls through to pan.
      if (drawEnabledRef.current && cursorModeRef.current === "draw" && !isPanButton) {
        const rect = container?.getBoundingClientRect();
        const sx = e.clientX - (rect?.left ?? 0);
        const sy = e.clientY - (rect?.top ?? 0);
        if (mapDrawingRef.current.onPointerDown(sx, sy)) {
          setDragging(false);
          dragStartRef.current = null;
          return;
        }
      }

      setDragging(true);
      dragMaxDistRef.current = 0;
      dragStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        cwX: centerWorldXRef.current,
        cwZ: centerWorldZRef.current,
      };
    },
    [cancelFlyAnim],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      // Keep the tracked pointer position fresh for pinch math.
      if (pointersRef.current.has(e.pointerId)) {
        pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      // Two-finger pinch: scale relative to the gesture start, pinned to the
      // midpoint between the fingers. Skips all the hover hit-testing below.
      if (pinchRef.current && pointersRef.current.size >= 2) {
        const pts = Array.from(pointersRef.current.values());
        const dx = pts[0].x - pts[1].x;
        const dy = pts[0].y - pts[1].y;
        const dist = Math.hypot(dx, dy) || 1;
        const focalX = (pts[0].x + pts[1].x) / 2 - rect.left;
        const focalY = (pts[0].y + pts[1].y) / 2 - rect.top;
        zoomToward(focalX, focalY, pinchRef.current.startPpb * (dist / pinchRef.current.startDist));
        return;
      }

      // Draw mode short-circuit: feed the gesture, keep the coord readout live
      // (for the paste ghost + status bar), and skip all overlay hit-testing.
      if (drawEnabledRef.current && cursorModeRef.current === "draw") {
        const active = mapDrawingRef.current.isActive();
        if (active) mapDrawingRef.current.onPointerMove(sx, sy);
        const world = unprojectScreen(sx, sy);
        cursorWorldRef.current = { x: world.x, z: world.z };
        const hx = Math.floor(world.x);
        const hz = Math.floor(world.z);
        setHoverCoords({ x: hx, z: hz });
        onHoverCoords?.({ x: hx, z: hz });
        // Middle/right-button drag pans the map even while drawing.
        if (!active && dragging && dragStartRef.current) {
          const dx = e.clientX - dragStartRef.current.x;
          const dy = e.clientY - dragStartRef.current.y;
          const dist = Math.hypot(dx, dy);
          if (dist > dragMaxDistRef.current) dragMaxDistRef.current = dist;
          const ppb = pixelsPerBlockRef.current;
          setCenterWorldX(dragStartRef.current.cwX - dx / ppb);
          setCenterWorldZ(dragStartRef.current.cwZ - dy / ppb);
        }
        if (active || drawPasteRef.current) scheduleRedraw();
        return;
      }

      if (dragging && dragStartRef.current) {
        const dx = e.clientX - dragStartRef.current.x;
        const dy = e.clientY - dragStartRef.current.y;
        const dist = Math.hypot(dx, dy);
        if (dist > dragMaxDistRef.current) dragMaxDistRef.current = dist;
        const ppb = pixelsPerBlockRef.current;
        setCenterWorldX(dragStartRef.current.cwX - dx / ppb);
        setCenterWorldZ(dragStartRef.current.cwZ - dy / ppb);
      }

      // Hover coord readout.
      const world = unprojectScreen(sx, sy);
      const hx = Math.floor(world.x);
      const hz = Math.floor(world.z);
      setHoverCoords({ x: hx, z: hz });
      cursorWorldRef.current = { x: world.x, z: world.z };
      onHoverCoords?.({ x: hx, z: hz });
      // When the radius cull is active, the visible TL set depends on the
      // cursor position — redraw every mousemove so the filter follows.
      if (radiusFilterRef.current) scheduleRedraw();

      // Hover-on-segment hit test in screen space. Skipped during an actual
      // pan (the TL under the cursor changes every frame and can't be
      // clicked anyway — the post-drag click is suppressed).
      const viewW = containerRef.current?.clientWidth ?? 0;
      const viewH = containerRef.current?.clientHeight ?? 0;
      const isPanning = dragging && dragMaxDistRef.current > 4;
      const projectedSegments = isPanning
        ? EMPTY_TL_SEGMENTS
        : getProjectedSegments(
            centerWorldXRef.current,
            centerWorldZRef.current,
            pixelsPerBlockRef.current,
            viewW,
            viewH,
          );
      if (projectedSegments.length > 0) {
        const threshold = 8;
        const thresholdSq = threshold * threshold;
        // When the radius cull is active, segments outside the radius (and
        // not in alwaysShow) are not drawn — make hovering them a no-op
        // too, so the cursor doesn't snap to invisible lines.
        const filt = radiusFilterRef.current;
        const cur = cursorWorldRef.current;
        const ppb = pixelsPerBlockRef.current;
        const radSqScreen = filt ? (filt.radiusBlocks * ppb) ** 2 : 0;
        const curScreen = cur
          ? {
              x: (cur.x - centerWorldXRef.current) * ppb + viewW / 2,
              y: (cur.z - centerWorldZRef.current) * ppb + viewH / 2,
            }
          : null;
        let best = -1;
        let bestDistSq = Infinity;
        for (const seg of projectedSegments) {
          // Mirror the draw-time viewport cull: TLs with no endpoint on
          // screen aren't drawn, so they aren't hoverable either.
          if (
            !highlightedSegmentIndices.has(seg.index) &&
            !segmentHasEndpointInView(seg, viewW, viewH)
          ) {
            continue;
          }
          if (filt && curScreen) {
            if (!filt.alwaysShowTLIds.has(seg.tlId)) {
              const dx1 = seg.x1 - curScreen.x;
              const dy1 = seg.y1 - curScreen.y;
              const dx2 = seg.x2 - curScreen.x;
              const dy2 = seg.y2 - curScreen.y;
              if (dx1 * dx1 + dy1 * dy1 > radSqScreen && dx2 * dx2 + dy2 * dy2 > radSqScreen) {
                continue;
              }
            }
          } else if (filt && !filt.alwaysShowTLIds.has(seg.tlId)) {
            // Cursor is outside the canvas / no live cursor — only
            // alwaysShow TLs are drawn, so only those are hoverable.
            continue;
          }
          const abx = seg.x2 - seg.x1;
          const aby = seg.y2 - seg.y1;
          const apx = sx - seg.x1;
          const apy = sy - seg.y1;
          const abLenSq = abx * abx + aby * aby;
          const t = abLenSq > 0 ? Math.max(0, Math.min(1, (apx * abx + apy * aby) / abLenSq)) : 0;
          const cxp = seg.x1 + t * abx;
          const cyp = seg.y1 + t * aby;
          const ddx = sx - cxp;
          const ddy = sy - cyp;
          const dsq = ddx * ddx + ddy * ddy;
          if (dsq < thresholdSq && dsq < bestDistSq) {
            bestDistSq = dsq;
            best = seg.index;
          }
        }
        setHoveredSegmentIndex(best === -1 ? null : best);
      } else if (hoveredSegmentIndex !== null) {
        setHoveredSegmentIndex(null);
      }

      // Per-marker tooltip hit-test (screen space): nearest point marker that
      // carries a `tooltip` payload within ~14px of the cursor.
      if (projectedPoints.length > 0) {
        const threshold = 14;
        const thresholdSq = threshold * threshold;
        let bestTip: PointTooltip | null = null;
        let bestKind: WorldPointMarker["kind"] | undefined;
        let bestClaimed: boolean | undefined;
        let bestDistSq = Infinity;
        for (const p of projectedPoints) {
          if (!p.tooltip) continue;
          const ddx = sx - p.x;
          const ddy = sy - p.y;
          const dsq = ddx * ddx + ddy * ddy;
          if (dsq < thresholdSq && dsq < bestDistSq) {
            bestDistSq = dsq;
            bestTip = p.tooltip;
            bestKind = p.kind;
            bestClaimed = p.claimed;
          }
        }
        setHoveredPointTooltip(
          bestTip
            ? {
                ...bestTip,
                left: sx,
                top: sy,
                kind: bestKind,
                claimed: bestClaimed,
              }
            : null,
        );
      } else if (hoveredPointTooltip) {
        setHoveredPointTooltip(null);
      }

      // Rapid reach hover: the glyph or its reach area's edge highlights it.
      {
        const hot = hitRapidReach(projectedPoints, sx, sy, RAPIDS_REACH_CENTER_HIT_PX, RAPIDS_REACH_EDGE_HIT_PX);
        if (hot !== hoveredRapidKeyRef.current) {
          hoveredRapidKeyRef.current = hot;
          setHoveredRapidKey(hot);
          scheduleRedraw();
        }
      }

      // Trader-claim dot hover (screen-space) — thickens the dot outline.
      if (claimMarkingEnabled) {
        const claimThreshSq = 12 * 12;
        let hot: string | null = null;
        let bestClaimSq = Infinity;
        for (const c of projectedClaimsRef.current) {
          const ddx = sx - c.sx;
          const ddy = sy - c.sy;
          const dsq = ddx * ddx + ddy * ddy;
          if (dsq < claimThreshSq && dsq < bestClaimSq) {
            bestClaimSq = dsq;
            hot = c.claimId;
          }
        }
        if (hot !== hoveredClaimIdRef.current) {
          hoveredClaimIdRef.current = hot;
          setHoveredClaimId(hot);
          scheduleRedraw();
        }
      }

      // Player-claim hover (all-mode): surface the owner label for the
      // nearest claim within ~14px.
      if (playerClaimMarkers && playerClaimMarkers.length > 0 && playerClaimLabelMode === "hover") {
        const threshSq = 14 * 14;
        let hot: { x: number; z: number; label: string } | null = null;
        let bestSq = Infinity;
        for (const c of projectedPlayerClaimsRef.current) {
          const ddx = sx - c.sx;
          const ddy = sy - c.sy;
          const dsq = ddx * ddx + ddy * ddy;
          if (dsq < threshSq && dsq < bestSq) {
            bestSq = dsq;
            hot = { x: c.x, z: c.z, label: c.label };
          }
        }
        const prev = hoveredPlayerClaimRef.current;
        const key = hot ? `${hot.x},${hot.z},${hot.label}` : null;
        const prevKey = prev ? `${prev.x},${prev.z},${prev.label}` : null;
        if (key !== prevKey) {
          hoveredPlayerClaimRef.current = hot;
          setHoveredPlayerClaim(hot);
          scheduleRedraw();
        }
      } else if (hoveredPlayerClaimRef.current !== null) {
        hoveredPlayerClaimRef.current = null;
        setHoveredPlayerClaim(null);
        scheduleRedraw();
      }
    },
    [
      dragging,
      getProjectedSegments,
      highlightedSegmentIndices,
      projectedPoints,
      hoveredPointTooltip,
      claimMarkingEnabled,
      playerClaimMarkers,
      playerClaimLabelMode,
      unprojectScreen,
      hoveredSegmentIndex,
      onHoverCoords,
      scheduleRedraw,
      zoomToward,
    ],
  );

  const handlePointerUp = useCallback((e: React.PointerEvent) => {
    containerRef.current?.releasePointerCapture?.(e.pointerId);
    pointersRef.current.delete(e.pointerId);
    // Commit any in-progress drawing gesture before the pan bookkeeping.
    if (drawEnabledRef.current && mapDrawingRef.current.isActive()) {
      mapDrawingRef.current.onPointerUp();
    }
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (pointersRef.current.size === 1) {
      // One finger lifted mid-pinch — resume panning from the survivor so
      // the map doesn't jump.
      const [only] = Array.from(pointersRef.current.values());
      setDragging(true);
      dragMaxDistRef.current = 0;
      dragStartRef.current = {
        x: only.x,
        y: only.y,
        cwX: centerWorldXRef.current,
        cwZ: centerWorldZRef.current,
      };
    } else if (pointersRef.current.size === 0) {
      setDragging(false);
      dragStartRef.current = null;
    }
  }, []);
  const handlePointerLeave = useCallback(() => {
    setHoverCoords(null);
    cursorWorldRef.current = null;
    onHoverCoords?.(null);
    setHoveredSegmentIndex(null);
    setHoveredPointTooltip(null);
    if (hoveredClaimIdRef.current !== null) {
      hoveredClaimIdRef.current = null;
      setHoveredClaimId(null);
    }
    if (hoveredRapidKeyRef.current !== null) {
      hoveredRapidKeyRef.current = null;
      setHoveredRapidKey(null);
    }
    if (hoveredPlayerClaimRef.current !== null) {
      hoveredPlayerClaimRef.current = null;
      setHoveredPlayerClaim(null);
    }
    if (radiusFilterRef.current) scheduleRedraw();
  }, [onHoverCoords, scheduleRedraw]);

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      // Suppress "click" when the gesture was actually a pan. Spawn is so
      // TL-dense that almost every drag would otherwise pin a random TL.
      // 4 CSS px matches the browser's own click-vs-drag threshold.
      const wasDrag = dragMaxDistRef.current > 4;
      dragMaxDistRef.current = 0;
      if (wasDrag) return;
      // In draw mode, clicks belong to the drawing surface — never pin TLs.
      if (drawEnabledRef.current && cursorModeRef.current === "draw") return;
      if (cursorModeRef.current === "pick" && onWorldClick) {
        const world = unprojectScreen(sx, sy);
        onWorldClick(Math.floor(world.x), Math.floor(world.z));
        return;
      }
      // Rapids / broken-TL cluster: clicking zooms in on it so it splits apart.
      {
        const clusterThreshSq = 16 * 16;
        let hit: ProjectedPointMarker | null = null;
        let bestSq = Infinity;
        for (const p of projectedPoints) {
          if ((p.kind !== "RapidsCluster" && p.kind !== "BrokenTLCluster") || !p.tooltip) continue;
          const ddx = sx - p.x;
          const ddy = sy - p.y;
          const dsq = ddx * ddx + ddy * ddy;
          if (dsq < clusterThreshSq && dsq < bestSq) {
            bestSq = dsq;
            hit = p;
          }
        }
        if (hit?.tooltip) {
          const nextPpb = Math.min(
            MAX_PIXELS_PER_BLOCK,
            Math.max(MIN_PIXELS_PER_BLOCK, pixelsPerBlockRef.current * 2.5),
          );
          setCenterWorldX(hit.tooltip.x);
          setCenterWorldZ(hit.tooltip.z);
          setPixelsPerBlock(nextPpb);
          return;
        }
      }
      // Single broken-TL marker: copy a `/waypoint addati` command for it.
      // Uses the same nearest-tooltip-marker rule as hover, so the click acts
      // on whichever marker's tooltip is currently showing.
      {
        const pointThreshSq = 14 * 14;
        let hit: ProjectedPointMarker | null = null;
        let bestSq = Infinity;
        for (const p of projectedPoints) {
          if (!p.tooltip) continue;
          const ddx = sx - p.x;
          const ddy = sy - p.y;
          const dsq = ddx * ddx + ddy * ddy;
          if (dsq < pointThreshSq && dsq < bestSq) {
            bestSq = dsq;
            hit = p;
          }
        }
        if (hit?.kind === "BrokenTL" && hit.tooltip) {
          const x = Math.floor(hit.tooltip.x);
          const y = Math.floor(hit.tooltip.y);
          const z = Math.floor(hit.tooltip.z);
          const cmd = `/waypoint addati spiral ${x} ${y} ${z} false red Broken TL at (${x}, ${y}, ${z})`;
          copyTextToClipboard(cmd).then(
            () => toast.success(t("topsMap.brokenTLWaypointCopied"), cmd),
            () => toast.error(t("topsMap.copyToClipboardFailed")),
          );
          return;
        }
        // Single rapid: remember it so the Rapids panel can link to the calculator.
        if (hit?.kind === "Rapids" && hit.tooltip) {
          dispatch(
            setSelectedRapidAction({
              x: Math.floor(hit.tooltip.x),
              y: Math.floor(hit.tooltip.y),
              z: Math.floor(hit.tooltip.z),
            }),
          );
          return;
        }
      }
      // Trader-claim marking: a click on a claim dot opens the type picker;
      // a click elsewhere dismisses an open picker. Only users who can
      // contribute (or admins) may open the picker at all.
      if (claimMarkingEnabled && canMarkClaimsRef.current) {
        const claimThreshSq = 12 * 12;
        let hit: { claimId: string; center: { x: number; y: number; z: number } } | null = null;
        let bestSq = Infinity;
        for (const c of projectedClaimsRef.current) {
          const ddx = sx - c.sx;
          const ddy = sy - c.sy;
          const dsq = ddx * ddx + ddy * ddy;
          if (dsq < claimThreshSq && dsq < bestSq) {
            bestSq = dsq;
            hit = { claimId: c.claimId, center: c.center };
          }
        }
        if (hit) {
          setClaimPopover({ claimId: hit.claimId, center: hit.center, left: sx, top: sy });
          return;
        }
        setClaimPopover(null);
      }
      if (!onOverlaySegmentClick || !overlaySegments || overlaySegments.length === 0) return;
      if (hoveredSegmentIndex === null) {
        onOverlaySegmentClick(null);
        return;
      }
      onOverlaySegmentClick(overlaySegments[hoveredSegmentIndex] ?? null);
    },
    [
      hoveredSegmentIndex,
      onOverlaySegmentClick,
      onWorldClick,
      overlaySegments,
      unprojectScreen,
      claimMarkingEnabled,
      projectedPoints,
      t,
      dispatch,
    ],
  );

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      // Right button pans the map, so always suppress the browser menu here.
      e.preventDefault();
      // A right-drag (pan) must not also fire a segment right-click.
      const wasDrag = dragMaxDistRef.current > 4;
      dragMaxDistRef.current = 0;
      if (wasDrag) return;
      if (!onOverlaySegmentRightClick || !overlaySegments || overlaySegments.length === 0) return;
      if (hoveredSegmentIndex === null) return;
      const seg = overlaySegments[hoveredSegmentIndex];
      if (!seg) return;
      onOverlaySegmentRightClick(seg);
    },
    [hoveredSegmentIndex, onOverlaySegmentRightClick, overlaySegments],
  );

  // Double-click a text element while drawing to edit its content.
  const handleDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      if (!drawEnabledRef.current || cursorModeRef.current !== "draw") return;
      // Only in the Select tool, so it can't collide with a tool that draws
      // on click (e.g. Text would also spawn a new label).
      if (drawToolRef.current !== "select") return;
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const world = unprojectScreen(e.clientX - rect.left, e.clientY - rect.top);
      const tol = 6 / pixelsPerBlockRef.current;
      const els = drawElementsRef.current;
      // Topmost element is drawn last, so search from the end.
      for (let i = els.length - 1; i >= 0; i--) {
        const el = els[i];
        if (el.kind !== "text") continue;
        if (drawLockedRef.current.has(el.id)) continue;
        if (hitTestDrawElement(el, world.x, world.z, tol)) {
          drawingPropsRef.current?.onEditText(el.id);
          return;
        }
      }
    },
    [unprojectScreen],
  );

  // ── Canvas-class assembly ────────────────────────────────────────────────
  const canvasClass = [
    "relative overflow-hidden",
    starfield ? "starfield" : "bg-black/90",
    bordered ? "rounded-md border" : "",
  ]
    .filter(Boolean)
    .join(" ");

  // ── Overlay-render transform ─────────────────────────────────────────────
  // overlayRender returns image-space JSX (e.g. OceansOverlayLayer's SVG
  // sized to imgNatural.w × imgNatural.h). We project the world origin to
  // its screen coordinate and apply the per-block scale; the result lines
  // up pixel-for-pixel with the tile draw above.
  const overlayTransform = useMemo<CSSProperties>(() => {
    const origin = projectWorld(WC_STATS.start_x, WC_STATS.start_z);
    const scale = (pixelsPerBlock * WC_STATS.width_blocks) / imgNatural.w;
    return {
      position: "absolute",
      left: 0,
      top: 0,
      transformOrigin: "0 0",
      transform: `translate3d(${origin.x}px, ${origin.y}px, 0) scale(${scale})`,
      width: imgNatural.w,
      height: imgNatural.h,
      // Pointer events stay enabled so individual children inside the
      // overlay (e.g. SVG layers that attach their own click handlers) can
      // still receive input. The wrapping container's drag handlers receive
      // events that bubble up from the overlay just like a normal child.
      willChange: "transform",
    };
  }, [projectWorld, pixelsPerBlock, imgNatural.w, imgNatural.h]);

  return (
    <div className="space-y-2 p-2">
      {legend && (
        <div className="flex items-center gap-2 p-2 text-xs text-muted-foreground border-b bg-muted/30">
          {legend}
        </div>
      )}
      <div className="flex items-center gap-1 flex-wrap">
        {toolbarStart}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={zoomOut}
          title={t("topsMap.zoomOut")}
        >
          <ZoomOut className="size-4" />
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={zoomIn}
          title={t("topsMap.zoomIn")}
        >
          <ZoomIn className="size-4" />
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={resetView}
          title={t("topsMap.resetView")}
        >
          <RotateCcw className="size-4" />
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={centerOnOrigin}
          title={
            centerTarget
              ? t("topsMap.centerOnCoordinate", { x: centerTarget.x, z: centerTarget.z })
              : t("topsMap.centerOnOrigin")
          }
        >
          <Crosshair className="size-4" />
        </Button>
        <span className="hidden sm:inline text-xs text-muted-foreground ml-2">
          {t("topsMap.scrollToZoomDragToPan")}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {showFullscreenControl && !isFullscreen && (
            <FullscreenCtaButton
              className="hidden sm:inline-flex"
              onClick={() => setIsFullscreen(true)}
            />
          )}
          <div
            className={`grid transition-[grid-template-columns,opacity] duration-300 ease-out ${
              showTLLegend
                ? "grid-cols-[1fr] opacity-100"
                : "grid-cols-[0fr] opacity-0 pointer-events-none"
            }`}
            aria-hidden={!showTLLegend}
            inert={!showTLLegend}
          >
            <div className="overflow-hidden min-w-0">
              <TLLegendButton
                showContributeColors={tlLegendShowContributeColors}
                showBoatFriendlyColor={tlLegendShowBoatFriendlyColor}
              />
            </div>
          </div>
        </div>
      </div>
      <div
        ref={containerRef}
        className={canvasClass}
        draggable={false}
        style={{
          height,
          cursor:
            cursorMode === "draw"
              ? "crosshair"
              : cursorMode === "pick"
                ? "crosshair"
                : dragging
                  ? "grabbing"
                  : hoveredSegmentIndex !== null
                    ? "pointer"
                    : "grab",
          touchAction: "none",
          userSelect: "none",
          WebkitUserSelect: "none",
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onContextMenu={handleContextMenu}
        // A native drag (of the overlay SVG/img children) would fire
        // pointercancel and abort the pan; suppress it so mouse drags pan
        // continuously.
        onDragStart={(e) => e.preventDefault()}
        aria-label={alt}
        role="img"
      >
        {showFullscreenControl && !isFullscreen && (
          // Mobile: a floating fullscreen button on the map itself, so it's
          // always reachable without hunting through the wrapped toolbar.
          <FullscreenCtaButton
            variant="floating"
            className="sm:hidden absolute top-2 right-2 z-20"
            onClick={() => setIsFullscreen(true)}
          />
        )}
        {(overlay || overlayRender) && (
          // Rendered BEFORE the canvas in DOM order so it stacks below the
          // tile layer — but above the container's background. WC tiles are
          // sparse PNGs (404 in unexplored cells), so the oceans / other
          // image-space overlays show through wherever no tile imagery
          // exists, exactly like on the original WebCartographer UI.
          <div style={overlayTransform}>
            {overlay}
            {overlayRender?.({ zoom: pixelsPerBlock, imgNatural, stats: WC_STATS })}
          </div>
        )}
        <canvas ref={canvasRef} className="absolute inset-0 pointer-events-none" />
        {(overlayAbove || overlayRenderAbove) && (
          // Rendered between the tile canvas and the overlay canvas so it
          // covers the painted tiles but stays beneath dynamic overlays
          // (TLs, landmarks, traders, route). Same image-space transform
          // as the below-canvas overlay.
          <div style={overlayTransform}>
            {overlayAbove}
            {overlayRenderAbove?.({ zoom: pixelsPerBlock, imgNatural, stats: WC_STATS })}
          </div>
        )}
        <canvas ref={overlayCanvasRef} className="absolute inset-0 pointer-events-none" />
        {viewportOverlay}
        <WebmapHoverDisplay
          hoverCoords={hoverCoords}
          centerWorldX={centerWorldX}
          centerWorldZ={centerWorldZ}
        />
        {hoveredPointTooltip && <PointTooltipCard tip={hoveredPointTooltip} />}
        {claimPopover && (
          <div
            className="absolute z-30 w-56 rounded-md border border-white/15 bg-slate-900/95 p-2 text-xs text-white shadow-xl"
            style={{
              left: Math.max(4, Math.min(claimPopover.left + 12, containerSize.w - 232)),
              top: Math.max(4, Math.min(claimPopover.top + 12, containerSize.h - 220)),
            }}
            // Keep the container from pointer-capturing the press, which would
            // otherwise swallow the picker buttons' click (so the mutation
            // never fires). Same guard the mobile fullscreen button uses.
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-1 flex items-center justify-between">
              <span className="font-semibold">{t("topsMap.claimMarkTitle")}</span>
              <button
                type="button"
                aria-label={t("topsMap.claimMarkClose")}
                className="px-1 text-white/60 hover:text-white"
                onClick={() => setClaimPopover(null)}
              >
                ×
              </button>
            </div>
            {claimTypes?.[claimPopover.claimId] && (
              <div className="mb-1.5 text-[10px] text-white/60">
                {t("topsMap.claimCurrentType")}:{" "}
                <span className="text-white/90">
                  {TRADER_TYPE_LABELS[claimTypes[claimPopover.claimId].trader_type]}
                </span>
              </div>
            )}
            {emptyClaims?.has(claimPopover.claimId) && (
              <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-medium text-red-300">
                <span
                  className="inline-block h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-black/40"
                  style={{ backgroundColor: CLAIM_EMPTY_COLOR }}
                />
                {t("topsMap.claimEmptyBadge")}
              </div>
            )}
            {canMarkClaims ? (
              <div className="grid grid-cols-1 gap-1">
                {TRADER_TYPES.map((tt) => (
                  <button
                    key={tt}
                    type="button"
                    disabled={claimMutation.isPending}
                    onClick={() =>
                      claimMutation.mutate({
                        claim_id: claimPopover.claimId,
                        trader_type: tt,
                        center: claimPopover.center,
                      })
                    }
                    className="flex items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/10 disabled:opacity-50"
                  >
                    <span
                      className="inline-block h-3 w-3 shrink-0 rounded-full ring-1 ring-black/40"
                      style={{ backgroundColor: traderColors[tt] }}
                    />
                    <span>{TRADER_TYPE_LABELS[tt]}</span>
                  </button>
                ))}
                <div className="my-1 h-px bg-white/10" />
                {emptyClaims?.has(claimPopover.claimId) ? (
                  <button
                    type="button"
                    disabled={emptyMutation.isPending}
                    onClick={() =>
                      emptyMutation.mutate({
                        claim_id: claimPopover.claimId,
                        empty: false,
                        center: claimPopover.center,
                      })
                    }
                    className="flex items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/10 disabled:opacity-50"
                  >
                    <span className="inline-block h-3 w-3 shrink-0 rounded-full ring-1 ring-black/40 bg-emerald-400" />
                    <span>{t("topsMap.claimEmptyUnmark")}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={emptyMutation.isPending}
                    onClick={() =>
                      emptyMutation.mutate({
                        claim_id: claimPopover.claimId,
                        empty: true,
                        center: claimPopover.center,
                      })
                    }
                    className="flex items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/10 disabled:opacity-50"
                  >
                    <span
                      className="inline-block h-3 w-3 shrink-0 rounded-full ring-1 ring-black/40"
                      style={{ backgroundColor: CLAIM_EMPTY_COLOR }}
                    />
                    <span>{t("topsMap.claimEmptyMark")}</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="text-[11px] text-amber-300">{t("topsMap.claimSignInHint")}</div>
            )}
            {(claimMutation.isError || emptyMutation.isError) && (
              <div className="mt-1 text-[11px] text-red-400">{t("topsMap.claimMarkError")}</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
