// unit: checks for the snow map's weather and alpine look (docs/PLAN-v8-snow.md WP5): flake counts by graphics setting,
// the drift wrap, streak stretch, the tunnel fade, the snow cover mask and the snowfall / snowCover config keys.
// Pure logic only: nothing here may import effects/Snowfall.ts or scenery/SnowCoverPlugin.ts (browser shaders).
import { DEFAULT_SETTINGS } from "../app/AppState";
import { GRAPHICS_ENUMS, GRAPHICS_PRESETS, applyOffFlags } from "../app/GraphicsConfig";
import { parseSettings, resolveGraphics } from "../app/Settings";
import { TUNING } from "../config/tuning";
import { flakeCount, snowMask, streakStretch, tunnelFade, wrapUnits } from "../effects/snowMath";
import { getMap } from "../maps";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function snowfallMath(r: UnitRecorder): void {
  const f = TUNING.weather.snow.flakes;
  r.eq("flakes: off builds none", flakeCount("off", 1), 0);
  r.eq("flakes: low / high at full density", [flakeCount("low", 1), flakeCount("high", 1)], [f.low, f.high]);
  r.eq("flakes: density scales the count", flakeCount("high", 0.5), Math.round(f.high * 0.5));
  r.eq("flakes: density is clamped to 0..1", [flakeCount("high", 3), flakeCount("high", -1)], [f.high, 0]);
  r.ok("flakes: low < high", f.low < f.high && f.off === 0);
  r.ok("flakes: 4 vertices each stay in a 32-bit index range", f.high * 4 < 2 ** 31);
  r.near("wrap: inside the box", wrapUnits(15, 60), 0.25);
  r.near("wrap: past the box", wrapUnits(75, 60), 0.25);
  r.near("wrap: negative", wrapUnits(-15, 60), 0.75);
  r.ok("wrap: always in [0, 1)", [-1e6, -61.5, -0.001, 0, 59.999, 60, 1e7].every((v) => wrapUnits(v, 60) >= 0 && wrapUnits(v, 60) < 1));
  r.eq("streak: none at rest", streakStretch(0), 0);
  r.eq("streak: full at streakKmh and above", [streakStretch(TUNING.weather.snow.streakKmh / 3.6), streakStretch(100)], [1, 1]);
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
  r.eq("snowfall: presets low -> low, the rest high", (["low", "medium", "high", "ultra"] as const).map((p) => GRAPHICS_PRESETS[p].snowfall), ["low", "high", "high", "high"]);
  r.eq("snowCover: off on the low preset only", (["low", "medium", "high", "ultra"] as const).map((p) => GRAPHICS_PRESETS[p].snowCover), [false, true, true, true]);
  r.eq("snowfall: enum options", [...GRAPHICS_ENUMS.snowfall], ["off", "low", "high"]);
  r.eq("?off=snow turns the snowfall off", off("snow").snowfall, "off");
  r.eq("?off=snowfall turns the snowfall off", off("snowfall").snowfall, "off");
  r.eq("?off=snowCover turns the cover off (generic boolean flag)", [off("snowCover").snowCover, off("snowCover").snowfall], [false, "high"]);
  r.ok("off flags beat overrides for snow", resolveGraphics({ ...hi, graphicsOverrides: { snowfall: "high" } }, ["snow"]).snowfall === "off");
  r.eq("flag order does not matter", applyOffFlags(GRAPHICS_PRESETS.high, ["snow", "snowCover"]), applyOffFlags(GRAPHICS_PRESETS.high, ["snowCover", "snow"]));
  const stored = (o: unknown): string => JSON.stringify({ ...hi, graphicsOverrides: o });
  r.eq("settings: a stored snowfall override is kept", parseSettings(stored({ snowfall: "low", snowCover: false })).graphicsOverrides, { snowfall: "low", snowCover: false });
  r.eq("settings: an unknown snowfall value is dropped", parseSettings(stored({ snowfall: "blizzard" })).graphicsOverrides, {});
  r.eq("settings: a wrong-typed snowCover is dropped", parseSettings(stored({ snowCover: "yes" })).graphicsOverrides, {});
  const m = getMap("frostline-pass")!;
  r.ok("frostline: snow weather and an alpine surface", !!m.theme?.weather?.snow && m.terrain.surface === "alpine");
}

export function weatherSuites(): UnitSuite[] {
  return [
    { name: "unit: snowfall maths (flake counts, wrap, streaks, tunnel fade)", run: snowfallMath },
    { name: "unit: snow cover mask", run: snowCover },
    { name: "unit: snow graphics config (snowfall, snowCover, ?off flags)", run: snowConfig },
  ];
}
