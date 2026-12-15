// LandmarkModels: pure geometry (no Babylon, no DOM) of the ten hand-modelled Stockholm landmarks. Each kind is authored in
// "nominal" real metres in the landmark's local frame (u = local x across, v = local z along, y up from the base; the
// front is local -Z; the compass follows from that, see src/track/landmarks.ts), as one triangle soup per surface class.
// `placeLandmark` then scales the model to the spec's footprint (u by halfWidth / nominal.hw, v by halfDepth / nominal.hd,
// y by heightScale), rotates it by the heading and moves it to the ground.
// Surface classes (one PBR material each, see Landmarks.ts): brick, red (red render), sand (ochre render), cream (pale
// stone / render / trim), grey (granite), copper (verdigris roofs), tin (dark roofs, iron), gold, glass (windows).
import type { LandmarkKind, LandmarkSpec } from "../maps/types";
import { DEFAULT_PASSAGE, LANDMARK_NOMINAL, SLOTTET_ARC, modelFrame, slottetArcPoints } from "../track/landmarks";
import { Soup } from "./CityGeometry";
import { buildNewYorkModel, isNewYorkKind } from "./landmarks/newYork";
import type { V3 } from "./CityGeometry";
import {
  countyHall,
  gherkin,
  somersetHouse,
  cleopatrasNeedle,
  hmsBelfast,
  towerOfLondon,
  horseGuards,
  admiraltyArch,
  brickViaduct,
  millenniumBridge,
  cenotaph,
  walkieTalkie,
  cheesegrater,
  btTower,
  londonEye,
  monument,
  nationalGallery,
  nelsonsColumn,
  palaceOfWestminster,
  shard,
  stPauls,
  tateModern,
  towerBridge,
  westminsterAbbey,
} from "./LandmarkModelsLondon";

// New York adds steel (stainless / bare metal), blue (painted bridge steel), curtain (modern glass walls, no lit windows),
// lit (warm emissive: floodlit crowns, lit signs) and three LED screen colours (red, blue, green), see src/scenery/Landmarks.ts.
export const LANDMARK_MATS = [
  "brick",
  "red",
  "sand",
  "cream",
  "grey",
  "copper",
  "tin",
  "gold",
  "glass",
  "steel",
  "blue",
  "curtain",
  "lit",
  "ledR",
  "ledB",
  "ledG",
  "white",
] as const;
export type LandmarkMat = (typeof LANDMARK_MATS)[number];
export type ModelSoups = Record<LandmarkMat, Soup>;

export interface ModelOptions {
  /** False (low graphics): no window surrounds, fewer lattice struts. */
  detail: boolean;
  /** Half width of Riksdagshuset's passage in nominal metres. */
  passage: number;
  /** Riksdagshuset: nominal height of the underside of the arch above the base (clears the road deck: Riksgatan bridges through). */
  archY: number;
}

const W: V3 = [1, 1, 1];
const TAU = Math.PI * 2;

/** A straight wall: from (x0, z0) to (x1, z1), outward normal (nx, nz). Positions along it are metres from the start. */
interface Wall {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  nx: number;
  nz: number;
}

/** A row of windows on a wall. `count` + `margin` fix the bays (shared with `pilasters`); else pitch decides. */
interface Row {
  y0: number;
  y1: number;
  w: number;
  pitch?: number;
  count?: number;
  margin?: number;
  arch?: boolean;
  trim?: LandmarkMat;
  ped?: boolean;
  skip?: (t: number) => boolean;
}

const wallLen = (w: Wall): number => Math.hypot(w.x1 - w.x0, w.z1 - w.z0);

/** The four walls of an axis-aligned rectangle: front (-v), back (+v), right (+u), left (-u). */
export function rect(cx: number, cz: number, hu: number, hv: number): { front: Wall; back: Wall; right: Wall; left: Wall } {
  return {
    front: { x0: cx - hu, z0: cz - hv, x1: cx + hu, z1: cz - hv, nx: 0, nz: -1 },
    back: { x0: cx + hu, z0: cz + hv, x1: cx - hu, z1: cz + hv, nx: 0, nz: 1 },
    right: { x0: cx + hu, z0: cz - hv, x1: cx + hu, z1: cz + hv, nx: 1, nz: 0 },
    left: { x0: cx - hu, z0: cz + hv, x1: cx - hu, z1: cz - hv, nx: -1, nz: 0 },
  };
}

/** Bay centres (and boundaries) along a wall of length `len`. */
function bays(len: number, count: number, margin: number): { step: number } {
  return { step: (len - 2 * margin) / count };
}

export class M {
  readonly s: ModelSoups;
  constructor(readonly opt: ModelOptions) {
    const s = {} as ModelSoups;
    for (const k of LANDMARK_MATS) s[k] = new Soup();
    this.s = s;
  }

  box(
    m: LandmarkMat,
    cx: number,
    cz: number,
    y0: number,
    y1: number,
    hu: number,
    hv: number,
    top = true,
    bottom = false,
  ): void {
    this.s[m].box(cx, cz, y0, y1, hu, hv, 0, W, top, bottom);
  }

  boxRot(
    m: LandmarkMat,
    cx: number,
    cz: number,
    y0: number,
    y1: number,
    hu: number,
    hv: number,
    heading: number,
    top = true,
  ): void {
    this.s[m].box(cx, cz, y0, y1, hu, hv, heading, W, top, false);
  }

  /** The four walls only (a band round a building). */
  ring(m: LandmarkMat, cx: number, cz: number, y0: number, y1: number, hu: number, hv: number): void {
    this.s[m].box(cx, cz, y0, y1, hu, hv, 0, W, false, false);
  }

  /** A convex polygon facing away from `ref` (inside the solid). Duplicate points are dropped. */
  face(m: LandmarkMat, pts: V3[], ref: V3): void {
    const p: V3[] = [];
    for (const q of pts) {
      const l = p[p.length - 1];
      if (!l || Math.abs(l[0] - q[0]) + Math.abs(l[1] - q[1]) + Math.abs(l[2] - q[2]) > 1e-6) p.push(q);
    }
    const f = p[0]!;
    const l = p[p.length - 1]!;
    if (p.length > 1 && Math.abs(l[0] - f[0]) + Math.abs(l[1] - f[1]) + Math.abs(l[2] - f[2]) <= 1e-6) p.pop();
    if (p.length < 3) return;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let i = 0; i < p.length; i++) {
      const a = p[i]!;
      const b = p[(i + 1) % p.length]!;
      nx += (a[1] - b[1]) * (a[2] + b[2]);
      ny += (a[2] - b[2]) * (a[0] + b[0]);
      nz += (a[0] - b[0]) * (a[1] + b[1]);
      cx += a[0];
      cy += a[1];
      cz += a[2];
    }
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-9) return;
    nx /= len;
    ny /= len;
    nz /= len;
    if ((cx / p.length - ref[0]) * nx + (cy / p.length - ref[1]) * ny + (cz / p.length - ref[2]) * nz < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    this.s[m].poly(p, [nx, ny, nz]);
  }

  /** A rectangular frustum: bottom (hu0, hv0) at y0, top (hu1, hv1) at y1 (a pyramid or a ridge when a half extent is 0).
   *  `cap`: the flat top. */
  frustum(
    m: LandmarkMat,
    cx: number,
    cz: number,
    y0: number,
    y1: number,
    hu0: number,
    hv0: number,
    hu1: number,
    hv1: number,
    cap = true,
  ): void {
    const b = (su: number, sv: number): V3 => [cx + su * hu0, y0, cz + sv * hv0];
    const t = (su: number, sv: number): V3 => [cx + su * hu1, y1, cz + sv * hv1];
    const ref: V3 = [cx, (y0 + y1) / 2, cz];
    this.face(m, [b(1, -1), b(1, 1), t(1, 1), t(1, -1)], ref);
    this.face(m, [b(-1, 1), b(-1, -1), t(-1, -1), t(-1, 1)], ref);
    this.face(m, [b(1, 1), b(-1, 1), t(-1, 1), t(1, 1)], ref);
    this.face(m, [b(-1, -1), b(1, -1), t(1, -1), t(-1, -1)], ref);
    if (cap) this.face(m, [t(-1, -1), t(-1, 1), t(1, 1), t(1, -1)], [cx, y0 - 1, cz]);
  }

  /** A gabled roof over the rectangle: ridge along v (alongV) or u. The gable ends are `endMat`. */
  gable(
    roof: LandmarkMat,
    endMat: LandmarkMat,
    cx: number,
    cz: number,
    y0: number,
    hu: number,
    hv: number,
    rise: number,
    alongV: boolean,
  ): void {
    const ref: V3 = [cx, y0 + rise / 3, cz];
    const yr = y0 + rise;
    if (alongV) {
      this.face(
        roof,
        [
          [cx + hu, y0, cz - hv],
          [cx + hu, y0, cz + hv],
          [cx, yr, cz + hv],
          [cx, yr, cz - hv],
        ],
        ref,
      );
      this.face(
        roof,
        [
          [cx - hu, y0, cz + hv],
          [cx - hu, y0, cz - hv],
          [cx, yr, cz - hv],
          [cx, yr, cz + hv],
        ],
        ref,
      );
      this.face(
        endMat,
        [
          [cx - hu, y0, cz + hv],
          [cx + hu, y0, cz + hv],
          [cx, yr, cz + hv],
        ],
        ref,
      );
      this.face(
        endMat,
        [
          [cx + hu, y0, cz - hv],
          [cx - hu, y0, cz - hv],
          [cx, yr, cz - hv],
        ],
        ref,
      );
    } else {
      this.face(
        roof,
        [
          [cx - hu, y0, cz + hv],
          [cx + hu, y0, cz + hv],
          [cx + hu, yr, cz],
          [cx - hu, yr, cz],
        ],
        ref,
      );
      this.face(
        roof,
        [
          [cx + hu, y0, cz - hv],
          [cx - hu, y0, cz - hv],
          [cx - hu, yr, cz],
          [cx + hu, yr, cz],
        ],
        ref,
      );
      this.face(
        endMat,
        [
          [cx + hu, y0, cz + hv],
          [cx + hu, y0, cz - hv],
          [cx + hu, yr, cz],
        ],
        ref,
      );
      this.face(
        endMat,
        [
          [cx - hu, y0, cz - hv],
          [cx - hu, y0, cz + hv],
          [cx - hu, yr, cz],
        ],
        ref,
      );
    }
  }

  /** A sloping wedge (a ramp): the slope rises from y = 0 at v0 to `h` at v1 over u0..u1; side triangles, no back. */
  wedge(m: LandmarkMat, u0: number, u1: number, v0: number, v1: number, h: number): void {
    const ref: V3 = [(u0 + u1) / 2, h / 3, (v0 + v1) / 2];
    this.face(
      m,
      [
        [u0, 0, v0],
        [u1, 0, v0],
        [u1, h, v1],
        [u0, h, v1],
      ],
      [ref[0], -5, ref[2]],
    );
    this.face(
      m,
      [
        [u1, 0, v0],
        [u1, 0, v1],
        [u1, h, v1],
      ],
      [ref[0], ref[1], ref[2]],
    );
    this.face(
      m,
      [
        [u0, 0, v1],
        [u0, 0, v0],
        [u0, h, v1],
      ],
      [ref[0], ref[1], ref[2]],
    );
  }

  /** A surface of revolution about the vertical axis through (cx, cz). `profile` is (radius, y) walking up the OUTSIDE
   *  (bottom to top). `flat`: facets (a polygon tower or spire, radius = circumradius, `rot` turns the corners);
   *  else smooth round the axis. `smooth`: normals also blend along the profile (domes, bulbs). a0..a1: an arc only. */
  lathe(
    m: LandmarkMat,
    cx: number,
    cz: number,
    profile: readonly (readonly [number, number])[],
    segs: number,
    o: { flat?: boolean; smooth?: boolean; rot?: number; a0?: number; a1?: number } = {},
  ): void {
    const a0 = o.a0 ?? 0;
    const a1 = o.a1 ?? TAU;
    const rot = o.rot ?? 0;
    const soup = this.s[m];
    const ang = (k: number): number => rot + a0 + ((a1 - a0) * k) / segs;
    const pn: [number, number][] = [];
    for (let i = 0; i + 1 < profile.length; i++) {
      const dr = profile[i + 1]![0] - profile[i]![0];
      const dy = profile[i + 1]![1] - profile[i]![1];
      const l = Math.hypot(dr, dy) || 1;
      pn.push([dy / l, -dr / l]);
    }
    const vn = (i: number, th: number, seg: number): V3 => {
      let nr = pn[Math.min(seg, pn.length - 1)]![0];
      let ny = pn[Math.min(seg, pn.length - 1)]![1];
      if (o.smooth) {
        const a = pn[Math.max(0, i - 1)]!;
        const b = pn[Math.min(pn.length - 1, i)]!;
        nr = a[0] + b[0];
        ny = a[1] + b[1];
        const l = Math.hypot(nr, ny) || 1;
        nr /= l;
        ny /= l;
      }
      return [nr * Math.cos(th), ny, nr * Math.sin(th)];
    };
    const pt = (i: number, th: number): V3 => [
      cx + profile[i]![0] * Math.cos(th),
      profile[i]![1],
      cz + profile[i]![0] * Math.sin(th),
    ];
    for (let i = 0; i + 1 < profile.length; i++) {
      const r0 = profile[i]![0];
      const r1 = profile[i + 1]![0];
      for (let k = 0; k < segs; k++) {
        const ta = ang(k);
        const tb = ang(k + 1);
        if (o.flat) {
          const tm = (ta + tb) / 2;
          const n: V3 = [pn[i]![0] * Math.cos(tm), pn[i]![1], pn[i]![0] * Math.sin(tm)];
          const q: V3[] = [pt(i, ta), pt(i, tb), pt(i + 1, tb), pt(i + 1, ta)];
          if (r0 < 1e-4) soup.poly([q[0]!, q[2]!, q[3]!], n);
          else if (r1 < 1e-4) soup.poly([q[0]!, q[1]!, q[2]!], n);
          else soup.quad(q[0]!, q[1]!, q[2]!, q[3]!, n);
        } else if (r0 < 1e-4)
          soup.triN(pt(i, ta), pt(i + 1, tb), pt(i + 1, ta), vn(i, ta, i), vn(i + 1, tb, i), vn(i + 1, ta, i));
        else if (r1 < 1e-4)
          soup.triN(pt(i, ta), pt(i, tb), pt(i + 1, ta), vn(i, ta, i), vn(i, tb, i), vn(i + 1, ta, i));
        else
          soup.quadN(
            pt(i, ta),
            pt(i, tb),
            pt(i + 1, tb),
            pt(i + 1, ta),
            vn(i, ta, i),
            vn(i, tb, i),
            vn(i + 1, tb, i),
            vn(i + 1, ta, i),
          );
      }
    }
  }

  /** One window polygon on a wall: centre `t` along it, y0..y1, width w, grown by `grow`, `off` in front of the wall. */
  private windowPoly(
    w: Wall,
    t: number,
    y0: number,
    y1: number,
    ww: number,
    arch: boolean,
    off: number,
    grow: number,
  ): V3[] {
    const len = wallLen(w) || 1;
    const dx = (w.x1 - w.x0) / len;
    const dz = (w.z1 - w.z0) / len;
    const pos = (a: number, y: number): V3 => [w.x0 + dx * (t + a) + w.nx * off, y, w.z0 + dz * (t + a) + w.nz * off];
    const h = ww / 2 + grow;
    const ya = y0 - grow;
    const yb = y1 + grow;
    if (!arch) return [pos(-h, ya), pos(h, ya), pos(h, yb), pos(-h, yb)];
    const spring = yb - h;
    const n = this.opt.detail ? 5 : 3;
    const pts: V3[] = [pos(-h, ya), pos(h, ya)];
    for (let j = 0; j <= n; j++) {
      const a = (j * Math.PI) / n;
      pts.push(pos(h * Math.cos(a), spring + h * Math.sin(a)));
    }
    return pts;
  }

  /** Window centres of a row on a wall. */
  private centres(w: Wall, r: Row): number[] {
    const len = wallLen(w);
    const margin = r.margin ?? (r.pitch ?? 4) * 0.5;
    const count = r.count ?? Math.max(1, Math.floor((len - 2 * margin) / (r.pitch ?? 4)));
    const step = (len - 2 * margin) / count;
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      const t = margin + (i + 0.5) * step;
      if (!r.skip || !r.skip(t)) out.push(t);
    }
    return out;
  }

  windows(w: Wall, r: Row): void {
    const n: V3 = [w.nx, 0, w.nz];
    for (const t of this.centres(w, r)) {
      if (r.trim && this.opt.detail)
        this.s[r.trim].poly(this.windowPoly(w, t, r.y0, r.y1, r.w, r.arch ?? false, 0.07, 0.28), n);
      this.s.glass.poly(this.windowPoly(w, t, r.y0, r.y1, r.w, r.arch ?? false, 0.14, 0), n);
      if (r.ped && this.opt.detail) {
        const len = wallLen(w) || 1;
        const dx = (w.x1 - w.x0) / len;
        const dz = (w.z1 - w.z0) / len;
        const p = (a: number, y: number): V3 => [w.x0 + dx * (t + a) + w.nx * 0.2, y, w.z0 + dz * (t + a) + w.nz * 0.2];
        const hw = r.w / 2 + 0.5;
        this.s.cream.poly([p(-hw, r.y1 + 0.45), p(hw, r.y1 + 0.45), p(0, r.y1 + 1.5)], n);
      }
    }
  }

  /** One window on the curved wall of a round bay, at angle `th` on the circle (cx, cz, r). */
  windowAtAngle(cx: number, cz: number, rad: number, th: number, r: Row): void {
    const nx = Math.cos(th);
    const nz = Math.sin(th);
    const px = cx + nx * rad;
    const pz = cz + nz * rad;
    const hw = r.w / 2 + 0.2;
    const wall: Wall = { x0: px + nz * hw, z0: pz - nx * hw, x1: px - nz * hw, z1: pz + nx * hw, nx, nz };
    this.windows(wall, { ...r, count: 1, margin: 0.2 });
  }

  /** Pilasters at the bay boundaries of a wall (matching a Row with the same count and margin). */
  pilasters(
    w: Wall,
    mat: LandmarkMat,
    count: number,
    margin: number,
    width: number,
    depth: number,
    y0: number,
    y1: number,
    capMat?: LandmarkMat,
  ): void {
    const len = wallLen(w);
    const { step } = bays(len, count, margin);
    const dx = (w.x1 - w.x0) / len;
    const dz = (w.z1 - w.z0) / len;
    const alongU = Math.abs(dx) > Math.abs(dz);
    for (let i = 0; i <= count; i++) {
      const t = margin + i * step;
      const cx = w.x0 + dx * t + (w.nx * depth) / 2;
      const cz = w.z0 + dz * t + (w.nz * depth) / 2;
      const hu = alongU ? width / 2 : depth / 2;
      const hv = alongU ? depth / 2 : width / 2;
      this.box(mat, cx, cz, y0, y1, hu, hv, true);
      if (capMat)
        this.box(
          capMat,
          cx + w.nx * 0.15,
          cz + w.nz * 0.15,
          y1 - 1.2,
          y1,
          hu + (alongU ? 0.25 : 0.15),
          hv + (alongU ? 0.15 : 0.25),
          true,
        );
    }
  }

  /** Slit windows stacked up the four faces of a square tower. */
  slits(
    cx: number,
    cz: number,
    hs: number,
    y0: number,
    y1: number,
    every: number,
    height: number,
    w: number,
    perFace = 1,
  ): void {
    const r = rect(cx, cz, hs, hs);
    for (const wall of [r.front, r.back, r.right, r.left]) {
      for (let y = y0; y + height < y1; y += every)
        this.windows(wall, { y0: y, y1: y + height, w, count: perFace, margin: hs * 0.45 });
    }
  }

  /** Round corner pinnacle: a brick post with a copper pyramid. */
  pinnacle(cx: number, cz: number, y0: number, h: number, hs: number, post: LandmarkMat, cap: LandmarkMat): void {
    this.box(post, cx, cz, y0, y0 + h, hs, hs, true);
    this.frustum(cap, cx, cz, y0 + h, y0 + h + hs * 3.2, hs * 1.15, hs * 1.15, 0, 0, false);
  }
}

// ------------------------------------------------------------------------------------------------ the buildings

function stadshuset(m: M): void {
  const H = 24;
  // south (water) wing: wall at v = -38, an arcade in front of it (v -40..-38); north wing; west, east and middle wings
  m.box("brick", 0, -30, 0, H, 75, 8);
  m.box("brick", 0, 31, 0, H, 75, 9);
  m.box("brick", -66, 0, 0, H, 9, 22);
  m.box("brick", 66, 0, 0, H, 9, 22);
  m.box("brick", 17, 0, 0, H, 7, 22);
  m.ring("cream", 0, 0, 0, 1.2, 75.2, 40.2);
  m.ring("cream", 0, 0, H - 1.4, H, 75.3, 40.3);
  m.gable("copper", "brick", 0, -30, H, 75, 8, 6, false);
  m.gable("copper", "brick", 0, 31, H, 75, 9, 6, false);
  m.gable("copper", "brick", -66, 0, H, 9, 22, 6, true);
  m.gable("copper", "brick", 66, 0, H, 9, 22, 6, true);
  m.gable("copper", "brick", 17, 0, H, 7, 22, 5, true);
  // arcade along the water front: piers, a lintel band, dark arched openings
  const front: Wall = { x0: -72, z0: -38, x1: 53, z1: -38, nx: 0, nz: -1 };
  const bay = 5.7;
  const n = Math.round(125 / bay);
  const step = 125 / n;
  for (let i = 0; i <= n; i++) m.box("cream", -72 + i * step, -39, 0, 6.6, 0.8, 1.0);
  m.box("cream", -9.5, -39, 6.6, 8.2, 62.8, 1.15);
  m.windows(front, { y0: 0, y1: 6.2, w: step - 2.2, count: n, margin: 0, arch: true });
  // a tall arched window band above, narrow windows elsewhere
  m.windows(front, { y0: 10, y1: 20, w: 2.6, arch: true, count: n, margin: 0, trim: "cream" });
  const wings = [rect(0, 31, 75, 9), rect(-66, 0, 9, 22), rect(66, 0, 9, 22)];
  m.windows(wings[0]!.back, { y0: 4, y1: 10, w: 1.3, pitch: 4.2, margin: 4 });
  m.windows(wings[0]!.back, { y0: 12, y1: 19, w: 1.3, pitch: 4.2, margin: 4 });
  for (const side of [wings[1]!.left, wings[2]!.right]) {
    m.windows(side, { y0: 4, y1: 10, w: 1.3, pitch: 4.2, margin: 12 });
    m.windows(side, { y0: 12, y1: 19, w: 1.3, pitch: 4.2, margin: 12 });
  }
  // the 106 m tower (south-east corner)
  const tx = 63;
  const tz = -32;
  m.box("brick", tx, tz, 0, 70, 7.8, 7.8, false);
  m.slits(tx, tz, 7.8, 9, 66, 8, 4.8, 0.7, 3);
  m.box("cream", tx, tz, 70, 71.3, 8.3, 8.3, true);
  m.box("tin", tx, tz, 71.3, 82, 6.2, 6.2, true);
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) m.box("brick", tx + sx * 6.3, tz + sz * 6.3, 71.3, 82, 1.6, 1.6, true);
  m.box("cream", tx, tz, 82, 83, 8.2, 8.2, true);
  m.frustum("copper", tx, tz, 83, 88, 8.2, 8.2, 3.6, 3.6);
  m.box("copper", tx, tz, 88, 93, 3.2, 3.2, true);
  const lant = rect(tx, tz, 3.2, 3.2);
  for (const w of [lant.front, lant.back, lant.right, lant.left])
    m.windows(w, { y0: 89, y1: 92.2, w: 1.6, count: 1, margin: 0.8, arch: true });
  m.frustum("copper", tx, tz, 93, 97, 3.6, 3.6, 0.8, 0.8);
  m.frustum("copper", tx, tz, 97, 101.5, 0.8, 0.8, 0.15, 0.15, false);
  // the Three Crowns
  m.box("gold", tx, tz, 101.5, 102.1, 1.3, 0.5);
  for (const d of [-0.9, 0, 0.9]) {
    m.box("gold", tx + d, tz, 102.1, 104.2, 0.32, 0.32);
    m.frustum("gold", tx + d, tz, 104.2, 105.6, 0.45, 0.45, 0.06, 0.06, false);
  }
  // the north-east corner tower with a copper onion
  const cx = 69;
  const cz = 34;
  m.box("brick", cx, cz, 0, 45, 5.8, 5.8, false);
  m.slits(cx, cz, 5.8, 8, 42, 8, 4.2, 0.7);
  m.box("cream", cx, cz, 45, 46.2, 6.2, 6.2, true);
  m.lathe(
    "copper",
    cx,
    cz,
    [
      [5.2, 46.2],
      [6.4, 47.4],
      [6.6, 49],
      [5.6, 50.8],
      [3.2, 52.4],
      [1.5, 53.6],
      [0.9, 56],
      [0.2, 60],
    ],
    12,
    { smooth: true },
  );
  m.box("gold", cx, cz, 59.8, 61.5, 0.2, 0.2);
}

function rosenbad(m: M): void {
  const HU = 33;
  const HV = 28;
  const R = 6;
  m.box("grey", 0, 0, 0, 5.6, HU + 0.3, HV + 0.3);
  m.box("cream", 0, 0, 5.6, 23, HU, HV);
  m.ring("cream", 0, 0, 5.4, 6.2, HU + 0.35, HV + 0.35);
  m.box("cream", 0, 0, 23, 24.4, HU + 0.4, HV + 0.4, true);
  m.frustum("copper", 0, 0, 24.4, 28.6, HU, HV, HU - 3.5, HV - 3.5, false);
  m.frustum("copper", 0, 0, 28.6, 31.5, HU - 3.5, HV - 3.5, HU - 7, HV - 7);
  const r = rect(0, 0, HU, HV);
  const wide = { y0: 0.9, y1: 4.7, w: 3.2, pitch: 5.4, margin: 8, arch: true, trim: "grey" as const };
  const upper = [6.9, 10.7, 14.5, 18.3].map((y) => ({ y0: y, y1: y + 3, w: 1.6, pitch: 3, margin: 8 }));
  for (const w of [r.front, r.back, r.right, r.left]) {
    m.windows(w, wide);
    for (const row of upper) m.windows(w, row);
  }
  // dormers in the mansard
  for (const [w, along] of [
    [r.front, 1],
    [r.back, 1],
    [r.right, 0],
    [r.left, 0],
  ] as [Wall, number][]) {
    const len = wallLen(w);
    const cnt = Math.floor((len - 16) / 8.5);
    for (let i = 0; i < cnt; i++) {
      const t = 8 + ((i + 0.5) * (len - 16)) / cnt;
      const dx = (w.x1 - w.x0) / len;
      const dz = (w.z1 - w.z0) / len;
      const px = w.x0 + dx * t - w.nx * 1.7;
      const pz = w.z0 + dz * t - w.nz * 1.7;
      m.box("copper", px, pz, 25, 28, along ? 1.0 : 0.9, along ? 0.9 : 1.0, false);
      m.frustum("copper", px, pz, 28, 29.1, along ? 1.2 : 1.1, along ? 1.1 : 1.2, 0, 0, false);
      const fx = px + w.nx * 0.9;
      const fz = pz + w.nz * 0.9;
      m.windows(
        { ...w, x0: fx + dx * -0.7, z0: fz + dz * -0.7, x1: fx + dx * 0.7, z1: fz + dz * 0.7 },
        { y0: 25.4, y1: 27.6, w: 0.9, count: 1, margin: 0.2 },
      );
    }
  }
  // round corner bays with copper domes, centred on the body's corners
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const cx = sx * HU;
      const cz = sz * HV;
      m.lathe(
        "cream",
        cx,
        cz,
        [
          [R, 0],
          [R, 24.4],
          [R + 0.45, 24.4],
          [R + 0.45, 25.4],
        ],
        16,
      );
      m.lathe(
        "copper",
        cx,
        cz,
        [
          [R - 0.1, 25.4],
          [R + 0.2, 26.6],
          [R - 0.7, 29.2],
          [R - 2.7, 31.6],
          [R - 5, 33.4],
          [0.3, 35.2],
        ],
        16,
        { smooth: true },
      );
      m.box("copper", cx, cz, 35, 36.6, 0.18, 0.18);
      for (let k = 0; k < 4; k++) {
        const th = Math.atan2(sz, sx) + (k - 1.5) * 0.45;
        for (const y of [6.9, 10.7, 14.5, 18.3]) m.windowAtAngle(cx, cz, R, th, { y0: y, y1: y + 3, w: 1.1 });
      }
    }
  }
}

function riksdagshuset(m: M, P: number, A: number): void {
  // east building (monumental columned east face at -u) and west building with the semicircle (+u), either side of the
  // passage (Riksgatan along v at u = 0), joined by a walkway block on an arch
  const ex0 = -52;
  const ex1 = -P;
  const ecx = (ex0 + ex1) / 2;
  const ehu = (ex1 - ex0) / 2;
  const EV = 50;
  m.box("grey", ecx, 0, 0, 25, ehu, EV);
  m.ring("cream", ecx, 0, 0, 1.4, ehu + 0.2, EV + 0.2);
  m.box("cream", ecx, 0, 25, 26.2, ehu + 0.4, EV + 0.4, true);
  m.frustum("copper", ecx, 0, 26.2, 31, ehu + 0.2, EV + 0.2, ehu - 6, EV - 8);
  const er = rect(ecx, 0, ehu, EV);
  for (const y of [4, 13.5]) {
    m.windows(er.front, { y0: y, y1: y + 7.8, w: 2.0, pitch: 4.2, margin: 3, arch: true, trim: "cream" });
    m.windows(er.back, { y0: y, y1: y + 7.8, w: 2.0, pitch: 4.2, margin: 3, arch: true, trim: "cream" });
    m.windows(er.right, { y0: y, y1: y + 7.8, w: 2.0, pitch: 4.2, margin: 3, arch: true, trim: "cream" });
  }
  // columned east face: tall windows behind a row of columns and an entablature
  const east: Wall = { x0: ex0, z0: -EV + 1, x1: ex0, z1: EV - 1, nx: -1, nz: 0 };
  const cn = 16;
  const cstep = (2 * EV - 2) / cn;
  m.windows(east, { y0: 3, y1: 14, w: 2.6, count: cn, margin: 0, arch: true });
  m.windows(east, { y0: 17.5, y1: 23, w: 1.6, count: cn, margin: 0 });
  for (let i = 0; i <= cn; i++) {
    const z = -EV + 1 + i * cstep;
    m.lathe(
      "cream",
      ex0 - 1.4,
      z,
      [
        [0.9, 0],
        [0.8, 14.4],
        [1.1, 14.4],
        [1.1, 15.2],
      ],
      8,
    );
  }
  m.box("cream", ex0 - 1.1, 0, 15.2, 17.4, 1.9, EV);
  m.box("cream", ex0 - 1.1, 0, 17.4, 18.2, 1.9, EV);
  // the central dome of the east building
  const dx = ecx;
  m.lathe(
    "cream",
    dx,
    0,
    [
      [8.6, 31],
      [8.6, 38],
      [9.1, 38],
      [9.1, 38.8],
    ],
    16,
  );
  m.lathe(
    "copper",
    dx,
    0,
    [
      [8.9, 38.8],
      [8.6, 40.6],
      [7.1, 43.6],
      [4.6, 46.4],
      [2.2, 48.2],
      [1.5, 49],
    ],
    16,
    { smooth: true },
  );
  m.lathe(
    "copper",
    dx,
    0,
    [
      [1.4, 49],
      [1.2, 52.5],
      [1.5, 52.8],
      [1.5, 53.6],
      [0.4, 55.6],
    ],
    8,
    { smooth: true },
  );
  for (let i = 0; i < 8; i++) {
    const th = (i / 8) * TAU;
    m.windowAtAngle(dx, 0, 8.65, th, { y0: 32.4, y1: 37, w: 1.7, arch: true });
  }
  // west building: rectangular body and the semicircular west end (+u)
  const wcu = 27;
  const wr = 25;
  const wx0 = P;
  const wcx = (wx0 + wcu) / 2;
  const whu = (wcu - wx0) / 2;
  m.box("grey", wcx, 0, 0, 24, whu, wr, false);
  m.ring("cream", wcx, 0, 0, 1.4, whu + 0.2, wr + 0.2);
  m.box("cream", wcx, 0, 24, 25.2, whu + 0.2, wr + 0.2, true);
  m.gable("copper", "grey", wcx, 0, 25.2, whu, wr, 5, false);
  m.lathe(
    "grey",
    wcu,
    0,
    [
      [wr, 0],
      [wr, 24],
      [wr + 0.6, 24],
      [wr + 0.6, 25.2],
    ],
    16,
    { a0: -Math.PI / 2, a1: Math.PI / 2 },
  );
  m.lathe(
    "copper",
    wcu,
    0,
    [
      [wr + 0.6, 25.2],
      [0.01, 30.2],
    ],
    16,
    { a0: -Math.PI / 2, a1: Math.PI / 2 },
  );
  const wrr = rect(wcx, 0, whu, wr);
  for (const y of [4, 13.5]) {
    m.windows(wrr.front, { y0: y, y1: y + 7.4, w: 2.0, pitch: 4.2, margin: 3, arch: true, trim: "cream" });
    m.windows(wrr.back, { y0: y, y1: y + 7.4, w: 2.0, pitch: 4.2, margin: 3, arch: true, trim: "cream" });
  }
  for (let i = 0; i < 11; i++) {
    const th = -Math.PI / 2 + ((i + 0.5) / 11) * Math.PI;
    for (const y of [4, 13.5])
      m.windowAtAngle(wcu, 0, wr, th, { y0: y, y1: y + 7.4, w: 2.0, arch: true, trim: "cream" });
  }
  for (let i = 0; i <= 9; i++) {
    const th = -1.4 + (i / 9) * 2.8;
    m.lathe(
      "cream",
      wcu + (wr + 1.1) * Math.cos(th),
      (wr + 1.1) * Math.sin(th),
      [
        [0.7, 0],
        [0.62, 13.2],
        [0.85, 13.2],
        [0.85, 14],
      ],
      8,
    );
  }
  m.ring("cream", wcx, 0, 14, 15, whu, wr);
  // the arch over Riksgatan: a walkway block on a clear height of 9 m
  m.box("grey", 0, 0, A, A + 9, P + 0.6, 7, true, true);
  m.box("cream", 0, 0, A + 9, A + 9.8, P + 0.9, 7.3, true);
  m.windows(
    { x0: -P, z0: -7, x1: P, z1: -7, nx: 0, nz: -1 },
    { y0: A + 2, y1: A + 7, w: Math.max(1.2, P * 0.7), count: 1, margin: 0.4, arch: true },
  );
  m.windows(
    { x0: P, z0: 7, x1: -P, z1: 7, nx: 0, nz: 1 },
    { y0: A + 2, y1: A + 7, w: Math.max(1.2, P * 0.7), count: 1, margin: 0.4, arch: true },
  );
}

function slottet(m: M): void {
  const H = 28;
  // wings round the square courtyard
  m.box("sand", 0, -46, 0, H, 60, 9);
  m.box("sand", 0, 46, 0, H, 60, 9);
  m.box("sand", -51, 0, 0, H, 9, 37);
  m.box("sand", 51, 0, 0, H, 9, 37);
  m.ring("cream", 0, 0, 7.4, 8.4, 60.3, 55.3);
  m.ring("cream", 0, 0, 0, 1.0, 60.3, 55.3);
  m.ring("cream", 0, 0, H - 1.4, H + 0.6, 60.4, 55.4);
  m.frustum("tin", 0, -46, H + 0.6, H + 3.4, 58.5, 7.5, 54, 3);
  m.frustum("tin", 0, 46, H + 0.6, H + 3.4, 58.5, 7.5, 54, 3);
  m.frustum("tin", -51, 0, H + 0.6, H + 3.4, 7.5, 35.5, 3, 31);
  m.frustum("tin", 51, 0, H + 0.6, H + 3.4, 7.5, 35.5, 3, 31);
  // central pavilions (risalits)
  for (const [px, pz, hu, hv] of [
    [0, -57, 20, 2],
    [0, 57, 20, 2],
    [62, 0, 2, 20],
  ] as const) {
    m.box("sand", px, pz, 0, H + 2, hu, hv);
    m.box("cream", px, pz, H + 2, H + 3.3, hu + 0.6, hv + 0.6, true);
  }
  // quay wings (east, -u) and the terraced garden between them
  for (const sz of [-1, 1]) {
    m.box("sand", -72.5, sz * 46.5, 0, 26, 12.5, 8.5);
    m.ring("cream", -72.5, sz * 46.5, 24.6, 26.4, 12.7, 8.7);
    m.frustum("tin", -72.5, sz * 46.5, 26.4, 29, 12.9, 8.9, 8, 4.5);
  }
  m.box("cream", -72.5, 0, 0, 3, 12.5, 38);
  m.ring("cream", -72.5, 0, 3, 4.2, 12.4, 37.9);
  // the curved wings of the outer courtyard (west, +u)
  for (const side of [-1, 1] as const) {
    const pts = slottetArcPoints(side);
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const mx = (a[0] + b[0]) / 2;
      const mz = (a[1] + b[1]) / 2;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const hd = Math.atan2(b[0] - a[0], b[1] - a[1]);
      m.boxRot("sand", mx, mz, 0, 12, 2.2, len / 2 + 0.05, hd, false);
      m.boxRot("tin", mx, mz, 12, 12.5, 2.7, len / 2 + 0.2, hd, true);
      const ox = mx - SLOTTET_ARC.cu;
      const oz = mz;
      const ol = Math.hypot(ox, oz) || 1;
      for (const k of [1, -1]) {
        const nx = (ox / ol) * k;
        const nz = (oz / ol) * k;
        const o2 = 2.2;
        const w: Wall = { x0: a[0] + nx * o2, z0: a[1] + nz * o2, x1: b[0] + nx * o2, z1: b[1] + nz * o2, nx, nz };
        m.windows(w, { y0: 3, y1: 8, w: 1.2, count: 2, margin: 0.8, arch: true });
      }
    }
  }
  // façades: rusticated ground floor, tall piano nobile with pediments, upper floor
  const rows: Row[] = [
    { y0: 1.4, y1: 5.8, w: 1.6, pitch: 4.4, margin: 3, arch: true },
    { y0: 9.6, y1: 19, w: 2.0, pitch: 4.4, margin: 3, ped: true, trim: "cream" },
    { y0: 20.8, y1: 26, w: 1.7, pitch: 4.4, margin: 3 },
  ];
  const nw: Wall = { x0: -60, z0: -55, x1: 60, z1: -55, nx: 0, nz: -1 };
  const sw: Wall = { x0: 60, z0: 55, x1: -60, z1: 55, nx: 0, nz: 1 };
  const ww: Wall = { x0: 60, z0: -37, x1: 60, z1: 37, nx: 1, nz: 0 };
  const ew: Wall = { x0: -60, z0: 37, x1: -60, z1: -37, nx: -1, nz: 0 };
  const outer = (skipMid: (t: number) => boolean): Row[] => rows.map((r) => ({ ...r, skip: skipMid }));
  const mid120 = (t: number): boolean => t > 38 && t < 82;
  for (const r of outer(mid120)) {
    m.windows(nw, r);
    m.windows(sw, r);
  }
  for (const r of outer((t) => t > 17 && t < 57)) {
    m.windows(ww, { ...r, margin: 1.5 });
    m.windows(ew, { ...r, margin: 1.5 });
  }
  for (const r of rows) {
    m.windows({ x0: -85, z0: -38, x1: -85, z1: -55, nx: -1, nz: 0 }, { ...r, pitch: 4.2, margin: 2.6 });
    m.windows({ x0: -85, z0: 55, x1: -85, z1: 38, nx: -1, nz: 0 }, { ...r, pitch: 4.2, margin: 2.6 });
  }
  // pavilion fronts: four giant pilasters and a window group each
  const pav = [rect(0, -57, 20, 2).front, rect(0, 57, 20, 2).back, rect(62, 0, 2, 20).right];
  for (const w of pav) {
    m.pilasters(w, "cream", 4, 3, 1.6, 0.5, 0, H + 1.6, "cream");
    m.windows(w, { y0: 9.6, y1: 19, w: 2.2, count: 4, margin: 3, ped: true, trim: "cream" });
    m.windows(w, { y0: 1.4, y1: 5.8, w: 1.8, count: 4, margin: 3, arch: true });
    m.windows(w, { y0: 20.8, y1: 26, w: 1.8, count: 4, margin: 3 });
  }
  // Lejonbacken: two ramps up to a landing on the north front
  for (const sx of [-1, 1]) {
    const c = sx * 36;
    m.wedge("cream", c - 10, c + 10, -65, -59, 4);
    m.box("cream", c, -57, 0, 4, 10, 2);
    m.box("cream", c, -62, 4, 5.4, 10, 0.4, true);
    m.box("cream", c + sx * 8.5, -64.4, 0, 3.4, 0.8, 0.8);
    m.box("cream", c - sx * 8.5, -64.4, 0, 3.4, 0.8, 0.8);
  }
}

function storkyrkan(m: M): void {
  // nave and aisles (u -30..14), ochre render, pilasters, a tall parapet over a steep roof; the tower at the west end (+u)
  const bx = -8;
  const hu = 22;
  const hv = 17;
  m.box("sand", bx, 0, 0, 20, hu, hv, false);
  m.ring("cream", bx, 0, 0, 1.2, hu + 0.1, hv + 0.1);
  m.ring("cream", bx, 0, 19.8, 21.2, hu + 0.2, hv + 0.2);
  m.ring("sand", bx, 0, 21.2, 23.6, hu + 0.1, hv + 0.1);
  m.ring("cream", bx, 0, 23.6, 24.4, hu + 0.25, hv + 0.25);
  m.gable("tin", "sand", bx, 0, 21.2, hu - 0.4, hv - 0.4, 9, false);
  const r = rect(bx, 0, hu, hv);
  for (const w of [r.front, r.back]) {
    m.windows(w, { y0: 5, y1: 16, w: 2.2, count: 8, margin: 3, arch: true, trim: "cream" });
    m.pilasters(w, "cream", 8, 3, 1.5, 0.5, 0, 21.2, "cream");
  }
  m.windows(r.left, { y0: 5, y1: 16, w: 2.4, count: 3, margin: 4.5, arch: true, trim: "cream" });
  // tower
  const tx = 22;
  m.box("sand", tx, 0, 0, 40, 8, 8, false);
  m.ring("cream", tx, 0, 0, 1.2, 8.2, 8.2);
  m.pilasters({ x0: 14, z0: -8, x1: 30, z1: -8, nx: 0, nz: -1 }, "cream", 1, 0.2, 1.2, 0.4, 0, 40);
  m.slits(tx, 0, 8, 6, 36, 10, 5, 0.9);
  m.box("cream", tx, 0, 40, 41.4, 8.3, 8.3, true);
  m.box("sand", tx, 0, 41.4, 48, 7.2, 7.2, false);
  const bel = rect(tx, 0, 7.2, 7.2);
  for (const w of [bel.front, bel.back, bel.right, bel.left])
    m.windows(w, { y0: 42.8, y1: 47.2, w: 3.2, count: 1, margin: 2, arch: true, trim: "cream" });
  m.box("cream", tx, 0, 48, 49.2, 8, 8, true);
  m.lathe(
    "copper",
    tx,
    0,
    [
      [6.6, 49.2],
      [6, 49.8],
      [5.2, 50.8],
      [5, 52.6],
      [5.7, 54.2],
      [5.9, 55.4],
      [4.6, 56.6],
      [3.4, 57.2],
      [2.2, 58.2],
      [2.3, 60],
      [2.7, 61.2],
      [1.6, 62.2],
      [0.8, 64.2],
      [0.45, 66],
    ],
    14,
    { smooth: true },
  );
  m.box("copper", tx, 0, 65.8, 68.2, 0.15, 0.15);
  m.box("copper", tx, 0, 67, 67.4, 0.6, 0.15);
  for (const sx of [-1, 1])
    for (const sz of [-1, 1])
      m.lathe(
        "copper",
        tx + sx * 6.4,
        sz * 6.4,
        [
          [1.1, 49.2],
          [1.0, 51.5],
          [0.8, 52.6],
          [0.1, 55],
        ],
        8,
        { smooth: true },
      );
}

function riddarhuset(m: M): void {
  const HU = 29;
  const HV = 9.5;
  m.box("red", 0, 0, 0, 20, HU, HV, false);
  m.ring("grey", 0, 0, 0, 1.6, HU + 0.2, HV + 0.2);
  m.ring("cream", 0, 0, 19, 20.6, HU + 0.4, HV + 0.4);
  const r = rect(0, 0, HU, HV);
  for (const w of [r.front, r.back]) {
    m.pilasters(w, "cream", 8, 3.5, 1.4, 0.45, 1.6, 18.4, "cream");
    m.windows(w, { y0: 3, y1: 8.5, w: 1.7, count: 8, margin: 3.5, trim: "cream" });
    m.windows(w, { y0: 10.4, y1: 16.8, w: 1.7, count: 8, margin: 3.5, trim: "cream", ped: true });
  }
  for (const w of [r.left, r.right]) {
    m.windows(w, { y0: 3, y1: 8.5, w: 1.7, count: 3, margin: 2, trim: "cream" });
    m.windows(w, { y0: 10.4, y1: 16.8, w: 1.7, count: 3, margin: 2, trim: "cream" });
  }
  // the säteritak: a lower hip, a short vertical break with small windows, an upper hip
  m.frustum("tin", 0, 0, 20.6, 25.5, HU + 0.4, HV + 0.4, HU - 4.5, HV - 3.2, false);
  m.box("tin", 0, 0, 25.5, 28.6, HU - 4.5, HV - 3.2, false);
  const clr = rect(0, 0, HU - 4.5, HV - 3.2);
  for (const w of [clr.front, clr.back]) m.windows(w, { y0: 26.2, y1: 28, w: 1.2, pitch: 3.4, margin: 2 });
  m.frustum("tin", 0, 0, 28.6, 29.2, HU - 4.2, HV - 2.9, HU - 4.5, HV - 3.2, false);
  m.frustum("tin", 0, 0, 29.2, 35, HU - 4.5, HV - 3.2, HU - 4.5 - (HV - 3.2), 0, false);
  m.box("tin", 0, 0, 34.8, 37.5, 0.12, 0.12);
}

function riddarholmskyrkan(m: M, lattice: number): void {
  // Gothic brick church: tall dark roof, buttresses; the tower at the west end (+u) with the openwork iron spire
  m.box("brick", -6, 0, 0, 16, 27, 11.5, false);
  m.ring("cream", -6, 0, 15.2, 16.2, 27.2, 11.7);
  m.gable("tin", "brick", -6, 0, 16.2, 27, 11.7, 11, false);
  const bs = 6;
  const r = rect(-6, 0, 27, 11.5);
  for (const w of [r.front, r.back]) {
    m.windows(w, { y0: 4, y1: 12.5, w: 1.9, count: 8, margin: 3, arch: true });
    for (let i = 0; i <= 8; i++) {
      const t = 3 + i * bs;
      const px = w.x0 + ((w.x1 - w.x0) / 54) * t;
      m.box("brick", px, w.z0 + w.nz * 0.5, 0, 14, 0.55, 0.55, true);
      m.frustum("brick", px, w.z0 + w.nz * 0.5, 14, 15.4, 0.55, 0.55, 0.25, 0.25, true);
    }
  }
  m.windows(r.left, { y0: 4, y1: 12.5, w: 1.9, count: 3, margin: 2.5, arch: true });
  const tx = 27;
  m.box("brick", tx, 0, 0, 34, 6, 6, false);
  m.slits(tx, 0, 6, 5, 32, 7, 4.5, 0.7);
  m.box("cream", tx, 0, 34, 35.2, 6.4, 6.4, true);
  m.box("brick", tx, 0, 35.2, 40, 5.2, 5.2, false);
  const bel = rect(tx, 0, 5.2, 5.2);
  for (const w of [bel.front, bel.back, bel.right, bel.left])
    m.windows(w, { y0: 36.3, y1: 39.2, w: 2.0, count: 1, margin: 1.6, arch: true });
  m.box("cream", tx, 0, 40, 41, 5.6, 5.6, true);
  m.frustum("tin", tx, 0, 41, 42.4, 5.6, 5.6, 4.6, 4.6);
  // lattice cone from y = 42.4 to the tip at 90
  const y0 = 42.4;
  const y1 = 90;
  const levels = lattice;
  const sides = 8;
  const radius = (y: number): number => 4.8 * Math.pow(1 - (y - y0) / (y1 - y0), 1.25) + 0.25;
  const ring = (j: number, k: number): V3 => {
    const y = y0 + ((y1 - y0) * j) / levels;
    const rr = radius(y);
    const th = (k / sides) * TAU + Math.PI / sides;
    return [tx + rr * Math.cos(th), y, rr * Math.sin(th)];
  };
  const soup = m.s.tin;
  for (let j = 0; j <= levels; j++) {
    for (let k = 0; k < sides; k++) {
      if (j > 0 && j < levels + 0) soup.tube(ring(j, k), ring(j, (k + 1) % sides), 0.22, 0.22, 3, W, false, false);
      if (j < levels) {
        soup.tube(ring(j, k), ring(j + 1, k), 0.32, 0.28, 3, W, false, false);
        if (j < levels - 1) {
          soup.tube(ring(j, k), ring(j + 1, (k + 1) % sides), 0.15, 0.15, 3, W, false, false);
          soup.tube(ring(j, (k + 1) % sides), ring(j + 1, k), 0.15, 0.15, 3, W, false, false);
        }
      }
    }
  }
  soup.tube([tx, y0, 0], [tx, y1 + 4, 0], 0.4, 0.12, 4, W, false, true);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) m.pinnacle(tx + sx * 5.1, sz * 5.1, 41, 3.2, 0.5, "brick", "tin");
  // a dark ring and finial
  m.box("tin", tx, 0, 90, 93.6, 0.12, 0.12);
}

function tyskaKyrkan(m: M): void {
  // brown-red brick church: nave, transept with a stepped gable, tower with a tall neo-Gothic copper spire
  m.box("brick", -3, 0, 0, 15, 17, 10, false);
  m.gable("tin", "brick", -3, 0, 15, 17.2, 10.2, 9, false);
  m.box("brick", -1, 0, 0, 15, 5, 14.4, false);
  m.gable("tin", "brick", -1, 0, 15, 5.2, 14.6, 8, true);
  for (const sz of [-1, 1]) {
    for (let i = 0; i < 5; i++) {
      m.box("brick", -1, sz * 14.7, 15 + i * 2, 17 + i * 2, 4.6 - i * 0.9, 0.3, true);
      m.box("cream", -1, sz * 14.7, 16.8 + i * 2, 17.1 + i * 2, 4.7 - i * 0.9, 0.35, true);
    }
    m.pinnacle(-1, sz * 14.7, 25, 1.4, 0.4, "brick", "copper");
  }
  const r = rect(-3, 0, 17, 10);
  m.windows(r.front, { y0: 4.5, y1: 12.2, w: 2, count: 6, margin: 2.5, arch: true, trim: "cream" });
  m.windows(r.back, { y0: 4.5, y1: 12.2, w: 2, count: 6, margin: 2.5, arch: true, trim: "cream" });
  const tr = rect(-1, 0, 5, 14.4);
  m.windows(tr.front, { y0: 5, y1: 14, w: 2.4, count: 1, margin: 1.4, arch: true, trim: "cream" });
  m.windows(tr.front, { y0: 18, y1: 23, w: 1.4, count: 3, margin: 1.2, arch: true });
  m.windows(tr.back, { y0: 5, y1: 14, w: 2.4, count: 1, margin: 1.4, arch: true, trim: "cream" });
  const tx = 17;
  m.box("brick", tx, 0, 0, 50, 5, 5, false);
  m.slits(tx, 0, 5, 6, 46, 8, 4.4, 0.6);
  m.box("cream", tx, 0, 50, 51.2, 5.3, 5.3, true);
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) m.pinnacle(tx + sx * 3.9, sz * 3.9, 51.2, 5, 0.8, "brick", "copper");
  m.lathe(
    "copper",
    tx,
    0,
    [
      [4.4, 51.2],
      [4.1, 56],
      [3.7, 57],
      [3.3, 62],
      [2.7, 66],
      [2.0, 78],
      [1.1, 90],
      [0.4, 96],
    ],
    8,
    { flat: true, rot: Math.PI / 8 },
  );
  m.box("copper", tx, 0, 95.8, 98.2, 0.12, 0.12);
}

function centralstationen(m: M): void {
  // author frame: a along the facade (x), b across (z), the front at -b; the front block, then the train hall behind it
  const FB = -47; // b of the front block's centre
  m.box("sand", 0, FB, 0, 18, 100, 18, false);
  m.ring("cream", 0, FB, 0, 1.2, 100.2, 18.2);
  m.ring("cream", 0, FB, 6.2, 6.9, 100.2, 18.2);
  m.ring("cream", 0, FB, 17, 18.6, 100.5, 18.5);
  m.gable("tin", "sand", 0, FB, 18.6, 99.6, 17.8, 3.4, false);
  // central pavilion with the main hall's three tall arched windows and a pediment
  m.box("sand", 0, FB - 4, 0, 24, 26, 21, false);
  m.ring("cream", 0, FB - 4, 0, 1.2, 26.2, 21.2);
  m.ring("cream", 0, FB - 4, 23, 24.8, 26.5, 21.5);
  m.gable("tin", "sand", 0, FB - 4, 24.8, 26, 21, 7, true);
  const cf = rect(0, FB - 4, 26, 21).front;
  m.windows(cf, { y0: 5.5, y1: 20, w: 6.2, count: 3, margin: 3, arch: true, trim: "cream" });
  m.pilasters(cf, "cream", 3, 3, 1.5, 0.5, 0, 23, "cream");
  // end pavilions with dark mansard roofs
  for (const s of [-1, 1]) {
    const cx = s * 90;
    m.box("sand", cx, FB - 2, 0, 21, 10.2, 20, false);
    m.ring("cream", cx, FB - 2, 0, 1.2, 10.4, 20.2);
    m.ring("cream", cx, FB - 2, 20, 21.6, 10.6, 20.4);
    m.frustum("tin", cx, FB - 2, 21.6, 26, 10.4, 20.2, 7.5, 17, false);
    m.frustum("tin", cx, FB - 2, 26, 27.6, 7.5, 17, 5.5, 15);
    const e = rect(cx, FB - 2, 10.2, 20);
    for (const y of [2, 7.6, 13.4]) {
      m.windows(e.front, { y0: y, y1: y + (y < 5 ? 4 : 4.6), w: 2, count: 3, margin: 1.8, arch: y < 5 });
      m.windows(e.back, { y0: y, y1: y + (y < 5 ? 4 : 4.6), w: 2, count: 3, margin: 1.8, arch: y < 5 });
    }
  }
  const rows: Row[] = [
    { y0: 1.5, y1: 5.4, w: 1.9, pitch: 5, margin: 2.5, arch: true },
    { y0: 7.6, y1: 12.6, w: 1.9, pitch: 5, margin: 2.5, trim: "cream" },
    { y0: 13.8, y1: 17, w: 1.7, pitch: 5, margin: 2.5 },
  ];
  const f: Wall = { x0: -100, z0: FB - 18, x1: 100, z1: FB - 18, nx: 0, nz: -1 };
  const b: Wall = { x0: 100, z0: FB + 18, x1: -100, z1: FB + 18, nx: 0, nz: 1 };
  for (const r of rows) {
    // along f: t = a + 100; along b: t = 100 - a
    m.windows(f, { ...r, skip: (t) => (t > 73 && t < 127) || t < 21 || t > 179 });
    m.windows(b, { ...r, skip: (t) => t < 21 || t > 179 });
  }
  m.windows(rect(0, FB, 100, 18).left, { y0: 1.5, y1: 5.4, w: 1.9, count: 2, margin: 5, arch: true });
  // the train hall behind: three iron-and-glass vaults (low gables) over a long grey base
  m.box("grey", 0, 21.5, 0, 12, 75, 50.5, false);
  m.ring("cream", 0, 21.5, 11, 12.6, 75.2, 50.7);
  for (const a of [-50, 0, 50]) m.gable("tin", "grey", a, 21.5, 12.6, 24.8, 50.3, 7, true);
  const hall = rect(0, 21.5, 75, 50.5);
  m.windows(hall.back, { y0: 3, y1: 10, w: 3, count: 12, margin: 5, arch: true });
  m.windows(hall.right, { y0: 3, y1: 10, w: 3, count: 10, margin: 5, arch: true });
  m.windows(hall.left, { y0: 3, y1: 10, w: 3, count: 10, margin: 5, arch: true });
}

function klaraKyrka(m: M): void {
  // red brick cross church: nave along v, transept, a polygonal apse (+v); the tower at the front (-v) end
  m.box("brick", 0, 0, 0, 17, 9, 22, false);
  m.ring("cream", 0, 0, 16.2, 17, 9.2, 22.2);
  m.gable("copper", "brick", 0, 0, 17, 9.2, 22.2, 7.5, true);
  m.box("brick", 0, 1, 0, 17, 15, 5, false);
  m.ring("cream", 0, 1, 16.2, 17, 15.2, 5.2);
  m.gable("copper", "brick", 0, 1, 17, 15.2, 5.2, 6.5, false);
  m.lathe(
    "brick",
    0,
    22,
    [
      [8.5, 0],
      [8.5, 13],
    ],
    6,
    { a0: 0, a1: Math.PI, flat: true },
  );
  m.lathe(
    "copper",
    0,
    22,
    [
      [8.8, 13],
      [0.01, 19.5],
    ],
    6,
    { a0: 0, a1: Math.PI, flat: true },
  );
  const nave = rect(0, 0, 9, 22);
  for (const w of [nave.right, nave.left])
    m.windows(w, { y0: 4, y1: 13.4, w: 2.4, count: 4, margin: 3, arch: true, trim: "cream" });
  m.windows(rect(0, 1, 15, 5).right, { y0: 4, y1: 13.4, w: 2.4, count: 1, margin: 3.5, arch: true });
  m.windows(rect(0, 1, 15, 5).left, { y0: 4, y1: 13.4, w: 2.4, count: 1, margin: 3.5, arch: true });
  // tower and the very tall copper spire
  const tz = -27;
  m.box("brick", 0, tz, 0, 48, 6.6, 6, false);
  m.windows(rect(0, tz, 6.6, 6).front, { y0: 3, y1: 11, w: 3, count: 1, margin: 1.8, arch: true, trim: "cream" });
  m.slits(0, tz, 6, 14, 46, 8, 5, 0.8);
  m.box("cream", 0, tz, 48, 49.2, 7, 6.4, true);
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) m.pinnacle(sx * 5.6, tz + sz * 5.1, 49.2, 4.5, 0.8, "brick", "copper");
  m.lathe(
    "copper",
    0,
    tz,
    [
      [5.6, 49.2],
      [5.0, 55],
      [4.8, 57],
    ],
    8,
    { flat: true, rot: Math.PI / 8 },
  );
  m.lathe(
    "copper",
    0,
    tz,
    [
      [4.8, 57],
      [4.4, 70],
      [3.4, 84],
      [2.4, 96],
      [1.3, 106],
      [0.55, 114],
      [0.15, 117],
    ],
    8,
    { flat: true, rot: Math.PI / 8 },
  );
  m.box("copper", 0, tz, 116.6, 119, 0.12, 0.12);
}

/** Builds the model of a kind (nominal coordinates). */
export function buildModel(kind: LandmarkKind, opt: ModelOptions): ModelSoups {
  const m = new M(opt);
  switch (kind) {
    case "stadshuset":
      stadshuset(m);
      break;
    case "rosenbad":
      rosenbad(m);
      break;
    case "riksdagshuset":
      riksdagshuset(m, opt.passage, opt.archY);
      break;
    case "slottet":
      slottet(m);
      break;
    case "storkyrkan":
      storkyrkan(m);
      break;
    case "riddarhuset":
      riddarhuset(m);
      break;
    case "riddarholmskyrkan":
      riddarholmskyrkan(m, opt.detail ? 8 : 6);
      break;
    case "tyskaKyrkan":
      tyskaKyrkan(m);
      break;
    case "centralstationen":
      centralstationen(m);
      break;
    case "klaraKyrka":
      klaraKyrka(m);
      break;
    case "palaceOfWestminster":
      palaceOfWestminster(m);
      break;
    case "towerBridge":
      towerBridge(m);
      break;
    case "londonEye":
      londonEye(m);
      break;
    case "nelsonsColumn":
      nelsonsColumn(m);
      break;
    case "westminsterAbbey":
      westminsterAbbey(m);
      break;
    case "stPauls":
      stPauls(m);
      break;
    case "monument":
      monument(m);
      break;
    case "countyHall":
      countyHall(m);
      break;
    case "nationalGallery":
      nationalGallery(m);
      break;
    case "tateModern":
      tateModern(m);
      break;
    case "shard":
      shard(m);
      break;
    case "gherkin":
      gherkin(m);
      break;
    case "somersetHouse":
      somersetHouse(m);
      break;
    case "cleopatrasNeedle":
      cleopatrasNeedle(m);
      break;
    case "hmsBelfast":
      hmsBelfast(m);
      break;
    case "towerOfLondon":
      towerOfLondon(m);
      break;
    case "horseGuards":
      horseGuards(m);
      break;
    case "admiraltyArch":
      admiraltyArch(m);
      break;
    case "brickViaduct":
      brickViaduct(m);
      break;
    case "millenniumBridge":
      millenniumBridge(m);
      break;
    case "cenotaph":
      cenotaph(m);
      break;
    case "walkieTalkie":
      walkieTalkie(m);
      break;
    case "cheesegrater":
      cheesegrater(m);
      break;
    case "btTower":
      btTower(m);
      break;
    default:
      if (isNewYorkKind(kind)) buildNewYorkModel(kind, m, opt.passage, opt.archY);
  }
  return m.s;
}

/** Model options for a spec (the passage in nominal metres). */
export function modelOptions(spec: LandmarkSpec, detail: boolean, deckRise = 0): ModelOptions {
  const f = modelFrame(spec);
  return {
    detail,
    passage: spec.passage ? Math.max(1.5, spec.passage / f.su) : DEFAULT_PASSAGE,
    archY: 9 + Math.max(0, deckRise) / spec.heightScale,
  };
}

/** Appends `src` into `dst`, scaled to the spec's footprint (see the file header), rotated by the heading and placed at
 *  the base height `y`. Normals follow the non-uniform scale; a swapped frame reverses the winding. */
export function placeLandmark(src: Soup, dst: Soup, spec: LandmarkSpec, y: number): void {
  const f = modelFrame(spec);
  const c = Math.cos(spec.heading);
  const s = Math.sin(spec.heading);
  const sy = spec.heightScale;
  const base = dst.pos.length / 3;
  for (let i = 0; i < src.pos.length; i += 3) {
    const ax = src.pos[i]!;
    const ay = src.pos[i + 1]!;
    const az = src.pos[i + 2]!;
    const u = (f.swap ? az : ax) * f.su;
    const v = (f.swap ? ax : az) * f.sv;
    dst.pos.push(spec.x + u * c + v * s, y + ay * sy, spec.z - u * s + v * c);
    const nax = src.nor[i]!;
    const nay = src.nor[i + 1]!;
    const naz = src.nor[i + 2]!;
    let nu = (f.swap ? naz : nax) / f.su;
    let nv = (f.swap ? nax : naz) / f.sv;
    let ny = nay / sy;
    const l = Math.hypot(nu, ny, nv) || 1;
    nu /= l;
    nv /= l;
    ny /= l;
    dst.nor.push(nu * c + nv * s, ny, -nu * s + nv * c);
  }
  for (let i = 0; i < src.idx.length; i += 3) {
    const a = base + src.idx[i]!;
    const b = base + src.idx[i + 1]!;
    const d = base + src.idx[i + 2]!;
    if (f.swap) dst.idx.push(a, d, b);
    else dst.idx.push(a, b, d);
  }
}

/** Axis-aligned extent of a model in nominal coordinates (for the unit checks). */
export function modelBounds(soups: ModelSoups): {
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
  maxY: number;
  minY: number;
} {
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const k of LANDMARK_MATS) {
    const p = soups[k].pos;
    for (let i = 0; i < p.length; i += 3) {
      minU = Math.min(minU, p[i]!);
      maxU = Math.max(maxU, p[i]!);
      minY = Math.min(minY, p[i + 1]!);
      maxY = Math.max(maxY, p[i + 1]!);
      minV = Math.min(minV, p[i + 2]!);
      maxV = Math.max(maxV, p[i + 2]!);
    }
  }
  return { minU, maxU, minV, maxV, minY, maxY };
}

export { LANDMARK_NOMINAL };
