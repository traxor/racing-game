// Obstructions: the things on the road that will not get out of the bot's way (v32 WP1). A car that has stood still for a
// moment, a wreck, a barrier lying on the road. They are footprints in the bot's track frame (arc ahead, lateral centre,
// half extents along / across the road, the yaw already applied), built once per tactics decision from the bot's delayed
// view, and read by the corridor planner (ai/Corridor) which plans a lateral path round them. Moving cars are not here:
// they stay in the constant-velocity model of the tactics.
// Pure and DOM-free: no clock, no RNG, typed scratch arrays, nothing allocated per decision.

/** Obstructions kept per decision (the nearest ones win when more are in range). */
export const OBS_CAP = 48;

/** A car that is an obstruction: standing still (below `stillMs` along and across the road) for `stillS` seconds, or a wreck that has (nearly) stopped. */
export function carIsObstruction(
  stillSeconds: number,
  wrecked: boolean,
  vAlong: number,
  vLat: number,
  stillS: number,
  wreckedMs: number,
): boolean {
  if (wrecked) return Math.abs(vAlong) < wreckedMs && Math.abs(vLat) < wreckedMs;
  return stillSeconds >= stillS;
}

/** A world hazard that is an obstruction: a barrier (or any hard hazard) that is not being pushed along. */
export function hazardIsObstruction(hard: boolean, vAlong: number, vLat: number, stoppedMs: number): boolean {
  return hard && Math.abs(vAlong) < stoppedMs && Math.abs(vLat) < stoppedMs;
}

export class Obstructions {
  count = 0;
  /** Index of the entry in the caller's scratch (so a decision can map a footprint back to its car / hazard). */
  readonly ref = new Int32Array(OBS_CAP);
  /** Arc distance of the footprint centre ahead of the bot's centre (m; negative = beside / behind). */
  readonly s = new Float64Array(OBS_CAP);
  /** Lateral centre in road coordinates (+ = right). */
  readonly d = new Float64Array(OBS_CAP);
  /** Half extents along / across the road. */
  readonly extA = new Float64Array(OBS_CAP);
  readonly extL = new Float64Array(OBS_CAP);
  /** 1 = a world hazard (a barrier), 0 = a car. */
  readonly hazard = new Uint8Array(OBS_CAP);

  clear(): void {
    this.count = 0;
  }

  /** Adds a footprint; false when the list is full. */
  add(ref: number, s: number, d: number, extA: number, extL: number, hazard: boolean): boolean {
    const k = this.count;
    if (k >= OBS_CAP) return false;
    this.ref[k] = ref;
    this.s[k] = s;
    this.d[k] = d;
    this.extA[k] = extA;
    this.extL[k] = extL;
    this.hazard[k] = hazard ? 1 : 0;
    this.count = k + 1;
    return true;
  }

  /** Bumper to bumper gap (m) of entry `k` for a bot of half length `halfA`; negative = overlapping lengthwise. */
  gap(k: number, halfA: number): number {
    return this.s[k]! - this.extA[k]! - halfA;
  }

  /** The entry with the smallest gap, or -1. */
  nearest(halfA: number): number {
    let best = -1;
    let bestGap = Infinity;
    for (let k = 0; k < this.count; k++) {
      const g = this.gap(k, halfA);
      if (g < bestGap) {
        bestGap = g;
        best = k;
      }
    }
    return best;
  }
}
