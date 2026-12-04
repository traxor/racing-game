// RoadSurface: which physics bodies are asphalt (the road ribbon, including bridge decks). Wheel rays
// that hit anything else in the GROUND group (the terrain) are "off-road". The track registers its road
// body here; a WeakSet means disposed bodies drop out on their own.
import type { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";

const roadBodies = new WeakSet<object>();

export function markRoadBody(body: PhysicsBody): void {
  roadBodies.add(body);
}

export function isRoadBody(body: PhysicsBody | undefined): boolean {
  return body !== undefined && roadBodies.has(body);
}

export interface PavedRect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

const pavedAreas = new WeakMap<object, readonly PavedRect[]>();

/** Parts of a non-road body (the terrain) that are asphalt too (TerrainSpec.paved). */
export function markPavedAreas(body: PhysicsBody, rects: readonly PavedRect[]): void {
  if (rects.length) pavedAreas.set(body, rects);
}

/** A wheel ray hit at (x, z) on `body` is asphalt: the road ribbon, or a paved area of the terrain. */
export function isRoadHit(body: PhysicsBody | undefined, x: number, z: number): boolean {
  if (body === undefined) return false;
  if (roadBodies.has(body)) return true;
  const rects = pavedAreas.get(body);
  if (!rects) return false;
  for (const r of rects) if (x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ) return true;
  return false;
}
