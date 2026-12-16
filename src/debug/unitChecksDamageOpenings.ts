// Unit suites: what a stripped car shows (plan v35 WP2). With a part hidden (collapsed, as WP3 does it) and the inner
// structure it uncovers unfolded, a ray from outside through the opening must hit a face that looks at it (the renderer
// culls back faces) before it leaves the car: a ray that does not is a hole to the background. Straight-on and oblique
// rays, from points all over the part and on its edges, for every removable part alone and for all of them. A second
// check wants no loose geometry: what is left of the body must touch the shell that is left.
import { CAR_CLASSES } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import type { DamageGeometry, DamageMode } from "../vehicle/carBody/damageBuild";
import { PARTS, isInner } from "../vehicle/carBody/damageParts";
import type { RangeId } from "../vehicle/carBody/damageParts";
import { build } from "./unitChecksDamageParts";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

/** Triangles of the car as drawn with some parts gone: 9 numbers each, the range id and the mesh key alongside. */
interface Drawn {
  tri: Float32Array;
  range: RangeId[];
  key: string[];
  count: number;
}

const REMOVABLE = PARTS.filter((p) => p.gone !== null);
/** Parts that stand off the body (a wing on posts, mirrors, tail pipes): nothing was behind them to see, so they leave no opening, and they have a free end by design. */
const STANDS_OFF: readonly string[] = ["wing", "mirrorL", "mirrorR", "exhaustL", "exhaustR"];
/** Parts on the nose and the tail: their corners wrap round to the flanks, which the fenders cover; a ray along the flank only grazes the silhouette. */
const ENDS: readonly string[] = ["bumperF", "bumperR", "hood", "bootLid"];

function drawn(geo: DamageGeometry, gone: ReadonlySet<string>): Drawn {
  const open = new Set<string>();
  for (const p of PARTS) if (gone.has(p.id)) for (const i of p.uncovers) open.add(i);
  const out: number[] = [];
  const range: RangeId[] = [];
  const key: string[] = [];
  for (const d of geo.meshes) {
    const idOf = new Array<RangeId>(d.rest.length / 3);
    for (const r of d.ranges) for (let v = r.start; v < r.start + r.count; v++) idOf[v] = r.id;
    for (let t = 0; t < d.indices.length; t += 3) {
      const id = idOf[d.indices[t]!]!;
      if (gone.has(id) || (isInner(id) && !open.has(id))) continue;
      for (let k = 0; k < 3; k++) {
        const v = d.indices[t + k]!;
        out.push(d.rest[v * 3]!, d.rest[v * 3 + 1]!, d.rest[v * 3 + 2]!);
      }
      range.push(id);
      key.push(d.key);
    }
  }
  return { tri: Float32Array.from(out), range, key, count: range.length };
}

/** Does a ray hit a triangle that faces it? (Moller-Trumbore with the renderer's culling.) */
function rayHitsFront(s: Drawn, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): boolean {
  const T = s.tri;
  for (let i = 0; i < s.count; i++) {
    const b = i * 9;
    const e1x = T[b + 3]! - T[b]!;
    const e1y = T[b + 4]! - T[b + 1]!;
    const e1z = T[b + 5]! - T[b + 2]!;
    const e2x = T[b + 6]! - T[b]!;
    const e2y = T[b + 7]! - T[b + 1]!;
    const e2z = T[b + 8]! - T[b + 2]!;
    // face normal of (a, b, c) as the renderer sees it (left handed): e2 x e1; it must look against the ray
    const nx = e2y * e1z - e2z * e1y;
    const ny = e2z * e1x - e2x * e1z;
    const nz = e2x * e1y - e2y * e1x;
    if (nx * dx + ny * dy + nz * dz >= 0) continue;
    const px = dy * e2z - dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-12) continue;
    const inv = 1 / det;
    const tx = ox - T[b]!;
    const ty = oy - T[b + 1]!;
    const tz = oz - T[b + 2]!;
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < -1e-6 || u > 1 + 1e-6) continue;
    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < -1e-6 || u + v > 1 + 1e-6) continue;
    if ((e2x * qx + e2y * qy + e2z * qz) * inv > 1e-6) return true;
  }
  return false;
}

/**
 * Points on a part's skin (paint and glass): the vertices on its seam with the rest of the car (the edge of the opening)
 * and the middles of its triangles. Never below the car's belly.
 */
function samplePoints(geo: DamageGeometry, id: RangeId, count: number): number[][] {
  let belly = Infinity;
  for (const d of geo.meshes) {
    const b = d.bounds["floor"];
    if (b) belly = Math.min(belly, b.min[1]);
  }
  belly += 0.05;
  const skin: number[][] = [];
  const any: number[][] = [];
  for (const d of geo.meshes) {
    const r = d.ranges.find((q) => q.id === id);
    if (!r) continue;
    const at = (v: number): number[] => [
      d.rest[v * 3]!,
      d.rest[v * 3 + 1]!,
      d.rest[v * 3 + 2]!,
      d.restNormals[v * 3]!,
      d.restNormals[v * 3 + 1]!,
      d.restNormals[v * 3 + 2]!,
    ];
    const stride = Math.max(1, Math.floor(r.count / count));
    for (let v = r.start; v < r.start + r.count; v += stride) any.push(at(v));
    if (d.key !== "paint" && d.key !== "glass") continue;
    // a weld group that is in two parts is a seam
    const owner = new Map<number, RangeId>();
    const seam = new Set<number>();
    for (const q of d.ranges)
      for (let v = q.start; v < q.start + q.count; v++) {
        const g = d.weld[v]!;
        const o = owner.get(g);
        if (o === undefined) owner.set(g, q.id);
        else if (o !== q.id) seam.add(g);
      }
    const edge: number[] = [];
    for (let v = r.start; v < r.start + r.count; v++) if (seam.has(d.weld[v]!)) edge.push(v);
    const es = Math.max(1, Math.floor(edge.length / count));
    for (let i = 0; i < edge.length; i += es) skin.push(at(edge[i]!));
    const mids: number[][] = [];
    for (let t = 0; t < d.indices.length; t += 3) {
      const a = d.indices[t]!;
      if (a < r.start || a >= r.start + r.count) continue;
      const m = [0, 1, 2].map(
        (k) => (d.rest[a * 3 + k]! + d.rest[d.indices[t + 1]! * 3 + k]! + d.rest[d.indices[t + 2]! * 3 + k]!) / 3,
      );
      mids.push([...m, d.restNormals[a * 3]!, d.restNormals[a * 3 + 1]!, d.restNormals[a * 3 + 2]!]);
    }
    const ms = Math.max(1, Math.floor(mids.length / count));
    for (let i = 0; i < mids.length; i += ms) skin.push(mids[i]!);
  }
  return (skin.length ? skin : any).map((p) => [p[0]!, Math.max(p[1]!, belly), p[2]!, p[3]!, p[4]!, p[5]!]);
}

/** Straight-on and oblique directions towards a point from outside (unit vectors, pointing away from the car). */
function outwardDirections(p: number[]): number[][] {
  const base = [p[0]!, p[1]! - 0.5, p[2]!];
  const l = Math.hypot(base[0]!, base[1]!, base[2]!) || 1;
  const n = base.map((v) => v / l);
  // a sideways axis and an up-ish axis across the normal
  let side = [n[2]!, 0, -n[0]!];
  if (Math.hypot(side[0]!, side[2]!) < 0.2) side = [1, 0, 0];
  const sl = Math.hypot(side[0]!, side[1]!, side[2]!);
  side = side.map((v) => v / sl);
  const up = [
    n[1]! * side[2]! - n[2]! * side[1]!,
    n[2]! * side[0]! - n[0]! * side[2]!,
    n[0]! * side[1]! - n[1]! * side[0]!,
  ];
  const out: number[][] = [];
  for (const [a, b] of [
    [0, 0],
    [0.7, 0],
    [-0.7, 0],
    [0, 0.6],
    [0, -0.6],
    [0.6, 0.6],
  ] as const) {
    // never from below the car (nobody looks up into it), and into the low parts (bumper lips) never steeply from
    // above: a ray that dives under the nose ends on the road, which is no hole
    const hi = p[1]! < 0.5 ? 0.3 : 1;
    const d = [
      n[0]! + a * side[0]! + b * up[0]!,
      Math.min(hi, Math.max(0.12, n[1]! + a * side[1]! + b * up[1]!)),
      n[2]! + a * side[2]! + b * up[2]!,
    ];
    const dl = Math.hypot(d[0]!, d[1]!, d[2]!);
    out.push(d.map((v) => v / dl));
  }
  return out;
}

/** The box round the car (the body's own parts) with its belly as the lowest level. */
function carBox(geo: DamageGeometry): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const d of geo.meshes)
    for (const r of d.ranges) {
      if (isInner(r.id)) continue;
      const b = d.bounds[r.id]!;
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k]!, b.min[k]!);
        max[k] = Math.max(max[k]!, b.max[k]!);
      }
    }
  const floor = geo.meshes.map((d) => d.bounds["floor"]).filter((b) => b !== undefined);
  min[1] = Math.min(...floor.map((b) => b!.min[1]));
  return { min, max };
}

/** Does a ray through p, travelling along -d, leave the car's box through the bottom (under the car, over the road)? */
function exitsUnder(box: { min: number[]; max: number[] }, p: number[], d: number[]): boolean {
  let best = Infinity;
  let axis = 0;
  for (let k = 0; k < 3; k++) {
    const t = -d[k]! > 0 ? (box.max[k]! - p[k]!) / -d[k]! : -d[k]! < 0 ? (box.min[k]! - p[k]!) / -d[k]! : Infinity;
    if (t < best) {
      best = t;
      axis = k;
    }
  }
  return axis === 1 && -d[1]! < 0;
}

function leaks(geo: DamageGeometry, gone: ReadonlySet<string>, ids: readonly RangeId[]): string[] {
  const scene = drawn(geo, gone);
  const box = carBox(geo);
  const bad: string[] = [];
  for (const id of ids)
    for (const p of samplePoints(geo, id, 20))
      for (const d of outwardDirections(p)) {
        // seen from outside: the viewer looks at the part's own surface, not along it
        if (d[0]! * p[3]! + d[1]! * p[4]! + d[2]! * p[5]! < 0.25) continue;
        if (ENDS.includes(id) && Math.abs(p[3]!) > 0.7) continue;
        const R = 3;
        if (
          !rayHitsFront(scene, p[0]! + d[0]! * R, p[1]! + d[1]! * R, p[2]! + d[2]! * R, -d[0]!, -d[1]!, -d[2]!) &&
          !exitsUnder(box, p, d)
        )
          bad.push(`${id} at ${p.map((v) => v.toFixed(2)).join(",")} from ${d.map((v) => v.toFixed(2)).join(",")}`);
      }
  return bad;
}

function openingChecks(r: UnitRecorder, ctx: UnitContext, mode: DamageMode): void {
  for (const cls of CAR_CLASSES as readonly CarClassId[]) {
    const b = build(ctx, cls, mode);
    const geo = b.model.damageGeometry!;
    const have = new Set(geo.meshes.flatMap((d) => d.ranges.map((q) => q.id)));
    const parts = REMOVABLE.filter((p) => have.has(p.id));
    const all = new Set<string>(parts.map((p) => p.id));
    const bad: string[] = [];
    const open = parts.filter((p) => !STANDS_OFF.includes(p.id));
    for (const p of open) for (const m of leaks(geo, new Set([p.id]), [p.id])) bad.push(`alone ${m}`);
    for (const m of leaks(
      geo,
      all,
      open.map((p) => p.id),
    ))
      bad.push(`all ${m}`);
    r.eq(
      `damage openings ${cls} ${mode}: a ray through every opening hits something (parts alone and all gone)`,
      bad.slice(0, 6),
      [],
    );
    b.scene.dispose();
  }
}

/** Distance from a point to a triangle (closest point, Ericson). */
function pointTriangle(px: number, py: number, pz: number, T: Float32Array, b: number): number {
  const ax = T[b]!,
    ay = T[b + 1]!,
    az = T[b + 2]!;
  const abx = T[b + 3]! - ax,
    aby = T[b + 4]! - ay,
    abz = T[b + 5]! - az;
  const acx = T[b + 6]! - ax,
    acy = T[b + 7]! - ay,
    acz = T[b + 8]! - az;
  const apx = px - ax,
    apy = py - ay,
    apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  let cx: number, cy: number, cz: number;
  const fin = (u: number, v: number): void => {
    cx = ax + abx * u + acx * v;
    cy = ay + aby * u + acy * v;
    cz = az + abz * u + acz * v;
  };
  cx = cy = cz = 0;
  if (d1 <= 0 && d2 <= 0) fin(0, 0);
  else {
    const bpx = px - T[b + 3]!,
      bpy = py - T[b + 4]!,
      bpz = pz - T[b + 5]!;
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    const cpx = px - T[b + 6]!,
      cpy = py - T[b + 7]!,
      cpz = pz - T[b + 8]!;
    const d5 = abx * cpx + aby * cpy + abz * cpz;
    const d6 = acx * cpx + acy * cpy + acz * cpz;
    const vc = d1 * d4 - d3 * d2;
    const vb = d5 * d2 - d1 * d6;
    const va = d3 * d6 - d5 * d4;
    if (d3 >= 0 && d4 <= d3) fin(1, 0);
    else if (vc <= 0 && d1 >= 0 && d3 <= 0) fin(d1 / (d1 - d3), 0);
    else if (d6 >= 0 && d5 <= d6) fin(0, 1);
    else if (vb <= 0 && d2 >= 0 && d6 <= 0) fin(0, d2 / (d2 - d6));
    else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
      const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
      fin(1 - w, w);
    } else {
      const den = 1 / (va + vb + vc);
      fin(vb * den, vc * den);
    }
  }
  return Math.hypot(px - cx, py - cy, pz - cz);
}

/** Vertices of structural geometry (not glass, lights, inner structure) that are further than `reach` from the shell left. */
function loose(geo: DamageGeometry, gone: ReadonlySet<string>, reach: number): string[] {
  const s = drawn(geo, gone);
  const cell = 0.15;
  const grid = new Map<string, number[]>();
  const key = (x: number, y: number, z: number): string =>
    `${Math.floor(x / cell)}_${Math.floor(y / cell)}_${Math.floor(z / cell)}`;
  for (let i = 0; i < s.count; i++) {
    if (s.key[i] !== "paint" && !isInner(s.range[i]!)) continue;
    const T = s.tri;
    const b = i * 9;
    const lo = [0, 1, 2].map((k) => Math.min(T[b + k]!, T[b + 3 + k]!, T[b + 6 + k]!) - reach);
    const hi = [0, 1, 2].map((k) => Math.max(T[b + k]!, T[b + 3 + k]!, T[b + 6 + k]!) + reach);
    for (let x = Math.floor(lo[0]! / cell); x <= Math.floor(hi[0]! / cell); x++)
      for (let y = Math.floor(lo[1]! / cell); y <= Math.floor(hi[1]! / cell); y++)
        for (let z = Math.floor(lo[2]! / cell); z <= Math.floor(hi[2]! / cell); z++) {
          const k = `${x}_${y}_${z}`;
          const l = grid.get(k);
          if (l) l.push(i);
          else grid.set(k, [i]);
        }
  }
  // The belly lining runs under the whole car and touches no paint, so it is not held to the distance rule. It must end
  // where the bumpers begin: a lip past that seam hangs in the air once the bumper is gone.
  const seam = (id: RangeId): number | null => {
    for (const d of geo.meshes) {
      const b = d.bounds[id];
      if (b && d.key === "paint") return id === "bumperF" ? b.min[2]! : b.max[2]!;
    }
    return null;
  };
  const zF = seam("bumperF");
  const zR = seam("bumperR");
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < s.count; i++) {
    const id = s.range[i]!;
    if (id === "floor" && s.key[i] === "trim") {
      for (let k = 0; k < 3; k++) {
        const z = s.tri[i * 9 + k * 3 + 2]!;
        if ((zF !== null && z > zF + 0.005) || (zR !== null && z < zR - 0.005)) {
          out.push(`floor lip past the bumper seam at z ${z.toFixed(2)}`);
          break;
        }
      }
      continue;
    }
    if (
      STANDS_OFF.includes(id) ||
      isInner(id) ||
      s.key[i] !== "trim" ||
      id === "bumperF" ||
      id === "bumperR" ||
      id === "sillL" ||
      id === "sillR"
    )
      continue;
    for (let k = 0; k < 3; k++) {
      const x = s.tri[i * 9 + k * 3]!,
        y = s.tri[i * 9 + k * 3 + 1]!,
        z = s.tri[i * 9 + k * 3 + 2]!;
      let near = false;
      for (const t of grid.get(key(x, y, z)) ?? [])
        if (pointTriangle(x, y, z, s.tri, t * 9) <= reach) {
          near = true;
          break;
        }
      if (!near) {
        const tag = `${id} ${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}`;
        if (!seen.has(tag)) {
          seen.add(tag);
          out.push(tag);
        }
        break;
      }
    }
  }
  return out;
}

function looseChecks(r: UnitRecorder, ctx: UnitContext, mode: DamageMode): void {
  for (const cls of CAR_CLASSES as readonly CarClassId[]) {
    const b = build(ctx, cls, mode);
    const geo = b.model.damageGeometry!;
    const have = new Set(geo.meshes.flatMap((d) => d.ranges.map((q) => q.id)));
    const parts = REMOVABLE.filter((p) => have.has(p.id));
    const bad: string[] = [];
    for (const m of loose(geo, new Set(parts.map((p) => p.id)), 0.07)) bad.push(`all ${m}`);
    for (const p of parts) for (const m of loose(geo, new Set([p.id]), 0.07)) bad.push(`${p.id} ${m}`);
    r.eq(`damage openings ${cls} ${mode}: no loose geometry once parts are gone`, bad.slice(0, 6), []);
    b.scene.dispose();
  }
}

export function damageOpeningSuites(): UnitSuite[] {
  return [
    { name: "unit: damage openings base", run: (r, ctx) => openingChecks(r, ctx, "base") },
    { name: "unit: damage openings dense", run: (r, ctx) => openingChecks(r, ctx, "dense") },
    { name: "unit: damage loose geometry base", run: (r, ctx) => looseChecks(r, ctx, "base") },
    { name: "unit: damage loose geometry dense", run: (r, ctx) => looseChecks(r, ctx, "dense") },
  ];
}
