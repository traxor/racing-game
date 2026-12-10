// IceHoles: breakable ice as pure sim data (docs/PLAN-v8-snow.md WP2b), like race/GroundHazards.ts. DOM- and Babylon-free,
// deterministic (the only randomness is the session RNG passed in, used once per hole for the freeze jitter).
//
// A hole is born at a sim tick and goes through phases, all derived from the tick (nothing is stepped, so a replica that
// knows the hole's fields computes the same radius from the snapshot's tick):
//   crack     (TUNING.ice.holes.crackS)   radial cracks spread, the ice still holds (physical radius 0);
//   open      (openHoldFrac * freezeS)    water at the full radius r0;
//   freezing  (the rest of freezeS)       the radius shrinks from the rim inward, (1 - u)^2: the last metre closes slowest;
//   closed                                radius 0; a scar stays for `scarS` seconds (look only).
// freezeS counts from the moment the hole opens and lies in [freezeMinS, freezeMaxS]. A hole whose r0 is 0 (the Hornet) is
// a crack decal only: no physics, no cap. The cap (maxHoles live holes) fast-forwards the oldest to closed over fastCloseS.
import { TUNING } from "../config/tuning";
import type { TrackLayout } from "../track/TrackLayout";

/** Which blast makes the hole (radius per kind: TUNING.ice.holes.radius). */
export type IceBlastKind = "missile" | "mine" | "rocket" | "hornet";

export interface IceHole {
  id: number;
  x: number;
  z: number;
  /** Full radius, metres (0 = a crack decal only). */
  r0: number;
  /** Sim tick the blast happened. */
  born: number;
  /** Seconds from the opening (born + crackS) until it is closed. */
  freezeS: number;
  /** Car index of the player whose weapon made it (-1 = nobody). */
  owner: number;
  /** Tick at which the cap forced it to close fast, or -1. */
  ff: number;
}

export type IceHolePhase = "crack" | "open" | "freezing" | "closed";

const DT = (): number => TUNING.sim.fixedDt;

/** Seconds since the blast at (fractional) tick `tick`. */
export function holeAge(h: Pick<IceHole, "born">, tick: number): number {
  return (tick - h.born) * DT();
}

/** The unforced radius at age `age` (seconds): 0 in the crack phase, r0 while open, then (1 - u)^2 * r0 over the freezing time. */
function naturalRadius(h: Pick<IceHole, "r0" | "freezeS">, age: number): number {
  const H = TUNING.ice.holes;
  const t = age - H.crackS;
  if (t < 0 || h.r0 <= 0) return 0;
  const hold = H.openHoldFrac * h.freezeS;
  if (t < hold) return h.r0;
  const span = h.freezeS - hold;
  if (t >= h.freezeS || span <= 0) return 0;
  const u = (t - hold) / span;
  return h.r0 * (1 - u) * (1 - u);
}

/** Current physical radius at `tick` (0 while cracking, 0 once closed). Monotonic non-increasing after the opening. */
export function holeRadius(h: IceHole, tick: number): number {
  const age = holeAge(h, tick);
  const r = naturalRadius(h, age);
  if (h.ff < 0 || r <= 0) return r;
  const fAge = (h.ff - h.born) * DT();
  const rf = naturalRadius(h, fAge);
  const left = 1 - (age - fAge) / TUNING.ice.holes.fastCloseS;
  return Math.max(0, Math.min(r, rf * (left < 0 ? 0 : left)));
}

/** Age (seconds) at which the hole is closed for good. */
export function holeEndAge(h: IceHole): number {
  const H = TUNING.ice.holes;
  if (h.r0 <= 0) return H.crackS;
  const natural = H.crackS + h.freezeS;
  if (h.ff < 0) return natural;
  return Math.min(natural, (h.ff - h.born) * DT() + H.fastCloseS);
}

/** Is the hole still a live one (cracking, open or freezing; decals are never live)? */
export function holeLive(h: IceHole, tick: number): boolean {
  return h.r0 > 0 && holeAge(h, tick) < holeEndAge(h);
}

export function holePhase(h: IceHole, tick: number): IceHolePhase {
  const H = TUNING.ice.holes;
  const age = holeAge(h, tick);
  if (age < H.crackS) return "crack";
  if (age >= holeEndAge(h)) return "closed";
  return holeRadius(h, tick) >= h.r0 - 1e-9 ? "open" : "freezing";
}

/** What the ice shaders and effects draw for one hole. `phase`: 0..1 crack progress, 1 open, 1..2 freezing (1 + progress),
 *  2.. a scar (2 + age since closed / scarS; 3 = gone). `radius`: the hole's radius (cracks and scars: the size of the patch). */
export interface HoleLook {
  x: number;
  z: number;
  radius: number;
  phase: number;
}

export function holeLook(h: IceHole, tick: number, out: HoleLook): HoleLook {
  const H = TUNING.ice.holes;
  const age = holeAge(h, tick);
  const size = h.r0 > 0 ? h.r0 : H.decalRadius;
  out.x = h.x;
  out.z = h.z;
  if (age < H.crackS) {
    out.radius = size;
    out.phase = Math.max(0, age) / H.crackS;
    return out;
  }
  const end = holeEndAge(h);
  if (age >= end) {
    out.radius = size;
    out.phase = 2 + (age - end) / H.scarS;
    return out;
  }
  const r = holeRadius(h, tick);
  out.radius = r;
  const hold = H.openHoldFrac * h.freezeS;
  const span = end - H.crackS - hold;
  out.phase = r >= h.r0 - 1e-9 ? 1 : 1 + Math.min(1, Math.max(0, span > 0 ? (age - H.crackS - hold) / span : 1));
  return out;
}

/** Slots of the ice shaders' hole array: live holes (maxHoles) plus the newest scars. */
export const ICE_HOLE_SLOTS = 16;
/** Floats per slot of the packed shader data: [x, z, radius, phase] then [r0, seed, 0, 0]. */
export const ICE_HOLE_STRIDE = 8;

/**
 * Packs the holes for the ice shaders (pure): live holes first, then the newest closed ones as scars, into `out`
 * (ICE_HOLE_SLOTS * ICE_HOLE_STRIDE floats; unused slots get radius 0). Returns the number of slots used.
 */
export function packIceHoles(list: readonly IceHole[], tick: number, out: Float32Array): number {
  out.fill(0);
  const look: HoleLook = { x: 0, z: 0, radius: 0, phase: 0 };
  let n = 0;
  const put = (h: IceHole): void => {
    holeLook(h, tick, look);
    const k = n * ICE_HOLE_STRIDE;
    out[k] = look.x;
    out[k + 1] = look.z;
    out[k + 2] = look.radius;
    out[k + 3] = look.phase;
    out[k + 4] = h.r0 > 0 ? h.r0 : TUNING.ice.holes.decalRadius;
    out[k + 5] = (h.id * 0.6180339) % 1;
    n++;
  };
  for (const h of list) {
    if (n >= ICE_HOLE_SLOTS) break;
    if (h.r0 > 0 && holeAge(h, tick) < holeEndAge(h)) put(h);
  }
  // scars (and the decals): newest first, never beyond the slots
  const scars: IceHole[] = [];
  for (const h of list) {
    const gone = holeAge(h, tick) - holeEndAge(h) > TUNING.ice.holes.scarS;
    if ((h.r0 <= 0 || holeAge(h, tick) >= holeEndAge(h)) && !gone) scars.push(h);
  }
  for (let i = scars.length - 1; i >= 0 && n < ICE_HOLE_SLOTS; i--) put(scars[i]!);
  return n;
}

/** Is (x, z) over ice: the ploughed ice lane or the lake's ice sheet? */
export function isIce(track: TrackLayout, x: number, z: number): boolean {
  return track.onIceSheet(x, z) || track.onIceLane(x, z);
}

/** The sink rule's three states: on the ice (or never above a hole), falling through a hole (the chassis ignores ice), sunk. */
export type IceSinkState = "none" | "falling" | "sunk";

/**
 * One step of the sink rule (pure). `inside`: the car centre is inside a hole current radius minus sinkMargin. `rootY`
 * and `restY`: the car root height and the height it rests at on the ice. A car inside starts falling; falling, it is sunk once its
 * root has dropped sunkDropM below its resting height `restY`, but if the centre leaves the hole first (a fast car skims) the ice comes back.
 * Sunk is final (until a respawn).
 */
export function stepIceSink(state: IceSinkState, inside: boolean, rootY: number, restY: number): IceSinkState {
  if (state === "sunk") return "sunk";
  if (state === "none") return inside ? "falling" : "none";
  if (rootY < restY - TUNING.ice.holes.sunkDropM) return "sunk";
  return inside ? "falling" : "none";
}

/** A hole's radius table entry for `kind`. */
export function holeRadiusOf(kind: IceBlastKind): number {
  return TUNING.ice.holes.radius[kind];
}

/** Freeze seconds for a hole of radius `r0` and a jitter draw `u01` in 0..1: base + jitter, clamped to [freezeMinS, freezeMaxS]. */
export function freezeSeconds(r0: number, u01: number): number {
  const H = TUNING.ice.holes;
  const s = H.freezePerRadius * r0 + (u01 * 2 - 1) * H.freezeJitterS;
  return Math.min(H.freezeMaxS, Math.max(H.freezeMinS, s));
}

export class IceHoles {
  /** Every hole still worth keeping: the live ones and recently closed ones (their scars). Oldest first. */
  readonly list: IceHole[] = [];
  private nextId = 1;

  constructor(private readonly rng: () => number = Math.random) {}

  clear(): void {
    this.list.length = 0;
    this.nextId = 1;
  }

  /**
   * A blast of `kind` broke the ice at (x, z) on tick `tick`: adds the hole (r0 0 for the Hornet: a crack decal). Beyond
   * `maxHoles` live holes the oldest is fast-forwarded to closed. Returns the new hole.
   */
  spawn(x: number, z: number, kind: IceBlastKind, owner: number, tick: number): IceHole {
    const H = TUNING.ice.holes;
    const r0 = holeRadiusOf(kind);
    const freezeS = r0 > 0 ? freezeSeconds(r0, this.rng()) : 0;
    // 2 decimals, as on the wire: a replica computes exactly the server's radius from the same numbers
    const c = (v: number): number => Math.round(v * 100) / 100;
    const h: IceHole = {
      id: this.nextId++,
      x: c(x),
      z: c(z),
      r0: c(r0),
      born: tick,
      freezeS: c(freezeS),
      owner,
      ff: -1,
    };
    this.list.push(h);
    if (r0 > 0) {
      let live = 0;
      for (const o of this.list) if (holeLive(o, tick)) live++;
      for (const o of this.list) {
        if (live <= H.maxHoles) break;
        if (o === h || o.ff >= 0 || !holeLive(o, tick)) continue;
        o.ff = tick;
        live--;
      }
    }
    this.prune(tick);
    return h;
  }

  /** Drops holes (and their scars) that are long over; keeps the newest `scarSlots` closed ones for the shaders. */
  prune(tick: number): void {
    const H = TUNING.ice.holes;
    let w = 0;
    for (const h of this.list) {
      if (holeAge(h, tick) - holeEndAge(h) > H.scarS) continue;
      this.list[w++] = h;
    }
    this.list.length = w;
    // bounded wire size and shader slots: at most maxHoles + scarSlots entries, the oldest closed ones go first
    for (let i = 0; this.list.length > H.maxHoles + H.scarSlots && i < this.list.length;) {
      if (holeLive(this.list[i]!, tick)) i++;
      else this.list.splice(i, 1);
    }
  }

  /** Replica / late joiner: replaces the list with the snapshot's. */
  setAll(list: readonly IceHole[]): void {
    this.list.length = 0;
    for (const h of list) this.list.push({ ...h });
    for (const h of list) if (h.id >= this.nextId) this.nextId = h.id + 1;
  }

  /** The hole whose current radius (plus `pad`, minus nothing) contains (x, z), or null; the nearest centre wins. */
  holeAt(x: number, z: number, tick: number, pad = 0): IceHole | null {
    let best: IceHole | null = null;
    let bestD = Infinity;
    for (const h of this.list) {
      if (h.r0 <= 0) continue;
      const r = holeRadius(h, tick) + pad;
      if (r <= 0) continue;
      const d = Math.hypot(x - h.x, z - h.z);
      if (d <= r && d < bestD) {
        best = h;
        bestD = d;
      }
    }
    return best;
  }

  /** Is (x, z) in open water: inside some hole's current radius? */
  inOpenHole(x: number, z: number, tick: number): boolean {
    for (const h of this.list) {
      if (h.r0 <= 0) continue;
      const dx = x - h.x;
      const dz = z - h.z;
      const r = holeRadius(h, tick);
      if (r > 0 && dx * dx + dz * dz <= r * r) return true;
    }
    return false;
  }

  /** Holes that are cracking, open or freezing at `tick` (the AI's hazards, the audio). */
  live(tick: number, out: IceHole[]): IceHole[] {
    out.length = 0;
    for (const h of this.list) if (holeLive(h, tick)) out.push(h);
    return out;
  }

  /** Is anything live (cheap guard for the per-wheel ray test)? */
  anyLive(tick: number): boolean {
    for (const h of this.list) if (holeLive(h, tick)) return true;
    return false;
  }
}

/** What a wheel ray needs to know of the holes: is (x, z) inside an open one right now? Implemented by the session. */
export interface IceHoleQuery {
  /** True when at least one hole is live (lets a car skip the test altogether). */
  active(): boolean;
  /** True when (x, z) is inside the current radius of a hole. */
  open(x: number, z: number): boolean;
}
