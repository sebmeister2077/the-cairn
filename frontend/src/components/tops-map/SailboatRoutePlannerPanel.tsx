import { useCallback, useState } from "react";
import {
  Crosshair,
  Loader2,
  MapPin,
  Sailboat,
  Trash2,
  ArrowLeftRight,
  X,
  Ship,
  Settings2,
  ChevronDown,
  Mountain,
  MapIcon,
  Info,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { useTranslation } from "@/lib/i18n";
import { cn } from "@/lib/helpers/utils";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { parseCoordsInput } from "./EndpointPicker";
import type { EndpointPick } from "@/store/slices/routePlanner";
import {
  clearSailboatRoute,
  setSailboatDebugTiles,
  setSailboatDigCost,
  setSailboatElevationDetail,
  setSailboatFrom,
  setSailboatLandPenalty,
  setSailboatMaxTiles,
  setSailboatMaxVisited,
  setSailboatOpen,
  setSailboatPathMode,
  setSailboatPickMode,
  setSailboatSearchDetail,
  setSailboatTlHopCost,
  setSailboatTo,
  setSailboatTunnelHeight,
  setSailboatTunnels,
  swapSailboatEndpoints,
  type SailboatElevationDetail,
  type SailboatPickMode,
  type SailboatSearchDetail,
} from "@/store/slices/sailboatRoute";
import { useSailboatRoute } from "@/hooks/useSailboatRoute";
import { DEFAULT_ELEVATION_OPTIONS } from "@/lib/sailboat/elevation-routing";
import type {
  SailboatPathEngine,
  SailboatRouteResult,
  SailboatTL,
  SailboatRouteFailure,
} from "@/lib/sailboat/sailboat-routing";

type TFn = ReturnType<typeof useTranslation>["t"];

/**
 * Non-linear land-penalty scale. Most routes only need a gentle nudge away
 * from terrain (×1.1–×2), so the low end gets fine 0.1 steps while the rarely
 * used high end jumps in bigger increments. Penalties above ×10 are so slow
 * they're not practical, so that's the cap. The slider indexes into this list,
 * which gives small values plenty of travel without a cramped linear scale.
 */
const LAND_PENALTY_STEPS = [
  1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2, 2.5, 3, 4, 5, 6, 8, 10,
] as const;

/** Non-linear digging-effort scale for the elevation planner (default 1). */
const DIG_COST_STEPS = [0.1, 0.2, 0.3, 0.5, 0.75, 1, 1.5, 2, 3, 5, 8, 12, 20] as const;

/** Snap an arbitrary value to the index of the nearest scale step. */
function nearestStepIndex(steps: ReadonlyArray<number>, value: number): number {
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < steps.length; i++) {
    const dist = Math.abs(steps[i] - value);
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  }
  return best;
}

function nearestLandPenaltyIndex(value: number): number {
  return nearestStepIndex(LAND_PENALTY_STEPS, value);
}

function failureMessage(route: SailboatRouteResult, t: TFn): string {
  const reason: SailboatRouteFailure | undefined = route.reason;
  if (route.engine === "elevation") {
    if (reason === "no_data_at_start")
      return t("sailboatPlanner.elevationFailure.no_data_at_start");
    if (reason === "no_data_at_dest") return t("sailboatPlanner.elevationFailure.no_data_at_dest");
  }
  switch (reason) {
    case "no_data_at_start":
      return t("sailboatPlanner.failure.no_data_at_start");
    case "no_data_at_dest":
      return t("sailboatPlanner.failure.no_data_at_dest");
    case "search_exhausted":
      return t("sailboatPlanner.failure.search_exhausted");
    case "unreachable":
    default:
      return t("sailboatPlanner.failure.unreachable");
  }
}

interface SailboatRoutePlannerPanelProps {
  /** WebCartographer host tiles are proxied from. */
  baseUrl: string;
  /** Tile extension served by the host. */
  ext: "png" | "webp";
  /** Boat-friendly TLs (both endpoints), derived from the overlay. */
  boatTLs: SailboatTL[];
}

function formatPoint(p: EndpointPick | null): string {
  if (!p) return "";
  if (p.label) return p.label;
  return `${Math.round(p.point.x)}, ${Math.round(p.point.z)}`;
}

/** Compact From/To row with "pick on map" + coordinate paste. Self-contained
 *  (the shared EndpointPicker is bound to the walking route-planner slice). */
function SailboatEndpointRow({ slot, label }: { slot: "from" | "to"; label: string }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const value = useAppSelector((s) =>
    slot === "from" ? s.sailboatRoute.from : s.sailboatRoute.to,
  );
  const pickMode = useAppSelector((s) => s.sailboatRoute.pickMode);
  const isPicking = pickMode === (slot as SailboatPickMode);
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const setSlot = useCallback(
    (next: EndpointPick | null) => {
      dispatch(slot === "from" ? setSailboatFrom(next) : setSailboatTo(next));
    },
    [dispatch, slot],
  );

  const applyPaste = useCallback(() => {
    const parsed = parseCoordsInput(text);
    if (!parsed) {
      setErr(t("sailboatPlanner.invalidCoords"));
      return;
    }
    setErr(null);
    setText("");
    setSlot({ point: parsed, source: "paste" });
  }, [text, setSlot, t]);

  return (
    <div className="space-y-1.5">
      <Label className="text-xs font-medium">{label}</Label>
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          variant={isPicking ? "default" : "secondary"}
          className="h-7 gap-1 px-2 text-xs"
          onClick={() =>
            dispatch(setSailboatPickMode(isPicking ? null : (slot as SailboatPickMode)))
          }
          aria-pressed={isPicking}
        >
          <Crosshair className="h-3 w-3" />
          {slot === "from" ? t("sailboatPlanner.pickFrom") : t("sailboatPlanner.pickTo")}
        </Button>
        {value && (
          <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            <MapPin className="h-3 w-3 shrink-0" />
            <span className="truncate font-mono">{formatPoint(value)}</span>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              className="h-5 w-5"
              onClick={() => setSlot(null)}
              aria-label={t("sailboatPlanner.clearPoint")}
            >
              <X className="h-3 w-3" />
            </Button>
          </span>
        )}
      </div>
      <div className="flex items-center gap-1.5">
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") applyPaste();
          }}
          placeholder="x, z"
          className="h-7 text-xs"
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="h-7 px-2 text-xs"
          onClick={applyPaste}
          disabled={!text.trim()}
        >
          {t("sailboatPlanner.set")}
        </Button>
      </div>
      {err && <p className="text-[11px] text-red-600">{err}</p>}
    </div>
  );
}

/** Two-card picker between the height-map and live-map engines, with a
 *  plain-language explanation of the selected one for newcomers. */
function PathModeSelector({ elevationAvailable }: { elevationAvailable: boolean | null }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const pathMode = useAppSelector((s) => s.sailboatRoute.pathMode);
  const isComputing = useAppSelector((s) => s.sailboatRoute.isComputing);
  const options: Array<{
    id: SailboatPathEngine;
    icon: typeof Mountain;
    title: string;
    tag: string;
  }> = [
    {
      id: "elevation",
      icon: Mountain,
      title: t("sailboatPlanner.mode_elevation"),
      tag: t("sailboatPlanner.mode_elevation_tag"),
    },
    {
      id: "map",
      icon: MapIcon,
      title: t("sailboatPlanner.mode_map"),
      tag: t("sailboatPlanner.mode_map_tag"),
    },
  ];
  return (
    <div className="space-y-1.5">
      <Label className="text-xs font-medium">{t("sailboatPlanner.modeLabel")}</Label>
      <div className="grid grid-cols-2 gap-1.5" role="radiogroup">
        {options.map((opt) => {
          const selected = pathMode === opt.id;
          const Icon = opt.icon;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={isComputing}
              onClick={() => dispatch(setSailboatPathMode(opt.id))}
              className={cn(
                "flex flex-col items-start gap-0.5 rounded-md border px-2.5 py-2 text-left transition-colors disabled:opacity-60",
                selected
                  ? "border-sky-500 bg-sky-50 ring-1 ring-sky-500 dark:bg-sky-950/40"
                  : "border-border hover:bg-muted/60",
              )}
            >
              <span className="flex items-center gap-1.5 text-xs font-medium">
                <Icon
                  className={cn("h-3.5 w-3.5", selected ? "text-sky-600" : "text-muted-foreground")}
                />
                {opt.title}
              </span>
              <span className="text-[10px] text-muted-foreground">{opt.tag}</span>
            </button>
          );
        })}
      </div>
      <p className="text-[11px] leading-snug text-muted-foreground">
        {pathMode === "elevation"
          ? t("sailboatPlanner.mode_elevation_desc")
          : t("sailboatPlanner.mode_map_desc")}
      </p>
      {pathMode === "elevation" && elevationAvailable === false && (
        <p className="flex items-start gap-1 text-[11px] text-amber-700 dark:text-amber-300">
          <Info className="mt-px h-3 w-3 shrink-0" />
          {t("sailboatPlanner.modeUnavailable")}
        </p>
      )}
    </div>
  );
}

/** One label/value row in the result card. */
function ResultRow({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <p className="flex items-center justify-between gap-2">
      <span className="text-muted-foreground">{label}</span>
      <span className={cn("font-mono tabular-nums", accent)}>{value}</span>
    </p>
  );
}

export function SailboatRoutePlannerPanel({
  baseUrl,
  ext,
  boatTLs,
}: SailboatRoutePlannerPanelProps) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const isOpen = useAppSelector((s) => s.sailboatRoute.isOpen);
  const from = useAppSelector((s) => s.sailboatRoute.from);
  const to = useAppSelector((s) => s.sailboatRoute.to);
  const route = useAppSelector((s) => s.sailboatRoute.route);
  const isComputing = useAppSelector((s) => s.sailboatRoute.isComputing);
  const progressVisited = useAppSelector((s) => s.sailboatRoute.progressVisited);
  const progressFraction = useAppSelector((s) => s.sailboatRoute.progressFraction);
  const error = useAppSelector((s) => s.sailboatRoute.error);
  const debugTiles = useAppSelector((s) => s.sailboatRoute.debugTiles);
  const landPenalty = useAppSelector((s) => s.sailboatRoute.landPenalty);
  const tlHopCost = useAppSelector((s) => s.sailboatRoute.tlHopCost);
  const maxTiles = useAppSelector((s) => s.sailboatRoute.maxTiles);
  const maxVisited = useAppSelector((s) => s.sailboatRoute.maxVisited);
  const searchDetail = useAppSelector((s) => s.sailboatRoute.searchDetail);
  const pathMode = useAppSelector((s) => s.sailboatRoute.pathMode);
  const progressPhase = useAppSelector((s) => s.sailboatRoute.progressPhase);
  const elevationDetail = useAppSelector((s) => s.sailboatRoute.elevationDetail);
  const digCost = useAppSelector((s) => s.sailboatRoute.digCost);
  const tunnels = useAppSelector((s) => s.sailboatRoute.tunnels);
  const tunnelHeight = useAppSelector((s) => s.sailboatRoute.tunnelHeight);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const { compute, cancel, elevationAvailable } = useSailboatRoute({ baseUrl, ext, boatTLs });

  if (!isOpen) return null;

  const canCompute = !!from && !!to && !isComputing;
  // Settings/progress follow the engine that will actually run.
  const elevationMode = pathMode === "elevation" && elevationAvailable !== false;
  const blocks = (n: number | undefined) =>
    t("sailboatPlanner.blocks", { count: Math.round(n ?? 0).toLocaleString() });

  return (
    <aside
      className="fixed right-3 top-3 bottom-3 z-40 flex w-[min(440px,calc(100vw-1.5rem))] flex-col gap-0 rounded-lg border bg-popover text-sm text-popover-foreground shadow-xl ring-1 ring-foreground/10"
      role="dialog"
      aria-label={t("sailboatPlanner.panelAriaLabel")}
    >
      <header className="flex items-start gap-2 border-b px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 text-base font-medium leading-none">
            <Sailboat className="h-4 w-4 text-sky-500" />
            {t("sailboatPlanner.title")}
            {/* <span className="inline-flex items-center rounded-full border border-amber-400/40 bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase leading-none tracking-wide text-amber-600 dark:text-amber-400">
              Beta
            </span> */}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">{t("sailboatPlanner.description")}</p>
        </div>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          onClick={() => dispatch(setSailboatOpen(false))}
          aria-label={t("sailboatPlanner.close")}
        >
          <X className="h-4 w-4" />
        </Button>
      </header>

      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
        <PathModeSelector elevationAvailable={elevationAvailable} />
        <SailboatEndpointRow slot="from" label={t("sailboatPlanner.from")} />
        <div className="flex items-center justify-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 gap-1 text-xs"
            onClick={() => dispatch(swapSailboatEndpoints())}
            disabled={!from && !to}
          >
            <ArrowLeftRight className="h-3 w-3" />
            {t("sailboatPlanner.swap")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 gap-1 text-xs text-red-600 hover:text-red-700"
            onClick={() => dispatch(clearSailboatRoute())}
            disabled={!from && !to && !route}
          >
            <Trash2 className="h-3 w-3" />
            {t("sailboatPlanner.clear")}
          </Button>
        </div>
        <SailboatEndpointRow slot="to" label={t("sailboatPlanner.to")} />

        <div className="pt-1">
          {isComputing ? (
            <Button type="button" variant="secondary" className="w-full gap-2" onClick={cancel}>
              <Loader2 className="h-4 w-4 animate-spin" />
              {t("sailboatPlanner.cancel")}
            </Button>
          ) : (
            <Button
              type="button"
              className="w-full gap-2 bg-sky-600 text-white hover:bg-sky-700"
              onClick={() => void compute()}
              disabled={!canCompute}
            >
              <Sailboat className="h-4 w-4" />
              {t("sailboatPlanner.findRoute")}
            </Button>
          )}
        </div>

        {!from && <p className="text-xs text-muted-foreground">{t("sailboatPlanner.noFrom")}</p>}
        {from && !to && (
          <p className="text-xs text-muted-foreground">{t("sailboatPlanner.noTo")}</p>
        )}

        {isComputing && (
          <div className="space-y-1">
            <div
              className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progressFraction * 100)}
            >
              <div
                className="h-full rounded-full bg-sky-500 transition-[width] duration-200 ease-out"
                style={{ width: `${Math.max(2, Math.round(progressFraction * 100))}%` }}
              />
            </div>
            <p className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>
                {progressPhase === "download"
                  ? t("sailboatPlanner.downloadingHeightMap")
                  : elevationMode
                    ? t("sailboatPlanner.computingTerrain")
                    : t("sailboatPlanner.computing")}
              </span>
              <span className="font-mono tabular-nums">
                {Math.round(progressFraction * 100)}% · {progressVisited.toLocaleString()}
              </span>
            </p>
          </div>
        )}

        {error && <p className="text-xs text-red-600">{error}</p>}

        {route && !isComputing && (
          <div
            className={cn(
              "space-y-1.5 rounded-md border p-3 text-xs",
              route.found
                ? "border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-900/50 dark:bg-sky-950/40 dark:text-sky-100"
                : "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-100",
            )}
          >
            {route.fallback && (
              <p className="flex items-start gap-1 text-[11px] text-amber-700 dark:text-amber-300">
                <Info className="mt-px h-3 w-3 shrink-0" />
                {t(`sailboatPlanner.fallback.${route.fallback}`)}
              </p>
            )}
            {route.found ? (
              <>
                <p className="flex items-center gap-1.5 font-medium">
                  <Ship className="h-3.5 w-3.5" />
                  {t("sailboatPlanner.resultFound")}
                </p>
                <ResultRow
                  label={t("sailboatPlanner.waterDistance")}
                  value={blocks(route.waterBlocks)}
                />
                {route.terrainBlocks > 0 && (
                  <ResultRow
                    label={
                      route.engine === "elevation"
                        ? t("sailboatPlanner.canalDistance")
                        : t("sailboatPlanner.terrainDistance")
                    }
                    value={blocks(route.terrainBlocks)}
                    accent="text-amber-700 dark:text-amber-300"
                  />
                )}
                {(route.tunnelBlocks ?? 0) > 0 && (
                  <ResultRow
                    label={t("sailboatPlanner.tunnelDistance")}
                    value={blocks(route.tunnelBlocks)}
                    accent="text-violet-700 dark:text-violet-300"
                  />
                )}
                {route.engine === "elevation" && (route.digVolume ?? 0) > 0 && (
                  <ResultRow
                    label={t("sailboatPlanner.digVolume")}
                    value={t("sailboatPlanner.digVolumeValue", {
                      count: Math.round(route.digVolume ?? 0).toLocaleString(),
                    })}
                  />
                )}
                {route.engine === "elevation" && route.terrainBlocks > 0 && (
                  <ResultRow
                    label={t("sailboatPlanner.maxCut")}
                    value={t("sailboatPlanner.maxCutValue", { value: route.maxCutHeight ?? 0 })}
                  />
                )}
                {route.tlHops > 0 && (
                  <ResultRow label={t("sailboatPlanner.tlHops")} value={String(route.tlHops)} />
                )}
                {route.engine === "elevation" && route.resolutionBlocks != null && (
                  <ResultRow
                    label={t("sailboatPlanner.resolution")}
                    value={t("sailboatPlanner.resolutionValue", {
                      value: Math.round(route.resolutionBlocks),
                    })}
                  />
                )}
                {route.engine === "elevation" ? (
                  <>
                    <p className="pt-0.5 text-[11px] text-muted-foreground">
                      {route.terrainBlocks > 0 || (route.tunnelBlocks ?? 0) > 0
                        ? t("sailboatPlanner.elevationNote")
                        : t("sailboatPlanner.resultAllWater")}
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="mt-1 h-7 w-full gap-1 text-xs"
                      onClick={() => {
                        dispatch(setSailboatPathMode("map"));
                        void compute("map");
                      }}
                    >
                      <MapIcon className="h-3 w-3" />
                      {t("sailboatPlanner.checkLiveMap")}
                    </Button>
                  </>
                ) : (
                  route.terrainBlocks > 0 && (
                    <p className="pt-0.5 text-[11px] text-muted-foreground">
                      {t("sailboatPlanner.terrainNote")}
                    </p>
                  )
                )}
              </>
            ) : (
              <p>{failureMessage(route, t)}</p>
            )}
          </div>
        )}

        {/* Cost-model + search-budget settings (collapsible, mirrors
                    the route planner). Sliders dispatch immediately; changing
                    any clears the stale route via the slice. */}
        <div className="flex items-center justify-between pt-1">
          <span className="text-xs text-muted-foreground">
            {elevationMode
              ? t("sailboatPlanner.settingsSummaryElevation", {
                  digCost,
                  tunnels: tunnels
                    ? t("sailboatPlanner.tunnelsOnShort", { value: tunnelHeight })
                    : t("sailboatPlanner.tunnelsOffShort"),
                })
              : t("sailboatPlanner.settingsSummary", {
                  landPenalty,
                  tlHopCost,
                })}
          </span>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 gap-1 px-2 text-xs"
            onClick={() => setSettingsOpen((v) => !v)}
            aria-expanded={settingsOpen}
          >
            <Settings2 className="h-3 w-3" /> {t("sailboatPlanner.settings")}
            <ChevronDown
              className={cn(
                "h-3 w-3 transition-transform duration-200",
                settingsOpen && "rotate-180",
              )}
            />
          </Button>
        </div>

        <div
          data-open={settingsOpen}
          className={cn(
            "grid transition-[grid-template-rows] duration-200 ease-out",
            settingsOpen ? "grid-rows-[1fr]" : "mt-0! grid-rows-[0fr]",
          )}
          aria-hidden={!settingsOpen}
          inert={!settingsOpen}
        >
          <div className="overflow-hidden">
            <div className="space-y-3 rounded-md border bg-muted/30 p-3">
              {elevationMode && (
                <>
                  <div className="space-y-1">
                    <Label className="text-xs">{t("sailboatPlanner.elevationDetail")}</Label>
                    <div className="grid grid-cols-3 gap-1">
                      {(["auto", "fine", "standard"] as SailboatElevationDetail[]).map((opt) => {
                        const labelKey = {
                          auto: "sailboatPlanner.detail_auto",
                          fine: "sailboatPlanner.detail_fine",
                          standard: "sailboatPlanner.detail_standard",
                        } as const;
                        return (
                          <Button
                            key={opt}
                            type="button"
                            size="sm"
                            variant={elevationDetail === opt ? "default" : "secondary"}
                            className="h-7 px-1 text-[11px]"
                            onClick={() => dispatch(setSailboatElevationDetail(opt))}
                            aria-pressed={elevationDetail === opt}
                          >
                            {t(labelKey[opt])}
                          </Button>
                        );
                      })}
                    </div>
                    <p className="text-[10px] text-muted-foreground">
                      {t("sailboatPlanner.elevationDetailHelp")}
                    </p>
                  </div>
                  <div className="space-y-1">
                    <Label className="flex items-center justify-between text-xs">
                      <span>{t("sailboatPlanner.digCost")}</span>
                      <span className="font-mono text-muted-foreground">
                        {t("sailboatPlanner.digCostValue", { value: digCost })}
                      </span>
                    </Label>
                    <Slider
                      min={0}
                      max={DIG_COST_STEPS.length - 1}
                      step={1}
                      value={nearestStepIndex(DIG_COST_STEPS, digCost)}
                      snapMarkers={[
                        {
                          value: nearestStepIndex(
                            DIG_COST_STEPS,
                            DEFAULT_ELEVATION_OPTIONS.digCost,
                          ),
                        },
                      ]}
                      onValueChange={(i) => dispatch(setSailboatDigCost(DIG_COST_STEPS[i]))}
                    />
                    <p className="text-[10px] text-muted-foreground">
                      {t("sailboatPlanner.digCostHelp")}
                    </p>
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <Label htmlFor="sailboat-tunnels" className="text-xs">
                        {t("sailboatPlanner.tunnels")}
                      </Label>
                      <Switch
                        id="sailboat-tunnels"
                        checked={tunnels}
                        onCheckedChange={(v) => dispatch(setSailboatTunnels(v))}
                      />
                    </div>
                    <p className="text-[10px] text-muted-foreground">
                      {t("sailboatPlanner.tunnelsHelp")}
                    </p>
                  </div>
                  {tunnels && (
                    <div className="space-y-1">
                      <Label className="flex items-center justify-between text-xs">
                        <span>{t("sailboatPlanner.tunnelHeight")}</span>
                        <span className="font-mono text-muted-foreground">
                          {t("sailboatPlanner.tunnelHeightValue", { value: tunnelHeight })}
                        </span>
                      </Label>
                      <Slider
                        min={3}
                        max={60}
                        step={1}
                        value={tunnelHeight}
                        onValueChange={(v) => dispatch(setSailboatTunnelHeight(v))}
                      />
                      <p className="text-[10px] text-muted-foreground">
                        {t("sailboatPlanner.tunnelHeightHelp")}
                      </p>
                    </div>
                  )}
                </>
              )}
              {!elevationMode && (
                <>
                  <div className="space-y-1">
                    <Label className="text-xs">{t("sailboatPlanner.searchDetail")}</Label>
                    <div className="grid grid-cols-4 gap-1">
                      {(["auto", "high", "medium", "low"] as SailboatSearchDetail[]).map((opt) => {
                        const labelKey = {
                          auto: "sailboatPlanner.detail_auto",
                          high: "sailboatPlanner.detail_high",
                          medium: "sailboatPlanner.detail_medium",
                          low: "sailboatPlanner.detail_low",
                        } as const;
                        return (
                          <Button
                            key={opt}
                            type="button"
                            size="sm"
                            variant={searchDetail === opt ? "default" : "secondary"}
                            className="h-7 px-1 text-[11px]"
                            onClick={() => dispatch(setSailboatSearchDetail(opt))}
                            aria-pressed={searchDetail === opt}
                          >
                            {t(labelKey[opt])}
                          </Button>
                        );
                      })}
                    </div>
                    <p className="text-[10px] text-muted-foreground">
                      {t("sailboatPlanner.searchDetailHelp")}
                    </p>
                  </div>
                  <div className="space-y-1">
                    <Label className="flex items-center justify-between text-xs">
                      <span>{t("sailboatPlanner.landPenalty")}</span>
                      <span className="font-mono text-muted-foreground">
                        {t("sailboatPlanner.landPenaltyValue", {
                          value: landPenalty,
                        })}
                      </span>
                    </Label>
                    <Slider
                      min={0}
                      max={LAND_PENALTY_STEPS.length - 1}
                      step={1}
                      value={nearestLandPenaltyIndex(landPenalty)}
                      snapMarkers={[1.5, 2, 5].map((v) => ({
                        value: nearestLandPenaltyIndex(v),
                      }))}
                      onValueChange={(i) => dispatch(setSailboatLandPenalty(LAND_PENALTY_STEPS[i]))}
                    />
                    <p className="text-[10px] text-muted-foreground">
                      {t("sailboatPlanner.landPenaltyHelp")}
                    </p>
                  </div>
                </>
              )}
              <div className="space-y-1">
                <Label className="flex items-center justify-between text-xs">
                  <span>{t("sailboatPlanner.tlHopCost")}</span>
                  <span className="font-mono text-muted-foreground">
                    {t("sailboatPlanner.tlHopCostValue", {
                      value: tlHopCost,
                    })}
                  </span>
                </Label>
                <Slider
                  min={0}
                  max={100}
                  step={5}
                  value={tlHopCost}
                  onValueChange={(v) => dispatch(setSailboatTlHopCost(v))}
                />
                <p className="text-[10px] text-muted-foreground">
                  {t("sailboatPlanner.tlHopCostHelp")}
                </p>
              </div>
              {!elevationMode && (
                <>
                  <div className="space-y-1">
                    <Label className="flex items-center justify-between text-xs">
                      <span>{t("sailboatPlanner.maxTiles")}</span>
                      <span className="font-mono text-muted-foreground">
                        {t("sailboatPlanner.maxTilesValue", {
                          value: maxTiles,
                        })}
                      </span>
                    </Label>
                    <Slider
                      min={50}
                      max={2000}
                      step={50}
                      value={maxTiles}
                      onValueChange={(v) => dispatch(setSailboatMaxTiles(v))}
                    />
                    <p className="text-[10px] text-muted-foreground">
                      {t("sailboatPlanner.maxTilesHelp")}
                    </p>
                  </div>
                  <div className="space-y-1">
                    <Label className="flex items-center justify-between text-xs">
                      <span>{t("sailboatPlanner.maxVisited")}</span>
                      <span className="font-mono text-muted-foreground">
                        {t("sailboatPlanner.maxVisitedValue", {
                          value: (maxVisited / 1_000_000).toFixed(1),
                        })}
                      </span>
                    </Label>
                    <Slider
                      min={500_000}
                      max={30_000_000}
                      step={500_000}
                      value={maxVisited}
                      onValueChange={(v) => dispatch(setSailboatMaxVisited(v))}
                    />
                    <p className="text-[10px] text-muted-foreground">
                      {t("sailboatPlanner.maxVisitedHelp")}
                    </p>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {!elevationMode && (
          <div className="mt-1 space-y-1.5 rounded-md border border-dashed border-muted-foreground/30 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="sailboat-debug-tiles" className="text-xs font-medium">
                {t("sailboatPlanner.debugTiles")}
              </Label>
              <Switch
                id="sailboat-debug-tiles"
                checked={debugTiles}
                onCheckedChange={(v) => dispatch(setSailboatDebugTiles(v))}
              />
            </div>
            <p className="text-[11px] text-muted-foreground">
              {t("sailboatPlanner.debugTilesHint")}
            </p>
          </div>
        )}
      </div>
    </aside>
  );
}
