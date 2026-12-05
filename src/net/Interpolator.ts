// Snapshot interpolation for replica sessions: pure maths on NetSnapshot data (no Babylon, no DOM, Node-safe).
import type { NetCar, NetMissile, NetSnapshot } from "./protocol";
import { TICK_RATE } from "./protocol";
import { MAX_EXTRAPOLATE_TICKS } from "./replica";

type V3 = [number, number, number];
type Q4 = [number, number, number, number];

/** Two snapshots further apart than this (m) per car are a teleport (respawn): no blending across the jump. */
export const TELEPORT_DISTANCE = 12;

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

/** The car at `t` between a and b (flags/hp/item/w from a), or extrapolated `extrap` ticks beyond a when b is null. */
export function blendCar(a: NetCar, b: NetCar | null, t: number, extrap: number, out: NetCar): NetCar {
  out.f = a.f;
  out.hp = a.hp;
  out.dm = a.dm;
  out.item = a.item;
  out.w = a.w;
  out.v = a.v;
  if (b) {
    const jump = Math.hypot(b.p[0] - a.p[0], b.p[1] - a.p[1], b.p[2] - a.p[2]) > TELEPORT_DISTANCE;
    if (jump) {
      const src = t < 0.5 ? a : b;
      out.p = [...src.p];
      out.q = [...src.q];
      out.v = src.v;
      out.st = src.st;
      out.f = src.f;
      out.hp = src.hp;
      out.dm = src.dm;
      out.item = src.item;
      return out;
    }
    out.p = [lerp(a.p[0], b.p[0], t), lerp(a.p[1], b.p[1], t), lerp(a.p[2], b.p[2], t)] as V3;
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

/** Missiles of snapshot a, moved towards their pose in b (matched by id; a missile gone in b stays where it was). */
export function blendMissiles(br: Bracket): NetMissile[] {
  const { a, b, t } = br;
  if (!b) return a.missiles;
  return a.missiles.map((m) => {
    const n = b.missiles.find((x) => x.id === m.id);
    if (!n) return m;
    const q = slerpQ(m.q, n.q, t, [0, 0, 0, 1]);
    return {
      id: m.id,
      p: [lerp(m.p[0], n.p[0], t), lerp(m.p[1], n.p[1], t), lerp(m.p[2], n.p[2], t)] as V3,
      q,
    };
  });
}
