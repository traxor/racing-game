# Vertical slice plan (first milestone)

> This is the vertical-slice contract and it is partly historical: the 15-scenario list, the oval world
> layout and the work-package "owned by the lead" rules describe the slice as built. For the current state see
> `docs/PLAN-v2.md` (app, maps, race flow, damage, camera, online, sandbox) and `CLAUDE.md` (stack, layout,
> working rules). Tick order, conventions and the debug API below still apply.

Goal: CLAUDE.md "First milestone" — lit scene with post-processing, one drivable car on a flat
oval with a chase camera, one boost pad, one item box, a homing missile against three parked
dummy cars, minimal HUD. Read CLAUDE.md first.

## How the work is verified (the feedback loop)

1. **`npm run typecheck`** — strict TypeScript.
2. **`npm run sim`** — headless acceptance run in Node (NullEngine + real Havok WASM, no DOM).
   Runs `src/debug/scenarios.ts` against a real `RaceSession` through `game.debug` (`DebugApi` in
   `src/types.ts`): rest, accelerate, topSpeed, brakeAndReverse, steer, highSpeedTurn, drift,
   boostPad, boostPadMiss, itemBox, missileHit, missileNoTarget, wall, lap, determinism.
   `npm run sim -- steer` runs scenarios whose name contains "steer"; `-- -v` prints every check.
   Exit code 0 = all pass.
3. **Browser** (lead only): same scenarios via `await __game.runScenarios()`, console errors,
   screenshots, FPS, keyboard driving.

Module probes: before `RaceSession` exists, test your own module headless with
`node scripts/run-ts.mjs scripts/probes/<yours>.ts` (see the header of `scripts/run-ts.mjs`).
Put probes in `scripts/probes/`. Verified working pattern:

```ts
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { HavokPlugin } from "@babylonjs/core/Physics/v2/Plugins/havokPlugin";
import HavokPhysics from "@babylonjs/havok";
export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer }) {
  const hk = await HavokPhysics({ wasmBinary });
  const scene = new Scene(new NullEngine());
  scene.enablePhysics(new Vector3(0, -14, 0), new HavokPlugin(true, hk));
  scene.physicsEnabled = false;                 // we step manually
  const pe = scene.getPhysicsEngine()!;
  // ... build things ...
  for (let i = 0; i < 120; i++) { /* apply forces */ (pe as any)._step(1 / 60); }
  // pe.raycast(from, to, { collideWith: mask }) returns a PhysicsRaycastResult
}
```

## Rules for all implementers

- **Contracts are fixed**: `src/types.ts`, `src/debug/scenarios.ts`, `src/debug/headless.ts`,
  `scripts/sim.mjs` are owned by the lead. Do not edit them. If a contract or a scenario check
  seems wrong or impossible, say so in your report with your reasoning; do not work around it.
- **Only edit files you own** (listed per package). `src/config/tuning.ts` is shared: use
  targeted edits on your own section only (never rewrite the whole file), keep `[spec]` keys.
- Other packages are being written at the same time. Type errors in files you do not own are
  expected until integration; your own files must be error-free against the signatures below.
- Follow the signatures below exactly (names, parameter order, types). You may add private
  members and extra public members, not change or remove the listed ones.
- Conventions (units, axes, heading, steer sign, determinism) are at the top of `src/types.ts`.
- Import Babylon per module: `import { Vector3 } from "@babylonjs/core/Maths/math.vector"`, never the
  barrel `@babylonjs/core` (it pulls in all of Babylon). Scene components and engine extensions the barrel
  used to register live in `src/babylonSideEffects.ts` (a "not a function" error usually means a missing
  import there). Use `import type` for type-only imports between our modules
  (there are intentional circular type references).
- Babylon is v9.38, TypeScript 7 strict with `noUnusedLocals`/`noUnusedParameters`. When unsure
  of an API, read the `.d.ts` in `node_modules/@babylonjs/core` instead of guessing.
- **Headless safety**: anything in the sim path (Track, Car, RaycastVehicle, pickups, weapons,
  RaceManager, Physics, RaceSession in headless mode) must work under NullEngine in Node: no `window`,
  `document`, canvas, `DynamicTexture`, GUI, particles, post-processing or `performance.now()`
  there. Plain meshes and PBR/Standard materials are fine.
- No randomness or wall-clock time in the sim: `ctx.rng()`, `ctx.time`, and the `dt` you are given.
- All tunable numbers live in `TUNING` (`src/config/tuning.ts`).
- Placeholder geometry only (boxes, cylinders, ribbons). Original IP: no real brands or
  existing-game names/designs.
- No new npm dependencies. Do not run `npm run dev` or a browser; the lead does that.
- Report at the end: what you built, what you verified and how (paste probe/sim output), any
  deviations, anything you are unsure about. Be factual: say so if something is untested.

## Sim architecture (fixed timestep)

`scene.physicsEnabled = false`; `RaceSession.tick()` advances one fixed step of `TUNING.sim.fixedDt`:

0. `restorePhysicsPose()` on every car (undoes a render-interpolated pose, no-op otherwise)
1. input: the bots' traffic view is captured and every bot brain runs (`Traffic.capture`, `captureWorld`: cars, boxes,
   missiles, hazards and barriers as the bots see them); then each racer's input is resolved (autopilot > debug override >
   `Input.poll()` / bot / network input; neutral in headless)
2. per racer, while racing and not wrecked: item buttons -> `routeItemInput` (`pickups/ItemTypes.ts`, `weapons/loadout.ts`):
   the rising edge of `useItem` (Primary fire) presses the roof item, of `useSecondary` the rear item (`onPress(aim)`,
   aim "back" while `lookBack` is held; a returned `true` uses a charge), held buttons call `onHold`, releases
   `onRelease`; then `tickItems` (cooldowns, shield lifetimes, `tick` hooks). **The gatling fires here**: its spin-up,
   heat, turret slew and hitscan rounds (`weapons/gatling.ts`) run in `tickItems` against the car poses the last physics
   step left, and hit damage is applied at once. `reset` -> put the car back on the track
3. `car.update(dt, input)` for every car (dummies get `NEUTRAL_INPUT`): applies the forces. The per-wheel grip multiplier
   the oil residual wrote last tick (`OilyTyres`, `race/GroundHazards.ts`) goes into `RaycastVehicle.update`
4. `pickup.update(dt)` (a car in reach takes the box), `boostPad.update(dt)`, each weapon `update(dt)` (missiles, darts,
   hornets, tail-gunner shots move, test their contacts and explode), `barrier.update(dt)` (ageing); dispose weapons
   that are `done`
5. physics step: `stepPhysics` (Havok syncs bodies to nodes), car-vs-car, car-vs-world and car-vs-barrier contacts included
6. post: `car.postPhysics(dt)` for every car (crash damage, the ram plate's damage transfer and shove, bumper shields
   absorbing hits), then `stepHazards`: barriers cache their pose and despawn (ttl, off the road, fell), ground hazards
   age, every car's four wheel contacts are tested against oil / spikes / mines (oil writes the grip multipliers for the
   next tick, spikes puncture wheels, a mine goes off), then `drainShields` (queues `shieldHit` / `shieldBreak` events),
   wreck respawns, `clock.advance`, `raceManager.update(dt)` (laps, gates, positions), `time += dt`, `tick++`,
   `checkFinish`

The order the weapons plan wrote down was items -> physics prep -> Havok -> projectiles/hitscan -> hazards vs wheels ->
damage/shields -> pickups -> race manager. The code differs in two places, on purpose: missiles and the gatling resolve
their hits *before* the physics step (steps 2 and 4, against last tick's poses, which the bots also see), and pickups are
taken in step 4, not after the step. Everything that needs the new contact data (crash damage, shields, hazards vs wheels)
is after the step. Ground hazards act with one tick of latency on the grip (written in 6, used in 3 of the next tick).

The browser render loop gets a vsync-aligned frame time from `FrameClock` (`src/app/FrameClock.ts`),
accumulates it in `SimLoop` and runs 0..4 ticks per frame (when `realtime` is on). Then it places each
car and weapon at its render pose between the last two ticks (`SimLoop.alpha`, `Car.applyRenderPose`,
`Weapon.applyRenderPose`), updates camera, particles, HUD and renders. `debug.advance()` runs
ticks only. Presentation (camera, particles, HUD, post-processing, wheel visuals interpolation)
is never needed for the sim to be correct.

World layout (from `TUNING.track`, `TUNING.layout`, `TUNING.dummies`): oval, straights along Z at
x = +60 (driven toward +Z, heading 0) and x = -60 (driven toward -Z, heading PI), semicircles
centred at (0, +150) and (0, -150); so the lap turns left. Ground is flat at y = 0 everywhere
(700 x 700), the infield is empty and drivable (scenarios use it as a skid pad). Player spawn
(60, -140) heading 0. Item box at (60, 60). Boost pad at (-60, 50) heading PI. Dummies at
(64.5, 130) heading 0, (-64.5, -60) and (-64.5, -120) heading PI.

---

## Package A — world & core plumbing

Owns: `src/core/Physics.ts`, `src/track/Track.ts`, `src/input/Input.ts`,
`src/race/RaceManager.ts` (moved from core/ in v2). Tuning sections: `sim`, `track`, `layout`, `dummies`.

```ts
// core/Physics.ts
/** Browser: pass nothing (load the wasm with `import url from "@babylonjs/havok/lib/esm/HavokPhysics.wasm?url"`
 *  and HavokPhysics({ locateFile: () => url })). Node: pass wasmBinary. */
export async function initPhysics(scene: Scene, wasmBinary?: ArrayBuffer): Promise<HavokPlugin>;
// enables physics with gravity (0, TUNING.sim.gravity, 0), sets scene.physicsEnabled = false,
// fixed timestep TUNING.sim.fixedDt.
export function stepPhysics(scene: Scene, dt: number): void;

// track/Track.ts
export class Track {
  constructor(scene: Scene);
  readonly waypoints: Vector3[];      // closed centreline at y = 0, ~waypointSpacing apart, in driving
                                      // order; waypoints[0] is on the start line at (turnRadius, spawnZ + 5)
  readonly length: number;            // centreline length in metres
  readonly halfWidth: number;
  readonly spawn: Spot;               // player
  readonly dummySpots: Spot[];        // 3, order: main straight first, then back straight by TUNING order
  readonly pickupSpots: Vector3[];    // ground positions (y = 0)
  readonly boostPadSpots: Spot[];
  readonly shadowCasters: AbstractMesh[];   // e.g. walls
  /** Nearest centreline point: waypoint index, distance from the centreline (>= 0), progress 0..1,
   *  and the driving-direction heading there. Must be cheap (called every tick). */
  nearest(position: Vector3): { index: number; distance: number; progress: number; heading: number };
  dispose(): void;
}
```
- Ground: one static box collider, top face at y = 0, membership `CollisionGroup.GROUND`.
  Visual: asphalt-coloured ribbon for the track on top of a darker/greener ground, start line,
  simple lane/edge markings if cheap. `receiveShadows = true`.
- Barriers on both edges all the way round (straight boxes on straights, short box segments on
  the curves, no gaps a car could squeeze through or snag on: overlap segments slightly).
  Static bodies, membership `CollisionGroup.WALL`, low friction (~0.1) so cars slide along them.
  Inner face of each barrier exactly `halfWidth` from the centreline.
- `Input`: `export class Input { constructor(); poll(): InputState; dispose(): void }`.
  Keyboard: W/Up throttle, S/Down brake, A/D or Left/Right steer, Space or Shift drift,
  E or F or Ctrl Primary fire (roof weapon), Q Secondary fire (rear item), C Look back (held), R reset.
  Gamepad (standard mapping): RT throttle, LT brake, left stick X steer (deadzone), A drift, X Primary fire,
  B or LB Secondary fire, RB Look back, Y reset. Combine keyboard + gamepad. Clear keys on blur.
- `RaceManager`: `export class RaceManager { constructor(track: Track, cars: readonly Car[]);
  update(dt: number): void; lap(car: Car): number; progress(car: Car): number;
  position(car: Car): number /* 1-based */; reset(): void }`.
  Lap counting by waypoint progress: a lap completes when progress wraps forward past the start
  line after the car has passed through the far half of the track (so reversing over the line or
  teleporting does not count; a teleport must just resync without counting). Use only
  `car.position` from Car.
- Probe: build Track in a NullEngine scene; assert waypoints are closed and evenly spaced,
  `nearest()` is right at a few known points (e.g. (60,0,0) -> distance 0, heading 0; (-60,0,0) ->
  heading PI; (52,0,0) -> distance 8), rays straight down hit GROUND everywhere on the track, and
  horizontal rays from the centreline hit a WALL at halfWidth at ~40 places round the lap.

## Package B — vehicle

Owns: `src/vehicle/RaycastVehicle.ts`, `src/vehicle/Car.ts`, `src/vehicle/CarCamera.ts`.
Tuning sections: `car`, `camera`, `autopilot` (values only; race/Autopilot.ts implements it).

```ts
// vehicle/Car.ts
export interface CarOptions { name: string; spot: Spot; color: Color3; isPlayer: boolean }
export class Car {
  constructor(scene: Scene, opts: CarOptions);
  readonly name: string;
  readonly isPlayer: boolean;
  readonly root: TransformNode;         // chassis node driven by the physics body (rotationQuaternion set)
  readonly body: PhysicsBody;           // dynamic, box shape, membership CAR, collides GROUND|WALL|CAR|TRIGGER... (not own rays)
  readonly vehicle: RaycastVehicle;
  readonly meshes: AbstractMesh[];      // for shadows
  loadout: Loadout;                     // roof / front / rear MountedItem | null (weapons/loadout.ts)
  hitCount: number;
  update(dt: number, input: InputState): void;   // before the physics step
  postPhysics(): void;                            // after the step: cache position/velocity/basis
  readonly position: Vector3;           // world, valid after postPhysics (and right after construction/teleport)
  readonly forward: Vector3;            // unit, world
  readonly right: Vector3;
  readonly up: Vector3;
  readonly velocity: Vector3;
  readonly speedKmh: number;            // |velocity| * 3.6
  readonly forwardSpeed: number;        // m/s signed
  readonly lateralSpeed: number;        // m/s signed (+ = sliding right)
  readonly heading: number;
  readonly wheelsGrounded: number;      // 0..4
  readonly boosting: boolean;
  readonly drifting: boolean;           // drift held, on the ground, above driftMinSpeedKmh
  applyBoost(duration: number): void;   // (re)starts a boost: remaining = max(remaining, duration)
  onHit(impulse: Vector3, point: Vector3): void;  // hitCount++, applies the impulse at the point
  teleport(spot: Spot, speedMs?: number): void;   // on the ground at rest height, upright, zero angular
                                                  // velocity, linear = forward * speedMs, boost/steer state cleared
  updateVisuals(dt: number): void;      // render-only: wheel spin/steer/suspension, body roll if any
  dispose(): void;
}

// vehicle/RaycastVehicle.ts
export class RaycastVehicle {
  constructor(scene: Scene, body: PhysicsBody, chassis: TransformNode);
  update(dt: number, input: InputState): void;
  readonly wheelsGrounded: number;
  readonly wheels: readonly { grounded: boolean; compression: number; steerAngle: number; spin: number;
                              localAnchor: Vector3 }[];   // FL, FR, RL, RR
  boostTimeLeft: number;
  readonly drifting: boolean;
  resetState(): void;
}

// vehicle/CarCamera.ts   (browser only; never constructed headless)
export class CarCamera {
  constructor(scene: Scene, target: Car);
  readonly camera: FreeCamera;          // or UniversalCamera / TargetCamera
  update(dt: number): void;             // smoothed chase, speed-based FOV, shake
  shake(amount: number): void;          // 0..1
  snap(): void;                         // jump straight to the ideal pose (after teleport/reset)
}
```
- Raycast vehicle as in CLAUDE.md: 4 rays cast down the chassis' local -Y from the wheel anchors
  using `scene.getPhysicsEngine()!.raycast(from, to, { collideWith: CollisionGroup.GROUND })`;
  spring/damper force along the ground normal at each wheel contact; engine/brake/reverse force
  along the forward direction projected on the ground; lateral grip per axle cancelling sideways
  velocity at the contact (clamped by load, so it can slide); speed-sensitive steering; drift =
  reduced rear grip while `input.drift`; boost force while `boostTimeLeft > 0`; air drag, rolling
  resistance, downforce. No drive/grip forces from wheels that are in the air.
- Forces must be applied so they act in the *next* physics step (applyForce at world point, or
  applyImpulse(force * dt)). Read velocity from the body (`getLinearVelocityToRef`,
  `getAngularVelocityToRef`), poses from `root.position` / `root.rotationQuaternion`.
- Low centre of mass (`body.setMassProperties`), sensible inertia; chassis box friction low so
  wall scrapes do not spin the car violently. Dummies are the same `Car` class with neutral
  input: they must sit still (parking brake behaviour when input is neutral and speed ~0) but
  move when shoved.
- Top speed without boost converges to `maxSpeedKmh` (taper engine force near the limit
  rather than relying on drag alone); boosting pushes beyond it up to ~`boostMaxSpeedKmh`, then
  speed decays back within a few seconds.
- Look: placeholder but car-like — low body, cabin, 4 cylinder wheels, PBR car paint
  (metallic ~0.9 / roughness ~0.25, `clearCoat` enabled), dark glass, emissive tail lights and
  head lights. Wheels are visual only (children of root, no colliders).
- **Your acceptance target** (the lead's scenarios, read them in `src/debug/scenarios.ts`):
  rest, accelerate, topSpeed, brakeAndReverse, steer, highSpeedTurn, drift, wall, determinism.
  Write `scripts/probes/vehicle.ts` reproducing those checks on a flat GROUND box (and one WALL
  box for the wall case) without RaceSession/Track, and tune until they pass with margin. This is the
  most important and hardest package: iterate on the probe; report the final numbers.

## Package C — gameplay: pickups, boost pad, weapons

Owns: `src/pickups/PickupBox.ts`, `src/pickups/BoostPad.ts`, `src/pickups/ItemTypes.ts`,
`src/weapons/Weapon.ts`, `src/weapons/HomingMissile.ts`. Tuning: `boostPad`, `pickup`, `missile`.

```ts
// pickups/PickupBox.ts
export class PickupBox {
  constructor(ctx: GameContext, groundPosition: Vector3);
  readonly position: Vector3;      // ground position as given
  readonly active: boolean;
  update(dt: number): void;        // respawn timer (sim) — spin animation may also live here
  reset(): void;                   // active again immediately
  dispose(): void;
}
// pickups/BoostPad.ts
export class BoostPad {
  constructor(ctx: GameContext, spot: Spot);
  readonly spot: Spot;
  update(dt: number): void;
  reset(): void;
  dispose(): void;
}
// pickups/ItemTypes.ts
export interface ItemDef { id: ItemId; name: string; color: string /* css, for the HUD */;
  slot: MountSlot; button: "primary" | "secondary" | "none"; charges: number; maxCharges: number; // TUNING.weapons.items
  weight(racePosition: number, totalCars: number, loadout: Loadout): number;
  onPress(ctx: GameContext, owner: Car, item: MountedItem, aim: "front" | "back"): boolean; // true = used a charge
  onHold?(...): void; onRelease?(...): void; tick?(...): void }
export const ITEMS: Record<ItemId, ItemDef>;
export function rollItem(ctx: GameContext, car: Car): ItemId | null; // weighted by race position, only items the loadout can accept, uses ctx.rng(); null = full
export function routeItemInput(ctx, car, edges, input, dt): void;   // button edges/holds -> item hooks
export function tickItems(ctx, car, dt): void;
// weapons/Weapon.ts
export interface Weapon { readonly done: boolean; readonly kind?: string; update(dt: number): void; dispose(): void }
// weapons/Projectile.ts: abstract kinematic base (pos/dir, prev pose, age, netPose) shared by projectile weapons
// weapons/HomingMissile.ts
export class HomingMissile implements Weapon {
  constructor(ctx: GameContext, owner: Car, target: Car | null, aim?: "front" | "back"); // back: launched backward
  static pickTarget(ctx: GameContext, owner: Car, aim?: "front" | "back"): Car | null;   // nearest car inside lockRange and lockCone ahead
  ...
}
```
- Pickup box and boost pad are Havok **trigger volumes** (shape `isTrigger = true`, membership
  `CollisionGroup.TRIGGER`, static body), detected through the Havok plugin's
  `onTriggerCollisionObservable` (get the plugin from `ctx.scene.getPhysicsEngine()!.getPhysicsPlugin()`),
  mapped to cars with `ctx.carFromBody(body)`. Cars' shapes have membership `CollisionGroup.CAR`.
  Check in a probe that triggers really fire with manual stepping; if after a real effort they do
  not, fall back to an oriented-box overlap test against `car.position` in `update(dt)` and
  say so in your report.
- PickupBox: any car without an item that touches an active box gets `rollItem()`, box goes
  inactive (hidden, no pickup) for `TUNING.pickup.respawnTime` then returns. A car that already
  holds an item passes through without consuming it. Visual: hovering, spinning, emissive
  semi-transparent cube.
- BoostPad: any car touching it gets `car.applyBoost(TUNING.boostPad.duration)`; while a car
  stays on the pad do not stack/extend indefinitely (applyBoost already takes the max). Visual:
  flat emissive strip with chevrons/stripes pointing along the spot heading, slightly above y = 0
  (no z-fighting), `ctx.particles?.boostPadFlash?.` is not required.
- HomingMissile: spawns ahead of the owner (`spawnAhead`, `spawnUp`), flies at `speed`, steers
  toward the target at up to `turnRate` (aim at the target's position + a little lead), stays a
  little above the ground, never hits its owner, proximity fuse `hitRadius` against the target
  **and any other non-owner car** it passes, explodes on a WALL too (raycast or contact),
  self-destructs after `lifetime`. Without a target it flies straight. Kinematic motion you
  integrate yourself is fine and preferred (deterministic); it does not need a dynamic body.
  Explosion: `car.onHit(impulse, point)` for the struck car with an impulse of
  `explosionImpulse` directed away + upward (tuned so a 1200 kg car is clearly shoved and hops
  but does not fly: see scenario `missileHit`), smaller falloff impulse (no hitCount) for other
  cars within `explosionRadius`; `ctx.particles?.explosion(pos)`, `ctx.shakeCamera(...)` scaled by
  distance to `ctx.player`. `done = true` after exploding/expiring; `dispose()` removes meshes
  and stops the trail (`ctx.particles?.missileTrail(node)` returns `{ stop(): void }`).
  Visual: small dark cylinder + cone with an emissive exhaust.
- Particles API you may call (optional-chained, it is null headless):
  `explosion(position: Vector3): void`, `missileTrail(emitter: AbstractMesh): { stop(): void }`,
  `pickupBurst(position: Vector3): void`.
- Probe `scripts/probes/gameplay.ts`: a fake `GameContext` and a minimal fake car object
  (`{ position, forward, body, heldItem, hitCount, applyBoost, onHit, ... } as unknown as Car`, with
  a real dynamic box body with membership CAR) on a GROUND box: drive the box through the trigger
  volumes by setting velocity, check pickup/respawn/boost; fire a missile at an offset target and
  check it hits within ~2 s, that a missile with no target expires at `lifetime`, and that the
  owner is never hit. Report output.

## Package D — presentation

Owns: `src/effects/PostProcessing.ts`, `src/effects/Particles.ts`, `src/effects/Environment.ts`
(new), `src/ui/hud/Hud.ts` (was `src/ui/Hud.ts`). Tuning: `graphics`, `hud`. Browser-only code (never constructed headless),
but must type-check. You cannot run it; be conservative, read the `.d.ts` for every API you use,
guard optional features with try/catch + console.warn so one unsupported effect never blanks the game.
The engine may be **WebGPU or WebGL2**: only use features that work on both.

```ts
// effects/Environment.ts
export interface Environment { sun: DirectionalLight; shadows: ShadowGenerator | null;
  addShadowCasters(meshes: AbstractMesh[]): void; dispose(): void }
export function createEnvironment(scene: Scene): Environment;
// effects/PostProcessing.ts
export class PostProcessing {
  constructor(scene: Scene, camera: Camera);
  setBoost(amount: number): void;     // 0..1: stronger motion feel while boosting (e.g. chromatic aberration / bloom kick)
  dispose(): void;
}
// effects/Particles.ts
export class Particles {
  constructor(scene: Scene);
  attachCar(car: Car): void;                       // exhaust smoke, boost flames (on while car.boosting), drift tyre smoke (car.drifting)
  update(dt: number): void;                        // per render frame: toggle/scale emitters from car state
  explosion(position: Vector3): void;              // fireball + smoke + sparks + a short-lived point light
  missileTrail(emitter: AbstractMesh): { stop(): void };
  pickupBurst(position: Vector3): void;
  sparks(position: Vector3, normal: Vector3): void;
  dispose(): void;
}
// ui/hud/Hud.ts
export interface HudState { speedKmh: number; item: ItemId | null; boosting: boolean;
  lap: number /* completed */; totalLaps: number; position: number; totalCars: number; fps: number }
export class Hud { constructor(scene: Scene); update(state: HudState): void; dispose(): void }
```
- Environment: there is no HDR file in `public/assets/env/` and we must not download one, so
  build a procedural sky: a gradient sky (large inverted sphere/box with a simple emissive
  gradient — e.g. vertex colours or a small `ShaderMaterial`; late-afternoon look: warm low sun,
  blue-to-haze gradient), a `DirectionalLight` sun matching it with a `CascadedShadowGenerator`
  (fallback: plain `ShadowGenerator`) when `TUNING.graphics.shadows`, a `HemisphericLight` fill, and
  `scene.environmentTexture` for PBR reflections generated from that sky (e.g. a `ReflectionProbe`
  rendering only the sky mesh once — `refreshRate = RENDER_ONCE` — or a small procedurally filled
  cube texture). If `public/assets/env/environment.env` exists later it should be preferred: leave
  a clearly marked hook, do not implement loading speculatively beyond a few lines. Light fog toward
  the horizon colour. `scene.clearColor` set. Sky mesh: `infiniteDistance`, not pickable, excluded from shadows.
- PostProcessing: `DefaultRenderingPipeline` (HDR on) with ACES tone mapping, exposure/contrast
  from tuning, bloom, FXAA (plus `samples = 4` if supported), subtle vignette, sharpen low, chromatic
  aberration driven by `setBoost`; optional `SSAO2RenderingPipeline` and motion blur behind the
  tuning flags, each in try/catch. Depth of field off by default.
- Particles: prefer `GPUParticleSystem` when `GPUParticleSystem.IsSupported`, else
  `ParticleSystem` — write one small factory so every preset works with either. Particle
  textures are generated in code (`DynamicTexture` radial gradient: soft blob, spark), no asset
  files. One-shot effects must dispose themselves. Keep counts sane (explosion a few hundred).
- HUD with `@babylonjs/gui` `AdvancedDynamicTexture.CreateFullscreenUI`: bottom-right
  speed (big number + "km/h"), a boost indicator, bottom-left or top-left item slot (framed box
  showing the item name / a simple drawn icon, empty state), top-right lap "1/3" and position,
  small FPS counter. Clean modern racing-HUD styling, readable over a bright scene, scales with
  resolution (`idealHeight`/`renderAtIdealSize` or percentage sizes). Only touch controls when a
  value changed. The HUD must not be blurred/bloomed by post-processing: `DefaultRenderingPipeline`
  is attached to the game camera; make sure the GUI layer renders after it (document in a comment
  what you relied on, the lead will check visually).

## Package E — integration (after A–D)

Owns: `src/race/RaceSession.ts` (was `src/core/Game.ts`, split in v2 into RaceSession + SimLoop +
Autopilot + DebugApi, see `docs/PLAN-v2.md`), `src/app/App.ts` + `src/main.ts`, may fix integration bugs in any `src/` file except the
lead-owned ones (keep the contracts).

```ts
// race/RaceSession.ts (the v1 `Game`; the API is in docs/PLAN-v2.md "RaceSession API")
export class RaceSession {
  static create(opts: RaceSessionOptions): Promise<RaceSession>;
  readonly scene: Scene;
  readonly debug: DebugApi;        // src/types.ts — semantics in the doc comments there
  frame(dt: number): void;         // browser: App's render loop calls this (sim ticks + visuals + render)
  dispose(): void;
}
```
- Implements `GameContext` (`src/types.ts`), the tick order above, the debug API (incl. reset,
  teleport, autopilot: pure-pursuit steering toward a waypoint `lookAhead` metres ahead, slows to
  `cornerSpeedKmh` for the curves, must lap cleanly — scenario `lap`), seeded RNG (mulberry32 with
  `TUNING.sim.rngSeed`).
- Headless: no camera, input, particles, HUD, post-processing, environment. Browser: all of them.
- `main.ts`: try `WebGPUEngine` (when `navigator.gpu`, `TUNING.graphics.preferWebGPU`, and URL has
  no `?engine=webgl`), `await initAsync()`, fall back to WebGL2 `Engine` on any failure; resize
  handling; `App.create` (owns the render loop); `App` exposes (debug mode only since v13) `window.__game = Object.assign(session.debug,
  { runScenarios: (filter?) => results, formatResults, ... })` using `src/debug/scenarios.ts`; show a
  readable error overlay if startup throws.
- `snapshot().engine` is `"webgpu"`, `"webgl2"` or `"null"`.
- Done when `npm run typecheck`, `npm run build` and `npm run sim` all pass.
