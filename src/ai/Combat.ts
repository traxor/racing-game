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
//   * Other roof items (weapons v3, docs/AI.md "Items"): Darts at a car on the nose line (a few degrees, <= dartRangeM),
//     one shot per cooldown; Tail-gunner at the rear lock within tailRangeM; Hornet at >= 2 locked cars at once, or one
//     after the patience; a Seeker with no lock ahead goes backward (Look back held while the button is down) at a car
//     that has stayed close behind. Parked dummies and wrecks are never shot at.
//   * Chain shot (v23, roof item, Primary; weapons/chainshot.ts): fired at a car (not a dummy or a wreck, in line of sight) 15..70 m
//     ahead roughly on the nose line; the payoff is TWO cars side by side inside the span, which is shot at the reaction time,
//     a lone car only after chainSoloWaitS more on the nose line (and a tighter line). A chain in flight that would hit the bot
//     is dodged like a missile (hard and expert), with a bigger weave.
//   * Gatling (hold Primary): the bot looks for what the turret would pick (weapons/locks gatlingTarget, with the session's
//     line-of-sight query) inside a difficulty-scaled range; once a target has stayed in the cone for a difficulty-scaled
//     delay it holds the button, keeps holding for a difficulty-scaled time after the target left (easy stops early) and
//     lets go at the heat limit, firing again once the gun has cooled. Dummies and wrecks are never shot at.
//   * Flares (rear item, Secondary fire): when a homing projectile aimed at the bot is closer than a difficulty-scaled
//     range for the reaction time (easy: late, expert: early), the bot presses Secondary.
//   * Deployables (rear item, Secondary fire: oil, spikes, barrier, mine): dropped when a racer is close behind on a similar
//     line (deployRangeM by aggression, deployLineM). Oil and spikes wait for a braking zone (a corner turn-in ahead, or a
//     narrow road), the barrier for a straight, the mine goes at once; after the item patience any of them goes anyway.
//     The leader keeps them for a chaser; a bot further back also unloads one at a racer behind it after deployHoldCapS.
//   * Smoke (rear item, Secondary: tap = a burst, hold = a trail; weapons/smokeItem.ts): a tap when a homing projectile is on the
//     bot (within flareRangeM, for the reaction time) or a racer is within smokeChaseM behind on a similar line; a chaser within
//     smokeHoldM also gets a trail for smokeHoldS. The bot slows a little (smokeSlowFrac of its profile speed) on entering fresh dense
//     smoke it sees ahead (speedCap, a soft hazard); its locks use the same smoke query as the missiles (world.smoke).
//   * Grapple (front item, Front fire; weapons/grappleItem.ts, docs/AI.md "Grapple"): the same probe the item and the HUD use
//     (weapons/grappleMath.ts). HARPOON a racer 20-55 m ahead (not a dummy, not a wreck) while the line ahead is straight-ish; the
//     bot holds the button while it reels and lets go when it is close, a corner is near, or the cable is gone. ANCHOR at the
//     listed corners of the track (ai/GrappleCorners.ts, primed at load): at a corner's entry above a speed, if the probe agrees,
//     it presses, holds through the corner and lets go at the exit; how often is skill-dependent (a seeded draw per corner and
//     lap). A bot a harpoon is towing (a cable of someone else's on it) breaks free after a skill-dependent delay by steering hard
//     with the drift button for `grappleFreeS` (the slip rule cuts the line).
//   * Boost (rear item, hold Secondary: weapons/boostItem.ts): burns while the speed profile has no braking zone within
//     boostClearM ahead and the car is below boostCapFrac of its boost cap; lets go before a braking zone (the fuel is kept);
//     burns regardless of the road for boostRushS after a respawn or recovery.
//   * Skyhammer (roof item; docs/AI.md "Skyhammer"): no press without a target or under a roof; easy and medium fire after the item
//     patience, hard and expert hold while the best-placed racer is under cover now or will be when the missile lands (ai/coverMap.ts),
//     up to holdCapS. As the target: Flares at once (after the reaction time; easy late), else a Smoke burst; no weave, no braking.
//   * Dodge: a missile homing on the bot, close and approaching, is answered by a late small sideways move (hard and
//     expert only); the throttle is never touched, because nothing else in the driving reacts to a missile.
import { TUNING } from "../config/tuning";
import type { TrackLayout } from "../track/TrackLayout";

import type { Car } from "../vehicle/Car";
import type { CarSpec } from "../vehicle/CarClass";
import { canAcceptAny, canFillAny, emptySlotShare } from "../weapons/loadout";
import { grappleProbe, newGrappleProbe } from "../weapons/grappleMath";
import type { GrappleProbe, GrappleWorld } from "../weapons/grappleMath";
import type { AnchorHit, AnchorSearch, Tether } from "../weapons/tether";
import type { Veil } from "../weapons/concealment";
import { cornerAtEntry, grappleCorners } from "./GrappleCorners";
import type { GrappleCorner } from "./GrappleCorners";
import { gatlingTarget, hornetLockTargets, lockTarget, missileLockTarget, rearLockTarget } from "../weapons/locks";
import type { ControlMemory } from "./Controller";
import { cornersOf, delayTicks } from "./HumanModel";
import { coverMap, coveredIn, skyFlightTime, skyShouldHold } from "./coverMap";
import type { Traffic, TrafficFrame, WorldView } from "./Perception";
import { racingLine } from "./RacingLine";
import { longitudinalModel, profileKey, speedProfile } from "./SpeedProfile";
import type { LongitudinalModel } from "./SpeedProfile";
import { onOtherRoad, truePiece } from "./forks";
import { GAP_ABORT_M, GAP_MIN_LIP, rampPlan } from "./Ramps";
import { inJumpZone } from "../track/jumps";
import type { BotRaceView, BotSkill } from "./types";

const lerp2 = (pair: readonly number[], t: number): number => pair[0]! + (pair[1]! - pair[0]!) * t;
const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
/** A distance along the lap folded into -L/2..L/2. */
const wrapLap = (d: number, L: number): number => d - L * Math.round(d / L);

/** The probe world of a bot: the live cars, the smoke, and the tether system's anchor search (set every tick by `grappleItem`). */
class BotGrappleWorld implements GrappleWorld<Car> {
  cars: readonly Car[] = [];
  veil: Veil | null = null;
  tethers: WorldView["tethers"] = null;
  findAnchor(carIndex: number, search?: Partial<AnchorSearch>): AnchorHit | null {
    return this.tethers === null ? null : this.tethers.findAnchor(carIndex, search);
  }
}

/**
 * A box lying beside a car that stands still (a wreck, a parked car: Frostline's item row at a parked car) is not worth a detour:
 * the bot would steer into the lane next to the obstacle just as the road ahead is queueing, and at a crawl cannot get round it.
 * The row's other boxes (further from the obstacle's side) and later rows are still taken. `s` / `lat`: the box's lap distance and
 * lateral position, `halfW`: the bot's half width. Pure.
 */
export function boxBesideStopped(
  f: TrafficFrame,
  self: number,
  s: number,
  lat: number,
  L: number,
  halfW: number,
  /** The layout and the box's road piece: a car standing on the other road of a fork is no obstacle to the box (ai/forks.ts). */
  track?: TrackLayout,
  boxPiece = 0,
): boolean {
  const C = TUNING.ai.combat;
  const T = TUNING.ai.tactics;
  for (let j = 0; j < f.count; j++) {
    if (j === self) continue;
    if (Math.abs(f.vAlong[j]!) >= T.pullOutStoppedMs || Math.abs(f.vLat[j]!) >= T.pullOutStoppedMs) continue;
    if (Math.abs(wrapLap(f.s[j]! - s, L)) > C.boxStoppedAlongM + f.extA[j]!) continue;
    if (track && onOtherRoad(track, f.s[j]!, f.piece[j]!, boxPiece)) continue;
    if (Math.abs(f.d[j]! - lat) < f.extL[j]! + halfW + C.boxStoppedLatM) return true;
  }
  return false;
}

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
  /** The route piece the spot lies on (0 = the main road; a lane of a branch fork is another piece). */
  piece: number;
  /** Half length along the road (pads), 0 for boxes. */
  half: number;
  /** Waypoint index. */
  index: number;
  /** An air box: the ramp (track.ramps index) it sits over, -1 = a box on the road. */
  air: number;
}

interface ItemSpots {
  boxes: Spot[];
  pads: Spot[];
  /** Repair kits (track.repairKitSpots order). */
  kits: Spot[];
}

const spotCache = new WeakMap<TrackLayout, ItemSpots>();

function spotsOf(track: TrackLayout): ItemSpots {
  let c = spotCache.get(track);
  if (c) return c;
  const line = racingLine(track);
  const n = line.n;
  const L = track.length;
  const airOf = new Map<number, number>();
  for (const r of rampPlan(track).ramps) if (r.airBox >= 0) airOf.set(r.airBox, r.index);
  const make = (pos: Parameters<TrackLayout["nearest"]>[0], half: number, air = -1): Spot => {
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
      piece: truePiece(track, pos),
      half,
      index: i,
      air,
    };
  };
  c = {
    boxes: track.pickupSpots.map((p, k) => make(p, 0, airOf.get(k) ?? -1)),
    pads: track.boostPadSpots.map((p) => make(p.position, TUNING.boostPad.length / 2)),
    kits: track.repairKitSpots.map((p) => make(p, 0)),
  };
  spotCache.set(track, c);
  return c;
}

/**
 * How much the car wants a repair kit, 0..1 (0 = not at all): HP under `kitHpFrac` of the class maximum or a part damaged
 * `kitPartBad` percent or more; then the larger of the two damage shares (HP lost, worst part).
 */
export function repairNeed(car: Car): number {
  const C = TUNING.ai.combat;
  const hpLost = 1 - car.health / car.spec.damage.maxHealth;
  let worst = 0;
  for (const d of car.damage) if (d > worst) worst = d;
  if (1 - hpLost >= C.kitHpFrac && worst < C.kitPartBad) return 0;
  return clamp(Math.max(hpLost, worst / 100), 0.2, 1);
}

export type CombatIntent = "none" | "hold" | "aim" | "fire" | "dodge";

export class Combat {
  /** The route piece the bot drives on (set by the BotDriver): boxes, kits and pads on another lane are not detours. */
  routePiece = 0;
  /** What the bot is doing about items, for the debug view: nothing, holding an item, aiming at a lock, firing, dodging. */
  intent: CombatIntent = "none";
  /** Counters (tests and tuning read them). */
  readonly counts = {
    fired: 0,
    firedNoLock: 0,
    dodges: 0,
    backward: 0,
    flares: 0,
    smoke: 0,
    grapple: 0,
    grappleAnchor: 0,
    grappleFree: 0,
    gunTicks: 0,
    deployed: 0,
    rampTakes: 0,
    rampSkips: 0,
    rampAborts: 0,
    boostPass: 0, // ticks the Boost burned only because the bot was passing a car
    skyHoldTicks: 0, // ticks a hard bot held its Skyhammer because the target was (about to be) under cover
    byItem: {} as Record<string, number>,
  };
  /** Base seed of the bot (BotDriver): the seeded ramp decisions hash it, so they never draw from the bot's RNG. */
  seed = 0;
  /** Test option: true = every ramp decision takes the ramp (when the box is wanted and active), false = never, null = seeded. */
  forceRampTake: boolean | null = null;
  /** The ramp (track.ramps index) being taken for its air box, -1 = none (Tactics.rampTake). */
  rampTake = -1;
  /** Speed limit of the ramp take (m/s), Infinity = none (Tactics.itemSpeedCap). */
  speedCap = Infinity;
  /** While taking a ramp: the lateral (m from the centreline) the car follows the road at (DriveMods.centreLat). */
  get rampLateral(): number {
    return this.rampAbs;
  }
  /** The car index fired at last (-1 = none yet). */
  lastTarget = -1;

  private press = 0; // ticks of the button still to hold
  private pressBack = false; // the press in progress is aimed backward (Look back held)
  private flarePress = 0; // ticks of the Secondary button still to hold
  /** Ticks of the Front fire button still to hold (a front item's fire logic sets it; none uses it yet). */
  frontPress = 0;
  private flareCool = 0;
  private grappleHold = false; // Front held for a reeling harpoon / a swing
  private grappleCool = 0;
  private grappleSeen = 0; // ticks the harpoon condition has held
  private grappleKind = 0; // 0 none, 1 harpoon, 2 anchor: what the bot threw
  private grappleSince = 0; // ticks since the press
  private grappleCorner: GrappleCorner | null = null;
  private grappleLaps = 0; // draws made so far (varies the seeded anchor decision)
  private freeSeen = 0; // ticks a harpoon of someone else has been on the bot
  private freeTicks = 0; // ticks of break-free steering left
  private freeSide = 1;
  private readonly gprobe: GrappleProbe<Car> = newGrappleProbe<Car>();
  private readonly towBuf: Tether[] = [];
  private readonly gworld = new BotGrappleWorld();
  /** Break-free steering this tick: -1 / +1 = steer and drift that way (BotDriver overrides the controller's output), 0 = none. */
  get breakFreeSteer(): number {
    return this.freeTicks > 0 ? this.freeSide : 0;
  }
  private deploySeen = 0; // ticks a chaser (or the unload condition) has held for the deployable in the rear slot
  private deployHeld = 0; // ticks a deployable has sat in the rear slot
  private flareSeen = 0; // ticks a homing projectile has been inside the flare range
  private rearTicks = 0; // ticks a car has stayed in the backward Seeker's range
  private cooldownTicks = 0; // Darts: ticks until the next shot
  private heldTicks = 0;
  private gunHold = false; // Primary held for the gatling
  private gunSeen = 0; // ticks a target has stayed in the cone
  private gunKeep = 0; // ticks left to keep holding after the target left
  private lockTicks = 0;
  private lostTicks = 0;
  private itemTarget = 0; // rate-limited wanted box / pad offset (m)
  private itemWant = 0; // box / pad offset (m), the target smoothed
  private weave = 0; // dodge offset (m)
  /** Test option: the missile dodge never weaves (the dodge A/B probe's control arm). */
  dodgeOff = false;
  private padOk: Uint8Array | null = null;
  // scratch of the nearest wanted box / pad search (`consider`), per tick
  private pickBest = 0;
  private pickAhead = 0;
  private pickLat = 0;
  private pickLineHere = 0;
  private rampDecided = -1; // the ramp decided on in this approach (-1 none)
  private rampApproaches = 0; // decisions made so far (varies the seeded draw from lap to lap)
  private rampAbs = 0; // absolute lateral target (m from the centreline) while lining up for a ramp
  private rampCommitted = false;
  private rampVPlan = 0; // the line speed at the lip when the take was decided (m/s)
  private vLip: Float64Array | null = null; // per ramp: the bot's own line speed at the lip (m/s), cached per track
  private vLipFor: TrackLayout | null = null;
  private vLipKey = -1; // the profile band the cached vLip / padOk / boostClear were computed for
  private readonly brakeDecel: number;
  private readonly lon: LongitudinalModel;
  private padFor: TrackLayout | null = null;
  private padKey = -1;
  /** Test option: the bot never burns the Boost item (the human-likeness lap spread measures driving, not how much fuel a lap happened to get). */
  boostItemOff = false;
  private lastVStar = 0;
  private boostBrakeTicks = 0; // ticks the burn stays off after the speed profile started falling (a brake zone is under way)
  private boostPress = false; // the Boost item is being burned this tick (Secondary held)
  private smokePress = 0; // ticks of the Secondary button still to hold for a smoke tap
  private smokeHoldTicks = 0; // ticks of Secondary still to hold for a smoke trail
  private smokeCool = 0;
  private smokeSeen = 0; // ticks the smoke condition (a missile on the bot, a chaser) has held
  private smokeSlowTicks = 0; // ticks the smoke slowdown is still kept
  /** Speed limit for fresh smoke ahead (m/s), Infinity = none: read by the BotDriver next to `speedCap`. */
  smokeCap = Infinity;
  private boostRush = 0; // ticks left of the burn-regardless window after a respawn / recovery
  private boostClear: Uint8Array | null = null; // per waypoint: 1 = no braking zone within boostClearM ahead
  private boostPassClear: Uint8Array | null = null; // ... within boostPassClearM (a bot that is passing a car burns on less road)
  /** The traffic tactics have an overtake going (set by the BotDriver from the last tick): a pass is a reason to burn the Boost. */
  passing = false;
  private boostClearFor: TrackLayout | null = null;
  private boostKey = -1;
  private delay: number;
  private patience: number;
  /** Consecutive ticks a Skyhammer has been aimed at this bot (v26: the Flares / Smoke trigger, after the skill's late time). */
  private skyAimedTicks = 0;
  private readonly spec;

  constructor(
    private skill: BotSkill,
    readonly selfIndex: number,
    spec: CarSpec,
    dt: number,
  ) {
    this.spec = spec;
    this.lon = longitudinalModel(this.spec);
    this.brakeDecel = this.lon.brakeDecel;
    this.delay = delayTicks(skill.reactionMs, dt);
    this.patience = Math.round(skill.itemPatienceS / dt);
  }

  setSkill(skill: BotSkill, dt: number): void {
    this.skill = skill;
    this.delay = delayTicks(skill.reactionMs, dt);
    this.patience = Math.round(skill.itemPatienceS / dt);
    // the per-track caches (padOk, vLip, boostClear) are keyed on the profile band of the new skill: still valid when
    // it is the same one (primed at load), recomputed when not
  }

  reset(skill: BotSkill, dt: number): void {
    this.setSkill(skill, dt);
    this.counts.fired =
      this.counts.firedNoLock =
      this.counts.dodges =
      this.counts.backward =
      this.counts.flares =
      this.counts.smoke =
      this.counts.gunTicks =
      this.counts.deployed =
        0;
    this.counts.rampTakes =
      this.counts.rampSkips =
      this.counts.rampAborts =
      this.counts.boostPass =
      this.counts.skyHoldTicks =
        0;
    this.skyAimedTicks = 0;
    this.rampApproaches = 0;
    this.counts.byItem = {};
    this.lastTarget = -1;
    this.forget();
  }

  /** Drops the decision state (a respawn or a recovery) but keeps the counters. */
  forget(): void {
    this.gunHold = false;
    this.gunSeen = 0;
    this.gunKeep = 0;
    this.press = 0;
    this.pressBack = false;
    this.flarePress = 0;
    this.frontPress = 0;
    this.grappleReset();
    this.boostPress = false;
    this.smokePress = this.smokeHoldTicks = this.smokeSeen = 0;
    this.smokeCap = Infinity;
    this.smokeSlowTicks = 0;
    this.boostRush = Math.round(TUNING.ai.combat.boostRushS / TUNING.sim.fixedDt); // burn right after a respawn / recovery
    this.flareCool = 0;
    this.flareSeen = 0;
    this.deploySeen = 0;
    this.deployHeld = 0;
    this.rearTicks = 0;
    this.cooldownTicks = 0;
    this.heldTicks = 0;
    this.lockTicks = 0;
    this.lostTicks = 0;
    this.itemTarget = 0;
    this.itemWant = 0;
    this.weave = 0;
    this.intent = "none";
    this.releaseRamp();
    this.rampDecided = -1;
  }

  /** Gives up a ramp take in progress (the bot left the racing state). */
  dropRamp(): void {
    this.releaseRamp();
  }

  private releaseRamp(): void {
    this.rampTake = -1;
    this.speedCap = Infinity;
    this.rampCommitted = false;
  }

  /** Whether the use-item (Primary fire) button is down this tick. */
  get pressing(): boolean {
    return this.press > 0 || this.gunHold;
  }

  /** Whether Look back is held this tick (a Seeker fired backward). */
  get lookBack(): boolean {
    return this.press > 0 && this.pressBack;
  }

  /** Whether the Secondary fire button (flares) is down this tick. */
  get pressingSecondary(): boolean {
    return this.flarePress > 0 || this.boostPress || this.smokePress > 0 || this.smokeHoldTicks > 0;
  }

  /** Whether the Front fire button is down this tick. */
  get pressingFront(): boolean {
    return this.frontPress > 0 || this.grappleHold;
  }

  private grappleReset(): void {
    this.grappleHold = false;
    this.grappleSeen = 0;
    this.grappleKind = 0;
    this.grappleSince = 0;
    this.grappleCorner = null;
    this.freeSeen = 0;
    this.freeTicks = 0;
  }

  /** The offset (m from the line) the bot would like for an item, 0 = none. The Tactics apply it when nothing else is on. */
  get itemOffset(): number {
    // a ramp's centre line, and the way back from it (the Tactics keep it inside the road)
    if (this.rampTake >= 0 || Math.abs(this.itemWant) > TUNING.ai.combat.itemOffsetMaxM)
      return this.itemWant + this.weave;
    return clamp(this.itemWant + this.weave, -TUNING.ai.combat.itemOffsetMaxM, TUNING.ai.combat.itemOffsetMaxM);
  }

  /** Clears the wanted offsets (the bot is recovering). */
  idle(): void {
    this.gunHold = false;
    this.gunSeen = 0;
    this.gunKeep = 0;
    this.itemTarget = 0;
    this.itemTarget = 0;
    this.itemWant = 0;
    this.weave = 0;
    this.press = 0;
    this.pressBack = false;
    this.flarePress = 0;
    this.frontPress = 0;
    this.grappleReset();
    this.boostPress = false;
    this.smokePress = this.smokeHoldTicks = this.smokeSeen = 0;
    this.smokeCap = Infinity;
    this.smokeSlowTicks = 0;
    this.flareSeen = 0;
    this.deploySeen = 0;
    this.rearTicks = 0;
    this.intent = "none";
    this.releaseRamp();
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
    this.skyAimedTicks = traffic.world.skyOn(this.selfIndex) ? this.skyAimedTicks + 1 : 0;
    this.flares(car, traffic);
    this.deployItem(car, track, mem, traffic);
    this.boostItem(car, track, mem, aLatBase);
    this.smokeItem(car, track, traffic);
    this.smokeAhead(car, traffic, mem);
    this.grappleItem(car, track, mem, traffic);
    this.towedFree(car, traffic);
    if (this.press > 0) {
      // the button is down: count it out (the item is already gone on the first tick)
      this.press--;
      this.intent = "fire";
      return;
    }
    if (this.cooldownTicks > 0) this.cooldownTicks--;
    const held = car.loadout.roof !== null; // the Primary fire weapon
    this.intent = held ? "hold" : "none";
    this.fire(car, track, mem, traffic, held);
    // a box is still wanted with a full loadout (it swaps an item), but worth less of a detour; ramps for an air box only while a mount can be filled
    const share = emptySlotShare(car.loadout);
    const boxValue = canAcceptAny(car.loadout, car.spec.perk)
      ? TUNING.ai.combat.fullLoadoutBoxValue +
        (1 - TUNING.ai.combat.fullLoadoutBoxValue) * Math.max(share, canFillAny(car.loadout, car.spec.perk) ? 0.5 : 0)
      : 0;
    this.offsets(car, track, mem, traffic, canFillAny(car.loadout, car.spec.perk), boxValue, aLatBase, dt);
    if (this.weave !== 0 && this.press === 0 && (this.intent as CombatIntent) !== "aim") this.intent = "dodge";
  }

  /**
   * v40 arena: one tick without a racing line (ai/arena/ArenaBrain). The Primary weapons fire by the same lock rules as in a race (the
   * "good shot" race-position test never holds in an arena, so the patience rule decides); the rear items are used by the brain's
   * situation: oil / spikes / mines / barriers behind a chaser, the Boost on a long open run, Smoke when fleeing. Front items are left alone.
   */
  stepArena(
    car: Car,
    track: TrackLayout,
    mem: ControlMemory,
    traffic: Traffic | null,
    race: BotRaceView | null,
    a: { chaserM: number; wantBoost: boolean; fleeing: boolean },
  ): void {
    if (!traffic || (race && !race.racing) || car.wrecked) {
      this.idle();
      return;
    }
    const C = TUNING.ai.combat;
    this.inArena = true;
    this.skyAimedTicks = traffic.world.skyOn(this.selfIndex) ? this.skyAimedTicks + 1 : 0;
    this.flares(car, traffic);
    this.towedFree(car, traffic);
    if (this.smokePress > 0) this.smokePress--;
    if (this.smokeCool > 0) this.smokeCool--;
    const rear = car.loadout.rear;
    const rid = rear !== null && rear.charges > 0 ? rear.id : "";
    if (this.deployHeld > 0 && rid === "") this.deployHeld = 0;
    // rear items: the situation decides (the plain use of one button: `flarePress` is the shared Secondary tap)
    this.boostPress = rid === "boost" && a.wantBoost;
    if (this.flarePress === 0 && (rid === "oil" || rid === "spikes" || rid === "barrier" || rid === "mine")) {
      this.deploySeen = a.chaserM >= C.deployMinM && a.chaserM <= C.deployRangeM[1] ? this.deploySeen + 1 : 0;
      if (this.deploySeen >= this.delay + 4) {
        this.flarePress = C.pressTicks;
        this.counts.deployed++;
        this.counts.byItem[rid] = (this.counts.byItem[rid] ?? 0) + 1;
        this.deploySeen = 0;
      }
    }
    if (rid === "smoke" && a.fleeing && this.smokePress === 0 && this.smokeCool === 0 && a.chaserM < C.smokeChaseM) {
      this.smokePress = C.pressTicks;
      this.smokeCool = Math.ceil(C.smokeCooldownS / TUNING.sim.fixedDt);
      this.counts.smoke++;
      this.counts.byItem.smoke = (this.counts.byItem.smoke ?? 0) + 1;
    }
    if (this.press > 0) {
      this.press--;
      this.intent = "fire";
      return;
    }
    if (this.cooldownTicks > 0) this.cooldownTicks--;
    const held = car.loadout.roof !== null;
    this.intent = held ? "hold" : "none";
    this.fire(car, track, mem, traffic, held);
  }

  // ------------------------------------------------------------------ firing

  private fire(car: Car, track: TrackLayout, mem: ControlMemory, traffic: Traffic, held: boolean): void {
    const C = TUNING.ai.combat;
    if (!held || car.loadout.roof!.id !== "gatling") {
      this.gunHold = false;
      this.gunSeen = 0;
      this.gunKeep = 0;
    }
    if (!held) {
      this.heldTicks = 0;
      this.lockTicks = 0;
      this.lostTicks = 0;
      this.rearTicks = 0;
      return;
    }
    this.heldTicks++;
    switch (car.loadout.roof!.id) {
      case "darts":
        this.fireDarts(car, traffic);
        return;
      case "tailgunner":
        this.fireTailgunner(car, traffic);
        return;
      case "hornet":
        this.fireHornet(car, traffic);
        return;
      case "gatling":
        this.fireGatling(car, traffic);
        return;
      case "chainshot":
        this.fireChain(car, traffic);
        return;
      case "skyhammer":
        this.fireSkyhammer(car, track, traffic);
        return;
      default:
        this.fireSeeker(car, mem, traffic, C);
    }
  }

  /** A target the bot may shoot at: not a wreck and not a parked dummy (the map's static targets). */
  private static shootable(t: Car): boolean {
    return !t.wrecked && !t.isProtected && t.role !== "dummy";
  }

  /** `shootable` negated, as a stable function (the gatling's skip predicate: no closure per tick). */
  private static readonly notShootable = (t: Car): boolean => !Combat.shootable(t);

  /** Presses Primary (Look back too when `back`): the item is used on the first tick of the press. */
  private press1(item: string, target: Car | null, traffic: Traffic, back = false): void {
    const idx = target ? traffic.world.cars.indexOf(target) : -1;
    this.counts.fired++;
    this.counts.byItem[item] = (this.counts.byItem[item] ?? 0) + 1;
    if (back) this.counts.backward++;
    this.lastTarget = idx;
    this.press = TUNING.ai.combat.pressTicks;
    this.pressBack = back;
    this.intent = "fire";
    this.lockTicks = 0;
    this.rearTicks = 0;
  }

  private fireSeeker(car: Car, mem: ControlMemory, traffic: Traffic, C: typeof TUNING.ai.combat): void {
    const world = traffic.world;
    const target = missileLockTarget(car, world.cars, world.smoke);
    if (!target) {
      if (++this.lostTicks > C.lockLostTicks) this.lockTicks = 0;
      // no lock ahead: a car that has stayed close behind gets the Seeker backward (Look back held)
      const rear = rearLockTarget(car, world.cars, world.smoke);
      const dist = rear ? Math.hypot(rear.position.x - car.position.x, rear.position.z - car.position.z) : Infinity;
      if (rear && Combat.shootable(rear) && dist <= C.rearSeekerRangeM) {
        this.rearTicks++;
        this.intent = "aim";
        if (this.rearTicks >= this.delay + Math.round(this.patience * 0.5)) this.press1("missile", rear, traffic, true);
      } else this.rearTicks = 0;
      return;
    }
    this.rearTicks = 0;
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
    if (!this.inArena && f && idx >= 0 && idx < world.racers) {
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
    this.press1("missile", target, traffic);
  }

  /** Darts: a car on the nose line (the dart flies straight), one shot per cooldown. */
  private fireDarts(car: Car, traffic: Traffic): void {
    const C = TUNING.ai.combat;
    const t = lockTarget(
      car,
      traffic.world.cars,
      "front",
      C.dartRangeM,
      this.inArena ? TUNING.ai.arena.dartConeDeg : C.dartConeDeg,
    );
    if (!t || !Combat.shootable(t)) {
      this.lockTicks = 0;
      return;
    }
    this.lockTicks++;
    this.intent = "aim";
    if (this.lockTicks < this.delay || this.cooldownTicks > 0) return;
    this.cooldownTicks = Math.ceil(TUNING.weapons.darts.cooldown / TUNING.sim.fixedDt);
    this.press1("darts", t, traffic);
    this.lockTicks = this.delay; // the next shot needs no new reaction while the car stays on the nose
  }

  /** Set by `stepArena` (a bot in an arena match never steps the race brain): the arena numbers apply. */
  private inArena = false;
  private readonly chainCand: Car[] = [];

  /**
   * Chain shot: looks for cars in the corridor ahead (15..70 m, inside the span's reach of the nose line, in line of sight, same
   * level). Two side by side (within chainPairAlongM of each other along the road, both inside chainPairLatM) are the payoff and
   * are shot at the reaction time; a lone car on the nose line (chainSoloLatM) after chainSoloWaitS more. One shot per cooldown.
   */
  private fireChain(car: Car, traffic: Traffic): void {
    const C = TUNING.ai.combat;
    const W = TUNING.weapons.chainshot;
    const world = traffic.world;
    const cand = this.chainCand;
    cand.length = 0;
    let solo: Car | null = null;
    let soloAhead = Infinity;
    for (const t of world.cars) {
      if (t === car || !Combat.shootable(t)) continue;
      const dx = t.position.x - car.position.x;
      const dz = t.position.z - car.position.z;
      const ahead = dx * car.forward.x + dz * car.forward.z;
      if (ahead < C.chainMinM || ahead > C.chainMaxM) continue;
      // the chain flies at its own speed along the nose (it takes none of the bot's): when it would get there, and where the car will be sideways then
      const vAlong = t.velocity.x * car.forward.x + t.velocity.z * car.forward.z;
      const closing = W.speed - vAlong;
      if (closing < W.speed * 0.3) continue;
      const tHit = Math.max(0, ahead - W.spawnAhead) / closing;
      if (tHit * W.speed > W.rangeM * 0.92) continue; // it would fall short
      const lat =
        dx * car.right.x + dz * car.right.z + (t.velocity.x * car.right.x + t.velocity.z * car.right.z) * tHit;
      if (Math.abs(lat) > C.chainPairLatM) continue;
      if (Math.abs(t.position.y - car.position.y) > TUNING.weapons.chainshot.heightWindowM) continue;
      if (world.los !== null && !world.los(car, t)) continue;
      cand.push(t);
      if (Math.abs(lat) <= C.chainSoloLatM && ahead < soloAhead) {
        solo = t;
        soloAhead = ahead;
      }
    }
    let pair: Car | null = null;
    for (let i = 0; i < cand.length && pair === null; i++) {
      for (let j = i + 1; j < cand.length; j++) {
        const a = cand[i]!;
        const b = cand[j]!;
        const la = (a.position.x - car.position.x) * car.right.x + (a.position.z - car.position.z) * car.right.z;
        const lb = (b.position.x - car.position.x) * car.right.x + (b.position.z - car.position.z) * car.right.z;
        const aa = (a.position.x - car.position.x) * car.forward.x + (a.position.z - car.position.z) * car.forward.z;
        const ab = (b.position.x - car.position.x) * car.forward.x + (b.position.z - car.position.z) * car.forward.z;
        // side by side: close along the road, and the pair's middle is near the nose line (the span is centred on it)
        const mid = (la + lb) * 0.5;
        if (Math.abs(aa - ab) <= C.chainPairAlongM && Math.abs(mid) <= C.chainSoloLatM + 0.8) {
          pair = aa <= ab ? a : b;
          break;
        }
      }
    }
    const target = pair ?? solo;
    if (target === null) {
      this.lockTicks = 0;
      return;
    }
    this.lockTicks++;
    this.intent = "aim";
    const wait = pair !== null ? this.delay : this.delay + Math.round(C.chainSoloWaitS / TUNING.sim.fixedDt);
    if (this.lockTicks < wait || this.cooldownTicks > 0) return;
    this.cooldownTicks = Math.ceil(TUNING.weapons.chainshot.cooldown / TUNING.sim.fixedDt);
    this.press1("chainshot", target, traffic);
    this.lockTicks = 0;
  }

  /** Gatling: hold Primary while a target stays in the turret's cone with line of sight (see the file header). */
  private fireGatling(car: Car, traffic: Traffic): void {
    const C = TUNING.ai.combat;
    const G = TUNING.weapons.gatling;
    const dt = TUNING.sim.fixedDt;
    const aggr = this.skill.aggression;
    const world = traffic.world;
    const item = car.loadout.roof!;
    const los = world.los ?? undefined;
    // while holding, anything the gun reaches counts; to open fire the car must be inside the bot's own range
    const range = this.gunHold ? G.range : Math.min(G.range, lerp2(C.gatlingRangeM, aggr));
    const target = gatlingTarget(car, world.cars, "front", range, G.coneDeg, los, Combat.notShootable);
    const hot = car.gun.locked || item.heat >= C.gatlingHeatStop;
    if (hot) {
      this.gunHold = false;
      this.gunSeen = 0;
      this.gunKeep = 0;
      return;
    }
    if (target) {
      this.gunSeen++;
      this.gunKeep = Math.round(lerp2(C.gatlingKeepS, aggr) / dt);
      const wait = Math.max(this.delay, Math.round(lerp2(C.gatlingStartDelayS, aggr) / dt));
      if (!this.gunHold && this.gunSeen >= wait && item.heat <= 0.7) {
        this.gunHold = true;
        this.counts.fired++;
        this.counts.byItem.gatling = (this.counts.byItem.gatling ?? 0) + 1;
        this.lastTarget = world.cars.indexOf(target);
      }
    } else {
      this.gunSeen = 0;
      if (this.gunHold && --this.gunKeep <= 0) this.gunHold = false;
    }
    if (this.gunHold) {
      this.counts.gunTicks++;
      this.intent = "fire";
    } else if (target) this.intent = "aim";
  }

  /** Tail-gunner: a car close behind (the rear lock). */
  private fireTailgunner(car: Car, traffic: Traffic): void {
    const C = TUNING.ai.combat;
    const t = rearLockTarget(car, traffic.world.cars, traffic.world.smoke);
    const dist = t ? Math.hypot(t.position.x - car.position.x, t.position.z - car.position.z) : Infinity;
    if (!t || !Combat.shootable(t) || dist > C.tailRangeM) {
      this.lockTicks = 0;
      return;
    }
    this.lockTicks++;
    this.intent = "aim";
    if (this.lockTicks < this.delay) return;
    this.press1("tailgunner", t, traffic);
  }

  /**
   * Skyhammer (v26, docs/AI.md "Skyhammer"). The game picks the best-placed racer still racing; the bot picks it from its delayed view of
   * the race positions. No target, or the bot itself under a roof (the press would be refused): no press and no waiting. Otherwise it
   * fires after the usual item patience; hard and expert hold while that target is under cover now or will be when the missile lands
   * (the covered arc ranges of the track, ai/coverMap.ts, the target's arc plus its speed times the flight time), up to `holdCapS`
   * of holding the item.
   */
  private fireSkyhammer(car: Car, track: TrackLayout, traffic: Traffic): void {
    const C = TUNING.ai.combat;
    const world = traffic.world;
    const f = traffic.frameAt(0);
    let ti = -1;
    if (f) {
      let best = Infinity;
      let bestD = Infinity;
      const me = this.selfIndex;
      for (let j = 0; j < world.racers && j < f.count; j++) {
        if (j === me || f.wrecked[j] === 1 || world.racerLive[j] === 0 || f.protect[j] === 1) continue; // the press skips a protected car (v28)
        const pos = f.racePos[j]!;
        const d = Math.hypot(f.x[j]! - f.x[me]!, f.z[j]! - f.z[me]!);
        // level racers (an arena): the nearest, as the press does (pickSkyTarget)
        if (pos < best || (pos === best && d < bestD)) {
          best = pos;
          bestD = d;
          ti = j;
        }
      }
    }
    if (!f || ti < 0) {
      this.lockTicks = 0;
      return;
    }
    const map = coverMap(track);
    if (coveredIn(map, f.s[this.selfIndex]!)) {
      this.lockTicks = 0; // under a roof: the game refuses the press
      return;
    }
    this.lockTicks++;
    this.intent = "aim";
    if (this.lockTicks < this.patience + this.delay) return;
    const target = world.cars[ti]!;
    if (this.skill.push >= C.skyHoldMinPush && this.heldTicks < Math.round(C.holdCapS / TUNING.sim.fixedDt)) {
      const flightS = skyFlightTime(car.position, target.position);
      if (skyShouldHold(map, f.s[ti]!, f.vAlong[ti]!, flightS, C.skyImpactSlackM)) {
        this.counts.skyHoldTicks++;
        return;
      }
    }
    this.press1("skyhammer", target, traffic);
  }

  /** Hornet: at least hornetMinTargets cars locked at once, or one after the patience. */
  private fireHornet(car: Car, traffic: Traffic): void {
    const C = TUNING.ai.combat;
    const world = traffic.world;
    const locked = hornetLockTargets(car, world.cars, "front", world.smoke).filter((t) => Combat.shootable(t));
    if (locked.length === 0) {
      this.lockTicks = 0;
      return;
    }
    this.lockTicks++;
    this.intent = "aim";
    if (this.lockTicks < this.delay) return;
    if (locked.length >= C.hornetMinTargets || this.lockTicks >= this.patience + this.delay)
      this.press1("hornet", locked[0]!, traffic);
  }

  /**
   * A Skyhammer is aimed at the bot and has been for the skill's late time (easy answers late, expert at once; the reaction time
   * comes on top in `flares` / `smokeItem`). The cruise takes at least 2 s, so even an easy bot has time. No weave, no braking:
   * neither helps against it.
   */
  private skyAnswer(): boolean {
    const late = Math.round(lerp2(TUNING.ai.combat.skyDefendLateS, this.skill.aggression) / TUNING.sim.fixedDt);
    return this.skyAimedTicks > late;
  }

  /** Flares (Secondary fire): a homing projectile aimed at the bot inside the flare range for the reaction time. */
  private flares(car: Car, traffic: Traffic): void {
    if (this.flarePress > 0) this.flarePress--;
    if (this.frontPress > 0) this.frontPress--;
    if (this.flareCool > 0) this.flareCool--;
    const rear = car.loadout.rear;
    if (rear === null || rear.id !== "flares" || rear.charges <= 0) {
      this.flareSeen = 0;
      return;
    }
    const C = TUNING.ai.combat;
    const world = traffic.world;
    const range = lerp2(C.flareRangeM, this.skill.aggression);
    let threat = false;
    for (let k = 0; k < world.missileCount && !threat; k++) {
      if (world.mTarget[k] !== this.selfIndex || world.mWeave[k]! > 1) continue; // (a chain is unguided: flares and smoke do nothing)
      const dx = car.position.x - world.mx[k]!;
      const dz = car.position.z - world.mz[k]!;
      if (Math.hypot(dx, dz) <= range && dx * world.mdx[k]! + dz * world.mdz[k]! > 0) threat = true;
    }
    if (!threat && this.skyAnswer()) threat = true;
    this.flareSeen = threat ? this.flareSeen + 1 : 0;
    if (this.flareSeen >= this.delay && this.flarePress === 0 && this.flareCool === 0) {
      this.flarePress = C.pressTicks;
      this.flareCool = Math.ceil(C.flareCooldownS / TUNING.sim.fixedDt);
      this.flareSeen = 0;
      this.counts.flares++;
    }
  }

  /** `boxBesideStopped` for this bot (see there). */
  private stoppedBesideBox(track: TrackLayout, f: TrafficFrame | null, sp: Spot, L: number): boolean {
    return f !== null && boxBesideStopped(f, this.selfIndex, sp.s, sp.lat, L, this.spec.width / 2, track, sp.piece);
  }

  /**
   * One candidate of the nearest wanted box or pad search (scratch in `pick*`). Spots within C.rowTieM along the road are one
   * row (MapDefinition.itemRows): of those, the box nearest to where the bot already steers wins, so it takes the cheapest
   * box of a row and keeps that choice instead of flipping sides.
   */
  private consider(sp: Spot, ahead: number, detourMax: number): void {
    const C = TUNING.ai.combat;
    if (ahead < -C.passedM - sp.half || ahead > C.boxRangeM) return;
    if (sp.detour > detourMax || !sp.onRoad) return;
    const lineHere = this.pickLineHere;
    const lat = Math.abs(sp.lat - lineHere - this.itemTarget);
    if (ahead > this.pickAhead + C.rowTieM) return;
    if (ahead > this.pickAhead - C.rowTieM && lat >= this.pickLat) return;
    this.pickAhead = ahead;
    this.pickLat = lat;
    // blended in from the edge of the range to `fullM` before the spot; the offset is then the spot's lateral minus the line's
    const frac = clamp((C.boxRangeM - ahead) / (C.boxRangeM - C.fullM), 0, 1);
    this.pickBest = frac * (sp.lat - lineHere);
  }

  /**
   * Per waypoint: 1 = the bot's own speed profile has no big drop (braking zone) within `boostClearM` ahead (lerped by the skill's
   * push: a corner exit onto a short straight is enough for an expert), or within `boostPassClearM` for `pass`. Cached per track and skill.
   */
  private boostClearMap(track: TrackLayout, aLatBase: number, pass = false): Uint8Array {
    const key = profileKey(aLatBase, this.skill.highSpeedFear);
    if (this.boostClear && this.boostClearFor === track && this.boostKey === key)
      return pass ? this.boostPassClear! : this.boostClear;
    const C = TUNING.ai.combat;
    const line = racingLine(track);
    const prof = speedProfile(line, this.spec, aLatBase, this.skill.highSpeedFear);
    const n = line.n;
    const h = track.length / n;
    const look = Math.max(1, Math.round(C.padBrakeLookM / h));
    // brake[i] = 1 where a big drop of the profile begins; clear[i] = no such point within the search window ahead
    const brake = new Uint8Array(n);
    for (let i = 0; i < n; i++) brake[i] = prof[i]! - prof[(i + look) % n]! > C.padBrakeDropMs ? 1 : 0;
    const mapFor = (clearM: number): Uint8Array => {
      const clear = new Uint8Array(n);
      const ahead = Math.min(n, Math.round(clearM / h));
      for (let i = 0; i < n; i++) {
        let ok = 1;
        for (let k = 0; k < ahead; k++) {
          if (brake[(i + k) % n]) {
            ok = 0;
            break;
          }
        }
        clear[i] = ok;
      }
      return clear;
    };
    this.boostClear = mapFor(lerp2(C.boostClearM, this.skill.push));
    this.boostPassClear = this.skill.push >= C.boostPassMinPush ? mapFor(C.boostPassClearM) : this.boostClear;
    this.boostClearFor = track;
    this.boostKey = key;
    return pass ? this.boostPassClear : this.boostClear;
  }

  /**
   * Boost (rear item, hold Secondary): burn while the road ahead has no braking zone within boostClearM and the car is
   * below its boost cap; let go before a braking zone (the fuel is kept). Right after a respawn or recovery it burns
   * regardless of the road ahead (boostRushS), still below the cap. Deterministic: no RNG.
   */
  private boostItem(car: Car, track: TrackLayout, mem: ControlMemory, aLatBase: number): void {
    const rear = car.loadout.rear;
    if (this.boostItemOff || rear === null || rear.id !== "boost" || rear.charges <= 0) {
      this.boostPress = false;
      return;
    }
    if (this.boostRush > 0) this.boostRush--;
    const cap = (this.spec.boostMaxSpeedKmh / 3.6) * TUNING.ai.combat.boostCapFrac;
    let clear = this.boostClearMap(track, aLatBase)[mem.lineIndex] === 1;
    // passing a car: a short clear stretch is enough (the burn makes the pass, and it is let go before a braking zone as ever)
    if (!clear && this.passing && this.boostClearMap(track, aLatBase, true)[mem.lineIndex] === 1) {
      clear = true;
      this.counts.boostPass++;
    }
    // Half way down a brake zone the profile's remaining drop is under the threshold and the road reads "clear": the bot lit the
    // Boost in the middle of a brake zone and went off at the corner. While the profile speed is falling, no burn.
    if (mem.vStar < this.lastVStar - 0.02 && mem.vStar < car.forwardSpeed)
      this.boostBrakeTicks = Math.round(TUNING.ai.combat.boostBrakeHoldS / TUNING.sim.fixedDt);
    else if (this.boostBrakeTicks > 0) this.boostBrakeTicks--;
    this.lastVStar = mem.vStar;
    const want = (clear || this.boostRush > 0) && car.forwardSpeed < cap && this.boostBrakeTicks === 0;
    if (want && !this.boostPress) this.counts.byItem.boost = (this.counts.byItem.boost ?? 0) + 1;
    this.boostPress = want;
  }

  /** Is waypoint `idx` in a corner, or does one turn in within `ahead` m? (A braking zone for the bot's purposes.) */
  private static nearCorner(track: TrackLayout, idx: number, ahead: number): boolean {
    const n = racingLine(track).n;
    const h = track.length / n;
    for (const c of cornersOf(track)) {
      const len = (c.end - c.start + n) % n;
      if ((idx - c.start + n) % n <= len) return true;
      if (((c.start - idx + n) % n) * h <= ahead) return true;
    }
    return false;
  }

  /**
   * Is an ice lane (a frozen map's ploughed road: a blast there makes a hole) ahead within `deployIceWaitM` but the bot not on
   * it yet? False on the ice itself and on maps without one.
   */
  private static iceLaneSoon(track: TrackLayout, idx: number): boolean {
    const wait = TUNING.ai.combat.deployIceWaitM;
    const L = track.length;
    const h = L / racingLine(track).n;
    const sMe = idx * h;
    const onIce = (s: number): boolean => {
      const sp = track.spotAt(((s % L) + L) % L, 0, 0);
      return track.onIceLane(sp.position.x, sp.position.z);
    };
    if (onIce(sMe)) return !onIce(sMe - 12); // the drop point lies a few metres behind the car: wait until it is on the ice too
    for (let a = 40; a <= wait; a += 40) if (onIce(sMe + a)) return true;
    return false;
  }

  /**
   * Smoke (rear item, Secondary): a tap when a homing projectile is on the bot inside the flare range for the reaction time,
   * or a racer is close behind on a similar line; a chaser very close also gets a trail for a moment. Deterministic.
   */
  private smokeItem(car: Car, track: TrackLayout, traffic: Traffic): void {
    if (this.smokePress > 0) this.smokePress--;
    if (this.smokeHoldTicks > 0) this.smokeHoldTicks--;
    if (this.smokeCool > 0) this.smokeCool--;
    const rear = car.loadout.rear;
    if (rear === null || rear.id !== "smoke" || rear.charges <= 0) {
      this.smokeSeen = 0;
      this.smokeHoldTicks = 0;
      return;
    }
    const C = TUNING.ai.combat;
    const world = traffic.world;
    const range = lerp2(C.flareRangeM, this.skill.aggression);
    let threat = false;
    for (let k = 0; k < world.missileCount && !threat; k++) {
      if (world.mTarget[k] !== this.selfIndex || world.mWeave[k]! > 1) continue; // (a chain is unguided: flares and smoke do nothing)
      const dx = car.position.x - world.mx[k]!;
      const dz = car.position.z - world.mz[k]!;
      if (Math.hypot(dx, dz) <= range && dx * world.mdx[k]! + dz * world.mdz[k]! > 0) threat = true;
    }
    if (!threat && this.skyAnswer()) threat = true;
    let chaser = false;
    let close = false;
    const f = traffic.frameAt(0);
    const me = this.selfIndex;
    if (f) {
      const trackLen = track.length;
      for (let j = 0; j < f.count && j < world.racers; j++) {
        if (j === me || f.wrecked[j] === 1) continue;
        const rel = f.s[j]! - f.s[me]!;
        const behind = -(rel - trackLen * Math.round(rel / trackLen));
        if (behind <= 0 || behind > C.smokeChaseM) continue;
        if (Math.abs(f.d[j]! - f.d[me]!) > C.deployLineM) continue;
        if (onOtherRoad(track, f.s[j]!, f.piece[j]!, f.piece[me]!)) continue; // behind on the other road of a fork
        chaser = true;
        if (behind <= C.smokeHoldM) close = true;
      }
    }
    this.smokeSeen = threat || chaser ? this.smokeSeen + 1 : 0;
    if (this.smokeSeen >= this.delay && this.smokePress === 0 && this.smokeHoldTicks === 0 && this.smokeCool === 0) {
      this.smokePress = C.pressTicks;
      this.smokeCool = Math.ceil(C.smokeCooldownS / TUNING.sim.fixedDt);
      this.smokeSeen = 0;
      if (close && !threat) this.smokeHoldTicks = Math.round(C.smokeHoldS / TUNING.sim.fixedDt);
      this.counts.smoke++;
      this.counts.byItem.smoke = (this.counts.byItem.smoke ?? 0) + 1;
    }
  }

  /** The largest |kappa| of the racing line over the next `metres` from waypoint `idx`. */
  private static lineKappaAhead(track: TrackLayout, idx: number, metres: number): number {
    const line = racingLine(track);
    const n = line.n;
    const steps = Math.max(1, Math.round(metres / (track.length / n)));
    let k = 0;
    for (let j = 0; j <= steps; j += 2) k = Math.max(k, Math.abs(line.kappa[(idx + j) % n]!));
    return k;
  }

  /**
   * Grapple (front item, Front fire). See the file header. Deterministic: no RNG (the anchor decision is a seeded hash per corner
   * and lap), nothing allocated per tick.
   */
  private grappleItem(car: Car, track: TrackLayout, mem: ControlMemory, traffic: Traffic): void {
    if (this.grappleCool > 0) this.grappleCool--;
    const front = car.loadout.front;
    const world = traffic.world;
    const tethers = world.tethers;
    if (front === null || front.id !== "grapple" || tethers === null) {
      this.grappleHold = false;
      this.grappleSeen = 0;
      this.grappleKind = 0;
      return;
    }
    const C = TUNING.ai.combat;
    const me = this.selfIndex;
    // never on the way to a mandatory jump: a harpoon reels the bot onto a slower car, and both reach the lip too slow to clear the gap
    const sMe = traffic.frameAt(0)?.s[me];
    const jumpAhead = (padM: number): boolean =>
      track.jumps.length > 0 && sMe !== undefined && inJumpZone(track.jumps, sMe, track.length, padM);
    if (this.grappleKind !== 0) {
      // a throw is on: hold while it should reel / swing, let go when it is over
      this.grappleSince++;
      const n = tethers.forCar(me, this.towBuf);
      let mine: Tether | null = null;
      for (let i = 0; i < n; i++) if (this.towBuf[i]!.owner === me) mine = this.towBuf[i]!;
      const flight = Math.round(0.5 / TUNING.sim.fixedDt); // the bolt's flight: hold through it
      if (mine === null) {
        if (this.grappleSince > flight) {
          this.grappleHold = false;
          this.grappleKind = 0;
        }
        return;
      }
      if (this.grappleKind === 1) {
        const near = mine.length <= C.grappleReleaseM;
        const corner = Combat.lineKappaAhead(track, mem.lineIndex, C.grappleReleaseLookM) > C.grappleCornerKappa;
        if (near || corner || jumpAhead(0)) this.grappleHold = false;
      } else {
        const cn = this.grappleCorner;
        const nw = racingLine(track).n;
        const past = cn === null ? 0 : (mem.lineIndex - cn.exit + nw) % nw;
        if (cn === null || (past > 0 && past < nw / 2)) this.grappleHold = false;
      }
      return;
    }
    if (
      front.charges <= 0 ||
      this.grappleCool > 0 ||
      car.forwardSpeed < C.grappleMinSpeedMs ||
      jumpAhead(C.grappleJumpPadM)
    ) {
      this.grappleSeen = 0;
      return;
    }
    const gw = this.gworld;
    gw.cars = world.cars;
    gw.veil = world.smoke;
    gw.tethers = tethers;
    // 1. the harpoon: a racer ahead on a straight
    const p = grappleProbe(gw, car, me, this.gprobe);
    if (p.mode === "harpoon" && p.target !== null && Combat.shootable(p.target)) {
      const ok =
        p.dist >= C.grappleHarpoonMinM &&
        p.dist <= C.grappleHarpoonMaxM &&
        Combat.lineKappaAhead(track, mem.lineIndex, C.grappleLookM) < C.grappleStraightKappa;
      this.grappleSeen = ok ? this.grappleSeen + 1 : 0;
      if (this.grappleSeen >= this.delay + 2) {
        this.lastTarget = world.cars.indexOf(p.target);
        this.grappleThrow(1, null);
      }
      return;
    }
    this.grappleSeen = 0;
    // 2. the anchor: at a listed corner entry, skill permitting
    if (p.mode !== "anchor" || car.forwardSpeed < C.grappleAnchorMinSpeedMs) return;
    const line = racingLine(track);
    const list = grappleCorners(track);
    if (list.length === 0) return;
    const cn = cornerAtEntry(list, mem.lineIndex, line.n, track.length / line.n, C.grappleAnchorLeadM);
    if (cn === null) return;
    const use = clamp((this.skill.aggression - C.grappleAnchorUseLo) / C.grappleAnchorUseSpan, 0, 1);
    const roll = rampHash(this.seed, this.selfIndex, 1000 + cn.index, this.grappleLaps++);
    if (roll < use) this.grappleThrow(2, cn);
    else this.grappleCool = Math.round(4 / TUNING.sim.fixedDt); // declined: do not draw again every tick
  }

  private grappleThrow(kind: 1 | 2, corner: GrappleCorner | null): void {
    const C = TUNING.ai.combat;
    this.frontPress = C.pressTicks;
    this.grappleHold = true;
    this.grappleKind = kind;
    this.grappleSince = 0;
    this.grappleCorner = corner;
    this.grappleCool = Math.round(C.grappleCooldownS / TUNING.sim.fixedDt);
    this.counts.grapple++;
    if (kind === 2) this.counts.grappleAnchor++;
    this.counts.byItem.grapple = (this.counts.byItem.grapple ?? 0) + 1;
  }

  /**
   * A harpoon of someone else's is on the bot: after a skill-dependent delay it steers hard with the drift button for a moment
   * (the cable's slip rule cuts it). `breakFreeSteer` carries the order to the BotDriver.
   */
  private towedFree(car: Car, traffic: Traffic): void {
    if (this.freeTicks > 0) this.freeTicks--;
    const tethers = traffic.world.tethers;
    if (tethers === null || car.wrecked) {
      this.freeSeen = 0;
      return;
    }
    const n = tethers.forCar(this.selfIndex, this.towBuf);
    let towed = false;
    for (let i = 0; i < n; i++) {
      const t = this.towBuf[i]!;
      if (t.kind === "harpoon" && t.owner !== this.selfIndex) towed = true;
    }
    this.freeSeen = towed ? this.freeSeen + 1 : 0;
    const delay = Math.round(lerp2(TUNING.ai.combat.grappleFreeDelayS, this.skill.aggression) / TUNING.sim.fixedDt);
    if (towed && this.freeSeen === delay) {
      this.freeTicks = Math.round(TUNING.ai.combat.grappleFreeS / TUNING.sim.fixedDt);
      this.freeSide = car.yawRate >= 0 ? 1 : -1;
      this.counts.grappleFree++;
    }
  }

  /** Fresh dense smoke on the way ahead (any cloud): a small, soft speed limit, kept a moment after (see the file header). */
  private smokeAhead(car: Car, traffic: Traffic, mem: ControlMemory): void {
    const smoke = traffic.world.smoke;
    const C = TUNING.ai.combat;
    let occ = 0;
    if (smoke !== null && smoke.count > 0) {
      const p = car.position;
      const look = C.smokeSlowLookM;
      occ = smoke.segmentOcclusion(p.x, p.y, p.z, p.x + car.forward.x * look, p.y, p.z + car.forward.z * look);
    }
    if (occ >= C.smokeSlowOcc) this.smokeSlowTicks = Math.round(C.smokeSlowHoldS / TUNING.sim.fixedDt);
    else if (this.smokeSlowTicks > 0) this.smokeSlowTicks--;
    this.smokeCap = this.smokeSlowTicks > 0 ? Math.max(C.smokeMinSpeedMs, mem.vStar * (1 - C.smokeSlowFrac)) : Infinity;
  }

  /** Rear deployables (Secondary): drop one behind a chaser at a sensible place (see the file header). */
  private deployItem(car: Car, track: TrackLayout, mem: ControlMemory, traffic: Traffic): void {
    const rear = car.loadout.rear;
    const id = rear?.id;
    if (!rear || rear.charges <= 0 || (id !== "oil" && id !== "spikes" && id !== "barrier" && id !== "mine")) {
      this.deploySeen = 0;
      this.deployHeld = 0;
      return;
    }
    this.deployHeld++;
    if (this.flarePress > 0) return; // the button is down: the item goes on its first tick
    const f = traffic.frameAt(0);
    if (!f) return;
    const C = TUNING.ai.combat;
    const me = this.selfIndex;
    const L = track.length;
    // v31: never on a mandatory jump's run-up, chasm or landing (a slick or a mine there costs a car its jump)
    if (track.jumps.length > 0 && inJumpZone(track.jumps, f.s[me]!, L, 15)) {
      this.deploySeen = 0;
      return;
    }
    const range = lerp2(C.deployRangeM, this.skill.aggression);
    let chaser = false;
    let farBehind = false;
    let unfair = false;
    for (let j = 0; j < f.count && j < traffic.world.racers; j++) {
      if (j === me || f.wrecked[j] === 1) continue;
      let rel = f.s[j]! - f.s[me]!;
      rel -= L * Math.round(rel / L);
      const behind = -rel;
      if (behind <= 0) continue;
      if (onOtherRoad(track, f.s[j]!, f.piece[j]!, f.piece[me]!)) continue; // on the other road of a fork: nothing to catch the drop
      if (behind <= C.deployFarM) farBehind = true;
      if (behind >= C.deployMinM && behind <= range && Math.abs(f.d[j]! - f.d[me]!) <= C.deployLineM) chaser = true;
      // a barrier is a wall (1200 kg): never dropped in front of a car on this line that could not see and steer round it in
      // time (a trap at 0.8 s wedged the pack behind the first car to hit it), also when the bot only unloads it
      if (
        id === "barrier" &&
        Math.abs(f.d[j]! - f.d[me]!) <= C.deployLineM &&
        behind / Math.max(f.vAlong[j]!, C.deployBarrierMinSpeedMs) < C.deployBarrierReactS
      )
        unfair = true;
    }
    const leader = f.racePos[me] === 1;
    const unload = !leader && farBehind && this.deployHeld >= Math.round(C.deployHoldCapS / TUNING.sim.fixedDt);
    if ((!chaser && !unload) || unfair) {
      this.deploySeen = 0;
      return;
    }
    this.deploySeen++;
    if (this.deploySeen < this.delay) return;
    const idx = mem.lineIndex;
    const corner = Combat.nearCorner(track, idx, C.deployCornerM);
    const narrow = track.halfWidthAt(idx) <= C.deployNarrowHalfM;
    const straight = Math.abs(mem.steer) < C.straightSteer && !corner;
    // a mine dropped on an ice lane also breaks the ice (a hole behind the bot): hold it for an ice lane that starts soon
    const iceSoon = id === "mine" && Combat.iceLaneSoon(track, mem.lineIndex);
    if (iceSoon && !unload) return; // patience does not apply: the lane is a few seconds away
    const good = id === "mine" || (id === "barrier" ? straight : corner || narrow);
    const patient = this.deploySeen >= this.patience + this.delay;
    if (!(good || patient || unload)) return;
    this.flarePress = C.pressTicks;
    this.counts.deployed++;
    this.counts.byItem[id] = (this.counts.byItem[id] ?? 0) + 1;
    this.deploySeen = 0;
  }

  // ------------------------------------------------------------------ boxes, pads, dodge

  private offsets(
    car: Car,
    track: TrackLayout,
    mem: ControlMemory,
    traffic: Traffic,
    wantsBox: boolean,
    boxValue: number,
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
    this.pickBest = 0;
    this.pickAhead = Infinity;
    this.pickLat = Infinity;
    this.pickLineHere = lineHere;
    // Spots within C.rowTieM along the road are one row (MapDefinition.itemRows): of those, the box nearest to where the
    // bot already steers wins, so it takes the cheapest box of a row and keeps that choice instead of flipping sides.
    if (boxValue > 0) {
      const detour = lerp2(C.boxDetourM, aggr) * boxValue;
      for (let i = 0; i < spots.boxes.length; i++) {
        const sp = spots.boxes[i]!;
        // an air box hangs over a ramp: only the ramp reaches it (rampOffset), never a detour from the side
        if (world.pickupActive[i] !== 1 || sp.kappa > C.boxCurvature || sp.air >= 0) continue;
        if (onOtherRoad(track, sp.s, sp.piece, this.routePiece)) continue; // on the other lane of a fork: a wall between
        if (this.stoppedBesideBox(track, traffic.frameAt(0), sp, L)) continue;
        this.consider(sp, wrapLap(sp.s - sMe, L), detour);
      }
    }
    // repair kits (docs/AI.md "Repair kits"): wanted when the car is hurt, the detour grows with the damage; the leader only
    // takes one that lies close to its line
    const need = repairNeed(car);
    if (need > 0 && spots.kits.length > 0) {
      let kitDetour = lerp2(C.kitDetourM, aggr) * need;
      if (traffic.frameAt(0)?.racePos[this.selfIndex] === 1) kitDetour = Math.min(kitDetour, C.kitLeaderDetourM);
      for (let i = 0; i < spots.kits.length; i++) {
        const sp = spots.kits[i]!;
        if (
          world.repairActive[i] !== 1 ||
          sp.kappa > C.boxCurvature ||
          onOtherRoad(track, sp.s, sp.piece, this.routePiece)
        )
          continue;
        this.consider(sp, wrapLap(sp.s - sMe, L), kitDetour);
      }
    }
    const padOk = this.padsOk(track, spots, aLatBase);
    const padDetour = lerp2(C.padDetourM, aggr);
    for (let i = 0; i < spots.pads.length; i++) {
      if (padOk[i] !== 1) continue;
      const sp = spots.pads[i]!;
      if (onOtherRoad(track, sp.s, sp.piece, this.routePiece)) continue;
      this.consider(sp, wrapLap(sp.s - sMe, L), padDetour);
    }
    // The wanted offset steps (another spot becomes the nearest; the line's offset steps from waypoint to waypoint), and
    // a steering that follows steps chatters: so the target is rate limited (lateral m/s, as Tactics does), then smoothed.
    const maxMove = C.offsetRateMps * dt;
    this.rampOffset(car, track, mem, traffic, wantsBox, aLatBase, dt);
    if (this.rampTake >= 0) {
      // lining up for a ramp: the absolute target as an offset from the line at the car (the Controller follows the road
      // at rampAbs itself; this keeps the Tactics' path checks and the Recovery's off-line test consistent)
      this.itemTarget = this.itemWant = this.rampAbs - line.offset[mem.lineIndex]!;
    } else {
      this.itemTarget += clamp(this.pickBest - this.itemTarget, -maxMove, maxMove);
      this.itemWant += (this.itemTarget - this.itemWant) * (1 - Math.exp(-dt / C.offsetSmoothS));
    }

    // dodge: a missile homing on me, close, approaching
    this.weave = 0;
    if (aggr >= C.dodgeMinAggression && !this.dodgeOff) {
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
        this.weave = (mem.lineOffset >= 0 ? -1 : 1) * C.dodgeWeaveM * world.mWeave[k]!;
        this.counts.dodges++;
        break;
      }
    }
  }

  /**
   * Jump ramps with an air box (ai/Ramps, docs/AI.md "Ramps"). `decideM` before the lip the bot decides once per approach
   * whether to take the ramp: only while it wants an item (any mount empty), the box is there and its own line speed at
   * the lip reaches `minProfile` x the design speed; then with a seeded chance by aggression (less when only a shield or
   * rear mount is empty). Taking it: the absolute lateral target moves to the ramp's centre line at `lateralRateMps`, the
   * speed is capped to the take speed from `approachM` before the run-up (planned braking with `brakeShare` of the brake),
   * and by `commitM` before the lip the car must be lined up within `alignTolM`, else the jump is given up (the ramp is
   * then kept clear of again). Released once the box is passed.
   */
  private rampOffset(
    car: Car,
    track: TrackLayout,
    mem: ControlMemory,
    traffic: Traffic,
    wantsBox: boolean,
    aLatBase: number,
    dt: number,
  ): void {
    const R = TUNING.ai.ramps;
    const plan = rampPlan(track);
    if (plan.ramps.length === 0) return;
    const line = racingLine(track);
    const L = track.length;
    const h = L / line.n;
    const sMe = mem.lineIndex * h;
    const v = Math.max(car.forwardSpeed, 0);
    const design = TUNING.ramps.designSpeed;
    for (const r of plan.ramps) {
      if (r.airBox < 0 || r.side === 0) continue; // a ramp the line goes over needs no decision
      const ahead = wrapLap(r.lip - sMe, L);
      if (this.rampTake === r.index) {
        // held through the flight to the end of the landing zone; the offset then returns to the line at the item rate
        const done = Math.max(
          (spotsOf(track).boxes[r.airBox]?.s ?? r.lip) - r.lip + TUNING.ai.combat.passedM,
          r.landTo - r.lip,
        );
        if (ahead < -done && car.wheelsGrounded >= 2) {
          this.releaseRamp();
          continue;
        }
        const active = traffic.world.pickupActive[r.airBox] === 1;
        const lat = mem.lineOffset + mem.latError;
        if (!this.rampCommitted) {
          // given up while there is still time to stay clear: the box is gone or not wanted any more, or the lateral
          // move cannot be finished by the commit point at this speed
          const late =
            ahead > R.commitM &&
            (Math.abs(r.spec.lateral - this.rampAbs) / R.lateralRateMps) * Math.max(v, this.rampVPlan) >
              ahead - R.commitM;
          if (!wantsBox || !active || late) {
            this.counts.rampAborts++;
            this.releaseRamp();
            continue;
          }
          if (ahead <= R.commitM) {
            if (Math.abs(lat - r.spec.lateral) > R.alignTolM) {
              this.counts.rampAborts++;
              this.releaseRamp();
              continue;
            }
            this.rampCommitted = true;
          }
        }
        // a drawbridge leaf (deck gap behind the lip): too slow means the canal. Given up while there is still room to
        // move off the leaf's line (GAP_ABORT_M before the run-up) when full throttle from here cannot reach
        // GAP_MIN_LIP x design at the lip (a hit, a scrape or damage cost the speed); the leaf is then a wall again
        if (
          r.gap &&
          ahead > r.lip - r.from + GAP_ABORT_M &&
          this.reachSpeed(v, ahead, car.mods.drive) < GAP_MIN_LIP * design
        ) {
          this.counts.rampAborts++;
          this.releaseRamp();
          continue;
        }
        const step = R.lateralRateMps * dt;
        this.rampAbs += clamp(r.spec.lateral - this.rampAbs, -step, step);
        const vTake = design * R.takeSpeed;
        const bd = this.brakeDecel * R.brakeShare;
        const brakeDist = Math.max(0, (v * v - vTake * vTake) / (2 * bd));
        if (ahead - (r.lip - r.from) < brakeDist + R.approachM || ahead < 0) this.speedCap = vTake; // latched
        continue;
      }
      if (ahead < 0 && this.rampDecided === r.index) this.rampDecided = -1;
      // the decision comes early enough for the lateral move to the ramp's centre line at the line speed
      const move = Math.abs(r.spec.lateral - (mem.lineOffset + mem.latError));
      const decideAt = R.decideM + (Math.max(v, design) * move) / R.lateralRateMps;
      if (this.rampTake >= 0 || this.rampDecided === r.index || ahead > decideAt || ahead <= R.commitM) continue;
      if (Math.abs(mem.latError) > R.alignTolM * 2) continue; // off its line (a mistake): decide once back on it
      const vLip = this.lipSpeed(track, r.index, aLatBase);
      // too late to line up at the speed the bot will be doing (its line speed at the lip, or faster now)
      if ((move / R.lateralRateMps) * Math.max(v, vLip) > ahead - R.commitM - 20) continue;
      this.rampDecided = r.index;
      if (!wantsBox || traffic.world.pickupActive[r.airBox] !== 1) continue;
      if (vLip < R.minProfile * design) continue;
      let take: boolean;
      if (this.forceRampTake !== null) take = this.forceRampTake;
      else {
        const chance = lerp2(R.takeChance, this.skill.aggression) * (car.loadout.roof === null ? 1 : R.takeOtherMounts);
        take = rampHash(this.seed, this.selfIndex, r.index, this.rampApproaches++) < chance;
      }
      if (!take) {
        this.counts.rampSkips++;
        continue;
      }
      this.counts.rampTakes++;
      this.rampTake = r.index;
      this.rampCommitted = false;
      this.rampVPlan = vLip;
      const lim = track.halfWidthAt(mem.lineIndex) - TUNING.ai.tactics.roadMargin;
      this.rampAbs = clamp(mem.lineOffset + mem.latError, -lim, lim); // where the car is now, inside the road
      this.speedCap = Infinity;
    }
  }

  /** Speed (m/s) reached from `v` after `dist` metres at full throttle on flat road (the car's longitudinal model, drive
   *  scaled by damage), integrated in 5 m steps. Deterministic, no allocation. */
  private reachSpeed(v: number, dist: number, drive: number): number {
    let v2 = v * v;
    for (let d = 0; d < dist; d += 5) {
      const vv = Math.sqrt(v2);
      const a = this.lon.accel(vv, 0);
      v2 = Math.max(0, v2 + 2 * (a > 0 ? a * drive : a) * Math.min(5, dist - d));
    }
    return Math.sqrt(v2);
  }

  /** The bot's own line speed (its speed profile) at the lip of ramp `k`, cached per track and skill. */
  private lipSpeed(track: TrackLayout, k: number, aLatBase: number): number {
    const key = profileKey(aLatBase, this.skill.highSpeedFear);
    if (!this.vLip || this.vLipFor !== track || this.vLipKey !== key) {
      const line = racingLine(track);
      const prof = speedProfile(line, this.spec, aLatBase, this.skill.highSpeedFear);
      const h = track.length / line.n;
      this.vLip = new Float64Array(rampPlan(track).ramps.map((r) => prof[Math.round(r.lip / h) % line.n]!));
      this.vLipFor = track;
      this.vLipKey = key;
    }
    return this.vLip[k] ?? 0;
  }

  /** Builds the per-track caches the first ticks would (item spots, boost / pad / ramp-lip maps), at load. */
  prime(track: TrackLayout, aLatBase: number): void {
    const spots = spotsOf(track);
    this.boostClearMap(track, aLatBase);
    this.padsOk(track, spots, aLatBase);
    this.lipSpeed(track, 0, aLatBase);
  }

  /** Per pad: 1 = worth taking for this bot (no big braking zone just after it, by the bot's own speed profile). */
  private padsOk(track: TrackLayout, spots: ItemSpots, aLatBase: number): Uint8Array {
    const key = profileKey(aLatBase, this.skill.highSpeedFear);
    if (this.padOk && this.padFor === track && this.padKey === key) return this.padOk;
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
    this.padKey = key;
    return ok;
  }
}

/** A seeded draw in [0, 1) for a ramp decision: bot seed, racer index, ramp and approach number (no RNG, deterministic). */
export function rampHash(seed: number, racer: number, ramp: number, approach: number): number {
  let x =
    (seed ^
      Math.imul(racer + 1, 0x9e3779b1) ^
      Math.imul(ramp + 1, 0x85ebca6b) ^
      Math.imul(approach + 1, 0xc2b2ae35)) >>>
    0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}
