# v35: visible car damage

Goal: cars crumple where they were hit and lose parts as the damage grows: scuffed paint, dents, cracked lights and
glass, a hanging bumper, a missing hood or door with the structure behind it showing. Every zone and every part is
independent, so any combination works from one set of geometry per car class.

Presentation only: no handling, HP, collider, mount anchor or launch point changes. Status: WP0 done (merge and cost test, see below); nothing of the feature is built.

## What we have

- `Damage.ts`: 7 gameplay parts (4 wheels, front, rear, engine) and a hit angle on every hit (`HitSpec.fromAngleDeg`).
  The parts are too coarse for looks: a door hit only shows up as "both right wheels".
- `CarModel.ts`: the body is procedural and merged to 7 static meshes per car (one per material). Each car owns its
  geometry already, so it can be changed per car without copying anything.
- Visible damage today: wheel camber and wobble, hood smoke, fire on a wreck. The body never changes.

Measured on the current bodies (headless probe, this Mac, 12 overlapping dents over every body vertex + new normals):

| Class   | Body + wheels | Paint mesh  | Longest paint edge | Dent the whole body |
| ------- | ------------- | ----------- | ------------------ | ------------------- |
| Striker | 15.6k tris    | 1,849 verts | 0.90 m             | 0.53 ms (p95 0.55)  |
| Bulwark | 16.2k tris    | 1,753 verts | 1.75 m             | 0.55 ms (p95 0.58)  |
| Wasp    | 15.3k tris    | 1,720 verts | 1.38 m             | 0.50 ms (p95 0.52)  |
| Lance   | 14.3k tris    | 1,915 verts | 0.83 m             | 0.48 ms (p95 0.50)  |

Two conclusions: denting on the CPU is cheap enough to do once per hit, and the panels are too coarse to dent well
(they need extra vertices). GPU upload and phones are not measured yet: WP0 does that first.

## Approach: one mesh, changed only when damage changes

On a damage change we rewrite the car's vertex positions and normals once. Between hits it costs nothing.

- **Dents and crumple:** vertices move by a pure function of the zone levels.
- **Missing part:** its vertices collapse to a point. No index rebuild, no extra mesh, no extra draw call.
- **What is behind it** (engine bay, door frame, boot floor, dark window openings): built into the same meshes, collapsed
  while covered, unfolded when the cover goes.
- **Shadows, depth, mirror and the reflection probe** draw the same buffers, so they match without extra work.

Rejected:

- _Model variants / morph targets per part:_ the permutations or the memory we want to avoid.
- _Denting in the vertex shader:_ runs every frame in every pass, and shadow and depth passes use other shaders.
- _One mesh per panel:_ about 20 more draws per car, times every pass, times 8 cars; the game is draw-call bound.

## State: 10 zones, 3 bits each

New `vehicle/bodyDamage.ts` (pure, no Babylon): 8 sectors of 45 degrees (front, front-right, right, ...) plus roof and
underbody, each 0..100, shown as level 0..7.

- Fed in `CarHealth.hit`, after shields: `zone += hpLost / maxHealth * 100 * weight * gain`. Weight 0.6 for the struck
  sector and 0.2 for each neighbour, blended by angle; gain starts at 2.2 (one Seeker in the nose = front level 4).
- Roof: Skyhammer hits and roof landings. Underbody: hard landings. Spikes, water and the chain wrap dent nothing.
- Wheels and engine keep using the existing `parts` (flat tyre, smoke).
- Repair kit, respawn and reset set everything to 0. A wreck adds levels through a pure `wreckLevels()`.
- The look is a pure function of (levels, car class, seed). Late joiners, spectators and repairs are then correct
  without replaying any hit.

**Online:** all 10 levels pack into one 30-bit integer, `NetCar.bd`, left out when 0 (additive, no protocol bump).
Clients show the server's value and never predict it: `stateMismatch` must skip it, like `gearbox`, or every hit causes
a replay. Touches `protocol.ts`, `Interpolator.ts`, `nearCars.ts`, `Prediction.ts`, `RaceSession.captureNet`.

## What each level shows

| Level | Look                                                                         |
| ----- | ---------------------------------------------------------------------------- |
| 1     | Scratches, scuffed paint                                                     |
| 2     | Shallow dents                                                                |
| 3     | Deeper dents, cracked light on that corner, cracked side glass               |
| 4     | Crumple starts (the hood buckles), bumper or mirror hangs, that light is out |
| 5     | Bumper, splitter or mirror gone, glass out                                   |
| 6     | Hood, door, boot lid or wing gone, structure visible                         |
| 7     | Full crush depth, bare metal and soot                                        |

**Parts as data** (`vehicle/carBody/damageParts.ts`): id, zones, levels for "hangs" and "gone", hinge, what it uncovers.
Front bumper with splitter and grille, hood, rear bumper with diffuser and plate, boot lid, wing or spoiler, and left /
right: door, mirror, headlight, tail light, side glass, exhaust; also windscreen and rear screen. A new part is one row
plus a tag on its geometry.

**Limits that keep it believable**

- Crush depth is at most 0.26 m front and rear, 0.10 m on doors, 0.08 m on the roof, and always stops short of the tyres.
  The collider does not shrink, so more would leave a visible gap at walls.
- Fenders, pillars and the roof dent but never come off.
- Wheels stay on while the car drives (flat and tilted); one or two may come off on a wreck.
- Weapon mounts and bumper shields follow the surface they stand on. Each bay has a cross rail under its mount, so the
  Grapple does not float when the hood is gone.

## Rendering

- **Panels:** `body.ts` splits the shell along panel lines with doubled seam vertices that keep their normals, and adds
  vertices where edges are longer than 0.12 m. `merge()` returns the vertex range of every part.
- **Normals:** recomputed only for vertices that moved; welded seams are averaged, untouched vertices keep their own.
- **Paint scratches and wear:** in `CarPaintPlugin`, on the dents themselves. The strongest dent of each zone goes to the
  shader as a uniform (position and strength, 10 `vec4`); with the object-space position it already computes, the paint
  shows scratches along the impact direction around a dent, primer and bare metal on the folds, soot at level 7. No
  texture and no new varying (WebGPU's limit of 16); always compiled, so damage never recompiles; an undamaged car skips
  the block. Only painted pixels pay for it. Off on low. Cost not measured yet: see WP4.
- **Buffer writes:** positions and normals are created updatable at build time and written with `VertexBuffer.update()`.
  Never `mesh.updateVerticesData()`: it marks every material of the car dirty on each call (measured in WP0).
- **Flying parts** (`effects/PartDebris.ts`): a part that comes off is copied, dents included, into a pooled mesh and
  thrown with the car's velocity, reusing `debrisMath`. 12 pooled meshes (6 on low), one draw each, no physics, gone after
  about 6 s. They use the vertex-coloured weapon material from v34, so there is no new shader variant.
- **Scheduling:** one car update per frame, the viewed car first; cars beyond 60 m wait until they are near. Parts fly only
  for a rise seen live, never on a late join or a repair.
- **Setting:** `GraphicsConfig.carDamage` off / low / high. Low: no added vertices, no paint wear, half the debris. The
  toggle and effects apply live; vertex density from the next race.
- The headless sim, the server and the garage build none of this geometry.

## Work packages

1. **WP0 Base and proof: done.** v33 and `feat/weapon-models` are merged on `feat/car-damage`; results below.
2. **WP1 State.** `bodyDamage.ts`, the feed in `CarHealth`, `CarState`, `NetCar.bd`, unit and netsim checks.
3. **WP2 Geometry.** Panel split, added vertices, part ranges, inner structure, all four classes. An undamaged car must
   look the same as today.
4. **WP3 Deformer.** Sharp folds first (see Risks). `carBody/deform.ts` (pure): crumple, dents, hang and gone poses, normals, tyre limits; then buffer
   updates, scheduling and mounts in `CarModel` / `Car`.
5. **WP4 Surface and lights.** Paint scratches (_at most 0.3 ms of GPU time with 8 damaged cars, the nearest filling a
   third of the screen; else fewer dents per pixel, then medium off_), broken lights (also the night headlight, by intensity so light counts stay
   fixed), cracked and missing glass.
6. **WP5 Debris and wrecks.** `PartDebris`, the wreck burst, wheels off, impact sparks.
7. **WP6 Finish.** Setting and menu entry, sandbox sliders and `__game.setBodyDamage(zone, level)`, warm-up, tuning,
   docs, version bump (minor).

WP1 and WP2 can run in parallel. WP3 needs WP2; WP4 and WP5 need WP3 and can then run in parallel.

## WP0 results (M4 Pro, Chrome, 1280x720, Pinewood, 8 cars, Striker)

One whole-car update (dents + normals + upload), direct buffer writes, mean / p95 in ms:

| Case                                          | WebGPU     | WebGL      | Limit (p95) |
| --------------------------------------------- | ---------- | ---------- | ----------- |
| Desktop, +5k triangles                        | 0.44 / 0.5 | 0.38 / 0.5 | 1           |
| CPU slowed 6x, today's mesh (the low setting) | 1.78 / 2.6 | 1.62 / 2.5 | 4           |
| CPU slowed 6x, +5k triangles                  | 2.87 / 5.1 | 2.49 / 3.3 | 4           |

- Passed on desktop, and for the low setting on the slowed CPU. **The slowed CPU stands in for a phone; no real phone was
  tested.** The added vertices miss the limit on WebGPU there, so touch devices keep today's mesh on every preset.
- `mesh.updateVerticesData()` caused 4,200 material re-prepares in 200 updates; direct writes caused none. No compiles
  during updates with either. Swapping in the denser mesh compiled 3 shaders, so it must happen before the warm-up.
- The render after an update was not measurably slower with direct writes (differences of -0.5 to +0.3 ms, noise).
- No console errors or WebGPU warnings.
- **Look:** smooth dents alone do read as melted plastic, and paint can push through the windscreen's lower edge.

## Results (WP1 to WP6, M4 Pro, headless Chrome, Pinewood, 8 cars)

- **All packages are built.** Not done: sandbox sliders for the body zones (use `__game.setBodyDamage` / `damageDemo`), a test on a real phone,
  the paint wear on flying parts.
- **Redraw:** incremental (only vertices whose zones changed) and sliced over 1 to about 6 frames (`DAMAGE_STEP_MS`): 0.5 ms mean, 1.0 ms p95
  per frame on WebGPU and WebGL, also at level 7 everywhere (whole redraws were 1.3 / 3.6 ms, 4.5 ms at level 7).
- **Frame time**, 1920x1080, GPU synced: 8 cars at level 6 against undamaged +0.2 ms (WebGPU 16.8 / 16.6, WebGL 40.0 / 39.7); the
  runs spread by 2 ms or more, so this is an estimate. Paint wear alone: +0.2 ms on WebGL, not measurable on WebGPU.
- **After `raceReady`:** no compile, material or mesh from damage. New textures belong to the existing explosion particle pools, which also
  grow in an undamaged race.
- **Damage in races** (headless, 8 bots, 3 maps x 2 seeds): the worst zone is at 0 for 63% of car time, 1 to 3 for 18%, 4 to 6 for 19%; a car is
  at 3 to 7 just before it wrecks; about one level change every 4 s over the field. Roof and underbody take the same share of a
  hit as the struck sector of a side hit (0.6): with the whole hit one Skyhammer went straight to level 7.
- **A wreck** shows at least level 6 at the nose, 5 at the tail and corners, 4 on the sides, so a car wrecked from few hits looks it.
- **A repaired car** is redrawn at any distance (found online: a respawned car stayed a wreck on a screen more than 60 m away).
- **Known flaws:** Bulwark at level 7 all round: a thin strip under the tail and a tail light that sticks out; a light's top corner covered
  by metal (Wasp, Bulwark, level 7); the Lance's stepped grille when its rear bumper hangs; scrapes are subtle on blue, red and black paint; a race
  started with the setting off shows damage only from the next race.

**Earlier panels (after the first play test):** uneven level steps `BODY_LEVEL_AT` (parts go at zone value 44 and 58, were 62.5 and 75; full crush at 85)
and gain 2.6 (was 2.2). Same 6 bot races: level 5 is first reached at 47% health (was 29%) and about twice as often; level 6 at 43% (was 26%).
The shares of car time listed above are from before this change.

## Accepted when

- Same number of draws per car, damaged or not; at most 12 more for flying parts.
- One damage update costs at most 1 ms (p95, desktop). Frame time with 8 damaged cars is within 0.3 ms of today.
- At most 5k more triangles per car on high, none on low.
- `perfCounters()` shows no compile, material, mesh or texture created after `raceReady`; no WebGPU validation warnings.
- `unit:` checks: same levels give the same vertices; level 0 gives the rest pose exactly; no vertex enters a tyre or
  leaves the crush limit; the 30-bit packing round-trips; every part of every class has a range; shielded hits dent nothing.
- `netsim`: a late joiner sees the same levels as the server, and damage causes no extra prediction replays.
- `npm run sim` stays green with no limits loosened.
- Contact sheet per class (each zone at levels 2, 4, 6, 7, and a wreck) from `scripts/probes/car-render.ts`, then checked
  in the browser from the chase camera, day and night.

## Risks

- **Crumple looks like melted plastic.** WP0 showed that smooth dents do. Use hard-edged folds (split normals) at fixed lines per
  panel, and judge the WP3
  contact sheet before WP4 starts.
- **Seams or gaps on the undamaged car.** Compare before / after renders in WP2.
- **Too much or too little damage on screen.** `gain` and the level table live in `TUNING.damage.body`; tune on 8-bot races.
