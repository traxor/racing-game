// Body damage zones (v35, docs/PLAN-v35-car-damage.md): what a car LOOKS like after hits. Pure (no Babylon, no DOM).
// 10 zones, each 0..100, shown as a level 0..7. The zones are fed from the health a hit really cost (CarHealth) and are
// presentation only: nothing here reads or changes handling, health or colliders. Online only the 10 levels travel, packed
// into one 30-bit integer (NetCar.bd); the look is a pure function of the levels, so a late joiner needs no hit history.
import { TUNING } from "../config/tuning";

/** Zones in FIXED order: eight 45 degree sectors clockwise from the nose (angles as in Damage.ts hitWeights), roof, underbody. */
export const BODY_ZONES = [
  "front",
  "frontRight",
  "right",
  "rearRight",
  "rear",
  "rearLeft",
  "left",
  "frontLeft",
  "roof",
  "underbody",
] as const;
export type BodyZone = (typeof BODY_ZONES)[number];
export const BODY_ZONE_COUNT = BODY_ZONES.length;
/** The eight directional sectors come first; sector k is centred on k * 45 degrees. */
export const BODY_SECTORS = 8;
export const ZONE_FRONT = 0;
export const ZONE_FRONT_RIGHT = 1;
export const ZONE_RIGHT = 2;
export const ZONE_REAR_RIGHT = 3;
export const ZONE_REAR = 4;
export const ZONE_REAR_LEFT = 5;
export const ZONE_LEFT = 6;
export const ZONE_FRONT_LEFT = 7;
export const ZONE_ROOF = 8;
export const ZONE_UNDERBODY = 9;

/** A zone value at most. */
export const BODY_MAX = 100;
/** Highest shown level; a level is a 3 bit number. */
export const BODY_LEVEL_MAX = 7;
/**
 * The zone value (0..100) where each level 0..7 begins. Not even steps: parts come off at 5 (bumpers, glass, mirrors) and 6 (hood,
 * doors, boot lid, wing) and should fly while the car still has much of its health; the full crush (7) stays rare.
 */
export const BODY_LEVEL_AT = [0, 5, 12, 22, 33, 44, 58, 85] as const;
/** Bits per zone in the packed form, and the largest packed number (30 bits: always a non-negative 32 bit integer). */
export const BODY_BITS_PER_ZONE = 3;
export const BODY_BITS_MAX = 2 ** (BODY_ZONE_COUNT * BODY_BITS_PER_ZONE) - 1;

/** Index of a zone by name, -1 when unknown. */
export function bodyZoneIndex(name: string): number {
  return (BODY_ZONES as readonly string[]).indexOf(name);
}

/**
 * Share of a hit each zone takes when struck from `angleDeg` in the car frame (0 = front, 90 = right, 180 = rear,
 * -90 / 270 = left). At the centre of a sector the struck one takes TUNING.damage.body.centreWeight and each neighbour
 * neighbourWeight; between two centres the two rows blend linearly, so the result is continuous in the angle. Roof and
 * underbody get 0 (they have their own routes). Writes BODY_ZONE_COUNT weights summing to 1 into `out`; allocation free.
 */
export function zoneWeights(angleDeg: number, out: number[]): number[] {
  const B = TUNING.damage.body;
  let a = angleDeg % 360;
  if (!(a >= 0)) a = Number.isFinite(a) ? a + 360 : 0;
  const s = a / 45;
  const f = Math.floor(s);
  const t = s - f;
  const i0 = f % BODY_SECTORS;
  const i1 = (i0 + 1) % BODY_SECTORS;
  for (let k = 0; k < BODY_ZONE_COUNT; k++) out[k] = 0;
  // row of sector i: centre weight on i, neighbour weight on i - 1 and i + 1
  out[i0] = B.centreWeight * (1 - t);
  out[(i0 + 1) % BODY_SECTORS]! += B.neighbourWeight * (1 - t);
  out[(i0 + BODY_SECTORS - 1) % BODY_SECTORS]! += B.neighbourWeight * (1 - t);
  out[i1]! += B.centreWeight * t;
  out[(i1 + 1) % BODY_SECTORS]! += B.neighbourWeight * t;
  out[(i1 + BODY_SECTORS - 1) % BODY_SECTORS]! += B.neighbourWeight * t;
  return out;
}

/** Shown level 0..7 of a zone value (garbage reads as 0). */
export function bodyLevel(value: number): number {
  if (!(value > 0)) return 0;
  let l = 0;
  while (l < BODY_LEVEL_MAX && value >= BODY_LEVEL_AT[l + 1]!) l++;
  return l;
}

/** Packs 10 levels (each clamped to 0..7, fractions dropped) into one non-negative 30 bit integer: zone i at bits 3 * i. */
export function packLevels(levels: ArrayLike<number>): number {
  let bits = 0;
  for (let i = 0; i < BODY_ZONE_COUNT; i++) {
    const v = levels[i] as number;
    const l = v > 0 ? Math.min(BODY_LEVEL_MAX, Math.floor(v)) : 0;
    bits += l * 2 ** (BODY_BITS_PER_ZONE * i);
  }
  return bits;
}

/**
 * The 10 levels of a packed number into `out`. Anything that is not an integer in 0..BODY_BITS_MAX after dropping the
 * fraction (NaN, negative, infinite, too big) reads as all zero: a bad wire value shows no damage.
 */
export function unpackLevels(bits: number, out: number[]): number[] {
  let b = Math.floor(bits);
  if (!(b >= 0 && b <= BODY_BITS_MAX)) b = 0;
  for (let i = 0; i < BODY_ZONE_COUNT; i++) {
    out[i] = b & 7;
    b >>>= BODY_BITS_PER_ZONE;
  }
  return out;
}

/** Whether a packed number is a valid wire value (see unpackLevels). */
export function validBodyBits(bits: number): boolean {
  return Number.isInteger(bits) && bits >= 0 && bits <= BODY_BITS_MAX;
}

/** The least a wreck shows per zone (front, FR, right, RR, rear, RL, left, FL, roof, underbody): the ends lose their bumpers and glass. */
const WRECK_FLOOR = [6, 5, 4, 5, 5, 5, 4, 5, 3, 3] as const;

/** What a wreck shows (pure): every zone at least its WRECK_FLOOR, a zone that was already damaged 2 more, at most 7. */
export function wreckLevels(levels: ArrayLike<number>, out: number[]): number[] {
  for (let i = 0; i < BODY_ZONE_COUNT; i++) {
    const v = levels[i] as number;
    const l = v > 0 ? Math.min(BODY_LEVEL_MAX, Math.floor(v)) : 0;
    out[i] = Math.min(BODY_LEVEL_MAX, Math.max(WRECK_FLOOR[i]!, l > 0 ? l + 2 : 0));
  }
  return out;
}
