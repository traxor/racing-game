// ItemTypes: the item roster, the weighted random roll (by race position and by what the car can still carry) and the
// routing of the fire buttons to the mounted items.
// An item mounts in one slot (roof / front / rear, see weapons/loadout.ts) and is driven by a button: Primary fire
// drives the roof item, Secondary fire the rear item, "none" = passive (bumper shields). Hooks run in the sim.
import {
  MOUNT_SLOTS,
  addItem,
  consumeCharge,
  isShield,
  itemMeta,
  pickupFactor,
  pickupMode,
  replaceItem,
} from "../weapons/loadout";
import type { Loadout, MountSlot, MountedItem } from "../weapons/loadout";
import type { GameContext, InputState, ItemId } from "../types";
import type { Car } from "../vehicle/Car";
import { burnBoost, releaseBoost } from "../weapons/boostItem";
import { pressChainshot } from "../weapons/ChainWeights";
import { pressDarts } from "../weapons/Darts";
import { pressDeploy } from "../weapons/deploy";
import { pressFlares } from "../weapons/flares";
import { holdSmoke, pressSmoke, tickSmoke } from "../weapons/smokeItem";
import {
  dropStaleThrow,
  holdGrapple,
  predictedPressGrapple,
  pressGrapple,
  releaseGrapple,
  tickGrapple,
} from "../weapons/grappleItem";
import { gatlingTick, resetGun } from "../weapons/gatling";
import { HomingMissile } from "../weapons/HomingMissile";
import { pressHornet } from "../weapons/Hornet";
import { rollWeight } from "../weapons/rollWeights";
import { TUNING } from "../config/tuning";
import { pressSkyhammer, skyhammerSolution } from "../weapons/Skyhammer";
import { pressTailgunner } from "../weapons/Tailgunner";

/** Which way a press aims: "back" while Look back is held. */
export type Aim = "front" | "back";
export type ItemButton = "primary" | "secondary" | "front" | "none";

export interface ItemDef {
  id: ItemId;
  name: string;
  /** CSS colour, for the HUD. */
  color: string;
  /** Mount (TUNING.weapons.items). */
  slot: MountSlot;
  /** The fire button that drives it. */
  button: ItemButton;
  /** Charges one pickup gives, and the most the mount holds. */
  charges: number;
  maxCharges: number;
  /** Roll weight for a car in `racePosition` of `totalCars` carrying `loadout` (0 = never). */
  weight(racePosition: number, totalCars: number, loadout: Loadout): number;
  /** The button went down. Return true when it used a charge (the router then consumes one). */
  onPress(ctx: GameContext, owner: Car, item: MountedItem, aim: Aim): boolean;
  /** Every tick the button stays down after the press. */
  onHold?(ctx: GameContext, owner: Car, item: MountedItem, dt: number): void;
  /** The button went up. */
  onRelease?(ctx: GameContext, owner: Car, item: MountedItem): void;
  /** Every racing tick the item is mounted (shields, heat, ...). */
  tick?(ctx: GameContext, owner: Car, item: MountedItem, dt: number): void;
}

/** An ItemDef from the TUNING.weapons.items meta plus its behaviour. */
function def(
  id: ItemId,
  name: string,
  color: string,
  behaviour: Pick<ItemDef, "weight" | "onPress"> & Partial<Pick<ItemDef, "onHold" | "onRelease" | "tick">>,
): ItemDef {
  const m = itemMeta(id);
  return {
    id,
    name,
    color,
    slot: m.slot,
    button: m.button,
    charges: m.charges,
    maxCharges: m.maxCharges,
    ...behaviour,
  };
}

export const ITEMS: Record<ItemId, ItemDef> = {
  // Seeker: homing; Look back launches it backward at the rear lock (see HomingMissile / weapons/locks.ts)
  missile: def("missile", "Seeker", "#ff6a2b", {
    weight: (pos, total) => rollWeight("missile", pos, total),
    onPress(ctx, owner, _item, aim) {
      ctx.spawnWeapon(new HomingMissile(ctx, owner, HomingMissile.pickTarget(ctx, owner, aim), aim));
      return true;
    },
  }),
  // Dart rockets: 3 unguided shots along the nose, a cooldown between them (weapons/Darts.ts)
  darts: def("darts", "Darts", "#ffd24a", {
    weight: (pos, total) => rollWeight("darts", pos, total),
    onPress: (ctx, owner, item, aim) => pressDarts(ctx, owner, item, aim),
  }),
  // Chain shot (v23): 2 unguided chains along the nose (backward with Look back), wrap one car or tether two (weapons/chainshot.ts)
  chainshot: def("chainshot", "Chain shot", "#9aa4b4", {
    weight: (pos, total) => rollWeight("chainshot", pos, total),
    onPress: (ctx, owner, item, aim) => pressChainshot(ctx, owner, item, aim),
  }),
  // Tail-gunner: always backward, homing on the rear lock (weapons/Tailgunner.ts)
  tailgunner: def("tailgunner", "Tail-gunner", "#5ad0ff", {
    weight: (pos, total) => rollWeight("tailgunner", pos, total),
    onPress: (ctx, owner) => pressTailgunner(ctx, owner),
  }),
  // Hornet swarm: 6 micro-missiles over half a second on up to 3 locked cars (weapons/Hornet.ts)
  hornet: def("hornet", "Hornet", "#ffc83a", {
    weight: (pos, total) => rollWeight("hornet", pos, total),
    onPress: (ctx, owner, _item, aim) => pressHornet(ctx, owner, aim),
  }),
  // Flares: rear mount, Secondary fire; break every lock on the owner (weapons/flares.ts)
  flares: def("flares", "Flares", "#fff0b0", {
    weight: (pos, total) => rollWeight("flares", pos, total),
    onPress: (ctx, owner, item) => pressFlares(ctx, owner, item),
  }),
  // Rear deployables (Secondary fire, one use): dropped behind the car by the session (race/GroundHazards.ts, weapons/Barrier.ts)
  oil: def("oil", "Oil slick", "#6b6f7a", {
    weight: (pos, total) => rollWeight("oil", pos, total),
    onPress: (ctx, owner) => pressDeploy(ctx, owner, "oil"),
  }),
  spikes: def("spikes", "Spike strip", "#b8bcc4", {
    weight: (pos, total) => rollWeight("spikes", pos, total),
    onPress: (ctx, owner) => pressDeploy(ctx, owner, "spikes"),
  }),
  barrier: def("barrier", "Barrier", "#f2f2ee", {
    weight: (pos, total) => rollWeight("barrier", pos, total),
    onPress: (ctx, owner) => pressDeploy(ctx, owner, "barrier"),
  }),
  mine: def("mine", "Proximity mine", "#ff4a3a", {
    weight: (pos, total) => rollWeight("mine", pos, total),
    onPress: (ctx, owner) => pressDeploy(ctx, owner, "mine"),
  }),
  // Boost: rear mount, hold Secondary to burn fuel (charges, 0.1 s units), release to save the rest (weapons/boostItem.ts).
  // The press burns the first tick itself and returns false, so the router never consumes a charge.
  boost: def("boost", "Boost", "#4ad8ff", {
    weight: (pos, total) => rollWeight("boost", pos, total),
    onPress(_ctx, owner, item) {
      burnBoost(owner, item, TUNING.sim.fixedDt);
      return false;
    },
    onHold(_ctx, owner, item, dt) {
      burnBoost(owner, item, dt);
    },
    onRelease: (_ctx, owner) => releaseBoost(owner),
  }),
  // Smoke (v23): rear mount, Secondary. The press drops a burst cloud, holding on lays a trail of puffs; both burn the
  // fuel (charges, 0.1 s units) themselves, so the router never consumes a charge (weapons/smokeItem.ts).
  smoke: def("smoke", "Smoke", "#b7bcc4", {
    weight: (pos, total) => rollWeight("smoke", pos, total),
    onPress: (ctx, owner, item) => pressSmoke(ctx, owner, item),
    onHold: (ctx, owner, item, dt) => holdSmoke(ctx, owner, item, dt),
    tick: (_ctx, _owner, item) => tickSmoke(item),
  }),
  // Grapple (v23): front mount, Front fire. A press throws the bolt (harpoon a car in the cone, else anchor on an obstacle, else a
  // miss); holding keeps the cable reeling / swinging, releasing lets go. It takes its charge itself and stays mounted until the
  // throw is over (weapons/grappleItem.ts).
  grapple: def("grapple", "Grapple", "#7fe0a8", {
    weight: (pos, total) => rollWeight("grapple", pos, total),
    onPress: (ctx, owner, item) => pressGrapple(ctx, owner, item),
    onHold: (_ctx, owner) => holdGrapple(owner),
    onRelease: (ctx, owner) => releaseGrapple(ctx, owner),
    tick: (ctx, owner, item, dt) => tickGrapple(ctx, owner, item, dt),
  }),
  // Gatling cannon: hold Primary; the trigger, aim and rounds all run in `tick` (weapons/gatling.ts), the press and the
  // hold only say "the button is down this tick". It uses no charge on the press: charges are rounds.
  gatling: def("gatling", "Gatling", "#ff9a3a", {
    weight: (pos, total) => rollWeight("gatling", pos, total),
    onPress(_ctx, owner) {
      owner.gun.held = true;
      return false;
    },
    onHold(_ctx, owner) {
      owner.gun.held = true;
    },
    tick(ctx, owner, item, dt) {
      gatlingTick(ctx, owner, item, dt);
      if (item.charges <= 0 && owner.loadout.roof === item) {
        owner.loadout.roof = null;
        resetGun(owner.gun);
      }
    },
  }),
  // Skyhammer (v26): roof, Primary. Climbs, flies over the field and dives on the best-placed other racer; never rolled
  // in 1st place or below 2 racers; refuses (keeps the charge) with no target or under cover (weapons/Skyhammer.ts)
  skyhammer: def("skyhammer", "Skyhammer", "#ff5a3a", {
    weight: (pos, total) => rollWeight("skyhammer", pos, total), // 0 for the leader (LEADER_NEVER_ROLLS)
    onPress: (ctx, owner) => pressSkyhammer(ctx, owner),
  }),
  // Bumper shields: passive (no button); the hit points, sector and life are TUNING.weapons.items.*.shield, the absorb
  // runs in Car.hp.absorb (loadoutAbsorb) and the ram in Car.postPhysics. Nothing to do per tick: the ttl is counted
  // down (and the shield dropped) by tickItems.
  ramplate: def("ramplate", "Ram plate", "#c8ced6", {
    weight: (pos, total) => rollWeight("ramplate", pos, total),
    onPress: () => false,
  }),
  rearguard: def("rearguard", "Rear guard", "#9fb4c8", {
    weight: (pos, total) => rollWeight("rearguard", pos, total),
    onPress: () => false,
  }),
};

/**
 * The item the box gives `car`, or null when nothing can be given (every item capped). Empty mounts come first: while
 * any mount is empty the roll is over the items for the empty mounts only. A full loadout still takes a box: a top-up has
 * full weight, a different item in that mount TUNING.weapons.replaceWeight, the same item at its cap 0 (pickupFactor). The last two items the car rolled (`car.recentRolls`) are
 * penalised (TUNING.weapons.repeatPenalty). Consumes one rng draw when it rolls.
 */
/** v0.60.1: an arena box's weight of `id` (`TUNING.arena.roll`, flat: nobody is "leading"). Items not listed weigh 1. */
function arenaRollWeight(id: ItemId): number {
  return (TUNING.arena.roll as Record<string, number>)[id] ?? 1;
}

export function rollItem(ctx: GameContext, car: Car): ItemId | null {
  const pos = ctx.racePosition(car);
  let total = 0; // racers only: parked dummies take no race position
  for (const c of ctx.cars) if (c.role === "racer") total++;
  const defs = Object.values(ITEMS);
  const penalty = TUNING.weapons.repeatPenalty;
  const weights = defs.map((d) => {
    const f = pickupFactor(car.loadout, d.id, car.spec.perk);
    if (f <= 0) return 0;
    if (d.id === "skyhammer" && (ctx.skyhammerLockS ?? 0) > 0) return 0; // supply cooldown after a launch (anyone's)
    const recent = car.recentRolls.indexOf(d.id);
    const rep = recent >= 0 && recent < penalty.length ? penalty[recent]! : 1;
    const w = ctx.arenaRoll ? arenaRollWeight(d.id) : d.weight(pos, total, car.loadout);
    return Math.max(0, w) * f * rep;
  });
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return null;
  let r = ctx.rng() * sum;
  for (let i = 0; i < defs.length; i++) {
    r -= weights[i]!;
    if (r < 0) return defs[i]!.id;
  }
  return defs[defs.length - 1]!.id;
}

/**
 * Gives `car` the item a box rolled: a top-up / empty mount, or a replacement of a different item on that mount (the
 * displaced item is gone: a gatling stops, a shield falls off as debris). Records the roll in `car.recentRolls`.
 * false = rejected (the same item at its cap).
 */
export function pickUpItem(car: Car, id: ItemId): boolean {
  const mode = pickupMode(car.loadout, id, car.spec.perk);
  if (mode === "none") return false;
  if (mode === "add") addItem(car.loadout, id, car.spec.perk);
  else {
    const slot = itemMeta(id).slot;
    const old = replaceItem(car.loadout, id, car.spec.perk);
    if (old !== null) {
      if (old.id === "gatling") resetGun(car.gun);
      if (slot !== "roof" && isShield(old)) car.expireShield(slot);
    }
  }
  car.pickCount++;
  car.lastPick = id;
  car.recentRolls.unshift(id);
  if (car.recentRolls.length > TUNING.weapons.repeatPenalty.length)
    car.recentRolls.length = TUNING.weapons.repeatPenalty.length;
  return true;
}

/** Items whose press only changes the car itself (fuel, shield timers, the gun trigger): a predicted press runs it for real. */
const CAR_LOCAL_PRESS: ReadonlySet<ItemId> = new Set<ItemId>(["boost", "gatling", "ramplate", "rearguard", "smoke"]);

/**
 * A press while the session predicts (GameContext.predicting: a client re-running its own car's tick): the car-local part
 * only (the charge, the cooldown, the Boost's fuel burn). Nothing is spawned, no lock is broken, no hazard dropped: those
 * belong to the server, which sends their results back in the car's state and the world snapshot.
 */
function predictedPress(ctx: GameContext, car: Car, item: MountedItem, d: ItemDef, aim: Aim): boolean {
  if (CAR_LOCAL_PRESS.has(d.id)) return d.onPress(ctx, car, item, aim);
  if (d.id === "grapple") return predictedPressGrapple(ctx, car, item);
  // the Skyhammer's refusals ("NO TARGET", "NO SKY") run on the client's view of the race (snapshot standings, its own cover ray)
  // and a refused press predicts nothing and keeps the charge, as on the server
  if (d.id === "skyhammer" && !skyhammerSolution(ctx, car).ok) return false;
  if (d.id === "darts") item.cooldown = TUNING.weapons.darts.cooldown;
  else if (d.id === "chainshot") item.cooldown = TUNING.weapons.chainshot.cooldown;
  else if (d.id === "flares") item.cooldown = TUNING.weapons.flares.cooldown;
  ctx.notePredictedPress?.(car, d.id, aim);
  return true;
}

/** Held state of the item buttons on the previous tick (edge detection), kept per racer by the session. */
export interface ButtonEdges {
  primary: boolean;
  secondary: boolean;
  front: boolean;
}

/**
 * One tick of button routing for `car`: for each button, the rising edge presses the item(s) it drives (onPress; a
 * charge is used when it returns true), a held button calls onHold, the falling edge onRelease. Updates `edges` to
 * this tick's state. `Look back` held makes the aim "back".
 */
export function routeItemInput(
  ctx: GameContext,
  car: Car,
  edges: ButtonEdges,
  input: Pick<InputState, "useItem" | "useSecondary" | "useFront" | "lookBack">,
  dt: number,
): void {
  const aim: Aim = input.lookBack ? "back" : "front";
  car.lookBackHeld = input.lookBack;
  const buttons: [ItemButton, boolean, boolean][] = [
    ["primary", input.useItem, edges.primary],
    ["secondary", input.useSecondary, edges.secondary],
    ["front", input.useFront, edges.front],
  ];
  for (const [button, down, was] of buttons) {
    for (const slot of MOUNT_SLOTS) {
      const item = car.loadout[slot];
      if (item === null) continue;
      const d = ITEMS[item.id];
      if (d.button !== button) continue;
      if (down && !was) {
        if (
          item.cooldown <= 0 &&
          (ctx.predicting ? predictedPress(ctx, car, item, d, aim) : d.onPress(ctx, car, item, aim))
        )
          consumeCharge(car.loadout, slot);
      } else if (down) {
        d.onHold?.(ctx, car, item, dt);
      } else if (was) {
        d.onRelease?.(ctx, car, item);
      }
    }
  }
  edges.primary = input.useItem;
  edges.secondary = input.useSecondary;
  edges.front = input.useFront;
}

/** Per racing tick: cooldowns, lifetimes (an item whose ttl runs out falls off) and each item's `tick` hook. */
export function tickItems(ctx: GameContext, car: Car, dt: number): void {
  if (!ctx.predicting) dropStaleThrow(ctx, car);
  for (const slot of MOUNT_SLOTS) {
    const item = car.loadout[slot];
    if (item === null) continue;
    if (item.cooldown > 0) item.cooldown = Math.max(0, item.cooldown - dt);
    if (!ctx.predicting) ITEMS[item.id].tick?.(ctx, car, item, dt); // the gatling fires and hits: server only
    if (item.ttl > 0) {
      item.ttl -= dt;
      if (item.ttl <= 0) {
        car.loadout[slot] = null;
        if (slot !== "roof" && itemMeta(item.id).shield) car.expireShield(slot); // falls off: debris like a break
      }
    }
  }
  if (car.loadout.roof?.id !== "gatling") resetGun(car.gun); // no gatling mounted: nothing spins, nothing aims
}
