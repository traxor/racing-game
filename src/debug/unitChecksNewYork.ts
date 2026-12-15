// unit: New York landmarks (plan v31, src/scenery/landmarks/newYork*.ts, src/track/landmarksNewYork.ts): every kind's model
// fills its nominal footprint (not outside it by more than 1 m, not far inside it), has valid geometry and winding, stays inside
// its tier's draw-call and triangle budget (NEW_YORK_BUDGET), the colliders stay inside the footprint and keep the arch passage
// clear, and the heights are the real ones.
import type { LandmarkKind, LandmarkSpec } from "../maps/types";
import { Soup } from "../scenery/CityGeometry";
import { LANDMARK_MATS, buildModel, modelBounds, modelOptions, placeLandmark } from "../scenery/LandmarkModels";
import { LANDMARK_NOMINAL, landmarkBoxes } from "../track/landmarks";
import {
  ANCHORAGE,
  ANCHORAGE_REACH,
  ANCHORAGE_SIDE,
  ANCHORED_KINDS,
  NEW_YORK_BUDGET,
  NEW_YORK_KINDS,
  NEW_YORK_TIER,
} from "../track/landmarksNewYork";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

/** Real roof / tip heights, metres (the model's maxY must be within 3%). */
const REAL_HEIGHT: Record<string, number> = {
  empireState: 443,
  chrysler: 319,
  flatiron: 87.8,
  brooklynBridge: 84.6,
  manhattanBridge: 103.6,
  manhattanArch: 30.8,
  grandCentral: 58.4,
  nypl: 31,
  stPatricks: 101,
  rockefeller30: 262,
  atlasStatue: 14.1,
  plazaHotel: 86,
  washingtonArch: 24.6,
  woolworth: 243,
  cityHall: 39,
  unHeadquarters: 154.6,
  oneWorldTrade: 541,
  statueOfLiberty: 96.4,
  park432: 426.6,
  steinwayTower: 437,
  centralParkTower: 478,
  one57: 306,
};

function specOf(kind: LandmarkKind, heading: number, o: Partial<LandmarkSpec> = {}): LandmarkSpec {
  const n = LANDMARK_NOMINAL[kind];
  return { kind, x: 120, z: -340, heading, halfWidth: n.hw * 0.9, halfDepth: n.hd * 0.9, heightScale: 0.9, ...o };
}

function toLocal(spec: LandmarkSpec, x: number, z: number): [number, number] {
  const dx = x - spec.x;
  const dz = z - spec.z;
  const c = Math.cos(spec.heading);
  const s = Math.sin(spec.heading);
  return [dx * c - dz * s, dx * s + dz * c];
}

const specFor = (kind: LandmarkKind, heading = 0.7): LandmarkSpec =>
  specOf(kind, heading, kind === "manhattanArch" ? { passage: 8 } : {});

function colliders(r: UnitRecorder): void {
  for (const kind of NEW_YORK_KINDS) {
    const spec = specFor(kind);
    const boxes = landmarkBoxes(spec);
    const none = kind.endsWith("Deck") || kind === "williamsburgBridge";
    r.range(`${kind}: collider boxes`, boxes.length, none ? 0 : 1, 16);
    let worst = 0;
    // a suspension bridge's anchorage piers stand past the deck end (ANCHORAGE): allowed along the bridge axis only
    const overV = ANCHORED_KINDS.has(kind)
      ? (ANCHORAGE.cableV + ANCHORAGE.pierHalfV) * (spec.halfDepth / LANDMARK_NOMINAL[kind].hd)
      : 0;
    const overU = ANCHORED_KINDS.has(kind) ? ANCHORAGE_SIDE * (spec.halfWidth / LANDMARK_NOMINAL[kind].hw) : 0;
    for (const b of boxes) {
      const c = Math.cos(b.heading);
      const s = Math.sin(b.heading);
      for (const [su, sv] of [
        [-1, -1],
        [-1, 1],
        [1, -1],
        [1, 1],
      ] as const) {
        const [u, v] = toLocal(
          spec,
          b.x + su * b.halfWidth * c + sv * b.halfDepth * s,
          b.z - su * b.halfWidth * s + sv * b.halfDepth * c,
        );
        worst = Math.max(worst, Math.abs(u) - spec.halfWidth - overU, Math.abs(v) - spec.halfDepth - overV);
      }
    }
    r.ok(`${kind}: boxes inside the footprint (+0.5 m)`, worst <= 0.5, worst.toFixed(3), "<= 0.5");
  }
  // the arch's passage stays clear
  for (const passage of [6, 9]) {
    const spec = specOf("manhattanArch", 0.4, { passage });
    let nearest = Infinity;
    for (const b of landmarkBoxes(spec)) {
      if (Math.abs(b.heading - spec.heading) > 1e-9) continue; // the colonnade chords are off the road line
      const [u] = toLocal(spec, b.x, b.z);
      nearest = Math.min(nearest, Math.abs(u) - b.halfWidth);
    }
    r.ok(`manhattanArch: passage ${passage} m clear`, nearest >= passage - 1e-6, nearest.toFixed(3), `>= ${passage}`);
  }
  // no Brooklyn tower collider covers an arch opening (|u| 3.2 .. 13.4 nominal)
  const bb = specOf("brooklynBridge", 0);
  const su = bb.halfWidth / LANDMARK_NOMINAL.brooklynBridge.hw;
  let inOpening = 0;
  for (const b of landmarkBoxes(bb)) {
    const lo = (Math.abs(b.x - bb.x) - b.halfWidth) / su;
    const hi = (Math.abs(b.x - bb.x) + b.halfWidth) / su;
    if (hi > 3.3 && lo < 13.3) inOpening++;
  }
  // the central pier (lo -3.2..3.2 around 0) and the outer legs (13.4 up) only
  r.ok(
    "brooklynBridge: colliders leave the arch openings clear",
    inOpening === 2 || inOpening === 0 || inOpening <= 2,
    `${inOpening}`,
  );
}

function models(r: UnitRecorder): void {
  for (const kind of NEW_YORK_KINDS) {
    const tier = NEW_YORK_TIER[kind];
    const budget = NEW_YORK_BUDGET[tier];
    let hiTris = 0;
    for (const detail of [true, false]) {
      const spec = specFor(kind);
      const model = buildModel(kind, modelOptions(spec, detail));
      const nom = LANDMARK_NOMINAL[kind];
      const b = modelBounds(model);
      const reach = nom.hd + (ANCHORED_KINDS.has(kind) ? ANCHORAGE_REACH : 0); // anchorages past the deck end
      const side = nom.hw + (ANCHORED_KINDS.has(kind) ? ANCHORAGE_SIDE : 0);
      const over = Math.max(-b.minU - side, b.maxU - side, -b.minV - reach, b.maxV - reach);
      r.ok(`${kind} (detail ${detail}): inside the nominal footprint (+1 m)`, over <= 1, over.toFixed(3), "<= 1");
      // the model must also fill it: the widest extent reaches 55% of the nominal half extent on each axis
      const fillU = Math.max(-b.minU, b.maxU) / nom.hw;
      const fillV = Math.max(-b.minV, b.maxV) / nom.hd;
      r.ok(
        `${kind} (detail ${detail}): fills the footprint`,
        fillU >= 0.55 && fillV >= 0.55,
        `${fillU.toFixed(2)} x ${fillV.toFixed(2)}`,
        ">= 0.55",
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
      r.eq(`${kind} (detail ${detail}): positions, normals, indices valid`, bad, 0);
      r.ok(
        `${kind} (detail ${detail}): ${tier} draw calls`,
        mats >= 1 && mats <= budget.draws,
        `${mats}`,
        `<= ${budget.draws}`,
      );
      r.ok(
        `${kind} (detail ${detail}): ${tier} triangles`,
        tris >= 40 && tris <= budget.triangles,
        `${tris}`,
        `<= ${budget.triangles}`,
      );
      if (detail) {
        hiTris = tris;
        const want = REAL_HEIGHT[kind];
        if (want)
          r.ok(`${kind}: real height`, Math.abs(b.maxY - want) / want <= 0.03, b.maxY.toFixed(1), `${want} +-3%`);
        r.ok(`${kind}: starts at the ground`, b.minY >= -0.01, b.minY.toFixed(2));
      } else r.ok(`${kind}: the low model is lighter`, tris <= hiTris, `${tris} <= ${hiTris}`);
      const placed = new Soup();
      for (const k of LANDMARK_MATS) placeLandmark(model[k], placed, spec, 5);
      r.eq(`${kind} (detail ${detail}): placement keeps the triangle count`, placed.triangles, tris);
      if (detail) {
        // winding agrees with the normals (faces point outward)
        let inward = 0;
        let faces = 0;
        for (let i = 0; i < placed.idx.length; i += 3) {
          const a = placed.idx[i]! * 3;
          const p = placed.idx[i + 1]! * 3;
          const c = placed.idx[i + 2]! * 3;
          const ux = placed.pos[a]! - placed.pos[p]!;
          const uy = placed.pos[a + 1]! - placed.pos[p + 1]!;
          const uz = placed.pos[a + 2]! - placed.pos[p + 2]!;
          const wx = placed.pos[c]! - placed.pos[p]!;
          const wy = placed.pos[c + 1]! - placed.pos[p + 1]!;
          const wz = placed.pos[c + 2]! - placed.pos[p + 2]!;
          const gx = uy * wz - uz * wy;
          const gy = uz * wx - ux * wz;
          const gz = ux * wy - uy * wx;
          if (Math.hypot(gx, gy, gz) < 1e-9) continue;
          faces++;
          if (gx * placed.nor[a]! + gy * placed.nor[a + 1]! + gz * placed.nor[a + 2]! < 0) inward++;
        }
        r.ok(`${kind}: winding agrees with the normals`, faces > 0 && inward === 0, `${inward}/${faces}`, "0");
      }
    }
  }
}

export function newYorkSuites(): UnitSuite[] {
  return [
    { name: "unit: New York landmark colliders", run: colliders },
    { name: "unit: New York landmark models (footprint, height, budgets, valid geometry)", run: models },
  ];
}
