# Plan v3: map variety, more items, ramps, city maps

Builds on `docs/PLAN.md` and `docs/PLAN-v2.md` (tick order, conventions, scenario rules, contracts still apply).
Goal: races with more choices per lap. Varying road widths give pinch points and overtaking zones, item rows give more
frequent pickups, ramps let cars jump for air boxes, and two new city maps add a street-grid style of track.

## What exists already (findings)
- **Width per point is already supported.** `ControlPoint.halfWidth` flows through `TrackSpline.hw` into the road
  mesh, kerbs, edge lines, bridges, terrain flattening, `distanceToRoad`, the boundary, checkpoint spans and the AI
  (`RacingLine` limits, `HumanModel`, `Recovery` U-turn fit). No map uses it, and `roadDsl.buildRoad` cannot express it.
- **Pickups** are single boxes (`MapDefinition.pickups: TrackPlacement[]`, about 3 per 3 km lap). Everything
  downstream uses the flat `track.pickupSpots` list: `RaceSession`, AI `Perception`/`Combat`, the protocol's
  `pickups: boolean[]`. Each `PickupBox` has its own mesh and material.
- **Wheels raycast the Havok GROUND group** and ask `isRoadHit` whether they are on asphalt, so any static collider in
  GROUND marked as road (`markRoadBody`) can be driven on, ramps included. Hard landings already cost HP
  (`Damage`: "hit from below").
- **Box obstacles exist**: `SolidObstacle` with `radius` + `halfAlong` + `heading` is a rotated box collider (rocks).
  City buildings can use this, and AI `Hazards` and `Recovery` will see them for free.
- **Self-crossing tracks** work through `bridges` ranges and 3D `nearest`.

## Contracts (lead-owned; change these first, in one commit)
**Status: landed.** Types, the DSL `widths`, item-row expansion (`src/track/placements.ts`), `Track.ramps` poses,
barrier arc ranges in `TrackBuilder`, `TUNING.pickup.rowSpacing` / `TUNING.ramps`, and the `unit:` suites in
`src/debug/unitChecksMaps.ts` (DSL widths, item rows, every map's placements on the road), ramp tops in `heightAt`
(WP3). The `channels` and `city` consumers landed with WP4, the `night` theme consumer with WP6b.

`src/maps/types.ts`:
```ts
interface TrackPlacement { /* + */ height?: number }  // metres above the road surface (air boxes); default 0

interface ItemRow {            // a row of boxes across the road, expanded into pickupSpots by Track
  distance: number;
  count: number;               // 2..5
  spacing?: number;            // lateral metres between boxes, default 3.2; centred on `lateral`
  lateral?: number;
}

interface RampSpec {
  distance: number;            // arc distance of the ramp's lip
  lateral: number;             // centre offset, + = right
  width: number;               // across the road, metres
  length: number;              // run-up length along the road
  height: number;              // lip height above the road, metres (angle = atan(height / length))
  kind: "kicker" | "table";    // table = kicker + flat top + down slope (no real flight, a hop)
  airBox?: boolean;            // put a pickup at the flight apex for the design speed (TUNING.ramps.designSpeed)
}

interface MapDefinition {
  /* + */ itemRows?: ItemRow[];
  /* + */ ramps?: RampSpec[];
  /* + */ city?: CitySpec;     // see City toolkit
}
interface TerrainSpec {
  surface: "forest" | "canyon" | "grassland" | "city";
  /* + */ channels?: { points: [number, number][]; halfWidth: number; depth: number }[]; // canals cut below waterLevel
}
```
`src/maps/roadDsl.ts`: `RoadSpec.widths?: WidthSection[]` (`{ from, to, ramp, halfWidth }`, the same shape as
`banks`; outside a section the map default applies). `buildRoad` writes `ControlPoint.halfWidth` and adds sample points
at every section and ramp boundary, so a short narrow section cannot fall between two 20 m samples.

`src/track/TrackLayout.ts`: `readonly ramps: readonly RampSpec[]` (resolved to world poses), and `heightAt` includes
ramp tops (landed with WP3). Teleport, deployables dropped on a ramp, contact shadows and AI ground queries then agree with the colliders.

No protocol change: ramps and rows are static map data. The server builds the same `Track`, and `pickups: boolean[]`
just gets longer (about 40 entries on the biggest map).

## WP1: varying road width (existing asphalt maps)
**Status: done.** Final sections (DSL arc metres, lap metres in brackets; full value from..to, taper ramp outside):
- Pinewood Ridge (default 7, `PINEWOOD_ROAD_SPEC`): bridge deck 5.5 on -90..90, ramp 9 [lap 1398..1578]; blind crest
  5.5 on 700..800, ramp 9 [2188..2288]; start straight 9 on 1560..1790, ramp 12 [3048..170, across the line];
  lakeside straight 8 on 1860..2060, ramp 6 [240..440]; hairpin braking zone and hairpin 11 on 2150..2333, ramp 24
  [530..713].
- Sunset Canyon (default 8, `SUNSET_CANYON_ROAD_SPEC`): opening sweepers 10 on 392..1000, ramp 12 [332..940];
  back-straight exit sweepers 10 on 2078..2537, ramp 12 [2018..2477]; gorge 5.5 on 2580..2700, ramp 15
  [2520..2640]; wide last-corner exit, closing straight and the first 200 m of the main straight 10 on 3290..3715,
  ramp 12 [3230..140, across the line; carried into the main straight because the shorter exit cost the pack race
  overtakes].
- `ROAD_SPECS` (`src/maps/index.ts`) lists the DSL specs; `unit: map road widths` runs `widthProblems` on each.
- Chevrons: `src/track/taperMarks.ts` finds tapers with a full width change over 2 m (`unit: taper marks`), the road
  shader hatches the appearing strip from a uniform vec4 array (no varyings; WebGPU and WebGL checked).
- Re-baselined: `EXPECTED_PLACEMENT` (both maps); `unit: ai racing line` offset step 2 -> 2.8 m (the 22 m wide hairpin
  turn-in). Not changed: `ai:` pace bands, `balance:` (spread Pinewood 3.7%, Canyon 4.9%). Pack overtakes (seeds
  4242/3/4): Pinewood 8/9/7 -> 9/19/15, Canyon 5/4/6 -> 4/8/7.
- The recovery scenarios assumed one width: they now use the local half-width, and the water spot needs shallow water
  ahead and a gate at least 40 m on (else a virtual line). The moved trees exposed a bot that bounced forever between a
  tree and the road edge in a 3-point turn: `Recovery` now backs off a blocked forward leg for `turnBlockedRevS`, and
  an unstuck with no steer wish reverses the nose toward the track heading (`unstuckAlignRad`).

Plan:
- DSL `widths` as above, plus a taper rule: `ramp >= 6 * |delta halfWidth|` (no visible kinks). A `unit:` check
  enforces it for every map, and checks that every placement (spawn grid, pickups, rows, pads, dummies, ramps) lies
  within `halfWidth - 1` of the centreline.
- **Pinewood Ridge** (default 7):
  - Start straight 9 (grid room, a first-corner fan-out).
  - Bridge deck and the blind crest narrow to 5.5 (single-file pinch points).
  - Hairpin braking zone and the hairpin itself widen to 11 (outside-line overtakes, a late-apex choice).
  - Lakeside straight 8.
- **Sunset Canyon** (default 8): a 5.5 m gorge between the canyon walls, sweepers widened to 10 to reward a wide
  line, and a wide exit to the main straight.
- **Test oval** stays unchanged: it is the baseline of the slice scenarios.
- Visuals: edge lines and kerbs already follow `hw`. Add chevron taper markings where the width changes by more
  than 2 m (road shader decal in `TrackShadingPlugin`, no new varyings). Optionally add paved run-off aprons outside the
  widened hairpin (`terrain.paved` generalised to a road-relative band).
- Re-baseline on purpose: `EXPECTED_PLACEMENT` (scenery follows `distanceToRoad`), `ai:` pace and lap-spread
  expectations, `balance:` clean-lap spread (must stay at most 5% per map).
- Done when: sim green after re-baselining, bots use the wide zones to pass (`ai:` pack race overtakes do not drop),
  and a browser screenshot of each pinch point and wide zone.

## WP2: more items
**Status: done.** Pinewood: 7 rows (25 boxes) + 5 singles (the original 3, the inside of the hairpin, the bridge deck)
= 30 boxes. Canyon: 8 rows (30 boxes) + the 3 singles = 33. Test oval: no rows (two rows change the slice scenario
`rest: pickup count`, so per this plan's rule it keeps its single box). All boxes of a session are thin instances of
one cube and one material (`PickupBoxSet` in `pickups/PickupBox.ts`); air boxes get a 4 m tall trigger. A car
straddling two boxes of a row took both, so a per-car `TUNING.pickup.rowLockout` (0.8 s) makes one pass give one
item (`pinewoodItemRow` scenario). AI: `Combat` treats spots within `TUNING.ai.combat.rowTieM` along the road as one
row and keeps the box nearest its current aim (no side flips). Balance: see docs/WEAPONS.md "Item rows"; no
`TUNING.weapons` change.
- **Item rows**: `itemRows` are expanded in `Track` into `pickupSpots` (map order: rows in distance order, boxes left
  to right), so AI, protocol and HUD code do not change.
- **Target density**: about one row every 350 to 450 m, plus a few single boxes on risky lines (the inside of the
  hairpin, the narrow bridge, ramp air boxes). Pinewood goes from 3 boxes to about 7 rows (around 25 boxes). Canyon is
  similar. The oval gets 2 rows.
- `TUNING.pickup.respawnTime` stays at 4 s at first. Revisit it after the balance run.
- **Rendering**: one shared material plus thin instances for all boxes (40 separate materials would cost draw calls
  and shader variants). The trigger height grows with `height` for air boxes.
- **AI**: `Combat` already detours to boxes. Check that the detour choice still picks the nearest useful box in a row
  and does not weave between rows. `perf:` must stay at most 1 ms per bot per tick.
- **Balance**: more items means more fire per lap. Run `balance:` (expected-cost under fire) and `ai:` combat and pack
  suites. If wrecks per race rise a lot, tune `TUNING.weapons` (roll shares or damage), not the box count.
- Done when: sim green, `weapons:` and `balance:` within bounds, netsim green (longer `pickups` array), and a box row
  visible in the browser on WebGPU and WebGL.

## WP3: ramps and air boxes
**Status: done** (branch `claude/wp3-ramps-519119`). What landed:
- **Placed** (lap metres; DSL s in brackets):
  - Pinewood: kicker on the left of the downhill straight before the crossover underpass [s 1215], lateral -4, 4 wide,
    7 long, 1.2 high (9.7 deg), air box; table on the right of the west straight [s 2880], lateral +3, 5 wide, 8 run-up,
    0.8 high, 8 top. No ramp in the first ~400 m after the start (the lap-1 pack); the brief's s 1500-1650 was the
    start straight.
  - Canyon: kicker on the closing straight, right side (lateral +5.25, 7 wide = half the road, 1.2 high), air box. On
    the left the racing line ran into it. The "dry wash" is only the kicker (no terrain cut).
  - Oval: kicker on the back straight, inside lane (lateral -5, 4 wide), no air box (the `rest: pickup count` scenario).
- **Geometry** `src/track/Ramps.ts`: one static convex hull per ramp in GROUND, `markRampBody` (road + ramp), base sunk
  12 cm, visuals (StandardMaterial sides and hazard strips; the top takes the road's PBR material in `dressTrack`) only
  when not `lite`. `Track.rampFrames` (index-aligned with `ramps`) carries each ramp's rigid frame at the lip;
  `rampTopHeight(frame, x, z)` feeds `heightAt` (agrees with a Havok ray within 0.01 cm).
- **Flight maths** `src/track/rampFlight.ts` (pure, g = 14): `rampFlight`, `airBoxPlacement` (apex of the chassis centre
  at design speed, at least `TUNING.ramps.airBoxMinHeight` 1.5 m up so a car on the road never takes it),
  `airBoxSpeedBand`, `landingZone`, `rampFlightZone` (run-up start to lip + 1.15 x landing at 1.3 x design: real cars
  fly 6-9% past the point-mass model). Air triggers are `TUNING.ramps.airTriggerHeight` 4 m tall, so the take-off band
  through the box is wide (about 40-50 km/h up to top speed for every class).
- **Car in the air** `TUNING.car.air` (`RaycastVehicle.airControl`, only with no wheel grounded): a PD controller turns
  the up axis toward the last non-ramp road normal (stiffness 22, damping 8, cap 9 rad/s^2, x the body's inertia),
  capped yaw from the steer after 0.4 s in the air (0.6 rad/s target); no drive, brake, grip or boost. Off during a
  missile knock grace. Touchdown pitch is within about 1 deg at design speed.
- **Landing grace** (`CarHealth.rampAir` / `rampGraceLeft`, pure `rampGraceHp`): after leaving a ramp, a landing with
  crash dv <= `landingGraceDv` 8.3 m/s on the road costs nothing (design-speed landings are 2.0-3.4, 1.3 x 2.9-6.4);
  more, off the road, or a chassis hit with no wheel down pays full damage. In `HealthState`, not on the wire.
- **Gates**: generated gates shift out of `rampFlightZones` (none needed to on the current maps).
- **AI**: see `docs/AI.md` (Ramps).
- **Checks**: `unit:` ramp flight maths, air box speed bands (per class), landing zones (no gate, pad, row, single or
  other ramp inside; straight, flat or downhill; kickers on >= 120 m straights), ramp heights vs colliders; `handling:
  <class> air control`; `ramps:` (every map x ramp x class: design speed lands upright on the road with no damage and
  takes the box; 60%, 1.3x, edge and angled launches never wreck; determinism; no pickup from the road);
  `scenarios/offline/ramp-kicker.json`, `ramp-table.json`. Probes: `scripts/probes/rampLaunch.ts <map> <factor>`.
- **For the city set pieces (WP5/WP6)**: ramps are map data, so a drawbridge jump is a full-width `kicker` (width =
  road width - 2 m, the `placements on the road` check keeps 1 m each side) with its landing zone over the canal: the
  unit check wants the landing zone straight and flat/downhill, and the far bank must be at or below the lip-line
  (a channel under a bridge deck is fine; the flight is computed against the road frame, not the water). The
  expressway table is a `table` at the end of the elevated section. A full-width ramp is on the racing line by
  construction: the AI then takes it at speed (no braking into it, minimum speed over it). If the landing must
  climb, extend `landingZone` with an uphill grade first (`rampFlight` accepts `downGrade`, negative = uphill).

- **Geometry** (`src/track/Ramps.ts`, built by `TrackBuilder`):
  - A wedge (kicker) or a table aligned with the road frame at `distance`.
  - Static collider in GROUND, marked as road, so it counts as asphalt.
  - Asphalt top with yellow/black edge paint, and solid sides. A car that hits the side gets a normal crash.
  - Kickers sit on straights at least 120 m long. The landing zone (flight length at 1.3x design speed) must be
    straight, flat or downhill, with no gate, pad or other ramp in it (`unit:` check).
- **Flight maths** (pure, `src/track/rampFlight.ts`): launch speed and angle give the apex position and height, and
  the landing distance. It places the air box (`airBox: true`) at the apex for `TUNING.ramps.designSpeed`
  (about 110 km/h).
  - `unit:` check: for every class, the band from minimum to top speed through the box trigger still passes
    (the trigger is about 4 m tall for air boxes).
- **Car in the air** (`TUNING.car.air`, `RaycastVehicle`):
  - With no wheels grounded, add pitch/roll damping and a gentle self-levelling torque toward the road normal,
    so cars land flat instead of nose-diving.
  - No steering or drive force in the air; a small yaw input stays for feel.
  - `CarState` already times airborne spells.
- **Landing**: a landing after a ramp flight up to the design drop has no damage (a grace keyed on "left a ramp",
  like the missile tumble grace). Overshooting, or landing off the road, uses the normal impact damage.
- **Checkpoints**: no gate inside a flight zone (generated gates shift out of it), so `heightWindow` never misses a
  car in the air.
- **AI**:
  - `RacingLine` and `SpeedProfile` treat a ramp as a feature: no braking into it, and a minimum speed when the line
    goes over it.
  - `Combat`/`Tactics` take the ramp only when they want the air box or the ramp is on the line; otherwise they
    keep a lateral clearance.
  - The controller holds the steer still in the air.
  - `Recovery` already covers a missed landing (off-road rejoin, water).
- **Placement on current maps**:
  - Pinewood: a kicker on one side of the long downhill to the lake (s about 1500 to 1650) with an air box, and a
    table on the 445 m west straight.
  - Canyon: a kicker over a dry wash on the main straight, half the road wide, so the lap stays clean without it.
  - Oval: one kicker off the racing line on the back straight, for testing only (its widths and items stay unchanged).
- **Sim** (`ramps:` suite):
  - Every ramp at design speed, for every class: lands upright on the road, takes no damage, collects the air box.
  - At 60% of design speed: no wreck. Off-centre launch: no wreck.
  - Bots that want the box take it.
  - Determinism. A sandbox scenario per ramp kind.
- Done when: the above suite passes, plus a browser check (screenshot sequence of a jump).

## WP4: city toolkit (shared by both city maps)
**Status: done** (branch `claude/wp4-city-toolkit-050303`). What landed and what WP5/WP6/WP6b need to know:
- **Data** (`src/track/City.ts`, pure): `buildCityLayout(map, queries)` gives `Track.city` = buildings, blockades,
  side-street stubs, props, parks, plazas (cached per map id). Buildings are appended to `Track.obstacles` as
  `kind: "building"` boxes after the solid scenery (scenery indices unchanged). `SIDE_STREET_HALF = 5.5`: blocks are
  inset `SIDE_STREET_HALF + sidewalk` from every grid line, so a route road may be at most 5.5 m half-wide on a grid
  line before whole lot rows drop (wider roads: offset the road from the grid line). Lots are sampled every 2 m and
  dropped (after pulling the face back up to 40%) within `sidewalk` of the road, in `open` rects, within 2 m of a
  canal, or > 150 m from the road. A building's `heading` is its depth axis, `halfWidth` runs along the facade.
- **Blockades**: every boundary sample not within 2.5 m of a building (and not over water) is covered by a blockade
  piece (<= 12 m). Side-street mouths get jersey / fence / truck, everything else (park edges, the outside of a sweeper,
  lot gaps) a "railing". A `unit:` check enforces the coverage, so a new map cannot ship an invisible wall.
- **AI**: `Hazards` measures buildings as oriented boxes registered in every cell they cover (trees/rocks unchanged).
  Bots ran clean laps on `city-test` with every class (radius 16 corners were no problem).
- **Surface**: `"city"` is terrain shader id 3 (`concrete_pavers_02` + `concrete_floor_worn_001`); the whole terrain
  square counts as asphalt for the wheels except park rects (`RoadSurface` holes, `TerrainOptions.parks`). Curbs:
  `TrackBuilder` `kerbStyle: "curb"` (12 cm, visual only, no collider: cars ride through them, so the sidewalk stays
  drivable as planned).
- **Canals**: `terrain.channels` are carved in `Terrain` (flat bed, one-cell bank); the renderer adds vertical quay
  walls. Bridges use `bridges` ranges as before. Not yet: concrete barriers along canal edges (WP5 can use `barriers`
  ranges) and crosswalk / lane decals at the side-street mouths (stubs have a centre line only).
- **Render** (`src/scenery/CityRender.ts`, `CityGeometry.ts`, `CityFacadePlugin.ts`; built from `buildScenery`, so
  races, live graphics changes and the menu backdrop all get it): buildings merged per 100 m chunk and facade
  material, props / blockades / trees thin-instanced per chunk, side-street stubs with the road shader, park grass
  overlays. Facades are world-space (`red_brick_03`, `grey_plaster_02`) with a procedural window grid; per-building
  variation comes from a "building id" RGBA8 raster (1 m texels: seed, style, base height, roof height) sampled at
  the fragment, so there are no UV or colour varyings (4 samplers, 3 vec4 uniforms). Building chunks cast shadows
  only within the quality's `casterRange`. Clean fresh loads on WebGPU (medium, ultra) and WebGL.
- **For WP6b**: `scenery.setNight(level 0..1)` drives the lit-window emissive (seeded 20-55% share by style, warm /
  cool tints) and the lamp lens emissive. Lamp positions are `Track.city.props` of kind `"lamp"`; the head is
  `LAMP_HEIGHT` up and `LAMP_REACH` out along the prop heading. Traffic-light lenses are not emissive yet. The
  building-id raster is the pattern to copy for the baked lamp light map.
- **Test map** `city-test` (`src/maps/cityTest.ts`, 1.6 km: 90 degree corners at radius 16, a sweeper, one canal bridge,
  a park and a plaza). It is a dev map: `DEV_MAPS` / `ALL_MAPS` in `src/maps/index.ts`; `getMap` (URL flags, server,
  sandbox) finds it, the menu lists only `MAPS`. Unit map checks, placement hashes and lifecycle cover `ALL_MAPS`.
- **Benchmark** (WebGPU, medium, 15 s autopilot): city-test 31.1 fps avg, p95 39.3 ms, 621 draw calls; Pinewood
  31.0 fps, p95 40.5 ms, 1035 draw calls (same session; both near the preview pane's frame cap, so the fair
  comparison is the p95 and draw calls). The flyover camera stays >= 1.9 m from every building
  (`scripts/probes/flyoverClearance.ts`).
- Facade look: brick keeps its texture colour (brightness and a warm/cool shift per building); plaster is greyscale
  texture detail under a per-building palette colour (sand, cream, grey, terracotta, ochre, blue-grey). Windows have
  light or dark frames per building, stone sills (and lintels on brick), mullions, transoms, seeded blinds and a
  recess shadow; shopfronts show a lit interior, mullions and a plain coloured fascia (no text or logos).
- ~~Still open for the city maps: an urban HDR theme (WP5), windows cut at building corners (the grid is
  world-aligned).~~ Settled in WP7: corner windows fixed in the shader, the HDR kept (see WP7).

`CitySpec` (pure data):
```ts
interface CitySpec {
  grid: { originX: number; originZ: number; angle: number; cell: number };  // street grid the blocks align to
  sidewalk: number;                // metres from road edge to building line (about 4)
  districts: { rect: [number, number, number, number]; style: "towers" | "midrise" | "warehouse" | "oldtown"; heightRange: [number, number] }[];
  open?: { rect: [number, number, number, number]; kind: "park" | "plaza" }[];  // no buildings
  seed?: number;
}
```
- **Buildings** (`src/track/City.ts`, gameplay data like `Obstacles`):
  - Every grid cell becomes a block, cut into seeded lots.
  - A lot is dropped if any corner is closer than `sidewalk` to the road (`distanceToRoad`) or lies in an `open`
    rect. That way curves and diagonal boulevards carve the blocks naturally.
  - Each surviving lot is a `SolidObstacle` of kind `"building"` (box collider). It is identical headless and in the
    browser, and AI `Hazards` see it.
  - New `EXPECTED_PLACEMENT` entries cover it.
- **Blockades**: the drivable area is the road plus the sidewalk; `boundary.distance` is about `sidewalk + 1`.
  - Where the boundary contour cuts a side street (a grid line the route does not take), place a visible barricade
    (jersey barriers, a construction fence, a parked truck), so the invisible wall is never invisible.
  - The side street is drawn as paved ground for some 30 m beyond it, for depth.
  - `barriers` becomes `boolean | { from; to }[]` so canal edges and expressway sections get concrete barriers and
    city streets do not.
- **Surface**: `surface: "city"` means the terrain is paved (sidewalks count as asphalt) except parks.
  - Concrete sidewalk material, plus a raised 12 cm curb instead of rumble kerbs (a `TrackBuilder` kerb style).
  - Crosswalk and lane-line decals at the fake intersections.
- **Canals**: `terrain.channels` carve water channels (the existing `Water` shader). Bridges over them use the
  existing `bridges` ranges (deck structure, carved terrain).
- **Props**: all procedural and original, thin-instanced per 100 m chunk, decorative (no collider) unless behind the
  sidewalk line.
  - Streetlights (emissive heads, used at dusk), traffic lights at intersections, bollards, benches, trees in pits.
  - Parked cars use our own procedural car bodies.
- **Render**:
  - Building meshes are merged per chunk with a facade material: CC0 facade and concrete textures via
    `scripts/fetch-assets.mjs`, and a window grid from UVs with an emissive night mask.
  - Test the facade material on WebGPU (16-varying limit with PBR + CSM + SSAO; read the first validation
    warnings).
  - Tall buildings in CSM are the main cost: cap their shadow-caster distance per quality, and cull per chunk.
- **Theme**: a CC0 urban HDR (peak-clamped with `scripts/clamp-hdr.mjs`, sun measured with `hdr-sun.mjs`), golden
  hour or dusk, light shafts between buildings.
- **Done when**:
  - A city test map builds headless (colliders) and in the browser.
  - `lifecycle` has no leaks.
  - The `benchmark()` frame time on medium is within 15% of Pinewood.
  - The menu flyover does not clip into buildings.

## WP5: city map 1, "Canal Quarter" (about 2.4 km, medium)
A flat harbour district on a square grid, cut by two canals.
- **Squared-off streets**: 90 degree corners at radius 14 to 18 m. A grid of 120 m blocks gives straights of
  80 to 250 m.
- **Width**: 5 m alleys through the old town, 8 m avenues, a 10 m quay boulevard.
- **Curves**: the quay boulevard is a long sweeper (radius 180) along the harbour. There is a cobbled S-chicane through
  a plaza (an `open` plaza rect), and a roundabout-style 270 degree loop around a fountain.
- **Bridges**: two canal bridges.
  - A drawbridge jump: half the road width is a raised bascule leaf (a kicker), the other half a normal bridge.
    Jumping gives an air box; missing the landing means the canal, which counts as water damage and a respawn.
- **Items**: about 7 rows, the drawbridge air box, and a box inside the roundabout.
- **Blockades** at every side street. Concrete barriers along the canal edges.
- Golden-hour theme (low warm sun, long shadows down the streets).

**Status: done** (branch `claude/wp5-canal-quarter-21afb0`, `src/maps/canalQuarter.ts`). What landed:
- **Layout** (2306 m, `closureError` ~0, all derived from `CELL` = 130 m so it closes by construction): the west
  leg with the first canal bridge (0.6 m hump), the old-town S lane (2 x 60 degrees, R130) and the north alley; a
  north avenue with corner c1 (90 degrees, R18), a plaza S-chicane (R80, -20/+40/-20 degrees, `open` plaza rect) and
  the harbour corner c2 (90 degrees, R30: from 190 km/h an R18 corner ran most bots wide at its exit); the quay
  boulevard (310 m straight) into the harbour sweeper (90 degrees, R180) with the drawbridge on the quay; the south
  avenue; the fountain loop (R20 entry bend, 270 degrees at R30 round a fountain, R20 exit bend). Widths (half): 5 m
  alleys (lane and north; the west leg and its bridge stay 8 m, because a parapet end at the edge of a 5 m alley
  wrecked bots that strayed a metre), 8 m avenues, 10 m quay and sweeper.
  Districts: oldtown west, midrise centre, warehouses by the harbour. Items: 7 rows, the drawbridge air box, a box
  inside the fountain loop, 2 boost pads (loop exit, south avenue). Concrete `barriers` from 60 m into the quay
  to the end of the sweeper (none at the c2 exit, where bots run wide: a blunt barrier end there wrecked them; the
  old-town bridge has its parapets only).
- **Drawbridge** (canal 2 on the quay, lap ~1784): a half-road leaf (lateral -5.5, width 7, 8 m long, 1.4 m tall
  kicker with an air box) with a real deck gap (`RampSpec.gap` = 18 m): no road, collider or slab beside the leaf,
  so a short jump lands in the canal (water damage, respawn). The other half is a normal bridge deck, separated by a
  0.7 m divider wall. Bascule look of our own (tower, counterweight, rams, rest pier, `track/Ramps.ts`). Why half
  road and not the WP3 full-width rule: the jump is optional; a full-width gap would put every slow or damaged car
  (and every lap-1 pack car) in the canal. Design speed 30.5 m/s lands ~18 m past the gap end with no damage;
  18 m/s drops into the canal. Bots abandon the take below 0.85x design speed or within 30 m of the lip
  (`ai/Ramps.ts`). A car in the air over water has water depth 0 (`Car.ts`), so a clean jump never floods.
- **New toolkit pieces**: `RampSpec.gap` (cuts the ribbon, colliders, parapet, curbs and pillars on the gap side;
  `rampGap`/`inRampGap` in `rampFlight.ts`; `heightAt` skips the gap), `CitySpec.fountains` (a solid basin in
  `Track.obstacles` after the buildings, drawn by `CityGeometry`), the AI-line clearance check uses oriented boxes
  for buildings, and city maps get a looser offset-step/curvature-change limit in `unit: ai line` (squared corners).
- **Theme**: golden hour on the CC0 `hilly_terrain_01_puresky` sky (peak-clamped, sun measured, `HDR_LOOKS` entry).
- **Balance** (clean laps 63.05 / 65.25 / 62.60 / 65.30 s, spread 4.3%, Wasp fastest): a slow-corner city lap
  favours the light Wasp (top speed 180 km/h is no limit, its grip wins every 90-degree corner) and punishes Lance
  and Bulwark. The first draft (more squared corners, a zig-zag) was at 6-7%; it took a long quay, wider chicane and
  lane radii and a boost at the loop exit to get under 5%.
- **Benchmark** (WebGPU, medium, 20 s autopilot lap, same machine): Canal Quarter 31.0 fps avg / 769 draw calls,
  Pinewood 27.9 fps / 1029 draw calls.
- **For Skyline Loop (WP6)**: budget fast sections (straights over 250 m, sweepers) for at least ~40% of the lap or
  the balance spread breaks on a grid; derive every segment from one cell constant so `closureError` stays 0; a
  half-road ramp with `gap` works on any bridge range (keep the inner edge 2 m or more off the centreline, so a
  car on the centre line never hits the divider end); `unit: city layout (<map>)` runs the generic city checks per
  map. Keep barrier ends, parapet ends and parked sim dummies away from corner exits (bots with noise run 1-5 m
  past the line there); `ai: clean laps` catches it.
  (The WebGL water `view` error seen during WP5 was fixed on main in 77b8803.)

## WP6: city map 2, "Skyline Loop" (about 3 km, hard)
Downtown towers with an elevated expressway, as a figure eight.
- **Streets**: the grid section in the towers district, with a diagonal avenue cutting the grid at 45 degrees (two
  135 degree corners).
- **Expressway**:
  - A banked on-ramp spiral (270 degrees, bank 0.12) climbs to an elevated expressway (one long `bridges` range,
    about 350 m, 9 m clearance) that crosses the street section below (crossover).
  - Then a sweeping descent off-ramp back to street level.
- **Width**: narrow 5.5 m on the spiral, 9 m on the expressway.
- **Ramps**: a table ramp at the expressway's end for a downhill air box.
- **Items**: about 8 rows.
- Depends on WP3 (ramps) and the WP4 toolkit.
- Tunnels are out of scope (lighting and terrain cut); possible later.
- Runs at night: see WP6b.

**Status: done** (branch `claude/inspiring-bohr-7e8481`, `src/maps/skylineLoop.ts`). What landed:
- **Layout** (2856 m, closes by construction from `CELL` = 150 m): a cloverleaf figure eight. The on-ramp spiral (270
  degrees left, R55, 7 m half-width, bank 0.12; flat for its first 125 m, then climbing ~5.5%) circles a small park up to the
  expressway (9 m half-width, deck at 11 m), which crosses over the spiral's own feeder street (the crossover, 10 m clearance under the slab) and two side
  streets, then the elevated sweeper (90 degrees, R160) and the off-ramp south (a constant 2.5% grade through the kicker,
  then steeper; back at street level at the bridge end, ~240 m down). Below: corner c1 (R28, hard braking off the descent), the boulevard
  west (start line, 9 m), the diagonal avenue (two 45 degree bends at R60, i.e. two 135 degree corners, across a block and
  a crossing), corner c2 (R20), the zig-zag round one tower block (four 90 degree corners at R18, 6 m streets) and the
  feeder street north under the expressway. Fast half (expressway, sweeper, descent, boulevard) ~55% of the lap.
- **Elevated range**: one `bridges` range from 95 m into the spiral (still at street level) to the foot of the descent
  (~1.1 km of parapets, slab and pillars). Both ends sit at ground level on purpose: an earlier start 30 m before the
  spiral put a blunt parapet end on the racing line (an easy bot wrecked on it), and a raised start over an embankment
  let bots drop off its side. New `BridgeSpec.flare` (Skyline: 6.5 m over `TUNING.track.build.bridgeFlareLength` =
  30 m): the parapets start that much further out (beyond the 5 m boundary, so no gap is left outside them) and close
  in to the deck edge, so a car running wide meets a glancing wall, not the parapet's end (visual and collider). A flare
  needs the deck level with the ground: where the deck had already risen ~1 m, the strip between its edge and the flared
  parapet was a ditch bots dropped into and never left, so the spiral stays within 0.2 m of the street over the flare
  and the bank starts after it.
- **Spiral width**: planned 5.5 m half-width, built at the default 7: at 5.5 a bot overtaking into the spiral at 113 km/h
  hit the outer parapet and was rear-ended (a contact wreck, pack seed 4); at 6.5 the pack (no items) still had three
  cars below 20 km/h at once there. Its exit is already 9 m wide (an expert tracking out at 160 km/h met the parapet
  where the expressway's width began 30 m later).
- **Bridge floor**: new `TerrainSpec.bridgeFloor`: under a deck the terrain is never carved below it, so the low
  ends of the ramps do not dig a pit into the street (the old carve went `bridgeClearance` below any deck).
- **Expressway lamps** (`City.ts`): a bridge deck >= 4 m above the ground gets lamps on both parapets every 36 m,
  standing on the deck (prop `y` = road surface), skipped where another road passes underneath. They feed the baked light
  map like street lamps (the map is 2D, so their pools also fall on the ground under the deck; not noticeable at
  night). Low canal bridges are unchanged (placement hashes of the other maps unchanged).
- **`CitySpec.reach`** (default 150): the big lobe's middle blocks are up to ~300 m from the road and stayed empty (a dark
  hole downtown seen from the expressway); Skyline uses 200.
- **Ramp**: a kicker (5 m wide, 1.2 m, 2-7 m right of the centre line on the 18 m deck) at the top of the off-ramp with an
  air box over the downhill flight, not the planned table: a table only hops, so its "apex" air box sits 0.5 m above
  the table top and every car driving over the table collects it (`ramps: ... air box not collected from the road`
  caught it). A kicker straddling the centre line stopped the limit autopilot dead (Bulwark, 15 s descent), so it sits
  fully on one half: the right one, since out of the right-hand sweeper the racing line keeps left for c1 (on the left
  half an expert at ~188 km/h a metre off its line hopped it and landed past the grade change, `ai: human-likeness`).
- Items: 8 rows (spiral, expressway, sweeper, descent foot, boulevard, feeder, zig-zag, feeder before the crossover)
  plus the kicker air box; 2 boost pads (boulevard, zig-zag exit). Districts: towers inside the lobe and round the
  zig-zag, midrise elsewhere, warehouses east. Night theme copied from `city-test-night` (lit share 0.4).
- **Bots beside parapets** (`ai/HumanModel.ts`, `TrackLayout.bridges`): the human model's line errors kept 1.1 m from
  the road edge, fine beside a sidewalk but 0.1 m from a parapet; between bridge parapets (and `wallLeadM` = 60 m before
  them) they now keep `wallEdgeMargin` = 1.6 m (the line's own margin), with a look-ahead over 2 x `offsetBlendS`
  (the spiral's line swings to the inner parapet within 30 m and the error lags 0.6 s). Only bridge frames change, so
  maps without bridges drive as before.
- **Pack-race check** (`ai: pack race`): a car a weapon left at <= 10 HP that dies in a bump within 15 s counts as a
  weapon wreck, like one hit within 5 s (a Canal Quarter car shot down to 2 HP and bumped 6.7 s later was counted as a
  driving problem).
- **Hornet fix** (`weapons/HornetSwarm.ts`, `liveHornetTarget`): the swarm locks its cars at launch and ripples out
  over ~1 s; a lock shot down meanwhile now passes its remaining rockets to the next locked car still up (straight if
  none). Skyline's pack race (seed 4242) caught two micro-missiles launched at a wreck.
- **Balance** (limit autopilot clean laps striker / bulwark / wasp / lance): 80.20 / 83.10 / 79.60 / 82.50 s (spread 4.4%; under fire 95.6 / 95.4 / 96.2 / 98.1).
- **Benchmark** (WebGPU, medium, 15 s autopilot, visible pane): 33.3 fps avg, 1% low 21.4, 482 draw calls, 1.85 M triangles; Pinewood in the same pane 33.3 avg, 1% low 4.2, 1001 draw calls (the pane caps near 33 fps, so the averages tie).
- Known: lap-1 pack contacts at the spiral entry still cost cars health (no wrecks in the checks).
- Known: teleporting (debug API) onto the feeder at the crossover lands the car on the deck above; the 2D boundary
  leaves the corridor under the expressway drivable at street level (as under Pinewood's bridge): gates there are
  missed (height window), so it is no shortcut.

## WP6b: night lighting (Skyline Loop)
**Status: done** (branch `claude/wp6b-night-lighting-8f1abc`), developed on the dev map `city-test-night`
(`src/maps/cityTestNight.ts`: city-test's layout and buildings with a night theme, `?map=city-test-night`). Every night
path keys off `map.theme.night`; day maps build no extra light, define, sampler or mesh. What landed:
- **Light budget, measured** (WebGPU, this Mac): a lit PBR material binds 8 of the 12 allowed uniform buffers (uniforms,
  internals, scene, mesh, cascades0 + one per light: sun, fill, the old `explosionLight`); kerb / line / wheel-rim
  materials use 16 of 16 varyings on high/ultra (4 cascades + SSAO), road / terrain / facades 15. So night gets
  `NIGHT_LIGHT_SLOTS = 5` unshadowed dynamic lights (incl. `explosionLight`), created once and driven by intensity.
- **Clustered lights: ruled out.** Babylon 9.38's `ClusteredLightContainer` works on both engines (WebGL 2 needs float
  blending), and holds many lights in one buffer, but it adds `vViewDepth` to every PBR material: kerb / line / rim
  go to 17 varyings and the whole frame goes black (tested live on ultra). Usable only if a varying is freed first
  (e.g. the HDR environment is bound in SKYBOX_MODE and costs every material `vPositionUVW`; a CUBIC view would free it).
- **Theme** (`Environment.ts`, `PostProcessing.ts`, `Atmosphere.ts`, `TUNING.graphics.night`): CC0
  `kloppenheim_07_puresky` (overcast with urban sky glow, peak-clamped) as sky (dimmed to `skyLevel`) and a faint IBL
  (`envIntensity` 0.15); the sun is a weak cool moon (`moonIntensity`) that still casts the CSM; fill = `ambient`;
  exposure 1.5, bloom threshold 0.8 / weight 0.55, stronger vignette, no light shafts, no warm in-scattering, fog into
  dark blue-grey. `Environment.night` exposes the theme.
- **Baked lamp pools** (`src/track/lampLightMap.ts` pure + `unit:` check, `src/scenery/NightLightMap.ts` texture hub):
  every `"lamp"` prop rasterised at 0.5 m texels (1 m on low textures; RGBA8 sqrt-encoded, 3.6 MB on city-test-night,
  ~25 ms bake, cached per map). Sodium `night.lampColor` in oldtown / warehouse, LED white in midrise / towers; tight
  profile (5.5 m falloff, 14 m cutoff) so the 32 m lamp spacing leaves dark gaps. Sampled from `vPositionW` (no
  varyings, 1 sampler + 2 vec4) by `TrackShadingPlugin` (`TRACK_LAMPS`: road, terrain, kerbs, barriers, bridges,
  lines and stub paint in a new "lit" mode at 0.55 gain) and the facades (`CITY_NIGHT`: wash fading by 7.5 m).
- **City extras** (`CityRender`, `CityGeometry`, `CityFacadePlugin`): `setNight(1)` from the theme at build time
  (menu backdrop too); lit share from `windowLitShare`, warm / neutral / cool tints, ~3% flickering TV-blue windows,
  brighter shopfronts; lamp lenses emissive per district plus a soft additive cone + halo (fades 100-190 m); traffic
  signal lenses lit; 29 invented neon signs (glyph strips, blade, ring, arrow, bars) on corner lots near crossings;
  blinking red aviation lights on a roof mast of buildings >= 45 m.
- **Wet look** (night and `reflections !== "low"`, i.e. medium up): darker, glossier asphalt and city surface with
  noise puddles (lower roughness) so SSR and the car probe pick up lamps and neon. Cosmetic only.
- **Car and effect lights** (`src/effects/NightLights.ts`, browser only): `nightCarLights` headlight spots (45 m, 70
  deg) on the cars nearest the camera (view car first, 0.2 s crossfade); the rest of the slots an effect pool (at most
  4, priorities boom > launch > muzzle > exhaust hold, oldest recycled) that adopts `explosionLight` via
  `Particles.setFlashSink`; explosions, gatling muzzle flicker, launch flashes and the exhaust of the 2 nearest
  projectiles. Every car gets an additive fake light pool on the road (weaker under a real spot). `maxSimultaneousLights`
  of every material is raised to the light count. Headlight lenses x5 emissive, tail lights brighter, brake brighter.
  Presets: low 0 (3 lights in total: light map + emissive only), medium 2 (+3 effect), high/ultra 3 (+2 effect).
- **Readability**: item boxes brighter at night, hazards (oil sheen, spikes, mines, barrier) carry a faint self-lit
  share (`HazardFx`, per scene). HUD, minimap and the MISSILE warning read fine on the dark scene (unchanged).
- **Verified**: typecheck, lint, full `npm run sim` green (night is render only; placement hashes unchanged, new
  `city-test-night` entry). Fresh WebGPU ultra load with every night feature on: no validation warnings; WebGL 2 loads
  clean (its SSR streaks behind the car also show on day maps: pre-existing). Pinewood and day city-test unchanged.
  Benchmarks (WebGPU, 15 s autopilot, preview pane hidden so frames are throttled: indicative only): medium
  city-test-night 27.6 fps avg / p95 38.5 ms / 741 draw calls, Pinewood 16.3 / 40.8 / 1069, day city-test 43.8 / 37.6 /
  619. Re-measure with a visible pane.
- **For Skyline Loop (WP6)**: give the map `theme.night` (copy `cityTestNight.ts`: moon 0.1, ambient 0.05, the
  kloppenheim HDR, dark haze), lamps come from `city` props automatically. An expressway needs its own lamp props
  (or a `lampLightMap` source list extension); tune `LAMP_PEAK` / falloff there if its lamp spacing differs from 32 m.

The hard limit: real dynamic lights are expensive, and every extra light in a PBR material adds varyings and
uniforms. WebGPU allows only 16 inter-stage varyings, and PBR + CSM + SSAO are already near that. A street with
hundreds of lamps therefore can't use one real light per lamp. Plan: few real lights, plus baked and emissive tricks.

- **Theme contract**: `EnvironmentTheme.night?: { moonIntensity; ambient; lampColor; windowLitShare }`.
  - A CC0 night HDR, peak-clamped, used for the sky and a very dim IBL.
  - The sun light becomes a weak cool moon light that still casts CSM shadows.
  - Exposure and tonemapping are tuned for dark scenes.
- **Street lamp light pools (baked)**:
  - At track build time, rasterise every lamp's light falloff (and colour: sodium orange in old streets, cool white
    LED downtown) into a world-xz light-map texture covering the map, at about 0.5 m per texel.
  - `TrackShadingPlugin` (road, sidewalk, terrain) adds it as emissive-like irradiance, from the world position it
    already has. No new varyings.
  - Building facades sample the same map at their base for a lit-from-below falloff.
  - Lamp heads are emissive meshes with bloom, plus a soft cone glow (additive camera-facing quads, fading with
    fog).
- **Windows**:
  - The facade shader's window grid gets a seeded per-window lit/unlit mask: about 35% lit downtown, varied warm
    and cool tints, and a few flickering TV-blue windows.
  - Lobby floors are brighter. Rooftop aviation lights blink red on the towers.
  - All of this is emissive in the facade material, so it costs no light count.
- **Neon and signage**: emissive panels with our own invented names and shapes (no real brands). They are bloom
  sources and sit near intersections.
- **Car lights**:
  - Car-body headlight and tail-light meshes go emissive at night; brake lights get brighter on brake input.
  - The player car gets one real spot light (headlights, shadowless or low-res shadow). The nearest 2 to 3 other cars
    get spot lights by distance to the camera; the rest show only emissive lenses plus a fake light pool decal
    projected on the road.
  - The headlight light count is capped per quality preset (`GraphicsConfig`: `nightCarLights` 0..4).
- **Weapons and effects**: muzzle flashes, missile exhaust and explosions get short-lived point lights from a small
  pool (at most 4, the oldest recycled).
  - These matter much more at night: an explosion should light the street.
  - The rest use the existing emissive particles, with more bloom.
- **Wet look (optional, high/ultra)**: lower road roughness and puddle patches from a noise mask, so SSR and the
  reflection probe pick up lamp and neon reflections. This is the biggest visual win at night; it is cosmetic only,
  with no grip change.
- **Evaluate first**: if Babylon 9's clustered light container works on both WebGPU and WebGL 2 within the varying
  budget, use it for the effect lights and lamps near the camera instead of the pool. The baked light map remains
  either way for distant streets and low presets.
- **HUD/readability**: check that the missile warning, the item boxes (brighter emissive at night), the hazards
  (oil, spikes, mines need a faint emissive edge or reflector so they read in the dark) and the minimap still read.
- **Done when**:
  - A fresh WebGPU load has no validation warnings with every night feature on.
  - `benchmark()` on medium is within 15% of Pinewood; the low preset uses the light map plus emissive only.
  - Screenshots: street level, expressway, an explosion lighting a street, headlights in an alley.

## WP7: integration and verification
- Register the maps in `src/maps/index.ts`, with menu cards and blurbs.
- `npm run sim`:
  - unit placement checks
  - `ai:` pace/clean laps on both city maps (tight corners and narrow alleys are new for the line and recovery)
  - `balance:` spread at most 5%, `cars:`, `ramps:`, `perf:` with every item active and 8 bots on Skyline Loop
- `npm run netsim` with an online race on a city map.
- Browser: WebGPU and WebGL fresh loads with no validation warnings, screenshots of each new feature, and
  `benchmark()` on each new map.
- Docs: `CLAUDE.md` status and layout, `docs/AI.md` (ramps, city), `docs/WEAPONS.md` (item rows and density).

**Status: done** (branch `claude/wp7-integration-872610`). What was checked, changed and decided:
- **Menu:** both city maps are in `MAPS` with cards (track preview, difficulty badge, blurb, lap length) and the
  generic flyover backdrop (Canal Quarter golden hour, Skyline Loop at night with `setNight(1)`); nothing to add.
- **New checks:** `perf: bot cost with every item kind active (8 bots, skyline-loop, 20 s)` (0.033 ms per bot per tick,
  whole sim tick 0.50 ms; Pinewood 0.034 / 0.54); `scenarios/online/city-race.json` (netsim: an idle client on a 60 ms
  link plus three hard server bots on Skyline Loop: bots past gate 2 without wrecks, replica error 0.01 m, 30
  snapshots/s, <= 1 skipped server tick; 3 of 3 runs green). An autopilot client at 60 km/h was tried first: a hard bot
  sometimes stayed behind it for the whole 30 s in the narrow streets (an AI follow limit, docs/AI.md "Known limits"),
  so the client is parked like `server-bots`. `unit: teleport height at road crossovers`.
- **Skyline spiral entry (fixed, AI):** the lap-1 "contacts" were mostly solo hits on the flared inner parapet at lap
  ~1290-1340 m (no car within 6.5 m, so the contact metric missed them; 60-77 HP each, on every lap): the line swings
  from +5.4 to -5.3 m in ~75 m there and a traffic offset (overtake / avoid) kept through the swing commanded -6.2..-6.6 m
  on a 7 m road. `Tactics` now clamps the traffic offset beside parapets like the human model's own errors (line +
  human + traffic inside `wallEdgeMargin`, look-ahead 2 x `offsetBlendS`; `HumanModel.wallLimits`). Non-weapon HP lost
  in the spiral window per 3-lap 8-bot race: 150-214 -> 0-5 (6 probe races, `scripts/probes/aiPackDamage.ts`); lap-1
  car-contact HP 129 / 38 / 57 -> 0 on the worst seeds. Only maps with `bridges` change (Skyline, Pinewood); the map and
  its lap refs / placement hash are unchanged. Not fixed (documented in docs/AI.md): a pass on the outside at the end of
  the elevated sweeper (~2226 m) can still reach the left parapet at ~170 km/h; brushes 0.4-2 m off the road at the
  boulevard start.
- **Lamp glow (toned down):** halo discs smaller and fainter (centre alpha 0.5 -> 0.4, mid ring 0.16 at 0.8 m -> 0.08
  at 0.55 m, edge 2.1 -> 1.4 m), material alpha 0.45 -> 0.3, and the cone down to the ground removed: against the night
  sky (expressway lamps) it read as a solid brown triangle under every head even at 4% vertex alpha; the baked light
  map draws the pool anyway. Checked in night screenshots (street, expressway, kicker).
- **Debug teleport at the crossover (fixed):** `DebugApi.teleportCar` uses `track/roadLevel.ts` `placementHeight`: of
  the centreline points within half-width + 6 m, the one best aligned with the heading gives `nearY` for `heightAt`.
  Browser: under Skyline's expressway the car lands at y 0.87 (street), along the deck at 11.1. Other x/z placements
  were reviewed: hazards, night lights and the sandbox pick already pass a height; scenery placement uses terrain.
- **Loosened checks, reviewed and kept:** blockade coverage skipping samples within 2.75 m (not 2.5) of a building is
  sampling tolerance (the check walks the contour at another phase than the layout; a 0.25 m band at a facade cannot
  hide a gap a car fits through, the boundary is closed either way). The pack-race rule that a car a weapon left at
  <= 10 HP that dies in a bump within 15 s is a weapon wreck is fair: at 10 HP any contact wrecks, the weapon decided it.
- **`ai: human-likeness` margin:** the at-limit item was "lap-to-lap spread > 0" per seed (medium test-oval seed 0 sat
  at < 0.001%). Replaced by "the largest spread over the 3 seeds >= 0.01%" per difficulty and map: the tightest group,
  expert Sunset Canyon, is 0.049% on all seeds (~5x margin). Steer flips on straights peak at 1.90/s (limit 2,
  medium Pinewood seed 0): unchanged, deterministic, noted.
- **Weapon wreck rate (measured, `TUNING.weapons` unchanged):** see the pack table below; WP2's analysis stands (the expected-cost model
  assumes ~4 attacks per car per lap, the bots reach ~1.5; contact wrecks stay 0). City maps run 3-7 wrecks per 8-car
  3-lap race (mean 4.7, ~0.6 per car), the same range as Pinewood / Canyon (2-6, mean 4.7); a wreck costs 10-13 s on the
  city maps (`balance:` wreck cost) against ~8 s on the open maps. Next levers if playtests find it too
  heavy: `TUNING.pickup.respawnTime`, then Gatling damage.
- **Windows at building corners (fixed):** the facade shader reads the building-id raster at both side edges of the
  window cell (same inward step as the wall's own read); unless both are still this building, the cell draws no
  window, shopfront or frame (beyond the far fade the average coverage stays). 2 texture reads, no varyings, no
  uniforms; WebGPU and WebGL clean.
- **Urban HDR (decided: keep):** Canal Quarter uses the `hilly_terrain_01_puresky` HDR: a pure sky with no ground in
  the image, so nothing rural shows behind the buildings, and the golden-hour sun reads right. An urban HDR would add an
  asset, a new sun alignment and IBL retune for no visible gain.
- **Browser:** fresh loads of all five maps on WebGPU ultra, WebGL medium and WebGL ultra: no console errors, no WebGPU
  validation warnings, no shader errors (the preview pane was hidden, so WebGL shader compiles took 20-40 s on first
  load; nothing failed). Screenshots: Pinewood item row, taper chevrons, table, kicker with air box; Canal Quarter
  drawbridge and facade corners; Skyline street, expressway, spiral row and kicker with the new halos.
- **Benchmark** (`benchmark(15)`, WebGPU, medium, autopilot lap, visible pane, 120 Hz display, same session):

  | Map | avg fps | 1% low | p95 ms | draw calls | triangles |
  |---|---|---|---|---|---|
  | Pinewood Ridge | 81.0 | 55.1 | 16.1 | 994 | 2.39 M |
  | Canal Quarter | 118.1 | 70.2 | 12.5 | 702 | 2.49 M |
  | Skyline Loop (night) | 120.0 (vsync cap) | 53.8 | 11.1 | 482 | 1.85 M |

  Both city maps beat Pinewood on average and p95 (the night map's extra lights included); Skyline's 1% low is at
  Pinewood's level.
- **`npm run netsim`: 28/28** (incl. `city-race`). typecheck and lint clean (Prettier was already failing on several
  files at HEAD; only new files were formatted).
- **`npm run sim`: 305/305, lifecycle 21/21.** Balance clean laps (striker / bulwark / wasp / lance, s): Pinewood 70.70 /
  73.25 / 72.05 / 71.30 (3.6%), Canyon 71.75 / 74.60 / 74.20 / 71.10 (4.9%), Canal Quarter 63.05 / 65.25 / 62.60 /
  65.30 (4.3%), Skyline 80.20 / 83.10 / 79.60 / 82.50 (4.4%). `ai: clean laps` on both city maps: 0 hits, no wreck, 0%
  off-road for every difficulty and seed. Pack races (8 bots, 3 laps, seeds 4242 / 3 / 4):

  | Map | Overtakes | Contacts | Wrecks (weapon / car contact) | Items picked | Shots |
  |---|---|---|---|---|---|
  | Pinewood Ridge | 13 / 11 / 12 | 0 / 2 / 3 | 4 / 6 / 2 (all weapon, 0 contact) | 33 / 32 / 19 | 47 / 41 / 29 |
  | Sunset Canyon | 12 / 15 / 9 | 1 / 2 / 8 | 6 / 6 / 4 (6 / 5 / 4 weapon, 0 contact) | 27 / 36 / 29 | 22 / 57 / 61 |
  | Canal Quarter | 11 / 10 / 15 | 0 / 1 / 0 | 4 / 4 / 4 (3 / 3 / 4 weapon, 0 contact) | 34 / 20 / 27 | 43 / 23 / 35 |
  | Skyline Loop | 12 / 6 / 11 | 0 / 2 / 2 | 6 / 3 / 7 (5 / 2 / 7 weapon, 0 contact) | 27 / 26 / 37 | 32 / 26 / 60 |

  Before WP7 Skyline had 7 / 3 / 9 wrecks and the no-items control one solo wreck; now the control has 0 contacts, 0
  wrecks and pile-up 0. Wrecks that are neither weapon nor contact (1 per race at most) are solo hits.

## Order and parallelism
1. Contracts commit (lead).
2. WP1, WP2 and WP4 can run in parallel (separate files: maps/roadDsl, pickups, track/City + scenery).
3. WP3 after WP2 (air boxes use `height`).
4. WP5 after WP3 and WP4; WP6 after WP5 (it reuses its tuning of the city look). The WP6b light-map baker and
   the window mask can start alongside WP5, because they only need the WP4 lamp and facade data.
5. WP7 last.

Following the project's working pattern: implementers on cheaper subagents per WP, the lead reviews, runs the
sim and browser checks, and owns the contracts.

## Decisions (confirmed 2026-12-06)
- **Test oval**: its width and items stay unchanged as the scenario baseline. It gets only the single test kicker,
  placed off the racing line, so the slice scenarios stay valid.
- **Item density**: about one row per 400 m, as planned.
- **Ramps**: only where they fit naturally (Pinewood x2, Canyon x1, oval x1 for testing, the two city set pieces).
  No ramp is added just to have one.
- **City maps**: both. Canal Quarter is golden hour. Skyline Loop is a **night race** with lamp, window and
  headlight lighting (WP6b).
