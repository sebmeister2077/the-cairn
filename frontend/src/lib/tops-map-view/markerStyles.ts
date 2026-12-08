/**
 * Marker icon styles (Trader / Translocator / Terminus).
 *
 * Houses pure canvas draw helpers for the three special marker kinds so
 * the rendering code in `MapViewer` stays focused on layout/projection.
 *
 * The chosen variants (locked in after a dev-only A/B panel — see git
 * history for `MarkerStyleDevPanel`) are:
 *   - Trader        → `"gear-stack"`  (rusty gears == VS in-game currency)
 *   - Translocator  → `"spiral"`      (portal-like inward swirl)
 *   - Terminus      → `"tombstone"`   (gravestone silhouette)
 *
 * Additional variants are kept in the switch statements so they can be
 * compared again later without re-implementing them.
 */

// ---------------------------------------------------------------------------
// Style variants
// ---------------------------------------------------------------------------

export type TraderStyle =
    | "dot"
    | "coin"
    | "bag"
    | "gear"
    | "gear-stack"
    | "rusty-gear";
export type TLStyle =
    | "portal"
    | "diamond"
    | "hex"
    | "spiral"
    | "dual-spiral"
    | "vortex";
export type TerminusStyle =
    | "skull"
    | "down-arrow"
    | "spiral"
    | "tombstone"
    | "cross"
    | "rift";
export type RapidsStyle =
    | "droplet"
    | "wave"
    | "ripple"
    | "swirl"
    | "chevrons";

/**
 * Shared shape palette for the plain point markers (Landmarks + Misc
 * waypoints). Both kinds pick from the same shapes but keep independent
 * selections + default colours so they're visually distinct.
 */
export type PointMarkerStyle =
    | "dot"
    | "ring"
    | "diamond"
    | "square"
    | "triangle"
    | "star";
export type LandmarkStyle = PointMarkerStyle;
export type MiscStyle = PointMarkerStyle;

/** Default selections used for new users (and as fallbacks). */
export const DEFAULT_TRADER_STYLE: TraderStyle = "gear-stack";
export const DEFAULT_TL_STYLE: TLStyle = "spiral";
export const DEFAULT_TERMINUS_STYLE: TerminusStyle = "tombstone";
export const DEFAULT_RAPIDS_STYLE: RapidsStyle = "droplet";
export const DEFAULT_LANDMARK_STYLE: LandmarkStyle = "diamond";
export const DEFAULT_MISC_STYLE: MiscStyle = "diamond";

/** Default marker fill colours (kept distinct so the two layers read apart). */
export const DEFAULT_LANDMARK_COLOR = "rgba(34, 211, 238, 0.92)"; // cyan (legacy)
export const DEFAULT_MISC_COLOR = "rgba(251, 191, 36, 0.95)"; // amber

/** Option lists for the Account-tab picker UI. */
export const TRADER_STYLE_OPTIONS: ReadonlyArray<{
    id: TraderStyle;
    label: string;
    hint: string;
}> = [
        { id: "gear-stack", label: "Gear Stack", hint: "Two overlapping rusty gears (default)." },
        { id: "rusty-gear", label: "Rusty Gear", hint: "Single gear with rust-tinted hub." },
        { id: "gear", label: "Gear", hint: "Plain single gear." },
        { id: "coin", label: "Coin", hint: "Currency disc with a +." },
        { id: "bag", label: "Bag", hint: "Coin-sack silhouette." },
        { id: "dot", label: "Dot", hint: "Simple colored disc." },
    ];

export const TL_STYLE_OPTIONS: ReadonlyArray<{
    id: TLStyle;
    label: string;
    hint: string;
}> = [
        { id: "spiral", label: "Spiral", hint: "Single inward spiral (default)." },
        { id: "dual-spiral", label: "Dual Spiral", hint: "Two interlocking spirals." },
        { id: "vortex", label: "Vortex", hint: "Concentric swirl arcs." },
        { id: "portal", label: "Portal", hint: "Ringed dot endpoint (legacy)." },
        { id: "diamond", label: "Diamond", hint: "Diamond frame with double-arrow." },
        { id: "hex", label: "Hex", hint: "Hexagon frame with chevrons." },
    ];

export const TERMINUS_STYLE_OPTIONS: ReadonlyArray<{
    id: TerminusStyle;
    label: string;
    hint: string;
}> = [
        { id: "tombstone", label: "Tombstone", hint: "Gravestone with a cross (default)." },
        { id: "cross", label: "Cross", hint: "Grave-cross on a red disc." },
        { id: "skull", label: "Skull", hint: "Hex frame with tiny skull." },
        { id: "down-arrow", label: "Down-Arrow", hint: "Hex frame with single ↓ arrow." },
        { id: "spiral", label: "Spiral", hint: "Red disc with inward spiral." },
        { id: "rift", label: "Rift", hint: "Vertical jagged crack." },
    ];

export const RAPIDS_STYLE_OPTIONS: ReadonlyArray<{
    id: RapidsStyle;
    label: string;
    hint: string;
}> = [
        { id: "droplet", label: "Droplet", hint: "Water-drop teardrop (default)." },
        { id: "wave", label: "Wave", hint: "Disc with a white wave crest." },
        { id: "ripple", label: "Ripple", hint: "Concentric water ripples." },
        { id: "swirl", label: "Swirl", hint: "Whirlpool spiral." },
        { id: "chevrons", label: "Chevrons", hint: "Downstream flow chevrons." },
    ];

/** Shape options shared by the Landmark + Misc point-marker pickers. */
export const POINT_STYLE_OPTIONS: ReadonlyArray<{
    id: PointMarkerStyle;
    label: string;
    hint: string;
}> = [
        { id: "dot", label: "Dot", hint: "Colored disc with a light core (default)." },
        { id: "ring", label: "Ring", hint: "Hollow ring." },
        { id: "diamond", label: "Diamond", hint: "Rotated square." },
        { id: "square", label: "Square", hint: "Filled square." },
        { id: "triangle", label: "Triangle", hint: "Upward triangle." },
        { id: "star", label: "Star", hint: "Five-point star." },
    ];
export const LANDMARK_STYLE_OPTIONS = POINT_STYLE_OPTIONS;
export const MISC_STYLE_OPTIONS = POINT_STYLE_OPTIONS;

/** Narrowing helpers for persisted/untrusted input. */
export function isTraderStyle(v: unknown): v is TraderStyle {
    return TRADER_STYLE_OPTIONS.some((o) => o.id === v);
}
export function isTLStyle(v: unknown): v is TLStyle {
    return TL_STYLE_OPTIONS.some((o) => o.id === v);
}
export function isTerminusStyle(v: unknown): v is TerminusStyle {
    return TERMINUS_STYLE_OPTIONS.some((o) => o.id === v);
}
export function isRapidsStyle(v: unknown): v is RapidsStyle {
    return RAPIDS_STYLE_OPTIONS.some((o) => o.id === v);
}
export function isPointMarkerStyle(v: unknown): v is PointMarkerStyle {
    return POINT_STYLE_OPTIONS.some((o) => o.id === v);
}
export const isLandmarkStyle = isPointMarkerStyle;
export const isMiscStyle = isPointMarkerStyle;

// ---------------------------------------------------------------------------
// Canvas draw helpers
// ---------------------------------------------------------------------------
//
// All helpers draw in image-space pixels and divide visible sizes by `zoom`
// (when zoom is provided) so the icon stays roughly the same size on screen.
// For the dev-panel swatches we pass `zoom = 1` and a fixed `baseSize`.
// ---------------------------------------------------------------------------

const OUTLINE = "rgba(15, 23, 42, 0.9)";

/** Muted red used for the "no trader" (empty claim) prohibited glyph. */
const EMPTY_CLAIM_GLYPH = "#dc2626";

/** Size policy shared with MapViewer's existing trader/TL dots. */
function tlSize(zoom: number) {
    const outer = Math.max(2.1, 3.6 / Math.max(zoom, 0.1));
    return { outer, inner: Math.max(1, outer * 0.48) };
}

function traderSize(zoom: number) {
    const outer = Math.max(4.0, 6.5 / Math.max(zoom, 0.1));
    const stroke = Math.max(0.6, 1.1 / Math.max(zoom, 0.1));
    return { outer, stroke };
}

function terminusSize(zoom: number) {
    const outer = Math.max(3.0, 5.0 / Math.max(zoom, 0.1));
    const stroke = Math.max(0.4, 0.8 / Math.max(zoom, 0.1));
    return { outer, stroke };
}

function pointSize(zoom: number) {
    const outer = Math.max(2.1, 3.6 / Math.max(zoom, 0.1));
    return {
        outer,
        inner: Math.max(1, outer * 0.48),
        stroke: Math.max(0.4, 0.7 / Math.max(zoom, 0.1)),
    };
}

// ---- Point markers (Landmarks / Misc) ----------------------------------

/**
 * Draw a plain point marker (used for Landmark + Misc waypoints) in the
 * chosen shape + colour. The "dot" variant preserves the legacy cyan-disc
 * look (colored disc with a light core); the rest are outlined glyphs.
 */
export function drawPointMarker(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    zoom: number,
    style: PointMarkerStyle,
    color: string,
) {
    const { outer, inner, stroke } = pointSize(zoom);
    ctx.lineJoin = "round";
    switch (style) {
        case "dot": {
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(x, y, outer, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = "rgba(236, 254, 255, 0.98)";
            ctx.beginPath();
            ctx.arc(x, y, inner, 0, Math.PI * 2);
            ctx.fill();
            break;
        }
        case "ring": {
            ctx.strokeStyle = color;
            ctx.lineWidth = Math.max(0.8, outer * 0.5);
            ctx.beginPath();
            ctx.arc(x, y, outer, 0, Math.PI * 2);
            ctx.stroke();
            break;
        }
        case "diamond": {
            const r = outer * 1.2;
            ctx.beginPath();
            ctx.moveTo(x, y - r);
            ctx.lineTo(x + r, y);
            ctx.lineTo(x, y + r);
            ctx.lineTo(x - r, y);
            ctx.closePath();
            ctx.fillStyle = color;
            ctx.fill();
            ctx.strokeStyle = OUTLINE;
            ctx.lineWidth = stroke;
            ctx.stroke();
            break;
        }
        case "square": {
            const r = outer;
            ctx.beginPath();
            ctx.rect(x - r, y - r, r * 2, r * 2);
            ctx.fillStyle = color;
            ctx.fill();
            ctx.strokeStyle = OUTLINE;
            ctx.lineWidth = stroke;
            ctx.stroke();
            break;
        }
        case "triangle": {
            const r = outer * 1.3;
            ctx.beginPath();
            ctx.moveTo(x, y - r);
            ctx.lineTo(x + r * 0.9, y + r * 0.72);
            ctx.lineTo(x - r * 0.9, y + r * 0.72);
            ctx.closePath();
            ctx.fillStyle = color;
            ctx.fill();
            ctx.strokeStyle = OUTLINE;
            ctx.lineWidth = stroke;
            ctx.stroke();
            break;
        }
        case "star": {
            const outerR = outer * 1.5;
            const innerR = outerR * 0.45;
            ctx.beginPath();
            for (let i = 0; i < 10; i++) {
                const rr = i % 2 === 0 ? outerR : innerR;
                const a = -Math.PI / 2 + (i * Math.PI) / 5;
                const px = x + Math.cos(a) * rr;
                const py = y + Math.sin(a) * rr;
                if (i === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
            }
            ctx.closePath();
            ctx.fillStyle = color;
            ctx.fill();
            ctx.strokeStyle = OUTLINE;
            ctx.lineWidth = stroke;
            ctx.stroke();
            break;
        }
    }
}

// ---- Trader -------------------------------------------------------------

export function drawTraderMarker(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    zoom: number,
    style: TraderStyle,
    color: string,
) {
    const { outer, stroke } = traderSize(zoom);
    ctx.lineWidth = stroke;
    ctx.strokeStyle = OUTLINE;
    ctx.fillStyle = color;

    if (style === "dot") {
        ctx.beginPath();
        ctx.arc(x, y, outer, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        return;
    }

    if (style === "coin") {
        // Outer disc
        ctx.beginPath();
        ctx.arc(x, y, outer, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        // Inner ring (lighter rim)
        ctx.beginPath();
        ctx.arc(x, y, outer * 0.62, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(255,255,255,0.55)";
        ctx.lineWidth = Math.max(0.3, stroke * 0.8);
        ctx.stroke();
        // Currency cross (small +)
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = Math.max(0.4, stroke * 1.1);
        const arm = outer * 0.45;
        ctx.beginPath();
        ctx.moveTo(x - arm, y);
        ctx.lineTo(x + arm, y);
        ctx.moveTo(x, y - arm);
        ctx.lineTo(x, y + arm);
        ctx.stroke();
        return;
    }

    if (style === "bag") {
        // Sack: rounded body + cinched neck triangle on top.
        const w = outer * 1.6;
        const h = outer * 1.7;
        const left = x - w / 2;
        const top = y - h * 0.35;
        const bodyTop = y - h * 0.15;
        const r = outer * 0.55;
        ctx.beginPath();
        // Cinched neck
        ctx.moveTo(x - outer * 0.45, top);
        ctx.lineTo(x + outer * 0.45, top);
        ctx.lineTo(x + outer * 0.7, bodyTop);
        // Right side
        ctx.lineTo(left + w, y + h * 0.5 - r);
        ctx.quadraticCurveTo(left + w, y + h * 0.5, left + w - r, y + h * 0.5);
        // Bottom
        ctx.lineTo(left + r, y + h * 0.5);
        ctx.quadraticCurveTo(left, y + h * 0.5, left, y + h * 0.5 - r);
        // Left side back up
        ctx.lineTo(x - outer * 0.7, bodyTop);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        // Currency mark on the bag
        ctx.fillStyle = OUTLINE;
        ctx.font = `bold ${outer * 1.1}px system-ui, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("$", x, y + outer * 0.18);
        return;
    }

    if (style === "gear") {
        drawGear(ctx, x, y, outer, stroke, color, OUTLINE, /*hubTone*/ "rust");
        return;
    }

    if (style === "gear-stack") {
        // Back gear: smaller, offset up-right, slightly darker tone.
        const back = outer * 0.78;
        drawGear(
            ctx,
            x + outer * 0.55,
            y - outer * 0.55,
            back,
            stroke,
            shadeColor(color, -0.18),
            OUTLINE,
            "rust",
        );
        // Front gear: full size at center.
        drawGear(ctx, x, y, outer, stroke, color, OUTLINE, "rust");
        return;
    }

    if (style === "rusty-gear") {
        // Same gear silhouette but with a clearly rust-tinted hub for the
        // "rusty gear" reading. Outer teeth keep the trader's color.
        drawGear(ctx, x, y, outer, stroke, color, OUTLINE, "heavy-rust");
        return;
    }
}

// ---- Trader claim -------------------------------------------------------

/** Size policy for the trader-claim dots. Drawn at a constant on-screen size
 *  (callers pass zoom = 1) so the dots stay clearly visible at every zoom
 *  level instead of shrinking as you zoom out. */
function claimSize(zoom: number) {
    const outer = Math.max(4.0, 5.0 / Math.max(zoom, 0.1));
    const stroke = Math.max(0.8, 1.0 / Math.max(zoom, 0.1));
    return { outer, stroke };
}

/**
 * Draw a trader-claim dot: a plain outlined disc. `color` is the neutral
 * unclassified tone until a trader type has been assigned, at which point the
 * caller passes the type colour. `highlight` thickens the outline for hover.
 */
export function drawClaimDot(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    zoom: number,
    color: string,
    highlight = false,
) {
    const { outer, stroke } = claimSize(zoom);
    ctx.beginPath();
    ctx.arc(x, y, outer, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = highlight ? stroke * 2.5 : stroke;
    ctx.strokeStyle = highlight ? "rgba(255,255,255,0.95)" : OUTLINE;
    ctx.stroke();
}

/**
 * Draw a "no trader" marker for a claim known to be empty: a small hollow ring
 * with a diagonal slash (the universal "prohibited" glyph). Deliberately
 * unfilled and slightly smaller than {@link drawClaimDot} so it reads as
 * "nothing here" and stays subtle instead of competing with real trader dots.
 */
export function drawEmptyClaimMarker(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    zoom: number,
    highlight = false,
) {
    const { outer, stroke } = claimSize(zoom);
    const r = outer * 0.82;
    const lw = Math.max(0.9, stroke * 1.3);
    // Faint dark halo so the glyph stays legible over bright terrain tiles.
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.lineWidth = lw + (highlight ? 2.5 : 1.6);
    ctx.strokeStyle = "rgba(15,23,42,0.55)";
    ctx.stroke();
    // Ring + slash in a muted red so it doesn't jump out.
    const glyph = highlight ? "rgba(255,255,255,0.95)" : EMPTY_CLAIM_GLYPH;
    ctx.strokeStyle = glyph;
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    const d = r * Math.SQRT1_2; // 45° slash inscribed in the ring
    ctx.beginPath();
    ctx.moveTo(x - d, y - d);
    ctx.lineTo(x + d, y + d);
    ctx.stroke();
}


/**
 * Draws an 8-tooth gear silhouette centered at (x, y) with outer radius `r`.
 * The teeth are trapezoidal so the shape still reads as a gear at tiny sizes.
 * `hubTone` controls the inner-hub coloring:
 *  - "rust": muted rust ring + dark center hole
 *  - "heavy-rust": deeper rust ring (used by the "rusty-gear" variant)
 */
function drawGear(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    r: number,
    stroke: number,
    fill: string,
    outline: string,
    hubTone: "rust" | "heavy-rust",
) {
    const teeth = 8;
    const innerR = r * 0.78; // root circle (between teeth)
    const toothHalfWidth = (Math.PI / teeth) * 0.42; // angular half-width of each tooth

    ctx.fillStyle = fill;
    ctx.strokeStyle = outline;
    ctx.lineWidth = stroke;
    ctx.beginPath();
    for (let i = 0; i < teeth; i++) {
        const center = (i / teeth) * Math.PI * 2 - Math.PI / 2;
        // Tooth: out-left, out-right; then root-right, then next root-left.
        const a1 = center - toothHalfWidth;
        const a2 = center + toothHalfWidth;
        const a3 = center + Math.PI / teeth - toothHalfWidth * 0.6;
        if (i === 0) ctx.moveTo(x + Math.cos(a1) * r, y + Math.sin(a1) * r);
        else ctx.lineTo(x + Math.cos(a1) * r, y + Math.sin(a1) * r);
        ctx.lineTo(x + Math.cos(a2) * r, y + Math.sin(a2) * r);
        ctx.lineTo(x + Math.cos(a2) * innerR, y + Math.sin(a2) * innerR);
        ctx.lineTo(x + Math.cos(a3) * innerR, y + Math.sin(a3) * innerR);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Inner hub ring — rust tint for the "rusty gear" feel.
    const hubR = r * 0.42;
    ctx.fillStyle =
        hubTone === "heavy-rust" ? "rgba(120, 53, 28, 0.95)" : "rgba(146, 78, 46, 0.85)";
    ctx.beginPath();
    ctx.arc(x, y, hubR, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = Math.max(0.3, stroke * 0.8);
    ctx.strokeStyle = outline;
    ctx.stroke();

    // Center axle hole.
    ctx.fillStyle = outline;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0.6, r * 0.15), 0, Math.PI * 2);
    ctx.fill();
}

/**
 * Returns the same color shaded by `amount` (-1 darkens to black, +1 lightens
 * to white). Accepts `#rgb`, `#rrggbb`, or `rgb()/rgba()` strings. Anything
 * unrecognized falls back to the input.
 */
function shadeColor(color: string, amount: number): string {
    const clamp = (v: number) => Math.max(0, Math.min(255, v));
    const mix = (c: number) =>
        amount >= 0 ? clamp(c + (255 - c) * amount) : clamp(c + c * amount);

    // #rgb / #rrggbb
    if (color.startsWith("#")) {
        let hex = color.slice(1);
        if (hex.length === 3) hex = hex.split("").map((c) => c + c).join("");
        if (hex.length !== 6) return color;
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        return `rgb(${Math.round(mix(r))}, ${Math.round(mix(g))}, ${Math.round(mix(b))})`;
    }

    // rgb() / rgba()
    const m = color.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+))?\)/i);
    if (m) {
        const r = Number(m[1]);
        const g = Number(m[2]);
        const b = Number(m[3]);
        const a = m[4] !== undefined ? Number(m[4]) : 1;
        return `rgba(${Math.round(mix(r))}, ${Math.round(mix(g))}, ${Math.round(mix(b))}, ${a})`;
    }

    return color;
}

// ---- Translocator endpoint ---------------------------------------------

const PORTAL_INNER = "rgba(221, 214, 254, 0.98)";

export function drawTLEndpoint(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    zoom: number,
    style: TLStyle,
    outerColor: string,
) {
    const { outer, inner } = tlSize(zoom);
    const stroke = Math.max(0.4, 0.8 / Math.max(zoom, 0.1));

    if (style === "portal") {
        ctx.fillStyle = outerColor;
        ctx.beginPath();
        ctx.arc(x, y, outer, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = PORTAL_INNER;
        ctx.beginPath();
        ctx.arc(x, y, inner, 0, Math.PI * 2);
        ctx.fill();
        return;
    }

    if (style === "diamond") {
        const r = outer * 1.25;
        ctx.fillStyle = outerColor;
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = stroke;
        ctx.beginPath();
        ctx.moveTo(x, y - r);
        ctx.lineTo(x + r, y);
        ctx.lineTo(x, y + r);
        ctx.lineTo(x - r, y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        // Double-arrow horizontal
        ctx.strokeStyle = PORTAL_INNER;
        ctx.lineWidth = Math.max(0.5, stroke * 1.4);
        const a = r * 0.55;
        ctx.beginPath();
        ctx.moveTo(x - a, y);
        ctx.lineTo(x + a, y);
        // Left head
        ctx.moveTo(x - a + a * 0.4, y - a * 0.35);
        ctx.lineTo(x - a, y);
        ctx.lineTo(x - a + a * 0.4, y + a * 0.35);
        // Right head
        ctx.moveTo(x + a - a * 0.4, y - a * 0.35);
        ctx.lineTo(x + a, y);
        ctx.lineTo(x + a - a * 0.4, y + a * 0.35);
        ctx.stroke();
        return;
    }

    if (style === "hex") {
        const r = outer * 1.3;
        ctx.fillStyle = outerColor;
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = stroke;
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
            const a = (Math.PI / 3) * i - Math.PI / 2;
            const px = x + Math.cos(a) * r;
            const py = y + Math.sin(a) * r;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        // Double chevron (two stacked ^ symbols rotated to be horizontal)
        ctx.strokeStyle = PORTAL_INNER;
        ctx.lineWidth = Math.max(0.5, stroke * 1.4);
        const c = r * 0.45;
        ctx.beginPath();
        ctx.moveTo(x - c, y - c * 0.4);
        ctx.lineTo(x, y);
        ctx.lineTo(x - c, y + c * 0.4);
        ctx.moveTo(x, y - c * 0.4);
        ctx.lineTo(x + c, y);
        ctx.lineTo(x, y + c * 0.4);
        ctx.stroke();
        return;
    }

    if (style === "spiral") {
        // Filled disc backdrop + inward spiral. Single-spiral reads "portal"
        // without committing to the death/red palette Terminus uses.
        const r = outer * 1.25;
        ctx.fillStyle = outerColor;
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = stroke;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        drawSpiralPath(ctx, x, y, r * 0.78, 1.6, PORTAL_INNER, Math.max(0.5, stroke * 1.3));
        return;
    }

    if (style === "dual-spiral") {
        // Two interlocking spirals side-by-side inside one disc — visually
        // reinforces the "paired endpoints" semantic of a translocator.
        const r = outer * 1.35;
        ctx.fillStyle = outerColor;
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = stroke;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        const off = r * 0.42;
        const sr = r * 0.45;
        const sw = Math.max(0.45, stroke * 1.2);
        drawSpiralPath(ctx, x - off, y, sr, 1.2, PORTAL_INNER, sw);
        // Second spiral wound the opposite direction (negative turns).
        drawSpiralPath(ctx, x + off, y, sr, -1.2, PORTAL_INNER, sw);
        return;
    }

    if (style === "vortex") {
        // Concentric swirl arcs (3 nested 270° arcs at decreasing radii, each
        // rotated 90° from the last). Reads as a rotating portal.
        const r = outer * 1.3;
        ctx.fillStyle = outerColor;
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = stroke;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.strokeStyle = PORTAL_INNER;
        ctx.lineCap = "round";
        const arcs = 3;
        for (let i = 0; i < arcs; i++) {
            const ar = r * (0.75 - i * 0.22);
            if (ar <= 0) break;
            const start = (-Math.PI / 2) + i * (Math.PI / 2);
            const end = start + Math.PI * 1.5;
            ctx.lineWidth = Math.max(0.4, stroke * (1.4 - i * 0.25));
            ctx.beginPath();
            ctx.arc(x, y, ar, start, end);
            ctx.stroke();
        }
        return;
    }
}

/**
 * Draws an Archimedean spiral centered at (x, y) winding inward from radius
 * `rMax` over `turns` rotations. Negative `turns` reverses the winding
 * direction (useful for the dual-spiral variant).
 */
function drawSpiralPath(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    rMax: number,
    turns: number,
    color: string,
    lineWidth: number,
) {
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = "round";
    ctx.beginPath();
    const steps = 48;
    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const angle = t * turns * Math.PI * 2;
        const r = rMax * (1 - t);
        const px = x + Math.cos(angle) * r;
        const py = y + Math.sin(angle) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
    }
    ctx.stroke();
}

// ---- Terminus ----------------------------------------------------------

const TERMINUS_FILL = "rgba(194, 69, 58, 0.95)";
const TERMINUS_INNER = "rgba(254, 226, 226, 0.98)";

function tracePathHex(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i - Math.PI / 2;
        const px = x + Math.cos(a) * r;
        const py = y + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
    }
    ctx.closePath();
}

export function drawTerminusMarker(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    zoom: number,
    style: TerminusStyle,
) {
    const { outer, stroke } = terminusSize(zoom);

    if (style === "skull") {
        tracePathHex(ctx, x, y, outer);
        ctx.fillStyle = TERMINUS_FILL;
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = stroke;
        ctx.fill();
        ctx.stroke();
        // Tiny skull: round head + two eye dots + jaw line
        ctx.fillStyle = TERMINUS_INNER;
        ctx.beginPath();
        ctx.arc(x, y - outer * 0.1, outer * 0.45, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = OUTLINE;
        const eye = outer * 0.1;
        ctx.beginPath();
        ctx.arc(x - outer * 0.18, y - outer * 0.12, eye, 0, Math.PI * 2);
        ctx.arc(x + outer * 0.18, y - outer * 0.12, eye, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = Math.max(0.3, stroke * 0.9);
        ctx.beginPath();
        ctx.moveTo(x - outer * 0.18, y + outer * 0.15);
        ctx.lineTo(x + outer * 0.18, y + outer * 0.15);
        ctx.stroke();
        return;
    }

    if (style === "down-arrow") {
        tracePathHex(ctx, x, y, outer);
        ctx.fillStyle = TERMINUS_FILL;
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = stroke;
        ctx.fill();
        ctx.stroke();
        // Single downward arrow (one-way semantics).
        ctx.strokeStyle = TERMINUS_INNER;
        ctx.lineWidth = Math.max(0.5, stroke * 1.6);
        const a = outer * 0.55;
        ctx.beginPath();
        ctx.moveTo(x, y - a);
        ctx.lineTo(x, y + a);
        ctx.moveTo(x - a * 0.5, y + a * 0.45);
        ctx.lineTo(x, y + a);
        ctx.lineTo(x + a * 0.5, y + a * 0.45);
        ctx.stroke();
        return;
    }

    if (style === "spiral") {
        // Filled ring backdrop.
        ctx.fillStyle = TERMINUS_FILL;
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = stroke;
        ctx.beginPath();
        ctx.arc(x, y, outer, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        // Inward spiral (Archimedean) — ~1.5 turns.
        ctx.strokeStyle = TERMINUS_INNER;
        ctx.lineWidth = Math.max(0.5, stroke * 1.4);
        ctx.beginPath();
        const turns = 1.6;
        const steps = 48;
        const rMax = outer * 0.7;
        for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const angle = t * turns * Math.PI * 2;
            const r = rMax * (1 - t);
            const px = x + Math.cos(angle) * r;
            const py = y + Math.sin(angle) * r;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.stroke();
        return;
    }

    if (style === "tombstone") {
        // Rounded-top gravestone silhouette with a small cross etched in.
        const w = outer * 1.5;
        const h = outer * 1.8;
        const left = x - w / 2;
        const top = y - h * 0.5;
        const radius = w / 2;
        ctx.fillStyle = TERMINUS_FILL;
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = stroke;
        ctx.beginPath();
        ctx.moveTo(left, y + h * 0.5);
        ctx.lineTo(left, top + radius);
        ctx.arc(x, top + radius, radius, Math.PI, 0, false);
        ctx.lineTo(left + w, y + h * 0.5);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        // Cross etched on the stone.
        ctx.strokeStyle = TERMINUS_INNER;
        ctx.lineWidth = Math.max(0.5, stroke * 1.4);
        const armV = h * 0.35;
        const armH = w * 0.28;
        ctx.beginPath();
        ctx.moveTo(x, y - armV * 0.4);
        ctx.lineTo(x, y + armV * 0.6);
        ctx.moveTo(x - armH, y);
        ctx.lineTo(x + armH, y);
        ctx.stroke();
        return;
    }

    if (style === "cross") {
        // Filled disc + bold gothic cross on top. Reads at very small sizes.
        ctx.fillStyle = TERMINUS_FILL;
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = stroke;
        ctx.beginPath();
        ctx.arc(x, y, outer, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        const armV = outer * 0.75;
        const armH = outer * 0.55;
        const thick = outer * 0.22;
        ctx.fillStyle = TERMINUS_INNER;
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = Math.max(0.3, stroke * 0.8);
        // Vertical bar
        ctx.beginPath();
        ctx.rect(x - thick / 2, y - armV, thick, armV * 1.7);
        ctx.fill();
        ctx.stroke();
        // Horizontal bar (above center for traditional grave-cross look)
        ctx.beginPath();
        ctx.rect(x - armH, y - armV * 0.35, armH * 2, thick);
        ctx.fill();
        ctx.stroke();
        return;
    }

    if (style === "rift") {
        // Vertical "tear in the world" — jagged dark crack on a red badge.
        // Conveys the death-rift / return-portal idea without skull imagery.
        ctx.fillStyle = TERMINUS_FILL;
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = stroke;
        ctx.beginPath();
        ctx.arc(x, y, outer, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        // Jagged crack: alternating offsets down a vertical axis.
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = Math.max(0.6, stroke * 1.8);
        ctx.lineJoin = "miter";
        const h = outer * 0.85;
        const jag = outer * 0.18;
        ctx.beginPath();
        ctx.moveTo(x, y - h);
        ctx.lineTo(x + jag, y - h * 0.5);
        ctx.lineTo(x - jag * 0.7, y - h * 0.1);
        ctx.lineTo(x + jag * 0.6, y + h * 0.3);
        ctx.lineTo(x - jag * 0.5, y + h * 0.65);
        ctx.lineTo(x, y + h);
        ctx.stroke();
        // Highlight strand to give it depth.
        ctx.strokeStyle = TERMINUS_INNER;
        ctx.lineWidth = Math.max(0.3, stroke * 0.8);
        ctx.beginPath();
        ctx.moveTo(x + jag * 0.15, y - h * 0.7);
        ctx.lineTo(x - jag * 0.2, y - h * 0.2);
        ctx.lineTo(x + jag * 0.25, y + h * 0.2);
        ctx.lineTo(x - jag * 0.1, y + h * 0.75);
        ctx.stroke();
        return;
    }
}

// ---- Rapids -------------------------------------------------------------

function rapidsSize(zoom: number) {
    const outer = Math.max(4.0, 6.2 / Math.max(zoom, 0.1));
    const stroke = Math.max(0.6, 1.1 / Math.max(zoom, 0.1));
    return { outer, stroke };
}

const RAPIDS_GLYPH = "rgba(255, 255, 255, 0.98)";

/**
 * Rapids (fast-water source) marker. `color` encodes the claimed state
 * (teal = unclaimed, orange = claimed — see useRapidsOverlay); when `claimed`
 * is true a halo ring is added so ownership reads at a glance regardless of
 * the chosen glyph. Predicted rapids with `likelihood < 1` are drawn faded,
 * and `confirmed` rapids (predicted AND seen in-game) get a small badge.
 */
export function drawRapidsMarker(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    zoom: number,
    style: RapidsStyle,
    color: string,
    claimed = false,
    likelihood = 1,
    confirmed = false,
) {
    const faded = likelihood < 1;
    if (faded) {
        ctx.save();
        ctx.globalAlpha *= 0.35 + 0.65 * Math.max(0, likelihood);
    }
    drawRapidsGlyph(ctx, x, y, zoom, style, color, claimed);
    if (faded) ctx.restore();
    if (confirmed) {
        const { outer, stroke } = rapidsSize(zoom);
        const r = Math.max(1.6, outer * 0.38);
        ctx.beginPath();
        ctx.arc(x + outer * 0.85, y - outer * 0.85, r, 0, Math.PI * 2);
        ctx.fillStyle = RAPIDS_GLYPH;
        ctx.fill();
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = stroke;
        ctx.stroke();
    }
}

/** Screen-px radius of a rapids cluster. Grows gently (log10) with the member
 *  count — 2 → ~8, 100 → 13, 1000 → 16 — and is capped so dense regions
 *  never balloon. */
export function rapidsClusterRadius(count: number): number {
    return Math.min(7 + 3 * Math.log10(Math.max(1, count)), 16);
}

function formatClusterCount(count: number): string {
    if (count >= 10_000) return `${Math.round(count / 1000)}k`;
    if (count >= 1000) return `${(count / 1000).toFixed(1).replace(/\.0$/, "")}k`;
    return String(count);
}

/**
 * Several neighbouring rapids collapsed into one disc with a count label.
 * Teal when any member is unclaimed, orange when all are claimed; a white
 * ring marks clusters containing at least one confirmed (seen in-game) rapid.
 */
export function drawRapidsCluster(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    zoom: number,
    count: number,
    color: string,
    confirmed = false,
) {
    const z = Math.max(zoom, 0.1);
    const r = rapidsClusterRadius(count) / z;
    const stroke = 1.2 / z;
    if (confirmed) {
        ctx.beginPath();
        ctx.arc(x, y, r + 2.2 / z, 0, Math.PI * 2);
        ctx.strokeStyle = RAPIDS_GLYPH;
        ctx.lineWidth = 1.6 / z;
        ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = OUTLINE;
    ctx.lineWidth = stroke;
    ctx.stroke();

    const label = formatClusterCount(count);
    const fontPx = (label.length >= 4 ? 8.5 : label.length === 3 ? 9.5 : 10.5) / z;
    ctx.font = `700 ${fontPx}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 2.4 / z;
    ctx.strokeStyle = "rgba(15, 23, 42, 0.75)";
    ctx.strokeText(label, x, y + 0.5 / z);
    ctx.fillStyle = RAPIDS_GLYPH;
    ctx.fillText(label, x, y + 0.5 / z);
}

const RAPIDS_REACH_FILL = "rgba(56, 189, 248, 0.10)"; // sky-400
const RAPIDS_REACH_STROKE = "rgba(56, 189, 248, 0.75)";
const RAPIDS_REACH_HOT_FILL = "rgba(56, 189, 248, 0.22)";
const RAPIDS_REACH_HOT_STROKE = "rgba(186, 230, 253, 1)"; // sky-200
/** Screen px around a rapid glyph / reach edge that count as hovering it. */
export const RAPIDS_REACH_CENTER_HIT_PX = 14;
export const RAPIDS_REACH_EDGE_HIT_PX = 6;

interface ReachPoint {
    x: number;
    y: number;
    kind?: string;
    reachRadius?: number;
    tooltip?: { x: number; z: number };
}

/** Stable hover id for a rapid (its world X/Z, kept in the tooltip) — survives re-projection on pan/zoom. */
export function rapidHoverKey(p: ReachPoint): string | null {
    return p.tooltip ? `${p.tooltip.x},${p.tooltip.z}` : null;
}

/** Outline of a reach diamond: |dx| + |dy| = r (water flows along X/Z only, see lib/rapids/reach.ts). */
function traceReachDiamond(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
    ctx.moveTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.lineTo(x, y - r);
    ctx.closePath();
}

/**
 * Hover key of the rapid whose glyph (within `centerTol`) or reach-diamond
 * edge (within `edgeTol`) is under (x, y). Glyph hits win over edge hits;
 * among edges the closest one wins. Only rapids with a reach area count.
 */
export function hitRapidReach(
    points: ReadonlyArray<ReachPoint>,
    x: number,
    y: number,
    centerTol: number,
    edgeTol: number,
): string | null {
    let bestCenter: ReachPoint | null = null;
    let bestCenterD = centerTol;
    let bestEdge: ReachPoint | null = null;
    let bestEdgeD = edgeTol;
    for (const p of points) {
        if (p.kind !== "Rapids" || !p.reachRadius || p.reachRadius <= 0) continue;
        const dx = x - p.x;
        const dy = y - p.y;
        const d = Math.hypot(dx, dy);
        if (d <= bestCenterD) {
            bestCenterD = d;
            bestCenter = p;
        }
        // Perpendicular distance to the nearest diamond side.
        const e = Math.abs(Math.abs(dx) + Math.abs(dy) - p.reachRadius) / Math.SQRT2;
        if (e <= bestEdgeD) {
            bestEdgeD = e;
            bestEdge = p;
        }
    }
    const hit = bestCenter ?? bestEdge;
    return hit ? rapidHoverKey(hit) : null;
}

/**
 * Reach diamonds for individual `"Rapids"` markers (`reachRadius` already in
 * the canvas's units). All diamonds go into one path so overlapping areas are
 * filled once (union) instead of stacking up. The `hotKey` rapid (see
 * {@link hitRapidReach}) gets a stronger outline plus a halo on its centre.
 */
export function drawRapidsReachAreas(
    ctx: CanvasRenderingContext2D,
    points: ReadonlyArray<ReachPoint>,
    zoom: number,
    hotKey: string | null = null,
) {
    const z = Math.max(zoom, 0.1);
    let any = false;
    let hot: ReachPoint | null = null;
    ctx.beginPath();
    for (const p of points) {
        if (p.kind !== "Rapids" || !p.reachRadius || p.reachRadius <= 0) continue;
        traceReachDiamond(ctx, p.x, p.y, p.reachRadius);
        any = true;
        if (hotKey && !hot && rapidHoverKey(p) === hotKey) hot = p;
    }
    if (!any) return;
    ctx.save();
    ctx.fillStyle = RAPIDS_REACH_FILL;
    ctx.fill("nonzero");
    ctx.setLineDash([5 / z, 4 / z]);
    ctx.lineWidth = 1.2 / z;
    ctx.strokeStyle = RAPIDS_REACH_STROKE;
    ctx.stroke();

    if (hot && hot.reachRadius) {
        ctx.setLineDash([]);
        ctx.beginPath();
        traceReachDiamond(ctx, hot.x, hot.y, hot.reachRadius);
        ctx.fillStyle = RAPIDS_REACH_HOT_FILL;
        ctx.fill();
        ctx.lineWidth = 3.2 / z;
        ctx.strokeStyle = OUTLINE;
        ctx.stroke();
        ctx.lineWidth = 1.8 / z;
        ctx.strokeStyle = RAPIDS_REACH_HOT_STROKE;
        ctx.stroke();

        // Centre halo, drawn under the rapid glyph.
        ctx.beginPath();
        ctx.arc(hot.x, hot.y, 11 / z, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(56, 189, 248, 0.45)";
        ctx.fill();
        ctx.lineWidth = 1.6 / z;
        ctx.strokeStyle = RAPIDS_REACH_HOT_STROKE;
        ctx.stroke();
    }
    ctx.restore();
}

function drawRapidsGlyph(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    zoom: number,
    style: RapidsStyle,
    color: string,
    claimed: boolean,
) {
    const { outer, stroke } = rapidsSize(zoom);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // Claimed halo: a ring drawn behind the glyph so it never obscures it.
    if (claimed) {
        ctx.beginPath();
        ctx.arc(x, y, outer * 1.45, 0, Math.PI * 2);
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = Math.max(1.2, stroke * 2.4);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x, y, outer * 1.45, 0, Math.PI * 2);
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(0.7, stroke * 1.3);
        ctx.stroke();
    }

    if (style === "droplet") {
        const r = outer;
        ctx.beginPath();
        ctx.moveTo(x, y - r * 1.35);
        ctx.bezierCurveTo(x + r * 1.15, y - r * 0.15, x + r * 0.9, y + r * 0.95, x, y + r * 0.95);
        ctx.bezierCurveTo(x - r * 0.9, y + r * 0.95, x - r * 1.15, y - r * 0.15, x, y - r * 1.35);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = stroke;
        ctx.stroke();
        // Highlight glint.
        ctx.beginPath();
        ctx.arc(x - r * 0.28, y + r * 0.25, r * 0.28, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(255,255,255,0.6)";
        ctx.fill();
        return;
    }

    // The remaining styles share a filled disc base coloured by claimed state.
    ctx.beginPath();
    ctx.arc(x, y, outer, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = OUTLINE;
    ctx.lineWidth = stroke;
    ctx.stroke();

    ctx.strokeStyle = RAPIDS_GLYPH;
    ctx.lineWidth = Math.max(0.8, stroke * 1.5);

    if (style === "wave") {
        const w = outer * 0.66;
        const h = outer * 0.3;
        for (const dy of [-h * 1.1, h * 1.1]) {
            ctx.beginPath();
            ctx.moveTo(x - w, y + dy);
            ctx.quadraticCurveTo(x - w / 2, y + dy - h, x, y + dy);
            ctx.quadraticCurveTo(x + w / 2, y + dy + h, x + w, y + dy);
            ctx.stroke();
        }
        return;
    }

    if (style === "ripple") {
        for (const rr of [outer * 0.32, outer * 0.62]) {
            ctx.beginPath();
            ctx.arc(x, y, rr, 0, Math.PI * 2);
            ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(x, y, Math.max(0.6, outer * 0.12), 0, Math.PI * 2);
        ctx.fillStyle = RAPIDS_GLYPH;
        ctx.fill();
        return;
    }

    if (style === "swirl") {
        ctx.beginPath();
        const turns = 2.2;
        const steps = 26;
        for (let i = 0; i <= steps; i++) {
            const tt = i / steps;
            const ang = tt * turns * Math.PI * 2;
            const rad = outer * 0.72 * (1 - tt);
            const px = x + Math.cos(ang) * rad;
            const py = y + Math.sin(ang) * rad;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.stroke();
        return;
    }

    // chevrons — two downstream (rightward) chevrons.
    const cw = outer * 0.5;
    const chh = outer * 0.55;
    for (const off of [-outer * 0.32, outer * 0.28]) {
        ctx.beginPath();
        ctx.moveTo(x + off - cw * 0.5, y - chh);
        ctx.lineTo(x + off + cw * 0.5, y);
        ctx.lineTo(x + off - cw * 0.5, y + chh);
        ctx.stroke();
    }
}
