// Browser-side entry for scripts/probes/musicPlayerProbe.ts: drives the real MusicPlayer on a real AudioContext.
import { MusicPlayer } from "../../src/audio/music/MusicPlayer";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function run(): Promise<unknown> {
  const log: string[] = [];
  const ctx = new AudioContext();
  await ctx.resume();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  analyser.connect(ctx.destination);
  const buf = new Float32Array(2048);
  const rms = async (ms: number): Promise<number> => {
    let peak = 0;
    const end = performance.now() + ms;
    let s = 0;
    let n = 0;
    while (performance.now() < end) {
      analyser.getFloatTimeDomainData(buf);
      for (const x of buf) { s += x * x; n++; peak = Math.max(peak, Math.abs(x)); }
      await sleep(20);
    }
    void peak;
    return Math.sqrt(s / Math.max(1, n));
  };
  const db = (x: number): string => (20 * Math.log10(Math.max(1e-9, x))).toFixed(1);
  const music = new MusicPlayer(ctx, analyser);
  let t0 = performance.now();
  await music.prepare("menu");
  log.push(`prepare menu: ${(performance.now() - t0).toFixed(0)} ms; cached ${(music.cachedBytes() / 1048576).toFixed(1)} MB`);
  music.play("menu", { fadeIn: 0.5 });
  await sleep(800);
  log.push(`menu playing, rms ${db(await rms(1500))} dB; ctx.currentTime ${ctx.currentTime.toFixed(2)}`);
  music.stop(0.4);
  await sleep(700);
  log.push(`after stop, rms ${db(await rms(500))} dB`);

  // abort mid-render
  const ctrl = new AbortController();
  const p = music.prepare("skyline-loop", ctrl.signal).then(() => "finished", (e: Error) => e.name);
  await sleep(60);
  ctrl.abort();
  log.push(`abort during prepare: ${await p}; ready ${music.isReady("skyline-loop")}`);

  // frames stay alive while preparing: longest gap between rAF-less timer ticks
  t0 = performance.now();
  let last = performance.now();
  let worst = 0;
  const timer = setInterval(() => { const n = performance.now(); worst = Math.max(worst, n - last); last = n; }, 4);
  await music.prepare("pinewood-ridge");
  clearInterval(timer);
  log.push(`prepare pinewood-ridge: ${(performance.now() - t0).toFixed(0)} ms; longest main-thread stall ${worst.toFixed(0)} ms; cached ${(music.cachedBytes() / 1048576).toFixed(1)} MB`);
  music.play("pinewood-ridge", { fadeIn: 0.3, intensity: 0 });
  await sleep(1200);
  const r0 = await rms(1200);
  music.setIntensity(0.5);
  await sleep(2500);
  const r5 = await rms(1500);
  music.setIntensity(1);
  await sleep(2800);
  const r10 = await rms(1500);
  log.push(`intensity 0 / 0.5 / 1 rms: ${db(r0)} / ${db(r5)} / ${db(r10)} dB`);
  music.setIntensity(0);
  music.finalLap();
  await sleep(3000);
  log.push(`final lap (intensity 0 forced up to drive): rms ${db(await rms(1000))} dB`);
  await music.prepare("results");
  await music.playSting("results");
  await sleep(1500);
  log.push(`results sting rms ${db(await rms(1500))} dB; playing track ${music.playing}`);
  await music.prepare("sunset-canyon");
  log.push(`race tracks cached after preparing a second one: pinewood ${music.isReady("pinewood-ridge")}, canyon ${music.isReady("sunset-canyon")}; cached ${(music.cachedBytes() / 1048576).toFixed(1)} MB`);
  music.dispose();
  log.push("disposed");
  return log;
}
(window as unknown as { __run: () => Promise<unknown> }).__run = run;
