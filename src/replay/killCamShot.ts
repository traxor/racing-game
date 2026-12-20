// Kill cam shot planner (v38): where the replay camera stands at a time relative to the impact. Pure maths, no Havok rays
// (a replica has no full world): the camera is lifted above the terrain and pushed out of the solid obstacles' circles.

export type ShotKind = "missile" | "shoulder" | "orbit";

export const MISSILE_CAUSES: readonly string[] = ["missile", "darts", "hornet", "tailgunner", "skyhammer"];
export const SHOULDER_CAUSES: readonly string[] = ["gatling", "ramplate", "chainshot", "grapple"];

/** Which shot a cause gets: missile chase, killer's shoulder, else a slow orbit of the victim. */
export function shotKindFor(cause: string, hasKiller: boolean): ShotKind {
  if (MISSILE_CAUSES.includes(cause)) return "missile";
  if (hasKiller && SHOULDER_CAUSES.includes(cause)) return "shoulder";
  return "orbit";
}

export interface V3 {
  x: number;
  y: number;
  z: number;
}
export interface ShotCamera {
  px: number;
  py: number;
  pz: number;
  tx: number;
  ty: number;
  tz: number;
  fov: number;
}
export interface ShotBlocker {
  x: number;
  z: number;
  /** Footprint radius (the larger of the box's half extents). */
  radius: number;
  y: number;
  height: number;
}
export interface ShotInput {
  kind: ShotKind;
  /** Seconds relative to the impact (negative before). */
  rel: number;
  victim: V3;
  /** Killer car (shoulder shot), the projectile (missile shot) and its heading (unit). */
  killer?: V3;
  proj?: V3;
  projDir?: V3;
  heightAt: (x: number, z: number) => number;
  blockers: readonly ShotBlocker[];
}

export const SHOT = {
  chaseBehindM: 7,
  chaseUpM: 2,
  chaseS: 1.0,
  wideM: 9,
  wideUpM: 1.6,
  shoulderBackM: 4.5,
  shoulderUpM: 2.2,
  orbitM: 14,
  orbitUpM: 4,
  orbitRadPerS: 0.5,
  minAboveGroundM: 1.2,
  fov: 0.9,
  wideFov: 0.75,
};

/** Pushes (x,z) out of any blocker circle it is inside at height y; returns how many pushes were needed. */
export function pushOut(p: V3, blockers: readonly ShotBlocker[]): number {
  let n = 0;
  for (const b of blockers) {
    if (p.y > b.y + b.height + 0.5) continue;
    const dx = p.x - b.x;
    const dz = p.z - b.z;
    const d = Math.hypot(dx, dz);
    const r = b.radius + 0.6;
    if (d >= r) continue;
    n++;
    if (d < 1e-6) p.x += r;
    else {
      p.x = b.x + (dx / d) * r;
      p.z = b.z + (dz / d) * r;
    }
  }
  return n;
}

// scratch vectors: planShot runs every playback frame and allocates nothing
const NORM: V3 = { x: 0, y: 0, z: 1 };
const POS: V3 = { x: 0, y: 0, z: 0 };
const norm = (x: number, y: number, z: number): V3 => {
  const l = Math.hypot(x, y, z);
  if (l < 1e-6) {
    NORM.x = 0;
    NORM.y = 0;
    NORM.z = 1;
  } else {
    NORM.x = x / l;
    NORM.y = y / l;
    NORM.z = z / l;
  }
  return NORM;
};

/** The missile chase ends this long before the impact (then the low wide shot takes the hit). */
export const CHASE_END_S = 0.15;
/** Is the chase shot on at `rel` seconds from the impact? It lasts `SHOT.chaseS` seconds, ending `CHASE_END_S` before the hit. */
export function inChase(kind: ShotKind, hasProjectile: boolean, rel: number): boolean {
  return kind === "missile" && hasProjectile && rel < -CHASE_END_S && rel >= -(SHOT.chaseS + CHASE_END_S);
}

/** The camera at `s.rel`. `blocked` (out) counts blocker pushes, for the caller's fall-back to the orbit. */
export function planShot(s: ShotInput, out: ShotCamera, stats?: { blocked: number }): ShotCamera {
  const v = s.victim;
  const p = POS;
  p.x = 0;
  p.y = 0;
  p.z = 0;
  let tx = v.x;
  let ty = v.y + 0.6;
  let tz = v.z;
  let fov = SHOT.fov;
  if (s.proj && inChase(s.kind, true, s.rel)) {
    const d = s.projDir ?? norm(v.x - s.proj.x, v.y - s.proj.y, v.z - s.proj.z);
    p.x = s.proj.x - d.x * SHOT.chaseBehindM;
    p.y = s.proj.y - d.y * SHOT.chaseBehindM + SHOT.chaseUpM;
    p.z = s.proj.z - d.z * SHOT.chaseBehindM;
    tx = s.proj.x + d.x * 12;
    ty = s.proj.y + d.y * 12;
    tz = s.proj.z + d.z * 12;
  } else if (s.kind === "missile") {
    const d = s.projDir ?? (s.proj ? norm(v.x - s.proj.x, 0, v.z - s.proj.z) : norm(0, 0, 0));
    // a low wide shot from the side the missile came from
    p.x = v.x - d.x * SHOT.wideM * 0.7 - d.z * SHOT.wideM * 0.7;
    p.z = v.z - d.z * SHOT.wideM * 0.7 + d.x * SHOT.wideM * 0.7;
    p.y = v.y + SHOT.wideUpM;
    fov = SHOT.wideFov;
  } else if (s.kind === "shoulder" && s.killer) {
    const d = norm(v.x - s.killer.x, 0, v.z - s.killer.z);
    p.x = s.killer.x - d.x * SHOT.shoulderBackM - d.z * 1.2;
    p.z = s.killer.z - d.z * SHOT.shoulderBackM + d.x * 1.2;
    p.y = s.killer.y + SHOT.shoulderUpM;
  } else {
    const a = s.rel * SHOT.orbitRadPerS;
    p.x = v.x + Math.cos(a) * SHOT.orbitM;
    p.z = v.z + Math.sin(a) * SHOT.orbitM;
    p.y = v.y + SHOT.orbitUpM;
    fov = SHOT.wideFov;
  }
  const blocked = pushOut(p, s.blockers);
  const floor = s.heightAt(p.x, p.z) + SHOT.minAboveGroundM;
  if (p.y < floor) p.y = floor;
  if (stats) stats.blocked = blocked;
  out.px = p.x;
  out.py = p.y;
  out.pz = p.z;
  out.tx = tx;
  out.ty = ty;
  out.tz = tz;
  out.fov = fov;
  return out;
}
