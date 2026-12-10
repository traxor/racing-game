// unit: checks for the snow map's ice (docs/PLAN-v8-snow.md WP1 and WP2): the wheel surface lookup, the grip floor maths,
// the lake's ice sheet heights (pure), the ice lane segments for the road shader and the frozen-lake Track (colliders,
// heightAt, open water). The handling numbers live in `handling: <class> ice`, the lake drive in `ice:`.
import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import type { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { TUNING } from "../config/tuning";
import { initPhysics } from "../core/Physics";
import { getMap } from "../maps";
import { bermHeight, buildIceSheet, iceMarkerSpots, iceSheetCovers, iceSheetHeight } from "../track/IceSheet";
import type { IceLaneFrame } from "../track/IceSheet";
import { iceLaneSegments, MAX_ICE_SEGMENTS, packIceLane } from "../track/iceLane";
import {
  isIceBody,
  isIceSheetBody,
  markIceSheetBody,
  markPavedAreas,
  markRoadBody,
  markSurfaceBody,
  surfaceOfHit,
} from "../track/RoadSurface";
import { Track } from "../track/Track";
import { TrackSpline } from "../track/TrackSpline";
import { GROUND_QUERY, CollisionGroup } from "../types";
import { CAR_CLASSES, resolveCarSpec } from "../vehicle/CarClass";
import { iceBlend, iceWheelGrip, iceWheelTraction } from "../vehicle/iceGrip";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const fake = (): PhysicsBody => ({}) as unknown as PhysicsBody;

function surfaceLookup(r: UnitRecorder): void {
  const asphalt = fake();
  const ice = fake();
  const sheet = fake();
  const terrain = fake();
  const paved = fake();
  markRoadBody(asphalt);
  markSurfaceBody(ice, "ice");
  markIceSheetBody(sheet);
  markPavedAreas(paved, [{ minX: 0, maxX: 10, minZ: 0, maxZ: 10 }], [{ minX: 4, maxX: 6, minZ: 4, maxZ: 6 }]);
  r.eq("surface: road body is asphalt", surfaceOfHit(asphalt, 0, 0), "asphalt");
  r.eq(
    "surface: an asphalt run of markSurfaceBody is asphalt too",
    (() => {
      const b = fake();
      markSurfaceBody(b, "asphalt");
      return surfaceOfHit(b, 0, 0);
    })(),
    "asphalt",
  );
  r.eq("surface: ice run is ice", surfaceOfHit(ice, 0, 0), "ice");
  r.eq("surface: unmarked body is off-road", surfaceOfHit(terrain, 0, 0), "offroad");
  r.eq("surface: no body is off-road", surfaceOfHit(undefined, 0, 0), "offroad");
  r.eq("surface: the ice sheet is off-road (snow)", surfaceOfHit(sheet, 0, 0), "offroad");
  r.ok(
    "surface: the ice sheet is known as ice sheet, the lane as ice body",
    isIceSheetBody(sheet) && !isIceBody(sheet) && isIceBody(ice) && !isIceSheetBody(ice),
  );
  r.eq(
    "surface: paved rect is asphalt, its hole is not",
    [surfaceOfHit(paved, 2, 2), surfaceOfHit(paved, 5, 5), surfaceOfHit(paved, 20, 20)],
    ["asphalt", "offroad", "offroad"],
  );
  r.ok("isRoadHit semantics kept: ice lane counts as road", surfaceOfHit(ice, 0, 0) !== "offroad");
  r.eq(
    "collision: ICE is its own bit, ground queries ask for both",
    [CollisionGroup.ICE & CollisionGroup.GROUND, GROUND_QUERY],
    [0, CollisionGroup.GROUND | CollisionGroup.ICE],
  );
}

function gripMaths(r: UnitRecorder): void {
  for (const cls of CAR_CLASSES) {
    const ice = resolveCarSpec(cls).ice;
    r.near(`${cls} ice: plain ice grip = gripFactor`, iceWheelGrip(ice, 1, 1), ice.gripFactor);
    r.near(`${cls} ice: oil x knock below the floor clamps at the floor`, iceWheelGrip(ice, 0.06, 0.5), ice.floor);
    r.ok(
      `${cls} ice: grip never below the floor, whatever the multipliers`,
      [0, 0.01, 0.35, 0.7, 1].every((m) => iceWheelGrip(ice, m, m) >= ice.floor),
    );
    r.near(`${cls} ice: oil traction clamps at the floor`, iceWheelTraction(ice, 0.06), ice.floor);
    r.near(`${cls} ice: plain traction = tractionFactor`, iceWheelTraction(ice, 1), ice.tractionFactor);
    r.ok(
      `${cls} ice: numbers sane (floor < grip < 1, traction in 0.3..0.7)`,
      ice.floor < ice.gripFactor && ice.gripFactor < 1 && ice.tractionFactor >= 0.3 && ice.tractionFactor <= 0.7,
    );
    r.ok(
      `${cls} ice: the widest slide stays under the spin angle`,
      resolveCarSpec(cls).driftSlipCap * ice.driftAngleScale < resolveCarSpec(cls).driftSpinBeta,
    );
  }
  const wasp = resolveCarSpec("wasp").ice;
  const lance = resolveCarSpec("lance").ice;
  const bulwark = resolveCarSpec("bulwark").ice;
  const striker = resolveCarSpec("striker").ice;
  r.ok(
    "ice classes: Wasp has the most grip, Lance the least",
    wasp.gripFactor > striker.gripFactor && striker.gripFactor > lance.gripFactor,
  );
  r.ok(
    "ice classes: Bulwark brakes longest (least traction)",
    bulwark.tractionFactor < striker.tractionFactor && bulwark.tractionFactor < wasp.tractionFactor,
  );
  r.eq("iceBlend: 1 with no ice wheels, the scale with all four", [iceBlend(1.3, 0), iceBlend(1.3, 1)], [1, 1.3]);
  r.near("iceBlend: half way", iceBlend(0.4, 0.5), 0.7);
  const snow = resolveCarSpec("striker").snow;
  r.ok(
    "snow profile: slower and a little less grippy than grass",
    snow.speedScale < 1 && snow.gripScale <= 1 && snow.wobbleScale < 1,
  );
}

/** A 100 m square lake with a lane running along z through its middle (half-width 8, 1 m frames). */
function sheetChecks(r: UnitRecorder): void {
  const lake: [number, number][] = [
    [0, 0],
    [100, 0],
    [100, 100],
    [0, 100],
  ];
  const frames: IceLaneFrame[] = [];
  for (let z = -20; z <= 120; z++) frames.push({ x: 50, y: 0.06, z, tx: 0, tz: 1, rx: 1, rz: 0, hw: 8 });
  const T = TUNING.track.build;
  const num = { cell: T.iceSheetCell, bermWidth: T.bermWidth, bermPeak: T.bermPeak };
  const berm = 0.4;
  const g = buildIceSheet({ lake, thickness: 0.3, bedDepth: 4, shore: 20, berm }, 0, frames, 1, num);
  r.ok(
    "sheet: the grid covers the outline",
    g.minX <= 0 && g.minZ <= 0 && g.minX + g.size >= 100 && g.minZ + g.size >= 100,
  );
  r.eq(
    "sheet: flat at the water level over the lake, away from the lane",
    [iceSheetHeight(g, 20, 50), iceSheetHeight(g, 85, 20)],
    [0, 0],
  );
  r.eq("sheet: flat under the lane itself", iceSheetHeight(g, 50, 50), 0);
  const peak = Math.max(...[0, 0.5, 1, 1.5, 2, 2.5].map((t) => iceSheetHeight(g, 50 + 8 + t, 50)));
  r.range("sheet: berm peak beside the lane (m)", peak, berm * 0.85, berm + 1e-6);
  r.ok(
    "sheet: berm on both sides, symmetric",
    Math.abs(iceSheetHeight(g, 50 + 8 + 1, 50) - iceSheetHeight(g, 50 - 8 - 1, 50)) < 1e-6,
  );
  r.near("sheet: no berm beyond its width", iceSheetHeight(g, 50 + 8 + T.bermWidth + 1, 50), 0, 1e-9);
  r.ok(
    "sheet: berm starts at the lane's own height (no step at the lane edge)",
    Math.abs(iceSheetHeight(g, 50 + 8 + 0.01, 50) - 0.06) < 0.03,
  );
  r.ok(
    "sheet: no berm outside the outline (the lane's frames run past the lake)",
    iceSheetHeight(g, 50 + 8 + 1, -3) === 0 && iceSheetHeight(g, 50 + 8 + 1, 103) === 0,
  );
  r.eq("sheet: -Infinity outside the grid", iceSheetHeight(g, -50, 50), -Infinity);
  r.ok("sheet covers: inside the outline only", iceSheetCovers(g, 50, 50) && !iceSheetCovers(g, 150, 50));
  r.ok(
    "sheet: berm profile is smooth (no step bigger than 0.2 m per grid cell)",
    (() => {
      let worst = 0;
      for (let t = 0; t < T.bermWidth; t += 0.25)
        worst = Math.max(worst, Math.abs(iceSheetHeight(g, 58 + t + 0.25, 50) - iceSheetHeight(g, 58 + t, 50)));
      return worst < 0.2;
    })(),
  );
  r.eq(
    "berm profile: 0 outside [0, width)",
    [bermHeight(-0.1, 0, 0.4, 1, 3), bermHeight(3, 0, 0.4, 1, 3), bermHeight(5, 0, 0.4, 1, 3)],
    [0, 0, 0],
  );
  r.near("berm profile: the peak", bermHeight(1, 0.06, 0.4, 1, 3), 0.4, 1e-9);
  r.near("berm profile: the edge value", bermHeight(0, 0.06, 0.4, 1, 3), 0.06, 1e-9);
  const none = buildIceSheet({ lake, thickness: 0.3, bedDepth: 4, shore: 20, berm: 0 }, 0, frames, 1, num);
  r.ok(
    "sheet: berm 0 means a completely flat sheet",
    none.heights.every((h) => h === 0),
  );
  const lifted = buildIceSheet({ lake, thickness: 0.3, bedDepth: 4, shore: 20, berm }, 1.5, frames, 1, num);
  r.near("sheet: heights follow the water level", iceSheetHeight(lifted, 20, 50), 1.5, 1e-9);
  const spots = iceMarkerSpots(g, frames, 1, 24, T.bermPeak);
  r.ok(
    "markers: only on the sheet, both sides, spaced along the lane",
    spots.length > 0 &&
      spots.every((m) => iceSheetCovers(g, m.x, m.z)) &&
      spots.some((m) => m.x > 50) &&
      spots.some((m) => m.x < 50),
  );
  r.ok(
    "markers: stand on the berm's crest (|dx| = hw + peak) at the sheet height",
    spots.every(
      (m) =>
        Math.abs(Math.abs(m.x - 50) - (8 + T.bermPeak)) < 1e-9 && Math.abs(m.y - iceSheetHeight(g, m.x, m.z)) < 1e-9,
    ),
  );
  r.range("markers: count for 100 m of lane at 24 m spacing, two sides", spots.length, 8, 12);
}

function laneSegmentChecks(r: UnitRecorder): void {
  const map = getMap("frostline-pass")!;
  const sp = new TrackSpline(map.controlPoints, map.halfWidth);
  const surfaces = map.surfaces ?? [];
  const segs = iceLaneSegments(sp, surfaces);
  r.range("ice lane segments: count", segs.length, 20, MAX_ICE_SEGMENTS);
  r.eq(
    "ice lane segments: one run, so one cap at each end",
    [segs.filter((s) => s.capA).length, segs.filter((s) => s.capB).length],
    [1, 1],
  );
  r.ok(
    "ice lane segments: chained end to end",
    segs.every((s, i) => i === 0 || Math.hypot(s.ax - segs[i - 1]!.bx, s.az - segs[i - 1]!.bz) < 1e-6),
  );
  const ice = surfaces.find((s) => s.kind === "ice")!;
  const total = segs.reduce((a, s) => a + Math.hypot(s.bx - s.ax, s.bz - s.az), 0);
  r.range(
    "ice lane segments: length matches the surface range (m)",
    total,
    (ice.to - ice.from) * 0.97,
    (ice.to - ice.from) * 1.03,
  );
  r.ok(
    "ice lane segments: half-widths are the road's",
    segs.every((s) => s.hw > 7 && s.hw < 12),
  );
  const packed = packIceLane(segs);
  r.eq(
    "packIceLane: first segment is stored as two vec4",
    Array.from(packed.data.slice(0, 8)),
    [segs[0]!.ax, segs[0]!.az, segs[0]!.bx, segs[0]!.bz, segs[0]!.hw, segs[0]!.capA, segs[0]!.capB, 0].map(Math.fround),
  );
  r.ok(
    "packIceLane: padding is zero (hw 0 ends the shader loop)",
    packed.data[segs.length * 8 + 4] === 0 && packed.data.length === MAX_ICE_SEGMENTS * 8,
  );
  r.ok(
    "packIceLane: bounds contain every segment end",
    segs.every(
      (s) => s.ax > packed.bounds[0] && s.ax < packed.bounds[2] && s.bz > packed.bounds[1] && s.bz < packed.bounds[3],
    ),
  );
  r.eq(
    "ice lane segments: none on a map without surfaces",
    iceLaneSegments(new TrackSpline(getMap("test-oval")!.controlPoints, getMap("test-oval")!.halfWidth), []).length,
    0,
  );
}

async function frozenTrackChecks(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  const map = getMap("frostline-pass")!;
  const scene = new Scene(ctx.engine);
  try {
    await initPhysics(scene, ctx.wasmBinary);
    const track = new Track(scene, map, { lite: true });
    const frozen = map.terrain.frozen!;
    const wl = map.terrain.waterLevel!;
    const ice = map.surfaces!.find((s) => s.kind === "ice")!;
    r.ok("frozen track: has an ice sheet", track.iceSheet !== null);
    const pe = scene.getPhysicsEngine() as unknown as {
      raycastToRef(f: Vector3, t: Vector3, res: PhysicsRaycastResult, q?: { collideWith?: number }): void;
    };
    const ray = new PhysicsRaycastResult();
    const cast = (
      x: number,
      y: number,
      z: number,
      mask = GROUND_QUERY,
    ): { y: number; body: PhysicsBody | undefined } | null => {
      pe.raycastToRef(new Vector3(x, y + 5, z), new Vector3(x, y - 5, z), ray, { collideWith: mask });
      return ray.hasHit ? { y: ray.hitPointWorld.y, body: ray.body } : null;
    };
    // the lane: midpoint of the ice range
    const mid = track.spotAt((ice.from + ice.to) / 2, 0).position;
    const hitLane = cast(mid.x, mid.y, mid.z);
    r.ok(
      "ice lane: a wheel ray finds the lane collider (ICE group)",
      hitLane !== null && surfaceOfHit(hitLane.body, mid.x, mid.z) === "ice",
    );
    r.ok(
      "ice lane: a GROUND-only ray does not (the lane is ICE only, so a car can fall through later)",
      cast(mid.x, mid.y, mid.z, CollisionGroup.GROUND) === null ||
        surfaceOfHit(cast(mid.x, mid.y, mid.z, CollisionGroup.GROUND)!.body, mid.x, mid.z) !== "ice",
    );
    r.near("ice lane: heightAt = the collider height", track.heightAt(mid.x, mid.z), hitLane?.y ?? NaN, 0.02);
    // the lane's seams: asphalt before, ice, asphalt after; the surface under a point crossing the seam changes kind without a lip
    for (const [name, at] of [
      ["entry", ice.from],
      ["exit", ice.to],
    ] as const) {
      let worst = 0;
      let kinds = "";
      let prev: number | null = null;
      for (let s = at - 3; s <= at + 3; s += 0.25) {
        const p = track.spotAt(s, 4).position;
        const h = cast(p.x, p.y, p.z);
        if (!h) {
          worst = Infinity;
          continue;
        }
        if (prev !== null) worst = Math.max(worst, Math.abs(h.y - prev));
        prev = h.y;
        const k = surfaceOfHit(h.body, p.x, p.z);
        if (!kinds.endsWith(k[0]!)) kinds += k[0]!;
      }
      r.range(`ice lane ${name} seam: largest height step per 0.25 m (m)`, worst, 0, 0.12);
      r.ok(`ice lane ${name} seam: the surface kind changes once (${kinds})`, kinds === "ai" || kinds === "ia");
    }
    // the sheet: off the lane, inside the lake
    const off = (() => {
      for (let x = 200; x < 380; x += 5)
        for (let z = -100; z < 150; z += 5)
          if (track.onIceSheet(x, z) && track.distanceToRoad(x, z) > 30 && track.terrain.terrainHeight(x, z) < wl - 2)
            return { x, z };
      return null;
    })();
    r.ok("frozen track: a point deep inside the lake, off the lane, exists", off !== null);
    if (off) {
      const h = cast(off.x, wl, off.z);
      r.near("lake: heightAt is the water level over the ice", track.heightAt(off.x, off.z), wl, 1e-6);
      r.ok(
        "lake: a wheel ray finds the sheet, off-road snow marked as the ice sheet",
        h !== null &&
          Math.abs(h.y - wl) < 0.01 &&
          surfaceOfHit(h.body, off.x, off.z) === "offroad" &&
          isIceSheetBody(h.body),
      );
      r.eq("lake: intact ice is not open water", track.isOpenWater(off.x, off.z), false);
      r.ok(
        "lake: a GROUND-only ray finds only the lake bed (the sheet is ICE only)",
        (() => {
          const b = cast(off.x, wl, off.z, CollisionGroup.GROUND);
          return b === null || b.y < wl - 2;
        })(),
      );
      r.ok(
        "lake: the bed is below the ice (real water under it)",
        track.terrain.terrainHeight(off.x, off.z) <= wl - frozen.bedDepth + 0.5,
      );
    }
    // the berm beside the lane (a point of the lane inside the lake)
    const inLake = (() => {
      for (let s = ice.from + 60; s < ice.to - 60; s += 5) {
        const p = track.spotAt(s, 0).position;
        if (track.onIceSheet(p.x, p.z)) return s;
      }
      return -1;
    })();
    r.ok("frozen track: part of the lane lies inside the lake", inLake >= 0);
    if (inLake >= 0) {
      const hw = track.halfWidthAt(track.nearest(track.spotAt(inLake, 0).position).index);
      let peak = 0;
      for (let t = 0.3; t < 3; t += 0.3) {
        const p = track.spotAt(inLake, hw + t).position;
        peak = Math.max(peak, track.heightAt(p.x, p.z) - wl);
      }
      r.range("berm: height beside the lane inside the lake (m)", peak, frozen.berm * 0.7, frozen.berm + 0.05);
      const p = track.spotAt(inLake, hw + 6).position;
      r.near("berm: gone 6 m from the lane edge", track.heightAt(p.x, p.z), wl, 1e-6);
      const q = track.spotAt(inLake, hw + 1).position;
      const rayBerm = cast(q.x, wl + 0.3, q.z);
      r.ok("berm: the collider has it too", rayBerm !== null && Math.abs(rayBerm.y - track.heightAt(q.x, q.z)) < 0.06);
    }
    // outside the lake: nothing changes (the shore terrain is the surface, no water, not frozen)
    const shore = map.terrain.frozen!.lake[0]!;
    r.ok(
      "shore: terrain above the water level just outside the outline",
      track.terrain.terrainHeight(shore[0] + 30, shore[1] + 30) >= wl ||
        !track.onIceSheet(shore[0] + 30, shore[1] + 30),
    );
    r.eq("an unfrozen map has no ice sheet", await noSheet(ctx), true);
    track.dispose();
  } finally {
    scene.dispose();
  }
}

async function noSheet(ctx: UnitContext): Promise<boolean> {
  const scene = new Scene(ctx.engine);
  try {
    await initPhysics(scene, ctx.wasmBinary);
    const track = new Track(scene, getMap("pinewood-ridge")!, { lite: true });
    const ok =
      track.iceSheet === null &&
      track.visuals.iceSheet === null &&
      !track.onIceSheet(0, 0) &&
      !track.visuals.iceLane.length;
    // Pinewood's lake is open water
    const wl = getMap("pinewood-ridge")!.terrain.waterLevel!;
    let openWater = false;
    for (let x = -400; x <= 400 && !openWater; x += 20)
      for (let z = -400; z <= 400 && !openWater; z += 20)
        openWater = track.isOpenWater(x, z) && track.terrain.terrainHeight(x, z) < wl;
    track.dispose();
    return ok && openWater;
  } finally {
    scene.dispose();
  }
}

export function iceSuites(): UnitSuite[] {
  return [
    { name: "unit: ice wheel surfaces", run: surfaceLookup },
    { name: "unit: ice grip maths and class numbers", run: gripMaths },
    { name: "unit: ice sheet heights and berms", run: sheetChecks },
    { name: "unit: ice lane segments", run: laneSegmentChecks },
    { name: "unit: frozen lake track (colliders, heights, open water)", run: frozenTrackChecks },
  ];
}
