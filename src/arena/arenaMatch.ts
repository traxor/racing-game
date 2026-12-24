// One arena match as the session sees it (docs/PLAN-v40-battle-arena.md): the rules plus the pure views built from them
// (HUD numbers, result rows, spawn choice). DOM-free; RaceSession owns one when the race runs an arena mode.
import { TUNING } from "../config/tuning";
import type { ArenaSpec } from "../maps/types";
import { ArenaRules } from "./arenaRules";
import type { ArenaEnding } from "./arenaRules";
import type { ArenaMode, ArenaOptions } from "./arenaSetup";
import { pickSpawn } from "./spawnPick";
import type { Point } from "./spawnPick";
import { arenaDraw, arenaOrder, arenaPlace, arenaRanks } from "./standings";
import { outsideBy, zoneAt } from "./zone";
import type { ZoneState } from "./zone";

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
  /** Last car standing: the safe zone and how far outside it the viewed car is (metres, <= 0 inside). */
  zone?: ZoneState & { outsideM: number };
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
  ending: ArenaEnding;
  /** `ending` "draw": the names of the racers that share place 1, in row order. */
  drawn?: string[];
}

export class ArenaMatch {
  readonly rules: ArenaRules;

  constructor(
    mode: ArenaMode,
    readonly options: ArenaOptions,
    readonly spec: ArenaSpec,
    racerCount: number,
    private readonly tickDt?: number,
  ) {
    this.rules = new ArenaRules(mode, options, racerCount, tickDt);
  }

  private readonly lastReset: number[] = [];

  /** Restart: a fresh score, and no reset cooldown left over (the match clock starts again at 0). */
  restart(): void {
    this.rules.reset();
    this.lastReset.length = 0;
  }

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

  /** The safe zone `tS` seconds into the match (Last car standing only; a KO race has none), centred on the arena. */
  zone(tS: number): ZoneState | null {
    if (this.rules.mode !== "lastStanding" || this.spec.noZone) return null;
    const b = this.spec.bounds;
    return zoneAt(tS, (b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2);
  }

  hud(racer: number, tick: number, health: (i: number) => number, pos?: Point | null): ArenaHud {
    const r = this.rules.racers[racer];
    const ranks = arenaRanks(this.rules.mode, this.rules.racers, health);
    const z = this.zone(tick * (this.tickDt ?? TUNING.sim.fixedDt));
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
      ...(z ? { zone: { ...z, outsideM: pos ? outsideBy(z, pos.x, pos.z) : 0 } } : {}),
    };
  }

  /** 1-based place of every racer (index = racer): the order, with the racers of a draw sharing place 1. */
  ranks(health: (i: number) => number): number[] {
    return arenaRanks(this.rules.mode, this.rules.racers, health);
  }

  /** 1-based place of `racer` now, level racers sharing one (see `arenaPlace`). */
  place(racer: number, health: (i: number) => number): number {
    return arenaPlace(this.rules.mode, this.rules.racers, health, racer);
  }

  /** Racer indices best first (the order of `RaceResult.standings`). */
  order(health: (i: number) => number): number[] {
    return arenaOrder(this.rules.mode, this.rules.racers, health);
  }

  result(
    order: readonly number[],
    dmgOf: (racer: number) => number,
    nameOf: (racer: number) => string,
    tickDt: number,
  ): ArenaResult {
    const drawn = arenaDraw(this.rules.mode, this.rules.racers);
    return {
      mode: this.rules.mode,
      ending: this.rules.ending(),
      ...(drawn.length ? { drawn: order.filter((i) => drawn.includes(i)).map(nameOf) } : {}),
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
