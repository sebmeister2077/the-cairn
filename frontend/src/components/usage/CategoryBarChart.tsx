import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useIsDarkTheme } from "@/components/usage/useIsDarkTheme";

export interface CategoryBarSeries {
  key: string;
  label: string;
  color: string;
}

interface CategoryBarChartProps {
  data: Array<Record<string, string | number | null>>;
  categoryKey: string;
  series: CategoryBarSeries[];
  stacked?: boolean;
  /** Horizontal bars with the categories down the left axis (good for long labels). */
  horizontal?: boolean;
  height?: number;
  /** Width reserved for category labels when `horizontal`. */
  labelWidth?: number;
  formatCategory?: (value: string) => string;
  formatValue?: (value: number) => string;
}

/** Bar chart over categories (not time buckets), one bar / stack segment per series. */
export function CategoryBarChart({
  data,
  categoryKey,
  series,
  stacked = false,
  horizontal = false,
  height,
  labelWidth = 150,
  formatCategory = (v) => v,
  formatValue = (v) => v.toLocaleString(),
}: CategoryBarChartProps) {
  const isDark = useIsDarkTheme();
  const total = data.reduce((acc, row) => acc + series.reduce((a, s) => a + Number(row[s.key] ?? 0), 0), 0);
  if (data.length === 0 || total === 0) {
    return <div className="py-8 text-center text-sm text-muted-foreground">No data in window.</div>;
  }
  const chartHeight = height ?? (horizontal ? Math.max(140, data.length * 28 + 48) : 240);
  const tooltipStyle = {
    fontSize: 12,
    background: "hsl(var(--popover))",
    color: "hsl(var(--popover-foreground))",
    border: "1px solid hsl(var(--border))",
    borderRadius: 6,
  } as const;
  const textStyle = { color: "hsl(var(--popover-foreground))" } as const;
  const axisTick = { fontSize: 11, fill: isDark ? "#cbd5e1" : "#475569" };

  return (
    <ResponsiveContainer width="100%" height={chartHeight}>
      <BarChart
        data={data}
        layout={horizontal ? "vertical" : "horizontal"}
        margin={{ top: 4, right: 12, bottom: 4, left: 4 }}
      >
        <CartesianGrid stroke={isDark ? "#1f2937" : "#e5e7eb"} horizontal={!horizontal} vertical={horizontal} />
        {horizontal ? (
          <>
            <XAxis type="number" tick={axisTick} allowDecimals={false} />
            <YAxis
              type="category"
              dataKey={categoryKey}
              tick={axisTick}
              width={labelWidth}
              interval={0}
              tickFormatter={(v) => formatCategory(String(v))}
            />
          </>
        ) : (
          <>
            <XAxis dataKey={categoryKey} tick={axisTick} interval={0} tickFormatter={(v) => formatCategory(String(v))} />
            <YAxis tick={axisTick} allowDecimals={false} width={44} />
          </>
        )}
        <Tooltip
          contentStyle={tooltipStyle}
          labelStyle={textStyle}
          itemStyle={textStyle}
          cursor={{ fill: isDark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.04)" }}
          labelFormatter={(v) => formatCategory(String(v))}
          formatter={(value, name) => [formatValue(Number(value)), name]}
        />
        {series.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} />}
        {series.map((s) => (
          <Bar key={s.key} dataKey={s.key} name={s.label} fill={s.color} stackId={stacked ? "stack" : undefined} />
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
}
