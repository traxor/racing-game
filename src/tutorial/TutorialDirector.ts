// TutorialDirector (docs/PLAN-v16-tutorial.md): runs TUTORIAL_STEPS in order, stepped once per sim tick by the RaceSession
// (after the input stage, before the items stage). DOM-free and deterministic: it reads a per-tick sample of the world from
// its `TutorialHost` and acts on the world through the host; the session owns the freeze (ease + tick stop) and the single
// input poller (see RaceSession.frame / frozenStep) and tells the director when the world has stopped (`arrive`) and
// when it runs again (`settle`).
import { NEUTRAL_INPUT } from "../types";
import type { InputState, ItemId } from "../types";
import { actionsOf, gateConfirm, gateMask, gateStep, heldMask, newGateState } from "./gates";
import type { GateResult, GateState } from "./gates";
import {
  failureOutcome,
  newObjState,
  noteChainPair,
  noteDecoy,
  noteDummyHit,
  noteRepair,
  noteRookieHit,
  noteShieldHit,
  noteTetherBroken,
  objectiveProgress,
  resetObjState,
  tickObjective,
} from "./objectives";
import type { ObjResult, ObjSample, RookieHitKind } from "./objectives";
import { Trail, RookieDriver } from "./rookieDriver";
import type { RookiePose } from "./rookieDriver";
import { TUTORIAL_STEPS, TUTORIAL_TUNING } from "./script";
import type { TutorialStep, TutorialZoneId } from "./script";
import type { TutorialControl, TutorialNotice, TutorialObjectiveView, TutorialPhase, TutorialView } from "./types";
import { zoneReached } from "./zones";

/** What the director reads of the world each tick (the host fills it). */
/** The Rookie further than this from the player at a step's start is put back behind the player (metres). */
const ROOKIE_LOST_M = 2.5 * TUTORIAL_TUNING.rookieGapM;

export interface PlayerSample {
  /** Cumulative lap distance of the player, metres (zones.lapDistance). */
  s: number;
  speedKmh: number;
  x: number;
  z: number;
  offRoad: boolean;
  drifting: boolean;
  wrecked: boolean;
  /** A homing missile aimed at the player is close (the HUD's MISSILE warning). */
  missileWarning: boolean;
  /** Seconds of Boost item fuel burned in total. */
  boostBurnedS: number;
  finished: boolean;
  /** The Rookie's tyres are in / leaving a slick. */
  rookieOily: boolean;
  /** Player heading, radians. */
  heading: number;
  /** The player's harpoon is live on a parked dummy. */
  towing: boolean;
  /** The player's grapple is hooked to an anchor. */
  anchored: boolean;
  /** A Rookie missile that was locked on the player has lost the lock. */
  lockLost: boolean;
  rookie: RookiePose;
}

/** Index of the first step of `chapter` or later (0 for chapter 1; the length when there is none). */
export function firstStepOfChapter(steps: readonly TutorialStep[], chapter: number): number {
  const i = steps.findIndex((s) => s.chapter >= chapter);
  return i < 0 ? steps.length : i;
}

export function newPlayerSample(): PlayerSample {
  return {
    s: 0,
    speedKmh: 0,
    x: 0,
    z: 0,
    offRoad: false,
    drifting: false,
    wrecked: false,
    missileWarning: false,
    boostBurnedS: 0,
    finished: false,
    rookieOily: false,
    heading: 0,
    towing: false,
    anchored: false,
    lockLost: false,
    rookie: { x: 0, z: 0, heading: 0, speedKmh: 0 },
  };
}

/** A tether event as the director reads it (the structural subset of race/Tethers.ts `TetherEvent`). */
export interface TutorialTetherEvent {
  type: "attach" | "break";
  kind: string;
  owner: number;
  cause: string | null;
  carA: number;
  carB: number;
}

/** What the director does to the world (the RaceSession implements it; the unit checks fake it). */
export interface TutorialHost {
  readonly trackLength: number;
  /** Racers come first in the session's car list: a car index at or above this is a parked dummy. */
  readonly racerCount: number;
  sample(out: PlayerSample): void;
  /** The player has this item mounted. */
  hasItem(id: ItemId): boolean;
  /** Mounts the item on the player (with the pickup cue). */
  giveItem(id: ItemId): void;
  /** Puts the player `distance` metres along the lap (on the road, facing along it) at this speed; the race state is resynced. */
  teleportPlayer(distance: number, speedKmh: number): void;
  /** Player health (fraction of max) and front damage (0..1); undefined = unchanged. */
  setPlayerCondition(health: number | undefined, frontDamage: number | undefined): void;
  /** The road centre point at a lap distance. */
  pointAt(distance: number, out: { x: number; z: number }): void;
  /** Puts the Rookie on the road at a lap distance, at a speed. */
  rookieTeleport(distance: number, speedKmh: number): void;
  /** The Rookie is repaired (health, parts, tyres) after the hazard that hit it. */
  rookieRestore(): void;
  /** Puts the Rookie far off the road (the host holds it still). */
  rookiePark(): void;
  /** Hands the Rookie the item and presses its fire for one tick. */
  rookieFire(id: ItemId): void;
}

const PLAYER = 0;
const NOTICE_S = 2.5;
/** A `freezeOn: "missileWarning"` step freezes anyway this long after its start (the warning may never come). */
const FREEZE_ON_TIMEOUT_S = 4;
const HOLD_INPUT: Readonly<InputState> = Object.freeze({ ...NEUTRAL_INPUT, throttle: 1, brake: 1 });
/** Metres of centreline seeded into the Rookie's trail when it starts following. */
const SEED_STEP_M = 2;

export class TutorialDirector implements TutorialControl {
  readonly view: TutorialView;
  /** The Rookie's input this tick (the host copies it into the Rookie's slot); filled in place. */
  readonly rookieInput: InputState = { ...HOLD_INPUT };

  private readonly steps: readonly TutorialStep[];
  private idx = -1;
  private phase: TutorialPhase = "waiting";
  private started = false;
  private armed = false;
  private armedS = 0;
  private failures = 0;
  private skipping = false;
  private deferred: ObjResult | null = null;
  private objActive = false;
  private readonly obj = newObjState();
  private gate: GateState | null = null;
  private readonly gateRes: GateResult = { accepting: false, passed: false };
  private gateBits = 0;
  private lastHeld = 0;
  private freezeLevel = 0;
  private readonly sample = newPlayerSample();
  private readonly osample: ObjSample = {
    speedKmh: 0,
    offRoad: false,
    drifting: false,
    boostBurnedS: 0,
    finished: false,
    rookieOily: false,
    heading: 0,
    towing: false,
    anchored: false,
    lockLost: false,
  };
  private readonly completed: string[] = [];
  private hintId = "";
  private hintAge = -1;
  private noticeKind: TutorialNotice["kind"] | null = null;
  private noticeStep = "";
  private noticeAge = 0;
  private retryT = 0;
  private retryTeleported = false;
  /** Seconds until the Rookie is repaired and put back behind the player (after a hazard step: it may be wedged or wrecked). */
  private rookieResetT = 0;
  private rookieMode: "hold" | "follow" | "park" = "hold";
  /** The Rookie holds its Front button (a harpoon it fired stays on while the objective runs). */
  private rookieHoldFront = false;
  private readonly trail = new Trail();
  private readonly driver = new RookieDriver();
  private readonly tmpPt = { x: 0, z: 0 };
  private readonly objView: TutorialObjectiveView = { progress: 0, target: 1, done: false, elapsed: 0 };
  private readonly hintView = { stepId: "", age: 0 };
  private readonly noticeView: TutorialNotice = { kind: "done", stepId: "", age: 0 };

  constructor(
    private readonly host: TutorialHost,
    private readonly zones: ReadonlyMap<TutorialZoneId, number>,
    steps: readonly TutorialStep[] = TUTORIAL_STEPS,
    /** Start at the first step of this chapter (the "New items" entry: chapters before it are not played). */
    startChapter = 1,
  ) {
    this.steps = steps;
    this.idx = firstStepOfChapter(steps, startChapter) - 1;
    this.view = {
      step: null,
      stepIndex: 0,
      stepCount: steps.length,
      phase: "waiting",
      freeze: 0,
      accepting: false,
      gateHeld: [],
      objective: null,
      hint: null,
      notice: null,
      failures: 0,
      completed: this.completed,
      finished: false,
    };
    this.advance();
    this.syncView();
  }

  // ------------------------------------------------------------------ session API

  /** The item box roll override: the current step's `give` (null = normal rolls). */
  get rollOverride(): ItemId | null {
    return this.phase === "finished" ? null : (this.steps[this.idx]?.give ?? null);
  }
  /** The world should be (or already is) frozen: the session eases the time scale to 0. */
  get wantsFreeze(): boolean {
    return this.phase === "easingOut" || this.phase === "frozen";
  }
  get currentPhase(): TutorialPhase {
    return this.phase;
  }
  get finished(): boolean {
    return this.phase === "finished";
  }

  setFreezeLevel(level: number): void {
    this.freezeLevel = level;
    this.view.freeze = level;
  }

  /** Once per sim tick, after the player's input is known (`input` = the tick's applied input of the player). */
  step(dt: number, input: Readonly<InputState>): void {
    if (this.phase === "finished") return;
    this.lastHeld = heldMask(input);
    const p = this.sample;
    this.host.sample(p);
    this.age(dt);
    if (this.rookieResetT > 0) {
      this.rookieResetT -= dt;
      if (this.rookieResetT <= 0 && this.rookieMode === "follow") {
        this.host.rookieRestore();
        this.setRookie("follow");
      }
    }
    this.driveRookie(p, dt);
    switch (this.phase) {
      case "waiting":
        this.stepWaiting(dt, p);
        break;
      case "easingIn":
      case "active":
        this.stepObjective(dt, p);
        break;
      case "retrying":
        this.stepRetry(dt);
        break;
      default:
        break; // easingOut: the session decides when the world has stopped
    }
    this.syncView();
  }

  /** The world has stopped (the ease reached 0, or immediately in a headless session): the card is up. */
  arrive(): void {
    if (this.phase !== "easingOut") return;
    const step = this.steps[this.idx]!;
    this.phase = "frozen";
    this.gate = newGateState(this.lastHeld);
    this.gateBits = gateMask(step.gate!);
    this.gateRes.accepting = false;
    this.gateRes.passed = false;
    this.syncView();
  }

  /** One sample of the player's input while frozen (once per frame / headless advance step). Other buttons are ignored. */
  frozenInput(input: Readonly<InputState>, dt: number): void {
    if (this.phase !== "frozen" || !this.gate) return;
    const step = this.steps[this.idx]!;
    const held = heldMask(input);
    gateStep(this.gate, step.gate!, held, dt, TUTORIAL_TUNING.minCardS, this.gateRes);
    this.view.accepting = this.gateRes.accepting;
    this.setGateHeld(held & this.gateBits);
    if (this.gateRes.passed) this.resume();
    this.age(dt);
  }

  /** The world runs at full speed again after the gate: the objective (if any) runs, or the step is done. */
  settle(): void {
    if (this.phase !== "easingIn") return;
    this.phase = "active";
    const step = this.steps[this.idx]!;
    if (this.skipping) {
      this.skipping = false;
      this.advance();
    } else if (step.objective) {
      if (this.deferred !== null) {
        const r = this.deferred;
        this.deferred = null;
        this.handleResult(r, step);
      }
    } else {
      this.completeStep(step);
      this.advance();
    }
    this.syncView();
  }

  confirm(): void {
    if (this.phase === "frozen" && this.gate) gateConfirm(this.gate, TUTORIAL_TUNING.minCardS);
  }

  skipStep(): void {
    switch (this.phase) {
      case "finished":
        return;
      case "easingOut":
      case "frozen":
      case "easingIn":
        this.skipping = true;
        this.phase = "easingIn";
        break;
      default:
        this.advance();
    }
    this.syncView();
  }

  skipAll(): void {
    this.phase = "finished";
    this.view.finished = true;
    this.skipping = false;
    this.syncView();
  }

  // ------------------------------------------------------------------ world events (the session forwards them)

  /** A health loss of car `victim` (index into the session's cars). */
  onDamage(victim: number, source: number, item: ItemId | undefined, lost: number, absorbed: number): void {
    if (!this.objActive || victim < this.host.racerCount) return;
    noteDummyHit(this.obj, this.steps[this.idx]?.objective, PLAYER, victim, source, item, lost, absorbed);
  }
  /** The Rookie was hit by something the player dropped. */
  onRookieHit(kind: RookieHitKind): void {
    if (this.objActive) noteRookieHit(this.obj, kind);
  }
  /** A shield of the player absorbed a hit. */
  onShieldHit(): void {
    if (this.objActive) noteShieldHit(this.obj);
  }
  /** The player's flares broke a missile's lock. */
  onDecoy(): void {
    if (this.objActive) noteDecoy(this.obj);
  }
  /** A tether attached or broke (the session forwards its tether events): a chain shot of the player tied a pair together; a
   *  harpoon of the Rookie on the player broke. */
  onTether(e: Readonly<TutorialTetherEvent>): void {
    if (!this.objActive) return;
    if (e.type === "attach" && e.kind === "chain" && e.owner === PLAYER) noteChainPair(this.obj);
    else if (
      e.type === "break" &&
      e.kind === "harpoon" &&
      e.owner !== PLAYER &&
      (e.carA === PLAYER || e.carB === PLAYER)
    )
      noteTetherBroken(this.obj, e.cause ?? "");
  }
  /** The player took a repair kit. */
  onRepair(): void {
    if (this.objActive) noteRepair(this.obj);
  }
  // ------------------------------------------------------------------ the state machine

  private zone(id: TutorialZoneId): number {
    return this.zones.get(id)!;
  }

  private age(dt: number): void {
    if (this.hintAge >= 0) this.hintAge += dt;
    if (this.noticeKind !== null) {
      this.noticeAge += dt;
      if (this.noticeAge > NOTICE_S) this.noticeKind = null;
    }
  }

  private setNotice(kind: TutorialNotice["kind"], stepId: string): void {
    this.noticeKind = kind;
    this.noticeStep = stepId;
    this.noticeAge = 0;
  }

  /** The next step becomes current (or the tutorial ends). */
  private advance(): void {
    this.idx++;
    this.started = false;
    this.armed = false;
    this.failures = 0;
    this.deferred = null;
    this.objActive = false;
    this.skipping = false;
    this.gate = null;
    resetObjState(this.obj);
    if (this.idx >= this.steps.length) {
      this.idx = this.steps.length;
      this.phase = "finished";
      this.view.finished = true;
    } else this.phase = "waiting";
  }

  private completeStep(step: TutorialStep): void {
    this.completed.push(step.id);
  }

  private stepWaiting(dt: number, p: PlayerSample): void {
    const step = this.steps[this.idx]!;
    if (!this.started) {
      if (step.at !== null && !zoneReached(p.s, this.zone(step.at))) return;
      this.startStep(step);
      if (this.phase !== "waiting") return;
    }
    if (this.armed) {
      this.armedS += dt;
      if (p.missileWarning || this.armedS >= FREEZE_ON_TIMEOUT_S) {
        this.armed = false;
        this.phase = "easingOut";
      }
    }
  }

  /** The step's zone was reached: hand over the item, apply the setup, then freeze / run the objective / show the hint. */
  private startStep(step: TutorialStep): void {
    this.started = true;
    if (step.give && !this.host.hasItem(step.give)) this.host.giveItem(step.give);
    const set = step.setup;
    if (set) {
      if (set.health !== undefined || set.frontDamage !== undefined)
        this.host.setPlayerCondition(set.health, set.frontDamage);
      if (set.rookie) this.setRookie(set.rookie);
    }
    // a Rookie that fell far behind (a retry teleport, a crash, a slow recovery) is put back behind the player, so every
    // rear item has a target
    if (!set?.rookie && this.rookieMode === "follow") {
      const r = this.sample.rookie;
      if (Math.hypot(r.x - this.sample.x, r.z - this.sample.z) > ROOKIE_LOST_M) this.setRookie("follow");
    }
    if (step.rookieFire && (step.freezeOn || step.kind !== "freeze")) this.host.rookieFire(step.rookieFire);
    switch (step.kind) {
      case "hint":
        this.hintId = step.id;
        this.hintAge = 0;
        this.completeStep(step);
        this.advance();
        break;
      case "objective":
        this.beginObjective();
        this.phase = "active";
        break;
      case "freeze":
        if (step.freezeOn) {
          this.armed = true;
          this.armedS = 0;
        } else this.phase = "easingOut";
        break;
    }
  }

  private beginObjective(): void {
    resetObjState(this.obj);
    this.deferred = null;
    this.objActive = true;
    this.rookieHoldFront = this.steps[this.idx]?.rookieHoldFront === true;
  }

  /** The gate was pressed: the world speeds up; the objective starts counting at once (a hit may land while it eases). */
  private resume(): void {
    this.phase = "easingIn";
    this.gate = null;
    this.view.accepting = false;
    this.setGateHeld(0);
    const step = this.steps[this.idx]!;
    if (step.objective) this.beginObjective();
    if (step.rookieFire && !step.freezeOn) this.host.rookieFire(step.rookieFire);
  }

  private stepObjective(dt: number, p: PlayerSample): void {
    const step = this.steps[this.idx]!;
    const rule = step.objective;
    if (!rule || !this.objActive || this.deferred !== null || this.skipping) return;
    const o = this.osample;
    o.speedKmh = p.speedKmh;
    o.offRoad = p.offRoad;
    o.drifting = p.drifting;
    o.boostBurnedS = p.boostBurnedS;
    o.finished = p.finished;
    o.rookieOily = p.rookieOily;
    o.heading = p.heading;
    o.towing = p.towing;
    o.anchored = p.anchored;
    o.lockLost = p.lockLost;
    const atBy = rule.by !== undefined && zoneReached(p.s, this.zone(rule.by));
    const res = tickObjective(rule, this.obj, o, dt, atBy);
    if (res === "pending") return;
    if (this.phase === "easingIn")
      this.deferred = res; // handled once the world runs again (settle)
    else this.handleResult(res, step);
  }

  private handleResult(res: ObjResult, step: TutorialStep): void {
    const rule = step.objective!;
    this.objActive = false;
    if (rule.spec.type === "rookieHit" && (res === "done" || res === "timeout")) this.rookieResetT = 1.5;
    switch (res) {
      case "done":
        this.setNotice("done", step.id);
        this.completeStep(step);
        this.advance();
        break;
      case "timeout":
        this.setNotice("passAnyway", step.id);
        this.advance();
        break;
      case "failed": {
        this.failures++;
        if (failureOutcome(rule, this.failures) === "retry") {
          this.setNotice("retry", step.id);
          this.phase = "retrying";
          this.retryT = 0;
          this.retryTeleported = false;
        } else {
          this.setNotice("passAnyway", step.id);
          this.advance();
        }
        break;
      }
      default:
        break;
    }
  }

  private stepRetry(dt: number): void {
    const step = this.steps[this.idx]!;
    const retry = step.objective!.retry!;
    this.retryT += dt;
    if (!this.retryTeleported && this.retryT >= TUTORIAL_TUNING.retryFadeS / 2) {
      this.retryTeleported = true;
      this.host.teleportPlayer(this.zone(retry.zone) - retry.back, retry.speedKmh);
    }
    if (this.retryT >= TUTORIAL_TUNING.retryFadeS) {
      // the step runs again from its zone (and its freeze): it is handed its item again if the first try used it up
      this.phase = "waiting";
      this.started = false;
      this.armed = false;
      resetObjState(this.obj);
    }
  }

  // ------------------------------------------------------------------ the Rookie

  private setRookie(mode: "follow" | "park"): void {
    this.rookieMode = mode;
    if (mode === "park") {
      this.host.rookiePark();
      return;
    }
    const s = this.sample.s;
    const from = s - TUTORIAL_TUNING.rookieGapM;
    this.host.rookieTeleport(from, this.sample.speedKmh);
    this.trail.clear();
    this.driver.reset();
    for (let d = from - 10; d < s - 3; d += SEED_STEP_M) {
      this.host.pointAt(d, this.tmpPt);
      this.trail.push(this.tmpPt.x, this.tmpPt.z);
    }
  }

  private driveRookie(p: PlayerSample, dt: number): void {
    const out = this.rookieInput;
    if (this.rookieMode !== "follow") {
      out.throttle = HOLD_INPUT.throttle;
      out.brake = HOLD_INPUT.brake;
      out.steer = 0;
      out.drift = false;
      out.useItem = false;
      out.useSecondary = false;
      out.useFront = false;
      out.lookBack = false;
      out.reset = false;
      return;
    }
    this.trail.push(p.x, p.z);
    this.driver.update(p.rookie, this.trail, p.speedKmh, out, dt);
    if (this.rookieHoldFront && this.objActive) out.useFront = true;
  }

  // ------------------------------------------------------------------ view

  private setGateHeld(mask: number): void {
    const cur = this.view.gateHeld;
    const next = actionsOf(mask);
    if (cur.length !== next.length || cur.some((a, i) => a !== next[i])) this.view.gateHeld = next;
  }

  private syncView(): void {
    const v = this.view;
    const step = this.steps[this.idx] ?? null;
    v.step = step;
    v.stepIndex = Math.min(this.idx, this.steps.length - 1);
    v.phase = this.phase;
    v.freeze = this.freezeLevel;
    v.failures = this.failures;
    v.finished = this.phase === "finished";
    if (this.phase !== "frozen") {
      v.accepting = false;
      if (v.gateHeld.length > 0) v.gateHeld = [];
    }
    const rule = step?.objective;
    if (rule && this.objActive && (this.phase === "active" || this.phase === "easingIn")) {
      const pr = objectiveProgress(rule.spec, this.obj, this.sample.speedKmh);
      const ov = this.objView;
      ov.progress = pr.progress;
      ov.target = pr.target;
      ov.done = false;
      ov.elapsed = this.obj.elapsed;
      v.objective = ov;
    } else v.objective = null;
    if (this.hintAge >= 0 && this.hintAge < TUTORIAL_TUNING.hintS) {
      this.hintView.stepId = this.hintId;
      this.hintView.age = this.hintAge;
      v.hint = this.hintView;
    } else v.hint = null;
    if (this.noticeKind !== null) {
      const n = this.noticeView;
      n.kind = this.noticeKind;
      n.stepId = this.noticeStep;
      n.age = this.noticeAge;
      v.notice = n;
    } else v.notice = null;
  }
}
