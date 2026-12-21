import { type PathOf, type TranslationSchema } from "@/lib/i18n";
import { useAppSelector } from "@/store/hooks";
import { useLocation } from "react-router-dom";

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
export const NavigationRoutes = {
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
export type SubTab<V extends any = string> = {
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
function getActiveCategory(pathname: string): `/${Lowercase<SubtabKey>}` | null {
    for (const cat of [...BASE_CATEGORIES, ADMIN_CATEGORY, AUDIT_CATEGORY, USAGE_CATEGORY]) {
        if (pathname.startsWith(cat.value)) return cat.value;
    }
    // Standalone pages like /privacy and /terms intentionally have no
    // active tab. The root path "/" redirects to the TOPS map viewer, so
    // we don't need to special-case it here.
    return null;
}

export function useAppheaderActiveCategory() {
    const location = useLocation();
    const isAdmin = useAppSelector((state) => state.auth.isAdmin);

    const canManagePromos = useAppSelector((state) => state.auth.canManagePromos);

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



    return {
        activeCategory,
        activeSub,
        activeSubs,
        categories,
    };

}