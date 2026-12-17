// Tutorial objective evaluators (pure, DOM-free). The director feeds one sample per tick plus the events (hits, hazards,
// decoys, shield hits) and asks for a verdict.
import type { ItemId } from "../types";
import type { ObjectiveRule, ObjectiveSpec } from "./script";

/** What a tick knows about the player that the evaluators read. */
export interface ObjSample {
  speedKmh: number;
  offRoad: boolean;
  drifting: boolean;
  /** Seconds of Boost item fuel burned in total (monotonic over the session). */
  boostBurnedS: number;
  finished: boolean;
  /** The Rookie's tyres are in / leaving a slick right now. */
  rookieOily: boolean;
  /** Heading of the player's car, radians (any range: only differences are read). */
  heading: number;
  /** The player's harpoon is live on a parked dummy (it is being towed). */
  towing: boolean;
  /** The player's grapple is hooked to an anchor (a swing). */
  anchored: boolean;
  /** Some missile of the Rookie that was launched with a lock on the player has lost it (smoke, flares). */
  lockLost: boolean;
  /** Metres driven from the step's start point toward the rule's `by` zone, clamped to 0..wayTotal (0 when a zone is missing). */
  way: number;
  /** Metres between the step's `at` zone and the rule's `by` zone (0 when either is missing). */
  wayTotal: number;
}

/** Seconds the drifting flag may drop without ending a run (a flicker); the gap itself does not count as drift. */
export const DRIFT_GRACE_S = 0.2;

/** Seconds a harpoon has to tow the player toward a dummy for `harpoonTow` to count. */
export const TOW_SECONDS = 1;

export type RookieHitKind = "oil" | "spikes" | "mine" | "barrier" | "skyhammer";
const ROOKIE_BIT: Record<RookieHitKind, number> = { oil: 1, spikes: 2, mine: 4, barrier: 8, skyhammer: 16 };
const FLAG_DECOY = 1;
const FLAG_SHIELD = 2;
const FLAG_REPAIR = 4;
const FLAG_PAIR = 8;
const FLAG_LOCK = 16;
const FLAG_BROKEN_SLIP = 32;

export interface ObjState {
  /** Seconds since the objective started. */
  elapsed: number;
  /** Speed in the objective's first tick, km/h (-1 = not yet read). */
  startKmh: number;
  speedMax: number;
  offRoadS: number;
  /** Seconds of the CURRENT continuous drift (0 once it has ended; the grace gap is not counted). */
  driftRun: number;
  /** Seconds since the drifting flag last held (a run ends past DRIFT_GRACE_S). */
  driftGap: number;
  /** The car is off the road in the latest tick. */
  offNow: boolean;
  /** The monotone best `way` and the way's total. */
  way: number;
  wayTotal: number;
  hits: number;
  /** Car indices of the distinct dummies hit. */
  distinct: number[];
  rookieHits: number;
  flags: number;
  /** boostBurnedS when the objective started (-1 = not yet read). */
  boostBase: number;
  boostS: number;
  /** Seconds the player has been towed by a harpoon on a dummy. */
  towS: number;
  /** Degrees the heading turned while the grapple was anchored. */
  swingDeg: number;
  /** Previous heading while anchored (NaN = not anchored last tick). */
  prevHeading: number;
  /** v24: the rule's `timeoutS` counts from the item's first use (`usedS`), not from the start (the director sets it). */
  useGated: boolean;
  /** Seconds since the item was first used; -1 = not used yet (the director sets 0 on the first use). */
  usedS: number;
}

export function newObjState(): ObjState {
  return {
    elapsed: 0,
    startKmh: -1,
    speedMax: 0,
    offRoadS: 0,
    driftRun: 0,
    driftGap: 0,
    offNow: false,
    way: 0,
    wayTotal: 0,
    hits: 0,
    distinct: [],
    rookieHits: 0,
    flags: 0,
    boostBase: -1,
    boostS: 0,
    towS: 0,
    swingDeg: 0,
    prevHeading: NaN,
    useGated: false,
    usedS: -1,
  };
}

export function resetObjState(s: ObjState): void {
  s.elapsed = 0;
  s.startKmh = -1;
  s.speedMax = 0;
  s.offRoadS = 0;
  s.driftRun = 0;
  s.driftGap = 0;
  s.offNow = false;
  s.way = 0;
  s.wayTotal = 0;
  s.hits = 0;
  s.distinct.length = 0;
  s.rookieHits = 0;
  s.flags = 0;
  s.boostBase = -1;
  s.boostS = 0;
  s.towS = 0;
  s.swingDeg = 0;
  s.prevHeading = NaN;
  s.useGated = false;
  s.usedS = -1;
}

/** A damage event on a parked dummy (`victim` = its car index): counts when the player's `item` did it. */
export function noteDummyHit(
  s: ObjState,
  rule: ObjectiveRule | undefined,
  player: number,
  victim: number,
  source: number,
  item: ItemId | undefined,
  lost: number,
  absorbed: number,
): void {
  const spec = rule?.spec;
  if (!spec || spec.type !== "hitDummy" || source !== player || item !== spec.item || lost + absorbed <= 0) return;
  s.hits++;
  if (!s.distinct.includes(victim)) s.distinct.push(victim);
}

export function noteRookieHit(s: ObjState, kind: RookieHitKind): void {
  s.rookieHits |= ROOKIE_BIT[kind];
}
export function noteDecoy(s: ObjState): void {
  s.flags |= FLAG_DECOY;
}
export function noteShieldHit(s: ObjState): void {
  s.flags |= FLAG_SHIELD;
}
/** A chain shot of the player tied two cars together. */
export function noteChainPair(s: ObjState): void {
  s.flags |= FLAG_PAIR;
}
/** A harpoon of the Rookie on the player broke: freed by a drift ("slip") or by outrunning the line ("tension") counts as breaking free, any other cause (the Rookie let go, the line ran out) does not. */
export function noteTetherBroken(s: ObjState, cause: string): void {
  if (cause === "slip" || cause === "tension") s.flags |= FLAG_BROKEN_SLIP;
}

export type ObjResult = "pending" | "done" | "failed" | "timeout";

/** The strip's measure of an objective (pure; the director copies it into the view). */
export interface ObjProgress {
  /** Current value toward the target (see `objectiveText` for the unit per type). */
  progress: number;
  target: number;
  /** 0..1 for a progress bar, -1 = no bar. */
  fraction: number;
  tone: "normal" | "good" | "warn";
  /** stayOnRoad: seconds of the off-road allowance left. */
  aux: number;
}

/** speedBelowAt's verdict and the strip's "good speed" use this one comparison. */
export function speedIsLow(speedKmh: number, limitKmh: number): boolean {
  return speedKmh < limitKmh;
}

/** The least slowdown `slowDown` asks for, km/h (a car that was crawling when the objective started). */
export const SLOW_DOWN_MIN_KMH = 10;

/** slowDown: the km/h to lose, a share of the speed at the start of the objective in steps of 5 (a readable number). */
export function slowDownTarget(startKmh: number, share: number): number {
  return Math.max(SLOW_DOWN_MIN_KMH, Math.round((startKmh * share) / 5) * 5);
}

/** slowDown: the km/h lost since the objective's highest speed (the verdict and the strip both read this). */
export function slowedBy(s: ObjState, speedKmh: number): number {
  return Math.max(0, s.speedMax - speedKmh);
}

function rookieHitLatched(s: ObjState, item: ItemId, oily: boolean): boolean {
  return (s.rookieHits & ROOKIE_BIT[item as RookieHitKind]) !== 0 || (item === "oil" && oily);
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * What the strip shows for an objective: the live measure, its target, the bar fraction and the tone. `speedKmh` is the
 * live speed; `rookieOily`: the Rookie's tyres are on a slick right now (an oil hit completes through it).
 */
export function objectiveProgress(spec: ObjectiveSpec, s: ObjState, speedKmh: number, rookieOily = false): ObjProgress {
  const count = (progress: number, target: number): ObjProgress => ({
    progress,
    target,
    fraction: clamp01(progress / target),
    tone: "normal",
    aux: 0,
  });
  const flag = (set: boolean): ObjProgress => count(set ? 1 : 0, 1);
  switch (spec.type) {
    case "speedAtLeast":
      return count(speedKmh, spec.kmh);
    case "stayOnRoad":
      return {
        progress: s.way,
        target: s.wayTotal,
        fraction: s.wayTotal > 0 ? clamp01(s.way / s.wayTotal) : -1,
        tone: s.offNow ? "warn" : "normal",
        aux: Math.max(0, spec.maxOffRoadS - s.offRoadS),
      };
    case "speedBelowAt": {
      const low = speedIsLow(speedKmh, spec.kmh);
      return {
        progress: speedKmh,
        target: spec.kmh,
        fraction: low ? 1 : clamp01(spec.kmh / Math.max(speedKmh, 1)),
        tone: low ? "good" : "normal",
        aux: 0,
      };
    }
    case "slowDown":
      return count(slowedBy(s, speedKmh), slowDownTarget(s.startKmh < 0 ? speedKmh : s.startKmh, spec.share));
    case "reach":
      return {
        progress: s.way,
        target: s.wayTotal,
        fraction: s.wayTotal > 0 ? clamp01(s.way / s.wayTotal) : -1,
        tone: "normal",
        aux: 0,
      };
    case "driftSeconds":
      return count(s.driftRun, spec.seconds);
    case "hitDummy":
      return count(spec.distinct ? s.distinct.length : s.hits, spec.count);
    case "rookieHit":
      return flag(rookieHitLatched(s, spec.item, rookieOily));
    case "missileDecoyed":
      return flag((s.flags & FLAG_DECOY) !== 0);
    case "shieldHit":
      return flag((s.flags & FLAG_SHIELD) !== 0);
    case "chainPair":
      return flag((s.flags & FLAG_PAIR) !== 0);
    case "harpoonTow":
      return count(Math.min(s.towS, TOW_SECONDS), TOW_SECONDS);
    case "tetherBroken":
      return flag((s.flags & FLAG_BROKEN_SLIP) !== 0);
    case "anchorSwing":
      return count(Math.min(s.swingDeg, spec.degrees), spec.degrees);
    case "lockBroken":
      return flag((s.flags & FLAG_LOCK) !== 0);
    case "boostSeconds":
      return count(s.boostS, spec.seconds);
    case "repaired":
      return {
        progress: 0,
        target: 1,
        fraction: s.wayTotal > 0 ? clamp01(s.way / s.wayTotal) : -1,
        tone: "normal",
        aux: 0,
      };
    case "finish":
      return { progress: 0, target: 1, fraction: -1, tone: "normal", aux: 0 };
  }
}

/**
 * One tick of an objective: updates `s` and returns the verdict. `atBy`: the car has reached the rule's `by` zone (a
 * deadline: an objective not done by then has failed; speedBelowAt and stayOnRoad are decided there). A timeout (the rule's
 * `timeoutS` since it started, or since the item's first use for a use-gated rule: no use, no timeout) is returned as
 * "timeout": the director treats it as a failed attempt.
 */
export function tickObjective(rule: ObjectiveRule, s: ObjState, p: ObjSample, dt: number, atBy: boolean): ObjResult {
  const spec = rule.spec;
  s.elapsed += dt;
  if (s.usedS >= 0) s.usedS += dt;
  if (s.startKmh < 0) s.startKmh = p.speedKmh;
  s.speedMax = Math.max(s.speedMax, p.speedKmh);
  if (p.offRoad) s.offRoadS += dt;
  s.offNow = p.offRoad;
  s.wayTotal = p.wayTotal;
  s.way = Math.max(s.way, Math.min(p.way, p.wayTotal));
  if (p.drifting) {
    s.driftRun += dt;
    s.driftGap = 0;
  } else {
    s.driftGap += dt;
    if (s.driftGap > DRIFT_GRACE_S) s.driftRun = 0;
  }
  if (s.boostBase < 0) s.boostBase = p.boostBurnedS;
  s.boostS = Math.max(0, p.boostBurnedS - s.boostBase);
  const missed = atBy && rule.by !== undefined;
  if (p.towing) s.towS += dt;
  if (p.lockLost) s.flags |= FLAG_LOCK;
  if (p.anchored) {
    if (!Number.isNaN(s.prevHeading)) s.swingDeg += (Math.abs(wrapAngle(p.heading - s.prevHeading)) * 180) / Math.PI;
    s.prevHeading = p.heading;
  } else s.prevHeading = NaN;

  let done = false;
  switch (spec.type) {
    case "speedAtLeast":
      done = s.speedMax >= spec.kmh;
      break;
    case "stayOnRoad":
      if (s.offRoadS > spec.maxOffRoadS) return "failed";
      return missed ? "done" : verdictTimeout(rule, s);
    case "speedBelowAt":
      if (missed) return speedIsLow(p.speedKmh, spec.kmh) ? "done" : "failed";
      return verdictTimeout(rule, s);
    case "slowDown":
      done = slowedBy(s, p.speedKmh) >= slowDownTarget(s.startKmh, spec.share);
      break;
    case "reach":
      // v31: reaching the deadline zone alive is the whole objective
      return missed ? "done" : verdictTimeout(rule, s);
    case "driftSeconds":
      done = s.driftRun >= spec.seconds;
      break;
    case "hitDummy":
      done = (spec.distinct ? s.distinct.length : s.hits) >= spec.count;
      break;
    case "rookieHit":
      done = rookieHitLatched(s, spec.item, p.rookieOily);
      break;
    case "missileDecoyed":
      done = (s.flags & FLAG_DECOY) !== 0;
      break;
    case "shieldHit":
      done = (s.flags & FLAG_SHIELD) !== 0;
      break;
    case "chainPair":
      done = (s.flags & FLAG_PAIR) !== 0;
      break;
    case "harpoonTow":
      done = s.towS >= TOW_SECONDS;
      break;
    case "tetherBroken":
      // a line that ended any other way (reeled in to a ram after ~1.5 s, ran out, let go) is NOT a failure: the Rookie
      // harpoons again (rookieRefire) until the player slides free or reaches the deadline zone
      done = (s.flags & FLAG_BROKEN_SLIP) !== 0;
      break;
    case "anchorSwing":
      done = s.swingDeg >= spec.degrees;
      break;
    case "lockBroken":
      done = (s.flags & FLAG_LOCK) !== 0;
      break;
    case "boostSeconds":
      done = s.boostS >= spec.seconds;
      break;
    case "repaired":
      done = (s.flags & FLAG_REPAIR) !== 0;
      break;
    case "finish":
      done = p.finished;
      break;
  }
  if (done) return "done";
  if (missed) return "failed";
  return verdictTimeout(rule, s);
}

export function noteRepair(s: ObjState): void {
  s.flags |= FLAG_REPAIR;
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

function verdictTimeout(rule: ObjectiveRule, s: ObjState): ObjResult {
  if (rule.timeoutS === undefined) return "pending";
  const t = s.useGated ? s.usedS : s.elapsed;
  return t >= rule.timeoutS ? "timeout" : "pending";
}

/** Counted failures a rule allows: the retry's `max`, else `maxAttempts`, else 1 (a failure passes at once). */
export function maxAttemptsOf(rule: ObjectiveRule): number {
  return rule.retry?.max ?? rule.maxAttempts ?? 1;
}

/** What a failed objective leads to: another attempt while the failure count is below the allowed attempts, otherwise the
 *  step passes anyway. `failures` counts this failure. */
export function failureOutcome(rule: ObjectiveRule, failures: number): "retry" | "passAnyway" {
  return failures < maxAttemptsOf(rule) ? "retry" : "passAnyway";
}
