// Snapshot interpolation for replica sessions: pure maths on NetSnapshot data (no Babylon, no DOM, Node-safe).
import type { NetCar, NetHazard, NetProjectile, NetSnapshot } from "./protocol";
import { CAR_FLAG_WRECKED, TICK_RATE } from "./protocol";
import { MAX_EXTRAPOLATE_TICKS } from "./replica";

type V3 = [number, number, number];
type Q4 = [number, number, number, number];

/** Two snapshots further apart than this (m) per car are a teleport (respawn): no blending across the jump. */
export const TELEPORT_DISTANCE = 12;

/**
 * Whether a car went from `a` to `b` by a jump, not by driving: it left a wreck (flag set in a, clear in b; a respawn sits
 * TUNING.respawn.backM (8 m) behind its anchor, often under TELEPORT_DISTANCE from the wreck) or moved over TELEPORT_DISTANCE.
 */
export function isTeleport(a: NetCar, b: NetCar): boolean {
  const respawned = (a.f & CAR_FLAG_WRECKED) !== 0 && (b.f & CAR_FLAG_WRECKED) === 0;
  return respawned || Math.hypot(b.p[0] - a.p[0], b.p[1] - a.p[1], b.p[2] - a.p[2]) > TELEPORT_DISTANCE;
}

export interface Bracket {
  /** Newest snapshot with tick <= renderTick (the oldest one when renderTick precedes all of them). */
  a: NetSnapshot;
  /** The next snapshot, or null when renderTick is past the newest one. */
  b: NetSnapshot | null;
  /** 0..1 between a and b (0 without b). */
  t: number;
  /** Ticks extrapolated beyond `a` (only without b; already limited to MAX_EXTRAPOLATE_TICKS). */
  extrap: number;
}

/** The snapshots around `renderTick` (fractional) in an ascending list; null for an empty list. */
export function bracketSnapshots(snaps: readonly NetSnapshot[], renderTick: number): Bracket | null {
  if (snaps.length === 0) return null;
  let i = -1;
  for (let k = snaps.length - 1; k >= 0; k--) {
    if (snaps[k]!.tick <= renderTick) {
      i = k;
      break;
    }
  }
  if (i < 0) return { a: snaps[0]!, b: null, t: 0, extrap: 0 };
  const a = snaps[i]!;
  const b = snaps[i + 1] ?? null;
  if (!b) return { a, b: null, t: 0, extrap: Math.min(Math.max(renderTick - a.tick, 0), MAX_EXTRAPOLATE_TICKS) };
  const span = b.tick - a.tick;
  return { a, b, t: span > 0 ? Math.min(Math.max((renderTick - a.tick) / span, 0), 1) : 0, extrap: 0 };
}

const lerp = (x: number, y: number, t: number): number => x + (y - x) * t;

function slerpQ(a: Q4, b: Q4, t: number, out: Q4): Q4 {
  let bx = b[0];
  let by = b[1];
  let bz = b[2];
  let bw = b[3];
  let d = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (d < 0) {
    d = -d;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  let ka: number;
  let kb: number;
  if (d > 0.9995) {
    ka = 1 - t;
    kb = t;
  } else {
    const th = Math.acos(d);
    const s = Math.sin(th);
    ka = Math.sin((1 - t) * th) / s;
    kb = Math.sin(t * th) / s;
  }
  const x = a[0] * ka + bx * kb;
  const y = a[1] * ka + by * kb;
  const z = a[2] * ka + bz * kb;
  const w = a[3] * ka + bw * kb;
  const n = Math.hypot(x, y, z, w) || 1;
  out[0] = x / n;
  out[1] = y / n;
  out[2] = z / n;
  out[3] = w / n;
  return out;
}

/**
 * Cubic Hermite position between two samples with velocities (seconds `span` apart): continuous velocity across
 * samples, so a curve is not drawn as straight chords with a kink at every snapshot. Falls back to the straight lerp
 * when the velocities disagree with the motion (a collision between the samples) and the curve would bulge.
 */
export function hermite3(
  ap: readonly number[],
  av: readonly number[],
  bp: readonly number[],
  bv: readonly number[],
  span: number,
  t: number,
  out: number[],
): void {
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = (t3 - 2 * t2 + t) * span;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = (t3 - t2) * span;
  let dev = 0;
  for (let k = 0; k < 3; k++) {
    const h = h00 * ap[k]! + h10 * av[k]! + h01 * bp[k]! + h11 * bv[k]!;
    const l = ap[k]! + (bp[k]! - ap[k]!) * t;
    dev = Math.max(dev, Math.abs(h - l));
    out[k] = h;
  }
  if (dev > HERMITE_MAX_BULGE) for (let k = 0; k < 3; k++) out[k] = ap[k]! + (bp[k]! - ap[k]!) * t;
}
/** Metres the Hermite curve may leave the straight lerp before it is distrusted. */
export const HERMITE_MAX_BULGE = 0.5;

/**
 * The car at `t` between a and b (flags/hp/loadout/w from a), or extrapolated `extrap` ticks beyond a when b is null.
 * `spanTicks` = ticks between a and b (position is a Hermite curve through both samples and their velocities).
 */
export function blendCar(a: NetCar, b: NetCar | null, t: number, extrap: number, out: NetCar, spanTicks = 0): NetCar {
  out.f = a.f;
  out.hp = a.hp;
  out.dm = a.dm;
  out.bd = a.bd;
  out.ld = a.ld;
  out.gt = a.gt;
  out.gh = a.gh;
  out.sl = a.sl;
  out.wr = a.wr;
  out.w = a.w;
  out.v = a.v;
  if (b) {
    const jump = isTeleport(a, b);
    if (jump) {
      const src = t < 0.5 ? a : b;
      out.p = [...src.p];
      out.q = [...src.q];
      out.v = src.v;
      out.st = src.st;
      out.f = src.f;
      out.hp = src.hp;
      out.dm = src.dm;
      out.bd = src.bd;
      out.ld = src.ld;
      out.gt = src.gt;
      out.gh = src.gh;
      out.sl = src.sl;
      out.wr = src.wr;
      return out;
    }
    const p: V3 = [0, 0, 0];
    if (spanTicks > 0) hermite3(a.p, a.v, b.p, b.v, spanTicks / TICK_RATE, t, p);
    else for (let k = 0; k < 3; k++) p[k] = lerp(a.p[k]!, b.p[k]!, t);
    out.p = p;
    out.q = slerpQ(a.q, b.q, t, [0, 0, 0, 1]);
    out.v = [lerp(a.v[0], b.v[0], t), lerp(a.v[1], b.v[1], t), lerp(a.v[2], b.v[2], t)] as V3;
    out.st = lerp(a.st, b.st, t);
    return out;
  }
  const dt = extrap / TICK_RATE;
  out.p = [a.p[0] + a.v[0] * dt, a.p[1] + a.v[1] * dt, a.p[2] + a.v[2] * dt] as V3;
  out.q = a.q;
  out.st = a.st;
  return out;
}

export interface BlendedClock {
  phase: NetSnapshot["clock"]["phase"];
  countdown: number;
  raceTime: number;
}

/** Race clock at the bracket (interpolated within one phase, extrapolated past the newest snapshot). */
export function blendClock(br: Bracket): BlendedClock {
  const a = br.a.clock;
  if (br.b) {
    const b = br.b.clock;
    if (a.phase === b.phase) {
      return {
        phase: a.phase,
        countdown: lerp(a.countdown, b.countdown, br.t),
        raceTime: lerp(a.raceTime, b.raceTime, br.t),
      };
    }
    return { ...a };
  }
  const dt = br.extrap / TICK_RATE;
  if (a.phase === "countdown")
    return { phase: a.phase, countdown: Math.max(0, a.countdown - dt), raceTime: a.raceTime };
  if (a.phase === "racing") return { phase: a.phase, countdown: a.countdown, raceTime: a.raceTime + dt };
  return { ...a };
}

/** Projectiles of snapshot a, moved towards their pose in b (matched by id; one gone in b stays where it was). */
export function blendProjectiles(br: Bracket): NetProjectile[] {
  const { a, b, t } = br;
  if (!b) return a.projectiles;
  return a.projectiles.map((m) => {
    const n = b.projectiles.find((x) => x.id === m.id);
    if (!n) return m;
    const q = slerpQ(m.q, n.q, t, [0, 0, 0, 1]);
    // the lock (`t`) and the owner (`o`) ride along: the incoming-missile warning and the own-shot handover read them
    const out: NetProjectile = {
      ...m,
      p: [lerp(m.p[0], n.p[0], t), lerp(m.p[1], n.p[1], t), lerp(m.p[2], n.p[2], t)] as V3,
      q,
    };
    // a Skyhammer's aim point (`a`) moves with the target: blended like the pose (a lock lost keeps the last point)
    if (m.a && n.a) out.a = [lerp(m.a[0], n.a[0], t), lerp(m.a[1], n.a[1], t), lerp(m.a[2], n.a[2], t)] as V3;
    return out;
  });
}

/**
 * Road hazards of snapshot a for display: static ones as they are, a barrier moved toward its pose in b (matched by id, like
 * cars). A barrier that jumped further than TELEPORT_DISTANCE between the two stays where it was. Without b the list is a's.
 */
export function blendHazards(br: Bracket): NetHazard[] {
  const { a, b, t } = br;
  if (!b) return a.hazards;
  return a.hazards.map((h) => {
    if (h.k !== "barrier" || !h.q) return h;
    const n = b.hazards.find((x) => x.id === h.id);
    if (!n || !n.q) return h;
    if (Math.hypot(n.p[0] - h.p[0], n.p[1] - h.p[1], n.p[2] - h.p[2]) > TELEPORT_DISTANCE) return h;
    return {
      ...h,
      p: [lerp(h.p[0], n.p[0], t), lerp(h.p[1], n.p[1], t), lerp(h.p[2], n.p[2], t)] as V3,
      q: slerpQ(h.q, n.q, t, [0, 0, 0, 1]),
    };
  });
}
