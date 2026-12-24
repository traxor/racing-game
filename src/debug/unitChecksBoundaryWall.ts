// unit: boundary wall placement (track/boundaryWall.ts): the road-facing face of every wall piece sits on the contour,
// a piece backed by a building slides out to the facade and never past it, a piece with an unbacked sample does not
// move, and steps between pieces are closed (a car-sized flood fill from the road never gets out).
import { orientedBoxDistance } from "../track/City";
import { placeWall } from "../track/boundaryWall";
import type { WallBuilding, WallPiece } from "../track/boundaryWall";
import { computeBoundary } from "../track/Boundary";
import type { BoundaryContour, BoundarySource } from "../track/Boundary";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const T = 1.6;
const CX = 50;
const CZ = 30;
/** Road rectangle 100 x 60 centred (50, 30), CCW or CW. */
const outer = (cw: boolean): BoundaryContour => {
  const pts = [
    { x: 0, z: 0 },
    { x: 100, z: 0 },
    { x: 100, z: 60 },
    { x: 0, z: 60 },
  ];
  return cw ? pts.reverse() : pts;
};
const island = (cw: boolean): BoundaryContour => {
  const pts = [
    { x: 45, z: 25 },
    { x: 55, z: 25 },
    { x: 55, z: 35 },
    { x: 45, z: 35 },
  ];
  return cw ? pts.reverse() : pts;
};
/** > 0 outside the rectangle and inside the island. */
const blocked = (x: number, z: number): number => Math.max(Math.max(Math.abs(x - CX) - 50, Math.abs(z - CZ) - 30), 5 - Math.max(Math.abs(x - CX), Math.abs(z - CZ)));

/** Face points (the road-facing side, 1 m apart) of a non-connector piece. */
function faceSamples(p: WallPiece): [number, number][] {
  const out: [number, number][] = [];
  const n = Math.max(1, Math.round(p.length));
  for (let k = 0; k <= n; k++) {
    const t = -p.length / 2 + (k / n) * p.length;
    out.push([p.cx + p.dx * t - (p.nx * T) / 2, p.cz + p.dz * t - (p.nz * T) / 2]);
  }
  return out;
}

// a 44 x 20 building behind the top edge (z = 60): its facade is at z = 62, x 23..67
const BUILDING: WallBuilding = { x: 45, z: 72, halfWidth: 22, halfDepth: 10, heading: 0 };

function closed(pieces: readonly WallPiece[], buildings: readonly WallBuilding[]): { reached: number; leaks: number } {
  const CELL = 0.5;
  const INFL = 0.95;
  const X0 = -20;
  const Z0 = -20;
  const W = 140;
  const H = 120;
  const NX = W / CELL;
  const NZ = H / CELL;
  const occ = new Uint8Array(NX * NZ);
  const mark = (x: number, z: number, ha: number, hl: number, c: number, s: number): void => {
    const r = Math.hypot(ha, hl);
    for (let iz = Math.floor((z - r - Z0) / CELL); iz <= Math.floor((z + r - Z0) / CELL); iz++)
      for (let ix = Math.floor((x - r - X0) / CELL); ix <= Math.floor((x + r - X0) / CELL); ix++) {
        if (ix < 0 || iz < 0 || ix >= NX || iz >= NZ) continue;
        const px = X0 + (ix + 0.5) * CELL - x;
        const pz = Z0 + (iz + 0.5) * CELL - z;
        if (Math.abs(px * c - pz * s) <= ha && Math.abs(px * s + pz * c) <= hl) occ[iz * NX + ix] = 1;
      }
  };
  for (const p of pieces) mark(p.cx, p.cz, T / 2 + INFL, p.length / 2 + 0.2 + INFL, p.dz, p.dx);
  for (const b of buildings) mark(b.x, b.z, b.halfWidth + INFL, b.halfDepth + INFL, Math.cos(b.heading), Math.sin(b.heading));
  const seen = new Uint8Array(NX * NZ);
  const start = Math.floor((10 - Z0) / CELL) * NX + Math.floor((10 - X0) / CELL);
  const stack = [start];
  seen[start] = 1;
  let reached = 0;
  let leaks = 0;
  while (stack.length) {
    const k = stack.pop()!;
    reached++;
    const ix = k % NX;
    const iz = (k - ix) / NX;
    if (ix === 0 || iz === 0 || ix === NX - 1 || iz === NZ - 1) leaks++;
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const jx = ix + dx;
      const jz = iz + dz;
      if (jx < 0 || jz < 0 || jx >= NX || jz >= NZ) continue;
      const j = jz * NX + jx;
      if (seen[j] || occ[j]) continue;
      seen[j] = 1;
      stack.push(j);
    }
  }
  return { reached, leaks };
}

function wallChecks(r: UnitRecorder): void {
  const base = { thickness: T, piece: 8, minPiece: 1, outward: blocked };
  for (const cw of [false, true]) {
    const tag = cw ? "clockwise" : "counter-clockwise";
    // --- no buildings: the face is on the contour, for the outer loop and an island, either winding
    const pieces = placeWall([outer(cw), island(cw)], base);
    r.eq(`wall ${tag}: only the 8 corners get connectors without buildings`, pieces.filter((p) => p.connector).length, 8);
    let worstOuter = 0;
    let worstIsland = 0;
    for (const p of pieces) {
      if (p.connector) continue;
      r.near(`wall ${tag}: offset is half the thickness`, p.offset, T / 2);
      for (const [x, z] of faceSamples(p)) {
        const cheb = Math.max(Math.abs(x - CX), Math.abs(z - CZ));
        if (p.contour === 0) worstOuter = Math.max(worstOuter, Math.min(Math.abs(Math.abs(x - CX) - 50), Math.abs(Math.abs(z - CZ) - 30)));
        else worstIsland = Math.max(worstIsland, Math.abs(cheb - 5));
      }
    }
    r.ok(`wall ${tag}: outer face on the contour (worst ${worstOuter.toFixed(3)} m)`, worstOuter < 1e-6);
    r.ok(`wall ${tag}: island face on the contour, wall inside the island (worst ${worstIsland.toFixed(3)} m)`, worstIsland < 1e-6);
    // the wall boxes are outside the road region of the outer loop and inside the island
    const out = pieces.filter((p) => !p.connector && p.contour === 0).every((p) => blocked(p.cx, p.cz) > 0);
    const isl = pieces.filter((p) => !p.connector && p.contour === 1).every((p) => blocked(p.cx, p.cz) > 0);
    r.ok(`wall ${tag}: every piece centre is on the blocked side`, out && isl);
    r.ok(`wall ${tag}: closed without buildings`, closed(pieces, []).leaks === 0);

    // --- a building behind the top edge
    const withB = placeWall([outer(cw), island(cw)], { ...base, buildings: [BUILDING] });
    const top = withB.filter((p) => !p.connector && p.contour === 0 && Math.abs(p.nz) > 0.9 && p.cz > 55);
    let past = 0;
    let gapMax = 0;
    let unbackedMoved = 0;
    for (const p of withB) {
      if (p.connector) continue;
      for (const [x, z] of faceSamples(p)) {
        const d = orientedBoxDistance(x, z, BUILDING.x, BUILDING.z, BUILDING.halfWidth, BUILDING.halfDepth, BUILDING.heading);
        if (d < -1e-9) past++;
      }
    }
    for (const p of top) {
      const xs = faceSamples(p).map((s) => s[0]);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      if (minX >= 24 && maxX <= 66) gapMax = Math.max(gapMax, 62 - (p.cz - (p.nz * T) / 2));
      // a piece with a sample whose distance to the building is >= 2.5 (x < 21.5 or x > 68.5) must not move
      if ((minX < 21.4 || maxX > 68.6) && Math.abs(p.offset - T / 2) > 1e-9) unbackedMoved++;
    }
    r.eq(`wall ${tag}: no face sample inside the building`, past, 0);
    r.ok(`wall ${tag}: backed face reaches the facade (worst gap ${gapMax.toFixed(3)} m)`, gapMax <= 0.06 && top.length > 0);
    r.eq(`wall ${tag}: a piece with an unbacked sample does not move`, unbackedMoved, 0);
    r.ok(`wall ${tag}: steps get connectors`, withB.some((p) => p.connector));
    const cl = closed(withB, [BUILDING]);
    r.ok(`wall ${tag}: closed with a stepped wall (${cl.reached} cells, ${cl.leaks} leaks)`, cl.leaks === 0 && cl.reached > 1000);
    // a car-sized flood must not pass between a step: every connector joins two pieces' centre lines
    const bridges = withB.filter((p) => p.connector).every((p) => p.length > 0.5);
    r.ok(`wall ${tag}: connectors span real steps`, bridges);
  }
  // a blockade next to a sample keeps the piece in place
  const blockaded = placeWall([outer(false)], {
    ...base,
    buildings: [BUILDING],
    blockades: [{ x0: 40, z0: 60, x1: 50, z1: 60 }],
  });
  const near = blockaded.filter((p) => !p.connector && p.cz > 55 && p.cx + p.length / 2 > 40 && p.cx - p.length / 2 < 50);
  r.ok("wall: a piece next to a blockade does not move", near.length > 0 && near.every((p) => Math.abs(p.offset - T / 2) < 1e-9));
}

/** A road that runs along the edge of the terrain square: the wall closes on the last ground, not past it. */
function edgeChecks(r: UnitRecorder): void {
  for (const size of [400, 1700, 402]) {
    const half = size / 2;
    // a ring road 10 m wide whose east side runs 6 m from the edge of the map, walled off 20 m from the road
    const src: BoundarySource = {
      size,
      distanceToRoad: (x, z) => Math.abs(Math.max(Math.abs(x) - (half - 6), Math.abs(z) - half / 2)) - 5,
    };
    const contours = computeBoundary(src, 20);
    const reach = Math.max(...contours.flat().map((p) => Math.max(Math.abs(p.x), Math.abs(p.z))));
    r.ok(`edge, ${size} m map: there is a wall`, contours.length > 0);
    r.ok(`edge, ${size} m map: no wall past the ground`, reach <= half, reach.toFixed(2), `<= ${half}`);
    r.ok(`edge, ${size} m map: ... and none far inside it`, reach > half - 8, reach.toFixed(2), `> ${half - 8}`);
    r.ok(
      `edge, ${size} m map: the coarse pass gives the same wall`,
      JSON.stringify(computeBoundary(src, 20, false)) === JSON.stringify(contours),
    );
  }
}

export function boundaryWallSuites(): UnitSuite[] {
  return [
    { name: "unit: boundary wall placement (face on the contour, facade slide, closed steps)", run: wallChecks },
    { name: "unit: boundary wall at the edge of the map stands on the ground", run: edgeChecks },
  ];
}
