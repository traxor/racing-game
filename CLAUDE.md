# Racing Game

A browser 3D combat racing game: kart-racer style gameplay (item boxes, weapons, boosts)
with a more realistic look — realistic cars, realistic weapons, impressive graphics and
solid physics. Think Burnout / Split/Second energy rather than a cartoon kart racer or a sim.

**Status:** first milestone (vertical slice) implemented with procedural geometry: drivable
car (procedural coupe) on a flat oval, chase camera, one boost pad, one item box, homing missile vs three parked
dummy cars, HUD, procedural sky, post-processing, particles. See `docs/PLAN.md` for the module
contracts.

## Stack
- **Babylon.js 9** (`@babylonjs/core`, `gui`, `loaders`), ES module imports
- **Havok physics** (`@babylonjs/havok`, WASM) via Babylon's Physics V2 `HavokPlugin`
- **TypeScript** (strict) + **Vite**
- Assets as **glTF/GLB** in `public/assets/`

## Commands
- `npm run dev` — dev server
- `npm run typecheck` — type check only
- `npm run build` — type check + production build
- `npm run sim` — headless acceptance scenarios (Node, NullEngine + Havok); `-- <name>` filters, `-- -v` verbose

## Layout
```
src/
  main.ts                 entry: engine on #renderCanvas, init Havok, start Game
  core/Game.ts            engine, scene, render loop, wires systems
  core/Physics.ts         load Havok WASM, enable physics on scene
  core/RaceManager.ts     countdown, laps, checkpoints, positions, finish
  vehicle/Car.ts          car entity: mesh + body + controller
  vehicle/RaycastVehicle.ts  raycast suspension, grip, steer, drift, boost
  vehicle/CarCamera.ts    chase camera (speed FOV, hit shake)
  track/Track.ts          track mesh, colliders, checkpoints, spawns, pickup spots
  pickups/PickupBox.ts    item box trigger, random item, respawn
  pickups/BoostPad.ts     fixed boost strips
  pickups/ItemTypes.ts    item roster + weighted roll by race position
  weapons/Weapon.ts       base interface: use / update / dispose
  weapons/HomingMissile.ts  first weapon
  effects/PostProcessing.ts  DefaultRenderingPipeline (bloom, tonemap, blur, DoF, SSAO)
  effects/Particles.ts    GPU particle presets (exhaust, boost, sparks, smoke, explosions)
  ui/Hud.ts               speed, lap, position, item slot, countdown
  input/Input.ts          keyboard + gamepad mapping
  config/tuning.ts        all tunable numbers in one place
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
- In the browser, `window.__game` is the debug API (`src/types.ts` `DebugApi`) plus
  `runScenarios()`, `renderNow()`, `scene`. URL flags: `?engine=webgl`, `?off=ssao,bloom,...`
  (sets `TUNING.graphics.<key> = false`).
- Babylon is imported per module (`@babylonjs/core/Maths/math.vector`, never the barrel, which
  pulls in all of Babylon). Scene components and engine extensions the barrel used to register
  live in `src/babylonSideEffects.ts`; a "not a function" / silently missing feature usually means
  an import is missing there.
- WebGPU + GPU particles: more than one `scene.render()` per engine frame breaks compute particles;
  `Particles.guardMultiRender()` flushes in that case. When driving frames by hand, leave real async
  gaps (e.g. 16 ms) between `renderNow()` calls so pipelines can compile.
- Motion blur is screen-based (`isObjectBased = false`): object-based blur exceeds WebGPU's 16
  fragment-input limit together with PBR + CSM + SSAO.
- Environment: IBL comes from the procedural sky (probe, then prefiltered with HDRFiltering).
  If `public/assets/env/environment.env` exists it is used instead. `bakeEnvironment()` in
  `effects/Environment.ts` can bake the sky to .env, but a baked file showed a small black patch
  near the sun in its sharpest mip (unresolved), so none is checked in.
- The car is procedural (`vehicle/CarModel.ts`) until a GLB is added.
- Verify changes in the browser (run the dev server, screenshot, check console errors),
  not just with the type checker.
- Placeholder geometry (boxes/cylinders) is fine until real GLB assets are added.
