// Music theory helpers (pure): scales, diatonic chords, voice leading.
import type { MusicStyle, ScaleName } from "./types";

export const SCALES: Record<ScaleName, readonly number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
};

export const mod = (n: number, m: number): number => ((n % m) + m) % m;
export const midiToHz = (m: number): number => 440 * Math.pow(2, (m - 69) / 12);

/** Scale step (any integer, 0 = the tonic around MIDI 54..65) to MIDI. */
export function stepToMidi(style: Pick<MusicStyle, "tonic" | "mode">, step: number): number {
  const scale = SCALES[style.mode];
  const oct = Math.floor(step / 7);
  const tonic = 60 + style.tonic - (style.tonic >= 6 ? 12 : 0);
  return tonic + oct * 12 + scale[mod(step, 7)]!;
}

/** True when `midi` is a note of the style's scale. */
export function inKey(style: Pick<MusicStyle, "tonic" | "mode">, midi: number): boolean {
  const pc = mod(midi - style.tonic, 12);
  return SCALES[style.mode].includes(pc);
}

/** Scale step whose pitch is closest to `midi` (assumes `midi` is in key; otherwise the nearest below). */
export function midiToStep(style: Pick<MusicStyle, "tonic" | "mode">, midi: number): number {
  let best = 0;
  let bd = 1e9;
  for (let s = -30; s <= 40; s++) {
    const d = Math.abs(stepToMidi(style, s) - midi);
    if (d < bd) {
      bd = d;
      best = s;
    }
  }
  return best;
}

/** Fits `midi` into [lo, lo + 12) by octave shifts. */
export const foldOctave = (midi: number, lo: number): number => lo + mod(midi - lo, 12);

/** Diatonic chord (stacked thirds) on `degree`, ascending MIDI, root first. */
export function chordNotes(style: Pick<MusicStyle, "tonic" | "mode">, degree: number, seventh: boolean): number[] {
  const steps = seventh ? [0, 2, 4, 6] : [0, 2, 4];
  return steps.map((s) => stepToMidi(style, degree + s));
}

/**
 * Voices a chord near the previous voicing: tries every inversion and octave placement inside [lo, hi] and takes the
 * one with the smallest total voice movement (the first chord: the one closest to the middle of the range).
 */
export function voiceLead(notes: readonly number[], prev: readonly number[] | null, lo: number, hi: number): number[] {
  const n = notes.length;
  const base = notes.map((m) => m);
  let best: number[] | null = null;
  let bestCost = Infinity;
  const centre = (lo + hi) / 2;
  for (let inv = 0; inv < n; inv++) {
    const rotated: number[] = [];
    for (let i = 0; i < n; i++) {
      const k = (i + inv) % n;
      rotated.push(base[k]! + (i + inv >= n ? 12 : 0));
    }
    for (let shift = -36; shift <= 36; shift += 12) {
      const v = rotated.map((m) => m + shift).sort((a, b) => a - b);
      if (v[0]! < lo || v[n - 1]! > hi) continue;
      let cost = 0;
      if (prev) {
        for (let i = 0; i < n; i++) cost += Math.abs(v[i]! - (prev[Math.min(i, prev.length - 1)] ?? v[i]!));
      } else {
        cost = Math.abs((v[0]! + v[n - 1]!) / 2 - centre);
      }
      if (cost < bestCost) {
        bestCost = cost;
        best = v;
      }
    }
  }
  if (best) return best;
  return base.map((m) => foldOctave(m, lo)).sort((a, b) => a - b);
}
