// Unit suites for the pure geometry of the v31 world-event visuals (src/effects/worldModels.ts): every model's material groups exist, the
// meshes are well formed (finite, in range, unit normals, winding agrees with the normals, hull normals point outward), they fit the
// collision boxes they stand for (train box, airliner span and length, wheels on the ground, bascule leaf), the airliner's low level of
// detail is much cheaper, the boulders are deterministic, irregular and outward facing and the reticle lies flat.
import { TUNING } from "../config/tuning";
import type { Soup } from "../scenery/CityGeometry";
import {
  WORLD_MATS,
  airlinerParts,
  basculeLeafParts,
  boomParts,
  boulderMesh,
  cableParts,
  coachParts,
  containerParts,
  crossingLampParts,
  crossingMastParts,
  freightParts,
  gantryParts,
  locomotiveParts,
  reticleParts,
  spreaderParts,
  triangleCount,
  trolleyParts,
} from "../effects/worldModels";
import type { ModelParts } from "../effects/worldModels";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const W = TUNING.world;
const AIR = { lengthM: W.aircraft.lengthM, spanM: W.aircraft.spanM, radiusM: W.aircraft.fuselageRadiusM, wheelToCentreM: W.aircraft.wheelToCentreM };

interface Named {
  name: string;
  parts: ModelParts;
}

function allModels(): Named[] {
  const T = W.train;
  const list: Named[] = [
    { name: "locomotive", parts: locomotiveParts(T.locoLengthM, T.widthM, T.heightM) },
    { name: "coach", parts: coachParts(T.coachLengthM, T.widthM, T.heightM) },
    { name: "airliner lod0", parts: airlinerParts(AIR, 0) },
    { name: "airliner lod1", parts: airlinerParts(AIR, 1) },
    { name: "bascule leaf", parts: basculeLeafParts(W.bascule.widthM, W.bascule.thickM, 12) },
    { name: "container", parts: containerParts(12, 2.5, 2.6, 1) },
    { name: "gantry", parts: gantryParts({ span: 11, height: 16.8 }) },
    { name: "trolley", parts: trolleyParts() },
    { name: "spreader", parts: spreaderParts(12, 2.5) },
    { name: "cable", parts: cableParts() },
    { name: "crossing mast", parts: crossingMastParts() },
    { name: "boom", parts: boomParts(7.6) },
  ];
  for (let v = 0; v < 3; v++) list.push({ name: `freight ${v}`, parts: freightParts(v, T.freightLengthM, T.widthM, T.heightM) });
  return list;
}

function soupsOf(m: ModelParts): [string, Soup][] {
  return Object.keys(m).map((k) => [k, m[k]!]);
}

function wellFormed(r: UnitRecorder): void {
  for (const mod of allModels()) {
    const keys = Object.keys(mod.parts);
    r.ok(`${mod.name}: every material group is known (${keys.join(",")})`, keys.every((k) => WORLD_MATS[k] !== undefined));
    let bad = 0;
    let badNormal = 0;
    let badWind = 0;
    let tris = 0;
    for (const [, s] of soupsOf(mod.parts)) {
      const n = s.pos.length / 3;
      if (s.nor.length !== s.pos.length) bad++;
      for (const v of s.pos) if (!Number.isFinite(v)) bad++;
      for (const i of s.idx) if (i < 0 || i >= n) bad++;
      for (let i = 0; i < n; i++) {
        const l = Math.hypot(s.nor[i * 3]!, s.nor[i * 3 + 1]!, s.nor[i * 3 + 2]!);
        if (Math.abs(l - 1) > 1e-3) badNormal++;
      }
      for (let t = 0; t < s.idx.length; t += 3) {
        const a = s.idx[t]! * 3;
        const b = s.idx[t + 1]! * 3;
        const c = s.idx[t + 2]! * 3;
        // Babylon's front face: (p1 - p2) x (p3 - p2) must agree with the stored normals
        const ux = s.pos[a]! - s.pos[b]!;
        const uy = s.pos[a + 1]! - s.pos[b + 1]!;
        const uz = s.pos[a + 2]! - s.pos[b + 2]!;
        const vx = s.pos[c]! - s.pos[b]!;
        const vy = s.pos[c + 1]! - s.pos[b + 1]!;
        const vz = s.pos[c + 2]! - s.pos[b + 2]!;
        const gx = uy * vz - uz * vy;
        const gy = uz * vx - ux * vz;
        const gz = ux * vy - uy * vx;
        const area = Math.hypot(gx, gy, gz);
        if (area < 1e-9) continue; // a degenerate sliver (a tip ring): no winding to judge
        const dot = gx * (s.nor[a]! + s.nor[b]! + s.nor[c]!) + gy * (s.nor[a + 1]! + s.nor[b + 1]! + s.nor[c + 1]!) + gz * (s.nor[a + 2]! + s.nor[b + 2]! + s.nor[c + 2]!);
        if (dot < 0) badWind++;
        tris++;
      }
    }
    r.eq(`${mod.name}: finite, indices in range`, bad, 0);
    r.eq(`${mod.name}: unit normals`, badNormal, 0);
    r.eq(`${mod.name}: winding agrees with the normals (${tris} triangles)`, badWind, 0);
  }
}

function bounds(mod: ModelParts): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const [, s] of soupsOf(mod)) {
    for (let i = 0; i < s.pos.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = s.pos[i + k]!;
        if (v < min[k]!) min[k] = v;
        if (v > max[k]!) max[k] = v;
      }
    }
  }
  return { min, max };
}

function fit(r: UnitRecorder): void {
  const T = W.train;
  const hx = T.widthM / 2 + 0.12;
  const hy = T.heightM / 2 + 0.1;
  const trains: [string, ModelParts, number][] = [
    ["locomotive", locomotiveParts(T.locoLengthM, T.widthM, T.heightM), T.locoLengthM],
    ["coach", coachParts(T.coachLengthM, T.widthM, T.heightM), T.coachLengthM],
    ["boxcar", freightParts(0, T.freightLengthM, T.widthM, T.heightM), T.freightLengthM],
    ["tanker", freightParts(1, T.freightLengthM, T.widthM, T.heightM), T.freightLengthM],
    ["flatbed", freightParts(2, T.freightLengthM, T.widthM, T.heightM), T.freightLengthM],
  ];
  for (const [name, parts, len] of trains) {
    const b = bounds(parts);
    r.ok(`${name} stays inside its collision box`, b.max[0] <= hx && b.min[0] >= -hx && b.max[1] <= hy && b.min[1] >= -hy - 0.2 && b.max[2] <= len / 2 + 0.05 && b.min[2] >= -len / 2 - 0.05, JSON.stringify(b), `x<=${hx} y<=${hy} z<=${len / 2}`);
    r.ok(`${name} fills most of its length`, b.max[2] - b.min[2] > len * 0.9);
  }
  const p = bounds(airlinerParts(AIR, 0));
  r.range("airliner length", p.max[2] - p.min[2], AIR.lengthM * 0.95, AIR.lengthM + 1);
  r.range("airliner span", p.max[0] - p.min[0], AIR.spanM * 0.9, AIR.spanM + 1);
  r.ok("airliner wheels do not go below the ground contact", p.min[1] >= -AIR.wheelToCentreM - 0.05, String(p.min[1]), `>= ${-AIR.wheelToCentreM}`);
  r.ok("airliner wheels reach the ground", p.min[1] <= -AIR.wheelToCentreM + 0.3, String(p.min[1]));
  const lod0 = triangleCount(airlinerParts(AIR, 0));
  const lod1 = triangleCount(airlinerParts(AIR, 1));
  r.ok("the low level of detail is at least 3x cheaper", lod1 * 3 <= lod0, `${lod1} vs ${lod0}`, "lod1 * 3 <= lod0");
  const lb = bounds(basculeLeafParts(W.bascule.widthM, W.bascule.thickM, 12));
  r.ok("the bascule leaf is as wide and long as its collider", lb.max[0] >= W.bascule.widthM / 2 - 0.05 && lb.max[2] <= 6 + 0.05 && lb.min[2] >= -6 - 0.05, JSON.stringify(lb));
  r.ok("the bascule leaf has railings above the deck", lb.max[1] > W.bascule.thickM / 2 + 1.2);
  const cb = bounds(containerParts(12, 2.5, 2.6, 0));
  r.ok("the container fits its 12 x 2.5 x 2.6 box", cb.max[0] <= 1.3 && cb.max[1] <= 1.4 && cb.max[2] <= 6.05 && cb.min[2] >= -6.05, JSON.stringify(cb));
  r.ok("the container is corrugated (many ribs)", triangleCount(containerParts(12, 2.5, 2.6, 0)) > 400);
  const sizes = [triangleCount(locomotiveParts(T.locoLengthM, T.widthM, T.heightM)), triangleCount(freightParts(0, 14.5, T.widthM, T.heightM)), triangleCount(freightParts(2, 14.5, T.widthM, T.heightM)), lod0];
  r.ok("every model stays cheap (< 12000 triangles)", sizes.every((n) => n < 12000), JSON.stringify(sizes));
  r.ok("the models are not trivial (> 150 triangles)", sizes.every((n) => n > 150), JSON.stringify(sizes));
}

function hullOutward(r: UnitRecorder): void {
  // the fuselage rings: every vertex's normal points away from the axis
  const m = airlinerParts(AIR, 0);
  let n = 0;
  let inward = 0;
  for (const key of ["planeBody", "planeBelly"]) {
    const s = m[key];
    if (!s) continue;
    for (let i = 0; i < s.pos.length; i += 3) {
      const x = s.pos[i]!;
      const y = s.pos[i + 1]!;
      const z = s.pos[i + 2]!;
      if ((Math.abs(z - 22) > 1e-6 && Math.abs(z + 14) > 1e-6) || Math.hypot(x, y) < 2.9 || Math.hypot(x, y) > 3.2) continue;
      n++;
      if (x * s.nor[i]! + y * s.nor[i + 1]! + z * 0 + 0 < 0) inward++;
    }
  }
  r.ok("fuselage section vertices were found", n > 100, String(n), "> 100");
  r.eq("fuselage normals point outward", inward, 0);
  const lod1 = airlinerParts(AIR, 1);
  r.ok("the low level of detail has no windows or gear", lod1.glass === undefined && lod1.dark === undefined);
  r.ok("the full airliner has windows", (m.glass?.triangles ?? 0) > 40);
}

function rocksAndReticle(r: UnitRecorder): void {
  const a = boulderMesh(3);
  const b = boulderMesh(3);
  const c = boulderMesh(4);
  r.eq("a boulder is deterministic", a.pos.join(","), b.pos.join(","));
  r.ok("different seeds give different rocks", a.pos.join(",") !== c.pos.join(","));
  r.eq("a boulder is a twice-subdivided icosahedron (320 triangles)", a.idx.length / 3, 320);
  let lo = Infinity;
  let hi = 0;
  let inward = 0;
  for (let t = 0; t < a.idx.length; t += 3) {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let k = 0; k < 3; k++) {
      const i = a.idx[t + k]! * 3;
      const rad = Math.hypot(a.pos[i]!, a.pos[i + 1]!, a.pos[i + 2]!);
      lo = Math.min(lo, rad);
      hi = Math.max(hi, rad);
      cx += a.pos[i]!;
      cy += a.pos[i + 1]!;
      cz += a.pos[i + 2]!;
    }
    const i0 = a.idx[t]! * 3;
    if (a.nor[i0]! * cx + a.nor[i0 + 1]! * cy + a.nor[i0 + 2]! * cz <= 0) inward++;
  }
  r.range("the rock stays near unit radius (smallest)", lo, 0.3, 1.0);
  r.range("the rock stays near unit radius (largest)", hi, 0.9, 1.7);
  r.ok("the rock is irregular (radius spread > 25%)", hi / lo > 1.25, (hi / lo).toFixed(2), "> 1.25");
  r.eq("every rock face points outward", inward, 0);
  const ret = reticleParts();
  let flat = 0;
  for (let i = 0; i < ret.pos.length; i += 3) if (ret.pos[i + 1] !== 0 || ret.nor[i] !== 0 || ret.nor[i + 1] !== 1 || ret.nor[i + 2] !== 0) flat++;
  r.eq("the reticle lies flat on the ground (normal +y, all at y = 0)", flat, 0);
  const mast = crossingMastParts();
  r.ok("the crossing mast has a pole, crossbuck and lamp housings", triangleCount(mast) > 60);
  r.ok("each wig-wag side has lamp discs facing both ways", crossingLampParts(-1).triangles >= 20 && crossingLampParts(1).triangles >= 20);
}

export function worldModelSuites(): UnitSuite[] {
  return [
    { name: "unit: world models are well formed (groups, normals, winding)", run: wellFormed },
    { name: "unit: world models fit their collision boxes and levels of detail", run: fit },
    { name: "unit: airliner hull normals face outward, no windows in the low level", run: hullOutward },
    { name: "unit: boulders are irregular and outward, the reticle is flat", run: rocksAndReticle },
  ];
}
