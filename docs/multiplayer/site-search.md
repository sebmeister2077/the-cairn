# TOPS webmap — "Find a location" multi-criteria site search

> Design plan for the "Find a location" panel on the TOPS map. It was written before
> implementation; see [As built](#as-built) at the end for where the shipped code differs from
> the plan, and for the deployment checklist.

Repo: `the-cairn` (frontend) + `vintagestory-temporalstability-exporter` (new export).

## Problem
Users can view World-data overlays one at a time, but can't ask "where is a spot that is
elevation 120–140, rainfall > 0.4, low geologic activity, ≥ 3 rapids within 300 blocks,
unclaimed, < 500 blocks from a commodities trader, ≤ 5 min from spawn via TLs, near my
friend's base…". We want a cancellable, off-main-thread search that narrows the world
step by step and returns a match mask plus ranked candidate spots.

## Key findings (drive the design)
| Dataset | Source | Resolution / shape | Notes |
|---|---|---|---|
| Elevation | R2 `elevation/<base>/…h8.png` (2000², 100 b/px, R = surface Y). The 6000² (33.3 b/px) 16-bit raw exists in `assets/RapidsAndElevation/…` | raster | `lib/elevation/loader.ts`; sea level 110; excludes lakes/caves |
| Climate (temp avg/min/max, rainfall, geoactivity) | bundled raw PNGs, 2000², 100 b/px | raster u16 | decode in `lib/climate/decode.ts`; altitude correction in `lib/climate/altitude.ts` (temp & rain depend on Y) |
| Rock strata (top layer) | bundled PNG 2000², **512 b/px**, origin 0 (VS-absolute) | colour → code via legend | precedent worker `rockstrata-filter.worker.ts` |
| Temporal stability | R2 slices Y=10..130 step 10, **8000², 60–120 MB each**, ~256 MB decoded | raster u16 | Game formula is 3D noise (`/80`). Above sea level it is clamped to **≥ 0.8**, so surface stability is never dangerous; matters for depth. Too heavy for search → new export |
| Oceans | lazy `oceans.json` bodies `{minX,minZ,maxX,maxZ}` (VS-absolute, −512000) | rects | point-in-rect |
| Rapids | `rapids.compact.json` `[relX, absY, relZ, outflow, likelihood‰]` + recorded rapids, claimed flag via `useRapidsOverlay` / `lib/rapids/merge.ts` | points | |
| Player claims | `map-features.playerclaims.json` (~5k), footprint `minX..maxZ`, spawn-relative | rects | `usePlayerClaims.ts` |
| Trader claims | `map-features.traderclaims.json` (26 MB, ~56k volumes → dedup centres) | points | = every area a trader *can* exist; no type |
| Traders | traders GeoJSON (`useOverlayData.ts`), 9 `trader_type`s | points | Z flipped in GeoJSON parse |
| TL network | `useActiveTranslocators` + `lib/routing/tl-routing.ts` (`buildTLGraph`, **`dijkstraAllFrom`**, KD tree, walk speed 7, TL penalty 15 s) | graph | spawn claim radius 500 |
| Vegetation (forests) | bundled `assets/Vegetation/<base>/<base>.v100.png` (2000², 100 b/px): R = mean trees per chunk × 4, G = dominant wood + 1 | raster | Seed-predicted (Vegetation Exporter); `lib/vegetation/`; see [vegetation-exporter-format.md](./vegetation-exporter-format.md) |

- World extent: 200k × 200k blocks centred on spawn (raster origin 412000 abs). Viewer coords are spawn-relative.
- Rendering precedent: worker → RGBA → `encodePng` (`lib/tops-map-view/png.ts`, canvas-free, works in workers) → blob URL → `ClimateOverlayLayer` (bounds + url) inside `overlayRenderAbove` of `WebCartographerMapViewer`. Points go via `overlayPoints` (`WorldPointMarker`), and focus via `focusPoint`. Map picking uses `cursorMode="pick"` + `onWorldClick`.
- UI precedent: `RoutePlannerPanel.tsx` is a **non-modal fixed right panel** (not a Sheet), so the map stays clickable. State lives in a redux slice (`store/slices/routePlanner.ts`) with persistence.
- Coordinate parsing: reuse `parseCoordsInput` from `EndpointPicker.tsx` (handles `x,z`, `/tp x y z`, labelled).
- i18n: `lib/i18n/locales/{en.json,en.ts,es,fr,nl,ru}`. There is no frontend test runner; scripts are `build` (tsc + vite) and `lint`.

## Decisions (confirmed with user)
- Grid: **adaptive**. The coarse pass uses 100-block cells (2000², 4 M cells, aligned to climate/elevation). Surviving coarse cells are then refined into **3×3 fine cells of 33.3 blocks** (aligned to the native 6000² elevation raster).
- **Hard filters + ranking**: filters shrink the area, then the top N candidates are ranked by a user-chosen sort key.
- Stability: **surface OR depth** (N blocks below surface, or absolute Y), using a **new lightweight search export**.
- TL "not too far from spawn" = **travel time** (same model as the route planner). Anchors also support travel time.
- UI: **non-modal right side panel** opened by a "Find a location" button. Only shown when advanced map options are on.
- Persist conditions in redux/localStorage, plus a **shareable URL** param.
- Navigate-section exclusions: **no landmark / terminus / misc / elk / recent-TL / broken-TL filters**. Traders (by type) and the TL network (travel time) are the deliberate exceptions.
- Trader claims: **"within N blocks of a trader claim"** only.
- Extra conditions: **flatness, coast distance, straight-line spawn distance**. The resources overlay is deferred to phase 2.

## Condition catalogue (all hard filters, AND-combined)
Terrain
1. **Elevation**: surface Y in [min, max] (presets: above sea level, highlands).
2. **Flatness**: max − min surface Y within radius R ≤ Δ (min/max filter over the elevation grid).
3. **Coast**: distance to shore (cells with surface Y within a band near sea level 110 adjacent to water) in [min, max].

Climate (altitude-corrected at the cell's surface Y via `altitude.ts`)
4. **Temperature** (avg / min / max layer) in range °C.
5. **Rainfall** in range (0–1, shown as %).
6. **Geologic activity** in range, with presets low / medium / high.

Geology
7. **Top rock strata**: include-set or exclude-set of rock codes.
8. **Temporal stability** ≥ X% at the surface Y, at N blocks below the surface, or at an absolute Y. The cell value used is the **minimum** within the cell (conservative).

Water
9. **Ocean**: inside / outside an ocean body.
10. **Rapids**: ≥ X rapids within radius R, each with likelihood ≥ p% (recorded rapids count as 100%), with an "exclude claimed rapids" toggle.

Neighbours
11. **Unclaimed / clearance**: no player-claim footprint within D blocks (D = 0 means not inside a claim).
12. **Distance to nearest other player claim** in [min, max] ("near other bases" / "remote").
13. **Claim congestion**: number of player claims within radius R in [min, max].

Trade
14. **Traders**: within D blocks of a trader of the selected types, with an "any of" / "each of" mode (e.g. commodities AND agriculture both within 400).
15. **Trader claims**: within D blocks of a trader-claim area.

Travel
16. **TL travel time from spawn** ≤ T minutes (walk + TL penalties; uses route-planner walk speed / TL penalty settings).
17. **Spawn distance** (straight line) in [min, max].
18. **Anchors**: user-pasted or map-picked coordinates (with labels), mode "any" / "all", and limit = within D blocks **or** within T minutes of travel via TLs.

Vegetation (added after the plan)

19. **Forestation**: the mean predicted forestation % of the 100-block cell in [min, max], where
    forestation = min(100, trees per chunk × 100 / 20). Optionally, the cell's dominant wood
    must be one of the selected woods.
    - It is coarse-only: the fine 33-block pass reuses the cell value.
    - Example: 20–70 % together with TL travel time, unclaimed, and elevation.

## Engine design (`frontend/src/lib/site-search/`, pure TS, worker-safe)
- **Active set**: a `Uint32Array` of cell indices. Each step reads only survivors and writes a compacted array, so the work per step shrinks as the area shrinks.
- **Step ordering**: AND is commutative, so the engine reorders steps itself:
  1. anchors, spawn distance, and ocean rects (cheapest, and often the most selective);
  2. raster lookups (elevation, climate, rock);
  3. point-proximity steps;
  4. heavy steps (flatness window, rapids density, TL travel field, stability, which needs a download).
  Within a tier, steps are ordered by estimated cost. The UI shows a **funnel**: per-step label, cells before → after, area in km², and time in ms.
- **Lazy datasets**: a dataset is fetched and decoded only if a condition needs it. Stability slices are fetched only for the Y values actually present among the survivors when that step runs. Decoded grids stay cached in the worker across runs, so tweaking a slider and re-running is near-instant.
- **Per-condition implementation** = `{ needs, tier, coarse(cells), fine(subcells) }`.
  - The coarse pass is **conservative**, so a coarse cell is never wrongly rejected:
    - Distance tests are widened by the cell half-diagonal (~71 blocks).
    - Elevation uses per-coarse-cell min/max built from the fine raster.
    - Stability uses the cell minimum.
  - The fine pass is exact at fine-cell centres.
- **Spatial structures**:
  - Uniform-grid spatial hash for claims, traders, trader claims, and rapids.
  - Integral images (summed-area tables) for rapids counts and claim congestion: O(1) per cell coarse, exact circle count in the fine pass.
  - Distance tests use bounded ring search.
- **TL travel field**:
  - Build the graph once (`buildTLGraph`), then run `dijkstraAllFrom(spawn)` and per anchor when needed. This needs a small export from `tl-routing.ts`.
  - Per cell: `min(direct walk, min_node(dist[node] + |node−cell| / walkSpeed))` using **branch-and-bound ring search** over a node grid. Rings stop once ring distance / speed ≥ best − minNodeDist. This is exact and cheap.
- **Ranking**:
  - Fine survivors are scored by the sort key: closest to anchors, shortest TL time, most rapids, farthest from other claims, flattest, highest stability, or nearest to spawn.
  - **Non-max suppression** with a min spacing (default 500 blocks) keeps candidates spread out. Return the top N (default 20).
  - Each candidate carries its per-condition metrics (elevation, rain, rapids count, nearest trader distance, travel time…).
  - The candidate position is snapped to the cell point farthest from claim footprints.
- **Output**:
  - Mask = the bbox crop of survivors. It uses fine resolution if the crop is ≤ 4096², otherwise coarse resolution with alpha = fraction of passing sub-cells. It is encoded to PNG in the worker and transferred.
  - Also returned: candidates, the funnel, and the total matching area.

## Live run-time estimate (while the user builds filters)
- Shown in the panel footer next to Run, e.g. **"≈ 3–6 s · downloads 24 MB (stability Y80, fine elevation)"**. Each condition card also gets a small cost badge (fast / medium / heavy). The estimate updates (debounced ~150 ms) whenever conditions or anchors change.
- **Cost model** (`lib/site-search/estimate.ts`, pure):
  - `time ≈ Σ_steps (cellsIn_step × nsPerCell_step) + refine + rank + encode + Σ downloads(bytes / bandwidth) + decode(bytes)`
  - `cellsIn` comes from chaining per-step **selectivity** in the same order the engine will run.
  - `nsPerCell` is per condition kind and depends on parameters: radius² for rapids, congestion, and flatness; node density for TL travel.
- **Selectivity sources**, best available first:
  1. **Sample probe in the worker**: an `estimate{conditions}` message evaluates each condition on a fixed stratified sample of ~4k coarse cells. It only uses datasets already cached, so the probe takes only a few ms. It returns per-step pass fractions and also the predicted **remaining area** per step (a "preview funnel").
  2. **Priors** for conditions whose data isn't loaded yet. These come from dataset stats: elevation histogram from the world json, climate/stability summary stats and slice stats, claim counts. Otherwise use conservative defaults.
- **Device calibration**: a run records the measured `nsPerCell` per step kind and the observed download bandwidth into localStorage (EMA). Later estimates use these values. Defaults ship as constants until the first run.
- **Cache awareness**: datasets already decoded in the worker (reported by the worker's `cacheState`) count as zero download/decode time. The estimate labels them "cached".
- Show a range (×0.6–×1.6 when uncalibrated, tighter after calibration). Warn ("heavy: consider adding a cheap filter like elevation or anchors first") when the estimate exceeds ~15 s or downloads exceed ~50 MB.
- During a run, the progress bar uses the same model to show **remaining time** (re-estimated after each step with the real survivor counts).

## Worker + cancellation (`frontend/src/workers/site-search.worker.ts`)
- Protocol:
  - `run{requestId, conditions, anchors, sort, manifest, tlSegments?, traders?}`
  - `cancel{requestId}`
  - `estimate{requestId, conditions, anchors}` → `estimateResult{steps[{kind, passFraction, source: probe|prior}], cacheState}`. It is cheap and can interleave between run chunks.
  - responses: `progress{requestId, phase(loading|coarse|refine|rank|encode), step, pct, funnel}`, `result{…, maskPng(transfer)}`, `error`, and `cancelled`.
- **Cooperative cancellation**: hot loops process ~64k cells per chunk, then `await yieldToEventLoop()` (MessageChannel) so `cancel` messages get processed. In-flight fetches use an `AbortController`.
- **Hard-cancel fallback**: if there's no ack within ~1 s, the hook calls `worker.terminate()` and lazily re-creates the worker (losing its caches).
- **Manifest**: the main thread passes asset URLs and georef JSON (Vite `?url` imports and R2 URLs), so the worker never uses `import.meta.glob`. TL segments (which include user contributions) and traders (from the react-query cache) are passed as compact typed arrays. Large JSON (claims, trader claims, rapids) is fetched and parsed **inside the worker**.
- Hook `useSiteSearch` handles: worker lifecycle, request ids, stale-result dropping, an optional debounced auto-run, and blob-URL revocation.

## UI
- The **"Find a location"** button sits in `AdvancedLayersSection` (World data) and in the fullscreen overlay. It toggles `SiteFinderPanel` (fixed right panel, same shell as `RoutePlannerPanel`).
- Panel layout:
  - header + presets ("Rapids farmer", "Remote hermit", "Trade hub", "Underground base");
  - **condition cards** with an enable toggle, compact controls (range sliders + number inputs, chips for trader types and rock codes), and a remove button. Each card shows a live "N km² left" badge after a run;
  - **"+ Add condition"** menu grouped Terrain / Climate / Geology / Water / Neighbours / Trade / Travel;
  - **Anchors**: paste textarea (one coordinate per line, `parseCoordsInput`), "Pick on map" (`cursorMode="pick"`), labels, and remove;
  - sort key, N results, and min spacing;
  - **Run / Cancel** with a progress bar and phase text, a funnel list, and an "auto-run on change" toggle;
  - **Results list**: rank, X/Z, key metrics, and Go to (focusPoint), Copy coords, and Copy `/waypoint` buttons.
- Map:
  - `SiteSearchOverlayLayer` (reuses the `ClimateOverlayLayer` projection) inside `overlayRenderAbove`, with its own opacity;
  - numbered candidate markers appended to `finalOverlayPoints`;
  - anchors drawn as distinct markers;
  - candidate highlight on hover in the list.
- State: redux slice `siteSearch` (isOpen, conditions, anchors, sort, opacity, autoRun) with persistence, plus URL param `ss=` (compact base64url JSON, versioned) for sharing. Results are not persisted.
- i18n: add `topsMap.siteSearch.*` keys to all locales.

## Data-pipeline changes
- **Stability search export** (`vintagestory-temporalstability-exporter`): new command `/exporttempstabilitysearch`.
  - Output: 2000² (100 b/px) per Y slice, Y = 10..250 step 10. Each pixel aggregates a k×k subsample (default 8×8): **R = min, G = avg**, quantised as `round(v/1.5*255)`, RGB8 PNG (B = 0).
  - Per-slice `world.json` and a summary JSON with the same conventions.
  - Expected ≈ 3–6 MB per slice, fetched lazily per needed Y.
  - Frontend: `lib/stability/search-loader.ts` with the base-name constant + bundled georef, R2 path `stability-search/<base>/`.
- **Fine elevation** (`tools/prepare-rapids-export/prepare_rapids_export.py`): add an 8-bit `…h8fine.png` (6000², 33.3 b/px) + `world.json` output for R2. Bump constants in `lib/elevation/loader.ts` (export a URL getter usable by the manifest).

## Validation
- `npm run build` (tsc) clean.
- `npm run lint`: no *new* findings vs HEAD (pre-existing errors exist).
- Manual/Playwright checks on the dev server:
  - run a multi-condition search and check funnel shrinkage;
  - cancel mid-run and confirm the UI stays responsive;
  - re-run hits the worker caches;
  - the mask aligns with the climate/elevation overlays;
  - Go to / copy buttons work;
  - a shared URL restores conditions;
  - mobile width layout.
- A sanity script checks `ss=` URL encoding round-trips and engine results on a tiny synthetic grid.

## Out of scope / phase 2
- Resources overlay (ore deposits/heatmaps).
- Hover readout explaining why a cell failed.
- Weighted "preferred" conditions.
- Server-side search.

## As built

### Where the code lives
| Part | Path |
|---|---|
| Types, protocol, grid constants | `frontend/src/lib/site-search/types.ts` |
| Spatial helpers (point/rect indexes, seed fields, distance transform, min/max filter, summed-area tables, components) | `frontend/src/lib/site-search/spatial.ts` |
| Worker-side dataset store + caches | `frontend/src/lib/site-search/datasets.ts` |
| Per-condition coarse/fine evaluators | `frontend/src/lib/site-search/conditions.ts` |
| Engine (step ordering, refine, rank, mask, estimate probe) | `frontend/src/lib/site-search/engine.ts` |
| Run-time estimate + calibration | `frontend/src/lib/site-search/estimate.ts` |
| Defaults, presets, normalisation, `ss=` share links | `frontend/src/lib/site-search/defaults.ts` |
| Dataset URLs + georefs for the worker | `frontend/src/lib/site-search/manifest.ts` |
| Worker | `frontend/src/workers/site-search.worker.ts` |
| Hook | `frontend/src/hooks/useSiteSearch.ts` |
| Redux slice | `frontend/src/store/slices/siteSearch.ts` |
| UI (panel, condition cards, anchors, results, map layer) | `frontend/src/components/tops-map/site-search/` |
| Stability search loader | `frontend/src/lib/stability/search-loader.ts` |
| Vegetation loader / decode (forestation condition dataset) | `frontend/src/lib/vegetation/` |
| Vegetation rasters (bundled) | `tools/prepare-vegetation-export/prepare_vegetation_export.py` |
| Stability search export (from display slices) | `tools/prepare-stability-search/prepare_stability_search.py` |
| Fine height map | `tools/prepare-rapids-export/prepare_rapids_export.py` (`--fine-px`, `--fine-only`) |
| In-game stability search export | `vintagestory-temporalstability-exporter`: `/exporttempstabilitysearch` |

### Differences from the plan
- **Travel time (spawn and anchors)** uses a nearest-seed field over the grid (Dijkstra from the
  source over the TL graph, then a two-pass propagation of `nodeCost + distance / walkSpeed`) instead
  of a per-cell ring search. Queries re-check the 3×3 neighbourhood's seeds, which made it exact on
  the sanity tests. Trader, trader-claim and player-claim distances use the same structure.
- **Point datasets** (claims, trader claims, traders, rapids, TLs) are loaded on the main thread
  through the existing React Query hooks, so they share caches with the map overlays. They are sent
  to the worker as compact typed arrays, and only for conditions that need them.
- **Mask**: refined results are sent as 512-cell (1536 px) tiles that contain matches, so matches
  spread across the world keep 33-block detail. Unrefined results use one image with one pixel per
  100-block cell.
- **Refinement** is skipped above 1.5 M surviving cells (the panel shows a warning), and ranking
  uses one point per cell above 2 M candidate points.
- **Candidate position** is the best-scoring passing sub-point (or the deepest interior cell when
  ranking by area), not the point farthest from claims.
- **Stability search export** generated from the existing 25 blocks/px display slices aggregates
  4×4 samples per 100-block pixel (Y 10–130). The in-game command defaults to 4×4 subsamples and
  Y 10–250.
- **i18n** lives in a top-level `siteSearch` namespace, not `topsMap.siteSearch`.
- **Presets**: Rapids farmer, Remote hermit, Trade hub, Underground base, Farmstead.
- **Forestation** (Vegetation group) was added later, from the Vegetation Exporter's
  seed-predicted forests:
  - The dataset `vegetation` is the bundled 100-block `v100.png` (no R2 upload).
  - It is fetched lazily, prefetched as a "light" dataset after an estimate, and cached in the
    worker.
  - Its priors come from the legend's forestation histogram and dominant-wood cell counts.
  - The step is tier 1 and coarse-only.
  - Candidates report `forestation` (%) and `wood`.
- **Panels**: the site search, route planner and sailboat planner share the right edge, so opening
  one closes the others.

### Usage analytics
Searches started with the **Search** button (not auto-run) are reported for the admin
**Usage → Site Search** tab. Stored in their own `site_searches` table, separate from the route
planner's `planned_routes`.

```mermaid
flowchart LR
  A[Search button<br/>useSiteSearch.run] -->|run ends: done / cancelled / error| B[POST /api/site-search-analytics/search]
  B --> C[(site_searches)]
  C --> D[GET /api/admin/site-search]
  D --> E[UsageSiteSearchSection]
```

- **When**: the hook snapshots the inputs at click time and sends one event when the run ends.
  `cancelled` also covers a search replaced by a new one, or abandoned by leaving the page.
- **What**: active conditions with their params (ids / enabled flags stripped), inactive condition
  count, anchor coordinates (no labels), sort / max results / min spacing, the preset it started
  from (and whether it was edited), shared-link origin, auto-run flag, the estimate shown, the
  client-measured wait, and for completed runs: run time, downloads, matched area / cells,
  resolution, candidate count, warnings, top-10 candidate positions and the per-step funnel.
- **Validation**: the backend whitelists every condition kind and param (`CONDITION_PARAMS` in
  `core/site_searches_db.py`) and drops the rest; params that don't apply to the chosen mode
  (stability depth/Y, anchor distance/minutes) are dropped too.
- **Dedup**: same identity + same search (order-independent signature) within 24 h bumps
  `search_count` and the matching `done_count` / `cancelled_count` / `error_count`; result metrics
  are refreshed from the latest completed run. The first insert is mirrored to `usage_events` as
  `site_search.searched` (category `site_search`).
- **Rate limits**: 60 / hour per IP, 120 / hour per API key.

| Part | Path |
|---|---|
| Payload builder | `frontend/src/lib/site-search/analytics.ts` |
| Preset / share-link origin | `origin` in `frontend/src/store/slices/siteSearch.ts` |
| Ingest | `backend/app/routes/site_search_analytics.py` |
| Storage + aggregations | `backend/app/core/site_searches_db.py`, migration `0057_site_searches` |
| Admin endpoint | `backend/app/routes/admin_site_search.py` |
| Admin tab | `frontend/src/components/usage/sections/UsageSiteSearchSection.tsx` |

### Deployment checklist
1. Upload `frontend/src/assets/StabilitySearch/<base>/*.png` to R2 under
   `stability-search/<base>/` (`<base>` = `STABILITY_SEARCH_BASE_NAME` in
   `lib/stability/search-loader.ts`). Without them, searches that include a stability condition
   fail in production.
2. Make sure all three elevation rasters are on R2 under `elevation/<heightmap_ts>/`:
   - `<heightmap_ts>.h8.png`: required. Elevation, flatness, coast, and the altitude-adjusted
     temperature, rainfall and surface stability all depend on it. It's also the Elevation
     overlay's raw raster.
   - `<heightmap_ts>.webp`: the Elevation overlay's relief image (not used by the search).
   - `<heightmap_ts>.h8fine.png`: optional for the search. Without it, elevation-based
     conditions are only refined at 100-block resolution.
3. Check the uploads are public (the bucket is served on `https://cdn.the-cairn.com`, see
   [Storage & data flow](./storage-and-data-flow.md#public-bucket-httpscdnthe-cairncom)):
   `https://cdn.the-cairn.com/stability-search/<base>/<base>_y10.png`
   and `https://cdn.the-cairn.com/elevation/<heightmap_ts>/<heightmap_ts>.h8.png` should
   return 200.
4. Commit the small tracked files: the `StabilitySearch/<base>/*.json` files and the
   `*.h8fine.world.json` georef. The PNGs are gitignored.

### Refreshing the data
- New stability export: run `prepare_stability_search.py` (or `/exporttempstabilitysearch`
  in-game), bump `STABILITY_SEARCH_BASE_NAME` and the summary import in
  `lib/stability/search-loader.ts`, then upload the PNGs.
- New height map: run `prepare_rapids_export.py`, update the imports and base name in
  `lib/elevation/loader.ts`, then upload the three elevation rasters.
