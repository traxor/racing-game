// Container yard (v31 Container Port): the pure layout of the stacked shipping containers of `CitySpec.containers`.
// Deterministic (seeded) and DOM-free, so the sim, the server and the browser see the same stacks. A block rect is cut into
// rows of standard 40 ft containers (12.19 x 2.44 x 2.59 m); neighbouring containers across a row form a bay that shares
// its stack height and is one solid box for physics and for the bots. Bays that would come closer to the road than `gap` are
// split into single containers and those that still do not fit are left out, so the stacks follow curves with a ragged
// edge instead of cutting into the road.
import type { CityContainers, ContainerPalette } from "../maps/types";
import type { Sliced } from "../core/slicing";

/** An oriented box on the ground (the same shape as City.ts's GroundBox; not imported, City imports this module). */
interface GroundBox {
  x: number;
  z: number;
  halfWidth: number;
  halfDepth: number;
  heading: number;
}

/** The four corners (x, z) of a box: across axis (cos h, -sin h), along axis (sin h, cos h). */
function boxCorners(b: GroundBox): [number, number][] {
  const c = Math.cos(b.heading);
  const s = Math.sin(b.heading);
  const out: [number, number][] = [];
  for (const [a, l] of [
    [1, 1],
    [1, -1],
    [-1, -1],
    [-1, 1],
  ] as const) {
    out.push([b.x + a * b.halfWidth * c + l * b.halfDepth * s, b.z - a * b.halfWidth * s + l * b.halfDepth * c]);
  }
  return out;
}

/** A 40 ft container, metres. */
export const CONTAINER_SIZE = { length: 12.19, width: 2.44, height: 2.59 } as const;
/** Pitch of containers side by side across a row, metres (width plus a hand's gap) and end to end along it. */
export const CONTAINER_PITCH = { across: 2.5, along: 12.5 } as const;
/** Most levels a stack gets. */
export const MAX_LEVELS = 6;
/** Default containers per bay and reach from the road. */
const DEFAULT_BAY = 4;
const DEFAULT_REACH = 40;
/** Outline samples are this far apart, metres. */
const OUTLINE_STEP = 2;

/** One bay of containers: `n` side by side across, `levels` high. `heading` 0 = +Z (long axis along heading). */
export interface ContainerBay {
  x: number;
  /** Ground height at the base. */
  y: number;
  z: number;
  heading: number;
  /** Half-extent across `heading` (n containers) and along it (one container). */
  halfWidth: number;
  halfDepth: number;
  n: number;
  levels: number;
  palette: ContainerPalette;
  /** Variation seed (colours, weathering), uint32. */
  seed: number;
}

/** Collider height of a bay, metres. */
export const bayHeight = (b: Pick<ContainerBay, "levels">): number => b.levels * CONTAINER_SIZE.height;

export interface ContainerQueries {
  /** Horizontal distance to the nearest road edge; negative on the road. */
  distanceToRoad(x: number, z: number): number;
  groundHeight(x: number, z: number): number;
  /** Water (or any ground a container cannot stand on). */
  wet(x: number, z: number): boolean;
}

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

/** Outline samples of a box: its corners and a sample every OUTLINE_STEP metres along each edge. */
function outline(b: GroundBox, out: [number, number][]): void {
  out.length = 0;
  const c = boxCorners(b);
  for (let i = 0; i < 4; i++) {
    const a = c[i]!;
    const d = c[(i + 1) % 4]!;
    const len = Math.hypot(d[0] - a[0], d[1] - a[1]);
    const k = Math.max(1, Math.ceil(len / OUTLINE_STEP));
    for (let j = 0; j < k; j++) out.push([a[0] + ((d[0] - a[0]) * j) / k, a[1] + ((d[1] - a[1]) * j) / k]);
  }
  out.push([b.x, b.z]);
}

/** The bays of `spec` (empty when it has no blocks). A resumable computation: a safe point per row. */
export function* buildContainerYardGen(
  spec: CityContainers,
  q: ContainerQueries,
  seed: number,
): Sliced<ContainerBay[]> {
  const bays: ContainerBay[] = [];
  const defaultBay = Math.max(1, Math.floor(spec.bay ?? DEFAULT_BAY));
  const reach = spec.reach ?? DEFAULT_REACH;
  const pts: [number, number][] = [];
  const tryBox = (box: GroundBox): boolean => {
    outline(box, pts);
    let nearest = Infinity;
    for (const [x, z] of pts) {
      const d = q.distanceToRoad(x, z);
      if (d < spec.gap) return false;
      if (d < nearest) nearest = d;
      if (q.wet(x, z)) return false;
    }
    return nearest <= reach;
  };
  let blockNo = 0;
  for (const block of spec.blocks) {
    const rng = mulberry32((seed ^ Math.imul(blockNo + 1, 0x9e3779b1)) >>> 0);
    blockNo++;
    const bay = Math.max(1, Math.floor(block.bay ?? defaultBay));
    const [x0, z0, x1, z1] = block.rect;
    const alongX = block.axis === "x";
    const heading = alongX ? Math.PI / 2 : 0;
    // rows along the long axis, bay groups across it
    const lenAlong = alongX ? x1 - x0 : z1 - z0;
    const lenAcross = alongX ? z1 - z0 : x1 - x0;
    const rows = Math.floor(lenAlong / CONTAINER_PITCH.along);
    const groups = Math.floor(lenAcross / (CONTAINER_PITCH.across * bay));
    const [lo, hi] = block.levels;
    const level0 = Math.max(1, Math.min(MAX_LEVELS, lo));
    const level1 = Math.max(level0, Math.min(MAX_LEVELS, hi));
    for (let iR = 0; iR < rows; iR++) {
      yield undefined;
      // the stack height walks up and down along the row (a neighbour is at most one level apart), with a seeded
      // aisle now and then
      let levels = level0 + Math.floor(rng() * (level1 - level0 + 1));
      const alongC = (alongX ? x0 : z0) + (iR + 0.5) * CONTAINER_PITCH.along;
      for (let iG = 0; iG < groups; iG++) {
        const step = rng();
        if (step < 0.3 && levels > level0) levels--;
        else if (step > 0.7 && levels < level1) levels++;
        if (rng() < 0.04) continue; // an aisle
        const bseed = Math.floor(rng() * 4294967296) >>> 0;
        const acrossC0 = (alongX ? z0 : x0) + iG * CONTAINER_PITCH.across * bay;
        const place = (n: number, offset: number): void => {
          const ac = acrossC0 + (offset + n / 2) * CONTAINER_PITCH.across;
          const cx = alongX ? alongC : ac;
          const cz = alongX ? ac : alongC;
          const box: GroundBox = {
            x: cx,
            z: cz,
            halfWidth: (n * CONTAINER_PITCH.across) / 2 - 0.03,
            halfDepth: CONTAINER_SIZE.length / 2,
            heading,
          };
          if (!tryBox(box)) return;
          let y = q.groundHeight(cx, cz);
          for (const [x, z] of boxCorners(box)) y = Math.min(y, q.groundHeight(x, z));
          bays.push({
            x: cx,
            y,
            z: cz,
            heading,
            halfWidth: box.halfWidth,
            halfDepth: box.halfDepth,
            n,
            levels,
            palette: block.palette,
            seed: (bseed ^ Math.imul(offset + 1, 0x85ebca6b)) >>> 0,
          });
        };
        if (
          tryBox({
            x: alongX ? alongC : acrossC0 + (bay * CONTAINER_PITCH.across) / 2,
            z: alongX ? acrossC0 + (bay * CONTAINER_PITCH.across) / 2 : alongC,
            halfWidth: (bay * CONTAINER_PITCH.across) / 2 - 0.03,
            halfDepth: CONTAINER_SIZE.length / 2,
            heading,
          })
        )
          place(bay, 0);
        else for (let k = 0; k < bay; k++) place(1, k);
      }
    }
  }
  return bays;
}

/** Block palette colours: sRGB bases of the colour families (weathered paint, nothing like a real shipping line's livery). */
export const CONTAINER_COLORS: Record<Exclude<ContainerPalette, "mixed">, [number, number, number][]> = {
  red: [
    [0.5, 0.14, 0.11],
    [0.58, 0.2, 0.14],
    [0.42, 0.11, 0.1],
  ],
  blue: [
    [0.12, 0.24, 0.45],
    [0.16, 0.32, 0.55],
    [0.1, 0.18, 0.34],
  ],
  green: [
    [0.14, 0.36, 0.22],
    [0.2, 0.44, 0.27],
    [0.1, 0.28, 0.2],
  ],
  orange: [
    [0.78, 0.38, 0.1],
    [0.86, 0.5, 0.14],
    [0.66, 0.3, 0.09],
  ],
  grey: [
    [0.5, 0.52, 0.54],
    [0.38, 0.4, 0.43],
    [0.62, 0.63, 0.64],
  ],
  teal: [
    [0.1, 0.42, 0.44],
    [0.14, 0.5, 0.5],
    [0.08, 0.32, 0.36],
  ],
};
const MIXED: (keyof typeof CONTAINER_COLORS)[] = ["red", "blue", "green", "orange", "grey", "teal"];

/** The sRGB colour of container `k` (0-based, bottom up) of a bay: mostly the block's family, 1 in 5 from another one. */
export function containerColor(palette: ContainerPalette, bayseed: number, k: number): [number, number, number] {
  const r = mulberry32((bayseed ^ Math.imul(k + 7, 0x27d4eb2f)) >>> 0);
  let fam: keyof typeof CONTAINER_COLORS;
  if (palette === "mixed") fam = MIXED[Math.floor(r() * MIXED.length)]!;
  else if (r() < 0.2) fam = MIXED[Math.floor(r() * MIXED.length)]!;
  else fam = palette;
  const list = CONTAINER_COLORS[fam];
  const base = list[Math.floor(r() * list.length)]!;
  const shade = 0.88 + r() * 0.2;
  return [base[0] * shade, base[1] * shade, base[2] * shade];
}
