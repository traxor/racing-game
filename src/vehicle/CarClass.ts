// Car classes: per-car resolved specs. Pure (no Babylon, no DOM). The base values are TUNING.car; each class in
// TUNING.carClasses overrides some of them (plus its own damage numbers). Gameplay code reads `car.spec`, never TUNING.car.
import { TUNING } from "../config/tuning";
import type { Tuning } from "../config/tuning";
import type { GearboxSpec } from "./gearbox";

export const CAR_CLASSES = ["striker", "bulwark", "wasp", "lance"] as const;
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

export type CarSpec = Readonly<Tuning["car"]> & { readonly classId: CarClassId; readonly damage: CarDamageSpec };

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

/** The resolved, frozen spec of a class (one cached instance per id). */
export function resolveCarSpec(id: CarClassId = DEFAULT_CAR_CLASS): CarSpec {
  const hit = cache.get(id);
  if (hit) return hit;
  const { damage: dmg, ...carOver } = TUNING.carClasses[id];
  const merged = mergeDeep(TUNING.car as object, carOver) as Tuning["car"];
  const spec: CarSpec = deepFreeze({
    ...merged,
    classId: id,
    damage: {
      maxHealth: dmg?.maxHealth ?? TUNING.damage.maxHealth,
      armor: dmg?.armor ?? 1,
      partResist: dmg?.partResist ?? 1,
    },
  });
  cache.set(id, spec);
  return spec;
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
