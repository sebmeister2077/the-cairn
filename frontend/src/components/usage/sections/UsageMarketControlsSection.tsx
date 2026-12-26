import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { INSIGHTS_WINDOWS } from "@/hooks/useMarketInsights";
import { adminUsage, type UsageMarketControls } from "@/lib/helpers/api";
import { formatGears } from "@/lib/market/auction";
import type { UsageSectionProps } from "@/pages/admin/AdminUsagePage";
import { ErrorMsg } from "../ErrorMsg";
import { ItemLink, ItemTable, ShareBars } from "../MarketUsageParts";
import { Loading } from "../Loading";
import { StatCard } from "../StatCard";
import { TimeSeriesChart } from "../TimeSeriesChart";

// ---------------------------------------------------------------------------
// Section: Market Overview charts (/market) and Market Insights
// (/market/insights) — which statistics / settings people actually use.
// ---------------------------------------------------------------------------

type MarketPage = UsageMarketControls["page"];

interface PageConfig {
  path: string;
  title: string;
  /** Widget id (control prefix) → label, in display order. */
  widgets: Record<string, string>;
  /** Every control the page can record, mirroring the backend allow-list. */
  controls: Record<string, string>;
}

const PAGES: Record<MarketPage, PageConfig> = {
  overview: {
    path: "/market",
    title: "Market Overview charts",
    widgets: { trends: "Market trends chart", wealth: "Wealth concentration chart" },
    controls: {
      "trends.metric": "Metric",
      "trends.cumulative": "Cumulative toggle",
      "wealth.window": "Time range",
      "wealth.mode": "Define elite by",
      "wealth.percent": "Top %",
      "wealth.threshold": "Net-worth threshold",
      "wealth.over_time_cumulative": "Over-time cumulative toggle",
      "wealth.roster": "Elite roster opened",
    },
  },
  insights: {
    path: "/market/insights",
    title: "Market Insights",
    widgets: {
      settings: "Page settings",
      economy: "Economy pie chart",
      highlight: "Highlight cards",
      filter: "Screener filters",
      screener: "Screener table",
    },
    controls: {
      "settings.window": "Time window",
      "settings.volume_mode": "Volume unit",
      "settings.price_mode": "Price basis",
      "economy.group_by": "Group by",
      "economy.category": "Category filter",
      "economy.drill": "Drill into category",
      "highlight.show_all": "“Show all” opened",
      "filter.q": "Search",
      "filter.custom_category": "Category",
      "filter.category": "In-game category",
      "filter.demand": "Demand",
      "filter.volatility": "Volatility",
      "filter.liquidity": "Liquidity",
      "filter.confidence": "Confidence",
      "filter.concentration": "Sellers",
      "filter.trend": "Trend",
      "filter.price": "Median/unit range",
      "filter.volume": "Volume range",
      "filter.sell_through": "Sell-through range",
      "filter.favorites_only": "Favorites only",
      "filter.shortage_only": "Shortages only",
      "filter.deals_only": "Deals available",
      "filter.upper_bound_unknown": "Unknown upper bound",
      "filter.external_trades": "Hide off-platform trades",
      "filter.reset": "Reset",
      "screener.sort": "Sort column",
      "screener.column": "Column shown / hidden",
      "screener.columns_reset": "Show all columns",
    },
  },
};

const ACTION_SERIES: Record<string, string> = {
  view: "Page views",
  item_open: "Item opens",
  export: "CSV exports",
};

const WINDOW_LABELS: Record<string, string> = Object.fromEntries(
  INSIGHTS_WINDOWS.map((w) => [w.key, w.label]),
);

const OPEN_SOURCE_LABELS: Record<string, string> = {
  screener: "Screener row",
  highlight: "Highlight card",
};

function pct(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((part / whole) * 100)}%` : "—";
}

function valueLabel(control: string, value: string | null): string {
  if (value == null) return "—";
  if (value === "on") return "On";
  if (value === "off") return "Off";
  if (control.endsWith(".window")) return WINDOW_LABELS[value] ?? value;
  if (control === "wealth.percent") return `${value}%`;
  if (control === "wealth.threshold") {
    const n = Number(value);
    return Number.isFinite(n) ? `≥ ${formatGears(n)}` : value;
  }
  if (control === "screener.sort") {
    const [key, dir] = value.split(":");
    return `${key} ${dir === "asc" ? "↑" : "↓"}`;
  }
  return value;
}

function ControlBreakdown({ data, config }: { data: UsageMarketControls; config: PageConfig }) {
  const byControl = new Map(data.controls.map((c) => [c.control, c] as const));
  const unused = Object.keys(config.controls).filter((c) => !byControl.has(c));
  return (
    <div className="space-y-4">
      {Object.entries(config.widgets).map(([widget, widgetLabel]) => {
        const rows = data.controls.filter((c) => c.control.split(".")[0] === widget);
        const total = rows.reduce((s, r) => s + r.count, 0);
        return (
          <Card key={widget}>
            <CardHeader>
              <CardTitle>{widgetLabel}</CardTitle>
              <CardDescription>
                {total.toLocaleString()} change{total === 1 ? "" : "s"} in this window.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {rows.length === 0 ? (
                <div className="py-2 text-sm text-muted-foreground">Not used in this window.</div>
              ) : (
                <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
                  {rows.map((c) => (
                    <div key={c.control} className="space-y-2">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-sm font-medium">
                          {config.controls[c.control] ?? c.control}
                        </span>
                        <span className="text-xs tabular-nums text-muted-foreground">
                          {c.count.toLocaleString()} · {c.visitors.toLocaleString()} visitor
                          {c.visitors === 1 ? "" : "s"}
                        </span>
                      </div>
                      {c.values.length > 0 && (
                        <ShareBars
                          title=""
                          rows={c.values.map((v) => ({
                            label: valueLabel(c.control, v.value),
                            count: v.count,
                          }))}
                        />
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        );
      })}
      {unused.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Never changed in this window:{" "}
          {unused.map((c) => config.controls[c] ?? c).join(", ")}.
        </p>
      )}
    </div>
  );
}

function ItemOpens({ data }: { data: UsageMarketControls }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>How items are opened</CardTitle>
          <CardDescription>
            Clicks from this page through to an item page, and which highlight card they came
            from.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-6 sm:grid-cols-2">
          <ShareBars
            title="Source"
            emptyText="No item opens in this window."
            rows={data.open_sources.map((s) => ({
              label: OPEN_SOURCE_LABELS[s.source] ?? s.source,
              count: s.count,
            }))}
          />
          <ShareBars
            title="Highlight card"
            emptyText="No highlight clicks in this window."
            rows={data.highlight_opens.map((h) => ({ label: h.detail, count: h.count }))}
          />
        </CardContent>
      </Card>
      <ItemTable
        title="Most opened items"
        description="Items opened from the screener or highlight cards."
        rows={data.top_opened_items}
      />
    </div>
  );
}

function describeRecent(r: UsageMarketControls["recent"][number], config: PageConfig) {
  if (r.action === "control") {
    const label = config.controls[r.control ?? ""] ?? r.control ?? "—";
    return r.value != null ? (
      <>
        {label} → {valueLabel(r.control ?? "", r.value)}
      </>
    ) : (
      label
    );
  }
  if (r.action === "item_open") {
    return (
      <>
        {r.item_id != null ? <ItemLink id={r.item_id} name={r.item} /> : (r.item ?? "—")}
        <span className="text-muted-foreground">
          {" "}
          · {OPEN_SOURCE_LABELS[r.source ?? ""] ?? r.source}
          {r.detail ? ` “${r.detail}”` : ""}
          {r.position != null ? ` #${r.position}` : ""}
        </span>
      </>
    );
  }
  return r.rows != null ? `${r.rows.toLocaleString()} rows` : "—";
}

export function UsageMarketControlsSection(props: UsageSectionProps & { page: MarketPage }) {
  const config = PAGES[props.page];
  const q = useQuery({
    queryKey: ["usage", "market-controls", props.page, props.from, props.to, props.granularity],
    queryFn: ({ signal }) =>
      adminUsage.marketControls(
        {
          page: props.page,
          from: props.from,
          to: props.to,
          granularity: props.granularity,
          values_limit: 10,
          top_limit: 15,
          recent_limit: 50,
        },
        signal,
      ),
  });

  const timeline = useMemo(
    () =>
      (q.data?.timeline ?? []).map((b) => ({
        bucket: b.bucket,
        series: ACTION_SERIES[b.series] ?? config.widgets[b.series] ?? b.series,
        count: b.count,
      })),
    [q.data?.timeline, config],
  );

  if (q.isLoading) return <Loading />;
  if (q.isError || !q.data) return <ErrorMsg msg="Failed to load market page analytics." />;
  const data = q.data;
  const views = data.page_views;
  const isInsights = props.page === "insights";

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>{config.title}</CardTitle>
          <CardDescription>
            Which statistics and settings visitors change on{" "}
            <span className="font-mono">{config.path}</span>. Sliders and text inputs are counted
            once they rest on a value for a moment. Visitors = distinct API key, browser
            fingerprint or IP.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className={`grid gap-3 sm:grid-cols-2 ${isInsights ? "lg:grid-cols-5" : "lg:grid-cols-3"}`}>
            <StatCard
              label="Page views"
              value={views.count}
              hint={`${views.visitors.toLocaleString()} visitors`}
            />
            <StatCard
              label="Visitors who interacted"
              value={data.interacted_visitors}
              hint={`${pct(data.interacted_visitors, views.visitors)} of viewers`}
            />
            <StatCard
              label="Setting changes"
              value={data.summary.control.count}
              hint={`${data.summary.control.visitors.toLocaleString()} visitors`}
            />
            {isInsights && (
              <>
                <StatCard
                  label="Item opens"
                  value={data.summary.item_open.count}
                  hint={`${data.summary.item_open.visitors.toLocaleString()} visitors · ${pct(data.summary.item_open.visitors, views.visitors)} of viewers`}
                />
                <StatCard
                  label="CSV exports"
                  value={data.summary.export.count}
                  hint={`${data.summary.export.visitors.toLocaleString()} visitors`}
                />
              </>
            )}
          </div>
          <TimeSeriesChart
            data={timeline}
            xKey="bucket"
            yKey="count"
            seriesKey="series"
            granularity={props.granularity}
          />
        </CardContent>
      </Card>

      {isInsights && <ItemOpens data={data} />}

      <ControlBreakdown data={data} config={config} />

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
                  <th className="px-3 py-2">Where</th>
                  <th className="px-3 py-2">Details</th>
                  <th className="px-3 py-2">User</th>
                </tr>
              </thead>
              <tbody>
                {data.recent.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-3 py-4 text-center text-muted-foreground">
                      No activity in this window.
                    </td>
                  </tr>
                ) : (
                  data.recent.map((r, i) => (
                    <tr key={`${r.created_at}-${i}`} className="border-t">
                      <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">
                        {new Date(r.created_at).toLocaleString()}
                      </td>
                      <td className="px-3 py-2 text-xs">
                        {r.action === "control"
                          ? (config.widgets[(r.control ?? "").split(".")[0]] ?? "—")
                          : (ACTION_SERIES[r.action] ?? r.action)}
                      </td>
                      <td className="px-3 py-2 text-xs">{describeRecent(r, config)}</td>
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
