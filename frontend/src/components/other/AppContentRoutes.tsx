import { ApiKeysPage } from "@/pages/admin/AdminApiKeysPage";
import { AdminBannedIpsPage } from "@/pages/admin/AdminBannedIpsPage";
import { AdminFeatureFlagsPage } from "@/pages/admin/AdminFeatureFlagsPage";
import { AdminFlagsPage } from "@/pages/admin/AdminFlagsPage";
import { AdminLicensesPage } from "@/pages/admin/AdminLicensesPage";
import { AdminMaintenancePage } from "@/pages/admin/AdminMaintenancePage";
import { AdminProgramDownloadsPage } from "@/pages/admin/AdminProgramDownloadsPage";
import { AdminPromosPage } from "@/pages/admin/AdminPromosPage";
import { AdminResourcesPage } from "@/pages/admin/AdminResourcesPage";
import { AdminUsagePage } from "@/pages/admin/AdminUsagePage";
import { AdminUsersPage } from "@/pages/admin/AdminUsersPage";
import { AdminAuctionPage } from "@/pages/audit/AdminAuctionPage";
import { AdminBackupsOverviewPage } from "@/pages/audit/AdminBackupsOverviewPage";
import { AdminElkWalkablePage } from "@/pages/audit/AdminElkWalkablePage";
import { AdminLandmarksPage } from "@/pages/audit/AdminLandmarksPage";
import { AdminMapFeaturesTradersPage } from "@/pages/audit/AdminMapFeaturesTradersPage";
import { AdminMapFeaturesTranslocatorsPage } from "@/pages/audit/AdminMapFeaturesTranslocatorsPage";
import { AdminTLScreenshotsPage } from "@/pages/audit/AdminTLScreenshotsPage";
import { AdminTradersPage } from "@/pages/audit/AdminTradersPage";
import { AdminTranslocatorsPage } from "@/pages/audit/AdminTranslocatorsPage";
import { BlogIndexPage } from "@/pages/blog/BlogIndexPage";
import { BlogPostPage } from "@/pages/blog/BlogPostPage";
import { MarketConverterPage } from "@/pages/market/MarketConverterPage";
import { MarketInsightsPage } from "@/pages/market/MarketInsightsPage";
import { MarketItemPage } from "@/pages/market/MarketItemPage";
import { MarketItemsPage } from "@/pages/market/MarketItemsPage";
import { MarketLeaderboardsPage } from "@/pages/market/MarketLeaderboardsPage";
import { MarketListingsPage } from "@/pages/market/MarketListingsPage";
import { MarketMapPage } from "@/pages/market/MarketMapPage";
import { MarketOrdersPage } from "@/pages/market/MarketOrdersPage";
import { MarketOverviewPage } from "@/pages/market/MarketOverviewPage";
import { MarketPlayerPage } from "@/pages/market/MarketPlayerPage";
import { MarketPlayersPage } from "@/pages/market/MarketPlayersPage";
import { MarketPriceIndexPage } from "@/pages/market/MarketPriceIndexPage";
import { OrderDetailPage } from "@/pages/market/OrderDetailPage";
import { ContributePage } from "@/pages/multiplayer/ContributePage";
import { ContributeTLsPage } from "@/pages/multiplayer/ContributeTLsPage";
import { ContributeTradersPage } from "@/pages/multiplayer/ContributeTradersPage";
import { IdentifyMapsPage } from "@/pages/multiplayer/IdentifyMapsPage";
import { MapViewPage } from "@/pages/multiplayer/MapViewPage";
import { TOPSMapViewPage } from "@/pages/multiplayer/TOPSMapViewPage";
import { AccountPage } from "@/pages/other/AccountPage";
import { DownloadPage } from "@/pages/other/DownloadPage";
import { GeneralPage } from "@/pages/other/GeneralPage";
import { NotFoundPage } from "@/pages/other/NotFoundPage";
import { PreferencesPage } from "@/pages/other/PreferencesPage";
import { PrivacyPage } from "@/pages/other/PrivacyPage";
import { TermsPage } from "@/pages/other/TermsPage";
import { PublicRoadWorkersPage } from "@/pages/public/PublicRoadWorkersPage";
import { LootPoolRarityPage } from "@/pages/rarity/LootPoolRarityPage";
import { RockRarityPage } from "@/pages/rarity/RockRarityPage";
import { CommandsPage } from "@/pages/singleplayer/CommandsPage";
import { DeletePage } from "@/pages/singleplayer/DeletePage";
import { ExtractPage } from "@/pages/singleplayer/ExtractPage";
import { ImportPage } from "@/pages/singleplayer/ImportPage";
import { ToolsAlloyCalculatorPage } from "@/pages/tools/ToolsAlloyCalculatorPage";
import { ToolsCharcoalCalculatorPage } from "@/pages/tools/ToolsCharcoalCalculatorPage";
import { ToolsRapidsCalculatorPage } from "@/pages/tools/ToolsRapidsCalculatorPage";
import { ToolsTunnelPage } from "@/pages/tools/ToolsTunnelPage";
import { ToolsWaypointMacroPage } from "@/pages/tools/ToolsWaypointMacroPage";
import { Navigate, Route, Routes } from "react-router-dom";
import { ErrorBoundary } from "./ErrorBoundary";
import type { JSX } from "react";
import { useReduxState } from "@/store/hooks";

type RouteItem =
  | {
      type: "redirect";
      path: string;
      to: string;
    }
  | {
      type: "route";
      path: string;
      errorTitle: string;
      component(): JSX.Element;
    };

export function AppContentRoutes() {
  const isAdmin = useReduxState("auth.isAdmin");
  return (
    <Routes>
      {/* // "/manage" redirect depends on isAdmin, so it stays inline in the JSX. */}
      <Route
        path="/manage"
        element={<Navigate to={isAdmin ? "/manage/api-keys" : "/manage/promos"} replace />}
      />
      {routesList.map((r) =>
        r.type === "route" ? (
          <Route
            key={r.path}
            path={r.path}
            element={
              <ErrorBoundary title={r.errorTitle} resetKeys={[location.pathname]}>
                <r.component />
              </ErrorBoundary>
            }
          />
        ) : (
          <Route path={r.path} element={<Navigate to={r.to} replace />} />
        ),
      )}

      <Route
        path="*"
        element={
          <ErrorBoundary title="Not found" resetKeys={[location.pathname]}>
            <NotFoundPage />
          </ErrorBoundary>
        }
      />
    </Routes>
  );
}

const routesList: RouteItem[] = [
  // Redirects are mirrored as permanent server redirects in vercel.json so
  // crawlers don't index the source path as a duplicate of its target.
  {
    /* The vast majority of visitors come for the TOPS map viewer, so
              send them straight there instead of greeting them with the
              project intro. The intro / tool overview is still reachable via
              the "General" tab in the nav. */
    type: "redirect",
    path: "/",
    to: "/general",
  },
  {
    type: "redirect",
    path: "/singleplayer",
    to: "/singleplayer/extract",
  },
  {
    type: "route",
    path: "/general",
    errorTitle: "General page failed",
    component: GeneralPage,
  },
  {
    type: "route",
    path: "/singleplayer/extract",
    errorTitle: "Extract page failed",
    component: ExtractPage,
  },
  {
    type: "route",
    path: "/singleplayer/import",
    errorTitle: "Import page failed",
    component: ImportPage,
  },
  {
    type: "route",
    path: "/singleplayer/commands",
    errorTitle: "Commands page failed",
    component: CommandsPage,
  },
  {
    type: "route",
    path: "/singleplayer/delete",
    errorTitle: "Delete page failed",
    component: DeletePage,
  },
  {
    type: "redirect",
    path: "/multiplayer",
    to: "/multiplayer/tops-map",
  },
  {
    type: "route",
    path: "/multiplayer/identify",
    errorTitle: "Identify page failed",
    component: IdentifyMapsPage,
  },
  {
    type: "route",
    path: "/multiplayer/map-viewer",
    errorTitle: "Map Viewer page failed",
    component: MapViewPage,
  },
  {
    type: "route",
    path: "/multiplayer/tops-map",
    errorTitle: "TOPS Map page failed",
    component: TOPSMapViewPage,
  },
  {
    type: "route",
    path: "/multiplayer/contribute",
    errorTitle: "Contribute page failed",
    component: ContributePage,
  },
  {
    type: "route",
    path: "/multiplayer/contribute-map",
    errorTitle: "Contribute Map page failed",
    component: ContributePage,
  },
  {
    type: "route",
    path: "/multiplayer/contribute-tls",
    errorTitle: "Contribute TLs page failed",
    component: ContributeTLsPage,
  },
  {
    type: "route",
    path: "/multiplayer/contribute-traders",
    errorTitle: "Contribute Traders page failed",
    component: ContributeTradersPage,
  },
  {
    type: "route",
    path: "/manage/api-keys",
    errorTitle: "API Keys page failed",
    component: ApiKeysPage,
  },
  {
    type: "route",
    path: "/manage/users",
    errorTitle: "Users page failed",
    component: AdminUsersPage,
  },
  {
    type: "route",
    path: "/manage/banned-ips",
    errorTitle: "Banned IPs page failed",
    component: AdminBannedIpsPage,
  },
  {
    type: "route",
    path: "/manage/flags",
    errorTitle: "Flags page failed",
    component: AdminFlagsPage,
  },
  {
    type: "route",
    path: "/manage/feature-flags",
    errorTitle: "Feature Flags page failed",
    component: AdminFeatureFlagsPage,
  },
  {
    type: "route",
    path: "/manage/maintenance",
    errorTitle: "Maintenance page failed",
    component: AdminMaintenancePage,
  },
  {
    type: "route",
    path: "/manage/resources",
    errorTitle: "Resources page failed",
    component: AdminResourcesPage,
  },
  {
    type: "route",
    path: "/manage/licenses",
    errorTitle: "Licenses page failed",
    component: AdminLicensesPage,
  },
  {
    type: "route",
    path: "/manage/program-downloads",
    errorTitle: "Program Downloads page failed",
    component: AdminProgramDownloadsPage,
  },
  {
    type: "route",
    path: "/manage/promos",
    errorTitle: "Promos page failed",
    component: AdminPromosPage,
  },
  {
    type: "redirect",
    path: "/audit",
    to: "/audit/translocators",
  },
  {
    type: "route",
    path: "/audit/translocators",
    errorTitle: "Translocators page failed",
    component: AdminTranslocatorsPage,
  },
  {
    type: "route",
    path: "/audit/traders",
    errorTitle: "Traders page failed",
    component: AdminTradersPage,
  },
  {
    type: "route",
    path: "/audit/map-features-traders",
    errorTitle: "Map-features traders page failed",
    component: AdminMapFeaturesTradersPage,
  },
  {
    type: "route",
    path: "/audit/map-features-translocators",
    errorTitle: "Map-features translocators page failed",
    component: AdminMapFeaturesTranslocatorsPage,
  },
  {
    type: "route",
    path: "/audit/auction-house",
    errorTitle: "Auction house page failed",
    component: AdminAuctionPage,
  },
  {
    type: "route",
    path: "/audit/tl-screenshots",
    errorTitle: "TL Screenshots page failed",
    component: AdminTLScreenshotsPage,
  },
  {
    type: "route",
    path: "/audit/elk-walkable",
    errorTitle: "Elk-walkable page failed",
    component: AdminElkWalkablePage,
  },
  {
    type: "route",
    path: "/audit/landmarks",
    errorTitle: "Landmarks page failed",
    component: AdminLandmarksPage,
  },
  {
    type: "route",
    path: "/audit/auction-house",
    errorTitle: "Auction house page failed",
    component: AdminAuctionPage,
  },
  {
    type: "route",
    path: "/audit/backups",
    errorTitle: "Backups page failed",
    component: AdminBackupsOverviewPage,
  },
  {
    type: "route",
    path: "/download/:token",
    errorTitle: "Download page failed",
    component: DownloadPage,
  },
  {
    type: "route",
    path: "/usage",
    errorTitle: "Usage page failed",
    component: AdminUsagePage,
  },
  {
    type: "route",
    path: "/public/road-workers",
    errorTitle: "Road workers page failed",
    component: PublicRoadWorkersPage,
  },
  {
    type: "redirect",
    path: "/tools",
    to: "/tools/tunnel-previewer",
  },
  {
    type: "route",
    path: "/tools/tunnel-previewer",
    errorTitle: "Tools failed",
    component: ToolsTunnelPage,
  },
  {
    type: "route",
    path: "/tools/waypoints",
    errorTitle: "Tools failed",
    component: ToolsWaypointMacroPage,
  },
  {
    type: "route",
    path: "/tools/alloy-calculator",
    errorTitle: "Tools failed",
    component: ToolsAlloyCalculatorPage,
  },
  {
    type: "route",
    path: "/tools/charcoal-calculator",
    errorTitle: "Tools failed",
    component: ToolsCharcoalCalculatorPage,
  },
  {
    type: "route",
    path: "/tools/rapids-calculator",
    errorTitle: "Tools failed",
    component: ToolsRapidsCalculatorPage,
  },
  {
    type: "route",
    path: "/market",
    errorTitle: "Auction House failed",
    component: MarketOverviewPage,
  },
  {
    type: "route",
    path: "/market/listings",
    errorTitle: "Auction House failed",
    component: MarketListingsPage,
  },
  {
    type: "route",
    path: "/market/insights",
    errorTitle: "Auction House failed",
    component: MarketInsightsPage,
  },
  {
    type: "redirect",
    path: "/market/inflation",
    to: "/market/price-index",
  },
  {
    type: "route",
    path: "/market/price-index",
    errorTitle: "Auction House failed",
    component: MarketPriceIndexPage,
  },
  {
    type: "route",
    path: "/market/converter",
    errorTitle: "Auction House failed",
    component: MarketConverterPage,
  },
  {
    type: "route",
    path: "/market/orders",
    errorTitle: "Orders failed",
    component: MarketOrdersPage,
  },
  {
    type: "route",
    path: "/market/orders/:id",
    errorTitle: "Orders failed",
    component: OrderDetailPage,
  },
  {
    type: "route",
    path: "/market/leaderboards",
    errorTitle: "Auction House failed",
    component: MarketLeaderboardsPage,
  },
  {
    type: "route",
    path: "/market/map",
    errorTitle: "Auction House failed",
    component: MarketMapPage,
  },
  {
    type: "route",
    path: "/market/items",
    errorTitle: "Auction House failed",
    component: MarketItemsPage,
  },
  {
    type: "route",
    path: "/market/items/:itemId",
    errorTitle: "Auction House failed",
    component: MarketItemPage,
  },
  {
    type: "route",
    path: "/market/players",
    errorTitle: "Auction House failed",
    component: MarketPlayersPage,
  },
  {
    type: "route",
    path: "/market/players/:uid",
    errorTitle: "Auction House failed",
    component: MarketPlayerPage,
  },
  {
    type: "redirect",
    path: "/rarity",
    to: "/rarity/rocks",
  },
  {
    type: "route",
    path: "/rarity/rocks",
    errorTitle: "Rarity failed",
    component: RockRarityPage,
  },
  {
    type: "route",
    path: "/rarity/loot-pools",
    errorTitle: "Rarity failed",
    component: LootPoolRarityPage,
  },
  {
    type: "route",
    path: "/account",
    errorTitle: "Account failed",
    component: AccountPage,
  },
  {
    type: "route",
    path: "/preferences",
    errorTitle: "Preferences failed",
    component: PreferencesPage,
  },
  {
    type: "route",
    path: "/privacy",
    errorTitle: "Privacy failed",
    component: PrivacyPage,
  },
  {
    type: "route",
    path: "/terms",
    errorTitle: "Terms failed",
    component: TermsPage,
  },
  {
    type: "route",
    path: "/blog",
    errorTitle: "Blog failed",
    component: BlogIndexPage,
  },
  {
    type: "route",
    path: "/blog/:slug",
    errorTitle: "Blog Post failed",
    component: BlogPostPage,
  },
];
