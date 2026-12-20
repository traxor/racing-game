// Car classes: per-car resolved specs. Pure (no Babylon, no DOM). The base values are TUNING.car; each class in
// TUNING.carClasses overrides some of them (plus its own damage numbers). Gameplay code reads `car.spec`, never TUNING.car.
import { TUNING } from "../config/tuning";
import type { CarPerk, Tuning } from "../config/tuning";
export type { CarPerk } from "../config/tuning";
import type { GearboxSpec } from "./gearbox";
import { isStockTune, sanitizeTune, tuneKey, tuneMultipliers } from "./carTune";
import type { CarTune } from "./carTune";

// v37 (docs/PLAN-v37-cars-and-customization.md): hauler (pickup), torque (muscle car), interceptor (sedan), courier
// (panel van). New ids go at the end: menus and the bot deck keep the order.
export const CAR_CLASSES = [
  "striker",
  "bulwark",
  "wasp",
  "lance",
  "hauler",
  "torque",
  "interceptor",
  "courier",
] as const;
export type CarClassId = (typeof CAR_CLASSES)[number];
export const DEFAULT_CAR_CLASS: CarClassId = "striker";

export function isCarClassId(x: unknown): x is CarClassId {
  return typeof x === "string" && (CAR_CLASSES as readonly string[]).includes(x);
}

export interface CarDamageSpec {
  /** Hit point pool. */
  readonly maxHealth: number;
  /** Multiplies all incoming HP loss (1 = neutral, lower = tougher). */
  readonly armor: number;
  /** Multiplies part-damage gains (1 = neutral, lower = parts resist better). */
  readonly partResist: number;
}

/**
 * A per-racer performance bonus (multipliers on the class spec). Only expert AI bots carry one (`TUNING.ai.difficulty`
 * `.assist`, a deliberate handicap for the human); humans and every other bot run the plain class.
 */
export interface CarAssist {
  /** x maxSpeedKmh and boostMaxSpeedKmh. */
  readonly topSpeed: number;
  /** x engineForce. */
  readonly engine: number;
  /** x frontMu / rearMu / frontGrip / rearGrip (the tyres' lateral grip). */
  readonly grip: number;
}

export const IDENTITY_ASSIST: CarAssist = Object.freeze({ topSpeed: 1, engine: 1, grip: 1 });

export const isIdentityAssist = (a: CarAssist | null | undefined): boolean =>
  !a || (a.topSpeed === 1 && a.engine === 1 && a.grip === 1);

export type CarSpec = Readonly<Tuning["car"]> & {
  readonly classId: CarClassId;
  readonly damage: CarDamageSpec;
  /** The class's one perk (TUNING.carClasses.<id>.perk; empty = none). Gameplay reads it from here. */
  readonly perk: CarPerk;
  /** Set on an assisted spec only. */
  readonly assist?: CarAssist;
  /** Set on a tuned spec only (v37 WP6: vehicle/carTune.ts). Never together with `assist`. */
  readonly tune?: CarTune;
};

export type DeepPartial<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Deep merge: plain objects merge recursively; arrays and primitives in `over` replace. Returns a new object, inputs untouched. */
export function mergeDeep<T extends object>(base: T, over: DeepPartial<T> | Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  const b = base as Record<string, unknown>;
  for (const k of Object.keys(b))
    out[k] = isPlain(b[k]) ? mergeDeep(b[k], {}) : Array.isArray(b[k]) ? [...(b[k] as unknown[])] : b[k];
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) continue;
    const cur = out[k];
    out[k] = isPlain(v) ? mergeDeep(isPlain(cur) ? cur : {}, v) : Array.isArray(v) ? [...(v as unknown[])] : v;
  }
  return out as T;
}

/**
 * Keys of `over` that do not exist in `base` or change a value's kind (number vs object vs array ...), as dot paths.
 * TUNING.carClasses is loosely typed (tuning.ts cannot name its own `car` type), so the unit suite runs this on every
 * class: a misspelt override would otherwise be silently ignored.
 */
export function overrideProblems(base: unknown, over: unknown, path = ""): string[] {
  if (!isPlain(base) || !isPlain(over)) return [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(over)) {
    const p = path ? `${path}.${k}` : k;
    if (!(k in base)) out.push(`${p}: unknown key`);
    else {
      const b = base[k];
      // gearbox.ratios: a class has as many gears as it likes
      const kind = (x: unknown): string =>
        Array.isArray(x) ? (p === "gearbox.ratios" ? "array" : `array${x.length}`) : x === null ? "null" : typeof x;
      if (kind(b) !== kind(v)) out.push(`${p}: ${kind(v)} instead of ${kind(b)}`);
      else out.push(...overrideProblems(b, v, p));
    }
  }
  return out;
}

function deepFreeze<T>(o: T): T {
  if (typeof o === "object" && o !== null && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

const cache = new Map<CarClassId, CarSpec>();
const assistCache = new Map<string, CarSpec>();
const tuneCache = new Map<string, CarSpec>();

/** The assist and tune a racer really gets: they never stack, a (non-stock) tune replaces the assist. */
export function effectiveMods(
  assist?: CarAssist | null,
  tune?: CarTune | null,
): { assist?: CarAssist; tune?: CarTune } {
  // a tune that never went through sanitizeTune (partial, a stage out of range, junk) is clamped here: no NaN specs, no junk cache keys
  const clean = tune ? sanitizeTune(tune) : null;
  if (clean && !isStockTune(clean)) return { tune: clean };
  return assist && !isIdentityAssist(assist) ? { assist } : {};
}

/**
 * The resolved, frozen spec of a class (one cached instance per id). With a non-identity `assist` the scaled spec of
 * that (class, assist): top speed and boost cap x topSpeed, engine force x engine, tyre mu and grip x grip, and the
 * cosmetic final drive / topSpeed so the gearbox revs as it does on the plain car. One cached instance per pair, so
 * spec-keyed caches (gearbox, bot profiles, longitudinal models) stay bounded. An identity assist is the plain spec.
 * A non-stock `tune` (upgrades, carTune.ts) gives the tuned spec of (class, tune) instead, also cached; it wins over an
 * assist (they never stack, `effectiveMods`); a stock tune is no tune.
 */
export function resolveCarSpec(
  id: CarClassId = DEFAULT_CAR_CLASS,
  assist?: CarAssist | null,
  tune?: CarTune | null,
): CarSpec {
  const mods = effectiveMods(assist, tune);
  if (mods.tune) {
    const key = `${id}|${tuneKey(mods.tune)}`;
    let tuned = tuneCache.get(key);
    if (!tuned) {
      tuned = tunedSpec(resolveCarSpec(id), mods.tune);
      tuneCache.set(key, tuned);
    }
    return tuned;
  }
  if (mods.assist) {
    const key = `${id}|${mods.assist.topSpeed}|${mods.assist.engine}|${mods.assist.grip}`;
    let scaled = assistCache.get(key);
    if (!scaled) {
      scaled = assistedSpec(resolveCarSpec(id), mods.assist);
      assistCache.set(key, scaled);
    }
    return scaled;
  }
  const hit = cache.get(id);
  if (hit) return hit;
  const { damage: dmg, perk, ...carOver } = TUNING.carClasses[id];
  const merged = mergeDeep(TUNING.car as object, carOver) as Tuning["car"];
  const spec: CarSpec = deepFreeze({
    ...merged,
    classId: id,
    perk: mergeDeep({} as CarPerk, (perk ?? {}) as Record<string, unknown>),
    damage: {
      maxHealth: dmg?.maxHealth ?? TUNING.damage.maxHealth,
      armor: dmg?.armor ?? 1,
      partResist: dmg?.partResist ?? 1,
    },
  });
  cache.set(id, spec);
  return spec;
}

const plainCache = new WeakMap<CarSpec, CarSpec>();

/** The same spec without its class perk (one cached instance per spec): the tutorial teaches the base item numbers. */
export function withoutPerk(spec: CarSpec): CarSpec {
  // the tutorial runs stock: a tuned spec drops its tune too (it has no assist: they never stack)
  if (spec.tune) return withoutPerk(resolveCarSpec(spec.classId));
  if (Object.keys(spec.perk).length === 0) return spec;
  let p = plainCache.get(spec);
  if (!p) {
    p = deepFreeze({ ...mergeDeep(spec as object, {}), perk: {} }) as unknown as CarSpec;
    plainCache.set(spec, p);
  }
  return p;
}

function assistedSpec(base: CarSpec, a: CarAssist): CarSpec {
  const copy = mergeDeep(base as object, {}) as Record<string, unknown>;
  return deepFreeze({
    ...copy,
    maxSpeedKmh: base.maxSpeedKmh * a.topSpeed,
    boostMaxSpeedKmh: base.boostMaxSpeedKmh * a.topSpeed,
    engineForce: base.engineForce * a.engine,
    frontMu: base.frontMu * a.grip,
    rearMu: base.rearMu * a.grip,
    frontGrip: base.frontGrip * a.grip,
    rearGrip: base.rearGrip * a.grip,
    gearbox: { ...base.gearbox, ratios: [...base.gearbox.ratios], finalDrive: base.gearbox.finalDrive / a.topSpeed },
    assist: { ...a },
  }) as unknown as CarSpec;
}

function tunedSpec(base: CarSpec, t: CarTune): CarSpec {
  const m = tuneMultipliers(t);
  const copy = mergeDeep(base as object, {}) as unknown as Record<string, unknown> & CarSpec;
  const perk: CarPerk =
    m.boostFuel === 1
      ? copy.perk
      : {
          ...copy.perk,
          chargeScale: { ...copy.perk.chargeScale, boost: (copy.perk.chargeScale?.boost ?? 1) * m.boostFuel },
        };
  return deepFreeze({
    ...copy,
    maxSpeedKmh: base.maxSpeedKmh * m.topSpeed,
    boostMaxSpeedKmh: base.boostMaxSpeedKmh * m.topSpeed,
    engineForce: base.engineForce * m.engine,
    frontMu: base.frontMu * m.grip,
    rearMu: base.rearMu * m.grip,
    frontGrip: base.frontGrip * m.grip,
    rearGrip: base.rearGrip * m.grip,
    boostForce: base.boostForce * m.boostForce,
    springStiffness: base.springStiffness * m.spring,
    springDamping: base.springDamping * m.damping,
    offRoad: { ...base.offRoad, gripFactor: base.offRoad.gripFactor * m.offRoadGrip },
    ice: { ...base.ice, gripFactor: base.ice.gripFactor * m.grip },
    wet: { ...base.wet, gripFactor: base.wet.gripFactor * m.grip },
    air: { ...base.air, landingGraceDv: base.air.landingGraceDv + m.landingGrace },
    perk,
    gearbox: { ...base.gearbox, ratios: [...base.gearbox.ratios], finalDrive: base.gearbox.finalDrive / m.topSpeed },
    tune: { ...t },
  }) as unknown as CarSpec;
}

/** Full droop length of the suspension, anchor to wheel centre. */
export function suspensionFullLength(spec: CarSpec): number {
  return spec.suspensionRest + spec.suspensionTravel;
}

const gearboxCache = new WeakMap<CarSpec, GearboxSpec>();

/** The gearbox numbers of a class with its wheel radius (one cached instance per resolved spec). */
export function gearboxSpecOf(spec: CarSpec): GearboxSpec {
  let g = gearboxCache.get(spec);
  if (!g) {
    g = { ...spec.gearbox, wheelRadius: spec.wheelRadius };
    gearboxCache.set(spec, g);
  }
  return g;
}
