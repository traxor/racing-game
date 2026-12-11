// Smoke scenarios ("smoke: ..." in npm run sim): the Smoke item (weapons/smokeItem.ts) and the concealment volumes
// (weapons/concealment.ts) in a real headless session on the test oval's main straight: a tap and a hold, a Seeker losing
// its lock, the lock refusal, the gatling's auto-aim, and the bots (they use smoke against a missile, read cars through
// smoke late or not at all, and slow for fresh smoke). Deterministic: fixed ticks, no clock.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import type { BotDifficulty } from "../ai/types";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { DebugApi, RacerSpec } from "../types";
import { missileLockTarget } from "../weapons/locks";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;
const S = TUNING.weapons.smoke;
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

interface Scene {
  session: RaceSession;
  d: DebugApi;
  /** Teleports car `car` to `ahead` metres along the straight from the scene origin and `lateral` metres to the right. */
  place: (car: number, ahead: number, lateral: number, speed?: number) => void;
  /** The scene's origin arc (m) on the main straight. */
  base: number;
}

async function withScene<T>(
  ctx: Ctx,
  racers: RacerSpec[],
  fn: (s: Scene) => T | Promise<T>,
  mapId = "test-oval",
): Promise<T> {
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
    const base = 30;
    const place = (car: number, ahead: number, lateral: number, speed = 0): void => {
      const spot = track.spotAt((((base + ahead) % L) + L) % L, lateral, 0);
      d.teleportCar(car, spot.position.x, spot.position.z, spot.heading, speed);
    };
    const nd = session.cars.length - session.racers.length;
    for (let i = 0; i < nd; i++) place(session.racers.length + i, -160 - 40 * i, 3);
    return await fn({ session, d, place, base });
  } finally {
    session.dispose();
  }
}

const external = (n: number): RacerSpec[] =>
  Array.from({ length: n }, (_, i) => ({ name: `r${i}`, control: "external" as const, carClass: "striker" as const }));

const hits = (d: DebugApi, car: number): number => {
  const s = d.snapshot();
  return (s.racers[car] ?? s.dummies[car - s.racers.length]!).hitCount;
};
const hp = (d: DebugApi, car: number): number => {
  const s = d.snapshot();
  return (s.racers[car] ?? s.dummies[car - s.racers.length]!).health;
};

export const SMOKE_SCENARIO_NAMES = [
  "smoke: a tap drops a burst behind the car",
  "smoke: hold lays a trail, burns fuel and stops on release",
  "smoke: a Seeker loses its lock when the target drops smoke",
  "smoke: a cloud on the target means no lock",
  "smoke: the gatling's auto-aim skips a hidden car",
  "smoke: a bot drops smoke against a missile (expert)",
  "smoke: a bot drops smoke against a missile (hard)",
  "smoke: a bot reads a car behind dense smoke as unseen",
  "smoke: a bot slows into fresh smoke",
  "smoke: determinism",
];

/** Runs the smoke scenarios whose names match `filter`. */
export async function runSmokeScenarios(ctx: Ctx, filter?: string): Promise<ScenarioResult[]> {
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

  // Tap Secondary: one burst cloud behind the car for 15 of the 30 fuel; the second tap empties the slot; the cloud expires.
  await run("smoke: a tap drops a burst behind the car", async (r) => {
    await withScene(ctx, external(1), ({ d, place, session }) => {
      place(0, 0, 0, 0);
      d.advance(0.3);
      d.giveItemTo(0, "smoke");
      const car = session.racers[0]!;
      const fuel = (): number => session.racers[0]!.loadout.rear?.charges ?? 0;
      r.equal("a pickup is 30 fuel", fuel(), TUNING.weapons.items.smoke.charges);
      d.pressUseItem(0, "secondary");
      d.advance(S.growS + 0.3);
      const cc = session.concealment;
      r.equal("one volume", cc.count, 1);
      r.equal("the tap cost one burst of fuel", fuel(), TUNING.weapons.items.smoke.charges - S.burstFuel);
      const v = cc.list.find((x) => x.active)!;
      const behind = (v.x - car.position.x) * car.forward.x + (v.z - car.position.z) * car.forward.z;
      r.range("the cloud centre sits behind the car (m)", behind, -S.dropBackM - 4, -S.dropBackM * 0.6);
      r.equal("it is a burst, owned by the dropper", [v.puff, v.owner].join(), "false,0");
      r.range("the cloud centre is dense", cc.densityAt(v.x, v.y, v.z), 0.95, 1);
      r.ok("the dropper's own car is not in the core", cc.densityAt(car.position.x, car.position.y, car.position.z) < 1);
      d.pressUseItem(0, "secondary");
      d.advance(0.3);
      r.equal("the second tap is the second burst and the slot clears", [cc.count, d.snapshot().racers[0]!.loadout.rear === null].join(), "2,true");
      d.advance(S.burstTtlS + 1);
      r.equal("both clouds expire", cc.count, 0);
    });
  });

  // Hold Secondary while driving: a burst, then a puff every puffEveryS once past the delay; release keeps the fuel.
  await run("smoke: hold lays a trail, burns fuel and stops on release", async (r) => {
    await withScene(ctx, external(1), ({ d, place, session }) => {
      place(0, 0, 0, 20);
      d.giveItemTo(0, "smoke");
      const fuel = (): number => session.racers[0]!.loadout.rear?.charges ?? 0;
      const cc = session.concealment;
      d.setRacerInput(0, { throttle: 0.6, useSecondary: true });
      d.advance(1.2);
      const puffs = cc.list.filter((v) => v.active && v.puff);
      r.range("puffs laid in 1.2 s (after the burst and the delay)", puffs.length, 3, 5);
      r.equal("one burst first", cc.list.filter((v) => v.active && !v.puff).length, 1);
      const xs = puffs.map((p) => p.x).sort((a, b) => a - b);
      const zs = puffs.map((p) => p.z).sort((a, b) => a - b);
      const spread = Math.hypot(xs[xs.length - 1]! - xs[0]!, zs[zs.length - 1]! - zs[0]!);
      r.range("the puffs are spread along the road (m)", spread, 8, 40);
      const expect = TUNING.weapons.items.smoke.charges - S.burstFuel - (1.2 - S.holdDelayS) * S.trailFuelPerS;
      r.range("fuel burned: the burst and the trail", fuel(), expect - 0.5, expect + 0.5);
      d.setRacerInput(0, { throttle: 0.6 });
      const kept = fuel();
      const spawned = cc.spawned;
      d.advance(1);
      r.equal("released: the fuel is kept", fuel(), kept);
      r.equal("released: no more clouds", cc.spawned, spawned);
      d.setRacerInput(0, { throttle: 0.6, useSecondary: true });
      d.advance(3);
      r.equal("held to the end: the slot clears", d.snapshot().racers[0]!.loadout.rear, null);
    });
  });

  // A Seeker in flight at a target 25 degrees off the nose: the target taps smoke and the lock is lost; without it the Seeker hits.
  await run("smoke: a Seeker loses its lock when the target drops smoke", async (r) => {
    const setup = (s: Scene): void => {
      s.place(0, 0, 0);
      s.place(1, 75, 34);
      s.d.advance(0.5);
      s.d.giveItemTo(0, "missile");
      s.d.giveItemTo(1, "smoke");
    };
    await withScene(ctx, external(2), (s) => {
      setup(s);
      const { d, session } = s;
      d.pressUseItem(0, "primary");
      d.advance(2 * DT);
      r.equal("control: the missile has the target", session.liveMissiles()[0]?.targetCar === session.racers[1], true);
      d.advance(TUNING.missile.lifetime + 1);
      r.equal("control: without smoke the Seeker hits", hits(d, 1), 1);
    });
    await withScene(ctx, external(2), (s) => {
      setup(s);
      const { d, session } = s;
      d.pressUseItem(0, "primary");
      d.advance(2 * DT);
      r.equal("the missile has the target", session.liveMissiles()[0]?.targetCar === session.racers[1], true);
      d.pressUseItem(1, "secondary");
      let lostAt = -1;
      for (let t = 0; t < 4 * 60; t++) {
        d.advance(DT);
        const m = session.liveMissiles()[0];
        if (m && m.targetCar === null && lostAt < 0) lostAt = t;
      }
      r.ok("the lock is lost while the target sits in the smoke", lostAt >= 0, String(lostAt), ">= 0");
      d.advance(TUNING.missile.lifetime + 1);
      r.equal("the Seeker missed", hits(d, 1), 0);
      r.equal("the target is unharmed", hp(d, 1), MAXHP);
      r.equal("weapons cleaned up", d.snapshot().weapons, 0);
    });
  });

  // A cloud over the target: the lock query refuses it, and a fired Seeker flies without a target.
  await run("smoke: a cloud on the target means no lock", async (r) => {
    await withScene(ctx, external(2), ({ d, place, session }) => {
      place(0, 0, 0);
      place(1, 70, 0);
      d.advance(0.5);
      d.giveItemTo(0, "missile");
      const shooter = session.racers[0]!;
      r.equal("control: the target is lockable", missileLockTarget(shooter, session.cars, session.concealment), session.racers[1]);
      const t = session.racers[1]!;
      d.smokeAt(t.position.x, t.position.z);
      d.advance(S.growS);
      r.equal("in a cloud: no lock", missileLockTarget(shooter, session.cars, session.concealment), null);
      d.pressUseItem(0, "primary");
      d.advance(2 * DT);
      r.equal("a fired Seeker has no target", session.liveMissiles()[0]?.targetCar ?? null, null);
    });
  });

  // The gatling's turret picks the nearest visible car in its cone; one inside a cloud is skipped.
  await run("smoke: the gatling's auto-aim skips a hidden car", async (r) => {
    await withScene(ctx, external(2), ({ d, place, session }) => {
      place(0, 0, 0);
      place(1, 50, 9); // about 10 degrees off the nose
      d.advance(0.5);
      d.giveItemTo(0, "gatling");
      d.setRacerInput(0, { useItem: true });
      d.advance(0.6);
      r.equal("control: the turret aims at the car", session.racers[0]!.gun.target, 1);
      const t = session.racers[1]!;
      d.smokeAt(t.position.x, t.position.z);
      d.advance(S.growS + 0.2);
      r.equal("in a cloud: the turret has no target", session.racers[0]!.gun.target, -1);
      d.setRacerInput(0, null);
    });
  });

  // A bot with Smoke and a Seeker 90 m behind it: it taps Secondary, drops a cloud and the Seeker misses.
  for (const diff of ["hard", "expert"] as BotDifficulty[]) {
    await run(`smoke: a bot drops smoke against a missile (${diff})`, async (r) => {
      await withScene(
        ctx,
        [
          { name: "defender", control: "ai", carClass: "striker", ai: { difficulty: diff } },
          { name: "shooter", control: "external", carClass: "striker" },
        ],
        ({ d, place, session }) => {
          const track = session.track;
          const L = track.length;
          const bot = session.botOf(0)!;
          place(0, 120, 0, 25);
          place(1, 30, 0, 25);
          d.advance(1);
          const arc = track.nearest(session.racers[0]!.position).progress * L;
          const spot = track.spotAt((((arc - 90) % L) + L) % L, 0, 0);
          d.teleportCar(1, spot.position.x, spot.position.z, spot.heading, 25); // 90 m behind the defender
          d.giveItemTo(0, "smoke");
          d.giveItemTo(1, "missile");
          d.pressUseItem(1, "primary");
          let lost = false;
          for (let t = 0; t < 6 * 60; t++) {
            d.advance(DT);
            const m = session.liveMissiles()[0];
            if (m && m.launchedWithLock && m.targetCar === null) lost = true;
          }
          r.range("smoke presses", bot.combat.counts.smoke, 1, 2);
          r.ok("the cloud was dropped (the item is used)", (session.racers[0]!.loadout.rear?.charges ?? 0) < 30);
          r.ok("the Seeker lost its lock", lost);
          r.equal("the defender was not hit", hits(d, 0), 0);
        },
      );
    });
  }

  // A bot with a stopped car in its lane 45 m ahead: it perceives it; with a dense cloud between them it does not (until it is close).
  await run("smoke: a bot reads a car behind dense smoke as unseen", async (r) => {
    await withScene(
      ctx,
      [
        { name: "bot", control: "ai", carClass: "striker", ai: { difficulty: "hard" } },
        { name: "idle", control: "external", carClass: "striker" },
      ],
      ({ d, place, session }) => {
        const bot = session.botOf(0)!;
        place(0, 0, 0, 25);
        place(1, 60, 0, 0);
        d.advance(0.5);
        const seen = (): number => bot.tactic.perceivedCars;
        r.ok("control: the car ahead is perceived", seen() >= 1, String(seen()), ">= 1");
        // the cloud midway on the line between the two (the bot has moved a little: put it where they meet)
        const a = session.racers[0]!.position;
        const b = session.racers[1]!.position;
        d.smokeAt((a.x + b.x) / 2, (a.z + b.z) / 2, S.burstRadiusM);
        d.advance(S.growS + 0.15);
        // keep the bot where it was: teleport again to the same relative spot at the same speed, then read
        place(0, 0, 0, 25);
        d.advance(0.1);
        const a2 = session.racers[0]!.position;
        const b2 = session.racers[1]!.position;
        const dist = Math.hypot(b2.x - a2.x, b2.z - a2.z);
        r.range("the gap the bot sees across (m)", dist, 40, 70);
        r.equal("behind the dense cloud: the car is not perceived", seen(), 0);
      },
    );
  });

  // A bot driving at speed with a fresh cloud across its line ahead: its soft speed cap shows up (and goes again after).
  await run("smoke: a bot slows into fresh smoke", async (r) => {
    await withScene(ctx, [{ name: "bot", control: "ai", carClass: "striker", ai: { difficulty: "hard" } }], ({ d, place, session }) => {
      const bot = session.botOf(0)!;
      place(0, 0, 0, 30);
      d.advance(1.5);
      r.equal("control: no smoke, no cap", bot.combat.smokeCap, Infinity);
      const p = session.racers[0]!.position;
      const f = session.racers[0]!.forward;
      d.smokeAt(p.x + f.x * 18, p.z + f.z * 18);
      d.advance(S.growS + 0.1);
      r.ok("smoke on the way ahead: a finite cap", Number.isFinite(bot.combat.smokeCap), String(bot.combat.smokeCap));
      r.ok(
        "... below the car's speed",
        bot.combat.smokeCap < session.racers[0]!.forwardSpeed + 25 && bot.combat.smokeCap >= TUNING.ai.combat.smokeMinSpeedMs,
        bot.combat.smokeCap.toFixed(1),
      );
      d.advance(S.burstTtlS + 2);
      r.equal("the smoke is gone: the cap is too", bot.combat.smokeCap, Infinity);
    });
  });

  // The same drops and presses twice give the same clouds.
  await run("smoke: determinism", async (r) => {
    const once = async (): Promise<string> =>
      withScene(ctx, external(2), ({ d, place, session }) => {
        place(0, 0, 0, 20);
        place(1, 40, 0, 20);
        d.giveItemTo(0, "smoke");
        d.giveItemTo(1, "smoke");
        d.setRacerInput(0, { throttle: 0.5, useSecondary: true });
        d.setRacerInput(1, { throttle: 0.5 });
        d.advance(0.5);
        d.pressUseItem(1, "secondary");
        d.advance(2);
        return session.concealment.list
          .filter((v) => v.active)
          .map((v) => [v.owner, v.x.toFixed(6), v.z.toFixed(6), v.age.toFixed(4), v.puff].join(":"))
          .join("|");
      });
    const a = await once();
    const b = await once();
    r.ok("two runs give identical volumes", a === b && a.length > 0, a === b ? "same" : "different", "same");
  });

  return results;
}
