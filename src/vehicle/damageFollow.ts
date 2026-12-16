// Things that stand on the body follow it (v35 WP3 stage B): the weapon mounts on the roof, the hood and the boot lid and the
// bumper shields. A follow target samples how the panel under its anchor has moved (a few vertices of the nearest panels,
// weighted by distance) and moves the mount's node by that. With the panel gone the mount rests on the cross rail that the
// panel uncovered (innerStructure.ts), which takes the same field. Pure maths over the geometry arrays, no Babylon.
// Presentation only: the node moves, nothing that the sim reads (muzzle of the hitscan, spawn points, colliders) does.
import { PARTS } from "./carBody/damageParts";
import type { PartDef, RangeId } from "./carBody/damageParts";
import { isInner } from "./carBody/damageParts";
import type { DamageGeometry } from "./carBody/damageBuild";
import type { DeformOut } from "./carBody/deform";

export interface Group {
  /** index into geo.meshes */
  mesh: number;
  id: RangeId;
  verts: Int32Array;
  w: Float32Array;
  /** the part definition when the range is a part that can come off */
  def: PartDef | null;
}

export interface FollowTarget {
  /** panels near the anchor, nearest first */
  groups: Group[];
  /** the cross rail under the panel (null: the target has none) */
  rail: Group | null;
}

const PART_OF = new Map<RangeId, PartDef>(PARTS.map((p) => [p.id, p]));

function goneNow(def: PartDef | null, levels: ArrayLike<number>): boolean {
  if (!def || def.gone === null) return false;
  let m = 0;
  for (const z of def.zones) m = Math.max(m, levels[z] ?? 0);
  return m >= def.gone;
}

/** How far (m) from the anchor's height a panel may be and still count as the one under it. */
const UNDER_M = 0.4;
const BARY_EPS = 1e-4;

/**
 * Builds a target at `anchor` (the model frame, the mount's rest position). For each painted panel the triangle that lies under
 * the anchor (its footprint holds the anchor's x and z) gives three vertices with barycentric weights: the sampled surface is
 * exact on a sparse mesh too. The nearest panels come first (up to `maxGroups`). The last resort, for an anchor with no panel
 * under it (a rack behind the tail) or whose panels are all gone, is the nearest vertices of the body that never comes off
 * (fenders, roof, sills). `railId` is the cross rail under the first panel.
 */
export function buildFollow(
  geo: DamageGeometry,
  anchor: readonly [number, number, number],
  railId: RangeId | null,
  maxGroups = 3,
): FollowTarget {
  const mi = geo.meshes.findIndex((m) => m.key === "paint");
  const m = geo.meshes[mi]!;
  const owner = new Int16Array(m.rest.length / 3).fill(-1);
  m.ranges.forEach((r, k) => owner.fill(k, r.start, r.start + r.count));
  const best = new Map<number, { dy: number; v: [number, number, number]; w: [number, number, number] }>();
  const [ax, ay, az] = anchor;
  for (let t = 0; t < m.indices.length; t += 3) {
    const ia = m.indices[t]!;
    const k = owner[ia]!;
    if (k < 0 || isInner(m.ranges[k]!.id)) continue;
    const ib = m.indices[t + 1]!;
    const ic = m.indices[t + 2]!;
    const x1 = m.rest[ia * 3]!;
    const z1 = m.rest[ia * 3 + 2]!;
    const x2 = m.rest[ib * 3]!;
    const z2 = m.rest[ib * 3 + 2]!;
    const x3 = m.rest[ic * 3]!;
    const z3 = m.rest[ic * 3 + 2]!;
    const det = (z2 - z3) * (x1 - x3) + (x3 - x2) * (z1 - z3);
    if (Math.abs(det) < 1e-9) continue; // a triangle seen edge-on from above
    const w1 = ((z2 - z3) * (ax - x3) + (x3 - x2) * (az - z3)) / det;
    const w2 = ((z3 - z1) * (ax - x3) + (x1 - x3) * (az - z3)) / det;
    const w3 = 1 - w1 - w2;
    if (w1 < -BARY_EPS || w2 < -BARY_EPS || w3 < -BARY_EPS) continue;
    const y = w1 * m.rest[ia * 3 + 1]! + w2 * m.rest[ib * 3 + 1]! + w3 * m.rest[ic * 3 + 1]!;
    const dy = Math.abs(y - ay);
    if (dy > UNDER_M) continue;
    const prev = best.get(k);
    if (!prev || dy < prev.dy) best.set(k, { dy, v: [ia, ib, ic], w: [w1, w2, w3] });
  }
  const found = [...best.entries()].sort((a, b) => a[1].dy - b[1].dy).slice(0, maxGroups);
  const groups: Group[] = found.map(([k, b]) => {
    const id = m.ranges[k]!.id;
    return { mesh: mi, id, verts: Int32Array.from(b.v), w: Float32Array.from(b.w), def: PART_OF.get(id) ?? null };
  });
  // last resort: the nearest vertices of the panels that never come off
  const near: { v: number; d: number }[] = [];
  for (const r of m.ranges) {
    if (isInner(r.id) || PART_OF.has(r.id)) continue;
    for (let v = r.start; v < r.start + r.count; v++) {
      const d = Math.hypot(m.rest[v * 3]! - ax, m.rest[v * 3 + 1]! - ay, m.rest[v * 3 + 2]! - az);
      if (near.length < 6) near.push({ v, d });
      else {
        let w = 0;
        for (let i = 1; i < near.length; i++) if (near[i]!.d > near[w]!.d) w = i;
        if (d < near[w]!.d) near[w] = { v, d };
      }
    }
  }
  if (near.length > 0) {
    const w = near.map((n) => 1 / (n.d + 0.05) ** 2);
    const sum = w.reduce((x, y) => x + y, 0);
    groups.push({
      mesh: mi,
      id: m.ranges[owner[near[0]!.v]!]!.id,
      verts: Int32Array.from(near, (n) => n.v),
      w: Float32Array.from(w, (x) => x / sum),
      def: null,
    });
  }
  let rail: Group | null = null;
  if (railId) {
    for (let i = 0; i < geo.meshes.length && !rail; i++) {
      const r = geo.meshes[i]!.ranges.find((x) => x.id === railId);
      if (!r) continue;
      const verts = new Int32Array(r.count);
      for (let v = 0; v < r.count; v++) verts[v] = r.start + v;
      rail = { mesh: i, id: railId, verts, w: new Float32Array(r.count).fill(1 / r.count), def: null };
    }
  }
  return { groups, rail };
}

/** The panel (or rail) the target follows under these levels: the nearest panel that is still on, its rail when that one is gone. */
export function followSource(t: FollowTarget, levels: ArrayLike<number>): Group | null {
  for (let i = 0; i < t.groups.length; i++) {
    const g = t.groups[i]!;
    if (!goneNow(g.def, levels)) return g;
    // the panel under the anchor is gone: the rail it uncovered, when it uncovers one
    if (i === 0 && t.rail && g.def && (g.def.uncovers as readonly string[]).includes(t.rail.id)) return t.rail;
  }
  return null;
}

/** How far the surface under the target has moved, from the deformed buffers `out` (model frame, written to `o` x y z). */
export function followOffset(
  t: FollowTarget,
  geo: DamageGeometry,
  out: readonly DeformOut[],
  levels: ArrayLike<number>,
  o: number[],
): void {
  o[0] = 0;
  o[1] = 0;
  o[2] = 0;
  const use = followSource(t, levels);
  if (!use) return;
  const rest = geo.meshes[use.mesh]!.rest;
  const pos = out[use.mesh]!.positions;
  for (let i = 0; i < use.verts.length; i++) {
    const v = use.verts[i]! * 3;
    const w = use.w[i]!;
    o[0]! += (pos[v]! - rest[v]!) * w;
    o[1]! += (pos[v + 1]! - rest[v + 1]!) * w;
    o[2]! += (pos[v + 2]! - rest[v + 2]!) * w;
  }
}
