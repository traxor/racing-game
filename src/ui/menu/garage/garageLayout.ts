// Garage layout (pure data and maths): the room's size, what must stay clear for the camera, the baked occlusion and
// the lists that both the textures and the meshes read (pegboard tools, floor features), so they line up.
import { CAMERA_BOX } from "./garageCamera";

/** The room, metres: floor y = 0, the turntable at the origin, the camera looks toward -z. */
export const ROOM = {
  x0: -8.2,
  x1: 8.2,
  z0: -7.2,
  z1: 15.2,
  h: 5.9,
  /** Turntable: top height and radius. */
  tableTop: 0.1,
  tableR: 3.05,
} as const;

/** Space kept free around the camera's box (the camera stays inside CAMERA_BOX). */
export const CAMERA_CLEAR = 0.5;

/** True when a box (min / max corners) comes within CAMERA_CLEAR of the camera's box. */
export function intrudesCameraBox(
  min: readonly [number, number, number],
  max: readonly [number, number, number],
): boolean {
  const b = CAMERA_BOX;
  const c = CAMERA_CLEAR;
  return (
    max[0] > b.minX - c &&
    min[0] < b.maxX + c &&
    max[1] > b.minY - c &&
    min[1] < b.maxY + c &&
    max[2] > b.minZ - c &&
    min[2] < b.maxZ + c
  );
}

/** A soft dark or bright patch baked into vertex colours: centre, radius, strength (negative = darker). */
export interface Blob {
  x: number;
  y: number;
  z: number;
  r: number;
  k: number;
}

const WALL_FALLOFF = 0.7;

/** Baked occlusion + lamp glow for a world position: walls, floor and ceiling darken near their meeting lines. */
export function makeRoomAo(blobs: readonly Blob[]): (x: number, y: number, z: number) => number {
  const { x0, x1, z0, z1, h } = ROOM;
  return (x, y, z) => {
    let k = 1;
    // the planes meet: a corner is darker than the middle of a wall
    const dx = Math.min(x - x0, x1 - x);
    const dz = Math.min(z - z0, z1 - z);
    k *= 1 - 0.34 * Math.exp(-Math.max(0, dx) / WALL_FALLOFF);
    k *= 1 - 0.34 * Math.exp(-Math.max(0, dz) / WALL_FALLOFF);
    k *= 1 - 0.3 * Math.exp(-Math.max(0, y) / 0.35);
    k *= 1 - 0.3 * Math.exp(-Math.max(0, h - y) / 0.7);
    k *= 1 - 0.4 * Math.pow(Math.min(1, Math.max(0, y) / h), 1.4); // light falls off towards the ceiling
    for (const b of blobs) {
      const d = Math.hypot(x - b.x, y - b.y, z - b.z) / b.r;
      if (d < 2.5) k *= 1 + b.k * Math.exp(-d * d * 1.6);
    }
    return Math.max(0.18, k);
  };
}

/** A tool hanging on a pegboard: type, centre in board centimetres (x right, y up from the board's bottom-left), turn (rad). */
export interface PegTool {
  kind: "spanner" | "hammer" | "screwdriver" | "ratchet" | "pliers" | "mallet" | "saw" | "tape";
  x: number;
  y: number;
  rot: number;
  /** Length, cm. */
  len: number;
}

/** The pegboard's size, centimetres; the same board is mounted twice. */
export const PEGBOARD = { w: 220, h: 120 } as const;

export const PEG_TOOLS: readonly PegTool[] = [
  // row of spanners (open ends), graded
  ...[0, 1, 2, 3, 4, 5, 6].map((i): PegTool => ({
    kind: "spanner",
    x: 14 + i * 9.5,
    y: 88,
    rot: Math.PI / 2,
    len: 30 - i * 2.4,
  })),
  { kind: "hammer", x: 92, y: 80, rot: 0.05, len: 34 },
  { kind: "mallet", x: 115, y: 82, rot: -0.04, len: 32 },
  { kind: "hammer", x: 136, y: 79, rot: 0.02, len: 28 },
  { kind: "saw", x: 176, y: 84, rot: 0.0, len: 40 },
  { kind: "tape", x: 206, y: 94, rot: 0, len: 12 },
  // screwdrivers
  ...[0, 1, 2, 3, 4, 5].map((i): PegTool => ({
    kind: "screwdriver",
    x: 16 + i * 7.5,
    y: 40,
    rot: Math.PI / 2,
    len: 22 - (i % 3) * 3,
  })),
  // ratchets and pliers
  { kind: "ratchet", x: 78, y: 40, rot: 0.1, len: 26 },
  { kind: "ratchet", x: 106, y: 40, rot: -0.1, len: 22 },
  { kind: "pliers", x: 132, y: 38, rot: 0.05, len: 20 },
  { kind: "pliers", x: 154, y: 38, rot: -0.05, len: 18 },
  { kind: "spanner", x: 182, y: 40, rot: 0.4, len: 28 },
  { kind: "spanner", x: 198, y: 40, rot: 0.4, len: 24 },
];

// ---------------------------------------------------------------- floor footprints of the props

export type WallName = "back" | "left" | "right" | "front";

/** World x / z of a point given on a wall: `along` the wall's anchor, `lx` to the right as the camera sees it, `d` out of the wall. */
export function wallPoint(wall: WallName, along: number, lx: number, d: number): [number, number] {
  const { x0, x1, z0, z1 } = ROOM;
  switch (wall) {
    case "back":
      return [along - lx, z0 + d];
    case "left":
      return [x0 + d, along + lx];
    case "right":
      return [x1 - d, along - lx];
    default:
      return [along + lx, z1 - d];
  }
}

export interface Footprint {
  name: string;
  /** World rectangle on the floor. */
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  /** How dark the contact shadow under it is, 0..1. */
  ao: number;
}

function foot(
  name: string,
  wall: WallName,
  along: number,
  lx0: number,
  lx1: number,
  d0: number,
  d1: number,
  ao = 0.5,
): Footprint {
  const a = wallPoint(wall, along, lx0, d0);
  const b = wallPoint(wall, along, lx1, d1);
  return {
    name,
    x0: Math.min(a[0], b[0]),
    z0: Math.min(a[1], b[1]),
    x1: Math.max(a[0], b[0]),
    z1: Math.max(a[1], b[1]),
    ao,
  };
}

/** Every prop that stands on the floor, as the rectangle it covers: the floor's contact shadows come from this list and
 *  so cannot drift from the props (garageProps places them at the same numbers). */
export const FOOTPRINTS: readonly Footprint[] = [
  ...[-6.4, -3.0, 3.0, 6.4].map((x, i) => foot(`rack ${i}`, "back", x, -1.1, 1.1, 0, 0.8)),
  foot("mine pallet", "back", 0, -1.55, -0.65, 0.3, 0.9),
  foot("missile trolley", "back", 0, -1.0, 1.0, 0.65, 1.15),
  foot("chain coil", "back", 0, 0.5, 1.3, 0.4, 1.1),
  foot("tool trolley", "back", -4.7, -0.5, 0.5, 1.4, 2.0),
  foot("engine back", "back", 4.8, -0.5, 0.5, 1.4, 2.4),
  foot("tyres back", "back", 4.8, -1.85, -1.15, 0.95, 1.65),
  foot("chest L1", "left", 2.4, -0.9, 0.1, 0.2, 0.7),
  foot("chest L2", "left", 2.4, 0.35, 1.05, 0.2, 0.7),
  foot("tyres L1", "left", 7.4, -0.85, 0.7, 0.15, 0.85),
  foot("engine L", "left", 9.3, -0.5, 0.5, 0.5, 1.2),
  foot("jack L", "left", 9.3, 1.0, 2.4, 0.9, 1.9),
  foot("drums L", "left", 11.4, -1.35, 1.25, 0.1, 0.8),
  foot("tyres L2", "left", 13.2, -0.35, 1.2, 0.15, 0.85),
  foot("bench", "right", -3.3, -2.2, 2.2, 0, 0.72),
  foot("compressor", "right", 1.5, -1.8, -0.8, 0.3, 0.95),
  foot("chest R1", "right", 1.5, -0.55, 0.55, 0.2, 0.7),
  foot("chest R2", "right", 1.5, 0.95, 1.65, 0.2, 0.7),
  foot("drums R", "right", 5.6, -1.0, 0.8, 0.25, 0.95),
  foot("cans R", "right", 9.6, -0.5, 0.5, 0.4, 1.1),
  foot("rack R", "right", 12.8, -1.2, 1.2, 0, 0.6),
  foot("rack F1", "front", -0.5, -1.1, 1.1, 0.1, 0.8),
  foot("rack F2", "front", 2.2, -1.1, 1.1, 0.1, 0.8),
];

/** Names of the footprints that come within CAMERA_CLEAR of the camera's box (empty when the room is fine). */
export function cameraBoxViolations(): string[] {
  const out: string[] = [];
  for (const f of FOOTPRINTS) {
    // a prop is at most 2.4 m tall and the box starts at 0.9 m: the height only matters through the box's own y range
    if (intrudesCameraBox([f.x0, 0, f.z0], [f.x1, 2.4, f.z1])) out.push(f.name);
  }
  return out;
}
