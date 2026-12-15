// AirportGeometry: the pure geometry of Meridian International's buildings and props (docs/PLAN-v31-maps.md, map 10), one
// vertex-coloured flat-shaded triangle soup per drawn group (src/scenery/AirportRender.ts turns each into a mesh). No Babylon
// objects, no DOM. Heading convention as everywhere: 0 = +Z, + clockwise; a building's `halfWidth` runs across the heading,
// `halfDepth` along it, and its "front" is the +V face.
import { CONTAINER } from "../track/airportSolids";
import type { AirportAircraft, AirportBuilding, AirportContainers, AirportSpec } from "../maps/types";
import { Soup } from "./CityGeometry";
import type { V3 } from "./CityGeometry";
import { makeRng } from "./MeshData";

const dim = (c: V3, k: number): V3 => [c[0] * k, c[1] * k, c[2] * k];

/** Palette (linear-ish display colours). */
const C = {
  concrete: [0.62, 0.62, 0.6] as V3,
  concreteDark: [0.38, 0.38, 0.4] as V3,
  white: [0.88, 0.89, 0.9] as V3,
  glass: [0.17, 0.25, 0.33] as V3,
  glassLow: [0.12, 0.17, 0.22] as V3,
  steel: [0.5, 0.52, 0.55] as V3,
  roof: [0.55, 0.56, 0.57] as V3,
  hangar: [0.8, 0.82, 0.84] as V3,
  hangarStripe: [0.62, 0.2, 0.18] as V3,
  door: [0.2, 0.22, 0.26] as V3,
  shedBlue: [0.28, 0.4, 0.58] as V3,
  shedGreen: [0.3, 0.5, 0.4] as V3,
  yellow: [0.9, 0.72, 0.12] as V3,
  red: [0.7, 0.15, 0.1] as V3,
};

/** A world point on a building's frame: `u` across (to the right of the heading), `v` along it. */
function frame(x: number, z: number, heading: number): (u: number, v: number) => [number, number] {
  const c = Math.cos(heading);
  const s = Math.sin(heading);
  return (u, v) => [x + u * c + v * s, z - u * s + v * c];
}

/** Banded walls of a box (no roof): `bands` are [from y, to y, colour] stacked bottom to top. */
function walls(
  s: Soup,
  b: { x: number; z: number; heading: number; halfWidth: number; halfDepth: number },
  bands: [number, number, V3][],
): void {
  for (const [y0, y1, col] of bands) s.box(b.x, b.z, y0, y1, b.halfWidth, b.halfDepth, b.heading, col, false);
}

/** Vertical mullions (thin posts) along a face (`face` +1 = the +V front, -1 the back), every `pitch` metres. */
function mullions(s: Soup, b: AirportBuilding, face: 1 | -1, y0: number, y1: number, pitch: number, col: V3): void {
  const at = frame(b.x, b.z, b.heading);
  const n = Math.max(1, Math.floor((2 * b.halfWidth) / pitch));
  for (let k = 0; k <= n; k++) {
    const u = -b.halfWidth + (k * 2 * b.halfWidth) / n;
    const [x, z] = at(u, face * (b.halfDepth + 0.08));
    s.box(x, z, y0, y1, 0.18, 0.09, b.heading, col, false);
  }
}

/** A flat roof slab over a box with a low parapet round it, and a few roof plant boxes. */
function flatRoof(s: Soup, b: AirportBuilding, rng: () => number, plant: number, col: V3 = C.roof): void {
  const h = b.height;
  s.box(b.x, b.z, h, h + 0.5, b.halfWidth + 0.25, b.halfDepth + 0.25, b.heading, C.white, true);
  const at = frame(b.x, b.z, b.heading);
  for (let k = 0; k < plant; k++) {
    const u = (rng() * 2 - 1) * (b.halfWidth - 4);
    const v = (rng() * 2 - 1) * (b.halfDepth - 4);
    const [x, z] = at(u, v);
    s.box(
      x,
      z,
      h + 0.5,
      h + 0.5 + 1.4 + rng() * 1.6,
      1.5 + rng() * 2.5,
      1.2 + rng() * 2,
      b.heading,
      dim(col, 0.8 + rng() * 0.4),
      true,
    );
  }
}

function terminal(s: Soup, b: AirportBuilding): void {
  const rng = makeRng(0x7e6 + (b.seed ?? 0));
  const h = b.height;
  walls(s, b, [
    [0, 3.4, C.glassLow],
    [3.4, 5.2, C.concrete],
    [5.2, h - 4, C.glass],
    [h - 4, h, C.white],
  ]);
  for (const face of [1, -1] as const) {
    mullions(s, b, face, 5.2, h - 4, 6, C.steel);
    mullions(s, b, face, 0, 3.4, 4, C.steel);
  }
  flatRoof(s, b, rng, 30);
  // the departure canopy on the south (landside) face: a deep slab on columns
  const at = frame(b.x, b.z, b.heading);
  const [cx, cz] = at(0, -b.halfDepth - 7);
  s.box(cx, cz, 6.6, 7.4, b.halfWidth - 20, 7, b.heading, C.white, true);
  for (let u = -b.halfWidth + 24; u <= b.halfWidth - 24; u += 16) {
    const [px, pz] = at(u, -b.halfDepth - 12);
    s.box(px, pz, 0, 6.6, 0.4, 0.4, b.heading, C.steel, false);
  }
  // the wing towers: a slightly taller block at each end of the north face with the airport's lit-up name band
  for (const side of [-1, 1]) {
    // set 0.1 m proud of the north and end faces, so the tower's faces and the terminal walls are not one plane
    const [tx, tz] = at(side * (b.halfWidth - 24.9), b.halfDepth - 11.9);
    s.box(tx, tz, 0, h + 5, 25, 12, b.heading, C.white, true);
    s.box(tx, tz, h - 1, h + 5, 25.2, 12.2, b.heading, C.glass, false);
  }
}

function pier(s: Soup, b: AirportBuilding): void {
  const rng = makeRng(0x91e + (b.seed ?? 0));
  const h = b.height;
  walls(s, b, [
    [0, 2.2, C.concrete],
    [2.2, h - 1.8, C.glass],
    [h - 1.8, h, C.white],
  ]);
  for (const face of [1, -1] as const) mullions(s, b, face, 2.2, h - 1.8, 5, C.steel);
  flatRoof(s, b, rng, Math.round(b.halfWidth / 12), C.roof);
}

function hangar(s: Soup, b: AirportBuilding): void {
  const h = b.height;
  walls(s, b, [
    [0, 1.2, C.concreteDark],
    [1.2, h * 0.5, C.hangar],
    [h * 0.5, h * 0.5 + 0.5, C.hangarStripe],
    [h * 0.5 + 0.5, h, dim(C.hangar, 0.96)],
  ]);
  // corrugation: ribs along the two long faces and the ends
  const at = frame(b.x, b.z, b.heading);
  for (const face of [1, -1] as const) {
    const n = Math.floor((2 * b.halfWidth) / 4);
    for (let k = 0; k <= n; k++) {
      const [x, z] = at(-b.halfWidth + (k * 2 * b.halfWidth) / n, face * (b.halfDepth + 0.06));
      s.box(x, z, 1.2, h, 0.14, 0.06, b.heading, dim(C.hangar, 0.9), false);
    }
  }
  // the big door on the south (back) face: a dark panel with a frame and the track above it
  const dw = b.halfWidth * 0.8;
  const [dx, dz] = at(0, -b.halfDepth - 0.1);
  s.box(dx, dz, 0, h * 0.7, dw, 0.08, b.heading, C.door, false);
  s.box(dx, dz, h * 0.7, h * 0.7 + 0.6, dw + 0.6, 0.12, b.heading, C.steel, false);
  for (let k = -3; k <= 3; k++) {
    const [px, pz] = at((k * dw) / 3, -b.halfDepth - 0.18);
    s.box(px, pz, 0, h * 0.7, 0.18, 0.08, b.heading, C.steel, false);
  }
  // a shallow gable roof: ridge along the heading's across axis
  const y0 = h;
  const y1 = h + 2.6;
  const eaveU = b.halfWidth + 0.5;
  const eaveV = b.halfDepth + 0.5;
  const P = (u: number, v: number, y: number): V3 => {
    const [x, z] = at(u, v);
    return [x, y, z];
  };
  const fx = Math.sin(b.heading);
  const fz = Math.cos(b.heading);
  const rx = Math.cos(b.heading);
  const rz = -Math.sin(b.heading);
  const slope = 0.18;
  for (const side of [-1, 1]) {
    const n: V3 = [rx * 0 + fx * side * slope, 1, fz * side * slope];
    s.quad(
      P(-eaveU, side * eaveV, y0),
      P(-eaveU, 0, y1),
      P(eaveU, 0, y1),
      P(eaveU, side * eaveV, y0),
      n,
      dim(C.roof, 1.05),
    );
  }
  // gable ends (triangles) under the roof planes
  for (const su of [-1, 1]) {
    s.poly(
      [P(su * b.halfWidth, -b.halfDepth, y0), P(su * b.halfWidth, 0, y1 - 0.2), P(su * b.halfWidth, b.halfDepth, y0)],
      [rx * su, 0, rz * su],
      C.hangar,
    );
  }
}

function shed(s: Soup, b: AirportBuilding): void {
  const rng = makeRng(0x5ed + (b.seed ?? 0));
  const h = b.height;
  const col = (b.seed ?? 0) % 2 === 0 ? C.shedBlue : C.shedGreen;
  walls(s, b, [
    [0, 1, C.concreteDark],
    [1, h - 1.6, col],
    [h - 1.6, h, C.white],
  ]);
  // loading doors along the +V face
  const at = frame(b.x, b.z, b.heading);
  const n = Math.max(2, Math.floor(b.halfWidth / 6));
  for (let k = 0; k < n; k++) {
    const [x, z] = at(-b.halfWidth + ((k + 0.5) * 2 * b.halfWidth) / n, b.halfDepth + 0.06);
    s.box(x, z, 0.2, 4.2, 2.3, 0.06, b.heading, C.door, false);
  }
  flatRoof(s, b, rng, 8, C.roof);
}

function garage(s: Soup, b: AirportBuilding): void {
  const h = b.height;
  const decks = Math.floor(h / 3.2);
  for (let k = 0; k < decks; k++) {
    const y = k * 3.2;
    s.box(b.x, b.z, y, y + 0.7, b.halfWidth, b.halfDepth, b.heading, C.concrete, false);
    s.box(b.x, b.z, y + 0.7, y + 3.2, b.halfWidth - 0.1, b.halfDepth - 0.1, b.heading, C.concreteDark, false);
  }
  s.box(b.x, b.z, decks * 3.2, decks * 3.2 + 0.6, b.halfWidth, b.halfDepth, b.heading, C.concrete, true);
  // columns on the corners and a colour stripe
  s.box(b.x, b.z, h - 0.4, h + 1.2, b.halfWidth + 0.1, b.halfDepth + 0.1, b.heading, C.red, false);
}

/** The control tower: a tapering shaft, a flared glass cab with a white roof disc, a mast and a low base building. */
function tower(s: Soup, b: AirportBuilding): void {
  const { x, z } = b;
  s.box(x, z, 0, 8, b.halfWidth + 3, b.halfDepth + 3, b.heading, C.concrete, true);
  const lathe = (profile: [number, number][], col: V3, sides = 10): void => {
    for (let i = 0; i + 1 < profile.length; i++) {
      const [r0, y0] = profile[i]!;
      const [r1, y1] = profile[i + 1]!;
      for (let k = 0; k < sides; k++) {
        const a0 = (k / sides) * Math.PI * 2;
        const a1 = ((k + 1) / sides) * Math.PI * 2;
        const m = (a0 + a1) / 2;
        s.quad(
          [x + Math.sin(a0) * r0, y0, z + Math.cos(a0) * r0],
          [x + Math.sin(a0) * r1, y1, z + Math.cos(a0) * r1],
          [x + Math.sin(a1) * r1, y1, z + Math.cos(a1) * r1],
          [x + Math.sin(a1) * r0, y0, z + Math.cos(a1) * r0],
          [Math.sin(m), 0.12 * Math.sign(y1 - y0 || 1) * (r0 > r1 ? 1 : -1), Math.cos(m)],
          col,
        );
      }
    }
  };
  const top = b.height - 12;
  lathe(
    [
      [4.6, 8],
      [3.1, top],
    ],
    C.white,
  ); // the shaft
  lathe(
    [
      [3.1, top],
      [3.1, top + 0.8],
    ],
    C.concreteDark,
  );
  lathe(
    [
      [3.1, top + 0.8],
      [5.7, top + 4.2],
      [5.7, top + 8.2],
    ],
    C.glass,
    12,
  ); // the cab, flared
  lathe(
    [
      [5.7, top + 8.2],
      [6.3, top + 8.6],
      [6.3, top + 9.2],
      [0.2, top + 9.2],
    ],
    C.white,
    12,
  ); // the roof
  s.box(x, z, top + 9.2, top + 17, 0.18, 0.18, 0, C.steel, true); // the mast
  s.box(x, z, top + 13, top + 13.4, 1.6, 0.1, 0, C.red, true);
}

function fuel(s: Soup, b: AirportBuilding): void {
  const { x, z } = b;
  const r = b.halfWidth;
  const sides = 14;
  const wall = (r0: number, y0: number, r1: number, y1: number, col: V3): void => {
    for (let k = 0; k < sides; k++) {
      const a0 = (k / sides) * Math.PI * 2;
      const a1 = ((k + 1) / sides) * Math.PI * 2;
      const m = (a0 + a1) / 2;
      s.quad(
        [x + Math.sin(a0) * r0, y0, z + Math.cos(a0) * r0],
        [x + Math.sin(a0) * r1, y1, z + Math.cos(a0) * r1],
        [x + Math.sin(a1) * r1, y1, z + Math.cos(a1) * r1],
        [x + Math.sin(a1) * r0, y0, z + Math.cos(a1) * r0],
        [Math.sin(m), r1 < r0 ? 0.5 : 0, Math.cos(m)],
        col,
      );
    }
  };
  wall(r, 0, r, b.height - 1.5, [0.86, 0.86, 0.84]);
  wall(r, b.height - 1.5, r * 0.55, b.height, [0.8, 0.8, 0.78]);
  wall(r * 1.02, 0, r * 1.02, 0.6, C.concreteDark);
  // a catwalk ring and a ladder
  wall(r * 1.04, b.height - 2.2, r * 1.04, b.height - 2.0, C.steel);
  s.box(x + r * 1.02, z, 0.6, b.height - 2, 0.2, 0.5, 0, C.steel, false);
}

/** The terminal complex and the other buildings, by group. */
export function buildingGroups(spec: AirportSpec): Record<string, Soup> {
  const groups: Record<string, Soup> = {
    terminal: new Soup(),
    hangars: new Soup(),
    cargo: new Soup(),
    tower: new Soup(),
  };
  for (const b of spec.buildings) {
    switch (b.kind) {
      case "terminal":
        terminal(groups.terminal!, b);
        break;
      case "pier":
        pier(groups.terminal!, b);
        break;
      case "garage":
        garage(groups.terminal!, b);
        break;
      case "hangar":
        hangar(groups.hangars!, b);
        break;
      case "shed":
        shed(groups.cargo!, b);
        break;
      case "fuel":
        fuel(groups.cargo!, b);
        break;
      case "tower":
        tower(groups.tower!, b);
        break;
    }
  }
  return groups;
}

// ------------------------------------------------------------------------------------------------ aircraft stands

/** The jet bridge at each gate (an aircraft with a pier in front of its nose): a rotunda on the pier, a tube to the door,
 *  a cab at the aircraft and a drive column. */
export function jetBridges(spec: AirportSpec): Soup {
  const s = new Soup();
  const light: V3 = [0.78, 0.8, 0.82];
  const blue: V3 = [0.2, 0.36, 0.55];
  for (const a of spec.aircraft) {
    const sc = a.scale ?? 1;
    const fx = Math.sin(a.heading);
    const fz = Math.cos(a.heading);
    const rx = Math.cos(a.heading);
    const rz = -Math.sin(a.heading);
    const door: [number, number] = [a.x + fx * 21 * sc - rx * 3.6 * sc, a.z + fz * 21 * sc - rz * 3.6 * sc];
    // a pier directly ahead of the nose?
    const pier = spec.buildings.find(
      (b) =>
        b.kind === "pier" &&
        Math.abs(door[0] - b.x) < b.halfWidth &&
        Math.sign(b.z - door[1]) === Math.sign(fz) &&
        Math.abs(b.z - door[1]) < 60,
    );
    if (!pier) continue;
    const faceZ = pier.z + Math.sign(door[1] - pier.z) * pier.halfDepth;
    const rot: [number, number] = [door[0] - 5 * Math.sign(fz) * 0 + 7, faceZ + Math.sign(door[1] - pier.z) * 2.4];
    // the rotunda
    const sides = 10;
    for (let k = 0; k < sides; k++) {
      const a0 = (k / sides) * Math.PI * 2;
      const a1 = ((k + 1) / sides) * Math.PI * 2;
      const m = (a0 + a1) / 2;
      s.quad(
        [rot[0] + Math.sin(a0) * 2.4, 0, rot[1] + Math.cos(a0) * 2.4],
        [rot[0] + Math.sin(a0) * 2.4, 6.6, rot[1] + Math.cos(a0) * 2.4],
        [rot[0] + Math.sin(a1) * 2.4, 6.6, rot[1] + Math.cos(a1) * 2.4],
        [rot[0] + Math.sin(a1) * 2.4, 0, rot[1] + Math.cos(a1) * 2.4],
        [Math.sin(m), 0, Math.cos(m)],
        light,
      );
    }
    s.box(rot[0], rot[1], 6.6, 6.8, 2.5, 2.5, 0, C.steel, true);
    // the tube from the rotunda to the cab at the door
    const dx = door[0] - rot[0];
    const dz = door[1] - rot[1];
    const len = Math.hypot(dx, dz);
    const hd = Math.atan2(dx, dz);
    s.box((door[0] + rot[0]) / 2, (door[1] + rot[1]) / 2, 3.6, 6.4, 1.5, len / 2, hd, light, true, true);
    s.box((door[0] + rot[0]) / 2, (door[1] + rot[1]) / 2, 4.3, 5.4, 1.52, len / 2 - 0.5, hd, blue, false);
    // the cab and the drive column
    s.box(door[0], door[1], 3.4, 6.2, 1.7, 1.7, hd, light, true, true);
    s.box(door[0] - (dx / len) * 3, door[1] - (dz / len) * 3, 0, 3.6, 0.45, 0.45, hd, C.steel, false);
    s.box(door[0] - (dx / len) * 3, door[1] - (dz / len) * 3, 0, 0.55, 1.1, 0.35, hd, [0.1, 0.1, 0.11], true);
  }
  return s;
}

/** Ground equipment round the gates: baggage tractors with two carts, a fuel truck and a stair truck at every other stand. */
export function groundEquipment(spec: AirportSpec): Soup {
  const s = new Soup();
  const rng = makeRng(0xe9);
  const cart: V3 = [0.55, 0.58, 0.6];
  const tractor: V3 = [0.85, 0.65, 0.12];
  const truck: V3 = [0.8, 0.8, 0.78];
  const wheel: V3 = [0.07, 0.07, 0.08];
  let i = 0;
  for (const a of spec.aircraft) {
    if (!spec.buildings.some((b) => b.kind === "pier" && Math.abs(b.x - a.x) < b.halfWidth)) {
      i++;
      continue;
    }
    const sc = a.scale ?? 1;
    const fx = Math.sin(a.heading);
    const fz = Math.cos(a.heading);
    const rx = Math.cos(a.heading);
    const rz = -Math.sin(a.heading);
    const spot = (u: number, v: number): [number, number] => [
      a.x + rx * u * sc + fx * v * sc,
      a.z + rz * u * sc + fz * v * sc,
    ];
    // baggage train beside the forward hold (the right side)
    const [tx, tz] = spot(9.5, 10);
    s.box(tx, tz, 0.35, 1.5, 0.65, 1.2, a.heading, tractor, true);
    s.box(tx, tz - fz * 0.2, 1.5, 2.3, 0.62, 0.7, a.heading, C.glass, true);
    for (let k = 1; k <= 2; k++) {
      const [cx, cz] = spot(9.5, 10 - k * 3.6);
      s.box(cx, cz, 0.35, 1.0, 0.9, 1.6, a.heading, cart, true);
      s.box(cx, cz, 1.0, 2.0, 0.85, 1.44, a.heading, [0.3, 0.45, 0.62], true); // inset: clear of the airliner's faces
    }
    // a fuel truck under the wing on every other stand, a stair truck at the rear door on the others
    if (i % 2 === 0) {
      const [fx2, fz2] = spot(-14, -9);
      s.box(fx2, fz2, 0.5, 1.7, 1.1, 3.2, a.heading, truck, true);
      s.box(fx2, fz2, 1.7, 2.7, 1.0, 2.6, a.heading, [0.75, 0.75, 0.72], true);
    } else {
      const [sx, sz] = spot(5.6, -18);
      s.box(sx, sz, 0.4, 1.4, 1.0, 2.2, a.heading, truck, true);
      s.box(sx, sz, 1.4, 4.0, 0.9, 0.5, a.heading, C.steel, true);
    }
    // wheel chocks
    const [wx, wz] = spot(4.4, -4);
    s.box(wx, wz, 0, 0.25, 0.6, 0.25, a.heading, wheel, true);
    void rng;
    i++;
  }
  return s;
}

/** Shipping containers: blocks of columns with colour bands per tier on the perimeter and a coloured top. */
export function containerBlocks(blocks: readonly AirportContainers[]): Soup {
  const s = new Soup();
  const palette: V3[] = [
    [0.7, 0.2, 0.14],
    [0.14, 0.32, 0.6],
    [0.82, 0.55, 0.12],
    [0.18, 0.46, 0.34],
    [0.55, 0.57, 0.6],
    [0.45, 0.2, 0.4],
    [0.75, 0.75, 0.72],
  ];
  for (const b of blocks) {
    const rng = makeRng(0xc0 + (b.seed ?? 0) * 977);
    const at = frame(b.x, b.z, b.heading);
    const halfAlong = (b.cols * CONTAINER.length) / 2;
    const halfAcross = (b.rows * CONTAINER.width) / 2;
    const col = (): V3 => dim(palette[Math.floor(rng() * palette.length)]!, 0.85 + rng() * 0.25);
    for (let r = 0; r < b.rows; r++) {
      for (let c = 0; c < b.cols; c++) {
        const u = -halfAcross + (r + 0.5) * CONTAINER.width;
        const v = -halfAlong + (c + 0.5) * CONTAINER.length;
        const perimeter = r === 0 || r === b.rows - 1 || c === 0 || c === b.cols - 1;
        const [x, z] = at(u, v);
        const hu = CONTAINER.width / 2 - 0.04;
        const hv = CONTAINER.length / 2 - 0.05;
        if (perimeter) {
          for (let t = 0; t < b.tiers; t++)
            s.box(
              x,
              z,
              t * CONTAINER.height,
              (t + 1) * CONTAINER.height - 0.02,
              hu,
              hv,
              b.heading,
              col(),
              t === b.tiers - 1,
            );
        } else {
          s.box(
            x,
            z,
            b.tiers * CONTAINER.height - CONTAINER.height,
            b.tiers * CONTAINER.height,
            hu,
            hv,
            b.heading,
            col(),
            true,
          );
        }
      }
    }
  }
  return s;
}

/** Apron floodlight masts and their lamp heads. */
export function masts(spec: AirportSpec): Soup {
  const s = new Soup();
  for (const [x, z, h] of spec.masts) {
    s.box(x, z, 0, h, 0.32, 0.32, 0, C.steel, true);
    s.box(x, z, h - 0.4, h + 0.4, 3.2, 0.4, 0, C.steel, true);
    for (let k = -2; k <= 2; k++)
      s.box(x + k * 1.2, z + 0.45, h - 0.5, h + 0.4, 0.45, 0.12, 0, [0.82, 0.82, 0.78], true);
  }
  return s;
}

/** The perimeter fence: posts every 9 m and three rails, along a closed polyline. */
export function fence(polyline: readonly [number, number][]): Soup {
  const s = new Soup();
  const post: V3 = [0.4, 0.42, 0.45];
  for (let i = 0; i < polyline.length; i++) {
    const a = polyline[i]!;
    const b = polyline[(i + 1) % polyline.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const h = Math.atan2(b[0] - a[0], b[1] - a[1]);
    for (const y of [0.4, 1.1, 1.8])
      s.box((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, y, y + 0.06, 0.04, len / 2, h, post, true);
    const n = Math.floor(len / 9);
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      s.box(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, 0, 2.2, 0.07, 0.07, h, post, true);
    }
    // barbed-wire arm on top
    s.box((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 2.2, 2.26, 0.3, len / 2, h, post, true);
  }
  return s;
}

/** A small light box (emissive when lit): runway and taxiway edge lights and threshold lights. */
export function lightBoxes(spec: AirportSpec): Soup {
  const s = new Soup();
  const WHITE_L: V3 = [1, 1, 0.9];
  const BLUE_L: V3 = [0.2, 0.35, 1];
  const GREEN_L: V3 = [0.2, 1, 0.35];
  const RED_L: V3 = [1, 0.2, 0.15];
  const lamp = (x: number, z: number, col: V3): void => s.box(x, z, 0, 0.38, 0.2, 0.2, 0, col, true);
  for (const r of spec.runways) {
    if (!r.edgeLights) continue;
    const dx = r.x1 - r.x0;
    const dz = r.z1 - r.z0;
    const len = Math.hypot(dx, dz);
    const ux = dx / len;
    const uz = dz / len;
    const rx = uz; // the runway's right
    const rz = -ux;
    for (let d = 0; d <= len; d += 60) {
      for (const side of [-1, 1])
        lamp(r.x0 + ux * d + rx * side * (r.width / 2 + 0.6), r.z0 + uz * d + rz * side * (r.width / 2 + 0.6), WHITE_L);
    }
    for (let k = -8; k <= 8; k++) {
      lamp(r.x0 - ux * 0.8 + rx * k * 2.6, r.z0 - uz * 0.8 + rz * k * 2.6, GREEN_L);
      lamp(r.x1 + ux * 0.8 + rx * k * 2.6, r.z1 + uz * 0.8 + rz * k * 2.6, RED_L);
    }
  }
  for (const t of spec.taxiways) {
    if (!t.edgeLights) continue;
    for (let i = 0; i + 1 < t.points.length; i++) {
      const a = t.points[i]!;
      const b = t.points[i + 1]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const ux = (b[0] - a[0]) / len;
      const uz = (b[1] - a[1]) / len;
      for (let d = 0; d <= len; d += 45)
        for (const side of [-1, 1])
          lamp(
            a[0] + ux * d + uz * side * (t.width / 2 + 0.5),
            a[1] + uz * d - ux * side * (t.width / 2 + 0.5),
            BLUE_L,
          );
    }
  }
  return s;
}

/** The red stop-bar lights of a crossing: a row of lamps across the road on each side of the taxiway. */
export function stopBarLights(spec: AirportSpec): Soup {
  const s = new Soup();
  const red: V3 = [1, 0.12, 0.08];
  for (const c of spec.crossings) {
    const ex = Math.cos(c.heading + Math.PI / 2);
    const ez = -Math.sin(c.heading + Math.PI / 2);
    // along the road (perpendicular to the taxiway)
    const roadX = Math.sin(c.heading + Math.PI / 2);
    const roadZ = Math.cos(c.heading + Math.PI / 2);
    void ex;
    void ez;
    const tx = Math.sin(c.heading);
    const tz = Math.cos(c.heading);
    for (const side of [-1, 1]) {
      const bx = c.x + roadX * side * 23.5;
      const bz = c.z + roadZ * side * 23.5;
      for (let k = -c.halfWidth; k <= c.halfWidth; k += 1.8)
        s.box(bx + tx * k, bz + tz * k, 0, 0.3, 0.17, 0.17, 0, red, true);
      // a post with a sign on the verge
      const px = bx + tx * (c.halfWidth + 3);
      const pz = bz + tz * (c.halfWidth + 3);
      s.box(px, pz, 0, 2.6, 0.08, 0.08, 0, C.steel, true);
      s.box(px, pz, 2.6, 3.8, 0.7, 0.06, c.heading + Math.PI / 2, [0.85, 0.12, 0.1], true);
    }
  }
  return s;
}

/** Items of the airport for the draw-distance model and the budget check: groups with their centre, radius and mesh count. */
export function airportAircraftOf(spec: AirportSpec): AirportAircraft[] {
  return spec.aircraft;
}
