// Rockfall (docs/PLAN-v31-maps.md section 3): boulders fall from a cliff onto the road. Pure and deterministic: a FALL is a
// plan (the boulders' arcs, drawn from a seed), its state at any time is a function of the seconds since it began, so the sim,
// the server and the clients agree without sending positions. DOM-, Babylon- and Havok-free.
//
// A fall's phases (per boulder): `pending` (rumble: dust, the landing reticle on the road) -> `flight` (a ballistic arc from
// the cliff edge, contact wrecks a car) -> `rest` (a static obstacle for `restS`, shatterable: 150 HP) -> `sink` (crumbles away,
// look only) -> `gone`. A fall begins by the zone's schedule (cycle n of `schedule`, from the world seed) or by a blast near the
// cliff (`triggerByBlast`, server-authoritative: the replica gets it in the snapshot's `rocks` list).
import { TUNING } from "../config/tuning";
import type { EventSchedule, RockfallZoneSpec } from "../maps/types";
import { cycleAt, cycleStartS, hash01, hash32, hashString, makePath, pathAt } from "./worldEventMath";
import type { PathPos, PathSamples } from "./worldEventMath";

const DT = (): number => TUNING.sim.fixedDt;

export interface RockResolveContext {
  locate(distance: number, lateral: number): { x: number; y: number; z: number; heading: number };
  halfWidthAt(distance: number): number;
}

export interface RockZone {
  spec: RockfallZoneSpec;
  index: number;
  id: string;
  salt: number;
  cliff: PathSamples;
  roadFrom: number;
  roadTo: number;
  count: number;
  sizeLo: number;
  sizeHi: number;
  restS: number;
  rumbleS: number;
  schedule: EventSchedule | null;
  triggerByBlast: boolean;
  /** Seconds from a fall's start to its last boulder being gone (the longest possible). */
  spanS: number;
  ctx: RockResolveContext;
}

/** Size buckets (the collision shapes are pooled per bucket). */
export const ROCK_BUCKETS = 3;

export function resolveRockZone(spec: RockfallZoneSpec, index: number, ctx: RockResolveContext): RockZone {
  const R = TUNING.world.rockfall;
  const count = Math.max(1, Math.min(12, Math.floor(spec.count ?? R.count)));
  const [lo, hi] = spec.sizeM ?? [R.sizeM[0]!, R.sizeM[1]!];
  const rumbleS = spec.rumbleS ?? R.rumbleS;
  const restS = spec.restS ?? R.restS;
  const z: RockZone = {
    spec,
    index,
    id: spec.id,
    salt: hashString(spec.id),
    cliff: makePath(spec.cliff.map((p) => ({ x: p.x, y: p.y, z: p.z }))),
    roadFrom: spec.road.from,
    roadTo: spec.road.to,
    count,
    sizeLo: lo,
    sizeHi: hi,
    restS,
    rumbleS,
    schedule: spec.schedule === "none" ? null : spec.schedule,
    triggerByBlast: spec.triggerByBlast === true,
    spanS: 0,
    ctx,
  };
  z.spanS = rumbleS + count * R.staggerS + R.maxFlightS + restS + R.sinkS;
  return z;
}

/** `null` when the zone's schedule is sound (a whole fall fits in one period with the jitter). */
export function rockScheduleProblem(z: RockZone): string | null {
  if (!z.schedule) return null;
  const need = z.spanS + 2 * z.schedule.jitterS;
  return z.schedule.periodS > need ? null : `${z.id}: period ${z.schedule.periodS}s must exceed ${need.toFixed(2)}s (a whole fall + 2 x jitter)`;
}

export interface Boulder {
  /** Cliff start (centre), landing centre. */
  x0: number;
  y0: number;
  z0: number;
  x1: number;
  y1: number;
  z1: number;
  r: number;
  /** 0 .. ROCK_BUCKETS - 1: the collision shape pool. */
  bucket: number;
  /** Seconds from the fall's start: leaves the cliff, flight time, lands, stops resting, gone. */
  tLeave: number;
  T: number;
  g: number;
  tLand: number;
  tRestEnd: number;
  tGone: number;
  vx: number;
  vz: number;
  /** Direction of the visual spin (+-1) and the landing yaw. */
  spin: number;
}

export interface FallPlan {
  /** "zone:startTick" */
  key: string;
  zone: number;
  startTick: number;
  startS: number;
  /** Car index credited (blast-triggered), -1 = nobody (scheduled). */
  owner: number;
  triggered: boolean;
  fseed: number;
  /** Shattered boulders (bit i). */
  mask: number;
  /** Damage taken per boulder (HP). */
  hp: Float32Array;
  boulders: Boulder[];
}

export function fallKey(zone: number, startTick: number): string {
  return `${zone}:${startTick}`;
}

const POS: PathPos = { x: 0, y: 0, z: 0, agl: 0, tx: 0, tz: 0 };

/** The plan of the fall that begins at `startTick` in `zone` (pure: the same on every machine). */
export function buildFall(z: RockZone, worldSeed: number, startTick: number, owner: number, triggered: boolean): FallPlan {
  const R = TUNING.world.rockfall;
  const fseed = hash32(worldSeed, z.salt, startTick);
  const g = -TUNING.sim.gravity;
  const boulders: Boulder[] = [];
  const spread = R.roadSpreadFrac;
  for (let i = 0; i < z.count; i++) {
    const cs = hash01(fseed, i, 1) * z.cliff.length;
    pathAt(z.cliff, cs, POS);
    const d = z.roadFrom + hash01(fseed, i, 2) * (z.roadTo - z.roadFrom);
    const lat = (hash01(fseed, i, 3) * 2 - 1) * z.ctx.halfWidthAt(d) * spread;
    const land = z.ctx.locate(d, lat);
    const bucket = Math.min(ROCK_BUCKETS - 1, Math.floor(hash01(fseed, i, 4) * ROCK_BUCKETS));
    const r = z.sizeLo + ((z.sizeHi - z.sizeLo) * bucket) / Math.max(1, ROCK_BUCKETS - 1);
    const y1 = land.y + r * 0.8;
    const drop = Math.max(2, POS.y - y1);
    const T = Math.min(R.maxFlightS, Math.max(R.fallMinS, Math.sqrt((2 * drop) / g)));
    const tLeave = z.rumbleS + i * R.staggerS + hash01(fseed, i, 5) * 0.12;
    const tLand = tLeave + T;
    boulders.push({
      x0: POS.x,
      y0: POS.y,
      z0: POS.z,
      x1: land.x,
      y1,
      z1: land.z,
      r,
      bucket,
      tLeave,
      T,
      g: (2 * (POS.y - y1)) / (T * T),
      tLand,
      tRestEnd: tLand + z.restS,
      tGone: tLand + z.restS + R.sinkS,
      vx: (land.x - POS.x) / T,
      vz: (land.z - POS.z) / T,
      spin: hash01(fseed, i, 6) < 0.5 ? -1 : 1,
    });
  }
  return {
    key: fallKey(z.index, startTick),
    zone: z.index,
    startTick,
    startS: startTick * DT(),
    owner,
    triggered,
    fseed,
    mask: 0,
    hp: new Float32Array(z.count),
    boulders,
  };
}

export type RockPhase = "pending" | "flight" | "rest" | "sink" | "gone";

export interface RockState {
  phase: RockPhase;
  x: number;
  y: number;
  z: number;
  r: number;
  /** Seconds the phase has run. */
  age: number;
  /** Rotation about the rolling axis (radians): the visual tumble. */
  rot: number;
}

export function newRockState(): RockState {
  return { phase: "gone", x: 0, y: 0, z: 0, r: 0, age: 0, rot: 0 };
}

/** The state of boulder `b` (broken: `shattered`) `u` seconds after the fall started. */
export function rockAt(b: Boulder, u: number, shattered: boolean, out: RockState): RockState {
  out.r = b.r;
  if (shattered) {
    out.phase = "gone";
    return out;
  }
  if (u < b.tLeave) {
    out.phase = "pending";
    out.x = b.x0;
    out.y = b.y0;
    out.z = b.z0;
    out.age = u;
    out.rot = 0;
  } else if (u < b.tLand) {
    const k = u - b.tLeave;
    out.phase = "flight";
    out.x = b.x0 + b.vx * k;
    out.z = b.z0 + b.vz * k;
    out.y = b.y0 - 0.5 * b.g * k * k;
    out.age = k;
    out.rot = b.spin * k * 3.2;
  } else if (u < b.tRestEnd) {
    out.phase = "rest";
    out.x = b.x1;
    out.y = b.y1;
    out.z = b.z1;
    out.age = u - b.tLand;
    out.rot = b.spin * b.T * 3.2;
  } else if (u < b.tGone) {
    const k = (u - b.tRestEnd) / (b.tGone - b.tRestEnd);
    out.phase = "sink";
    out.x = b.x1;
    out.z = b.z1;
    out.y = b.y1 - b.r * 1.6 * k * k;
    out.age = u - b.tRestEnd;
    out.rot = b.spin * b.T * 3.2;
  } else out.phase = "gone";
  return out;
}

/** Flight speed (m/s) of a boulder in flight at `k` seconds after leaving: for the lethal test (always above the wreck speed). */
export function rockSpeed(b: Boulder, k: number): number {
  return Math.hypot(b.vx, b.vz, b.g * k);
}

/** Sphere (centre c, radius r) against a car's footprint box (heading, half extents, centre height, half height). */
export function sphereHitsCar(
  cx: number,
  cy: number,
  cz: number,
  r: number,
  carX: number,
  carY: number,
  carZ: number,
  heading: number,
  halfW: number,
  halfL: number,
  halfH: number,
): boolean {
  const dx = cx - carX;
  const dz = cz - carZ;
  const sn = Math.sin(heading);
  const cs = Math.cos(heading);
  // car frame: along = (sn, cs), across = (cs, -sn)
  const along = dx * sn + dz * cs;
  const across = dx * cs - dz * sn;
  const qa = Math.max(-halfL, Math.min(halfL, along));
  const qc = Math.max(-halfW, Math.min(halfW, across));
  const qy = Math.max(-halfH, Math.min(halfH, cy - carY));
  const ex = along - qa;
  const ec = across - qc;
  const ey = cy - carY - qy;
  return ex * ex + ec * ec + ey * ey <= r * r;
}

/** Seconds after a fall's start the rumble ends (the first boulder may leave). */
export function rumbleEndS(z: RockZone): number {
  return z.rumbleS;
}

// ------------------------------------------------------------------------------------------------ live falls

/** One fall in the replication list `rocks` (`NetRock`): zone, start tick, credited car, shattered mask. */
export type NetRockEntry = [zone: number, startTick: number, owner: number, mask: number];

/**
 * The falls of a race: scheduled ones (materialised from the seed when their time comes) and blast-triggered ones. The
 * authoritative sim and every replica run the same object; the replica's triggered falls and masks come from the snapshot.
 */
export class RockfallSim {
  /** Live plans (a fall stays until every boulder is gone). */
  readonly falls: FallPlan[] = [];
  private readonly byKey = new Map<string, FallPlan>();
  /** The masks of falls that are not (yet) live: kept for a replica that learns of a mask before the schedule reaches the fall. */
  private readonly pendingMask = new Map<string, number>();
  /** Per zone: the tick before which a blast does not trigger it again. */
  private readonly lockUntil: number[] = [];

  constructor(
    readonly zones: readonly RockZone[],
    readonly worldSeed: number,
  ) {
    for (let i = 0; i < zones.length; i++) this.lockUntil.push(-1);
  }

  get active(): boolean {
    return this.zones.length > 0;
  }

  /** Makes every scheduled fall that is live at `tick` a plan, and drops finished ones. Cheap: once per tick. */
  update(tick: number): void {
    const t = tick * DT();
    for (const z of this.zones) {
      if (!z.schedule) continue;
      const n = cycleAt(z.schedule, this.worldSeed, z.salt, t, 0, z.spanS, 0);
      if (n < 0) continue;
      const startTick = Math.round(cycleStartS(z.schedule, this.worldSeed, z.salt, n) / DT());
      this.ensure(z, startTick, -1, false);
    }
    for (let i = this.falls.length - 1; i >= 0; i--) {
      const f = this.falls[i]!;
      const z = this.zones[f.zone]!;
      if (t - f.startS > z.spanS + 1) {
        this.falls.splice(i, 1);
        this.byKey.delete(f.key);
      }
    }
  }

  private ensure(z: RockZone, startTick: number, owner: number, triggered: boolean): FallPlan {
    const key = fallKey(z.index, startTick);
    let f = this.byKey.get(key);
    if (f) return f;
    f = buildFall(z, this.worldSeed, startTick, owner, triggered);
    const m = this.pendingMask.get(key);
    if (m !== undefined) {
      f.mask = m;
      this.pendingMask.delete(key);
    }
    this.falls.push(f);
    this.byKey.set(key, f);
    return f;
  }

  /** A blast at (x, z, y) near a `triggerByBlast` cliff starts a fall now. Returns the new fall, or null (no zone near, or locked). */
  blast(x: number, y: number, z: number, tick: number, owner: number): FallPlan | null {
    const R = TUNING.world.rockfall;
    let out: FallPlan | null = null;
    for (const zone of this.zones) {
      if (!zone.triggerByBlast || tick < this.lockUntil[zone.index]!) continue;
      if (!blastNearCliff(zone, x, y, z, R.blastRadiusM)) continue;
      this.lockUntil[zone.index] = tick + Math.round(R.retriggerS / DT());
      out = this.ensure(zone, tick, owner, true);
    }
    return out;
  }

  /** Damage (HP) to boulder `i` of fall `f`, resting only. Returns true when it shattered with this. */
  damage(f: FallPlan, i: number, hp: number, tick: number): boolean {
    const b = f.boulders[i];
    if (!b || (f.mask & (1 << i)) !== 0) return false;
    const u = tick * DT() - f.startS;
    if (u < b.tLand || u >= b.tRestEnd) return false;
    f.hp[i] = f.hp[i]! + hp;
    if (f.hp[i]! >= TUNING.world.rockfall.boulderHp) {
      f.mask |= 1 << i;
      return true;
    }
    return false;
  }

  /** The wire list: triggered falls and any fall with a shattered boulder. */
  net(): NetRockEntry[] {
    const out: NetRockEntry[] = [];
    for (const f of this.falls) if (f.triggered || f.mask !== 0) out.push([f.zone, f.startTick, f.owner, f.mask]);
    return out;
  }

  /** Replica: take the server's list (triggered falls appear, masks are set, a triggered fall the server no longer lists is dropped). */
  setAll(list: readonly NetRockEntry[]): void {
    const seen = new Set<string>();
    for (const [zone, startTick, owner, mask] of list) {
      const z = this.zones[zone];
      if (!z) continue;
      const key = fallKey(zone, startTick);
      seen.add(key);
      const f = this.byKey.get(key);
      if (f) {
        f.mask = mask;
        if (owner >= 0) f.owner = owner;
      } else if (this.isScheduledStart(z, startTick)) this.pendingMask.set(key, mask);
      else {
        const nf = this.ensure(z, startTick, owner, true);
        nf.mask = mask;
      }
    }
    for (let i = this.falls.length - 1; i >= 0; i--) {
      const f = this.falls[i]!;
      if (f.triggered && !seen.has(f.key)) {
        this.falls.splice(i, 1);
        this.byKey.delete(f.key);
      }
    }
  }

  private isScheduledStart(z: RockZone, startTick: number): boolean {
    if (!z.schedule) return false;
    const t = startTick * DT();
    const n = cycleAt(z.schedule, this.worldSeed, z.salt, t, 0, 0.5, 0.5);
    return n >= 0 && Math.round(cycleStartS(z.schedule, this.worldSeed, z.salt, n) / DT()) === startTick;
  }

  /** Offline restart: nothing live, nothing locked. */
  clear(): void {
    this.falls.length = 0;
    this.byKey.clear();
    this.pendingMask.clear();
    for (let i = 0; i < this.lockUntil.length; i++) this.lockUntil[i] = -1;
  }

  /** Debug: starts a fall of zone `zone` at `tick` (a scheduled-looking one, no owner). */
  force(zone: number, tick: number): FallPlan | null {
    const z = this.zones[zone];
    if (!z) return null;
    return this.ensure(z, tick, -1, true);
  }
}

/** Is a blast at (x, y, z) within `radius` of the cliff polyline (xz distance) and not far below its top? */
export function blastNearCliff(z: RockZone, x: number, y: number, zz: number, radius: number): boolean {
  const p = z.cliff;
  for (let i = 1; i < p.n; i++) {
    const ax = p.x[i - 1]!;
    const az = p.z[i - 1]!;
    const dx = p.x[i]! - ax;
    const dz = p.z[i]! - az;
    const l2 = dx * dx + dz * dz;
    const f = l2 > 1e-12 ? Math.min(1, Math.max(0, ((x - ax) * dx + (zz - az) * dz) / l2)) : 0;
    const ex = x - ax - dx * f;
    const ez = zz - az - dz * f;
    const cy = p.y[i - 1]! + (p.y[i]! - p.y[i - 1]!) * f;
    if (ex * ex + ez * ez <= radius * radius && y <= cy + radius) return true;
  }
  return false;
}

/** The zone-level phase for the HUD at `tick`: "rumble" while a fall's rumble runs (with the seconds left), "fall" while a boulder is in the air. */
export function zoneWarning(sim: RockfallSim, zone: number, tick: number): { phase: "none" | "rumble" | "fall"; toFallS: number } {
  const t = tick * DT();
  let best: { phase: "none" | "rumble" | "fall"; toFallS: number } = { phase: "none", toFallS: Infinity };
  for (const f of sim.falls) {
    if (f.zone !== zone) continue;
    const u = t - f.startS;
    if (u < 0) continue;
    for (let i = 0; i < f.boulders.length; i++) {
      if ((f.mask & (1 << i)) !== 0) continue;
      const b = f.boulders[i]!;
      if (u < b.tLeave) {
        const s = b.tLeave - u;
        if (best.phase !== "fall" && s < best.toFallS) best = { phase: "rumble", toFallS: s };
      } else if (u < b.tLand) best = { phase: "fall", toFallS: 0 };
    }
  }
  return best;
}
