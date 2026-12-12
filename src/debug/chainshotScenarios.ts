// Chain shot scenarios ("chainshot: ..." in npm run sim, docs/PLAN-v23-tether-shadow.md 3.2): the item (weapons/chainshot.ts,
// weapons/ChainWeights.ts) against parked dummies and driven external racers on the test oval's main straight: a wrap
// (steer clamp, HP, rear-wheel parts, credit), a pair (both wrapped, tethered, a drift breaks the rope), a drifting car
// spinning out, shields blocking by sector, the chain lying on the road, Look back, flares / smoke ignored, charges, and the
// bots. Deterministic: fixed ticks, no clock.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import type { BotDifficulty } from "../ai/types";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { DebugApi, RacerSpec } from "../types";
import type { DamageEvent } from "../vehicle/Damage";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;
const C = TUNING.weapons.chainshot;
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
  /** Teleports car `car` to `ahead` metres along the straight from the scene origin and `lateral` metres to the right, `speed` m/s along it. */
  place: (car: number, ahead: number, lateral: number, speed?: number, facing?: "fwd" | "back") => void;
}

const external = (n: number): RacerSpec[] =>
  Array.from({ length: n }, (_, i) => ({ name: `r${i}`, control: "external" as const, carClass: "striker" as const }));

async function withScene<T>(ctx: Ctx, racers: RacerSpec[], fn: (s: Scene) => T | Promise<T>): Promise<T> {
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
    const base = 30;
    const place = (car: number, ahead: number, lateral: number, speed = 0, facing: "fwd" | "back" = "fwd"): void => {
      const spot = track.spotAt((((base + ahead) % L) + L) % L, lateral, 0);
      d.teleportCar(car, spot.position.x, spot.position.z, spot.heading + (facing === "back" ? Math.PI : 0), speed);
    };
    const nd = session.cars.length - session.racers.length;
    for (let i = 0; i < nd; i++) place(session.racers.length + i, -160 - 40 * i, 3); // the dummies out of the way
    return await fn({ session, d, place });
  } finally {
    session.dispose();
  }
}

const hp = (d: DebugApi, car: number): number => {
  const s = d.snapshot();
  return (s.racers[car] ?? s.dummies[car - s.racers.length]!).health;
};
const hits = (d: DebugApi, car: number): number => {
  const s = d.snapshot();
  return (s.racers[car] ?? s.dummies[car - s.racers.length]!).hitCount;
};
const car = (d: DebugApi, i: number) => d.snapshot().racers[i]!;

/** Records every damage event of the session. */
function watchDamage(session: RaceSession): (DamageEvent & { target: number })[] {
  const out: (DamageEvent & { target: number })[] = [];
  session.onDamageEvent = (target, e) => out.push({ ...e, target });
  return out;
}

/** The yaw (rad) a free external car turns through in `s` seconds at 18 m/s with a full right steer: the control of the clamp check. */
async function steerTurn(ctx: Ctx, wrapIt: boolean): Promise<{ turn: number; wrap: number }> {
  return withScene(ctx, external(2), ({ d, place, session }) => {
    place(0, -30, 0, 18);
    place(1, 0, 0, 18);
    d.advance(0.3);
    const target = session.racers[1]!;
    if (wrapIt) {
      d.giveItemTo(0, "chainshot");
      d.pressUseItem(0);
      for (let i = 0; i < 40 && target.hp.wrapLeft <= 0; i++) d.advance(DT);
    }
    const h0 = car(d, 1).heading;
    d.setRacerInput(1, { throttle: 0.5, steer: 1 });
    d.setRacerInput(0, { throttle: 0.5 });
    d.advance(1);
    return { turn: Math.abs(car(d, 1).heading - h0), wrap: target.hp.wrapLeft };
  });
}

/** A pair of dummies side by side `gap` m apart, 40 m ahead of racer 0, which fires one chain. */
async function pairRun(ctx: Ctx, gap: number, seconds: number): Promise<{ trace: number[]; rope: number }> {
  return withScene(ctx, external(1), ({ d, place, session }) => {
    const n = session.racers.length;
    place(0, 0, 0);
    place(n, 40, -gap / 2);
    place(n + 1, 40, gap / 2);
    d.advance(0.3);
    d.giveItemTo(0, "chainshot");
    d.pressUseItem(0);
    const trace: number[] = [];
    for (let i = 0; i < Math.round(seconds / DT); i++) {
      d.advance(DT);
      const s = d.snapshot();
      for (const x of s.dummies)
        trace.push(Math.round(x.pos[0]! * 1000), Math.round(x.pos[2]! * 1000), Math.round(x.health * 100));
    }
    return { trace, rope: d.tethers().filter((t) => t.kind === "chain").length };
  });
}

export const CHAINSHOT_SCENARIO_NAMES = [
  "chainshot: wraps a dummy ahead",
  "chainshot: a wrap locks the steering",
  "chainshot: two dummies side by side are wrapped and tethered",
  "chainshot: a car far from the path is missed",
  "chainshot: a drift breaks the chain tether",
  "chainshot: a wrapped drifting car spins out",
  "chainshot: Rear guard blocks a chain from behind",
  "chainshot: Ram plate blocks a chain from the front",
  "chainshot: Look back fires it backward",
  "chainshot: the end of the range drops a chain that wraps the first car over it",
  "chainshot: scenery drops the chain",
  "chainshot: flares and smoke do nothing",
  "chainshot: two charges, a cooldown between",
  "chainshot: a bot fires it at a pair",
  "chainshot: a bot holds fire at a dummy",
  "chainshot: determinism",
];

/** Runs the chainshot scenarios whose names match `filter`. */
export async function runChainshotScenarios(ctx: Ctx, filter?: string): Promise<ScenarioResult[]> {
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

  // One chain at a parked dummy 40 m ahead: it is wrapped (HP, rear wheel parts, the timer), credited to the shooter.
  await run("chainshot: wraps a dummy ahead", async (r) => {
    await withScene(ctx, external(1), ({ d, place, session }) => {
      const n = session.racers.length;
      const evs = watchDamage(session);
      place(0, 0, 0);
      place(n, 40, 0);
      d.advance(0.3);
      d.giveItemTo(0, "chainshot");
      r.equal("a pickup is two charges", car(d, 0).loadout.roof?.charges, 2);
      d.pressUseItem(0);
      d.advance(0.15);
      r.equal("the chain is in flight", d.snapshot().weapons, 1);
      d.advance(1);
      const dummy = session.cars[n]!;
      r.equal("one hit on the dummy", hits(d, n), 1);
      r.range("HP lost to a direct wrap", MAXHP - hp(d, n), C.hp - 0.5, C.hp + 0.5);
      r.ok(
        "the dummy is wrapped",
        dummy.hp.wrapLeft > 0 && dummy.hp.wrapLeft <= C.wrap.durationS,
        dummy.hp.wrapLeft.toFixed(2),
      );
      r.equal(
        "the wrap's clamp and grip are the item's",
        [dummy.hp.wrapSteer, dummy.hp.wrapGrip].join(),
        [C.wrap.steerMax, C.wrap.gripMul].join(),
      );
      r.ok(
        "both rear wheels took damage, the front wheels none",
        dummy.hp.parts[2]! > 5 && dummy.hp.parts[3]! > 5 && dummy.hp.parts[0] === 0 && dummy.hp.parts[1] === 0,
        dummy.hp.parts.map((x) => x.toFixed(0)).join(),
      );
      r.equal(
        "the chain is gone, one charge left",
        [d.snapshot().weapons, car(d, 0).loadout.roof?.charges].join(),
        "0,1",
      );
      const e = evs.find((x) => x.target === n);
      r.equal("credited: source = shooter, item chainshot", `${e?.source}/${e?.item}`, "0/chainshot");
      r.equal("kind bullet (no knock of its own)", e?.kind, "bullet");
      r.range(
        "the event's loss is the dummy's health drop",
        e?.lost ?? -1,
        MAXHP - hp(d, n) - 1e-6,
        MAXHP - hp(d, n) + 1e-6,
      );
      d.advance(C.wrap.durationS + 0.2);
      r.equal("the wrap ends after its time", dummy.hp.wrapLeft, 0);
    });
  });

  // A driven car with full right steer: unwrapped it turns hard, wrapped it barely does (the clamp), and recovers later.
  await run("chainshot: a wrap locks the steering", async (r) => {
    const free = await steerTurn(ctx, false);
    const wrapped = await steerTurn(ctx, true);
    r.ok(
      "control: a full right steer turns the car a lot in 1 s",
      free.turn > 0.35,
      free.turn.toFixed(3),
      "> 0.35 rad",
    );
    r.ok("wrapped: the wrap was on", wrapped.wrap > 0, wrapped.wrap.toFixed(2), "> 0");
    r.ok(
      "wrapped: the same input turns the car less than half as much",
      wrapped.turn < free.turn * 0.5,
      `${wrapped.turn.toFixed(3)} vs ${free.turn.toFixed(3)}`,
      "< half",
    );
  });

  // Two dummies 2.5 m apart: both wrapped lightly and tied with a "chain" rope of 4-6 m credited to the shooter.
  await run("chainshot: two dummies side by side are wrapped and tethered", async (r) => {
    await withScene(ctx, external(1), ({ d, place, session }) => {
      const n = session.racers.length;
      place(0, 0, 0);
      place(n, 40, -1.25);
      place(n + 1, 40, 1.25);
      d.advance(0.3);
      d.giveItemTo(0, "chainshot");
      d.pressUseItem(0);
      d.advance(40 / C.speed + 0.4); // the hit, then well inside the pair wrap's time
      const a = session.cars[n]!;
      const b = session.cars[n + 1]!;
      r.equal("both dummies are hit", [hits(d, n), hits(d, n + 1)].join(), "1,1");
      r.ok(
        "both are wrapped, lightly",
        a.hp.wrapLeft > 0 && b.hp.wrapLeft > 0 && a.hp.wrapSteer === C.pair.wrap.steerMax,
        a.hp.wrapSteer.toFixed(2),
      );
      r.range("each loses the pair's HP", MAXHP - hp(d, n), C.pair.hp - 0.5, C.pair.hp + 0.5);
      const t = d.tethers().filter((x) => x.kind === "chain" && x.state === "live");
      r.equal("one live chain tether", t.length, 1);
      const ends = t[0] ? [t[0].carA, t[0].carB].sort().join() : "";
      r.equal("it ties the two dummies", ends, [n, n + 1].join());
      r.ok(
        "its rest length is the short rope's",
        !!t[0] && t[0].rest >= C.pair.restMinM - 1e-6 && t[0].rest <= C.pair.restMaxM + 1e-6,
        t[0]?.rest.toFixed(2),
      );
      const live = session.tethers.slots.find((x) => x.state === "live");
      r.equal("owner = the shooter", live?.owner, 0);
      d.advance(C.pair.ttlS + 0.5);
      r.equal("after its ttl the rope is gone", d.tethers().filter((x) => x.state === "live").length, 0);
    });
  });

  // The span is 3.5 m: a car 5 m to the side of the line is not touched; the chain drops on the road instead.
  await run("chainshot: a car far from the path is missed", async (r) => {
    await withScene(ctx, external(1), ({ d, place, session }) => {
      const n = session.racers.length;
      place(0, 0, 0);
      place(n, 40, 5);
      d.advance(0.3);
      d.giveItemTo(0, "chainshot");
      d.pressUseItem(0);
      d.advance(1);
      r.equal("no hit", hits(d, n), 0);
      r.equal("no wrap", session.cars[n]!.hp.wrapLeft, 0);
    });
  });

  // The pair rope breaks by slip: one of the two cars drifts.
  await run("chainshot: a drift breaks the chain tether", async (r) => {
    await withScene(ctx, external(3), ({ d, place, session }) => {
      place(0, 0, 0, 24);
      place(1, 38, -1.25, 24);
      place(2, 38, 1.25, 24);
      for (const i of [0, 1, 2]) d.setRacerInput(i, { throttle: 0.8 });
      d.advance(0.3);
      d.giveItemTo(0, "chainshot");
      d.pressUseItem(0);
      let id = -1;
      for (let i = 0; i < 90 && id < 0; i++) {
        d.advance(DT);
        id = d.tethers().find((t) => t.kind === "chain" && t.state === "live")?.id ?? -1;
      }
      r.ok("the pair is tethered", id > 0);
      // car 1 powerslides (the pair wrap clamps its steer for the first C.pair.wrap.durationS, then the slip builds)
      d.setRacerInput(1, { throttle: 0.8, steer: 1, drift: true });
      let cause: string | null = null;
      for (let i = 0; i < Math.round(C.pair.ttlS / DT) && cause === null; i++) {
        d.advance(DT);
        cause = d.tethers().find((t) => t.id === id && t.state !== "live")?.cause ?? null;
      }
      r.equal("the rope ends with a slip break", cause, "slip");
      r.ok(
        "before the ttl ran out",
        session.tethers.get(id)!.age < C.pair.ttlS,
        session.tethers.get(id)!.age.toFixed(2),
      );
    });
  });

  // A car already powersliding when the chain wraps it spins out: far more yaw than the same drift without the wrap.
  await run("chainshot: a wrapped drifting car spins out", async (r) => {
    const run1 = (wrap: boolean) =>
      withScene(ctx, external(1), ({ d, place, session }) => {
        place(0, 0, 0, 24);
        d.setRacerInput(0, { throttle: 0.8, steer: 1, drift: true });
        d.advance(1.2);
        const c = session.racers[0]!;
        const drifting = c.vehicle.drifting;
        const yaw0 = car(d, 0).heading;
        if (wrap) c.applyWrap(C.wrap, C.hp, 0, 1, -1, "chainshot");
        let maxSlip = 0;
        for (let i = 0; i < 90; i++) {
          d.advance(DT);
          maxSlip = Math.max(maxSlip, Math.abs(car(d, 0).slipAngle));
        }
        return { drifting, turned: Math.abs(car(d, 0).heading - yaw0), maxSlip };
      });
    const free = await run1(false);
    const spun = await run1(true);
    r.ok("control: the car is drifting before the wrap", free.drifting && spun.drifting);
    r.ok(
      "the wrap spins it out (more slip than the clean drift)",
      spun.maxSlip > 1.0 && spun.maxSlip > free.maxSlip + 0.15,
      `${spun.maxSlip.toFixed(2)} vs ${free.maxSlip.toFixed(2)} rad (turned ${spun.turned.toFixed(2)} vs ${free.turned.toFixed(2)})`,
      "> 1.0 and > control + 0.15",
    );
  });

  // Rear guard on the target, a chain from behind: the shield takes it (no wrap, the shield's HP drops), HP intact.
  await run("chainshot: Rear guard blocks a chain from behind", async (r) => {
    await withScene(ctx, external(2), ({ d, place, session }) => {
      place(0, 0, 0);
      place(1, 40, 0);
      d.advance(0.3);
      d.giveItemTo(1, "rearguard");
      d.giveItemTo(0, "chainshot");
      const shield0 = car(d, 1).loadout.rear?.hp ?? 0;
      d.pressUseItem(0);
      d.advance(1.2);
      r.equal("the hit landed", hits(d, 1), 1);
      r.equal("no wrap", session.racers[1]!.hp.wrapLeft, 0);
      r.equal("no HP lost", hp(d, 1), MAXHP);
      r.range("the shield took the hit", shield0 - (car(d, 1).loadout.rear?.hp ?? 0), C.hp - 0.5, C.hp + 0.5);
      r.equal("the rear wheels are untouched", session.racers[1]!.hp.parts[2], 0);
    });
  });

  // Ram plate on a car facing the shooter: the chain comes from its front sector.
  await run("chainshot: Ram plate blocks a chain from the front", async (r) => {
    await withScene(ctx, external(2), ({ d, place, session }) => {
      place(0, 0, 0);
      place(1, 40, 0, 0, "back");
      d.advance(0.3);
      d.giveItemTo(1, "ramplate");
      d.giveItemTo(0, "chainshot");
      d.pressUseItem(0);
      d.advance(1.2);
      r.equal("the hit landed", hits(d, 1), 1);
      r.equal("no wrap, no HP lost", [session.racers[1]!.hp.wrapLeft, hp(d, 1)].join(), `0,${MAXHP}`);
    });
  });

  // Look back held: the chain flies backward at a car behind.
  await run("chainshot: Look back fires it backward", async (r) => {
    await withScene(ctx, external(2), ({ d, place, session }) => {
      place(0, 40, 0);
      place(1, 0, 0);
      d.advance(0.3);
      d.giveItemTo(0, "chainshot");
      d.setRacerInput(0, { lookBack: true });
      d.pressUseItem(0);
      d.advance(1.2);
      r.equal("the car behind is hit", hits(d, 1), 1);
      r.ok("and wrapped", session.racers[1]!.hp.wrapLeft > 0);
    });
  });

  // Nothing in the way: after the range the chain lies on the road; a car driving over it is wrapped lightly, then it is gone.
  await run("chainshot: the end of the range drops a chain that wraps the first car over it", async (r) => {
    await withScene(ctx, external(2), ({ d, place, session }) => {
      place(0, 0, 0);
      const flightS = C.rangeM / C.speed;
      place(1, C.spawnAhead + C.rangeM + 40, 6); // beyond the drop and off to the side: not in the way
      d.advance(0.3);
      d.giveItemTo(0, "chainshot");
      d.pressUseItem(0);
      d.advance(flightS * 0.6);
      r.equal("in flight before the range", d.snapshot().weapons, 1);
      d.advance(flightS * 0.4 + 0.3);
      r.equal("after the range it lies on the road (one weapon: the lying chain)", d.snapshot().weapons, 1);
      const landed = C.spawnAhead + C.rangeM;
      place(1, landed - 15, 0, 20);
      d.setRacerInput(1, { throttle: 0.3 });
      d.advance(1.2);
      const t = session.racers[1]!;
      r.equal("the car that drove over it was hit once", hits(d, 1), 1);
      r.range("lightly: the lying chain's HP", MAXHP - hp(d, 1), C.lying.hp - 0.5, C.lying.hp + 0.5);
      r.ok(
        "it was wrapped for the lying chain's time",
        t.hp.wrapSteer === C.lying.wrap.steerMax,
        t.hp.wrapSteer.toFixed(2),
      );
      r.equal("and the chain is gone", d.snapshot().weapons, 0);
    });
    await withScene(ctx, external(1), ({ d, place }) => {
      place(0, 0, 0);
      d.advance(0.3);
      d.giveItemTo(0, "chainshot");
      d.pressUseItem(0);
      d.advance(C.rangeM / C.speed + 0.2);
      r.equal("an untouched lying chain is still there before its ttl", d.snapshot().weapons, 1);
      d.advance(C.lying.ttlS);
      r.equal("and gone after it", d.snapshot().weapons, 0);
    });
  });

  // A wall (the boundary) in the way: the chain drops where it struck instead of flying through.
  await run("chainshot: scenery drops the chain", async (r) => {
    await withScene(ctx, external(1), ({ d, session }) => {
      const L = session.track.length;
      // face the nearest boundary wall: start at the road edge heading straight out
      const spot = session.track.spotAt(30, 0, 0);
      const right = { x: Math.cos(spot.heading), z: -Math.sin(spot.heading) };
      const out = session.track.distanceToRoad(spot.position.x, spot.position.z);
      const wallAt = session.map.boundary.distance - out;
      d.teleportCar(0, spot.position.x, spot.position.z, Math.atan2(right.x, right.z), 0);
      d.advance(0.3);
      d.giveItemTo(0, "chainshot");
      d.pressUseItem(0);
      d.advance(2.0);
      r.ok("setup: the wall is within the range", wallAt < C.rangeM, wallAt.toFixed(1), `< ${C.rangeM}`);
      const lying = session.liveWeapons.filter((w) => w.kind === "chainlie" && !w.done);
      r.equal("one chain lying where it struck", lying.length, 1);
      if (lying[0]) {
        const l = lying[0] as unknown as { x: number; z: number };
        const dist = Math.hypot(l.x - spot.position.x, l.z - spot.position.z);
        r.ok("short of the full range", dist < C.rangeM - 3, dist.toFixed(1), `< ${C.rangeM - 3}`);
      }
      void L;
    });
  });

  // Unguided: a flare on the target does nothing, and neither does a smoke cloud over it.
  await run("chainshot: flares and smoke do nothing", async (r) => {
    await withScene(ctx, external(2), ({ d, place, session }) => {
      place(0, 0, 0);
      place(1, 40, 0);
      d.advance(0.3);
      d.giveItemTo(1, "flares");
      d.pressUseItem(1, "secondary");
      d.smokeAt(session.racers[1]!.position.x, session.racers[1]!.position.z, 9);
      d.giveItemTo(0, "chainshot");
      d.pressUseItem(0);
      d.advance(1.2);
      r.equal(
        "the car in the smoke with flares out is wrapped anyway",
        [hits(d, 1), session.racers[1]!.hp.wrapLeft > 0].join(),
        "1,true",
      );
    });
  });

  // 2 charges, 0.6 s cooldown, the empty mount clears.
  await run("chainshot: two charges, a cooldown between", async (r) => {
    await withScene(ctx, external(1), ({ d, place }) => {
      place(0, 0, 0);
      d.advance(0.3);
      d.giveItemTo(0, "chainshot");
      d.pressUseItem(0);
      d.advance(2 * DT);
      d.pressUseItem(0);
      d.advance(2 * DT);
      r.equal(
        "the second press inside the cooldown does nothing",
        [d.snapshot().weapons, car(d, 0).loadout.roof?.charges].join(),
        "1,1",
      );
      d.advance(C.cooldown + 0.1);
      d.pressUseItem(0);
      d.advance(2 * DT);
      r.equal(
        "after it, the second charge fires and the mount clears",
        [d.snapshot().weapons, car(d, 0).loadout.roof === null].join(),
        "2,true",
      );
    });
  });

  // Bots (docs/AI.md "Chain shot"): a bot with the item behind a pair of cars side by side fires; one never fires at a parked dummy.
  const botSpec = (difficulty: BotDifficulty): RacerSpec[] => [
    { name: "b", control: "ai", carClass: "striker", ai: { difficulty } },
    { name: "x", control: "external", carClass: "striker" },
    { name: "y", control: "external", carClass: "striker" },
  ];
  await run("chainshot: a bot fires it at a pair", async (r) => {
    await withScene(ctx, botSpec("hard"), ({ d, place, session }) => {
      place(0, 0, 0, 20);
      place(1, 45, -1.3, 14);
      place(2, 45, 1.3, 14);
      d.setRacerInput(1, { throttle: 0.15 });
      d.setRacerInput(2, { throttle: 0.15 });
      d.advance(0.5);
      d.giveItemTo(0, "chainshot");
      let fired = -1;
      for (let i = 0; i < 480 && fired < 0; i++) {
        d.advance(DT);
        if ((car(d, 0).loadout.roof?.charges ?? 2) < 2) fired = i * DT;
      }
      r.ok("the bot fired the chain", fired >= 0, fired.toFixed(2));
      d.advance(1.5);
      r.ok(
        "and caught at least one of the pair",
        hits(d, 1) + hits(d, 2) >= 1,
        String(hits(d, 1) + hits(d, 2)),
        ">= 1",
      );
      void session;
    });
  });
  await run("chainshot: a bot holds fire at a dummy", async (r) => {
    await withScene(ctx, botSpec("hard").slice(0, 1), ({ d, place, session }) => {
      const n = session.racers.length;
      place(0, 0, 0, 20);
      place(n, 45, 0);
      d.advance(0.5);
      d.giveItemTo(0, "chainshot");
      d.advance(2.2);
      r.equal("the bot kept both charges", car(d, 0).loadout.roof?.charges, 2);
      r.equal("the dummy is untouched", hits(d, n), 0);
    });
  });

  await run("chainshot: determinism", async (r) => {
    const a = await pairRun(ctx, 2.5, 2.5);
    const b = await pairRun(ctx, 2.5, 2.5);
    r.ok("the same pair run twice is identical", a.trace.length > 0 && a.trace.join() === b.trace.join());
    r.equal("the rope existed in both", a.rope + b.rope >= 2, true);
  });

  return results;
}
