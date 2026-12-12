// TutorialDirector (docs/PLAN-v16-tutorial.md): runs TUTORIAL_STEPS in order, stepped once per sim tick by the RaceSession
// (after the input stage, before the items stage). DOM-free and deterministic: it reads a per-tick sample of the world from
// its `TutorialHost` and acts on the world through the host; the session owns the freeze (ease + tick stop) and the single
// input poller (see RaceSession.frame / frozenStep) and tells the director when the world has stopped (`arrive`) and
// when it runs again (`settle`).
import { NEUTRAL_INPUT } from "../types";
import type { InputState, ItemId } from "../types";
import { ACTION_BIT, actionsOf, gateConfirm, gateMask, gateOwnMask, gateStep, heldMask, newGateState } from "./gates";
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
import { TUTORIAL_STEPS, TUTORIAL_TUNING, buttonOfItem } from "./script";
import type { TutorialStep, TutorialZoneId } from "./script";
import type { TutorialControl, TutorialNotice, TutorialObjectiveView, TutorialPhase, TutorialView } from "./types";
import { zoneReached } from "./zones";

/** The Rookie further than this from the player at a step's start is put back behind the player (metres). */
const ROOKIE_LOST_M = 2.5 * TUTORIAL_TUNING.rookieGapM;

/** What the director reads of the world each tick (the host fills it). */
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
  /** v24: a shot of the Rookie is live: a missile / rocket / grapple bolt of it in flight, or its harpoon latched on the player. */
  rookieShotLive: boolean;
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
    rookieShotLive: false,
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
  // ---- v24 (docs/PLAN-v24-tutorial-foolproof.md)
  /** Charges of `id` on the player's mount (0 = not mounted). The director reads a fall as "the item was used". */
  itemCharges(id: ItemId): number;
  /** A fresh attempt's world: parked dummies repaired and back on their spots; everything the player has put into the world
   *  is removed (ground hazards, barrier, projectiles, chain weights, tethers of the player, smoke). */
  resetTargets(): void;
  /** A fresh attempt's player: oily tyres, punctures, chain wrap and tethers on the player cleared; part damage 0; health
   *  raised to at least `minHealth` (fraction of max; never lowered). */
  restorePlayer(minHealth: number): void;
  /** The player's speed is cut to at most this (km/h), direction kept. */
  capPlayerSpeed(kmh: number): void;
  /** A scripted hit on the player's rear shield, credited to the Rookie (Car.applyHit from behind, ~30 HP, no knock). */
  strikeShield(): void;
}

const PLAYER = 0;
const NOTICE_S = 2.5;
/** A `freezeOn: "missileWarning"` step freezes anyway this long after its start (the warning may never come). */
const FREEZE_ON_TIMEOUT_S = 4;
const HOLD_INPUT: Readonly<InputState> = Object.freeze({ ...NEUTRAL_INPUT, throttle: 1, brake: 1 });
/** Metres of centreline seeded into the Rookie's trail when it starts following. */
const SEED_STEP_M = 2;
/** v24: a `freezeOn` step with `rookieRefire` waits this long for the missile warning (the others FREEZE_ON_TIMEOUT_S). */
const FREEZE_ON_REFIRE_CAP_S = 8;
/** v24: seconds an objective waits for the player to use the item before the strip pulses the button. */
const REMINDER_S = 5;
/** v24: an objective without a `by` zone whose item is still unused after this long is a failed attempt (seconds). */
const UNUSED_FAIL_S = 15;
/** v24: restarts that cost no failure when the car reaches the deadline zone without having used the item; the next one counts
 *  (a player who never presses cannot loop on one step for ever). */
export const UNUSED_FREE_RESTARTS = 1;
/** v24: an item fully spent this long ago (and nothing in flight / towing) with no result is a failed attempt. */
const SPENT_GRACE_S = 4;
/** v24: more metres than this behind a retry step's start point (`zone - back`) restarts the attempt (no failure counted). */
const BACKWARD_RESTART_M = 80;
/** v24: the Rookie shoots only from this distance band behind the player (metres); else it is put back first. */
const ROOKIE_SHOT_MIN_M = 15;
const ROOKIE_SHOT_MAX_M = 45;
const ROOKIE_SHOT_DELAY_S = 0.5;
/** v24: a Rookie shot counts as gone only this long after it was fired (the projectile needs a tick to appear). */
const ROOKIE_SHOT_SETTLE_S = 0.5;
/** v24: no shield hit this long after the scripted strike: the step is done anyway. */
const STRIKE_WAIT_S = 1;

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
  private deferredNoCount = false;
  private objActive = false;
  private readonly obj = newObjState();
  private gate: GateState | null = null;
  private readonly gateRes: GateResult = { accepting: false, passed: false, via: null };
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
  /** 1 + restarts of the current step. */
  private attempt = 1;
  /** Charges of the step's item right after it was handed over (a fall = used). */
  private fullCharges = 0;
  /** The current step's timeout runs from the item's use (it has a `give` with a button and an objective). */
  private gated = false;
  /** Seconds the item has been fully spent with nothing in flight. */
  private spentS = 0;
  /** Buttons held through the end of a lock (or a Continue press of Drift): locked until released. */
  private releaseMask = 0;
  /** A restart that waits for the next tick (the session resets the car first: the Rookie must follow the new place). */
  private restartPending = false;
  /** The pending restart is a counted failure (a wreck respawn). */
  private restartCounts = false;
  /** Restarts of the current step that were free (the deadline zone reached with the item unused). */
  private unusedRestarts = 0;
  private shots = 0;
  private refires = 0;
  private sinceShotS = 0;
  private pendingShotT = 0;
  private pendingShotItem: ItemId | null = null;
  private struck = false;
  private strikeT = 0;
  private shieldSeen = false;
  private tetherBroke = false;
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
      lockedSlot: null,
      reminder: false,
      attempt: 1,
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

  /**
   * v24. ACTION_BIT mask (tutorial/gates.ts: primary / secondary / front / drift) of the player's buttons the session must
   * force to false this tick: read right after `step()` and applied to the player's input BEFORE the edge stage.
   */
  get lockedButtons(): number {
    if (this.phase === "finished") return 0;
    return this.releaseMask | (this.cardLocked() ? this.itemBit(this.steps[this.idx]) : 0);
  }

  /**
   * v24. The player pressed Reset (rising edge, racing, not wrecked). true = the director restarts the current step itself
   * (it teleports the player): the session must NOT run its own reset-to-checkpoint. false = the session resets as usual.
   */
  onPlayerReset(): boolean {
    if (!this.restartable()) return false;
    if (this.steps[this.idx]!.objective!.retry) {
      this.restartAttempt(false);
      this.syncView();
      return true;
    }
    this.restartPending = true; // no teleport: restarts on the next tick, once the session has put the car back
    return false;
  }

  /** v24. The player's wreck is over and the session has put the car back on the road (after its own respawn). */
  onPlayerRespawn(): void {
    if (!this.restartable()) return;
    // a wreck counts as a failure: a player who is wrecked on every attempt must not loop on the step forever
    if (this.steps[this.idx]!.objective!.retry) {
      this.restartAttempt(true);
      this.syncView();
    } else {
      this.restartPending = true;
      this.restartCounts = true;
    }
  }

  setFreezeLevel(level: number): void {
    this.freezeLevel = level;
    this.view.freeze = level;
  }

  /** Once per sim tick, after the player's input is known (`input` = the tick's applied input of the player). */
  step(dt: number, input: Readonly<InputState>): void {
    if (this.phase === "finished") return;
    this.lastHeld = heldMask(input);
    this.releaseMask &= this.lastHeld;
    const p = this.sample;
    this.host.sample(p);
    if (this.restartPending) {
      this.restartPending = false;
      const counts = this.restartCounts;
      this.restartCounts = false;
      if (this.restartable()) this.restartAttempt(counts);
    }
    this.age(dt);
    if (this.pendingShotT > 0) {
      this.pendingShotT -= dt;
      if (this.pendingShotT <= 0 && this.pendingShotItem) this.shootRookie(this.pendingShotItem);
    }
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
    this.gateRes.via = null;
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
    if (this.gateRes.passed) this.resume(held);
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
        this.handleResult(r, step, this.deferredNoCount);
        this.deferredNoCount = false;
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
    if (!this.objActive) return;
    noteShieldHit(this.obj);
    this.shieldSeen = true;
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
    ) {
      this.tetherBroke = true;
      noteTetherBroken(this.obj, e.cause ?? "");
    }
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
    this.attempt = 1;
    this.unusedRestarts = 0;
    this.restartPending = false;
    this.restartCounts = false;
    this.deferred = null;
    this.deferredNoCount = false;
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
      if (!p.missileWarning) this.maybeRefire(step, dt, p, true);
      const cap = step.rookieRefire ? FREEZE_ON_REFIRE_CAP_S : FREEZE_ON_TIMEOUT_S;
      if (p.missileWarning || this.armedS >= cap) {
        this.armed = false;
        this.phase = "easingOut";
      }
    }
  }

  /** The step's zone was reached: start an attempt (fresh item, targets, player), then freeze / run the objective / show the hint. */
  private startStep(step: TutorialStep): void {
    this.started = true;
    this.beginAttempt(step);
    if (step.rookieFire && (step.freezeOn || step.kind !== "freeze")) this.fireRookie(step);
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
    this.obj.useGated = this.gated;
    this.deferred = null;
    this.deferredNoCount = false;
    this.objActive = true;
    this.rookieHoldFront = this.steps[this.idx]?.rookieHoldFront === true;
  }

  /**
   * v24. A fresh attempt of a step (at its first start and at every restart): the item handed over again with full charges,
   * the world and the player reset, the step's setup applied, the Rookie put back behind the player.
   */
  private beginAttempt(step: TutorialStep): void {
    const rule = step.objective;
    this.shots = 0;
    this.refires = 0;
    this.sinceShotS = 0;
    this.pendingShotT = 0;
    this.pendingShotItem = null;
    this.struck = false;
    this.strikeT = 0;
    this.shieldSeen = false;
    this.tetherBroke = false;
    this.spentS = 0;
    this.fullCharges = 0;
    this.gated = step.give !== undefined && rule !== undefined && buttonOfItem(step.give) !== null;
    const set = step.setup;
    const itemStep =
      step.give !== undefined || step.rookieFire !== undefined || (rule !== undefined && rule.spec.type !== "finish");
    if (itemStep && step.kind !== "hint") {
      this.host.resetTargets();
      const keepsDamage = set?.health !== undefined || set?.frontDamage !== undefined || rule?.spec.type === "repaired";
      if (!keepsDamage) this.host.restorePlayer(0.5);
    }
    if (step.give) {
      this.host.giveItem(step.give);
      this.fullCharges = this.host.itemCharges(step.give);
    }
    if (set) {
      if (set.health !== undefined || set.frontDamage !== undefined)
        this.host.setPlayerCondition(set.health, set.frontDamage);
      if (set.rookie) this.setRookie(set.rookie);
    }
    // a Rookie that fell far behind (a retry teleport, a crash, a slow recovery) is put back behind the player, so every
    // rear item has a target; on a restart it is always put back
    if (!set?.rookie && this.rookieMode === "follow") {
      const r = this.sample.rookie;
      if (this.attempt > 1 || Math.hypot(r.x - this.sample.x, r.z - this.sample.z) > ROOKIE_LOST_M)
        this.setRookie("follow");
    }
  }

  /** The current step can be restarted by a reset / respawn: it has started, has an objective and an item or a retry stretch. */
  private restartable(): boolean {
    const step = this.steps[this.idx];
    if (!step || !this.started || this.phase === "retrying" || this.phase === "finished") return false;
    const rule = step.objective;
    if (!rule || rule.spec.type === "finish") return false;
    return rule.retry !== undefined || step.give !== undefined;
  }

  /**
   * v24. Another attempt of the current step. `counts`: it is a failure (after the allowed attempts the step passes anyway;
   * false = a reset, a respawn, driving backward, a restart before the item was used: never ends the step). A step with a
   * `retry` stretch fades and teleports back; one without restarts in place (the card again). Returns false when the step
   * passed anyway instead.
   */
  private restartAttempt(counts: boolean): boolean {
    const step = this.steps[this.idx]!;
    const rule = step.objective!;
    this.objActive = false;
    this.deferred = null;
    this.deferredNoCount = false;
    this.restartPending = false;
    if (counts) {
      this.failures++;
      if (failureOutcome(rule, this.failures) !== "retry") {
        this.setNotice("passAnyway", step.id);
        this.advance();
        return false;
      }
    }
    this.attempt++;
    this.setNotice("retry", step.id);
    this.gate = null;
    this.armed = false;
    this.skipping = false;
    this.view.accepting = false;
    resetObjState(this.obj);
    if (rule.retry) {
      this.phase = "retrying";
      this.retryT = 0;
      this.retryTeleported = false;
      return true;
    }
    this.beginAttempt(step);
    if (step.freezeOn) {
      this.armed = true;
      this.armedS = 0;
      this.phase = "waiting";
      this.fireRookie(step);
    } else this.phase = "easingOut";
    return true;
  }

  /** The gate was passed: the world speeds up; the objective starts counting at once (a hit may land while it eases). */
  private resume(held: number): void {
    this.phase = "easingIn";
    this.gate = null;
    this.view.accepting = false;
    this.setGateHeld(0);
    const step = this.steps[this.idx]!;
    // the item button (and a Continue press of Drift) stays dead until released, unless the card was left by pressing the
    // item's own button on a step that fires from the card: that press is latched into the first tick
    const via = this.gateRes.via;
    const bit = this.itemBit(step);
    let rel = 0;
    if (via === "continue") rel |= held & ACTION_BIT.drift;
    const firesFromCard = via === "press" && (gateOwnMask(step.gate!) & bit) !== 0;
    if (bit !== 0 && !firesFromCard) rel |= held & bit;
    this.releaseMask = rel;
    if (step.objective) this.beginObjective();
    if (step.aim && step.objective?.retry) this.host.capPlayerSpeed(step.objective.retry.speedKmh + 20);
    if (step.rookieFire && !step.freezeOn) this.fireRookie(step);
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
    if (this.gated) {
      // the item's use starts the clock: a fall of its charges
      const charges = this.host.itemCharges(step.give!);
      if (this.obj.usedS < 0 && charges < this.fullCharges) this.obj.usedS = 0;
      if (this.obj.usedS >= 0 && charges <= 0 && !p.towing && !p.anchored) this.spentS += dt;
      else this.spentS = 0;
    }
    let res = tickObjective(rule, this.obj, o, dt, atBy);
    let noCount = false;
    if (res === "pending") {
      if (this.gated && this.obj.usedS >= 0 && rule.timeoutS === undefined && this.spentS >= SPENT_GRACE_S)
        res = "failed";
      // a step with no deadline zone (the Rookie steps) must not wait forever for a player who never uses the item:
      // a counted failure (the card again; after the allowed attempts the step passes anyway)
      else if (this.gated && this.obj.usedS < 0 && rule.by === undefined && this.obj.elapsed >= UNUSED_FAIL_S)
        res = "failed";
      else if (
        rule.retry &&
        this.phase === "active" &&
        p.s < this.zone(rule.retry.zone) - rule.retry.back - BACKWARD_RESTART_M
      ) {
        res = "failed";
        noCount = true;
      } else {
        if (!this.shieldSeen && !this.tetherBroke) this.maybeRefire(step, dt, p, false);
        if (this.struck) {
          this.strikeT += dt;
          if (this.strikeT >= STRIKE_WAIT_S) res = "done";
        }
      }
    } else if (res === "failed" && this.gated && this.obj.usedS < 0 && atBy) {
      // arrived without using the item: the first time it is only a restart, after that a counted failure
      noCount = this.unusedRestarts < UNUSED_FREE_RESTARTS;
      if (noCount) this.unusedRestarts++;
    }
    if (res === "pending") return;
    if (this.phase === "easingIn") {
      this.deferred = res; // handled once the world runs again (settle)
      this.deferredNoCount = noCount;
    } else this.handleResult(res, step, noCount);
  }

  private handleResult(res: ObjResult, step: TutorialStep, noCount = false): void {
    const rule = step.objective!;
    this.objActive = false;
    const rookieHit = rule.spec.type === "rookieHit";
    switch (res) {
      case "done":
        if (rookieHit) this.rookieResetT = 1.5;
        this.setNotice("done", step.id);
        this.completeStep(step);
        this.advance();
        break;
      case "timeout":
      case "failed":
        if (!this.restartAttempt(!noCount) && rookieHit) this.rookieResetT = 1.5;
        break;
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

  // ------------------------------------------------------------------ the item lock

  /** The ACTION_BIT of the fire button of the step's item (0: no item, or a passive one). */
  private itemBit(step: TutorialStep | undefined): number {
    const b = step?.give ? buttonOfItem(step.give) : null;
    return b === null || b === undefined ? 0 : ACTION_BIT[b];
  }

  /** The step's item is locked: its card has not been dismissed yet. */
  private cardLocked(): boolean {
    const step = this.steps[this.idx];
    if (!step?.give) return false;
    const ph = this.phase;
    return ph === "waiting" || ph === "easingOut" || ph === "frozen" || ph === "retrying";
  }

  // ------------------------------------------------------------------ the Rookie

  /** The Rookie fires the step's item once: first checked to be 15..45 m behind the player, else put back and delayed. */
  private fireRookie(step: TutorialStep): void {
    const id = step.rookieFire;
    if (!id) return;
    if (this.rookieMode === "follow") {
      const r = this.sample.rookie;
      const d = Math.hypot(r.x - this.sample.x, r.z - this.sample.z);
      if (d < ROOKIE_SHOT_MIN_M || d > ROOKIE_SHOT_MAX_M) {
        this.setRookie("follow");
        this.pendingShotT = ROOKIE_SHOT_DELAY_S;
        this.pendingShotItem = id;
        return;
      }
    }
    this.shootRookie(id);
  }

  private shootRookie(id: ItemId): void {
    this.pendingShotT = 0;
    this.pendingShotItem = null;
    this.host.rookieFire(id);
    this.shots++;
    this.sinceShotS = 0;
  }

  /**
   * Fires the Rookie's shot again (`rookieRefire` times) once the last one is gone without a result; then, for a `strike`
   * step, the scripted shield hit. `armedWindow`: waiting for the missile warning (no strike there).
   */
  private maybeRefire(step: TutorialStep, dt: number, p: PlayerSample, armedWindow: boolean): void {
    const n = step.rookieRefire;
    if (n === undefined || !step.rookieFire) return;
    this.sinceShotS += dt;
    if (this.pendingShotT > 0 || this.shots === 0 || p.rookieShotLive || this.sinceShotS < ROOKIE_SHOT_SETTLE_S) return;
    if (this.refires < n) {
      this.refires++;
      // after a freezeOn step's card the missile that hit cost 45 HP: another one must never wreck the player
      if (step.freezeOn && !armedWindow) this.host.restorePlayer(0.5);
      this.fireRookie(step);
    } else if (step.strike && !armedWindow && !this.struck) {
      this.struck = true;
      this.strikeT = 0;
      this.host.strikeShield();
    }
  }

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
    v.attempt = this.attempt;
    v.finished = this.phase === "finished";
    const lockedItem = this.lockedButtons & this.itemBit(step ?? undefined);
    v.lockedSlot =
      lockedItem === 0 || !step?.give
        ? null
        : buttonOfItem(step.give) === "primary"
          ? "roof"
          : buttonOfItem(step.give) === "front"
            ? "front"
            : "rear";
    v.reminder =
      this.gated && this.objActive && this.phase === "active" && this.obj.usedS < 0 && this.obj.elapsed >= REMINDER_S;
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
