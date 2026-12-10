// unit: checks for the snow map's weather and alpine look (docs/PLAN-v8-snow.md WP5): layer counts by graphics setting,
// the depth ring of the layers (wrap, fades), offset wrap, streak vectors, the tunnel fade, the snow cover mask and the snowfall / snowCover config keys.
// Pure logic only: nothing here may import effects/Snowfall.ts or scenery/SnowCoverPlugin.ts (browser shaders).
import { DEFAULT_SETTINGS } from "../app/AppState";
import { GRAPHICS_ENUMS, GRAPHICS_PRESETS, applyOffFlags } from "../app/GraphicsConfig";
import { parseSettings, resolveGraphics } from "../app/Settings";
import { TUNING } from "../config/tuning";
import {
  SNOW_CELL_PERIOD,
  SNOW_SEEDS,
  advancePhase,
  layerCount,
  layerDepth,
  layerFade,
  layerPhase0,
  presence,
  snowMask,
  streakStretch,
  streakVector,
  toView,
  tunnelFade,
  wrapPeriod,
  wrapUnits,
} from "../effects/snowMath";
import { getMap } from "../maps";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function snowfallMath(r: UnitRecorder): void {
  const S = TUNING.weather.snow;
  const L = S.layers;
  const range = S.zFar - S.zNear;
  r.eq("layers: off builds none", layerCount("off"), 0);
  r.eq("layers: low / high", [layerCount("low"), layerCount("high")], [L.low, L.high]);
  r.ok("layers: low < high, a handful (the shader unrolls them)", L.low < L.high && L.off === 0 && L.high <= 8);
  r.ok(
    "layers: depth range is positive and the fade bands fit in it",
    S.zNear > 0 && S.zFar > S.zNear && S.fadeNear + S.fadeFar < range,
  );
  r.eq("presence: none without layers or density", [presence(1, 0), presence(0, 7)], [0, 0]);
  r.ok("presence: density scales it, capped at 1", presence(0.5, L.high) < presence(1, L.high) && presence(1, 1) === 1);
  r.near(
    "presence: fewer layers keep the flakes per metre of depth",
    presence(1, L.low) * L.low,
    Math.min(L.low, presence(1, L.high) * L.high),
  );
  r.near("wrap: inside the box", wrapUnits(15, 60), 0.25);
  r.near("wrap: past the box", wrapUnits(75, 60), 0.25);
  r.near("wrap: negative", wrapUnits(-15, 60), 0.75);
  r.ok(
    "wrap: always in [0, 1)",
    [-1e6, -61.5, -0.001, 0, 59.999, 60, 1e7].every((v) => wrapUnits(v, 60) >= 0 && wrapUnits(v, 60) < 1),
  );
  r.near(
    "wrapPeriod: the layer offset in metres",
    wrapPeriod(-1, SNOW_CELL_PERIOD * S.cell),
    SNOW_CELL_PERIOD * S.cell - 1,
  );
  // the depth ring: a layer starts at zFar, moves in, wraps at zNear with the next seed
  r.eq("layer depth: phase 0 is zFar, wrap 0", layerDepth(0, S.zNear, S.zFar), { z: S.zFar, wrap: 0 });
  r.near("layer depth: half way", layerDepth(range / 2, S.zNear, S.zFar).z, (S.zNear + S.zFar) / 2);
  const w = layerDepth(range * 2.25, S.zNear, S.zFar);
  r.ok(
    "layer depth: wraps back toward zFar with the wrap count",
    w.wrap === 2 && Math.abs(w.z - (S.zFar - 0.25 * range)) < 1e-9,
  );
  r.ok(
    "layer depth: a negative phase (driving backward) wraps the other way",
    layerDepth(-1, S.zNear, S.zFar).wrap === -1 && layerDepth(-1, S.zNear, S.zFar).z < S.zNear + 1.5,
  );
  let p = 5;
  for (let i = 0; i < 100; i++) p = advancePhase(p, 30, 0.1, range);
  r.ok(
    "layer phase: stays bounded and in the seed rotation",
    p >= 0 && p < range * SNOW_SEEDS && layerDepth(p, S.zNear, S.zFar).wrap < SNOW_SEEDS,
  );
  r.near("layer phase: advances by approach * dt", advancePhase(3, 20, 0.5, range), 13);
  const ph = [0, 1, 2, 3, 4, 5, 6].map((i) => layerPhase0(i, 7, range));
  r.ok(
    "layer phases: spread over the range, distinct",
    ph.every((v, i) => v >= 0 && v < range && (i === 0 || v > ph[i - 1]!)),
  );
  // the fades: invisible at both ends of the depth range, so the wrap never pops
  const fadeAt = (z: number): number => layerFade(z, S.zNear, S.zFar, S.fadeNear, S.fadeFar);
  r.eq("layer fade: zero at zNear and zFar", [fadeAt(S.zNear), fadeAt(S.zFar)], [0, 0]);
  r.eq("layer fade: full between the bands", fadeAt((S.zNear + S.zFar) / 2), 1);
  r.ok(
    "layer fade: rises monotonically from zNear and falls toward zFar",
    fadeAt(S.zNear + 0.5) < fadeAt(S.zNear + 1.5) && fadeAt(S.zFar - 1) < fadeAt(S.zFar - 4),
  );
  // streaks: standing still the flakes only fall; driving they stream out of the vanishing point
  const still = streakVector([3, 2], 10, [0, 0], 0, 0.05);
  r.eq("streak vector: none without relative motion", still, [0, 0]);
  const drive = streakVector([3, 2], 10, [0, 0], 30, 0.05);
  r.ok(
    "streak vector: radial away from the centre, longer farther out",
    drive[0] > 0 && drive[1] > 0 && Math.abs(drive[0] / drive[1] - 1.5) < 1e-9,
  );
  r.eq("streak vector: none at the vanishing point", streakVector([0, 0], 10, [0, 0], 30, 0.05), [0, 0]);
  r.near("streak vector: lateral motion adds", streakVector([0, 0], 10, [4, -2], 30, 0.05)[0], 0.2);
  r.ok(
    "streak vector: the same screen position on a layer twice as far is the same streak in plane metres",
    Math.abs(streakVector([6, 4], 20, [0, 0], 30, 0.05)[0] - drive[0]) < 1e-9,
  );
  const v = toView([1, 2, 3], [1, 0, 0], [0, 1, 0], [0, 0, 1]);
  r.eq("view axes: the identity camera", v, [1, 2, 3]);
  r.eq("view axes: a camera looking along +x", toView([5, 1, 0], [0, 0, -1], [0, 1, 0], [1, 0, 0]), [0, 1, 5]);
  r.eq("streak: none at rest", streakStretch(0), 0);
  r.eq(
    "streak: full at streakKmh and above",
    [streakStretch(TUNING.weather.snow.streakKmh / 3.6), streakStretch(100)],
    [1, 1],
  );
  r.near("streak: half way", streakStretch(TUNING.weather.snow.streakKmh / 7.2), 0.5);
  r.eq("tunnel fade: open air / deep inside / clamped", [tunnelFade(0), tunnelFade(1), tunnelFade(2)], [1, 0, 0]);
  r.near("tunnel fade: half way up a portal ramp", tunnelFade(0.5), 0.5);
}

function snowCover(r: UnitRecorder): void {
  r.eq("snow mask: nothing on a downward face", snowMask(-1, 0.5, 1), 0);
  r.eq("snow mask: nothing on a vertical face", snowMask(0, 0.5, 1), 0);
  r.near("snow mask: full on an upward face", snowMask(1, 0.5, 1), 1);
  r.eq("snow mask: the toggle (amount 0) switches it off", snowMask(1, 0.5, 0), 0);
  r.ok("snow mask: monotonic in the normal's y", snowMask(0.5, 0.5, 1) < snowMask(0.7, 0.5, 1));
  r.ok("snow mask: noise breaks the edge up (a noisy edge is patchy)", snowMask(0.4, 0.9, 1) > snowMask(0.4, 0.1, 1));
  r.range("snow mask: stays in 0..1", snowMask(0.45, 0.3, 1), 0, 1);
}

function snowConfig(r: UnitRecorder): void {
  const hi = DEFAULT_SETTINGS;
  const off = (...flags: string[]) => resolveGraphics(hi, flags);
  r.eq(
    "snowfall: presets low -> low, the rest high",
    (["low", "medium", "high", "ultra"] as const).map((p) => GRAPHICS_PRESETS[p].snowfall),
    ["low", "high", "high", "high"],
  );
  r.eq(
    "snowCover: off on the low preset only",
    (["low", "medium", "high", "ultra"] as const).map((p) => GRAPHICS_PRESETS[p].snowCover),
    [false, true, true, true],
  );
  r.eq("snowfall: enum options", [...GRAPHICS_ENUMS.snowfall], ["off", "low", "high"]);
  r.eq("?off=snow turns the snowfall off", off("snow").snowfall, "off");
  r.eq("?off=snowfall turns the snowfall off", off("snowfall").snowfall, "off");
  r.eq(
    "?off=snowCover turns the cover off (generic boolean flag)",
    [off("snowCover").snowCover, off("snowCover").snowfall],
    [false, "high"],
  );
  r.ok(
    "off flags beat overrides for snow",
    resolveGraphics({ ...hi, graphicsOverrides: { snowfall: "high" } }, ["snow"]).snowfall === "off",
  );
  r.eq(
    "flag order does not matter",
    applyOffFlags(GRAPHICS_PRESETS.high, ["snow", "snowCover"]),
    applyOffFlags(GRAPHICS_PRESETS.high, ["snowCover", "snow"]),
  );
  const stored = (o: unknown): string => JSON.stringify({ ...hi, graphicsOverrides: o });
  r.eq(
    "settings: a stored snowfall override is kept",
    parseSettings(stored({ snowfall: "low", snowCover: false })).graphicsOverrides,
    { snowfall: "low", snowCover: false },
  );
  r.eq(
    "settings: an unknown snowfall value is dropped",
    parseSettings(stored({ snowfall: "blizzard" })).graphicsOverrides,
    {},
  );
  r.eq(
    "settings: a wrong-typed snowCover is dropped",
    parseSettings(stored({ snowCover: "yes" })).graphicsOverrides,
    {},
  );
  const m = getMap("frostline-pass")!;
  r.ok("frostline: snow weather and an alpine surface", !!m.theme?.weather?.snow && m.terrain.surface === "alpine");
}

export function weatherSuites(): UnitSuite[] {
  return [
    { name: "unit: snowfall overlay maths (layers, depth ring, fades, streaks, tunnel fade)", run: snowfallMath },
    { name: "unit: snow cover mask", run: snowCover },
    { name: "unit: snow graphics config (snowfall, snowCover, ?off flags)", run: snowConfig },
  ];
}
