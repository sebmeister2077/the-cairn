import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";

import { GuideStatsCard } from "@/components/admin/usage/GuideStatsCard";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { StatCard } from "@/components/usage/StatCard";
import { TimeSeriesChart } from "@/components/usage/TimeSeriesChart";
import {
  adminUsage,
  type GroupingFileUsageAction,
  type UsageGranularity,
} from "@/lib/helpers/api";
import {
  TL_GROUPINGS_GUIDE_ID,
  TL_GROUPINGS_GUIDE_STEPS,
  type TLGroupingsGuideStepKey,
} from "@/lib/routing/tl-groupings-guide";

const ACTION_LABELS: Record<GroupingFileUsageAction, string> = {
  export: "Export",
  import: "Import",
  import_invalid: "Invalid import",
};

const GUIDE_STEP_LABELS: Record<TLGroupingsGuideStepKey, string> = {
  intro: "What are TL groupings?",
  create: "Make your own",
  show: "Show them on the map",
  library: "Community library",
  files: "Backup & share",
};

/**
 * Admin usage tab for TL groupings: the onboarding-guide funnel plus file
 * import/export activity (groupings live in the browser, so these client
 * events are the only signal for the backup/share flow).
 */
export function GroupingsSection(props: { from: string; to: string; granularity: UsageGranularity }) {
  const q = useQuery({
    queryKey: ["usage", "groupings", props.from, props.to, props.granularity],
    queryFn: ({ signal }) =>
      adminUsage.groupings(
        { from: props.from, to: props.to, granularity: props.granularity, recent_limit: 50 },
        signal,
      ),
  });

  const timeline = useMemo(
    () =>
      (q.data?.timeline ?? []).map((b) => ({
        bucket: b.bucket,
        series: ACTION_LABELS[b.series] ?? b.series,
        count: b.count,
      })),
    [q.data?.timeline],
  );

  const stepLabels = TL_GROUPINGS_GUIDE_STEPS.map((s) => GUIDE_STEP_LABELS[s.key]);

  return (
    <div className="space-y-4">
      <GuideStatsCard
        from={props.from}
        to={props.to}
        granularity={props.granularity}
        guideId={TL_GROUPINGS_GUIDE_ID}
        title="Groupings guide"
        stepLabels={stepLabels}
      />

      <Card>
        <CardHeader>
          <CardTitle>Import & export</CardTitle>
          <CardDescription>
            File backups from the groupings drawer. “Groupings” is the number of groupings in the
            exported/imported files.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {q.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading…
            </div>
          ) : q.isError || !q.data ? (
            <div className="py-4 text-center text-sm text-red-600">
              Failed to load import/export analytics.
            </div>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <StatCard
                  label="Exports"
                  value={q.data.summary.export.count.toLocaleString()}
                  hint={`${q.data.summary.export.visitors} visitors · ${q.data.summary.export.groupings} groupings`}
                />
                <StatCard
                  label="Imports"
                  value={q.data.summary.import.count.toLocaleString()}
                  hint={`${q.data.import_modes.merge} merge · ${q.data.import_modes.replace} replace · ${q.data.summary.import.groupings} groupings`}
                />
                <StatCard
                  label="Invalid import files"
                  value={q.data.summary.import_invalid.count.toLocaleString()}
                  hint={`${q.data.summary.import_invalid.visitors} visitors`}
                />
              </div>

              <TimeSeriesChart
                data={timeline}
                xKey="bucket"
                yKey="count"
                seriesKey="series"
                granularity={props.granularity}
              />

              <div className="overflow-x-auto rounded-md border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2">When</th>
                      <th className="px-3 py-2">Action</th>
                      <th className="px-3 py-2">Mode</th>
                      <th className="px-3 py-2 text-right">Groupings</th>
                      <th className="px-3 py-2">User</th>
                    </tr>
                  </thead>
                  <tbody>
                    {q.data.recent.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-3 py-4 text-center text-muted-foreground">
                          No import/export activity in this window.
                        </td>
                      </tr>
                    ) : (
                      q.data.recent.map((r, i) => (
                        <tr key={`${r.created_at}-${i}`} className="border-t">
                          <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">
                            {new Date(r.created_at).toLocaleString()}
                          </td>
                          <td className="px-3 py-2">{ACTION_LABELS[r.action] ?? r.action}</td>
                          <td className="px-3 py-2 text-xs text-muted-foreground">{r.mode ?? "—"}</td>
                          <td className="px-3 py-2 text-right font-mono">{r.count ?? "—"}</td>
                          <td className="px-3 py-2 text-xs">{r.actor ?? "—"}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
