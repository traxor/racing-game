// Repair kit scenarios ("repair: ..." in npm run sim): a car driven through the test oval's repair kit (the finish
// straight, MapDefinition.repairKits). Headless and deterministic: fixed ticks, external racers, no clock.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { DebugApi } from "../types";
import type { Check, ScenarioResult } from "./scenarios";

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

class Rec {
  readonly checks: Check[] = [];
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
  equal<T>(name: string, value: T, expected: T): void {
    this.checks.push({ name, ok: value === expected, value: String(value), expect: String(expected) });
  }
}

export const REPAIR_SCENARIO_NAMES = [
  "repair:damagedCarFullyRepaired",
  "repair:kitRespawns",
  "repair:fullHpDrivesThrough",
  "repair:wreckedCannotTake",
  "repair:hurtInsideTakesIt",
];

const MAXHP = TUNING.damage.maxHealth;

/** One car on the test oval; `placeBefore(m, speed)` puts it `m` metres before the kit (on its lateral) heading along the road. */
async function withKit<T>(
  ctx: Ctx,
  fn: (s: { session: RaceSession; d: DebugApi; placeBefore: (m: number, speed?: number) => void }) => T | Promise<T>,
): Promise<T> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap("test-oval")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: "r0", control: "external", carClass: "striker" }],
  });
  try {
    const d = session.debug;
    d.reset({ laps: 3 });
    const kit = getMap("test-oval")!.repairKits![0]!;
    const L = session.track.length;
    const placeBefore = (m: number, speed = 0): void => {
      const spot = session.track.spotAt((((kit.distance - m) % L) + L) % L, kit.lateral, 0);
      d.teleportCar(0, spot.position.x, spot.position.z, spot.heading, speed);
    };
    // the map's parked dummies are out of the way
    return await fn({ session, d, placeBefore });
  } finally {
    session.dispose();
  }
}

const kitActive = (d: DebugApi): boolean => d.snapshot().repairKits[0]!.active;
const partsSum = (d: DebugApi): number => Object.values(d.snapshot().racers[0]!.damage).reduce((a, b) => a + b, 0);

/** Runs the repair scenarios whose names match `filter`. */
export async function runRepairScenarios(ctx: Ctx, filter?: string): Promise<ScenarioResult[]> {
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

  // A hurt car (HP and every part) drives through: full HP, no part damage, the kit is gone; loadout and oil untouched.
  await run("repair:damagedCarFullyRepaired", async (r) => {
    await withKit(ctx, ({ d, placeBefore }) => {
      r.equal("the map has one repair kit on the oval", d.snapshot().repairKits.length, 1);
      r.ok("the kit starts active", kitActive(d));
      placeBefore(30, 20);
      d.advance(0.1);
      d.giveItemTo(0, "darts");
      d.setCarHealth(0, 35);
      d.setCarDamage(0, "all", 60);
      d.setCarDamage(0, "engine", 70);
      const before = d.snapshot().racers[0]!;
      r.ok("setup: HP 35, parts damaged", before.health < 36 && partsSum(d) > 300, `${before.health} / ${partsSum(d)}`);
      d.advance(3);
      const after = d.snapshot().racers[0]!;
      r.equal("full HP", after.health, MAXHP);
      r.equal("every part at 0", partsSum(d), 0);
      r.ok("the car is not wrecked", !after.wrecked);
      r.ok("the kit is gone", !kitActive(d));
      r.equal("the roof item is kept", after.loadout.roof?.id, "darts");
    });
  });

  // A taken kit is back after respawnS (45 s), not before.
  await run("repair:kitRespawns", async (r) => {
    await withKit(ctx, ({ d, placeBefore }) => {
      placeBefore(30, 20);
      d.advance(0.1);
      d.setCarHealth(0, 50);
      d.advance(3);
      r.ok("taken", !kitActive(d));
      d.advance(TUNING.repair.respawnS - 8);
      r.ok("still gone shortly before the respawn time", !kitActive(d));
      d.advance(8);
      r.ok("back after the respawn time", kitActive(d));
    });
  });

  // A car with full HP and no part damage drives through and the kit stays.
  await run("repair:fullHpDrivesThrough", async (r) => {
    await withKit(ctx, ({ d, placeBefore }) => {
      placeBefore(30, 20);
      d.advance(3);
      r.equal("health unchanged", d.snapshot().racers[0]!.health, MAXHP);
      r.ok("the kit is still there", kitActive(d));
    });
  });

  // A wrecked car cannot take it.
  await run("repair:wreckedCannotTake", async (r) => {
    await withKit(ctx, ({ d, placeBefore }) => {
      placeBefore(0, 0); // on the kit, at rest
      d.advance(0.3);
      d.setCarHealth(0, 0);
      d.advance(0.3);
      r.ok("wrecked", d.snapshot().racers[0]!.wrecked);
      r.ok("the kit is still there", kitActive(d));
      r.equal("health stays 0", d.snapshot().racers[0]!.health, 0);
    });
  });

  // Hurt while already inside the kit's volume: the kit takes effect on the next tick (a car that sat in it at full HP).
  await run("repair:hurtInsideTakesIt", async (r) => {
    await withKit(ctx, ({ d, placeBefore }) => {
      placeBefore(0, 0);
      d.advance(0.3);
      r.ok("full HP at rest in the volume: the kit stays", kitActive(d));
      d.setCarDamage(0, "rl", 40);
      d.advance(0.2);
      r.ok("the kit was taken", !kitActive(d));
      r.equal("the part is repaired", partsSum(d), 0);
    });
  });

  return results;
}
