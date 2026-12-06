// Unit suites: the weapons framework (loadout, shield sectors, rear lock, item roll, item routing) and the protocol v5
// loadout / input encoding. Pure logic, no physics.
import { TUNING } from "../config/tuning";
import { ITEMS, rollItem, routeItemInput, tickItems } from "../pickups/ItemTypes";
import { PROTOCOL_VERSION, decode, decodeLoadout, encodeLoadout, fromNetInput, isNetLoadout, toNetInput } from "../net/protocol";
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
import { lockTarget, missileLockTarget, rearLockTarget } from "../weapons/locks";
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
  r.ok("a full loadout accepts nothing", !canAcceptAny(l));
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
const fakeCar = (loadout: Loadout): Car => ({ role: "racer", loadout }) as unknown as Car;

function rollChecks(r: UnitRecorder): void {
  const empty = fakeCar(emptyLoadout());
  r.eq("roll: an empty car rolls the missile", rollItem(fakeCtx([empty]), empty), "missile");
  const full = fakeCar(emptyLoadout());
  addItem(full.loadout, "missile");
  r.eq("roll: a full loadout rolls null", rollItem(fakeCtx([full]), full), null);
  let draws = 0;
  const ctx = { ...fakeCtx([full]), rng: () => (draws++, 0.5) } as GameContext;
  rollItem(ctx, full);
  r.eq("roll: nothing fits, no rng draw", draws, 0);
  r.eq("item defs carry the meta", [ITEMS.missile.slot, ITEMS.missile.button, ITEMS.missile.charges, ITEMS.missile.maxCharges], ["roof", "primary", 1, 1]);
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

export function weaponsSuites(): UnitSuite[] {
  return [
    { name: "unit: weapons loadout", run: loadoutChecks },
    { name: "unit: weapons shield sectors", run: shieldChecks },
    { name: "unit: weapons rear lock", run: lockChecks },
    { name: "unit: weapons item roll", run: rollChecks },
    { name: "unit: weapons button routing", run: routingChecks },
    { name: "unit: weapons protocol v5", run: protocolV5Checks },
  ];
}
