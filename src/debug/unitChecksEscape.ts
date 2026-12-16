// Unit suite: the planned unstuck (v32 WP3, ai/Escape.ts and the escape legs of RecoveryMachine). Pure logic on synthetic
// worlds: a wall ahead with room behind, a pocket with no room, a blocker memory, the breadcrumb trail, the car-behind
// gap, standing cars, and the machine's reverse -> forward legs.
import { EscapePlanner, rearGap } from "../ai/Escape";
import type { EscapeCar } from "../ai/Escape";
import { HazardGrid } from "../ai/Hazards";
import { floodSpeedCap } from "../ai/floodCap";
import type { RacingLine } from "../ai/RacingLine";
import { RecoveryMachine, newSense } from "../ai/Recovery";
import type { RecoverySense } from "../ai/Recovery";
import { TUNING } from "../config/tuning";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const DT = TUNING.sim.fixedDt;
const C = TUNING.ai.recovery;
const CAR: EscapeCar = { halfL: 2.1, halfW: 0.95, wheelBase: 2.6, maxSteer: 0.5 };

/** A closed boundary square 60 m wide: the drivable area is inside, the walls are at +-30 m. */
function room(): HazardGrid {
  const c = [
    { x: -30, z: -30 },
    { x: 30, z: -30 },
    { x: 30, z: 30 },
    { x: -30, z: 30 },
  ];
  return new HazardGrid([], [c]);
}

/** A long corridor (4 m wide, walls at x = -2 and x = +2, 80 m long) with the car across it: nothing can turn. */
function slot(): HazardGrid {
  return new HazardGrid(
    [],
    [
      [
        { x: -2, z: -40 },
        { x: 2, z: -40 },
        { x: 2, z: 40 },
        { x: -2, z: 40 },
      ],
    ],
  );
}

function plannerChecks(r: UnitRecorder): void {
  const grid = room();
  const p = new EscapePlanner();
  // the car faces the +z wall with its nose 1 m off it; the aim is along -x (to the side)
  const z = 30 - 1 - CAR.halfL;
  p.plan(grid, CAR, 0, z, 0, -20, z - 10, 0, 8, Infinity, 2, C.escapeMarginM);
  r.ok("a wall 1 m ahead with room behind: a way out is found", p.found);
  r.ok("... that needs some reverse", p.revM > 0 && p.revM <= 8, p.revM.toFixed(1));
  r.ok("... and the reverse stays inside the room", p.revM < 8);

  // the same car facing the wall with the aim straight back: nothing to reverse for? it turns round, so it needs room
  p.plan(grid, CAR, 0, 0, 0, 0, 20, 0, 8, Infinity, 2, C.escapeMarginM);
  r.ok("open ground ahead of the aim: no reverse needed", p.found && p.revM === 0, String(p.revM));

  // a later attempt reverses at least the minimum it was given
  p.plan(grid, CAR, 0, z, 0, -20, z - 10, 3, 14, Infinity, 2, C.escapeMarginM);
  r.ok("a minimum reverse is honoured", p.found && p.revM >= 3 - 1e-9, p.revM.toFixed(1));

  // the room behind is a car: the reverse never goes further than it
  p.plan(grid, CAR, 0, z, 0, -20, z - 10, 0, 8, 0.5, 2, C.escapeMarginM);
  r.ok("a car 0.5 m behind: the plan reverses no more than that", !p.found || p.revM <= 0.5 + 1e-9, String(p.revM));

  // a slot: the walls are 4 m apart, the car 1.9 m wide across it with no room: no turn is possible
  const sl = slot();
  p.plan(sl, CAR, 0, 0, Math.PI / 2, 0, 20, 0, 8, Infinity, 2, C.escapeMarginM);
  r.ok("a car across a 4 m slot: no way out found", !p.found);
  r.ok("... and it knows how little room there is", p.bestClearM < 1, p.bestClearM.toFixed(1));
  // along the slot there is a way out
  p.plan(sl, CAR, 0, 0, 0, 0, 30, 0, 8, Infinity, 2, C.escapeMarginM);
  r.ok("a car along the slot with the aim ahead: forward at once", p.found && p.revM === 0);
}

function memoryChecks(r: UnitRecorder): void {
  const grid = room();
  const p = new EscapePlanner();
  p.remember(0, 10, 2, 20);
  r.near("a remembered spot: clearance is distance minus radius", p.memoryClearance(0, 5), 3, 1e-9);
  r.near("... negative inside it", p.memoryClearance(0, 10.5), -1.5, 1e-9);
  // the car drives at the spot: the arc through it is not clear, so the plan reverses to go round or back out
  p.plan(grid, CAR, 0, 0, 0, 0, 25, 0, 8, Infinity, 2, C.escapeMarginM);
  r.ok("a remembered spot in the way: the plan reverses first", !p.found || p.revM > 0, String(p.revM));
  p.expire(19);
  r.eq("not yet expired", p.remembered, 1);
  p.expire(20);
  r.eq("expired", p.remembered, 0);
  p.plan(grid, CAR, 0, 0, 0, 0, 25, 0, 8, Infinity, 2, C.escapeMarginM);
  r.ok("with the memory gone the way ahead is clear", p.found && p.revM === 0);
  for (let i = 0; i < 10; i++) p.remember(i * 5, 0, 1, 100 + i);
  r.ok("the list is bounded (the oldest go)", p.remembered <= 6, String(p.remembered));
}

function standingCarChecks(r: UnitRecorder): void {
  const grid = room();
  const p = new EscapePlanner();
  // a car parked across the way, 1 m ahead of the nose (its side to the bot): three discs along its body
  const cz = CAR.halfL + 1 + 0.95;
  p.addCar(0, cz, Math.PI / 2, 2.1, 0.95);
  r.eq("one standing car", p.cars, 1);
  r.near("clearance to its side is the gap", p.memoryClearance(0, CAR.halfL), 1, 1e-9);
  r.near("... and it is as long as the car (its end disc)", p.memoryClearance(2.1 + 1, cz), 1, 1e-9);
  p.plan(grid, CAR, 0, 0, 0, 0, 25, 0, 8, Infinity, 2, C.escapeMarginM);
  r.ok("a standing car across the way: the plan reverses first to get round it", p.found && p.revM > 0, `${p.found} ${p.revM.toFixed(1)}`);
  p.clearCars();
  r.eq("cleared", p.cars, 0);
  p.plan(grid, CAR, 0, 0, 0, 0, 25, 0, 8, Infinity, 2, C.escapeMarginM);
  r.ok("without it the way ahead is clear", p.found && p.revM === 0);
  for (let i = 0; i < 20; i++) p.addCar(i * 6, 0, 0, 2.1, 0.95);
  r.ok("the list is bounded (later cars are left out)", p.cars <= 8, String(p.cars));
}

function trailChecks(r: UnitRecorder): void {
  const p = new EscapePlanner();
  const out = { x: 0, z: 0 };
  p.drop(0, 0, 2.5);
  p.drop(1, 0, 2.5);
  r.eq("a point closer than the spacing is not kept", p.trailLength, 1);
  p.drop(3, 0, 2.5);
  p.drop(6, 0, 2.5);
  r.eq("points further apart are kept", p.trailLength, 3);
  r.ok("the newest first", p.trailAt(0, out) && out.x === 6);
  r.ok("a target at least 5 m back", p.trailTarget(6, 0, 5, out) && out.x === 0, String(out.x));
  r.ok("no target when the trail is short", !p.trailTarget(6, 0, 20, out));
  for (let i = 0; i < 200; i++) p.drop(10 + i * 3, 0, 2.5);
  r.ok("the ring holds at most 80 points", p.trailLength === 80, String(p.trailLength));
  r.ok("... the newest is the last dropped", p.trailAt(0, out) && out.x === 10 + 199 * 3);
  p.clearTrail();
  r.eq("cleared", p.trailLength, 0);
}

function rearChecks(r: UnitRecorder): void {
  const xs = [0, 0, 0, 5];
  const zs = [0, -6, 10, -4];
  const hl = [2.1, 2.1, 2.1, 2.1];
  const hw = [0.95, 0.95, 0.95, 0.95];
  // car 0 faces +z; car 1 is 6 m behind in its lane, car 2 ahead, car 3 behind but 5 m to the side
  r.near("the gap to the car behind is bumper to bumper", rearGap(4, xs, zs, hl, hw, 0, 0, 0, 0, 2.1, 0.95, 30), 6 - 4.2, 1e-9);
  r.eq("a car ahead, or beside the lane, does not count", rearGap(4, xs, zs, hl, hw, 1, 0, -6, 0, 2.1, 0.95, 30), Infinity);
  r.eq("nothing behind within the look: infinity", rearGap(4, xs, zs, hl, hw, 0, 0, 0, 0, 2.1, 0.95, 1), Infinity);
}

function machineChecks(r: UnitRecorder): void {
  const base = (): RecoverySense => ({ ...newSense(), speedKmh: 0.5, fwd: 0, throttleCmd: 0.9, lineErr: 0.5, escapePlanned: true });
  let m = new RecoveryMachine();
  const step = (s: RecoverySense, seconds: number): string => {
    let st = m.state as string;
    for (let i = 0; i < Math.round(seconds / DT); i++) st = m.update(s, DT);
    return st;
  };
  r.eq("not pressed: still racing at 1.1 s", step(base(), 1.1), "racing");
  r.eq("... stuck at 1.2 s", step(base(), 0.2), "unstuck");
  r.eq("the unstuck starts with a reverse leg", m.phase, "rev");
  r.eq("the reverse leg runs on (no fixed time) at 3 s", step(base(), 2.5), "unstuck");
  r.eq("... until the escape says a way out is clear", step({ ...base(), escapeRevDone: true }, 0.05), "unstuck");
  r.eq("then the forward leg", m.phase, "fwd");
  r.eq("the forward leg ends when the way out is driven", step({ ...base(), speedKmh: 8, escapeFwdDone: true }, 0.05), "racing");
  // a reverse that never finishes ends at its time cap
  m = new RecoveryMachine();
  step(base(), 1.3);
  r.eq("in a reverse leg", [m.state, m.phase], ["unstuck", "rev"]);
  step(base(), C.escapeRevMaxS + 0.1);
  r.eq("the reverse leg is capped", m.phase, "fwd");
  step(base(), C.escapeFwdMaxS + 0.1);
  r.eq("the forward leg is capped", m.state === "racing" || m.state === "rejoin", true);
  // giving up presses the reset button at once
  m = new RecoveryMachine();
  m.giveUp();
  r.ok("giveUp presses reset", m.pressReset && m.resets === 1);
  // the legacy fixed reverse is intact without the planner
  m = new RecoveryMachine();
  const legacy = { ...base(), escapePlanned: false };
  step(legacy, 1.3);
  r.eq("without the planner the reverse is the fixed time", step(legacy, 0.9), "unstuck");
  r.eq("... and ends after reverseSeconds", step({ ...legacy, speedKmh: 10 }, 0.5), "racing");
}

/** v32 WP-C: the live puddle cap of a flood a phase adds (ai/floodCap.ts) on a straight line of 100 points 5 m apart. */
function floodChecks(r: UnitRecorder): void {
  const n = 100;
  const puddle = new Uint8Array(n);
  const line = { n, length: 500, puddle } as unknown as RacingLine;
  const capMs = 28;
  const dry = (): string => "asphalt";
  r.ok("no puddle ahead: no cap", floodSpeedCap(line, 0, 500, capMs, dry) === Infinity);
  const wet = (d: number): string => (d >= 260 && d < 320 ? "puddle" : "asphalt");
  const far = floodSpeedCap(line, 0, 500, capMs, wet);
  r.ok("a puddle beyond the horizon: no cap", far === Infinity, String(far));
  const mid = floodSpeedCap(line, 32, 500, capMs, wet); // 100 m short of it
  r.ok("a puddle 100 m ahead: a cap above the puddle speed, below the open road", mid > capMs && mid < 60, mid.toFixed(1));
  const near = floodSpeedCap(line, 44, 500, capMs, wet); // 40 m short
  r.ok("nearer the puddle the cap is lower", near < mid, `${near.toFixed(1)} < ${mid.toFixed(1)}`);
  const inside = floodSpeedCap(line, 54, 500, capMs, wet); // in the water
  r.ok("in the puddle the cap is the puddle speed", Math.abs(inside - capMs) < 1e-9, inside.toFixed(2));
  const known = new Uint8Array(n);
  for (let i = 52; i < 64; i++) known[i] = 1;
  const withMask = { n, length: 500, puddle: known } as unknown as RacingLine;
  r.ok("a puddle the line's own mask has is left to the profile", floodSpeedCap(withMask, 32, 500, capMs, wet) === Infinity);
}

export function escapeSuites(): UnitSuite[] {
  return [
    { name: "unit: escape planner", run: plannerChecks },
    { name: "unit: escape memory", run: memoryChecks },
    { name: "unit: escape standing cars", run: standingCarChecks },
    { name: "unit: escape breadcrumbs", run: trailChecks },
    { name: "unit: escape car behind", run: rearChecks },
    { name: "unit: escape state machine", run: machineChecks },
    { name: "unit: flood speed cap", run: floodChecks },
  ];
}
