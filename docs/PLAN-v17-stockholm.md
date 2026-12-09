# v17: Stockholm (a real city map)

Status: done (v0.16.0, 2026-12-09).

Goal: a sixth menu map that is recognisably **central Stockholm**: the real street layout, real coastlines and real
building footprints, scaled down so a lap plays like the other maps, with the important buildings modelled by hand.

## Route

Driven clockwise overall, every waypoint a real street centreline from OpenStreetMap (`STOCKHOLM_ROUTE`):

1. Start on **Hantverkargatan** in front of **Stadshuset** (City Hall), west; right up **Serafimergränd** and
   **Kungsbro strand** along Klara sjö.
2. Right over **Kungsbron** (over the canal and the rail yard; only the small bridge hump, the first 3.5 m one was removed: see Balance) into Norrmalm, right down **Vasagatan** past
   **Vasaplan** and **Centralstationen**, left along **Klarabergsgatan** past **Klara kyrka**.
3. Right down **Drottninggatan**, the long straight to the water, over **Riksbron**, *through* **Riksdagshuset** on
   Riksgatan (under the arch) and over **Stallbron** into Gamla Stan.
4. Left along **Slottskajen** under the **Royal Palace**, right down **Skeppsbron** (the long curving quay), round
   **Slussplan**, west along **Munkbroleden** and up the west quay past **Riddarhuset** (Riddarholmskyrkan across the water).
5. Over **Vasabron** to Norrmalm at **Rosenbad**, west along **Tegelbacken**, over **Stadshusbron** to the start.

Real length ~4.8 km; at **0.55 plan scale** the lap is **2.63 km** (Canal Quarter 2.34, Skyline 2.9). Heights are
scaled by 0.75 (taller than the plan scale, so the streets keep a city feel).

## Data pipeline (`scripts/stockholm-osm.mjs`)

- `fetch`: six OSM API tiles (bbox 59.3195-59.3345 N, 18.044-18.080 E) into `.cache/osm-stockholm/` (gitignored).
- `build`: writes `src/maps/stockholmData.ts` (generated, ODbL derived database, attribution in the header):
  - **land**: OSM island outlines (Kungsholmen, Stadsholmen, Riddarholmen, Helgeandsholmen, Strömsborg, Skeppsholmen),
    Norrmalm stitched from the Mälaren shoreline + coastline ways, Södermalm closed round the south; clipped to the
    terrain square, simplified (Douglas-Peucker 1.2 m). Everything else is water.
  - **footprints**: every OSM building within 150 m (real) of the route, as minimum-area oriented rectangles (low-fill
    L / bent outlines split into 2-4 slabs), height from `height` / `building:levels` (default 5 levels in Gamla Stan,
    6 elsewhere, 3.3 m each), style oldtown (Gamla Stan islands) / midrise / warehouse / towers.
  - **landmarks**: the OSM outline of each landmark fitted to an oriented box, turned so the model's front faces the
    right way (Riksdagshuset: framed on Riksgatan so the road runs through its passage).
- Projection: equirectangular metres from 59.327 N 18.062 E, game x = east, z = north.

## Engine work

- `TerrainSpec.land`: water from coastline polygons (scanline land mask + signed edge distance, 2 m steep quay), quay
  walls along shores near the road.
- `CitySpec.footprints`: explicit buildings, trimmed back to the sidewalk line like grid lots, deduplicated, dropped in
  water / on landmarks.
- `CitySpec.landmarks` + `src/track/landmarks.ts` (pure collider boxes) + `src/scenery/Landmarks.ts` (meshes): Stadshuset
  (tower with the Three Crowns), Rosenbad, Riksdagshuset (with the Riksgatan arch), the Royal Palace, Storkyrkan,
  Riddarhuset (säteritak roof), Riddarholmskyrkan (cast-iron openwork spire), Tyska kyrkan, Centralstationen, Klara kyrka.
- `CitySpec.palette: "stockholm"`: warm Gamla Stan plaster (ochre, saffron, rust, salmon, cream), Norrmalm buff / cream /
  grey and some brick, copper and black tin roofs.
- `roadDsl.filletPolyline` / `nearestArc`: a road from a real polyline with a fillet radius per corner; placements by
  world position. Bridges are found where the route crosses water (`waterCrossings`) and get a small hump.
- `BoundarySpec.wallWater`: on Stockholm water is outside the drivable area, so the boundary wall follows the quays
  (railings drawn by the city blockades), except beside a bridge deck, where the parapets wall it. The boundary field
  stays continuous across the shore (road nodes give their depth), so the wall never lands on the asphalt.
- Quay setback (`QUAY_SETBACK` 5 m): the ground within 5 m of a road edge off the bridges is always land (a quayside
  sidewalk), so the shore and its wall stay clear of the road.
- Racing line: `BridgeSpec.lineMargin` (Stockholm: 1 m on every bridge) keeps the line further from the parapets where a
  corner runs straight onto a bridge (Vasabron S onto Vasabron). Other maps are unchanged.
- Route clean-up: kinks under 4 degrees are OSM digitising noise (Drottninggatan - Riksgatan zigzags by 1-3 degrees);
  those points move onto their neighbours' chord before filleting, so the street runs straight and bots do not weave.
- AI checks: the straight-chatter metric (`ai: human-likeness`) counts only straight runs of 30 m or more and starts the
  steer side afresh on each (it used to count the sign change between a right-hand straight and a left-hand one, made in
  the bend); the outside-margin apex check exempts a corner entered within 100 m of an opposite bend when the line
  cannot reach the margin (Klarabergsgatan - Drottninggatan, like an S).
  The steer-rate check skips recovery manoeuvres (an easy bot that ran off the road and reversed out snapped the wheel).
- No width taper inside a corner: the Serafimergränd narrowing starts 45 m after its corner (a barrier dropped at the exit
  left a 3 m gap; an 8-bot pack queued 10 s behind the bot wedged in it) and Skeppsbron stays wide through the Slussplan
  corner, the open square (a pack bot avoiding a wide car in the taper braked to a stop).
- Audio: a Stockholm music style (G minor synth-pop, 124 bpm), day-city ambience.

## Checks

- `npm run sim`: unit suites for land mask, fillet, footprints, landmark boxes; city layout checks on stockholm; AI pace
  references and the class balance on stockholm (clean-lap spread <= 5%); budget (draw calls / triangles / textures per
  preset, `TUNING.perfBudgetByMap.stockholm`).
- Browser: WebGPU and WebGL, `__game.perfSweep`, `benchmark`, `passTimes`, `perfCounters` (no compiles after
  raceReady), load profile.

## Performance

### Balance and AI (headless)

The first route (tight 15-22 m junction radii, short straights) gave a clean-lap spread of 6.9%: the Lance never reached its
top speed, the Wasp won every corner. Fixes: the quay runs (Skeppsbron, Munkbroleden) and the Norrmalm / Kungsholmen
kinks sweep as wide as the real street lines allow (the fillet shrinks a radius to its legs), the junctions open to 28 m,
and five boost pads sit at the exits of slow corners onto the long runs. A 3.5 m Kungsbron hump launched the Lance into a
building and later snapped the Wasp on its crest: removed; bridge humps are 0.6 / 1.2 m.

| class | striker | bulwark | wasp | lance |
|---|---|---|---|---|
| limit-autopilot clean lap (s) | 79.00 | 81.30 | 78.00 | 81.80 |

Spread 4.9% (<= 5%), under-fire spread 3.9% (<= 6%). Expert bots lap in 62.9-65.0 s, clean (no recovery) on every
class and seed: before the water wall, the quay setback, the continuous boundary field and the bridge margin they
drowned at Slottskajen, scraped a shore wall standing on the road at Munkbroleden and Vasabron S, and hit the Vasabron
parapet.

### Render cost

Headless budget (`budget: stockholm`, medium / high): 0 scenery instances, 48 city meshes (47 when the budget row was set), 337 buildings (footprints +
landmark boxes), 500k terrain triangles (1000 m at 501 vertices), 108 / 118 shadow casters. Budget row = x 1.05.

Browser, WebGPU, 7 medium bots, `__game.perfSweep` (2026-12-09; the pane was hidden, so frame rates were throttled and
are not comparable, per-pass CPU times and counters are):

| map | main render (ms) | draw calls | triangles | mirror | probe | shadow | atmo depth | load (ms) | longest load task | compiles after ready |
|---|---|---|---|---|---|---|---|---|---|---|
| Stockholm | 23.2 | 1290 | 3.40 M | 2.5 | 1.8 | 2.8 | 1.6 | 3373 | 309 | 0 |
| Canal Quarter | 24.6 | 1241 | 3.24 M | 2.0 | 2.1 | 2.4 | 1.9 | 3549 | 331 | 0 |
| Skyline Loop | 24.4 | 1151 | 1.93 M | none | 2.0 | 2.3 | 2.5 | 3585 | 273 | 0 |

Stockholm sits with the other city maps (draw calls 1.04x Canal Quarter, inside the ~1.15x-of-median rule). What kept it
there: the ten landmarks are one merged mesh per surface class each (51 meshes, ~15.5k triangles in all, window glass
culled beyond ~480 m, distance culling shared with the city chunks); footprints are box buildings like the grid lots, the
same facade material; no foliage scenery. No new materials, compiles or dirty prepares after raceReady, no manifest
misses, and no WebGPU validation warnings (the landmark surface plugin adds no varyings).
