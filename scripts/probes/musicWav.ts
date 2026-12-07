// Music probe: renders every track in headless Chromium (the real OfflineAudioContext renderer, via Playwright), writes
// stems, the full mix at intensity 1 and the cues as WAV, prints levels / loudness / render times / loop seams, and
// writes spectrogram PNGs.
//   node scripts/run-ts.mjs scripts/probes/musicWav.ts [trackId ...] [--out=<dir>] [--sr=32000]
// Playwright is not a project dependency: it is resolved from PLAYWRIGHT_DIR (a node_modules containing playwright) (default: the
// globally installed playwright).
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { deflateSync, crc32 } from "node:zlib";
import { build } from "vite";
import { Biquad, encodeWav, seamJump } from "../../src/audio/dsp";
import { stemTargets } from "../../src/audio/music/intensity";

const DEFAULT_OUT = join(tmpdir(), "racing-game-audio", "music");
const PW_CANDIDATES = [
  process.env.PLAYWRIGHT_DIR,
].filter((x): x is string => !!x);

interface Rendered {
  id: string; sr: number; length: number; ms: number; buildMs: number[]; audioMs: number[]; bpm: number; bars: number; seconds: number; loop: boolean;
  stemNames: string[]; peaks: number[]; sections: { kind: string; startBar: number; bars: number }[]; stems: string[][];
}

const db = (x: number): number => 20 * Math.log10(Math.max(1e-9, x));

function decode(b: string): Float32Array {
  const buf = Buffer.from(b, "base64");
  const u8 = new Uint8Array(buf);
  const i16 = new Int16Array(u8.buffer, 0, u8.length >> 1);
  const f = new Float32Array(i16.length);
  for (let i = 0; i < f.length; i++) f[i] = (i16[i]! / 32767) * 2;
  return f;
}

/** BS.1770-style K-weighted loudness (no gating): LUFS-ish. */
function lufs(ch: Float32Array[], sr: number): number {
  let sum = 0;
  for (const c of ch) {
    const hs = new Biquad("highshelf", 1500, 0.7, 4, sr);
    const hp = new Biquad("highpass", 38, 0.5, 0, sr);
    let s = 0;
    for (let i = 0; i < c.length; i++) {
      const y = hp.process(hs.process(c[i]!));
      s += y * y;
    }
    sum += s / c.length;
  }
  return -0.691 + 10 * Math.log10(Math.max(1e-12, sum));
}

/** Look-ahead peak limiter (the probe's stand-in for the player's compressor). Returns the max gain reduction in dB. */
function limit(ch: Float32Array[], sr: number, ceiling: number): number {
  const n = ch[0]!.length;
  const look = Math.round(0.003 * sr);
  const peak = new Float32Array(n);
  for (let i = 0; i < n; i++) peak[i] = Math.max(...ch.map((c) => Math.abs(c[i]!)));
  const need = new Float32Array(n);
  for (let i = 0; i < n; i++) need[i] = peak[i]! > ceiling ? ceiling / peak[i]! : 1;
  // minimum over the look-ahead window, then smoothed release
  const g = new Float32Array(n).fill(1);
  let cur = 1;
  const rel = Math.exp(-1 / (0.12 * sr));
  let minG = 1;
  const dq: number[] = [];
  for (let i = 0; i < n + look; i++) {
    if (i < n) {
      while (dq.length && need[dq[dq.length - 1]!]! >= need[i]!) dq.pop();
      dq.push(i);
    }
    while (dq.length && dq[0]! < i - look) dq.shift();
    const target = dq.length ? need[dq[0]!]! : 1;
    cur = target < cur ? target : 1 - (1 - cur) * rel;
    if (target < cur) cur = target;
    const idx = i - look;
    if (idx >= 0 && idx < n) g[idx] = Math.min(cur, 1);
    minG = Math.min(minG, cur);
  }
  for (let i = 0; i < n; i++) for (const c of ch) c[i]! *= g[i]!;
  return -db(minG);
}

// ------------------------------------------------------------------ spectrogram

function fft(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci;
        const ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

function png(w: number, h: number, rgb: Uint8Array): Uint8Array {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1);
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
}

/** Log-frequency spectrogram (40 Hz - 16 kHz) of mono `x` from `startS` for `durS` seconds. */
function spectrogram(x: Float32Array, sr: number, startS: number, durS: number, cols: number): Uint8Array {
  const N = 2048;
  const rows = 300;
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  const img = new Uint8Array(cols * rows * 3);
  const fmin = 40;
  const fmax = Math.min(16000, sr / 2 - 1);
  for (let c = 0; c < cols; c++) {
    const centre = Math.round((startS + ((c + 0.5) / cols) * durS) * sr);
    for (let i = 0; i < N; i++) {
      const k = centre - N / 2 + i;
      re[i] = (k >= 0 && k < x.length ? x[k]! : 0) * win[i]!;
      im[i] = 0;
    }
    fft(re, im);
    for (let r = 0; r < rows; r++) {
      const f0 = fmin * Math.pow(fmax / fmin, r / rows);
      const f1 = fmin * Math.pow(fmax / fmin, (r + 1) / rows);
      let b0 = Math.floor((f0 / sr) * N);
      const b1 = Math.max(b0 + 1, Math.ceil((f1 / sr) * N));
      let m = 0;
      for (; b0 < b1; b0++) m = Math.max(m, Math.hypot(re[b0]!, im[b0]!));
      const d = db(m / (N / 4));
      const v = Math.max(0, Math.min(1, (d + 90) / 70));
      // magma-ish ramp
      const rr = Math.min(255, Math.round(255 * Math.min(1, v * 1.6)));
      const gg = Math.round(255 * Math.max(0, v * 1.3 - 0.35));
      const bb = Math.round(255 * (v < 0.5 ? v * 1.2 : Math.max(0, 1.2 - v * 1.1) * 0.9 + (v > 0.85 ? (v - 0.85) * 4 : 0)));
      const y = rows - 1 - r;
      img[(y * cols + c) * 3] = rr;
      img[(y * cols + c) * 3 + 1] = Math.min(255, gg);
      img[(y * cols + c) * 3 + 2] = Math.min(255, bb);
    }
  }
  return png(cols, rows, img);
}

// ------------------------------------------------------------------ main

export default async function (ctx: { args: string[] }): Promise<void> {
  const args = ctx.args;
  const out = args.find((a) => a.startsWith("--out="))?.slice(6) ?? DEFAULT_OUT;
  const srArg = args.find((a) => a.startsWith("--sr="))?.slice(5);
  const ids = args.filter((a) => !a.startsWith("--"));
  const all = ["menu", "test-oval", "pinewood-ridge", "sunset-canyon", "canal-quarter", "skyline-loop", "results"];
  const tracks = ids.length ? ids : all;
  mkdirSync(out, { recursive: true });

  const pwDir = PW_CANDIDATES.find((d) => existsSync(d + "/playwright") || existsSync(d + "/playwright-core"));
  if (!pwDir) throw new Error("playwright not found; set PLAYWRIGHT_DIR");
  const req = createRequire(pwDir + "/");
  const { chromium } = req(existsSync(pwDir + "/playwright") ? "playwright" : "playwright-core");

  const built = await build({
    configFile: false,
    logLevel: "silent",
    build: { write: false, minify: false, lib: { entry: "scripts/probes/musicBrowserEntry.ts", formats: ["iife"], name: "MusicBundle", fileName: "m" } },
  });
  const outputs = Array.isArray(built) ? built : [built];
  const code = (outputs[0] as { output: { code?: string }[] }).output[0]!.code!;

  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent("<html><body></body></html>");
  await page.addScriptTag({ content: code });
  console.log(`music probe: ${tracks.length} tracks -> ${out}`);
  let totalBytes = 0;
  const peakTrack = { id: "", bytes: 0 };
  for (const id of tracks.flatMap((t) => (t === "results" || t === "menu" ? [t] : [t, t + "-cue"]))) {
    const renderIn = async (only?: string[]): Promise<Rendered> =>
      (await page.evaluate(([i, s, o]: [string, number | null, string[] | null]) => (window as unknown as { __music: { render: (a: string, b?: number, c?: string[]) => Promise<unknown> } }).__music.render(i, s ?? undefined, o ?? undefined), [id, srArg ? Number(srArg) : null, only ?? null])) as Rendered;
    if (args.includes("--inst") && !id.endsWith("-cue") && id !== "results") {
      // calibration table: each instrument alone (all stems summed at full gain), RMS over the whole loop
      const insts = ["kick", "snare", "clap", "hatC,hatO", "ride,crash", "tom", "perc", "bass", "pad", "arp", "lead", "power", "riser,impact,down"];
      for (const grp of insts) {
        const rr = await renderIn(grp.split(","));
        let ss = 0;
        let pk = 0;
        let n = 0;
        for (const st of rr.stems) for (const c of st) { const f = decode(c); for (let i = 0; i < f.length; i++) { ss += f[i]! * f[i]!; pk = Math.max(pk, Math.abs(f[i]!)); } n += f.length; }
        console.log(`  [${id}] ${grp.padEnd(18)} rms ${db(Math.sqrt(ss / n)).toFixed(1)} dB  peak ${db(pk).toFixed(1)} dBFS (stems summed)  render ${rr.ms.toFixed(0)} ms (audio ${rr.audioMs.map((x) => x.toFixed(0)).join("/")})`);
      }
    }
    const r = await renderIn();
    const sr = r.sr;
    const stems = r.stems.map((ch) => ch.map(decode));
    const bytes = stems.length * 2 * r.length * 4;
    if (!id.endsWith("-cue")) {
      totalBytes += bytes;
      if (bytes > peakTrack.bytes) {
        peakTrack.id = id;
        peakTrack.bytes = bytes;
      }
    }
    const lines: string[] = [];
    const mixOf = (intensity: number): Float32Array[] => {
      const g = stemTargets(intensity, false);
      const m = [new Float32Array(r.length), new Float32Array(r.length)];
      stems.forEach((st, si) => {
        const gain = stems.length === 1 ? 1 : g[si]!;
        for (let c = 0; c < 2; c++) for (let i = 0; i < r.length; i++) m[c]![i]! += st[c]![i]! * gain;
      });
      return m;
    };
    r.stemNames.forEach((name, si) => {
      const st = stems[si]!;
      writeFileSync(`${out}/${id}.${name}.wav`, encodeWav(st, sr));
      if (args.includes("--stemspec") && !id.endsWith("-cue")) {
        const mono = new Float32Array(r.length);
        for (let i = 0; i < r.length; i++) mono[i] = (st[0]![i]! + st[1]![i]!) / 2;
        const full = Math.min(r.seconds, 70);
        writeFileSync(`${out}/${id}.${name}.spec-full.png`, spectrogram(mono, sr, 0, full, Math.round(full * 20)));
      }
      let pk = 0;
      let ss = 0;
      for (const c of st) for (let i = 0; i < c.length; i++) { pk = Math.max(pk, Math.abs(c[i]!)); ss += c[i]! * c[i]!; }
      const sj = seamJump(st[0]!);
      lines.push(`    stem ${name.padEnd(5)} peak ${db(pk).toFixed(1)} dBFS  rms ${db(Math.sqrt(ss / (2 * r.length))).toFixed(1)} dB  seam ${sj.seam.toFixed(4)} vs max-inside ${sj.maxInside.toFixed(4)}${sj.seam > Math.max(0.05, sj.maxInside * 1.5) && r.loop ? "  <-- CLICK?" : ""}`);
    });
    const mixes = r.loop && stems.length > 1 ? [0.2, 0.5, 1] : [1];
    for (const inten of mixes) {
      const m = mixOf(inten);
      const rawPeak = Math.max(...m.map((c) => c.reduce((a, x) => Math.max(a, Math.abs(x)), 0)));
      const rawL = lufs(m, sr);
      const gr = limit(m, sr, 0.89);
      const pk = Math.max(...m.map((c) => c.reduce((a, x) => Math.max(a, Math.abs(x)), 0)));
      lines.push(`    mix i=${inten}: raw peak ${db(rawPeak).toFixed(1)} dBFS, raw ${rawL.toFixed(1)} LUFS; limited (max GR ${gr.toFixed(1)} dB) peak ${db(pk).toFixed(1)} dBFS, ${lufs(m, sr).toFixed(1)} LUFS`);
      if (inten === 1) {
        writeFileSync(`${out}/${id}.mix.wav`, encodeWav(m, sr));
        const mono = new Float32Array(r.length);
        for (let i = 0; i < r.length; i++) mono[i] = (m[0]![i]! + m[1]![i]!) / 2;
        if (!id.endsWith("-cue")) {
          const full = Math.min(r.seconds, 70);
          writeFileSync(`${out}/${id}.spec-full.png`, spectrogram(mono, sr, 0, full, Math.round(full * 20)));
          const dropStart = r.sections.find((s) => s.kind === "drop")?.startBar;
          const s0 = dropStart != null ? (dropStart * 4 * 60) / r.bpm : 0;
          const dur = Math.min(20, r.seconds - s0);
          writeFileSync(`${out}/${id}.spec-20s.png`, spectrogram(mono, sr, s0, dur, 1000));
        }
      }
    }
    console.log(`${id}: ${r.bpm} bpm, ${r.bars} bars, ${r.seconds.toFixed(2)} s${r.loop ? " loop" : ""}, ${sr} Hz, render ${r.ms.toFixed(0)} ms (graph build ${r.buildMs.map((x) => x.toFixed(0)).join("/")} ms per stem, audio ${r.audioMs.map((x) => x.toFixed(0)).join("/")} ms), ${(bytes / 1048576).toFixed(1)} MB (${r.stemNames.length} stem${r.stemNames.length > 1 ? "s" : ""})`);
    console.log(`    sections: ${r.sections.map((s) => `${s.kind}x${s.bars}`).join(" ")}`);
    for (const l of lines) console.log(l);
  }
  console.log(`cached if every track were resident: ${(totalBytes / 1048576).toFixed(1)} MB; the player keeps the menu + results + one race track (largest ${peakTrack.id} ${(peakTrack.bytes / 1048576).toFixed(1)} MB)`);
  await browser.close();
}
