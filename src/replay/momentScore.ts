// Highlight scoring (v38): how good a wreck is as a replay. Pure. The weights are TUNING.replay.score.
import { TUNING } from "../config/tuning";

export interface MomentInput {
  /** Race time of the wreck, s. */
  t: number;
  victim: number;
  /** -1 = nobody. */
  killer: number;
  /** KillCause string. */
  cause: string;
  /** HP the wrecking hit cost. */
  hp: number;
  victimWasLeader: boolean;
  /** The local player is the victim or the killer. */
  localInvolved: boolean;
}

const SELF_CAUSES = new Set(["crash", "wreck"]);

/** Score of a wreck given the earlier wrecks (for multi-kills). 0 = not worth a clip (a crash nobody caused). */
export function scoreMoment(m: MomentInput, earlier: readonly MomentInput[]): number {
  const S = TUNING.replay.score;
  if (m.killer < 0 && SELF_CAUSES.has(m.cause)) return 0;
  let s = Math.max(1, m.hp) * S.wreck;
  if (m.cause === "skyhammer") s *= S.skyhammer;
  if (m.killer >= 0) {
    let extra = 0;
    for (const e of earlier) if (e.killer === m.killer && m.t - e.t >= 0 && m.t - e.t <= S.multiKillWindowS) extra++;
    s *= 1 + S.multiKill * extra;
  }
  if (m.victimWasLeader) s *= S.leader;
  if (m.localInvolved) s *= S.local;
  return s;
}

/** A short title for the reel: "SKYHAMMER", "DOUBLE KILL", "BEST HIT 45 HP", ... */
export function momentTitle(m: MomentInput, earlier: readonly MomentInput[]): string {
  const S = TUNING.replay.score;
  let extra = 0;
  if (m.killer >= 0)
    for (const e of earlier) if (e.killer === m.killer && m.t - e.t >= 0 && m.t - e.t <= S.multiKillWindowS) extra++;
  if (extra >= 2) return "TRIPLE KILL";
  if (extra === 1) return "DOUBLE KILL";
  if (m.cause === "skyhammer") return "SKYHAMMER";
  if (m.victimWasLeader) return "LEADER DOWN";
  return `BEST HIT ${Math.round(m.hp)} HP`;
}

export interface ScoredClip {
  score: number;
  /** Race time of the moment. */
  t: number;
}

/**
 * Keeps the best `keep` entries with at least `minGapS` between any two: a new entry replaces a neighbour inside the gap only
 * if it scores higher, else it is dropped; when full it replaces the lowest if better. Returns what was dropped (a new
 * entry, an evicted one) or null when the new entry was kept without dropping anything.
 */
export function keepTop<T extends ScoredClip>(
  list: T[],
  item: T,
  keep = TUNING.replay.score.keep,
  minGapS = TUNING.replay.score.minGapS,
): T | null {
  if (item.score <= 0) return item;
  const near = list.filter((e) => Math.abs(e.t - item.t) < minGapS);
  if (near.some((e) => e.score >= item.score)) return item;
  let dropped: T | null = null;
  for (const e of near) {
    list.splice(list.indexOf(e), 1);
    dropped = e;
  }
  if (list.length >= keep) {
    let lo = 0;
    for (let i = 1; i < list.length; i++) if (list[i]!.score < list[lo]!.score) lo = i;
    if (list[lo]!.score >= item.score) return item;
    dropped = list.splice(lo, 1)[0]!;
  }
  list.push(item);
  list.sort((a, b) => b.score - a.score);
  return dropped;
}
