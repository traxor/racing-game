// Unit checks for the GPU quirks (app/gpuQuirks.ts), the learned-workaround settings, the stepped fallback
// (app/gpuFallback.ts), the frame classifier (effects/frameSanity.ts) and the renderer choice with a learned flag.
import { DEFAULT_SETTINGS } from "../app/AppState";
import { GRAPHICS_PRESETS, applyOffFlags } from "../app/GraphicsConfig";
import { STEP1_OVERRIDES, STEP2_OVERRIDES, nextFallback } from "../app/gpuFallback";
import {
  GPU_QUIRK_RULES,
  MAX_WORKAROUNDS,
  gpuKey,
  parseBrowser,
  resolveQuirks,
  ruleMatches,
  withWorkaround,
} from "../app/gpuQuirks";
import type { GpuProfile, GpuQuirkRule } from "../app/gpuQuirks";
import { parseSettings, resolveGraphics, sanitizeWorkarounds, setGpuProfile } from "../app/Settings";
import { classifyFrame } from "../effects/frameSanity";
import { chooseRenderer } from "../input/deviceProfile";
import { withOverride } from "../ui/menu/menuLogic";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const profile = (o: Partial<GpuProfile> = {}): GpuProfile => ({
  api: "webgpu",
  vendor: "qualcomm",
  architecture: "adreno-8xx",
  device: "",
  description: "",
  features: ["shader-f16"],
  limits: { maxUniformBuffersPerShaderStage: 12, maxInterStageShaderVariables: 16 },
  browser: "Chrome/143",
  ...o,
});

function frame(w: number, h: number, px: (x: number, y: number) => [number, number, number]): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b] = px(x, y);
      d.set([r, g, b, 255], (y * w + x) * 4);
    }
  return d;
}

function frameChecks(r: UnitRecorder): void {
  const W = 32;
  const H = 18;
  r.ok(
    "uniform white is broken",
    classifyFrame(
      frame(W, H, () => [255, 255, 255]),
      W,
      H,
    ).broken,
  );
  r.ok(
    "uniform yellowish is broken",
    classifyFrame(
      frame(W, H, () => [255, 240, 180]),
      W,
      H,
    ).broken,
  );
  // a day frame: sky gradient over dark scenery with a bright road strip
  const day = frame(W, H, (x, y) =>
    y < 7 ? [120 + y * 10, 170 + y * 6, 230] : y < 11 ? [60 + x * 3, 90, 50] : [90, 90, 95],
  );
  const d = classifyFrame(day, W, H);
  r.ok("a day frame is fine", !d.broken, `mean ${d.mean.toFixed(2)} sd ${d.stddev.toFixed(2)}`);
  // a bright overcast frame with texture is still fine
  const snow = frame(W, H, (x, y) => [
    200 + ((x * 7 + y * 13) % 50),
    205 + ((x * 5 + y * 3) % 45),
    220 + ((x + y) % 30),
  ]);
  r.ok("a bright textured snow frame is fine", !classifyFrame(snow, W, H).broken);
  const night = frame(W, H, (x, y) => [8 + (x % 5), 10 + (y % 4), 22 + ((x + y) % 6)]);
  r.ok("a dark night frame is fine", !classifyFrame(night, W, H).broken);
  r.ok(
    "a black frame is fine",
    !classifyFrame(
      frame(W, H, () => [0, 0, 0]),
      W,
      H,
    ).broken,
  );
  r.ok(
    "an uneven mid-grey frame is fine",
    !classifyFrame(
      frame(W, H, (x) => [100 + x, 100 + x, 100 + x]),
      W,
      H,
    ).broken,
  );
  // a wash with the HUD and black parts on top (the real symptom keeps whatever stays black): still broken
  const hud = (c: [number, number, number]) =>
    frame(W, H, (x, y) => (x < 2 || x > 29 || (y < 3 && x < 8) || (y > 14 && x > 24) ? [0, 0, 0] : c));
  const hw = classifyFrame(hud([255, 255, 255]), W, H);
  r.ok("white wash with a dark HUD / walls is broken", hw.broken, `share ${hw.washShare.toFixed(2)}`);
  r.ok("yellowish wash with a dark HUD / walls is broken", classifyFrame(hud([255, 250, 200]), W, H).broken);
  // half white half dark (sunlit snow against a dark forest) is not a wash
  r.ok(
    "half bright half dark is fine",
    !classifyFrame(
      frame(W, H, (x) => (x < 16 ? [255, 255, 255] : [20, 30, 25])),
      W,
      H,
    ).broken,
  );
  // a bright snow scene: most pixels bright but spread over a wide range (shade, sun, drifts)
  const bright = frame(W, H, (x, y) =>
    y > 2 ? [150 + ((x * 3 + y * 5) % 100), 160 + ((x * 7 + y) % 90), 175 + ((x + y * 3) % 80)] : [30, 40, 35],
  );
  r.ok("a bright varied snow scene is fine", !classifyFrame(bright, W, H).broken);
  r.ok("a short buffer is not broken", !classifyFrame(new Uint8ClampedArray(8), W, H).broken);
  const white = classifyFrame(
    frame(W, H, () => [255, 255, 255]),
    W,
    H,
  );
  r.near("white mean", white.mean, 1, 1e-6);
  r.near("white stddev", white.stddev, 0, 1e-6);
}

function quirkChecks(r: UnitRecorder): void {
  r.eq(
    "browser: Chrome Android",
    parseBrowser(
      "Mozilla/5.0 (Linux; Android 16; SM-S948U) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36",
    ),
    "Chrome/143",
  );
  r.eq(
    "browser: Safari",
    parseBrowser(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
    ),
    "Safari/26",
  );
  r.eq("browser: Edge", parseBrowser("Mozilla/5.0 Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0"), "Edge/140");
  r.eq("browser: unknown", parseBrowser(""), "unknown/0");
  r.eq(
    "gpu key",
    gpuKey(profile({ vendor: "Qualcomm", architecture: "Adreno-8xx" })),
    "webgpu|qualcomm|adreno-8xx|143",
  );
  r.ok("key changes with the browser major", gpuKey(profile()) !== gpuKey(profile({ browser: "Chrome/144" })));

  // match: info, limits (unknown never matches), features
  const info: GpuQuirkRule["match"] = { api: "webgpu", vendor: /qualcomm/, architecture: /adreno-8/ };
  r.ok("info rule matches", ruleMatches(profile(), info));
  r.ok("info rule: other architecture", !ruleMatches(profile({ architecture: "adreno-7xx" }), info));
  r.ok("info rule: other api", !ruleMatches(profile({ api: "webgl2" }), info));
  const lim = { limitBelow: { maxUniformBuffersPerShaderStage: 12 } };
  r.ok("limit rule: at the limit does not match", !ruleMatches(profile(), lim));
  r.ok("limit rule: below matches", ruleMatches(profile({ limits: { maxUniformBuffersPerShaderStage: 8 } }), lim));
  r.ok("limit rule: unknown limit never matches", !ruleMatches(profile({ limits: {} }), lim));
  r.ok("missing feature matches", ruleMatches(profile({ features: [] }), { missingFeature: "shader-f16" }));
  r.ok("present feature does not match", !ruleMatches(profile(), { missingFeature: "shader-f16" }));

  // shipped rules
  r.eq("healthy GPU: no static quirks", Object.keys(resolveQuirks(profile(), GPU_QUIRK_RULES, []).overrides).length, 0);
  const few = resolveQuirks(
    profile({ limits: { maxUniformBuffersPerShaderStage: 10, maxInterStageShaderVariables: 15 } }),
    GPU_QUIRK_RULES,
    [],
  );
  r.eq("few uniform buffers: nightCarLights 0", few.overrides.nightCarLights, 0);
  r.eq("few varyings: ssao off", few.overrides.ssao, false);
  r.eq("few varyings: motionBlur off", few.overrides.motionBlur, false);
  r.ok("a reason per key", typeof few.reasons.ssao === "string" && typeof few.reasons.nightCarLights === "string");
  r.eq(
    "no static quirks on WebGL",
    Object.keys(
      resolveQuirks(profile({ api: "webgl2", limits: { maxUniformBuffersPerShaderStage: 4 } }), GPU_QUIRK_RULES, [])
        .overrides,
    ).length,
    0,
  );
  r.eq(
    "no profile = no quirks",
    Object.keys(resolveQuirks(null, GPU_QUIRK_RULES, [{ key: "x", overrides: { post: false }, reason: "" }]).overrides)
      .length,
    0,
  );

  // learned: only for the matching key
  const key = gpuKey(profile());
  const learned = withWorkaround([], key, { renderScale: 1 }, "fsr");
  const hit = resolveQuirks(profile(), [], learned);
  r.eq("learned applies to its key", hit.overrides.renderScale, 1);
  r.eq("learned reason", hit.reasons.renderScale, "fsr");
  r.eq(
    "learned does not apply after a browser update",
    Object.keys(resolveQuirks(profile({ browser: "Chrome/144" }), [], learned).overrides).length,
    0,
  );
  r.ok("no webgl flag yet", !hit.webgl);
  const wgl = withWorkaround(learned, key, { post: false }, "post", true);
  r.eq("merge keeps one entry", wgl.length, 1);
  r.ok("merge keeps earlier overrides", wgl[0]!.overrides.renderScale === 1 && wgl[0]!.overrides.post === false);
  r.ok("webgl flag", resolveQuirks(profile(), [], wgl).webgl);
  r.ok("webgl flag only for the key", !resolveQuirks(profile({ vendor: "arm" }), [], wgl).webgl);
  let many = [] as ReturnType<typeof withWorkaround>;
  for (let i = 0; i < 12; i++) many = withWorkaround(many, `k${i}`, { post: false }, "");
  r.eq("list is capped", many.length, MAX_WORKAROUNDS);
  r.eq("oldest dropped", many[0]!.key, "k4");
}

function settingsChecks(r: UnitRecorder): void {
  const good = { key: "webgpu|a|b|1", overrides: { renderScale: 1, post: false }, reason: "x" };
  const out = sanitizeWorkarounds([
    good,
    { key: "", overrides: { post: false }, reason: "" },
    { key: "k2", overrides: { renderScale: "big", bogus: 1, preset: "low", shadows: "nope", ssao: false }, reason: 5 },
    { key: "k3", overrides: {}, reason: "" },
    { key: "k4", overrides: {}, webgl: true, reason: "w" },
    { key: good.key, overrides: { post: false }, reason: "dup" },
    null,
    "x",
  ]);
  r.eq(
    "keeps good, partial and webgl entries",
    out.map((w) => w.key),
    [good.key, "k2", "k4"],
  );
  r.eq("good overrides intact", out[0]!.overrides, { renderScale: 1, post: false });
  r.eq("invalid override keys and values dropped", out[1]!.overrides, { ssao: false });
  r.eq("non-string reason becomes empty", out[1]!.reason, "");
  r.eq("webgl flag kept", out[2]!.webgl, true);
  r.eq("not an array", sanitizeWorkarounds({}).length, 0);
  r.eq(
    "cap",
    sanitizeWorkarounds(
      Array.from({ length: 20 }, (_, i) => ({ key: `k${i}`, overrides: { post: false }, reason: "" })),
    ).length,
    MAX_WORKAROUNDS,
  );

  // an old save without the field still loads (same version), and the field round-trips
  const old = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Record<string, unknown>;
  delete old.gpuWorkarounds;
  old.lastLaps = 5;
  const parsed = parseSettings(JSON.stringify(old));
  r.eq("old save keeps its values", parsed.lastLaps, 5);
  r.eq("old save: no workarounds", parsed.gpuWorkarounds.length, 0);
  const withW = parseSettings(JSON.stringify({ ...DEFAULT_SETTINGS, gpuWorkarounds: [good] }));
  r.eq("workarounds round-trip", withW.gpuWorkarounds.length, 1);
  r.eq(
    "bad workarounds field does not discard the settings",
    parseSettings(JSON.stringify({ ...DEFAULT_SETTINGS, lastLaps: 7, gpuWorkarounds: "x" })).lastLaps,
    7,
  );

  // precedence: preset < quirk < user override < ?off=
  const key = gpuKey(profile());
  const settings = (over: Record<string, unknown>) => ({
    ...DEFAULT_SETTINGS,
    graphicsPreset: "low" as const,
    graphicsOverrides: over,
    gpuWorkarounds: [
      { key, overrides: { renderScale: 1, dynamicResolution: false, post: false, bloom: false }, reason: "t" },
    ],
  });
  r.near("no profile: preset renderScale", resolveGraphics(settings({})).renderScale, GRAPHICS_PRESETS.low.renderScale);
  setGpuProfile(profile());
  try {
    const q = resolveGraphics(settings({}));
    r.eq("quirk beats the preset (renderScale)", q.renderScale, 1);
    r.eq("quirk applies post (not a user key)", q.post, false);
    r.eq("quirk beats the preset (dynamic resolution)", q.dynamicResolution, false);
    const u = resolveGraphics(settings({ renderScale: 0.7 }));
    r.near("user override beats the quirk", u.renderScale, 0.7);
    r.eq("other quirk keys stay", u.post, false);
    r.eq("?off= beats the user", resolveGraphics(settings({ bloom: true }), ["bloom"]).bloom, false);
    r.eq("user bloom beats the quirk without ?off=", resolveGraphics(settings({ bloom: true })).bloom, true);
    r.eq("applyOffFlags still the last layer", applyOffFlags({ ...GRAPHICS_PRESETS.high }, ["post"]).post, false);
  } finally {
    setGpuProfile(null);
  }
  // the settings view: setting a quirked option to its preset value is an explicit override
  r.eq(
    "override equal to the quirked value is dropped",
    withOverride("low", {}, "renderScale", 1, { renderScale: 1 }),
    {},
  );
  r.eq(
    "override equal to the preset but not the quirk is kept",
    withOverride("low", {}, "renderScale", 0.7, { renderScale: 1 }),
    { renderScale: 0.7 },
  );
}

function fallbackChecks(r: UnitRecorder): void {
  const fsr = { renderScale: 0.7, dynamicResolution: true, post: true };
  r.eq("fine frame: ok", nextFallback(0, false, fsr, "auto").kind, "ok");
  const s1 = nextFallback(0, true, fsr, "auto");
  r.ok("broken: step 1 turns FSR off", s1.kind === "apply" && s1.step === 1 && s1.overrides === STEP1_OVERRIDES);
  r.eq("step 1 overrides", STEP1_OVERRIDES, { renderScale: 1, dynamicResolution: false });
  const s2 = nextFallback(1, true, { ...fsr, renderScale: 1, dynamicResolution: false }, "auto");
  r.ok("still broken: step 2 turns post off", s2.kind === "apply" && s2.step === 2 && s2.overrides === STEP2_OVERRIDES);
  r.eq(
    "step 3 on auto: switch",
    nextFallback(2, true, { renderScale: 1, dynamicResolution: false, post: false }, "auto").kind,
    "switchWebgl",
  );
  r.eq(
    "step 3 on explicit WebGPU: offer",
    nextFallback(2, true, { renderScale: 1, dynamicResolution: false, post: false }, "webgpu").kind,
    "offerWebgl",
  );
  r.ok(
    "step 1 skipped when nothing would change",
    nextFallback(0, true, { renderScale: 1, dynamicResolution: false, post: true }, "auto").kind === "apply",
  );
  const skip = nextFallback(0, true, { renderScale: 1, dynamicResolution: false, post: true }, "auto");
  r.eq("... it goes straight to step 2", skip.kind === "apply" ? skip.step : -1, 2);
  r.eq(
    "nothing to turn off: switch",
    nextFallback(0, true, { renderScale: 1, dynamicResolution: false, post: false }, "auto").kind,
    "switchWebgl",
  );
  // a full pass ends: simulate "always broken"
  let steps = 0;
  const seen: string[] = [];
  for (let i = 0; i < 6; i++) {
    const a = nextFallback(
      steps,
      true,
      { renderScale: steps >= 1 ? 1 : 0.7, dynamicResolution: steps < 1, post: steps < 2 },
      "auto",
    );
    seen.push(a.kind === "apply" ? `step${a.step}` : a.kind);
    if (a.kind !== "apply") break;
    steps = a.step;
  }
  r.eq("always broken: 1, 2, webgl, then stop", seen, ["step1", "step2", "switchWebgl"]);
}

function rendererChecks(r: UnitRecorder): void {
  const base = { urlEngine: null, setting: "auto" as const, appleMobile: false };
  r.eq("auto: webgpu", chooseRenderer(base), "webgpu");
  r.eq("auto + learned: webgl", chooseRenderer({ ...base, learnedWebgl: true }), "webgl");
  r.eq(
    "explicit webgpu ignores the learned flag",
    chooseRenderer({ ...base, setting: "webgpu", learnedWebgl: true }),
    "webgpu",
  );
  r.eq(
    "?engine=webgpu ignores the learned flag",
    chooseRenderer({ ...base, urlEngine: "webgpu", learnedWebgl: true }),
    "webgpu",
  );
  r.eq("?engine=webgl", chooseRenderer({ ...base, urlEngine: "webgl" }), "webgl");
}

export function gpuSuites(): UnitSuite[] {
  return [
    { name: "unit: frame sanity classifier", run: frameChecks },
    { name: "unit: gpu quirks (match, resolve, learned)", run: quirkChecks },
    { name: "unit: gpu workaround settings and precedence", run: settingsChecks },
    { name: "unit: gpu stepped fallback", run: fallbackChecks },
    { name: "unit: renderer choice with a learned webgl flag", run: rendererChecks },
  ];
}
