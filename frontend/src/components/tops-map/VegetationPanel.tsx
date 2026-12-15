import { useCallback, useMemo } from "react";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import {
  clearVegetationWoods as clearVegetationWoodsAction,
  setVegetationEnabled as setVegetationEnabledAction,
  setVegetationFilterEnabled as setVegetationFilterEnabledAction,
  setVegetationMode as setVegetationModeAction,
  setVegetationOpacity as setVegetationOpacityAction,
  setVegetationRange as setVegetationRangeAction,
  toggleVegetationWood as toggleVegetationWoodAction,
} from "@/store/slices/mapView";
import { getVegetationLegend } from "@/lib/vegetation/loader";
import { FULL_FOREST_TREES, VEGETATION_OPEN_LAND_RGB, type VegetationMode } from "@/lib/vegetation/types";
import { useTranslation } from "@/lib/i18n";
import { cn } from "@/lib/helpers/utils";
import { WorldDataIcon } from "./WorldDataIcon";
import { useVegetationLabels } from "./vegetationLabels";

interface VegetationPanelProps {
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
}

const PRESETS = [
  { id: "open", min: 0, max: 5 },
  { id: "sparse", min: 5, max: 25 },
  { id: "woodland", min: 20, max: 70 },
  { id: "dense", min: 70, max: 100 },
] as const;

/** Woods rarer than this share of all trees are left out of the legend. */
const MIN_LEGEND_SHARE = 0.001;

function DensityLegend() {
  const { t } = useTranslation();
  const ramp = getVegetationLegend().densityRamp;
  const maxT = ramp[ramp.length - 1].treesPerChunk;
  const pct = (v: number) => ((v / maxT) * 100).toFixed(2);
  const stops = ramp.map((s) => `${s.color}${Math.round(s.alpha).toString(16).padStart(2, "0")} ${pct(s.treesPerChunk)}%`).join(", ");
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[10px] text-muted-foreground">{t("topsMap.vegetationDensityLegend")}</span>
      <div className="h-2 w-full rounded-sm border" style={{ background: `linear-gradient(to right, ${stops})` }} aria-hidden />
      <div className="relative h-3 text-[10px] text-muted-foreground tabular-nums">
        {[0, 5, 10, FULL_FOREST_TREES, maxT].map((v, i, all) => (
          <span
            key={v}
            className="absolute"
            style={{
              left: `${pct(v)}%`,
              transform: i === 0 ? undefined : i === all.length - 1 ? "translateX(-100%)" : "translateX(-50%)",
            }}
          >
            {v}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Toggle, wood/density mode, forestation filter, wood legend + multi-select
 *  and opacity for the forest (vegetation) overlay. */
export function VegetationPanel({ status, error }: VegetationPanelProps) {
  const { t } = useTranslation();
  const labels = useVegetationLabels();
  const dispatch = useAppDispatch();

  const enabled = useAppSelector((s) => s.mapView.vegetationEnabled);
  const mode = useAppSelector((s) => s.mapView.vegetationMode);
  const filterEnabled = useAppSelector((s) => s.mapView.vegetationFilterEnabled);
  const min = useAppSelector((s) => s.mapView.vegetationMin);
  const max = useAppSelector((s) => s.mapView.vegetationMax);
  const woods = useAppSelector((s) => s.mapView.vegetationWoods);
  const opacity = useAppSelector((s) => s.mapView.vegetationOpacity);

  const setEnabled = useCallback((next: boolean) => dispatch(setVegetationEnabledAction(next)), [dispatch]);
  const setMode = useCallback((next: VegetationMode) => dispatch(setVegetationModeAction(next)), [dispatch]);
  const setFilterEnabled = useCallback(
    (next: boolean) => dispatch(setVegetationFilterEnabledAction(next)),
    [dispatch],
  );
  const setRange = useCallback(
    (lo: number, hi: number) => dispatch(setVegetationRangeAction({ min: lo, max: hi })),
    [dispatch],
  );
  const toggleWood = useCallback((code: string) => dispatch(toggleVegetationWoodAction(code)), [dispatch]);
  const clearWoods = useCallback(() => dispatch(clearVegetationWoodsAction()), [dispatch]);
  const setOpacity = useCallback((next: number) => dispatch(setVegetationOpacityAction(next)), [dispatch]);

  const legendWoods = useMemo(
    () =>
      getVegetationLegend()
        .woods.filter((w) => w.share >= MIN_LEGEND_SHARE)
        .sort((a, b) => b.share - a.share),
    [],
  );
  const selected = new Set(woods);
  const woodsActive = filterEnabled && woods.length > 0;

  return (
    <div className="flex flex-col rounded-md border bg-background/95 px-3 py-2 text-sm shadow-md backdrop-blur">
      <div
        className="cursor-pointer flex items-center gap-2"
        onClick={() => setEnabled(!enabled)}
        title={t("topsMap.vegetationTooltip")}
      >
        <Switch checked={enabled} aria-label={t("topsMap.vegetation")} />
        <WorldDataIcon layer="vegetation" />
        <Label className="cursor-pointer">{t("topsMap.vegetation")}</Label>
        {status === "loading" && enabled && <span className="text-xs text-muted-foreground ml-1">…</span>}
        {status === "error" && error && (
          <span className="text-xs text-red-500 ml-1 truncate" title={error}>
            {error}
          </span>
        )}
      </div>

      <div
        className="grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none"
        style={{ gridTemplateRows: enabled ? "1fr" : "0fr" }}
        aria-hidden={!enabled}
        inert={!enabled}
      >
        <div className="overflow-hidden min-h-0">
          <div className="flex flex-col gap-2 pt-2">
            <div className="flex rounded-md border p-0.5">
              {(["wood", "density"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={cn(
                    "flex-1 cursor-pointer rounded px-2 py-1 text-xs transition-colors",
                    mode === m ? "bg-foreground text-background" : "hover:bg-muted",
                  )}
                >
                  {m === "wood" ? t("topsMap.vegetationModeWood") : t("topsMap.vegetationModeDensity")}
                </button>
              ))}
            </div>

            {mode === "density" && <DensityLegend />}

            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap gap-1">
                {legendWoods.map((w) => {
                  const active = selected.has(w.code);
                  return (
                    <button
                      key={w.code}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleWood(w.code)}
                      title={`${labels.wood(w.code)} · ${(w.share * 100).toFixed(1)}%`}
                      className={cn(
                        "cursor-pointer rounded-full border px-2 py-0.5 text-[11px] transition-colors",
                        active ? "bg-foreground text-background" : "hover:bg-muted",
                        woodsActive && !active && "opacity-50",
                      )}
                      style={{ borderColor: w.color }}
                    >
                      <span
                        aria-hidden
                        className="mr-1 inline-block size-2 rounded-full align-middle"
                        style={{ backgroundColor: w.color }}
                      />
                      {labels.wood(w.code)}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                <span>
                  {woodsActive
                    ? t("topsMap.vegetationWoodsActive", { count: woods.length })
                    : t("topsMap.vegetationWoodsHint")}
                </span>
                {woods.length > 0 && (
                  <button type="button" onClick={clearWoods} className="cursor-pointer underline">
                    {t("topsMap.vegetationWoodsAll")}
                  </button>
                )}
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs">
              <Switch
                size="sm"
                checked={filterEnabled}
                onCheckedChange={setFilterEnabled}
                disabled={!enabled}
              />
              {t("topsMap.vegetationFilter")}
            </label>

            {filterEnabled && (
              <>
                <div className="flex flex-wrap gap-1">
                  {PRESETS.map((p) => {
                    const active = min === p.min && max === p.max;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setRange(p.min, p.max)}
                        className={cn(
                          "cursor-pointer rounded border px-2 py-0.5 text-[11px] transition-colors",
                          active ? "bg-foreground text-background" : "hover:bg-muted",
                        )}
                        title={`${p.min}–${p.max}%`}
                      >
                        {t(`topsMap.vegetationPresets.${p.id}`)}
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] text-muted-foreground w-12 shrink-0">
                    {t("topsMap.vegetationFilterMin")}
                  </span>
                  <Slider
                    value={min}
                    min={0}
                    max={100}
                    step={1}
                    onValueChange={(v) => setRange(Math.min(v, max), max)}
                    aria-label={t("topsMap.vegetationFilterMin")}
                    className="flex-1"
                    disabled={!enabled}
                  />
                  <span className="text-[10px] text-muted-foreground tabular-nums w-8 text-right">{min}%</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] text-muted-foreground w-12 shrink-0">
                    {t("topsMap.vegetationFilterMax")}
                  </span>
                  <Slider
                    value={max}
                    min={0}
                    max={100}
                    step={1}
                    onValueChange={(v) => setRange(min, Math.max(v, min))}
                    aria-label={t("topsMap.vegetationFilterMax")}
                    className="flex-1"
                    disabled={!enabled}
                  />
                  <span className="text-[10px] text-muted-foreground tabular-nums w-8 text-right">{max}%</span>
                </div>
                {min === 0 && (
                  <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                    <span
                      aria-hidden
                      className="inline-block size-2 rounded-sm"
                      style={{ backgroundColor: `rgb(${VEGETATION_OPEN_LAND_RGB.join(",")})` }}
                    />
                    {t("topsMap.vegetationOpenLand")}
                  </div>
                )}
              </>
            )}

            <div className="flex items-center gap-2">
              <span className="text-[10px] text-muted-foreground w-12 shrink-0">{t("topsMap.vegetationOpacity")}</span>
              <Slider
                value={Math.round(opacity * 100)}
                min={0}
                max={100}
                step={5}
                onValueChange={(v) => setOpacity(v / 100)}
                aria-label={t("topsMap.vegetationOpacity")}
                className="flex-1"
                disabled={!enabled}
              />
              <span className="text-[10px] text-muted-foreground tabular-nums w-8 text-right">
                {Math.round(opacity * 100)}%
              </span>
            </div>

            <p className="text-[11px] text-muted-foreground leading-snug">
              {t("topsMap.vegetationNote", { full: FULL_FOREST_TREES })}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
