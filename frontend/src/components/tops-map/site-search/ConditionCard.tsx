import { Trash2 } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/helpers/utils";
import { useTranslation } from "@/lib/i18n";
import type { StepEstimate } from "@/lib/site-search/estimate";
import type { SiteCondition } from "@/lib/site-search/types";
import { TRADER_TYPES, TRADER_TYPE_LABELS, type TraderType } from "@/lib/tops-map-view/trader-types";
import { useAppDispatch } from "@/store/hooks";
import { removeSiteCondition, updateSiteCondition } from "@/store/slices/siteSearch";
import { Choice, NumberField, RangeFields } from "./fields";
import { CONDITION_ICONS, formatKm2, rockLabel } from "./meta";
import { getVegetationLegend } from "@/lib/vegetation/loader";
import { useVegetationLabels } from "../vegetationLabels";

/** Woods offered by the forestation condition (rare ones < 0.1 % of trees left out), most common first. */
const VEGETATION_WOODS = getVegetationLegend()
  .woods.filter((w) => w.share >= 0.001)
  .sort((a, b) => b.share - a.share);

interface ConditionCardProps {
  condition: SiteCondition;
  anchorsCount: number;
  rockLegend: ReadonlyArray<{ code: string; hexcolor: string }>;
  traderColors: Record<TraderType, string>;
  estimate?: StepEstimate;
  /** Matching area after this condition in the last completed search. */
  actualAreaKm2?: number;
}

const COST_CLASS = {
  fast: "border-emerald-500/40 text-emerald-700 dark:text-emerald-300",
  medium: "border-amber-500/40 text-amber-700 dark:text-amber-300",
  heavy: "border-red-500/40 text-red-700 dark:text-red-300",
} as const;

export function ConditionCard({ condition, anchorsCount, rockLegend, traderColors, estimate, actualAreaKm2 }: ConditionCardProps) {
  const { t } = useTranslation();
  const vegetationLabels = useVegetationLabels();
  const dispatch = useAppDispatch();
  const update = (patch: Partial<SiteCondition>) => dispatch(updateSiteCondition({ id: condition.id, patch }));
  const Icon = CONDITION_ICONS[condition.kind];
  const blocks = t("siteSearch.units.blocks");

  const range = (suffix?: string, scale?: number, bounds?: [number, number]) =>
    "min" in condition ? (
      <RangeFields
        min={condition.min}
        max={condition.max}
        onChange={(r) => update(r as Partial<SiteCondition>)}
        minLabel={t("siteSearch.min")}
        maxLabel={t("siteSearch.max")}
        anyLabel={t("siteSearch.any")}
        suffix={suffix}
        scale={scale}
        bounds={bounds}
      />
    ) : null;

  let body: React.ReactNode = null;
  switch (condition.kind) {
    case "elevation":
      body = range("Y", 1, [0, 255]);
      break;
    case "flatness":
      body = (
        <div className="flex flex-wrap items-end gap-3">
          <NumberField label={t("siteSearch.fields.radius")} value={condition.radius} min={0} max={1000} suffix={blocks} onChange={(v) => update({ radius: v ?? 100 })} />
          <NumberField label={t("siteSearch.fields.maxDelta")} value={condition.maxDelta} min={0} max={255} suffix="Y" onChange={(v) => update({ maxDelta: v ?? 6 })} />
        </div>
      );
      break;
    case "coast":
    case "spawnDistance":
      body = range(blocks, 1, [0, 1_000_000]);
      break;
    case "temperature":
      body = (
        <div className="space-y-2">
          <Choice
            value={condition.layer}
            onChange={(layer) => update({ layer })}
            options={(["tempavg", "tempmin", "tempmax"] as const).map((v) => ({ value: v, label: t(`siteSearch.fields.${v}`) }))}
          />
          {range(t("siteSearch.units.celsius"), 1, [-80, 80])}
        </div>
      );
      break;
    case "rainfall":
      body = range(t("siteSearch.units.percent"), 100, [0, 1]);
      break;
    case "geoactivity":
      body = (
        <div className="space-y-2">
          <Choice
            value={
              condition.max === 0.1 && condition.min == null
                ? "low"
                : condition.min === 0.1 && condition.max === 0.3
                  ? "medium"
                  : condition.min === 0.3 && condition.max == null
                    ? "high"
                    : null
            }
            onChange={(lvl) =>
              update(
                lvl === "low" ? { min: null, max: 0.1 } : lvl === "medium" ? { min: 0.1, max: 0.3 } : { min: 0.3, max: null },
              )
            }
            options={(["low", "medium", "high"] as const).map((v) => ({ value: v, label: t(`siteSearch.levels.${v}`) }))}
          />
          {range(t("siteSearch.units.percent"), 100, [0, 1])}
        </div>
      );
      break;
    case "rock": {
      const chosen = new Set(condition.codes);
      body = (
        <div className="space-y-2">
          <Choice
            value={condition.mode}
            onChange={(mode) => update({ mode })}
            options={[
              { value: "include", label: t("siteSearch.fields.include") },
              { value: "exclude", label: t("siteSearch.fields.exclude") },
            ]}
          />
          <div className="flex flex-wrap gap-1">
            {rockLegend.map((e) => {
              const active = chosen.has(e.code);
              return (
                <button
                  key={e.code}
                  type="button"
                  aria-pressed={active}
                  onClick={() =>
                    update({ codes: active ? condition.codes.filter((c) => c !== e.code) : [...condition.codes, e.code] })
                  }
                  className={cn(
                    "cursor-pointer rounded-full border px-2 py-0.5 text-xs transition-colors",
                    active ? "bg-foreground text-background" : "bg-background",
                  )}
                  style={{ borderColor: e.hexcolor }}
                >
                  <span aria-hidden className="mr-1 inline-block size-2 rounded-full align-middle" style={{ backgroundColor: e.hexcolor }} />
                  {rockLabel(e.code)}
                </button>
              );
            })}
          </div>
          {condition.codes.length === 0 && <p className="text-[11px] text-amber-700 dark:text-amber-300">{t("siteSearch.fields.noRocks")}</p>}
        </div>
      );
      break;
    }
    case "stability":
      body = (
        <div className="space-y-2">
          <Choice
            value={condition.at}
            onChange={(at) => update({ at })}
            options={(["surface", "belowSurface", "absolute"] as const).map((v) => ({ value: v, label: t(`siteSearch.fields.${v}`) }))}
          />
          <div className="flex flex-wrap items-end gap-3">
            {condition.at === "belowSurface" && (
              <NumberField label={t("siteSearch.fields.depth")} value={condition.depth} min={0} max={250} onChange={(v) => update({ depth: v ?? 0 })} />
            )}
            {condition.at === "absolute" && (
              <NumberField label={t("siteSearch.fields.y")} value={condition.y} min={0} max={255} onChange={(v) => update({ y: v ?? 60 })} />
            )}
            <NumberField
              label={t("siteSearch.fields.minStability")}
              value={condition.minPct}
              min={0}
              max={150}
              suffix={t("siteSearch.units.percent")}
              onChange={(v) => update({ minPct: v ?? 90 })}
            />
          </div>
        </div>
      );
      break;
    case "ocean":
      body = (
        <Choice
          value={condition.inside ? "inside" : "outside"}
          onChange={(v) => update({ inside: v === "inside" })}
          options={[
            { value: "inside", label: t("siteSearch.fields.inside") },
            { value: "outside", label: t("siteSearch.fields.outside") },
          ]}
        />
      );
      break;
    case "rapids":
      body = (
        <div className="space-y-2">
          <Choice
            value={condition.mode}
            onChange={(mode) => update({ mode })}
            options={[
              { value: "radius", label: t("siteSearch.fields.rapidsModeRadius") },
              { value: "reach", label: t("siteSearch.fields.rapidsModeReach") },
            ]}
          />
          <div className="flex flex-wrap items-end gap-3">
            <NumberField label={t("siteSearch.fields.minCount")} value={condition.minCount} min={1} max={500} suffix={t("siteSearch.units.rapids")} onChange={(v) => update({ minCount: Math.round(v ?? 1) })} />
            {condition.mode === "reach" ? (
              <NumberField
                label={t("siteSearch.fields.reachMinElevation")}
                value={condition.minElevation}
                min={0}
                max={255}
                suffix="Y"
                onChange={(v) => update({ minElevation: Math.round(v ?? 110) })}
              />
            ) : (
              <NumberField label={t("siteSearch.fields.radius")} value={condition.radius} min={10} max={5000} suffix={blocks} onChange={(v) => update({ radius: v ?? 300 })} />
            )}
            <NumberField label={t("siteSearch.fields.minLikelihood")} value={condition.minLikelihood} min={0} max={1} scale={100} suffix={t("siteSearch.units.percent")} onChange={(v) => update({ minLikelihood: v ?? 0.5 })} />
          </div>
          {condition.mode === "reach" && (
            <p className="text-[11px] text-muted-foreground">{t("siteSearch.fields.reachFormula")}</p>
          )}
          <label className="flex items-center gap-2 text-xs">
            <Switch size="sm" checked={condition.excludeClaimed} onCheckedChange={(v) => update({ excludeClaimed: v })} />
            {t("siteSearch.fields.excludeClaimed")}
          </label>
        </div>
      );
      break;
    case "claimDistance":
      body = range(blocks, 1, [0, 1_000_000]);
      break;
    case "claimDensity":
      body = (
        <div className="space-y-2">
          <NumberField label={t("siteSearch.fields.radius")} value={condition.radius} min={50} max={20000} suffix={blocks} onChange={(v) => update({ radius: v ?? 1500 })} />
          {range(t("siteSearch.units.claims"), 1, [0, 100000])}
        </div>
      );
      break;
    case "traders": {
      const chosen = new Set(condition.types);
      body = (
        <div className="space-y-2">
          <span className="text-[10px] uppercase tracking-wide text-muted-foreground">{t("siteSearch.fields.traderTypes")}</span>
          <div className="flex flex-wrap gap-1">
            {TRADER_TYPES.map((tt) => {
              const active = chosen.has(tt);
              return (
                <button
                  key={tt}
                  type="button"
                  aria-pressed={active}
                  onClick={() => update({ types: active ? condition.types.filter((x) => x !== tt) : [...condition.types, tt] })}
                  className={cn(
                    "cursor-pointer rounded-full border px-2 py-0.5 text-xs transition-colors",
                    active ? "bg-foreground text-background" : "bg-background",
                  )}
                  style={{ borderColor: traderColors[tt] }}
                >
                  <span aria-hidden className="mr-1 inline-block size-2 rounded-full align-middle" style={{ backgroundColor: traderColors[tt] }} />
                  {TRADER_TYPE_LABELS[tt]}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-end gap-3">
            {condition.types.length > 1 && (
              <Choice
                value={condition.mode}
                onChange={(mode) => update({ mode })}
                options={[
                  { value: "any", label: t("siteSearch.fields.modeAny") },
                  { value: "each", label: t("siteSearch.fields.modeEach") },
                ]}
              />
            )}
            <NumberField label={t("siteSearch.fields.maxDistance")} value={condition.maxDistance} min={0} max={100000} suffix={blocks} onChange={(v) => update({ maxDistance: v ?? 800 })} />
          </div>
        </div>
      );
      break;
    }
    case "traderClaims":
      body = <NumberField label={t("siteSearch.fields.maxDistance")} value={condition.maxDistance} min={0} max={100000} suffix={blocks} onChange={(v) => update({ maxDistance: v ?? 500 })} />;
      break;
    case "tlTravel":
      body = <NumberField label={t("siteSearch.fields.maxMinutes")} value={condition.maxMinutes} min={0} max={600} suffix={t("siteSearch.units.minutes")} onChange={(v) => update({ maxMinutes: v ?? 10 })} />;
      break;
    case "anchors":
      body = (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <Choice
              value={condition.metric}
              onChange={(metric) => update({ metric })}
              options={[
                { value: "distance", label: t("siteSearch.fields.metricDistance") },
                { value: "travel", label: t("siteSearch.fields.metricTravel") },
              ]}
            />
            {anchorsCount > 1 && (
              <Choice
                value={condition.mode}
                onChange={(mode) => update({ mode })}
                options={[
                  { value: "any", label: t("siteSearch.fields.anchorsAny") },
                  { value: "all", label: t("siteSearch.fields.anchorsAll") },
                ]}
              />
            )}
          </div>
          {condition.metric === "distance" ? (
            <NumberField label={t("siteSearch.fields.maxDistance")} value={condition.maxDistance} min={0} max={200000} suffix={blocks} onChange={(v) => update({ maxDistance: v ?? 2000 })} />
          ) : (
            <NumberField label={t("siteSearch.fields.maxMinutes")} value={condition.maxMinutes} min={0} max={600} suffix={t("siteSearch.units.minutes")} onChange={(v) => update({ maxMinutes: v ?? 10 })} />
          )}
          {anchorsCount === 0 && <p className="text-[11px] text-amber-700 dark:text-amber-300">{t("siteSearch.fields.noAnchors")}</p>}
        </div>
      );
      break;
    case "forestation": {
      const chosen = new Set(condition.woods);
      body = (
        <div className="space-y-2">
          {range(t("siteSearch.units.percent"), 1, [0, 100])}
          <span className="text-[10px] uppercase tracking-wide text-muted-foreground">{t("siteSearch.fields.woods")}</span>
          <div className="flex flex-wrap gap-1">
            {VEGETATION_WOODS.map((w) => {
              const active = chosen.has(w.code);
              return (
                <button
                  key={w.code}
                  type="button"
                  aria-pressed={active}
                  onClick={() =>
                    update({ woods: active ? condition.woods.filter((x) => x !== w.code) : [...condition.woods, w.code] })
                  }
                  className={cn(
                    "cursor-pointer rounded-full border px-2 py-0.5 text-xs transition-colors",
                    active ? "bg-foreground text-background" : "bg-background",
                  )}
                  style={{ borderColor: w.color }}
                >
                  <span aria-hidden className="mr-1 inline-block size-2 rounded-full align-middle" style={{ backgroundColor: w.color }} />
                  {vegetationLabels.wood(w.code)}
                </button>
              );
            })}
          </div>
        </div>
      );
      break;
    }
    case "coordinates": {
      const shared = { anyLabel: t("siteSearch.any"), suffix: blocks, bounds: [-1_000_000, 1_000_000] as [number, number] };
      body = (
        <div className="space-y-2">
          <RangeFields
            {...shared}
            min={condition.xMin}
            max={condition.xMax}
            minLabel={t("siteSearch.fields.xMin")}
            maxLabel={t("siteSearch.fields.xMax")}
            onChange={(r) => update({ xMin: r.min, xMax: r.max })}
          />
          <RangeFields
            {...shared}
            min={condition.zMin}
            max={condition.zMax}
            minLabel={t("siteSearch.fields.zMin")}
            maxLabel={t("siteSearch.fields.zMax")}
            onChange={(r) => update({ zMin: r.min, zMax: r.max })}
          />
          {condition.xMin == null && condition.xMax == null && condition.zMin == null && condition.zMax == null && (
            <p className="text-[11px] text-amber-700 dark:text-amber-300">{t("siteSearch.fields.noBounds")}</p>
          )}
        </div>
      );
      break;
    }
  }

  return (
    <div className={cn("rounded-md border px-3 py-2 transition-opacity", !condition.enabled && "opacity-60")}>
      <div className="flex items-center gap-2">
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{t(`siteSearch.kinds.${condition.kind}`)}</span>
        {condition.enabled && actualAreaKm2 != null ? (
          <span className="shrink-0 rounded-full border px-1.5 text-[10px] tabular-nums text-foreground" title={t("siteSearch.funnelTitle")}>
            {t("siteSearch.areaLeftExact", { area: formatKm2(actualAreaKm2) })}
          </span>
        ) : condition.enabled && estimate ? (
          <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
            {t("siteSearch.areaLeft", { area: formatKm2(estimate.areaKm2) })}
          </span>
        ) : null}
        {condition.enabled && estimate && (
          <span className={cn("shrink-0 rounded-full border px-1.5 text-[10px]", COST_CLASS[estimate.cost])}>
            {t(`siteSearch.cost.${estimate.cost}`)}
          </span>
        )}
        <Switch
          size="sm"
          checked={condition.enabled}
          onCheckedChange={(v) => update({ enabled: v })}
          aria-label={t("siteSearch.toggle")}
        />
        <button
          type="button"
          onClick={() => dispatch(removeSiteCondition(condition.id))}
          className="cursor-pointer rounded p-0.5 text-muted-foreground hover:text-red-600"
          aria-label={t("siteSearch.remove")}
          title={t("siteSearch.remove")}
        >
          <Trash2 className="size-3.5" />
        </button>
      </div>
      {condition.enabled && (
        <div className="mt-2 space-y-1.5">
          <p className="text-[11px] text-muted-foreground">{t(`siteSearch.hints.${condition.kind}`)}</p>
          {body}
        </div>
      )}
    </div>
  );
}
