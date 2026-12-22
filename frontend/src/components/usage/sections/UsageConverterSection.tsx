import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { INSIGHTS_WINDOWS } from "@/hooks/useMarketInsights";
import {
  adminUsage,
  type ConverterUsageAction,
  type UsageConverter,
  type UsageConverterItemRow,
} from "@/lib/helpers/api";
import { formatGears } from "@/lib/market/auction";
import type { UsageSectionProps } from "@/pages/admin/AdminUsagePage";
import { ErrorMsg } from "../ErrorMsg";
import { Loading } from "../Loading";
import { StatCard } from "../StatCard";
import { TimeSeriesChart } from "../TimeSeriesChart";

// ---------------------------------------------------------------------------
// Section: Converter — market Item Converter (/market/converter) usage.
// ---------------------------------------------------------------------------

const SERIES_LABELS: Record<ConverterUsageAction | "view", string> = {
  view: "Page views",
  convert: "Conversions",
  quick_pick: "Popular-target picks",
  swap: "Swaps",
  shared_open: "Shared-link opens",
};

const BASIS_LABELS: Record<string, string> = {
  weighted: "Quantity-weighted",
  median: "Median",
  mean: "Average",
  p25: "Cheap (p25)",
  p75: "Premium (p75)",
};

const WINDOW_LABELS: Record<string, string> = Object.fromEntries(
  INSIGHTS_WINDOWS.map((w) => [w.key, w.label]),
);

function pct(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((part / whole) * 100)}%` : "—";
}

function ItemLink({ id, name }: { id: number; name: string | null }) {
  return (
    <Link to={`/market/items/${id}`} className="hover:underline">
      {name ?? `#${id}`}
    </Link>
  );
}

function ItemTable(props: { title: string; description: string; rows: UsageConverterItemRow[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{props.title}</CardTitle>
        <CardDescription>{props.description}</CardDescription>
      </CardHeader>
      <CardContent>
        {props.rows.length === 0 ? (
          <div className="py-4 text-center text-sm text-muted-foreground">No data in this window.</div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="py-2 pr-4 font-medium">Item</th>
                <th className="py-2 pr-4 text-right font-medium tabular-nums">Times</th>
                <th className="py-2 text-right font-medium tabular-nums">Visitors</th>
              </tr>
            </thead>
            <tbody>
              {props.rows.map((r) => (
                <tr key={r.item_id} className="border-b last:border-0">
                  <td className="py-1.5 pr-4">
                    <ItemLink id={r.item_id} name={r.name} />
                  </td>
                  <td className="py-1.5 pr-4 text-right tabular-nums">{r.count.toLocaleString()}</td>
                  <td className="py-1.5 text-right tabular-nums">{r.visitors.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}

/** Horizontal share bars for a small categorical breakdown. */
function ShareBars(props: { title: string; rows: Array<{ label: string; count: number }> }) {
  const total = props.rows.reduce((s, r) => s + r.count, 0);
  const max = props.rows.reduce((m, r) => Math.max(m, r.count), 0) || 1;
  return (
    <div className="space-y-2">
      <div className="text-sm font-medium">{props.title}</div>
      {props.rows.length === 0 ? (
        <div className="text-xs text-muted-foreground">No conversions in this window.</div>
      ) : (
        props.rows.map((r) => (
          <div key={r.label} className="space-y-0.5">
            <div className="flex justify-between text-xs">
              <span>{r.label}</span>
              <span className="tabular-nums text-muted-foreground">
                {r.count.toLocaleString()} · {pct(r.count, total)}
              </span>
            </div>
            <div className="h-2 rounded bg-muted">
              <div
                className="h-2 rounded bg-primary"
                style={{ width: `${(r.count / max) * 100}%` }}
              />
            </div>
          </div>
        ))
      )}
    </div>
  );
}

function Funnel({ data }: { data: UsageConverter }) {
  const { page_views: views, summary } = data;
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
      <StatCard
        label="Page views"
        value={views.count}
        hint={`${views.visitors.toLocaleString()} visitors`}
      />
      <StatCard
        label="Conversions"
        value={summary.convert.count}
        hint={`${summary.convert.visitors.toLocaleString()} visitors · ${pct(summary.convert.visitors, views.visitors)} of viewers`}
      />
      <StatCard
        label="Shared-link opens"
        value={summary.shared_open.count}
        hint={`${summary.shared_open.visitors.toLocaleString()} visitors`}
      />
      <StatCard
        label="Popular-target picks"
        value={summary.quick_pick.count}
        hint={`${summary.quick_pick.visitors.toLocaleString()} visitors`}
      />
      <StatCard
        label="Swaps"
        value={summary.swap.count}
        hint={`${summary.swap.visitors.toLocaleString()} visitors`}
      />
    </div>
  );
}

export function UsageConverterSection(props: UsageSectionProps) {
  const q = useQuery({
    queryKey: ["usage", "converter", props.from, props.to, props.granularity],
    queryFn: ({ signal }) =>
      adminUsage.converter(
        {
          from: props.from,
          to: props.to,
          granularity: props.granularity,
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
        series: SERIES_LABELS[b.series] ?? b.series,
        count: b.count,
      })),
    [q.data?.timeline],
  );

  if (q.isLoading) return <Loading />;
  if (q.isError || !q.data) return <ErrorMsg msg="Failed to load converter analytics." />;
  const data = q.data;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Item Converter</CardTitle>
          <CardDescription>
            Usage of <span className="font-mono">/market/converter</span>. A conversion is counted
            once per distinct item selection per visit, after the result has been on screen for a
            moment. Visitors = distinct API key, browser fingerprint or IP.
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

      <div className="grid gap-4 lg:grid-cols-2">
        <ItemTable
          title="Top targets"
          description="Items people convert into (the “You want” side)."
          rows={data.top_targets}
        />
        <ItemTable
          title="Top inputs"
          description="Items people put in their basket (the “You have” side)."
          rows={data.top_inputs}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Top conversion pairs</CardTitle>
          <CardDescription>
            Basket item → target. Multi-item baskets count once per item they contain.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {data.top_pairs.length === 0 ? (
            <div className="py-4 text-center text-sm text-muted-foreground">
              No conversions in this window.
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">From</th>
                  <th className="py-2 pr-4 font-medium">To</th>
                  <th className="py-2 pr-4 text-right font-medium tabular-nums">Times</th>
                  <th className="py-2 text-right font-medium tabular-nums">Visitors</th>
                </tr>
              </thead>
              <tbody>
                {data.top_pairs.map((p) => (
                  <tr key={`${p.from_id}-${p.to_id}`} className="border-b last:border-0">
                    <td className="py-1.5 pr-4">
                      <ItemLink id={p.from_id} name={p.from_name} />
                    </td>
                    <td className="py-1.5 pr-4">
                      <ItemLink id={p.to_id} name={p.to_name} />
                    </td>
                    <td className="py-1.5 pr-4 text-right tabular-nums">
                      {p.count.toLocaleString()}
                    </td>
                    <td className="py-1.5 text-right tabular-nums">
                      {p.visitors.toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Conversion settings</CardTitle>
            <CardDescription>How conversions were set up when they were recorded.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-6 sm:grid-cols-3">
            <ShareBars
              title="Basket size"
              rows={data.basket_sizes.map((b) => ({
                label: b.lines >= 5 ? "5+ items" : `${b.lines} item${b.lines === 1 ? "" : "s"}`,
                count: b.count,
              }))}
            />
            <ShareBars
              title="Price basis"
              rows={data.bases.map((b) => ({ label: BASIS_LABELS[b.value] ?? b.value, count: b.count }))}
            />
            <ShareBars
              title="Time range"
              rows={data.windows.map((w) => ({
                label: WINDOW_LABELS[w.value] ?? w.value,
                count: w.count,
              }))}
            />
          </CardContent>
        </Card>
        <ItemTable
          title="Popular-target picks"
          description="Clicks on the “Popular targets” quick-pick buttons."
          rows={data.top_quick_picks}
        />
      </div>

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
                  <th className="px-3 py-2">Have</th>
                  <th className="px-3 py-2">Want</th>
                  <th className="px-3 py-2 text-right">Value</th>
                  <th className="px-3 py-2">Basis · range</th>
                  <th className="px-3 py-2">User</th>
                </tr>
              </thead>
              <tbody>
                {data.recent.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-3 py-4 text-center text-muted-foreground">
                      No converter activity in this window.
                    </td>
                  </tr>
                ) : (
                  data.recent.map((r, i) => (
                    <tr key={`${r.created_at}-${i}`} className="border-t">
                      <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">
                        {new Date(r.created_at).toLocaleString()}
                      </td>
                      <td className="px-3 py-2">{SERIES_LABELS[r.action] ?? r.action}</td>
                      <td className="px-3 py-2 text-xs">{r.have.length ? r.have.join(", ") : "—"}</td>
                      <td className="px-3 py-2 text-xs">{r.want ?? "—"}</td>
                      <td className="px-3 py-2 text-right font-mono text-xs">
                        {r.gears != null ? formatGears(r.gears) : "—"}
                      </td>
                      <td className="px-3 py-2 text-xs text-muted-foreground">
                        {r.basis || r.window
                          ? [
                              r.basis ? (BASIS_LABELS[r.basis] ?? r.basis) : null,
                              r.window ? (WINDOW_LABELS[r.window] ?? r.window) : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")
                          : "—"}
                      </td>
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
