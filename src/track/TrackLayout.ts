// TrackLayout: the read-only track queries that gameplay, AI, race logic and scenery use.
// Implemented by the generic spline Track (src/track/Track.ts). Everything here is deterministic
// and DOM-free (used by the headless sim).
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { ArcRange, ArenaSpec, RampSpec, RoadSurfaceKind, SceneryKind, SurfaceRange, TunnelSpec } from "../maps/types";
import type { Spot } from "../types";
import type { JumpPlan } from "./jumps";

/** A closed lateral span of an arc range (src/race/CoursePhases.ts); `piece` 0 = the main road. */
export interface LaneClosure {
  from: number;
  to: number;
  lateralFrom: number;
  lateralTo: number;
  piece: number;
}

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
  /** v31 WP4b: the route piece the point lies on (0 = the main road, 1.. = a branch; absent = 0). On a branch `progress`
   *  and `index` are the MAPPED lap distance (src/track/branches.ts), `lateral` / `heading` / `distance` are the branch's. */
  piece?: number;
}

/** A checkpoint gate: a segment across the road at arc distance `distance`, perpendicular to the
 *  driving direction. A car passes it by crossing the segment forward (in the driving direction)
 *  within `halfSpan` of the centre and within TUNING.race.checkpoints.heightWindow of `y`.
 *  Gate 0 is the start/finish line (distance 0). */
export interface Checkpoint {
  index: number;
  distance: number;
  x: number;
  y: number;
  z: number;
  /** Driving heading at the gate. */
  heading: number;
  /** Half the gate length, metres (road half-width + TUNING.race.checkpoints.margin). */
  halfSpan: number;
  /** Metres above the gate a crossing still counts (absent: `TUNING.race.checkpoints.heightWindow`, as below it). Set on a gate
   *  with no other road level over it (`openSkyGates`): a car blown or bounced over it still passes it. */
  above?: number;
  /** v31 WP4b: the route piece this gate stands on (absent = the main road). */
  piece?: number;
  /** v31 WP4b: the same gate on each branch that covers its distance (same index and `distance`): passing the gate or
   *  any twin counts (src/track/branches.ts pairGates). */
  alts?: Checkpoint[];
}

/** A branch as the consumers outside the track see it (v31 WP4b): the AI, the minimap, the scoreboard. */
export interface BranchInfo {
  id: string;
  /** Piece id (index + 1). */
  piece: number;
  /** Main lap distances of the fork and the merge. */
  from: number;
  to: number;
  /** Arc length of the branch road, metres. */
  length: number;
  /** The branch centreline, about every 5 m (the branch's own, not the mapped waypoints). */
  waypoints: readonly Vector3[];
}

/** A solid object the cars collide with (tree trunk, rock, fallen log, city building). Gameplay data:
 *  identical headless and in the browser at every graphics setting. */
export interface SolidObstacle {
  kind: SceneryKind | "building";
  x: number;
  /** Ground height at the base. */
  y: number;
  z: number;
  /** Collider radius, metres (trunk or rock). */
  radius: number;
  height: number;
  /** Fallen logs only: length along `heading` (capsule). */
  length?: number;
  heading?: number;
  /** Rocks and buildings: collider half-extent along `heading` (a box `radius` across x `halfAlong` along). */
  halfAlong?: number;
}

/** A map ramp resolved on the track. */
export interface RampPose {
  spec: RampSpec;
  /** Road surface point under the centre of the lip (the ramp's highest edge) and the road heading there. */
  lip: Spot;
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
  /** Start grid slot of a race with `count` racers (one racer: the spawn; 2+: two-wide behind it). */
  gridSpot(slot: number, count: number): Spot;
  readonly dummySpots: readonly Spot[];
  /** Item boxes (ground point, raised by TrackPlacement.height for air boxes): the map's single pickups, then its
   *  item rows expanded left to right (src/track/placements.ts). */
  readonly pickupSpots: readonly Vector3[];
  /** Jump ramps in map order. */
  readonly ramps: readonly RampPose[];
  /** The map's battle arena (v40; spawns and playable bounds), absent on every other map. */
  readonly arena?: ArenaSpec;
  /** Mandatory jumps (MapDefinition.jumps): the chasm, run-up, design speed (src/track/jumps.ts). Empty on most maps. */
  readonly jumps: readonly JumpPlan[];
  /** Bridge ranges (lap distance, `to` may wrap past the line): a parapet stands at both road edges there.
   *  `lineMargin`: BridgeSpec.lineMargin. */
  readonly bridges: readonly (ArcRange & { lineMargin?: number })[];
  /** Non-asphalt road ranges (MapDefinition.surfaces: the ice lane, wet and puddle ranges). */
  readonly surfaces: readonly SurfaceRange[];
  /** Rain maps (v31 WP5): the road's wetness 0..1 the bots plan for (the map's peak; absent / 0 on a dry map). */
  readonly rainWetness?: number;
  /** Road tunnels (MapDefinition.tunnels). */
  readonly tunnels: readonly TunnelSpec[];
  readonly boostPadSpots: readonly Spot[];
  /** Repair kits: road surface points (MapDefinition.repairKits). */
  readonly repairKitSpots: readonly Vector3[];
  /** Checkpoint gates in driving order; [0] is the start/finish line. */
  readonly checkpoints: readonly Checkpoint[];
  /** Closed boundary contours (x, z), as built into the invisible wall: the outer loop and any
   *  inner islands (infields, lakes). */
  readonly boundary: readonly (readonly { x: number; z: number }[])[];
  /** Solid trees/rocks inside the boundary and city buildings (they have colliders). */
  readonly obstacles: readonly SolidObstacle[];

  /** Nearest centreline point. Uses 3D distance, so where the road crosses itself (bridge) the
   *  deck the car is actually on wins. `hint` = last known waypoint index, for speed/continuity. */
  nearest(position: Vector3, hint?: number): NearestResult;
  /** Road half-width at waypoint index (`piece`: that branch's, at the mapped index; default the main road). */
  halfWidthAt(index: number, piece?: number): number;
  /** Ground height at (x, z): road surface where on the road, else terrain; inside a jump ramp's footprint its top
   *  (src/track/rampFlight.ts rampTopHeight, matching the ramp collider). Where surfaces overlap (a crossover, a ramp
   *  on the road) `nearY` picks the surface closest to that height (default: highest). */
  heightAt(x: number, z: number, nearY?: number): number;
  /** Horizontal distance from (x, z) to the nearest road edge; negative = on the road. */
  distanceToRoad(x: number, z: number): number;
  /** Road surface kind at a lap distance (asphalt unless a MapDefinition.surfaces range covers it, or a course phase changed it). */
  surfaceAt(distance: number, piece?: number): RoadSurfaceKind;
  /** 0 outside every tunnel, easing to 1 over TUNING.track.tunnel.portalRamp inside a portal (lighting, audio, camera,
   *  snow). `piece`: the route piece of the point (`NearestResult.piece`; default the main road). Tunnels are on the main
   *  road only: a branch beside one has the same lap distances under an open sky. */
  inTunnel(distance: number, piece?: number): number;
  /** Open water at (x, z): below the water level with no ice over it (a frozen lake is not open water; an ice hole is). */
  isOpenWater(x: number, z: number): boolean;
  /** (x, z) is on a frozen lake's ice sheet. */
  onIceSheet(x: number, z: number): boolean;
  /** (x, z) is on the ploughed ice lane (an ice run of the road ribbon). */
  onIceLane(x: number, z: number): boolean;
  /** Spot on the road surface at a placement (distance along the lap + lateral offset; `piece`: on that branch, `distance` the mapped lap distance). */
  spotAt(distance: number, lateral: number, headingOffset?: number, piece?: number): Spot;
  /** v31 WP4a: lane spans a course phase has closed. Only a route view built for a phase carries them (the racing line stays out of them). */
  readonly laneClosures?: readonly LaneClosure[];
  /** v31 WP4b: the route branches (empty or absent on an ordinary map). */
  readonly branches?: readonly BranchInfo[];
  /** v31 WP4b: `nearest` restricted to one route piece (0 = the main road, 1.. = a branch): the same mapped `index` /
   *  `progress` as `nearest`. Absent on a layout without branches. */
  nearestOnPiece?(position: Vector3, piece: number, hint?: number): NearestResult;
}
