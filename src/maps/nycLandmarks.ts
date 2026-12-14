// New York landmark showcase (dev only, `?map=nyc-landmarks` with debug, not in the menu; plan v31, map 9): a flat 2.8 km
// rectangular loop on an 80 m street grid with the "newyork" palette at golden dusk, driving past every hero and secondary
// New York landmark at plausible relative positions (NOT real data: the real map is Five Boroughs), so the models, the colliders
// and the night / dusk look can be screenshotted and driven. The skyline silhouettes stand far outside the loop, the bridges
// run beside the east leg (their decks are not carrying the road here).
//
// Route (clockwise from the south-west corner; DSL origin (-400, -290) heading north): the west leg north past the Flatiron,
// Empire State, Chrysler, Grand Central and Times Square (the canyon opens off the road), the north leg east past 30 Rock and
// the Atlas statue, St Patrick's, the Plaza, the Washington Square Arch, the Library, the Woolworth Building and City Hall,
// the east leg south past the UN and through the Manhattan Bridge arch (the road runs through its opening, the colonnade
// curves round the plaza in front), the south leg west past Jane's Carousel. The two bridges stand east of the east leg.
import { NEW_YORK_NOMINAL } from "../track/landmarksNewYork";
import type { NewYorkKind } from "../track/landmarksNewYork";
import { buildRoad, roadLength } from "./roadDsl";
import type { RoadSegment, RoadSpec } from "./roadDsl";
import type { LandmarkSpec, MapDefinition, TrackPlacement } from "./types";

const R = 30;
const SEGMENTS: RoadSegment[] = [
  { straight: 580 }, // north on the west leg (x = -400)
  { turn: 90, radius: R },
  { straight: 740 }, // east on the north leg (z = 320)
  { turn: 90, radius: R },
  { straight: 580 }, // south on the east leg (x = 400)
  { turn: 90, radius: R },
  { straight: 740 }, // west on the south leg (z = -320)
  { turn: 90, radius: R },
];
const LENGTH = roadLength(SEGMENTS);
const START_S = 200;

const SPEC: RoadSpec = { x: -400, z: -290, heading: 0, segments: SEGMENTS, startAt: START_S };

const lap = (s: number): number => (((s - START_S) % LENGTH) + LENGTH) % LENGTH;
const at = (s: number, lateral = 0): TrackPlacement => ({ distance: lap(s), lateral });

/** The uniform city scale of the real map (New York 0.9). */
const SCALE = 0.9;
/** Metres from the road centre line to a landmark's front (sidewalk and street furniture). */
const SETBACK = 24;
const ROAD_X0 = -400;
const ROAD_X1 = 400;
const ROAD_Z0 = -320;
const ROAD_Z1 = 320;

function spec(
  kind: NewYorkKind,
  x: number,
  z: number,
  heading: number,
  extra: Partial<LandmarkSpec> = {},
): LandmarkSpec {
  const n = NEW_YORK_NOMINAL[kind];
  return { kind, x, z, heading, halfWidth: n.hw * SCALE, halfDepth: n.hd * SCALE, heightScale: SCALE, ...extra };
}
const depth = (kind: NewYorkKind): number => NEW_YORK_NOMINAL[kind].hd * SCALE;

/** A landmark east of the west leg, its front toward the road (west). */
const west = (kind: NewYorkKind, z: number): LandmarkSpec =>
  spec(kind, ROAD_X0 + SETBACK + depth(kind), z, Math.PI / 2);
/** A landmark south of the north leg, its front toward the road (north). */
const north = (kind: NewYorkKind, x: number): LandmarkSpec => spec(kind, x, ROAD_Z1 - SETBACK - depth(kind), Math.PI);
/** A landmark north of the south leg, its front toward the road (south). */
const south = (kind: NewYorkKind, x: number): LandmarkSpec => spec(kind, x, ROAD_Z0 + SETBACK + depth(kind), 0);
/** A landmark west of the east leg, its front toward the road (east). */
const east = (kind: NewYorkKind, z: number): LandmarkSpec =>
  spec(kind, ROAD_X1 - SETBACK - depth(kind), z, -Math.PI / 2);

const LANDMARKS: LandmarkSpec[] = [
  // west leg
  west("flatiron", -235),
  west("empireState", -125),
  west("chrysler", -10),
  west("grandCentral", 95),
  west("timesSquare", 205),
  // north leg
  north("rockefeller30", -290),
  { ...north("atlasStatue", -235), z: ROAD_Z1 - SETBACK - 6 },
  north("stPatricks", -170),
  north("plazaHotel", -60),
  { ...north("washingtonArch", 20), z: ROAD_Z1 - SETBACK - 30 },
  north("nypl", 120),
  north("woolworth", 230),
  north("cityHall", 315),
  // east leg: the UN, and the arch with the road running through its opening along local z (the colonnade plaza is north)
  east("unHeadquarters", 215),
  spec("manhattanArch", ROAD_X1, 60, Math.PI, { passage: 9 }),
  // south leg
  south("janesCarousel", 300),
  // the bridges east of the east leg: the towers and cables, and the deck structure (the same frame)
  spec("brooklynBridge", 500, 0, 0),
  spec("brooklynDeck", 500, 0, 0),
  spec("manhattanBridge", 620, 0, 0),
  spec("manhattanDeck", 620, 0, 0),
  // skyline silhouettes, far outside the loop
  spec("williamsburgBridge", 760, 0, 0),
  spec("oneWorldTrade", -640, 330, 0),
  spec("statueOfLiberty", 200, -700, 0),
  spec("park432", -120, -520, 0),
  spec("steinwayTower", -30, -530, 0),
  spec("centralParkTower", 60, -560, 0),
  spec("one57", 150, -520, 0),
];

export const NYC_LANDMARKS: MapDefinition = {
  id: "nyc-landmarks",
  name: "New York Landmarks",
  blurb: "Development map for the New York landmark models: a loop past every hero and secondary landmark at dusk.",
  difficulty: "medium",
  defaultLaps: 2,
  halfWidth: 5,
  controlPoints: buildRoad(SPEC),
  spawn: { distance: LENGTH - 5, lateral: 0 },
  dummies: [at(900, 2.5), at(1500, -2.5), at(2100, 2.5)],
  pickups: [at(400), at(1000, -2), at(1700), at(2400, 2)],
  itemRows: [{ distance: lap(1300), count: 3 }],
  boostPads: [at(700), at(1900)],
  repairKits: [{ distance: lap(1250), lateral: 2 }],
  barriers: false,
  // the south leg is cobbles with an embedded freight rail (DUMBO / Red Hook look); the first half of the west leg plain cobbles
  roadLooks: [
    { from: lap(2150), to: lap(2600), look: "cobbleRail" },
    { from: lap(330), to: lap(520), look: "cobble" },
  ],
  boundary: { distance: 5 },
  city: {
    grid: { originX: 0, originZ: 0, angle: 0, cell: 80 },
    sidewalk: 4,
    districts: [
      { rect: [-1000, -1000, -150, 1000], style: "oldtown", heightRange: [14, 32] },
      { rect: [-150, -1000, 150, 1000], style: "midrise", heightRange: [24, 60] },
      { rect: [150, -1000, 1000, 1000], style: "towers", heightRange: [50, 130] },
    ],
    open: [{ rect: [-150, -280, 150, -170], kind: "park" }],
    palette: "newyork",
    landmarks: LANDMARKS,
  },
  theme: {
    // golden dusk: a low warm sun down the cross streets
    sunDirection: [0.947, -0.198, -0.254],
    sunColor: [1.0, 0.62, 0.34],
    sunIntensity: 3.0,
    skyZenith: [0.26, 0.36, 0.62],
    skyHorizon: [0.96, 0.62, 0.4],
    haze: [0.92, 0.62, 0.46],
    fogDensity: 0.0011,
    fillIntensity: 0.7,
    exposure: 1.3,
    contrast: 1.08,
    saturation: 1.1,
    envIntensityScale: 1.5,
    fogStart: 60,
    heightFogDensity: 0.001,
    heightFogFalloff: 0.04,
    inscatter: 0.7,
    envFile: "/assets/env/hilly_terrain_01_puresky_2k.hdr",
  },
  terrain: {
    size: 1800,
    resolution: 601,
    hillAmplitude: 0,
    hillWavelength: 100,
    flatMargin: 0,
    blendWidth: 1,
    baseHeight: -0.06,
    waterLevel: -3,
    surface: "city",
  },
  scenery: [],
};
