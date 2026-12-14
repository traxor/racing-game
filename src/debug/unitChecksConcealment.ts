// Unit suites: concealment (weapons/concealment.ts), the Smoke item (weapons/smokeItem.ts), the lock skip, the screen veil
// maths and the roll bands with Smoke. Pure logic: no scene, no Havok.
import { TUNING } from "../config/tuning";
import { ITEMS, routeItemInput, tickItems } from "../pickups/ItemTypes";
import { NEUTRAL_INPUT } from "../types";
import type { GameContext, InputState } from "../types";
import type { Car } from "../vehicle/Car";
import { veilStep, veilTarget } from "../effects/SmokeVeil";
import { Concealment, densityOfAge, radiusOfAge } from "../weapons/concealment";
import { newGunState } from "../weapons/gatling";
import { emptyLoadout, mountItem } from "../weapons/loadout";
import { lockHidden, lockTarget, missileLockTarget, multiLock, rearLockTarget } from "../weapons/locks";
import { smokeTrailing } from "../weapons/smokeItem";
import { DEFENSIVE_ITEMS, rollShares, rollWeight } from "../weapons/rollWeights";
import type { UnitRecorder } from "./unitRecorder";
import type { UnitSuite } from "./unitChecks";

const S = TUNING.weapons.smoke;
const DT = TUNING.sim.fixedDt;

/** A cloud sitting at the origin of a fresh pool, aged `age` seconds. */
function cloudAt(x: number, z: number, age: number, r = S.burstRadiusM, ttl = S.burstTtlS): Concealment {
  const c = new Concealment();
  c.spawn(0, x, 1, z, 0, 0, r, ttl, false, age);
  return c;
}

function volumeChecks(r: UnitRecorder): void {
  // density over time: 1 until thinFrom of the life, then linear to 0
  const ttl = S.burstTtlS;
  r.eq("density: fresh = 1", densityOfAge(0, ttl), 1);
  r.eq("density: held until thinFrom", densityOfAge(ttl * S.thinFrom - 0.01, ttl), 1);
  r.ok("density: thins after thinFrom", densityOfAge(ttl * 0.8, ttl) < 1 && densityOfAge(ttl * 0.8, ttl) > 0);
  r.ok(
    "density: halfway through the thinning is about 0.5",
    Math.abs(densityOfAge(ttl * (S.thinFrom + (1 - S.thinFrom) / 2), ttl) - 0.5) < 1e-9,
  );
  r.eq("density: 0 at and past the end", [densityOfAge(ttl, ttl), densityOfAge(ttl + 1, ttl)], [0, 0]);
  r.ok("radius: starts at startFrac of the full one", Math.abs(radiusOfAge(0, 8) - 8 * S.startFrac) < 1e-9);
  r.ok("radius: full after growS", Math.abs(radiusOfAge(S.growS, 8) - 8) < 1e-9 && radiusOfAge(99, 8) === 8);
  r.ok("radius: grows monotonically", radiusOfAge(0.2, 8) < radiusOfAge(0.4, 8) && radiusOfAge(0.4, 8) < 8);

  // points: core, edge, outside, thinning with age
  const R = S.burstRadiusM; // the full radius of a burst (the segments below span +-20 m: R must stay under 20)
  const c = cloudAt(0, 0, S.growS);
  r.eq("point at the centre is full density", c.densityAt(0, 1, 0), 1);
  r.ok("point at the rim is thin", c.densityAt(R - 0.1, 1, 0) < 0.05);
  r.eq("point outside is 0", c.densityAt(R + 1, 1, 0), 0);
  r.ok("centre is hidden, the rim is not", c.isHidden(0, 1, 0) && !c.isHidden(R - 0.5, 1, 0));
  r.ok("inside() is true over the whole sphere", c.inside(R - 0.5, 1, 0) && !c.inside(R + 0.5, 1, 0));
  const old = cloudAt(0, 0, ttl * 0.9);
  r.ok("an old cloud is thin: no longer hides its centre", !old.isHidden(0, 1, 0) && old.densityAt(0, 1, 0) < 0.35);

  // segments: through the centre = the analytic chord; around = 0; clear = 0
  const full = cloudAt(0, 0, S.growS);
  const through = full.segmentOcclusion(-20, 1, 0, 20, 1, 0);
  const expect = 1 - Math.exp(-(0.75 * 2 * R) / S.opticalLenM);
  r.ok(
    "segment through the centre = 1 - exp(-0.75 * chord / opticalLen)",
    Math.abs(through - expect) < 1e-9,
    through.toFixed(4),
    expect.toFixed(4),
  );
  r.eq("segment passing beside the cloud is 0", full.segmentOcclusion(-20, 1, R + 4, 20, 1, R + 4), 0);
  r.eq("segment ending before the cloud is 0", full.segmentOcclusion(-R - 22, 1, 0, -R - 2, 1, 0), 0);
  r.ok(
    "a segment that only half crosses counts half the chord",
    Math.abs(full.segmentOcclusion(-20, 1, 0, 0, 1, 0) - (1 - Math.exp(-(0.75 * R) / S.opticalLenM))) < 1e-9,
  );
  r.ok(
    "a long chord occludes more than a short one",
    full.segmentOcclusion(-20, 1, 0, 20, 1, 0) > full.segmentOcclusion(-20, 1, 6, 20, 1, 6),
  );
  r.ok("an old cloud occludes less", old.segmentOcclusion(-20, 1, 0, 20, 1, 0) < through);
  r.ok(
    "hides(): through a cloud, into a cloud, and clear",
    full.hides(-20, 1, 0, 20, 1, 0) && full.hides(-20, 1, 0, 0, 1, 0) && !full.hides(-20, 1, R + 4, 20, 1, R + 4),
  );
  const wisp = cloudAt(0, 0, S.growS, 2, S.puffTtlS);
  r.ok("a small puff on the way does not hide a car behind it", !wisp.hides(-20, 1, 0, 20, 1, 0));

  // the view filter: own young clouds can be skipped, others are not
  r.eq("skipOwner: own fresh cloud ignored", full.densityAt(0, 1, 0, 0, 1.5), 0);
  r.eq("skipOwner: another owner's cloud still counts", full.densityAt(0, 1, 0, 3, 99), 1);
  r.ok("skipOwner: the segment query skips too", full.segmentOcclusion(-20, 1, 0, 20, 1, 0, 0, 99) === 0);
  const aged = cloudAt(0, 0, 2); // older than the grace of 1.5 s: counts again
  r.eq("skipOwner: an own cloud older than the grace counts", aged.densityAt(0, 1, 0, 0, 1.5), 1);

  // the pool: step ages, drifts and expires; capacity recycles the oldest
  const p = new Concealment(3);
  p.spawn(1, 0, 1, 0, 2, 0, 4, 2);
  r.eq("count after a spawn", p.count, 1);
  for (let i = 0; i < 60; i++) p.step(DT);
  const v = p.list.find((x) => x.active)!;
  r.ok(
    "a cloud drifts (decaying velocity) and ages",
    v.x > 0.5 && v.x < 2 && Math.abs(v.age - 1) < 1e-6,
    v.x.toFixed(3),
  );
  for (let i = 0; i < 70; i++) p.step(DT);
  r.eq("a cloud expires after its ttl", [p.count, p.list.some((x) => x.active)], [0, false]);
  p.spawn(0, 0, 0, 0, 0, 0, 4, 10);
  p.step(5);
  p.spawn(0, 10, 0, 0, 0, 0, 4, 10);
  p.spawn(0, 20, 0, 0, 0, 0, 4, 10);
  p.spawn(0, 30, 0, 0, 0, 0, 4, 10); // the pool is full: the oldest (x = 0, age 5) is recycled
  r.eq(
    "a full pool recycles the oldest",
    p.list.map((x) => x.x).sort((a, b) => a - b),
    [10, 20, 30],
  );
  r.eq("... and keeps its live count", p.count, 3);
  p.clear();
  r.eq("clear empties the pool", [p.count, p.spawned], [0, 0]);

  // determinism: the same drops and steps give the same answers, bit for bit
  const run = (): number[] => {
    const q = new Concealment();
    q.spawn(2, 5, 1, -3, 4, 1, 8, 6);
    q.spawn(2, 9, 1, 0, 1, 1, 3.6, 4, true);
    const out: number[] = [];
    for (let i = 0; i < 300; i++) {
      q.step(DT);
      if (i % 30 === 0) out.push(q.densityAt(7, 1, -1), q.segmentOcclusion(-10, 1, 0, 30, 1, -2));
    }
    return out;
  };
  r.eq("deterministic", run(), run());
}

function lockChecks(r: UnitRecorder): void {
  const car = (
    x: number,
    z: number,
    fz = 1,
  ): { position: { x: number; y: number; z: number }; forward: { x: number; z: number } } => ({
    position: { x, y: 1, z },
    forward: { x: 0, z: fz },
  });
  const me = car(0, 0);
  const a = car(0, 60);
  const b = car(25, 100); // beside the line through the first cloud (14 degrees off the nose, inside the 15 degree cone)
  const cars = [me, a, b];
  r.eq("control: the nearest car in the cone is locked", lockTarget(me, cars, "front", 150, 15), a);
  const inCloud = cloudAt(0, 60, S.growS);
  r.eq("a target inside a cloud cannot be locked: the next car is", lockTarget(me, cars, "front", 150, 15, inCloud), b);
  r.ok("lockHidden agrees", lockHidden(inCloud, me, a) && !lockHidden(inCloud, me, car(30, 0)));
  const between = cloudAt(0, 20, S.growS); // a cloud between the owner and both cars
  r.eq("behind enough smoke along the line: no lock at all", lockTarget(me, cars, "front", 150, 15, between), null);
  r.eq("the seeker query takes the veil too", missileLockTarget(me, cars, between), null);
  const behind = car(0, -40, 1);
  r.eq(
    "the rear query takes the veil too",
    [rearLockTarget(me, [me, behind]), rearLockTarget(me, [me, behind], cloudAt(0, -20, S.growS))],
    [behind, null],
  );
  r.eq("multiLock skips hidden cars", multiLock(me, cars, "front", 150, 15, 3, inCloud), [b]);
  r.eq(
    "no veil, a null veil and an empty pool change nothing",
    [lockTarget(me, cars, "front", 150, 15, null), lockTarget(me, cars, "front", 150, 15, new Concealment())],
    [a, a],
  );
  const old = cloudAt(0, 40, S.burstTtlS * 0.95);
  r.eq("a cloud that has thinned out no longer hides", lockTarget(me, cars, "front", 150, 15, old), a);
}

type FakeItemCar = Car & { dropped: boolean[] };

function itemChecks(r: UnitRecorder): void {
  const M = TUNING.weapons.items.smoke;
  r.eq(
    "meta: rear, Secondary, a pickup is 2 bursts or 3 s of trail",
    [M.slot, M.button, M.charges, M.maxCharges],
    ["rear", "secondary", 30, 45],
  );
  r.ok(
    "the item def is wired to its meta",
    ITEMS.smoke.slot === "rear" && ITEMS.smoke.button === "secondary" && ITEMS.smoke.name === "Smoke",
  );
  r.eq("a pickup is two bursts", M.charges / S.burstFuel, 2);
  r.ok("a pickup is 3 s of trail", M.charges / S.trailFuelPerS === 3);

  const input = (o: Partial<InputState>): InputState => ({ ...NEUTRAL_INPUT, ...o });
  const dropped: boolean[] = [];
  const mk = (): {
    car: FakeItemCar;
    ctx: GameContext;
    edges: { primary: boolean; secondary: boolean; front: boolean };
  } => {
    dropped.length = 0;
    const car = {
      role: "racer",
      wrecked: false,
      loadout: emptyLoadout(),
      recentRolls: [],
      gun: newGunState(),
      dropped,
    } as unknown as FakeItemCar;
    car.loadout.rear = mountItem("smoke");
    const ctx = {
      cars: [car],
      dropSmoke: (_o: Car, puff: boolean) => dropped.push(puff),
    } as unknown as GameContext;
    return { car, ctx, edges: { primary: false, secondary: false, front: false } };
  };
  const tick = (c: ReturnType<typeof mk>, down: boolean): void => {
    routeItemInput(c.ctx, c.car, c.edges, input({ useSecondary: down }), DT);
    tickItems(c.ctx, c.car, DT);
  };

  // tap: one burst, 15 fuel, no trail
  let c = mk();
  tick(c, true);
  tick(c, false);
  r.eq("a tap drops one burst (not a puff)", dropped, [false]);
  r.eq("... costing burstFuel", c.car.loadout.rear?.charges, 30 - S.burstFuel);
  for (let i = 0; i < 60; i++) tick(c, false);
  r.eq(
    "released: the fuel is kept and nothing more drops",
    [c.car.loadout.rear?.charges, dropped.length],
    [30 - S.burstFuel, 1],
  );
  r.ok("a released tap is not a trail", !smokeTrailing(c.car));
  tick(c, true);
  tick(c, false);
  r.eq("the second tap is the second burst and empties the slot", [dropped.length, c.car.loadout.rear], [2, null]);

  // hold: the burst, then after holdDelayS puffs every puffEveryS while the fuel burns
  c = mk();
  const holdTicks = Math.round(1.2 / DT);
  for (let i = 0; i < holdTicks; i++) tick(c, true);
  const puffs = dropped.filter((x) => x).length;
  const expectPuffs = Math.floor((1.2 - S.holdDelayS) / S.puffEveryS) + 1;
  r.eq("holding: one burst first", dropped[0], false);
  r.ok(
    "holding 1.2 s: a puff every puffEveryS from holdDelayS",
    Math.abs(puffs - expectPuffs) <= 1,
    String(puffs),
    String(expectPuffs),
  );
  const fuel = c.car.loadout.rear!.charges;
  const expectFuel = 30 - S.burstFuel - (1.2 - S.holdDelayS) * S.trailFuelPerS;
  r.ok(
    "... burning trailFuelPerS after the delay",
    Math.abs(fuel - expectFuel) < 0.3,
    fuel.toFixed(2),
    expectFuel.toFixed(2),
  );
  r.ok("while held past the delay the car is trailing", smokeTrailing(c.car));
  tick(c, false);
  tick(c, false);
  r.ok("released: no longer trailing", !smokeTrailing(c.car));
  const kept = c.car.loadout.rear!.charges;
  const n = dropped.length;
  for (let i = 0; i < 60; i++) tick(c, false);
  r.eq(
    "released: the rest of the fuel is kept and nothing drops",
    [c.car.loadout.rear?.charges, dropped.length],
    [kept, n],
  );
  for (let i = 0; i < 400; i++) tick(c, true);
  r.eq("held to the end: the slot clears", c.car.loadout.rear, null);

  // a missed release (a car that was wrecked while holding) heals on the next tick
  c = mk();
  for (let i = 0; i < 30; i++) tick(c, true);
  r.ok("held 0.5 s: trailing", smokeTrailing(c.car));
  tickItems(c.ctx, c.car, DT); // a tick with no hold in it: the hold timer is cleared
  tickItems(c.ctx, c.car, DT);
  r.ok("a tick without a hold ends it", !smokeTrailing(c.car));

  // predicted ticks burn the fuel only: nothing is dropped
  c = mk();
  (c.ctx as { predicting?: boolean }).predicting = true;
  for (let i = 0; i < 30; i++) tick(c, true);
  r.eq(
    "predicting: nothing dropped, the fuel burns as on the server",
    [dropped.length, (c.car.loadout.rear?.charges ?? 0) < 30 - S.burstFuel],
    [0, true],
  );
}

function rollChecks(r: UnitRecorder): void {
  r.ok(
    "smoke is a defensive item with a roll row",
    DEFENSIVE_ITEMS.includes("smoke") && TUNING.weapons.roll.smoke !== undefined,
  );
  r.ok("smoke leans to the leader", rollWeight("smoke", 1, 8) > rollWeight("smoke", 8, 8));
  const N = 8;
  const lead = rollShares(1, N);
  const last = rollShares(N, N);
  r.ok(
    "the leader's rolls stay about 55% defensive",
    lead.defensive >= 0.52 && lead.defensive <= 0.58,
    lead.defensive.toFixed(3),
    "0.52 .. 0.58",
  );
  r.ok(
    "the last car's rolls stay about 60% offensive",
    last.offensive >= 0.57 && last.offensive <= 0.65,
    last.offensive.toFixed(3),
    "0.57 .. 0.65",
  );
  const mid = (rollShares(4, N).defensive + rollShares(5, N).defensive) / 2;
  r.ok("mid-pack stays a mix", mid >= 0.4 && mid <= 0.55, mid.toFixed(3), "0.40 .. 0.55");
}

function veilChecks(r: UnitRecorder): void {
  const none = new Concealment();
  r.eq("no clouds: no veil", veilTarget(none, 0, 1, 0, 0, 0, 1, -2, 0), 0);
  const cloud = cloudAt(0, 0, S.growS);
  const inside = veilTarget(cloud, 0, 1, 0, 0, 0, 1, -2, 0);
  r.ok(
    "camera inside a cloud: the veil is high (capped at veilMax)",
    inside > 0.8 && inside <= S.veilMax,
    inside.toFixed(3),
  );
  const lookingIn = veilTarget(cloud, 0, 1, -22, 0, 0, 1, -2, 0);
  r.ok("looking toward a cloud within reach: veiled", lookingIn > 0.3, lookingIn.toFixed(3));
  const lookingAway = veilTarget(cloud, 0, 1, -22, 0, 0, -1, -2, 0);
  r.eq("looking away from it: clear", lookingAway, 0);
  const tooFar = veilTarget(cloud, 0, 1, -60, 0, 0, 1, -2, 0);
  r.eq("a cloud beyond veilReachM does not veil", tooFar, 0);
  // D4: your own fresh cloud does not veil the forward view, but does with Look back
  const own = cloudAt(0, 0, 0.3);
  r.eq("own fresh cloud: forward view clear (skipped)", veilTarget(own, 0, 1, 3, 0, 0, 1, 0, S.ownForwardGraceS), 0);
  r.ok("own cloud, Look back held: veiled", veilTarget(own, 0, 1, 3, 0, 0, 1, -2, 0) > 0.5);
  r.ok("someone else's cloud veils either way", veilTarget(own, 0, 1, 3, 0, 0, 1, 5, S.ownForwardGraceS) > 0.5);
  // smoothing: up fast, down slowly
  const up = veilStep(0, 1, 0.1);
  const down = 1 - veilStep(1, 0, 0.1);
  r.ok(
    "the veil rises faster than it falls",
    up > down && up > 0.3 && down < 0.3,
    `${up.toFixed(3)} / ${down.toFixed(3)}`,
  );
  let v = 0;
  for (let i = 0; i < 120; i++) v = veilStep(v, 0.5, 1 / 60);
  r.ok("and settles on its target", Math.abs(v - 0.5) < 0.01, v.toFixed(3));
}

export function concealmentSuites(): UnitSuite[] {
  return [
    { name: "unit: concealment volumes and queries", run: volumeChecks },
    { name: "unit: concealment lock skip", run: lockChecks },
    { name: "unit: smoke item tap, hold and fuel", run: itemChecks },
    { name: "unit: smoke roll bands", run: rollChecks },
    { name: "unit: smoke screen veil", run: veilChecks },
  ];
}
