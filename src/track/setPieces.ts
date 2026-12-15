// Set pieces (MapDefinition.setPieces): the gameplay side. Pure and deterministic (no Babylon, no DOM): the solid pieces become
// obstacles (boxes and vertical cylinders the cars hit and the bots see) and every piece's footprint, plus the map's
// `sceneryClear` corridors, keeps scenery away (Placement `noScenery`). The browser-only renderer is scenery/SetPieces.ts.
import type { MapDefinition, SceneryClearSpec, SetPieceSpec } from "../maps/types";
import type { SolidObstacle } from "./TrackLayout";

/** The solid obstacles of a map's set pieces. `ground` gives the terrain height under a point (the piece's base). */
export function setPieceObstacles(
  specs: readonly SetPieceSpec[] | undefined,
  ground: (x: number, z: number) => number,
): SolidObstacle[] {
  const out: SolidObstacle[] = [];
  for (const p of specs ?? []) {
    if (p.kind === "box" && p.solid) {
      const g = p.abs ? (p.y ?? 0) : ground(p.x, p.z) + (p.y ?? 0);
      out.push({
        kind: "building",
        x: p.x,
        y: g,
        z: p.z,
        radius: p.w / 2,
        halfAlong: p.d / 2,
        heading: p.heading ?? 0,
        height: p.h,
      });
    } else if (p.kind === "cylinder" && p.solid) {
      const g = p.abs ? (p.y ?? 0) : ground(p.x, p.z) + (p.y ?? 0);
      out.push({ kind: "rock", x: p.x, y: g, z: p.z, radius: Math.max(p.r, p.rTop ?? 0), height: p.h });
    } else if (p.kind === "beam" && p.solid) {
      const [x0, y0, z0] = p.from;
      const [x1, y1, z1] = p.to;
      // a vertical post: a cylinder collider; a slanted beam is only drawn
      if (Math.hypot(x1 - x0, z1 - z0) < 0.3)
        out.push({ kind: "rock", x: x0, y: Math.min(y0, y1), z: z0, radius: p.w * 0.7, height: Math.abs(y1 - y0) });
    }
  }
  return out;
}

/** Footprint of a piece as a circle (centre, radius) for the scenery exclusion, or null (strips and ties are corridors). */
function footprint(p: SetPieceSpec): { x: number; z: number; r: number } | null {
  switch (p.kind) {
    case "box":
    case "gable":
      return { x: p.x, z: p.z, r: Math.hypot(p.w, p.d) / 2 + 2 };
    case "cylinder":
      return { x: p.x, z: p.z, r: Math.max(p.r, p.rTop ?? 0) + 2 };
    case "beam":
      return {
        x: (p.from[0] + p.to[0]) / 2,
        z: (p.from[2] + p.to[2]) / 2,
        r: Math.hypot(p.to[0] - p.from[0], p.to[2] - p.from[2]) / 2 + p.w + 2,
      };
    default:
      return null;
  }
}

/** Distance from (x, z) to the polyline segment a-b. */
function segDist(x: number, z: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
  return Math.hypot(x - (ax + t * dx), z - (az + t * dz));
}

/** (x, z) where nothing may grow: within `halfWidth` of a clear corridor, or inside a set piece's footprint. Undefined when the
 *  map has neither. Bucketed on a coarse grid so the per-candidate cost stays a handful of segment tests. */
export function setPieceExclusion(
  map: Pick<MapDefinition, "setPieces" | "sceneryClear">,
): ((x: number, z: number) => boolean) | undefined {
  const corridors: SceneryClearSpec[] = map.sceneryClear ?? [];
  const circles: { x: number; z: number; r: number }[] = [];
  for (const p of map.setPieces ?? []) {
    const f = footprint(p);
    if (f) circles.push(f);
    else if (p.kind === "strip") corridors.push({ line: p.line, halfWidth: p.width / 2 + 2 });
    else if (p.kind === "ties") corridors.push({ line: p.line, halfWidth: p.len / 2 + 2 });
  }
  if (corridors.length === 0 && circles.length === 0) return undefined;
  const CELL = 32;
  type Seg = [number, number, number, number, number];
  const grid = new Map<number, Seg[]>();
  const key = (cx: number, cz: number): number => (cx + 4096) * 8192 + (cz + 4096);
  const add = (s: Seg, x0: number, x1: number, z0: number, z1: number, reach: number): void => {
    for (let cx = Math.floor((x0 - reach) / CELL); cx <= Math.floor((x1 + reach) / CELL); cx++)
      for (let cz = Math.floor((z0 - reach) / CELL); cz <= Math.floor((z1 + reach) / CELL); cz++) {
        const k = key(cx, cz);
        const l = grid.get(k);
        if (l) l.push(s);
        else grid.set(k, [s]);
      }
  };
  for (const c of corridors)
    for (let i = 0; i + 1 < c.line.length; i++) {
      const [ax, az] = c.line[i]!;
      const [bx, bz] = c.line[i + 1]!;
      add(
        [ax, az, bx, bz, c.halfWidth],
        Math.min(ax, bx),
        Math.max(ax, bx),
        Math.min(az, bz),
        Math.max(az, bz),
        c.halfWidth,
      );
    }
  for (const c of circles) add([c.x, c.z, c.x, c.z, c.r], c.x, c.x, c.z, c.z, c.r);
  return (x, z) => {
    const l = grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (!l) return false;
    for (const s of l) if (segDist(x, z, s[0], s[1], s[2], s[3]) < s[4]) return true;
    return false;
  };
}

/** Either exclusion (the tunnel corridors, the set pieces); undefined when neither exists. */
export function combineExclusions(
  a: ((x: number, z: number) => boolean) | undefined,
  b: ((x: number, z: number) => boolean) | undefined,
): ((x: number, z: number) => boolean) | undefined {
  if (!a) return b;
  if (!b) return a;
  return (x, z) => a(x, z) || b(x, z);
}
