// The parts of a car body that damage can change, as data (no Babylon). A part is a set of vertices of the merged car
// meshes: it hangs and comes off at levels of the zones that drive it. "Inner structures" are extra geometry that
// starts collapsed to a point and unfolds when a part that covers it is gone (engine bay behind the hood, door frame
// behind the door, ...). A new part is one row here plus a tag on its geometry (`partOfMesh` in damageBuild.ts).
//
// Zones are the ten damage zones of vehicle/bodyDamage.ts, in this fixed order (+x = right, +z = front).

export const ZONE_NAMES = [
  "front",
  "frontRight",
  "right",
  "rearRight",
  "rear",
  "rearLeft",
  "left",
  "frontLeft",
  "roof",
  "underbody",
] as const;
export type ZoneIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

/** Parts that can come off or break. */
export const PART_IDS = [
  "bumperF",
  "hood",
  "bumperR",
  "bootLid",
  "wing",
  "doorL",
  "doorR",
  "mirrorL",
  "mirrorR",
  "headL",
  "headR",
  "tailL",
  "tailR",
  "glassL",
  "glassR",
  "exhaustL",
  "exhaustR",
  "windscreen",
  "rearScreen",
] as const;
/** Body pieces that dent but never come off. */
export const BODY_IDS = ["fenderL", "fenderR", "roof", "sillL", "sillR", "floor"] as const;
/** Structure behind a part, collapsed while covered. */
export const INNER_IDS = [
  "engineBay",
  "railF",
  "radiator",
  "bootBay",
  "railR",
  "crashBeamR",
  "doorFrameL",
  "doorFrameR",
  "sheetSideL",
  "sheetSideR",
  "sheetWindscreen",
  "sheetRear",
] as const;

export type PartId = (typeof PART_IDS)[number];
export type BodyId = (typeof BODY_IDS)[number];
export type InnerId = (typeof INNER_IDS)[number];
/** Everything that owns vertices. */
export type RangeId = PartId | BodyId | InnerId;
export const RANGE_IDS: readonly RangeId[] = [...PART_IDS, ...BODY_IDS, ...INNER_IDS];

export const isInner = (id: RangeId): id is InnerId => (INNER_IDS as readonly string[]).includes(id);

/** Where on the part's bounds the hinge sits, and the axis it turns about (car frame). */
export type HingeEdge = "front" | "rear" | "outer" | "inner" | "top" | "bottom" | "center";
export interface Hinge {
  edge: HingeEdge;
  axis: readonly [number, number, number];
}

export type Side = "l" | "r" | "c";

export interface PartDef {
  id: PartId;
  side: Side;
  /** the zones whose levels drive this part (the highest of them counts) */
  zones: readonly ZoneIndex[];
  /** level at which the part is cracked / the light goes out (null = never) */
  crack: number | null;
  out: number | null;
  /** level at which it hangs loose / is gone (null = never) */
  hang: number | null;
  gone: number | null;
  /** null = not a part that moves as one piece */
  hinge: Hinge | null;
  /** inner structures that unfold when this part is gone */
  uncovers: readonly InnerId[];
  /** the classes that have it (undefined = every class) */
  classes?: readonly string[];
}

// zone indices by name, for the table below
const F = 0;
const FR = 1;
const R = 2;
const RR = 3;
const B = 4;
const RL = 5;
const L = 6;
const FL = 7;
const ROOF = 8;

export const PARTS: readonly PartDef[] = [
  {
    id: "bumperF",
    side: "c",
    zones: [FL, F, FR],
    crack: null,
    out: null,
    hang: 4,
    gone: 5,
    hinge: { edge: "top", axis: [1, 0, 0] },
    uncovers: ["radiator"],
  },
  {
    id: "hood",
    side: "c",
    zones: [FL, F, FR, ROOF],
    crack: null,
    out: null,
    hang: null,
    gone: 6,
    hinge: { edge: "rear", axis: [1, 0, 0] },
    uncovers: ["engineBay", "railF"],
  },
  {
    id: "bumperR",
    side: "c",
    zones: [RL, B, RR],
    crack: null,
    out: null,
    hang: 4,
    gone: 5,
    hinge: { edge: "top", axis: [1, 0, 0] },
    uncovers: ["crashBeamR", "railR"],
  },
  {
    id: "bootLid",
    side: "c",
    zones: [RL, B, RR, ROOF],
    crack: null,
    out: null,
    hang: null,
    gone: 6,
    hinge: { edge: "front", axis: [1, 0, 0] },
    uncovers: ["bootBay", "railR"],
    classes: ["striker", "bulwark", "lance"],
  },
  {
    id: "wing",
    side: "c",
    zones: [RL, B, RR, ROOF],
    crack: null,
    out: null,
    hang: null,
    gone: 6,
    hinge: { edge: "bottom", axis: [0, 0, 1] },
    uncovers: [],
  },
  {
    id: "doorL",
    side: "l",
    zones: [L],
    crack: null,
    out: null,
    hang: null,
    gone: 6,
    hinge: { edge: "front", axis: [0, 1, 0] },
    uncovers: ["doorFrameL"],
  },
  {
    id: "doorR",
    side: "r",
    zones: [R],
    crack: null,
    out: null,
    hang: null,
    gone: 6,
    hinge: { edge: "front", axis: [0, 1, 0] },
    uncovers: ["doorFrameR"],
  },
  {
    id: "mirrorL",
    side: "l",
    zones: [FL, L],
    crack: null,
    out: null,
    hang: 4,
    gone: 5,
    hinge: { edge: "inner", axis: [0, 1, 0] },
    uncovers: [],
  },
  {
    id: "mirrorR",
    side: "r",
    zones: [FR, R],
    crack: null,
    out: null,
    hang: 4,
    gone: 5,
    hinge: { edge: "inner", axis: [0, 1, 0] },
    uncovers: [],
  },
  { id: "headL", side: "l", zones: [FL, F], crack: 3, out: 4, hang: null, gone: null, hinge: null, uncovers: [] },
  { id: "headR", side: "r", zones: [FR, F], crack: 3, out: 4, hang: null, gone: null, hinge: null, uncovers: [] },
  { id: "tailL", side: "l", zones: [RL, B], crack: 3, out: 4, hang: null, gone: null, hinge: null, uncovers: [] },
  { id: "tailR", side: "r", zones: [RR, B], crack: 3, out: 4, hang: null, gone: null, hinge: null, uncovers: [] },
  {
    id: "glassL",
    side: "l",
    zones: [L, ROOF],
    crack: 3,
    out: null,
    hang: null,
    gone: 5,
    hinge: null,
    uncovers: ["sheetSideL"],
  },
  {
    id: "glassR",
    side: "r",
    zones: [R, ROOF],
    crack: 3,
    out: null,
    hang: null,
    gone: 5,
    hinge: null,
    uncovers: ["sheetSideR"],
  },
  {
    id: "exhaustL",
    side: "l",
    zones: [RL, B],
    crack: null,
    out: null,
    hang: 5,
    gone: 6,
    hinge: { edge: "front", axis: [1, 0, 0] },
    uncovers: [],
  },
  {
    id: "exhaustR",
    side: "r",
    zones: [RR, B],
    crack: null,
    out: null,
    hang: 5,
    gone: 6,
    hinge: { edge: "front", axis: [1, 0, 0] },
    uncovers: [],
  },
  {
    id: "windscreen",
    side: "c",
    zones: [F, ROOF],
    crack: 3,
    out: null,
    hang: null,
    gone: 5,
    hinge: null,
    uncovers: ["sheetWindscreen"],
  },
  {
    id: "rearScreen",
    side: "c",
    zones: [B, ROOF],
    crack: 3,
    out: null,
    hang: null,
    gone: 5,
    hinge: null,
    uncovers: ["sheetRear"],
  },
];

/** Body pieces that never come off: the zones that dent them. */
export const BODY_ZONES: Readonly<Record<BodyId, readonly ZoneIndex[]>> = {
  fenderL: [FL, L, RL],
  fenderR: [FR, R, RR],
  roof: [ROOF],
  sillL: [L],
  sillR: [R],
  floor: [9],
};

export const partDef = (id: PartId): PartDef => PARTS.find((p) => p.id === id)!;
export const partsOfClass = (classId: string): PartDef[] =>
  PARTS.filter((p) => !p.classes || p.classes.includes(classId));

export interface Bounds {
  min: [number, number, number];
  max: [number, number, number];
}

/** The hinge point of a part from its bounds (car frame: +x right, +z front). */
export function hingePoint(b: Bounds, hinge: Hinge, side: Side): [number, number, number] {
  const cx = (b.min[0] + b.max[0]) / 2;
  const cy = (b.min[1] + b.max[1]) / 2;
  const cz = (b.min[2] + b.max[2]) / 2;
  // "outer" is the side away from the centre line, "inner" the one towards it
  const outerX = side === "l" ? b.min[0] : b.max[0];
  const innerX = side === "l" ? b.max[0] : b.min[0];
  switch (hinge.edge) {
    case "front":
      return [cx, cy, b.max[2]];
    case "rear":
      return [cx, cy, b.min[2]];
    case "top":
      return [cx, b.max[1], cz];
    case "bottom":
      return [cx, b.min[1], cz];
    case "outer":
      return [outerX, cy, cz];
    case "inner":
      return [innerX, cy, cz];
    default:
      return [cx, cy, cz];
  }
}

/**
 * Longest paint edge per part in the "dense" mode (m). The parts that get hit (bumpers, doors, wing, mirrors) are cut to
 * 0.16 m, the hood and boot lid to 0.25 m, the big smooth body parts (fenders, roof) to 0.45 m. A flat 0.12 m everywhere
 * costs about +16 000 triangles per car (+8 000 even at 0.12 m on the hot parts and 0.3 m elsewhere), against a budget of
 * +5 000 with the inner structure: the shell's rows are only 3.5 cm apart in the arches, so every 0.12 m cut makes slivers.
 * Bulwark, the heaviest class, ends at about +4 500.
 */
export const DENSE_EDGE_M: Partial<Record<RangeId, number>> = {
  bumperF: 0.16,
  bumperR: 0.16,
  hood: 0.25,
  bootLid: 0.25,
  wing: 0.16,
  doorL: 0.16,
  doorR: 0.16,
  mirrorL: 0.16,
  mirrorR: 0.16,
  fenderL: 0.45,
  fenderR: 0.45,
  roof: 0.45,
};
