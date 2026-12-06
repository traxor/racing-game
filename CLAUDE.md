# Racing Game

A browser 3D combat racing game: kart-racer style gameplay (item boxes, weapons, boosts)
with a more realistic look — realistic cars, realistic weapons, impressive graphics and
solid physics. Think Burnout / Split/Second energy rather than a cartoon kart racer or a sim.

**Status:** vertical slice done, plus v2:
- **Menu (HTML overlay):** single player with map selection, then a garage (car class, paint, stat bars, 3D turntable
  preview), online lobby, graphics/audio/controls settings, pause and results.
- **Three maps:** a flat test oval; Pinewood Ridge (hills, banked hairpin, bridge crossover, lake); Sunset Canyon (sweepers, canyon walls).
- **Scenery and look:** CC0 photo textures and HDR skies, procedural card trees, simplified CC0 rocks, shrubs and logs
  in per-map foliage biomes (wind, camera fade), lake water shader, atmosphere (aerial perspective), dynamic car
  reflection probe, metallic-flake car paint, fading skid marks (rubber on asphalt, soil ruts on grass/dirt).
- **Graphics settings:** presets low/medium/high/ultra plus per-key overrides (`app/GraphicsConfig.ts`); changes apply
  live in a running race (pause/sandbox too), only the renderer choice needs a reload.
- **Car classes:** four original classes (`vehicle/CarClass.ts`, numbers in `TUNING.carClasses`): Striker
  (all-rounder, = `TUNING.car`), Bulwark (heavy, armoured), Wasp (light, agile, off-road), Lance (fast, fragile,
  downforce). Every car reads its resolved `car.spec`, never `TUNING.car`. Each class has its own procedural body
  (`vehicle/carBody/` profiles: arches, wheels with brakes, glass and pillars, lights, aero). `npm run sim` checks
  each class's role (`cars:`) and the balance (`balance:` clean-lap spread ≤ 5% per map, an expected-cost under-fire
  model, no class dominating another); class and paint are saved in settings, chosen per player online, and per
  racer in sandbox scenarios.
- **Weapons (v3 phase 2, `docs/WEAPONS.md`):** items from the boxes mount on the car (roof / front / rear) and are driven by
  Primary fire (E/F/Ctrl, X), Secondary fire (Q, B/LB) and Look back (C, RB). Missile family: **Seeker** (homing, Look back
  fires it backward at the rear lock), **Darts** (3 unguided rockets, 15 HP each), **Tail-gunner** (always backward,
  homing, 30 HP), **Hornet** (6 weak homing micro-missiles over 0.5 s on up to 3 locked cars, 7 HP each) and rear
  **Flares** (Secondary: every homing projectile aimed at you loses its lock). The roll is weighted by race position
  (`TUNING.weapons.roll`). The HUD shows the three mounts with charges and a red MISSILE warning with the side when a
  homing projectile targets you within 60 m. Bots use all of them (`docs/AI.md`); `npm run sim` checks them (`weapons:`,
  `ai:`).
- **Weapons (weapons v3, `docs/WEAPONS.md`):** cars carry items on roof/front/rear mounts (Primary/Secondary fire, Look back
  aims backward); phases 1-3 done: loadout + hit framework, missile family (Seeker, Darts, Tail-gunner, Hornet, Flares) and
  the **gatling cannon** (hold Primary: auto-aim turret, 20 hitscan rounds/s with spread, heat/overheat, scenery blocks
  rounds; `weapons/gatling.ts`, `hitscan.ts`; replicated as firing flags + a batched `bulletHit` event, not per round),
  with visible roof mounts on the cars (`vehicle/carBody/mounts.ts`) and `effects/GunFx.ts` tracers/sparks. Bots use all
  of it. Bumper shields and deployables are next.
- **Weapons v3 (`docs/WEAPONS.md`):** item boxes roll from a roster by race position; roof (Primary) missiles, darts, tail-gunner, hornet swarm, gatling, bumper shields (ram plate, rear guard), and rear deployables on Secondary: flares, oil slick, spike strip, barrier (physics prop), proximity mine (`race/GroundHazards.ts`, `weapons/Barrier.ts`; bots drop and avoid them, `docs/AI.md`).
- **Gameplay:** procedural cars of four classes and a homing missile. Items come from item boxes into a per-car
  **loadout** (roof / front / rear mounts, `weapons/loadout.ts`; `ItemDef` in `pickups/ItemTypes.ts`, meta in
  `TUNING.weapons`): Primary fire (E/F/Ctrl, pad X) drives the roof item, Secondary fire (Q, pad B/LB) the rear item,
  Look back (C, pad RB, held) shows the rear camera and aims roof weapons backward (the missile then launches
  backward at the nearest car in a rear cone, `weapons/locks.ts`). A full loadout drives through a box. One hit entry
  point (`Car.applyHit`, shields intercept by sector). Bumper shields (phase 4): Ram plate (front) and Rear guard (rear,
  shares the slot with Flares), passive, 60 HP over a 120 degree sector, 25 s life, refreshed by the same pickup; the
  plate also rams (`weapons/ram.ts`: a front car-to-car crash moves 70% of its damage and an impulse onto the other car).
  Plan for the arsenal: `docs/WEAPONS.md` (phases 1 to 4 are done: framework, missile family, gatling, bumper shields). Each map defines three parked dummy cars, but
  they are test targets only: normal races (menu, `?map`/`?race`, online) have none; `npm run sim` scenarios (session
  default `dummies: true`) and the sandbox's Dummies switch put them in. Sessions take N racers
  (local / autopilot / AI bot / external per-tick inputs) on a two-wide start grid (order from `gridSeed`).
- **AI bots (`src/ai/`, `docs/AI.md`):** a racing-line bot per "ai" racer: minimum-curvature line, per-class speed
  profile, pure-pursuit controller, a human model (lag, rate limits, noise, braking-point errors, mistakes), delayed
  perception of other cars, tactics (follow / overtake / defend / avoid), recovery (rejoin, unstuck, wrong way, flipped,
  missed gate, water), item pickup detours and missile fire/dodge (holds fire at parked dummies and wrecks). Four
  difficulties (easy/medium/hard/expert = `TUNING.ai.difficulty`, seeded jitter per bot). Offline: menu Bots counter
  (0..7, default 5) and difficulty; `?racers=N&ai=<difficulty>`; sandbox `"ai"` driver (+ racing-line overlay). Online:
  server-side bot seats (protocol `setBots`, host-only, lobby counter), run inside the authoritative race. `npm run
  sim` `ai:` suites check pace per class/map, difficulty bands, clean laps, human-likeness (steer rate, straight-line
  chatter, lap spread; combat on), recovery, damaged cars, combat, 8-bot pack races (contacts, pile-ups, overtakes, other
  grid seeds, determinism) and `perf:` bot cost (<= 1 ms per bot per tick, measured ~0.02).
- **Open run-off:** no track walls; grass is drivable but slower, trees/rocks are solid, an invisible boundary wall
  surrounds the drivable area, and ordered checkpoint gates stop shortcuts (missed gate / wrong way warnings).
- **Damage:** HP pool (crashes, missiles, deep water) plus per-part damage (4 wheels, front, rear, engine:
  `vehicle/Damage.ts`) that changes handling and shows in a HUD diagram. 0 HP or a destroyed engine wrecks the car;
  it respawns repaired at the last checkpoint after 2.5 s.
- **Handling (`docs/HANDLING.md`):** a controllable powerslide (`vehicle/driftModel.ts`): holding the steer keeps the
  nose rotating at a capped rate up to a per-class angle while the path keeps its momentum; sliding friction costs
  speed by the angle; counter-steer shrinks it, held opposite steer swaps sides, clean exit along the nose. Grip feel: steering return speed, cornering scrub, tyre load
  sensitivity; the camera leans further in a slide. `npm run sim` checks it (`handling:` per class).
- **Camera smoothness:** `FrameClock` snaps frame times to the display's vsync, cars and missiles render interpolated
  between sim ticks, the chase camera is a critically damped spring, and `CarMotionMask` keeps cars sharp under motion
  blur. `npm run sim` checks it (`smoothness:` scenarios).
- **Online multiplayer (step 2):** authoritative Node server (`npm run server`) runs the race headless; clients send
  only inputs and render interpolated snapshots (no own-car prediction yet). Lobby in Multiplayer -> Online.
- **Debug sandbox:** Menu -> Sandbox / `?sandbox[=<name>]`: set up cars, bots and network conditions, record timed
  steps and checks, save them as `scenarios/{offline,online}/*.json`, which `npm run sim` / `netsim` then run headless.
- **Race flow:** 3-2-1-GO countdown, race/lap timer, lap splits, finish then scoreboard with personal bests, static north-up minimap.

Contracts: `docs/PLAN.md` (slice: tick order, conventions, debug API) and `docs/PLAN-v2.md` (app, maps, track, settings).

## Stack
- **Babylon.js 9** (`@babylonjs/core`, `gui`, `loaders`), ES module imports
- **Havok physics** (`@babylonjs/havok`, WASM) via Babylon's Physics V2 `HavokPlugin`
- **TypeScript** (strict) + **Vite**
- Assets as **glTF/GLB** in `public/assets/`

## Commands
- `npm run dev` — dev server
- `npm run typecheck` — type check only
- `npm run build` — type check + production build
- `npm run preview` — serve the production build
- `npm run sim` — headless (Node, NullEngine + Havok): `unit:` pure-logic suites (`src/debug/unitChecks*.ts`), map
  scenarios, `smoothness:` checks, `scenarios/offline/*.json`, then a leak/lifecycle check (skipped when filtered); `-- <name>` filters, `-- -v` verbose
- `npm run server` — multiplayer server (ws://localhost:8787; `-- --debug` enables the sandbox debug channel for
  loopback clients); `npm run netsim` — headless network acceptance run plus `scenarios/online/*.json`;
  `npm run netbot [-- <url> [name] [speedKmh] [class] [--ai <difficulty>]]` — autopilot bot (`--ai`: the racing-line
  AI bot) that joins a running server's lobby (default ws://localhost:8787, name Bot) and drives every race the host starts
- `npm run lint` / `npm run format` — ESLint (typescript-eslint) / Prettier
- `node scripts/fetch-assets.mjs` — re-download the CC0 assets (sources listed there; HDRs get peak-clamped)
- `node scripts/simplify-models.mjs` — rebuild the game-ready GLBs from `public/assets/models/src/`

## Layout
```
src/
  main.ts                 entry: engine, settings, URL flags, App, menu
  babylonSideEffects.ts   Babylon side-effect imports (we never import the barrel)
  types.ts                shared gameplay contracts (InputState, GameContext, DebugApi, ...)
  app/                    App (render loop + state machine), appStateMachine (pure reducer), AppState/GraphicsConfig
                          (contracts), Settings (localStorage, presets), FrameClock, SandboxController, Records (bests)
  net/                    protocol (wire contract), NetClient, Transport, replica contract, Interpolator, InterpDelay,
                          RttFilter, testing/ (protocol bot clients and link simulation for netsim and server-side bots)
  server/                 GameServer (lobby), ServerRace (headless authoritative race), wsServer, validate, main
  race/                   RaceSession (one race = one Scene), SimLoop, RaceManager (laps, finish), RaceClock,
                          CheckpointGates, GroundHazards (oil/spikes/mines), InputQueue, drivers (names), Autopilot, DebugApi, grid (two-wide grid
                          order from gridSeed), botField (seeded bot names/classes/paints, count/difficulty sanitizers)
  ai/                     BotDriver (one bot's brain, own seeded RNG), RacingLine (min-curvature line per track),
                          SpeedProfile (per-class speed along the line), Controller (pure pursuit + pedals),
                          HumanModel (lag, noise, corner plans, mistakes), Perception (delayed traffic frames),
                          Tactics (follow/overtake/defend/avoid), HazardAwareness (what a bot has seen on the road), Recovery (state machine), Hazards (scenery/boundary
                          grid), Combat (fire, item detours, dodge), skill (difficulty -> BotSkill), types
  core/Physics.ts         Havok WASM (cached), physics stepping
  maps/                   MapDefinition data (types.ts contract), roadDsl (straights/arcs/elevation),
                          testOval, pinewoodRidge, sunsetCanyon, index (registry)
  track/                  TrackLayout (query contract), Track (spline track), TrackSpline, TrackBuilder (road, kerbs,
                          bridges, colliders), Terrain (heightfield), RoadSurface, Boundary, Checkpoints, Obstacles
  scenery/                Scenery (seeded thin-instance placement in chunks), Placement, card trees (TreeGeometry,
                          MeshData), SceneryMaterials, TrackMaterials + TrackShadingPlugin (road/terrain/water PBR),
                          Water, FoliageWindPlugin, OccluderFadePlugin
  assets/AssetLibrary.ts  GLB/texture loading + cache shared across scenes
  vehicle/                Car, CarClass (class ids, CarSpec), RaycastVehicle, driftModel (powerslide logic), CarCamera, CarModel (assembly + materials),
                          carBody/ (per-class profiles + mountPoints, body shell, wheels, details, mounts = roof launcher/gatling meshes), Showroom (physics-free preview
                          car), restPose, paintSwatches, Damage, CarState, CarPaintPlugin,
                          ContactShadow
  pickups/, weapons/      item boxes, boost pads, item roll + fire-button routing (ItemTypes), loadout (mounts, shield
                          sectors), Projectile base, HomingMissile (Seeker / Tail-gunner / Hornet variants), DartRocket, HornetSwarm, flares,
                          blast (shared hit helpers), rollWeights, MissileVisual (look per kind), locks (single / rear / multi)
  effects/                Environment (theme, HDR sky + IBL, sun, CSM), PostProcessing, Particles, Atmosphere,
                          CarReflectionProbe, CarMotionMask, RenderScale, SkidMarks, GunFx (gatling tracers/sparks)
  ui/hud/                 Hud (in-race, Babylon GUI), Minimap, DamageDiagram
  ui/menu/                DOM menu screens, settings view, garageView (class/paint picker), Backdrop3D (menu flyover
                          scene + garage turntable)
  ui/sandbox/             sandbox panel (DOM view over app/SandboxController)
  input/Input.ts          keyboard + gamepad mapping
  config/tuning.ts        handling/gameplay numbers (map layouts live in maps/)
  debug/                  scenarios (+ headless runner), carScenarios (cars:/balance:), handlingScenarios (handling:), balanceMath, unitChecks*,
                          smoothness, lifecycle (leak checks), netScenarios, benchmark, aiScenarios/aiCombatScenarios/aiRecoveryScenarios (ai:, perf:)
  sandbox/                scenario file contract, ScenarioRunner, offline/online targets, library (scenarios/*.json)
scenarios/{offline,online}/  saved sandbox scenarios (JSON), run by sim / netsim
scripts/                  sim, netsim, server, netbot, replica-probe, run-ts, clamp-hdr, hdr-sun, fetch-assets,
                          simplify-models (.mjs); probes/*.ts are manual module tools (node scripts/run-ts.mjs <file>;
                          AI ones: racingLine, aiTrace, aiPack)
public/assets/            CC0 textures, HDRs, models (from Poly Haven), simplified GLBs
```

## Design decisions
- **Car handling = raycast vehicle**, not a pure rigid-body sim: one ray per wheel acting as
  a spring/damper, plus hand-tuned lateral grip, drift and boost forces applied to a Havok
  rigid body. "Realistic but fun" comes from tuning, so keep every number in `config/tuning.ts`.
- **Use Havok for everything else**: car-vs-car and car-vs-world collisions, projectiles,
  explosion impulses, trigger volumes for pickups and boost pads.
- **Graphics**: PBR materials with an HDR environment (`public/assets/env/`) for reflective
  car paint; post-processing via `DefaultRenderingPipeline`; GPU particles for effects.
  Prefer WebGPU when available, fall back to WebGL 2.
- **Original IP only**: no Nintendo names, characters, item designs or tracks, and no real
  car brands/logos. Genre and mechanics are fine; the content must be our own.

## First milestone (vertical slice)
1. Scene with lighting, HDR environment and post-processing
2. One drivable car on a flat test track loop with the chase camera
3. One boost pad and one item box
4. One weapon (homing missile) against a few static/dummy cars
5. Minimal HUD (speed, item slot)

Make that loop feel good before adding more cars, tracks, weapons, AI opponents or multiplayer.

## Working rules
- Gameplay changes must keep `npm run sim` green (`src/debug/scenarios.ts`); add a scenario for
  new mechanics, and a `unit:` check for new pure logic (parsing, validation, maths). The sim runs in fixed ticks and
  must stay deterministic and DOM-free. Changing scenery placement on purpose means updating `EXPECTED_PLACEMENT`.
- Gameplay code is DOM-free; the menu is a view over `App`. Graphics flags are a `GraphicsConfig`
  passed into each scene (preset + user overrides + URL flags), never a global.
- In the browser, `window.__game` is the current race's debug API (`src/types.ts` `DebugApi`; `snapshot()` carries `heldItem` = the roof item and the full `loadout`; `giveItem`/`giveItemTo` fill the item's mount, null clears all) plus
  `runScenarios(filter?)` (scenarios of the current map), `benchmark(seconds?)` (autopilot lap, real frame
  stats; needs a visible pane), `renderNow()`, `scene` and `app`.
- URL flags: `?map=<id>` or `?race` boot straight into a race (skips the menu; `?car=<class>` picks the player's car class there, unknown ids ignored), `?engine=webgl`, `?racers=N`
  (autopilot bots; `&ai=easy|medium|hard|expert` makes them AI bots), `?sandbox[=name]` (+ `&online`), online: `?server=ws://host:8787`, `?name=`, `?autodrive`, `?autostart`,
  `?lag=&jitter=&loss=`, `?netstats`.
- `?off=a,b` turns graphics features off (bisecting): any boolean key (`ssao`, `bloom`, `motionBlur`,
  `lightShafts`, `atmosphere`, `gpuParticles`, `skidMarks`, `post`), `shadows`, `aa`, `msaa`, `taa`,
  `reflections`/`probe`, `ssr`, `water`, `scenery` (foliage + grass), `foliage`, `grass`, `textures`, `fsr`.
- WebGPU allows only 16 inter-stage varyings (incl. front_facing). PBR + CSM + the SSAO prepass sit
  near the limit; one material over it invalidates the pipeline and blacks out the whole frame. Test
  every material change on WebGPU and read the first validation warnings of a fresh load.
- HDR skies must be peak-clamped (`scripts/clamp-hdr.mjs`): the raw sun disc overflows half-float
  cubemaps and turns the IBL into NaN on WebGPU.
- Babylon is imported per module (`@babylonjs/core/Maths/math.vector`, never the barrel, which
  pulls in all of Babylon). Scene components and engine extensions the barrel used to register
  live in `src/babylonSideEffects.ts`; a "not a function" / silently missing feature usually means
  an import is missing there.
- WebGPU + GPU particles: more than one `scene.render()` per engine frame breaks compute particles;
  `Particles.guardMultiRender()` flushes in that case. When driving frames by hand, leave real async
  gaps (e.g. 16 ms) between `renderNow()` calls so pipelines can compile.
- Motion blur is screen-based (`isObjectBased = false`): object-based blur exceeds WebGPU's 16
  fragment-input limit together with PBR + CSM + SSAO.
- Environment: each map's theme names an HDR sky (`public/assets/env/*.hdr`) used as skybox and
  IBL, with the sun light aligned to the sun in the image (`scripts/hdr-sun.mjs` measures it).
  The procedural sky is the fallback when no HDR is set.
- Cars are procedural (`vehicle/CarModel.ts` + `vehicle/carBody/`) until GLBs are added; a GLB model must keep the
  `CarModel` contract and take its dimensions from the class's `CarSpec`, so visuals match the physics.
- A new class is data: an entry in `CAR_CLASSES`, `TUNING.carClasses` and a `carBody` profile; then `npm run sim --
  balance` must still pass (it tunes nothing by itself: adjust the numbers until it does).
- Lint runs typescript-eslint against a TypeScript 5 copy (`typescript5` + `eslint.shim.js`, plus
  `.npmrc` legacy-peer-deps) because typescript-eslint doesn't support TS 7 yet; remove both then.
- Verify changes in the browser (run the dev server, screenshot, check console errors),
  not just with the type checker.
- Placeholder geometry (boxes/cylinders) is fine until real GLB assets are added.
