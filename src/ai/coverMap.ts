// Cover map of a track for the bots' Skyhammer (v26, docs/PLAN-v26-skyhammer.md section 7): the arc ranges of the centreline that
// lie under a roof, derived from the track data alone (no physics world, so it can be primed at load): inside a road tunnel
// (`Track.inTunnel` > 0.5, the guarantee) or under another stretch of the same road that passes over it at a clear height (a
// bridge deck, an expressway over its feeder street). Bots know the track, so hard bots may read it for any car; the weapon
// itself uses real rays (weapons/cover.ts), and a probe / `ai:` check compares the two along the centreline.
// Pure, deterministic, cached per track.
import { TUNING } from "../config/tuning";
import type { TrackLayout } from "../track/TrackLayout";

/** Merged covered arc ranges of a lap (m), ascending, `end` may exceed the lap length for a range over the line (then it also starts at 0). */
export interface CoverMap {
  readonly length: number;
  readonly from: Float64Array;
  readonly to: Float64Array;
}

/** Waypoints whose arc is this close to another's are neighbours on the same stretch of road, never an overpass (m). */
const SAME_STRETCH_M = 40;
const CELL_M = 24;

/** Merges flagged samples (`flags[i]` at arc i * step) into ranges; a gap shorter than `joinM` is bridged, a range gets `padM` each side. */
export function mergeCoverSamples(
  flags: ArrayLike<number>,
  step: number,
  length: number,
  padM: number,
  joinM: number,
): CoverMap {
  const n = flags.length;
  const from: number[] = [];
  const to: number[] = [];
  let i = 0;
  while (i < n) {
    if (!flags[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < n && flags[j + 1]) j++;
    const a = i * step - padM;
    const b = j * step + padM;
    if (from.length > 0 && a - to[to.length - 1]! <= joinM) to[to.length - 1] = b;
    else {
      from.push(a);
      to.push(b);
    }
    i = j + 1;
  }
  return { length, from: Float64Array.from(from), to: Float64Array.from(to) };
}

/** Is lap distance `s` (wrapped) inside a covered range, widened by `slackM` on both sides? */
export function coveredIn(map: CoverMap, s: number, slackM = 0): boolean {
  const L = map.length;
  const x = ((s % L) + L) % L;
  const lo = x - slackM;
  const hi = x + slackM;
  for (let k = 0; k < map.from.length; k++) {
    const a = map.from[k]!;
    const b = map.to[k]!;
    if (hi >= a && lo <= b) return true;
    if (b > L && hi + L >= a && lo + L <= b) return true; // a range over the line
    if (a < 0 && hi - L >= a && lo - L <= b) return true;
  }
  return false;
}

/**
 * Should a bot hold its Skyhammer? The target is under cover now, or will be when the missile lands: its arc then is its arc now
 * plus its speed along the road times the flight time (the missile follows it down; the dive takes the position at impact).
 * `slackM` widens the covered ranges for the speed error (a car that brakes or accelerates).
 */
export function skyShouldHold(
  map: CoverMap,
  targetS: number,
  targetAlongMs: number,
  flightS: number,
  slackM: number,
): boolean {
  if (map.from.length === 0) return false;
  if (coveredIn(map, targetS)) return true;
  return coveredIn(map, targetS + Math.max(0, targetAlongMs) * flightS, slackM);
}

/** The covered ranges of `track` from its data (see the file header). */
export function buildCoverMap(track: TrackLayout): CoverMap {
  const wp = track.waypoints;
  const n = wp.length;
  const L = track.length;
  const step = L / n;
  const T = TUNING.weapons.skyhammer;
  const flags = new Uint8Array(n);
  // spatial grid of the waypoints
  const grid = new Map<number, number[]>();
  const key = (cx: number, cz: number): number => cx * 100003 + cz;
  for (let i = 0; i < n; i++) {
    const p = wp[i]!;
    const k = key(Math.floor(p.x / CELL_M), Math.floor(p.z / CELL_M));
    const list = grid.get(k);
    if (list) list.push(i);
    else grid.set(k, [i]);
  }
  let maxHalf = track.halfWidth;
  for (let i = 0; i < n; i++) maxHalf = Math.max(maxHalf, track.halfWidthAt(i));
  const reach = Math.ceil((maxHalf + 1) / CELL_M);
  const minDy = T.coverMinM + 0.5; // a deck this far above the roof
  for (let i = 0; i < n; i++) {
    const p = wp[i]!;
    if (track.inTunnel(i * step) > 0.05) {
      // any part of a tunnel (the portal ramp too: the cap is over the car before the "inside" threshold of the guarantee)
      flags[i] = 1;
      continue;
    }
    const cx = Math.floor(p.x / CELL_M);
    const cz = Math.floor(p.z / CELL_M);
    let covered = false;
    for (let gx = -reach; gx <= reach && !covered; gx++) {
      for (let gz = -reach; gz <= reach && !covered; gz++) {
        const list = grid.get(key(cx + gx, cz + gz));
        if (!list) continue;
        for (const j of list) {
          let da = Math.abs(j - i) * step;
          da = Math.min(da, L - da);
          if (da < SAME_STRETCH_M) continue;
          const q = wp[j]!;
          const dy = q.y - p.y;
          if (dy < minDy || dy > T.coverRayM) continue;
          if (Math.hypot(q.x - p.x, q.z - p.z) <= track.halfWidthAt(j) + 0.5) {
            covered = true;
            break;
          }
        }
      }
    }
    if (covered) flags[i] = 1;
  }
  const C = TUNING.ai.combat;
  return mergeCoverSamples(flags, step, L, C.skyCoverPadM, C.skyCoverJoinM);
}

const CACHE = new WeakMap<TrackLayout, CoverMap>();

/** The cover map of `track`, built once (prime.ts builds it at load; the first use builds it otherwise). */
export function coverMap(track: TrackLayout): CoverMap {
  let m = CACHE.get(track);
  if (!m) {
    m = buildCoverMap(track);
    CACHE.set(track, m);
  }
  return m;
}

/**
 * Press to impact (s) of a Skyhammer fired from a car at `from` at a car at `to`: the plan the missile itself makes
 * (weapons/skyFlight.ts `planFlight`, written out here so a held shot allocates nothing per tick; a unit check keeps them equal).
 */
export function skyFlightTime(
  from: { x: number; y: number; z: number },
  to: { x: number; y: number; z: number },
): number {
  const T = TUNING.weapons.skyhammer;
  const ax = from.x;
  const ay = from.y + T.launchUp + T.apexM;
  const az = from.z;
  const dist = Math.hypot(to.x - ax, to.y + T.diveHeightM - ay, to.z - az);
  const speed = Math.max(T.cruiseSpeed, dist / T.maxCruiseS);
  const cruiseS = Math.min(T.maxCruiseS, Math.max(T.minCruiseS, dist / speed));
  return T.climbS + cruiseS + T.diveHeightM / T.diveSpeed;
}
