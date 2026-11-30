import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { adminUsage, type UsageIdentityCounts } from "@/lib/helpers/api";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ErrorMsg } from "@/components/usage/ErrorMsg";
import { Loading } from "@/components/usage/Loading";
import { StatCard } from "@/components/usage/StatCard";
import { TimeSeriesChart } from "@/components/usage/TimeSeriesChart";
import { IDENTITY_OPTIONS, type UsageIdentity } from "@/components/usage/identity";
import type { UsageSectionProps } from "@/pages/admin/AdminUsagePage";

// ---------------------------------------------------------------------------
// Section: Identities — how many real users? Keys vs IPs vs fingerprints vs
// merged clusters, plus the keys that look like the same browser.
// ---------------------------------------------------------------------------

const SERIES: { identity: UsageIdentity; field: keyof UsageIdentityCounts; label: string }[] = [
  { identity: "api_key", field: "keys", label: "API keys" },
  { identity: "ip", field: "ips", label: "IPs" },
  { identity: "fingerprint", field: "fingerprints", label: "Fingerprints" },
  { identity: "merged", field: "merged", label: "Estimated users" },
];

function fmtDate(value: string | null): string {
  return value ? new Date(value).toLocaleDateString() : "—";
}

export function IdentitiesSection(props: UsageSectionProps) {
  const identity = props.identity ?? "merged";
  const q = useQuery({
    queryKey: ["usage", "identities", props.from, props.to, props.granularity],
    queryFn: ({ signal }) =>
      adminUsage.identities(
        { from: props.from, to: props.to, granularity: props.granularity, limit: 20 },
        signal,
      ),
  });

  // "Merged" compares all four lines; any other choice shows that line only.
  const visible = useMemo(
    () => (identity === "merged" ? SERIES : SERIES.filter((s) => s.identity === identity)),
    [identity],
  );
  const chartRows = useMemo(
    () =>
      (q.data?.timeline ?? []).flatMap((b) =>
        visible.map((s) => ({ bucket: b.bucket, series: s.label, count: b[s.field] })),
      ),
    [q.data, visible],
  );

  if (q.isLoading) return <Loading />;
  if (q.isError || !q.data) return <ErrorMsg msg="Failed to load identity analytics." />;
  const d = q.data;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {SERIES.map((s) => (
          <StatCard
            key={s.field}
            label={`Distinct ${s.label.toLowerCase()}`}
            value={d.totals[s.field]}
            hint={IDENTITY_OPTIONS.find((o) => o.value === s.identity)?.hint}
          />
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Distinct users over time</CardTitle>
          <CardDescription>
            Estimated users merge API keys seen in the same browser (same fingerprint, or same
            hardware on the same IP). IP alone never merges anyone. Fingerprints are only collected
            from visitors who accepted analytics consent (and on every key claim)
            {d.data_since ? <> — data since {fmtDate(d.data_since)}</> : <> — no data yet</>}.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <TimeSeriesChart
            data={chartRows}
            xKey="bucket"
            yKey="count"
            seriesKey="series"
            granularity={props.granularity}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Same browser, several keys</CardTitle>
          <CardDescription>
            Clusters of API keys that resolve to one browser — typically users who clear their
            storage and claim a new key each time. Review before acting: identical devices can
            collide.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {d.clusters.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">
              No multi-key browsers in this window.
            </p>
          ) : (
            <ul className="divide-y text-sm">
              {d.clusters.map((c) => (
                <li key={c.keys.map((k) => k.api_key_id).join(",")} className="py-2 space-y-1">
                  <div className="text-xs text-muted-foreground">
                    {c.keys.length} keys · {c.fingerprints} fingerprint(s)
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {c.keys.map((k) => (
                      <Badge
                        key={k.api_key_id}
                        variant={k.revoked ? "outline" : "secondary"}
                        title={`Created ${fmtDate(k.created_at)} · last used ${fmtDate(k.last_used_at)}`}
                      >
                        {k.display_name ?? k.name ?? k.api_key_id.slice(0, 8)}
                        {k.revoked && " (revoked)"}
                      </Badge>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Fingerprints by number of keys</CardTitle>
        </CardHeader>
        <CardContent>
          {d.top_fingerprints.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">
              No fingerprint used more than one key in this window.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground border-b">
                    <th className="py-2 pr-4 font-medium">Fingerprint</th>
                    <th className="py-2 pr-4 font-medium tabular-nums text-right">Keys</th>
                    <th className="py-2 pr-4 font-medium tabular-nums text-right">IPs</th>
                    <th className="py-2 pr-4 font-medium tabular-nums text-right">Requests</th>
                    <th className="py-2 pr-4 font-medium">First seen</th>
                    <th className="py-2 font-medium">Last seen</th>
                  </tr>
                </thead>
                <tbody>
                  {d.top_fingerprints.map((f) => (
                    <tr key={f.fp} className="border-b">
                      <td className="py-2 pr-4 font-mono text-xs">{f.fp}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{f.keys}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{f.ips}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{f.hits.toLocaleString()}</td>
                      <td className="py-2 pr-4">{fmtDate(f.first_seen)}</td>
                      <td className="py-2">{fmtDate(f.last_seen)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
