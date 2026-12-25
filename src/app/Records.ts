// Records: personal bests per map + lap count (localStorage, versioned). DOM-free: the storage is
// passed in (browser: localStorage, sim: an in-memory map), like Settings.
import { DEFAULT_CAR_CLASS, isCarClassId } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import type { RaceResult, RecordInfo } from "./AppState";

export const RECORDS_STORAGE_KEY = "racing-game.records";
const VERSION = 1;

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface MapRecord {
  bestTotal: number;
  bestLap: number;
  /** Class that set `bestTotal` (absent in records stored before classes existed). */
  bestClass?: CarClassId;
}

interface RecordsFile {
  version: typeof VERSION;
  records: Record<string, MapRecord>;
}

export const recordKey = (mapId: string, laps: number): string => `${mapId}:${laps}`;

const isTime = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

function read(store: KeyValueStore): RecordsFile {
  const empty: RecordsFile = { version: VERSION, records: {} };
  let data: unknown;
  try {
    const raw = store.getItem(RECORDS_STORAGE_KEY);
    if (!raw) return empty;
    data = JSON.parse(raw);
  } catch {
    return empty;
  }
  if (typeof data !== "object" || data === null) return empty;
  const d = data as { version?: unknown; records?: unknown };
  if (d.version !== VERSION || typeof d.records !== "object" || d.records === null) return empty;
  const records: Record<string, MapRecord> = {};
  for (const [k, v] of Object.entries(d.records as Record<string, unknown>)) {
    const r = cleanMapRecord(v);
    if (r) records[k] = r;
  }
  return { version: VERSION, records };
}

/** A record from outside, or null when a time makes no sense. */
export function cleanMapRecord(v: unknown): MapRecord | null {
  const r = v as Partial<MapRecord> | null;
  if (!r || !isTime(r.bestTotal) || !isTime(r.bestLap)) return null;
  return {
    bestTotal: r.bestTotal,
    bestLap: r.bestLap,
    ...(isCarClassId(r.bestClass) ? { bestClass: r.bestClass } : {}),
  };
}

export const readRecords = (store: KeyValueStore): Record<string, MapRecord> => read(store).records;

export function writeRecords(store: KeyValueStore, records: Record<string, MapRecord>): void {
  try {
    store.setItem(RECORDS_STORAGE_KEY, JSON.stringify({ version: VERSION, records }));
  } catch (e) {
    console.warn("[Records] could not save", e);
  }
}

export function getRecord(store: KeyValueStore, mapId: string, laps: number): MapRecord | null {
  return read(store).records[recordKey(mapId, laps)] ?? null;
}

/** Compares a finished race with the stored record, stores any improvement, returns what changed. */
export function submitResult(store: KeyValueStore, result: RaceResult): RecordInfo {
  const file = read(store);
  const key = recordKey(result.mapId, result.laps);
  const prev = file.records[key] ?? null;
  const isNewRecord = isTime(result.totalTime) && (!prev || result.totalTime < prev.bestTotal);
  const isNewBestLap = isTime(result.bestLap) && (!prev || result.bestLap < prev.bestLap);
  if ((isNewRecord && isNewBestLap) || ((isNewRecord || isNewBestLap) && prev)) {
    file.records[key] = {
      bestTotal: isNewRecord ? result.totalTime : prev!.bestTotal,
      bestLap: isNewBestLap ? result.bestLap : prev!.bestLap,
      ...(isNewRecord
        ? { bestClass: result.carClass ?? DEFAULT_CAR_CLASS }
        : prev?.bestClass
          ? { bestClass: prev.bestClass }
          : {}),
    };
    writeRecords(store, file.records);
  }
  return {
    previousBest: prev?.bestTotal ?? null,
    previousBestLap: prev?.bestLap ?? null,
    previousBestClass: prev?.bestClass ?? null,
    isNewRecord,
    isNewBestLap,
  };
}

/** In-memory store (sim, tests, or when localStorage is unavailable). */
export function memoryStore(): KeyValueStore {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}

// ---- Grand Prix records (docs/PLAN-v39-grand-prix.md): their own key, per (cup id, difficulty)
export const CUP_RECORDS_STORAGE_KEY = "racing-game.cups";
const CUP_RECORDS_VERSION = 1;

export interface CupRecord {
  bestPoints: number;
  /** Best final place (1 = won the cup). */
  bestPlace: number;
  /** Times the player won this cup. */
  timesWon: number;
  /** Cups finished. */
  played: number;
  /** Class of the run that set `bestPoints`. */
  bestClass?: CarClassId;
}

/** Stock cups keep their own records; the plain key is the upgraded cup (a record stored before the choice existed counts as upgraded). */
export const cupRecordKey = (cupId: string, difficulty: string, upgrades = true): string =>
  upgrades ? `${cupId}:${difficulty}` : `${cupId}:${difficulty}:stock`;

const nat = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** A cup record from outside, or null when a number makes no sense. */
export function cleanCupRecord(v: unknown): CupRecord | null {
  const r = v as Partial<CupRecord> | null;
  if (!r || !nat(r.bestPoints) || !nat(r.bestPlace) || r.bestPlace === 0 || !nat(r.timesWon) || !nat(r.played))
    return null;
  return {
    bestPoints: r.bestPoints,
    bestPlace: r.bestPlace,
    timesWon: r.timesWon,
    played: r.played,
    ...(isCarClassId(r.bestClass) ? { bestClass: r.bestClass } : {}),
  };
}

export function readCups(store: KeyValueStore): Record<string, CupRecord> {
  try {
    const raw = store.getItem(CUP_RECORDS_STORAGE_KEY);
    if (!raw) return {};
    const d = JSON.parse(raw) as { version?: unknown; records?: unknown };
    if (!d || d.version !== CUP_RECORDS_VERSION || typeof d.records !== "object" || d.records === null) return {};
    const out: Record<string, CupRecord> = {};
    for (const [k, v] of Object.entries(d.records as Record<string, unknown>)) {
      const r = cleanCupRecord(v);
      if (r) out[k] = r;
    }
    return out;
  } catch {
    return {};
  }
}

export function getCupRecord(
  store: KeyValueStore,
  cupId: string,
  difficulty: string,
  upgrades = true,
): CupRecord | null {
  return readCups(store)[cupRecordKey(cupId, difficulty, upgrades)] ?? null;
}

/** Stores a finished cup (the player's final points and place). `isBest`: more points than the stored best (or the first run). */
export function submitCup(
  store: KeyValueStore,
  run: { cupId: string; difficulty: string; carClass: CarClassId; upgrades?: boolean },
  points: number,
  place: number,
): { isBest: boolean; previousBestPoints: number | null; record: CupRecord } {
  const all = readCups(store);
  const key = cupRecordKey(run.cupId, run.difficulty, run.upgrades !== false);
  const prev = all[key] ?? null;
  const isBest = !prev || points > prev.bestPoints;
  const record: CupRecord = {
    bestPoints: isBest ? points : prev!.bestPoints,
    bestPlace: prev ? Math.min(prev.bestPlace, place) : place,
    timesWon: (prev?.timesWon ?? 0) + (place === 1 ? 1 : 0),
    played: (prev?.played ?? 0) + 1,
    ...((isBest ? run.carClass : prev?.bestClass) ? { bestClass: isBest ? run.carClass : prev!.bestClass } : {}),
  };
  writeCups(store, { ...all, [key]: record });
  return { isBest, previousBestPoints: prev?.bestPoints ?? null, record };
}

export function writeCups(store: KeyValueStore, records: Record<string, CupRecord>): void {
  try {
    store.setItem(CUP_RECORDS_STORAGE_KEY, JSON.stringify({ version: CUP_RECORDS_VERSION, records }));
  } catch (e) {
    console.warn("[Records] could not save cup record", e);
  }
}
