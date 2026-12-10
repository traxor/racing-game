// Unit checks for the dynamic resolution governor (app/dynamicResolution.ts) and the FrameClock median.
import { DynamicResolution, effectiveRenderScale } from "../app/dynamicResolution";
import { FrameClock } from "../app/FrameClock";
import { RCAS_PATCH_COUNT, patchRcasSource } from "../effects/rcasPatch";
import { installCanonicalDefines, isStaleLightDefine } from "../effects/canonicalDefines";
import { setExposureQuiet } from "../effects/PostProcessing";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import { ImageProcessingConfiguration } from "@babylonjs/core/Materials/imageProcessingConfiguration";
import { fsr1SharpenPixelShader } from "@babylonjs/core/Shaders/fsr1Sharpen.fragment";
import { fsr1SharpenPixelShaderWGSL } from "@babylonjs/core/ShadersWGSL/fsr1Sharpen.fragment";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const B = 1 / 60;

function feed(g: DynamicResolution, frameS: number, seconds: number, budget = B): void {
  const n = Math.round(seconds / frameS);
  for (let i = 0; i < n; i++) g.update(frameS, budget);
}

function governorChecks(r: UnitRecorder): void {
  // sustained load: steps down every >= 0.5 s once the window refills, never below minScale
  const g = new DynamicResolution();
  feed(g, B, 1.9);
  r.eq("warm-up: nothing in the first 2 s", g.scale, 1);
  feed(g, B * 1.5, 2.2);
  r.ok("sustained load steps down", g.scale < 1, String(g.scale), "< 1");
  feed(g, B * 1.5, 30);
  r.near("clamped at minScale", g.scale, 0.7, 1e-9);
  r.near("effective scale never below the floor", effectiveRenderScale(0.6, g.scale, 0.5), 0.5, 1e-9);
  r.near("effective scale = renderScale x factor", effectiveRenderScale(1, 0.85, 0.5), 0.85, 1e-9);

  // step spacing: at most one step per 0.5 s of governor time
  const h = new DynamicResolution();
  feed(h, B, 2);
  const t0 = h.time;
  let steps = 0;
  let prev = h.scale;
  for (let i = 0; i < 300; i++) {
    h.update(B * 1.5, B);
    if (h.scale !== prev) steps++;
    prev = h.scale;
  }
  const maxSteps = Math.ceil((h.time - t0) / 0.5);
  r.ok("steps are rate limited (<= 1 per 0.5 s)", steps <= maxSteps, String(steps), `<= ${maxSteps}`);

  // a single spike (or a few) does not move the median
  const s = new DynamicResolution();
  feed(s, B, 3);
  for (let i = 0; i < 200; i++) s.update(i % 20 === 0 ? 0.05 : B, B);
  r.eq("isolated spikes: no step", s.scale, 1);

  // step up after 3 s of headroom, not before
  const u = new DynamicResolution();
  feed(u, B, 2);
  feed(u, B * 1.5, 1.5);
  const low = u.scale;
  r.ok("down first", low < 1);
  feed(u, B * 0.7, 2.5);
  r.eq("2.5 s of headroom: still down", u.scale, low);
  feed(u, B * 0.7, 1.5);
  r.ok("3+ s of headroom: stepped up", u.scale > low, String(u.scale), `> ${low}`);

  // hysteresis: right after a step down, headroom cannot raise it inside the 3 s block
  const v = new DynamicResolution({ upAfterS: 0.1 });
  feed(v, B, 2);
  feed(v, B * 1.5, 1.2);
  const afterDown = v.scale;
  feed(v, B * 0.7, 1.0);
  r.ok(
    "block after a step down: headroom does not step up inside 3 s",
    v.scale <= afterDown,
    String(v.scale),
    `<= ${afterDown}`,
  );

  // vsync-probe mode (upRatio 1.05): holding the interval steps up
  const p = new DynamicResolution({ upRatio: 1.05 });
  feed(p, B, 2);
  feed(p, B * 1.5, 1.5);
  const pl = p.scale;
  feed(p, B, 3.6);
  r.ok("probe: frames at the vsync interval step up", p.scale > pl, String(p.scale), `> ${pl}`);

  // paused / hidden frames are ignored
  const q = new DynamicResolution();
  for (let i = 0; i < 1000; i++) q.update(B * 3, B, false);
  r.eq("inactive frames ignored", q.scale, 1);
  r.eq("inactive frames add no time", q.time, 0);
}

function frameClockChecks(r: UnitRecorder): void {
  // the sorted-ring median must equal the old copy-and-sort one
  const clock = new FrameClock();
  const ref: number[] = [];
  let seed = 12345;
  const rnd = (): number => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  let period = 0;
  let ok = true;
  for (let i = 0; i < 600; i++) {
    const k = rnd() < 0.2 ? 2 : 1;
    const raw = 0.01 * k + (rnd() - 0.5) * 0.001;
    clock.next(raw);
    ref.push(raw);
    if (ref.length > 60) ref.shift();
    if (ref.length >= 5) {
      const sorted = [...ref].sort((a, b) => a - b);
      const low = sorted[Math.floor(sorted.length * 0.1)]!;
      let n = 0;
      while (n < sorted.length && sorted[n]! < low * 1.5) n++;
      const median = sorted[n >> 1]!;
      period = period === 0 || Math.abs(median - period) > 0.2 * period ? median : period + (median - period) * 0.01;
      if (Math.abs(clock.refreshPeriod - period) > 1e-12) ok = false;
    }
  }
  r.ok("FrameClock: sorted-ring median matches copy-and-sort", ok);
}

function rcasPatchChecks(r: UnitRecorder): void {
  // Babylon's own sources: every denominator is found (a Babylon update that changes the shader shows up here)
  for (const [sh, wgsl] of [
    [fsr1SharpenPixelShader, false],
    [fsr1SharpenPixelShaderWGSL, true],
  ] as const) {
    const lang = wgsl ? "WGSL" : "GLSL";
    const p = patchRcasSource(sh.shader, wgsl);
    r.eq(`${lang}: all RCAS denominators patched`, p.replaced, RCAS_PATCH_COUNT);
    r.ok(`${lang}: no unguarded 1/(4*mx4) left`, !/1\.0\/\((f32\(4\.0\)|4\.0)\*mx4/.test(p.source));
    r.ok(`${lang}: no unguarded 1/(4*mn4-4) left`, !/1\.0\/\((f32\(4\.0\)|4\.0)\*mn4/.test(p.source));
    r.eq(`${lang}: patching twice changes nothing`, patchRcasSource(p.source, wgsl).replaced, 0);
  }
  // the maths the patch protects: a black channel (mx4 = 0) and a channel at exactly 1 (mn4 = 1)
  const hitMin = (mn4: number, e: number, mx4: number): number => Math.min(mn4, e) * (1 / Math.max(4 * mx4, 1e-4));
  const hitMax = (mn4: number, e: number, mx4: number): number =>
    (1 - Math.max(mx4, e)) * (1 / Math.min(4 * mn4 - 4, -1e-4));
  r.ok("black neighbourhood: hitMin finite", Number.isFinite(hitMin(0, 0, 0)));
  r.ok("neighbourhood at 1.0: hitMax finite", Number.isFinite(hitMax(1, 1, 1)));
  r.ok("HDR neighbourhood: hitMax >= 0 (no sharpening)", hitMax(2, 3, 4) >= 0);
}

/** A MaterialDefines whose light defines went through `steps` (each a set of props written, then rebuild()). */
function definesAfter(steps: Record<string, boolean | number>[]): string {
  const d = new MaterialDefines() as unknown as Record<string, boolean | number> & {
    rebuild(): void;
    toString(): string;
  };
  for (const step of steps) {
    for (const [k, v] of Object.entries(step)) d[k] = v;
    d.rebuild();
  }
  return d.toString();
}

function canonicalDefinesChecks(r: UnitRecorder): void {
  installCanonicalDefines();
  r.ok("stale: falloff of an unused slot", isStaleLightDefine("LIGHT_FALLOFF_STANDARD3", 3));
  r.ok("not stale: falloff of a used slot", !isStaleLightDefine("LIGHT_FALLOFF_STANDARD2", 3));
  r.ok(
    "not stale: other defines, or no LIGHTCOUNT",
    !isStaleLightDefine("LIGHT3", 3) && !isStaleLightDefine("LIGHT_FALLOFF_GLTF5", undefined),
  );
  const off = { LIGHT0: true, DIRLIGHT0: true, LIGHTCOUNT: 1 };
  const on = {
    LIGHT0: true,
    DIRLIGHT0: true,
    LIGHT1: true,
    SPOTLIGHT1: true,
    LIGHT_FALLOFF_STANDARD1: true,
    LIGHTCOUNT: 2,
  };
  const offAgain = { LIGHT1: false, SPOTLIGHT1: false, LIGHTCOUNT: 1 }; // Babylon leaves LIGHT_FALLOFF_STANDARD1 set
  // NightLights tunnel mode: a draw first seen with the headlights off, then on, then off; another first seen on
  const offOnOff = [off, on, offAgain];
  const onOff = [on, offAgain];
  r.eq("lights on: same string whichever state came first", definesAfter([off, on]), definesAfter([on]));
  r.eq("lights off after on: same string as never on", definesAfter(offOnOff), definesAfter([off]));
  r.eq("lights off: same string for both histories", definesAfter(onOff), definesAfter(offOnOff));
  r.ok("used falloff define is kept", definesAfter([on]).includes("#define LIGHT_FALLOFF_STANDARD1\n"));
}

function quietExposureChecks(r: UnitRecorder): void {
  const c = new ImageProcessingConfiguration();
  let notes = 0;
  c.onUpdateParameters.add(() => notes++);
  c.exposure = 1.2;
  notes = 0;
  setExposureQuiet(c, 1.5);
  r.eq("eye exposure: value written", c.exposure, 1.5);
  r.eq("eye exposure: materials not marked dirty", notes, 0);
  setExposureQuiet(c, 1);
  r.ok("eye exposure: reaching 1 notifies (EXPOSURE define flips)", notes === 1 && c.exposure === 1);
  setExposureQuiet(c, 1.3);
  r.ok("eye exposure: leaving 1 notifies", notes === 2 && c.exposure === 1.3);
}

export function dynResSuites(): UnitSuite[] {
  return [
    { name: "unit: dynamic resolution governor", run: governorChecks },
    { name: "unit: FrameClock sorted median", run: frameClockChecks },
    { name: "unit: FSR sharpen NaN patch", run: rcasPatchChecks },
    { name: "unit: canonical material defines (tunnel light toggles)", run: canonicalDefinesChecks },
    { name: "unit: quiet eye-adaptation exposure", run: quietExposureChecks },
  ];
}
