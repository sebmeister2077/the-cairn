import { useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Plus,
  Copy,
  Check,
  Loader2,
  ChevronDown,
  ChevronRight,
  KeyRound,
  ExternalLink,
  Package,
  Search,
  RefreshCw,
  ShieldAlert,
  Link2,
  Gamepad2,
} from "lucide-react";
import {
  adminGetProgramBuilds,
  adminListProgramBuilds,
  adminGetProgramVersionGate,
  adminSetProgramVersionGate,
  adminCreateProgramDownloadLink,
  adminListProgramDownloadLinks,
  adminListProgramDownloadRedemptions,
  adminListLicenseAttempts,
  adminRevokeProgramDownloadLink,
  programDownloadPageUrl,
  type ProgramBuild,
  type ProgramDownloadLink,
  type ProgramDownloadRedemption,
  type LicenseAttempt,
} from "@/lib/helpers/api";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
  CardFooter,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { TextArea } from "@/components/ui/textarea";
import { HelpTip } from "@/components/ui/help-tip";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useDebounced } from "@/hooks/useDebounced";
import { InfiniteScrollSentinel } from "@/components/other/InfiniteScrollSentinel";
import {
  AdminProgramDownloadsVersionGateCard,
  OS_PLATFORMS,
} from "@/components/admin/program-downloads/VersionGateCard";
import {
  AdminProgramDownloadsOverviewStrip,
  type AdminProgramDownloadsTabKey,
} from "@/components/admin/program-downloads/OverviewStrip";
import { AdminProgramDownloadsLinkCard } from "@/components/admin/program-downloads/LinkCard";
import { LoadingRow } from "@/components/other/LoadingRow";
import { PAGE_SIZE } from "@/lib/constants/pagination";
import { AdminProgramDownloadsGenerateLinkCard } from "@/components/admin/program-downloads/GenerateLinkCard";
import { AdminProgramDownloadsCurrentBuildsCard } from "@/components/admin/program-downloads/CurrentBuildsCard";

type Page<T> = { items: T[]; total: number; next_offset: number | null };

const VALID_TABS = new Set<string>(["links", "release"]);

type StatusFilter = "all" | "active" | "expired" | "revoked";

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

const STATUS_FILTER_OPTIONS: {
  value: StatusFilter;
  label: string;
}[] = [
  { value: "all", label: "Any status" },
  { value: "active", label: "Active" },
  { value: "revoked", label: "Revoked" },
  { value: "expired", label: "Expired" },
];

export function AdminProgramDownloadsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  // The active tab lives in the URL (?tab=…) so a refresh lands on the same section.
  const tabParam = searchParams.get("tab");
  const tab: AdminProgramDownloadsTabKey =
    tabParam && VALID_TABS.has(tabParam) ? (tabParam as AdminProgramDownloadsTabKey) : "links";
  const setTab = (next: AdminProgramDownloadsTabKey) => {
    setSearchParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        p.set("tab", next);
        return p;
      },
      { replace: true },
    );
  };

  // List filters
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search);
  const [status, setStatus] = useState<StatusFilter>("all");
  const [machines, setMachines] = useState("any");

  const machineFilter = MACHINE_FILTER_OPTIONS.find((m) => m.value === machines);
  const filtered = status !== "all" || !!debouncedSearch || machines !== "any";

  const links = useInfiniteQuery<Page<ProgramDownloadLink>>({
    queryKey: ["admin-program-links", debouncedSearch, status, machines],
    queryFn: async ({ pageParam = 0 }) => {
      const res = await adminListProgramDownloadLinks({
        status,
        q: debouncedSearch,
        min_machines: machineFilter?.min ?? null,
        max_machines: machineFilter?.max ?? null,
        offset: pageParam as number,
        limit: PAGE_SIZE,
      });
      return { items: res.links, total: res.total, next_offset: res.next_offset };
    },
    initialPageParam: 0,
    getNextPageParam: (last) => last.next_offset,
  });

  const items = useMemo(() => links.data?.pages.flatMap((p) => p.items) ?? [], [links.data]);
  const total = links.data?.pages[0]?.total ?? 0;

  return (
    // Layout breakpoints use this container (not the viewport): the app shell caps the page width.
    <div className="@container/page w-full space-y-4">
      <div className="space-y-1">
        <h1 className="flex items-center text-xl font-semibold">
          Program Downloads
          <HelpTip text="Distribute a pre-configured VSProxy build. Builds are published automatically by the deploy script; generate a per-recipient link, and the recipient picks their platform (Windows/Linux) at download time. Each full link mints a license + an upload key (Map features export) packaged as license.key + publish.key next to the program in a zip. The label tracks who you handed each link to." />
        </h1>
        <p className="text-sm text-muted-foreground">
          Hand out pre-configured VSProxy builds and control which client versions may run.
        </p>
      </div>

      <AdminProgramDownloadsOverviewStrip
        linksTotal={total}
        linksFiltered={filtered}
        onNavigate={setTab}
      />

      <Tabs value={tab} onValueChange={(v) => setTab(v as AdminProgramDownloadsTabKey)}>
        <TabsList>
          <TabsTrigger value="links" className="flex-none">
            <Link2 className="size-4" /> Download links
          </TabsTrigger>
          <TabsTrigger value="release" className="flex-none">
            <Package className="size-4" /> Builds &amp; version gate
          </TabsTrigger>
        </TabsList>

        {/* keepMounted preserves unsaved form edits when switching tabs. */}
        <TabsContent value="links" keepMounted>
          <div className="grid items-start gap-4 @3xl/page:grid-cols-[minmax(280px,340px)_minmax(0,1fr)]">
            <div className="@3xl/page:sticky @3xl/page:top-4 @3xl/page:max-h-[calc(100vh-2rem)] @3xl/page:overflow-y-auto">
              <AdminProgramDownloadsGenerateLinkCard />
            </div>

            <div className="min-w-0 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-50 flex-1">
                  <Search className="absolute left-2 top-1/2 -translate-y-1/2 size-3 text-muted-foreground" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search label, notes, license, or token…"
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
                <Button
                  variant="outline"
                  onClick={() => links.refetch()}
                  disabled={links.isFetching}
                >
                  <RefreshCw className={`size-3 ${links.isFetching ? "animate-spin" : ""}`} />
                  Refresh
                </Button>
              </div>

              <div className="text-xs text-muted-foreground">
                Showing {items.length} of {total} link{total === 1 ? "" : "s"}
                {filtered ? " matching filters" : ""}
              </div>

              {links.isLoading ? (
                <LoadingRow />
              ) : items.length === 0 ? (
                <p className="py-4 text-sm text-muted-foreground">No links match these filters.</p>
              ) : (
                <div className="space-y-2">
                  {items.map((l) => (
                    <AdminProgramDownloadsLinkCard key={l.id} link={l} />
                  ))}
                  <InfiniteScrollSentinel query={links} />
                </div>
              )}
            </div>
          </div>
        </TabsContent>

        <TabsContent value="release" keepMounted>
          <div className="grid items-start gap-4 @4xl/page:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <AdminProgramDownloadsCurrentBuildsCard />
            <AdminProgramDownloadsVersionGateCard />
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
