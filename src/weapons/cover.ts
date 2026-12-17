// Cover (v26, docs/PLAN-v26-skyhammer.md section 3): is something solid clearly above a point? A downward ray from `coverRayM`
// above the point to just above a car's roof, against the walls and the ground colliders (a tunnel tube, a bridge deck, an
// expressway, a mountain over a tunnel). Trees, lamp posts and props are not in the mask, so they are not cover.
import { TUNING } from "../config/tuning";
import { CollisionGroup, GROUND_QUERY } from "../types";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { segmentHitsWorld } from "./blast";

const FROM = new Vector3();
const TO = new Vector3();
export const COVER_MASK = CollisionGroup.WALL | GROUND_QUERY;

/** True when a wall or ground collider lies between `coverRayM` above (x, y, z) and just above the roof there (y = the car's origin). */
export function coveredAt(ctx: GameContext, x: number, y: number, z: number): boolean {
  const T = TUNING.weapons.skyhammer;
  FROM.set(x, y + T.coverRayM, z);
  TO.set(x, y + T.coverMinM, z);
  return segmentHitsWorld(ctx, FROM, TO, COVER_MASK);
}

/** The car is inside a road tunnel (Track.inTunnel > 0.5 at its arc; 0 when it is far from the road). */
export function carInTunnel(ctx: GameContext, car: Car): boolean {
  const near = ctx.track.nearest(car.position);
  if (near.distance >= 25) return false;
  return ctx.track.inTunnel(near.progress * ctx.track.length, near.piece) > 0.5;
}

/** A car is safe from the Skyhammer: under a roof (coveredAt) or in a tunnel (the guarantee). */
export function carCovered(ctx: GameContext, car: Car): boolean {
  return carInTunnel(ctx, car) || coveredAt(ctx, car.position.x, car.position.y, car.position.z);
}
