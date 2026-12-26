import { GroupingsSection } from "@/components/admin/usage/GroupingsSection";
import { PromoSection } from "@/components/admin/usage/PromoSection";
import { SavedRoutesSection } from "@/components/admin/usage/SavedRoutesSection";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DateRangeBar } from "@/components/usage/DateRangeBar";
import { GranularityToggle } from "@/components/usage/GranularityToggle";
import { IdentityToggle } from "@/components/usage/IdentityToggle";
import type { UsageIdentity } from "@/components/usage/identity";
import { AccountsSection } from "@/components/usage/sections/UsageAccountsSection";
import { AdminActivitySection } from "@/components/usage/sections/UsageAdminActivitySection";
import { ContributionsSection } from "@/components/usage/sections/UsageContributionsSection";
import { UsageConverterSection } from "@/components/usage/sections/UsageConverterSection";
import { DownloadsSection } from "@/components/usage/sections/UsageDownloadSection";
import { EntitiesSection } from "@/components/usage/sections/UsageItemPlayerSection";
import { IdentitiesSection } from "@/components/usage/sections/UsageIdentitiesSection";
import { UsageItemSearchSection } from "@/components/usage/sections/UsageItemSearchSection";
import { UsageMapLayersSection } from "@/components/usage/sections/UsageMapLayersSection";
import { UsageMarketControlsSection } from "@/components/usage/sections/UsageMarketControlsSection";
import { ModerationSection } from "@/components/usage/sections/UsageModerationSection";
import { OverviewSection } from "@/components/usage/sections/UsageOverviewSection";
import { PagesSection } from "@/components/usage/sections/UsagePagesSection";
import { QueueVelocitySection } from "@/components/usage/sections/UsageQueueVelocitySection";
import { UsageRoutePlannerSection } from "@/components/usage/sections/UsageRoutePlannerSection";
import { UsageSiteSearchSection } from "@/components/usage/sections/UsageSiteSearchSection";
import { TopActorsSection } from "@/components/usage/sections/UsageTopActorsSection";
import { type UsageGranularity } from "@/lib/helpers/api";
import { MONTH_MS } from "@/lib/constants/time";
import { Info } from "lucide-react";
import { useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useReduxState } from "@/store/hooks";
/**
 * Admin "Usage" dashboard.
 *
 * Read-only telemetry: drag a date range + granularity, see how the app
 * is being used. All sections share the same window/granularity state so
 * scrubbing recomputes every chart in lockstep.
 */
type SectionKey =
  | "overview"
  | "identities"
  | "contributions"
  | "pages"
  | "entities"
  | "map_layers"
  | "saved_routes"
  | "groupings"
  | "converter"
  | "item_search"
  | "market_overview"
  | "market_insights"
  | "admin"
  | "queues"
  | "downloads"
  | "moderation"
  | "api_keys"
  | "route_planner"
  | "site_search"
  | "actors"
  | "promo";

const SECTIONS: { key: SectionKey; label: string }[] = [
  { key: "overview", label: "Overview" },
  { key: "identities", label: "Real Users" },
  { key: "api_keys", label: "Accounts" },
  { key: "actors", label: "Top Actors" },
  { key: "pages", label: "Pages" },
  { key: "map_layers", label: "Map Layers" },
  { key: "saved_routes", label: "Saved Routes" },
  { key: "route_planner", label: "Route Planner" },
  { key: "groupings", label: "Groupings" },
  { key: "site_search", label: "Site Search" },
  { key: "item_search", label: "Item Search" },
  { key: "market_overview", label: "Overview Charts" },
  { key: "market_insights", label: "Insights" },
  { key: "entities", label: "Items & Players" },
  { key: "converter", label: "Converter" },
  // { key: "downloads", label: "Downloads" },
  { key: "contributions", label: "Contributions" },
  { key: "moderation", label: "Moderation" },
  { key: "admin", label: "Admin Activity" },
  // { key: "queues", label: "Queue Velocity" },
  { key: "promo", label: "Promo" },
];

type GroupKey = "general" | "webmap" | "market" | "community" | "promo";

/** Umbrella categories shown as the top tab row; each owns a set of sections. */
const GROUPS: { key: GroupKey; label: string; sections: SectionKey[] }[] = [
  {
    key: "general",
    label: "General",
    sections: ["overview", "identities", "api_keys", "actors", "pages"],
  },
  {
    key: "webmap",
    label: "Web Map",
    sections: ["map_layers", "saved_routes", "route_planner", "groupings", "site_search"],
  },
  {
    key: "market",
    label: "Market",
    sections: ["market_overview", "market_insights", "item_search", "entities", "converter"],
  },
  {
    key: "community",
    label: "Contributions & Admin",
    sections: ["contributions", "moderation", "admin"],
  },
  { key: "promo", label: "Promo", sections: ["promo"] },
];

const SECTION_LABELS = Object.fromEntries(SECTIONS.map((s) => [s.key, s.label])) as Record<
  SectionKey,
  string
>;

function groupOf(section: SectionKey): GroupKey {
  return GROUPS.find((g) => g.sections.includes(section))?.key ?? "general";
}

export type UsageSectionProps = {
  from: string;
  to: string;
  granularity: UsageGranularity;
  /** How "distinct users" are counted (Overview headline, Real Users tab). */
  identity?: UsageIdentity;
};
function defaultWindow(): Pick<UsageSectionProps, "from" | "to"> {
  const to = new Date();
  const from = new Date(to.getTime() - MONTH_MS);
  return { from: from.toISOString(), to: to.toISOString() };
}

const VALID_SECTIONS = new Set<string>(SECTIONS.map((s) => s.key));

export function AdminUsagePage() {
  const isAdmin = useReduxState("auth.isAdmin");
  const promoOnly = !isAdmin;
  const [searchParams, setSearchParams] = useSearchParams();
  // When restricted to promo analytics (e.g. a non-admin ``manage_promos``
  // holder), only the Promo tab is available.
  const groups = promoOnly ? GROUPS.filter((g) => g.key === "promo") : GROUPS;
  // The active tab lives in the URL (?tab=…) so a refresh or shared link
  // lands on the same section. Falls back to "overview" for missing/unknown
  // values.
  const tabParam = searchParams.get("tab");
  const section: SectionKey = promoOnly
    ? "promo"
    : tabParam && VALID_SECTIONS.has(tabParam)
      ? (tabParam as SectionKey)
      : "overview";
  // Switching umbrella reopens the sub-tab last viewed in it (this visit).
  const lastSectionByGroup = useRef<Partial<Record<GroupKey, SectionKey>>>({});
  const setSection = (next: SectionKey) => {
    setSearchParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        p.set("tab", next);
        return p;
      },
      { replace: true },
    );
  };
  const group = groupOf(section);
  const activeGroup = groups.find((g) => g.key === group) ?? groups[0];
  const setGroup = (next: GroupKey) => {
    const target = groups.find((g) => g.key === next);
    if (!target || next === group) return;
    lastSectionByGroup.current[group] = section;
    setSection(lastSectionByGroup.current[next] ?? target.sections[0]);
  };
  const [range, setRange] = useState<Pick<UsageSectionProps, "from" | "to">>(defaultWindow);
  const [granularity, setGranularity] = useState<UsageGranularity>("day");
  const [identity, setIdentity] = useState<UsageIdentity>("merged");

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="space-y-2">
          <CardTitle>Usage Analytics</CardTitle>
          <CardDescription>
            Patterns and waves of activity across the app. All times in UTC.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <DateRangeBar value={range} onChange={setRange} />
          <div className="flex flex-wrap items-center gap-3">
            <GranularityToggle value={granularity} onChange={setGranularity} />
            {!promoOnly && (
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">Count users by</span>
                <Popover>
                  <PopoverTrigger
                    type="button"
                    aria-label="About user counting methods"
                    className="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    <Info className="size-4" aria-hidden="true" />
                  </PopoverTrigger>
                  <PopoverContent
                    side="bottom"
                    align="start"
                    className="max-h-[70vh] w-80 max-w-[90vw] space-y-2 overflow-y-auto text-xs"
                  >
                    <p className="font-semibold">How users are counted</p>
                    <p>
                      <strong>API key:</strong> distinct keys; one person may have multiple keys.
                    </p>
                    <p>
                      <strong>IP:</strong> distinct hashed IP addresses; shared networks and IP
                      changes affect the count.
                    </p>
                    <p>
                      <strong>Fingerprint:</strong> distinct browser fingerprints, not necessarily
                      distinct people.
                    </p>
                    <p>
                      <strong>Merged:</strong> an estimate that groups keys sharing a fingerprint,
                      or fingerprints sharing both a hardware fingerprint and an IP. An IP alone
                      does not merge identified users. Anonymous IP-only activity is counted
                      separately only if no identified activity shares that IP in the same time
                      bucket.
                    </p>
                    <p>
                      For example, two keys seen with the same fingerprint count as one merged user.
                    </p>
                    <p className="text-muted-foreground">
                      Fingerprints can change or match different devices. Historical data and
                      visitors without analytics consent may not have one.
                    </p>
                    <p className="text-muted-foreground">
                      This setting affects the Overview user count and Real Users chart.
                    </p>
                  </PopoverContent>
                </Popover>
                <IdentityToggle value={identity} onChange={setIdentity} />
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      <div className="space-y-3">
        <Tabs value={activeGroup.key} onValueChange={(v) => setGroup(v as GroupKey)}>
          <TabsList className="h-auto flex-wrap justify-start gap-1 group-data-horizontal/tabs:h-auto">
            {groups.map((g) => (
              <TabsTrigger key={g.key} value={g.key} className="h-8 flex-none px-4">
                {g.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        {activeGroup.sections.length > 1 && (
          <Tabs value={section} onValueChange={(v) => setSection(v as SectionKey)}>
            <TabsList
              variant="line"
              aria-label={`${activeGroup.label} sections`}
              className="h-auto w-full flex-wrap justify-start gap-x-1 gap-y-2 border-b p-0 pb-1.5 group-data-horizontal/tabs:h-auto"
            >
              {activeGroup.sections.map((key) => (
                <TabsTrigger key={key} value={key} className="h-8 flex-none">
                  {SECTION_LABELS[key]}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        )}
      </div>

      {section === "overview" && (
        <OverviewSection
          from={range.from}
          to={range.to}
          granularity={granularity}
          identity={identity}
        />
      )}
      {section === "identities" && (
        <IdentitiesSection
          from={range.from}
          to={range.to}
          granularity={granularity}
          identity={identity}
        />
      )}
      {section === "route_planner" && (
        <UsageRoutePlannerSection from={range.from} to={range.to} granularity={granularity} />
      )}
      {section === "site_search" && (
        <UsageSiteSearchSection from={range.from} to={range.to} granularity={granularity} />
      )}
      {section === "contributions" && (
        <ContributionsSection from={range.from} to={range.to} granularity={granularity} />
      )}
      {section === "pages" && (
        <PagesSection from={range.from} to={range.to} granularity={granularity} />
      )}
      {section === "entities" && (
        <EntitiesSection from={range.from} to={range.to} granularity={granularity} />
      )}
      {section === "map_layers" && (
        <UsageMapLayersSection from={range.from} to={range.to} granularity={granularity} />
      )}
      {section === "saved_routes" && (
        <SavedRoutesSection from={range.from} to={range.to} granularity={granularity} />
      )}
      {section === "groupings" && (
        <GroupingsSection from={range.from} to={range.to} granularity={granularity} />
      )}
      {section === "converter" && (
        <UsageConverterSection from={range.from} to={range.to} granularity={granularity} />
      )}
      {section === "item_search" && (
        <UsageItemSearchSection from={range.from} to={range.to} granularity={granularity} />
      )}
      {section === "market_overview" && (
        <UsageMarketControlsSection
          key="overview"
          page="overview"
          from={range.from}
          to={range.to}
          granularity={granularity}
        />
      )}
      {section === "market_insights" && (
        <UsageMarketControlsSection
          key="insights"
          page="insights"
          from={range.from}
          to={range.to}
          granularity={granularity}
        />
      )}
      {section === "admin" && (
        <AdminActivitySection from={range.from} to={range.to} granularity={granularity} />
      )}
      {section === "queues" && (
        <QueueVelocitySection from={range.from} to={range.to} granularity={granularity} />
      )}
      {section === "downloads" && (
        <DownloadsSection from={range.from} to={range.to} granularity={granularity} />
      )}
      {section === "moderation" && (
        <ModerationSection from={range.from} to={range.to} granularity={granularity} />
      )}
      {section === "api_keys" && (
        <AccountsSection from={range.from} to={range.to} granularity={granularity} />
      )}
      {section === "actors" && (
        <TopActorsSection from={range.from} to={range.to} granularity={granularity} />
      )}
      {section === "promo" && (
        <PromoSection from={range.from} to={range.to} granularity={granularity} />
      )}
    </div>
  );
}
