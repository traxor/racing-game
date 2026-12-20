// Grand Prix screens' view model (docs/PLAN-v39-grand-prix.md WP3): pure, DOM-free, `unit: cup view model`.
// The cup picker's cards and the results points panel's rows, place changes and labels come from here.
import { TUNING } from "../../config/tuning";
import { cupTable, nextCupMap, podium } from "../../race/cup";
import type { CupDef, CupRow, CupRun } from "../../race/cup";
import { CUPS } from "../../race/cups";
import { getMap } from "../../maps";
import { CAR_CLASS_INFO, ordinal, trackLength } from "./menuLogic";
import type { CarClassId } from "../../vehicle/CarClass";
import { approxLapSeconds, formatApproxLap, mapCardFacts } from "./mapCard";
import type { MapHazard } from "./mapCard";

export interface CupRaceModel {
  mapId: string;
  name: string;
  laps: number;
  sizeLabel: string;
  /** "1:15" approximate lap. */
  lapText: string;
  hazards: MapHazard[];
}

export interface CupCardModel {
  id: string;
  name: string;
  races: CupRaceModel[];
  /** Whole minutes of clean-lap racing. */
  minutes: number;
  minutesText: string;
}

/** One cup's card: its races with size, laps, lap time and hazards, and the racing time. */
export function cupCard(def: CupDef): CupCardModel {
  const races: CupRaceModel[] = [];
  let seconds = 0;
  def.mapIds.forEach((id, i) => {
    const map = getMap(id);
    if (!map) return;
    const lengthM = trackLength(map.controlPoints);
    const facts = mapCardFacts(map, lengthM);
    const laps = def.laps?.[i] ?? map.defaultLaps;
    seconds += approxLapSeconds(lengthM) * laps;
    races.push({
      mapId: id,
      name: map.name,
      laps,
      sizeLabel: facts.sizeLabel,
      lapText: formatApproxLap(facts.lapSeconds),
      hazards: facts.hazards,
    });
  });
  const minutes = Math.max(1, Math.round(seconds / 60));
  return { id: def.id, name: def.name, races, minutes, minutesText: `about ${minutes} min` };
}

export function cupCards(): CupCardModel[] {
  return CUPS.map(cupCard);
}

/** "Next: Container Port (race 2 of 4)"; null once the cup is over. */
export function nextRaceLabel(run: CupRun, def?: CupDef): string | null {
  const id = nextCupMap(run, def);
  const map = id ? getMap(id) : undefined;
  const d = def ?? CUPS.find((c) => c.id === run.cupId);
  if (!map || !d) return null;
  return `Next: ${map.name} (race ${run.raceIndex + 1} of ${d.mapIds.length})`;
}

/** The saved run as the main menu's "Continue cup" line: "Rookie Cup · race 3 of 4". */
export function continueLabel(run: CupRun, def?: CupDef): string {
  const d = def ?? CUPS.find((c) => c.id === run.cupId);
  return `${d?.name ?? run.cupId} · race ${Math.min(run.raceIndex + 1, d?.mapIds.length ?? run.raceIndex + 1)} of ${d?.mapIds.length ?? "?"}${run.upgrades === false ? " · Stock" : ""}`;
}

export interface PanelRowModel {
  place: number;
  name: string;
  avatar?: string;
  isPlayer: boolean;
  /** Places gained since the table before this race (positive = up); 0 after race one. */
  change: number;
  /** "▲ 2", "▼ 1" or "" (no change). */
  changeText: string;
  /** What this race scored. */
  raceTotal: number;
  /** "12 + 1 KO + 1 DMG": the race score split; bonuses with a zero are left out. */
  parts: string;
  points: number;
}

export interface StandingsPanelModel {
  title: string;
  /** Race number just scored (1-based) and the cup's race count. */
  raceNo: number;
  raceCount: number;
  rows: PanelRowModel[];
  done: boolean;
  nextText: string | null;
}

export function changeText(change: number): string {
  return change > 0 ? `▲ ${change}` : change < 0 ? `▼ ${-change}` : "";
}

function partsText(row: CupRow): string {
  const l = row.last;
  if (!l) return "";
  const parts = [String(l.position)];
  if (l.ko > 0) parts.push(`${l.ko} KO`);
  if (l.damage > 0) parts.push(`${l.damage} DMG`);
  if (l.fastestLap > 0) parts.push(`${l.fastestLap} LAP`);
  return parts.join(" + ");
}

/**
 * The results points panel: the table after the race with each row's change against the table before it (`before` is the run
 * as the race started; after race one the order before is meaningless, so no arrows).
 */
export function standingsPanelModel(run: CupRun, before: CupRun, def?: CupDef): StandingsPanelModel | null {
  const d = def ?? CUPS.find((c) => c.id === run.cupId);
  if (!d || run.raceIndex <= 0) return null;
  const prevPlace = new Map(cupTable(before).map((r, i) => [r.name, i + 1] as const));
  const useArrows = before.raceIndex > 0;
  const rows = cupTable(run).map((r, i): PanelRowModel => {
    const place = i + 1;
    const change = useArrows ? (prevPlace.get(r.name) ?? place) - place : 0;
    return {
      place,
      name: r.name,
      ...(r.avatar ? { avatar: r.avatar } : {}),
      isPlayer: r.isPlayer,
      change,
      changeText: changeText(change),
      raceTotal: r.last?.total ?? 0,
      parts: partsText(r),
      points: r.points,
    };
  });
  const done = run.raceIndex >= d.mapIds.length;
  return {
    title: done ? `${d.name} final table` : `${d.name} · after race ${run.raceIndex} of ${d.mapIds.length}`,
    raceNo: run.raceIndex,
    raceCount: d.mapIds.length,
    rows,
    done,
    nextText: done ? null : nextRaceLabel(run, d),
  };
}

/** "Best 41 pts \u00b7 1st \u00b7 won 2 of 5" for a stored cup record; null when the cup was never finished. */
export function cupBestText(
  rec: { bestPoints: number; bestPlace: number; timesWon: number; played: number; bestClass?: CarClassId } | null,
  upgrades?: boolean,
): string | null {
  if (!rec || rec.played <= 0) return null;
  const car = rec.bestClass ? ` \u00b7 ${CAR_CLASS_INFO[rec.bestClass].name}` : "";
  const mode = upgrades === undefined ? "" : upgrades ? " \u00b7 Upgraded" : " \u00b7 Stock";
  return `Best ${rec.bestPoints} pts \u00b7 ${ordinal(rec.bestPlace)}${car} \u00b7 won ${rec.timesWon} of ${rec.played}${mode}`;
}

export interface CupResultsActions {
  /** A manual "Next race" button (never an automatic countdown in a cup). */
  next: boolean;
  /** Always false: the race is scored when it ends, a restart from the results would play it again for nothing. */
  restart: false;
  /** "Play again" (the same cup from the start) once the cup is over. */
  playAgain: boolean;
  leaveLabel: string;
  /** The cup is over: Back to Menu is the main button. */
  leavePrimary: boolean;
}

/** The results footer of a cup race: Next race while races are left, no Restart, Leave cup (the run is saved) or Back to Menu at the end. */
export function cupResultsActions(run: CupRun, def?: CupDef): CupResultsActions {
  const more = nextRaceLabel(run, def) !== null;
  return {
    next: more,
    restart: false,
    playAgain: !more,
    leaveLabel: more ? "Leave cup" : "Back to Menu",
    leavePrimary: !more,
  };
}

export interface PodiumSpot {
  place: number;
  name: string;
  avatar?: string;
  isPlayer: boolean;
  points: number;
}

export interface PodiumModel {
  /** The top three (fewer with a small field), best first. */
  spots: PodiumSpot[];
  /** "You finished 2nd with 31 points". */
  playerLine: string;
  /** "New cup record: 41 pts (was 35)", "Cup best: 41 pts" or null without a stored record. */
  recordLine: string | null;
}

/** The podium of a finished cup: the top three rows, the player's own line and the record line (`record` as stored after the cup). */
export function podiumModel(
  run: CupRun,
  record?: { isBest: boolean; bestPoints: number; previousBestPoints: number | null },
): PodiumModel {
  const table = cupTable(run);
  const me = table.findIndex((r) => r.isPlayer);
  const spots = podium(run).map((r, i): PodiumSpot => ({
    place: i + 1,
    name: r.name,
    ...(r.avatar ? { avatar: r.avatar } : {}),
    isPlayer: r.isPlayer,
    points: r.points,
  }));
  const mine = table[me];
  const playerLine = mine ? `You finished ${ordinal(me + 1)} with ${mine.points} points` : "";
  let recordLine: string | null = null;
  if (record) {
    recordLine = record.isBest
      ? record.previousBestPoints === null
        ? `First cup record: ${record.bestPoints} pts`
        : `New cup record: ${record.bestPoints} pts (was ${record.previousBestPoints})`
      : `Cup best: ${record.bestPoints} pts`;
  }
  return { spots, playerLine, recordLine };
}

/** The first-time hint of the cup picker: how a cup scores, from the tuning numbers (so it follows them). */
export function cupHintLines(): string[] {
  const t = TUNING.cup;
  const pts = t.positionPoints;
  return [
    `Every race scores by place: ${pts.slice(0, 4).join(", ")} points for 1st to 4th, down to ${pts[pts.length - 1] ?? 0} for ${ordinal(pts.length)}.`,
    `Bonus points: +${t.koBonus} for each knock-out (up to ${t.koCap} a race), +${t.damageBonus} for the most damage dealt, +${t.fastestLapBonus} for the fastest lap.`,
    "Your car is locked for the whole cup and the same bots race every map. The cup is saved after each race, so you can leave and Continue later.",
  ];
}
