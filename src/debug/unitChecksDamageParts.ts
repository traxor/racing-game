// Unit suites: the damage geometry of the car body (vehicle/carBody/damage*.ts, plan v35 WP2): "off" is the old build
// byte for byte, every vertex has exactly one part, the part table is on every class, triangle budgets, the dense edge
// limits, no cracks, the left / right parts mirror, inner structure is collapsed at build and fits in the body.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Scene } from "@babylonjs/core/scene";
import { CAR_CLASSES, resolveCarSpec } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import { buildCarModel } from "../vehicle/CarModel";
import type { CarModel } from "../vehicle/CarModel";
import { MESH_KEYS } from "../vehicle/carBody/damageBuild";
import type { DamageMeshData, DamageMode } from "../vehicle/carBody/damageBuild";
import { DENSE_EDGE_M, PARTS, RANGE_IDS, isInner, partsOfClass } from "../vehicle/carBody/damageParts";
import type { Bounds, RangeId } from "../vehicle/carBody/damageParts";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

/** Extra triangles a car may have over the plain build, with the inner structure (plan v35 WP2). */
export const BASE_EXTRA_TRIANGLES = 900;
export const DENSE_EXTRA_TRIANGLES = 5000;
/** Build time of one dense car, headless (ms): about 20-35 measured, the limit leaves room for a loaded host. */
export const DENSE_BUILD_MS = 150;

const EPS = 1e-4;

export interface Built {
  model: CarModel;
  scene: Scene;
  /** the plain triangle count of the static meshes */
  tris: number;
  ms: number;
}

export function build(ctx: UnitContext, cls: CarClassId, damage: "off" | DamageMode | undefined): Built {
  const scene = new Scene(ctx.engine);
  const spec = resolveCarSpec(cls);
  const anchors = [0, 1, 2, 3].map(
    (i) =>
      new Vector3(i % 2 === 0 ? -spec.trackHalf : spec.trackHalf, 0, i < 2 ? spec.wheelBaseHalf : -spec.wheelBaseHalf),
  );
  const t0 = performance.now();
  const model = buildCarModel(
    scene,
    new TransformNode("p", scene),
    "car",
    spec,
    new Color3(0.7, 0.1, 0.1),
    0,
    anchors,
    damage === undefined ? {} : { damage },
  );
  const ms = performance.now() - t0;
  let tris = 0;
  for (const key of MESH_KEYS) tris += (scene.getMeshByName(`car_${key}Mesh`)?.getIndices()?.length ?? 0) / 3;
  return { model, scene, tris, ms };
}

const arrays = (scene: Scene, key: string): Float32Array[] => {
  const m = scene.getMeshByName(`car_${key}Mesh`)!;
  return [VertexBuffer.PositionKind, VertexBuffer.NormalKind, VertexBuffer.UVKind].map((k) =>
    Float32Array.from(m.getVerticesData(k) ?? []),
  );
};

function sameArray(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const unionBounds = (list: Bounds[]): Bounds => {
  const out: Bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (const b of list)
    for (let k = 0; k < 3; k++) {
      out.min[k] = Math.min(out.min[k]!, b.min[k]!);
      out.max[k] = Math.max(out.max[k]!, b.max[k]!);
    }
  return out;
};

const rangeOf = (d: DamageMeshData, v: number): RangeId => {
  for (const r of d.ranges) if (v >= r.start && v < r.start + r.count) return r.id;
  return "floor";
};

function offChecks(r: UnitRecorder, ctx: UnitContext): void {
  for (const cls of CAR_CLASSES) {
    const plain = build(ctx, cls, undefined);
    const off = build(ctx, cls, "off");
    r.ok(
      `damage parts ${cls}: "off" has no damage geometry`,
      off.model.damageGeometry === null && plain.model.damageGeometry === null,
    );
    let same = true;
    let idxSame = true;
    for (const key of MESH_KEYS) {
      const a = arrays(plain.scene, key);
      const b = arrays(off.scene, key);
      for (let i = 0; i < a.length; i++) if (!sameArray(a[i]!, b[i]!)) same = false;
      const ia = plain.scene.getMeshByName(`car_${key}Mesh`)!.getIndices()!;
      const ib = off.scene.getMeshByName(`car_${key}Mesh`)!.getIndices()!;
      if (!sameArray(ia, ib)) idxSame = false;
    }
    r.ok(`damage parts ${cls}: "off" vertex data equals the build without the option`, same);
    r.ok(`damage parts ${cls}: "off" index data equals the build without the option`, idxSame);
    plain.scene.dispose();
    off.scene.dispose();
  }
}

function partChecks(r: UnitRecorder, ctx: UnitContext, mode: DamageMode): void {
  const tag = (cls: string, s: string): string => `damage parts ${cls} ${mode}: ${s}`;
  for (const cls of CAR_CLASSES) {
    const off = build(ctx, cls, "off");
    const b = build(ctx, cls, mode);
    const geo = b.model.damageGeometry;
    r.ok(tag(cls, "has damage geometry"), geo !== null && geo.mode === mode);
    if (!geo) continue;

    // ranges: contiguous, covering every vertex once, in the table's order; a triangle stays in one range
    const bad: string[] = [];
    const nan: string[] = [];
    const split: string[] = [];
    const seen = new Set<RangeId>();
    for (const d of geo.meshes) {
      const live = d.mesh.getVerticesData(VertexBuffer.PositionKind)!;
      const count = d.rest.length / 3;
      let next = 0;
      for (const rg of d.ranges) {
        if (rg.start !== next || rg.count <= 0) bad.push(`${d.key}/${rg.id}`);
        next = rg.start + rg.count;
        seen.add(rg.id);
      }
      if (next !== count) bad.push(`${d.key}: covers ${next} of ${count}`);
      if (live.length !== d.rest.length || d.restNormals.length !== d.rest.length) bad.push(`${d.key}: buffer sizes`);
      for (const a of [d.rest, d.restNormals, live]) for (const v of a) if (!Number.isFinite(v)) nan.push(d.key);
      for (let t = 0; t < d.indices.length; t += 3) {
        const p = rangeOf(d, d.indices[t]!);
        if (rangeOf(d, d.indices[t + 1]!) !== p || rangeOf(d, d.indices[t + 2]!) !== p) split.push(`${d.key}@${t / 3}`);
        for (let k = 0; k < 3; k++) if (!(d.indices[t + k]! < count)) bad.push(`${d.key}: index`);
      }
    }
    r.eq(tag(cls, "every vertex is in exactly one range"), bad.slice(0, 5), []);
    r.eq(tag(cls, "a triangle never spans two parts"), split.slice(0, 5), []);
    r.eq(tag(cls, "no NaN in rest, normals or live buffer"), nan.slice(0, 3), []);

    // the table: every part of the class has vertices
    const missing = partsOfClass(cls)
      .map((p) => p.id as RangeId)
      .filter((id) => !seen.has(id));
    r.eq(tag(cls, "every table part has vertices"), missing, []);
    const foreign = PARTS.filter((p) => p.classes && !p.classes.includes(cls) && seen.has(p.id)).map((p) => p.id);
    r.eq(tag(cls, "no part the class lacks"), foreign, []);
    const unlisted = RANGE_IDS.filter(
      (id) =>
        seen.has(id) &&
        !(PARTS as readonly { id: string }[]).some((p) => p.id === id) &&
        !["fenderL", "fenderR", "roof", "sillL", "sillR", "floor"].includes(id) &&
        !isInner(id),
    );
    r.eq(tag(cls, "every range is a part, a body piece or an inner structure"), unlisted, []);

    // triangle budgets
    const extra = b.tris - off.tris;
    r.range(
      tag(cls, `extra triangles over the plain build (${off.tris} -> ${b.tris})`),
      extra,
      0,
      mode === "base" ? BASE_EXTRA_TRIANGLES : DENSE_EXTRA_TRIANGLES,
    );

    // inner structure: collapsed in the live buffer, inside the body's bounds when unfolded
    const outer = unionBounds(
      geo.meshes.flatMap((d) => d.ranges.filter((rg) => !isInner(rg.id)).map((rg) => d.bounds[rg.id]!)),
    );
    const open: string[] = [];
    const out: string[] = [];
    for (const d of geo.meshes) {
      const live = d.mesh.getVerticesData(VertexBuffer.PositionKind)!;
      for (const rg of d.ranges) {
        if (!isInner(rg.id)) continue;
        for (let v = rg.start + 1; v < rg.start + rg.count; v++)
          for (let k = 0; k < 3; k++)
            if (Math.abs(live[v * 3 + k]! - live[rg.start * 3 + k]!) > 1e-6) open.push(`${d.key}/${rg.id}`);
        const bb = d.bounds[rg.id]!;
        for (let k = 0; k < 3; k++)
          if (bb.min[k]! < outer.min[k]! - 0.02 || bb.max[k]! > outer.max[k]! + 0.02)
            out.push(`${d.key}/${rg.id}/${k}`);
      }
    }
    r.eq(tag(cls, "inner structure is collapsed to a point at build"), [...new Set(open)], []);
    r.eq(tag(cls, "unfolded inner structure is inside the body's bounds"), [...new Set(out)], []);

    // left / right parts mirror: the union of the bounds of "xL" is the bounds of "xR" with x negated
    const union = (id: RangeId): Bounds | null => {
      const list = geo.meshes.filter((d) => d.bounds[id]).map((d) => d.bounds[id]!);
      return list.length ? unionBounds(list) : null;
    };
    const unmirrored: string[] = [];
    for (const id of RANGE_IDS) {
      if (!id.endsWith("L")) continue;
      const rid = id.slice(0, -1) + "R";
      const lb = union(id);
      const rb = union(rid as RangeId);
      if (!lb && !rb) continue;
      if (!lb || !rb) {
        unmirrored.push(`${id}: no pair`);
        continue;
      }
      const e = [-rb.max[0], rb.min[1], rb.min[2], -rb.min[0], rb.max[1], rb.max[2]];
      const g = [lb.min[0], lb.min[1], lb.min[2], lb.max[0], lb.max[1], lb.max[2]];
      if (g.some((v, i) => Math.abs(v - e[i]!) > 0.02)) unmirrored.push(id);
    }
    r.eq(tag(cls, "left and right parts mirror"), unmirrored, []);

    // cracks: seam copies coincide in position and normal; no T-junction on the paint
    const apart: string[] = [];
    for (const d of geo.meshes) {
      const first = new Map<number, number>();
      for (let v = 0; v < d.weld.length; v++) {
        const g = d.weld[v]!;
        const f = first.get(g);
        if (f === undefined) {
          first.set(g, v);
          continue;
        }
        for (let k = 0; k < 3; k++)
          if (
            Math.abs(d.rest[v * 3 + k]! - d.rest[f * 3 + k]!) > EPS ||
            Math.abs(d.restNormals[v * 3 + k]! - d.restNormals[f * 3 + k]!) > 0.02
          ) {
            apart.push(`${d.key}@${v}`);
            break;
          }
      }
    }
    r.eq(tag(cls, "seam vertices coincide in position and normal at rest"), apart.slice(0, 5), []);

    const paint = geo.meshes.find((d) => d.key === "paint")!;
    r.eq(tag(cls, "no T-junction on the paint"), tJunctions(paint).slice(0, 5), []);

    // dense: no paint edge longer than its part's limit, no triangle turned inside out by the splitting
    if (mode === "dense") {
      const base = build(ctx, cls, "base");
      const baseInv = invertedTriangles(base.model.damageGeometry!.meshes.find((d) => d.key === "paint")!);
      r.range(
        tag(cls, `paint triangles with a flipped winding (base has ${baseInv})`),
        invertedTriangles(paint),
        0,
        baseInv,
      );
      base.scene.dispose();
      const long: string[] = [];
      for (let t = 0; t < paint.indices.length; t += 3) {
        const part = rangeOf(paint, paint.indices[t]!);
        const lim = DENSE_EDGE_M[part];
        if (lim === undefined) continue;
        for (let k = 0; k < 3; k++) {
          const a = paint.indices[t + k]!;
          const c2 = paint.indices[t + ((k + 1) % 3)]!;
          const len = Math.hypot(
            paint.rest[a * 3]! - paint.rest[c2 * 3]!,
            paint.rest[a * 3 + 1]! - paint.rest[c2 * 3 + 1]!,
            paint.rest[a * 3 + 2]! - paint.rest[c2 * 3 + 2]!,
          );
          if (len > lim + 1e-3) long.push(`${part} ${len.toFixed(3)}`);
        }
      }
      r.eq(tag(cls, "no paint edge over its part's limit (hot parts 0.16 m)"), long.slice(0, 5), []);
      const covered = Object.keys(DENSE_EDGE_M).filter(
        (id) => !seen.has(id as RangeId) && PARTS.some((p) => p.id === id && (!p.classes || p.classes.includes(cls))),
      );
      r.eq(tag(cls, "every limited part exists"), covered, []);
    }
    off.scene.dispose();
    b.scene.dispose();
  }
}

/** Triangles whose winding turns against their own vertex normals (a split with a flipped template shows as holes). */
function invertedTriangles(d: DamageMeshData): number {
  let n = 0;
  for (let t = 0; t < d.indices.length; t += 3) {
    const [a, b, c] = [d.indices[t]!, d.indices[t + 1]!, d.indices[t + 2]!];
    const p = (v: number, k: number): number => d.rest[v * 3 + k]!;
    const e1 = [0, 1, 2].map((k) => p(b, k) - p(a, k));
    const e2 = [0, 1, 2].map((k) => p(c, k) - p(a, k));
    // Babylon is left handed: the face normal of (a, b, c) is e2 x e1
    const fn = [
      e2[1]! * e1[2]! - e2[2]! * e1[1]!,
      e2[2]! * e1[0]! - e2[0]! * e1[2]!,
      e2[0]! * e1[1]! - e2[1]! * e1[0]!,
    ];
    let dot = 0;
    for (let k = 0; k < 3; k++)
      dot += fn[k]! * (d.restNormals[a * 3 + k]! + d.restNormals[b * 3 + k]! + d.restNormals[c * 3 + k]!);
    if (dot < 0) n++;
  }
  return n;
}

/** Open edges of the paint (welded) that have a vertex strictly inside them: a crack in the making. */
function tJunctions(d: DamageMeshData): string[] {
  const edges = new Map<string, number>();
  const key = (a: number, b: number): string => `${d.weld[a]}_${d.weld[b]}`;
  for (let t = 0; t < d.indices.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const a = d.indices[t + k]!;
      const b = d.indices[t + ((k + 1) % 3)]!;
      if (d.weld[a] === d.weld[b]) continue;
      edges.set(key(a, b), a * 65536 + b);
    }
  // one representative vertex per weld group
  const rep = new Map<number, number>();
  for (let v = 0; v < d.weld.length; v++) if (!rep.has(d.weld[v]!)) rep.set(d.weld[v]!, v);
  const reps = [...rep.values()];
  const out: string[] = [];
  for (const [, ab] of edges) {
    const a = Math.floor(ab / 65536);
    const b = ab % 65536;
    if (edges.has(key(b, a))) continue;
    // the wing is an assembly of separate boxes that touch (made so before this work): only the shell can crack
    if (rangeOf(d, a) === "wing") continue;
    const ax = d.rest[a * 3]!;
    const ay = d.rest[a * 3 + 1]!;
    const az = d.rest[a * 3 + 2]!;
    const ex = d.rest[b * 3]! - ax;
    const ey = d.rest[b * 3 + 1]! - ay;
    const ez = d.rest[b * 3 + 2]! - az;
    const len2 = ex * ex + ey * ey + ez * ez;
    if (len2 < 1e-10) continue;
    for (const v of reps) {
      if (d.weld[v] === d.weld[a] || d.weld[v] === d.weld[b]) continue;
      const px = d.rest[v * 3]! - ax;
      const py = d.rest[v * 3 + 1]! - ay;
      const pz = d.rest[v * 3 + 2]! - az;
      const s = (px * ex + py * ey + pz * ez) / len2;
      if (s <= 1e-3 || s >= 1 - 1e-3) continue;
      const dx = px - s * ex;
      const dy = py - s * ey;
      const dz = pz - s * ez;
      if (dx * dx + dy * dy + dz * dz >= 1e-8) continue;
      // a vertex of a separate solid that happens to touch the edge (a spoiler on the boot, a vent) has its own normals;
      // a crack is a vertex of the same smooth surface, whose normal is the edge's blend
      let dot = 0;
      let l1 = 0;
      let l2 = 0;
      for (let k = 0; k < 3; k++) {
        const bl = d.restNormals[a * 3 + k]! * (1 - s) + d.restNormals[b * 3 + k]! * s;
        dot += bl * d.restNormals[v * 3 + k]!;
        l1 += bl * bl;
        l2 += d.restNormals[v * 3 + k]! ** 2;
      }
      if (dot / Math.sqrt(l1 * l2 || 1) > 0.98) {
        out.push(`${d.weld[a]}-${d.weld[b]} at ${d.weld[v]}`);
        break;
      }
    }
  }
  return out;
}

function timeChecks(r: UnitRecorder, ctx: UnitContext): void {
  for (const cls of CAR_CLASSES) {
    let best = Infinity;
    let tris = 0;
    for (let i = 0; i < 3; i++) {
      const b = build(ctx, cls, "dense");
      best = Math.min(best, b.ms);
      tris = b.tris;
      b.scene.dispose();
    }
    r.range(`damage parts ${cls} dense: build time, best of 3 (ms, ${tris} triangles)`, best, 0, DENSE_BUILD_MS);
  }
}

export function damagePartsSuites(): UnitSuite[] {
  return [
    { name: "unit: damage parts off", run: offChecks },
    { name: "unit: damage parts base", run: (r, ctx) => partChecks(r, ctx, "base") },
    { name: "unit: damage parts dense", run: (r, ctx) => partChecks(r, ctx, "dense") },
    { name: "unit: damage parts build time", run: timeChecks },
  ];
}
