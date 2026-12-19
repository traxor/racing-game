// The parts of a car body that damage can change, as data (no Babylon). A part is a set of vertices of the merged car
// meshes: it hangs and comes off at levels of the zones that drive it. "Inner structures" are extra geometry that
// starts collapsed to a point and unfolds when a part that covers it is gone (engine bay behind the hood, door frame
// behind the door, ...). A new part is one row here plus a tag on its geometry (`partOfMesh` in damageBuild.ts).
//
// Zones are the ten damage zones of vehicle/bodyDamage.ts, in this fixed order (+x = right, +z = front).
import { isCarClassId } from "../CarClass";
import { carProfile } from "./profiles";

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
  "tailgate",
  "rearDoorL",
  "rearDoorR",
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
  /** a body profile id -> its own `hang` level (the sedan's boot lid hangs open before it comes off; the others' do not) */
  hangByBody?: Readonly<Record<string, number>>;
}

/** The level at which a part hangs loose on a car class (its own profile's level, else the table's). */
export function hangLevel(def: PartDef, classId: string): number | null {
  if (def.hangByBody) {
    const body = isCarClassId(classId) ? carProfile(classId).id : classId;
    const l = def.hangByBody[body];
    if (l !== undefined) return l;
  }
  return def.hang;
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
    classes: ["striker", "bulwark", "lance", "torque", "interceptor"],
    // the sedan's and the muscle car's lid pop up on its front hinge a level before it comes off
    hangByBody: { interceptor: 4, torque: 4 },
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
    // the muscle car's and the sedan's ducktail lip is part of the boot lid (`aero.rear.onLid`): they have no wing
    classes: ["striker", "bulwark", "wasp", "lance", "hauler"],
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
  // a pickup's tailgate (the shell behind the bed, above the bed floor): hangs open on its bottom edge, then comes off
  {
    id: "tailgate",
    side: "c",
    zones: [RL, B, RR],
    crack: null,
    out: null,
    hang: 4,
    gone: 6,
    hinge: { edge: "bottom", axis: [1, 0, 0] },
    uncovers: ["bootBay"],
    classes: ["hauler"],
  },
  // a panel van's twin rear doors: they swing open on their outer vertical edges, then come off
  {
    id: "rearDoorL",
    side: "l",
    zones: [RL, B],
    crack: null,
    out: null,
    hang: 4,
    gone: 6,
    hinge: { edge: "outer", axis: [0, 1, 0] },
    uncovers: ["bootBay"],
    classes: ["courier"],
  },
  {
    id: "rearDoorR",
    side: "r",
    zones: [RR, B],
    crack: null,
    out: null,
    hang: 4,
    gone: 6,
    hinge: { edge: "outer", axis: [0, 1, 0] },
    uncovers: ["bootBay"],
    classes: ["courier"],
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
/** The parts of a class's body. `classes` names body profiles: a class that borrows another's profile gets its parts. */
export const partsOfClass = (classId: string): PartDef[] => {
  const body = isCarClassId(classId) ? carProfile(classId).id : classId;
  return PARTS.filter((p) => !p.classes || p.classes.includes(body));
};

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
 * Longest paint edge per part in the "dense" mode (m). The fold lines of the deformer cut the paint first (foldModel.ts
 * `cutPlanes`), so the parts that take them do not need fine rows: bumpers 0.3 m, the hood, boot lid and doors 0.4 to
 * 0.5 m, wing and mirrors 0.25 m, the big smooth parts (fenders, roof) 0.6 m. Budget: +5 000 triangles with the inner
 * structure (the cuts are part of it); the shell's rows are only 3.5 cm apart in the arches, so finer cuts make slivers.
 */
export const DENSE_EDGE_M: Partial<Record<RangeId, number>> = {
  bumperF: 0.3,
  bumperR: 0.3,
  hood: 0.5,
  bootLid: 0.5,
  tailgate: 0.5,
  rearDoorL: 0.4,
  rearDoorR: 0.4,
  wing: 0.25,
  doorL: 0.4,
  doorR: 0.4,
  mirrorL: 0.25,
  mirrorR: 0.25,
  fenderL: 0.6,
  fenderR: 0.6,
  roof: 0.6,
};
