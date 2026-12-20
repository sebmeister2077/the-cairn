import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { adminUsage } from "@/lib/helpers/api";
import { Loading } from "@/components/usage/Loading";
import { ErrorMsg } from "@/components/usage/ErrorMsg";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectTrigger, SelectValue, SelectItem, SelectContent } from "@/components/ui/select";
import { TimeSeriesChart } from "@/components/usage/TimeSeriesChart";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { setAdminActivityActor } from "@/store/slices/adminUsageFilters";
import type { UsageSectionProps } from "@/pages/admin/AdminUsagePage";

// ---------------------------------------------------------------------------
// Section: Admin activity — bucketed counts + recent table.
// ---------------------------------------------------------------------------

const ALL_ADMINS = "__all__";

function actorLabel(id: string, displayName: string | null | undefined): string {
  const short = id.slice(0, 8);
  return displayName ? `${displayName} (${short})` : short;
}

export function AdminActivitySection(props: UsageSectionProps) {
  const dispatch = useAppDispatch();
  const actor = useAppSelector((s) => s.adminUsageFilters.adminActivityActor);

  const q = useQuery({
    queryKey: ["usage", "admin", props.from, props.to, props.granularity, actor],
    queryFn: ({ signal }) =>
      adminUsage.adminActivity(
        {
          from: props.from,
          to: props.to,
          granularity: props.granularity,
          limit_recent: 50,
          actor_api_key_id: actor,
        },
        signal,
      ),
    placeholderData: keepPreviousData,
  });

  if (q.isLoading) return <Loading />;
  if (q.isError || !q.data) return <ErrorMsg msg="Failed to load admin activity." />;

  const actors = q.data.actors ?? [];
  const nameById = new Map(actors.map((a) => [a.actor_api_key_id, a.display_name]));
  // Keep a persisted selection visible even if that admin has no events in the current window.
  const options =
    actor && !nameById.has(actor)
      ? [{ actor_api_key_id: actor, display_name: null, count: 0 }, ...actors]
      : actors;
  const setActor = (id: string | null) => dispatch(setAdminActivityActor(id));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor="admin-activity-actor" className="text-xs text-muted-foreground">
            Admin
          </Label>
          <Select
            id="admin-activity-actor"
            value={actor ?? ALL_ADMINS}
            onValueChange={(v) => setActor(!v || v === ALL_ADMINS ? null : String(v))}
          >
            <SelectTrigger className="h-9 min-w-60 rounded-md border bg-background px-2 text-sm">
              <SelectValue>
                {(value) =>
                  !value || value === ALL_ADMINS
                    ? "All admins"
                    : actorLabel(String(value), nameById.get(String(value)))
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_ADMINS}>All admins</SelectItem>
              {options.map((a) => (
                <SelectItem key={a.actor_api_key_id} value={a.actor_api_key_id}>
                  <span className="font-mono text-xs">
                    {actorLabel(a.actor_api_key_id, a.display_name)}
                  </span>
                  <span className="ml-2 text-muted-foreground tabular-nums">{a.count}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {actor && (
          <Button variant="outline" size="sm" onClick={() => setActor(null)}>
            Clear filter
          </Button>
        )}
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Admin actions over time</CardTitle>
        </CardHeader>
        <CardContent>
          <TimeSeriesChart
            data={q.data.buckets}
            xKey="bucket"
            yKey="count"
            seriesKey="action"
            stacked
            granularity={props.granularity}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Recent admin actions</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-muted-foreground border-b">
              <tr>
                <th className="py-2 pr-4">When</th>
                <th className="py-2 pr-4">Action</th>
                <th className="py-2 pr-4">Admin</th>
                <th className="py-2 pr-4">Target / metadata</th>
              </tr>
            </thead>
            <tbody>
              {q.data.recent.map((r) => (
                <tr key={r.id} className="border-b last:border-b-0">
                  <td className="py-2 pr-4 whitespace-nowrap tabular-nums">
                    {new Date(r.created_at).toLocaleString()}
                  </td>
                  <td className="py-2 pr-4 font-mono">{r.action}</td>
                  <td className="py-2 pr-4 font-mono text-xs">
                    {r.actor_api_key_id ? (
                      <button
                        type="button"
                        className="underline decoration-dotted underline-offset-2 hover:text-primary"
                        title={
                          actor === r.actor_api_key_id
                            ? `${r.actor_api_key_id} — click to clear filter`
                            : `${r.actor_api_key_id} — click to filter by this admin`
                        }
                        onClick={() =>
                          setActor(actor === r.actor_api_key_id ? null : r.actor_api_key_id)
                        }
                      >
                        {actorLabel(r.actor_api_key_id, nameById.get(r.actor_api_key_id))}
                      </button>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="py-2 pr-4 font-mono text-xs break-all">
                    {r.metadata ? JSON.stringify(r.metadata) : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}
