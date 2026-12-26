import { useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  XAxis,
  YAxis,
  Tooltip as ChartTooltip,
  ResponsiveContainer,
  CartesianGrid,
  ReferenceLine,
  Line,
} from "recharts";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { formatGears } from "@/lib/market/auction";
import { formatGameDate } from "@/lib/formatting/format-duration";
import { createLabelRealDateTick } from "../DualDateAxisTick";
import type { MarketTimePoint } from "@/models/auction";
import { formatListingDate } from "../VirtualTable";
import {
  GAME_MONTHS_PER_YEAR,
  GAME_DAYS_PER_MONTH,
  GAME_HOURS_PER_DAY,
} from "@/lib/constants/game-dates";
import { movingAverage } from "@/lib/market/chart";
import { recordMarketControl } from "@/lib/helpers/feature-analytics";

// The metrics a viewer can chart over in-game time. `gears` flags currency
// values so the axis/tooltip render with the gears formatter; `pct` flags a
// 0–1 ratio shown as a percentage.
interface MetricDef {
  key: string;
  label: string;
  color: string;
  /** Pull the per-bucket value from a time point (null = skip the point). */
  value: (p: MarketTimePoint) => number | null;
  gears?: boolean;
  pct?: boolean;
  /** Ratios can't be summed, so they're excluded from the cumulative view. */
  noCumulative?: boolean;
}

const METRICS: MetricDef[] = [
  {
    key: "gearsTraded",
    label: "Gears traded",
    color: "#f59e0b",
    value: (p) => p.gearsTraded,
    gears: true,
  },
  {
    key: "gearsRemoved",
    label: "Gears removed",
    color: "#dc2626",
    value: (p) => p.feesPaid + p.depositFeesPaid + p.deliveryFeesPaid,
    gears: true,
  },
  { key: "sold", label: "Items sold", color: "#10b981", value: (p) => p.sold },
  { key: "posted", label: "Auctions posted", color: "#3b82f6", value: (p) => p.posted },
  { key: "unitsSold", label: "Units sold", color: "#06b6d4", value: (p) => p.unitsSold },
  {
    key: "sellThrough",
    label: "Sell-through",
    color: "#8b5cf6",
    value: (p) => p.sellThrough,
    pct: true,
    noCumulative: true,
  },
  { key: "feesPaid", label: "Fees paid", color: "#ef4444", value: (p) => p.feesPaid, gears: true },
  {
    key: "depositFeesPaid",
    label: "Deposit fees",
    color: "#ec4899",
    value: (p) => p.depositFeesPaid,
    gears: true,
  },
  {
    key: "deliveryFeesPaid",
    label: "Delivery fees",
    color: "#84cc16",
    value: (p) => p.deliveryFeesPaid,
    gears: true,
  },
  {
    key: "uniqueSellers",
    label: "Sellers",
    color: "#f97316",
    value: (p) => p.uniqueSellers,
  },
  { key: "uniqueBuyers", label: "Active buyers", color: "#6366f1", value: (p) => p.uniqueBuyers },
  {
    key: "firstTimeSellers",
    label: "First-time sellers",
    color: "#14b8a6",
    value: (p) => p.firstTimeSellers,
  },
  {
    key: "firstTimeBuyers",
    label: "First-time buyers",
    color: "#d946ef",
    value: (p) => p.firstTimeBuyers,
  },
  { key: "missing", label: "Missing auctions", color: "#94a3b8", value: (p) => p.missing },
  { key: "unrecorded", label: "Unrecorded outcome", color: "#a3a3a3", value: (p) => p.unrecorded },
];

function compactNumber(v: number): string {
  if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (Math.abs(v) >= 1000) return `${Math.round(v / 1000)}k`;
  return String(Math.round(v));
}

// The in-game moment every seller becomes capped at 100 concurrent auctions
// (previously unlimited): year 11, month 12, day 1. Expressed as total in-game
// hours since world start to line up with the series' `gameHours`.
const AUCTION_LIMIT_GAME_HOURS =
  ((11 - 1) * GAME_MONTHS_PER_YEAR * GAME_DAYS_PER_MONTH + (12 - 1) * GAME_DAYS_PER_MONTH) *
  GAME_HOURS_PER_DAY;

export function MarketOverviewTrendsChart({
  series,
  recordingStart,
  realDateForGameHours,
}: {
  series: MarketTimePoint[];
  recordingStart?: number | null;
  /** Maps a bucket's in-game hours to a real-world date for the second x-axis
   *  line; omit to show in-game dates only. */
  realDateForGameHours?: (gameHours: number) => string | null;
}) {
  const [metricKey, setMetricKey] = useState(METRICS[0].key);
  const [cumulative, setCumulative] = useState(false);

  const metric = METRICS.find((m) => m.key === metricKey) ?? METRICS[0];
  const showCumulative = cumulative && !metric.noCumulative;
  const MOVING_AVERAGE_WINDOW = 21;

  const data = useMemo(() => {
    let running = 0;
    const ma = movingAverage(
      series.map((p) => metric.value(p) ?? 0),
      MOVING_AVERAGE_WINDOW,
    );
    return series.map((p) => {
      const raw = metric.value(p);
      let v = raw ?? 0;
      if (showCumulative) {
        running += v;
        v = running;
      }

      return {
        gameHours: p.gameHours,
        label: formatGameDate(p.gameHours),
        value: raw == null && !showCumulative ? null : v,
        ma: ma[series.indexOf(p)],
      };
    });
  }, [series, metric, showCumulative]);

  // Snap the real-world "started recording" moment onto the categorical
  // (monthly) x-axis by picking the bucket whose in-game clock is closest.
  const recordingLabel = useMemo(() => {
    if (recordingStart == null || series.length === 0) return null;
    let best = series[0];
    for (const p of series) {
      if (Math.abs(p.gameHours - recordingStart) < Math.abs(best.gameHours - recordingStart)) {
        best = p;
      }
    }
    return formatGameDate(best.gameHours);
  }, [recordingStart, series]);

  // Snap the 100-auction cap onto the categorical (monthly) x-axis by picking
  // the bucket whose in-game clock is closest, but only once the recorded
  // timeline actually spans that moment.
  const auctionLimitLabel = useMemo(() => {
    if (series.length === 0) return null;
    let minH = series[0].gameHours;
    let maxH = series[0].gameHours;
    let best = series[0];
    for (const p of series) {
      if (p.gameHours < minH) minH = p.gameHours;
      if (p.gameHours > maxH) maxH = p.gameHours;
      if (
        Math.abs(p.gameHours - AUCTION_LIMIT_GAME_HOURS) <
        Math.abs(best.gameHours - AUCTION_LIMIT_GAME_HOURS)
      ) {
        best = p;
      }
    }
    if (AUCTION_LIMIT_GAME_HOURS < minH || AUCTION_LIMIT_GAME_HOURS > maxH) return null;
    return formatGameDate(best.gameHours);
  }, [series]);

  const fmt = (v: number) =>
    metric.pct ? `${(v * 100).toFixed(0)}%` : metric.gears ? formatGears(v) : v.toLocaleString();

  // The x-axis plots the formatted `label`, so map each label back to its
  // in-game hours to resolve the real-world date shown beneath it.
  const renderXTick = useMemo(() => {
    if (!realDateForGameHours) return undefined;
    const labelToGameHours = new Map<string, number>();
    for (const p of series) labelToGameHours.set(formatGameDate(p.gameHours), p.gameHours);
    return createLabelRealDateTick(labelToGameHours, realDateForGameHours);
  }, [series, realDateForGameHours]);

  if (series.length === 0) {
    return (
      <Card>
        <CardContent className="py-8 text-center text-sm text-muted-foreground">
          Not enough dated auctions to chart market trends.
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardContent className="space-y-3 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="font-medium">Market trends</div>
            <p className="text-xs text-muted-foreground">
              {showCumulative ? "Cumulative" : "Per in-game month"}, by auction posting date.
            </p>
          </div>
          <Button
            size="sm"
            variant={showCumulative ? "default" : "outline"}
            disabled={metric.noCumulative}
            onClick={() => {
              recordMarketControl("overview", "trends.cumulative", cumulative ? "off" : "on");
              setCumulative((c) => !c);
            }}
            title={metric.noCumulative ? "Ratios can't be accumulated" : undefined}
          >
            {showCumulative ? "Cumulative" : "Per month"}
          </Button>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {METRICS.map((m) => (
            <Button
              key={m.key}
              size="sm"
              variant={m.key === metricKey ? "default" : "outline"}
              className="h-7 px-2.5 text-xs"
              onClick={() => {
                if (m.key !== metricKey) recordMarketControl("overview", "trends.metric", m.key);
                setMetricKey(m.key);
              }}
            >
              {m.label}
            </Button>
          ))}
        </div>

        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 4, right: 8, bottom: 24, left: 4 }}>
              <defs>
                <linearGradient id="trendFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={metric.color} stopOpacity={0.35} />
                  <stop offset="100%" stopColor={metric.color} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
              <XAxis
                dataKey="label"
                tick={renderXTick ?? { fontSize: 10 }}
                height={renderXTick ? 40 : undefined}
                interval="preserveStartEnd"
                minTickGap={28}
              />
              <YAxis
                tick={{ fontSize: 11 }}
                width={48}
                allowDecimals={metric.pct}
                domain={metric.pct ? [0, 1] : [0, "auto"]}
                ticks={metric.pct ? [0, 0.25, 0.5, 0.75, 1] : undefined}
                tickFormatter={(v: number) =>
                  metric.pct ? `${Math.round(v * 100)}%` : compactNumber(v)
                }
              />
              <ChartTooltip
                contentStyle={{
                  fontSize: 12,
                  background: "hsl(var(--popover))",
                  color: "hsl(var(--popover-foreground))",
                  border: "1px solid hsl(var(--border))",
                  borderRadius: 6,
                }}
                labelStyle={{ color: "hsl(var(--popover-foreground))" }}
                itemStyle={{ color: "hsl(var(--popover-foreground))" }}
                labelFormatter={(label, props) => {
                  const gameHours = props?.[0]?.payload?.gameHours;

                  const realDateLabel =
                    gameHours && realDateForGameHours
                      ? ` (${formatListingDate(realDateForGameHours(gameHours))})`
                      : "";
                  return `≈ ${label}${realDateLabel}`;
                }}
                formatter={(value, name) => {
                  if (name === "ma") {
                    return [fmt(Number(value)), `${MOVING_AVERAGE_WINDOW}-day Average`];
                  }
                  return [fmt(Number(value)), metric.label];
                }}
              />
              <Area
                type="monotone"
                dataKey="value"
                stroke={metric.color}
                strokeWidth={2}
                fill="url(#trendFill)"
                connectNulls
                dot={false}
                name={metric.label}
              />
              {/* Drawn last so it sits on top of the area fill. `currentColor`
                  (the inherited theme text color) keeps the line and its label
                  legible in both light and dark mode — CSS `var()` does NOT
                  resolve inside SVG presentation attributes, which is why a
                  `hsl(var(--…))` fill rendered black in dark mode. */}
              {recordingLabel != null && (
                <ReferenceLine
                  x={recordingLabel}
                  stroke="currentColor"
                  strokeDasharray="5 4"
                  strokeWidth={2}
                  ifOverflow="extendDomain"
                  label={{
                    value: "Started recording",
                    position: "insideTopRight",
                    fontSize: 10,
                    fill: "currentColor",
                  }}
                />
              )}
              {auctionLimitLabel != null && (
                <ReferenceLine
                  x={auctionLimitLabel}
                  stroke="#ef4444"
                  strokeDasharray="5 4"
                  strokeWidth={2}
                  ifOverflow="extendDomain"
                  label={{
                    value: "AH limit 100",
                    position: "insideTopRight",
                    fontSize: 10,
                    fill: "#ef4444",
                  }}
                />
              )}
              <ReferenceLine
                x={"Y13 M10 D1"}
                stroke="#ef4444"
                strokeDasharray="5 4"
                strokeWidth={2}
                ifOverflow="extendDomain"
                label={{
                  value: "TOPS Whitelist",
                  position: "insideTopRight",
                  fontSize: 10,
                  fill: "#ef4444",
                }}
              />
              {/* some kind of green line for whitelist removed */}
              <ReferenceLine
                x={"Y20 M1 D1"}
                stroke="#22c55e"
                strokeDasharray="5 4"
                strokeWidth={2}
                ifOverflow="extendDomain"
                label={{
                  value: "Whitelist removed",
                  position: "insideTopRight",
                  fontSize: 10,
                  fill: "#22c55e",
                }}
              />
              <Line
                type="monotone"
                dataKey="ma"
                stroke="currentColor"
                opacity={0.56}
                strokeDasharray="5 4"
                strokeWidth={2}
                dot={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </CardContent>
    </Card>
  );
}
