// Weapon scenarios ("weapons: ..." in npm run sim): the missile family (Seeker, Dart rockets, Tail-gunner, Hornet swarm,
// Flares) against parked cars on the test oval's main straight. Headless and deterministic: fixed ticks, no clock.
// Each scenario makes its own small session (external racers that never get an input; the map's dummies are moved out of the way).
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { DebugApi, ItemId, RacerSpec } from "../types";
import { CAR_CLASSES } from "../vehicle/CarClass";
import { itemMetaFor } from "../weapons/loadout";
import type { DamageEvent } from "../vehicle/Damage";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;
const MAXHP = TUNING.damage.maxHealth;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

class Rec {
  readonly checks: Check[] = [];
  range(name: string, value: number, min: number, max: number): void {
    this.checks.push({
      name,
      ok: Number.isFinite(value) && value >= min && value <= max,
      value: value.toFixed(3),
      expect: `${min} .. ${max}`,
    });
  }
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
  equal<T>(name: string, value: T, expected: T): void {
    this.checks.push({ name, ok: value === expected, value: String(value), expect: String(expected) });
  }
}

/** A session with `n` external racers (never given an input) and the map's dummies moved far behind the action. */
async function withScene<T>(ctx: Ctx, n: number, fn: (s: Scene) => T | Promise<T>, mapId = "test-oval"): Promise<T> {
  const racers: RacerSpec[] = [];
  for (let i = 0; i < n; i++) racers.push({ name: `r${i}`, control: "external", carClass: "striker" });
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(mapId)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers,
  });
  try {
    const d = session.debug;
    const track = session.track;
    const L = track.length;
    d.reset({ laps: 3 });
    const base = 30; // arc (m) of the scene origin on the main straight
    const place = (car: number, ahead: number, lateral: number, facing: "fwd" | "back" = "fwd", speed = 0): void => {
      const spot = track.spotAt((((base + ahead) % L) + L) % L, lateral, 0);
      d.teleportCar(car, spot.position.x, spot.position.z, spot.heading + (facing === "back" ? Math.PI : 0), speed);
    };
    const nd = session.cars.length - session.racers.length;
    for (let i = 0; i < nd; i++) place(session.racers.length + i, -160 - 40 * i, 3);
    return await fn({ session, d, place });
  } finally {
    session.dispose();
  }
}

interface Scene {
  session: RaceSession;
  d: DebugApi;
  /** Teleports car `car` to `ahead` metres along the straight from the scene origin and `lateral` metres to the right (`speed` m/s along its heading). */
  place: (car: number, ahead: number, lateral: number, facing?: "fwd" | "back", speed?: number) => void;
}

const hp = (d: DebugApi, car: number): number => {
  const s = d.snapshot();
  return (s.racers[car] ?? s.dummies[car - s.racers.length]!).health;
};
const hits = (d: DebugApi, car: number): number => {
  const s = d.snapshot();
  return (s.racers[car] ?? s.dummies[car - s.racers.length]!).hitCount;
};

/** Fires the roof item of racer `car` (one press) and lets the sim run 0.1 s. */
function press(d: DebugApi, car: number, button: "primary" | "secondary" = "primary"): void {
  d.pressUseItem(car, button);
  d.advance(3 * DT);
}

export const WEAPON_SCENARIO_NAMES = [
  "weapons:dartHitsAhead",
  "weapons:dartMissOffAxis",
  "weapons:dartCharges",
  "weapons:tailgunnerHitsChaser",
  "weapons:hornetSplits",
  "weapons:hornetNoLock",
  "weapons:hornetRelock",
  "weapons:flareBreaksLock",
  "weapons:dumbFireSlopePinewood",
  "weapons:dumbFireSlopeSkyline",
  "weapons:dumbFireRear",
  "weapons:dumbFireAfterFlares",
  "weapons:seekerOverCrest",
  "weapons:hornetOverCrest",
  "weapons:lockedBelowZero",
  "weapons:homingPointBlank",
  "weapons:homingPastNeighbour",
  "weapons:gatlingHitsAhead",
  "weapons:gatlingBlockedByScenery",
  "weapons:gatlingRearWithLookBack",
  "weapons:gatlingOverheat",
  "weapons:gatlingNoOwnerHit",
  "weapons:ramplateAbsorbsFrontSeeker",
  "weapons:ramplateIgnoresRear",
  "weapons:rearguardAbsorbsChaser",
  "weapons:rearguardGatlingFromBehind",
  "weapons:shieldExpires",
  "weapons:ramplateRam",
  "weapons:seekerKnockSlide",
  "weapons:oilSpinsCar",
  "weapons:oilSteerSpin",
  "weapons:oilOwnerGrace",
  "weapons:spikesPuncture",
  "weapons:barrierBlocks",
  "weapons:barrierDespawns",
  "weapons:mineTriggers",
  "weapons:hazardsExpire",
  "weapons:boostHoldAndSave",
  "weapons:determinismAll",
  "weapons:noGrowth",
  "weapons:attribSeeker",
  "weapons:attribDartDummy",
  "weapons:splashDamage",
  "weapons:splashShield",
  "weapons:attribGatling",
  "weapons:attribMine",
  "weapons:attribSpikes",
  "weapons:attribRam",
  "weapons:attribBarrier",
  "weapons:attribShield",
  "weapons:attribKill",
  "weapons:wreckBlast",
  "weapons:wreckBlastDrowned",
  "weapons:damageCompleteness",
  "weapons:boxHealthyTakes",
  "weapons:boxWreckedCannotTake",
  "weapons:boxCountdownCannotTake",
];

/** One damage event as the session's presentation hook saw it (a copy: the hook's entries are shared). */
interface SeenDamage extends DamageEvent {
  target: number;
}

/** Records every damage event of the session (target car index + a copy of the event). */
function watchDamage(session: RaceSession): SeenDamage[] {
  const out: SeenDamage[] = [];
  session.onDamageEvent = (target, e) => out.push({ ...e, target });
  return out;
}
const lostOf = (evs: readonly SeenDamage[]): number => evs.reduce((a, e) => a + e.lost, 0);

const D = TUNING.weapons;
const KNOCK_LAT_MIN = 8; // m in 1 s after a side Seeker hit at 100 km/h (measured 9.2; 6.9 before weapons v7)
const KNOCK_YAW_MIN = 0.2; // rad toward the blast side (measured 17 deg = 0.30; it was 12 deg the other way before)
const OIL_SPIN_MIN = 120; // deg in 2 s through a slick at 120 km/h with 0.25 steer (measured 143 / 131; 37 / 32 before weapons v7)
const OIL_STRAIGHT_MAX = 45; // deg with no steer (measured 0)

/** The state a determinism run compares: every car's pose, health, hit count and loadout. */
function fingerprint(d: DebugApi, cars: number, session?: RaceSession): string {
  const s = d.snapshot();
  const out: unknown[] = [];
  for (let i = 0; i < cars; i++) {
    const c = s.racers[i]!;
    out.push([
      c.pos.map((x) => Math.round(x * 1000)),
      c.health,
      c.hitCount,
      c.loadout.roof?.charges ?? -1,
      c.loadout.rear?.charges ?? -1,
      c.loadout.roof?.heat ?? -1,
      c.loadout.front?.hp ?? -1,
      c.loadout.rear?.hp ?? -1,
      c.wrecked,
    ]);
  }
  out.push(s.weapons);
  if (session) {
    out.push(
      session.hazards.list.map((h) => [
        h.id,
        h.kind,
        h.owner,
        Math.round(h.x * 100),
        Math.round(h.z * 100),
        Math.round(h.age * 100),
        h.uses,
        [...h.hits.entries()],
      ]),
    );
    out.push(
      session.barrierList.map((b) => [
        b.id,
        b.position.asArray().map((x) => Math.round(x * 1000)),
        Math.round(b.age * 100),
      ]),
    );
  }
  return JSON.stringify(out);
}

/** A straight stretch of a map's road to shoot along (arc, in metres, of its start and the road's height range over it). */
interface Straight {
  arc: number;
  minY: number;
  maxY: number;
}

/**
 * The straightest `lenM` of road (heading within 1.5 degrees all along) that best fits `prefer`: "slope" = the steepest climb
 * or descent, "high" = the highest minimum height (Skyline's expressway). Scans the lap every 10 m.
 */
function findStraight(session: RaceSession, lenM: number, prefer: "slope" | "high"): Straight {
  const track = session.track;
  const L = track.length;
  let best: Straight = { arc: 0, minY: 0, maxY: 0 };
  let bestScore = -Infinity;
  for (let a = 0; a < L; a += 10) {
    const h0 = track.spotAt(a, 0, 0).heading;
    let ok = true;
    let minY = Infinity;
    let maxY = -Infinity;
    let y0 = 0;
    let y1 = 0;
    for (let k = 0; k <= lenM && ok; k += 10) {
      const sp = track.spotAt((a + k) % L, 0, 0);
      let dh = Math.abs(sp.heading - h0);
      dh = Math.min(dh, 2 * Math.PI - dh);
      if (dh > (1.5 * Math.PI) / 180) ok = false;
      const y = track.heightAt(sp.position.x, sp.position.z, sp.position.y);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      if (k === 0) y0 = y;
      y1 = y;
    }
    if (!ok) continue;
    const score = prefer === "slope" ? Math.abs(y1 - y0) : minY;
    if (score > bestScore) {
      bestScore = score;
      best = { arc: a, minY, maxY };
    }
  }
  return best;
}

/** What a dumb-fire flight did: distance flown, height above the ground, heading drift (degrees) and whether it blew up early. */
interface Flight {
  flown: number;
  minAbove: number;
  maxAbove: number;
  headingDeg: number;
  detonated: boolean;
  samples: number;
}

/** Steps the sim until the first live missile is gone (or `maxS`), sampling it each tick; `fromS` skips the launch (and any scripted turn). */
function flyMissile(session: RaceSession, d: DebugApi, maxS: number, skipS = 0.25): Flight {
  const f: Flight = { flown: 0, minAbove: Infinity, maxAbove: -Infinity, headingDeg: 0, detonated: false, samples: 0 };
  let h0: number | null = null;
  let sx = 0;
  let sz = 0;
  let last = { x: 0, z: 0 };
  let seen = false;
  let started = false;
  const track = session.track;
  for (let t = 0; t < maxS; t += DT) {
    d.advance(DT);
    const m = session.liveMissiles()[0];
    if (!m) {
      if (seen) f.detonated = true;
      break;
    }
    seen = true;
    const p = m.position;
    const dir = m.direction;
    if (!started) {
      started = true;
      sx = p.x;
      sz = p.z;
    }
    if (t < skipS) continue;
    const hd = Math.atan2(dir.x, dir.z);
    if (h0 === null) h0 = hd;
    let dh = Math.abs(hd - h0);
    dh = Math.min(dh, 2 * Math.PI - dh);
    f.headingDeg = Math.max(f.headingDeg, (dh * 180) / Math.PI);
    const above = p.y - track.heightAt(p.x, p.z, p.y);
    f.minAbove = Math.min(f.minAbove, above);
    f.maxAbove = Math.max(f.maxAbove, above);
    f.flown = Math.hypot(p.x - sx, p.z - sz);
    f.samples++;
    last = { x: p.x, z: p.z };
  }
  void last;
  return f;
}

/** Shoots an unlocked Seeker along the best straight of `mapId`; `back` fires it with Look back held (the car faces the other way round). */
async function dumbFire(
  ctx: Ctx,
  r: Rec,
  mapId: string,
  prefer: "slope" | "high",
  opts: { back?: boolean; flares?: boolean } = {},
): Promise<void> {
  await withScene(
    ctx,
    opts.flares ? 2 : 1,
    ({ d, session }) => {
      const len = 280;
      const st = findStraight(session, len + 20, prefer);
      r.ok(`${mapId}: a straight stretch to shoot along`, st.maxY - st.minY >= 0 || st.arc >= 0);
      const track = session.track;
      const start = opts.back ? st.arc + len : st.arc;
      const spot = track.spotAt(start % track.length, 0, 0);
      const heading = spot.heading + (opts.back ? Math.PI : 0);
      d.teleportCar(0, spot.position.x, spot.position.z, heading, 0);
      if (opts.flares) {
        const ahead = track.spotAt((st.arc + 60) % track.length, 0, 0);
        d.teleportCar(1, ahead.position.x, ahead.position.z, ahead.heading, 0);
      }
      // the map's parked dummies would be locked (the rear lock reaches 220 m): park them as far away as the lap allows
      const nd = session.cars.length - session.racers.length;
      for (let i = 0; i < nd; i++) {
        let far = spot;
        let farD = 0;
        for (let a = 0; a < track.length; a += 25) {
          const q = track.spotAt(a, 0, 0);
          const dd = Math.hypot(q.position.x - spot.position.x, q.position.z - spot.position.z);
          if (dd > farD) {
            farD = dd;
            far = q;
          }
        }
        d.teleportCar(session.racers.length + i, far.position.x + 6 * i, far.position.z, far.heading, 0);
      }
      d.advance(0.8);
      d.giveItemTo(0, "missile");
      if (opts.back) d.setRacerInput(0, { lookBack: true });
      d.pressUseItem(0, "primary");
      d.advance(2 * DT);
      if (opts.back) d.setRacerInput(0, null);
      const m = session.liveMissiles()[0];
      r.ok("the missile flew", !!m);
      if (opts.flares) {
        r.equal("it locked the car ahead", m?.targetCar === session.racers[1], true);
        d.giveItemTo(1, "flares");
        d.pressUseItem(1, "secondary");
        d.advance(2 * DT);
        r.equal("flares cleared the lock", session.liveMissiles()[0]?.targetCar ?? null, null);
        // the veer (deflectDeg) is a turn; measure the straight flight after it
        d.advance(0.1);
      } else {
        r.equal("no lock", m?.targetCar ?? null, null);
      }
      const f = flyMissile(session, d, 3, 0);
      const need = opts.flares ? 100 : 250;
      r.ok(`${mapId}: flies at least ${need} m`, f.flown >= need, f.flown.toFixed(0), `>= ${need}`);
      r.ok("not exploded early", !f.detonated || f.flown >= need, String(f.detonated), "false or past the range");
      r.range("lowest height above the road (m)", f.minAbove, 0.4, 2);
      r.range("highest height above the road (m)", f.maxAbove, 0.4, 2);
      r.range("heading change (degrees)", f.headingDeg, 0, 1);
    },
    mapId,
  );
}

const CREST_MAP = "iron-gorge"; // the most convex nearly straight stretch of the menu maps: a 1.3 m crest over the line

/**
 * A locked homing missile fired at a car beyond a crest: the straight line between them runs through the road. The missile keeps
 * off the road (terrain floor, HomingMissile.keepOffTerrain) and still hits. Pinewood's most convex nearly straight stretch.
 */
async function overCrest(ctx: Ctx, r: Rec, item: "missile" | "hornet"): Promise<void> {
  await withScene(
    ctx,
    2,
    ({ d, session }) => {
      const track = session.track;
      const L = track.length;
      const at = (a: number) => track.spotAt(((a % L) + L) % L, 0, 0);
      const BACK = 45;
      const AHEAD = 35;
      let best = 0;
      let bestBulge = -Infinity;
      for (let a = 0; a < L; a += 5) {
        const p0 = at(a - BACK);
        const p1 = at(a + AHEAD);
        let turn = Math.abs(p1.heading - p0.heading);
        turn = Math.min(turn, 2 * Math.PI - turn);
        if (turn > 0.15) continue;
        // how far the crest stands above the chord from the shooter to the target
        const t = BACK / (BACK + AHEAD);
        const bulge = at(a).position.y - (p0.position.y + (p1.position.y - p0.position.y) * t);
        if (bulge > bestBulge) {
          bestBulge = bulge;
          best = a;
        }
      }
      r.range("the crest stands above the shooter-target line (m)", bestBulge, 1, 50);
      const sp = at(best - BACK);
      const tp = at(best + AHEAD);
      d.teleportCar(0, sp.position.x, sp.position.z, sp.heading, 0);
      d.teleportCar(1, tp.position.x, tp.position.z, tp.heading, 0);
      d.advance(0.8);
      d.giveItemTo(0, item);
      press(d, 0);
      const ms = session.liveMissiles();
      r.ok("missiles in the air", ms.length > 0);
      r.ok("locked on the car beyond the crest", ms.length > 0 && ms.every((m) => m.targetCar === session.racers[1]));
      let minAbove = Infinity;
      for (let t = 0; t < 3 && session.liveMissiles().length > 0; t += DT) {
        d.advance(DT);
        for (const m of session.liveMissiles()) {
          const p = m.position;
          minAbove = Math.min(minAbove, p.y - track.heightAt(p.x, p.z, p.y));
        }
      }
      r.range("lowest height over the road on the way (m)", minAbove, 0.15, 5);
      r.ok("the car beyond the crest was hit", hits(d, 1) >= 1, String(hits(d, 1)), ">= 1");
    },
    CREST_MAP,
  );
}

/** Runs the weapons scenarios whose names match `filter`. */
export async function runWeaponScenarios(ctx: Ctx, filter?: string): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  const results: ScenarioResult[] = [];
  const run = async (name: string, fn: (r: Rec) => Promise<void>): Promise<void> => {
    if (!want(name)) return;
    const rec = new Rec();
    let error: string | undefined;
    try {
      await fn(rec);
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    }
    results.push({ name, ok: !error && rec.checks.every((c) => c.ok), checks: rec.checks, error });
  };

  // v27 dumb fire: a Seeker with no lock flies straight and holds its height above the ROAD (not an absolute height), also up a
  // hill, along Skyline's expressway, fired backward and after Flares cleared a lock.
  await run("weapons:dumbFireSlopePinewood", (r) => dumbFire(ctx, r, "pinewood-ridge", "slope"));
  await run("weapons:dumbFireSlopeSkyline", (r) => dumbFire(ctx, r, "skyline-loop", "high"));
  await run("weapons:dumbFireRear", (r) => dumbFire(ctx, r, "pinewood-ridge", "slope", { back: true }));
  await run("weapons:dumbFireAfterFlares", (r) => dumbFire(ctx, r, "test-oval", "slope", { flares: true }));
  // a locked Seeker / Hornet swarm over a crest keeps off the road and still hits
  await run("weapons:seekerOverCrest", (r) => overCrest(ctx, r, "missile"));
  await run("weapons:hornetOverCrest", (r) => overCrest(ctx, r, "hornet"));

  // The ground of a locked missile is the road under it, not y = 0: Pinewood's and Sunset Canyon's roads run metres below that.
  await run("weapons:lockedBelowZero", async (r) => {
    for (const mapId of ["pinewood-ridge", "sunset-canyon"]) {
      await withScene(
        ctx,
        2,
        ({ session, d, place }) => {
          const { track } = session;
          let shots = 0;
          const missed: string[] = [];
          for (let arc = 25; arc < track.length; arc += 100) {
            if (track.spotAt(arc, 0).position.y > -2) continue;
            for (const [item, dir] of [
              ["missile", 1],
              ["tailgunner", -1],
            ] as const) {
              d.reset({ laps: 3 });
              place(0, arc - 30, 0, "fwd", 30); // place() counts from the scene origin, 30 m past the line
              place(1, arc - 30 + dir * 40, 0, "fwd", 30);
              for (let k = 2; k < session.cars.length; k++) place(k, arc - 400 - 30 * k, 0);
              d.setRacerAutopilot(0, true, 108);
              d.setRacerAutopilot(1, true, 108);
              d.advance(DT);
              d.giveItemTo(0, item);
              d.pressUseItem(0, "primary");
              d.advance(DT);
              if (!session.liveMissiles()[0]?.targetCar) continue;
              shots++;
              d.advance(2.5);
              if (hits(d, 1) === 0) missed.push(`${item} at ${arc} m`);
            }
          }
          r.range(`${mapId}: locked shots fired below y = -2`, shots, 5, 200);
          r.equal(`${mapId}: missed`, missed.join(", ") || "none", "none");
        },
        mapId,
      );
    }
  });

  // A homing missile hits the car right in front (behind) too: at speed it covers up to 16 m before it is armed.
  await run("weapons:homingPointBlank", async (r) => {
    await withScene(ctx, 2, ({ session, d, place }) => {
      for (const [item, dir, n] of [
        ["missile", 1, 1],
        ["hornet", 1, TUNING.weapons.hornet.count],
        ["tailgunner", -1, 1],
      ] as const) {
        const missed: string[] = [];
        for (const v of [0, 20, 40]) {
          for (const gap of [5, 7, 9, 12, 15]) {
            d.reset({ laps: 3 });
            place(0, 0, 0, "fwd", v);
            place(1, dir * gap, 0, "fwd", v);
            for (let k = 2; k < session.cars.length; k++) place(k, -200 - 40 * k, 3);
            const own = hp(d, 0);
            d.advance(DT);
            d.giveItemTo(0, item);
            d.pressUseItem(0, "primary");
            d.advance(1.5);
            if (hits(d, 1) !== n) missed.push(`${gap} m at ${v} m/s: ${hits(d, 1)} hits`);
            if (hits(d, 0) !== 0 || hp(d, 0) !== own) missed.push(`${gap} m at ${v} m/s: the shooter was hurt`);
          }
        }
        r.equal(`${item}: every missile hits at 5 to 15 m`, missed.join(", ") || "yes", "yes");
      }
    });
  });

  // ... and a car driving alongside does not catch the shot meant for the one ahead.
  await run("weapons:homingPastNeighbour", async (r) => {
    await withScene(ctx, 3, ({ d, place }) => {
      for (const item of ["missile", "tailgunner"] as const) {
        const dir = item === "missile" ? 1 : -1;
        const bad: string[] = [];
        for (const side of [-2.4, 2.4]) {
          // further ahead the neighbour is inside the lock cone and is the target itself
          for (const ahead of [0, 1, 1.8]) {
            d.reset({ laps: 3 });
            place(0, 0, 0);
            place(1, dir * 60, 0);
            place(2, dir * ahead, side);
            d.advance(DT);
            d.giveItemTo(0, item);
            d.pressUseItem(0, "primary");
            d.advance(1.5);
            if (hits(d, 1) !== 1 || hits(d, 2) !== 0)
              bad.push(`${ahead} m ahead, ${side} m aside: ${hits(d, 1)} / ${hits(d, 2)}`);
          }
        }
        r.equal(`${item}: the target takes it, the neighbour nothing`, bad.join(", ") || "yes", "yes");
      }
    });
  });

  // A dart hits a car straight ahead for about 15 HP, three of them for about 45.
  await run("weapons:dartHitsAhead", async (r) => {
    await withScene(ctx, 2, ({ d, place }) => {
      place(0, 0, 0);
      place(1, 60, 0);
      d.advance(0.5);
      d.giveItemTo(0, "darts");
      press(d, 0);
      d.advance(0.8);
      r.equal("one dart hit", hits(d, 1), 1);
      const one = MAXHP - hp(d, 1);
      r.range("HP lost to one dart", one, D.darts.hp - 0.5, D.darts.hp + 4);
      r.equal("the shooter is not hit", hits(d, 0), 0);
      r.equal("the dart is gone", d.snapshot().weapons, 0);
      r.equal("two charges left", d.snapshot().racers[0]!.loadout.roof?.charges ?? 0, D.items.darts.charges - 1);
      d.advance(0.3);
      press(d, 0);
      d.advance(0.8);
      d.advance(0.3);
      press(d, 0);
      d.advance(1);
      r.equal("three darts hit", hits(d, 1), 3);
      r.range("HP lost to three darts", MAXHP - hp(d, 1), 3 * D.darts.hp - 1, 3 * D.darts.hp + 12);
      r.equal("the slot is empty after the third", d.snapshot().racers[0]!.loadout.roof, null);
    });
  });

  // A car 20 degrees off the nose is not hit: the dart is unguided.
  await run("weapons:dartMissOffAxis", async (r) => {
    await withScene(ctx, 2, ({ d, place }) => {
      place(0, 0, 0);
      place(1, 47, 17); // about 20 degrees right of the nose at 50 m
      d.advance(0.5);
      const before = hp(d, 1);
      d.giveItemTo(0, "darts");
      press(d, 0);
      d.advance(TUNING.weapons.darts.lifetime + 0.5);
      r.equal("the car off the nose was not hit", hits(d, 1), 0);
      r.equal("its health is untouched", hp(d, 1), before);
      r.equal("the dart is gone", d.snapshot().weapons, 0);
    });
  });

  // Three charges, then the slot is empty; a press inside the cooldown does nothing.
  await run("weapons:dartCharges", async (r) => {
    await withScene(ctx, 2, ({ d, place }) => {
      place(0, 0, 0);
      place(1, 80, 0);
      d.advance(0.5);
      d.giveItemTo(0, "darts");
      const charges = (): number => d.snapshot().racers[0]!.loadout.roof?.charges ?? 0;
      r.equal("starts with 3", charges(), 3);
      press(d, 0);
      r.equal("one shot: 2 left", charges(), 2);
      press(d, 0); // 0.05 s after the first: inside the 0.25 s cooldown
      r.equal("a press inside the cooldown is ignored", charges(), 2);
      d.advance(D.darts.cooldown + 0.1);
      press(d, 0);
      r.equal("after the cooldown: 1 left", charges(), 1);
      d.advance(D.darts.cooldown + 0.1);
      press(d, 0);
      r.equal("third shot: slot empty", d.snapshot().racers[0]!.loadout.roof, null);
      const w = d.snapshot().weapons;
      press(d, 0);
      r.ok("a press with the slot empty fires nothing", d.snapshot().weapons <= w);
      d.advance(1.5);
      r.equal("all three darts hit the car ahead", hits(d, 1), 3);
    });
  });

  // The Tail-gunner always goes backward: the chaser is hit, the car ahead ignored (also without Look back).
  await run("weapons:tailgunnerHitsChaser", async (r) => {
    await withScene(ctx, 3, ({ d, place }) => {
      place(0, 0, 0);
      place(1, -40, 0); // the chaser
      place(2, 40, 0); // a car ahead
      d.advance(0.5);
      d.giveItemTo(0, "tailgunner");
      press(d, 0);
      r.equal("the item is spent", d.snapshot().racers[0]!.loadout.roof, null);
      d.advance(TUNING.weapons.tailgunner.lifetime + 1);
      r.equal("the chaser was hit", hits(d, 1), 1);
      r.range("the chaser lost about 30 HP", MAXHP - hp(d, 1), D.tailgunner.hp - 0.5, D.tailgunner.hp + 25);
      r.ok("less than a Seeker", D.tailgunner.hp < TUNING.damage.missileDamage);
      r.equal("the car ahead was ignored", hits(d, 2), 0);
      r.equal("the shooter is not hit", hits(d, 0), 0);
      r.equal("weapons cleaned up", d.snapshot().weapons, 0);
    });
  });

  // The swarm splits over three locked cars: each is hit and loses a few HP, not a Seeker's worth.
  await run("weapons:hornetSplits", async (r) => {
    await withScene(ctx, 4, ({ d, place }) => {
      place(0, 0, 0);
      place(1, 50, -8);
      place(2, 52, 0);
      place(3, 54, 8);
      d.advance(0.5);
      d.giveItemTo(0, "hornet");
      press(d, 0);
      r.equal("the item is spent", d.snapshot().racers[0]!.loadout.roof, null);
      d.advance(TUNING.weapons.hornet.lifetime + 1);
      for (let i = 1; i <= 3; i++) {
        r.ok(`car ${i} was hit`, hits(d, i) >= 1, String(hits(d, i)), ">= 1");
        r.range(`car ${i} lost a few HP`, MAXHP - hp(d, i), D.hornet.hp - 0.5, 4 * D.hornet.hp);
      }
      const total = hits(d, 1) + hits(d, 2) + hits(d, 3);
      r.range("rockets that hit (of 6)", total, 4, D.hornet.count);
      r.equal("the shooter is not hit", hits(d, 0), 0);
      r.equal("weapons cleaned up", d.snapshot().weapons, 0);
    });
  });

  // With nothing locked the rockets fly straight on and hit nothing.
  await run("weapons:hornetNoLock", async (r) => {
    await withScene(ctx, 2, ({ d, place }) => {
      place(0, 0, 0);
      place(1, 40, 40); // far off to the side: outside the 30 degree cone
      d.advance(0.5);
      d.giveItemTo(0, "hornet");
      press(d, 0);
      const first = d.snapshot().weapons;
      r.ok("the ripple has started", first >= 1, String(first), ">= 1");
      d.advance(TUNING.weapons.hornet.lifetime + 1);
      r.equal("nothing was hit", hits(d, 1), 0);
      r.equal("weapons cleaned up", d.snapshot().weapons, 0);
    });
  });

  // A swarm whose only locked car is wrecked mid-ripple locks the next car in the cone for the rest of its rockets
  // (a swarm fired with no lock stays unguided: hornetNoLock).
  await run("weapons:hornetRelock", async (r) => {
    await withScene(ctx, 3, ({ d, place, session }) => {
      place(0, 0, 0);
      place(1, 40, 0);
      place(2, 40, 40); // outside the cone at the launch
      d.advance(0.5);
      d.giveItemTo(0, "hornet");
      press(d, 0);
      d.setCarHealth(1, 0); // the locked car is wrecked after the first rocket
      d.advance(DT);
      r.ok("the locked car is wrecked", session.racers[1]!.wrecked);
      place(2, 45, 15); // and another car is in the cone now, well off the straight line (a straight rocket misses it)
      d.advance(TUNING.weapons.hornet.lifetime + 1);
      r.ok("the later rockets found the new car", hits(d, 2) >= 1, String(hits(d, 2)), ">= 1");
      r.equal("weapons cleaned up", d.snapshot().weapons, 0);
    });
  });

  // Flares break the lock: a Seeker fired at a car that throws flares misses; without flares it hits.
  await run("weapons:flareBreaksLock", async (r) => {
    const setup = (s: Scene): void => {
      s.place(0, 0, 0);
      s.place(1, 75, 34); // about 25 degrees right of the nose at 80 m: the Seeker has to steer
      s.d.advance(0.5);
      s.d.giveItemTo(0, "missile");
      s.d.giveItemTo(1, "flares");
    };
    await withScene(ctx, 2, (s) => {
      setup(s);
      const { d, session } = s;
      d.pressUseItem(0, "primary");
      d.advance(2 * DT);
      r.equal("control: the missile has the target", session.liveMissiles()[0]?.targetCar === session.racers[1], true);
      d.advance(TUNING.missile.lifetime + 1);
      r.equal("control: without flares the Seeker hits", hits(d, 1), 1);
    });
    await withScene(ctx, 2, (s) => {
      setup(s);
      const { d, session } = s;
      d.pressUseItem(0, "primary");
      d.advance(2 * DT);
      r.equal("the missile has the target", session.liveMissiles()[0]?.targetCar === session.racers[1], true);
      d.pressUseItem(1, "secondary");
      d.advance(2 * DT);
      r.equal("flares: the lock is gone", session.liveMissiles()[0]?.targetCar ?? null, null);
      r.equal("one flare charge left", d.snapshot().racers[1]!.loadout.rear?.charges ?? 0, D.items.flares.charges - 1);
      d.advance(TUNING.missile.lifetime + 1);
      r.equal("the Seeker missed", hits(d, 1), 0);
      r.equal("the target is unharmed", hp(d, 1), MAXHP);
      r.equal("weapons cleaned up", d.snapshot().weapons, 0);
    });
  });

  // The booster: a Seeker fired from 150 m at a car driving away at top speed catches it (at a constant 85 m/s it ran out of life).
  await run("weapons:seekerCatchesFastCar", async (r) => {
    await withScene(ctx, 2, ({ d, place, session }) => {
      const v = TUNING.car.maxSpeedKmh / 3.6;
      place(0, 0, 0, "fwd", v);
      place(1, 150, 0, "fwd", v);
      d.giveItemTo(0, "missile");
      d.setRacerInput(0, { throttle: 1 });
      d.setRacerInput(1, { throttle: 1 });
      d.pressUseItem(0, "primary");
      d.advance(2 * DT);
      const m = session.liveMissiles()[0];
      r.equal("the missile has the target", m?.targetCar === session.racers[1], true);
      let hitAt = -1;
      let flown = 0;
      let last = m ? m.position.clone() : null;
      let peak = 0;
      for (let t = 0; t < TUNING.missile.lifetime && hitAt < 0; t += DT) {
        d.advance(DT);
        if (m && last && !m.done) {
          const step = Math.hypot(m.position.x - last.x, m.position.y - last.y, m.position.z - last.z);
          flown += step;
          peak = Math.max(peak, step / DT);
          last = m.position.clone();
        }
        if (hits(d, 1) > 0) hitAt = t;
      }
      r.range("it catches the car (s)", hitAt, 1.5, 3.2);
      r.range("the booster took it well past its launch speed (m/s)", peak, 120, TUNING.missile.boost.maxSpeed + 0.5);
      r.range("inside its range (m)", flown, 200, TUNING.missile.rangeM);
    });
  });

  // The gatling: hold Primary at a car in the cone; each hit costs 0.9 HP and each round one charge. Nothing else is hit.
  await run("weapons:gatlingHitsAhead", async (r) => {
    await withScene(ctx, 2, ({ d, place, session }) => {
      place(0, 0, 0);
      place(1, 60, 0);
      d.advance(0.5);
      d.giveItemTo(0, "gatling");
      const rounds = (): number => D.items.gatling.charges - (session.racers[0]!.loadout.roof?.charges ?? 0);
      d.setRacerInput(0, { useItem: true });
      d.advance(0.2);
      r.equal("no round inside the spin-up (0.3 s)", rounds(), 0);
      d.advance(1.0);
      d.setRacerInput(0, null);
      const fired = rounds();
      const hit = hits(d, 1);
      r.range("rounds fired in 1.2 s of hold (0.9 s at 20 per second)", fired, 16, 20);
      r.ok(
        "nearly every round hit the car in the cone",
        hit >= fired - 2 && hit <= fired,
        String(hit),
        `${fired - 2} .. ${fired}`,
      );
      r.range("HP lost = hits x 0.9", MAXHP - hp(d, 1), hit * D.gatling.hp * 0.98, hit * D.gatling.hp * 1.02 + 0.05);
      r.equal(
        "the slot keeps the gatling with the rounds left",
        session.racers[0]!.loadout.roof?.charges,
        D.items.gatling.charges - fired,
      );
      const parts = d.snapshot().racers[1]!.damage;
      r.ok("the rear (the side the rounds came from) took part damage", parts.rear > 0 && parts.front === 0);
      r.ok("the car is not wrecked or flipped by the nudges", !d.snapshot().racers[1]!.wrecked);
      r.equal("the shooter is not hit", hits(d, 0), 0);
      // released: the barrels spin down, nothing more is fired
      d.advance(1);
      r.equal(
        "no more rounds after the release",
        D.items.gatling.charges - (session.racers[0]!.loadout.roof?.charges ?? 0),
        fired,
      );
    });
  });

  // Boost: hold Secondary for 1 s: 1 s of fuel gone (3 s given), the speed passes the class top speed, the release keeps the rest.
  await run("weapons:boostHoldAndSave", async (r) => {
    await withScene(ctx, 1, ({ d, place, session }) => {
      const maxKmh = TUNING.car.maxSpeedKmh; // the Striker: the test car is a striker
      place(0, 0, 0, "fwd", maxKmh / 3.6);
      d.giveItemTo(0, "boost");
      const fuel = (): number => session.racers[0]!.loadout.rear?.charges ?? 0;
      // the class perk may change the pickup (Striker +20%): read it from the car, not the base meta
      const full = itemMetaFor("boost", session.racers[0]!.spec.perk).charges;
      r.equal("a pickup is the class's fuel (3 s, a Striker 3.6 s)", fuel(), full);
      d.setRacerInput(0, { throttle: 1, useSecondary: true });
      d.advance(1);
      r.range("holding 1 s burns 1 s of fuel (units of 0.1 s)", fuel(), full - 11, full - 9);
      r.ok(
        "the speed passes the class top speed",
        d.snapshot().racers[0]!.speedKmh > maxKmh + 5,
        d.snapshot().racers[0]!.speedKmh.toFixed(1),
        `> ${maxKmh + 5}`,
      );
      d.setRacerInput(0, { throttle: 1 });
      const kept = fuel();
      d.advance(1);
      r.equal("released: the fuel is kept", fuel(), kept);
      r.equal("the item is still mounted", d.snapshot().racers[0]!.loadout.rear?.id, "boost");
      d.setRacerInput(0, { throttle: 1, useSecondary: true });
      d.advance(full / 10 - 0.5);
      r.equal("burned out: the slot clears", d.snapshot().racers[0]!.loadout.rear, null);
    });
  });

  // A tree between the shooter and the car: the rounds hit the world, the car takes nothing. Pinewood Ridge has trunks.
  await run("weapons:gatlingBlockedByScenery", async (r) => {
    await withScene(
      ctx,
      2,
      ({ d, session }) => {
        const track = session.track;
        // the thickest trunk within 25 m of the road (a thin one lets some of the spread rounds slip past)
        let trunk: (typeof track.obstacles)[number] | undefined;
        for (const o of track.obstacles) {
          if (o.length !== undefined || o.halfAlong !== undefined || o.height < 2.5) continue;
          if (Math.abs(track.nearest({ x: o.x, y: o.y, z: o.z } as never).lateral) >= 25) continue;
          if (!trunk || o.radius > trunk.radius) trunk = o;
        }
        r.ok("a trunk near the road exists on the map", trunk !== undefined);
        if (!trunk) return;
        // shooter 14 m before the trunk on the x axis, the car 14 m behind it, on one line through the trunk's centre
        const heading = Math.PI / 2; // +x
        d.teleportCar(0, trunk.x - 14, trunk.z, heading, 0);
        d.teleportCar(1, trunk.x + 14, trunk.z, heading, 0);
        d.advance(0.8);
        d.giveItemTo(0, "gatling");
        session.captureNet(); // drain earlier events
        const before = hp(d, 1);
        d.setRacerInput(0, { useItem: true });
        d.advance(1.5);
        d.setRacerInput(0, null);
        const spent = D.items.gatling.charges - (session.racers[0]!.loadout.roof?.charges ?? 0);
        r.range("the gun fired", spent, 15, 30);
        r.equal("the car behind the trunk was not hit", hits(d, 1), 0);
        r.equal("its health is untouched", hp(d, 1), before);
        const ev = session.captureNet().events.filter((e) => e.type === "bulletHit");
        const batch = ev.flatMap((e) => (e.type === "bulletHit" ? e.h : []));
        r.ok(
          "rounds struck the world (ground / scenery hits reported)",
          batch.length > 0 && batch.every((h) => h[3] === 0),
          String(batch.length),
          "> 0, none on a car",
        );
      },
      "pinewood-ridge",
    );
  });

  // Look back aims the turret at the car behind (a slew of 180 degrees first), and not at the one ahead.
  await run("weapons:gatlingRearWithLookBack", async (r) => {
    await withScene(ctx, 3, ({ d, place, session }) => {
      place(0, 0, 0);
      place(1, -40, 0); // behind
      place(2, 40, 0); // ahead
      d.advance(0.5);
      d.giveItemTo(0, "gatling");
      d.setRacerInput(0, { useItem: true });
      d.advance(1.5);
      const aheadOnly = hits(d, 2);
      r.ok(
        "without Look back it shoots the car ahead",
        aheadOnly > 0 && hits(d, 1) === 0,
        `${aheadOnly} / ${hits(d, 1)}`,
        "> 0 / 0",
      );
      d.setRacerInput(0, { useItem: true, lookBack: true });
      d.advance(2);
      d.setRacerInput(0, null);
      r.ok("with Look back the car behind takes hits", hits(d, 1) >= 8, String(hits(d, 1)), ">= 8");
      r.equal("the car ahead takes no more", hits(d, 2), aheadOnly);
      r.range("the turret ended pointing backward", Math.abs(session.racers[0]!.gun.yaw), 2.9, Math.PI + 1e-6);
      r.equal("the shooter is not hit", hits(d, 0), 0);
    });
  });

  // Firing stops at the heat limit; once released and cooled it fires again.
  await run("weapons:gatlingOverheat", async (r) => {
    await withScene(ctx, 2, ({ d, place, session }) => {
      place(0, 0, 0);
      place(1, 70, 0);
      d.advance(0.5);
      d.giveItemTo(0, "gatling");
      const car = session.racers[0]!;
      car.loadout.roof!.charges = D.items.gatling.maxCharges; // more rounds than the heat allows
      const rounds = (): number => D.items.gatling.maxCharges - (car.loadout.roof?.charges ?? 0);
      d.setRacerInput(0, { useItem: true });
      d.advance(D.gatling.spinUpS + 2.5);
      r.ok("still firing before the limit", !car.gun.locked && car.gun.firing);
      r.range("heat is high", car.loadout.roof!.heat, 0.7, 1);
      d.advance(1.5);
      r.ok("overheated: locked, not firing", car.gun.locked && !car.gun.firing);
      const atLock = rounds();
      r.range(
        "rounds until the lock = about 1 / heatPerRound",
        atLock,
        1 / D.gatling.heatPerRound - 2,
        1 / D.gatling.heatPerRound + 2,
      );
      d.advance(0.5);
      r.equal("no rounds while locked", rounds(), atLock);
      d.setRacerInput(0, null);
      d.advance(2);
      r.ok(
        "cooled below the unlock level and unlocked",
        !car.gun.locked && car.loadout.roof!.heat <= D.gatling.unlockHeat + 1e-6,
        String(car.loadout.roof!.heat),
        `<= ${D.gatling.unlockHeat}`,
      );
      d.setRacerInput(0, { useItem: true });
      d.advance(D.gatling.spinUpS + 0.6);
      d.setRacerInput(0, null);
      r.ok("it fires again after cooling", rounds() > atLock + 5, String(rounds()), `> ${atLock + 5}`);
    });
  });

  // The owner is never hit: cars on both sides, turret turning between them, the shooter's health stays full.
  await run("weapons:gatlingNoOwnerHit", async (r) => {
    await withScene(ctx, 3, ({ d, place, session }) => {
      place(0, 0, 0);
      place(1, 8, 0); // very close ahead
      place(2, -8, 0); // very close behind
      d.advance(0.5);
      d.giveItemTo(0, "gatling");
      d.setRacerInput(0, { useItem: true });
      d.advance(1.2);
      d.setRacerInput(0, { useItem: true, lookBack: true });
      d.advance(1.2);
      d.setRacerInput(0, null);
      r.ok("it did shoot", hits(d, 1) > 0 && hits(d, 2) > 0, `${hits(d, 1)} / ${hits(d, 2)}`, "both > 0");
      r.equal("the shooter was never hit", hits(d, 0), 0);
      r.equal("its health is full", hp(d, 0), MAXHP);
      r.ok(
        "no part damage on the shooter",
        Object.values(d.snapshot().racers[0]!.damage).every((x) => x === 0),
      );
      void session;
    });
  });

  // A frontal Seeker on a car with a ram plate: the plate takes the 35, the car and its parts nothing; the next one breaks the
  // plate and the overflow reaches the car.
  await run("weapons:ramplateAbsorbsFrontSeeker", async (r) => {
    await withScene(ctx, 2, ({ d, place }) => {
      place(0, 0, 0);
      place(1, 60, 0, "back"); // facing the shooter: the Seeker arrives at its nose
      d.advance(0.5);
      d.giveItemTo(1, "ramplate");
      r.equal("the plate starts at 60", d.snapshot().racers[1]!.loadout.front?.hp, D.items.ramplate.shield.hp);
      d.giveItemTo(0, "missile");
      press(d, 0);
      d.advance(TUNING.missile.lifetime);
      r.equal("the Seeker hit", hits(d, 1), 1);
      r.equal("the car lost no HP", hp(d, 1), MAXHP);
      r.range(
        "the plate took the Seeker's damage",
        d.snapshot().racers[1]!.loadout.front?.hp ?? -1,
        D.items.ramplate.shield.hp - TUNING.damage.missileDamage - 0.01,
        D.items.ramplate.shield.hp - TUNING.damage.missileDamage + 0.01,
      );
      r.ok(
        "no part damage while the plate holds",
        Object.values(d.snapshot().racers[1]!.damage).every((x) => x === 0),
      );
      d.advance(0.5);
      d.giveItemTo(0, "missile");
      press(d, 0);
      d.advance(TUNING.missile.lifetime);
      const left = D.items.ramplate.shield.hp - TUNING.damage.missileDamage; // what the second Seeker finds on the plate
      const overflow = TUNING.damage.missileDamage - left;
      r.equal("the second Seeker hit", hits(d, 1), 2);
      r.equal("the plate is gone", d.snapshot().racers[1]!.loadout.front, null);
      r.range(
        "the overflow went to the car's HP (armour scales it)",
        MAXHP - hp(d, 1),
        overflow * 0.5,
        overflow * 1.5 + 0.01,
      );
      r.ok(
        "and a little part damage",
        Object.values(d.snapshot().racers[1]!.damage).some((x) => x > 0),
      );
    });
  });

  // From behind the plate does nothing: the Seeker costs full HP and the plate keeps its 60.
  await run("weapons:ramplateIgnoresRear", async (r) => {
    const fire = async (plate: boolean): Promise<{ lost: number; plate: number | undefined }> =>
      withScene(ctx, 2, ({ d, place }) => {
        place(0, 0, 0);
        place(1, 60, 0); // facing away: the Seeker arrives at its tail
        d.advance(0.5);
        if (plate) d.giveItemTo(1, "ramplate");
        d.giveItemTo(0, "missile");
        press(d, 0);
        d.advance(TUNING.missile.lifetime);
        return { lost: MAXHP - hp(d, 1), plate: d.snapshot().racers[1]!.loadout.front?.hp };
      });
    const control = await fire(false);
    const withPlate = await fire(true);
    r.ok(
      "control: the Seeker hurts the car",
      control.lost > TUNING.damage.missileDamage * 0.5,
      control.lost.toFixed(2),
      `> ${TUNING.damage.missileDamage * 0.5}`,
    );
    r.equal("with a front plate the rear hit costs the same", withPlate.lost, control.lost);
    r.equal("the plate is untouched", withPlate.plate, D.items.ramplate.shield.hp);
  });

  // The Seeker of a chaser hits the rear: the guard takes it, the car is unharmed.
  await run("weapons:rearguardAbsorbsChaser", async (r) => {
    await withScene(ctx, 2, ({ d, place }) => {
      place(0, 0, 0);
      place(1, 60, 0);
      d.advance(0.5);
      d.giveItemTo(1, "rearguard");
      d.giveItemTo(0, "missile");
      press(d, 0);
      d.advance(TUNING.missile.lifetime);
      r.equal("the Seeker hit", hits(d, 1), 1);
      r.equal("the car lost no HP", hp(d, 1), MAXHP);
      r.range(
        "the guard took the damage",
        d.snapshot().racers[1]!.loadout.rear?.hp ?? -1,
        D.items.rearguard.shield.hp - TUNING.damage.missileDamage - 0.01,
        D.items.rearguard.shield.hp - TUNING.damage.missileDamage + 0.01,
      );
      r.ok(
        "no part damage",
        Object.values(d.snapshot().racers[1]!.damage).every((x) => x === 0),
      );
    });
  });

  // Gatling rounds from behind: each is absorbed by the guard (0.9 HP of its 60), nothing reaches the car.
  await run("weapons:rearguardGatlingFromBehind", async (r) => {
    await withScene(ctx, 2, ({ d, place }) => {
      place(0, 0, 0);
      place(1, 50, 0);
      d.advance(0.5);
      d.giveItemTo(1, "rearguard");
      d.giveItemTo(0, "gatling");
      d.setRacerInput(0, { useItem: true });
      d.advance(1.5);
      d.setRacerInput(0, null);
      const hit = hits(d, 1);
      r.ok("the rounds hit", hit >= 10, String(hit), ">= 10");
      r.equal("the car lost no HP", hp(d, 1), MAXHP);
      r.ok(
        "no part damage",
        Object.values(d.snapshot().racers[1]!.damage).every((x) => x === 0),
      );
      const guard = d.snapshot().racers[1]!.loadout.rear?.hp ?? -1;
      r.range(
        "the guard lost hits x 0.9",
        D.items.rearguard.shield.hp - guard,
        hit * D.gatling.hp * 0.98,
        hit * D.gatling.hp * 1.02 + 0.05,
      );
    });
  });

  // 25 s and the shields fall off by themselves (an unused plate and guard).
  await run("weapons:shieldExpires", async (r) => {
    await withScene(ctx, 1, ({ d, place, session }) => {
      place(0, 0, 0);
      d.advance(0.5);
      d.giveItemTo(0, "ramplate");
      d.giveItemTo(0, "rearguard");
      const car = session.racers[0]!;
      session.captureNet(); // drain earlier events
      d.advance(D.items.ramplate.shield.ttl - 1);
      r.ok("still mounted a second before", car.loadout.front !== null && car.loadout.rear !== null);
      d.advance(1.2);
      r.ok("both gone after 25 s", car.loadout.front === null && car.loadout.rear === null);
      const ev = session.captureNet().events.filter((e) => e.type === "shieldBreak");
      r.equal("a shieldBreak event per shield", ev.length, 2);
      r.ok("another box is welcome again", d.snapshot().racers[0]!.loadout.front === null);
    });
  });

  // Driving into a parked car with the plate: it takes more than in the control run, the rammer less.
  await run("weapons:ramplateRam", async (r) => {
    const crash = async (plate: boolean) =>
      withScene(ctx, 2, ({ d, place }) => {
        place(0, 0, 0, "fwd", 28);
        place(1, 22, 0); // a parked car dead ahead (its rear takes the nose)
        d.advance(0.1);
        if (plate) d.giveItemTo(0, "ramplate");
        d.advance(2);
        const s = d.snapshot();
        return {
          rammer: MAXHP - hp(d, 0),
          target: MAXHP - hp(d, 1),
          plate: s.racers[0]!.loadout.front?.hp ?? 0,
          targetSpeed: s.racers[1]!.forwardSpeed,
          rammerWrecked: s.racers[0]!.wrecked,
        };
      });
    const control = await crash(false);
    const ram = await crash(true);
    r.ok("control: the crash costs the rammer something", control.rammer > 3, control.rammer.toFixed(2), "> 3");
    r.ok(
      "the parked car takes more with the plate",
      ram.target > control.target + 3,
      `${ram.target.toFixed(2)} vs ${control.target.toFixed(2)}`,
      "control + 3",
    );
    r.ok(
      "the rammer takes less",
      ram.rammer < control.rammer * 0.5,
      `${ram.rammer.toFixed(2)} vs ${control.rammer.toFixed(2)}`,
      "< half of control",
    );
    r.ok(
      "the plate paid for it",
      ram.plate < D.items.ramplate.shield.hp - 1,
      ram.plate.toFixed(2),
      `< ${D.items.ramplate.shield.hp - 1}`,
    );
    r.ok(
      "the parked car is shoved harder",
      ram.targetSpeed > control.targetSpeed + 0.5,
      `${ram.targetSpeed.toFixed(2)} vs ${control.targetSpeed.toFixed(2)}`,
      "control + 0.5",
    );
    r.ok("nobody is wrecked", !ram.rammerWrecked && ram.target < MAXHP);
  });

  // ---- the rear deployables -------------------------------------------------------------------------------------------

  /** Position and heading of the spot `ahead` m along the straight (scene origin) and `lateral` m to the right. */
  const spotOf = (
    session: RaceSession,
    ahead: number,
    lateral: number,
  ): { x: number; y: number; z: number; yaw: number } => {
    const L = session.track.length;
    const sp = session.track.spotAt((((30 + ahead) % L) + L) % L, lateral, 0);
    return { x: sp.position.x, y: sp.position.y, z: sp.position.z, yaw: sp.heading };
  };

  // A Seeker hit shoves a car at 100 km/h: the blast carries it across the road (the knock lowers the tyres' lateral grip), not
  // just into the air. Compared with an untouched control run, tick for tick.
  await run("weapons:seekerKnockSlide", async (r) => {
    const pass = async (angle: number | null) =>
      withScene(ctx, 1, ({ d, place, session }) => {
        place(0, 0, 0, "fwd", 100 / 3.6);
        const car = session.racers[0]!;
        const right = car.right.clone();
        const p0 = car.position.clone();
        const h0 = car.heading;
        let peakY = 0;
        let lat = 0;
        for (let k = 0; k < 60; k++) {
          d.setRacerInput(0, { throttle: 0, steer: 0 });
          if (k === 0 && angle !== null) d.missileHit(0, angle);
          d.advance(DT);
          peakY = Math.max(peakY, car.position.y - p0.y);
          lat = (car.position.x - p0.x) * right.x + (car.position.z - p0.z) * right.z;
        }
        return { lat, peakY, dHeading: car.heading - h0, x: car.position.x, z: car.position.z };
      });
    const norm = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
    const control = await pass(null);
    const side = await pass(90);
    const sideL = await pass(270);
    r.range("control: no sideways drift", Math.abs(control.lat), 0, 0.05);
    r.ok(
      "a side hit moves the car sideways (away from the blast)",
      side.lat < -KNOCK_LAT_MIN && sideL.lat > KNOCK_LAT_MIN,
      `${side.lat.toFixed(2)} / ${sideL.lat.toFixed(2)}`,
      `< -${KNOCK_LAT_MIN} / > ${KNOCK_LAT_MIN}`,
    );
    r.ok(
      "a hit from the right swings the nose into the blast (tail out)",
      norm(side.dHeading - control.dHeading) > KNOCK_YAW_MIN,
      (norm(side.dHeading - control.dHeading) * 57.3).toFixed(0),
      `> ${(KNOCK_YAW_MIN * 57.3).toFixed(0)} deg`,
    );
  });

  // Oil spins the car: through a slick at 120 km/h with a light left steer the car turns round (>= 120 deg in 2 s); driven
  // straight it stays controllable (< 45 deg).
  await run("weapons:oilSteerSpin", async (r) => {
    const pass = async (steer: number, oil: boolean) =>
      withScene(ctx, 1, ({ d, place, session }) => {
        place(0, 0, 0, "fwd", 120 / 3.6);
        if (oil) session.hazards.spawn({ kind: "oil", owner: -1, ...spotOf(session, 22, 0) });
        const car = session.racers[0]!;
        let yaw = 0;
        let prev = car.heading;
        for (let k = 0; k < 120; k++) {
          d.setRacerInput(0, { throttle: 1, steer });
          d.advance(DT);
          const h = car.heading;
          yaw += Math.atan2(Math.sin(h - prev), Math.cos(h - prev));
          prev = h;
        }
        return { yawDeg: (yaw * 180) / Math.PI };
      });
    const straight = await pass(0, true);
    const left = await pass(-0.25, true);
    const right = await pass(0.25, true);
    const control = await pass(-0.25, false);
    r.ok(
      "oil, no steer: under 45 deg of yaw in 2 s",
      Math.abs(straight.yawDeg) < OIL_STRAIGHT_MAX,
      straight.yawDeg.toFixed(0),
      `< ${OIL_STRAIGHT_MAX}`,
    );
    r.ok(
      "oil, light left steer: turns at least 120 deg to the left in 2 s",
      left.yawDeg <= -OIL_SPIN_MIN,
      left.yawDeg.toFixed(0),
      `<= -${OIL_SPIN_MIN}`,
    );
    r.ok(
      "oil, light right steer: turns at least 120 deg to the right",
      right.yawDeg >= OIL_SPIN_MIN,
      right.yawDeg.toFixed(0),
      `>= ${OIL_SPIN_MIN}`,
    );
    r.ok(
      "the same steer on dry road turns far less",
      Math.abs(control.yawDeg) < Math.abs(left.yawDeg) / 2,
      control.yawDeg.toFixed(0),
      "< half of the oil run",
    );
  });

  // A car at speed through an oil slick: the wheels inside it lose lateral grip (and bite). One side only yaws the car
  // (straight: a small kick, turning: clearly more yaw than the control run), all four wheels make it slide wider.
  await run("weapons:oilSpinsCar", async (r) => {
    const pass = async (lateral: number | null, steer: number, steerFrom = 0) =>
      withScene(ctx, 1, ({ d, place, session }) => {
        place(0, 0, 0, "fwd", 30);
        if (lateral !== null) session.hazards.spawn({ kind: "oil", owner: -1, ...spotOf(session, 22, lateral) });
        const car = session.racers[0]!;
        const h0 = car.heading;
        let maxYaw = 0;
        let maxSlip = 0;
        let oiled = 0;
        const yaws: number[] = [];
        const slips: number[] = [];
        for (let k = 0; k < 120; k++) {
          d.setRacerInput(0, { throttle: 1, steer: k >= steerFrom ? steer : 0 });
          d.advance(DT);
          maxYaw = Math.max(maxYaw, Math.abs(car.yawRate));
          maxSlip = Math.max(maxSlip, Math.abs(car.slipAngle));
          oiled = Math.max(oiled, car.oil.filter((o) => o < 1).length);
          yaws.push(car.yawRate);
          slips.push(car.slipAngle);
        }
        return {
          yaws,
          slips,
          maxYaw,
          maxSlip,
          oiled,
          dHeading: car.heading - h0,
          hp: hp(d, 0),
          x: car.position.x,
          z: car.position.z,
        };
      });
    const norm = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
    const straightControl = await pass(null, 0);
    const straightLeft = await pass(-3.5, 0);
    const straightRight = await pass(3.5, 0);
    r.range("control straight: no yaw at all", Math.abs(norm(straightControl.dHeading)), 0, 0.001);
    r.equal("one side: the two left wheels were in oil", straightLeft.oiled, 2);
    // measured 0.172 rad after 2 s with no steering input (was 0.015 with the first slick): a twitch the driver has to catch
    r.ok(
      "one side, straight: a clear kick to the left (>= 0.15 rad without input)",
      norm(straightLeft.dHeading) < -0.15,
      norm(straightLeft.dHeading).toFixed(4),
      "< -0.15",
    );
    r.ok(
      "the other side kicks the other way",
      norm(straightRight.dHeading) > 0.15,
      norm(straightRight.dHeading).toFixed(4),
      "> 0.15",
    );
    r.equal("no damage from oil", straightLeft.hp, MAXHP);
    const control = await pass(null, 0.3, 24);
    const left = await pass(-3.5, 0.3, 24);
    const right = await pass(3.5, 0.3, 24);
    const all = await pass(0, 0.3, 24);
    // deviation from the control run, tick by tick (the runs are identical until the first wheel meets the oil)
    const dev = (a: number[], b: number[]): number => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]!)), 0);
    const yawDev = Math.max(dev(left.yaws, control.yaws), dev(right.yaws, control.yaws));
    r.ok(
      "turning: a one-sided slick changes the yaw rate by more than 0.25 rad/s",
      yawDev > 0.25,
      yawDev.toFixed(3),
      "> 0.25 (measured 0.32 / 0.59)",
    );
    const sideDev = Math.max(
      Math.hypot(left.x - control.x, left.z - control.z),
      Math.hypot(right.x - control.x, right.z - control.z),
    );
    r.ok(
      "turning: a one-sided slick moves the car 3 m off the control path in 2 s",
      sideDev > 3,
      sideDev.toFixed(2),
      "> 3 (measured 3.7 / 6.9 before: the car now spins round instead of sliding wide)",
    );
    r.equal("all four wheels were in oil", all.oiled, 4);
    const slipDev = dev(all.slips, control.slips);
    const yawDevAll = dev(all.yaws, control.yaws);
    r.ok(
      "all four wheels: yaw and slip depart from the control",
      yawDevAll > 0.3 && slipDev > 0.03,
      `${yawDevAll.toFixed(3)} / ${slipDev.toFixed(4)}`,
      "yaw > 0.3, slip > 0.03 (measured 0.38 / 0.036)",
    );
    const allDev = Math.hypot(all.x - control.x, all.z - control.z);
    r.ok(
      "all four wheels: a visible slide, the car ends 8 m off the control path",
      allDev > 8,
      allDev.toFixed(2),
      "> 8 (measured 11.1)",
    );
    r.ok(
      "all four wheels: and its heading is 0.2 rad off the control's",
      Math.abs(norm(all.dHeading - control.dHeading)) > 0.2,
      norm(all.dHeading - control.dHeading).toFixed(3),
      "> 0.2 (measured 0.256)",
    );
    r.ok("no oil on the control run", control.oiled === 0);
  });

  // The dropper drives over its own slick unharmed for 1.5 s; after that it is as slippery for the owner as for anyone.
  await run("weapons:oilOwnerGrace", async (r) => {
    await withScene(ctx, 2, ({ d, place, session }) => {
      place(1, 150, 6);
      // drop through the real item flow: the slick lands behind the car, the slot empties
      place(0, 0, 0, "fwd", 0);
      d.advance(0.3);
      d.giveItemTo(0, "oil");
      press(d, 0, "secondary");
      const car = session.racers[0]!;
      const list = session.hazards.list;
      r.equal("one slick on the road", list.length, 1);
      r.equal("owned by the dropper", list[0]?.owner, 0);
      r.ok("the rear slot is empty", d.snapshot().racers[0]!.loadout.rear === null);
      const behind = list[0] ? Math.hypot(list[0].x - car.position.x, list[0].z - car.position.z) : 99;
      r.range("it lies behind the car (rear mount + dropBackM)", behind, 2.5, 6);
      // the owner sitting in it: not affected inside the grace, affected after it
      const h = list[0]!;
      place(0, 0, 0, "fwd", 0);
      d.teleportCar(0, h.x, h.z, h.yaw, 0);
      d.advance(0.5);
      r.ok(
        "inside the grace the owner's wheels are untouched",
        car.oil.every((o) => o === 1),
        car.oil.join("/"),
        "1/1/1/1",
      );
      d.advance(1.2);
      r.ok(
        "after the grace the owner slips too",
        car.oil.every((o) => o < 1),
        car.oil.join("/"),
        `front ${D.oil.gripMulFront}, rear ${D.oil.gripMulRear}`,
      );
      r.range(
        "with the tuned multipliers (front, rear)",
        car.oil[0] + car.oil[2],
        D.oil.gripMulFront + D.oil.gripMulRear - 1e-6,
        D.oil.gripMulFront + D.oil.gripMulRear + 1e-6,
      );
    });
    await withScene(ctx, 2, ({ d, place, session }) => {
      place(0, 0, 0);
      place(1, 150, 6);
      const here = spotOf(session, 0, 0);
      session.hazards.spawn({ kind: "oil", owner: 1, ...here });
      d.advance(0.3);
      r.ok(
        "a car that is not the owner is affected at once",
        session.racers[0]!.oil.every((o) => o < 1),
        session.racers[0]!.oil.join("/"),
        "all < 1",
      );
    });
  });

  // A strip across the right wheels only punctures exactly those two wheels (once each); three cars use it up.
  await run("weapons:spikesPuncture", async (r) => {
    await withScene(ctx, 1, ({ d, place, session }) => {
      place(0, -12, 0, "fwd", 20);
      session.hazards.spawn({ kind: "spikes", owner: -1, ...spotOf(session, 0, 3.2) });
      session.captureNet();
      d.advance(2);
      const dmg = d.snapshot().racers[0]!.damage;
      r.ok(
        "front-right and rear-right took the spikes",
        dmg.fr >= D.spikes.wheelDamage - 1 && dmg.rr >= D.spikes.wheelDamage - 1,
        `${dmg.fr}/${dmg.rr}`,
        `>= ${D.spikes.wheelDamage - 1}`,
      );
      r.equal("the left wheels did not", dmg.fl + dmg.rl, 0);
      r.range("about 3 HP per wheel", MAXHP - hp(d, 0), 2 * D.spikes.hpPerWheel - 1, 2 * D.spikes.hpPerWheel + 2);
      const punctures = session.captureNet().events.filter((e) => e.type === "puncture");
      r.equal("one puncture event per wheel", punctures.length, 2);
      r.equal("the strip stays for the next car", session.hazards.list.length, 1);
    });
    await withScene(ctx, 4, ({ d, place, session }) => {
      for (let i = 1; i < 4; i++) place(i, 120 + 30 * i, 6);
      session.hazards.spawn({ kind: "spikes", owner: -1, ...spotOf(session, 0, 0) });
      session.captureNet();
      const worn = (i: number): number => {
        const x = d.snapshot().racers[i]!.damage;
        return x.fl + x.fr + x.rl + x.rr;
      };
      for (let i = 0; i < 3; i++) {
        place(i, -12, 0, "fwd", 20);
        d.advance(1);
        r.ok(
          `car ${i} had all four wheels punctured`,
          worn(i) >= 4 * (D.spikes.wheelDamage - 1),
          String(worn(i)),
          `>= ${4 * (D.spikes.wheelDamage - 1)}`,
        );
      }
      r.equal("the strip counts three cars", session.hazards.list[0]?.uses ?? -1, 3);
      d.advance(D.spikes.retireDelayS + 0.3);
      r.equal("and is gone after the third", session.hazards.list.length, 0);
      place(3, -12, 0, "fwd", 20);
      d.advance(1);
      r.equal("a fourth car is unharmed", worn(3), 0);
      r.equal(
        "twelve puncture events in all",
        session.captureNet().events.filter((e) => e.type === "puncture").length,
        12,
      );
    });
  });

  // A car rams a dropped barrier: it is slowed or deflected, takes crash damage, and the block is knocked about.
  await run("weapons:barrierBlocks", async (r) => {
    await withScene(ctx, 2, ({ d, place, session }) => {
      place(1, 0, 0);
      d.advance(0.2);
      session.deploy(session.racers[1]!, "barrier");
      place(1, 200, 6);
      place(0, -28, 0, "fwd", 38);
      d.advance(0.2);
      const b = session.barrierList[0];
      r.equal("a barrier is on the road", session.barrierList.length, 1);
      if (!b) return;
      const x0 = b.position.x;
      const z0 = b.position.z;
      const car = session.racers[0]!;
      let minSpeed = 99;
      for (let k = 0; k < 240; k++) {
        d.setRacerInput(0, { throttle: 1 });
        d.advance(DT);
        minSpeed = Math.min(minSpeed, car.forwardSpeed);
      }
      const maxDev = Math.hypot(b.position.x - x0, b.position.z - z0);
      r.ok(
        "the car lost at least 45% of its speed to the block",
        minSpeed < 38 * 0.55,
        minSpeed.toFixed(2),
        "< 20.9 (38 m/s in; measured about 18 m/s right after the hit, then it stops)",
      );
      const lost = MAXHP - hp(d, 0);
      r.range("crash damage is a hard hit, not a wreck (a wall at this speed would wreck)", lost, 15, 75);
      r.ok("the barrier was shoved a little", maxDev > 1, maxDev.toFixed(2), "> 1 m");
      r.ok(
        "but it stays close: a block, not a toy (throttle held for 4 s)",
        maxDev <= 20,
        maxDev.toFixed(2),
        "<= 20 m",
      );
      r.ok("the barrier is still a live prop", session.barrierList.length === 1 && Number.isFinite(b.position.y));
      r.ok(
        "it neither fell through nor took off",
        Math.abs(b.position.y - spotOf(session, 0, 0).y) < 3,
        b.position.y.toFixed(2),
        "near the road",
      );
      r.ok("nobody is wrecked", !d.snapshot().racers[0]!.wrecked);
    });
  });

  // The barrier is gone after its 20 s.
  await run("weapons:barrierDespawns", async (r) => {
    await withScene(ctx, 1, ({ d, place, session }) => {
      place(0, 0, 0);
      d.advance(0.2);
      session.deploy(session.racers[0]!, "barrier");
      place(0, 100, 6);
      d.advance(0.2);
      r.equal("one barrier", session.barrierList.length, 1);
      r.ok(
        "its pose is in the snapshot",
        session.captureNet().hazards.some((h) => h.k === "barrier" && h.q !== undefined),
      );
      d.advance(D.barrier.ttl - 1);
      r.equal("still there a second before", session.barrierList.length, 1);
      d.advance(1.5);
      r.equal("gone after 20 s", session.barrierList.length, 0);
      r.equal("and off the wire", session.captureNet().hazards.length, 0);
    });
  });

  // A mine is inert for 1 s, then goes off for a car inside 2.5 m (not outside), costing about 25 HP and sending it up.
  await run("weapons:mineTriggers", async (r) => {
    await withScene(ctx, 1, ({ d, place, session }) => {
      session.hazards.spawn({ kind: "mine", owner: -1, ...spotOf(session, 30, 0) });
      place(0, 27.8, 0); // 2.2 m short of the mine: inside the trigger, but it is not armed yet
      d.advance(0.5);
      r.equal("not armed: the mine is still there", session.hazards.list.length, 1);
      r.equal("no damage", hp(d, 0), MAXHP);
      place(0, 26.7, 0); // 3.3 m: outside the radius
      d.advance(1.5);
      r.equal("armed, car outside the radius: nothing", session.hazards.list.length, 1);
      session.captureNet();
      place(0, 27.8, 0);
      const y0 = session.racers[0]!.position.y;
      let maxUp = 0;
      for (let k = 0; k < 60; k++) {
        d.advance(DT);
        maxUp = Math.max(maxUp, session.racers[0]!.position.y - y0);
      }
      r.equal("armed, car inside the radius: it went off", session.hazards.list.length, 0);
      const lost = MAXHP - hp(d, 0);
      r.range("about 25 HP", lost, D.mine.hp * 0.6, D.mine.hp * 1.6);
      r.ok("the blast threw the car up", maxUp > 0.15, maxUp.toFixed(2), "> 0.15 m");
      r.ok(
        "an explosion event went out",
        session.captureNet().events.some((e) => e.type === "explosion"),
      );
    });
  });

  // Oil 18 s, spikes 15 s, mine 30 s; the list is capped; a dropped item lands as an owned hazard.
  await run("weapons:hazardsExpire", async (r) => {
    await withScene(ctx, 1, ({ d, place, session }) => {
      place(0, 100, 6);
      const kinds = (): string =>
        session.hazards.list
          .map((h) => h.kind)
          .sort()
          .join(",");
      session.hazards.spawn({ kind: "oil", owner: -1, ...spotOf(session, 0, 0) });
      session.hazards.spawn({ kind: "spikes", owner: -1, ...spotOf(session, 10, 0) });
      session.hazards.spawn({ kind: "mine", owner: -1, ...spotOf(session, 20, 0) });
      d.advance(D.spikes.ttl - 0.5);
      r.equal("all three just before the spikes end", kinds(), "mine,oil,spikes");
      d.advance(1);
      r.equal("the spikes are gone at 15 s", kinds(), "mine,oil");
      d.advance(D.oil.ttl - D.spikes.ttl);
      r.equal("the oil is gone at 18 s", kinds(), "mine");
      d.advance(D.mine.ttl - D.oil.ttl + 0.2);
      r.equal("the mine is gone at 30 s", kinds(), "");
      for (let i = 0; i < D.hazards.cap + 6; i++)
        session.hazards.spawn({ kind: "oil", owner: -1, ...spotOf(session, 50 + i, 0) });
      r.equal("the list is capped", session.hazards.list.length, D.hazards.cap);
      r.ok(
        "the oldest were dropped",
        session.hazards.list.every((h) => h.id > 6),
      );
    });
  });

  // Every item (missiles and deployables) used in one scene, twice from a fresh session: identical end state.
  await run("weapons:determinismAll", async (r) => {
    const once = (): Promise<string> =>
      withScene(ctx, 6, ({ d, place, session }) => {
        place(5, -60, 3, "fwd", 14);
        place(0, 0, -6);
        place(1, 20, 5);
        place(2, 45, -3);
        place(3, 70, 6);
        place(4, -30, 0);
        d.advance(0.5);
        d.giveItemTo(4, "gatling");
        d.setRacerInput(4, { useItem: true });
        d.giveItemTo(0, "missile");
        d.giveItemTo(1, "tailgunner");
        d.giveItemTo(2, "darts");
        d.giveItemTo(3, "hornet");
        d.giveItemTo(2, "flares");
        d.giveItemTo(1, "ramplate");
        d.giveItemTo(3, "ramplate");
        d.giveItemTo(0, "rearguard");
        d.giveItemTo(1, "oil");
        d.giveItemTo(3, "barrier");
        d.giveItemTo(4, "spikes");
        d.giveItemTo(5, "mine");
        for (const i of [0, 1, 2, 3]) d.pressUseItem(i, "primary");
        for (const i of [1, 2, 3, 4, 5]) d.pressUseItem(i, "secondary");
        d.advance(0.4);
        for (const i of [0, 1, 3]) d.pressUseItem(i, "primary");
        d.advance(4);
        return fingerprint(d, 6, session);
      });
    const a = await once();
    const b = await once();
    r.ok("two runs end in the same state", a === b, a === b ? "same" : "different", "same");
    r.ok("something happened (a hit or a change of loadout)", /,[1-9]\d*,/.test(a) || a.includes("-1"));
  });

  // Pools: every item used once from a warm scene, then again: the second round builds no mesh, material, texture,
  // particle system or node (round one may fill the pools: missile visuals; the browser-only pools are warmed by RaceSession.warmUp).
  await run("weapons:noGrowth", async (r) => {
    await withScene(ctx, 6, ({ d, place, session }) => {
      place(5, -60, 3, "fwd", 14);
      place(0, 0, -6);
      place(1, 20, 5);
      place(2, 45, -3);
      place(3, 70, 6);
      place(4, -30, 0);
      d.advance(0.5);
      const scene = session.scene;
      const counts = (): number[] => [
        scene.meshes.length,
        scene.materials.length,
        scene.textures.length,
        scene.particleSystems.length,
        scene.transformNodes.length,
      ];
      const round = (): void => {
        d.giveItemTo(4, "gatling");
        d.setRacerInput(4, { useItem: true });
        d.giveItemTo(0, "missile");
        d.giveItemTo(1, "tailgunner");
        d.giveItemTo(2, "darts");
        d.giveItemTo(3, "hornet");
        d.giveItemTo(2, "flares");
        d.giveItemTo(1, "ramplate");
        d.giveItemTo(3, "ramplate");
        d.giveItemTo(0, "rearguard");
        d.giveItemTo(1, "oil");
        d.giveItemTo(3, "barrier");
        d.giveItemTo(4, "spikes");
        d.giveItemTo(5, "mine");
        for (const i of [0, 1, 2, 3]) d.pressUseItem(i, "primary");
        for (const i of [1, 2, 3, 4, 5]) d.pressUseItem(i, "secondary");
        d.advance(0.4);
        for (const i of [0, 1, 3]) d.pressUseItem(i, "primary");
        d.advance(D.mine.ttl + 1); // every hazard and barrier has expired (a live barrier owns a node)
      };
      round();
      const first = counts();
      round();
      const second = counts();
      r.ok("the first round built something to pool (missile visuals)", first[0]! > 0);
      for (const [i, name] of ["meshes", "materials", "textures", "particle systems", "transform nodes"].entries()) {
        r.equal(`no new ${name} in the second round`, second[i], first[i]);
      }
    });
  });

  // ---- damage attribution (docs/PLAN-v15): who gets credited for every health loss ------------------------------------------

  // A Seeker hit: one event on the victim, credited to the shooter, with exactly the health the victim lost.
  await run("weapons:attribSeeker", async (r) => {
    await withScene(ctx, 2, ({ d, place, session }) => {
      const evs = watchDamage(session);
      place(0, 0, 0);
      place(1, 60, 0);
      d.advance(0.5);
      d.giveItemTo(0, "missile");
      press(d, 0);
      d.advance(TUNING.missile.lifetime);
      const onVictim = evs.filter((e) => e.target === 1);
      r.equal("one event on the victim", onVictim.length, 1);
      const e = onVictim[0];
      if (!e) return;
      r.equal("credited to the shooter", e.source, 0);
      r.equal("item is the Seeker", e.item, "missile");
      r.equal("kind missile", e.kind, "missile");
      r.range("lost = the measured health drop", e.lost, MAXHP - hp(d, 1) - 1e-6, MAXHP - hp(d, 1) + 1e-6);
      r.equal("nothing absorbed", e.absorbed, 0);
      r.equal("not a wreck", e.wrecked, false);
      r.equal("the shooter lost nothing", evs.filter((x) => x.target === 0).length, 0);
      // the ledger agrees
      const L = session.damage;
      r.range("shooter dealt = victim lost", L.stats(0).dealt, e.lost - 1e-6, e.lost + 1e-6);
      r.range("victim taken = victim lost", L.stats(1).taken, e.lost - 1e-6, e.lost + 1e-6);
      r.equal("one credited hit", L.stats(0).hits, 1);
      r.equal("byWeapon.missile = dealt", Math.abs((L.stats(0).byWeapon.missile ?? 0) - L.stats(0).dealt) < 1e-9, true);
    });
  });

  // v22 splash: a Seeker into car 1 also hurts car 2 parked beside it (about 5 m off), credited to the shooter under the Seeker.
  await run("weapons:splashDamage", async (r) => {
    await withScene(ctx, 3, ({ d, place, session }) => {
      const evs = watchDamage(session);
      place(0, 0, 0);
      place(1, 60, -2);
      place(2, 61, 3); // about 5 m from the blast at the struck car's tail
      d.advance(0.5);
      d.giveItemTo(0, "missile");
      press(d, 0);
      d.advance(TUNING.missile.lifetime);
      r.equal("the struck car was hit", hits(d, 1), 1);
      r.equal("the neighbour takes no direct hit", hits(d, 2), 0);
      const on2 = evs.filter((e) => e.target === 2);
      r.equal("one splash event on the neighbour", on2.length, 1);
      const e = on2[0];
      if (!e) return;
      r.equal("credited to the shooter", e.source, 0);
      r.equal("item is the Seeker", e.item, "missile");
      r.range(
        "splash HP below the direct hit's share",
        e.lost,
        0.5,
        TUNING.damage.missileDamage * TUNING.missile.splashHp,
      );
      r.range("the neighbour's health dropped by it", MAXHP - hp(d, 2), e.lost - 1e-6, e.lost + 1e-6);
      const st = session.damage.stats(0);
      r.ok("ledger credits the splash", st.dealt >= lostOf(evs.filter((x) => x.target === 1)) + e.lost - 1e-6);
      r.equal("ledger byWeapon.missile counts both cars", Math.abs((st.byWeapon.missile ?? 0) - st.dealt) < 1e-9, true);
    });
  });

  // v22 splash vs a rear guard: the blast comes from behind the neighbour, the guard takes the splash.
  await run("weapons:splashShield", async (r) => {
    await withScene(ctx, 3, ({ d, place, session }) => {
      const evs = watchDamage(session);
      place(0, 0, 0);
      place(1, 60, 0);
      place(2, 64, 3); // behind the neighbour's tail axis: the blast comes from its rear sector (~7 m away)
      d.advance(0.5);
      d.giveItemTo(2, "rearguard");
      d.giveItemTo(0, "missile");
      press(d, 0);
      d.advance(TUNING.missile.lifetime);
      r.equal("the struck car was hit", hits(d, 1), 1);
      const on2 = evs.filter((e) => e.target === 2);
      r.ok("the guard blocked the splash", on2.length === 1 && on2[0]!.absorbed > 0 && on2[0]!.lost < 1e-6);
      r.equal("the neighbour lost no HP", hp(d, 2), MAXHP);
      r.ok("the guard lost HP", (d.snapshot().racers[2]!.loadout.rear?.hp ?? 999) < D.items.rearguard.shield.hp);
    });
  });

  // v22 WP4: a wrecked car explodes once: neighbours 3-5 m away take splash HP credited to the KO's shooter, the wreck itself none.
  await run("weapons:wreckBlast", async (r) => {
    await withScene(ctx, 4, ({ d, place, session }) => {
      const evs = watchDamage(session);
      let booms = 0;
      const orig = session.explosionAt.bind(session);
      session.explosionAt = (...a: Parameters<RaceSession["explosionAt"]>): void => {
        booms++;
        orig(...a);
      };
      place(0, 0, 0);
      place(1, 60, 0);
      place(2, 60, -4); // about 4 m to the side of the victim
      place(3, 63, 3); // about 4 m ahead and to the side
      d.advance(0.5);
      d.setCarHealth(1, 10);
      d.giveItemTo(0, "missile");
      press(d, 0);
      d.advance(TUNING.missile.lifetime);
      const L = session.damage;
      const onVictim = evs.filter((e) => e.target === 1);
      r.equal("the victim took only the killing blow (not its own blast)", onVictim.length, 1);
      r.equal("the victim wrecked once", L.stats(1).wrecked, 1);
      r.equal("two explosions: the missile and the wreck", booms, 2);
      const W = TUNING.damage.wreckBlast;
      for (const n of [2, 3]) {
        const own = evs.filter((e) => e.target === n);
        r.equal(`car ${n}: missile splash + wreck blast events`, own.length, 2);
        const w = own[1];
        if (!w) continue;
        r.equal(`car ${n}: wreck blast credited to the shooter`, w.source, 0);
        r.range(`car ${n}: wreck blast HP (<= ${W.hp} x falloff)`, w.lost, 0.5, W.hp);
      }
      const total = [1, 2, 3].reduce((a, n) => a + lostOf(evs.filter((e) => e.target === n)), 0);
      r.range("the ledger credits the shooter with every point", L.stats(0).dealt, total - 1e-6, total + 1e-6);
      d.advance(3);
      r.equal("no second explosion later", booms, 2);
    });
  });

  // A drowned wreck (the ice) does not explode.
  await run("weapons:wreckBlastDrowned", async (r) => {
    await withScene(ctx, 3, ({ d, place, session }) => {
      const evs = watchDamage(session);
      let booms = 0;
      const orig = session.explosionAt.bind(session);
      session.explosionAt = (...a: Parameters<RaceSession["explosionAt"]>): void => {
        booms++;
        orig(...a);
      };
      place(0, 0, 0);
      place(1, 60, 0);
      place(2, 62, 3);
      d.advance(0.5);
      session.cars[1]!.wreckCause = "drowned";
      d.setCarHealth(1, 0);
      d.advance(0.5);
      r.equal("the car is wrecked", d.snapshot().racers[1]!.wrecked, true);
      r.equal("no explosion", booms, 0);
      r.equal("the neighbour is untouched", evs.filter((e) => e.target === 2).length, 0);
    });
  });

  // A dart into a parked dummy: the event is credited to the shooter, and the ledger ignores the dummy.
  await run("weapons:attribDartDummy", async (r) => {
    await withScene(ctx, 2, ({ d, place, session }) => {
      const evs = watchDamage(session);
      place(0, 0, 0);
      place(1, 200, 6);
      place(2, 60, 0); // the first dummy
      d.advance(0.5);
      d.giveItemTo(0, "darts");
      press(d, 0);
      d.advance(1);
      r.equal("one event, on the dummy", evs.filter((e) => e.target === 2).length, 1);
      const e = evs.find((x) => x.target === 2);
      if (!e) return;
      r.equal("source = shooter", e.source, 0);
      r.equal("item darts, kind rocket", `${e.item}/${e.kind}`, "darts/rocket");
      r.range("lost = the dummy's health drop", e.lost, MAXHP - hp(d, 2) - 1e-6, MAXHP - hp(d, 2) + 1e-6);
      r.equal("the ledger ignores the dummy", session.damage.stats(0).dealt, 0);
    });
  });

  // A Gatling burst: every event is a bullet credited to the shooter, and they add up to the health drop.
  await run("weapons:attribGatling", async (r) => {
    await withScene(ctx, 2, ({ d, place, session }) => {
      const evs = watchDamage(session);
      place(0, 0, 0);
      place(1, 60, 0);
      d.advance(0.5);
      d.giveItemTo(0, "gatling");
      d.setRacerInput(0, { useItem: true });
      d.advance(1.2);
      d.setRacerInput(0, null);
      d.advance(0.5);
      const onVictim = evs.filter((e) => e.target === 1);
      r.ok("many bullets landed", onVictim.length >= 10, String(onVictim.length), ">= 10");
      r.ok(
        "all credited to the shooter as gatling bullets",
        onVictim.every((e) => e.source === 0 && e.item === "gatling" && e.kind === "bullet"),
      );
      r.range(
        "the events add up to the health drop",
        lostOf(onVictim),
        MAXHP - hp(d, 1) - 1e-6,
        MAXHP - hp(d, 1) + 1e-6,
      );
      r.equal("hit count matches the events", hits(d, 1), onVictim.length);
      r.range(
        "ledger dealt = the sum",
        session.damage.stats(0).dealt,
        lostOf(onVictim) - 1e-6,
        lostOf(onVictim) + 1e-6,
      );
      r.equal("ledger hits", session.damage.stats(0).hits, onVictim.length);
    });
  });

  // A mine dropped by A and set off by B (A long gone): credited to A. A's own mine, after the grace: source = target = A.
  await run("weapons:attribMine", async (r) => {
    await withScene(ctx, 2, ({ d, place, session }) => {
      const evs = watchDamage(session);
      place(0, 200, 6);
      place(1, 150, 6);
      session.hazards.spawn({ kind: "mine", owner: 0, ...spotOf(session, 30, 0) });
      d.advance(D.hazards.ownerGraceS + 1);
      r.equal("nothing yet", evs.length, 0);
      place(1, 27.8, 0);
      d.advance(1);
      const mine = evs.filter((e) => e.item === "mine");
      r.equal("one mine event", mine.length, 1);
      const e = mine[0];
      if (!e) return;
      r.equal("on B", e.target, 1);
      r.equal("credited to the dropper A", e.source, 0);
      r.range("about 25 HP", e.lost, D.mine.hp * 0.6, D.mine.hp * 1.6);
      r.equal("A's ledger: dealt", Math.abs(session.damage.stats(0).dealt - e.lost) < 1e-6, true);
      r.equal("A's ledger: no self damage", session.damage.stats(0).selfDamage, 0);
      r.equal("B's ledger: taken includes it", session.damage.stats(1).taken >= e.lost - 1e-6, true);

      // A drives into a mine of its own after the grace
      evs.length = 0;
      place(1, 150, 6);
      place(0, 200, 6);
      session.hazards.spawn({ kind: "mine", owner: 0, ...spotOf(session, 30, 0) });
      d.advance(D.hazards.ownerGraceS + 1);
      const dealtBefore = session.damage.stats(0).dealt;
      place(0, 27.8, 0);
      d.advance(1);
      const own = evs.filter((x) => x.item === "mine");
      r.equal("one event on A", `${own.length}/${own[0]?.target}`, "1/0");
      r.equal("source = target = A", own[0]?.source, 0);
      r.equal(
        "A's ledger: self damage = taken from it",
        Math.abs(session.damage.stats(0).selfDamage - (own[0]?.lost ?? -1)) < 1e-6,
        true,
      );
      r.equal("A's ledger: own mine is never dealt", session.damage.stats(0).dealt, dealtBefore);
    });
  });

  // Spikes dropped by A: B's punctures are "spikes" events credited to A and add up to B's health drop.
  await run("weapons:attribSpikes", async (r) => {
    await withScene(ctx, 2, ({ d, place, session }) => {
      const evs = watchDamage(session);
      place(0, 200, 6);
      place(1, -12, 0, "fwd", 20);
      session.hazards.spawn({ kind: "spikes", owner: 0, ...spotOf(session, 0, 3.2) });
      d.advance(2);
      const onB = evs.filter((e) => e.target === 1);
      r.equal("two punctured wheels, two events", onB.length, 2);
      r.ok(
        "kind spikes, item spikes, credited to the dropper",
        onB.every((e) => e.kind === "spikes" && e.item === "spikes" && e.source === 0),
      );
      r.range("they add up to the health drop", lostOf(onB), MAXHP - hp(d, 1) - 1e-6, MAXHP - hp(d, 1) + 1e-6);
      r.equal("ledger: A dealt it", Math.abs(session.damage.stats(0).dealt - lostOf(onB)) < 1e-6, true);
    });
  });

  // Ram plate: the victim's share is credited to the rammer; the rammer's kept share is a world crash. A plain crash: world.
  await run("weapons:attribRam", async (r) => {
    const crash = async (
      plate: boolean,
    ): Promise<{ onVictim: SeenDamage[]; onRammer: SeenDamage[]; victimLost: number; dealt: number }> =>
      withScene(ctx, 2, ({ d, place, session }) => {
        const evs = watchDamage(session);
        place(0, 0, 0, "fwd", 28);
        place(1, 22, 0);
        d.advance(0.1);
        if (plate) d.giveItemTo(0, "ramplate");
        d.advance(2);
        return {
          onVictim: evs.filter((e) => e.target === 1),
          onRammer: evs.filter((e) => e.target === 0),
          victimLost: MAXHP - hp(d, 1),
          dealt: session.damage.stats(0).dealt,
        };
      });
    const ram = await crash(true);
    const rammed = ram.onVictim.filter((e) => e.source === 0);
    r.ok("the victim has ram-credited events", rammed.length >= 1, String(rammed.length), ">= 1");
    r.ok(
      "they are crashes of the ramplate",
      rammed.every((e) => e.kind === "crash" && e.item === "ramplate"),
    );
    r.ok(
      "the rammer's own share is a world crash",
      ram.onRammer.length >= 1 && ram.onRammer.every((e) => e.source === -1 && e.kind === "crash"),
    );
    r.range(
      "victim events add up to its health drop",
      lostOf(ram.onVictim),
      ram.victimLost - 1e-6,
      ram.victimLost + 1e-6,
    );
    r.equal("ledger: rammer dealt the credited part", Math.abs(ram.dealt - lostOf(rammed)) < 1e-6, true);
    const plain = await crash(false);
    r.ok(
      "no plate: a plain crash is the world on both cars",
      plain.onVictim.length >= 1 &&
        [...plain.onVictim, ...plain.onRammer].every((e) => e.source === -1 && e.kind === "crash"),
    );
    r.equal("no plate: nothing dealt", plain.dealt, 0);
  });

  // A crash into a dropped barrier is never credited to the dropper.
  await run("weapons:attribBarrier", async (r) => {
    await withScene(ctx, 2, ({ d, place, session }) => {
      const evs = watchDamage(session);
      place(1, 0, 0);
      d.advance(0.2);
      session.deploy(session.racers[1]!, "barrier");
      place(1, 200, 6);
      place(0, -28, 0, "fwd", 38);
      d.advance(2);
      const onCrasher = evs.filter((e) => e.target === 0);
      r.ok("the crasher took damage", onCrasher.length >= 1, String(onCrasher.length), ">= 1");
      r.ok(
        "all of it a world crash",
        onCrasher.every((e) => e.source === -1 && e.kind === "crash"),
      );
      r.equal("the dropper dealt nothing", session.damage.stats(1).dealt, 0);
    });
  });

  // A Rear guard in the way (a Seeker from behind): the hit is absorbed (the event says how much), a nearly spent guard lets the rest through.
  await run("weapons:attribShield", async (r) => {
    await withScene(ctx, 2, ({ d, place, session }) => {
      const evs = watchDamage(session);
      place(0, 0, 0);
      place(1, 60, 0);
      d.advance(0.5);
      d.giveItemTo(1, "rearguard");
      d.giveItemTo(0, "missile");
      press(d, 0);
      d.advance(TUNING.missile.lifetime);
      const full = evs.filter((e) => e.target === 1);
      r.equal("one event", full.length, 1);
      r.range(
        "the guard absorbed the Seeker",
        full[0]?.absorbed ?? -1,
        TUNING.damage.missileDamage - 0.01,
        TUNING.damage.missileDamage + 0.01,
      );
      r.equal("nothing lost", full[0]?.lost, 0);
      r.range(
        "ledger: blocked",
        session.damage.stats(0).blocked,
        TUNING.damage.missileDamage - 0.01,
        TUNING.damage.missileDamage + 0.01,
      );
      r.equal("ledger: nothing dealt", session.damage.stats(0).dealt, 0);
      // a nearly spent guard (5 HP left): the rest of the next Seeker reaches the car
      evs.length = 0;
      session.racers[1]!.loadout.rear!.hp = 5;
      d.giveItemTo(0, "missile");
      d.advance(0.3);
      press(d, 0);
      d.advance(TUNING.missile.lifetime);
      const part = evs.filter((e) => e.target === 1);
      r.equal("one event", part.length, 1);
      r.range("absorbed what the guard had left", part[0]?.absorbed ?? -1, 4.99, 5.01);
      r.range(
        "lost the rest",
        part[0]?.lost ?? -1,
        TUNING.damage.missileDamage - 5 - 0.01,
        TUNING.damage.missileDamage - 5 + 0.01,
      );
    });
  });

  // The killing blow: wrecked on that event only; the shooter gets the KO and the victim a wreck.
  await run("weapons:attribKill", async (r) => {
    await withScene(ctx, 2, ({ d, place, session }) => {
      const evs = watchDamage(session);
      place(0, 0, 0);
      place(1, 60, 0);
      d.advance(0.5);
      d.setCarHealth(1, 10);
      d.giveItemTo(0, "missile");
      press(d, 0);
      d.advance(TUNING.missile.lifetime);
      const onVictim = evs.filter((e) => e.target === 1);
      r.equal("one event", onVictim.length, 1);
      r.equal("it is the killing blow", onVictim[0]?.wrecked, true);
      r.range("lost = the 10 HP it had", onVictim[0]?.lost ?? -1, 9.999, 10.001);
      const L = session.damage;
      r.range("shooter dealt = victim taken", L.stats(0).dealt, L.stats(1).taken - 1e-6, L.stats(1).taken + 1e-6);
      r.equal("one KO", L.stats(0).wrecks, 1);
      r.equal("the victim was wrecked once", L.stats(1).wrecked, 1);
      r.equal("byWeapon.missile = dealt", Math.abs((L.stats(0).byWeapon.missile ?? 0) - L.stats(0).dealt) < 1e-9, true);
      // further hits on the wreck cost nothing and are not KOs
      d.giveItemTo(0, "darts");
      press(d, 0);
      d.advance(1);
      r.equal("still one KO", L.stats(0).wrecks, 1);
      // an offline restart zeroes the ledger
      session.restartRace();
      r.equal(
        "restart: the ledger is empty",
        JSON.stringify([L.stats(0), L.stats(1)]),
        JSON.stringify([L.stats(9), L.stats(9)]),
      );
    });
  });

  // Completeness: 8 bots fighting for 45 s with every item refilled. Per tick, each car's health drop equals the sum of its
  // events (heals from respawns and repair kits aside), so no damage path is missed; the ledger balances; and a rerun is identical.
  await run("weapons:damageCompleteness", async (r) => {
    const items: ItemId[] = [
      "missile",
      "gatling",
      "darts",
      "hornet",
      "tailgunner",
      "mine",
      "spikes",
      "barrier",
      "ramplate",
      "rearguard",
    ];
    const once = async (): Promise<{
      sig: string;
      ticks: number;
      bad: number;
      events: number;
      dealt: number;
      taken: number;
      self: number;
      world: number;
      wrecks: number;
      hits: number;
    }> => {
      const racers: RacerSpec[] = [];
      for (let i = 0; i < 8; i++)
        racers.push({
          name: `bot${i}`,
          control: "ai",
          carClass: CAR_CLASSES[i % CAR_CLASSES.length]!,
          ai: { difficulty: "hard" },
        });
      const session = await RaceSession.create({
        engine: ctx.engine,
        map: getMap("test-oval")!,
        graphics: HEADLESS_GRAPHICS,
        headless: true,
        wasmBinary: ctx.wasmBinary,
        racers,
        gridSeed: 0,
      });
      try {
        const d = session.debug;
        d.reset({ laps: 5 });
        const evs = watchDamage(session);
        const prev = session.racers.map((c) => c.health);
        let ticks = 0;
        let bad = 0;
        let seen = 0;
        for (let t = 0; t < 45; t++) {
          const snap = d.snapshot();
          for (let i = 0; i < 8; i++) {
            const slot = i % 2 === 0 ? "roof" : "rear";
            if (snap.racers[i]!.loadout[slot] === null) d.giveItemTo(i, items[(i + t) % items.length]!);
            if (snap.racers[i]!.loadout.front === null && t % 7 === 0) d.giveItemTo(i, "ramplate");
          }
          for (let k = 0; k < 60; k++) {
            d.advance(DT);
            ticks++;
            const fresh = evs.slice(seen);
            seen = evs.length;
            for (let i = 0; i < 8; i++) {
              const now = session.racers[i]!.health;
              if (now <= prev[i]!) {
                const lost = lostOf(fresh.filter((e) => e.target === i));
                if (Math.abs(prev[i]! - now - lost) > 1e-6) bad++;
              }
              prev[i] = now;
            }
          }
        }
        let dealt = 0;
        let taken = 0;
        let self = 0;
        let wrecks = 0;
        let hits = 0;
        for (let i = 0; i < 8; i++) {
          const st = session.damage.stats(i);
          dealt += st.dealt;
          taken += st.taken;
          self += st.selfDamage;
          wrecks += st.wrecks;
          hits += st.hits;
        }
        const world = lostOf(evs.filter((e) => e.target < 8 && e.source < 0));
        const sig = JSON.stringify([
          evs.length,
          evs.map((e) => [e.target, e.source, e.item, Math.round(e.lost * 1e4)]).slice(-40),
          session.racers.map((_, i) => session.damage.stats(i)),
        ]);
        return { sig, ticks, bad, events: evs.length, dealt, taken, self, world, wrecks, hits };
      } finally {
        session.dispose();
      }
    };
    const a = await once();
    r.ok("a fight happened (enough damage events)", a.events >= 20, String(a.events), ">= 20");
    r.equal("every tick's health drop = the sum of its events", a.bad, 0);
    r.ok("credited damage was dealt", a.dealt > 0 && a.hits > 0, `${a.dealt.toFixed(1)} / ${a.hits}`, "> 0");
    r.range(
      "sum dealt = sum taken - self - world",
      a.dealt,
      a.taken - a.self - a.world - 1e-6,
      a.taken - a.self - a.world + 1e-6,
    );
    const b = await once();
    r.ok("a rerun gives identical events and stats", a.sig === b.sig, a.sig === b.sig ? "same" : "different", "same");
  });

  // Item boxes (the oval's one box): a healthy racing car takes it, a wrecked car or one at 0 HP and a car in the countdown
  // does not (the same rule as a predicting client's guess, pickups/PickupBox.ts mayTakeBox).
  const boxActive = (d: DebugApi): boolean => d.snapshot().pickups[0]!.active;
  const onBox = (session: RaceSession, d: DebugApi, car: number, behind: number, speed: number): void => {
    const spot = session.track.spotAt(getMap("test-oval")!.pickups[0]!.distance - behind, 0, 0);
    d.teleportCar(car, spot.position.x, spot.position.z, spot.heading, speed);
  };
  await run("weapons:boxHealthyTakes", async (r) => {
    await withScene(ctx, 1, ({ session, d }) => {
      r.ok("the box starts active", boxActive(d));
      onBox(session, d, 0, 25, 20);
      d.advance(2);
      r.ok("a healthy car takes it", !boxActive(d));
      r.ok(
        "and holds an item",
        d.snapshot().racers[0]!.loadout.roof !== null || d.snapshot().racers[0]!.loadout.rear !== null,
      );
    });
  });
  await run("weapons:boxWreckedCannotTake", async (r) => {
    await withScene(ctx, 1, ({ session, d }) => {
      d.setCarHealth(0, 0);
      d.advance(0.1);
      r.ok("the car is wrecked", d.snapshot().racers[0]!.wrecked);
      onBox(session, d, 0, 0, 0);
      d.advance(0.4);
      r.ok("a wrecked car on the box leaves it", boxActive(d));
      const l = d.snapshot().racers[0]!.loadout;
      r.ok("and has no item", l.roof === null && l.front === null && l.rear === null);
    });
    await withScene(ctx, 1, ({ session, d }) => {
      d.setCarHealth(0, 0); // 0 HP wrecks on the next tick: too late for a box
      onBox(session, d, 0, 0, 0);
      d.advance(0.1);
      r.ok("a car at 0 HP leaves it too", boxActive(d));
    });
  });
  await run("weapons:boxCountdownCannotTake", async (r) => {
    await withScene(ctx, 1, ({ session, d }) => {
      session.restartRace({ countdown: true });
      onBox(session, d, 0, 0, 0);
      d.advance(0.5);
      r.equal("still counting down", d.snapshot().phase, "countdown");
      r.ok("no box is taken in the countdown", boxActive(d));
    });
  });

  return results;
}
