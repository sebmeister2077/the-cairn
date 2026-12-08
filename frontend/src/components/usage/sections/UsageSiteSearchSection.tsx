import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { AnimatedHeight } from "@/components/usage/AnimatedHeight";
import { CategoryBarChart } from "@/components/usage/CategoryBarChart";
import { StatCard } from "@/components/usage/StatCard";
import { TimeSeriesChart } from "@/components/usage/TimeSeriesChart";
import { adminSiteSearch, type SiteSearchTopRow, type SiteSearchValueCount } from "@/lib/helpers/api";
import { cn } from "@/lib/helpers/utils";
import { useTranslation } from "@/lib/i18n";
import { SITE_CONDITION_GROUPS, SITE_PRESETS, type SitePresetId } from "@/lib/site-search/defaults";
import { SITE_SORT_KEYS, type SiteConditionKind, type SiteSortKey } from "@/lib/site-search/types";
import type { UsageSectionProps } from "@/pages/admin/AdminUsagePage";

const COLORS = {
  done: "#10b981",
  cancelled: "#f59e0b",
  errors: "#ef4444",
  primary: "#3b82f6",
  secondary: "#8b5cf6",
};

const PARAM_LABELS: Record<string, string> = {
  min: "Min",
  max: "Max",
  radius: "Radius (blocks)",
  maxDelta: "Max height difference",
  layer: "Temperature layer",
  mode: "Mode",
  codes: "Rock types",
  at: "Measured at",
  depth: "Depth below surface",
  y: "Absolute Y",
  minPct: "Min stability (%)",
  inside: "Inside an ocean",
  minCount: "Min rapids",
  minElevation: "Reach down to Y",
  minLikelihood: "Min likelihood",
  excludeClaimed: "Exclude claimed rapids",
  types: "Trader types",
  maxDistance: "Max distance (blocks)",
  maxMinutes: "Max travel (min)",
  metric: "Measured by",
};

/** Params stored as 0..1 fractions that the panel shows as percentages. */
const FRACTION_PARAMS: Record<string, ReadonlyArray<string>> = {
  rainfall: ["min", "max"],
  geoactivity: ["min", "max"],
  rapids: ["minLikelihood"],
};

const PHASE_LABELS: Record<string, string> = { coarse: "coarse", fine: "refine", post: "post" };
const KNOWN_KINDS = new Set<string>(SITE_CONDITION_GROUPS.flatMap((g) => g.kinds));
const KNOWN_PRESETS = new Set<string>(SITE_PRESETS.map((p) => p.id));
const KNOWN_SORTS = new Set<string>(SITE_SORT_KEYS);

function pct(part: number, total: number): string {
  if (total <= 0) return "—";
  const v = (part / total) * 100;
  return v > 0 && v < 1 ? "<1%" : `${Math.round(v)}%`;
}

function fmtMs(ms: number | null | undefined): string {
  if (ms == null) return "—";
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  const m = Math.floor(ms / 60_000);
  return `${m}m ${Math.round((ms % 60_000) / 1000)}s`;
}

function fmtBytes(bytes: number | null | undefined): string {
  if (bytes == null) return "—";
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.round(bytes / 1e3)} kB`;
}

function fmtParamValue(kind: string, key: string, value: unknown): string {
  if (value == null) return "any";
  if (typeof value === "boolean" || value === "true" || value === "false") {
    return value === true || value === "true" ? "yes" : "no";
  }
  const n = typeof value === "number" ? value : Number(value);
  if (Number.isFinite(n) && String(value).trim() !== "") {
    if (FRACTION_PARAMS[kind]?.includes(key)) return `${Math.round(n * 100)}%`;
    return n.toLocaleString();
  }
  return String(value);
}

function toRows(rows: SiteSearchValueCount[], fmt: (v: string) => string = (v) => v) {
  return rows.map((r) => ({ label: fmt(r.value ?? "—"), searches: r.searches }));
}

export function UsageSiteSearchSection({ from, to, granularity }: UsageSectionProps) {
  const { t } = useTranslation();
  const [pickedKind, setPickedKind] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["site-search", from, to, granularity],
    queryFn: ({ signal }) =>
      adminSiteSearch.bundle({ from, to, granularity, top_limit: 25, heatmap_cell: 1000 }, signal),
  });
  const data = q.data;

  const kindLabel = (k: string) => (KNOWN_KINDS.has(k) ? t(`siteSearch.kinds.${k as SiteConditionKind}`) : k);
  const presetLabel = (p: string) =>
    p === "none" ? "Built manually" : KNOWN_PRESETS.has(p) ? t(`siteSearch.presetNames.${p as SitePresetId}`) : p;
  const sortLabel = (s: string) => (KNOWN_SORTS.has(s) ? t(`siteSearch.sort.${s as SiteSortKey}`) : s);
  const stepLabel = (k: string) => (k === "rank" ? "Ranking" : k === "encode" ? "Mask encoding" : kindLabel(k));

  const timelineSeries = useMemo(() => {
    const rows: Array<{ bucket: string; series: string; count: number }> = [];
    for (const b of data?.timeline ?? []) {
      rows.push({ bucket: b.bucket, series: "completed", count: b.done });
      rows.push({ bucket: b.bucket, series: "cancelled", count: b.cancelled });
      rows.push({ bucket: b.bucket, series: "failed", count: b.errors });
    }
    return rows;
  }, [data?.timeline]);

  const selectedKind =
    pickedKind && data?.params[pickedKind] ? pickedKind : (data?.kinds.find((k) => data.params[k.kind])?.kind ?? null);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold">Site search</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          What people look for with the TOPS map &ldquo;Find a location&rdquo; panel: every search started with the
          Search button (auto-run excluded), the conditions and values used, how runs end and what they return.
          Anonymous and aggregated. All times UTC.
        </p>
      </div>

      {q.isLoading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading…
        </div>
      ) : q.isError || !data ? (
        <div className="py-6 text-center text-sm text-red-600">Failed to load site-search analytics.</div>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label="Searches"
              value={data.summary.total_searches.toLocaleString()}
              hint="Search-button runs. Repeats of the same search by the same person within 24h are merged but still counted."
            />
            <StatCard
              label="Distinct searches / people"
              value={`${data.summary.distinct_searches.toLocaleString()} / ${data.summary.distinct_identities.toLocaleString()}`}
              hint="Unique condition sets, and signed-in keys + hashed anon IPs."
            />
            <StatCard
              label="Completed / cancelled / failed"
              value={`${data.summary.done.toLocaleString()} / ${data.summary.cancelled.toLocaleString()} / ${data.summary.errors.toLocaleString()}`}
              hint="Cancelled includes searches replaced by a new one or abandoned by leaving the page."
            />
            <StatCard
              label="No results"
              value={pct(data.summary.zero_result_searches, data.summary.done)}
              hint={`${data.summary.zero_result_searches.toLocaleString()} completed searches found no matching location.`}
            />
            <StatCard
              label="Conditions per search"
              value={data.summary.avg_conditions != null ? data.summary.avg_conditions.toFixed(1) : "—"}
              hint="Average number of active conditions."
            />
            <StatCard
              label="Run time p50 / p90"
              value={`${fmtMs(data.summary.p50_elapsed_ms)} / ${fmtMs(data.summary.p90_elapsed_ms)}`}
              hint="Worker run time of completed searches (downloads included)."
            />
            <StatCard
              label="From a preset / shared link"
              value={`${pct(data.summary.preset_searches, data.summary.total_searches)} / ${pct(data.summary.shared_link_searches, data.summary.total_searches)}`}
              hint="Share of searches whose conditions came from a preset or an ss= link."
            />
            <StatCard
              label="With own locations"
              value={pct(data.summary.anchor_searches, data.summary.total_searches)}
              hint={`Searches that listed anchor locations. Auto-run was on in ${pct(data.summary.auto_run_searches, data.summary.total_searches)}.`}
            />
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Searches over time</CardTitle>
              <CardDescription>Search-button runs per {granularity}, by how they ended.</CardDescription>
            </CardHeader>
            <CardContent>
              <TimeSeriesChart
                data={timelineSeries}
                xKey="bucket"
                yKey="count"
                seriesKey="series"
                stacked
                granularity={granularity}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Most used conditions</CardTitle>
              <CardDescription>
                Searches that included each condition, split by outcome. A high cancelled share hints at slow
                conditions.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <CategoryBarChart
                horizontal
                stacked
                labelWidth={170}
                data={data.kinds.map((k) => ({ kind: kindLabel(k.kind), done: k.done, cancelled: k.cancelled, errors: k.errors }))}
                categoryKey="kind"
                series={[
                  { key: "done", label: "Completed", color: COLORS.done },
                  { key: "cancelled", label: "Cancelled", color: COLORS.cancelled },
                  { key: "errors", label: "Failed", color: COLORS.errors },
                ]}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Condition values</CardTitle>
              <CardDescription>
                The values people pick for each condition (top 15 per setting). &ldquo;any&rdquo; = bound left open.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <AnimatedHeight>
                {data.kinds.length === 0 ? (
                  <div className="py-6 text-center text-sm text-muted-foreground">No searches in this window.</div>
                ) : (
                  <div className="space-y-4">
                    <div className="flex flex-wrap gap-1.5">
                      {data.kinds.map((k) => (
                        <button
                          key={k.kind}
                          type="button"
                          onClick={() => setPickedKind(k.kind)}
                          className={cn(
                            "cursor-pointer rounded-full border px-2.5 py-0.5 text-xs hover:bg-muted",
                            selectedKind === k.kind && "border-primary bg-primary text-primary-foreground hover:bg-primary/90",
                          )}
                        >
                          {kindLabel(k.kind)} · {k.searches.toLocaleString()}
                        </button>
                      ))}
                    </div>
                    {selectedKind && data.params[selectedKind] ? (
                      <div className="grid gap-4 md:grid-cols-2">
                        {Object.entries(data.params[selectedKind]).map(([param, values]) => (
                          <div key={param}>
                            <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                              {PARAM_LABELS[param] ?? param}
                            </div>
                            <CategoryBarChart
                              horizontal
                              labelWidth={110}
                              data={values.map((v) => ({
                                value: fmtParamValue(selectedKind, param, v.value),
                                searches: v.searches,
                              }))}
                              categoryKey="value"
                              series={[{ key: "searches", label: "Searches", color: COLORS.primary }]}
                            />
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="text-sm text-muted-foreground">This condition has no settings.</div>
                    )}
                  </div>
                )}
              </AnimatedHeight>
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Popular combinations</CardTitle>
                <CardDescription>Condition sets searched together (values ignored).</CardDescription>
              </CardHeader>
              <CardContent className="overflow-x-auto p-0">
                <table className="w-full text-sm">
                  <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2">Conditions</th>
                      <th className="px-3 py-2 text-right">Searches</th>
                      <th className="px-3 py-2 text-right">People</th>
                      <th className="px-3 py-2 text-right">No results</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.combinations.length === 0 ? (
                      <EmptyRow colSpan={4} />
                    ) : (
                      data.combinations.map((c) => (
                        <tr key={c.kinds.join("+")} className="border-t align-top">
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap gap-1">
                              {c.kinds.map((k) => (
                                <span key={k} className="rounded bg-muted px-1.5 py-0.5 text-[11px]">
                                  {kindLabel(k)}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right font-mono">{c.searches.toLocaleString()}</td>
                          <td className="px-3 py-2 text-right font-mono">{c.identities.toLocaleString()}</td>
                          <td className="px-3 py-2 text-right">{c.zero_result > 0 ? c.zero_result.toLocaleString() : "—"}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Conditions per search</CardTitle>
                <CardDescription>How many active conditions a search combines.</CardDescription>
              </CardHeader>
              <CardContent>
                <CategoryBarChart
                  data={toRows(data.result_settings.condition_count)}
                  categoryKey="label"
                  series={[{ key: "searches", label: "Searches", color: COLORS.primary }]}
                />
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Presets</CardTitle>
                <CardDescription>Which preset the conditions started from, and whether it was edited before searching.</CardDescription>
              </CardHeader>
              <CardContent>
                <CategoryBarChart
                  horizontal
                  stacked
                  data={data.presets.map((p) => ({ preset: presetLabel(p.preset), as_is: p.as_is, modified: p.modified }))}
                  categoryKey="preset"
                  series={[
                    { key: "as_is", label: "As is", color: COLORS.primary },
                    { key: "modified", label: "Edited", color: COLORS.secondary },
                  ]}
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Sort by</CardTitle>
                <CardDescription>How results were ranked.</CardDescription>
              </CardHeader>
              <CardContent>
                <CategoryBarChart
                  horizontal
                  data={toRows(data.result_settings.sort, sortLabel)}
                  categoryKey="label"
                  series={[{ key: "searches", label: "Searches", color: COLORS.primary }]}
                />
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Result settings</CardTitle>
                <CardDescription>Max results and minimum spacing between results (defaults 20 and 500).</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4 sm:grid-cols-2">
                <ValueList title="Max results" rows={data.result_settings.max_results} />
                <ValueList title="Min spacing (blocks)" rows={data.result_settings.min_spacing} />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Own locations per search</CardTitle>
                <CardDescription>Number of anchor locations listed (used by &ldquo;Near my locations&rdquo;).</CardDescription>
              </CardHeader>
              <CardContent>
                <CategoryBarChart
                  data={toRows(data.result_settings.anchor_count)}
                  categoryKey="label"
                  series={[{ key: "searches", label: "Searches", color: COLORS.primary }]}
                />
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Run time</CardTitle>
                <CardDescription>
                  Completed searches by worker run time. Cancelled searches waited {fmtMs(data.performance.avg_wait_before_cancel_ms)} on
                  average before giving up.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <CategoryBarChart
                  data={toRows(data.performance.elapsed_buckets)}
                  categoryKey="label"
                  series={[{ key: "searches", label: "Searches", color: COLORS.done }]}
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Estimate accuracy</CardTitle>
                <CardDescription>
                  Actual run time vs the estimate shown before clicking Search
                  {data.performance.estimate.avg_actual_over_estimate != null
                    ? ` (on average ${data.performance.estimate.avg_actual_over_estimate.toFixed(2)}× the estimate's midpoint)`
                    : ""}
                  .
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <CategoryBarChart
                  horizontal
                  labelWidth={110}
                  data={[
                    { label: "Faster", searches: data.performance.estimate.faster },
                    { label: "Within range", searches: data.performance.estimate.within },
                    { label: "Slower", searches: data.performance.estimate.slower },
                  ]}
                  categoryKey="label"
                  series={[{ key: "searches", label: "Searches", color: COLORS.secondary }]}
                />
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
                  <dt className="text-muted-foreground">Searches that downloaded data</dt>
                  <dd className="text-right font-mono">{data.performance.searches_with_downloads.toLocaleString()}</dd>
                  <dt className="text-muted-foreground">Avg download (when downloading)</dt>
                  <dd className="text-right font-mono">{fmtBytes(data.performance.avg_download_bytes_when_downloading)}</dd>
                  <dt className="text-muted-foreground">Avg earlier runs on the device</dt>
                  <dd className="text-right font-mono">
                    {data.performance.avg_device_runs != null ? data.performance.avg_device_runs.toFixed(1) : "—"}
                  </dd>
                </dl>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Condition cost &amp; selectivity</CardTitle>
              <CardDescription>
                Per search step: how much of the remaining area it keeps and how long it takes (completed searches).
              </CardDescription>
            </CardHeader>
            <CardContent className="overflow-x-auto p-0">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Step</th>
                    <th className="px-3 py-2">Phase</th>
                    <th className="px-3 py-2 text-right">Runs</th>
                    <th className="px-3 py-2 text-right">Area kept</th>
                    <th className="px-3 py-2 text-right">Avg time</th>
                    <th className="px-3 py-2 text-right">Avg prep</th>
                  </tr>
                </thead>
                <tbody>
                  {data.performance.steps.length === 0 ? (
                    <EmptyRow colSpan={6} />
                  ) : (
                    [...data.performance.steps]
                      .sort((a, b) => (b.avg_ms ?? 0) + (b.avg_prep_ms ?? 0) - ((a.avg_ms ?? 0) + (a.avg_prep_ms ?? 0)))
                      .map((s) => (
                        <tr key={`${s.kind}-${s.phase}`} className="border-t">
                          <td className="px-3 py-2">{stepLabel(s.kind)}</td>
                          <td className="px-3 py-2 text-xs text-muted-foreground">{PHASE_LABELS[s.phase] ?? s.phase}</td>
                          <td className="px-3 py-2 text-right font-mono">{s.runs.toLocaleString()}</td>
                          <td className="px-3 py-2 text-right">
                            {s.avg_pass_ratio != null ? pct(s.avg_pass_ratio, 1) : "—"}
                          </td>
                          <td className="px-3 py-2 text-right">{fmtMs(s.avg_ms)}</td>
                          <td className="px-3 py-2 text-right">{fmtMs(s.avg_prep_ms)}</td>
                        </tr>
                      ))
                  )}
                </tbody>
              </table>
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Results returned</CardTitle>
                <CardDescription>
                  Candidate locations per completed search (avg{" "}
                  {data.summary.avg_candidates != null ? data.summary.avg_candidates.toFixed(1) : "—"}).
                </CardDescription>
              </CardHeader>
              <CardContent>
                <CategoryBarChart
                  data={toRows(data.results.candidate_buckets)}
                  categoryKey="label"
                  series={[{ key: "searches", label: "Searches", color: COLORS.primary }]}
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Matching area (km²)</CardTitle>
                <CardDescription>
                  Total area that passed every condition (avg{" "}
                  {data.summary.avg_matched_area_km2 != null
                    ? `${data.summary.avg_matched_area_km2.toLocaleString(undefined, { maximumFractionDigits: 1 })} km²`
                    : "—"}
                  ).
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <CategoryBarChart
                  data={toRows(data.results.area_buckets)}
                  categoryKey="label"
                  series={[{ key: "searches", label: "Searches", color: COLORS.primary }]}
                />
                <div className="flex flex-wrap gap-1.5 text-[11px]">
                  {data.results.resolution.map((r) => (
                    <span key={`res-${r.value}`} className="rounded bg-muted px-1.5 py-0.5">
                      {r.value === "fine" ? "Refined (33 blocks)" : "Coarse (100 blocks)"} · {r.searches.toLocaleString()}
                    </span>
                  ))}
                  {data.results.warnings.map((w) => (
                    <span key={`warn-${w.value}`} className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-700 dark:text-amber-300">
                      {w.value} · {w.searches.toLocaleString()}
                    </span>
                  ))}
                </div>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Where</CardTitle>
              <CardDescription>
                Busiest {data.heatmap.cell_blocks.toLocaleString()}-block cells: where the top-10 results of each search
                land, and where people put their own locations.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 md:grid-cols-2">
              <CellList title="Result cells" rows={data.heatmap.candidates} />
              <CellList title="Own-location cells" rows={data.heatmap.anchors} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Most repeated searches</CardTitle>
              <CardDescription>Identical condition sets (same values, sort and locations) searched most often.</CardDescription>
            </CardHeader>
            <CardContent className="overflow-x-auto p-0">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 text-right">Searches</th>
                    <th className="px-3 py-2 text-right">People</th>
                    <th className="px-3 py-2">Conditions</th>
                    <th className="px-3 py-2">Sort</th>
                    <th className="px-3 py-2 text-right">Results</th>
                    <th className="px-3 py-2 text-right">Run time</th>
                  </tr>
                </thead>
                <tbody>
                  {data.top_searches.length === 0 ? (
                    <EmptyRow colSpan={6} />
                  ) : (
                    data.top_searches.map((s) => (
                      <tr key={s.signature} className="border-t align-top">
                        <td className="px-3 py-2 text-right font-mono">{s.searches.toLocaleString()}</td>
                        <td className="px-3 py-2 text-right font-mono">{s.identities.toLocaleString()}</td>
                        <td className="px-3 py-2">
                          <ConditionChips row={s} kindLabel={kindLabel} />
                          {(s.preset || s.anchor_count > 0) && (
                            <div className="mt-1 text-[11px] text-muted-foreground">
                              {s.preset ? `Preset: ${presetLabel(s.preset)}` : ""}
                              {s.preset && s.anchor_count > 0 ? " · " : ""}
                              {s.anchor_count > 0 ? `${s.anchor_count} own location${s.anchor_count === 1 ? "" : "s"}` : ""}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2 text-xs">{sortLabel(s.sort)}</td>
                        <td className="px-3 py-2 text-right">{s.candidate_count ?? "—"}</td>
                        <td className="px-3 py-2 text-right">{fmtMs(s.elapsed_ms)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </CardContent>
          </Card>

          {data.errors.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Errors</CardTitle>
                <CardDescription>Most frequent failure messages.</CardDescription>
              </CardHeader>
              <CardContent className="overflow-x-auto p-0">
                <table className="w-full text-sm">
                  <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2">Message</th>
                      <th className="px-3 py-2 text-right">Count</th>
                      <th className="px-3 py-2 text-right">Last seen</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.errors.map((e) => (
                      <tr key={e.message} className="border-t align-top">
                        <td className="px-3 py-2 font-mono text-[11px]">{e.message}</td>
                        <td className="px-3 py-2 text-right font-mono">{e.errors.toLocaleString()}</td>
                        <td className="px-3 py-2 text-right text-xs">{e.last_seen_at.slice(0, 16).replace("T", " ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

function EmptyRow({ colSpan }: { colSpan: number }) {
  return (
    <tr>
      <td colSpan={colSpan} className="px-3 py-4 text-center text-muted-foreground">
        No data in this window.
      </td>
    </tr>
  );
}

function ConditionChips({ row, kindLabel }: { row: SiteSearchTopRow; kindLabel: (k: string) => string }) {
  return (
    <div className="flex flex-wrap gap-1">
      {row.conditions.map((c, i) => {
        const { kind, ...params } = c;
        const parts: string[] = [];
        if ("min" in params || "max" in params) {
          const lo = params.min != null ? fmtParamValue(kind, "min", params.min) : "…";
          const hi = params.max != null ? fmtParamValue(kind, "max", params.max) : "…";
          parts.push(`${lo}–${hi}`);
        }
        for (const [key, value] of Object.entries(params)) {
          if (key === "min" || key === "max") continue;
          const shown = Array.isArray(value) ? value.join(", ") || "any" : fmtParamValue(kind, key, value);
          parts.push(`${PARAM_LABELS[key] ?? key}: ${shown}`);
        }
        return (
          <span key={i} className="rounded bg-muted px-1.5 py-0.5 text-[11px]" title={parts.join(" · ")}>
            <span className="font-medium">{kindLabel(kind)}</span>
            {parts.length > 0 && <span className="text-muted-foreground"> {parts.join(" · ")}</span>}
          </span>
        );
      })}
    </div>
  );
}

function ValueList({ title, rows }: { title: string; rows: SiteSearchValueCount[] }) {
  const total = rows.reduce((a, r) => a + r.searches, 0);
  return (
    <div>
      <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</div>
      {rows.length === 0 ? (
        <div className="text-sm text-muted-foreground">No data.</div>
      ) : (
        <ul className="space-y-1">
          {rows.slice(0, 10).map((r) => (
            <li key={r.value ?? "null"} className="flex items-center justify-between text-sm">
              <span className="font-mono">{r.value != null ? Number(r.value).toLocaleString() : "—"}</span>
              <span className="text-xs text-muted-foreground">
                {r.searches.toLocaleString()} · {pct(r.searches, total)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CellList({ title, rows }: { title: string; rows: Array<{ x: number; z: number; searches: number }> }) {
  return (
    <div>
      <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</div>
      {rows.length === 0 ? (
        <div className="text-sm text-muted-foreground">No data.</div>
      ) : (
        <ul className="space-y-1">
          {rows.slice(0, 15).map((r) => (
            <li key={`${r.x},${r.z}`} className="flex items-center justify-between text-sm">
              <span className="font-mono text-[11px] text-muted-foreground">
                ({r.x}, {r.z})
              </span>
              <span className="font-mono">{r.searches.toLocaleString()}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
