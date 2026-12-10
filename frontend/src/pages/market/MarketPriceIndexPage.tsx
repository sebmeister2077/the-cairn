import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { FreshnessBanner } from "@/components/market/FreshnessBanner";
import { MarketPriceIndexCategoryBreakdown } from "@/components/market/price-index/CategoryBreakdown";
import { MarketPriceIndexExplainer } from "@/components/market/price-index/Explainer";
import { MarketPriceIndexHeadline } from "@/components/market/price-index/Headline";
import { buildCategoryOverlays } from "@/components/market/price-index/overlays";
import { MarketInflationChart } from "@/components/market/MarketInflationChart";
import { Card, CardContent } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { useAuctionSummary } from "@/lib/market/auction";

const COMPARE_PARAM = "compare";

export function MarketPriceIndexPage() {
  const { data, isPending, isError } = useAuctionSummary();
  const [searchParams, setSearchParams] = useSearchParams();

  const pi = data?.priceIndex;
  const selected = searchParams.getAll(COMPARE_PARAM);
  const selectedKey = selected.join("\u0000");
  const overlays = useMemo(
    () =>
      pi
        ? buildCategoryOverlays(pi.categories, selectedKey ? selectedKey.split("\u0000") : [])
        : [],
    [pi, selectedKey],
  );
  const chartColors = useMemo(
    () => new Map(overlays.map((o) => [o.category, o.color])),
    [overlays],
  );

  const toggleCategory = useCallback(
    (category: string, on: boolean) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          const current = next.getAll(COMPARE_PARAM).filter((c) => c !== category);
          if (on) current.push(category);
          next.delete(COMPARE_PARAM);
          for (const c of current) next.append(COMPARE_PARAM, c);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  const removeCategory = useCallback(
    (category: string) => toggleCategory(category, false),
    [toggleCategory],
  );

  if (isPending) {
    return (
      <div className="flex items-center gap-2 text-muted-foreground py-12 justify-center">
        <Spinner /> Loading market data…
      </div>
    );
  }
  if (isError || !data) {
    return <p className="text-destructive py-12 text-center">Failed to load market summary.</p>;
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold">Price Index</h1>
        <FreshnessBanner generatedUtc={data.generatedUtc} />
      </div>

      {!pi ? (
        <Card>
          <CardContent className="py-8 text-center text-muted-foreground">
            Not enough sales have been recorded yet to estimate Price Index.
          </CardContent>
        </Card>
      ) : (
        <>
          <MarketPriceIndexHeadline h={pi.headline} />
          <MarketInflationChart
            trend={pi.trend}
            overlays={overlays}
            onRemoveOverlay={removeCategory}
          />

          {pi.categories.length > 0 && (
            <MarketPriceIndexCategoryBreakdown
              categories={pi.categories}
              chartColors={chartColors}
              onToggleChart={toggleCategory}
            />
          )}

          <MarketPriceIndexExplainer />
        </>
      )}
    </div>
  );
}
