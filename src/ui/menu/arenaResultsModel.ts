// The results table of a battle arena match (v40 WP4): the lap-time columns of a race give way to KO / Deaths / Survived / DMG.
// Pure: `ArenaResult` rows (best first, the same order as `RaceResult.standings`) in, text cells out.
import type { ArenaResult } from "../../arena/arenaMatch";
import { PLAYER_NAME } from "../../race/drivers";
import { clockText } from "../hud/arenaBoard";

export interface ArenaResultColumn {
  key: "ko" | "deaths" | "survived" | "dmg";
  label: string;
}

/** The column set of a mode: Last car standing shows the lives left or the time of the exit; a KO race has no survival column. */
export function arenaResultColumns(mode: ArenaResult["mode"]): ArenaResultColumn[] {
  const cols: ArenaResultColumn[] = [
    { key: "ko", label: "KO" },
    { key: "deaths", label: "Deaths" },
  ];
  if (mode === "lastStanding") cols.push({ key: "survived", label: "Survived" });
  cols.push({ key: "dmg", label: "DMG" });
  return cols;
}

/** One row's cells in `arenaResultColumns` order. */
export function arenaResultCells(result: ArenaResult, index: number): string[] {
  const r = result.rows[index];
  if (!r) return [];
  return arenaResultColumns(result.mode).map((c) => {
    switch (c.key) {
      case "ko":
        return String(r.kos);
      case "deaths":
        return String(r.deaths);
      case "survived":
        return r.outAtS === null ? (r.lives > 0 ? "Alive" : "-") : clockText(r.outAtS);
      default:
        return String(r.dmg);
    }
  });
}

/** "A and B", "A, B and C". */
function nameList(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The headline under the title: who won and how it ended. `winnerName`: the first row's driver. */
export function arenaHeadline(result: ArenaResult, winnerName: string | null): string {
  if (!winnerName) return "No winner";
  const you = winnerName === PLAYER_NAME; // "You win", "Vex wins"
  switch (result.ending) {
    case "early":
      return `Match ended early: ${winnerName} ${you ? "were" : "was"} ahead`;
    case "draw":
      return `Draw: ${nameList(result.drawn ?? [])} went out together`;
    case "wiped":
      return `${winnerName} ran out of lives`;
    default:
      if (result.mode === "koRace") return `${winnerName} ${you ? "win" : "wins"} on KOs`;
      return result.ending === "cap"
        ? `${winnerName} ${you ? "win" : "wins"} on lives at the time cap`
        : `${winnerName} ${you ? "are" : "is"} the last car standing`;
  }
}
