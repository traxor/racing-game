// Music contracts: the style a track is composed from, the song the composer returns, and the sound design the
// renderer reads. Pure data (no DOM, no Web Audio): the composer and these types run in Node for the unit checks.

export type ScaleName = "major" | "minor" | "dorian" | "mixolydian" | "phrygian" | "lydian";
export type SectionKind = "intro" | "a" | "b" | "drop" | "breakdown" | "final" | "outro";
export type DrumFamily = "simple" | "pop" | "dnb" | "rock" | "funk" | "menu";
export type BassStyle = "offbeat" | "eighths" | "rolling" | "funk" | "sub";
export type ArpStyle = "up16" | "updown" | "gated" | "offbeat" | "dnbStab" | "bounce" | "none";
export type PowerStyle = "chug" | "stabs" | "gallop" | "none";
export type LeadRhythmCell = [step: number, len: number][];

export type Inst =
  | "kick"
  | "snare"
  | "clap"
  | "hatC"
  | "hatO"
  | "ride"
  | "crash"
  | "tom"
  | "perc"
  | "bass"
  | "pad"
  | "arp"
  | "lead"
  | "power"
  | "riser"
  | "impact"
  | "down";

/** One note or hit. `t` and `d` are in beats from the start of the song; `p` is a MIDI pitch (toms: tom pitch). */
export interface Ev {
  t: number;
  d: number;
  inst: Inst;
  p: number;
  v: number;
  /** Stem index: 0 base, 1 drive, 2 peak (menu / sting / cue: everything in 0). */
  stem: number;
  /** Bar index the event starts in. */
  bar: number;
  /** A deliberate chromatic passing / approach tone (outside the scale). */
  chrom?: true;
  /** Lead glide: the pitch the note slides up or down from. */
  glideFrom?: number;
}

export interface Section {
  kind: SectionKind;
  startBar: number;
  bars: number;
}

export interface ChordSlot {
  startBar: number;
  bars: number;
  /** Scale degree 0..6 of the root. */
  degree: number;
  /** Pad voicing (MIDI, ascending, voice-led from the previous chord). */
  notes: number[];
}

export type SongKind = "race" | "menu" | "sting" | "cue";

export interface Song {
  id: string;
  kind: SongKind;
  bpm: number;
  bars: number;
  loop: boolean;
  /** `bars * 4`. */
  beats: number;
  /** Exact: `beats * 60 / bpm`. */
  seconds: number;
  stems: string[];
  sections: Section[];
  chords: ChordSlot[];
  events: Ev[];
}

export interface SoundDesign {
  kickPitch: number; // Hz at the start of the pitch sweep
  kickBody: number; // Hz the sweep lands on
  kickDecay: number;
  kickDrive: number;
  snareTone: number;
  snareDecay: number;
  hatCut: number; // Hz highpass of the hats
  bassWave: "saw" | "square" | "reese";
  bassCutoff: number;
  bassDrive: number;
  padDetune: number; // cents
  padClosed: number; // Hz
  padOpen: number;
  arpWave: "saw" | "square";
  arpCutoff: number;
  arpDecay: number;
  leadWave: "saw" | "square";
  leadCutoff: number;
  leadVibrato: number; // cents
  leadDetune: number; // cents
  leadDelayBeats: number;
  leadDelayFeedback: number;
  powerDrive: number;
  powerCutoff: number;
  reverbSeconds: number;
  reverbDamp: number; // 0 bright .. 1 dark
  /** Sidechain depth (0..1) by group and release in seconds. */
  duck: { bass: number; pad: number; arp: number; lead: number; power: number; release: number };
  /** Linear gains per instrument group and per-stem trims. */
  mix: {
    kick: number;
    snare: number;
    clap: number;
    hats: number;
    cym: number;
    tom: number;
    perc: number;
    bass: number;
    pad: number;
    arp: number;
    lead: number;
    power: number;
    fx: number;
    master: number;
  };
}

export interface MusicStyle {
  id: string;
  kind: "race" | "menu" | "sting" | "cue";
  bpm: number;
  /** Tonic pitch class 0..11 (0 = C). */
  tonic: number;
  mode: ScaleName;
  seed: number;
  /** Chord progressions as scale degrees (0 = I). The sections pick from the pool. */
  progressions: number[][];
  /** Bars each chord lasts (1 or 2). */
  chordBars: number;
  plan: [SectionKind, number][];
  drums: DrumFamily;
  swing: number;
  bass: BassStyle;
  arp: ArpStyle;
  power: PowerStyle;
  /** Pad playing: long chords, or 8th stabs in the high-energy sections. */
  padRhythm: "long" | "eighths";
  /** One-bar rhythm cells the lead motif is built from. */
  leadCells: LeadRhythmCell[];
  leadGlide: boolean;
  /** Lead pitch window (MIDI). */
  leadLow: number;
  leadHigh: number;
  sound: SoundDesign;
}
