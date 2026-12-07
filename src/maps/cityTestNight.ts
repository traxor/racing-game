// City test map at night (dev only, `?map=city-test-night`): the `city-test` layout with a night theme, the test bed for
// the WP6b night lighting (docs/PLAN-v3-maps.md) until Skyline Loop (WP6) exists. Gameplay data is the same map.
import { CITY_TEST } from "./cityTest";
import type { MapDefinition } from "./types";

export const CITY_TEST_NIGHT: MapDefinition = {
  ...CITY_TEST,
  id: "city-test-night",
  name: "City Test (Night)",
  blurb: "Development map for the night lighting: the city test streets after dark.",
  // the same buildings as city-test: its city seed defaults to hashString("city-test") (track/Terrain.ts) = -1118593891
  city: { ...CITY_TEST.city!, seed: CITY_TEST.city!.seed ?? -1118593891 },
  theme: {
    // the moon: 38 degrees up (the elevation of the HDR's reference pixel), azimuth 148, cool
    sunDirection: [-0.416, -0.619, 0.667],
    sunColor: [0.62, 0.72, 1.0],
    sunIntensity: 0.1,
    skyZenith: [0.02, 0.025, 0.045],
    skyHorizon: [0.08, 0.07, 0.08],
    haze: [0.06, 0.055, 0.065],
    fogDensity: 0.0035,
    fillIntensity: 0.05,
    saturation: 1.05,
    contrast: 1.08,
    envFile: "/assets/env/kloppenheim_07_puresky_2k.hdr",
    night: {
      moonIntensity: 0.1,
      ambient: 0.05,
      lampColor: [1.0, 0.62, 0.3],
      windowLitShare: 0.35,
    },
  },
};
