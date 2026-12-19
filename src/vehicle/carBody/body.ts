// Car shell: a z-sliced loft with wheel-well notches (painted outer shell + dark underside/well liner sharing their
// boundary points), the greenhouse (cabin shell) and its glass with window frames. Built in the NOMINAL frame of the
// profile (tables drawn for nomWidth x nomLength); the caller scales the static meshes to the spec. Arches follow the
// spec (trackHalf, wheelBaseHalf, wheelRadius) so they line up with the wheels after that scaling.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Scene } from "@babylonjs/core/scene";
import type { CarSpec } from "../CarClass";
import { merge, ribbon, sample } from "./geom";
import type { OutwardFn } from "./geom";
import type { CarProfile } from "./profiles";

export interface BodyCtx {
  p: CarProfile;
  spec: CarSpec;
  /** spec / nominal scale of the static meshes */
  sx: number;
  sz: number;
  /** axle z in the nominal frame (front first) */
  axles: number[];
  /** arch radius (m): wheel radius + clearance */
  archR: number;
  axleY: number;
  /** nominal half width of the notch's inner wall */
  xin: number;
  /** nominal half width of the body at the axles (tyre outer face + flareExtra) */
  axleW: number;
}

export function makeCtx(spec: CarSpec, p: CarProfile): BodyCtx {
  const sx = spec.width / p.nomWidth;
  const sz = spec.length / p.nomLength;
  const tyreHalf = p.wheel.tyreHalfWidth;
  return {
    p,
    spec,
    sx,
    sz,
    axles: [spec.wheelBaseHalf / sz, -spec.wheelBaseHalf / sz],
    archR: spec.wheelRadius + p.arch.clearance,
    axleY: spec.wheelRadius,
    xin: (spec.trackHalf - tyreHalf - p.arch.innerGap) / sx,
    axleW: (spec.trackHalf + tyreHalf + p.arch.flareExtra) / sx,
  };
}

export interface Section {
  z: number;
  w: number;
  yb: number;
  ys: number;
  ya: number;
  /** arch depth factor 0..1 */
  archF: number;
  /** right-half outline from the centre of the floor, liner part: P0, P1, P2 (P3 = shell[0]) */
  liner: [number, number][];
  /** right-half outline of the painted shell, S0 (arch ceiling edge) .. S7 (centre of the top) */
  shell: [number, number][];
}

export function bodySection(c: BodyCtx, z: number): Section {
  const { p } = c;
  const [, wBase, yb, ysBase, dip] = sample(p.body, z) as [number, number, number, number, number];
  // plan view: waisted base width, flared out around each axle
  let w = wBase;
  const flareLen = p.arch.flareLength / c.sz;
  let ya = yb;
  for (const az of c.axles) {
    const dz = Math.abs(z - az);
    if (dz < flareLen) {
      const bump = Math.cos(((Math.PI / 2) * dz) / flareLen) ** 2;
      w += (c.axleW - sample(p.body, az)[1]!) * bump;
    }
    const dzw = dz * c.sz;
    if (dzw <= c.archR) ya = Math.max(ya, c.axleY + Math.sqrt(Math.max(0, c.archR * c.archR - dzw * dzw)));
  }
  const archF = Math.min(1, Math.max(0, (ya - yb) / 0.1));
  const ys = Math.max(ysBase, ya + p.arch.shoulderMargin);
  const xout = w * (0.97 + 0.025 * archF);
  const x1 = Math.min(c.xin, xout - 0.05);
  const lip = p.arch.lip * archF;
  const h = ys - ya;
  const liner: [number, number][] = [
    [0, yb],
    [x1, yb],
    [x1, ya],
  ];
  const shell: [number, number][] = [
    [xout, ya],
    [w * (0.985 + 0.005 * archF) + lip, ya + Math.min(0.045, 0.25 * h)],
    [w, ya + 0.45 * h],
    [w * (1 - 0.01 * p.roll), ys - Math.min(0.07 * p.roll, 0.3 * h)],
    [w * (1 - 0.1 * p.roll), ys - Math.min(0.02 * p.roll, 0.08 * h)],
    [0.6 * w, ys - dip * 0.45],
    [0.3 * w, ys - dip * 0.85],
    [0, ys - dip],
  ];
  // an open bed: the wall tops stay, the top of the section becomes a trough (inner wall tops S5, foot of the inner wall
  // S6, centre of the floor S7); the columns keep their order, so the cuts and the deformer still find them by index
  const bed = p.bed;
  if (bed && z <= bed.z0 + 1e-9 && z >= bed.z1 - 1e-9) {
    const xi = w - bed.wall;
    shell[5] = [xi, shell[4]![1]];
    shell[6] = [xi, bed.floorY];
    shell[7] = [0, bed.floorY];
  }
  return { z, w, yb, ys, ya, archF, liner, shell };
}

/** Height of the painted top surface at (x, z) (nominal frame), for placing details on it. */
export function surfaceY(c: BodyCtx, z: number, x: number): number {
  const s = bodySection(c, z).shell;
  const ax = Math.abs(x);
  for (let i = 3; i < s.length - 1; i++) {
    const a = s[i]!;
    const b = s[i + 1]!;
    if (ax <= a[0] && ax >= b[0]) return b[1] + ((a[1] - b[1]) * (ax - b[0])) / Math.max(1e-6, a[0] - b[0]);
  }
  return s[s.length - 1]![1];
}

/** Roof panel height at z (crown included), nominal frame. */
export function roofY(c: BodyCtx, z: number): number {
  return sample(c.p.cabin, z)[4]! + 0.012;
}

/** Half width of the painted side at height y (nominal frame), for placing details on the flank. */
export function sideX(c: BodyCtx, z: number, y: number): number {
  const s = bodySection(c, z).shell;
  for (let i = 0; i < 4; i++) {
    const a = s[i]!;
    const b = s[i + 1]!;
    if (y >= a[1] && y <= b[1]) return a[0] + ((b[0] - a[0]) * (y - a[1])) / Math.max(1e-6, b[1] - a[1]);
  }
  return s[3]![0];
}

/** Length (nominal m) of the loft step that forms a bed's front and back wall. */
export const BED_STEP = 0.004;

/** Slice positions (nominal z, descending): table rows, plus dense samples across each arch and the flare around it. */
function bodySlices(c: BodyCtx): number[] {
  const { p } = c;
  const zs: number[] = p.body.map((r) => r[0]!);
  const flareLen = p.arch.flareLength / c.sz;
  const rNom = c.archR / c.sz;
  for (const az of c.axles) {
    // arch: exactly at +-R (the rim of the opening), just outside it (collapsed notch), and every sampleStep between
    zs.push(az + rNom, az - rNom, az + rNom + 0.004 / c.sz, az - rNom - 0.004 / c.sz);
    const step = p.arch.sampleStep / c.sz;
    for (let d = step; d < rNom - 1e-6; d += step) zs.push(az + d, az - d);
    zs.push(az);
    for (let d = 0.1; d < flareLen; d += 0.1) zs.push(az + rNom + d, az - rNom - d);
  }
  // an open bed: its walls (front, back) are loft steps a few mm long, so they stand almost straight
  if (p.bed) zs.push(p.bed.z0 + BED_STEP, p.bed.z0, p.bed.z1, p.bed.z1 - BED_STEP);
  const noseZ = p.body[0]![0]!;
  const tailZ = p.body[p.body.length - 1]![0]!;
  const sorted = zs.filter((z) => z <= noseZ + 1e-9 && z >= tailZ - 1e-9).sort((a, b) => b - a);
  const out: number[] = [];
  for (const z of sorted) if (out.length === 0 || out[out.length - 1]! - z > 1e-4) out.push(z);
  return out;
}

const V = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);

export interface BodyParts {
  paint: Mesh[];
  trim: Mesh[];
  glass: Mesh[];
}

const bodyOutward: OutwardFn = (q) => V(q.x, q.y - 0.6, 0);

/** Shell + liner of the lower body. */
function lowerBody(scene: Scene, n: string, c: BodyCtx): { shell: Mesh; liner: Mesh } {
  const zs = bodySlices(c);
  const secs = zs.map((z) => bodySection(c, z));
  const shellPath = (s: Section): Vector3[] => [
    ...s.shell.map(([x, y]) => V(x, y, s.z)),
    ...s.shell
      .slice(0, -1)
      .reverse()
      .map(([x, y]) => V(-x, y, s.z)),
  ];
  const linerPath = (s: Section): Vector3[] => {
    const right = [...s.liner.map(([x, y]) => V(x, y, s.z)), V(s.shell[0]![0], s.shell[0]![1], s.z)];
    const left = right
      .slice(1)
      .reverse()
      .map((q) => V(-q.x, q.y, q.z));
    return [...left, ...right];
  };
  const collapse = (path: Vector3[], z: number, y: number): Vector3[] => path.map(() => V(0, y, z));
  const first = secs[0]!;
  const last = secs[secs.length - 1]!;
  // the cap point sits on the floor line so the flat end face is (almost) all shell: only a sliver of liner remains
  const capY = (s: Section): number => s.yb + 0.01;
  const shellPaths = [
    collapse(shellPath(first), first.z + 0.004, capY(first)),
    ...secs.map(shellPath),
    collapse(shellPath(last), last.z - 0.004, capY(last)),
  ];
  const linerPaths = [
    collapse(linerPath(first), first.z + 0.004, capY(first)),
    ...secs.map(linerPath),
    collapse(linerPath(last), last.z - 0.004, capY(last)),
  ];
  return {
    shell: c.p.bed
      ? bedShell(scene, n, c, secs, shellPaths)
      : c.p.panels.rearDoors
        ? flatTailShell(scene, n, shellPaths)
        : ribbon(`${n}_shell`, shellPaths, false, scene, bodyOutward),
    liner: ribbon(`${n}_liner`, linerPaths, false, scene, bodyOutward),
  };
}

/**
 * The shell of a body with twin rear doors: the flat tail face is its own ribbon, so its normals all point back and the
 * doors shade as flat panels (a ribbon smooths the normals of the vertices it shares: a fan from one cap point would shade
 * as a gradient).
 */
function flatTailShell(scene: Scene, n: string, shellPaths: Vector3[][]): Mesh {
  const k = shellPaths.length;
  const m = merge(`${n}_shell`, [
    ribbon(`${n}_shellBody`, shellPaths.slice(0, k - 1), false, scene, bodyOutward),
    ribbon(`${n}_shellTail`, shellPaths.slice(k - 2), false, scene, () => V(0, 0, -1)),
  ]);
  if (!m) throw new Error("tail: no shell");
  return m;
}

/**
 * The shell of a body with an open bed: the same loft, but cut into ribbons where the surface has an edge (the bed's front and
 * back wall in z, the wall tops, the inner walls and the floor across), so every edge shades crisp: a ribbon smooths the normals
 * of the vertices it shares. `shellPaths` is the loft's list of paths with the collapsed cap rows at both ends.
 */
function bedShell(scene: Scene, n: string, c: BodyCtx, secs: Section[], shellPaths: Vector3[][]): Mesh {
  const bed = c.p.bed!;
  const at = (z: number): number => secs.findIndex((s) => Math.abs(s.z - z) < 1e-6) + 1; // +1: shellPaths has the cap row first
  const iA = at(bed.z0 + BED_STEP);
  const iB = at(bed.z0);
  const iC = at(bed.z1);
  const iD = at(bed.z1 - BED_STEP);
  if (iA < 1 || iB < 1 || iC < 1 || iD < 1) throw new Error("bed: the loft has no slice at a bed wall");
  const up = V(0, 1, 0);
  const parts: Mesh[] = [];
  const full = (name: string, from: number, to: number): void => {
    parts.push(ribbon(`${n}_shell${name}`, shellPaths.slice(from, to + 1), false, scene, bodyOutward));
  };
  // the section path indexes: 0..7 = S0..S7 of the right half, 8..14 = S6..S0 of the left half
  const sub = (name: string, from: number, to: number, idx: number[], outward: (p: Vector3) => Vector3): void => {
    const paths = shellPaths.slice(from, to + 1).map((p) => idx.map((i) => p[i]!));
    parts.push(ribbon(`${n}_shell${name}`, paths, false, scene, outward));
  };
  const flank = (name: string, from: number, to: number): void => {
    sub(`${name}FlankR`, from, to, [0, 1, 2, 3, 4], bodyOutward);
    sub(`${name}FlankL`, from, to, [10, 11, 12, 13, 14], bodyOutward);
    sub(`${name}TopR`, from, to, [4, 5], () => up);
    sub(`${name}TopL`, from, to, [9, 10], () => up);
  };
  full("Front", 0, iA);
  // the front wall of the bed (faces the tail), the trough, the back wall (faces the nose)
  flank("FrontWall", iA, iB);
  sub("FrontWall", iA, iB, [5, 6, 7, 8, 9], () => V(0, 0, -1));
  flank("Bed", iB, iC);
  sub("BedInnerR", iB, iC, [5, 6], () => V(-1, 0, 0));
  sub("BedInnerL", iB, iC, [8, 9], () => V(1, 0, 0));
  sub("BedFloor", iB, iC, [6, 7, 8], () => up);
  flank("BackWall", iC, iD);
  sub("BackWall", iC, iD, [5, 6, 7, 8, 9], () => V(0, 0, 1));
  full("Back", iD, shellPaths.length - 1);
  const m = merge(`${n}_shell`, parts);
  if (!m) throw new Error("bed: no shell");
  return m;
}

// ---------------------------------------------------------------------------------------------------- greenhouse
const U_MAX = 7; // cabin half section: points u = 0 (below the belt) .. 7 (roof centre); f = 0..14 runs left belt -> right belt

function cabinHalf(c: BodyCtx, z: number): [number, number][] {
  const [, wb, yBelt, wr, yr] = sample(c.p.cabin, z) as [number, number, number, number, number];
  return [
    [wb, yBelt - 0.06],
    [wb, yBelt],
    [wb + (wr - wb) * 0.42 + 0.012, yBelt + 0.4 * (yr - yBelt)],
    [wb + (wr - wb) * 0.85 + 0.006, yBelt + 0.82 * (yr - yBelt)],
    [wr, yr - 0.045],
    [0.62 * wr, yr - 0.012],
    [0.3 * wr, yr + 0.004],
    [0, yr + 0.012],
  ];
}

/** Point on the greenhouse surface; f in 0..14 runs from the left belt over the roof to the right belt. */
function cabinP(c: BodyCtx, z: number, f: number): Vector3 {
  const half = cabinHalf(c, z);
  const left = f <= U_MAX;
  const u = Math.min(U_MAX, Math.max(0, left ? f : 2 * U_MAX - f));
  const i = Math.min(U_MAX - 1, Math.floor(u));
  const t = u - i;
  const a = half[i]!;
  const b = half[i + 1]!;
  const x = a[0] + (b[0] - a[0]) * t;
  const y = a[1] + (b[1] - a[1]) * t;
  return V(left ? -x : x, y, z);
}

function cabinNormal(c: BodyCtx, z: number, f: number): Vector3 {
  const e = 0.01;
  const df = Math.min(0.05, f, 2 * U_MAX - f);
  const dz = cabinP(c, z + e, f).subtract(cabinP(c, z - e, f));
  const dfv = cabinP(c, z, f + df).subtract(cabinP(c, z, f - df));
  const nrm = Vector3.Cross(dfv, dz);
  const p = cabinP(c, z, f);
  if (Vector3.Dot(nrm, V(p.x, p.y - 0.8, 0)) < 0) nrm.scaleInPlace(-1);
  return nrm.normalize();
}

const cabinOutward: OutwardFn = (q) => V(q.x, q.y - 0.75, 0);

function cabinShell(scene: Scene, n: string, c: BodyCtx): Mesh {
  const rows = c.p.cabin.map((r) => r[0]!);
  const zs: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    zs.push(rows[i]!);
    if (i + 1 < rows.length) zs.push((rows[i]! + rows[i + 1]!) / 2);
  }
  const paths = zs.map((z) => Array.from({ length: 2 * U_MAX + 1 }, (_, f) => cabinP(c, z, f)));
  return ribbon(`${n}_cabin`, paths, false, scene, cabinOutward);
}

/** A window opening as a mapping (s, t) in [0,1]^2 -> (z, f); lists of the s / t samples that follow the surface's kinks. */
interface Opening {
  at: (s: number, t: number) => [number, number];
  sSamples: number[];
  tSamples: number[];
  /** extent along s (metres) and t (u / f units), for the frame margins */
  lenS: number;
  lenT: number;
}

function openings(c: BodyCtx): Opening[] {
  const g = c.p.glass;
  const out: Opening[] = [];
  const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
  const [u0, u1] = g.sideU;
  const tU = [
    0,
    ...Array.from({ length: Math.floor(u1) - Math.ceil(u0) + 1 }, (_, i) => (Math.ceil(u0) + i - u0) / (u1 - u0)),
    1,
  ].filter((v, i, a) => i === 0 || v > a[i - 1]! + 1e-6);
  for (const sgn of [-1, 1]) {
    for (const q of g.side) {
      out.push({
        at: (s, t) => {
          const z = lerp(lerp(q.front[0], q.front[1], t), lerp(q.back[0], q.back[1], t), s);
          const u = lerp(u0, u1, t);
          return [z, sgn < 0 ? u : 2 * U_MAX - u];
        },
        sSamples: Array.from({ length: 9 }, (_, i) => i / 8),
        tSamples: tU,
        lenS: Math.abs(q.back[0] - q.front[0]),
        lenT: u1 - u0,
      });
    }
  }
  for (const w of [g.windscreen, g.rear]) {
    const [za, zb] = w.z;
    const f0 = w.u;
    const f1 = 2 * U_MAX - w.u;
    const rows = c.p.cabin.map((r) => r[0]!).filter((z) => z < Math.max(za, zb) - 1e-3 && z > Math.min(za, zb) + 1e-3);
    const sS = [0, ...rows.map((z) => (z - za) / (zb - za)), 1].sort((a, b) => a - b);
    const tS = [
      0,
      ...Array.from({ length: 2 * U_MAX + 1 }, (_, i) => i)
        .filter((f) => f > f0 + 1e-3 && f < f1 - 1e-3)
        .map((f) => (f - f0) / (f1 - f0)),
      1,
    ];
    out.push({
      at: (s, t) => [lerp(za, zb, s), lerp(f0, f1, t)],
      sSamples: sS,
      tSamples: tS,
      lenS: Math.abs(zb - za),
      lenT: f1 - f0,
    });
  }
  return out;
}

function glassAndFrames(scene: Scene, n: string, c: BodyCtx): { glass: Mesh[]; frames: Mesh[] } {
  const g = c.p.glass;
  const glass: Mesh[] = [];
  const frames: Mesh[] = [];
  const surf = (z: number, f: number, off: number): Vector3 => cabinP(c, z, f).add(cabinNormal(c, z, f).scale(off));
  openings(c).forEach((o, k) => {
    const pt = (s: number, t: number, off: number): Vector3 => {
      const [z, f] = o.at(s, t);
      return surf(z, f, off);
    };
    glass.push(
      ribbon(
        `${n}_glass${k}`,
        o.sSamples.map((s) => o.tSamples.map((t) => pt(s, t, g.proud))),
        false,
        scene,
        cabinOutward,
      ),
    );
    // frame: ring between the opening's outline and the same outline pushed out by the frame width
    const ms = g.frameZ / o.lenS;
    const mt = g.frameU / o.lenT;
    const loop = (sMin: number, sMax: number, tMin: number, tMax: number, off: number): Vector3[] => {
      const pts: Vector3[] = [];
      const nS = 8;
      const nT = 8;
      for (let i = 0; i < nS; i++) pts.push(pt(sMin + ((sMax - sMin) * i) / nS, tMin, off));
      for (let i = 0; i < nT; i++) pts.push(pt(sMax, tMin + ((tMax - tMin) * i) / nT, off));
      for (let i = 0; i < nS; i++) pts.push(pt(sMax - ((sMax - sMin) * i) / nS, tMax, off));
      for (let i = 0; i < nT; i++) pts.push(pt(sMin, tMax - ((tMax - tMin) * i) / nT, off));
      return pts;
    };
    frames.push(
      ribbon(
        `${n}_frame${k}`,
        [loop(-ms, 1 + ms, -mt, 1 + mt, g.proud + 0.001), loop(0, 1, 0, 1, g.proud + 0.001)],
        true,
        scene,
        cabinOutward,
      ),
    );
  });
  return { glass, frames };
}

/**
 * One thin sheet per window opening (same order as the glass meshes), a few mm above the paint and below the glass: what
 * a broken window shows (the cabin shell behind the glass is painted). Coarse on purpose: the paint is smooth between
 * the table rows, so the sheet only needs its kinks.
 */
export function windowSheets(scene: Scene, n: string, c: BodyCtx): Mesh[] {
  const off = 0.004;
  return openings(c).map((o, k) => {
    const pt = (s: number, t: number): Vector3 => {
      const [z, f] = o.at(s, t);
      return cabinP(c, z, f).add(cabinNormal(c, z, f).scale(off));
    };
    const z0 = o.at(0, 0.5)[0];
    const z1 = o.at(1, 0.5)[0];
    const rows = c.p.cabin.map((r) => (r[0]! - z0) / (z1 - z0)).filter((s) => s > 0.02 && s < 0.98);
    const sS = [0, 1, ...rows].sort((a, b) => a - b).filter((v, i, a) => i === 0 || v - a[i - 1]! > 0.04);
    return ribbon(
      `${n}_sheet${k}`,
      sS.map((s) => o.tSamples.map((t) => pt(s, t))),
      false,
      scene,
      cabinOutward,
    );
  });
}

export function buildBody(scene: Scene, n: string, c: BodyCtx): BodyParts {
  const { shell, liner } = lowerBody(scene, n, c);
  const cabin = cabinShell(scene, n, c);
  const { glass, frames } = glassAndFrames(scene, n, c);
  return { paint: [shell, cabin], trim: [liner, ...frames], glass };
}
