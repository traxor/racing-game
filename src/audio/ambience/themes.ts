// Ambience themes and which map uses which.
import type { SfxCueId } from "../sfx/cues";

export type AmbienceTheme = "forest" | "canyon" | "cityDay" | "cityNight" | "test";
export type EmitterKind = "fountain" | "canal" | "lake" | "neon";

export const THEME_BED: Record<AmbienceTheme, SfxCueId> = {
  forest: "bedForest",
  canyon: "bedCanyon",
  cityDay: "bedCityDay",
  cityNight: "bedCityNight",
  test: "bedTest",
};

export const EMITTER_CUE: Record<EmitterKind, SfxCueId> = {
  fountain: "emitterFountain",
  canal: "emitterCanal",
  lake: "emitterLake",
  neon: "emitterNeon",
};

/** Emitter audible range in metres (it fades to nothing at this distance; the loop is paused beyond it). */
export const EMITTER_RANGE: Record<EmitterKind, number> = { fountain: 90, canal: 110, lake: 140, neon: 50 };

/** A random detail: mean seconds between occurrences, minimum gap, where it appears around the listener. */
export interface DetailSpec {
  cue: SfxCueId;
  meanInterval: number;
  minGap: number;
  /** Distance range (m) around the listener and height range (m) above it. */
  dist: [number, number];
  height: [number, number];
}

export const THEME_DETAILS: Record<AmbienceTheme, DetailSpec[]> = {
  forest: [
    { cue: "birdTweet", meanInterval: 9, minGap: 3, dist: [25, 110], height: [4, 18] },
    { cue: "birdTrill", meanInterval: 16, minGap: 6, dist: [30, 120], height: [6, 20] },
    { cue: "birdWhistle", meanInterval: 22, minGap: 8, dist: [40, 140], height: [6, 22] },
    { cue: "birdCoo", meanInterval: 34, minGap: 14, dist: [50, 150], height: [4, 14] },
    { cue: "birdChatter", meanInterval: 26, minGap: 10, dist: [25, 100], height: [3, 12] },
  ],
  canyon: [{ cue: "hawkCry", meanInterval: 55, minGap: 25, dist: [180, 320], height: [60, 140] }],
  cityDay: [
    { cue: "distantHorn", meanInterval: 24, minGap: 10, dist: [120, 260], height: [0, 6] },
    { cue: "gull", meanInterval: 18, minGap: 8, dist: [40, 130], height: [12, 40] },
  ],
  cityNight: [
    { cue: "siren", meanInterval: 80, minGap: 40, dist: [250, 380], height: [0, 8] },
    { cue: "distantHorn", meanInterval: 60, minGap: 25, dist: [150, 300], height: [0, 6] },
  ],
  test: [],
};

/** Map id -> ambience theme. */
export const MAP_THEMES: Record<string, AmbienceTheme> = {
  "test-oval": "test",
  "pinewood-ridge": "forest",
  "sunset-canyon": "canyon",
  "canal-quarter": "cityDay",
  "skyline-loop": "cityNight",
  "city-test": "cityDay",
  "city-test-night": "cityNight",
  "frostline-pass": "forest", // placeholder until the alpine theme lands (docs/PLAN-v8-snow.md WP8)
};

export function ambienceThemeForMap(mapId: string): AmbienceTheme {
  return MAP_THEMES[mapId] ?? "test";
}
