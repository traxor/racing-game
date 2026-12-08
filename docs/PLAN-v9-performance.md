# Plan v9: consistent performance

Goal: every map runs at about the same frame rate on a given preset, with no stutters during a race. The goal is a
frame time the player can count on, more than the highest average. Three parts:

1. **Even out the maps.** Give each map a budget and tune the scenery, environment and terrain on each map until it
   fits that budget.
2. **Load everything up front.** Every map (Frostline included) fetches all its files and compiles all its shaders
   before `raceReady`, so the first missile, ice hole or tunnel entry costs nothing extra.
3. **Remove stutters and steady waste.** Objects built during play, buffers re-uploaded every frame, periodic spikes
   and per-tick allocations.

Contracts that stay as they are: the sim is deterministic and DOM-free, `npm run sim` stays green, and solid
placement (`EXPECTED_PLACEMENT`) only changes on purpose.

## 0. Where we are (measured 2026-12-08)

Setup for these numbers:
- `__game.benchmark(8)` and `passTimes(3)`, WebGPU, the **high** preset (4 cascades, probe every frame, mirror on).
- 2048x1536 (hardware scaling 0.5), player plus autopilot, no bots.
- **The Browser pane was hidden**, so fps was throttled: avg fps and the 1% low are not usable here.
- Draw calls, triangles and the CPU ms per pass compare fairly between maps. Test Oval was loaded with `?map`, the
  other maps with `app.startRace`.

| Map | Main render CPU (ms) | Draw calls | Triangles | Mirror (ms) | Probe (ms) | Shadow (ms) | Atmo depth (ms) | Load (ms) | Longest load task (ms) | Longest frame task (ms) |
|---|---|---|---|---|---|---|---|---|---|---|
| Test Oval | 4.6 | 541 | 0.56 M | none | 0.38 | 0.74 | 0.31 | 1949 | 262 | 50 |
| Sunset Canyon | 6.4 | 631 | 2.89 M | none | 0.45 | 0.78 | 0.51 | 2123 | 155 | 0 |
| Skyline Loop | 8.0 | 645 | 1.80 M | none | 0.82 | 0.83 | 0.92 | 2094 | 344 | **176** |
| Frostline Pass | 8.1 | 765 | **6.39 M** | none | 0.96 | **1.40** | 0.56 | **3044** | 367 | 0 |
| Pinewood Ridge | 12.2 | **853** | 4.58 M | 1.80 | **1.89** | 0.93 | 0.58 | 2861 | 267 | 0 |
| Canal Quarter | **15.6** | 791 | 2.71 M | **1.98** | 1.73 | 0.98 | 0.88 | 1579 | 180 | 0 |

What this shows:
- **There is a 3.4x spread in main-render CPU between maps** (4.6 to 15.6 ms). Scenes are draw-call (CPU) bound on
  WebGPU, so this is the gap to close.
- **The heaviest maps are the two with a water mirror** (Canal, Pinewood). In both, the mirror and the car probe cost
  about 3.5 to 4 ms together, and they show 1% lows near 1 fps (throttled, but the other maps did not show this).
- **Frostline has the most triangles (6.4 M) and the most shadow time.** The cause is 10.5k conifers at high, almost
  all of them non-solid decoration. It also has the longest load: warm-up 1.7 s, and the ice sheet and tunnel add
  shader variants.
- **Skyline had one 176 ms long task during the race frames.** Find it (WP2).
- **Even the empty oval costs about 540 draws**, a fixed cost every map pays: cars, CSM cascades, probe, motion mask,
  post. Lowering this floor helps every map at once (WP3).

The scenery survey (`scripts/probes/foliage-counts.ts`, high) shows the causes per map:
- **Pinewood:** 45.8k grass, 10.7k fern, 8.8k tall grass, 5.5k flowers and 4.8k conifers, in 13 rules.
- **Frostline:** 10.5k conifers and 1.4k scrub, in 13 rules.
- **Canyon:** 11k scrub and 12k grass.
- **Canal and Skyline:** no foliage, but 500k-triangle terrains (resolution 501, though both maps are flat) and about
  550 buildings each.
- **Water mirror:** Pinewood (lake) and Canal (canals and harbour) only. Frostline's lake is under ice and has no
  mirror.

Nothing scales per map today. There are no per-map graphics budgets and no adaptive quality: a map's cost is whatever
its data adds up to.

### Pre-loading status

The asset side is already correct for Frostline:
- `mapAssets()` lists its sky (`snow_field_2k.ibl`, which exists), the alpine ground sets (`snow_02`, `cliff_side`),
  the fir textures and the rock, shrub and dead-tree GLBs.
- The menu idle sweep (`App.scheduleIdlePrefetch`) walks `MAPS`, which includes `FROSTLINE_PASS`.
- `checkMapAssets(ALL_MAPS)` covers it in `unit:`.

**What is not pre-loaded is the compile and first-use work for features new with Frostline and the v7 weapons.**
`RaceSession.warmUp` builds templates only for the 4 missile looks and oil, spikes and mine. It misses:
- **Ice-hole effects** (`IceHoleFx`: thin-instance pools created at count 0), the `iceBurst` and `splash` particles,
  and the under-ice water variant of an opened hole.
- **The tunnel reverb impulse.** `AudioSystem.setTunnelMix` renders the convolver impulse on the main thread the first
  time a car nears the tunnel: a stutter at the tunnel mouth on every first lap.
- **Missile trail particles** (`missileFlame`, `missileSmoke`); burst particles for flares, deploy puff, puncture and
  shield; the gatling tracer and spark pools (count 0 at warm-up); the barrier (3 materials and 9 boxes plus a Havok
  body built per deploy).
- **About 60 audio cues that are not in `RaceAudio.PRELOAD`.** They render synchronously at first `play()`:
  gatling, darts, hornet, oil, spikes, barrier, mine, shield, ram, flare, lock, missile warning, puncture, repair,
  heavy landing, scrape, wreck fire, far explosions, finish, best lap.
- **AI shared caches.** Racing line, wall limits, ramp plan, hazard grid and speed profiles are built on the first bot
  ticks during the countdown, not during loading.

## Targets (acceptance)

Measure with `__game.perfSweep()` (WP0) on a visible pane, uncapped where possible, on the medium and high presets:

- **Spread between maps:** main-render CPU ms and p95 frame time within **±15% of the median map**. The cheapest map
  (oval) may sit lower. No map's draw calls above **1.2x the median**.
- **Smoothness:** **no frame long task over 50 ms** after `raceReady`, on any map, in a 60 s race with 7 bots and every
  item used at least once (scripted). 1% low at least **0.7x avg fps**.
- **Load:** all six maps load with the longest load task at **≤ 300 ms**. Frostline's warm-up at **≤ 1.2 s**.
- **No first-use compile:** after warm-up, `engine` shader-compile count and new `AudioBuffer` renders stay at **0**
  during the race (counted by WP0's hooks).

## Work packages

Order: WP0 first (it is the ruler); then WP1 and WP2 (stutters, independent of each other); then WP3 (lowers the
floor for everyone); then WP4 (equalise per map against the new floor); WP5 last. WP6 can run any time.

### WP0: Measuring tools and budgets

1. **`__game.perfSweep(opts)`** (browser, `src/debug/perfSweep.ts`): loads each map in `MAPS` with a fixed setup
   (preset, resolution, 7 medium bots, autopilot player, fixed `gridSeed`). For each map it runs `benchmark` and
   `passTimes`, plus a scripted "everything" pass that gives the player every item and fires it. It returns one table
   like section 0 and copies it as markdown.
2. **First-use counters.** Count during the race (after `raceReady`):
   - shader compiles: wrap `engine.createEffect` or watch `onEffectCreated` / a pipeline-compile hook;
   - new materials, meshes and particle systems (`scene.onNew*Observable`);
   - `SfxPlayer.renderCue` calls;
   - long tasks (reuse the `LoadProfiler` observer and keep it on through the race in debug).

   Expose them as `__game.perfCounters()`.
3. **Headless budget check, `budget:` in `npm run sim`.** It needs no GPU. For each map at medium and high
   `GraphicsConfig`, it measures:
   - visible scenery instances and visible chunk-groups (draw groups) from 12 fixed camera points along the racing
     line, with the real visibility rules;
   - city chunk meshes in view;
   - terrain triangles;
   - shadow casters within `casterRange`;
   - mirror and probe render-list sizes.

   It asserts each against a table in `config/tuning.ts` (`TUNING.perfBudget`). This catches a map that drifts over
   budget when someone edits its data. Reuse `foliage-counts.ts` and `cityLayout.ts` logic.
4. Record the baseline table (visible pane) in this doc before any change.

**As built (WP0):**
- `src/debug/perfCounters.ts`: `installPerfCounters(scene)` returns `{ reset, read, dispose }`. App starts it at
  `raceReady` (offline and online) and drops it with the session. `__game.perfCounters()` reads (null before a race is
  ready), `__game.perfCounters("reset")` restarts. It counts shader compiles (Babylon 9 has no engine effect observable,
  so it wraps `engine.createEffect` and counts first sightings of an Effect; first 20 names kept), new materials / meshes
  / textures (`scene.onNew*AddedObservable`), new particle systems (count diff per frame), audio cue renders
  (`sfxStats.renders` in `SfxPlayer.buffer()`), long tasks (count, max, 10 longest with timestamps) and frame times
  (worst, over 33 / 50 / 100 ms), `lightDirtyMarks` (wraps the prototype owning
  `_markSubMeshesAsLightDirty`, restored on dispose) and `dirtyPrepares` (wraps every material prototype owning
  `isReadyForSubMesh`, counts calls with `materialDefines._isDirty`, top 10 by material name + `_are*Dirty` flags),
  both also per second (`lightDirtyPerSec`, `dirtyPreparesPerSec`; sweep columns "light-dirty/s" and
  "dirty prepares/s"; target about 0 in steady driving). It sits on the App-level `GameWindowApi` like `loadProfile`, not on `DebugApi`.
- `src/debug/perfSweep.ts`: `await __game.perfSweep({ maps?, seconds = 15, bots = 7, weapons = false })` on a visible
  pane. Per map: `startRace` (3 laps, medium bots), wait for race + counters, `loadProfile`, reset counters,
  `benchmark`, `passTimes(3)`, counters; with `weapons` it also gives the player every item and fires it, then reads the
  counters again. It compares the `/assets/` URLs in the resource timings with `mapAssets` (misses = fetched but not in
  the manifest; files already fetched before the load, e.g. by the idle prefetch, leave no entry, so run it after a
  hard reload for a cold view). Returns `{ rows, markdown }` and logs the markdown with `console.info`. Pass groups are
  summed by name: mirror = mirror|reflection|water, probe, shadow, atmo depth = depth maps.
- `src/debug/budgetChecks.ts`: `budget: <map>` suites (registered in `unitChecks.ts`, so `npm run sim -- budget -v`
  prints every number) and `unit: budget helpers`. Per map at medium and high it takes 12 camera points along the track
  centre line and counts, with the real distance rules (`sceneryGroups` / `scenerySample`, additive exports at the end
  of `Scenery.ts`; city chunks mirror `CityRender`'s 100 m cells and 800 m building range), the maximum over the points of:
  scenery instances and draw groups drawn, city meshes and buildings in range, terrain triangles and shadow casters
  (scenery casters drawn near within `casterRange`, plus buildings in range). No frustum model (every direction counts)
  and no GLB-based placement filter, so these are upper bounds that compare maps with each other. Asserted against
  `TUNING.perfBudget[preset]`, initially the max over maps x 1.05 (WP4: tightened, plus a per-map table
  `TUNING.perfBudgetByMap`, each map's own maxima x 1.05, which `budget:` uses where a map has an entry).

  | Preset | Metric | Max over maps at WP0 | Where | After WP4 | Where |
  |---|---|---|---|---|---|
  | medium | scenery instances / groups | 8429 / 148 | Pinewood / Frostline | 7239 / 148 | Pinewood / Frostline |
  | medium | city meshes / buildings | 109 / 559 | Skyline | 109 / 559 | Skyline |
  | medium | shadow casters | 1315 | Frostline | 983 | Frostline |
  | high | scenery instances / groups | 19284 / 187 | Pinewood / Frostline | 15911 / 186 | Pinewood / Frostline |
  | high | city meshes / buildings | 114 / 586 | Skyline | 114 / 586 | Skyline |
  | high | shadow casters | 1857 | Frostline | 1381 | Frostline |
  | both | terrain triangles | 500000 | Canal, Skyline | 500000 | Canal |

### WP1: Load everything before `raceReady`

1. **Warm-up templates for every effect that can appear in a race** (`RaceSession.warmUp` step 1):
   - Every particle spec through `Particles`, not only the constructor prewarm list: missile trail
     (flame and smoke), flare, deploy puff, puncture, shield, ice burst, splash, repair, sparks. Better: one
     `Particles.warmAll(pos)` that builds each spec once below the world.
   - Thin-instance pools (`GunFx`, `IceHoleFx`, pickup boxes) at count ≥ 1 during warm-up, then back to 0, so the
     `THIN_INSTANCES` variant is the compiled one. Confirm the define in Babylon source first.
   - Barrier visual (`buildBarrierMesh`) and, on Frostline, one ice hole in each phase (crack, open, freezing) with its
     rim, floes and under-ice water.
   - Night maps: the effect light pool active once (it is already compiled both ways for the tunnel lights; check it
     for explosions and muzzle flash).
   **As built (effects warm-up, step 1):** `warmUp` fills the missile (`prefillMissilePool`: 4 / 2 / 8 / 6 for
   missile / tail-gunner / hornet / dart) and barrier (`prefillBarrierPool`) pools, shows one of each far below and
   releases them to the pools afterwards (nothing disposed). `Particles.warmAll(far)` starts one system of every pooled
   spec (explosion layers, pickup, repair, impact sparks, splash, flare, puncture, shield, ice, the 3 deploy-puff tints
   and the trail flame and smoke of each of the 4 trail scales) emitting a few particles, so update and render shaders
   (and WebGPU pipelines) compile; `prefillTrails(far)` (after a yield) builds the extra trail records (2 / 1 / 6 / 3);
   `Particles.endWarm()` parks them all in their pools. `GunFx.warm` parks one instance in each pool, and
   `IceHoleFx.warm` shows a cracking, an open and a freezing hole far outside the map (rim and floe meshes at count
   above 0); `endWarm()` of both in `warmUp`'s `finally`. Babylon source: `THIN_INSTANCES` is a per-frame define
   (`PrepareDefinesForFrameBoundValues(..., mesh.hasThinInstances)`), and `hasThinInstances` is `thinInstanceCount > 0`:
   a pool at count 0 compiles only the non-thin variant, which is why the count has to be raised during warm-up. Pickup
   boxes add their instances at construction (count above 0 on every map with boxes): nothing to do there. A thin-instance
   mesh at count 0 is drawn once as a plain mesh at the origin, so `GunFx` and `IceHoleFx` now hide their meshes while
   empty (`isVisible`) and skip the matrix upload while empty.
2. **Audio.** Prerender every cue the map can play, sliced over the load (`runSliced`): every weapon cue, surface cues
   for that map's surfaces, the race-flow cues. Build the tunnel convolver and impulse at load on maps with
   `tunnels`. Create one spare `EngineVoice` per class in the race up front and reuse it (see WP2.6).
3. **AI caches.** Build the racing line, speed profiles for every class in the race (undamaged), wall limits, ramp plan
   and hazard grid in a load phase ("Preparing opponents"), not on the first ticks. The sim must give the same results.
   It only moves the work earlier.
4. **Manifest drift check.** In the browser, `perfSweep` also records `performance.getEntriesByType("resource")`
   during each load. Raise the buffer first with `performance.setResourceTimingBufferSize(1000)`. Any `/assets/` URL
   not in `mapAssets(map)` is reported as a manifest miss. This guards the hand-mirrored list in
   `assets/mapAssets.ts` when new files are added (snow and ice textures in a later version, for example).
5. **Frostline load time.** The ice sheet, tunnel and tunnel light map add up to a 3.0 s load. Profile the `track`
   (384 ms) and `warmup` (1673 ms) phases. Split the tunnel light-map bake into slices like the lamp light map, and
   cache it in `AssetLibrary` (it is pure data from the map), so the menu backdrop pays for it once.
   *As built (item 5):* headless Frostline steps are small: `prepareTrack` 340 ms cold (already sliced, 35 ms warm via
   the data cache), Track ctor 30-60 ms (terrain 5-25, ice sheet 4-18, tunnel 3-16 with colliders), light-map bake
   28 ms; none is a long task, so only the bake got slices (`bakeTunnelLightMapGen`, `tunnelLightMapForGen`, same
   module cache keyed by map id and resolution; the sync forms run the generator, a unit check proves bit-identity).
   The race bakes it sliced inside `buildScenery`; the menu backdrop does not use it (it builds no tunnel light), so
   the cache pays on a restart of the map. Most of the 1.7 s warm-up is shader compiles, not a headless cost: step 3b
   now calls `isReady` once per (material, mesh kind) instead of for every mesh (only the light list differs from
   step 3). `updateTunnel` and `Snowfall.update` pass per-car / camera `nearest` hints and `Snowfall` no longer
   builds `toView` arrays. Measure the warm-up in the browser to confirm.
6. Acceptance: `perfCounters()` shows 0 compiles, 0 new materials and 0 cue renders in the scripted "everything" race
   on all maps.

### WP2: Stutter fixes (spikes)

Ordered by likely impact.

1. **Skyline's 176 ms frame task.** Reproduce with the long-task observer on through the race. Likely candidates:
   - a first-use compile (neon or aviation light, headlight spot variant, wet look);
   - the water or city caster sawtooth (2.4).

   Fix whatever it turns out to be.
2. **Projectile and particle pooling.**
   - `HomingMissile` / `DartRocket` / `MissileVisual`: a pool of missile visuals per kind, with shared materials per
     kind (created once per scene) and meshes enabled and disabled instead of built and disposed.
     `MeshBuilder.CreateCylinder` per projectile goes away.
   - `Particles`: a small pool per spec (explosion, trail, burst). Reset and restart instead of
     `new GPUParticleSystem` per burst. Precompute the spec objects once (no `Vector3` per call).
   - Barrier: pooled visual plus a reused Havok body (disable/enable instead of create/dispose).
   - Online replicas use the same pools.

   **As built (pooling):**
   - `MissileVisual.ts`: per scene and kind, shared `missileBody` / `missileGlow` materials and a free list of visuals
     (`acquireMissileMeshes` / `releaseMissileMeshes`; `Projectile.dispose` and `MissileVisual.dispose` release). A
     replica visual starts its trail on the first `setPose` (a pooled nozzle only has a world position once posed).
   - `Particles.ts`: every one-shot is a `Kind` (precomputed spec, free list). A burst takes a system (back into the scene
     with `addParticleSystem`), moves its own emitter `Vector3`, sets the per-use numbers on the system or on its box
     emitter (direction, extents, size and power for scaled explosions, splash power), starts, and `park`s it (stop,
     `removeParticleSystem`, so an idle pooled system costs no update or draw) after life + 0.5 s. Trails are pooled
     per scale as records (flame + smoke + proxy emitter + stable handle). `reset()` is not used: it releases the GPU
     buffers, and a finished system has no live particle left. `setGpu` drops every pool and warms again.
   - Barrier: the visual only is pooled (shared materials, nine boxes under a holder node). The Havok body is still
     created and disposed per barrier: reusing a body would change Havok's body order and could change the sim.
   - `HazardFx.sync` reuses its id set; `GunFx` / `IceHoleFx` skip uploads and packing while empty; `offlineHazards`
     reuses its mark and view records; `HomingMissile.update`, `DartRocket.update` and `blast.ts` use scratch vectors and a
     reused `PhysicsRaycastResult` (`raycastToRef`), with the same arithmetic in the same order.
3. **AI speed-profile cache.** `ai/SpeedProfile.ts` recomputes the whole profile with a 40-step bisection per corner
   for every new rounded `aLat`, and the cache grows without limit.
   - Quantise `aLat` to a few steps (5 grip bands are enough for the bot's job).
   - Precompute those bands at load (WP1.3).
   - Use a numeric key instead of the template string built per bot per tick.
   - Bound the cache.

   Keep it deterministic. The `ai:` and `balance:` suites must stay green; retune if the bands shift pace.

   *As built (WP1.3 + WP2.3, `ai/SpeedProfile.ts`, `ai/prime.ts`).* Measured before: a pinewood 8-bot pack race computed 323
   profiles in 90 s of race (175 ms in total, ~1 ms each, one per new rounded `aLat`), 8 of them (148 ms) on the first tick
   with the racing line; skyline 256 profiles. Now only a coarse grid is ever computed (`GRIP_BAND` 1 m/s^2 x `FEAR_BAND`
   0.1, one profile per line, class and grid point; a numeric `Map` key, bounded by the grid) and `speedProfile` returns the
   bilinear blend of the surrounding grid profiles (within 1% of the exact one, never above it; bots keep their own small
   grip / fear differences: plain rounding to bands flattened them and flipped the pack-race jam metric). A bot's blend
   lives in its `ControlMemory.profile` slot (no allocation per tick). Priming: `primeBotCaches(track, bots)` runs in the
   session's load (the "cars" phase, sliced in the browser, `runSync` headless and on the server, which builds its race
   through `RaceSession`): racing line, hazard grid, ramp plan, corners, wall limits, the grid profiles under every grip a
   bot reaches undamaged (table grip down to `gripMin`) and each bot's `Combat.prime` (spots, boost-clear map, pad worth,
   ramp lip speeds, keyed by the profile request so a skill reset keeps them). Result (measured with a 0.5 m/s^2 grid, the final 1.0 grid computes fewer): 48 grid profiles at load
   (~30 ms), 10 later (damaged grip only), worst first-race tick 148 -> 12 ms; `perf:` bot cost max per tick 17.7 -> 0.5 ms. Per-tick closures removed in `Combat`
   (box search) and `Tactics` (hazard prune).
4. **Spread periodic work over frames instead of bunching it.**
   - `Scenery` visibility runs over all chunks every 8 frames. Change it to 1/8 of the chunks every frame
     (round-robin), and spread shadow-caster add and remove over frames (a queue with a per-frame limit).
     `rebuildFar` uploads only the changed super cell.
   - Water mirror: the render-list cache is cleared every 600 frames and rebuilt in one frame. Make it incremental:
     rebuild by chunk as the camera moves.
   - `CarReflectionProbe.refreshList`: every 0.5 s it scans all of `scene.meshes`. Keep the list of infinite-distance
     meshes from load and update by chunk events.
   **As built (WP2.4):** `Scenery` and `CityRender` visit 1/8 of their chunks / items per frame (`scenery/roundRobin.ts`:
   `sliceRange`, every item once per cycle; a camera move above 40 m in a frame, a teleport, does a full pass at once).
   Shadow caster add/remove goes through a queue (8 ops per frame, the hysteresis kept); the queued-triangle stat is kept
   incrementally; `rebuildFar` copies through per-group views made once (no subarray per call) and only for cells whose
   far set changed. Water mirror (WP3.5 too): `mirror.renderList` is a maintained array (decided when a mesh is added,
   re-decided round-robin over about 2 s, removed on dispose) instead of a predicate over every scene mesh and a
   cache cleared every 600 frames. `unit:` "scenery round-robin visibility schedule".

5. **Skid marks.** Upload only the dirty range (`updateVerticesData` with an offset, or a ring buffer with two ranges)
   instead of the whole 3000-segment colour buffer every frame for 12 s after a slide. Fade in the shader from a
   per-segment birth time, so the CPU fade loop and colour upload go away.
6. **Audio during play.** Reuse `EngineVoice` worklet nodes (a pool of 4, reassigned by `pickEngines`) instead of
   creating an `AudioWorkletNode` when a car enters the nearest three. Pool the one-shot node chains for the
   most-played cues (impacts, gatling).

   *As built (audio package, WP1.2 + WP2.6 + audio part of WP6):* `RaceAudio.prepare()` (awaited by `RaceSession` in the
   new load phase `audio`, "Mixing sound") renders `raceCueList(map)` (`audio/sfx/raceCues.ts`: the registry minus menu
   cues, ambience cues and beds, filtered by terrain / frozen lake / ice lane) in 8 ms slices through
   `SfxPlayer.preload`, builds the tunnel convolver and impulse (`AudioSystem.prepareTunnel`, cached) on maps with
   tunnels and warms 6 spatial engine voices (`engine/EnginePool.ts`: 3 active + 3 spares for the crossfades; a voice is
   re-profiled with the worklet's `profile` message and parked off the graph when idle; `enginePool.grown` in
   `__game.audioStats().race` must stay 0). All cue renders are synchronous pure JS (no OfflineAudioContext), about
   1.2-1.5 s CPU per map on first load, cached per AudioContext for later races. `SfxPlayer` reuses its
   gain / lowpass / panner chains (free list per bus and spatial kind) and compacts `voices` in place; loops and engine
   voices skip `setTargetAtTime` when the value moved less than 0.1%; the per-frame allocations in `RaceAudio` are gone.
   `console.info("[audio] prepared ...")` reports the CPU spent.
7. **Car probe texture swap.** `CarReflectionProbe` sets `reflectionTexture` (plus intensity, clear coat and
   roughness) on 3 materials of every other car twice per probe render. This marks them dirty every frame on high.
   Draw the other cars into the probe with a shared stand-in material or a render-list override instead, so the
   materials are not touched per frame.

   *As built:* `CarModel.setProbeOverride(rt, standIn)` builds one plain PBR stand-in per probe material (paint, glass, rim:
   same colour reference, metallic / roughness / clear coat / intensity mirrored, no flake plugin, reflects the 4 px
   cube) and registers it with `cube.setMaterialForRendering(mesh, alt)` for every other car's meshes at activation.
   The live materials keep `reflectionTexture = cube` for good; `applyEnv` / `setTunnelDark` only assign changed values.

### WP3: Lower the fixed cost for every map

1. **Count the oval's 541 draws by pass**: main, 4 CSM cascades, probe ×6 faces, motion mask, SSAO prepass, depth. The
   cars are procedural with many sub-meshes (body, glass, lights, wheels, brakes, mounts), drawn in every pass.
   - Merge each car's static parts per material at build time (`Mesh.MergeMeshes` with `multiMaterial`, or one
     merged mesh per material). Wheels stay separate.
   - Give the shadow, probe and motion-mask passes a low-detail car (body box and wheels).
   - Expect most of the floor to go here.

   *As built (3.1):* the body was already one merged mesh per material (7 static meshes) plus 4 x 4 wheel meshes = 23
   draws per car for every class, before and after. Nothing else is rigidly attached and static (tyre / rim / disc /
   caliper move with suspension and steer; the mounts are disabled nodes). The saving is in the shadow pass: rim, disc,
   caliper, glass, lights and exhaust meshes carry `metadata.noShadowCaster` and `Environment.addShadowCasters` skips
   them, so each CSM cascade draws 6 meshes per car (paint, trim, 4 tyres) instead of 23.
2. **Shadows.**
   - Give far cascades a `refreshRate` (cascade 3 and 4 every 2nd frame; CSM allows per-cascade settings, else freeze
     and refresh the far cascades on a timer).
   - Exclude low-relevance casters from far cascades (small rocks, bushes).
   - Cap shadow-caster count per map in the budget (WP0.3).

   *As built (3.2):* Babylon 9's CSM renders one layered map, so there is no per-cascade refresh, and freezing the casters'
   bounding info would need map-wide bounds (deeper light-space range, softer depth precision), so neither is done.
   Only the low preset sets the shadow map `refreshRate = 2`; the small car parts are dropped as casters (see 3.1).
3. **HUD.** The full-screen GUI texture redraws almost every frame: minimap car dots, the gate pulse, tach segments,
   speed text.
   - Move the minimap to its own small `AdvancedDynamicTexture`, or draw the car dots as meshes over a static map
     texture, so the road path is not stroked every redraw.
   - Set `renderAtIdealSize`, so the GUI rasterises at 1080p, not at 2048x1536.
   - Run the gate pulse at 15 Hz.
   - Gate the damage diagram's per-frame string key.
   - *As built (HUD):* `renderAtIdealSize = true`; the minimap draws its static layer (boundary, road, bridges, tunnels,
     start line, pads) once into an offscreen canvas and redraws only gate ring, hazards, pickups and cars, at most 30 Hz
     (`ui/hud/redrawThrottle.ts`), gate pulse 15 Hz, no per-car allocation. Damage diagram: quantised numeric change
     detection in reused `Float32Array`s (pulse in 6 steps = 15 Hz), strings only on change. `Hud.updateItems`: primitive
     comparisons, no per-frame arrays/strings. `RaceSession.hudState()` fills one reused object (Hud and audio read it
     synchronously). Skid marks (WP2.5): see below.
   - *As built (skid marks):* fade runs on the GPU. The colour attribute holds (birth, intensity, kind); the
     `MarkMultiplyPlugin` vertex code derives tint (uniforms) and faded alpha from a time uniform. Only the ring slots
     written in a frame upload (`effects/ringRange.ts`, at most two ranges) through `VertexBuffer.updateDirectly`, which
     bypasses `Geometry._notifyUpdate`: `mesh.updateVerticesData` marks the material's attributes dirty every call
     (effect re-prepared every frame). No new varyings.
4. **Babylon flags.** Set `scene.skipPointerMovePicking = true` and `autoClear = false` where the sky covers the frame.
   `material.freeze()` the static track, terrain, scenery and city materials once warm-up is done; plugin materials
   with live uniforms (wind, night) stay unfrozen or use `markDirty` on change. Check `blockMaterialDirtyMechanism`
   during the per-frame updates of many materials.

   *As built (3.4, part):* the race scene sets `skipPointerMovePicking`, `skipPointerDownPicking`, `skipPointerUpPicking`
   and `constantlyUpdateMeshUnderPointer = false` (nothing picks). `autoClear` and `material.freeze()` are not done here.
5. **Atmosphere depth filter.** `skipLowPlantsInDepth` runs a regex on every active mesh name, every frame. Tag the
   meshes once at build time (a `Set` or a metadata flag) instead.
   **As built:** `skipLowPlantsInDepth` caches the regex result per mesh in a `WeakMap` (first sight only).

### WP4: Even out the maps

Re-measure after WP3, then tune each map's data until it fits the budget. Each map gets a short "cost card" in this
doc: before and after numbers.

Rules:
- Change **non-solid** decoration first (no change to colliders, `EXPECTED_PLACEMENT`, AI or physics).
- Keep each map's look: fewer and larger instances, fewer kinds, shorter distances in the background, never a bare
  roadside.

Per map (starting points; the numbers come from WP0):

- **Canal Quarter** (most expensive CPU):
  - Water mirror: shorter `MIRROR_MAX_DISTANCE` on city maps (the canals are narrow), refresh every 3rd frame on high,
    and a mirror render list without building facades past 150 m. The sky and a fog tint stand in.
  - Terrain: 501×501 on a flat map. Drop to 251, or build the terrain in tiles so the flat interior is coarse and
    only the canal banks are fine. Check that `heightAt` and colliders keep the canal edges.
  - Merged facade meshes per chunk: check the chunk count in view against Skyline. Consider 200 m chunks for the
    old-town lots.
- **Pinewood Ridge** (most draws):
  - Fewer low-plant kinds per chunk. Grass, tall grass, flowers and fern are 4 draw groups per fine chunk.
    - Merge flowers into the grass mesh as a colour variant.
    - Lower fern density (10.7k is about 2x what is visible).
    - Cut the 6000/ha meadow band to about 4000/ha, with larger tufts.
  - Combine the two conifer rules into one draw group where they overlap.
  - Mirror: the same distance and refresh limits as Canal. Leave out terrain beyond the lake shore.
- **Frostline Pass** (most triangles and shadow):
  - Non-solid conifers: 65/ha and 38/ha bands → about 40/ha and 25/ha, with larger scale.
  - Switch to far impostors earlier, and keep background firs out of the CSM caster set.
  - Count the triangles of the tunnel tube, ice sheet and snow-capped tree variant; cut tessellation where it is
    not seen.
  - Check the cost of `SnowCoverPlugin` per material.
- **Skyline Loop:** terrain 501 → as for Canal; check neon and aviation light counts (183 towers each get an
  aviation light). Then lower the atmosphere depth cost (0.92 ms, the highest; city depth is heavy).
- **Sunset Canyon / Test Oval:** under budget. Leave them alone, or give the oval a little more scenery so it is not
  an outlier on the cheap side (optional, not a goal).

If a map still cannot meet the budget after data tuning, add `MapDefinition.perf?: { foliageScale?, grassScale?,
drawDistanceScale?, mirrorRatioScale? }`. It multiplies the preset values for that map only, in `resolveGraphics`.
Keep the factors near 1. The `budget:` check passes for each map with its factors applied.

#### Cost cards (WP4 data pass, headless `budget:` numbers; the browser sweep is the lead's)

Max over 12 camera points, upper bounds without a frustum model. Only non-solid decoration and terrain resolution changed;
`EXPECTED_PLACEMENT`, AI, balance and physics results are unchanged.

| Map | Metric | Medium before | Medium after | High before | High after |
|---|---|---|---|---|---|
| Frostline Pass | scenery instances | 7200 | 5259 | 11033 | 8046 |
| | draw groups | 148 | 148 | 187 | 186 |
| | shadow casters | 1315 | 983 | 1857 | 1381 |
| | terrain triangles | 156800 | 156800 | 156800 | 156800 |
| Pinewood Ridge | scenery instances | 8429 | 7239 | 19284 | 15911 |
| | draw groups | 140 | 140 | 172 | 172 |
| | shadow casters | 805 | 805 | 1072 | 1072 |
| Skyline Loop | terrain triangles | 500000 | 320000 | 500000 | 320000 |
| | city meshes / buildings | 109 / 559 | 109 / 559 | 114 / 586 | 114 / 586 |
| Canal Quarter | terrain triangles | 500000 | 500000 | 500000 | 500000 |
| Sunset Canyon, Test Oval | all | unchanged | | | |

- **Frostline:** the two non-solid conifer bands 65 -> 40 /ha and 38 -> 25 /ha, scale ranges up by about 10% (1.0-2.2,
  0.8-1.55). Draw groups are per kind x chunk and same-kind rules already share a group, so merging rules gains nothing;
  trimming pebbles' range changed 1 group, so it was left alone. The caster set is chosen per kind x chunk
  (`KIND_RULES.shadow`), so a per-rule `castShadow` would need the placement to carry the rule; not done. What is left in
  the caster count is mostly the solid conifers near the road (30/ha).
- **Pinewood:** fern 600 -> 350, flowers 1500 -> 1000, meadow 6000 -> 4500 /ha with tufts 15% larger (0.92-1.5).
  Instances only: the group count stays (chunk x kind) so the real draw count is unchanged; fewer vertices and
  instances per draw.
- **Skyline:** terrain 501 -> 401 (`scripts/probes/terrainResolution.ts`: max `heightAt` difference 0.96 cm on and near
  the road, 0.92 cm over 40k random points; 251 gave 3.2 cm, 334 1.4 cm, 301 1.3 cm, 451 1.0 cm, so none of those
  qualified). `npm run sim -- skyline` output is identical apart from timings.
- **Canal:** stays 501: 251 differs by up to 198 cm, 334 by 191 cm, 401 by 142 cm (the canal channels and quays).
- **Budgets:** `perfBudget` is the new max x 1.05; `perfBudgetByMap` holds each map's own maxima x 1.05.
- **Look to check in the browser:** Frostline mid-distance forest density from the road (50-260 m band), Pinewood
  meadow edge and fern clumps under the trees, flower patches.

### WP5: Adaptive quality (optional, behind a setting)

For frame-time consistency on weaker machines, add `GraphicsConfig.dynamicResolution` (default on for low and medium).
It is a governor in `app/RenderScale.ts`:
- **Input:** the frame time from `FrameClock` (GPU time where WebGPU timestamp queries are available).
- **Action:** adjust the hardware scaling in small steps (±5%, between `renderScale` and 0.7× it). Step down after
  0.5 s over budget, step up after 3 s under budget, so it never oscillates. The budget is the display's frame time
  at vsync.
- It never touches scenery or anything the sim sees. It is purely visual and needs no `sim` change.
- HUD readout in `?netstats`-style debug.

**As built:** pure governor `app/dynamicResolution.ts` (median of 30 frames, down at >= 1.15x vsync interval at most
every 0.5 s, up after 3 s of headroom, 3 s block after a step down, 2 s warm-up, paused/hidden frames ignored), fed by
`App.frameBody` with the `FrameClock` period as the budget. Presented frames can never be shorter than the vsync
interval, so the app sets `upRatio` 1.05 ("holding vsync" counts as headroom) and a failed step up doubles the next
wait (3 s up to 24 s). Applied by `RaceSession.setDynamicScale` through `applyRenderScale` (with FSR the factor scales
the canvas under the FSR pipeline). `?off=dynres`; `__game.dynRes()`; no HUD readout. `FrameClock` now keeps a sorted
window (no per-frame allocation).

### WP6: Per-tick and per-frame allocations (steady GC pressure)

Low impact each, but together they cause GC pauses during long races:
- `RaceSession.tick`: `controls.map`, `inputs.map`, `[...weapons]`, closures, `{...NEUTRAL_INPUT}`.
- `RaceManager.update`: `justFinished` and `prev` objects, plus an unhinted `track.nearest` per car per tick. Pass the
  hint from `Traffic.capture`, which already does a hinted nearest per car, and share the result.
- `HomingMissile.update` and `blast.ts`: temporaries, the allocating `pe.raycast`, `carOnSegment`.
- Per frame:
  - `hudState()`: a 40-field object, plus `slice` and spread-min of laps;
  - `Hud.updateItems` strings;
  - `DamageDiagram` key strings;
  - `offlineHazards` arrays, and the `HazardFx.sync` `Set`;
  - `Car.applyRenderPose` array literals;
  - `FrameClock` `[...samples].sort` (keep a sorted ring);
  - `pollGamepad` spread;
  - `Vector3.Up()` and friends per car;
  - `Minimap` `{x, y}` per car.
- Tunnel and snow maps: `updateTunnel` and `Snowfall.update` do an unhinted `nearest` per car (plus the camera) per
  frame. Reuse the per-car hint.
- Audio: per-voice option objects, `new Set` and `vel` objects per projectile in `updateProjectiles`.
- `GunFx` and `IceHoleFx`: skip `thinInstanceBufferUpdated` when nothing changed.

*As built (WP6 leftovers):* `RaceSession.tick` reuses `lastInputs` / an engine-throttle buffer, a per-slot `held` input
object (`racerInput`), one frozen countdown-hold input and a reused weapon snapshot array (same order); `checkFinish` has no
`map` / `filter`; `homingOn(weapons, car, out?)` takes a reused array. `RaceManager.update` reuses `justFinished` and the
`prev` position, passes a per-car waypoint hint to `track.nearest` (falls back to the full search past 25 m, like
`Traffic.capture`) and `position(car)` is O(1) from ranks recomputed lazily after any progress change. `pollGamepad` is a
plain loop. New `perf: heap allocation per tick` check (`aiScenarios.ts`, 8 bots, combat, 600 ticks; `scripts/sim.mjs` exposes
`gc`): about 640 KB/tick before, 630 KB/tick after. The rest is Havok wire types (~150 KB/tick), `cornerSpeed` in the bot
speed profile (~138 KB/tick, src/ai) and Vector3 temporaries in `Car.update`; the bound is 1 MB until those go.

Check: Chrome performance recording of a 60 s pack race shows no major GC over about 5 ms. A `perf:` sim check
measures allocations per tick with `process.memoryUsage().heapUsed` deltas, given `--expose-gc` in the sim script.

## Results (2026-12-08, all WPs merged)

Browser `perfSweep({ seconds: 8, bots: 7, weapons: true })`, medium preset, WebGPU, hidden pane (fps and p95 are
throttled and the sim ran alongside; draws and CPU ms per pass are the comparable columns):

| Map | Draws | Main ms | Shadow ms | Probe ms | Mirror ms | Longest load task | Compiles after ready (race / weapons) |
|---|---|---|---|---|---|---|---|
| Test Oval | 1257 | 10.6 | 1.4 | 1.2 | - | 210 | 0 / 0 |
| Pinewood Ridge | 1299 | 10.7 | 1.4 | 1.3 | 0.9 | 311 | 0 / 0 |
| Sunset Canyon | 1004 | 8.7 | 1.2 | 0.9 | - | 288 | 0 / 0 |
| Canal Quarter | 1173 | 10.7 | 1.2 | 1.1 | 0.9 | 339 | 1 (a CSM shadow variant) / 0 |
| Skyline Loop | 1053 | 11.0 | 1.2 | 1.3 | - | 325 | 0 / 0 (2 in the sweep, 0 when rechecked) |
| Frostline Pass | 1150 | 10.8 | 1.9 | 1.3 | - | 311-495 (contention) | 0 / 0 |

Section 0's sweep had 831-1252 draws and Canal at 15.6 ms main render. Against the targets:
- **Spread:** draws at most 1.12x the median (target 1.2x). Main-render CPU is within ±15% of the median on five maps.
  Sunset Canyon sits 19% below; it is the lightest map, not a hitch.
- **Smoothness:** no long task after `raceReady` in the scripted weapon runs. Before, there was an 80-140 ms task at
  race start from the bots' first tick (fixed by `primeBotCaches`), plus late shader compiles: Skyline 19, Frostline 2.
- **No first-use work:** 0 shader compiles, new materials, meshes or textures after ready on every map, and through a
  full weapon pass with 8 cars. Canal still builds one shadow-map variant for a far foliage chunk whose thin-instance
  count was 0 at warm-up (a small shader).
- **Load:** the longest load task is the first full render of the warm-up, 290-340 ms (target 300).
  - Frostline's warm-up is 2.5 s, and its load totals ~5.9 s with audio at 1.6 s (target 1.2 s). It is spread over
    tasks of at most ~300 ms, so the loading screen keeps animating.

What the warm-up had to learn (`RaceSession.warmUp`, in order):
1. `scene.prePassRenderer.update()` before anything compiles. The prepass (SSAO) and image processing by
   post-process switch on at the first `scene.isReady()`. Before this fix, steps 2-3 compiled every material without
   PREPASS (the wrong variant), and the right variants then compiled in one 0.5 s task.
2. `isReady()` only creates an effect, and the compile runs in an async continuation. Every effect created in one slice
   compiled in the same task, so a slice now ends after 2 new effects and waits for them (`effectSettler`).
3. `NightLights.flushMaterials()` before every readiness check: materials built lazily by pools otherwise compile
   with 4 lights in the warm-up and 7 in the race.
4. The tunnel-lights-off pass (3b) checks every mesh. A dedupe by material and mesh kind missed variants.
5. Probe and water mirror warm in batches (3 meshes per render each), one mesh per shader variant. Each batch takes
   the mesh nearest the camera, because a far scenery chunk has no LOD at that distance and Babylon skips it. Far
   meshes are enabled for their own batch only. The mirror is forced on and added as a custom target (the lake may
   be out of view at the grid).
6. Contact-shadow blobs are on during the renders (they only switch on at the first race frame), so the main pass and
   the motion mask's blob material compile too.
7. Particle pools are sized for a pack of 8 in combat: trails 8 / 6 / 24 / 12 and explosion layers 8 (smoke 12). Each
   GPU system built mid-race makes its own textures.

## Tests

- `npm run sim`:
  - new `budget:` (WP0.3);
  - `unit:` for the speed-profile banding and cache bound, the skid-mark ring ranges, the governor step logic (pure)
    and the `perf` factor resolution in `resolveGraphics`;
  - the existing `ai:` / `balance:` / `weapons:` / `perf:` suites stay green;
  - `EXPECTED_PLACEMENT` changes only if a solid rule changes (avoid that).
- Browser, per WP: `perfSweep()` table before and after, `perfCounters()` = 0 compiles and 0 cue renders after
  warm-up, a WebGPU fresh load per map with no validation warnings (varyings limit when merging car materials or
  adding plugin flags), screenshots per map to check the look did not drop.
- `npm run netsim`: replicas use the same pools.

## Risks

- **Merging car meshes** can break part damage visuals and per-part materials (lights, glass). Keep the parts that
  change at runtime separate.
- **`material.freeze`** on plugin materials with live uniforms (wind, night, snow cover, paint flake) will freeze them
  visibly. Freeze only the static ones, or call `markDirty` on change.
- **Lower terrain resolution on city maps** may move canal banks and curbs. Compare `heightAt` along the road and
  quays before and after.
- **WebGPU's 16-varying limit:** every material change is tested on WebGPU.
- **Measurements need a visible pane.** Hidden-pane numbers (as in section 0) only rank maps by draws and CPU per pass.
