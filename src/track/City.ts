// City: the gameplay data of a city map (docs/PLAN-v3-maps.md, WP4), built from MapDefinition.city. Pure and
// deterministic like Obstacles/Placement: no Babylon objects, no DOM, no Math.random, identical headless and in the
// browser. Track turns the buildings into SolidObstacles (kind "building", box colliders); the browser-only city
// renderer (src/scenery/CityRender.ts) draws buildings, blockades, side-street stubs and props from this layout.
//
// Street grid convention: grid.angle rotates about +Y like Babylon's rotation.y. Local axes in world (x, z):
//   U = (cos a, -sin a)   V = (sin a, cos a)   (V is the heading `a` direction; heading 0 = +Z)
//   world = origin + u * U + v * V. Grid lines (streets) run along u = k * cell and v = k * cell.
import type { CitySpec, LandmarkSpec, MapDefinition, WorldRect } from "../maps/types";
import type { BoundaryContour } from "./Boundary";
import { TUNING } from "../config/tuning";
import { runSync } from "../core/slicing";
import type { Sliced } from "../core/slicing";
import { hashString } from "./Terrain";
import { snapBuildingFaces } from "./buildingSnap";
import { landmarkBoxes } from "./landmarks";
import type { LandmarkBox } from "./landmarks";
import { bayHeight, buildContainerYardGen } from "./containerYard";
import type { ContainerBay } from "./containerYard";

export type BuildingStyle = CitySpec["districts"][number]["style"];

/** One building: a box on a lot. Its collider is the SolidObstacle { kind: "building", radius: halfWidth,
 *  halfAlong: halfDepth, heading, height }. */
export interface CityBuilding {
  /** Footprint centre and ground height at the base, metres. */
  x: number;
  y: number;
  z: number;
  /** Half-extent across `heading` (SolidObstacle.radius). */
  halfWidth: number;
  /** Half-extent along `heading` (SolidObstacle.halfAlong). */
  halfDepth: number;
  /** Radians, 0 = +Z (the grid angle or the grid angle + PI/2). */
  heading: number;
  /** Roof height above `y`, metres. */
  height: number;
  style: BuildingStyle;
  /** Per-building variation seed (facade tint, window pattern, roof details), uint32. */
  seed: number;
}

export type BlockadeKind = "jersey" | "fence" | "truck" | "railing";

/** A visible barricade run on the boundary contour where nothing else shows the invisible wall (a side street
 *  mouth, a park edge, a gap between lots). Visual only: the boundary wall is the collider. */
export interface CityBlockade {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  /** Ground height at the run's midpoint. */
  y: number;
  /** "jersey" / "fence" / "truck" across side streets, "railing" along park edges and lot gaps. */
  kind: BlockadeKind;
  seed: number;
}

/** A side street drawn as asphalt: a flat rectangle on the ground from the route's road edge to about 30 m beyond
 *  the blockade. Visual only (the terrain under it is paved anyway). */
export interface CityStreetStub {
  /** Rectangle centre and ground height. */
  x: number;
  y: number;
  z: number;
  /** Radians, the street's axis (0 = +Z). */
  heading: number;
  /** Half the paved width across the street, metres. */
  halfWidth: number;
  /** Half the length along `heading`, metres. */
  halfLength: number;
}

export type CityPropKind =
  | "lamp"
  | "trafficLight"
  | "bollard"
  | "bench"
  | "treePit"
  | "parkTree"
  | "taxi"
  | "steamStack"
  | "subwayGlobe"
  | "streetSign"
  | "hydrant"
  | "hotdogCart"
  | "carriage"
  | "bus"
  | "blackCab"
  | "phoneBox"
  | "pillarBox"
  | "dolphinLamp"
  | "belisha";

/** Decorative street furniture (no collider). */
export interface CityProp {
  kind: CityPropKind;
  x: number;
  /** Ground height at the base. */
  y: number;
  z: number;
  /** Radians: for lamps and traffic lights, the direction the arm / head faces (toward the road). */
  heading: number;
  seed: number;
}

/** A plaza fountain (CitySpec.fountains): round stone basin of `radius` on the ground at y. Solid: Track appends it to
 *  `obstacles` (after the buildings) as a cylinder of FOUNTAIN_RIM_HEIGHT. */
export interface CityFountain {
  x: number;
  y: number;
  z: number;
  radius: number;
}

/** Height of a fountain's basin rim above the ground (and of its collider), metres. */
export const FOUNTAIN_RIM_HEIGHT = 0.8;

/** Streetlight geometry shared by the renderer and the night light map (WP6b): the lamp head sits LAMP_HEIGHT above
 *  the base, LAMP_REACH out along the prop's heading. */
export const LAMP_HEIGHT = 7.5;
export const LAMP_REACH = 1.6;

/** A landmark collider box with its ground height (the base `y`); Track appends them to `obstacles` as buildings. */
export type CityLandmarkBox = LandmarkBox & { y: number };

export interface CityLayout {
  buildings: CityBuilding[];
  blockades: CityBlockade[];
  streets: CityStreetStub[];
  props: CityProp[];
  /** CitySpec.open rects of kind "park": grass, not paved (RoadSurface holes, park ground in the renderer). */
  parks: WorldRect[];
  /** CitySpec.open rects of kind "plaza": paved, no buildings. */
  plazas: WorldRect[];
  /** CitySpec.fountains with their ground height. */
  fountains: CityFountain[];
  /** CitySpec.landmarks (rendered by src/scenery/Landmarks.ts, not by the generic building renderer). */
  landmarks: LandmarkSpec[];
  /** The collider boxes of every landmark (`landmarkBoxes(spec)`) with their ground height. */
  landmarkBoxes: CityLandmarkBox[];
  /** CitySpec.containers: the bays of stacked shipping containers (src/track/containerYard.ts; solid boxes, drawn by
   *  src/scenery/ContainerYard.ts). Absent on maps without containers. */
  containers?: ContainerBay[];
  /** Maps with explicit footprints: how many were given, kept and dropped (diagnostics). */
  footprintStats?: {
    total: number;
    kept: number;
    dropped: number;
    reasons: Record<"wet" | "road" | "overlap" | "landmark" | "open" | "fountain" | "canal", number>;
    /** Face pairs made flush by snapBuildingFaces, and the largest move (m). */
    snap: { pairs: number; maxMove: number };
  };
}

/** Half the asphalt width of a side street (grid lines the route does not take), metres. */
export const SIDE_STREET_HALF = 5.5;

/** What the layout needs from the track (all pure queries). */
export interface CityQueries {
  /** Horizontal distance to the nearest road edge; negative on the road (Track.distanceToRoad). */
  distanceToRoad(x: number, z: number): number;
  /** Terrain height (Terrain.terrainHeight). */
  groundHeight(x: number, z: number): number;
  /** The boundary contours (Track.boundary) and their distance from the road edge (BoundarySpec.distance). */
  boundary: readonly BoundaryContour[];
  boundaryDistance: number;
  /** Terrain square side, metres (centred on the origin). */
  size: number;
  /** Lap length, metres. */
  length: number;
  /** Road frame at an arc distance from the start line (wraps): centreline point, driving heading, half-width. */
  frameAt(distance: number): { x: number; y: number; z: number; heading: number; halfWidth: number };
  /** Where no street furniture or side-street asphalt may stand: the tunnel corridors (Track.noScenery's tunnel part),
   *  else the street above the tunnel (trees, lamps, benches, stubs) showed inside the tube. */
  noProps?: (x: number, z: number) => boolean;
  /** Is this point on the surface of any road at its own level (a deck above does not count)? Furniture is placed beside
   *  one road; at a fork or a street crossing that spot can be the middle of another. */
  onRoad?: (x: number, y: number, z: number) => boolean;
}

// ------------------------------------------------------------------ box geometry (shared with the AI hazards)

/** An oriented box on the ground: `halfWidth` across `heading`, `halfDepth` along it (heading 0 = +Z). */
export interface GroundBox {
  x: number;
  z: number;
  halfWidth: number;
  halfDepth: number;
  heading: number;
}

/** Distance from (px, pz) to an oriented box (across half-extent `ha`, along half-extent `hl`, `heading`); negative
 *  inside (minus the depth to the nearest face). Across axis = (cos h, -sin h), along axis = (sin h, cos h). */
export function orientedBoxDistance(
  px: number,
  pz: number,
  cx: number,
  cz: number,
  ha: number,
  hl: number,
  heading: number,
): number {
  const dx = px - cx;
  const dz = pz - cz;
  const c = Math.cos(heading);
  const s = Math.sin(heading);
  const ox = Math.abs(dx * c - dz * s) - ha;
  const oz = Math.abs(dx * s + dz * c) - hl;
  if (ox > 0 || oz > 0) return Math.hypot(Math.max(ox, 0), Math.max(oz, 0));
  return Math.max(ox, oz);
}

/** The four corners (x, z) of a box. */
export function boxCorners(b: GroundBox): [number, number][] {
  const c = Math.cos(b.heading);
  const s = Math.sin(b.heading);
  const out: [number, number][] = [];
  for (const [a, l] of [
    [1, 1],
    [1, -1],
    [-1, -1],
    [-1, 1],
  ] as const) {
    const ax = a * b.halfWidth;
    const lz = l * b.halfDepth;
    out.push([b.x + ax * c + lz * s, b.z - ax * s + lz * c]);
  }
  return out;
}

/** Penetration depth of two convex polygons along the best separating axis: > 0 apart (the gap), <= 0 overlapping. */
function satGap(a: [number, number][], b: [number, number][], axes: [number, number][]): number {
  let best = -Infinity;
  for (const [ax, az] of axes) {
    let a0 = Infinity;
    let a1 = -Infinity;
    let b0 = Infinity;
    let b1 = -Infinity;
    for (const [x, z] of a) {
      const p = x * ax + z * az;
      if (p < a0) a0 = p;
      if (p > a1) a1 = p;
    }
    for (const [x, z] of b) {
      const p = x * ax + z * az;
      if (p < b0) b0 = p;
      if (p > b1) b1 = p;
    }
    best = Math.max(best, Math.max(b0 - a1, a0 - b1));
  }
  return best;
}

const boxAxes = (b: GroundBox): [number, number][] => [
  [Math.cos(b.heading), -Math.sin(b.heading)],
  [Math.sin(b.heading), Math.cos(b.heading)],
];

/** Gap between two boxes along the best separating axis: > 0 apart, <= 0 overlapping. */
export function boxGap(a: GroundBox, b: GroundBox): number {
  return satGap(boxCorners(a), boxCorners(b), [...boxAxes(a), ...boxAxes(b)]);
}

/** Gap between a box and an axis-aligned rect [minX, minZ, maxX, maxZ]: > 0 apart, <= 0 overlapping. */
export function boxRectGap(b: GroundBox, r: WorldRect): number {
  const rc: [number, number][] = [
    [r[0], r[1]],
    [r[2], r[1]],
    [r[2], r[3]],
    [r[0], r[3]],
  ];
  return satGap(boxCorners(b), rc, [...boxAxes(b), [1, 0], [0, 1]]);
}

// ------------------------------------------------------------------ build

/** Lot widths, gaps and depths by style, metres. */
const STYLE_LOTS: Record<BuildingStyle, { width: [number, number]; gap: [number, number]; depth: [number, number] }> = {
  oldtown: { width: [10, 18], gap: [0, 0], depth: [16, 24] },
  midrise: { width: [15, 30], gap: [0, 1.5], depth: [22, 32] },
  warehouse: { width: [25, 45], gap: [3, 6], depth: [36, 50] },
  towers: { width: [22, 36], gap: [6, 12], depth: [30, 50] },
};
/** Pull a lot's face back by this much per step when it is too close to the road, up to this share of its size. */
const PULL_STEP = 2;
const PULL_MAX = 0.4;
const MIN_LOT = 8;
/** Explicit footprints (CitySpec.footprints): smallest side kept after trimming, pull step, share of an extent that may be
 *  pulled back, and the overlap depth of two footprints that still counts as touching. */
const MIN_FOOTPRINT = 4;
const FOOTPRINT_PULL_STEP = 1;
const FOOTPRINT_PULL_MAX = 0.6;
const FOOTPRINT_SLIVER = 0.5;
/** Footprints keep this far from a fountain's basin and may come this close to a landmark box. */
const FOUNTAIN_MARGIN = 1;
const LANDMARK_GAP = 0.5;
/** Lot outlines are sampled this densely (m); a lot is dropped when a sample is closer than the sidewalk + a hair, so a curve cannot poke between samples. */
const OUTLINE_STEP = 2;
const SIDEWALK_SLACK = 0.06;
/** Lots whose nearest outline point is further than this from the road are not built (keeps counts sane). Default of
 *  CitySpec.reach. */
const FAR_LOT = 150;
/** Elevated decks: a bridge deck at least this high above the ground gets its own lamps on the parapets, this far
 *  apart (an expressway; low canal bridges stay dark between the street lamps at their ends). */
const ELEVATED_DECK = 4;
const ELEVATED_LAMP_STEP = 36;
/** Lateral offset of a parapet's middle from the road edge (TrackBuilder: the parapet is wallThickness wide). */
const PARAPET_MID = TUNING.track.wallThickness / 2;
/** Lots keep this far from a canal, metres. */
const CANAL_MARGIN = 2;
/** Boundary samples within this of a building footprint are "backed" (the wall hides behind the building). */
const BACKED = 2.5;
const SAMPLE_STEP = 2;
const MAX_PIECE = 12;
/** Quayside railing (coastal maps with wallWater): wet boundary samples this close to the road edge are reachable. */
const QUAY_RAIL_REACH = 9;
/** ... and this far from a land polygon edge (closer, the quay coping slab covers the wall). */
const QUAY_RAIL_COPING = 1;
/** ... and not this close (plus the half width) to a bridge deck: behind its parapets. */
const QUAY_RAIL_BRIDGE_MARGIN = 9;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const wrapAngle = (a: number): number => ((((a + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;

function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  let t = l2 > 1e-12 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

const inRect = (r: WorldRect, x: number, z: number): boolean => x >= r[0] && x <= r[2] && z >= r[1] && z <= r[3];

/** Spatial index of the buildings: nearest footprint distance within a limit. */
class BuildingIndex {
  private static readonly CELL = 32;
  private readonly cells = new Map<number, number[]>();
  constructor(private readonly list: readonly CityBuilding[]) {
    const C = BuildingIndex.CELL;
    list.forEach((b, i) => {
      const r = Math.hypot(b.halfWidth, b.halfDepth);
      for (let ix = Math.floor((b.x - r) / C); ix <= Math.floor((b.x + r) / C); ix++)
        for (let iz = Math.floor((b.z - r) / C); iz <= Math.floor((b.z + r) / C); iz++) {
          const k = ix * 65536 + iz;
          const l = this.cells.get(k);
          if (l) l.push(i);
          else this.cells.set(k, [i]);
        }
    });
  }
  /** Style of the nearest building within `limit` metres ("midrise" when there is none). */
  nearestStyle(x: number, z: number, limit: number): BuildingStyle {
    const C = BuildingIndex.CELL;
    let best = limit;
    let style: BuildingStyle = "midrise";
    for (let ix = Math.floor((x - limit) / C); ix <= Math.floor((x + limit) / C); ix++)
      for (let iz = Math.floor((z - limit) / C); iz <= Math.floor((z + limit) / C); iz++)
        for (const i of this.cells.get(ix * 65536 + iz) ?? []) {
          const b = this.list[i]!;
          const d = orientedBoxDistance(x, z, b.x, b.z, b.halfWidth, b.halfDepth, b.heading);
          if (d < best) {
            best = d;
            style = b.style;
          }
        }
    return style;
  }
  /** Distance to the nearest footprint, or `limit` when none is closer. */
  nearest(x: number, z: number, limit: number): number {
    const C = BuildingIndex.CELL;
    let best = limit;
    for (let ix = Math.floor((x - limit) / C); ix <= Math.floor((x + limit) / C); ix++)
      for (let iz = Math.floor((z - limit) / C); iz <= Math.floor((z + limit) / C); iz++) {
        const l = this.cells.get(ix * 65536 + iz);
        if (!l) continue;
        for (const i of l) {
          const b = this.list[i]!;
          const d = orientedBoxDistance(x, z, b.x, b.z, b.halfWidth, b.halfDepth, b.heading);
          if (d < best) best = d;
        }
      }
    return best;
  }
}

interface Lot {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
  /** Row direction: "u" rows run along U (depth along V), "v" rows along V. */
  row: "u" | "v";
}

/** The city layout of `map` (empty lists when the map has no city). Deterministic: same map, same layout. */
export function buildCityLayout(map: MapDefinition, q: CityQueries): CityLayout {
  return runSync(buildCityLayoutGen(map, q));
}

/** buildCityLayout as a resumable computation (core/slicing.ts): a safe point per block, contour chunk, stub and prop row. */
export function* buildCityLayoutGen(map: MapDefinition, q: CityQueries): Sliced<CityLayout> {
  const city = map.city;
  const opens = city?.open ?? [];
  const layout: CityLayout = {
    buildings: [],
    blockades: [],
    streets: [],
    props: [],
    parks: opens.filter((o) => o.kind === "park").map((o) => o.rect),
    plazas: opens.filter((o) => o.kind === "plaza").map((o) => o.rect),
    fountains: (map.city?.fountains ?? []).map((f) => ({
      x: f.x,
      y: q.groundHeight(f.x, f.z),
      z: f.z,
      radius: f.radius,
    })),
    landmarks: [],
    landmarkBoxes: [],
  };
  if (!city) return layout;

  const seed = city.seed ?? hashString(map.id);
  const stage = (n: number): (() => number) => mulberry32((seed ^ Math.imul(n + 1, 0x9e3779b1)) >>> 0);
  const { originX: ox, originZ: oz, angle, cell } = city.grid;
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  const toU = (x: number, z: number): number => (x - ox) * ca - (z - oz) * sa;
  const toV = (x: number, z: number): number => (x - ox) * sa + (z - oz) * ca;
  const toX = (u: number, v: number): number => ox + u * ca + v * sa;
  const toZ = (u: number, v: number): number => oz - u * sa + v * ca;
  const sidewalk = city.sidewalk;
  const farLot = city.reach ?? FAR_LOT;
  const inset = SIDE_STREET_HALF + sidewalk;
  const waterLevel = map.terrain.waterLevel;
  const channels = map.terrain.channels ?? [];
  const districtAt = (x: number, z: number): CitySpec["districts"][number] | undefined =>
    city.districts.find((d) => inRect(d.rect, x, z));
  const wet = (x: number, z: number): boolean => waterLevel !== undefined && q.groundHeight(x, z) < waterLevel;
  const nearCanal = (x: number, z: number, margin: number): boolean => {
    for (const ch of channels)
      for (let i = 0; i + 1 < ch.points.length; i++) {
        const a = ch.points[i]!;
        const b = ch.points[i + 1]!;
        if (segDist(x, z, a[0], a[1], b[0], b[1]) < ch.halfWidth + margin) return true;
      }
    return false;
  };

  // ---------------------------------------------------------------- landmarks (colliders; the meshes are src/scenery/Landmarks.ts)
  const dryGround = (box: GroundBox): number => {
    let y = Infinity;
    for (const [x, z] of boxCorners(box)) {
      const g = q.groundHeight(x, z);
      if (!wet(x, z) && g < y) y = g;
    }
    return Number.isFinite(y) ? y : q.groundHeight(box.x, box.z);
  };
  layout.landmarks = [...(city.landmarks ?? [])];
  for (const spec of layout.landmarks)
    for (const b of landmarkBoxes(spec)) layout.landmarkBoxes.push({ ...b, y: dryGround(b) });
  const landmarkGround: GroundBox[] = layout.landmarkBoxes;

  // ---------------------------------------------------------------- container stacks (CitySpec.containers)
  if (city.containers && city.containers.blocks.length > 0) {
    layout.containers = yield* buildContainerYardGen(
      city.containers,
      { distanceToRoad: (x, z) => q.distanceToRoad(x, z), groundHeight: (x, z) => q.groundHeight(x, z), wet },
      seed ^ 0x2c1b3c6d,
    );
  }

  // ---------------------------------------------------------------- buildings
  const rngB = stage(0);
  const half = q.size / 2;
  let umin = Infinity;
  let umax = -Infinity;
  let vmin = Infinity;
  let vmax = -Infinity;
  for (const [x, z] of [
    [-half, -half],
    [half, -half],
    [half, half],
    [-half, half],
  ] as const) {
    umin = Math.min(umin, toU(x, z));
    umax = Math.max(umax, toU(x, z));
    vmin = Math.min(vmin, toV(x, z));
    vmax = Math.max(vmax, toV(x, z));
  }
  const lotBox = (l: Lot): GroundBox => {
    const cu = (l.u0 + l.u1) / 2;
    const cv = (l.v0 + l.v1) / 2;
    const hu = (l.u1 - l.u0) / 2;
    const hv = (l.v1 - l.v0) / 2;
    return l.row === "u"
      ? { x: toX(cu, cv), z: toZ(cu, cv), halfWidth: hu, halfDepth: hv, heading: angle }
      : { x: toX(cu, cv), z: toZ(cu, cv), halfWidth: hv, halfDepth: hu, heading: angle + Math.PI / 2 };
  };
  /** Outline samples (corners and every OUTLINE_STEP metres along each edge), tagged with their edge: 0 = v0, 1 = v1, 2 = u0, 3 = u1. */
  const outline = (l: Lot): { x: number; z: number; edge: number }[] => {
    const out: { x: number; z: number; edge: number }[] = [];
    const edge = (e: number, au: number, av: number, bu: number, bv: number): void => {
      const n = Math.max(1, Math.ceil(Math.hypot(bu - au, bv - av) / OUTLINE_STEP));
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        const u = au + (bu - au) * t;
        const v = av + (bv - av) * t;
        out.push({ x: toX(u, v), z: toZ(u, v), edge: e });
      }
    };
    edge(0, l.u0, l.v0, l.u1, l.v0);
    edge(1, l.u0, l.v1, l.u1, l.v1);
    edge(2, l.u0, l.v0, l.u0, l.v1);
    edge(3, l.u1, l.v0, l.u1, l.v1);
    return out;
  };

  const tryLot = (l: Lot, maxPull: [number, number, number, number]): Lot | null => {
    const pulled = [0, 0, 0, 0];
    for (let iter = 0; iter < 60; iter++) {
      if (l.u1 - l.u0 < MIN_LOT || l.v1 - l.v0 < MIN_LOT) return null;
      const box = lotBox(l);
      const dc = q.distanceToRoad(box.x, box.z);
      const hd = Math.hypot(box.halfWidth, box.halfDepth);
      if (dc - hd >= farLot) return null;
      const bad = [false, false, false, false];
      if (dc - hd < sidewalk + SIDEWALK_SLACK) {
        let any = false;
        for (const p of outline(l)) {
          if (q.distanceToRoad(p.x, p.z) < sidewalk + SIDEWALK_SLACK) {
            bad[p.edge] = true;
            any = true;
          }
        }
        if (!any) {
          // no sample too close; also drop the lot when even its nearest outline point is far from the road
          return outline(l).every((p) => q.distanceToRoad(p.x, p.z) > farLot) ? null : l;
        }
      } else {
        if (dc - hd > farLot - 50) {
          let far = Infinity;
          for (const [x, z] of boxCorners(box)) far = Math.min(far, q.distanceToRoad(x, z));
          if (far > farLot) return null;
        }
        return l;
      }
      let progress = false;
      for (let e = 0; e < 4; e++) {
        if (!bad[e] || pulled[e]! + PULL_STEP > maxPull[e]!) continue;
        pulled[e]! += PULL_STEP;
        progress = true;
        if (e === 0) l = { ...l, v0: l.v0 + PULL_STEP };
        else if (e === 1) l = { ...l, v1: l.v1 - PULL_STEP };
        else if (e === 2) l = { ...l, u0: l.u0 + PULL_STEP };
        else l = { ...l, u1: l.u1 - PULL_STEP };
      }
      if (!progress) return null;
    }
    return null;
  };

  const accept = (l: Lot): boolean => {
    const box = lotBox(l);
    if (city.lotsDry && (wet(box.x, box.z) || boxCorners(box).some(([x, z]) => wet(x, z)))) return false;
    for (const o of opens) if (boxRectGap(box, o.rect) <= 0) return false;
    for (const lb of landmarkGround) if (boxGap(box, lb) <= LANDMARK_GAP) return false;
    if (channels.length > 0) {
      if (nearCanal(box.x, box.z, CANAL_MARGIN + Math.hypot(box.halfWidth, box.halfDepth)))
        for (const p of outline(l)) if (nearCanal(p.x, p.z, CANAL_MARGIN)) return false;
    }
    return true;
  };

  const blockRows = Math.max(1, Math.ceil(umax / cell) - Math.floor(umin / cell));
  for (let i = Math.floor(umin / cell); i < Math.ceil(umax / cell); i++) {
    yield (0.5 * (i - Math.floor(umin / cell))) / blockRows;
    for (let j = Math.floor(vmin / cell); j < Math.ceil(vmax / cell); j++) {
      if (j % 2 === 0) yield undefined;
      const bu0 = i * cell + inset;
      const bu1 = (i + 1) * cell - inset;
      const bv0 = j * cell + inset;
      const bv1 = (j + 1) * cell - inset;
      const W = Math.min(bu1 - bu0, bv1 - bv0);
      if (W < 2 * MIN_LOT) continue;
      const ccx = toX((bu0 + bu1) / 2, (bv0 + bv1) / 2);
      const ccz = toZ((bu0 + bu1) / 2, (bv0 + bv1) / 2);
      if (Math.abs(ccx) > half + cell || Math.abs(ccz) > half + cell) continue;
      const blockStyle = districtAt(ccx, ccz)?.style ?? "midrise";
      const [d0, d1] = STYLE_LOTS[blockStyle].depth;
      const maxD = (Math.min(bu1 - bu0, bv1 - bv0) - 0.5) / 2;
      const depth = (): number => Math.min(maxD, d0 + rngB() * (d1 - d0));
      const dA = depth();
      const dB = depth();
      const dC = depth();
      const dD = depth();
      const rows: { row: "u" | "v"; a0: number; a1: number; c0: number; c1: number }[] = [
        // row, along-range [a0, a1], across-range [c0, c1] (the lot depth)
        { row: "u", a0: bu0, a1: bu1, c0: bv0, c1: bv0 + dA },
        { row: "u", a0: bu0, a1: bu1, c0: bv1 - dB, c1: bv1 },
        { row: "v", a0: bv0 + dA, a1: bv1 - dB, c0: bu0, c1: bu0 + dC },
        { row: "v", a0: bv0 + dA, a1: bv1 - dB, c0: bu1 - dD, c1: bu1 },
      ];
      for (const row of rows) {
        const length = row.a1 - row.a0;
        if (length < MIN_LOT) continue;
        let cursor = row.a0;
        while (cursor < row.a1 - MIN_LOT + 1e-9) {
          const mid = (row.c0 + row.c1) / 2;
          const probeA = Math.min(row.a1, cursor + 10);
          const px = row.row === "u" ? toX(probeA, mid) : toX(mid, probeA);
          const pz = row.row === "u" ? toZ(probeA, mid) : toZ(mid, probeA);
          const style = districtAt(px, pz)?.style ?? "midrise";
          const lots = STYLE_LOTS[style];
          let w = lots.width[0] + rngB() * (lots.width[1] - lots.width[0]);
          if (row.a1 - cursor - w < lots.width[0] * 0.6) w = row.a1 - cursor;
          const gap = lots.gap[0] + rngB() * (lots.gap[1] - lots.gap[0]);
          const bseed = Math.floor(rngB() * 4294967296) >>> 0;
          const hr = rngB();
          const a0 = cursor;
          const a1 = Math.min(row.a1, cursor + w);
          cursor = a1 + gap;
          const lot: Lot =
            row.row === "u"
              ? { u0: a0, u1: a1, v0: row.c0, v1: row.c1, row: "u" }
              : { u0: row.c0, u1: row.c1, v0: a0, v1: a1, row: "v" };
          const box0 = lotBox(lot);
          const dist = districtAt(box0.x, box0.z);
          if (!dist) continue;
          const maxPull: [number, number, number, number] = [
            PULL_MAX * (lot.v1 - lot.v0),
            PULL_MAX * (lot.v1 - lot.v0),
            PULL_MAX * (lot.u1 - lot.u0),
            PULL_MAX * (lot.u1 - lot.u0),
          ];
          const fin = tryLot(lot, maxPull);
          if (!fin || !accept(fin)) continue;
          const box = lotBox(fin);
          let y = q.groundHeight(box.x, box.z);
          for (const [x, z] of boxCorners(box)) y = Math.min(y, q.groundHeight(x, z));
          const [h0, h1] = dist.heightRange;
          layout.buildings.push({
            x: box.x,
            y,
            z: box.z,
            halfWidth: box.halfWidth,
            halfDepth: box.halfDepth,
            heading: box.heading,
            height: Math.round((h0 + hr * (h1 - h0)) * 2) / 2,
            style: dist.style,
            seed: bseed,
          });
        }
      }
    }
  }

  // ---------------------------------------------------------------- explicit footprints (CitySpec.footprints)
  const footprints = city.footprints ?? [];
  if (footprints.length > 0) {
    const across = (h: number): [number, number] => [Math.cos(h), -Math.sin(h)];
    const along = (h: number): [number, number] => [Math.sin(h), Math.cos(h)];
    /** The box of a footprint trimmed to the across range [a0, a1] and the along range [l0, l1] (local metres from its centre). */
    interface FpBox {
      a0: number;
      a1: number;
      l0: number;
      l1: number;
    }
    const fpGround = (f: (typeof footprints)[number], t: FpBox): GroundBox => {
      const [ux, uz] = across(f.heading);
      const [vx, vz] = along(f.heading);
      const ca2 = (t.a0 + t.a1) / 2;
      const cl = (t.l0 + t.l1) / 2;
      return {
        x: f.x + ca2 * ux + cl * vx,
        z: f.z + ca2 * uz + cl * vz,
        halfWidth: (t.a1 - t.a0) / 2,
        halfDepth: (t.l1 - t.l0) / 2,
        heading: f.heading,
      };
    };
    /** Outline samples tagged with their face: 0 = l0, 1 = l1, 2 = a0, 3 = a1. */
    const fpOutline = (g: GroundBox): { x: number; z: number; edge: number }[] => {
      const c = boxCorners(g); // (+a,+l), (+a,-l), (-a,-l), (-a,+l)
      const out: { x: number; z: number; edge: number }[] = [];
      const edge = (e: number, a: [number, number], b: [number, number]): void => {
        const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / OUTLINE_STEP));
        for (let k = 0; k <= n; k++)
          out.push({ x: a[0] + ((b[0] - a[0]) * k) / n, z: a[1] + ((b[1] - a[1]) * k) / n, edge: e });
      };
      edge(0, c[1]!, c[2]!); // along = -hl
      edge(1, c[0]!, c[3]!); // along = +hl
      edge(2, c[2]!, c[3]!); // across = -ha
      edge(3, c[1]!, c[0]!); // across = +ha
      return out;
    };
    const stat = { wet: 0, road: 0, overlap: 0, landmark: 0, open: 0, fountain: 0, canal: 0 };
    interface Cand {
      i: number;
      b: CityBuilding;
      area: number;
      box: GroundBox;
    }
    const cands: Cand[] = [];
    const order = footprints
      .map((_, i) => i)
      .sort((a, b) => {
        const fa = footprints[a]!;
        const fb = footprints[b]!;
        return fb.halfWidth * fb.halfDepth - fa.halfWidth * fa.halfDepth || a - b;
      });
    const CELL = 32;
    const grid = new Map<number, number[]>(); // spatial hash of accepted footprints + grid buildings (indices into `placed`)
    interface Placed {
      box: GroundBox;
      area: number;
    }
    const placed: Placed[] = [];
    const cellsOf = (g: GroundBox, f: (key: number) => void): void => {
      const r = Math.hypot(g.halfWidth, g.halfDepth);
      for (let ix = Math.floor((g.x - r) / CELL); ix <= Math.floor((g.x + r) / CELL); ix++)
        for (let iz = Math.floor((g.z - r) / CELL); iz <= Math.floor((g.z + r) / CELL); iz++) f(ix * 65536 + iz);
    };
    const place = (g: GroundBox): void => {
      const id = placed.length;
      placed.push({ box: g, area: 4 * g.halfWidth * g.halfDepth });
      cellsOf(g, (k) => {
        const l = grid.get(k);
        if (l) l.push(id);
        else grid.set(k, [id]);
      });
    };
    const overlapsPlaced = (g: GroundBox): boolean => {
      let hit = false;
      cellsOf(g, (k) => {
        if (hit) return;
        for (const id of grid.get(k) ?? []) if (boxGap(g, placed[id]!.box) < -FOOTPRINT_SLIVER) hit = true;
      });
      return hit;
    };
    for (const b of layout.buildings) place(b);
    let n = 0;
    for (const i of order) {
      if (n++ % 50 === 0) yield 0.55 + (0.1 * n) / footprints.length;
      const f = footprints[i]!;
      const wetCentre = wet(f.x, f.z);
      if (wetCentre) {
        stat.wet++;
        continue;
      }
      let t: FpBox = { a0: -f.halfWidth, a1: f.halfWidth, l0: -f.halfDepth, l1: f.halfDepth };
      const maxPull = [
        FOOTPRINT_PULL_MAX * 2 * f.halfDepth,
        FOOTPRINT_PULL_MAX * 2 * f.halfDepth,
        FOOTPRINT_PULL_MAX * 2 * f.halfWidth,
        FOOTPRINT_PULL_MAX * 2 * f.halfWidth,
      ];
      const pulled = [0, 0, 0, 0];
      let ok = false;
      for (let iter = 0; iter < 120; iter++) {
        if (t.a1 - t.a0 < MIN_FOOTPRINT || t.l1 - t.l0 < MIN_FOOTPRINT) break;
        const g = fpGround(f, t);
        const dc = q.distanceToRoad(g.x, g.z);
        const hd = Math.hypot(g.halfWidth, g.halfDepth);
        if (dc - hd >= farLot) break;
        const samples = fpOutline(g);
        if (dc - hd >= sidewalk + SIDEWALK_SLACK) {
          if (dc - hd > farLot - 50 && samples.every((p) => q.distanceToRoad(p.x, p.z) > farLot)) break;
          ok = true;
          break;
        }
        const bad = [false, false, false, false];
        let any = false;
        let near = false;
        for (const p of samples) {
          const d = q.distanceToRoad(p.x, p.z);
          if (d < sidewalk + SIDEWALK_SLACK) {
            bad[p.edge] = true;
            any = true;
          }
          if (d <= farLot) near = true;
        }
        if (!any) {
          ok = near;
          break;
        }
        let progress = false;
        for (let e = 0; e < 4; e++) {
          if (!bad[e] || pulled[e]! + FOOTPRINT_PULL_STEP > maxPull[e]!) continue;
          pulled[e]! += FOOTPRINT_PULL_STEP;
          progress = true;
          if (e === 0) t = { ...t, l0: t.l0 + FOOTPRINT_PULL_STEP };
          else if (e === 1) t = { ...t, l1: t.l1 - FOOTPRINT_PULL_STEP };
          else if (e === 2) t = { ...t, a0: t.a0 + FOOTPRINT_PULL_STEP };
          else t = { ...t, a1: t.a1 - FOOTPRINT_PULL_STEP };
        }
        if (!progress) break;
      }
      if (!ok) {
        stat.road++; // too close to the road after trimming, too small, or beyond `reach`
        continue;
      }
      const g = fpGround(f, t);
      const drop = (k: keyof typeof stat): void => {
        stat[k]++;
      };
      if (opens.some((o) => boxRectGap(g, o.rect) <= 0)) {
        drop("open");
        continue;
      }
      if (landmarkGround.some((lb) => boxGap(g, lb) <= LANDMARK_GAP)) {
        drop("landmark");
        continue;
      }
      if (
        layout.fountains.some(
          (fo) =>
            orientedBoxDistance(fo.x, fo.z, g.x, g.z, g.halfWidth, g.halfDepth, g.heading) <=
            fo.radius + FOUNTAIN_MARGIN,
        )
      ) {
        drop("fountain");
        continue;
      }
      if (
        channels.length > 0 &&
        nearCanal(g.x, g.z, CANAL_MARGIN + Math.hypot(g.halfWidth, g.halfDepth)) &&
        fpOutline(g).some((p) => nearCanal(p.x, p.z, CANAL_MARGIN))
      ) {
        drop("canal");
        continue;
      }
      if (overlapsPlaced(g)) {
        drop("overlap");
        continue;
      }
      place(g);
      const seedRng = mulberry32((seed ^ Math.imul(i + 1, 0x85ebca6b)) >>> 0);
      cands.push({
        i,
        area: g.halfWidth * g.halfDepth,
        box: g,
        b: {
          x: g.x,
          y: dryGround(g),
          z: g.z,
          halfWidth: g.halfWidth,
          halfDepth: g.halfDepth,
          heading: g.heading,
          height: f.height,
          style: f.style,
          seed: Math.floor(seedRng() * 4294967296) >>> 0,
        },
      });
    }
    cands.sort((a, b) => a.i - b.i);
    for (const c of cands) layout.buildings.push(c.b);
    // touching boxes whose road-facing planes step by a few cm: make them flush (no catch for a sliding car)
    const snap = snapBuildingFaces(layout.buildings, (x, z) => q.distanceToRoad(x, z));
    layout.footprintStats = {
      total: footprints.length,
      kept: cands.length,
      dropped: footprints.length - cands.length,
      reasons: stat,
      snap,
    };
  }

  // what backs the boundary wall and blocks street furniture: the buildings and the landmark boxes
  const solidBoxes: CityBuilding[] = [
    ...layout.buildings,
    ...layout.landmarkBoxes.map((b) => ({
      x: b.x,
      y: b.y,
      z: b.z,
      halfWidth: b.halfWidth,
      halfDepth: b.halfDepth,
      heading: b.heading,
      height: b.height,
      style: "midrise" as const,
      seed: 0,
    })),
    ...(layout.containers ?? []).map((b) => ({
      x: b.x,
      y: b.y,
      z: b.z,
      halfWidth: b.halfWidth,
      halfDepth: b.halfDepth,
      heading: b.heading,
      height: bayHeight(b),
      style: "warehouse" as const,
      seed: 0,
    })),
  ];
  const index = new BuildingIndex(solidBoxes);

  // ---------------------------------------------------------------- blockades and side-street stubs
  const rngK = stage(1);
  interface Sample {
    x: number;
    z: number;
    open: boolean;
    /** wet, reachable from the road off the bridges, and no quay coping within QUAY_RAIL_COPING (stage 10 railing) */
    rail: boolean;
  }
  const quayRailOn = map.terrain.land !== undefined && map.boundary.wallWater === true && waterLevel !== undefined;
  const bridgeFrames: { x: number; z: number; r: number }[] = [];
  if (quayRailOn)
    for (const b of map.bridges ?? [])
      for (let d = b.from; d <= b.to + 2; d += 4) {
        const f = q.frameAt(Math.min(d, b.to));
        bridgeFrames.push({ x: f.x, z: f.z, r: f.halfWidth + QUAY_RAIL_BRIDGE_MARGIN });
      }
  const landEdges: number[] = [];
  if (quayRailOn)
    for (const poly of map.terrain.land!.polygons)
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++)
        landEdges.push(poly[j]![0], poly[j]![1], poly[i]![0], poly[i]![1]);
  const quayRailSpot = (x: number, z: number): boolean => {
    if (!quayRailOn || !wet(x, z) || q.distanceToRoad(x, z) > QUAY_RAIL_REACH) return false;
    for (const b of bridgeFrames) if (Math.hypot(x - b.x, z - b.z) < b.r) return false;
    for (let i = 0; i < landEdges.length; i += 4)
      if (segDist(x, z, landEdges[i]!, landEdges[i + 1]!, landEdges[i + 2]!, landEdges[i + 3]!) < QUAY_RAIL_COPING)
        return false;
    return true;
  };
  const railContours: Sample[][] = [];
  const mouthMargin = inset;
  const stubsOn = city.streetStubs !== false;
  /** Grid line crossed by a piece: the street axis it blocks, if the piece spans a side street. */
  const streetOf = (mx: number, mz: number, dx: number, dz: number): { axis: "u" | "v"; k: number } | null => {
    const u = toU(mx, mz);
    const v = toV(mx, mz);
    const du = dx * ca - dz * sa;
    const dv = dx * sa + dz * ca;
    const ku = Math.round(u / cell);
    const kv = Math.round(v / cell);
    if (!stubsOn) return null;
    if (Math.abs(u - ku * cell) < mouthMargin && Math.abs(du) > 0.8) return { axis: "u", k: ku };
    if (Math.abs(v - kv * cell) < mouthMargin && Math.abs(dv) > 0.8) return { axis: "v", k: kv };
    return null;
  };
  const stubs: { axis: "u" | "v"; k: number; dir: number; s0: number; s1: number }[] = [];
  const rngS = stage(2);
  for (const contour of q.boundary) {
    // samples every SAMPLE_STEP metres along the closed contour
    const samples: Sample[] = [];
    let carry = 0;
    for (let i = 0; i < contour.length; i++) {
      if (i % 8 === 0) yield undefined;
      const a = contour[i]!;
      const b = contour[(i + 1) % contour.length]!;
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      let t = carry;
      while (t < len) {
        const x = a.x + ((b.x - a.x) * t) / len;
        const z = a.z + ((b.z - a.z) * t) / len;
        samples.push({ x, z, open: !wet(x, z) && index.nearest(x, z, BACKED) >= BACKED, rail: quayRailSpot(x, z) });
        t += SAMPLE_STEP;
      }
      carry = t - len;
    }
    const n = samples.length;
    if (n === 0) continue;
    if (quayRailOn) railContours.push(samples);
    let first = samples.findIndex((s) => !s.open);
    if (first < 0) first = 0;
    for (let k = 0; k < n;) {
      const idx = (first + k) % n;
      if (!samples[idx]!.open) {
        k++;
        continue;
      }
      let end = k;
      while (end + 1 < n && samples[(first + end + 1) % n]!.open) end++;
      // split the run k..end into straight pieces of at most MAX_PIECE metres
      let i0 = k;
      while (i0 <= end) {
        const p0 = samples[(first + i0) % n]!;
        let i1 = i0;
        while (i1 + 1 <= end) {
          const pn = samples[(first + i1 + 1) % n]!;
          if (Math.hypot(pn.x - p0.x, pn.z - p0.z) > MAX_PIECE) break;
          let ok = true;
          for (let m = i0 + 1; m <= i1; m++) {
            const pm = samples[(first + m) % n]!;
            if (segDist(pm.x, pm.z, p0.x, p0.z, pn.x, pn.z) > 0.6) {
              ok = false;
              break;
            }
          }
          if (!ok) break;
          i1++;
        }
        const p1 = samples[(first + i1) % n]!;
        let dx = p1.x - p0.x;
        let dz = p1.z - p0.z;
        let len = Math.hypot(dx, dz);
        if (len < 1e-6) {
          // a single sample: use the contour direction
          const nx = samples[(first + i1 + 1) % n]!;
          dx = nx.x - p0.x;
          dz = nx.z - p0.z;
          len = Math.hypot(dx, dz) || 1;
        }
        dx /= len;
        dz /= len;
        // extend by 1 m at both ends: the unbacked region reaches up to one step beyond the last open sample
        const x0 = p0.x - dx;
        const z0 = p0.z - dz;
        const x1 = p1.x + dx;
        const z1 = p1.z + dz;
        const mx = (x0 + x1) / 2;
        const mz = (z0 + z1) / 2;
        const pieceLen = Math.hypot(x1 - x0, z1 - z0);
        const street = streetOf(mx, mz, dx, dz);
        const r = rngK();
        const bseed = Math.floor(rngK() * 4294967296) >>> 0;
        let kind: BlockadeKind = "railing";
        if (street)
          kind = r < 0.5 ? "jersey" : r < 0.85 ? "fence" : pieceLen >= 7 && pieceLen <= 14 ? "truck" : "jersey";
        layout.blockades.push({ x0, z0, x1, z1, y: q.groundHeight(mx, mz), kind, seed: bseed });
        if (street) {
          // side street: walk along the street axis toward the route until on the road
          const axisU = street.axis === "v"; // street along U when it is a v-line
          const along0 = axisU ? toU(mx, mz) : toV(mx, mz);
          const fixed = street.k * cell;
          const at = (a: number): [number, number] =>
            axisU ? [toX(a, fixed), toZ(a, fixed)] : [toX(fixed, a), toZ(fixed, a)];
          let found: { dir: number; s: number } | null = null;
          for (let s = 0; s <= 40 && !found; s += 0.5)
            for (const dir of [1, -1]) {
              const [x, z] = at(along0 + dir * s);
              if (q.distanceToRoad(x, z) <= 0) {
                found = { dir, s };
                break;
              }
            }
          if (found) {
            const out = -found.dir; // away from the road
            const sRoad = along0 + found.dir * found.s;
            const sEnd = along0 + out * 30;
            const dup = stubs.find(
              (st) =>
                st.axis === (axisU ? "v" : "u") && st.k === street.k && st.dir === out && Math.abs(st.s0 - sRoad) < 8,
            );
            if (dup) dup.s1 = out > 0 ? Math.max(dup.s1, sEnd) : Math.min(dup.s1, sEnd);
            else stubs.push({ axis: axisU ? "v" : "u", k: street.k, dir: out, s0: sRoad, s1: sEnd });
          }
        }
        i0 = i1 + 1;
      }
      k = end + 1;
    }
  }
  // visible quayside railing where the invisible wall meets a bare slope (the coast is further out than the forced
  // quay strip and no coping covers it); own RNG stage, appended after every other blockade
  if (quayRailOn) {
    const rngQ = stage(10);
    for (const samples of railContours) {
      yield undefined;
      const n = samples.length;
      let first = samples.findIndex((s) => !s.rail);
      if (first < 0) first = 0;
      for (let k = 0; k < n;) {
        if (!samples[(first + k) % n]!.rail) {
          k++;
          continue;
        }
        let end = k;
        while (end + 1 < n && samples[(first + end + 1) % n]!.rail) end++;
        let i0 = k;
        while (i0 <= end) {
          const p0 = samples[(first + i0) % n]!;
          let i1 = i0;
          while (i1 + 1 <= end) {
            const pn = samples[(first + i1 + 1) % n]!;
            if (Math.hypot(pn.x - p0.x, pn.z - p0.z) > MAX_PIECE) break;
            let ok = true;
            for (let m = i0 + 1; m <= i1; m++) {
              const pm = samples[(first + m) % n]!;
              if (segDist(pm.x, pm.z, p0.x, p0.z, pn.x, pn.z) > 0.6) {
                ok = false;
                break;
              }
            }
            if (!ok) break;
            i1++;
          }
          const p1 = samples[(first + i1) % n]!;
          let dx = p1.x - p0.x;
          let dz = p1.z - p0.z;
          let len = Math.hypot(dx, dz);
          if (len < 1e-6) {
            const nx = samples[(first + i1 + 1) % n]!;
            dx = nx.x - p0.x;
            dz = nx.z - p0.z;
            len = Math.hypot(dx, dz) || 1;
          }
          dx /= len;
          dz /= len;
          const x0 = p0.x - dx;
          const z0 = p0.z - dz;
          const x1 = p1.x + dx;
          const z1 = p1.z + dz;
          const bseed = Math.floor(rngQ() * 4294967296) >>> 0;
          layout.blockades.push({
            x0,
            z0,
            x1,
            z1,
            y: q.groundHeight((x0 + x1) / 2, (z0 + z1) / 2),
            kind: "railing",
            seed: bseed,
          });
          i0 = i1 + 1;
        }
        k = end + 1;
      }
    }
  }
  yield 0.7;
  for (const st of stubs) {
    yield undefined;
    const axisU = st.axis === "v";
    const fixed = st.k * cell;
    const mid = (st.s0 + st.s1) / 2;
    const cx = axisU ? toX(mid, fixed) : toX(fixed, mid);
    const cz = axisU ? toZ(mid, fixed) : toZ(fixed, mid);
    // the street axis direction away from the road, as a heading
    const ax = axisU ? ca : sa;
    const az = axisU ? -sa : ca;
    const heading = Math.atan2(ax * st.dir, az * st.dir);
    layout.streets.push({
      x: cx,
      y: q.groundHeight(cx, cz),
      z: cz,
      heading,
      halfWidth: SIDE_STREET_HALF,
      halfLength: Math.abs(st.s1 - st.s0) / 2,
    });
    // traffic light at the street's road corner, on a seeded side
    const side0 = rngS() < 0.5 ? 1 : -1;
    const lightSeed = Math.floor(rngS() * 4294967296) >>> 0;
    let px = NaN;
    let pz = NaN;
    // the road corner on a seeded side; where that spot is on the road (a street joining at a bend) take the other
    // side, or move out along the street
    search: for (let off = 1.2; off <= 6; off += 1.2)
      for (const side of [side0, -side0]) {
        const sx = axisU ? toX(st.s0 + st.dir * off, fixed) : toX(fixed, st.s0 + st.dir * off);
        const sz = axisU ? toZ(st.s0 + st.dir * off, fixed) : toZ(fixed, st.s0 + st.dir * off);
        const x = sx + -az * side * (SIDE_STREET_HALF + 0.8);
        const z = sz + ax * side * (SIDE_STREET_HALF + 0.8);
        if (q.distanceToRoad(x, z) > 0.8 && index.nearest(x, z, 1) >= 1) {
          px = x;
          pz = z;
          break search;
        }
      }
    if (Number.isNaN(px)) continue;
    layout.props.push({
      kind: "trafficLight",
      x: px,
      y: q.groundHeight(px, pz),
      z: pz,
      heading: Math.atan2(-ax * st.dir, -az * st.dir),
      seed: lightSeed,
    });
  }

  // ---------------------------------------------------------------- props
  const clear = (x: number, z: number, r: number): boolean => index.nearest(x, z, r) >= r;
  const noDistricts = city.districts.length === 0;
  const bridges = map.bridges ?? [];
  const onBridge = (s: number): boolean => bridges.some((b) => s >= b.from - 2 && s <= b.to + 2);
  const frameStep = 2;
  const nFrames = Math.max(1, Math.round(q.length / frameStep));
  /** The route direction in grid coordinates and whether (x, z) sits in the mouth of a side street. */
  const inMouth = (x: number, z: number, heading: number): boolean => {
    if (!stubsOn) return false;
    const u = toU(x, z);
    const v = toV(x, z);
    const dx = Math.sin(heading);
    const dz = Math.cos(heading);
    const du = dx * ca - dz * sa;
    const dv = dx * sa + dz * ca;
    const m = SIDE_STREET_HALF + 1.5;
    if (Math.abs(u - Math.round(u / cell) * cell) < m && Math.abs(dv) < 0.9) return true;
    if (Math.abs(v - Math.round(v / cell) * cell) < m && Math.abs(du) < 0.9) return true;
    return false;
  };
  const pushProp = (kind: CityPropKind, x: number, z: number, heading: number, rng: () => number): void => {
    layout.props.push({ kind, x, y: q.groundHeight(x, z), z, heading, seed: Math.floor(rng() * 4294967296) >>> 0 });
  };
  /** A spot at lateral offset `lat` (+ right) of the road frame at `s`, facing the road, if it is a legal prop spot. */
  const roadSpot = (s: number, lat: number, minBuilding: number): { x: number; z: number; heading: number } | null => {
    const f = q.frameAt(s);
    const x = f.x + Math.cos(f.heading) * lat;
    const z = f.z - Math.sin(f.heading) * lat;
    if (onBridge(((s % q.length) + q.length) % q.length)) return null;
    if (wet(x, z) || inMouth(x, z, f.heading) || !clear(x, z, minBuilding)) return null;
    return { x, z, heading: f.heading + (lat > 0 ? -Math.PI / 2 : Math.PI / 2) };
  };

  // streetlights: both sides every ~32 m
  const rngL = stage(3);
  yield 0.8;
  for (let s = 0; s < q.length; s += 32) {
    if (s % 512 === 0) yield undefined;
    for (const side of [1, -1]) {
      const f = q.frameAt(s);
      const spot = roadSpot(s, side * (f.halfWidth + 0.7), 1.5);
      if (spot) pushProp("lamp", spot.x, spot.z, spot.heading, rngL);
      else rngL();
    }
  }
  // elevated decks (an expressway, ELEVATED_DECK m or more above the ground): lamps on both parapets every
  // ELEVATED_LAMP_STEP m, standing on the deck (y = the road surface) at the parapet's middle; the ground lamps above
  // skip every bridge
  const rngE = stage(9);
  for (let s = 0; s < q.length; s += ELEVATED_LAMP_STEP) {
    if (!onBridge(s)) continue;
    const f = q.frameAt(s);
    for (const side of [1, -1]) {
      const lat = side * (f.halfWidth + PARAPET_MID);
      const x = f.x + Math.cos(f.heading) * lat;
      const z = f.z - Math.sin(f.heading) * lat;
      if (f.y - q.groundHeight(x, z) < ELEVATED_DECK) continue;
      if (q.distanceToRoad(x, z) <= 0) continue; // over a road passing underneath
      layout.props.push({
        kind: "lamp",
        x,
        y: f.y,
        z,
        heading: f.heading + (side > 0 ? -Math.PI / 2 : Math.PI / 2),
        seed: Math.floor(rngE() * 4294967296) >>> 0,
      });
    }
  }
  // tree pits mid-sidewalk every ~16 m (offset from the lamps), seeded gaps, only in midrise / oldtown
  const rngT = stage(4);
  yield 0.9;
  for (let s = 8; s < q.length; s += 16) {
    if (s % 256 === 8) yield undefined;
    for (const side of [1, -1]) {
      const f = q.frameAt(s);
      const gapRoll = rngT();
      const spot = roadSpot(s, side * (f.halfWidth + sidewalk / 2), 1.5);
      if (!spot || gapRoll < 0.25) continue;
      const st =
        districtAt(spot.x, spot.z)?.style ?? (noDistricts ? index.nearestStyle(spot.x, spot.z, 30) : undefined);
      if (st === "midrise" || st === "oldtown") pushProp("treePit", spot.x, spot.z, spot.heading, rngT);
    }
  }
  // benches every ~60 m near the building line
  const rngBn = stage(5);
  for (let s = 20; s < q.length; s += 60) {
    const ss = s + (rngBn() - 0.5) * 20;
    const side = rngBn() < 0.5 ? 1 : -1;
    for (const sd of [side, -side]) {
      const f = q.frameAt(ss);
      const spot = roadSpot(ss, sd * (f.halfWidth + Math.max(2, sidewalk - 1.6)), 1.5);
      if (spot && index.nearest(spot.x, spot.z, 8) < 8) {
        pushProp("bench", spot.x, spot.z, spot.heading, rngBn);
        break;
      }
    }
  }
  // bollards: plaza edges and the outside of tight corners
  const rngBo = stage(6);
  for (const p of layout.plazas) {
    const edges: [number, number, number, number][] = [
      [p[0], p[1], p[2], p[1]],
      [p[2], p[1], p[2], p[3]],
      [p[2], p[3], p[0], p[3]],
      [p[0], p[3], p[0], p[1]],
    ];
    for (const [ax, az, bx, bz] of edges) {
      const len = Math.hypot(bx - ax, bz - az);
      const nb = Math.max(1, Math.floor(len / 3));
      for (let k = 0; k <= nb; k++) {
        const x = ax + ((bx - ax) * k) / nb;
        const z = az + ((bz - az) * k) / nb;
        if (q.distanceToRoad(x, z) > 1 && clear(x, z, 1.5) && !wet(x, z)) pushProp("bollard", x, z, 0, rngBo);
      }
    }
  }
  {
    const hs: number[] = [];
    for (let k = 0; k <= nFrames; k++) hs.push(q.frameAt(k * frameStep).heading);
    let k = 0;
    while (k < nFrames) {
      const dh = wrapAngle(hs[k + 1]! - hs[k]!);
      if (Math.abs(dh) / frameStep <= 1 / 30) {
        k++;
        continue;
      }
      let end = k;
      let total = 0;
      while (end < nFrames && Math.abs(wrapAngle(hs[end + 1]! - hs[end]!)) / frameStep > 1 / 30) {
        total += wrapAngle(hs[end + 1]! - hs[end]!);
        end++;
      }
      if (Math.abs(total) > 1) {
        const outside = total > 0 ? -1 : 1; // a right turn (heading grows) has its outside on the left
        for (let s = k * frameStep; s <= end * frameStep; s += 3.5) {
          const f = q.frameAt(s);
          const lat = outside * (f.halfWidth + 1);
          const x = f.x + Math.cos(f.heading) * lat;
          const z = f.z - Math.sin(f.heading) * lat;
          if (!onBridge(s) && !wet(x, z) && clear(x, z, 1.5)) pushProp("bollard", x, z, f.heading, rngBo);
        }
      }
      k = end + 1;
    }
  }
  // park trees inside park rects, ~9 m spacing (jittered), clear of the boundary
  const rngP = stage(7);
  yield 0.95;
  for (const p of layout.parks) {
    for (let x = p[0] + 4; x < p[2] - 2; x += 9)
      for (let z = p[1] + 4; z < p[3] - 2; z += 9) {
        const jx = x + (rngP() - 0.5) * 5;
        const jz = z + (rngP() - 0.5) * 5;
        if (jx < p[0] || jx > p[2] || jz < p[1] || jz > p[3]) continue;
        if (q.distanceToRoad(jx, jz) > q.boundaryDistance + 2 && !wet(jx, jz))
          pushProp("parkTree", jx, jz, rngP() * Math.PI * 2, rngP);
      }
  }
  // New York palette: cabs, steam stacks, subway entrances, street signs, hydrants, hot-dog carts and park-edge carriages
  // (their own stage, so other palettes' props are untouched)
  if (city.palette === "newyork") {
    const rngN = stage(11);
    yield 0.96;
    const kinds: (CityPropKind | null)[] = [
      "taxi",
      "taxi",
      "steamStack",
      "subwayGlobe",
      "streetSign",
      "streetSign",
      "hydrant",
      "hydrant",
      "hotdogCart",
      null,
    ];
    for (let s = 30; s < q.length; s += 22) {
      if (s % 256 < 22) yield undefined;
      const side = rngN() < 0.5 ? 1 : -1;
      const kind = kinds[Math.floor(rngN() * kinds.length)]!;
      const jitter = rngN() * 8;
      if (!kind) continue;
      const f = q.frameAt(s + jitter);
      const off = kind === "taxi" ? 1.3 : kind === "steamStack" ? 0.4 : Math.max(1.4, sidewalk * 0.5);
      const spot = roadSpot(s + jitter, side * (f.halfWidth + off), 1.5);
      if (!spot) continue;
      // a taxi parks along the kerb: its length runs along the road
      pushProp(kind, spot.x, spot.z, kind === "taxi" ? spot.heading + Math.PI / 2 : spot.heading, rngN);
    }
    for (const p of layout.parks) {
      for (const [x0, z0, x1, z1] of [
        [p[0], p[1] - 4, p[2], p[1] - 4],
        [p[0], p[3] + 4, p[2], p[3] + 4],
      ] as const) {
        const len = Math.hypot(x1 - x0, z1 - z0);
        for (let d = 14; d < len - 8; d += 38 + rngN() * 20) {
          const x = x0 + ((x1 - x0) * d) / len;
          const z = z0 + ((z1 - z0) * d) / len;
          if (q.distanceToRoad(x, z) > 7 && !wet(x, z) && clear(x, z, 1)) pushProp("carriage", x, z, Math.PI / 2, rngN);
        }
      }
    }
  }
  // London palette: double-deckers and black cabs parked at the kerb, red phone boxes, pillar boxes, Belisha beacons, and
  // dolphin lamp posts (their own stage, so other palettes' props are untouched)
  if (city.palette === "london") {
    const rngO = stage(12);
    yield 0.96;
    const kinds: (CityPropKind | null)[] = [
      "bus",
      "blackCab",
      "blackCab",
      "phoneBox",
      "pillarBox",
      "belisha",
      "dolphinLamp",
      "dolphinLamp",
      "parkTree",
      "parkTree",
      "parkTree",
      null,
    ];
    for (let s = 26; s < q.length; s += 20) {
      if (s % 256 < 20) yield undefined;
      const side = rngO() < 0.5 ? 1 : -1;
      const kind = kinds[Math.floor(rngO() * kinds.length)]!;
      const jitter = rngO() * 8;
      if (!kind) continue;
      const f = q.frameAt(s + jitter);
      const vehicle = kind === "bus" || kind === "blackCab";
      const off = vehicle ? (kind === "bus" ? 1.6 : 1.3) : Math.max(1.3, sidewalk * 0.5);
      const spot = roadSpot(s + jitter, side * (f.halfWidth + off), 1.5);
      if (!spot) continue;
      pushProp(kind, spot.x, spot.z, vehicle ? spot.heading + Math.PI / 2 : spot.heading, rngO);
    }
  }
  // London palette: rows of plane trees along named arc ranges (CitySpec.treeRows; their own stage)
  if (city.palette === "london" && city.treeRows) {
    const rngR = stage(13);
    for (const row of city.treeRows) {
      const step = row.spacing ?? 14;
      for (let s = row.from; s < row.to; s += step) {
        const f = q.frameAt(s);
        const spot = roadSpot(s, row.side * (f.halfWidth + Math.max(1.4, sidewalk * 0.6)), 1.5);
        if (spot) pushProp("parkTree", spot.x, spot.z, rngR() * Math.PI * 2, rngR);
        else {
          rngR();
          rngR();
        }
      }
    }
  }
  // no street furniture inside or right at a fountain's basin
  if (layout.fountains.length > 0)
    layout.props = layout.props.filter((p) =>
      layout.fountains.every((f) => Math.hypot(p.x - f.x, p.z - f.z) > f.radius + 1),
    );
  const onRoad = q.onRoad;
  if (onRoad) layout.props = layout.props.filter((p) => !onRoad(p.x, p.y, p.z));
  const noProps = q.noProps;
  if (noProps) {
    layout.props = layout.props.filter((p) => !noProps(p.x, p.z));
    // a side street of the grid above ends at the tube wall: none of its asphalt inside (both ends and the middle)
    layout.streets = layout.streets.filter((st) => {
      const ax = Math.sin(st.heading) * st.halfLength;
      const az = Math.cos(st.heading) * st.halfLength;
      return !noProps(st.x, st.z) && !noProps(st.x + ax, st.z + az) && !noProps(st.x - ax, st.z - az);
    });
  }
  return layout;
}
