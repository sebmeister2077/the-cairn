// Data access for the Auction House explorer.
//
// The market data is produced offline by `backend/process_auction_data.py`
// and published to the public R2 bucket (`… --publish-r2`) as static JSON
// under `auction/`. When `VITE_PUBLIC_BUCKET_ORIGIN` is set we fetch it from
// R2 at runtime (no commit/redeploy needed to refresh the market); otherwise
// we fall back to the committed static bundle under `public/auction/` for
// local dev. Fetches are cached via TanStack Query + the browser HTTP cache.
//
// Cache invalidation: the R2 data files are uploaded `immutable`, so we bust
// their cache by appending `?v=<version>` read from `manifest.json` (uploaded
// `no-cache`). A republish flips the version → every data URL changes → old
// cached copies are dropped instantly.

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type {
    AnimalInfo,
    AuctionListing,
    AuctionSummary,
    ItemCatalog,
    ItemCatalogEntry,
} from "@/models/auction";
import { DAY_MS, HOUR_MS } from "../constants/time";

const publicBucketOrigin = import.meta.env.VITE_PUBLIC_BUCKET_ORIGIN?.replace(/\/+$/, "");
// When the public bucket origin is configured, fetch the market data straight
// from R2. Otherwise fall back to the committed static bundle for local dev.
const USE_R2 = Boolean(publicBucketOrigin);
const AUCTION_BASE = USE_R2
    ? `${publicBucketOrigin}/auction`
    : `${import.meta.env.BASE_URL}auction`;

interface AuctionManifest {
    version: string;
    generatedUtc?: string;
    files?: string[];
}

async function fetchManifest(signal?: AbortSignal): Promise<AuctionManifest> {
    // `no-store`: always read the freshest pointer. The data files it names are
    // the ones that get cached hard (they're content-versioned via `?v=`).
    const res = await fetch(`${AUCTION_BASE}/manifest.json`, { signal, cache: "no-store" });
    if (!res.ok) {
        throw new Error(`Failed to load auction manifest: ${res.status}`);
    }
    return (await res.json()) as AuctionManifest;
}

/** Fetch the R2 dataset pointer. Re-checked every minute so a republish is
 *  picked up without a page reload. Disabled (never runs) in the static
 *  bundle fallback where there is no manifest. */
export function useAuctionManifest() {
    return useQuery({
        queryKey: ["auction", "manifest"],
        queryFn: ({ signal }) => fetchManifest(signal),
        enabled: USE_R2,
        staleTime: 1000 * 60, // re-check the pointer every minute
        gcTime: 1000 * 60 * 60,
        refetchOnWindowFocus: false,
    });
}

/** Current dataset version + whether the data queries may run yet.
 *  In static-bundle mode (`!USE_R2`) there is no version and queries run
 *  immediately. In R2 mode we wait for the manifest to settle; if it errors we
 *  still proceed (unversioned URL) so the explorer degrades gracefully. */
function useAuctionVersion(): { ready: boolean; version?: string } {
    const manifest = useAuctionManifest();
    if (!USE_R2) return { ready: true, version: undefined };
    if (manifest.isPending) return { ready: false, version: undefined };
    return { ready: true, version: manifest.data?.version };
}

function auctionUrl(path: string, version?: string): string {
    return version ? `${AUCTION_BASE}/${path}?v=${version}` : `${AUCTION_BASE}/${path}`;
}

/** URL for the raw auctions CSV, cache-busted by the current version. Points at
 *  the R2 bucket's `auction/` folder when a public bucket origin is configured,
 *  and at the committed `public/auction/` bundle for local dev. Returns
 *  `undefined` while the manifest (and thus the version) is still loading. */
export function useAuctionCsvUrl(): string | undefined {
    const { ready, version } = useAuctionVersion();
    if (!ready) return undefined;
    return auctionUrl("auctions.csv", version);
}

async function fetchJson<T>(path: string, version?: string, signal?: AbortSignal): Promise<T> {
    const res = await fetch(auctionUrl(path, version), { signal });
    if (!res.ok) {
        throw new Error(`Failed to load ${path}: ${res.status}`);
    }
    const data = (await res.json()) as T;
    return data;
}

// Market data is static per deploy/refresh — cache aggressively.
const STATIC_QUERY = {
    staleTime: 1 * HOUR_MS,
    gcTime: 1 * DAY_MS,
    refetchOnWindowFocus: false,
    meta: { persist: true },
} as const;

export function useAuctionListings() {
    const { ready, version } = useAuctionVersion();
    return useQuery({
        queryKey: ["auction", "listings", version],
        queryFn: async ({ signal }) => {
            const data = await fetchJson<AuctionListing[]>("listings.json", version, signal);
            refreshMarketReferences(data);
            return data;
        },
        enabled: ready,
        ...STATIC_QUERY,
        // The listings payload is ~13 MB — far larger than the localStorage
        // quota — so it must NOT be dehydrated into storage (attempting to
        // serialise it on every cache change is slow and throws QuotaExceeded).
        // The in-memory cache + the browser's HTTP cache already make reloads
        // fast; only the small summary/items artifacts opt into persistence.
        meta: undefined,
    });
}

export function useAuctionSummary(options?: { enabled?: boolean }) {
    const { ready, version } = useAuctionVersion();
    return useQuery({
        queryKey: ["auction", "summary", version],
        queryFn: ({ signal }) => fetchJson<AuctionSummary>("summary.json", version, signal),
        enabled: ready && (options?.enabled ?? true),
        ...STATIC_QUERY,
    });
}

export function useItemCatalog() {
    const { ready, version } = useAuctionVersion();
    return useQuery({
        queryKey: ["auction", "items", version],
        queryFn: ({ signal }) => fetchJson<ItemCatalog>("items.json", version, signal),
        enabled: ready,
        ...STATIC_QUERY,
    });
}

/** Stable per-item image key, matching the backend's `image_key`:
 *  `<class lower>-<bare code with '/' -> '-'>` (e.g. `item-ingot-copper`). */
function itemImageKey(code: string | null | undefined, classType: string): string | null {
    if (!code) return null;
    const bare = code.split(":").pop() ?? code;
    return `${classType.toLowerCase()}-${bare.replace(/\//g, "-")}`;
}

interface ItemImagesManifest {
    version: string;
    keys: string[];
}

/**
 * Game-rendered item/block icons (produced offline by `backend/build_item_icons.py`
 * from the game's `.blockitempngexport` output, published under `auction/icons/`).
 * Returns helpers to test for and resolve an item's image URL by its catalog
 * `code` + `classType`. The manifest is small and fetched `no-store`; a missing
 * manifest (e.g. local dev without the icon set) degrades to "no images".
 */
export function useItemImages() {
    const { ready } = useAuctionVersion();
    const q = useQuery({
        queryKey: ["auction", "itemImages"],
        queryFn: async ({ signal }) => {
            const res = await fetch(`${AUCTION_BASE}/icons/item-images.json`, {
                signal,
                cache: "no-store",
            });
            if (!res.ok) throw new Error(`Failed to load item images: ${res.status}`);
            const m = (await res.json()) as ItemImagesManifest;
            return { version: m.version, keys: new Set(m.keys) };
        },
        enabled: ready,
        staleTime: 1000 * 60 * 60,
        gcTime: 1000 * 60 * 60 * 24,
        refetchOnWindowFocus: false,
        retry: false, // absent in local dev / before the icon set is published
    });

    const data = q.data;
    return useMemo(
        () => ({
            /** URL of the item's icon, or null when it has none. */
            url(code: string | null | undefined, classType: string): string | null {
                const key = itemImageKey(code, classType);
                if (!key || !data?.keys.has(key)) return null;
                return auctionUrl(`icons/${key}.png`, data.version);
            },
            /**
             * URL of a creature render for the caught-animal market items. Tries
             * the exact creature code first, then progressively broader forms
             * (dropping sex, then age), then any ingested render that shares the
             * species/breed prefix — so a selected breed still shows a picture
             * even when only one age/sex was rendered. Null when none exist.
             */
            creatureImage(creatureCode: string | null | undefined): string | null {
                if (!creatureCode || !data) return null;
                const bare = creatureCode.replace(/^creature-/, "");
                const parts = bare.split("-");
                const candidates: string[] = [];
                for (let i = parts.length; i >= 1; i--) {
                    candidates.push(`item-creature-${parts.slice(0, i).join("-")}`);
                }
                for (const key of candidates) {
                    if (data.keys.has(key)) return auctionUrl(`icons/${key}.png`, data.version);
                }
                // Prefix fallback: any render whose key starts with this code.
                const prefix = `item-creature-${bare}`;
                for (const key of data.keys) {
                    if (key.startsWith(prefix)) return auctionUrl(`icons/${key}.png`, data.version);
                }
                return null;
            },
        }),
        [data],
    );
}

/** Format a Rusty Gears amount for display. */
export function formatGears(n: number): string {
    if (n < 1) return `${n.toFixed(2)}⚙`;
    return `${Math.round(n).toLocaleString()}⚙`;
}

/**
 * Auction House delivery fee (rusty gears) for a trader-to-trader distance,
 * mirroring the game's `DeliveryCostsByDistance` and the backend's
 * `delivery_fee_for_distance` (assumes `auctionHouseDeliveryPriceMul` = 1).
 * Short distances (≤ 200 blocks) are free.
 */
export function deliveryFeeForDistance(distance: number): number {
    if (!(distance > 0)) return 0;
    return Math.max(0, Math.ceil(3.5 * Math.log((distance - 200) / 10000 + 1)));
}

/**
 * Whether an item's price reads better per unit (or litre) than per full stack.
 * Below 2 gears per unit the per-unit figure rounds poorly, so cheap stackable
 * items are quoted per stack. Liquids have no stack and always stay per litre.
 */
export function isPricedPerUnit(item: {
    liquid: boolean;
    medianPerUnit: number | null | undefined;
    stackSize: number;
}): boolean {
    return item.liquid || (item.medianPerUnit ?? 0) >= 2 || item.stackSize <= 1;
}

/**
 * Label for a single listing row. Clutter items are grouped under a base item
 * (e.g. "Toy"), but an individual listing shows its exact variant (e.g. "toy7")
 * so the specific object is visible on the board. Non-clutter listings fall back
 * to the item name.
 */
export function listingLabel(l: { variant?: string | null; name: string }): string {
    return l.variant || l.name;
}

/**
 * Readable label for the vessel a liquid was auctioned in (e.g. "in a bucket",
 * "in a bowl", "sold directly"). Mirrors the backend `container` values from
 * `liquid_variant`.
 */
export function liquidContainerLabel(container: string | null | undefined): string {
    switch (container) {
        case "none":
            return "sold directly";
        case "bucket":
            return "in a bucket";
        case "bowl":
            return "in a bowl";
        case "jug":
            return "in a jug";
        case "crock":
            return "in a crock";
        case "pot":
            return "in a pot";
        default:
            return "in a container";
    }
}

/** Short vessel noun for a liquid's container (e.g. "bucket", "direct"). */
export function liquidContainerShort(container: string | null | undefined): string {
    return container === "none" ? "direct" : container || "container";
}

/**
 * Group base for a clutter/tapestry/crate variant code: the `type` with any
 * trailing number stripped (e.g. "toy7" -> "toy", "ambush3" -> "ambush",
 * "rotbeast11" -> "rotbeast", "wood-ebony" -> "wood-ebony"). Mirrors the
 * backend's `_variant_base`.
 */
export function variantBase(variant: string): string {
    return variant.replace(/\d+$/, "").replace(/[-_/]+$/, "") || variant;
}

/**
 * Vintage Story host rocks that ore blocks are embedded in. The same ore in a
 * different stratum is a distinct block id (e.g. `ore-bountiful-hematite-granite`
 * vs `…-peridotite`) but is functionally the same tradeable item, so we treat
 * the trailing rock segment as a variant to merge on the item page.
 */
const ORE_HOST_ROCKS = new Set([
    "granite",
    "andesite",
    "basalt",
    "peridotite",
    "diorite",
    "gabbro",
    "gneiss",
    "sandstone",
    "limestone",
    "conglomerate",
    "chalk",
    "claystone",
    "shale",
    "slate",
    "chert",
    "phyllite",
    "quartzite",
    "sanidine",
    "suevite",
    "marble",
    "halite",
    "kimberlite",
    "obsidian",
]);

/**
 * Split an ore item code into its host-rock-agnostic base and the host rock.
 * e.g. `ore-bountiful-hematite-granite` -> `{ base: "ore-bountiful-hematite",
 * rock: "granite" }`. Codes without a recognised trailing rock (e.g.
 * `ore-quartz`, `ore-borax`) return the code unchanged with `rock: null`, so an
 * ore that exists in one form only never merges with anything else.
 */
export function splitOreHostRock(code: string): { base: string; rock: string | null } {
    const tail = code.includes(":") ? (code.split(":").pop() as string) : code;
    const parts = tail.split("-");
    if (parts.length >= 3 && ORE_HOST_ROCKS.has(parts[parts.length - 1])) {
        const rock = parts.pop() as string;
        return { base: parts.join("-"), rock };
    }
    return { base: tail, rock: null };
}

/**
 * Turn a bare item/block code into a readable display name, mirroring the
 * backend's `humanize_code` (used to label an ore group merged across host
 * rocks, e.g. `ore-bountiful-hematite` -> "Ore bountiful hematite").
 */
export function humanizeItemCode(code: string): string {
    const tail = code.includes(":") ? (code.split(":").pop() as string) : code;
    const words = tail.replace(/_/g, "-").split("-").filter(Boolean);
    if (words.length === 0) return code;
    const text = words.join(" ");
    return text.slice(0, 1).toUpperCase() + text.slice(1);
}

/** The parsed pieces of a creature code (mirrors the backend
 *  `parse_creature_code`). */
export interface CreatureParts {
    species: string | null;
    breed: string | null;
    age: string | null;
    sex: string | null;
}

const CREATURE_SEXES = new Set(["male", "female"]);
const CREATURE_AGES = new Set(["baby", "adult", "elder", "senior"]);

/**
 * Break a creature code into species / breed / age / sex, mirroring the backend
 * `parse_creature_code`. Handles the common `<species>-<breed…>-<age>-<sex>`
 * shape and the chicken special case ("chicken-rooster" = adult male,
 * "chicken-hen" = adult female, "chicken-baby" = chick). A leading "creature-"
 * prefix is tolerated.
 */
export function parseCreatureCode(code: string): CreatureParts {
    const bare = code.trim().toLowerCase().replace(/^creature-/, "");
    const segments = bare.split("-").filter(Boolean);
    if (segments.length === 0) return { species: null, breed: null, age: null, sex: null };
    const species = segments[0];
    const rest = segments.slice(1);
    let sex: string | null = null;
    let age: string | null = null;
    const breedParts: string[] = [];
    if (species === "chicken") {
        if (rest.includes("rooster")) {
            sex = "male";
            age = "adult";
        } else if (rest.includes("hen")) {
            sex = "female";
            age = "adult";
        } else if (rest.includes("baby") || rest.includes("chick")) {
            age = "baby";
        }
    } else {
        for (const seg of rest) {
            if (CREATURE_SEXES.has(seg)) sex = seg;
            else if (CREATURE_AGES.has(seg)) age = seg;
            else breedParts.push(seg);
        }
    }
    return { species, breed: breedParts.join("-") || null, age, sex };
}

/** Title-case a single word (e.g. "pig" -> "Pig", "eurasian" -> "Eurasian"). */
export function titleCase(word: string): string {
    return word.slice(0, 1).toUpperCase() + word.slice(1);
}

/** Natural life-stage order for sorting the age facet. */
const AGE_ORDER: Record<string, number> = { baby: 0, adult: 1, elder: 2, senior: 3 };

/** The distinct sub-selections available for a caught-animal species page. */
export interface AnimalGroup {
    /** The species key (e.g. "pig"). */
    species: string;
    /** Display name (e.g. "Pig"). */
    name: string;
    /** Distinct breeds seen (sorted); empty when the species has no breeds. */
    breeds: string[];
    /** Distinct life stages seen, in natural order (baby → adult → elder). */
    ages: string[];
    /** Distinct sexes seen ("male"/"female"). */
    sexes: string[];
}

/**
 * Derive the breed / age / sex facets present across a species' animal listings,
 * so the item page can offer exactly the sub-selections that actually occur.
 * Returns null when none of the listings carry animal info.
 */
export function computeAnimalGroup(listings: { animal?: AnimalInfo | null }[]): AnimalGroup | null {
    const breeds = new Set<string>();
    const ages = new Set<string>();
    const sexes = new Set<string>();
    let species: string | null = null;
    for (const l of listings) {
        const a = l.animal;
        if (!a) continue;
        species = species ?? a.species;
        if (a.breed) breeds.add(a.breed);
        if (a.age) ages.add(a.age);
        if (a.sex) sexes.add(a.sex);
    }
    if (!species) return null;
    return {
        species,
        name: titleCase(species),
        breeds: Array.from(breeds).sort((a, b) => a.localeCompare(b)),
        ages: Array.from(ages).sort((a, b) => (AGE_ORDER[a] ?? 9) - (AGE_ORDER[b] ?? 9)),
        sexes: Array.from(sexes).sort((a, b) => a.localeCompare(b)),
    };
}

/** A user's chosen animal sub-selection. An empty set on a facet means "all". */
export interface AnimalSelection {
    breeds: Set<string>;
    ages: Set<string>;
    sexes: Set<string>;
}

/** Whether a listing's animal matches the active selection (empty facet = all). */
export function animalListingMatches(a: AnimalInfo | null | undefined, sel: AnimalSelection): boolean {
    if (!a) return false;
    if (sel.breeds.size && (!a.breed || !sel.breeds.has(a.breed))) return false;
    if (sel.ages.size && (!a.age || !sel.ages.has(a.age))) return false;
    if (sel.sexes.size && (!a.sex || !sel.sexes.has(a.sex))) return false;
    return true;
}

/**
 * Material families that group the different in-game *forms* of the same
 * underlying material, so the item page can surface "Related items" the way the
 * survival handbook chains an ore to its metal. Examples:
 *   * hematite / magnetite / limonite ore → iron nugget → iron bloom → iron ingot
 *   * sulfur chunk → powdered sulfur
 *   * rock salt (halite) → salt
 * `tokens` are matched as *whole words* against an item's code segments and its
 * display name, so "salt" never swallows "saltpeter" (a distinct family).
 */
interface MaterialFamily {
    key: string;
    label: string;
    tokens: string[];
    /**
     * For *alloys* (e.g. electrum = gold + silver): the base-metal family keys
     * this alloy is smelted from. On the alloy's item page, the refined forms of
     * these base metals (ingots, nuggets, metal bits, plates — see
     * {@link ALLOY_BASE_FORM_CATEGORIES}) are surfaced as related items, WITHOUT
     * their ore/crushed forms (an alloy isn't mined, so the base ores aren't a
     * relevant comparison). Leave unset for plain metals/minerals.
     */
    baseMetals?: string[];
}

const MATERIAL_FAMILIES: MaterialFamily[] = [
    // Metals: the ore minerals that smelt into a metal share the metal's family,
    // even though their codes/names don't mention the metal (e.g. "hematite").
    //
    // Meteoric iron is a DISTINCT metal from ordinary iron in-game (its ingots,
    // metal bits, plates and the meteorite it comes from), so it gets its own
    // family — listed BEFORE "iron" so its items resolve here first (their names
    // contain the word "iron", which would otherwise fold them into the iron
    // family). Tokens cover both the item codes (`ingot-meteoriciron`,
    // `meteorite-iron`, `stone-meteorite-iron`) and display names ("Meteoric …").
    // Alloys are smelted from several base metals; they share no ore and their
    // items carry the alloy's OWN name in their code (`ingot-tinbronze`,
    // `ingot-electrum`, …), so each alloy's family only needs its own token.
    // The base metals it draws from are declared in `baseMetals` and surfaced as
    // related items (refined forms only) via that mechanism — NOT by listing the
    // base-metal tokens here, which would wrongly fold plain copper/gold/silver
    // items into the alloy's family (and break their own family + metal pricing).
    { key: "tinbronze", label: "Tin bronze", tokens: ["tinbronze"], baseMetals: ["copper", "tin"] },
    { key: "blackbronze", label: "Black bronze", tokens: ["blackbronze"], baseMetals: ["copper", "gold", "silver"] },
    { key: "cupronickel", label: "Cupronickel", tokens: ["cupronickel"], baseMetals: ["copper", "nickel"] },
    { key: "bismuthbronze", label: "Bismuth bronze", tokens: ["bismuthbronze"], baseMetals: ["copper", "zinc", "bismuth"] },
    { key: "electrum", label: "Electrum", tokens: ["electrum"], baseMetals: ["gold", "silver"] },

    { key: "meteoriciron", label: "Meteoric iron", tokens: ["meteoriciron", "meteorite", "meteoric"] },
    { key: "iron", label: "Iron", tokens: ["iron", "ironbloom", "hematite", "magnetite", "limonite"] },
    { key: "copper", label: "Copper", tokens: ["copper", "nativecopper", "malachite", "cuprite", "tetrahedrite"] },
    { key: "tin", label: "Tin", tokens: ["tin", "cassiterite"] },
    { key: "zinc", label: "Zinc", tokens: ["zinc", "sphalerite"] },
    { key: "lead", label: "Lead", tokens: ["lead", "galena"] },
    { key: "silver", label: "Silver", tokens: ["silver"] },
    { key: "gold", label: "Gold", tokens: ["gold", "nativegold"] },
    { key: "bismuth", label: "Bismuth", tokens: ["bismuth", "bismuthinite"] },
    { key: "titanium", label: "Titanium", tokens: ["titanium", "ilmenite"] },
    { key: "chromium", label: "Chromium", tokens: ["chromium", "chromite"] },
    { key: "nickel", label: "Nickel", tokens: ["nickel", "pentlandite"] },
    { key: "platinum", label: "Platinum", tokens: ["platinum"] },
    // Minerals / non-metals: the raw chunk and its processed forms (powder, etc.).
    { key: "sulfur", label: "Sulfur", tokens: ["sulfur", "sulphur"] },
    { key: "salt", label: "Salt", tokens: ["salt", "halite"] },
    { key: "saltpeter", label: "Saltpeter", tokens: ["saltpeter", "saltpetre", "niter", "nitre"] },
    { key: "borax", label: "Borax", tokens: ["borax"] },
    { key: "quartz", label: "Quartz", tokens: ["quartz"] },
    { key: "cinnabar", label: "Cinnabar", tokens: ["cinnabar", "mercury", "quicksilver"] },
    { key: "fluorite", label: "Fluorite", tokens: ["fluorite"] },
    { key: "lapislazuli", label: "Lapis lazuli", tokens: ["lapislazuli", "lazurite"] },
    { key: "olivine", label: "Olivine", tokens: ["olivine", "peridot"] },
    { key: "sylvite", label: "Sylvite", tokens: ["sylvite", "potash"] },
    { key: "graphite", label: "Graphite", tokens: ["graphite"] },
    { key: "corundum", label: "Corundum", tokens: ["corundum", "ruby", "sapphire"] },
    { key: "diamond", label: "Diamond", tokens: ["diamond"] },
];

/**
 * Item categories (the first code segment, e.g. "ore-bountiful-hematite" ->
 * "ore") that count as a raw/intermediate *material form* for the "Related
 * items" section. This keeps the related list to the material chain (ore →
 * nugget → bloom → ingot, chunk → powder) and excludes finished goods that merely
 * share a metal name (e.g. an iron pickaxe or anvil).
 */
const RELATED_FORM_CATEGORIES = new Set([
    "ore",
    "nugget",
    "ingot",
    "ironbloom",
    "crystal",
    "crushed",
    "powder",
    "gem",
    "metalbit",
    "metalplate",
    "rod",
    // Raw mineral rock/stone forms (e.g. "stone-halite" = rock salt, "rock-halite").
    // Scoped by the material-family filter, so only family-matching stones/rocks
    // (not granite, basalt, …) ever surface as related.
    "stone",
    "rock",
    // Raw minerals whose category *is* the mineral name.
    "sulfur",
    "sulphur",
    "salt",
    "halite",
    "saltpeter",
    "borax",
    "quartz",
    "cinnabar",
    "fluorite",
    "graphite",
]);

/** Fast lookup of a {@link MaterialFamily} by its `key`. */
const MATERIAL_FAMILY_BY_KEY = new Map<string, MaterialFamily>(
    MATERIAL_FAMILIES.map((f) => [f.key, f]),
);

/**
 * The item categories of a base metal that are relevant on an *alloy's* page:
 * the refined, smelted forms (ingots, nuggets, metal bits, plates). An alloy is
 * never mined, so a base metal's raw ore/crushed-ore forms aren't a meaningful
 * comparison and are deliberately excluded (see {@link MaterialFamily.baseMetals}).
 */
const ALLOY_BASE_FORM_CATEGORIES = new Set(["nugget", "ingot", "metalbit", "metalplate"]);

/** Split an item code + name into the set of whole lowercase words it contains. */
function itemWordTokens(entry: { code: string | null; name: string }): Set<string> {
    const words = new Set<string>();
    if (entry.code) {
        // Strip an ore's trailing host-rock segment (e.g. `ore-sylvite-halite` ->
        // `ore-sylvite`) so the rock stratum an ore is embedded in can't leak a
        // false material token — e.g. sylvite mined in halite rock must not join
        // the salt/halite family.
        const base = splitOreHostRock(entry.code).base;
        for (const w of base.toLowerCase().split(/[-_/]+/)) if (w) words.add(w);
    }
    for (const w of entry.name.toLowerCase().split(/[^a-z0-9]+/)) if (w) words.add(w);
    return words;
}

/**
 * Resolve an item to its {@link MaterialFamily} (e.g. an iron ore, nugget, bloom
 * and ingot all resolve to `iron`), or `null` when it belongs to no known
 * material family. Used to link between different forms of the same material.
 */
export function resolveItemFamily(entry: {
    code: string | null;
    name: string;
}): { key: string; label: string } | null {
    const words = itemWordTokens(entry);
    for (const fam of MATERIAL_FAMILIES) {
        if (fam.tokens.some((t) => words.has(t))) return { key: fam.key, label: fam.label };
    }
    return null;
}

/** Whether an item's category is a raw/intermediate material form (see above). */
export function isRelatedFormCategory(category: string): boolean {
    return RELATED_FORM_CATEGORIES.has(category);
}

// --------------------------------------------------------------------------- //
// Manual "Related items" links
// --------------------------------------------------------------------------- //
/**
 * Hand-crafted "Related items" links, layered on top of the automatic material
 * families above. Use these for relationships the token families can't express
 * on their own — a link to a couple of *specific* items without pulling in their
 * whole family, or extra whole families beyond the item's own. (Alloy → base
 * metal links are handled automatically via {@link MaterialFamily.baseMetals},
 * so they don't need a manual rule.)
 *
 * A rule matches the item you're viewing by its `code`, then contributes extra
 * related items via any combination of:
 *   • `families` — pull in every related-form member of these material families
 *     (keys from {@link MATERIAL_FAMILIES}, e.g. "lead", "tin"). This is ON TOP
 *     of the item's own auto-detected family, so you only list the *extra* ones.
 *   • `items`    — pull in these exact item *codes*, regardless of their family
 *     or category. Use this to link a few specific items without dragging in
 *     their whole family.
 *
 * Code matching (for both `code` and `items`): exact match, or a trailing `*`
 * for a prefix match (e.g. `"ore-sylvite*"` matches `ore-sylvite` and
 * `ore-sylvite-halite`). A leading `game:` (or any `domain:`) is ignored.
 *
 * Links are one-directional: a rule only affects the page whose item matches
 * `code`. To relate two items *both* ways, add a rule on each side.
 *
 * ── HOW TO ADD A LINK ──────────────────────────────────────────────────────
 * Add an object to {@link MANUAL_LINKS}. Example — "Lead solder ingot" should
 * relate to the whole lead + tin chains, plus the two silver-solder items
 * specifically, but NOT the rest of the silver family:
 *
 *   { code: "ingot-leadsolder",
 *     label: "Solder & its base metals",
 *     families: ["lead", "tin"],
 *     items: ["ingot-silversolder", "metalbit-silversolder"] },
 *
 * (Its own "lead" family is already included automatically, so `families` here
 * only needs the *additional* "tin". It's listed anyway for clarity — harmless.)
 */
export interface ManualLinkRule {
    /** Item code of the page this rule applies to (exact, or `"prefix*"`). */
    code: string;
    /** Optional heading shown under "Related items" (defaults to the family). */
    label?: string;
    /** Extra material-family keys to include (from {@link MATERIAL_FAMILIES}). */
    families?: string[];
    /** Extra item codes to include verbatim (exact, or `"prefix*"`). */
    items?: string[];
}

const MANUAL_LINKS: ManualLinkRule[] = [
    // ── Add your hand-crafted links here. See the docs above for the format. ──
    // {
    //     code: "ingot-leadsolder",
    //     label: "Solder & its base metals",
    //     families: ["lead", "tin"],
    //     items: ["ingot-silversolder", "metalbit-silversolder"],
    // },
];

/** Strip a leading `domain:` (e.g. `game:`) from an item code for matching. */
function bareCode(code: string): string {
    return code.includes(":") ? (code.split(":").pop() as string) : code;
}

/** Match an item code against a pattern — exact, or a trailing `*` for prefix. */
function codeMatches(code: string, pattern: string): boolean {
    const c = bareCode(code);
    const p = bareCode(pattern);
    if (p.endsWith("*")) return c.startsWith(p.slice(0, -1));
    return c === p;
}

/** The first manual-link rule whose `code` matches this item, or null. */
function findManualLink(code: string | null): ManualLinkRule | null {
    if (!code) return null;
    return MANUAL_LINKS.find((r) => codeMatches(code, r.code)) ?? null;
}

/** The single material a chiseled/microblock catalog entry is carved from, or
 *  null when it isn't a chiseled block or mixes more than one material. Used to
 *  pair a chiseled block with the quarried rock it's made of. */
function singleChiselMaterial(entry: ItemCatalogEntry): string | null {
    if (!entry.chisel) return null;
    const uniq = Array.from(new Set(entry.chisel.materials));
    return uniq.length === 1 ? bareCode(uniq[0]) : null;
}

/** A related item surfaced on the item page. */
export interface RelatedItem {
    id: number;
    name: string;
    category: string;
}

export interface RelatedItems {
    /** Heading shown next to "Related items" (e.g. "Other forms of iron"). */
    label: string;
    items: RelatedItem[];
}

/**
 * Compute the "Related items" for an item page: the other in-game *forms* of the
 * same underlying material (ore → nugget → bloom → ingot, chunk → powder, …),
 * plus any hand-crafted links from {@link MANUAL_LINKS}.
 *
 * Membership comes from three sources, unioned together:
 *   1. The item's own material family (auto-detected from its code/name).
 *   2. Any extra `families` a matching manual rule adds.
 *   3. Any specific `items` codes a matching manual rule adds (family-agnostic).
 * Family members are restricted to raw/intermediate *forms* (so a finished tool
 * that merely shares a metal name doesn't show up); manual `items` are not.
 *
 * @param selfIds  itemIds already represented by this page (a merged ore
 *                 host-rock group, or just the current item) — never "related".
 * @param activeIds itemIds that actually have listings, so links land on a page
 *                 with data. Pass an empty set to skip this filter.
 */
export function computeRelatedItems(
    currentId: number,
    catalog: ItemCatalog,
    selfIds: Set<number>,
    activeIds: Set<number>,
): RelatedItems | null {
    const current = catalog[String(currentId)];
    if (!current) return null;

    const ownFamily = resolveItemFamily(current);
    const rule = findManualLink(current.code);

    const filterActive = activeIds.size > 0;
    // Rock ↔ its single-material chiseled form: a quarried rock block and the
    // "Chiseled <rock>" block carved from only that rock are natural price
    // comparisons, so cross-link the two both ways.
    const currentBare = current.code ? bareCode(current.code) : null;
    const currentChiselMat = singleChiselMaterial(current);
    const chiselItems: RelatedItem[] = [];
    let chiselLabel: string | null = null;
    if (currentBare && currentBare.startsWith("rock-")) {
        for (const [key, e] of Object.entries(catalog)) {
            const iid = Number(key);
            if (selfIds.has(iid)) continue;
            if (filterActive && !activeIds.has(iid)) continue;
            if (singleChiselMaterial(e) === currentBare)
                chiselItems.push({ id: iid, name: e.name, category: e.category });
        }
        if (chiselItems.length > 0) chiselLabel = "Chiseled form";
    } else if (currentChiselMat) {
        for (const [key, e] of Object.entries(catalog)) {
            const iid = Number(key);
            if (selfIds.has(iid)) continue;
            if (filterActive && !activeIds.has(iid)) continue;
            if (e.code && bareCode(e.code) === currentChiselMat)
                chiselItems.push({ id: iid, name: e.name, category: e.category });
        }
        if (chiselItems.length > 0) chiselLabel = "Quarried block";
    }

    if (!ownFamily && !rule && chiselItems.length === 0) return null;

    // Families to draw related *forms* from, each mapped to the categories we
    // accept from it: `null` means "every raw/intermediate form" (the item's own
    // family and any manual-rule families), while a restricted Set is used for an
    // alloy's base metals (refined forms only — no ores). See
    // {@link MaterialFamily.baseMetals} and {@link ALLOY_BASE_FORM_CATEGORIES}.
    const familyForms = new Map<string, Set<string> | null>();
    if (ownFamily) familyForms.set(ownFamily.key, null);
    for (const k of rule?.families ?? []) familyForms.set(k, null);
    // Alloys (electrum, tin bronze, …): fold in the refined forms of each base
    // metal they're smelted from, but not those metals' ores.
    const ownFamilyDef = ownFamily ? MATERIAL_FAMILY_BY_KEY.get(ownFamily.key) : undefined;
    for (const baseKey of ownFamilyDef?.baseMetals ?? []) {
        if (!familyForms.has(baseKey)) familyForms.set(baseKey, ALLOY_BASE_FORM_CATEGORIES);
    }
    // Specific item codes a manual rule links regardless of family/category.
    const itemPatterns = rule?.items ?? [];

    const seen = new Set<string>();
    const items: RelatedItem[] = [];
    for (const [key, e] of Object.entries(catalog)) {
        const iid = Number(key);
        if (selfIds.has(iid)) continue;
        if (filterActive && !activeIds.has(iid)) continue;

        // Include if the entry is a form-member of an included family (within any
        // per-family category restriction), OR it's a manually-listed item code.
        const byFamily =
            isRelatedFormCategory(e.category) &&
            (() => {
                const ef = resolveItemFamily(e);
                if (ef == null || !familyForms.has(ef.key)) return false;
                const allowed = familyForms.get(ef.key);
                return allowed == null || allowed.has(e.category);
            })();
        const byManualItem = e.code != null && itemPatterns.some((p) => codeMatches(e.code!, p));
        if (!byFamily && !byManualItem) continue;

        // Collapse an ore's host-rock variants (distinct block ids) into one
        // entry; any one id opens the item page, which re-merges the strata.
        let dedupe: string;
        let name: string;
        if (e.category === "ore" && e.code) {
            const b = splitOreHostRock(e.code).base;
            dedupe = `ore:${b}`;
            name = humanizeItemCode(b);
        } else {
            dedupe = e.code ?? e.name;
            name = e.name;
        }
        if (seen.has(dedupe)) continue;
        seen.add(dedupe);
        items.push({ id: iid, name, category: e.category });
    }
    // Fold in the rock ↔ chiseled cross-links (deduped against family/manual hits).
    const existingIds = new Set(items.map((i) => i.id));
    for (const ci of chiselItems) if (!existingIds.has(ci.id)) items.push(ci);
    if (items.length === 0) return null;
    items.sort((a, b) => a.name.localeCompare(b.name));

    const label =
        rule?.label ??
        (ownFamily
            ? ownFamilyDef?.baseMetals?.length
                ? `${ownFamily.label} & its base metals`
                : `Other forms of ${ownFamily.label.toLowerCase()}`
            : chiselLabel ?? `Related to ${current.name}`);
    return { label, items };
}

// --------------------------------------------------------------------------- //
// Metal content (per-unit-of-metal) pricing
// --------------------------------------------------------------------------- //
/**
 * The subset of {@link MATERIAL_FAMILIES} keys that are smeltable *metals*. Only
 * these families get the "value by metal content" comparison and the blended
 * fair price, since those features hinge on a form's pure-metal unit content
 * (an ingot = 100 units, a nugget = 5, …). Non-metal minerals (salt, quartz, …)
 * have no comparable unit content and are excluded.
 */
export const METAL_FAMILY_KEYS = new Set<string>([
    "iron",
    "meteoriciron",
    "copper",
    "tin",
    "zinc",
    "lead",
    "silver",
    "gold",
    "bismuth",
    "titanium",
    "chromium",
    "nickel",
    "platinum",
]);

/**
 * Pure-metal units contained in one item of a given *form* (its code's first
 * segment / catalog category), so prices can be normalized to a comparable
 * price-per-unit-of-metal. Vintage Story smelts these in a crucible; an ingot is
 * the 100-unit reference.
 *
 * ── HOW TO ADJUST / EXTEND ─────────────────────────────────────────────────
 * These mirror the game's own item definitions (survival
 * `itemtypes/resource/*.json`); VERIFY against those assets if the game
 * rebalances them, and add new metal-form categories here as needed. Ore chunk
 * yields are mineral-specific and handled separately in {@link ORE_UNITS_BY_MINERAL}.
 */
const METAL_FORM_UNITS: Record<string, number> = {
    ingot: 100,
    // Metal plates (`metalplate-copper`, `metalplate-gold`, …) — hammered from an
    // ingot on the anvil, so they hold the same 100 units of metal. The catalog
    // category is the code's first segment, i.e. `metalplate` (NOT `plate`).
    metalplate: 200,
    // 20 nuggets = 1 ingot, so a nugget is 5 units (per the game's smelting recipes).
    nugget: 5,
    // "Metal bits" — the small surface fragments (e.g. `metalbit-gold`); smelt
    // like a nugget (5 units).
    metalbit: 5,
    // Crushed ore (e.g. `crushed-iron`, `crushed-cassiterite`) — the pulverized
    // form. A flat 15 units regardless of the ore it came from: the game's
    // `crushingPropsByType` ratios conserve metal exactly (e.g. a 25-unit medium
    // hematite chunk yields 1.66 crushed → 25 / 1.66 ≈ 15; a 15-unit rich
    // cassiterite chunk yields 1.0 → 15), so every crushed piece is worth 15.
    crushed: 15,
};

/**
 * Pure-metal units yielded by one raw *ore chunk*, taken verbatim from the
 * game's `itemtypes/resource/ore-graded.json` `metalUnitsByType`. Keyed by the
 * ore *mineral* (the segment after the grade in `ore-<grade>-<mineral>-<rock>`),
 * then by grade. Yields are mineral-specific — most ores use the shared
 * `_default`, but tin (cassiterite), iron-as-hematite, silver and gold each have
 * their own curve (e.g. rich copper = 25 but rich gold = 15). All host-rock
 * strata of the same mineral+grade share these values.
 *
 * ── HOW TO ADJUST / EXTEND ─────────────────────────────────────────────────
 * Copy the numbers straight from the game asset's `metalUnitsByType` block. Add
 * a mineral key only when it overrides `_default`; the mineral name must match
 * the ore code's mineral segment exactly (note the compound `quartz_nativegold`
 * / `quartz_nativesilver` codes gold and silver use).
 */
const ORE_UNITS_BY_MINERAL: Record<string, Record<string, number>> = {
    // Tin.
    cassiterite: { poor: 5, medium: 10, rich: 15, bountiful: 20 },
    // Iron — hematite is richer than the default; limonite & magnetite use `_default`.
    hematite: { poor: 20, medium: 25, rich: 30, bountiful: 40 },
    // Silver (native silver in quartz).
    quartz_nativesilver: { poor: 10, medium: 15, rich: 20, bountiful: 25 },
    // Gold (native gold in quartz).
    quartz_nativegold: { poor: 5, medium: 10, rich: 15, bountiful: 20 },
    // Every other ore: copper (native copper/malachite), limonite, magnetite,
    // galena, sphalerite, bismuthinite, pentlandite, chromite, ilmenite, …
    _default: { poor: 15, medium: 20, rich: 25, bountiful: 35 },
};

/**
 * Pure-metal units contained in one item of the given catalog entry, or `null`
 * when the item isn't a metal form we price by content. Only smeltable metals
 * (see {@link METAL_FAMILY_KEYS}) qualify. Crystallized ore chunks are excluded
 * on purpose — they aren't smelted for metal (nor collected as a commodity), so
 * folding them into a metal's price would distort it.
 */
export function metalUnitsForEntry(entry: {
    code: string | null;
    name: string;
    category: string;
}): number | null {
    const fam = resolveItemFamily(entry);
    if (!fam || !METAL_FAMILY_KEYS.has(fam.key)) return null;
    // Drop crystallized chunks — not used for smelting or collection.
    const codeL = (entry.code ?? "").toLowerCase();
    const nameL = entry.name.toLowerCase();
    if (codeL.includes("crystal") || nameL.includes("crystal")) return null;
    if (entry.category === "ore") {
        // Ore codes are `ore-<grade>-<mineral>[-<rock>]`; the yield depends on
        // both the mineral and its grade (rich copper ≠ rich gold), so look up
        // the mineral's own curve and fall back to the shared default.
        const base = entry.code ? splitOreHostRock(entry.code).base : "";
        const parts = base.toLowerCase().split("-");
        const grade = parts[1] ?? "";
        const mineral = parts[2] ?? "";
        const curve = ORE_UNITS_BY_MINERAL[mineral] ?? ORE_UNITS_BY_MINERAL._default;
        return curve[grade] ?? ORE_UNITS_BY_MINERAL._default[grade] ?? ORE_UNITS_BY_MINERAL._default.medium;
    }
    return METAL_FORM_UNITS[entry.category] ?? null;
}

/** One tradeable *form* of a metal (all its itemIds), for the content
 *  comparison and blended-price features. Ore chunks of every grade and host
 *  rock collapse into a single "ore" form. */
export interface MetalForm {
    /** Group key: `"ore"` for all chunks, else the form category (ingot/nugget/…). */
    key: string;
    /** Display label, e.g. "Ore chunks", "Nuggets", "Ingots". */
    label: string;
    /** Every itemId belonging to this form (all grades/host rocks for ore). */
    itemIds: number[];
}

/** Friendly, pluralized labels for the metal forms shown in the comparison. */
const METAL_FORM_LABELS: Record<string, string> = {
    ore: "Ore chunks",
    crushed: "Crushed ore",
    nugget: "Nuggets",
    metalbit: "Metal bits",
    ingot: "Ingots",
    metalplate: "Plates",
};

/** Order metal forms from raw → refined in the comparison table. */
const METAL_FORM_ORDER = ["ore", "crushed", "nugget", "metalbit", "ingot", "metalplate"];

/**
 * Group every metal item of a family into its tradeable forms (ore chunks,
 * nuggets, metal bits, ingots, …), collapsing all ore grades and host rocks into
 * one "ore" form. Also returns a per-itemId pure-metal-units map so callers can
 * normalize each listing's price to a price-per-unit-of-metal (needed because
 * the ore form mixes grades of differing content).
 *
 * @param activeIds itemIds that actually have listings; pass an empty set to
 *                  skip the filter. Forms with no active itemIds are dropped.
 */
export function computeMetalForms(
    catalog: ItemCatalog,
    familyKey: string,
    activeIds: Set<number>,
): { forms: MetalForm[]; unitsByItemId: Map<number, number> } {
    const filterActive = activeIds.size > 0;
    const unitsByItemId = new Map<number, number>();
    const byForm = new Map<string, number[]>();
    for (const [key, e] of Object.entries(catalog)) {
        const iid = Number(key);
        if (filterActive && !activeIds.has(iid)) continue;
        const fam = resolveItemFamily(e);
        if (!fam || fam.key !== familyKey) continue;
        const units = metalUnitsForEntry(e);
        if (units == null || units <= 0) continue;
        unitsByItemId.set(iid, units);
        const formKey = e.category === "ore" ? "ore" : e.category;
        const list = byForm.get(formKey);
        if (list) list.push(iid);
        else byForm.set(formKey, [iid]);
    }
    const forms: MetalForm[] = Array.from(byForm.entries()).map(([key, itemIds]) => ({
        key,
        label: METAL_FORM_LABELS[key] ?? humanizeItemCode(key),
        itemIds,
    }));
    forms.sort((a, b) => {
        const ai = METAL_FORM_ORDER.indexOf(a.key);
        const bi = METAL_FORM_ORDER.indexOf(b.key);
        return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi) || a.label.localeCompare(b.label);
    });
    return { forms, unitsByItemId };
}

// --------------------------------------------------------------------------- //
// Combine groups — variants that trade as the same underlying commodity
// --------------------------------------------------------------------------- //
/**
 * Some items are, for pricing purposes, the *same tradeable good* in a different
 * form: a pickaxe head and the finished pickaxe (the stick between them is
 * worthless), a sulfur ore chunk and the powder it grinds into, cinnabar and
 * crushed cinnabar. A "combine group" lets the item page pool every such variant
 * into one fair price on demand, while the listings table still shows which exact
 * variant each row is (the "Type" column).
 *
 * Each member carries an optional `weight` — how many *base units* one item of
 * that form represents. It defaults to `1` (all variants equal), which covers the
 * common "worthless connector" case (head ↔ tool). Set it when a conversion
 * isn't 1:1 — e.g. one sulfur ore chunk grinds into two powders, so powder is
 * `0.5`. Prices are then normalized to the form you're viewing, so the figure
 * always reads in that item's own units.
 *
 * ── HOW TO ADD A GROUP ──────────────────────────────────────────────────────
 * Add a {@link CombineGroupRule} to {@link COMBINE_GROUPS} (or a `[head, tool,
 * label]` triple to {@link TOOL_HEAD_STEMS} for a new tool head). A member `code`
 * is matched like {@link MANUAL_LINKS}: exact, a trailing `*` prefix, or with a
 * single `{v}` placeholder that captures a shared variant token (usually the
 * metal) so ONE rule covers every metal and only same-metal items group together
 * (a copper pickaxe head joins the copper pickaxe, not the steel one).
 */
export interface CombineMemberRule {
    /** Code pattern: exact, trailing `*` prefix, or containing one `{v}` capture. */
    code: string;
    /** Short label shown in the listings "Type" column (e.g. "Head", "Full tool"). */
    label: string;
    /** Base-units one of this item represents. Default 1. Powdered sulfur = 0.5. */
    weight?: number;
}

export interface CombineGroupRule {
    key: string;
    /** Group display label. `{v}` is filled with the humanized captured variant. */
    label: string;
    members: CombineMemberRule[];
}

/**
 * Tool heads ↔ their finished tool. The head and the tool are the same metal
 * value (the connecting stick/handle is worthless), so they combine 1:1. Listed
 * as `[head stem, tool stem, label]`; a `{metal}` variant is captured so only
 * same-metal items group. Knife heads (`knifeblade`) map to the generic knife.
 */
const TOOL_HEAD_STEMS: [string, string, string][] = [
    ["pickaxehead", "pickaxe", "Pickaxe"],
    ["axehead", "axe", "Axe"],
    ["shovelhead", "shovel", "Shovel"],
    ["hoehead", "hoe", "Hoe"],
    ["scythehead", "scythe", "Scythe"],
    ["sawblade", "saw", "Saw"],
    ["hammerhead", "hammer", "Hammer"],
    ["prospectingpickhead", "prospectingpick", "Prospecting pick"],
    ["knifeblade", "knife-generic", "Knife"],
];

const WEAPON_STEMS: [string, string, string][] = [
    ["bladehead-falx", "blade-falx", "Falx"],
    ["blade-blackguard", "bladehead", "Short sword"],
];

const COMBINE_GROUPS: CombineGroupRule[] = [
    ...TOOL_HEAD_STEMS.map(([head, tool, label]) => ({
        key: `tool-${tool}`,
        label,
        members: [
            { code: `${head}-{v}`, label: "Head" },
            { code: `${tool}-{v}`, label: "Full tool" },
        ],
    })),
    ...WEAPON_STEMS.map(([head, tool, label]) => ({
        key: tool,
        label,
        members: [
            { code: `${head}-{v}`, label: "Head" },
            { code: `${tool}-{v}`, label: "Full weapon" },
        ],
    })),
    // Sulfur: one ore chunk grinds into two powders, so powder is worth half a
    // chunk. Prices normalize to whichever form you're viewing.
    {
        key: "sulfur",
        label: "Sulfur",
        members: [
            { code: "ore-sulfur", label: "Ore chunk" },
            { code: "powder-sulfur", label: "Powdered", weight: 0.5 },
        ],
    },
    // Cinnabar ore ↔ crushed cinnabar (1:1 by default — adjust the weight if the
    // in-game crush ratio differs).
    {
        key: "cinnabar",
        label: "Cinnabar",
        members: [
            { code: "ore-cinnabar", label: "Ore chunk" },
            { code: "crushed-cinnabar", label: "Crushed" },
        ],
    },
];

/** Compile a member `code` pattern to a regex. `{v}` → a single lowercase
 *  capture group; a trailing `*` → prefix match; everything else literal.
 *  Results are cached — this runs once per catalog entry per page. */
const combinePatternCache = new Map<string, { re: RegExp; hasVar: boolean }>();
function combinePatternRegex(pattern: string): { re: RegExp; hasVar: boolean } {
    const cached = combinePatternCache.get(pattern);
    if (cached) return cached;
    const p = bareCode(pattern);
    const prefix = p.endsWith("*");
    const core = prefix ? p.slice(0, -1) : p;
    const hasVar = core.includes("{v}");
    const escaped = core
        .split("{v}")
        .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("([a-z0-9]+)");
    const out = { re: new RegExp(`^${escaped}${prefix ? ".*" : ""}$`), hasVar };
    combinePatternCache.set(pattern, out);
    return out;
}

/** Candidate codes to test a catalog entry against: its bare code, plus (for an
 *  ore) the host-rock-stripped base so `ore-sulfur-chalk` matches `ore-sulfur`. */
function combineMatchCodes(entry: { code: string | null; category: string }): string[] {
    if (!entry.code) return [];
    const bare = bareCode(entry.code);
    if (entry.category === "ore") {
        const base = splitOreHostRock(entry.code).base;
        return base !== bare ? [bare, base] : [bare];
    }
    return [bare];
}

interface CombineMatch {
    rule: CombineGroupRule;
    member: CombineMemberRule;
    /** Captured `{v}` token, or null for a variant-less member pattern. */
    variant: string | null;
}

/** Find the combine rule + member (and captured variant) an item code belongs
 *  to, or null when it's in no combine group. */
function matchCombineMember(entry: { code: string | null; category: string }): CombineMatch | null {
    const codes = combineMatchCodes(entry);
    if (codes.length === 0) return null;
    for (const rule of COMBINE_GROUPS) {
        for (const member of rule.members) {
            const { re, hasVar } = combinePatternRegex(member.code);
            for (const c of codes) {
                const m = re.exec(c);
                if (!m) continue;
                return { rule, member, variant: hasVar ? (m[1] ?? null) : null };
            }
        }
    }
    return null;
}

export type OreGroup = {
    base: string;
    name: string;
    ids: Set<number>;
    rockByItemId: Map<number, string | null>;
    hostRockSplit: boolean;
}

/**
 * A resolved combine group for the item being viewed: every catalog itemId in
 * the same group (same rule + same captured variant), the per-item "Type" label
 * and base-unit weight, and how prices scale into the current item's own units.
 */
export interface CombineGroup {
    /** Stable key: `${rule.key}:${variant ?? ""}`. */
    key: string;
    /** Group display label (variant folded in, e.g. "Copper pickaxe"). */
    label: string;
    /** Every itemId in the group (ore members expand to all host-rock ids). */
    ids: Set<number>;
    /** Type label per itemId (e.g. "Head", "Full tool", "Powdered"). */
    typeByItemId: Map<number, string>;
    /** Base-unit weight per itemId (default 1). */
    weightByItemId: Map<number, number>;
    /** The weight of the item currently being viewed (prices normalize to it). */
    currentWeight: number;
    /** Distinct member *types* present with data (≥2 for the group to be useful). */
    memberCount: number;
    /** Whether any member has a non-1 weight (so prices need rescaling). */
    weighted: boolean;
}

/** Humanize a captured variant token for the group label (`tinbronze` → "Tin
 *  bronze" is overkill; keep it simple — capitalize). */
function humanizeVariant(v: string): string {
    return v.slice(0, 1).toUpperCase() + v.slice(1);
}

/**
 * Resolve the {@link CombineGroup} for the item on the page, or null when it
 * belongs to no group (or the group has fewer than two member types actually
 * present in the catalog). Only itemIds in `activeIds` are considered when it's
 * non-empty, so the combine option only appears when there's real data to pool.
 */
export function computeCombineGroup(
    currentId: number,
    catalog: ItemCatalog,
    activeIds: Set<number>,
): CombineGroup | null {
    const current = catalog[String(currentId)];
    if (!current) return null;
    const self = matchCombineMember(current);
    if (!self) return null;

    const filterActive = activeIds.size > 0;
    const ids = new Set<number>();
    const typeByItemId = new Map<number, string>();
    const weightByItemId = new Map<number, number>();
    const typesSeen = new Set<string>();
    let weighted = false;

    for (const [key, e] of Object.entries(catalog)) {
        const iid = Number(key);
        const m = matchCombineMember(e);
        if (!m || m.rule.key !== self.rule.key) continue;
        // Same variant token (metal) as the item being viewed, so a copper head
        // never joins a steel tool. Variant-less rules (sulfur/cinnabar) share null.
        if (m.variant !== self.variant) continue;
        // Keep the current item even if it (somehow) lacks listings; require data
        // for the *other* members so the toggle only shows when pooling helps.
        if (filterActive && iid !== currentId && !activeIds.has(iid)) continue;
        ids.add(iid);
        typeByItemId.set(iid, m.member.label);
        const w = m.member.weight ?? 1;
        weightByItemId.set(iid, w);
        if (w !== 1) weighted = true;
        typesSeen.add(m.member.label);
    }

    if (ids.size < 2 || typesSeen.size < 2) return null;

    const variantLabel = self.variant ? `${humanizeVariant(self.variant)} ` : "";
    const baseLabel = self.rule.label.replace("{v}", self.variant ? humanizeVariant(self.variant) : "");
    const label = self.variant ? `${variantLabel}${baseLabel.toLowerCase()}` : baseLabel;

    return {
        key: `${self.rule.key}:${self.variant ?? ""}`,
        label,
        ids,
        typeByItemId,
        weightByItemId,
        currentWeight: weightByItemId.get(currentId) ?? 1,
        memberCount: typesSeen.size,
        weighted,
    };
}

/**
 * Whether a listing carries written content — a parchment (or book) someone
 * wrote a story, note, or advert on. Such items are priced for their content,
 * not as the raw commodity, so they must be excluded from fair-price
 * aggregation (median / percentiles / trend) even though they're still shown in
 * the listing tables. Detected from the item stack's `text` / `title` attrs.
 */
export function listingHasText(l: { attrs?: Record<string, unknown> | null }): boolean {
    const a = l.attrs;
    if (!a) return false;
    const text = typeof a.text === "string" ? a.text.trim() : "";
    const title = typeof a.title === "string" ? a.title.trim() : "";
    return text.length > 0 || title.length > 0;
}

/**
 * The written content a listing carries (see `listingHasText`): the parchment's
 * title and body text. Returns `null` when the listing has no written content.
 */
export function listingText(
    l: { attrs?: Record<string, unknown> | null },
): { title: string; text: string } | null {
    const a = l.attrs;
    if (!a) return null;
    const text = typeof a.text === "string" ? a.text.trim() : "";
    const title = typeof a.title === "string" ? a.title.trim() : "";
    if (!text && !title) return null;
    return { title, text };
}

/**
 * The metal a listing's stack is cast from, humanized for display (e.g. a
 * lantern's frame). Reads the `material` attr the metal lantern block carries,
 * falling back to `metal` for stacks that use that key. Returns `null` when the
 * stack names no metal.
 */
export function listingMetalType(l: { attrs?: Record<string, unknown> | null }): string | null {
    const a = l.attrs;
    if (!a) return null;
    const raw = a.material ?? a.metal;
    if (typeof raw !== "string" || raw.trim() === "") return null;
    return humanizeItemCode(raw.trim());
}

/**
 * The lining of a lantern's stack (`lining` attr), humanized for display, or
 * `null` when the stack has no lining attr at all — so a caller can show the
 * lining type when present and "no lining" otherwise.
 */
export function listingLining(l: { attrs?: Record<string, unknown> | null }): string | null {
    const a = l.attrs;
    if (!a) return null;
    const raw = a.lining;
    if (typeof raw !== "string" || raw.trim() === "") return null;
    return humanizeItemCode(raw.trim());
}

/**
 * Item categories that are wearable tools or weapons. Their auction item stacks
 * can carry a `condition` / `durability` (wear) plus other combat or utility
 * modifiers, so an individual listing may be worth inspecting beyond its price.
 */
const TOOL_CATEGORIES = new Set([
    "axe", "axehead",
    "pickaxe", "pickaxehead",
    "shovel", "shovelhead",
    "hoe",
    "scythe", "scythehead",
    "saw", "sawblade",
    "hammer", "hammerhead",
    "chisel",
    "knife",
    "blade", "bladehead",
    "sword",
    "spear", "spearhead",
    "javelin",
    "club",
    "mace", "macehead",
    "bow",
    "sling",
    "flail",
    "prospectingpick", "propick",
    "wrench",
    "shears",
    "file",
    "rollingpin",
    "paxel",
    "poleaxe",
    "halberd",
    "helvehammer",
]);

/** Whether a listing's category is a wearable tool/weapon (see `TOOL_CATEGORIES`). */
export function isToolCategory(category: string | null | undefined): boolean {
    if (!category) return false;
    return TOOL_CATEGORIES.has(category.toLowerCase());
}

/** Metal item forms that all belong to the same "metals" activity group — the
 *  chunk/nugget/bit/ingot/plate/bloom continuum of a smeltable material. */
const METAL_FORM_CATEGORIES = new Set([
    "ore",
    "crushed",
    "nugget",
    "metalbit",
    "ingot",
    "metalplate",
    "ironbloom",
]);

/**
 * Collapse a raw item {@link ItemCatalog} category into the broader activity
 * group used to judge how specialized a trader is. Individual tool/weapon
 * categories (axe, pickaxe, sword, …) fold into `tools`, and the metal
 * chunk→ingot continuum folds into `metals`, so a smith who trades many
 * distinct tools — or a miner moving many metal forms — reads as focused on
 * one thing rather than as a generalist. Every other category is returned
 * unchanged (already broad enough, e.g. `clothes`, `clutter`).
 */
export function specializationGroupFor(category: string | null | undefined): string {
    if (!category) return "other";
    const c = category.toLowerCase();
    if (isToolCategory(c)) return "tools";
    if (METAL_FORM_CATEGORIES.has(c)) return "metals";
    return c;
}

// Attribute keys that are purely cosmetic / placement noise (or handled
// explicitly, like condition/durability) — never surfaced as a generic "buff".
const COSMETIC_ATTR_KEYS = new Set([
    "randomx", "randomz", "type", "collected", "text", "title",
    "wood", "metal", "color", "deco", "toolmode", "_partial",
    "condition", "durability",
]);

export interface ListingAttribute {
    label: string;
    value: string;
}

function attrToNumber(v: unknown): number | null {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "") {
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
    }
    return null;
}

function humanizeAttrKey(key: string): string {
    const words = key
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/[_-]+/g, " ")
        .trim();
    if (!words) return key;
    return words[0].toUpperCase() + words.slice(1);
}

function formatAttrValue(v: unknown): string {
    if (typeof v === "boolean") return v ? "Yes" : "No";
    const n = attrToNumber(v);
    if (n != null) return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3)));
    return String(v);
}

/**
 * Flatten a (possibly nested) attribute value into displayable label/value
 * rows. Nested trees (e.g. `buffs: { miningSpeedMul: 1.2 }`) are expanded into
 * one row per leaf, prefixing the parent name ("Buffs · Mining speed mul").
 * Empty objects yield nothing so we don't surface a bare, useless key.
 */
function flattenAttr(label: string, value: unknown, out: ListingAttribute[]): void {
    if (value == null) return;
    if (typeof value === "object") {
        // Arrays and plain trees both decode to objects here; walk their entries.
        const entries = Array.isArray(value)
            ? value.map((v, i) => [String(i), v] as const)
            : Object.entries(value as Record<string, unknown>);
        for (const [childKey, childValue] of entries) {
            flattenAttr(`${label} · ${humanizeAttrKey(childKey)}`, childValue, out);
        }
        return;
    }
    out.push({ label, value: formatAttrValue(value) });
}

/**
 * Notable attributes worth surfacing for a tool/weapon listing: its wear
 * (condition and/or remaining durability) plus any non-cosmetic modifiers
 * ("buffs"). Returns an empty array when the listing isn't a tool or has nothing
 * useful to show (e.g. a brand-new, unmodified tool sitting at full condition),
 * so callers can hide the affordance entirely.
 */
export function listingToolAttributes(l: {
    category: string;
    attrs?: Record<string, unknown> | null;
}): ListingAttribute[] {
    if (!isToolCategory(l.category)) return [];
    const a = l.attrs;
    if (!a) return [];
    const out: ListingAttribute[] = [];

    // Condition is a 0..1 fraction of remaining durability; only worth showing
    // once the tool is actually worn (a pristine tool sits at exactly 1).
    const condition = attrToNumber(a.condition);
    if (condition != null && condition < 0.995) {
        out.push({ label: "Condition", value: `${Math.round(condition * 100)}%` });
    }
    // Remaining durability points, when the stack carries them directly.
    const durability = attrToNumber(a.durability);
    if (durability != null) {
        out.push({ label: "Durability", value: `${Math.round(durability)} left` });
    }
    // Anything else that isn't cosmetic/placement noise is a modifier worth
    // flagging (e.g. server-side buffs or enchantments). Nested trees are
    // flattened; empty ones contribute nothing.
    for (const [key, value] of Object.entries(a)) {
        if (value == null) continue;
        if (COSMETIC_ATTR_KEYS.has(key.toLowerCase())) continue;
        flattenAttr(humanizeAttrKey(key), value, out);
    }
    return out;
}

/** A single "buffs" entry on a quenched tool's stack. */
function quenchBuffBoost(
    buffs: unknown,
    predicate: (statcode: string) => boolean,
): number | null {
    if (!buffs || typeof buffs !== "object") return null;
    for (const buff of Object.values(buffs as Record<string, unknown>)) {
        if (!buff || typeof buff !== "object") continue;
        const b = buff as Record<string, unknown>;
        if (b.code !== "hardened") continue;
        const statcode = typeof b.statcode === "string" ? b.statcode : "";
        if (!predicate(statcode)) continue;
        const mult = attrToNumber(b.multiplier);
        if (mult != null && mult > 1) return mult - 1;
    }
    return null;
}

/**
 * The "quench power" (temper boost) a quenched tool or tool head carries, as a
 * fraction of its base stats (0.25 = +25%), or `null` when the listing isn't a
 * quenched tool/weapon. Quenching a hot item while smithing rolls a permanent
 * boost whose magnitude both forms store differently but mean the same thing:
 *
 *  - Finished tools expose it as a `hardened` buff multiplier. The attackpower
 *    and miningspeed buffs always share that single quench roll, so either is
 *    the representative figure (maxdurability rolls on its own scale and would
 *    overstate it, so it's only a last-resort fallback).
 *  - Tool heads haven't been assembled into a tool yet, so they carry the raw
 *    boost in `powervalue` (and a matching `durationbonus`) instead of buffs.
 */
export function listingQuenchPower(l: {
    category: string;
    attrs?: Record<string, unknown> | null;
}): number | null {
    if (!isToolCategory(l.category)) return null;
    const a = l.attrs;
    if (!a) return 0;

    // Finished tools: the quench roll shared by the attack/mining buffs.
    const buffBoost = quenchBuffBoost(
        a.buffs,
        (s) => s === "miningspeed" || s === "attackpower",
    );
    if (buffBoost != null) return buffBoost;

    // Tool heads (and tools without attack/mining buffs): the raw power value.
    const powerValue = attrToNumber(a.powervalue);
    if (powerValue != null && powerValue > 0) return powerValue;

    // Fallbacks for tools that only rolled a duration/durability-style boost.
    const durationBonus = attrToNumber(a.durationbonus);
    if (durationBonus != null && durationBonus > 0) return durationBonus;
    return quenchBuffBoost(a.buffs, () => true);
}

/** Linear-interpolated percentile over an already-sorted ascending array. */
export function percentileSorted(sorted: number[], p: number): number {
    if (sorted.length === 0) return 0;
    const idx = (sorted.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/**
 * Quantity-weighted median of a set of (value, weight) pairs — the value at
 * which the cumulative weight crosses the half-way point of the total weight.
 * Used for the "quantity-weighted" fair price: each sold listing's per-unit
 * price is weighted by the quantity it moved, so a single bulk trade counts for
 * more than many one-off sales, while staying robust to outlier prices (unlike
 * a volume-weighted average). Weights ≤ 0 are ignored; returns `null` when no
 * positive-weight sample exists.
 */
export function weightedMedian(pairs: { value: number; weight: number }[]): number | null {
    const valid = pairs.filter((p) => p.weight > 0);
    if (valid.length === 0) return null;
    valid.sort((a, b) => a.value - b.value);
    const total = valid.reduce((s, p) => s + p.weight, 0);
    const half = total / 2;
    let cum = 0;
    for (let i = 0; i < valid.length; i++) {
        cum += valid[i].weight;
        if (cum >= half) {
            // Exactly on the boundary with more samples ahead: average the two
            // straddling values so an even split doesn't bias toward the lower.
            if (cum === half && i + 1 < valid.length) {
                return (valid[i].value + valid[i + 1].value) / 2;
            }
            return valid[i].value;
        }
    }
    return valid[valid.length - 1].value;
}

/**
 * Convert an in-game "hours to sell" figure into real-world elapsed time.
 * Vintage Story runs at 1 in-game hour ≈ 2 real minutes, so real minutes =
 * gameHours * 2. The result is formatted into the largest sensible unit.
 */
export function formatRealTimeToSell(gameHours: number): string {
    const realMinutes = gameHours * 2;
    if (realMinutes < 1) return "<1 min";
    if (realMinutes < 60) return `${Math.round(realMinutes)} min`;
    const realHours = realMinutes / 60;
    if (realHours < 24) {
        const h = Math.floor(realHours);
        const m = Math.round(realMinutes - h * 60);
        return m ? `${h} h ${m} min` : `${h} h`;
    }
    const days = realHours / 24;
    const d = Math.floor(days);
    const h = Math.round(realHours - d * 24);
    return h ? `${d} d ${h} h` : `${d} d`;
}

// --------------------------------------------------------------------------- //
// Market reference clocks
// --------------------------------------------------------------------------- //
// The dataset is a static snapshot, so two reference points are derived once
// per load and cached module-side (cheap to read from the per-row badge):
//
//  * currentGameHours — an auction is posted at ~the current in-game moment, so
//    the highest `postedTotalHours` across all listings is our best estimate of
//    "now" in-game. Only ever moves forward.
//  * latestObservedUtc — every capture pass stamps all auctions still on the
//    board with the same `lastObservedUtc`, so the maximum value marks the most
//    recent sweep of the live Auction House. A listing whose last observation
//    predates it dropped off the board (sold/expired/removed) and is no longer
//    visible in-game.

let cachedCurrentGameHours = 0;
let cachedLatestObservedUtc = "";
let cachedLatestSweepStartMs = 0;

// A single capture sweep stamps every still-listed auction with ~the same
// `lastObservedUtc`, but writing hundreds of rows takes a few seconds, so the
// timestamps within one sweep are close but not identical. Consecutive stamps
// that fall within this window belong to the same sweep; a larger gap marks the
// boundary to an earlier capture pass (which are minutes/hours apart). This lets
// us treat a whole sweep — not just the single newest row — as "still on board".
const SWEEP_GAP_MS = 10 * 60 * 1000; // 10 minutes

/** Earliest observation timestamp (epoch ms) that still belongs to the most
 * recent capture sweep, derived by walking distinct timestamps newest-first and
 * stopping at the first gap larger than a single sweep's write span. */
function computeLatestSweepStartMs(observedMs: number[]): number {
    if (!observedMs.length) return cachedLatestSweepStartMs;
    const distinct = Array.from(new Set(observedMs)).sort((a, b) => b - a);
    let start = distinct[0];
    for (let i = 1; i < distinct.length; i++) {
        if (start - distinct[i] <= SWEEP_GAP_MS) {
            start = distinct[i]; // still within the latest sweep
        } else {
            break; // gap → boundary to an earlier capture pass
        }
    }
    return start;
}

/**
 * Recompute the cached market reference clocks from a listings array: the
 * in-game "now" (highest posted hours) and the most recent capture sweep (its
 * newest `lastObservedUtc` plus the start of that sweep's cluster). Called
 * whenever fresh listings load so the references stay current. Returns the
 * current in-game hours estimate.
 */
export function refreshMarketReferences(listings: AuctionListing[]): number {
    let maxHours = cachedCurrentGameHours;
    let maxObserved = cachedLatestObservedUtc;
    const observedMs: number[] = [];
    for (const l of listings) {
        const posted = l.postedTotalHours;
        if (posted != null && posted > maxHours) maxHours = posted;
        const observed = l.lastObservedUtc;
        if (observed != null) {
            if (observed > maxObserved) maxObserved = observed;
            const ms = Date.parse(observed);
            if (!Number.isNaN(ms)) observedMs.push(ms);
        }
    }
    cachedCurrentGameHours = maxHours;
    cachedLatestObservedUtc = maxObserved;
    cachedLatestSweepStartMs = computeLatestSweepStartMs(observedMs);
    return maxHours;
}

/** Best estimate of the current in-game total hours (0 when unknown). */
export function getCurrentGameHours(): number {
    return cachedCurrentGameHours;
}

/**
 * Timestamp of the most recent capture sweep of the live Auction House
 * (`""` when unknown). A listing observed at/after this was still on the board
 * in the latest sweep; an earlier one has since dropped off.
 */
export function getLatestObservedUtc(): string {
    return cachedLatestObservedUtc;
}

/** Start of the most recent capture sweep (epoch ms; 0 when unknown). Listings
 * observed at/after this were present in the latest sweep of the live board. */
export function getLatestSweepStartMs(): number {
    return cachedLatestSweepStartMs;
}

/**
 * Derived, display-level status of a listing — the single source of truth
 * shared by the status badge and the listings filter so they never disagree.
 *
 *  - "sold"        — a sale was recorded.
 *  - "expired"     — a terminal non-sale verdict (Expired) was recorded.
 *  - "active"      — last seen Active, present in the latest sweep and not due.
 *  - "removed"     — last seen Active but dropped out of the latest sweep or its
 *                    listing duration has elapsed, so it's no longer on the board.
 *  - "unconfirmed" — last seen Active with no sweep/clock reference to decide
 *                    (rendered as "Active?").
 *
 * `currentGameHours` defaults to the module-cached clock so callers that don't
 * thread it still get a best-effort result.
 */
export type ListingStatus = "sold" | "expired" | "active" | "removed" | "unconfirmed";

export function deriveListingStatus(
    listing: AuctionListing,
    currentGameHours?: number,
): ListingStatus {
    if (listing.sold) return "sold";
    // Fall back to the state when older data predates the verdictObserved field:
    // a terminal state (Expired) is inherently a recorded verdict.
    const verdictObserved = listing.verdictObserved ?? listing.state !== "Active";
    if (!verdictObserved) {
        // Last seen "Active", but that alone doesn't mean it's still listed. Two
        // signals prove it's gone: its duration has elapsed, or it fell out of
        // the most recent capture sweep of the live board (not observed since).
        const now = currentGameHours ?? getCurrentGameHours();
        const expired =
            listing.expireTotalHours != null && now > 0 && listing.expireTotalHours < now;
        const sweepStartMs = getLatestSweepStartMs();
        const lastMs = listing.lastObservedUtc ? Date.parse(listing.lastObservedUtc) : NaN;
        const observedInLatestSweep =
            sweepStartMs > 0 && !Number.isNaN(lastMs) ? lastMs >= sweepStartMs : null;
        if (observedInLatestSweep === true && !expired) return "active";
        if (observedInLatestSweep === false || expired) return "removed";
        return "unconfirmed";
    }
    return listing.state === "Expired" ? "expired" : "active";
}


/**
 * React hook returning the current in-game clock, derived from the full
 * listings dataset. Reads the shared `["auction","listings"]` query (no extra
 * fetch) so the reference clocks are refreshed even when the data was restored
 * from a persisted cache rather than a fresh network load. Computed over the
 * complete dataset — never a filtered subset — so the newest posting and the
 * latest sweep are never missed.
 */
export function useCurrentGameHours(): number {
    const { data } = useAuctionListings();
    return useMemo(
        () => (data ? refreshMarketReferences(data) : getCurrentGameHours()),
        [data],
    );
}
