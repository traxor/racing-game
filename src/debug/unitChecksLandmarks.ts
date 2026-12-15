// unit: landmarks (src/track/landmarks.ts colliders, src/scenery/LandmarkModels.ts geometry): every kind's boxes stay inside
// its footprint and keep the passage clear; the models fit their nominal footprint, have finite normals and stay inside
// the triangle budget (all ten together <= 200k, which also bounds the draw calls: one per surface class used).
import type { LandmarkKind, LandmarkSpec } from "../maps/types";
import { LANDMARK_MATS, buildModel, modelBounds, modelOptions, placeLandmark } from "../scenery/LandmarkModels";
import { Soup } from "../scenery/CityGeometry";
import { LANDMARK_NOMINAL, landmarkBoxes, modelFrame } from "../track/landmarks";
import { NEW_YORK_KINDS } from "../track/landmarksNewYork";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

// the Stockholm kinds (the New York ones are checked in unitChecksNewYork.ts)
const NY: readonly string[] = NEW_YORK_KINDS;
/** Small or plain London kinds (an obelisk, a pylon, slab towers): fewer triangles and surface classes than a church. */
const SIMPLE: ReadonlySet<LandmarkKind> = new Set<LandmarkKind>([
  "cleopatrasNeedle",
  "horseGuards",
  "admiraltyArch",
  "brickViaduct",
  "millenniumBridge",
  "cenotaph",
  "walkieTalkie",
  "cheesegrater",
]);
const KINDS = (Object.keys(LANDMARK_NOMINAL) as LandmarkKind[]).filter((k) => !NY.includes(k));
const SCALE = 0.55;

function specOf(kind: LandmarkKind, heading: number, o: Partial<LandmarkSpec> = {}): LandmarkSpec {
  const n = LANDMARK_NOMINAL[kind];
  return { kind, x: 120, z: -340, heading, halfWidth: n.hw * SCALE, halfDepth: n.hd * SCALE, heightScale: 0.75, ...o };
}

/** World point to the spec's local (u, v). */
function toLocal(spec: LandmarkSpec, x: number, z: number): [number, number] {
  const dx = x - spec.x;
  const dz = z - spec.z;
  const c = Math.cos(spec.heading);
  const s = Math.sin(spec.heading);
  return [dx * c - dz * s, dx * s + dz * c];
}

function colliders(r: UnitRecorder): void {
  for (const kind of KINDS) {
    for (const heading of [0, 1.1, Math.PI]) {
      const spec = specOf(kind, heading);
      const boxes = landmarkBoxes(spec);
      r.range(`${kind} h=${heading.toFixed(1)}: 1..10 boxes`, boxes.length, 1, 10);
      let worst = 0;
      for (const b of boxes) {
        const c = Math.cos(b.heading);
        const s = Math.sin(b.heading);
        for (const [su, sv] of [
          [-1, -1],
          [-1, 1],
          [1, -1],
          [1, 1],
        ] as const) {
          const x = b.x + su * b.halfWidth * c + sv * b.halfDepth * s;
          const z = b.z - su * b.halfWidth * s + sv * b.halfDepth * c;
          const [u, v] = toLocal(spec, x, z);
          worst = Math.max(worst, Math.abs(u) - spec.halfWidth, Math.abs(v) - spec.halfDepth);
        }
        r.ok(`${kind}: box height positive`, b.height > 0 && b.halfWidth > 0 && b.halfDepth > 0);
      }
      r.ok(
        `${kind} h=${heading.toFixed(1)}: boxes inside the footprint (+0.5 m)`,
        worst <= 0.5,
        worst.toFixed(3),
        "<= 0.5",
      );
    }
  }
  // the centralstationen frame follows the longer axis
  const along = specOf("centralstationen", 0.4);
  const swapped = specOf("centralstationen", 0.4, { halfWidth: along.halfDepth, halfDepth: along.halfWidth });
  r.ok("centralstationen: not swapped when long along x", !modelFrame(along).swap);
  r.ok("centralstationen: swapped when long along z", modelFrame(swapped).swap);
  for (const spec of [along, swapped]) {
    let worst = 0;
    for (const b of landmarkBoxes(spec)) {
      const [u, v] = toLocal(spec, b.x, b.z);
      worst = Math.max(worst, Math.abs(u) + b.halfWidth - spec.halfWidth, Math.abs(v) + b.halfDepth - spec.halfDepth);
    }
    r.ok(`centralstationen swap=${modelFrame(spec).swap}: boxes inside`, worst <= 0.5, worst.toFixed(3), "<= 0.5");
  }
  // the passage of Riksdagshuset
  for (const passage of [3, 5, 8]) {
    const spec = specOf("riksdagshuset", 0.8, { passage });
    let nearest = Infinity;
    for (const b of landmarkBoxes(spec)) {
      const [u] = toLocal(spec, b.x, b.z);
      nearest = Math.min(nearest, Math.abs(u) - b.halfWidth);
    }
    r.ok(
      `riksdagshuset: passage ${passage} m clear either side of local x = 0`,
      nearest >= passage - 1e-6,
      nearest.toFixed(3),
      `>= ${passage}`,
    );
    r.ok(`riksdagshuset: both buildings stay (passage ${passage})`, landmarkBoxes(spec).length >= 2);
  }
}

function models(r: UnitRecorder): void {
  let total = 0;
  for (const kind of KINDS) {
    for (const detail of [true, false]) {
      const spec = specOf(kind, 0.7, kind === "riksdagshuset" ? { passage: 5 } : {});
      const model = buildModel(kind, modelOptions(spec, detail));
      const nom = LANDMARK_NOMINAL[kind];
      const b = modelBounds(model);
      const over = Math.max(-b.minU - nom.hw, b.maxU - nom.hw, -b.minV - nom.hd, b.maxV - nom.hd);
      r.ok(`${kind} model (detail ${detail}): inside the nominal footprint (+1 m)`, over <= 1, over.toFixed(3), "<= 1");
      r.ok(
        `${kind} model: starts at the ground, finite`,
        Number.isFinite(b.maxY) && b.minY >= -0.01,
        `${b.minY.toFixed(2)}..${b.maxY.toFixed(1)}`,
      );
      let tris = 0;
      let mats = 0;
      let bad = 0;
      for (const k of LANDMARK_MATS) {
        const s = model[k];
        tris += s.triangles;
        if (s.triangles > 0) mats++;
        for (const v of s.pos) if (!Number.isFinite(v)) bad++;
        for (let i = 0; i < s.nor.length; i += 3) {
          const l = Math.hypot(s.nor[i]!, s.nor[i + 1]!, s.nor[i + 2]!);
          if (!(l > 0.98 && l < 1.02)) bad++;
        }
        for (const i of s.idx) if (i < 0 || i >= s.pos.length / 3) bad++;
      }
      r.eq(`${kind} model (detail ${detail}): positions, normals, indices valid`, bad, 0);
      r.range(`${kind} model (detail ${detail}): triangles`, tris, SIMPLE.has(kind) ? 12 : 300, 60000);
      r.range(`${kind} model: surface classes used (draw calls)`, mats, SIMPLE.has(kind) ? 1 : 3, 8);
      if (detail) total += tris;
      // placed: counts preserved, vertices near the spec (a swapped frame keeps the winding valid)
      const placed = new Soup();
      for (const k of LANDMARK_MATS) placeLandmark(model[k], placed, spec, 5);
      r.eq(`${kind}: placement keeps the triangle count`, placed.triangles, tris);
    }
  }
  r.range("all landmark models together: triangles (budget 200k)", total, 8000, 200000);
  // the frame swap mirrors the winding: a placed swapped model still faces outward (box top normal up, winding by cross)
  const spec = specOf("centralstationen", 0, {
    halfWidth: LANDMARK_NOMINAL.centralstationen.hd * SCALE,
    halfDepth: LANDMARK_NOMINAL.centralstationen.hw * SCALE,
  });
  const placed = new Soup();
  placeLandmark(buildModel("centralstationen", modelOptions(spec, true)).sand, placed, spec, 0);
  let inward = 0;
  let faces = 0;
  for (let i = 0; i < placed.idx.length; i += 3) {
    const a = placed.idx[i]! * 3;
    const b = placed.idx[i + 1]! * 3;
    const c = placed.idx[i + 2]! * 3;
    const ux = placed.pos[a]! - placed.pos[b]!;
    const uy = placed.pos[a + 1]! - placed.pos[b + 1]!;
    const uz = placed.pos[a + 2]! - placed.pos[b + 2]!;
    const wx = placed.pos[c]! - placed.pos[b]!;
    const wy = placed.pos[c + 1]! - placed.pos[b + 1]!;
    const wz = placed.pos[c + 2]! - placed.pos[b + 2]!;
    const gx = uy * wz - uz * wy;
    const gy = uz * wx - ux * wz;
    const gz = ux * wy - uy * wx;
    if (Math.hypot(gx, gy, gz) < 1e-9) continue;
    faces++;
    if (gx * placed.nor[a]! + gy * placed.nor[a + 1]! + gz * placed.nor[a + 2]! < 0) inward++;
  }
  r.ok(
    "swapped centralstationen: winding agrees with the normals",
    faces > 0 && inward === 0,
    `${inward}/${faces}`,
    "0",
  );
}

export function landmarkSuites(): UnitSuite[] {
  return [
    { name: "unit: landmark colliders (inside the footprint, passage clear)", run: colliders },
    { name: "unit: landmark models (footprint, budget, valid geometry)", run: models },
  ];
}
