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

interface Paved {
  rects: readonly PavedRect[];
  holes: readonly PavedRect[];
}

const pavedAreas = new WeakMap<object, Paved>();

/** Parts of a non-road body (the terrain) that are asphalt too (TerrainSpec.paved): inside a rect and not inside a
 *  hole (a city's parks are holes in its paved terrain square). */
export function markPavedAreas(body: PhysicsBody, rects: readonly PavedRect[], holes: readonly PavedRect[] = []): void {
  if (rects.length) pavedAreas.set(body, { rects, holes });
}

const inside = (r: PavedRect, x: number, z: number): boolean => x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ;

/** A wheel ray hit at (x, z) on `body` is asphalt: the road ribbon, or a paved area of the terrain (minus its holes). */
export function isRoadHit(body: PhysicsBody | undefined, x: number, z: number): boolean {
  if (body === undefined) return false;
  if (roadBodies.has(body)) return true;
  const paved = pavedAreas.get(body);
  if (!paved) return false;
  let hit = false;
  for (const r of paved.rects)
    if (inside(r, x, z)) {
      hit = true;
      break;
    }
  if (!hit) return false;
  for (const h of paved.holes) if (inside(h, x, z)) return false;
  return true;
}

const rampBodies = new WeakSet<object>();

/** Jump ramps (src/track/Ramps.ts): road bodies a car can take off from. A car whose last grounded wheels were on a
 *  ramp body gets the ramp landing grace (TUNING.car.air). Ramp bodies are marked as road too. */
export function markRampBody(body: PhysicsBody): void {
  roadBodies.add(body);
  rampBodies.add(body);
}

export function isRampBody(body: PhysicsBody | undefined): boolean {
  return body !== undefined && rampBodies.has(body);
}
