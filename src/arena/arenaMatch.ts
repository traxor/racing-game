// One arena match as the session sees it (docs/PLAN-v40-battle-arena.md): the rules plus the pure views built from them
// (HUD numbers, result rows, spawn choice). DOM-free; RaceSession owns one when the race runs an arena mode.
import { TUNING } from "../config/tuning";
import type { ArenaSpec } from "../maps/types";
import { ArenaRules } from "./arenaRules";
import type { ArenaMode, ArenaOptions } from "./arenaSetup";
import { pickSpawn } from "./spawnPick";
import type { Point } from "./spawnPick";
import { arenaOrder, arenaRanks } from "./standings";

/** `HudState.arena`: data only (the arena HUD block is WP4). */
export interface ArenaHud {
  mode: ArenaMode;
  /** The viewed racer's lives left (Last car standing; 0 in a KO race) and the start lives. */
  lives: number;
  maxLives: number;
  kos: number;
  deaths: number;
  /** 1-based arena rank of the viewed racer. */
  rank: number;
  aliveCount: number;
  racerCount: number;
  /** KO race: seconds left. Last car standing: seconds to the cap. */
  clockS: number;
  /** The viewed racer is out of lives (spectating). */
  out: boolean;
}

/** One row of `RaceResult.arena`, best first. */
export interface ArenaResultRow {
  racer: number;
  kos: number;
  deaths: number;
  lives: number;
  /** Seconds into the match the racer ran out of lives, or null (still alive at the end, or a KO race). */
  outAtS: number | null;
  /** Damage dealt (rounded HP). */
  dmg: number;
}

export interface ArenaResult {
  mode: ArenaMode;
  rows: ArenaResultRow[];
  /** The cap decided a Last car standing match. */
  byCap: boolean;
}

export class ArenaMatch {
  readonly rules: ArenaRules;

  constructor(
    mode: ArenaMode,
    readonly options: ArenaOptions,
    readonly spec: ArenaSpec,
    racerCount: number,
    tickDt?: number,
  ) {
    this.rules = new ArenaRules(mode, options, racerCount, tickDt);
  }

  private readonly lastReset: number[] = [];

  /**
   * R (reset to a spawn) in an arena: false for a racer that is out and within `TUNING.arena.resetCooldownS` of the last
   * accepted reset; else records it and returns true. A reset costs no life, so the cooldown is what keeps it from a free escape.
   */
  takeReset(racer: number, tick: number, tickDt: number): boolean {
    if (this.rules.isOut(racer)) return false;
    const last = this.lastReset[racer];
    if (last !== undefined && (tick - last) * tickDt < TUNING.arena.resetCooldownS) return false;
    this.lastReset[racer] = tick;
    return true;
  }

  get mode(): ArenaMode {
    return this.rules.mode;
  }

  /** The spawn for racer `racer` at `tick`: the free one farthest from the other racers that have a life. */
  spawnFor(
    racer: number,
    tick: number,
    positions: readonly (Point | null)[],
  ): { x: number; z: number; heading: number } {
    const enemies: Point[] = [];
    const occupied: Point[] = [];
    positions.forEach((p, i) => {
      if (!p || i === racer) return;
      occupied.push(p);
      if (this.rules.hasLife(i)) enemies.push(p);
    });
    const i = pickSpawn(this.spec.spawns, enemies, occupied, tick, racer);
    return this.spec.spawns[Math.max(0, i)]!;
  }

  hud(racer: number, tick: number, health: (i: number) => number): ArenaHud {
    const r = this.rules.racers[racer];
    const ranks = arenaRanks(this.rules.mode, this.rules.racers, health);
    return {
      mode: this.rules.mode,
      lives: r?.lives ?? 0,
      maxLives: this.rules.mode === "lastStanding" ? this.options.lives : 0,
      kos: r?.kos ?? 0,
      deaths: r?.deaths ?? 0,
      rank: ranks[racer] ?? 0,
      aliveCount: this.rules.aliveCount(),
      racerCount: this.rules.racers.length,
      clockS: this.rules.leftS(tick),
      out: !!r?.out,
    };
  }

  /** Racer indices best first (the order of `RaceResult.standings`). */
  order(health: (i: number) => number): number[] {
    return arenaOrder(this.rules.mode, this.rules.racers, health);
  }

  result(order: readonly number[], dmgOf: (racer: number) => number, tickDt: number): ArenaResult {
    return {
      mode: this.rules.mode,
      byCap: this.rules.decidedByCap(),
      rows: order.map((racer) => {
        const r = this.rules.racers[racer]!;
        return {
          racer,
          kos: r.kos,
          deaths: r.deaths,
          lives: r.lives,
          outAtS: r.out ? r.outTick * tickDt : null,
          dmg: Math.round(dmgOf(racer)),
        };
      }),
    };
  }
}
