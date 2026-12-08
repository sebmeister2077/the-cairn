import {
  drawTraderMarker,
  drawTLEndpoint,
  drawTerminusMarker,
  drawRapidsMarker,
  drawRapidsCluster,
  drawRapidsReachCircles,
  drawPointMarker,
  DEFAULT_LANDMARK_COLOR,
  DEFAULT_MISC_COLOR,
} from "@/lib/tops-map-view/markerStyles";
import { rgbaFromHex } from "@/lib/color";
import type { ProjectedPointMarker, RouteOverlay } from "@/components/tops-map-viewer/MapViewer";

export interface ProjectedTLSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Index into the caller's source segment list. `hoveredSegmentIndex`,
   *  `highlightedSegmentIndices` and `routeTLBaseSkipIndices` refer to this,
   *  so `segments` may be any subset (e.g. only the TLs near the view). */
  index: number;
  /** Canonical TL id (`${x1},${z1},${x2},${z2}`) used by the radius
   *  cull's `alwaysShowTLIds` lookup. */
  tlId: string;
  kind?: "default" | "user";
  /** Optional per-segment color override (hex like `#a855f7`). When set,
   *  the segment skips the default purple/blue pass and is drawn with this
   *  color (and a derived translucent glow) instead. */
  color?: string;
}

export interface OverlayDrawArgs {
  segments: ProjectedTLSegment[];
  /** When false, TL segments only get their hover/highlight outlines; the
   *  glow/line/portal-dot base pass is assumed to come from elsewhere (e.g. a
   *  cached bitmap). Defaults to true. */
  drawSegmentBase?: boolean;
  points: ProjectedPointMarker[];
  route: {
    tlSegs: Array<{ x1: number; y1: number; x2: number; y2: number }>;
    walkLegs: Array<{
      key?: string;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      elkState?: RouteOverlay["walkLegs"][number]["elkState"];
      ignored?: boolean;
    }>;
    from: { x: number; y: number } | null;
    to: { x: number; y: number } | null;
    tlIdSet: Set<string>;
    focusedWalkLegKey?: string | null;
  } | null;
  /**
   * Optional walkable connection lines (elk-friendly TL links), already
   * projected to screen space. Drawn as a black base + white dashes
   * beneath the route overlay.
   */
  connections?: Array<{ x1: number; y1: number; x2: number; y2: number }> | null;
  hoveredSegmentIndex: number | null;
  highlightedSegmentIndices: Set<number>;
  routeTLBaseSkipIndices: Set<number>;
  tlStyle: string;
  traderStyle: string;
  terminusStyle: string;
  rapidsStyle: string;
  /** User-picked marker shapes for Landmark + Misc point markers. */
  landmarkStyle: string;
  miscStyle: string;
  /** Hover key (see `hitRapidReach`) of the rapid whose reach circle is highlighted. */
  hotRapidKey?: string | null;
  /**
   * Optional cursor-radius cull. When non-null, segments whose `tlId`
   * is not in `alwaysShowTLIds` AND whose endpoints are both farther
   * than `radiusScreen` (screen px) from `(cursorX, cursorY)` are
   * skipped entirely (no line, no glow, no portal dots, no hover/
   * highlight outline).
   */
  radiusCull?: {
    cursorX: number;
    cursorY: number;
    radiusScreen: number;
    alwaysShowTLIds: ReadonlySet<string>;
  } | null;
  /**
   * Optional viewport size (screen px). When set, segments with neither
   * endpoint inside the viewport (see {@link segmentHasEndpointInView}) are
   * skipped. Highlighted segments are always kept.
   */
  viewport?: { width: number; height: number } | null;
}

/** Screen-px slack around the viewport so portal dots straddling the edge still render. */
export const SEGMENT_VIEWPORT_MARGIN_PX = 12;

/** CSS-px half-extent of a TL endpoint sprite (glyphs reach ~5.3px at zoom 1). */
const ENDPOINT_SPRITE_HALF = 8;
const endpointSprites = new Map<string, HTMLCanvasElement>();

/**
 * Draws both endpoints of each segment with the `drawTLEndpoint` glyph. The
 * glyph is identical for a given style/colour/scale, so it's rendered once
 * into a sprite and stamped with `drawImage` — far cheaper than rebuilding
 * vector paths (e.g. spirals) for thousands of endpoints.
 */
function stampTLEndpoints(
  ctx: CanvasRenderingContext2D,
  segs: ProjectedTLSegment[],
  style: string,
  color: string,
): void {
  if (segs.length === 0) return;
  const scale = ctx.getTransform().a || 1;
  const key = `${style}|${color}|${scale}`;
  let sprite = endpointSprites.get(key);
  if (!sprite) {
    const px = Math.ceil(ENDPOINT_SPRITE_HALF * 2 * scale);
    const canvas = document.createElement("canvas");
    canvas.width = px;
    canvas.height = px;
    const sctx = canvas.getContext("2d");
    if (!sctx) {
      // `drawTLEndpoint` divides radii by `zoom`; 1 keeps them in CSS px.
      for (const s of segs) {
        drawTLEndpoint(ctx, s.x1, s.y1, 1, style as never, color);
        drawTLEndpoint(ctx, s.x2, s.y2, 1, style as never, color);
      }
      return;
    }
    sctx.setTransform(scale, 0, 0, scale, 0, 0);
    drawTLEndpoint(sctx, ENDPOINT_SPRITE_HALF, ENDPOINT_SPRITE_HALF, 1, style as never, color);
    endpointSprites.set(key, canvas);
    sprite = canvas;
  }
  const size = sprite.width / scale;
  // Snap to device pixels so the sprite isn't resampled (blurred).
  const snap = (v: number) => Math.round((v - ENDPOINT_SPRITE_HALF) * scale) / scale;
  for (const s of segs) {
    ctx.drawImage(sprite, snap(s.x1), snap(s.y1), size, size);
    ctx.drawImage(sprite, snap(s.x2), snap(s.y2), size, size);
  }
}

/** True when at least one endpoint of a screen-space segment lies inside the viewport. */
export function segmentHasEndpointInView(
  s: { x1: number; y1: number; x2: number; y2: number },
  width: number,
  height: number,
  margin: number = SEGMENT_VIEWPORT_MARGIN_PX,
): boolean {
  const minX = -margin;
  const minY = -margin;
  const maxX = width + margin;
  const maxY = height + margin;
  return (
    (s.x1 >= minX && s.x1 <= maxX && s.y1 >= minY && s.y1 <= maxY) ||
    (s.x2 >= minX && s.x2 <= maxX && s.y2 >= minY && s.y2 <= maxY)
  );
}

/**
 * Draws every overlay layer onto the provided context using already-projected
 * screen-space coordinates. Mirrors the visual style of the Cairn-backed
 * {@link MapViewer}; sizes are quoted directly in screen px (no zoom
 * compensation needed since the canvas is screen-space).
 *
 * The marker helpers (`drawTLEndpoint`, `drawTraderMarker`,
 * `drawTerminusMarker`) expect an image-space zoom argument that they divide
 * radii by — they were written for the image-space canvas in MapViewer.
 * We pass `1` so radii are interpreted in CSS px directly, which is exactly
 * what we want for a screen-space canvas.
 */
export function drawOverlaysScreenSpace(ctx: CanvasRenderingContext2D, args: OverlayDrawArgs): void {
  const {
    segments,
    drawSegmentBase = true,
    points,
    route,
    connections,
    hoveredSegmentIndex,
    highlightedSegmentIndices,
    routeTLBaseSkipIndices,
    tlStyle,
    traderStyle,
    terminusStyle,
    rapidsStyle,
    landmarkStyle,
    miscStyle,
    hotRapidKey = null,
    radiusCull,
    viewport,
  } = args;

  if (segments.length === 0 && points.length === 0 && !route && !connections) return;

  // Pre-compute the cull mask (1 = skip) applied in every pass below
  // (line/glow/hover/highlight/dots):
  //  - viewport: neither endpoint on screen (highlighted segments exempt);
  //  - cursor radius: `tlId` not in `alwaysShowTLIds` and both endpoints
  //    outside the radius.
  let cullSkip: Uint8Array | null = null;
  if ((radiusCull || viewport) && segments.length > 0) {
    cullSkip = new Uint8Array(segments.length);
    const radSq = radiusCull ? radiusCull.radiusScreen * radiusCull.radiusScreen : 0;
    for (let i = 0; i < segments.length; i++) {
      const s = segments[i];
      if (
        viewport &&
        !highlightedSegmentIndices.has(s.index) &&
        !segmentHasEndpointInView(s, viewport.width, viewport.height)
      ) {
        cullSkip[i] = 1;
        continue;
      }
      if (!radiusCull || radiusCull.alwaysShowTLIds.has(s.tlId)) continue;
      const dx1 = s.x1 - radiusCull.cursorX;
      const dy1 = s.y1 - radiusCull.cursorY;
      if (dx1 * dx1 + dy1 * dy1 <= radSq) continue;
      const dx2 = s.x2 - radiusCull.cursorX;
      const dy2 = s.y2 - radiusCull.cursorY;
      if (dx2 * dx2 + dy2 * dy2 <= radSq) continue;
      cullSkip[i] = 1;
    }
  }

  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const baseLineColor = "rgba(139, 92, 246, 0.95)";
  const hoverLineColor = "rgba(243, 232, 255, 1)";
  const glowColor = "rgba(76, 29, 149, 0.55)";
  const portalOuter = "rgba(168, 85, 247, 0.95)";
  const userLineColor = "rgba(37, 99, 235, 0.95)";
  const userGlowColor = "rgba(30, 58, 138, 0.55)";
  const userPortalOuter = "rgba(59, 130, 246, 0.95)";

  const baseWidth = 2.3;
  const glowWidth = baseWidth * 2.4;

  // ── Translocator segments ────────────────────────────────────────────────
  if (segments.length > 0) {
    const defaultSegs: typeof segments = [];
    const userSegs: typeof segments = [];
    /** Per-color buckets for `color`-overridden segments. */
    const colorBuckets = new Map<string, typeof segments>();
    let hoveredSeg: ProjectedTLSegment | null = null;
    const highlightSegs: ProjectedTLSegment[] = [];
    for (let i = 0; i < segments.length; i++) {
      if (cullSkip?.[i]) continue;
      const s = segments[i];
      if (s.index === hoveredSegmentIndex) hoveredSeg = s;
      else if (highlightedSegmentIndices.has(s.index)) highlightSegs.push(s);
      if (!drawSegmentBase || routeTLBaseSkipIndices.has(s.index)) continue;
      if (s.color) {
        let bucket = colorBuckets.get(s.color);
        if (!bucket) {
          bucket = [];
          colorBuckets.set(s.color, bucket);
        }
        bucket.push(s);
      } else if (s.kind === "user") userSegs.push(s);
      else defaultSegs.push(s);
    }
    const drawPass = (segs: typeof segments, line: string, glow: string) => {
      if (segs.length === 0) return;
      ctx.strokeStyle = glow;
      ctx.lineWidth = glowWidth;
      ctx.beginPath();
      for (const s of segs) {
        ctx.moveTo(s.x1, s.y1);
        ctx.lineTo(s.x2, s.y2);
      }
      ctx.stroke();
      ctx.strokeStyle = line;
      ctx.lineWidth = baseWidth;
      ctx.beginPath();
      for (const s of segs) {
        ctx.moveTo(s.x1, s.y1);
        ctx.lineTo(s.x2, s.y2);
      }
      ctx.stroke();
    };
    drawPass(defaultSegs, baseLineColor, glowColor);
    drawPass(userSegs, userLineColor, userGlowColor);
    for (const [hex, segs] of colorBuckets) {
      drawPass(segs, rgbaFromHex(hex, 0.95), rgbaFromHex(hex, 0.45));
    }

    if (hoveredSeg) {
      const s = hoveredSeg;
      ctx.strokeStyle = hoverLineColor;
      ctx.lineWidth = baseWidth * 1.6;
      ctx.beginPath();
      ctx.moveTo(s.x1, s.y1);
      ctx.lineTo(s.x2, s.y2);
      ctx.stroke();
    }
    if (highlightSegs.length > 0) {
      ctx.strokeStyle = hoverLineColor;
      ctx.lineWidth = baseWidth * 1.6;
      ctx.beginPath();
      for (const s of highlightSegs) {
        ctx.moveTo(s.x1, s.y1);
        ctx.lineTo(s.x2, s.y2);
      }
      ctx.stroke();
    }

    // Portal-dot endpoints, stamped from a pre-rendered sprite per
    // style/colour (see `stampTLEndpoints`).
    stampTLEndpoints(ctx, defaultSegs, tlStyle, portalOuter);
    stampTLEndpoints(ctx, userSegs, tlStyle, userPortalOuter);
    for (const [hex, segs] of colorBuckets) {
      stampTLEndpoints(ctx, segs, tlStyle, rgbaFromHex(hex, 0.95));
    }
  }

  // ── Point markers ────────────────────────────────────────────────────────
  if (points.length > 0) {
    // Rapids reach circles first so every glyph stays on top of them.
    drawRapidsReachCircles(ctx, points, 1, hotRapidKey);

    // Base (Landmark) + Misc points — each kind uses its own user-picked
    // marker shape + colour. Everything with a dedicated glyph below is
    // skipped here.
    for (const p of points) {
      if (
        p.kind === "Server" ||
        p.kind === "Trader" ||
        p.kind === "Home" ||
        p.kind === "Terminus" ||
        p.kind === "BrokenTL" ||
        p.kind === "BrokenTLCluster" ||
        p.kind === "Rapids" ||
        p.kind === "RapidsCluster"
      )
        continue;
      const isMisc = p.kind === "Misc";
      const style = isMisc ? miscStyle : landmarkStyle;
      const color = p.color ?? (isMisc ? DEFAULT_MISC_COLOR : DEFAULT_LANDMARK_COLOR);
      drawPointMarker(ctx, p.x, p.y, 1, style as never, color);
    }

    for (const p of points) {
      if (p.kind !== "Trader") continue;
      drawTraderMarker(
        ctx,
        p.x,
        p.y,
        1,
        traderStyle as never,
        p.color ?? "rgba(34, 211, 238, 0.92)",
      );
    }

    // Server (spawn) star
    const starOuter = 7.2;
    const starInner = starOuter * 0.45;
    const drawStar = (cx: number, cy: number) => {
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? starOuter : starInner;
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    };
    ctx.lineWidth = 1.1;
    for (const p of points) {
      if (p.kind !== "Server") continue;
      drawStar(p.x, p.y);
      ctx.fillStyle = "rgba(250, 204, 21, 0.95)";
      ctx.fill();
      ctx.strokeStyle = "rgba(15, 23, 42, 0.85)";
      ctx.stroke();
    }

    // Home glyph
    const homeSize = 3.6;
    ctx.lineWidth = 0.55;
    for (const p of points) {
      if (p.kind !== "Home") continue;
      const half = homeSize;
      const bodyTopY = p.y - half * 0.15;
      const bodyBottomY = p.y + half;
      const leftX = p.x - half;
      const rightX = p.x + half;
      ctx.beginPath();
      ctx.moveTo(leftX, bodyBottomY);
      ctx.lineTo(leftX, bodyTopY);
      ctx.lineTo(p.x, p.y - half);
      ctx.lineTo(rightX, bodyTopY);
      ctx.lineTo(rightX, bodyBottomY);
      ctx.closePath();
      ctx.fillStyle = p.color ?? "rgba(245, 158, 11, 0.95)";
      ctx.fill();
      ctx.strokeStyle = "rgba(15, 23, 42, 0.9)";
      ctx.stroke();
      const doorW = homeSize * 0.32;
      const doorH = homeSize * 0.55;
      ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
      ctx.fillRect(p.x - doorW / 2, p.y + homeSize - doorH, doorW, doorH);
    }

    for (const p of points) {
      if (p.kind !== "Terminus") continue;
      drawTerminusMarker(ctx, p.x, p.y, 1, terminusStyle as never);
    }

    // Broken-translocator markers (recorded session exports) — bold filled
    // red disc with a dark outline and a white "broken" X, unmistakably
    // distinct from the cyan landmark dots.
    const tlOuter = 6.6;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    for (const p of points) {
      if (p.kind === "BrokenTLCluster") {
        drawRapidsCluster(ctx, p.x, p.y, 1, p.clusterCount ?? 0, p.color ?? "rgba(220, 38, 38, 0.95)");
        continue;
      }
      if (p.kind !== "BrokenTL") continue;
      ctx.beginPath();
      ctx.arc(p.x, p.y, tlOuter, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(220, 38, 38, 0.95)"; // red-600
      ctx.fill();
      ctx.strokeStyle = "rgba(15, 23, 42, 0.9)";
      ctx.lineWidth = 1.1;
      ctx.stroke();
      const d = tlOuter * 0.5;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.98)";
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(p.x - d, p.y - d);
      ctx.lineTo(p.x + d, p.y + d);
      ctx.moveTo(p.x + d, p.y - d);
      ctx.lineTo(p.x - d, p.y + d);
      ctx.stroke();
    }

    // Rapids source markers — user-selected glyph, coloured + haloed by
    // claimed state, faded by likelihood, badged when confirmed (see
    // useRapidsOverlay + drawRapidsMarker). Zoomed out, neighbours are
    // collapsed into count-sized clusters (see rapids-clusters.ts).
    for (const p of points) {
      if (p.kind === "RapidsCluster") {
        drawRapidsCluster(
          ctx,
          p.x,
          p.y,
          1,
          p.clusterCount ?? 0,
          p.color ?? "rgba(45, 212, 191, 0.95)",
          p.confirmed,
        );
        continue;
      }
      if (p.kind !== "Rapids") continue;
      drawRapidsMarker(
        ctx,
        p.x,
        p.y,
        1,
        rapidsStyle as never,
        p.color ?? "rgba(45, 212, 191, 0.95)",
        p.claimed,
        p.likelihood,
        p.confirmed,
      );
    }
  }

  // ── Walkable connections (elk-friendly TL links) ─────────────────────────
  // Drawn above the TL overlay but below the route overlay. Black base line
  // with white dashes so it reads as a neutral walkable path distinct from
  // the coloured route walk legs.
  if (connections && connections.length > 0) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.setLineDash([]);
    ctx.strokeStyle = "rgba(15, 23, 42, 0.95)";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    for (const c of connections) {
      ctx.moveTo(c.x1, c.y1);
      ctx.lineTo(c.x2, c.y2);
    }
    ctx.stroke();
    ctx.setLineDash([8, 8]);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.95)";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    for (const c of connections) {
      ctx.moveTo(c.x1, c.y1);
      ctx.lineTo(c.x2, c.y2);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // ── Route overlay ────────────────────────────────────────────────────────
  if (route) {
    if (route.walkLegs.length > 0) {
      const dashUnit = 8;
      const walkW = 2.0;
      ctx.setLineDash([]);
      ctx.strokeStyle = "rgba(15, 23, 42, 0.7)";
      ctx.lineWidth = walkW * 2.2;
      ctx.beginPath();
      for (const leg of route.walkLegs) {
        ctx.moveTo(leg.x1, leg.y1);
        ctx.lineTo(leg.x2, leg.y2);
      }
      ctx.stroke();

      // Per-state colour table — mirrors MapViewer so a confirmed /
      // pending walk reads the same in both viewers.
      const colourFor = (state: RouteOverlay["walkLegs"][number]["elkState"]): string => {
        switch (state) {
          case "confirmed":
          case "confirmed-by-me":
            return "rgba(56, 189, 248, 0.98)"; // sky-400
          case "pending-attest":
            return "rgba(250, 204, 21, 0.98)"; // amber-400
          case "pending-unattest":
            return "rgba(248, 113, 113, 0.98)"; // red-400
          default:
            return "rgba(226, 232, 240, 0.98)"; // slate-200
        }
      };
      const groups = new Map<string, { colour: string; legs: typeof route.walkLegs }>();
      for (const leg of route.walkLegs) {
        if (leg.ignored) continue; // ignored legs get the red/white pass below
        const colour = colourFor(leg.elkState);
        let bucket = groups.get(colour);
        if (!bucket) {
          bucket = { colour, legs: [] };
          groups.set(colour, bucket);
        }
        bucket.legs.push(leg);
      }
      ctx.setLineDash([dashUnit, dashUnit * 0.75]);
      ctx.lineWidth = walkW;
      for (const { colour, legs } of groups.values()) {
        ctx.strokeStyle = colour;
        ctx.beginPath();
        for (const leg of legs) {
          ctx.moveTo(leg.x1, leg.y1);
          ctx.lineTo(leg.x2, leg.y2);
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Ignored legs: a bold red barber-stripe so excluded connections
      // read unmistakably as "red / not being submitted".
      const ignoredLegs = route.walkLegs.filter((l) => l.ignored);
      if (ignoredLegs.length > 0) {
        ctx.save();
        ctx.lineCap = "round";
        ctx.setLineDash([]);
        ctx.strokeStyle = "rgba(220, 38, 38, 0.98)"; // red-600 base
        ctx.lineWidth = walkW * 1.6;
        ctx.beginPath();
        for (const leg of ignoredLegs) {
          ctx.moveTo(leg.x1, leg.y1);
          ctx.lineTo(leg.x2, leg.y2);
        }
        ctx.stroke();
        ctx.setLineDash([dashUnit * 0.9, dashUnit * 0.9]);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.95)";
        ctx.lineWidth = walkW * 1.6;
        ctx.beginPath();
        for (const leg of ignoredLegs) {
          ctx.moveTo(leg.x1, leg.y1);
          ctx.lineTo(leg.x2, leg.y2);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      // Pulsing focused-leg highlight — mirrors the highlight in
      // MapViewer.tsx so a user-selected edge stands out in both viewers.
      if (route.focusedWalkLegKey) {
        const focused = route.walkLegs.find((l) => l.key === route.focusedWalkLegKey);
        if (focused) {
          const phase = (Math.sin((performance.now() / 1000) * 1.2 * Math.PI * 2) + 1) / 2;
          ctx.save();
          ctx.lineCap = "round";
          ctx.strokeStyle = `rgba(250, 204, 21, ${(0.35 + phase * 0.45).toFixed(3)})`;
          ctx.lineWidth = walkW * (3.8 + phase * 2.6);
          ctx.beginPath();
          ctx.moveTo(focused.x1, focused.y1);
          ctx.lineTo(focused.x2, focused.y2);
          ctx.stroke();
          ctx.strokeStyle = "rgba(254, 240, 138, 0.95)";
          ctx.lineWidth = walkW * 1.4;
          ctx.beginPath();
          ctx.moveTo(focused.x1, focused.y1);
          ctx.lineTo(focused.x2, focused.y2);
          ctx.stroke();
          const ringR = 4.5 + phase * 3.5;
          ctx.strokeStyle = `rgba(250, 204, 21, ${(0.55 + phase * 0.4).toFixed(3)})`;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(focused.x1, focused.y1, ringR, 0, Math.PI * 2);
          ctx.moveTo(focused.x2 + ringR, focused.y2);
          ctx.arc(focused.x2, focused.y2, ringR, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }
    }
    if (route.tlSegs.length > 0) {
      const routeBase = 2.8;
      ctx.strokeStyle = "rgba(6, 78, 59, 0.6)";
      ctx.lineWidth = routeBase * 2.4;
      ctx.beginPath();
      for (const s of route.tlSegs) {
        ctx.moveTo(s.x1, s.y1);
        ctx.lineTo(s.x2, s.y2);
      }
      ctx.stroke();
      ctx.strokeStyle = "rgba(16, 185, 129, 0.98)";
      ctx.lineWidth = routeBase;
      ctx.beginPath();
      for (const s of route.tlSegs) {
        ctx.moveTo(s.x1, s.y1);
        ctx.lineTo(s.x2, s.y2);
      }
      ctx.stroke();
      const dotOuter = 3.4;
      const dotInner = dotOuter * 0.5;
      ctx.fillStyle = "rgba(16, 185, 129, 0.98)";
      for (const s of route.tlSegs) {
        ctx.beginPath();
        ctx.arc(s.x1, s.y1, dotOuter, 0, Math.PI * 2);
        ctx.arc(s.x2, s.y2, dotOuter, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = "rgba(236, 253, 245, 0.98)";
      for (const s of route.tlSegs) {
        ctx.beginPath();
        ctx.arc(s.x1, s.y1, dotInner, 0, Math.PI * 2);
        ctx.arc(s.x2, s.y2, dotInner, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    const pinRadius = 7.5;
    const drawPin = (cx: number, cy: number, fill: string, label: string) => {
      ctx.beginPath();
      ctx.arc(cx, cy - pinRadius, pinRadius, Math.PI * 0.2, Math.PI * 0.8, true);
      ctx.lineTo(cx, cy);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = "rgba(15, 23, 42, 0.9)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = "rgba(248, 250, 252, 0.98)";
      ctx.font = `bold ${pinRadius * 1.1}px system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, cx, cy - pinRadius);
    };
    if (route.from) drawPin(route.from.x, route.from.y, "rgba(34, 197, 94, 0.98)", "A");
    if (route.to) drawPin(route.to.x, route.to.y, "rgba(239, 68, 68, 0.98)", "B");
  }
}

/**
 * Draws labels for `overlayPoints` directly above their dots. Mirrors the
 * styling of MapViewer's labels canvas — keeps font and badge in screen px
 * so labels stay readable at every zoom.
 */
export function drawPointLabels(
  ctx: CanvasRenderingContext2D,
  points: Array<{ x: number; y: number; label?: string; kind?: string }>,
  w: number,
  h: number,
): void {
  const FONT_SIZE = 11;
  const PAD_X = 4;
  const PAD_Y = 2;
  const DOT_RADIUS = 4;
  ctx.font = `600 ${FONT_SIZE}px sans-serif`;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";

  for (const p of points) {
    const raw = (p.label ?? "").replace(/\s+/g, " ").trim();
    if (!raw) continue;
    if (p.kind === "Home" || p.kind === "Terminus") continue;
    const sx = p.x;
    const sy = p.y;
    if (sx < -200 || sx > w + 200 || sy < -200 || sy > h + 200) continue;
    const isServer = p.kind === "Server";
    const text = raw.length > 30 ? `${raw.slice(0, 29)}\u2026` : raw;
    const textW = ctx.measureText(text).width;
    const textH = FONT_SIZE;
    const dotRadius = isServer ? DOT_RADIUS + 4 : DOT_RADIUS;
    const tx = sx + dotRadius + 3;
    const ty = sy - dotRadius - PAD_Y - textH;
    ctx.fillStyle = isServer ? "rgba(120, 53, 15, 0.88)" : "rgba(15, 23, 42, 0.80)";
    ctx.fillRect(tx - PAD_X, ty - PAD_Y, textW + PAD_X * 2, textH + PAD_Y * 2);
    ctx.fillStyle = isServer ? "rgba(254, 240, 138, 1)" : "rgba(236, 254, 255, 0.98)";
    ctx.fillText(text, tx, ty);
  }
}
