// The battle arena's score block (v40 WP4, docs/PLAN-v40-battle-arena.md "HUD"): what the top-right block says in an arena mode in place
// of the lap and the position. Pure: `ArenaHud` in, words out. Last car standing: "LIVES ●●○" and "5 ALIVE" (the last two: "FINAL TWO"); KO
// race: "KO 7" and the clock, which turns urgent in the last ten seconds. The rank is the big number in both.
import type { ArenaHud } from "../../arena/arenaMatch";

function ordinal(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return "th";
  return ["th", "st", "nd", "rd"][n % 10 > 3 ? 0 : n % 10]!;
}

export interface ArenaBoardText {
  /** First line (the lap line's place). */
  top: string;
  /** The big rank number, its ordinal suffix and "/ n". */
  rank: string;
  rankSuffix: string;
  of: string;
  /** Under the rank: alive count / clock. */
  line: string;
  /** The line pulses (the last ten seconds of a KO race, the final two). */
  urgent: boolean;
}

/** m:ss (rounded up: "0:01" until the clock is 0). */
export function clockText(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function arenaBoardText(a: ArenaHud): ArenaBoardText {
  const rank = a.rank > 0 ? String(a.rank) : "-";
  const rankSuffix = a.rank > 0 ? ordinal(a.rank) : "";
  const of = `/ ${a.racerCount}`;
  if (a.mode === "lastStanding") {
    const lives = Math.max(0, Math.min(a.lives, a.maxLives));
    const top = a.out ? "OUT" : `LIVES ${"●".repeat(lives)}${"○".repeat(Math.max(0, a.maxLives - lives))}`;
    const finalTwo = a.aliveCount === 2 && !a.out;
    return {
      top,
      rank,
      rankSuffix,
      of,
      line: finalTwo ? "FINAL TWO" : `${a.aliveCount} ALIVE`,
      urgent: finalTwo,
    };
  }
  return {
    top: `KO ${a.kos}`,
    rank,
    rankSuffix,
    of,
    line: `${clockText(a.clockS)} LEFT`,
    urgent: a.clockS > 0 && a.clockS <= 10,
  };
}
