// Drift zones: the corners of a track where a powerslide pays, as precomputed data (pure, deterministic, cached per
// layout). A zone is a corner of the centreline with enough turning, mostly one way, whose racing line is tight enough,
// and that has no bridge parapet, tunnel, jump ramp or ice lane in or just before it. The speed profile raises its
// cornering budget inside qualifying zones (SpeedProfile `DriftBudget`), and the controller (DriftControl) slides there.
import { TUNING } from "../config/tuning";
import { inArcRange } from "../track/arcRanges";
import type { TrackLayout } from "../track/TrackLayout";
import { findCorners, racingLine } from "./RacingLine";
import { driftLevel, levelGain } from "./SpeedProfile";

export interface DriftZone {
  /** First waypoint of the entry window (`leadM` before the corner start). */
  from: number;
  /** The corner's first / peak / last waypoint (the centreline's, as `findCorners`). */
  start: number;
  peak: number;
  end: number;
  /** Last waypoint of the zone (`tailM` past the corner end). */
  to: number;
  /** +1 = a right turn. */
  side: 1 | -1;
  /** Total turning of the corner (rad). */
  turning: number;
  /** The racing line's tightest radius inside the corner (m). */
  radius: number;
  /** The racing line's peak |kappa| inside the corner (1/m). */
  peakKappa: number;
  /** 0..1: how much of the skill's gain this zone gets (the slide pays less the faster the corner: see `taperLoKmh`). */
  share: number;
  /** km/h the grip line takes the corner at (at `TUNING.ai.drift.refGrip`). */
  vGripKmh: number;
}

export interface DriftPlan {
  readonly zones: readonly DriftZone[];
  /** Per waypoint: index into `zones` of the zone whose window [from, to] holds it, else -1. */
  readonly at: Int16Array;
  /** Heading (atan2(dx, dz)) of the racing line's segment from each waypoint to the next. */
  readonly heading: Float64Array;
  /** Cumulative signed turning of the line (rad, + = right) at each waypoint: turn[i] = sum over j < i of the heading change; length n + 1. */
  readonly turn: Float64Array;
  /** Signed turning (rad, + = right) of the line from waypoint a to b (forward along the lap). */
  turnBetween(a: number, b: number): number;
  /**
   * Per waypoint the cornering budget multiplier of a bot with drift gain `gain` that slides in zones with at least
   * `minTurnDeg` of turning: 1 outside, `1 + (gain - 1) x zone.share` inside (cached per gain and 5 degree level).
   */
  gainsFor(gain: number, minTurnDeg: number, maxKmh: number): Float64Array;
}

const plans = new WeakMap<TrackLayout, DriftPlan>();

/** The drift plan of `track`, cached per layout (`ai/prime.ts` primes it). */
export function driftPlan(track: TrackLayout): DriftPlan {
  let p = plans.get(track);
  if (!p) {
    p = computeDriftPlan(track);
    plans.set(track, p);
  }
  return p;
}

/** Mask level of a turning threshold: whole 5 degree steps (what the profile cache keys on). */
export const maskLevel = (minTurnDeg: number): number => Math.max(0, Math.min(31, Math.round(minTurnDeg / 5)));

/** Uncached computation (the unit suite compares it with the cached one for determinism). */
export function computeDriftPlan(track: TrackLayout): DriftPlan {
  const D = TUNING.ai.drift;
  const line = racingLine(track);
  const n = line.n;
  const h = track.length / n;
  const corners = findCorners(track, D.minTurnDeg);
  const blocked = new Uint8Array(n);
  // bridges (with a lead-in), tunnels, jump ramps and the ice lane: no slide in or just before them
  for (let i = 0; i < n; i++) {
    const d = i * h;
    let b = line.ice[i] === 1;
    for (const r of track.bridges) {
      if (inArcRange(d, r, track.length) || inArcRange(d + D.wallLeadM, r, track.length)) b = true;
    }
    for (const t of track.tunnels) {
      if (inArcRange(d, t, track.length) || inArcRange(d + D.wallLeadM, t, track.length)) b = true;
    }
    if (b) blocked[i] = 1;
  }
  const rampM = Math.ceil(D.rampMarginM / h);
  for (const r of line.ramps) {
    for (let k = r.zoneFrom - rampM; k <= r.zoneTo + rampM; k++) blocked[((k % n) + n) % n] = 1;
  }
  const zones: DriftZone[] = [];
  const at = new Int16Array(n).fill(-1);
  const lead = Math.round(D.leadM / h);
  const tail = Math.round(D.tailM / h);
  for (const c of corners) {
    if (Math.abs(c.netTurning) < D.netShare * c.turning) continue;
    if (c.turning > (D.maxTurnDeg * Math.PI) / 180) continue; // hairpins: the grip line already beats a long slide
    const len = (c.end - c.start + n) % n;
    let peakK = 0;
    for (let k = 0; k <= len; k++) peakK = Math.max(peakK, Math.abs(line.kappa[(c.start + k) % n]!));
    const radius = peakK > 1e-6 ? 1 / peakK : Infinity;
    if (radius > D.maxRadiusM) continue;
    // a slide swings wide of the line: a narrow road has no room for it
    const hwMin = track.halfWidthAt((c.start + (len >> 1)) % n); // at the middle of the corner
    if (hwMin < D.minHalfWidthM) continue;
    const from = (((c.start - lead) % n) + n) % n;
    const span = lead + len + tail;
    let ok = true;
    for (let k = 0; k <= span && ok; k++) if (blocked[(from + k) % n]) ok = false;
    if (!ok) continue;
    // a zone must not overlap the previous one's window
    const to = (c.end + tail) % n;
    const vGrip = Math.sqrt(D.refGrip / Math.max(peakK, 1e-6)) * 3.6; // km/h the grip line takes the corner at
    const share = Math.min(1, Math.max(0, (D.taperHiKmh - vGrip) / (D.taperHiKmh - D.taperLoKmh)));
    if (share <= 0) continue;
    const zi = zones.length;
    zones.push({
      from,
      start: c.start,
      peak: c.peak,
      end: c.end,
      to,
      side: c.side,
      turning: c.turning,
      radius,
      peakKappa: peakK,
      share,
      vGripKmh: vGrip,
    });
    for (let k = 0; k <= span; k++) {
      const w = (from + k) % n;
      if (at[w]! < 0) at[w] = zi;
    }
  }
  const gainTables = new Map<number, Float64Array>();
  const heading = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    heading[i] = Math.atan2(line.x[j]! - line.x[i]!, line.z[j]! - line.z[i]!);
  }
  const turn = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    let dh = heading[(i + 1) % n]! - heading[i]!;
    while (dh > Math.PI) dh -= 2 * Math.PI;
    while (dh < -Math.PI) dh += 2 * Math.PI;
    turn[i + 1] = turn[i]! + dh;
  }
  return {
    zones,
    at,
    heading,
    turn,
    turnBetween(a: number, b: number): number {
      return b >= a ? turn[b]! - turn[a]! : turn[n]! - turn[a]! + turn[b]!;
    },
    gainsFor(gain: number, minTurnDeg: number, maxKmh: number): Float64Array {
      const key = driftLevel(gain, maskLevel(minTurnDeg)) * 1000 + Math.min(999, Math.round(maxKmh));
      let g = gainTables.get(key);
      if (!g) {
        g = new Float64Array(n).fill(1);
        const gq = levelGain(Math.floor(key / 1000));
        const minRad = (maskLevel(minTurnDeg) * 5 * Math.PI) / 180;
        for (let i = 0; i < n; i++) {
          const z = at[i]!;
          if (z >= 0 && zones[z]!.turning >= minRad - 1e-9 && zones[z]!.vGripKmh <= maxKmh) g[i] = 1 + (gq - 1) * zones[z]!.share;
        }
        gainTables.set(key, g);
      }
      return g;
    },
  };
}
