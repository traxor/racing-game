// One MusicStyle per track: a race track per map, the menu theme and the results sting. Tempo, key, mode, progression
// pool, drum family, bass / arp / lead character and the sound design are all different so the maps do not blur.
import type { LeadRhythmCell, MusicStyle, SoundDesign } from "./types";

/** Sample rate music is rendered at (memory: 3 stems x ~60 s x stereo float = ~46 MB at 32 kHz). */
export const MUSIC_SAMPLE_RATE = 32000;

export type TrackId =
  | "test-oval"
  | "pinewood-ridge"
  | "sunset-canyon"
  | "canal-quarter"
  | "skyline-loop"
  | "frostline-pass"
  | "stockholm"
  | "menu";
export const RACE_TRACKS: TrackId[] = [
  "test-oval",
  "pinewood-ridge",
  "sunset-canyon",
  "canal-quarter",
  "skyline-loop",
  "frostline-pass",
  "stockholm",
];
export const ALL_TRACKS: TrackId[] = [...RACE_TRACKS, "menu"];

const c1: LeadRhythmCell = [
  [0, 3],
  [3, 1],
  [4, 2],
  [6, 2],
  [8, 4],
  [12, 4],
];
const c2: LeadRhythmCell = [
  [0, 2],
  [2, 2],
  [4, 4],
  [8, 2],
  [10, 2],
  [12, 2],
  [14, 2],
];
const c3: LeadRhythmCell = [
  [0, 4],
  [4, 2],
  [6, 2],
  [8, 4],
  [12, 2],
  [14, 2],
];
const c4: LeadRhythmCell = [
  [0, 3],
  [3, 3],
  [6, 2],
  [8, 3],
  [11, 3],
  [14, 2],
];
const c5: LeadRhythmCell = [
  [0, 6],
  [6, 2],
  [8, 8],
];
const c6: LeadRhythmCell = [
  [0, 1],
  [1, 1],
  [2, 2],
  [4, 4],
  [8, 1],
  [9, 1],
  [10, 2],
  [12, 4],
];

const BASE_SOUND: SoundDesign = {
  kickPitch: 170,
  kickBody: 48,
  kickDecay: 0.34,
  kickDrive: 2.2,
  snareTone: 190,
  snareDecay: 0.16,
  hatCut: 7500,
  bassWave: "saw",
  bassCutoff: 520,
  bassDrive: 2.5,
  padDetune: 14,
  padClosed: 700,
  padOpen: 5200,
  arpWave: "saw",
  arpCutoff: 2600,
  arpDecay: 0.16,
  leadWave: "saw",
  leadCutoff: 3600,
  leadVibrato: 10,
  leadDetune: 9,
  leadDelayBeats: 0.75,
  leadDelayFeedback: 0.38,
  powerDrive: 6,
  powerCutoff: 3800,
  reverbSeconds: 1.8,
  reverbDamp: 0.5,
  duck: { bass: 0.82, pad: 0.7, arp: 0.5, lead: 0.3, power: 0.45, release: 0.2 },
  mix: {
    kick: 1.75,
    snare: 0.9,
    clap: 1.0,
    hats: 1.1,
    cym: 1.1,
    tom: 1.1,
    perc: 0.5,
    bass: 0.36,
    pad: 0.78,
    arp: 1.7,
    lead: 1.2,
    power: 0.24,
    fx: 0.8,
    master: 0.14,
  },
};
type SoundOverride = Omit<Partial<SoundDesign>, "mix" | "duck"> & {
  mix?: Partial<SoundDesign["mix"]>;
  duck?: Partial<SoundDesign["duck"]>;
};
const sound = (o: SoundOverride): SoundDesign => ({
  ...BASE_SOUND,
  ...o,
  // style overrides are ratios on the base mix
  mix: Object.fromEntries(
    Object.entries(BASE_SOUND.mix).map(([k, v]) => [k, v * ((o.mix as Record<string, number> | undefined)?.[k] ?? 1)]),
  ) as SoundDesign["mix"],
  duck: { ...BASE_SOUND.duck, ...(o.duck ?? {}) },
});

const RACE_PLAN_32: MusicStyle["plan"] = [
  ["intro", 4],
  ["a", 8],
  ["b", 4],
  ["drop", 8],
  ["breakdown", 4],
  ["final", 4],
];

export const STYLES: Record<TrackId, MusicStyle> = {
  // Test oval: plain and driving, A minor, 128 bpm, four on the floor.
  "test-oval": {
    id: "test-oval",
    kind: "race",
    bpm: 128,
    tonic: 9,
    mode: "minor",
    seed: 1101,
    progressions: [
      [0, 5, 2, 6],
      [0, 3, 5, 6],
      [0, 6, 5, 6],
    ],
    chordBars: 1,
    plan: RACE_PLAN_32,
    drums: "simple",
    swing: 0,
    bass: "offbeat",
    arp: "up16",
    power: "stabs",
    padRhythm: "long",
    leadCells: [c1, c2, c3],
    leadGlide: false,
    leadLow: 66,
    leadHigh: 86,
    sound: sound({ bassCutoff: 480, arpCutoff: 2200, leadWave: "saw" }),
  },
  // Pinewood Ridge: open and uplifting, D major, 140 bpm, festival-rock lift with offbeat supersaw stabs.
  "pinewood-ridge": {
    id: "pinewood-ridge",
    kind: "race",
    bpm: 140,
    tonic: 2,
    mode: "major",
    seed: 2207,
    progressions: [
      [0, 4, 5, 3],
      [3, 4, 0, 5],
      [0, 5, 3, 4],
    ],
    chordBars: 1,
    plan: RACE_PLAN_32,
    drums: "pop",
    swing: 0,
    bass: "offbeat",
    arp: "up16",
    power: "stabs",
    padRhythm: "eighths",
    leadCells: [c1, c3, c2],
    leadGlide: false,
    leadLow: 69,
    leadHigh: 88,
    sound: sound({
      kickPitch: 180,
      padClosed: 900,
      padOpen: 6500,
      arpCutoff: 3600,
      leadCutoff: 4600,
      leadVibrato: 12,
      hatCut: 8500,
      reverbSeconds: 2.2,
      reverbDamp: 0.35,
      mix: { hats: 1.1, arp: 1.1, pad: 1.1 },
    }),
  },
  // Sunset Canyon: warm desert rock, E mixolydian, 132 bpm, gallop power chords, a sliding square lead.
  "sunset-canyon": {
    id: "sunset-canyon",
    kind: "race",
    bpm: 132,
    tonic: 4,
    mode: "mixolydian",
    seed: 3319,
    progressions: [
      [0, 6, 3, 0],
      [0, 6, 3, 6],
      [3, 6, 0, 0],
    ],
    chordBars: 1,
    plan: RACE_PLAN_32,
    drums: "rock",
    swing: 0,
    bass: "eighths",
    arp: "gated",
    power: "gallop",
    padRhythm: "long",
    leadCells: [c4, c1, c5],
    leadGlide: true,
    leadLow: 64,
    leadHigh: 84,
    sound: sound({
      kickPitch: 150,
      kickDecay: 0.3,
      snareTone: 170,
      snareDecay: 0.2,
      bassWave: "square",
      bassCutoff: 700,
      bassDrive: 3.5,
      leadWave: "square",
      leadCutoff: 3000,
      leadVibrato: 18,
      leadDetune: 6,
      powerDrive: 9,
      powerCutoff: 3400,
      padClosed: 600,
      padOpen: 3800,
      arpCutoff: 1900,
      reverbSeconds: 2.4,
      reverbDamp: 0.6,
      duck: { bass: 0.6, pad: 0.55, power: 0.2 },
      mix: { power: 1.0, pad: 0.9, perc: 1.4, master: 0.85 },
    }),
  },
  // Canal Quarter: golden hour city funk, F dorian, 126 bpm, swung 16ths, slap-ish bass, offbeat stabs.
  "canal-quarter": {
    id: "canal-quarter",
    kind: "race",
    bpm: 126,
    tonic: 5,
    mode: "dorian",
    seed: 4423,
    progressions: [
      [0, 3, 0, 3],
      [0, 3, 6, 3],
      [1, 4, 0, 3],
    ],
    chordBars: 1,
    plan: RACE_PLAN_32,
    drums: "funk",
    swing: 0.22,
    bass: "funk",
    arp: "bounce",
    power: "stabs",
    padRhythm: "eighths",
    leadCells: [c4, c6, c2],
    leadGlide: false,
    leadLow: 65,
    leadHigh: 84,
    sound: sound({
      kickPitch: 140,
      kickBody: 52,
      kickDecay: 0.26,
      snareTone: 210,
      bassCutoff: 600,
      bassDrive: 3,
      arpWave: "square",
      arpCutoff: 2400,
      arpDecay: 0.12,
      leadWave: "square",
      leadCutoff: 3200,
      leadVibrato: 7,
      leadDelayBeats: 0.75,
      padClosed: 900,
      padOpen: 4200,
      hatCut: 8000,
      duck: { bass: 0.55, pad: 0.55 },
      mix: { power: 0.85, hats: 1.15, bass: 1.1 },
    }),
  },
  // Skyline Loop: night city, C# minor, 170 bpm drum and bass, reese bass, stabbing arps, long dark chords.
  "skyline-loop": {
    id: "skyline-loop",
    kind: "race",
    bpm: 170,
    tonic: 1,
    mode: "minor",
    seed: 5531,
    progressions: [
      [0, 5, 2, 6],
      [0, 5, 3, 6],
      [0, 6, 5, 4],
    ],
    chordBars: 2,
    plan: [
      ["intro", 4],
      ["a", 8],
      ["b", 4],
      ["drop", 8],
      ["breakdown", 4],
      ["b", 4],
      ["final", 8],
    ],
    drums: "dnb",
    swing: 0,
    bass: "rolling",
    arp: "dnbStab",
    power: "stabs",
    padRhythm: "long",
    leadCells: [c3, c5, c1],
    leadGlide: false,
    leadLow: 64,
    leadHigh: 86,
    sound: sound({
      kickPitch: 190,
      kickBody: 50,
      kickDecay: 0.22,
      snareTone: 200,
      snareDecay: 0.14,
      hatCut: 9000,
      bassWave: "reese",
      bassCutoff: 620,
      bassDrive: 3.2,
      padClosed: 500,
      padOpen: 3400,
      arpCutoff: 3000,
      arpDecay: 0.1,
      leadCutoff: 4200,
      leadDelayBeats: 0.75,
      leadDelayFeedback: 0.45,
      reverbSeconds: 2.6,
      reverbDamp: 0.4,
      duck: { bass: 0.5, pad: 0.75, arp: 0.5 },
      mix: { power: 0.85, bass: 1.1, pad: 1.2 },
    }),
  },
  // Frostline Pass: cold and open, B dorian, 122 bpm, a steady four-on-the-floor pulse under a sub bass, glassy long pads
  // with a long bright reverb, a gently climbing 8th-note arpeggio and a sparse, wide lead (docs/PLAN-v8-snow.md WP8).
  "frostline-pass": {
    id: "frostline-pass",
    kind: "race",
    bpm: 122,
    tonic: 11,
    mode: "dorian",
    seed: 8803,
    progressions: [
      [0, 5, 3, 4],
      [0, 3, 6, 4],
      [0, 2, 5, 3],
    ],
    chordBars: 1,
    plan: RACE_PLAN_32,
    drums: "simple",
    swing: 0,
    bass: "sub",
    arp: "updown",
    power: "stabs",
    padRhythm: "long",
    leadCells: [c5, c2, c3],
    leadGlide: false,
    leadLow: 68,
    leadHigh: 90,
    sound: sound({
      kickPitch: 150,
      kickBody: 46,
      kickDecay: 0.3,
      kickDrive: 1.6,
      snareTone: 230,
      snareDecay: 0.2,
      hatCut: 9000,
      bassCutoff: 380,
      bassDrive: 1.8,
      padDetune: 9,
      padClosed: 1100,
      padOpen: 7200,
      arpCutoff: 3400,
      arpDecay: 0.2,
      leadCutoff: 4800,
      leadVibrato: 7,
      leadDetune: 6,
      leadDelayBeats: 0.75,
      leadDelayFeedback: 0.5,
      powerDrive: 3,
      powerCutoff: 3000,
      reverbSeconds: 3.4,
      reverbDamp: 0.22,
      duck: { bass: 0.6, pad: 0.55, arp: 0.35, power: 0.5 },
      mix: { kick: 0.9, hats: 0.9, pad: 1.35, arp: 1.1, power: 0.5, perc: 0.8, bass: 1.15, master: 1.0 },
    }),
  },
  // Stockholm: bright Nordic synth-pop, G minor, 124 bpm, a pop four-on-the-floor, pumping octave bass, a sparkling
  // 16th arpeggio and a singing saw lead over long airy chords.
  stockholm: {
    id: "stockholm",
    kind: "race",
    bpm: 124,
    tonic: 7,
    mode: "minor",
    seed: 9157,
    progressions: [
      [0, 5, 2, 6],
      [5, 6, 0, 0],
      [0, 3, 5, 4],
    ],
    chordBars: 1,
    plan: RACE_PLAN_32,
    drums: "pop",
    swing: 0,
    bass: "eighths",
    arp: "updown",
    power: "stabs",
    padRhythm: "long",
    leadCells: [c1, c3, c5],
    leadGlide: true,
    leadLow: 67,
    leadHigh: 88,
    sound: sound({
      kickPitch: 160,
      kickBody: 50,
      kickDecay: 0.28,
      kickDrive: 1.8,
      snareTone: 220,
      snareDecay: 0.18,
      hatCut: 8800,
      bassCutoff: 760,
      bassDrive: 2.2,
      padDetune: 8,
      padClosed: 1000,
      padOpen: 5600,
      arpCutoff: 3200,
      arpDecay: 0.14,
      leadCutoff: 4400,
      leadVibrato: 9,
      leadDetune: 7,
      leadDelayBeats: 0.75,
      leadDelayFeedback: 0.4,
      reverbSeconds: 2.8,
      reverbDamp: 0.35,
      duck: { bass: 0.6, pad: 0.6, arp: 0.4 },
      mix: { pad: 1.2, arp: 1.1, power: 0.7, master: 0.9 },
    }),
  },
  // Menu theme: calm and atmospheric with a pulse, D dorian, 92 bpm, single stem.
  menu: {
    id: "menu",
    kind: "menu",
    bpm: 92,
    tonic: 2,
    mode: "dorian",
    seed: 6607,
    progressions: [
      [0, 6, 3, 0],
      [0, 3, 6, 4],
      [0, 3, 4, 0],
    ],
    chordBars: 2,
    plan: [
      ["intro", 4],
      ["a", 8],
      ["b", 4],
      ["a", 8],
    ],
    drums: "menu",
    swing: 0.1,
    bass: "sub",
    arp: "updown",
    power: "none",
    padRhythm: "long",
    leadCells: [c5, c3],
    leadGlide: false,
    leadLow: 66,
    leadHigh: 84,
    sound: sound({
      kickPitch: 110,
      kickBody: 46,
      kickDecay: 0.3,
      kickDrive: 1.4,
      padClosed: 600,
      padOpen: 2600,
      arpCutoff: 1800,
      arpDecay: 0.22,
      leadCutoff: 2400,
      leadVibrato: 14,
      leadDelayFeedback: 0.5,
      hatCut: 6500,
      reverbSeconds: 3.2,
      reverbDamp: 0.55,
      duck: { bass: 0.5, pad: 0.45, arp: 0.3 },
      mix: { kick: 0.7, hats: 0.8, pad: 1.3, perc: 0.6, clap: 0.6, bass: 0.9, master: 0.75 },
    }),
  },
};

/** Results sting (G major, 124 bpm): triumphant, one shot. */
export const STING_STYLE: MusicStyle = {
  id: "results",
  kind: "sting",
  bpm: 124,
  tonic: 7,
  mode: "major",
  seed: 7703,
  progressions: [[0]],
  chordBars: 1,
  plan: [["outro", 4]],
  drums: "pop",
  swing: 0,
  bass: "sub",
  arp: "none",
  power: "none",
  padRhythm: "long",
  leadCells: [c1],
  leadGlide: false,
  leadLow: 66,
  leadHigh: 90,
  sound: sound({
    padOpen: 6000,
    padClosed: 3000,
    leadCutoff: 5000,
    reverbSeconds: 2.8,
    reverbDamp: 0.35,
    mix: { pad: 1.3, lead: 1.3, power: 1.15 },
  }),
};

/** Map id (including the dev maps) to the track it plays. */
export function trackIdForMap(mapId: string): TrackId {
  switch (mapId) {
    case "pinewood-ridge":
      return "pinewood-ridge";
    case "sunset-canyon":
      return "sunset-canyon";
    case "canal-quarter":
    case "city-test":
    case "rain-test":
      return "canal-quarter";
    case "skyline-loop":
    case "city-test-night":
    case "five-boroughs":
      return "skyline-loop";
    case "frostline-pass":
      return "frostline-pass";
    case "stockholm":
      return "stockholm";
    default:
      return "test-oval";
  }
}
