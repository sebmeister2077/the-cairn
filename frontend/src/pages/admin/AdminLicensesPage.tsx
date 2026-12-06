import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { KeyRound, Layers, RefreshCw, Search } from "lucide-react";
import { adminGetLicenseStats, adminListLicenses, type License } from "@/lib/helpers/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HelpTip } from "@/components/ui/help-tip";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useDebounced } from "@/hooks/useDebounced";
import type { Page } from "@/hooks/useSimpleInfiniteQuery";
import { InfiniteScrollSentinel } from "@/components/other/InfiniteScrollSentinel";
import { LoadingRow } from "@/components/other/LoadingRow";
import { PAGE_SIZE } from "@/lib/constants/pagination";
import { AdminLicensesIssueCard } from "@/components/admin/licenses/IssueLicenseCard";
import { AdminLicensesLicenseCard } from "@/components/admin/licenses/LicenseCard";
import {
  AdminLicensesOverviewStrip,
  type AdminLicensesTabKey,
} from "@/components/admin/licenses/OverviewStrip";
import {
  AdminLicensesAdoptionCard,
  AdminLicensesVersionsCard,
} from "@/components/admin/licenses/VersionAdoption";
import type { VersionPolicy } from "@/components/admin/licenses/version";

const VALID_TABS = new Set<string>(["licenses", "versions"]);

const WINDOW_OPTIONS = [
  { value: "1", label: "Last 24 hours" },
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
];

type StatusFilter = "all" | "active" | "revoked";

// Presets for the "machines bound" filter. Values map to the min/max query params.
const MACHINE_FILTER_OPTIONS: {
  value: string;
  label: string;
  min?: number;
  max?: number;
}[] = [
  { value: "any", label: "Any machines" },
  { value: "unused", label: "Unused (0)", max: 0 },
  { value: "1plus", label: "1+ machines", min: 1 },
  { value: "2plus", label: "2+ machines", min: 2 },
  { value: "3plus", label: "3+ machines", min: 3 },
];

const STATUS_FILTER_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: "all", label: "All statuses" },
  { value: "active", label: "Active" },
  { value: "revoked", label: "Revoked" },
];

export function AdminLicensesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  // Tab + stats window live in the URL (?tab=…&days=…) so a refresh lands on the same view.
  const tabParam = searchParams.get("tab");
  const tab: AdminLicensesTabKey =
    tabParam && VALID_TABS.has(tabParam) ? (tabParam as AdminLicensesTabKey) : "licenses";
  const daysParam = searchParams.get("days") ?? "7";
  const days = WINDOW_OPTIONS.some((o) => o.value === daysParam) ? daysParam : "7";

  const setParam = (key: string, value: string) => {
    setSearchParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        p.set(key, value);
        return p;
      },
      { replace: true },
    );
  };
  const setTab = (next: AdminLicensesTabKey) => setParam("tab", next);

  // List filters
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search);
  const [status, setStatus] = useState<StatusFilter>("all");
  const [machines, setMachines] = useState("any");

  const machineFilter = MACHINE_FILTER_OPTIONS.find((m) => m.value === machines);
  const filtered = status !== "all" || !!debouncedSearch || machines !== "any";

  const stats = useQuery({
    queryKey: ["admin-license-stats", days],
    queryFn: () => adminGetLicenseStats(Number(days)),
  });

  const versionPolicy: VersionPolicy | null = stats.data
    ? { latest: stats.data.latest_version, min: stats.data.min_supported_version }
    : null;

  const licenses = useInfiniteQuery<Page<License>>({
    queryKey: ["admin-licenses", debouncedSearch, status, machines],
    queryFn: ({ pageParam = 0 }) =>
      adminListLicenses({
        status,
        q: debouncedSearch,
        min_machines: machineFilter?.min ?? null,
        max_machines: machineFilter?.max ?? null,
        offset: pageParam as number,
        limit: PAGE_SIZE,
      }),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next_offset,
  });

  const items = useMemo(
    () =>
      licenses.data?.pages
        .flatMap((p) => p.items)
        /* order descending by last seen date, place null values at the end */
        .sort((a, b) => {
          if (!a.last_seen_at) return 1;
          if (!b.last_seen_at) return -1;
          return new Date(b.last_seen_at).getTime() - new Date(a.last_seen_at).getTime();
        }) ?? [],
    [licenses.data],
  );
  const total = licenses.data?.pages[0]?.total ?? 0;
  const refreshing = licenses.isFetching || stats.isFetching;

  function showUnused() {
    setSearch("");
    setStatus("active");
    setMachines("unused");
    setTab("licenses");
  }

  return (
    // Layout breakpoints use this container (not the viewport): the app shell caps the page width.
    <div className="@container/page w-full space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="flex items-center text-xl font-semibold">
            VSProxy Licenses
            <HelpTip text="Issue a per-friend key, see which machines each key is bound to, and revoke keys or individual machines. Each key is checked online at startup and locked to at most its activation limit. Machines re-check roughly daily, reporting their client version — that powers the adoption stats." />
          </h1>
          <p className="text-sm text-muted-foreground">
            Manage keys and bound machines, and track which client versions are in use.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={days} onValueChange={(v) => setParam("days", v ?? "7")}>
            <SelectTrigger className="w-36">
              <SelectValue>
                {(value) => WINDOW_OPTIONS.find((o) => o.value === value)?.label || "Window"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {WINDOW_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            onClick={() => {
              licenses.refetch();
              stats.refetch();
            }}
            disabled={refreshing}
          >
            <RefreshCw className={`size-3 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {stats.isError && (
        <p className="text-sm text-destructive">
          Couldn't load stats: {(stats.error as Error).message}
        </p>
      )}

      <AdminLicensesOverviewStrip
        stats={stats.data}
        isLoading={stats.isLoading}
        onNavigate={setTab}
        onShowUnused={showUnused}
      />

      <Tabs value={tab} onValueChange={(v) => setTab(v as AdminLicensesTabKey)}>
        <TabsList>
          <TabsTrigger value="licenses" className="flex-none">
            <KeyRound className="size-4" /> Licenses
          </TabsTrigger>
          <TabsTrigger value="versions" className="flex-none">
            <Layers className="size-4" /> Version adoption
          </TabsTrigger>
        </TabsList>

        {/* keepMounted preserves unsaved form edits when switching tabs. */}
        <TabsContent value="licenses" keepMounted>
          <div className="grid items-start gap-4 @3xl/page:grid-cols-[minmax(280px,340px)_minmax(0,1fr)]">
            <div className="@3xl/page:sticky @3xl/page:top-4 @3xl/page:max-h-[calc(100vh-2rem)] @3xl/page:overflow-y-auto">
              <AdminLicensesIssueCard />
            </div>

            <div className="min-w-0 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-50 flex-1">
                  <Search className="absolute left-2 top-1/2 -translate-y-1/2 size-3 text-muted-foreground" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search label, code, or notes…"
                    className="pl-7"
                  />
                </div>
                <Select
                  value={status}
                  onValueChange={(v) => setStatus((v ?? "all") as StatusFilter)}
                >
                  <SelectTrigger className="w-36">
                    <SelectValue>
                      {(value) =>
                        STATUS_FILTER_OPTIONS.find((s) => s.value === value)?.label ||
                        "Select a status"
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {STATUS_FILTER_OPTIONS.map((s) => (
                      <SelectItem key={s.value} value={s.value}>
                        {s.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={machines} onValueChange={(v) => setMachines(v ?? "any")}>
                  <SelectTrigger className="w-40">
                    <SelectValue>
                      {(value) =>
                        MACHINE_FILTER_OPTIONS.find((m) => m.value === value)?.label ||
                        "Select a machine"
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {MACHINE_FILTER_OPTIONS.map((m) => (
                      <SelectItem key={m.value} value={m.value}>
                        {m.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>
                  Showing {items.length} of {total} license{total === 1 ? "" : "s"}
                  {filtered ? " matching filters" : ""}
                </span>
                {filtered && (
                  <button
                    type="button"
                    className="underline hover:text-foreground"
                    onClick={() => {
                      setSearch("");
                      setStatus("all");
                      setMachines("any");
                    }}
                  >
                    Clear filters
                  </button>
                )}
              </div>

              {licenses.isLoading ? (
                <LoadingRow />
              ) : items.length === 0 ? (
                <p className="py-4 text-sm text-muted-foreground">
                  No licenses match these filters.
                </p>
              ) : (
                <div className="space-y-2">
                  {items.map((lic) => (
                    <AdminLicensesLicenseCard
                      key={lic.license_code}
                      lic={lic}
                      versionPolicy={versionPolicy}
                    />
                  ))}
                  <InfiniteScrollSentinel query={licenses} />
                </div>
              )}
            </div>
          </div>
        </TabsContent>

        <TabsContent value="versions" keepMounted>
          <div className="grid items-start gap-4 @4xl/page:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <AdminLicensesAdoptionCard stats={stats.data} isLoading={stats.isLoading} />
            <AdminLicensesVersionsCard stats={stats.data} isLoading={stats.isLoading} />
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
