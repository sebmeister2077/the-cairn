import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { StatCard } from "@/components/usage/StatCard";
import { TimeSeriesChart } from "@/components/usage/TimeSeriesChart";
import { adminUsage, type GuideUsageAction, type UsageGranularity } from "@/lib/helpers/api";

const SERIES_LABELS: Record<GuideUsageAction, string> = {
  shown: "Shown",
  completed: "Completed",
  skipped: "Skipped",
};

function pct(numerator: number, denominator: number): string {
  if (denominator <= 0) return "—";
  return `${Math.round((numerator / denominator) * 100)}%`;
}

interface GuideStatsCardProps {
  from: string;
  to: string;
  granularity: UsageGranularity;
  /** Telemetry id of the guide (`metadata.guide_id` on `guide.*` events). */
  guideId: string;
  title: string;
  /** Human labels for each step, in order; used for the "where people skip" chart. */
  stepLabels?: readonly string[];
}

/**
 * Funnel for one onboarding guide: how often it was shown, completed, skipped
 * or abandoned, on which step people skip, and a timeline. Reusable for any
 * guide that reports `guide.*` usage events.
 */
export function GuideStatsCard({
  from,
  to,
  granularity,
  guideId,
  title,
  stepLabels,
}: GuideStatsCardProps) {
  const q = useQuery({
    queryKey: ["usage", "guides", from, to, granularity, guideId],
    queryFn: ({ signal }) => adminUsage.guides({ from, to, granularity, guide_id: guideId }, signal),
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

  const row = q.data?.by_guide.find((g) => g.guide_id === guideId);
  const shown = row?.shown ?? 0;
  const completed = row?.completed ?? 0;
  const skipped = row?.skipped ?? 0;
  const unfinished = Math.max(0, shown - completed - skipped);

  const skipSteps = useMemo(() => {
    const counts = new Map((q.data?.skip_steps ?? []).map((s) => [s.step, s.count]));
    const maxStep = Math.max(stepLabels?.length ?? 0, ...counts.keys(), 0);
    return Array.from({ length: maxStep }, (_, i) => ({
      step: i + 1,
      label: stepLabels?.[i] ?? `Step ${i + 1}`,
      count: counts.get(i + 1) ?? 0,
    }));
  }, [q.data?.skip_steps, stepLabels]);
  const maxSkip = Math.max(1, ...skipSteps.map((s) => s.count));

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>
          “Shown” counts every start — automatically on first open, or re-opened via the help
          button. “Not finished” means the drawer was closed mid-guide (it shows again next time).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {q.isLoading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </div>
        ) : q.isError || !q.data ? (
          <div className="py-4 text-center text-sm text-red-600">Failed to load guide analytics.</div>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard
                label="Shown"
                value={shown.toLocaleString()}
                hint={`${row?.shown_auto ?? 0} first-open · ${row?.shown_manual ?? 0} re-opened · ${row?.visitors_shown ?? 0} visitors`}
              />
              <StatCard
                label="Completed"
                value={completed.toLocaleString()}
                hint={`${pct(completed, shown)} of shown · ${row?.visitors_completed ?? 0} visitors`}
              />
              <StatCard
                label="Skipped"
                value={skipped.toLocaleString()}
                hint={`${pct(skipped, shown)} of shown · ${row?.visitors_skipped ?? 0} visitors`}
              />
              <StatCard
                label="Not finished"
                value={unfinished.toLocaleString()}
                hint={`${pct(unfinished, shown)} of shown`}
              />
            </div>

            <div className="space-y-2">
              <p className="text-sm font-medium">Where people skip</p>
              {skipSteps.length === 0 || skipped === 0 ? (
                <p className="text-sm text-muted-foreground">No skips in this window.</p>
              ) : (
                <ul className="space-y-1.5">
                  {skipSteps.map((s) => (
                    <li key={s.step} className="grid grid-cols-[minmax(0,14rem)_1fr_3rem] items-center gap-2 text-sm">
                      <span className="truncate text-muted-foreground" title={s.label}>
                        {s.step}. {s.label}
                      </span>
                      <span className="h-2.5 rounded-full bg-muted">
                        <span
                          className="block h-full rounded-full bg-amber-500"
                          style={{ width: `${(s.count / maxSkip) * 100}%` }}
                        />
                      </span>
                      <span className="text-right font-mono tabular-nums">{s.count}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-2">
              <p className="text-sm font-medium">Over time</p>
              <TimeSeriesChart
                data={timeline}
                xKey="bucket"
                yKey="count"
                seriesKey="series"
                granularity={granularity}
              />
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
