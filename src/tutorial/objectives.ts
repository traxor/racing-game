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
}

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
  speedMax: number;
  offRoadS: number;
  driftRun: number;
  driftBest: number;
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
    speedMax: 0,
    offRoadS: 0,
    driftRun: 0,
    driftBest: 0,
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
  s.speedMax = 0;
  s.offRoadS = 0;
  s.driftRun = 0;
  s.driftBest = 0;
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

/** Progress toward the target for the strip (for "fail if exceeded" objectives: the allowance used so far). */
export function objectiveProgress(
  spec: ObjectiveSpec,
  s: ObjState,
  speedKmh: number,
): { progress: number; target: number } {
  switch (spec.type) {
    case "speedAtLeast":
      return { progress: Math.max(s.speedMax, speedKmh), target: spec.kmh };
    case "stayOnRoad":
      return { progress: s.offRoadS, target: spec.maxOffRoadS };
    case "speedBelowAt":
      return { progress: speedKmh, target: spec.kmh };
    case "driftSeconds":
      return { progress: s.driftBest, target: spec.seconds };
    case "hitDummy":
      return { progress: spec.distinct ? s.distinct.length : s.hits, target: spec.count };
    case "rookieHit":
      return { progress: (s.rookieHits & ROOKIE_BIT[spec.item as RookieHitKind]) !== 0 ? 1 : 0, target: 1 };
    case "missileDecoyed":
      return { progress: (s.flags & FLAG_DECOY) !== 0 ? 1 : 0, target: 1 };
    case "shieldHit":
      return { progress: (s.flags & FLAG_SHIELD) !== 0 ? 1 : 0, target: 1 };
    case "chainPair":
      return { progress: (s.flags & FLAG_PAIR) !== 0 ? 1 : 0, target: 1 };
    case "harpoonTow":
      return { progress: Math.min(s.towS, TOW_SECONDS), target: TOW_SECONDS };
    case "tetherBroken":
      return { progress: (s.flags & FLAG_BROKEN_SLIP) !== 0 ? 1 : 0, target: 1 };
    case "anchorSwing":
      return { progress: Math.min(s.swingDeg, spec.degrees), target: spec.degrees };
    case "lockBroken":
      return { progress: (s.flags & FLAG_LOCK) !== 0 ? 1 : 0, target: 1 };
    case "boostSeconds":
      return { progress: s.boostS, target: spec.seconds };
    case "repaired":
    case "reach":
    case "finish":
      return { progress: 0, target: 1 };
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
  s.speedMax = Math.max(s.speedMax, p.speedKmh);
  if (p.offRoad) s.offRoadS += dt;
  if (p.drifting) {
    s.driftRun += dt;
    s.driftBest = Math.max(s.driftBest, s.driftRun);
  } else s.driftRun = 0;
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
      if (missed) return p.speedKmh < spec.kmh ? "done" : "failed";
      return verdictTimeout(rule, s);
    case "reach":
      // v31: reaching the deadline zone alive is the whole objective
      return missed ? "done" : verdictTimeout(rule, s);
    case "driftSeconds":
      done = s.driftBest >= spec.seconds;
      break;
    case "hitDummy":
      done = (spec.distinct ? s.distinct.length : s.hits) >= spec.count;
      break;
    case "rookieHit":
      done = (s.rookieHits & ROOKIE_BIT[spec.item as RookieHitKind]) !== 0 || (spec.item === "oil" && p.rookieOily);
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
