// Unit suite: the powerslide model (vehicle/driftModel.ts): slip-angle target and the phase machine. Pure logic.
import { CAR_CLASSES, resolveCarSpec } from "../vehicle/CarClass";
import {
  DRIFT_ENTERING,
  DRIFT_EXITING,
  DRIFT_HOLDING,
  DRIFT_IDLE,
  driftTargetSlip,
  gripYawRate,
  isDriftActive,
  newDriftPhaseState,
  stepDriftPhase,
  tyreLoadFactor,
} from "../vehicle/driftModel";
import type { DriftPhaseState, DriftStepInput } from "../vehicle/driftModel";
import { StuckDetector } from "../vehicle/stuckDetector";
import type { StuckState } from "../vehicle/CarState";
import { TUNING } from "../config/tuning";
import {
  CarHealth,
  PART_ENGINE,
  crashLimit,
  impactDamage,
  rampGraceActive,
  rampGraceHp,
  stepRampGrace,
} from "../vehicle/Damage";
import type { RampGraceState } from "../vehicle/Damage";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const DEG = Math.PI / 180;
const DT = 1 / 60;
const NEUTRAL = { rearGrip: 1 };

const base = (over: Partial<DriftStepInput> = {}): DriftStepInput => ({
  drift: true,
  steer: 1,
  throttle: 1,
  brake: 0,
  speedKmh: 100,
  grounded: 4,
  beta: 0,
  targetBeta: 36 * DEG,
  dt: DT,
  ...over,
});

/** Steps `n` ticks with `input` (or a function of the tick). */
function run(
  s: DriftPhaseState,
  spec: ReturnType<typeof resolveCarSpec>,
  n: number,
  input: Partial<DriftStepInput> | ((k: number) => Partial<DriftStepInput>),
): void {
  for (let k = 0; k < n; k++) stepDriftPhase(s, base(typeof input === "function" ? input(k) : input), spec);
}

function gripYaw(r: UnitRecorder): void {
  const L = 2.7;
  const aMax = 9;
  r.near("low speed: v * tan(delta) / L", gripYawRate(0.1, 5, L, aMax), (5 * Math.tan(0.1)) / L, 1e-12);
  r.near("sign follows the steer (left)", gripYawRate(-0.1, 5, L, aMax), -(5 * Math.tan(0.1)) / L, 1e-12);
  r.ok("right steer gives a positive yaw rate", gripYawRate(0.05, 20, L, aMax) > 0);
  r.near("high speed: capped at aLatMax / v", gripYawRate(0.2, 40, L, aMax), aMax / 40, 1e-12);
  r.near("... and negative the same", gripYawRate(-0.2, 40, L, aMax), -aMax / 40, 1e-12);
  r.eq("at rest: 0", gripYawRate(0.3, 0, L, aMax), 0);
  r.eq("below 1 m/s: 0", gripYawRate(0.3, 0.9, L, aMax), 0);
  r.eq("straight wheels: 0", gripYawRate(0, 30, L, aMax), 0);
}

function targetSlip(r: UnitRecorder): void {
  for (const id of CAR_CLASSES) {
    const c = resolveCarSpec(id);
    let mono = true;
    let prev = -1;
    for (let st = -1; st <= 1.0001; st += 0.1) {
      const b = driftTargetSlip(st, 1, 0, c, NEUTRAL);
      if (b < prev) mono = false;
      prev = b;
    }
    r.ok(`${id}: slip target monotone in steer`, mono);
    r.near(
      `${id}: full counter-steer (no throttle) = counter angle`,
      driftTargetSlip(-1, 0, 0, c, NEUTRAL),
      c.driftSlipCounter * DEG,
      1e-9,
    );
    r.near(
      `${id}: centred steer (no throttle) = neutral angle`,
      driftTargetSlip(0, 0, 0, c, NEUTRAL),
      c.driftSlipNeutral * DEG,
      1e-9,
    );
    r.near(
      `${id}: full steer (no throttle) = full angle`,
      driftTargetSlip(1, 0, 0, c, NEUTRAL),
      c.driftSlipFull * DEG,
      1e-9,
    );
    r.ok(
      `${id}: counter < neutral < full`,
      c.driftSlipCounter < c.driftSlipNeutral && c.driftSlipNeutral < c.driftSlipFull,
    );
    r.near(
      `${id}: throttle adds driftSlipThrottle`,
      driftTargetSlip(0.5, 1, 0, c, NEUTRAL) - driftTargetSlip(0.5, 0, 0, c, NEUTRAL),
      c.driftSlipThrottle * DEG,
      1e-9,
    );
    r.ok(
      `${id}: lifting tightens the angle`,
      driftTargetSlip(1, 0.2, 0, c, NEUTRAL) < driftTargetSlip(1, 1, 0, c, NEUTRAL),
    );
    r.near(
      `${id}: off-road term`,
      driftTargetSlip(0, 0, 1, c, NEUTRAL) - driftTargetSlip(0, 0, 0, c, NEUTRAL),
      c.driftSlipLoose * DEG,
      1e-9,
    );
    const dmg = driftTargetSlip(0, 0, 0, c, { rearGrip: 0.8 }) - driftTargetSlip(0, 0, 0, c, NEUTRAL);
    r.range(`${id}: rear damage adds up to ~5 deg`, dmg / DEG, 4, 6);
    r.ok(
      `${id}: slip target capped`,
      driftTargetSlip(1, 1, 1, { ...c, driftSlipFull: 80 }, { rearGrip: 0 }) <= c.driftSlipCap * DEG + 1e-12,
    );
    r.ok(
      `${id}: full + throttle + loose + damage is held at the cap`,
      driftTargetSlip(1, 1, 1, c, { rearGrip: 0.8 }) <= c.driftSlipCap * DEG + 1e-12,
    );
    r.ok(
      `${id}: steer beyond +-1 clamps`,
      driftTargetSlip(3, 1, 0, c, NEUTRAL) === driftTargetSlip(1, 1, 0, c, NEUTRAL),
    );
  }
}

function phases(r: UnitRecorder): void {
  const c = resolveCarSpec("striker");
  const fresh = (): DriftPhaseState => newDriftPhaseState();

  // entry conditions
  let s = fresh();
  run(s, c, 1, { drift: false });
  r.eq("button not held: stays idle", s.phase, DRIFT_IDLE);
  s = fresh();
  run(s, c, 1, { speedKmh: c.driftMinSpeedKmh - 1 });
  r.eq("too slow: stays idle", s.phase, DRIFT_IDLE);
  s = fresh();
  run(s, c, 1, { grounded: 1 });
  r.eq("fewer than 2 wheels grounded: stays idle", s.phase, DRIFT_IDLE);
  s = fresh();
  run(s, c, 1, { steer: 0, beta: 0 });
  r.eq("no steer and no slip: stays idle", s.phase, DRIFT_IDLE);
  s = fresh();
  run(s, c, 1, { steer: -0.1, beta: 0 });
  r.eq("a light steer (an analog thumb just past the deadzone): entering", s.phase, DRIFT_ENTERING);
  r.eq("a light steer latches its side", s.side, -1);
  s = fresh();
  run(s, c, 1, { steer: 0.5 });
  r.eq("steer > entry: entering", s.phase, DRIFT_ENTERING);
  r.eq("side latched from steer (right)", s.side, 1);
  s = fresh();
  run(s, c, 1, { steer: -0.5 });
  r.eq("side latched from steer (left)", s.side, -1);
  s = fresh();
  run(s, c, 1, { steer: 0, beta: -12 * DEG });
  r.eq("slip > entry beta without steer: entering", s.phase, DRIFT_ENTERING);
  r.eq("side latched from the slip sign", s.side, -1);
  s = fresh();
  run(s, c, 1, { steer: 0, beta: 100 * DEG });
  r.eq("already spun: no entry", s.phase, DRIFT_IDLE);
  r.ok(
    "entering counts as drifting, idle and exiting do not",
    isDriftActive(DRIFT_ENTERING) &&
      isDriftActive(DRIFT_HOLDING) &&
      !isDriftActive(DRIFT_IDLE) &&
      !isDriftActive(DRIFT_EXITING),
  );

  // entering -> holding
  s = fresh();
  run(s, c, 1, {});
  run(s, c, 1, { beta: 20 * DEG });
  r.eq("entering until the angle is near the target", s.phase, DRIFT_ENTERING);
  run(s, c, 1, { beta: 33 * DEG });
  r.eq("holding once at driftHoldFrac of the target", s.phase, DRIFT_HOLDING);
  s = fresh();
  run(s, c, Math.ceil(c.driftEnterTime / DT) + 2, { beta: 5 * DEG });
  r.eq("holding after driftEnterTime even without the angle", s.phase, DRIFT_HOLDING);

  // flick
  s = fresh();
  run(s, c, 1, { drift: true, steer: 0, brake: 1 });
  r.near("brake opens the flick window", s.flickTimer, c.driftFlickWindow, 1e-9);
  run(s, c, 12, { steer: 0 });
  r.ok("window runs down", s.flickTimer < c.driftFlickWindow);
  run(s, c, 1, { steer: 1 });
  r.eq("entry inside the window", s.phase, DRIFT_ENTERING);
  r.ok("flick strength kept at entry", s.flickTimer > 0);
  s = fresh();
  run(s, c, 1, { steer: 0, throttle: 1 });
  run(s, c, 1, { steer: 0, throttle: 0 });
  r.near("a throttle lift opens the window too", s.flickTimer, c.driftFlickWindow, 1e-9);
  s = fresh();
  run(s, c, Math.ceil((c.driftFlickWindow + 0.1) / DT), { steer: 0, brake: 1 });
  run(s, c, Math.ceil((c.driftFlickWindow + 0.1) / DT), { steer: 0, brake: 0 });
  r.eq("window expires", s.flickTimer, 0);
  s = fresh();
  run(s, c, 5, { steer: 0, throttle: 0 });
  r.eq("coasting from the start is not a lift", s.flickTimer, 0);

  // exit causes
  const exitFrom = (over: Partial<DriftStepInput>, ticks = 1): number => {
    const x = fresh();
    run(x, c, 1, {});
    run(x, c, 2, { beta: 35 * DEG });
    run(x, c, ticks, over);
    return x.phase;
  };
  r.eq("button released: exiting", exitFrom({ drift: false, beta: 35 * DEG }), DRIFT_EXITING);
  r.eq(
    "speed below min - margin: exiting",
    exitFrom({ speedKmh: c.driftMinSpeedKmh - c.driftExitSpeedMargin - 1, beta: 35 * DEG }),
    DRIFT_EXITING,
  );
  r.eq(
    "speed between min - margin and min: still drifting",
    exitFrom({ speedKmh: c.driftMinSpeedKmh - 2, beta: 35 * DEG }),
    DRIFT_HOLDING,
  );
  r.eq("airborne briefly: still drifting", exitFrom({ grounded: 0, beta: 35 * DEG }, 10), DRIFT_HOLDING);
  r.eq(
    "airborne > driftAirTime: exiting",
    exitFrom({ grounded: 0, beta: 35 * DEG }, Math.ceil(c.driftAirTime / DT) + 2),
    DRIFT_EXITING,
  );
  r.eq("spun (|beta| > 90): exiting", exitFrom({ beta: 95 * DEG }), DRIFT_EXITING);
  r.eq("spun the other way: exiting", exitFrom({ beta: -95 * DEG }), DRIFT_EXITING);
  s = fresh();
  run(s, c, 1, {});
  run(s, c, 2, { beta: 35 * DEG });
  run(s, c, 1, { drift: false });
  r.eq(
    "exit holds while the slip is still open",
    (run(s, c, Math.ceil(c.driftExitMaxTime / DT) - 5, { drift: false, beta: 20 * DEG }), s.phase),
    DRIFT_EXITING,
  );
  run(s, c, 10, { drift: false, beta: 20 * DEG });
  r.eq("exit ends at driftExitMaxTime even with slip left", s.phase, DRIFT_IDLE);
  s = fresh();
  run(s, c, 1, {});
  run(s, c, 2, { beta: 35 * DEG });
  run(s, c, 1, { drift: false, beta: 35 * DEG });
  run(s, c, 3, { drift: false, beta: 1 * DEG, yawErr: 0 });
  r.eq("slip closed but before driftExitMinTime: still exiting", s.phase, DRIFT_EXITING);
  run(s, c, Math.ceil(c.driftExitMinTime / DT), { drift: false, beta: 1 * DEG, yawErr: 0 });
  r.eq("slip closed and yaw settled: idle", s.phase, DRIFT_IDLE);
  s = fresh();
  run(s, c, 1, {});
  run(s, c, 2, { beta: 35 * DEG });
  run(s, c, 1, { drift: false, beta: 35 * DEG });
  run(s, c, Math.ceil(c.driftExitMinTime / DT) + 3, { drift: false, beta: 1 * DEG, yawErr: 2 * c.driftExitDoneYaw });
  r.eq("yaw rate still off the grip rate: still exiting", s.phase, DRIFT_EXITING);

  // re-entry: a fresh press during the exit
  const exiting = (ticks: number, over: Partial<DriftStepInput>): DriftPhaseState => {
    const x = fresh();
    run(x, c, 1, {});
    run(x, c, 2, { beta: 35 * DEG });
    run(x, c, ticks, { drift: false, beta: 20 * DEG, ...over });
    return x;
  };
  s = exiting(3, {});
  run(s, c, 1, { drift: true, beta: 20 * DEG });
  r.eq("released, then pressed again: entering", s.phase, DRIFT_ENTERING);
  r.eq("... on the same side", s.side, 1);
  r.eq("... with the phase time reset", s.phaseTime, 0);
  s = exiting(3, {});
  run(s, c, 1, { drift: true, steer: -1, beta: 20 * DEG });
  r.eq("re-entry with the opposite steer: side re-latched", s.side, -1);
  s = exiting(3, {});
  run(s, c, 1, { drift: true, steer: -0.3, beta: 20 * DEG });
  r.eq("re-entry with a light opposite steer keeps the side", s.side, 1);
  s = exiting(3, { speedKmh: c.driftMinSpeedKmh - 1 });
  run(s, c, 1, { drift: true, beta: 20 * DEG, speedKmh: c.driftMinSpeedKmh - 1 });
  r.eq("not re-entered at low speed", s.phase, DRIFT_EXITING);
  s = exiting(3, {});
  run(s, c, 1, { drift: true, beta: 20 * DEG, grounded: 1 });
  r.eq("not re-entered with fewer than 2 wheels down", s.phase, DRIFT_EXITING);
  // the button was held through an exit caused by speed / spin: holding it is not a fresh press
  s = fresh();
  run(s, c, 1, {});
  run(s, c, 2, { beta: 35 * DEG });
  run(s, c, 1, { beta: 95 * DEG });
  run(s, c, 3, { beta: 30 * DEG });
  r.eq("exit with the button still held (spin): no re-entry", s.phase, DRIFT_EXITING);
  run(s, c, 1, { drift: false, beta: 30 * DEG });
  run(s, c, 1, { drift: true, beta: 30 * DEG });
  r.eq("... until it was released and pressed again", s.phase, DRIFT_ENTERING);

  // side switch: the opposite steer held; not before ~0.6 s, then the side swaps and the phase is entering again
  s = fresh();
  run(s, c, 1, {});
  run(s, c, 2, { beta: 35 * DEG });
  r.eq("latched right", s.side, 1);
  run(s, c, Math.round(0.55 / DT), { steer: -1, beta: 10 * DEG });
  r.eq("0.55 s of counter-steer: no switch yet", s.side, 1);
  run(s, c, Math.round(0.2 / DT), { steer: -1, beta: 2 * DEG });
  r.eq("held long enough: side swaps", s.side, -1);
  r.eq("... and the car enters the new side", s.phase, DRIFT_ENTERING);
  s = fresh();
  run(s, c, 1, {});
  run(s, c, 2, { beta: 35 * DEG });
  for (let k = 0; k < 8; k++) {
    run(s, c, Math.round(0.3 / DT), { steer: -1, beta: 10 * DEG });
    run(s, c, Math.round(0.3 / DT), { steer: 1, beta: 10 * DEG });
  }
  r.eq("a wiggle of the steer never swaps the side", s.side, 1);
  s = fresh();
  run(s, c, 1, {});
  run(s, c, 2, { beta: 35 * DEG });
  run(s, c, Math.round(2 / DT), { steer: -0.3, beta: 10 * DEG });
  r.eq("a light counter-steer does not swap", s.side, 1);

  // airborne timer resets on landing
  s = fresh();
  run(s, c, 1, {});
  run(s, c, 2, { beta: 35 * DEG });
  run(s, c, 12, { grounded: 0, beta: 35 * DEG });
  run(s, c, 1, { beta: 35 * DEG });
  r.eq("landing resets the air timer", s.airTime, 0);
}

function loadSensitivity(r: UnitRecorder): void {
  r.near("tyre load factor is 1 at the static load", tyreLoadFactor(1, 0.1), 1);
  let mono = true;
  for (let x = 0.1; x < 3; x += 0.1) if (tyreLoadFactor(x + 0.1, 0.1) > tyreLoadFactor(x, 0.1)) mono = false;
  r.ok("tyre load factor is monotone decreasing in load", mono);
  r.ok("more load, less grip per load", tyreLoadFactor(1.5, 0.1) < 1 && tyreLoadFactor(0.5, 0.1) > 1);
  r.near("clamped low", tyreLoadFactor(50, 0.1), 0.75);
  r.near("clamped high", tyreLoadFactor(0, 0.5), 1.05);
  r.near("zero sensitivity is neutral", tyreLoadFactor(2, 0), 1);
}

/** Ramp landing grace (Damage.ts): the hp decision and the flight / touchdown state machine. */
function rampGrace(r: UnitRecorder): void {
  const G = 8;
  r.eq("grace: within the limit on the road costs nothing", rampGraceHp(12, 7, false, true, G), 0);
  r.eq("grace: at the limit costs nothing", rampGraceHp(12, G, false, true, G), 0);
  r.eq("grace: overshoot (dv above the limit) pays in full", rampGraceHp(12, 8.01, false, true, G), 12);
  r.eq("grace: off the road pays in full", rampGraceHp(12, 7, true, true, G), 12);
  r.eq("grace: inactive pays in full", rampGraceHp(12, 7, false, false, G), 12);

  const S = (): RampGraceState => ({ rampTouch: false, rampAir: false, rampGraceLeft: 0 });
  const s = S();
  stepRampGrace(s, 4, true, DT, 0.3);
  r.ok("grace: on the ramp, not active yet", s.rampTouch && !rampGraceActive(s));
  stepRampGrace(s, 0, false, DT, 0.3);
  r.ok("grace: leaving the ramp starts the flight", s.rampAir && !s.rampTouch && rampGraceActive(s));
  for (let i = 0; i < 60; i++) stepRampGrace(s, 0, false, DT, 0.3);
  r.ok("grace: still in flight after 1 s", s.rampAir);
  stepRampGrace(s, 2, false, DT, 0.3);
  r.ok(
    "grace: touchdown ends the flight, starts the landing grace",
    !s.rampAir && s.rampGraceLeft === 0.3 && rampGraceActive(s),
  );
  for (let i = 0; i < 16; i++) stepRampGrace(s, 4, false, DT, 0.3);
  r.ok("grace: still active 16 ticks after touchdown", rampGraceActive(s));
  for (let i = 0; i < 2; i++) stepRampGrace(s, 4, false, DT, 0.3);
  r.ok("grace: ends ~0.3 s after touchdown", !rampGraceActive(s));
  const plain = S();
  stepRampGrace(plain, 4, false, DT, 0.3);
  stepRampGrace(plain, 0, false, DT, 0.3);
  stepRampGrace(plain, 4, false, DT, 0.3);
  r.ok("grace: a hop off the plain road gets none", !rampGraceActive(plain));
  const bounce = S();
  stepRampGrace(bounce, 4, true, DT, 0.3);
  stepRampGrace(bounce, 0, false, DT, 0.3);
  stepRampGrace(bounce, 4, false, DT, 0.3);
  stepRampGrace(bounce, 0, false, DT, 0.3);
  r.ok(
    "grace: a bounce keeps counting down (no new flight)",
    !bounce.rampAir && bounce.rampGraceLeft > 0 && bounce.rampGraceLeft < 0.3,
  );

  // CarHealth: the grace waives a landing on the road, not one off it; the state round-trips; reset clears it
  const grace = { landingGraceDv: G, landingGraceSeconds: 0.3 };
  const h = new CarHealth(undefined, grace);
  h.rampTick(4, true, DT);
  h.rampTick(0, false, DT);
  h.impact(7.5, undefined, undefined, false);
  r.eq("CarHealth: a ramp landing within the limit is free", h.health, 100);
  const copy = new CarHealth(undefined, grace);
  copy.setState(h.getState());
  r.ok("CarHealth: get/setState carries the grace", copy.rampAir && rampGraceActive(copy));
  h.impact(7.5, undefined, undefined, true);
  r.near("CarHealth: landing off the road pays the normal damage", h.health, 100 - impactDamage(7.5));
  h.reset();
  r.ok("CarHealth: reset clears the grace", !rampGraceActive(h) && !h.rampTouch);
  const old = new CarHealth(undefined, grace);
  old.setState({ health: 100, wrecked: false, wreckLeft: 0, skipImpact: 0, parts: [] });
  r.ok("CarHealth: a state without the grace fields loads as none", !rampGraceActive(old) && !old.rampTouch);
}

/** Stuck hint (vehicle/stuckDetector.ts): n ticks of `sample`. */
/** Crash limits (TUNING.damage.crash): one budget per crash window, a soft crash never wrecks, a hard one only at low HP. */
function crashLimits(r: UnitRecorder): void {
  const C = TUNING.damage.crash;
  const soft = C.hardDv - 1;
  const hard = C.hardDv + 5;
  r.near("crashLimit: a small crash is untouched", crashLimit(10, soft, 100, 1, 0), 10);
  r.near("crashLimit: one crash is capped at maxHp", crashLimit(200, hard, 100, 1, 0), C.maxHp);
  r.near("crashLimit: what is left of the window budget", crashLimit(40, hard, 100, 1, C.maxHp - 15), 15);
  r.near("crashLimit: a spent window takes nothing", crashLimit(40, hard, 100, 1, C.maxHp), 0);
  r.near("crashLimit: a soft crash stops at the floor", crashLimit(40, soft, 30, 1, 0), 30 - C.softFloorHp);
  r.near("crashLimit: the floor holds after armour", crashLimit(40, soft, 30, 0.5, 0), (30 - C.softFloorHp) / 0.5);
  r.near("crashLimit: below the floor a soft crash costs nothing", crashLimit(40, soft, C.softFloorHp - 5, 1, 0), 0);
  r.near("crashLimit: a hard crash ignores the floor", crashLimit(40, hard, 30, 1, 0), 40);

  // CarHealth: a hard crash from full health never wrecks; scraping at low health never wrecks; a hard crash at low health does
  const dvFor = (hp: number): number => TUNING.damage.impactThreshold + hp / TUNING.damage.impactScale;
  const full = new CarHealth();
  full.impact(dvFor(500));
  r.ok("CarHealth: the hardest crash from full health is not a wreck", !full.checkWreck() && full.health > 0);
  r.near("CarHealth: ... and costs maxHp", full.health, 100 - C.maxHp);
  full.impact(dvFor(500)); // the same crash window: the budget is spent
  r.near("CarHealth: a second tick of the same crash costs nothing more", full.health, 100 - C.maxHp);
  for (let i = 0; i < Math.round(C.windowS / TUNING.sim.fixedDt) + 1; i++) full.impact(0);
  full.impact(dvFor(500));
  r.ok("CarHealth: a new hard crash after the window, at low health, wrecks", full.checkWreck());

  const scrape = new CarHealth();
  scrape.setState({ ...scrape.getState(), health: 25 });
  for (let i = 0; i < 600; i++) scrape.impact(Math.min(C.hardDv - 0.5, dvFor(8)), () => ({ angle: 0, below: false }));
  r.ok("CarHealth: ten seconds of soft crashes at low health never wreck", !scrape.checkWreck());
  r.near("CarHealth: ... health stops at the soft floor", scrape.health, C.softFloorHp);
  r.ok("CarHealth: ... the engine stops at softEngineMax", scrape.parts[PART_ENGINE]! <= C.softEngineMax + 1e-9);
}

function stuckRun(
  d: StuckDetector,
  seconds: number,
  sample:
    | { x: number; z: number; upY: number; wheelsGrounded: number }
    | ((t: number) => { x: number; z: number; upY: number; wheelsGrounded: number }),
): void {
  const n = Math.round(seconds / DT);
  for (let k = 0; k < n; k++) d.update(DT, typeof sample === "function" ? sample(k * DT) : sample);
}

function stuckHint(r: UnitRecorder): void {
  const T = TUNING.car.stuck;
  const side = { x: 3, z: 4, upY: 0.1, wheelsGrounded: 2 };
  const up = { x: 3, z: 4, upY: 1, wheelsGrounded: 4 };
  let d = new StuckDetector(T);
  stuckRun(d, 4.9, side);
  r.near("still and on its side: time accumulates", d.stuckTime, 4.9, 0.02);
  r.ok("no hint at 4.9 s", !d.showHint);
  stuckRun(d, 0.1 + 2 * DT, side);
  r.ok("hint at 5 s", d.showHint);
  stuckRun(d, 0.3, up);
  r.ok("upright for less than recoveredHold: hint stays", d.showHint);
  stuckRun(d, T.recoveredHold, up);
  r.ok("upright for recoveredHold: cleared", !d.showHint && d.stuckTime === 0);

  d = new StuckDetector(T);
  stuckRun(d, 3, side);
  stuckRun(d, 3, { ...side, x: 3 + T.moveM + 0.1 });
  r.ok("moving past moveM restarts the timer", d.stuckTime < 3.1);
  d = new StuckDetector(T);
  stuckRun(d, 4, (t) => ({ ...side, x: 3 + 1.2 * (t / 4) }));
  r.near("drifting less than moveM keeps counting", d.stuckTime, 4, 0.02);

  d = new StuckDetector(T);
  stuckRun(d, 3, side);
  stuckRun(d, 0.2, up);
  stuckRun(d, 2.1, side);
  r.ok("a 0.2 s bounce onto the wheels does not clear it", d.stuckTime > 5);
  d = new StuckDetector(T);
  stuckRun(d, 3, side);
  stuckRun(d, 0.5 + 2 * DT, up);
  r.eq("a 0.5 s spell on the wheels clears it", d.stuckTime, 0);
  d = new StuckDetector(T);
  stuckRun(d, 10, { ...up, wheelsGrounded: 2 });
  r.ok("upright with 2 wheels in the air is stuck too", d.showHint);
  d = new StuckDetector(T);
  stuckRun(d, 10, up);
  r.ok("an idle upright car is never stuck", !d.showHint && d.stuckTime === 0);

  // snapshot / restore: identical afterwards; absent state = fresh
  const script = (t: number) => ({ x: 3, z: 4, upY: t % 1 < 0.3 ? 1 : 0.2, wheelsGrounded: 3 });
  const a = new StuckDetector(T);
  stuckRun(a, 2.3, script);
  const b = new StuckDetector(T);
  b.restore(JSON.parse(JSON.stringify(a.snapshot())) as StuckState);
  r.eq("restore reproduces the snapshot", b.snapshot(), a.snapshot());
  for (let k = 0; k < 600; k++) {
    const t = 2.3 + k * DT;
    a.update(DT, script(t));
    b.update(DT, script(t));
  }
  r.eq("... and every later tick", b.snapshot(), a.snapshot());
  b.restore(undefined);
  r.eq("restore(undefined) is fresh", b.snapshot(), new StuckDetector(T).snapshot());
}

export function handlingSuite(): UnitSuite {
  return {
    name: "unit: powerslide model",
    run: (r) => {
      targetSlip(r);
      gripYaw(r);
      phases(r);
      loadSensitivity(r);
      rampGrace(r);
      stuckHint(r);
      crashLimits(r);
    },
  };
}
