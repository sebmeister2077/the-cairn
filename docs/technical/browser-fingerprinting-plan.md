# Browser fingerprinting + central HTTP config (the-cairn)

> This is the original approved plan, retained for reference. It describes
> intended work, not a verified account of the current implementation.

## Problem
Usage analytics count users by `actor_api_key_id` and `ip_hash`. Some users reset their browser
state, change IP, and claim a new API key (via the default invite link) every session, so the
~40 users/day figure is inflated by an unknown amount. Goal: send a first-party browser
fingerprint with API requests, link keys that share a fingerprint, and let the admin view analytics
counted by fingerprint or by a merged identity. There is no automatic blocking yet. Validate
accuracy first.

## Feasibility (summary)
- Possible. Signals: canvas/WebGL/audio rendering, GPU vendor/renderer, screen/DPR, timezone,
  languages, hardwareConcurrency, deviceMemory, touch points, font probing.
- Survives: localStorage/cookie/API key resets, IP changes, and incognito on Chrome/Edge in most cases.
- Does NOT survive: switching browsers. It is unreliable on Brave, Firefox resistFingerprinting
  and Safari (randomized canvas/audio). Identical devices (same iPhone model) can collide.
- So a "merged identity" uses several signals (full fp, hardware-only fp plus IP), and the results
  are labeled as estimates.

## Decisions (confirmed with user)
- **Consent: hybrid.** The fingerprint is always sent on invite-key claim (anti-abuse /
  legitimate interest). On every other request it is sent only after the consent banner is
  accepted. Privacy policy EN + RU updated.
- **Implementation: in-house collector.** No dependency, first-party only, multiple component hashes.
- **Enforcement: analytics + admin visibility only.** Keys are linked but nothing is blocked
  automatically. The fingerprint ban is a *manual* admin action alongside the IP ban.
- **HTTP scope: full.** New central `http.ts` with global defaults + `apiFetch()`, and ALL API
  fetch calls are migrated.
- **Dashboard:** distinct-fingerprint columns everywhere, an identity toggle, an "Estimated real
  users" chart, a linked-keys panel, and a fingerprint ban.

## Design

### Frontend
1. **`src/lib/helpers/http.ts` (new): central request config**
   - `httpDefaults` object: `baseUrl` (API_BASE), `credentials`, ordered list of
     `headerProviders` (auth key, admin session, fingerprint, and any future globals).
   - `apiFetch(path | url, init & { auth?: boolean; fingerprint?: "auto" | "always" | "never" })`
     merges the default headers with per-call headers (per-call wins), resolves relative paths
     against `API_BASE`, and returns the `Response`. `apiFetchJson()` is a convenience wrapper
     around `handleResponse` + `.json()`.
   - Global headers are added ONLY for requests to the API origin. They are never added to
     CDN/R2/signed URLs, because a custom header there would trigger a CORS preflight and break.
   - `authHeaders()` in `api.ts` stays exported (for back-compat) and delegates to the same
     providers. `handleResponse`/`ApiError` stay where they are or get re-exported.
2. **`src/lib/fingerprint/` (new): in-house collector**
   - Collects component groups:
     - `hw`: canvas hash, WebGL vendor/renderer + key params, audio-context hash, screen size/
       depth, DPR, hardwareConcurrency, deviceMemory, maxTouchPoints, platform.
     - `env`: timezone, languages, font-probe set.
     - It deliberately excludes the UA version string, so browser updates don't change the fingerprint.
   - SHA-256 (crypto.subtle) produces `fp` (hw+env) and `fp_hw` (hw only). The value is computed
     once per page load as a memoized promise and is **never persisted** to storage.
   - Header: `X-Client-FP: v1.<fp>.<fp_hw>`. `apiFetch` awaits the promise with a short cap
     (~250 ms). If the value isn't ready, the request goes without it. The collector is pre-warmed
     at app start.
   - Consent gate: in `"auto"` mode the header is attached only when `hasAcceptedStorage()`.
     The invite claim call uses `"always"`.
3. **Migration:** replace every raw `fetch(\`${API_BASE}...\`)` in `api.ts` (~238) and the ~30
   other API fetches (hooks/libs: orders, auction, overlays, elk walkable, site search,
   mapLayerTelemetry, promo-analytics, PageViewTracker, etc.) with `apiFetch`. Leave CDN/R2/static
   asset fetches as plain `fetch`.
   - `PageViewTracker` `sendBeacon` can't carry headers, so it puts `fp` in the JSON body
     (consent-gated, as today).
4. **Admin UI**
   - `AdminUsagePage`: identity toggle (API key / IP / fingerprint / merged) passed to sections
     that show distinct counts. "Distinct fingerprints" column next to distinct actors/IPs
     (summary, pages, page-entities, promo, map layers, api-keys).
   - New `UsageIdentitiesSection`: daily "Estimated real users" chart (merged) vs keys vs IPs vs
     fingerprints, plus a "keys minted per fingerprint" top list.
   - User/actor detail: "Linked keys (same fingerprint)" panel next to the existing IP siblings.
   - "Ban fingerprint" option next to the IP ban (preview + confirm). Lists and lifts fingerprint bans.

### Backend
1. **Alembic `0058_client_fingerprints`** (never `ensure_schema`)
   - `usage_events`: add nullable `fp_hash`, `fp_hw_hash` + index `(created_at, fp_hash)`.
   - `fingerprint_sightings(fp_hash, fp_hw_hash, api_key_id NULL, ip_hash, day DATE, hits,
     first_seen_at, last_seen_at)`, unique on `(fp_hash, api_key_id, ip_hash, day)` with null-safe
     handling. This is the graph source for linking keys.
   - `fingerprint_bans(fp_hash PK, reason, banned_by, created_at, expires_at, lifted_at)`.
2. **`app/core/client_fingerprint.py` (new)**
   - Parses and validates the header (`^v1\.[0-9a-f]{64}\.[0-9a-f]{64}$`) and HMACs both parts with
     the server salt (same scheme as `_hash_ip`). Raw client hashes are never stored.
   - A `ContextVar` holds the hashes for the current request.
   - `record_sighting(fp, fp_hw, api_key_id, ip_hash)` does an upsert, throttled in-process to
     once per (fp, key, ip, day).
3. **Middleware** in `main.py`: reads `X-Client-FP`, sets the contextvar, resolves the key id
   (cache peek, no usage bump), and records the sighting best-effort. It never fails the request.
4. **`usage_events.record` / `record_batch`**: default `fp_hash`/`fp_hw_hash` from the contextvar,
   so every existing call site gets fingerprints for free. `usage_ingest` page-views also accepts
   `fp` in the body for the beacon path.
5. **Invite claim**: record an `auth.key_claimed` usage event + sighting with the fingerprint
   (always sent). Reject claims from a fingerprint that has an active manual ban. No automatic
   recycling.
6. **Admin endpoints**
   - `admin_usage`: `identity=api_key|ip|fingerprint|merged` param, and `distinct_fingerprints`
     added to existing aggregates.
   - New `GET /admin/usage/identities`: per-day counts of keys / IPs / fps / merged clusters,
     plus top fingerprints by key count.
   - Merged identity uses union-find over sightings: two keys link if they share `fp_hash`, OR
     share `fp_hw_hash` AND `ip_hash`. IP alone does NOT merge (households/NAT). Anonymous
     events fall back to fp, then IP. Computed in Python and cached like the other usage endpoints;
     the data volume is small.
   - `GET /admin/users/{api_key}/fingerprint-siblings`, plus fingerprints on the `/actor/{api_key}`
     detail.
   - Fingerprint ban endpoints: `ban-preview` / `ban` / list / lift. A ban revokes linked keys
     (same as the IP ban flow) and blocks new invite claims from that fp.
7. **Privacy policy** (`PrivacyPage.tsx` + `.ru.tsx`): explain the device-characteristics hash,
   both purposes (abuse prevention on key claim, analytics with consent), the HMAC and
   no-raw-storage handling, and retention.

### Tests
- Backend pytest: header validation/HMAC, contextvar → `usage_events.record` populates fp,
  union-find merging rules (fp link, hw+ip link, IP-only does not link), identities endpoint
  shape, fingerprint ban blocks claim.
- Frontend: typecheck + build. Check the lint delta vs HEAD only (pre-existing lint errors). Manual
  check in the browser that the header is present only on API calls and only post-consent (except
  on claim).

## Notes / risks
- Historical events have no fp, so merged/fingerprint views only become meaningful after rollout.
  The UI shows a "data since" marker.
- Collisions and instability are real: the plan labels numbers as estimates and keeps
  enforcement manual.
- Cross-origin API in prod (`VITE_API_BASE`): CORS already has `allow_headers=["*"]`. Verify the
  preflight works on the deployed backend.
- Unrelated repo (`the-cairn`, formerly `extract-VS-waypoints`), not the current workspace repo (`vintagestory-midm`).
