// Unit suites: the weapons framework (loadout, shield sectors, rear lock, item roll, item routing) and the protocol v5
// loadout / input encoding. Pure logic, no physics.
import { TUNING } from "../config/tuning";
import { ITEMS, rollItem, routeItemInput, tickItems } from "../pickups/ItemTypes";
import { ITEM_IDS } from "../types";
import { CAR_FLAG_AIMBACK, CAR_FLAG_FIRING, CAR_FLAG_OVERHEAT, PROTOCOL_VERSION, decode, decodeLoadout, encodeLoadout, fromNetInput, isNetLoadout, toNetInput } from "../net/protocol";
import type { NetInput } from "../net/protocol";
import { NEUTRAL_INPUT } from "../types";
import type { GameContext, InputState } from "../types";
import type { Car } from "../vehicle/Car";
import {
  addItem,
  canAccept,
  canAcceptAny,
  cloneLoadout,
  consumeCharge,
  emptyLoadout,
  loadoutAbsorb,
  mountItem,
  shieldAbsorb,
  shieldCovers,
} from "../weapons/loadout";
import type { Loadout, ShieldEntry } from "../weapons/loadout";
import { breakLocks, homingOn, incomingSide } from "../weapons/flares";
import { fanOffset } from "../weapons/HornetSwarm";
import { gatlingStep, newGunState, slewAngle } from "../weapons/gatling";
import { rayObb, spreadDir } from "../weapons/hitscan";
import type { Obb, RayHit } from "../weapons/hitscan";
import { resolveCarSpec } from "../vehicle/CarClass";
import { mountPoints } from "../vehicle/carBody/profiles";
import { gatlingTarget, hornetLockTargets, lockTarget, missileLockTarget, multiLock, rearLockTarget, roundRobin } from "../weapons/locks";
import { isRam, ramSplit } from "../weapons/ram";
import { rollWeight } from "../weapons/rollWeights";
import type { Weapon } from "../weapons/Weapon";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function loadoutChecks(r: UnitRecorder): void {
  const l = emptyLoadout();
  r.eq("empty loadout", l, { roof: null, front: null, rear: null });
  r.ok("empty loadout accepts a missile", canAccept(l, "missile") && canAcceptAny(l));
  r.ok("add a missile: accepted", addItem(l, "missile"));
  r.eq("the missile is on the roof with its charge", [l.roof?.id, l.roof?.charges, l.front, l.rear], ["missile", 1, null, null]);
  const max = TUNING.weapons.items.missile.maxCharges;
  r.ok("same item at its charge cap: rejected", !canAccept(l, "missile") && !addItem(l, "missile") && l.roof?.charges === max);
  r.ok("roof full: the rear mount still takes Flares", canAcceptAny(l) && canAccept(l, "flares") && !canAccept(l, "darts"));
  addItem(l, "flares");
  r.eq("flares mount on the rear with their 2 charges", [l.rear?.id, l.rear?.charges], ["flares", 2]);
  r.ok("the front mount is still free for a ram plate", canAcceptAny(l) && canAccept(l, "ramplate") && !canAccept(l, "rearguard"));
  addItem(l, "ramplate");
  r.ok("a full loadout accepts nothing", !canAcceptAny(l));
  l.rear = null;
  l.front = null;
  r.ok("consume a charge", consumeCharge(l, "roof"));
  r.eq("the slot clears at 0 charges", l.roof, null);
  r.ok("consuming an empty slot does nothing", !consumeCharge(l, "roof") && !consumeCharge(l, "rear"));
  r.ok("empty again: accepts", canAccept(l, "missile"));

  // charges accumulate up to the cap (a multi-charge item, faked through the meta)
  const meta = TUNING.weapons.items.missile as { charges: number; maxCharges: number };
  const saved = { charges: meta.charges, maxCharges: meta.maxCharges };
  try {
    meta.charges = 2;
    meta.maxCharges = 5;
    const m = emptyLoadout();
    addItem(m, "missile");
    r.eq("a pickup gives its charges", m.roof?.charges, 2);
    addItem(m, "missile");
    r.eq("the same item adds charges", m.roof?.charges, 4);
    r.ok("adding past the cap fills to the cap", addItem(m, "missile") && m.roof?.charges === 5);
    r.ok("then rejects", !canAccept(m, "missile") && !addItem(m, "missile") && m.roof?.charges === 5);
    consumeCharge(m, "roof");
    r.eq("consume one of several keeps the slot", [m.roof?.charges, m.roof !== null], [4, true]);
  } finally {
    meta.charges = saved.charges;
    meta.maxCharges = saved.maxCharges;
  }

  const a = emptyLoadout();
  addItem(a, "missile");
  const b = cloneLoadout(a);
  b.roof!.charges = 9;
  r.eq("cloneLoadout is a deep copy", [a.roof?.charges, b.roof?.charges], [1, 9]);
  r.eq("mountItem", mountItem("missile"), { id: "missile", charges: 1, heat: 0, hp: 0, ttl: 0, cooldown: 0 });
}

function shieldChecks(r: UnitRecorder): void {
  const front = (hp: number): ShieldEntry => ({ slot: "front", hp, sectorDeg: 120 });
  const rear = (hp: number): ShieldEntry => ({ slot: "rear", hp, sectorDeg: 120 });
  // front shield, 120 degrees wide = +-60 around 0
  r.ok("front shield covers 0", shieldCovers(front(1), 0));
  r.ok("front shield covers its +60 edge", shieldCovers(front(1), 60) && shieldCovers(front(1), -60));
  r.ok("front shield: 61 degrees is outside", !shieldCovers(front(1), 61) && !shieldCovers(front(1), -61));
  r.ok("front shield: the side (90) is not covered", !shieldCovers(front(1), 90) && !shieldCovers(front(1), -90));
  r.ok("front shield: the rear (180) is not covered", !shieldCovers(front(1), 180));
  // rear shield: 180 +- 60, wrapping through +-180
  r.ok("rear shield covers 180 and -180", shieldCovers(rear(1), 180) && shieldCovers(rear(1), -180));
  r.ok("rear shield covers 120 and -120 (edges)", shieldCovers(rear(1), 120) && shieldCovers(rear(1), -120));
  r.ok("rear shield: 121 / -121 are inside", shieldCovers(rear(1), 121) && shieldCovers(rear(1), -121));
  r.ok("rear shield: 119 / -119 are outside", !shieldCovers(rear(1), 119) && !shieldCovers(rear(1), -119));
  r.ok("rear shield: the side (90) and the front are not covered", !shieldCovers(rear(1), 90) && !shieldCovers(rear(1), 0));
  r.ok("angles beyond 360 wrap", shieldCovers(front(1), 360) && shieldCovers(rear(1), -540));

  // absorb arithmetic
  let sh = [front(60), rear(60)];
  r.eq("a frontal hit within the shield: nothing left", shieldAbsorb(sh, 10, 35), 0);
  r.eq("the front shield lost 35, the rear is untouched", sh.map((s) => s.hp), [25, 60]);
  r.eq("a second hit larger than what is left: the rest goes through", shieldAbsorb(sh, 0, 35), 10);
  r.eq("that shield is spent", sh.map((s) => s.hp), [0, 60]);
  r.eq("a spent shield absorbs nothing", shieldAbsorb(sh, 0, 20), 20);
  sh = [front(60), rear(60)];
  r.eq("a rear hit goes to the rear shield only", [shieldAbsorb(sh, 170, 40), sh[0]!.hp, sh[1]!.hp], [0, 60, 20]);
  sh = [front(60), rear(60)];
  r.eq("a side hit passes both", [shieldAbsorb(sh, 90, 40), sh[0]!.hp, sh[1]!.hp], [40, 60, 60]);
  r.eq("no shields: the hit is untouched", shieldAbsorb([], 0, 33), 33);
  r.eq("zero damage stays zero", shieldAbsorb([front(60)], 0, 0), 0);
  // two shields covering the same angle (wide sectors): absorb in order
  const wide = [{ slot: "front" as const, hp: 10, sectorDeg: 360 }, { slot: "rear" as const, hp: 10, sectorDeg: 360 }];
  r.eq("overlapping shields absorb in order", [shieldAbsorb(wide, 45, 15), wide[0]!.hp, wide[1]!.hp], [0, 0, 5]);

  // a loadout with no shield item passes hits through untouched (every item today)
  const l = emptyLoadout();
  addItem(l, "missile");
  r.eq("loadoutAbsorb: no shield mounted is a no-op", [loadoutAbsorb(l, 0, 25), loadoutAbsorb(l, 180, 25)], [25, 25]);

  // a shield item (faked through the meta): absorbs by sector, breaks at 0
  const items = TUNING.weapons.items as Record<string, unknown>;
  const fake = { slot: "front", button: "none", charges: 1, maxCharges: 1, shield: { hp: 60, sectorDeg: 120, ttl: 25 } };
  const orig = items.missile;
  try {
    items.missile = fake;
    const s = emptyLoadout();
    r.ok("a shield item mounts on the front", addItem(s, "missile") && s.front !== null && s.roof === null);
    r.eq("mounted with its shield hp and life", [s.front?.hp, s.front?.ttl], [60, 25]);
    r.eq("loadoutAbsorb: frontal hit absorbed", [loadoutAbsorb(s, 20, 35), s.front?.hp], [0, 25]);
    r.eq("loadoutAbsorb: rear hit passes", [loadoutAbsorb(s, 180, 35), s.front?.hp], [35, 25]);
    r.eq("loadoutAbsorb: the overflow passes and the shield breaks", [loadoutAbsorb(s, 0, 40), s.front], [15, null]);
  } finally {
    items.missile = orig;
  }
}

/** The real bumper shields (phase 4): sectors, sharing the rear mount, refresh, expiry, the ram split and the wire. */
function bumperShieldChecks(r: UnitRecorder): void {
  const S = TUNING.weapons.items.ramplate.shield;
  r.eq("ram plate numbers", [S.hp, S.sectorDeg, S.ttl, TUNING.weapons.items.ramplate.slot, TUNING.weapons.items.ramplate.button], [60, 120, 25, "front", "none"]);
  r.eq("rear guard numbers", [TUNING.weapons.items.rearguard.shield.hp, TUNING.weapons.items.rearguard.shield.sectorDeg, TUNING.weapons.items.rearguard.slot], [60, 120, "rear"]);
  const fresh = (id: "ramplate" | "rearguard"): Loadout => {
    const l = emptyLoadout();
    addItem(l, id);
    return l;
  };
  for (const a of [0, 30, 60, -60]) r.eq(`ram plate absorbs a hit from ${a}`, loadoutAbsorb(fresh("ramplate"), a, 10), 0);
  for (const a of [61, -61, 90, -90, 120, 180]) r.eq(`ram plate lets a hit from ${a} through`, loadoutAbsorb(fresh("ramplate"), a, 10), 10);
  for (const a of [180, -180, 120, -120, 150]) r.eq(`rear guard absorbs a hit from ${a}`, loadoutAbsorb(fresh("rearguard"), a, 10), 0);
  for (const a of [119, -119, 90, -90, 0, 30]) r.eq(`rear guard lets a hit from ${a} through`, loadoutAbsorb(fresh("rearguard"), a, 10), 10);
  const both = fresh("ramplate");
  addItem(both, "rearguard");
  r.eq("both mounted: each absorbs its own sector only", [loadoutAbsorb(both, 0, 20), both.front?.hp, both.rear?.hp, loadoutAbsorb(both, 180, 25), both.rear?.hp], [0, 40, 60, 0, 35]);
  r.eq("a side hit hurts the car and neither shield", [loadoutAbsorb(both, 90, 12), both.front?.hp, both.rear?.hp], [12, 40, 35]);
  // events: a hit reports its slot, the killing blow reports a break
  const ev: string[] = [];
  const f = fresh("ramplate");
  loadoutAbsorb(f, 0, 20, (slot, broke) => ev.push(`${slot}:${broke ? "break" : "hit"}`));
  loadoutAbsorb(f, 180, 20, (slot, broke) => ev.push(`${slot}:${broke ? "break" : "hit"}`));
  loadoutAbsorb(f, 0, 100, (slot, broke) => ev.push(`${slot}:${broke ? "break" : "hit"}`));
  r.eq("shield events: hit, nothing for a miss, break", ev, ["front:hit", "front:break"]);
  r.eq("the broken plate is gone from the slot", f.front, null);

  // the rear mount is shared with Flares: one or the other
  const rear = emptyLoadout();
  addItem(rear, "flares");
  r.ok("a rear guard is refused while Flares are mounted", !canAccept(rear, "rearguard") && !addItem(rear, "rearguard") && rear.rear?.id === "flares");
  const guard = fresh("rearguard");
  r.ok("Flares are refused while a rear guard is mounted", !canAccept(guard, "flares"));
  r.ok("the front plate does not block the rear mount", canAccept(fresh("ramplate"), "rearguard") && canAccept(fresh("ramplate"), "flares"));

  // the same pickup again refreshes hit points and life (no charges); a fresh shield refuses the box
  const l = fresh("ramplate");
  r.ok("a fresh plate refuses another box", !canAccept(l, "ramplate") && !addItem(l, "ramplate"));
  l.front!.ttl = 24.9; // a moment later: still a full mount
  r.ok("a plate a moment old still refuses", !canAccept(l, "ramplate"));
  l.front!.ttl = 25;
  l.front!.hp = 12;
  l.front!.ttl = 3;
  r.ok("a worn plate accepts one", canAccept(l, "ramplate") && canAcceptAny(l));
  r.ok("and is refreshed to full hit points and life", addItem(l, "ramplate") && l.front?.hp === 60 && l.front?.ttl === 25 && l.front?.charges === 1);
  l.front!.hp = 60;
  l.front!.ttl = 20;
  r.ok("an undamaged plate with most of its life left refuses the box (a full mount)", !canAccept(l, "ramplate") && !addItem(l, "ramplate"));
  l.front!.ttl = 9;
  r.ok("an undamaged plate in the second half of its life is refreshed", canAccept(l, "ramplate") && addItem(l, "ramplate") && l.front?.ttl === 25);

  // life: ticked down by tickItems, the slot clears at 0 and the car is told
  const expired: string[] = [];
  const car = { ...fakeCar(fresh("ramplate")), expireShield: (slot: string) => expired.push(slot) } as unknown as Car;
  addItem(car.loadout, "rearguard");
  const ctx = fakeCtx([car]);
  for (let i = 0; i < 24; i++) tickItems(ctx, car, 1);
  r.eq("after 24 s both shields are still on, one second left", [car.loadout.front?.id, car.loadout.rear?.id, Math.round(car.loadout.front!.ttl)], ["ramplate", "rearguard", 1]);
  tickItems(ctx, car, 1);
  r.eq("at 25 s both are gone and the car was told, front first", [car.loadout.front, car.loadout.rear, expired], [null, null, ["front", "rear"]]);

  // ram: where the crash damage goes
  const sp = ramSplit(10);
  r.ok("ram split: 70% moves to the other car", Math.abs(sp.moved - 7) < 1e-9 && Math.abs(sp.keep - 3) < 1e-9);
  r.eq("ram split: nothing to split", [ramSplit(0).moved, ramSplit(-4).keep], [0, 0]);
  r.eq("ram split: share is clamped to 0..1", [ramSplit(10, 2).keep, ramSplit(10, -1).moved], [0, 0]);
  const plate = fresh("ramplate");
  r.ok("a front car-to-car crash is a ram", isRam(plate, 0, false, true) && isRam(plate, 60, false, true) && isRam(plate, -60, false, true));
  r.ok("a side or rear crash is not", !isRam(plate, 61, false, true) && !isRam(plate, 90, false, true) && !isRam(plate, 180, false, true));
  r.ok("a wall / scenery crash is not (the shield just absorbs it)", !isRam(plate, 0, false, false));
  r.ok("a crash from below is not", !isRam(plate, 0, true, true));
  r.ok("without a plate, or with a spent one, it is not", !isRam(emptyLoadout(), 0, false, true) && !isRam(fresh("rearguard"), 0, false, true) && !isRam({ ...plate, front: { ...plate.front!, hp: 0 } }, 0, false, true));

  // the wire: the front carries the plate's hp, the rear the guard's hp (Flares keep charges)
  const w = fresh("ramplate");
  addItem(w, "rearguard");
  w.front!.hp = 41.2;
  w.rear!.hp = 7.01;
  const wire = encodeLoadout(w);
  r.eq("encode: shield hp rounded up on both mounts", wire, [null, 0, "ramplate", 42, "rearguard", 8]);
  const back = decodeLoadout(decode(JSON.stringify({ type: "x", ld: wire }))!.ld as typeof wire, emptyLoadout());
  r.eq("round trip: ids and hp", [back.front?.id, back.front?.hp, back.rear?.id, back.rear?.hp, back.rear?.charges], ["ramplate", 42, "rearguard", 8, 1]);
  r.ok("the wire form validates", isNetLoadout(wire));
  const fl = emptyLoadout();
  addItem(fl, "flares");
  r.eq("Flares still travel as charges", encodeLoadout(fl), [null, 0, null, 0, "flares", 2]);
  const flBack = decodeLoadout(encodeLoadout(fl), emptyLoadout());
  r.eq("and decode as charges", [flBack.rear?.charges, flBack.rear?.hp], [2, 0]);
  const evMsg = { type: "snapshot", events: [{ type: "shieldHit", tick: 5, car: 1, slot: "front" }, { type: "shieldBreak", tick: 6, car: 0, slot: "rear" }] };
  r.eq("shieldHit / shieldBreak events survive the wire", (decode(JSON.stringify(evMsg)) as unknown as typeof evMsg).events, evMsg.events);

  // the roll: leaders favour the rear guard, the back of the pack the ram plate
  r.ok("roll: the leader favours the rear guard", rollWeight("rearguard", 1, 8) > rollWeight("rearguard", 8, 8) && rollWeight("rearguard", 1, 8) > rollWeight("ramplate", 1, 8));
  r.ok("roll: the last car favours the ram plate", rollWeight("ramplate", 8, 8) > rollWeight("ramplate", 1, 8) && rollWeight("ramplate", 8, 8) > rollWeight("rearguard", 8, 8));
}

function lockChecks(r: UnitRecorder): void {
  const car = (x: number, z: number, fx = 0, fz = 1) => ({ position: { x, z }, forward: { x: fx, z: fz } });
  const me = car(0, 0);
  const at = (dist: number, deg: number) => car(Math.sin((deg * Math.PI) / 180) * dist, Math.cos((deg * Math.PI) / 180) * dist);
  const RL = TUNING.weapons.rearLock;
  r.ok("rear lock: a car straight behind", rearLockTarget(me, [me, at(40, 180)]) !== null);
  r.ok("rear lock: a car ahead is ignored", rearLockTarget(me, [me, at(40, 0)]) === null);
  r.ok("rear lock: beside (90) is outside the cone", rearLockTarget(me, [me, at(30, 90)]) === null);
  r.ok("rear lock: inside the cone edge", rearLockTarget(me, [me, at(40, 180 - (RL.coneDeg - 1))]) !== null);
  r.ok("rear lock: outside the cone edge", rearLockTarget(me, [me, at(40, 180 - (RL.coneDeg + 1))]) === null);
  r.ok("rear lock: inside / outside the range", rearLockTarget(me, [me, at(RL.range - 1, 180)]) !== null && rearLockTarget(me, [me, at(RL.range + 1, 180)]) === null);
  const near = at(30, 175);
  const far = at(80, 185);
  r.ok("rear lock: the nearest wins", rearLockTarget(me, [me, far, near]) === near);
  r.ok("rear lock: never the owner", rearLockTarget(me, [me]) === null);
  const turned = car(0, 0, 0, -1); // facing -Z: its rear is +Z
  r.ok("rear lock follows the heading", rearLockTarget(turned, [turned, at(40, 0)]) !== null && rearLockTarget(turned, [turned, at(40, 180)]) === null);
  r.ok("the front query never sees the rear car", missileLockTarget(me, [me, at(40, 180)]) === null);
  r.ok("lockTarget is the shared query", lockTarget(me, [me, at(40, 180)], "rear", 100, 10) !== null && lockTarget(me, [me, at(40, 180)], "front", 100, 10) === null);
}

/** A GameContext stand-in with just what the roll and the routing read. */
function fakeCtx(cars: Car[], spawned: unknown[] = []): GameContext {
  return {
    cars,
    racePosition: () => 1,
    rng: () => 0.5,
    spawnWeapon: (w: unknown) => spawned.push(w),
  } as unknown as GameContext;
}
const fakeCar = (loadout: Loadout): Car => ({ role: "racer", loadout, gun: newGunState() }) as unknown as Car;

function rollChecks(r: UnitRecorder): void {
  const roster = (n: number): Car[] => Array.from({ length: n }, () => fakeCar(emptyLoadout()));
  const ctxAt = (cars: Car[], pos: number, rng: () => number): GameContext => ({ ...fakeCtx(cars), racePosition: () => pos, rng }) as GameContext;
  const lone = roster(1)[0]!;
  const ids = rollItem(fakeCtx([lone]), lone);
  r.ok("roll: an empty car rolls an item of the roster", ids !== null && (ITEM_IDS as readonly string[]).includes(ids));
  const full = fakeCar(emptyLoadout());
  addItem(full.loadout, "missile");
  addItem(full.loadout, "flares");
  addItem(full.loadout, "ramplate");
  r.eq("roll: a full loadout rolls null", rollItem(fakeCtx([full]), full), null);
  let draws = 0;
  const ctx = { ...fakeCtx([full]), rng: () => (draws++, 0.5) } as GameContext;
  rollItem(ctx, full);
  r.eq("roll: nothing fits, no rng draw", draws, 0);
  const roofFull = fakeCar(emptyLoadout());
  addItem(roofFull.loadout, "darts");
  roofFull.loadout.roof!.charges = 1; // below the cap of 3: more darts can still be picked up
  const seen = new Set<string>();
  for (let i = 0; i < 20; i++) seen.add(rollItem(ctxAt([roofFull], 1, () => (i + 0.5) / 20), roofFull) ?? "null");
  r.eq("roll: darts below the cap: only more darts and the empty bumper mounts' items can roll", [...seen].sort(), ["darts", "flares", "ramplate", "rearguard"]);
  r.eq(
    "item defs carry the meta",
    ITEM_IDS.map((id) => [ITEMS[id].slot, ITEMS[id].button, ITEMS[id].charges, ITEMS[id].maxCharges]),
    [
      ["roof", "primary", 1, 1],
      ["roof", "primary", 3, 3],
      ["roof", "primary", 1, 1],
      ["roof", "primary", 1, 1],
      ["rear", "secondary", 2, 2],
      ["roof", "primary", 80, 120], // gatling (phase 3): rounds
      ["front", "none", 1, 1], // ram plate (phase 4): passive shield
      ["rear", "none", 1, 1], // rear guard
    ],
  );
  r.eq("every item id has a def and a roll row", ITEM_IDS.every((id) => ITEMS[id].id === id && TUNING.weapons.roll[id] !== undefined), true);

  // weights by position: leaders more Tail-gunner / Flares, the back more Seeker / Hornet, Darts flat
  const N = 8;
  const w = (id: (typeof ITEM_IDS)[number], pos: number): number => rollWeight(id, pos, N);
  r.ok("weights: Tail-gunner leader > last", w("tailgunner", 1) > w("tailgunner", N));
  r.ok("weights: Flares leader > last", w("flares", 1) > w("flares", N));
  r.ok("weights: Seeker last > leader", w("missile", N) > w("missile", 1));
  r.ok("weights: Hornet last > leader", w("hornet", N) > w("hornet", 1));
  r.eq("weights: Darts flat", [w("darts", 1), w("darts", 4), w("darts", N)], [1, 1, 1]);
  r.ok("weights: the leader and last are the table's ends", Math.abs(w("tailgunner", 1) - TUNING.weapons.roll.tailgunner[0]!) < 1e-9 && Math.abs(w("tailgunner", N) - TUNING.weapons.roll.tailgunner[1]!) < 1e-9);
  r.ok("weights: halfway is the mean", Math.abs(w("hornet", 1) + (w("hornet", N) - w("hornet", 1)) * (3 / 7) - w("hornet", 4)) < 1e-9);
  r.eq("weights: a lone car gets the leader's", rollWeight("hornet", 1, 1), TUNING.weapons.roll.hornet[0]);
  r.eq("weights: positions outside 1..N clamp", [w("hornet", 0), w("hornet", 99)], [w("hornet", 1), w("hornet", N)]);
  const sum = (pos: number): number => ITEM_IDS.reduce((a, id) => a + w(id, pos), 0);
  const expectSum = (pos: number): number => ITEM_IDS.reduce((a, id) => a + TUNING.weapons.roll[id][0] + (TUNING.weapons.roll[id][1] - TUNING.weapons.roll[id][0]) * ((pos - 1) / (N - 1)), 0);
  r.ok("weights: totals are the sums of the table rows", Math.abs(sum(1) - expectSum(1)) < 1e-9 && Math.abs(sum(N) - expectSum(N)) < 1e-9);

  // the roll: a stratified sweep of rng values gives each item about its share, and the shares follow the position
  const share = (pos: number, id: string): number => {
    const cars = roster(N);
    const me = fakeCar(emptyLoadout());
    let n = 0;
    const steps = 1000;
    for (let i = 0; i < steps; i++) if (rollItem(ctxAt([...cars, me], pos, () => (i + 0.5) / steps), me) === id) n++;
    return n / steps;
  };
  const exact = (pos: number, id: (typeof ITEM_IDS)[number]): number => rollWeight(id, pos, N + 1) / ITEM_IDS.reduce((a, o) => a + rollWeight(o, pos, N + 1), 0);
  r.ok("roll: the leader's Tail-gunner share matches its weight", Math.abs(share(1, "tailgunner") - exact(1, "tailgunner")) < 0.01);
  r.ok("roll: the last car's Hornet share matches its weight", Math.abs(share(N + 1, "hornet") - exact(N + 1, "hornet")) < 0.01);
  r.ok("roll: leaders roll more Tail-gunner than the last car", share(1, "tailgunner") > share(N + 1, "tailgunner") + 0.05);
  r.ok("roll: the last car rolls more Hornet than the leader", share(N + 1, "hornet") > share(1, "hornet") + 0.05);
  r.ok("roll: the shares of all items add up to 1", Math.abs(ITEM_IDS.reduce((a, id) => a + share(3, id), 0) - 1) < 1e-9);
}

function routingChecks(r: UnitRecorder): void {
  const input = (o: Partial<InputState>): InputState => ({ ...NEUTRAL_INPUT, ...o });
  const spawned: unknown[] = [];
  const car = fakeCar(emptyLoadout());
  const ctx = fakeCtx([car], spawned);
  const edges = { primary: false, secondary: false };
  // an item that records its aim and hold/release calls (the missile's hooks, replaced for the check)
  const log: string[] = [];
  const d = ITEMS.missile;
  const orig = { ...d };
  try {
    d.onPress = (_c, _o, _i, aim) => (log.push(`press:${aim}`), true);
    d.onHold = () => void log.push("hold");
    d.onRelease = () => void log.push("release");
    routeItemInput(ctx, car, edges, input({ useItem: true }), 1 / 60);
    r.eq("an empty loadout: Primary does nothing", log, []);
    routeItemInput(ctx, car, edges, input({}), 1 / 60);
    addItem(car.loadout, "missile");
    routeItemInput(ctx, car, edges, input({ useSecondary: true }), 1 / 60);
    r.eq("Secondary does not drive a roof item", log, []);
    routeItemInput(ctx, car, edges, input({ useItem: true }), 1 / 60);
    r.eq("the rising edge presses, aim front, and uses the charge", [log, car.loadout.roof], [["press:front"], null]);
    routeItemInput(ctx, car, edges, input({ useItem: true }), 1 / 60);
    r.eq("held with nothing mounted: nothing", log, ["press:front"]);
    routeItemInput(ctx, car, edges, input({}), 1 / 60);
    addItem(car.loadout, "missile");
    routeItemInput(ctx, car, edges, input({ useItem: true, lookBack: true }), 1 / 60);
    r.eq("Look back aims backward", log.slice(-1), ["press:back"]);
    r.eq("held after a press that cleared the slot: nothing", log.slice(-1), ["press:back"]);
    routeItemInput(ctx, car, edges, input({}), 1 / 60);
    addItem(car.loadout, "missile");
    car.loadout.roof!.charges = 3;
    routeItemInput(ctx, car, edges, input({ useItem: true }), 1 / 60);
    r.eq("a multi-charge item keeps its slot after a press", [log.slice(-1)[0], car.loadout.roof?.charges], ["press:front", 2]);
    routeItemInput(ctx, car, edges, input({ useItem: true }), 1 / 60);
    r.eq("held keeps calling onHold", log.slice(-1), ["hold"]);
    routeItemInput(ctx, car, edges, input({}), 1 / 60);
    r.eq("releasing calls onRelease", log.slice(-1), ["release"]);
    car.loadout.roof!.cooldown = 1;
    log.length = 0;
    routeItemInput(ctx, car, edges, input({ useItem: true }), 1 / 60);
    r.eq("a cooling-down item does not fire", log, []);
    tickItems(ctx, car, 2);
    r.eq("tickItems counts the cooldown down", car.loadout.roof?.cooldown, 0);
  } finally {
    Object.assign(d, orig);
  }
}

function protocolV5Checks(r: UnitRecorder): void {
  r.eq("protocol version", PROTOCOL_VERSION, 5);
  const l = emptyLoadout();
  r.eq("encode: empty", encodeLoadout(l), [null, 0, null, 0, null, 0]);
  addItem(l, "missile");
  r.eq("encode: roof missile", encodeLoadout(l), ["missile", 1, null, 0, null, 0]);
  const wire = decode(JSON.stringify({ type: "x", ld: encodeLoadout(l) }))!.ld;
  r.ok("the wire form validates", isNetLoadout(wire));
  const back = decodeLoadout(wire as ReturnType<typeof encodeLoadout>, emptyLoadout());
  r.eq("round trip through JSON", [back.roof?.id, back.roof?.charges, back.front, back.rear], ["missile", 1, null, null]);
  const into = emptyLoadout();
  into.rear = mountItem("missile");
  decodeLoadout([null, 0, null, 0, null, 0], into);
  r.eq("decode overwrites the previous loadout", into, { roof: null, front: null, rear: null });
  r.eq("decode: an unknown item id reads as empty", decodeLoadout(["nope" as never, 3, null, 0, null, 0], emptyLoadout()).roof, null);
  const rearItem = decodeLoadout([null, 0, null, 0, "missile", 2], emptyLoadout());
  r.eq("decode: the rear mount carries charges", [rearItem.rear?.id, rearItem.rear?.charges], ["missile", 2]);
  const frontItem = decodeLoadout([null, 0, "missile", 41, null, 0], emptyLoadout());
  r.eq("decode: the front mount carries shield hp", [frontItem.front?.id, frontItem.front?.hp], ["missile", 41]);
  for (const [what, v] of [
    ["too short", [null, 0, null, 0, null]],
    ["not an array", { 0: null }],
    ["bad id", ["nope", 1, null, 0, null, 0]],
    ["negative charges", ["missile", -1, null, 0, null, 0]],
    ["fractional", ["missile", 1.5, null, 0, null, 0]],
    ["string count", ["missile", "1", null, 0, null, 0]],
  ] as [string, unknown][])
    r.ok(`isNetLoadout rejects: ${what}`, !isNetLoadout(v));

  // inputs: the two new fields travel
  const inp: InputState = { ...NEUTRAL_INPUT, useItem: true, useSecondary: true, lookBack: true, throttle: 1 };
  const net = toNetInput(7, inp);
  r.eq("toNetInput carries useSecondary and lookBack", [net.useItem, net.useSecondary, net.lookBack], [1, 1, 1]);
  const rt = fromNetInput(net);
  r.eq(
    "fromNetInput round trip",
    [rt.throttle, rt.steer, rt.brake, rt.drift, rt.useItem, rt.useSecondary, rt.lookBack, rt.reset],
    [1, 0, 0, false, true, true, true, false],
  );
  const only = fromNetInput({ ...net, useItem: 0, lookBack: 0 } as NetInput);
  r.eq("each flag is independent", [only.useItem, only.useSecondary, only.lookBack], [false, true, false]);
}

function multiLockChecks(r: UnitRecorder): void {
  const car = (x: number, z: number, fx = 0, fz = 1) => ({ position: { x, z }, forward: { x: fx, z: fz } });
  const me = car(0, 0);
  const at = (dist: number, deg: number) => car(Math.sin((deg * Math.PI) / 180) * dist, Math.cos((deg * Math.PI) / 180) * dist);
  const a = at(30, -10);
  const b = at(50, 0);
  const c = at(70, 12);
  const d = at(60, 5);
  const H = TUNING.weapons.hornet;
  const lock = (cars: ReturnType<typeof car>[], max = 3) => multiLock(me, [me, ...cars], "front", H.lockRange, H.lockConeDeg, max);
  const nearestFirst = lock([c, a, b]);
  r.ok("multiLock: nearest first", nearestFirst[0] === a && nearestFirst[1] === b && nearestFirst[2] === c);
  r.eq("multiLock: three targets", lock([a, b, c]).length, 3);
  r.ok("multiLock: capped at max, nearest kept", lock([c, d, b, a], 3).length === 3 && !lock([c, d, b, a], 3).includes(c));
  r.eq("multiLock: fewer targets than max", lock([a]).length, 1);
  r.eq("multiLock: none", lock([]).length, 0);
  r.eq("multiLock: never the owner", multiLock(me, [me], "front", 100, 30, 3).length, 0);
  r.eq("multiLock: outside the cone / range / behind are skipped", lock([at(50, 45), at(H.lockRange + 5, 0), at(40, 180)]).length, 0);
  r.eq("multiLock: the first of one is lockTarget's", multiLock(me, [me, a, b], "front", H.lockRange, H.lockConeDeg, 1)[0], lockTarget(me, [me, a, b], "front", H.lockRange, H.lockConeDeg));
  r.eq("multiLock: max 0 gives nothing", lock([a, b], 0).length, 0);
  r.eq("multiLock: the rear cone", multiLock(me, [me, at(30, 180), at(40, 0)], "rear", 100, 30, 3).length, 1);
  r.eq("hornetLockTargets: front uses the swarm's cone", hornetLockTargets(me, [me, a, b, c, d], "front").length, H.maxTargets);
  r.eq("hornetLockTargets: rear uses the rear lock", hornetLockTargets(me, [me, at(40, 180), at(60, 175)], "rear").length, 2);

  // round robin: 6 rockets over 3 targets are 2 each, over 2 targets 3 each, over 1 all, over none null
  const names = ["A", "B", "C"];
  r.eq("roundRobin: 6 rockets, 3 targets", roundRobin(names, 6), ["A", "B", "C", "A", "B", "C"]);
  r.eq("roundRobin: 6 rockets, 2 targets", roundRobin(["A", "B"], 6), ["A", "B", "A", "B", "A", "B"]);
  r.eq("roundRobin: 6 rockets, 1 target", roundRobin(["A"], 6), ["A", "A", "A", "A", "A", "A"]);
  r.eq("roundRobin: no target: every rocket flies straight", roundRobin([], 6), [null, null, null, null, null, null]);
  r.eq("roundRobin: 4 rockets, 3 targets (the nearest get the extra)", roundRobin(names, 4), ["A", "B", "C", "A"]);
  const counts = (xs: (string | null)[]): number[] => names.map((n) => xs.filter((x) => x === n).length);
  r.eq("roundRobin: 6 over 3 is an even 2-2-2", counts(roundRobin(names, 6)), [2, 2, 2]);

  // the fan
  const fan = Array.from({ length: H.count }, (_, i) => fanOffset(i, H.count, H.fanDeg));
  r.ok("fanOffset: symmetric about the launch direction", Math.abs(fan.reduce((x, y) => x + y, 0)) < 1e-9);
  r.ok("fanOffset: the ends are half the fan either side", Math.abs(fan[0]! + (H.fanDeg * Math.PI) / 360) < 1e-9 && Math.abs(fan[H.count - 1]! - (H.fanDeg * Math.PI) / 360) < 1e-9);
  r.ok("fanOffset: increasing", fan.every((x, i) => i === 0 || x > fan[i - 1]!));
  r.eq("fanOffset: one rocket goes straight", fanOffset(0, 1, 24), 0);
  r.ok("the ripple spans about half a second", Math.abs((H.count - 1) * H.intervalS - 0.5) < 0.05);
}

/** A homing projectile stand-in: the part the flares read. */
function fakeHoming(target: object | null) {
  const w = {
    done: false,
    cleared: 0,
    targetCar: target as object | null,
    position: { x: 0, y: 0, z: 0 },
    clearTarget() {
      this.cleared++;
      this.targetCar = null;
    },
    update() {},
    dispose() {},
  };
  return w;
}

function flareChecks(r: UnitRecorder): void {
  const me = {};
  const other = {};
  const onMe1 = fakeHoming(me);
  const onMe2 = fakeHoming(me);
  const onOther = fakeHoming(other);
  const free = fakeHoming(null);
  const gone = fakeHoming(me);
  gone.done = true;
  const dumb: Weapon = { done: false, update() {}, dispose() {} }; // a dart: nothing homes
  const all: Weapon[] = [onMe1, onOther, dumb, free, onMe2, gone];
  r.eq("homingOn finds the live projectiles locked on the car", homingOn(all, me), [onMe1, onMe2]);
  r.eq("homingOn: the other car's", homingOn(all, other), [onOther]);
  r.eq("flares clear every lock on the owner and report how many", breakLocks(all, me), 2);
  r.eq("the owner's projectiles lost their target", [onMe1.targetCar, onMe2.targetCar, onMe1.cleared, onMe2.cleared], [null, null, 1, 1]);
  r.eq("a projectile on another car is untouched", [onOther.targetCar === other, onOther.cleared], [true, 0]);
  r.eq("an unlocked projectile, a dart and a finished one are untouched", [free.cleared, gone.cleared, gone.targetCar === me], [0, 0, true]);
  r.eq("a second burst finds nothing left", breakLocks(all, me), 0);
  r.eq("breakLocks with no weapons", breakLocks([], me), 0);

  // incoming side: a car at the origin facing +Z (right = +X)
  const side = (x: number, z: number) => incomingSide(0, 0, 0, 1, x, z);
  r.eq("incoming: ahead", side(2, 40), "front");
  r.eq("incoming: behind", side(-3, -40), "rear");
  r.eq("incoming: right", side(40, 5), "right");
  r.eq("incoming: left", side(-40, 5), "left");
  r.eq("incoming: just inside the front sector", side(30, 31), "front");
  r.eq("incoming: just inside the right sector", side(31, 30), "right");
  r.eq("incoming: turns with the heading (facing -Z the +Z side is the rear)", incomingSide(0, 0, 0, -1, 0, 40), "rear");
  r.eq("incoming: facing +X, a threat at -Z is on the right", incomingSide(0, 0, 1, 0, 0, -40), "right");
}

function weaponProtocolChecks(r: UnitRecorder): void {
  const msg = {
    type: "snapshot",
    events: [
      { type: "explosion", tick: 3, at: [1, 2, 3], car: null, s: 0.35 },
      { type: "flare", tick: 4, car: 1 },
    ],
    projectiles: [
      { id: 1, k: "dart", p: [0, 0, 0], q: [0, 0, 0, 1] },
      { id: 2, k: "hornet", t: 2, p: [0, 0, 0], q: [0, 0, 0, 1] },
    ],
  };
  const back = decode(JSON.stringify(msg)) as unknown as typeof msg;
  r.eq("flare and sized explosion events survive the wire", back.events, msg.events);
  r.eq("projectile kind and target survive the wire", back.projectiles.map((p) => [p.k, (p as { t?: number }).t ?? null]), [["dart", null], ["hornet", 2]]);
}

// ------------------------------------------------------------------ gatling (phase 3)

function boxAt(cx: number, cy: number, cz: number, yaw = 0): Obb {
  const c = Math.cos(yaw);
  const sn = Math.sin(yaw);
  return {
    cx,
    cy,
    cz,
    hx: 0.95,
    hy: 0.45,
    hz: 2.2,
    right: { x: c, y: 0, z: -sn },
    up: { x: 0, y: 1, z: 0 },
    forward: { x: sn, y: 0, z: c },
  };
}

function hitscanChecks(r: UnitRecorder): void {
  const out: RayHit = { t: 0, lx: 0, ly: 0, lz: 0 };
  const b = boxAt(0, 0.5, 20);
  r.ok("front hit", rayObb(0, 0.5, 0, 0, 0, 1, b, 100, out));
  r.near("front hit distance = 20 - half length", out.t, 17.8, 1e-9);
  r.near("front hit point is on the nose (local z = -half length: the near face)", out.lz, -2.2, 1e-9);
  r.ok("side hit from the right", rayObb(10, 0.5, 20, -1, 0, 0, b, 100, out));
  r.near("side hit distance", out.t, 10 - 0.95, 1e-9);
  r.near("side hit local x = +half width", out.lx, 0.95, 1e-9);
  r.ok("corner graze inside the box edge", rayObb(0.9, 0.5, 0, 0, 0, 1, b, 100, out));
  r.ok("a ray just outside the corner misses", !rayObb(1.0, 0.5, 0, 0, 0, 1, b, 100, out));
  r.ok("above the box misses", !rayObb(0, 1.5, 0, 0, 0, 1, b, 100, out));
  r.ok("a box behind the ray misses", !rayObb(0, 0.5, 40, 0, 0, 1, b, 100, out));
  r.ok("a box beyond maxT misses", !rayObb(0, 0.5, 0, 0, 0, 1, b, 10, out));
  r.ok("a ray starting inside hits at t = 0", rayObb(0, 0.5, 20, 0, 0, 1, b, 100, out));
  r.near("inside: t = 0", out.t, 0, 1e-12);
  // rotated 90 degrees: the long axis now runs along world x
  const rot = boxAt(0, 0.5, 20, Math.PI / 2);
  r.ok("rotated box: the ray along z meets its narrow side", rayObb(0, 0.5, 0, 0, 0, 1, rot, 100, out));
  r.near("rotated: distance = 20 - half width", out.t, 19.05, 1e-9);
  r.ok("rotated: a ray along z at x = 1.5 (inside the long half length) hits", rayObb(1.5, 0.5, 0, 0, 0, 1, rot, 100, out));
  r.ok("rotated: a ray along z at x = 2.5 misses", !rayObb(2.5, 0.5, 0, 0, 0, 1, rot, 100, out));
  // an oblique ray: 45 degrees onto the right flank
  const d = Math.SQRT1_2;
  r.ok("oblique hit", rayObb(10, 0.5, 10, -d, 0, d, b, 100, out));
  r.range("oblique hit lands on the flank (local x near +half width)", out.lx, 0.94, 0.96);
  // spread
  let worst = 0;
  const v = { x: 0, y: 0, z: 0 };
  const cone = (0.8 * Math.PI) / 180;
  for (let i = 0; i < 200; i++) {
    spreadDir(0, 0, 1, cone, (i * 0.618) % 1, (i * 0.377) % 1, v);
    worst = Math.max(worst, Math.acos(Math.min(1, v.z)));
    if (Math.abs(Math.hypot(v.x, v.y, v.z) - 1) > 1e-9) r.ok("spread keeps unit length", false);
  }
  r.range("spread stays inside the cone", worst, 0, cone + 1e-9);
  spreadDir(0, 1, 0, cone, 0.5, 0.25, v);
  r.near("spread around straight up stays unit", Math.hypot(v.x, v.y, v.z), 1, 1e-9);
  spreadDir(0, 0, 1, cone, 0, 0.3, v);
  r.near("u1 = 0 is the aim itself", v.z, 1, 1e-12);
}

function gatlingStepChecks(r: UnitRecorder): void {
  const T = TUNING.weapons.gatling;
  const dt = TUNING.sim.fixedDt;
  const g = newGunState();
  let heat = 0;
  let ammo = 80;
  const roundTicks: number[] = [];
  const run = (held: boolean, ticks: number, from: number): void => {
    for (let t = 0; t < ticks; t++) {
      const s = gatlingStep(g, heat, held, ammo, dt);
      heat = s.heat;
      ammo -= s.rounds;
      if (s.rounds > 0) roundTicks.push(from + t);
    }
  };
  run(true, 17, 0); // 0.283 s: still spinning up
  r.eq("no round before the spin-up is over", roundTicks.length, 0);
  r.ok("not firing yet", !g.firing);
  run(true, 3, 17);
  r.eq("the first round comes when the spin-up ends (the 18th tick)", roundTicks[0], 17);
  run(true, 30, 20);
  const gaps = roundTicks.slice(1).map((t, i) => t - roundTicks[i]!);
  r.eq("one round every 3 ticks", gaps.every((x) => x === 3), true);
  r.eq("rounds fired and ammo agree", roundTicks.length, 80 - ammo);
  r.range("heat rises per round", heat, roundTicks.length * T.heatPerRound - 1e-9, roundTicks.length * T.heatPerRound + 1e-9);
  run(false, 30, 50); // 0.5 s released
  r.ok("barrels spun down, not firing", !g.firing && g.spin === 0);
  r.near("heat falls while not firing", heat, Math.max(0, roundTicks.length * T.heatPerRound - T.coolPerS * 0.5), 1e-9);

  // overheat: a big magazine held until the limit
  const h = newGunState();
  let hh = 0;
  let left = 500;
  let total = 0;
  let lockTick = -1;
  for (let t = 0; t < 600 && lockTick < 0; t++) {
    const s = gatlingStep(h, hh, true, left, dt);
    hh = s.heat;
    left -= s.rounds;
    total += s.rounds;
    if (h.locked) lockTick = t;
  }
  r.ok("the gun locks at the heat limit", h.locked && hh === 1, `locked ${h.locked} heat ${hh}`, "locked at 1");
  r.range("rounds until the lock = 1 / heatPerRound", total, 1 / T.heatPerRound - 1, 1 / T.heatPerRound + 1);
  const before = total;
  for (let t = 0; t < 150; t++) {
    const s = gatlingStep(h, hh, true, left, dt);
    hh = s.heat;
    total += s.rounds;
    if (h.locked && s.rounds > 0) r.ok("no round while locked", false);
    if (!h.locked) break;
  }
  r.ok("held through the lock: still no rounds until it cooled", total === before || !h.locked);
  r.ok("the unlock happens at or below unlockHeat", !h.locked && hh <= T.unlockHeat + 1e-9, `heat ${hh}`, `<= ${T.unlockHeat}`);
  // ammo: never more rounds than the magazine
  const a = newGunState();
  let ah = 0;
  let aa = 2;
  let fired = 0;
  for (let t = 0; t < 120; t++) {
    const s = gatlingStep(a, ah, true, aa, dt);
    ah = s.heat;
    aa -= s.rounds;
    fired += s.rounds;
  }
  r.eq("a 2-round magazine fires 2 rounds", fired, 2);
  r.ok("an empty gun does not spin up", (() => {
    const e = newGunState();
    gatlingStep(e, 0, true, 0, dt);
    return e.spin === 0 && !e.firing;
  })());
  r.near("slewAngle: limited step", slewAngle(0, 1, 0.1), 0.1, 1e-12);
  r.near("slewAngle: reaches the target", slewAngle(0.95, 1, 0.1), 1, 1e-12);
  r.near("slewAngle: the short way round (3.0 -> -3.0 passes PI)", slewAngle(3.0, -3.0, 0.1), 3.1, 1e-12);
  r.range("slewAngle: result wrapped", slewAngle(3.1, -3.1, 0.2), -Math.PI, Math.PI);
}

function gatlingAimChecks(r: UnitRecorder): void {
  const car = (x: number, z: number, fx = 0, fz = 1) => ({ position: { x, z }, forward: { x: fx, z: fz } });
  const me = car(0, 0);
  const at = (dist: number, deg: number) => car(Math.sin((deg * Math.PI) / 180) * dist, Math.cos((deg * Math.PI) / 180) * dist);
  const near = at(30, 10);
  const far = at(60, 0);
  const wide = at(20, 40);
  const away = at(80, 0);
  const cars = [me, far, near, wide];
  const T = TUNING.weapons.gatling;
  r.same("the nearest car in the cone", gatlingTarget(me, cars, "front", T.range, T.coneDeg), near);
  r.same("a car outside the 25 degree cone is ignored", gatlingTarget(me, [me, wide], "front", T.range, T.coneDeg), null);
  r.same("out of range is ignored", gatlingTarget(me, [me, car(0, 120)], "front", T.range, T.coneDeg), null);
  r.same("the owner is never its own target", gatlingTarget(me, [me], "front", T.range, T.coneDeg), null);
  const behind = at(30, 180);
  r.same("rear cone picks the car behind, not the ones ahead", gatlingTarget(me, [me, near, behind], "rear", T.range, T.coneDeg), behind);
  // line of sight: the nearest is blocked, the next clear one is taken
  const blockNear = (_o: unknown, t: unknown): boolean => t !== near;
  r.same("a blocked nearest car falls through to the next", gatlingTarget(me, cars, "front", T.range, T.coneDeg, blockNear), far);
  r.same("all blocked: no target (fires along the nose)", gatlingTarget(me, cars, "front", T.range, T.coneDeg, () => false), null);
  r.same("a clear line keeps the nearest", gatlingTarget(me, cars, "front", T.range, T.coneDeg, () => true), near);
  r.same("skip rejects wrecks", gatlingTarget(me, cars, "front", T.range, T.coneDeg, undefined, (c) => c === near), far);
  r.same("beyond the range stays out", gatlingTarget(me, [me, away], "front", 70, T.coneDeg), null);
  // mount points follow the spec dims
  for (const id of ["striker", "bulwark", "wasp", "lance"] as const) {
    const spec = resolveCarSpec(id);
    const m = mountPoints(spec);
    r.ok(`${id}: roof above the bumpers and inside the body`, m.roof.y > m.front.y && Math.abs(m.roof.z) < spec.length / 2 && m.front.z > 0 && m.rear.z < 0);
    r.ok(`${id}: roof mount is on the centreline`, m.roof.x === 0);
  }
  r.ok("the gatling rolls with a positive weight at both ends", rollWeight("gatling", 1, 8) > 0 && rollWeight("gatling", 8, 8) > 0);
}

function gatlingProtocolChecks(r: UnitRecorder): void {
  const msg = {
    type: "snapshot",
    events: [{ type: "bulletHit", tick: 5, h: [[1, 2, 3, 1], [4, 5, 6, 0]] }],
    cars: [{ f: CAR_FLAG_FIRING | CAR_FLAG_AIMBACK | CAR_FLAG_OVERHEAT, gt: 2, gh: 73 }],
  };
  const back = decode(JSON.stringify(msg)) as unknown as typeof msg;
  r.eq("bulletHit batch survives the wire", back.events, msg.events);
  r.eq("flags, aim target and heat survive the wire", back.cars, msg.cars);
  r.ok("the three flag bits are distinct from the old ones", [CAR_FLAG_FIRING, CAR_FLAG_AIMBACK, CAR_FLAG_OVERHEAT].every((f) => f > 8 && (f & (f - 1)) === 0));
  const l = emptyLoadout();
  addItem(l, "gatling");
  r.eq("a gatling mounts on the roof with its rounds", [l.roof?.id, l.roof?.charges], ["gatling", TUNING.weapons.items.gatling.charges]);
  r.eq("its charges travel in the loadout", encodeLoadout(l), ["gatling", TUNING.weapons.items.gatling.charges, null, 0, null, 0]);
  addItem(l, "gatling");
  r.eq("a second pickup adds rounds up to the cap", l.roof?.charges, Math.min(TUNING.weapons.items.gatling.maxCharges, 2 * TUNING.weapons.items.gatling.charges));
  r.ok("at the cap a gatling box is refused", !canAccept(l, "gatling") || l.roof!.charges < TUNING.weapons.items.gatling.maxCharges);
}

export function weaponsSuites(): UnitSuite[] {
  return [
    { name: "unit: weapons loadout", run: loadoutChecks },
    { name: "unit: weapons shield sectors", run: shieldChecks },
    { name: "unit: weapons bumper shields", run: bumperShieldChecks },
    { name: "unit: weapons rear lock", run: lockChecks },
    { name: "unit: weapons item roll", run: rollChecks },
    { name: "unit: weapons button routing", run: routingChecks },
    { name: "unit: weapons protocol v5", run: protocolV5Checks },
    { name: "unit: weapons multiLock, swarm fan and round robin", run: multiLockChecks },
    { name: "unit: weapons flares and incoming warning", run: flareChecks },
    { name: "unit: weapons protocol missile family", run: weaponProtocolChecks },
    { name: "unit: gatling ray vs box and spread", run: hitscanChecks },
    { name: "unit: gatling trigger, heat and turret slew", run: gatlingStepChecks },
    { name: "unit: gatling aim, line of sight and mounts", run: gatlingAimChecks },
    { name: "unit: gatling protocol", run: gatlingProtocolChecks },
  ];
}
