// Progress (v37 WP6b, docs/PLAN-v37-wp6-upgrades.md): the player's wallet and the parts bought per class. Its own versioned
// store next to Records (UserSettings is graphics / input). DOM-free: the storage is passed in (browser: localStorage, sim:
// `memoryStore`). Corrupt or hostile data is sanitized per field. `App.awardCash` is the only way other features pay.
import { TUNING } from "../config/tuning";
import { isCarClassId } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import { MAX_TUNE_STAGE, STOCK_TUNE, TUNE_PARTS, isStockTune, sanitizeTune } from "../vehicle/carTune";
import type { CarTune, TunePart } from "../vehicle/carTune";
import type { CashReceipt, EarningLine } from "../race/earnings";
import type { KeyValueStore } from "./Records";

export const PROGRESS_STORAGE_KEY = "racing-game.progress";
const VERSION = 1;

export interface Progress {
  version: typeof VERSION;
  /** The wallet: whole cash >= 0. */
  cash: number;
  /** Stages bought per class (a class without an entry is stock). */
  tunes: Partial<Record<CarClassId, CarTune>>;
  /** Everything ever paid, and the races that paid. */
  lifetime: number;
  races: number;
  /** The last `TUNING.cash.keepReceipts` receipts, oldest first: a key paid twice returns its first receipt. */
  receipts: CashReceipt[];
}

const MAX_CASH = 1e9;
const isCash = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= MAX_CASH;
const whole = (v: unknown): number => (isCash(v) ? Math.floor(v) : 0);

export const emptyProgress = (): Progress => ({
  version: VERSION,
  cash: 0,
  tunes: {},
  lifetime: 0,
  races: 0,
  receipts: [],
});

function cleanLine(x: unknown): EarningLine | null {
  if (typeof x !== "object" || x === null) return null;
  const l = x as Partial<EarningLine>;
  if (typeof l.id !== "string" || typeof l.label !== "string" || !isCash(l.amount)) return null;
  const amount = Math.floor(l.amount);
  return amount > 0 ? { id: l.id.slice(0, 24), label: l.label.slice(0, 40), amount } : null;
}

function cleanReceipt(x: unknown): CashReceipt | null {
  if (typeof x !== "object" || x === null) return null;
  const r = x as Partial<CashReceipt>;
  if (typeof r.key !== "string" || r.key.length === 0 || r.key.length > 120 || !Array.isArray(r.lines)) return null;
  const lines = r.lines.map(cleanLine).filter((l): l is EarningLine => l !== null);
  return { key: r.key, lines, total: lines.reduce((a, l) => a + l.amount, 0), balance: whole(r.balance) };
}

export function readProgress(store: KeyValueStore): Progress {
  try {
    return parseProgress(JSON.parse(store.getItem(PROGRESS_STORAGE_KEY) || "null"));
  } catch {
    return emptyProgress();
  }
}

/** Progress from outside: every field is checked on its own. */
export function parseProgress(data: unknown): Progress {
  if (typeof data !== "object" || data === null) return emptyProgress();
  const d = data as Partial<Record<keyof Progress, unknown>>;
  if (d.version !== VERSION) return emptyProgress();
  const tunes: Partial<Record<CarClassId, CarTune>> = {};
  if (typeof d.tunes === "object" && d.tunes !== null)
    for (const [k, v] of Object.entries(d.tunes)) {
      if (!isCarClassId(k)) continue;
      const t = sanitizeTune(v);
      if (!isStockTune(t)) tunes[k] = t;
    }
  const receipts = (Array.isArray(d.receipts) ? d.receipts : [])
    .map(cleanReceipt)
    .filter((r): r is CashReceipt => r !== null)
    .slice(-TUNING.cash.keepReceipts);
  return { version: VERSION, cash: whole(d.cash), tunes, lifetime: whole(d.lifetime), races: whole(d.races), receipts };
}

export function writeProgress(store: KeyValueStore, p: Progress): void {
  try {
    store.setItem(PROGRESS_STORAGE_KEY, JSON.stringify(p));
  } catch (e) {
    console.warn("[Progress] could not save", e);
  }
}

/** The tune bought for `cls` (stock when none). */
export const tuneOf = (p: Progress, cls: CarClassId): CarTune => p.tunes[cls] ?? STOCK_TUNE;

/** Total stages bought on a class, 0..12. */
export const stageTotal = (p: Progress, cls: CarClassId): number =>
  TUNE_PARTS.reduce((a, part) => a + tuneOf(p, cls)[part], 0);

/**
 * Pays `lines` once per `key`: the same key again returns the first receipt and pays nothing. Lines that are not whole
 * numbers >= 0 are dropped, one call pays at most `TUNING.cash.maxPerAward` (later lines are cut). `refused` (tutorial,
 * sandbox) pays nothing and records nothing. Counts a race for `races` when it paid anything.
 */
export function awardCash(
  store: KeyValueStore,
  key: string,
  lines: readonly EarningLine[],
  refused?: CashReceipt["refused"],
): CashReceipt {
  const p = readProgress(store);
  if (refused) return { key, lines: [], total: 0, balance: p.cash, refused };
  const had = p.receipts.find((r) => r.key === key);
  if (had) return { ...had, lines: had.lines.map((l) => ({ ...l })) };
  let room = TUNING.cash.maxPerAward;
  const paid: EarningLine[] = [];
  for (const raw of lines) {
    const l = cleanLine(raw);
    if (!l || room <= 0) continue;
    const amount = Math.min(l.amount, room);
    room -= amount;
    paid.push({ ...l, amount });
  }
  const total = paid.reduce((a, l) => a + l.amount, 0);
  p.cash = Math.min(MAX_CASH, p.cash + total);
  p.lifetime = Math.min(MAX_CASH, p.lifetime + total);
  if (total > 0) p.races += 1;
  const receipt: CashReceipt = { key, lines: paid, total, balance: p.cash };
  p.receipts = [...p.receipts, receipt].slice(-TUNING.cash.keepReceipts);
  writeProgress(store, p);
  return { ...receipt, lines: paid.map((l) => ({ ...l })) };
}

export type BuyResult =
  | { ok: true; stage: number; cost: number; balance: number }
  | { ok: false; reason: "maxed" | "cash"; cost: number; missing: number; balance: number };

/** The cost of the next stage of a part (null when maxed). */
export function nextStageCost(p: Progress, cls: CarClassId, part: TunePart): number | null {
  const stage = tuneOf(p, cls)[part];
  return stage >= MAX_TUNE_STAGE ? null : TUNING.cash.stageCost[stage]!;
}

/** Buys the next stage of `part` on `cls`: instant and saved, or refused (maxed, not enough cash: `missing` says how much). */
export function buyStage(store: KeyValueStore, cls: CarClassId, part: TunePart): BuyResult {
  const p = readProgress(store);
  const cost = nextStageCost(p, cls, part);
  if (cost === null) return { ok: false, reason: "maxed", cost: 0, missing: 0, balance: p.cash };
  if (p.cash < cost) return { ok: false, reason: "cash", cost, missing: cost - p.cash, balance: p.cash };
  const tune = { ...tuneOf(p, cls), [part]: tuneOf(p, cls)[part] + 1 };
  p.tunes[cls] = sanitizeTune(tune);
  p.cash -= cost;
  writeProgress(store, p);
  return { ok: true, stage: tune[part]!, cost, balance: p.cash };
}
