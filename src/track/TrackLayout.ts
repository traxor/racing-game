// TrackLayout: the read-only track queries that gameplay, AI, race logic and scenery use.
// Implemented by the generic spline Track (src/track/Track.ts). Everything here is deterministic
// and DOM-free (used by the headless sim).
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Spot } from "../types";

export interface NearestResult {
  /** Index of the closest waypoint. */
  index: number;
  /** Horizontal distance from the centreline, metres. */
  distance: number;
  /** Signed lateral offset, + = right of the driving direction. */
  lateral: number;
  /** 0..1 round the lap, 0 at the start line. */
  progress: number;
  /** Driving heading at that point, radians. */
  heading: number;
  /** Road surface height at that point of the centreline. */
  height: number;
}

export interface TrackLayout {
  readonly mapId: string;
  /** Evenly spaced centreline points (about every 5 m), y = road height. waypoints[0] = start line. */
  readonly waypoints: readonly Vector3[];
  /** Lap length, metres. */
  readonly length: number;
  /** Default road half-width (maps may vary it per control point; see halfWidthAt). */
  readonly halfWidth: number;
  readonly spawn: Spot;
  readonly dummySpots: readonly Spot[];
  readonly pickupSpots: readonly Vector3[];
  readonly boostPadSpots: readonly Spot[];

  /** Nearest centreline point. Uses 3D distance, so where the road crosses itself (bridge) the
   *  deck the car is actually on wins. `hint` = last known waypoint index, for speed/continuity. */
  nearest(position: Vector3, hint?: number): NearestResult;
  /** Road half-width at waypoint index. */
  halfWidthAt(index: number): number;
  /** Ground height at (x, z): road surface where on the road, else terrain. For a crossover,
   *  `nearY` picks the surface closest to that height (default: highest). */
  heightAt(x: number, z: number, nearY?: number): number;
  /** Horizontal distance from (x, z) to the nearest road edge; negative = on the road. */
  distanceToRoad(x: number, z: number): number;
  /** Spot on the road surface at a placement (distance along the lap + lateral offset). */
  spotAt(distance: number, lateral: number, headingOffset?: number): Spot;
}
