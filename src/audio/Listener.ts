// The Web Audio listener follows the active camera. Browser only. Also keeps the listener state in plain numbers
// (position, velocity) so the effect player can cull by distance and compute Doppler without reading AudioParams.

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface ListenerState {
  position: Vec3Like;
  velocity: Vec3Like;
  forward: Vec3Like;
}

const states = new WeakMap<BaseAudioContext, ListenerState>();

/** The last state given to `updateListener` for this context (origin until the first call). */
export function listenerState(ctx: BaseAudioContext): ListenerState {
  let s = states.get(ctx);
  if (!s) {
    s = { position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, forward: { x: 0, y: 0, z: 1 } };
    states.set(ctx, s);
  }
  return s;
}

/**
 * Call once per rendered frame with the camera position, forward and up vectors (Babylon's left-handed world: the
 * panner maths only needs the three vectors to be in the same space as the emitters, which they are).
 */
export function updateListener(
  ctx: BaseAudioContext,
  position: Vec3Like,
  forward: Vec3Like,
  up: Vec3Like,
  velocity?: Vec3Like,
): void {
  const s = listenerState(ctx);
  s.position.x = position.x;
  s.position.y = position.y;
  s.position.z = position.z;
  s.forward.x = forward.x;
  s.forward.y = forward.y;
  s.forward.z = forward.z;
  if (velocity) {
    s.velocity.x = velocity.x;
    s.velocity.y = velocity.y;
    s.velocity.z = velocity.z;
  }
  const l = ctx.listener;
  if (l.positionX !== undefined) {
    l.positionX.value = position.x;
    l.positionY.value = position.y;
    l.positionZ.value = position.z;
    l.forwardX.value = forward.x;
    l.forwardY.value = forward.y;
    l.forwardZ.value = forward.z;
    l.upX.value = up.x;
    l.upY.value = up.y;
    l.upZ.value = up.z;
  } else {
    // older Safari: the deprecated setters
    const legacy = l as unknown as {
      setPosition(x: number, y: number, z: number): void;
      setOrientation(fx: number, fy: number, fz: number, ux: number, uy: number, uz: number): void;
    };
    legacy.setPosition(position.x, position.y, position.z);
    legacy.setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
  }
}

/**
 * Doppler playback-rate factor (Web Audio removed the panner's Doppler, so the player applies it by hand):
 * > 1 when source and listener close in. Clamped to 0.7..1.4 so a fast flyby never goes cartoonish.
 */
export function dopplerRatio(
  listenerPos: Vec3Like,
  listenerVel: Vec3Like,
  sourcePos: Vec3Like,
  sourceVel: Vec3Like,
  speedOfSound = 343,
): number {
  const dx = listenerPos.x - sourcePos.x;
  const dy = listenerPos.y - sourcePos.y;
  const dz = listenerPos.z - sourcePos.z;
  const d = Math.hypot(dx, dy, dz);
  if (d < 1e-3) return 1;
  // vl: listener speed toward the source; vs: source speed toward the listener (both positive when closing in)
  const vl = -(listenerVel.x * dx + listenerVel.y * dy + listenerVel.z * dz) / d;
  const vs = (sourceVel.x * dx + sourceVel.y * dy + sourceVel.z * dz) / d;
  const c = speedOfSound;
  const ratio = (c + vl) / (c - vs);
  return Math.min(1.4, Math.max(0.7, ratio));
}
