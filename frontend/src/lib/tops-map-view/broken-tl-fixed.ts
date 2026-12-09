// Hides recorded broken translocators that have since been repaired. The
// broken-TL dataset is an accumulated session export, so a TL recorded as
// broken stays in it after someone repairs and links it. A repaired TL shows
// up as an endpoint of a working TL segment at the same block position (same
// X/Z space as the broken-TL `rel` coords, and the same absolute Y as the
// segment's `depth1`/`depth2`), so any broken TL colocated with a working
// endpoint is treated as fixed.

import type { WorldLineSegment, WorldPointMarker } from "@/components/tops-map-viewer/MapViewer";

/** Max horizontal / vertical offset (blocks) to still count as the same TL. */
const MATCH_TOLERANCE = 1;

// Integer block coords fit comfortably: |x|,|z| < 2^20 → key < 2^42.
const OFFSET = 1 << 20;
const packBlock = (x: number, z: number) => (Math.round(x) + OFFSET) * 2 ** 21 + (Math.round(z) + OFFSET);

export interface BrokenTLPoint extends WorldPointMarker {
    /** Absolute Y (in-game altitude), when known. */
    y?: number;
}

/**
 * Return only the broken TLs that don't coincide with a working TL endpoint.
 * Y is compared only when both sides know it (user-contributed TLs don't).
 */
export function filterFixedBrokenTLs<T extends BrokenTLPoint>(
    brokenTLs: ReadonlyArray<T>,
    workingSegments: ReadonlyArray<WorldLineSegment> | null | undefined,
): T[] {
    if (!workingSegments || workingSegments.length === 0) return brokenTLs.slice();

    const endpoints = new Map<number, Array<number | undefined>>();
    const add = (x: number, z: number, y: number | undefined) => {
        const key = packBlock(x, z);
        const ys = endpoints.get(key);
        if (ys) ys.push(y);
        else endpoints.set(key, [y]);
    };
    for (const seg of workingSegments) {
        add(seg.x1, seg.z1, seg.y1);
        add(seg.x2, seg.z2, seg.y2);
    }

    const isFixed = (b: T) => {
        for (let dx = -MATCH_TOLERANCE; dx <= MATCH_TOLERANCE; dx++) {
            for (let dz = -MATCH_TOLERANCE; dz <= MATCH_TOLERANCE; dz++) {
                const ys = endpoints.get(packBlock(b.x + dx, b.z + dz));
                if (!ys) continue;
                for (const y of ys) {
                    if (y == null || b.y == null || Math.abs(y - b.y) <= MATCH_TOLERANCE) return true;
                }
            }
        }
        return false;
    };

    return brokenTLs.filter((b) => !isFixed(b));
}
