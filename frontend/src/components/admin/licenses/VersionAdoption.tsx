import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { LoadingRow } from "@/components/other/LoadingRow";
import { useDateFormat } from "@/hooks/useDateFormat";
import type { LicenseStats, LicenseVersionStatus } from "@/lib/helpers/api";
import { pct, VERSION_STATUS_META, VERSION_STATUS_ORDER } from "@/components/admin/licenses/version";
import { Link } from "react-router-dom";
import { Activity, Layers } from "lucide-react";

/** Horizontal stacked bar of version statuses. */
export function AdoptionBar({
  counts,
  className = "h-2",
}: {
  counts: Record<LicenseVersionStatus, number>;
  className?: string;
}) {
  const total = VERSION_STATUS_ORDER.reduce((s, k) => s + (counts[k] ?? 0), 0);
  return (
    <div className={`flex w-full overflow-hidden rounded-full bg-muted ${className}`}>
      {total > 0 &&
        VERSION_STATUS_ORDER.map((k) =>
          counts[k] > 0 ? (
            <div
              key={k}
              className={VERSION_STATUS_META[k].bar}
              style={{ width: `${(counts[k] / total) * 100}%` }}
              title={`${VERSION_STATUS_META[k].label}: ${counts[k]}`}
            />
          ) : null,
        )}
    </div>
  );
}

function windowText(days: number): string {
  return days === 1 ? "last 24 hours" : `last ${days} days`;
}

/** Machines (and keys) seen in the window, split latest vs older. */
export function AdminLicensesAdoptionCard({
  stats,
  isLoading,
}: {
  stats: LicenseStats | undefined;
  isLoading: boolean;
}) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Activity className="size-4" /> Version adoption
        </CardTitle>
        <CardDescription>
          Client version each machine reported on its last check-in
          {stats ? `, ${windowText(stats.window_days)}` : ""}.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading || !stats ? (
          <LoadingRow />
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-md border px-3 py-2">
                <div className="text-muted-foreground">Latest version</div>
                <div className="font-mono text-base font-semibold">
                  {stats.latest_version ? `v${stats.latest_version}` : "—"}
                </div>
                <div className="text-muted-foreground">
                  {stats.latest_version_source === "build"
                    ? "current published build"
                    : stats.latest_version_source === "observed"
                      ? "newest seen (no build published)"
                      : "nothing published or seen"}
                </div>
              </div>
              <div className="rounded-md border px-3 py-2">
                <div className="text-muted-foreground">Min supported</div>
                <div className="font-mono text-base font-semibold">
                  {stats.min_supported_version ? `v${stats.min_supported_version}` : "none"}
                </div>
                <div className="text-muted-foreground">
                  {stats.min_supported_version ? "older clients refuse to start" : "all allowed"}
                </div>
              </div>
            </div>

            <AdoptionBreakdown
              title="Machines"
              counts={stats.adoption}
              total={stats.machines.seen_in_window}
            />
            <AdoptionBreakdown
              title="License keys"
              counts={stats.adoption_licenses}
              total={stats.machines.licenses_seen_in_window}
              note="A key with machines on different versions counts in each group."
            />

            <p className="text-xs text-muted-foreground">
              Publish builds and change the minimum on{" "}
              <Link to="/manage/program-downloads?tab=release" className="underline">
                Program downloads
              </Link>
              .
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function AdoptionBreakdown({
  title,
  counts,
  total,
  note,
}: {
  title: string;
  counts: Record<LicenseVersionStatus, number>;
  total: number;
  note?: string;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-medium">{title}</span>
        <span className="text-muted-foreground">{total} seen</span>
      </div>
      <AdoptionBar counts={counts} className="h-3" />
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
        {VERSION_STATUS_ORDER.map((k) => (
          <div key={k} className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5">
              <span className={`size-2 rounded-full ${VERSION_STATUS_META[k].bar}`} />
              {VERSION_STATUS_META[k].label}
            </span>
            <span className="tabular-nums text-muted-foreground">
              {counts[k] ?? 0}
              {total > 0 ? ` · ${pct(counts[k] ?? 0, total)}%` : ""}
            </span>
          </div>
        ))}
      </div>
      {note && <p className="text-[11px] text-muted-foreground">{note}</p>}
    </div>
  );
}

/** Per-version breakdown of machines seen in the window (newest version first). */
export function AdminLicensesVersionsCard({
  stats,
  isLoading,
}: {
  stats: LicenseStats | undefined;
  isLoading: boolean;
}) {
  const { formatDate } = useDateFormat();
  const versions = stats?.versions ?? [];
  const total = stats?.machines.seen_in_window ?? 0;

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Layers className="size-4" /> Versions in use
        </CardTitle>
        <CardDescription>
          {stats
            ? `${versions.length} version${versions.length === 1 ? "" : "s"} across ${total} machine${total === 1 ? "" : "s"}, ${windowText(stats.window_days)}.`
            : "Versions reported by active machines."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <LoadingRow />
        ) : versions.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">No machines checked in.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Version</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Machines</TableHead>
                <TableHead className="text-right">Keys</TableHead>
                <TableHead className="w-1/4">Share</TableHead>
                <TableHead>Last seen</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {versions.map((v) => {
                const meta = VERSION_STATUS_META[v.status];
                const share = pct(v.machines, total);
                return (
                  <TableRow key={v.version ?? "__unknown"}>
                    <TableCell className="font-mono">
                      {v.version ? `v${v.version}` : "not reported"}
                      {v.version && v.version === stats?.latest_version && (
                        <Badge variant="outline" className="ml-2">
                          current
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className={meta.badge}>
                        {meta.label}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{v.machines}</TableCell>
                    <TableCell className="text-right tabular-nums">{v.licenses}</TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                          <div className={`h-full ${meta.bar}`} style={{ width: `${share}%` }} />
                        </div>
                        <span className="w-9 text-right text-xs tabular-nums text-muted-foreground">
                          {share}%
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {formatDate(v.last_seen)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
