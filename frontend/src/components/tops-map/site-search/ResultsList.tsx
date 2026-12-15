import { useState } from "react";
import { Check, Copy, LocateFixed, Terminal } from "lucide-react";
import { copyTextToClipboard } from "@/lib/component-helpers/copyToClipboard";
import { cn } from "@/lib/helpers/utils";
import { useTranslation } from "@/lib/i18n";
import type { SiteCandidate, SiteCandidateMetrics } from "@/lib/site-search/types";
import { useAppDispatch } from "@/store/hooks";
import { setRouteFocusRequest } from "@/store/slices/routePlanner";
import { formatKm2, rockLabel } from "./meta";
import { useVegetationLabels } from "../vegetationLabels";

/** Y used in waypoint commands when the surface height is unknown. */
const FALLBACK_WAYPOINT_Y = 120;

type MetricKey = keyof SiteCandidateMetrics;

const METRIC_ORDER: MetricKey[] = [
  "elevation",
  "temperature",
  "rainfall",
  "geoactivity",
  "rock",
  "stabilityPct",
  "rapidsNearby",
  "nearestClaim",
  "claimsNearby",
  "nearestTrader",
  "nearestTraderClaim",
  "travelMinutes",
  "anchorDistance",
  "coastDistance",
  "flatness",
  "forestation",
  "wood",
  "spawnDistance",
];

function MetricChips({ m }: { m: SiteCandidateMetrics }) {
  const { t } = useTranslation();
  const labels = useVegetationLabels();
  const chips: string[] = [];
  for (const key of METRIC_ORDER) {
    const v = m[key];
    if (v == null) continue;
    switch (key) {
      case "elevation":
        chips.push(t("siteSearch.metrics.elevation", { value: v }));
        break;
      case "temperature":
        chips.push(t("siteSearch.metrics.temperature", { value: v }));
        break;
      case "rainfall":
        chips.push(t("siteSearch.metrics.rainfall", { value: Math.round((v as number) * 100) }));
        break;
      case "geoactivity":
        chips.push(t("siteSearch.metrics.geoactivity", { value: Math.round((v as number) * 100) }));
        break;
      case "rock":
        chips.push(rockLabel(v as string));
        break;
      case "stabilityPct":
        chips.push(t("siteSearch.metrics.stability", { value: v }));
        break;
      case "rapidsNearby":
        chips.push(t("siteSearch.metrics.rapidsNearby", { value: v }));
        break;
      case "nearestClaim":
        if (Number.isFinite(v as number)) chips.push(t("siteSearch.metrics.nearestClaim", { value: (v as number).toLocaleString() }));
        break;
      case "claimsNearby":
        chips.push(t("siteSearch.metrics.claimsNearby", { value: v }));
        break;
      case "nearestTrader":
        if (Number.isFinite(v as number)) chips.push(t("siteSearch.metrics.nearestTrader", { value: (v as number).toLocaleString() }));
        break;
      case "nearestTraderClaim":
        if (Number.isFinite(v as number)) chips.push(t("siteSearch.metrics.nearestTraderClaim", { value: (v as number).toLocaleString() }));
        break;
      case "travelMinutes":
        if (Number.isFinite(v as number)) chips.push(t("siteSearch.metrics.travelMinutes", { value: v }));
        break;
      case "anchorDistance":
        chips.push(t("siteSearch.metrics.anchorDistance", { value: (v as number).toLocaleString() }));
        break;
      case "coastDistance":
        chips.push(t("siteSearch.metrics.coastDistance", { value: (v as number).toLocaleString() }));
        break;
      case "flatness":
        chips.push(t("siteSearch.metrics.flatness", { value: v }));
        break;
      case "forestation":
        chips.push(t("siteSearch.metrics.forestation", { value: v }));
        break;
      case "wood":
        chips.push(labels.wood(v as string));
        break;
      case "spawnDistance":
        chips.push(t("siteSearch.metrics.spawnDistance", { value: (v as number).toLocaleString() }));
        break;
    }
  }
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {chips.map((c) => (
        <span key={c} className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
          {c}
        </span>
      ))}
    </div>
  );
}

interface ResultsListProps {
  candidates: SiteCandidate[];
  selectedRank: number | null;
  onSelect: (rank: number | null) => void;
}

export function ResultsList({ candidates, selectedRank, onSelect }: ResultsListProps) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const [copied, setCopied] = useState<string | null>(null);

  const copy = async (key: string, text: string) => {
    try {
      await copyTextToClipboard(text);
      setCopied(key);
      window.setTimeout(() => setCopied((c) => (c === key ? null : c)), 1500);
    } catch {
      /* clipboard blocked */
    }
  };

  const goTo = (c: SiteCandidate) => {
    onSelect(c.rank);
    dispatch(setRouteFocusRequest({ x: c.x, z: c.z, spanBlocks: 1500 }));
  };

  return (
    <ol className="space-y-1.5">
      {candidates.map((c) => {
        const y = c.metrics.elevation != null ? Math.max(c.metrics.elevation + 1, 1) : FALLBACK_WAYPOINT_Y;
        const waypoint = `/waypoint addati home ${c.x} ${y} ${c.z} true green ${t("siteSearch.waypointTitle", { rank: c.rank })}`;
        return (
          <li
            key={c.rank}
            onMouseEnter={() => onSelect(c.rank)}
            className={cn(
              "rounded-md border px-2 py-1.5 transition-colors",
              selectedRank === c.rank ? "border-emerald-500/70 bg-emerald-500/5" : "",
            )}
          >
            <div className="flex items-center gap-2">
              <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-[10px] font-semibold text-white">
                {c.rank}
              </span>
              <button
                type="button"
                className="cursor-pointer font-mono text-xs tabular-nums hover:underline"
                onClick={() => goTo(c)}
                title={t("siteSearch.results.goTo")}
              >
                {c.x}, {c.z}
              </button>
              <span className="min-w-0 flex-1 truncate text-[10px] text-muted-foreground">
                {t("siteSearch.results.region", { area: formatKm2(c.regionKm2) })}
              </span>
              <button
                type="button"
                className="cursor-pointer rounded p-1 text-muted-foreground hover:text-foreground"
                onClick={() => goTo(c)}
                aria-label={t("siteSearch.results.goTo")}
                title={t("siteSearch.results.goTo")}
              >
                <LocateFixed className="size-3.5" />
              </button>
              <button
                type="button"
                className="cursor-pointer rounded p-1 text-muted-foreground hover:text-foreground"
                onClick={() => copy(`c${c.rank}`, `${c.x}, ${c.z}`)}
                aria-label={t("siteSearch.results.copyCoords")}
                title={t("siteSearch.results.copyCoords")}
              >
                {copied === `c${c.rank}` ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="size-3.5" />}
              </button>
              <button
                type="button"
                className="cursor-pointer rounded p-1 text-muted-foreground hover:text-foreground"
                onClick={() => copy(`w${c.rank}`, waypoint)}
                aria-label={t("siteSearch.results.copyWaypoint")}
                title={t("siteSearch.results.copyWaypoint")}
              >
                {copied === `w${c.rank}` ? <Check className="size-3.5 text-emerald-600" /> : <Terminal className="size-3.5" />}
              </button>
            </div>
            <MetricChips m={c.metrics} />
          </li>
        );
      })}
    </ol>
  );
}
