// Boundary wall vs facade gaps and closure, before (old placement: boxes centred on the contour) and after
// (track/boundaryWall.ts placeWall).
//   node scripts/run-ts.mjs scripts/probes/wallGap.ts <mapId> [closure]
// Gap histogram: 1 m samples of the wall's road-facing face within 9 m of the road on dry ground that are backed only by
// a building (a building within 3.5 m, no blockade within 1.5 m); the gap is the distance face -> facade.
// `closure`: rasterises wall boxes and buildings (inflated by the car half-width 0.95 m) on a 0.5 m grid and floods from
// the road; the count of cells reached beyond the wall must be 0.
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../../src/core/Physics";
import { runSync } from "../../src/core/slicing";
import { getMap } from "../../src/maps";
import { orientedBoxDistance } from "../../src/track/City";
import { FacadeIndex, placeWall } from "../../src/track/boundaryWall";
import type { WallPiece } from "../../src/track/boundaryWall";
import { prepareTrack, Track } from "../../src/track/Track";

const T = 1.6;

function oldPieces(contours: readonly { x: number; z: number }[][], outward: (x: number, z: number) => number): WallPiece[] {
  const out: WallPiece[] = [];
  for (const [ci, c] of contours.entries())
    for (let i = 0; i < c.length; i++) {
      const a = c[i]!;
      const b = c[(i + 1) % c.length]!;
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      if (len < 1e-3) continue;
      const dx = (b.x - a.x) / len;
      const dz = (b.z - a.z) / len;
      const n = Math.max(1, Math.ceil(len / 8));
      // outward normal only for the face measurement
      const mx = (a.x + b.x) / 2;
      const mz = (a.z + b.z) / 2;
      const s = outward(mx - dz * 1.5, mz + dx * 1.5) >= outward(mx + dz * 1.5, mz - dx * 1.5) ? 1 : -1;
      for (let k = 0; k < n; k++) {
        const tm = ((k + 0.5) / n) * len;
        out.push({ cx: a.x + dx * tm, cz: a.z + dz * tm, dx, dz, length: len / n, offset: 0, connector: false, nx: -dz * s, nz: dx * s, contour: ci });
      }
    }
  return out;
}

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }) {
  const map = getMap(args[0] ?? "stockholm")!;
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  const prep = runSync(prepareTrack(map));
  const track = new Track(scene, map, { lite: true }, prep);
  const city = prep.city;
  const buildings = city?.buildings ?? [];
  const blockades = city?.blockades ?? [];
  const index = new FacadeIndex(buildings, blockades);
  const water = map.terrain.waterLevel ?? -1e9;
  const before = oldPieces(prep.boundary, prep.blocked);
  const after = placeWall(prep.boundary, { thickness: T, piece: 8, minPiece: 1, outward: prep.blocked, buildings, blockades }).filter((p) => !p.connector);
  const bins = [0.7, 1, 1.5, 2, 2.5, 3.5];
  let dbgPieces: WallPiece[] = [];
  const hist = (pieces: WallPiece[]): string => {
    const counts = new Array(bins.length).fill(0) as number[];
    let backed = 0;
    for (const p of pieces) {
      const nSamp = Math.max(1, Math.round(p.length));
      for (let k = 0; k < nSamp; k++) {
        const t = -p.length / 2 + ((k + 0.5) / nSamp) * p.length;
        const x = p.cx + p.dx * t - (p.nx * T) / 2;
        const z = p.cz + p.dz * t - (p.nz * T) / 2;
        if (track.distanceToRoad(x, z) > 9 || track.terrain.terrainHeight(x, z) < water) continue;
        const g = index.nearest(x, z, 3.5);
        if (g >= 3.5 || index.nearBlockade(x, z, 1.5)) continue;
        backed++;
        if (g > 0.7 && process.env.WALLDBG && pieces === dbgPieces) console.log(`    gap ${g.toFixed(2)} at (${x.toFixed(0)}, ${z.toFixed(0)}) piece len ${p.length.toFixed(1)} offset ${p.offset.toFixed(2)} contourGap ${index.nearest(x + p.nx * T / 2, z + p.nz * T / 2, 9).toFixed(2)}`);
        if (g > bins[0]!) {
          let b = 0;
          while (b + 1 < bins.length && g > bins[b + 1]!) b++;
          counts[b]!++;
        }
      }
    }
    return `backed ${backed}, gap>0.7: ${counts.reduce((s, v) => s + v, 0)}  [${bins.map((lo, i) => `${lo}-${bins[i + 1] ?? "+"}: ${counts[i]}`).join(", ")}]`;
  };
  console.log(`${map.id}: buildings ${buildings.length}, blockades ${blockades.length}, pieces before ${before.length}, after ${after.length} (+${placeWall(prep.boundary, { thickness: T, piece: 8, minPiece: 1, outward: prep.blocked, buildings, blockades }).filter((p) => p.connector).length} connectors)`);
  console.log("  before:", hist(before));
  dbgPieces = after;
  console.log("  after: ", hist(after));

  if (args[1] === "closure") {
    const all = placeWall(prep.boundary, { thickness: T, piece: 8, minPiece: 1, outward: prep.blocked, buildings, blockades });
    for (const [label, pieces] of [
      ["before", before],
      ["after", all],
    ] as const) {
      const r = closure(map.terrain.size, pieces, buildings, track);
      console.log(`  closure ${label}: reached ${r.reached} cells, beyond-wall leaks ${r.leaks}`);
    }
  }
  scene.dispose();
}

function closure(size: number, pieces: WallPiece[], buildings: readonly { x: number; z: number; halfWidth: number; halfDepth: number; heading: number }[], track: Track) {
  const CELL = 0.5;
  const INFL = 0.95;
  const half = size / 2;
  const N = Math.ceil(size / CELL);
  const occ = new Uint8Array(N * N);
  const cx = (x: number): number => Math.floor((x + half) / CELL);
  const markBox = (x: number, z: number, ha: number, hl: number, c: number, s: number): void => {
    // ha across (axis (c, -s)), hl along (axis (s, c))
    const r = Math.hypot(ha, hl);
    for (let iz = cx(z - r); iz <= cx(z + r); iz++)
      for (let ix = cx(x - r); ix <= cx(x + r); ix++) {
        if (ix < 0 || iz < 0 || ix >= N || iz >= N) continue;
        const px = (ix + 0.5) * CELL - half - x;
        const pz = (iz + 0.5) * CELL - half - z;
        if (Math.abs(px * c - pz * s) <= ha && Math.abs(px * s + pz * c) <= hl) occ[iz * N + ix] = 1;
      }
  };
  for (const p of pieces) {
    // wall box: thickness T across (normal axis), length + 0.4 along
    markBox(p.cx, p.cz, T / 2 + INFL, p.length / 2 + 0.2 + INFL, p.dz, p.dx);
  }
  for (const b of buildings) markBox(b.x, b.z, b.halfWidth + INFL, b.halfDepth + INFL, Math.cos(b.heading), Math.sin(b.heading));
  const D = 1e9;
  void D;
  const seen = new Uint8Array(N * N);
  const stack: number[] = [];
  for (let iz = 0; iz < N; iz += 2)
    for (let ix = 0; ix < N; ix += 2) {
      const x = (ix + 0.5) * CELL - half;
      const z = (iz + 0.5) * CELL - half;
      if (!occ[iz * N + ix] && track.distanceToRoad(x, z) <= -1) {
        seen[iz * N + ix] = 1;
        stack.push(iz * N + ix);
      }
    }
  let reached = 0;
  let leaks = 0;
  while (stack.length) {
    const k = stack.pop()!;
    reached++;
    const ix = k % N;
    const iz = (k - ix) / N;
    if (ix === 0 || iz === 0 || ix === N - 1 || iz === N - 1) leaks++;
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const jx = ix + dx;
      const jz = iz + dz;
      if (jx < 0 || jz < 0 || jx >= N || jz >= N) continue;
      const j = jz * N + jx;
      if (seen[j] || occ[j]) continue;
      seen[j] = 1;
      stack.push(j);
    }
  }
  return { reached, leaks };
}
