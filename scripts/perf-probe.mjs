/* global window, document, requestAnimationFrame, GPUAdapter, GPUCommandEncoder, GPUTexture, GPUDevice, GPUBufferUsage, GPUMapMode */
// Frame cost probe (docs/PLAN-v36-frame-rate.md): runs a built client in real Chrome (its own temporary profile, real GPU, no vsync) and
// measures, at fixed places round each map, the frame time, the CPU time of one App frame and the GPU time of every render pass
// (WebGPU timestamp queries). Everything random in the page is seeded, so two builds see the same races.
//
//   npx vite build --outDir /tmp/a && node scripts/perf-probe.mjs --dist /tmp/a --preset high --out a.json
//   options: --maps a,b  --preset low|medium|high|ultra  --spots 8  --frames 60  --drive <s>  --size 1512x945  --dpr 2
//            --off ssao,bloom  --set '{"shadows":"low"}'  --engine webgpu|webgl  --headed  --vsync  --pacer  --shots <dir>  --cpuprofile <file>
import { chromium } from "playwright-core";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (n, d = null) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : d;
};
const flag = (n) => args.includes(`--${n}`);
const ALL = [
  "pinewood-ridge",
  "sunset-canyon",
  "canal-quarter",
  "skyline-loop",
  "frostline-pass",
  "stockholm",
  "container-port",
  "iron-gorge",
  "meridian-international",
  "thames-reach",
  "five-boroughs",
  "long-haul",
];
const dist = path.resolve(opt("dist", "dist"));
const maps = opt("maps")?.split(",") ?? ALL;
const preset = opt("preset", "high");
const spots = Number(opt("spots", 8));
const frames = Number(opt("frames", 60));
const drive = Number(opt("drive", 0));
const [W, H] = opt("size", "1512x945").split("x").map(Number);
const dpr = Number(opt("dpr", 2));
const overrides = JSON.parse(opt("set", "{}"));
const shots = opt("shots");
const cpuprofile = opt("cpuprofile");
const engineKind = opt("engine", "webgpu");

// ---- static server for the built client
const MIME = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const file = path.join(dist, p === "/" ? "index.html" : p);
  if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.statusCode = 404;
    return res.end();
  }
  res.setHeader("content-type", MIME[path.extname(file)] ?? "application/octet-stream");
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

// ---- page side: seeded Math.random, settings, GPU timestamps per pass
function pageInit({ preset, overrides, pacer }) {
  let s = 0x9e3779b9;
  Math.random = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  localStorage.setItem("rg.debug", "1");
  localStorage.setItem(
    "racing-game.settings",
    JSON.stringify({
      version: 2,
      graphicsPreset: preset,
      graphicsOverrides: { dynamicResolution: false, ...overrides },
      renderer: "auto",
      audio: { master: 0, music: 0, effects: 0 },
      lastMapId: "pinewood-ridge",
      lastLaps: 1,
      steadyFrames: pacer, // the pacer skips refreshes: off while measuring what a frame costs (--pacer turns it on)
      tutorialDone: true,
      tutorialSeenVersion: 99,
    }),
  );
  const P = (window.__probe = { on: false, gpu: [], cur: null, free: [], dev: null, viewLabel: new WeakMap() });
  if (typeof GPUAdapter === "undefined") return;
  const reqDev = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = async function (d = {}) {
    if (this.features.has("timestamp-query"))
      d = { ...d, requiredFeatures: [...new Set([...(d.requiredFeatures ?? []), "timestamp-query"])] };
    const dev = await reqDev.call(this, d);
    if (dev.features.has("timestamp-query")) P.dev = dev;
    return dev;
  };
  // render pipelines made during the drive: the GPU process compiles them on first use and the frame waits
  P.pipes = [];
  for (const k of ["createRenderPipeline", "createComputePipeline"]) {
    const mk = GPUDevice.prototype[k];
    GPUDevice.prototype[k] = function (d) {
      if (P.onPipe) {
        const t = d.fragment?.targets?.map((x) => x?.format).join("+") ?? "compute";
        P.pipes.push([
          Math.round(performance.now() - P.pipeT0),
          P.drawing?.() ?? "",
          t,
          d.depthStencil
            ? `${d.depthStencil.depthCompare}${d.depthStencil.depthWriteEnabled ? "+w" : ""} bias ${d.depthStencil.depthBias ?? 0}`
            : "no depth",
          `${d.primitive?.topology} cull ${d.primitive?.cullMode} ${d.primitive?.frontFace ?? ""} x${d.multisample?.count ?? 1}`,
          d.fragment?.targets?.[0]?.blend ? "blend" : "",
          new Error().stack
            .match(/at [\w.<>]+/g)
            ?.slice(1, 16)
            .join(" ") ?? "",
        ]);
      }
      return mk.call(this, d);
    };
  }
  const mkView = GPUTexture.prototype.createView;
  GPUTexture.prototype.createView = function (d) {
    const v = mkView.call(this, d);
    P.viewLabel.set(v, `${this.label || "?"} ${this.width}x${this.height}`);
    return v;
  };
  // draws per pass: Babylon records either straight into the pass or into bundles it executes there
  const bundleDraws = new WeakMap();
  const encDraws = new WeakMap();
  P.draws = {};
  P.tris = 0;
  const pass = new WeakMap();
  for (const proto of [window.GPURenderPassEncoder?.prototype, window.GPURenderBundleEncoder?.prototype]) {
    for (const k of ["draw", "drawIndexed", "drawIndirect", "drawIndexedIndirect"]) {
      const orig = proto[k];
      proto[k] = function (a, b, c, d, e) {
        if (P.on) {
          P.drawN = (P.drawN ?? 0) + 1;
          const l = pass.get(this);
          if (l !== undefined) P.draws[l] = (P.draws[l] ?? 0) + 1;
          else encDraws.set(this, (encDraws.get(this) ?? 0) + 1);
        }
        return orig.call(this, a, b, c, d, e);
      };
    }
  }
  const fin = window.GPURenderBundleEncoder.prototype.finish;
  window.GPURenderBundleEncoder.prototype.finish = function (d) {
    const b = fin.call(this, d);
    bundleDraws.set(b, encDraws.get(this) ?? 0);
    return b;
  };
  const exec = window.GPURenderPassEncoder.prototype.executeBundles;
  window.GPURenderPassEncoder.prototype.executeBundles = function (bs) {
    if (P.on) {
      const l = pass.get(this) ?? "?";
      for (const b of bs) P.draws[l] = (P.draws[l] ?? 0) + (bundleDraws.get(b) ?? 0);
    }
    return exec.call(this, bs);
  };
  const N = 512;
  const slot = () => {
    const f = P.free.pop();
    if (f) return Object.assign(f, { n: 0, labels: [] });
    const d = P.dev;
    return {
      qs: d.createQuerySet({ type: "timestamp", count: N }),
      res: d.createBuffer({ size: N * 8, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }),
      read: d.createBuffer({ size: N * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }),
      n: 0,
      labels: [],
    };
  };
  const stamp = (d, label) => {
    if (!P.on || !P.dev) return d;
    const c = (P.cur ??= slot());
    if (c.n + 2 > N) return d;
    const i = c.n;
    c.n += 2;
    c.labels.push(label);
    return { ...d, timestampWrites: { querySet: c.qs, beginningOfPassWriteIndex: i, endOfPassWriteIndex: i + 1 } };
  };
  const brp = GPUCommandEncoder.prototype.beginRenderPass;
  GPUCommandEncoder.prototype.beginRenderPass = function (d) {
    const ca = [...(d.colorAttachments ?? [])].find(Boolean);
    const v = ca
      ? (P.viewLabel.get(ca.view) ?? "?")
      : `depth ${P.viewLabel.get(d.depthStencilAttachment?.view) ?? "?"}`;
    const nCol = [...(d.colorAttachments ?? [])].filter(Boolean).length;
    const name = (d.label ?? "").replace(/^\[\d+\|\d+\] - /, "");
    const label = `${name} <${v}>${nCol > 1 ? ` mrt${nCol}` : ""}`;
    const enc = brp.call(this, stamp(d, label));
    pass.set(enc, label);
    return enc;
  };
  const bcp = GPUCommandEncoder.prototype.beginComputePass;
  GPUCommandEncoder.prototype.beginComputePass = function (d = {}) {
    return bcp.call(this, stamp(d, `compute ${d.label ?? ""}`));
  };
  P.endFrame = () => {
    const c = P.cur;
    P.cur = null;
    if (!c || c.n === 0) return;
    const enc = P.dev.createCommandEncoder();
    enc.resolveQuerySet(c.qs, 0, c.n, c.res, 0);
    enc.copyBufferToBuffer(c.res, 0, c.read, 0, c.n * 8);
    P.dev.queue.submit([enc.finish()]);
    const sink = P.gpu;
    c.read.mapAsync(GPUMapMode.READ, 0, c.n * 8).then(
      () => {
        const t = new BigUint64Array(c.read.getMappedRange(0, c.n * 8));
        const iv = [];
        for (let i = 0; i < c.labels.length; i++) {
          const a = Number(t[2 * i]) / 1e6,
            b = Number(t[2 * i + 1]) / 1e6;
          if (a > 0 && b >= a) iv.push([a, b, c.labels[i]]);
        }
        c.read.unmap();
        P.free.push(c);
        iv.sort((x, y) => x[0] - y[0]);
        // busy = union of the pass intervals (on tile GPUs one pass's vertex work overlaps the previous one's fragments);
        // `own` = the part of the union a pass adds: sums to busy
        let busy = 0,
          end = -Infinity;
        const own = [];
        for (const [a, b, l] of iv) {
          const add = Math.max(0, b - Math.max(a, end));
          busy += add;
          end = Math.max(end, b);
          own.push([l, add, b - a]);
        }
        sink.push({ busy, own });
      },
      () => {},
    );
  };
}

/** Runs in the page: hooks the app's frame once, returns nothing. */
function pageHook({ capInFlight }) {
  const P = window.__probe;
  const app = window.__game.app;
  if (P.hooked) return;
  P.hooked = true;
  P.cpu = [];
  P.dt = [];
  P.vs = []; // intervals of the frame timestamps (the refresh each drawn frame belongs to): what the screen shows
  let last = 0;
  let lastVs = 0;
  // per frame: sim (all ticks), each render target pass and the rest of scene.render, by wrapping the session's own calls
  const ses = window.__game.app._session;
  const scene = ses.scene;
  let f = null;
  const time = (obj, k, name) => {
    const orig = obj[k].bind(obj);
    obj[k] = (...a) => {
      if (!f) return orig(...a);
      const t = performance.now();
      const r = orig(...a);
      f[name] = (f[name] ?? 0) + performance.now() - t;
      return r;
    };
  };
  time(ses.sim, "update", "sim");
  time(scene, "render", "render");
  const tick = ses.sim.tick;
  ses.sim.tick = () => {
    if (f) f.ticks = (f.ticks ?? 0) + 1;
    tick();
  };
  if (ses.hud) time(ses.hud, "update", "hud");
  if (ses.audio) time(ses.audio, "update", "audio");
  P.frames = [];
  const inner = app.frameBody.bind(app);
  // at most 3 frames in flight: without vsync the CPU would run ahead of a busy GPU until Chrome's command buffer is full and
  // then stall for 50-100 ms inside some writeBuffer (a fault of the uncapped setup, not of the game). The cap is released by a
  // late callback, so dt and fps here are only a rough guide: compare cpu and gpu ms
  let inFlight = 0;
  app.frameBody = () => {
    if (capInFlight && inFlight >= 3) return;
    if (capInFlight && P.dev) {
      inFlight++;
      queueMicrotask(() => P.dev.queue.onSubmittedWorkDone().then(() => inFlight--));
    }
    const t = performance.now();
    f = {};
    inner();
    if (f.render === undefined) return; // a refresh the frame pacer (or the frame cap) left out
    // a late callback runs at once, so performance.now() intervals look even while the screen alternates 8.3 / 16.7 ms
    const vs = document.timeline.currentTime;
    if (P.on && last) {
      P.dt.push(t - last);
      P.vs.push(vs - lastVs);
    }
    last = t;
    lastVs = vs;
    if (P.on) {
      f.cpu = performance.now() - t;
      f.draws = P.drawN;
      P.drawN = 0;
      P.cpu.push(f.cpu);
      P.frames.push(f);
    }
    f = null;
  };
  app.engine.onEndFrameObservable.add(() => P.endFrame?.());
}

async function pageMeasure({ frames }) {
  const P = window.__probe;
  P.cpu.length = P.dt.length = 0;
  P.gpu = [];
  const scene = window.__game.scene;
  const eng = scene.getEngine();
  P.on = true;
  P.draws = {};
  const f0 = eng.frameId;
  while (eng.frameId - f0 < frames) await new Promise((r) => requestAnimationFrame(r));
  P.on = false;
  const nf = Math.max(1, P.cpu.length);
  await new Promise((r) => setTimeout(r, 120));
  const q = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] ?? 0;
  const passes = {};
  for (const f of P.gpu) {
    for (const [l, own, raw] of f.own) {
      const e = (passes[l] ??= { own: 0, raw: 0, n: 0 });
      e.own += own;
      e.raw += raw;
      e.n++;
    }
  }
  for (const [l, d] of Object.entries(P.draws))
    (passes[l] ??= { own: 0, raw: 0, n: 0 }).draws = Math.round((d / nf) * 10) / 10;
  const n = Math.max(1, P.gpu.length);
  for (const e of Object.values(passes)) {
    e.own /= n;
    e.raw /= n;
    e.n /= n;
  }
  return {
    frames: P.dt.length,
    dt: q(P.dt, 0.5),
    dtP95: q(P.dt, 0.95),
    dtMax: q(P.dt, 1),
    cpu: q(P.cpu, 0.5),
    cpuP95: q(P.cpu, 0.95),
    gpu: q(
      P.gpu.map((g) => g.busy),
      0.5,
    ),
    gpuP95: q(
      P.gpu.map((g) => g.busy),
      0.95,
    ),
    draws: Math.round(Object.values(P.draws).reduce((a, b) => a + b, 0) / nf),
    active: scene.getActiveMeshes().length,
    tris: Math.round(scene.getActiveIndices() / 3),
    passes,
  };
}

/** Puts the field round lap fraction `f`: the player there, the 7 others 12..84 m ahead, at rest; the sim stands still. */
function pageSpot(f) {
  const g = window.__game;
  g.setRealtime(false);
  const t = g.track();
  const L = t.length;
  const n = Math.min(8, g.viewCars ? 8 : 1);
  for (let i = 0; i < n; i++) {
    const d = (((f * L + (i === 0 ? 0 : i * 12)) % L) + L) % L;
    const s = t.spotAt(d, i === 0 ? 0 : i % 2 ? 2.2 : -2.2);
    g.teleportCar(i, s.position.x, s.position.z, s.heading, 0);
  }
  g.advance(0.2);
}

async function pageDrive({ seconds }) {
  const P = window.__probe;
  const g = window.__game;
  const scene = g.scene;
  const eng = scene.getEngine();
  g.reset({ countdown: false, laps: 1 });
  g.setRealtime(true);
  g.setAutopilot(true);
  await new Promise((r) => setTimeout(r, 1500));
  g.perfCounters?.("reset");
  // what a compile during the drive was: its defines against the nearest variant already compiled, and the stack
  const fx = eng._compiledEffects;
  Error.stackTraceLimit = 40;
  let drawing = "";
  const { prototype: SM } = scene.meshes.find((x) => x.subMeshes?.length).subMeshes[0].constructor;
  const smRender = SM.render;
  SM.render = function (a) {
    drawing = `${this.getRenderingMesh().name} / ${this.getMaterial()?.name} in ${eng._currentRenderTarget?.texture?.label ?? eng._currentRenderTarget?.label ?? "main"}`;
    return smRender.call(this, a);
  };
  const shadowGens = scene.lights.map((l) => l.getShadowGenerator()).filter(Boolean);
  for (const sg of shadowGens) {
    const ready = sg.isReady;
    sg.isReady = function (sub, ...a) {
      drawing = `${sub.getMesh().name} / ${sub.getMaterial()?.name} in the shadow map`;
      return ready.call(this, sub, ...a);
    };
  }
  const known = new Set(Object.keys(fx));
  const create = eng.createEffect;
  const compiled = [];
  eng.createEffect = function (...a) {
    const eff = create.apply(this, a);
    for (const k of known.size === Object.keys(fx).length ? [] : Object.keys(fx))
      if (!known.has(k)) {
        const base = k.split("@")[0];
        const set = (x) => new Set(x.split(/\n|@/));
        const mine = set(k);
        let best = null;
        for (const o of known) {
          if (o.split("@")[0] !== base) continue;
          const other = set(o);
          const d = [
            ...[...mine].filter((x) => !other.has(x)).map((x) => "+" + x),
            ...[...other].filter((x) => !mine.has(x)).map((x) => "-" + x),
          ];
          if (!best || d.length < best.length) best = d;
        }
        known.add(k);
        compiled.push({
          drawing,
          t: Math.round(performance.now() - t0),
          diff: best,
          stack: new Error().stack
            .split("\n")
            .slice(2, 24)
            .map((x) => x.trim().slice(0, 90)),
        });
      }
    return eff;
  };
  P.cpu.length = P.dt.length = P.vs.length = P.frames.length = 0;
  P.gpu = [];
  P.on = true;
  const t0 = performance.now();
  for (const ps of scene.particleSystems) {
    const render = ps.render;
    ps.render = function (...a) {
      drawing = `particles ${ps.name} (blend ${ps.blendMode}, started ${ps.isStarted?.()})`;
      return render.apply(this, a);
    };
  }
  P.pipes.length = 0;
  P.pipeT0 = t0;
  P.drawing = () => drawing;
  P.onPipe = true;
  const tasks = []; // main-thread tasks over 50 ms: [start, ms]
  const po = new PerformanceObserver((l) => {
    for (const e of l.getEntries()) tasks.push([Math.round(e.startTime - t0), Math.round(e.duration)]);
  });
  po.observe({ type: "longtask" });
  while (performance.now() - t0 < seconds * 1000) await new Promise((r) => setTimeout(r, 100));
  P.on = false;
  P.onPipe = false;
  g.setAutopilot(false);
  await new Promise((r) => setTimeout(r, 150));
  const q = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] ?? 0;
  const gb = P.gpu.map((x) => x.busy);
  const c = g.perfCounters?.();
  eng.createEffect = create;
  SM.render = smRender;
  for (const sg of shadowGens) delete sg.isReady;
  const sum = P.dt.reduce((a, b) => a + b, 0);
  // what the slow frames (CPU over 1.6x the median) spend more on than the typical ones
  const med = q(P.cpu, 0.5);
  const split = (list) => {
    const o = { n: list.length };
    for (const k of ["cpu", "sim", "ticks", "render", "hud", "audio", "draws"])
      o[k] = Math.round((100 * list.reduce((a, x) => a + (x[k] ?? 0), 0)) / Math.max(1, list.length)) / 100;
    return o;
  };
  const slow = P.frames.filter((x) => x.cpu > 1.6 * med);
  const usual = P.frames.filter((x) => x.cpu <= 1.6 * med);
  return {
    usual: split(usual),
    slow: split(slow),
    frames: P.dt.length,
    // frames over 40 ms: [ms into the drive, interval, CPU ms of the frame before it, its own CPU ms]
    longAt: P.dt.flatMap((d, i) =>
      d > 40
        ? [[P.dt.slice(0, i).reduce((a, b) => a + b, 0), d, P.cpu[i - 1] ?? 0, P.cpu[i]].map((x) => Math.round(x))]
        : [],
    ),
    longTasks: tasks,
    pipelines: P.pipes,
    fps: (1000 * P.dt.length) / sum,
    dt: { p50: q(P.dt, 0.5), p95: q(P.dt, 0.95), p99: q(P.dt, 0.99), max: q(P.dt, 1) },
    cpu: { p50: q(P.cpu, 0.5), p95: q(P.cpu, 0.95), p99: q(P.cpu, 0.99), max: q(P.cpu, 1) },
    gpu: { p50: q(gb, 0.5), p95: q(gb, 0.95), p99: q(gb, 0.99) },
    over8: P.dt.filter((d) => d > 8.4).length / P.dt.length,
    over16: P.dt.filter((d) => d > 16.8).length / P.dt.length,
    // judder: drawn frames whose interval differs from the one before by more than half a 120 Hz refresh
    judder: P.vs.filter((d, i) => i > 0 && Math.abs(d - P.vs[i - 1]) > 4.17).length / P.vs.length,
    vs: { p5: q(P.vs, 0.05), p50: q(P.vs, 0.5), p95: q(P.vs, 0.95), max: q(P.vs, 1) },
    pacer: g.pacer?.(),
    compiles: c?.compiles,
    compileNames: c?.compileNames,
    compiled,
    newMaterials: c?.newMaterials,
    lightDirty: c?.lightDirtyPerSec,
    dirtyPrepares: c?.dirtyPreparesPerSec,
  };
}

const browser = await chromium.launch({
  channel: "chrome",
  headless: !flag("headed"),
  args: [
    "--enable-unsafe-webgpu",
    "--enable-webgpu-developer-features",
    ...(flag("vsync") ? [] : ["--disable-gpu-vsync", "--disable-frame-rate-limit"]),
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--enable-precise-memory-info",
    "--mute-audio",
    "--use-angle=metal",
  ],
});
const out = {
  dist,
  preset,
  overrides,
  size: `${W}x${H}@${dpr}`,
  engine: engineKind,
  at: new Date().toISOString(),
  maps: {},
};
const f2 = (v) => (v ?? 0).toFixed(2);
for (const id of maps) {
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: dpr });
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 300)));
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
  await page.addInitScript(pageInit, { preset, overrides, pacer: flag("pacer") });
  const off = opt("off") ? `&off=${opt("off")}` : "";
  await page.goto(`${base}/?debug&map=${id}&racers=8&ai=medium&mute&engine=${engineKind}${off}`);
  try {
    await page.waitForFunction(
      () => window.__game?.app?.state?.kind === "race" && !!window.__game.perfCounters?.(),
      null,
      { timeout: 120000, polling: 200 },
    );
  } catch (e) {
    console.error(`${id}: not ready`, errors.slice(0, 5), String(e).slice(0, 200));
    await ctx.close();
    continue;
  }
  await page.evaluate(pageHook, { capInFlight: !flag("vsync") });
  const m = { spots: [], drive: null, errors };
  const cdp = cpuprofile ? await ctx.newCDPSession(page) : null;
  for (let i = 0; i < spots; i++) {
    const at = i / spots + 0.03;
    await page.evaluate(pageSpot, at);
    await page.waitForTimeout(700); // chase camera, probe, LOD and caster queues settle
    if (cdp && i === 0) {
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
      await cdp.send("Profiler.start");
    }
    const r = await page.evaluate(pageMeasure, { frames });
    m.spots.push({ at, ...r });
    if (shots) {
      fs.mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: path.join(shots, `${id}-${i}.jpg`), type: "jpeg", quality: 92 });
    }
  }
  if (cdp) {
    const { profile } = await cdp.send("Profiler.stop");
    fs.writeFileSync(`${cpuprofile}.${id}.cpuprofile`, JSON.stringify(profile));
  }
  if (drive > 0) {
    if (cdp) await cdp.send("Profiler.start");
    m.drive = await page.evaluate(pageDrive, { seconds: drive });
    if (cdp)
      fs.writeFileSync(
        `${cpuprofile}.${id}.drive.cpuprofile`,
        JSON.stringify((await cdp.send("Profiler.stop")).profile),
      );
  }
  out.maps[id] = m;
  const s = m.spots;
  if (s.length) {
    const avg = (k) => s.reduce((a, x) => a + x[k], 0) / s.length;
    const max = (k) => Math.max(...s.map((x) => x[k]));
    console.log(
      `${id.padEnd(24)} dt ${f2(avg("dt"))} (max ${f2(max("dt"))})  cpu ${f2(avg("cpu"))} (${f2(max("cpu"))})  gpu ${f2(avg("gpu"))} (${f2(max("gpu"))})  draws ${Math.round(avg("draws"))} (${max("draws")})  tris ${(avg("tris") / 1e6).toFixed(2)}M (${(max("tris") / 1e6).toFixed(2)})${errors.length ? `  ERRORS ${errors.length}: ${errors[0]}` : ""}`,
    );
  }
  if (m.drive) {
    const d = m.drive;
    console.log(
      `${"".padEnd(24)} drive: ${d.fps.toFixed(0)} fps  dt p50 ${f2(d.dt.p50)} p95 ${f2(d.dt.p95)} p99 ${f2(d.dt.p99)} max ${f2(d.dt.max)}  cpu p50 ${f2(d.cpu.p50)} p95 ${f2(d.cpu.p95)}  gpu p50 ${f2(d.gpu.p50)} p95 ${f2(d.gpu.p95)}  compiles ${d.compiles}  >8.3ms ${(d.over8 * 100).toFixed(1)}%  screen p5 ${f2(d.vs.p5)} p50 ${f2(d.vs.p50)} p95 ${f2(d.vs.p95)} max ${f2(d.vs.max)} judder ${(d.judder * 100).toFixed(1)}%${d.pacer ? `  pacer 1/${d.pacer.divisor} of ${d.pacer.refreshHz.toFixed(0)} Hz` : ""}`,
    );
    console.log(
      `${"".padEnd(24)}   usual ${JSON.stringify(d.usual)}\n${"".padEnd(24)}   slow  ${JSON.stringify(d.slow)}`,
    );
  }
  await ctx.close();
}
await browser.close();
server.close();
if (opt("out")) fs.writeFileSync(opt("out"), JSON.stringify(out, null, 1));
