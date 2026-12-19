// Unit suite: car classes (resolved specs, merge helper, per-class health numbers). Pure logic.
import { TUNING } from "../config/tuning";
import { CarHealth, blastRollShare, blastSpinShare } from "../vehicle/Damage";
import {
  CAR_CLASSES,
  DEFAULT_CAR_CLASS,
  isCarClassId,
  mergeDeep,
  overrideProblems,
  resolveCarSpec,
} from "../vehicle/CarClass";
import { dominatedPairs, dominates, expectedUnderFire, rankLowToHigh, relativeSpread } from "./balanceMath";
import type { BalanceMetric } from "./balanceMath";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function carClasses(r: UnitRecorder): void {
  const spec = resolveCarSpec("striker");
  const base = TUNING.car as Record<string, unknown>;
  const s = spec as unknown as Record<string, unknown>;
  for (const k of Object.keys(base)) r.eq(`striker.${k} equals TUNING.car`, s[k], base[k]);
  r.eq("striker classId", spec.classId, "striker");
  r.eq("default class is striker", DEFAULT_CAR_CLASS, "striker");
  r.eq("damage maxHealth default", spec.damage.maxHealth, TUNING.damage.maxHealth);
  r.eq("damage armor default", spec.damage.armor, 1);
  r.eq("damage partResist default", spec.damage.partResist, 1);
  r.same("resolve is cached", resolveCarSpec("striker"), spec);
  r.same("no-arg resolve is the default class", resolveCarSpec(), spec);
  r.ok("spec frozen", Object.isFrozen(spec));
  r.ok("spec.damage frozen", Object.isFrozen(spec.damage));
  r.ok("nested visual frozen", Object.isFrozen(spec.visual));
  r.ok("TUNING.car not frozen by resolving", !Object.isFrozen(TUNING.car));
  for (const id of CAR_CLASSES) r.ok(`${id} is a class id`, isCarClassId(id));
  for (const bad of ["Striker", "", "nope", 0, null, undefined, {}, ["striker"]])
    r.ok(`not a class id: ${JSON.stringify(bad) ?? "undefined"}`, !isCarClassId(bad));

  for (const id of CAR_CLASSES) {
    const { damage, perk: _perk, ...over } = TUNING.carClasses[id];
    r.eq(`${id}: every override key exists in TUNING.car with the same kind`, overrideProblems(TUNING.car, over), []);
    const dmgKeys = Object.keys(damage ?? {}).filter((k) => !["maxHealth", "armor", "partResist"].includes(k));
    r.eq(`${id}: damage override keys known`, dmgKeys, []);
  }
  r.eq(
    "override check catches typos and kind changes",
    overrideProblems({ a: 1, n: { b: 2 }, t: [1, 2] }, { a: 2, aa: 1, n: { b: "x", c: 1 }, t: [1] }),
    ["aa: unknown key", "n.b: string instead of number", "n.c: unknown key", "t: array1 instead of array2"],
  );

  const fixture = { a: 1, nested: { x: 1, y: 2, deep: { z: 3 } }, arr: [1, 2, 3], keep: "k" };
  const snapshot = JSON.stringify(fixture);
  const merged = mergeDeep(fixture, { nested: { y: 20, deep: { z: 30 } }, arr: [9] } as never) as typeof fixture;
  r.eq("merge: nested override", merged.nested, { x: 1, y: 20, deep: { z: 30 } });
  r.eq("merge: array replaced", merged.arr, [9]);
  r.eq("merge: untouched keys kept", [merged.a, merged.keep], [1, "k"]);
  r.eq("merge: base not mutated", JSON.stringify(fixture), snapshot);
  r.ok(
    "merge: result does not alias base",
    merged.nested !== fixture.nested && mergeDeep(fixture, {}).arr !== fixture.arr,
  );
}

function knockSlide(r: UnitRecorder): void {
  const K = TUNING.damage.knock;
  const h = new CarHealth();
  r.eq("knock slide: none before a hit", h.knockGrip(), 1);
  h.startSlide(K.gripMul, K.gripRecoverS);
  r.near("knock slide: starts at gripMul", h.knockGrip(), K.gripMul, 1e-9);
  h.startSlide(K.rocketGripMul, K.rocketRecoverS);
  r.ok(
    "knock slide: a weaker rocket hit does not cut a stronger slide short",
    h.slideMin === K.gripMul,
    String(h.slideMin),
    String(K.gripMul),
  );
  h.slideTick(false, 1);
  r.near("knock slide: does not recover in the air", h.knockGrip(), K.gripMul, 1e-9);
  h.slideTick(true, K.gripRecoverS / 2);
  r.near("knock slide: halfway back after half the time", h.knockGrip(), (1 + K.gripMul) / 2, 1e-9);
  h.slideTick(true, K.gripRecoverS);
  r.eq("knock slide: over after the recovery time", h.knockGrip(), 1);
  h.startSlide(K.rocketGripMul, K.rocketRecoverS);
  h.reset();
  r.eq("knock slide: reset clears it", h.knockGrip(), 1);
  r.ok(
    "knock slide: a missile bites harder and longer than a rocket",
    K.gripMul < K.rocketGripMul && K.gripRecoverS > K.rocketRecoverS,
    "",
    "gripMul < rocketGripMul, longer",
  );
  // blast spin: the nose swings away from the blast side (Babylon yaw + = right), most for side and rear-corner hits
  r.ok(
    "blast spin: a blast on the right swings the nose into it (positive yaw)",
    blastSpinShare(2, 0) > 0 && blastSpinShare(-2, 0) < 0,
    "",
    "right > 0 > left",
  );
  r.ok(
    "blast spin: side > front / rear in magnitude",
    Math.abs(blastSpinShare(2, 0)) > Math.abs(blastSpinShare(0.1, 2)) && Math.abs(blastSpinShare(0.1, 2)) > 0,
    "",
    "side > front",
  );
  r.ok(
    "blast spin: a rear corner spins more than a front corner",
    Math.abs(blastSpinShare(1, -2)) > Math.abs(blastSpinShare(1, 2)),
    "",
    "rear corner > front corner",
  );
  r.ok(
    "blast spin: never more than the full impulse",
    Math.abs(blastSpinShare(5, 0)) <= 1 && Math.abs(blastSpinShare(1, -1)) <= 1,
    "",
    "<= 1",
  );
  // blast roll: the car tips away from the blast (roll > 0 = right wheels lift, pitch > 0 = nose lifts)
  const side = { ...blastRollShare(1.2, 0, 0.9, 2.2) };
  r.ok(
    "blast roll: a side hit is all roll, away from the blast",
    side.roll > 0.99 && Math.abs(side.pitch) < 0.01 && blastRollShare(-1.2, 0, 0.9, 2.2).roll < -0.99,
    `roll ${side.roll.toFixed(2)} pitch ${side.pitch.toFixed(2)}`,
    "right blast: roll +1, left: -1, pitch 0",
  );
  const front = { ...blastRollShare(0, 2.5, 0.9, 2.2) };
  const rear = { ...blastRollShare(0, -2.5, 0.9, 2.2) };
  r.ok(
    "blast roll: an end hit is all pitch (front: nose up, rear: tail up)",
    front.pitch > 0.99 && rear.pitch < -0.99 && Math.abs(front.roll) < 0.01 && Math.abs(rear.roll) < 0.01,
    `front ${front.pitch.toFixed(2)} rear ${rear.pitch.toFixed(2)}`,
    "front +1, rear -1, roll 0",
  );
  const corner = { ...blastRollShare(0.9, 2.2, 0.9, 2.2) };
  r.ok(
    "blast roll: a corner (45 degrees) rolls and pitches, unit length",
    Math.abs(corner.roll - Math.SQRT1_2) < 1e-6 && Math.abs(corner.pitch - Math.SQRT1_2) < 1e-6,
    `${corner.roll.toFixed(3)}, ${corner.pitch.toFixed(3)}`,
    "sin / cos 45",
  );
  const mid = { ...blastRollShare(0, 0) };
  const rev = { ...blastRollShare(0, 0, 1, 1, -1) };
  const near = { ...blastRollShare(0.05, 0.02, 0.9, 2.2) };
  r.ok(
    "blast roll: under the car (a mine) the nose goes up, tail up when reversing, continuous with the edge",
    mid.pitch === 1 && mid.roll === 0 && rev.pitch === -1 && near.pitch > 0.5 && Math.abs(near.roll) < 0.2,
    `centre ${mid.pitch}, reverse ${rev.pitch}, near ${near.pitch.toFixed(2)}`,
    "centre pitch +-1",
  );
  r.ok(
    "blast roll: never more than the full impulse",
    [blastRollShare(3, 1), blastRollShare(-0.3, 0.2), blastRollShare(0.2, -0.1)].every(
      (v) => Math.hypot(v.roll, v.pitch) <= 1 + 1e-9,
    ),
    "",
    "|(roll, pitch)| <= 1",
  );
}

function carHealth(r: UnitRecorder): void {
  const hit = (h: CarHealth): void => {
    h.hit(10, 0, false, 1);
  };
  const plain = new CarHealth();
  hit(plain);
  const armored = new CarHealth({ maxHealth: 100, armor: 0.5, partResist: 1 });
  hit(armored);
  r.near("default health loses 10", plain.health, 90);
  r.near("armor 0.5 halves HP loss", armored.health, 95);
  r.near(
    "armor leaves part damage alone",
    armored.parts.reduce((a, b) => a + b, 0),
    plain.parts.reduce((a, b) => a + b, 0),
  );
  const sturdy = new CarHealth({ maxHealth: 100, armor: 1, partResist: 0.5 });
  const brittle = new CarHealth({ maxHealth: 100, armor: 1, partResist: 2 });
  hit(sturdy);
  hit(brittle);
  const sum = (h: CarHealth): number => h.parts.reduce((a, b) => a + b, 0);
  r.ok("part damage taken", sum(plain) > 0 && sum(plain) < 50, String(sum(plain)), "0 .. 50");
  r.near("partResist 2 doubles part damage", sum(brittle), sum(plain) * 2, 1e-9);
  r.near("partResist 0.5 halves part damage", sum(sturdy), sum(plain) / 2, 1e-9);
  r.near("partResist leaves HP loss alone", brittle.health, plain.health);
  const big = new CarHealth({ maxHealth: 150, armor: 1, partResist: 1 });
  r.eq("maxHealth sets the pool", big.health, 150);
  big.health = 10;
  big.reset();
  r.eq("reset restores maxHealth", big.health, 150);
}

function balanceMath(r: UnitRecorder): void {
  const metrics: BalanceMetric[] = [
    { key: "lap", lowerIsBetter: true },
    { key: "hp", lowerIsBetter: false },
  ];
  const fast = { lap: 90, hp: 100 };
  const slowTough = { lap: 95, hp: 130 };
  const slowWeak = { lap: 95, hp: 90 };
  r.ok("faster and tougher dominates", dominates(fast, slowWeak, metrics));
  r.ok("slower and weaker is dominated, not dominating", !dominates(slowWeak, fast, metrics));
  r.ok("trade-off (faster, less hp) does not dominate", !dominates(fast, slowTough, metrics));
  r.ok("trade-off the other way does not dominate", !dominates(slowTough, fast, metrics));
  r.ok("equal vectors do not dominate", !dominates(fast, { ...fast }, metrics));
  r.ok(
    "tie on one metric, better on the other dominates",
    dominates({ lap: 90, hp: 130 }, { lap: 90, hp: 100 }, metrics),
  );
  r.ok("lower lap time counts as better", dominates({ lap: 80, hp: 100 }, { lap: 81, hp: 100 }, metrics));
  r.ok("higher hp is not mistaken for worse", !dominates({ lap: 80, hp: 90 }, { lap: 80, hp: 100 }, metrics));
  r.ok("missing metric never dominates", !dominates({ lap: 1 }, { lap: 2, hp: 1 }, metrics));
  r.eq("dominatedPairs", dominatedPairs({ a: fast, b: slowWeak, c: slowTough }, metrics), ["a > b", "c > b"]);
  r.near("relativeSpread", relativeSpread([100, 102, 103]), 0.03);
  r.near(
    "expected under fire: 3 hits of 20 hp on a 100 hp pool = 0.6 wrecks of 10 s",
    expectedUnderFire(70, 3, 20, 100, 10),
    76,
  );
  r.near("expected under fire: no hits = the clean lap", expectedUnderFire(70, 0, 20, 100, 10), 70);
  r.near(
    "expected under fire: fractional, not stepped",
    expectedUnderFire(70, 3, 33.4, 100, 10) - expectedUnderFire(70, 3, 33.3, 100, 10),
    0.03,
    1e-9,
  );
  r.ok(
    "expected under fire: tougher pool costs less",
    expectedUnderFire(70, 3, 30, 140, 10) < expectedUnderFire(70, 3, 30, 80, 10),
  );
  r.eq("rankLowToHigh", rankLowToHigh({ x: 3, y: 1, z: 2 }), ["y", "z", "x"]);
}

/** CarHealth.repairKit (weapons v7): a full repair for every class; a wrecked or undamaged car cannot take one. */
function repairKitMaths(r: UnitRecorder): void {
  for (const id of CAR_CLASSES) {
    const spec = resolveCarSpec(id);
    const h = new CarHealth(spec.damage);
    r.ok(`${id}: a fresh car needs no repair`, !h.needsRepair);
    r.eq(`${id}: a fresh car cannot take a kit`, h.repairKit(), false);
    h.hit(30, 20, false, 1);
    h.setPart(3, 80);
    r.ok(`${id}: hurt, so it needs repair`, h.needsRepair);
    r.eq(`${id}: the kit is taken`, h.repairKit(), true);
    r.eq(`${id}: full HP to the class maximum`, h.health, spec.damage.maxHealth);
    r.eq(
      `${id}: every part at 0`,
      h.parts.every((p) => p === 0),
      true,
    );
    r.ok(`${id}: not wrecked`, !h.wrecked);
    r.eq(`${id}: used up (nothing left to repair)`, h.repairKit(), false);
    // parts alone are enough
    h.setPart(6, 15);
    r.eq(`${id}: part damage alone takes a kit`, h.repairKit(), true);
    // HP alone
    h.health = spec.damage.maxHealth - 1;
    r.eq(`${id}: HP loss alone takes a kit`, h.repairKit(), true);
    r.eq(`${id}: ... to full`, h.health, spec.damage.maxHealth);
  }
  // wrecked / out of HP: no kit, nothing changes
  const w = new CarHealth();
  w.health = 0;
  w.setPart(0, 50);
  r.eq("0 HP (wrecks next tick): no kit", w.repairKit(), false);
  r.eq("... and the HP stays 0", w.health, 0);
  w.health = 20;
  w.wrecked = true;
  r.eq("wrecked: no kit", w.repairKit(), false);
  r.eq("... and the parts stay damaged", w.parts[0], 50);
  // the rest of reset() is untouched: the ramp grace, knock timers and wreck state
  const k = new CarHealth();
  k.health = 40;
  k.knockLeft = 1.5;
  k.rampGraceLeft = 0.5;
  k.skipImpact = 3;
  k.repairKit();
  r.eq("knock grace untouched", k.knockLeft, 1.5);
  r.eq("ramp grace untouched", k.rampGraceLeft, 0.5);
  r.eq("skipImpact untouched", k.skipImpact, 3);
}

export function carClassSuite(): UnitSuite {
  return {
    name: "unit: car classes",
    run: (r) => {
      carClasses(r);
      carHealth(r);
      knockSlide(r);
      repairKitMaths(r);
      balanceMath(r);
    },
  };
}
