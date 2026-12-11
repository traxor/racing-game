# Plan v2: structure, menu, maps, scenery

Builds on `docs/PLAN.md` (the vertical slice: tick order, conventions, debug API, scenario
rules all still apply; note that PLAN.md's per-package rules and oval layout are historical). This file is the
contract for the v2 work packages, plus the integration notes of what was built on top. The "Target layout" below
is the original plan; `CLAUDE.md` has the current file layout.

## Contracts (lead-owned, do not change without asking)
- `src/maps/types.ts`: `MapDefinition` and friends (pure data).
- `src/track/TrackLayout.ts`: read-only track queries (`nearest`, `heightAt`, `distanceToRoad`, `spotAt`, ...).
- `src/app/GraphicsConfig.ts`: resolved graphics flags + presets + `applyOffFlags`.
- `src/app/AppState.ts`: app states, `RaceSetup`, `RaceResult`, `UserSettings`.
- `src/types.ts`: `GameContext.track` becomes `TrackLayout`; `DebugSnapshot` gains `mapId: string`.
  `DebugApi.teleport(x, z, heading, speed)` puts the car on `track.heightAt(x, z)`.

## Target layout
```
src/main.ts                 creates the engine and App only
src/app/App.ts              engine owner, render loop, state machine (see AppState), settings
src/app/Settings.ts         load/save UserSettings (localStorage, versioned), resolveGraphics(settings, offFlags)
src/race/RaceSession.ts     one race = one Scene (replaces core/Game.ts)
src/race/SimLoop.ts         fixed-step accumulator; tick order exactly as docs/PLAN.md
src/race/Autopilot.ts       autopilot driver (pure function of car + TrackLayout + TUNING.autopilot)
src/race/RaceManager.ts     moved from core/ (laps, positions); gains lap times + finish detection
src/race/DebugApi.ts        builds DebugApi for a session
src/core/Physics.ts         unchanged
src/track/Track.ts          generic spline track implementing TrackLayout (replaces the oval code)
src/track/TrackSpline.ts    closed centripetal Catmull-Rom, arc-length sampling, frames with bank
src/track/TrackBuilder.ts   road/kerb/barrier/bridge meshes + colliders
src/track/Terrain.ts        heightmap terrain mesh + collider; exposes terrainHeight(x, z)
src/maps/{testOval,pinewoodRidge,sunsetCanyon,index}.ts
src/scenery/Scenery.ts      placement + thin instances; src/assets/AssetLibrary.ts loading/caching
src/effects/*               take (scene, theme, graphics) instead of reading globals
src/ui/hud/Hud.ts           moved from src/ui/Hud.ts
src/ui/menu/                DOM menu: MenuUi.ts (+ one file per screen) and menu.css
```

## RaceSession API (browser + headless)
```ts
interface RaceSessionOptions {
  engine: AbstractEngine;
  map: MapDefinition;
  graphics: GraphicsConfig;      // HEADLESS_GRAPHICS in the sim
  laps?: number;                 // default map.defaultLaps
  headless?: boolean;
  wasmBinary?: ArrayBuffer;
  assets?: AssetLibrary;         // browser: shared cache across races
}
class RaceSession implements GameContext {
  static create(opts): Promise<RaceSession>;
  readonly scene: Scene;
  readonly debug: DebugApi;
  readonly onFinished: Observable<RaceResult>;
  frame(dt: number): void;        // called by App's render loop (sim ticks + visuals + render)
  renderNow(dt?: number): void;   // debug
  setPaused(paused: boolean): void; // paused: no sim ticks, still renders
  dispose(): void;                // frees everything: scene, physics, observers, DOM listeners
}
```
Physics (Havok) is initialised per scene; the WASM module is loaded once and reused.

## App API
```ts
class App {
  static create(opts: { engine: AbstractEngine; canvas: HTMLCanvasElement }): Promise<App>;
  readonly state: AppState;
  readonly settings: UserSettings;
  onStateChange(cb: (s: AppState) => void): () => void;
  showMenu(screen?: MenuScreen): void;
  startRace(setup: RaceSetup): Promise<void>;
  pause(): void; resume(): void; restart(): Promise<void>; quitToMenu(): void;
  updateSettings(patch: Partial<UserSettings>): void; // persists; graphics apply live to the running session (debounced), see Graphics
  readonly session: RaceSession | null; // debug
}
```
`window.__game` = current session's DebugApi + `runScenarios(filter?)`, `benchmark(seconds?)`, `formatResults`,
`scene`, `renderNow`, `app` (and `net` online). URL flags (`src/main.ts`): `?engine=webgl`, `?off=...`
(`applyOffFlags`), `?map=<id>` + `?race` skip the menu straight into a race (used for verification), `?racers=N`,
`?sandbox[=name]`, and the online flags below.

## Scenarios
`Scenario` gains `map?: string` (default `"test-oval"`). The headless runner groups scenarios by
map and creates one session per map. In the browser `runScenarios()` runs the scenarios for the
current session's map. The 15 existing scenarios stay on the test oval and must keep passing
unchanged. `npm run sim` also runs the `unit:` suites (`src/debug/unitChecks.ts`, `unitChecksProtocol.ts`: app state
machine, presets/settings, menu logic, server validation, scenario format, Interpolator, RttFilter/InterpDelay and
per-map placement hashes `EXPECTED_PLACEMENT`), the `smoothness:` checks (`src/debug/smoothness.ts`, see Camera smoothness),
the `scenarios/offline/*.json` files and the lifecycle check.

## Determinism
Track, terrain and scenery placement are seeded and deterministic. Scenery is presentation only:
it has no colliders and is skipped headless (graphics.sceneryDensity 0).

## Integration notes (after packages A, B, C landed)

### Menu backdrop (`src/ui/menu/Backdrop3D.ts`)
`Backdrop3D implements MenuBackdrop` (interface in `src/app/App.ts`: `show(mapId)`, `hide()`, optional
`frame(dt): boolean`). `main.ts` creates it and installs it with `app.setMenuBackdrop` before the MenuUi.
- One physics-free `Scene` per map: `Track(scene, map, { colliders: false })` (new option, also on
  `Terrain` / `TrackBuilder`: no Havok bodies), `createEnvironment` with the map theme, `dressTrack`,
  `buildScenery`, `PostProcessing` (graphics from `backdropGraphics()`: no SSAO / motion blur / particles,
  shadows capped at `low`, MSAA -> FXAA). A flyover camera follows the lap (`track.spotAt`), 11 m/s.
- Map change: the new scene is built in the background while the old one keeps rendering, then swapped
  and the old one disposed. `hide()` disposes the current *and* any in-flight build synchronously, so the
  race `RaceSession` and a backdrop are never alive together (App calls it on the dispatch that leaves
  `menu`, before `RaceSession.create`).
- Settings changes rebuild the backdrop (debounced 450 ms) when the backdrop-relevant graphics differ.
- `App.frame` renders the session, else the backdrop while in the menu. When nothing was drawn the canvas
  gets `visibility: hidden`, so a stale frame of a previous scene is never visible (`renderNow()` re-shows it).
- `App.getAssets()` is the shared `AssetLibrary` (lazy dynamic import) used by sessions and the backdrop.
  `App.menuBackdrop` is a debug getter; `Backdrop3D.sceneCount` says how many backdrop scenes exist.

### Other changes
- Scenery seating (`src/scenery/Scenery.ts`): instances are seated on the lowest terrain sample under their
  footprint (12-point ellipse from the model bounds) and sunk a little (`SINK`), instead of resting on the
  height under their centre (that left big boulders hovering on steep canyon walls). Rocks/logs closer to the
  road than ~0.7 x their half-length are dropped. Dead trees are sized by their longest side (`BASE_LENGTH`):
  the model is a fallen trunk, it used to be scaled to 7 m *tall* (a 70+ m log).
- Shadows: see Graphics (`SHADOW_SETTINGS` per quality).
- Camera: `RaceSession.frame` snaps the chase camera on the session's first frame.
- Sun alignment: `HDR_LOOKS` in `src/effects/Environment.ts` holds each HDR's sun (lon, lat) from
  `node scripts/hdr-sun.mjs <file>`, its IBL intensity and `paintEnv` (car paint reflection scale, exposed as
  `Environment.paintEnvScale`, applied through `Car.setPaintEnvScale`). `HDRCubeTexture.rotationY` turns the
  opposite way to the azimuth: `rotationY = hdrAzimuth - themeAzimuth` (it was the other way round). Elevation
  can not be rotated, so the map themes use the HDR's own sun elevation (pinewood 48.3, canyon 11.4 degrees).
- Car paint: deep saturated linear albedo, metallic 0.4, clear coat 0.4, `paintEnvIntensity` 0.55 in
  `TUNING.car.visual`, scaled per HDR by `paintEnv` (canyon 0.45). `src/vehicle/CarPaintPlugin.ts` is a PBR plugin
  (GLSL + WGSL) that adds metallic flakes: 3D hash-grid cells in the car mesh's object space jitter the base-layer
  normal and brightness while the clear coat keeps the smooth geometric normal; the flakes fade out with the pixel
  footprint so distant paint does not shimmer. With the reflection probe on, `probe*` multipliers in
  `TUNING.car.visual` apply (the probe sees darker surroundings than the sky patch the base values were tuned for).
- Water (`src/scenery/Water.ts`, a PBR plugin on the render-only water mesh that `Terrain` builds): a few cm of
  vertex waves (the sim water level and splash are unchanged); fragment shader with the same waves' normal plus two
  scrolling ripple layers (a generated 18-wave, 1/f-amplitude normal map, sampled by world xz), depth-based colour and
  alpha from the shared scene `DepthRenderer` (clear shallows, dark and opaque when deep), animated shoreline foam,
  fresnel, and with `waterQuality: "high"` a planar `MirrorTexture` reflection. No new varyings.
- Settings: the "Custom (based on X)" badge only exists while overrides differ from the preset.
- Lifecycle: `src/debug/lifecycle.ts` (Track create/dispose/create per map, RaceSession create/dispose x2
  per map: engine scene count, Havok bodies, observers) runs at the end of `npm run sim` (skipped when a
  scenario filter is given) and fails the run on leaks. `scripts/probes/track-lifecycle.ts` is the older
  stand-alone version. `scripts/probes/world.ts` builds `new Track(scene, TEST_OVAL)` now, but its
  oval-geometry assertions are obsolete (9 fail; the scenarios cover that ground).
- Assets: `scripts/fetch-assets.mjs` runs `clampHdrFile` (`scripts/clamp-hdr.mjs`, now importable) on every
  freshly downloaded HDR; `scripts/hdr-sun.mjs` is new.

### Camera smoothness (browser render side; the sim is unchanged)
- `src/app/FrameClock.ts`: `engine.getDeltaTime()` jitters by ms around the real refresh period, which shook the sim
  accumulator and the camera. `FrameClock.next(rawDt)` estimates the display period (median of the low cluster of
  recent frame times, low-passed) and snaps each frame time to a whole number of periods; the rounding error is kept
  as debt and repaid slowly (2% per frame), so the long-run sum matches real time. A real hitch passes through
  unchanged. `App` owns one and resets it when the session goes away.
- Render interpolation: `SimLoop.alpha` (accumulator fraction of a tick) -> `Car.applyRenderPose(alpha)` and
  `Weapon.applyRenderPose(alpha)` place cars and missiles between the last two ticks. Render only: the physics pose is
  restored every frame (`resetRenderHistory` after teleports/respawns).
- Chase camera (`src/vehicle/CarCamera.ts`): critically damped springs per axis (`TUNING.camera.positionOmega` 7,
  `lookOmega` 11 rad/s), exact and frame-rate independent, with the car's displayed velocity as feed-forward (so the
  camera does not reproduce twitches of the ideal pose, and a frozen sim does not carry it away). Chase distance grows
  with speed and a smoothed acceleration (`accelPull`), yaw follows the heading damped and leans into the slip angle
  (`velocityLean`); a jump over 8 m is a cut (snap, `cuts` makes post-processing drop its history).
- `src/effects/CarMotionMask.ts`: motion blur is screen-based and assumes a static world, so the car (still relative to
  the chase camera) would get the full streak. A low-res mask of the car meshes (+ contact shadow, + the car's flattened
  shadow when real shadows are on) zeroes the blur on car pixels and keeps car samples out of the background taps.
  Done by patching Babylon's motion blur shader (`RegisterShaderCodeProcessing`, one extra sampler, no new varyings;
  left alone with a one-time warning if the expected shader text is missing).
- Checks: `src/debug/smoothness.ts` (in `npm run sim`, `smoothness:` scenarios) drives FrameClock -> SimLoop alpha ->
  `applyRenderPose` -> `CarCamera` headless under emulated refresh rates with timestamp noise and measures camera
  acceleration and the car's depth jitter in front of the camera; it also checks that the motion blur shader patch
  applies and that a paused sim leaves the camera still.

### Graphics (presets, live apply, effects)
- `GraphicsConfig` (`src/app/GraphicsConfig.ts`): presets `low`, `medium`, `high`, `ultra` (default `high`) over keys
  `shadows` (off..ultra), `antiAliasing` (off, fxaa, msaa, taa), `ssao`, `reflections` (low, medium, high),
  `waterQuality` (low, high), `bloom`, `motionBlur`, `lightShafts`, `atmosphere`, `gpuParticles`, `skidMarks`,
  `foliageDensity` (0..1.5), `grassDensity` (0..1.5), `drawDistance` (0.5..1.5), `renderScale` (0.5..1, FSR1 below 1),
  `textureQuality` (low, high), and `post` (debug only). `GRAPHICS_ENUMS` / `GRAPHICS_RANGES` drive settings
  sanitising and the menu.
- Settings (`UserSettings`, `version: 2` in `src/app/AppState.ts`): `graphicsPreset`, `graphicsOverrides` (only the
  keys the user changed), `renderer` (auto, webgpu, webgl; applied on next page load), `audio` {master, music,
  effects} (placeholders), `lastMapId`, `lastLaps`. Stored settings of another version are discarded.
- Live apply: `App.updateSettings` persists and notifies, and for preset/override changes debounces
  (250 ms) a call to `RaceSession.applyGraphics(resolveGraphics(...))`, which serialises
  overlapping applies. Works in a race, paused or in the sandbox; the menu backdrop rebuilds separately.
- Shadows (`SHADOW_SETTINGS`: map size, cascades, filtering, CSM `maxZ`, scenery `casterRange`): low 1024/2/PCF 0/90 m/70 m,
  medium 2048/3/1/130/100, high 2048/4/1/150/110, ultra 4096/4/2/220/170.
- Reflection probe (`CAR_PROBE_SETTINGS`, `src/effects/CarReflectionProbe.ts`, one shared probe): `low` none (IBL
  only), `medium` 128 px every 2nd frame, `high` 256 px every frame plus screen-space reflections. Medium and high show
  the road, trees and other cars in the paint.
- Water: planar reflection size is a fraction of the screen by preset (`WATER_REFLECTION_RATIO` 0.25 / 0.35 / 0.5 / 1).
  Atmosphere (`src/effects/Atmosphere.ts`): depth-based aerial perspective, height fog and sun in-scattering as a
  post-process before the tonemapper. Foliage (`FoliageWindPlugin`): wind sway, distance dither fade, per-tree
  brightness/hue jitter, all from existing varyings.

### Race flow (countdown, timer, scoreboard, minimap)
- `src/race/RaceClock.ts`: phase `countdown` -> `racing` -> `finished` on sim time (`TUNING.race`). In the countdown the
  player input is forced to throttle + brake (the vehicle's hold state; brake alone reverses at rest), items/reset are
  ignored and `RaceManager` does not run. `raceTime` counts from GO and freezes at the player's finish; a cool-down
  autopilot then drives on and `onFinished` fires `finishDelaySeconds` later with standings (`Standing[]`, unfinished = DNF).
- Browser sessions start in the countdown; `DebugApi.reset()` goes straight to racing, `reset({ countdown, laps })` for
  the race-flow scenarios; `DebugApi.raceResult()` returns the delivered result.
- `src/app/Records.ts`: personal bests per `mapId:laps` (localStorage `racing-game.records`); App sets `result.record`
  before the results state. The results screen is the scoreboard (standings, laps, record badges).
- HUD: countdown lamps + numbers, race timer (top centre), lap split toast, FINISH banner, and `src/ui/hud/Minimap.ts`
  (bottom-left, static north-up: +X right, +Z up; a custom GUI control drawing cached `Path2D`s; only the player
  arrow rotates).

### Open run-off, boundary, solid scenery, checkpoints
- No edge barriers on any map (`barriers: false`); bridge parapets and pillars stay. Terrain is drivable; wheels on
  anything but the road body (`src/track/RoadSurface.ts`, plus `TerrainSpec.paved` areas such as the oval's infield
  skid pad) are off-road: `TUNING.car.offRoad` grip and ~110 km/h top speed, dust particles.
- Invisible wall: `src/track/Boundary.ts` contours of `distanceToRoad = map.boundary.distance` (water is inside:
  the lake is drivable and deadly), built as a WALL compound by `TrackBuilder`; the HUD glows red within 5 m of it.
- Health / damage (`src/vehicle/Damage.ts`, `TUNING.damage`): every car has 100 HP. Impacts: per-tick
  `impactDv = hypot(|v|-|vPrev|, perpendicular change)` (a rebound counts as the stop it is) above 5 m/s costs
  `(dv-5)*4`; teleports, respawns and missile impulses are exempt (`ignoreImpact`). Missile hit -35. Water deeper than
  0.25 m bogs the car down; deeper than 0.6 m floods the engine at 80 HP/s (a bridge deck is not water). At 0 HP the car is
  wrecked (neutral input) and respawns after 2.5 s: the player at the last passed gate with lap state kept, dummies at
  their spot. `Car.restore()` (respawn, reset) gives full HP and repairs every part. Solid scenery keeps 40 m clear of
  water (`Placement` `SHORE_CLEAR`).
- Per-part damage (same file, `TUNING.damage.parts`): seven parts, `DAMAGE_PARTS` = fl, fr, rl, rr, front, rear,
  engine, each 0..100. A hit still costs the HP pool; the same HP is spread over the parts it struck:
  `part += hp * weight * gain`. Weights come from `hitTable`, rows per 45 degrees of the contact direction in the car
  frame (front 0, right 90, ...), blended linearly; a contact from below (normal more vertical than `belowNormalY`
  0.7) hits the four wheels. Gains: crashes `hitGain` 1.6, direct missile hits `missileGain` 1.4; deep water adds
  `waterEnginePerSecond` 70 to the engine. Engine at 100 wrecks the car like 0 HP. `handlingMods(parts)` turns the
  damage into multipliers, linear in damage, so the tuning values are the caps at 100: wheel (grip -25%, extra drag,
  front wheels pull and wobble the steering), engine (force -35%, top speed 190 -> 148 km/h, boost force -30%, boost top
  speed 250 -> 220 km/h), front (steer speed -35%, max angle -8%), rear (rear grip -20%, peak grip -9%, traction -10%).
  Looks: hood smoke from engine damage 35, wheel camber and wobble. `src/ui/hud/DamageDiagram.ts` is a top-down car
  in the HUD: neutral -> yellow -> orange (50) -> red (100), a destroyed part blinks at 2 Hz, a freshly hit part
  pulses, a wreck turns it red. Part damage is in `CarState` (`parts`) and in the snapshot (`dm`, integers).
- Solid scenery: `solidPlacement` (src/scenery/Placement.ts) places trees and big rocks inside the boundary at
  density 1, headless too; `src/track/Obstacles.ts` gives them colliders and `Scenery` draws exactly those.
- Camera occlusion: `src/scenery/OccluderFadePlugin.ts` dithers away tree/rock fragments inside a capsule from the
  car to the chase camera (main view only; colliders and shadows stay). Uniforms only, no extra varyings;
  `RaceSession.frame` feeds `Scenery.setCameraFade` every frame.
- Checkpoints: `src/track/Checkpoints.ts` gates (3-5 per lap by length, spread evenly and snapped to a nearby
  corner apex; gate 0 = start line) crossed forward in order; `RaceManager` counts laps and positions from them, flags missed
  gates and wrong way. R resets to the last passed gate. Debug `teleport` resyncs the gate state unless
  `keepRaceState`.

### Racers (multiplayer step 1: no networking yet)
- A session has N racers (`RaceSessionOptions.racers: RacerSpec[]`, default one local racer) in grid order on
  `Track.gridSpot(slot, count)` (one racer = `map.spawn`; 2+ racers: two-wide grid behind it, slot order from `gridOrder(count, gridSeed)`), then the map's parked dummies. Car index = racers first, then dummies.
- Dummies only with `RaceSessionOptions.dummies` (default true, for sim scenarios). The app passes false for normal
  offline races (the sandbox uses its Dummies switch), and online/replica sessions never have them. Without dummies,
  `Track` is built with `dummies: false`, so `track.dummySpots` is empty and the AI racing line does not plan around them.
- Control per racer (`RacerControl`): `local` (keyboard/gamepad), `autopilot` (waypoint bot), `ai` (the racing-line bot of
  `src/ai/`, see `docs/AI.md`), `external` (inputs pushed per tick:
  `src/race/InputQueue.ts`, a missing tick repeats the last input: the server path). `RacerSpec.ai?: { difficulty }`
  (easy | medium | hard | expert, default medium) applies to `ai` racers only; every bot owns a seeded RNG
  (`TUNING.sim.rngSeed` + racer index), so adding bots never changes another draw. `RaceSessionOptions.gridSeed` shuffles
  the grid slots (`race/grid.ts` `gridOrder`; undefined = grid order). Rising edges (item, reset),
  respawn at the car's own last gate, wreck respawn and the cool-down autopilot are per car.
- The race ends when every human racer (local/external) has finished (no humans: every racer); autopilot and `ai` bots still racing are cut off. Online
  only (`RaceSessionOptions.idleRetire`, ServerRace passes `TUNING.race.idle`; `docs/PLAN-v19-spectate.md`): a human who
  is idle (no fresh non-neutral input for 20 s) or stalled (no new gate for 90 s) is retired (DNF), so only players who
  keep driving hold the race open; offline waits.
- `viewCar` (camera, HUD, gates, fade, shake via `ctx.explosionAt`) is presentation only; null headless.
- `Car.getState/setState` (`src/vehicle/CarState.ts`, plain JSON data) restore a car exactly; restore + replay is
  bit-identical in one process (`stateRoundTrip`). `RaceManager.getCarState/setCarState` for the gate state (the
  race-global `elapsed` is not in it yet). Only the very first run after a session is created differs by ~1e-5 m.
- Browser: `?racers=N` adds N-1 autopilot bots (`&ai=<difficulty>`: AI bots); the offline menu has a Bots counter (0..7) and a difficulty.

### Online multiplayer (step 2: authoritative server; step 3, own-car prediction, is v20: `docs/PLAN-v20-netcode-prediction.md`)
- Protocol: `src/net/protocol.ts` (JSON over WebSocket, `PROTOCOL_VERSION` 4: car snapshots carry per-part damage `dm`; `hello` and the lobby `car`
  message carry the player's car class and colour; v4 adds the host-only `setBots {count, difficulty}`, `bot?` (difficulty)
  on `LobbyPlayer` and `NetRacer` for server-side AI bot seats, and `raceStart.gridSeed`). Clients send only `hello`, host-only
  `lobby`/`start`/`setBots`/`giveHost`, `ready`, `input` (the last 4 per-tick inputs, tagged with the server tick they are for), `ping`,
  `leave`. The server validates everything (`src/server/validate.ts`: clamped values, tick window, rate limit,
  violations -> kick); nothing but inputs can move a car.
- Server: `npm run server` (port 8787, `--port`). `src/server/`: `wsServer.ts` (minimal RFC 6455 on `node:http`; the
  `ws` package is not used), `GameServer.ts` (one room: lobby, host, late joiners wait), `ServerRace.ts` (headless
  `RaceSession`, external racers, no dummies, real-time 60 Hz loop that never skips ticks, snapshot every 2 ticks with a
  per-client ack, results per racer). After `raceStart` the server sends a grid snapshot and holds the countdown until
  every racer sent `ready` (scene loaded) or 20 s passed. A player who leaves is retired (DNF, neutral input); so is a
  client that answers no `sping` for `PING_TIMEOUT_MS` (20 s, `server/pingTracker.ts`: dropped through the normal close
  path, told with a `kicked` error), and a human the activity rule finds idle or stalled (`TUNING.race.idle`; stays
  connected, spectates, gets the result with DNF).
- Server bots: `setBots` (lobby only; rate limited; count clamped to the free seats; humans always win a seat) keeps
  bot seats in `GameServer` (no socket; ids from the player-id counter). Name, class and paint come from
  `race/botField.ts` `buildBotRacers` (dealt decks: every class before a repeat, no bot in the host's paint) with one
  server seed. A race lists the humans first, then the bots (`control: "ai"`), and sends a random `gridSeed`. Bot time is
  in the server tick stats (`botMsPerTick`). The race ends when the humans finish.
- Host hand-over: `giveHost {playerId}` (host only, lobby only, rate limited; additive, still v8) makes another connected
  human the host (a bot seat, the sender or an unknown id: `badMessage`); only `hostId` changes (map, laps, bots stay),
  and the lobby broadcast moves the HOST badge. When the host leaves, the next human in join order takes over as before.
- Late-joiner spectating: `spectate {on}` (additive, still v8; rate limited `SPECTATE_REQUESTS_PER_SECOND`). `on: true`
  from a connected non-racer while a race runs is answered with `raceStart` + `spectate: true` (`startTick` = the current
  tick) and an immediate full snapshot, then every snapshot (ack -1, `dmg` events filtered out) and at the end the
  `result` with `spectator: true` (no own row, position 0). Refused with error `noRace` when no race runs (or it is still
  building); a racer asking is `badMessage` + violation. `on: false` stops the stream (the client goes back to the lobby).
  A spectator is not in the race: no seat, no `ready` gate, no idle rule, never holds the race open; input is ignored.
  The lobby row shows it with `LobbyPlayer.spectating`. The client builds a replica with `myIndex` -1
  (`RaceSession.pureSpectator`: no own car, starts spectating the leader, holds the last view).
- Client: `src/net/NetClient.ts` (time sync from pongs/snapshots, per-tick input sender with an adaptive lead,
  snapshot buffer) implements `ReplicaSource` (`src/net/replica.ts`). RTT = minimum of the last 1.6 s of pongs, rising
  only when slow samples are spread over time (`src/net/RttFilter.ts`: a stall's burst of delayed pongs is ignored).
  `RaceSession` with `replica` runs no sim: cars are kinematic proxies placed from snapshots interpolated behind the
  estimated server tick by an adaptive delay (`src/net/InterpDelay.ts`: 95th percentile of snapshot lateness over 3 s
  + 3 ticks, 6..30 ticks; rises 9 ticks/s, or 24 ticks/s when more than 6 ticks short, so it never rewinds; falls 4 ticks/s) (`src/net/Interpolator.ts`),
  `RaycastVehicle.probe()` casts the wheel rays without forces so skid marks/particles work for every car, missiles
  are `MissileVisual`s, explosions/pickups/race state/clock come from the snapshots, the HUD is unchanged.
- App: Multiplayer -> Online (connect form, lobby; host picks map/laps), `AppState` `lobby`, results -> Back to lobby.
  Pause online only opens the overlay. URL flags: `?server=ws://host:8787&name=X`, `?autodrive`, `?autostart`,
  `?lag=&jitter=&loss=`, `?netstats`.
- Checks: `npm run netsim` (in-process server + protocol bots over real sockets: bit-exact replay of the server race,
  150 ms RTT link with stalls, cheat attempts, disconnect, lobby flow, plus `scenarios/online/*.json`);
  `npm run netbot [-- <url> [name] [speedKmh] [class] [--ai <difficulty>]]` (an autopilot or, with `--ai`, an AI bot joins a running server's lobby and drives every
  race the host starts, for trying online play alone); `node scripts/replica-probe.mjs` (replica vs authoritative
  session).
- Step 3 (done, v20 / protocol v9, `docs/PLAN-v20-netcode-prediction.md`): the client predicts its own car with the shared per-car step and
  reconciles with the server's `me` state (replay from it with the stored inputs, the drawn difference faded), simulates the 3 nearest
  cars with it, plays presses and pickups at once, and catches up gracefully after a stall (the keys the server ran alone are stepped on
  the repeated input, a jump over 3 m snaps). Own input-to-display latency ~85 ms at any RTT (was 234 / 339 ms at RTT 20 / 150). `?netstats`
  shows the corrections, replays and late inputs; `?predict=0` (debug) turns it off.

### Car classes (`src/vehicle/CarClass.ts`)
- `CAR_CLASSES` striker | bulwark | wasp | lance; `resolveCarSpec(id)` = `TUNING.car` deep-merged with
  `TUNING.carClasses[id]` plus `damage {maxHealth, armor, partResist}`, cached and frozen. Striker's override is
  empty, so it is exactly the pre-class car. A unit check (`overrideProblems`) rejects misspelt override keys.
- Plumbing: `RacerSpec.carClass` -> `Car.spec`; `RaycastVehicle`, `CarHealth`, `CarModel`, camera, contact shadow,
  particles and HUD read the car's spec. Class is identity, not state: `CarState` does not carry it. Dummies are Striker.
- Damage: armor multiplies HP loss, partResist part-damage gains. After a missile hit, crash damage is × 0.1 until
  the car has settled (`TUNING.damage.knock`), so a missile tumble cannot wreck a car on its own.
- Balance (`src/debug/carScenarios.ts`, `balanceMath.ts`): `cars:` scenarios pin each class's role (0-100, top speed,
  skidpad, braking, off-road, wall hit, missile, ram); `balance:` drives one lap per class and map with the limit
  autopilot (`speedProfile(track, lateralAccel)` from the class's measured skidpad grip) and asserts: clean-lap
  spread ≤ 5% per map, an expected-cost "under fire" time (clean + hits × HP per hit / health × wreck cost) spread
  ≤ 6%, and no class Pareto-dominating another. Bulwark is exempt from the "fastest or second somewhere" rule.
  The final table is in the `carClasses` comment in `tuning.ts`.
- Looks: `src/vehicle/carBody/` profiles per class (sections, wheels, aero kit, accents); `buildShowroomCar` builds a
  physics-free preview car for the garage turntable (`Backdrop3D.showCar`).
- Menu: Single player -> map -> garage (`ui/menu/garageView.ts`: class list, stat bars from `carStats(spec)` in
  `menuLogic.ts`, paint swatches). `UserSettings` keeps class and paint; `RaceSetup.carClass/color`; records store
  the class that set them. `?car=<class>` with `?map=`/`?race`.
- Online: the lobby has a compact garage; `hello`/`car` carry class and colour, the server validates both
  (`validate.ts`: unknown class is a violation, colour channels clamped to [0.01, 0.9], ≤ 5 changes/s, lobby only).
  `LobbyPlayer` and `NetRacer` carry them; replicas are built from the same spec. A bot without a colour gets a
  swatch by player id.

### Debug sandbox and scenario files
- Format: `src/sandbox/scenario.ts` (contract). A scenario is JSON in `scenarios/offline/` or `scenarios/online/`:
  map, laps, racers (driver `viewer` | `autopilot` | `idle` | `script`, optional `carClass` (default striker; online
  the bots' hello / the viewer's `car` message), online also a per-client `link`), timed
  `steps` (teleport to a point or checkpoint, health/wreck, item, useItem, held input, autopilot; online also link,
  silence, stall, disconnect) and `checks` (a dot path into `ScenarioProbe` = `DebugSnapshot` + per-client `net` +
  `server` stats, an op and a value, at a time, at `end` or `always`; each car reports `carClass`, `maxHealth` and
  `effectiveHp` = maxHealth / armor). `validateScenario` checks a file;
  `src/sandbox/library.ts` bundles them all (import.meta.glob).
- Runner: `ScenarioRunner` is passive (owner advances time, then `update()`), against a `ScenarioTarget`:
  `OfflineTarget` (a local session's DebugApi), `OnlineTarget` (headless: in-process `--debug` server + protocol bots
  from `src/net/testing/`, replica error measured by one bot), `BrowserOnlineTarget` (the browser as racer 0, bots
  spawned by the server). Browser steps are sent `leadSeconds` early with their race time and the server applies them
  then; checks go by the probe's own race time. `replicaErrorM` = -1 (browser) skips its checks.
- Headless: `npm run sim` runs the offline files, `npm run netsim` the online ones (same name filter).
- Server debug channel: `npm run server -- --debug` accepts the protocol `debug` message (car commands, `addClientBot` /
  `removeClientBot` (protocol-bot clients over a real socket; renamed from addBot / removeBot because "bot" now also
  means the server-side AI seats of `setBots`), bot client commands, probe) from loopback addresses only; otherwise it is a violation (`debugChannel`
  net scenario).
- Browser: Menu -> Sandbox, `?sandbox[&map=][&online]`, `?sandbox=<name>`; panel docked right (F2): session, cars
  (teleport by click or gate, HP, wreck, items, autopilot, follow / free camera), network (viewer link live, bot
  link/silence/stall/disconnect), timeline (Rec turns panel actions into steps), checks (+check from any probed value),
  save/load (dev: `POST /__sandbox/scenario` Vite middleware writes `scenarios/<mode>/<name>.json`; production builds
  download the file).

### Proposals for the contract files (not applied)
- `EnvironmentTheme.envIntensity?: number` and `paintEnv?: number`: the per-HDR look table now lives in
  `Environment.ts` (`HDR_LOOKS`, keyed by file name); moving it into the theme would let each map own it.
- `GraphicsConfig.shadowRange?: number` (scenery shadow distance) instead of deriving it from `shadows`.

### Measurements (pre-overhaul: taken before the graphics presets, probe, atmosphere and foliage work; not current)
| | draw calls total | shadow + prepass (RTT) | main | scenery instances | active triangles (main) |
|---|---|---|---|---|---|
| High before (shadow range 170, maxZ 260) | 653 | 508 | 145 | 3392 | 1.35 M |
| High (shadow range 110, maxZ 150) | 565 | 420 | 145 | 3392 | 1.17 M |
| Low | 284 | 168 | 116 | 982 (no grass) | 0.50 M |
Object counts after N menu -> race -> quit cycles are constant (see the report of this work package).
