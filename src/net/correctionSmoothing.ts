// Render correction (v20 WP2, docs/PLAN-v20-netcode-prediction.md "Correction smoothing in Car"): when a reconciliation
// replay moves the predicted car, the physics car is exactly at the new state at once, but the DRAWN car must not jump.
// The difference between the pose drawn a moment ago and the replayed pose is kept as an offset (position and a
// rotation, world frame) that is added to the interpolated pose and fades with wall time. Pure and DOM-free: plain
// numbers, no Babylon.
//
//   drawn = offset applied to sim:   position  P = p_sim + c.pos
//                                    rotation  Q = c.rot * q_sim      (quaternion product, x y z w)
import { TUNING } from "../config/tuning";
import { TELEPORT_DISTANCE } from "./Interpolator";

export interface RenderCorrection {
  x: number;
  y: number;
  z: number;
  /** Rotation offset quaternion (x, y, z, w), unit length; identity = no offset. */
  qx: number;
  qy: number;
  qz: number;
  qw: number;
}

export function newCorrection(): RenderCorrection {
  return { x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1 };
}

export function clearCorrection(c: RenderCorrection): void {
  c.x = c.y = c.z = 0;
  c.qx = c.qy = c.qz = 0;
  c.qw = 1;
}

export function isClear(c: Readonly<RenderCorrection>): boolean {
  return c.x === 0 && c.y === 0 && c.z === 0 && c.qx === 0 && c.qy === 0 && c.qz === 0 && c.qw === 1;
}

/** The rotation offset's angle (rad, 0..pi). */
export function correctionAngle(c: Readonly<RenderCorrection>): number {
  return 2 * Math.acos(Math.min(1, Math.abs(c.qw)));
}

/** The size of the offset as a distance: the position offset, or the rotation angle times the lever, whichever is bigger. */
export function correctionSize(c: Readonly<RenderCorrection>): number {
  return Math.max(Math.hypot(c.x, c.y, c.z), correctionAngle(c) * TUNING.net.prediction.smoothing.lever);
}

/**
 * Fades the offset by `dt` seconds of wall time: halves every halfLifeS (fastHalfLifeS once it is under fastBelowM), and
 * is cleared once it is under clearBelowM. The rotation fades by slerp toward identity with the same factor.
 * `halfLifeScale` stretches both half-lives (the near cars' corrections fade slower: see TUNING.net.prediction.near).
 */
export function decayCorrection(c: RenderCorrection, dt: number, halfLifeScale = 1): void {
  if (isClear(c) || dt <= 0) return;
  const S = TUNING.net.prediction.smoothing;
  const size = correctionSize(c);
  if (size < S.clearBelowM) {
    clearCorrection(c);
    return;
  }
  const half = (size < S.fastBelowM ? S.fastHalfLifeS : S.halfLifeS) * halfLifeScale;
  const f = 0.5 ** (dt / half); // what is left of the offset
  c.x *= f;
  c.y *= f;
  c.z *= f;
  // slerp(identity, q, f) = q^f: for the unit quaternion (v sin(a/2), cos(a/2)) that is (v sin(f a/2), cos(f a/2))
  const w = Math.min(1, Math.abs(c.qw));
  const half0 = Math.acos(w); // a / 2 (>= 0)
  if (half0 < 1e-9) {
    c.qx = c.qy = c.qz = 0;
    c.qw = 1;
  } else {
    const sign = c.qw < 0 ? -1 : 1; // keep the short way round
    const k = Math.sin(f * half0) / Math.sin(half0);
    c.qx *= sign * k;
    c.qy *= sign * k;
    c.qz *= sign * k;
    c.qw = Math.cos(f * half0);
  }
  if (correctionSize(c) < S.clearBelowM) clearCorrection(c);
}

/** out = a * b (quaternions x, y, z, w). */
function mul(a: readonly number[], b: readonly number[], out: number[]): void {
  const ax = a[0]!;
  const ay = a[1]!;
  const az = a[2]!;
  const aw = a[3]!;
  const bx = b[0]!;
  const by = b[1]!;
  const bz = b[2]!;
  const bw = b[3]!;
  out[0] = aw * bx + ax * bw + ay * bz - az * by;
  out[1] = aw * by - ax * bz + ay * bw + az * bx;
  out[2] = aw * bz + ax * by - ay * bx + az * bw;
  out[3] = aw * bw - ax * bx - ay * by - az * bz;
}

const tmpA = [0, 0, 0, 1];
const tmpB = [0, 0, 0, 1];
const tmpC = [0, 0, 0, 1];

/**
 * What a replay itself moved the car by (m): the distance between the pose drawn before it and the new physics pose, less the
 * offset that was still fading (`c`, read before `correctionBetween` replaces it). The offset is part of the drawn pose, so the
 * whole distance counts an earlier correction again at every replay while it fades (the near tier replays at every snapshot).
 */
export function replayShare(c: Readonly<RenderCorrection>, drawnPos: readonly number[], simPos: readonly number[]): number {
  return Math.hypot(drawnPos[0]! - c.x - simPos[0]!, drawnPos[1]! - c.y - simPos[1]!, drawnPos[2]! - c.z - simPos[2]!);
}

/**
 * Sets `c` to the offset that turns the sim pose into the drawn pose (`drawn = c applied to sim`): what a replay that
 * moved the car from `drawn` to `sim` leaves to fade. Because `drawn` already contains whatever offset was still
 * fading, a new correction stacks on a fading one by construction. Returns false (and clears `c`) when the car was
 * teleported rather than corrected: a position offset beyond TELEPORT_DISTANCE or a rotation beyond snapAngleRad.
 */
export function correctionBetween(
  c: RenderCorrection,
  drawnPos: readonly number[],
  drawnRot: readonly number[],
  simPos: readonly number[],
  simRot: readonly number[],
): boolean {
  const dx = drawnPos[0]! - simPos[0]!;
  const dy = drawnPos[1]! - simPos[1]!;
  const dz = drawnPos[2]! - simPos[2]!;
  // offset rotation = drawn * conj(sim)
  tmpC[0] = -simRot[0]!;
  tmpC[1] = -simRot[1]!;
  tmpC[2] = -simRot[2]!;
  tmpC[3] = simRot[3]!;
  mul(drawnRot, tmpC, tmpA);
  const n = Math.hypot(tmpA[0]!, tmpA[1]!, tmpA[2]!, tmpA[3]!) || 1;
  let qx = tmpA[0]! / n;
  let qy = tmpA[1]! / n;
  let qz = tmpA[2]! / n;
  let qw = tmpA[3]! / n;
  if (qw < 0) {
    qx = -qx;
    qy = -qy;
    qz = -qz;
    qw = -qw;
  }
  const angle = 2 * Math.acos(Math.min(1, qw));
  if (Math.hypot(dx, dy, dz) > TELEPORT_DISTANCE || angle > TUNING.net.prediction.smoothing.snapAngleRad) {
    clearCorrection(c);
    return false;
  }
  c.x = dx;
  c.y = dy;
  c.z = dz;
  c.qx = qx;
  c.qy = qy;
  c.qz = qz;
  c.qw = qw;
  return true;
}

/** Adds the offset to a sim pose: `pos` += c.pos, `rot` = c.rot * rot (normalised). Both are modified in place. */
export function applyCorrection(c: Readonly<RenderCorrection>, pos: number[], rot: number[]): void {
  pos[0] = pos[0]! + c.x;
  pos[1] = pos[1]! + c.y;
  pos[2] = pos[2]! + c.z;
  if (c.qw === 1) return;
  tmpB[0] = c.qx;
  tmpB[1] = c.qy;
  tmpB[2] = c.qz;
  tmpB[3] = c.qw;
  mul(tmpB, rot, tmpA);
  const n = Math.hypot(tmpA[0]!, tmpA[1]!, tmpA[2]!, tmpA[3]!) || 1;
  rot[0] = tmpA[0]! / n;
  rot[1] = tmpA[1]! / n;
  rot[2] = tmpA[2]! / n;
  rot[3] = tmpA[3]! / n;
}
