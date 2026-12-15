# Plan v31: more maps, live hazards and long laps

Builds on `docs/PLAN.md`, `PLAN-v2.md`, `PLAN-v3-maps.md`, `PLAN-v8-snow.md` and `PLAN-v17-stockholm.md`. The tick order,
conventions, scenario rules and contracts in those plans still apply.

**Goal:** six new maps in different styles and sizes, each built around a mechanic no current map has. One of them is a
**grand map with a 6-7 minute lap**. The new mechanics are shared systems, so every later map can reuse them:

1. **World events.** Scheduled moving hazards that run on the race clock: trains at level crossings, aircraft taxiing
   and taking off, a bascule bridge that opens, cranes moving containers.
2. **Mandatory jumps.** The road really ends. You clear the gap or you fall and respawn before the ramp.
3. **Rockfall.** Boulders fall from cliffs on a schedule or when a blast hits the cliff. A falling boulder wrecks you.
   A boulder that has landed stays on the road as an obstacle for a while.
4. **A changing course.** State that moves on through the race: a lane is blocked from lap 2, a flood closes the low
   road, a shortcut opens.
5. **Rain.** Rain overlay, a wet road in daylight, puddles that cause aquaplaning, tyre spray.
6. **Force zones.** Jet blast and crosswind volumes that push cars.
7. **Long-map technology.** Tiled terrain with LOD, a road and light maps in chunks, a radar minimap, and sector timing.
   This makes a lap of 14 km or more workable.

| # | Package | Size | Risk |
|---|---------|------|------|
| 0 | Contracts (types, tuning, event registry, protocol fields) | S | everything waits on it |
| 1 | World-event core + level crossing (dev map `events-test`) | L | determinism, online, AI timing |
| 2 | Mandatory jumps (gap, fall zone, launch assist) | M | slow or damaged cars stuck before the gap |
| 3 | Rockfall (falling bodies, debris that persists) | M | Havok cost, online state |
| 4 | Changing course (race phases, lane closures, route branches) | L | single-spline track assumptions |
| 5 | Rain and wet surfaces | M | WebGPU varyings, GPU cost |
| 6 | Force zones (jet blast, wind) | S | handling and `balance:` |
| 7 | Long-map technology spike (dev map `long-test`, ~15 km) | L | memory, load time, rule "nothing built after `raceReady`" |
| 8 | Map: **Thames Reach** (London, rain) | XL | generalised OSM pipeline, landmark modelling, puddle balance |
| 9 | Map: **Five Boroughs** (New York) | XL | landmark modelling, route choice, draw calls in a dense grid |
| 10 | Map: **Meridian International** (airport) | M | aircraft scale, open space with nothing to aim at |
| 11 | Map: **Iron Gorge** (rail and rockfall) | M | lethal hazards stacking up |
| 12 | Map: **Container Port** (small arena circuit) | M | combat density, crane timing |
| 13 | Map: **The Long Haul** (grand, 6-7 min lap) | XL | everything in 7, plus pacing |
| 14 | Integration (balance, perf, online, tutorial, docs) | M | — |

---

## What exists already (findings)

- **Map size.** Every menu map uses one square `TerrainSpec` (Pinewood and Canyon are 1500 m at ~5 m per vertex, Canal
  Quarter is 1000 m at 2 m). Laps run 2.3-3.7 km, and the limit autopilot's clean lap is about 78-82 s (v17 table).
  `Terrain.ts` builds one mesh and one Havok `PhysicsShapeHeightField`. That does not scale to a 6 km square.
- **Jumps.** `RampSpec` kickers and tables already exist, along with `airBox`, flight and landing zones, and the
  air-control model. Canal Quarter has a drawbridge kicker with a deck gap (`RampSpec.gap`), but the road underneath
  still catches you. Nothing on any map is mandatory.
- **Moving world objects.** None so far. The Barrier is the only dynamic world prop (1200 kg, from a weapon). Ice holes
  (`race/IceHoles.ts`) are the closest precedent. They are pure, phase-driven, replicated as a snapshot list plus
  events, and bots treat them as soft hazards. World events follow the same pattern.
- **Weather.** `WeatherSpec` only has `snow`. The snowfall is a one-pass full-screen post-process with no meshes, and
  rain can reuse that design. The night maps already have a wet look (medium and up), which can be extended to
  daylight.
- **Real cities.** The Stockholm pipeline (`scripts/stockholm-osm.mjs`, `filletPolyline`, footprints, landmarks,
  `TerrainSpec.land`, ODbL `credit`) is the template for London and New York.
- **Determinism.** The sim is fixed-tick and seeded. Online, every racer shares `raceStart.startTick`, and `gridSeed`
  and the item seed are already sent. A schedule that is a pure function of (map, race seed, tick) needs no
  replication tick by tick.

---

## 0. Contracts (lead-owned, one commit first)

`maps/types.ts` additions (all optional, so existing maps are unchanged):

```ts
MapDefinition.events?: WorldEventSpec[];      // scheduled moving hazards
MapDefinition.jumps?: MandatoryJumpSpec[];    // gaps that must be cleared (each references a RampSpec index)
MapDefinition.rockfall?: RockfallZoneSpec[];
MapDefinition.phases?: CoursePhaseSpec[];     // lap- or time-triggered course changes
MapDefinition.forceZones?: ForceZoneSpec[];   // jet blast, crosswind
MapDefinition.branches?: RouteBranchSpec[];   // WP4b, alternative road between two lap distances
MapDefinition.scale?: "sprint" | "circuit" | "grand";  // drives minimap mode, default laps, sector count
WeatherSpec.rain?: { intensity: number; wind: [number, number]; puddles: boolean };
RoadSurfaceKind += "wet" | "puddle";
TerrainSpec.tiles?: { tileSize: number; lods: number[] };  // WP7: tiled terrain
```

`WorldEventSpec` is a tagged union: `train | aircraft | bascule | crane`. Every kind shares the same fields:

- `path`: a polyline or a reference to a rail or taxiway spline.
- `schedule`: `{ periodS, offsetS, jitterS }`, or `"onPhase"`.
- `warnS`: the warning lead time.
- `lethal`: whether contact wrecks a car.
- `crossings`: the lap distances where it meets the road.

All numbers go in `TUNING.world` (`train`, `aircraft`, `bascule`, `crane`, `rockfall`, `jump`, `rain`, `force`).

Protocol (additive, one version bump for the whole plan):
- `raceStart.worldSeed`.
- A snapshot list `rocks` (boulders in flight or at rest, like `holes`).
- A `phase` event for course phases.
- `worldHit` events (crediting is "world": it appears in the `DamageLedger` as a source but never credits a racer,
  unless a racer's blast triggered it; see WP3).

---

## 1. World-event core (`race/WorldEvents.ts`)

**Rule:** the state of a scheduled event is a pure function `eventState(spec, worldSeed, tick)`. That gives you the
position along its path, its heading, its phase (`idle → warn → active → clear`), and the crossing it occupies. The
sim, the server, the prediction replay and the client renderer all evaluate the same function. Nothing is sent per
tick. Jitter comes from the seed, so a race is reproducible and `npm run sim` stays deterministic.

- **Physics.** Each moving object is one Havok body with motion type ANIMATED, set from `eventState` every tick before
  the physics step. The body is a set of box shapes, one per carriage or a fuselage plus its wings. Cars collide with
  it normally, so it pushes them. If the object is `lethal` and the contact is above a relative speed (default 8 m/s),
  the car gets `Car.applyHit({ source: "world", hp: max, item: null })`, which wrecks it. Shields do not block a world
  hit.
- **Spawn protection** (v28) blocks the wreck but not the push. The respawn spot finder treats an active or warning
  crossing as a hazard, so nobody respawns onto the tracks.
- **Warnings.** Crossing lights and boom barriers. The booms are visual and non-solid by default; a decision for
  WP14. There is also a bell or horn cue and a HUD warning (`TRAIN 4s`, `AIRCRAFT`) when the event will reach a
  crossing within `warnS` and the view car is within ~400 m of it, going toward it. The event row on the minimap and
  radar is drawn in the warning colour.
- **Bots** (`ai/worldHazards.ts`): every bot knows the schedule, which is fair because the lights show it too. Each
  tick it predicts its own arrival time at the next crossing from its speed profile. If the arrival falls inside the
  crossing's occupied window plus a skill-dependent margin, the bot lifts or brakes, using the same soft-target
  mechanism as `TUNING.ai.ice`. Easy bots use a large margin and sometimes misjudge it (`HumanModel` mistake). Expert
  bots time it to 0.3 s.
- **Online.** Everything is derived from `worldSeed` and the tick, so there is nothing to replicate except
  `worldHit`. The client predicts its own contacts with the animated bodies like any static collider. They are
  deterministic, so the prediction matches.
- **Dev map `events-test`.** The test oval with one level crossing and one taxiway crossing. Sandbox gets a Force
  event button.
- **Checks.**
  - `unit:` the schedule maths: periodicity, jitter bounds, occupied windows, and that no two events on one crossing
    overlap.
  - `events:` scenarios:
    - A car parked on the crossing is wrecked.
    - A car stopped at the barrier is untouched.
    - A protected car is pushed but survives.
    - The respawn spot never lands on a crossing.
    - Expert bots lose no more than 1 wreck per 20 crossings.
  - Determinism: two runs give the same hashes.
  - netsim `worldEventsNet`: client and server agree on the event position to 1 cm; there is a `worldHit` on a forced
    collision.

## 2. Mandatory jumps

A `MandatoryJumpSpec` links a kicker ramp to a **landing ramp** across a gap with no road underneath. The gap is a
chasm, a river or a missing bridge span. In between there is a **fall zone**: a trigger volume below the lip
(`CollisionGroup.ICE`-style, ray-ignored). A car in the fall zone is wrecked ("fell") and respawns.

- **Clearing it is a design guarantee, not luck.**
  - The design speed `vDesign` is set so that the **slowest car that can still drive** clears the gap with 15%
    margin: Bulwark with an engine at 50% (`Damage` part scaling) and no boost.
  - `npm run sim -- jump` checks every class at {full health, damaged engine, worst tyre} from a standing start 150 m
    before the lip.
  - The run-up must be at least `TUNING.world.jump.minRunUpM` (200 m) long, with no item rows, mines or oil allowed
    on it. `GroundHazards` drops are refused within the run-up range, and the drop point slides forward.
- **Launch assist.** A car on the run-up below `vDesign` gets a gentle forward force toward `vDesign` (a hidden
  booster strip that also shows as a visible chevron pad). Nobody is ever trapped before the gap. A player can still
  fall by steering off the lip, being hit in the air, or reversing onto it.
- **Respawn.** The anchor is pinned to `ramp.distance - runUp` for any wreck in the fall zone, so you get another full
  run-up, with spawn protection.
- **AI.** The speed profile treats the lip as a floor constraint (`v ≥ vDesign`) instead of a cap. Bots never fire
  rear deployables on a run-up, and recovery knows the jump (it never "rejoins" into the gap).
- **Online.** Air time is ordinary physics. The only new thing is the fall-zone wreck reason (`dmg.i` = `fall`).
- **Checks.** `unit:` jump ballistics (`rampFlight` reuse, landing zone covers 0.9-1.4x `vDesign`). `jump:` per class
  and damage state. `ai:` 8-bot pack: fewer than 2% of jumps fail. Respawn tests land before the run-up.

## 3. Rockfall (`race/Rockfall.ts`, pure + `effects/RockfallFx.ts`)

A `RockfallZoneSpec` has a cliff face polygon, the road arc range under it, a `schedule` (periodic or random from the
seed, or `none`), `triggerByBlast` (a blast within R m of the face triggers it), the boulder count, the size range,
and the `restS` a boulder stays on the road.

- **Phases.** `rumble` (1.5 s: dust trickle, camera shake near it, a HUD `ROCKFALL` warning, its reticle on the road)
  → `fall` → `rest` → `clear` (the boulder sinks or crumbles away).
- **Landing point.** A deterministic ballistic arc is precomputed per boulder from the seed, so the landing point is
  known at the rumble. That gives the reticle, the bots' avoidance and the netcode.
- A boulder in flight is a kinematic body on its arc. Contact wrecks the car (decided), like a train. On landing it becomes a static obstacle (a box or convex hull) for `restS`, so it is a real line choice and a
  thing a Ram plate cannot push. Gatling and missiles can shatter a boulder that has landed (HP 150), which clears it.
- **Credit.** A rockfall triggered by a racer's blast credits that racer for the damage (`DamageLedger` "rockfall",
  shown in the per-weapon stats). It is a combat tool near cliffs.
- **Online.** A scheduled fall is derived from the seed. A blast-triggered fall is server-authoritative:
  `rockfall {zone, tick, seed}` event plus the `rocks` snapshot list (like `holes`). Clients run the same pure arcs
  from that.
- **AI.** Landing points and rocks at rest go into `HazardAwareness` as hard obstacles while known, and as soft
  hazards during the rumble. Bots with Darts or Seekers may fire at a cliff when a rival is under it (hard and expert,
  low probability).
- **Checks.** `unit:` arcs and phase timing. `rockfall:` a car under a falling boulder is wrecked; one at rest blocks a
  car; a blast trigger is credited; `perf:` with 3 zones active. netsim `rockfallNet`.

## 4. Changing course

**4a. Course phases** (`race/CoursePhases.ts`). A `CoursePhaseSpec` names a trigger and a list of changes.

- **Triggers:** leader starts lap N, race time T, or a world event.
- **Changes:**
  - Close an arc range of lanes: the lateral span becomes a static blockade, with debris, cones or a crashed truck,
    or water.
  - Open one: a gate opens or a ramp appears.
  - Change a surface: a `puddle` range spreads, or the road floods.
  - Switch which branch is mandatory.
- Every change is built before `raceReady`, hidden or disabled, and toggled. This keeps the "nothing built after
  `raceReady`" rule. Bots rebuild nothing either: each phase has a precomputed racing-line variant (`ai/prime.ts`
  primes every phase's line at load).
- Online: a `phase` event plus `phase` in the snapshot for late joiners.

**4b. Route branches** (`MapDefinition.branches`). A branch is a second spline between lap distances `[from, to]` on
the main route. This is a real engine change, because Track, progress, gates, the respawn anchor, the minimap and the
racing line assume one closed spline.

- A branch maps its own arc length to the main lap distance linearly between `from` and `to`. Positions, gaps and
  standings use that mapped distance.
- Gates inside a branch are "either/or" pairs: passing the gate on either branch counts.
- The respawn anchor stores which branch you are on.
- Bots choose a branch per pass: shortest time, with a seeded preference and a phase override.
- Minimap draws both.

Limit: no branch inside a branch, at most 3 per map. Branches are in scope (decided). They are built and checked on the
dev map `branch-test` before any city map uses them.

**Checks.** `unit:` branch distance mapping, gate pairing, phase scheduling. `phases:` a closure blocks the lane on the
leader's lap 2 for everyone. `branches:` gates on both routes count; no shortcut over the boundary between branches;
standings stay monotonic. netsim `phaseNet` (a late joiner gets the current phase).

## 5. Rain (`effects/Rainfall.ts`, `rainMath.ts`)

- **Overlay.** A one-pass full-screen post-process like Snowfall: layered streaks lit by the sun or street lamps,
  depth-occluded, faded under bridges and in tunnels. Raindrops run down the lens: a cheap screen-space refraction
  overlay with drops that build up at low speed and blow off at speed (`GraphicsConfig.rainLens`). No meshes, and no
  new varyings in PBR materials.
- **Wet world.** The night wet look (road roughness, reflections of lamps, darker albedo) works in daylight too,
  driven by `rain.intensity`. Puddles are a road decal mask in the track shader: a mirror-like reflection with
  ripples. Facades and scenery get a wetness term in the existing plugins, only where a varying is free. Test on
  WebGPU (16 varyings).
- **Handling.**
  - A `wet` surface multiplier (`TUNING.car.wet`: grip about 0.85, drift easier).
  - A `puddle` surface for **aquaplaning**: above `aquaplaneKmh` (≈110) the tyres lose lateral grip, a short sideways
    drift that recovers as you slow. Class overrides: Wasp handles it best, Lance worst.
  - Bots slow for puddles like they do for ice.
- **Effects.** Spray rooster tails behind cars (GPU particles, density by speed), a mist cloud that partially veils the
  car ahead (visual only, not concealment), and rain audio (ambience, roof drumming in the cockpit, wet tyre hiss).
- **Settings.** `GraphicsConfig.rain` (off, low: no lens, medium, high: full spray).
- **Checks.** `unit:` rain maths and the aquaplane curve. `handling:` wet and puddle per class. `balance:` on the rain
  map. `perf:` with rain on high.

## 6. Force zones

A `ForceZoneSpec` is a box or capsule volume with a force direction, a strength and a duty cycle that can follow a
world event: jet blast while an aircraft spools up, gusts on a bridge.

- It is applied in the vehicle step as an external force scaled by the car's frontal area per class. Heavy Bulwark
  moves least.
- It also pushes missiles, smoke spheres and dropped oil (the smoke drifts).
- **Feedback:** heat shimmer and blowing debris particles, wind audio, and a small camera shake.
- **Checks.** `unit:` force falloff. `forces:` scenario, where a car crossing full blast at 100 km/h drifts no more than
  one lane and never more than 1.5 lanes for Wasp. `balance:` does not change on maps without zones.

## 7. Long-map technology (spike first: dev map `long-test`)

**Target:** a 14-16 km lap (a 6-7 minute clean lap at about 130-140 km/h on average) that loads no more than 2x slower
than Pinewood on desktop and runs at the same fps. `long-test` is a procedural 15 km loop over hills, using the
Pinewood biome. It is the measuring stick before The Long Haul.

| System | Today | Change |
|---|---|---|
| Terrain | One mesh + one heightfield, about 1.5 km square | `TerrainSpec.tiles`: 512 m tiles, each its own Havok heightfield (static, cheap). Render LOD per tile: 3 levels chosen by camera distance, skirts hide the cracks, selection done in place (no rebuild). Outside a road corridor (~300 m) the terrain is coarse (20 m) from the start. |
| Road and kerbs | Built as long meshes | Chunks of 250 m so frustum culling works. |
| Scenery | Already chunked | Placement limited to the road corridor; impostors beyond 400 m; a per-km instance budget instead of a per-map one (`perfBudgetByMap` gets a `perKm` mode). |
| Light maps (night, tunnel) | One texture per map | Tiled per region: only maps with night or tunnel sections pay for them. |
| Racing line, drift table, coverMap | Per map | Linear cost. Measure at load and cache in `AssetLibrary`. `scripts/tune-drift.mjs` runs per sector. |
| Gates, item rows, repair kits | Spacing by lap | Same density per km: about 40 item rows and 6 repair kits on a 15 km lap. Gate spacing unchanged. |
| Minimap | Static north-up on desktop | `scale: "grand"` defaults to the rotating radar (`minimapMode` exists) with a zoom by speed. The Tab scoreboard shows a full-map overview with every racer. |
| HUD | Lap splits | **Sector times** (5-7 sectors per lap with split deltas) and a gap to the car ahead and behind in seconds. |
| Race format | 3 laps default | Grand maps default to 1 lap (2-3 offered). A sprint mode (point to point) is out of scope. |
| Memory and phones | — | Grand maps run on phones (decided) with a reduced-detail profile (`app/mobilePerf.ts`): scenery density 0.5, terrain LOD capped at level 1, impostors from 200 m, rain at low (no lens, light spray), half the skyline silhouettes, the radar minimap. The spike measures phone memory and load time against the same profile. |
| Sim cost | 80 s laps | A 6.5 min lap is about 23k ticks per car. `ai:` pace checks on grand maps run per sector (time over each sector against the band), not full laps. Only one full-lap check per class, in its own worker. |
| Float precision | Fine | Keep the map within ±4 km of the origin (float32 is 0.5 mm there): no origin rebasing. |
| Server | Builds each race time-sliced | Check that the build still answers pings (`yieldMs` 25). Measure server memory per race. |

**Spike exit criteria** (written into this plan as a measured table, like v17):
- load time on desktop and on a mid phone
- draw calls per pass compared with the median map
- JS heap and GPU memory
- `perf:` frame time with 8 bots
- server build time and memory
- whether `npm run sim` still runs within today's wall clock plus 20%

**Spike results (WP7, headless Node + Havok on the dev machine; `long-test` = 14.6 km, Pinewood = 3.1 km).**
Probes: `scripts/probes/{longLoop,longProfile,loadTiming,longPerf}.ts` (`node scripts/run-ts.mjs <probe> [map]`).

| Measure | Pinewood Ridge | long-test | Ratio / note |
|---|---|---|---|
| Lap length | 3.1 km | 14.6 km | 4.7x |
| prepareTrack (spline, boundary, checkpoints) | 165 ms | 1150-1390 ms | 7-8x (max slice 68 ms) |
| Track constructor + colliders | 197 ms | 1.9 s (lite 1.6 s) | |
| Terrain heights (tiled, 225 tiles) | in the above | 184 ms | 88 near tiles, 637k data vertices |
| Scenery placement (high) | 657 ms, 59.8k inst | 3.0-3.8 s, 193.6k inst (13.3k/km) | 4.6-5.7x; budget per km 13.3k vs 19k |
| Racing line | ~0.12 s | 0.6-1.3 s | linear in length |
| Full headless race build (8 racers, `yieldMs` 25) | 0.5-1.1 s | 2.5-4.3 s | 3.7-5x (length is 4.7x; O(length) work: boundary 0.7 s, racing line 0.65 s cached per map, Havok wall and obstacle shapes 1 s). Longest event-loop block 86 ms vs 78-142 ms after WP7 follow-up slicing (was 327 vs 927) |
| JS heap after build | +44 MB | 181 MB total at visuals (heap 63 MB before) | |
| Terrain triangles, all near tiles per LOD | 180k (one mesh) | 1.24M / 338k / 99k (LOD0/1/2) | camera sees ~272k (tiles within 3 km, `cullDistance`) |
| Meshes (visual Track) | | 588 meshes, 976k vertices | road + lines in 250 m chunks, 225 tile masters + 2 LOD levels per near tile |
| Draw-call estimate (medium / high) | | scenery groups 98 / 129, terrain tiles in view ~100-140, road chunks in view ~10 | the lead measures the real count |
| Havok shapes | | 88 tile heightfields (near tiles only) + the road, bridge and obstacle shapes | the lifecycle check counts bodies and shapes |
| Sim, 8 bots, ms per tick | 0.96 | 0.58 | linear per bot; no cost from lap length |
| Grand lap (expert, per class) | | striker 267 s, bulwark 278 s, wasp 281 s, lance 249 s | each sector 1.00-1.09 x predicted; lap sim 4.3 s wall |
| Drift tuner (4 classes) | | 17 zones per class, 12.2 min with 4 workers | whole-lap refinement removed every zone (no powerslide gain on long-test: 246.2 s vs 245.8 s), so the table has no long-test entry by design |
| `npm run sim` | | see WP7 report | 4 lap sections + 5 unit suites + 1 budget section |

**Browser, measured by the lead (2026-12-15, desktop, WebGPU, dev build):** full load `long-test` 9.5 s vs Pinewood
5.1 s (**1.85x, within the 2x target**). Phases: track 1.7 s vs 0.17 s, scenery 3.0 s vs 0.8 s, audio 1.3 s on both,
warm-up 2.5 s vs 1.9 s. Longest task during the load 112 ms. No compiles, new materials or meshes after `raceReady`.

Browser numbers still to measure: load time desktop and mid phone against 2x Pinewood
(shader compile and texture upload are the same fixed cost on both; the CPU build is 4x), JS heap and GPU memory, draw
calls per pass and frame time with 8 bots on WebGPU and WebGL, the phone profile (`grandPhoneProfile`, scenery 0.5, LOD from
1, impostors from 200 m), the real LOD pop distances (`TUNING.longMap.terrain.lodDistances`, `cullDistance` 3000), and server
memory per race on the deployed host. Light maps: a long map without night or tunnels allocates none (`RaceSession` only
builds them for `theme.night` / `tunnels`); tiling the lamp and tunnel maps per region is not done (no grand map needs it yet).
The racing line, cover map and drift table scale linearly (measured), so no `AssetLibrary` cache was added.

If memory fails, the fallback is **streaming of scenery and terrain LOD only**: the physics stays fully built and the
streaming draws on prebuilt GPU buffers. That needs a written exception to the "nothing built after `raceReady`" rule,
limited to buffer uploads with no shader compile, and that is a decision to confirm.

---

## The maps

Lap times are the limit autopilot's clean lap. Racing laps with combat run 10-20% slower.

### Real-city pipeline and landmark work (shared by 8 and 9)

**Decision:** both cities are built from real data, and their landmarks are modelled closely enough that a player who
knows the city recognises each one at a glance. The goal is "this is London" and "this is New York". A themed city
with a famous tower on it is not enough.

- **Data.** Generalise `scripts/stockholm-osm.mjs` into `scripts/city-osm.mjs <city> fetch|build` with a config per
  city: bounding box, route as a list of OSM ways, the city scale, the strip cuts (below), water and land polygons,
  and the footprint corridor width. Output is a generated `maps/<city>Data.ts`. ODbL `credit` as for Stockholm.
- **Scale: cut the city, don't shrink it.** A smaller plan scale does not work for these cities. The road keeps
  its game width (14-20 m plus pavement, about real), so shrinking the plan only shrinks the blocks between roads.
  - **Manhattan at 0.45:** cross streets 80 m apart become 36 m. After a ~20 m street, a block that is really ~60 m
    deep is ~16 m deep.
  - **Landmarks:** a real-height tower on a squeezed footprint becomes a needle. The Empire State Building's 130 x 60
    m base at 0.45 is 58 x 26 m under a 380 m tower.
  - **Scaling heights too** (Stockholm: 0.75 heights on a 0.55 plan, fine for a low-rise city) shrinks the skyline,
    which is what makes New York recognisable.

  Instead:
  - **One uniform city scale**, the same for plan, footprints and heights: New York 0.9, London 0.85. Proportions,
    street canyons and the gaps between buildings stay true. `LandmarkSpec.heightScale` equals the city scale.
  - **Strip cuts make the lap shorter.** The config lists straight bands (a centre line and a width) that run right
    across the whole bounding box. The build removes each band and closes the gap: every OSM point, footprint,
    coastline and landmark beyond the band moves back by the band's width along its normal.
    - Everything inside a band is dropped, except the road, which is shortened and refilleted
      (`filletPolyline`).
    - A band crosses the whole map, so every part of the route that crosses it shortens by the same amount and
      nothing tears. In Manhattan a band across 5th Avenue between the library and the Empire State Building also
      shortens the FDR leg on the way back.
    - Bands go through ordinary city, never through a hero or secondary landmark, a junction on the route, a bridge or
      a river bend. The build refuses a band that cuts one.
    - **Manhattan:** the grid hides the seam (one block looks like the next), so the bands snap to block boundaries:
      a cut removes whole blocks and whole cross streets.
    - **London:** the buildings are low (the Elizabeth Tower is 96 m) and the streets organic, so fewer, hand-placed
      bands are used. Bands avoid the Thames bends and diagonal streets, and run along a street or a block edge.
  - **Skyline silhouettes** beyond the corridor are placed at their real bearing from a few reference spots on the
    route (a least-squares fit of position), not by moving them with the cuts, so the skyline still lines up where a
    local expects it.
  - **The trade-off:** the distances between landmarks are shorter than in reality (the library comes a few blocks
    early). The shapes of streets and buildings stay right, and those are what players notice.
- **Heights.** OSM `height` / `building:levels`, filled in from Wikidata where a landmark has one, times the city
  scale.
- **Landmark tiers**, each with a polygon and draw-call budget and LODs:
  - **Hero** (seen up close or driven through: 4-8 per city): a dedicated model in `LandmarkModels.ts` with the real
    silhouette, proportions, roofline, window rhythm and materials, plus night lighting. Made from public-domain or
    CC photo references (Wikimedia Commons) and the OSM outline.
  - **Secondary** (seen from the road): a simplified model with the right massing, crown and colour.
  - **Skyline** (seen far away): low-poly silhouettes placed at their real bearings, so the skyline lines up with
    what a local expects to see from each spot.
- **Street character** is as important as the landmarks: the furniture, vehicles, road markings and materials listed
  per city below. They become new `CitySpec.palette` values (`"london"`, `"newyork"`) and prop sets in
  `CityRender.ts`.
- **`LandmarkKind`** grows by the hero and secondary list per city. Colliders as in v17 (`track/landmarks.ts`).
- **IP.** Building exteriors in public view are fine to model (the Stockholm precedent). Keep names out of the UI where a
  landmark's owner claims a trademark on its image (the Empire State Building is known to). Get a short legal read
  before release. No transit authority logos (TfL roundel, MTA), no real ads in Times Square or Piccadilly: the
  billboards show our own made-up brands.
- **Checks.** `unit:` the generated data:
  - the route closes, fillet radii ≥ the map minimum, and landmarks stay clear of the road edge
  - no band cuts a landmark, bridge or route junction, and the bands don't overlap
  - **proportions:** each street's height-to-width ratio and each landmark's height-to-footprint ratio is within 15%
    of the real data, and every block keeps at least 70% of its real depth. `EXPECTED_PLACEMENT`. A screenshot set per hero landmark from fixed camera spots (`npm run ui-shots`
  extended with map shots) for review against the reference photos.

### 8. Thames Reach (London, rain). Large circuit, ~7.5 km, ~3:20

- **Look.** A grey wet afternoon with rain all the way, the light low and silver off the river. Portland stone and
  red brick, granite river walls, slate roofs, brown tidal Thames water.
- **Route.** Real streets, city scale 0.85 with a few hand-placed cuts (real lap ~9 km: ~7.6 km after scaling,
  ~7.5 km after the cuts: the planned 5 km was not reachable, because the free gaps between landmarks allow only
  about 800 m of cuts clear of bridges, corners and landmarks). Driven clockwise:
  1. **Start:** Victoria Embankment, heading east from Westminster Bridge, under the plane trees with Big Ben behind.
  2. East along the Embankment past Cleopatra's Needle and Somerset House, under Waterloo Bridge.
  3. **Branch A or B** at Blackfriars (WP4b):
     - **A:** through the Blackfriars underpass and the Upper Thames Street tunnel. Fast, and covered from the
       Skyhammer.
     - **B:** up Queen Victoria Street, round St Paul's Cathedral (St Paul's Churchyard), down Cannon Street. Slower,
       more item boxes and a repair kit.
  4. Lower Thames Street past the Monument to the Tower of London.
  5. **Tower Bridge** southbound (the bascule bridge, below).
  6. West along Tooley Street under the brick railway viaducts at London Bridge, with the Shard overhead and HMS
     Belfast on the river.
  7. Southwark Street and Stamford Street past Bankside and the Tate Modern chimney, then Waterloo.
  8. Westminster Bridge Road past County Hall and the London Eye, then over **Westminster Bridge** westbound, at the
     foot of the Elizabeth Tower.
  9. **Parliament Square** (round it, Westminster Abbey on the left), then up **Whitehall** past the Cenotaph, Downing
     Street's gates and Horse Guards.
  10. **Trafalgar Square** round Nelson's Column, the National Gallery behind, a glimpse of Admiralty Arch.
  11. Northumberland Avenue back down to the Embankment.
- **Mechanics.**
  - **Rain and puddles** (WP5). Puddles sit in the Embankment gutters, the dips under the viaducts and the low end of
    Westminster Bridge. The wide line aquaplanes and the clean line is narrow.
  - **Tower Bridge opens** (`bascule` world event). The leaves rise on a cycle (every 50 s, about 12 s up):
    - **Down:** a normal bridge.
    - **Half raised:** a mandatory jump across the gap, with launch assist up to `vDesign`.
    - **Fully raised:** closed. Cars take the detour branch (WP4b) up Fish Street Hill past the Monument and over
      London Bridge, rejoining at Borough High Street, about +9 s.

    The bridge state shows in the HUD warning ahead and on the bridge's own traffic lights.
  - **Spray** from the cars ahead cuts the view in packs.
  - **A Thames tide** (course phase, from lap 2): the river rises a little and floods the lowest Embankment section
    (puddles spread across both lanes).
- **Hero landmarks:**
  - Palace of Westminster with the Elizabeth Tower: lit clock faces, the gothic river front.
  - Tower Bridge: towers, high walkways, the bascules and their machinery, blue-and-white paint.
  - St Paul's Cathedral: the dome and the west towers (branch B goes round it).
  - Trafalgar Square: Nelson's Column, the four lions, the fountains, the National Gallery portico.
  - Westminster Abbey: the west towers.
  - The London Eye.
- **Secondary landmarks:** County Hall, Somerset House, Cleopatra's Needle, the Monument, the Tower of London (the White
  Tower and its walls), HMS Belfast, Horse Guards, Admiralty Arch, the Tate Modern chimney, the Millennium Bridge, the
  Shard, the Waterloo and Blackfriars bridges.
- **Skyline:** the City towers (the Gherkin, the Walkie-Talkie, the Cheesegrater), BT Tower, Battersea's chimneys
  where they line up.
- **Street character:**
  - red double-decker buses and black cabs (parked, and as obstacles in side streets)
  - red phone boxes and pillar boxes
  - dolphin lamp posts and benches on the Embankment
  - Belisha beacons at zebra crossings, double yellow lines, "LOOK RIGHT" painted at crossings
  - "Keep Left" bollards on islands, brick railway arches, pub fronts with hanging signs, wet black railings
  - left-hand traffic layout for the parked cars and the signs
- **AI:** aquaplane-aware speed, bridge-state branch choice, the A/B choice by damage and items.
- **Checks:** `ai:` pace band, `balance:` ≤ 5%, `events:` bridge states, `branches:` the detour and A/B, `phases:` the
  tide.

### 9. Five Boroughs (New York). Large, ~9 km, ~3:50, dusk into night

- **Look.** Golden dusk light down the avenues, turning to night over the race: lit windows come on, and the sky goes
  from orange to deep blue (`theme.night` blended by race time; the light-map work stays within
  `NIGHT_LIGHT_SLOTS`). Canyons of towers, then the low brick of Brooklyn.
- **Route.** Real streets, city scale 0.9, with block cuts on 5th Avenue, Broadway and the FDR (real lap ~20 km:
  ~18 km after scaling, ~9 km after the cuts; about half the blocks between the landmark clusters go). Clockwise:
  1. **Start:** Grand Army Plaza at Central Park South, the Plaza Hotel on the right, the park's trees on the left.
  2. South down **5th Avenue**, a top-speed run between towers: St Patrick's Cathedral, Rockefeller Center (the Atlas
     statue), the New York Public Library and its lions, the **Empire State Building** at 34th.
  3. **Branch at Madison Square** (WP4b), at the **Flatiron Building**:
     - stay on 5th Avenue to Washington Square Arch, then down to Broadway
     - or take Broadway's diagonal, which is narrower, has steam vents and is shorter
  4. Down Broadway past the Woolworth Building and City Hall Park.
  5. Across the **Brooklyn Bridge**: the stone gothic towers and the cable web, with the bridge's wooden promenade
     above.
  6. DUMBO: cobbled streets with old freight rails, the famous view of the **Manhattan Bridge** framed between
     warehouses on Washington Street, Jane's Carousel, and the Statue of Liberty far off in the harbour.
  7. Back over the **Manhattan Bridge** (blue steel) to its arch and colonnade at Canal Street.
  8. Up the **FDR Drive** along the East River: elevated, reusing Skyline's decks. It passes the United Nations
     headquarters.
  9. West on **42nd Street** past the Chrysler Building and Grand Central Terminal.
  10. **Times Square**: a wall of billboards for made-up brands and the red steps. A **branch** here: 7th Avenue, or
      Broadway, which crosses it.
  11. North to Central Park South and back to the start.
- **Mechanics.**
  - **Route choice** (WP4b): the Flatiron split, the Times Square split, and a third branch through a parking-garage
    spiral off the FDR (indoor, low ceiling: cover from the Skyhammer).
  - **Subway trains** run over the Manhattan Bridge beside the roadway. They are safe, but they rattle the bridge and
    the audio.
  - Two **level crossings** with harbour freight trains on the DUMBO cobbles (wrecks, WP1).
  - **A mandatory jump** over a construction gap on the FDR: an elevated section under repair over a lower street,
    with cranes, work lights and orange barrels.
  - **Steam stacks** (the orange-and-white striped chimneys): short upward force zones (WP6) that unsettle light cars
    and veil the view (visual only).
- **Hero landmarks:**
  - Empire State Building: setbacks and the lit crown.
  - Chrysler Building: the steel sunburst crown and the eagle gargoyles.
  - Flatiron Building.
  - Brooklyn Bridge.
  - Manhattan Bridge and its Canal Street arch.
  - Grand Central Terminal: the façade, the clock and Mercury.
  - Times Square.
- **Secondary landmarks:** the NY Public Library and its lions, St Patrick's Cathedral, Rockefeller Center and 30 Rock,
  the Plaza Hotel, Washington Square Arch, the Woolworth Building, City Hall, the UN headquarters, Jane's Carousel.
- **Skyline:** One World Trade Center, the Statue of Liberty, the Midtown supertalls on Billionaires' Row, the
  Williamsburg Bridge.
- **Street character:**
  - yellow cabs, steam stacks, fire escapes on brick tenements, water towers on the roofs
  - green subway entrance globes (no MTA logo), green street signs, hydrants, hot-dog carts
  - yellow box junctions, brownstone stoops in Brooklyn, horse carriages along Central Park South
- **Size:** the first proof of the tile and chunk work in a city. Buildings come from real footprints in the corridor,
  and seeded districts beyond it.
- **Checks:** as Thames Reach, plus `perf:` draw calls within 1.15x the median (the dense-grid risk), plus expert bots
  making no wrong-way errors in branches.

### 10. Meridian International (airport). Medium, ~5 km, ~2:00, bright midday, very fast

- **Look:** a fictional international airport. Concrete, painted runway markings, terminals with glass fronts and jet
  bridges, hangars, a control tower, cargo aprons, heat haze. Original aircraft designs and liveries (no real airlines
  or manufacturers).
- **Route:**
  - out along the service road
  - across the taxiways (crossings)
  - **a run down the full length of a closed runway** (2.5 km straight, 300+ km/h with boost)
  - through a hangar (indoor, with a wide door at each end)
  - round the cargo apron (container stacks, baggage trains as static props)
  - under the terminal's departure deck
  - back
- **Mechanics:**
  - **Aircraft world events.** Taxiing airliners cross the service road at two taxiway crossings (lethal, slow, huge
    and visible from far, stop-bar lights). An aircraft **takes off on the parallel runway** during each lap, a
    spectacle and an audio peak.
  - **Jet blast zones** (WP6) behind aircraft holding at the runway threshold, and at engine run-up bays next to the
    route: a strong sideways push on a timed cycle.
  - **A landing aircraft passes low over the runway straight.** Its wake turbulence is a force zone that rolls with
    it.
  - Wide, fast and open, with few things to hide behind. The Skyhammer and Seeker are strong here, so cover comes
    from the hangar, the terminal deck and a jet-bridge row (checked by `coverMap`).
- **Risk:** aircraft scale. A 70 m airliner needs LODs, and its shadow casting must be limited.
- **Checks:** `events:` taxi crossings, `forces:` jet blast, `balance:` (Lance favoured on the runway: the expected
  cost model should hold it within 5%).

### 11. Iron Gorge (rail and rockfall). Medium, ~4.5 km, ~2:05, late afternoon, red rock and pines

- **Look:** a mountain gorge with a working railway, steel truss bridges, a quarry, a wooden trestle, a mining town.
- **Route:**
  - the valley floor road along the river
  - **three level crossings** with the railway that winds up the gorge
  - a climb along the quarry ledge under the cliffs
  - the summit through a short rock tunnel
  - **a mandatory jump** where the old road bridge collapsed into the gorge (a broken bridge, a river 30 m below)
  - a descent beside the trestle, back to town
- **Mechanics:**
  - **Trains:** a freight train (long, slow) and a passenger train (short, fast) on one line. The timetable means a
    car meets a train at one of the three crossings on about half of its laps. The crossings are about 25 s apart
    along the route, so the same train often meets you twice, and you can learn the rhythm.
  - **Rockfall zones** along the quarry ledge (WP3): scheduled falls, and falls set off by blasts near the cliff. A
    weapon-heavy map for the cliff tricks.
  - **The quarry blast** (a course phase on lap 2): a scheduled blast drops rock onto the inside lane of the ledge for
    the rest of the race, which forces a different line.
- **Fairness guard:** no two lethal hazards within 300 m of each other along the route. A `unit:` check reads the map
  data.
- **Checks:** `events:`, `rockfall:`, `jump:`, `phases:`, `ai:` wrecks per lap within the band.

### 12. Container Port (small arena circuit). Small, ~1.5 km, ~0:45, overcast morning, harbour

- **Look:** stacked shipping containers in colour blocks, gantry cranes, straddle carriers, a quay with ships, puddles
  on concrete.
- **Route:** a tight, twisty loop through container canyons with many 90 degree corners, a figure-eight with a
  crossover on a container bridge, and the quay straight. Laps are short: 6 laps by default. It is the combat map:
  item boxes everywhere, close action.
- **Mechanics:**
  - **Cranes move containers** (`crane` world event). Every lap, gantry cranes lift and drop containers that open or
    close one of the two lanes through the container canyons. The layout changes every lap, and a shadow and a HUD
    warning show where the next one drops. A container dropping onto a car wrecks it.
  - **Straddle carriers** cross at two junctions on a fixed schedule. They are slow and push you, but they are not
    lethal.
  - A container bridge crossover that is also a kicker.
- **Checks:** `events:` crane drops (no drop onto the respawn spot; never both lanes closed), `ai:` pack race with no
  more than N jams (`jamTracker`).

### 13. The Long Haul (grand). ~15 km, ~6:30, a journey from the coast to the summit and back

- **Concept:** one lap is a road trip through four regions, each with its own biome, lighting and hazards:

  | Region | Length | Biome and look | Hazards |
  |---|---|---|---|
  | Coast | 3 km | A harbour town, cliffs, sea | A course phase on lap 2: the tide floods the low coast road and opens the cliff-top branch |
  | Forest climb | 4 km | Pinewood-style forest, rain clouds roll in | Rain that starts and stops with the race clock (rain intensity is a function of time), puddles, a level crossing for a mountain railway |
  | Summit | 4 km | Alpine, snow line, a pass | Rockfall on the pass, a short ice section, a tunnel, a mandatory jump over a gorge |
  | Descent and valley | 4 km | Golden-hour valley, vineyards, a dam | Long fast sweepers. The dam opens on a schedule, and the spillway sprays across the road (force zone + visibility). |

- **Dynamic environment over the race:**
  - The weather front moves (rain in the forest from minute 2).
  - Time of day moves forward slowly: the sun sinks about 20 degrees per lap.
  - Course phases (tide, rockfall closure).
- **Pacing.** Sectors per region with HUD splits. Item rows and repair kits are evenly spread. Bots spread out over
  a long lap, so the HUD gaps and the radar matter more. The item roll's position weighting already favours the back
  of the field; check with `balance:` per sector whether the spread is still fun.
- **Engineering:** everything from WP7, plus per-region scenery biomes (Scenery rules with a region mask), per-region
  terrain surface (forest → alpine blend), per-region ambience emitters and music intensity.
- **Default:** 1 lap (2 offered). Online: the lobby shows "Grand map (~7 min per lap)".
- **Checks:**
  - `ai:` per sector and one full lap per class
  - `balance:` (spread ≤ 5% over the whole lap)
  - `perf:` the per-km budgets
  - load time measured against the spike's exit criteria
  - netsim with 8 clients over a full lap

---

## 14. Integration

- **Menu.** Map cards show size (Sprint / Circuit / Grand) and lap time, with hazard icons (train, rain, rockfall,
  jump, aircraft). Map selection sorts by size. Grand maps on phones use the reduced-detail profile from WP7.
- **Tutorial.** A new chapter "World hazards" on Training Grounds. Each step gets `TutorialStep.since` = the new
  `TUTORIAL_VERSION` 4: a crossing to time, a mandatory jump, a puddle at speed, a rockfall to dodge. Requires a
  crossing and a gap added to Training Grounds.
- **Balance.** `balance:` on every new map. The expected-cost model gets a "world hazard" source so that hazard deaths
  do not mask weapon balance.
- **Performance.** `perfBudgetByMap` entries for every map (measured x 1.05), and `EXPECTED_PLACEMENT` entries.
  `warmUp` covers the rain, rockfall and aircraft materials, and the event bodies' pools.
- **Audio.** Cues for the train horn and bell, the crossing, the rumble and impact, jet engines (taxi, take-off
  roar), aircraft flyby with Doppler, rain layers, and the bascule bridge machinery. Map ambience per region.
- **Docs.** `CLAUDE.md` status entries, `docs/AI.md` (world hazards, branches, jumps), `docs/WEAPONS.md` (rockfall
  credit).
- **Versioning.** Each map PR is a **minor** bump. Each engine WP that only lands on the dev maps is a patch.

## Order and parallelism

1. **WP0** contracts (lead).
2. **WP1, WP5, WP7 in parallel.** They touch separate systems: race/events, effects/surfaces, track/terrain.
3. **WP2, WP3, WP6** on top of WP1. They share hazard plumbing but are separate files.
4. **WP4** (phases, then branches). Branches are the biggest risk. Start once WP1 is stable.
5. **Maps.** Container Port (needs WP1 only) and Iron Gorge (WP1-3) first. Then Meridian (WP1, WP6). Then Thames
   Reach (WP4b, WP5). Then Five Boroughs (WP4b, WP7 partly). The Long Haul goes last, after the WP7 spike passes.
6. **WP14** with each map, plus a final pass.

## Risks

- **Lethal world hazards feel unfair.** Mitigations: always telegraph them (lights, sound, HUD); a learnable
  schedule; no hazards stacking up (the 300 m rule); spawn protection; respawn never onto a hazard. Trains, aircraft,
  falling containers and boulders wreck the car (decided); the playtest on Iron Gorge tunes warning time and timetable.
- **Branches vs single-spline assumptions** (positions, gates, anchor, bots). Branches are in scope (decided):
  land them on a dev map (`branch-test`, the test oval plus a split) with every `branches:` check before any city
  map uses them. A map can still ship with one branch disabled if it misbehaves, through a course phase.
- **Long maps and the "nothing built after `raceReady`" rule.** Mitigation: the WP7 spike with exit criteria and a
  documented fallback.
- **WebGPU limits:** the rain wetness term in facade and scenery shaders, and rain or aircraft light sources against
  `NIGHT_LIGHT_SLOTS` on Five Boroughs at night. Test each material on WebGPU.
- **Sim wall clock** grows with six maps and grand laps. Mitigation: sector-based pace checks, the timing cache in
  the worker pool, and grand-map suites in their own workers.
- **IP.** Real cities via OSM with the ODbL credit (Stockholm precedent). Landmarks are modelled after the real
  buildings. A short legal read covers the few with trademarked images. No transit authority logos, real ads,
  airline liveries or aircraft maker designs.
- **Strip cuts in London.** In New York the grid hides a cut. In London the streets are organic, so a cut can leave a
  visible kink or a half-cut building row. Mitigation: hand-placed bands along a street or a block edge, and a
  screenshot review of every seam. Where a seam still shows, take a smaller cut and accept a slightly longer lap.
- **Landmark modelling effort.** About 13 hero and 25 secondary models across the two cities is the biggest content
  cost in the plan. Do them in tier order, hero first, and give each an LOD and draw-call budget.

## Decisions (confirmed 2026-12-14)

1. **London and New York use real OpenStreetMap data**, and their landmarks are researched and modelled after the
   real buildings so that each city is recognisable at once (see "Real-city pipeline and landmark work").
2. **A train, aircraft, falling container or falling boulder wrecks the car.** Spawn protection still saves a car that
   has just respawned.
3. **Route branches (WP4b) are in scope.** They are proven on a dev map first.
4. **The grand map runs on phones** with a reduced-detail profile (WP7).
5. **The Long Haul defaults to 1 lap.**

Still open: the map list itself. Swap or drop any of the six; the shared systems (WP1-7) stand on their own.

## Outcome and deviations (2026-12-15)

All six maps and every engine work package landed on `feat/maps-v31` (12 menu maps). Where the result differs from the plan:

- **Thames Reach:** about 3:02 a lap, 2 laps (plan: ~3:20). Tower Bridge only lowers and half raises. The half-raised leaves are
  the mandatory jump: `RampSpec.whileJump` builds the kicker only while the jump is enabled, and the deck is flush when it is
  down. A full raise that closes the road is not built. There is no dedicated granite river wall: the quays come from the land mask.
- **Five Boroughs:** a grand map (16.7 km, ~6:50, 1 lap) instead of a 9 km circuit. Six strip cuts already remove 2.6 km, and the
  forks and both bridges were worth keeping. It runs in the grand-map sector checks with The Long Haul. Freight trains at DUMBO
  are shorter, slower and rarer than first planned.
- **The Long Haul:** a lap of about 5:00-5:10 against the 6:30 target. There is no dam model: the spillway spray is a force
  zone. The sun sweep moves the light, not the sky image.
- **Container Port:** the crane lanes are route branches (two-lane canyons), not lane closures on one road. A crane container
  shuts one lane on a 42 s cycle, and a car wrecked behind it respawns on the open lane (`roadAnchor.openRoute`). The
  kicker is half-width (5.4 m) on the deck centre, so the racing line passes beside it.
- **Iron Gorge:** R150 bends on a 14 m road meet the Lance ratio. The lap-2 quarry blast closes the cliff-side lane through a
  tapered course phase.
- **Balance:** the under-fire model counts Seeker hits per minute (3 per minute) instead of 3 per lap, so long laps are not
  under-weighted and no map is left out of the class order. With it, Bulwark stays second in the order.
- **WP14 integration** (menu cards, World hazards tutorial chapter, `TUTORIAL_VERSION` 4, `PROTOCOL_VERSION` 13) is the last step.
