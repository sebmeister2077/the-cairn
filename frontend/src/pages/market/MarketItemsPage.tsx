// Simple searchable index of every item on the market. The master list is the
// full item catalog (`items.json`), enriched with trade metrics from the
// precomputed `summary.json` (`itemStats`) where available — so every item is
// listed, even ones with no (non-spam) sales yet. Each row links to the item page.

import { useId, useMemo, useRef, useEffect } from "react";
import { Link } from "react-router-dom";
import { Search } from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useAuctionSummary,
  useItemCatalog,
  useItemImages,
  formatGears,
  isPricedPerUnit,
} from "@/lib/market/auction";
import { marketRarity, RARITY_LABELS, RARITY_COLORS, RARITY_RANK } from "@/lib/market/item-sources";
import { useItemViews } from "@/lib/market/item-views";
import { ItemThumb } from "@/components/market/ItemThumb";
import type { Rarity } from "@/models/item-sources";
import {
  useItemSearch,
  patchItemSearch,
  resetItemSearch,
  isDefaultItemSearch,
  ALL_CATEGORIES,
  ALL_RARITIES,
  type ItemSort,
} from "@/hooks/useItemSearch";
import { customCategoryFor, customCategoriesFrom } from "@/lib/market/item-categories";
import { useAppSelector, useAppDispatch } from "@/store/hooks";
import { clearRecentItems } from "@/store/slices/recentItems";
import { MaintenanceChip } from "@/components/other/MaintenanceChip";
import { recordItemSearchEvent, type ItemSearchFilterKind } from "@/lib/helpers/feature-analytics";

// Cap the rendered rows so a broad search doesn't paint thousands of rows.
const MAX_ROWS = 250;

// Usage telemetry: a query counts as a "search" once it has been left alone for
// this long (so keystrokes aren't recorded), deduped and capped per visit.
const SEARCH_SETTLE_MS = 1200;
const SEARCH_MIN_LEN = 2;
const SEARCH_EVENTS_PER_VISIT = 30;

function normalizeQuery(q: string): string {
  return q.trim().replace(/\s+/g, " ").toLowerCase();
}

function filterValue(v: string): string {
  return v === ALL_CATEGORIES || v === ALL_RARITIES ? "all" : v;
}

type SortKey = ItemSort;

const SORT_LABELS: Record<SortKey, string> = {
  gears: "Gears traded",
  sold: "Units sold",
  listings: "Listings",
  views: "Most views",
  name: "Name",
  rarity: "Rarity",
};

interface SearchRow {
  itemId: number;
  name: string;
  category: string;
  code: string | null;
  iconCode?: string | null;
  classType: "Item" | "Block";
  listings: number;
  unitsSold: number;
  gearsTraded: number;
  /** Fair price in gears, per `priceUnit`. */
  fairPrice: number | null;
  priceUnit: "unit" | "litre" | "stack";
  stackSize: number;
  rarity: Rarity | null;
}

function sortRows(
  rows: SearchRow[],
  key: SortKey,
  dir: "asc" | "desc",
  views?: Record<string, number>,
): SearchRow[] {
  const sorted = [...rows];
  // Natural comparator is ascending (smallest / least-rare / A–Z first); "desc"
  // flips it so the biggest values lead — matching the Listings page convention.
  const mult = dir === "asc" ? 1 : -1;
  const byName = (a: SearchRow, b: SearchRow) => a.name.localeCompare(b.name);
  sorted.sort((a, b) => {
    let cmp = 0;
    switch (key) {
      case "name":
        cmp = byName(a, b);
        break;
      case "sold":
        cmp = a.unitsSold - b.unitsSold || byName(a, b);
        break;
      case "listings":
        cmp = a.listings - b.listings || byName(a, b);
        break;
      case "views": {
        const v = (r: SearchRow) => views?.[r.itemId] ?? 0;
        cmp = v(a) - v(b) || byName(a, b);
        break;
      }
      case "rarity": {
        // Items with no known rarity sort as the least rare.
        const rank = (r: SearchRow) => (r.rarity ? RARITY_RANK[r.rarity] : 0);
        cmp = rank(a) - rank(b) || byName(a, b);
        break;
      }
      case "gears":
      default:
        cmp = a.gearsTraded - b.gearsTraded || byName(a, b);
        break;
    }
    return cmp * mult;
  });
  return sorted;
}

/** Whole-number display, or "—" when zero/absent. */
function num(n: number): string {
  return n ? n.toLocaleString() : "—";
}

export function MarketItemsPage() {
  const catalogQ = useItemCatalog();
  const summaryQ = useAuctionSummary();
  const images = useItemImages();
  const search = useItemSearch();
  const recentItems = useAppSelector((s) => s.recentItems.items);
  const dispatch = useAppDispatch();
  const { q, category, customCategory, rarity, sort, sortDir } = search;
  const sortByViews = sort === "views";
  // Only fetched once the user picks "Most views" (then cached for a week).
  const viewsQ = useItemViews({ enabled: sortByViews });
  const views = viewsQ.data?.views;
  const fieldId = useId();

  // Master list: every catalog item, enriched with stats where we have them.
  const rows = useMemo<SearchRow[]>(() => {
    const catalog = catalogQ.data;
    if (!catalog) return [];
    const statsById = new Map(
      (summaryQ.data?.itemStats ?? []).map((it) => [it.itemId, it] as const),
    );
    return Object.entries(catalog).map(([idStr, entry]) => {
      const itemId = Number(idStr);
      const st = statsById.get(itemId);
      const liquid = entry.liquid || entry.category === "liquid";
      const stackSize = entry.maxStackSize || 1;
      const perUnit = isPricedPerUnit({
        liquid,
        medianPerUnit: st?.priceStats?.median,
        stackSize,
      });
      const weighted = st?.weightedPricePerUnit ?? null;
      return {
        itemId,
        name: entry.name,
        category: entry.category,
        code: entry.code,
        iconCode: entry.iconCode,
        classType: entry.classType,
        listings: st?.listings ?? 0,
        unitsSold: st?.unitsSold ?? 0,
        gearsTraded: st?.gearsTraded ?? 0,
        fairPrice: weighted != null && !perUnit ? weighted * stackSize : weighted,
        priceUnit: liquid ? "litre" : perUnit ? "unit" : "stack",
        stackSize,
        rarity: marketRarity(entry.code),
      };
    });
  }, [catalogQ.data, summaryQ.data]);

  const categories = useMemo(
    () =>
      Array.from(new Set(rows.map((r) => r.category)))
        .sort()
        .map((c) => ({ value: c, label: c })),
    [rows],
  );

  const customCategories = useMemo(() => customCategoriesFrom(rows.map((r) => r.category)), [rows]);

  // Lookup for the recently-visited chips: resolve each remembered item to its
  // catalog row so the chip can show a thumbnail (falling back to the stored
  // name when the item isn't in the current catalog).
  const rowsById = useMemo(() => new Map(rows.map((r) => [r.itemId, r] as const)), [rows]);

  const results = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const filtered = rows.filter((r) => {
      if (category !== ALL_CATEGORIES && r.category !== category) return false;
      if (customCategory !== ALL_CATEGORIES && customCategoryFor(r.category) !== customCategory)
        return false;
      if (rarity !== ALL_RARITIES && r.rarity !== rarity) return false;
      // Match the item name OR its category, so a search like "tapestry" surfaces
      // every grouped tapestry (named "Ambush", "Rot", …) not just a literal name.
      if (
        needle &&
        !r.name.toLowerCase().includes(needle) &&
        !r.category.toLowerCase().includes(needle)
      )
        return false;
      return true;
    });
    return sortRows(filtered, sort, sortDir, views);
  }, [rows, q, category, customCategory, rarity, sort, sortDir, views]);

  const filtersActive =
    category !== ALL_CATEGORIES || customCategory !== ALL_CATEGORIES || rarity !== ALL_RARITIES;

  // Only queries typed during this visit count — a query restored from the
  // persisted search state isn't a new search.
  const typedThisVisit = useRef(false);
  const sentSearches = useRef(new Set<string>());
  // Sends the not-yet-settled search immediately (a result click navigates
  // away before the settle timer would fire).
  const flushPendingSearch = useRef<(() => void) | null>(null);
  const resultCount = results.length;
  useEffect(() => {
    flushPendingSearch.current = null;
    if (!typedThisVisit.current || catalogQ.isPending) return;
    const norm = normalizeQuery(q);
    if (norm.length < SEARCH_MIN_LEN || sentSearches.current.has(norm)) return;
    if (sentSearches.current.size >= SEARCH_EVENTS_PER_VISIT) return;
    const send = () => {
      flushPendingSearch.current = null;
      if (sentSearches.current.has(norm)) return;
      sentSearches.current.add(norm);
      recordItemSearchEvent({
        action: "search",
        q: norm,
        results: resultCount,
        filtered: filtersActive,
      });
    };
    flushPendingSearch.current = send;
    const timer = window.setTimeout(send, SEARCH_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [q, resultCount, filtersActive, catalogQ.isPending]);

  const trackFilter = (filter: ItemSearchFilterKind, value?: string) =>
    recordItemSearchEvent({ action: "filter", filter, value });

  const trackResultClick = (row: SearchRow, index: number) => {
    flushPendingSearch.current?.();
    const norm = normalizeQuery(q);
    recordItemSearchEvent({
      action: "result_click",
      item: { id: row.itemId, name: row.name },
      position: index + 1,
      q: norm || undefined,
      sort,
      filtered: filtersActive,
    });
  };

  const isPending = catalogQ.isPending || summaryQ.isPending;
  const isError = catalogQ.isError || summaryQ.isError;

  if (isPending) {
    return (
      <div className="flex items-center gap-2 text-muted-foreground py-12 justify-center">
        <Spinner /> Loading market data…
      </div>
    );
  }
  if (isError || !catalogQ.data) {
    return <p className="text-destructive py-12 text-center">Failed to load market data.</p>;
  }

  const shown = results.slice(0, MAX_ROWS);

  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-center gap-2">
          <h1 className="text-2xl font-semibold">Item Search</h1>
          <MaintenanceChip component="auction_items" />
        </div>
        <p className="text-sm text-muted-foreground">
          Search {rows.length.toLocaleString()} items in the catalogue — including ones not yet
          listed on the Auction House, so you can check rarity before hunting them down.
        </p>
      </div>

      {recentItems.length > 0 && (
        <div className="rounded-md border p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <Label className="text-xs text-muted-foreground">Recently viewed</Label>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs text-muted-foreground"
              onClick={() => {
                recordItemSearchEvent({ action: "recent_clear", count: recentItems.length });
                dispatch(clearRecentItems());
              }}
            >
              Clear
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            {recentItems.map((it, index) => {
              const row = rowsById.get(it.itemId);
              return (
                <Link
                  key={it.itemId}
                  to={`/market/items/${it.itemId}`}
                  onClick={() =>
                    recordItemSearchEvent({
                      action: "recent_click",
                      item: { id: it.itemId, name: row?.name ?? it.name },
                      position: index + 1,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-full border bg-muted/30 py-1 pl-1 pr-3 text-sm hover:bg-muted"
                >
                  <ItemThumb
                    url={row ? images.url(row.iconCode ?? row.code, row.classType) : null}
                    className="size-5"
                  />
                  {row?.name ?? it.name}
                </Link>
              );
            })}
          </div>
        </div>
      )}

      <div className="rounded-md border p-3 flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${fieldId}-search`} className="text-xs text-muted-foreground">
            Search
          </Label>
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              id={`${fieldId}-search`}
              value={q}
              placeholder="Item name…"
              className="h-9 w-64 pl-8"
              autoFocus
              onChange={(e) => {
                typedThisVisit.current = true;
                patchItemSearch({ q: e.target.value });
              }}
            />
          </div>
        </div>

        <div className="flex flex-col gap-1 min-h-14">
          <Label htmlFor={`${fieldId}-category`} className="text-xs text-muted-foreground">
            Category
          </Label>
          <Select
            value={customCategory}
            onValueChange={(v) => {
              const next = v ?? ALL_CATEGORIES;
              patchItemSearch({ customCategory: next });
              trackFilter("custom_category", filterValue(next));
            }}
          >
            <SelectTrigger id={`${fieldId}-category`} className="grow w-48">
              <SelectValue>
                {(value) => (value === ALL_CATEGORIES ? "All categories" : (value as string))}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_CATEGORIES}>All categories</SelectItem>
              {customCategories.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-col gap-1 min-h-14">
          <Label htmlFor={`${fieldId}-game-category`} className="text-xs text-muted-foreground">
            In-Game Category
          </Label>
          <Select
            value={category}
            onValueChange={(v) => {
              const next = v ?? ALL_CATEGORIES;
              patchItemSearch({ category: next });
              trackFilter("category", filterValue(next));
            }}
          >
            <SelectTrigger id={`${fieldId}-game-category`} className="grow w-44">
              <SelectValue>
                {(value) => categories.find((c) => c.value === value)?.label ?? "All categories"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_CATEGORIES}>All categories</SelectItem>
              {categories.map((c) => (
                <SelectItem key={c.value} value={c.value}>
                  {c.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-col gap-1 min-h-14">
          <Label htmlFor={`${fieldId}-rarity`} className="text-xs text-muted-foreground">
            Rarity
          </Label>
          <Select
            value={rarity}
            onValueChange={(v) => {
              const next = v ?? ALL_RARITIES;
              patchItemSearch({ rarity: next });
              trackFilter("rarity", filterValue(next));
            }}
          >
            <SelectTrigger id={`${fieldId}-rarity`} className="grow w-40">
              <SelectValue>
                {(value) =>
                  value === ALL_RARITIES
                    ? "All rarities"
                    : (RARITY_LABELS[value as Rarity] ?? "All rarities")
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_RARITIES}>All rarities</SelectItem>
              {(Object.keys(RARITY_LABELS) as Rarity[]).map((r) => (
                <SelectItem key={r} value={r}>
                  {RARITY_LABELS[r]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-col gap-1 min-h-14">
          <Label htmlFor={`${fieldId}-sort`} className="text-xs text-muted-foreground">
            Sort by
          </Label>
          <div className="flex items-center gap-1 grow">
            <Select
              value={sort}
              onValueChange={(v) => {
                const next = (v as SortKey) ?? "gears";
                patchItemSearch({ sort: next });
                trackFilter("sort", next);
              }}
            >
              <SelectTrigger id={`${fieldId}-sort`} className="grow w-40">
                <SelectValue>
                  {(value) => SORT_LABELS[value as SortKey] ?? SORT_LABELS.gears}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(SORT_LABELS) as SortKey[]).map((k) => (
                  <SelectItem key={k} value={k}>
                    {SORT_LABELS[k]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              size="sm"
              className="h-9"
              onClick={() => {
                const next = sortDir === "asc" ? "desc" : "asc";
                patchItemSearch({ sortDir: next });
                trackFilter("sort_dir", next);
              }}
              title="Toggle sort direction"
              aria-label="Toggle sort direction"
            >
              {sortDir === "asc" ? "↑" : "↓"}
            </Button>
          </div>
        </div>

        <div className="ml-auto flex items-center gap-3">
          <Button
            variant="ghost"
            size="sm"
            className="h-9"
            disabled={isDefaultItemSearch(search)}
            onClick={() => {
              resetItemSearch();
              trackFilter("reset");
            }}
          >
            Reset
          </Button>
          <p className="text-sm text-muted-foreground">
            {sortByViews && viewsQ.isFetching && !views && (
              <Spinner className="mr-1 inline size-3" />
            )}
            {sortByViews && viewsQ.isError && !views && (
              <span className="mr-2 text-destructive">Couldn't load view counts.</span>
            )}
            {results.length.toLocaleString()} match{results.length === 1 ? "" : "es"}
            {results.length > MAX_ROWS ? ` · showing ${MAX_ROWS}` : ""}
          </p>
        </div>
      </div>

      <div className="rounded-md border overflow-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Item</TableHead>
              <TableHead>Category</TableHead>
              <TableHead>Rarity</TableHead>
              <TableHead className="text-right">Fair price</TableHead>
              <TableHead className="text-right">Units sold</TableHead>
              <TableHead className="text-right">Listings</TableHead>
              <TableHead className="text-right">Gears traded</TableHead>
              {sortByViews && <TableHead className="text-right">Views</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((it, index) => (
              <TableRow key={it.itemId}>
                <TableCell className="font-medium">
                  <div className="flex items-center gap-2">
                    <ItemThumb url={images.url(it.iconCode ?? it.code, it.classType)} />
                    <Link
                      to={`/market/items/${it.itemId}`}
                      className="hover:underline"
                      onClick={() => trackResultClick(it, index)}
                    >
                      {it.name}
                    </Link>
                  </div>
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">{it.category}</TableCell>
                <TableCell>
                  {it.rarity ? (
                    <span
                      className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium"
                      style={{
                        color: RARITY_COLORS[it.rarity],
                        backgroundColor: `${RARITY_COLORS[it.rarity]}1a`,
                      }}
                    >
                      {RARITY_LABELS[it.rarity]}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {it.fairPrice != null ? (
                    <span
                      className="whitespace-nowrap"
                      title={it.priceUnit === "stack" ? `Full stack of ${it.stackSize}` : undefined}
                    >
                      {formatGears(it.fairPrice)}
                      <span className="text-xs text-muted-foreground"> / {it.priceUnit}</span>
                    </span>
                  ) : (
                    "—"
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums">{num(it.unitsSold)}</TableCell>
                <TableCell className="text-right tabular-nums">{num(it.listings)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {it.gearsTraded ? formatGears(it.gearsTraded) : "—"}
                </TableCell>
                {sortByViews && (
                  <TableCell className="text-right tabular-nums">
                    {num(views?.[it.itemId] ?? 0)}
                  </TableCell>
                )}
              </TableRow>
            ))}
            {shown.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={sortByViews ? 9 : 8}
                  className="text-center text-muted-foreground py-8"
                >
                  No items match your search.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
