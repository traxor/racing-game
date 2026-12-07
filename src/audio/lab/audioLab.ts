// Audio lab: a plain DOM dev page (`?audiolab`) to listen to the procedural audio without starting the game. Sections
// register themselves in labSections.ts; this file builds the page, owns the AudioContext, the master bus, the analyser
// and the engine section (class picker, RPM / load / damage sliders, shifts, limiter, lift-off, a full-throttle run
// through a simple gear table, and a drive-by with Doppler).
import { EngineVoice } from "../engine/EngineVoice";
import { ENGINE_PROFILES, engineProfileFor } from "../engine/profiles";
import { TestDrive } from "../engine/testDrive";
import { labButton, labEl, labSections, labSlider, registerLabSection } from "./labSections";
// Other audio work adds its lab section with a side-effect import here, e.g. `import "../music/musicLab";`
import "../sfx/labSfx";
import "../music/labMusic";

interface ManualState {
  rpm: number;
  load: number;
  throttle: number;
  damage: number;
  running: boolean;
  limiter: boolean;
}

function engineSection(root: HTMLElement, ctx: AudioContext, out: AudioNode): void {
  const ids = Object.keys(ENGINE_PROFILES);
  let prof = engineProfileFor(ids[0]!);
  let voice = new EngineVoice(ctx, out, prof, { spatial: false });
  const m: ManualState = { rpm: prof.idleRpm, load: 0.3, throttle: 0, damage: 0, running: true, limiter: false };
  let shiftSeq = 0;
  let shiftDir = 0;
  let shiftUntil = 0;
  let rpmOffset = 0; // transient added by the shift buttons
  let drive: TestDrive | null = null;
  let driveT0 = 0;
  let liftUntil = 0;
  let byeVoice: EngineVoice | null = null;
  let byeT0 = 0;

  const info = labEl("div");
  info.style.cssText = "font:12px monospace;margin:6px 0;opacity:.8;white-space:pre";
  const select = labEl("select");
  select.style.cssText = "font:inherit;padding:4px";
  for (const id of ids) select.append(labEl("option", { value: id, textContent: id }));
  select.addEventListener("change", () => {
    voice.dispose();
    prof = engineProfileFor(select.value);
    voice = new EngineVoice(ctx, out, prof, { spatial: false });
    rpm.el.min = String(prof.idleRpm);
    rpm.el.max = String(prof.limiterRpm);
    rpm.set(prof.idleRpm);
    m.rpm = prof.idleRpm;
    drive = null;
  });
  root.append(labEl("div", {}, "Class: ", select));
  const rpm = labSlider(root, "RPM", prof.idleRpm, prof.limiterRpm, prof.idleRpm, 10, (v) => (m.rpm = v));
  labSlider(root, "Load", 0, 1, m.load, 0.01, (v) => (m.load = v));
  labSlider(root, "Throttle", 0, 1, m.throttle, 0.01, (v) => (m.throttle = v));
  labSlider(root, "Damage", 0, 1, 0, 0.01, (v) => (m.damage = v));

  const shift = (dir: 1 | -1): void => {
    const now = ctx.currentTime;
    shiftSeq++;
    shiftDir = dir;
    shiftUntil = now + (dir > 0 ? 0.2 : 0.12);
    rpmOffset = dir > 0 ? -m.rpm * 0.2 : m.rpm * 0.18;
  };
  const row = labEl("div");
  row.append(
    labButton("Upshift", () => shift(1)),
    labButton("Downshift", () => shift(-1)),
    labButton("Limiter on/off", () => (m.limiter = !m.limiter)),
    labButton("Lift-off (2.5 s)", () => (liftUntil = ctx.currentTime + 2.5)),
    labButton("Engine on/off", () => (m.running = !m.running)),
    labButton("Full-throttle run", () => {
      drive = new TestDrive(prof);
      driveT0 = ctx.currentTime;
    }),
    labButton("Drive-by 180 km/h", () => {
      byeVoice?.dispose();
      byeVoice = new EngineVoice(ctx, out, prof, { spatial: true });
      byeT0 = ctx.currentTime + 0.3;
    }),
    labButton("Stop run", () => (drive = null)),
  );
  root.append(row, info);

  let last = performance.now();
  const frame = (): void => {
    const now = ctx.currentTime;
    const dt = Math.min(0.05, (performance.now() - last) / 1000);
    last = performance.now();
    rpmOffset *= Math.exp(-dt / (shiftDir > 0 ? 0.25 : 0.35));
    const lifting = now < liftUntil;
    let u = {
      rpm: Math.max(0, m.rpm + rpmOffset),
      load: lifting ? 0 : m.load,
      throttle: lifting ? 0 : m.throttle,
      shifting: now < shiftUntil,
      shiftDir,
      shiftSeq,
      onLimiter: m.limiter,
      damage: m.damage,
      running: m.running,
    };
    if (drive) {
      const t = now - driveT0;
      const thr = t < 0.8 ? 0.3 : t < 9 ? 1 : 0;
      const f = drive.step(dt, thr, t > 12 ? 0.15 : 0);
      u = {
        rpm: f.rpm,
        load: f.load,
        throttle: f.throttle,
        shifting: f.shifting,
        shiftDir: f.shiftDir,
        shiftSeq: f.shiftSeq,
        onLimiter: f.onLimiter,
        damage: m.damage,
        running: true,
      };
      info.textContent = `run t=${t.toFixed(1)}s gear ${f.gear} ${Math.round(f.speed * 3.6)} km/h ${Math.round(f.rpm)} rpm`;
      if (t > 16) drive = null;
    } else
      info.textContent = `rpm ${Math.round(u.rpm)} load ${u.load.toFixed(2)} thr ${u.throttle.toFixed(2)}${u.shifting ? " SHIFT" : ""}${u.onLimiter ? " LIMITER" : ""}`;
    voice.update(u);
    if (byeVoice) {
      const t = now - byeT0;
      const v = 50; // 180 km/h
      const x = -v * 3 + v * t;
      const rpmBy = prof.redlineRpm * 0.82;
      byeVoice.update({
        rpm: rpmBy,
        load: 0.9,
        throttle: 1,
        shifting: false,
        shiftDir: 0,
        shiftSeq: 0,
        onLimiter: false,
        damage: 0,
        running: true,
        position: { x, y: 0.5, z: -7 },
        velocity: { x: v, y: 0, z: 0 },
        listenerPos: { x: 0, y: 1.5, z: 0 },
        listenerVel: { x: 0, y: 0, z: 0 },
      });
      if (t > 6.5) {
        byeVoice.dispose();
        byeVoice = null;
      }
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

registerLabSection("Engine", engineSection);

function drawScope(canvas: HTMLCanvasElement, an: AnalyserNode): void {
  const c = canvas.getContext("2d")!;
  const w = canvas.width;
  const h = canvas.height;
  const td = new Float32Array(an.fftSize);
  const fd = new Float32Array(an.frequencyBinCount);
  const loop = (): void => {
    an.getFloatTimeDomainData(td);
    an.getFloatFrequencyData(fd);
    c.fillStyle = "#101418";
    c.fillRect(0, 0, w, h);
    // spectrum, log frequency 30 Hz .. 16 kHz
    const sr = an.context.sampleRate;
    c.strokeStyle = "#f5a742";
    c.beginPath();
    for (let x = 0; x < w; x++) {
      const f = 30 * Math.pow(16000 / 30, x / w);
      const bin = Math.min(fd.length - 1, Math.round((f / (sr / 2)) * fd.length));
      const y = h - ((fd[bin]! + 100) / 100) * h * 0.95;
      if (x === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    c.stroke();
    c.strokeStyle = "#6fd3ff";
    c.beginPath();
    const step = Math.floor(td.length / w);
    for (let x = 0; x < w; x++) {
      const y = h * 0.25 - td[x * step]! * h * 0.22;
      if (x === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    c.stroke();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

export function runAudioLab(): void {
  document.title = "Audio lab";
  document.getElementById("renderCanvas")?.remove(); // the game canvas is a full-screen layer over the page
  document.documentElement.style.overflow = "auto";
  document.body.style.cssText =
    "margin:0;background:#161b22;color:#dde4ec;font:14px system-ui,sans-serif;overflow:auto";
  const root = labEl("div");
  root.style.cssText = "max-width:900px;margin:0 auto;padding:20px";
  document.body.append(root);
  root.append(labEl("h2", { textContent: "Audio lab" }));
  const start = labButton("Start audio", () => {
    start.remove();
    const ctx = new AudioContext({ latencyHint: "interactive" });
    void ctx.resume();
    const master = ctx.createGain();
    master.gain.value = 0.8;
    const an = ctx.createAnalyser();
    an.fftSize = 4096;
    an.smoothingTimeConstant = 0.7;
    master.connect(an);
    an.connect(ctx.destination);
    const canvas = labEl("canvas", { width: 860, height: 220 });
    canvas.style.cssText = "width:100%;max-width:860px;border:1px solid #333";
    root.append(canvas);
    drawScope(canvas, an);
    labSlider(root, "Master", 0, 1, 0.8, 0.01, (v) => (master.gain.value = v));
    for (const s of labSections()) {
      const box = labEl("section");
      box.style.cssText = "margin:16px 0;padding:10px 12px;border:1px solid #2c333c;border-radius:6px";
      box.append(labEl("h3", { textContent: s.name }));
      root.append(box);
      s.build(box, ctx, master);
    }
  });
  root.append(start, labEl("p", { textContent: "A click is needed before the browser lets a page make sound." }));
}
