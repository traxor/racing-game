// Meridian International (docs/PLAN-v31-maps.md, map 10): a fictional international airport at midday, 5.4 km. The route is
// the airfield's perimeter loop, driven clockwise (x east, z north; the runway runs east-west along z = 0):
//
//   - the start line sits on the terminal forecourt (x = 330) and the lap runs west along the service road (z = -330), a
//     fast road with two airside chicanes, over the two taxiway crossings where the airliners cross (world events),
//   - north at the west threshold and east onto the closed runway: 2.3 km flat out (the Lance's straight),
//   - round the runway end into the cargo apron (container canyons: a tight right-left-right), west along the south side
//     with a dogleg into the hangar (a covered section with wide doors at each end),
//   - past the gate row (the jet-bridge arcade) and under the terminal's departure deck, back to the start line.
//
// The straights favour the Lance, the corners and the covered sections the agile Wasp (balance: spread <= 5%). The parallel
// runway (z = 300) is active: an aircraft takes off on it every lap, and a landing one touches down on the closed runway
// and rolls along it, overtaking the cars (its fuselage and engines wreck a car).
import { buildRoad, filletPolyline, nearestArc, roadLength } from "./roadDsl";
import type { RoadSpec } from "./roadDsl";
import { MERIDIAN_AIRPORT } from "./meridianAirport";
import type {
  AircraftEventSpec,
  ArcRange,
  ForceZoneSpec,
  ItemRow,
  MapDefinition,
  SceneryRule,
  TrackPlacement,
  TunnelSpec,
} from "./types";

/** Corner points [x, z, fillet radius] in driving order. */
const ROUTE: [number, number, number][] = [
  [-1250, -330, 50], // the service road meets the west perimeter
  [-1250, 0, 45], // onto the runway threshold
  [1180, 0, 100], // the runway end
  [1180, -130, 28], // the cargo apron: container canyons
  [1060, -130, 28],
  [1060, -330, 42],
  [930, -330, 70], // the dogleg into the hangar
  [870, -390, 70],
  [600, -390, 70],
  [540, -330, 70],
  [60, -330, 90], // the first airside chicane (the second taxiway crossing is in the z = -385 stretch)
  [-30, -385, 90],
  [-440, -385, 90],
  [-500, -330, 90],
  [-900, -330, 70], // the second airside chicane
  [-960, -275, 70],
  [-1090, -275, 70],
  [-1150, -330, 70],
];

const FILLET = filletPolyline(
  ROUTE.map(([x, z]) => [x, z] as [number, number]),
  ROUTE.map((p) => p[2]),
);
const SEGMENTS = FILLET.segments;
const LENGTH = roadLength(SEGMENTS);

const BASE: RoadSpec = { x: FILLET.x, z: FILLET.z, heading: FILLET.heading, segments: SEGMENTS };
/** DSL arc length of the road point nearest world (x, z). */
const arcAt = (x: number, z: number): number => nearestArc(BASE, x, z);

/** The start line: on the terminal forecourt, heading west. */
const START_S = arcAt(300, -330);
const lap = (s: number): number => (((s - START_S) % LENGTH) + LENGTH) % LENGTH;
/** Lap distance of the road point nearest world (x, z). */
export const lapAt = (x: number, z: number): number => lap(arcAt(x, z));
const at = (x: number, z: number, lateral = 0): TrackPlacement => ({ distance: lapAt(x, z), lateral });
const row = (x: number, z: number, count: number, spacing?: number): ItemRow => ({
  distance: lapAt(x, z),
  count,
  spacing,
});
const span = (x0: number, z0: number, x1: number, z1: number): ArcRange => ({ from: lapAt(x0, z0), to: lapAt(x1, z1) });

/** Road half-widths: 9 m service roads, a 16 m runway (taper >= 6 m per metre of width change). */
const WIDTHS = [{ from: arcAt(-1100, 0), to: arcAt(1000, 0), ramp: 60, halfWidth: 16 }];

export const MERIDIAN_ROAD_SPEC: RoadSpec = {
  x: FILLET.x,
  z: FILLET.z,
  heading: FILLET.heading,
  segments: SEGMENTS,
  startAt: START_S,
  halfWidth: 9,
  widths: WIDTHS,
};

// ------------------------------------------------------------------ covered sections (buildings)

/** The hangar: 110 m with a wide door at each end (x = 800 .. 690 on the z = -390 stretch). */
const HANGAR_FROM: [number, number] = [800, -390];
const HANGAR_TO: [number, number] = [690, -390];
/** The gate-bridge arcade: a covered walkway of three jet bridges across the service road in front of the gates. */
const ARCADE_FROM: [number, number] = [262, -330];
const ARCADE_TO: [number, number] = [200, -330];
/** The terminal's departure deck. */
const DECK_FROM: [number, number] = [470, -330];
const DECK_TO: [number, number] = [385, -330];

const TUNNELS: TunnelSpec[] = [
  { ...span(...DECK_FROM, ...DECK_TO), build: "building", look: "terminal", wallGap: 5, height: 9, lampSpacing: 14 },
  {
    ...span(...ARCADE_FROM, ...ARCADE_TO),
    build: "building",
    look: "arcade",
    wallGap: 2.5,
    height: 7,
    lampSpacing: 12,
  },
  { ...span(...HANGAR_FROM, ...HANGAR_TO), build: "building", look: "hangar", wallGap: 6, height: 13, lampSpacing: 14 },
];

// ------------------------------------------------------------------ force zones (jet blast, timed with the events)

/** Where the road at world (x, z) is (lap distance), for a force zone placed beside it. */
const zone = (z: Omit<ForceZoneSpec, "distance"> & { x: number; zz: number }): ForceZoneSpec => {
  const { x, zz, ...rest } = z;
  return { ...rest, distance: lapAt(x, zz) };
};

const FORCE_ZONES: ForceZoneSpec[] = [
  // an airliner holding at the runway threshold: the blast crosses the first 60 m of the runway to the right
  zone({
    id: "threshold",
    x: -1060,
    zz: 0,
    lateral: -2,
    y: 2.2,
    shape: "box",
    size: [10, 14, 3],
    direction: [0, 1, 0],
    strength: 5200,
    duty: { period: 24, offset: 6, onFraction: 0.35, gust: true },
    look: "jet",
  }),
  // engine run-up bay on the remote apron: the aircraft's tail faces the service road, the blast crosses it to the right
  zone({
    id: "runup1",
    x: -340,
    zz: -385,
    lateral: 0,
    y: 2.2,
    shape: "box",
    size: [10, 11, 3],
    direction: [0, 1, 0],
    strength: 5200,
    duty: { period: 30, offset: 11, onFraction: 0.3, gust: true },
    look: "jet",
  }),
  // a second run-up bay beside the service road near the gates
  zone({
    id: "runup2",
    x: -600,
    zz: -330,
    lateral: 0,
    y: 2.2,
    shape: "box",
    size: [10, 11, 3],
    direction: [0, -1, 0],
    strength: 5200,
    duty: { period: 36, offset: 20, onFraction: 0.3, gust: true },
    look: "jet",
  }),
];

// ------------------------------------------------------------------ aircraft (world events)

/**
 * The landing: an airliner comes in fast over the west threshold, touches down on the closed runway (the road) and rolls east
 * along it braking, overtaking the cars from behind, then turns off north onto a taxiway. Its fuselage and engines wreck a
 * car (the wings pass over the roofs): the HUD warns (`AIRCRAFT 3s`) and bots move to a lane beside it (between the fuselage
 * and an engine, or outside the engines). Constant deceleration in time from `v0` to `v1` over the whole path.
 */
const LANDING_PATH: { x: number; z: number; y?: number }[] = [
  { x: -2200, z: 0, y: 48 }, // ~2 degree glide path
  { x: -1050, z: 0, y: 4 }, // the flare
  { x: -900, z: 0, y: 0 }, // touchdown
  { x: 600, z: 0, y: 0 },
  // the turn-off: north onto a taxiway, clear of the road at about x = 760
  { x: 680, z: 6, y: 0 },
  { x: 740, z: 24, y: 0 },
  { x: 790, z: 55, y: 0 },
  { x: 820, z: 95, y: 0 },
  { x: 835, z: 150, y: 0 },
  { x: 840, z: 260, y: 0 },
];
const LANDING = { v0: 120, v1: 12, periodS: 130, offsetS: 30 } as const;
/** Lap range the landing rolls along (wheels on the road: touchdown to the turn-off). */
const LANDING_ROLLOUT_FROM: [number, number] = [-1100, 0];
const LANDING_ROLLOUT_TO: [number, number] = [740, 0];

const LANDING_LEN = LANDING_PATH.slice(1).reduce(
  (sum, p, i) => sum + Math.hypot(p.x - LANDING_PATH[i]!.x, p.z - LANDING_PATH[i]!.z),
  0,
);
const LANDING_ACC = (LANDING.v1 * LANDING.v1 - LANDING.v0 * LANDING.v0) / (2 * LANDING_LEN);

/** Seconds after the cycle start at which the landing aircraft is at world x on the runway (x <= 600). */
const landingTimeAt = (x: number): number => {
  const s = x - LANDING_PATH[0]!.x;
  return (-LANDING.v0 + Math.sqrt(Math.max(0, LANDING.v0 * LANDING.v0 + 2 * LANDING_ACC * s))) / LANDING_ACC;
};

/** Jet wash: boxes along the runway, each on for a moment just behind the landing aircraft as it rolls past. */
const WAKE_ON_S = 3.4;
const WAKE_ZONES: ForceZoneSpec[] = [];
for (let x = -875; x <= 500; x += 125) {
  WAKE_ZONES.push(
    zone({
      id: `wake${WAKE_ZONES.length}`,
      x,
      zz: 0,
      lateral: 0,
      y: 2.4,
      shape: "box",
      size: [55, 20, 4],
      direction: [0, 1, 0.15],
      strength: 2700,
      duty: {
        period: LANDING.periodS,
        offset: LANDING.offsetS + landingTimeAt(x) + 0.6,
        onFraction: WAKE_ON_S / LANDING.periodS,
        gust: true,
      },
      look: "wind",
    }),
  );
}

const taxi = (id: string, x: number, offsetS: number, periodS: number): AircraftEventSpec => ({
  id,
  kind: "aircraft",
  mode: "taxi",
  // from the apron side across the service road to the remote apron: slow, huge and lethal
  path: [
    { x, z: -80 },
    { x, z: -520 },
  ],
  // the span is kept inside the zone a waiting bot keeps clear of (TUNING.world.ai holdM + zoneHalfM = 24 m): a wing tip
  // 30 m out would hit a car that stopped at the bar
  spanM: 38,
  schedule: { periodS, offsetS, jitterS: 3 },
  warnS: 6,
  lethal: true,
  crossings: [lapAt(x, x === -240 ? -385 : -330)],
});

const EVENTS: AircraftEventSpec[] = [
  // two aircraft per crossing, 125 s apart (one every lap on average), each on a 300 s cycle: the windows sit between the
  // bots' arrivals of laps 1, 2 and 3 (about 15 / 140 / 260 s at the first crossing, 25 / 150 / 275 s at the second)
  taxi("taxi-x1a", -240, 43, 300),
  taxi("taxi-x1b", -240, 168, 300),
  taxi("taxi-x2a", -700, 59, 300),
  taxi("taxi-x2b", -700, 184, 300),
  {
    // one take-off per lap on the active parallel runway: a spectacle 300 m off the road, with the audio
    id: "takeoff-1",
    kind: "aircraft",
    mode: "takeoff",
    path: [
      { x: -1100, z: 300 },
      { x: 500, z: 300 },
      { x: 1000, z: 300, y: 10 },
      { x: 1500, z: 300, y: 75 },
    ],
    speedMs: { start: 6, end: 78 },
    schedule: { periodS: 130, offsetS: 12, jitterS: 4 },
    warnS: 0,
    lethal: false,
    crossings: [],
  },
  {
    id: "landing-1",
    kind: "aircraft",
    mode: "landing",
    path: LANDING_PATH,
    speedMs: { start: LANDING.v0, end: LANDING.v1 },
    schedule: { periodS: LANDING.periodS, offsetS: LANDING.offsetS, jitterS: 0 },
    warnS: 0,
    lethal: true,
    crossings: [],
    rollout: span(...LANDING_ROLLOUT_FROM, ...LANDING_ROLLOUT_TO),
  },
];

// ------------------------------------------------------------------ scenery

const SCENERY: SceneryRule[] = [
  {
    kind: "grass",
    density: 1600,
    minRoadDistance: 2.5,
    maxRoadDistance: 60,
    scale: [0.7, 1.1],
    roadFalloff: [
      [0, 1],
      [30, 0.7],
      [60, 0.4],
    ],
  },
];

/** Checkpoint gates (lap order from the start on the terminal forecourt, heading west). */
const CHECKPOINTS: number[] = [
  lapAt(-300, -385), // the first chicane's dip (the remote apron road), between its two crossings' approaches
  lapAt(-1025, -275), // the second chicane's dip
  lapAt(-1250, -160), // the west perimeter road
  lapAt(0, 0), // mid runway
  lapAt(1120, -130), // the cargo apron S
  lapAt(745, -390), // inside the hangar
].sort((a, b) => a - b);

export const MERIDIAN: MapDefinition = {
  id: "meridian-international",
  name: "Meridian International",
  blurb:
    "A fictional airport at midday: a service road across the taxiways, a flat-out run down a closed runway, a hangar and the terminal deck. Mind the airliners.",
  difficulty: "medium",
  defaultLaps: 3,
  scale: "circuit",
  halfWidth: 9,
  controlPoints: buildRoad(MERIDIAN_ROAD_SPEC),
  spawn: { distance: LENGTH - 5, lateral: 0 },
  dummies: [at(-1250, -250, 4), at(-1250, -60, -4), at(1060, -250, 4)],
  pickups: [],
  itemRows: [
    row(150, -330, 4), // the gate road
    row(-120, -385, 4),
    row(-900 + 130, -330, 3), // before the second chicane (after the crossing)
    row(-1230, -160, 4), // the west perimeter road
    row(-800, 0, 5), // the runway
    row(-400, 0, 5),
    row(0, 0, 5),
    row(400, 0, 5),
    row(800, 0, 5),
    row(1170, -60, 4), // the runway end
    row(1100, -230, 3), // the container canyon
    row(960, -330, 4), // out of the cargo apron
    row(600, -390, 4), // after the hangar
  ],
  boostPads: [at(-1190, -40), at(1020, -330), at(500, -330), at(-1080, -330)],
  repairKits: [at(-620, 0, -10), at(240, -385, 5)],
  forceZones: [...FORCE_ZONES, ...WAKE_ZONES],
  events: EVENTS,
  tunnels: TUNNELS,
  airport: MERIDIAN_AIRPORT,
  // an open airfield: no concrete barriers along the road (the apron, the grass and the taxiways are drivable up to the
  // boundary). The gates sit where that open ground would make a cut pay: the middle of each chicane's dip (a straight line
  // past it stays inside the boundary), inside the hangar (else round it on the apron), and spread for respawn progress.
  barriers: false,
  checkpoints: CHECKPOINTS,
  boundary: { distance: 40 },
  theme: {
    sunDirection: [-0.5837, -0.7466, 0.3191],
    sunColor: [1.0, 0.95, 0.85],
    sunIntensity: 3.2,
    skyZenith: [0.28, 0.5, 0.86],
    skyHorizon: [0.74, 0.84, 0.94],
    haze: [0.86, 0.88, 0.9],
    fogDensity: 0.0009,
    fillIntensity: 0.6,
    exposure: 1.0,
    contrast: 1.08,
    saturation: 1.05,
    envIntensityScale: 1.1,
    heightFogDensity: 0.0008,
    heightFogFalloff: 0.05,
    inscatter: 0.4,
    envFile: "/assets/env/kloofendal_48d_partly_cloudy_puresky_2k.hdr",
  },
  terrain: {
    size: 3000,
    resolution: 501,
    hillAmplitude: 0,
    hillWavelength: 100,
    flatMargin: 0,
    blendWidth: 1,
    baseHeight: -0.06,
    paved: MERIDIAN_AIRPORT.paved,
    pavedClear: 6,
    surface: "grassland",
  },
  scenery: SCENERY,
};
