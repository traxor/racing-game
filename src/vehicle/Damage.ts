// Damage: pure car health logic (no Babylon, no DOM). The Car owns one CarHealth and feeds it the
// per-tick chassis velocity change, water depth and missile hits; everything is sim time.
// Two layers: the HP pool (wreck at 0) and per-part damage (DAMAGE_PARTS) that the same hits spread over the
// zones they struck; the parts drive the handling (handlingMods) and the HUD diagram. A destroyed engine also wrecks.
import { TUNING } from "../config/tuning";
import type { ItemId } from "../types";
import type { HealthState } from "./CarState";
import type { IceHoleQuery, IceHoles } from "../race/IceHoles";
import { BODY_MAX, BODY_ZONE_COUNT, ZONE_ROOF, ZONE_UNDERBODY, bodyLevel, zoneWeights } from "./bodyDamage";

/** What a car needs from the world: the map's water level and the ground height under a point. */
export interface CarEnvironment {
  /** Water surface height, undefined on maps without water. */
  waterLevel?: number;
  /** The map's terrain surface: "alpine" makes off-road deep snow (TUNING.car.snow). */
  surface?: string;
  /** Ground height at (x, z). `nearY` picks the surface nearest to that height on a crossover. */
  groundHeight(x: number, z: number, nearY?: number): number;
  /** Rain maps (v31 WP5): the road's wetness 0..1 at the car's tick (a pure function of the map and the race time). Absent: dry. */
  wetness?(): number;
  /** v31 WP4a: the surface a course phase set under (x, z) (grip side: ice / wet / puddle / asphalt), null = what the ray hit. */
  phaseSurface?(x: number, z: number): "asphalt" | "ice" | "wet" | "puddle" | null;
  /** Frozen-lake maps: the session's ice holes (docs/PLAN-v8-snow.md WP2b). Absent: nothing here ever breaks. */
  ice?: {
    holes: IceHoles;
    /** The sim tick the car is in (fractional on a replica). */
    tick(): number;
    /** The wheel rays' view of the holes. */
    query: IceHoleQuery;
  };
}

/**
 * Crash size of one tick, m/s: how much the velocity changed, counting a bounce back off a wall as the stop
 * it is. Split the change into the speed lost/gained and the sideways turn of the velocity direction
 * (|dv| would also count the rebound, so a wall hit would cost more than the same hit into soft ground).
 * Pure vector maths on {x, y, z} so it stays DOM/Babylon-free; `scratch` avoids allocating.
 */
export function impactDv(
  prev: { x: number; y: number; z: number },
  cur: { x: number; y: number; z: number },
  scratch: { x: number; y: number; z: number },
): number {
  const dx = cur.x - prev.x;
  const dy = cur.y - prev.y;
  const dz = cur.z - prev.z;
  const p = Math.hypot(prev.x, prev.y, prev.z);
  if (p < 0.5) return Math.hypot(dx, dy, dz);
  const c = Math.hypot(cur.x, cur.y, cur.z);
  // component of dv along the previous heading, then what is left over (the direction change)
  const along = (dx * prev.x + dy * prev.y + dz * prev.z) / p;
  scratch.x = dx - (along * prev.x) / p;
  scratch.y = dy - (along * prev.y) / p;
  scratch.z = dz - (along * prev.z) / p;
  return Math.hypot(c - p, scratch.x, scratch.y, scratch.z);
}

/** HP lost for a velocity change of `dv` m/s in one tick (0 below the impact threshold). */
export function impactDamage(dv: number): number {
  const D = TUNING.damage;
  return dv > D.impactThreshold ? (dv - D.impactThreshold) * D.impactScale : 0;
}

/**
 * The crash limits (TUNING.damage.crash), pure: of a crash tick worth `hp` (before armour) at size `dv`, how much the car
 * takes. `spent` = hit points already taken in the current crash window (one budget of crash.maxHp); a crash below
 * crash.hardDv cannot take `health` below crash.softFloorHp (with `armor`, so the floor holds after armour).
 */
export function crashLimit(hp: number, dv: number, health: number, armor: number, spent: number): number {
  const C = TUNING.damage.crash;
  let out = Math.min(hp, Math.max(0, C.maxHp - spent));
  if (dv < C.hardDv) out = Math.min(out, Math.max(0, (health - C.softFloorHp) / Math.max(1e-6, armor)));
  return Math.max(0, out);
}

/** The ramp landing grace's state (CarHealth carries these fields; HealthState saves them). */
export interface RampGraceState {
  /** The last tick with a wheel grounded had one on a ramp. */
  rampTouch: boolean;
  /** In the air after leaving a ramp (not landed yet). */
  rampAir: boolean;
  /** Seconds of landing grace left after the touchdown (0 = none). */
  rampGraceLeft: number;
}

/** The ramp grace numbers (CarSpec.air). */
export interface RampGraceSpec {
  readonly landingGraceDv: number;
  readonly landingGraceSeconds: number;
}

/** The grace covers this tick's crash: in a ramp flight, or within landingGraceSeconds of its touchdown. */
export function rampGraceActive(s: Readonly<RampGraceState>): boolean {
  return s.rampAir || s.rampGraceLeft > 0;
}

/**
 * Crash hit points after the ramp landing grace: a landing within the design drop (dv <= `graceDv`) on the road costs
 * nothing while the grace is active; overshooting (dv above it) or landing off the road (or on the chassis, no wheel
 * grounded) pays the full `hp`.
 */
export function rampGraceHp(hp: number, dv: number, offRoad: boolean, active: boolean, graceDv: number): number {
  return active && !offRoad && dv <= graceDv ? 0 : hp;
}

const graceCountdown = (left: number, dt: number): number => (left - dt > 1e-9 ? left - dt : 0);

/**
 * Per tick after the impact check: `grounded` = wheels grounded this tick, `onRamp` = one of them is on a ramp body.
 * Leaving a ramp (grounded on it, then no wheel grounded) starts the flight; the first touchdown starts
 * `graceSeconds` of landing grace, which then counts down (also through a bounce).
 */
export function stepRampGrace(
  s: RampGraceState,
  grounded: number,
  onRamp: boolean,
  dt: number,
  graceSeconds: number,
): void {
  if (grounded > 0) {
    if (s.rampAir) {
      s.rampAir = false;
      s.rampGraceLeft = graceSeconds;
    } else if (s.rampGraceLeft > 0) s.rampGraceLeft = graceCountdown(s.rampGraceLeft, dt);
    s.rampTouch = onRamp;
  } else {
    if (s.rampTouch) {
      s.rampAir = true;
      s.rampTouch = false;
    } else if (s.rampGraceLeft > 0) s.rampGraceLeft = graceCountdown(s.rampGraceLeft, dt);
  }
}

/** 0 until the water is deeper than dragStart, then min(depth, 1): scales speed decay and engine fade. */
export function waterBog(depth: number): number {
  return depth > TUNING.damage.water.dragStart ? Math.min(depth, 1) : 0;
}

// ------------------------------------------------------------------ per-part damage
/** Damage zones, in state/wire order. 0..3 follow the wheel order (0,1 front; even = left). */
export const DAMAGE_PARTS = ["fl", "fr", "rl", "rr", "front", "rear", "engine"] as const;
export type DamagePart = (typeof DAMAGE_PARTS)[number];
export const PART_COUNT = DAMAGE_PARTS.length;
export const PART_FRONT = 4;
export const PART_REAR = 5;
export const PART_ENGINE = 6;
/** Part damage is a percentage, 0 (intact) .. 100 (destroyed). */
export const PART_MAX = 100;

/** Index of a part name, or -1. */
export function partIndex(name: string): number {
  return (DAMAGE_PARTS as readonly string[]).indexOf(name);
}

/** Part damage as a named record (debug snapshots). */
export function partsRecord(parts: readonly number[]): Record<DamagePart, number> {
  const r = {} as Record<DamagePart, number>;
  for (let i = 0; i < PART_COUNT; i++) r[DAMAGE_PARTS[i]!] = parts[i] ?? 0;
  return r;
}

/**
 * Share of a hit each part takes when struck from `angleDeg` in the car frame (0 = front, 90 = right, 180 = rear,
 * -90/270 = left): a linear blend between the rows of TUNING.damage.parts.hitTable (one per 45 degrees), so there is no
 * jump between sectors. Writes PART_COUNT weights (summing to 1) into `out`.
 */
export function hitWeights(angleDeg: number, out: number[]): number[] {
  const table = TUNING.damage.parts.hitTable;
  let a = angleDeg % 360;
  if (a < 0) a += 360;
  const s = a / 45;
  const i0 = Math.floor(s) % 8;
  const i1 = (i0 + 1) % 8;
  const t = s - Math.floor(s);
  const r0 = table[i0]!;
  const r1 = table[i1]!;
  let sum = 0;
  for (let k = 0; k < PART_COUNT; k++) {
    out[k] = r0[k]! + (r1[k]! - r0[k]!) * t;
    sum += out[k]!;
  }
  if (sum > 0) for (let k = 0; k < PART_COUNT; k++) out[k]! /= sum;
  return out;
}

/** Weights of a hit from below (hard landing, bottoming out): the four wheels evenly. */
export function belowWeights(out: number[]): number[] {
  for (let k = 0; k < PART_COUNT; k++) out[k] = k < 4 ? 0.25 : 0;
  return out;
}

/**
 * Direction a hit came from, in degrees in the car frame (see hitWeights), from a car-local point or direction
 * (x = right, z = forward). `halfW`/`halfL` normalise a contact point by the box half extents (a corner reads 45
 * degrees); pass 1, 1 for a pure direction.
 */
export function hitAngle(x: number, z: number, halfW = 1, halfL = 1): number {
  return (Math.atan2(x / halfW, z / halfL) * 180) / Math.PI;
}

/** Handling multipliers from part damage (see TUNING.damage.parts). Neutral = no damage. */
export interface DamageMods {
  /** x lateral grip and mu per wheel. */
  wheelGrip: [number, number, number, number];
  /** Extra rolling drag per wheel, in multiples of that wheel's load (pulls the car toward a damaged wheel). */
  wheelDrag: [number, number, number, number];
  /** Steering offset as a fraction of the current max steer angle (+ = right): a bent front wheel pulls. */
  steerBias: number;
  /** Amplitude of the deterministic steering wobble, fraction of the max steer angle. */
  steerWobble: number;
  steerSpeed: number;
  steerAngle: number;
  rearGrip: number;
  rearMu: number;
  /** x engine force (engine and rear traction). */
  drive: number;
  /** x top speed. */
  topSpeed: number;
  boostForce: number;
  boostMax: number;
}

export function neutralMods(): DamageMods {
  return {
    wheelGrip: [1, 1, 1, 1],
    wheelDrag: [0, 0, 0, 0],
    steerBias: 0,
    steerWobble: 0,
    steerSpeed: 1,
    steerAngle: 1,
    rearGrip: 1,
    rearMu: 1,
    drive: 1,
    topSpeed: 1,
    boostForce: 1,
    boostMax: 1,
  };
}

export const NEUTRAL_MODS: Readonly<DamageMods> = Object.freeze(neutralMods());

/** Fills `out` from part damage (0..100 each). Every effect is linear in damage and capped at its full-damage value. */
export function handlingMods(parts: readonly number[], out: DamageMods = neutralMods()): DamageMods {
  const P = TUNING.damage.parts;
  const d = (i: number): number => Math.min(Math.max((parts[i] ?? 0) / PART_MAX, 0), 1);
  for (let i = 0; i < 4; i++) {
    out.wheelGrip[i] = 1 - P.wheelGripLoss * d(i);
    out.wheelDrag[i] = P.wheelDrag * d(i);
  }
  out.steerBias = P.frontWheelPull * (d(1) - d(0));
  out.steerWobble = P.frontWheelWobble * Math.max(d(0), d(1));
  const front = d(PART_FRONT);
  const rear = d(PART_REAR);
  const engine = d(PART_ENGINE);
  out.steerSpeed = 1 - P.frontSteerSpeedLoss * front;
  out.steerAngle = 1 - P.frontSteerAngleLoss * front;
  out.rearGrip = 1 - P.rearGripLoss * rear;
  out.rearMu = 1 - P.rearMuLoss * rear;
  out.drive = (1 - P.engineDriveLoss * engine) * (1 - P.rearTractionLoss * rear);
  out.topSpeed = 1 - P.engineTopSpeedLoss * engine;
  out.boostForce = 1 - P.engineBoostLoss * engine;
  out.boostMax = 1 - P.engineBoostMaxLoss * engine;
  return out;
}

/**
 * The roof landing of a knocked car (pure). `air` = the knock has had the car airborne so far; `done` = already paid.
 * Returns the new `air` and whether this tick pays: it touches down (`touching`, not `airborne`) after being in the
 * air with the body up vector below `roofUpY` (on its roof or side).
 */
export function roofLanding(
  air: boolean,
  done: boolean,
  upY: number,
  airborne: boolean,
  touching: boolean,
  roofUpY: number,
): { air: boolean; hit: boolean } {
  if (airborne) return { air: true, hit: false };
  return { air, hit: air && !done && touching && upY < roofUpY };
}

/** Per-class health numbers (CarSpec.damage). */
export interface HealthSpec {
  maxHealth: number;
  /** Multiplies all incoming HP loss. */
  armor: number;
  /** Multiplies part-damage gains. */
  partResist: number;
}

/** What kind of hit: drives the extras the car adds (a missile knocks the car about and starts the crash grace). */
/** "missile": big blast (knock-up, crash-damage grace); "rocket": small blast (dart, hornet: an impulse only); "bullet": a gatling round (a nudge); "crash". */
export type HitKind = "missile" | "rocket" | "crash" | "bullet" | "world";
/** "world" (v31): a train, aircraft, falling boulder ... (race/WorldEvents.ts): wrecks the car, no shield sector applies; credited only for a blast-triggered boulder (the shooter). Only the wreck rule below reads it. */

/** One hit on a car, from any source (the single entry point: CarHealth.applyHit / Car.applyHit). */
export interface HitSpec {
  /** Hit points of damage before shields and armour. */
  hp: number;
  /** Where it came from in the car frame, degrees: 0 front, 90 right, 180 rear, -90 left. */
  fromAngleDeg: number;
  kind: HitKind;
  /** Part damage gain (TUNING.damage.parts.hitGain for crashes, missileGain, ...). */
  partGain: number;
  /** A hit from below (hard landing): no shield sector applies, the four wheels share it. */
  below?: boolean;
  /** A hit from straight above (the Skyhammer's direct hit, v26): bumper shield sectors do not intercept it. */
  fromAbove?: boolean;
  /** v35: a roof landing (a knocked car touching down on its roof; also `below`): the body damage goes to the roof zone, not the underbody. */
  roof?: boolean;
  /** v35: dents no body zone (the chain wrap: its damage shows on the wheels, not as a dent). */
  noDent?: boolean;
  /** Index of the car credited with the hit (-1 / undefined = the world: crashes, debug). */
  source?: number;
  /** The weapon that caused it (the per-weapon stats; HitKind lumps several weapons together). */
  item?: ItemId;
}

/** What one `applyHit` did: `lost` = health actually removed (armour and the clamp at 0 applied), `absorbed` = what the shields took. */
export interface HitResult {
  lost: number;
  absorbed: number;
}

/** One health loss of a car, with who caused it (CarHealth.damageEvents; the session's ledger and presentation read them). */
export interface DamageEvent {
  /** Credited car index, -1 = the world (crashes, deep water, barriers). May equal the target (own mine). */
  source: number;
  item?: ItemId;
  lost: number;
  absorbed: number;
  kind: HitKind | "spikes" | "water" | "fall";
  /** This event took the car to a wreck (0 HP or a destroyed engine). */
  wrecked: boolean;
  /** The target was spawn-protected (v28): nothing was lost (`lost` and `absorbed` are 0). No ledger credit, no KO; the damage numbers may show IMMUNE. */
  immune?: boolean;
}

export class CarHealth implements RampGraceState {
  health: number;
  /**
   * Shield hook (set by Car from its loadout): given the hit's angle and hit points, returns the hit points left after
   * the shields covering that angle absorbed what they could. null = no shields.
   */
  absorb: ((fromAngleDeg: number, hp: number) => number) | null = null;
  private readonly maxHealth: number;
  private armor: number;
  private readonly partResist: number;
  wrecked = false;
  /** Spawn protection (v28): seconds left after a wreck respawn (TUNING.respawn.protectS), 0 = none. While > 0 nothing removes HP or parts. */
  protectLeft = 0;
  /** Seconds of the wreck left (sim time). */
  wreckLeft = 0;
  /**
   * v35 body damage per zone (bodyDamage.ts BODY_ZONES order), 0..100: presentation only, never read by handling. Fed by
   * `dent` from the health a hit really cost; cleared by reset() and the repair kit.
   */
  readonly body: number[] = new Array<number>(BODY_ZONE_COUNT).fill(0);
  private readonly bodyW: number[] = new Array<number>(BODY_ZONE_COUNT).fill(0);
  /** Ticks for which the impact check is skipped (teleport, missile impulse). */
  skipImpact = 0;
  /** Seconds of crash-damage grace left after a missile hit (0 = none): the tumble is not a second crash. */
  knockLeft = 0;
  /** Seconds the car has sat settled (4 wheels grounded, upright) during that grace. */
  knockCalm = 0;
  /** The car (index, -1 = none) and weapon whose blast started the running knock: crashes and the roof landing inside it are credited to them. */
  knockSource = -1;
  knockItem: ItemId | undefined = undefined;
  /** This knock has had the car airborne (the roof landing needs a touchdown), and the roof landing was paid. */
  knockAir = false;
  roofDone = false;
  /** Knock slide: seconds of grip recovery left (only counts down while the wheels touch the ground), its full length and the lateral grip multiplier it starts at. */
  slideLeft = 0;
  slideTotal = 0;
  slideMin = 1;
  /** Chain wrap (v23): seconds left, the steering clamp (+- on the -1..1 input) and the lateral grip multiplier while it lasts. */
  wrapLeft = 0;
  wrapSteer = 1;
  wrapGrip = 1;
  /** Ramp landing grace (see stepRampGrace / rampGraceHp). */
  rampTouch = false;
  rampAir = false;
  rampGraceLeft = 0;
  private readonly grace: RampGraceSpec;
  /** Crash budget window (crashLimit): hit points taken in the current window, and ticks left in it. */
  crashHp = 0;
  crashTicks = 0;
  /** Largest single-tick dv seen since the last reset (diagnostics). */
  peakDv = 0;
  /** Damage per part (DAMAGE_PARTS order), 0..PART_MAX. */
  readonly parts: number[] = new Array<number>(PART_COUNT).fill(0);
  private readonly wTmp: number[] = new Array<number>(PART_COUNT).fill(0);
  /**
   * Health losses since the last drain (sim only). Entries are pooled and reused: no allocation per hit, and an entry
   * is only valid until the next loss is recorded after a drain.
   */
  readonly damageEvents: DamageEvent[] = [];
  private readonly damagePool: DamageEvent[] = [];

  constructor(
    spec: HealthSpec = { maxHealth: TUNING.damage.maxHealth, armor: 1, partResist: 1 },
    grace: RampGraceSpec = TUNING.car.air,
  ) {
    this.grace = grace;
    this.maxHealth = spec.maxHealth;
    this.armor = spec.armor;
    this.partResist = spec.partResist;
    this.health = spec.maxHealth;
  }

  /** Arena (`TUNING.arena.damageScale`): every hit and crash costs `k` times the hit points (the class armour stays). Once, at setup. */
  scaleDamage(k: number): void {
    this.armor *= k;
  }

  getState(): HealthState {
    return {
      health: this.health,
      wrecked: this.wrecked,
      protectLeft: this.protectLeft,
      wreckLeft: this.wreckLeft,
      skipImpact: this.skipImpact,
      knockLeft: this.knockLeft,
      knockCalm: this.knockCalm,
      knockSource: this.knockSource,
      knockItem: this.knockItem,
      knockAir: this.knockAir,
      roofDone: this.roofDone,
      slideLeft: this.slideLeft,
      slideTotal: this.slideTotal,
      slideMin: this.slideMin,
      wrapLeft: this.wrapLeft,
      wrapSteer: this.wrapSteer,
      wrapGrip: this.wrapGrip,
      rampTouch: this.rampTouch,
      rampAir: this.rampAir,
      rampGraceLeft: this.rampGraceLeft,
      crashHp: this.crashHp,
      crashTicks: this.crashTicks,
      parts: [...this.parts],
      ...(this.bodyAny() ? { body: [...this.body] } : {}),
    };
  }

  setState(s: HealthState): void {
    this.health = s.health;
    this.wrecked = s.wrecked;
    this.protectLeft = s.protectLeft ?? 0;
    this.wreckLeft = s.wreckLeft;
    this.skipImpact = s.skipImpact;
    this.knockLeft = s.knockLeft ?? 0;
    this.knockCalm = s.knockCalm ?? 0;
    this.knockSource = s.knockSource ?? -1;
    this.knockItem = s.knockItem;
    this.knockAir = s.knockAir ?? false;
    this.roofDone = s.roofDone ?? false;
    this.slideLeft = s.slideLeft ?? 0;
    this.slideTotal = s.slideTotal ?? 0;
    this.slideMin = s.slideMin ?? 1;
    this.wrapLeft = s.wrapLeft ?? 0;
    this.wrapSteer = s.wrapSteer ?? 1;
    this.wrapGrip = s.wrapGrip ?? 1;
    this.rampTouch = s.rampTouch ?? false;
    this.rampAir = s.rampAir ?? false;
    this.rampGraceLeft = s.rampGraceLeft ?? 0;
    this.crashHp = s.crashHp ?? 0;
    this.crashTicks = s.crashTicks ?? 0;
    for (let i = 0; i < PART_COUNT; i++) this.parts[i] = s.parts?.[i] ?? 0;
    for (let i = 0; i < BODY_ZONE_COUNT; i++) {
      const v = s.body?.[i] ?? 0;
      this.body[i] = v > 0 ? Math.min(BODY_MAX, v) : 0; // a bad value reads as none
    }
  }

  reset(): void {
    this.health = this.maxHealth;
    this.wrecked = false;
    this.protectLeft = 0;
    this.wreckLeft = 0;
    this.skipImpact = 0;
    this.knockLeft = 0;
    this.knockCalm = 0;
    this.clearKnockCredit();
    this.slideLeft = 0;
    this.clearWrap();
    this.crashHp = 0;
    this.crashTicks = 0;
    this.peakDv = 0;
    this.damageEvents.length = 0;
    this.clearRampGrace();
    this.repairAll();
  }

  /** Drops any ramp flight / landing grace (reset, teleport). */
  clearRampGrace(): void {
    this.rampTouch = false;
    this.rampAir = false;
    this.rampGraceLeft = 0;
  }

  repairAll(): void {
    this.parts.fill(0);
    this.body.fill(0);
  }

  private bodyAny(): boolean {
    for (let i = 0; i < BODY_ZONE_COUNT; i++) if (this.body[i]! > 0) return true;
    return false;
  }

  /** The 10 body levels packed into one integer (bodyDamage.ts packLevels), no allocation. */
  bodyBits(): number {
    let bits = 0;
    let mul = 1;
    for (let i = 0; i < BODY_ZONE_COUNT; i++) {
      bits += bodyLevel(this.body[i]!) * mul;
      mul *= 8;
    }
    return bits;
  }

  /** Sets one body zone's value (clamped to 0..BODY_MAX). Debug and tests. */
  setBody(zone: number, value: number): void {
    if (zone < 0 || zone >= BODY_ZONE_COUNT) return;
    this.body[zone] = value > 0 ? Math.min(BODY_MAX, value) : 0;
  }

  /**
   * v35: shows `lost` health (what the hit really cost, after shields and armour) as body damage:
   * zone += lost / maxHealth * 100 * weight * gain. A roof landing and a hit from above go to the roof, any other hit from below
   * to the underbody (the same share as the struck sector of a side hit: `centreWeight`), the rest to the sectors round `angleDeg`
   * (bodyDamage.ts zoneWeights).
   */
  private dent(lost: number, h: HitSpec): void {
    if (!(lost > 0) || h.noDent) return;
    const B = TUNING.damage.body;
    const k = (lost / this.maxHealth) * 100 * B.gain;
    if (h.roof || h.fromAbove) {
      this.body[ZONE_ROOF] = Math.min(BODY_MAX, this.body[ZONE_ROOF]! + k * B.centreWeight);
    } else if (h.below) {
      this.body[ZONE_UNDERBODY] = Math.min(BODY_MAX, this.body[ZONE_UNDERBODY]! + k * B.centreWeight);
    } else {
      const w = zoneWeights(h.fromAngleDeg, this.bodyW);
      for (let i = 0; i < BODY_ZONE_COUNT; i++)
        if (w[i]! > 0) this.body[i] = Math.min(BODY_MAX, this.body[i]! + k * w[i]!);
    }
  }

  /** HP below the class maximum or any part damaged: a repair kit would change something. */
  get needsRepair(): boolean {
    return this.health < this.maxHealth || this.parts.some((p) => p > 0);
  }

  /**
   * A repair kit (weapons v7): full HP and every part at 0. Nothing else of reset() (wreck state, grace timers, ramp
   * state). A wrecked car cannot take one and a car with nothing to repair does not use it up: both return false.
   */
  repairKit(): boolean {
    if (this.wrecked || this.health <= 0 || !this.needsRepair) return false; // 0 HP wrecks on the next tick: too late for a kit
    this.health = this.maxHealth;
    this.repairAll();
    return true;
  }

  /** Sets one part's damage (clamped to 0..PART_MAX). */
  setPart(i: number, pct: number): void {
    if (i < 0 || i >= PART_COUNT) return;
    this.parts[i] = Math.min(PART_MAX, Math.max(0, pct));
  }

  /** Spreads `hp` of hit damage over the parts: part += hp * weight * gain. A wrecked car takes no more damage. */
  damageParts(hp: number, weights: readonly number[], gain: number): void {
    if (this.wrecked || this.protectLeft > 0 || hp <= 0) return;
    for (let i = 0; i < PART_COUNT; i++) {
      const w = weights[i] ?? 0;
      if (w > 0) this.parts[i] = Math.min(PART_MAX, this.parts[i]! + hp * w * gain);
    }
  }

  /** Health 0 or a destroyed engine: the car is (or is about to be) wrecked. */
  wreckPending(): boolean {
    return this.wrecked || this.health <= 0 || this.parts[PART_ENGINE]! >= PART_MAX;
  }

  /** The one place a health loss is recorded (pushed when something was lost or absorbed). */
  private record(
    source: number,
    item: ItemId | undefined,
    kind: DamageEvent["kind"],
    lost: number,
    absorbed: number,
    wrecked: boolean,
    immune = false,
  ): void {
    if (lost + absorbed <= 0 && !immune) return;
    const n = this.damageEvents.length;
    let e = this.damagePool[n];
    if (e === undefined) {
      e = { source: -1, lost: 0, absorbed: 0, kind: "crash", wrecked: false };
      this.damagePool.push(e);
    }
    e.source = source;
    e.item = item;
    e.lost = lost;
    e.absorbed = absorbed;
    e.kind = kind;
    e.wrecked = wrecked;
    e.immune = immune ? true : undefined;
    this.damageEvents.push(e);
  }

  /** Hands the recorded losses to `out` (replacing its contents) and clears them. The entries are shared: read them before the next tick. */
  drainDamageEvents(out: DamageEvent[]): void {
    out.length = 0;
    for (const e of this.damageEvents) out.push(e);
    this.damageEvents.length = 0;
  }

  /**
   * A hit of `hp` from `angleDeg` (car frame, see hitWeights), or from below: costs the HP pool and the parts struck.
   * `gain` = TUNING.damage.parts.hitGain (crashes) or missileGain. Returns the health removed (not recorded: see applyHit).
   */
  hit(hp: number, angleDeg: number, below: boolean, gain: number): number {
    if (this.wrecked || hp <= 0) return 0;
    const w = below ? belowWeights(this.wTmp) : hitWeights(angleDeg, this.wTmp);
    this.damageParts(hp, w, gain * this.partResist);
    return this.damage(hp);
  }

  /**
   * The one hit entry point: shields intercept first (by sector, not for hits from below), what is left costs the HP
   * pool and the parts struck. Returns what the hit cost and what the shields took, and records a damage event.
   */
  applyHit(h: HitSpec): HitResult {
    if (this.protectLeft > 0) {
      // spawn protection: nothing is lost, the shields are not touched; the hit is still recorded (immune) so the shooter sees it landed
      if (!this.wrecked) this.record(h.source ?? -1, h.item, h.kind, 0, 0, false, true);
      return { lost: 0, absorbed: 0 };
    }
    let hp = h.hp;
    let absorbed = 0;
    if (!h.below && !h.fromAbove && h.kind !== "world" && this.absorb !== null) {
      hp = this.absorb(h.fromAngleDeg, hp);
      absorbed = Math.max(0, h.hp - hp);
    }
    const was = this.wreckPending();
    const lost = this.hit(hp, h.fromAngleDeg, h.below === true, h.partGain);
    this.dent(lost, h);
    this.record(h.source ?? -1, h.item, h.kind, lost, absorbed, !was && this.wreckPending());
    return { lost, absorbed };
  }

  /** Subtracts hit points times armor (clamped at 0); a wrecked car takes no more damage. Returns the health removed. */
  damage(hp: number): number {
    if (this.wrecked || this.protectLeft > 0 || hp <= 0) return 0;
    const before = this.health;
    this.health = Math.max(0, before - hp * this.armor);
    return before - this.health;
  }

  /** A spike puncture's health loss (the wheel's part damage is the caller's), recorded as a "spikes" event. */
  puncture(hp: number, source = -1): void {
    if (this.protectLeft > 0) return;
    const was = this.wreckPending();
    const lost = this.damage(hp);
    this.record(source, "spikes", "spikes", lost, 0, !was && this.wreckPending());
  }

  /**
   * Per tick after physics: `dv` = crash size (impactDv). `hitFrom` gives where the hit came from (car frame angle,
   * or below); it is only asked for when the crash costs damage. `redirect` (the ram plate) may move part of the
   * crash onto another car: given the crash hit points and where it came from, it returns what stays on this car.
   * `landingOffRoad` = this tick's wheels are off the road (or none grounded): no ramp landing grace (rampGraceHp).
   */
  impact(
    dv: number,
    hitFrom?: () => { angle: number; below: boolean },
    redirect?: (hp: number, from: { angle: number; below: boolean }) => number,
    landingOffRoad = false,
  ): void {
    if (this.crashTicks > 0 && --this.crashTicks === 0) this.crashHp = 0; // the crash window is over: a fresh budget
    if (this.skipImpact > 0) {
      this.skipImpact--;
      return;
    }
    if (this.protectLeft > 0) return; // spawn protection: a crash costs nothing (and records nothing: a scrape would spam IMMUNE)
    if (dv > this.peakDv) this.peakDv = dv;
    let hp = impactDamage(dv);
    if (hp <= 0) return;
    hp = rampGraceHp(hp, dv, landingOffRoad, rampGraceActive(this), this.grace.landingGraceDv);
    if (hp <= 0) return;
    if (this.knockLeft > 0) hp *= TUNING.damage.knock.crashFactor;
    const from = hitFrom ? hitFrom() : { angle: 0, below: false };
    if (redirect) hp = redirect(hp, from);
    // crash limits: one budget per crash window, and a soft crash never takes the car to a wreck (TUNING.damage.crash)
    const C = TUNING.damage.crash;
    if (this.crashTicks <= 0) this.crashTicks = Math.max(1, Math.round(C.windowS / TUNING.sim.fixedDt));
    hp = crashLimit(hp, dv, this.health, this.armor, this.crashHp);
    if (hp <= 0) return;
    this.crashHp += hp;
    const engineBefore = this.parts[PART_ENGINE]!;
    this.applyHit({
      hp,
      fromAngleDeg: from.angle,
      kind: "crash",
      partGain: TUNING.damage.parts.hitGain,
      below: from.below,
      source: this.knockLeft > 0 ? this.knockSource : -1, // thrown into the scenery: the hitter's damage
      item: this.knockLeft > 0 ? this.knockItem : undefined,
    });
    if (dv < C.hardDv && this.parts[PART_ENGINE]! > C.softEngineMax)
      this.parts[PART_ENGINE] = Math.max(engineBefore, C.softEngineMax);
  }

  /**
   * A missile hit starts the crash-damage grace (see TUNING.damage.knock). `source` / `item` = who and what threw the car:
   * crash damage and the roof landing inside the knock are credited to them (a hit during a knock moves the credit).
   */
  startKnock(source = -1, item?: ItemId): void {
    if (this.knockLeft <= 0) {
      this.knockAir = false;
      this.roofDone = false;
    }
    this.knockLeft = TUNING.damage.knock.maxSeconds;
    this.knockCalm = 0;
    this.knockSource = source;
    this.knockItem = item;
  }

  private clearKnockCredit(): void {
    this.knockSource = -1;
    this.knockItem = undefined;
    this.knockAir = false;
    this.roofDone = false;
  }

  /**
   * Per tick after impact(), before knockTick(): the roof landing. A knocked car that has been in the air and touches
   * down on its roof or side (roofLanding) takes TUNING.damage.knock.roofHp once, credited to the hitter. Not subject to
   * crashFactor or the crash budget; it comes from below, so shields do not apply.
   */
  roofTick(upY: number, airborne: boolean, touching: boolean): void {
    if (this.knockLeft <= 0 || this.protectLeft > 0) return;
    const r = roofLanding(this.knockAir, this.roofDone, upY, airborne, touching, TUNING.damage.knock.roofUpY);
    this.knockAir = r.air;
    if (!r.hit) return;
    this.roofDone = true;
    this.applyHit({
      hp: TUNING.damage.knock.roofHp,
      fromAngleDeg: 0,
      kind: "crash",
      partGain: TUNING.damage.parts.hitGain * 0.25,
      below: true,
      roof: true,
      source: this.knockSource,
      item: this.knockItem,
    });
  }

  /**
   * A blast hit starts the knock slide: the tyres' lateral grip drops to `gripMul` and recovers linearly over `recoverS`
   * (see TUNING.damage.knock), so the push carries the car across the road. A stronger slide is never cut short by a weaker one.
   */
  startSlide(gripMul: number, recoverS: number): void {
    if (this.slideLeft > 0 && gripMul > this.knockGrip()) return;
    this.slideMin = gripMul;
    this.slideTotal = recoverS;
    this.slideLeft = recoverS;
  }

  /** Lateral grip multiplier of the knock slide (1 = none). */
  knockGrip(): number {
    if (this.slideLeft <= 0 || this.slideTotal <= 0) return 1;
    return this.slideMin + (1 - this.slideMin) * (1 - this.slideLeft / this.slideTotal);
  }

  /**
   * A chain wraps the car (v23 Chain shot): the steering is clamped to +-`steerMax` and the lateral grip multiplied by
   * `gripMul` for `durationS` seconds. A second wrap keeps the stronger of each (the longer time, the lower clamp and grip).
   */
  startWrap(durationS: number, steerMax: number, gripMul: number): void {
    if (this.wrapLeft > 0) {
      this.wrapLeft = Math.max(this.wrapLeft, durationS);
      this.wrapSteer = Math.min(this.wrapSteer, steerMax);
      this.wrapGrip = Math.min(this.wrapGrip, gripMul);
    } else {
      this.wrapLeft = durationS;
      this.wrapSteer = steerMax;
      this.wrapGrip = gripMul;
    }
  }

  /** Spreads `hp` of part damage over the two rear wheels (the chain wraps them): no health lost, part resistance applies. */
  wrapParts(hp: number, gain: number): void {
    if (this.wrapWeights === null) {
      const w = new Array<number>(PART_COUNT).fill(0);
      w[DAMAGE_PARTS.indexOf("rl")] = 0.5;
      w[DAMAGE_PARTS.indexOf("rr")] = 0.5;
      this.wrapWeights = w;
    }
    this.damageParts(hp, this.wrapWeights, gain * this.partResist);
  }

  private wrapWeights: number[] | null = null;

  /** Steering clamp of the running wrap (1 = none). */
  wrapSteerMax(): number {
    return this.wrapLeft > 0 ? this.wrapSteer : 1;
  }

  /** Lateral grip multiplier of the running wrap (1 = none). */
  wrapGripMul(): number {
    return this.wrapLeft > 0 ? this.wrapGrip : 1;
  }

  /** Per tick: the wrap runs down. */
  wrapTick(dt: number): void {
    if (this.wrapLeft <= 0) return;
    this.wrapLeft -= dt;
    if (this.wrapLeft <= 0) this.clearWrap();
  }

  clearWrap(): void {
    this.wrapLeft = 0;
    this.wrapSteer = 1;
    this.wrapGrip = 1;
  }

  /** Spawn protection starts for `s` seconds (the wreck respawn, after restore()). */
  startProtect(s: number): void {
    this.protectLeft = Math.max(this.protectLeft, s);
  }

  /** Per tick: the protection runs down. */
  protectTick(dt: number): void {
    if (this.protectLeft <= 0) return;
    const left = this.protectLeft - dt;
    this.protectLeft = left < 1e-6 ? 0 : left; // the sum of ticks is not exact: no tick of protection left over by rounding
  }

  /** Per tick: the slide recovers while the car is on the ground (a car in the air keeps it for the landing). */
  slideTick(grounded: boolean, dt: number): void {
    if (this.slideLeft > 0 && grounded) this.slideLeft = Math.max(0, this.slideLeft - dt);
  }

  /** Per tick after impact(): ends the grace once the car has been settled long enough, or at the hard maximum. */
  knockTick(settled: boolean, dt: number): void {
    if (this.knockLeft <= 0) return;
    this.knockLeft -= dt;
    this.knockCalm = settled ? this.knockCalm + dt : 0;
    if (this.knockLeft <= 0 || this.knockCalm >= TUNING.damage.knock.settleSeconds) {
      this.knockLeft = 0;
      this.knockCalm = 0;
      this.clearKnockCredit();
    }
  }

  /** Per tick after impact(): ramp flight / landing grace bookkeeping (stepRampGrace). */
  rampTick(grounded: number, onRamp: boolean, dt: number): void {
    stepRampGrace(this, grounded, onRamp, dt, this.grace.landingGraceSeconds);
  }

  /** Fell into a chasm (mandatory jump): all health gone at once, protection or not (it would never get out). */
  fall(): void {
    if (this.wrecked) return;
    const lost = this.health;
    this.health = 0;
    this.record(-1, undefined, "fall", lost, 0, true);
    this.checkWreck();
  }

  /** Arena safe zone (arena/zone.ts): `hp` lost outside the circle, recorded as a world hit nobody is credited with. */
  outsideZone(hp: number): void {
    if (this.wrecked || this.protectLeft > 0 || hp <= 0) return;
    const was = this.wreckPending();
    const lost = this.damage(hp);
    this.record(-1, undefined, "world", lost, 0, !was && this.wreckPending());
  }

  /** Engine flooding while deep in water. */
  water(depth: number, dt: number): void {
    const W = TUNING.damage.water;
    if (depth > W.damageDepth && !this.wrecked && this.protectLeft <= 0) {
      const was = this.wreckPending();
      const lost = this.damage(W.damagePerSecond * dt);
      this.setPart(
        PART_ENGINE,
        this.parts[PART_ENGINE]! + TUNING.damage.parts.waterEnginePerSecond * this.partResist * dt,
      );
      this.record(-1, undefined, "water", lost, 0, !was && this.wreckPending());
    }
  }

  /** Health 0 or a destroyed engine -> wrecked (start the countdown). Returns true on the tick it happens. */
  checkWreck(): boolean {
    if (this.wrecked || (this.health > 0 && this.parts[PART_ENGINE]! < PART_MAX)) return false;
    this.wrecked = true;
    this.wreckLeft = TUNING.damage.wreckSeconds;
    return true;
  }

  /** Counts the wreck down; true once it is over and the car should respawn. */
  tickWreck(dt: number): boolean {
    if (!this.wrecked) return false;
    this.wreckLeft -= dt;
    return this.wreckLeft <= 0;
  }
}

/**
 * Blast spin share (pure): how much of a blast's yaw impulse a hit at (`right`, `forward`) metres from the car's centre gets,
 * signed for a yaw about world up (Babylon: + = turning right). The nose swings into the side the blast came from (tail out); a hit on the
 * side or a rear corner spins the car most, a hit dead ahead or behind least (0.1).
 */
export function blastSpinShare(right: number, forward: number): number {
  const len = Math.hypot(right, forward);
  if (len < 1e-6) return 0;
  const side = Math.abs(right) / len; // 1 = from the side, 0 = dead ahead / astern
  const rearBoost = forward < 0 ? 1 : 0.7;
  const mag = (0.1 + 0.9 * side) * rearBoost;
  return right >= 0 ? mag : -mag; // a blast on the right swings the nose into it, tail out (+ yaw): the car goes sideways
}

/** Roll and pitch shares of a blast's tumble impulse (`blastRollShare`): each -1..1, see there for the signs. */
export interface BlastRollShare {
  roll: number;
  pitch: number;
}

const ROLL_SHARE_OUT: BlastRollShare = { roll: 0, pitch: 0 };

/**
 * Blast roll share (pure): how a blast's tumble impulse (`BlastSpec.roll`) splits into a roll (about the car's forward axis)
 * and a pitch (about its right axis), from the blast point's offset (`right`, `forward` metres) in the car frame. The offsets
 * are normalised by the half width / half length (like `hitAngle`), so a corner reads 45 degrees. Signs: the car tips AWAY from
 * the blast. `roll` > 0 = the right wheels lift (blast on the right; the top goes left), < 0 = the left lift. `pitch` > 0 =
 * the nose lifts (blast ahead: the car pitches backward), < 0 = the tail lifts (blast behind). A side hit is all roll, an end hit
 * all pitch, a corner both (|roll|, |pitch| = sin, cos of the hit angle). Near the centre (a mine going off under the car, within
 * 0.3 of the normalised extent) the direction fades out and a pitch of `centreSign` (+1: nose up, the mine is driven over front
 * first; pass -1 for a car reversing) takes over, so the share is continuous and the mine always pitches the car.
 * Returns a shared scratch object: read it at once.
 */
export function blastRollShare(right: number, forward: number, halfW = 1, halfL = 1, centreSign = 1): BlastRollShare {
  const a = right / halfW;
  const b = forward / halfL;
  const len = Math.hypot(a, b);
  const w = Math.min(1, len / 0.3);
  const out = ROLL_SHARE_OUT;
  out.roll = len < 1e-6 ? 0 : (a / len) * w;
  out.pitch = (len < 1e-6 ? 0 : (b / len) * w) + (1 - w) * centreSign;
  return out;
}
