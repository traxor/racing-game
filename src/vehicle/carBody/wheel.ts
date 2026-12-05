// Wheel parts, built with the axle along Y and the outer face at +Y, then baked so the axle runs along X
// (right wheels face +x, left wheels -x). Origin = wheel centre.
//   tyre (rubber): rounded shoulders + sidewall bulge; rim (metal): dished barrel, twin spokes, hub, cap, lug nuts;
//   disc (dark metal) + caliper (accent): parented to the steer pivot by the caller so they steer but do not spin.
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Scene } from "@babylonjs/core/scene";
import { hexa, lathe, merge } from "./geom";
import type { CarProfile } from "./profiles";

export interface WheelGeometry {
  tyre: Mesh;
  rim: Mesh;
  disc: Mesh;
  caliper: Mesh;
}

const V = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);

export function wheelGeometry(scene: Scene, n: string, side: number, r: number, p: CarProfile): WheelGeometry {
  const w = p.wheel;
  const hw = w.tyreHalfWidth;
  const rimR = r - w.sidewall;
  const tess = w.tessellation;

  // ---- tyre: [fraction of the sidewall height above the rim, half width as a fraction of hw]
  const side0: [number, number][] = [
    [-0.06, 0.77],
    [0.13, 0.92],
    [0.47, 1.0],
    [0.63, 0.98],
    [0.87, 0.85],
    [0.97, 0.63],
    [1.0, 0.36],
  ];
  const tyreShape: [number, number][] = [
    ...side0.map(([f, k]): [number, number] => [rimR + f * w.sidewall, k * hw]),
    ...side0.map(([f, k]): [number, number] => [rimR + f * w.sidewall, -k * hw]).reverse(),
  ];
  const tyre = lathe(`${n}_tyre`, scene, tyreShape, tess);

  // ---- rim
  const rin = rimR - 0.035;
  const barrel = lathe(
    `${n}_barrel`,
    scene,
    [
      [0, -0.07],
      [rin, -0.07],
      [rin, 0.085],
      [rimR - 0.02, 0.128],
      [rimR - 0.012, 0.143],
      [rimR + 0.012, 0.143],
      [rimR + 0.014, 0.124],
      [rimR + 0.008, 0.1],
      [rimR + 0.008, -0.118],
      [0, -0.118],
    ],
    tess,
  );
  const parts: Mesh[] = [barrel];
  const hub = MeshBuilder.CreateCylinder(`${n}_hub`, { diameter: 0.14, height: 0.042, tessellation: 20 }, scene);
  hub.position.y = 0.045;
  parts.push(hub);
  const sp = w.spokes;
  if (w.centreNut) {
    // centre-lock: a big hub and one hex nut
    const nut = MeshBuilder.CreateCylinder(`${n}_nut`, { diameter: 0.1, height: 0.034, tessellation: 6 }, scene);
    nut.position.y = 0.082;
    parts.push(nut);
  } else {
    const cap = MeshBuilder.CreateCylinder(
      `${n}_cap`,
      { diameter: w.capRadius * 2, height: 0.02, tessellation: 16 },
      scene,
    );
    cap.position.y = 0.07;
    parts.push(cap);
    for (let k = 0; k < w.lugs; k++) {
      const lug = MeshBuilder.CreateCylinder(
        `${n}_lug${k}`,
        { diameter: 0.017, height: 0.012, tessellation: 6 },
        scene,
      );
      const la = ((k + 0.5) / w.lugs) * Math.PI * 2;
      lug.position.set(Math.cos(la) * 0.052, 0.062, Math.sin(la) * 0.052);
      parts.push(lug);
    }
  }
  const r0 = 0.05;
  const r1 = rin + 0.025;
  for (let k = 0; k < sp.count; k++) {
    const a = (k / sp.count) * Math.PI * 2;
    for (const sgn of sp.pairs ? [-1, 1] : [0]) {
      const sa = a + sgn * sp.split;
      const t = V(-Math.sin(sa), 0, Math.cos(sa));
      const end = (rad: number, yOut: number, thick: number, hwid: number): Vector3[] => {
        const c = V(Math.cos(sa) * rad, 0, Math.sin(sa) * rad);
        const lo = yOut - thick;
        return [
          c.add(t.scale(-hwid)).add(V(0, lo, 0)),
          c.add(t.scale(hwid)).add(V(0, lo, 0)),
          c.add(t.scale(hwid)).add(V(0, yOut, 0)),
          c.add(t.scale(-hwid)).add(V(0, yOut, 0)),
        ];
      };
      parts.push(
        hexa(`${n}_spoke${k}${sgn}`, scene, [
          ...end(r0, sp.rootY, sp.rootThick, sp.rootHalf),
          ...end(r1, sp.tipY, sp.tipThick, sp.tipHalf),
        ]),
      );
    }
  }
  const rim = merge(`${n}_rim`, parts)!;

  // ---- brake disc (sized to the rim barrel: k = 1 for the Striker)
  const dk = (rin - 0.015) / 0.195;
  const disc = lathe(
    `${n}_disc`,
    scene,
    [
      [0, 0.03],
      [0.065 * dk, 0.03],
      [0.078 * dk, 0.012],
      [0.195 * dk, 0.012],
      [0.195 * dk, -0.012],
      [0.078 * dk, -0.012],
      [0, -0.012],
    ],
    tess,
  );

  // ---- caliper: three radial blocks around the disc, at `caliperAngleDeg` above the rear horizontal
  const m = Matrix.RotationZ(side > 0 ? -Math.PI / 2 : Math.PI / 2);
  const phi = (w.caliperAngleDeg * Math.PI) / 180;
  const dir = Vector3.TransformNormal(V(0, Math.sin(phi), -Math.cos(phi)), Matrix.Invert(m));
  const ac = Math.atan2(dir.z, dir.x);
  const block = (name: string, a0: number, a1: number, ri: number, ro: number): Mesh => {
    const q = (rad: number, a: number, y: number): Vector3 => V(Math.cos(a) * rad, y, Math.sin(a) * rad);
    const y0 = -0.034;
    const y1 = 0.042;
    return hexa(name, scene, [
      q(ri, a0, y0),
      q(ro, a0, y0),
      q(ro, a1, y0),
      q(ri, a1, y0),
      q(ri, a0, y1),
      q(ro, a0, y1),
      q(ro, a1, y1),
      q(ri, a1, y1),
    ]);
  };
  const d = 0.1;
  const caliper = merge(`${n}_caliper`, [
    block(`${n}_cal0`, ac - 3 * d, ac - d, 0.138 * dk, 0.205 * dk),
    block(`${n}_cal1`, ac - d, ac + d, 0.126 * dk, 0.212 * dk),
    block(`${n}_cal2`, ac + d, ac + 3 * d, 0.138 * dk, 0.205 * dk),
  ])!;

  for (const mesh of [tyre, rim, disc, caliper]) mesh.bakeTransformIntoVertices(m);
  return { tyre, rim, disc, caliper };
}
