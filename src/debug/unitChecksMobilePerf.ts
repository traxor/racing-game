// Unit suites: mobile performance defaults (first-run settings, DPR cap, frame limiter). Pure logic.
import { FRAME_CAP_TOLERANCE, FrameLimiter, dprCappedLevel, firstRunDefaults } from "../app/mobilePerf";
import { TUNING } from "../config/tuning";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function firstRunChecks(r: UnitRecorder): void {
  r.eq("phone: low preset, 30 fps", firstRunDefaults("phone"), { graphicsPreset: "low", frameCap: 30 });
  r.eq("tablet: medium preset, uncapped", firstRunDefaults("tablet"), { graphicsPreset: "medium" });
  r.eq("desktop: unchanged", firstRunDefaults("desktop"), {});
}

function dprChecks(r: UnitRecorder): void {
  // adaptToDeviceRatio starts the engine at 1 / dpr
  r.near("phone dpr 3 -> capped at 1.5", dprCappedLevel(3, 1.5, 1 / 3), 1 / 1.5);
  r.near("tablet dpr 2 -> capped at 2 (already there)", dprCappedLevel(2, 2, 1 / 2), 1 / 2);
  r.near("phone dpr 1.25 under the cap: unchanged", dprCappedLevel(1.25, 1.5, 1 / 1.25), 1 / 1.25);
  r.near("tablet dpr 3 -> 2", dprCappedLevel(3, 2, 1 / 3), 0.5);
  r.near("bad dpr: unchanged", dprCappedLevel(0, 1.5, 0.7), 0.7);
  r.near("bad cap: unchanged", dprCappedLevel(3, 0, 0.7), 0.7);
  r.eq("tuning caps", TUNING.graphics.touchDprCap, { phone: 1.5, tablet: 2 });
}

/** Feeds `seconds` of frames at `hz` (with +-`jitter` s of noise); returns the rendered count and the summed elapsed. */
function run(
  cap: number,
  hz: number,
  seconds: number,
  jitter = 0,
): { rendered: number; elapsed: number; minGap: number } {
  const l = new FrameLimiter();
  const dt = 1 / hz;
  const n = Math.round(seconds * hz);
  let rendered = 0;
  let elapsed = 0;
  let minGap = Infinity;
  for (let i = 0; i < n; i++) {
    const noise = jitter * (i % 2 === 0 ? 1 : -1);
    if (l.shouldRender(dt + noise, cap)) {
      rendered++;
      elapsed += l.elapsed;
      minGap = Math.min(minGap, l.elapsed);
    }
  }
  return { rendered, elapsed, minGap };
}

function limiterChecks(r: UnitRecorder): void {
  const a = run(30, 60, 10);
  r.eq("60 Hz display, cap 30: 300 frames in 10 s", a.rendered, 300);
  const b = run(60, 60, 10, 0.002);
  r.eq("60 Hz display, cap 60 (2 ms jitter): every frame", b.rendered, 600);
  const c = run(30, 120, 10);
  r.range("120 Hz display, cap 30: about 30 fps", c.rendered / 10, 29, 31);
  const d = run(60, 120, 10);
  r.eq("120 Hz display, cap 60: 600 frames in 10 s", d.rendered, 600);
  const e = run(60, 144, 10);
  r.ok("144 Hz display, cap 60: never above 75 fps", e.rendered / 10 <= 75, String(e.rendered / 10), "<= 75");
  r.ok("144 Hz display, cap 60: not below 45 fps", e.rendered / 10 >= 45, String(e.rendered / 10), ">= 45");
  const u = run(0, 60, 5);
  r.eq("cap 0: uncapped", u.rendered, 300);
  // never two frames closer than 1000 / cap minus the tolerance
  r.ok(
    "30 fps cap: rendered frames at least 28.3 ms apart",
    a.minGap >= (1 / 30) * (1 - FRAME_CAP_TOLERANCE) - 1e-9,
    String(a.minGap),
    ">= 0.0283",
  );
  // the sim must see real time: the elapsed times of rendered frames sum to the raw time fed in
  r.near("elapsed sums to real time (cap 30 on 60 Hz, 10 s)", a.elapsed, 10, 1e-6);
  r.near("elapsed sums to real time (cap 60 on 144 Hz, 10 s)", e.elapsed, 10, 0.05);
  // a long hitch renders at once with its full length
  const l = new FrameLimiter();
  r.ok("hitch renders", l.shouldRender(0.2, 30));
  r.near("hitch elapsed is the full hitch", l.elapsed, 0.2);
  // the cap can change live
  const m = new FrameLimiter();
  let n30 = 0;
  for (let i = 0; i < 60; i++) if (m.shouldRender(1 / 60, 30)) n30++;
  let n0 = 0;
  for (let i = 0; i < 60; i++) if (m.shouldRender(1 / 60, 0)) n0++;
  r.eq("live change: 30 then uncapped", [n30, n0], [30, 60]);
}

export function mobilePerfSuites(): UnitSuite[] {
  return [
    { name: "unit: mobile first-run defaults", run: firstRunChecks },
    { name: "unit: mobile DPR cap", run: dprChecks },
    { name: "unit: frame limiter", run: limiterChecks },
  ];
}
