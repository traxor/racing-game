// Inner structure of the car body for the damage geometry: what shows when a part is gone (engine bay behind the hood,
// radiator and crash beam behind the bumper, door frame, boot floor, dark sheets behind the window openings, cross
// rails under the weapon mounts). Low poly, built in the nominal frame (see body.ts). Every piece is tagged with the
// inner structure it belongs to; the merged meshes start with all of them collapsed to a point.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Scene } from "@babylonjs/core/scene";
import { bodySection, sideX, surfaceY, windowSheets } from "./body";
import type { BodyCtx } from "./body";
import { box, ribbon } from "./geom";
import type { InnerId } from "./damageParts";
import { outlineHalfWidth, outlinePath, panelLines } from "./panelLines";
import type { Outline } from "./panelLines";
import { weaponPlacement } from "./profiles";

export interface InnerPiece {
  mesh: Mesh;
  id: InnerId;
  /** dark sheet metal / floor (trim) or bare metal (the car's rim material) */
  material: "trim" | "metal";
}

const V = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);

export function buildInner(scene: Scene, n: string, c: BodyCtx, segments = 4, railSegments = 4): InnerPiece[] {
  const out: InnerPiece[] = [];
  const pl = panelLines(c);
  let k = 0;
  const add = (id: InnerId, material: "trim" | "metal", mesh: Mesh): void => {
    out.push({ mesh, id, material });
  };
  const name = (what: string): string => `${n}_in${what}${k++}`;
  /** A flat quad a-b-c-d (in order round its edge) that faces `toward`. */
  const quad = (a: Vector3, b: Vector3, cc: Vector3, d: Vector3, toward: Vector3): Mesh =>
    ribbon(
      name("Quad"),
      [
        [a, b],
        [d, cc],
      ],
      false,
      scene,
      () => toward,
    );
  const floorY = (z0: number, z1: number): number => {
    let y = 0;
    for (let i = 0; i <= 8; i++) y = Math.max(y, bodySection(c, z0 + ((z1 - z0) * i) / 8).yb);
    return y;
  };

  // ------------------------------------------------------------------ a bay under a hood-like outline (engine bay, boot floor)
  // The bay ends in a wall just inside the crash beam (the beam stands in front of it, unbroken) and its side walls stand
  // a little outside the hole's edge, under the shell, so no view past the edge finds a gap.
  const BAY_SLACK = 0.012;
  const COWL_LIP = 0.03; // the cowl wall reaches up under the windscreen's base, with no gap between
  const bay = (id: InnerId, o: Outline, lids: "hood" | "boot", beamZ: number): void => {
    const dirOut = Math.sign(o.zNarrowEnd - o.zWideEnd);
    const wideZ = o.zWideEnd + dirOut * 0.006; // just in front of the cabin's lip
    const endZ = beamZ - dirOut * 0.045; // just inside the beam
    const beyond = (z: number): boolean => (z - endZ) * dirOut > 0;
    const trayY = floorY(Math.min(wideZ, endZ), Math.max(wideZ, endZ)) + 0.06;
    const top = (x: number, z: number): number => surfaceY(c, z, Math.abs(x)) - 0.004;
    // the hole's right edge (x, z) from the wide end to the wall, cut off at the wall
    const path: [number, number][] = [];
    for (const [x, z] of outlinePath(c, o, 0.1)) {
      if (beyond(z)) {
        const prev = path[path.length - 1];
        if (prev) {
          const f = (endZ - prev[1]) / (z - prev[1]);
          path.push([prev[0] + (x - prev[0]) * f, endZ]);
        }
        break;
      }
      path.push([x, z]);
    }
    path[0] = [path[0]![0], wideZ];
    const last = path[path.length - 1]!;
    if (last[1] !== endZ) path.push([last[0], endZ]);
    const up = V(0, 1, 0);
    // tray: along the path, a little wider than the hole on both sides
    add(
      id,
      "trim",
      ribbon(
        name("Tray"),
        [path.map(([x, z]) => V(-x - BAY_SLACK, trayY, z)), path.map(([x, z]) => V(x + BAY_SLACK, trayY, z))],
        false,
        scene,
        () => up,
      ),
    );
    // walls along the hole's edge, facing into the bay
    for (const s of [-1, 1]) {
      // the top is the hole's edge itself and the wall leans out under the shell: no view slips in between
      const outer = path.map(([x, z]) => V(s * x, surfaceY(c, z, x) - 0.0005, z));
      const low = path.map(([x, z]) => V(s * (x + BAY_SLACK), trayY, z));
      add(
        id,
        "trim",
        ribbon(name("Wall"), [outer, low], false, scene, () => V(-s, 0, 0)),
      );
    }
    // the cowl wall at the wide end, as high as the shell is across its width, facing out of the car
    const wWide = path[0]![0] + BAY_SLACK;
    const xs = [-1, -0.5, 0, 0.5, 1].map((f) => f * wWide);
    add(
      id,
      "trim",
      ribbon(
        name("Cowl"),
        [xs.map((x) => V(x, top(x, wideZ) + COWL_LIP, wideZ)), xs.map((x) => V(x, trayY, wideZ))],
        false,
        scene,
        () => V(0, 0, dirOut),
      ),
    );
    // the end wall inside the beam, facing out so that it shows behind the beam
    const wEnd = last[0] + BAY_SLACK;
    add(
      id,
      "trim",
      quad(
        V(-wEnd, trayY, endZ),
        V(wEnd, trayY, endZ),
        V(wEnd, top(wEnd, endZ), endZ),
        V(-wEnd, top(wEnd, endZ), endZ),
        V(0, 0, dirOut),
      ),
    );
    // something solid in the middle, between the cowl and the end wall
    const space = Math.abs(endZ - wideZ);
    const midZ = (wideZ + endZ) / 2;
    const depth = Math.min(0.5, space * 0.6);
    const room = Math.max(0.08, top(0, midZ) - trayY - 0.05);
    const halfNarrow = Math.min(...path.map((q) => q[0]));
    if (lids === "hood") {
      const h = Math.min(0.26, room);
      add(id, "metal", box(name("Block"), scene, Math.min(0.5, halfNarrow * 1.5), h, depth, 0, trayY + h / 2, midZ));
      const h2 = Math.min(0.07, Math.max(0.02, room - h));
      add(
        id,
        "trim",
        box(name("Cover"), scene, Math.min(0.4, halfNarrow * 1.2), h2, depth * 0.8, 0, trayY + h + h2 / 2, midZ),
      );
    } else {
      const h = Math.min(0.18, room);
      add(id, "trim", box(name("Tank"), scene, Math.min(0.8, halfNarrow * 2.2), h, depth, 0, trayY + h / 2, midZ));
    }
  };
  const BEAM_SEGMENTS = segments;
  const BEAM_IN = 0.12; // how far the crash beams stand inside the nose and the tail
  bay("engineBay", pl.hood, "hood", pl.noseZ - BEAM_IN);
  if (pl.bootLid) bay("bootBay", pl.bootLid, "boot", pl.tailZ + BEAM_IN);

  // ------------------------------------------------------------------ an open bed's end (behind the tailgate)
  // The bed floor goes on to the tail, between two walls that stand at the tailgate's sides (the tail lights' corner blocks
  // are the body's). The tail itself stays open: the bed shows.
  if (c.p.bed && pl.tailgate) {
    const bed = c.p.bed;
    const zA = bed.z1 + 0.002; // under the bed floor's last row: no crack
    const zB = pl.tailZ + 0.006;
    const nSteps = Math.max(2, Math.ceil((zA - zB) / 0.06));
    const zs = Array.from({ length: nSteps + 1 }, (_, i) => zA + ((zB - zA) * i) / nSteps);
    const fy = bed.floorY - 0.004;
    const xo = pl.tailgate.x + 0.004;
    const yTop = (z: number): number => bodySection(c, z).shell[4]![1] - 0.0005;
    const up = V(0, 1, 0);
    add(
      "bootBay",
      "trim",
      ribbon(name("BedFloor"), [zs.map((z) => V(-xo, fy, z)), zs.map((z) => V(xo, fy, z))], false, scene, () => up),
    );
    for (const s of [-1, 1])
      add(
        "bootBay",
        "trim",
        ribbon(
          name("BedWall"),
          [zs.map((z) => V(s * xo, yTop(z), z)), zs.map((z) => V(s * xo, fy, z))],
          false,
          scene,
          () => V(-s, 0, 0),
        ),
      );
  }

  // ------------------------------------------------------------------ a van's cargo space behind the rear doors
  // A floor at the doors' lower edge, two walls at their sides, a ceiling and a front wall: dark, so the open doors show a box.
  if (pl.rearDoors) {
    const rd = pl.rearDoors;
    const xo = rd.x + 0.004;
    const fy = pl.bumperR.y - 0.004;
    const zB = pl.tailZ + 0.006;
    const zF = rd.z + 1.0;
    const yTop = bodySection(c, rd.z).shell[7]![1] - 0.01;
    const zs = [zB, (zB + zF) / 2, zF];
    const up = V(0, 1, 0);
    add(
      "bootBay",
      "trim",
      ribbon(name("CargoFloor"), [zs.map((z) => V(-xo, fy, z)), zs.map((z) => V(xo, fy, z))], false, scene, () => up),
    );
    add(
      "bootBay",
      "trim",
      ribbon(name("CargoRoof"), [zs.map((z) => V(xo, yTop, z)), zs.map((z) => V(-xo, yTop, z))], false, scene, () =>
        V(0, -1, 0),
      ),
    );
    for (const s of [-1, 1])
      add(
        "bootBay",
        "trim",
        ribbon(
          name("CargoWall"),
          [zs.map((z) => V(s * xo, yTop, z)), zs.map((z) => V(s * xo, fy, z))],
          false,
          scene,
          () => V(-s, 0, 0),
        ),
      );
    add("bootBay", "trim", quad(V(-xo, fy, zF), V(xo, fy, zF), V(xo, yTop, zF), V(-xo, yTop, zF), V(0, 0, -1)));
  }

  // ------------------------------------------------------------------ behind the nose and tail bumpers
  const behind = (id: InnerId, z: number, y: number, dir: 1 | -1, beamZ: number): void => {
    // a panel closing the opening where the bumper's shell stops, as wide as the shell is at each height (a hair more,
    // and a hair outside the cut, so it meets the shell's edge)
    const sec = bodySection(c, z);
    const s0y = sec.shell[0]![1];
    // a level at every crease of the skin below the seam: a straight line past one would leave a gap at the shell's edge
    const creases = sec.shell
      .slice(0, 4)
      .map((q) => q[1])
      .filter((yy) => yy > sec.yb + 1e-3 && yy < y - 1e-3);
    const levels = [sec.yb, ...creases, y];
    const pz = z + dir * 0.002;
    const half = (yy: number): number => sideX(c, z, Math.max(yy, s0y)) + 0.003;
    add(
      id,
      "trim",
      ribbon(
        name("Panel"),
        [levels.map((yy) => V(-half(yy), yy, pz)), levels.map((yy) => V(half(yy), yy, pz))],
        false,
        scene,
        () => V(0, 0, dir),
      ),
    );
    const wb = bodySection(c, beamZ).w;
    // four boxes side by side: the beam has vertices along its length, so a crush can bend it (a V)
    const bw = (2 * (wb - 0.14)) / BEAM_SEGMENTS;
    for (let i = 0; i < BEAM_SEGMENTS; i++)
      add(id, "metal", box(name(`Beam${i}`), scene, bw, 0.07, 0.07, -(wb - 0.14) + bw * (i + 0.5), y - 0.1, beamZ));
  };
  const f = pl.bumperF;
  behind("radiator", f.z, f.y, 1, pl.noseZ - BEAM_IN);
  const fw = bodySection(c, f.z + 0.06);
  add(
    "radiator",
    "metal",
    box(name("Rad"), scene, 0.64, Math.max(0.06, f.y - fw.yb - 0.1), 0.05, 0, (f.y + fw.yb) / 2, f.z + 0.06),
  );
  const r = pl.bumperR;
  behind("crashBeamR", r.z, r.y, -1, pl.tailZ + BEAM_IN);

  // ------------------------------------------------------------------ door wells
  // Each door leaves a well: four walls from the shell's edge (a little under it) to a back plate, so there is no
  // gap to see through at any angle.
  const DOOR_SLACK = 0.012;
  const z0 = pl.door.z0 - DOOR_SLACK;
  const z1 = pl.door.z1 + DOOR_SLACK;
  const colY = (z: number, col: number): number => bodySection(c, z).shell[col]![1];
  const nz = 6;
  const zAt = (i: number): number => z0 + ((z1 - z0) * i) / nz;
  const ySpan = (z: number): [number, number] => [colY(z, 1) - DOOR_SLACK, colY(z, 3) + DOOR_SLACK];
  let minSkin = Infinity;
  for (let i = 0; i <= nz; i++) {
    const [lo, hi] = ySpan(zAt(i));
    minSkin = Math.min(minSkin, sideX(c, zAt(i), lo), sideX(c, zAt(i), hi));
  }
  const wellX = minSkin - 0.062;
  const ylo = Math.min(...Array.from({ length: nz + 1 }, (_, i) => ySpan(zAt(i))[0]));
  const yhi = Math.max(...Array.from({ length: nz + 1 }, (_, i) => ySpan(zAt(i))[1]));
  for (const s of [-1, 1]) {
    const id: InnerId = s < 0 ? "doorFrameL" : "doorFrameR";
    const skin = (z: number, y: number): number => s * (sideX(c, z, y) - 0.003);
    const zs = Array.from({ length: nz + 1 }, (_, i) => zAt(i));
    const inner = (z: number, y: number): Vector3 => V(s * wellX, y, z);
    const outerP = (z: number, y: number): Vector3 => V(skin(z, y), y, z);
    // bottom and top: along z, at the height of the shell's columns S1 and S3
    add(
      id,
      "trim",
      ribbon(
        name("Sill"),
        [zs.map((z) => outerP(z, ySpan(z)[0])), zs.map((z) => inner(z, ySpan(z)[0]))],
        false,
        scene,
        () => V(0, 1, 0),
      ),
    );
    add(
      id,
      "trim",
      ribbon(
        name("Head"),
        [zs.map((z) => outerP(z, ySpan(z)[1])), zs.map((z) => inner(z, ySpan(z)[1]))],
        false,
        scene,
        () => V(0, -1, 0),
      ),
    );
    // rear and front: up the edge, with a point at every crease of the skin (S1, S2, S3): a straight line past a crease
    // would cut inside the convex skin and leave a gap under the shell's edge
    for (const [z, dz] of [
      [z0, 1],
      [z1, -1],
    ] as const) {
      const [lo, hi] = ySpan(z);
      const ys = [lo, colY(z, 1), colY(z, 2), colY(z, 3), hi];
      add(
        id,
        "trim",
        ribbon(name("Jamb"), [ys.map((y) => outerP(z, y)), ys.map((y) => inner(z, y))], false, scene, () =>
          V(0, 0, dz),
        ),
      );
    }
    // the back plate over the whole span
    add(
      id,
      "trim",
      quad(V(s * wellX, ylo, z0), V(s * wellX, ylo, z1), V(s * wellX, yhi, z1), V(s * wellX, yhi, z0), V(s, 0, 0)),
    );
  }

  // ------------------------------------------------------------------ dark sheets behind the windows
  const sides = c.p.glass.side.length;
  windowSheets(scene, n, c).forEach((m, i) => {
    const id: InnerId =
      i < sides ? "sheetSideL" : i < 2 * sides ? "sheetSideR" : i === 2 * sides ? "sheetWindscreen" : "sheetRear";
    add(id, "trim", m);
  });

  // ------------------------------------------------------------------ cross rails under the weapon mounts
  const wp = weaponPlacement(c.spec);
  const rail = (id: InnerId, z: number, y: number, half: number): void => {
    const rw = (2 * half) / railSegments;
    for (let i = 0; i < railSegments; i++)
      add(id, "metal", box(name(`Rail${i}`), scene, rw, 0.05, 0.06, -half + rw * (i + 0.5), y - 0.045, z));
  };
  const fz = wp.front.z / c.sz;
  rail("railF", fz, wp.front.y, (outlineHalfWidth(c, pl.hood, fz) || 0.25) - 0.01);
  if (c.p.bed) return out; // the bed's own rear weapon stands on its floor: no cross rail
  const rearZ = pl.bootLid ? wp.rear.z / c.sz : Math.max(wp.rear.z / c.sz, pl.tailZ + 0.12);
  rail("railR", rearZ, wp.rear.y, ((pl.bootLid ? outlineHalfWidth(c, pl.bootLid, rearZ) : 0) || 0.25) - 0.01);
  return out;
}
