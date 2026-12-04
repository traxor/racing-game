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
}

export type SceneryKind = "conifer" | "broadleaf" | "deadTree" | "bush" | "rock" | "grass" | "cactus";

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
  /** Skip slopes steeper than this (radians). Default PI/5. */
  maxSlope?: number;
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
  /** Palette: grass / dirt / rock surface hint for the terrain material. */
  surface: "forest" | "canyon" | "grassland";
}

export interface BoundarySpec {
  /** The drivable area ends this far from the nearest road edge, metres. Water (terrain below
   *  waterLevel) is always outside it. */
  distance: number;
  /** Collider height, metres. Default 8. */
  height?: number;
}

export interface MapDefinition {
  id: string;
  name: string;
  /** One or two sentences for the menu card. */
  blurb: string;
  difficulty: "easy" | "medium" | "hard";
  /** Default lap count offered in the menu. */
  defaultLaps: number;
  /** Default road half-width, metres. */
  halfWidth: number;
  /** Closed loop. The start line is at control point 0, driving toward control point 1.
   *  Generated maps (test oval) may supply many points; hand-authored maps typically 20-60. */
  controlPoints: ControlPoint[];
  /** Player spawn and dummy cars. */
  spawn: TrackPlacement;
  dummies: TrackPlacement[];
  pickups: TrackPlacement[];
  boostPads: TrackPlacement[];
  /** Concrete barriers on both road edges (bridge parapets are always built). Default true. */
  barriers?: boolean;
  /** Invisible wall around the drivable area (src/track/Boundary.ts). */
  boundary: BoundarySpec;
  /** Checkpoint gates as arc distances (metres from the start line, ascending, excluding 0, which is
   *  always the start/finish gate). Default: generated (src/race/Checkpoints.ts). */
  checkpoints?: number[];
  /** Ranges of arc length (metres) that are bridges: terrain is cut away beneath, the deck gets a
   *  visible structure. Used for the crossover. */
  bridges?: { from: number; to: number }[];
  theme: EnvironmentTheme;
  terrain: TerrainSpec;
  scenery: SceneryRule[];
}
