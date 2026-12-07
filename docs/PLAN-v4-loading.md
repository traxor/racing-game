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
