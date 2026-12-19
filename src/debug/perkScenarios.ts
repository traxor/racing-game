// Car perk scenarios ("perks: ..." in npm run sim, docs/PLAN-v37-cars-and-customization.md "Perks"): each perk in a real
// headless session, next to a Striker (or the class without the perk) that must keep the base number. The pure maths are in
// `unit: car perks`. Headless and deterministic: fixed ticks, external racers, no clock.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { DebugApi, InputState, RacerSpec } from "../types";
import type { CarClassId } from "../vehicle/CarClass";
import { resolveCarSpec } from "../vehicle/CarClass";
import { loadoutAbsorb } from "../weapons/loadout";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;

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

export const PERK_SCENARIO_NAMES = [
  "perks: courier gatling rounds and hornet swarm (a striker keeps 80 and 6)",
  "perks: bulwark rear guard blocks 80 HP (a striker 60)",
  "perks: wasp flares and smoke, striker boost fuel",
  "perks: lance wreck respawn is protected for 3 s (a striker 2 s)",
  "perks: hauler drops 2 mines (a striker 1)",
  "perks: interceptor takedown repairs 25 HP per credited wreck (a striker does not)",
  "perks: torque clean drift exit pushes (and a short slide, a spin or a swap does not)",
];

const hp = (d: DebugApi, car: number): number => d.snapshot().racers[car]!.health;

async function withScene(
  ctx: Ctx,
  classes: CarClassId[],
  fn: (s: {
    session: RaceSession;
    d: DebugApi;
    place: (car: number, ahead: number, lateral?: number, facing?: "fwd" | "back") => void;
  }) => void | Promise<void>,
): Promise<void> {
  const racers: RacerSpec[] = classes.map((c, i) => ({ name: `r${i}`, control: "external", carClass: c }));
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
    while (d.snapshot().phase !== "racing") d.advance(DT);
    const place = (car: number, ahead: number, lateral = 0, facing: "fwd" | "back" = "fwd"): void => {
      const spot = track.spotAt((((30 + ahead) % L) + L) % L, lateral, 0);
      d.teleportCar(car, spot.position.x, spot.position.z, spot.heading + (facing === "back" ? Math.PI : 0), 0);
    };
    const nd = session.cars.length - session.racers.length;
    for (let i = 0; i < nd; i++) place(session.racers.length + i, -160 - 40 * i, 3);
    await fn({ session, d, place });
  } finally {
    session.dispose();
  }
}

// ---------------------------------------------------------------------------------------------------------- Torque drift exit

interface Sample {
  t: number;
  kmh: number;
  pushLeft: number;
  heldTime: number;
}

const FULL: Partial<InputState> = { throttle: 1, steer: 1, drift: true };
const RELEASE: Partial<InputState> = { throttle: 1, steer: 0, drift: false };

/** The measured Torque push: the same slide with / without the push (cancelled every tick) and what the state machine saw. */
export interface TorqueRun {
  withKmh: number;
  withoutKmh: number;
  maxKmh: number;
  pushSeen: boolean;
  /** The largest speed lead over the run without the push (km/h), and the lead when the car is 1 s past the exit. */
  peakGain: number;
}

function driftRun(
  d: DebugApi,
  startKmh: number,
  holdS: number,
  totalS: number,
  cancelPush: boolean,
  extra?: (t: number) => Partial<InputState> | null,
): { samples: Sample[] } {
  d.reset();
  d.teleport(-40, -110, 0, startKmh / 3.6);
  const out: Sample[] = [];
  const n = Math.round(totalS / DT);
  for (let i = 0; i < n; i++) {
    const t = i * DT;
    const input = extra?.(t) ?? (t < holdS ? FULL : RELEASE);
    d.setInput(input);
    const snap = d.advance(DT);
    const st = d.carState(0).vehicle;
    if (cancelPush && (st.pushLeft ?? 0) > 0) {
      const s = d.carState(0);
      s.vehicle.pushLeft = 0;
      d.setCarState(0, s);
    }
    out.push({
      t: (i + 1) * DT,
      kmh: snap.player.speedKmh,
      pushLeft: st.pushLeft ?? 0,
      heldTime: st.driftHeldTime ?? 0,
    });
  }
  d.setInput(null);
  return { samples: out };
}

export async function measureTorque(ctx: Ctx, startKmh: number, holdS: number, secs: number): Promise<TorqueRun> {
  let res!: TorqueRun;
  await withScene(ctx, ["torque"], ({ d }) => {
    const a = driftRun(d, startKmh, holdS, secs, false);
    const b = driftRun(d, startKmh, holdS, secs, true);
    res = {
      withKmh: a.samples[a.samples.length - 1]!.kmh,
      withoutKmh: b.samples[b.samples.length - 1]!.kmh,
      maxKmh: Math.max(...a.samples.map((s) => s.kmh)),
      pushSeen: a.samples.some((s) => s.pushLeft > 0),
      peakGain: Math.max(...a.samples.map((s, i) => s.kmh - b.samples[i]!.kmh)),
    };
  });
  return res;
}

export async function runPerkScenarios(ctx: Ctx, filter?: string, verbose = false): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  const results: ScenarioResult[] = [];
  const log = (m: string): void => {
    if (verbose) console.log(m);
  };
  const run = async (name: string, fn: (r: Rec) => Promise<void>): Promise<void> => {
    if (!want(name)) return;
    const rec = new Rec();
    let error: string | undefined;
    try {
      await fn(rec);
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    }
    results.push({
      name,
      ok: !error && rec.checks.length > 0 && rec.checks.every((c) => c.ok),
      checks: rec.checks,
      error,
    });
  };

  // Courier: Gatling 104 rounds (80), Hornet 7 micro-missiles (6).
  await run(PERK_SCENARIO_NAMES[0]!, async (r) => {
    await withScene(ctx, ["courier", "striker"], ({ d, place }) => {
      place(0, 0, -6);
      place(1, 0, 6);
      d.giveItemTo(0, "gatling");
      d.giveItemTo(1, "gatling");
      r.equal("courier mounts 104 gatling rounds", d.snapshot().racers[0]!.loadout.roof?.charges, 104);
      r.equal("striker mounts 80 gatling rounds", d.snapshot().racers[1]!.loadout.roof?.charges, 80);
      for (const c of [0, 1]) {
        d.giveItemTo(c, "hornet");
        let peak = 0;
        d.pressUseItem(c, "primary");
        for (let t = 0; t < 1.2; t += DT) {
          d.advance(DT);
          peak = Math.max(peak, d.snapshot().weapons);
        }
        // the swarm itself is one weapon until it has launched the last rocket; the rockets are weapons too
        log(`  car ${c}: peak live weapons ${peak}`);
        r.ok(`car ${c}: the press spent the hornet`, d.snapshot().racers[c]!.loadout.roof === null);
        r.equal(`car ${c}: hornet rockets launched in one salvo`, peak, c === 0 ? 7 : 6);
        d.advance(TUNING.weapons.hornet.lifetime + 1);
      }
    });
  });

  // Bulwark: the Rear guard has 80 HP (Striker 60): a 100 HP hit from behind leaves 20 / 40 for the car.
  await run(PERK_SCENARIO_NAMES[1]!, async (r) => {
    await withScene(ctx, ["bulwark", "striker"], ({ d, session }) => {
      for (const [c, hpFull] of [
        [0, 80],
        [1, 60],
      ] as const) {
        d.giveItemTo(c, "rearguard");
        r.equal(`car ${c}: shield hit points`, d.snapshot().racers[c]!.loadout.rear?.hp, hpFull);
        const left = loadoutAbsorb(session.cars[c]!.loadout, 180, 100);
        r.equal(`car ${c}: a 100 HP hit from behind leaves`, left, 100 - hpFull);
      }
    });
  });

  // Wasp: Flares 3 (2), Smoke 45 fuel / cap 60 (30 / 45); Striker: Boost 36 / cap 54 (30 / 45).
  await run(PERK_SCENARIO_NAMES[2]!, async (r) => {
    await withScene(ctx, ["wasp", "striker"], ({ d }) => {
      const rear = (c: number): { charges: number } | null => d.snapshot().racers[c]!.loadout.rear;
      d.giveItemTo(0, "flares");
      d.giveItemTo(1, "flares");
      r.equal("wasp mounts 3 flares", rear(0)?.charges, 3);
      r.equal("striker mounts 2 flares", rear(1)?.charges, 2);
      d.giveItemTo(0, "smoke");
      d.giveItemTo(1, "smoke");
      r.equal("wasp smoke fuel", rear(0)?.charges, 45);
      r.equal("striker smoke fuel", rear(1)?.charges, 30);
      d.giveItemTo(0, "boost");
      d.giveItemTo(1, "boost");
      r.equal("wasp boost fuel (no perk)", rear(0)?.charges, 30);
      r.equal("striker boost fuel +20%", rear(1)?.charges, 36);
    });
  });

  // Lance: 3 s of spawn protection after a wreck respawn, Striker 2 s.
  await run(PERK_SCENARIO_NAMES[3]!, async (r) => {
    await withScene(ctx, ["lance", "striker"], ({ d, place }) => {
      place(0, 0, -6);
      place(1, 0, 6);
      d.advance(0.5);
      d.setCarHealth(0, 0);
      d.setCarHealth(1, 0);
      let back0 = -1;
      let back1 = -1;
      for (let t = 0; t < 6 && (back0 < 0 || back1 < 0); t += DT) {
        d.advance(DT);
        const s = d.snapshot().racers;
        if (back0 < 0 && !s[0]!.wrecked && t > 0.5) back0 = t;
        if (back1 < 0 && !s[1]!.wrecked && t > 0.5) back1 = t;
      }
      r.ok("both respawned", back0 > 0 && back1 > 0);
      const prot = (c: number): number => d.carState(c).hp.protectLeft ?? 0;
      r.range("lance protection left right after the respawn", prot(0), 2.8, 3.0);
      r.range("striker protection left right after the respawn", prot(1), 1.8, 2.0);
      d.advance(2.2);
      r.ok("lance is still protected after 2.2 s", prot(0) > 0.5);
      r.ok("striker protection has ended after 2.2 s", prot(1) === 0);
      d.advance(1.0);
      r.ok("lance protection ends after 3 s", prot(0) === 0);
    });
  });

  // Hauler: a Mine has 2 charges (Striker 1): two drops from one pickup.
  await run(PERK_SCENARIO_NAMES[4]!, async (r) => {
    await withScene(ctx, ["hauler", "striker"], ({ d, place, session }) => {
      place(0, 0, -6);
      place(1, 0, 6);
      d.advance(0.5);
      for (const id of ["mine", "oil", "spikes", "barrier"] as const) {
        d.giveItemTo(0, id);
        d.giveItemTo(1, id);
        r.equal(`hauler ${id} charges`, d.snapshot().racers[0]!.loadout.rear?.charges, 2);
        r.equal(`striker ${id} charges`, d.snapshot().racers[1]!.loadout.rear?.charges, 1);
      }
      d.giveItemTo(0, "mine");
      d.giveItemTo(1, "mine");
      const mines = (): number => session.hazards.list.filter((h) => h.kind === "mine").length;
      for (const [c, drops] of [
        [0, 2],
        [1, 1],
      ] as const) {
        const m0 = mines();
        for (let k = 0; k < drops; k++) {
          d.pressUseItem(c, "secondary");
          d.advance(1);
        }
        r.equal(`car ${c}: mines dropped`, mines() - m0, drops);
        r.ok(`car ${c}: rear mount empty after ${drops} drops`, d.snapshot().racers[c]!.loadout.rear === null);
      }
    });
  });

  // Interceptor: a wreck it is credited with repairs 25 HP, capped at the class max; a Striker's does not.
  await run(PERK_SCENARIO_NAMES[5]!, async (r) => {
    await withScene(ctx, ["interceptor", "striker", "striker", "striker"], ({ d, place }) => {
      const max = resolveCarSpec("interceptor").damage.maxHealth;
      place(0, 0, 0);
      place(1, 30, 0);
      place(2, 0, 0); // placed again below for the Striker's test
      place(3, 30, 0);
      place(2, -60, 0);
      place(3, -30, 0);
      d.advance(0.3);
      // interceptor at 60 HP shoots a 5 HP Striker 30 m ahead
      d.setCarHealth(0, 60);
      d.setCarHealth(1, 5);
      d.giveItemTo(0, "missile");
      d.pressUseItem(0, "primary");
      let wrecked = false;
      for (let t = 0; t < 3; t += DT) {
        d.advance(DT);
        if (d.snapshot().racers[1]!.wrecked) wrecked = true;
      }
      r.ok("the victim was wrecked", wrecked);
      const kills = d.killFeed().kills;
      r.ok(
        "the kill is credited to the interceptor",
        kills.some((k) => k.victim === 1 && k.killer === 0),
      );
      r.range("interceptor HP after the takedown (60 + 25)", hp(d, 0), 84.9, 85.1);
      // cap: from near max
      d.setCarHealth(0, max - 10);
      d.setCarHealth(3, 5);
      place(0, -30, 0);
      place(3, 0, 0);
      d.giveItemTo(0, "missile");
      d.pressUseItem(0, "primary");
      d.advance(3);
      r.range("capped at the class max", hp(d, 0), max - 0.01, max + 0.01);
      // a wrecked killer gets nothing: wreck the interceptor and the victim in the same blast window is not scripted; the rule is
      // checked in unit: car perks (takedown ignores a wrecked car through Car.healBy)
      // a Striker doing the same gets nothing
      place(2, -60, 0);
      place(3, -30, 0);
      d.setCarHealth(3, 60);
      d.setCarHealth(1, 5);
      place(1, -30, 4);
      d.setCarHealth(2, 70);
      d.giveItemTo(2, "missile");
      place(2, -90, 4);
      d.pressUseItem(2, "primary");
      let w2 = false;
      for (let t = 0; t < 3; t += DT) {
        d.advance(DT);
        if (d.snapshot().racers[1]!.wrecked) w2 = true;
      }
      r.ok("the striker's victim was wrecked", w2);
      r.ok(
        "the kill is credited to the striker",
        d.killFeed().kills.some((k) => k.victim === 1 && k.killer === 2),
      );
      r.range("striker HP unchanged by its wreck", hp(d, 2), 69.9, 70.1);
    });
  });

  // Torque: a slide held 1.5 s and released pushes on the exit; a short slide does not.
  await run(PERK_SCENARIO_NAMES[6]!, async (r) => {
    const maxKmh = resolveCarSpec("torque").maxSpeedKmh;
    for (const kmh of [100, 140]) {
      const m = await measureTorque(ctx, kmh, 1.5, 3.2);
      log(
        `  torque ${kmh}: with ${m.withKmh.toFixed(1)} without ${m.withoutKmh.toFixed(1)} peak ${m.maxKmh.toFixed(1)} peak gain ${m.peakGain.toFixed(2)}`,
      );
      r.ok(`${kmh} km/h: the push was applied`, m.pushSeen);
      r.range(`${kmh} km/h: peak speed gain over no push (km/h)`, m.peakGain, 3, 5.5);
      r.ok(`${kmh} km/h: still ahead at 3.2 s`, m.withKmh > m.withoutKmh);
      r.range(`${kmh} km/h: never above maxSpeedKmh (km/h over)`, m.maxKmh - maxKmh, -400, 0.5);
    }
    // a short slide (0.4 s < 0.6 s): no push
    await withScene(ctx, ["torque"], ({ d }) => {
      const a = driftRun(d, 100, 0.4, 2.5, false);
      r.ok("0.4 s slide: no push", !a.samples.some((s) => s.pushLeft > 0));
      // a counter-steer swap: hold right 1 s, then steer left with the button held (the side swaps), release 0.3 s after
      const swap = driftRun(d, 100, 99, 3, false, (t) =>
        t < 1.0 ? FULL : t < 1.9 ? { throttle: 1, steer: -1, drift: true } : RELEASE,
      );
      const pushedAt = swap.samples.find((s) => s.pushLeft > 0);
      r.ok(
        "slide swapped then released: held time restarts at the swap",
        pushedAt === undefined || pushedAt.t > 1.9 + 0.1,
      );
    });
  });

  return results;
}
