// `useSiteSearch` — drives the "Find a location" multi-criteria search.
//
//  - Lazily loads only the point datasets the active conditions need (sharing
//    the React Query caches with the map overlays) and ships them to the
//    worker as compact typed arrays whenever they change.
//  - Debounced `estimate` requests return the worker's plan (ordered steps +
//    sampled pass fractions); combined with the persisted per-device
//    calibration this yields the live run-time estimate.
//  - `run()` / `cancel()`: cancellation is cooperative (the worker yields
//    between chunks); if it doesn't acknowledge within a grace period the
//    worker is terminated and re-created.
//  - Usage analytics: a search started with `run()` (the Search button, not
//    auto-run) is reported once it ends — completed, cancelled (including
//    superseded / abandoned) or failed. Best-effort.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import SiteSearchWorkerCtor from "@/workers/site-search.worker?worker";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { loadSiteSettings, openSiteSearchPanel, setSiteCalibration } from "@/store/slices/siteSearch";
import { SITE_SHARE_PARAM, decodeShare } from "@/lib/site-search/defaults";
import { siteSearchAnalytics, type SiteSearchOutcome } from "@/lib/helpers/api";
import { buildSiteSearchAnalytics, type SiteSearchRunSnapshot } from "@/lib/site-search/analytics";
import { usePlayerClaims } from "@/hooks/usePlayerClaims";
import { useTraderClaims } from "@/hooks/useTraderClaims";
import { useRapidsOverlay } from "@/hooks/useRapidsOverlay";
import { useRecordedMapFeatures } from "@/hooks/useRecordedMapFeatures";
import { useActiveTranslocators } from "@/hooks/useActiveTranslocators";
import {
    useTraderClaimEmptyOverlay,
    useTraderClaimTypesOverlay,
    useTradersOverlay,
} from "@/hooks/useOverlayData";
import { getSiteSearchManifest } from "@/lib/site-search/manifest";
import { calibrateFromRun, computeEstimate, type SiteEstimate } from "@/lib/site-search/estimate";
import {
    TRADER_TYPE_INDEX,
    isConditionActive,
    type FunnelEntry,
    type PointSetId,
    type SitePhase,
    type SitePlan,
    type SitePointSets,
    type SiteSearchManifest,
    type SiteSearchResultData,
    type SiteWorkerRequest,
    type SiteWorkerResponse,
} from "@/lib/site-search/types";

export type SiteSearchStatus = "idle" | "preparing" | "running" | "cancelling" | "done" | "cancelled" | "error";

export interface SiteSearchProgress {
    phase: SitePhase;
    stepIndex: number;
    stepCount: number;
    conditionId: string | null;
    stepFraction: number;
    cellsActive: number;
    funnel: FunnelEntry[];
    remainingMs: number | null;
}

export interface SiteSearchMaskView {
    url: string;
    originX: number;
    originZ: number;
    extentX: number;
    extentZ: number;
}

export interface SiteSearchResultView {
    data: SiteSearchResultData;
    /** Object URLs of the mask tiles (revoked when replaced). */
    masks: SiteSearchMaskView[];
}

export interface UseSiteSearchResult {
    status: SiteSearchStatus;
    error: string | null;
    progress: SiteSearchProgress | null;
    plan: SitePlan | null;
    estimate: SiteEstimate | null;
    estimating: boolean;
    result: SiteSearchResultView | null;
    /** Point datasets still loading on the main thread. */
    loadingPointSets: PointSetId[];
    hasActiveConditions: boolean;
    manifest: SiteSearchManifest | null;
    selectedRank: number | null;
    setSelectedRank: (rank: number | null) => void;
    run: () => void;
    cancel: () => void;
    clearResult: () => void;
}

const ESTIMATE_DEBOUNCE_MS = 250;
const AUTO_RUN_DEBOUNCE_MS = 900;
const HARD_CANCEL_MS = 1500;

export function useSiteSearch(): UseSiteSearchResult {
    const dispatch = useAppDispatch();
    const [searchParams, setSearchParams] = useSearchParams();
    const isOpen = useAppSelector((s) => s.siteSearch.isOpen);
    const settings = useAppSelector((s) => s.siteSearch.settings);
    const origin = useAppSelector((s) => s.siteSearch.origin);
    const autoRun = useAppSelector((s) => s.siteSearch.autoRun);
    const calibration = useAppSelector((s) => s.siteSearch.calibration);
    const walkSpeed = useAppSelector((s) => s.routePlanner.walkSpeed);
    const tlPenaltySeconds = useAppSelector((s) => s.routePlanner.tlPenaltySeconds);
    const kNeighbors = useAppSelector((s) => s.routePlanner.kNeighbors);

    // ---- which point datasets do the active conditions need? -------------
    const activeConditions = useMemo(
        () => settings.conditions.filter((c) => isConditionActive(c, settings.anchors)),
        [settings.conditions, settings.anchors],
    );
    const needs = useMemo(() => {
        const n: Record<PointSetId, boolean> = {
            playerClaims: false,
            traderClaims: false,
            traders: false,
            rapids: false,
            tl: false,
        };
        for (const c of activeConditions) {
            if (c.kind === "claimDistance" || c.kind === "claimDensity") n.playerClaims = true;
            if (c.kind === "traderClaims") n.traderClaims = true;
            if (c.kind === "traders") {
                n.traders = true;
                n.traderClaims = true;
            }
            if (c.kind === "rapids") n.rapids = true;
            if (c.kind === "tlTravel" || (c.kind === "anchors" && c.metric === "travel")) n.tl = true;
        }
        if (settings.sort === "remote") n.playerClaims = true;
        if (settings.sort === "rapids") n.rapids = true;
        if (settings.sort === "travel") n.tl = true;
        if (!isOpen) for (const k of Object.keys(n) as PointSetId[]) n[k] = false;
        return n;
    }, [activeConditions, settings.sort, isOpen]);

    const playerClaimsQuery = usePlayerClaims(needs.playerClaims);
    const traderClaimsQuery = useTraderClaims(needs.traderClaims);
    const claimTypesQuery = useTraderClaimTypesOverlay(needs.traders);
    const emptyClaimsQuery = useTraderClaimEmptyOverlay(needs.traderClaims);
    const recordedQuery = useRecordedMapFeatures(needs.traders);
    const tradersQuery = useTradersOverlay();
    const rapidsQuery = useRapidsOverlay(needs.rapids);
    const { segments: tlSegments, etag: tlEtag } = useActiveTranslocators();

    // ---- compact point sets ----------------------------------------------
    const playerClaimsSet = useMemo<SitePointSets["playerClaims"]>(() => {
        const data = playerClaimsQuery.data;
        if (!needs.playerClaims || !data) return undefined;
        const rects = new Float64Array(data.length * 4);
        data.forEach((c, i) => {
            rects[i * 4] = Math.min(c.minX, c.maxX);
            rects[i * 4 + 1] = Math.min(c.minZ, c.maxZ);
            rects[i * 4 + 2] = Math.max(c.minX, c.maxX);
            rects[i * 4 + 3] = Math.max(c.minZ, c.maxZ);
        });
        return { key: `pc${playerClaimsQuery.dataUpdatedAt}-${data.length}`, rects };
    }, [needs.playerClaims, playerClaimsQuery.data, playerClaimsQuery.dataUpdatedAt]);

    const emptyClaims = emptyClaimsQuery.data?.data;
    const traderClaimsSet = useMemo<SitePointSets["traderClaims"]>(() => {
        const data = traderClaimsQuery.data;
        if (!needs.traderClaims || !data) return undefined;
        const pts: number[] = [];
        for (const c of data) {
            if (emptyClaims?.has(c.claimId)) continue;
            pts.push(c.x, c.z);
        }
        return {
            key: `tc${traderClaimsQuery.dataUpdatedAt}-${emptyClaimsQuery.data?.etag ?? ""}-${pts.length}`,
            points: new Float64Array(pts),
        };
    }, [needs.traderClaims, traderClaimsQuery.data, traderClaimsQuery.dataUpdatedAt, emptyClaims, emptyClaimsQuery.data?.etag]);

    const tradersSet = useMemo<SitePointSets["traders"]>(() => {
        if (!needs.traders || !tradersQuery.data) return undefined;
        const pts: number[] = [];
        const types: number[] = [];
        for (const t of tradersQuery.data.data) {
            pts.push(t.x, t.z);
            types.push(TRADER_TYPE_INDEX[t.trader_type]);
        }
        for (const r of recordedQuery.data?.traders ?? []) {
            if (!r.traderType) continue;
            pts.push(r.x, r.z);
            types.push(TRADER_TYPE_INDEX[r.traderType]);
        }
        const typeMap = claimTypesQuery.data?.data;
        if (typeMap && traderClaimsQuery.data) {
            for (const c of traderClaimsQuery.data) {
                if (emptyClaims?.has(c.claimId)) continue;
                const assigned = typeMap[c.claimId];
                if (!assigned) continue;
                pts.push(c.x, c.z);
                types.push(TRADER_TYPE_INDEX[assigned.trader_type]);
            }
        }
        return {
            key: `tr${tradersQuery.data.etag}-${recordedQuery.dataUpdatedAt}-${claimTypesQuery.data?.etag ?? ""}-${traderClaimsQuery.dataUpdatedAt}-${types.length}`,
            points: new Float64Array(pts),
            types: new Uint8Array(types),
        };
    }, [
        needs.traders,
        tradersQuery.data,
        recordedQuery.data,
        recordedQuery.dataUpdatedAt,
        claimTypesQuery.data,
        traderClaimsQuery.data,
        traderClaimsQuery.dataUpdatedAt,
        emptyClaims,
    ]);

    const rapidsSet = useMemo<SitePointSets["rapids"]>(() => {
        const markers = rapidsQuery.data?.markers;
        if (!needs.rapids || !markers) return undefined;
        const points = new Float64Array(markers.length * 2);
        const likelihood = new Float32Array(markers.length);
        const claimed = new Uint8Array(markers.length);
        const y = new Float32Array(markers.length);
        markers.forEach((m, i) => {
            points[i * 2] = m.x;
            points[i * 2 + 1] = m.z;
            likelihood[i] = m.likelihood;
            claimed[i] = m.claimed ? 1 : 0;
            y[i] = m.y;
        });
        return { key: `rp${rapidsQuery.dataUpdatedAt}-${markers.length}`, points, likelihood, claimed, y };
    }, [needs.rapids, rapidsQuery.data, rapidsQuery.dataUpdatedAt]);

    const tlSet = useMemo<SitePointSets["tl"]>(() => {
        if (!needs.tl || !tlSegments) return undefined;
        const segments = new Float64Array(tlSegments.length * 4);
        tlSegments.forEach((s, i) => {
            segments[i * 4] = s.x1;
            segments[i * 4 + 1] = s.z1;
            segments[i * 4 + 2] = s.x2;
            segments[i * 4 + 3] = s.z2;
        });
        return {
            key: `tl${tlEtag ?? tlSegments.length}`,
            segments,
            walkSpeed,
            tlPenaltySeconds,
            kNeighbors,
        };
    }, [needs.tl, tlSegments, tlEtag, walkSpeed, tlPenaltySeconds, kNeighbors]);

    const pointSets = useMemo<SitePointSets>(
        () => ({
            playerClaims: playerClaimsSet,
            traderClaims: traderClaimsSet,
            traders: tradersSet,
            rapids: rapidsSet,
            tl: tlSet,
        }),
        [playerClaimsSet, traderClaimsSet, tradersSet, rapidsSet, tlSet],
    );
    const pointSetsKey = useMemo(
        () =>
            (Object.keys(pointSets) as PointSetId[])
                .map((k) => {
                    const s = pointSets[k];
                    return s ? `${k}:${s.key}${k === "tl" ? `:${walkSpeed}:${tlPenaltySeconds}:${kNeighbors}` : ""}` : `${k}:-`;
                })
                .join("|"),
        [pointSets, walkSpeed, tlPenaltySeconds, kNeighbors],
    );

    const loadingPointSets = useMemo(() => {
        const out: PointSetId[] = [];
        const pending = (q: { isFetching: boolean; data: unknown }) => q.isFetching && q.data == null;
        if (needs.playerClaims && !pointSets.playerClaims && !playerClaimsQuery.isError) out.push("playerClaims");
        if (needs.traderClaims && !pointSets.traderClaims && !traderClaimsQuery.isError) out.push("traderClaims");
        if (needs.traders && (!pointSets.traders || pending(recordedQuery) || pending(claimTypesQuery)) && !tradersQuery.isError) {
            out.push("traders");
        }
        if (needs.rapids && !pointSets.rapids && !rapidsQuery.isError) out.push("rapids");
        if (needs.tl && !pointSets.tl) out.push("tl");
        return out;
    }, [needs, pointSets, playerClaimsQuery.isError, traderClaimsQuery.isError, tradersQuery.isError, rapidsQuery.isError, recordedQuery, claimTypesQuery]);

    // ---- manifest ---------------------------------------------------------
    const [manifest, setManifest] = useState<SiteSearchManifest | null>(null);
    useEffect(() => {
        if (!isOpen || manifest) return;
        let cancelled = false;
        getSiteSearchManifest()
            .then((m) => {
                if (!cancelled) setManifest(m);
            })
            .catch((err: unknown) => console.warn("[siteSearch] manifest failed", err));
        return () => {
            cancelled = true;
        };
    }, [isOpen, manifest]);

    // ---- worker -----------------------------------------------------------
    const workerRef = useRef<Worker | null>(null);
    const sentPointsKeyRef = useRef<string | null>(null);
    const nextIdRef = useRef(1);
    const runIdRef = useRef<number | null>(null);
    const estimateIdRef = useRef<number | null>(null);
    const hardCancelTimer = useRef<number | null>(null);
    const planRef = useRef<SitePlan | null>(null);
    const calibrationRef = useRef(calibration);
    useEffect(() => {
        calibrationRef.current = calibration;
    }, [calibration]);
    /** Settings+data key each estimate request was made for. */
    const estimateKeysRef = useRef(new Map<number, string>());
    /** Button-started search awaiting its outcome (for usage analytics). */
    const trackedRef = useRef<SiteSearchRunSnapshot | null>(null);

    const flushTracked = useCallback(
        (outcome: SiteSearchOutcome, result?: SiteSearchResultData | null, errorMessage?: string | null) => {
            const snapshot = trackedRef.current;
            if (!snapshot) return;
            trackedRef.current = null;
            siteSearchAnalytics
                .search(buildSiteSearchAnalytics(snapshot, outcome, performance.now(), result, errorMessage))
                .catch(() => {
                    /* analytics are best-effort */
                });
        },
        [],
    );

    const [status, setStatus] = useState<SiteSearchStatus>("idle");
    const [error, setError] = useState<string | null>(null);
    const [progress, setProgress] = useState<SiteSearchProgress | null>(null);
    const [plan, setPlan] = useState<SitePlan | null>(null);
    const [planKey, setPlanKey] = useState<string | null>(null);
    const [result, setResult] = useState<SiteSearchResultView | null>(null);
    const [selectedRank, setSelectedRank] = useState<number | null>(null);
    const [runRequested, setRunRequested] = useState(false);
    /** Bumped when the worker's cache state changes (run finished, worker re-created) to refresh the estimate. */
    const [estimateGen, setEstimateGen] = useState(0);

    const replaceResult = useCallback((next: SiteSearchResultView | null) => {
        setResult((prev) => {
            if (prev && prev !== next) for (const m of prev.masks) URL.revokeObjectURL(m.url);
            return next;
        });
    }, []);

    const handleMessage = useCallback(
        (ev: MessageEvent<SiteWorkerResponse>) => {
            const msg = ev.data;
            if (msg.type === "plan") {
                if (msg.requestId !== estimateIdRef.current) return;
                planRef.current = msg.plan;
                setPlan(msg.plan);
                setPlanKey(estimateKeysRef.current.get(msg.requestId) ?? null);
                return;
            }
            if (msg.requestId !== runIdRef.current) return;
            if (msg.type === "progress") {
                const p = planRef.current;
                let remainingMs: number | null = null;
                if (p) {
                    const idx = msg.conditionId ? p.steps.findIndex((s) => s.conditionId === msg.conditionId) : -1;
                    if (idx >= 0) {
                        remainingMs = computeEstimate(p, calibrationRef.current, idx, msg.cellsActive, msg.stepFraction).ms;
                    } else if (msg.phase === "rank" || msg.phase === "encode") {
                        remainingMs = 300;
                    }
                }
                setProgress({
                    phase: msg.phase,
                    stepIndex: msg.stepIndex,
                    stepCount: msg.stepCount,
                    conditionId: msg.conditionId,
                    stepFraction: msg.stepFraction,
                    cellsActive: msg.cellsActive,
                    funnel: msg.funnel,
                    remainingMs,
                });
                return;
            }
            if (hardCancelTimer.current != null) {
                window.clearTimeout(hardCancelTimer.current);
                hardCancelTimer.current = null;
            }
            runIdRef.current = null;
            if (msg.type === "result") {
                flushTracked("done", msg.result);
                const masks = msg.result.masks.map(({ png, ...bounds }) => ({
                    ...bounds,
                    url: URL.createObjectURL(new Blob([png], { type: "image/png" })),
                }));
                replaceResult({ data: msg.result, masks });
                setSelectedRank(null);
                setStatus("done");
                setError(null);
                setEstimateGen((g) => g + 1);
                dispatch(setSiteCalibration(calibrateFromRun(calibrationRef.current, planRef.current, msg.result)));
            } else if (msg.type === "cancelled") {
                flushTracked("cancelled");
                setStatus("cancelled");
            } else if (msg.type === "error") {
                flushTracked("error", null, msg.message);
                setStatus("error");
                setError(msg.message);
            }
            setProgress(null);
        },
        [dispatch, replaceResult, flushTracked],
    );

    const getWorker = useCallback((): Worker => {
        if (!workerRef.current) {
            const w = new SiteSearchWorkerCtor();
            w.addEventListener("message", handleMessage);
            workerRef.current = w;
            sentPointsKeyRef.current = null;
        }
        return workerRef.current;
    }, [handleMessage]);

    const post = useCallback(
        (msg: SiteWorkerRequest) => {
            const w = getWorker();
            if (sentPointsKeyRef.current !== pointSetsKey) {
                w.postMessage({ type: "points", sets: pointSets } satisfies SiteWorkerRequest);
                sentPointsKeyRef.current = pointSetsKey;
            }
            w.postMessage(msg);
        },
        [getWorker, pointSets, pointSetsKey],
    );

    useEffect(
        () => () => {
            workerRef.current?.terminate();
            workerRef.current = null;
            if (hardCancelTimer.current != null) window.clearTimeout(hardCancelTimer.current);
        },
        [],
    );

    // ---- estimate (debounced) ----------------------------------------------
    const estimateKey = useMemo(() => `${JSON.stringify(settings)}|${pointSetsKey}`, [settings, pointSetsKey]);
    useEffect(() => {
        if (!isOpen || !manifest || activeConditions.length === 0) return;
        const handle = window.setTimeout(() => {
            const requestId = nextIdRef.current++;
            estimateIdRef.current = requestId;
            estimateKeysRef.current.clear();
            estimateKeysRef.current.set(requestId, estimateKey);
            post({ type: "estimate", requestId, settings, manifest });
        }, ESTIMATE_DEBOUNCE_MS);
        return () => window.clearTimeout(handle);
    }, [isOpen, manifest, settings, activeConditions.length, estimateKey, post, estimateGen]);

    const hasActive = activeConditions.length > 0;
    const estimating = isOpen && hasActive && planKey !== estimateKey;
    const estimate = useMemo(
        () => (plan && hasActive ? computeEstimate(plan, calibration) : null),
        [plan, calibration, hasActive],
    );

    // ---- run / cancel -------------------------------------------------------
    // Latest inputs for the analytics snapshot, read via a ref so `run` keeps
    // a stable identity (the auto-run debounce depends on it).
    const snapshotInputsRef = useRef({ settings, origin, autoRun, deviceRuns: calibration.runs, estimate });
    useEffect(() => {
        snapshotInputsRef.current = { settings, origin, autoRun, deviceRuns: calibration.runs, estimate };
    }, [settings, origin, autoRun, calibration.runs, estimate]);

    const cancel = useCallback(() => {
        setRunRequested(false);
        const id = runIdRef.current;
        if (id == null) {
            if (status === "preparing") {
                setStatus("cancelled");
                flushTracked("cancelled");
            }
            return;
        }
        workerRef.current?.postMessage({ type: "cancel", requestId: id } satisfies SiteWorkerRequest);
        setStatus("cancelling");
        if (hardCancelTimer.current != null) window.clearTimeout(hardCancelTimer.current);
        hardCancelTimer.current = window.setTimeout(() => {
            hardCancelTimer.current = null;
            if (runIdRef.current !== id) return;
            // The worker is stuck in a non-yielding section: kill it. Its
            // caches are lost; the next request spins up a fresh worker.
            workerRef.current?.terminate();
            workerRef.current = null;
            runIdRef.current = null;
            setStatus("cancelled");
            setProgress(null);
            setEstimateGen((g) => g + 1);
            flushTracked("cancelled");
        }, HARD_CANCEL_MS);
    }, [status, flushTracked]);

    const startRun = useCallback(
        (tracked: boolean) => {
            if (activeConditions.length === 0) return;
            if (runIdRef.current != null) {
                workerRef.current?.postMessage({ type: "cancel", requestId: runIdRef.current } satisfies SiteWorkerRequest);
                runIdRef.current = null;
            }
            // A tracked search that hasn't ended yet is being superseded.
            flushTracked("cancelled");
            if (tracked) {
                const inputs = snapshotInputsRef.current;
                trackedRef.current = {
                    settings: inputs.settings,
                    origin: inputs.origin,
                    autoRun: inputs.autoRun,
                    deviceRuns: inputs.deviceRuns,
                    estimate: inputs.estimate ? { lowMs: inputs.estimate.lowMs, highMs: inputs.estimate.highMs } : null,
                    startedAt: performance.now(),
                };
            }
            setError(null);
            setStatus("preparing");
            setRunRequested(true);
        },
        [activeConditions.length, flushTracked],
    );
    /** Search button: reported to usage analytics. */
    const run = useCallback(() => startRun(true), [startRun]);
    const runAuto = useCallback(() => startRun(false), [startRun]);

    // Report a still-running tracked search as abandoned when leaving the page.
    useEffect(() => () => flushTracked("cancelled"), [flushTracked]);

    // Start once the manifest + every needed point dataset is on hand.
    useEffect(() => {
        if (!runRequested || !manifest || loadingPointSets.length > 0) return;
        const handle = window.setTimeout(() => {
            setRunRequested(false);
            const requestId = nextIdRef.current++;
            runIdRef.current = requestId;
            setStatus("running");
            setProgress(null);
            // Report the settings the run actually used.
            if (trackedRef.current) trackedRef.current = { ...trackedRef.current, settings };
            post({ type: "run", requestId, settings, manifest });
        }, 0);
        return () => window.clearTimeout(handle);
    }, [runRequested, manifest, loadingPointSets.length, settings, post]);

    // Auto-run on change (debounced).
    const settingsRef = useRef(settings);
    useEffect(() => {
        if (settingsRef.current === settings) return;
        settingsRef.current = settings;
        if (!autoRun || !isOpen || activeConditions.length === 0) return;
        const handle = window.setTimeout(runAuto, AUTO_RUN_DEBOUNCE_MS);
        return () => window.clearTimeout(handle);
    }, [settings, autoRun, isOpen, activeConditions.length, runAuto]);

    const clearResult = useCallback(() => {
        replaceResult(null);
        setSelectedRank(null);
        setStatus("idle");
    }, [replaceResult]);

    useEffect(() => () => replaceResult(null), [replaceResult]);

    // Restore conditions from a shared `?ss=` link, then drop the param so a
    // reload doesn't re-apply it (and reopen the panel). Other writers on
    // the TOPS page update the URL from react-router's copy of the params,
    // which can still contain `ss` and put it back, so the param is
    // removed whenever it reappears; settings are only applied once per link.
    const appliedShareRef = useRef<string | null>(null);
    useEffect(() => {
        const param = searchParams.get(SITE_SHARE_PARAM);
        if (!param) return;
        if (appliedShareRef.current !== param) {
            appliedShareRef.current = param;
            const shared = decodeShare(param);
            if (shared) {
                dispatch(loadSiteSettings(shared));
                openSiteSearchPanel(dispatch, true);
            }
        }
        setSearchParams(
            (prev) => {
                const next = new URLSearchParams(prev);
                next.delete(SITE_SHARE_PARAM);
                return next;
            },
            { replace: true },
        );
    }, [searchParams, setSearchParams, dispatch]);

    return {
        status,
        error,
        progress,
        plan: hasActive ? plan : null,
        estimate,
        estimating,
        result,
        loadingPointSets,
        hasActiveConditions: hasActive,
        manifest,
        selectedRank,
        setSelectedRank,
        run,
        cancel,
        clearResult,
    };
}
