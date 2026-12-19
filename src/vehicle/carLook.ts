// CarLook (v37 WP5, docs/PLAN-v37-cars-and-customization.md "Liveries and looks"): everything about how a player's car LOOKS and nothing
// about how it drives. Pure data + validation, no Babylon: the menu, the stored settings, the server (it only carries and clamps the
// data) and the paint shader all share it. Cosmetics never change handling, HP or hits.
//
// Wire form (`CarLookWire`, additive in the protocol): the paint stays the old `color` triple next to it, so an old client / server
// still sees a plain colour; everything else is in one small `look` object. `lookToWire` / `lookFromWire` are exact inverses up to
// the 3-decimal rounding of colours.
import { mulberry32 } from "../core/rng";
import type { CarClassId } from "./CarClass";
import { PAINT_SWATCHES, DEFAULT_CAR_COLOR } from "./paintSwatches";
import type { LinearColor } from "./paintSwatches";

export type Rgb = [number, number, number];

/** Paint finish: how the lacquer reacts to light (metallic / roughness / flake / pearl numbers: `FINISH_PARAMS`). */
export const CAR_FINISHES = ["gloss", "metallic", "pearl", "matte", "satin"] as const;
export type CarFinish = (typeof CAR_FINISHES)[number];

/** Procedural livery drawn in the paint shader from the car's local position, in the secondary colour. */
export const CAR_LIVERIES = ["none", "roof", "lower", "twin", "side", "checker", "camo", "hex", "roundel"] as const;
export type CarLivery = (typeof CAR_LIVERIES)[number];

export interface CarLook {
  /** Linear paint albedo (clamped to LOOK_COLOR_MIN..LOOK_COLOR_MAX per channel). */
  paint: Rgb;
  finish: CarFinish;
  /** Second colour: two-tone areas and every livery. */
  secondary: Rgb;
  livery: CarLivery;
  /** Race number of the roundel livery, 0..99. */
  number: number;
  /** Rim colour; null = the class's own rims. */
  rim: Rgb | null;
  /** Window tint 0..1 (0.5 = the stock glass). */
  tint: number;
}

/** The look as sent on the wire, next to the old `color` (= the paint). All fields are validated by `parseLookWire`. */
export interface CarLookWire {
  /** finish index into CAR_FINISHES */
  f: number;
  /** secondary colour */
  s: [number, number, number];
  /** livery index into CAR_LIVERIES */
  l: number;
  /** race number */
  n: number;
  /** rim colour (absent = stock) */
  r?: [number, number, number];
  /** window tint */
  t: number;
}

/** Colour limits (linear albedo): no emissive white, no pitch black. Same as the server's paint limits (server/validate.ts). */
export const LOOK_COLOR_MIN = 0.01;
export const LOOK_COLOR_MAX = 0.9;
export const MAX_CAR_NUMBER = 99;
export const DEFAULT_TINT = 0.5;
export const DEFAULT_SECONDARY: LinearColor = [0.72, 0.72, 0.7];

export function defaultCarLook(paint: LinearColor = DEFAULT_CAR_COLOR): CarLook {
  return {
    paint: [paint[0], paint[1], paint[2]],
    finish: "metallic", // today's paint (CarPaintPlugin flakes): existing players keep their look
    secondary: [DEFAULT_SECONDARY[0], DEFAULT_SECONDARY[1], DEFAULT_SECONDARY[2]],
    livery: "none",
    number: 7,
    rim: null,
    tint: DEFAULT_TINT,
  };
}

/** A stored plain colour (before CarLook) becomes a look with the same paint and nothing else changed. */
export function migrateCarColor(color: LinearColor): CarLook {
  return defaultCarLook(color);
}

// ------------------------------------------------------------------ finishes

/** What a finish does to the class's own paint numbers (CarModel multiplies them in; the shader gets `flake` and `pearl` as uniforms). */
export interface FinishParams {
  /** x paint metallic */
  metallic: number;
  /** x paint roughness, then at least `roughMin` */
  rough: number;
  roughMin: number;
  /** x clear coat intensity */
  coat: number;
  /** x flake normal jitter and sparkle (0 = smooth) */
  flake: number;
  /** view-angle hue shift 0..1 */
  pearl: number;
}

export const FINISH_PARAMS: Record<CarFinish, FinishParams> = {
  gloss: { metallic: 0.15, rough: 0.8, roughMin: 0, coat: 1.1, flake: 0, pearl: 0 },
  metallic: { metallic: 1, rough: 1, roughMin: 0, coat: 1, flake: 1, pearl: 0 },
  pearl: { metallic: 0.85, rough: 0.9, roughMin: 0, coat: 1.1, flake: 0.55, pearl: 0.75 },
  matte: { metallic: 0, rough: 1, roughMin: 0.72, coat: 0, flake: 0, pearl: 0 },
  satin: { metallic: 0.55, rough: 1.2, roughMin: 0.34, coat: 0.3, flake: 0.35, pearl: 0 },
};

export const FINISH_NAMES: Record<CarFinish, string> = {
  gloss: "Gloss",
  metallic: "Metallic",
  pearl: "Pearl",
  matte: "Matte",
  satin: "Satin",
};

export const LIVERY_NAMES: Record<CarLivery, string> = {
  none: "None",
  roof: "Roof",
  lower: "Lower",
  twin: "Stripes",
  side: "Side",
  checker: "Check",
  camo: "Camo",
  hex: "Hex",
  roundel: "Number",
};

/** The livery's id in the paint shader (carLookA.x). Every livery has one, 0 = none; `unit:` checks that the shader handles each. */
export const LIVERY_SHADER_ID: Record<CarLivery, number> = {
  none: 0,
  roof: 1,
  lower: 2,
  twin: 3,
  side: 4,
  checker: 5,
  camo: 6,
  hex: 7,
  roundel: 8,
};

// ------------------------------------------------------------------ swatches

export interface NamedColor {
  id: string;
  name: string;
  color: LinearColor;
}

/** Second colours (two-tone, livery). */
export const SECONDARY_SWATCHES: readonly NamedColor[] = [
  { id: "white", name: "White", color: [0.72, 0.72, 0.7] },
  { id: "black", name: "Black", color: [0.02, 0.02, 0.025] },
  { id: "silver", name: "Silver", color: [0.34, 0.35, 0.37] },
  { id: "gold", name: "Gold", color: [0.62, 0.4, 0.04] },
  { id: "red", name: "Red", color: [0.55, 0.02, 0.02] },
  { id: "orange", name: "Orange", color: [0.8, 0.22, 0.01] },
  { id: "lime", name: "Lime", color: [0.25, 0.65, 0.02] },
  { id: "cyan", name: "Cyan", color: [0.02, 0.45, 0.6] },
];

/** Rim colours; null = the class's own rims. */
export const RIM_SWATCHES: readonly { id: string; name: string; color: LinearColor | null }[] = [
  { id: "stock", name: "Stock", color: null },
  { id: "silver", name: "Silver", color: [0.62, 0.63, 0.66] },
  { id: "black", name: "Black", color: [0.025, 0.025, 0.03] },
  { id: "gold", name: "Gold", color: [0.7, 0.45, 0.05] },
  { id: "bronze", name: "Bronze", color: [0.3, 0.14, 0.05] },
  { id: "white", name: "White", color: [0.78, 0.78, 0.76] },
  { id: "red", name: "Red", color: [0.5, 0.02, 0.02] },
  { id: "blue", name: "Blue", color: [0.02, 0.1, 0.5] },
];

// ------------------------------------------------------------------ validation

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** Three finite numbers clamped to the colour limits; null for anything else. */
export function parseLookColor(v: unknown): Rgb | null {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(isNum)) return null;
  const c = (x: number): number => clamp(x, LOOK_COLOR_MIN, LOOK_COLOR_MAX);
  return [c(v[0] as number), c(v[1] as number), c(v[2] as number)];
}

function parseFinish(v: unknown): CarFinish | null {
  return typeof v === "string" && (CAR_FINISHES as readonly string[]).includes(v) ? (v as CarFinish) : null;
}

function parseLivery(v: unknown): CarLivery | null {
  return typeof v === "string" && (CAR_LIVERIES as readonly string[]).includes(v) ? (v as CarLivery) : null;
}

export function clampNumber(v: unknown, fallback: number): number {
  return isNum(v) ? clamp(Math.round(v), 0, MAX_CAR_NUMBER) : fallback;
}

/**
 * Any stored / received value into a valid look: every field is clamped or falls back on its own (an unknown finish or livery gives
 * the default, a bad colour the default colour); `paint` falls back on `fallbackPaint`. Never throws.
 */
export function sanitizeCarLook(v: unknown, fallbackPaint: LinearColor = DEFAULT_CAR_COLOR): CarLook {
  const d = defaultCarLook(fallbackPaint);
  if (!v || typeof v !== "object") return d;
  const o = v as Record<string, unknown>;
  const rim = o.rim === null || o.rim === undefined ? null : parseLookColor(o.rim);
  return {
    paint: parseLookColor(o.paint) ?? d.paint,
    finish: parseFinish(o.finish) ?? d.finish,
    secondary: parseLookColor(o.secondary) ?? d.secondary,
    livery: parseLivery(o.livery) ?? d.livery,
    number: clampNumber(o.number, d.number),
    rim,
    tint: isNum(o.tint) ? clamp(o.tint, 0, 1) : d.tint,
  };
}

const r3 = (x: number): number => Math.round(x * 1000) / 1000;
const rgb3 = (c: readonly number[]): [number, number, number] => [r3(c[0]!), r3(c[1]!), r3(c[2]!)];

/** The compact wire form of everything but the paint (which travels as the old `color`). */
export function lookToWire(look: CarLook): CarLookWire {
  return {
    f: CAR_FINISHES.indexOf(look.finish),
    s: rgb3(look.secondary),
    l: CAR_LIVERIES.indexOf(look.livery),
    n: look.number,
    ...(look.rim ? { r: rgb3(look.rim) } : {}),
    t: r3(look.tint),
  };
}

/** Parses an untrusted wire look (clamping every field; null when it is no object) and joins it with the paint. */
export function parseLookWire(v: unknown): CarLookWire | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const d = defaultCarLook();
  const f =
    isNum(o.f) && Number.isInteger(o.f) && o.f >= 0 && o.f < CAR_FINISHES.length ? o.f : CAR_FINISHES.indexOf(d.finish);
  const l = isNum(o.l) && Number.isInteger(o.l) && o.l >= 0 && o.l < CAR_LIVERIES.length ? o.l : 0;
  const rim = o.r === undefined ? null : parseLookColor(o.r);
  return {
    f,
    s: rgb3(parseLookColor(o.s) ?? d.secondary),
    l,
    n: clampNumber(o.n, d.number),
    ...(rim ? { r: rgb3(rim) } : {}),
    t: r3(isNum(o.t) ? clamp(o.t, 0, 1) : d.tint),
  };
}

/** The wire look of a plain colour (an old client): the default finish, no livery. */
export function defaultLookWire(): CarLookWire {
  return lookToWire(defaultCarLook());
}

/** Paint + wire look = a look. `wire` is trusted here (it came through `parseLookWire`); a missing one gives the plain default. */
export function lookFromWire(paint: LinearColor, wire: CarLookWire | undefined | null): CarLook {
  const d = defaultCarLook(paint);
  if (!wire) return d;
  return {
    paint: [paint[0], paint[1], paint[2]],
    finish: CAR_FINISHES[wire.f] ?? d.finish,
    secondary: [wire.s[0], wire.s[1], wire.s[2]],
    livery: CAR_LIVERIES[wire.l] ?? "none",
    number: wire.n,
    rim: wire.r ? [wire.r[0], wire.r[1], wire.r[2]] : null,
    tint: wire.t,
  };
}

export function sameLook(a: CarLook, b: CarLook): boolean {
  const eq = (x: readonly number[], y: readonly number[]): boolean => x.every((v, i) => v === y[i]);
  return (
    eq(a.paint, b.paint) &&
    a.finish === b.finish &&
    eq(a.secondary, b.secondary) &&
    a.livery === b.livery &&
    a.number === b.number &&
    (a.rim === null ? b.rim === null : b.rim !== null && eq(a.rim, b.rim)) &&
    a.tint === b.tint
  );
}

export function cloneLook(l: CarLook): CarLook {
  return { ...l, paint: [...l.paint], secondary: [...l.secondary], rim: l.rim ? [...l.rim] : null };
}

// ------------------------------------------------------------------ bots

/** Pairings that look good together (paint swatch id -> second colours): bots draw from these, never random RGB. */
const PAIRS: Record<string, readonly string[]> = {
  cobalt: ["white", "silver", "orange", "gold"],
  crimson: ["white", "black", "silver", "gold"],
  pearl: ["black", "red", "cyan", "orange"],
  graphite: ["orange", "lime", "red", "gold", "cyan"],
  forest: ["gold", "white", "silver", "orange"],
  amber: ["black", "white", "cyan", "silver"],
};

const FINISH_DECK: readonly CarFinish[] = [
  "gloss",
  "gloss",
  "metallic",
  "metallic",
  "metallic",
  "pearl",
  "matte",
  "satin",
  "satin",
];
const LIVERY_DECK: readonly CarLivery[] = [
  "none",
  "none",
  "roof",
  "lower",
  "twin",
  "twin",
  "side",
  "checker",
  "camo",
  "hex",
  "roundel",
  "roundel",
];
const BOT_RIMS: readonly string[] = ["stock", "stock", "stock", "silver", "black", "gold", "white", "bronze"];

/**
 * A tasteful, seeded look for a bot (or a server bot seat): the paint is one of the swatches (`paint` when given), the second colour
 * one that goes with it, a finish and livery from weighted decks. Same rng state in = same look out. Heavy classes lean on the
 * lower two-tone, the small ones on stripes.
 */
export function randomCarLook(rnd: () => number, classId: CarClassId, paint?: LinearColor): CarLook {
  const sw =
    (paint &&
      PAINT_SWATCHES.find((s) => s.color[0] === paint[0] && s.color[1] === paint[1] && s.color[2] === paint[2])) ||
    PAINT_SWATCHES[Math.floor(rnd() * PAINT_SWATCHES.length)]!;
  const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!;
  const mates = PAIRS[sw.id] ?? ["white"];
  const secId = pick(mates);
  const sec = SECONDARY_SWATCHES.find((s) => s.id === secId)!;
  let livery = pick(LIVERY_DECK);
  if (livery === "none" && rnd() < 0.25 && (classId === "hauler" || classId === "bulwark")) livery = "lower";
  const rimId = pick(BOT_RIMS);
  const rim = RIM_SWATCHES.find((r) => r.id === rimId)!.color;
  return {
    paint: paint ? [paint[0], paint[1], paint[2]] : [sw.color[0], sw.color[1], sw.color[2]],
    finish: pick(FINISH_DECK),
    secondary: [sec.color[0], sec.color[1], sec.color[2]],
    livery,
    number: 1 + Math.floor(rnd() * MAX_CAR_NUMBER),
    rim: rim ? [rim[0], rim[1], rim[2]] : null,
    tint: pick([0.35, 0.5, 0.5, 0.65, 0.8]),
  };
}

/** The rng of bot `index` under `seed`: independent of the other bots and of the name / class / paint deals (those keep their sequence). */
export function botLookRng(seed: number, index: number): () => number {
  return mulberry32(((seed >>> 0) ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0);
}

// ------------------------------------------------------------------ per-class looks

const swatchColor = (id: string): Rgb => {
  const c = PAINT_SWATCHES.find((s) => s.id === id)!.color;
  return [c[0], c[1], c[2]];
};
const secondaryColor = (id: string): Rgb => {
  const c = SECONDARY_SWATCHES.find((s) => s.id === id)!.color;
  return [c[0], c[1], c[2]];
};

/** Paint swatch, finish, livery and second colour of each class's own default style (the Striker's is today's plain cobalt). */
const CLASS_STYLE: Record<CarClassId, { paint: string; finish: CarFinish; livery: CarLivery; second: string }> = {
  striker: { paint: "cobalt", finish: "metallic", livery: "none", second: "white" },
  bulwark: { paint: "graphite", finish: "matte", livery: "none", second: "orange" },
  wasp: { paint: "amber", finish: "gloss", livery: "side", second: "black" },
  lance: { paint: "crimson", finish: "pearl", livery: "none", second: "white" },
  hauler: { paint: "forest", finish: "satin", livery: "lower", second: "silver" },
  torque: { paint: "cobalt", finish: "gloss", livery: "twin", second: "white" },
  interceptor: { paint: "graphite", finish: "gloss", livery: "lower", second: "white" },
  courier: { paint: "pearl", finish: "gloss", livery: "side", second: "cyan" },
};

/**
 * The look a class has until its player edits it: each class its own paint, finish and livery (a different style per car). The
 * Striker's is `defaultCarLook()`, so a player who never customised keeps the look the game always had.
 */
export function classDefaultLook(classId: CarClassId): CarLook {
  const s = CLASS_STYLE[classId];
  const d = defaultCarLook(swatchColor(s.paint));
  return { ...d, finish: s.finish, livery: s.livery, secondary: secondaryColor(s.second) };
}

/** The look a class has in a saved per-class map: its entry, else its own default style. Always a copy. */
export function lookForClass(looks: Partial<Record<CarClassId, CarLook>>, classId: CarClassId): CarLook {
  const saved = looks[classId];
  return saved ? cloneLook(saved) : classDefaultLook(classId);
}
