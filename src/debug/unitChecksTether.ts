// unit: checks for the tether maths (docs/PLAN-v23-tether-shadow.md, src/weapons/tether.ts): the spring (tension only,
// cap, damping sign), the break rules, the reel, the sag, the swing (centripetal pull of an anchor), the anchor search and
// the pooled system's bookkeeping (cap, release, events). The drive tests live in `tether:` (tetherScenarios.ts).
import { TUNING } from "../config/tuning";
import {
  breakCause,
  centripetalN,
  clutchRest,
  endSlipDeg,
  evalTether,
  newAnchorHit,
  newTether,
  newTetherEval,
  nearestSurfacePoint,
  pickAnchor,
  defaultAnchorSearch,
  reelRest,
  sagDepth,
  swingHolds,
} from "../weapons/tether";
import type { Tether } from "../weapons/tether";
import type { SolidObstacle } from "../track/TrackLayout";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const T = TUNING.weapons.tether;

function cable(over: Partial<Tether> = {}): Tether {
  const t = newTether();
  t.state = "live";
  t.rest = 10;
  t.minLen = 2;
  t.maxLen = 100;
  t.stiffness = 10000;
  t.damping = 1000;
  t.maxForceN = 20000;
  t.breakN = 40000;
  t.breakSlipDeg = 35;
  t.ttl = 5;
  return Object.assign(t, over);
}

/** Force of a cable along +x: end a at the origin moving at `va`, end b at x = `len` moving at `vb`. */
function pull(t: Tether, len: number, va = 0, vb = 0) {
  return evalTether(t, 0, 0, 0, va, 0, 0, len, 0, 0, vb, 0, 0, newTetherEval());
}

function spring(r: UnitRecorder): void {
  const t = cable();
  r.near("slack cable pulls nothing", pull(t, 9).force, 0);
  r.near("exactly at rest length pulls nothing", pull(t, 10).force, 0);
  r.near("stretched 1 m with no speed: k * 1", pull(t, 11).force, 10000);
  r.near("the direction a -> b is +x", pull(t, 11).dx, 1);
  // damping: ends moving apart add to the pull, ends closing subtract, never below zero
  r.near("moving apart at 2 m/s adds c * 2", pull(t, 11, 0, 2).force, 12000);
  r.near("closing at 5 m/s: the damper never pushes, only the spring pulls", pull(t, 10.2, 5, 0).force, 2000);
  r.near("closing never lowers the pull below the spring", pull(t, 11, 0.5, 0).force, 10000);
  r.near("damping on a slack cable pushes nothing", pull(t, 9, 0, 50).force, 0);
  // the cap and the raw value the break rule reads
  const hard = pull(t, 14);
  r.near("raw spring force 40 kN", hard.raw, 40000);
  r.near("the applied force is capped at maxForceN", hard.force, 20000);
  // geometry in 3D: the direction is the unit vector a -> b
  const e = newTetherEval();
  evalTether(t, 0, 0, 0, 0, 0, 0, 6, 8, 0, 0, 0, 0, e); // length 10 = rest: slack
  r.near("3-4-5 length", e.len, 10);
  evalTether(t, 0, 0, 0, 0, 0, 0, 0, 12, 0, 0, 0, 0, e);
  r.near("vertical cable pulls up on a: dy", e.dy, 1);
  r.near("vertical 12 m: 2 m stretch", e.force, 20000);
  // degenerate: coincident ends
  const z = evalTether(t, 1, 1, 1, 0, 0, 0, 1, 1, 1, 0, 0, 0, newTetherEval());
  r.near("coincident ends give no force", z.force, 0);
  // a perpendicular relative speed adds no damping (only the stretching speed counts)
  const side = evalTether(t, 0, 0, 0, 0, 0, 0, 11, 0, 0, 0, 7, 0, newTetherEval());
  r.near("a sideways speed does not damp", side.force, 10000);
}

function breaks(r: UnitRecorder): void {
  const dt = TUNING.sim.fixedDt;
  const t = cable({ age: 1 });
  r.eq("no cause when calm", breakCause(t, 5000, 0, 0, dt), null);
  r.eq("raw force over breakN breaks by tension", breakCause(t, 40001, 0, 0, dt), "tension");
  r.eq("a force at the cap alone does not break", breakCause(t, t.maxForceN, 0, 0, dt), null);
  // slip: needs the hold time, resets when it ends
  let cause: string | null = null;
  let ticks = 0;
  while (!cause && ticks < 60) {
    cause = breakCause(t, 0, 50, 0, dt);
    ticks++;
  }
  r.eq("slip over breakSlipDeg breaks by slip", cause, "slip");
  r.range("... after about slipHoldS", ticks * dt, T.slipHoldS - dt, T.slipHoldS + 2 * dt);
  const u = cable({ age: 1 });
  for (let i = 0; i < 3; i++) breakCause(u, 0, 50, 0, dt);
  breakCause(u, 0, 5, 0, dt);
  r.near("the slip timer resets when the car recovers", u.slipT, 0);
  const other = cable({ age: 1 });
  let c2: string | null = null;
  for (let i = 0; i < 30 && !c2; i++) c2 = breakCause(other, 0, 0, 40, dt);
  r.eq("either end can cut the line", c2, "slip");
  const young = cable({ age: 0.1 });
  let c3: string | null = null;
  for (let i = 0; i < 30 && !c3; i++) c3 = breakCause(young, 0, 60, 0, dt);
  r.eq("no slip break inside the grace period", c3, null);
  const off = cable({ age: 1, breakSlipDeg: 0 });
  let c4: string | null = null;
  for (let i = 0; i < 30 && !c4; i++) c4 = breakCause(off, 0, 90, 90, dt);
  r.eq("breakSlipDeg 0 turns the slip rule off", c4, null);
  const old = cable({ age: 5.01 });
  r.eq("the TTL ends it", breakCause(old, 0, 0, 0, dt), "ttl");
  const forever = cable({ age: 999, ttl: 0 });
  r.eq("TTL 0 = no timeout", breakCause(forever, 0, 0, 0, dt), null);
  // the slip of an end: forward, fast enough
  r.near("slip of a car going straight", endSlipDeg(0, 20, 0, 8), 0);
  r.range("0.7 rad is about 40 degrees", endSlipDeg(0.7, 20, 5, 8), 40, 40.2);
  r.near("sign does not matter", endSlipDeg(-0.7, 20, 5, 8), endSlipDeg(0.7, 20, 5, 8));
  r.near("below the speed floor: not drifting", endSlipDeg(0.9, 3, 1, 8), 0);
  r.near("reversing: not drifting", endSlipDeg(3, -20, 0, 8), 0);
}

function reel(r: UnitRecorder): void {
  const dt = TUNING.sim.fixedDt;
  const t = cable({ rest: 20, reelSpeed: 6, minLen: 3, stiffness: 30000, maxForceN: 9000, breakN: 40000 });
  r.near("a slack reel shortens by speed * dt", reelRest(t, 20, dt), 20 - 6 * dt);
  r.near("no reel: unchanged", reelRest(cable({ rest: 20, reelSpeed: 0 }), 20, dt), 20);
  // a reel that the cars cannot follow stops at the cap's stretch: 0.9 * 9000 / 30000 = 0.27 m
  t.rest = 31;
  for (let i = 0; i < 600; i++) t.rest = reelRest(t, 30.4, dt);
  r.near("the rest length never goes below len - the capped stretch", t.rest, 30.4 - 0.27, 1e-9);
  r.ok("so the pull at the floor is below the cap", pull(t, 30.4).force < t.maxForceN);
  // it stops at minLen
  const a = cable({ rest: 5, reelSpeed: 100, minLen: 3, stiffness: 30000, maxForceN: 9000 });
  for (let i = 0; i < 60; i++) a.rest = reelRest(a, 3, dt);
  r.near("the reel stops at minLen", a.rest, 3);
  // never lengthens
  const b = cable({ rest: 10, reelSpeed: 6, minLen: 3, stiffness: 30000, maxForceN: 9000 });
  r.ok("the reel never lengthens the cable", reelRest(b, 4, dt) <= 10);
}

function sag(r: UnitRecorder): void {
  r.near("a taut cable does not sag", sagDepth(10, 10, 2.5), 0);
  r.near("a stretched one neither", sagDepth(12, 10, 2.5), 0);
  r.range("1 m of slack on a 10 m span sags a little", sagDepth(10, 11, 2.5), 1.4, 2);
  r.near("the sag is capped", sagDepth(30, 60, 2.5), 2.5);
}

/** Integrates a point mass round a world anchor (a pure model of the swing, no tyres) and returns the radius range. */
function orbit(mass: number, speed: number, rest: number, cap: number, seconds: number): { min: number; max: number } {
  const t = cable({ rest, stiffness: T.stiffnessNpm, damping: T.dampingNs, maxForceN: cap, breakN: 1e9 });
  const dt = TUNING.sim.fixedDt;
  const e = newTetherEval();
  let x = rest;
  let z = 0; // the anchor is the origin
  let vx = 0;
  let vz = speed;
  let min = Infinity;
  let max = 0;
  for (let i = 0; i < Math.round(seconds / dt); i++) {
    // end a = the car, end b = the anchor (the pull on a points toward the anchor)
    evalTether(t, x, 0, z, vx, 0, vz, 0, 0, 0, 0, 0, 0, e);
    vx += ((e.dx * e.force) / mass) * dt;
    vz += ((e.dz * e.force) / mass) * dt;
    x += vx * dt;
    z += vz * dt;
    const rr = Math.hypot(x, z);
    if (i > 30) {
      min = Math.min(min, rr);
      max = Math.max(max, rr);
    }
  }
  return { min, max };
}

function swing(r: UnitRecorder): void {
  const m = 1200;
  const v = 70 / 3.6;
  r.near("m v^2 / r", centripetalN(m, v, 20), (m * v * v) / 20);
  r.ok("70 km/h at 20 m: the cable cap holds the circle", swingHolds(m, v, 20, T.maxForceN));
  r.ok("70 km/h at 8 m: it does not", !swingHolds(m, v, 8, T.maxForceN));
  r.ok("with tyres helping (14 kN) 12 m holds", swingHolds(m, v, 12, T.maxForceN, 14000));
  const ok = orbit(m, v, 20, T.maxForceN, 6);
  const need = centripetalN(m, v, 20);
  r.range(
    "a point mass at 70 km/h stays on the rope circle (within twice the stretch pull / k)",
    ok.max,
    20,
    20 + (2 * need) / T.stiffnessNpm + 0.5,
  );
  r.ok("... and never slackens inside it", ok.min > 19.5, String(ok.min), "> 19.5");
  const tight = orbit(m, v, 8, T.maxForceN, 3);
  r.ok("a circle the cap cannot hold flies out", tight.max > 12, String(tight.max), "> 12");
}

const obstacle = (o: Partial<SolidObstacle>): SolidObstacle => ({
  kind: "conifer",
  x: 0,
  y: 0,
  z: 0,
  radius: 0.4,
  height: 8,
  ...o,
});

function anchors(r: UnitRecorder): void {
  const p = { x: 0, z: 0 };
  nearestSurfacePoint(obstacle({ x: 10, z: 0, radius: 1 }), 0, 0, p);
  r.near("trunk: surface point toward the car x", p.x, 9);
  r.near("trunk: surface point z", p.z, 0);
  // a box 2 wide (across) x 6 long (along) heading 0: the near face of a car at z = -10 is at z = -3 + centre
  nearestSurfacePoint(obstacle({ x: 0, z: 20, radius: 1, halfAlong: 3, heading: 0, kind: "building" }), 0.5, 0, p);
  r.near("box: nearest face z", p.z, 17);
  r.near("box: x kept", p.x, 0.5);
  // the same box turned 90 degrees (long axis along +x)
  nearestSurfacePoint(
    obstacle({ x: 0, z: 20, radius: 1, halfAlong: 3, heading: Math.PI / 2, kind: "building" }),
    0,
    0,
    p,
  );
  r.near("rotated box: nearest face z", p.z, 19);
  // log: capsule along z
  nearestSurfacePoint(obstacle({ x: 5, z: 0, radius: 0.3, length: 6, heading: 0, kind: "deadTree" }), 0, 2, p);
  r.near("log: closest point x", p.x, 4.7);
  r.near("log: closest point z", p.z, 2);

  const s = defaultAnchorSearch();
  const out = newAnchorHit();
  const none: number[] = [];
  const list = [
    obstacle({ x: 12, z: 6 }), // front right, 13 m
    obstacle({ x: -8, z: 4 }), // front left, 9 m
    obstacle({ x: 0, z: -10 }), // behind
    obstacle({ x: 60, z: 0 }), // out of range
    obstacle({ x: 1, z: 1 }), // too close
  ];
  r.ok("finds one", pickAnchor(list, 0, 0, 0, 0, 1, s, none, 0, out));
  r.eq("the nearer one in the cone: the front left post", out.index, 1);
  r.range("anchor height: min(height * 0.6, 1.4)", out.y, 1.39, 1.41);
  r.ok("never behind: the post at z = -10 is outside the cone", out.index !== 2);
  r.ok("skip list excludes the first pick", pickAnchor(list, 0, 0, 0, 0, 1, s, [1], 1, out) && out.index === 0);
  r.ok("nothing in range and cone", !pickAnchor([list[2]!, list[3]!, list[4]!], 0, 0, 0, 0, 1, s, none, 0, out));
  r.ok(
    "another road level (5 m up) is not hooked",
    !pickAnchor([obstacle({ x: 8, z: 5, y: 9 })], 0, 0, 0, 0, 1, s, none, 0, out),
  );
  // a post a little further ahead beats a nearer one at the edge of the cone
  const prefer = [obstacle({ x: 12, z: 0.5 }), obstacle({ x: 0, z: 14 })];
  r.ok(
    "ahead beats beside, at similar distance",
    pickAnchor(prefer, 0, 0, 0, 0, 1, s, none, 0, out) && out.index === 1,
  );
}

function clutch(r: UnitRecorder): void {
  const t = cable({ slipN: 6000, maxLen: 20, maxForceN: 9000, breakN: 40000, damping: 0 });
  r.near("no clutch (slipN 0): the rest never moves", clutchRest(cable(), 14, 0), 10);
  r.near("below slipN: the rest is kept", clutchRest(t, 10.4, 0), 10);
  // stretched 3 m (30 kN raw): the rest pays out so the pull is exactly slipN (0.6 m of stretch)
  const rest = clutchRest(t, 13, 0);
  r.near("over slipN: the rest grows to len - slipN / k", rest, 12.4);
  t.rest = rest;
  r.near("the pull afterwards is slipN", pull(t, 13).raw, 6000);
  r.ok(
    "the pull never exceeds slipN, whatever the stretch",
    [11, 15, 19, 30].every((len) => {
      const c = cable({ slipN: 6000, maxLen: 100, damping: 0 });
      c.rest = clutchRest(c, len, 0);
      return pull(c, len).raw <= 6000 + 1e-6;
    }),
  );
  // damping counts: a stretching speed takes part of the budget
  const d = cable({ slipN: 6000, maxLen: 100, damping: 1000 });
  d.rest = clutchRest(d, 15, 3);
  r.near("with damping the pull still lands on slipN", pull(d, 15, 0, 3).raw, 6000);
  r.ok("the rest only grows: a slack-ish cable keeps its rest", clutchRest(d, 9, 3) === d.rest);
  // the rope ends at maxLen: the rest stops there and the pull rises past slipN (the system then releases the line)
  const e = cable({ slipN: 6000, maxLen: 12 });
  e.rest = clutchRest(e, 20, 0);
  r.near("the rest is clamped to maxLen", e.rest, 12);
  r.ok("past maxLen the pull is above slipN again", pull(e, 20).raw > 6000);
  // a sequence of ticks: the target pulls away at 4 m/s; the rest follows and the force stays at slipN
  const f = cable({ slipN: 6000, maxLen: 100, damping: 0, rest: 5 });
  let len = 5;
  let worst = 0;
  for (let i = 0; i < 120; i++) {
    len += 4 / 60;
    f.rest = clutchRest(f, len, 4);
    worst = Math.max(worst, pull(f, len, 0, 4).raw);
  }
  r.ok("2 s of pulling away: the force never passes slipN", worst <= 6000 + 1e-6, worst.toFixed(0), "<= 6000");
  r.ok("and the rest grew with the rope paid out", f.rest > 10, f.rest.toFixed(2), "> 10");
  r.ok(
    "harpoon slipN sits under its cap, chain under its cap",
    TUNING.weapons.grapple.harpoon.slipN < TUNING.weapons.grapple.harpoon.maxForceN &&
      TUNING.weapons.chainshot.pair.slipN < TUNING.weapons.chainshot.pair.maxForceN,
  );
  r.ok(
    "slipN is 65-85% of the cap",
    [TUNING.weapons.grapple.harpoon, TUNING.weapons.chainshot.pair].every(
      (o) => o.slipN / o.maxForceN > 0.65 && o.slipN / o.maxForceN < 0.85,
    ),
  );
}

function tuning(r: UnitRecorder): void {
  r.ok("breakN above the cap, so a capped pull alone does not break the line", T.breakN > T.maxForceN);
  r.ok("the cap is under 2.5 g on a Striker", T.maxForceN / TUNING.car.mass < 2.5 * 9.81);
  r.ok("the pool is bigger than a few tethers", T.cap >= 8);
  r.ok("a cable has segments to bend", T.segments >= 4);
}

export function tetherSuites(): UnitSuite[] {
  return [
    { name: "unit: tether spring (tension only, cap, damping sign)", run: spring },
    { name: "unit: tether break rules (tension, slip, ttl)", run: breaks },
    { name: "unit: tether reel", run: reel },
    { name: "unit: tether slipping clutch (pays out above slipN)", run: clutch },
    { name: "unit: tether sag", run: sag },
    { name: "unit: tether swing (centripetal pull of an anchor)", run: swing },
    { name: "unit: tether anchor search", run: anchors },
    { name: "unit: tether tuning sanity", run: tuning },
  ];
}
