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
}

export type RookieHitKind = "oil" | "spikes" | "mine" | "barrier";
const ROOKIE_BIT: Record<RookieHitKind, number> = { oil: 1, spikes: 2, mine: 4, barrier: 8 };
const FLAG_DECOY = 1;
const FLAG_SHIELD = 2;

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
    case "boostSeconds":
      return { progress: s.boostS, target: spec.seconds };
    case "repaired":
    case "finish":
      return { progress: 0, target: 1 };
  }
}

/**
 * One tick of an objective: updates `s` and returns the verdict. `atBy`: the car has reached the rule's `by` zone (a
 * deadline: an objective not done by then has failed; speedBelowAt and stayOnRoad are decided there). A timeout (the rule's
 * `timeoutS` since it started) is not a failure: the step passes anyway.
 */
export function tickObjective(rule: ObjectiveRule, s: ObjState, p: ObjSample, dt: number, atBy: boolean): ObjResult {
  const spec = rule.spec;
  s.elapsed += dt;
  s.speedMax = Math.max(s.speedMax, p.speedKmh);
  if (p.offRoad) s.offRoadS += dt;
  if (p.drifting) {
    s.driftRun += dt;
    s.driftBest = Math.max(s.driftBest, s.driftRun);
  } else s.driftRun = 0;
  if (s.boostBase < 0) s.boostBase = p.boostBurnedS;
  s.boostS = Math.max(0, p.boostBurnedS - s.boostBase);
  const missed = atBy && rule.by !== undefined;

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

const FLAG_REPAIR = 4;
export function noteRepair(s: ObjState): void {
  s.flags |= FLAG_REPAIR;
}

function verdictTimeout(rule: ObjectiveRule, s: ObjState): ObjResult {
  return rule.timeoutS !== undefined && s.elapsed >= rule.timeoutS ? "timeout" : "pending";
}

/** What a failed objective leads to: a retry while the failure count is below the rule's `max` (and it has a retry rule),
 *  otherwise the step passes anyway. `failures` counts this failure. */
export function failureOutcome(rule: ObjectiveRule, failures: number): "retry" | "passAnyway" {
  const r = rule.retry;
  return r && failures < r.max ? "retry" : "passAnyway";
}
