import {
  Area,
  ComposedChart,
  Line,
  XAxis,
  YAxis,
  Tooltip as ChartTooltip,
  ResponsiveContainer,
  CartesianGrid,
  ReferenceLine,
} from "recharts";
import { X } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import type { CategoryOverlay } from "@/components/market/price-index/overlays";
import {
  PARTIAL_DOT,
  PARTIAL_SUFFIX,
  periodRow,
  splitPartialPoint,
  type PeriodRow,
} from "@/components/market/price-index/periods";
import { PeriodTooltip } from "@/components/market/price-index/PeriodTooltip";
import type { PriceIndexTrendPoint } from "@/models/auction";

const MARKET_COLOR = "#f59e0b";

// The chart shows the price level relative to the start of recording
// (100 = "prices when tracking began") inside a shaded 95% confidence band, with
// a dashed baseline at 100 so "above the line = pricier". Selected categories are
// drawn on top; they share the same fortnightly bins and base of 100, so they're
// merged into the market rows by `binIndex`. The newest, still-filling period is
// drawn as a dashed segment ending in a hollow dot.
export function MarketInflationChart({
  trend,
  overlays = [],
  onRemoveOverlay,
}: {
  trend: PriceIndexTrendPoint[];
  overlays?: CategoryOverlay[];
  onRemoveOverlay?: (category: string) => void;
}) {
  if (trend.length < 2) return null;
  const overlayByBin = overlays.map(
    (o) => new Map(o.points.map((p) => [p.binIndex, p.index] as const)),
  );
  const rows: PeriodRow[] = trend.map((p) => {
    const row: PeriodRow = {
      ...periodRow(p),
      index: p.index,
      band: [p.ciLow, p.ciHigh],
      basketItems: p.basketItems,
    };
    overlayByBin.forEach((m, i) => {
      row[`cat${i}`] = m.get(p.binIndex);
    });
    return row;
  });
  const tooltipLines = [
    { key: "index", name: "Whole market", color: MARKET_COLOR },
    ...overlays.map((o, i) => ({ key: `cat${i}`, name: o.category, color: o.color })),
  ];
  splitPartialPoint(
    rows,
    tooltipLines.map((l) => l.key),
  );
  const hasPartial = rows[rows.length - 1].partial;

  return (
    <Card>
      <CardContent className="py-4">
        <div className="mb-1 font-medium">Price level over time</div>
        <p className="mb-3 text-sm text-muted-foreground">
          100 = average prices when tracking began. Higher means things cost more Rusty Gears. The
          shaded area is how uncertain each point is. Each point covers two weeks and is dated by
          when they end{hasPartial ? "; the dashed end is the current two weeks so far" : ""}. Tick
          categories below to compare them with the whole market.
        </p>
        {/* Always rendered at a fixed height (scrolls instead of wrapping) so
            adding or removing categories never shifts the chart. */}
        <ul
          className="mb-2 flex h-8 items-start gap-2 overflow-x-auto overflow-y-hidden whitespace-nowrap text-xs [scrollbar-width:thin]"
          aria-label="Lines on the chart"
        >
          <li className="flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-border px-2">
            <Swatch color={MARKET_COLOR} />
            Whole market
          </li>
          {overlays.map((o) => (
            <li
              key={o.category}
              className="flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-border pl-2 pr-1"
            >
              <Swatch color={o.color} />
              <span className="capitalize">{o.category}</span>
              {onRemoveOverlay && (
                <button
                  type="button"
                  onClick={() => onRemoveOverlay(o.category)}
                  aria-label={`Remove ${o.category} from chart`}
                  className="rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="size-3" />
                </button>
              )}
            </li>
          ))}
        </ul>
        <ResponsiveContainer width="100%" height={280}>
          <ComposedChart data={rows} margin={{ top: 8, right: 12, bottom: 4, left: 4 }}>
            <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
            <XAxis dataKey="date" tick={{ fontSize: 12 }} />
            <YAxis
              tick={{ fontSize: 12 }}
              domain={["dataMin - 5", "dataMax + 5"]}
              tickFormatter={(v: number) => String(Math.round(v))}
            />
            <ReferenceLine y={100} strokeDasharray="4 4" className="stroke-muted-foreground" />
            <ChartTooltip
              content={(p) => (
                <PeriodTooltip
                  active={p.active}
                  payload={p.payload}
                  lines={tooltipLines}
                  footer={(row) => {
                    const band = row.band as [number, number] | undefined;
                    return band ? `Market likely range ${band[0]} – ${band[1]}` : null;
                  }}
                />
              )}
            />
            <Area
              dataKey="band"
              name="Likely range"
              stroke="none"
              fill={MARKET_COLOR}
              fillOpacity={0.15}
              isAnimationActive={false}
            />
            {hasPartial &&
              tooltipLines.map((s) => (
                <Line
                  key={s.key + PARTIAL_SUFFIX}
                  dataKey={s.key + PARTIAL_SUFFIX}
                  stroke={s.color}
                  strokeWidth={2}
                  strokeDasharray="5 4"
                  dot={PARTIAL_DOT}
                  activeDot={false}
                  legendType="none"
                  isAnimationActive={false}
                />
              ))}
            <Line
              dataKey="index"
              name="Whole market"
              stroke={MARKET_COLOR}
              strokeWidth={2}
              dot={{ r: 3 }}
              isAnimationActive={false}
            />
            {overlays.map((o, i) => (
              <Line
                key={o.category}
                dataKey={`cat${i}`}
                name={o.category}
                stroke={o.color}
                strokeWidth={2}
                dot={{ r: 2 }}
                connectNulls
                isAnimationActive={false}
              />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </CardContent>
    </Card>
  );
}

function Swatch({ color }: { color: string }) {
  return (
    <span
      className="inline-block size-2.5 shrink-0 rounded-full"
      style={{ backgroundColor: color }}
      aria-hidden="true"
    />
  );
}
