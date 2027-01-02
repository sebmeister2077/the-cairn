import { useId } from "react";
import { Star } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import {
  patchAuctionFilters,
  resetAuctionFilters,
  DEFAULT_AUCTION_FILTERS,
  type AuctionFilters,
  type AuctionSortKey,
  type AuctionStateFilter,
} from "@/store/slices/auctionFilters";
import { ExternalTradeToggle } from "./ExternalTradeToggle";

// Sentinel for "no category" — base-ui Select can't hold an empty-string value.
const ALL_CATEGORIES = "__all__";

/** Whether the filters equal the defaults, so a reset would be a no-op. */
function isDefaultFilters(f: AuctionFilters): boolean {
  return (Object.keys(DEFAULT_AUCTION_FILTERS) as (keyof AuctionFilters)[]).every(
    (k) => f[k] === DEFAULT_AUCTION_FILTERS[k],
  );
}

const STATE_LABELS: Record<string, string> = {
  all: "All",
  sold: "Sold",
  active: "Active",
  removed: "Removed",
  expired: "Expired",
};

const SORT_LABELS: Record<string, string> = {
  date: "Date",
  price: "Price",
  pricePerUnit: "Price / unit",
  qty: "Quantity",
  name: "Name",
};

export function MarketFilterBar({
  categories,
  customCategories,
  isAdmin = false,
}: {
  categories: string[];
  customCategories: string[];
  isAdmin?: boolean;
}) {
  const dispatch = useAppDispatch();
  const f = useAppSelector((s) => s.auctionFilters);
  const favoritesCount = useAppSelector((s) => s.marketFavorites.ids.length);
  const id = useId();

  return (
    <div className="rounded-md border p-3 flex flex-wrap items-end gap-3">
      <div className="flex flex-col gap-1 min-h-14">
        <Label htmlFor={`${id}-search`} className="text-xs text-muted-foreground">
          Search
        </Label>
        <Input
          id={`${id}-search`}
          value={f.q}
          placeholder="Item, seller or buyer…"
          className="h-9 w-56"
          onChange={(e) => dispatch(patchAuctionFilters({ q: e.target.value }))}
        />
      </div>

      <div className="flex flex-col gap-1 min-h-14">
        <Label htmlFor={`${id}-category`} className="text-xs text-muted-foreground">
          Category
        </Label>
        <Select
          value={f.customCategory === "" ? ALL_CATEGORIES : f.customCategory}
          onValueChange={(v) =>
            dispatch(patchAuctionFilters({ customCategory: v === ALL_CATEGORIES ? "" : (v ?? "") }))
          }
        >
          <SelectTrigger id={`${id}-category`} size="sm" className="w-48 grow">
            <SelectValue>
              {(value) => (value === ALL_CATEGORIES || !value ? "All categories" : value)}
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
        <Label htmlFor={`${id}-game-category`} className="text-xs text-muted-foreground">
          In-Game Category
        </Label>
        <Select
          value={f.category === "" ? ALL_CATEGORIES : f.category}
          onValueChange={(v) =>
            dispatch(patchAuctionFilters({ category: v === ALL_CATEGORIES ? "" : (v ?? "") }))
          }
        >
          <SelectTrigger id={`${id}-game-category`} size="sm" className="w-48 grow">
            <SelectValue>
              {(value) => (value === ALL_CATEGORIES || !value ? "All categories" : value)}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_CATEGORIES}>All categories</SelectItem>
            {categories.map((c) => (
              <SelectItem key={c} value={c}>
                {c}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-col gap-1 min-h-14">
        <Label htmlFor={`${id}-status`} className="text-xs text-muted-foreground">
          Status
        </Label>
        <Select
          value={f.state}
          onValueChange={(v) => dispatch(patchAuctionFilters({ state: v as AuctionStateFilter }))}
        >
          <SelectTrigger id={`${id}-status`} size="sm" className="w-32 grow">
            <SelectValue>{(value) => STATE_LABELS[value as string] ?? value}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All</SelectItem>
            <SelectItem value="sold">Sold</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="removed">Removed</SelectItem>
            <SelectItem value="expired">Expired</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-col gap-1 min-h-14">
        <Label className="text-xs text-muted-foreground">Price (gears)</Label>
        <div className="flex items-center gap-1">
          <Input
            value={f.priceMin}
            inputMode="numeric"
            placeholder="min"
            className="h-9 w-20"
            onChange={(e) => dispatch(patchAuctionFilters({ priceMin: e.target.value }))}
          />
          <span className="text-muted-foreground">–</span>
          <Input
            value={f.priceMax}
            inputMode="numeric"
            placeholder="max"
            className="h-9 w-20"
            onChange={(e) => dispatch(patchAuctionFilters({ priceMax: e.target.value }))}
          />
        </div>
      </div>

      <div className="flex flex-col gap-1  min-h-14">
        <Label htmlFor={`${id}-exclude`} className="text-xs text-muted-foreground">
          Exclude players
        </Label>
        <Input
          id={`${id}-exclude`}
          value={f.excludePlayers ?? ""}
          placeholder="Seller/buyer names, comma-separated"
          className="h-9 w-56"
          title="Hide listings from these buyers or sellers (comma-separated, exact names)"
          onChange={(e) => dispatch(patchAuctionFilters({ excludePlayers: e.target.value }))}
        />
      </div>

      <div className="flex flex-col gap-1 min-h-14">
        <Label htmlFor={`${id}-sort`} className="text-xs text-muted-foreground">
          Sort by
        </Label>
        <div className="flex items-center gap-1">
          <Select
            value={f.sort}
            onValueChange={(v) => dispatch(patchAuctionFilters({ sort: v as AuctionSortKey }))}
          >
            <SelectTrigger id={`${id}-sort`} className="w-40">
              <SelectValue>{(value) => SORT_LABELS[value as string] ?? value}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="date">Date</SelectItem>
              <SelectItem value="price">Price</SelectItem>
              <SelectItem value="pricePerUnit">Price / unit</SelectItem>
              <SelectItem value="qty">Quantity</SelectItem>
              <SelectItem value="name">Name</SelectItem>
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            size="sm"
            className="h-9"
            onClick={() =>
              dispatch(patchAuctionFilters({ sortDir: f.sortDir === "asc" ? "desc" : "asc" }))
            }
            title="Toggle sort direction"
          >
            {f.sortDir === "asc" ? "↑" : "↓"}
          </Button>
        </div>
      </div>

      <label className="flex items-center gap-2 text-sm cursor-pointer h-9">
        <Checkbox
          checked={f.deliveredOnly}
          onCheckedChange={(v) => dispatch(patchAuctionFilters({ deliveredOnly: !!v }))}
        />
        Delivered only
      </label>

      <label className="flex items-center gap-2 text-sm cursor-pointer h-9">
        <Checkbox
          checked={f.excludeSpam}
          onCheckedChange={(v) => dispatch(patchAuctionFilters({ excludeSpam: !!v }))}
        />
        Hide spam
      </label>

      <ExternalTradeToggle className="h-9" />

      <label
        className="flex items-center gap-2 text-sm cursor-pointer h-9"
        title="Only show items you starred (★) here or on Market Insights"
      >
        <Checkbox
          checked={f.favoritesOnly}
          disabled={favoritesCount === 0 && !f.favoritesOnly}
          onCheckedChange={(v) => dispatch(patchAuctionFilters({ favoritesOnly: !!v }))}
        />
        <span className="inline-flex items-center gap-1">
          <Star className="size-3.5 fill-amber-400 text-amber-400" />
          Favorites only
          {favoritesCount > 0 ? (
            <span className="text-muted-foreground">({favoritesCount})</span>
          ) : null}
        </span>
      </label>

      {isAdmin && (
        <label
          className="flex items-center gap-2 text-sm cursor-pointer h-9"
          title="Admin only: expired/cancelled listings still on the board that the seller hasn't retrieved yet (buyable due to a game bug)"
        >
          <Checkbox
            checked={f.unpickedExpiredOnly}
            onCheckedChange={(v) => dispatch(patchAuctionFilters({ unpickedExpiredOnly: !!v }))}
          />
          Unretrieved expired
        </label>
      )}

      {isAdmin && (
        <label
          className="flex items-center gap-2 text-sm cursor-pointer h-9"
          title="Admin only: show the raw AuctionId column"
        >
          <Checkbox
            checked={f.showAuctionId}
            onCheckedChange={(v) => dispatch(patchAuctionFilters({ showAuctionId: !!v }))}
          />
          Show AuctionId
        </label>
      )}

      <Button
        variant="ghost"
        size="sm"
        className="h-9 ml-auto"
        disabled={isDefaultFilters(f)}
        onClick={() => dispatch(resetAuctionFilters())}
      >
        Reset
      </Button>
    </div>
  );
}
