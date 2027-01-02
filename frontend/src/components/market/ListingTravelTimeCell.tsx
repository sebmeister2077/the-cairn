// On-demand "travel time from home" for the Auction Listings table. Each row
// gets a button that routes from the user's Web Map home to the listing's
// trader using the Route Planner's settings (walk speed, TL penalty, neighbour
// count, elk-friendly) via the shared TL-routing worker.

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useAppSelector } from "@/store/hooks";
import { useActiveTranslocators } from "@/hooks/useActiveTranslocators";
import { useTranslocatorsOverlay } from "@/hooks/useOverlayData";
import { computeRoutesAsync } from "@/lib/routing/tl-routing-client";
import type { RouteOptions, RouteResult } from "@/lib/routing/tl-routing";
import type { WorldLineSegment } from "@/components/tops-map-viewer/MapViewer";
import { formatDuration } from "@/lib/formatting/format-duration";

interface TravelCtx {
  home: { x: number; z: number } | null;
  segments: WorldLineSegment[] | null;
  segmentsKey: string | null;
  loadFailed: boolean;
  opts: RouteOptions;
  elkSignature: string;
  /** Identifies everything except the destination, for result caching. */
  cacheKey: string;
}

const Ctx = createContext<TravelCtx | null>(null);

// Shared across rows/pages so re-rendering or paging doesn't recompute.
const resultCache = new Map<string, RouteResult | null>();

export function ListingTravelTimeProvider({ children }: { children: ReactNode }) {
  const home = useAppSelector((s) => s.mapView.favoriteStartingPosition);
  const walkSpeed = useAppSelector((s) => s.routePlanner.walkSpeed);
  const tlPenaltySeconds = useAppSelector((s) => s.routePlanner.tlPenaltySeconds);
  const kNeighbors = useAppSelector((s) => s.routePlanner.kNeighbors);
  const elkFriendlyOnly = useAppSelector((s) => s.routePlanner.elkFriendlyOnly);
  const elkEdges = useAppSelector((s) => s.elkWalkable.edges);
  const elkEtag = useAppSelector((s) => s.elkWalkable.etag);
  const active = useActiveTranslocators();
  const backend = useTranslocatorsOverlay();
  // The WebCartographer export may be unset/unreachable outside the map page;
  // fall back to the Cairn backend's translocators so routing still works.
  const segments = active.segments ?? backend.data?.data ?? null;
  const etag = active.segments
    ? active.etag
    : backend.data
      ? `cairn:${backend.data.etag ?? `len:${backend.data.data.length}`}`
      : null;
  const loadFailed = !segments && backend.isError;

  const value = useMemo<TravelCtx>(() => {
    const keys = Object.keys(elkEdges);
    const opts: RouteOptions = {
      walkSpeed,
      tlPenaltySeconds,
      kNeighbors,
      elkFriendlyOnly,
      confirmedElkEdges: keys.length ? new Set(keys) : undefined,
    };
    const segmentsKey = segments ? (etag ?? `len:${segments.length}`) : null;
    return {
      home: home ? { x: home.x, z: home.z } : null,
      segments,
      segmentsKey,
      loadFailed,
      opts,
      elkSignature: elkEtag,
      cacheKey: [
        home?.x,
        home?.z,
        walkSpeed,
        tlPenaltySeconds,
        kNeighbors,
        elkFriendlyOnly,
        elkEtag,
        segmentsKey,
      ].join("|"),
    };
  }, [
    home,
    walkSpeed,
    tlPenaltySeconds,
    kNeighbors,
    elkFriendlyOnly,
    elkEdges,
    elkEtag,
    segments,
    etag,
    loadFailed,
  ]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function ListingTravelTimeCell({ x, z }: { x: number; z: number }) {
  const ctx = useContext(Ctx);
  const [, rerender] = useState(0);
  const [queued, setQueued] = useState(false);
  const runRef = useRef<() => void>(() => {});
  const ready = !!ctx?.segments;
  useEffect(() => {
    if (queued && ready) runRef.current();
  }, [queued, ready]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!ctx) return null;
  if (!ctx.home) {
    return (
      <span className="text-muted-foreground" title="Set a home position on the Web Map">
        —
      </span>
    );
  }
  if (!x && !z) return <span className="text-muted-foreground">—</span>;

  const key = `${ctx.cacheKey}|${x},${z}`;
  if (resultCache.has(key)) {
    const r = resultCache.get(key);
    if (!r) return <span className="text-muted-foreground">No route</span>;
    const lo = r.totalSeconds - r.uncertainSeconds;
    return (
      <span
        className="tabular-nums whitespace-nowrap"
        title={`${r.tlHops} TL hop${r.tlHops === 1 ? "" : "s"}, ${Math.round(r.walkBlocks).toLocaleString()} blocks walked`}
      >
        {r.uncertainSeconds > 0
          ? `${formatDuration(lo)}–${formatDuration(r.totalSeconds)}`
          : formatDuration(r.totalSeconds)}
      </span>
    );
  }

  const run = () => {
    if (!ctx.home) return;
    setError(null);
    if (!ctx.segments || !ctx.segmentsKey) {
      // Translocators still loading — remember the click and run once they arrive.
      setQueued(true);
      return;
    }
    setQueued(false);
    setBusy(true);
    computeRoutesAsync({
      segments: ctx.segments,
      segmentsKey: ctx.segmentsKey,
      from: ctx.home,
      to: { x, z },
      opts: ctx.opts,
      elkSignature: ctx.elkSignature,
      numberOfRoutes: 1,
    })
      .then(({ routes }) => {
        resultCache.set(key, routes[0] ?? null);
        rerender((n) => n + 1);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "Routing failed"))
      .finally(() => setBusy(false));
  };
  runRef.current = run;

  if (ctx.loadFailed) {
    return (
      <span className="text-muted-foreground" title="Couldn't load translocator data">
        Unavailable
      </span>
    );
  }

  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-7 gap-1 px-2 text-xs"
      disabled={busy || queued}
      onClick={run}
      title={error ?? "Calculate travel time from your home using your Route Planner settings"}
    >
      {busy || queued ? <Spinner className="size-3" /> : <Timer className="size-3.5" />}
      {error ? "Retry" : "Calc"}
    </Button>
  );
}
