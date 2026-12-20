// The arena bot's decision (v40 WP3): which of Roam / Hunt / Fetch / Flee it is in, and what it aims at. Pure: the brain fills an
// `ArenaSense` every `decideS` seconds and keeps the answer between decisions. Hysteresis: a state is kept while its own (looser)
// condition holds, so a bot does not flip between two boxes or two targets every half second.
import { TUNING } from "../../config/tuning";

export type ArenaState = "roam" | "hunt" | "fetch" | "flee";

/** One other car as the bot sees it. */
export interface ArenaEnemy {
  /** Racer index. */
  i: number;
  x: number;
  z: number;
  /** Straight distance from the bot (m). */
  dist: number;
  /** Health share 0..1. */
  hp: number;
  /** Spawn protection: not a target. */
  protect: boolean;
}

/** One pickup (item box or repair kit) as the bot sees it. */
export interface ArenaSpot {
  /** Index in `track.pickupSpots` / `track.repairKitSpots`. */
  i: number;
  /** Path cost from the bot (m); Infinity = unreachable. */
  cost: number;
}

export interface ArenaSense {
  /** Own health share 0..1. */
  hp: number;
  /** A mount is free (or the item can be swapped): a box is worth a trip. */
  wantsBox: boolean;
  /** The bot holds something it can shoot with. */
  armed: boolean;
  /** Live enemies (not wrecked, not out, not self). */
  enemies: readonly ArenaEnemy[];
  /** Boxes that are there now. */
  boxes: readonly ArenaSpot[];
  /** Repair kits that are there now. */
  kits: readonly ArenaSpot[];
}

export interface ArenaChoice {
  state: ArenaState;
  /** hunt: the enemy's racer index; fetch: `box:<i>` / `kit:<i>` spot index; flee: the kit index or -1 (run from the enemy). -1 = none. */
  target: number;
  /** fetch / flee: the target is a repair kit. */
  kit: boolean;
}

export const NO_CHOICE: ArenaChoice = Object.freeze({ state: "roam", target: -1, kit: false });

/** Per-difficulty arena numbers (TUNING.ai.arena.difficulty). */
export interface ArenaSkill {
  cruise: number;
  greed: number;
  lead: number;
  ram: number;
}

/** The nearest threat inside `range`, or null. */
export function nearestThreat(s: ArenaSense, range: number): ArenaEnemy | null {
  let best: ArenaEnemy | null = null;
  for (const e of s.enemies) if (e.dist <= range && (best === null || e.dist < best.dist)) best = e;
  return best;
}

function bestSpot(spots: readonly ArenaSpot[], maxCost: number): ArenaSpot | null {
  let best: ArenaSpot | null = null;
  for (const s of spots) if (s.cost <= maxCost && (best === null || s.cost < best.cost)) best = s;
  return best;
}

/** The enemy worth hunting: nearest, weighted toward the hurt; protected cars never. `keep` (the current target) gets the looser range. */
export function pickTarget(s: ArenaSense, keep: number, range: number): ArenaEnemy | null {
  const A = TUNING.ai.arena;
  let best: ArenaEnemy | null = null;
  let bestScore = Infinity;
  for (const e of s.enemies) {
    if (e.protect) continue;
    const reach = e.i === keep ? range * A.huntKeep : range;
    if (e.dist > reach) continue;
    // a hurt car is worth a longer chase; the current target counts a little closer (no flipping between two)
    const score = e.dist * (1 - A.hurtWeight * (1 - e.hp)) * (e.i === keep ? 0.8 : 1);
    if (score < bestScore) {
      bestScore = score;
      best = e;
    }
  }
  return best;
}

/** One decision. `prev` is the last choice (hysteresis). */
export function decide(prev: ArenaChoice, s: ArenaSense, skill: ArenaSkill): ArenaChoice {
  const A = TUNING.ai.arena;
  // Flee: low health with an enemy near (kept until the health is back a little above the threshold, or nobody is near)
  const fleeing = prev.state === "flee";
  const fleeHp = A.fleeHp + (fleeing ? A.fleeKeep : 0);
  if (s.hp < fleeHp && nearestThreat(s, A.fleeRangeM * (fleeing ? 1.3 : 1)) !== null) {
    const kit = bestSpot(s.kits, A.fetchMaxM);
    return { state: "flee", target: kit ? kit.i : -1, kit: kit !== null };
  }
  // a hurt bot fetches a repair kit (kept while it is worth it)
  const fetchingKit = prev.state === "fetch" && prev.kit;
  if (s.hp < A.kitHp + (fetchingKit ? 0.08 : 0)) {
    const kit = bestSpot(s.kits, A.fetchMaxM * (fetchingKit ? 1.3 : 1));
    if (kit) return { state: "fetch", target: kit.i, kit: true };
  }
  const near = s.armed
    ? pickTarget(s, prev.state === "hunt" ? prev.target : -1, Math.min(A.huntRangeM, A.huntNearM))
    : null;
  if (near) return { state: "hunt", target: near.i, kit: false };
  if (s.wantsBox) {
    const keepBox = prev.state === "fetch" && !prev.kit ? prev.target : -1;
    const reach = A.fetchMaxM * skill.greed;
    let best: ArenaSpot | null = null;
    for (const b of s.boxes) {
      const r = b.i === keepBox ? reach * 1.3 : reach;
      if (b.cost > r) continue;
      const c = b.cost * (b.i === keepBox ? 0.7 : 1);
      if (best === null || c < best.cost * (best.i === keepBox ? 0.7 : 1)) best = b;
    }
    if (best) return { state: "fetch", target: best.i, kit: false };
  }
  const far = pickTarget(s, prev.state === "hunt" ? prev.target : -1, A.huntRangeM);
  // an unarmed bot chases only when it is willing to ram (hard / expert)
  if (far && (s.armed || skill.ram > 0)) return { state: "hunt", target: far.i, kit: false };
  return { state: "roam", target: -1, kit: false };
}
