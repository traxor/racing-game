// Procedural low-poly tree geometry. All trees share one atlas texture (see SceneryMaterials):
// the left half (u 0..0.5) is the fir twig sheet, the right half (u 0.5..1) is the bark.
// Units: metres; the base of the trunk is at the origin, +Y up. Instance scale multiplies these sizes.
import { MeshData, makeRng, v3 } from "./MeshData";
import type { V3 } from "./MeshData";

/** Twig rectangles in the fir atlas, in pixels of a 512x512 view of the 1k twig sheet (origin top-left). */
const TWIGS = [
  { x0: 150, y0: 200, x1: 336, y1: 404 }, // large twig, bottom centre
  { x0: 332, y0: 16, x1: 484, y1: 192 }, // large twig, top right
  { x0: 93, y0: 22, x1: 216, y1: 162 }, // medium twig, top left
];
const twigUv = (i: number, flip: boolean): { u0: number; v0: number; u1: number; v1: number; flip: boolean } => {
  const t = TWIGS[i % TWIGS.length]!;
  // Atlas u is halved (twig sheet lives in the left half); v flips (texture origin is bottom-left).
  return { u0: (t.x0 / 512) * 0.5, u1: (t.x1 / 512) * 0.5, v0: 1 - t.y1 / 512, v1: 1 - t.y0 / 512, flip };
};
const TWIG_ASPECT = TWIGS.map((t) => (t.x1 - t.x0) / (t.y1 - t.y0));

const BARK_U: [number, number] = [0.52, 0.98];
const BARK_V: [number, number] = [0.05, 0.95];

const trunkShade = (t: number, a: number): number => 0.75 + 0.25 * Math.sin(a * Math.PI * 2 * 3) * 0.5 + 0.1 * (1 - t);

/** Fir-like conifer. ~11-14 m tall at scale 1, 300-500 triangles. */
export function buildConifer(seed: number): { data: MeshData; height: number; radius: number } {
  const rnd = makeRng(seed * 9973 + 17);
  const data = new MeshData();
  const H = 11 + rnd() * 3.5;
  const crownStart = 1.6 + rnd() * 0.6;
  const rMax = 2.5 + rnd() * 0.8;
  const whorls = 15 + Math.floor(rnd() * 3);
  const droop = 0.28 + rnd() * 0.25;
  const trunkR = 0.26 + rnd() * 0.06;
  const lean: V3 = [(rnd() - 0.5) * 0.5, 0, (rnd() - 0.5) * 0.5];

  // trunk: bent polyline, tapering
  const pts: V3[] = [];
  const radii: number[] = [];
  const segs = 5;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    pts.push([lean[0] * t * t, H * 0.96 * t, lean[2] * t * t]);
    radii.push(trunkR * (1 - t * 0.93) + 0.015);
  }
  data.tube(pts, radii, 7, BARK_U, BARK_V, trunkShade);

  const crownMid = (crownStart + H) / 2;
  const normalAt = (p: V3): V3 => v3.norm([p[0], 0.55 + (p[1] - crownMid) / H, p[2]]);
  let twigIdx = 0;
  const golden = 2.399963;
  for (let w = 0; w < whorls; w++) {
    const t = w / (whorls - 1);
    const y = crownStart + (H * 0.97 - crownStart) * Math.pow(t, 0.92);
    const R = Math.max(rMax * Math.pow(1 - t, 0.85), 0.35);
    const n = Math.round(5 + 3 * (1 - t));
    const phase = w * golden;
    const axisX = lean[0] * (y / H) ** 2;
    const axisZ = lean[2] * (y / H) ** 2;
    for (let j = 0; j < n; j++) {
      const a = phase + (j / n) * Math.PI * 2 + (rnd() - 0.5) * 0.3;
      const ti = twigIdx++ % TWIGS.length;
      const L = R * (1.05 + rnd() * 0.25) + 0.5;
      const W = L * TWIG_ASPECT[ti]! * 1.05;
      const dirH: V3 = [Math.cos(a), 0, Math.sin(a)];
      const side: V3 = [-Math.sin(a), 0, Math.cos(a)];
      const d = droop * (0.7 + rnd() * 0.6);
      const axis: V3 = [dirH[0] * Math.cos(d), -Math.sin(d), dirH[2] * Math.cos(d)];
      const base: V3 = [axisX + dirH[0] * 0.12, y, axisZ + dirH[2] * 0.12];
      const tip = v3.add(base, v3.scale(axis, L));
      const hw = W / 2;
      data.card(
        v3.sub(base, v3.scale(side, hw * 0.35)),
        v3.add(base, v3.scale(side, hw * 0.35)),
        v3.add(tip, v3.scale(side, hw)),
        v3.sub(tip, v3.scale(side, hw)),
        twigUv(ti, rnd() < 0.5),
        normalAt,
        (p, isTip) => (isTip ? 0.95 : 0.55) * (0.6 + 0.4 * Math.min(1, (p[1] - crownStart * 0.5) / (H * 0.5))),
      );
    }
    // upward-curling twigs make the silhouette fuller from the side
    const up = t < 0.92 ? 3 : 1;
    for (let j = 0; j < up; j++) {
      const a = phase + 1.1 + (j / up) * Math.PI * 2;
      const ti = twigIdx++ % TWIGS.length;
      const L = R * 0.8 + 0.5;
      const W = L * TWIG_ASPECT[ti]!;
      const dirH: V3 = [Math.cos(a), 0, Math.sin(a)];
      const side: V3 = [-Math.sin(a), 0, Math.cos(a)];
      const rise = 0.95;
      const axis: V3 = [dirH[0] * Math.cos(rise), Math.sin(rise), dirH[2] * Math.cos(rise)];
      const base: V3 = [axisX + dirH[0] * 0.2, y - 0.1, axisZ + dirH[2] * 0.2];
      const tip = v3.add(base, v3.scale(axis, L));
      // vertical cards use the twig as a fan seen from the side: twist the width axis
      const twist = v3.norm(v3.cross(axis, side));
      const sw = v3.norm(v3.add(v3.scale(side, 0.8), v3.scale(twist, 0.6)));
      const hw = W / 2;
      data.card(
        v3.sub(base, v3.scale(sw, hw * 0.3)),
        v3.add(base, v3.scale(sw, hw * 0.3)),
        v3.add(tip, v3.scale(sw, hw)),
        v3.sub(tip, v3.scale(sw, hw)),
        twigUv(ti, rnd() < 0.5),
        normalAt,
        (_p, isTip) => (isTip ? 0.95 : 0.6),
      );
    }
  }
  return { data, height: H, radius: rMax };
}

/** Round-crowned broadleaf tree built from twig cards (tinted lighter by its material). */
export function buildBroadleaf(seed: number): { data: MeshData; height: number; radius: number } {
  const rnd = makeRng(seed * 7919 + 101);
  const data = new MeshData();
  const H = 7.5 + rnd() * 2.5;
  const crownR = 2.7 + rnd() * 0.8;
  const trunkH = H - crownR * 1.55;
  const trunkR = 0.22 + rnd() * 0.06;
  const lean: V3 = [(rnd() - 0.5) * 0.9, 0, (rnd() - 0.5) * 0.9];

  const tr: V3[] = [];
  const rr: number[] = [];
  for (let i = 0; i <= 4; i++) {
    const t = i / 4;
    tr.push([lean[0] * t * t, trunkH * t + crownR * 0.7 * t * t * 0.5, lean[2] * t * t]);
    rr.push(trunkR * (1 - 0.45 * t));
  }
  data.tube(tr, rr, 7, BARK_U, BARK_V, trunkShade);
  const top = tr[tr.length - 1]!;
  const centre: V3 = [top[0], top[1] + crownR * 0.55, top[2]];
  // two forks into the crown
  for (let b = 0; b < 3; b++) {
    const a = rnd() * Math.PI * 2;
    const end: V3 = [centre[0] + Math.cos(a) * crownR * 0.55, centre[1] + crownR * (0.1 + rnd() * 0.3), centre[2] + Math.sin(a) * crownR * 0.55];
    data.tube([top, v3.lerp(top, end, 0.5), end], [trunkR * 0.55, trunkR * 0.4, trunkR * 0.15], 5, BARK_U, BARK_V, trunkShade);
  }

  const cards = 120;
  const normalAt = (p: V3): V3 => v3.norm([p[0] - centre[0], (p[1] - centre[1]) * 0.8 + 0.3, p[2] - centre[2]]);
  for (let i = 0; i < cards; i++) {
    // fibonacci-ish distribution over an ellipsoid shell, jittered inward for depth
    const f = (i + 0.5) / cards;
    const yy = 1 - f * 1.55; // slightly more than the upper hemisphere
    const rad = Math.sqrt(Math.max(0, 1 - yy * yy));
    const th = i * 2.399963;
    const depth = 0.55 + rnd() * 0.45;
    const dir: V3 = [Math.cos(th) * rad, yy, Math.sin(th) * rad];
    const pos: V3 = [centre[0] + dir[0] * crownR * depth, centre[1] + dir[1] * crownR * depth * 0.85, centre[2] + dir[2] * crownR * depth];
    // card plane faces outward; twig axis points along a random tangent
    const ref: V3 = Math.abs(dir[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    let tang = v3.norm(v3.cross(dir, ref));
    const tang2 = v3.cross(dir, tang);
    const rot = rnd() * Math.PI * 2;
    tang = v3.add(v3.scale(tang, Math.cos(rot)), v3.scale(tang2, Math.sin(rot)));
    const side = v3.norm(v3.cross(dir, tang));
    const ti = i % TWIGS.length;
    const L = 1.7 + rnd() * 0.9;
    const W = L * TWIG_ASPECT[ti]!;
    // tilt the twig tip outward a little so cards overlap like leaves
    const axis = v3.norm(v3.add(tang, v3.scale(dir, 0.35)));
    const base = v3.sub(pos, v3.scale(axis, L * 0.5));
    const tip = v3.add(pos, v3.scale(axis, L * 0.5));
    const hw = W / 2;
    data.card(
      v3.sub(base, v3.scale(side, hw * 0.4)),
      v3.add(base, v3.scale(side, hw * 0.4)),
      v3.add(tip, v3.scale(side, hw)),
      v3.sub(tip, v3.scale(side, hw)),
      twigUv(ti, rnd() < 0.5),
      normalAt,
      (p) => 0.55 + 0.45 * Math.min(1, Math.max(0, (p[1] - (centre[1] - crownR)) / (crownR * 1.8))),
    );
  }
  return { data, height: H, radius: crownR };
}

/** Bare dead tree: forked trunk with branches (bark only). Used when dead_tree.glb is missing. */
export function buildDeadTreeProcedural(seed: number): { data: MeshData; height: number } {
  const rnd = makeRng(seed * 31 + 7);
  const data = new MeshData();
  const H = 6 + rnd() * 2;
  const pts: V3[] = [];
  const rad: number[] = [];
  for (let i = 0; i <= 5; i++) {
    const t = i / 5;
    pts.push([Math.sin(t * 2.4 + seed) * 0.25 * t, H * t, Math.cos(t * 1.7) * 0.2 * t]);
    rad.push(0.28 * (1 - 0.85 * t) + 0.02);
  }
  data.tube(pts, rad, 7, BARK_U, BARK_V, trunkShade, true);
  for (let b = 0; b < 6; b++) {
    const t = 0.35 + b * 0.1;
    const i = Math.floor(t * 5);
    const p = pts[i]!;
    const a = rnd() * Math.PI * 2;
    const len = 1.6 + rnd() * 1.6;
    const end: V3 = [p[0] + Math.cos(a) * len, p[1] + len * (0.35 + rnd() * 0.5), p[2] + Math.sin(a) * len];
    data.tube([p, v3.lerp(p, end, 0.55), end], [0.09, 0.06, 0.015], 5, BARK_U, BARK_V, trunkShade, true);
  }
  return { data, height: H };
}

/** Far-LOD stand-in for a conifer: three stacked cones (24 triangles), textured with the opaque twig sheet. */
export function buildConiferImpostor(height = 12, radius = 2.9): MeshData {
  const data = new MeshData();
  // bottom (wide) to top; each tier is a cone from y(0)->y(1)
  const defs: [number, number, number][] = [
    [0.12, 0.62, 1.0],
    [0.34, 0.82, 0.74],
    [0.56, 1.0, 0.5],
  ];
  const sides = 8;
  for (const [ya, yb, rf] of defs) {
    const y0 = ya * height;
    const y1 = yb * height;
    const r = radius * rf;
    const base = data.positions.length / 3;
    for (let s = 0; s <= sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      const dir: V3 = [Math.cos(a), 0, Math.sin(a)];
      data.vertex([dir[0] * r, y0, dir[2] * r], v3.norm([dir[0], 0.5, dir[2]]), s / sides * 3, 0.1, 0.55);
      data.vertex([0, y1, 0], v3.norm([dir[0], 0.9, dir[2]]), (s + 0.5) / sides * 3, 0.9, 0.95);
    }
    for (let s = 0; s < sides; s++) data.tri(base + s * 2, base + s * 2 + 1, base + s * 2 + 2);
  }
  // thin trunk so a gap under the crown does not show the sky
  data.tube([[0, 0, 0], [0, height * 0.2, 0]], [0.25, 0.2], 4, [0, 1], [0, 1], () => 0.3);
  return data;
}

/** Far-LOD stand-in for a broadleaf: a lumpy ellipsoid on a stub trunk (~60 triangles). */
export function buildBroadleafImpostor(height = 9, radius = 3.2): MeshData {
  const data = new MeshData();
  const rings = 5;
  const sides = 8;
  const cy = height - radius * 0.95;
  const base = data.positions.length / 3;
  for (let r = 0; r <= rings; r++) {
    const phi = (r / rings) * Math.PI;
    for (let s = 0; s <= sides; s++) {
      const th = (s / sides) * Math.PI * 2;
      const dir: V3 = [Math.sin(phi) * Math.cos(th), Math.cos(phi), Math.sin(phi) * Math.sin(th)];
      data.vertex([dir[0] * radius, cy + dir[1] * radius * 0.85, dir[2] * radius], dir, s / sides * 3, r / rings * 3, 0.55 + 0.45 * (dir[1] * 0.5 + 0.5));
    }
  }
  for (let r = 0; r < rings; r++)
    for (let s = 0; s < sides; s++) {
      const a = base + r * (sides + 1) + s;
      data.quad(a, a + 1, a + sides + 2, a + sides + 1);
    }
  data.tube([[0, 0, 0], [0, cy, 0]], [0.25, 0.18], 4, [0, 1], [0, 1], () => 0.3);
  return data;
}

/** Saguaro-style cactus, ~4 m tall. Rib shading is baked into vertex colours. */
export function buildCactus(seed: number): { data: MeshData; height: number } {
  const rnd = makeRng(seed * 131 + 3);
  const data = new MeshData();
  const H = 3.6 + rnd() * 1.2;
  const sides = 10;
  const rib = (_t: number, a: number): number => 0.62 + 0.38 * Math.abs(Math.cos(a * Math.PI * sides * 0.5));
  const trunk: V3[] = [];
  const tr: number[] = [];
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    trunk.push([0, H * t, 0]);
    tr.push(i === 6 ? 0.2 : 0.34 - 0.03 * t);
  }
  data.tube(trunk, tr, sides, [0, 1], [0, 1], rib, true);
  const arms = 1 + Math.floor(rnd() * 3);
  for (let a = 0; a < arms; a++) {
    const ang = rnd() * Math.PI * 2 + a * 2.1;
    const dir: V3 = [Math.cos(ang), 0, Math.sin(ang)];
    const y = H * (0.35 + rnd() * 0.3);
    const out = 0.9 + rnd() * 0.5;
    const up = H * (0.25 + rnd() * 0.25);
    const p0: V3 = [0, y, 0];
    const p1 = v3.add(p0, v3.scale(dir, out * 0.6));
    const p2: V3 = [p1[0] + dir[0] * out * 0.5, y + 0.25, p1[2] + dir[2] * out * 0.5];
    const p3: V3 = [p2[0], p2[1] + up * 0.5, p2[2]];
    const p4: V3 = [p2[0], p2[1] + up, p2[2]];
    data.tube([p0, p1, p2, p3, p4], [0.2, 0.2, 0.2, 0.19, 0.14], 8, [0, 1], [0, 1], rib, true);
  }
  return { data, height: H };
}

/** A grass tuft: three crossed alpha cards, 1 unit wide and ~0.6 tall (scaled by the instance). */
export function buildGrassTuft(): MeshData {
  const data = new MeshData();
  const w = 0.75;
  const h = 0.6;
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI;
    const dx = Math.cos(a) * w * 0.5;
    const dz = Math.sin(a) * w * 0.5;
    const n: V3 = [0, 1, 0]; // upward normals: lit like the ground, no card-edge shading
    const i0 = data.vertex([-dx, 0, -dz], n, 0, 0, 0.55);
    const i1 = data.vertex([dx, 0, dz], n, 1, 0, 0.55);
    const i2 = data.vertex([dx * 1.1, h, dz * 1.1], n, 1, 1, 1);
    const i3 = data.vertex([-dx * 1.1, h, -dz * 1.1], n, 0, 1, 1);
    data.quad(i0, i1, i2, i3);
  }
  return data;
}

/** Lumpy low-poly blob (rock / bush stand-in when the GLB models are missing). Unit radius, base on y=0. */
export function buildLumpy(seed: number, squash: number, lump: number, shade: number): MeshData {
  const rnd = makeRng(seed * 977 + 5);
  const data = new MeshData();
  const rings = 6;
  const sides = 9;
  const radii: number[] = [];
  for (let i = 0; i < (rings + 1) * sides; i++) radii.push(1 + (rnd() - 0.5) * lump);
  const base = data.positions.length / 3;
  for (let r = 0; r <= rings; r++) {
    const phi = (r / rings) * Math.PI;
    for (let s = 0; s <= sides; s++) {
      const th = (s / sides) * Math.PI * 2;
      const dir: V3 = [Math.sin(phi) * Math.cos(th), Math.cos(phi), Math.sin(phi) * Math.sin(th)];
      const rad = radii[r * sides + (s % sides)]!;
      data.vertex([dir[0] * rad, Math.max(dir[1], -0.35) * rad * squash + 0.35 * squash, dir[2] * rad], dir, s / sides * 2, r / rings * 2, shade * (0.7 + 0.3 * (dir[1] * 0.5 + 0.5)));
    }
  }
  for (let r = 0; r < rings; r++)
    for (let s = 0; s < sides; s++) {
      const a = base + r * (sides + 1) + s;
      data.quad(a, a + 1, a + sides + 2, a + sides + 1);
    }
  return data;
}
