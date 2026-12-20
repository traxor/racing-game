// The Tab scoreboard's rows (pure, DOM-free, unit-tested; docs/PLAN-v15 section 6). The row type holds only what the
// board shows: position, name, paint, lap, best lap, damage dealt, KOs and the ping. There is deliberately no hit-point or
// damage-taken field anywhere, so the "nothing that gives HP away" rule holds by construction.
import { TUNING } from "../../config/tuning";
import { avatarForName, isAvatarId } from "../../race/avatars";
import { formatTime } from "../menu/menuLogic";

/** What the ping cell shows: 4..1 bars by latency, or a grey label. */
export type PingTier = 1 | 2 | 3 | 4 | "bot" | "left" | "unknown";

export interface PingTiers {
  /** ms: below this 4 bars. */
  good: number;
  /** ms: below this 3 bars. */
  ok: number;
  /** ms: below this 2 bars, else 1. */
  poor: number;
}

/**
 * The tier of a latency code as the server sends it (`lat`): ms >= 0 -> 4 bars below `good` (60 ms), 3 below `ok` (120),
 * 2 below `poor` (200), else 1; -1 a bot; -2 a player who left; anything else (-3) no fresh measurement.
 */
export function pingTier(code: number, tiers: PingTiers = TUNING.hud.scoreboard.pingTiers): PingTier {
  if (!Number.isFinite(code)) return "unknown";
  if (code === -1) return "bot";
  if (code === -2) return "left";
  if (code < 0) return "unknown";
  if (code < tiers.good) return 4;
  if (code < tiers.ok) return 3;
  if (code < tiers.poor) return 2;
  return 1;
}

/** The cell text of a ping code: "38 ms", "BOT", "LEFT" or "?". */
export function pingLabel(code: number, tier: PingTier = pingTier(code)): string {
  if (tier === "bot") return "BOT";
  if (tier === "left") return "LEFT";
  if (tier === "unknown") return "?";
  return `${Math.round(code)} ms`;
}

/** Filled bars of a tier (0 for the grey labels). */
export function pingBars(tier: PingTier): 0 | 1 | 2 | 3 | 4 {
  return typeof tier === "number" ? tier : 0;
}

export interface ScoreboardPing {
  tier: PingTier;
  label: string;
  bars: 0 | 1 | 2 | 3 | 4;
}

export interface ScoreboardRow {
  /** Stable per racer (the DOM node is reused by it). */
  key: string;
  /** Racer index. */
  racer: number;
  pos: number;
  name: string;
  /** Avatar id (race/avatars.ts). */
  avatar: string;
  /** CSS colour of the car's paint (the swatch / ring). */
  color: string;
  /** "2/3" while racing, the flag and the final time once finished. */
  lap: string;
  finished: boolean;
  /** "1:02.418" or an em dash. */
  best: string;
  /** Damage dealt to other racers (rounded HP) and cars wrecked. */
  dealt: number;
  ko: number;
  /** The row of the local player. */
  you: boolean;
  /** The row of the car being viewed, when that is not the local player's (spectating). */
  view: boolean;
  /** The car is a wreck right now (the row dims; the wreck is on the track anyway). */
  wrecked: boolean;
  /** Null offline and in the sandbox: the ping column is hidden. */
  ping: ScoreboardPing | null;
  /** v40 battle arena: the board's mode (the Lap / Best lap cells then read Lives / Deaths); absent in a race. */
  arenaMode?: "lastStanding" | "koRace";
}

/** The standing fields the board reads (a subset of app/AppState `Standing`). */
export interface ScoreboardStanding {
  name: string;
  /** Avatar id; absent: the avatar of the name. */
  avatar?: string;
  position: number;
  finished: boolean;
  totalTime: number | null;
  bestLap: number | null;
  lapsCompleted: number;
}

export interface ScoreboardInput {
  /** Rows in any order; they are sorted by position. */
  standings: readonly ScoreboardStanding[];
  /** The racer index of each standings entry. */
  order: readonly number[];
  totalLaps: number;
  damage(racer: number): { dealt: number; wrecks: number };
  /** The latency code per racer (see pingTier); null when the race is not online (the ping column is hidden). */
  latency: ((racer: number) => number) | null;
  /** The local player's racer index (-1: none) and the car being viewed. */
  youRacer: number;
  viewRacer: number;
  /** CSS paint colour per racer index. */
  colors: readonly string[];
  wrecked?(racer: number): boolean;
  /** v40 battle arena: the mode and each racer's lives, deaths and arena rank; the rows then show Lives / Deaths and sort by the rank. */
  arena?: {
    mode: "lastStanding" | "koRace";
    maxLives: number;
    of(racer: number): { lives: number; deaths: number; rank: number; out: boolean };
  };
}

/** The lives cell: "●●○" (Last car standing; OUT with none left), the death count in a KO race. */
export function arenaLivesText(
  mode: "lastStanding" | "koRace",
  maxLives: number,
  a: { lives: number; deaths: number; out: boolean },
): string {
  if (mode === "koRace") return String(a.deaths);
  if (a.out || a.lives <= 0) return "OUT";
  const n = Math.min(a.lives, Math.max(maxLives, a.lives));
  return "●".repeat(n) + "○".repeat(Math.max(0, maxLives - n));
}

const DASH = "—";
const FLAG = "⚑";

/** The lap cell: "2/3" (never above the lap count), or the flag with the final time. */
export function lapText(finished: boolean, totalTime: number | null, lapsCompleted: number, totalLaps: number): string {
  if (finished && totalTime !== null) return `${FLAG} ${formatTime(totalTime)}`;
  return `${Math.min(totalLaps, Math.max(0, lapsCompleted) + 1)}/${totalLaps}`;
}

/** The board's rows, sorted by race position. */
export function buildScoreboardRows(input: ScoreboardInput): ScoreboardRow[] {
  const rows: ScoreboardRow[] = input.standings.map((s, i) => {
    const racer = input.order[i] ?? i;
    const d = input.damage(racer);
    const a = input.arena?.of(racer);
    let ping: ScoreboardPing | null = null;
    if (input.latency) {
      const code = input.latency(racer);
      const tier = pingTier(code);
      ping = { tier, label: pingLabel(code, tier), bars: pingBars(tier) };
    }
    return {
      key: String(racer),
      racer,
      pos: a && a.rank > 0 ? a.rank : s.position,
      name: s.name,
      avatar: isAvatarId(s.avatar) ? s.avatar : avatarForName(s.name),
      color: input.colors[racer] ?? "#cccccc",
      lap: a
        ? arenaLivesText(input.arena!.mode, input.arena!.maxLives, a)
        : lapText(s.finished, s.totalTime, s.lapsCompleted, input.totalLaps),
      finished: s.finished,
      best: a ? String(a.deaths) : s.bestLap === null ? DASH : formatTime(s.bestLap),
      ...(input.arena ? { arenaMode: input.arena.mode } : {}),
      dealt: Math.round(d.dealt),
      ko: d.wrecks,
      you: racer === input.youRacer,
      view: racer === input.viewRacer && racer !== input.youRacer,
      wrecked: input.wrecked?.(racer) ?? false,
      ping,
    };
  });
  rows.sort((a, b) => a.pos - b.pos || a.racer - b.racer);
  return rows;
}
