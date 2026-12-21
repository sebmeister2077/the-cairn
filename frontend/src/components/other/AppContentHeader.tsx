import { Logo } from "@/assets/Logo";
import { LanguageSwitcher } from "@/components/prefferences/LanguageSwitcher";
import { ThemeSwitcher } from "@/components/prefferences/ThemeSwitcher";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  NavigationRoutes,
  useAppheaderActiveCategory,
  type SubTab,
} from "@/hooks/useAppHeaderActiveCategory";
import { getAdminPendingCounts, type AdminPendingCounts } from "@/lib/helpers/api";
import { useTranslation } from "@/lib/i18n";
import { useOrdersUnread } from "@/lib/orders";
import { useAppSelector, useReduxState } from "@/store/hooks";
import { useQuery } from "@tanstack/react-query";
import { Menu } from "lucide-react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";

type StaticNavLabelKey =
  | "app.nav.categories.general"
  | "app.nav.categories.singleplayer"
  | "app.nav.categories.multiplayer"
  | "app.nav.categories.tools"
  | "app.nav.categories.manage"
  | "app.nav.categories.audit"
  | "app.nav.categories.usage"
  | "app.nav.subtabs.extract"
  | "app.nav.subtabs.import"
  | "app.nav.subtabs.commands"
  | "app.nav.subtabs.delete"
  | "app.nav.subtabs.identifyMaps"
  | "app.nav.subtabs.localMapViewer"
  | "app.nav.subtabs.topsMapViewer"
  | "app.nav.subtabs.contributeMap"
  | "app.nav.subtabs.contributeTls"
  | "app.nav.subtabs.contributeTraders"
  | "app.nav.subtabs.apiKeys"
  | "app.nav.subtabs.users"
  | "app.nav.subtabs.bannedIps"
  | "app.nav.subtabs.flags"
  | "app.nav.subtabs.featureFlags"
  | "app.nav.subtabs.maintenance"
  | "app.nav.subtabs.resources"
  | "app.nav.subtabs.waypointsBackup"
  | "app.nav.subtabs.backups"
  | "app.nav.subtabs.translocators"
  | "app.nav.subtabs.traders"
  | "app.nav.subtabs.tlScreenshots"
  | "app.nav.subtabs.elkWalkable"
  | "app.nav.subtabs.routePlanner"
  | "app.nav.subtabs.licenses"
  | "app.nav.subtabs.programDownloads"
  | "app.nav.subtabs.promos"
  | "app.nav.subtabs.tunnelPreviewer"
  | "app.nav.subtabs.waypointMacro"
  | "app.nav.subtabs.marketOverview"
  | "app.nav.subtabs.marketListings"
  | "app.nav.subtabs.marketConverter"
  | "app.nav.subtabs.marketOrders"
  | "app.nav.subtabs.marketLeaderboards"
  | "app.nav.subtabs.marketPlayers"
  | "app.nav.subtabs.marketMap"
  | "app.nav.subtabs.marketPriceIndex"
  | "app.nav.categories.rarity"
  | "app.nav.subtabs.rarityRocks"
  | "app.nav.subtabs.rarityLootPools"
  | "app.nav.chip.new"
  | "app.nav.chip.adminOnLeave";

/**
 * Map a nav-item path to the number of pending admin items it represents.
 * Top-level category paths aggregate the counts of every sub-tab beneath
 * them so the badge is visible even when the admin hasn't opened the tab.
 */
function getPendingCountFor(value: string, counts: AdminPendingCounts | undefined): number {
  if (!counts) return 0;
  switch (value) {
    case "/multiplayer/contribute-map":
      return counts.map_contributions;
    case "/audit/landmarks":
      return counts.landmark_renames;
    case "/audit/tl-screenshots":
      return counts.translocator_screenshots;
    case "/multiplayer":
      return counts.map_contributions;
    case "/audit":
      return counts.landmark_renames + counts.translocator_screenshots;
    default:
      return 0;
  }
}

function formatPendingCount(n: number): string {
  return n > 9 ? "9+" : String(n);
}

function shouldShowChip(t: SubTab) {
  if (!t.chip) return false;
  if (!t.chipShownUntil) return true;

  try {
    return new Date(t.chipShownUntil) > new Date();
  } catch {
    return false;
  }
}

/**
 * Temporary "Admin on leave" notice shown on the Auction House pages.
 * Visible while the admin is away (through 19 July 2026, inclusive), in the
 * visitor's local time. The end bound is exclusive at the start of 20 July,
 * which is also the day the admin is back.
 */
const ADMIN_LEAVE_START = new Date("2026-07-15T00:00:00");
const ADMIN_BACK = new Date("2026-07-20T00:00:00");

function shouldShowAdminOnLeaveChip(): boolean {
  const now = new Date();
  return now >= ADMIN_LEAVE_START && now < ADMIN_BACK;
}

/** Whole days (rounded up, min 1) until the admin is back. */
function daysUntilAdminBack(): number {
  const ms = ADMIN_BACK.getTime() - Date.now();
  return Math.max(1, Math.ceil(ms / 86_400_000));
}

type Props = {
  needsRegister: boolean;
  mobileMenuOpen: boolean;
  setMobileMenuOpen: (open: boolean) => void;
  keyOpen: boolean;
  setKeyOpen: (open: boolean) => void;
};

export function AppContentHeader({
  needsRegister,
  mobileMenuOpen,
  setMobileMenuOpen,
  keyOpen,
  setKeyOpen,
}: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const tStatic = t as (path: StaticNavLabelKey) => string;
  const isAdmin = useAppSelector((state) => state.auth.isAdmin);
  const canManagePromos = useAppSelector((state) => state.auth.canManagePromos);

  // Detect "API key set but no account registered yet" so we can nudge the
  // user toward the Account page (otherwise the 403 from /account/me is
  // silent and they have no idea they need to click Account → Register).
  // The queryKey includes the API key so switching keys invalidates the
  // cached answer immediately (otherwise a previously-registered key's
  // successful response would hide the dot for a freshly-pasted new key).
  const apiKey = useReduxState("auth.apiKey");
  const hasApiKey = !!apiKey;
  // Fetch pending admin review counts once when an admin enters the site so
  // the relevant nav items can show a badge ("you have things to review").
  // No polling — staleTime: Infinity means we only refetch on a hard reload
  // or when the API key changes (different admin → different cache key).
  const { data: pendingCounts } = useQuery<AdminPendingCounts>({
    queryKey: ["admin-pending-counts", apiKey ?? ""],
    queryFn: getAdminPendingCounts,
    // enabled: !!isAdmin && !!apiKey,
    enabled: false,
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
  });
  const ordersUnread = useOrdersUnread(hasApiKey);

  const { activeCategory, activeSub, categories, activeSubs } = useAppheaderActiveCategory();

  return (
    <header className="border-b">
      <div className="container mx-auto flex items-center justify-between px-4 py-3">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            navigate("/");
          }}
          className="flex min-w-0 flex-col items-start gap-1"
        >
          <Logo className="h-10 w-auto" />
          <span className="max-w-full truncate text-[10px] uppercase tracking-wide text-muted-foreground">
            {t("app.header.tagline")}
          </span>
        </a>
        <div className="flex shrink-0 items-center gap-2">
          {isAdmin && (
            <Badge variant="default" className="bg-amber-500 text-white hover:bg-amber-500">
              {t("app.header.admin")}
            </Badge>
          )}
          {/* Full action row — desktop only. */}
          <div className="hidden items-center gap-2 md:flex">
            <NavLink to="/general">
              <Button variant="ghost" size="sm" title={t("app.header.aboutTitle")}>
                <span aria-hidden="true" className="mr-1">
                  &#9432;
                </span>
                {t("app.header.about")}
              </Button>
            </NavLink>

            <NavLink to="/preferences">
              <Button variant="ghost" size="sm" title={t("app.header.preferencesTitle")}>
                {t("app.header.preferences")}
              </Button>
            </NavLink>
            <NavLink to="/account">
              <Button variant="ghost" size="sm" className="relative">
                {t("app.header.account")}
                {needsRegister && (
                  <span
                    aria-label={t("app.header.accountSetupRequired")}
                    title={t("app.header.finishAccountSetup")}
                    className="absolute -top-0.5 -right-0.5 flex size-2.5"
                  >
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75" />
                    <span className="relative inline-flex size-2.5 rounded-full bg-amber-500 ring-2 ring-background" />
                  </span>
                )}
              </Button>
            </NavLink>
            <Button variant="ghost" size="sm" onClick={() => setKeyOpen(true)}>
              {t("app.header.apiKey")}
            </Button>
          </div>
          {/* Collapsed menu — mobile only. */}
          <Popover open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
            <PopoverTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="relative md:hidden"
                  aria-label={t("app.header.menu")}
                >
                  <Menu className="size-5" />
                  {needsRegister && (
                    <span className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-amber-500 ring-2 ring-background" />
                  )}
                </Button>
              }
            />
            <PopoverContent side="bottom" align="end" className="w-60 p-1.5">
              <nav className="flex flex-col">
                <NavLink
                  to="/general"
                  onClick={() => setMobileMenuOpen(false)}
                  className="rounded-md px-3 py-2 text-sm hover:bg-muted"
                >
                  {t("app.header.about")}
                </NavLink>
                <NavLink
                  to="/preferences"
                  onClick={() => setMobileMenuOpen(false)}
                  className="rounded-md px-3 py-2 text-sm hover:bg-muted"
                >
                  {t("app.header.preferences")}
                </NavLink>
                <NavLink
                  to="/account"
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex items-center justify-between rounded-md px-3 py-2 text-sm hover:bg-muted"
                >
                  {t("app.header.account")}
                  {needsRegister && (
                    <span className="size-2 rounded-full bg-amber-500" aria-hidden="true" />
                  )}
                </NavLink>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setKeyOpen(true);
                  }}
                  className="rounded-md px-3 py-2 text-left text-sm hover:bg-muted"
                >
                  {t("app.header.apiKey")}
                </button>
                {/* Theme + language live in the menu on mobile, where the
                          inline switchers don't fit. */}
                <div className="my-1 border-t border-border" />
                <div className="flex flex-col gap-1.5 px-3 py-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    {t("common.theme")}
                  </span>
                  <ThemeSwitcher />
                </div>
                <div className="flex flex-col gap-1.5 px-3 py-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    {t("common.language")}
                  </span>
                  <LanguageSwitcher />
                </div>
              </nav>
            </PopoverContent>
          </Popover>
          <div className="ml-1 hidden items-center gap-1.5 border-l border-border pl-2 md:flex">
            <ThemeSwitcher />
            <LanguageSwitcher />
          </div>
        </div>
      </div>
      <nav className="container mx-auto px-4 pb-2 flex flex-col gap-1">
        <div className="overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {/* Each tab renders as the link itself (`render`): wrapping a tab in an <a>
                    breaks the tablist > tab structure that screen readers rely on. */}
          <Tabs value={activeCategory}>
            <TabsList>
              {categories.map((c) => {
                const pending = getPendingCountFor(c.value, pendingCounts);
                return (
                  <TabsTrigger
                    key={c.value}
                    value={c.value}
                    className="relative"
                    nativeButton={false}
                    render={<NavLink to={c.value} end={false} />}
                  >
                    {tStatic(c.labelKey as StaticNavLabelKey)}
                    {pending > 0 && (
                      <Badge
                        variant="default"
                        aria-label={t("app.nav.pendingReviewAria", { count: pending })}
                        title={t("app.nav.pendingReviewTitle", { count: pending })}
                        className="absolute -top-2 -right-3 h-4 min-w-4 px-1 text-[10px] leading-none bg-red-500 text-white hover:bg-red-500"
                      >
                        {formatPendingCount(pending)}
                      </Badge>
                    )}
                  </TabsTrigger>
                );
              })}
            </TabsList>
          </Tabs>
        </div>
        {activeSubs.length > 0 && (
          <div className="flex items-center justify-between gap-2">
            <div className="overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <Tabs value={activeSub}>
                <TabsList variant="line">
                  {activeSubs.map((tab) => {
                    const pending = getPendingCountFor(tab.value, pendingCounts);
                    const showOrdersDot =
                      tab.value === NavigationRoutes.Market.Orders && ordersUnread > 0;

                    const label = (
                      <>
                        {tStatic(tab.labelKey as StaticNavLabelKey)}
                        {shouldShowChip(tab) && (
                          <Badge
                            variant="default"
                            className="absolute -top-2 -right-3 h-4 px-1.5 text-[10px] leading-none bg-amber-500 text-white hover:bg-amber-500"
                          >
                            {tab.chip ? tStatic(tab.chip as StaticNavLabelKey) : null}
                          </Badge>
                        )}
                        {showOrdersDot && (
                          <span
                            aria-label={t("app.nav.ordersUnreadAria")}
                            title={t("app.nav.ordersUnreadAria")}
                            className="absolute top-0.5 -right-1 h-2 w-2 rounded-full bg-red-500"
                          />
                        )}
                        {pending > 0 && (
                          <Badge
                            variant="default"
                            aria-label={t("app.nav.pendingReviewAria", { count: pending })}
                            title={t("app.nav.pendingReviewTitle", { count: pending })}
                            className="absolute -top-2 -right-3 h-4 min-w-4 px-1 text-[10px] leading-none bg-red-500 text-white hover:bg-red-500"
                          >
                            {formatPendingCount(pending)}
                          </Badge>
                        )}
                      </>
                    );

                    if (tab.disabled) {
                      // The wrapper only adds the not-allowed cursor; it must not carry ARIA
                      // attributes, or the tab would no longer count as part of the tablist.
                      return (
                        <span key={tab.value} className="cursor-not-allowed">
                          <TabsTrigger
                            value={tab.value}
                            disabled
                            aria-disabled
                            className="relative"
                          >
                            {label}
                          </TabsTrigger>
                        </span>
                      );
                    }

                    return (
                      <TabsTrigger
                        key={tab.value}
                        value={tab.value}
                        className="relative"
                        nativeButton={false}
                        render={<NavLink to={tab.value} end />}
                      >
                        {label}
                      </TabsTrigger>
                    );
                  })}
                </TabsList>
              </Tabs>
            </div>
            {activeCategory === "/market" && shouldShowAdminOnLeaveChip() && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Badge
                      variant="default"
                      className="shrink-0 whitespace-nowrap cursor-help bg-amber-500 text-white hover:bg-amber-500"
                    />
                  }
                >
                  {t("app.nav.chip.adminOnLeave", { days: daysUntilAdminBack() })}
                </TooltipTrigger>
                <TooltipContent>{t("app.nav.chip.adminOnLeaveTooltip")}</TooltipContent>
              </Tooltip>
            )}
          </div>
        )}
      </nav>
    </header>
  );
}
