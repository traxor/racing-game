// Rain test map (dev only, `?map=rain-test`): the `city-test` layout under steady rain with two puddle ranges, the test bed for the
// v31 WP5 rain and wet surfaces (docs/PLAN-v31-maps.md section 5): the rain overlay and lens droplets, the wet road look with
// puddles and ripples, wet grip, aquaplaning in the puddles, tyre spray and the rain audio. Gameplay data is the city-test map.
import { CITY_TEST, CITY_TEST_LAP } from "./cityTest";
import type { MapDefinition } from "./types";

// The two puddles sit on long straights where the cars are fast: the north street (DSL s 290..350, 208 m straight) and the
// south street after the sweeper (s 1330..1400, 344 m straight).
const PUDDLES: [number, number][] = [
  [290, 350],
  [1330, 1400],
];

export const RAIN_TEST: MapDefinition = {
  ...CITY_TEST,
  id: "rain-test",
  name: "Rain Test",
  blurb: "Development map for rain: the city test streets in a steady downpour, with two puddles.",
  // the same buildings as city-test: its city seed defaults to hashString("city-test") (track/Terrain.ts) = -1118593891
  city: { ...CITY_TEST.city!, seed: CITY_TEST.city!.seed ?? -1118593891 },
  surfaces: PUDDLES.map(([a, b]) => ({ from: CITY_TEST_LAP(a), to: CITY_TEST_LAP(b), kind: "puddle" as const })),
  theme: {
    // overcast: the snow_field HDR's soft glow, a grey damp haze
    sunDirection: [-0.523, -0.643, -0.56],
    sunColor: [0.9, 0.93, 1.0],
    sunIntensity: 1.0,
    skyZenith: [0.42, 0.46, 0.52],
    skyHorizon: [0.62, 0.65, 0.69],
    haze: [0.6, 0.63, 0.68],
    fogDensity: 0.004,
    fillIntensity: 0.9,
    exposure: 1.0,
    contrast: 1.04,
    saturation: 0.8,
    envFile: "/assets/env/snow_field_2k.hdr",
    sun: { disc: 0.2, glare: 0.15 },
    weather: { rain: { intensity: 0.85, wind: [2.5, -1.2], puddles: true, puddleDensity: 0.5 } },
  },
};
