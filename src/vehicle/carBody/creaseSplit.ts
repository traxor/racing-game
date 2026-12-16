// Splits the vertices of the paint only where a crease of the fold model can give the triangles round them different
// shading (foldModel.ts): the triangles at a vertex are grouped by the normal the field gives them under a set of test
// damage levels, and a group gets its own copy of the vertex (same position, normal and uv) only when its normals differ
// from the others' by more than `tolDeg` in some test. A panel far from every crease keeps its shared vertices, so the
// paint grows by a fraction, not threefold.
import type { FoldModel } from "./foldModel";
import type { Ranged } from "./soup";

const SCENARIOS: Int8Array[] = (() => {
  const out: Int8Array[] = [];
  for (let z = 0; z < 9; z++)
    for (const l of [4, 7]) {
      const a = new Int8Array(10);
      a[z] = l;
      out.push(a);
    }
  for (let z = 0; z < 8; z++) {
    const a = new Int8Array(10);
    a[z] = 7;
    a[(z + 1) % 8] = 7;
    out.push(a);
  }
  out.push(new Int8Array([7, 7, 7, 7, 7, 7, 7, 7, 7, 7]));
  out.push(new Int8Array([4, 4, 4, 4, 4, 4, 4, 4, 4, 4]));
  return out;
})();

export function splitAtCreases(s: Ranged, model: FoldModel, tolDeg: number): Ranged {
  const K = SCENARIOS.length;
  const cosTol = Math.cos((tolDeg * Math.PI) / 180);
  const F = new Float64Array(3);
  const G = new Float64Array(9);
  const st = { sec: 0, f: 0, roofW: 0 };
  const tris = s.idx.length / 3;
  // per triangle and test scenario: the cofactor matrix of the field's Jacobian at the centre (identity where nothing
  // moves the triangle). Two triangles at a vertex shade alike when the matrices turn the vertex's normal alike.
  const cof = new Float32Array(tris * K * 9);
  for (let t = 0; t < tris; t++) {
    const a = s.idx[t * 3]!;
    const b = s.idx[t * 3 + 1]!;
    const c = s.idx[t * 3 + 2]!;
    const cx = (s.pos[a * 3]! + s.pos[b * 3]! + s.pos[c * 3]!) / 3;
    const cy = (s.pos[a * 3 + 1]! + s.pos[b * 3 + 1]! + s.pos[c * 3 + 1]!) / 3;
    const cz = (s.pos[a * 3 + 2]! + s.pos[b * 3 + 2]! + s.pos[c * 3 + 2]!) / 3;
    model.statics(cx, cy, cz, st);
    const guard = 1;
    const zmask = (1 << st.sec) | (1 << ((st.sec + 1) % 8)) | (st.roofW > 0 ? 256 : 0);
    for (let k = 0; k < K; k++) {
      const o = (t * K + k) * 9;
      let on = false;
      const sc = SCENARIOS[k]!;
      for (let z = 0; z < 9; z++) if (sc[z]! > 0 && zmask & (1 << z)) on = true;
      if (!on) {
        cof[o] = 1;
        cof[o + 4] = 1;
        cof[o + 8] = 1;
        continue;
      }
      model.field(sc, cx, cy, cz, st.sec, st.f, st.roofW, guard, 1, F, G);
      const j00 = 1 + G[0]!;
      const j01 = G[1]!;
      const j02 = G[2]!;
      const j10 = G[3]!;
      const j11 = 1 + G[4]!;
      const j12 = G[5]!;
      const j20 = G[6]!;
      const j21 = G[7]!;
      const j22 = 1 + G[8]!;
      cof[o] = j11 * j22 - j12 * j21;
      cof[o + 1] = j12 * j20 - j10 * j22;
      cof[o + 2] = j10 * j21 - j11 * j20;
      cof[o + 3] = j02 * j21 - j01 * j22;
      cof[o + 4] = j00 * j22 - j02 * j20;
      cof[o + 5] = j01 * j20 - j00 * j21;
      cof[o + 6] = j01 * j12 - j02 * j11;
      cof[o + 7] = j02 * j10 - j00 * j12;
      cof[o + 8] = j00 * j11 - j01 * j10;
    }
  }
  const same = (t1: number, t2: number, v: number): boolean => {
    const nx = s.nor[v * 3]!;
    const ny = s.nor[v * 3 + 1]!;
    const nz = s.nor[v * 3 + 2]!;
    for (let k = 0; k < K; k++) {
      const o1 = (t1 * K + k) * 9;
      const o2 = (t2 * K + k) * 9;
      let ax = cof[o1]! * nx + cof[o1 + 1]! * ny + cof[o1 + 2]! * nz;
      let ay = cof[o1 + 3]! * nx + cof[o1 + 4]! * ny + cof[o1 + 5]! * nz;
      let az = cof[o1 + 6]! * nx + cof[o1 + 7]! * ny + cof[o1 + 8]! * nz;
      let bx = cof[o2]! * nx + cof[o2 + 1]! * ny + cof[o2 + 2]! * nz;
      let by = cof[o2 + 3]! * nx + cof[o2 + 4]! * ny + cof[o2 + 5]! * nz;
      let bz = cof[o2 + 6]! * nx + cof[o2 + 7]! * ny + cof[o2 + 8]! * nz;
      const la = Math.hypot(ax, ay, az) || 1;
      const lb = Math.hypot(bx, by, bz) || 1;
      ax /= la;
      ay /= la;
      az /= la;
      bx /= lb;
      by /= lb;
      bz /= lb;
      if (ax * bx + ay * by + az * bz < cosTol) return false;
    }
    return true;
  };

  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const source: number[] = [];
  const idx: number[] = [];
  const ranges: Ranged["ranges"] = [];
  let t = 0;
  for (const r of s.ranges) {
    const lo = r.start;
    const hi = r.start + r.count;
    const start = pos.length / 3;
    const t0 = t;
    while (t < tris && s.idx[t * 3]! >= lo && s.idx[t * 3]! < hi) t++;
    // vertex -> its groups: the triangle that stands for the group and the new vertex
    const groups = new Map<number, { rep: number; nv: number }[]>();
    for (let k = t0; k < t; k++)
      for (let c = 0; c < 3; c++) {
        const v = s.idx[k * 3 + c]!;
        let list = groups.get(v);
        if (!list) {
          list = [];
          groups.set(v, list);
        }
        let g = list.find((e) => same(e.rep, k, v));
        if (!g) {
          g = { rep: k, nv: pos.length / 3 };
          list.push(g);
          pos.push(s.pos[v * 3]!, s.pos[v * 3 + 1]!, s.pos[v * 3 + 2]!);
          nor.push(s.nor[v * 3]!, s.nor[v * 3 + 1]!, s.nor[v * 3 + 2]!);
          uv.push(s.uv[v * 2]!, s.uv[v * 2 + 1]!);
          source.push(s.source[v]!);
        }
        idx.push(g.nv);
      }
    ranges.push({ tag: r.tag, start, count: pos.length / 3 - start });
  }
  return {
    pos: Float32Array.from(pos),
    nor: Float32Array.from(nor),
    uv: Float32Array.from(uv),
    idx: Uint32Array.from(idx),
    ranges,
    source: Uint32Array.from(source),
  };
}
