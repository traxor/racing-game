// Unit suite: the procedural engine synth (src/audio/engine): per profile finite / peak / firing frequency /
// determinism / ignition cut / level range / render cost, plus the pure Doppler maths. Node only, DOM-free.
import { SAMPLE_RATE } from "../audio/dsp";
import { estimateFiring, renderStats } from "../audio/engine/analysis";
import { dopplerRatio } from "../audio/engine/doppler";
import { EngineModel } from "../audio/engine/EngineModel";
import { EngineVoice } from "../audio/engine/EngineVoice";
import type { EngineWorkletMessage } from "../audio/engine/workletProtocol";
import type { EngineParams } from "../audio/engine/EngineModel";
import { RPM_WANDER, atTopSpeed, createRpmWander, stepRpmWander } from "../audio/engine/rpmWander";
import { ENGINE_PROFILES, firingHz } from "../audio/engine/profiles";
import type { EngineProfile } from "../audio/engine/profiles";
import { CAR_CLASSES, resolveCarSpec } from "../vehicle/CarClass";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";
import { bestOf, workMs } from "./hostLoad";
import { timeBudget } from "./timeBudget";

const SR = SAMPLE_RATE;

function render(prof: EngineProfile, seconds: number, p: Partial<EngineParams>, seed = 5, block = 128): Float32Array {
  const m = new EngineModel(prof, SR, seed);
  m.setParams({ load: 1, throttle: 1, ...p });
  const out = new Float32Array(Math.round(seconds * SR));
  for (let i = 0; i < out.length; i += block) m.render(out, i, Math.min(block, out.length - i));
  return out;
}

const same = (a: Float32Array, b: Float32Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

function profileTables(r: UnitRecorder): void {
  r.eq("one profile per car class", Object.keys(ENGINE_PROFILES).sort(), [...CAR_CLASSES].sort());
  for (const id of CAR_CLASSES) {
    const p = ENGINE_PROFILES[id];
    const g = resolveCarSpec(id).gearbox;
    r.eq(
      `${id} idle / redline / limiter = the class gearbox`,
      [p.idleRpm, p.redlineRpm, p.limiterRpm],
      [g.idleRpm, g.redlineRpm, g.limiterRpm],
    );
    r.eq(`${id} one firing slot per cylinder`, p.fire.length, p.cylinders);
    const sorted = p.fire.every((s, i) => s.angle >= 0 && s.angle < 1 && (i === 0 || s.angle > p.fire[i - 1]!.angle));
    r.ok(`${id} firing angles ascend in [0, 1)`, sorted);
    r.eq(`${id} id matches`, p.id, id);
  }
  r.eq(
    "turbo engines: Wasp, Hauler, Interceptor, Courier",
    CAR_CLASSES.filter((id) => ENGINE_PROFILES[id].turbo !== null),
    ["wasp", "hauler", "interceptor", "courier"],
  );
  r.eq("firingHz 6000 rpm 8 cyl", firingHz(ENGINE_PROFILES.bulwark, 6000), 400);
  // crossplane V8: each bank fires unevenly
  const v8 = ENGINE_PROFILES.bulwark.fire;
  const bankGaps = [0, 1].map((b) => {
    const idx = v8.map((s, i) => (s.bank === b ? i : -1)).filter((i) => i >= 0);
    return idx.map((i, k) => (idx[(k + 1) % idx.length]! - i + 8) % 8 || 8);
  });
  r.ok(
    "Bulwark banks fire unevenly",
    bankGaps.every((g) => new Set(g).size > 1),
    JSON.stringify(bankGaps),
  );
}

function synthChecks(r: UnitRecorder): void {
  for (const id of CAR_CLASSES) {
    const prof = ENGINE_PROFILES[id];
    const mid = (prof.idleRpm + prof.redlineRpm) / 2;
    const redline = prof.redlineRpm * 0.98;
    const hold = render(prof, 1.6, { rpm: mid });
    const st = renderStats(hold, SR, Math.round(0.3 * SR));
    r.ok(`${id} finite`, st.finite);
    r.range(`${id} peak at mid`, st.peak, 0.05, 0.95);
    for (const rpm of [prof.idleRpm, mid, redline]) {
      const x = rpm === mid ? hold : render(prof, 1.6, { rpm });
      const want = firingHz(prof, rpm);
      const got = estimateFiring(x.subarray(Math.round(0.4 * SR)), SR, want);
      r.range(`${id} firing frequency at ${Math.round(rpm)} rpm (${want.toFixed(1)} Hz)`, got / want, 0.97, 1.03);
    }
    r.ok(
      `${id} deterministic for one seed`,
      same(render(prof, 0.3, { rpm: mid }, 9), render(prof, 0.3, { rpm: mid }, 9)),
    );
    r.ok(`${id} differs between seeds`, !same(render(prof, 0.3, { rpm: mid }, 9), render(prof, 0.3, { rpm: mid }, 10)));
    r.ok(
      `${id} render is independent of the block size`,
      same(render(prof, 0.2, { rpm: mid }, 3, 128), render(prof, 0.2, { rpm: mid }, 3, 333)),
    );

    const idle = renderStats(render(prof, 1.2, { rpm: prof.idleRpm }), SR, Math.round(0.4 * SR)).rmsDb;
    const red = renderStats(render(prof, 1.2, { rpm: redline }), SR, Math.round(0.4 * SR)).rmsDb;
    r.range(`${id} redline is louder than idle by 8..16 dB`, red - idle, 8, 16);
    const over = renderStats(render(prof, 1.2, { rpm: mid, load: 0.02, throttle: 0 }), SR, Math.round(0.4 * SR));
    const on = renderStats(hold, SR, Math.round(0.4 * SR));
    r.ok(
      `${id} overrun is quieter and darker than on load`,
      over.rmsDb < on.rmsDb - 2 && over.centroid < on.centroid,
      `${(on.rmsDb - over.rmsDb).toFixed(1)} dB`,
    );

    // ignition cut: render with the cut on from the start of the measured window
    const m = new EngineModel(prof, SR, 5);
    m.setParams({ rpm: redline, load: 1, throttle: 1 });
    const a = new Float32Array(Math.round(0.8 * SR));
    for (let i = 0; i < a.length; i += 128) m.render(a, i, Math.min(128, a.length - i));
    m.setParams({ ignitionCut: true });
    const b = new Float32Array(Math.round(0.8 * SR));
    for (let i = 0; i < b.length; i += 128) m.render(b, i, Math.min(128, b.length - i));
    const drop = renderStats(a, SR, Math.round(0.3 * SR)).rmsDb - renderStats(b, SR, Math.round(0.3 * SR)).rmsDb;
    r.ok(
      `${id} ignition cut leaves a residual (drops the level by 6..15 dB)`,
      drop > 6 && drop < 15,
      `${drop.toFixed(1)} dB`,
    );

    // damage and limiter stay finite and bounded; pops and one-shots too
    const dm = new EngineModel(prof, SR, 2);
    dm.setParams({ rpm: mid, load: 1, throttle: 1, damage: 1, limiter: true });
    dm.trigger("clunk");
    dm.trigger("blowoff");
    dm.trigger("crackle");
    dm.trigger("pop");
    const d = new Float32Array(SR);
    for (let i = 0; i < d.length; i += 128) dm.render(d, i, Math.min(128, d.length - i));
    const ds = renderStats(d, SR);
    r.ok(
      `${id} damaged on the limiter with events: finite, peak <= 0.95`,
      ds.finite && ds.peak <= 0.95,
      ds.peak.toFixed(3),
    );

    // cost: one voice-second of stereo must stay far under real time
    const cm = new EngineModel(prof, SR, 4);
    cm.setParams({ rpm: mid, load: 0.8, throttle: 0.8 });
    const L = new Float32Array(128);
    const R = new Float32Array(128);
    for (let i = 0; i < 4096; i += 128) cm.renderStereo(L, R, 0, 128); // warm the JIT
    // CPU time, best of 3 (a busy host only delays the process; see debug/hostLoad.ts)
    const ms = bestOf(3, () => {
      const t0 = workMs();
      for (let i = 0; i < SR; i += 128) cm.renderStereo(L, R, 0, 128);
      return workMs() - t0;
    });
    r.ok(`${id} renders 1 s of stereo audio in < ${timeBudget(60)} ms`, ms < timeBudget(60), `${ms.toFixed(1)} ms`);
  }
  // a turbo class lifting off at high spool blows off on its own
  const wasp = ENGINE_PROFILES.wasp;
  const wm = new EngineModel(wasp, SR, 1);
  wm.setParams({ rpm: 7000, load: 1, throttle: 1 });
  const buf = new Float32Array(SR);
  for (let i = 0; i < buf.length; i += 128) wm.render(buf, i, 128);
  r.range("Wasp spools up under load", wm.spoolLevel, 0.5, 1);
  wm.setParams({ throttle: 0, load: 0 });
  for (let i = 0; i < buf.length; i += 128) wm.render(buf, i, 128);
  r.ok("Wasp spool falls after lift-off", wm.spoolLevel < 0.4, wm.spoolLevel.toFixed(2));
}

function dopplerChecks(r: UnitRecorder): void {
  const v = 50;
  const lis = { x: 0, y: 0, z: 0 };
  const still = { x: 0, y: 0, z: 0 };
  const approaching = dopplerRatio({ x: -200, y: 0, z: 0 }, { x: v, y: 0, z: 0 }, lis, still);
  const receding = dopplerRatio({ x: 200, y: 0, z: 0 }, { x: v, y: 0, z: 0 }, lis, still);
  r.range("approaching car sounds higher (343 / (343 - 50))", approaching, 1.15, 1.18);
  r.range("receding car sounds lower (343 / (343 + 50))", receding, 0.86, 0.88);
  r.near("a still car is unchanged", dopplerRatio({ x: 30, y: 0, z: 5 }, still, lis, still), 1, 1e-9);
  r.near(
    "passing at right angles is almost unshifted",
    dopplerRatio({ x: 0, y: 0, z: 80 }, { x: v, y: 0, z: 0 }, lis, still),
    1,
    0.005,
  );
  r.range(
    "Doppler is clamped to +-25%",
    dopplerRatio({ x: -50, y: 0, z: 0 }, { x: 320, y: 0, z: 0 }, lis, still),
    1.24,
    1.25,
  );
  const lisMoving = dopplerRatio({ x: 100, y: 0, z: 0 }, still, lis, { x: 30, y: 0, z: 0 });
  r.ok("a listener driving toward a still car hears it higher", lisMoving > 1.05, lisMoving.toFixed(3));
}

function wanderChecks(r: UnitRecorder): void {
  const dt = 1 / 60;
  const run = (seed: number, secs: number, active: boolean): number[] => {
    const s = createRpmWander(seed);
    const out: number[] = [];
    for (let i = 0; i < secs * 60; i++) out.push(stepRpmWander(s, dt, active));
    return out;
  };
  const idle = run(3, 5, false);
  r.ok(
    "rpm wander: exactly 1 when not at top speed",
    idle.every((v) => v === 1),
  );
  const on = run(3, 60, true);
  r.ok(
    "rpm wander: bounded in [1 - depth, 1]",
    on.every((v) => v >= 1 - RPM_WANDER.depth - 1e-9 && v <= 1),
  );
  const span = Math.max(...on.slice(120)) - Math.min(...on.slice(120));
  r.ok("rpm wander: audible but small (span 1.5-3.5%)", span > 0.015 && span < RPM_WANDER.depth + 1e-9, String(span));
  let maxStep = 0;
  for (let i = 61; i < on.length; i++) maxStep = Math.max(maxStep, Math.abs(on[i]! - on[i - 1]!));
  r.ok("rpm wander: smooth (steady state: max step per tick < 0.15%)", maxStep < 0.0015, String(maxStep));
  r.ok(
    "rpm wander: deterministic",
    run(3, 10, true).every((v, i) => v === on[i]),
  );
  const other = run(4, 10, true);
  r.ok(
    "rpm wander: different seeds differ",
    other.some((v, i) => Math.abs(v - on[i]!) > 0.002),
  );
  const s = createRpmWander(9);
  for (let i = 0; i < 180; i++) stepRpmWander(s, dt, true);
  let k = 0;
  while (s.amount > 0 && k < 600) {
    stepRpmWander(s, dt, false);
    k++;
  }
  r.ok("rpm wander: fades out within ~0.3 s", k <= 0.3 * 60 + 1, String(k));
  const base = { speedKmh: 200, maxSpeedKmh: 200, throttle: 1, grounded: 4, shifting: false, running: true };
  r.ok("rpm wander: active at top speed", atTopSpeed(base));
  r.ok(
    "rpm wander: off when slow / lifting / airborne / shifting / wrecked",
    !atTopSpeed({ ...base, speedKmh: 150 }) &&
      !atTopSpeed({ ...base, throttle: 0.2 }) &&
      !atTopSpeed({ ...base, grounded: 0 }) &&
      !atTopSpeed({ ...base, shifting: true }) &&
      !atTopSpeed({ ...base, running: false }),
  );
}

type ModelState = { running: boolean; ignitionCut: boolean; limiter: boolean; damage: number };

const update = (running: boolean, damage = 0, onLimiter = false) => ({
  rpm: 3000,
  load: 0.5,
  throttle: 0.5,
  shifting: false,
  shiftDir: 0,
  shiftSeq: 0,
  onLimiter,
  damage,
  running,
});

/** A voice against a stand-in context, on either backend: the model's state after parking and reassigning. */
async function reassignChecks(r: UnitRecorder): Promise<void> {
  const fresh = (): ModelState => ({ running: true, ignitionCut: false, limiter: false, damage: 0 });
  const param = (): object => ({ value: 0, setTargetAtTime() {}, setValueAtTime() {}, cancelScheduledValues() {} });
  const node = (extra: object = {}): object => ({ connect: (to: unknown) => to, disconnect() {}, ...extra });
  const g = globalThis as { AudioWorkletNode?: unknown };
  const saved = g.AudioWorkletNode;
  for (const worklet of [true, false]) {
    const name = worklet ? "worklet" : "script";
    let model = fresh(); // what the backend's model holds
    let starters = 0;
    const apply = (m: EngineWorkletMessage): void => {
      if (m.t === "profile") model = fresh();
      else if (m.t === "state") {
        if (m.running && !model.running) starters++;
        const { t: _t, ...state } = m;
        Object.assign(model, state);
      }
    };
    g.AudioWorkletNode = class {
      readonly parameters = new Map(["rpm", "load", "throttle", "timeScale"].map((k) => [k, param()]));
      readonly port = { postMessage: apply };
      connect(): void {}
      disconnect(): void {}
    };
    let script: { onaudioprocess: ((e: unknown) => void) | null } | null = null;
    const ctx = {
      currentTime: 0,
      sampleRate: SR,
      createGain: () => node({ gain: param() }),
      createScriptProcessor: () => (script = node({ onaudioprocess: null }) as never),
      audioWorklet: worklet ? { addModule: () => Promise.resolve() } : undefined,
    };
    const warn = console.warn;
    console.warn = () => {};
    const voice = new EngineVoice(ctx as never, node() as never, ENGINE_PROFILES.striker, { spatial: false });
    for (let i = 0; i < 20 && !voice.ready; i++) await new Promise((res) => setTimeout(res, 0));
    console.warn = warn;
    r.ok(`${name}: voice ready`, voice.ready);
    // the script backend keeps its model to itself: listen to what it renders
    const loud = (): number => {
      const l = new Float32Array(2048);
      for (let k = 0; k < 12; k++) {
        script!.onaudioprocess!({ outputBuffer: { numberOfChannels: 1, getChannelData: () => l } });
      }
      return Math.sqrt(l.reduce((s, v) => s + v * v, 0) / l.length);
    };
    voice.update(update(true));
    const onLevel = worklet ? 0 : loud();
    voice.update(update(false, 0.6, true)); // the car is wrecked
    voice.park();
    voice.reassign(ENGINE_PROFILES.striker); // the next car of the same class
    voice.update(update(true));
    if (worklet) {
      r.eq(`${name}: the next car's engine runs`, model, fresh());
      r.eq(`${name}: and no starter for it`, starters, 0);
      voice.update(update(true, 0.6, true));
      voice.reassign(ENGINE_PROFILES.striker); // running, damaged, on the limiter: the same model lives on
      voice.update(update(true));
      r.eq(`${name}: a kept model loses the old car's limiter and damage`, model, fresh());
    } else r.ok(`${name}: the next car's engine sounds`, loud() > onLevel * 0.5, `${loud()} / ${onLevel}`);
    voice.dispose();
  }
  g.AudioWorkletNode = saved;
}

export function engineAudioSuites(): UnitSuite[] {
  return [
    { name: "unit: engine audio profiles", run: profileTables },
    { name: "unit: engine audio synth", run: synthChecks },
    { name: "unit: engine audio doppler", run: dopplerChecks },
    { name: "unit: engine audio rpm wander", run: wanderChecks },
    { name: "unit: engine audio voice reassign", run: reassignChecks },
  ];
}
