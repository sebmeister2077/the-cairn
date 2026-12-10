import { useState } from "react";
import { Link } from "react-router-dom";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  CATEGORY_OVERLAY_COLORS,
  categoryHasTrend,
} from "@/components/market/price-index/overlays";
import {
  PARTIAL_DOT,
  PARTIAL_SUFFIX,
  periodRow,
  splitPartialPoint,
  type PeriodRow,
} from "@/components/market/price-index/periods";
import { PeriodTooltip } from "@/components/market/price-index/PeriodTooltip";
import { formatGears } from "@/lib/market/auction";
import type {
  PriceIndexCategory,
  PriceIndexCategoryItem,
  PriceIndexCategoryPoint,
} from "@/models/auction";
import { cn } from "@/lib/helpers/utils";

const CATEGORY_LINE_COLOR = "#3b82f6";

export function MarketPriceIndexCategoryBreakdown({
  categories,
  chartColors,
  onToggleChart,
}: {
  categories: PriceIndexCategory[];
  /** Categories currently drawn on the main chart, mapped to their line color. */
  chartColors: Map<string, string>;
  onToggleChart: (category: string, on: boolean) => void;
}) {
  const chartFull = chartColors.size >= CATEGORY_OVERLAY_COLORS.length;
  const INITIAL = 15;
  const [showAll, setShowAll] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const visible = showAll ? categories : categories.slice(0, INITIAL);

  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <Card>
      <CardContent className="py-4">
        <div className="mb-1 font-medium">Which goods moved the most</div>
        <p className="mb-3 text-sm text-muted-foreground">
          Price change by type of item, from the start of tracking to now. Sorted by how much of the
          market they make up. The item count shows how many products back each figure — categories
          with only one or two are rougher estimates. Open a category to see its average price over
          time, or tick it to draw it on the chart above next to the whole market.
        </p>
        <ul className="divide-y divide-border text-sm">
          {visible.sortBy(["gearsTraded"], false).map((c) => {
            const open = expanded.has(c.category);
            const color = chartColors.get(c.category);
            const onChart = color !== undefined;
            const canChart = categoryHasTrend(c);
            console.log(c.items);
            return (
              <li key={c.category}>
                <div className="flex items-center gap-2">
                  <Checkbox
                    checked={onChart}
                    onCheckedChange={(on) => onToggleChart(c.category, on)}
                    disabled={!onChart && (!canChart || chartFull)}
                    aria-label={`Show ${c.category} on the price chart`}
                    title={
                      onChart
                        ? "Remove from chart"
                        : !canChart
                          ? "Not enough sales to chart this category"
                          : chartFull
                            ? `Up to ${CATEGORY_OVERLAY_COLORS.length} categories can be compared at once`
                            : "Show on chart"
                    }
                    style={onChart ? { backgroundColor: color, borderColor: color } : undefined}
                    className="data-checked:text-white cursor-pointer"
                  />
                  <button
                    type="button"
                    onClick={() => toggle(c.category)}
                    aria-expanded={open}
                    className="flex min-w-0 flex-1 items-center justify-between gap-3 py-1.5 text-left hover:bg-muted/50"
                  >
                    <span className="flex items-center gap-1.5">
                      <ChevronRight open={open} />
                      <span className="capitalize">{c.category}</span>
                    </span>
                    <span className="flex items-center gap-3 tabular-nums">
                      <span className="text-xs text-muted-foreground min-w-14">
                        {c.salesCount?.toLocaleString() ?? " - "} sale
                        {c.salesCount === 1 ? "" : "s"}
                      </span>
                      <span className="text-xs text-muted-foreground min-w-18">
                        {formatGears(c.gearsTraded)} traded
                      </span>
                      <span className="text-xs text-muted-foreground min-w-14">
                        {c.basketItems} item{c.basketItems === 1 ? "" : "s"}
                      </span>
                      <Pill pct={c.inflationPct} />
                    </span>
                  </button>
                </div>
                <div
                  className="grid transition-[grid-template-rows] duration-300 ease-out"
                  style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
                  aria-hidden={!open}
                  inert={!open}
                >
                  <div className="overflow-hidden">
                    <CategoryPriceChart points={c.priceTrend} />
                    {c.items && c.items.length > 0 && <CategoryItems items={c.items} />}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        {categories.length > INITIAL && (
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="mt-3 text-sm text-primary hover:underline"
          >
            {showAll ? "Show fewer" : `Show all ${categories.length} categories`}
          </button>
        )}
      </CardContent>
    </Card>
  );
}

function CategoryItems({ items }: { items: PriceIndexCategoryItem[] }) {
  return (
    <div className="pb-3 pl-5">
      <div className="mb-1.5 text-xs text-muted-foreground">
        {items.length === 1 ? "The item" : `The ${items.length} items`} behind this figure — the
        ones sold often enough both at the start and recently to compare prices. Biggest by gears
        traded first.
      </div>
      <ul className="grid gap-x-6 sm:grid-cols-2 text-xs">
        {items.map((it) => (
          <li key={it.itemId} className="flex items-center justify-between gap-3 py-0.5">
            <Link
              to={`/market/items/${it.itemId}`}
              className="min-w-0 truncate hover:underline"
              title={it.name}
            >
              {it.name || `Item ${it.itemId}`}
            </Link>
            <span className="flex shrink-0 items-center gap-3 tabular-nums">
              <span className="text-muted-foreground">{formatGears(it.gears)}</span>
              <Pill pct={it.inflationPct} className="min-w-16 text-right" />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CategoryPriceChart({ points }: { points: PriceIndexCategoryPoint[] }) {
  const rows: PeriodRow[] = (points ?? []).map((p) => ({
    ...periodRow(p),
    index: p.index,
    basketItems: p.basketItems,
    sales: p.sales,
  }));
  splitPartialPoint(rows, ["index"]);
  const hasPartial = rows[rows.length - 1]?.partial ?? false;
  const hasData = rows.length >= 2;

  return (
    <div className="pb-3 pt-1 pl-5">
      <div className="mb-2 text-xs text-muted-foreground">
        Price index (100 = category prices at the start of tracking)
      </div>
      {hasData ? (
        <ResponsiveContainer width="100%" height={180}>
          <LineChart data={rows} margin={{ top: 8, right: 12, bottom: 4, left: 4 }}>
            <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
            <XAxis dataKey="date" tick={{ fontSize: 11 }} />
            <YAxis
              tick={{ fontSize: 11 }}
              width={40}
              domain={["dataMin - 5", "dataMax + 5"]}
              tickFormatter={(v: number) => String(Math.round(v))}
            />
            <ReferenceLine y={100} strokeDasharray="4 4" className="stroke-muted-foreground" />
            <ChartTooltip
              content={(p) => (
                <PeriodTooltip
                  active={p.active}
                  payload={p.payload}
                  lines={[
                    {
                      key: "index",
                      name: "Price index",
                      color: CATEGORY_LINE_COLOR,
                      format: (v, row) =>
                        `${v.toFixed(1)} · ${row.basketItems ?? 0} item${row.basketItems === 1 ? "" : "s"}`,
                    },
                  ]}
                />
              )}
            />
            {hasPartial && (
              <Line
                dataKey={"index" + PARTIAL_SUFFIX}
                stroke={CATEGORY_LINE_COLOR}
                strokeWidth={2}
                strokeDasharray="5 4"
                dot={PARTIAL_DOT}
                activeDot={false}
                isAnimationActive={false}
              />
            )}
            <Line
              dataKey="index"
              stroke={CATEGORY_LINE_COLOR}
              strokeWidth={2}
              dot={{ r: 2 }}
              connectNulls
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      ) : (
        <p className="py-6 text-center text-xs text-muted-foreground">
          Not enough sales to chart a price trend for this category.
        </p>
      )}
    </div>
  );
}

function ChevronRight({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn(
        "shrink-0 text-muted-foreground transition-transform duration-200",
        open && "rotate-90",
      )}
      aria-hidden="true"
    >
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

function Pill({ pct, className }: { pct: number; className?: string }) {
  const up = pct >= 0;
  return (
    <span
      className={cn(
        "min-w-20",
        up ? "text-rose-600 dark:text-rose-400" : "text-emerald-600 dark:text-emerald-400",
        className,
      )}
    >
      {up ? "▲" : "▼"} {up ? "+" : ""}
      {pct.toFixed(1)}%
    </span>
  );
}
