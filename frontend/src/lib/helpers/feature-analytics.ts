import { apiFetch } from "@/lib/helpers/http";
import { hasAcceptedStorage } from "@/lib/helpers/consent";

/**
 * Best-effort feature telemetry for the admin Usage dashboard. Fire-and-forget:
 * never awaited, all errors swallowed, and held off until the visitor has
 * accepted storage/consent (mirrors `promo-analytics.ts`).
 */
function postUsageEvent(path: string, body: Record<string, unknown>): void {
    if (!hasAcceptedStorage()) return;
    try {
        void apiFetch(path, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
            keepalive: true,
            credentials: "same-origin",
        }).catch(() => {
            /* swallow — telemetry is best-effort */
        });
    } catch {
        /* swallow */
    }
}

export type GuideTrigger = "auto" | "manual";

/** Onboarding guide started (auto on first open, or re-opened manually). */
export function recordGuideShown(guideId: string, trigger: GuideTrigger): void {
    postUsageEvent("/usage/guide-event", { guide_id: guideId, action: "shown", trigger });
}

/** Guide closed via Done (`completed`) or Skip (`skipped`); `step` is 1-based. */
export function recordGuideClosed(
    guideId: string,
    action: "completed" | "skipped",
    step: number,
    total: number,
): void {
    postUsageEvent("/usage/guide-event", { guide_id: guideId, action, step, total });
}

export type GroupingFileEvent =
    | { action: "export"; count: number }
    | { action: "import"; mode: "merge" | "replace"; count: number }
    | { action: "import_invalid" };

/** TL groupings file import/export. */
export function recordGroupingFileEvent(event: GroupingFileEvent): void {
    postUsageEvent("/usage/grouping-event", event);
}

export interface ConverterItemRef {
    id: number;
    name: string;
}

export type ConverterEvent =
    | {
          action: "convert";
          have: ConverterItemRef[];
          want: ConverterItemRef;
          basis: string;
          window: string;
          gears: number;
      }
    | { action: "quick_pick"; want: ConverterItemRef }
    | { action: "swap" }
    | { action: "shared_open"; lines: number; has_want: boolean };

/** Market Item Converter interaction. */
export function recordConverterEvent(event: ConverterEvent): void {
    postUsageEvent("/usage/converter-event", event);
}

export type ItemSearchFilterKind =
    | "category"
    | "custom_category"
    | "rarity"
    | "sort"
    | "sort_dir"
    | "reset";

export type ItemSearchEvent =
    | { action: "search"; q: string; results: number; filtered: boolean }
    | { action: "filter"; filter: ItemSearchFilterKind; value?: string }
    | {
          action: "result_click";
          item: ConverterItemRef;
          position: number;
          q?: string;
          sort: string;
          filtered: boolean;
      }
    | { action: "recent_click"; item: ConverterItemRef; position: number }
    | { action: "recent_clear"; count: number };

/** Market Item Search (/market/items) interaction. */
export function recordItemSearchEvent(event: ItemSearchEvent): void {
    postUsageEvent("/usage/item-search-event", event);
}

export type MarketUsagePage = "overview" | "insights";

/** One settings change on a market page; `control` is an allow-listed `<widget>.<setting>` id. */
export function recordMarketControl(page: MarketUsagePage, control: string, value?: string): void {
    postUsageEvent("/usage/market-event", { page, action: "control", control, value });
}

const MARKET_SETTLE_MS = 1000;
const settleTimers = new Map<string, number>();
const lastSettled = new Map<string, string | undefined>();

/**
 * Like {@link recordMarketControl}, for sliders / text inputs: only the value
 * the control rests on for a moment is sent, and not again if unchanged.
 */
export function recordMarketControlSettled(
    page: MarketUsagePage,
    control: string,
    value?: string,
): void {
    const key = `${page}:${control}`;
    const pending = settleTimers.get(key);
    if (pending != null) window.clearTimeout(pending);
    settleTimers.set(
        key,
        window.setTimeout(() => {
            settleTimers.delete(key);
            if (lastSettled.has(key) && lastSettled.get(key) === value) return;
            lastSettled.set(key, value);
            recordMarketControl(page, control, value);
        }, MARKET_SETTLE_MS),
    );
}

/** An item opened from the Insights page (screener row or highlight card). */
export function recordMarketItemOpen(event: {
    page: MarketUsagePage;
    source: "screener" | "highlight";
    item: ConverterItemRef;
    position?: number;
    /** Highlight card title when `source` is "highlight". */
    detail?: string;
}): void {
    postUsageEvent("/usage/market-event", { action: "item_open", ...event });
}

/** Screener CSV export. */
export function recordMarketExport(page: MarketUsagePage, rows: number): void {
    postUsageEvent("/usage/market-event", { page, action: "export", rows });
}
