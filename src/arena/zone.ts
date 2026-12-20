// The Last car standing safe zone (v0.61.0, docs/PLAN-v40-battle-arena.md "Endgame zone"): a circle round the middle of the arena that
// holds the whole floor until `startS`, then closes in to `endR` over `shrinkS`. A car outside it loses health every second. Pure and
// DOM-free: the session applies the damage, the HUD draws the ring, the bots read the same state. Arena only; KO races have a clock.
import { TUNING } from "../config/tuning";

export type ZonePhase = "idle" | "warning" | "closing" | "closed";

export interface ZoneState {
  phase: ZonePhase;
  cx: number;
  cz: number;
  /** The safe radius now (m). */
  r: number;
  /** Seconds until the zone starts closing (0 once it has). */
  untilStartS: number;
  /** Seconds until it is as small as it gets (0 once it is). */
  untilClosedS: number;
}

export interface ZoneParams {
  startS: number;
  warnS: number;
  shrinkS: number;
  startR: number;
  endR: number;
  dps: number;
}

/** The safe radius `tS` seconds into the match (linear shrink). */
export function zoneRadius(tS: number, p: ZoneParams = TUNING.arena.zone): number {
  if (tS <= p.startS) return p.startR;
  if (tS >= p.startS + p.shrinkS) return p.endR;
  return p.startR + ((p.endR - p.startR) * (tS - p.startS)) / p.shrinkS;
}

/** The zone `tS` seconds into the match, centred on (cx, cz). */
export function zoneAt(tS: number, cx: number, cz: number, p: ZoneParams = TUNING.arena.zone): ZoneState {
  const closeAt = p.startS + p.shrinkS;
  const phase: ZonePhase =
    tS >= closeAt ? "closed" : tS >= p.startS ? "closing" : tS >= p.startS - p.warnS ? "warning" : "idle";
  return {
    phase,
    cx,
    cz,
    r: zoneRadius(tS, p),
    untilStartS: Math.max(0, p.startS - tS),
    untilClosedS: Math.max(0, closeAt - tS),
  };
}

/** Metres the point (x, z) is outside the zone (negative: inside). */
export function outsideBy(z: Pick<ZoneState, "cx" | "cz" | "r">, x: number, zz: number): number {
  return Math.hypot(x - z.cx, zz - z.cz) - z.r;
}

/** Health a car outside the zone loses in `dt` seconds (before the arena's damage scale). Nothing before the zone has started. */
export function zoneDamage(
  z: Pick<ZoneState, "phase">,
  outside: boolean,
  dt: number,
  p: ZoneParams = TUNING.arena.zone,
): number {
  if (!outside || z.phase === "idle" || z.phase === "warning") return 0;
  return p.dps * dt;
}

/** A point `inset` metres inside the zone on the line from (x, z) to the centre (the centre itself when the zone is that small). */
export function zoneRetreatPoint(
  z: Pick<ZoneState, "cx" | "cz">,
  r: number,
  x: number,
  zz: number,
  inset: number,
  out: { x: number; z: number },
): { x: number; z: number } {
  const dx = x - z.cx;
  const dz = zz - z.cz;
  const d = Math.hypot(dx, dz);
  const want = Math.max(0, r - inset);
  if (d < 1e-6 || d <= want) {
    out.x = x;
    out.z = zz;
  } else {
    out.x = z.cx + (dx / d) * want;
    out.z = z.cz + (dz / d) * want;
  }
  return out;
}

/** The HUD words of the zone for the viewed car: null when there is nothing to say. `outsideM` > 0: the car is outside the safe circle. */
export function zoneWarningText(z: ZoneState, outsideM: number): { text: string; urgent: boolean } | null {
  if (z.phase === "idle") return null;
  if (z.phase === "warning") return { text: `ZONE CLOSING IN ${Math.ceil(z.untilStartS)}`, urgent: false };
  if (outsideM > 0) return { text: "OUTSIDE THE ZONE", urgent: true };
  if (z.phase === "closing") return { text: `ZONE CLOSING ${Math.ceil(z.untilClosedS)}s`, urgent: false };
  return null;
}
