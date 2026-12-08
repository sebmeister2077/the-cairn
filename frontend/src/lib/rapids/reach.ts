// How far water from a rapid source can be led before it drops to a target
// height: L = 6 + (Rh − Uh) × 5 blocks (community formula), where Rh is the
// rapid's source Y and Uh the Y the water has to arrive at. Water can't climb,
// so a target above the source is unreachable (0).

export const RAPID_REACH_BASE = 6;
export const RAPID_REACH_PER_Y = 5;
/** Lowest Y water can be led down to; the "max reach" uses it as the target. */
export const RAPID_REACH_FLOOR_Y = 1;

/** Horizontal reach (blocks) from a rapid at `rapidY` down to `targetY`; 0 = can't reach. */
export function rapidReach(rapidY: number, targetY: number): number {
    const drop = rapidY - targetY;
    return drop < 0 ? 0 : RAPID_REACH_BASE + drop * RAPID_REACH_PER_Y;
}

/**
 * How the horizontal distance from the rapid is measured: `"straight"` is the
 * straight line, `"path"` is the |ΔX| + |ΔZ| length of a block channel (water
 * can't flow diagonally) — the diamond the map's reach overlay and the site
 * search use.
 */
export type RapidDistanceMetric = "straight" | "path";

export function rapidDistance(dx: number, dz: number, metric: RapidDistanceMetric): number {
    return metric === "path" ? Math.abs(dx) + Math.abs(dz) : Math.hypot(dx, dz);
}

/**
 * Highest Y the water can still arrive at `distance` blocks from a rapid at
 * `rapidY` (inverse of {@link rapidReach}): a spot at or below this Y is reachable.
 */
export function rapidEndYAtDistance(rapidY: number, distance: number): number {
    const drop = Math.max(0, Math.ceil((distance - RAPID_REACH_BASE) / RAPID_REACH_PER_Y));
    return rapidY - drop;
}

/**
 * Whole-block offset of length ≤ `reach` from the rapid towards (`dirX`, `dirZ`)
 * (east = +X when the direction is zero), i.e. the farthest block the water
 * reaches in that direction.
 */
export function rapidReachOffset(
    reach: number,
    dirX: number,
    dirZ: number,
    metric: RapidDistanceMetric,
): { dx: number; dz: number } {
    if (dirX === 0 && dirZ === 0) dirX = 1;
    const len = rapidDistance(dirX, dirZ, metric);
    const fx = (dirX / len) * reach;
    const fz = (dirZ / len) * reach;
    if (metric === "path") {
        // Hand the rounding remainder to Z so |dx| + |dz| is exactly `reach`.
        const ax = Math.round(Math.abs(fx));
        return { dx: Math.sign(dirX) * ax, dz: Math.sign(dirZ || 1) * (Math.floor(reach) - ax) };
    }
    return { dx: Math.trunc(fx) || 0, dz: Math.trunc(fz) || 0 };
}
