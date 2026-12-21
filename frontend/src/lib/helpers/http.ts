/**
 * Central HTTP layer for calls to our own backend.
 *
 * Everything that talks to the API should go through {@link apiFetch}, so
 * global request behaviour lives in one place:
 *
 *  - {@link httpDefaults} holds the base URL, default ``RequestInit`` options
 *    (e.g. ``credentials``) and tunables.
 *  - Header providers ({@link registerHeaderProvider}) contribute headers to
 *    every API request. Built-ins: ``auth`` (X-API-Key / X-Admin-Session) and
 *    ``fingerprint`` (X-Client-FP). Per-call headers always win.
 *
 * Global headers are only attached to URLs under ``httpDefaults.baseUrl``.
 * CDN / R2 / signed URLs must keep using plain ``fetch`` — custom headers
 * there would leak credentials and force CORS preflights the bucket rejects.
 */

import { store } from "@/store";
import { clearAdminSession as clearAdminSessionAction } from "@/store/slices/auth";
import { hasAcceptedStorage } from "@/lib/helpers/consent";
import { encodeFingerprint, getFingerprintWithin, peekFingerprint } from "@/lib/fingerprint";

const configuredApiBase = import.meta.env.VITE_API_BASE?.replace(/\/+$/, "");
export const API_BASE = configuredApiBase || "/api";

export const FINGERPRINT_HEADER = "X-Client-FP";

/**
 * - ``auto``   — send only once the user accepted the consent banner (analytics).
 * - ``always`` — send regardless of consent (anti-abuse, e.g. claiming a key).
 * - ``never``  — don't send.
 */
export type FingerprintMode = "auto" | "always" | "never";

export interface HeaderContext {
    url: string;
    auth: boolean;
    fingerprint: FingerprintMode;
}

export type HeaderProvider = (
    ctx: HeaderContext,
) => Record<string, string> | null | undefined | Promise<Record<string, string> | null | undefined>;

export const httpDefaults: {
    baseUrl: string;
    /** Merged into every {@link apiFetch} call (per-call options win). */
    init: RequestInit;
    /** Max time a request waits for the fingerprint before going without it. */
    fingerprintWaitMs: number;
    headerProviders: Map<string, HeaderProvider>;
} = {
    baseUrl: API_BASE,
    init: {},
    fingerprintWaitMs: 250,
    headerProviders: new Map(),
};

/** Add (or replace) a named global header provider. Returns an unregister fn. */
export function registerHeaderProvider(name: string, provider: HeaderProvider): () => void {
    httpDefaults.headerProviders.set(name, provider);
    return () => {
        if (httpDefaults.headerProviders.get(name) === provider) {
            httpDefaults.headerProviders.delete(name);
        }
    };
}

// --- Auth primitives -------------------------------------------------------

export function getApiKey(): string {
    return store.getState().auth.apiKey;
}

export function clearAdminSession() {
    store.dispatch(clearAdminSessionAction());
    window.dispatchEvent(new Event("admin-session-changed"));
}

export function getAdminSession(): string | null {
    const { adminSessionToken, adminSessionExpiresAt } = store.getState().auth;
    if (!adminSessionToken) return null;
    if (adminSessionExpiresAt && Date.now() > adminSessionExpiresAt) {
        clearAdminSession();
        return null;
    }
    return adminSessionToken;
}

/**
 * Build the standard auth header bag: always X-API-Key, plus X-Admin-Session
 * when the admin has completed a passkey assertion. Pass ``extra`` to merge
 * in Content-Type or other one-off headers.
 */
export function authHeaders(extra?: Record<string, string>): Record<string, string> {
    const h: Record<string, string> = { "X-API-Key": getApiKey() };
    const session = getAdminSession();
    if (session) h["X-Admin-Session"] = session;
    if (extra) Object.assign(h, extra);
    return h;
}

// --- Fingerprint -----------------------------------------------------------

/**
 * Encoded fingerprint for the given mode, or ``null`` when it must not be
 * sent (no consent in ``auto`` mode) or isn't available in time. Exposed for
 * transports that can't carry headers (``navigator.sendBeacon``).
 */
export async function fingerprintFor(mode: FingerprintMode = "auto"): Promise<string | null> {
    if (mode === "never") return null;
    if (mode === "auto" && !hasAcceptedStorage()) return null;
    const value = await getFingerprintWithin(httpDefaults.fingerprintWaitMs);
    return value ? encodeFingerprint(value) : null;
}

/**
 * Synchronous variant of {@link fingerprintFor} for unload handlers
 * (``sendBeacon`` can't carry headers, so the value goes in the body and
 * there's no time to await). ``null`` if not computed yet.
 */
export function peekFingerprintFor(mode: FingerprintMode = "auto"): string | null {
    if (mode === "never") return null;
    if (mode === "auto" && !hasAcceptedStorage()) return null;
    const value = peekFingerprint();
    return value ? encodeFingerprint(value) : null;
}

registerHeaderProvider("auth", (ctx) => (ctx.auth ? authHeaders() : null));
registerHeaderProvider("fingerprint", async (ctx) => {
    const value = await fingerprintFor(ctx.fingerprint);
    return value ? { [FINGERPRINT_HEADER]: value } : null;
});

// --- Fetch -----------------------------------------------------------------

export interface ApiFetchInit extends RequestInit {
    /** Attach X-API-Key / X-Admin-Session. Default ``true``. */
    auth?: boolean;
    /** Fingerprint policy for this call. Default ``"auto"`` (consent-gated). */
    fingerprint?: FingerprintMode;
    /**
     * Skip every global header provider. Use for anonymous, high-volume calls
     * (e.g. tile proxies) where an extra CORS preflight isn't worth it.
     */
    globalHeaders?: boolean;
}

/** Turn ``"/orders"`` into ``${baseUrl}/orders``; leave full URLs untouched. */
export function resolveApiUrl(input: string): string {
    const base = httpDefaults.baseUrl;
    if (/^https?:\/\//i.test(input) || input.startsWith(base)) return input;
    return `${base}${input.startsWith("/") ? "" : "/"}${input}`;
}

function isApiUrl(url: string): boolean {
    const base = httpDefaults.baseUrl;
    if (!url.startsWith(base)) return false;
    const next = url.charAt(base.length);
    return next === "" || next === "/" || next === "?";
}

/**
 * Collect the headers every global provider contributes for ``url``. Empty
 * for non-API URLs. Exposed for transports ``apiFetch`` can't cover (XHR
 * uploads that need progress events).
 */
export async function buildGlobalHeaders(
    url: string,
    opts: { auth?: boolean; fingerprint?: FingerprintMode } = {},
): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    if (!isApiUrl(url)) return out;
    const ctx: HeaderContext = { url, auth: opts.auth ?? true, fingerprint: opts.fingerprint ?? "auto" };
    const results = await Promise.all(
        Array.from(httpDefaults.headerProviders.values(), async (provider) => {
            try {
                return await provider(ctx);
            } catch {
                return null;
            }
        }),
    );
    for (const bag of results) {
        if (bag) Object.assign(out, bag);
    }
    return out;
}

/** ``fetch`` for our backend with the global defaults and headers applied. */
export async function apiFetch(input: string, init: ApiFetchInit = {}): Promise<Response> {
    const { auth = true, fingerprint = "auto", globalHeaders = true, headers, ...rest } = init;
    const url = resolveApiUrl(input);
    const merged = new Headers(globalHeaders ? await buildGlobalHeaders(url, { auth, fingerprint }) : undefined);
    new Headers(headers).forEach((v, k) => merged.set(k, v));

    return fetch(url, { ...httpDefaults.init, ...rest, headers: merged });
}

const KEEPALIVE_SUPPORTED =
    typeof fetch === "function" && typeof Request !== "undefined" && "keepalive" in Request.prototype;

/**
 * Fire-and-forget JSON POST for page-lifecycle handlers (``visibilitychange``
 * → hidden, ``pagehide``). Unlike {@link apiFetch} it dispatches
 * synchronously — no awaited header providers — as a ``keepalive`` fetch, so
 * it survives the page unloading while still carrying X-API-Key /
 * X-Client-FP and the event stays attributed to the signed-in account.
 *
 * Only when keepalive fetch is unavailable does it fall back to
 * ``navigator.sendBeacon``, which can't carry headers: the fingerprint then
 * rides in the body as ``fp`` and the server records the event anonymously.
 * Returns ``false`` if nothing could be dispatched.
 */
export function sendOnUnload(input: string, payload: Record<string, unknown>): boolean {
    const url = resolveApiUrl(input);
    const fp = peekFingerprintFor();
    if (KEEPALIVE_SUPPORTED) {
        try {
            const headers: Record<string, string> = { "Content-Type": "application/json" };
            if (isApiUrl(url)) {
                Object.assign(headers, authHeaders());
                if (fp) headers[FINGERPRINT_HEADER] = fp;
            }
            fetch(url, {
                ...httpDefaults.init,
                method: "POST",
                headers,
                body: JSON.stringify(payload),
                keepalive: true,
                credentials: "same-origin",
            }).catch(() => {
                /* best-effort */
            });
            return true;
        } catch {
            /* fall through to beacon */
        }
    }
    if (typeof navigator !== "undefined" && "sendBeacon" in navigator) {
        try {
            const body = JSON.stringify(fp ? { ...payload, fp } : payload);
            return navigator.sendBeacon(url, new Blob([body], { type: "application/json" }));
        } catch {
            return false;
        }
    }
    return false;
}
