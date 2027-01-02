import { useMemo, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Check, Copy, Download, Info, MapPin } from "lucide-react";
import { useCopy } from "@/hooks/useCopy";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button, buttonVariants } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useAppSelector } from "@/store/hooks";
import {
  useAuctionListings,
  useAuctionCsvUrl,
  useCurrentGameHours,
  useItemCatalog,
  useItemImages,
  liquidContainerLabel,
  liquidContainerShort,
  deliveryFeeForDistance,
} from "@/lib/market/auction";
import { MarketFilterBar } from "../../components/market/MarketFilterBar";
import { customCategoriesFrom } from "@/lib/market/item-categories";
import { ItemThumb } from "../../components/market/ItemThumb";
import { useFilteredListings } from "@/hooks/useFilteredListings";
import {
  formatListingDate,
  ListingStateBadge,
  ListingNotesCell,
} from "../../components/market/VirtualTable";
import { MaintenanceChip } from "@/components/other/MaintenanceChip";
import { formatGameDate } from "@/lib/formatting/format-duration";
import { MarketInsightsFavoriteStar } from "@/components/market/insights/FavoriteStar";
import { ListingsColumnPicker } from "@/components/market/ListingsColumnPicker";
import {
  ListingTravelTimeCell,
  ListingTravelTimeProvider,
} from "@/components/market/ListingTravelTimeCell";
import { useListingsShownColumns } from "@/hooks/useListingsColumns";

const hasCoords = (x: number, z: number) => x !== 0 || z !== 0;

function TraderCoordsCell({ x, z }: { x: number; z: number }) {
  const { copied, copy } = useCopy();
  const text = `${x}, ${z}`;
  return (
    <span className="inline-flex items-center justify-end gap-0.5">
      <span className="mr-1">{text}</span>
      <Button
        variant="ghost"
        size="icon-sm"
        className="size-6"
        aria-label="Copy coordinates"
        title={copied ? "Copied!" : "Copy coordinates"}
        onClick={() => copy(text, "coords")}
      >
        {copied ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        className="size-6"
        aria-label="Open in Web Map"
        title="Open in Web Map"
        render={<Link to={`/multiplayer/tops-map?x=${x}&z=${z}&zoom=2`} />}
      >
        <MapPin className="size-3.5" />
      </Button>
    </span>
  );
}

/** Header info icon shown when no home is set, explaining a home-based column. */
function NoHomeInfo({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={`About the ${label} column`}
            className="inline-flex text-muted-foreground hover:text-foreground"
          />
        }
      >
        <Info className="size-3.5" />
      </TooltipTrigger>
      <TooltipContent className="max-w-64">
        {children} You haven't set a home yet — open the Web Map and set your home position to fill
        this column.
      </TooltipContent>
    </Tooltip>
  );
}

/** Mounts the travel-time provider (which loads translocators) only when needed. */
function MaybeTravelProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  return enabled ? (
    <ListingTravelTimeProvider>{children}</ListingTravelTimeProvider>
  ) : (
    <>{children}</>
  );
}

const PAGE_SIZE = 100;

export function MarketListingsPage() {
  const { data, isPending, isError } = useAuctionListings();
  const currentGameHours = useCurrentGameHours();
  const catalogQ = useItemCatalog();
  const images = useItemImages();
  const filters = useAppSelector((s) => s.auctionFilters);
  const isAdmin = useAppSelector((s) => s.auth.isAdmin);
  const favoriteIds = useAppSelector((s) => s.marketFavorites.ids);
  const favorites = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const rows = useFilteredListings(data, filters, isAdmin, favorites);
  const showAuctionId = isAdmin && filters.showAuctionId;
  const home = useAppSelector((s) => s.mapView.favoriteStartingPosition);
  const extraCols = useListingsShownColumns();
  const showCoords = extraCols.includes("coords");
  const showNotes = extraCols.includes("notes");
  const showDistance = extraCols.includes("distance");
  const showDeliveryHome = extraCols.includes("deliveryHome");
  const showTravel = extraCols.includes("travel");
  const colCount = 9 + (showAuctionId ? 1 : 0) + extraCols.length;
  // Keep the page in the URL so it survives navigating to an item and back.
  const [searchParams, setSearchParams] = useSearchParams();
  const page = Math.max(0, (Number(searchParams.get("page")) || 1) - 1);
  const setPage = (next: number) => {
    setSearchParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        if (next <= 0) p.delete("page");
        else p.set("page", String(next + 1));
        return p;
      },
      { replace: true },
    );
  };
  // The raw CSV is published to the R2 bucket's `auction/` folder alongside the
  // JSON data; the download link points straight at it.
  const csvUrl = useAuctionCsvUrl();

  const categories = useMemo(() => {
    if (!data) return [];
    return Array.from(new Set(data.map((l) => l.category))).sort();
  }, [data]);

  const customCategories = useMemo(
    () => (data ? customCategoriesFrom(data.map((l) => l.category)) : []),
    [data],
  );

  // Reset to first page whenever the filtered result set changes size.
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const clampedPage = Math.min(page, pageCount - 1);
  const pageRows = rows.slice(clampedPage * PAGE_SIZE, (clampedPage + 1) * PAGE_SIZE);

  if (isPending) {
    return (
      <div className="flex items-center gap-2 text-muted-foreground py-12 justify-center">
        <Spinner /> Loading market data…
      </div>
    );
  }
  if (isError || !data) {
    return <p className="text-destructive py-12 text-center">Failed to load auction data.</p>;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h1 className="text-2xl font-semibold">Auction Listings</h1>
          <MaintenanceChip component="auction_listings" />
        </div>
        <div className="flex items-center gap-3">
          <p className="text-sm text-muted-foreground">
            {rows.length.toLocaleString()} of {data.length.toLocaleString()} listings
          </p>
          <ListingsColumnPicker shown={extraCols} hasHome={!!home} />
          {csvUrl && (
            <a
              href={csvUrl}
              download="auctions.csv"
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <Download />
              Download CSV
            </a>
          )}
        </div>
      </div>

      <MarketFilterBar
        categories={categories}
        customCategories={customCategories}
        isAdmin={isAdmin}
      />

      <div className="rounded-md border overflow-auto">
        <MaybeTravelProvider enabled={showTravel}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Item</TableHead>
                {showAuctionId && <TableHead className="text-right">AuctionId</TableHead>}
                <TableHead>Game date</TableHead>
                <TableHead className="text-right">Price</TableHead>
                <TableHead className="text-right">/ unit</TableHead>
                <TableHead className="text-right">Qty</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Seller</TableHead>
                <TableHead>Buyer</TableHead>
                <TableHead className="text-right">Delivery</TableHead>
                {showNotes && <TableHead>Notes</TableHead>}
                {showCoords && <TableHead className="text-right">Trader X, Z</TableHead>}
                {showDistance && (
                  <TableHead className="text-right">
                    <span className="inline-flex items-center gap-1">
                      From home
                      {!home && (
                        <NoHomeInfo label="From home">
                          Straight-line distance in blocks from your home to the trader where the
                          item was listed.
                        </NoHomeInfo>
                      )}
                    </span>
                  </TableHead>
                )}
                {showDeliveryHome && (
                  <TableHead className="text-right">
                    <span className="inline-flex items-center gap-1">
                      Delivery to home
                      {!home && (
                        <NoHomeInfo label="Delivery to home">
                          Estimated Auction House delivery fee (rusty gears) to ship this item from
                          its trader to your home, using the game's distance-based formula. Trips
                          under 200 blocks are free.
                        </NoHomeInfo>
                      )}
                    </span>
                  </TableHead>
                )}
                {showTravel && <TableHead>Travel time</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {pageRows.map((l) => {
                const entry = catalogQ.data?.[String(l.itemId)];
                return (
                  <TableRow key={l.auctionId}>
                    <TableCell className="font-medium">
                      <div className="flex items-center gap-2">
                        <MarketInsightsFavoriteStar itemId={l.itemId} />
                        <ItemThumb
                          url={
                            entry ? images.url(entry.iconCode ?? entry.code, entry.classType) : null
                          }
                        />
                        <div className="min-w-0">
                          <Link
                            to={`/market/items/${l.itemId}`}
                            className="hover:underline"
                            title={
                              l.liquid
                                ? `${l.name} · ${liquidContainerLabel(l.liquid.container)}`
                                : l.variant
                                  ? `${l.name} · ${l.category}`
                                  : l.category
                            }
                          >
                            {l.variant || l.name}
                          </Link>
                          {l.liquid && (
                            <span className="ml-1 text-xs text-muted-foreground">
                              ({liquidContainerShort(l.liquid.container)})
                            </span>
                          )}
                        </div>
                      </div>
                    </TableCell>
                    {showAuctionId && (
                      <TableCell className="text-right tabular-nums text-muted-foreground">
                        {l.auctionId}
                      </TableCell>
                    )}
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                      <span
                        title={`Observed ${formatListingDate(l.observedUtc ?? l.lastObservedUtc)}`}
                      >
                        {formatGameDate(l.postedTotalHours)}
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {l.price.toLocaleString()}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {l.pricePerUnit.toLocaleString()}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {l.liquid ? `${l.qty.toLocaleString()} L` : l.qty}
                    </TableCell>
                    <TableCell>
                      <ListingStateBadge listing={l} currentGameHours={currentGameHours} />
                    </TableCell>
                    <TableCell className="text-xs truncate max-w-[120px]">
                      {l.sellerUid ? (
                        <Link
                          to={`/market/players/${encodeURIComponent(l.sellerUid)}`}
                          className="hover:underline"
                        >
                          {l.sellerName ?? "—"}
                        </Link>
                      ) : (
                        (l.sellerName ?? "—")
                      )}
                    </TableCell>
                    <TableCell className="text-xs truncate max-w-[120px]">
                      {l.buyerUid ? (
                        <Link
                          to={`/market/players/${encodeURIComponent(l.buyerUid)}`}
                          className="hover:underline"
                        >
                          {l.buyerName ?? "—"}
                        </Link>
                      ) : (
                        (l.buyerName ?? "—")
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {l.delivered ? (
                        <span title="Delivery fee the buyer paid for this listing">
                          {l.deliveryFee > 0
                            ? `+${Math.round(l.deliveryFee).toLocaleString()}⚙`
                            : "Free"}
                        </span>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    {showNotes && (
                      <TableCell>
                        <ListingNotesCell listing={l} />
                      </TableCell>
                    )}
                    {showCoords && (
                      <TableCell className="text-right tabular-nums text-xs whitespace-nowrap">
                        {hasCoords(l.srcX, l.srcZ) ? (
                          <TraderCoordsCell x={Math.round(l.srcX)} z={Math.round(l.srcZ)} />
                        ) : (
                          "—"
                        )}
                      </TableCell>
                    )}
                    {showDistance && (
                      <TableCell
                        className="text-right tabular-nums text-xs whitespace-nowrap"
                        title={home ? undefined : "Set a home position on the Web Map"}
                      >
                        {home && hasCoords(l.srcX, l.srcZ)
                          ? `${Math.round(Math.hypot(l.srcX - home.x, l.srcZ - home.z)).toLocaleString()} b`
                          : "—"}
                      </TableCell>
                    )}
                    {showDeliveryHome && (
                      <TableCell
                        className="text-right tabular-nums text-xs whitespace-nowrap"
                        title={home ? undefined : "Set a home position on the Web Map"}
                      >
                        {home && hasCoords(l.srcX, l.srcZ)
                          ? (() => {
                              const fee = deliveryFeeForDistance(
                                Math.hypot(l.srcX - home.x, l.srcZ - home.z),
                              );
                              return fee > 0 ? `${fee.toLocaleString()}⚙` : "Free";
                            })()
                          : "—"}
                      </TableCell>
                    )}
                    {showTravel && (
                      <TableCell className="text-xs">
                        <ListingTravelTimeCell x={l.srcX} z={l.srcZ} />
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
              {pageRows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={colCount} className="text-center text-muted-foreground py-8">
                    No listings match your filters.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </MaybeTravelProvider>
      </div>

      {pageCount > 1 && (
        <div className="flex items-center justify-center gap-3">
          <Button
            variant="outline"
            size="sm"
            disabled={clampedPage === 0}
            onClick={() => setPage(clampedPage - 1)}
          >
            Previous
          </Button>
          <span className="text-sm text-muted-foreground">
            Page {clampedPage + 1} of {pageCount}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={clampedPage >= pageCount - 1}
            onClick={() => setPage(clampedPage + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </div>
  );
}
