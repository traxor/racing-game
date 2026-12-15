// Meridian International's airfield: the paved areas, runway and taxiway markings, buildings, parked aircraft, container
// yards, light masts and the perimeter fence (docs/PLAN-v31-maps.md, map 10). Pure data in world metres (x east, z north;
// heading 0 = +Z, + = clockwise). The route is in meridianInternational.ts; the aircraft that cross it are world events.
import type { AirportAircraft, AirportBuilding, AirportContainers, AirportSpec } from "./types";

/** Parked airliners at the pier's gates: nose to the pier (south), tail to taxiway Bravo. */
const GATES = [120, 205, 290, 375, 460];
const GATE_Z = -229;

const AIRCRAFT: AirportAircraft[] = [
  ...GATES.map((x, i): AirportAircraft => ({ x, z: GATE_Z, heading: Math.PI, livery: i % 3 })),
  // the remote apron west of the first crossing (the aircraft that taxi across the road start from here)
  { x: -340, z: -500, heading: Math.PI, livery: 1 }, // a run-up bay: its tail faces the service road (the jet blast zone "runup1")
  { x: -560, z: -520, heading: 0.1, livery: 2 },
  // an airliner at the second run-up bay, its tail towards the road (zone "runup2"), and one holding short of the closed runway
  { x: -600, z: -270, heading: 0, livery: 0 },
  { x: -1060, z: 88, heading: 0, livery: 1 }, // holding at the threshold (zone "threshold")
];

const BUILDINGS: AirportBuilding[] = [
  { kind: "terminal", x: 320, z: -435, heading: 0, halfWidth: 205, halfDepth: 89, height: 20, seed: 1 },
  { kind: "pier", x: 290, z: -283, heading: 0, halfWidth: 215, halfDepth: 13, height: 11, seed: 2 },
  // the concourse link over the road (the covered section is the arcade; this is the part north of it, to the pier)
  // its north face sits 0.5 m inside the long pier, not flush with it (flush faces z-fight)
  { kind: "pier", x: 231, z: -305.75, heading: 0, halfWidth: 31, halfDepth: 10.25, height: 8.5, seed: 3 },
  { kind: "tower", x: -60, z: -110, heading: 0, halfWidth: 7, halfDepth: 7, height: 62, seed: 4 },
  // the hangars: the road passes through the first (the covered section); halls south of the road
  { kind: "hangar", x: 745, z: -445, heading: 0, halfWidth: 66, halfDepth: 38, height: 15, seed: 5 },
  { kind: "hangar", x: 862, z: -445, heading: 0, halfWidth: 44, halfDepth: 38, height: 15, seed: 6 },
  { kind: "hangar", x: 745, z: -352, heading: 0, halfWidth: 66, halfDepth: 6, height: 15, seed: 7 },
  // cargo sheds on the cargo apron and beside the hangars
  { kind: "shed", x: 1010, z: -440, heading: 0, halfWidth: 70, halfDepth: 42, height: 12, seed: 8 },
  { kind: "shed", x: 1150, z: -440, heading: 0, halfWidth: 60, halfDepth: 42, height: 12, seed: 9 },
  // a parking garage beside the terminal, the fuel farm and a ground-services shed on the west side
  { kind: "garage", x: 790, z: -560, heading: 0, halfWidth: 60, halfDepth: 34, height: 16, seed: 10 },
  { kind: "fuel", x: -980, z: -470, heading: 0, halfWidth: 14, halfDepth: 14, height: 11, seed: 11 },
  { kind: "fuel", x: -940, z: -470, heading: 0, halfWidth: 14, halfDepth: 14, height: 11, seed: 12 },
  { kind: "fuel", x: -1020, z: -470, heading: 0, halfWidth: 14, halfDepth: 14, height: 11, seed: 13 },
  { kind: "shed", x: -1000, z: -560, heading: 0, halfWidth: 60, halfDepth: 24, height: 9, seed: 14 },
];

const CONTAINERS: AirportContainers[] = [
  // the container canyon: an island inside the runway-end turn and blocks beside the two legs
  { x: 1106, z: -84, heading: Math.PI / 2, cols: 7, rows: 22, tiers: 3, seed: 21 },
  { x: 1128, z: -232, heading: Math.PI / 2, cols: 12, rows: 52, tiers: 4, seed: 22 },
  { x: 1004, z: -232, heading: Math.PI / 2, cols: 8, rows: 48, tiers: 3, seed: 23 },
  { x: 1255, z: -70, heading: Math.PI / 2, cols: 12, rows: 28, tiers: 2, seed: 24 },
  { x: 1255, z: -250, heading: Math.PI / 2, cols: 12, rows: 40, tiers: 3, seed: 25 },
];

export const MERIDIAN_AIRPORT: AirportSpec = {
  paved: [
    { minX: -1300, maxX: 1300, minZ: -27, maxZ: 27 }, // the closed runway (the route)
    { minX: -1300, maxX: 1300, minZ: 274, maxZ: 326 }, // the active parallel runway
    { minX: -1300, maxX: 1300, minZ: 138, maxZ: 162 }, // taxiway Alpha
    { minX: -1300, maxX: 560, minZ: -162, maxZ: -138 }, // taxiway Bravo
    { minX: -258, maxX: -222, minZ: -500, maxZ: 138 }, // connector 1 (crosses the service road)
    { minX: -718, maxX: -682, minZ: -480, maxZ: 138 }, // connector 2
    { minX: -780, maxX: -160, minZ: -560, maxZ: -430 }, // the remote apron
    { minX: 60, maxX: 700, minZ: -345, maxZ: -170 }, // the terminal apron (gates)
    { minX: 60, maxX: 700, minZ: -560, maxZ: -346 }, // the forecourt and car park
    { minX: 640, maxX: 960, minZ: -500, maxZ: -340 }, // the hangar apron
    { minX: 900, maxX: 1300, minZ: -520, maxZ: -20 }, // the cargo apron
  ],
  runways: [
    { x0: -1250, z0: 0, x1: 1250, z1: 0, width: 46, numbers: ["09", "27"], closed: true, edgeLights: true },
    { x0: -1250, z0: 300, x1: 1250, z1: 300, width: 46, numbers: ["09R", "27L"], edgeLights: true },
  ],
  taxiways: [
    {
      points: [
        [-1290, 150],
        [1290, 150],
      ],
      width: 24,
      edgeLights: true,
    },
    {
      points: [
        [-1290, -150],
        [540, -150],
      ],
      width: 24,
      edgeLights: true,
    },
    {
      points: [
        [-240, -500],
        [-240, 150],
      ],
      width: 30,
    },
    {
      points: [
        [-700, -480],
        [-700, 150],
      ],
      width: 30,
    },
    {
      points: [
        [-240, 150],
        [-240, 300],
      ],
      width: 30,
    },
    {
      points: [
        [-700, 150],
        [-700, 300],
      ],
      width: 30,
    },
  ],
  crossings: [
    { id: "x1", x: -240, z: -385, heading: 0, halfWidth: 11 },
    { id: "x2", x: -700, z: -330, heading: 0, halfWidth: 11 },
  ],
  buildings: BUILDINGS,
  aircraft: AIRCRAFT,
  containers: CONTAINERS,
  masts: [
    [100, -245, 28],
    [230, -245, 28],
    [350, -245, 28],
    [470, -245, 28],
    [-480, -440, 26],
    [-380, -440, 26],
    [-620, -440, 26],
    [1020, -170, 28],
    [1090, -300, 28],
    [1210, -200, 28],
    [760, -330, 26],
  ],
  fence: [
    [-1340, -640],
    [1340, -640],
    [1340, 380],
    [-1340, 380],
  ],
};
