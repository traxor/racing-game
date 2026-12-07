// Renders every effect cue and ambience bed to WAV and prints peak / RMS / duration / spectral centroid, plus
// spectrogram PNGs of the key cues:  node scripts/run-ts.mjs scripts/probes/sfxWav.ts [outdir] [--png=all]
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { SAMPLE_RATE, encodeWav, levels, seamJump } from "../../src/audio/dsp";
import { CUES, SFX_CUE_IDS, renderCue } from "../../src/audio/sfx/cues";

const DEFAULT_DIR = join(tmpdir(), "racing-game-audio", "sfx");
const KEY = ["explosionBig", "explosionBigFar", "impactHeavy", "tyreSqueal", "gatlingFire", "missileMotor", "bedForest", "missileLaunch", "shieldBreak", "countdownGo", "birdWhistle", "hawkCry", "metalScrape", "rollConcrete"];

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j]!, re[i]!]; [im[i], im[j]] = [im[j]!, im[i]!]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = i + k + len / 2;
        const tr = re[b]! * cr - im[b]! * ci, ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr; im[b] = im[a]! - ti; re[a]! += tr; im[a]! += ti;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

const N = 1024;
/** Magnitude frames (dB) for `cols` evenly spaced windows. */
function spectro(x: Float32Array, cols: number): Float64Array[] {
  const frames: Float64Array[] = [];
  const hop = Math.max(1, Math.floor((x.length - N) / Math.max(1, cols - 1)));
  const win = new Float64Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  for (let c = 0; c < cols; c++) {
    const re = new Float64Array(N), im = new Float64Array(N);
    const o = Math.min(c * hop, Math.max(0, x.length - N));
    for (let i = 0; i < N; i++) re[i] = (x[o + i] ?? 0) * win[i]!;
    fft(re, im);
    const m = new Float64Array(N / 2);
    for (let i = 0; i < N / 2; i++) m[i] = Math.hypot(re[i]!, im[i]!);
    frames.push(m);
  }
  return frames;
}

function centroid(frames: Float64Array[]): number {
  let num = 0, den = 0;
  for (const f of frames) for (let i = 1; i < f.length; i++) { const p = f[i]! * f[i]!; num += p * ((i * SAMPLE_RATE) / N); den += p; }
  return den > 0 ? num / den : 0;
}

/** Share of spectral energy below 200 Hz, 200 Hz - 2 kHz, above 2 kHz (percent). */
function bands(frames: Float64Array[]): string {
  const b = [0, 0, 0];
  for (const f of frames) for (let i = 1; i < f.length; i++) { const hz = (i * SAMPLE_RATE) / N; b[hz < 200 ? 0 : hz < 2000 ? 1 : 2]! += f[i]! * f[i]!; }
  const t = b[0]! + b[1]! + b[2]! || 1;
  return b.map((v) => String(Math.round((100 * v) / t)).padStart(3)).join("/");
}

const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc(b: Uint8Array): number { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function png(w: number, h: number, rgb: Uint8Array): Uint8Array {
  const raw = new Uint8Array((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; raw.set(rgb.subarray(y * w * 3, (y + 1) * w * 3), y * (w * 3 + 1) + 1); }
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    v.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, w); iv.setUint32(4, h); ihdr[8] = 8; ihdr[9] = 2;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function spectrogramPng(x: Float32Array, path: string): void {
  const cols = 640, rows = 256;
  const frames = spectro(x, cols);
  let maxDb = -200;
  const db = frames.map((f) => Float64Array.from(f, (v) => 20 * Math.log10(v + 1e-9)));
  for (const f of db) for (const v of f) maxDb = Math.max(maxDb, v);
  const img = new Uint8Array(cols * rows * 3);
  for (let y = 0; y < rows; y++) {
    const fr = 30 * Math.pow(22000 / 30, 1 - y / (rows - 1));
    const bin = Math.min(N / 2 - 1, Math.round((fr / SAMPLE_RATE) * N));
    for (let c = 0; c < cols; c++) {
      const t = Math.min(1, Math.max(0, (db[c]![bin]! - (maxDb - 80)) / 80));
      const o = (y * cols + c) * 3;
      img[o] = Math.round(255 * Math.min(1, t * 2)); img[o + 1] = Math.round(255 * Math.max(0, t * 2 - 0.6)); img[o + 2] = Math.round(255 * (t < 0.5 ? t * 1.6 : Math.max(0, 1.6 - t * 1.6)));
    }
  }
  writeFileSync(path, png(cols, rows, img));
}

export default async function (ctx: { args: string[] }): Promise<void> {
  const dir = ctx.args.find((a) => !a.startsWith("--")) ?? DEFAULT_DIR;
  const all = ctx.args.includes("--png=all");
  mkdirSync(dir, { recursive: true });
  const t0 = performance.now();
  console.log("cue".padEnd(20), "dur s".padStart(6), "peak".padStart(6), "rms dB".padStart(7), "centroid".padStart(9), " lo/mid/hi %", " seam / inside");
  for (const id of SFX_CUE_IDS) {
    const def = CUES[id];
    const chans = renderCue(id, 0);
    const mono = chans[0]!;
    const lv = levels(mono);
    const frames = spectro(mono, 48);
    const sj = def.loop ? seamJump(mono) : null;
    console.log(id.padEnd(20), (mono.length / SAMPLE_RATE).toFixed(2).padStart(6), lv.peak.toFixed(2).padStart(6), (20 * Math.log10(lv.rms + 1e-9)).toFixed(1).padStart(7), `${Math.round(centroid(frames))} Hz`.padStart(9), " " + bands(frames) + "   ", sj ? ` ${sj.seam.toFixed(3)} / ${sj.maxInside.toFixed(3)}` : "");
    writeFileSync(`${dir}/${id}.wav`, encodeWav(chans));
    if (all || KEY.includes(id)) spectrogramPng(mono, `${dir}/${id}.png`);
  }
  console.log(`rendered ${SFX_CUE_IDS.length} cues in ${(performance.now() - t0).toFixed(0)} ms (including WAV / analysis) -> ${dir}`);
}
