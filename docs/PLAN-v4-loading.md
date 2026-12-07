# Plan v4: smooth loading (no frozen frames, prefetching)

Builds on `docs/PLAN.md`, `docs/PLAN-v2.md` and `docs/PLAN-v3-maps.md` (conventions, sim rules, contracts still apply).
Goal: loading never freezes rendering. Switching the map in the menu keeps the backdrop animating, a race load shows
real progress, the first race frames do not stall on shader compilation, and assets are fetched before they are needed.

## Baseline (measured 2026-12-07, WebGPU, High preset, warm caches, long tasks via PerformanceObserver)

| Event | Measured |
|---|---|
| Menu map switch (backdrop rebuild) | 3-5 long tasks of 200-600 ms, about 1.5-2 s frozen per switch |
| Race load, Pinewood, 6 racers | 1.7 s, three long tasks of 400-540 ms, then ~780 ms of long tasks on the first race frames (pipeline compile) |
| Per step | Pinewood `buildScenery` ~870 ms; `Track` 93-228 ms (Canal Quarter 228); 6 cars ~70 ms; night-map HDR `env.ready` 363 ms |
| Restart | `App.restart()` disposes the scene and rebuilds the same map from scratch |

Causes: every build phase is one synchronous block; the menu builds the exact map you are about to race, then the race
builds it again; each 4.5-5 MB HDR sky is decoded on the main thread on every use. The spinner only keeps turning
because it is a compositor CSS animation.

## Work packages (order: 0, 4, 5, 1, 2, 3, 6; 7 optional)

0. **Instrumentation.** `LoadProfiler` (`performance.mark`/`measure` per phase), `__game.loadProfile()` (last load's
   phases plus long tasks), `__game.loadProbe()` (in-page: menu map switches, race loads, a restart, first 60 race
   frames; reports long tasks). Targets: no long task > 50 ms in the menu, none > 150 ms while loading, the first three
   race frames < 50 ms each.
1. **Time-slicing.** A `yieldToFrame(budgetMs)` helper (`scheduler.yield`, else a MessageChannel/setTimeout fallback),
   budget ~6 ms behind the menu backdrop and larger on the loading screen. Applied to scenery placement (per chunk /
   kind), the track build (`Track`, `TrackBuilder`, terrain), the city build and the cars. Headless the slicer is
   a no-op, so the sim stays synchronous and deterministic.
2. **Reuse.** Pure data (scenery placement, tree geometry, track and terrain geometry) cached per map + relevant
   graphics key in `AssetLibrary.memo`, so the race, a menu revisit and a restart only create meshes. Restart resets
   the live session (`RaceSession.reset`) instead of rebuilding the scene where that is safe.
3. **Prefetch.** A per-map asset manifest (`mapAssets(map, graphics)`: sky, ground/road textures, GLBs, city
   textures). On hover/focus of a map tile: fetch its bytes and warm its cached data. Menu idle: fetch all maps'
   manifests at low priority. Background: car/weapon/effect assets. Textures are created from the already fetched
   bytes instead of a second request.
4. **Pre-baked skies.** Each HDR baked offline into a prefiltered `.env` (`Environment.bakeEnvironment` already
   exists); the HDR stays the fallback. Peak clamp and the sun rotation stay as they are.
5. **Shader warm-up.** Before `raceReady`: `scene.whenReadyAsync()` and a few hidden renders from the chase camera and
   the probe, with one off-screen instance of each effect (missile, explosion, tracers, shields, oil, mines, night
   lights) so their pipelines compile behind the loading screen. Same for the backdrop before it is shown. Checked on
   WebGPU (16-varying limit).
6. **Loading screen.** A real progress bar from the phase weights, map name and art, a hint line, a crossfade between
   backdrop scenes; online: "waiting for players" apart from the own load.
7. **(Optional) Web Worker** for placement / terrain (already DOM-free and seeded) if 1-2 are not enough.

## Status
Tracked below as packages land, with measured numbers.

### WP1 + WP2 (data part) landed: time-slicing and cached pure data

- `src/core/slicing.ts`: heavy builders are generators (`Sliced<T>`, yield at safe points, optional 0..1 progress). `runSync`
  (sim, probes, the sync APIs) and `runSliced(gen, Slicer, { onProgress, isCancelled })` (browser; `scheduler.yield()`, else a
  MessageChannel / `setTimeout(0)`; never rAF) give bit-identical results (`unit: time slicing ...`). Async builders that await
  assets (`buildScenery`, `buildCity`) take a `BuildPacing` and call `makePause(pacing)()`. Budgets: `MENU_SLICE_MS` 6 (backdrop,
  live graphics rebuild), `LOAD_SLICE_MS` 35 (loading screen). A superseded build throws `SliceCancelled` and frees what it made.
- Sliced: `Track.createAsync` (`prepareTrack`: terrain heights, boundary contours, solid placement, city layout; then the
  constructor, then the Havok wall boxes and obstacle shapes in slices), `placeSceneryGen`/`solidPlacementSliced`, `buildScenery`
  (templates, seating, chunk meshes), `buildCity` (buildings, props, blockades, streets, quay). The sync `new Track(...)`,
  `placeScenery(...)` keep their signatures.
- Cached in the shared `AssetLibrary` (`memo`): scenery placement per `placementKey` (map id + foliageDensity + grassDensity, at
  most 4 entries, read-only: `buildVegetation` seats copies), terrain heights in `trackData` (a Map keyed by map id). Boundary,
  city layout and solid placement were already memoised per map id at module level.
- Probe: `node scripts/run-ts.mjs scripts/probes/loadTiming.ts` (headless totals and the longest chunk between safe points).

### WP3 landed: prefetch
- `src/assets/mapAssets.ts`: per-map manifest (`mapAssets(map, g)`: sky `.ibl`, track/terrain/city texture sets, fir
  textures, scenery GLBs; 13-24 files, 9.5-14.8 MB per map, 39 files / 30 MB for all), `checkMapAssets` in `unit: load ...`.
  The lists mirror Environment / TrackMaterials / CityRender / SceneryMaterials / Scenery: change both.
- `src/assets/Prefetcher.ts` (browser only): high/low queue, dedupe, concurrency 2. High: hovered/focused map card,
  selected map, lobby map, the race being loaded. Low: 2 s after the menu or lobby is shown, every map. Paused while
  a race loads or runs. Textures and GLBs go through `AssetLibrary.fetchBuffer` (kept in memory); the sky `.ibl` warms
  the HTTP cache. `__game.prefetchStats()`.
- Textures are created from the fetched bytes (`AssetLibrary.createTexture`, Babylon's `data:<url>` + buffer form), so
  a race load requests nothing but the sky (a 304 in dev). Public files are served `no-cache` (not content-hashed): a
  static host should send a `max-age` for `/assets/`.

### Rest of WP5/WP6
- Warm-up compiles materials four at a time with yields, checks mesh readiness per mesh, then renders 3 hidden frames.
  Cars are built one per task.
- Backdrop map switch: canvas opacity dip (160 ms out on the old map, 260 ms in), instant with reduced motion; reset on
  hide (the race shares the canvas).

### Measured after v4 (2026-12-07, WebGPU, High, `__game.loadProbe()`, dev server)

| Event | Before | After |
|---|---|---|
| Menu map switch, longest task | 200-600 ms, 3-5 of them | 54-57 ms (Skyline 157 ms), one per switch |
| Race load (Pinewood / Canyon / Canal) | 1.7 s, three 400-540 ms tasks | 1.9 / 1.7 / 1.3 s, longest 305 / 222 / 248 ms (warm-up) |
| First race frames, work | 520 + 261 ms long tasks | <= 61 ms per frame |
| Restart | full rebuild | in-place reset, ~3-6 ms |
| Network during a race load | every texture (+ HDR decode) | sky only (304), no HDR decode |

Left: the longest load tasks are pipeline creation / texture uploads inside the warm-up renders (one render cannot be
split), and one ~120-150 ms task right after `raceReady`. The constructor part of `Track` (meshes, the heightfield
collider) is unsliced (~10-35 ms). Package 7 (worker) is not needed for now: placement is cached and sliced.

### Boot splash and pre-built menu backdrops
- `index.html` paints an inline splash (wordmark, CSS bar, status line) before any JS; `src/ui/bootSplash.ts` updates the
  status from `main.ts` and fades it out once the first backdrop scene has rendered >= 8 frames / 250 ms
  (`Backdrop3D.whenSettled()`), so the first-frame shader stutter happens under it. `?map`/`?race` boots hand over when the
  race is ready; failsafes at 30 s (module) and 40 s (inline). Havok and the AssetLibrary chunk load in parallel with the
  WebGPU engine.
- `Backdrop3D` keeps every built menu map (`cache`, LRU, cap by preset: low 2, medium 3, high/ultra 5; the shown scene
  is never evicted). After the shown map settles the rest build one at a time with `MENU_SLICE_MS`; a user pick cancels or
  promotes the background build. Parked scenes release their post-processing and get it back on show (3 frames rendered
  under the fade). `hide()` (race) still disposes everything; the menu rebuilds the shown map first, then the rest.
- Measured (WebGPU, High): all five menu maps built ~9 s after boot; switching to a built map ~0.55 s (the fade), no long
  task on revisits, one 70-250 ms task (under the faded canvas) the first time a parked map is shown. Memory with all five:
  ~500 MB unique textures (photo textures are shared across scenes by the engine's texture cache; `memoryReport()` counts
  them per scene, so its totals overlap) + ~170 MB geometry, JS heap ~470 MB.
- Boot preload (follow-up: the background builds still stuttered the visible menu): once the first scene settles,
  `main.ts` calls `Backdrop3D.preloadAll()` while the splash is still up. Every other menu map (up to the preset's cap) is
  built with `LOAD_SLICE_MS` and rendered 4 frames in place of the shown scene (only while the splash covers the canvas),
  then parked; the splash bar shows "Loading tracks n / 5". A pick or a hidden splash stops it and the normal background
  prebuild carries on. Leaving a race still frees everything; every return to the menu (after a race, a failed load, a
  `?map` boot) shows the splash again (`showBootSplash`) and runs the same settle + `preloadAll` under it (~6-8 s).
- Measured (WebGPU, High, dev): splash gone at ~7.2 s with all five maps built (preload ~4.3 s after the first settle);
  no long task after the splash, none on any map switch, first shows included (were 70-250 ms).
