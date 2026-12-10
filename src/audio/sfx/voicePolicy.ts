// Voice-selection policy for the one-shot / loop player: pure, so `unit:` checks can drive it without Web Audio.
// Given the voices that are playing and a new request, decide whether to play it and whom to steal from.

export interface VoiceInfo {
  id: number;
  cue: string;
  priority: number;
  /** Seconds (audio clock) the voice started. */
  startedAt: number;
  /** Seconds the voice ends (Infinity for a loop). */
  endsAt: number;
  /** Estimated loudness 0..1 now (gain x distance attenuation): the tie-break after priority. */
  loudness: number;
}

export interface RequestInfo {
  cue: string;
  priority: number;
  loudness: number;
  maxInstances: number;
  cooldown: number;
}

export type Decision =
  | { action: "play"; steal: number | null; reason: "free" | "instances" | "priority" }
  | { action: "drop"; reason: "cooldown" | "quiet" | "priority" };

/** Loudness of a source: gain over the inverse-distance attenuation `ref / (ref + (d - ref))` (clamped to 1 inside `ref`). */
export function estimateLoudness(gain: number, distance: number, ref: number): number {
  return gain * (distance <= ref ? 1 : ref / distance);
}

/** Sorts victims first: lowest priority, then quietest, then oldest. */
function victimOrder(a: VoiceInfo, b: VoiceInfo): number {
  return a.priority - b.priority || a.loudness - b.loudness || a.startedAt - b.startedAt;
}

/**
 * Decision for a new request.
 * 1. Per-cue cooldown: too soon after the last start of this cue -> drop.
 * 2. Per-cue cap: at `maxInstances` the oldest instance of the cue is replaced (a retrigger), unless the request is
 *    much quieter than every instance (then it is dropped).
 * 3. Pool full: steal the best victim (lowest priority, quietest, oldest) unless it outranks the request.
 */
export function chooseVoice(
  active: readonly VoiceInfo[],
  req: RequestInfo,
  now: number,
  lastStart: number,
  maxVoices: number,
): Decision {
  if (req.cooldown > 0 && now - lastStart < req.cooldown) return { action: "drop", reason: "cooldown" };
  const same = active.filter((v) => v.cue === req.cue);
  if (same.length >= req.maxInstances) {
    const loudest = Math.max(...same.map((v) => v.loudness));
    if (req.loudness < loudest * 0.1) return { action: "drop", reason: "quiet" };
    const oldest = same.reduce((a, b) => (b.startedAt < a.startedAt ? b : a));
    return { action: "play", steal: oldest.id, reason: "instances" };
  }
  if (active.length < maxVoices) return { action: "play", steal: null, reason: "free" };
  const victim = [...active].sort(victimOrder)[0]!;
  if (victim.priority > req.priority) return { action: "drop", reason: "priority" };
  if (victim.priority === req.priority && victim.loudness > req.loudness * 2)
    return { action: "drop", reason: "quiet" };
  return { action: "play", steal: victim.id, reason: "priority" };
}

/** Distance lowpass cutoff (Hz): air absorption, duller with distance. `air` scales the strength (0 = none). */
export function distanceCutoff(distance: number, air = 1): number {
  if (air <= 0) return 20000;
  return Math.max(1100, 20000 * Math.exp((-distance * air) / 160));
}
