// GroundHazards: the rear deployables that live on the road as pure data (oil slick, spike strip, proximity mine). DOM- and
// Babylon-free and deterministic: no clock, no RNG. Each tick, after the physics step, every car's four wheel contact points
// are tested against every live hazard: a disc for oil, an oriented rectangle for spikes (swept from the wheel's previous
// contact, so a fast car cannot skip the 0.6 m strip between two ticks), the car centre for a mine's trigger.
//   * oil gives a per-wheel grip multiplier (`HazardCar.oil`), fed into the vehicle for the next tick;
//   * spikes report the wheels that rolled over them for the first time (`puncture` events);
//   * a mine reports the car that triggered it (`mine` event) and is used up.
// A hazard affects its owner only after TUNING.weapons.hazards.ownerGraceS. The list is capped (oldest removed first).
// The barrier is the one physics prop (weapons/Barrier.ts); it only borrows this module's id counter.
import { TUNING } from "../config/tuning";

export type GroundHazardKind = "oil" | "spikes" | "mine";

export interface GroundHazard {
  id: number;
  kind: GroundHazardKind;
  /** Car index of the dropper (-1 = nobody). */
  owner: number;
  x: number;
  y: number;
  z: number;
  /** Heading of the dropping car (atan2(forward.x, forward.z)): the spike strip lies across it. */
  yaw: number;
  /** Disc radius (oil: full radius; the current one is oilRadiusAt), mine trigger radius. */
  radius: number;
  /** Spikes: half extent along the heading and across it, metres. */
  halfAlong: number;
  halfAcross: number;
  /** Seconds left; <= 0 = expired. */
  ttl: number;
  age: number;
  /** Spikes: cars that have crossed so far. */
  uses: number;
  /** Spikes: per car index, the bit mask of its wheels that were punctured (first contact only). */
  hits: Map<number, number>;
  /** Spikes: seconds until a used-up strip is removed, Infinity while it still has uses. */
  retireIn: number;
}

export interface SpawnSpec {
  kind: GroundHazardKind;
  owner: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

/** What the hazard pass needs of one car: its centre, its wheel contacts and a slot for the oil multipliers it writes. */
export interface HazardCar {
  index: number;
  /** A wrecked car triggers nothing. */
  wrecked: boolean;
  /** Spawn-protected (v28): oil does not grip it, spikes do not puncture it, mines do not trigger on it (absent = false). */
  protected?: boolean;
  x: number;
  y: number;
  z: number;
  /** Wheel i (0,1 front; even = left): grounded flag and the world contact point. */
  grounded: boolean[];
  wx: number[];
  wy: number[];
  wz: number[];
  /** Output: lateral grip and mu multiplier per wheel for the next tick (1 = untouched). */
  oil: [number, number, number, number];
}

/** What the hazard pass remembers about one car between ticks (part of CarState.hz): see GroundHazards.memoryOf. */
export interface HazardMemState {
  /** Oily-tyre level per wheel, 0..1. */
  oily: number[];
  /** The previous pass's wheel contacts: grounded flag and ground x / z (the swept tests start there). */
  pvOk: number[];
  pvX: number[];
  pvZ: number[];
}

export type HazardEvent =
  | { type: "puncture"; car: number; wheel: number; hazard: number; owner: number }
  | { type: "mine"; car: number; hazard: number; x: number; y: number; z: number; owner: number };

// ------------------------------------------------------------------ geometry (pure)

/** Is the point inside the disc? */
export function pointInDisc(px: number, pz: number, cx: number, cz: number, r: number): boolean {
  const dx = px - cx;
  const dz = pz - cz;
  return dx * dx + dz * dz <= r * r;
}

/** Does the segment (ax,az)-(bx,bz) come within `r` of the centre? (A disc test that cannot be tunnelled.) */
export function segmentHitsDisc(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  r: number,
): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  let t = len2 > 1e-12 ? ((cx - ax) * dx + (cz - az) * dz) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return pointInDisc(ax + dx * t, az + dz * t, cx, cz, r);
}

/** Point in an oriented rectangle: centre (cx, cz), `yaw` = heading of its along axis, half extents along / across. */
export function pointInRect(
  px: number,
  pz: number,
  cx: number,
  cz: number,
  yaw: number,
  halfAlong: number,
  halfAcross: number,
): boolean {
  const sn = Math.sin(yaw);
  const cs = Math.cos(yaw);
  const dx = px - cx;
  const dz = pz - cz;
  const along = dx * sn + dz * cs;
  const across = dx * cs - dz * sn;
  return Math.abs(along) <= halfAlong && Math.abs(across) <= halfAcross;
}

/** Does the segment a-b touch the oriented rectangle? (Slab test in the rectangle's frame.) */
export function segmentHitsRect(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  yaw: number,
  halfAlong: number,
  halfAcross: number,
): boolean {
  const sn = Math.sin(yaw);
  const cs = Math.cos(yaw);
  const a0 = (ax - cx) * sn + (az - cz) * cs;
  const c0 = (ax - cx) * cs - (az - cz) * sn;
  const a1 = (bx - cx) * sn + (bz - cz) * cs;
  const c1 = (bx - cx) * cs - (bz - cz) * sn;
  let t0 = 0;
  let t1 = 1;
  const slab = (p: number, d: number, half: number): boolean => {
    if (Math.abs(d) < 1e-12) return Math.abs(p) <= half;
    let ta = (-half - p) / d;
    let tb = (half - p) / d;
    if (ta > tb) [ta, tb] = [tb, ta];
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    return t0 <= t1;
  };
  return slab(a0, a1 - a0, halfAlong) && slab(c0, c1 - c0, halfAcross);
}

/** The grip multiplier of wheel `w` (0, 1 = front; 2, 3 = rear) inside a slick: the rear lets go first. */
export function oilGripMul(w: number): number {
  return w < 2 ? TUNING.weapons.oil.gripMulFront : TUNING.weapons.oil.gripMulRear;
}

/** Oily level 0..1 of one wheel recovered from its grip multiplier (1 = in the slick, 0 = clean). */
export function oilLevelOf(w: number, multiplier: number): number {
  const full = oilGripMul(w);
  return Math.max(0, Math.min(1, (1 - multiplier) / (1 - full)));
}

/** Mean oily level of the four wheels (0..1) and whether any wheel is in a slick right now, from a car's `oil` multipliers (pure). */
export function oilSummary(oil: readonly number[], out: { level: number; inSlick: boolean }): void {
  let sum = 0;
  let inSlick = false;
  for (let w = 0; w < 4; w++) {
    const l = oilLevelOf(w, oil[w]!);
    sum += l;
    if (l >= 0.999) inSlick = true;
  }
  out.level = sum / 4;
  out.inSlick = inSlick;
}

/** Per-wheel "oily tyres" (pure): 1 while the wheel is in a slick, then decaying to 0 over TUNING.weapons.oil.residualS. The wheel's
 *  grip multiplier is 1 - (1 - oilGripMul(w)) * level, so it stays at oilGripMul(w) inside the slick and recovers linearly afterwards. */
export class OilyTyres {
  readonly level = [0, 0, 0, 0];

  step(inSlick: readonly boolean[], dt: number): void {
    const decay = dt / Math.max(1e-6, TUNING.weapons.oil.residualS);
    for (let w = 0; w < 4; w++) this.level[w] = inSlick[w] ? 1 : Math.max(0, this.level[w]! - decay);
  }

  multiplier(w: number): number {
    const l = this.level[w]!;
    return l >= 1 ? oilGripMul(w) : l <= 0 ? 1 : 1 - (1 - oilGripMul(w)) * l;
  }

  reset(): void {
    this.level.fill(0);
  }
}

/** Current radius of an oil slick: it spreads in linearly over TUNING.weapons.oil.spreadS. */
export function oilRadiusAt(h: Pick<GroundHazard, "radius" | "age">): number {
  const s = TUNING.weapons.oil.spreadS;
  return h.radius * (s > 0 ? Math.min(1, h.age / s) : 1);
}

/** Is `car` affected by `h`? The owner is immune for ownerGraceS after the drop. */
export function hazardAffects(h: Pick<GroundHazard, "owner" | "age">, car: number): boolean {
  return !(h.owner === car && h.age < TUNING.weapons.hazards.ownerGraceS);
}

/** Is a contact at height `y` on the hazard's level? */
function sameLevel(h: GroundHazard, y: number, window: number): boolean {
  return Math.abs(y - h.y) <= window;
}

// ------------------------------------------------------------------ the list

interface PrevContacts {
  x: Float64Array;
  z: Float64Array;
  ok: Uint8Array;
}

export class GroundHazards {
  readonly list: GroundHazard[] = [];
  private nextId = 1;
  private readonly prev = new Map<number, PrevContacts>();

  /** An id for a new hazard or barrier (one id space on the wire). */
  allocId(): number {
    return this.nextId++;
  }

  /** Forgets everything (a race restart). */
  clear(): void {
    this.list.length = 0;
    this.prev.clear();
    this.oilyTyres.clear();
    this.nextId = 1;
  }

  /** Adds a hazard with the sizes of TUNING.weapons.<kind>; beyond the cap the oldest one is removed. */
  spawn(s: SpawnSpec): GroundHazard {
    const W = TUNING.weapons;
    const h: GroundHazard = {
      id: this.allocId(),
      kind: s.kind,
      owner: s.owner,
      x: s.x,
      y: s.y,
      z: s.z,
      yaw: s.yaw,
      radius: s.kind === "oil" ? W.oil.radius : s.kind === "mine" ? W.mine.triggerRadius : 0,
      halfAlong: s.kind === "spikes" ? W.spikes.width / 2 : 0,
      halfAcross: s.kind === "spikes" ? W.spikes.length / 2 : 0,
      ttl: s.kind === "oil" ? W.oil.ttl : s.kind === "spikes" ? W.spikes.ttl : W.mine.ttl,
      age: 0,
      uses: 0,
      hits: new Map(),
      retireIn: Infinity,
    };
    this.list.push(h);
    while (this.list.length > W.hazards.cap) this.list.shift();
    return h;
  }

  /** Ages every hazard by `dt` and removes the expired ones (ttl over, or a used-up strip's retire delay over). */
  step(dt: number): void {
    let w = 0;
    for (const h of this.list) {
      h.age += dt;
      h.ttl -= dt;
      h.retireIn -= dt;
      if (h.ttl <= 0 || h.retireIn <= 0) continue;
      this.list[w++] = h;
    }
    this.list.length = w;
  }

  /** Removes one hazard by id (a mine that went off). */
  remove(id: number): void {
    const i = this.list.findIndex((h) => h.id === id);
    if (i >= 0) this.list.splice(i, 1);
  }

  /**
   * Removes every hazard whose centre lies inside the disc (x, z, r) and returns how many went: a new ice hole swallows the
   * oil, spikes and mines in it (a mine sinks disarmed: no blast, no chain reaction).
   */
  removeInDisc(x: number, z: number, r: number): number {
    let w = 0;
    const n = this.list.length;
    for (const h of this.list) if (!pointInDisc(h.x, h.z, x, z, r)) this.list[w++] = h;
    this.list.length = w;
    return n - w;
  }

  private readonly slickFlags: boolean[] = [false, false, false, false];
  private readonly oilyTyres = new Map<number, OilyTyres>();

  private oilyOf(car: number): OilyTyres {
    let o = this.oilyTyres.get(car);
    if (!o) {
      o = new OilyTyres();
      this.oilyTyres.set(car, o);
    }
    return o;
  }

  /** Forgets a car's oily tyres (respawn). */
  clearOily(car: number): void {
    this.oilyTyres.get(car)?.reset();
  }

  /** What the pass remembers about one car between ticks (oily tyre levels, last wheel contacts): plain data for CarState, or undefined while the car has never been processed. */
  memoryOf(car: number): HazardMemState | undefined {
    const oily = this.oilyTyres.get(car);
    const pv = this.prev.get(car);
    if (!oily && !pv) return undefined;
    return {
      oily: oily ? [...oily.level] : [0, 0, 0, 0],
      pvOk: pv ? Array.from(pv.ok) : [0, 0, 0, 0],
      pvX: pv ? Array.from(pv.x) : [0, 0, 0, 0],
      pvZ: pv ? Array.from(pv.z) : [0, 0, 0, 0],
    };
  }

  /** Puts a car's memory back (undefined = never processed: forgotten). */
  setMemory(car: number, m: HazardMemState | undefined): void {
    if (!m) {
      this.oilyTyres.delete(car);
      this.prev.delete(car);
      return;
    }
    const oily = this.oilyOf(car);
    const pv = this.contactsOf(car);
    for (let w = 0; w < 4; w++) {
      oily.level[w] = m.oily[w]!;
      pv.ok[w] = m.pvOk[w]!;
      pv.x[w] = m.pvX[w]!;
      pv.z[w] = m.pvZ[w]!;
    }
  }

  private contactsOf(car: number): PrevContacts {
    let p = this.prev.get(car);
    if (!p) {
      p = { x: new Float64Array(4), z: new Float64Array(4), ok: new Uint8Array(4) };
      this.prev.set(car, p);
    }
    return p;
  }

  /**
   * One pass over `cars` after the physics step: writes each car's `oil` multipliers and appends the puncture / mine events
   * (mines are removed here). The wheel contact points of the previous pass make the spike test a swept one.
   * `oilOnly` (a client predicting its own car): only the oil grip and the memory are updated; no puncture, no mine
   * (those are the server's to decide), and the list is not modified.
   */
  process(cars: readonly HazardCar[], out: HazardEvent[], dt = 1 / 60, oilOnly = false): void {
    const H = TUNING.weapons.hazards;
    const W = TUNING.weapons;
    for (const c of cars) {
      c.oil[0] = c.oil[1] = c.oil[2] = c.oil[3] = 1;
      const pv = this.contactsOf(c.index);
      const slick = this.slickFlags;
      slick[0] = slick[1] = slick[2] = slick[3] = false;
      for (const h of this.list) {
        if (h.kind === "mine") continue;
        if (!hazardAffects(h, c.index) || c.protected) continue;
        if (h.kind === "oil") {
          const r = oilRadiusAt(h);
          if (r <= 0) continue;
          for (let w = 0; w < 4; w++) {
            if (!c.grounded[w] || !sameLevel(h, c.wy[w]!, H.heightWindowM)) continue;
            const inside =
              pv.ok[w] === 1 && Math.hypot(c.wx[w]! - pv.x[w]!, c.wz[w]! - pv.z[w]!) <= H.sweepMaxM
                ? segmentHitsDisc(pv.x[w]!, pv.z[w]!, c.wx[w]!, c.wz[w]!, h.x, h.z, r)
                : pointInDisc(c.wx[w]!, c.wz[w]!, h.x, h.z, r);
            if (inside) {
              slick[w] = true;
              if (oilGripMul(w) < c.oil[w]!) c.oil[w] = oilGripMul(w);
            }
          }
        } else if (!oilOnly && !c.wrecked) {
          // spikes: a car beyond the strip's use limit is not affected unless it has already started crossing
          let mask = h.hits.get(c.index);
          if (mask === undefined && h.hits.size >= W.spikes.maxCars) continue;
          for (let w = 0; w < 4; w++) {
            if (mask !== undefined && (mask & (1 << w)) !== 0) continue;
            if (!c.grounded[w] || !sameLevel(h, c.wy[w]!, H.heightWindowM)) continue;
            const swept = pv.ok[w] === 1 && Math.hypot(c.wx[w]! - pv.x[w]!, c.wz[w]! - pv.z[w]!) <= H.sweepMaxM;
            const hit = swept
              ? segmentHitsRect(pv.x[w]!, pv.z[w]!, c.wx[w]!, c.wz[w]!, h.x, h.z, h.yaw, h.halfAlong, h.halfAcross)
              : pointInRect(c.wx[w]!, c.wz[w]!, h.x, h.z, h.yaw, h.halfAlong, h.halfAcross);
            if (!hit) continue;
            if (mask === undefined) {
              mask = 0;
              h.hits.set(c.index, 0);
              h.uses = h.hits.size;
              if (h.uses >= W.spikes.maxCars && h.retireIn === Infinity) h.retireIn = W.spikes.retireDelayS;
            }
            mask |= 1 << w;
            h.hits.set(c.index, mask);
            out.push({ type: "puncture", car: c.index, wheel: w, hazard: h.id, owner: h.owner });
          }
        }
      }
      // oily tyres: a wheel that was in a slick keeps a reduced multiplier that decays back to 1 after it leaves
      const oily = this.oilyOf(c.index);
      oily.step(slick, dt);
      for (let w = 0; w < 4; w++) {
        const m = oily.multiplier(w);
        if (m < c.oil[w]!) c.oil[w] = m;
      }
    }
    // mines: the first affected car whose centre is inside the trigger radius sets it off
    for (let i = 0; i < this.list.length && !oilOnly; i++) {
      const h = this.list[i]!;
      if (h.kind !== "mine" || h.age < W.mine.armS) continue;
      for (const c of cars) {
        if (c.wrecked || c.protected || !hazardAffects(h, c.index)) continue;
        if (Math.abs(c.y - h.y) > W.mine.heightM) continue;
        if (!pointInDisc(c.x, c.z, h.x, h.z, h.radius)) continue;
        out.push({ type: "mine", car: c.index, hazard: h.id, x: h.x, y: h.y, z: h.z, owner: h.owner });
        this.list.splice(i--, 1);
        break;
      }
    }
    // remember this pass's contacts for the next swept test. A wheel in the air has no contact point: `wx` / `wz` then hold what
    // the caller's per-car entry kept from the last tick that wheel touched down, which differs between a server and a client
    // replaying the same car (an airborne or tumbling car: the entry's history is not part of the car's state). That stale
    // value is never read (the swept test needs `ok`), but it is part of CarState.hz and compared by the prediction: one
    // metre apart, it sent a replay at every snapshot (30 a second) for as long as the wheel stayed up. Zero is canonical.
    for (const c of cars) {
      const pv = this.contactsOf(c.index);
      for (let w = 0; w < 4; w++) {
        const down = c.grounded[w];
        pv.ok[w] = down ? 1 : 0;
        pv.x[w] = down ? c.wx[w]! : 0;
        pv.z[w] = down ? c.wz[w]! : 0;
      }
    }
  }
}
