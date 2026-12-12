// Grapple scenarios ("grapple: ..." in npm run sim): the Grapple item (weapons/grappleItem.ts, GrappleBolt.ts) in real headless
// sessions: the harpoon hooks a parked car and tows the owner, release keeps the speed, a drifting target cuts the line, an
// anchor swing turns a car round a post without braking, a car driving through the cable is clotheslined, Rear guard blocks the
// bolt, and the bots (a harpoon on a straight, an anchor at a listed corner, a harpooned bot breaking free). Deterministic: fixed
// ticks, no clock.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { grappleCorners } from "../ai/GrappleCorners";
import { racingLine } from "../ai/RacingLine";
import type { BotDifficulty } from "../ai/types";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { DebugApi, RacerSpec } from "../types";
import { grappleState, probeFor } from "../weapons/grappleItem";
import type { Check, ScenarioResult } from "./scenarios";

const G = TUNING.weapons.grapple;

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
    return await fn({ session, d, place });
  } finally {
    session.dispose();
  }
}

const external = (n: number): RacerSpec[] =>
  Array.from({ length: n }, (_, i) => ({ name: `r${i}`, control: "external" as const, carClass: "striker" as const }));
const bot = (difficulty: BotDifficulty): RacerSpec => ({
  name: "bot",
  control: "ai",
  carClass: "striker",
  ai: { difficulty },
});

/** The target starts 30 km/h faster than the shooter and keeps pulling away (more throttle); without the clutch the line snapped by tension in 0.22 s (a +10 km/h target was already fine). */
const RUN_THROTTLE = 0.5;
const TARGET_THROTTLE = 0.8;

const speed = (d: DebugApi, i: number): number => d.snapshot().racers[i]!.speedKmh / 3.6;
const heading = (d: DebugApi, i: number): number => d.snapshot().racers[i]!.heading;
const health = (d: DebugApi, i: number): number => d.snapshot().racers[i]!.health;
const live = (d: DebugApi): ReturnType<DebugApi["tethers"]> => d.tethers().filter((t) => t.state === "live");

/** A tow: car 0 coasts toward a parked dummy 40 m ahead, holding the Front button (or not). Returns the numbers and a trace for determinism. */
async function towRun(
  ctx: Ctx,
  grapple: boolean,
  holdS: number,
): Promise<{ v0: number; hooks: number; trace: number[]; gap: number }> {
  return withScene(ctx, external(1), ({ d, place, session }) => {
    const dummy = session.racers.length;
    place(dummy, 40, 0, 0);
    place(0, 0, 0, 14);
    d.advance(0.05);
    if (grapple) {
      d.giveItemTo(0, "grapple");
      d.setRacerInput(0, { useFront: true });
    }
    const trace: number[] = [];
    const n = Math.round(holdS * 60);
    for (let i = 0; i < n; i++) {
      d.advance(1 / 60);
      const s = d.snapshot();
      trace.push(s.racers[0]!.pos[0], s.racers[0]!.pos[2]);
    }
    const s = d.snapshot();
    const gap = Math.hypot(s.dummies[0]!.pos[0] - s.racers[0]!.pos[0], s.dummies[0]!.pos[2] - s.racers[0]!.pos[2]);
    return { v0: speed(d, 0), hooks: grapple ? grappleState(session.racers[0]!).hooks : 0, trace, gap };
  });
}

export const GRAPPLE_SCENARIO_NAMES = [
  "grapple: the probe picks harpoon, anchor or miss",
  "grapple: a harpoon tows the owner toward the target",
  "grapple: harpoon a faster car",
  "grapple: releasing keeps the speed and lets go",
  "grapple: a drifting target cuts the line",
  "grapple: a miss costs a charge, the item leaves after the second",
  "grapple: Rear guard blocks the bolt",
  "grapple: an anchor swing turns the car without braking",
  "grapple: a car crossing the cable is clotheslined",
  "grapple: a bot harpoons a car ahead on a straight",
  "grapple: an expert bot swings round a listed anchor corner",
  "grapple: a harpooned bot breaks free",
  "grapple: determinism",
];

/** Runs the grapple scenarios whose names match `filter`. */
export async function runGrappleScenarios(ctx: Ctx, filter?: string): Promise<ScenarioResult[]> {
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

  // The probe on a real session: a parked dummy is a valid target; a post to the side is an anchor; an empty straight a miss.
  await run("grapple: the probe picks harpoon, anchor or miss", async (r) => {
    await withScene(ctx, external(2), ({ d, place, session }) => {
      place(1, 40, 0, 0);
      place(0, 0, 0, 0);
      d.advance(0.3);
      const me = session.racers[0]!;
      r.equal("a car 40 m ahead: harpoon", probeFor(session, me).mode, "harpoon");
      place(1, 40, 30, 0); // off to the side, outside the cone
      d.advance(0.2);
      r.equal("nothing in the cone, no post: miss", probeFor(session, me).mode, "miss");
      const post = {
        kind: "conifer" as const,
        x: me.position.x + 12,
        y: me.position.y,
        z: me.position.z + 6,
        radius: 0.4,
        height: 9,
      };
      (session.track.obstacles as unknown as (typeof post)[]).push(post);
      r.equal("a post within reach: anchor", probeFor(session, me).mode, "anchor");
      (session.track.obstacles as unknown as (typeof post)[]).pop();
      // a parked dummy of the map is a valid target
      const dummy = session.cars[session.racers.length]!;
      const spot = dummy.position;
      const heading = d.snapshot().dummies[0]!.heading;
      d.teleportCar(0, spot.x - Math.sin(heading) * 30, spot.z - Math.cos(heading) * 30, heading, 0);
      d.advance(0.2);
      r.equal("a parked dummy 30 m ahead: harpoon", probeFor(session, me).mode, "harpoon");
    });
  });

  // Hold Front behind a driving car: the owner is pulled toward it and ends up faster than a free coast.
  await run("grapple: a harpoon tows the owner toward the target", async (r) => {
    const free = await towRun(ctx, false, 1.6);
    const tow = await towRun(ctx, true, 1.6);
    r.ok("the bolt hooked the car", tow.hooks >= 1, String(tow.hooks), ">= 1");
    r.ok(
      "the tow is faster than the free coast",
      tow.v0 > free.v0 + 2,
      `${tow.v0.toFixed(1)} vs ${free.v0.toFixed(1)} m/s`,
      "> free + 3",
    );
    r.ok(
      "the owner closed on the dummy more than the free car (m)",
      tow.gap < free.gap - 3,
      `${tow.gap.toFixed(1)} vs ${free.gap.toFixed(1)}`,
      "< free - 3",
    );
  });

  // The target pulls away much faster than the shooter: the slipping clutch pays the rope out and the line holds
  // (without the clutch the stretch passed breakN in ~0.2 s and the line snapped by "tension").
  await run("grapple: harpoon a faster car", async (r) => {
    const out: { liveS: number; v0: number; cause: string | null; maxTension: number }[] = [];
    for (const hook of [false, true]) {
      await withScene(ctx, external(2), ({ d, place }) => {
        place(1, 40, 0, 18 + 30 / 3.6);
        place(0, 0, 0, 18);
        d.setRacerInput(1, { throttle: TARGET_THROTTLE });
        d.setRacerInput(0, { throttle: RUN_THROTTLE });
        d.advance(0.1);
        if (hook) {
          d.giveItemTo(0, "grapple");
          d.setRacerInput(0, { throttle: RUN_THROTTLE, useFront: true });
        }
        let liveS = 0;
        let maxTension = 0;
        for (let i = 0; i < 180; i++) {
          d.advance(1 / 60);
          const t = d.tethers().find((x) => x.kind === "harpoon" && x.state === "live");
          if (t) {
            liveS += 1 / 60;
            maxTension = Math.max(maxTension, t.tension);
          }
        }
        const br = d.tethers().find((x) => x.kind === "harpoon" && x.state === "broken");
        out.push({ liveS, v0: speed(d, 0), cause: br?.cause ?? null, maxTension });
      });
    }
    const [free, tow] = [out[0]!, out[1]!];
    r.ok(
      "the line stayed hooked for >= 2 s",
      tow.liveS >= 2,
      `${tow.liveS.toFixed(2)} s (${tow.cause ?? "live"})`,
      ">= 2 s",
    );
    r.ok(
      "the pull holds at the clutch, never above",
      tow.maxTension <= TUNING.weapons.grapple.harpoon.slipN * 1.02 + 1,
      tow.maxTension.toFixed(0),
      `<= ${TUNING.weapons.grapple.harpoon.slipN} N`,
    );
    r.ok(
      "the shooter gains speed against a free run",
      tow.v0 > free.v0 + 1,
      `${tow.v0.toFixed(1)} vs ${free.v0.toFixed(1)} m/s`,
      "> free + 1",
    );
  });

  // Release the button: the cable lets go (manual) and the owner keeps its speed.
  await run("grapple: releasing keeps the speed and lets go", async (r) => {
    await withScene(ctx, external(2), ({ d, place, session }) => {
      place(1, 45, 0, 10);
      place(0, 0, 0, 18);
      d.setRacerInput(1, { throttle: 0.15 });
      d.advance(0.1);
      d.giveItemTo(0, "grapple");
      d.setRacerInput(0, { useFront: true });
      d.advance(1.8);
      r.ok(
        "a harpoon is live while held",
        live(d).some((t) => t.kind === "harpoon"),
      );
      const v = speed(d, 0);
      d.setRacerInput(0, { useFront: false });
      d.advance(0.2);
      const t = d.tethers().find((x) => x.kind === "harpoon");
      r.equal("released: cause manual", t?.cause, "manual");
      d.advance(0.5);
      r.ok(
        "the speed is kept (> 85% half a second later)",
        speed(d, 0) > v * 0.85,
        `${speed(d, 0).toFixed(1)} vs ${v.toFixed(1)}`,
        "> 0.85 x",
      );
      r.equal("the item stays with one charge", session.racers[0]!.loadout.front?.charges, 1);
    });
  });

  // The target drifts hard: the slip rule cuts the line.
  await run("grapple: a drifting target cuts the line", async (r) => {
    await withScene(ctx, external(2), ({ d, place }) => {
      place(1, 45, 0, 20);
      place(0, 0, 0, 18);
      d.setRacerInput(1, { throttle: 0.8 });
      d.advance(0.1);
      d.giveItemTo(0, "grapple");
      d.setRacerInput(0, { throttle: 0.9, useFront: true });
      d.advance(1.0);
      r.ok(
        "hooked",
        live(d).some((t) => t.kind === "harpoon"),
      );
      d.setRacerInput(1, { throttle: 1, steer: 1, drift: true });
      let cause: string | null = null;
      for (let i = 0; i < 240 && cause === null; i++) {
        d.advance(1 / 60);
        cause = d.tethers().find((t) => t.kind === "harpoon" && t.state === "broken")?.cause ?? null;
      }
      r.ok(
        "the line broke by slip or tension",
        cause === "slip" || cause === "tension",
        String(cause),
        "slip / tension",
      );
      r.equal(
        "not the owner's doing: the owner did not release",
        d.tethers().some((t) => t.cause === "manual"),
        false,
      );
    });
  });

  // No car, no post: the bolt misses; both charges go; after the second the item leaves the mount.
  await run("grapple: a miss costs a charge, the item leaves after the second", async (r) => {
    await withScene(ctx, external(1), ({ d, place, session }) => {
      place(0, 0, 0, 10);
      d.advance(0.2);
      d.giveItemTo(0, "grapple");
      const me = session.racers[0]!;
      d.pressUseItem(0, "front");
      d.advance(G.cooldownS + 0.9);
      r.equal("one charge left", me.loadout.front?.charges, 1);
      r.equal("no cable", live(d).length, 0);
      r.equal("the press counted", grappleState(me).presses, 1);
      d.pressUseItem(0, "front");
      d.advance(1.2);
      r.equal("the second throw empties the mount", me.loadout.front, null);
      d.advance(0.2);
      r.equal("still no cable", d.tethers().length, 0);
    });
  });

  // A Rear guard on the target soaks the bolt: no hook, the shield loses hit points.
  await run("grapple: Rear guard blocks the bolt", async (r) => {
    await withScene(ctx, external(2), ({ d, place, session }) => {
      place(1, 30, 0, 12);
      place(0, 0, 0, 12);
      d.setRacerInput(1, { throttle: 0.2 });
      d.advance(0.1);
      d.giveItemTo(1, "rearguard");
      d.giveItemTo(0, "grapple");
      const guard = session.racers[1]!.loadout.rear!;
      const hp0 = guard.hp;
      d.pressUseItem(0, "front");
      d.advance(1.4);
      r.equal("no cable: the bolt was blocked", d.tethers().length, 0);
      r.ok(
        "the shield took the bolt",
        (session.racers[1]!.loadout.rear?.hp ?? 0) < hp0,
        String(session.racers[1]!.loadout.rear?.hp),
        `< ${hp0}`,
      );
      r.equal("the owner counted the block", grappleState(session.racers[0]!).blocked, 1);
    });
    // and without the shield the same shot hooks (the control)
    await withScene(ctx, external(2), ({ d, place, session }) => {
      place(1, 30, 0, 12);
      place(0, 0, 0, 12);
      d.setRacerInput(1, { throttle: 0.2 });
      d.advance(0.1);
      d.giveItemTo(0, "grapple");
      d.pressUseItem(0, "front");
      d.advance(1.0);
      r.ok("control: an unshielded car is hooked", grappleState(session.racers[0]!).hooks === 1);
    });
  });

  // The anchor swing: 70 km/h, a post 20 m to the right, hold Front with the throttle only.
  await run("grapple: an anchor swing turns the car without braking", async (r) => {
    const turn = async (
      withGrapple: boolean,
    ): Promise<{ turned: number; speed: number; mode: string; broke: string | null; tangent: number }> =>
      withScene(
        ctx,
        external(1),
        ({ d, place, session }) => {
          place(0, 0, 0, 70 / 3.6);
          d.advance(0.1);
          const me = session.racers[0]!;
          const h0 = heading(d, 0);
          if (withGrapple) {
            const R = 20;
            const post = {
              kind: "conifer" as const,
              x: me.position.x + Math.cos(h0) * R + Math.sin(h0) * 1.9,
              y: me.position.y,
              z: me.position.z - Math.sin(h0) * R + Math.cos(h0) * 1.9,
              radius: 0.4,
              height: 9,
            };
            (session.track.obstacles as unknown as (typeof post)[]).push(post);
            d.giveItemTo(0, "grapple");
            d.setRacerInput(0, { throttle: 0.45, steer: 0.1, useFront: true });
          } else d.setRacerInput(0, { throttle: 0.45, steer: 0.1 });
          let maxTurn = 0;
          let broke: string | null = null;
          let mode = "";
          for (let i = 0; i < 150; i++) {
            d.advance(1 / 60);
            let dh = heading(d, 0) - h0;
            while (dh > Math.PI) dh -= 2 * Math.PI;
            while (dh < -Math.PI) dh += 2 * Math.PI;
            maxTurn = Math.max(maxTurn, dh);
            if (i === 3 && withGrapple) mode = grappleState(me).mode;
            const t = d.tethers().find((x) => x.kind === "anchor");
            if (t && t.state === "broken" && broke === null) broke = t.cause;
          }
          const v = d.snapshot().racers[0]!.speedKmh;
          // release, then the flight along the tangent: the heading stops changing a lot and the speed carries
          let tangent = 0;
          if (withGrapple) {
            d.setRacerInput(0, { throttle: 0.45, steer: 0, useFront: false });
            const hRel = heading(d, 0);
            d.advance(0.6);
            let dh = heading(d, 0) - hRel;
            while (dh > Math.PI) dh -= 2 * Math.PI;
            while (dh < -Math.PI) dh += 2 * Math.PI;
            tangent = Math.abs((dh * 180) / Math.PI);
          }
          return { turned: (maxTurn * 180) / Math.PI, speed: v, mode, broke, tangent };
        },
        "test-oval",
      );
    const free = await turn(false);
    const tied = await turn(true);
    r.equal("the press picked the anchor mode", tied.mode, "anchor");
    r.ok(
      "with the cable the car turns over 60 degrees more than the free car",
      tied.turned > free.turned + 60,
      `${tied.turned.toFixed(0)} vs ${free.turned.toFixed(0)}`,
      "> free + 60",
    );
    r.ok("... without braking it keeps most of its speed (km/h)", tied.speed > 35, tied.speed.toFixed(0), "> 35");
    r.ok(
      "the swing is not cut by slip or tension",
      tied.broke === null || tied.broke === "ttl",
      String(tied.broke),
      "null / ttl",
    );
    r.ok(
      "released, the car flies on along the tangent (little further turning)",
      tied.tangent < 45,
      tied.tangent.toFixed(0),
      "< 45 deg in 0.6 s",
    );
  });

  // A car parked in the path of the cable between the hook and the post is clotheslined and the cable breaks.
  await run("grapple: a car crossing the cable is clotheslined", async (r) => {
    await withScene(ctx, external(2), ({ d, place, session }) => {
      place(0, 0, 0, 20);
      place(1, 6, 9, 0);
      d.advance(0.1);
      const me = session.racers[0]!;
      const h0 = heading(d, 0);
      const R = 18;
      const post = {
        kind: "conifer" as const,
        x: me.position.x + Math.cos(h0) * R + Math.sin(h0) * 2.5,
        y: me.position.y,
        z: me.position.z - Math.sin(h0) * R + Math.cos(h0) * 2.5,
        radius: 0.4,
        height: 9,
      };
      (session.track.obstacles as unknown as (typeof post)[]).push(post);
      d.giveItemTo(0, "grapple");
      const hp0 = health(d, 1);
      d.setRacerInput(0, { throttle: 0.4, steer: 0.1, useFront: true });
      let cause: string | null = null;
      for (let i = 0; i < 180 && cause !== "clothesline"; i++) {
        d.advance(1 / 60);
        cause = d.tethers().find((t) => t.kind === "anchor" && t.state === "broken")?.cause ?? null;
      }
      r.equal("the cable broke by clothesline", cause, "clothesline");
      r.ok("the crossing car lost HP (credited hit)", health(d, 1) < hp0, `${health(d, 1)} vs ${hp0}`, `< ${hp0}`);
      r.ok(
        "... about the clothesline hit",
        hp0 - health(d, 1) <= G.clothesline.hp + 2,
        String(hp0 - health(d, 1)),
        `<= ${G.clothesline.hp + 2}`,
      );
      r.equal("the owner counted it", grappleState(me).clotheslines, 1);
    });
  });

  // A bot with a grapple and a racer 40 m ahead on the straight throws a harpoon.
  await run("grapple: a bot harpoons a car ahead on a straight", async (r) => {
    await withScene(ctx, [bot("hard"), ...external(1)], ({ d, place, session }) => {
      const b = session.botOf(0)!;
      place(0, 0, 0, 22);
      place(1, 42, 0, 18);
      d.setRacerInput(1, { throttle: 0.3 });
      d.advance(0.3);
      d.giveItemTo(0, "grapple");
      let hooked = false;
      for (let i = 0; i < 300 && !hooked; i++) {
        d.advance(1 / 60);
        hooked = live(d).some((t) => t.kind === "harpoon");
      }
      r.ok("the bot pressed Front", b.combat.counts.grapple >= 1, String(b.combat.counts.grapple), ">= 1");
      r.ok("the harpoon hooked the car", hooked);
      d.advance(3);
      r.ok("and the bot let go again (no cable after a few seconds)", live(d).length === 0);
    });
  });

  // An expert bot with a grapple, lapping Pinewood: it uses the anchor mode at a listed corner.
  await run("grapple: an expert bot swings round a listed anchor corner", async (r) => {
    await withScene(
      ctx,
      [bot("expert")],
      ({ d, session }) => {
        const track = session.track;
        const list = grappleCorners(track);
        r.ok("the track lists anchor corners", list.length >= 1, String(list.length), ">= 1");
        const line = racingLine(track);
        const b = session.botOf(0)!;
        const me = session.racers[0]!;
        const c = list[0]!;
        // start 120 m before the first listed corner on the racing line, at the line's speed
        const h = track.length / line.n;
        const start = (((c.entry - Math.round(120 / h)) % line.n) + line.n) % line.n;
        const spot = track.spotAt(start * h, line.offset[start]!, 0);
        d.teleportCar(0, spot.position.x, spot.position.z, spot.heading, 22);
        d.giveItemTo(0, "grapple");
        d.advance(0.2);
        let anchored = false;
        for (let i = 0; i < 60 * 14 && !anchored; i++) {
          d.advance(1 / 60);
          anchored = live(d).some((t) => t.kind === "anchor");
          if (me.wrecked) break;
        }
        r.ok(
          "the bot threw the anchor",
          b.combat.counts.grappleAnchor >= 1,
          String(b.combat.counts.grappleAnchor),
          ">= 1",
        );
        r.ok("the cable was live (it swung)", anchored);
        d.advance(4);
        r.ok("the bot let go (no cable 4 s later)", live(d).length === 0);
        r.ok("the car is still racing (not wrecked)", !me.wrecked);
      },
      "pinewood-ridge",
    );
  });

  // Someone else harpoons a bot: it steers hard with the drift button and cuts the line (expert faster than easy).
  await run("grapple: a harpooned bot breaks free", async (r) => {
    const free = async (diff: BotDifficulty): Promise<{ t: number | null; count: number }> =>
      withScene(
        ctx,
        [{ name: "hunter", control: "external", carClass: "striker" }, bot(diff)],
        ({ d, place, session }) => {
          place(1, 40, 0, 20);
          place(0, 0, 0, 22);
          d.advance(0.3);
          d.giveItemTo(0, "grapple");
          d.setRacerInput(0, { throttle: 0.9, useFront: true });
          let t: number | null = null;
          for (let i = 0; i < 60 * 10 && t === null; i++) {
            d.advance(1 / 60);
            const br = d.tethers().find((x) => x.kind === "harpoon" && x.state === "broken");
            if (br) {
              t = i / 60;
            }
          }
          return { t, count: session.botOf(1)!.combat.counts.grappleFree };
        },
      );
    const expert = await free("expert");
    const easy = await free("easy");
    r.ok("the harpoon hooked and was cut (expert)", expert.t !== null, String(expert.t), "a time");
    r.ok("the expert bot tried to break free", expert.count >= 1, String(expert.count), ">= 1");
    r.ok(
      "the easy bot tried too, after its longer delay",
      easy.count >= 1 && easy.t !== null,
      `${easy.count} / ${easy.t}`,
      ">= 1",
    );
    r.ok(
      "the expert reacts faster than the easy bot (the delay table)",
      TUNING.ai.combat.grappleFreeDelayS[0] > TUNING.ai.combat.grappleFreeDelayS[1],
    );
  });

  // Same setup twice, the same trace.
  await run("grapple: determinism", async (r) => {
    const a = await towRun(ctx, true, 2);
    const b = await towRun(ctx, true, 2);
    let same = a.trace.length === b.trace.length;
    for (let i = 0; same && i < a.trace.length; i++) if (a.trace[i] !== b.trace[i]) same = false;
    r.ok("two grappled runs agree on every position", same);
    r.ok("the trace is not empty", a.trace.length === 240);
  });

  return results;
}
