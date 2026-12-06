// Item decisions of one bot: when to fire the missile, which pickup boxes and boost pads are worth a lateral detour, and
// a late weave against a missile homing on it. Pure and DOM-free: no clock, no RNG, nothing allocated per tick.
//   * Firing: only with a lock, and "a lock" is exactly what the missile will get (weapons/locks, the same function
//     HomingMissile uses). A good shot (the car directly ahead in the race, or the leader; close; the bot on a straight)
//     is taken at once; otherwise the bot waits `itemPatienceS` of continuous lock, then fires at any lock that is not a
//     wrecked car. A held item is fired at the first lock after `holdCapS`. A human-like delay (the reaction time) lies
//     between the lock appearing and the press. The press is a real rising edge: down `pressTicks` ticks, then up.
//   * Boxes and pads: the track's pickup and pad spots are turned once per track into (distance along the lap, offset
//     from the racing line). When the bot holds no item, an active box within `boxRangeM` ahead whose detour is small
//     (and in no tight bend) becomes a wanted offset; so does the centre of a boost pad that will not overshoot the
//     next big braking zone. The line swings several metres across a straight, so the offset is not a constant: it is
//     blended in over the approach as a fraction of "where the spot is, minus where the line is here". The offset goes to
//     the Tactics, which uses it only while nothing else is going on.
//   * Dodge: a missile homing on the bot, close and approaching, is answered by a late small sideways move (hard and
//     expert only); the throttle is never touched, because nothing else in the driving reacts to a missile.
import { TUNING } from "../config/tuning";
import type { TrackLayout } from "../track/TrackLayout";
import { resolveCarSpec } from "../vehicle/CarClass";
import type { Car } from "../vehicle/Car";
import type { CarClassId } from "../vehicle/CarClass";
import { canAcceptAny } from "../weapons/loadout";
import { missileLockTarget } from "../weapons/locks";
import type { ControlMemory } from "./Controller";
import { delayTicks } from "./HumanModel";
import type { Traffic } from "./Perception";
import { racingLine } from "./RacingLine";
import { speedProfile } from "./SpeedProfile";
import type { BotRaceView, BotSkill } from "./types";

const lerp2 = (pair: readonly number[], t: number): number => pair[0]! + (pair[1]! - pair[0]!) * t;
const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

/** Where a box or pad sits relative to the racing line (per track). */
interface Spot {
  /** Distance along the lap (m). */
  s: number;
  /** Lateral position of its centre (m from the centreline, + = right). */
  lat: number;
  /** How far the racing line is from it where the line passes it (m): the detour. */
  detour: number;
  /** The line's largest |curvature| within a few waypoints (1/m). */
  kappa: number;
  /** The spot lies on the road with a margin. */
  onRoad: boolean;
  /** Half length along the road (pads), 0 for boxes. */
  half: number;
  /** Waypoint index. */
  index: number;
}

interface ItemSpots {
  boxes: Spot[];
  pads: Spot[];
}

const spotCache = new WeakMap<TrackLayout, ItemSpots>();

function spotsOf(track: TrackLayout): ItemSpots {
  let c = spotCache.get(track);
  if (c) return c;
  const line = racingLine(track);
  const n = line.n;
  const L = track.length;
  const make = (pos: Parameters<TrackLayout["nearest"]>[0], half: number): Spot => {
    const near = track.nearest(pos);
    const s = near.progress * L;
    const i = near.index;
    let k = 0;
    for (let d = -3; d <= 3; d++) k = Math.max(k, Math.abs(line.kappa[(((i + d) % n) + n) % n]!));
    return {
      s,
      lat: near.lateral,
      detour: Math.abs(near.lateral - line.offset[i]!),
      kappa: k,
      onRoad: Math.abs(near.lateral) <= track.halfWidthAt(i) - TUNING.ai.combat.padRoadMarginM,
      half,
      index: i,
    };
  };
  c = {
    boxes: track.pickupSpots.map((p) => make(p, 0)),
    pads: track.boostPadSpots.map((p) => make(p.position, TUNING.boostPad.length / 2)),
  };
  spotCache.set(track, c);
  return c;
}

export type CombatIntent = "none" | "hold" | "aim" | "fire" | "dodge";

export class Combat {
  /** What the bot is doing about items, for the debug view: nothing, holding an item, aiming at a lock, firing, dodging. */
  intent: CombatIntent = "none";
  /** Counters (tests and tuning read them). */
  readonly counts = { fired: 0, firedNoLock: 0, dodges: 0 };
  /** The car index fired at last (-1 = none yet). */
  lastTarget = -1;

  private press = 0; // ticks of the button still to hold
  private heldTicks = 0;
  private lockTicks = 0;
  private lostTicks = 0;
  private itemTarget = 0; // rate-limited wanted box / pad offset (m)
  private itemWant = 0; // box / pad offset (m), the target smoothed
  private weave = 0; // dodge offset (m)
  private padOk: Uint8Array | null = null;
  private padFor: TrackLayout | null = null;
  private delay: number;
  private patience: number;
  private readonly spec;

  constructor(
    private skill: BotSkill,
    readonly selfIndex: number,
    carClass: CarClassId,
    dt: number,
  ) {
    this.spec = resolveCarSpec(carClass);
    this.delay = delayTicks(skill.reactionMs, dt);
    this.patience = Math.round(skill.itemPatienceS / dt);
  }

  setSkill(skill: BotSkill, dt: number): void {
    this.skill = skill;
    this.delay = delayTicks(skill.reactionMs, dt);
    this.patience = Math.round(skill.itemPatienceS / dt);
    this.padFor = null;
  }

  reset(skill: BotSkill, dt: number): void {
    this.setSkill(skill, dt);
    this.counts.fired = this.counts.firedNoLock = this.counts.dodges = 0;
    this.lastTarget = -1;
    this.forget();
  }

  /** Drops the decision state (a respawn or a recovery) but keeps the counters. */
  forget(): void {
    this.press = 0;
    this.heldTicks = 0;
    this.lockTicks = 0;
    this.lostTicks = 0;
    this.itemTarget = 0;
    this.itemWant = 0;
    this.weave = 0;
    this.intent = "none";
  }

  /** Whether the use-item button is down this tick. */
  get pressing(): boolean {
    return this.press > 0;
  }

  /** The offset (m from the line) the bot would like for an item, 0 = none. The Tactics apply it when nothing else is on. */
  get itemOffset(): number {
    return clamp(this.itemWant + this.weave, -TUNING.ai.combat.itemOffsetMaxM, TUNING.ai.combat.itemOffsetMaxM);
  }

  /** Clears the wanted offsets (the bot is recovering). */
  idle(): void {
    this.itemTarget = 0;
    this.itemTarget = 0;
    this.itemWant = 0;
    this.weave = 0;
    this.press = 0;
    this.intent = "none";
  }

  /**
   * One tick. `racing` = the driving state is normal (not a recovery). Writes `pressing` and `itemOffset`.
   */
  step(
    car: Car,
    track: TrackLayout,
    mem: ControlMemory,
    traffic: Traffic | null,
    race: BotRaceView | null,
    aLatBase: number,
    dt: number,
  ): void {
    if (!traffic || (race && !race.racing) || car.wrecked) {
      this.idle();
      return;
    }
    if (this.press > 0) {
      // the button is down: count it out (the item is already gone on the first tick)
      this.press--;
      this.intent = "fire";
      return;
    }
    const held = car.loadout.roof !== null; // the Primary fire weapon (the only one bots fire so far)
    this.intent = held ? "hold" : "none";
    this.fire(car, mem, traffic, held);
    this.offsets(car, track, mem, traffic, canAcceptAny(car.loadout), aLatBase, dt);
    if (this.weave !== 0 && this.press === 0 && (this.intent as CombatIntent) !== "aim") this.intent = "dodge";
  }

  // ------------------------------------------------------------------ firing

  private fire(car: Car, mem: ControlMemory, traffic: Traffic, held: boolean): void {
    const C = TUNING.ai.combat;
    if (!held) {
      this.heldTicks = 0;
      this.lockTicks = 0;
      this.lostTicks = 0;
      return;
    }
    this.heldTicks++;
    const world = traffic.world;
    const target = missileLockTarget(car, world.cars);
    if (!target) {
      if (++this.lostTicks > C.lockLostTicks) this.lockTicks = 0;
      return;
    }
    this.lostTicks = 0;
    if (target.wrecked || target.role === "dummy") {
      // a wreck, or a parked dummy car (the map's static targets): not worth a missile
      this.lockTicks = 0;
      return;
    }
    this.lockTicks++;
    this.intent = "aim";
    if (this.lockTicks < this.delay) return;
    const idx = world.cars.indexOf(target);
    const f = traffic.frameAt(0);
    let good = false;
    if (f && idx >= 0 && idx < world.racers) {
      const mine = f.racePos[this.selfIndex]!;
      const theirs = f.racePos[idx]!;
      const dist = Math.hypot(target.position.x - car.position.x, target.position.z - car.position.z);
      const straight = Math.abs(mem.steer) < C.straightSteer;
      good = (theirs === mine - 1 || theirs === 1) && dist <= lerp2(C.goodDistM, this.skill.aggression) && straight;
    }
    const patient = this.lockTicks >= this.patience + this.delay;
    const capped = this.heldTicks >= Math.round(C.holdCapS / TUNING.sim.fixedDt);
    if (!(good || patient || capped)) return;
    // fire: the lock was just checked with the helper the missile itself uses
    this.counts.fired++;
    this.lastTarget = idx;
    this.press = C.pressTicks;
    this.intent = "fire";
    this.lockTicks = 0;
  }

  // ------------------------------------------------------------------ boxes, pads, dodge

  private offsets(
    car: Car,
    track: TrackLayout,
    mem: ControlMemory,
    traffic: Traffic,
    wantsBox: boolean,
    aLatBase: number,
    dt: number,
  ): void {
    const C = TUNING.ai.combat;
    const aggr = this.skill.aggression;
    const L = track.length;
    const spots = spotsOf(track);
    const line = racingLine(track);
    const h = L / line.n;
    const sMe = mem.lineIndex * h;
    const world = traffic.world;
    // the line's offset where the car steers to (its pursuit look-ahead)
    const lookIdx = (mem.lineIndex + Math.round(clamp(Math.max(car.forwardSpeed, 0) * 0.4, 8, 40) / h)) % line.n;
    const lineHere = line.offset[lookIdx]!;
    // the nearest wanted box or pad ahead
    let best = 0;
    let bestAhead = Infinity;
    const consider = (sp: Spot, ahead: number, detourMax: number): void => {
      if (ahead < -C.passedM - sp.half || ahead > C.boxRangeM) return;
      if (sp.detour > detourMax || !sp.onRoad || ahead >= bestAhead) return;
      bestAhead = ahead;
      // blended in from the edge of the range to `fullM` before the spot; the offset is then the spot's lateral minus the line's
      const frac = clamp((C.boxRangeM - ahead) / (C.boxRangeM - C.fullM), 0, 1);
      best = frac * (sp.lat - lineHere);
    };
    const wrap = (d: number): number => d - L * Math.round(d / L);
    if (wantsBox) {
      const detour = lerp2(C.boxDetourM, aggr);
      for (let i = 0; i < spots.boxes.length; i++) {
        const sp = spots.boxes[i]!;
        if (world.pickupActive[i] !== 1 || sp.kappa > C.boxCurvature) continue;
        consider(sp, wrap(sp.s - sMe), detour);
      }
    }
    const padOk = this.padsOk(track, spots, aLatBase);
    const padDetour = lerp2(C.padDetourM, aggr);
    for (let i = 0; i < spots.pads.length; i++) {
      if (padOk[i] !== 1) continue;
      const sp = spots.pads[i]!;
      consider(sp, wrap(sp.s - sMe), padDetour);
    }
    // The wanted offset steps (another spot becomes the nearest; the line's offset steps from waypoint to waypoint), and
    // a steering that follows steps chatters: so the target is rate limited (lateral m/s, as Tactics does), then smoothed.
    const maxMove = C.offsetRateMps * dt;
    this.itemTarget += clamp(best - this.itemTarget, -maxMove, maxMove);
    this.itemWant += (this.itemTarget - this.itemWant) * (1 - Math.exp(-dt / C.offsetSmoothS));

    // dodge: a missile homing on me, close, approaching
    this.weave = 0;
    if (aggr >= C.dodgeMinAggression) {
      const px = car.position.x;
      const pz = car.position.z;
      for (let k = 0; k < world.missileCount; k++) {
        if (world.mTarget[k] !== this.selfIndex) continue;
        const dx = px - world.mx[k]!;
        const dz = pz - world.mz[k]!;
        const d = Math.hypot(dx, dz);
        if (d > C.dodgeRangeM || d < C.dodgeMinM) continue;
        if (dx * world.mdx[k]! + dz * world.mdz[k]! <= 0) continue;
        // sideways, toward the road's middle (the line offset says which side of the middle the bot is on)
        this.weave = (mem.lineOffset >= 0 ? -1 : 1) * C.dodgeWeaveM;
        this.counts.dodges++;
        break;
      }
    }
  }

  /** Per pad: 1 = worth taking for this bot (no big braking zone just after it, by the bot's own speed profile). */
  private padsOk(track: TrackLayout, spots: ItemSpots, aLatBase: number): Uint8Array {
    if (this.padOk && this.padFor === track) return this.padOk;
    const C = TUNING.ai.combat;
    const line = racingLine(track);
    const prof = speedProfile(line, this.spec, aLatBase, this.skill.highSpeedFear);
    const n = line.n;
    const h = track.length / n;
    const look = Math.max(1, Math.round(C.padBrakeLookM / h));
    const search = Math.round(C.padSearchM / h);
    const ok = new Uint8Array(spots.pads.length);
    spots.pads.forEach((sp, p) => {
      // distance from the pad's far end to the first point where a big drop of the profile begins
      const start = sp.index + Math.ceil(sp.half / h);
      let brakeAt = Infinity;
      for (let k = 0; k < search; k++) {
        const i = (start + k) % n;
        if (prof[i]! - prof[(i + look) % n]! > C.padBrakeDropMs) {
          brakeAt = k * h;
          break;
        }
      }
      ok[p] = brakeAt > C.padBrakeSkipM ? 1 : 0;
    });
    this.padOk = ok;
    this.padFor = track;
    return ok;
  }
}
