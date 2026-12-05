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
    const r = v as Partial<MapRecord> | null;
    if (r && isTime(r.bestTotal) && isTime(r.bestLap))
      records[k] = {
        bestTotal: r.bestTotal,
        bestLap: r.bestLap,
        ...(isCarClassId(r.bestClass) ? { bestClass: r.bestClass } : {}),
      };
  }
  return { version: VERSION, records };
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
    try {
      store.setItem(RECORDS_STORAGE_KEY, JSON.stringify(file));
    } catch (e) {
      console.warn("[Records] could not save", e);
    }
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
