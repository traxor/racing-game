// Concealment (v23 "Tether & Shadow", system B): volumes that hide things. Pure data like race/GroundHazards.ts: a fixed pool
// of spheres (the smoke clouds), each with an owner, a centre that drifts with a small decaying velocity, a radius that
// grows then holds and a density that holds then thins over its life. DOM- and Babylon-free, deterministic (no clock, no
// RNG) and allocation-free after construction: every query takes plain numbers.
//
// One query module so that everything agrees: the weapons (locks, homing missiles, the gatling's line of sight), the bots
// (their locks and what they see of other cars) and the presentation (the veil over the camera, the minimap, the
// nametags) all ask `densityAt` / `segmentOcclusion` / `hides` here.
//   * densityAt(p): 0..1 at a point (inside a sphere: the cloud's age density times a soft edge).
//   * segmentOcclusion(a, b): 0..1, how much smoke lies on the way: 1 - exp(-optical depth), the depth being the chord of
//     every sphere the segment crosses over `TUNING.weapons.smoke.opticalLenM` times that sphere's density.
//   * isHidden(p): a point inside enough smoke (density >= hiddenDensity), e.g. a car in the cloud.
//   * hides(a, b): "can `a` not see / lock `b`": b is hidden, or the way to it is occluded past lockOcclusion.
//
// ONLINE (v23 WP5): the clouds are server state. The snapshot's `smoke` list (net/smokeNet.ts) is complete each time; a replica
// calls `syncReplica` with it (new serials spawn at the server's age, serials that are gone are dropped, the rest keep drifting
// here), so its veil, minimap and nametags match the server's locks. A predicted burst of the own car is a volume with a NEGATIVE
// id (`markPredicted`): the sync leaves it alone until the session adopts the server's volume into it (`adopt`) or drops it.
import { TUNING } from "../config/tuning";

/** One cloud. Plain data, reused (the pool never grows). */
export interface SmokeVolume {
  active: boolean;
  /** Spawn serial (> 0; the server's own, replicated); a negative id = a replica's predicted burst not yet confirmed. */
  id: number;
  /** Car index of the dropper (-1 = nobody). */
  owner: number;
  x: number;
  y: number;
  z: number;
  /** Horizontal drift (m/s), decaying. */
  vx: number;
  vz: number;
  /** Seconds since it was dropped, and its life. */
  age: number;
  ttl: number;
  /** Full radius (m) once grown. */
  r1: number;
  /** A burst (tap) or a trail puff (hold): only the look differs. */
  puff: boolean;
}

/** One volume of a replicated list (net/smokeNet.ts decodes the wire form into it). */
export interface ReplicaSmoke {
  id: number;
  owner: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  age: number;
  ttl: number;
  r1: number;
  puff: boolean;
}

/** The query the weapons and bots take (a `Concealment`, or a fake in unit checks). */
export interface Veil {
  /** Can an observer at a not see / lock a point at b? */
  hides(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean;
}

/** Density multiplier over a cloud's life: 1 until `thinFrom` of the life, then down to 0 at the end. */
export function densityOfAge(age: number, ttl: number): number {
  const S = TUNING.weapons.smoke;
  if (age < 0 || age >= ttl) return 0;
  const thinAt = ttl * S.thinFrom;
  if (age <= thinAt) return 1;
  return 1 - (age - thinAt) / (ttl - thinAt);
}

/** Radius over a cloud's life: `startFrac` of the full radius at the drop, full after `growS`. */
export function radiusOfAge(age: number, r1: number): number {
  const S = TUNING.weapons.smoke;
  const k = Math.min(1, Math.max(0, age / S.growS));
  const e = 1 - (1 - k) * (1 - k); // fast first, then settles
  return r1 * (S.startFrac + (1 - S.startFrac) * e);
}

export class Concealment implements Veil {
  readonly list: SmokeVolume[];
  /** Live volumes (a cheap early-out for every query). */
  count = 0;
  /** Spawn counter (tests, effects: a new cloud shows up when it changes). */
  spawned = 0;
  /** Replica: serials of predicted bursts (negative), counting down. */
  private predSerial = 0;
  private readonly seen = new Set<number>();

  constructor(capacity: number = TUNING.weapons.smoke.capacity) {
    this.list = Array.from({ length: capacity }, () => ({
      active: false,
      id: 0,
      owner: -1,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vz: 0,
      age: 0,
      ttl: 0,
      r1: 0,
      puff: false,
    }));
  }

  /** Recounts the active volumes (after a caller cleared some by hand: the tutorial's attempt reset). */
  recount(): void {
    let n = 0;
    for (const v of this.list) if (v.active) n++;
    this.count = n;
  }

  /** Drops everything (a race restart). */
  clear(): void {
    for (const v of this.list) v.active = false;
    this.count = 0;
    this.spawned = 0;
    this.predSerial = 0;
  }

  /**
   * Drops a cloud. A full pool recycles the oldest volume (most aged) first. `age` > 0 = a cloud that is already that old
   * (a replica joining late). Returns the volume (valid until it expires: do not keep it).
   */
  spawn(
    owner: number,
    x: number,
    y: number,
    z: number,
    vx: number,
    vz: number,
    radius: number,
    ttl: number,
    puff = false,
    age = 0,
    id = 0,
  ): SmokeVolume {
    let slot: SmokeVolume | null = null;
    let oldest: SmokeVolume | null = null;
    for (const v of this.list) {
      if (!v.active) {
        slot = v;
        break;
      }
      if (oldest === null || v.age / v.ttl > oldest.age / oldest.ttl) oldest = v;
    }
    const v = slot ?? oldest!;
    if (slot !== null) this.count++;
    v.active = true;
    v.id = id !== 0 ? id : this.spawned + 1;
    v.owner = owner;
    v.x = x;
    v.y = y;
    v.z = z;
    v.vx = vx;
    v.vz = vz;
    v.age = age;
    v.ttl = ttl;
    v.r1 = radius;
    v.puff = puff;
    this.spawned++;
    return v;
  }

  /** Replica: marks a freshly spawned volume as a predicted burst (a negative id); returns the id. */
  markPredicted(v: SmokeVolume): number {
    v.id = --this.predSerial;
    return v.id;
  }

  /** Replica: is the volume that was marked `id` still the same predicted burst (not expired, not recycled)? */
  predictedLive(v: SmokeVolume, id: number): boolean {
    return v.active && v.id === id;
  }

  /** Replica: the predicted burst `v` is the server's volume `s`: it takes the server's id and state (no new spawn, no look change). */
  adopt(v: SmokeVolume, s: Readonly<ReplicaSmoke>): void {
    v.id = s.id;
    v.owner = s.owner;
    v.x = s.x;
    v.y = s.y;
    v.z = s.z;
    v.vx = s.vx;
    v.vz = s.vz;
    v.age = s.age;
    v.ttl = s.ttl;
    v.r1 = s.r1;
  }

  /**
   * Replica: mirrors the server's list. Volumes whose serial is not in `list` are dropped (predicted ones, negative ids, are left
   * to the caller), serials this pool lacks are spawned at the server's age, the rest keep drifting here (a volume whose age is
   * more than `resyncS` off the server's is put back to its state). `taken`: ids the caller adopts into a predicted burst
   * (they are not spawned). Returns how many volumes were spawned.
   */
  syncReplica(list: readonly ReplicaSmoke[], taken?: ReadonlySet<number>, resyncS = 0.5): number {
    const seen = this.seen;
    seen.clear();
    for (const s of list) seen.add(s.id);
    for (const v of this.list) {
      if (!v.active || v.id <= 0 || seen.has(v.id)) continue;
      v.active = false;
      this.count--;
    }
    let spawned = 0;
    for (const s of list) {
      const have = this.list.find((v) => v.active && v.id === s.id);
      if (have) {
        if (Math.abs(have.age - s.age) > resyncS) {
          have.age = s.age;
          have.x = s.x;
          have.y = s.y;
          have.z = s.z;
          have.vx = s.vx;
          have.vz = s.vz;
        }
        continue;
      }
      if (taken?.has(s.id)) continue;
      this.spawn(s.owner, s.x, s.y, s.z, s.vx, s.vz, s.r1, s.ttl, s.puff, s.age, s.id);
      spawned++;
    }
    return spawned;
  }

  /** Ages and drifts every volume by `dt`; expired ones return to the pool. */
  step(dt: number): void {
    if (this.count === 0) return;
    const damp = Math.exp(-TUNING.weapons.smoke.driftDamping * dt);
    let live = 0;
    for (const v of this.list) {
      if (!v.active) continue;
      v.age += dt;
      if (v.age >= v.ttl) {
        v.active = false;
        continue;
      }
      v.x += v.vx * dt;
      v.z += v.vz * dt;
      v.vx *= damp;
      v.vz *= damp;
      live++;
    }
    this.count = live;
  }

  /**
   * Smoke density 0..1 at a point: the densest cloud over it (a soft edge: full in the core, 0 at the rim). `skipOwner` /
   * `skipUnder`: ignore the clouds of that car index younger than `skipUnder` seconds (the screen veil: your own fresh cloud
   * does not veil the forward view, see effects/SmokeVeil.ts); the defaults skip nothing.
   */
  densityAt(x: number, y: number, z: number, skipOwner = -2, skipUnder = 0): number {
    if (this.count === 0) return 0;
    let best = 0;
    for (const v of this.list) {
      if (!v.active || (v.owner === skipOwner && v.age < skipUnder)) continue;
      const r = radiusOfAge(v.age, v.r1);
      const dx = x - v.x;
      const dy = y - v.y;
      const dz = z - v.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= r * r) continue;
      // 1 in the inner half, falling smoothly to 0 at the rim (so a car at the edge is not hidden)
      const q = Math.sqrt(d2) / r;
      const edge = q <= 0.5 ? 1 : 1 - (q - 0.5) * 2;
      const dens = densityOfAge(v.age, v.ttl) * edge * edge * (3 - 2 * edge);
      if (dens > best) best = dens;
    }
    return best;
  }

  /** Is the point inside enough smoke to be unseen (density >= TUNING.weapons.smoke.hiddenDensity)? */
  isHidden(x: number, y: number, z: number): boolean {
    return this.densityAt(x, y, z) >= TUNING.weapons.smoke.hiddenDensity;
  }

  /**
   * How much smoke lies between a and b, 0..1: 1 - exp(-sum of density x chord / opticalLenM) over the spheres the
   * segment crosses (analytic: the chord of the segment inside each sphere at its current radius). `skipOwner` / `skipUnder`
   * as for `densityAt`.
   */
  segmentOcclusion(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    skipOwner = -2,
    skipUnder = 0,
  ): number {
    if (this.count === 0) return 0;
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const len2 = dx * dx + dy * dy + dz * dz;
    if (len2 < 1e-9) return 0;
    const len = Math.sqrt(len2);
    let tau = 0;
    for (const v of this.list) {
      if (!v.active || (v.owner === skipOwner && v.age < skipUnder)) continue;
      const r = radiusOfAge(v.age, v.r1);
      const ox = ax - v.x;
      const oy = ay - v.y;
      const oz = az - v.z;
      // |o + t d|^2 = r^2 for t in [0, 1]
      const bq = ox * dx + oy * dy + oz * dz;
      const c = ox * ox + oy * oy + oz * oz - r * r;
      const disc = bq * bq - len2 * c;
      if (disc <= 0) continue;
      const sq = Math.sqrt(disc);
      let t0 = (-bq - sq) / len2;
      let t1 = (-bq + sq) / len2;
      if (t1 <= 0 || t0 >= 1) continue;
      if (t0 < 0) t0 = 0;
      if (t1 > 1) t1 = 1;
      // the mean density along a chord of a soft-edged sphere is below the core's: 0.75 of the age density
      tau += densityOfAge(v.age, v.ttl) * 0.75 * (t1 - t0) * len;
    }
    if (tau <= 0) return 0;
    return 1 - Math.exp(-tau / TUNING.weapons.smoke.opticalLenM);
  }

  /** Can an observer at a not see / lock b: b sits in smoke, or the way to it is occluded past `lockOcclusion`. */
  hides(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    if (this.count === 0) return false;
    if (this.isHidden(bx, by, bz)) return true;
    return this.segmentOcclusion(ax, ay, az, bx, by, bz) >= TUNING.weapons.smoke.lockOcclusion;
  }

  /** True when `p` lies inside any live volume at all (a trail puff or a burst), whatever its density. */
  inside(x: number, y: number, z: number): boolean {
    if (this.count === 0) return false;
    for (const v of this.list) {
      if (!v.active) continue;
      const r = radiusOfAge(v.age, v.r1);
      const dx = x - v.x;
      const dy = y - v.y;
      const dz = z - v.z;
      if (dx * dx + dy * dy + dz * dz < r * r) return true;
    }
    return false;
  }
}

/** Planar-plus-height position the queries read off a car-like thing (`y` is optional in the lock contract). */
export function yOf(p: { readonly y?: number }): number {
  return p.y ?? 0;
}
