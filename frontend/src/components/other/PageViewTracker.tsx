import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { API_BASE } from "@/lib/helpers/api";
import { apiFetch, peekFingerprintFor } from "@/lib/helpers/http";
import { hasAcceptedStorage } from "@/lib/helpers/consent";
import { describePath, type PathDescriptor } from "@/lib/helpers/pageTracking";

/**
 * Best-effort page-view recorder for the admin Usage "Pages" dashboard.
 *
 * Page-views are **buffered in memory** and flushed in batches to
 * ``POST /api/usage/page-views`` — much cheaper than one request per
 * navigation. Flush triggers, whichever comes first:
 *
 *  - the buffer reaches ``MAX_BUFFER`` entries
 *  - ``FLUSH_INTERVAL_MS`` elapses since the first queued entry
 *  - the tab becomes hidden (``visibilitychange``) or is unloaded
 *    (``pagehide``) — at which point we use ``navigator.sendBeacon``
 *    so the batch survives the navigation away
 *
 * Consecutive duplicates of the same normalized template are
 * suppressed (one row per session of staring at a page is enough).
 * All errors are swallowed — telemetry must never affect the user.
 */

const MAX_BUFFER = 20;
const FLUSH_INTERVAL_MS = 15_000;
const NAV_DEBOUNCE_MS = 300;

export function PageViewTracker(): null {
  const location = useLocation();
  const lastQueued = useRef<string | null>(null);
  const buffer = useRef<PathDescriptor[]>([]);
  const flushTimer = useRef<number | null>(null);
  const navTimer = useRef<number | null>(null);

  const flush = (useBeacon: boolean) => {
    if (flushTimer.current !== null) {
      window.clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }
    if (buffer.current.length === 0) return;
    const batch = buffer.current;
    buffer.current = [];
    sendBatch(batch, useBeacon).catch(() => {
      /* swallow — telemetry is best-effort */
    });
  };

  const enqueue = (entry: PathDescriptor) => {
    // Usage analytics is not strictly necessary, so hold off until the user
    // has accepted storage/consent. Before then nothing is buffered or sent.
    if (!hasAcceptedStorage()) return;
    // Collapse same-entry-as-last-queued so a re-render that re-fires the
    // same route (and ref) doesn't double-count.
    const key = entry.ref ? `${entry.template}\u0000${entry.ref}` : entry.template;
    if (key === lastQueued.current) return;
    lastQueued.current = key;
    buffer.current.push(entry);

    if (buffer.current.length >= MAX_BUFFER) {
      flush(false);
      return;
    }
    if (flushTimer.current === null) {
      flushTimer.current = window.setTimeout(() => {
        flushTimer.current = null;
        flush(false);
      }, FLUSH_INTERVAL_MS);
    }
  };

  // Queue on every route change (debounced to ignore in-flight redirects).
  useEffect(() => {
    const desc = describePath(location.pathname);
    if (navTimer.current !== null) window.clearTimeout(navTimer.current);
    navTimer.current = window.setTimeout(() => {
      navTimer.current = null;
      enqueue(desc);
    }, NAV_DEBOUNCE_MS);
    return () => {
      if (navTimer.current !== null) {
        window.clearTimeout(navTimer.current);
        navTimer.current = null;
      }
    };
  }, [location.pathname]);

  // Lifecycle-tied flush: send on tab hide or unload.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush(true);
    };
    const onPageHide = () => flush(true);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      // Best-effort final flush on unmount in dev/HMR scenarios.
      flush(true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return null;
}

async function sendBatch(entries: PathDescriptor[], useBeacon: boolean): Promise<void> {
  if (entries.length === 0) return;
  const url = `${API_BASE}/usage/page-views`;
  const events = entries.map((e) => (e.ref ? { path: e.template, ref: e.ref } : { path: e.template }));
  const body = JSON.stringify({ events });

  // Beacon is fire-and-forget and survives ``pagehide`` — ideal for the
  // unload path, but it can't carry headers, so when a signed-in user
  // navigates away their final batch goes anonymously and the fingerprint
  // rides in the body instead. (Trade-off accepted: only the last batch.)
  if (useBeacon && typeof navigator !== "undefined" && "sendBeacon" in navigator) {
    try {
      const fp = peekFingerprintFor();
      const blob = new Blob([fp ? JSON.stringify({ events, fp }) : body], { type: "application/json" });
      if (navigator.sendBeacon(url, blob)) return;
    } catch {
      /* fall through to fetch */
    }
  }

  await apiFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    keepalive: true,
    credentials: "same-origin",
  });
}
