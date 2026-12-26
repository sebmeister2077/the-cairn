import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  adminUsage,
  type ItemSearchClickSource,
  type ItemSearchUsageAction,
  type UsageItemSearch,
} from "@/lib/helpers/api";
import { RARITY_LABELS } from "@/lib/market/item-sources";
import type { Rarity } from "@/models/item-sources";
import type { UsageSectionProps } from "@/pages/admin/AdminUsagePage";
import { ErrorMsg } from "../ErrorMsg";
import { ItemLink, ItemTable, ShareBars } from "../MarketUsageParts";
import { Loading } from "../Loading";
import { StatCard } from "../StatCard";
import { TimeSeriesChart } from "../TimeSeriesChart";

// ---------------------------------------------------------------------------
// Section: Item Search — market item search page (/market/items) usage.
// ---------------------------------------------------------------------------

const SERIES_LABELS: Record<ItemSearchUsageAction | "view", string> = {
  view: "Page views",
  search: "Searches",
  filter: "Filter changes",
  result_click: "Result clicks",
  recent_click: "Recently-viewed clicks",
  recent_clear: "Recently-viewed clears",
};

const SOURCE_LABELS: Record<ItemSearchClickSource, string> = {
  recent: "Recently viewed chip",
  search: "Result after typing a search",
  filter: "Result from a filtered list (no query)",
  browse: "Result from the default list",
};

const FILTER_LABELS: Record<string, string> = {
  custom_category: "Category",
  category: "In-game category",
  rarity: "Rarity",
  sort: "Sort by",
  sort_dir: "Sort direction",
};

const SORT_LABELS: Record<string, string> = {
  gears: "Gears traded",
  sold: "Units sold",
  listings: "Listings",
  views: "Most views",
  name: "Name",
  rarity: "Rarity",
};

function filterValueLabel(filter: string, value: string | null): string {
  if (value == null) return "—";
  if (value === "all") return "All (cleared)";
  if (filter === "sort") return SORT_LABELS[value] ?? value;
  if (filter === "sort_dir") return value === "asc" ? "Ascending" : "Descending";
  if (filter === "rarity") return RARITY_LABELS[value as Rarity] ?? value;
  return value;
}

function pct(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((part / whole) * 100)}%` : "—";
}

function Funnel({ data }: { data: UsageItemSearch }) {
  const { page_views: views, summary } = data;
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
      <StatCard
        label="Page views"
        value={views.count}
        hint={`${views.visitors.toLocaleString()} visitors`}
      />
      <StatCard
        label="Searches"
        value={summary.search.count}
        hint={`${summary.search.visitors.toLocaleString()} visitors · ${pct(summary.search.visitors, views.visitors)} of viewers`}
      />
      <StatCard
        label="Result clicks"
        value={summary.result_click.count}
        hint={`${summary.result_click.visitors.toLocaleString()} visitors · ${pct(summary.result_click.visitors, views.visitors)} of viewers`}
      />
      <StatCard
        label="Recently-viewed clicks"
        value={summary.recent_click.count}
        hint={`${summary.recent_click.visitors.toLocaleString()} visitors · ${pct(summary.recent_click.visitors, views.visitors)} of viewers`}
      />
      <StatCard
        label="Filter changes"
        value={summary.filter.count}
        hint={`${summary.filter.visitors.toLocaleString()} visitors`}
      />
    </div>
  );
}

function ClickSources({ data }: { data: UsageItemSearch }) {
  const maxPos = data.positions.reduce((m, p) => Math.max(m, p.search, p.browse), 0) || 1;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>How visitors open items</CardTitle>
          <CardDescription>
            Every click from this page towards an item page, by where it came from.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <ShareBars
            title="Clicks"
            emptyText="No item clicks in this window."
            rows={data.click_sources.map((s) => ({
              label: SOURCE_LABELS[s.source] ?? s.source,
              count: s.count,
            }))}
          />
          {data.click_sources.length > 0 && (
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-1.5 pr-4 font-medium">Source</th>
                  <th className="py-1.5 text-right font-medium tabular-nums">Visitors</th>
                </tr>
              </thead>
              <tbody>
                {data.click_sources.map((s) => (
                  <tr key={s.source} className="border-b last:border-0">
                    <td className="py-1 pr-4">{SOURCE_LABELS[s.source] ?? s.source}</td>
                    <td className="py-1 text-right tabular-nums">{s.visitors.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Clicked result position</CardTitle>
          <CardDescription>
            Row of the result list that was opened — with a typed query vs. browsing without one.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {data.positions.every((p) => p.search + p.browse === 0) ? (
            <div className="py-4 text-center text-sm text-muted-foreground">
              No result clicks in this window.
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex gap-4 text-xs text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <span className="inline-block size-2.5 rounded-sm bg-primary" /> With query
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="inline-block size-2.5 rounded-sm bg-muted-foreground/50" />{" "}
                  Browsing
                </span>
              </div>
              {data.positions.map((p) => (
                <div key={p.bucket} className="grid grid-cols-[3.5rem_1fr] items-center gap-2">
                  <span className="text-xs tabular-nums text-muted-foreground">#{p.bucket}</span>
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <div
                        className="h-2 rounded bg-primary"
                        style={{ width: `${(p.search / maxPos) * 100}%` }}
                      />
                      <span className="text-[10px] tabular-nums text-muted-foreground">
                        {p.search || ""}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <div
                        className="h-2 rounded bg-muted-foreground/50"
                        style={{ width: `${(p.browse / maxPos) * 100}%` }}
                      />
                      <span className="text-[10px] tabular-nums text-muted-foreground">
                        {p.browse || ""}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function QueryTables({ data }: { data: UsageItemSearch }) {
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle>Top searches</CardTitle>
          <CardDescription>
            Settled queries (lower-cased). Clicks = results opened while that query was typed.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {data.top_queries.length === 0 ? (
            <div className="py-4 text-center text-sm text-muted-foreground">
              No searches in this window.
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">Query</th>
                  <th className="py-2 pr-4 text-right font-medium tabular-nums">Searches</th>
                  <th className="py-2 pr-4 text-right font-medium tabular-nums">Visitors</th>
                  <th className="py-2 pr-4 text-right font-medium tabular-nums">Avg results</th>
                  <th className="py-2 pr-4 text-right font-medium tabular-nums">Clicks</th>
                  <th className="py-2 text-right font-medium tabular-nums">Click-through</th>
                </tr>
              </thead>
              <tbody>
                {data.top_queries.map((r) => (
                  <tr key={r.q} className="border-b last:border-0">
                    <td className="py-1.5 pr-4 font-mono text-xs">{r.q}</td>
                    <td className="py-1.5 pr-4 text-right tabular-nums">
                      {r.count.toLocaleString()}
                    </td>
                    <td className="py-1.5 pr-4 text-right tabular-nums">
                      {r.visitors.toLocaleString()}
                    </td>
                    <td className="py-1.5 pr-4 text-right tabular-nums">
                      {r.avg_results != null ? r.avg_results.toLocaleString() : "—"}
                    </td>
                    <td className="py-1.5 pr-4 text-right tabular-nums">
                      {r.clicks.toLocaleString()}
                    </td>
                    <td className="py-1.5 text-right tabular-nums">{pct(r.clicks, r.count)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Searches with no results</CardTitle>
          <CardDescription>Queries that matched nothing — possible missing items or synonyms.</CardDescription>
        </CardHeader>
        <CardContent>
          {data.zero_result_queries.length === 0 ? (
            <div className="py-4 text-center text-sm text-muted-foreground">
              None in this window.
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">Query</th>
                  <th className="py-2 pr-4 text-right font-medium tabular-nums">Times</th>
                  <th className="py-2 text-right font-medium tabular-nums">Visitors</th>
                </tr>
              </thead>
              <tbody>
                {data.zero_result_queries.map((r) => (
                  <tr key={r.q} className="border-b last:border-0">
                    <td className="py-1.5 pr-4 font-mono text-xs">{r.q}</td>
                    <td className="py-1.5 pr-4 text-right tabular-nums">
                      {r.count.toLocaleString()}
                    </td>
                    <td className="py-1.5 text-right tabular-nums">
                      {r.visitors.toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function FilterUsage({ data }: { data: UsageItemSearch }) {
  const resets = data.filters
    .filter((f) => f.filter === "reset")
    .reduce((s, f) => s + f.count, 0);
  const kinds = Object.keys(FILTER_LABELS);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Filters & sorting</CardTitle>
        <CardDescription>
          Values people switch to. “All (cleared)” = filter set back to everything. Resets:{" "}
          {resets.toLocaleString()}.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 sm:grid-cols-2 lg:grid-cols-5">
        {kinds.map((kind) => (
          <ShareBars
            key={kind}
            title={FILTER_LABELS[kind]}
            emptyText="Not used in this window."
            rows={data.filters
              .filter((f) => f.filter === kind)
              .slice(0, 8)
              .map((f) => ({ label: filterValueLabel(kind, f.value), count: f.count }))}
          />
        ))}
      </CardContent>
    </Card>
  );
}

function describeRecent(r: UsageItemSearch["recent"][number]) {
  switch (r.action) {
    case "search":
      return (
        <>
          <span className="font-mono">{r.q}</span>
          {r.results != null && (
            <span className="text-muted-foreground"> · {r.results.toLocaleString()} results</span>
          )}
        </>
      );
    case "filter":
      return r.filter === "reset" ? (
        "Reset all filters"
      ) : (
        <>
          {FILTER_LABELS[r.filter ?? ""] ?? r.filter} →{" "}
          {filterValueLabel(r.filter ?? "", r.value)}
        </>
      );
    case "result_click":
    case "recent_click":
      return (
        <>
          {r.item_id != null ? <ItemLink id={r.item_id} name={r.item} /> : (r.item ?? "—")}
          {r.position != null && <span className="text-muted-foreground"> · #{r.position}</span>}
          {r.q && (
            <span className="text-muted-foreground">
              {" "}
              · for <span className="font-mono">{r.q}</span>
            </span>
          )}
        </>
      );
    case "recent_clear":
      return r.count != null ? `${r.count} item${r.count === 1 ? "" : "s"}` : "—";
    default:
      return "—";
  }
}

export function UsageItemSearchSection(props: UsageSectionProps) {
  const q = useQuery({
    queryKey: ["usage", "item-search", props.from, props.to, props.granularity],
    queryFn: ({ signal }) =>
      adminUsage.itemSearch(
        {
          from: props.from,
          to: props.to,
          granularity: props.granularity,
          top_limit: 20,
          recent_limit: 50,
        },
        signal,
      ),
  });

  const timeline = useMemo(
    () =>
      (q.data?.timeline ?? []).map((b) => ({
        bucket: b.bucket,
        series: SERIES_LABELS[b.series] ?? b.series,
        count: b.count,
      })),
    [q.data?.timeline],
  );

  if (q.isLoading) return <Loading />;
  if (q.isError || !q.data) return <ErrorMsg msg="Failed to load item search analytics." />;
  const data = q.data;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Item Search</CardTitle>
          <CardDescription>
            Usage of <span className="font-mono">/market/items</span>. A search is counted once per
            distinct query per visit, after typing pauses for a moment (queries restored from a
            previous visit aren't counted). Visitors = distinct API key, browser fingerprint or IP.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Funnel data={data} />
          <TimeSeriesChart
            data={timeline}
            xKey="bucket"
            yKey="count"
            seriesKey="series"
            granularity={props.granularity}
          />
        </CardContent>
      </Card>

      <ClickSources data={data} />
      <QueryTables data={data} />

      <div className="grid gap-4 lg:grid-cols-2">
        <ItemTable
          title="Opened from results"
          description="Items opened from the search / browse result list."
          rows={data.top_result_items}
        />
        <ItemTable
          title="Opened from Recently viewed"
          description="Items opened via the “Recently viewed” chips."
          rows={data.top_recent_items}
        />
      </div>

      <FilterUsage data={data} />

      <Card>
        <CardHeader>
          <CardTitle>Recent activity</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-sm">
              <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">When</th>
                  <th className="px-3 py-2">Action</th>
                  <th className="px-3 py-2">Details</th>
                  <th className="px-3 py-2">User</th>
                </tr>
              </thead>
              <tbody>
                {data.recent.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-3 py-4 text-center text-muted-foreground">
                      No item search activity in this window.
                    </td>
                  </tr>
                ) : (
                  data.recent.map((r, i) => (
                    <tr key={`${r.created_at}-${i}`} className="border-t">
                      <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">
                        {new Date(r.created_at).toLocaleString()}
                      </td>
                      <td className="px-3 py-2">{SERIES_LABELS[r.action] ?? r.action}</td>
                      <td className="px-3 py-2 text-xs">{describeRecent(r)}</td>
                      <td className="px-3 py-2 text-xs">{r.actor ?? "—"}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
