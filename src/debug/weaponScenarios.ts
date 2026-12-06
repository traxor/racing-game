// Weapon scenarios ("weapons: ..." in npm run sim): the missile family (Seeker, Dart rockets, Tail-gunner, Hornet swarm,
// Flares) against parked cars on the test oval's main straight. Headless and deterministic: fixed ticks, no clock.
// Each scenario makes its own small session (external racers that never get an input; the map's dummies are moved out of the way).
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { DebugApi, RacerSpec } from "../types";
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
    this.checks.push({ name, ok: Number.isFinite(value) && value >= min && value <= max, value: value.toFixed(3), expect: `${min} .. ${max}` });
  }
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
  equal<T>(name: string, value: T, expected: T): void {
    this.checks.push({ name, ok: value === expected, value: String(value), expect: String(expected) });
  }
}

/** A session with `n` external racers (never given an input) and the map's dummies moved far behind the action. */
async function withScene<T>(
  ctx: Ctx,
  n: number,
  fn: (s: Scene) => T | Promise<T>,
  mapId = "test-oval",
): Promise<T> {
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
  "weapons:flareBreaksLock",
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
  "weapons:determinismAll",
];

const D = TUNING.weapons;

/** The state a determinism run compares: every car's pose, health, hit count and loadout. */
function fingerprint(d: DebugApi, cars: number): string {
  const s = d.snapshot();
  const out: unknown[] = [];
  for (let i = 0; i < cars; i++) {
    const c = s.racers[i]!;
    out.push([c.pos.map((x) => Math.round(x * 1000)), c.health, c.hitCount, c.loadout.roof?.charges ?? -1, c.loadout.rear?.charges ?? -1, c.loadout.roof?.heat ?? -1, c.loadout.front?.hp ?? -1, c.loadout.rear?.hp ?? -1, c.wrecked]);
  }
  out.push(s.weapons);
  return JSON.stringify(out);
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
      r.ok("nearly every round hit the car in the cone", hit >= fired - 2 && hit <= fired, String(hit), `${fired - 2} .. ${fired}`);
      r.range("HP lost = hits x 0.9", MAXHP - hp(d, 1), hit * D.gatling.hp * 0.98, hit * D.gatling.hp * 1.02 + 0.05);
      r.equal("the slot keeps the gatling with the rounds left", session.racers[0]!.loadout.roof?.charges, D.items.gatling.charges - fired);
      const parts = d.snapshot().racers[1]!.damage;
      r.ok("the rear (the side the rounds came from) took part damage", parts.rear > 0 && parts.front === 0);
      r.ok("the car is not wrecked or flipped by the nudges", !d.snapshot().racers[1]!.wrecked);
      r.equal("the shooter is not hit", hits(d, 0), 0);
      // released: the barrels spin down, nothing more is fired
      d.advance(1);
      r.equal("no more rounds after the release", D.items.gatling.charges - (session.racers[0]!.loadout.roof?.charges ?? 0), fired);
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
        r.ok("rounds struck the world (ground / scenery hits reported)", batch.length > 0 && batch.every((h) => h[3] === 0), String(batch.length), "> 0, none on a car");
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
      r.ok("without Look back it shoots the car ahead", aheadOnly > 0 && hits(d, 1) === 0, `${aheadOnly} / ${hits(d, 1)}`, "> 0 / 0");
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
      r.range("rounds until the lock = about 1 / heatPerRound", atLock, 1 / D.gatling.heatPerRound - 2, 1 / D.gatling.heatPerRound + 2);
      d.advance(0.5);
      r.equal("no rounds while locked", rounds(), atLock);
      d.setRacerInput(0, null);
      d.advance(2);
      r.ok("cooled below the unlock level and unlocked", !car.gun.locked && car.loadout.roof!.heat <= D.gatling.unlockHeat + 1e-6, String(car.loadout.roof!.heat), `<= ${D.gatling.unlockHeat}`);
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
      r.ok("no part damage on the shooter", Object.values(d.snapshot().racers[0]!.damage).every((x) => x === 0));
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
      r.range("the plate took the Seeker's damage", d.snapshot().racers[1]!.loadout.front?.hp ?? -1, D.items.ramplate.shield.hp - TUNING.damage.missileDamage - 0.01, D.items.ramplate.shield.hp - TUNING.damage.missileDamage + 0.01);
      r.ok("no part damage while the plate holds", Object.values(d.snapshot().racers[1]!.damage).every((x) => x === 0));
      d.advance(0.5);
      d.giveItemTo(0, "missile");
      press(d, 0);
      d.advance(TUNING.missile.lifetime);
      const left = D.items.ramplate.shield.hp - TUNING.damage.missileDamage; // what the second Seeker finds on the plate
      const overflow = TUNING.damage.missileDamage - left;
      r.equal("the second Seeker hit", hits(d, 1), 2);
      r.equal("the plate is gone", d.snapshot().racers[1]!.loadout.front, null);
      r.range("the overflow went to the car's HP (armour scales it)", MAXHP - hp(d, 1), overflow * 0.5, overflow * 1.5 + 0.01);
      r.ok("and a little part damage", Object.values(d.snapshot().racers[1]!.damage).some((x) => x > 0));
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
    r.ok("control: the Seeker hurts the car", control.lost > TUNING.damage.missileDamage * 0.5, control.lost.toFixed(2), `> ${TUNING.damage.missileDamage * 0.5}`);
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
      r.range("the guard took the damage", d.snapshot().racers[1]!.loadout.rear?.hp ?? -1, D.items.rearguard.shield.hp - TUNING.damage.missileDamage - 0.01, D.items.rearguard.shield.hp - TUNING.damage.missileDamage + 0.01);
      r.ok("no part damage", Object.values(d.snapshot().racers[1]!.damage).every((x) => x === 0));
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
      r.ok("no part damage", Object.values(d.snapshot().racers[1]!.damage).every((x) => x === 0));
      const guard = d.snapshot().racers[1]!.loadout.rear?.hp ?? -1;
      r.range("the guard lost hits x 0.9", D.items.rearguard.shield.hp - guard, hit * D.gatling.hp * 0.98, hit * D.gatling.hp * 1.02 + 0.05);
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
    r.ok("the parked car takes more with the plate", ram.target > control.target + 3, `${ram.target.toFixed(2)} vs ${control.target.toFixed(2)}`, "control + 3");
    r.ok("the rammer takes less", ram.rammer < control.rammer * 0.5, `${ram.rammer.toFixed(2)} vs ${control.rammer.toFixed(2)}`, "< half of control");
    r.ok("the plate paid for it", ram.plate < D.items.ramplate.shield.hp - 1, ram.plate.toFixed(2), `< ${D.items.ramplate.shield.hp - 1}`);
    r.ok("the parked car is shoved harder", ram.targetSpeed > control.targetSpeed + 0.5, `${ram.targetSpeed.toFixed(2)} vs ${control.targetSpeed.toFixed(2)}`, "control + 0.5");
    r.ok("nobody is wrecked", !ram.rammerWrecked && ram.target < MAXHP);
  });

  // Every missile item fired in one scene, twice from a fresh session: identical end state.
  await run("weapons:determinismAll", async (r) => {
    const once = (): Promise<string> =>
      withScene(ctx, 5, ({ d, place }) => {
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
        for (const i of [0, 1, 2, 3]) d.pressUseItem(i, "primary");
        d.pressUseItem(2, "secondary");
        d.advance(0.4);
        for (const i of [0, 1, 3]) d.pressUseItem(i, "primary");
        d.advance(4);
        return fingerprint(d, 5);
      });
    const a = await once();
    const b = await once();
    r.ok("two runs end in the same state", a === b, a === b ? "same" : "different", "same");
    r.ok("something happened (a hit or a change of loadout)", /,[1-9]\d*,/.test(a) || a.includes("-1"));
  });

  return results;
}
