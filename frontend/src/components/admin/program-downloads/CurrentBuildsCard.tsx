import { LoadingRow } from "@/components/other/LoadingRow";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { HelpTip } from "@/components/ui/help-tip";
import { OS_PLATFORMS } from "@/components/admin/program-downloads/VersionGateCard";
import {
  adminGetProgramBuilds,
  adminListProgramBuilds,
  type ProgramBuild,
} from "@/lib/helpers/api";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Package } from "lucide-react";
import { useState } from "react";
import { useDateFormat } from "@/hooks/useDateFormat";
import { formatBytes } from "@/lib/formatting/format-bytes";

export function AdminProgramDownloadsCurrentBuildsCard() {
  const { formatDate } = useDateFormat();
  const [showHistory, setShowHistory] = useState(true);
  const builds = useQuery({
    queryKey: ["admin-program-builds"],
    queryFn: adminGetProgramBuilds,
  });
  const history = useQuery({
    queryKey: ["admin-program-build-history"],
    queryFn: () => adminListProgramBuilds({ limit: 30 }),
    enabled: showHistory,
  });

  const byPlatform = builds.data?.builds ?? {};

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Package className="size-4" /> Current builds
          <HelpTip text="Builds are published automatically by deploy/publish.ps1 — there is no manual upload. Each platform keeps one current build; superseded binaries are purged from storage while their version history is kept for auditing." />
        </CardTitle>
        <CardDescription>Published automatically by the deploy script.</CardDescription>
      </CardHeader>
      <CardContent className="@container space-y-3">
        {builds.isLoading ? (
          <LoadingRow />
        ) : (
          <div className="grid grid-cols-1 gap-2 @sm:grid-cols-2">
            {OS_PLATFORMS.map((p) => {
              const b = byPlatform[p.id] ?? null;
              return (
                <div key={p.id} className="rounded-md border px-3 py-2 text-sm">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium">{p.label}</span>
                    {b?.version_label && <Badge variant="secondary">{b.version_label}</Badge>}
                    {b ? (
                      <Badge variant="outline">{formatBytes(b.size_bytes)}</Badge>
                    ) : (
                      <Badge variant="destructive">not published</Badge>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {b ? `published ${formatDate(b.uploaded_at)}` : "no build yet"}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <button
          type="button"
          className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          onClick={() => setShowHistory((v) => !v)}
        >
          {showHistory ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
          Version history
        </button>
        {showHistory && (
          <div className="max-h-96 space-y-1.5 overflow-y-auto pr-1">
            {history.isLoading ? (
              <LoadingRow text="Loading history…" />
            ) : (history.data?.builds ?? []).length === 0 ? (
              <p className="py-2 text-sm text-muted-foreground">No builds yet.</p>
            ) : (
              (history.data?.builds ?? []).map((b: ProgramBuild) => (
                <div key={b.id} className="rounded-md border px-3 py-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="flex items-center gap-2">
                      <Badge variant="outline">{b.platform}</Badge>
                      {b.version_label && <span className="font-medium">{b.version_label}</span>}
                      {b.is_current && <Badge variant="secondary">current</Badge>}
                      {b.r2_deleted && !b.is_current && (
                        <span className="text-muted-foreground">purged</span>
                      )}
                    </span>
                    <span className="text-muted-foreground">{formatBytes(b.size_bytes)}</span>
                  </div>
                  <div className="mt-0.5 flex items-center justify-between gap-2 flex-wrap text-muted-foreground">
                    <span>{formatDate(b.uploaded_at)}</span>
                    {b.sha256 && (
                      <span className="font-mono break-all">sha256 {b.sha256.slice(0, 16)}…</span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
