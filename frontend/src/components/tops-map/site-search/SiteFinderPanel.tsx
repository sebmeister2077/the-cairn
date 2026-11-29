import { useMemo, useState } from "react";
import { AlertTriangle, ChevronDown, Loader2, Plus, Search, Share2, Sparkles, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import type { UseSiteSearchResult } from "@/hooks/useSiteSearch";
import { copyTextToClipboard } from "@/lib/component-helpers/copyToClipboard";
import { formatDuration } from "@/lib/formatting/format-duration";
import { cn } from "@/lib/helpers/utils";
import { useTranslation } from "@/lib/i18n";
import { SITE_CONDITION_GROUPS, SITE_PRESETS, SITE_SHARE_PARAM, encodeShare } from "@/lib/site-search/defaults";
import { SITE_SORT_KEYS, type FunnelEntry, type SiteSortKey } from "@/lib/site-search/types";
import type { TraderType } from "@/lib/tops-map-view/trader-types";
import { getLayerLegend } from "@/lib/rockstrata/loader";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import {
  addSiteCondition,
  applySitePreset,
  clearSiteConditions,
  setSiteAutoRun,
  setSiteMaxResults,
  setSiteMinSpacing,
  setSiteOpacity,
  setSiteSearchOpen,
  setSiteSort,
} from "@/store/slices/siteSearch";
import { AnchorsSection } from "./AnchorsSection";
import { ConditionCard } from "./ConditionCard";
import { NumberField } from "./fields";
import { CONDITION_ICONS, formatKm2 } from "./meta";
import { ResultsList } from "./ResultsList";

function formatBytes(bytes: number): string {
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(bytes >= 1e7 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} kB`;
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${Math.max(0.1, ms / 1000).toFixed(1)}s`;
  return formatDuration(ms / 1000);
}

interface SiteFinderPanelProps {
  search: UseSiteSearchResult;
  traderColors: Record<TraderType, string>;
}

/**
 * Right-anchored, non-modal "Find a location" panel (same shell as the route
 * planner) so the map stays interactive for picking anchor locations.
 */
export function SiteFinderPanel({ search, traderColors }: SiteFinderPanelProps) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const isOpen = useAppSelector((s) => s.siteSearch.isOpen);
  const settings = useAppSelector((s) => s.siteSearch.settings);
  const autoRun = useAppSelector((s) => s.siteSearch.autoRun);
  const opacity = useAppSelector((s) => s.siteSearch.opacity);
  const runs = useAppSelector((s) => s.siteSearch.calibration.runs);
  const [addOpen, setAddOpen] = useState(false);
  const [funnelOpen, setFunnelOpen] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);

  const rockLegend = useMemo(() => getLayerLegend("rock") ?? [], []);
  const stepEstimates = useMemo(
    () => new Map(search.estimate?.steps.map((s) => [s.conditionId, s]) ?? []),
    [search.estimate],
  );
  const actualAreas = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of search.result?.data.funnel ?? []) {
      if (f.conditionId && f.phase === "coarse") m.set(f.conditionId, f.areaKm2);
    }
    return m;
  }, [search.result]);

  if (!isOpen) return null;

  const running = search.status === "running" || search.status === "preparing" || search.status === "cancelling";
  const est = search.estimate;
  const progress = search.progress;
  const result = search.result?.data;
  const totalSteps = progress ? progress.stepCount : 0;
  const overallFraction = progress
    ? progress.phase === "rank" || progress.phase === "encode"
      ? 0.97
      : progress.phase === "refine"
        ? 0.85 + 0.1 * progress.stepFraction
        : Math.min(0.85, ((progress.stepIndex + progress.stepFraction) / Math.max(1, totalSteps)) * 0.85)
    : 0;

  const funnelLabel = (f: FunnelEntry) => {
    if (f.kind === "rank") return t("siteSearch.funnelRank");
    if (f.kind === "encode") return t("siteSearch.funnelEncode");
    const base = t(`siteSearch.kinds.${f.kind}`);
    return f.phase === "fine" ? `${base} · ${t("siteSearch.funnelRefine")}` : base;
  };

  const copyShare = async () => {
    const url = new URL(window.location.href);
    url.searchParams.set(SITE_SHARE_PARAM, encodeShare(settings));
    try {
      await copyTextToClipboard(url.toString());
      setShareCopied(true);
      window.setTimeout(() => setShareCopied(false), 1500);
    } catch {
      /* clipboard blocked */
    }
  };

  const funnel = progress?.funnel ?? result?.funnel ?? [];

  return (
    <aside
      className="fixed right-3 top-3 bottom-3 z-40 flex w-[min(440px,calc(100vw-1.5rem))] flex-col gap-0 rounded-lg border bg-popover text-sm text-popover-foreground shadow-xl ring-1 ring-foreground/10"
      role="dialog"
      aria-label={t("siteSearch.title")}
    >
      <header className="flex items-start gap-2 border-b px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 text-base font-medium leading-none">
            <Search className="size-4 text-emerald-500" />
            {t("siteSearch.title")}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">{t("siteSearch.description")}</p>
        </div>
        <Button variant="ghost" size="icon-sm" onClick={copyShare} aria-label={t("siteSearch.share")} title={shareCopied ? t("siteSearch.shareCopied") : t("siteSearch.share")}>
          <Share2 className={cn("size-4", shareCopied && "text-emerald-600")} />
        </Button>
        <Button variant="ghost" size="icon-sm" onClick={() => dispatch(setSiteSearchOpen(false))} aria-label={t("siteSearch.close")}>
          <X className="size-4" />
        </Button>
      </header>

      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3">
        {/* Presets */}
        <section className="space-y-1.5">
          <div className="flex items-center gap-2">
            <Sparkles className="size-3.5 text-muted-foreground" />
            <span className="text-xs text-muted-foreground">{t("siteSearch.presets")}</span>
          </div>
          <div className="flex flex-wrap gap-1">
            {SITE_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => dispatch(applySitePreset(p.id))}
                className="cursor-pointer rounded-full border px-2 py-0.5 text-xs hover:bg-muted"
              >
                {t(`siteSearch.presetNames.${p.id}`)}
              </button>
            ))}
          </div>
        </section>

        {/* Conditions */}
        <section className="space-y-2">
          <div className="flex items-center gap-2">
            <h3 className="flex-1 text-sm font-medium">{t("siteSearch.conditions")}</h3>
            {settings.conditions.length > 0 && (
              <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => dispatch(clearSiteConditions())}>
                {t("siteSearch.clearConditions")}
              </Button>
            )}
          </div>
          {settings.conditions.length === 0 && (
            <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">{t("siteSearch.noConditions")}</p>
          )}
          {settings.conditions.map((c) => (
            <ConditionCard
              key={c.id}
              condition={c}
              anchorsCount={settings.anchors.length}
              rockLegend={rockLegend}
              traderColors={traderColors}
              estimate={stepEstimates.get(c.id)}
              actualAreaKm2={running ? undefined : actualAreas.get(c.id)}
            />
          ))}
          <Popover open={addOpen} onOpenChange={setAddOpen}>
            <PopoverTrigger render={<Button size="sm" variant="outline" className="h-8 w-full gap-1 text-xs" />}>
              <Plus className="size-3.5" />
              {t("siteSearch.addCondition")}
            </PopoverTrigger>
            <PopoverContent side="bottom" align="start" className="max-h-96 w-80 overflow-y-auto">
              <div className="space-y-2">
                {SITE_CONDITION_GROUPS.map((g) => (
                  <div key={g.group}>
                    <div className="mb-1 text-[10px] uppercase tracking-wide text-muted-foreground">
                      {t(`siteSearch.groups.${g.group as "terrain"}`)}
                    </div>
                    <div className="grid grid-cols-1 gap-0.5">
                      {g.kinds.map((kind) => {
                        const Icon = CONDITION_ICONS[kind];
                        return (
                          <button
                            key={kind}
                            type="button"
                            onClick={() => {
                              dispatch(addSiteCondition(kind));
                              setAddOpen(false);
                            }}
                            className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-left text-xs hover:bg-muted"
                          >
                            <Icon className="size-3.5 text-muted-foreground" />
                            {t(`siteSearch.kinds.${kind}`)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </PopoverContent>
          </Popover>
        </section>

        <AnchorsSection />

        {/* Ranking */}
        <section className="space-y-2">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <Label className="text-[10px] uppercase tracking-wide text-muted-foreground">{t("siteSearch.sortBy")}</Label>
              <Select value={settings.sort} onValueChange={(v) => dispatch(setSiteSort(v as SiteSortKey))}>
                <SelectTrigger size="sm" className="w-full">
                  <SelectValue>{t(`siteSearch.sort.${settings.sort}`)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {SITE_SORT_KEYS.map((k) => (
                    <SelectItem key={k} value={k}>
                      {t(`siteSearch.sort.${k}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <NumberField label={t("siteSearch.maxResults")} value={settings.maxResults} min={1} max={100} inputClassName="w-14" onChange={(v) => dispatch(setSiteMaxResults(v ?? 20))} />
            <NumberField
              label={t("siteSearch.minSpacing")}
              value={settings.minSpacing}
              min={0}
              max={20000}
              suffix={t("siteSearch.units.blocks")}
              inputClassName="w-16"
              onChange={(v) => dispatch(setSiteMinSpacing(v ?? 500))}
            />
          </div>
        </section>

        {/* Status / results */}
        {search.status === "error" && search.error && (
          <p className="rounded-md border border-red-500/40 bg-red-500/5 px-2 py-1.5 text-xs text-red-700 dark:text-red-300">
            {t("siteSearch.error", { message: search.error })}
          </p>
        )}
        {search.status === "cancelled" && <p className="text-xs text-muted-foreground">{t("siteSearch.cancelled")}</p>}

        {funnel.length > 0 && (
          <section className="space-y-1">
            <button
              type="button"
              onClick={() => setFunnelOpen((o) => !o)}
              className="flex w-full cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              <ChevronDown className={cn("size-3.5 transition-transform", !funnelOpen && "-rotate-90")} />
              {t("siteSearch.funnelTitle")}
            </button>
            {funnelOpen && (
              <ol className="space-y-0.5 text-[11px]">
                {funnel.map((f, i) => (
                  <li key={i} className="flex items-center gap-2 tabular-nums">
                    <span className="min-w-0 flex-1 truncate">{funnelLabel(f)}</span>
                    <span className="text-muted-foreground">{t("siteSearch.areaLeftExact", { area: formatKm2(f.areaKm2) })}</span>
                    <span className="w-12 text-right text-muted-foreground">{formatMs(f.ms + f.prepMs)}</span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        )}

        {result && !running && (
          <section className="space-y-2">
            <div className="flex items-center gap-2">
              <h3 className="flex-1 text-sm font-medium">{t("siteSearch.results.title")}</h3>
              <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={search.clearResult}>
                {t("siteSearch.results.clear")}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {t("siteSearch.results.summary", { area: formatKm2(result.matchedAreaKm2), time: formatMs(result.elapsedMs) })}
            </p>
            {result.resolution === "coarse" && result.matchedCells > 0 && (
              <p className="text-[11px] text-muted-foreground">{t("siteSearch.results.coarseNote")}</p>
            )}
            {result.warnings.map((w, i) => (
              <p key={i} className="flex items-start gap-1 text-[11px] text-amber-700 dark:text-amber-300">
                <AlertTriangle className="mt-0.5 size-3 shrink-0" />
                {w.code === "fineSkipped"
                  ? t("siteSearch.warnings.fineSkipped")
                  : w.code === "stabilityClamped"
                    ? t("siteSearch.warnings.stabilityClamped", { y: w.yMax })
                    : t("siteSearch.warnings.datasetMissing", { dataset: w.dataset })}
              </p>
            ))}
            {result.candidates.length === 0 ? (
              <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">{t("siteSearch.results.none")}</p>
            ) : (
              <ResultsList candidates={result.candidates} selectedRank={search.selectedRank} onSelect={search.setSelectedRank} />
            )}
          </section>
        )}
      </div>

      {/* Footer: estimate, progress, run / cancel */}
      <footer className="space-y-2 border-t px-4 py-3">
        {running ? (
          <div className="space-y-1">
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-emerald-500 transition-[width] duration-200" style={{ width: `${Math.round(overallFraction * 100)}%` }} />
            </div>
            <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
              <Loader2 className="size-3 animate-spin" />
              <span className="min-w-0 flex-1 truncate">
                {search.status === "preparing"
                  ? search.loadingPointSets.length > 0
                    ? t("siteSearch.preparing", { list: search.loadingPointSets.map((p) => t(`siteSearch.pointSets.${p}`)).join(", ") })
                    : t("siteSearch.preparingGeneric")
                  : search.status === "cancelling"
                    ? t("siteSearch.cancelling")
                    : progress
                      ? `${t(`siteSearch.phases.${progress.phase}`)}${
                        progress.conditionId
                          ? ` · ${t(`siteSearch.kinds.${settings.conditions.find((c) => c.id === progress.conditionId)?.kind ?? "elevation"}`)}`
                          : ""
                      } · ${t("siteSearch.progressStep", { step: Math.min(progress.stepIndex + 1, progress.stepCount), total: progress.stepCount })}`
                      : t("siteSearch.preparingGeneric")}
              </span>
              {progress?.remainingMs != null && search.status === "running" && (
                <span className="shrink-0 tabular-nums">{t("siteSearch.remaining", { time: formatMs(progress.remainingMs) })}</span>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-1 text-[11px]">
            {!search.hasActiveConditions ? null : search.estimating && !est ? (
              <span className="text-muted-foreground">{t("siteSearch.estimate.estimating")}</span>
            ) : est ? (
              <>
                <div className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
                  <span>{t("siteSearch.estimate.label")}:</span>
                  <span className="font-medium tabular-nums text-foreground">
                    {t("siteSearch.estimate.range", { low: formatMs(est.lowMs), high: formatMs(est.highMs) })}
                  </span>
                  <span>
                    ·{" "}
                    {est.downloadBytes > 0
                      ? t("siteSearch.estimate.downloads", { size: formatBytes(est.downloadBytes) })
                      : t("siteSearch.estimate.cached")}
                  </span>
                  {search.estimating && <Loader2 className="size-3 animate-spin" />}
                </div>
                {runs === 0 && <div className="text-muted-foreground/80">{t("siteSearch.estimate.rough")}</div>}
                {(est.heavy || est.bigDownload) && (
                  <p className="flex items-start gap-1 text-amber-700 dark:text-amber-300">
                    <AlertTriangle className="mt-0.5 size-3 shrink-0" />
                    <span>
                      {est.heavy && t("siteSearch.estimate.heavy")}{" "}
                      {est.bigDownload && t("siteSearch.estimate.bigDownload", { size: formatBytes(est.downloadBytes) })}
                    </span>
                  </p>
                )}
              </>
            ) : null}
          </div>
        )}
        <div className="flex items-center gap-2">
          {running ? (
            <Button
              size="sm"
              variant="destructive"
              className="h-8 flex-1 gap-1"
              onClick={search.cancel}
              disabled={search.status === "cancelling"}
            >
              <Square className="size-3.5" />
              {search.status === "cancelling" ? t("siteSearch.cancelling") : t("siteSearch.cancel")}
            </Button>
          ) : (
            <Button size="sm" className="h-8 flex-1 gap-1" onClick={search.run} disabled={!search.hasActiveConditions}>
              <Search className="size-3.5" />
              {result ? t("siteSearch.rerun") : t("siteSearch.run")}
            </Button>
          )}
        </div>
        <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <Switch size="sm" checked={autoRun} onCheckedChange={(v) => dispatch(setSiteAutoRun(v))} />
          {t("siteSearch.autoRun")}
        </label>
        {(search.result?.masks.length ?? 0) > 0 && (
          <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
            <span className="shrink-0">{t("siteSearch.overlayOpacity")}</span>
            <Slider
              className="flex-1"
              value={Math.round(opacity * 100)}
              min={10}
              max={100}
              step={5}
              onValueChange={(v) => dispatch(setSiteOpacity(v / 100))}
            />
          </div>
        )}
      </footer>
    </aside>
  );
}
