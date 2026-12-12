// Tether scenarios ("tether: ..." in npm run sim, docs/PLAN-v23-tether-shadow.md): real cars on the test oval pulled and
// swung by the tether system (src/race/Tethers.ts) through the debug API (`tether` / `untether`). Headless and
// deterministic: fixed ticks, external racers, no clock.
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

export const TETHER_SCENARIO_NAMES = [
  "tether:towGainsSpeed",
  "tether:driftBreaksTow",
  "tether:anchorSwingCorner",
  "tether:releasedOnWreckAndReset",
  "tether:lineOfSightBreaks",
  "tether:findAnchorOnPinewood",
  "tether:deterministic",
];

interface Rig {
  session: RaceSession;
  d: DebugApi;
  /** Puts car `i` on the road `m` metres after the start line, `lat` m right of the line, at `speed` m/s along it. */
  place: (i: number, m: number, lat: number, speed?: number) => void;
}

async function withRig<T>(ctx: Ctx, fn: (rig: Rig) => T | Promise<T>, map = "test-oval", racers = 2): Promise<T> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: Array.from({ length: racers }, (_, i) => ({
      name: `r${i}`,
      control: "external" as const,
      carClass: "striker" as const,
    })),
  });
  try {
    const d = session.debug;
    d.reset({ laps: 3 });
    const place = (i: number, m: number, lat: number, speed = 0): void => {
      const L = session.track.length;
      const spot = session.track.spotAt(((m % L) + L) % L, lat, 0);
      d.teleportCar(i, spot.position.x, spot.position.z, spot.heading, speed);
    };
    return await fn({ session, d, place });
  } finally {
    session.dispose();
  }
}

const car = (d: DebugApi, i: number) => d.snapshot().racers[i]!;
const tethers = (d: DebugApi) => d.tethers();

/** The scenario (a) run: A towed by B, one trace of car positions for the determinism check. */
async function towRun(ctx: Ctx, tied = true): Promise<{ speedA: number; trace: number[]; stillTied: boolean }> {
  return withRig(ctx, ({ d, place }) => {
    place(1, 40, 0, 14);
    place(0, 28, 0, 12);
    d.setRacerInput(1, { throttle: 0.4 });
    d.advance(0.1);
    if (tied) d.tether(0, 1, { restM: 8, maxForceN: 9000 });
    const trace: number[] = [];
    for (let i = 0; i < 120; i++) {
      d.advance(1 / 60);
      const s = d.snapshot();
      trace.push(s.racers[0]!.pos[0], s.racers[0]!.pos[2], s.racers[1]!.pos[0], s.racers[1]!.pos[2]);
    }
    return { speedA: car(d, 0).speedKmh / 3.6, trace, stillTied: tethers(d).some((t) => t.state === "live") };
  });
}

/** Runs the tether scenarios whose names match `filter`. */
export async function runTetherScenarios(ctx: Ctx, filter?: string): Promise<ScenarioResult[]> {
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

  // (a) A car at rest behind a driving car, tied to its rear bumper: the cable tows it up to speed with no throttle.
  await run("tether:towGainsSpeed", async (r) => {
    const free = await towRun(ctx, false);
    const tow = await towRun(ctx);
    r.ok("without a cable the coasting car slows down", free.speedA < 10, free.speedA.toFixed(1), "< 10 m/s");
    r.ok(
      "the towed car (no throttle) gains speed toward the leader",
      tow.speedA > 12 && tow.speedA > free.speedA + 4,
      tow.speedA.toFixed(1),
      "> 12 m/s and 4 above the free run",
    );
    r.ok("the cable is still live (a gentle tow does not break it)", tow.stillTied);
  });

  // (b) A drift (slip angle over breakSlipDeg) on a towed car cuts the line.
  await run("tether:driftBreaksTow", async (r) => {
    await withRig(ctx, ({ d, place }) => {
      place(1, 60, 0, 20);
      place(0, 40, 0, 20);
      d.setRacerInput(1, { throttle: 0.5 });
      const id = d.tether(0, 1, { restM: 40, ttlS: 30 }); // slack: only the slip rule can end it
      r.ok("the tether attached", id > 0);
      d.setRacerInput(0, { throttle: 1 });
      d.advance(0.5);
      r.ok(
        "still live while driving straight",
        tethers(d).some((t) => t.id === id && t.state === "live"),
      );
      d.setRacerInput(0, { throttle: 1, steer: 1, drift: true });
      let cause: string | null = null;
      let slip = 0;
      for (let i = 0; i < 180 && cause === null; i++) {
        d.advance(1 / 60);
        slip = Math.max(slip, Math.abs(car(d, 0).slipAngle) * (180 / Math.PI));
        cause = tethers(d).find((t) => t.id === id)?.cause ?? null;
      }
      r.equal("the cable broke by slip", cause, "slip");
      r.ok("the slip passed the break angle", slip > TUNING.weapons.tether.breakSlipDeg, slip.toFixed(1), "> 35");
    });
  });

  // (c) 70 km/h, an anchor 20 m to the right, no braking: the cable swings the car round it.
  await run("tether:anchorSwingCorner", async (r) => {
    const turn = async (withCable: boolean): Promise<{ turned: number; speed: number; broke: string | null }> =>
      withRig(
        ctx,
        ({ d, place, session }) => {
          place(0, 30, 0, 70 / 3.6);
          d.advance(0.1);
          const s0 = car(d, 0);
          const h0 = s0.heading;
          const rx = Math.cos(h0);
          const rz = -Math.sin(h0);
          // the anchor sits R m to the car's right, level with the front hook (the tangent point of the circle)
          const R = 20;
          let id = -1;
          if (withCable) {
            id = d.tether(
              0,
              {
                x: s0.pos[0] + rx * R + Math.sin(h0) * 1.9,
                y: s0.pos[1] + 0.5,
                z: s0.pos[2] + rz * R + Math.cos(h0) * 1.9,
              },
              { restM: R, breakSlipDeg: 70, ttlS: 12, los: false },
            );
          }
          d.setRacerInput(0, { throttle: 0.45, steer: 0.1 }); // no brake, a light hand on the wheel toward the post
          let maxTurn = 0;
          let broke: string | null = null;
          for (let i = 0; i < 240; i++) {
            d.advance(1 / 60);
            let dh = car(d, 0).heading - h0;
            while (dh > Math.PI) dh -= 2 * Math.PI;
            while (dh < -Math.PI) dh += 2 * Math.PI;
            maxTurn = Math.max(maxTurn, dh);
            const t = tethers(d).find((x) => x.id === id);
            if (t && t.state === "broken" && broke === null) broke = t.cause;
          }
          void session;
          return { turned: (maxTurn * 180) / Math.PI, speed: car(d, 0).speedKmh, broke };
        },
        "test-oval",
        1,
      );
    const free = await turn(false);
    const tied = await turn(true);
    r.ok(
      "with no cable the same inputs turn the car far less",
      free.turned < tied.turned - 20,
      `${free.turned.toFixed(0)} vs ${tied.turned.toFixed(0)}`,
      "free < tied - 20",
    );
    r.ok("the cable turns the heading by over 60 degrees", tied.turned > 60, tied.turned.toFixed(0), "> 60 deg");
    r.ok("... without braking the car keeps most of its speed", tied.speed > 35, tied.speed.toFixed(0), "> 35 km/h");
    r.ok(
      "the swing is not cut by slip or tension",
      tied.broke === null || tied.broke === "ttl",
      String(tied.broke),
      "null / ttl",
    );
  });

  // (d) a wreck, a reset press and a teleport all release the cable (cause wreck / reset).
  await run("tether:releasedOnWreckAndReset", async (r) => {
    await withRig(ctx, ({ d, place }) => {
      place(1, 40, 0, 10);
      place(0, 30, 0, 10);
      const a = d.tether(0, 1, { restM: 30, ttlS: 30 });
      d.advance(0.2);
      d.setCarHealth(1, 0); // wreck the far end
      d.advance(0.2);
      r.equal("a wrecked end breaks it: cause", tethers(d).find((t) => t.id === a)?.cause, "wreck");

      d.reset({ laps: 3 });
      place(1, 40, 0, 10);
      place(0, 30, 0, 10);
      d.advance(0.2);
      const b = d.tether(0, 1, { restM: 30, ttlS: 30 });
      d.setRacerInput(0, { reset: true });
      d.advance(0.1);
      d.setRacerInput(0, null);
      r.equal("the reset button releases it: cause", tethers(d).find((t) => t.id === b)?.cause, "reset");

      d.reset({ laps: 3 });
      place(1, 40, 0, 10);
      place(0, 30, 0, 10);
      d.advance(0.2);
      const c = d.tether(0, 1, { restM: 30, ttlS: 30 });
      d.teleportCar(1, 0, 0, 0, 0);
      d.advance(0.05);
      r.equal("a teleport releases it: cause", tethers(d).find((t) => t.id === c)?.cause, "reset");
      d.advance(1);
      r.equal("a broken tether is gone from the list after the snap hold", tethers(d).length, 0);

      // the pool: more than `cap` tethers is refused, not allocated
      d.reset({ laps: 3 });
      let ids = 0;
      for (let i = 0; i < TUNING.weapons.tether.cap + 4; i++) if (d.tether(0, 1, { restM: 50 }) > 0) ids++;
      r.equal("the pool holds exactly `cap` tethers", ids, TUNING.weapons.tether.cap);
      d.untether();
      d.advance(1);
      r.equal("untether() frees them", tethers(d).length, 0);
      d.reset({ laps: 3 });
      d.tether(0, 1, { restM: 50 });
      d.reset({ laps: 3 });
      r.equal("a session reset clears the pool", tethers(d).length, 0);
    });
  });

  // (e) an anchor on the far side of the ground (no line of sight): the ray check cuts it within a few ticks.
  await run("tether:lineOfSightBreaks", async (r) => {
    await withRig(
      ctx,
      ({ d, place }) => {
        place(0, 30, 0, 5);
        d.advance(0.1);
        const s = car(d, 0);
        const id = d.tether(0, { x: s.pos[0] + 12, y: s.pos[1] - 6, z: s.pos[2] + 12 }, { restM: 30, ttlS: 30 });
        r.ok("attached", id > 0);
        d.advance(0.2);
        r.equal("a cable through the ground is cut: cause", tethers(d).find((t) => t.id === id)?.cause, "los");
        const clear = d.tether(0, { x: s.pos[0] + 12, y: s.pos[1] + 1, z: s.pos[2] + 12 }, { restM: 30, ttlS: 30 });
        d.advance(0.5);
        r.ok("one in the open stays", tethers(d).find((t) => t.id === clear)?.state === "live");
      },
      "test-oval",
      1,
    );
  });

  // (f) the obstacle search on a forest map: a hookable tree, rock or log in front, on a surface, with a clear ray.
  await run("tether:findAnchorOnPinewood", async (r) => {
    await withRig(
      ctx,
      ({ d, place, session }) => {
        let found = 0;
        let good = 0;
        const L = session.track.length;
        for (let m = 100; m < L && m < 3000; m += 150) {
          place(0, m, 0, 0);
          d.advance(0.1);
          const hit = session.tethers.findAnchor(0);
          if (!hit) continue;
          found++;
          const s = car(d, 0);
          const dist = Math.hypot(hit.x - s.pos[0], hit.z - s.pos[2]);
          if (dist >= 3 && dist <= 30 && hit.y > s.pos[1] - 3 && hit.y < s.pos[1] + 4) good++;
        }
        r.ok("anchors are found along the track", found >= 3, String(found), ">= 3");
        r.equal("every anchor is within range and at a sensible height", good, found);
      },
      "pinewood-ridge",
      1,
    );
  });

  // (g) the same run twice gives identical positions.
  await run("tether:deterministic", async (r) => {
    const a = await towRun(ctx);
    const b = await towRun(ctx);
    let same = a.trace.length === b.trace.length;
    for (let i = 0; same && i < a.trace.length; i++) if (a.trace[i] !== b.trace[i]) same = false;
    r.ok("two towed runs agree on every position", same);
    r.ok("the trace is not empty", a.trace.length === 480);
  });

  return results;
}
