// A replay clip (v38): a copied slice of the frame ring plus its events and what the ghosts need (looks, body damage). Plain
// data, no scene reference: a clip can outlive the race. Pure.
import { CAR_FLOATS, CF, PROJ_FLOATS } from "./frameRing";
import type { EventRing, FrameRing, ReplayEvent } from "./frameRing";

export interface ClipCar {
  /** Racer index. */
  car: number;
  /** CAR_FLOATS per clip frame (a car missing from a frame holds its last pose: `present` marks it). */
  data: Float32Array;
  present: Uint8Array;
}

export interface ClipMeta {
  victim: number;
  /** -1 = nobody. */
  killer: number;
  cause: string;
  item?: string;
  /** Race time of the wreck. */
  tImpact: number;
  /** Body damage levels per racer at the clip start (CarHealth.body), looks by racer index. */
  body?: Record<number, readonly number[]>;
  looks?: Record<number, unknown>;
  /** Projectile kind names by `PF.kind` index (the recorder's table when the clip was cut). */
  kinds?: readonly string[];
  /** HP the hit cost (for titles). */
  hp?: number;
}

export interface ReplayClip extends ClipMeta {
  frames: number;
  /** Race time of every clip frame. */
  times: Float64Array;
  cars: ClipCar[];
  /** Projectiles: PROJ_FLOATS per slot, `projSlots` slots per frame; counts per frame. */
  projSlots: number;
  projs: Float32Array;
  projCount: Uint8Array;
  events: ReplayEvent[];
  /** Clip length in source seconds. */
  duration: number;
}

/**
 * Copies the frames of `ring` with from <= t <= to. `maxCars` racers at most are kept: the victim and the killer first,
 * then the nearest to the victim at impact (the caller passes `keep`, the racer indices to keep).
 */
export function cutClip(
  ring: FrameRing,
  events: EventRing,
  from: number,
  to: number,
  meta: ClipMeta,
  keep: readonly number[],
): ReplayClip | null {
  if (ring.size === 0 || from > ring.newestT || to < ring.oldestT) return null;
  const first = Math.max(0, ring.orderAtOrBefore(from));
  const last = ring.orderAtOrBefore(to);
  if (last < first || ring.size === 0) return null;
  const n = last - first + 1;
  const times = new Float64Array(n);
  const cars: ClipCar[] = keep.map((car) => ({
    car,
    data: new Float32Array(n * CAR_FLOATS),
    present: new Uint8Array(n),
  }));
  const projs = new Float32Array(n * ring.projSlots * PROJ_FLOATS);
  const projCount = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    const f = ring.indexOf(first + k);
    times[k] = ring.times[f]!;
    const cc = ring.carCount[f]!;
    for (let s = 0; s < cc; s++) {
      const o = (f * ring.carSlots + s) * CAR_FLOATS;
      const id = ring.cars[o + CF.car]!;
      const ci = keep.indexOf(id);
      if (ci < 0) continue;
      const dst = cars[ci]!;
      dst.data.set(ring.cars.subarray(o, o + CAR_FLOATS), k * CAR_FLOATS);
      dst.present[k] = 1;
    }
    const pc = ring.projCount[f]!;
    projCount[k] = pc;
    const po = f * ring.projSlots * PROJ_FLOATS;
    projs.set(ring.projs.subarray(po, po + pc * PROJ_FLOATS), k * ring.projSlots * PROJ_FLOATS);
  }
  return {
    ...meta,
    frames: n,
    times,
    cars,
    projSlots: ring.projSlots,
    projs,
    projCount,
    events: events.slice(times[0]!, times[n - 1]!),
    duration: times[n - 1]! - times[0]!,
  };
}
