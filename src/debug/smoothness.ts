// Smoothness checks (headless, part of `npm run sim`): drive the real render-side pipeline (FrameClock -> SimLoop
// alpha -> Car.applyRenderPose -> CarCamera) under emulated display rates with timestamp noise, and measure how
// steadily the car sits in front of the camera. Render-only: every frame restores the physics pose, and the sim
// itself still runs whole fixed ticks through debug.advance().
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { FrameClock } from "../app/FrameClock";
import { TUNING } from "../config/tuning";
import type { RaceSession } from "../race/RaceSession";
import { SimLoop } from "../race/SimLoop";
import { CarCamera } from "../vehicle/CarCamera";
import type { Check, ScenarioResult } from "./scenarios";
import { motionBlurPixelShader } from "@babylonjs/core/Shaders/motionBlur.fragment";
import { motionBlurPixelShaderWGSL } from "@babylonjs/core/ShadersWGSL/motionBlur.fragment";
import { patchMotionBlurShader } from "../effects/CarMotionMask";

export interface FramePattern {
  name: string;
  hz: number;
  /** Gaussian timestamp noise (ms, sigma) on top of the vsync times, like performance.now() deltas. */
  jitterMs: number;
}

export interface SmoothnessMetrics {
  /** Largest camera acceleration (m/s^2) of one frame. */
  maxCameraAccel: number;
  /** RMS of the frame-to-frame 2nd difference of the car's depth in front of the camera (m). */
  depthJitter: number;
  /** RMS camera acceleration (m/s^2), from 2nd differences at the display period. */
  cameraAccel: number;
  minDistance: number;
  maxDistance: number;
  /** Frames that ran 0 / 1 / 2 / 3+ sim ticks. */
  ticksPerFrame: [number, number, number, number];
}

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
function gauss(r: () => number): number {
  return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
}

/** Autopilot from rest for `seconds`; metrics over [fromSec, seconds]. Resets the session first and afterwards. */
export function measureSmoothness(
  session: RaceSession,
  pattern: FramePattern,
  seconds = 12,
  fromSec = 1,
  drive: "autopilot" | "slalom" = "autopilot",
): SmoothnessMetrics {
  const dbg = session.debug;
  const step = TUNING.sim.fixedDt;
  dbg.reset();
  if (drive === "autopilot") dbg.setAutopilot(true, 260);
  else dbg.teleport(60, -140, 0, 50); // test-oval start straight at 180 km/h, then weave
  const car = session.cars[0]!;
  const sim = new SimLoop(() => {
    if (drive === "slalom") dbg.setInput({ throttle: 1, steer: Math.sin(dbg.snapshot().tick * step * Math.PI) });
    dbg.advance(step);
  });
  const clock = new FrameClock();
  const cam = new CarCamera(session.scene, car);
  const r = rng(7);
  const local = new Vector3();
  const depth: number[] = [];
  const camPos: Vector3[] = [];
  let minD = Infinity;
  let maxD = 0;
  const tpf: [number, number, number, number] = [0, 0, 0, 0];
  let tPrev = 0;
  try {
    for (let f = 1; ; f++) {
      const tNow = f / pattern.hz + (gauss(r) * pattern.jitterMs) / 1000;
      if (tNow > seconds) break;
      const raw = Math.max(1e-4, tNow - tPrev);
      tPrev = tNow;
      const dt = Math.min(clock.next(raw), 0.1);
      const n = sim.update(dt);
      for (const c of session.cars) c.applyRenderPose(sim.alpha);
      cam.update(dt);
      if (tNow >= fromSec) {
        tpf[Math.min(3, n)]++;
        Vector3.TransformCoordinatesToRef(car.renderPosition, cam.camera.getViewMatrix(true), local);
        depth.push(local.z);
        camPos.push(cam.camera.position.clone());
        const d = Vector3.Distance(car.renderPosition, cam.camera.position);
        minD = Math.min(minD, d);
        maxD = Math.max(maxD, d);
      }
      for (const c of session.cars) c.restorePhysicsPose();
    }
  } finally {
    cam.camera.dispose();
    dbg.setAutopilot(false);
    dbg.setInput(null);
    dbg.reset();
  }
  let dj = 0;
  let ca = 0;
  let caMax = 0;
  const k = pattern.hz * pattern.hz;
  for (let i = 2; i < depth.length; i++) {
    dj += (depth[i]! - 2 * depth[i - 1]! + depth[i - 2]!) ** 2;
    const a = camPos[i]!.subtract(camPos[i - 1]!.scale(2)).addInPlace(camPos[i - 2]!);
    ca += (a.length() * k) ** 2;
    caMax = Math.max(caMax, a.length() * k);
  }
  const m = Math.max(1, depth.length - 2);
  return {
    depthJitter: Math.sqrt(dj / m),
    cameraAccel: Math.sqrt(ca / m),
    maxCameraAccel: caMax,
    minDistance: minD,
    maxDistance: maxD,
    ticksPerFrame: tpf,
  };
}

export const SMOOTHNESS_PATTERNS: FramePattern[] = [
  { name: "60 Hz +-0.5 ms", hz: 60, jitterMs: 0.5 },
  { name: "120 Hz +-0.3 ms", hz: 120, jitterMs: 0.3 },
  { name: "144 Hz +-0.3 ms", hz: 144, jitterMs: 0.3 },
];

const check = (name: string, value: number, ok: boolean, expect: string, digits = 2): Check => ({
  name,
  ok: Number.isFinite(value) && ok,
  value: value.toFixed(digits),
  expect,
});

/** Camera smoothness per display rate (test-oval session). */
export function smoothnessScenarios(session: RaceSession): ScenarioResult[] {
  return SMOOTHNESS_PATTERNS.map((p) => {
    const name = `smoothness: chase camera at ${p.name}`;
    try {
      const m = measureSmoothness(session, p);
      const checks: Check[] = [
        check("car depth jitter (mm, 2nd diff rms)", m.depthJitter * 1000, m.depthJitter < 0.005, "< 5", 2),
        check("camera accel rms (m/s^2)", m.cameraAccel, m.cameraAccel < 30, "< 30", 1),
        check("min car distance (m)", m.minDistance, m.minDistance > 6.5, "> 6.5"),
        check("max car distance (m)", m.maxDistance, m.maxDistance < 9.5, "< 9.5"),
      ];
      return { name, ok: checks.every((c) => c.ok), checks };
    } catch (e) {
      return { name, ok: false, checks: [], error: String(e instanceof Error ? (e.stack ?? e.message) : e) };
    }
  });
}

/** Fast weaving at 120 Hz: the camera's orbit round the car must stay smooth (no kicks from the yaw lean). */
export function turnSmoothnessScenario(session: RaceSession): ScenarioResult {
  const name = "smoothness: chase camera in fast slalom (120 Hz)";
  try {
    const m = measureSmoothness(session, SMOOTHNESS_PATTERNS[1]!, 5, 0.5, "slalom");
    const checks: Check[] = [
      check("camera accel rms (m/s^2)", m.cameraAccel, m.cameraAccel < 25, "< 25", 1),
      check("max camera accel (m/s^2)", m.maxCameraAccel, m.maxCameraAccel < 55, "< 55", 1),
      check("car depth jitter (mm, 2nd diff rms)", m.depthJitter * 1000, m.depthJitter < 0.005, "< 5", 2),
    ];
    return { name, ok: checks.every((c) => c.ok), checks };
  } catch (e) {
    return { name, ok: false, checks: [], error: String(e instanceof Error ? (e.stack ?? e.message) : e) };
  }
}

/** Paused sim (no ticks, the car keeps its velocity): the camera settles behind the car instead of flying on. */
export function pausedCameraScenario(session: RaceSession): ScenarioResult {
  const dbg = session.debug;
  const step = TUNING.sim.fixedDt;
  const car = session.cars[0]!;
  dbg.reset();
  dbg.teleport(60, -140, 0, 50);
  dbg.setInput({ throttle: 1 });
  const cam = new CarCamera(session.scene, car);
  let drift: number;
  try {
    for (let f = 0; f < 120; f++) {
      dbg.advance(step);
      cam.update(step);
    }
    // paused: one second of frames without a tick (render fields keep the last tick, velocity included)
    for (let f = 0; f < 60; f++) cam.update(step);
    const before = cam.camera.position.clone();
    for (let f = 0; f < 60; f++) cam.update(step);
    drift = Vector3.Distance(before, cam.camera.position);
  } finally {
    cam.camera.dispose();
    dbg.setInput(null);
    dbg.reset();
  }
  const checks = [check("camera movement in the 2nd paused second (m)", drift, drift < 0.2, "< 0.2", 3)];
  return { name: "smoothness: camera holds still while paused", ok: checks.every((c) => c.ok), checks };
}

/** The car mask patch still finds its anchors in Babylon's motion blur shader (GLSL and WGSL). */
export function motionBlurPatchScenario(): ScenarioResult {
  const glsl = patchMotionBlurShader(motionBlurPixelShader.shader);
  const wgsl = patchMotionBlurShader(motionBlurPixelShaderWGSL.shader);
  const checks: Check[] = [
    { name: "GLSL patch applies", ok: !!glsl?.includes("carMaskSampler"), value: String(!!glsl), expect: "true" },
    { name: "WGSL patch applies", ok: !!wgsl?.includes("carMaskSampler"), value: String(!!wgsl), expect: "true" },
  ];
  return { name: "smoothness: motion blur keeps cars sharp (shader patch)", ok: checks.every((c) => c.ok), checks };
}

/** FrameClock on its own: jittered streams come out at the display period, time is conserved, hitches pass. */
export function frameClockScenario(): ScenarioResult {
  const checks: Check[] = [];
  for (const hz of [60, 120, 144]) {
    const clock = new FrameClock();
    const r = rng(hz);
    const period = 1 / hz;
    let tPrev = 0;
    let rawSum = 0;
    let outSum = 0;
    const outs: number[] = [];
    let hitchOut = 0;
    for (let f = 1; f <= 1200; f++) {
      let tNow = f * period + (gauss(r) * 0.5) / 1000;
      if (f >= 600) tNow += 0.05; // one 50 ms hitch at frame 600
      const raw = tNow - tPrev;
      tPrev = tNow;
      const out = clock.next(raw);
      rawSum += raw;
      outSum += out;
      if (f === 600) hitchOut = out;
      else if (f > 60) outs.push(out);
    }
    const mean = outs.reduce((s, x) => s + x, 0) / outs.length;
    const sd = Math.sqrt(outs.reduce((s, x) => s + (x - mean) ** 2, 0) / outs.length);
    checks.push(check(`${hz} Hz: output dt sd (ms)`, sd * 1000, sd < 0.05e-3, "< 0.05", 3));
    checks.push(
      check(
        `${hz} Hz: |time sum - raw sum| (periods)`,
        Math.abs(outSum - rawSum) / period,
        Math.abs(outSum - rawSum) <= 2 * period,
        "<= 2",
      ),
    );
    checks.push(check(`${hz} Hz: 50 ms hitch passes (ms)`, hitchOut * 1000, hitchOut > 0.045, "> 45", 1));
  }
  // GPU-bound on a 100 Hz display: frames are presented after 1, 2 or 3 refresh intervals. The output must keep
  // the true whole-interval lengths (a median-based period would map 10/20 ms frames onto ~25 ms multiples).
  {
    const clock = new FrameClock();
    const r = rng(100);
    const period = 0.01;
    let t = 0;
    let tPrev = 0;
    let err = 0;
    let shortest = Infinity;
    let count = 0;
    for (let f = 1; f <= 1200; f++) {
      const k = 1 + Math.floor(r() * 3);
      t += k * period;
      const tNow = t + (gauss(r) * 0.3) / 1000;
      const out = clock.next(tNow - tPrev);
      tPrev = tNow;
      if (f > 120) {
        err += (out - k * period) ** 2;
        shortest = Math.min(shortest, out);
        count++;
      }
    }
    const rms = Math.sqrt(err / count);
    checks.push(check("100 Hz with 1-3x frame drops: dt error rms (ms)", rms * 1000, rms < 0.3e-3, "< 0.3", 3));
    checks.push(
      check("100 Hz with 1-3x frame drops: shortest dt (ms)", shortest * 1000, shortest > 0.5 * period, "> 5", 2),
    );
  }
  // Locked to every n-th refresh (frame pacer, frame cap, or just slow) with some frames one refresh late, fed the frame
  // timestamps: the clock sees no single-refresh frame, so its own estimate is the lock's interval and would cut every
  // late frame to a normal one (n >= 3). With the display's period passed in, each frame keeps its whole refreshes.
  // The last case passes a period that is 1% short (the pacer's estimate is a median of rounded timestamps): the error is
  // repaid every frame, it must not pile up into a catch-up step.
  for (const [hz, n, lateShare, bias] of [
    [120, 3, 0.1, 1],
    [120, 4, 0.3, 1],
    [144, 4, 0.1, 1],
    [60, 3, 0.3, 1],
    [120, 4, 0.5, 0.99],
  ] as const) {
    const clock = new FrameClock();
    const r = rng(hz * 10 + n);
    const period = 1 / hz;
    let t = 0;
    let tPrev = 0;
    let rawSum = 0;
    let outSum = 0;
    let worst = 0;
    let worstLate = 0;
    let behind = 0;
    for (let f = 1; f <= 1500; f++) {
      const late = r() < lateShare;
      const k = n + (late ? 1 : 0);
      t += k * period;
      const tNow = t + (gauss(r) * 0.4) / 1000; // timestamp noise under load
      const raw = tNow - tPrev;
      tPrev = tNow;
      const out = clock.next(raw, period * bias);
      rawSum += raw;
      outSum += out;
      if (f > 120) {
        worst = Math.max(worst, Math.abs(out - k * period));
        if (late) worstLate = Math.max(worstLate, k * period - out);
        behind = Math.max(behind, Math.abs(rawSum - outSum));
      }
    }
    const tag = `${hz} Hz locked 1/${n}, ${lateShare * 100}% late${bias === 1 ? "" : ", period 1% short"}`;
    checks.push(
      check(`${tag}: dt off the shown interval, worst (refreshes)`, worst / period, worst < 0.25 * period, "< 0.25", 3),
    );
    checks.push(
      check(
        `${tag}: a late frame cut short by (refreshes)`,
        worstLate / period,
        worstLate < 0.25 * period,
        "< 0.25",
        3,
      ),
    );
    checks.push(
      check(`${tag}: sim behind the screen, worst (refreshes)`, behind / period, behind <= period, "<= 1", 2),
    );
  }
  return { name: "smoothness: FrameClock", ok: checks.every((c) => c.ok), checks };
}
