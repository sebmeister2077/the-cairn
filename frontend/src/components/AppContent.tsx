import { useState, useEffect } from "react";
import { Routes, Route, NavLink, Navigate, useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Menu } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Logo } from "@/assets/Logo";
import { ApiKeyDialog } from "@/components/other/ApiKeyDialog";
import { LanguageSwitcher } from "@/components/prefferences/LanguageSwitcher";
import { ThemeSwitcher } from "@/components/prefferences/ThemeSwitcher";
import { AdminPasskeyDialog, type PasskeyDialogMode } from "@/components/admin/AdminPasskeyDialog";
import { ContactDialog, useContactDialog } from "@/components/other/ContactDialog";
import { SupportDialog, useSupportDialog } from "@/components/other/SupportDialog";
import { hasSupport } from "@/lib/helpers/support-links";
import { ExtractPage } from "@/pages/singleplayer/ExtractPage";
import { ImportPage } from "@/pages/singleplayer/ImportPage";
import { CommandsPage } from "@/pages/singleplayer/CommandsPage";
import { DeletePage } from "@/pages/singleplayer/DeletePage";
import { IdentifyMapsPage } from "@/pages/multiplayer/IdentifyMapsPage";
import { MapViewPage } from "@/pages/multiplayer/MapViewPage";
import { TOPSMapViewPage } from "@/pages/multiplayer/TOPSMapViewPage";
import { ContributePage } from "@/pages/multiplayer/ContributePage";
import { ContributeTLsPage } from "@/pages/multiplayer/ContributeTLsPage";
import { ContributeTradersPage } from "@/pages/multiplayer/ContributeTradersPage";
import { ApiKeysPage } from "@/pages/admin/AdminApiKeysPage";
import { AdminUsersPage } from "@/pages/admin/AdminUsersPage";
import { AdminBannedIpsPage } from "@/pages/admin/AdminBannedIpsPage";
import { AdminFlagsPage } from "@/pages/admin/AdminFlagsPage";
import { AdminFeatureFlagsPage } from "@/pages/admin/AdminFeatureFlagsPage";
import { AdminMaintenancePage } from "@/pages/admin/AdminMaintenancePage";
import { AdminResourcesPage } from "@/pages/admin/AdminResourcesPage";
import { AdminLandmarksPage } from "@/pages/audit/AdminLandmarksPage";
import { AdminTranslocatorsPage } from "@/pages/audit/AdminTranslocatorsPage";
import { AdminElkWalkablePage } from "@/pages/audit/AdminElkWalkablePage";
import { AdminMapFeaturesTradersPage } from "@/pages/audit/AdminMapFeaturesTradersPage";
import { AdminMapFeaturesTranslocatorsPage } from "@/pages/audit/AdminMapFeaturesTranslocatorsPage";
import { AdminAuctionPage } from "@/pages/audit/AdminAuctionPage";
import { AdminLicensesPage } from "@/pages/admin/AdminLicensesPage";
import { AdminProgramDownloadsPage } from "@/pages/admin/AdminProgramDownloadsPage";
import { AdminBackupsOverviewPage } from "@/pages/audit/AdminBackupsOverviewPage";
import { DownloadPage } from "@/pages/other/DownloadPage";
import { AdminTradersPage } from "@/pages/audit/AdminTradersPage";
import { AdminTLScreenshotsPage } from "@/pages/audit/AdminTLScreenshotsPage";
import { AdminUsagePage } from "@/pages/admin/AdminUsagePage";
import { AdminPromosPage } from "@/pages/admin/AdminPromosPage";
import { PublicRoadWorkersPage } from "@/pages/public/PublicRoadWorkersPage";
import { ToolsTunnelPage } from "@/pages/tools/ToolsTunnelPage";
import { ToolsWaypointMacroPage } from "@/pages/tools/ToolsWaypointMacroPage";
import { MarketOverviewPage } from "@/pages/market/MarketOverviewPage";
import { MarketConverterPage } from "@/pages/market/MarketConverterPage";
import { MarketListingsPage } from "@/pages/market/MarketListingsPage";
import { MarketPriceIndexPage } from "@/pages/market/MarketPriceIndexPage";
import { MarketInsightsPage } from "@/pages/market/MarketInsightsPage";
import { MarketItemPage } from "@/pages/market/MarketItemPage";
import { MarketItemsPage } from "@/pages/market/MarketItemsPage";
import { MarketLeaderboardsPage } from "@/pages/market/MarketLeaderboardsPage";
import { MarketPlayerPage } from "@/pages/market/MarketPlayerPage";
import { MarketPlayersPage } from "@/pages/market/MarketPlayersPage";
import { MarketMapPage } from "@/pages/market/MarketMapPage";
import { MarketOrdersPage } from "@/pages/market/MarketOrdersPage";
import { OrderDetailPage } from "@/pages/market/OrderDetailPage";
import { AccountPage } from "@/pages/other/AccountPage";
import { PreferencesPage } from "@/pages/other/PreferencesPage";
import { PrivacyPage } from "@/pages/other/PrivacyPage";
import { TermsPage } from "@/pages/other/TermsPage";
import { NotFoundPage } from "@/pages/other/NotFoundPage";
import { CookieConsent } from "@/components/other/CookieConsent";
import { openCookieSettings } from "@/lib/helpers/consent";
import { EventPromoBanner } from "@/components/other/EventPromoBanner";
import { GeneralPage } from "@/pages/other/GeneralPage";
import { RockRarityPage } from "@/pages/rarity/RockRarityPage";
import { LootPoolRarityPage } from "@/pages/rarity/LootPoolRarityPage";
import { BlogIndexPage } from "@/pages/blog/BlogIndexPage";
import { BlogPostPage } from "@/pages/blog/BlogPostPage";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  getStoredIsAdmin,
  setApiKey,
  checkAuthStatus,
  fetchAuthStatus,
  getStoredApiKey,
  getAdminSession,
  adminWebauthnStatus,
  claimInvite,
  getDefaultPublicInvite,
  getMyAccountSafe,
  getAdminPendingCounts,
  type AccountMeResponse,
  type AdminPendingCounts,
  type DefaultInviteRecord,
  API_KEY_CHANGE_EVENT,
} from "@/lib/helpers/api";
import {
  setApiKey as setApiKeyAction,
  setIsAdmin as setIsAdminAction,
  setCanContribute as setCanContributeAction,
  clearAuthFlags as clearAuthFlagsAction,
  setAdminSession as setAdminSessionAction,
  clearAdminSession as clearAdminSessionAction,
  markCurrentKeyRejected,
  setCanManagePromos as setCanManagePromosAction,
  setAuthStatus as setAuthStatusAction,
} from "@/store/slices/auth";
import { AuthRejectedBanner } from "./other/AuthRejectedBanner";
import { useEffectWithAbort } from "@/hooks/useEffectWithAbort";
import { useOrdersUnread } from "@/lib/orders";
import { useAppDispatch, useAppSelector, useReduxState } from "@/store/hooks";
import { useTranslation, type PathOf, type TranslationSchema } from "@/lib/i18n";
import { cn } from "@/lib/helpers/utils";
import { ErrorBoundary } from "./other/ErrorBoundary";
import { ToolsAlloyCalculatorPage } from "@/pages/tools/ToolsAlloyCalculatorPage";
import { ToolsCharcoalCalculatorPage } from "@/pages/tools/ToolsCharcoalCalculatorPage";
import { ToolsRapidsCalculatorPage } from "@/pages/tools/ToolsRapidsCalculatorPage";

const BASE_CATEGORIES = [
  { value: "/general", labelKey: "app.nav.categories.general" },
  // { value: "/singleplayer", labelKey: "app.nav.categories.singleplayer" },
  { value: "/multiplayer", labelKey: "app.nav.categories.webmap" },
  { value: "/market", labelKey: "app.nav.categories.market" },
  { value: "/rarity", labelKey: "app.nav.categories.rarity" },
  { value: "/tools", labelKey: "app.nav.categories.tools" },
] as const;

const ADMIN_CATEGORY = {
  value: "/manage",
  labelKey: "app.nav.categories.manage",
  shownToPromosPermission: true,
} as const;
const AUDIT_CATEGORY = {
  value: "/audit",
  labelKey: "app.nav.categories.audit",
  shownToPromosPermission: false,
} as const;
const USAGE_CATEGORY = {
  value: "/usage",
  labelKey: "app.nav.categories.usage",
  shownToPromosPermission: true,
} as const;

const NavigationRoutes = {
  // Singleplayer: {
  //   Extract: "/singleplayer/extract",
  //   Import: "/singleplayer/import",
  //   Commands: "/singleplayer/commands",
  //   Delete: "/singleplayer/delete",
  // },
  Multiplayer: {
    // Identify: "/multiplayer/identify",
    // MapViewer: "/multiplayer/map-viewer",
    TOPSMap: "/multiplayer/tops-map",
    ContributeMap: "/multiplayer/contribute-map",
    ContributeTLs: "/multiplayer/contribute-tls",
    ContributeTraders: "/multiplayer/contribute-traders",
  },
  Tools: {
    TunnelPreviewer: "/tools/tunnel-previewer",
    WaypointMacro: "/tools/waypoints",
    AlloyCalculator: "/tools/alloy-calculator",
    CharcoalCalculator: "/tools/charcoal-calculator",
    RapidsCalculator: "/tools/rapids-calculator",
  },
  Market: {
    Overview: "/market",
    Listings: "/market/listings",
    Items: "/market/items",
    PriceIndex: "/market/price-index",
    Insights: "/market/insights",
    Converter: "/market/converter",
    Orders: "/market/orders",
    Leaderboards: "/market/leaderboards",
    Players: "/market/players",
    Map: "/market/map",
  },
  Rarity: {
    Rocks: "/rarity/rocks",
    LootPools: "/rarity/loot-pools",
  },
  General: {},
  Manage: {
    ApiKeys: "/manage/api-keys",
    Users: "/manage/users",
    BannedIPs: "/manage/banned-ips",
    Flags: "/manage/flags",
    FeatureFlags: "/manage/feature-flags",
    Maintenance: "/manage/maintenance",
    Resources: "/manage/resources",
    Licenses: "/manage/licenses",
    ProgramDownloads: "/manage/program-downloads",
    Promos: "/manage/promos",
  },
  Audit: {
    Translocators: "/audit/translocators",
    Traders: "/audit/traders",
    MapFeaturesTraders: "/audit/map-features-traders",
    MapFeaturesTranslocators: "/audit/map-features-translocators",
    AuctionHouse: "/audit/auction-house",
    TLScreenshots: "/audit/tl-screenshots",
    ElkWalkable: "/audit/elk-walkable",
    RoutePlanner: "/audit/route-planner",
    Landmarks: "/audit/landmarks",
    Backups: "/audit/backups",
  },
  Usage: {
    Overview: "/usage",
  },
} as const;
type SubTab<V extends any = string> = {
  value: V;
  labelKey: PathOf<TranslationSchema>;
  chip?: PathOf<TranslationSchema>;
  chipShownUntil?: string;
  disabled?: boolean;
  shownToPromosPermission?: boolean;
};
type SubtabKey = keyof typeof NavigationRoutes;
type SubtabKeyToValue<K extends SubtabKey> =
  (typeof NavigationRoutes)[K][keyof (typeof NavigationRoutes)[K]];

type Subtabs = {
  [K in SubtabKey as `/${Lowercase<K>}`]: SubTab<SubtabKeyToValue<K>>[];
};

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
const subTabs: Subtabs = {
  // "/singleplayer": [
  //   { value: "/singleplayer/extract", labelKey: "app.nav.subtabs.extract" },
  //   { value: "/singleplayer/import", labelKey: "app.nav.subtabs.import" },
  //   { value: "/singleplayer/commands", labelKey: "app.nav.subtabs.commands" },
  //   { value: "/singleplayer/delete", labelKey: "app.nav.subtabs.delete" },
  // ],
  "/multiplayer": [
    // { value: "/multiplayer/identify", labelKey: "app.nav.subtabs.identifyMaps" },
    // { value: "/multiplayer/map-viewer", labelKey: "app.nav.subtabs.localMapViewer" },
    { value: "/multiplayer/tops-map", labelKey: "app.nav.subtabs.topsMapViewer" },
    {
      value: "/multiplayer/contribute-map",
      labelKey: "app.nav.subtabs.contributeMap",
      disabled: true,
    },
    {
      value: "/multiplayer/contribute-tls",
      labelKey: "app.nav.subtabs.contributeTls",
      chip: "app.nav.chip.new",
      chipShownUntil: "2026-05-23",
    },
    {
      value: "/multiplayer/contribute-traders",
      labelKey: "app.nav.subtabs.contributeTraders",
      chip: "app.nav.chip.new",
      chipShownUntil: "2026-06-02",
      disabled: true,
    },
  ],
  "/general": [],
  "/market": [
    { value: "/market", labelKey: "app.nav.subtabs.marketOverview" },
    { value: "/market/listings", labelKey: "app.nav.subtabs.marketListings" },
    { value: "/market/items", labelKey: "app.nav.subtabs.marketItems" },
    { value: "/market/price-index", labelKey: "app.nav.subtabs.marketPriceIndex" },
    { value: "/market/insights", labelKey: "app.nav.subtabs.marketInsights" },
    { value: "/market/converter", labelKey: "app.nav.subtabs.marketConverter" },
    { value: "/market/orders", labelKey: "app.nav.subtabs.marketOrders" },
    { value: "/market/leaderboards", labelKey: "app.nav.subtabs.marketLeaderboards" },
    { value: "/market/players", labelKey: "app.nav.subtabs.marketPlayers" },
    { value: "/market/map", labelKey: "app.nav.subtabs.marketMap" },
  ],
  "/tools": [
    { value: "/tools/tunnel-previewer", labelKey: "app.nav.subtabs.tunnelPreviewer" },
    { value: "/tools/waypoints", labelKey: "app.nav.subtabs.waypointMacro" },
    { value: "/tools/alloy-calculator", labelKey: "app.nav.subtabs.alloyCalculator" },
    { value: "/tools/charcoal-calculator", labelKey: "app.nav.subtabs.charcoalCalculator" },
    { value: "/tools/rapids-calculator", labelKey: "app.nav.subtabs.rapidsCalculator" },
  ],
  "/rarity": [
    { value: "/rarity/rocks", labelKey: "app.nav.subtabs.rarityRocks" },
    { value: "/rarity/loot-pools", labelKey: "app.nav.subtabs.rarityLootPools" },
  ],
  "/manage": [
    { value: "/manage/api-keys", labelKey: "app.nav.subtabs.apiKeys" },
    { value: "/manage/users", labelKey: "app.nav.subtabs.users" },
    { value: "/manage/banned-ips", labelKey: "app.nav.subtabs.bannedIps" },
    { value: "/manage/flags", labelKey: "app.nav.subtabs.flags" },
    { value: "/manage/feature-flags", labelKey: "app.nav.subtabs.featureFlags" },
    { value: "/manage/maintenance", labelKey: "app.nav.subtabs.maintenance" },
    { value: "/manage/resources", labelKey: "app.nav.subtabs.resources" },
    { value: "/manage/licenses", labelKey: "app.nav.subtabs.licenses" },
    { value: "/manage/program-downloads", labelKey: "app.nav.subtabs.programDownloads" },
    { value: "/manage/promos", labelKey: "app.nav.subtabs.promos", shownToPromosPermission: true },
  ],
  "/audit": [
    { value: "/audit/translocators", labelKey: "app.nav.subtabs.translocators" },
    { value: "/audit/traders", labelKey: "app.nav.subtabs.traders" },
    { value: "/audit/map-features-traders", labelKey: "app.nav.subtabs.mapFeaturesTraders" },
    {
      value: "/audit/map-features-translocators",
      labelKey: "app.nav.subtabs.mapFeaturesTranslocators",
    },
    { value: "/audit/auction-house", labelKey: "app.nav.subtabs.auctionHouse" },
    { value: "/audit/tl-screenshots", labelKey: "app.nav.subtabs.tlScreenshots" },
    { value: "/audit/elk-walkable", labelKey: "app.nav.subtabs.elkWalkable" },
    { value: "/audit/landmarks", labelKey: "app.nav.subtabs.landmarks" },
    { value: "/audit/backups", labelKey: "app.nav.subtabs.backups" },
  ],
  "/usage": [],
};

function getActiveCategory(pathname: string): `/${Lowercase<SubtabKey>}` | null {
  for (const cat of [...BASE_CATEGORIES, ADMIN_CATEGORY, AUDIT_CATEGORY, USAGE_CATEGORY]) {
    if (pathname.startsWith(cat.value)) return cat.value;
  }
  // Standalone pages like /privacy and /terms intentionally have no
  // active tab. The root path "/" redirects to the TOPS map viewer, so
  // we don't need to special-case it here.
  return null;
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

export function AppContent() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const tStatic = t as (path: StaticNavLabelKey) => string;
  const [keyOpen, setKeyOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const isAdmin = useAppSelector((state) => state.auth.isAdmin);
  const canManagePromos = useAppSelector((state) => state.auth.canManagePromos);
  const [passkeyDialog, setPasskeyDialog] = useState<{
    mode: PasskeyDialogMode;
    required: boolean;
  } | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  // Tracks the auto-claim splash. Shown briefly on first visit while we
  // fetch a free key from the public default invite. The dialog is
  // non-interactive — it appears, runs, and disappears on success.
  const [inviteClaim, setInviteClaim] = useState<{
    token: string;
    status: "pending" | "error";
    error?: string;
  } | null>(null);
  // Default-public invite discovered from the backend. Used to auto-claim
  // a key for any visitor without one. Kept in state only to gate the
  // "no invite available, contact admin" fallback notice.
  const [defaultInvite, setDefaultInvite] = useState<DefaultInviteRecord | null | undefined>(
    undefined,
  );
  const contact = useContactDialog();
  const support = useSupportDialog();
  // Reactive mirror of "is an API key currently stored?" so banners and
  // the auto-claim effect re-evaluate the moment a key is saved.
  const [hasApiKey, setHasApiKey] = useState(() => !!getStoredApiKey());
  // Captured snapshot of "why was the user kicked out" so we can render a
  // friendly banner after the global ``auth-rejected`` event fires.
  const [authRejected, setAuthRejected] = useState<{ kind: "had-key" } | { kind: "no-key" } | null>(
    null,
  );

  // Detect "API key set but no account registered yet" so we can nudge the
  // user toward the Account page (otherwise the 403 from /account/me is
  // silent and they have no idea they need to click Account → Register).
  // The queryKey includes the API key so switching keys invalidates the
  // cached answer immediately (otherwise a previously-registered key's
  // successful response would hide the dot for a freshly-pasted new key).
  const apiKey = useReduxState("auth.apiKey");
  const { data: accountData } = useQuery<AccountMeResponse>({
    queryKey: ["account-me", apiKey ?? ""],
    queryFn: getMyAccountSafe,
    enabled: !!apiKey,
    retry: false,
    // Always refetch on mount / focus so the indicator reflects reality
    // even if a stale entry was rehydrated from the persisted cache.
    staleTime: 0,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
  });

  useEffect(() => {
    if (!accountData) return;
    dispatch(setCanManagePromosAction(accountData?.extra_permissions?.manage_promos ?? false));
  }, [accountData, dispatch]);

  const needsRegister = !!apiKey && accountData?.user === null && !accountData?.is_admin;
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
  // Non-admin users granted the ``manage_promos`` permission get a slim slice
  // of the admin surface: the Promos management page and the promo analytics
  // tab on the Usage dashboard. Admins always have everything.
  const nonPublicCategories = [ADMIN_CATEGORY, AUDIT_CATEGORY, USAGE_CATEGORY];
  const nonPublicButCanViewCategories = nonPublicCategories.filter(
    (c) => (c.shownToPromosPermission && canManagePromos) || isAdmin,
  );
  const categories = [...BASE_CATEGORIES, ...nonPublicButCanViewCategories];

  const activeCategory = getActiveCategory(location.pathname);
  const allActiveSubs = activeCategory ? (subTabs[activeCategory] ?? []) : [];
  // A promo-manager (without full admin) only sees the Promos entry under the
  // Manage category — the rest of the admin tooling stays hidden.
  const activeSubs =
    !isAdmin && canManagePromos && activeCategory === "/manage"
      ? allActiveSubs.filter((t) => t.value === "/manage/promos")
      : allActiveSubs;
  const activeSub = activeSubs.find((t) => location.pathname === t.value)?.value ?? "";

  const isTopsPage = activeSub === NavigationRoutes.Multiplayer.TOPSMap;
  const isToolsPage = activeCategory === "/tools";

  useEffect(() => {
    if (!isTopsPage) return;

    // Warm the TLS connection to the WebCartographer tile host so the first
    // tiles don't each pay the ~400ms cold handshake. The tiles are fetched
    // by the tile service worker with `credentials: 'omit'` (an *anonymous*
    // connection), and browsers keep separate socket pools for credentialed
    // vs anonymous requests — so the preconnect MUST be `crossorigin`
    // ("anonymous") to warm the pool the SW actually reuses. A bare
    // dns-prefetch is added as a cheap fallback for engines that ignore
    // preconnect.
    const dnsPrefetch = document.createElement("link");
    dnsPrefetch.rel = "dns-prefetch";
    dnsPrefetch.href = "https://map.tops.vintagestory.at";

    const linkEl = document.createElement("link");
    linkEl.rel = "preconnect";
    linkEl.href = "https://map.tops.vintagestory.at";
    linkEl.crossOrigin = "anonymous";

    document.head.appendChild(dnsPrefetch);
    document.head.appendChild(linkEl);
    return () => {
      document.head.removeChild(dnsPrefetch);
      document.head.removeChild(linkEl);
    };
  }, [isTopsPage]);

  // On boot (or after a hot reload) if we already think we're admin but have
  // no live X-Admin-Session token, ask the user to verify their passkey.
  // This covers: page reload, opening a new tab, or session TTL expiry.
  useEffectWithAbort(
    ({ signal }) => {
      if (!isAdmin) return;
      if (getAdminSession()) return;
      (async () => {
        try {
          const wa = await adminWebauthnStatus();
          if (signal.aborted) return;
          if (wa.configured && wa.enrolled) {
            setPasskeyDialog({ mode: "assert", required: true });
          }
        } catch {
          // server doesn't have webauthn configured — leave admin un-gated
        }
      })();
    },
    [isAdmin],
  );

  // Refresh permission flags from the server on boot. The persisted copy is
  // only a cache and is reset to defaults whenever storage consent isn't
  // "accepted", which would otherwise leave admins demoted until they
  // re-save their key.
  useEffectWithAbort(({ signal }) => {
    if (!getStoredApiKey()) return;
    fetchAuthStatus(signal).then((status) => {
      if (status && !signal.aborted) dispatch(setAuthStatusAction(status));
    });
  }, []);

  // Apply any ``?key=`` or ``?invite=`` URL parameters on first load.
  // Both flows write to localStorage immediately — the API key is treated
  // as strictly necessary for the service to function, so no consent gate.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const keyParam = params.get("key");
    if (keyParam) {
      setApiKey(keyParam.trim());
      checkAuthStatus().then((status) => {
        dispatch(setAuthStatusAction(status));
      });
      window.history.replaceState({}, "", window.location.pathname);
      return;
    }

    const inviteParam = params.get("invite");
    if (inviteParam) {
      window.history.replaceState({}, "", window.location.pathname);
      if (!getStoredApiKey()) {
        setInviteClaim({ token: inviteParam, status: "pending" });
      }
    }
  }, []);

  // Auto-claim flow: any visitor without a stored key gets one assigned
  // automatically from the public default invite link. If no public invite
  // is configured the fallback notice is rendered later in the JSX.
  useEffectWithAbort(
    ({ ifNotAbortedThen, signal }) => {
      if (hasApiKey) {
        // Already provisioned — clear any stale discovery result.
        setDefaultInvite(null);
        return;
      }
      if (inviteClaim) return;
      if (authRejected) return; // user is banned/revoked — do NOT silently re-issue
      getDefaultPublicInvite()
        .then(
          ifNotAbortedThen((invite) => {
            setDefaultInvite(invite);
            if (invite && !signal.aborted) {
              setInviteClaim({ token: invite.token, status: "pending" });
            }
          }),
        )
        .catch(() => {
          // Network / 5xx / CORS — distinct from a real 404 ("no public
          // invite configured"). We deliberately leave ``defaultInvite``
          // as ``undefined`` so the "Access not available" fallback
          // banner does NOT fire just because the backend is unreachable.
          // The user will see the normal "no key yet" empty state until
          // the server comes back; a refresh will re-try this fetch.
        });
    },
    [hasApiKey, inviteClaim, authRejected],
  );

  // Track API key changes (saved via the dialog, claimed via invite, pasted
  // from a ``?key=`` URL, or written by another tab). Covers both our own
  // ``api-key-change`` custom event (same tab) and the native ``storage``
  // event (cross-tab).
  useEffect(() => {
    function syncFromStorage() {
      setHasApiKey(!!getStoredApiKey());
    }
    window.addEventListener(API_KEY_CHANGE_EVENT, syncFromStorage);
    window.addEventListener("storage", syncFromStorage);
    return () => {
      window.removeEventListener(API_KEY_CHANGE_EVENT, syncFromStorage);
      window.removeEventListener("storage", syncFromStorage);
    };
  }, []);

  // Listen for the global ``auth-rejected`` event fired by api.ts on a 401
  // response. We snapshot the user's situation (has a stored key? has
  // accepted browser storage?) so we can render a contextual banner that
  // tells them what to do next. We also navigate back to the home page via
  // react-router (instead of the previous full-page reload) so the banner
  // survives the redirect.
  useEffect(() => {
    function onAuthRejected() {
      const hadKey = !!getStoredApiKey();
      // 401 means the backend rejected this key. Drop the cached
      // admin/contributor flags so the UI no longer thinks we're admin.
      dispatch(setIsAdminAction(false));
      dispatch(setCanContributeAction(false));
      // Only surface the banner if the user actually had a key that got
      // rejected (revoked / banned / account deleted). Anonymous visitors
      // get a 401 simply because they have no key yet — that's the normal
      // first-load state and the auto-claim flow (or the "no public invite"
      // fallback notice) will handle it without scaring them.
      if (hadKey) {
        setAuthRejected({ kind: "had-key" });
      }
      // if (window.location.pathname !== "/") {
      //   navigate("/", { replace: true });
      // }
    }
    window.addEventListener("auth-rejected", onAuthRejected);
    return () => window.removeEventListener("auth-rejected", onAuthRejected);
  }, [navigate]);

  // Auto-claim whenever a pending invite enters the state machine. The
  // dialog is purely informational — there is no "Claim" button anymore.
  useEffectWithAbort(
    ({ signal }) => {
      if (!inviteClaim || inviteClaim.status !== "pending") return;
      (async () => {
        try {
          const result = await claimInvite(inviteClaim.token);
          if (signal.aborted) return;
          setApiKey(result.key);
          const status = await checkAuthStatus();
          if (signal.aborted) return;
          dispatch(setAuthStatusAction(status));
          // Success: silently dismiss the splash. The api-key-change event
          // already updated ``hasApiKey`` so the rest of the UI lights up.
          setInviteClaim(null);
        } catch (e: unknown) {
          if (signal.aborted) return;
          const msg = e instanceof Error ? e.message : "Could not set up access automatically";
          setInviteClaim((prev) => prev && { ...prev, status: "error", error: msg });
        }
      })();
    },
    [inviteClaim],
  );

  return (
    <div className="min-h-screen flex flex-col bg-background overflow-x-clip">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-100 focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:ring-2 focus:ring-ring"
      >
        {t("app.skipToContent")}
      </a>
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
      <main
        id="main-content"
        tabIndex={-1}
        className={cn(
          "container mx-auto px-4 py-6 max-w-6xl flex-1 w-full outline-none",
          // The TOPS map uses a sidebar + map layout that benefits from the extra width.
          isTopsPage && "max-w-12xl",
          isToolsPage && "max-w-8xl",
        )}
      >
        {authRejected && (
          <AuthRejectedBanner
            kind={authRejected.kind}
            onDismiss={() => setAuthRejected(null)}
            onOpenApiKey={() => {
              setAuthRejected(null);
              setKeyOpen(true);
            }}
          />
        )}
        <ErrorBoundary fallback={null}>
          <EventPromoBanner />
        </ErrorBoundary>
        {/* Fallback notice when no public invite link is configured and the
            visitor has no key. Auto-claim cannot run; an admin must hand out
            an invite link or paste a key directly via the API Key dialog. */}
        {!hasApiKey && !inviteClaim && !authRejected && defaultInvite === null && (
          <Card className="mb-4 border-amber-300 bg-amber-50/70 dark:bg-amber-950/30">
            <CardContent className="p-4 space-y-1">
              <p className="font-medium text-foreground">{t("app.access.unavailableTitle")}</p>
              <p className="text-sm text-muted-foreground">
                {t("app.access.unavailableDescription")}
              </p>
            </CardContent>
          </Card>
        )}
        <Routes>
          {/* The vast majority of visitors come for the TOPS map viewer, so
              send them straight there instead of greeting them with the
              project intro. The intro / tool overview is still reachable via
              the "General" tab in the nav. */}
          <Route path="/" element={<Navigate to="/general" replace />} />
          <Route path="/singleplayer" element={<Navigate to="/singleplayer/extract" replace />} />
          <Route
            path="/singleplayer/extract"
            element={
              <ErrorBoundary title="Extract failed" resetKeys={[location.pathname]}>
                <ExtractPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/singleplayer/import"
            element={
              <ErrorBoundary title="Import failed" resetKeys={[location.pathname]}>
                <ImportPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/singleplayer/commands"
            element={
              <ErrorBoundary title="Commands failed" resetKeys={[location.pathname]}>
                <CommandsPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/singleplayer/delete"
            element={
              <ErrorBoundary title="Delete failed" resetKeys={[location.pathname]}>
                <DeletePage />
              </ErrorBoundary>
            }
          />
          <Route path="/multiplayer" element={<Navigate to="/multiplayer/tops-map" replace />} />
          <Route
            path="/multiplayer/identify"
            element={
              <ErrorBoundary title="Identify failed" resetKeys={[location.pathname]}>
                <IdentifyMapsPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/multiplayer/map-viewer"
            element={
              <ErrorBoundary title="Map Viewer failed" resetKeys={[location.pathname]}>
                <MapViewPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/multiplayer/tops-map"
            element={
              <ErrorBoundary title="TOPS Map failed" resetKeys={[location.pathname]}>
                <TOPSMapViewPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/multiplayer/contribute"
            element={
              <ErrorBoundary title="Contribute failed" resetKeys={[location.pathname]}>
                <ContributePage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/multiplayer/contribute-map"
            element={
              <ErrorBoundary title="Contribute Map failed" resetKeys={[location.pathname]}>
                <ContributePage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/multiplayer/contribute-tls"
            element={
              <ErrorBoundary title="Contribute TLs failed" resetKeys={[location.pathname]}>
                <ContributeTLsPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/multiplayer/contribute-traders"
            element={
              <ErrorBoundary title="Contribute Traders failed" resetKeys={[location.pathname]}>
                <ContributeTradersPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/manage"
            element={<Navigate to={isAdmin ? "/manage/api-keys" : "/manage/promos"} replace />}
          />
          <Route
            path="/manage/api-keys"
            element={
              <ErrorBoundary title="API Keys failed" resetKeys={[location.pathname]}>
                <ApiKeysPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/manage/users"
            element={
              <ErrorBoundary title="Users failed" resetKeys={[location.pathname]}>
                <AdminUsersPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/manage/banned-ips"
            element={
              <ErrorBoundary title="Banned IPs failed" resetKeys={[location.pathname]}>
                <AdminBannedIpsPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/manage/flags"
            element={
              <ErrorBoundary title="Flags failed" resetKeys={[location.pathname]}>
                <AdminFlagsPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/manage/feature-flags"
            element={
              <ErrorBoundary title="Feature Flags failed" resetKeys={[location.pathname]}>
                <AdminFeatureFlagsPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/manage/maintenance"
            element={
              <ErrorBoundary title="Maintenance failed" resetKeys={[location.pathname]}>
                <AdminMaintenancePage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/manage/resources"
            element={
              <ErrorBoundary title="Resources failed" resetKeys={[location.pathname]}>
                <AdminResourcesPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/manage/licenses"
            element={
              <ErrorBoundary title="Licenses failed" resetKeys={[location.pathname]}>
                <AdminLicensesPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/manage/program-downloads"
            element={
              <ErrorBoundary title="Program Downloads failed" resetKeys={[location.pathname]}>
                <AdminProgramDownloadsPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/manage/promos"
            element={
              <ErrorBoundary title="Promos failed" resetKeys={[location.pathname]}>
                <AdminPromosPage />
              </ErrorBoundary>
            }
          />
          <Route path="/audit" element={<Navigate to="/audit/translocators" replace />} />
          <Route
            path="/audit/translocators"
            element={
              <ErrorBoundary title="Translocators failed" resetKeys={[location.pathname]}>
                <AdminTranslocatorsPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/audit/traders"
            element={
              <ErrorBoundary title="Traders failed" resetKeys={[location.pathname]}>
                <AdminTradersPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/audit/map-features-traders"
            element={
              <ErrorBoundary title="Map-features traders failed" resetKeys={[location.pathname]}>
                <AdminMapFeaturesTradersPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/audit/map-features-translocators"
            element={
              <ErrorBoundary
                title="Map-features Translocators failed"
                resetKeys={[location.pathname]}
              >
                <AdminMapFeaturesTranslocatorsPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/audit/auction-house"
            element={
              <ErrorBoundary title="Auction house failed" resetKeys={[location.pathname]}>
                <AdminAuctionPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/audit/tl-screenshots"
            element={
              <ErrorBoundary title="TL Screenshots failed" resetKeys={[location.pathname]}>
                <AdminTLScreenshotsPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/audit/elk-walkable"
            element={
              <ErrorBoundary title="Elk-walkable failed" resetKeys={[location.pathname]}>
                <AdminElkWalkablePage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/audit/landmarks"
            element={
              <ErrorBoundary title="Landmarks failed" resetKeys={[location.pathname]}>
                <AdminLandmarksPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/audit/backups"
            element={
              <ErrorBoundary title="Backups failed" resetKeys={[location.pathname]}>
                <AdminBackupsOverviewPage />
              </ErrorBoundary>
            }
          />
          {/* Legacy /manage/* audit routes → redirect to their new /audit/* home */}
          <Route
            path="/manage/waypoints-backup"
            element={<Navigate to="/audit/landmarks" replace />}
          />
          <Route path="/audit/waypoints" element={<Navigate to="/audit/landmarks" replace />} />
          <Route
            path="/manage/translocators"
            element={<Navigate to="/audit/translocators" replace />}
          />
          <Route path="/manage/traders" element={<Navigate to="/audit/traders" replace />} />
          <Route
            path="/manage/tl-screenshots"
            element={<Navigate to="/audit/tl-screenshots" replace />}
          />
          <Route
            path="/manage/elk-walkable"
            element={<Navigate to="/audit/elk-walkable" replace />}
          />
          <Route
            path="/manage/map-features-traders"
            element={<Navigate to="/audit/map-features-traders" replace />}
          />
          <Route
            path="/download/:token"
            element={
              <ErrorBoundary title="Download failed" resetKeys={[location.pathname]}>
                <DownloadPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/usage"
            element={
              <ErrorBoundary title="Usage failed" resetKeys={[location.pathname]}>
                <AdminUsagePage promoOnly={!isAdmin} />
              </ErrorBoundary>
            }
          />
          <Route
            path="/public/road-workers"
            element={
              <ErrorBoundary title="Road workers page failed" resetKeys={[location.pathname]}>
                <PublicRoadWorkersPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/tools/tunnel-previewer"
            element={
              <ErrorBoundary title="Tools failed" resetKeys={[location.pathname]}>
                <ToolsTunnelPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/tools/waypoints"
            element={
              <ErrorBoundary title="Tools failed" resetKeys={[location.pathname]}>
                <ToolsWaypointMacroPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/tools/alloy-calculator"
            element={
              <ErrorBoundary title="Tools failed" resetKeys={[location.pathname]}>
                <ToolsAlloyCalculatorPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/tools/charcoal-calculator"
            element={
              <ErrorBoundary title="Tools failed" resetKeys={[location.pathname]}>
                <ToolsCharcoalCalculatorPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/tools/rapids-calculator"
            element={
              <ErrorBoundary title="Tools failed" resetKeys={[location.pathname]}>
                <ToolsRapidsCalculatorPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/market"
            element={
              <ErrorBoundary title="Auction House failed" resetKeys={[location.pathname]}>
                <MarketOverviewPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/market/listings"
            element={
              <ErrorBoundary title="Auction House failed" resetKeys={[location.pathname]}>
                <MarketListingsPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/market/insights"
            element={
              <ErrorBoundary title="Auction House failed" resetKeys={[location.pathname]}>
                <MarketInsightsPage />
              </ErrorBoundary>
            }
          />
          <Route path="/market/inflation" element={<Navigate to="/market/price-index" replace />} />
          <Route
            path="/market/price-index"
            element={
              <ErrorBoundary title="Auction House failed" resetKeys={[location.pathname]}>
                <MarketPriceIndexPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/market/converter"
            element={
              <ErrorBoundary title="Auction House failed" resetKeys={[location.pathname]}>
                <MarketConverterPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/market/orders"
            element={
              <ErrorBoundary title="Orders failed" resetKeys={[location.pathname]}>
                <MarketOrdersPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/market/orders/:id"
            element={
              <ErrorBoundary title="Orders failed" resetKeys={[location.pathname]}>
                <OrderDetailPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/market/leaderboards"
            element={
              <ErrorBoundary title="Auction House failed" resetKeys={[location.pathname]}>
                <MarketLeaderboardsPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/market/map"
            element={
              <ErrorBoundary title="Auction House failed" resetKeys={[location.pathname]}>
                <MarketMapPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/market/items"
            element={
              <ErrorBoundary title="Auction House failed" resetKeys={[location.pathname]}>
                <MarketItemsPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/market/items/:itemId"
            element={
              <ErrorBoundary title="Auction House failed" resetKeys={[location.pathname]}>
                <MarketItemPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/market/players"
            element={
              <ErrorBoundary title="Auction House failed" resetKeys={[location.pathname]}>
                <MarketPlayersPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/market/players/:uid"
            element={
              <ErrorBoundary title="Auction House failed" resetKeys={[location.pathname]}>
                <MarketPlayerPage />
              </ErrorBoundary>
            }
          />
          <Route path="/rarity" element={<Navigate to="/rarity/rocks" replace />} />
          <Route
            path="/rarity/rocks"
            element={
              <ErrorBoundary title="Rarity failed" resetKeys={[location.pathname]}>
                <RockRarityPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/rarity/loot-pools"
            element={
              <ErrorBoundary title="Rarity failed" resetKeys={[location.pathname]}>
                <LootPoolRarityPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/account"
            element={
              <ErrorBoundary title="Account failed" resetKeys={[location.pathname]}>
                <AccountPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/preferences"
            element={
              <ErrorBoundary title="Preferences failed" resetKeys={[location.pathname]}>
                <PreferencesPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/general"
            element={
              <ErrorBoundary title="General failed" resetKeys={[location.pathname]}>
                <GeneralPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/privacy"
            element={
              <ErrorBoundary title="Privacy failed" resetKeys={[location.pathname]}>
                <PrivacyPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/terms"
            element={
              <ErrorBoundary title="Terms failed" resetKeys={[location.pathname]}>
                <TermsPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/blog"
            element={
              <ErrorBoundary title="Blog failed" resetKeys={[location.pathname]}>
                <BlogIndexPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="/blog/:slug"
            element={
              <ErrorBoundary title="Blog Post failed" resetKeys={[location.pathname]}>
                <BlogPostPage />
              </ErrorBoundary>
            }
          />
          <Route
            path="*"
            element={
              <ErrorBoundary title="Not found" resetKeys={[location.pathname]}>
                <NotFoundPage />
              </ErrorBoundary>
            }
          />
        </Routes>
      </main>
      <footer className="border-t mt-8">
        <div className="container mx-auto px-4 py-4 text-xs text-muted-foreground flex flex-wrap items-center justify-between gap-2">
          <span>{t("app.footer.fanProject")}</span>
          <span className="flex gap-3">
            <NavLink
              to="/blog"
              className="hover:text-foreground underline-offset-2 hover:underline"
            >
              {t("app.footer.blog")}
            </NavLink>
            <NavLink
              to="/privacy"
              className="hover:text-foreground underline-offset-2 hover:underline"
            >
              {t("app.footer.privacy")}
            </NavLink>
            <NavLink
              to="/terms"
              className="hover:text-foreground underline-offset-2 hover:underline"
            >
              {t("app.footer.terms")}
            </NavLink>
            <a
              href="https://github.com/sebmeister2077/the-cairn"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-foreground underline-offset-2 hover:underline"
            >
              {t("app.footer.sourceCode")}
            </a>
            <button
              type="button"
              onClick={contact.openDialog}
              className="hover:text-foreground underline-offset-2 hover:underline cursor-pointer"
            >
              {t("app.footer.contact")}
            </button>
            {hasSupport && (
              <button
                type="button"
                onClick={support.openDialog}
                className="hover:text-foreground underline-offset-2 hover:underline cursor-pointer"
              >
                {t("app.footer.support")}
              </button>
            )}
            <button
              type="button"
              onClick={openCookieSettings}
              className="hover:text-foreground underline-offset-2 hover:underline cursor-pointer"
            >
              {t("app.footer.cookies")}
            </button>
          </span>
        </div>
      </footer>
      <ContactDialog open={contact.open} onClose={contact.closeDialog} />
      <SupportDialog open={support.open} onClose={support.closeDialog} />
      <ApiKeyDialog
        open={keyOpen}
        onClose={() => setKeyOpen(false)}
        onAdminPasskeyNeeded={(mode) => setPasskeyDialog({ mode, required: mode === "assert" })}
      />

      {passkeyDialog && (
        <AdminPasskeyDialog
          open={true}
          mode={passkeyDialog.mode}
          required={passkeyDialog.required}
          onClose={() => setPasskeyDialog(null)}
          onSuccess={() => setPasskeyDialog(null)}
        />
      )}

      {/* Auto-claim splash. Non-interactive: appears while we silently fetch
          a free key for first-time visitors and auto-dismisses on success.
          Only the error state offers a button (to close the splash). */}
      {inviteClaim && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <Card className="w-full max-w-sm">
            <CardHeader>
              <CardTitle>
                {inviteClaim.status === "error" ? "Setup failed" : "Setting up…"}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {inviteClaim.status === "pending" && (
                <p className="text-sm text-muted-foreground text-center py-2">
                  One moment while we get you ready…
                </p>
              )}
              {inviteClaim.status === "error" && (
                <>
                  <p className="text-sm text-destructive">{inviteClaim.error}</p>
                  <p className="text-xs text-muted-foreground">
                    Please try refreshing the page, or contact an administrator if the problem
                    persists.
                  </p>
                  <Button variant="outline" onClick={() => setInviteClaim(null)} className="w-full">
                    Close
                  </Button>
                </>
              )}
            </CardContent>
          </Card>
        </div>
      )}
      <CookieConsent />
    </div>
  );
}
