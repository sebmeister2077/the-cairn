/**
 * Site-search Web Worker ("Find a location" on the TOPS map).
 *
 * Keeps decoded datasets + derived structures cached across runs, runs the
 * multi-step search off the main thread and supports cooperative
 * cancellation: hot loops yield every few tens of thousands of cells, so a
 * `cancel` message is processed promptly and in-flight downloads are aborted.
 *
 * Protocol (see `SiteWorkerRequest` / `SiteWorkerResponse`):
 *   points   → replace the point datasets (claims, traders, rapids, TLs)
 *   estimate → reply `plan` (ordered steps + sampled pass fractions); then
 *              prefetch light rasters in the background and re-send `plan`
 *   run      → stream `progress`, reply `result` | `cancelled` | `error`
 *   cancel   → abort the run with that id
 */

import { CancelledError, DatasetStore } from "@/lib/site-search/datasets";
import { probe, runSearch, type Runtime } from "@/lib/site-search/engine";
import type {
    PointSetId,
    SitePointSets,
    SiteSearchManifest,
    SiteSearchSettings,
    SiteWorkerRequest,
    SiteWorkerResponse,
} from "@/lib/site-search/types";

const ctx = self as unknown as {
    postMessage(msg: SiteWorkerResponse, transfer?: Transferable[]): void;
    onmessage: ((ev: MessageEvent<SiteWorkerRequest>) => void) | null;
};

const store = new DatasetStore();

interface Job {
    requestId: number;
    cancelled: boolean;
    abort: AbortController;
}
let current: Job | null = null;

let latestEstimate: { requestId: number; settings: SiteSearchSettings; manifest: SiteSearchManifest } | null = null;
let prefetching = false;

// MessageChannel round-trips are much faster than setTimeout(0) and still
// let queued `cancel` messages run between chunks.
const channel = new MessageChannel();
const waiters: Array<() => void> = [];
channel.port1.onmessage = () => waiters.shift()?.();
function yieldNow(): Promise<void> {
    return new Promise((resolve) => {
        waiters.push(resolve);
        channel.port2.postMessage(0);
    });
}

const POINT_PREFIX: Record<PointSetId, string> = {
    playerClaims: "claims:",
    traderClaims: "traderclaims:",
    traders: "traders:",
    rapids: "rapids:",
    tl: "tl:",
};

function updatePoints(sets: SitePointSets): void {
    for (const id of Object.keys(POINT_PREFIX) as PointSetId[]) {
        const next = sets[id];
        const prev = store.points[id];
        if (prev && (!next || prev.key !== next.key)) store.invalidatePointSet(`${POINT_PREFIX[id]}${prev.key}:`);
    }
    store.points = sets;
}

function isLight(id: string): boolean {
    return id === "elevation" || id === "rock" || id === "oceans" || id === "vegetation" || id.startsWith("climate:");
}

function handleEstimate(requestId: number, settings: SiteSearchSettings, manifest: SiteSearchManifest): void {
    latestEstimate = { requestId, settings, manifest };
    const plan = probe(store, manifest, settings);
    ctx.postMessage({ type: "plan", requestId, plan });
    if (prefetching || current) return;
    const light = new Set<string>();
    for (const s of plan.steps) for (const d of s.downloads) if (isLight(d.id)) light.add(d.id);
    if (light.size === 0) return;
    prefetching = true;
    const load = { signal: new AbortController().signal, downloads: [] };
    void (async () => {
        for (const id of light) {
            try {
                await store.ensure(id, manifest, load);
            } catch {
                // Missing data surfaces properly when a run needs it.
            }
        }
        prefetching = false;
        const latest = latestEstimate;
        if (latest && !current) {
            ctx.postMessage({ type: "plan", requestId: latest.requestId, plan: probe(store, latest.manifest, latest.settings) });
        }
    })();
}

async function handleRun(requestId: number, settings: SiteSearchSettings, manifest: SiteSearchManifest): Promise<void> {
    if (current) {
        current.cancelled = true;
        current.abort.abort();
    }
    const job: Job = { requestId, cancelled: false, abort: new AbortController() };
    current = job;
    let lastProgressAt = 0;
    const rt: Runtime = {
        signal: job.abort.signal,
        async checkpoint() {
            await yieldNow();
            if (job.cancelled) throw new CancelledError();
        },
        progress(p) {
            const now = performance.now();
            const boundary = p.stepFraction <= 0 || p.stepFraction >= 1;
            if (!boundary && now - lastProgressAt < 80) return;
            lastProgressAt = now;
            ctx.postMessage({ type: "progress", requestId, ...p, funnel: p.funnel.slice() });
        },
    };
    try {
        const result = await runSearch(store, manifest, settings, rt);
        if (job.cancelled) {
            ctx.postMessage({ type: "cancelled", requestId });
        } else {
            ctx.postMessage({ type: "result", requestId, result }, result.masks.map((m) => m.png));
        }
    } catch (err) {
        if (job.cancelled || err instanceof CancelledError || job.abort.signal.aborted) {
            ctx.postMessage({ type: "cancelled", requestId });
        } else {
            ctx.postMessage({ type: "error", requestId, message: err instanceof Error ? err.message : String(err) });
        }
    } finally {
        if (current === job) current = null;
    }
}

ctx.onmessage = (ev) => {
    const msg = ev.data;
    switch (msg.type) {
        case "points":
            updatePoints(msg.sets);
            break;
        case "estimate":
            try {
                handleEstimate(msg.requestId, msg.settings, msg.manifest);
            } catch (err) {
                ctx.postMessage({ type: "error", requestId: msg.requestId, message: err instanceof Error ? err.message : String(err) });
            }
            break;
        case "run":
            void handleRun(msg.requestId, msg.settings, msg.manifest);
            break;
        case "cancel":
            if (current && current.requestId === msg.requestId) {
                current.cancelled = true;
                current.abort.abort();
            }
            break;
    }
};
