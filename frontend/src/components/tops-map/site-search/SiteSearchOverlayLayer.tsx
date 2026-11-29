import type { MapStats } from "@/components/tops-map-viewer/MapViewer";
import type { SiteAnchor, SiteCandidate } from "@/lib/site-search/types";

interface SiteSearchOverlayLayerProps {
  stats: MapStats | null;
  imageWidth: number;
  imageHeight: number;
  /** Viewer zoom (screen px per world block), used to keep markers a constant screen size. */
  zoom: number;
  masks: ReadonlyArray<{ url: string; originX: number; originZ: number; extentX: number; extentZ: number }>;
  opacity: number;
  candidates: SiteCandidate[];
  anchors: SiteAnchor[];
  selectedRank: number | null;
}

/**
 * Site-search results drawn in image-pixel space (inside the viewer's
 * pan/zoom transform): the match mask, numbered candidate badges and the
 * user's anchor locations. Badges are counter-scaled so they stay the same
 * size on screen at every zoom level.
 */
export function SiteSearchOverlayLayer({
  stats,
  imageWidth,
  imageHeight,
  zoom,
  masks,
  opacity,
  candidates,
  anchors,
  selectedRank,
}: SiteSearchOverlayLayerProps) {
  if (!stats || imageWidth <= 0 || imageHeight <= 0) return null;
  if (stats.width_blocks <= 0 || stats.height_blocks <= 0) return null;

  const ppbX = imageWidth / stats.width_blocks;
  const ppbZ = imageHeight / stats.height_blocks;
  const toX = (x: number) => (x - stats.start_x) * ppbX;
  const toY = (z: number) => (z - stats.start_z) * ppbZ;
  // Screen px per image px = zoom (px/block) / ppb.
  const screenScale = zoom > 0 ? zoom / ppbX : 1;
  const inv = screenScale > 0 ? 1 / screenScale : 1;

  return (
    <div className="absolute inset-0 pointer-events-none" style={{ zIndex: 12 }} aria-hidden>
      {masks.map((mask) => (
        <img
          key={mask.url}
          src={mask.url}
          alt=""
          draggable={false}
          decoding="async"
          style={{
            position: "absolute",
            left: toX(mask.originX),
            top: toY(mask.originZ),
            width: mask.extentX * ppbX,
            height: mask.extentZ * ppbZ,
            maxWidth: "none",
            imageRendering: "pixelated",
            opacity,
            pointerEvents: "none",
          }}
        />
      ))}
      {anchors.map((a) => (
        <div
          key={a.id}
          style={{
            position: "absolute",
            left: toX(a.x),
            top: toY(a.z),
            transform: `translate(-50%, -50%) scale(${inv})`,
            transformOrigin: "center",
          }}
        >
          <div className="flex items-center gap-1">
            <div className="size-3 rotate-45 border-2 border-white bg-sky-500 shadow" />
            {a.label && (
              <span className="whitespace-nowrap rounded bg-sky-600/90 px-1 text-[10px] font-medium text-white shadow">{a.label}</span>
            )}
          </div>
        </div>
      ))}
      {candidates.map((c) => {
        const selected = c.rank === selectedRank;
        return (
          <div
            key={c.rank}
            style={{
              position: "absolute",
              left: toX(c.x),
              top: toY(c.z),
              transform: `translate(-50%, -50%) scale(${inv * (selected ? 1.25 : 1)})`,
              transformOrigin: "center",
              zIndex: selected ? 2 : 1,
            }}
          >
            <div
              className={
                selected
                  ? "flex size-6 items-center justify-center rounded-full border-2 border-white bg-amber-500 text-[11px] font-bold text-white shadow-lg"
                  : "flex size-6 items-center justify-center rounded-full border-2 border-white bg-emerald-600 text-[11px] font-bold text-white shadow"
              }
            >
              {c.rank}
            </div>
          </div>
        );
      })}
    </div>
  );
}
