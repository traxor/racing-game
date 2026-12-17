// Tunnel: the pure maths of a road tunnel (docs/PLAN-v8-snow.md WP3). DOM-free, no Babylon.
//
// A tunnel is a tube along the spline: straight walls from the road to `wallHeight` at road half-width + wall gap, then
// a (half-elliptic) arch up to `height` at the centre. The terrain around it is carved to a trench (Terrain.ts) and the
// tube is covered by a cap mesh made of the uncarved ground (TunnelBuilder.ts). This module holds the cross-section,
// the widths the carve / cap / scenery exclusion agree on, the carve zone weight, and the camera clamp.
import { TUNING } from "../config/tuning";
import type { TunnelSpec } from "../maps/types";
import { lapOffset, rangeSpan } from "./arcRanges";
import { newHit, roadSurfaceHeight } from "./TrackSpline";
import type { RoadHit, TrackSpline } from "./TrackSpline";

/** A TunnelSpec with the TUNING defaults filled in. */
export interface TunnelDims {
  /** Wall offset beyond the road edge, metres. */
  gap: number;
  /** Straight wall height before the arch springs. */
  wallH: number;
  /** Apex height above the road. */
  height: number;
  lampSpacing: number;
  /** Wall collider thickness. */
  thickness: number;
  portal: "rock" | "concrete";
  /** A flat-roofed covered building on level ground (TunnelSpec.build). */
  building: boolean;
  look: "hangar" | "terminal" | "arcade";
}

export function tunnelDims(spec: TunnelSpec): TunnelDims {
  const T = TUNING.track.tunnel;
  const building = spec.build === "building";
  // a building's ceiling is flat (a hand's breadth of rounding at the corners), its walls reach the ceiling
  const height = building
    ? Math.max(spec.height ?? T.height, 4)
    : Math.max(spec.height ?? T.height, T.wallHeight + 0.5);
  return {
    gap: spec.wallGap ?? T.wallGap,
    wallH: building ? height - T.buildingRoundM : T.wallHeight,
    height,
    lampSpacing: spec.lampSpacing ?? T.lampSpacing,
    thickness: T.wallThickness,
    portal: building ? "concrete" : (spec.portal ?? "rock"),
    building,
    look: spec.look ?? "hangar",
  };
}

/** Inner half-width of the tube (wall face to the centre line) for a road half-width. */
export function tunnelHalfWidth(hw: number, d: TunnelDims): number {
  return hw + d.gap;
}

/** Ceiling height above the road at lateral offset `l` (|l| <= W): the wall top, then the half-ellipse arch. */
export function archHeight(l: number, W: number, d: TunnelDims): number {
  const u = Math.min(1, Math.abs(l) / W);
  return d.wallH + (d.height - d.wallH) * Math.sqrt(1 - u * u);
}

/** Half-width of the carved corridor: the wall's back face plus `carveMargin`. Inside it the terrain is the trench. */
export function corridorHalfWidth(hw: number, d: TunnelDims): number {
  return hw + d.gap + d.thickness + TUNING.track.tunnel.carveMargin;
}

/** Half-width of the cap ribbon: the corridor plus two and a half terrain cells (the carve's lateral transition is one
 *  cell, so past it the terrain is the uncarved ground the cap copies, and the cap overlaps it by a cell and a half). */
export function capHalfWidth(hw: number, d: TunnelDims, cell: number): number {
  return corridorHalfWidth(hw, d) + 2.5 * cell;
}

/** A point of the cross-section: lateral (+ right), lift above the road, and the inward unit normal (towards the
 *  tunnel's axis, i.e. the way a car inside looks at the surface). */
export interface ProfilePoint {
  l: number;
  lift: number;
  nl: number;
  nlift: number;
}

/** Foot of the walls below the road surface (hidden under the road ribbon / terrain). */
export const WALL_FOOT = -0.4;

/**
 * The inner surface of the tube from the left wall's foot over the arch to the right wall's foot, `archSegments` per
 * half arch. Walls are one segment each (their top is the arch's springline).
 */
export function tunnelProfile(
  W: number,
  d: TunnelDims,
  archSegments: number,
  wallStops: readonly number[] = [],
): ProfilePoint[] {
  const pts: ProfilePoint[] = [];
  const B = d.height - d.wallH;
  pts.push({ l: -W, lift: WALL_FOOT, nl: 1, nlift: 0 });
  pts.push({ l: -W, lift: 0, nl: 1, nlift: 0 });
  for (const lift of wallStops) pts.push({ l: -W, lift, nl: 1, nlift: 0 });
  const arch = (theta: number, side: number): ProfilePoint => {
    const l = side * W * Math.cos(theta);
    const lift = d.wallH + B * Math.sin(theta);
    // outward gradient of (l/W)^2 + ((lift - wallH)/B)^2 = 1, negated for the inward normal
    let nl = -l / (W * W);
    let nlift = -(lift - d.wallH) / (B * B);
    const n = Math.hypot(nl, nlift) || 1;
    nl /= n;
    nlift /= n;
    return { l, lift, nl, nlift };
  };
  for (let k = 0; k <= archSegments; k++) pts.push(arch((k / archSegments) * (Math.PI / 2), -1));
  for (let k = archSegments - 1; k >= 0; k--) pts.push(arch((k / archSegments) * (Math.PI / 2), 1));
  for (let k = wallStops.length - 1; k >= 0; k--) pts.push({ l: W, lift: wallStops[k]!, nl: -1, nlift: 0 });
  pts.push({ l: W, lift: 0, nl: -1, nlift: 0 });
  pts.push({ l: W, lift: WALL_FOOT, nl: -1, nlift: 0 });
  return pts;
}

const smooth = (t: number): number => {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
};

/**
 * How much of the carve applies at lap distance `s`: 1 inside a tunnel's range, easing to 0 over
 * TUNING.track.tunnel.cuttingLength metres outside each portal (the mountain eases back to the ordinary terrain, so the
 * approach is a cutting). `index` = the tunnel it belongs to (the one with the largest weight).
 */
export function tunnelZone(tunnels: readonly TunnelSpec[], s: number, length: number): { w: number; index: number } {
  const cut = Math.max(1, TUNING.track.tunnel.cuttingLength);
  let w = 0;
  let index = -1;
  for (let k = 0; k < tunnels.length; k++) {
    const t = tunnels[k]!;
    const span = rangeSpan(t, length);
    const o = lapOffset(s, t.from, length);
    const dist = o <= span ? 0 : Math.min(o - span, length - o);
    const v = 1 - smooth(dist / cut);
    if (v > w) {
      w = v;
      index = k;
    }
  }
  return { w, index };
}

/** Frame indices (unwrapped) of the ceiling lamp fixtures of tunnel `t`: one every `lampSpacing` metres, the first half a
 *  spacing in from the start (TunnelBuilder places the fixtures here; the tunnel light map bakes a pool under each). */
export function tunnelLampFrames(spline: TrackSpline, t: TunnelSpec, d: TunnelDims): number[] {
  const { i0, i1 } = tunnelFrameRange(spline, t);
  const step = Math.max(1, Math.round(d.lampSpacing / spline.ds));
  const out: number[] = [];
  for (let i = i0 + Math.round(step / 2); i < i1 - 2; i += step) out.push(i);
  return out;
}

/** The frame indices (unwrapped; wrap with spline.wrap) the tube covers: the first frame at or after `from` to the last
 *  at or before `to`. */
export function tunnelFrameRange(spline: TrackSpline, t: TunnelSpec): { i0: number; i1: number } {
  const span = rangeSpan(t, spline.length);
  const i0 = Math.ceil(t.from / spline.ds - 1e-9);
  const i1 = Math.floor((t.from + span) / spline.ds + 1e-9);
  return { i0, i1 };
}

/** Where a point sits relative to the tube it is in. */
export interface TubeLocation {
  /** Index into the tunnels list. */
  tunnel: number;
  /** Lap distance of the nearest road point. */
  s: number;
  /** Signed lateral offset from the centre line (+ right), horizontal. */
  lateral: number;
  /** Height above the road surface at that lateral. */
  lift: number;
  /** Inner half-width at that point (road half-width + wall gap). */
  W: number;
}

const smin = (a: number, b: number, k: number): number => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - (h * h * k) / 4;
};
const smax = (a: number, b: number, k: number): number => -smin(-a, -b, k);

/** A point this far outside the tube's wall is not in the tunnel at all but on another road or street beside it (m): the
 *  chase camera trails its car by less. */
const BESIDE_M = 10;

/** Locating points in the tunnels of a spline, and keeping a point (the chase camera) inside the tube. */
export class TunnelShape {
  readonly dims: TunnelDims[];
  private readonly hit: RoadHit = newHit();
  private hint: number | undefined;

  constructor(
    readonly spline: TrackSpline,
    readonly tunnels: readonly TunnelSpec[],
  ) {
    this.dims = tunnels.map(tunnelDims);
  }

  /** The tunnel (index) whose range contains lap distance `s` (inclusive), or -1. */
  tunnelAt(s: number): number {
    const L = this.spline.length;
    for (let k = 0; k < this.tunnels.length; k++) {
      const t = this.tunnels[k]!;
      if (lapOffset(s, t.from, L) <= rangeSpan(t, L)) return k;
    }
    return -1;
  }

  /** Locates (x, y, z) against the nearest road point; returns it when that point is inside a tunnel's range (and the
   *  given one not far beside the tube), else null. `out` is filled and returned. */
  locate(x: number, y: number, z: number, out: TubeLocation): TubeLocation | null {
    const sp = this.spline;
    const { i } = sp.nearestFrame3D(x, y, z, this.hint, 24);
    this.hint = i;
    const h = sp.project(x, z, i, this.hit);
    const k = this.tunnelAt(h.s);
    if (k < 0) return null;
    out.tunnel = k;
    out.s = h.s;
    out.lateral = h.lateral;
    out.lift = y - roadSurfaceHeight(h, h.lateral);
    out.W = tunnelHalfWidth(h.hw, this.dims[k]!);
    if (Math.abs(h.lateral) > out.W + BESIDE_M) return null; // e.g. on the other road of a fork
    return out;
  }

  private readonly loc: TubeLocation = { tunnel: 0, s: 0, lateral: 0, lift: 0, W: 0 };

  /** Soft-clamps `p` into the tube cross-section (inside the walls and below the arch by `margin`, above the road by
   *  0.3 m), faded in over the first `ramp` metres inside each portal. Returns the weight applied (0 when `p` is not
   *  in a tunnel). The clamp is a smooth function of the position, so a smoothly moving point stays smooth. */
  clampInside(p: { x: number; y: number; z: number }, margin = TUNING.track.tunnel.cameraMargin, ramp = 4): number {
    const loc = this.locate(p.x, p.y, p.z, this.loc);
    if (!loc) return 0;
    const L = this.spline.length;
    const t = this.tunnels[loc.tunnel]!;
    const span = rangeSpan(t, L);
    const o = lapOffset(loc.s, t.from, L);
    const w = smooth(Math.min(o, span - o) / ramp);
    if (w <= 0) return 0;
    const d = this.dims[loc.tunnel]!;
    const lim = Math.max(0.5, loc.W - margin);
    const k = 0.6;
    // lateral: smooth min of |l| and the limit
    const absL = Math.abs(loc.lateral);
    const l2 = Math.sign(loc.lateral || 1) * smin(absL, lim, k);
    const hi = archHeight(l2, loc.W, d) - margin;
    const lift2 = smax(smin(loc.lift, hi, k), 0.3, 0.3);
    const dl = (l2 - loc.lateral) * w;
    const dy = (lift2 - loc.lift) * w;
    const h = this.hit;
    // the road's right direction (horizontal): (dirZ, -dirX)
    p.x += h.dirZ * dl;
    p.z += -h.dirX * dl;
    p.y += dy;
    return w;
  }
}
