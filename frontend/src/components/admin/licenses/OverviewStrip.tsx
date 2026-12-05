import { StatTile } from "@/components/admin/StatTile";
import { AdoptionBar } from "@/components/admin/licenses/VersionAdoption";
import { pct } from "@/components/admin/licenses/version";
import type { LicenseStats } from "@/lib/helpers/api";
import { Loader2 } from "lucide-react";
import type { ReactNode } from "react";

export type AdminLicensesTabKey = "licenses" | "versions";

/** At-a-glance license + version-adoption numbers for the selected window. */
export function AdminLicensesOverviewStrip({
  stats,
  isLoading,
  onNavigate,
  onShowUnused,
}: {
  stats: LicenseStats | undefined;
  isLoading: boolean;
  onNavigate: (tab: AdminLicensesTabKey) => void;
  /** Jump to the list filtered to active keys with no machine bound. */
  onShowUnused: () => void;
}) {
  const loading = <Loader2 className="my-1 size-4 animate-spin text-muted-foreground" />;
  const s = stats;
  const windowLabel = s ? (s.window_days === 1 ? "24h" : `${s.window_days}d`) : "";
  const seen = s?.machines.seen_in_window ?? 0;
  const onLatest = s?.adoption.latest ?? 0;
  const older = (s?.adoption.outdated ?? 0) + (s?.adoption.blocked ?? 0);
  const v = (value: ReactNode) => (isLoading || !s ? loading : value);

  return (
    <div className="grid grid-cols-2 gap-2 @xl/page:grid-cols-4">
      <StatTile
        label="Active licenses"
        value={v(s?.licenses.active)}
        hint={
          s &&
          `${s.licenses.total} total · ${s.licenses.revoked} revoked${s.licenses.expired ? ` · ${s.licenses.expired} expired` : ""}`
        }
        onClick={() => onNavigate("licenses")}
      />
      <StatTile
        label={`Machines online (${windowLabel})`}
        value={v(seen)}
        hint={
          s &&
          `${s.machines.licenses_seen_in_window} keys · ${s.machines.seen_24h} in 24h · ${s.machines.bound} bound`
        }
        onClick={() => onNavigate("versions")}
      />
      <StatTile
        label={s?.latest_version ? `On latest (v${s.latest_version})` : "On latest"}
        value={v(seen ? `${pct(onLatest, seen)}%` : "—")}
        hint={s && `${onLatest} of ${seen} machines`}
        tone={seen && onLatest === seen ? "good" : "default"}
        onClick={() => onNavigate("versions")}
      >
        {s && seen > 0 && <AdoptionBar counts={s.adoption} className="mt-1.5 h-1.5" />}
      </StatTile>
      <StatTile
        label="On older versions"
        value={v(older)}
        hint={
          s &&
          (s.adoption.blocked
            ? `${s.adoption.blocked} below minimum`
            : `${s.adoption_licenses.outdated + s.adoption_licenses.blocked} keys to update`)
        }
        tone={s?.adoption.blocked ? "warn" : "default"}
        onClick={() => onNavigate("versions")}
      />
      <StatTile
        label={`New (${windowLabel})`}
        value={v(s?.machines.new_in_window)}
        hint={s && `machines · ${s.licenses.created_in_window} keys issued`}
        onClick={() => onNavigate("licenses")}
      />
      <StatTile
        label="Unused keys"
        value={v(s?.licenses.unused)}
        hint="active, no machine bound"
        onClick={onShowUnused}
      />
      <StatTile
        label="Param changes"
        value={v(s?.machines.params_flagged)}
        hint="machines flagged for review"
        tone={s?.machines.params_flagged ? "warn" : "default"}
        onClick={() => onNavigate("licenses")}
      />
      <StatTile
        label={`Over-limit attempts (${windowLabel})`}
        value={v(s?.over_limit.attempts)}
        hint={s && `on ${s.over_limit.licenses} key${s.over_limit.licenses === 1 ? "" : "s"}`}
        tone={s?.over_limit.attempts ? "warn" : "default"}
        onClick={() => onNavigate("licenses")}
      />
    </div>
  );
}
