// Gamepad rumble: how a game event becomes a pulse or a channel level (v41 WP3). Pure; every number is TUNING.input.rumble.
// Crash and landing thresholds are the audio's (`impactCue` / `landingCue`), so what you hear is what you feel.
import { TUNING } from "../config/tuning";
import { impactCue, landingCue } from "../audio/mixLogic";
import type { RumbleKind } from "./rumbleMix";

const E = TUNING.input.rumble.events;
const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

export interface PulseSpec {
  kind: RumbleKind;
  strength: number;
}

/** A hit on the own car: strong by the HP it cost (shield-absorbed HP counts half); null for a crash (the impact detector owns it)
 *  and for an immune hit. A wrecking hit is a wreck pulse. */
export function damagePulse(
  lost: number,
  absorbed: number,
  kind: string,
  wrecked: boolean,
  immune: boolean,
): PulseSpec | null {
  if (wrecked && !immune) return { kind: "wreck", strength: 1 };
  if (immune || kind === "crash") return null;
  const size = Math.max(0, lost) + E.shieldFactor * Math.max(0, absorbed);
  if (size <= 0) return null;
  const strength = clamp01(E.damageMin + (1 - E.damageMin) * (size / E.damageFullHp));
  if (kind === "spikes") return { kind: "spikes", strength };
  if (kind === "bullet") return { kind: "bullet", strength: Math.min(strength, 0.6) };
  return { kind: "hit", strength };
}

/** A crash of size `dv` (m/s): the audio's three classes, then the size inside the class. */
export function crashPulse(dv: number): PulseSpec {
  const cue = impactCue(dv);
  const base = cue === "impactSmall" ? 0.3 : cue === "impactMedium" ? 0.6 : 0.85;
  const top = cue === "impactSmall" ? 0.25 : cue === "impactMedium" ? 0.25 : 0.15;
  const lo = cue === "impactSmall" ? 0 : cue === "impactMedium" ? 6 : 11;
  const hi = cue === "impactSmall" ? 6 : cue === "impactMedium" ? 11 : 20;
  return { kind: "crash", strength: clamp01(base + top * clamp01((dv - lo) / (hi - lo))) };
}

/** A landing at downward speed `vy` (m/s); null below the audio's threshold. */
export function landingPulse(vy: number): PulseSpec | null {
  const cue = landingCue(vy);
  if (!cue) return null;
  return { kind: "landing", strength: clamp01(0.3 + 0.7 * (vy / E.landingFullVy)) };
}

/** A blast `distM` from the view car; null when out of reach. */
export function blastPulse(distM: number, scale: number): PulseSpec | null {
  const reach = E.blastReachM * Math.max(0.2, scale);
  const f = clamp01(1 - distM / reach);
  const strength = f * Math.sqrt(f);
  return strength < E.blastMin ? null : { kind: "blast", strength };
}

export function scrapeLevel(inContact: boolean, speedMs: number, wrecked: boolean): number {
  return inContact && !wrecked && speedMs > E.scrapeMinSpeed ? clamp01(speedMs / 25) : 0;
}

/** Rough road: the share of grounded wheels off the road times speed; ice and a wreck give none. */
export function surfaceLevel(offShare: number, speedMs: number, onIce: boolean, wrecked: boolean): number {
  if (onIce || wrecked) return 0;
  return clamp01(offShare) * clamp01(speedMs / E.surfaceFullSpeed);
}

export function gatlingLevel(firing: boolean, heat: number): number {
  return firing ? 0.4 + 0.6 * clamp01(heat) : 0;
}

export function boostLevel(boosting: boolean, wrecked: boolean): number {
  return boosting && !wrecked ? 1 : 0;
}

/** The inbound warning: a Skyhammer (`above`) at full level, a missile lock weaker and rising as it closes; a safe one nothing. */
export function incomingLevel(t: { side: string; distance: number; safe?: boolean } | null, rangeM: number): number {
  if (!t || t.safe) return 0;
  if (t.side === "above") return 1;
  return E.lockScale * (0.5 + 0.5 * clamp01(1 - t.distance / Math.max(1, rangeM)));
}
