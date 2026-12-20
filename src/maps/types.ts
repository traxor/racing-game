// Map data contracts. A map is pure data: no Babylon objects, no DOM. Track/terrain/scenery code
// turns it into a scene. Units and heading conventions: see src/types.ts.

/** One spline control point of the track centreline (closed loop, driven in list order). */
export interface ControlPoint {
  x: number;
  /** Road surface height, metres. */
  y: number;
  z: number;
  /** Road half-width here, metres (interpolated). Default: MapDefinition.halfWidth. */
  halfWidth?: number;
  /** Bank angle, radians: + lowers the road's right edge (banked for a right-hand turn),
   *  - lowers the left edge. Interpolated. Default 0. */
  bank?: number;
}

/** A place on the track given relative to the centreline. */
export interface TrackPlacement {
  /** Arc length from the start line along the driving direction, metres. */
  distance: number;
  /** Lateral offset from the centreline, metres, + = right of the driving direction. */
  lateral: number;
  /** Heading relative to the driving direction, radians. Default 0. */
  headingOffset?: number;
  /** Height above the road surface, metres (air boxes over a ramp's flight path). Default 0. */
  height?: number;
  /** v31 WP4b: the id of a `MapDefinition.branches` entry. `distance` is then the MAIN lap distance (inside the
   *  branch's [from, to]) and the spot lies at the same fraction of the branch. Default: the main road. */
  branch?: string;
}

/** A marked post (MapDefinition.posts): `distance` / `lateral` as a TrackPlacement, optional collider size in metres. */
export interface PostSpec extends TrackPlacement {
  radius?: number;
  height?: number;
}

/** Surface looks of a set piece (scenery/SetPieces.ts: one merged mesh and one PBR material per look). */
export type SetPieceMaterial =
  | "wood"
  | "darkWood"
  | "stone"
  | "plaster"
  | "roofRed"
  | "roofTin"
  | "steel"
  | "rust"
  | "concrete"
  | "gravel"
  | "paint"
  /** Window panes: dark, glossy (reflects the sky). */
  | "glass"
  /** Painted trim: window frames, door frames, sills. */
  | "trim"
  /** The inside of a tunnel mouth, darker with depth: stone in less and less light (shade1 to shade4), then near black. */
  | "shade1"
  | "shade2"
  | "shade3"
  | "shade4"
  | "soot";

/**
 * A hand-placed prop of a map (`MapDefinition.setPieces`: a mining town, a trestle, a station, the stubs of a broken bridge ...), in
 * world metres. Boxes and cylinders may be `solid` (a static collider cars hit, seen by the bots); everything else is only drawn.
 * `y` is the height of the base above the ground at the piece's centre (default 0) unless `abs` is set (then world height).
 * Heading follows the cars' convention (0 = +Z, positive turns to +X).
 */
export type SetPieceSpec =
  | {
      kind: "box";
      x: number;
      z: number;
      y?: number;
      abs?: boolean;
      w: number;
      h: number;
      d: number;
      heading?: number;
      mat: SetPieceMaterial;
      solid?: boolean;
    }
  /** A prism roof: ridge along the depth, `w` x `d` footprint, `h` high. */
  | {
      kind: "gable";
      x: number;
      z: number;
      y?: number;
      abs?: boolean;
      w: number;
      d: number;
      h: number;
      heading?: number;
      mat: SetPieceMaterial;
    }
  /** A vertical cylinder, or a cone frustum when `rTop` differs from `r`. */
  | {
      kind: "cylinder";
      x: number;
      z: number;
      y?: number;
      abs?: boolean;
      r: number;
      rTop?: number;
      h: number;
      mat: SetPieceMaterial;
      solid?: boolean;
      sides?: number;
    }
  /** A square-section beam between two world points. */
  | {
      kind: "beam";
      from: [number, number, number];
      to: [number, number, number];
      w: number;
      mat: SetPieceMaterial;
      solid?: boolean;
    }
  /** A flat ribbon along a polyline on the ground (`lift` metres above it): a rail bed, a platform, a plank crossing. */
  | { kind: "strip"; line: [number, number][]; width: number; lift?: number; mat: SetPieceMaterial }
  /** Cross ties along a polyline (`every` metres), each `len` x `w` x `h`. */
  | {
      kind: "ties";
      line: [number, number][];
      every: number;
      len: number;
      w: number;
      h: number;
      lift?: number;
      mat: SetPieceMaterial;
    };

/** A corridor scenery keeps out of (a railway line, a station yard): `halfWidth` metres either side of the polyline. */
export interface SceneryClearSpec {
  line: [number, number][];
  halfWidth: number;
}

/** A row of item boxes across the road. Track expands it into `pickupSpots`, boxes left to right. */
export interface ItemRow {
  /** Arc distance from the start line, metres. */
  distance: number;
  /** Boxes in the row, 1..5. */
  count: number;
  /** Lateral metres between neighbouring boxes. Default TUNING.pickup.rowSpacing. */
  spacing?: number;
  /** Lateral offset of the row's centre, + = right. Default 0. */
  lateral?: number;
  /** v31 WP4b: the row lies on this branch (`distance` is the mapped main lap distance). Default: the main road. */
  branch?: string;
}

/** A jump ramp on the road, aligned with the road frame at `distance` (docs/PLAN-v3-maps.md, WP3). */
export interface RampSpec {
  /** Arc distance of the lip (the ramp's highest edge), metres from the start line. */
  distance: number;
  /** Lateral offset of the ramp's centre, + = right. */
  lateral: number;
  /** Width across the road, metres. */
  width: number;
  /** Run-up length along the road (before the lip), metres. */
  length: number;
  /** Lip height above the road surface, metres. Take-off angle = atan(height / length). */
  height: number;
  /** "kicker": a wedge that launches. "table": run-up, flat top `top` m long, then a down slope as long as the run-up. */
  kind: "kicker" | "table";
  /** Table only: flat top length, metres. Default TUNING.ramps.tableTop. */
  top?: number;
  /** Put an item box at the flight apex for TUNING.ramps.designSpeed. Default false. */
  airBox?: boolean;
  /** Kicker only: a drawbridge leaf. For `gap` metres past the lip the road has no deck on the ramp's side (from the
   *  leaf's inner edge to the road edge; a low divider wall runs along the inner edge), so a short jump lands in the
   *  water below. Default 0 (no gap). */
  gap?: number;
  /** v31: a kicker that exists only while its mandatory jump is enabled (a bascule's half-raised state): its collider and look
   *  are off and the road is flush while the jump is off (`Track.setRampActive`, switched with the jump). Default false. */
  whileJump?: boolean;
  /** v31 WP4b: the ramp stands on this branch (`distance` is the mapped main lap distance). Default: the main road. */
  branch?: string;
}

/**
 * A mandatory jump (docs/PLAN-v31-maps.md section 2): the road has NO deck for `gap` metres past a kicker's lip (the road
 * ribbon, its collider, edge lines, kerbs and barriers are absent; the terrain is cut away under it). The gap must be
 * cleared by flying over it; a car that enters the fall zone below it is wrecked ("fell") and respawns a full run-up
 * before the lip with spawn protection. The road must be straight over the run-up, the gap and the landing.
 * The kicker is a `kind: "kicker"` ramp that spans the road width, and has no `gap` of its own.
 */
export interface MandatoryJumpSpec {
  /** Unique id (`__game.jumps()`, `Jumps.setEnabled`). */
  id: string;
  /** Index into `MapDefinition.ramps` of the kicker whose lip starts the gap. */
  kicker: number;
  /** Optional index of a ramp on the far side (a landing ramp / table): kept inside the landing zone, no items there. */
  landing?: number;
  /** Length of the gap along the road past the lip, metres. */
  gap: number;
  /** Run-up before the kicker, metres (>= TUNING.world.jump.minRunUpM). Default minRunUpM. */
  runUp?: number;
  /** Conditional jump (a world event, e.g. a bascule bridge, opens and closes it): starts disabled and is switched with
   *  `Jumps.setEnabled`. A disabled jump has no launch assist, no fall zone and no bot floor speed; its deck (if any) is the
   *  world event's business. Default false (always on). */
  conditional?: boolean;
}

/** A box or capsule volume that pushes cars (and missiles, smoke, oil) along a direction (docs/PLAN-v31-maps.md section 6). */
export interface ForceZoneSpec {
  id: string;
  /** Placement of the volume's centre on the road frame at `distance` (lateral + = right); `y` = metres above the road. */
  distance: number;
  lateral: number;
  y: number;
  /** "box": half extents `size` = [along, across, up] in the road frame. "capsule": the axis (`axis`, default "across") has
   *  half length `size[0]` and the radius is `size[1]`. */
  shape: "box" | "capsule";
  size: [number, number, number];
  axis?: "along" | "across" | "up";
  /** Direction of the push in the road frame [along, right, up] (normalised on load). Upward vents: [0, 0, 1]. */
  direction: [number, number, number];
  /** Push pressure in N per m^2 of the car's frontal area at full strength (acceleration = strength x area / mass). */
  strength: number;
  /** Duty cycle in seconds from the race start: on for `onFraction` of every `period`, starting at `offset`. Omit: always on. */
  duty?: { period: number; offset?: number; onFraction: number; gust?: boolean };
  /** Strength is set from outside (`ForceZones.setLevel(id, 0..1)`: a world event, an aircraft spooling up); `duty` is ignored. */
  external?: boolean;
  /** Feedback look: "jet" (hot shimmer + blowing grit), "steam" (white plume), "wind" (streaks). Default "wind". */
  look?: "jet" | "steam" | "wind";
}

/** Axis-aligned world rectangle [minX, minZ, maxX, maxZ], metres. */
export type WorldRect = [number, number, number, number];

/** City maps: buildings fill the street grid's blocks wherever they clear the road and sidewalk (WP4). */
export interface CitySpec {
  /** Street grid the blocks align to: origin, rotation (radians, about +Y) and block pitch (metres). */
  grid: { originX: number; originZ: number; angle: number; cell: number };
  /** Metres from the road edge to the building line. */
  sidewalk: number;
  /** Building styles by area; the first rect containing a lot's centre wins. */
  districts: {
    rect: WorldRect;
    style: "towers" | "midrise" | "warehouse" | "oldtown";
    heightRange: [number, number];
  }[];
  /** Areas kept free of buildings. */
  open?: { rect: WorldRect; kind: "park" | "plaza" }[];
  /** Fountains (world x/z, basin radius in metres): a solid round basin with a centre column, e.g. inside a loop. */
  fountains?: { x: number; z: number; radius: number }[];
  /** Lots further than this from the road (nearest outline point) are not built, metres. Default 150; raise it when
   *  the route encloses blocks further from it than that (no empty hole in the middle of a lobe). */
  reach?: number;
  /** Seeded grid lots are never built over water (terrain below the water level at the centre or a corner): a river or a harbour
   *  stays open beside a bridge. Default false (the older maps keep their placement). */
  lotsDry?: boolean;
  /** Rows of street trees along arc ranges (lap distances): one tree every `spacing` metres (default 14) on the `side` of the road
   *  (+1 right, -1 left), on the pavement. Only the London palette draws them (an Embankment's planes). */
  treeRows?: { from: number; to: number; side: 1 | -1; spacing?: number }[];
  /** Side-street stubs (asphalt rectangles with a traffic light at each unbacked grid street mouth along the boundary).
   *  Default true; false for a map whose streets are not the grid (Stockholm): the boundary blockades are all railings,
   *  and no traffic lights. */
  streetStubs?: boolean;
  /** Placement seed. Default: hash of the map id. */
  seed?: number;
  /** Explicit building footprints (a city traced from real map data, Stockholm): placed as given, in addition to the
   *  grid fill (a map with footprints usually has no districts, so no grid fill). Each footprint is trimmed to the
   *  sidewalk line like a grid lot (faces pulled back), dropped when it would shrink below the minimum lot or overlaps
   *  a landmark, an open rect or a canal. */
  footprints?: CityFootprint[];
  /** Hand-modelled landmark buildings (src/track/landmarks.ts colliders, src/scenery/Landmarks.ts meshes). */
  landmarks?: LandmarkSpec[];
  /** Facade colour palette of the generic buildings. Default "default". "stockholm": warm plaster (ochre, saffron,
   *  rust red, salmon, cream) in the old town, cream / grey / buff plaster and some brick elsewhere, copper and black
   *  tin roofs. */
  palette?: "default" | "stockholm" | "newyork" | "london";
  /** v31 Container Port: stacks of shipping containers (solid, AI-aware boxes) and the harbour decor (cranes, ships). */
  containers?: CityContainers;
}

/** Colour family of a block of containers (original colours, no shipping-line liveries). */
export type ContainerPalette = "red" | "blue" | "green" | "orange" | "grey" | "teal" | "mixed";

/** A rectangle of the yard filled with rows of stacked containers (src/track/containerYard.ts). */
export interface CityContainerBlock {
  rect: WorldRect;
  /** The containers' long axis: "x" or "z". */
  axis: "x" | "z";
  /** Stack height range in containers (levels, 1..6). */
  levels: [number, number];
  palette: ContainerPalette;
  /** Containers per bay along the short axis for this block (default `CityContainers.bay`; 1 = single columns). */
  bay?: number;
}

/** A gantry crane on a quay or over a yard (static look; the moving crane of a world event is its own object). */
export interface ContainerCrane {
  x: number;
  z: number;
  /** Radians, 0 = +Z: the direction the boom points (over the ship or the stacks). */
  heading: number;
  kind: "quay" | "yard";
  /** Yard gantries: half the distance between the legs, metres (default 10.5). */
  halfSpan?: number;
}

/** A ship at a quay, seen as a hull silhouette with a deck load of containers. */
export interface ContainerShip {
  x: number;
  z: number;
  /** Radians, 0 = +Z: the bow direction. */
  heading: number;
  length: number;
  beam: number;
  /** Hull colour (sRGB 0..1). */
  hull: [number, number, number];
}

export interface CityContainers {
  blocks: CityContainerBlock[];
  /** Metres between a road's edge and the nearest container. */
  gap: number;
  /** Containers further than this from the road are not built, metres. Default 40. */
  reach?: number;
  /** Containers per bay along the short axis (a bay shares its height). Default 4. */
  bay?: number;
  cranes?: ContainerCrane[];
  ships?: ContainerShip[];
  /** Parked straddle carriers (world x / z / heading). */
  carriers?: { x: number; z: number; heading: number; loaded?: boolean }[];
}

/** A generic building from map data: an oriented box (heading 0 = +Z; halfWidth across, halfDepth along). */
export interface CityFootprint {
  x: number;
  z: number;
  halfWidth: number;
  halfDepth: number;
  heading: number;
  /** Roof height above the ground, metres. */
  height: number;
  style: "towers" | "midrise" | "warehouse" | "oldtown";
}

/** The landmark buildings of the Stockholm map. Each kind is a hand-modelled building (src/scenery/Landmarks.ts). */
export type LandmarkKind =
  | "stadshuset"
  | "rosenbad"
  | "riksdagshuset"
  | "slottet"
  | "storkyrkan"
  | "riddarhuset"
  | "riddarholmskyrkan"
  | "tyskaKyrkan"
  | "centralstationen"
  | "klaraKyrka"
  // New York (plan v31, src/scenery/landmarks/newYork.ts; the list and tiers: src/track/landmarksNewYork.ts)
  | "empireState"
  | "chrysler"
  | "flatiron"
  | "brooklynBridge"
  | "brooklynDeck"
  | "manhattanBridge"
  | "manhattanDeck"
  | "manhattanArch"
  | "grandCentral"
  | "timesSquare"
  | "nypl"
  | "stPatricks"
  | "rockefeller30"
  | "atlasStatue"
  | "plazaHotel"
  | "washingtonArch"
  | "woolworth"
  | "cityHall"
  | "unHeadquarters"
  | "janesCarousel"
  | "oneWorldTrade"
  | "statueOfLiberty"
  | "park432"
  | "steinwayTower"
  | "centralParkTower"
  | "one57"
  | "williamsburgBridge"
  // Thames Reach (London, src/scenery/LandmarkModelsLondon.ts)
  | "palaceOfWestminster"
  | "towerBridge"
  | "londonEye"
  | "nelsonsColumn"
  | "westminsterAbbey"
  | "stPauls"
  | "monument"
  | "countyHall"
  | "nationalGallery"
  | "tateModern"
  | "shard"
  | "gherkin"
  | "somersetHouse"
  | "cleopatrasNeedle"
  | "hmsBelfast"
  | "towerOfLondon"
  | "horseGuards"
  | "admiraltyArch"
  | "millenniumBridge"
  | "cenotaph"
  | "walkieTalkie"
  | "cheesegrater"
  | "btTower"
  | "brickViaduct";

/** A landmark, fitted to its real footprint: centre, heading (0 = +Z, the building's local +Z axis, its "front" is
 *  local -Z unless the kind says otherwise), half extents across (local x) and along (local z), and a height scale
 *  (1 = real heights; the map's vertical scale). */
export interface LandmarkSpec {
  kind: LandmarkKind;
  x: number;
  z: number;
  heading: number;
  halfWidth: number;
  halfDepth: number;
  heightScale: number;
  /** A road runs through the building along its local z axis (Riksgatan through Riksdagshuset): no collider, no wall
   *  within this many metres of the local x = 0 line; an arch spans it above the road. */
  passage?: number;
}

/** A range of arc length (metres from the start line). */
export interface ArcRange {
  from: number;
  to: number;
}

/** A visual road look over an arc range (MapDefinition.roadLooks). Visual only: grip, colliders and the AI are unchanged.
 *  "cobble": a cobblestone surface; "cobbleRail": cobbles with a freight rail track embedded in the lane. */
export interface RoadLookRange extends ArcRange {
  look: "cobble" | "cobbleRail";
}

/** A bridge range. `flare`: at the range's start both parapets begin this many metres outside the road edge and
 *  close in to it over TUNING.track.build.bridgeFlareLength (a flared end, as on real highways), so a car running wide
 *  at a deck that starts at street level glances off instead of hitting a blunt parapet end. Default 0. */
export interface BridgeSpec extends ArcRange {
  flare?: number;
  /** Extra racing-line clearance from the parapets, metres: for a bridge
   *  a corner runs straight onto (a car leaving the corner a metre wide of the line would hit the parapet). Default 0. */
  lineMargin?: number;
}

/** Road surface of an arc range (docs/PLAN-v8-snow.md). Default "asphalt". "ice": the ploughed ice lane over a frozen
 *  lake: low grip and traction, no speed cap (TUNING.car.ice). "wet" (v31 WP5): wet asphalt (TUNING.car.wet) even when it
 *  does not rain; "puddle": standing water over the whole road width: wet, and above `aquaplaneKmh` the tyres float
 *  (lateral grip and traction drop). A map with `weather.rain` treats all its asphalt as wet. */
export type RoadSurfaceKind = "asphalt" | "ice" | "wet" | "puddle";

export interface SurfaceRange extends ArcRange {
  kind: RoadSurfaceKind;
}

/** A road tunnel through the terrain for an arc range (docs/PLAN-v8-snow.md WP3). The terrain is carved along the road
 *  and a tube (walls + arched ceiling) with a cap of the original ground is built over it. Defaults:
 *  TUNING.track.tunnel. */
export interface TunnelSpec extends ArcRange {
  /** Wall offset beyond the road edge, metres. */
  wallGap?: number;
  /** Apex height above the road, metres. */
  height?: number;
  /** Metres between ceiling lamps. */
  lampSpacing?: number;
  /** Portal look. Default "rock". */
  portal?: "rock" | "concrete";
  /** v31 (Meridian): "building" makes the tunnel a flat-roofed covered structure on level ground (a hangar, a terminal deck):
   *  a near-flat ceiling, no mountain cap, and an outer concrete shell with `look` colours instead of the terrain cap.
   *  Cover, lighting, colliders and the AI treat it as a tunnel. Default: a tunnel through a hill. */
  build?: "building";
  /** Building colour scheme: "hangar" (pale cladding, a dark door lintel), "terminal" (glass band, white fascia),
   *  "arcade" (a covered gate walkway: blue glazing, grey). Default "hangar". */
  look?: "hangar" | "terminal" | "arcade";
}

/** Weather of a map (render only: never in the sim or on the server). */
export interface WeatherSpec {
  /** Falling snow as a screen-space overlay (effects/Snowfall.ts). `density` 0..1 (share of the flake grid cells),
   *  `wind` in m/s (x, z), `flakeSize` the flake radius in metres. */
  snow?: { density: number; wind: [number, number]; flakeSize: number };
  /** Rain (v31 WP5, effects/Rainfall.ts + wet roads). `intensity` 0..1; `wind` m/s (x, z); `puddles` paints puddles on the
   *  road (`puddleDensity` 0..1, default 0.5: the share of the open road under water; `puddle` surface ranges are always
   *  pools). `intensityAt`: (race time s, intensity) points, linear in between and held at both ends: a weather front. */
  rain?: {
    intensity: number;
    wind: [number, number];
    puddles: boolean;
    puddleDensity?: number;
    intensityAt?: [number, number][];
    /** 0..1: a rainbow opposite the sun, this strong (default none). It needs a sun lower than 42 degrees
     *  (`theme.sunDirection`) and shows only while it rains, looking away from the sun (effects/Rainfall.ts). */
    rainbow?: number;
  };
}

/** A smooth hill added to the terrain noise: an elliptic gaussian bump (mountains over tunnels). */
export interface TerrainMound {
  x: number;
  z: number;
  /** Peak height added, metres. */
  height: number;
  /** Gaussian sigma along world x and z, metres. */
  sigmaX: number;
  sigmaZ: number;
}

/** A frozen lake (docs/PLAN-v8-snow.md WP2): inside `lake` the terrain is the lake bed, `bedDepth` below waterLevel
 *  (easing up over `shore` metres to the polygon edge), and an ice sheet at waterLevel covers it (a separate GROUND | ICE
 *  collider, surface "snow" off the road; the road's ice range is the ploughed lane). Outside the polygon the terrain
 *  never goes below waterLevel + 0.3, so the only open water on the map is in the ice holes. */
export interface FrozenLakeSpec {
  /** Lake outline, world (x, z), closed polygon. */
  lake: [number, number][];
  /** Ice thickness, metres (the visible rim of a hole). */
  thickness: number;
  /** Water depth under the ice, metres. */
  bedDepth: number;
  /** Shore slope width inside the polygon, metres. */
  shore: number;
  /** Height of the snow berms beside the ice lane, metres (0 = none). */
  berm: number;
}

/** Look of the sky, light and fog. Colours are display (sRGB-ish) triples 0..1. */
export interface EnvironmentTheme {
  /** Direction the sunlight travels (normalised by the consumer). */
  sunDirection: [number, number, number];
  sunColor: [number, number, number];
  sunIntensity: number;
  skyZenith: [number, number, number];
  skyHorizon: [number, number, number];
  /** Also the fog colour. */
  haze: [number, number, number];
  fogDensity: number;
  /** Ambient/hemispheric fill. */
  fillIntensity: number;
  /** Optional HDR environment (served path, e.g. "/assets/env/forest_morning.env"). */
  envFile?: string;
  // ---- optional grade (defaults: TUNING.graphics) ----
  /** Tonemapper exposure. */
  exposure?: number;
  /** Tonemapper contrast. */
  contrast?: number;
  /** Colour saturation, 1 = neutral. */
  saturation?: number;
  /** Multiplier on the HDR environment's IBL strength (default 1). */
  envIntensityScale?: number;
  // ---- optional atmosphere (graphics.atmosphere; defaults: TUNING.graphics.atmosphere) ----
  /** Distance fog starts this far from the camera, metres. */
  fogStart?: number;
  /** Aerial perspective density (1/m, exponential); defaults to fogDensity. */
  atmoDensity?: number;
  /** Height fog density at heightFogBase (1/m). */
  heightFogDensity?: number;
  /** Height fog exponential falloff per metre of altitude above heightFogBase. */
  heightFogFalloff?: number;
  /** World altitude where the height fog density applies in full, metres. */
  heightFogBase?: number;
  /** Strength of the warm in-scattering toward the sun (0 = none). */
  inscatter?: number;
  /** Night lighting (docs/PLAN-v3-maps.md, WP6b): the sun becomes a weak moon, lamps and windows carry the light. */
  night?: NightTheme;
  /** Weather (docs/PLAN-v8-snow.md WP5). */
  weather?: WeatherSpec;
  /** Sun look (effects/SunGlare.ts), scales on the TUNING.graphics.sun defaults (1 = as tuned): the disc and the glare. */
  sun?: { disc?: number; glare?: number };
  /** The sun sinks over the race (docs/PLAN-v31-maps.md section 13; effects/timeOfDay.ts, a pure function of the race time):
   *  the sun light lowers by `sinkDeg` degrees of elevation over `overS` seconds and shifts to the `warm` colour, its
   *  intensity easing to `dim` x as the day goes and by up to `rainDim` x the rain intensity. Only the directional light and
   *  its shadows move: the sky image and the sun disc are baked and stay. */
  sunSweep?: { sinkDeg: number; overS: number; warm: [number, number, number]; dim: number; rainDim: number };
}

export interface NightTheme {
  /** Moon (the directional light) intensity, replacing sunIntensity. */
  moonIntensity: number;
  /** Ambient fill at night, replacing fillIntensity. */
  ambient: number;
  /** Street lamp light colour (display triple). */
  lampColor: [number, number, number];
  /** Share of building windows lit, 0..1. */
  windowLitShare: number;
  /** Dusk turning to night: the lit look (windows, neon, signals, lamp lenses) fades in over the race clock. Absent = full night. */
  blend?: NightBlend;
}

/** `NightTheme.blend`: the night level starts at `start` (0..1), and rises to 1 between race seconds `fromS` and `toS`. */
export interface NightBlend {
  start: number;
  fromS: number;
  toS: number;
}

/** Solid kinds (colliders inside the boundary): conifer, broadleaf, deadTree, rock >= SOLID_ROCK_MIN_SCALE.
 *  Everything else is decorative and never has a collider. */
export type SceneryKind =
  | "conifer"
  | "broadleaf"
  | "deadTree"
  | "bush"
  | "rock"
  | "grass"
  | "cactus"
  | "grassTall"
  | "flowers"
  | "fern"
  | "pebbles"
  | "scrub"
  | "birch"
  | "boulder";

export interface SceneryRule {
  kind: SceneryKind;
  /** Instances per 100 m x 100 m at density 1 (before the graphics density multiplier). */
  density: number;
  /** Keep this far from the road edge, metres. */
  minRoadDistance: number;
  /** Do not place beyond this distance from the road edge, metres. */
  maxRoadDistance: number;
  /** Uniform scale range. */
  scale: [number, number];
  /** Skip slopes steeper than this (radians). Default PI/5. Ignored when slopeRange is set. */
  maxSlope?: number;
  /** Only place where the terrain height is within [min, max], metres. */
  heightRange?: [number, number];
  /** Only place where the slope angle is within [min, max], radians (replaces maxSlope). */
  slopeRange?: [number, number];
  /** Value-noise clumps: place only where noise (wavelength `scale` metres) is above `threshold` (0..1;
   *  0.5 keeps about half of the area, raise the density to compensate). */
  cluster?: { scale: number; threshold: number };
  /** Density multiplier by distance from the road edge: [distance m, 0..1] points, linearly interpolated
   *  and clamped at both ends. Dense near the road and thinning out: [[0, 1], [30, 0.2]]. */
  roadFalloff?: [number, number][];
  /** false: never a collider, even for a solid kind (decorative trees/rocks beyond the boundary). */
  solid?: boolean;
  /** Only place inside one of these world rectangles (a biome of one region of a long map). Default: everywhere. */
  region?: WorldRect[];
  /** Only place in straight rows (vineyards): a point is kept when its position across the rows (an axis at `angle` radians
   *  to +X), modulo `spacing` metres, is within `width` metres of a row line. */
  rows?: { spacing: number; width: number; angle: number };
}

/** A cutting: see `TerrainSpec.cuts`. */
export interface TerrainCut {
  points: [number, number][];
  floor: number;
  halfWidth: number;
  slope: number;
}

export interface TerrainSpec {
  /** Square terrain side, metres, centred on the origin. */
  size: number;
  /** Grid resolution (vertices per side). */
  resolution: number;
  /** Noise hills amplitude and wavelength, metres. 0 amplitude = flat. */
  hillAmplitude: number;
  hillWavelength: number;
  /** Terrain equals road height within roadHalfWidth + this, then blends to the noise over blendWidth. */
  flatMargin: number;
  blendWidth: number;
  /** Extra height ramp beyond the barriers (canyon walls); 0 = none. */
  wallRise?: number;
  wallRiseStart?: number; // distance from road edge where the rise starts
  /** Base height far from the track (e.g. valley floor). Default 0. */
  baseHeight?: number;
  /** Water plane height, or undefined for no water. */
  waterLevel?: number;
  /** Axis-aligned paved areas (x/z rectangles): the terrain there is asphalt — drawn as asphalt and
   *  counted as road by the wheels (no off-road penalty). The test oval's infield skid pad. */
  paved?: { minX: number; maxX: number; minZ: number; maxZ: number }[];
  /** Scenery (every kind, solid or not) keeps this many metres clear of a `paved` rectangle. Default 3 (plants only
   *  just off the asphalt); the tutorial playground sets 20 so no tree or rock stands near its edge. */
  pavedClear?: number;
  /** Water channels (canals) carved below waterLevel: a polyline of (x, z) points, half-width and depth below
   *  the surrounding ground, metres. */
  channels?: { points: [number, number][]; halfWidth: number; depth: number }[];
  /** Under bridge decks the terrain is never carved below this height (flat city maps: an elevated road's low ends do
   *  not dig a pit into the street). Default: no floor. */
  bridgeFloor?: number;
  /** Coarse grids (a city map, ~7 m cells, flatMargin 0): no vertex within one cell of a road edge stands above that road's
   *  surface (the terrain's triangles otherwise poke through the asphalt where the road dips below the ground). Default on;
   *  false opts out (Stockholm: its ground never stands over the road, and the cap only moved it a few cm). */
  roadCap?: boolean;
  /** Smooth hills added to the noise (a mountain over a tunnel). */
  mounds?: TerrainMound[];
  /** Cuttings (a railway at a level grade through a bank): along each polyline the ground is lowered to `floor` within
   *  `halfWidth`, rising `slope` metres per metre beyond it (the cutting's sides). Lowers only, never fills. Not on tiled
   *  terrain (`tiles`). */
  cuts?: TerrainCut[];
  /** Land and water from real coastlines (Stockholm): everything inside the terrain square outside these polygons is
   *  water (the bed `bedDepth` below waterLevel), the polygons are land at baseHeight, with a steep stone quay edge
   *  (at most ~2 m wide in plan) between. Requires waterLevel. Bridges carry the road over the water. */
  land?: { polygons: [number, number][][]; bedDepth: number };
  /** false: the water draws no planar reflection (a murky river in rain; saves a pass and its warm-up). Default true. */
  waterMirror?: boolean;
  /** The map's lake (terrain below waterLevel) is frozen: see FrozenLakeSpec. */
  frozen?: FrozenLakeSpec;
  /** Palette: grass / dirt / rock surface hint for the terrain material. "city": paved concrete. "alpine": snow and
   *  rock; off-road is snow (TUNING.car.snow scales the off-road numbers). */
  surface: "forest" | "canyon" | "grassland" | "city" | "alpine";
  /** Tiled terrain (plan v31 WP7, `src/track/TerrainTiles.ts`): the square is cut into `tileSize` tiles, each with its
   *  own Havok heightfield and render LODs, and the heights are only made fine near the road. Opt-in: a map without
   *  `tiles` keeps the single mesh and heightfield, bit for bit. `size` is rounded up to whole tiles. Supported with
   *  tiles: hills, mounds, the road pull, bridges. Not yet (they need one global grid): `wallRise`, `land`, `frozen`,
   *  `channels`, water, tunnels, `paved`; `resolution` is unused. */
  tiles?: TerrainTilesSpec;
  /** Altitude blend of the ground (The Long Haul): forest ground turns to snow between `snowFrom` and `snowTo` metres above the
   *  sea, and the ground below `valleyBelow` m takes the warm valley grade. Opt-in: a map without it renders as before. */
  altBlend?: { snowFrom: number; snowTo: number; valleyBelow: number };
}

/** TerrainSpec.tiles. Each LOD spacing must divide `tileSize` and be a multiple of the one before. */
export interface TerrainTilesSpec {
  /** Tile side, metres (e.g. 480). */
  tileSize: number;
  /** Vertex spacing per render LOD, metres, finest first (e.g. [6, 12, 24]): LOD 0 is also the collider's resolution. */
  lods: number[];
  /** A tile within this distance of the road centre line is "near" (fine heights, a collider, every LOD); the rest are
   *  coarse (one mesh at the coarsest LOD, no collider). Default 300. */
  corridor?: number;
  /** Camera distances (tile centre, metres, at drawDistance 1) where LOD 1 and LOD 2 take over. Default [800, 1800]. */
  lodDistances?: number[];
  /** A tile is not drawn beyond this camera distance (tile centre, metres). Default 3000. */
  cullDistance?: number;
}

export interface BoundarySpec {
  /** The drivable area ends this far from the nearest road edge, metres. Water (terrain below
   *  waterLevel) is always outside it. */
  distance: number;
  /** Collider height, metres. Default 8. */
  height?: number;
  /** Open areas (x/z rectangles) that count as drivable like the road: the wall stands `distance` metres beyond the
   *  rectangle's edge (or the road's, whichever is further), none inside it. A big paved playground beside the road
   *  (the tutorial's) instead of a wall 40 m from the road cutting through it. */
  areas?: { minX: number; maxX: number; minZ: number; maxZ: number }[];
  /** Arc ranges with their own (tighter) distance, e.g. along a tunnel and its portal cuttings, so nobody can drive
   *  onto the mountain above it. Lap distances, `to` may wrap past the line. */
  ranges?: { from: number; to: number; distance: number }[];
  /** Water (terrain below waterLevel) is outside the drivable area too: the wall follows the shore, like the parapets and
   *  railings of a city quay (Stockholm). Default false: a car can drive into a lake or a canal (and pays for it). */
  wallWater?: boolean;
}

/** A named point on the lap (the tutorial script refers to zones by id, never by raw distance). */
export interface TutorialZone {
  id: string;
  /** Lap distance from the start line, metres. */
  distance: number;
}

// ---------------------------------------------------------------------------------------------------------------------
// World events and rockfall (docs/PLAN-v31-maps.md sections 1 and 3). Pure data: the state of every event is a pure
// function of (spec, worldSeed, race tick), see src/race/worldEventMath.ts and src/race/Rockfall.ts.

/**
 * When an event runs. Cycle `n` (n = 0, 1, 2 ...) starts at `offsetS + n * periodS + jitter(n)` seconds of race time
 * (tick * fixedDt: the countdown counts, a headless sim without a countdown starts at 0), where `jitter(n)` is a seeded
 * value in [-jitterS, +jitterS] (same on every machine: it comes from `worldSeed`). `periodS` must exceed one cycle's
 * duration (warning included) plus `2 * jitterS`, so cycles never overlap (checked by a `unit:` suite).
 */
export interface EventSchedule {
  /** Seconds between the starts of two cycles. */
  periodS: number;
  /** Seconds of race time at which cycle 0 starts (before jitter). */
  offsetS: number;
  /** Seeded +- jitter on every cycle start, seconds. 0 = exactly periodic. */
  jitterS: number;
}

/** A point of an event path in world metres. `y`: trains: the rail height (default: the ground there); aircraft: the
 *  height of the wheels above the ground (default 0 = on the ground); ignored by the other kinds. */
export interface EventPathPoint {
  x: number;
  z: number;
  y?: number;
}

/** What every event kind has. */
export interface WorldEventBase {
  /** Unique id inside the map (`__game.forceEvent(id)`, debug lists, warnings). */
  id: string;
  schedule: EventSchedule;
  /** Warning lead time, seconds: the lights, bell and HUD warning run this long before the event reaches a crossing. */
  warnS: number;
  /** Contact above `TUNING.world.lethalSpeedMs` relative speed wrecks a car (shields do not block it, spawn protection does). */
  lethal: boolean;
  /**
   * Lap distances (metres from the start line) where the event meets the road. The runtime projects each onto the
   * event's path to get the arc length at which the occupied window is computed. Warnings, the bots, the respawn
   * spot finder and the HUD use these. For `crane`: the two drop slots' distances (informational); for `bascule`: the
   * deck's mid distance.
   */
  crossings: number[];
}

/** A train on a rail path (crosses the road at a level crossing). Moves at a constant `speedMs`, head first. */
export interface TrainEventSpec extends WorldEventBase {
  kind: "train";
  /** The rail polyline, world metres, in the direction of travel. The train enters before the first point (out of view)
   *  and leaves past the last one; the path is extended straight at both ends. */
  path: EventPathPoint[];
  /** Constant speed, m/s. Default `TUNING.world.train.speedMs`. */
  speedMs?: number;
  /** The consist: `locomotives` engines in front, then `wagons`. `style` picks the wagon model: freight boxcars or a
   *  passenger set. Defaults: 1 locomotive, 8 freight wagons. */
  consist?: { locomotives?: number; wagons?: number; style?: "freight" | "passenger" | "carrier" };
}

/** An aircraft. `taxi`: on the ground along `path` (wheels at `y` = 0); `takeoff`: accelerates along the path and its
 *  `y` (height above ground, per point, linearly interpolated along the path) lifts off; `landing`: the reverse. */
export interface AircraftEventSpec extends WorldEventBase {
  kind: "aircraft";
  mode: "taxi" | "takeoff" | "landing";
  /** The path of the aircraft's wheels, world metres, in the direction of travel; `y` is the height above ground. */
  path: EventPathPoint[];
  /** Speed (m/s) at the first and at the last point; the speed changes at a constant rate in time in between.
   *  Defaults: taxi 12 / 12, takeoff 6 / 70, landing 70 / 8. */
  speedMs?: { start: number; end: number };
  /** Fuselage length, metres. Default `TUNING.world.aircraft.lengthM`. */
  lengthM?: number;
  /** Wing span, metres. Default `TUNING.world.aircraft.spanM`. */
  spanM?: number;
  /**
   * A landing that touches down ON the route and rolls along it (Meridian's closed runway): the lap range the path runs
   * along, in the direction of travel. The airliner then overtakes the cars from behind: the HUD warns a car on the range
   * (`AIRCRAFT 3s`), bots move to a lane clear of the fuselage and engines (`ai/worldHazards.ts` `worldLaneTarget`).
   * `crossings` should be empty (a crossing makes bots stop and wait).
   */
  rollout?: ArcRange;
}

/**
 * A bascule bridge: two deck leaves hinged at the ends of the arc range `arc` (metres from the start line) that
 * swing up about a lateral axis, so their tips (the middle of the span) lift. A cycle: the leaves rise over `riseS`,
 * stay for `holdS`, and lower over `riseS`. `half` (a few degrees: the leaf tips form a jump, state `half`), `up` (a
 * steep angle: the road is closed by the raised leaves), or `alternate` (seeded per cycle). The leaves are animated
 * ground colliders: cars drive on them when they are down. `crossings` should hold the span's middle distance.
 */
export interface BasculeEventSpec extends WorldEventBase {
  kind: "bascule";
  /** The span the leaves cover (a gap in the road, or a bridge range built under it by the map). */
  arc: ArcRange;
  /** Length of each leaf, metres (<= half the span; the rest is a gap that stays when the leaves are down). Default half the span. */
  leafM?: number;
  /** Width of the deck, metres. Default `TUNING.world.bascule.widthM`. */
  widthM?: number;
  /** Which opening a cycle makes. Default "alternate". */
  opens?: "half" | "up" | "alternate";
  /** Seconds of rising, and of lowering (each). Default `TUNING.world.bascule.riseS`. */
  riseS?: number;
  /** Seconds the leaves stay open. Default `TUNING.world.bascule.holdS`. */
  holdS?: number;
  /** Id of a `conditional` mandatory jump (`MapDefinition.jumps`) that is on while the leaves are not raised all the way (down or
   *  half-open) and off while they are up (a closed road): switched every tick from the event's pure state (`WorldHazards.onBasculeJump`). */
  jump?: string;
  /** Id of a course-phase event trigger (`MapDefinition.phases`, `{ kind: "event", id }`): fired while the leaves are raised all the way
   *  (the road is closed) and released when they come down (`PhaseRuntime.fire` / `release`, every tick from the event's pure state). */
  closeEvent?: string;
}

/**
 * A gantry crane that moves one container between two lane slots: one container exists; each cycle the crane lifts
 * it from the slot it rests in, carries it over and drops it on the other slot, where it stays (a static obstacle on
 * that lane) until the next cycle, so exactly one of the two slots is ever blocked.
 */
export interface CraneEventSpec extends WorldEventBase {
  kind: "crane";
  /** The two slots (lane positions on the road frame): `distance` along the lap, `lateral` metres from the centreline. */
  slots: [TrackPlacement, TrackPlacement];
  /** Container size, metres (default 12 x 2.5 x 2.6: a 40 ft box), `lengthM` along the road. */
  container?: { lengthM?: number; widthM?: number; heightM?: number };
  /** Which slot holds the container before cycle 0 (0 or 1). Default 0. */
  start?: 0 | 1;
  /** Seconds of lifting, of carrying across and of the final drop. Defaults `TUNING.world.crane`. */
  liftS?: number;
  travelS?: number;
  dropS?: number;
  /** Ids of course-phase event triggers (`MapDefinition.phases`, `{ kind: "event", id }`), one per slot: fired while the container
   *  lies on that slot (it blocks that lane) and released when it is lifted off again (`WorldHazards.onCraneRest`, from the event's
   *  pure state). The phase marks the lane's route closed for the bots (`PhaseChange` `branch` with `plug: false`). */
  closes?: [string, string];
}

/** A scheduled moving hazard (`MapDefinition.events`). */
export type WorldEventSpec = TrainEventSpec | AircraftEventSpec | BasculeEventSpec | CraneEventSpec;

/**
 * A rockfall zone: boulders fall from a cliff onto the road. A fall has phases `rumble` (warning, a landing reticle on
 * the road) -> `fall` (kinematic boulders on deterministic arcs: contact wrecks a car) -> `rest` (static obstacles for
 * `restS`, shatterable by weapons: 150 HP) -> `clear`. Scheduled falls come from `schedule` + `worldSeed`; with
 * `triggerByBlast` a blast near the cliff face starts a fall too (server-authoritative; credited to the shooter).
 */
export interface RockfallZoneSpec {
  /** Unique id inside the map. */
  id: string;
  /** The cliff top the boulders start from: a polyline in world metres (x, z, y = height of the edge). */
  cliff: { x: number; z: number; y: number }[];
  /** The road the boulders land on, as an arc range (metres from the start line); landing points are spread over it, laterally across the road. */
  road: ArcRange;
  /** Scheduled falls. `none`: only blast-triggered. */
  schedule: EventSchedule | "none";
  /** A blast within `blastRadiusM` of the cliff polyline (default `TUNING.world.rockfall.blastRadiusM`) triggers a fall too. Default false. */
  triggerByBlast?: boolean;
  /** Boulders per fall (default `TUNING.world.rockfall.count`) and their radius range, metres. */
  count?: number;
  sizeM?: [number, number];
  /** Seconds a landed boulder stays (default `TUNING.world.rockfall.restS`). */
  restS?: number;
  /** Seconds of rumble before the first boulder leaves the cliff (default `TUNING.world.rockfall.rumbleS`). */
  rumbleS?: number;
}

/**
 * A route branch (v31 WP4b, docs/PLAN-v31-maps.md "Changing course"): a second road between two lap distances of the main
 * road. It forks off the main road at lap distance `from` and rejoins it at `to`; both ends take the main road's
 * position, height, width and bank, and its direction (so the junctions blend). The branch is real road: ribbon, kerbs,
 * colliders, terrain flattening, scenery clearance and the drivable area all follow it. A car's lap distance on the
 * branch is `from + (arc / branch length) * (to - from)`, so positions, gaps and standings stay comparable between the
 * routes. The main road between `from` and `to` is the other route. At most 3 branches per map, none nested, and their
 * ranges must not overlap.
 */
export interface RouteBranchSpec {
  /** Short id ("A", "B"): placements refer to it (`TrackPlacement.branch`), phases close it. */
  id: string;
  /** Main lap distance of the fork and of the merge (`from < to`, no wrap past the line, both inside the lap). */
  from: number;
  to: number;
  /** Interior control points of the branch, in driving order (at least 2). The ends are the main road at `from` / `to`. */
  points: ControlPoint[];
  /** Half-width of the interior (default: the map's). The ends blend to the main road's width. */
  halfWidth?: number;
  /** Metres of the main road's tangent kept at each end before the branch bends away (default 30). */
  junction?: number;
}

/** What starts a course phase (v31 WP4a). */
export type PhaseTrigger =
  /** The race leader starts lap `lap` (1 = at the start; 2 = the first crossing of the line). */
  | { kind: "lap"; lap: number }
  /** Race time `t` seconds (after GO). */
  | { kind: "time"; t: number }
  /** An external event: another system calls `coursePhases.fire(id)` (a world event, a trigger). */
  | { kind: "event"; id: string };

/** One change a course phase makes when it starts. */
export type PhaseChange =
  /** Close a lateral span of an arc range: a static blockade of cones / barriers / debris (built hidden, switched on). */
  | {
      kind: "closeLane";
      /** Lap distance range on the road (`branch`: on that branch, mapped distance). */
      from: number;
      to: number;
      /** Lateral span closed, metres from the centreline (+ = right). */
      lateralFrom: number;
      lateralTo: number;
      branch?: string;
      prop?: "cones" | "barrier" | "debris";
      /** A taper: the span's inner edge (the bound nearer the centreline) at `to`; it runs straight from its value at `from`
       *  to this, so a lane narrows along one slanted edge instead of a staircase. The bots read the span at its widest. */
      innerEnd?: number;
    }
  /** Re-open the lane an earlier phase closed (`ref` = that phase's id). */
  | { kind: "openLane"; ref: string }
  /** Change the surface kind of an arc range (generic over RoadSurfaceKind: asphalt, ice, wet, puddle ...). */
  | { kind: "surface"; from: number; to: number; surface: RoadSurfaceKind; branch?: string }
  /** Close / open a branch for the race (a closed branch is blocked and never chosen by a bot). `branch` "main" is the main road
   *  (the route a bot choosing at a fork must not take). `plug` false: no blockade is built, something else blocks the road (a
   *  crane's container): the route is only marked closed for the bots. Default true. */
  | { kind: "branch"; branch: string; closed: boolean; plug?: boolean };

/** A course phase (v31 WP4a, docs/PLAN-v31-maps.md "Changing course"): a trigger and the changes it makes. */
export interface CoursePhaseSpec {
  id: string;
  trigger: PhaseTrigger;
  changes: PhaseChange[];
}
/** A building box of an airport (MapDefinition.airport): terminal, hangar, control tower, cargo shed. Solid; drawn by
 *  src/scenery/AirportRender.ts. heading 0 = +Z, halfWidth across, halfDepth along. */
export interface AirportBuilding {
  kind: "terminal" | "pier" | "hangar" | "tower" | "shed" | "garage" | "fuel";
  x: number;
  z: number;
  heading: number;
  halfWidth: number;
  halfDepth: number;
  height: number;
  seed?: number;
}

/** A parked airliner (original design, generic livery): nose direction = heading (0 = +Z), `livery` 0..2 picks the stripe. */
export interface AirportAircraft {
  x: number;
  z: number;
  heading: number;
  /** Scale on the 66 m airliner. Default 1. */
  scale?: number;
  livery?: number;
}

/** A stack block of shipping containers: `cols` x `rows` stacks on a 6.2 x 2.6 m grid (long side along heading), up to
 *  `tiers` high (a seeded fill). Solid as one box. */
export interface AirportContainers {
  x: number;
  z: number;
  heading: number;
  cols: number;
  rows: number;
  tiers: number;
  seed?: number;
}

/** A painted runway (the closed one is the route): centreline, threshold bars, aiming and touchdown marks, edge lines, numbers. */
export interface AirportRunway {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  /** Total width, metres. */
  width: number;
  /** The runway numbers at the start and the end ("09", "27"). */
  numbers: [string, string];
  /** Closed runways get a big yellow cross at each end. */
  closed?: boolean;
  /** White edge lights every 60 m. */
  edgeLights?: boolean;
}

/** A taxiway: a yellow centreline polyline (the paved strip is in `paved`), blue edge lights optional. */
export interface AirportTaxiway {
  points: [number, number][];
  width: number;
  edgeLights?: boolean;
}

/** An aircraft crossing of the route: stop bars (red lights) on both sides of the road and a sign; `heading` is the
 *  taxiway's direction (0 = +Z). The aircraft themselves are world events. */
export interface AirportCrossing {
  id: string;
  x: number;
  z: number;
  heading: number;
  /** Half the road width the bars span, metres. */
  halfWidth: number;
}

/** Decor and solids of an airport map (the renderer is src/scenery/AirportRender.ts, the solid boxes are in Track.obstacles). */
export interface AirportSpec {
  /** Terrain `paved` rectangles (asphalt / concrete the wheels count as road). */
  paved: { minX: number; maxX: number; minZ: number; maxZ: number }[];
  runways: AirportRunway[];
  taxiways: AirportTaxiway[];
  crossings: AirportCrossing[];
  buildings: AirportBuilding[];
  aircraft: AirportAircraft[];
  containers: AirportContainers[];
  /** Light masts (apron floodlights): world x, z, height. */
  masts: [number, number, number][];
  /** Perimeter fence: a closed polyline, drawn as a chain-link fence with posts (visual only; the boundary wall is the collider). */
  fence?: [number, number][];
}

export type MapScale = "sprint" | "circuit" | "grand";

/**
 * A battle arena (docs/PLAN-v40-battle-arena.md): the map has no laps and no gates (`Track.checkpoints` is empty, `RaceManager`
 * runs `noCourse`). The road is a closed ring round the rim (spawn, boundary and terrain builder read it), the inside is paved.
 */
export interface ArenaSpec {
  /** Where the racers start and respawn: world x / z and the heading the car faces. At least as many as the largest field (12 in the Scrapyard). */
  spawns: { x: number; z: number; heading: number }[];
  /** The playable rectangle (minimap, bot grid, the drivable floor). */
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  defaultLives?: number;
  defaultDurationS?: number;
  /** No Last car standing safe zone (`arena/zone.ts`): the dev strip arena `arena-test`, whose rules checks run to the cap. */
  noZone?: boolean;
}

export interface MapDefinition {
  id: string;
  name: string;
  /** One or two sentences for the menu card. */
  blurb: string;
  /** Attribution the map's data needs, shown with the map in the menus (e.g. the OpenStreetMap credit for real-city maps). */
  credit?: string;
  difficulty: "easy" | "medium" | "hard";
  /** Default lap count offered in the menu. */
  defaultLaps: number;
  /** Size class (plan v31 WP7, `maps/scale.ts`): drives the minimap mode, sector count and the reduced phone profile.
   *  Default: derived from the lap length (see `mapScale`). */
  scale?: MapScale;
  /** Default road half-width, metres. */
  halfWidth: number;
  /** Closed loop. The start line is at control point 0, driving toward control point 1.
   *  Generated maps (test oval) may supply many points; hand-authored maps typically 20-60. */
  controlPoints: ControlPoint[];
  /** Player spawn and dummy cars. */
  spawn: TrackPlacement;
  dummies: TrackPlacement[];
  /** Battle arena (v40): no laps, no gates; see `ArenaSpec`. Arena maps are listed by arena modes only. */
  arena?: ArenaSpec;
  /** Single item boxes. */
  pickups: TrackPlacement[];
  /** Rows of item boxes across the road (expanded after `pickups` in pickupSpots order). */
  itemRows?: ItemRow[];
  /** Jump ramps (src/track/Ramps.ts). */
  ramps?: RampSpec[];
  /** Mandatory jumps over gaps with no road (v31; each names a kicker in `ramps`). */
  jumps?: MandatoryJumpSpec[];
  /** Force zones: jet blast, steam vents, gusts (v31). */
  forceZones?: ForceZoneSpec[];
  /** v31 (Meridian International): airport decor and solid buildings (src/scenery/AirportRender.ts). */
  airport?: AirportSpec;
  /** City maps: buildings, blockades, street props. */
  city?: CitySpec;
  boostPads: TrackPlacement[];
  /** Repair kits (docs/WEAPONS.md "Repair kits"): single pickups that fully repair a car, much sparser than the item
   *  boxes; placed by hand a little off the racing line, never in a row, a flight zone or on a pad. */
  repairKits?: TrackPlacement[];
  /** Scheduled moving hazards (trains, aircraft, a bascule bridge, a crane): race/WorldEvents.ts (v31). */
  events?: WorldEventSpec[];
  /** Rockfall zones: race/Rockfall.ts (v31). */
  rockfall?: RockfallZoneSpec[];
  /** Hand-placed props (town, station, trestle ...): scenery/SetPieces.ts draws them, track/setPieces.ts makes the solid ones obstacles. */
  setPieces?: SetPieceSpec[];
  /** Corridors that trees, rocks and plants keep out of (the railway); the footprints of set pieces are always kept clear. */
  sceneryClear?: SceneryClearSpec[];
  /** Marked posts: solid painted poles at a place on the road frame (lateral may lie off the road). They are obstacles
   *  (the Grapple's anchor search can hook them) with a bright look; the tutorial's anchor hairpin has one. */
  posts?: PostSpec[];
  /** Concrete barriers on both road edges (bridge parapets are always built). true: the whole lap; a list: only
   *  these arc ranges. Default true. */
  barriers?: boolean | ArcRange[];
  /** Invisible wall around the drivable area (src/track/Boundary.ts). */
  boundary: BoundarySpec;
  /** Checkpoint gates as arc distances (metres from the start line, ascending, excluding 0, which is
   *  always the start/finish gate). Default: generated (src/race/Checkpoints.ts). */
  checkpoints?: number[];
  /** Ranges of arc length (metres) that are bridges: terrain is cut away beneath, the deck gets a
   *  visible structure. Used for the crossover. */
  bridges?: BridgeSpec[];
  /** Arc ranges of non-asphalt road (the ice lane over a frozen lake). */
  surfaces?: SurfaceRange[];
  /** Visual road looks (cobble, cobble + embedded rail) over arc ranges; additive, visual only (src/track/TrackBuilder.ts). */
  roadLooks?: RoadLookRange[];
  /** Road tunnels. */
  tunnels?: TunnelSpec[];
  /** v31 WP4b: alternative roads between two lap distances (at most 3, not nested). */
  branches?: RouteBranchSpec[];
  /** v31 WP4a: course changes during the race (lanes closed, surfaces changed, branches closed). */
  phases?: CoursePhaseSpec[];
  /** Tutorial map only: the named zones the tutorial script (src/tutorial/script.ts) triggers on, ascending. */
  tutorialZones?: TutorialZone[];
  /** Grand maps: lap distances where sectors 2..n start (ascending), so the HUD sectors follow the regions instead of equal
   *  fractions (`maps/scale.ts` `sectorStarts`). Omitted: equal sectors. */
  sectorBounds?: number[];
  theme: EnvironmentTheme;
  terrain: TerrainSpec;
  scenery: SceneryRule[];
}
