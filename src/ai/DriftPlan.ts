// Drift zones: the corners of a track where a powerslide pays, as precomputed data (pure, deterministic, cached per
// layout). A zone is a corner of the centreline with enough turning, mostly one way, whose racing line is tight enough,
// and that has no bridge parapet, tunnel, jump ramp or ice lane in or just before it. The speed profile raises its
// cornering budget inside qualifying zones (SpeedProfile `DriftBudget`), and the controller (DriftControl) slides there.
import { TUNING } from "../config/tuning";
import { inArcRange } from "../track/arcRanges";
import type { TrackLayout } from "../track/TrackLayout";
import { DRIFT_TABLE } from "./driftTable";
import { decodeParams } from "./driftParams";
import type { DriftParams } from "./driftParams";
import { findCorners, racingLine } from "./RacingLine";
import type { DriftBudget } from "./SpeedProfile";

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
  /** The zone set of a class and skill tier from the baked table (cached): no entry = no params = grip driving. */
  zoneSetFor(cls: string, tier: number): ZoneSet;
  /** A zone set from explicit per-zone parameters (null = no slide there); equal contents share the profile caches. */
  makeZoneSet(params: readonly (DriftParams | null)[]): ZoneSet;
}

/** The parameters a bot slides with, per zone of its plan, and the speed-profile budget they imply. */
export interface ZoneSet {
  readonly params: readonly (DriftParams | null)[];
  /** undefined when no zone has a gain above 1: the bot's profiles are then the ones a bot without drift gets, bit for bit. */
  readonly budget: DriftBudget | undefined;
  /** Zones with parameters. */
  readonly used: number;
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
    if (vGrip > D.maxGripKmh) continue;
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
      vGripKmh: vGrip,
    });
    for (let k = 0; k <= span; k++) {
      const w = (from + k) % n;
      if (at[w]! < 0) at[w] = zi;
    }
  }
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
  const levels = new Map<string, number>();
  const sets = new Map<string, ZoneSet>();
  const makeZoneSet = (params: readonly (DriftParams | null)[]): ZoneSet => {
    // the profile cache key: the zones' budget gains, quantised (the same gains = the same profiles)
    const q = params.map((p) => (p ? Math.max(0, Math.round((p.gain - 1) / D.gainBand)) : 0));
    const key = q.join(",");
    let used = 0;
    for (const p of params) if (p) used++;
    if (q.every((x) => x === 0)) return { params, budget: undefined, used };
    let level = levels.get(key);
    if (level === undefined) {
      level = levels.size + 1;
      levels.set(key, level);
    }
    const gains = new Float64Array(n).fill(1);
    for (let i = 0; i < n; i++) {
      const z = at[i]!;
      if (z >= 0 && q[z]! > 0) gains[i] = 1 + q[z]! * D.gainBand;
    }
    return { params, budget: { gains, level }, used };
  };
  return {
    zones,
    at,
    heading,
    turn,
    turnBetween(a: number, b: number): number {
      return b >= a ? turn[b]! - turn[a]! : turn[n]! - turn[a]! + turn[b]!;
    },
    makeZoneSet,
    zoneSetFor(cls: string, tier: number): ZoneSet {
      const key = `${cls}|${tier}`;
      let zs = sets.get(key);
      if (!zs) {
        const params: (DriftParams | null)[] = zones.map(() => null);
        const entries = tier > 0 ? DRIFT_TABLE[track.mapId]?.[cls] : undefined;
        if (entries) {
          for (const e of entries) {
            const zi = zones.findIndex((z) => z.start === e.s);
            const arr = tier >= 2 ? e.e : e.h;
            if (zi >= 0 && arr) params[zi] = decodeParams(arr);
          }
        }
        zs = makeZoneSet(params);
        sets.set(key, zs);
      }
      return zs;
    },
  };
}
