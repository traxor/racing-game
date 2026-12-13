// The per-zone powerslide parameters (plan v25 WP2b): what the offline tuner (scripts/tune-drift.mjs) finds for one
// corner of one map for one car class and skill tier, and what ai/driftTable.ts bakes. Pure data, DOM-free.

/** The assist numbers the table's expert tier was tuned with (written into the baked table; a different assist marks it stale). */
export function assistKey(a: { topSpeed: number; engine: number; grip: number }): string {
  return `${a.topSpeed}|${a.engine}|${a.grip}`;
}

export interface DriftParams {
  /** Cornering budget multiplier of the speed profile inside the zone (>= 1: the bot arrives faster than grip allows). */
  gain: number;
  /** The button goes down `leadM + leadS x speed` metres before the corner start. */
  leadM: number;
  leadS: number;
  /** The flick that makes the entry swing harder: 0 none, 1 a brake tap, 2 a throttle lift; both last `flickS` seconds from the press. */
  flick: number;
  flickS: number;
  /** Steer into the corner while holding (the target slip angle follows it), and the steer once the turn still needed is below `lateDeg` (0 = never). */
  steer: number;
  steerLate: number;
  lateDeg: number;
  /** Throttle through the slide and the exit: 0..1, or -1 for the pedal loop's own. */
  throttle: number;
  /** Release when the turn still needed is below `releaseK` x the slip angle + `releaseBiasDeg`. */
  releaseK: number;
  releaseBiasDeg: number;
  /** Steer into the corner while the exit rotation finishes it. */
  exitSteer: number;
  /** A fresh press while the turn still needed is above this many degrees (999 = never a second press). */
  reenterDeg: number;
}

/** Field order of the baked arrays (ai/driftTable.ts). */
export const PARAM_FIELDS = [
  "gain",
  "leadM",
  "leadS",
  "flick",
  "flickS",
  "steer",
  "steerLate",
  "lateDeg",
  "throttle",
  "releaseK",
  "releaseBiasDeg",
  "exitSteer",
  "reenterDeg",
] as const satisfies readonly (keyof DriftParams)[];

/** The first powerslide law (before the tuner): the starting point of the search and the unit checks' reference. */
export const DEFAULT_PARAMS: DriftParams = {
  gain: 1.2,
  leadM: 0,
  leadS: 0.2,
  flick: 0,
  flickS: 0,
  steer: 1,
  steerLate: 1,
  lateDeg: 0,
  throttle: -1,
  releaseK: 1.8,
  releaseBiasDeg: 0,
  exitSteer: 0.57,
  reenterDeg: 70,
};

export function decodeParams(a: readonly number[]): DriftParams {
  const p = { ...DEFAULT_PARAMS };
  for (let i = 0; i < PARAM_FIELDS.length; i++) if (a[i] !== undefined) p[PARAM_FIELDS[i]!] = a[i]!;
  return p;
}

export function encodeParams(p: DriftParams): number[] {
  return PARAM_FIELDS.map((k) => Math.round(p[k] * 1000) / 1000);
}

/** One baked zone: where it is (the corner's start waypoint and its turning, to detect a stale table) and the tiers' numbers. */
export interface TableEntry {
  /** The corner's first waypoint (`DriftZone.start`). */
  s: number;
  /** The corner's turning (degrees, rounded). */
  t: number;
  /** Expert numbers (tier 2) and hard numbers (tier 1), as `PARAM_FIELDS` arrays. */
  e?: readonly number[];
  h?: readonly number[];
}

/** map id -> class id -> entries. */
export type DriftTable = Readonly<Record<string, Readonly<Record<string, readonly TableEntry[]>>>>;
