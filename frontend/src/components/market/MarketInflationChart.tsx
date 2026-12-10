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
import type { PriceIndexTrendPoint } from "@/models/auction";

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

const MARKET_COLOR = "#f59e0b";

type Row = {
  date: string;
  index: number;
  band: [number, number];
  basketItems: number;
} & Record<`cat${number}`, number | undefined>;

// The chart shows the price level relative to the start of recording
// (100 = "prices when tracking began") inside a shaded 95% confidence band, with
// a dashed baseline at 100 so "above the line = pricier". Selected categories are
// drawn on top; they share the same fortnightly bins and base of 100, so they're
// merged into the market rows by `binIndex`.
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
  const rows: Row[] = trend.map((p) => {
    const row = {
      date: shortDate(p.startUtc),
      index: p.index,
      band: [p.ciLow, p.ciHigh],
      basketItems: p.basketItems,
    } as Row;
    overlayByBin.forEach((m, i) => {
      row[`cat${i}`] = m.get(p.binIndex);
    });
    return row;
  });

  return (
    <Card>
      <CardContent className="py-4">
        <div className="mb-1 font-medium">Price level over time</div>
        <p className="mb-3 text-sm text-muted-foreground">
          100 = average prices when tracking began. Higher means things cost more Rusty Gears. The
          shaded area is how uncertain each point is. Tick categories below to compare them with the
          whole market.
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
              contentStyle={{ fontSize: 12 }}
              labelClassName="text-foreground"
              formatter={(value, name) => {
                if (Array.isArray(value)) {
                  return [`${value[0]} – ${value[1]}`, name];
                }
                return [value as number, name];
              }}
            />
            <Area
              dataKey="band"
              name="Likely range"
              stroke="none"
              fill={MARKET_COLOR}
              fillOpacity={0.15}
              isAnimationActive={false}
            />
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
