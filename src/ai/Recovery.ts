// Bot recovery: what a driver does when things go wrong. A state machine per bot that runs before tactics and control:
//   racing   normal driving
//   rejoin   off the road or far off the line: aim at a point further up the racing line, slow on the grass, steer around
//            trees, rocks, the boundary and water
//   unstuck  not moving while throttling, or pushing on something: reverse with the opposite steer, then forward again;
//            after a few failed attempts press the reset button (the human button, with the human's rules)
//   wrongWay facing against the track: a U-turn when the road is wide enough for the car's turning circle, else a 3-point turn
//   flipped  on the roof or side for a while: reset
//   wrecked  no control until the game respawns the car
//   missed   a gate was skipped and is close behind: back up to before it; far behind: reset
//   water    in the lake: head for the road, reset when deep for long
// The machine (RecoveryMachine) is pure data in, state out, so it is unit-testable; Recovery adds the sensing from the car
// and the track, the aim point and the scripted pedals. Deterministic, no clock, no RNG, no allocation per tick.
import { TUNING } from "../config/tuning";
import type { TrackLayout } from "../track/TrackLayout";
import type { InputState } from "../types";
import type { Car } from "../vehicle/Car";
import type { CarSpec } from "../vehicle/CarClass";
import { waterBog } from "../vehicle/Damage";
import { maxSteerAngle } from "./Controller";
import type { DriveMods } from "./Controller";
import type { HazardGrid } from "./Hazards";
import { hazardGrid } from "./Hazards";
import { EscapePlanner } from "./Escape";
import type { EscapeCar } from "./Escape";
import { lineIndexAhead, racingLine } from "./RacingLine";
import type { BotRaceView } from "./types";

export type RecoveryState = "racing" | "rejoin" | "unstuck" | "wrongWay" | "flipped" | "wrecked" | "missed" | "water";
export type TurnPhase = "brake" | "fwd" | "rev";

/** A missed gate value meaning "no missed gate". */
export const NO_MISSED_GATE = -1e9;

// ---------------------------------------------------------------- pure geometry

/** Turning radius (m) of the rear axle centre at steering angle `maxSteer` (rad): wheelbase / tan(angle). */
export function turningRadius(wheelbase: number, maxSteer: number): number {
  return wheelbase / Math.max(Math.tan(Math.abs(maxSteer)), 1e-3);
}

/**
 * Road width (m) a U-turn needs: the outer front corner sweeps a circle round the turn centre, the outer rear corner a
 * smaller one, and the car starts and ends parallel to the road, so about the sum of the two radii.
 */
export function uTurnWidth(spec: CarSpec, maxSteer: number): number {
  const wheelbase = 2 * spec.wheelBaseHalf;
  const r = turningRadius(wheelbase, maxSteer);
  const overhang = Math.max(0, (spec.length - wheelbase) / 2);
  const outerFront = Math.hypot(r + spec.width / 2, wheelbase + overhang);
  const outerRear = r + spec.width / 2;
  return outerFront + outerRear;
}

/** Whether a road of `roadWidth` (m) is wide enough for a U-turn of this car at the turn speed (else a 3-point turn). */
export function uTurnFits(spec: CarSpec, roadWidth: number): boolean {
  const maxSteer = maxSteerAngle(spec, TUNING.ai.recovery.turnKmh / 3.6, 1);
  return roadWidth >= uTurnWidth(spec, maxSteer) + TUNING.ai.recovery.turnWidthSlack;
}

/**
 * Pure: which way a U-turn steers (+1 right) at heading error `hErr` (track minus car, rad) and `lateral` m right of the centre.
 * Facing nearly straight back both ways round are about as long, so it turns toward the road centre, where the room is (the short
 * way could point at the wall beside the car, and the nose then scrapes along it); else the short way.
 */
export function uTurnSide(hErr: number, lateral: number): number {
  const C = TUNING.ai.recovery;
  if (Math.abs(hErr) > (C.uTurnCentreDeg * Math.PI) / 180 && Math.abs(lateral) > C.uTurnCentreM)
    return lateral > 0 ? 1 : -1;
  return hErr >= 0 ? 1 : -1;
}

const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

// ---------------------------------------------------------------- the state machine

/** Everything the machine reads each tick (plain numbers; Recovery fills it from the car, the track and the race). */
export interface RecoverySense {
  /** The race is on for this car (not the countdown, not finished). */
  racing: boolean;
  wrecked: boolean;
  /** y of the body's up vector (1 upright, 0 on its side, -1 on its roof). */
  upY: number;
  /** |speed|, km/h. */
  speedKmh: number;
  /** Signed forward speed, m/s (negative = reversing). */
  fwd: number;
  /** The throttle the driving layer asked for on the last tick. */
  throttleCmd: number;
  /** The speed (m/s) the driving layer's profile wants, before any traffic limit. */
  intentMs: number;
  wheelsOffRoad: number;
  /** Past the road edge with no wheel on asphalt: on the verge, or in the air over it (`wheelsOffRoad` counts grounded wheels only). */
  pastRoad: boolean;
  waterDepth: number;
  waterBog: number;
  /** The race's wrong-way warning. */
  wrongWayFlag: boolean;
  /** |heading - track direction|, rad. */
  headingErr: number;
  /** |distance| (m) to the line the bot is steering for. */
  lineErr: number;
  /** Metres the missed gate is behind the car (negative = ahead), NO_MISSED_GATE when no gate is missed. */
  missedBehind: number;
  /** Steer sign (+1 right) that turns the car toward the track direction by the short way. */
  turnDir: number;
  /** The steer sign for a U-turn: the short way, or toward the road centre when the car faces nearly straight back (uTurnSide). */
  uTurnDir: number;
  /** The road is wide enough for a U-turn (or the car is off the road). */
  uTurnFits: boolean;
  /** The car's front / rear is at the road edge. */
  frontEdge: boolean;
  rearEdge: boolean;
  /** The steer the driving layer wanted on the last tick (-1..1). */
  wantSteer: number;
  /** The traffic tactics are overtaking, defending or avoiding: a lateral offset from the line is on purpose. */
  trafficBusy: boolean;
  /** Held at a standstill right behind a stopped car (too close to turn round it): 0 = no, else the side to pass on (+1 right). */
  boxedIn: number;
  /** The car has raced since the start or the last respawn (stopped again = a jam, not a grid slot). */
  raced: boolean;
  /** v32: the planned escape drives the unstuck legs (Recovery sets it); false = the old fixed reverse for `reverseSeconds`. */
  escapePlanned: boolean;
  /** The planned escape says the reverse leg is done (a way out is clear, or no more room) / the way out is driven. */
  escapeRevDone: boolean;
  escapeFwdDone: boolean;
  /** v32 WP4: set by the driver each tick: stopped in a lane a crane has shut, the other lane is open. */
  rerouteWanted: boolean;
  /** v32 WP4: the unstuck is a reroute (back out of a lane a crane has shut to the fork, then take the other lane). */
  rerouting: boolean;
  x: number;
  z: number;
}

export function newSense(): RecoverySense {
  return {
    racing: true,
    wrecked: false,
    upY: 1,
    speedKmh: 0,
    fwd: 0,
    throttleCmd: 0,
    intentMs: 0,
    wheelsOffRoad: 0,
    pastRoad: false,
    waterDepth: 0,
    waterBog: 0,
    wrongWayFlag: false,
    headingErr: 0,
    lineErr: 0,
    missedBehind: NO_MISSED_GATE,
    turnDir: 1,
    uTurnDir: 1,
    uTurnFits: true,
    frontEdge: false,
    rearEdge: false,
    wantSteer: 0,
    trafficBusy: false,
    boxedIn: 0,
    raced: false,
    escapePlanned: false,
    escapeRevDone: false,
    escapeFwdDone: false,
    rerouting: false,
    rerouteWanted: false,
    x: 0,
    z: 0,
  };
}

export class RecoveryMachine {
  state: RecoveryState = "racing";
  /** wrongWay: the current leg; unstuck and missed always reverse. */
  phase: TurnPhase = "fwd";
  /** Steer sign: of the forward legs of a turn round; of the reverse of an unstuck attempt. */
  turnSign = 1;
  /** A U-turn (one forward arc) rather than a 3-point turn. */
  uTurn = false;
  /** The reset button is held. */
  pressReset = false;
  /** Times each state was entered (tests and tuning). */
  readonly entries: Record<RecoveryState, number> = {
    racing: 0,
    rejoin: 0,
    unstuck: 0,
    wrongWay: 0,
    flipped: 0,
    wrecked: 0,
    missed: 0,
    water: 0,
  };
  resets = 0;
  /** What started the last unstuck (the sim's race trace). */
  stuckBy = "";
  /** Resets pressed because the planned escape found the car boxed in (a subset of `resets`; tests and tuning). */
  giveUps = 0;
  /** Ticks spent in any state but racing. */
  recoveryTicks = 0;

  private now = 0;
  private t = 0;
  private resetLeft = 0;
  private flipT = 0;
  private offRoadT = 0;
  private fewOffT = 0;
  private offLineT = 0;
  private onT = 0;
  private stuckT = 0;
  private rerouteT = 0;
  private idleT = 0;
  private idleX = 0;
  private idleZ = 0;
  private boxedT = 0;
  /** The car has been near the line since the last respawn / start (a grid spot far from the racing line is not an error). */
  private lineArmed = false;
  private deepT = 0;
  private missedT = 0;
  private farT = 0;
  private wrongT = 0;
  private phaseT = 0;
  private legStuckT = 0;
  /** The last forward leg of a turn round ended blocked (nose against a tree): the reverse leg then runs on past the edge. */
  private fwdBlocked = false;
  private cooldown = 0;
  /** No new turn round for this long after one gave up. */
  private wrongBlock = 0;
  private anchorX = NaN;
  private anchorZ = 0;
  private anchorT = 0;
  private anchorThr = 0;
  private anchorMaxKmh = 0;
  /** The crawl watchdog's anchor (x, z) and the time spent within `crawlM` of it below `crawlMaxKmh` (see update). */
  private crawlX = NaN;
  private crawlZ = 0;
  private crawlT = 0;
  private readonly tries = new Float64Array(8);
  private nTries = 0;
  /** Seconds in a row out of the racing state (rejoin / wrong way / unstuck cycling); past giveUpSeconds: press reset. */
  private lostT = 0;

  /** Back to normal driving with every timer and attempt forgotten (after a respawn or teleport). */
  reset(): void {
    this.state = "racing";
    this.phase = "fwd";
    this.pressReset = false;
    this.resetLeft = 0;
    this.t = 0;
    this.flipT =
      this.offRoadT =
      this.fewOffT =
      this.offLineT =
      this.onT =
      this.stuckT =
      this.idleT =
      this.boxedT =
      this.deepT =
        0;
    this.missedT = this.farT = this.wrongT = this.phaseT = this.legStuckT = this.cooldown = this.wrongBlock = 0;
    this.anchorX = NaN;
    this.crawlX = NaN;
    this.anchorT = this.anchorThr = 0;
    this.nTries = 0;
    this.lineArmed = false;
    this.lostT = 0;
  }

  /** Seconds the machine has been in the current state. */
  get stateTime(): number {
    return this.t;
  }

  /** Nothing the bot can do from here works: press the reset button now (the planned escape found no room at all). */
  giveUp(): void {
    this.giveUps++;
    this.press();
    this.cooldown = TUNING.ai.recovery.cooldownSeconds * 2;
    this.nTries = 0;
  }

  private enter(s: RecoveryState): void {
    this.state = s;
    this.t = 0;
    this.entries[s]++;
    this.phaseT = 0;
    this.legStuckT = 0;
    this.fwdBlocked = false;
    if (s === "racing" || s === "rejoin") this.wrongT = 0;
  }

  private press(): void {
    this.pressReset = true;
    this.resetLeft = TUNING.ai.recovery.resetPressSeconds;
    this.resets++;
  }

  private clearTimers(): void {
    this.flipT =
      this.offRoadT =
      this.fewOffT =
      this.offLineT =
      this.onT =
      this.stuckT =
      this.idleT =
      this.boxedT =
      this.deepT =
        0;
    this.missedT = this.farT = this.wrongT = 0;
    this.anchorX = NaN;
    this.crawlX = NaN;
    this.anchorT = this.anchorThr = 0;
    this.lineArmed = false;
    this.lostT = 0;
  }

  /** One tick: returns the state to drive in. */
  update(s: RecoverySense, dt: number): RecoveryState {
    const C = TUNING.ai.recovery;
    this.now += dt;
    this.t += dt;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.wrongBlock > 0) this.wrongBlock -= dt;
    if (this.resetLeft > 0) {
      this.resetLeft -= dt;
      if (this.resetLeft <= 0) this.pressReset = false;
    }
    if (this.state !== "racing") this.recoveryTicks++;

    if (s.wrecked) {
      if (this.state !== "wrecked") this.enter("wrecked");
      this.clearTimers();
      return this.state;
    }
    if (!s.racing) {
      if (this.state !== "racing") this.enter("racing");
      this.clearTimers();
      return this.state;
    }

    // timers
    this.flipT = s.upY < C.flipUpY ? this.flipT + dt : 0;
    this.offRoadT = s.wheelsOffRoad >= C.offRoadWheels ? this.offRoadT + dt : 0;
    this.fewOffT = s.wheelsOffRoad >= C.offRoadWheelsFew ? this.fewOffT + dt : 0;
    if (s.lineErr < C.backOnLineM) this.lineArmed = true;
    this.offLineT = this.lineArmed && !s.trafficBusy && s.lineErr > C.offLineM ? this.offLineT + dt : 0;
    this.onT =
      s.wheelsOffRoad === 0 && s.lineErr < C.backOnLineM && s.headingErr < (C.backHeadingDeg * Math.PI) / 180
        ? this.onT + dt
        : 0;

    // give up: a bot that keeps cycling through rejoin / wrong way / unstuck without getting back to racing (a corner the
    // turn-round and unstuck attempts cannot get it out of, each cycle too slow for the attempts window) presses reset
    this.lostT = this.state === "racing" ? 0 : this.lostT + dt;
    if (this.lostT >= C.giveUpSeconds) {
      this.lostT = 0;
      this.press();
      this.cooldown = C.cooldownSeconds * 2;
    }

    // flipped: nothing to do but wait for the game to turn the car over, then press reset
    if (s.upY < C.flipUpY) {
      if (this.state !== "flipped") this.enter("flipped");
      if (this.flipT >= C.flipSeconds) {
        this.press();
        this.flipT = 0;
      }
      return this.state;
    }
    if (this.state === "flipped" || this.state === "wrecked") this.enter("rejoin");

    // water
    if (s.waterDepth > 0) {
      if (this.state !== "water") this.enter("water");
      this.deepT = s.waterBog > C.waterDeepBog ? this.deepT + dt : 0;
      if (this.deepT >= C.waterDeepSeconds) {
        this.press();
        this.deepT = 0;
      }
      return this.state;
    }
    this.deepT = 0;
    if (this.state === "water") this.enter("rejoin");

    // stuck detection (only while driving normally or rejoining)
    let stuck = false;
    const note = (by: string): void => {
      stuck = true;
      this.stuckBy = by;
    };
    if (this.state === "racing" || this.state === "rejoin") {
      if (this.cooldown <= 0) {
        this.stuckT = s.speedKmh < C.stuckKmh && s.throttleCmd > C.stuckThrottle ? this.stuckT + dt : 0;
        if (this.stuckT >= C.stuckSeconds) note("no-motion");
        // a crane's container lies in the lane ahead and the other lane is open: back out to the fork, no waiting for the box to move
        this.rerouteT = s.rerouteWanted ? this.rerouteT + dt : 0;
        if (this.rerouteT >= C.rerouteStopS) {
          note("reroute");
          s.rerouting = true;
        }
        // not throttling although the profile wants to go: held by traffic (a dummy or stopped car in the lane)
        const idleNow = s.throttleCmd <= C.stuckThrottle && s.intentMs > C.idleIntentMs;
        if (idleNow && s.speedKmh < C.stuckKmh) {
          if (this.idleT === 0) {
            this.idleX = s.x;
            this.idleZ = s.z;
          }
          this.idleT += dt;
        } else if (idleNow && this.idleT > 0 && Math.hypot(s.x - this.idleX, s.z - this.idleZ) < C.idleBumpM) {
          // a shove from the car queuing behind is not progress: the count goes on while the car has not moved
          this.idleT += dt;
        } else this.idleT = 0;
        // ... or held right behind a car that has stayed stopped (a grid slot behind a parked car): back off at once
        this.boxedT = s.boxedIn !== 0 && this.idleT > 0 ? this.boxedT + dt : 0;
        if (this.boxedT >= (s.raced ? C.boxedInRacedSeconds : C.boxedInSeconds)) note("boxed-in");
        else if (this.idleT >= C.idleSeconds) note("idle");
        // crawl watchdog: held in one spot for crawlSeconds without ever picking up speed is a wedge, whatever the throttle does and
        // however the cars queued behind shove it about (micro-creeps below idleBumpM / above stuckKmh reset the other counters)
        if (!(this.crawlX === this.crawlX) || Math.hypot(s.x - this.crawlX, s.z - this.crawlZ) > C.crawlM || s.speedKmh > C.crawlMaxKmh || s.intentMs <= C.idleIntentMs) {
          this.crawlX = s.x;
          this.crawlZ = s.z;
          this.crawlT = 0;
        } else if ((this.crawlT += dt) >= C.crawlSeconds) note("crawl");
        if (!(this.anchorX === this.anchorX) || Math.hypot(s.x - this.anchorX, s.z - this.anchorZ) > C.noProgressM) {
          this.anchorX = s.x;
          this.anchorZ = s.z;
          this.anchorT = 0;
          this.anchorThr = 0;
          this.anchorMaxKmh = 0;
        } else {
          this.anchorT += dt;
          this.anchorThr += s.throttleCmd * dt;
          this.anchorMaxKmh = Math.max(this.anchorMaxKmh, s.speedKmh);
          if (this.anchorT >= C.noProgressSeconds) {
            // pushing on something is slow all the time; a car crawling off a crowded grid speeds up
            if (this.anchorThr / this.anchorT > C.stuckThrottle && this.anchorMaxKmh < C.noProgressMaxKmh) note("no-progress");
            this.anchorX = s.x;
            this.anchorZ = s.z;
            this.anchorT = 0;
            this.anchorThr = 0;
            this.anchorMaxKmh = 0;
          }
        }
      } else {
        this.stuckT = this.idleT = this.boxedT = 0;
        this.anchorX = NaN;
        this.crawlX = NaN;
      }
    }

    switch (this.state) {
      case "unstuck": {
        let done: boolean;
        if (s.escapePlanned || s.rerouting) {
          // the planned escape: a reverse leg that ends when a way out is clear, then the way out
          this.phaseT += dt;
          if (this.phase === "rev") {
            if (s.escapeRevDone || this.phaseT >= (s.rerouting ? C.rerouteMaxS : C.escapeRevMaxS)) this.setPhase("fwd");
            done = false;
          } else done = s.escapeFwdDone || this.phaseT >= C.escapeFwdMaxS;
        } else done = this.t >= C.reverseSeconds;
        if (done) {
          this.cooldown = C.cooldownSeconds;
          this.stuckT = this.idleT = this.boxedT = 0;
          this.anchorX = NaN;
          this.crawlX = NaN;
          // on the road and near the line: straight back to normal driving (with the traffic tactics)
          this.enter(s.wheelsOffRoad < C.offRoadWheels && s.lineErr < C.offLineM ? "racing" : "rejoin");
        }
        return this.state;
      }
      case "missed":
        if (s.missedBehind < -C.missedClearM || s.missedBehind > C.missedBackM || this.t > C.missedMaxS) {
          this.cooldown = C.cooldownSeconds;
          this.enter("rejoin");
        }
        return this.state;
      case "wrongWay":
        this.turnRound(s, dt);
        return this.state;
      default:
        break;
    }

    if (stuck) {
      this.tryUnstuck(s);
      return this.state;
    }

    // a skipped gate: back up to it when it is close behind, press reset when it is far
    if (s.missedBehind > 0 && s.missedBehind <= C.missedBackM) {
      this.missedT += dt;
      if (this.missedT >= C.missedDelayS) {
        this.missedT = 0;
        this.enter("missed");
        return this.state;
      }
    } else this.missedT = 0;
    if (s.missedBehind > C.missedBackM) {
      this.farT += dt;
      if (this.farT >= C.missedResetDelayS) {
        this.farT = 0;
        this.press();
      }
    } else this.farT = 0;

    // facing the wrong way
    const wwRad = (C.wrongWayDeg * Math.PI) / 180;
    // on the grass the rejoin turns the car round (a U-turn toward the line, around trees); the turn-round states are for the road
    // (a car thrown onto a slope has wheels in the air, which count as neither: `pastRoad` tells)
    const onRoad = s.wheelsOffRoad < C.offRoadWheels && !s.pastRoad && this.wrongBlock <= 0;
    this.wrongT = onRoad && s.headingErr > wwRad && s.speedKmh < C.wrongWayKmh ? this.wrongT + dt : 0;
    // (the race's flag also rises while reversing along the track: only a car turned away from it needs to turn round)
    if ((onRoad && s.wrongWayFlag && s.headingErr > (C.wrongWayExitDeg * Math.PI) / 180) || this.wrongT >= 0.3) {
      this.enter("wrongWay");
      this.uTurn = s.uTurnFits;
      this.turnSign = this.uTurn ? s.uTurnDir : s.turnDir;
      this.phase = s.fwd > 8 ? "brake" : "fwd";
      return this.state;
    }

    if (this.state === "racing") {
      // (an avoid or overtake that runs wide onto the grass is the tactics' business for a while: a rejoin ignores the cars)
      const offRoadNeeded = s.trafficBusy ? C.offRoadBusySeconds : C.offRoadSeconds;
      if (this.offRoadT >= offRoadNeeded || this.fewOffT >= C.offRoadFewSeconds || this.offLineT >= C.offLineSeconds)
        this.enter("rejoin");
    } else if (this.state === "rejoin" && this.onT >= C.backSeconds) this.enter("racing");
    return this.state;
  }

  private tryUnstuck(s: RecoverySense): void {
    const C = TUNING.ai.recovery;
    while (this.nTries > 0 && this.now - this.tries[0]! > C.attemptWindowS) {
      for (let i = 1; i < this.nTries; i++) this.tries[i - 1] = this.tries[i]!;
      this.nTries--;
    }
    this.stuckT = this.idleT = this.boxedT = 0;
    this.anchorX = NaN;
    this.crawlX = NaN;
    if (this.nTries >= Math.min(C.attempts, this.tries.length)) {
      this.press();
      this.nTries = 0;
      this.cooldown = C.cooldownSeconds * 2;
      return;
    }
    this.tries[this.nTries++] = this.now;
    this.enter("unstuck");
    this.phase = "rev";
    // boxed in behind a stopped car: reverse with the nose swinging toward the side to pass on (reversing, the
    // steering turns the nose the other way)
    // (no clear steer wish but turned away from the track: swing the nose toward the track heading)
    this.turnSign =
      s.boxedIn !== 0
        ? -s.boxedIn
        : Math.abs(s.wantSteer) > 0.15
          ? -Math.sign(s.wantSteer)
          : s.headingErr > C.unstuckAlignRad
            ? -s.turnDir
            : this.nTries % 2 === 1
              ? 1
              : -1;
  }

  /** The turn-round legs: brake, then forward / reverse arcs until the car points along the track. */
  private turnRound(s: RecoverySense, dt: number): void {
    const C = TUNING.ai.recovery;
    this.phaseT += dt;
    if (s.headingErr < (C.wrongWayExitDeg * Math.PI) / 180 && !(s.wrongWayFlag && s.speedKmh > C.wrongWayKmh)) {
      this.cooldown = C.cooldownSeconds * 0.5;
      this.enter("rejoin");
      return;
    }
    if (this.t > C.turnMax) {
      this.wrongBlock = C.turnBlockSeconds;
      this.cooldown = C.cooldownSeconds;
      this.enter("rejoin");
      return;
    }
    if (this.phase === "brake") {
      if (s.speedKmh < 12) this.setPhase("fwd");
      return;
    }
    this.legStuckT = s.speedKmh < C.stuckKmh ? this.legStuckT + dt : 0;
    const blocked = this.legStuckT >= C.turnLegStuckS;
    if (this.phase === "fwd") {
      if (blocked || (!this.uTurn && (s.frontEdge || this.phaseT >= C.turnPhaseMax))) {
        this.fwdBlocked = blocked;
        this.setPhase("rev");
      }
    } else {
      // after a blocked forward leg the rear edge does not end the reverse at once (it would bounce between the
      // obstacle and the edge forever): back off the obstacle for a while first, onto the verge if need be
      const edge = s.rearEdge && (!this.fwdBlocked || this.phaseT >= C.turnBlockedRevS);
      if (blocked || edge || this.phaseT >= C.turnPhaseMax) this.setPhase("fwd");
    }
  }

  private setPhase(p: TurnPhase): void {
    this.phase = p;
    this.phaseT = 0;
    this.legStuckT = 0;
  }
}

// ---------------------------------------------------------------- the geometry and the pedals

/**
 * The rejoin speed limit (m/s) after the far-from-the-line rule: past `farOffM` on paved ground the limit is at most `farSpeedMs`;
 * inside it, or on the grass (which has its own, lower limit), unchanged.
 */
export function farRejoinCap(cap: number, distOff: number, onGrass: boolean): number {
  const C = TUNING.ai.recovery;
  return !onGrass && distOff > C.farOffM ? Math.min(cap, Math.max(C.farSpeedMs, C.minSpeedMs)) : cap;
}

/** A bot's recovery: senses the car, runs the machine, and writes either a scripted input or a rejoin aim. */
export class Recovery {
  readonly machine = new RecoveryMachine();
  /** The scripted input (valid when `step` returned true). */
  readonly out: InputState = {
    throttle: 0,
    brake: 0,
    steer: 0,
    drift: false,
    useItem: false,
    useSecondary: false,
    useFront: false,
    lookBack: false,
    reset: false,
  };
  private readonly sense = newSense();
  private hint = -1;
  private lastX = NaN;
  private lastZ = 0;
  private wasWrecked = false;
  private replan = 0;
  private angleIdx = 0;
  private haveAim = false;
  /** v32 WP4 (set by the driver before `step`): stopped in a lane a crane's container has shut, the other lane is open, the way back to the fork is the way out. */
  rerouteWanted = false;
  /** Conditional jumps taken as FREE this tick (ai/jumpState.ts): a kicker that is gone with its jump is no obstacle to a rejoin. Set by the driver. */
  rampsOff = 0;
  /** The mapped lap distance the bot is at, and the one a reroute backs out to (just past the fork mouth). */
  lapNow = 0;
  rerouteLap = 0;
  /** v32: free road behind the car (m, bumper to the nearest car behind), Infinity when nothing is there (set by the driver). */
  rearGapM = Infinity;
  /** v32: distance to the nearest other car (m, centre to centre; set by the driver). */
  carNearM = Infinity;
  /** Something that will not move is right in front of the nose, and the car has raced (set by the driver: Tactics). */
  nosedIn = false;
  raced = false;
  private planOk = true;
  /** The breadcrumb trail, blocker memory and planner of the escape. */
  readonly escape = new EscapePlanner();
  private readonly escCar: EscapeCar = { halfL: 0, halfW: 0, wheelBase: 0, maxSteer: 0 };
  private readonly crumb = { x: 0, z: 0 };
  private clockS = 0;
  private escEntries = 0;
  private escN = 0;
  private escLastEntryS = -1e9;
  private escLastRevM = 0;
  private escLastSide = 2;
  private escMinRev = 0;
  private escMaxRev = 0;
  private escRevSteer = 0;
  private escFwdSide = 0;
  private escStopAt = Infinity;
  private escReplanIn = 0;
  private escAx = 0;
  private escAz = 0;
  private escLegX = 0;
  private escLegZ = 0;
  private escLowT = 0;
  private escPocket = 0;
  private escPhase: TurnPhase = "rev";
  /** Count of unstuck attempts that found a planned way out, and those that fell back to the trail (tests and tuning). */
  planned = 0;
  trailFallbacks = 0;

  /** Back to the start state. */
  reset(): void {
    this.machine.reset();
    this.hint = -1;
    this.lastX = NaN;
    this.wasWrecked = false;
    this.replan = 0;
    this.angleIdx = 0;
    this.haveAim = false;
    this.escape.clearMemory();
    this.escape.clearTrail();
    this.escEntries = this.machine.entries.unstuck;
    this.escN = 0;
    this.escLastEntryS = -1e9;
    this.escLastRevM = 0;
    this.escLastSide = 2;
    this.clockS = 0;
    this.sense.escapeRevDone = this.sense.escapeFwdDone = false;
  }

  /** The unstuck in progress follows a planned way out (else the fixed reverse). */
  get escapePlanned(): boolean {
    return this.planOk;
  }

  /** The state to show (the machine's). */
  get state(): RecoveryState {
    return this.machine.state;
  }

  /**
   * First call of a tick: true when the car was respawned or teleported since the last tick (moved further than any
   * driving does, or came out of a wreck), so the bot must forget its driving memory. Also resets the machine.
   */
  begin(car: Car): boolean {
    const x = car.position.x;
    const z = car.position.z;
    let respawned = false;
    if (this.lastX === this.lastX && Math.hypot(x - this.lastX, z - this.lastZ) > TUNING.ai.recovery.teleportJumpM)
      respawned = true;
    if (this.wasWrecked && !car.wrecked) respawned = true;
    this.wasWrecked = car.wrecked;
    this.lastX = x;
    this.lastZ = z;
    if (respawned) {
      this.machine.reset();
      this.hint = -1;
      this.haveAim = false;
      this.replan = 0;
      this.escape.clearTrail();
      this.escape.clearMemory();
      this.escN = 0;
    }
    return respawned;
  }

  /**
   * Second call (after the human model's `pre`): returns true when `out` is the whole input for this tick. Otherwise the
   * bot drives normally, with `mods.aimActive` and `mods.speedCap` set while rejoining or leaving the water.
   * `mem` values are the last tick's: `steer` and the throttle in `outThrottle`.
   */
  step(
    car: Car,
    track: TrackLayout,
    race: BotRaceView | null,
    mods: DriveMods,
    aLatBase: number,
    lastSteer: number,
    lastThrottle: number,
    intentMs: number,
    trafficBusy: boolean,
    boxedIn: number,
    dt: number,
  ): boolean {
    const C = TUNING.ai.recovery;
    const spec = car.spec;
    const line = racingLine(track);
    const s = this.sense;
    const px = car.position.x;
    const pz = car.position.z;
    const heading = car.heading;

    let nr = track.nearest(car.position, this.hint < 0 ? undefined : this.hint);
    if (this.hint >= 0 && nr.distance > 25) nr = track.nearest(car.position);
    this.hint = nr.index;
    const idx = nr.index;

    s.racing = race ? race.racing : true;
    s.wrecked = car.wrecked;
    s.upY = car.up.y;
    s.speedKmh = car.speedKmh;
    s.fwd = car.forwardSpeed;
    s.throttleCmd = lastThrottle;
    s.intentMs = intentMs;
    s.wheelsOffRoad = car.wheelsOffRoad;
    s.waterDepth = car.waterDepth;
    s.waterBog = waterBog(car.waterDepth);
    s.wrongWayFlag = race ? race.wrongWay : false;
    const hErr = wrapAngle(nr.heading - heading);
    s.headingErr = Math.abs(hErr);
    s.lineErr = Math.abs(nr.lateral - line.offset[idx]! - mods.offsetM - mods.trafficOffsetM);
    s.wantSteer = lastSteer;
    s.trafficBusy = trafficBusy;
    s.boxedIn = boxedIn;
    s.raced = this.raced;
    s.x = px;
    s.z = pz;
    s.turnDir = hErr >= 0 ? 1 : -1;
    s.uTurnDir = uTurnSide(hErr, nr.lateral);
    // the planned escape reverses and turns in free space; with moving cars about (a jam: each backs into the next) the plain reverse
    // leg of old is kept, except for the car at the head of the jam: nose against the obstacle, it alone can open the road
    if (this.machine.state !== "unstuck") this.planOk = this.carNearM >= C.escapeCarsM || this.nosedIn;
    s.escapePlanned = this.planOk;
    this.clockS += dt;
    // breadcrumbs: where the bot drove while racing (the way back is known to be drivable)
    if (this.machine.state === "racing" && s.racing && s.fwd > 2) this.escape.drop(px, pz, C.escapeTrailSpacingM);
    s.rerouteWanted = this.rerouteWanted;
    s.missedBehind = NO_MISSED_GATE;
    if (race && race.missed) {
      const gate = track.checkpoints[race.nextCheckpoint];
      if (gate) {
        const L = track.length;
        let d = nr.progress * L - gate.distance;
        if (d > L / 2) d -= L;
        else if (d <= -L / 2) d += L;
        s.missedBehind = d;
      }
    }
    // (only read to start a turn round, which needs a car turned away from the track)
    s.pastRoad =
      s.headingErr > 1 && car.wheelsGrounded <= car.wheelsOffRoad && track.distanceToRoad(px, pz) > 0;
    // the turn-round geometry is only needed when the car is turned well away from the track direction
    if (s.headingErr > 1.2 || this.machine.state === "wrongWay") {
      const offRoad = nr.distance > track.halfWidthAt(idx);
      s.uTurnFits = offRoad || uTurnFits(spec, 2 * track.halfWidthAt(idx));
      const reach = spec.length / 2 + 1.5;
      const fx = Math.sin(heading) * reach;
      const fz = Math.cos(heading) * reach;
      s.frontEdge = track.distanceToRoad(px + fx, pz + fz) > -C.turnEdgeM;
      s.rearEdge = track.distanceToRoad(px - fx, pz - fz) > -C.turnEdgeM;
    }

    // (a fresh entry and the legs of a planned escape are advanced after the machine's decision, below)
    const state = this.machine.update(s, dt);
    if (state !== "unstuck") s.escapeRevDone = s.escapeFwdDone = s.rerouting = false;
    const out = this.out;
    out.drift = false;
    out.useItem = false;
    out.reset = this.machine.pressReset;
    mods.aimActive = false;
    switch (state) {
      case "racing":
        return false;
      case "rejoin":
        this.aimAtLine(car, track, nr.index, Math.abs(nr.lateral - line.offset[idx]!), aLatBase, mods);
        return false;
      case "water":
        this.aimAtRoad(track, nr.index, nr.heading, nr.lateral, mods);
        return false;
      case "wrecked":
      case "flipped":
        out.throttle = 0;
        out.brake = 0;
        out.steer = 0;
        return true;
      case "unstuck":
        if (s.escapePlanned || s.rerouting) this.escapeStep(car, track, nr.index, out);
        else {
          let u = this.machine.turnSign;
          if (u * hErr > 0 && s.headingErr > C.reverseSwingRad) u = 0; // turned far enough: a car across the road shuts it for the pack
          this.reverse(out, car.forwardSpeed, u, C.reverseMaxKmh / 3.6);
        }
        return true;
      case "wrongWay":
        this.turnPedals(out, car.forwardSpeed);
        return true;
      case "missed":
        this.backUp(car, track, race, nr.index, out);
        return true;
    }
  }

  /**
   * The planned unstuck, one tick: on entry remember where the bot was pressed and plan; the reverse leg follows the plan
   * (re-made from the real pose every `escapeReplanTicks`) until a way forward is clear, the room runs out or the tail meets
   * something; then the forward leg drives out along the planned side. Sets the sense flags the machine reads next tick.
   */
  private escapeStep(car: Car, track: TrackLayout, idx: number, out: InputState): void {
    const C = TUNING.ai.recovery;
    const m = this.machine;
    const s = this.sense;
    const spec = car.spec;
    const px = car.position.x;
    const pz = car.position.z;
    const h = car.heading;
    const fwd = car.forwardSpeed;
    const grid = hazardGrid(track);
    grid.rampsOff = this.rampsOff;
    const ec = this.escCar;
    ec.halfL = spec.length / 2;
    ec.halfW = spec.width / 2;
    ec.wheelBase = 2 * spec.wheelBaseHalf;
    ec.maxSteer = maxSteerAngle(spec, 3, 1);
    const fresh = m.entries.unstuck !== this.escEntries;
    if (fresh) {
      this.escEntries = m.entries.unstuck;
      if (this.clockS - this.escLastEntryS > C.attemptWindowS) {
        this.escN = 0;
        this.escLastRevM = 0;
        this.escLastSide = 2;
      }
      if (this.escN === 0) this.escPocket = 0;
      this.escN++;
      this.escLastEntryS = this.clockS;
      const a = Math.min(this.escN, C.escapeMaxRevM.length) - 1;
      // the spot just past the nose is where it was pressed: the arcs keep clear of it
      this.escape.expire(this.clockS);
      const ahead = ec.halfL + C.escapeMemoryAheadM;
      this.escape.remember(px + Math.sin(h) * ahead, pz + Math.cos(h) * ahead, C.escapeMemoryM[a]!, this.clockS + C.escapeMemoryS);
      this.escMinRev = this.escN > 1 ? this.escLastRevM + C.escapeMinRevAddM : 0;
      this.escMaxRev = Math.max(C.escapeMaxRevM[a]!, this.escMinRev + C.escapeMinRevAddM);
      this.escReplanIn = 0;
      this.escLegX = px;
      this.escLegZ = pz;
      this.escLowT = 0;
      this.escPhase = "rev";
      this.escStopAt = Infinity;
      s.escapeRevDone = s.escapeFwdDone = false;
    }
    if (m.phase !== this.escPhase) {
      // the machine moved on to the forward leg: it starts here
      this.escPhase = m.phase;
      this.escLegX = px;
      this.escLegZ = pz;
      this.escLowT = 0;
      if (m.phase === "fwd") this.escReplanIn = 0;
    }
    const moved = Math.hypot(px - this.escLegX, pz - this.escLegZ);
    const dt = TUNING.sim.fixedDt;
    if (s.rerouting) {
      // back out of the shut lane along the way the bot came (the breadcrumbs), then forward again once the fork mouth is reached
      if (this.escPhase === "rev") {
        this.escLowT = car.speedKmh < C.escapeBlockedKmh && m.stateTime > 1 ? this.escLowT + dt : 0;
        if (this.lapNow <= this.rerouteLap || this.escLowT >= C.escapeBlockedS * 2) s.escapeRevDone = true;
        let steer = 0;
        if (this.escape.trailTarget(px, pz, C.escapeTrailMinM, this.crumb)) steer = this.steerToReverseAt(car, this.crumb.x, this.crumb.z);
        this.reverse(out, fwd, steer, C.rerouteReverseKmh / 3.6);
      } else {
        // forward: the route now in force is the open lane
        out.steer = 0;
        out.brake = 0;
        out.throttle = fwd < C.escapeFwdKmh / 3.6 ? 0.7 : 0;
        s.escapeFwdDone = true;
      }
      return;
    }
    // stood still after moving: the leg met something
    this.escLowT = car.speedKmh < C.escapeBlockedKmh && (moved > 0.3 || m.stateTime > 1) ? this.escLowT + dt : 0;
    const blocked = this.escLowT >= C.escapeBlockedS;
    if (this.escPhase === "rev") {
      if (this.escReplanIn-- <= 0) {
        this.escReplanIn = C.escapeReplanTicks;
        const line = racingLine(track);
        const ai = lineIndexAhead(line, idx, C.escapeAimM);
        this.escAx = line.x[ai]!;
        this.escAz = line.z[ai]!;
        const rearRoom = Math.max(this.rearGapM - C.escapeRearGapM, 0);
        // distances are from the pose now: a plan after some reverse asks for what is still needed
        const minHere = Math.max(this.escMinRev - moved, 0);
        const maxHere = Math.max(this.escMaxRev - moved, 0);
        const forbid = this.escN > 1 ? this.escLastSide : 2;
        this.escape.plan(grid, ec, px, pz, h, this.escAx, this.escAz, minHere, maxHere, rearRoom, forbid, C.escapeMarginM);
        // a tight pocket: nothing fits with the margin, try squeezing out with none
        if (!this.escape.found) this.escape.plan(grid, ec, px, pz, h, this.escAx, this.escAz, minHere, maxHere, rearRoom, forbid, 0);
        if (this.escape.found) {
          this.escRevSteer = this.escape.revSteer;
          this.escFwdSide = this.escape.fwdSide;
          this.escStopAt = moved + this.escape.revM;
          this.planned++;
        } else {
          // no way out found within the room: back along the trail (the car came that way), as far as stays clear
          this.trailFallbacks++;
          this.escFwdSide = 0;
          this.escStopAt = moved + this.escape.bestClearM;
          this.escRevSteer = this.escape.bestSteer;
          if (this.escape.trailTarget(px, pz, C.escapeTrailMinM, this.crumb)) this.escRevSteer = this.steerToReverseAt(car, this.crumb.x, this.crumb.z);
        }
      }
      if (moved >= this.escStopAt - 1e-6 || blocked) {
        s.escapeRevDone = true;
        // a reverse that stopped almost at once with something solid behind (a kerb the grid does not show): a pocket too
        if (blocked && moved < C.escapeBoxedM && this.rearGapM > 3 * C.escapeBoxedM && ++this.escPocket >= 2) this.machine.giveUp();
        this.escLastRevM = Math.max(this.escLastRevM, moved);
        this.escLastSide = this.escFwdSide === 0 ? 2 : this.escFwdSide;
        // (the planned way out is kept for the forward leg)
      }
      this.reverse(out, fwd, this.escRevSteer, C.escapeReverseMaxKmh / 3.6);
      return;
    }
    // the way out: steered at the aim (a hard turn to the planned side first), moderate speed
    const line = racingLine(track);
    const ai = lineIndexAhead(line, idx, C.escapeLegAimM);
    const err = wrapAngle(Math.atan2(line.x[ai]! - px, line.z[ai]! - pz) - h);
    const u = this.escFwdSide !== 0 && moved <= C.escapeTurnM ? this.escFwdSide : clamp(err / C.escapeAimRad, -1, 1);
    out.steer = u;
    out.brake = 0;
    const vWant = (Math.abs(err) > 0.6 ? C.escapeTurnKmh : C.escapeFwdKmh) / 3.6;
    out.throttle = fwd < -0.5 ? 1 : fwd < vWant ? 0.7 : 0;
    // beside a standing car the leg hands back only once the car points near the aim (handed back still turned across the road,
    // the corridor in front of it reads shut and the bot stops again), or at the end of the arc that was checked
    const pointed = this.escape.cars === 0 || Math.abs(err) < C.escapeFwdDoneRad;
    if ((moved >= C.escapeFwdDoneM && pointed) || moved >= C.escapeArcM || blocked) s.escapeFwdDone = true;
  }

  /** The input steer that swings the tail toward (tx, tz) while reversing (the same law as backing up to a gate). */
  private steerToReverseAt(car: Car, tx: number, tz: number): number {
    const dx = tx - car.position.x;
    const dz = tz - car.position.z;
    const alpha = wrapAngle(Math.atan2(dx, dz) - (car.heading + Math.PI));
    const maxA = Math.max(maxSteerAngle(car.spec, 3, 1), 0.05);
    const ld = Math.max(Math.hypot(dx, dz), 8);
    const delta = Math.atan(2 * car.spec.wheelBaseHalf * ((2 * Math.sin(alpha)) / ld));
    return clamp(-delta / maxA, -1, 1);
  }

  /** Brake pedal reverses once stopped; released at `maxMs` backwards. */
  private reverse(out: InputState, fwd: number, steer: number, maxMs: number): void {
    out.steer = steer;
    out.throttle = 0;
    out.brake = fwd > -maxMs ? 1 : 0;
  }

  private turnPedals(out: InputState, fwd: number): void {
    const m = this.machine;
    const C = TUNING.ai.recovery;
    const vMax = C.turnKmh / 3.6;
    out.throttle = 0;
    out.brake = 0;
    if (m.phase === "brake") {
      out.steer = 0;
      if (fwd > 0.5) out.brake = 0.8;
      else if (fwd < -0.5) out.throttle = 0.8;
    } else if (m.phase === "fwd") {
      out.steer = m.turnSign;
      if (fwd < vMax) out.throttle = fwd < -0.5 ? 1 : 0.6;
    } else {
      out.steer = -m.turnSign;
      out.brake = fwd > -vMax ? 1 : 0;
    }
  }

  /** The missed gate is close behind: reverse along the road to a point before it (the gate only counts forward). */
  private backUp(car: Car, track: TrackLayout, race: BotRaceView | null, idx: number, out: InputState): void {
    const C = TUNING.ai.recovery;
    const gate = race ? track.checkpoints[race.nextCheckpoint] : undefined;
    const wps = track.waypoints;
    const n = wps.length;
    const spacing = track.length / n;
    let tgt = idx;
    if (gate) {
      const gi = Math.round(gate.distance / spacing);
      tgt = (((gi - Math.round((C.missedClearM + 6) / spacing)) % n) + n) % n;
      // never aim past the car's own waypoint in the driving direction
      const ahead = (tgt - idx + n) % n;
      if (ahead < n / 2) tgt = (idx - 2 + n) % n;
    }
    const w = wps[tgt]!;
    const dx = w.x - car.position.x;
    const dz = w.z - car.position.z;
    const rear = car.heading + Math.PI;
    const alpha = wrapAngle(Math.atan2(dx, dz) - rear);
    // the rear heading steers like a forward heading, with the wheel angle reversed
    const maxA = Math.max(maxSteerAngle(car.spec, Math.abs(car.forwardSpeed), car.mods.steerAngle), 0.05);
    const ld = Math.max(Math.hypot(dx, dz), 8);
    const kappa = (2 * Math.sin(alpha)) / ld;
    const delta = Math.atan(2 * car.spec.wheelBaseHalf * kappa);
    out.steer = clamp(-delta / maxA, -1, 1);
    this.reverse(out, car.forwardSpeed, out.steer, C.missedReverseMs);
  }

  /** Aim at a point further up the racing line, slowed for the ground and the turn, deflected around hazards. */
  private aimAtLine(
    car: Car,
    track: TrackLayout,
    idx: number,
    distOff: number,
    aLatBase: number,
    mods: DriveMods,
  ): void {
    const C = TUNING.ai.recovery;
    const line = racingLine(track);
    const px = car.position.x;
    const pz = car.position.z;
    const L = clamp(C.aimMin + C.aimPerMetre * distOff, C.aimMin, C.aimMax);
    let ai = lineIndexAhead(line, idx, L);
    // v31: a rejoin never aims past a mandatory jump's lip (no road beyond it for the gap): it stops short, the run-up is taken normally
    if (track.jumps.length > 0) {
      const n = line.n;
      const h = track.length / n;
      const ahead = (((ai - idx) % n) + n) % n;
      for (const j of track.jumps) {
        const lipIdx = Math.floor((j.lip - 6) / h);
        const toLip = (((lipIdx - idx) % n) + n) % n;
        if (toLip < ahead) ai = ((lipIdx % n) + n) % n;
      }
    }
    let ax = line.x[ai]!;
    let az = line.z[ai]!;
    const dist = Math.max(Math.hypot(ax - px, az - pz), 1);
    const b0 = Math.atan2(ax - px, az - pz);
    const angles = C.probeAnglesDeg;
    if (this.replan <= 0 || !this.haveAim) {
      this.replan = C.replanTicks;
      this.angleIdx = this.chooseAngle(car, track, b0, Math.min(dist, C.probeLengthM));
    }
    this.replan--;
    this.haveAim = true;
    const theta = (angles[this.angleIdx]! * Math.PI) / 180;
    if (theta !== 0) {
      const lp = clamp(dist, 12, 30);
      ax = px + Math.sin(b0 + theta) * lp;
      az = pz + Math.cos(b0 + theta) * lp;
    }
    // speed: the ground, and the turn toward the aim
    const spec = car.spec;
    const alpha = wrapAngle(Math.atan2(ax - px, az - pz) - car.heading);
    const kappa = Math.abs((2 * Math.sin(alpha)) / Math.max(Math.hypot(ax - px, az - pz), 1));
    const offRoad = car.wheelsOffRoad >= C.grassWheels; // mostly on the grass (two wheels at the road edge are not)
    const aLat = aLatBase * (offRoad ? spec.offRoad.gripFactor : 1) * C.turnGripShare;
    let cap = Math.max(Math.sqrt(aLat / Math.max(kappa, 1e-3)), C.minSpeedMs);
    if (Math.abs(alpha) > Math.PI / 2) cap = Math.min(cap, C.awaySpeedMs);
    if (offRoad) cap = Math.min(cap, Math.max((spec.offRoad.maxSpeedKmh / 3.6) * C.grassSpeedShare, C.minSpeedMs));
    // far from the line the way is not known beyond the probe: drive at a sane speed, not at the speed the car arrived with
    cap = farRejoinCap(cap, distOff, offRoad);
    mods.aimActive = true;
    mods.aimX = ax;
    mods.aimZ = az;
    mods.trafficOffsetM = 0;
    mods.speedCap = cap;
  }

  /** In the water: head for the road edge on the car's side a little ahead, keep the power on. */
  private aimAtRoad(track: TrackLayout, idx: number, heading: number, lateral: number, mods: DriveMods): void {
    const C = TUNING.ai.recovery;
    const wps = track.waypoints;
    const n = wps.length;
    const spacing = track.length / n;
    const ti = (idx + Math.max(1, Math.round(C.waterAimM / spacing))) % n;
    const w = wps[ti]!;
    const hw = track.halfWidthAt(ti);
    const lat = clamp(lateral, -(hw - C.waterEdgeM), hw - C.waterEdgeM);
    mods.aimActive = true;
    mods.aimX = w.x + Math.cos(heading) * lat;
    mods.aimZ = w.z - Math.sin(heading) * lat;
    mods.trafficOffsetM = 0;
    mods.speedCap = C.waterSpeedMs;
    this.haveAim = false;
  }

  /** The probe angle (index into probeAnglesDeg) with a clear path; the previous choice is kept while it stays clear. */
  private chooseAngle(car: Car, track: TrackLayout, b0: number, len: number): number {
    const C = TUNING.ai.recovery;
    const angles = C.probeAnglesDeg;
    const grid = hazardGrid(track);
    grid.rampsOff = this.rampsOff;
    const need = car.spec.width / 2 + C.clearanceM;
    if (this.pathClear(car, track, grid, b0 + (angles[this.angleIdx]! * Math.PI) / 180, len, need) >= len)
      return this.angleIdx;
    let best = 0;
    let bestLen = -1;
    for (let i = 0; i < angles.length; i++) {
      const clear = this.pathClear(car, track, grid, b0 + (angles[i]! * Math.PI) / 180, len, need);
      if (clear >= len) return i;
      if (clear > bestLen) {
        bestLen = clear;
        best = i;
      }
    }
    return best;
  }

  /** Distance along bearing `b` (from `probeStepM`, to `len`) until the first hazard, boundary or water point; `len` if none. */
  private pathClear(car: Car, track: TrackLayout, grid: HazardGrid, b: number, len: number, need: number): number {
    const C = TUNING.ai.recovery;
    const px = car.position.x;
    const pz = car.position.z;
    const sx = Math.sin(b);
    const cz = Math.cos(b);
    const wl = car.waterLevel;
    for (let d = C.probeStepM; d <= len + 1e-9; d += C.probeStepM) {
      const x = px + sx * d;
      const z = pz + cz * d;
      if (grid.clearance(x, z, need + 1) < need) return d - C.probeStepM;
      if (wl !== undefined && track.heightAt(x, z, car.position.y) < wl + C.waterMarginM && !track.onIceSheet(x, z))
        return d - C.probeStepM;
    }
    return len;
  }
}
