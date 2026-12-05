# Plan v2: structure, menu, maps, scenery

Builds on `docs/PLAN.md` (the vertical slice: tick order, conventions, debug API, scenario
rules all still apply). This file is the contract for the v2 work packages.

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
  updateSettings(patch: Partial<UserSettings>): void; // persists; graphics apply to the next scene
  readonly session: RaceSession | null; // debug
}
```
`window.__game` = current session's DebugApi + `runScenarios`, `formatResults`, `scene`,
`renderNow`, and `app`. URL flags: `?engine=webgl`, `?off=...`, `?map=<id>` + `?race` skip the
menu straight into a race (used for verification).

## Scenarios
`Scenario` gains `map?: string` (default `"test-oval"`). The headless runner groups scenarios by
map and creates one session per map. In the browser `runScenarios()` runs the scenarios for the
current session's map. The 15 existing scenarios stay on the test oval and must keep passing
unchanged.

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
- Shadows: `SHADOW_RANGE` 110 m (0.65 x that on the Low shadow quality), CSM `shadowMaxZ` 150.
- Camera: `RaceSession.frame` snaps the chase camera on the session's first frame.
- Sun alignment: `HDR_LOOKS` in `src/effects/Environment.ts` holds each HDR's sun (lon, lat) from
  `node scripts/hdr-sun.mjs <file>`, its IBL intensity and `paintEnv` (car paint reflection scale, exposed as
  `Environment.paintEnvScale`, applied through `Car.setPaintEnvScale`). `HDRCubeTexture.rotationY` turns the
  opposite way to the azimuth: `rotationY = hdrAzimuth - themeAzimuth` (it was the other way round). Elevation
  can not be rotated, so the map themes use the HDR's own sun elevation (pinewood 48.3, canyon 11.4 degrees).
- Car paint: player/dummy albedo are deep saturated linear colours (`PLAYER_COLOR`...), clear coat 0.4 and
  `paintEnvIntensity` 0.55 in `TUNING.car.visual`, scaled per HDR by `paintEnv` (canyon 0.45).
- Water (`TrackMaterials.ts`): 18-wave ripple normal map with 1/f amplitudes, one 14 m tile (was a regular
  4 m grid of 9 equal sines), bump level 0.3, darker albedo.
- Settings: the "Custom (based on X)" badge only exists while overrides differ from the preset.
- Lifecycle: `src/debug/lifecycle.ts` (Track create/dispose/create per map, RaceSession create/dispose x2
  per map: engine scene count, Havok bodies, observers) runs at the end of `npm run sim` (skipped when a
  scenario filter is given) and fails the run on leaks. `scripts/probes/track-lifecycle.ts` is the older
  stand-alone version. `scripts/probes/world.ts` builds `new Track(scene, TEST_OVAL)` now, but its
  oval-geometry assertions are obsolete (9 fail; the scenarios cover that ground).
- Assets: `scripts/fetch-assets.mjs` runs `clampHdrFile` (`scripts/clamp-hdr.mjs`, now importable) on every
  freshly downloaded HDR; `scripts/hdr-sun.mjs` is new.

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
  their spot. Solid scenery keeps 40 m clear of water (`Placement` `SHORE_CLEAR`).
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
  `Track.gridSpot(i)` (slot 0 = `map.spawn`), then the map's parked dummies. Car index = racers first, then dummies.
- Control per racer: `local` (keyboard/gamepad), `autopilot` (bot), `external` (inputs pushed per tick:
  `src/race/InputQueue.ts`, a missing tick repeats the last input: the server path). Rising edges (item, reset),
  respawn at the car's own last gate, wreck respawn and the cool-down autopilot are per car.
- The race ends when every human racer (local/external) has finished (no humans: every racer).
- `viewCar` (camera, HUD, gates, fade, shake via `ctx.explosionAt`) is presentation only; null headless.
- `Car.getState/setState` (`src/vehicle/CarState.ts`, plain JSON data) restore a car exactly; restore + replay is
  bit-identical in one process (`stateRoundTrip`). `RaceManager.getCarState/setCarState` for the gate state (the
  race-global `elapsed` is not in it yet). Only the very first run after a session is created differs by ~1e-5 m.
- Browser: `?racers=N` adds N-1 autopilot bots.

### Online multiplayer (step 2: authoritative server, no prediction yet)
- Protocol: `src/net/protocol.ts` (JSON over WebSocket, `PROTOCOL_VERSION`). Clients send only `hello`, host-only
  `lobby`/`start`, `ready`, `input` (the last 4 per-tick inputs, tagged with the server tick they are for), `ping`,
  `leave`. The server validates everything (`src/server/validate.ts`: clamped values, tick window, rate limit,
  violations -> kick); nothing but inputs can move a car.
- Server: `npm run server` (port 8787, `--port`). `src/server/`: `wsServer.ts` (minimal RFC 6455 on `node:http`; the
  `ws` package is not used), `GameServer.ts` (one room: lobby, host, late joiners wait), `ServerRace.ts` (headless
  `RaceSession`, external racers, no dummies, real-time 60 Hz loop that never skips ticks, snapshot every 2 ticks with a
  per-client ack, results per racer). After `raceStart` the server sends a grid snapshot and holds the countdown until
  every racer sent `ready` (scene loaded) or 20 s passed. A player who leaves is retired (DNF, neutral input).
- Client: `src/net/NetClient.ts` (time sync from pongs/snapshots, per-tick input sender with an adaptive lead,
  snapshot buffer) implements `ReplicaSource` (`src/net/replica.ts`). RTT = minimum of the last 1.6 s of pongs, rising
  only when slow samples are spread over time (`src/net/RttFilter.ts`: a stall's burst of delayed pongs is ignored).
  `RaceSession` with `replica` runs no sim: cars are kinematic proxies placed from snapshots interpolated behind the
  estimated server tick by an adaptive delay (`src/net/InterpDelay.ts`: 95th percentile of snapshot lateness over 3 s
  + 3 ticks, 6..30 ticks, rises ≤ 24 ticks/s so it never rewinds, falls 4 ticks/s) (`src/net/Interpolator.ts`),
  `RaycastVehicle.probe()` casts the wheel rays without forces so skid marks/particles work for every car, missiles
  are `MissileVisual`s, explosions/pickups/race state/clock come from the snapshots, the HUD is unchanged.
- App: Multiplayer -> Online (connect form, lobby; host picks map/laps), `AppState` `lobby`, results -> Back to lobby.
  Pause online only opens the overlay. URL flags: `?server=ws://host:8787&name=X`, `?autodrive`, `?autostart`,
  `?lag=&jitter=&loss=`, `?netstats`.
- Checks: `npm run netsim` (in-process server + protocol bots over real sockets: bit-exact replay of the server race,
  150 ms RTT link with stalls, cheat attempts, disconnect, lobby flow); `node scripts/replica-probe.mjs` (replica vs
  authoritative session).
- Next (step 3): predict the own car on the client (replay inputs from the last acked snapshot with
  `Car.getState/setState`) so input latency is not RTT + 100 ms.

### Debug sandbox and scenario files
- Format: `src/sandbox/scenario.ts` (contract). A scenario is JSON in `scenarios/offline/` or `scenarios/online/`:
  map, laps, racers (driver `viewer` | `autopilot` | `idle` | `script`, online also a per-client `link`), timed
  `steps` (teleport to a point or checkpoint, health/wreck, item, useItem, held input, autopilot; online also link,
  silence, stall, disconnect) and `checks` (a dot path into `ScenarioProbe` = `DebugSnapshot` + per-client `net` +
  `server` stats, an op and a value, at a time, at `end` or `always`). `validateScenario` checks a file;
  `src/sandbox/library.ts` bundles them all (import.meta.glob).
- Runner: `ScenarioRunner` is passive (owner advances time, then `update()`), against a `ScenarioTarget`:
  `OfflineTarget` (a local session's DebugApi), `OnlineTarget` (headless: in-process `--debug` server + protocol bots
  from `src/net/testing/`, replica error measured by one bot), `BrowserOnlineTarget` (the browser as racer 0, bots
  spawned by the server). Browser steps are sent `leadSeconds` early with their race time and the server applies them
  then; checks go by the probe's own race time. `replicaErrorM` = -1 (browser) skips its checks.
- Headless: `npm run sim` runs the offline files, `npm run netsim` the online ones (same name filter).
- Server debug channel: `npm run server -- --debug` accepts the protocol `debug` message (car commands, addBot /
  removeBot, bot client commands, probe) from loopback addresses only; otherwise it is a violation (`debugChannel`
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

### Measurements (pinewood-ridge at the start line, per frame, WebGL and WebGPU identical)
| | draw calls total | shadow + prepass (RTT) | main | scenery instances | active triangles (main) |
|---|---|---|---|---|---|
| High before (range 170, maxZ 260) | 653 | 508 | 145 | 3392 | 1.35 M |
| High now | 565 | 420 | 145 | 3392 | 1.17 M |
| Low now | 284 | 168 | 116 | 982 (no grass) | 0.50 M |
Object counts after N menu -> race -> quit cycles are constant (see the report of this work package).
