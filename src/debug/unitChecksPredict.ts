// Unit suites for the prediction groundwork (docs/PLAN-v20-netcode-prediction.md WP1): CarState comparison, the pose-only
// boost pad overlap, the hazard pass's per-car memory (CarState.hz) and its oil-only mode. Pure logic.
import { TUNING } from "../config/tuning";
import { obbOf, obbOverlap } from "../pickups/boxOverlap";
import { GroundHazards } from "../race/GroundHazards";
import type { HazardCar, HazardEvent } from "../race/GroundHazards";
import { stateDiff } from "../vehicle/CarState";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function diffChecks(r: UnitRecorder): void {
  const a = { pos: [1, 2, 3], hp: { parts: [0, 1], wrecked: false }, stuck: undefined };
  r.eq("equal states: null", stateDiff(a, JSON.parse(JSON.stringify(a)) as typeof a, "s"), null);
  r.eq("first differing number named", stateDiff(a, { ...a, pos: [1, 2.5, 3] }, "s"), "s.pos.1: 2 vs 2.5");
  r.eq("nested arrays", stateDiff(a, { ...a, hp: { parts: [0, 2], wrecked: false } }, "s"), "s.hp.parts.1: 1 vs 2");
  r.ok("a missing optional field differs", stateDiff({ x: 1, y: 2 }, { x: 1 }, "s") === "s.y: present vs missing");
  r.ok("an extra field differs", stateDiff({ x: 1 }, { x: 1, y: 2 }, "s") === "s.y: missing vs present");
  r.ok("undefined equals absent", stateDiff({ x: 1, y: undefined }, { x: 1 }, "s") === null);
  r.ok("-0 differs from 0 (bit-exact)", stateDiff(0, -0, "s") !== null);
  r.ok("NaN equals NaN", stateDiff(NaN, NaN, "s") === null);
  r.ok("a boolean difference", stateDiff({ f: true }, { f: false }, "s") === "s.f: true vs false");
}

const Q_ID = { x: 0, y: 0, z: 0, w: 1 };

function overlapChecks(r: UnitRecorder): void {
  const unit = (x: number, y: number, z: number, q = Q_ID): ReturnType<typeof obbOf> =>
    obbOf({ x, y, z }, q, { x: 0, y: 0, z: 0 }, { x: 2, y: 2, z: 2 });
  r.ok("identical boxes overlap", obbOverlap(unit(0, 0, 0), unit(0, 0, 0)));
  r.ok("boxes 1.9 m apart overlap (2 m wide)", obbOverlap(unit(0, 0, 0), unit(1.9, 0, 0)));
  r.ok("boxes 2.1 m apart do not", !obbOverlap(unit(0, 0, 0), unit(2.1, 0, 0)));
  r.ok(
    "the margin widens the test",
    obbOverlap(unit(0, 0, 0), unit(2.1, 0, 0), 0.2) && !obbOverlap(unit(0, 0, 0), unit(2.1, 0, 0), 0.05),
  );
  r.ok("a negative margin shrinks it", !obbOverlap(unit(0, 0, 0), unit(1.95, 0, 0), -0.1));
  // a box turned 45 degrees about y: its corner reaches sqrt(2) = 1.414 m from the centre
  const h = Math.sin(Math.PI / 8);
  const c = Math.cos(Math.PI / 8);
  const turned = { x: 0, y: h, z: 0, w: c };
  r.ok(
    "a 45 degree box: corner reaches 1.41 m (overlaps at 2.3 m)",
    obbOverlap(unit(0, 0, 0), unit(2.3, 0, 0, turned)),
  );
  r.ok("a 45 degree box does not overlap at 2.5 m", !obbOverlap(unit(0, 0, 0), unit(2.5, 0, 0, turned)));
  // the edge-edge axes: two long thin boxes crossing diagonally above each other
  const thin = (y: number, q: typeof Q_ID): ReturnType<typeof obbOf> =>
    obbOf({ x: 0, y, z: 0 }, q, { x: 0, y: 0, z: 0 }, { x: 10, y: 0.2, z: 0.2 });
  const yaw90 = { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 };
  r.ok("crossing thin bars 0.1 m apart in height touch", obbOverlap(thin(0, Q_ID), thin(0.1, yaw90)));
  r.ok(
    "crossing thin bars 0.5 m apart in height do not (an edge-edge axis)",
    !obbOverlap(thin(0, Q_ID), thin(0.5, yaw90)),
  );
  // a shape offset in body space: offset (0, 1, 0) of a body at the origin = a box centred 1 m up
  const off = obbOf({ x: 0, y: 0, z: 0 }, Q_ID, { x: 0, y: 1, z: 0 }, { x: 2, y: 2, z: 2 });
  r.eq("body-space offset moves the centre", [off.cx, off.cy, off.cz], [0, 1, 0]);
  const rolled = obbOf({ x: 5, y: 0, z: 0 }, yaw90, { x: 0, y: 0, z: 1 }, { x: 2, y: 2, z: 2 });
  r.near("a yawed body's offset follows the yaw (z -> +x)", rolled.cx, 6);
  r.ok(
    "a spec-sized chassis box 0.2 m above a pad volume overlaps; 2 m above does not",
    (() => {
      const pad = obbOf(
        { x: 0, y: 0, z: 0 },
        Q_ID,
        { x: 0, y: 1, z: 0 },
        { x: TUNING.boostPad.width, y: 2.2, z: TUNING.boostPad.length },
      );
      const car = (y: number): ReturnType<typeof obbOf> =>
        obbOf({ x: 0, y, z: 0 }, Q_ID, { x: 0, y: 0, z: 0 }, { x: 1.9, y: 0.9, z: 4.4 });
      return obbOverlap(car(0.2), pad) && !obbOverlap(car(3), pad);
    })(),
  );
}

function fakeCar(index: number, x: number, z: number): HazardCar {
  return {
    index,
    wrecked: false,
    x,
    y: 0,
    z,
    grounded: [true, true, true, true],
    wx: [x - 0.9, x + 0.9, x - 0.9, x + 0.9],
    wy: [0, 0, 0, 0],
    wz: [z + 1.35, z + 1.35, z - 1.35, z - 1.35],
    oil: [1, 1, 1, 1],
  };
}

function memoryChecks(r: UnitRecorder): void {
  const ev: HazardEvent[] = [];
  const g = new GroundHazards();
  r.eq("a car never processed has no memory", g.memoryOf(0), undefined);
  g.spawn({ kind: "oil", owner: -1, x: 0, y: 0, z: 0, yaw: 0 });
  g.step(TUNING.weapons.oil.spreadS + 0.5);
  const inSlick = fakeCar(0, 0, 0);
  g.process([inSlick], ev, 1 / 60);
  const mem = g.memoryOf(0)!;
  r.eq("in the slick every wheel is oily (level 1)", mem.oily, [1, 1, 1, 1]);
  r.eq("the wheel contacts are remembered", [mem.pvOk, mem.pvX[0], mem.pvZ[0]], [[1, 1, 1, 1], -0.9, 1.35]);
  // out of the slick: the residual decays; memory restored into a fresh pass continues identically
  const h2 = new GroundHazards();
  h2.spawn({ kind: "oil", owner: -1, x: 0, y: 0, z: 0, yaw: 0 });
  h2.step(TUNING.weapons.oil.spreadS + 0.5);
  h2.setMemory(0, JSON.parse(JSON.stringify(mem)) as typeof mem);
  const a = fakeCar(0, 0, 40);
  const b = fakeCar(0, 0, 40);
  g.process([a], ev, 1 / 60);
  h2.process([b], ev, 1 / 60);
  r.eq("restored memory: the same oil multipliers one pass later", b.oil, a.oil);
  r.eq("restored memory: the same memory after it", h2.memoryOf(0), g.memoryOf(0));
  r.ok("the residual is below full grip", a.oil[0]! < 1 && a.oil[0]! > TUNING.weapons.oil.gripMulFront);
  h2.setMemory(0, undefined);
  r.eq("memory undefined = forgotten", h2.memoryOf(0), undefined);
  // without a restore the second pass would not know the car was oily
  const fresh = new GroundHazards();
  fresh.spawn({ kind: "oil", owner: -1, x: 0, y: 0, z: 0, yaw: 0 });
  const c = fakeCar(0, 0, 40);
  fresh.process([c], ev, 1 / 60);
  r.eq("a fresh pass without the memory: clean tyres", c.oil, [1, 1, 1, 1]);
  // a wheel in the air has no contact: its entry still holds the last touch-down (the caller's history, not the car's
  // state), and two passes over the same car state must remember the same thing whatever that history was
  const air = (stale: number): HazardCar => ({
    ...fakeCar(0, 0, 40),
    grounded: [false, true, true, true],
    wx: [stale, 0.9, -0.9, 0.9],
  });
  const s1 = new GroundHazards();
  const s2 = new GroundHazards();
  s1.process([air(57.65)], ev, 1 / 60);
  s2.process([air(58.64)], ev, 1 / 60);
  r.eq("an airborne wheel's remembered contact does not depend on the entry's history", s1.memoryOf(0), s2.memoryOf(0));
  const m1 = s1.memoryOf(0)!;
  r.eq("an airborne wheel remembers no contact (ok 0, point 0)", [m1.pvOk[0], m1.pvX[0], m1.pvZ[0]], [0, 0, 0]);
}

function oilOnlyChecks(r: UnitRecorder): void {
  const ev: HazardEvent[] = [];
  const g = new GroundHazards();
  g.spawn({ kind: "spikes", owner: -1, x: 0, y: 0, z: 0, yaw: 0 });
  g.spawn({ kind: "mine", owner: -1, x: 0, y: 0, z: 0, yaw: 0 });
  g.spawn({ kind: "oil", owner: -1, x: 0, y: 0, z: 0, yaw: 0 });
  g.step(TUNING.weapons.mine.armS + TUNING.weapons.oil.spreadS + 1);
  const car = fakeCar(0, 0, 0);
  g.process([car], ev, 1 / 60, true);
  r.eq("oil-only pass: no puncture, no mine blast", ev.length, 0);
  r.eq("oil-only pass: the list is untouched (the mine is still there)", g.list.map((h) => h.kind).sort(), [
    "mine",
    "oil",
    "spikes",
  ]);
  r.ok("oil-only pass: the oil still grips less", car.oil[0]! < 1);
  g.process([fakeCar(0, 0, 0)], ev, 1 / 60);
  r.ok("the normal pass on the same list does fire the events", ev.length > 0);
}

export function predictSuites(): UnitSuite[] {
  return [
    { name: "unit: prediction CarState comparison (stateDiff)", run: diffChecks },
    { name: "unit: prediction pose-only box overlap (boost pads)", run: overlapChecks },
    { name: "unit: prediction hazard memory in CarState (oily tyres, wheel contacts)", run: memoryChecks },
    { name: "unit: prediction oil-only hazard pass", run: oilOnlyChecks },
  ];
}
