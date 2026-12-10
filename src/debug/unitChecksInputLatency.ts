// Unit suites: input-latency maths (src/net/inputLatency.ts, v20 WP0): the netstats estimate and the step detector the
// netsim `inputLatency` probe uses.
import { StepDetector, estimatedInputDelayMs, wrapAngle } from "../net/inputLatency";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

/** Feeds a straight-line heading (rate `base` rad/s) that turns at `rate` rad/s from `onsetMs` after the mark (t = 1000). */
function run(det: StepDetector, onsetMs: number, rate: number, dir: number, base = 0, wobble = 0): void {
  for (let t = 0; t <= 1000; t += 16) det.sample(t, 0.3 + (base * t) / 1000);
  det.mark(1000, dir);
  for (let t = 1000; t <= 2000; t += 16) {
    const turn = Math.max(0, t - 1000 - onsetMs) * (rate / 1000) * dir;
    const w = t - 1000 < 120 ? wobble * Math.sin((t - 1000) / 20) : 0; // an early blip, then quiet
    det.sample(t, 0.3 + (base * t) / 1000 + turn + dir * w);
  }
}

function checks(r: UnitRecorder): void {
  r.near("input delay estimate: lead 3 + interp 6 ticks = 150 ms", estimatedInputDelayMs(3, 6), 150, 1e-9);
  r.near("input delay estimate: lead 7 + interp 8.4 ticks", estimatedInputDelayMs(7, 8.4), 256.6666666667, 1e-6);
  r.near("wrapAngle wraps over the seam", wrapAngle(Math.PI - 0.1 - (-Math.PI + 0.1)), -0.2, 1e-9);

  const a = new StepDetector();
  run(a, 200, 1, 1);
  r.ok(
    "step detector: a response starting at 200 ms is timed at ~200 ms",
    Math.abs(a.latencyMs - 200) < 20,
    a.latencyMs.toFixed(1),
  );
  const b = new StepDetector();
  run(b, 120, 0.8, -1);
  r.ok(
    "step detector: a left step (dir -1) is timed at ~120 ms",
    Math.abs(b.latencyMs - 120) < 20,
    b.latencyMs.toFixed(1),
  );
  const c = new StepDetector();
  run(c, 250, 1, 1, 0.2);
  r.ok(
    "step detector: a steady drift is subtracted (250 ms)",
    Math.abs(c.latencyMs - 250) < 20,
    c.latencyMs.toFixed(1),
  );
  const d = new StepDetector();
  run(d, 300, 1, 1, 0, 0.05);
  r.ok(
    "step detector: an early wobble above lo that falls back is not the response (300 ms)",
    Math.abs(d.latencyMs - 300) < 25,
    d.latencyMs.toFixed(1),
  );
  const e = new StepDetector();
  run(e, 2000, 1, 1);
  r.ok("step detector: no response is NaN", Number.isNaN(e.latencyMs), String(e.latencyMs));
  const f = new StepDetector();
  run(f, 150, -1, 1);
  r.ok("step detector: a turn the wrong way is not a response", Number.isNaN(f.latencyMs), String(f.latencyMs));
  const g = new StepDetector();
  g.sample(0, Math.PI - 0.01);
  for (let t = 16; t <= 480; t += 16) g.sample(t, wrapAngle(Math.PI - 0.01 + (t / 1000) * 0.05));
  g.mark(500, 1);
  for (let t = 500; t <= 1500; t += 16)
    g.sample(t, wrapAngle(Math.PI - 0.01 + (t / 1000) * 0.05 + Math.max(0, t - 700) * 0.001));
  r.ok("step detector: unwraps across the +-PI seam", Math.abs(g.latencyMs - 200) < 25, g.latencyMs.toFixed(1));
}

export function inputLatencySuites(): UnitSuite[] {
  return [{ name: "unit: input latency maths (netstats estimate, step detector)", run: checks }];
}
