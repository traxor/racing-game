// What one bot knows of the oil, spikes, mines and barriers lying on the road. A bot does not see everything the moment it
// exists: a hazard becomes known once it has been inside the bot's see range (difficulty scaled) for the reaction time plus
// an extra delay (easy bots notice late), and some are missed outright until the bot is almost on top of them (a seeded
// hash of bot and hazard id, so no RNG and the same outcome every run; easy bots miss more). A bot knows its own drops
// always. Known hazards enter the Tactics as virtual cars (ai/Tactics), which is how they end up in the avoid offset.
// Pure and DOM-free; allocates only when a new hazard shows up.
import { TUNING } from "../config/tuning";
import type { BotSkill } from "./types";

const lerp2 = (pair: readonly number[], t: number): number => pair[0]! + (pair[1]! - pair[0]!) * t;

/** Deterministic number in [0, 1) from two small integers. */
export function hash01(a: number, b: number): number {
  let h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul((b | 0) + 0x7f4a7c15, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

export class HazardAwareness {
  /** Hazard id -> the tick it first came inside the see range. */
  private readonly first = new Map<number, number>();

  constructor(readonly selfIndex: number) {}

  reset(): void {
    this.first.clear();
  }

  /**
   * Does the bot know the hazard `id` (dropped by `owner`) lying `ahead` m in front of it (negative = behind), at tick
   * `tick`? `delayTicks` = the bot's reaction time in ticks.
   */
  knows(
    id: number,
    owner: number,
    ahead: number,
    tick: number,
    skill: BotSkill,
    delayTicks: number,
    dt: number,
    conspicuous = false,
  ): boolean {
    const H = TUNING.ai.hazards;
    if (owner === this.selfIndex) return ahead > -H.passedM;
    if (ahead < -H.passedM) {
      this.first.delete(id);
      return false;
    }
    const aggr = skill.aggression;
    const see = lerp2(H.seeRangeM, aggr);
    if (ahead > see) return false;
    let t0 = this.first.get(id);
    if (t0 === undefined) {
      t0 = tick;
      this.first.set(id, t0);
    }
    // a missed hazard is only noticed when it is nearly under the car
    // (a conspicuous hazard, an open hole in the ice with its spray, is never missed: only seen late by an easy bot)
    if (!conspicuous && hash01(id, this.selfIndex) < lerp2(H.missChance, aggr)) return ahead <= H.closeNoticeM;
    return tick - t0 >= delayTicks + Math.round(lerp2(H.extraDelayS, aggr) / dt);
  }

  /** Forgets the hazards that are gone (`alive(id)` false). Call now and then; cheap. */
  prune(alive: (id: number) => boolean): void {
    if (this.first.size === 0) return;
    for (const id of this.first.keys()) if (!alive(id)) this.first.delete(id);
  }

  /** `prune` for the world's live hazard ids `ids[0..count)` (no closure per call). */
  pruneToLive(ids: ArrayLike<number>, count: number): void {
    if (this.first.size === 0) return;
    for (const id of this.first.keys()) {
      let live = false;
      for (let k = 0; k < count; k++)
        if (ids[k] === id) {
          live = true;
          break;
        }
      if (!live) this.first.delete(id);
    }
  }
}
