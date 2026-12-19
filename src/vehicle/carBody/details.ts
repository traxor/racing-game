// Body details: headlights, tail lights, mirrors, aero (splitter, grille, intakes, sills, diffuser, exhausts, rear wing or
// lip), number-plate recess, door handles and the suspension silhouettes in the wheel wells. Built in the NOMINAL frame
// (see body.ts); parts are returned per material and merged by the caller.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Scene } from "@babylonjs/core/scene";
import { surfaceY, sideX, bodySection, roofY } from "./body";
import type { BodyCtx } from "./body";
import { beam, box, hexa, lathe, prism, ribbon } from "./geom";
import type { OutwardFn } from "./geom";

export interface DetailParts {
  paint: Mesh[];
  trim: Mesh[];
  metal: Mesh[];
  /** non-emissive smoked tail-light lens */
  lens: Mesh[];
  glass: Mesh[];
  head: Mesh[];
  tail: Mesh[];
}

const V = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);

export function buildDetails(scene: Scene, n: string, c: BodyCtx): DetailParts {
  const { p } = c;
  const out: DetailParts = { paint: [], trim: [], metal: [], lens: [], glass: [], head: [], tail: [] };
  const noseZ = p.body[0]![0]!;
  const tailZ = p.body[p.body.length - 1]![0]!;
  const bodyW = (z: number): number => bodySection(c, z).w;

  // ------------------------------------------------------------------ headlights: conformal units swept over the shell
  // Every sheet samples the shell height along its outline and floats `lift` above it: no box sides, only a
  // bevelled bezel ramp, a dark housing sheet, small lens discs and a thin LED brow.
  const hl = p.headlight;
  const surfUp: OutwardFn = () => V(0, 1, 0.3);
  const hlXZ = (a: number, b: number, grow = 0): [number, number] => {
    const depth = hl.depthIn + (hl.depthOut - hl.depthIn) * a + 2 * grow;
    const zc = hl.zIn + (hl.zOut - hl.zIn) * a;
    return [hl.x0 + (hl.x1 - hl.x0) * a, zc + (b - 0.5) * depth];
  };
  for (const sx of [-1, 1]) {
    if (hl.face) {
      // a wide rectangular unit on the flat nose face: bezel, housing, lens discs and a LED brow along its top edge
      const f = hl.face;
      const fz = noseZ + 0.004;
      const xm = sx * ((hl.x0 + hl.x1) / 2);
      const ym = (f.y0 + f.y1) / 2;
      const w = hl.x1 - hl.x0;
      const h = f.y1 - f.y0;
      out.metal.push(box(`${n}_hlBezel${sx}`, scene, w + 2 * hl.bezel, h + 2 * hl.bezel, 0.006, xm, ym, fz + 0.003));
      out.trim.push(box(`${n}_hlHousing${sx}`, scene, w, h, 0.006, xm, ym, fz + 0.007));
      for (const a of hl.lensAt) {
        const lens = MeshBuilder.CreateCylinder(
          `${n}_hlLens${sx}${a}`,
          { diameter: hl.lensRadius * 2, height: 0.006, tessellation: 16 },
          scene,
        );
        lens.rotation.x = Math.PI / 2;
        lens.position.set(sx * (hl.x0 + w * a), ym - h * 0.08, fz + 0.011);
        out.head.push(lens);
      }
      const brow = h * (hl.brow[1] - hl.brow[0]) * 0.5;
      out.head.push(
        box(
          `${n}_hlLed${sx}`,
          scene,
          w * 0.9,
          Math.max(0.012, brow),
          0.004,
          xm,
          f.y0 + h * hl.brow[0] + brow / 2 + h * 0.04,
          fz + 0.0105,
        ),
      );
      continue;
    }
    const pt = (x: number, z: number, lift: number): Vector3 => V(sx * x, surfaceY(c, z, x) + lift, z);
    const grid = (a0: number, a1: number, b0: number, b1: number, lift: number): Vector3[][] =>
      Array.from({ length: 5 }, (_, j) =>
        Array.from({ length: 9 }, (_, i) => pt(...hlXZ(a0 + ((a1 - a0) * i) / 8, b0 + ((b1 - b0) * j) / 4), lift)),
      );
    out.trim.push(ribbon(`${n}_hlHousing${sx}`, grid(0, 1, 0, 1, hl.lift), false, scene, surfUp));
    // bezel: ramp from the shell (outer loop) up to the housing edge (inner loop)
    const loop = (grow: number, lift: number): Vector3[] => {
      const pts: Vector3[] = [];
      const N = 8;
      for (let i = 0; i < N; i++) pts.push(pt(...hlXZ(i / N, 0, grow), lift));
      for (let j = 0; j < N; j++) pts.push(pt(...hlXZ(1, j / N, grow), lift));
      for (let i = 0; i < N; i++) pts.push(pt(...hlXZ(1 - i / N, 1, grow), lift));
      for (let j = 0; j < N; j++) pts.push(pt(...hlXZ(0, 1 - j / N, grow), lift));
      return pts;
    };
    out.metal.push(ribbon(`${n}_hlBezel${sx}`, [loop(hl.bezel, 0.001), loop(0, hl.lift)], true, scene, surfUp));
    for (const a of hl.lensAt) {
      const [cx, cz] = hlXZ(a, 0.4);
      const ring = (r: number): Vector3[] =>
        Array.from({ length: 14 }, (_, i) => {
          const t = (i / 14) * Math.PI * 2;
          return pt(cx + Math.cos(t) * r * 1.1, cz + Math.sin(t) * r, hl.lift + 0.0025);
        });
      out.head.push(ribbon(`${n}_hlLens${sx}${a}`, [ring(0.001), ring(hl.lensRadius)], true, scene, surfUp));
    }
    // LED brow along the rear (upper) edge
    const brow = hl.brow.map((b) =>
      Array.from({ length: 9 }, (_, i) => pt(...hlXZ(0.04 + (0.92 * i) / 8, b), hl.lift + 0.0025)),
    );
    out.head.push(ribbon(`${n}_hlLed${sx}`, brow, false, scene, surfUp));
  }

  // ------------------------------------------------------------------ tail lights: conformal smoked lens wrapping the corner,
  // a dark frame behind it, a thin emissive strip and a thin centre bar
  const t = p.taillight;
  const zf = tailZ - 0.004;
  // rear face plane, then round the corner along the body's chamfer (the shell narrows in z by 1:1 there)
  const rearXZ = (x: number): [number, number] => {
    const edge = bodyW(tailZ) - 0.005;
    return x <= edge ? [x, zf] : [x, zf + (x - edge)];
  };
  const xsOf = (x0: number, x1: number): number[] => {
    const e = bodyW(tailZ) - 0.005;
    return [x0, (x0 + Math.min(x1, e)) / 2, Math.min(x1, e), ...(x1 > e ? [x1] : [])];
  };
  for (const sx of [-1, 1]) {
    const sheet = (x0: number, x1: number, y0: number, y1: number, lift: number): Vector3[][] =>
      [y0, (y0 + y1) / 2, y1].map((y) =>
        xsOf(x0, x1).map((x) => {
          const [px, pz] = rearXZ(x);
          return V(sx * px, y, pz - lift);
        }),
      );
    const rearOut: OutwardFn = () => V(0, 0, -1);
    const y0 = t.y - t.height / 2;
    const y1 = t.y + t.height / 2;
    out.trim.push(
      ribbon(
        `${n}_tlFrame${sx}`,
        sheet(t.xInner - 0.02, t.xOuter + 0.02, y0 - 0.014, y1 + 0.014, 0.004),
        false,
        scene,
        rearOut,
      ),
    );
    out.lens.push(ribbon(`${n}_tlLens${sx}`, sheet(t.xInner, t.xOuter, y0, y1, 0.008), false, scene, rearOut));
    out.tail.push(
      ribbon(
        `${n}_tlStrip${sx}`,
        sheet(t.xInner + 0.015, t.xOuter - 0.01, y0 + 0.012, y0 + 0.026, 0.0095),
        false,
        scene,
        rearOut,
      ),
    );
  }
  if (t.barHeight > 0)
    out.tail.push(box(`${n}_tlBar`, scene, t.xInner * 2 + 0.02, t.barHeight, 0.006, 0, t.y, zf - 0.003));

  // ------------------------------------------------------------------ mirrors: half-ellipsoid housing, flat face, stalk
  const mi = p.mirror;
  for (const sx of [-1, 1]) {
    const ts = [0.08, 0.22, 0.42, 0.66, 0.86, 1.0];
    const ring = (tt: number): Vector3[] => {
      const s = Math.sqrt(1 - (1 - tt) * (1 - tt));
      const zz = mi.z + mi.length / 2 - tt * mi.length;
      return Array.from({ length: 10 }, (_, i) => {
        const a = (i / 10) * Math.PI * 2;
        return V(sx * mi.x + Math.cos(a) * mi.halfWidth * s, mi.y + Math.sin(a) * mi.halfHeight * s, zz);
      });
    };
    const rings = ts.map(ring);
    const cap = rings[0]!.map(() => V(sx * mi.x, mi.y, mi.z + mi.length / 2 + 0.002));
    const ctr = V(sx * mi.x, mi.y, 0);
    out.paint.push(ribbon(`${n}_mirror${sx}`, [cap, ...rings], true, scene, (q) => V(q.x - ctr.x, q.y - ctr.y, 0)));
    out.glass.push(
      prism(
        `${n}_mirrorFace${sx}`,
        scene,
        rings[rings.length - 1]!.map((q) => q.add(V(0, 0, -0.001))),
        V(0, 0, -0.004),
      ),
    );
    out.trim.push(
      beam(
        `${n}_stalk${sx}`,
        scene,
        V(sx * mi.stalkX, mi.stalkY, mi.z - 0.01),
        V(sx * (mi.x - mi.halfWidth * 0.4), mi.y - mi.halfHeight * 0.5, mi.z - 0.01),
        0.02,
        0.014,
        0.012,
        0.012,
      ),
    );
  }

  // ------------------------------------------------------------------ front: splitter, grille, lower intakes
  const a = p.aero;
  const sp = a.splitter;
  const zs = [noseZ - 0.45, noseZ - 0.3, noseZ - 0.15, noseZ - 0.06, noseZ];
  const right: [number, number][] = zs.map((z) => [bodyW(z) + 0.01, z]);
  const frontZ = noseZ + sp.overhang;
  const outline: [number, number][] = [[bodyW(noseZ) * 0.87, frontZ], ...right.reverse()];
  const poly = [
    ...outline.map(([x, z]) => V(x, sp.y, z)),
    ...outline
      .slice()
      .reverse()
      .map(([x, z]) => V(-x, sp.y, z)),
  ];
  // outline runs nose -> rear on the right, then rear -> nose on the left: already a closed convex loop
  out.trim.push(prism(`${n}_splitter`, scene, poly, V(0, sp.thickness, 0)));
  // thin insets on the flat nose face (cap plane at noseZ + 0.004): <= 7 mm proud
  const g = a.grille;
  const fz = noseZ + 0.004;
  out.trim.push(box(`${n}_grille`, scene, g.halfWidth * 2, g.y1 - g.y0, 0.007, 0, (g.y0 + g.y1) / 2, fz + 0.002));
  for (let i = 0; i < g.slats; i++) {
    const y = g.y0 + 0.016 + ((g.y1 - g.y0 - 0.032) * i) / Math.max(1, g.slats - 1);
    out.metal.push(box(`${n}_slat${i}`, scene, g.halfWidth * 2 - 0.03, 0.007, 0.004, 0, y, fz + 0.0065));
  }
  for (const sx of [-1, 1]) {
    const it = a.intake;
    out.trim.push(
      box(
        `${n}_intake${sx}`,
        scene,
        it.x1 - it.x0,
        it.y1 - it.y0,
        0.007,
        (sx * (it.x0 + it.x1)) / 2,
        (it.y0 + it.y1) / 2,
        fz + 0.002,
      ),
    );
  }

  // ------------------------------------------------------------------ flanks: sills, side vents, door handles
  const sl = a.sill;
  for (const sx of [-1, 1]) {
    const yc = (sl.y0 + sl.y1) / 2;
    const steps = 6;
    for (let i = 0; i < steps; i++) {
      const z0 = -sl.halfLength + ((2 * sl.halfLength) / steps) * i;
      const z1 = z0 + (2 * sl.halfLength) / steps;
      const xAt = (z: number): number => sx * (sideX(c, z, yc) + sl.width * 0.2);
      out.trim.push(
        beam(`${n}_sill${sx}${i}`, scene, V(xAt(z0), yc, z0), V(xAt(z1), yc, z1), sl.width / 2, (sl.y1 - sl.y0) / 2),
      );
    }
    const sv = a.sideVent;
    if (sv)
      out.trim.push(
        box(`${n}_vent${sx}`, scene, 0.012, sv.height, sv.length, sx * (sideX(c, sv.z, sv.y) + 0.001), sv.y, sv.z),
      );
    const hd = a.handle;
    if (hd)
      out.trim.push(
        box(`${n}_handle${sx}`, scene, 0.012, 0.022, 0.13, sx * (sideX(c, hd.z, hd.y) + 0.001), hd.y, hd.z),
      );
  }

  // ------------------------------------------------------------------ an open bed is a separate box: a panel gap at its front wall
  if (p.bed) {
    const z = p.bed.z0 + 0.012;
    const y0 = bodySection(c, z).yb + 0.03;
    const y1 = bodySection(c, z).shell[4]![1];
    for (const sx of [-1, 1])
      out.trim.push(
        box(
          `${n}_bedGap${sx}`,
          scene,
          0.012,
          y1 - y0,
          0.012,
          sx * (Math.max(...[0, 0.25, 0.5, 0.75, 1].map((t) => sideX(c, z, y0 + (y1 - y0) * t))) + 0.001),
          (y0 + y1) / 2,
          z,
        ),
      );
  }

  // ------------------------------------------------------------------ rear: diffuser with fins, plate recess, exhausts
  const df = a.diffuser;
  const dh = df.y1 - df.y0;
  out.trim.push(box(`${n}_diffuser`, scene, df.halfWidth * 2, dh, 0.02, 0, (df.y0 + df.y1) / 2, tailZ - 0.002));
  for (let i = 0; i < df.fins; i++) {
    const x = (i - (df.fins - 1) / 2) * 0.2;
    out.trim.push(
      box(
        `${n}_fin${i}`,
        scene,
        0.014,
        dh,
        0.07 + df.finLength,
        x,
        (df.y0 + df.y1) / 2,
        tailZ - df.finLength / 2 + 0.035 - 0.0,
      ),
    );
  }
  const pl2 = c.p.panels.rearDoors ? { y: c.p.panels.bumperR.y, x: c.p.taillight.xInner - 0.02 } : null;
  const pl = a.plate;
  if (pl) {
    out.trim.push(box(`${n}_plateRecess`, scene, pl.halfWidth * 2, pl.height, 0.012, 0, pl.y, tailZ - 0.004));
    out.metal.push(box(`${n}_plate`, scene, pl.halfWidth * 2 - 0.02, pl.height - 0.02, 0.004, 0, pl.y, tailZ - 0.011));
  }
  const ex = a.exhaust;
  for (const sx of [-1, 1]) {
    const ro = ex.radius;
    const ri = ro - 0.01;
    const tube = lathe(
      `${n}_exTube${sx}`,
      scene,
      [
        [ri, ex.length / 2],
        [ro, ex.length / 2],
        [ro, -ex.length / 2],
        [ri, -ex.length / 2],
        [ri, ex.length / 2],
      ],
      14,
    );
    tube.rotation.x = Math.PI / 2;
    tube.position.set(sx * ex.x, ex.y, ex.tipZ + ex.length / 2);
    out.metal.push(tube);
    const inner = MeshBuilder.CreateCylinder(
      `${n}_exInner${sx}`,
      { diameter: ri * 2 + 0.002, height: 0.01, tessellation: 14 },
      scene,
    );
    inner.rotation.x = Math.PI / 2;
    inner.position.set(sx * ex.x, ex.y, ex.tipZ + 0.045);
    out.trim.push(inner);
  }

  // ------------------------------------------------------------------ rear wing (swan-neck mounts, shaped end plates) or lip spoiler
  const r = a.rear;
  const deckY = (z: number): number => surfaceY(c, z, r.mountX);
  if (r.kind === "wing" || r.kind === "bigWing") {
    const chord = (s: number): [number, number] => [
      r.leadZ + (r.trailZ - r.leadZ) * s,
      r.leadY + (r.trailY - r.leadY) * s,
    ];
    const thick = (s: number): number => (r.thickness / 2) * Math.pow(Math.min(1, s * 7), 0.5) * (1 - 0.8 * s);
    const ss = [0.01, 0.06, 0.2, 0.45, 0.7, 0.9, 1.0];
    const topPts = ss.map((s) => [chord(s)[0], chord(s)[1] + thick(s)] as [number, number]);
    const botPts = ss
      .slice(1, -1)
      .reverse()
      .map((s) => [chord(s)[0], chord(s)[1] - thick(s)] as [number, number]);
    const loop = [...topPts, ...botPts];
    const at = (x: number): Vector3[] => loop.map(([z, y]) => V(x, y, z));
    out.trim.push(
      ribbon(`${n}_wing`, [at(-r.halfSpan), at(r.halfSpan)], true, scene, (q) => {
        const s = (q.z - r.leadZ) / (r.trailZ - r.leadZ);
        return V(0, q.y - chord(Math.min(1, Math.max(0, s)))[1], 0);
      }),
    );
    const yb0 = Math.min(r.leadY, r.trailY) - 0.03;
    const pz = (s: number): number => r.leadZ + (r.trailZ - r.leadZ) * s;
    const plate: [number, number][] = [
      [pz(0.05), yb0],
      [pz(1.04), yb0],
      [pz(1.04), yb0 + r.plateHeight],
      [pz(0.4), yb0 + r.plateHeight * 0.82],
      [pz(0.05), yb0 + r.plateHeight * 0.42],
    ];
    for (const sx of [-1, 1]) {
      const x0 = sx * (r.halfSpan - 0.002); // thin plate flush against the wing tip
      out.paint.push(
        prism(
          `${n}_endplate${sx}`,
          scene,
          plate.map(([z, y]) => V(x0, y, z)),
          V(sx * 0.008, 0, 0),
        ),
      );
      const zm = pz(0.15);
      const yUnder = chord(0.5)[1] - 0.02;
      const pts =
        r.kind === "bigWing"
          ? [V(sx * r.mountX, deckY(pz(0.5)) - 0.03, pz(0.5)), V(sx * r.mountX, yUnder + 0.01, pz(0.5))]
          : [
              V(sx * r.mountX, deckY(zm) - 0.03, zm),
              V(sx * r.mountX, yUnder - 0.1, zm),
              V(sx * r.mountX, yUnder - 0.04, pz(0.5)),
              V(sx * r.mountX, yUnder + 0.01, pz(0.5)),
            ];
      for (let i = 0; i < pts.length - 1; i++)
        out.trim.push(
          beam(
            `${n}_mount${sx}${i}`,
            scene,
            pts[i]!,
            pts[i + 1]!,
            r.kind === "bigWing" ? 0.02 : 0.016,
            r.kind === "bigWing" ? 0.045 : 0.03,
          ),
        );
    }
  } else if (r.kind === "rollBar") {
    // a tube hoop over the front of the bed: two uprights standing on the wall tops, a top tube and a lower cross tube
    const tube = r.thickness;
    const half = r.halfSpan;
    const z = r.leadZ;
    const baseY = surfaceY(c, z, half) - 0.01;
    const lowY = baseY + (r.leadY - baseY) * 0.45;
    for (const sx of [-1, 1])
      out.metal.push(
        beam(
          `${n}_rollBarPost${sx}`,
          scene,
          V(sx * half, baseY, z),
          V(sx * half, r.leadY + tube / 2, z),
          tube / 2,
          tube / 2,
        ),
      );
    out.metal.push(box(`${n}_rollBarTop`, scene, 2 * half, tube, tube, 0, r.leadY, z));
    out.metal.push(box(`${n}_rollBarLow`, scene, 2 * half, tube * 0.8, tube * 0.8, 0, lowY, z));
  } else if (r.kind === "none") {
    // no aero on the tail (a panel van)
  } else if (r.kind === "ducktail") {
    const yD = deckY(r.leadZ) - 0.01;
    const th = r.thickness;
    const base = (x: number): Vector3[] => [
      V(x, yD, r.leadZ),
      V(x, yD + 0.25 * th, r.trailZ),
      V(x, yD + th, r.trailZ),
      V(x, yD + 0.75 * th, r.trailZ + 0.35 * (r.leadZ - r.trailZ)),
    ];
    out.paint.push(prism(`${n}_lip`, scene, base(-r.halfSpan), V(2 * r.halfSpan, 0, 0)));
  } else {
    // roof spoiler over the hatch: a plate overhanging the roof's rear edge, with small end fins
    const yR = roofY(c, r.leadZ) - 0.01;
    const th = r.thickness;
    const poly = (x: number, grow: number): Vector3[] => [
      V(x, yR, r.leadZ),
      V(x, yR - 0.04, r.trailZ),
      V(x, yR - 0.04 + th + grow, r.trailZ),
      V(x, yR + 0.7 * th + grow, r.leadZ),
    ];
    out.paint.push(prism(`${n}_roofSpoiler`, scene, poly(-r.halfSpan, 0), V(2 * r.halfSpan, 0, 0)));
    for (const sx of [-1, 1])
      out.paint.push(prism(`${n}_spoilerFin${sx}`, scene, poly(sx * r.halfSpan, 0.03), V(sx * 0.012, 0, 0)));
  }

  // ------------------------------------------------------------------ class accents
  const ac = p.accents;
  if (ac.pushBar) {
    const pb = ac.pushBar;
    const bz = noseZ + pb.out;
    const ym = (pb.y0 + pb.y1) / 2;
    for (const y of [pb.y0, ym, pb.y1])
      out.metal.push(box(`${n}_pbBar${y}`, scene, pb.halfWidth * 2, pb.tube, pb.tube, 0, y, bz));
    for (const sx of [-1, 1]) {
      for (const xf of [1, 0.45]) {
        out.metal.push(
          beam(
            `${n}_pbPost${sx}${xf}`,
            scene,
            V(sx * pb.halfWidth * xf, pb.y0, bz),
            V(sx * pb.halfWidth * xf, pb.y1, bz),
            pb.tube / 2,
            pb.tube / 2,
          ),
        );
        out.trim.push(
          beam(
            `${n}_pbStay${sx}${xf}`,
            scene,
            V(sx * pb.halfWidth * xf, ym, bz),
            V(sx * pb.halfWidth * xf, ym, noseZ - 0.02),
            0.03,
            0.02,
          ),
        );
      }
    }
  }
  if (ac.cladding) {
    const cl = ac.cladding;
    const N = 24;
    for (const az of c.axles)
      for (const sx of [-1, 1]) {
        const ring = (rho: number): Vector3[] =>
          Array.from({ length: N + 1 }, (_, i) => {
            const th = ((-10 + (200 * i) / N) * Math.PI) / 180;
            const z = az + (rho * Math.cos(th)) / c.sz;
            const y = c.axleY + rho * Math.sin(th);
            return V(sx * (sideX(c, z, y) + cl.lift), y, z);
          });
        out.trim.push(
          ribbon(
            `${n}_clad${az > 0 ? "f" : "r"}${sx}`,
            [ring(c.archR + (cl.inner ?? 0.004)), ring(c.archR + cl.arch)],
            false,
            scene,
            (q) => V(q.x, 0, 0),
          ),
        );
      }
  }
  if (ac.towHook) {
    for (const sx of [-1, 1]) {
      out.trim.push(
        box(`${n}_hookPlate${sx}`, scene, 0.06, 0.05, 0.01, sx * ac.towHook.x, ac.towHook.y, noseZ + 0.008),
      );
      const ring = MeshBuilder.CreateTorus(
        `${n}_hook${sx}`,
        { diameter: 0.06, thickness: 0.014, tessellation: 12 },
        scene,
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.set(sx * ac.towHook.x, ac.towHook.y - 0.01, noseZ + 0.03);
      out.metal.push(ring);
    }
  }
  if (ac.mudFlaps) {
    const mf = ac.mudFlaps;
    for (const az of c.axles)
      for (const sx of [-1, 1]) {
        const z = az - (c.archR + 0.02) / c.sz;
        const yb = bodySection(c, z).yb;
        out.trim.push(
          box(
            `${n}_flap${az > 0 ? "f" : "r"}${sx}`,
            scene,
            mf.width,
            mf.height,
            0.012,
            (sx * c.spec.trackHalf) / c.sx,
            yb + 0.02 - mf.height / 2,
            z,
          ),
        );
      }
  }
  if (ac.roofScoop) {
    const rs = ac.roofScoop;
    const yb = (z: number): number => roofY(c, z) - 0.02;
    const w = rs.halfWidth;
    out.paint.push(
      hexa(`${n}_scoop`, scene, [
        V(-w, yb(rs.zFront), rs.zFront),
        V(w, yb(rs.zFront), rs.zFront),
        V(w, yb(rs.zRear), rs.zRear),
        V(-w, yb(rs.zRear), rs.zRear),
        V(-w, roofY(c, rs.zFront) + rs.height, rs.zFront),
        V(w, roofY(c, rs.zFront) + rs.height, rs.zFront),
        V(w, roofY(c, rs.zRear) + 0.004, rs.zRear),
        V(-w, roofY(c, rs.zRear) + 0.004, rs.zRear),
      ]),
    );
    out.trim.push(
      box(
        `${n}_scoopMouth`,
        scene,
        2 * w - 0.04,
        rs.height * 0.6,
        0.008,
        0,
        roofY(c, rs.zFront) + rs.height * 0.5,
        rs.zFront + 0.002,
      ),
    );
  }
  if (ac.hoodScoop) {
    // like the roof scoop, but standing on the hood's centre line: the mouth faces the nose
    const hs = ac.hoodScoop;
    const yb = (z: number): number => surfaceY(c, z, 0) - 0.02;
    const w = hs.halfWidth;
    const top = (z: number): number => surfaceY(c, z, 0);
    out.paint.push(
      hexa(`${n}_hoodScoop`, scene, [
        V(-w, yb(hs.zFront), hs.zFront),
        V(w, yb(hs.zFront), hs.zFront),
        V(w, yb(hs.zRear), hs.zRear),
        V(-w, yb(hs.zRear), hs.zRear),
        V(-w * 0.8, top(hs.zFront) + hs.height, hs.zFront),
        V(w * 0.8, top(hs.zFront) + hs.height, hs.zFront),
        V(w, top(hs.zRear) + 0.004, hs.zRear),
        V(-w, top(hs.zRear) + 0.004, hs.zRear),
      ]),
    );
    out.trim.push(
      box(
        `${n}_hoodScoopMouth`,
        scene,
        2 * w * 0.8 - 0.04,
        hs.height * 0.6,
        0.008,
        0,
        top(hs.zFront) + hs.height * 0.5,
        hs.zFront + 0.002,
      ),
    );
  }
  if (ac.doors) {
    // a four-door body: panel gaps down the flank at the door edges and the B pillar, and the rear door's handle
    const dr = ac.doors;
    for (const sx of [-1, 1]) {
      dr.gaps.forEach((z, i) => {
        const ys = [0, 0.25, 0.5, 0.75, 1].map((t) => dr.y0 + (dr.y1 - dr.y0) * t);
        const x = Math.max(...ys.map((y) => sideX(c, z, y)));
        out.trim.push(
          box(`${n}_doorGap${sx}${i}`, scene, 0.012, dr.y1 - dr.y0, 0.01, sx * (x + 0.001), (dr.y0 + dr.y1) / 2, z),
        );
      });
      dr.handles.forEach((hd, i) =>
        out.trim.push(
          box(`${n}_handle2${sx}${i}`, scene, 0.012, 0.022, 0.13, sx * (sideX(c, hd.z, hd.y) + 0.001), hd.y, hd.z),
        ),
      );
    }
  }
  if (ac.slider) {
    // a sliding side door on the cargo box: panel gaps at both ends and a long rail along the flank, no glass
    const sl2 = ac.slider;
    const flankX = (z: number, y0: number, y1: number): number =>
      Math.max(...[0, 0.25, 0.5, 0.75, 1].map((t) => sideX(c, z, y0 + (y1 - y0) * t)));
    for (const sx of [-1, 1]) {
      [sl2.z0, sl2.z1].forEach((z, i) => {
        out.trim.push(
          box(
            `${n}_slideGap${sx}${i}`,
            scene,
            0.012,
            sl2.y1 - sl2.y0,
            0.01,
            sx * (flankX(z, sl2.y0, sl2.y1) + 0.001),
            (sl2.y0 + sl2.y1) / 2,
            z,
          ),
        );
      });
      const zc = (sl2.railZ0 + sl2.railZ1) / 2;
      const len = Math.abs(sl2.railZ0 - sl2.railZ1);
      out.trim.push(
        box(
          `${n}_slideRail${sx}0`,
          scene,
          0.016,
          0.022,
          len,
          sx *
            (Math.max(sideX(c, sl2.railZ0, sl2.railY), sideX(c, sl2.railZ1, sl2.railY), sideX(c, zc, sl2.railY)) +
              0.002),
          sl2.railY,
          zc,
        ),
      );
      // the door's lower edge
      out.trim.push(
        box(
          `${n}_slideRail${sx}1`,
          scene,
          0.012,
          0.012,
          Math.abs(sl2.z0 - sl2.z1),
          sx * (flankX((sl2.z0 + sl2.z1) / 2, sl2.y0, sl2.y0) + 0.001),
          sl2.y0,
          (sl2.z0 + sl2.z1) / 2,
        ),
      );
    }
  }
  if (ac.rearDoorDetails && pl2) {
    // twin rear doors: a hinge strip on each outer edge, a handle each side of the centre and the centre gap
    const dy0 = pl2.y;
    const dy1 = bodySection(c, tailZ).shell[7]![1];
    const hx = pl2.x;
    const zf2 = tailZ - 0.004;
    for (const sx of [-1, 1]) {
      out.trim.push(
        box(
          `${n}_rdHinge${sx}0`,
          scene,
          0.014,
          dy1 - dy0 - 0.06,
          0.012,
          sx * (hx - 0.007),
          (dy0 + dy1) / 2,
          zf2 - 0.002,
        ),
      );
      // the door's inside: a dark lining behind the skin, so a door that hangs open has a back (the sheets are one-sided) and
      // its handle does not stand alone
      out.trim.push(
        box(
          `${n}_rdLining${sx}0`,
          scene,
          hx - 0.06,
          dy1 - dy0 - 0.1,
          0.02,
          sx * (hx / 2),
          (dy0 + dy1) / 2 - 0.02,
          tailZ + 0.03,
        ),
      );
      out.metal.push(
        box(`${n}_rdHandle${sx}0`, scene, 0.025, 0.2, 0.02, sx * 0.07, ac.rearDoorDetails.handleY, zf2 - 0.006),
      );
    }
    out.trim.push(box(`${n}_rdGap`, scene, 0.014, dy1 - dy0, 0.012, 0, (dy0 + dy1) / 2, zf2 - 0.002));
  }
  if (ac.roofRack) {
    const rk = ac.roofRack;
    const zc = (rk.z0 + rk.z1) / 2;
    const len = Math.abs(rk.z0 - rk.z1);
    const top = (z: number): number => surfaceY(c, z, 0);
    for (const sx of [-1, 1]) {
      out.metal.push(
        box(`${n}_roofRail${sx}0`, scene, rk.tube, rk.tube, len, sx * rk.halfWidth, top(zc) + rk.height, zc),
      );
      for (const z of [rk.z0, rk.z1])
        out.metal.push(
          box(
            `${n}_roofRail${sx}${z > zc ? 1 : 2}`,
            scene,
            rk.tube,
            rk.height,
            rk.tube,
            sx * rk.halfWidth,
            top(z) + rk.height / 2,
            z,
          ),
        );
    }
    for (let i = 0; i < rk.bars; i++) {
      const z = rk.z0 + ((rk.z1 - rk.z0) * i) / Math.max(1, rk.bars - 1);
      out.metal.push(
        box(`${n}_roofBar${i}`, scene, 2 * rk.halfWidth, rk.tube * 0.8, rk.tube * 0.8, 0, top(z) + rk.height, z),
      );
    }
  }
  if (ac.blades) {
    const bl = ac.blades;
    const zc = (bl.z0 + bl.z1) / 2;
    const yc = (bl.y0 + bl.y1) / 2;
    for (const sx of [-1, 1]) {
      out.trim.push(
        box(
          `${n}_bladeIntake${sx}`,
          scene,
          0.012,
          bl.y1 - bl.y0,
          bl.z1 - bl.z0,
          sx * (sideX(c, zc, yc) + 0.002),
          yc,
          zc,
        ),
      );
      for (const yy of [bl.y1, yc]) {
        const x0 = sideX(c, bl.z1, yy) - 0.004;
        const x1 = sideX(c, bl.z0, yy) - 0.004;
        const base = [
          V(sx * x0, yy, bl.z1),
          V(sx * x1, yy, bl.z0),
          V(sx * (x1 + bl.out), yy, bl.z0 + 0.04),
          V(sx * (x0 + bl.out), yy, bl.z1 + 0.0),
        ];
        out.paint.push(prism(`${n}_blade${sx}${yy}`, scene, base, V(0, 0.012, 0)));
      }
    }
  }
  if (ac.auxLights) {
    const al = ac.auxLights;
    const onBar = !!(al.onBar && ac.pushBar);
    const fz = onBar ? noseZ + ac.pushBar!.out + ac.pushBar!.tube / 2 : noseZ + 0.004;
    const ay = onBar ? ac.pushBar!.y1 : al.y;
    for (const sx of [-1, 1]) {
      const rimM = MeshBuilder.CreateCylinder(
        `${n}_auxRim${sx}`,
        { diameter: al.radius * 2 + 0.02, height: 0.006, tessellation: 16 },
        scene,
      );
      rimM.rotation.x = Math.PI / 2;
      rimM.position.set(sx * al.x, ay, fz + 0.004);
      out.metal.push(rimM);
      const lens = MeshBuilder.CreateCylinder(
        `${n}_aux${sx}`,
        { diameter: al.radius * 2, height: 0.006, tessellation: 16 },
        scene,
      );
      lens.rotation.x = Math.PI / 2;
      lens.position.set(sx * al.x, ay, fz + 0.0085);
      out.head.push(lens);
    }
  }

  // ------------------------------------------------------------------ suspension silhouettes in the wells
  const tyreIn = (c.spec.trackHalf - p.wheel.tyreHalfWidth + 0.03) / c.sx;
  for (const az of c.axles) {
    for (const sx of [-1, 1]) {
      for (const [dy, dz] of [
        [0.09, 0.07],
        [-0.1, -0.06],
      ] as const) {
        const y = c.axleY + dy;
        const name = `${n}_arm${az > 0 ? "f" : "r"}${sx}${dy > 0 ? "u" : "l"}`;
        out.trim.push(
          beam(
            name,
            scene,
            V(sx * (c.xin - 0.03), y, az + dz / c.sz),
            V(sx * tyreIn, c.axleY + dy * 0.2, az),
            0.012,
            0.012,
            0.016,
            0.016,
          ),
        );
      }
    }
  }
  return out;
}
