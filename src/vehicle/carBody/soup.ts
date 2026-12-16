// Triangle soup for the damage geometry: plain arrays (no Babylon) with the few mesh operations the car body needs
// to become damageable: cut triangles along a plane (panel lines), split long edges (denser paint) and sort the
// vertices by part with doubled copies where two parts meet. Every new vertex interpolates position, normal and uv, so
// the surface and its shading do not change. Neighbouring triangles share the vertex they split on, so there are no
// T-junctions or cracks.

export interface Soup {
  pos: number[];
  nor: number[];
  uv: number[];
  idx: number[];
  /** one tag per triangle (the caller's part / group id) */
  tag: number[];
  /** vertices made by cuts and splits, by edge, so a neighbouring triangle finds the same one */
  made: Map<string, number>;
}

export function newSoup(): Soup {
  return { pos: [], nor: [], uv: [], idx: [], tag: [], made: new Map() };
}

export const vertexCount = (s: Soup): number => s.pos.length / 3;
export const triangleCount = (s: Soup): number => s.idx.length / 3;

/** Appends vertex data with its triangles, all with the same tag. Returns the first new vertex index. */
export function appendMesh(
  s: Soup,
  pos: ArrayLike<number>,
  nor: ArrayLike<number>,
  uv: ArrayLike<number> | null,
  idx: ArrayLike<number>,
  tag: number,
): number {
  const base = s.pos.length / 3;
  for (let i = 0; i < pos.length; i++) s.pos.push(pos[i]!);
  for (let i = 0; i < nor.length; i++) s.nor.push(nor[i]!);
  for (let i = 0; i < pos.length / 3; i++) s.uv.push(uv ? uv[i * 2]! : 0, uv ? uv[i * 2 + 1]! : 0);
  for (let i = 0; i < idx.length; i++) s.idx.push(idx[i]! + base);
  for (let i = 0; i < idx.length / 3; i++) s.tag.push(tag);
  return base;
}

const EDGE_KEY = 1 << 21; // vertex indices stay below this

/** The vertex at parameter t from vertex a towards b (a < b by index, so both neighbours get the same float result). */
function lerpVertex(s: Soup, a: number, b: number, t: number): number {
  const i = s.pos.length / 3;
  for (let k = 0; k < 3; k++) s.pos.push(s.pos[a * 3 + k]! + (s.pos[b * 3 + k]! - s.pos[a * 3 + k]!) * t);
  let nx = s.nor[a * 3]! + (s.nor[b * 3]! - s.nor[a * 3]!) * t;
  let ny = s.nor[a * 3 + 1]! + (s.nor[b * 3 + 1]! - s.nor[a * 3 + 1]!) * t;
  let nz = s.nor[a * 3 + 2]! + (s.nor[b * 3 + 2]! - s.nor[a * 3 + 2]!) * t;
  const len = Math.hypot(nx, ny, nz);
  if (len > 1e-9) {
    nx /= len;
    ny /= len;
    nz /= len;
  } else {
    nx = s.nor[a * 3]!;
    ny = s.nor[a * 3 + 1]!;
    nz = s.nor[a * 3 + 2]!;
  }
  s.nor.push(nx, ny, nz);
  s.uv.push(
    s.uv[a * 2]! + (s.uv[b * 2]! - s.uv[a * 2]!) * t,
    s.uv[a * 2 + 1]! + (s.uv[b * 2 + 1]! - s.uv[a * 2 + 1]!) * t,
  );
  return i;
}

export interface CutBox {
  min: readonly [number, number, number];
  max: readonly [number, number, number];
}

const PLANE_EPS = 1e-5;

/**
 * Cuts the triangles with `tag` along the plane `axis = value`, only where the line stays inside `box` (so a panel line
 * does not slice the whole car). Each edge that crosses the plane is split or not by where it crosses, so two triangles
 * that share an edge always agree and the mesh has no T-junction; a line that ends inside a triangle ends in a split of
 * that triangle. Returns the number of triangles cut.
 */
export function cutByPlane(s: Soup, tag: number, axis: 0 | 1 | 2, value: number, box: CutBox): number {
  const n = s.idx.length / 3;
  const idx: number[] = [];
  const tags: number[] = [];
  let cut = 0;
  const planeKey = (a: number, b: number): string => `${axis}:${value}:${a}:${b}`;
  const dist = (v: number): number => s.pos[v * 3 + axis]! - value;
  const sideOf = (v: number): number => {
    const d = dist(v);
    return d > PLANE_EPS ? 1 : d < -PLANE_EPS ? -1 : 0;
  };
  /** The vertex where edge a-b meets the plane (made once per edge), or -1 when that point is outside the box. */
  const crossing = (a: number, b: number): number => {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = planeKey(lo, hi);
    const have = s.made.get(key);
    if (have !== undefined) return have;
    const dl = dist(lo);
    const dh = dist(hi);
    const f = dl / (dl - dh);
    for (let ax = 0; ax < 3; ax++) {
      if (ax === axis) continue;
      const c = s.pos[lo * 3 + ax]! + (s.pos[hi * 3 + ax]! - s.pos[lo * 3 + ax]!) * f;
      if (c < box.min[ax]! || c > box.max[ax]!) return -1;
    }
    const m = lerpVertex(s, lo, hi, f);
    s.pos[m * 3 + axis] = value; // exactly on the plane
    s.made.set(key, m);
    return m;
  };
  for (let t = 0; t < n; t++) {
    const i0 = s.idx[t * 3]!;
    const i1 = s.idx[t * 3 + 1]!;
    const i2 = s.idx[t * 3 + 2]!;
    const tg = s.tag[t]!;
    const tri = [i0, i1, i2];
    const side = tri.map(sideOf);
    // the crossing edges: opposite signs
    const mid: number[] = [-1, -1, -1];
    let crossings = 0;
    let made = 0;
    if (tg === tag)
      for (let k = 0; k < 3; k++)
        if (side[k]! * side[(k + 1) % 3]! === -1) {
          crossings++;
          mid[k] = crossing(tri[k]!, tri[(k + 1) % 3]!);
          if (mid[k]! >= 0) made++;
        }
    if (made === 0) {
      idx.push(i0, i1, i2);
      tags.push(tg);
      continue;
    }
    cut++;
    if (made < crossings) {
      // the line ends in this triangle: split the one crossed edge towards the opposite corner
      const k = mid.findIndex((m) => m >= 0);
      const a = tri[k]!;
      const b = tri[(k + 1) % 3]!;
      const c = tri[(k + 2) % 3]!;
      idx.push(a, mid[k]!, c, mid[k]!, b, c);
      tags.push(tg, tg);
      continue;
    }
    const posPoly: number[] = [];
    const negPoly: number[] = [];
    for (let k = 0; k < 3; k++) {
      const sa = side[k]!;
      if (sa >= 0) posPoly.push(tri[k]!);
      if (sa <= 0) negPoly.push(tri[k]!);
      if (mid[k]! >= 0) {
        posPoly.push(mid[k]!);
        negPoly.push(mid[k]!);
      }
    }
    for (const poly of [posPoly, negPoly])
      for (let k = 1; k + 1 < poly.length; k++) {
        idx.push(poly[0]!, poly[k]!, poly[k + 1]!);
        tags.push(tg);
      }
  }
  s.idx = idx;
  s.tag = tags;
  return cut;
}

/**
 * Like `cutByPlane` for any plane (`n . p = d`, `n` a unit vector): the triangles whose tag `accept` takes are cut along it,
 * but only where the crossing point passes `region`. A new vertex sits exactly on the plane, and each edge is decided
 * once (by where it crosses), so neighbours agree and there are no T-junctions. `id` names the plane in the edge cache.
 * Returns the number of triangles cut.
 */
export function cutByPlaneN(
  s: Soup,
  accept: (tag: number) => boolean,
  n: readonly [number, number, number],
  d: number,
  region: (x: number, y: number, z: number) => boolean,
  id: number,
): number {
  const count = s.idx.length / 3;
  const idx: number[] = [];
  const tags: number[] = [];
  let cut = 0;
  const dist = (v: number): number => s.pos[v * 3]! * n[0] + s.pos[v * 3 + 1]! * n[1] + s.pos[v * 3 + 2]! * n[2] - d;
  const sideOf = (v: number): number => {
    const e = dist(v);
    return e > PLANE_EPS ? 1 : e < -PLANE_EPS ? -1 : 0;
  };
  const crossing = (a: number, b: number): number => {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = `N${id}:${lo}:${hi}`;
    const have = s.made.get(key);
    if (have !== undefined) return have;
    const dl = dist(lo);
    const dh = dist(hi);
    const f = dl / (dl - dh);
    const x = s.pos[lo * 3]! + (s.pos[hi * 3]! - s.pos[lo * 3]!) * f;
    const y = s.pos[lo * 3 + 1]! + (s.pos[hi * 3 + 1]! - s.pos[lo * 3 + 1]!) * f;
    const z = s.pos[lo * 3 + 2]! + (s.pos[hi * 3 + 2]! - s.pos[lo * 3 + 2]!) * f;
    const el = Math.hypot(
      s.pos[hi * 3]! - s.pos[lo * 3]!,
      s.pos[hi * 3 + 1]! - s.pos[lo * 3 + 1]!,
      s.pos[hi * 3 + 2]! - s.pos[lo * 3 + 2]!,
    );
    // a crossing within 3 mm of a corner would only make a sliver: leave that edge alone
    if (!region(x, y, z) || el * Math.min(f, 1 - f) < 0.003) {
      s.made.set(key, -1);
      return -1;
    }
    const m = lerpVertex(s, lo, hi, f);
    s.made.set(key, m);
    return m;
  };
  for (let t = 0; t < count; t++) {
    const i0 = s.idx[t * 3]!;
    const i1 = s.idx[t * 3 + 1]!;
    const i2 = s.idx[t * 3 + 2]!;
    const tg = s.tag[t]!;
    const tri = [i0, i1, i2];
    const side = tri.map(sideOf);
    const mid: number[] = [-1, -1, -1];
    let crossings = 0;
    let made = 0;
    if (accept(tg))
      for (let k = 0; k < 3; k++)
        if (side[k]! * side[(k + 1) % 3]! === -1) {
          crossings++;
          mid[k] = crossing(tri[k]!, tri[(k + 1) % 3]!);
          if (mid[k]! >= 0) made++;
        }
    if (made === 0) {
      idx.push(i0, i1, i2);
      tags.push(tg);
      continue;
    }
    cut++;
    if (made < crossings) {
      const k = mid.findIndex((m) => m >= 0);
      const a = tri[k]!;
      const b = tri[(k + 1) % 3]!;
      const c = tri[(k + 2) % 3]!;
      idx.push(a, mid[k]!, c, mid[k]!, b, c);
      tags.push(tg, tg);
      continue;
    }
    const posPoly: number[] = [];
    const negPoly: number[] = [];
    for (let k = 0; k < 3; k++) {
      const sa = side[k]!;
      if (sa >= 0) posPoly.push(tri[k]!);
      if (sa <= 0) negPoly.push(tri[k]!);
      if (mid[k]! >= 0) {
        posPoly.push(mid[k]!);
        negPoly.push(mid[k]!);
      }
    }
    for (const poly of [posPoly, negPoly])
      for (let k = 1; k + 1 < poly.length; k++) {
        idx.push(poly[0]!, poly[k]!, poly[k + 1]!);
        tags.push(tg);
      }
  }
  s.idx = idx;
  s.tag = tags;
  return cut;
}

const edgeLen = (s: Soup, a: number, b: number): number =>
  Math.hypot(
    s.pos[a * 3]! - s.pos[b * 3]!,
    s.pos[a * 3 + 1]! - s.pos[b * 3 + 1]!,
    s.pos[a * 3 + 2]! - s.pos[b * 3 + 2]!,
  );

const edgeKey = (a: number, b: number): number => (a < b ? a * EDGE_KEY + b : b * EDGE_KEY + a);

/**
 * Splits every edge longer than `maxLen` (of the triangles whose tag `pick` accepts), repeating until none is. A split
 * edge is split in both of its triangles, at the midpoint, so the mesh stays watertight. Returns the triangles added.
 */
export function splitLongEdges(s: Soup, limitOf: (tag: number) => number): number {
  const before = s.idx.length / 3;
  for (let pass = 0; pass < 12; pass++) {
    const marked = new Set<number>();
    const n = s.idx.length / 3;
    for (let t = 0; t < n; t++) {
      const maxLen = limitOf(s.tag[t]!);
      if (!(maxLen < Infinity)) continue;
      // only the longest edge of a triangle that has a long one: the pieces stay compact (a sliver is cut across)
      let best = -1;
      let bestLen = maxLen;
      for (let k = 0; k < 3; k++) {
        const len = edgeLen(s, s.idx[t * 3 + k]!, s.idx[t * 3 + ((k + 1) % 3)]!);
        if (len > bestLen) {
          bestLen = len;
          best = k;
        }
      }
      if (best >= 0) marked.add(edgeKey(s.idx[t * 3 + best]!, s.idx[t * 3 + ((best + 1) % 3)]!));
    }
    if (marked.size === 0) break;
    const mids = new Map<number, number>();
    const mid = (a: number, b: number): number => {
      const key = edgeKey(a, b);
      let m = mids.get(key);
      if (m === undefined) {
        m = lerpVertex(s, Math.min(a, b), Math.max(a, b), 0.5);
        mids.set(key, m);
      }
      return m;
    };
    const idx: number[] = [];
    const tags: number[] = [];
    const emit = (tg: number, a: number, b: number, c: number): void => {
      idx.push(a, b, c);
      tags.push(tg);
    };
    for (let t = 0; t < n; t++) {
      const v = [s.idx[t * 3]!, s.idx[t * 3 + 1]!, s.idx[t * 3 + 2]!] as const;
      const tg = s.tag[t]!;
      const m = [0, 1, 2].map((k) => marked.has(edgeKey(v[k]!, v[(k + 1) % 3]!)));
      const count = (m[0] ? 1 : 0) + (m[1] ? 1 : 0) + (m[2] ? 1 : 0);
      if (count === 0) {
        emit(tg, v[0], v[1], v[2]);
        continue;
      }
      if (count === 3) {
        const ab = mid(v[0], v[1]);
        const bc = mid(v[1], v[2]);
        const ca = mid(v[2], v[0]);
        emit(tg, v[0], ab, ca);
        emit(tg, ab, v[1], bc);
        emit(tg, ca, bc, v[2]);
        emit(tg, ab, bc, ca);
        continue;
      }
      if (count === 1) {
        const k = m.indexOf(true);
        const a = v[k]!;
        const b = v[(k + 1) % 3]!;
        const c = v[(k + 2) % 3]!;
        const ab = mid(a, b);
        emit(tg, a, ab, c);
        emit(tg, ab, b, c);
        continue;
      }
      // two marked edges meet at the vertex between them
      const k = m.indexOf(false); // the unmarked edge (k, k + 1); its opposite corner is the shared one
      const p = v[k]!;
      const q = v[(k + 1) % 3]!;
      const r = v[(k + 2) % 3]!;
      const rp = mid(r, p);
      const qr = mid(q, r);
      emit(tg, r, rp, qr);
      // quad rp, p, q, qr: take the shorter diagonal
      if (edgeLen(s, rp, q) <= edgeLen(s, p, qr)) {
        emit(tg, rp, p, q);
        emit(tg, rp, q, qr);
      } else {
        emit(tg, rp, p, qr);
        emit(tg, p, q, qr);
      }
    }
    s.idx = idx;
    s.tag = tags;
  }
  return s.idx.length / 3 - before;
}

export interface Ranged {
  pos: Float32Array;
  nor: Float32Array;
  uv: Float32Array;
  idx: Uint32Array;
  /** `[tag, start, count]` per tag that has vertices, in the order of `order` */
  ranges: { tag: number; start: number; count: number }[];
  /** for each new vertex the soup vertex it came from (doubled seam vertices share it) */
  source: Uint32Array;
}

/**
 * Sorts the soup by tag: the vertices of one tag become one contiguous range, triangles follow in the same order. A
 * vertex used by two tags is copied once per tag (the copies keep the same position, normal and uv).
 */
export function sortByTag(s: Soup, order: readonly number[]): Ranged {
  const tris: number[][] = [];
  for (let i = 0; i < order.length; i++) tris.push([]);
  const slot = new Map<number, number>();
  order.forEach((tag, i) => slot.set(tag, i));
  for (let t = 0; t < s.tag.length; t++) {
    const i = slot.get(s.tag[t]!);
    if (i === undefined) throw new Error(`soup: tag ${s.tag[t]} is not in the order`);
    tris[i]!.push(t);
  }
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const source: number[] = [];
  const idx: number[] = [];
  const ranges: Ranged["ranges"] = [];
  for (let i = 0; i < order.length; i++) {
    const list = tris[i]!;
    if (list.length === 0) continue;
    const start = pos.length / 3;
    const own = new Map<number, number>();
    for (const t of list)
      for (let k = 0; k < 3; k++) {
        const v = s.idx[t * 3 + k]!;
        let nv = own.get(v);
        if (nv === undefined) {
          nv = pos.length / 3;
          own.set(v, nv);
          pos.push(s.pos[v * 3]!, s.pos[v * 3 + 1]!, s.pos[v * 3 + 2]!);
          nor.push(s.nor[v * 3]!, s.nor[v * 3 + 1]!, s.nor[v * 3 + 2]!);
          uv.push(s.uv[v * 2]!, s.uv[v * 2 + 1]!);
          source.push(v);
        }
        idx.push(nv);
      }
    ranges.push({ tag: order[i]!, start, count: pos.length / 3 - start });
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
