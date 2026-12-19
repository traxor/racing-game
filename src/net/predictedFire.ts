// predictedFire: the pure bookkeeping of instant feedback for weapons and pickups (v20 WP4, docs/PLAN-v20-netcode-prediction.md
// part D). DOM-free, no Babylon: the RaceSession draws and plays, this file decides.
//
// Three small pieces:
//   - PresentOnce: a press is presented (flash, sound, visual) the first time the predicted tick that runs it is stepped, and never
//     again when a reconciliation replays that tick.
//   - PredictedShots: the projectiles the own car fired in a predicted press. They fly straight from the launch pose (the server's
//     projectile may curve: it is homing) until a server projectile of the same owner and kind whose first snapshot is within a few
//     ticks of the launch takes over (`match`), or no such projectile came and the shot fizzles (`expire`).
//   - the pickup roll: a predicted box pass is resolved by the server's loadout and the box's flag (`resolvePickup`).
import { TUNING } from "../config/tuning";
import type { ItemId } from "../types";
import { isShield } from "../weapons/loadout";
import { boosterDistance, boosterFlightOf } from "../weapons/boosterFlight";
import type { Loadout, MountedItem } from "../weapons/loadout";
import { TICK_RATE } from "./protocol";
import type { NetProjectile } from "./protocol";

// ------------------------------------------------------------------ presenting a press once

/**
 * "This press was already presented": the first call for a (tick, code) pair says yes, later ones (a replay of the same tick) say
 * no. `code` tells the presses of one tick apart (the mount, the item). Old ticks are forgotten with `prune`.
 */
export class PresentOnce {
  private readonly seen = new Set<number>();
  private lowest = Infinity;

  /** True the first time (tick, code) is asked. */
  first(tick: number, code: number): boolean {
    const k = tick * 64 + code;
    if (this.seen.has(k)) return false;
    this.seen.add(k);
    if (tick < this.lowest) this.lowest = tick;
    return true;
  }

  /** Forgets every tick before `tick`. */
  prune(tick: number): void {
    if (this.lowest >= tick) return;
    for (const k of this.seen) if (Math.floor(k / 64) < tick) this.seen.delete(k);
    this.lowest = tick;
  }

  clear(): void {
    this.seen.clear();
    this.lowest = Infinity;
  }

  get size(): number {
    return this.seen.size;
  }
}

// ------------------------------------------------------------------ predicted shots

/** The projectile kinds a press launches (NetProjectile.k). */
export type ShotKind = "missile" | "tailgunner" | "hornet" | "dart" | "chainshot" | "grapple" | "skyhammer";

export const SHOT_KINDS: readonly ShotKind[] = ["missile", "tailgunner", "hornet", "dart", "chainshot", "grapple", "skyhammer"];

export function isShotKind(k: string): k is ShotKind {
  return k === "missile" || k === "tailgunner" || k === "hornet" || k === "dart" || k === "chainshot" || k === "grapple" || k === "skyhammer";
}

/** How a projectile of `kind` leaves the car: metres/second at launch, metres ahead of (or, aimed back, behind) the car, metres up. */
export function launchSpec(kind: ShotKind, grappleMode: "harpoon" | "anchor" | "miss" = "harpoon"): { speed: number; ahead: number; up: number } {
  const M = TUNING.missile;
  switch (kind) {
    case "missile":
      return { speed: M.speed, ahead: M.spawnAhead, up: M.spawnUp };
    case "tailgunner":
      return { speed: TUNING.weapons.tailgunner.speed, ahead: M.spawnAhead, up: M.spawnUp };
    case "hornet":
      return { speed: TUNING.weapons.hornet.speed, ahead: TUNING.weapons.hornet.spawnAhead, up: M.spawnUp };
    case "dart":
      return { speed: TUNING.weapons.darts.speed, ahead: TUNING.weapons.darts.spawnAhead, up: TUNING.weapons.darts.spawnUp };
    case "chainshot":
      return { speed: TUNING.weapons.chainshot.speed, ahead: TUNING.weapons.chainshot.spawnAhead, up: TUNING.weapons.chainshot.spawnUp };
    case "skyhammer": {
      // straight up from the roof mount (v26: the climb takes apexM in climbS; its ease in / out is the server's, the handover absorbs it)
      const S = TUNING.weapons.skyhammer;
      return { speed: S.apexM / S.climbS, ahead: 0, up: S.launchUp };
    }
    case "grapple": {
      const G = TUNING.weapons.grapple;
      const speed = grappleMode === "anchor" ? G.anchor.boltSpeed : grappleMode === "harpoon" ? G.harpoon.boltSpeed : G.miss.boltSpeed;
      return { speed, ahead: G.boltSpawnAheadM, up: G.boltSpawnUpM };
    }
  }
}

/** The ticks after the press at which the server launches the projectiles of one press of `item` (the Hornet ripples out). */
export function launchDelays(kind: ShotKind, hornetCount?: number): number[] {
  if (kind !== "hornet") return [0];
  const H = TUNING.weapons.hornet;
  const out: number[] = [];
  for (let i = 0; i < (hornetCount ?? H.count); i++) out.push(Math.ceil(i * H.intervalS * TICK_RATE - 1e-9));
  return out;
}

export interface Shot {
  /** Unique within the session (the visual's key is derived from it). */
  id: number;
  kind: ShotKind;
  /** The server tick at which the projectile is launched (the press key plus the Hornet's ripple delay). */
  key: number;
  /** Launch position and unit direction; set when it is launched (a delayed one at its launch frame). */
  px: number;
  py: number;
  pz: number;
  dx: number;
  dy: number;
  dz: number;
  speed: number;
  /** True once the visual exists (a delayed shot is launched when the predicted time reaches its key). */
  launched: boolean;
  /** Which way the press aimed, and which of the `of` projectiles of the press this is (the Hornet fans out). */
  aim: "front" | "back";
  idx: number;
  of: number;
  /** The server projectile that took it over, -1 while none did. */
  serverId: number;
  /** A world point the shot flies at (a Grapple's anchor / target); null = along the car's nose (or backward with `aim`). */
  toward: { x: number; y: number; z: number } | null;
  /** The handover offset has been taken (the first frame the server's pose was available). */
  handed: boolean;
  /** Tick (as a float: tick + alpha) at which it was launched, for its position: age = (tick - t0) / TICK_RATE. */
  t0: number;
  /** Where the predicted visual was drawn when the server's took over, and the offset left to fade (handover). */
  offX: number;
  offY: number;
  offZ: number;
  /** Wall time (s) the last server pose was shown at; the hold timer after the server projectile ended. */
  holdS: number;
  lastX: number;
  lastY: number;
  lastZ: number;
}

/** The shot's position at tick `t` (a float) along its straight path. */
export function shotPosition(s: Shot, t: number, out: { x: number; y: number; z: number }): void {
  let sec = Math.max(0, (t - s.t0) / TICK_RATE);
  if (s.kind === "skyhammer") sec = Math.min(sec, TUNING.weapons.skyhammer.climbS); // it stops at the apex: the cruise is the server's
  const flight = boosterFlightOf(s.kind);
  const dist = flight ? boosterDistance(flight, sec) : sec * s.speed;
  out.x = s.px + s.dx * dist;
  out.y = s.py + s.dy * dist;
  out.z = s.pz + s.dz * dist;
}

export interface Match {
  shot: Shot;
  serverId: number;
}

/** The predicted shots of the own car: what is in flight, which server projectile each became. */
export class PredictedShots {
  readonly list: Shot[] = [];
  private nextId = 1;
  /** Server projectile ids already looked at (a projectile is matched once, when it first appears). */
  private readonly known = new Set<number>();

  /** A shot to be launched at server tick `key` (position and direction are filled in by `launch`). */
  add(kind: ShotKind, key: number, aim: "front" | "back" = "front", idx = 0, of = 1, grappleMode: "harpoon" | "anchor" | "miss" = "harpoon"): Shot {
    const sp = launchSpec(kind, grappleMode);
    const s: Shot = {
      id: this.nextId++,
      kind,
      key,
      px: 0,
      py: 0,
      pz: 0,
      dx: 0,
      dy: 0,
      dz: 1,
      speed: sp.speed,
      launched: false,
      aim,
      idx,
      of,
      serverId: -1,
      toward: null,
      handed: false,
      t0: key,
      offX: 0,
      offY: 0,
      offZ: 0,
      holdS: 0,
      lastX: 0,
      lastY: 0,
      lastZ: 0,
    };
    this.list.push(s);
    return s;
  }

  /** Fills in the launch pose (direction is normalised here) and marks the shot launched at tick `t0`. */
  launch(s: Shot, p: { x: number; y: number; z: number }, d: { x: number; y: number; z: number }, t0: number): void {
    const l = Math.hypot(d.x, d.y, d.z) || 1;
    s.px = p.x;
    s.py = p.y;
    s.pz = p.z;
    s.dx = d.x / l;
    s.dy = d.y / l;
    s.dz = d.z / l;
    s.t0 = t0;
    s.launched = true;
  }

  /**
   * One snapshot's projectiles: every new one fired by racer `me` is matched with the oldest unmatched shot of its kind whose
   * launch tick is within [-1, matchTicks] of the snapshot's tick (the server spawned it in the tick that ran the press, or in
   * the one of the Hornet's ripple; a snapshot of tick S shows the state after tick S - 1). Returns the new matches.
   */
  match(snapTick: number, projectiles: readonly NetProjectile[], me: number, out: Match[] = []): Match[] {
    const N = TUNING.net.prediction.fire.matchTicks;
    for (const p of projectiles) {
      if (this.known.has(p.id)) continue;
      this.known.add(p.id);
      if (p.o !== me || !isShotKind(p.k)) continue;
      let best: Shot | null = null;
      for (const s of this.list) {
        if (s.serverId >= 0 || s.kind !== p.k) continue;
        const d = snapTick - s.key;
        if (d < -1 || d > N) continue;
        if (best === null || s.key < best.key) best = s;
      }
      if (best) {
        best.serverId = p.id;
        out.push({ shot: best, serverId: p.id });
      }
    }
    return out;
  }

  /**
   * The shots that cannot be matched any more: no server projectile showed up in the window (the snapshot of tick `snapTick` is
   * past it), or `nowTick` is `fizzleMaxS` past the launch with no snapshot to say (a stalled link). They are removed and returned.
   */
  expire(snapTick: number, nowTick: number, out: Shot[] = []): Shot[] {
    const F = TUNING.net.prediction.fire;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const s = this.list[i]!;
      if (s.serverId >= 0) continue;
      if (snapTick > s.key + F.fizzleTicks || nowTick - s.key > F.fizzleMaxS * TICK_RATE) {
        this.list.splice(i, 1);
        out.push(s);
      }
    }
    return out;
  }

  /** Forgets a shot (its visual is gone). */
  remove(s: Shot): void {
    const i = this.list.indexOf(s);
    if (i >= 0) this.list.splice(i, 1);
  }

  /** Ids of server projectiles that no longer exist are forgotten (the list stays small). */
  prune(live: ReadonlySet<number>): void {
    for (const id of this.known) if (!live.has(id) && this.known.size > 256) this.known.delete(id);
  }

  clear(): void {
    this.list.length = 0;
    this.known.clear();
  }
}

/**
 * The own timeline's pose of a matched server projectile: from its newest snapshot pose `p` at tick `snapTick`, moved on along
 * its velocity `v` to tick `nowTick`, never farther than `maxM` (the distance left to its target; Infinity when it has none).
 */
export function advanceAlong(
  p: readonly [number, number, number],
  v: readonly [number, number, number],
  snapTick: number,
  nowTick: number,
  maxM: number,
  out: [number, number, number],
): void {
  const t = Math.max(0, (nowTick - snapTick) / TICK_RATE);
  const speed = Math.hypot(v[0], v[1], v[2]);
  const adv = Math.min(speed * t, Math.max(0, maxM));
  const k = speed > 1e-6 ? adv / speed : 0;
  out[0] = p[0] + v[0] * k;
  out[1] = p[1] + v[1] * k;
  out[2] = p[2] + v[2] * k;
}

/** Fades a handover offset: the part left after `dt` seconds of the half-life `fire.handoverHalfLifeS`. */
export function fadeOffset(dt: number): number {
  return Math.pow(0.5, dt / TUNING.net.prediction.fire.handoverHalfLifeS);
}

// ------------------------------------------------------------------ predicted effects the server will repeat as events

/**
 * The effects played at the press whose server events (flare burst, drop puff) will come back: the event of the own car is
 * swallowed once per pending entry. Entries older than `fxTtlTicks` are dropped.
 */
export class PendingFx {
  private readonly list: { code: string; key: number }[] = [];

  add(code: string, key: number): void {
    this.list.push({ code, key });
  }

  /** True when the event `code` of the own car was already played at the press (and consumes that entry). */
  swallow(code: string): boolean {
    const i = this.list.findIndex((e) => e.code === code);
    if (i < 0) return false;
    this.list.splice(i, 1);
    return true;
  }

  prune(nowKey: number): void {
    const ttl = TUNING.net.prediction.fire.fxTtlTicks;
    for (let i = this.list.length - 1; i >= 0; i--) if (nowKey - this.list[i]!.key > ttl) this.list.splice(i, 1);
  }

  clear(): void {
    this.list.length = 0;
  }

  get size(): number {
    return this.list.length;
  }
}

// ------------------------------------------------------------------ the pickup roll

/** What the server's loadout says about a predicted box pass. */
export type PickupVerdict =
  /** Not enough of the server's state yet. */
  | { kind: "wait" }
  /** The server granted an item (`item`: the one that is new or topped up). */
  | { kind: "granted"; item: ItemId }
  /** The box is gone and nothing was granted to us: someone else took it first (or it could not give us anything). */
  | { kind: "lost" }
  /** The server did not take the box at all: it is still there. */
  | { kind: "refused" };

/**
 * The item that `after` has and `before` did not: a new id on a mount, or more of the same (a top-up), or a refreshed shield.
 * Compared on the same tick (the server's state and ours); null when nothing came in.
 */
export function grantedItem(before: Loadout, after: Loadout): ItemId | null {
  for (const slot of ["roof", "front", "rear"] as const) {
    const a: MountedItem | null = after[slot];
    if (a === null) continue;
    const b: MountedItem | null = before[slot];
    if (b === null || b.id !== a.id) return a.id;
    if (isShield(a)) {
      if (a.ttl > b.ttl + 1 || a.hp > b.hp + 1e-6) return a.id;
    } else if (a.id !== "gatling" && a.id !== "boost" && a.charges > b.charges + 1e-6) return a.id;
    else if (a.id === "boost" && a.charges > b.charges + 1) return a.id;
  }
  return null;
}

/**
 * Judges a predicted pickup. `pressKey`: the key of the predicted tick that overlapped the box; `snapTick` / `serverBoxActive` /
 * `granted`: the newest server state of the own car (`grantedItem(ours at that tick, server's)`) and the box's flag in that snapshot.
 */
export function resolvePickup(
  pressKey: number,
  snapTick: number,
  serverBoxActive: boolean,
  granted: ItemId | null,
): PickupVerdict {
  if (snapTick <= pressKey) return { kind: "wait" };
  if (granted !== null) return { kind: "granted", item: granted };
  if (!serverBoxActive) return { kind: "lost" };
  if (snapTick >= pressKey + 1 + TUNING.net.prediction.fire.rollGraceTicks) return { kind: "refused" };
  return { kind: "wait" };
}
