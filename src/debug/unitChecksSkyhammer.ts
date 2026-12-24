// unit: checks for the Skyhammer (docs/PLAN-v26-skyhammer.md WP1): the flight maths (src/weapons/skyFlight.ts), the target pick and
// the roll weight. The drive tests live in `skyhammer:` (weaponScenarios.ts).
import { TUNING } from "../config/tuning";
import { ITEMS } from "../pickups/ItemTypes";
import { ITEM_IDS } from "../types";
import { emptyLoadout } from "../weapons/loadout";
import { reticleShape } from "../effects/SkyReticle";
import { CUES } from "../audio/sfx/cues";
import { projectileLook } from "../weapons/MissileVisual";
import { OFFENSIVE_ITEMS, rollShares, rollWeight } from "../weapons/rollWeights";
import { pickSkyTarget } from "../weapons/Skyhammer";
import { skyBlastSpec } from "../weapons/SkyMissile";
import {
  climbPos,
  cruiseDuration,
  cruisePos,
  diveTimeLeft,
  planFlight,
  skyPhase,
  stepToward,
} from "../weapons/skyFlight";
import type { Car } from "../vehicle/Car";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const T = TUNING.weapons.skyhammer;

function flight(r: UnitRecorder): void {
  const near = cruiseDuration(30, T);
  r.near("cruise: a 30 m shot takes minCruiseS", near.cruiseS, T.minCruiseS);
  const far = cruiseDuration(800, T);
  r.near("cruise: an 800 m shot takes maxCruiseS", far.cruiseS, T.maxCruiseS);
  r.ok("cruise: the 800 m shot flies faster than cruiseSpeed", far.speed > T.cruiseSpeed, String(far.speed));
  const mid = cruiseDuration(T.cruiseSpeed * 3, T);
  r.near("cruise: in between it flies at cruiseSpeed", mid.cruiseS, 3, 1e-9);

  const apex = { x: 0, y: T.apexM, z: 0 };
  const shortP = planFlight(apex, { x: 30, y: T.diveHeightM, z: 0 }, T);
  const longP = planFlight(apex, { x: 800, y: T.diveHeightM, z: 0 }, T);
  r.range("plan: a 30 m shot arrives 3.5 .. 6 s after the press", shortP.totalS, 3.5, 6);
  r.range("plan: an 800 m shot arrives 3.5 .. 6 s after the press", longP.totalS, 3.5, 6);
  r.near("plan: the dive lasts diveHeightM / diveSpeed", shortP.diveS, T.diveHeightM / T.diveSpeed, 1e-9);
  r.eq(
    "phase: climb, cruise, dive by age",
    [0, T.climbS - 0.01, T.climbS, T.climbS + shortP.cruiseS - 0.01, T.climbS + shortP.cruiseS, shortP.totalS].map(
      (a) => skyPhase(a, shortP),
    ),
    ["climb", "climb", "cruise", "cruise", "dive", "dive"],
  );

  const out = { x: 0, y: 0, z: 0 };
  const start = { x: 5, y: 1, z: -3 };
  climbPos(out, start, 0, T);
  r.eq("climb: starts at the launch point", [out.x, out.y, out.z], [5, 1, -3]);
  climbPos(out, start, T.climbS, T);
  r.near("climb: ends apexM above it", out.y, 1 + T.apexM, 1e-9);
  r.near("climb: straight up (x)", out.x, 5, 1e-9);
  cruisePos(out, apex, { x: 100, y: 60, z: 0 }, 0, T);
  r.near("cruise: starts at the apex", out.y, T.apexM, 1e-9);
  cruisePos(out, apex, { x: 100, y: 60, z: 0 }, 1, T);
  r.ok("cruise: ends above the target", Math.hypot(out.x - 100, out.y - 60, out.z) < 1e-9);
  cruisePos(out, apex, { x: 100, y: 60, z: 0 }, 0.5, T);
  r.ok("cruise: a high arc (above the straight line)", out.y > (T.apexM + 60) / 2 + T.arcM * 0.9, String(out.y));
}

function dive(r: UnitRecorder): void {
  const cur = { x: 0, y: 0, z: 0 };
  const left = stepToward(cur, 100, 0, 3);
  r.near("stepToward: moves at most maxStep", cur.x, 3, 1e-9);
  r.near("stepToward: reports the distance left", left, 97, 1e-9);
  stepToward(cur, 4, 0, 3);
  r.near("stepToward: arrives exactly", cur.x, 4, 1e-12);
  r.near("diveTimeLeft: height over diveSpeed", diveTimeLeft(70, 10, T), 60 / T.diveSpeed, 1e-9);
  r.near("diveTimeLeft: never negative", diveTimeLeft(5, 10, T), 0, 1e-12);
  // a dive onto a target that drives away at 40 m/s: the rate cap (60 m/s) keeps up, the dive ends on the aim point
  const dt = 1 / 60;
  const pos = { x: 0, y: 60, z: 0 };
  let tx = 0;
  let t = 0;
  const speed = 40;
  while (pos.y > 0 && t < 5) {
    const leftS = diveTimeLeft(pos.y, 0, T);
    stepToward(pos, tx + speed * leftS, 0, T.diveTrackMps * dt);
    pos.y -= T.diveSpeed * dt;
    tx += speed * dt;
    t += dt;
  }
  r.range("dive: lands within the hit radius of a car driving away at 40 m/s", Math.abs(pos.x - tx), 0, T.hitRadius);
  r.range(
    "dive: takes about diveHeightM / diveSpeed",
    t,
    T.diveHeightM / T.diveSpeed - 0.05,
    T.diveHeightM / T.diveSpeed + 0.05,
  );
  const stat = { x: 0, y: 60, z: 0 };
  let n = 0;
  while (stat.y > 0 && n++ < 1000) {
    stepToward(stat, 20, 10, T.diveTrackMps * dt);
    stat.y -= T.diveSpeed * dt;
  }
  r.eq("dive: ends on the aim point of a parked car", [stat.x, stat.z], [20, 10]);
}

function fakeRacer(name: string, over: Partial<{ role: string; wrecked: boolean }> = {}): Car {
  const position = { x: 0, y: 0, z: 0 };
  return { name, role: over.role ?? "racer", hp: { wrecked: over.wrecked ?? false }, position } as unknown as Car;
}

function target(r: UnitRecorder): void {
  const a = fakeRacer("a");
  const b = fakeRacer("b");
  const c = fakeRacer("c");
  const d = fakeRacer("dummy", { role: "dummy" });
  const cars = [a, b, c, d];
  const place = new Map<Car, number>([
    [a, 1],
    [b, 2],
    [c, 3],
    [d, 1],
  ]);
  const pos = (x: Car): number => place.get(x)!;
  const all = (): boolean => true;
  r.same("target: the leader is hit by a car behind", pickSkyTarget(cars, c, pos, all), a);
  r.same("target: the shooter is the leader: 2nd place", pickSkyTarget(cars, a, pos, all), b);
  r.same("target: a parked dummy is never the target", pickSkyTarget([d, b], c, pos, all), b);
  {
    // level racers (an arena before the first KO): the nearest to the shooter, not the first in the list
    const at = (x: number, z: number) => ({ ...fakeRacer("r"), position: { x, y: 0, z } }) as unknown as Car;
    const [far, near, me] = [at(0, 90), at(30, 0), at(0, 0)];
    const level = (): number => 1;
    r.same("target: level racers: the nearest", pickSkyTarget([far, near, me], me, level, all), near);
    r.same("target: ... in any order", pickSkyTarget([near, me, far], me, level, all), near);
    r.same("target: a better place beats a shorter way", pickSkyTarget([far, near, me], me, (x) => (x === far ? 1 : 2), all), far); // prettier-ignore
  }
  r.same(
    "target: a finished leader is skipped",
    pickSkyTarget(cars, c, pos, (x) => x !== a),
    b,
  );
  const wreck = fakeRacer("w", { wrecked: true });
  place.set(wreck, 1);
  r.same("target: a wreck is skipped", pickSkyTarget([wreck, b, c], c, pos, all), b);
  r.same("target: nobody else racing = no target", pickSkyTarget([a, d], a, pos, all), null);
  r.same(
    "target: everyone else finished = no target",
    pickSkyTarget(cars, a, pos, (x) => x === a),
    null,
  );
}

function roll(r: UnitRecorder): void {
  const l = emptyLoadout();
  const w = (pos: number, total: number, loadout: ReturnType<typeof emptyLoadout>): number =>
    ITEMS.skyhammer.weight(pos, total, loadout);
  r.eq("roll: the leader never rolls it", w(1, 8, l), 0);
  r.eq("roll: nobody rolls it with fewer than 2 racers", w(2, 1, l), 0);
  r.eq("roll: the last of 8 rolls it at the table weight", w(8, 8, l), TUNING.weapons.roll.skyhammer[1]);
  r.ok("roll: the same weight at every position but 1st", w(2, 8, l) === w(8, 8, l) && w(4, 8, l) === w(8, 8, l));
  r.eq("roll: the table weight is 0 for the leader too", rollWeight("skyhammer", 1, 8), 0);
  r.ok("roll: it counts as offensive", OFFENSIVE_ITEMS.includes("skyhammer"));
  const last = rollShares(8, 8);
  // as common as an average item: its weight is within 10% of the mean of the other items at 2nd and at last place
  for (const pos of [2, 8]) {
    const others = ITEM_IDS.filter((id) => id !== "skyhammer").map((id) => rollWeight(id, pos, 8));
    const mean = others.reduce((a, b) => a + b, 0) / others.length;
    r.range(
      `roll: position ${pos} rolls it like an average item (weight / mean of the others)`,
      w(pos, 8, l) / mean,
      0.9,
      1.1,
    );
  }
  r.ok("roll: shares still sum to 1", Math.abs(last.defensive + last.offensive - 1) < 1e-9);
}

function spec(r: UnitRecorder): void {
  const B = skyBlastSpec();
  const M = TUNING.missile;
  r.ok("blast: harder than the Seeker's", B.impulse > 1.2 * M.explosionImpulse);
  r.ok("blast: wider than the Seeker's", B.radius > 1.5 * M.explosionRadius);
  r.ok("blast: throws and hurts the neighbours more", B.splashFactor > M.splashFactor && B.splashHp! > M.splashHp);
  r.eq("blast: damage is the Seeker's default (no own hit spec)", B.hit, undefined);
  r.ok("blast: pushes up more than the Seeker", B.upFraction > TUNING.missile.upFraction);
  r.ok("blast: line of sight and from above", B.los === true && B.fromAbove === true);
  r.eq("blast: credited to the item", B.item, "skyhammer");
}

function presentation(r: UnitRecorder): void {
  r.eq("reticle: hidden high above the aim point", reticleShape(T.reticleAboveM + 5, 10), null);
  r.eq("reticle: hidden far from the aim point (the cruise)", reticleShape(60, T.reticleHorizM + 5), null);
  const a = reticleShape(T.reticleAboveM, 10)!;
  const b = reticleShape(0, 0)!;
  r.near("reticle: shrinks to the blast radius at the impact", b.radius, T.blastRadius);
  r.ok("reticle: bigger and fainter at the start", a.radius > b.radius && a.alpha < b.alpha);
  r.ok(
    "look: a heavy smoke column (trail scale >= 2) and a big body",
    projectileLook("skyhammer").trail >= 2 && projectileLook("skyhammer").scale > 1,
  );
  const L = CUES.skyhammerLaunch;
  r.ok("cues: the launch is flat (heard by the whole field) and loud", !L.spatial && L.priority >= 9);
  r.ok("cues: the whistle outranks the explosions", CUES.skyhammerWhistle.priority >= CUES.explosionBig.priority);
  r.ok("tuning: the launch never fades below its far gain", T.launchFarGain > 0.3 && T.launchHeardM > 100);
}

export function skyhammerSuites(): UnitSuite[] {
  return [
    { name: "unit: skyhammer flight maths", run: flight },
    { name: "unit: skyhammer dive", run: dive },
    { name: "unit: skyhammer target pick", run: target },
    { name: "unit: skyhammer roll weight", run: roll },
    { name: "unit: skyhammer blast spec", run: spec },
    { name: "unit: skyhammer presentation", run: presentation },
  ];
}
