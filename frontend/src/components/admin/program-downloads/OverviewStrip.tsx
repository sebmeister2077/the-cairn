import { OS_PLATFORMS } from "@/components/admin/program-downloads/VersionGateCard";
import { useDateFormat } from "@/hooks/useDateFormat";
import { formatBytes } from "@/lib/formatting/format-bytes";
import { adminGetProgramBuilds, adminGetProgramVersionGate } from "@/lib/helpers/api";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { type ReactNode } from "react";

export type AdminProgramDownloadsTabKey = "links" | "release";

/** At-a-glance summary of everything on the page, so nothing needs a scroll to check. */
export function AdminProgramDownloadsOverviewStrip({
  linksTotal,
  linksFiltered,
  onNavigate,
}: {
  linksTotal: number;
  linksFiltered: boolean;
  onNavigate: (tab: AdminProgramDownloadsTabKey) => void;
}) {
  const { formatDate } = useDateFormat();
  // Same query keys as the cards below, so these share the cache (no extra requests).
  const builds = useQuery({ queryKey: ["admin-program-builds"], queryFn: adminGetProgramBuilds });
  const gate = useQuery({
    queryKey: ["admin-program-version-gate"],
    queryFn: adminGetProgramVersionGate,
  });

  const byPlatform = builds.data?.builds ?? {};
  const g = gate.data;
  const loadingValue = <Loader2 className="my-1 size-4 animate-spin text-muted-foreground" />;

  return (
    <div className="grid grid-cols-2 gap-2 @xl/page:grid-cols-3 @3xl/page:grid-cols-5">
      <StatTile
        label={linksFiltered ? "Links (filtered)" : "Links"}
        value={linksTotal}
        hint="download links"
        onClick={() => onNavigate("links")}
      />
      {OS_PLATFORMS.map((p) => {
        const b = byPlatform[p.id] ?? null;
        return (
          <StatTile
            key={p.id}
            label={p.label}
            value={builds.isLoading ? loadingValue : b ? b.version_label || "—" : "not published"}
            hint={b ? `${formatBytes(b.size_bytes)} · ${formatDate(b.uploaded_at)}` : undefined}
            tone={!builds.isLoading && !b ? "warn" : "default"}
            onClick={() => onNavigate("release")}
          />
        );
      })}
      <StatTile
        label="Min supported version"
        value={gate.isLoading ? loadingValue : g?.min_supported_version || "none"}
        hint={g?.min_supported_version ? "older clients blocked" : "all versions allowed"}
        onClick={() => onNavigate("release")}
      />
      <StatTile
        label="Cleared game version"
        value={
          gate.isLoading
            ? loadingValue
            : g?.game_version_check_enabled === false
              ? "check off"
              : g?.cleared_game_version || "none"
        }
        hint={
          g?.game_version_check_enabled === false
            ? g.cleared_game_version
              ? `kept: ${g.cleared_game_version}`
              : undefined
            : "highest verified safe"
        }
        onClick={() => onNavigate("release")}
      />
    </div>
  );
}

function StatTile({
  label,
  value,
  hint,
  tone = "default",
  onClick,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: "default" | "warn";
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="min-w-0 rounded-lg border bg-card px-3 py-2 text-left transition-colors hover:bg-muted/50"
    >
      <div className="truncate text-xs text-muted-foreground">{label}</div>
      <div
        className={`truncate text-lg font-semibold ${tone === "warn" ? "text-destructive" : ""}`}
      >
        {value}
      </div>
      {hint && <div className="truncate text-xs text-muted-foreground">{hint}</div>}
    </button>
  );
}
