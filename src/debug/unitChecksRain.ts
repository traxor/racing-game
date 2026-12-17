// unit: checks for rain and wet surfaces (docs/PLAN-v31-maps.md section 5, WP5): the intensity curve, road wetness, lens, spray and
// skid maths, the aquaplane curve and the class ordering, the graphics keys and the rain-test dev map.
// Pure logic only: nothing here may import effects/Rainfall.ts or effects/RainWorld.ts (browser shaders).
import { GRAPHICS_ENUMS, GRAPHICS_PRESETS, applyOffFlags } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import {
  RAINBOW_COS,
  lensDropAlpha,
  lensWetnessStep,
  mistAlpha,
  peakRoadWetness,
  puddleAmount,
  puddleShift,
  rainIntensity,
  rainLayerCount,
  rainbowStrength,
  roadWetness,
  skidFadeSeconds,
  sprayRate,
  sprayStrength,
  wetnessAt,
} from "../effects/rainMath";
import { rainBedLevel, rainRoofLevel, wetHissLevel } from "../audio/mixLogic";
import { raceCueList, raceCueMapOf } from "../audio/sfx/raceCues";
import { MAPS, getMap, isDevMap } from "../maps";
import { CAR_CLASSES, resolveCarSpec } from "../vehicle/CarClass";
import { aquaplaneAmount, wetBlend, wetWheelGrip, wetWheelTraction, wheelWetness } from "../vehicle/wetGrip";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function intensityCurve(r: UnitRecorder): void {
  r.eq("no rain: intensity 0", rainIntensity(undefined, 10), 0);
  r.near("constant intensity", rainIntensity({ intensity: 0.7, wind: [0, 0], puddles: true }, 123), 0.7);
  const spec = {
    intensity: 0,
    wind: [0, 0] as [number, number],
    puddles: true,
    intensityAt: [
      [0, 0.2],
      [10, 0.8],
      [20, 0.4],
    ] as [number, number][],
  };
  r.near("curve: held before the first point", rainIntensity(spec, -5), 0.2);
  r.near("curve: midway up", rainIntensity(spec, 5), 0.5);
  r.near("curve: a point", rainIntensity(spec, 10), 0.8);
  r.near("curve: midway down", rainIntensity(spec, 15), 0.6);
  r.near("curve: held after the last", rainIntensity(spec, 99), 0.4);
  r.near("peak wetness follows the curve's peak", peakRoadWetness(spec), roadWetness(0.8));
  r.near("wetnessAt = roadWetness(intensity)", wetnessAt(spec, 5), roadWetness(0.5));
  r.eq("wetnessAt without rain", wetnessAt(undefined, 5), 0);
  r.near("roadWetness 0", roadWetness(0), 0);
  r.near("roadWetness full at 0.6", roadWetness(0.6), 1);
  r.ok("roadWetness: a drizzle already wets the road", roadWetness(0.15) > 0.4);
  let mono = true;
  for (let i = 0; i < 20; i++) mono = mono && roadWetness((i + 1) / 20) >= roadWetness(i / 20);
  r.ok("roadWetness is monotonic", mono);
}

function effectMaths(r: UnitRecorder): void {
  r.eq("layers: off", rainLayerCount("off"), 0);
  r.ok(
    "layers grow with the setting",
    rainLayerCount("low") < rainLayerCount("medium") && rainLayerCount("medium") < rainLayerCount("high"),
  );
  const L = TUNING.weather.rain.lens;
  r.ok("lens: builds while parked in rain", lensWetnessStep(0, 1, 0, 0, 1) > 0);
  r.ok("lens: blows off at speed", lensWetnessStep(0.8, 1, L.blowKmh / 3.6, 0, 1) < 0.8);
  r.ok("lens: a tunnel dries it", lensWetnessStep(0.5, 1, 0, 1, 1) < 0.5);
  r.eq("lens: no rain, no build", lensWetnessStep(0, 0, 0, 0, 1), 0);
  r.eq("lens: clamped to 1", lensWetnessStep(1, 1, 0, 0, 100), 1);
  r.eq("lens drop: a dry lens shows none", lensDropAlpha(0, 0.5), 0);
  r.eq("lens drop: a soaked lens shows all", lensDropAlpha(1, 0.99), 1);
  r.eq("spray: none when parked", sprayStrength(1, 0), 0);
  r.eq("spray: none on a dry road", sprayStrength(0, 60), 0);
  r.eq("spray: full at speed", sprayStrength(1, 200 / 3.6), 1);
  r.eq("spray rate: off", sprayRate(1, "off"), 0);
  r.ok(
    "spray rate: low < medium < high",
    sprayRate(1, "low") < sprayRate(1, "medium") && sprayRate(1, "medium") < sprayRate(1, "high"),
  );
  r.eq("mist: none up close", mistAlpha(1, 2), 0);
  r.ok("mist: visible mid distance", mistAlpha(1, 15) > 0);
  r.eq("mist: none far away", mistAlpha(1, TUNING.weather.spray.mistDistM + 1), 0);
  r.eq("skid marks: dry fade unchanged", skidFadeSeconds(30, 0), 30);
  r.ok("skid marks: wet ones fade faster", skidFadeSeconds(30, 1) < 30);
  const rain = { intensity: 0.7, wind: [0, 0] as [number, number], puddles: true, puddleDensity: 0.5 };
  r.eq("puddles off: none", puddleAmount({ ...rain, puddles: false }), 0);
  r.near("puddle density", puddleAmount(rain), 0.5);
  r.ok("puddle shift: more with puddles than without", puddleShift(rain) > puddleShift({ ...rain, puddles: false }));
}

function wetGrip(r: UnitRecorder): void {
  for (const c of CAR_CLASSES) {
    const w = resolveCarSpec(c).wet;
    r.eq(`${c}: no aquaplane when slow`, aquaplaneAmount(w, 60), 0);
    r.eq(`${c}: full aquaplane well above onset`, aquaplaneAmount(w, w.aquaplaneKmh + w.aquaplaneSpanKmh + 10), 1);
    r.ok(`${c}: wet grip below dry`, wetWheelGrip(w, 1, false, 60) < 1);
    r.eq(`${c}: dry asphalt grip is exactly 1`, wetWheelGrip(w, 0, false, 200), 1);
    r.ok(`${c}: puddle grip below wet grip`, wetWheelGrip(w, 1, true, 60) < wetWheelGrip(w, 1, false, 60));
    r.ok(
      `${c}: aquaplaning cuts grip and traction`,
      wetWheelGrip(w, 1, true, 200) < wetWheelGrip(w, 1, true, 60) &&
        wetWheelTraction(w, 1, true, 200) < wetWheelTraction(w, 1, true, 60),
    );
    r.ok(`${c}: grip never below the floor`, wetWheelGrip(w, 1, true, 400) >= w.floor);
  }
  const on = (c: (typeof CAR_CLASSES)[number]): number => resolveCarSpec(c).wet.aquaplaneKmh;
  r.ok(
    "aquaplane onset: wasp > bulwark > striker > lance",
    on("wasp") > on("bulwark") && on("bulwark") > on("striker") && on("striker") > on("lance"),
  );
  r.eq("wheelWetness: puddle", wheelWetness("puddle", 0), 1);
  r.eq("wheelWetness: asphalt takes the rain", wheelWetness("asphalt", 0.4), 0.4);
  r.eq("wheelWetness: ice", wheelWetness("ice", 1), 0);
  r.eq("wetBlend at 0 is exactly 1", wetBlend(0.7, 0), 1);
  r.near("wetBlend at 1", wetBlend(0.7, 1), 0.7);
}

function rainConfig(r: UnitRecorder): void {
  r.ok("rain presets: low < high", GRAPHICS_PRESETS.low.rain === "low" && GRAPHICS_PRESETS.high.rain === "high");
  r.ok("rain lens: off on low, on from medium", !GRAPHICS_PRESETS.low.rainLens && GRAPHICS_PRESETS.medium.rainLens);
  r.eq("rain enum", GRAPHICS_ENUMS.rain, ["off", "low", "medium", "high"]);
  r.eq("?off=rain", applyOffFlags({ ...GRAPHICS_PRESETS.high }, ["rain"]).rain, "off");
}

function rainTestMap(r: UnitRecorder): void {
  const m = getMap("rain-test");
  r.ok("rain-test exists and is a dev map", !!m && isDevMap("rain-test"));
  if (!m) return;
  r.ok("rain-test: rain with puddles", !!m.theme?.weather?.rain?.puddles);
  const puddles = (m.surfaces ?? []).filter((s) => s.kind === "puddle");
  r.eq("rain-test: two puddle ranges", puddles.length, 2);
  r.ok(
    "existing maps have no rain",
    ["pinewood-ridge", "frostline-pass", "city-test"].every((id) => !getMap(id)?.theme?.weather?.rain),
  );
}

function rainAudio(r: UnitRecorder): void {
  const dry = raceCueList({ terrain: "city", frozen: false, iceLane: false });
  const wet = raceCueList({ terrain: "city", frozen: false, iceLane: false, rain: true });
  r.ok("rain cues only on rain maps", !dry.includes("wetHiss") && wet.includes("wetHiss") && wet.includes("rainRoof"));
  r.ok("rain-test lists the rain cues", raceCueMapOf(getMap("rain-test")!).rain === true);
  r.eq("dry maps list no rain cues", raceCueMapOf(getMap("pinewood-ridge")!).rain, false);
  r.eq("no rain, no bed", rainBedLevel(0), 0);
  r.ok("bed grows with the rain", rainBedLevel(0.3) < rainBedLevel(0.9));
  r.ok("roof drumming fades with speed", rainRoofLevel(1, 0) > rainRoofLevel(1, 200));
  r.eq("wet hiss: none on a dry road", wetHissLevel(0, 30, 1, 0), 0);
  r.eq("wet hiss: none when parked", wetHissLevel(1, 0, 1, 0), 0);
  r.ok("wet hiss: grows with speed", wetHissLevel(1, 40, 1, 0) > wetHissLevel(1, 10, 1, 0));
  r.eq("wet hiss: none off the road", wetHissLevel(1, 40, 1, 1), 0);
}

function rainbowChecks(r: UnitRecorder): void {
  const y = (deg: number): number => -Math.sin((deg * Math.PI) / 180); // light direction y for a sun `deg` up
  const full = rainbowStrength(1, y(25), 1, 1);
  r.near("a low sun in full rain: the map's strength", full, 1, 1e-6);
  r.eq("no rainbow on a map without one", rainbowStrength(0, y(25), 1, 1), 0);
  r.eq("none with the sun above 42 degrees (the bow is under the horizon)", rainbowStrength(1, y(48), 1, 1), 0);
  r.eq("none with the sun down", rainbowStrength(1, 0.2, 1, 1), 0);
  r.eq("none when it is dry", rainbowStrength(1, y(25), 0, 1), 0);
  r.eq("none inside a tunnel", rainbowStrength(1, y(25), 1, 0), 0);
  r.ok(
    "it fades in as the sun sinks under 40 degrees",
    rainbowStrength(1, y(36), 1, 1) > 0 && rainbowStrength(1, y(36), 1, 1) < full,
  );
  r.ok(
    "a drizzle gives a faint bow",
    rainbowStrength(1, y(25), 0.1, 1) > 0 && rainbowStrength(1, y(25), 0.1, 1) < full,
  );
  const C = RAINBOW_COS;
  r.ok(
    "the rings: primary round 42 degrees, the secondary outside it with a dark band between",
    C.primaryIn > Math.cos((42 * Math.PI) / 180) &&
      Math.cos((42 * Math.PI) / 180) > C.primaryOut &&
      C.primaryOut > C.secondaryIn &&
      C.secondaryIn > C.secondaryOut,
  );
  const thames = getMap("thames-reach")!.theme!;
  const sd = thames.sunDirection!;
  const sy = sd[1] / Math.hypot(sd[0], sd[1], sd[2]);
  r.ok(
    "thames-reach: its sun is low enough for its rainbow",
    (thames.weather!.rain!.rainbow ?? 0) > 0 && rainbowStrength(1, sy, thames.weather!.rain!.intensity, 1) > 0.9,
  );
  r.ok(
    "only maps that ask for one have a rainbow",
    MAPS.filter((m) => m.theme?.weather?.rain?.rainbow).every((m) => m.id === "thames-reach"),
  );
}

export function rainSuites(): UnitSuite[] {
  return [
    { name: "unit: rainbow strength and rings", run: rainbowChecks },

    { name: "unit: rain audio logic", run: rainAudio },
    { name: "unit: rain intensity curve and road wetness", run: intensityCurve },
    { name: "unit: rain effects maths (lens, spray, mist, skid fade, puddles)", run: effectMaths },
    { name: "unit: wet grip and aquaplaning per class", run: wetGrip },
    { name: "unit: rain graphics config", run: rainConfig },
    { name: "unit: rain-test map", run: rainTestMap },
  ];
}
