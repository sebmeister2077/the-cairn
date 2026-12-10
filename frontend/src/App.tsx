import { useEffect } from "react";
import { BrowserRouter, useLocation } from "react-router-dom";
import { QueryClient, type QueryClientConfig } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { createSyncStoragePersister } from "@tanstack/query-sync-storage-persister";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { AppContent } from "@/components/AppContent";
import { PageViewTracker } from "@/components/other/PageViewTracker";
import { RouteSeo } from "@/components/seo/RouteSeo";
import {
  getStoredApiKey,
  clearPersistedQueryCache,
  PERSISTED_QUERY_CACHE_KEY,
  ApiError,
} from "@/lib/helpers/api";
import { hasAcceptedStorage } from "@/lib/helpers/consent";
import "./index.css";

const TWO_WEEKS = 2 * 7 * 24 * 60 * 60 * 1000;
// Persisted-cache snapshot lifetime. The WebCartographer overlay queries
// opt into a 3-month per-query gcTime (see `useWebCartographerOverlays`)
// so users can return weeks later and still see the last-known waypoints
// while a fresh refetch is in flight; the global persister cap has to be
// at least as large or those entries get discarded on hydration.
const THREE_MONTHS = 90 * 24 * 60 * 60 * 1000;

// HTTP statuses that indicate the request will keep failing the same way no
// matter how many times we retry. Hammering them just spams the server and
// noisy network panels.
const NON_RETRYABLE_STATUSES = new Set([400, 401, 403, 404, 422]);
const queryClientConfig: QueryClientConfig = {
  defaultOptions: {
    queries: {
      staleTime: 60 * 1000,
      gcTime: TWO_WEEKS,
      retry(failureCount, error) {
        if (error instanceof ApiError && NON_RETRYABLE_STATUSES.has(error.status)) {
          return false;
        }
        return failureCount < 2;
      },
      retryDelay(failureCount, error) {
        if (error instanceof ApiError) {
          // Retry more aggressively on rate limit errors since they're likely
          // to be transient and we want to recover from them as quickly as possible.
          if (error.status === 429) return 1000;
        }
        // Otherwise, use an exponential backoff strategy with some jitter.
        const baseDelay = Math.min(1000 * 2 ** failureCount, 30000);
        return baseDelay / 2 + Math.random() * (baseDelay / 2);
      },
    },
  },
};
const queryClient = new QueryClient(queryClientConfig);

function ScrollToTop() {
  const location = useLocation();

  useEffect(() => {
    if (location.hash) return;
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  }, [location.pathname]);

  return null;
}

// Persist query cache in localStorage so things like the cached TOPS map
// chunk URLs survive page reloads. We only persist queries that opt in via
// `meta.persist === true` to avoid storing huge / non-serialisable payloads
// (e.g. stitched image Blobs).
const persister = createSyncStoragePersister({
  storage: window.localStorage,
  key: PERSISTED_QUERY_CACHE_KEY,
});

export default function App() {
  // Listen for the global `auth-rejected` signal that api.ts dispatches when
  // any backend call returns 401. We purge in-memory + persisted query data
  // (so stale results from the no-longer-valid session can't leak across the
  // UI). The API key itself is left alone — an admin may have only
  // temporarily disabled it — but the admin passkey session is cleared
  // inside api.ts before the event fires. AppContent listens for the same
  // event and uses react-router to navigate + show a contextual banner so
  // the user gets visual feedback instead of a silent reload.
  useEffect(() => {
    function onAuthRejected() {
      queryClient.clear();
      clearPersistedQueryCache();
    }
    window.addEventListener("auth-rejected", onAuthRejected);
    return () => window.removeEventListener("auth-rejected", onAuthRejected);
  }, []);

  return (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={{
        persister,
        hydrateOptions: queryClientConfig,
        maxAge: THREE_MONTHS,
        // Bump this string whenever a persisted query payload's shape or
        // semantics changes in a way that would corrupt rendering if a
        // returning user hydrated from an old snapshot. The persister
        // discards (and rewrites) the cache when this value differs from
        // what's stored.
        //
        // 2026-05-19 — v2: per-level TOPS map metadata (`tops-map-level/{n}`)
        // could drift out of sync with the global stats during a server
        // regen race (fixed backend-side). Users with the stale metadata
        // in localStorage would keep projecting waypoint overlays into
        // the wrong world bounds even after the backend was fixed, until
        // their cache happened to refetch. Bumping the buster forces a
        // clean hydration on next load.
        //
        // 2026-07-04 — v3: the auction `summary.json` totals gained delivery
        // fields (deliveryFeesPaid / deliveredCount / deliveryRate). A stale
        // hydrated summary lacks them and crashed the Overview page.
        //
        // 2026-07-04 — v4: the auction `summary.json` totals gained
        // `depositFeesPaid` (and listings gained `depositFee`). A stale
        // hydrated summary lacks it and renders "0" deposit fees on the
        // Overview page.
        //
        // 2026-07-04 — v5: the auction `summary.json` gained `timeSeries`
        // (+ `timeSeriesBucketHours`) for the Overview market-trends chart.
        // A stale hydrated summary lacks it, so the chart shows "Not enough
        // dated auctions to chart market trends."
        //
        // 2026-07-04 — v6: the auction `summary.json` gained
        // `recordingStartGameHours` for the "Started recording" marker on the
        // market-trends chart. Stale snapshots simply lack the marker.
        //
        // 2026-07-04 — v7: the auction `summary.json` time series gained
        // `missing` (auctions inferred from sequential-id gaps). Stale
        // snapshots lack the "Missing auctions" trend line.
        //
        // 2026-07-24 — v8: the auction `summary.json` `wealth` block was
        // reworked so the viewer can choose how the "elite" are defined. It
        // dropped the fixed-cutoff fields (`tierPlayerCounts`,
        // `eliteShareOfWealth`, `elite`, `flows`) for `players`, `totalWealth`
        // and the rank-indexed `saleGearsByMaxRank` / `saleGearsByMinRank`
        // arrays. A stale hydrated summary lacks these, so the wealth chart
        // renders nothing until it refetches.
        //
        // 2026-07-28 — v9: the auction `summary.json` `wealth` block gained a
        // per-month `timeSeries` (rank-binned flow arrays + cumulative Gini)
        // for the new wealth-over-time chart. Stale snapshots lack it, so the
        // "Over time" section stays hidden until the next refetch.
        //
        // 2026-07-28 — v10: each `wealth.timeSeries` bucket dropped its
        // precomputed `gini` for a `wealthByRank` array, so the whole wealth
        // panel (stats, flow bar and chart) can be scoped to a time window
        // client-side. A stale v9 snapshot lacks `wealthByRank`, so windowed
        // Gini/elite-share would read blank until it refetches.
        //
        // 2026-08-08 — v11: the `wealth` block (and each `timeSeries` bucket)
        // gained `saleGearsEliteSoldDelta`, splitting the "elite ↔ everyone
        // else" flow into elite-selling vs elite-buying. Stale snapshots lack
        // it and fall back to the single combined bucket until they refetch.
        // 2026-09-30 — v12: summary.json gained a `priceIndex` block (the
        // inflation index: headline, biweekly trend with confidence band, and a
        // per-category breakdown). Stale snapshots lack it and the Inflation tab
        // shows an empty state until they refetch.
        //
        // 2026-12-10 — v13: each `priceIndex.categories[]` entry gained an
        // `items` list (its matched basket). Stale snapshots lack it and the
        // category's item list stays hidden until they refetch.
        buster: "v13-2026-12-10-price-index-category-items",
        dehydrateOptions: {
          shouldDehydrateQuery: (query) => {
            if ((query.meta as { persist?: boolean } | undefined)?.persist !== true) return false;
            // Gate persistence on the user having accepted browser storage.
            // Until then, opted-in queries (e.g. TOPS map overlays) live in
            // memory only and are never written to localStorage.
            if (!hasAcceptedStorage()) return false;
            // Gate persistence on having an API key in storage so that
            // queries fetched while logged in don't outlive logout /
            // account deletion / a 401 wipe.
            if (!getStoredApiKey()) return false;
            // Persist any query that currently has usable data — even if
            // the latest refetch errored. TanStack Query keeps `state.data`
            // populated on refetch failure but flips `state.status` to
            // "error", so gating on status === "success" would drop the
            // entry from the next snapshot and the persister would wipe it
            // from storage. The whole point of persisting overlay /
            // tileSet queries is to survive exactly this kind of transient
            // backend outage, so we deliberately keep the previous good
            // payload around for the next page load to hydrate from.
            // Null/undefined success payloads are still skipped so they
            // can't overwrite a previously-good entry.
            const data = query.state.data as unknown;
            if (data == null) return false;
            // CachedOverlay wraps payloads in `{ etag, expiresAt, data }`,
            // so look one level in for that shape too.
            if (typeof data === "object" && data !== null && "data" in data) {
              const inner = (data as { data?: unknown }).data;
              if (inner == null) return false;
            }
            return true;
          },
        },
      }}
    >
      <BrowserRouter>
        <ScrollToTop />
        <PageViewTracker />
        <RouteSeo />
        <AppContent />
      </BrowserRouter>
      {import.meta.env.DEV && (
        <ReactQueryDevtools initialIsOpen={false} buttonPosition="bottom-left" />
      )}
    </PersistQueryClientProvider>
  );
}
