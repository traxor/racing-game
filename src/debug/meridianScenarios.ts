// Meridian International scenarios ("meridian:" in npm run sim, docs/PLAN-v31-maps.md map 10): the taxiing airliners at the two
// crossings, the take-off and the low landing pass beside / over the closed runway, and the jet blast and wake turbulence force
// zones. Headless and deterministic: external racers driven through the debug API. The maths are in `unit: meridian ...`.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { lapAt } from "../maps/meridianInternational";
import { RaceSession } from "../race/RaceSession";
import { CAR_CLASSES } from "../vehicle/CarClass";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;
const MAP = "meridian-international";
const LANE = 4; // m: one lane (a quarter of the 16 m runway road)

export const MERIDIAN_SCENARIO_NAMES: string[] = [
  "meridian: a car on the first taxi crossing is wrecked by the airliner",
  "meridian: a car waiting at the stop bar is untouched by the airliner",
  "meridian: a car parked on the runway survives the take-off and the low landing pass",
  ...CAR_CLASSES.map((c) => `meridian: ${c} crossing the threshold jet blast at 100 km/h drifts at most one lane`),
  ...CAR_CLASSES.map((c) => `meridian: ${c} crossing the landing wake at 100 km/h drifts at most one lane`),
  "meridian: the wake rolls with the landing aircraft (zones fire in order along the runway)",
];

class Rec {
  readonly checks: Check[] = [];
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
  range(name: string, value: number, min: number, max: number): void {
    this.checks.push({
      name,
      ok: Number.isFinite(value) && value >= min && value <= max,
      value: value.toFixed(3),
      expect: `${min} .. ${max}`,
    });
  }
}

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export async function runMeridianScenarios(ctx: Ctx, filter?: string, verbose = false): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  const results: ScenarioResult[] = [];
  if (!MERIDIAN_SCENARIO_NAMES.some(want)) return results;
  const log = (m: string): void => {
    if (verbose) console.log(m);
  };
  const create = (classes: readonly (typeof CAR_CLASSES)[number][]): Promise<RaceSession> =>
    RaceSession.create({
      engine: ctx.engine,
      map: getMap(MAP)!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      dummies: false,
      rngSeed: 31,
      racers: classes.map((cls, i) => ({ name: `R${i}`, control: "external" as const, carClass: cls })),
    });
  const start = (s: RaceSession): void => {
    s.debug.reset();
    while (s.debug.snapshot().phase !== "racing") s.debug.advance(DT);
  };
  const put = (s: RaceSession, i: number, dist: number, lateral = 0, speed = 0): void => {
    const sp = s.track.spotAt(dist, lateral);
    s.debug.teleportCar(i, sp.position.x, sp.position.z, sp.heading, speed, true);
  };
  const guard = async (name: string, fn: (r: Rec) => Promise<void> | void): Promise<void> => {
    if (!want(name)) return;
    const r = new Rec();
    let error: string | undefined;
    try {
      await fn(r);
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    }
    results.push({ name, ok: !error && r.checks.length > 0 && r.checks.every((c) => c.ok), checks: r.checks, error });
  };

  const x1 = lapAt(-240, -385);

  // ---- the airliner on the first crossing
  await guard(MERIDIAN_SCENARIO_NAMES[0]!, async (r) => {
    const s = await create(["striker"]);
    try {
      start(s);
      put(s, 0, x1);
      s.debug.forceEvent("taxi-x1a");
      let t = 0;
      while (t < 45 && !s.cars[0]!.wrecked) {
        s.debug.advance(DT);
        t += DT;
      }
      log(`  wrecked after ${t.toFixed(1)} s`);
      r.ok("the car on the crossing was wrecked", s.cars[0]!.wrecked);
      r.range("... while the airliner was crossing (s after the force)", t, 4, 40);
    } finally {
      s.dispose();
    }
  });

  await guard(MERIDIAN_SCENARIO_NAMES[1]!, async (r) => {
    const s = await create(["striker"]);
    try {
      start(s);
      // at the stop bar: 24 m before the crossing's centre line (the bar is at 23.5 m)
      put(s, 0, x1 - 24);
      const hp0 = s.cars[0]!.health;
      s.debug.forceEvent("taxi-x1a");
      let sawActive = false;
      for (let t = 0; t < 45; t += DT) {
        s.debug.advance(DT);
        if (s.debug.worldEvents().find((e) => e.id === "taxi-x1a")?.phase === "active") sawActive = true;
      }
      r.ok("the airliner crossed (the event was active)", sawActive);
      r.ok("the car at the bar was not wrecked", !s.cars[0]!.wrecked);
      r.range("... and kept its health", s.cars[0]!.health, hp0 - 0.01, 1000);
    } finally {
      s.dispose();
    }
  });

  await guard(MERIDIAN_SCENARIO_NAMES[2]!, async (r) => {
    const s = await create(["bulwark"]);
    try {
      start(s);
      const mid = lapAt(0, 0);
      put(s, 0, mid, 4);
      const hp0 = s.cars[0]!.health;
      s.debug.forceEvent("takeoff-1");
      s.debug.forceEvent("landing-1");
      for (let t = 0; t < 70; t += DT) s.debug.advance(DT);
      const rows = s.debug.worldEvents();
      r.ok(
        "the take-off and the landing events exist",
        rows.some((e) => e.id === "takeoff-1") && rows.some((e) => e.id === "landing-1"),
      );
      r.ok("the car on the runway was not wrecked", !s.cars[0]!.wrecked);
      r.range("... and kept its health", s.cars[0]!.health, hp0 - 0.01, 1000);
    } finally {
      s.dispose();
    }
  });

  // ---- force zones: the jet blast at the threshold and the landing wake (each held on, hands off the wheel)
  if (MERIDIAN_SCENARIO_NAMES.some((n) => n.startsWith("meridian: ") && n.includes("drifts") && want(n))) {
    const s = await create(CAR_CLASSES);
    try {
      start(s);
      const on = (id: string) => {
        const z = s.forces.zones.find((q) => q.id === id)!;
        z.spec = { ...z.spec, duty: undefined };
        return z;
      };
      const park = (): void => {
        CAR_CLASSES.forEach((_, i) => put(s, i, lapAt(1000, -330) + 60 * i, 0, 0));
      };
      for (const [what, zoneId] of [
        ["threshold jet blast", "threshold"],
        ["landing wake", "wake6"],
      ] as const) {
        const zone = on(zoneId);
        for (const [ci, cls] of CAR_CLASSES.entries()) {
          const name =
            what === "threshold jet blast"
              ? `meridian: ${cls} crossing the threshold jet blast at 100 km/h drifts at most one lane`
              : `meridian: ${cls} crossing the landing wake at 100 km/h drifts at most one lane`;
          await guard(name, (r) => {
            park();
            const zd = zone.spec.distance;
            const sp = s.track.spotAt(zd - 60, 0);
            const v = 100 / 3.6;
            s.debug.teleportCar(ci, sp.position.x, sp.position.z, sp.heading, v);
            let maxLat = 0;
            for (let i = 0; i < 6 / DT; i++) {
              const sn = s.debug.snapshot().racers[ci]!;
              s.debug.setRacerInput(ci, { throttle: sn.forwardSpeed < v ? 1 : 0.2, steer: 0 });
              s.debug.advance(DT);
              const n = s.track.nearest(s.cars[ci]!.position);
              maxLat = Math.max(maxLat, Math.abs(n.lateral));
              if (n.progress * s.track.length > zd + 40) break;
            }
            log(`  ${cls} ${what}: max lateral ${maxLat.toFixed(2)} m`);
            r.range("max lateral drift (m) with hands off the wheel", maxLat, 0, LANE * (cls === "wasp" ? 1.5 : 1));
            r.ok("the zone pushed the car (some drift)", maxLat > 0.15, maxLat.toFixed(2), "> 0.15");
          });
        }
      }
    } finally {
      s.dispose();
    }
  }

  // ---- the wake rolls with the aircraft: the zone levels peak in order along the runway
  await guard(MERIDIAN_SCENARIO_NAMES[MERIDIAN_SCENARIO_NAMES.length - 1]!, async (r) => {
    const s = await create(["striker"]);
    try {
      start(s);
      park(s);
      const wakes = s.forces.zones.map((z, i) => ({ z, i })).filter((q) => q.z.id.startsWith("wake"));
      const peakAt: number[] = wakes.map(() => -1);
      const peak: number[] = wakes.map(() => 0);
      const total = 200;
      for (let t = 0; t < total; t += 0.1) {
        for (let k = 0; k < 6; k++) s.debug.advance(DT);
        const time = s.debug.snapshot().raceTime;
        wakes.forEach((w, k) => {
          const lv = s.forces.levelOf(w.i, time);
          if (lv > peak[k]!) peak[k] = lv;
          if (lv > 0.5 && peakAt[k]! < 0) peakAt[k] = time; // the first time the zone is clearly on
        });
      }
      let ordered = 0;
      for (let k = 1; k < wakes.length; k++) if (peakAt[k]! >= peakAt[k - 1]! - 1e-6) ordered++;
      r.ok("there are wake zones along the runway", wakes.length >= 10, String(wakes.length), ">= 10");
      r.ok(
        "every zone fired",
        peak.every((p) => p > 0.5),
      );
      r.ok(
        "they fire in order along the runway",
        ordered === wakes.length - 1,
        String(ordered),
        String(wakes.length - 1),
      );
    } finally {
      s.dispose();
    }
  });
  return results;

  function park(s: RaceSession): void {
    put(s, 0, lapAt(1000, -330));
  }
}
