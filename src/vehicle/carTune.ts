// Car upgrades (v37 WP6, docs/PLAN-v37-wp6-upgrades.md): four parts per class, three stages above stock. Pure (no Babylon, no DOM).
// A tune is player progress; it changes the resolved spec (`resolveCarSpec(id, assist, tune)`), never anything else. The numbers
// are in TUNING.tune. A racer has a tune (upgrades on) or the expert assist, never both (`CarClass.ts` `effectiveMods`).
import { TUNING } from "../config/tuning";

export const TUNE_PARTS = ["tyres", "engine", "nitro", "suspension"] as const;
export type TunePart = (typeof TUNE_PARTS)[number];
export type TuneStage = 0 | 1 | 2 | 3;
export const MAX_TUNE_STAGE: TuneStage = 3;
export type CarTune = Readonly<Record<TunePart, TuneStage>>;
/** On the wire: the stages in `TUNE_PARTS` order, clamped 0..3 on the way in. */
export type CarTuneWire = [number, number, number, number];

export const STOCK_TUNE: CarTune = Object.freeze({ tyres: 0, engine: 0, nitro: 0, suspension: 0 });

/** Everything a tune scales or adds on the spec (1 / 0 = unchanged). */
export interface TuneMul {
  /** x maxSpeedKmh and boostMaxSpeedKmh. */
  readonly topSpeed: number;
  /** x engineForce. */
  readonly engine: number;
  /** x frontMu / rearMu / frontGrip / rearGrip, wet and ice gripFactor. */
  readonly grip: number;
  /** x boostForce. */
  readonly boostForce: number;
  /** x boost fuel (pickup, cap, HUD bar). */
  readonly boostFuel: number;
  /** x springStiffness. */
  readonly spring: number;
  /** x springDamping. */
  readonly damping: number;
  /** x offRoad.gripFactor. */
  readonly offRoadGrip: number;
  /** + air.landingGraceDv. */
  readonly landingGrace: number;
}

const clampStage = (n: unknown): TuneStage => {
  const v = typeof n === "number" && Number.isFinite(n) ? Math.round(n) : 0;
  return (v < 0 ? 0 : v > MAX_TUNE_STAGE ? MAX_TUNE_STAGE : v) as TuneStage;
};

export const isStockTune = (t: CarTune | null | undefined): boolean => !t || TUNE_PARTS.every((p) => t[p] === 0);

/** "0123": the stages in part order, the key of every tune-keyed cache. */
export const tuneKey = (t: CarTune): string => TUNE_PARTS.map((p) => t[p]).join("");

/** Any input to a tune: a bad part, a stage out of range or a non-object gives stock for that part. All stock = `STOCK_TUNE` itself. */
export function sanitizeTune(x: unknown): CarTune {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return STOCK_TUNE;
  const o = x as Record<string, unknown>;
  const t = {} as Record<TunePart, TuneStage>;
  for (const p of TUNE_PARTS) t[p] = clampStage(o[p]);
  return isStockTune(t) ? STOCK_TUNE : Object.freeze(t);
}

export const tuneToWire = (t: CarTune): CarTuneWire => TUNE_PARTS.map((p) => t[p]) as CarTuneWire;

/** A wire tune (anything else, a wrong length included, is stock): each entry clamped and rounded. */
export function tuneFromWire(w: unknown): CarTune {
  if (!Array.isArray(w) || w.length !== TUNE_PARTS.length) return STOCK_TUNE;
  return sanitizeTune(Object.fromEntries(TUNE_PARTS.map((p, i) => [p, w[i]])));
}

export const tuneTotal = (t: CarTune): number => TUNE_PARTS.reduce((a, p) => a + t[p], 0);

export function tuneMultipliers(t: CarTune): TuneMul {
  const T = TUNING.tune;
  return {
    topSpeed: T.engine.topSpeed[t.engine]!,
    engine: T.engine.force[t.engine]!,
    grip: T.tyres.grip[t.tyres]!,
    boostForce: T.nitro.force[t.nitro]!,
    boostFuel: T.nitro.fuel[t.nitro]!,
    spring: T.suspension.spring[t.suspension]!,
    damping: T.suspension.spring[t.suspension]!,
    offRoadGrip: T.suspension.offRoadGrip[t.suspension]!,
    landingGrace: T.suspension.landingGrace[t.suspension]!,
  };
}
