// Rapids reach calculator.
//
// URL contract: `/tools/rapids-calculator?x=..&y=..&z=..&metric=straight|path`
// (the rapid's source block; the Rapids map panel links here).
//
// The source is the source of truth and is never recalculated. Editing the
// end X or Z recomputes the end Y (highest Y the water still arrives at);
// editing the end Y recomputes X/Z (farthest block in the current direction).
// Whichever end field was edited last is kept when the source / metric change.

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AlertTriangle, Waves } from "lucide-react";

import { useTranslation } from "@/lib/i18n";
import { MaintenanceChip } from "@/components/other/MaintenanceChip";
import { IntegerField } from "@/components/tools/IntegerField";
import { Choice } from "@/components/tops-map/site-search/fields";
import { CLIMATE_SEA_LEVEL } from "@/lib/climate/altitude";
import {
  RAPID_REACH_BASE,
  RAPID_REACH_FLOOR_Y,
  RAPID_REACH_PER_Y,
  rapidDistance,
  rapidEndYAtDistance,
  rapidReach,
  rapidReachOffset,
  type RapidDistanceMetric,
} from "@/lib/rapids/reach";
import { cn } from "@/lib/helpers/utils";

interface Coord {
  x: number;
  y: number;
  z: number;
}

type Anchor = "position" | "elevation";

const DEFAULT_SOURCE: Coord = { x: 0, y: 130, z: 0 };

function parseIntParam(raw: string | null): number | null {
  if (raw == null || raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function readSource(params: URLSearchParams): Coord {
  return {
    x: parseIntParam(params.get("x")) ?? DEFAULT_SOURCE.x,
    y: parseIntParam(params.get("y")) ?? DEFAULT_SOURCE.y,
    z: parseIntParam(params.get("z")) ?? DEFAULT_SOURCE.z,
  };
}

/** End block for a given end Y, keeping the direction of `prevEnd` from the source. */
function endFromElevation(source: Coord, prevEnd: Coord, y: number, metric: RapidDistanceMetric): Coord {
  const reach = rapidReach(source.y, y);
  // Water can't climb: leave X/Z alone, the summary flags it as unreachable.
  if (reach <= 0) return { ...prevEnd, y };
  const { dx, dz } = rapidReachOffset(reach, prevEnd.x - source.x, prevEnd.z - source.z, metric);
  return { x: source.x + dx, y, z: source.z + dz };
}

/** End block for a given end X/Z: Y becomes the highest Y the water still arrives at. */
function endFromPosition(source: Coord, x: number, z: number, metric: RapidDistanceMetric): Coord {
  const dist = rapidDistance(x - source.x, z - source.z, metric);
  return { x, y: rapidEndYAtDistance(source.y, dist), z };
}

/** Marks the end fields the calculator derives from the last-edited one. */
const DERIVED_INPUT_CLASS = "border-sky-500/60 bg-sky-500/5";

export function ToolsRapidsCalculatorPage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();

  const [metric, setMetric] = useState<RapidDistanceMetric>(() =>
    searchParams.get("metric") === "path" ? "path" : "straight",
  );
  const [source, setSource] = useState<Coord>(() => readSource(searchParams));
  const [anchor, setAnchor] = useState<Anchor>("elevation");
  const [end, setEnd] = useState<Coord>(() =>
    endFromElevation(source, source, Math.min(source.y, CLIMATE_SEA_LEVEL), metric),
  );

  // Keep the URL shareable (source + metric only; the end is derived).
  useEffect(() => {
    const next = new URLSearchParams(searchParams);
    next.set("x", String(source.x));
    next.set("y", String(source.y));
    next.set("z", String(source.z));
    if (metric === "path") next.set("metric", "path");
    else next.delete("metric");
    if (next.toString() !== searchParams.toString()) setSearchParams(next, { replace: true });
  }, [source, metric, searchParams, setSearchParams]);

  const recompute = useCallback(
    (nextSource: Coord, nextMetric: RapidDistanceMetric) => {
      setEnd((prev) =>
        anchor === "elevation"
          ? endFromElevation(nextSource, prev, prev.y, nextMetric)
          : endFromPosition(nextSource, prev.x, prev.z, nextMetric),
      );
    },
    [anchor],
  );

  const updateSource = (patch: Partial<Coord>) => {
    const next = { ...source, ...patch };
    setSource(next);
    recompute(next, metric);
  };
  const updateMetric = (next: RapidDistanceMetric) => {
    setMetric(next);
    recompute(source, next);
  };
  const updateEndPosition = (patch: { x?: number; z?: number }) => {
    setAnchor("position");
    setEnd(endFromPosition(source, patch.x ?? end.x, patch.z ?? end.z, metric));
  };
  const updateEndElevation = (y: number) => {
    setAnchor("elevation");
    setEnd(endFromElevation(source, end, y, metric));
  };

  const distance = rapidDistance(end.x - source.x, end.z - source.z, metric);
  const drop = source.y - end.y;
  const reachAtEndY = rapidReach(source.y, end.y);
  const maxReach = rapidReach(source.y, RAPID_REACH_FLOOR_Y);
  const unreachable = drop < 0;
  const fmt = (n: number) => (Math.round(n * 10) / 10).toLocaleString();

  return (
    <div className="space-y-4">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold">{t("tools.rapidsCalculator.pageTitle")}</h1>
          <MaintenanceChip component="tools_rapids_calculator" />
        </div>
        <p className="max-w-prose text-sm text-muted-foreground">
          {t("tools.rapidsCalculator.pageDescription")}
        </p>
        <p className="text-xs text-muted-foreground">
          {t("tools.rapidsCalculator.formula", {
            base: RAPID_REACH_BASE,
            perY: RAPID_REACH_PER_Y,
          })}
        </p>
      </header>

      <div className="grid gap-4 md:grid-cols-2">
        <section className="space-y-3 rounded-lg border bg-card p-4 shadow-sm">
          <div className="flex items-center gap-2">
            <Waves className="size-4 text-sky-500" aria-hidden="true" />
            <h2 className="text-sm font-semibold">{t("tools.rapidsCalculator.sourceTitle")}</h2>
          </div>
          <p className="text-xs text-muted-foreground">{t("tools.rapidsCalculator.sourceHint")}</p>
          <div className="grid grid-cols-3 gap-2">
            <IntegerField id="rapids-source-x" label="X" value={source.x} onChange={(x) => updateSource({ x })} />
            <IntegerField id="rapids-source-y" label="Y" value={source.y} onChange={(y) => updateSource({ y })} />
            <IntegerField id="rapids-source-z" label="Z" value={source.z} onChange={(z) => updateSource({ z })} />
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="text-xs text-muted-foreground">{t("tools.rapidsCalculator.metric")}</span>
            <Choice
              value={metric}
              onChange={updateMetric}
              options={[
                { value: "straight", label: t("tools.rapidsCalculator.metricStraight") },
                { value: "path", label: t("tools.rapidsCalculator.metricPath") },
              ]}
            />
          </div>
          <p className="text-[11px] leading-snug text-muted-foreground">
            {metric === "path"
              ? t("tools.rapidsCalculator.metricPathNote")
              : t("tools.rapidsCalculator.metricStraightNote")}
          </p>
        </section>

        <section className="space-y-3 rounded-lg border bg-card p-4 shadow-sm">
          <h2 className="text-sm font-semibold">{t("tools.rapidsCalculator.endTitle")}</h2>
          <p className="text-xs text-muted-foreground">{t("tools.rapidsCalculator.endHint")}</p>
          <div className="grid grid-cols-3 gap-2">
            <IntegerField
              id="rapids-end-x"
              label="X"
              value={end.x}
              onChange={(x) => updateEndPosition({ x })}
              inputClassName={cn(anchor === "elevation" && DERIVED_INPUT_CLASS)}
            />
            <IntegerField
              id="rapids-end-y"
              label={t("tools.rapidsCalculator.endY")}
              value={end.y}
              onChange={updateEndElevation}
              inputClassName={cn(anchor === "position" && DERIVED_INPUT_CLASS)}
            />
            <IntegerField
              id="rapids-end-z"
              label="Z"
              value={end.z}
              onChange={(z) => updateEndPosition({ z })}
              inputClassName={cn(anchor === "elevation" && DERIVED_INPUT_CLASS)}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => updateEndElevation(CLIMATE_SEA_LEVEL)}
              className="cursor-pointer rounded-md border px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              {t("tools.rapidsCalculator.toSeaLevel", { y: CLIMATE_SEA_LEVEL })}
            </button>
            <button
              type="button"
              onClick={() => updateEndElevation(RAPID_REACH_FLOOR_Y)}
              className="cursor-pointer rounded-md border px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              {t("tools.rapidsCalculator.toMaxReach", { y: RAPID_REACH_FLOOR_Y })}
            </button>
          </div>
          <p className="text-[11px] leading-snug text-muted-foreground">
            {anchor === "elevation"
              ? t("tools.rapidsCalculator.derivedPosition")
              : t("tools.rapidsCalculator.derivedElevation")}
          </p>
        </section>
      </div>

      <section className="rounded-lg border bg-card p-4 shadow-sm" aria-live="polite">
        {unreachable ? (
          <p className="flex items-center gap-2 text-sm text-amber-600 dark:text-amber-400">
            <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
            {t("tools.rapidsCalculator.unreachable", { y: end.y, sourceY: source.y })}
          </p>
        ) : (
          <p className="text-sm">
            {anchor === "elevation"
              ? t("tools.rapidsCalculator.resultFromElevation", {
                  y: end.y,
                  reach: reachAtEndY.toLocaleString(),
                  x: end.x,
                  z: end.z,
                })
              : t("tools.rapidsCalculator.resultFromPosition", {
                  x: end.x,
                  z: end.z,
                  distance: fmt(distance),
                  y: end.y,
                })}
          </p>
        )}
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-4">
          <div>
            <dt className="text-muted-foreground">{t("tools.rapidsCalculator.statDistance")}</dt>
            <dd className="font-medium tabular-nums">{fmt(distance)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("tools.rapidsCalculator.statDrop")}</dt>
            <dd className="font-medium tabular-nums">{drop.toLocaleString()}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">
              {t("tools.rapidsCalculator.statReachAtY", { y: end.y })}
            </dt>
            <dd className="font-medium tabular-nums">{reachAtEndY.toLocaleString()}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">
              {t("tools.rapidsCalculator.statMaxReach", { y: RAPID_REACH_FLOOR_Y })}
            </dt>
            <dd className="font-medium tabular-nums">{maxReach.toLocaleString()}</dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
