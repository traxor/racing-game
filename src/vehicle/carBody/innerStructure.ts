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

export function buildInner(scene: Scene, n: string, c: BodyCtx): InnerPiece[] {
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
  const bay = (id: InnerId, o: Outline, lids: "hood" | "boot"): void => {
    const dirOut = Math.sign(o.zNarrowEnd - o.zWideEnd);
    const wideZ = o.zWideEnd - dirOut * 0.004;
    const endZ = o.zNarrowEnd - dirOut * 0.03;
    const trayY = floorY(Math.min(wideZ, endZ), Math.max(wideZ, endZ)) + 0.06;
    const top = (x: number, z: number): number => surfaceY(c, z, Math.abs(x)) - 0.004;
    const path = outlinePath(c, o);
    // the tray reaches a little under the shell on both sides (hidden by it), so the walls always stand on it
    let halfWide = 0;
    let halfNarrow = 0;
    for (const [x, z] of path) {
      const wide = o.zWideEnd < o.zNarrowEnd ? z <= o.zNotch : z >= o.zNotch;
      if (wide) halfWide = Math.max(halfWide, x);
      else halfNarrow = Math.max(halfNarrow, x);
    }
    halfWide += 0.02;
    halfNarrow += 0.02;
    const up = V(0, 1, 0);
    const notchIn = o.zNotch;
    add(
      id,
      "trim",
      quad(
        V(-halfWide, trayY, wideZ),
        V(halfWide, trayY, wideZ),
        V(halfWide, trayY, notchIn),
        V(-halfWide, trayY, notchIn),
        up,
      ),
    );
    add(
      id,
      "trim",
      quad(
        V(-halfNarrow, trayY, notchIn),
        V(halfNarrow, trayY, notchIn),
        V(halfNarrow, trayY, endZ),
        V(-halfNarrow, trayY, endZ),
        up,
      ),
    );
    // walls along the outline, facing into the opening
    for (const s of [-1, 1]) {
      const pts = path.map(([x, z]) => [s * x, z] as [number, number]);
      pts[0] = [pts[0]![0], wideZ];
      pts[pts.length - 1] = [pts[pts.length - 1]![0], endZ];
      for (let i = 0; i + 1 < pts.length; i++) {
        const [x0, z0] = pts[i]!;
        const [x1, z1] = pts[i + 1]!;
        const len = Math.hypot(x1 - x0, z1 - z0);
        if (len < 1e-4) continue;
        const px = -(z1 - z0) / len;
        const pz = (x1 - x0) / len;
        const mx = (x0 + x1) / 2;
        const mz = (z0 + z1) / 2;
        const inside = Math.abs(mx + px * 0.04) <= outlineHalfWidth(c, o, mz + pz * 0.04);
        const facing = inside ? V(px, 0, pz) : V(-px, 0, -pz);
        add(
          id,
          "trim",
          ribbon(
            name("Wall"),
            [
              [V(x0, top(x0, z0), z0), V(x1, top(x1, z1), z1)],
              [V(x0, trayY, z0), V(x1, trayY, z1)],
            ],
            false,
            scene,
            () => facing,
          ),
        );
      }
    }
    // wall at the wide end (the cowl / the cabin) and at the narrow end, facing into the bay
    const wWide = 0.6 * bodySection(c, wideZ).w;
    const wEnd = 0.3 * bodySection(c, endZ).w;
    add(
      id,
      "trim",
      quad(
        V(-wWide, trayY, wideZ),
        V(wWide, trayY, wideZ),
        V(wWide, top(0, wideZ), wideZ),
        V(-wWide, top(0, wideZ), wideZ),
        V(0, 0, dirOut),
      ),
    );
    add(
      id,
      "trim",
      quad(
        V(-wEnd, trayY, endZ),
        V(wEnd, trayY, endZ),
        V(wEnd, top(0, endZ), endZ),
        V(-wEnd, top(0, endZ), endZ),
        V(0, 0, -dirOut),
      ),
    );
    // something solid in the middle
    const midZ = wideZ + (endZ - wideZ) * 0.5;
    const room = Math.max(0.08, top(0, midZ) - trayY - 0.05);
    if (lids === "hood") {
      const h = Math.min(0.26, room);
      add(id, "metal", box(name("Block"), scene, Math.min(0.5, halfNarrow * 1.5), h, 0.5, 0, trayY + h / 2, midZ));
      const h2 = Math.min(0.07, Math.max(0.02, room - h));
      add(id, "trim", box(name("Cover"), scene, Math.min(0.4, halfNarrow * 1.2), h2, 0.4, 0, trayY + h + h2 / 2, midZ));
    } else {
      const h = Math.min(0.18, room);
      add(id, "trim", box(name("Tank"), scene, Math.min(0.8, halfNarrow * 2.2), h, 0.4, 0, trayY + h / 2, midZ));
    }
  };
  bay("engineBay", pl.hood, "hood");
  if (pl.bootLid) bay("bootBay", pl.bootLid, "boot");

  // ------------------------------------------------------------------ behind the nose and tail bumpers
  const behind = (id: InnerId, z: number, y: number, dir: 1 | -1, beamZ: number): void => {
    const w = bodySection(c, z).w - 0.02;
    const yb = bodySection(c, z).yb;
    // a panel closing the opening where the bumper's shell stops, then what stands in front of it
    const pz = z + dir * 0.004;
    add(id, "trim", quad(V(-w, yb + 0.005, pz), V(w, yb + 0.005, pz), V(w, y, pz), V(-w, y, pz), V(0, 0, dir)));
    const wb = bodySection(c, beamZ).w;
    add(id, "metal", box(name("Beam"), scene, 2 * (wb - 0.14), 0.07, 0.07, 0, y - 0.1, beamZ));
  };
  const f = pl.bumperF;
  behind("radiator", f.z, f.y, 1, pl.noseZ - 0.12);
  const fw = bodySection(c, f.z + 0.06);
  add(
    "radiator",
    "metal",
    box(name("Rad"), scene, 0.64, Math.max(0.06, f.y - fw.yb - 0.1), 0.05, 0, (f.y + fw.yb) / 2, f.z + 0.06),
  );
  const r = pl.bumperR;
  behind("crashBeamR", r.z, r.y, -1, pl.tailZ + 0.1);

  // ------------------------------------------------------------------ door frames
  const d = { z0: pl.door.z0, z1: pl.door.z1, y0: 0, y1: 0 };
  // the door spans the flank between the shell's columns S1 and S3 (the higher of the lower, the lower of the upper)
  d.y0 = Math.max(...[0, 4, 8].map((i) => bodySection(c, d.z0 + ((d.z1 - d.z0) * i) / 8).shell[1]![1]));
  d.y1 = Math.min(...[0, 4, 8].map((i) => bodySection(c, d.z0 + ((d.z1 - d.z0) * i) / 8).shell[3]![1]));
  const zm = (d.z0 + d.z1) / 2;
  const ym = (d.y0 + d.y1) / 2;
  for (const s of [-1, 1]) {
    const id: InnerId = s < 0 ? "doorFrameL" : "doorFrameR";
    const skin = (z: number, y: number): number => sideX(c, z, y);
    const ringBox = (z: number, y: number, lz: number, ly: number): Mesh =>
      box(name("Ring"), scene, 0.05, ly, lz, s * (skin(z, y) - 0.04), y, z);
    const t = 0.035;
    add(id, "trim", ringBox((d.z0 + d.z1) / 2, d.y1 - t / 2, d.z1 - d.z0, t));
    add(id, "trim", ringBox((d.z0 + d.z1) / 2, d.y0 + t / 2, d.z1 - d.z0, t));
    add(id, "trim", ringBox(d.z1 - t / 2, ym, t, d.y1 - d.y0 - 2 * t));
    add(id, "trim", ringBox(d.z0 + t / 2, ym, t, d.y1 - d.y0 - 2 * t));
    const xi = s * (skin(zm, ym) - 0.062);
    add(
      id,
      "trim",
      quad(
        V(xi, d.y0 + t, d.z0 + t),
        V(xi, d.y0 + t, d.z1 - t),
        V(xi, d.y1 - t, d.z1 - t),
        V(xi, d.y1 - t, d.z0 + t),
        V(s, 0, 0),
      ),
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
    add(id, "metal", box(name("Rail"), scene, 2 * half, 0.05, 0.06, 0, y - 0.045, z));
  };
  const fz = wp.front.z / c.sz;
  rail("railF", fz, wp.front.y, (outlineHalfWidth(c, pl.hood, fz) || 0.25) - 0.01);
  const rearZ = pl.bootLid ? wp.rear.z / c.sz : Math.max(wp.rear.z / c.sz, pl.tailZ + 0.12);
  rail("railR", rearZ, wp.rear.y, ((pl.bootLid ? outlineHalfWidth(c, pl.bootLid, rearZ) : 0) || 0.25) - 0.01);
  return out;
}
