// How well the client simulates REMOTE cars, with no network and no wall clock (`predict:` in npm run sim; v21 follow-up to
// docs/PLAN-v20-netcode-prediction.md part C):
//  (1) a near car (a dynamic body rebuilt from the wire state and stepped with its last input repeated) against the server's car,
//      tick by tick: launching from the grid at full throttle, being pushed from behind, and a pack launch with AI bots, per class;
//  (2) a proxy (a car outside the near tier, dead-reckoned from its newest snapshot) through a snapshot gap, as after a link stall.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { botAssist } from "../ai/skill";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { CarClassId } from "../vehicle/CarClass";
import { CAR_CLASSES } from "../vehicle/CarClass";
import type { CarState } from "../vehicle/CarState";
import type { InputState, RacePhase, RacerSpec } from "../types";
import { NEUTRAL_INPUT } from "../types";
import { carStateFromNet, nearInput } from "../net/nearCars";
import { newProxyPose, remotePoseAt } from "../net/predictionWorld";
import type { NetCar, NetSnapshot } from "../net/protocol";
import { CAR_FLAG_WRECKED, TICK_RATE } from "../net/protocol";
import { packSpecs } from "./aiScenarios";

/** The near-car launch fixture keeps the original four classes (the v37 classes are not what it measures). */
const FIXTURE_CLASSES: readonly CarClassId[] = ["striker", "bulwark", "wasp", "lance"];
import type { Check, ScenarioResult } from "./scenarios";

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export const REMOTE_SCENARIO_NAMES = [
  "predict: near-car launch and push from the wire, per class (no network)",
  "predict: proxy pose through a snapshot gap (no network)",
];

const PINEWOOD = "pinewood-ridge";
type Wire = ReturnType<RaceSession["captureNet"]>["cars"][number];

const pct = (v: readonly number[], p: number): number => {
  const a = [...v].sort((x, y) => x - y);
  return a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))]! : 0;
};
const mean = (v: readonly number[]): number => (v.length ? v.reduce((x, y) => x + y, 0) / v.length : 0);
const hSpeed = (v: ArrayLike<number>): number => Math.hypot(v[0]!, v[2]!);

/** The number a near car's simulation is measured by: the server's speed less the simulated car's (> 0: the copy is slower). */
interface Dev {
  dv: number;
  dp: number;
}

// ------------------------------------------------------------------------------------------------ (1) near-car launch

interface Rec {
  s0: CarState;
  s1: CarState;
  wire: Wire;
  prev: Wire | null;
}

/**
 * One two-car case: the server's run (P = racer 0 at full throttle, N = racer 1 under test), then the client's: P at the
 * server's exact state each tick (the own car), N rebuilt from the wire at every snapshot (every 2 ticks, as a joint replay does)
 * and stepped on the repeated last input. Returns N's deviation after 25 and 60 ticks, and the closest the cars came (m).
 */
async function twoCarCase(
  ctx: Ctx,
  cls: CarClassId,
  kind: "grid" | "push",
): Promise<{ at25: Dev; at60: Dev; minGap: number; speed60: number }> {
  const mk = (): Promise<RaceSession> =>
    RaceSession.create({
      engine: ctx.engine,
      map: getMap(PINEWOOD)!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      racers: [
        { name: "P", control: "external", carClass: kind === "push" ? "bulwark" : "striker" },
        { name: "N", control: "external", carClass: cls },
      ],
      dummies: false,
    });
  const setup = (s: RaceSession): void => {
    s.debug.reset({ countdown: false });
    if (kind === "push") {
      // N (no throttle) ahead on the road, P 5 m behind it at full throttle: the push
      const a = s.track.spotAt(30, 0);
      s.debug.teleportCar(1, a.position.x, a.position.z, a.heading, 0);
      const b = s.track.spotAt(25, 0);
      s.debug.teleportCar(0, b.position.x, b.position.z, b.heading, 0);
    }
  };
  const T = 90;
  const full: InputState = { ...NEUTRAL_INPUT, throttle: 1 };
  const inN: InputState = kind === "push" ? { ...NEUTRAL_INPUT } : full;
  const auth = await mk();
  const pred = await mk();
  try {
    setup(auth);
    setup(pred);
    const rec: Rec[] = [{ s0: auth.debug.carState(0), s1: auth.debug.carState(1), wire: auth.captureNet().cars[1]!, prev: null }];
    let minGap = Infinity;
    for (let t = 0; t < T; t++) {
      auth.pushInput(0, t, full);
      auth.pushInput(1, t, inN);
      auth.stepTick();
      rec.push({ s0: auth.debug.carState(0), s1: auth.debug.carState(1), wire: auth.captureNet().cars[1]!, prev: rec[rec.length - 1]!.wire });
      const a = auth.racers[0]!.position;
      const b = auth.racers[1]!.position;
      minGap = Math.min(minGap, Math.hypot(a.x - b.x, a.z - b.z));
    }
    const car = pred.racers[1]!;
    const own = pred.racers[0]!;
    const nIn = { ...NEUTRAL_INPUT, ...inN };
    const reset = (t: number): void => {
      car.restorePhysicsPose();
      const r = rec[t]!;
      car.setState(carStateFromNet(r.wire, car.getState(), TUNING.net.prediction.near.boostAssumedS, r.prev), true);
      car.settleSuspension();
      for (const pad of pred.boostPadList) pad.setInside(car, pad.overlaps(car));
      if (t > 0) nearInput(r.wire.in, nIn);
      pred.setPreviousInput(1, nIn);
    };
    reset(0);
    const dev = (t: number): Dev => {
      const want = rec[t + 1]!.s1;
      return {
        dv: hSpeed(want.linVel) - Math.hypot(car.velocity.x, car.velocity.z),
        dp: Math.hypot(car.position.x - want.pos[0]!, car.position.z - want.pos[2]!),
      };
    };
    let at25: Dev = { dv: 0, dp: 0 };
    let at60: Dev = { dv: 0, dp: 0 };
    for (let t = 0; t < T; t++) {
      if (t > 0 && t % 2 === 0) reset(t);
      own.restorePhysicsPose();
      own.setState(rec[t]!.s0, true);
      pred.stepPredicted([0, 1], [full, nIn], { phase: "racing" });
      if (t === 24) at25 = dev(t);
      if (t === 59) at60 = dev(t);
    }
    return { at25, at60, minGap, speed60: hSpeed(rec[60]!.s1.linVel) };
  } finally {
    auth.dispose();
    pred.dispose();
  }
}

/**
 * The pack launch: eight AI bots from the grid (countdown, then GO), the client's copy of ALL of them rebuilt from the wire at
 * windows through the first 2.5 s of the race and stepped 25 ticks, with (a) the exact CarState and the repeated input, (b) the
 * wire state and the true inputs, (c) the wire state and the repeated input. (a) vs (b) is the rebuild, (b) vs (c) the unknown
 * future input. Since the launch change (v25 WP-L) the bots hold full throttle through the countdown and at GO, so the repeated
 * input is no longer biased low (no reaction-time pause, no ramp): the error of a changed-input window is symmetric.
 */
async function packLaunch(ctx: Ctx): Promise<Record<string, { dv: number[]; dp: number[]; constDv: number[]; changedDv: number[] }>> {
  const specs = packSpecs(undefined, FIXTURE_CLASSES);
  const mk = (ai: boolean): Promise<RaceSession> =>
    RaceSession.create({
      engine: ctx.engine,
      map: getMap(PINEWOOD)!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      racers: ai ? specs : specs.map(
            (s): RacerSpec => ({
              name: s.name,
              control: "external",
              carClass: s.carClass,
              assist: botAssist(s.ai?.difficulty ?? "medium"),
            }),
          ),
      gridSeed: 4242,
      dummies: false,
    });
  const auth = await mk(true);
  const pred = await mk(false);
  try {
    auth.debug.reset({ countdown: true });
    pred.debug.reset({ countdown: true });
    const n = auth.racers.length;
    const states: CarState[][] = [];
    const wires: Wire[][] = [];
    const phases: RacePhase[] = [];
    const ins: InputState[][] = [];
    const take = (): void => {
      states.push(Array.from({ length: n }, (_, i) => auth.debug.carState(i)));
      wires.push(auth.captureNet().cars as Wire[]);
    };
    take();
    const TOTAL = Math.round(TUNING.race.countdownSeconds * TICK_RATE) + 190;
    for (let t = 0; t < TOTAL; t++) {
      phases.push(auth.racePhase);
      auth.stepTick();
      take();
      ins.push(wires[wires.length - 1]!.map((w) => nearInput(w.in, { ...NEUTRAL_INPUT })));
    }
    const go = phases.findIndex((p) => p === "racing");
    const idx = Array.from({ length: n }, (_, i) => i);
    const out: Record<string, { dv: number[]; dp: number[]; constDv: number[]; changedDv: number[] }> = {};
    const H = 25;
    for (const variant of ["exact+repeat", "wire+true", "wire+repeat"]) {
      const [st, inp] = variant.split("+") as ["exact" | "wire", "true" | "repeat"];
      const acc = { dv: [] as number[], dp: [] as number[], constDv: [] as number[], changedDv: [] as number[] };
      out[variant] = acc;
      for (let S = go + 2; S < go + 150; S += 12) {
        const rep: InputState[] = [];
        for (let i = 0; i < n; i++) {
          const car = pred.racers[i]!;
          car.restorePhysicsPose();
          if (st === "exact") car.setState(states[S]![i]!, true);
          else {
            car.setState(carStateFromNet(wires[S]![i]!, car.getState(), TUNING.net.prediction.near.boostAssumedS, wires[S - 2]![i]!), true);
            car.settleSuspension();
          }
          const r = nearInput(wires[S]![i]!.in, { ...NEUTRAL_INPUT });
          rep.push(r);
          pred.setPreviousInput(i, r);
        }
        const changed: boolean[] = rep.map(() => false);
        for (let k = 0; k < H; k++) {
          for (let i = 0; i < n; i++) {
            const a = ins[S + k]![i]!;
            const b = rep[i]!;
            if (Math.abs(a.throttle - b.throttle) > 0.03 || Math.abs(a.brake - b.brake) > 0.03 || Math.abs(a.steer - b.steer) > 0.05 || a.drift !== b.drift) changed[i] = true;
          }
          pred.stepPredicted(idx, inp === "true" ? idx.map((i) => ins[S + k]![i]!) : rep, { phase: phases[S + k]! });
        }
        for (let i = 0; i < n; i++) {
          if ((wires[S + H]![i]!.f & 8) !== 0) continue; // wrecked
          const want = states[S + H]![i]!;
          const c = pred.racers[i]!;
          const dv = hSpeed(want.linVel) - Math.hypot(c.velocity.x, c.velocity.z);
          acc.dv.push(dv);
          acc.dp.push(Math.hypot(c.position.x - want.pos[0]!, c.position.z - want.pos[2]!));
          (changed[i] ? acc.changedDv : acc.constDv).push(dv);
        }
      }
    }
    return out;
  } finally {
    auth.dispose();
    pred.dispose();
  }
}

export async function nearLaunchScenario(ctx: Ctx): Promise<ScenarioResult> {
  const checks: Check[] = [];
  let error: string | undefined;
  try {
    const ok = (name: string, cond: boolean, value: string, expect: string): void => {
      checks.push({ name, ok: cond, value, expect });
    };
    for (const kind of ["grid", "push"] as const) {
      const rows: string[] = [];
      for (const cls of CAR_CLASSES) {
        const r = await twoCarCase(ctx, cls, kind);
        rows.push(
          `${cls} dv ${r.at25.dv.toFixed(3)} / ${r.at60.dv.toFixed(3)} m/s, dp ${r.at25.dp.toFixed(3)} / ${r.at60.dp.toFixed(3)} m`,
        );
        ok(
          `${kind} launch, ${cls}: the copy rebuilt from the wire every snapshot is as fast as the server's car (25 and 60 ticks)`,
          Math.abs(r.at25.dv) < 0.05 && Math.abs(r.at60.dv) < 0.05,
          `${r.at25.dv.toFixed(3)} / ${r.at60.dv.toFixed(3)} m/s`,
          "< 0.05 m/s",
        );
        ok(
          `${kind} launch, ${cls}: ... and where it is (25 and 60 ticks)`,
          r.at25.dp < 0.02 && r.at60.dp < 0.02,
          `${r.at25.dp.toFixed(3)} / ${r.at60.dp.toFixed(3)} m`,
          "< 0.02 m",
        );
        if (kind === "push" && cls === "striker")
          ok("push case: the car with no throttle is shoved (it moves at 60 ticks)", r.speed60 > 1 && r.minGap < 4.9, `${r.speed60.toFixed(2)} m/s, gap ${r.minGap.toFixed(2)} m`, "> 1 m/s");
      }
      console.log(`  near-car ${kind} (deviation of the client's copy after 25 / 60 ticks; > 0 = copy slower): ${rows.join("; ")}`);
    }
    const pack = await packLaunch(ctx);
    const e = pack["exact+repeat"]!;
    const wt = pack["wire+true"]!;
    const wr = pack["wire+repeat"]!;
    console.log(
      `  near-car pack launch, ${wr.dv.length} car windows of 25 ticks: rebuild from the wire with the true inputs: dv mean ${mean(wt.dv).toFixed(3)} p95 |dv| ${pct(wt.dv.map(Math.abs), 0.95).toFixed(3)} m/s, dp p95 ${pct(wt.dp, 0.95).toFixed(3)} m; ` +
        `repeated input: constant-input windows (${wr.constDv.length}) |dv| p95 ${pct(wr.constDv.map(Math.abs), 0.95).toFixed(3)} m/s; windows where the bot changed its input (${wr.changedDv.length}) mean ${mean(wr.changedDv).toFixed(3)} p05 ${pct(wr.changedDv, 0.05).toFixed(2)} p95 ${pct(wr.changedDv, 0.95).toFixed(2)} m/s, dp p95 ${pct(wr.dp, 0.95).toFixed(3)} m`,
    );
    ok("pack: a wire rebuild with the true inputs matches the exact-state restore (speed, p95 |dv|)", pct(wt.dv.map(Math.abs), 0.95) < 0.05 && pct(e.dv.map(Math.abs), 0.95) > 0.2, `${pct(wt.dv.map(Math.abs), 0.95).toFixed(3)} (exact state, repeated input: ${pct(e.dv.map(Math.abs), 0.95).toFixed(2)})`, "< 0.05 m/s");
    ok("pack: a wire rebuild with the true inputs follows the server's car (p95 position error after 25 ticks)", pct(wt.dp, 0.95) < 0.03, pct(wt.dp, 0.95).toFixed(4), "< 0.03 m");
    ok("pack: a wire rebuild and an exact restore give the same car with the same (repeated) input (mean |difference| of speeds)", Math.abs(mean(e.dv) - mean(wr.dv)) < 0.02, `${mean(e.dv).toFixed(3)} vs ${mean(wr.dv).toFixed(3)}`, "< 0.02 m/s");
    ok("pack: a bot that keeps its input is simulated exactly (|dv| p95 over windows without an input change; sub-threshold steer drift of an expert at speed gives ~0.13)", wr.constDv.length >= 10 && pct(wr.constDv.map(Math.abs), 0.95) < 0.15, `${wr.constDv.length} windows, ${pct(wr.constDv.map(Math.abs), 0.95).toFixed(3)}`, "< 0.15 m/s");
    // before the launch change the bots waited for their reaction time and then ramped, so repeating the input ran slow (mean > 0.05);
    // now they launch at full throttle at GO: repeating the last input is unbiased and only the changed windows scatter
    ok("pack: repeating the last input of a bot is unbiased (changed-input windows: |mean dv| small, scatter present)", wr.changedDv.length >= 20 && Math.abs(mean(wr.changedDv)) < 0.1 && pct(wr.changedDv, 0.95) > 0.3, `${wr.changedDv.length} windows, mean ${mean(wr.changedDv).toFixed(3)}, p95 ${pct(wr.changedDv, 0.95).toFixed(2)}`, "|mean| < 0.1, p95 > 0.3 m/s");
  } catch (e) {
    error = e instanceof Error ? (e.stack ?? e.message) : String(e);
  }
  return { name: REMOTE_SCENARIO_NAMES[0]!, ok: !error && checks.every((c) => c.ok), checks, ...(error ? { error } : {}) };
}

// ------------------------------------------------------------------------------------------------ (2) proxy through a gap

/** A minimal snapshot holding what `remotePoseAt` reads. */
function fakeSnap(tick: number, cars: NetCar[]): NetSnapshot {
  return { type: "snapshot", tick, cars } as unknown as NetSnapshot;
}

export async function proxyGapScenario(ctx: Ctx): Promise<ScenarioResult> {
  const checks: Check[] = [];
  let error: string | undefined;
  try {
    const session = await RaceSession.create({
      engine: ctx.engine,
      map: getMap(PINEWOOD)!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      racers: packSpecs(undefined, FIXTURE_CLASSES),
      gridSeed: 4242,
      dummies: false,
    });
    const wires: NetCar[][] = [];
    try {
      session.debug.reset({ countdown: false });
      wires.push(session.captureNet().cars as NetCar[]);
      for (let t = 0; t < 60 * 50; t++) {
        session.stepTick();
        wires.push(session.captureNet().cars as NetCar[]);
      }
    } finally {
      session.dispose();
    }
    const n = wires[0]!.length;
    const snapAt = (t: number): NetSnapshot => fakeSnap(t, wires[t]!);
    const horizon = TUNING.net.prediction.deadReckonS * TICK_RATE;
    const out = newProxyPose();
    const gaps = [10, 15, 20, 30];
    const rows: string[] = [];
    const err = new Map<number, { now: number[]; old: number[] }>();
    for (const g of gaps) {
      const e = { now: [] as number[], old: [] as number[] };
      err.set(g, e);
      for (let S = 0; S + g < wires.length; S += 6) {
        // the newest snapshot the client holds is tick S (every 2 ticks before it); the own car is g ticks ahead of it
        const snaps = [snapAt(S - 4 < 0 ? 0 : S - 4), snapAt(S - 2 < 0 ? 0 : S - 2), snapAt(S)];
        for (let i = 0; i < n; i++) {
          const w = wires[S]![i]!;
          if (Math.hypot(w.v[0], w.v[2]) < 15) continue;
          const truth = wires[S + g]![i]!;
          // a wreck or a respawn teleport inside the gap is the server's event, not dead reckoning's
          let clean = (w.f & CAR_FLAG_WRECKED) === 0 && (truth.f & CAR_FLAG_WRECKED) === 0;
          for (let t = S; clean && t < S + g; t++) {
            const a = wires[t]![i]!.p;
            const b = wires[t + 1]![i]!.p;
            if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) > TUNING.net.prediction.hardTeleportM) clean = false;
          }
          if (!clean) continue;
          remotePoseAt(snaps, i, S + g, horizon, out);
          e.now.push(Math.hypot(out.p[0] - truth.p[0], out.p[1] - truth.p[1], out.p[2] - truth.p[2]));
          remotePoseAt(snaps, i, S + g, 15, out); // the old horizon (0.25 s) with the same maths
          e.old.push(Math.hypot(out.p[0] - truth.p[0], out.p[1] - truth.p[1], out.p[2] - truth.p[2]));
        }
      }
      rows.push(
        `${g} ticks: p50 ${pct(e.now, 0.5).toFixed(2)} p95 ${pct(e.now, 0.95).toFixed(2)} max ${Math.max(...e.now).toFixed(2)} m (capped at 15 ticks: p50 ${pct(e.old, 0.5).toFixed(2)} p95 ${pct(e.old, 0.95).toFixed(2)})`,
      );
    }
    console.log(`  proxy pose error through a snapshot gap (pack race, ${err.get(10)!.now.length} samples per gap, horizon ${horizon} ticks): ${rows.join("; ")}`);
    const bounds: Record<number, number> = { 10: 0.4, 15: 0.8, 20: 1.3, 30: 2.6 };
    for (const g of gaps) {
      const e = err.get(g)!;
      checks.push({
        name: `a proxy ${g} ticks past its newest snapshot is within ${bounds[g]} m of the server's car (p95)`,
        ok: e.now.length > 200 && pct(e.now, 0.95) < bounds[g]!,
        value: `${pct(e.now, 0.95).toFixed(2)} m (${e.now.length} samples)`,
        expect: `< ${bounds[g]} m`,
      });
    }
    const e30 = err.get(30)!;
    checks.push({
      name: "a longer horizon than the old 15-tick cap pays off: 30 ticks past the snapshot the error is far below the frozen proxy's (p50)",
      ok: pct(e30.now, 0.5) * 4 < pct(e30.old, 0.5),
      value: `${pct(e30.now, 0.5).toFixed(2)} vs ${pct(e30.old, 0.5).toFixed(2)} m`,
      expect: "< 1/4",
    });
  } catch (e) {
    error = e instanceof Error ? (e.stack ?? e.message) : String(e);
  }
  return { name: REMOTE_SCENARIO_NAMES[1]!, ok: !error && checks.every((c) => c.ok), checks, ...(error ? { error } : {}) };
}

