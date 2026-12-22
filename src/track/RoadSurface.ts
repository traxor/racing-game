// RoadSurface: which physics bodies are asphalt (the road ribbon, including bridge decks). Wheel rays
// that hit anything else in the GROUND group (the terrain) are "off-road". The track registers its road
// body here; a WeakSet means disposed bodies drop out on their own.
import type { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import type { RoadSurfaceKind } from "../maps/types";

/** What a wheel ray hit: asphalt, the ploughed ice lane, wet asphalt or a puddle range (v31 WP5), or off-road (terrain, snow,
 *  the lake's ice sheet). */
export type WheelSurface = "asphalt" | "ice" | "wet" | "puddle" | "offroad";

const roadBodies = new WeakSet<object>();
const iceBodies = new WeakSet<object>();
const iceSheetBodies = new WeakSet<object>();
const wetBodies = new WeakSet<object>();
const puddleBodies = new WeakSet<object>();

export function markRoadBody(body: PhysicsBody): void {
  roadBodies.add(body);
}

/** A road ribbon run of surface `kind` (docs/PLAN-v8-snow.md WP1): asphalt = markRoadBody, ice = the ploughed ice lane. */
export function markSurfaceBody(body: PhysicsBody, kind: RoadSurfaceKind): void {
  if (kind === "ice") iceBodies.add(body);
  else if (kind === "wet") wetBodies.add(body);
  else if (kind === "puddle") puddleBodies.add(body);
  else roadBodies.add(body);
}

/** The lake's ice sheet (src/track/IceSheet.ts): snow over ice, off-road for the wheels, but skid marks and audio know it is ice. */
export function markIceSheetBody(body: PhysicsBody): void {
  iceSheetBodies.add(body);
}

export function isIceSheetBody(body: PhysicsBody | undefined): boolean {
  return body !== undefined && iceSheetBodies.has(body);
}

/** The ploughed ice lane (an ice run of the road ribbon). */
export function isIceBody(body: PhysicsBody | undefined): boolean {
  return body !== undefined && iceBodies.has(body);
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

const inside = (r: PavedRect, x: number, z: number): boolean =>
  x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ;

/** The surface under a wheel ray hit at (x, z) on `body`. O(1): WeakSet lookups, then the paved rects of the terrain. */
export function surfaceOfHit(body: PhysicsBody | undefined, x: number, z: number): WheelSurface {
  if (body === undefined) return "offroad";
  if (roadBodies.has(body)) return "asphalt";
  if (iceBodies.has(body)) return "ice";
  if (puddleBodies.has(body)) return "puddle";
  if (wetBodies.has(body)) return "wet";
  return pavedHit(body, x, z) ? "asphalt" : "offroad";
}

/** A wheel ray hit at (x, z) on `body` is road (asphalt or the ice lane), not off-road. */
export function isRoadHit(body: PhysicsBody | undefined, x: number, z: number): boolean {
  return surfaceOfHit(body, x, z) !== "offroad";
}

/** (x, z) is in a paved area of the terrain body (minus its holes). */
function pavedHit(body: PhysicsBody, x: number, z: number): boolean {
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

const solidBodies = new WeakSet<object>();

/** Ground that is one solid convex shape (CollisionGroup.SOLID: jump ramps, moving bridge decks): no seams, so the ground guard leaves it to Havok. */
export function markSolidGround(body: PhysicsBody): void {
  solidBodies.add(body);
}

export function isSolidGround(body: PhysicsBody | undefined): boolean {
  return body !== undefined && solidBodies.has(body);
}

const rampBodies = new WeakSet<object>();

/** Jump ramps (src/track/Ramps.ts): road bodies a car can take off from. A car whose last grounded wheels were on a
 *  ramp body gets the ramp landing grace (TUNING.car.air). Ramp bodies are marked as road too. */
export function markRampBody(body: PhysicsBody): void {
  roadBodies.add(body);
  rampBodies.add(body);
  solidBodies.add(body);
}

export function isRampBody(body: PhysicsBody | undefined): boolean {
  return body !== undefined && rampBodies.has(body);
}
