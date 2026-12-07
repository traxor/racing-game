// Adaptive mix maths (pure): intensity 0..1 to stem gains.
//   base is always on; drive fades in from ~0.25 to full at 0.4; peak from ~0.62 to full at 0.78.
const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export const FINAL_LAP_FLOOR = 0.45;

/** Target gains [base, drive, peak] for an intensity; `finalLap` forces at least the drive stem. */
export function stemTargets(intensity: number, finalLap = false): [number, number, number] {
  const i = Math.min(1, Math.max(0, intensity));
  const eff = finalLap ? Math.max(i, FINAL_LAP_FLOOR) : i;
  return [1, smooth(0.25, 0.4, eff), smooth(0.62, 0.78, eff)];
}

/** Next beat boundary (absolute time) after `now`, for a loop started at `start` with beats of `beat` seconds. */
export function nextBeat(now: number, start: number, beat: number): number {
  const k = Math.ceil((now - start) / beat - 1e-6);
  return start + Math.max(0, k) * beat;
}
