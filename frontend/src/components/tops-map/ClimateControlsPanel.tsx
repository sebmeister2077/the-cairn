import { useCallback, useMemo } from "react";
import { AlertTriangle, Sprout } from "lucide-react";
import { WorldDataIcon } from "./WorldDataIcon";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import {
  setClimateSubToggle as setClimateSubToggleAction,
  setClimateTempVariant as setClimateTempVariantAction,
  setClimateThresholdMode as setClimateThresholdModeAction,
  toggleClimateCropId as toggleClimateCropIdAction,
  clearClimateCropIds as clearClimateCropIdsAction,
  setClimateCustomRange as setClimateCustomRangeAction,
  setClimateAltitudeY as setClimateAltitudeYAction,
  setClimateOpacity as setClimateOpacityAction,
} from "@/store/slices/mapView";
import {
  CROPS,
  type ClimateLayerMeta,
  type ClimateSubToggle,
  type ClimateTempVariant,
  type ClimateThresholdMode,
  type CropId,
  type CropTolerance,
} from "@/lib/climate/types";
import { useTranslation, type PathOf, type TranslationSchema } from "@/lib/i18n";
import { CLIMATE_SEA_LEVEL } from "@/lib/climate/altitude";
import { EXTREME_OFFSET_RANGE_C } from "@/lib/climate/extremes";
import { cn } from "@/lib/helpers/utils";

interface ClimateControlsPanelProps {
  /** Per-layer metadata (anchors + stats) for the active layer.
   *  `null` while the overlay is disabled or still loading. */
  layerMeta: ClimateLayerMeta | null;
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
}

function cropLabel(id: CropId, t: (k: never) => string): string {
  // Local switch keeps the i18n path literals visible to the type system —
  // `t()` is a strict generic that won't accept a `string` variable.
  // The cast on `t` lets each branch pass its own literal key safely.
  const tt = t as (k: string) => string;
  switch (id) {
    case "amaranth":
      return tt("topsMap.climateCropAmaranth");
    case "bellpepper":
      return tt("topsMap.climateCropBellPepper");
    case "cabbage":
      return tt("topsMap.climateCropCabbage");
    case "carrot":
      return tt("topsMap.climateCropCarrot");
    case "cassava":
      return tt("topsMap.climateCropCassava");
    case "flax":
      return tt("topsMap.climateCropFlax");
    case "onion":
      return tt("topsMap.climateCropOnion");
    case "parsnip":
      return tt("topsMap.climateCropParsnip");
    case "peanut":
      return tt("topsMap.climateCropPeanut");
    case "pineapple":
      return tt("topsMap.climateCropPineapple");
    case "pumpkin":
      return tt("topsMap.climateCropPumpkin");
    case "rice":
      return tt("topsMap.climateCropRice");
    case "rye":
      return tt("topsMap.climateCropRye");
    case "soybean":
      return tt("topsMap.climateCropSoybean");
    case "spelt":
      return tt("topsMap.climateCropSpelt");
    case "sunflower":
      return tt("topsMap.climateCropSunflower");
    case "turnip":
      return tt("topsMap.climateCropTurnip");
    default:
      return "";
  }
}

function formatTempRange(crop: CropTolerance): string {
  const fmt = (n: number) => `${n > 0 ? "+" : ""}${n}\u00B0C`;
  return `${fmt(crop.minTempC)} \u2026 ${fmt(crop.maxTempC)}`;
}

function GradientLegend({ meta }: { meta: ClimateLayerMeta }) {
  // Build a CSS gradient that matches the per-layer color anchors. Anchors
  // span the layer's full conceptual range (e.g. -50..60 °C) — we squeeze
  // them into the visible swatch by linearly mapping anchor values to 0..100%.
  const anchors = meta.colorAnchors;
  if (anchors.length === 0) return null;
  const lo = anchors[0].value;
  const hi = anchors[anchors.length - 1].value;
  const span = hi - lo;
  const stops = anchors
    .map((a) => {
      const pct = span > 0 ? ((a.value - lo) / span) * 100 : 0;
      return `${a.hex} ${pct.toFixed(2)}%`;
    })
    .join(", ");
  const { stats } = meta;
  return (
    <div className="flex flex-col gap-1">
      <div
        className="h-2 w-full rounded-sm border"
        style={{ background: `linear-gradient(to right, ${stops})` }}
        aria-hidden
      />
      <div className="flex justify-between text-[10px] text-muted-foreground tabular-nums">
        <span>{stats.min.toFixed(1)}</span>
        <span>{stats.avg.toFixed(1)}</span>
        <span>{stats.max.toFixed(1)}</span>
      </div>
    </div>
  );
}

function NumberField({
  value,
  onChange,
  placeholder,
  ariaLabel,
}: {
  value: number | null;
  onChange: (next: number | null) => void;
  placeholder?: string;
  ariaLabel: string;
}) {
  return (
    <input
      type="number"
      step="0.5"
      value={value ?? ""}
      placeholder={placeholder}
      onChange={(e) => {
        const raw = e.target.value;
        if (raw === "") {
          onChange(null);
          return;
        }
        const n = parseFloat(raw);
        onChange(Number.isFinite(n) ? n : null);
      }}
      aria-label={ariaLabel}
      className="w-20 rounded border bg-background px-2 py-0.5 text-xs tabular-nums focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    />
  );
}

const TEMP_MODE_VARIANTS = [
  { value: "tempavg", key: "topsMap.climateTempAvg" },
  { value: "tempmin", key: "topsMap.climateTempMin" },
  { value: "tempmax", key: "topsMap.climateTempMax" },
  { value: "tempcrop", key: "topsMap.climateCrop" },
] satisfies { value: ClimateTempVariant; key: PathOf<TranslationSchema> }[];

function tempHint(variant: ClimateTempVariant, t: ReturnType<typeof useTranslation>["t"]): string {
  switch (variant) {
    case "tempavg":
      return t("topsMap.climateHintTempAvg");
    case "tempmin":
      return t("topsMap.climateHintTempMin", {
        min: EXTREME_OFFSET_RANGE_C.min,
        max: EXTREME_OFFSET_RANGE_C.max,
      });
    case "tempmax":
      return t("topsMap.climateHintTempMax", {
        min: EXTREME_OFFSET_RANGE_C.min,
        max: EXTREME_OFFSET_RANGE_C.max,
      });
    case "tempcrop":
      return t("topsMap.climateHintTempCrop");
  }
}

export function ClimateControlsPanel({ layerMeta, status, error }: ClimateControlsPanelProps) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();

  const subToggle = useAppSelector((s) => s.mapView.climateSubToggle);
  const tempVariant = useAppSelector((s) => s.mapView.climateTempVariant);
  const thresholdMode = useAppSelector((s) => s.mapView.climateThresholdMode);
  const cropIds = useAppSelector((s) => s.mapView.climateCropIds);
  const customMin = useAppSelector((s) => s.mapView.climateCustomMin);
  const customMax = useAppSelector((s) => s.mapView.climateCustomMax);
  const altitudeY = useAppSelector((s) => s.mapView.climateAltitudeY);
  const opacity = useAppSelector((s) => s.mapView.climateOpacity);

  const setSubToggle = useCallback(
    (next: ClimateSubToggle) => dispatch(setClimateSubToggleAction(next)),
    [dispatch],
  );
  const setTempVariant = useCallback(
    (next: ClimateTempVariant) => dispatch(setClimateTempVariantAction(next)),
    [dispatch],
  );
  const setThresholdMode = useCallback(
    (next: ClimateThresholdMode) => dispatch(setClimateThresholdModeAction(next)),
    [dispatch],
  );
  const toggleCropId = useCallback(
    (id: CropId) => dispatch(toggleClimateCropIdAction(id)),
    [dispatch],
  );
  const clearCropIds = useCallback(() => dispatch(clearClimateCropIdsAction()), [dispatch]);
  const setCustomRange = useCallback(
    (min: number | null, max: number | null) => dispatch(setClimateCustomRangeAction({ min, max })),
    [dispatch],
  );
  const setAltitudeY = useCallback(
    (next: number) => dispatch(setClimateAltitudeYAction(next)),
    [dispatch],
  );
  const setOpacity = useCallback(
    (next: number) => dispatch(setClimateOpacityAction(next)),
    [dispatch],
  );

  const enabled = subToggle !== "off";

  // Master switch: toggling on defaults to Temperature (most useful for
  // the crop-friendly chips). Toggling off resets to "off".
  const onMasterToggle = useCallback(
    (next: boolean) => {
      setSubToggle(next ? "temperature" : "off");
    },
    [setSubToggle],
  );

  const isTempMode = subToggle === "temperature";
  const cropActive = thresholdMode === "crop" && cropIds.length > 0;
  const customActive = thresholdMode === "custom" && (customMin != null || customMax != null);

  const toggleCrop = useCallback(
    (id: CropId) => {
      toggleCropId(id);
    },
    [toggleCropId],
  );

  // CROPS is already alphabetical by id; keep it as-is for stable ordering.
  const sortedCrops = useMemo(() => CROPS, []);

  return (
    <div className="flex flex-col rounded-md border bg-background/95 px-3 py-2 text-sm shadow-md backdrop-blur">
      {/* Master row */}
      <div
        className="cursor-pointer flex items-center gap-2"
        onClick={() => onMasterToggle(!enabled)}
      >
        <Switch checked={enabled} aria-label={t("topsMap.climate")} />
        <WorldDataIcon layer="climate" />
        <Label className="cursor-pointer">{t("topsMap.climate")}</Label>
        {/* {enabled && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Badge
                  variant="outline"
                  onClick={(ev) => ev.stopPropagation()}
                  className="gap-1 border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300 cursor-help"
                >
                  <AlertTriangle className="size-3" />
                  {t("topsMap.climateUnverified")}
                </Badge>
              }
            />
            <TooltipContent>{t("topsMap.climateUnverifiedTooltip")}</TooltipContent>
          </Tooltip>
        )} */}
        {status === "loading" && enabled && (
          <span className="text-xs text-muted-foreground ml-1">…</span>
        )}
        {status === "error" && error && (
          <span className="text-xs text-red-500 ml-1 truncate" title={error}>
            {error}
          </span>
        )}
      </div>

      {/* Sub-toggle radio */}
      <div
        className="grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none"
        style={{ gridTemplateRows: enabled ? "1fr" : "0fr" }}
        aria-hidden={!enabled}
        inert={!enabled}
      >
        <div className="overflow-hidden min-h-0">
          <div className="flex flex-col gap-2 pt-2">
            <div
              className="flex flex-wrap gap-1"
              role="radiogroup"
              aria-label={t("topsMap.climate")}
            >
              {(["geoactivity", "rainfall", "temperature"] as ClimateSubToggle[]).map((id) => {
                const active = subToggle === id;
                const labelKey =
                  id === "geoactivity"
                    ? "topsMap.climateGeoActivity"
                    : id === "rainfall"
                      ? "topsMap.climateRainfall"
                      : "topsMap.climateTemperature";
                return (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    tabIndex={enabled ? 0 : -1}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSubToggle(id);
                    }}
                    className={cn(
                      "select-none rounded-full border px-2 py-0.5 text-xs cursor-pointer transition-colors duration-150",
                      active ? "bg-foreground text-background" : "bg-background hover:bg-muted",
                    )}
                  >
                    {t(labelKey)}
                  </button>
                );
              })}
            </div>

            {/* Temperature-specific controls */}
            {isTempMode && (
              <div className="flex flex-col gap-2">
                {(tempVariant === "tempcrop" && cropActive) || customActive ? (
                  <p className="flex items-start gap-1.5 rounded-md border border-emerald-600/30 bg-emerald-600/10 px-2 py-1 text-[11px] leading-snug text-emerald-800 dark:text-emerald-300">
                    <Sprout className="mt-0.5 size-3 shrink-0" />
                    <span>
                      {customActive
                        ? t("topsMap.climateCustomActive")
                        : t("topsMap.climateCropYearRound")}
                    </span>
                  </p>
                ) : (
                  <p className="text-[11px] text-muted-foreground leading-snug">
                    {tempHint(tempVariant, t)}
                  </p>
                )}
                {/* Variant radio */}
                <div
                  className="flex flex-wrap gap-1"
                  role="radiogroup"
                  aria-label={t("topsMap.climateTemperatureVariant")}
                >
                  {TEMP_MODE_VARIANTS.map((v) => {
                    const active = tempVariant === v.value;
                    const labelKey = v.key;
                    return (
                      <button
                        key={v.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          // Crop and custom masks are variant-independent
                          // (they always check tempmin + tempmax internally),
                          // so changing which gradient is shown as the legend
                          // does NOT change what the mask means.
                          setTempVariant(v.value);
                        }}
                        className={cn(
                          "select-none rounded border px-2 py-0.5 text-[11px] cursor-pointer transition-colors duration-150",
                          active ? "bg-foreground text-background" : "bg-background hover:bg-muted",
                        )}
                      >
                        {t(labelKey)}
                      </button>
                    );
                  })}
                </div>

                {/* Crop chips */}
                {tempVariant === "tempcrop" && (
                  <div className="flex flex-col gap-1">
                    <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                      {t("topsMap.climateCropTitle")}
                    </span>
                    <div className="flex flex-wrap gap-1 max-h-32 overflow-y-auto pr-1">
                      {sortedCrops.map((crop) => {
                        const active = cropIds.includes(crop.id);
                        const isLinen = crop.kind === "linen";
                        const label = cropLabel(crop.id, t as never);
                        const tooltip = `${label} \u2014 ${formatTempRange(crop)}${
                          isLinen
                            ? ` (${(t as (k: string) => string)("topsMap.climateCropLinenTag")})`
                            : ""
                        }`;
                        return (
                          <button
                            key={crop.id}
                            type="button"
                            aria-pressed={active}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              toggleCrop(crop.id);
                            }}
                            title={tooltip}
                            className={cn(
                              "select-none rounded-full border px-2 py-0.5 text-xs cursor-pointer transition-colors duration-150",
                              active && isLinen
                                ? "bg-sky-600 text-white border-sky-700 hover:bg-sky-700"
                                : active
                                  ? "bg-emerald-600 text-white border-emerald-700 hover:bg-emerald-700"
                                  : "bg-background hover:bg-muted",
                              isLinen && !active && "italic",
                            )}
                          >
                            {label}
                            {isLinen && (
                              <span className="ml-1 text-[9px] opacity-70 align-middle">
                                {t("topsMap.climateCropLinenTag")}
                              </span>
                            )}
                          </button>
                        );
                      })}
                      {cropActive && (
                        <button
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            clearCropIds();
                          }}
                          className="select-none rounded-full border px-2 py-0.5 text-xs cursor-pointer text-muted-foreground hover:bg-muted"
                        >
                          {t("topsMap.climateClearPreset")}
                        </button>
                      )}
                    </div>
                    {cropActive && (
                      <span className="text-[10px] text-muted-foreground tabular-nums">
                        {cropIds
                          .map((id) => sortedCrops.find((c) => c.id === id))
                          .filter((c): c is CropTolerance => c != null)
                          .map((c) => `${cropLabel(c.id, t as never)}: ${formatTempRange(c)}`)
                          .join("  \u2022  ")}
                      </span>
                    )}
                  </div>
                )}

                {/* Custom range */}
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                      {t("topsMap.climateCustomRange")}
                    </span>
                    {thresholdMode === "custom" && (
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setThresholdMode("none");
                          setCustomRange(null, null);
                        }}
                        className="text-[10px] text-muted-foreground hover:text-foreground underline"
                      >
                        {t("topsMap.climateClearPreset")}
                      </button>
                    )}
                  </div>
                  <p className="text-[10px] text-muted-foreground leading-snug">
                    {t("topsMap.climateCustomRangeHint")}
                  </p>
                  <div className="grid grid-cols-[auto_auto] items-center justify-start gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <span>{t("topsMap.climateThresholdMin")}</span>
                    <NumberField
                      value={customMin}
                      onChange={(next) => {
                        setCustomRange(next, customMax);
                        if (next != null || customMax != null) setThresholdMode("custom");
                      }}
                      placeholder="−"
                      ariaLabel={t("topsMap.climateThresholdMin")}
                    />
                    <span>{t("topsMap.climateThresholdMax")}</span>
                    <NumberField
                      value={customMax}
                      onChange={(next) => {
                        setCustomRange(customMin, next);
                        if (next != null || customMin != null) setThresholdMode("custom");
                      }}
                      placeholder="+"
                      ariaLabel={t("topsMap.climateThresholdMax")}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Legend gradient + opacity (shared across all sub-toggles) */}
            {layerMeta && <GradientLegend meta={layerMeta} />}

            {/* Altitude readout adjustment — temperature & rainfall shift
                with build height in-game. Geologic activity does not. */}
            {(subToggle === "temperature" || subToggle === "rainfall") && (
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                    {t("topsMap.climateAltitude")}
                  </span>
                  {altitudeY !== CLIMATE_SEA_LEVEL && (
                    <button
                      type="button"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        setAltitudeY(CLIMATE_SEA_LEVEL);
                      }}
                      className="text-[10px] text-muted-foreground hover:text-foreground underline"
                    >
                      {t("topsMap.climateAltitudeReset")}
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Slider
                    value={altitudeY}
                    min={-60}
                    max={320}
                    step={1}
                    onValueChange={setAltitudeY}
                    aria-label={t("topsMap.climateAltitude")}
                    className="flex-1"
                  />
                  <input
                    type="number"
                    step="1"
                    value={altitudeY}
                    onClick={(ev) => ev.stopPropagation()}
                    onChange={(e) => {
                      const n = parseInt(e.target.value, 10);
                      if (Number.isFinite(n)) setAltitudeY(n);
                    }}
                    aria-label={t("topsMap.climateAltitude")}
                    className="w-16 rounded border bg-background px-2 py-0.5 text-xs tabular-nums focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  />
                </div>
                <p className="text-[10px] text-muted-foreground leading-snug">
                  {altitudeY === CLIMATE_SEA_LEVEL
                    ? t("topsMap.climateAltitudeHintSea")
                    : t("topsMap.climateAltitudeHint")}
                </p>
              </div>
            )}

            <div className="flex items-center gap-2">
              <span className="text-[10px] text-muted-foreground w-12 shrink-0">
                {t("topsMap.climateOpacity")}
              </span>
              <Slider
                value={Math.round(opacity * 100)}
                min={0}
                max={100}
                step={5}
                onValueChange={(v) => setOpacity(v / 100)}
                aria-label={t("topsMap.climateOpacity")}
                className="flex-1"
              />
              <span className="text-[10px] text-muted-foreground tabular-nums w-8 text-right">
                {Math.round(opacity * 100)}%
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
