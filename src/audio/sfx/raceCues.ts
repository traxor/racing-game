// Which cues a race can play (pure, DOM-free; unit-tested). RaceAudio.prepare renders exactly this list during the load, so
// no cue renders on the main thread mid-race. Derived from the cue registry: everything except the menu cues, the
// ambience bus (AmbiencePlayer preloads its own bed and details) and the heavy beds, then filtered by what the map has.
import { CUES } from "./cues";
import type { SfxCueId } from "./cues";

/** What the map decides about the cue list. */
export interface RaceCueMap {
  terrain: "forest" | "canyon" | "grassland" | "city" | "alpine";
  /** The lake is a frozen sheet: breakable-ice events and the drowning sounds can happen. */
  frozen: boolean;
  /** The road has an ice lane (ice rolling and the ice hiss). */
  iceLane: boolean;
  /** The map has world events or rockfall zones (the horn, bell, jet and rock cues). */
  world?: boolean;
  /** The map has rain (the rain bed, the roof drumming and the wet tyre hiss; v31 WP5). Absent = dry. */
  rain?: boolean;
}

/** Menu / lobby / garage cues (AppAudio plays them). */
const MENU_CUES: ReadonlySet<SfxCueId> = new Set<SfxCueId>([
  "uiHover",
  "uiSelect",
  "uiBack",
  "uiTick",
  "garageClass",
  "garagePaint",
  "startRace",
  "lobbyJoin",
  "lobbyReady",
]);
/** Cues that only exist on some maps. */
const ICE_EVENT_CUES: ReadonlySet<SfxCueId> = new Set<SfxCueId>([
  "iceCrack",
  "iceOpen",
  "iceSplash",
  "iceBubbles",
  "iceRefreeze",
  "rimBoom",
  "sunk",
]);
const WORLD_CUES: ReadonlySet<SfxCueId> = new Set<SfxCueId>([
  "trainHorn",
  "crossingBell",
  "jetPass",
  "rockRumble",
  "rockThud",
  "rockShatter",
]);
const ICE_LANE_CUES: ReadonlySet<SfxCueId> = new Set<SfxCueId>(["iceHiss", "rollIce"]);
const RAIN_CUES: ReadonlySet<SfxCueId> = new Set<SfxCueId>(["rainBed", "rainRoof", "wetHiss"]);
/** The rolling loop of the terrain beside the road (asphalt always plays). */
const TERRAIN_ROLL: Record<RaceCueMap["terrain"], SfxCueId> = {
  forest: "rollGrass",
  grassland: "rollGrass",
  canyon: "rollGravel",
  city: "rollConcrete",
  alpine: "rollSnow",
};
const ALL_ROLLS: readonly SfxCueId[] = ["rollGrass", "rollGravel", "rollConcrete", "rollSnow"];

/** The map facts `raceCueList` needs (RaceAudio asks the same of the live map; AppAudio's idle render of every menu map). */
export function raceCueMapOf(map: {
  terrain: { surface: RaceCueMap["terrain"]; frozen?: unknown };
  surfaces?: readonly { kind: string }[];
  events?: readonly unknown[];
  rockfall?: readonly unknown[];
  theme?: { weather?: { rain?: unknown } };
}): RaceCueMap {
  return {
    terrain: map.terrain.surface,
    frozen: !!map.terrain.frozen,
    iceLane: !!map.surfaces?.some((r) => r.kind === "ice"),
    world: (map.events?.length ?? 0) > 0 || (map.rockfall?.length ?? 0) > 0,
    rain: !!map.theme?.weather?.rain,
  };
}

/**
 * Cues that cost over ~30 ms per variant to render (measured in Node: explosions, the squeal, ice cracks, the finish
 * fanfare). The idle render leaves them to the end, until the user has stopped touching the menu.
 */
export const SLOW_CUES: ReadonlySet<SfxCueId> = new Set<SfxCueId>([
  "tyreSqueal",
  "iceCrack",
  "iceRefreeze",
  "sunk",
  "raceFinish",
  "explosionSmall",
  "explosionMedium",
  "explosionBig",
  "explosionSmallFar",
  "explosionMediumFar",
  "explosionBigFar",
]);

export function raceCueList(m: RaceCueMap): SfxCueId[] {
  const out: SfxCueId[] = [];
  for (const id of Object.keys(CUES) as SfxCueId[]) {
    const def = CUES[id];
    if (def.heavy || def.bus === "ambience" || MENU_CUES.has(id)) continue;
    if (ICE_EVENT_CUES.has(id) && !m.frozen) continue;
    if (ICE_LANE_CUES.has(id) && !m.iceLane) continue;
    if (WORLD_CUES.has(id) && !m.world) continue;
    if (RAIN_CUES.has(id) && !m.rain) continue;
    if (ALL_ROLLS.includes(id) && id !== TERRAIN_ROLL[m.terrain]) continue;
    if (id === "bulletHitConcrete" && m.terrain !== "city") continue;
    if (id === "bulletHitDirt" && m.terrain === "city") continue;
    out.push(id);
  }
  return out;
}
