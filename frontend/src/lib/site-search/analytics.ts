// Usage-analytics payload for a site search started with the panel's Search
// button. Pure: the hook snapshots the inputs at click time and calls
// `buildSiteSearchAnalytics` once the run ends.

import type { SiteSearchAnalyticsPayload, SiteSearchOutcome } from "@/lib/helpers/api";
import { SITE_PRESETS, normalizeSettings, type SitePresetId } from "./defaults";
import { isConditionActive, type SiteCondition, type SiteSearchResultData, type SiteSearchSettings } from "./types";

const MAX_TOP_CANDIDATES = 10;
const MAX_ERROR_LEN = 300;

export interface SiteSearchRunSnapshot {
    settings: SiteSearchSettings;
    origin: { preset: SitePresetId | null; shared: boolean };
    autoRun: boolean;
    /** Completed runs fed into this device's calibration so far. */
    deviceRuns: number;
    estimate: { lowMs: number; highMs: number } | null;
    /** `performance.now()` at click time. */
    startedAt: number;
}

function conditionParams(c: SiteCondition): { kind: string } & Record<string, unknown> {
    const out: { kind: string } & Record<string, unknown> = { kind: c.kind };
    for (const [key, value] of Object.entries(c)) {
        if (key !== "id" && key !== "enabled") out[key] = value;
    }
    return out;
}

function canonicalConditions(conditions: ReadonlyArray<SiteCondition>): string[] {
    return conditions
        .map((c) => {
            const { kind, ...rest } = conditionParams(c);
            const params = { ...rest, enabled: c.enabled };
            return `${kind}:${JSON.stringify(params, Object.keys(params).sort())}`;
        })
        .sort();
}

/** Whether the conditions / sort still equal what the preset produced. */
export function matchesPreset(presetId: SitePresetId, settings: SiteSearchSettings): boolean {
    const preset = SITE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return false;
    const built = normalizeSettings(preset.build());
    if (built.sort !== settings.sort) return false;
    const a = canonicalConditions(built.conditions);
    const b = canonicalConditions(settings.conditions);
    return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function buildSiteSearchAnalytics(
    snapshot: SiteSearchRunSnapshot,
    outcome: SiteSearchOutcome,
    now: number,
    result?: SiteSearchResultData | null,
    errorMessage?: string | null,
): SiteSearchAnalyticsPayload {
    const { settings, origin } = snapshot;
    const active = settings.conditions.filter((c) => isConditionActive(c, settings.anchors));
    const payload: SiteSearchAnalyticsPayload = {
        outcome,
        conditions: active.map(conditionParams),
        inactive_conditions: settings.conditions.length - active.length,
        anchors: settings.anchors.map((a) => ({ x: a.x, z: a.z })),
        sort: settings.sort,
        max_results: settings.maxResults,
        min_spacing: settings.minSpacing,
        preset: origin.preset,
        preset_modified: origin.preset ? !matchesPreset(origin.preset, settings) : null,
        from_share_link: origin.shared,
        auto_run: snapshot.autoRun,
        device_runs: snapshot.deviceRuns,
        estimated_low_ms: snapshot.estimate ? Math.round(snapshot.estimate.lowMs) : null,
        estimated_high_ms: snapshot.estimate ? Math.round(snapshot.estimate.highMs) : null,
        wait_ms: Math.max(0, Math.round(now - snapshot.startedAt)),
    };
    if (outcome === "done" && result) {
        payload.elapsed_ms = Math.round(result.elapsedMs);
        payload.download_bytes = result.downloads.reduce((sum, d) => sum + d.bytes, 0);
        payload.matched_area_km2 = result.matchedAreaKm2;
        payload.matched_cells = result.matchedCells;
        payload.resolution = result.resolution;
        payload.candidate_count = result.candidates.length;
        payload.warnings = result.warnings.map((w) => w.code);
        payload.top_candidates = result.candidates.slice(0, MAX_TOP_CANDIDATES).map((c) => ({
            x: Math.round(c.x),
            z: Math.round(c.z),
            region_km2: c.regionKm2,
            score: c.score,
        }));
        payload.funnel = result.funnel.map((f) => ({
            kind: f.kind,
            phase: f.phase,
            cells_in: f.cellsIn,
            cells_out: f.cellsOut,
            area_km2: f.areaKm2,
            ms: Math.round(f.ms),
            prep_ms: Math.round(f.prepMs),
        }));
    }
    if (outcome === "error" && errorMessage) payload.error_message = errorMessage.slice(0, MAX_ERROR_LEN);
    return payload;
}
