# Racing Game

A browser 3D combat racing game: kart-racer style gameplay (item boxes, weapons, boosts)
with a more realistic look — realistic cars, realistic weapons, impressive graphics and
solid physics. Think Burnout / Split/Second energy rather than a cartoon kart racer or a sim.

**Status:** vertical slice done, plus v2:
- **Menu (HTML overlay):** single player with map selection, a multiplayer placeholder, graphics/audio/controls settings, pause and results.
- **Three maps:** a flat test oval; Pinewood Ridge (hills, banked hairpin, bridge crossover, lake); Sunset Canyon (sweepers, canyon walls).
- **Scenery and look:** CC0 photo textures and HDR skies, procedural card trees, simplified CC0 rocks, shrubs and logs; fading skid marks when sliding: rubber on asphalt, soil ruts on grass/dirt (`effects/SkidMarks.ts`, `?off=skidMarks`).
- **Gameplay:** one procedural coupe, a homing missile and three parked dummy cars. Sessions take N racers
  (local / autopilot bot / external per-tick inputs; `?racers=N` adds bots) as groundwork for multiplayer; no real AI yet.
- **Open run-off:** no track walls; grass is drivable but slower, trees/rocks are solid, an invisible boundary wall
  surrounds the drivable area, and ordered checkpoint gates stop shortcuts (missed gate / wrong way warnings).
- **Damage:** cars have health; crashes and missiles cost HP, deep water floods the engine, and a wrecked car
  respawns at the last checkpoint after 2.5 s.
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
- `npm run sim` — headless acceptance scenarios for every map plus a leak/lifecycle check (Node, NullEngine + Havok); `-- <name>` filters, `-- -v` verbose
- `npm run server` — multiplayer server (ws://localhost:8787; `-- --debug` enables the sandbox debug channel for
  loopback clients); `npm run netsim` — headless network acceptance run plus the online scenario files
- `npm run lint` / `npm run format` — ESLint (typescript-eslint) / Prettier
- `node scripts/fetch-assets.mjs` — re-download the CC0 assets (sources listed there; HDRs get peak-clamped)
- `node scripts/simplify-models.mjs` — rebuild the game-ready GLBs from `public/assets/models/src/`

## Layout
```
src/
  main.ts                 entry: engine, settings, App, menu
  babylonSideEffects.ts   Babylon side-effect imports (we never import the barrel)
  types.ts                shared gameplay contracts (InputState, GameContext, DebugApi, ...)
  app/                    App (render loop + state machine), appStateMachine (pure reducer),
                          AppState/GraphicsConfig (contracts), Settings (localStorage, presets)
  net/                    protocol (wire contract), NetClient, Transport, replica contract, Interpolator,
                          testing/ (protocol bot clients and link simulation for netsim and server-side bots)
  server/                 GameServer (lobby), ServerRace (headless authoritative race), wsServer, validate
  race/                   RaceSession (one race = one Scene), SimLoop, RaceManager (laps, finish),
                          Autopilot, DebugApi
  core/Physics.ts         Havok WASM (cached), physics stepping
  maps/                   MapDefinition data (types.ts contract), roadDsl (straights/arcs/elevation),
                          testOval, pinewoodRidge, sunsetCanyon, index (registry)
  track/                  TrackLayout (query contract), Track (spline track), TrackSpline,
                          TrackBuilder (road, kerbs, barriers, bridges, colliders), Terrain (heightfield)
  scenery/                Scenery (seeded thin-instance placement in chunks), card trees,
                          TrackMaterials + TrackShadingPlugin (road/terrain/water PBR)
  assets/AssetLibrary.ts  GLB/texture loading + cache shared across scenes
  vehicle/                Car, RaycastVehicle, CarCamera, CarModel (procedural coupe)
  pickups/, weapons/      item boxes, boost pads, item roll, homing missile
  effects/                Environment (theme, HDR sky + IBL, sun, CSM), PostProcessing, Particles
  ui/hud/Hud.ts           in-race HUD (Babylon GUI)
  ui/menu/                DOM menu screens, settings view, Backdrop3D (menu flyover scene)
  ui/sandbox/             sandbox panel (DOM view over app/SandboxController)
  input/Input.ts          keyboard + gamepad mapping
  config/tuning.ts        handling/gameplay numbers (map layouts live in maps/)
  debug/                  scenarios, headless runner, lifecycle (leak) checks
  sandbox/                scenario file contract, ScenarioRunner, offline/online targets, library (scenarios/*.json)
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
  new mechanics. The sim runs in fixed ticks and must stay deterministic and DOM-free.
- Gameplay code is DOM-free; the menu is a view over `App`. Graphics flags are a `GraphicsConfig`
  passed into each scene (preset + user overrides + URL flags), never a global.
- In the browser, `window.__game` is the current race's debug API (`src/types.ts` `DebugApi`) plus
  `runScenarios()` (scenarios of the current map), `renderNow()`, `scene` and `app`.
  URL flags: `?map=<id>` or `?race` boot straight into a race (skips the menu), `?engine=webgl`,
  `?off=ssao,bloom,motionBlur,shadows,scenery,...`.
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
- The car is procedural (`vehicle/CarModel.ts`) until a GLB is added.
- Lint runs typescript-eslint against a TypeScript 5 copy (`typescript5` + `eslint.shim.js`, plus
  `.npmrc` legacy-peer-deps) because typescript-eslint doesn't support TS 7 yet; remove both then.
- Verify changes in the browser (run the dev server, screenshot, check console errors),
  not just with the type checker.
- Placeholder geometry (boxes/cylinders) is fine until real GLB assets are added.
