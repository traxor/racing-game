// Unit suite: AI bot skill resolution and per-bot seeding. Pure logic.
import { BotDriver, hashIndex } from "../ai/BotDriver";
import { maxSteerAngle, newControlMemory, resetControlMemory } from "../ai/Controller";
import { DelayLine, OuNoise, delayTicks, lagAlpha, rateLimit, rollCorner } from "../ai/HumanModel";
import { Traffic } from "../ai/Perception";
import { offsetBounds } from "../ai/Tactics";
import { boxBesideStopped, rampHash } from "../ai/Combat";
import { TrafficFrame } from "../ai/Perception";
import { resolveBotSkill } from "../ai/skill";
import type { TrackLayout } from "../track/TrackLayout";
import type { Car } from "../vehicle/Car";
import { mulberry32 } from "../core/rng";
import { BOT_DIFFICULTIES, isBotDifficulty } from "../ai/types";
import type { BotSkill } from "../ai/types";
import { TUNING } from "../config/tuning";
import { CAR_CLASSES, resolveCarSpec } from "../vehicle/CarClass";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function aiChecks(r: UnitRecorder): void {
  for (const d of BOT_DIFFICULTIES) r.ok(`${d} is a difficulty`, isBotDifficulty(d));
  for (const bad of ["Easy", "", "insane", 0, null, undefined, {}, ["easy"]])
    r.ok(`not a difficulty: ${JSON.stringify(bad) ?? "undefined"}`, !isBotDifficulty(bad));
  r.eq("difficulty table has every difficulty", Object.keys(TUNING.ai.difficulty), [...BOT_DIFFICULTIES]);
  r.eq("class grip has every class", Object.keys(TUNING.ai.classGrip).sort(), [...CAR_CLASSES].sort());

  const j = TUNING.ai.skillJitter;
  const keys = Object.keys(TUNING.ai.difficulty.medium).filter((k) => k !== "assist") as Exclude<keyof BotSkill, "assist">[];
  for (const d of BOT_DIFFICULTIES) {
    const a = resolveBotSkill(d, mulberry32(42));
    r.eq(`${d}: same seed, same skill`, resolveBotSkill(d, mulberry32(42)), a);
    r.ok(`${d}: another seed differs`, JSON.stringify(resolveBotSkill(d, mulberry32(43))) !== JSON.stringify(a));
    let within = true;
    let gripOk = true;
    for (let seed = 0; seed < 200; seed++) {
      const s = resolveBotSkill(d, mulberry32(seed));
      for (const k of keys) {
        const base = TUNING.ai.difficulty[d][k];
        if (k !== "gripUsage" && k !== "aggression" && Math.abs(s[k] - base) > Math.abs(base) * j + 1e-9)
          within = false;
        if (k === "gripUsage" && (s[k] > base * (1 + j) + 1e-9 || s[k] < base * (1 - j) - 1e-9)) within = false;
      }
      if (s.gripUsage > 1) gripOk = false;
    }
    r.ok(`${d}: every field within +-${j} of the table`, within);
    r.ok(`${d}: gripUsage <= 1 for all seeds`, gripOk);
  }
  r.ok(
    "difficulty ordering: expert grips harder and reacts faster than easy",
    TUNING.ai.difficulty.expert.gripUsage > TUNING.ai.difficulty.easy.gripUsage &&
      TUNING.ai.difficulty.expert.reactionMs < TUNING.ai.difficulty.easy.reactionMs,
  );

  const skills = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => JSON.stringify(new BotDriver(i, "hard", "striker", 1337).skill));
  r.eq("bot skills differ per racer index", new Set(skills).size, 8);
  r.eq("hashIndex differs per index", new Set([0, 1, 2, 3, 4, 5, 6, 7].map(hashIndex)).size, 8);
  const bot = new BotDriver(3, "medium", "wasp", 1337);
  const before = JSON.stringify(bot.skill);
  r.eq("same index and seed reproduce", JSON.stringify(new BotDriver(3, "medium", "wasp", 1337).skill), before);
  bot.reset();
  r.eq("reset re-resolves the same skill", JSON.stringify(bot.skill), before);
  r.ok("another seed changes the skill", JSON.stringify(new BotDriver(3, "medium", "wasp", 7).skill) !== before);

  // controller helpers
  for (const c of CAR_CLASSES) {
    const spec = resolveCarSpec(c);
    r.eq(`${c}: max steer angle at rest is the spec's`, maxSteerAngle(spec, 0, 1), spec.maxSteerAngle);
    r.ok(
      `${c}: max steer angle at top speed is the spec's`,
      Math.abs(maxSteerAngle(spec, spec.maxSpeedKmh / 3.6, 1) - spec.steerAngleAtTopSpeed) < 1e-9,
    );
    r.ok(
      `${c}: damage scales the max steer angle`,
      Math.abs(maxSteerAngle(spec, 10, 0.5) * 2 - maxSteerAngle(spec, 10, 1)) < 1e-9,
    );
  }
  const mem = newControlMemory();
  mem.hint = 7;
  mem.integral = 0.3;
  mem.gripScale = 0.9;
  mem.gripRaw = 0.9;
  resetControlMemory(mem);
  r.ok(
    "controller memory reset clears hint, integral and grip scale",
    mem.hint === -1 && mem.integral === 0 && mem.gripScale === 1 && mem.gripRaw === 1,
  );
  const ctl = TUNING.ai.control;
  r.ok("control: grip scale bounds bracket 1", ctl.gripMin < 1 && ctl.gripMax >= 1);
  r.ok("control: look-ahead bounds are ordered", ctl.lookAheadMin < ctl.lookAheadMax);
  r.ok("control: brake start is below 1 (demand 1 = full brake)", ctl.brakeStart > 0 && ctl.brakeStart < 1);
  humanChecks(r);
}

function humanChecks(r: UnitRecorder): void {
  // DelayLine
  const dl = new DelayLine<number>(3, -1);
  r.eq("delay line: the fill comes out for `length` pushes", [dl.push(1), dl.push(2), dl.push(3)], [-1, -1, -1]);
  r.eq("delay line: then the values come back `length` pushes later", [dl.push(4), dl.push(5), dl.push(6)], [1, 2, 3]);
  dl.clear();
  r.eq("delay line: clear refills", dl.push(9), -1);
  r.eq("delay line: length 0 passes through", new DelayLine<number>(0, 0).push(7), 7);
  r.eq("delay ticks: 120 ms at 60 Hz", delayTicks(120, 1 / 60), 7);
  const dls = new DelayLine<string>(1, "-");
  r.eq("delay line works for any type", [dls.push("a"), dls.push("b")], ["-", "a"]);

  // Ornstein-Uhlenbeck noise: zero mean, the target variance and correlation time
  const sigma = 0.05;
  const tau = 0.4;
  const dt = 1 / 60;
  const ou = new OuNoise(sigma, tau);
  const rng = mulberry32(2024);
  const N = 200000;
  let sum = 0;
  let sum2 = 0;
  let lag = 0;
  let prev = 0;
  for (let i = 0; i < N; i++) {
    const x = ou.step(rng, dt);
    sum += x;
    sum2 += x * x;
    lag += x * prev;
    prev = x;
  }
  const m = sum / N;
  const v = sum2 / N - m * m;
  r.ok("OU noise: mean near 0", Math.abs(m) < 0.1 * sigma, m.toFixed(5), `|m| < ${0.1 * sigma}`);
  r.ok(
    "OU noise: stationary std near sigma",
    Math.abs(Math.sqrt(v) / sigma - 1) < 0.06,
    (Math.sqrt(v) / sigma).toFixed(3),
    "1 +- 0.06",
  );
  const rho = lag / N / v;
  const want = Math.exp(-dt / tau);
  r.ok("OU noise: lag-1 autocorrelation is exp(-dt/tau)", Math.abs(rho - want) < 0.01, rho.toFixed(4), want.toFixed(4));
  const a = new OuNoise(1, 0.3);
  const b = new OuNoise(1, 0.3);
  const ra = mulberry32(5);
  const rb = mulberry32(5);
  let same = true;
  for (let i = 0; i < 100; i++) if (a.step(ra, dt) !== b.step(rb, dt)) same = false;
  r.ok("OU noise: same seed, same sequence", same);

  // rate limiter and lag
  r.eq("rate limit: a small step passes", rateLimit(0, 0.01, 4, dt), 0.01);
  r.ok("rate limit: a big step is limited to rate x dt", Math.abs(rateLimit(0, 1, 3, 0.1) - 0.3) < 1e-12);
  r.ok("rate limit: also downward", Math.abs(rateLimit(0.5, -1, 3, 0.1) - 0.2) < 1e-12);
  let x = 0;
  let maxStep = 0;
  for (let i = 0; i < 600; i++) {
    const nx = rateLimit(x, i % 120 < 60 ? 1 : -1, 5, dt);
    maxStep = Math.max(maxStep, Math.abs(nx - x) / dt);
    x = nx;
  }
  r.ok("rate limit: a square wave never exceeds the rate", maxStep <= 5 + 1e-9, maxStep.toFixed(3), "<= 5");
  r.ok("lag: tau 0 follows at once", lagAlpha(0, dt) === 1);
  r.ok("lag: alpha is 1 - exp(-dt/tau)", Math.abs(lagAlpha(0.1, dt) - (1 - Math.exp(-dt / 0.1))) < 1e-12);

  // per-corner rolls
  const sk = resolveBotSkill("easy", mulberry32(1));
  const rollA = [0, 1, 2, 3].map(() => 0);
  const ra1 = mulberry32(77);
  const ra2 = mulberry32(77);
  const seqA = rollA.map(() => JSON.stringify(rollCorner(ra1, sk)));
  const seqB = rollA.map(() => JSON.stringify(rollCorner(ra2, sk)));
  r.eq("corner rolls: same seed, same plans", seqA, seqB);
  r.ok("corner rolls: another seed differs", JSON.stringify(rollCorner(mulberry32(78), sk)) !== seqA[0]);
  let draws = 0;
  const counting = (): number => {
    draws++;
    return 0.5;
  };
  rollCorner(counting, sk);
  const d1 = draws;
  rollCorner(() => (draws++, 0.001), sk);
  r.eq("corner rolls: a fixed number of draws whatever the outcome", draws - d1, d1);
  const H = TUNING.ai.human;
  let inRange = true;
  let mistakes = 0;
  const n = 20000;
  const rr = mulberry32(3);
  for (let i = 0; i < n; i++) {
    const p = rollCorner(rr, { ...sk, mistakeRate: 0.1 });
    if (p.mistake !== "none") mistakes++;
    if (p.mistake === "lateBrake" && (p.size < H.lateBrakeM[0]! || p.size > H.lateBrakeM[1]!)) inRange = false;
    if (p.mistake === "wideExit" && (p.size < H.wideExitM[0]! || p.size > H.wideExitM[1]!)) inRange = false;
    if (p.mistake === "lift" && (p.size < H.liftS[0]! || p.size > H.liftS[1]!)) inRange = false;
    if (Math.abs(p.entryOffsetM) > sk.lineErrorM + 1e-9) inRange = false;
  }
  r.ok(
    "corner rolls: mistake rate matches",
    Math.abs(mistakes / n - 0.1) < 0.01,
    (mistakes / n).toFixed(4),
    "0.1 +- 0.01",
  );
  r.ok("corner rolls: sizes and line error stay in their ranges", inRange);
  r.eq("corner rolls: zero rate never mistakes", rollCorner(mulberry32(9), { ...sk, mistakeRate: 0 }).mistake, "none");

  // ramp decisions (ai/Combat): a seeded draw per bot seed, racer, ramp and approach, uniform enough that the take chance
  // (TUNING.ai.ramps.takeChance by aggression) is what bots do over many approaches, and the same every run
  {
    const [c0, c1] = TUNING.ai.ramps.takeChance;
    let below0 = 0;
    let below1 = 0;
    let inRange = true;
    const N = 4000;
    for (let k = 0; k < N; k++) {
      const x = rampHash(TUNING.sim.rngSeed ^ hashIndex(k % 8), k % 8, k % 3, Math.floor(k / 24));
      if (!(x >= 0 && x < 1)) inRange = false;
      if (x < c0!) below0++;
      if (x < c1!) below1++;
    }
    r.ok("ramp draws: in [0, 1)", inRange);
    r.range(`ramp draws: share taken at aggression 0 (chance ${c0})`, below0 / N, c0! - 0.03, c0! + 0.03);
    r.range(`ramp draws: share taken at aggression 1 (chance ${c1})`, below1 / N, c1! - 0.03, c1! + 0.03);
    r.eq("ramp draws: deterministic", rampHash(123, 4, 1, 7), rampHash(123, 4, 1, 7));
    r.ok("ramp draws: the approach number changes the draw", rampHash(123, 4, 1, 7) !== rampHash(123, 4, 1, 8));
  }

  // perception: the delay ring returns the frame `age` ticks old, and clamps to what exists
  const fakeTrack = {
    length: 1000,
    nearest: (p: { x: number; z: number }) => ({
      index: 0,
      distance: 0,
      lateral: p.x,
      progress: p.z / 1000,
      heading: 0,
      height: 0,
    }),
  } as unknown as TrackLayout;
  const fakeCar = (z: number): Car =>
    ({
      position: { x: 1.5, y: 0, z },
      velocity: { x: 0, y: 0, z: 30 },
      heading: 0,
      spec: { length: 4.4, width: 1.9 },
      wrecked: false,
    }) as unknown as Car;
  const tr = new Traffic(2, 8);
  r.ok("traffic: no frame before the first capture", tr.frameAt(0) === null);
  for (let t = 0; t < 12; t++) tr.capture([fakeCar(100 + t), fakeCar(300)], 2, fakeTrack, (c) => c.position.z);
  r.eq("traffic: age 0 is the newest frame", tr.frameAt(0)!.s[0], 111);
  r.eq("traffic: age 5 is five ticks old", tr.frameAt(5)!.s[0], 106);
  r.eq("traffic: an age beyond the history clamps to the oldest", tr.frameAt(99)!.s[0], 104);
  r.eq(
    "traffic: lateral, along speed and race position are recorded",
    [tr.frameAt(0)!.d[0], tr.frameAt(0)!.vAlong[0], tr.frameAt(0)!.racePos[0], tr.frameAt(0)!.racePos[1]],
    [1.5, 30, 2, 1],
  );
  tr.clear();
  r.ok("traffic: clear forgets every frame", tr.frameAt(0) === null);
  // a box beside a car that stands still is not detoured for
  {
    const f = new TrafficFrame(3);
    f.count = 3;
    // car 1: parked at lap 500 m, lateral -4; car 2: moving at 40 m/s next to it
    f.s[1] = 500;
    f.d[1] = -4;
    f.extA[1] = 2.2;
    f.extL[1] = 1;
    f.s[2] = 501;
    f.d[2] = 0;
    f.vAlong[2] = 40;
    f.extA[2] = 2.2;
    f.extL[2] = 1;
    const e = (s: number, lat: number, self = 0): boolean => boxBesideStopped(f, self, s, lat, 3000, 0.95);
    r.ok("stopped-car box: a box at the parked car's side is skipped", e(498, -0.8));
    r.ok("stopped-car box: so is the box right beside it", e(500, -4));
    r.ok("stopped-car box: the row's far box is taken", !e(500, 3.5));
    r.ok("stopped-car box: a box well before the car is taken", !e(470, -0.8));
    r.ok("stopped-car box: a box well after the car is taken", !e(530, -0.8));
    r.ok("stopped-car box: a moving car does not block its box", !e(501, 1, 0));
    r.ok("stopped-car box: the bot itself does not block its box", !e(500, -4, 1));
    r.ok("stopped-car box: the lap wraps", boxBesideStopped(f, 0, 500 + 3000, -4, 3000, 0.95));
  }
}

/** Tactics.offsetBounds: the commanded traffic offset stays on the road where the racing line swings across it. */
function offsetBoundsChecks(r: UnitRecorder): void {
  const n = 40;
  const inf = new Float64Array(n).fill(Infinity);
  const hw = (): number => 7.5;
  const out = { lo: 0, hi: 0 };
  // a line on the centre: the room is the road half width less the margin, either side
  offsetBounds(inf, new Float64Array(n), hw, 0, 10, 1.2, 0, out);
  r.near("offset bounds, flat line: right room", out.hi, 6.3, 1e-9);
  r.near("offset bounds, flat line: left room", out.lo, -6.3, 1e-9);
  // the line sweeps from -4 (left) to +3 (right) over the next 10 waypoints: an offset held from before the swing has to fit
  // the whole stretch, so the leftmost point (-4) limits the left side and the rightmost (+3) the right side
  const line = new Float64Array(n);
  for (let j = 0; j < n; j++) line[j] = -4 + (7 * Math.min(j, 10)) / 10;
  offsetBounds(inf, line, hw, 0, 10, 1.2, 0, out);
  r.near("offset bounds, sweeping line: left limit", out.lo, -6.3 + 4, 1e-9);
  r.near("offset bounds, sweeping line: right limit", out.hi, 6.3 - 3, 1e-9);
  // the human model's own offset shifts both limits
  offsetBounds(inf, new Float64Array(n), hw, 0, 10, 1.2, 2, out);
  r.near("offset bounds, human offset: right room shrinks", out.hi, 4.3, 1e-9);
  r.near("offset bounds, human offset: left room grows", out.lo, -8.3, 1e-9);
  // a line already beyond the margin never forces an offset: 0 (the line) stays allowed
  offsetBounds(inf, new Float64Array(n).fill(7), hw, 0, 10, 1.2, 0, out);
  r.ok("offset bounds, line at the edge: right limit is 0", out.hi === 0);
  r.near("offset bounds, line at the edge: left limit", out.lo, -6.3 - 7, 1e-9);
  // bridge parapets: the narrower wall wins
  const wall = new Float64Array(n).fill(Infinity);
  wall[4] = 3;
  offsetBounds(wall, new Float64Array(n), hw, 0, 10, 1.2, 0, out);
  r.near("offset bounds, parapet: the wall margin wins", out.hi, 3, 1e-9);
  // the index wraps at the end of the lap
  const wrap = new Float64Array(n);
  wrap[0] = 4;
  offsetBounds(inf, wrap, hw, n - 2, 6, 1.2, 0, out);
  r.near("offset bounds, the lap wraps", out.hi, 6.3 - 4, 1e-9);
}

export function aiSuite(): UnitSuite {
  return {
    name: "unit: ai bots",
    run: (r) => {
      aiChecks(r);
      offsetBoundsChecks(r);
    },
  };
}
