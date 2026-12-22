// Grapple item (v23, docs/PLAN-v23-tether-shadow.md 3.1): front mount, Front fire, 2 charges. One press throws a bolt; what it does
// follows what is in front (weapons/grappleMath.ts `grappleProbe`): a car in the cone = HARPOON, else a solid obstacle in reach =
// ANCHOR, else it MISSES (a charge is gone either way).
//   * HARPOON: the bolt (weapons/GrappleBolt.ts) hits the car -> a tether between the owner's front bumper and the hit point
//     (race/Tethers.ts `attachCars`). While the Front button is held the line reels in (slingshot: the owner is pulled toward
//     the target and the target is dragged); releasing lets go and the owner keeps the speed. A hook while the button is
//     already up (a tap) reels for `harpoon.tapReelS` and then lets go. A line that ends with the owner within `closeM` of
//     the target is a small ram (credited, `harpoon.ramHp`). Rear guard / Ram plate soak the bolt (blocked, no hook).
//   * ANCHOR: the bolt flies to the obstacle and a tether to that world point swings the car round it on the rope while the button
//     is held (breakSlipDeg 75: a swing is a slide); releasing flies off along the tangent. A car that drives through the live cable
//     is clotheslined (`clothesline.hp`, credited to the owner) and the cable breaks (cause "clothesline").
// STATE: `GrappleState` per owning car (a WeakMap: plain data, nothing on CarState). The charge is taken at the press by this
// module (the router never consumes: `onPress` returns false), and the item stays mounted at 0 charges until the throw is over, so
// the button's hold and release still reach it; the item's `tick` ends the throw and clears the slot.
// ONLINE (v23 WP5): the server owns the throw. The cable is the tether list (id / kind / ends / rest are server state, race/Tethers.ts;
// the reel is a number of the tether, so a predicted own car reels in step), the bolt a projectile (`NetProjectile` kind "grapple",
// owner `o`, `t` target), the launch a `grapple` event (owner, mode), the hook / snap the `tetherHit` / `tetherBreak` events, the
// clothesline a `dmg` event (the hit goes through Car.applyHit). The HUD mode is the client's own probe (the replicated cars and the
// obstacle list). A predicted press (`predictedPressGrapple`) burns the charge and starts the cooldown like the server, and the
// session flies the bolt and plays the thump at once (net/predictedFire.ts); a predicted release lets the own cable go (`releaseGrapple`
// while `ctx.predicting`), the server's list confirms it. The state (`GrappleState`) is server-only.
import { TUNING } from "../config/tuning";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import { hitAngle } from "../vehicle/Damage";
import { GrappleBolt } from "./GrappleBolt";
import { cableHitsCar, grappleProbe, newGrappleProbe } from "./grappleMath";
import type { GrappleMode, GrappleProbe, GrappleWorld } from "./grappleMath";
import type { Tether } from "./tether";
import type { MountedItem } from "./loadout";

export const PHASE_IDLE = 0;
export const PHASE_FLIGHT = 1;
export const PHASE_LATCHED = 2;

export interface GrappleState {
  phase: number;
  mode: GrappleMode;
  bolt: GrappleBolt | null;
  /** The live cable's id (PHASE_LATCHED), 0 = none. */
  tether: number;
  /** Car index at the far end of a harpoon, -1 otherwise. */
  target: number;
  /** The Front button is down (set by the press / hold, cleared by the release). */
  held: boolean;
  /** Ticks of reeling left after the hook landed with the button up (a tap). */
  tapTicks: number;
  /** Debug / test counters. */
  presses: number;
  hooks: number;
  blocked: number;
  clotheslines: number;
  rams: number;
}

const STATES = new WeakMap<Car, GrappleState>();

export function grappleState(car: Car): GrappleState {
  let s = STATES.get(car);
  if (!s) {
    s = {
      phase: PHASE_IDLE,
      mode: "miss",
      bolt: null,
      tether: 0,
      target: -1,
      held: false,
      tapTicks: 0,
      presses: 0,
      hooks: 0,
      blocked: 0,
      clotheslines: 0,
      rams: 0,
    };
    STATES.set(car, s);
  }
  return s;
}

/** The probe world of a session context (cars, smoke, the tether system's anchor search). */
export function worldOf(ctx: GameContext): GrappleWorld<Car> {
  return {
    cars: ctx.cars,
    veil: ctx.concealment,
    findAnchor: (i, search) => ctx.tethers.findAnchor(i, search),
  };
}

const probeScratch: GrappleProbe<Car> = newGrappleProbe<Car>();

/** The mode a press would give `car` right now (the HUD glyph, the bots, the press). Allocation-free; read the result at once. */
export function probeFor(ctx: GameContext, car: Car): GrappleProbe<Car> {
  return grappleProbe(worldOf(ctx), car, ctx.cars.indexOf(car), probeScratch);
}

/**
 * A throw with no Grapple in the mount any more (a box swapped it, a restart emptied the loadout): the item's `tick` no longer
 * runs for it, so the session's item tick ends it here. The own live cable is let go and a bolt in flight goes. A fresh Grapple in
 * the mount (the tutorial's refill) carries the throw on.
 */
export function dropStaleThrow(ctx: GameContext, owner: Car): void {
  const st = STATES.get(owner);
  if (st === undefined || st.phase === PHASE_IDLE || owner.loadout.front?.id === "grapple") return;
  const t = ctx.tethers.get(st.tether);
  if (t !== null && t.state === "live" && t.owner === ctx.cars.indexOf(owner)) ctx.tethers.release(t.id, "manual");
  st.bolt?.dispose();
  st.phase = PHASE_IDLE;
  st.bolt = null;
  st.tether = 0;
  st.target = -1;
  st.tapTicks = 0;
  st.held = false;
}

/** A throw is over: the state is idle again and an item with no charges left leaves the mount. */
function endThrow(owner: Car, st: GrappleState): void {
  st.phase = PHASE_IDLE;
  st.bolt = null;
  st.tether = 0;
  st.target = -1;
  st.tapTicks = 0;
  const it = owner.loadout.front;
  if (it !== null && it.id === "grapple" && it.charges <= 0) owner.loadout.front = null;
}

/** Heals a state whose bolt or cable vanished without the item's tick seeing it (the item was replaced, a reset). */
function heal(ctx: GameContext, st: GrappleState): void {
  if (st.phase === PHASE_FLIGHT && (st.bolt === null || (st.bolt.done && st.bolt.result === "flying")))
    st.phase = PHASE_IDLE;
  else if (st.phase === PHASE_LATCHED) {
    const t = ctx.tethers.get(st.tether);
    if (t === null || t.state !== "live") st.phase = PHASE_IDLE;
  }
  if (st.phase === PHASE_IDLE) {
    st.bolt = null;
    st.tether = 0;
  }
}

/** The Front button went down: throw the bolt (or, with a cable already on, hold it). Returns false: the charge is taken here. */
export function pressGrapple(ctx: GameContext, owner: Car, item: MountedItem): boolean {
  const G = TUNING.weapons.grapple;
  const st = grappleState(owner);
  heal(ctx, st);
  st.held = true;
  if (st.phase !== PHASE_IDLE) return false; // a bolt in flight / a cable on: the press only holds it
  if (item.charges <= 0 || owner.wrecked) return false;
  const p = probeFor(ctx, owner);
  item.charges -= 1;
  item.cooldown = G.cooldownS;
  st.presses++;
  st.mode = p.mode;
  st.target = p.mode === "harpoon" && p.target !== null ? ctx.cars.indexOf(p.target) : -1;
  st.bolt = new GrappleBolt(ctx, owner, p.mode, p.target, p.anchorX, p.anchorY, p.anchorZ);
  st.phase = PHASE_FLIGHT;
  ctx.spawnWeapon(st.bolt);
  ctx.grappleFired?.(owner, p.mode);
  return false;
}

/** The live cable of `owner`'s Grapple (a harpoon or an anchor it owns) in the pool, or null: what a client knows of the throw. */
function ownCable(ctx: GameContext, owner: Car): Tether | null {
  const idx = ctx.cars.indexOf(owner);
  for (const t of ctx.tethers.slots)
    if (t.state === "live" && t.owner === idx && (t.kind === "harpoon" || t.kind === "anchor")) return t;
  return null;
}

/**
 * The Front press of a predicting client (ItemTypes `predictedPress`): the charge and the cooldown the server takes, and the
 * instant feedback (the session's `notePredictedPress`: bolt, thump). Nothing is thrown. The item stays mounted (as on the server,
 * which clears it when the throw is over). Returns false like `pressGrapple`: the charge is taken here.
 */
export function predictedPressGrapple(ctx: GameContext, owner: Car, item: MountedItem): boolean {
  grappleState(owner).held = true;
  if (item.charges <= 0 || owner.wrecked) return false;
  if (ownCable(ctx, owner) !== null) return false; // a cable on: the press only holds it
  item.charges -= 1;
  item.cooldown = TUNING.weapons.grapple.cooldownS;
  ctx.notePredictedPress?.(owner, "grapple", "front");
  return false;
}

/** The button stays down. */
export function holdGrapple(owner: Car): void {
  grappleState(owner).held = true;
}

/** The button went up: a cable on is let go (a tap's reel time still runs); a bolt in flight keeps flying. */
export function releaseGrapple(ctx: GameContext, owner: Car): void {
  if (ctx.predicting) {
    // a client: the own cable lets go at the release, as the server's will at the same input tick (a tap's reel is the server's)
    const t = ownCable(ctx, owner);
    if (t !== null) ctx.tethers.release(t.id, "manual");
    return;
  }
  const st = grappleState(owner);
  st.held = false;
  if (st.phase === PHASE_LATCHED && st.tapTicks <= 0) ctx.tethers.release(st.tether, "manual");
}

/** Every racing tick (server side) the item is mounted. */
export function tickGrapple(ctx: GameContext, owner: Car, item: MountedItem, dt: number): void {
  const G = TUNING.weapons.grapple;
  const st = grappleState(owner);
  if (st.phase === PHASE_IDLE) {
    if (item.charges <= 0 && owner.loadout.front === item) owner.loadout.front = null;
    return;
  }
  const ownerIdx = ctx.cars.indexOf(owner);
  if (st.phase === PHASE_FLIGHT) {
    const b = st.bolt;
    if (b === null || owner.wrecked) {
      endThrow(owner, st);
      return;
    }
    if (b.result === "flying") return;
    if (b.result === "hit" && b.hitCar !== null && !b.blocked && !b.hitCar.wrecked) {
      const H = G.harpoon;
      const id = ctx.tethers.attachCars(ownerIdx, ctx.cars.indexOf(b.hitCar), {
        kind: "harpoon",
        owner: ownerIdx,
        localB: { x: b.hitLocalX, y: TUNING.weapons.tether.attachHeightM, z: b.hitLocalZ },
        minLenM: H.holdM,
        maxLenM: H.rangeM * 2,
        reelMps: H.reelMps,
        maxForceN: H.maxForceN,
        slipN: H.slipN,
        ttlS: H.ttlS,
        breakSlipDeg: H.breakSlipDeg,
        los: false,
      });
      if (id > 0) {
        st.tether = id;
        st.phase = PHASE_LATCHED;
        st.hooks++;
        st.tapTicks = st.held ? 0 : Math.round(H.tapReelS / dt);
        return;
      }
    } else if (b.result === "hit" && b.blocked) st.blocked++;
    if (b.result === "anchor") {
      const A = G.anchor;
      const hook = TUNING.weapons.tether.attachFrontM;
      const dx = b.position.x - (owner.position.x + owner.forward.x * hook);
      const dy = b.position.y - (owner.position.y + TUNING.weapons.tether.attachHeightM);
      const dz = b.position.z - (owner.position.z + owner.forward.z * hook);
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const id = ctx.tethers.attachAnchor(
        ownerIdx,
        { x: b.position.x, y: b.position.y, z: b.position.z },
        {
          kind: "anchor",
          owner: ownerIdx,
          restM: Math.max(A.ropeMinM, Math.min(A.ropeMaxM, d)),
          maxLenM: A.ropeMaxM + 4,
          reelMps: 0,
          ttlS: A.ttlS,
          breakSlipDeg: A.breakSlipDeg,
          los: true,
        },
      );
      if (id > 0) {
        st.tether = id;
        st.phase = PHASE_LATCHED;
        st.hooks++;
        st.tapTicks = st.held ? 0 : Math.round(1.0 / dt);
        return;
      }
    }
    endThrow(owner, st); // missed, blocked, or no slot
    return;
  }
  // latched: reel / hold, the clothesline, the end of the cable
  const t = ctx.tethers.get(st.tether);
  if (t === null || t.state !== "live") {
    const target = st.target >= 0 ? ctx.cars[st.target] : undefined;
    if (st.mode === "harpoon" && target !== undefined && !owner.wrecked && !target.wrecked)
      ramContact(ctx, owner, target, st);
    endThrow(owner, st);
    return;
  }
  const reeling = st.held || st.tapTicks > 0;
  if (st.tapTicks > 0) st.tapTicks--;
  if (!reeling) {
    ctx.tethers.release(st.tether, "manual");
    return;
  }
  if (st.mode === "harpoon") t.reelSpeed = G.harpoon.reelMps;
  else clothesline(ctx, owner, st, t.wa, t.wb);
}

/** A line that ends with the owner right behind the target: a small ram, credited to the owner. */
function ramContact(ctx: GameContext, owner: Car, target: Car, st: GrappleState): void {
  const H = TUNING.weapons.grapple.harpoon;
  const dx = target.position.x - owner.position.x;
  const dz = target.position.z - owner.position.z;
  if (Math.hypot(dx, dz) > H.closeM) return;
  const right = -(dx * target.right.x + dz * target.right.z);
  const fwd = -(dx * target.forward.x + dz * target.forward.z);
  target.applyHit({
    hp: H.ramHp,
    fromAngleDeg: hitAngle(right, fwd, target.spec.width / 2, target.spec.length / 2),
    kind: "crash",
    partGain: H.ramPartGain,
    source: ctx.cars.indexOf(owner),
    item: "grapple",
  });
  st.rams++;
}

/** A car that crosses the live anchor cable (owner's hook to the anchor) takes a small hit and the cable breaks. */
function clothesline(
  ctx: GameContext,
  owner: Car,
  st: GrappleState,
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
): void {
  const C = TUNING.weapons.grapple.clothesline;
  for (const car of ctx.cars) {
    if (car === owner || car.wrecked) continue;
    const p = car.position;
    if (!cableHitsCar(a.x, a.y, a.z, b.x, b.y, b.z, p.x, p.y, p.z, C.radiusM, C.lowM, C.highM)) continue;
    const dx = p.x - (a.x + b.x) / 2;
    const dz = p.z - (a.z + b.z) / 2;
    car.applyHit({
      hp: C.hp,
      fromAngleDeg: hitAngle(dx * car.right.x + dz * car.right.z, dx * car.forward.x + dz * car.forward.z, 1, 1),
      kind: "bullet",
      partGain: C.partGain,
      source: ctx.cars.indexOf(owner),
      item: "grapple",
    });
    ctx.tethers.release(st.tether, "clothesline");
    st.clotheslines++;
    return;
  }
}
