// DamageLedger: who hurt whom, per racer (docs/PLAN-v15-nametags-damage-numbers.md section 5). Pure, DOM-free and
// deterministic. The session feeds it every CarHealth damage event (one source of truth), so the stats cannot drift
// from the real health losses. Racers come first in the session's `cars`, so a racer index is a car index; anything
// at or above `racerCount` (the parked dummies) is ignored.
import type { ItemId } from "../types";
import type { DamageEvent } from "../vehicle/Damage";

export interface RacerDamageStats {
  /** HP other racers lost to your weapons (after shields and armour). */
  dealt: number;
  /** Of your hits, what their shields absorbed. */
  blocked: number;
  /** Credited hit events (a Gatling burst counts each round). */
  hits: number;
  /** KOs: your hit was the one that wrecked the car. */
  wrecks: number;
  /** HP you lost, from any cause (crashes, water, other cars, your own mine). */
  taken: number;
  /** Part of `taken` caused by your own weapons. */
  selfDamage: number;
  /** Times you were wrecked, any cause (drowning included). */
  wrecked: number;
  /** `dealt` per item. */
  byWeapon: Partial<Record<ItemId, number>>;
}

const blank = (): RacerDamageStats => ({
  dealt: 0,
  blocked: 0,
  hits: 0,
  wrecks: 0,
  taken: 0,
  selfDamage: 0,
  wrecked: 0,
  byWeapon: {},
});

export class DamageLedger {
  private readonly rows: RacerDamageStats[];

  /**
   * `isFinished(racer)`: the racer has crossed the finish line. Counting stops there for the attacker (dealt) and the
   * target (taken): a finished racer is out of the fight, and bots still driving must not inflate the board.
   */
  constructor(
    readonly racerCount: number,
    private readonly isFinished: (racer: number) => boolean = () => false,
  ) {
    this.rows = Array.from({ length: racerCount }, blank);
  }

  /** Records one health loss of racer `target` (a CarHealth damage event). Floats are kept; round for display only. */
  record(target: number, ev: Readonly<DamageEvent>): void {
    if (target < 0 || target >= this.racerCount) return;
    if (ev.immune) return; // spawn protection (v28): nothing lost, no hit dealt, no KO
    if (!this.isFinished(target)) {
      const t = this.rows[target]!;
      t.taken += ev.lost;
      if (ev.source === target) t.selfDamage += ev.lost;
    }
    const s = ev.source;
    if (s < 0 || s === target || s >= this.racerCount || this.isFinished(s)) return;
    const a = this.rows[s]!;
    a.dealt += ev.lost;
    a.blocked += ev.absorbed;
    a.hits++;
    if (ev.item !== undefined) a.byWeapon[ev.item] = (a.byWeapon[ev.item] ?? 0) + ev.lost;
    if (ev.wrecked) a.wrecks++;
  }

  /** Racer `target` was wrecked (every wreck, including the ones that come with no damage event: drowning). */
  noteWreck(target: number): void {
    if (target < 0 || target >= this.racerCount || this.isFinished(target)) return;
    this.rows[target]!.wrecked++;
  }

  /** The stats of `racer` (all zero for an index that is not a racer). Live object: copy it to keep it. */
  stats(racer: number): Readonly<RacerDamageStats> {
    return this.rows[racer] ?? EMPTY;
  }

  /** Offline restart: everything back to zero. */
  reset(): void {
    for (let i = 0; i < this.rows.length; i++) this.rows[i] = blank();
  }
}

const EMPTY: Readonly<RacerDamageStats> = Object.freeze(blank());

/** A copy of `s` with the numbers rounded to whole points (results, snapshots). */
export function roundedStats(s: Readonly<RacerDamageStats>): RacerDamageStats {
  const byWeapon: Partial<Record<ItemId, number>> = {};
  for (const k of Object.keys(s.byWeapon) as ItemId[]) byWeapon[k] = Math.round(s.byWeapon[k]!);
  return {
    dealt: Math.round(s.dealt),
    blocked: Math.round(s.blocked),
    hits: s.hits,
    wrecks: s.wrecks,
    taken: Math.round(s.taken),
    selfDamage: Math.round(s.selfDamage),
    wrecked: s.wrecked,
    byWeapon,
  };
}
