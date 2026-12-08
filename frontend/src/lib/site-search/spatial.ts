// Spatial helpers for the site search: bucketed point / rectangle indexes,
// nearest-seed fields over the search grid, exact Euclidean distance
// transforms, separable min/max filters, summed-area tables and connected
// components. All allocation-light and typed-array based so they run fast
// inside the worker.

import { GRID_CELL, GRID_CELLS, GRID_N, GRID_ORIGIN } from "./types";

const BUCKET = 256;
/** Points/rects slightly outside the grid still influence edge cells. */
const PAD = 20000;
const IDX_MIN = GRID_ORIGIN - PAD;
const IDX_SPAN = GRID_N * GRID_CELL + 2 * PAD;
const NB = Math.ceil(IDX_SPAN / BUCKET);

function bucketCoord(v: number): number {
    const b = Math.floor((v - IDX_MIN) / BUCKET);
    return b < 0 ? 0 : b >= NB ? NB - 1 : b;
}

/** Lower bound on the distance from a query to any bucket in Chebyshev ring `r`. */
function ringLowerBound(r: number): number {
    return r <= 1 ? 0 : (r - 1) * BUCKET;
}

// ---------------------------------------------------------------------------
// Point index
// ---------------------------------------------------------------------------

/**
 * Static bucket grid over 2-D points (CSR layout). Points outside the padded
 * grid are clamped into edge buckets; projection onto the box is
 * non-expansive, so ring lower bounds stay valid and distances are exact.
 */
export class PointIndex {
    readonly xs: Float64Array;
    readonly zs: Float64Array;
    /** Original index of each stored point. */
    readonly ids: Int32Array;
    private readonly start: Int32Array;
    readonly size: number;

    constructor(coords: Float64Array, keep?: (i: number) => boolean) {
        const total = coords.length >> 1;
        const bucketOf = new Int32Array(total);
        const counts = new Int32Array(NB * NB + 1);
        let n = 0;
        for (let i = 0; i < total; i++) {
            if (keep && !keep(i)) {
                bucketOf[i] = -1;
                continue;
            }
            const b = bucketCoord(coords[i * 2 + 1]) * NB + bucketCoord(coords[i * 2]);
            bucketOf[i] = b;
            counts[b + 1]++;
            n++;
        }
        for (let b = 0; b < NB * NB; b++) counts[b + 1] += counts[b];
        this.start = counts.slice();
        const fill = counts;
        this.xs = new Float64Array(n);
        this.zs = new Float64Array(n);
        this.ids = new Int32Array(n);
        for (let i = 0; i < total; i++) {
            const b = bucketOf[i];
            if (b < 0) continue;
            const p = fill[b]++;
            this.xs[p] = coords[i * 2];
            this.zs[p] = coords[i * 2 + 1];
            this.ids[p] = i;
        }
        this.size = n;
    }

    /** Number of points within `r` of (x, z), stopping early at `cap`. */
    countWithin(x: number, z: number, r: number, cap = Infinity): number {
        const r2 = r * r;
        const bx0 = bucketCoord(x - r);
        const bx1 = bucketCoord(x + r);
        const bz0 = bucketCoord(z - r);
        const bz1 = bucketCoord(z + r);
        let count = 0;
        for (let bz = bz0; bz <= bz1; bz++) {
            const row = bz * NB;
            for (let bx = bx0; bx <= bx1; bx++) {
                const end = this.start[row + bx + 1];
                for (let p = this.start[row + bx]; p < end; p++) {
                    const dx = this.xs[p] - x;
                    const dz = this.zs[p] - z;
                    if (dx * dx + dz * dz <= r2 && ++count >= cap) return count;
                }
            }
        }
        return count;
    }

    /**
     * Number of points whose own reach (`radii[id]`, by original index)
     * covers (x, z), measured as |dx| + |dz| (a diamond — water flows along
     * X/Z only). `maxR` must be ≥ every radius; stops early at `cap`.
     */
    countCovering(x: number, z: number, radii: ArrayLike<number>, maxR: number, cap = Infinity): number {
        const bx0 = bucketCoord(x - maxR);
        const bx1 = bucketCoord(x + maxR);
        const bz0 = bucketCoord(z - maxR);
        const bz1 = bucketCoord(z + maxR);
        let count = 0;
        for (let bz = bz0; bz <= bz1; bz++) {
            const row = bz * NB;
            for (let bx = bx0; bx <= bx1; bx++) {
                const end = this.start[row + bx + 1];
                for (let p = this.start[row + bx]; p < end; p++) {
                    const r = radii[this.ids[p]];
                    if (Math.abs(this.xs[p] - x) + Math.abs(this.zs[p] - z) <= r && ++count >= cap) return count;
                }
            }
        }
        return count;
    }

    /** Distance to the nearest point, or `Infinity` when none lies within `maxR`. */
    nearest(x: number, z: number, maxR = Infinity): number {
        if (this.size === 0) return Infinity;
        const cx = bucketCoord(x);
        const cz = bucketCoord(z);
        let best2 = maxR === Infinity ? Infinity : maxR * maxR;
        let found = false;
        for (let r = 0; r < NB; r++) {
            const lb = ringLowerBound(r);
            if (lb * lb > best2) break;
            const x0 = cx - r;
            const x1 = cx + r;
            const z0 = cz - r;
            const z1 = cz + r;
            for (let bz = z0; bz <= z1; bz++) {
                if (bz < 0 || bz >= NB) continue;
                const edgeRow = bz === z0 || bz === z1;
                const step = edgeRow || r === 0 ? 1 : x1 - x0;
                for (let bx = x0; bx <= x1; bx += step) {
                    if (bx < 0 || bx >= NB) continue;
                    const b = bz * NB + bx;
                    const end = this.start[b + 1];
                    for (let p = this.start[b]; p < end; p++) {
                        const dx = this.xs[p] - x;
                        const dz = this.zs[p] - z;
                        const d2 = dx * dx + dz * dz;
                        if (d2 <= best2) {
                            best2 = d2;
                            found = true;
                        }
                    }
                }
            }
        }
        return found ? Math.sqrt(best2) : Infinity;
    }
}

// ---------------------------------------------------------------------------
// Rectangle index
// ---------------------------------------------------------------------------

export function rectDistance(
    x: number,
    z: number,
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
): number {
    const dx = x < minX ? minX - x : x > maxX ? x - maxX : 0;
    const dz = z < minZ ? minZ - z : z > maxZ ? z - maxZ : 0;
    return dx === 0 && dz === 0 ? 0 : Math.sqrt(dx * dx + dz * dz);
}

/** Axis-aligned rectangles registered in every bucket they overlap. */
export class RectIndex {
    readonly rects: Float64Array;
    private readonly start: Int32Array;
    private readonly ids: Int32Array;
    readonly size: number;

    /** `rects`: minX, minZ, maxX, maxZ per rectangle. */
    constructor(rects: Float64Array) {
        this.rects = rects;
        const n = rects.length >> 2;
        this.size = n;
        const counts = new Int32Array(NB * NB + 1);
        for (let i = 0; i < n; i++) {
            const bx0 = bucketCoord(rects[i * 4]);
            const bz0 = bucketCoord(rects[i * 4 + 1]);
            const bx1 = bucketCoord(rects[i * 4 + 2]);
            const bz1 = bucketCoord(rects[i * 4 + 3]);
            for (let bz = bz0; bz <= bz1; bz++) for (let bx = bx0; bx <= bx1; bx++) counts[bz * NB + bx + 1]++;
        }
        for (let b = 0; b < NB * NB; b++) counts[b + 1] += counts[b];
        this.start = counts.slice();
        this.ids = new Int32Array(counts[NB * NB]);
        for (let i = 0; i < n; i++) {
            const bx0 = bucketCoord(rects[i * 4]);
            const bz0 = bucketCoord(rects[i * 4 + 1]);
            const bx1 = bucketCoord(rects[i * 4 + 2]);
            const bz1 = bucketCoord(rects[i * 4 + 3]);
            for (let bz = bz0; bz <= bz1; bz++) {
                for (let bx = bx0; bx <= bx1; bx++) this.ids[counts[bz * NB + bx]++] = i;
            }
        }
    }

    contains(x: number, z: number): boolean {
        const b = bucketCoord(z) * NB + bucketCoord(x);
        const r = this.rects;
        const end = this.start[b + 1];
        for (let p = this.start[b]; p < end; p++) {
            const i = this.ids[p] * 4;
            if (x >= r[i] && x <= r[i + 2] && z >= r[i + 1] && z <= r[i + 3]) return true;
        }
        return false;
    }

    /** Distance to the nearest rectangle (0 inside), `Infinity` beyond `maxR`. */
    nearest(x: number, z: number, maxR = Infinity): number {
        if (this.size === 0) return Infinity;
        const cx = bucketCoord(x);
        const cz = bucketCoord(z);
        const r4 = this.rects;
        let best = maxR;
        let found = false;
        for (let r = 0; r < NB; r++) {
            if (ringLowerBound(r) > best) break;
            const x0 = cx - r;
            const x1 = cx + r;
            const z0 = cz - r;
            const z1 = cz + r;
            for (let bz = z0; bz <= z1; bz++) {
                if (bz < 0 || bz >= NB) continue;
                const edgeRow = bz === z0 || bz === z1;
                const step = edgeRow || r === 0 ? 1 : x1 - x0;
                for (let bx = x0; bx <= x1; bx += step) {
                    if (bx < 0 || bx >= NB) continue;
                    const b = bz * NB + bx;
                    const end = this.start[b + 1];
                    for (let p = this.start[b]; p < end; p++) {
                        const i = this.ids[p] * 4;
                        const d = rectDistance(x, z, r4[i], r4[i + 1], r4[i + 2], r4[i + 3]);
                        if (d <= best) {
                            best = d;
                            found = true;
                            if (d === 0) return 0;
                        }
                    }
                }
            }
        }
        return found ? best : Infinity;
    }
}

// ---------------------------------------------------------------------------
// Nearest-seed field over the search grid
// ---------------------------------------------------------------------------

/**
 * For every grid cell, the seed minimising `w + dist(p, seed) / speed`
 * (an additively weighted Voronoi), found by two-pass vector propagation.
 * Exact queries re-evaluate the seeds of the cell and its 8 neighbours at
 * the query point, which absorbs the propagation's small approximation.
 *
 * Point seeds: (x, z, w). Rect seeds: footprint distance with w = 0.
 */
export class SeedField {
    private readonly seed: Int32Array;
    private readonly val: Float32Array;
    private readonly kind: "point" | "rect";
    private readonly a: Float64Array;
    private readonly w: Float64Array | null;
    private readonly invSpeed: number;
    readonly seedCount: number;

    private constructor(kind: "point" | "rect", a: Float64Array, w: Float64Array | null, speed: number) {
        this.kind = kind;
        this.a = a;
        this.w = w;
        this.invSpeed = 1 / speed;
        this.seedCount = kind === "point" ? a.length >> 1 : a.length >> 2;
        this.seed = new Int32Array(GRID_CELLS).fill(-1);
        this.val = new Float32Array(GRID_CELLS).fill(Infinity);
    }

    /** `coords`: x/z pairs; `weights`: additive cost per seed (or null for 0). */
    static async fromPoints(
        coords: Float64Array,
        weights: Float64Array | null,
        speed = 1,
        tick?: () => Promise<void>,
    ): Promise<SeedField> {
        const f = new SeedField("point", coords, weights, speed);
        for (let s = 0; s < f.seedCount; s++) {
            const cell = cellOf(coords[s * 2], coords[s * 2 + 1]);
            if (cell >= 0) f.offer(cell, s);
        }
        await f.propagate(tick);
        return f;
    }

    /** `rects`: minX, minZ, maxX, maxZ per seed; every overlapped cell is seeded. */
    static async fromRects(rects: Float64Array, tick?: () => Promise<void>): Promise<SeedField> {
        const f = new SeedField("rect", rects, null, 1);
        for (let s = 0; s < f.seedCount; s++) {
            const i0 = clampCell(Math.floor((rects[s * 4] - GRID_ORIGIN) / GRID_CELL));
            const j0 = clampCell(Math.floor((rects[s * 4 + 1] - GRID_ORIGIN) / GRID_CELL));
            const i1 = clampCell(Math.floor((rects[s * 4 + 2] - GRID_ORIGIN) / GRID_CELL));
            const j1 = clampCell(Math.floor((rects[s * 4 + 3] - GRID_ORIGIN) / GRID_CELL));
            for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) f.offer(j * GRID_N + i, s);
        }
        await f.propagate(tick);
        return f;
    }

    /** Value of seed `s` at (x, z). */
    evalSeed(s: number, x: number, z: number): number {
        const a = this.a;
        if (this.kind === "point") {
            const dx = a[s * 2] - x;
            const dz = a[s * 2 + 1] - z;
            return (this.w ? this.w[s] : 0) + Math.sqrt(dx * dx + dz * dz) * this.invSpeed;
        }
        return rectDistance(x, z, a[s * 4], a[s * 4 + 1], a[s * 4 + 2], a[s * 4 + 3]);
    }

    private offer(cell: number, s: number): void {
        const v = this.evalSeed(s, cellCenterX(cell), cellCenterZ(cell));
        if (v < this.val[cell]) {
            this.val[cell] = v;
            this.seed[cell] = s;
        }
    }

    private relax(cell: number, from: number, cx: number, cz: number): void {
        const s = this.seed[from];
        if (s < 0 || s === this.seed[cell]) return;
        const v = this.evalSeed(s, cx, cz);
        if (v < this.val[cell]) {
            this.val[cell] = v;
            this.seed[cell] = s;
        }
    }

    private async propagate(tick?: () => Promise<void>): Promise<void> {
        if (this.seedCount === 0) return;
        const N = GRID_N;
        for (let iter = 0; iter < 2; iter++) {
            for (let j = 0; j < N; j++) {
                if (tick && (j & 63) === 63) await tick();
                const cz = GRID_ORIGIN + (j + 0.5) * GRID_CELL;
                for (let i = 0; i < N; i++) {
                    const c = j * N + i;
                    const cx = GRID_ORIGIN + (i + 0.5) * GRID_CELL;
                    if (i > 0) this.relax(c, c - 1, cx, cz);
                    if (j > 0) {
                        this.relax(c, c - N, cx, cz);
                        if (i > 0) this.relax(c, c - N - 1, cx, cz);
                        if (i < N - 1) this.relax(c, c - N + 1, cx, cz);
                    }
                }
            }
            for (let j = N - 1; j >= 0; j--) {
                if (tick && (j & 63) === 0) await tick();
                const cz = GRID_ORIGIN + (j + 0.5) * GRID_CELL;
                for (let i = N - 1; i >= 0; i--) {
                    const c = j * N + i;
                    const cx = GRID_ORIGIN + (i + 0.5) * GRID_CELL;
                    if (i < N - 1) this.relax(c, c + 1, cx, cz);
                    if (j < N - 1) {
                        this.relax(c, c + N, cx, cz);
                        if (i < N - 1) this.relax(c, c + N + 1, cx, cz);
                        if (i > 0) this.relax(c, c + N - 1, cx, cz);
                    }
                }
            }
        }
    }

    /** Value at the centre of `cell` (fast, approximate to the propagation). */
    cellValue(cell: number): number {
        return this.val[cell];
    }

    /** Value at (x, z) re-evaluating the 3×3 neighbourhood's seeds. */
    valueAt(x: number, z: number): number {
        const i = clampCell(Math.floor((x - GRID_ORIGIN) / GRID_CELL));
        const j = clampCell(Math.floor((z - GRID_ORIGIN) / GRID_CELL));
        let best = Infinity;
        let last = -2;
        for (let dj = -1; dj <= 1; dj++) {
            const jj = j + dj;
            if (jj < 0 || jj >= GRID_N) continue;
            for (let di = -1; di <= 1; di++) {
                const ii = i + di;
                if (ii < 0 || ii >= GRID_N) continue;
                const s = this.seed[jj * GRID_N + ii];
                if (s < 0 || s === last) continue;
                last = s;
                const v = this.evalSeed(s, x, z);
                if (v < best) best = v;
            }
        }
        return best;
    }
}

// ---------------------------------------------------------------------------
// Grid helpers
// ---------------------------------------------------------------------------

export function clampCell(i: number): number {
    return i < 0 ? 0 : i >= GRID_N ? GRID_N - 1 : i;
}

export function cellOf(x: number, z: number): number {
    const i = Math.floor((x - GRID_ORIGIN) / GRID_CELL);
    const j = Math.floor((z - GRID_ORIGIN) / GRID_CELL);
    if (i < 0 || j < 0 || i >= GRID_N || j >= GRID_N) return -1;
    return j * GRID_N + i;
}

export function cellCenterX(cell: number): number {
    return GRID_ORIGIN + ((cell % GRID_N) + 0.5) * GRID_CELL;
}

export function cellCenterZ(cell: number): number {
    return GRID_ORIGIN + (Math.floor(cell / GRID_N) + 0.5) * GRID_CELL;
}

// ---------------------------------------------------------------------------
// Exact Euclidean distance transform (Felzenszwalb & Huttenlocher)
// ---------------------------------------------------------------------------

/** Distance (in cells) from every cell to the nearest cell where `isSource` is set. */
export function distanceTransform(isSource: Uint8Array, n = GRID_N): Float32Array {
    const INF = 1e20;
    const f = new Float64Array(n * n);
    for (let i = 0; i < f.length; i++) f[i] = isSource[i] ? 0 : INF;
    const line = new Float64Array(n);
    const out = new Float64Array(n);
    const v = new Int32Array(n);
    const zb = new Float64Array(n + 1);
    const pass = () => {
        let k = 0;
        v[0] = 0;
        zb[0] = -INF;
        zb[1] = INF;
        for (let q = 1; q < n; q++) {
            let s = (line[q] + q * q - (line[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
            while (s <= zb[k]) {
                k--;
                s = (line[q] + q * q - (line[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
            }
            k++;
            v[k] = q;
            zb[k] = s;
            zb[k + 1] = INF;
        }
        k = 0;
        for (let q = 0; q < n; q++) {
            while (zb[k + 1] < q) k++;
            const d = q - v[k];
            out[q] = d * d + line[v[k]];
        }
    };
    for (let x = 0; x < n; x++) {
        for (let y = 0; y < n; y++) line[y] = f[y * n + x];
        pass();
        for (let y = 0; y < n; y++) f[y * n + x] = out[y];
    }
    const result = new Float32Array(n * n);
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) line[x] = f[y * n + x];
        pass();
        for (let x = 0; x < n; x++) result[y * n + x] = Math.sqrt(out[x]);
    }
    return result;
}

// ---------------------------------------------------------------------------
// Separable sliding-window min / max (van Herk / Gil-Werman)
// ---------------------------------------------------------------------------

function slide1d(src: Uint8Array, dst: Uint8Array, offset: number, stride: number, n: number, r: number, max: boolean, g: Uint8Array, h: Uint8Array): void {
    const w = 2 * r + 1;
    const pick = max ? (a: number, b: number) => (a > b ? a : b) : (a: number, b: number) => (a < b ? a : b);
    // Prefix (g) / suffix (h) extremes within blocks of length w, padded by r on both sides.
    const total = n + 2 * r;
    const at = (k: number) => {
        const i = k - r;
        return src[offset + (i < 0 ? 0 : i >= n ? n - 1 : i) * stride];
    };
    for (let k = 0; k < total; k++) g[k] = k % w === 0 ? at(k) : pick(g[k - 1], at(k));
    for (let k = total - 1; k >= 0; k--) h[k] = k % w === w - 1 || k === total - 1 ? at(k) : pick(h[k + 1], at(k));
    for (let i = 0; i < n; i++) dst[offset + i * stride] = pick(h[i], g[i + 2 * r]);
}

/** Min or max over the (2r+1)² square around every cell. */
export function squareExtreme(src: Uint8Array, r: number, max: boolean, n = GRID_N): Uint8Array {
    if (r <= 0) return src.slice();
    const tmp = new Uint8Array(n * n);
    const out = new Uint8Array(n * n);
    const g = new Uint8Array(n + 2 * r);
    const h = new Uint8Array(n + 2 * r);
    for (let y = 0; y < n; y++) slide1d(src, tmp, y * n, 1, n, r, max, g, h);
    for (let x = 0; x < n; x++) slide1d(tmp, out, x, n, n, r, max, g, h);
    return out;
}

// ---------------------------------------------------------------------------
// Summed-area table over per-cell counts
// ---------------------------------------------------------------------------

export class CountSAT {
    private readonly sat: Int32Array;

    constructor(counts: Uint16Array | Int32Array, n = GRID_N) {
        const w = n + 1;
        const sat = new Int32Array(w * w);
        for (let j = 0; j < n; j++) {
            let row = 0;
            for (let i = 0; i < n; i++) {
                row += counts[j * n + i];
                sat[(j + 1) * w + i + 1] = sat[j * w + i + 1] + row;
            }
        }
        this.sat = sat;
    }

    /** Sum over cells with i in [i0, i1], j in [j0, j1] (clamped). */
    sum(i0: number, j0: number, i1: number, j1: number): number {
        const w = GRID_N + 1;
        i0 = clampCell(i0);
        j0 = clampCell(j0);
        i1 = clampCell(i1);
        j1 = clampCell(j1);
        if (i1 < i0 || j1 < j0) return 0;
        const s = this.sat;
        return s[(j1 + 1) * w + i1 + 1] - s[j0 * w + i1 + 1] - s[(j1 + 1) * w + i0] + s[j0 * w + i0];
    }

    /** Upper bound on the points within `r` of any point of `cell`. */
    upperBound(cell: number, r: number): number {
        const i = cell % GRID_N;
        const j = Math.floor(cell / GRID_N);
        const k = Math.ceil(r / GRID_CELL);
        return this.sum(i - k, j - k, i + k, j + k);
    }

    /** Lower bound on the points within `r` of any point of `cell`. */
    lowerBound(cell: number, r: number): number {
        const k = Math.floor(r / (GRID_CELL * Math.SQRT2)) - 1;
        if (k < 0) return 0;
        const i = cell % GRID_N;
        const j = Math.floor(cell / GRID_N);
        return this.sum(i - k, j - k, i + k, j + k);
    }
}

export function countsPerCell(coords: Float64Array, keep?: (i: number) => boolean): Int32Array {
    const counts = new Int32Array(GRID_CELLS);
    const n = coords.length >> 1;
    for (let p = 0; p < n; p++) {
        if (keep && !keep(p)) continue;
        const c = cellOf(coords[p * 2], coords[p * 2 + 1]);
        if (c >= 0) counts[c]++;
    }
    return counts;
}

/**
 * Per cell, the number of diamonds (centre `coords[i]`, |dx| + |dz| ≤
 * `radii[i]`) whose centre lies within `radius + pad` of the cell centre in
 * that metric. With `pad` = GRID_CELL (the largest |dx| + |dz| from a cell
 * centre to any point of the cell) that's an upper bound on the diamonds
 * reaching any point of the cell. Built with per-row span differences, so
 * cost is O(rows per diamond).
 */
export function diamondCoverage(
    coords: Float64Array,
    radii: ArrayLike<number>,
    keep?: (i: number) => boolean,
    pad = 0,
): Int32Array {
    const counts = new Int32Array(GRID_CELLS);
    const n = coords.length >> 1;
    for (let p = 0; p < n; p++) {
        if (keep && !keep(p)) continue;
        const r = radii[p] + pad;
        if (!(r > 0)) continue;
        const cx = coords[p * 2];
        const cz = coords[p * 2 + 1];
        const j0 = Math.max(0, Math.ceil((cz - r - GRID_ORIGIN) / GRID_CELL - 0.5));
        const j1 = Math.min(GRID_N - 1, Math.floor((cz + r - GRID_ORIGIN) / GRID_CELL - 0.5));
        for (let j = j0; j <= j1; j++) {
            const w = r - Math.abs(GRID_ORIGIN + (j + 0.5) * GRID_CELL - cz);
            if (w < 0) continue;
            const i0 = Math.max(0, Math.ceil((cx - w - GRID_ORIGIN) / GRID_CELL - 0.5));
            const i1 = Math.min(GRID_N - 1, Math.floor((cx + w - GRID_ORIGIN) / GRID_CELL - 0.5));
            if (i0 > i1) continue;
            counts[j * GRID_N + i0]++;
            if (i1 + 1 < GRID_N) counts[j * GRID_N + i1 + 1]--;
        }
    }
    for (let j = 0; j < GRID_N; j++) {
        const row = j * GRID_N;
        for (let i = 1; i < GRID_N; i++) counts[row + i] += counts[row + i - 1];
    }
    return counts;
}

// ---------------------------------------------------------------------------
// Connected components (8-connectivity) over a cell mask
// ---------------------------------------------------------------------------

export interface Components {
    /** Component id per cell (−1 = not in mask). */
    labels: Int32Array;
    /** Cell count per component. */
    sizes: number[];
}

export function connectedComponents(mask: Uint8Array, n = GRID_N): Components {
    const labels = new Int32Array(n * n).fill(-1);
    const sizes: number[] = [];
    const queue = new Int32Array(n * n);
    for (let start = 0; start < mask.length; start++) {
        if (!mask[start] || labels[start] >= 0) continue;
        const id = sizes.length;
        let head = 0;
        let tail = 0;
        queue[tail++] = start;
        labels[start] = id;
        while (head < tail) {
            const c = queue[head++];
            const i = c % n;
            const j = (c - i) / n;
            for (let dj = -1; dj <= 1; dj++) {
                const jj = j + dj;
                if (jj < 0 || jj >= n) continue;
                for (let di = -1; di <= 1; di++) {
                    const ii = i + di;
                    if (ii < 0 || ii >= n) continue;
                    const nb = jj * n + ii;
                    if (mask[nb] && labels[nb] < 0) {
                        labels[nb] = id;
                        queue[tail++] = nb;
                    }
                }
            }
        }
        sizes.push(tail);
    }
    return { labels, sizes };
}
