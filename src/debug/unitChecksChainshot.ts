// Unit suites: Chain shot (weapons/chainshot.ts, docs/PLAN-v23-tether-shadow.md 3.2): the span-vs-box hit maths, the wrap timer
// and steer clamp on CarHealth, the pair rope length and the roll bands. Pure logic: no scene, no Havok.
import { TUNING } from "../config/tuning";
import { CarHealth } from "../vehicle/Damage";
import { pairRestLength, spanHitsFootprint } from "../weapons/chainshot";
import type { CarFootprint } from "../weapons/chainshot";
import { OFFENSIVE_ITEMS, rollShares, rollWeight } from "../weapons/rollWeights";
import type { UnitRecorder } from "./unitRecorder";
import type { UnitSuite } from "./unitChecks";

const C = TUNING.weapons.chainshot;
const HALF = C.spanM / 2;

/** A Striker-sized footprint heading +z (yaw 0) centred at (x, z). */
const car = (x: number, z: number, yaw = 0): CarFootprint => ({ x, z, yaw, halfW: 0.9, halfL: 2.1 });

function spanChecks(r: UnitRecorder): void {
  // the chain flies along +z through z = 10 -> 11.2 (one tick at 70 m/s); the span lies across it (x)
  const hit = (f: CarFootprint, z0 = 10, z1 = 11.2): boolean => spanHitsFootprint(0, z0, 0, z1, HALF, f);
  r.ok("span: a car dead ahead is hit", hit(car(0, 12)));
  r.ok("span: a car whose flank is inside the span is hit", hit(car(2.0, 12)));
  r.ok("span: a car just outside the span plus its half width is missed", !hit(car(HALF + 0.9 + 0.15, 12)));
  // v27 width (spanM 5.0): a car's flank is caught up to spanM/2 + half its width from the path
  r.ok("span: v27 a car just inside the widened span is hit", hit(car(HALF + 0.9 - 0.1, 12)));
  r.ok("span: v27 a car just outside the widened span is missed", !hit(car(HALF + 0.9 + 0.1, 12)));
  r.ok("span: v27 the chain is 5 m wide", C.spanM === 5);
  r.ok("span: a car clearly beside the path is missed", !hit(car(7, 12)));
  r.ok("span: a car behind the chain is missed", !hit(car(0, 5)));
  r.ok("span: a car far ahead (not reached this tick) is missed", !hit(car(0, 20)));
  // two cars side by side 2.5 m apart: both inside the span
  r.ok("span: two cars side by side 2.5 m apart are both hit", hit(car(-1.25, 12)) && hit(car(1.25, 12)));
  r.ok("span: two cars 6 m apart: only the one in the path is hit", hit(car(0, 12)) && !hit(car(6, 12)));
  // the sweep cannot tunnel: a 5 m step over a 1.8 m wide, 4.2 m long car is still found, from either side
  r.ok("span: a long sweep over a car is not tunnelled", spanHitsFootprint(0, 8, 0, 14, HALF, car(0, 11)));
  r.ok("span: a sweep that ends before the car misses it", !spanHitsFootprint(0, 8, 0, 8.8, HALF, car(0, 12)));
  // direction independence: a chain flying along +x hits a car ahead on +x with the span across z
  r.ok("span: along +x, a car ahead is hit", spanHitsFootprint(10, 0, 11.2, 0, HALF, car(12, 0, Math.PI / 2)));
  r.ok(
    "span: along +x, a car off to the side is missed",
    !spanHitsFootprint(10, 0, 11.2, 0, HALF, car(12, 5, Math.PI / 2)),
  );
  // a rotated car (45 degrees) still catches the span by its corner
  r.ok("span: a car turned 45 degrees across the path is hit", hit(car(1.9, 12, Math.PI / 4)));
}

function wrapChecks(r: UnitRecorder): void {
  const h = new CarHealth();
  r.eq("wrap: none to begin with (no clamp, no grip loss)", [h.wrapLeft, h.wrapSteerMax(), h.wrapGripMul()], [0, 1, 1]);
  h.startWrap(C.wrap.durationS, C.wrap.steerMax, C.wrap.gripMul);
  r.eq("wrap: the steering is clamped to the wrap's number", h.wrapSteerMax(), C.wrap.steerMax);
  r.eq("wrap: the lateral grip is the wrap's multiplier", h.wrapGripMul(), C.wrap.gripMul);
  const dt = TUNING.sim.fixedDt;
  const ticks = Math.round(C.wrap.durationS / dt);
  for (let i = 0; i < ticks - 2; i++) h.wrapTick(dt);
  r.ok("wrap: still on just before the end", h.wrapSteerMax() < 1);
  for (let i = 0; i < 4; i++) h.wrapTick(dt);
  r.eq(
    "wrap: over after durationS (steer and grip back to 1)",
    [h.wrapLeft, h.wrapSteerMax(), h.wrapGripMul()],
    [0, 1, 1],
  );

  // a second wrap keeps the stronger numbers and the longer time
  h.startWrap(0.8, 0.5, 0.8);
  h.startWrap(1.5, 0.15, 0.6);
  r.eq(
    "wrap: stacking keeps the tighter clamp, lower grip, longer time",
    [h.wrapLeft, h.wrapSteerMax(), h.wrapGripMul()],
    [1.5, 0.15, 0.6],
  );
  h.startWrap(0.3, 0.6, 0.9);
  r.eq(
    "wrap: a weaker one after it changes nothing",
    [h.wrapLeft, h.wrapSteerMax(), h.wrapGripMul()],
    [1.5, 0.15, 0.6],
  );

  // state round trip (CarState.hp: prediction copies it) and the reset
  const s = h.getState();
  const g = new CarHealth();
  g.setState(s);
  r.eq("wrap: round-trips through HealthState", [g.wrapLeft, g.wrapSteer, g.wrapGrip], [1.5, 0.15, 0.6]);
  const old = h.getState();
  delete old.wrapLeft;
  delete old.wrapSteer;
  delete old.wrapGrip;
  g.setState(old);
  r.eq("wrap: a state without the fields means no wrap", [g.wrapLeft, g.wrapSteerMax(), g.wrapGripMul()], [0, 1, 1]);
  h.reset();
  r.eq("wrap: a respawn / reset clears it", [h.wrapLeft, h.wrapSteerMax()], [0, 1]);

  // part damage lands on the two rear wheels only
  const p = new CarHealth();
  p.wrapParts(C.wrap.partHp, C.wrap.partGain);
  r.ok("wrap: the rear wheels take the part damage", p.parts[2]! > 0 && p.parts[2] === p.parts[3]);
  r.eq("wrap: nothing else is hurt", [p.parts[0], p.parts[1], p.parts[4], p.parts[5], p.parts[6]], [0, 0, 0, 0, 0]);
  r.eq("wrap: the part damage costs no health", p.health, new CarHealth().health);
}

function pairChecks(r: UnitRecorder): void {
  const P = C.pair;
  r.eq("pair rope: cars side by side (2.5 m) get the shortest rope", pairRestLength(2.5), P.restMinM);
  r.eq("pair rope: a far pair is clamped to the longest", pairRestLength(30), P.restMaxM);
  const mid = pairRestLength(2 * P.attachSideM + 5);
  r.ok("pair rope: in between it is the hook gap", Math.abs(mid - 5) < 1e-9, String(mid), "5");
  r.ok(
    "pair rope: the numbers are the plan's (4-6 m, 3 s, breaks at 35 degrees)",
    P.restMinM === 4 && P.restMaxM === 6 && P.ttlS === 3 && P.breakSlipDeg === 35,
  );
  r.ok("pair wrap is lighter than the single wrap", P.wrap.durationS < C.wrap.durationS && P.hp < C.hp);
}

function rollChecks(r: UnitRecorder): void {
  r.ok("roll: chain shot is an offensive item", OFFENSIVE_ITEMS.includes("chainshot"));
  r.ok(
    "roll: it leans to the back of the pack",
    rollWeight("chainshot", 8, 8) > rollWeight("chainshot", 1, 8),
    `${rollWeight("chainshot", 8, 8)} vs ${rollWeight("chainshot", 1, 8)}`,
    "last > leader",
  );
  const lead = rollShares(1, 8);
  const last = rollShares(8, 8);
  r.ok(
    "roll: the leader stays about 55% defensive",
    lead.defensive >= 0.52 && lead.defensive <= 0.58,
    lead.defensive.toFixed(3),
  );
  r.ok(
    "roll: the last car stays about 60% offensive",
    last.offensive >= 0.57 && last.offensive <= 0.65,
    last.offensive.toFixed(3),
  );
  r.eq(
    "roll: two charges a pickup, the most the mount holds",
    [TUNING.weapons.items.chainshot.charges, TUNING.weapons.items.chainshot.maxCharges],
    [2, 2],
  );
}

export function chainshotSuites(): UnitSuite[] {
  return [
    { name: "unit: chainshot span hit", run: spanChecks },
    { name: "unit: chainshot wrap state", run: wrapChecks },
    { name: "unit: chainshot pair rope", run: pairChecks },
    { name: "unit: chainshot roll bands", run: rollChecks },
  ];
}
