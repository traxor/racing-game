// Unit suite: Obstructions and Corridor (v32 WP1 + WP2). Pure logic on synthetic roads: a single block (left / right /
// middle), two blocks with a gap each side (the result mirrors), a slalom, a shut road, the lateral-rate limit and the
// hysteresis of the chosen side.
import { Corridor, CorridorInput, CorridorResult, VERDICT_CLEAR, VERDICT_SHUT, offsetAt } from "../ai/Corridor";
import { Obstructions, OBS_CAP, carIsObstruction, hazardIsObstruction } from "../ai/Obstructions";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const HW = 7; // road half width (m)

function road(v: number, startLat = 0): CorridorInput {
  const inp = new CorridorInput();
  inp.n = 30;
  inp.ds = 4;
  inp.v = v;
  inp.startLat = startLat;
  for (let k = 0; k <= inp.n; k++) {
    inp.line[k] = 0;
    inp.hw[k] = HW;
    inp.wall[k] = Infinity;
    inp.bandLo[k] = -Infinity;
    inp.bandHi[k] = Infinity;
    inp.prev[k] = NaN;
  }
  return inp;
}

function solve(inp: CorridorInput, obs: Obstructions): CorridorResult {
  const out = new CorridorResult();
  new Corridor().solve(inp, obs, out);
  return out;
}

/** Lateral of the plan where it passes the obstruction at arc `s` (m). */
function atS(res: CorridorResult, s: number): number {
  return offsetAt(res, s); // the line is 0 here: offset = lateral
}

function obstructionChecks(r: UnitRecorder): void {
  r.ok("a car standing 0.7 s is an obstruction", carIsObstruction(0.8, false, 0, 0, 0.7, 3));
  r.ok("a moving or just stopped car is not", !carIsObstruction(0.2, false, 0, 0, 0.7, 3));
  r.ok("a slow wreck is an obstruction at once", carIsObstruction(0, true, 1, 0.5, 0.7, 3));
  r.ok("a wreck still sliding is not", !carIsObstruction(0, true, 8, 0, 0.7, 3));
  r.ok("a still barrier is one", hazardIsObstruction(true, 0.1, 0.1, 1));
  r.ok("a barrier being pushed is not", !hazardIsObstruction(true, 4, 0, 1));
  r.ok("a soft hazard is not", !hazardIsObstruction(false, 0, 0, 1));
  const o = new Obstructions();
  for (let i = 0; i < OBS_CAP + 5; i++) o.add(i, 10 + i, 0, 2, 1, false);
  r.eq("the list is capped", o.count, OBS_CAP);
  o.clear();
  o.add(0, 50, 0, 2.2, 0.95, false);
  o.add(1, 30, 1, 2.2, 0.95, true);
  r.eq("nearest picks the smaller gap", o.nearest(2.2), 1);
  r.near("gap is bumper to bumper", o.gap(1, 2.2), 30 - 2.2 - 2.2);
}

function single(r: UnitRecorder, d: number): CorridorResult {
  const inp = road(30, 0);
  const obs = new Obstructions();
  obs.add(0, 80, d, 2.2, 0.95, false);
  const res = solve(inp, obs);
  r.ok(`block at ${d}: a way round`, res.verdict !== VERDICT_SHUT);
  return res;
}

function singleChecks(r: UnitRecorder): void {
  const mid = single(r, 0);
  const left = single(r, -4);
  const right = single(r, 4);
  r.ok("a block in the middle is passed", Math.abs(atS(mid, 80)) > 2.5);
  r.ok("a block on the left is passed on the right", atS(left, 80) > -4 + 2);
  r.ok("a block on the right is passed on the left", atS(right, 80) < 4 - 2);
  r.ok("no clip: the plan keeps the clearance", mid.minClear > 0);
  const free = solve(road(30), new Obstructions());
  r.eq("nothing in the way is clear", free.verdict, VERDICT_CLEAR);
  r.ok("nothing in the way stays on the line", Math.abs(atS(free, 60)) < 0.3);
  r.ok("nothing in the way sets no speed cap", free.capV === Infinity);
  const beside = new Obstructions();
  beside.add(0, 60, 5.5, 2.2, 0.95, false);
  r.ok("a car beside the road leaves the line free", solve(road(30), beside).lineFree);
  r.ok("a car on the line does not", !mid.lineFree);
  // the middle block mirrors: start left of centre goes left, start right goes right
  const a = road(30, -0.5);
  const b = road(30, 0.5);
  const oa = new Obstructions();
  oa.add(0, 80, 0, 2.2, 0.95, false);
  const ra = solve(a, oa);
  const rb = solve(b, oa);
  r.ok("a start left of a centred block passes left", atS(ra, 80) < 0);
  r.ok("a start right of a centred block passes right", atS(rb, 80) > 0);
}

function gapChecks(r: UnitRecorder): void {
  // two blocks across the road with a gap 3.6 m wide on one side (a car 1.9 m wide fits with clearance)
  for (const side of [-1, 1]) {
    const inp = road(20, 0);
    const obs = new Obstructions();
    const gapC = side * 4.5;
    // blocks 4.05 m either side of the gap centre: the car (half width 0.95 + clearance + block half width 1.6 = 3.55) fits through 1 m of cells
    obs.add(0, 80, gapC - 4.05, 2.2, 1.6, false);
    obs.add(1, 80, gapC + 4.05, 2.2, 1.6, false);
    obs.add(2, 80, -gapC, 2.2, 3, false); // the far side is shut by a wider block, so the gap is the only way
    const res = solve(inp, obs);
    r.ok(`gap on side ${side}: found`, res.verdict !== VERDICT_SHUT);
    if (res.verdict !== VERDICT_SHUT) r.ok(`gap on side ${side}: the plan goes through it`, Math.abs(atS(res, 80) - gapC) < 2, atS(res, 80).toFixed(2), `${gapC} +- 2`);
  }
  // the symmetric pair: the same scene mirrored gives the mirrored plan (no side is favoured)
  const mk = (sgn: number): CorridorResult => {
    const inp = road(25, 0);
    const obs = new Obstructions();
    obs.add(0, 70, sgn * 2.5, 2.2, 1, false);
    return solve(inp, obs);
  };
  const p = mk(1);
  const m = mk(-1);
  let worst = 0;
  for (let k = 0; k <= p.n; k++) worst = Math.max(worst, Math.abs(p.u[k]! + m.u[k]!));
  r.ok("mirrored scenes give mirrored plans", worst < 0.3, worst.toFixed(2), "< 0.3");
  // exactly centred block and centred start: a tie, and the tie must not be the same side in both of two mirrored runs
  const mid = (sgn: number): number => {
    const inp = road(25, sgn * 0.02);
    const obs = new Obstructions();
    obs.add(0, 70, 0, 2.2, 1, false);
    return atS(solve(inp, obs), 70);
  };
  r.ok("a tie follows the side the bot is on (both ways)", mid(1) > 0 && mid(-1) < 0);
}

function slalomChecks(r: UnitRecorder): void {
  const inp = road(14, 0);
  const obs = new Obstructions();
  obs.add(0, 40, 2.5, 2.2, 1, false);
  obs.add(1, 80, -2.5, 2.2, 1, false);
  obs.add(2, 120, 2.5, 2.2, 1, false);
  inp.n = 40;
  for (let k = 0; k <= inp.n; k++) {
    inp.line[k] = 0;
    inp.hw[k] = HW;
    inp.wall[k] = Infinity;
    inp.bandLo[k] = -Infinity;
    inp.bandHi[k] = Infinity;
    inp.prev[k] = NaN;
  }
  const res = solve(inp, obs);
  r.ok("a slalom has a way", res.verdict !== VERDICT_SHUT);
  r.ok("slalom: left of the first block", atS(res, 40) < 2.5 - 1.9);
  r.ok("slalom: right of the second block", atS(res, 80) > -2.5 + 1.9);
  r.ok("slalom: left of the third block", atS(res, 120) < 2.5 - 1.9);
}

function shutChecks(r: UnitRecorder): void {
  const obs = new Obstructions();
  obs.add(0, 60, -3.5, 2.2, 3.6, false);
  obs.add(1, 60, 3.5, 2.2, 3.6, false); // a wall of two cars: nothing fits
  const res = solve(road(25), obs);
  r.eq("a road shut by two cars is shut", res.verdict, VERDICT_SHUT);
  r.eq("shut names the blocker", res.blocker >= 0, true);
  r.range("shut reports its gap", res.blockGap, 40, 60);
  // the same road with a squeezable gap is not shut and caps the speed
  const o2 = new Obstructions();
  o2.add(0, 60, -4.4, 2.2, 3.0, false);
  o2.add(1, 60, 4.4, 2.2, 3.0, false); // gap between: 8.8 - 6.0 = 2.8 m: 0.45 m a side for a 1.9 m car, a squeeze (0.35 m) but not clear (1 m)
  const r2 = solve(road(25), o2);
  r.ok("a 2.8 m gap is a squeeze, not shut", r2.verdict !== VERDICT_SHUT && r2.verdict !== VERDICT_CLEAR);
  r.ok("a squeeze caps the speed", r2.capV < 25);
}

function rateChecks(r: UnitRecorder): void {
  // the planned move can never be steeper than rate / speed: at speed a close block cannot be dodged, so the plan brakes
  const obs = new Obstructions();
  obs.add(0, 20, 0, 2.2, 1, false);
  const fast = solve(road(50), obs);
  const slow = solve(road(10), obs);
  r.ok("a fast approach needs a speed cap", fast.capV < 50 || fast.verdict === VERDICT_SHUT);
  r.ok("a slow approach needs none", slow.capV === Infinity);
  let worst = 0;
  for (let k = 1; k <= fast.n; k++) worst = Math.max(worst, Math.abs(fast.u[k]! - fast.u[k - 1]!) / fast.ds);
  r.ok("the planned path is never steeper than slopeMax", worst <= 0.2 + 1e-9, worst.toFixed(3), "<= 0.2");
  // planned lateral rate at the planned speed: the move at station k is within rate / planned speed (here: at most rate / minPlanMs)
  r.ok("the plan is continuous", worst < 0.2 + 1e-9);
}

function hysteresisChecks(r: UnitRecorder): void {
  // a block left of the centre with a nearly equal gap each side: with the previous plan on the right the plan stays right
  const obs = new Obstructions();
  obs.add(0, 70, 0, 2.2, 1, false);
  const base = road(25, 0.01);
  const first = solve(base, obs);
  const side = atS(first, 70) > 0 ? 1 : -1;
  // a new decision from a start that favours the other side, with the previous plan given
  const again = road(25, -side * 0.02);
  for (let k = 0; k <= again.n; k++) again.prev[k] = first.lat[k]!;
  const second = solve(again, obs);
  r.ok("the chosen side is kept with the previous plan", (atS(second, 70) > 0 ? 1 : -1) === side);
}

function wallChecks(r: UnitRecorder): void {
  // a parapet leaves only a narrow strip: no plan beyond it
  const inp = road(20, 0);
  for (let k = 0; k <= inp.n; k++) inp.wall[k] = 3;
  const obs = new Obstructions();
  obs.add(0, 60, 0, 2.2, 1, false);
  const res = solve(inp, obs);
  if (res.verdict !== VERDICT_SHUT) {
    let beyond = 0;
    for (let k = 0; k <= res.n; k++) beyond = Math.max(beyond, Math.abs(res.lat[k]!) - 3);
    r.ok("the plan stays inside the parapets", beyond <= 1e-9, beyond.toFixed(2), "<= 0");
  } else r.ok("a parapet strip with a centred block is shut", true);
}

export function corridorSuites(): UnitSuite[] {
  return [
    { name: "unit: ai obstructions", run: obstructionChecks },
    { name: "unit: ai corridor single block", run: singleChecks },
    { name: "unit: ai corridor gaps and symmetry", run: gapChecks },
    { name: "unit: ai corridor slalom", run: slalomChecks },
    { name: "unit: ai corridor shut and squeeze", run: shutChecks },
    { name: "unit: ai corridor lateral rate", run: rateChecks },
    { name: "unit: ai corridor hysteresis and walls", run: (r) => (hysteresisChecks(r), wallChecks(r)) },
  ];
}
