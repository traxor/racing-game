// partDebrisMath: the pure part of the flying car parts and the wreck (v35 WP5, docs/PLAN-v35-car-damage.md "Flying parts").
// No Babylon, no scene, no clock: effects/PartDebris.ts draws it. Presentation only: nothing here touches the sim, the
// server, Havok or a hit. Contents:
//   * which parts come off between two sets of body levels (`partsComingOff`) and WHETHER they may fly (`mayThrow`: not
//     on a late join, a view switch, a repair, a deferred update, the warm-up, a netcode correction)
//   * the throw of one part (velocity, spin, a seeded draw from car, part and tick) and its motion (debrisMath's ballistic
//     step, then lying down flat and sinking away)
//   * the wheels of a wreck (which ones, and a rolling, wobbling, falling wheel)
//   * impact sparks (which zone, where) and the scrape of a hanging bumper
//   * the pool slot rule (a free slot, else the oldest)
import type { CarDamageQuality } from "../app/GraphicsConfig";
import { BODY_ZONE_COUNT, BODY_SECTORS, ZONE_ROOF, unpackLevels } from "../vehicle/bodyDamage";
import { PARTS, partsOfClass } from "../vehicle/carBody/damageParts";
import type { PartDef, PartId } from "../vehicle/carBody/damageParts";
import { DEBRIS_GRAVITY, stepDebris } from "./debrisMath";
import type { DebrisBody } from "./debrisMath";

// ---------------------------------------------------------------------------------------------------- constants

/** Pooled part meshes: 12, and 6 on the low setting. */
export const PART_POOL = 12;
export const PART_POOL_LOW = 6;
/** Seconds a part lies on the road before it sinks away, and the length of the sink (shrinking into the ground). */
export const PART_LIFE_S = 6;
export const PART_SINK_S = 1;
/** A rise is "seen live" when the levels changed at most this long (s) before the redraw. */
export const LIVE_S = 0.8;
/** No part flies this long (s) after the session started or the first snapshot arrived (late join, race start). */
export const SETTLE_S = 1.5;
/** ... after the view moved to another car (a spectator switch). */
export const VIEW_SWITCH_S = 0.6;
/** ... after the levels of a car went down (repair, respawn, a netcode correction), because a rise then is probably the way back up. */
export const DROP_QUIET_S = 1.5;
/** Cars farther than this (m) from the view are not worth a flying part (vehicle/damageSchedule.ts DAMAGE_NEAR_M). */
export const THROW_NEAR_M = 60;
/** Minimum seconds between two part sounds. */
export const PART_SOUND_GAP_S = 0.12;

// ---------------------------------------------------------------------------------------------------- hash and draws

/** A 32-bit hash of up to three integers (xorshift-multiply mix): the seeded draw of one throw. */
export function hash3(a: number, b: number, c: number): number {
  let h = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13) ^ (b | 0), 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16) ^ (c | 0), 0x27d4eb2f);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  return (h ^ (h >>> 13)) >>> 0;
}

/** The next unit float of a small stream (state in `s[0]`); allocation free. */
export function nextUnit(s: Uint32Array): number {
  s[0] = (Math.imul(s[0]!, 1664525) + 1013904223) >>> 0;
  return s[0]! / 4294967296;
}

// ---------------------------------------------------------------------------------------------------- what comes off

/** Highest level of the zones that drive a part. */
export function partLevelOf(def: PartDef, levels: ArrayLike<number>): number {
  let l = 0;
  for (const z of def.zones) if ((levels[z] as number) > l) l = levels[z] as number;
  return l;
}

const lvA: number[] = new Array<number>(BODY_ZONE_COUNT).fill(0);
const lvB: number[] = new Array<number>(BODY_ZONE_COUNT).fill(0);

/**
 * The parts of class `classId` that are attached or hanging in the levels packed in `prevBits` and gone in `nextBits`
 * (damageParts.ts `gone`). Their ids go into `out` (heaviest first, see `THROW_RANK`); returns how many. Allocation free.
 */
export function partsComingOff(classId: string, prevBits: number, nextBits: number, out: PartId[]): number {
  unpackLevels(prevBits, lvA);
  unpackLevels(nextBits, lvB);
  let n = 0;
  for (const def of partsOfClass(classId)) {
    if (def.gone === null) continue;
    if (partLevelOf(def, lvA) < def.gone && partLevelOf(def, lvB) >= def.gone) out[n++] = def.id;
  }
  out.length = n;
  // insertion sort by rank (n <= 19)
  for (let i = 1; i < n; i++) {
    const v = out[i]!;
    let j = i - 1;
    while (j >= 0 && THROW_RANK[out[j]!]! > THROW_RANK[v]!) {
      out[j + 1] = out[j]!;
      j--;
    }
    out[j + 1] = v;
  }
  return n;
}

/** Throw order: the big visible parts first, so a full pool and the low setting keep the ones that read. */
export const THROW_RANK: Readonly<Record<PartId, number>> = {
  hood: 0,
  doorL: 1,
  doorR: 2,
  bumperF: 3,
  bumperR: 4,
  bootLid: 5,
  tailgate: 5.5,
  rearDoorL: 5.6,
  rearDoorR: 5.7,
  wing: 6,
  mirrorL: 7,
  mirrorR: 8,
  exhaustL: 9,
  exhaustR: 10,
  windscreen: 11,
  rearScreen: 12,
  glassL: 13,
  glassR: 14,
  headL: 15,
  headR: 16,
  tailL: 17,
  tailR: 18,
};

/** Glass parts do not fly as a mesh: a small burst of shards. */
export function isGlassPart(id: PartId): boolean {
  return id === "windscreen" || id === "rearScreen" || id === "glassL" || id === "glassR";
}

/**
 * How many of `n` coming-off parts really fly: all of them with the high setting (the pool takes the oldest back),
 * half on low (rounded up). Setting off: none.
 */
export function pieceBudget(setting: CarDamageQuality, n: number): number {
  if (setting === "off") return 0;
  return setting === "low" ? Math.ceil(n / 2) : n;
}

/** The pool size of a setting. */
export function poolSize(setting: CarDamageQuality): number {
  return setting === "off" ? 0 : setting === "low" ? PART_POOL_LOW : PART_POOL;
}

// ---------------------------------------------------------------------------------------------------- may it fly

/** Everything the decision "does this rise show as a flying part" reads. Times are seconds, distances metres. */
export interface ThrowContext {
  setting: CarDamageQuality;
  /** the shader warm-up is running */
  warming: boolean;
  /** seconds since the session settled: its start, or (a replica) the first snapshot, or the end of a long stall */
  settledS: number;
  /** seconds since the view moved to another car */
  sinceViewChangeS: number;
  /** seconds since a zone level of THIS car last went down (a repair, a respawn, a correction) */
  sinceDropS: number;
  /** seconds since the levels this car must show last changed: a redraw long after it was deferred is not live */
  wantedAgeS: number;
  /** distance to the viewed car */
  distM: number;
}

/**
 * True when a part that comes off in this redraw may fly. Nothing flies with the setting off, in the warm-up, in the
 * first moments of a session (a late join shows damage that happened long ago), right after the view switched, right
 * after the levels fell (a repair or respawn, and a netcode correction that goes down and up again), when the levels
 * changed so long ago that the car waited for its update, or for a car beyond 60 m.
 */
export function mayThrow(c: ThrowContext): boolean {
  if (c.setting === "off" || c.warming) return false;
  if (c.settledS < SETTLE_S) return false;
  if (c.sinceViewChangeS < VIEW_SWITCH_S) return false;
  if (c.sinceDropS < DROP_QUIET_S) return false;
  if (c.wantedAgeS > LIVE_S) return false;
  if (!(c.distM <= THROW_NEAR_M)) return false;
  return true;
}

/** True when some zone of `nextBits` is lower than in `prevBits` (a repair, a respawn, a correction). */
export function levelsDropped(prevBits: number, nextBits: number): boolean {
  if (prevBits === nextBits) return false;
  unpackLevels(prevBits, lvA);
  unpackLevels(nextBits, lvB);
  for (let i = 0; i < BODY_ZONE_COUNT; i++) if (lvB[i]! < lvA[i]!) return true;
  return false;
}

// ---------------------------------------------------------------------------------------------------- pool slots

/**
 * The pool slot a new piece takes: the first free one, else the oldest (largest age). `ages[i]` < 0 marks a free slot.
 * Only the first `size` slots count; -1 when `size` is 0.
 */
export function takeSlot(ages: ArrayLike<number>, size: number): number {
  let best = -1;
  let bestAge = -1;
  for (let i = 0; i < size; i++) {
    const a = ages[i] as number;
    if (a < 0) return i;
    if (a > bestAge) {
      bestAge = a;
      best = i;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------------- a flying part

/** A thrown part: a debris body plus how it lies down. Rotation is about the part's own centre (the mesh is built around it). */
export interface PartBody extends DebrisBody {
  /** index (0 x, 1 y, 2 z) of the part's thinnest local axis: it ends up pointing at the sky */
  flat: number;
  /** +1 / -1: which end of that axis is the outside of the panel (it lies outer side up mostly) */
  flatDir: number;
  /** radius while tumbling / lying flat (m) */
  flyRadius: number;
  restRadius: number;
}

export function newPartBody(): PartBody {
  return {
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    qx: 0,
    qy: 0,
    qz: 0,
    qw: 1,
    wx: 0,
    wy: 0,
    wz: 0,
    radius: 0.1,
    age: 0,
    life: PART_LIFE_S,
    flat: 1,
    flatDir: 1,
    flyRadius: 0.2,
    restRadius: 0.04,
  };
}

/** What a throw needs: the part's world centre and pose, the car's motion, the side it leaves by. */
export interface ThrowInput {
  carIndex: number;
  tick: number;
  partIndex: number;
  /** the part's centre in the world */
  x: number;
  y: number;
  z: number;
  /** the car's rotation (unit quaternion) and linear velocity */
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  vx: number;
  vy: number;
  vz: number;
  /** unit direction (world, horizontal) the part leaves by: away from the struck side */
  dx: number;
  dz: number;
  /** extents of the part (m): longest, middle, shortest, and the local axis of the shortest */
  ext: readonly [number, number, number];
  flat: number;
  /** +1 / -1: the sign along `flat` of the panel's outward normal */
  flatSign: number;
  /** a wreck burst: faster, higher, more spin */
  wreck: boolean;
}

const rs = new Uint32Array(1);

/** Starts `b` from `t`: the car's velocity, a push away from the hit side, a toss, spin. A seeded draw: same input, same throw. */
export function initPart(b: PartBody, t: ThrowInput): void {
  rs[0] = hash3(t.carIndex * 31 + t.partIndex, t.tick, 0x51ed);
  const k = t.wreck ? 1.5 : 1;
  const push = (3.5 + nextUnit(rs) * 4.5) * k;
  const up = (2.5 + nextUnit(rs) * 3.5) * k;
  // a little scatter round the leaving direction
  const a = (nextUnit(rs) - 0.5) * 0.9;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const dx = t.dx * ca - t.dz * sa;
  const dz = t.dx * sa + t.dz * ca;
  b.x = t.x;
  b.y = t.y;
  b.z = t.z;
  b.vx = t.vx * 0.92 + dx * push;
  b.vy = t.vy * 0.5 + up;
  b.vz = t.vz * 0.92 + dz * push;
  b.qx = t.qx;
  b.qy = t.qy;
  b.qz = t.qz;
  b.qw = t.qw;
  const spin = (7 + nextUnit(rs) * 8) * k;
  b.wx = (nextUnit(rs) - 0.5) * spin;
  b.wy = (nextUnit(rs) - 0.5) * spin;
  b.wz = (nextUnit(rs) - 0.5) * spin;
  b.flat = t.flat;
  // mostly outer side up: three in four lie the way they were mounted
  b.flatDir = nextUnit(rs) < 0.75 ? t.flatSign : -t.flatSign;
  b.restRadius = Math.max(0.03, t.ext[2] * 0.5 + 0.02);
  b.flyRadius = Math.min(0.5, Math.max(b.restRadius, t.ext[0] * 0.28));
  b.radius = b.flyRadius;
  b.age = 0;
  b.life = PART_LIFE_S + nextUnit(rs) * 1.5;
}

/** Rotates the unit quaternion of `b` by `ang` about the unit axis (ax, ay, az) (world), then renormalises. */
function turn(b: DebrisBody, ax: number, ay: number, az: number, ang: number): void {
  const h = ang * 0.5;
  const s = Math.sin(h);
  const x = ax * s;
  const y = ay * s;
  const z = az * s;
  const w = Math.cos(h);
  // dq * q
  const nx = w * b.qx + x * b.qw + y * b.qz - z * b.qy;
  const ny = w * b.qy - x * b.qz + y * b.qw + z * b.qx;
  const nz = w * b.qz + x * b.qy - y * b.qx + z * b.qw;
  const nw = w * b.qw - x * b.qx - y * b.qy - z * b.qz;
  const l = Math.hypot(nx, ny, nz, nw) || 1;
  b.qx = nx / l;
  b.qy = ny / l;
  b.qz = nz / l;
  b.qw = nw / l;
}

/**
 * One step of a flying part: debrisMath's ballistic step (gravity, bounces, sliding) with a radius that shrinks from the
 * tumbling size to half the thickness as the part comes to rest, and, once it is slow, the thinnest axis turned to the sky
 * (a hood lies flat instead of standing on its edge). Returns true on a bounce.
 */
export function stepPart(b: PartBody, dt: number, groundY: number): boolean {
  const sp = Math.hypot(b.vx, b.vz);
  const calm = 1 - Math.min(1, sp / 6);
  b.radius = b.restRadius + (b.flyRadius - b.restRadius) * (1 - calm);
  const bounced = stepDebris(b, dt, groundY);
  if (calm > 0.05 && b.y <= groundY + b.radius + 0.05) {
    // lie down: the chosen end of the thinnest axis up
    const d = b.flatDir;
    const ux = axisComponent(b, b.flat, 0) * d;
    const uy = axisComponent(b, b.flat, 1) * d;
    const uz = axisComponent(b, b.flat, 2) * d;
    // axis that takes u to the sky: u x up = (-uz, 0, ux)
    let ax = -uz;
    let az = ux;
    const l = Math.hypot(ax, az);
    if (l > 1e-6) {
      ax /= l;
      az /= l;
    } else if (uy < 0) {
      ax = 1;
      az = 0;
    }
    if (l > 1e-6 || uy < 0) {
      const ang = Math.acos(Math.min(1, Math.max(-1, uy)));
      turn(b, ax, 0, az, Math.min(ang, ang * Math.min(1, 7 * dt * calm) + 0.002));
    }
  }
  return bounced;
}

/** Component `comp` (0 x, 1 y, 2 z) of the part's local axis `axis` in world space. */
function axisComponent(b: DebrisBody, axis: number, comp: number): number {
  const { qx, qy, qz, qw } = b;
  // columns of the rotation matrix
  if (axis === 0)
    return comp === 0 ? 1 - 2 * (qy * qy + qz * qz) : comp === 1 ? 2 * (qx * qy + qz * qw) : 2 * (qx * qz - qy * qw);
  if (axis === 1)
    return comp === 0 ? 2 * (qx * qy - qz * qw) : comp === 1 ? 1 - 2 * (qx * qx + qz * qz) : 2 * (qy * qz + qx * qw);
  return comp === 0 ? 2 * (qx * qz + qy * qw) : comp === 1 ? 2 * (qy * qz - qx * qw) : 1 - 2 * (qx * qx + qy * qy);
}

/** 1 while the part lies, shrinking to 0 over its last `PART_SINK_S` (it sinks: `sinkDepth` is how far below the road line it has gone, m). */
export function partScale(age: number, life: number): number {
  const left = life - age;
  if (left <= 0) return 0;
  return left >= PART_SINK_S ? 1 : left / PART_SINK_S;
}

// ---------------------------------------------------------------------------------------------------- wheels of a wreck

/** Which wheels (0..3) come off a car wrecked at `tick`: one or two, the same from the same car and tick. Writes them to `out`; returns the count. */
export function wheelChoice(carIndex: number, tick: number, out: number[]): number {
  const h = hash3(carIndex, tick, 0x7e11);
  const first = h & 3;
  const two = ((h >>> 2) & 1) === 1;
  out[0] = first;
  if (!two) {
    out.length = 1;
    return 1;
  }
  out[1] = (first + 1 + ((h >>> 3) % 3)) % 4;
  out.length = 2;
  return 2;
}

/** A wheel that has left a wrecked car: it rolls on, wobbles, leans over and falls flat. */
export interface WheelBody {
  x: number;
  y: number;
  z: number;
  vy: number;
  /** heading of the roll (rad, atan2(x, z)) and speed along it */
  heading: number;
  speed: number;
  /** lean about the roll direction (rad, 0 upright, +-PI/2 flat) and the side it falls to (+1 / -1) */
  lean: number;
  side: number;
  spin: number;
  age: number;
  wobble: number;
  radius: number;
  halfWidth: number;
  /** seconds since it lay down (< 0 while it still rolls) */
  lying: number;
}

export function newWheelBody(): WheelBody {
  return {
    x: 0,
    y: 0,
    z: 0,
    vy: 0,
    heading: 0,
    speed: 0,
    lean: 0,
    side: 1,
    spin: 0,
    age: 0,
    wobble: 0,
    radius: 0.33,
    halfWidth: 0.12,
    lying: -1,
  };
}

/** The speed (m/s) below which a rolling wheel loses its balance. */
export const WHEEL_TOPPLE_SPEED = 14;

/** Starts a wheel at the hub (x, y, z) with the car's horizontal velocity, pushed out to `outX/outZ` (the side it was on). */
export function initWheel(
  w: WheelBody,
  carIndex: number,
  tick: number,
  wheel: number,
  p: {
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    outX: number;
    outZ: number;
    radius: number;
    halfWidth: number;
  },
): void {
  rs[0] = hash3(carIndex * 7 + wheel, tick, 0x3d9);
  const out = 2 + nextUnit(rs) * 2.5;
  const vx = p.vx * 0.85 + p.outX * out;
  const vz = p.vz * 0.85 + p.outZ * out;
  w.x = p.x;
  w.y = p.y;
  w.z = p.z;
  w.vy = Math.max(0, p.vy) * 0.5 + 3 + nextUnit(rs) * 2.5;
  w.speed = Math.hypot(vx, vz);
  w.heading = w.speed > 0.3 ? Math.atan2(vx, vz) : Math.atan2(p.outX, p.outZ);
  w.lean = 0;
  w.side = nextUnit(rs) < 0.5 ? -1 : 1;
  w.spin = 0;
  w.age = 0;
  w.wobble = nextUnit(rs) * 6.28;
  w.radius = p.radius;
  w.halfWidth = p.halfWidth;
  w.lying = -1;
}

/** The hub height above the road for a lean angle. */
export function wheelHub(w: WheelBody, lean: number): number {
  const a = Math.abs(lean);
  return w.radius * Math.cos(a) + w.halfWidth * Math.sin(a);
}

/**
 * One step of a wheel (the road is `groundY` under it): gravity and bounces for the height, a roll that slows, a wobble
 * that grows as it slows, the lean that takes it over below `WHEEL_TOPPLE_SPEED`, and a curve toward the side it leans
 * to. Lying flat it slides to a halt. Allocation free.
 */
export function stepWheel(w: WheelBody, dt: number, groundY: number): void {
  w.age += dt;
  const f = Math.min(1, w.speed / WHEEL_TOPPLE_SPEED);
  const ground = w.y <= groundY + wheelHub(w, w.lean) + 0.03;
  // the lean: a small wobble while it rolls fast, falling over as it slows
  const fall = 1 - f;
  w.wobble += dt * (9 + 22 * (1 - f));
  const wob = 0.1 * Math.sin(w.wobble) * (1 - fall) * (0.4 + 0.6 * (1 - f));
  const target = w.side * (fall * 1.5707963 + wob * 1);
  const rate = 4 + 9 * (1 - f);
  w.lean += (target - w.lean) * Math.min(1, rate * dt);
  // roll, slow, curve
  w.spin += (w.speed / w.radius) * dt;
  w.heading -= Math.sin(w.lean) * (w.speed / w.radius) * 0.05 * dt;
  const drag = ground ? 6 + 0.1 * w.speed + 5 * Math.abs(Math.sin(w.lean)) : 0.3;
  w.speed = Math.max(0, w.speed - drag * dt);
  w.x += Math.sin(w.heading) * w.speed * dt;
  w.z += Math.cos(w.heading) * w.speed * dt;
  // height
  w.vy -= DEBRIS_GRAVITY * dt;
  w.y += w.vy * dt;
  const floor = groundY + wheelHub(w, w.lean);
  if (w.y < floor) {
    w.y = floor;
    if (-w.vy > 1.6) w.vy = -w.vy * 0.38;
    else w.vy = 0;
  }
  if (w.speed < 0.4 && Math.abs(w.lean) > 1.4) {
    if (w.lying < 0) w.lying = 0;
    else w.lying += dt;
  }
}

/** Writes the wheel's orientation (yaw by `heading`, then the lean about the roll direction) into `out` (x, y, z, w). */
export function wheelQuat(w: WheelBody, out: [number, number, number, number]): void {
  const hy = w.heading * 0.5;
  const hz = w.lean * 0.5;
  const sy = Math.sin(hy);
  const cy = Math.cos(hy);
  const sz = Math.sin(hz);
  const cz = Math.cos(hz);
  // Qy * Qz: (0, sy, 0, cy) * (0, 0, sz, cz)
  out[0] = sy * sz;
  out[1] = sy * cz;
  out[2] = cy * sz;
  out[3] = cy * cz;
}

// ---------------------------------------------------------------------------------------------------- impact sparks

/** Smallest rise (levels) of one zone that throws sparks. */
export const SPARK_RISE = 2;

/** The zone whose level rose the most (at least `SPARK_RISE`) from `prevBits` to `nextBits`; -1 for none. The lowest index wins a tie. */
export function impactZone(prevBits: number, nextBits: number): number {
  if (prevBits === nextBits) return -1;
  unpackLevels(prevBits, lvA);
  unpackLevels(nextBits, lvB);
  let best = -1;
  let bestRise = SPARK_RISE - 1;
  for (let i = 0; i < BODY_ZONE_COUNT; i++) {
    const r = lvB[i]! - lvA[i]!;
    if (r > bestRise) {
      bestRise = r;
      best = i;
    }
  }
  return best;
}

/**
 * Where a zone's surface is in the car frame (+x right, +z front, y up from the car's origin height `yMid`): the sector
 * centre (45 degrees apart from the nose) on the body box of half sizes `halfW` x `halfL`; the roof is the top.
 * Writes x, y, z to `out`, plus the outward normal to `n`.
 */
export function zoneSurface(
  zone: number,
  halfW: number,
  halfL: number,
  yMid: number,
  roofY: number,
  out: [number, number, number],
  n: [number, number, number],
): void {
  if (zone >= BODY_SECTORS) {
    out[0] = 0;
    out[1] = zone === ZONE_ROOF ? roofY : 0.05;
    out[2] = 0;
    n[0] = 0;
    n[1] = zone === ZONE_ROOF ? 1 : -1;
    n[2] = 0;
    return;
  }
  const a = (zone * Math.PI) / 4;
  const dx = Math.sin(a);
  const dz = Math.cos(a);
  const k = Math.min(
    Math.abs(dx) > 1e-6 ? halfW / Math.abs(dx) : Infinity,
    Math.abs(dz) > 1e-6 ? halfL / Math.abs(dz) : Infinity,
  );
  out[0] = dx * k;
  out[1] = yMid;
  out[2] = dz * k;
  n[0] = dx;
  n[1] = 0.3;
  n[2] = dz;
}

/** The unit horizontal direction (car frame) a zone faces: the way parts of that zone leave. */
export function zoneDirection(zone: number, out: [number, number]): void {
  if (zone >= BODY_SECTORS) {
    out[0] = 0;
    out[1] = -1;
    return;
  }
  const a = (zone * Math.PI) / 4;
  out[0] = Math.sin(a);
  out[1] = Math.cos(a);
}

/** The zone among a part's zones with the highest level in `levels` (the side that was hit). */
export function struckZone(def: PartDef, levels: ArrayLike<number>): number {
  let best: number = def.zones[0]!;
  let bl = -1;
  for (const z of def.zones) {
    const l = levels[z] as number;
    if (l > bl) {
      bl = l;
      best = z;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------------- scraping bumper

/** Speed (m/s) above which a bumper that hangs by one end drags sparks off the road. */
export const SCRAPE_MIN_SPEED = 9;
/** Seconds between two spark bursts of one dragging bumper. */
export const SCRAPE_GAP_S = 0.14;

const BUMPER_F = PARTS.find((p) => p.id === "bumperF")!;
const BUMPER_R = PARTS.find((p) => p.id === "bumperR")!;

/**
 * Which bumpers drag: bit 0 the front, bit 1 the rear (a bumper "hangs" from its `hang` level up to the level it is gone).
 * Nothing unless the car is on the ground, not wrecked, and above `SCRAPE_MIN_SPEED`.
 */
export function scrapingBumpers(bits: number, speed: number, grounded: boolean, wrecked: boolean): number {
  if (!grounded || wrecked || speed < SCRAPE_MIN_SPEED) return 0;
  unpackLevels(bits, lvA);
  let m = 0;
  const lf = partLevelOf(BUMPER_F, lvA);
  if (BUMPER_F.hang !== null && BUMPER_F.gone !== null && lf >= BUMPER_F.hang && lf < BUMPER_F.gone) m |= 1;
  const lr = partLevelOf(BUMPER_R, lvA);
  if (BUMPER_R.hang !== null && BUMPER_R.gone !== null && lr >= BUMPER_R.hang && lr < BUMPER_R.gone) m |= 2;
  return m;
}
