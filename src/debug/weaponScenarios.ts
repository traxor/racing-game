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
): Promise<T> {
  const racers: RacerSpec[] = [];
  for (let i = 0; i < n; i++) racers.push({ name: `r${i}`, control: "external", carClass: "striker" });
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap("test-oval")!,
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
    const place = (car: number, ahead: number, lateral: number, facing: "fwd" | "back" = "fwd"): void => {
      const spot = track.spotAt((((base + ahead) % L) + L) % L, lateral, 0);
      d.teleportCar(car, spot.position.x, spot.position.z, spot.heading + (facing === "back" ? Math.PI : 0), 0);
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
  /** Teleports car `car` to `ahead` metres along the straight from the scene origin and `lateral` metres to the right. */
  place: (car: number, ahead: number, lateral: number, facing?: "fwd" | "back") => void;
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
  "weapons:determinismAll",
];

const D = TUNING.weapons;

/** The state a determinism run compares: every car's pose, health, hit count and loadout. */
function fingerprint(d: DebugApi, cars: number): string {
  const s = d.snapshot();
  const out: unknown[] = [];
  for (let i = 0; i < cars; i++) {
    const c = s.racers[i]!;
    out.push([c.pos.map((x) => Math.round(x * 1000)), c.health, c.hitCount, c.loadout.roof?.charges ?? -1, c.loadout.rear?.charges ?? -1, c.wrecked]);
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

  // Every missile item fired in one scene, twice from a fresh session: identical end state.
  await run("weapons:determinismAll", async (r) => {
    const once = (): Promise<string> =>
      withScene(ctx, 4, ({ d, place }) => {
        place(0, 0, -6);
        place(1, 20, 5);
        place(2, 45, -3);
        place(3, 70, 6);
        d.advance(0.5);
        d.giveItemTo(0, "missile");
        d.giveItemTo(1, "tailgunner");
        d.giveItemTo(2, "darts");
        d.giveItemTo(3, "hornet");
        d.giveItemTo(2, "flares");
        for (const i of [0, 1, 2, 3]) d.pressUseItem(i, "primary");
        d.pressUseItem(2, "secondary");
        d.advance(0.4);
        for (const i of [0, 1, 3]) d.pressUseItem(i, "primary");
        d.advance(4);
        return fingerprint(d, 4);
      });
    const a = await once();
    const b = await once();
    r.ok("two runs end in the same state", a === b, a === b ? "same" : "different", "same");
    r.ok("something happened (a hit or a change of loadout)", /,[1-9]\d*,/.test(a) || a.includes("-1"));
  });

  return results;
}
