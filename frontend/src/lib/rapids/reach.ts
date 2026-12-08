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
