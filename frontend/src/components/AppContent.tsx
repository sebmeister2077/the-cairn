import { AdminPasskeyDialog, type PasskeyDialogMode } from "@/components/admin/AdminPasskeyDialog";
import { ApiKeyDialog } from "@/components/other/ApiKeyDialog";
import { AppContentFooter } from "@/components/other/AppContentFooter";
import { AppContentHeader } from "@/components/other/AppContentHeader";
import { ContactDialog } from "@/components/other/ContactDialog";
import { CookieConsent } from "@/components/other/CookieConsent";
import { EventPromoBanner } from "@/components/other/EventPromoBanner";
import { InviteClaimCard, type InviteClaim } from "@/components/other/InviteClaimCard";
import { SupportDialog } from "@/components/other/SupportDialog";
import { Card, CardContent } from "@/components/ui/card";
import { NavigationRoutes, useAppheaderActiveCategory } from "@/hooks/useAppHeaderActiveCategory";
import { useEffectWithAbort } from "@/hooks/useEffectWithAbort";
import {
  API_KEY_CHANGE_EVENT,
  adminWebauthnStatus,
  checkAuthStatus,
  claimInvite,
  fetchAuthStatus,
  getAdminSession,
  getDefaultPublicInvite,
  getMyAccountSafe,
  getStoredApiKey,
  setApiKey,
  type AccountMeResponse,
  type DefaultInviteRecord,
} from "@/lib/helpers/api";
import { cn } from "@/lib/helpers/utils";
import { useTranslation } from "@/lib/i18n";
import { useAppDispatch, useAppSelector, useReduxState } from "@/store/hooks";
import {
  setAuthStatus as setAuthStatusAction,
  setCanContribute as setCanContributeAction,
  setCanManagePromos as setCanManagePromosAction,
  setIsAdmin as setIsAdminAction,
} from "@/store/slices/auth";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AppContentRoutes } from "./other/AppContentRoutes";
import { AuthRejectedBanner } from "./other/AuthRejectedBanner";
import { ErrorBoundary } from "./other/ErrorBoundary";

export function AppContent() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const [keyOpen, setKeyOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const isAdmin = useAppSelector((state) => state.auth.isAdmin);
  const [passkeyDialog, setPasskeyDialog] = useState<{
    mode: PasskeyDialogMode;
    required: boolean;
  } | null>(null);
  const navigate = useNavigate();
  // Tracks the auto-claim splash. Shown briefly on first visit while we
  // fetch a free key from the public default invite. The dialog is
  // non-interactive — it appears, runs, and disappears on success.
  const [inviteClaim, setInviteClaim] = useState<InviteClaim | null>(null);
  // Default-public invite discovered from the backend. Used to auto-claim
  // a key for any visitor without one. Kept in state only to gate the
  // "no invite available, contact admin" fallback notice.
  const [defaultInvite, setDefaultInvite] = useState<DefaultInviteRecord | null | undefined>(
    undefined,
  );
  // Reactive mirror of "is an API key currently stored?" so banners and
  // the auto-claim effect re-evaluate the moment a key is saved.
  const [hasApiKey, setHasApiKey] = useState(() => !!getStoredApiKey());
  // Captured snapshot of "why was the user kicked out" so we can render a
  // friendly banner after the global ``auth-rejected`` event fires.
  const [authRejected, setAuthRejected] = useState<{ kind: "had-key" } | { kind: "no-key" } | null>(
    null,
  );

  // Detect "API key set but no account registered yet" so we can nudge the
  // user toward the Account page (otherwise the 403 from /account/me is
  // silent and they have no idea they need to click Account → Register).
  // The queryKey includes the API key so switching keys invalidates the
  // cached answer immediately (otherwise a previously-registered key's
  // successful response would hide the dot for a freshly-pasted new key).
  const apiKey = useReduxState("auth.apiKey");
  const { data: accountData } = useQuery<AccountMeResponse>({
    queryKey: ["account-me", apiKey ?? ""],
    queryFn: getMyAccountSafe,
    enabled: !!apiKey,
    retry: false,
    // Always refetch on mount / focus so the indicator reflects reality
    // even if a stale entry was rehydrated from the persisted cache.
    staleTime: 0,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
  });

  useEffect(() => {
    if (!accountData) return;
    dispatch(setCanManagePromosAction(accountData?.extra_permissions?.manage_promos ?? false));
  }, [accountData, dispatch]);

  const needsRegister = !!apiKey && accountData?.user === null && !accountData?.is_admin;

  const { activeCategory, activeSub, categories, activeSubs } = useAppheaderActiveCategory();

  const isTopsPage = activeSub === NavigationRoutes.Multiplayer.TOPSMap;
  const isToolsPage = activeCategory === "/tools";
  const isUsagePage = activeCategory === "/usage";
  const isMarketListingsPage = activeSub === NavigationRoutes.Market.Listings;

  useEffect(() => {
    if (!isTopsPage) return;

    // Warm the TLS connection to the WebCartographer tile host so the first
    // tiles don't each pay the ~400ms cold handshake. The tiles are fetched
    // by the tile service worker with `credentials: 'omit'` (an *anonymous*
    // connection), and browsers keep separate socket pools for credentialed
    // vs anonymous requests — so the preconnect MUST be `crossorigin`
    // ("anonymous") to warm the pool the SW actually reuses. A bare
    // dns-prefetch is added as a cheap fallback for engines that ignore
    // preconnect.
    const dnsPrefetch = document.createElement("link");
    dnsPrefetch.rel = "dns-prefetch";
    dnsPrefetch.href = "https://map.tops.vintagestory.at";

    const linkEl = document.createElement("link");
    linkEl.rel = "preconnect";
    linkEl.href = "https://map.tops.vintagestory.at";
    linkEl.crossOrigin = "anonymous";

    document.head.appendChild(dnsPrefetch);
    document.head.appendChild(linkEl);
    return () => {
      document.head.removeChild(dnsPrefetch);
      document.head.removeChild(linkEl);
    };
  }, [isTopsPage]);

  // On boot (or after a hot reload) if we already think we're admin but have
  // no live X-Admin-Session token, ask the user to verify their passkey.
  // This covers: page reload, opening a new tab, or session TTL expiry.
  useEffectWithAbort(
    ({ signal }) => {
      if (!isAdmin) return;
      if (getAdminSession()) return;
      (async () => {
        try {
          const wa = await adminWebauthnStatus();
          if (signal.aborted) return;
          if (wa.configured && wa.enrolled) {
            setPasskeyDialog({ mode: "assert", required: true });
          }
        } catch {
          // server doesn't have webauthn configured — leave admin un-gated
        }
      })();
    },
    [isAdmin],
  );

  // Refresh permission flags from the server on boot. The persisted copy is
  // only a cache and is reset to defaults whenever storage consent isn't
  // "accepted", which would otherwise leave admins demoted until they
  // re-save their key.
  useEffectWithAbort(({ signal }) => {
    if (!getStoredApiKey()) return;
    fetchAuthStatus(signal).then((status) => {
      if (status && !signal.aborted) dispatch(setAuthStatusAction(status));
    });
  }, []);

  // Apply any ``?key=`` or ``?invite=`` URL parameters on first load.
  // Both flows write to localStorage immediately — the API key is treated
  // as strictly necessary for the service to function, so no consent gate.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const keyParam = params.get("key");
    if (keyParam) {
      setApiKey(keyParam.trim());
      checkAuthStatus().then((status) => {
        dispatch(setAuthStatusAction(status));
      });
      window.history.replaceState({}, "", window.location.pathname);
      return;
    }

    const inviteParam = params.get("invite");
    if (inviteParam) {
      window.history.replaceState({}, "", window.location.pathname);
      if (!getStoredApiKey()) {
        setInviteClaim({ token: inviteParam, status: "pending" });
      }
    }
  }, []);

  // Auto-claim flow: any visitor without a stored key gets one assigned
  // automatically from the public default invite link. If no public invite
  // is configured the fallback notice is rendered later in the JSX.
  useEffectWithAbort(
    ({ ifNotAbortedThen, signal }) => {
      if (hasApiKey) {
        // Already provisioned — clear any stale discovery result.
        setDefaultInvite(null);
        return;
      }
      if (inviteClaim) return;
      if (authRejected) return; // user is banned/revoked — do NOT silently re-issue
      getDefaultPublicInvite()
        .then(
          ifNotAbortedThen((invite) => {
            setDefaultInvite(invite);
            if (invite && !signal.aborted) {
              setInviteClaim({ token: invite.token, status: "pending" });
            }
          }),
        )
        .catch(() => {
          // Network / 5xx / CORS — distinct from a real 404 ("no public
          // invite configured"). We deliberately leave ``defaultInvite``
          // as ``undefined`` so the "Access not available" fallback
          // banner does NOT fire just because the backend is unreachable.
          // The user will see the normal "no key yet" empty state until
          // the server comes back; a refresh will re-try this fetch.
        });
    },
    [hasApiKey, inviteClaim, authRejected],
  );

  // Track API key changes (saved via the dialog, claimed via invite, pasted
  // from a ``?key=`` URL, or written by another tab). Covers both our own
  // ``api-key-change`` custom event (same tab) and the native ``storage``
  // event (cross-tab).
  useEffect(() => {
    function syncFromStorage() {
      setHasApiKey(!!getStoredApiKey());
    }
    window.addEventListener(API_KEY_CHANGE_EVENT, syncFromStorage);
    window.addEventListener("storage", syncFromStorage);
    return () => {
      window.removeEventListener(API_KEY_CHANGE_EVENT, syncFromStorage);
      window.removeEventListener("storage", syncFromStorage);
    };
  }, []);

  // Listen for the global ``auth-rejected`` event fired by api.ts on a 401
  // response. We snapshot the user's situation (has a stored key? has
  // accepted browser storage?) so we can render a contextual banner that
  // tells them what to do next. We also navigate back to the home page via
  // react-router (instead of the previous full-page reload) so the banner
  // survives the redirect.
  useEffect(() => {
    function onAuthRejected() {
      const hadKey = !!getStoredApiKey();
      // 401 means the backend rejected this key. Drop the cached
      // admin/contributor flags so the UI no longer thinks we're admin.
      dispatch(setIsAdminAction(false));
      dispatch(setCanContributeAction(false));
      // Only surface the banner if the user actually had a key that got
      // rejected (revoked / banned / account deleted). Anonymous visitors
      // get a 401 simply because they have no key yet — that's the normal
      // first-load state and the auto-claim flow (or the "no public invite"
      // fallback notice) will handle it without scaring them.
      if (hadKey) {
        setAuthRejected({ kind: "had-key" });
      }
    }
    window.addEventListener("auth-rejected", onAuthRejected);
    return () => window.removeEventListener("auth-rejected", onAuthRejected);
  }, []);

  // Auto-claim whenever a pending invite enters the state machine. The
  // dialog is purely informational — there is no "Claim" button anymore.
  useEffectWithAbort(
    ({ signal }) => {
      if (!inviteClaim || inviteClaim.status !== "pending") return;
      (async () => {
        try {
          const result = await claimInvite(inviteClaim.token);
          if (signal.aborted) return;
          setApiKey(result.key);
          const status = await checkAuthStatus();
          if (signal.aborted) return;
          dispatch(setAuthStatusAction(status));
          // Success: silently dismiss the splash. The api-key-change event
          // already updated ``hasApiKey`` so the rest of the UI lights up.
          setInviteClaim(null);
        } catch (e: unknown) {
          if (signal.aborted) return;
          const msg = e instanceof Error ? e.message : "Could not set up access automatically";
          setInviteClaim((prev) => prev && { ...prev, status: "error", error: msg });
        }
      })();
    },
    [inviteClaim],
  );

  return (
    <div className="min-h-screen flex flex-col bg-background overflow-x-clip">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-100 focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:ring-2 focus:ring-ring"
      >
        {t("app.skipToContent")}
      </a>
      <AppContentHeader
        needsRegister={needsRegister}
        keyOpen={keyOpen}
        mobileMenuOpen={mobileMenuOpen}
        setMobileMenuOpen={setMobileMenuOpen}
        setKeyOpen={setKeyOpen}
      />
      <main
        id="main-content"
        tabIndex={-1}
        className={cn(
          "container mx-auto px-4 py-6 max-w-6xl flex-1 w-full outline-none",
          // The TOPS map uses a sidebar + map layout that benefits from the extra width.
          isTopsPage && "max-w-12xl",
          isToolsPage && "max-w-8xl",
          isUsagePage && "max-w-8xl",
          isMarketListingsPage && "max-w-8xl",
        )}
      >
        {authRejected && (
          <AuthRejectedBanner
            kind={authRejected.kind}
            onDismiss={() => setAuthRejected(null)}
            onOpenApiKey={() => {
              setAuthRejected(null);
              setKeyOpen(true);
            }}
          />
        )}
        <ErrorBoundary fallback={null}>
          <EventPromoBanner />
        </ErrorBoundary>
        {/* Fallback notice when no public invite link is configured and the
            visitor has no key. Auto-claim cannot run; an admin must hand out
            an invite link or paste a key directly via the API Key dialog. */}
        {!hasApiKey && !inviteClaim && !authRejected && defaultInvite === null && (
          <Card className="mb-4 border-amber-300 bg-amber-50/70 dark:bg-amber-950/30">
            <CardContent className="p-4 space-y-1">
              <p className="font-medium text-foreground">{t("app.access.unavailableTitle")}</p>
              <p className="text-sm text-muted-foreground">
                {t("app.access.unavailableDescription")}
              </p>
            </CardContent>
          </Card>
        )}
        <AppContentRoutes />
      </main>
      <AppContentFooter />
      <ContactDialog />
      <SupportDialog />
      <ApiKeyDialog
        open={keyOpen}
        onClose={() => setKeyOpen(false)}
        onAdminPasskeyNeeded={(mode) => setPasskeyDialog({ mode, required: mode === "assert" })}
      />

      {passkeyDialog && (
        <AdminPasskeyDialog
          open={true}
          mode={passkeyDialog.mode}
          required={passkeyDialog.required}
          onClose={() => setPasskeyDialog(null)}
          onSuccess={() => setPasskeyDialog(null)}
        />
      )}

      {/* Auto-claim splash. Non-interactive: appears while we silently fetch
          a free key for first-time visitors and auto-dismisses on success.
          Only the error state offers a button (to close the splash). */}
      {inviteClaim && <InviteClaimCard inviteClaim={inviteClaim} setInviteClaim={setInviteClaim} />}
      <CookieConsent />
    </div>
  );
}
