// Engine synth probe: renders WAVs (holds + a full-throttle run per class), prints measurements, writes spectrogram PNGs.
//   node scripts/run-ts.mjs scripts/probes/engineWav.ts [outdir]
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { encodeWav, SAMPLE_RATE } from "../../src/audio/dsp";
import { clickRatio, estimateFiring, magnitudeSpectrum, renderStats } from "../../src/audio/engine/analysis";
import { EngineModel } from "../../src/audio/engine/EngineModel";
import type { EngineParams } from "../../src/audio/engine/EngineModel";
import { ENGINE_PROFILES, firingHz } from "../../src/audio/engine/profiles";
import type { EngineProfile } from "../../src/audio/engine/profiles";
import { TestDrive } from "../../src/audio/engine/testDrive";

const SR = SAMPLE_RATE;
const DEFAULT_OUT = join(tmpdir(), "racing-game-audio", "engine");

function crc32(buf: Uint8Array): number {
  let c: number;
  let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]!) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function png(width: number, height: number, rgb: Uint8Array): Uint8Array {
  const raw = new Uint8Array((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  }
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const parts = [
    Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", new Uint8Array(deflateSync(raw))),
    chunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function spectrogram(buf: Float32Array, maxHz: number, win = 4096, hop = 480, logAxis = false): Uint8Array {
  const cols = Math.floor((buf.length - win) / hop);
  const binHz = SR / win;
  const rows = 480;
  const rgb = new Uint8Array(cols * rows * 3);
  const lo = 30;
  for (let c = 0; c < cols; c++) {
    const mag = magnitudeSpectrum(buf, c * hop, win);
    for (let y = 0; y < rows; y++) {
      const u = 1 - y / (rows - 1);
      const f = logAxis ? lo * Math.pow(maxHz / lo, u) : u * maxHz;
      const bin = Math.min(mag.length - 1, Math.round(f / binHz));
      const db = 20 * Math.log10((mag[bin] ?? 0) + 1e-9);
      const t = Math.max(0, Math.min(1, (db + 95) / 60));
      // inferno-ish ramp
      const r = Math.min(255, Math.round(255 * Math.pow(t, 0.7) * 1.3));
      const g = Math.min(255, Math.round(255 * Math.pow(Math.max(0, t - 0.35) / 0.65, 1.4)));
      const b = Math.min(255, Math.round(255 * (t < 0.5 ? t * 1.2 : Math.max(0, 1.2 - t * 1.4)) * 0.8));
      const o = (y * cols + c) * 3;
      rgb[o] = r;
      rgb[o + 1] = g;
      rgb[o + 2] = b;
    }
  }
  return png(cols, rows, rgb);
}

const base: EngineParams = { rpm: 900, load: 0.3, throttle: 0, ignitionCut: false, limiter: false, damage: 0, running: true, timeScale: 1 };

/** Renders like the game does: params change every 1/60 s, the model renders in 128-sample worklet blocks. */
function renderParams(prof: EngineProfile, seconds: number, at: (t: number) => Partial<EngineParams>, seed = 7, events?: (t: number, m: EngineModel) => void): Float32Array[] {
  const m = new EngineModel(prof, SR, seed);
  const n = Math.round(seconds * SR);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const first = { ...base, ...at(0) };
  m.setParams(first);
  for (let i = 0; i < 2 * SR * 0.05; i += 128) m.renderStereo(new Float32Array(128), new Float32Array(128), 0, 128); // settle state (discarded)
  let nextUpdate = 0;
  for (let i = 0; i < n; i += 128) {
    const t = i / SR;
    if (t >= nextUpdate) {
      m.setParams(at(t));
      events?.(t, m);
      nextUpdate += 1 / 60;
    }
    m.renderStereo(L, R, i, Math.min(128, n - i));
  }
  return [L, R];
}

const mono = (c: Float32Array[]): Float32Array => {
  const o = new Float32Array(c[0]!.length);
  for (let i = 0; i < o.length; i++) o[i] = (c[0]![i]! + c[1]![i]!) * 0.5;
  return o;
};

function fullRun(prof: EngineProfile): { ch: Float32Array[]; rpmTrace: Float32Array } {
  const drive = new TestDrive(prof);
  const frames: ReturnType<TestDrive["step"]>[] = [];
  const dt = 1 / 60;
  for (let i = 0; i < 12 * 60; i++) {
    const t = i * dt;
    let thr = 0;
    if (t > 0.9 && t < 1.2) thr = 0.35; // rev on the grid
    if (t >= 1.5 && t < 8.6) thr = 1;
    if (t >= 8.6) thr = 0;
    const f = drive.step(dt, thr, t > 10.4 ? 0.2 : 0);
    frames.push(f);
  }
  let prevSeq = 0;
  let prevShifting = false;
  const rpmTrace = new Float32Array(frames.length);
  const ch = renderParams(
    prof,
    12,
    (t) => {
      const f = frames[Math.min(frames.length - 1, Math.floor(t * 60))]!;
      return { rpm: f.rpm, load: f.load, throttle: f.throttle, ignitionCut: f.shifting && f.shiftDir > 0, limiter: f.onLimiter };
    },
    11,
    (t, m) => {
      const f = frames[Math.min(frames.length - 1, Math.floor(t * 60))]!;
      if (f.shiftSeq !== prevSeq) {
        prevSeq = f.shiftSeq;
        if (f.shiftDir < 0) m.trigger("crackle", 0.7);
        if (f.shiftDir > 0 && prof.turbo) m.trigger("blowoff", 0.8);
      }
      if (prevShifting && !f.shifting) m.trigger("clunk", 0.8);
      prevShifting = f.shifting;
    },
  );
  frames.forEach((f, i) => (rpmTrace[i] = f.rpm));
  return { ch, rpmTrace };
}

export default async function (ctx: { args: string[] }): Promise<void> {
  const out = ctx.args[0] ?? DEFAULT_OUT;
  mkdirSync(out, { recursive: true });
  let failures = 0;
  const check = (name: string, ok: boolean, detail: string): void => {
    if (!ok) failures++;
    console.log(`  ${ok ? "ok  " : "FAIL"} ${name} ${detail}`);
  };
  for (const prof of Object.values(ENGINE_PROFILES) as EngineProfile[]) {
    console.log(`\n== ${prof.id} (${prof.cylinders} cyl, idle ${prof.idleRpm} redline ${prof.redlineRpm})`);
    const rpms = { idle: prof.idleRpm, mid: (prof.idleRpm + prof.redlineRpm) / 2, redline: prof.redlineRpm * 0.98 };
    const holds: Record<string, Float32Array> = {};
    for (const [name, rpm] of Object.entries(rpms)) {
      for (const [lname, load, thr] of [["on", 1, 1], ["off", 0.02, 0]] as const) {
        const ch = renderParams(prof, 2, () => ({ rpm, load, throttle: thr }));
        const key = `${name}_${lname}`;
        holds[key] = mono(ch);
        writeFileSync(`${out}/${prof.id}_hold_${key}.wav`, encodeWav(ch, SR));
        const st = renderStats(holds[key]!, SR, SR * 0.4);
        const want = firingHz(prof, rpm);
        const got = estimateFiring(holds[key]!.subarray(SR * 0.4), SR, want);
        const err = Math.abs(got - want) / want;
        console.log(
          `  ${key.padEnd(12)} rpm ${rpm.toFixed(0).padStart(5)} peak ${st.peak.toFixed(3)} rms ${st.rmsDb.toFixed(1)} dB centroid ${st.centroid.toFixed(0)} Hz fire ${want.toFixed(1)} -> ${got.toFixed(1)} (${(err * 100).toFixed(2)}%) jump ${st.jumpRatio.toFixed(1)}`,
        );
        check(`${key} finite`, st.finite, "");
        check(`${key} peak`, st.peak <= 0.95, st.peak.toFixed(3));
        if (lname === "on") check(`${key} firing freq`, err < 0.03, `${(err * 100).toFixed(2)}%`);
        const cr = clickRatio(holds[key]!, (SR / want) * 4, SR * 0.4);
        // overrun above 3000 rpm crackles on purpose (random afterfire pops), so only on-load and low-rpm holds are judged
        if (lname === "on" || rpm < 3000) check(`${key} no clicks`, cr < 3, `window-max jump ratio ${cr.toFixed(2)}`);
        else console.log(`  (${key} click ratio ${cr.toFixed(2)}: crackles by design)`);
      }
    }
    const idleDb = renderStats(holds["idle_on"]!, SR, SR * 0.4).rmsDb;
    const redDb = renderStats(holds["redline_on"]!, SR, SR * 0.4).rmsDb;
    check("idle vs redline level", redDb - idleDb >= 8 && redDb - idleDb <= 16, `${(redDb - idleDb).toFixed(1)} dB`);
    for (const k of ["idle", "mid", "redline"]) {
      const on = renderStats(holds[`${k}_on`]!, SR, SR * 0.4);
      const off = renderStats(holds[`${k}_off`]!, SR, SR * 0.4);
      check(`${k} overrun quieter/darker`, off.rmsDb < on.rmsDb - 2 || off.centroid < on.centroid * 0.85, `${(on.rmsDb - off.rmsDb).toFixed(1)} dB, centroid ${on.centroid.toFixed(0)} -> ${off.centroid.toFixed(0)}`);
    }
    // ignition cut
    {
      const ch = renderParams(prof, 1.2, (t) => ({ rpm: rpms.redline, load: 1, throttle: 1, ignitionCut: t > 0.6 }));
      const m = mono(ch);
      const a = renderStats(m, SR, Math.round(0.3 * SR), Math.round(0.55 * SR)).rmsDb;
      const b = renderStats(m, SR, Math.round(0.8 * SR), Math.round(1.2 * SR)).rmsDb;
      check("ignition cut drop", a - b > 15, `${(a - b).toFixed(1)} dB`);
    }
    // limiter hold
    {
      const ch = renderParams(prof, 2, () => ({ rpm: prof.limiterRpm, load: 1, throttle: 1, limiter: true }));
      writeFileSync(`${out}/${prof.id}_hold_limiter.wav`, encodeWav(ch, SR));
    }
    // damaged
    {
      const ch = renderParams(prof, 3, () => ({ rpm: rpms.mid, load: 0.8, throttle: 0.9, damage: 0.8 }));
      writeFileSync(`${out}/${prof.id}_hold_damaged.wav`, encodeWav(ch, SR));
    }
    // full run
    const { ch } = fullRun(prof);
    const m = mono(ch);
    writeFileSync(`${out}/${prof.id}_run.wav`, encodeWav(ch, SR));
    const st = renderStats(m, SR);
    console.log(`  run: peak ${st.peak.toFixed(3)} rms ${st.rmsDb.toFixed(1)} dB jump ${st.jumpRatio.toFixed(1)} maxJump ${st.maxJump.toFixed(3)}`);
    check("run finite and peak", st.finite && st.peak <= 0.95, st.peak.toFixed(3));
    writeFileSync(`${out}/${prof.id}_spectrogram.png`, png2(spectrogram(m, 6000)));
    writeFileSync(`${out}/${prof.id}_spectrogram_log.png`, png2(spectrogram(m, 12000, 4096, 480, true)));
    // render cost
    const t0 = performance.now();
    const model = new EngineModel(prof, SR, 3);
    model.setParams({ rpm: rpms.mid, load: 0.8, throttle: 0.8 });
    const L = new Float32Array(128);
    const R = new Float32Array(128);
    for (let i = 0; i < SR; i += 128) model.renderStereo(L, R, 0, 128);
    console.log(`  render cost: ${(performance.now() - t0).toFixed(1)} ms per second of stereo audio`);
  }
  console.log(failures === 0 ? "\nALL CHECKS OK" : `\n${failures} CHECK(S) FAILED`);
}

const png2 = (x: Uint8Array): Uint8Array => x;
