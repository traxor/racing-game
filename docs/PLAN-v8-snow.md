# Plan v8: snow map (frozen lake, snowfall, tunnel)

Builds on `docs/PLAN.md`, `PLAN-v2.md` and `PLAN-v3-maps.md` (tick order, conventions, scenario rules, contracts
still apply). Goal: a sixth map, **Frostline Pass** (working name), an alpine valley in falling snow. It adds three
things no map has yet:

1. **Ice as part of the track.** The road crosses a frozen lake on a ploughed ice lane. The lane is a new surface
   with its own grip, braking and drift numbers. Not off-road, not asphalt.
2. **Snowfall.** Snow falls around the camera, settles visibly on the scenery and stops inside the tunnel.
3. **A tunnel through a mountain shoulder**, with portals, lamps, a dark interior and an exposure change at each end.
4. **Breakable ice.** An explosion on the ice cracks it and opens a hole into the water. A car that drops into the
   hole sinks and is wrecked. The hole freezes over from the rim inward in 5-10 s.

| # | Package | Size | Risk |
|---|---------|------|------|
| 0 | Contracts (types, tuning, surface registry) | S | none, but everything waits on it |
| 1 | Surfaces and ice handling | M | `handling:` / `balance:` / oil stacking |
| 2 | Frozen lake (ice sheet over real water, look, skid marks) | M | two ground colliders overlapping at the shore |
| 2b | Breakable ice (explosion holes, sinking, refreezing) | L | Havok filter changes on a moving car, online state |
| 3 | Tunnel geometry (carve, tube, cap, boundary, camera) | L | heightfield seams, scenery placement, camera clipping |
| 4 | Tunnel lighting | M | WebGPU varyings and uniform buffers (`NIGHT_LIGHT_SLOTS`) |
| 5 | Snow weather and the alpine look | M | GPU cost, WebGPU varyings (snow-cover plugin) |
| 6 | The map itself | M | AI pace, `EXPECTED_PLACEMENT`, balance spread |
| 7 | AI on ice and in the tunnel | M | `ai:` pace/clean-lap bands |
| 8 | Audio (tunnel reverb, ice/snow tyres, wind) | S-M | none in the sim (browser only) |
| 9 | Integration (balance, perf, online, docs) | S | — |

---

## What exists already (findings)

- **Surfaces are binary today.** A wheel ray that hits a body marked by `markRoadBody` (or a `TerrainSpec.paved`
  rect) is asphalt; anything else in GROUND is "off-road" (`RoadSurface.isRoadHit`, `RaycastVehicle` lines ~258/341).
  Off-road numbers are per class (`spec.offRoad`: `gripFactor`, `maxSpeedKmh`, `rollingDrag`, `wobble`, `driftScrub`).
  There is no third surface.
- **A per-wheel grip multiplier exists.** `vehicle.update(dt, input, mods, gripMul)` already takes a per-wheel array
  (oil: `Car.ts:538` passes `this.oil`) and applies it to lateral grip/mu and to drive/brake force. Ice can use the same
  hook, but ice needs more than a grip scale (braking, drift angle, scrub, rolling drag), so it gets its own profile.
- **The road ribbon is one Havok body** (`TrackBuilder.ts:347`). A per-surface lookup by body is O(1) (WeakSet/Map);
  a lookup by arc distance per wheel per tick is not. So the ice range becomes its own road body.
- **Water assumes drowning.** `waterLevel` gives a water plane (`scenery/Water.ts`), `Car.waterDepthAt` (drag, engine
  damage), AI `Recovery` "water" state, `City` "wet" checks. A frozen lake keeps all of it for the holes (WP2b), but a car must only reach the water through one.
- **The terrain is a heightfield** (`Terrain.ts`, ~5 m cells on Pinewood). It cannot overhang, so a tunnel can't be
  a hole in it. Bridges already carve the terrain under a deck (`terrainHeightsGen`, `carve`), which is the pattern to
  copy: carve a trench along the tunnel and put a separate mesh over it.
- **The boundary is one distance for the whole lap** (`Boundary.ts`: `distanceToRoad - boundary.distance`). Over a
  tunnel the mountain top is close to the road horizontally, so without a change cars could climb onto the mountain
  and drop into the trench.
- **Lighting without varyings exists.** The night lamp light map (`track/lampLightMap.ts`, `NightLightMap`,
  `TrackShadingPlugin` `TRACK_LAMPS`) is sampled by world xz in the fragment shader. A tunnel light map can reuse it.
  `effects/NightLights.ts` gives headlight spots within the 5-slot budget, but only on night maps.
- **Every explosion goes through one function**, `weapons/blast.ts` `detonate()` (missiles, darts, hornets, mines).
  That is the one hook for breaking the ice.
- **Ground hazards are pure sim data** (`race/GroundHazards.ts`: oil, spikes, mines with disc/rect tests, replicated as
  hazard lists, avoided by bots through `ai/HazardAwareness.ts`). Ice holes follow the same pattern.
- **Collision filter bits** live in `types.ts` `CollisionGroup` (GROUND, WALL, CAR, PROJECTILE, TRIGGER, PROP). Wheel rays
  hit GROUND only. A car can fall through the ice if its chassis stops colliding with an ICE group. Rays need a
  per-hole test on top of that.
- **The chase camera has no collision** (`CarCamera.ts`). Fine in the open; inside a curved tunnel it would clip
  through walls.
- **Particles** (`effects/Particles.ts`) has per-map switches (night). There's dust/dirt spray off-road to copy for snow
  spray. Skid marks already have two looks: rubber on asphalt, ruts on grass/dirt.

---

## Map concept: Frostline Pass

Alpine valley, overcast and snowing, ~3.3 km, 3 laps, difficulty **medium**. Dense snowy conifers, birches by the
lake, rock outcrops, a few chalets near the start (props, not the city toolkit). Original layout. Sections in
driving order (lengths are rough, WP6 tunes them with the racing-line probe):

| Section | ~Length | What happens |
|---|---|---|
| Lodge straight (start/finish) on the north shore | 300 m | wide (half-width 9) for the grid; item row |
| Boat-ramp drop onto the lake | 80 m | a short downhill onto the ice; the surface change is visible (asphalt ends in a ploughed edge) |
| **Ice lane** across the lake | 700 m | long left sweeper, a flat-out straight, then a right-left S ("ice slalom") marked by poles. Half-width 10-11 so there's room to slide. Low snow berms (~0.4 m) beside the lane; the lake beyond them is deep snow (slow off-road) |
| Shore exit and forest climb | 800 m | back onto asphalt with a bump, two banked switchback hairpins up the valley side |
| Approach cutting, **tunnel** | 120 m + 350 m | a rock cutting narrows into the portal; the tunnel curves gently right and climbs ~3%, lit by ceiling lamps; bright exit |
| Cliffside descent | 900 m | fast sweepers with the lake below on the left, a crest kicker (air box), barriers on the drop side |
| Village run back to the line | 400 m | chalets, a narrow bridge over a frozen stream (reuses `bridges`), into the lodge straight |

Pickups: ~7 item rows (one on the ice straight, none inside the S or the tunnel), 2 repair kits (one after the ice,
one on the descent), 2 boost pads (one on the ice straight before the S: boosting on ice is the risk; one on the
descent). Nothing goes inside the tunnel, so a pile-up over a pickup can't block the lap there.

**Risk/reward on the ice:** the ploughed lane is fast (low rolling drag, no speed cap) but slippery; the snow beyond
the berm grips better sideways but caps speed like off-road. Running wide through the S onto the snow is a valid
(slower) line, not a wall.

**Breaking the ice:** the lake is the place to use explosives. A mine dropped on the ice lane, or a missile that
misses and hits the ice, leaves a hole the cars behind have to steer around for a few seconds. On the narrow S that
can block the racing line. A fast car can skim over a small hole; a slow one, or one that is spinning, drops in.
No checkpoint gate is on the lake, so a sunk car respawns on the shore before it.

---

## 0. Contracts (lead-owned, one commit before anything else)

`src/maps/types.ts`:
```ts
/** Road surface for an arc range. Default "asphalt". */
type RoadSurfaceKind = "asphalt" | "ice";
interface SurfaceRange extends ArcRange { kind: RoadSurfaceKind }

interface TunnelSpec extends ArcRange {
  /** Wall offset beyond the road edge, metres. Default TUNING.track.tunnel.wallGap (1.5). */
  wallGap?: number;
  /** Apex height above the road, metres. Default 6.5. */
  height?: number;
  /** Metres between ceiling lamps. Default 12. */
  lampSpacing?: number;
  /** Portal look. */
  portal?: "rock" | "concrete";
}

interface WeatherSpec {
  snow?: { density: number; wind: [number, number]; flakeSize: number };
}

interface MapDefinition {
  /* + */ surfaces?: SurfaceRange[];   // arc ranges of non-asphalt road (the ice lane)
  /* + */ tunnels?: TunnelSpec[];
}
interface EnvironmentTheme { /* + */ weather?: WeatherSpec }
interface TerrainSpec {
  /** The lake (terrain below waterLevel) is covered by an ice sheet at waterLevel: a separate ICE-group collider over
   *  real water. The lake bed stays deep (>= 3.5 m), so a car that falls through a hole sinks. */
  /* + */ frozen?: { thickness: number; bedDepth: number };
  surface: "forest" | "canyon" | "grassland" | "city" | "alpine"; // + alpine: snow / rock palette, snow off-road
}
interface BoundarySpec {
  /* + */ ranges?: { from: number; to: number; distance: number }[]; // tighter boundary per arc range (tunnel)
}
```
`roadDsl.RoadSpec` gets `surfaces` (DSL arc s, converted like `widths`).

`src/track/TrackLayout.ts`: `readonly surfaces: readonly SurfaceRange[]`, `readonly tunnels: readonly TunnelSpec[]`,
`surfaceAt(distance): RoadSurfaceKind`, `inTunnel(distance): number` (0 outside, 1 deep inside, ramps over the
portals; used by lighting, audio, camera, snow).

`src/track/RoadSurface.ts`: generalise to surface kinds. `markSurfaceBody(body, kind)`, and
`surfaceOfHit(body, x, z): "asphalt" | "ice" | "offroad"` replaces `isRoadHit` at its two call sites (`isRoadHit` stays
as `surfaceOfHit !== "offroad"` for the city/paved unit checks).

`src/types.ts`: `CollisionGroup.ICE = 64`. Ice bodies are in GROUND | ICE (wheel rays still find them); cars, props
and projectiles collide with ICE by default, and a sinking car drops ICE from its collide mask.

`src/config/tuning.ts`:
- `TUNING.surfaces.ice` (all `[spec]` per class via `carClasses`, defaults here): `gripFactor` 0.42 (lateral grip/mu),
  `tractionFactor` 0.5 (drive and brake force), `rollingFactor` 0.6, `driftAngleScale` 1.3, `driftScrubScale` 0.4,
  `steerReturnScale` 0.7, `floor` 0.22 (the lowest combined grip with oil/knocks on top).
- `TUNING.surfaces.snowOffRoad`: the off-road profile used on `surface: "alpine"` maps (slower and less wobbly than
  grass: `maxSpeedKmh` 90, `gripFactor` 0.62, `wobble` 0.025). Per class as a multiplier, so Wasp stays the off-road car.
- `TUNING.ice.holes`: hole radius per blast kind, crack delay, freeze time range (5-10 s), sink margin, sink-to-wreck
  time, max open holes (see WP2b).
- `TUNING.track.tunnel`: wall gap, apex height, wall height, lamp spacing, carve margin, portal ramp length.
- `TUNING.weather.snow`: flake counts per preset, box size, fall speed, streak length.

`app/GraphicsConfig.ts`: `snowfall: "off" | "low" | "high"` (low preset: low, others high), `?off=snow` and
`?off=snowCover`.

`unit:` checks land with the contracts: DSL `surfaces` conversion, `surfaceAt` / `inTunnel` (wrap past the line, portal
ramps), boundary `ranges`, every map's placements still on the road.

---

## 1. Surfaces and ice handling

Files: `track/RoadSurface.ts`, `vehicle/RaycastVehicle.ts`, `vehicle/Car.ts` (wheel surface state), `vehicle/CarClass.ts`
/ `TUNING.carClasses` (per-class ice numbers), `debug/handlingScenarios.ts`, `docs/HANDLING.md`.

- `TrackBuilder` builds the road ribbon as one body per surface run and marks the ice run `markSurfaceBody(b, "ice")`.
  The mesh can stay one mesh (only the colliders split); check the seam has no lip (shared vertices).
- Each wheel gets `surface: "asphalt" | "ice" | "offroad"` (replaces `offRoad: boolean`; keep an `offRoad` getter so
  HUD, AI and audio keep working). `wheelsOnIce` next to `wheelsOffRoad`.
- In the force loop, an ice wheel scales lateral grip/mu by `ice.gripFactor` and drive/brake force by
  `ice.tractionFactor` (so stopping distance is roughly 2x), rolling resistance by `rollingFactor`. Ice does **not** cap
  top speed.
- Drift on ice (`driftModel.ts` inputs, by the ice-wheel fraction like `offFrac`): larger target angle, less sliding
  scrub (the slide keeps its speed), slower counter-steer recovery. The powerslide should feel like the reward of the
  ice section, not a punishment.
- Grip floor: oil, missile knocks and ice multiply, then clamp at `ice.floor`, so oil on ice is very bad but still
  steerable.
- Physical friction: the ice body's Havok material gets a low friction, so wrecks, barriers (1200 kg prop) and
  car-car contacts slide on it too.
- Per class, starting point: Wasp best on ice (light, off-road bias), Bulwark heavy and stable but brakes late, Lance
  worst (relies on downforce, which still helps at speed). These are multipliers on the defaults; `balance:` decides.

Checks (`handling:` per class): braking 100→0 km/h on ice within a band of 1.8-2.4x asphalt; steady-state lateral g on
ice within a band; a held powerslide on ice keeps its angle; straight-line full throttle on ice never spins (yaw rate
stays near 0); oil on ice stays above the floor. `unit:` for the surface lookup and the grip floor maths.

---

## 2. Frozen lake

Files: `track/Terrain.ts` (lake bed), new `track/IceSheet.ts` (pure: sheet heights, lake mask, berms),
`track/TrackBuilder.ts` (ice sheet collider + render mesh), `scenery/Water.ts` (water under the ice), `vehicle/Car.ts` /
`Damage.ts` (water depth only through open holes), `ai/Recovery.ts`, `scenery/TrackShadingPlugin.ts` (ice road look),
`scenery/TrackMaterials.ts`, `effects/SkidMarks.ts`, `effects/Particles.ts` (snow spray).

The lake is **real water with an ice sheet on top**, so holes can open into it (WP2b).

- **Lake bed:** the terrain under the lake stays below `waterLevel - bedDepth` (≥ 3.5 m of water), as on Pinewood.
- **Ice sheet:** a separate Havok heightfield over the lake's bounding box at `waterLevel`, in GROUND | ICE, marked
  as surface "snow" (off-road). On the shore the terrain is higher, so the wheel rays hit the terrain first. The ice
  lane (the road ribbon's ice run, WP1) is in GROUND | ICE too.
- **Snow berms:** part of the ice sheet heights: a low smooth ridge (0.4 m) just outside the ice lane's edges. It marks
  the lane and slows a car that crosses it.
- **Water code paths:** `waterDepthAt` and the AI water state stay, but on a frozen map a car only reaches the water
  through a hole (its chassis below the ice). The water plane renders under the sheet and shows only through holes.
  `City` "wet" checks go through one helper (`isOpenWater(x, z)`: water and no ice, or an open hole).
- **Ice lane look** (road shader, an "ice" mode by arc range, like the chevron uniforms): dark clear ice with depth tint,
  procedural crack lines and frozen bubbles (world-xz noise, no varyings), low roughness with streaks of polish along the
  driving direction, thin drifted snow at the lane edges, Fresnel reflection of the overcast sky. No lane lines; marker
  poles with reflectors stand along the berms (props, not solid).
- **Lake surface look** (ice sheet render mesh, `alpine` palette): wind-packed snow with scoured blue-grey ice patches.
  Physics is snow. The visible ice edge has thickness (`frozen.thickness`, ~0.3 m) wherever it meets open water.
- **Skid marks:** white scratches on ice (light, short-lived), deep grey ruts in snow (the existing rut path, new colour).
  Snow spray particles from off-road wheels (the dirt spray with a white, slower, lighter config).

Checks: `unit:` sheet heights (berms, flat at `waterLevel` over the lake), `isOpenWater` false on intact ice; an offline
scenario that drives a car across the lake off the lane and checks no water damage and no AI water state.

---

## 2b. Breakable ice

Files: new `race/IceHoles.ts` (pure sim data, like `GroundHazards`), `weapons/blast.ts` (hook in `detonate`),
`vehicle/RaycastVehicle.ts` (wheel rays over holes), `vehicle/Car.ts` (sink state, collide mask), `weapons/Barrier.ts`
(props sink too), `race/GroundHazards.ts` (hazards inside a new hole are removed), `race/RaceSession.ts` (respawn),
`vehicle/CarCamera.ts` (camera holds above a sunk car), new `effects/IceHoleFx.ts`, the ice shaders, `net/protocol.ts`,
`ai/HazardAwareness.ts`.

### Rules

- **Which explosions:** in `detonate()`, a blast whose point is over ice (ice lane or lake sheet, `isIce(x, z)`) and
  within 1.2 m of the ice surface breaks it. Air bursts higher up do nothing. Hole radius by kind (`TUNING.ice.holes`):
  Seeker / Tail-gunner 3.5 m, mine 3.0 m, dart 1.6 m (only a wheel-sized pothole, too small to sink a car), Hornet
  micro-missile 0 (a crack decal only). Gatling, oil, spikes and the barrier never break ice.
- **Crack, then open:** a hole has phases. **Crack** (0.4 s): radial cracks spread on the surface with a loud crack
  sound. The ice still holds. This is the warning, and it means a car hit directly by a missile on the ice usually
  drives clear before the hole opens. **Open:** water at full radius. **Freezing:** the radius shrinks from the rim inward
  (new dark ice forms at the edge), slowly, easing out so the last metre closes slowest. **Closed:** done; the scar
  stays as a darker patch (look only).
- **Freeze time:** 5-10 s, from the blast size (missile ~9 s, mine ~8 s, dart ~5 s) plus a seeded jitter from the race
  RNG, clamped to [5, 10]. Deterministic.
- **Physics, intact ice:** the ice is solid wherever it is outside every hole's current radius. New ice holds a car the
  moment it has formed. That's a game simplification; it reads fine visually.
- **Wheels over a hole:** a wheel ray that hits an ice body at a point inside an open hole is cast again without ICE, so
  it reaches the lake bed out of suspension range and the wheel loses contact. One or two wheels over a hole drop the
  car's corner and tip it toward the water. A small hole (dart) is a pothole.
- **Sinking:** when the car's centre is inside a hole's radius minus `sinkMargin` (0.3 m), its chassis stops colliding
  with ICE (collide mask), so it falls into the hole. If the centre leaves the hole while the chassis is still above the
  ice, ICE comes back (a fast car skims over and bangs onto the far rim, with normal crash damage). If the chassis is
  already below the ice surface, the car is **sunk**: it stays masked, the water drag and flooding take over, and it is
  wrecked after `sinkWreckS` (1.2 s) whatever its HP (wreck cause "drowned"). The usual wreck flow respawns it
  repaired at the last checkpoint after 2.5 s. A hole that freezes over a sunk car changes nothing; it is already wrecked.
- **Credit:** a hole remembers who made it; a car sunk in it counts as that player's kill in the combat stats and kill
  feed (like a missile wreck).
- **Other objects:** a barrier prop over a hole sinks the same way and is removed. Oil, spikes and mines inside a new
  hole's radius are removed (a mine sinks disarmed; no chain reactions, to keep it readable).
- **Cap:** at most `maxHoles` (12) open or freezing holes. A new hole beyond that fast-forwards the oldest to closed over 1 s.
  The cap also bounds the shader uniform array.
- **Respawn safety:** the map `unit:` check asserts no checkpoint gate lies on the ice, so a respawn never lands in a hole.

### Look and feel (browser only)

- **Ice shaders** (ice lane mode + ice sheet) get the holes as a uniform array (`vec4 x, z, radius, phase` × 12, the
  same pattern as the chevron uniforms, no varyings). Inside the radius they discard. Around it they draw a slush
  ring, the radial cracks (growing during the crack phase) and the new dark ice of the freezing phase.
- **Water in the hole:** a local instanced water disc per hole just below the ice (dark, cold, a little turbulent while
  fresh), an instanced rim ring that gives the ice its thickness, floating ice chunks that bob and drift to the rim as it
  freezes, and a puff of ice spray and mist when it opens.
- **Sinking car:** splash, bubbles, the car tilting nose-down into the water. The chase camera stops at the surface and
  looks down into the hole instead of following the car under water.
- **Audio (WP8):** the crack (sharp, then a long rumble that spreads across the lake), splash, bubbling, a slow
  crackle while it freezes, and the "boom" a car makes landing on a rim.

### Online

- Snapshots carry the hole list (`holes: [id, x, z, r0, born, freezeS, owner]`). Clients compute the current radius and
  phase from the race clock, so nothing changes per tick on the wire. Events `iceCrack` / `iceOpen` / `sunk` drive the
  effects and the kill feed. `PROTOCOL_VERSION` goes to 7. The server is authoritative for sinking, as for every hit.

### AI

- Holes are hazards in `HazardAwareness` (seen with the usual perception delay): a cracking or open hole is avoided like
  an oil slick, and the speed profile slows a bot whose line goes through one. A freezing hole counts by its current radius.
- `Combat`: a bot carrying a mine on the ice lane drops it there in preference to elsewhere; a bot doesn't aim at the
  ice on purpose.

### Checks

- `unit:` freeze curve (radius over time, closes in [5, 10] s, monotonic), crack/open/freezing/closed phases, `isIce` and
  the in-hole test, the sink rule (inside/outside, the skim case), the hole cap, hazards removed inside a new hole.
- `weapons:` a missile that explodes on the ice opens a 3.5 m hole after 0.4 s; a Hornet makes none; a blast over
  snowy shore makes none; a blast 3 m above the ice makes none.
- `ice:` (new suite): a parked car on a fresh hole sinks and is wrecked within ~1.6 s and respawns on the shore; a car
  at 120 km/h skims a missile hole and stays on the ice; a car at 30 km/h drops in; a car hit directly by a missile on
  the ice lane at race speed drives clear before the hole opens; a hole freezes and a car then drives over the spot;
  a barrier sinks; determinism over two runs.
- `ai:` bots go round an open hole on the ice lane; pack race on Frostline with mines in play, sunk bots respawn and
  rejoin.
- `netsim`: holes and their phases match on the client; `sunk` event and kill credit arrive; a late joiner sees the
  open holes.
- `perf:` 12 holes open with 8 cars on the lake stays inside the tick budget.

### Status: done (WP2b)

Code: `race/IceHoles.ts` (data, `holeRadius(h, tick)`, `stepIceSink`, `packIceHoles`), `RaceSession.breakIce` (called from
`blast.detonate`), `Car.stepIce` (chassis ICE mask), `RaycastVehicle.castGround` (re-cast over a hole), `Barrier.sink`,
`effects/IceHoleFx.ts`, shader holes in `TrackShadingPlugin` (uniform `trackHoles`, no varyings), `CarCamera.updateSunk`,
protocol v7 (`holes` tuples, events `iceCrack` / `iceOpen` / `sunk` / `iceRim`). Checks: `unit:` ice hole suites
(`unitChecksIceHoles.ts`), `ice: hole ...`, `weapons:ice...`, `ai:` hole and mine scenarios (all in
`debug/iceHoleScenarios.ts`), `netsim iceHoles`, `perf: ice holes`.

Measured: a parked car on a fresh missile hole is wrecked 1.6 s after the blast (crack 0.4 s + sink + `sinkWreckS`
1.2 s); the skim threshold is about 65 km/h (`sunkDropM` 0.4 m below rest height; slower cars sink, faster skim);
a car hit from behind at 100 km/h clears the hole's rim before it opens; 12 holes + 8 cars cost no measurable tick time
(0.28 vs 0.30 ms). Freeze time: base 2.6 s per metre of radius, +- 1 s jitter, clamped to [5, 10] s; the hole holds
full radius for the first 30 % of it, then closes as (1 - u)^2.

AI: live holes are soft hazards like a slick (footprint r0 + 2.5 m, `HZ_HOLE`, never "missed"): bots take an early
lateral offset and keep their speed (all difficulties pass a hole 130 m ahead at 104-106 km/h, hard/expert at 7+ m from
its centre; in the ice S with the hole on the racing line hard/expert pass at 3.9-5 m); easy sees it late and may
clip the rim. (A first version treated holes as hard obstacles like barriers; the follow cap then braked bots to 5 km/h
because the lane change rate is slow once the bot is close.) A bot holding a mine waits
for an ice lane that starts within 200 m (`deployIceWaitM`) and drops it a few metres inside it.

Notes: the rim boom (`iceRim`) fires when a skimming car lands on the far rim at >= 1.5 m/s downward.
The boost pad at lap distance lane.from + 340 hides a hole placed there (look only).

---

## 3. Tunnel geometry

Files: `track/Terrain.ts` (carve + cap heights), new `track/Tunnel.ts` (pure: frames, wall/ceiling profile, portal
outlines, `inTunnel`, camera clamp), `track/TrackBuilder.ts` (tube mesh, colliders, portals), `track/Boundary.ts`
(`ranges`), `scenery/Placement.ts` (exclusion), `vehicle/CarCamera.ts` (clamp), `ui/hud/Minimap.ts`.

Approach: **carve a trench, build a tube in it, cover it with a cap mesh made of the original terrain.**

- **Carve:** inside the tunnel range, the terrain within road half-width + wall gap + `carveMargin` (one terrain cell)
  is pulled down to just below the road, like the bridge carve but toward the road instead of away from it. Ramp it in
  over the portal cuttings so the approach is a rock cutting with steep walls (`wallRise`-style).
- **Tube:** walls straight up to ~4 m, then an arch to the apex (6.5 m), following the spline frames (curves and
  grade). Concrete with a darker band, a lamp strip, emergency niches every ~60 m (decor). Wall colliders in the WALL
  group (as barriers/parapets do), plus a ceiling collider so nothing can leave through the top. Missiles, darts and
  gatling rays hit the walls (check `hitscan.ts` and projectile collision masks include the tunnel bodies).
- **Cap:** a render mesh over the corridor built from the *uncarved* heights (kept from the terrain generator), joined
  to the tube's outer shell, snow-and-rock material. It has no collider; the boundary keeps cars off it. Its edges
  overlap the terrain by one cell to hide the seam. It casts shadows.
- **Portals:** rock (or concrete) faces around the arch openings that close the gap between the cap and the cutting.
  Snow on the ledges above the arch.
- **Boundary:** `boundary.ranges` sets the distance to the wall gap along the tunnel and the portal cuttings, so the
  tube walls and the boundary coincide and nobody can climb the mountain. The field already knows the nearest road
  point; the range lookup is by its arc distance.
- **Scenery:** no placement inside the corridor plus margin (otherwise trees grow in the trench at road level).
  The mountain beyond the corridor keeps its trees and rocks.
- **Camera:** `Tunnel.clampCamera(pos, s)` keeps the chase camera inside the tube cross-section (below the arch, inside
  the walls) when the car is in or near a tunnel. Done after the spring, as a soft clamp, so `smoothness:` stays green.
- **Minimap:** the tunnel drawn as a dashed, darker section.

Checks: `unit:` tunnel profile maths, clamp keeps a point inside, carve leaves no terrain above road + apex inside the
corridor, boundary range applies; an offline scenario drives the tunnel at full speed, scraping each wall, with no
penetration, no stuck hint, no wreck; `smoothness:` in the tunnel (camera clamp). `EXPECTED_PLACEMENT` gets the new
map only.

---

## 4. Tunnel lighting

Files: `track/lampLightMap.ts` (generalise to tunnel lamps + sky visibility), `scenery/NightLightMap.ts` (a texture on
day maps with tunnels too), `scenery/TrackShadingPlugin.ts`, terrain/tube/cap materials, `vehicle/CarModel.ts` /
`CarPaintPlugin.ts` (env scale), `effects/NightLights.ts` (headlights near tunnels), `effects/PostProcessing.ts`
(exposure).

- **Tunnel light map** (same texture path as night lamps, sampled by world xz, no varyings): R = sky visibility (1
  outside, ramps to ~0.1 past the portals), G = lamp light (ceiling lamps every 12 m, warm-white LED). The road, tube
  and terrain shaders scale IBL and hemispheric fill by R and add G as irradiance. Without this the interior would be lit
  by the sky and look wrong.
- **Cars in the tunnel:** each car's paint/glass env intensity is scaled by `inTunnel` at its position (CPU, per frame).
  The dynamic reflection probe already renders whatever surrounds the view car, so its reflections go dark in the tunnel.
- **Headlights:** day maps with tunnels run `NightLights` in "tunnel mode": headlight spots for the nearest cars only
  while the view car is within ~80 m of a tunnel. Still at most `NIGHT_LIGHT_SLOTS` (5) lights. Test on WebGPU: the
  uniform buffer limit is per stage.
- **Exposure:** eye adaptation by `inTunnel` of the camera: exposure eases up ~1 stop over 0.6 s going in, and a short
  overexposed flash with bloom at the exit, settling in ~0.8 s. Pure function of a smoothed value, no luminance readback.

Checks: browser only (WebGPU first): read the first validation warnings on a fresh load, `passTimes()` in the tunnel,
screenshots at the entry, middle and exit. `unit:` for the light map values (falloff, lamp spacing).

**As built (WP4).** `track/tunnelLightMap.ts` is a sibling of `lampLightMap.ts` (pure, cached per map id): one RGBA8 map in
world xz over the tunnel range, its cuttings and the cap's width, 0.5 m texels. R = sky visibility of the road and tube
(1 outside, 0.8 in the cuttings, 0.1 past the portal ramp), G = ceiling lamp pools (sqrt encoded; the fixtures come from
`tunnelLampFrames`, shared with `TunnelBuilder`), B = outdoor shade for the terrain, cap and rock portals (they are seen
from outside, so R would darken the mountain top), A = road height (the snowfall roof mask). `NightLightHub` carries it
(`setTunnelMap`, `tunnelReady`). `TrackShadingPlugin.attachTunnel` (define `TRACK_TUNNEL`, one more define for the terrain
mode) scales the IBL irradiance / radiance and the ambient by R (B for terrain) and adds G. The scene's hemispheric fill
is a light, so it cannot be scaled per pixel: `dressTrack` excludes the track meshes from the `fill` light and the shader
emulates it (`trackFillA/B`, the same `mix(ground, sky, n.y * 0.5 + 0.5)`) times R. No new varyings; WebGPU loads clean.
Cars: `Car.setTunnelDark` (env intensities and `directIntensity`, per frame from `track.inTunnel` at the car). Headlights:
`NightLights` with `{ tunnel: true }`: the same pool, but its lights are ENABLED only while the view car is within 80 m of
a tunnel (off beyond 110 m); a disabled light costs nothing in any shader, and the warm-up compiles both variants. Exposure:
`effects/eyeAdaptation.ts` (pure): the adapted darkness follows the camera's tunnel depth (tau 0.2 s in, 0.4 s out), exposure
x 2^adapted, glare (adapted minus depth) adds bloom; the atmosphere pass thins its haze indoors (`indoorClear`).
Snowfall: the vertex shader samples the same map (R and A) and hides flakes below the tube's ceiling; the camera fade is
only the fallback while the map is missing. `unit:` checks in `debug/unitChecksTunnelLight.ts`.

**As built (WP4 look pass).** The pale discs, rectangles and bands on the cliffs and portal faces were the headlight spot's
cone edge (Babylon cuts a spot off hard at its angle), not geometry or a seam. Tunnel-mode spots now use angle 84 degrees and
exponent 16 (about 2% left at the cone edge; night maps keep 70 degrees / 1.6), so no edge shows on the tube, the portals
or the cuttings. Lamps: `TUNNEL_LAMP_PEAK` 0.85 -> 0.6, pool falloff 5 -> 3.2 m, cut-off 16 -> 12 m (= `lampSpacing`), so under
a lamp is ~4.5x the light midway between two (unit check: > 2.5x, midway > 0.08); the tube albedo is darker (wall band 0.26,
walls 0.50, arch 0.56 instead of 0.30 / 0.66 / 0.74). Eye adaptation unchanged (1 stop). The tree-shaped patterns on the walls
were the sun's CSM shadows of the scenery above the mountain: `Environment.addShadowCasters` marks every caster a receiver, so
the tube is no longer a caster (the cap above it casts the shadow onto the road) and it and the niches carry
`metadata.noSunShadow`, which `dressTrack`'s `apply` honours.

---

## 5. Snow weather and the alpine look

Files: new `effects/Snowfall.ts`, new `scenery/SnowCoverPlugin.ts`, `effects/Environment.ts` (theme), `scenery/
SceneryMaterials.ts`, `scripts/fetch-assets.mjs`, `assets/mapAssets.ts`, `public/assets/{env,textures}`.

- **Snowfall (original design, superseded by the overlay below):** one instanced draw. Flake quads in a box around the camera (~60 m), positions wrapped in the vertex
  shader (`fract((seed + wind * t) / box)`), so the CPU does nothing per flake. Billboards that stretch along the
  camera-relative velocity at speed (streaks at 200 km/h are the "impressive" part). Two size layers (near large soft
  flakes, far fine ones). It reads the tunnel light map's R channel to hide flakes under the roof, so it doesn't snow in
  the tunnel and the flakes thin out at the portals. Counts from `TUNING.weather.snow` per preset; off with `?off=snow`.
  Render only: nothing in the sim or the server.
- **Snow cover:** a material plugin (like `FoliageWindPlugin`) that whitens upward-facing surfaces by world normal y and
  a noise mask: conifers, rocks, boulders, logs, chalet roofs, portal ledges, barriers. It uses existing inputs only. Test
  it on PBR + CSM + SSAO on WebGPU, which sit near the 16-varying limit.
- **Sky and grade:** an overcast snowy CC0 HDR from Poly Haven, added to `fetch-assets.mjs`, peak-clamped, `.ibl` baked
  with `__bakeSkies()`. Cool grade, low contrast, denser fog and height fog in the valley (snowfall haze), soft sun.
- **Textures:** a CC0 snow set and a snowy rock set (Poly Haven) for the terrain palette, cap and cuttings. Keep
  `mapAssets.ts` in step with the material file lists (prefetch).
- **Scenery biome:** snowy conifers (card trees with the cover plugin), birches by the lake, dead trees, boulders, rock
  outcrops, low shrubs poking through snow, ice-road marker poles along the berms.

Checks: browser `benchmark()` on Frostline at medium and ultra against Pinewood's numbers; snowfall ≤ 0.3 ms GPU at high.

**As built (snow overlay, replaces the 3D flake quads).** The first version (16000 world-space flake quads, one draw) cost
too much on the GPU (Frostline, 1600x900, WebGPU, uncapped: 81 fps vs 153 fps with `?off=snowfall`, p95 94 ms vs 17 ms; it also
ended up in the car reflection probe and shadow passes). `effects/Snowfall.ts` is now ONE full-screen post-process at the end
of the camera's chain (after tone mapping, SSAO and motion blur, before nothing: the HUD is a GUI layer), so no mesh exists
for the probe, mirror or shadow maps to draw; RaceSession re-creates it after the post chain is (re)built (`reattach()`).
- **Layers:** 7 (high) / 4 (low) planes facing the camera at view depth z_i in [1.5, 40] m, each a hashed grid of flakes
  (1.1 m cells, `cell mod 64` periodic, PCG hash) in the plane's own metres; screen size = size / z. No texture reads except
  the scene depth (`texelFetch` / `textureLoad`).
- **Motion (CPU, doubles):** each layer's depth falls by the camera's speed toward it (camera velocity minus the flakes' own
  fall + wind, along the view axis) and wraps zNear -> zFar with a new seed (wrap counter); alpha fades in over 9 m at the far end
  and out over 2.5 m at the near end. Per-layer lateral offset accumulates minus the camera's view x/y velocity, plus gravity
  and wind in view space, a small per-layer sway, minus yaw/pitch rate * z_i, wrapped by the hash period.
- **Streaks:** capsule from the flake's position one shutter ago, S = shutter * (qdot + q * approach / z) in plane metres
  (`snowMath.streakVector`), shutter 0.0125 s at rest to 0.05 s at 120 km/h; the shader samples 1 / 2 / 3 cells along the
  streak (by its length) and takes the best capsule, with a cheap squared-distance reject before any further maths.
- **Occlusion:** the scene's view-space depth (Atmosphere's DepthRenderer, else Water's own, from `scene._depthRenderer`):
  a layer's flake is skipped where scene depth < z_i (walls, the car body). With no depth map (low preset) a 1x1 zero
  texture is bound and nothing is occluded.
- **Look and tunnel:** tinted by the fog colour, far layers fade into the fog; the whole effect fades by the camera's
  tunnel depth (`Track.inTunnel`), so none in the tunnel and it returns over the portal ramp. The tunnel light-map roof mask
  of the old version is gone (the pass does not need `NightLightHub` any more).
- **Numbers (Frostline, 1600x900, WebGPU, autopilot lap, same machine):** snow on 149 / 148 fps vs 154-156 fps with
  `?off=snowfall` (about 4% = 0.25 ms/frame; 7 layers first measured 128 fps before the single-hash early-out), vs 81 fps for the
  3D flakes. `engine=webgl` renders the same. Remaining limitation: flakes are 2D per layer, so the parallax of one
  flake between layers is by construction (no true 3D motion within a layer slab); the look is a little sparser than the
  old near flakes.

---

## 6. The map

Files: new `maps/frostlinePass.ts`, `maps/index.ts`, `debug/unitChecks.ts` (`EXPECTED_PLACEMENT`), map scenarios.

- Road DSL like Pinewood: segments, elevation, banks (the two switchbacks), `widths` (start straight 9, ice lane
  10-11, tunnel 7, the cutting tapering in), `surfaces` (the ice lane, from the end of the boat ramp to the shore exit),
  `tunnels`, `bridges` (the stream bridge).
- `terrain: { surface: "alpine", frozen: true, waterLevel, … }`, a mountain where the tunnel goes (a raised noise
  mask or a `baseHeight` trend; the tunnel needs ≥ 15 m of cover above the apex to read as a mountain).
- Theme with `weather.snow`, `barriers` on the cliff descent, `boundary.ranges` on the tunnel.
- Checkpoints by hand: one on the shore just before the lake (so a car can't skip the ice, and a car sunk in a hole
  respawns there), one in the tunnel, one on the descent. None on the ice (a `unit:` check enforces it).
- Item rows, pads, repair kits, the crest kicker per the concept table; no ramp, pad or row in the first ~400 m
  (lap-1 pack) or inside the ice S or the tunnel.
- Menu card and blurb, backdrop flyover path, Records entry.

Checks: `unit:` placements on the road (existing suite covers new maps), `EXPECTED_PLACEMENT`, the map scenarios
(spawn, gates, a lap on autopilot).

---

## 7. AI on ice and in the tunnel

Files: `ai/SpeedProfile.ts`, `ai/Controller.ts`, `ai/HumanModel.ts`, `ai/Recovery.ts`, `debug/aiScenarios.ts`, `docs/AI.md`.

- `SpeedProfile` reads `track.surfaceAt(s)` and scales the class's cornering mu and braking decel by the ice factors
  for that class, so bots brake earlier for the S and don't sail into the snow.
- `Controller`: lower steer rate and gentler throttle on ice (less snap, fewer spins).
- `HumanModel`: braking-point errors scale up a little on ice (a bot should sometimes run wide into the snow, and
  recover).
- `Recovery`: ice counts as road (not a rejoin trigger); snow off the lane is off-road as usual.
- Tunnel: the tube walls coincide with the boundary, so `Hazards` sees them already; check overtaking/defend logic
  doesn't push a bot into the wall on the curve.

Checks (`ai:`): pace per class on Frostline in the difficulty bands, clean laps (no wall contacts in the tunnel, ice
excursions within a budget), an 8-bot pack race with jams of 3+ counted in the tunnel, determinism.

**As built (WP7).** The racing line carries a per-waypoint `ice` mask; `SpeedProfile` scales the cornering budget by
`spec.ice.gripFactor` and drive / brake / rolling by the traction and rolling factors on ice waypoints (dry maps are
unchanged). `Controller` brakes with the ice model and caps exit throttle; `HumanModel` slows the steering rate and rolls
bigger braking errors and more mistakes for corners that touch ice (`TUNING.ai.ice`). `Recovery` needed nothing.
The limit autopilot reads the ice numbers too (without that wasp slid off the lane and the balance spread was 5.4%).
`Tactics` drops an item-box detour when the lead is a stood-still hard obstacle within 30 m (an 8-bot pack jam of 10 s
behind a dropped barrier). Measured: autopilot clean laps striker 81.8 s, bulwark 84.85, wasp 81.7, lance 84.65
(spread 3.9%); expert bots 68.5 / 71.2 / 70.75 / 67.2 s; striker hard 71, medium 74, easy 78. Hard / expert bots have
wheels off the road for 3.1-3.9% of ticks (budget 5% on Frostline, from the ice-lane edge); in the tunnel the car centre
never goes more than 1 m beyond the road edge. Longest pack jam on Frostline 0.8 s.

---

## 8. Audio

Files: `audio/RaceAudio.ts`, `audio/AudioSystem.ts`, `audio/sfx/`, `audio/ambience/`, `audio/mixLogic.ts`.

- **Tunnel reverb:** a send bus (synthetic impulse or feedback delay network) whose wet level follows the listener's
  `inTunnel`. Engines and gatling get much louder and boomier inside. The wind loop and snow ambience duck.
- **Tyres:** an ice hiss / crackle loop for ice wheels (replaces the squeal there), crunchy snow for off-road wheels on
  alpine maps.
- **Ambience:** gusting wind, a muffled snowfall bed, the occasional creak of lake ice (emitters on the lake).
- **Ice holes (WP2b):** crack (sharp, then a rumble that spreads across the lake), splash, bubbling, a slow crackle
  while it freezes, the boom of a car landing on a rim, a muffled "sunk" cue for the player.
- Pure decisions in `mixLogic.ts` with a `unit:` check (wet level vs `inTunnel`, which tyre loop for which surface).

---

## 9. Integration

- `npm run sim -- balance`: clean-lap spread ≤ 5% on Frostline; tune the per-class ice multipliers until it passes.
- `npm run sim` full (unit, handling, ai, weapons, ice, perf, smoothness, lifecycle) green.
- `npm run netsim`: one online scenario on Frostline. Surfaces and the tunnel are map data on both sides and need
  nothing on the wire; the ice holes do (protocol v7, WP2b). Replicas derive "on ice" for audio/skid visuals from position.
- Browser on WebGPU and WebGL: fresh-load validation warnings, `benchmark()`, `passTimes()` in the tunnel and on the
  lake, screenshots: start in snowfall, the ice S, the tunnel entry, middle and exit flash, the cliff descent.
- Docs: this file updated with the measured numbers, `docs/HANDLING.md` (ice), `docs/AI.md` (ice/tunnel), CLAUDE.md
  status and layout.

**As built (WP9).** Frostline Pass is in `MAPS` (menu, online lobby, backdrop flyover). The water under the frozen lake is
built with `createWater(..., underIce = true)`: no planar mirror and no scene depth (the depth pass draws the ice
without its hole cut-outs, so through a hole the water read zero thickness and turned into white shoreline foam), a
near-black body; it renders `iceSheetWaterDrop` 0.3 m (the ice thickness) under the sheet, and the hole floes float on
it. Checked in the browser on WebGPU and WebGL (holes open, freeze over, a car sinks and is wrecked "drowned").

---

## Order and parallelism

```
WP0 contracts
 ├── WP1 surfaces + ice handling ──┐
 ├── WP3 tunnel geometry ──────────┼── WP4 tunnel lighting ─┐
 ├── WP5 snow weather + look       │                        ├── WP7 AI ── WP8 audio ── WP9 integration
 └── WP6 map layout (draft) ───────┴── WP2 frozen lake ── WP2b breakable ice ─┘
```
WP1, WP3, WP5 and a first WP6 layout touch separate files and can run at the same time (one implementing subagent each,
with `npm run sim -- <suite>` as the feedback loop; the lead verifies in the browser). WP2 needs the surface registry
from WP1 and the map's lake; WP2b needs the ice sheet from WP2; WP4 needs WP3's tube and `inTunnel`; AI tuning needs the final map and handling numbers.

## Risks

- **WebGPU limits:** snow cover on top of PBR + CSM + SSAO (16 varyings), tunnel headlights on a day map (12 uniform
  buffers per stage). Both get tested first, before content work builds on them.
- **Heightfield seam at the cap:** ~5 m terrain cells versus a ~17 m wide corridor. The cap overlaps one cell; raise
  the terrain resolution for this map if the seam still shows.
- **Ice too punishing:** the ice should be fun, not a coin flip. The stopping-distance and no-spin checks keep it
  inside bands, and the lane is wide.
- **Falling through on purpose:** changing a moving car's collide mask must not make Havok shove it out of the ice
  violently when the mask comes back. The rule only restores ICE while the chassis is still above the surface; the
  `ice:` skim case tests it.
- **Ice holes and balance:** a sink costs as much as a wreck, which is more than any hit costs elsewhere. The
  `balance:` expected-cost model gets a term for it on Frostline, and the crack delay and hole radii are the levers.
- **Balance:** a surface that favours one class (Wasp) on one map is fine as long as the lap spread stays ≤ 5%.

## Decisions to confirm

- Name (Frostline Pass) and difficulty (medium).
- Overcast and snowing all race (assumed), rather than clearing up or a night version.
- Ice only on the ploughed lane with deep snow beyond (assumed), rather than the whole lake as bare ice.
- Ice holes: a direct missile hit on the ice usually lets the car drive clear (0.4 s crack warning) rather than sinking
  it on the spot, and a fast car can skim a hole. That's my assumption: a missile already costs HP, and an
  unavoidable sink would make every hit on the lake a wreck. Drop the crack delay if you want it harsher.
- Sinking is a wreck credited to whoever made the hole (assumed), not just a respawn with no one to blame.
