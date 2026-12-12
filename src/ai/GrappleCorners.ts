// Grapple anchor corners (v23, docs/AI.md "Grapple"): per track, the sharp corners where a bot can swing round a solid obstacle on
// the inside of the bend. Built once from the racing line and `track.obstacles` (primed at load, `ai/prime.ts`), pure and
// deterministic (no RNG, no physics): each entry says where along the line to press, where to let go and which post to expect.
// The press itself still asks the live probe (`weapons/grappleMath.ts grappleProbe`): only an "anchor" answer fires, so a post that
// is out of sight (the tether system's line-of-sight ray) costs nothing.
import { TUNING } from "../config/tuning";
import type { TrackLayout } from "../track/TrackLayout";
import { nearestSurfacePoint } from "../weapons/tether";
import { racingLine } from "./RacingLine";
import { findCorners } from "./RacingLine";

export interface GrappleCorner {
  /** Index into the corner list of this track (stable: the seeded use-decision hashes it). */
  index: number;
  /** Racing-line waypoint where the press is allowed from (the anchor first in reach). */
  entry: number;
  /** Waypoint where the bot lets go (the corner's end). */
  exit: number;
  /** +1 = a right turn (the post is on the right), -1 = left. */
  side: 1 | -1;
  /** The anchor's surface point. */
  ax: number;
  ay: number;
  az: number;
  /** Distance from the apex of the line to the post, m. */
  radius: number;
}

const cache = new WeakMap<TrackLayout, readonly GrappleCorner[]>();

/** The listed anchor corners of `track` in lap order (cached). */
export function grappleCorners(track: TrackLayout): readonly GrappleCorner[] {
  let c = cache.get(track);
  if (!c) {
    c = computeGrappleCorners(track);
    cache.set(track, c);
  }
  return c;
}

const surf = { x: 0, z: 0 };

/** Uncached computation (the unit suite compares it with the cached one for determinism). */
export function computeGrappleCorners(track: TrackLayout): GrappleCorner[] {
  const C = TUNING.ai.combat;
  const A = TUNING.weapons.grapple.anchor;
  const line = racingLine(track);
  const n = line.n;
  const h = track.length / n;
  const corners = findCorners(track, C.grappleAnchorMinTurnDeg);
  const out: GrappleCorner[] = [];
  const obstacles = track.obstacles;
  const tangent = (i: number, o: { x: number; z: number }): void => {
    const a = (i - 1 + n) % n;
    const b = (i + 1) % n;
    const dx = line.x[b]! - line.x[a]!;
    const dz = line.z[b]! - line.z[a]!;
    const l = Math.hypot(dx, dz) || 1;
    o.x = dx / l;
    o.z = dz / l;
  };
  const tan = { x: 0, z: 0 };
  corners.forEach((c, ci) => {
    const radius = 1 / Math.max(1e-6, c.peakKappa);
    if (radius > C.grappleAnchorMaxRadiusM) return;
    const px = line.x[c.peak]!;
    const pz = line.z[c.peak]!;
    const py = line.y[c.peak]!;
    tangent(c.peak, tan);
    // the road normal (right of the driving direction): the inside of the bend is `side` along it
    const nx = tan.z * c.side;
    const nz = -tan.x * c.side;
    const want = Math.max(A.ropeMinM, Math.min(A.ropeMaxM - 4, radius));
    let best = -1;
    let bestScore = Infinity;
    for (let k = 0; k < obstacles.length; k++) {
      const o = obstacles[k]!;
      if (Math.abs(o.y - py) > 5) continue;
      nearestSurfacePoint(o, px, pz, surf);
      const dx = surf.x - px;
      const dz = surf.z - pz;
      const d = Math.hypot(dx, dz);
      if (d < A.ropeMinM - 4 || d > A.ropeMaxM - 4) continue;
      if (dx * nx + dz * nz <= 0.5 * d) continue; // not clearly on the inside
      const score = Math.abs(d - want);
      if (score < bestScore) {
        bestScore = score;
        best = k;
      }
    }
    if (best < 0) return;
    const o = obstacles[best]!;
    nearestSurfacePoint(o, px, pz, surf);
    const ay = o.y + Math.max(TUNING.weapons.tether.anchorMinHeightM, Math.min(TUNING.weapons.tether.anchorHeightM, o.height * 0.6));
    // the press: scan forward from 45 m before the apex for the first waypoint whose pose reaches the post (range and cone)
    const coneCos = Math.cos((A.coneDeg * Math.PI) / 180);
    const startBack = Math.round(45 / h);
    const apexRel = c.peak;
    let entry = -1;
    for (let b = startBack; b >= 0; b--) {
      const i = (((apexRel - b) % n) + n) % n;
      tangent(i, tan);
      const dx = surf.x - line.x[i]!;
      const dz = surf.z - line.z[i]!;
      const d = Math.hypot(dx, dz);
      if (d > A.rangeM - 3 || d < A.minRangeM + 2) continue;
      if ((dx * tan.x + dz * tan.z) / d < coneCos + 0.35) continue; // well inside the cone (it must not be abeam yet)
      entry = i;
      break;
    }
    if (entry < 0) return;
    out.push({
      index: ci,
      entry,
      exit: c.end,
      side: c.side,
      ax: surf.x,
      ay,
      az: surf.z,
      radius: Math.hypot(surf.x - px, surf.z - pz),
    });
  });
  return out;
}

/** The listed corner whose entry window contains waypoint `idx` (the press is allowed from `leadM` metres before `entry` up to the entry itself), or null. */
export function cornerAtEntry(list: readonly GrappleCorner[], idx: number, n: number, h: number, leadM: number): GrappleCorner | null {
  const lead = Math.max(1, Math.round(leadM / h));
  for (const c of list) {
    const ahead = (c.entry - idx + n) % n; // waypoints until the entry
    const past = (idx - c.entry + n) % n;
    if (ahead <= lead || past <= lead) return c;
  }
  return null;
}
