// Unit suites for the v31 world features of WP2 + WP6 (docs/PLAN-v31-maps.md sections 2 and 6): the mandatory jumps' design
// maths (track/jumps.ts: design speed, landing zone, fall zone, assist, drop slide, guarded zones) and the force zones
// (race/ForceZones.ts: duty cycle, falloff, direction, per-class push). Pure maths on a synthetic straight road and on the
// dev map `jump-test`'s spline; the drive tests are `jump:` and `forces:` (src/debug/jumpScenarios.ts).
import { TUNING } from "../config/tuning";
import { DMG_KINDS, dmgKindCode, dmgKindFromCode } from "../net/protocol";
import { JUMP_TEST } from "../maps/jumpTest";
import type { MapDefinition, RampSpec } from "../maps/types";
import { ForceZones, accelAt, buildForceZones, dutyLevel, spatialProfile } from "../race/ForceZones";
import { Jumps } from "../race/Jumps";
import { generateCheckpoints } from "../track/Checkpoints";
import {
  assistAccelAt,
  inFallZone,
  inJumpZone,
  jumpDesignSpeeds,
  jumpFlightDistance,
  jumpGaps,
  jumpTerrainRanges,
  jumpZones,
  onRunUp,
  planJumps,
  slideDropOut,
  slowestTopSpeed,
  speedForFlight,
} from "../track/jumps";
import { TrackSpline } from "../track/TrackSpline";
import { allPickupPlacements } from "../track/placements";
import { CAR_CLASSES, resolveCarSpec } from "../vehicle/CarClass";
import { CarHealth } from "../vehicle/Damage";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

/** A straight road along +z (right = +x, up = +y), half width 8, flat. */
const straight = {
  frame: (s: number) => ({
    x: 0,
    y: 0,
    z: s,
    tx: 0,
    ty: 0,
    tz: 1,
    rx: 1,
    ry: 0,
    rz: 0,
    ux: 0,
    uy: 1,
    uz: 0,
    hw: 8,
  }),
};

const KICKER: RampSpec = { distance: 500, lateral: 0, width: 16, length: 10, height: 1.6, kind: "kicker" };
const MAP = { ramps: [KICKER], jumps: [{ id: "chasm", kicker: 0, gap: 26 }] } as Pick<MapDefinition, "ramps" | "jumps">;

function jumpMaths(r: UnitRecorder): void {
  const J = TUNING.world.jump;
  // ballistics: the speed that flies a distance, and back
  const v = speedForFlight(KICKER, 30);
  r.near("jumpFlightDistance(speedForFlight(30)) = 30", jumpFlightDistance(KICKER, v), 30, 0.01);
  r.ok("a faster lip speed flies further", jumpFlightDistance(KICKER, v + 1) > jumpFlightDistance(KICKER, v));

  const plans = planJumps(MAP, straight);
  const p = plans[0]!;
  r.eq("one plan", plans.length, 1);
  const des = jumpDesignSpeeds(KICKER, 26);
  r.near("vReq flies gap + landing buffer", jumpFlightDistance(KICKER, p.vReq), 26 + J.landingBufferM, 0.02);
  r.near("vDesign = vReq x (1 + margin)", p.vDesign, des.vReq * (1 + J.speedMargin), 1e-9);
  r.ok("0.9 x vDesign still clears the gap", jumpFlightDistance(KICKER, p.vDesign * J.landingMinFactor) >= 26);
  r.ok(
    "the landing zone reaches the flight of 1.4 x vDesign",
    p.landingTo - p.lip >= jumpFlightDistance(KICKER, p.vDesign * J.landingMaxFactor),
  );
  r.ok(
    "the slowest drivable car (Bulwark, engine 50%) can reach vDesign",
    slowestTopSpeed() >= p.vDesign,
    `${(slowestTopSpeed() * 3.6).toFixed(0)} km/h vs ${(p.vDesign * 3.6).toFixed(0)}`,
    "top speed >= vDesign",
  );
  r.range("run-up at least the minimum", p.runUp, J.minRunUpM, 1e6);
  r.near("run-up starts runUp before the lip", p.runUpFrom, p.lip - p.runUp, 1e-9);
  r.ok("the guarded zone covers run-up to landing", p.zone[0] < p.runUpFrom && p.zone[1] === p.landingTo);

  // fall zone: below the deck over the gap only
  const lip = p.lip;
  r.ok("fall: 3 m under the gap's middle", inFallZone(p, 0, -3, lip + 13));
  r.ok("fall: on the deck over the gap (a flying car)", !inFallZone(p, 0, 1, lip + 13));
  r.ok("fall: 3 m under the road before the lip (a tunnel, a lower road)", !inFallZone(p, 0, -3, lip - 20));
  r.ok("fall: past the far edge", !inFallZone(p, 0, -3, lip + 30));
  r.ok("fall: far to the side of the road", !inFallZone(p, 8 + J.fallPadM + 5, -3, lip + 13));
  r.ok("fall: just under the deck line is not yet a fall", !inFallZone(p, 0, -J.fallTopM + 0.1, lip + 13));
  // run-up and assist
  r.ok("run-up: 100 m before the lip on the road", onRunUp(p, 0, 0, lip - 100));
  r.ok("run-up: before the assist starts", !onRunUp(p, 0, 0, lip - J.assistFromM - 20));
  r.ok("run-up: past the lip", !onRunUp(p, 0, 0, lip + 2));
  r.ok("run-up: off the road", !onRunUp(p, 30, 0, lip - 50));
  r.ok("run-up: on the road level only (a deck 6 m above)", !onRunUp(p, 0, 6, lip - 50));
  r.eq("assist: none at vDesign", assistAccelAt(p, p.vDesign), 0);
  r.eq("assist: none above vDesign", assistAccelAt(p, p.vDesign + 5), 0);
  r.eq("assist: none when reversing", assistAccelAt(p, -3), 0);
  r.near("assist: capped at assistAccel", assistAccelAt(p, 0), J.assistAccel, 1e-9);
  r.near("assist: proportional near vDesign", assistAccelAt(p, p.vDesign - 1), J.assistGain, 1e-9);
  // drop slide
  const out = { x: 0, z: 0 };
  const shifted = slideDropOut(p, 1, 0, lip - 100, out);
  r.ok(
    "drop on the run-up slides past the landing",
    shifted > 0 && out.z >= p.landingTo,
    `z ${out.z.toFixed(1)}`,
    `>= ${p.landingTo}`,
  );
  r.eq("drop beyond the zone is untouched", slideDropOut(p, 1, 0, p.landingTo + 40, out), 0);
  r.eq("drop well before the zone is untouched", slideDropOut(p, 1, 0, lip - 600, out), 0);
  // zones
  r.ok("inJumpZone: the run-up", inJumpZone(plans, lip - 100, 5000));
  r.ok("inJumpZone: far away", !inJumpZone(plans, lip - 800, 5000));
  r.ok("inJumpZone: wraps a lap", inJumpZone(plans, lip - 100 + 5000, 5000));
  r.eq("jumpZones", jumpZones(plans), [[p.zone[0], p.zone[1]]]);
  const g = jumpGaps(plans)[0]!;
  r.ok("jumpGaps: a full gap from the lip to the far edge", g.full && g.from === lip && g.to === p.far);
  r.eq("jumpTerrainRanges: the chasm and shoulders", jumpTerrainRanges(MAP).length, 1);
  // a conditional jump starts off and obeys setEnabled
  const cond = new Jumps(
    planJumps({ ramps: [KICKER], jumps: [{ id: "bridge", kicker: 0, gap: 26, conditional: true }] }, straight),
  );
  r.ok("conditional jump starts disabled", !cond.isEnabled("bridge"));
  r.ok("setEnabled returns true for a known id", cond.setEnabled("bridge", true));
  r.ok("conditional jump enabled", cond.isEnabled(0));
  r.ok("setEnabled returns false for an unknown id", !cond.setEnabled("nope", true));
  const plain = new Jumps(plans);
  r.ok("a plain jump starts enabled", plain.isEnabled("chasm"));
  r.eq(
    "fallAnchor one back-off ahead of the run-up start",
    plain.fallAnchor(0)!.dist,
    p.runUpFrom + TUNING.respawn.backM,
  );
  r.eq("fallAnchor of an unknown jump", plain.fallAnchor(3), null);
  r.eq(
    "state() lists the jump",
    plain.state().map((s) => s.id),
    ["chasm"],
  );
}

function jumpDamage(r: UnitRecorder): void {
  r.eq("DMG_KINDS stays append-only: fall is 6, world 7", DMG_KINDS.slice(6).join(","), "fall,world");
  r.eq("fall wire code", dmgKindCode("fall"), 6);
  r.eq("fall decodes", dmgKindFromCode(6), "fall");
  const hp = new CarHealth({ maxHealth: 100, armor: 1, partResist: 1 });
  hp.startProtect(2);
  hp.fall();
  const ev = hp.damageEvents;
  r.ok("fall wrecks even a protected car", hp.wrecked && hp.health === 0);
  r.ok(
    "fall is recorded once as a world 'fall' event with the whole health",
    ev.length === 1 && ev[0]!.kind === "fall" && ev[0]!.source === -1 && ev[0]!.lost === 100 && ev[0]!.wrecked,
    JSON.stringify(ev),
    "one fall event",
  );
  hp.fall();
  r.eq("a second fall does nothing", hp.damageEvents.length, 1);
}

function jumpMap(r: UnitRecorder): void {
  const J = TUNING.world.jump;
  const sp = new TrackSpline(JUMP_TEST.controlPoints, JUMP_TEST.halfWidth);
  const plans = planJumps(JUMP_TEST, sp);
  r.eq("jump-test has one jump", plans.length, 1);
  const p = plans[0]!;
  r.ok("jump-test: the lip is the kicker's distance", Math.abs(p.lip - JUMP_TEST.ramps![0]!.distance) < 1e-9);
  r.ok(
    "jump-test: the slowest car can reach vDesign",
    slowestTopSpeed() >= p.vDesign,
    `${(p.vDesign * 3.6).toFixed(0)} km/h`,
    `<= ${(slowestTopSpeed() * 3.6).toFixed(0)}`,
  );
  // straight from the run-up start to the end of the landing zone
  let maxK = 0;
  for (let d = p.zone[0]; d <= p.zone[1]; d += 2)
    maxK = Math.max(maxK, Math.abs(sp.curvature[sp.wrap(Math.round(d / sp.ds))]!));
  r.ok("jump-test: the road is straight over the guarded zone", maxK < 1e-4, maxK.toExponential(2), "< 1e-4");
  r.ok("jump-test: the zone does not wrap the lap", p.zone[0] > 0 && p.zone[1] < sp.length);
  // no gate in the zone
  const gates = generateCheckpoints(sp, JUMP_TEST);
  r.ok(
    "jump-test: no checkpoint gate in the run-up, chasm or landing",
    gates.every((gt) => gt.distance < p.zone[0] || gt.distance > p.zone[1]),
    gates.map((gt) => gt.distance.toFixed(0)).join(","),
    `outside ${p.zone[0].toFixed(0)}..${p.zone[1].toFixed(0)}`,
  );
  // no item box in the zone (the placements the map lists)
  const boxes = allPickupPlacements(JUMP_TEST, TUNING.pickup.rowSpacing);
  r.ok(
    "jump-test: no item box in the guarded zone",
    boxes.every((b) => b.distance < p.zone[0] || b.distance > p.zone[1]),
  );
  // every other map: any jump has a long enough run-up and a plan
  r.eq("run-up default", p.runUp, J.minRunUpM);
}

function forceMaths(r: UnitRecorder): void {
  const F = TUNING.world.force;
  const box = {
    id: "box",
    distance: 100,
    lateral: 0,
    y: 1,
    shape: "box" as const,
    size: [10, 10, 4] as [number, number, number],
    direction: [0, 1, 0] as [number, number, number],
    strength: 1000,
  };
  const zs = buildForceZones([box], straight);
  const z = zs[0]!;
  r.near("zone centre z", z.cz, 100);
  r.near("zone centre y (1 m above the road)", z.cy, 1);
  r.near("direction [0,1,0] = the road's right (+x)", z.dx, 1);
  r.near("direction y", z.dy, 0);
  const up = buildForceZones([{ ...box, direction: [0, 0, 5] }], straight)[0]!;
  r.near("upward direction is normalised", up.dy, 1);
  // spatial profile
  r.eq("profile: 1 at the centre", spatialProfile(z, 0, 1, 100), 1);
  r.eq("profile: 0 outside along the road", spatialProfile(z, 0, 1, 112), 0);
  r.eq("profile: 0 outside across", spatialProfile(z, 11, 1, 100), 0);
  r.eq("profile: 0 above", spatialProfile(z, 0, 6, 100), 0);
  r.eq("profile: 1 in the core (inside 1 - fade)", spatialProfile(z, 0, 1, 100 + 10 * (1 - F.fadeFraction) - 0.01), 1);
  const a = spatialProfile(z, 0, 1, 100 + 10 * (1 - F.fadeFraction / 2));
  const b = spatialProfile(z, 0, 1, 100 + 10 * 0.99);
  r.ok(
    "profile: fades monotonically toward the edge",
    a > b && a < 1 && b > 0,
    `${a.toFixed(3)} > ${b.toFixed(3)}`,
    "1 > a > b > 0",
  );
  // capsule across the road: radius 3, half length 6
  const cap = buildForceZones([{ ...box, shape: "capsule", size: [6, 3, 0], axis: "across" }], straight)[0]!;
  r.eq("capsule: 1 on the axis", spatialProfile(cap, 4, 1, 100), 1);
  r.eq("capsule: 0 beyond the end cap", spatialProfile(cap, 9.5, 1, 100), 0);
  r.ok("capsule: round end still inside", spatialProfile(cap, 7.5, 1, 100) > 0);
  r.eq("capsule: 0 outside the radius", spatialProfile(cap, 0, 1, 104), 0);
  // duty cycle
  r.eq("duty: always on without a duty cycle", dutyLevel(z, 5), 1);
  const duty = buildForceZones([{ ...box, duty: { period: 10, offset: 2, onFraction: 0.5 } }], straight)[0]!;
  r.eq("duty: off before its on part", dutyLevel(duty, 1), 0);
  r.eq("duty: full in the middle of the on part", dutyLevel(duty, 4.5), 1);
  r.eq("duty: off in the off part", dutyLevel(duty, 9), 0);
  r.eq("duty: periodic", dutyLevel(duty, 4.5 + 30), 1);
  r.ok("duty: a smooth edge", dutyLevel(duty, 2 + F.rampS / 2) > 0 && dutyLevel(duty, 2 + F.rampS / 2) < 1);
  const gust = buildForceZones([{ ...box, duty: { period: 10, onFraction: 0.5, gust: true } }], straight)[0]!;
  r.near("gust: peak mid-gust", dutyLevel(gust, 2.5), 1, 1e-9);
  r.eq("gust: zero at its start", dutyLevel(gust, 0), 0);
  r.eq("gust: zero in the off part", dutyLevel(gust, 7), 0);
  const ext = buildForceZones([{ ...box, external: true, duty: { period: 10, onFraction: 0 } }], straight);
  const fz = new ForceZones(ext);
  r.eq("external: starts at 1", fz.levelOf(0, 0), 1);
  r.ok("external: setLevel by id", fz.setLevel("box", 0.25));
  r.eq("external: level follows", fz.levelOf(0, 123), 0.25);
  r.ok("external: unknown id", !fz.setLevel("x", 1));
  fz.setLevel("box", 7);
  r.eq("external: clamped to 1", fz.levelOf(0, 0), 1);
  // pressure and accelerations
  const both = new ForceZones(
    buildForceZones([box, { ...box, id: "second", direction: [1, 0, 0], strength: 500 }], straight),
  );
  const out = { x: 0, y: 0, z: 0 };
  r.ok("pressure: pushes inside", both.pressureAt(0, 1, 100, 0, out));
  r.near("pressure: the zones add (across)", out.x, 1000, 1e-9);
  r.near("pressure: the zones add (along)", out.z, 500, 1e-9);
  r.ok("pressure: nothing outside", !both.pressureAt(50, 1, 100, 0, out) && out.x === 0 && out.z === 0);
  r.eq("intensityAt: full in the core", both.intensityAt(0, 1, 100, 0), 1);
  const acc: Record<string, number> = {};
  for (const c of CAR_CLASSES) {
    const s = resolveCarSpec(c);
    accelAt(both, 0, 1, 100, 0, s.frontalArea, s.mass, out);
    acc[c] = out.x;
  }
  r.ok(
    "frontal area on every class",
    CAR_CLASSES.every((c) => resolveCarSpec(c).frontalArea > 0),
  );
  r.ok(
    "the heaviest class (Bulwark) is pushed least, the lightest (Wasp) most",
    CAR_CLASSES.every((c) => acc.bulwark! <= acc[c]!) && CAR_CLASSES.every((c) => acc.wasp! >= acc[c]!),
    JSON.stringify(acc),
    "bulwark min, wasp max",
  );
  r.near(
    "striker: strength x area / mass",
    acc.striker!,
    (1000 * resolveCarSpec("striker").frontalArea) / resolveCarSpec("striker").mass,
    1e-9,
  );
}

export function worldSuites(): UnitSuite[] {
  return [
    { name: "unit: mandatory jumps (design speed, landing, fall zone, assist, drops)", run: jumpMaths },
    { name: "unit: mandatory jumps (fall damage kind)", run: jumpDamage },
    { name: "unit: mandatory jumps (jump-test map: straight, no gates or boxes in the zone)", run: jumpMap },
    { name: "unit: force zones (duty, falloff, direction, per-class push)", run: forceMaths },
  ];
}
