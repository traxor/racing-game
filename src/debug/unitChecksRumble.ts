// Unit suites for gamepad rumble (v41): the mixer (input/rumbleMix.ts), the driver with a fake pad (input/rumbleDriver.ts),
// the event mapping (input/rumbleEvents.ts, race/rumbleFeed.ts) and the Vibration setting.
import { TUNING } from "../config/tuning";
import { impactCue, landingCue } from "../audio/mixLogic";
import { RumbleDriver } from "../input/rumbleDriver";
import type { RumbleEnv, RumblePad } from "../input/rumbleDriver";
import { blastPulse, crashPulse, damagePulse, incomingLevel, landingPulse, surfaceLevel } from "../input/rumbleEvents";
import { rumbleOn } from "../input/rumbleGate";
import { RumbleMixer, softClip } from "../input/rumbleMix";
import { DEFAULT_VIBRATION, sanitizeVibration, vibrationScale } from "../input/rumbleSetting";
import { RumbleFeed } from "../race/rumbleFeed";
import type { RumbleCar } from "../race/rumbleFeed";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const R = TUNING.input.rumble;

function run(m: RumbleMixer, seconds: number, dt = 1 / 60): { strong: number; weak: number }[] {
  const out: { strong: number; weak: number }[] = [];
  for (let t = 0; t < seconds - 1e-9; t += dt) {
    const o = m.step(dt);
    out.push({ strong: o.strong, weak: o.weak });
  }
  return out;
}

function mixer(r: UnitRecorder): void {
  const m = new RumbleMixer();
  r.eq("silent at rest", m.step(1 / 60), { strong: 0, weak: 0 });
  m.pulse("hit", 1);
  const o = run(m, 0.6);
  const peak = Math.max(...o.map((x) => x.strong));
  r.ok(
    "a hit peaks near its strength and the cap holds",
    peak > 0.8 && peak <= R.cap + 1e-9,
    String(peak),
    "0.8 .. cap",
  );
  r.ok("the first frame does not jump (attack floor)", o[0]!.strong < 0.7 * peak, String(o[0]!.strong), "< 0.7 peak");
  r.ok("a pulse decays to nothing", o[o.length - 1]!.strong === 0 && o[o.length - 1]!.weak === 0);
  // cooldown
  const c = new RumbleMixer();
  r.ok("first crash accepted", c.pulse("crash", 1));
  c.step(0.04);
  r.ok("a second crash inside the cooldown is ignored", !c.pulse("crash", 1));
  c.step(0.06);
  r.ok("and accepted after it", c.pulse("crash", 1));
  // sum and soft clip
  const s = new RumbleMixer();
  s.pulse("hit", 1);
  s.pulse("crash", 1);
  s.pulse("wreck", 1);
  const sum = run(s, 0.3);
  r.ok("many pulses never pass the cap", Math.max(...sum.map((x) => Math.max(x.strong, x.weak))) <= R.cap + 1e-9);
  r.near("soft clip is linear below the knee", softClip(0.3, R.knee, R.cap), 0.3);
  r.ok(
    "soft clip is monotonic and under the cap",
    softClip(5, R.knee, R.cap) < R.cap && softClip(2, R.knee, R.cap) > softClip(1, R.knee, R.cap),
  );
  // priority: a wreck mutes the continuous channels while it starts
  const p = new RumbleMixer();
  p.level("scrape", 1);
  const before = run(p, 0.5).pop()!;
  p.pulse("wreck", 0.0001);
  const during = p.step(1 / 60);
  r.ok("a scrape is felt", before.weak > 0.3, String(before.weak), "> 0.3");
  r.ok("a wreck mutes the channels", during.weak < 0.05, String(during.weak), "< 0.05");
  // channels ease in, off again
  const ch = new RumbleMixer();
  ch.level("gatling", 1);
  const g = run(ch, 0.5);
  r.ok("a channel eases in", g[0]!.weak < g[g.length - 1]!.weak);
  ch.level("gatling", 0);
  r.eq("and out", run(ch, 1).pop(), { strong: 0, weak: 0 });
  // incoming is a pulse train
  const inc = new RumbleMixer();
  inc.level("incoming", 1);
  run(inc, 0.3);
  const train = run(inc, 1).map((x) => x.weak);
  r.ok("the incoming warning pulses (on and off)", Math.max(...train) - Math.min(...train) > 0.2);
  // echo (spikes)
  const e = new RumbleMixer();
  e.pulse("spikes", 1);
  const eo = run(e, 0.5).map((x) => x.strong);
  let humps = 0;
  for (let i = 1; i < eo.length - 1; i++) if (eo[i]! > eo[i - 1]! && eo[i]! >= eo[i + 1]! && eo[i]! > 0.2) humps++;
  r.eq("spikes are a quick double", humps, 2);
  // determinism, quantising, clear
  const a = new RumbleMixer();
  const b = new RumbleMixer();
  for (const x of [a, b]) {
    x.pulse("blast", 0.7);
    x.level("surface", 0.4);
  }
  r.eq("deterministic", run(a, 1), run(b, 1));
  r.ok(
    "output is quantised to 1/32",
    run(a, 0.2).every((x) => Math.abs(x.strong * R.quantise - Math.round(x.strong * R.quantise)) < 1e-9),
  );
  a.pulse("wreck", 1);
  a.clear();
  r.eq("clear silences everything", a.step(1 / 60), { strong: 0, weak: 0 });
  // pool overflow does not throw
  const f = new RumbleMixer();
  for (let i = 0; i < 40; i++) f.pulse(i % 2 ? "test" : "kick", 1);
  r.ok("a flood of pulses is fine", Number.isFinite(f.step(0.016).strong));
}

interface FakeLog {
  effects: { type: string; p: Record<string, number> }[];
  resets: number;
}
function fakePad(mode: "ok" | "throw" | "reject" | "none" | "noreset", log: FakeLog): RumblePad {
  const act =
    mode === "none"
      ? undefined
      : {
          playEffect: (type: string, p: Record<string, number>): unknown => {
            log.effects.push({ type, p });
            if (mode === "throw") throw new Error("boom");
            if (mode === "reject") return Promise.reject(new Error("no"));
            return Promise.resolve("complete");
          },
          ...(mode === "noreset"
            ? {}
            : {
                reset: (): unknown => {
                  log.resets++;
                  return Promise.resolve("complete");
                },
              }),
        };
  return { id: "fake", index: 0, connected: true, vibrationActuator: act };
}
function env(pads: (RumblePad | null)[], clock: { ms: number }, usable = true): RumbleEnv {
  return { pads: () => pads, usable: () => usable, now: () => clock.ms };
}
function frames(d: RumbleDriver, clock: { ms: number }, ms: number, step = 16): void {
  for (let t = 0; t < ms; t += step) {
    clock.ms += step;
    d.update(step / 1000);
  }
}

async function driver(r: UnitRecorder): Promise<void> {
  // streaming cadence and stop
  {
    const log: FakeLog = { effects: [], resets: 0 };
    const clock = { ms: 1000 };
    const d = new RumbleDriver(env([fakePad("ok", log)], clock));
    d.setActive(true);
    d.level("scrape", 1);
    frames(d, clock, 1000);
    r.ok(
      "steady rumble streams about every 60 ms",
      log.effects.length >= 12 && log.effects.length <= 20,
      String(log.effects.length),
      "12 .. 20",
    );
    const e = log.effects[log.effects.length - 1]!;
    r.eq(
      "an effect is dual-rumble, short, with magnitudes",
      [e.type, e.p.duration, e.p.startDelay, e.p.weakMagnitude! > 0],
      ["dual-rumble", R.durationMs, 0, true],
    );
    d.setActive(false);
    r.eq("setActive(false) resets the pad at once", log.resets, 1);
    const n = log.effects.length;
    frames(d, clock, 300);
    r.eq("nothing is sent while inactive", log.effects.length, n);
    d.pulse("hit", 1);
    frames(d, clock, 100);
    r.eq("pulses while inactive are dropped", log.effects.length, n);
  }
  // silent = no sends; value change sends early; the same value is not resent early
  {
    const log: FakeLog = { effects: [], resets: 0 };
    const clock = { ms: 1000 };
    const d = new RumbleDriver(env([fakePad("ok", log)], clock));
    d.setActive(true);
    frames(d, clock, 500);
    r.eq("silence sends nothing", log.effects.length, 0);
    d.pulse("hit", 1);
    frames(d, clock, 32);
    r.ok("a pulse goes out within two frames", log.effects.length >= 1);
    frames(d, clock, 1500);
    r.eq("then the pad is reset when it falls silent", log.resets, 1);
  }
  // levels
  {
    const log: FakeLog = { effects: [], resets: 0 };
    const clock = { ms: 0 };
    const d = new RumbleDriver(env([fakePad("ok", log)], clock));
    d.setActive(true);
    d.setLevel("off");
    d.pulse("hit", 1);
    frames(d, clock, 200);
    r.eq("off sends nothing", log.effects.length, 0);
    d.test();
    r.eq("off plays no test pulse", log.effects.length, 0);
    d.setLevel("low");
    d.test();
    r.near(
      "the test pulse is scaled by the level",
      log.effects[0]!.p.strongMagnitude!,
      0.7 * vibrationScale("low"),
      1e-9,
    );
    r.eq("the test pulse is 200 ms", log.effects[0]!.p.duration, R.testMs);
    d.setActive(true);
    d.pulse("hit", 1);
    frames(d, clock, 100);
    const mags = log.effects.map((x) => x.p.strongMagnitude!);
    r.ok("low scales the output", Math.max(...mags) <= R.cap * vibrationScale("low") + 1e-9);
  }
  // no support / not usable / failures
  for (const mode of ["none", "throw", "reject", "noreset"] as const) {
    const log: FakeLog = { effects: [], resets: 0 };
    const clock = { ms: 0 };
    const d = new RumbleDriver(env([null, fakePad(mode, log)], clock));
    let threw = false;
    try {
      d.setActive(true);
      d.level("scrape", 1);
      for (let i = 0; i < 120; i++) {
        frames(d, clock, 16);
        await Promise.resolve(); // a rejection lands between frames, as in a browser
        await Promise.resolve();
      }
      d.setActive(false);
    } catch {
      threw = true;
    }
    r.ok(`a ${mode} pad never throws`, !threw);
    if (mode === "none") r.eq("no actuator: nothing sent", log.effects.length, 0);
    if (mode === "throw" || mode === "reject")
      r.eq(`${mode}: gives up after ${R.giveUpAfter} failures`, log.effects.length, R.giveUpAfter);
    if (mode === "throw") {
      const n = log.effects.length;
      clock.ms += R.retryAfterMs + 100;
      d.setActive(true);
      d.level("scrape", 1);
      for (let i = 0; i < 20; i++) {
        frames(d, clock, 16);
        await Promise.resolve();
        await Promise.resolve();
      }
      r.ok(
        "a pad given up on is tried again after a while",
        log.effects.length > n,
        String(log.effects.length),
        `> ${n}`,
      );
      r.ok(
        "and given up on again after one more failure",
        log.effects.length <= n + 1,
        String(log.effects.length),
        `<= ${n + 1}`,
      );
    }
    if (mode === "noreset")
      r.ok(
        "no reset(): a zero effect stops it",
        log.effects.some((x) => x.p.strongMagnitude === 0 && x.p.weakMagnitude === 0),
      );
  }
  {
    const log: FakeLog = { effects: [], resets: 0 };
    const clock = { ms: 0 };
    const d = new RumbleDriver(env([fakePad("ok", log)], clock, false));
    d.setActive(true);
    d.level("scrape", 1);
    frames(d, clock, 500);
    r.eq("a pad the game does not use gets nothing", log.effects.length, 0);
    const d2 = new RumbleDriver({ pads: () => null, usable: () => true, now: () => clock.ms });
    d2.setActive(true);
    d2.level("scrape", 1);
    frames(d2, clock, 200);
    r.ok("no gamepad list: a no-op", true);
    const d3 = new RumbleDriver({
      pads: () => {
        throw new Error("x");
      },
      usable: () => true,
      now: () => clock.ms,
    });
    d3.setActive(true);
    d3.level("scrape", 1);
    frames(d3, clock, 200);
    d3.stopAll();
    r.ok("a throwing getGamepads is survived", true);
  }
}

class Sink {
  pulses: { kind: string; strength: number }[] = [];
  levels: Record<string, number> = {};
  pulse(kind: string, strength: number): void {
    this.pulses.push({ kind, strength });
  }
  level(channel: string, v: number): void {
    this.levels[channel] = v;
  }
}
const car = (p: Partial<RumbleCar> = {}): RumbleCar => ({
  wrecked: false,
  boosting: false,
  inContact: false,
  speedKmh: 0,
  wheelsGrounded: 4,
  wheelsOffRoad: 0,
  wheelsOnIce: 0,
  gun: { firing: false, locked: false },
  loadout: { roof: null },
  position: { x: 0, y: 0, z: 0 },
  impactSeq: 0,
  lastImpactDv: 0,
  velocity: { y: 0 },
  ...p,
});

function mapping(r: UnitRecorder): void {
  r.ok(
    "a bigger hit rumbles harder",
    damagePulse(45, 0, "missile", false, false)!.strength > damagePulse(10, 0, "missile", false, false)!.strength,
  );
  r.near("a full Seeker is full strength", damagePulse(45, 0, "missile", false, false)!.strength, 1);
  r.ok(
    "a shield-absorbed hit counts half",
    Math.abs(
      damagePulse(0, 40, "missile", false, false)!.strength - damagePulse(20, 0, "missile", false, false)!.strength,
    ) < 1e-9,
  );
  r.eq("spikes are the double kind", damagePulse(10, 0, "spikes", false, false)!.kind, "spikes");
  r.eq("a wrecking hit is a wreck", damagePulse(50, 0, "missile", true, false)!.kind, "wreck");
  r.eq("a crash hit is left to the impact detector", damagePulse(20, 0, "crash", false, false), null);
  r.eq("an immune hit is nothing", damagePulse(20, 0, "missile", false, true), null);
  // crash thresholds = the audio's
  for (const dv of [3, 5.9, 6, 10.9, 11, 18]) {
    const cue = impactCue(dv);
    const s = crashPulse(dv).strength;
    const band = cue === "impactSmall" ? [0.3, 0.55] : cue === "impactMedium" ? [0.6, 0.85] : [0.85, 1];
    r.ok(
      `crash dv ${dv} (${cue}) is in its band`,
      s >= band[0]! - 1e-9 && s <= band[1]! + 1e-9,
      String(s),
      band.join(" .. "),
    );
  }
  r.ok(
    "crash strength grows with dv",
    crashPulse(18).strength > crashPulse(7).strength && crashPulse(7).strength > crashPulse(3).strength,
  );
  for (const vy of [1, 2.4, 2.5, 7, 12])
    r.eq(`landing vy ${vy}: same threshold as the audio`, landingPulse(vy) === null, landingCue(vy) === null);
  r.ok("a harder landing rumbles harder", landingPulse(12)!.strength > landingPulse(3)!.strength);
  r.ok("a near blast is strong, a far one nothing", blastPulse(2, 1)!.strength > 0.8 && blastPulse(80, 1) === null);
  r.ok("a Skyhammer is felt further than a rocket", blastPulse(50, 2.6) !== null && blastPulse(50, 1) === null);
  r.eq("no rough-road rumble on ice", surfaceLevel(1, 40, true, false), 0);
  r.near("the Skyhammer warning is full", incomingLevel({ side: "above", distance: 100, safe: false }, 120), 1);
  r.ok(
    "a missile lock is weaker than the Skyhammer",
    incomingLevel({ side: "rear", distance: 20, safe: false }, 120) <
      0.8 * incomingLevel({ side: "above", distance: 100 }, 120),
  );
  r.eq("a covered Skyhammer is quiet", incomingLevel({ side: "above", distance: 100, safe: true }, 120), 0);
  // the feed
  const sink = new Sink();
  const feed = new RumbleFeed(sink);
  feed.damage(30, 0, "missile", false, false);
  r.eq("not live: one-shots drop", sink.pulses.length, 0);
  feed.frame(car({ inContact: true, speedKmh: 90 }), true, null);
  r.ok("live: scrape level set", (sink.levels.scrape ?? 0) > 0.9);
  feed.damage(30, 0, "missile", false, false);
  feed.impact("crash", 12);
  feed.impact("landing", 8);
  feed.blast(3, 1);
  r.eq(
    "live: one-shots land",
    sink.pulses.map((x) => x.kind),
    ["hit", "crash", "landing", "blast"],
  );
  feed.frame(car({ boosting: true }), true, null);
  feed.frame(car({ boosting: true }), true, null);
  r.eq("boost ignition is one kick", sink.pulses.filter((x) => x.kind === "kick").length, 1);
  feed.frame(car({ loadout: { roof: { id: "gatling", heat: 1 } }, gun: { firing: true, locked: true } }), true, null);
  r.near("the gatling buzz rises with heat", sink.levels.gatling!, 1);
  r.eq("overheat kicks", sink.pulses.filter((x) => x.kind === "kick").length, 2);
  feed.frame(car({ wrecked: true }), true, null);
  r.ok(
    "a wreck with no damage event still rumbles",
    sink.pulses.some((x) => x.kind === "wreck"),
  );
  feed.frame(car({ inContact: true, speedKmh: 90 }), false, null);
  r.eq(
    "not live again: every channel zero",
    Object.values(sink.levels).every((v) => v === 0),
    true,
  );
  // crashes and landings come from the car's own read-outs: no audio anywhere in this test
  {
    const s2 = new Sink();
    const f2 = new RumbleFeed(s2);
    const c = car() as { -readonly [K in keyof RumbleCar]: RumbleCar[K] };
    f2.frame(c, true, null, 1 / 60);
    c.impactSeq = 1;
    c.lastImpactDv = 12;
    f2.frame(c, true, null, 1 / 60);
    r.eq(
      "a crash of the view car rumbles without audio",
      s2.pulses.map((x) => x.kind),
      ["crash"],
    );
    f2.frame(c, true, null, 1 / 60);
    r.eq("the same crash is not felt twice", s2.pulses.length, 1);
    c.wheelsGrounded = 0;
    c.velocity = { y: -9 };
    for (let i = 0; i < 40; i++) f2.frame(c, true, null, 1 / 60);
    c.wheelsGrounded = 4;
    f2.frame(c, true, null, 1 / 60);
    r.eq(
      "a touchdown after air time is a landing",
      s2.pulses.map((x) => x.kind),
      ["crash", "landing"],
    );
    c.wheelsGrounded = 0;
    for (let i = 0; i < 5; i++) f2.frame(c, true, null, 1 / 60);
    c.wheelsGrounded = 4;
    f2.frame(c, true, null, 1 / 60);
    r.eq("a short hop is no landing", s2.pulses.length, 2);
    // a held boost is no new kick after a gate (pause, kill cam)
    c.boosting = true;
    f2.frame(c, true, null, 1 / 60);
    const kicks = s2.pulses.filter((x) => x.kind === "kick").length;
    f2.frame(c, false, null, 1 / 60);
    f2.frame(c, true, null, 1 / 60);
    r.eq("a held boost does not kick again after a pause", s2.pulses.filter((x) => x.kind === "kick").length, kicks);
    // an impact that happens while gated is not felt on resume
    f2.frame(c, false, null, 1 / 60);
    c.impactSeq = 2;
    c.lastImpactDv = 15;
    f2.frame(c, false, null, 1 / 60);
    const n = s2.pulses.length;
    f2.frame(c, true, null, 1 / 60);
    r.eq("an impact while gated is dropped", s2.pulses.length, n);
  }
}

function setting(r: UnitRecorder): void {
  r.eq("default is high", DEFAULT_VIBRATION, "high");
  for (const v of ["off", "low", "high"]) r.eq(`${v} is kept`, sanitizeVibration(v), v);
  for (const v of [undefined, null, 3, "HIGH", "", {}, "medium"])
    r.eq(`bad value ${JSON.stringify(v)} falls back`, sanitizeVibration(v), "high");
  r.eq("scales", [vibrationScale("off"), vibrationScale("low"), vibrationScale("high")], [0, 0.45, 1]);
}

function gate(r: UnitRecorder): void {
  r.ok("a live race in front rumbles", rumbleOn(true, true, false));
  r.ok("silent while a kill cam replay plays", !rumbleOn(true, true, true));
  r.ok("silent when no race is on screen", !rumbleOn(false, true, false));
  r.ok("silent when the window is not in front", !rumbleOn(true, false, false));
}

export function rumbleSuites(): UnitSuite[] {
  return [
    { name: "unit: rumble mix", run: mixer },
    { name: "unit: rumble driver", run: driver },
    { name: "unit: rumble event mapping", run: mapping },
    { name: "unit: rumble setting", run: setting },
    { name: "unit: rumble gate", run: gate },
  ];
}
