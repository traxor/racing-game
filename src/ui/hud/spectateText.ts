// The spectate banner's title line (pure). A race: "SPECTATING NAME · P3 · LAP 2/3". A battle arena has no laps or gates, so the
// line carries what the arena block carries for the watched car: its arena place, lives (Last car standing) and KOs.
import type { ArenaHud } from "../../arena/arenaMatch";
import { arenaBoardText } from "./arenaBoard";

export interface SpectateTitleInput {
  name: string;
  position: number;
  lap: number;
  totalLaps: number;
  /** The watched car's arena state; absent / null in a race. */
  arena?: ArenaHud | null;
}

export function spectateTitle(b: SpectateTitleInput): string {
  const name = b.name.toUpperCase();
  const a = b.arena;
  if (!a) return `SPECTATING  ${name}  ·  P${b.position}  ·  LAP ${b.lap}/${b.totalLaps}`;
  const t = arenaBoardText(a);
  const place = a.rank > 0 ? `${a.rank}${t.rankSuffix.toUpperCase()}` : "-";
  // KO race: the board's top line is already "KO n"; Last car standing: "LIVES ●●○" (or OUT), then the KOs
  const parts = a.mode === "lastStanding" ? [t.top, `KO ${a.kos}`] : [t.top];
  return `SPECTATING  ${name}  ·  ${place}  ·  ${parts.join("  ·  ")}`;
}
