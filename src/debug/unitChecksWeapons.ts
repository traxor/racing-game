// Unit suites: the weapons framework (loadout, shield sectors, rear lock, item roll, item routing) and the protocol v5
// loadout / input encoding. Pure logic, no physics.
import { TUNING } from "../config/tuning";
import { ITEMS, pickUpItem, rollItem, routeItemInput, tickItems } from "../pickups/ItemTypes";
import { mulberry32 } from "../core/rng";
import { ITEM_IDS } from "../types";
import {
  CAR_FLAG_AIMBACK,
  CAR_FLAG_FIRING,
  CAR_FLAG_OVERHEAT,
  PROTOCOL_VERSION,
  decode,
  decodeLoadout,
  encodeLoadout,
  encodeShieldLeft,
  fromNetInput,
  isNetLoadout,
  toNetInput,
} from "../net/protocol";
import type { NetInput } from "../net/protocol";
import { NEUTRAL_INPUT } from "../types";
import type { GameContext, InputState } from "../types";
import type { Car } from "../vehicle/Car";
import {
  addItem,
  canAccept,
  canAcceptAny,
  canFillAny,
  cloneLoadout,
  consumeCharge,
  emptyLoadout,
  emptySlotShare,
  loadoutAbsorb,
  mountItem,
  pickupFactor,
  pickupMode,
  replaceItem,
  shieldAbsorb,
  shieldCovers,
} from "../weapons/loadout";
import type { Loadout, ShieldEntry } from "../weapons/loadout";
import { Concealment } from "../weapons/concealment";
import { breakLocks, homingOn, incomingSide } from "../weapons/flares";
import { fanOffset, HornetSwarm, liveHornetTarget } from "../weapons/HornetSwarm";
import { gatlingStep, newGunState, slewAngle } from "../weapons/gatling";
import { rayObb, spreadDir } from "../weapons/hitscan";
import type { Obb, RayHit } from "../weapons/hitscan";
import { resolveCarSpec } from "../vehicle/CarClass";
import { mountPoints } from "../vehicle/carBody/profiles";
import {
  gatlingTarget,
  hornetLockTargets,
  lockTarget,
  missileLockTarget,
  multiLock,
  rearLockTarget,
  roundRobin,
} from "../weapons/locks";
import { isRam, ramSplit } from "../weapons/ram";
import {
  DEFENSIVE_ITEMS,
  LEADER_NEVER_ROLLS,
  OFFENSIVE_ITEMS,
  UTILITY_ITEMS,
  rollShares,
  rollWeight,
} from "../weapons/rollWeights";
import {
  GroundHazards,
  OilyTyres,
  hazardAffects,
  oilLevelOf,
  oilSummary,
  oilRadiusAt,
  pointInDisc,
  pointInRect,
  segmentHitsDisc,
  segmentHitsRect,
} from "../race/GroundHazards";
import type { HazardCar, HazardEvent } from "../race/GroundHazards";
import { blendHazards } from "../net/Interpolator";
import { HazardAwareness, hash01 } from "../ai/HazardAwareness";
import type { BotSkill } from "../ai/types";
import { NET_HAZARD_KINDS, isNetHazard } from "../net/protocol";
import type { NetHazard, NetSnapshot } from "../net/protocol";
import { boosterDistance, boosterFlightOf, boosterSpeed, boosterTimeFor } from "../weapons/boosterFlight";
import { FLOOR_LOOK_M, holdHeightY, launchPitchY, terrainFloorSlope } from "../weapons/dumbFire";
import type { Weapon } from "../weapons/Weapon";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { RaceManager } from "../race/RaceManager";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function loadoutChecks(r: UnitRecorder): void {
  const l = emptyLoadout();
  r.eq("empty loadout", l, { roof: null, front: null, rear: null });
  r.ok("empty loadout accepts a missile", canAccept(l, "missile") && canAcceptAny(l));
  r.ok("add a missile: accepted", addItem(l, "missile"));
  r.eq(
    "the missile is on the roof with its charge",
    [l.roof?.id, l.roof?.charges, l.front, l.rear],
    ["missile", 1, null, null],
  );
  const max = TUNING.weapons.items.missile.maxCharges;
  r.ok(
    "same item at its charge cap: rejected",
    !canAccept(l, "missile") && !addItem(l, "missile") && l.roof?.charges === max,
  );
  r.ok(
    "roof full: the rear mount still takes Flares",
    canAcceptAny(l) && canAccept(l, "flares") && !canAccept(l, "darts"),
  );
  addItem(l, "flares");
  r.eq("flares mount on the rear with their 2 charges", [l.rear?.id, l.rear?.charges], ["flares", 2]);
  r.ok(
    "the front mount is still free for a ram plate",
    canAcceptAny(l) && canAccept(l, "ramplate") && !canAccept(l, "rearguard"),
  );
  addItem(l, "ramplate");
  r.ok(
    "a full loadout adds nothing but can still swap (a different roof item replaces)",
    !canFillAny(l) && canAcceptAny(l) && pickupMode(l, "darts") === "replace" && pickupMode(l, "missile") === "none",
  );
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
  r.ok(
    "rear shield: the side (90) and the front are not covered",
    !shieldCovers(rear(1), 90) && !shieldCovers(rear(1), 0),
  );
  r.ok("angles beyond 360 wrap", shieldCovers(front(1), 360) && shieldCovers(rear(1), -540));

  // absorb arithmetic
  let sh = [front(60), rear(60)];
  r.eq("a frontal hit within the shield: nothing left", shieldAbsorb(sh, 10, 35), 0);
  r.eq(
    "the front shield lost 35, the rear is untouched",
    sh.map((s) => s.hp),
    [25, 60],
  );
  r.eq("a second hit larger than what is left: the rest goes through", shieldAbsorb(sh, 0, 35), 10);
  r.eq(
    "that shield is spent",
    sh.map((s) => s.hp),
    [0, 60],
  );
  r.eq("a spent shield absorbs nothing", shieldAbsorb(sh, 0, 20), 20);
  sh = [front(60), rear(60)];
  r.eq("a rear hit goes to the rear shield only", [shieldAbsorb(sh, 170, 40), sh[0]!.hp, sh[1]!.hp], [0, 60, 20]);
  sh = [front(60), rear(60)];
  r.eq("a side hit passes both", [shieldAbsorb(sh, 90, 40), sh[0]!.hp, sh[1]!.hp], [40, 60, 60]);
  r.eq("no shields: the hit is untouched", shieldAbsorb([], 0, 33), 33);
  r.eq("zero damage stays zero", shieldAbsorb([front(60)], 0, 0), 0);
  // two shields covering the same angle (wide sectors): absorb in order
  const wide = [
    { slot: "front" as const, hp: 10, sectorDeg: 360 },
    { slot: "rear" as const, hp: 10, sectorDeg: 360 },
  ];
  r.eq("overlapping shields absorb in order", [shieldAbsorb(wide, 45, 15), wide[0]!.hp, wide[1]!.hp], [0, 0, 5]);

  // a loadout with no shield item passes hits through untouched (every item today)
  const l = emptyLoadout();
  addItem(l, "missile");
  r.eq("loadoutAbsorb: no shield mounted is a no-op", [loadoutAbsorb(l, 0, 25), loadoutAbsorb(l, 180, 25)], [25, 25]);

  // a shield item (faked through the meta): absorbs by sector, breaks at 0
  const items = TUNING.weapons.items as Record<string, unknown>;
  const fake = {
    slot: "front",
    button: "none",
    charges: 1,
    maxCharges: 1,
    shield: { hp: 60, sectorDeg: 120, ttl: 25 },
  };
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
  r.eq(
    "ram plate numbers",
    [S.hp, S.sectorDeg, S.ttl, TUNING.weapons.items.ramplate.slot, TUNING.weapons.items.ramplate.button],
    [60, 120, 25, "front", "none"],
  );
  r.eq(
    "rear guard numbers",
    [
      TUNING.weapons.items.rearguard.shield.hp,
      TUNING.weapons.items.rearguard.shield.sectorDeg,
      TUNING.weapons.items.rearguard.slot,
    ],
    [60, 120, "rear"],
  );
  const fresh = (id: "ramplate" | "rearguard"): Loadout => {
    const l = emptyLoadout();
    addItem(l, id);
    return l;
  };
  for (const a of [0, 30, 60, -60])
    r.eq(`ram plate absorbs a hit from ${a}`, loadoutAbsorb(fresh("ramplate"), a, 10), 0);
  for (const a of [61, -61, 90, -90, 120, 180])
    r.eq(`ram plate lets a hit from ${a} through`, loadoutAbsorb(fresh("ramplate"), a, 10), 10);
  for (const a of [180, -180, 120, -120, 150])
    r.eq(`rear guard absorbs a hit from ${a}`, loadoutAbsorb(fresh("rearguard"), a, 10), 0);
  for (const a of [119, -119, 90, -90, 0, 30])
    r.eq(`rear guard lets a hit from ${a} through`, loadoutAbsorb(fresh("rearguard"), a, 10), 10);
  const both = fresh("ramplate");
  addItem(both, "rearguard");
  r.eq(
    "both mounted: each absorbs its own sector only",
    [loadoutAbsorb(both, 0, 20), both.front?.hp, both.rear?.hp, loadoutAbsorb(both, 180, 25), both.rear?.hp],
    [0, 40, 60, 0, 35],
  );
  r.eq(
    "a side hit hurts the car and neither shield",
    [loadoutAbsorb(both, 90, 12), both.front?.hp, both.rear?.hp],
    [12, 40, 35],
  );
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
  r.ok(
    "a rear guard is refused while Flares are mounted",
    !canAccept(rear, "rearguard") && !addItem(rear, "rearguard") && rear.rear?.id === "flares",
  );
  const guard = fresh("rearguard");
  r.ok("Flares are refused while a rear guard is mounted", !canAccept(guard, "flares"));
  r.ok(
    "the front plate does not block the rear mount",
    canAccept(fresh("ramplate"), "rearguard") && canAccept(fresh("ramplate"), "flares"),
  );

  // the same pickup again refreshes hit points and life (no charges); a fresh shield refuses the box
  const l = fresh("ramplate");
  r.ok("a fresh plate refuses another box", !canAccept(l, "ramplate") && !addItem(l, "ramplate"));
  l.front!.ttl = 24.9; // a moment later: still a full mount
  r.ok("a plate a moment old still refuses", !canAccept(l, "ramplate"));
  l.front!.ttl = 25;
  l.front!.hp = 12;
  l.front!.ttl = 3;
  r.ok("a worn plate accepts one", canAccept(l, "ramplate") && canAcceptAny(l));
  r.ok(
    "and is refreshed to full hit points and life",
    addItem(l, "ramplate") && l.front?.hp === 60 && l.front?.ttl === 25 && l.front?.charges === 1,
  );
  l.front!.hp = 60;
  l.front!.ttl = 20;
  r.ok(
    "an undamaged plate with most of its life left refuses the box (a full mount)",
    !canAccept(l, "ramplate") && !addItem(l, "ramplate"),
  );
  l.front!.ttl = 9;
  r.ok(
    "an undamaged plate in the second half of its life is refreshed",
    canAccept(l, "ramplate") && addItem(l, "ramplate") && l.front?.ttl === 25,
  );

  // life: ticked down by tickItems, the slot clears at 0 and the car is told
  const expired: string[] = [];
  const car = { ...fakeCar(fresh("ramplate")), expireShield: (slot: string) => expired.push(slot) } as unknown as Car;
  addItem(car.loadout, "rearguard");
  const ctx = fakeCtx([car]);
  for (let i = 0; i < 24; i++) tickItems(ctx, car, 1);
  r.eq(
    "after 24 s both shields are still on, one second left",
    [car.loadout.front?.id, car.loadout.rear?.id, Math.round(car.loadout.front!.ttl)],
    ["ramplate", "rearguard", 1],
  );
  tickItems(ctx, car, 1);
  r.eq(
    "at 25 s both are gone and the car was told, front first",
    [car.loadout.front, car.loadout.rear, expired],
    [null, null, ["front", "rear"]],
  );

  // ram: where the crash damage goes
  const sp = ramSplit(10);
  r.ok("ram split: 70% moves to the other car", Math.abs(sp.moved - 7) < 1e-9 && Math.abs(sp.keep - 3) < 1e-9);
  r.eq("ram split: nothing to split", [ramSplit(0).moved, ramSplit(-4).keep], [0, 0]);
  r.eq("ram split: share is clamped to 0..1", [ramSplit(10, 2).keep, ramSplit(10, -1).moved], [0, 0]);
  const plate = fresh("ramplate");
  r.ok(
    "a front car-to-car crash is a ram",
    isRam(plate, 0, false, true) && isRam(plate, 60, false, true) && isRam(plate, -60, false, true),
  );
  r.ok(
    "a side or rear crash is not",
    !isRam(plate, 61, false, true) && !isRam(plate, 90, false, true) && !isRam(plate, 180, false, true),
  );
  r.ok("a wall / scenery crash is not (the shield just absorbs it)", !isRam(plate, 0, false, false));
  r.ok("a crash from below is not", !isRam(plate, 0, true, true));
  r.ok(
    "without a plate, or with a spent one, it is not",
    !isRam(emptyLoadout(), 0, false, true) &&
      !isRam(fresh("rearguard"), 0, false, true) &&
      !isRam({ ...plate, front: { ...plate.front!, hp: 0 } }, 0, false, true),
  );

  // the wire: the front carries the plate's hp, the rear the guard's hp (Flares keep charges)
  const w = fresh("ramplate");
  addItem(w, "rearguard");
  w.front!.hp = 41.2;
  w.rear!.hp = 7.01;
  const wire = encodeLoadout(w);
  r.eq("encode: shield hp rounded up on both mounts", wire, [null, 0, "ramplate", 42, "rearguard", 8]);
  const back = decodeLoadout(decode(JSON.stringify({ type: "x", ld: wire }))!.ld as typeof wire, emptyLoadout());
  r.eq(
    "round trip: ids and hp",
    [back.front?.id, back.front?.hp, back.rear?.id, back.rear?.hp, back.rear?.charges],
    ["ramplate", 42, "rearguard", 8, 1],
  );
  r.ok("the wire form validates", isNetLoadout(wire));
  const fl = emptyLoadout();
  addItem(fl, "flares");
  r.eq("Flares still travel as charges", encodeLoadout(fl), [null, 0, null, 0, "flares", 2]);
  const flBack = decodeLoadout(encodeLoadout(fl), emptyLoadout());
  r.eq("and decode as charges", [flBack.rear?.charges, flBack.rear?.hp], [2, 0]);
  const evMsg = {
    type: "snapshot",
    events: [
      { type: "shieldHit", tick: 5, car: 1, slot: "front" },
      { type: "shieldBreak", tick: 6, car: 0, slot: "rear" },
    ],
  };
  r.eq(
    "shieldHit / shieldBreak events survive the wire",
    (decode(JSON.stringify(evMsg)) as unknown as typeof evMsg).events,
    evMsg.events,
  );

  // the shield's life: tenths of a second per bumper, rounded up (never 0 for a live shield), absent without a shield
  const sl = fresh("ramplate");
  r.eq("shield life: a fresh plate is 25 s = 250 tenths, no rear", encodeShieldLeft(sl), [250, 0]);
  sl.front!.ttl = 12.34;
  addItem(sl, "rearguard");
  sl.rear!.ttl = 0.01;
  r.eq("shield life: rounded up, a nearly gone guard still reads 1", encodeShieldLeft(sl), [124, 1]);
  r.eq(
    "shield life: absent for no shield (Flares, empty)",
    [encodeShieldLeft(emptyLoadout()), encodeShieldLeft(fl)],
    [undefined, undefined],
  );
  const slMsg = { type: "snapshot", cars: [{ sl: encodeShieldLeft(sl) }] };
  r.eq("shield life survives the wire", (decode(JSON.stringify(slMsg)) as unknown as typeof slMsg).cars, slMsg.cars);

  // the roll: leaders favour the rear guard, the back of the pack the ram plate
  r.ok(
    "roll: the leader favours the rear guard",
    rollWeight("rearguard", 1, 8) > rollWeight("rearguard", 8, 8) &&
      rollWeight("rearguard", 1, 8) > rollWeight("ramplate", 1, 8),
  );
  r.ok(
    "roll: the last car favours the ram plate",
    rollWeight("ramplate", 8, 8) > rollWeight("ramplate", 1, 8) &&
      rollWeight("ramplate", 8, 8) > rollWeight("rearguard", 8, 8),
  );
}

function boosterFlightChecks(r: UnitRecorder): void {
  for (const kind of ["missile", "tailgunner", "hornet"]) {
    const f = boosterFlightOf(kind)!;
    const full = f.boost.delayS + (f.boost.maxSpeed - f.speed) / f.boost.accel;
    r.eq(`${kind}: launch speed until the booster lights`, boosterSpeed(f, f.boost.delayS), f.speed);
    r.near(`${kind}: the booster ends at its top speed`, boosterSpeed(f, full), f.boost.maxSpeed, 1e-9);
    r.near(`${kind}: ... and never passes it`, boosterSpeed(f, full + 5), f.boost.maxSpeed, 1e-9);
    // the closed form is the integral of the speed
    let sum = 0;
    const h = 1 / 2000;
    for (let t = 0; t < 3; t += h) sum += boosterSpeed(f, t + h / 2) * h;
    r.near(`${kind}: distance = the speed summed up (3 s)`, boosterDistance(f, 3), sum, 0.05);
    for (const [age, dist] of [
      [0, 10],
      [0, 120],
      [0.5, 60],
      [1, 250],
      [3, 40],
    ] as const) {
      const t = boosterTimeFor(f, age, dist);
      r.near(
        `${kind}: time for ${dist} m at age ${age} s`,
        boosterDistance(f, age + t) - boosterDistance(f, age),
        dist,
        1e-6,
      );
    }
    r.ok(
      `${kind}: the range ends the flight before the lifetime`,
      boosterDistance(f, (kind === "hornet" ? TUNING.weapons.hornet : TUNING.missile).lifetime) > f.rangeM,
    );
  }
  // the point of the booster: metres flown when it reaches a car that drives away at `v` from `gap` metres
  const reach = (kind: string, gap: number, v: number): number => {
    const f = boosterFlightOf(kind)!;
    let t = 0;
    while (boosterDistance(f, t) < gap + v * t && t < 20) t += 1 / 60;
    return boosterDistance(f, t);
  };
  const top = TUNING.car.maxSpeedKmh / 3.6;
  r.ok(
    "a Seeker reaches a car at top speed from its full lock range",
    reach("missile", TUNING.missile.lockRange, top) < TUNING.missile.rangeM,
  );
  r.ok(
    "a Hornet reaches a car at top speed from its full lock range",
    reach("hornet", TUNING.weapons.hornet.lockRange, top) < TUNING.weapons.hornet.rangeM,
  );
  r.ok(
    "a Boost still outruns a Seeker locked at the edge of its range",
    reach("missile", TUNING.missile.lockRange, TUNING.car.boostMaxSpeedKmh / 3.6) > TUNING.missile.rangeM,
  );
  r.eq(
    "darts, chain, bolt and Skyhammer have no booster",
    ["dart", "chainshot", "grapple", "skyhammer"].map(boosterFlightOf),
    [null, null, null, null],
  );
}

function dumbFireChecks(r: UnitRecorder): void {
  const D = TUNING.missile.dumbFire;
  const fh = TUNING.missile.flyHeight;
  r.eq("dumb fire: at the cruise height over the ground it holds level", holdHeightY(10 + fh, 10, fh), 0);
  r.ok("dumb fire: below the cruise height it climbs", holdHeightY(10, 10, fh) > 0);
  r.ok("dumb fire: above the cruise height it descends", holdHeightY(12, 10, fh) < 0);
  r.eq("dumb fire: the descent is capped (a drop beside the road)", holdHeightY(60, 10, fh), -D.maxDescent);
  r.eq("dumb fire: the climb is capped (a wall of terrain)", holdHeightY(0, 30, fh), D.maxClimb);
  r.eq(
    "dumb fire: the hold follows the terrain, not an absolute height",
    [holdHeightY(110 + fh, 110, fh), holdHeightY(5 + fh, 5, fh)],
    [0, 0],
  );
  r.eq("dumb fire: launch pitch follows the nose", launchPitchY(0.2, 1), 0.2);
  r.eq("dumb fire: launched backward the pitch flips", launchPitchY(0.2, -1), -0.2);
  // the terrain floor of a homing missile: the least slope that clears the ground ahead
  r.ok(
    "terrain floor: flat ground well below: no constraint",
    terrainFloorSlope(5, [0, 0, 0], FLOOR_LOOK_M, 3, 0.4) < 0,
  );
  r.near(
    "terrain floor: a road rising 1 in 5 from under the missile",
    terrainFloorSlope(0.4, [0.6, 1.4, 2.8], FLOOR_LOOK_M, 3, 0.4),
    0.2,
    1e-9,
  );
  r.near(
    "terrain floor: the steepest sample decides (a crest 7 m ahead)",
    terrainFloorSlope(1, [0.5, 3, 1], FLOOR_LOOK_M, 3, 0.4),
    (3.4 - 1) / 7,
    1e-9,
  );
  r.ok(
    "terrain floor: no samples (the target is closer than the first)",
    terrainFloorSlope(1, [9, 9, 9], FLOOR_LOOK_M, 0, 0.4) === -Infinity,
  );
  r.eq(
    "dumb fire: the launch pitch is clamped",
    [launchPitchY(0.9, 1), launchPitchY(-0.9, 1)],
    [D.maxPitchY, -D.maxPitchY],
  );
}

function lockChecks(r: UnitRecorder): void {
  const car = (x: number, z: number, fx = 0, fz = 1) => ({ position: { x, z }, forward: { x: fx, z: fz } });
  const me = car(0, 0);
  const at = (dist: number, deg: number) =>
    car(Math.sin((deg * Math.PI) / 180) * dist, Math.cos((deg * Math.PI) / 180) * dist);
  const RL = TUNING.weapons.rearLock;
  r.ok("rear lock: a car straight behind", rearLockTarget(me, [me, at(40, 180)]) !== null);
  r.ok("rear lock: a car ahead is ignored", rearLockTarget(me, [me, at(40, 0)]) === null);
  r.ok("rear lock: beside (90) is outside the cone", rearLockTarget(me, [me, at(30, 90)]) === null);
  r.ok("rear lock: inside the cone edge", rearLockTarget(me, [me, at(40, 180 - (RL.coneDeg - 1))]) !== null);
  r.ok("rear lock: outside the cone edge", rearLockTarget(me, [me, at(40, 180 - (RL.coneDeg + 1))]) === null);
  r.ok(
    "rear lock: inside / outside the range",
    rearLockTarget(me, [me, at(RL.range - 1, 180)]) !== null &&
      rearLockTarget(me, [me, at(RL.range + 1, 180)]) === null,
  );
  const near = at(30, 175);
  const far = at(80, 185);
  r.ok("rear lock: the nearest wins", rearLockTarget(me, [me, far, near]) === near);
  r.ok("rear lock: never the owner", rearLockTarget(me, [me]) === null);
  const turned = car(0, 0, 0, -1); // facing -Z: its rear is +Z
  r.ok(
    "rear lock follows the heading",
    rearLockTarget(turned, [turned, at(40, 0)]) !== null && rearLockTarget(turned, [turned, at(40, 180)]) === null,
  );
  // v27 ranges: a car 210 m behind (inside the 220 m / 50 degree rear lock) is locked, 230 m is not; 48 degrees off the tail yes, 52 no
  r.ok("v27 rear lock: 210 m straight behind is locked", rearLockTarget(me, [me, at(210, 180)]) !== null);
  r.ok("v27 rear lock: 230 m is not", rearLockTarget(me, [me, at(230, 180)]) === null);
  r.ok("v27 rear lock: 48 degrees off the tail is locked", rearLockTarget(me, [me, at(60, 180 - 48)]) !== null);
  r.ok("v27 rear lock: 52 degrees off the tail is not", rearLockTarget(me, [me, at(60, 180 - 52)]) === null);
  r.ok(
    "v27 front lock: 190 m ahead is locked, 210 m is not",
    missileLockTarget(me, [me, at(190, 0)]) !== null && missileLockTarget(me, [me, at(210, 0)]) === null,
  );
  r.ok("the front query never sees the rear car", missileLockTarget(me, [me, at(40, 180)]) === null);
  r.ok(
    "lockTarget is the shared query",
    lockTarget(me, [me, at(40, 180)], "rear", 100, 10) !== null &&
      lockTarget(me, [me, at(40, 180)], "front", 100, 10) === null,
  );
  // wrecks are never locked (as the harpoon and the gatling already skip them); a parked dummy is a valid target
  const wreck = (x: number, z: number) => ({ ...car(x, z), wrecked: true });
  const live = (x: number, z: number) => ({ ...car(x, z), wrecked: false });
  const wAhead = wreck(0, 40);
  const lAhead = live(0, 70);
  r.ok("missile lock: a wreck ahead is skipped", missileLockTarget(me, [me, wAhead]) === null);
  r.ok("missile lock: the live car behind the wreck is locked", missileLockTarget(me, [me, wAhead, lAhead]) === lAhead);
  r.ok("missile lock: a live car (wrecked false) is locked", missileLockTarget(me, [me, live(0, 40)]) !== null);
  const wBehind = wreck(0, -40);
  r.ok("rear lock: a wreck behind is skipped", rearLockTarget(me, [me, wBehind]) === null);
  r.ok("rear lock: the live car behind the wreck is locked", rearLockTarget(me, [me, wBehind, live(0, -90)]) !== null);
  r.eq("hornet: a wreck is not one of the targets", hornetLockTargets(me, [me, wAhead, lAhead], "front").length, 1);
  r.ok("hornet: and the target is the live car", hornetLockTargets(me, [me, wAhead, lAhead], "front")[0] === lAhead);
  r.eq("multiLock: only wrecks give nothing", multiLock(me, [me, wAhead], "front", 100, 30, 3).length, 0);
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
const fakeCar = (loadout: Loadout): Car =>
  ({
    role: "racer",
    loadout,
    gun: newGunState(),
    recentRolls: [],
    spec: resolveCarSpec(),
    expireShield: () => undefined,
  }) as unknown as Car;

function rollChecks(r: UnitRecorder): void {
  const roster = (n: number): Car[] => Array.from({ length: n }, () => fakeCar(emptyLoadout()));
  const ctxAt = (cars: Car[], pos: number, rng: () => number): GameContext =>
    ({ ...fakeCtx(cars), racePosition: () => pos, rng }) as GameContext;
  const lone = roster(1)[0]!;
  const ids = rollItem(fakeCtx([lone]), lone);
  r.ok("roll: an empty car rolls an item of the roster", ids !== null && (ITEM_IDS as readonly string[]).includes(ids));
  const full = fakeCar(emptyLoadout());
  addItem(full.loadout, "missile");
  addItem(full.loadout, "flares");
  addItem(full.loadout, "ramplate");
  const swapRoll = rollItem(fakeCtx([full]), full);
  r.ok(
    "roll: a full loadout still rolls an item (a swap), never the same item at its cap",
    swapRoll !== null && swapRoll !== "missile" && swapRoll !== "ramplate",
  );
  let draws = 0;
  const ctx = { ...fakeCtx([full]), rng: () => (draws++, 0.5) } as GameContext;
  rollItem(ctx, full);
  r.eq("roll: one rng draw per roll", draws, 1);
  // empty mounts come first: a car with only darts (below the cap) rolls front / rear items only
  const roofOnly = fakeCar(emptyLoadout());
  addItem(roofOnly.loadout, "darts");
  roofOnly.loadout.roof!.charges = 1;
  const seenEmpty = new Set<string>();
  for (let i = 0; i < 60; i++)
    seenEmpty.add(
      rollItem(
        ctxAt([roofOnly], 1, () => (i + 0.5) / 60),
        roofOnly,
      ) ?? "null",
    );
  r.ok(
    "roll: with an empty mount only items for the empty mounts roll (no top-up, no replacement)",
    [...seenEmpty].every((id) => id !== "null" && ITEMS[id as keyof typeof ITEMS].slot !== "roof"),
    [...seenEmpty].sort().join(","),
  );
  // every mount filled, none at its cap: the whole roster can roll (top-ups and replacements)
  const roofFull = fakeCar(emptyLoadout());
  addItem(roofFull.loadout, "darts");
  roofFull.loadout.roof!.charges = 1; // below the cap of 3: more darts can still be picked up
  addItem(roofFull.loadout, "grapple");
  roofFull.loadout.front!.charges = 1; // below the cap of 2
  addItem(roofFull.loadout, "smoke");
  roofFull.loadout.rear!.charges = 10; // fuel below the cap
  const seen = new Set<string>();
  for (let i = 0; i < 60; i++)
    seen.add(
      rollItem(
        ctxAt([roofFull], 1, () => (i + 0.5) / 60),
        roofFull,
      ) ?? "null",
    );
  r.eq(
    "roll: every mount filled, none capped: the whole roster can roll (top-ups, replacements)",
    [...seen].sort(),
    [...ITEM_IDS].filter((id) => id !== "skyhammer").sort(), // v26: this car leads a one-car race: the Skyhammer is never rolled in 1st
  );
  // ... and the Skyhammer rolls for a car that is not the leader of a 2-car race
  const seenBehind = new Set<string>();
  const rival = fakeCar(emptyLoadout());
  for (let i = 0; i < 60; i++)
    seenBehind.add(
      rollItem(
        ctxAt([rival, roofFull], 2, () => (i + 0.5) / 60),
        roofFull,
      ) ?? "null",
    );
  r.ok("roll: the Skyhammer can roll in 2nd place", seenBehind.has("skyhammer"), [...seenBehind].sort().join(","));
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
      ["rear", "secondary", 1, 1], // oil (phase 5)
      ["rear", "secondary", 1, 1], // spikes
      ["rear", "secondary", 1, 1], // barrier
      ["rear", "secondary", 1, 1], // mine
      ["rear", "secondary", 30, 45], // boost: fuel in 0.1 s
      ["rear", "secondary", 30, 45], // smoke (v23): fuel in 0.1 s, 2 bursts or 3 s of trail
      ["roof", "primary", 2, 2], // chain shot (v23)
      ["front", "front", 2, 2], // grapple (v23): the Front fire button, 2 throws
      ["roof", "primary", 1, 1], // skyhammer (v26)
    ],
  );
  r.eq(
    "every item id has a def and a roll row",
    ITEM_IDS.every((id) => ITEMS[id].id === id && TUNING.weapons.roll[id] !== undefined),
    true,
  );

  // weights by position: leaders more Tail-gunner / Flares, the back more Seeker / Hornet, Darts flat
  const N = 8;
  const w = (id: (typeof ITEM_IDS)[number], pos: number): number => rollWeight(id, pos, N);
  r.ok("weights: Tail-gunner leader > last", w("tailgunner", 1) > w("tailgunner", N));
  r.ok("weights: Flares leader > last", w("flares", 1) > w("flares", N));
  r.ok("weights: Seeker last > leader", w("missile", N) > w("missile", 1));
  r.ok("weights: Hornet last > leader", w("hornet", N) > w("hornet", 1));
  r.eq("weights: Darts flat", [w("darts", 1), w("darts", 4), w("darts", N)], [1, 1, 1]);
  r.ok(
    "weights: the leader and last are the table's ends",
    Math.abs(w("tailgunner", 1) - TUNING.weapons.roll.tailgunner[0]!) < 1e-9 &&
      Math.abs(w("tailgunner", N) - TUNING.weapons.roll.tailgunner[1]!) < 1e-9,
  );
  r.ok(
    "weights: halfway is the mean",
    Math.abs(w("hornet", 1) + (w("hornet", N) - w("hornet", 1)) * (3 / 7) - w("hornet", 4)) < 1e-9,
  );
  r.eq("weights: a lone car gets the leader's", rollWeight("hornet", 1, 1), TUNING.weapons.roll.hornet[0]);
  r.eq("weights: positions outside 1..N clamp", [w("hornet", 0), w("hornet", 99)], [w("hornet", 1), w("hornet", N)]);
  const sum = (pos: number): number => ITEM_IDS.reduce((a, id) => a + w(id, pos), 0);
  const expectSum = (pos: number): number =>
    ITEM_IDS.filter((id) => pos > 1 || !LEADER_NEVER_ROLLS.includes(id)).reduce(
      (a, id) =>
        a +
        TUNING.weapons.roll[id][0] +
        (TUNING.weapons.roll[id][1] - TUNING.weapons.roll[id][0]) * ((pos - 1) / (N - 1)),
      0,
    );
  r.ok(
    "weights: totals are the sums of the table rows",
    Math.abs(sum(1) - expectSum(1)) < 1e-9 && Math.abs(sum(N) - expectSum(N)) < 1e-9,
  );

  // by design: every item is in exactly one of the two groups, and the shares by position keep their bands (docs/WEAPONS.md table)
  r.eq(
    "weights: defensive + offensive + utility groups are the whole roster, disjoint",
    [...DEFENSIVE_ITEMS, ...OFFENSIVE_ITEMS, ...UTILITY_ITEMS].sort(),
    [...ITEM_IDS].sort(),
  );
  const lead = rollShares(1, N);
  const last = rollShares(N, N);
  const mid = (rollShares(4, N).defensive + rollShares(5, N).defensive) / 2;
  r.ok(
    "weights: the leader's rolls are about 55% defensive",
    lead.defensive >= 0.52 && lead.defensive <= 0.58,
    lead.defensive.toFixed(3),
    "0.52 .. 0.58",
  );
  r.ok(
    "weights: the last car's rolls are 57% to 65% offensive (v26: the Skyhammer rolls like an average item from 2nd place on)",
    last.offensive >= 0.57 && last.offensive <= 0.65,
    last.offensive.toFixed(3),
    "0.57 .. 0.65",
  );
  r.ok("weights: mid-pack is a mix (40% .. 55% defensive)", mid >= 0.4 && mid <= 0.55, mid.toFixed(3), "0.40 .. 0.55");
  r.ok(
    "weights: the defensive share falls steadily from the leader to the last car",
    [1, 2, 3, 4, 5, 6, 7, 8].every(
      (p, i, a) => i === 0 || rollShares(p, N).defensive < rollShares(a[i - 1]!, N).defensive,
    ),
  );

  // the roll: a stratified sweep of rng values gives each item about its share, and the shares follow the position
  const share = (pos: number, id: string): number => {
    const cars = roster(N);
    const me = fakeCar(emptyLoadout());
    let n = 0;
    const steps = 1000;
    for (let i = 0; i < steps; i++)
      if (
        rollItem(
          ctxAt([...cars, me], pos, () => (i + 0.5) / steps),
          me,
        ) === id
      )
        n++;
    return n / steps;
  };
  const exact = (pos: number, id: (typeof ITEM_IDS)[number]): number =>
    rollWeight(id, pos, N + 1) / ITEM_IDS.reduce((a, o) => a + rollWeight(o, pos, N + 1), 0);
  // v26: the Skyhammer supply cooldown (GameContext.skyhammerLockS): no box gives one while it runs, the other shares fill in
  const sweepSky = (lockS: number): number => {
    const cars = roster(N);
    const me = fakeCar(emptyLoadout());
    let n = 0;
    for (let i = 0; i < 1000; i++) {
      const c = { ...ctxAt([...cars, me], N + 1, () => (i + 0.5) / 1000), skyhammerLockS: lockS } as GameContext;
      if (rollItem(c, me) === "skyhammer") n++;
    }
    return n;
  };
  r.ok(
    "roll: the last car rolls a Skyhammer about as often as an average item",
    sweepSky(0) >= 45 && sweepSky(0) <= 75,
    String(sweepSky(0)),
    "45 .. 75 of 1000",
  );
  r.eq("roll: nobody rolls a Skyhammer during the supply cooldown", sweepSky(0.1), 0);
  r.ok(
    "roll: the leader's Tail-gunner share matches its weight",
    Math.abs(share(1, "tailgunner") - exact(1, "tailgunner")) < 0.01,
  );
  r.ok(
    "roll: the last car's Hornet share matches its weight",
    Math.abs(share(N + 1, "hornet") - exact(N + 1, "hornet")) < 0.01,
  );
  r.ok(
    "roll: leaders roll more Tail-gunner than the last car",
    share(1, "tailgunner") > share(N + 1, "tailgunner") + 0.02,
  );
  r.ok("roll: the last car rolls more Hornet than the leader", share(N + 1, "hornet") > share(1, "hornet") + 0.02);
  r.ok(
    "roll: the shares of all items add up to 1",
    Math.abs(ITEM_IDS.reduce((a, id) => a + share(3, id), 0) - 1) < 1e-9,
  );

  // replacement: a different item in the mount is weighted by replaceWeight, the same item at its cap never rolls
  const sweep = (car: Car, pos: number, n = 2000): Map<string, number> => {
    const m = new Map<string, number>();
    for (let i = 0; i < n; i++) {
      const id = rollItem(
        ctxAt([...roster(N), car], pos, () => (i + 0.5) / n),
        car,
      );
      if (id !== null) m.set(id, (m.get(id) ?? 0) + 1 / n);
    }
    return m;
  };
  const plain = sweep(fakeCar(emptyLoadout()), 3);
  const carrying = fakeCar(emptyLoadout());
  addItem(carrying.loadout, "missile");
  const withMissile = sweep(carrying, 3);
  r.eq("roll: the same item at its cap never rolls", withMissile.get("missile") ?? 0, 0);
  const rw = TUNING.weapons.replaceWeight;
  r.ok(
    "roll: items for an empty mount keep their relative weights",
    Math.abs(withMissile.get("oil")! / withMissile.get("mine")! / (plain.get("oil")! / plain.get("mine")!) - 1) < 0.06,
  );
  r.eq(
    "roll: while a mount is empty no item for a filled mount rolls (empty mounts first)",
    (withMissile.get("darts") ?? 0) + (withMissile.get("gatling") ?? 0),
    0,
  );
  // every mount filled: a different item is weighted by replaceWeight against a top-up
  const fullL = emptyLoadout();
  addItem(fullL, "missile");
  addItem(fullL, "grapple");
  fullL.front!.charges = 1;
  addItem(fullL, "smoke");
  r.eq(
    "pickupFactor: empty 1; with an empty mount a filled mount 0; all filled: top-up 1, different replaceWeight, same at cap 0",
    [
      pickupFactor(emptyLoadout(), "darts"),
      pickupFactor(carrying.loadout, "oil"),
      pickupFactor(carrying.loadout, "darts"),
      pickupFactor(carrying.loadout, "missile"),
      pickupFactor(fullL, "grapple"),
      pickupFactor(fullL, "darts"),
      pickupFactor(fullL, "missile"),
    ],
    [1, 1, 0, 0, 1, rw, 0],
  );
}

function replaceChecks(r: UnitRecorder): void {
  // replaceItem: pure swap, returns the displaced item
  const l = emptyLoadout();
  addItem(l, "ramplate");
  addItem(l, "rearguard");
  addItem(l, "gatling");
  r.eq("replaceItem into an empty mount returns null", replaceItem(emptyLoadout(), "darts"), null);
  const old = replaceItem(l, "flares");
  r.eq(
    "replaceItem swaps the rear mount: the guard is returned, Flares are mounted fresh",
    [old?.id, l.rear?.id, l.rear?.charges, l.front?.id, l.roof?.id],
    ["rearguard", "flares", 2, "ramplate", "gatling"],
  );
  r.eq(
    "a replaced item is a fresh mount (no heat, no cooldown, no shield hp)",
    [l.rear?.heat, l.rear?.cooldown, l.rear?.ttl, l.rear?.hp],
    [0, 0, 0, 0],
  );

  // pickUpItem: side effects
  const expired: string[] = [];
  const car = { ...fakeCar(emptyLoadout()), expireShield: (slot: string) => expired.push(slot) } as unknown as Car;
  addItem(car.loadout, "rearguard");
  r.ok("pickUpItem: Flares replace a rear guard", pickUpItem(car, "flares") && car.loadout.rear?.id === "flares");
  r.eq("the replaced shield drops as debris (expireShield on its mount)", expired, ["rear"]);
  addItem(car.loadout, "gatling");
  car.gun.held = true;
  car.gun.spin = 0.7;
  r.ok("pickUpItem: a missile replaces the gatling", pickUpItem(car, "missile") && car.loadout.roof?.id === "missile");
  r.eq("the replaced gatling is reset (trigger and spin)", [car.gun.held, car.gun.spin], [false, 0]);
  r.ok(
    "pickUpItem: the same item at its cap is refused",
    !pickUpItem(car, "missile") && car.loadout.roof?.charges === 1,
  );
  const noShield = {
    ...fakeCar(emptyLoadout()),
    expireShield: (slot: string) => expired.push(`x${slot}`),
  } as unknown as Car;
  addItem(noShield.loadout, "oil");
  pickUpItem(noShield, "mine");
  r.eq("replacing a non-shield rear item drops no debris", expired, ["rear"]);
  r.ok(
    "emptySlotShare counts the empty mounts",
    emptySlotShare(emptyLoadout()) === 1 &&
      Math.abs(emptySlotShare(car.loadout) - 1 / 3) < 1e-9 &&
      emptySlotShare(l) === 0,
  );

  // repeat penalty: the last two rolls are weighted down
  const N = 8;
  const cars = (): Car[] => Array.from({ length: N }, () => fakeCar(emptyLoadout()));
  const ctxAt = (all: Car[], rng: () => number): GameContext =>
    ({ ...fakeCtx(all), racePosition: () => 3, rng }) as GameContext;
  const sweepShare = (car: Car, id: string, n = 2000): number => {
    let c = 0;
    for (let i = 0; i < n; i++)
      if (
        rollItem(
          ctxAt([...cars(), car], () => (i + 0.5) / n),
          car,
        ) === id
      )
        c++;
    return c / n;
  };
  const pen = TUNING.weapons.repeatPenalty;
  const fresh = fakeCar(emptyLoadout());
  const base = sweepShare(fresh, "mine");
  const recent1 = fakeCar(emptyLoadout());
  recent1.recentRolls = ["mine"];
  const recent2 = fakeCar(emptyLoadout());
  recent2.recentRolls = ["oil", "mine"];
  const w = (id: (typeof ITEM_IDS)[number]): number => rollWeight(id, 3, N + 1);
  const sum = ITEM_IDS.reduce((a, id) => a + w(id), 0);
  r.ok(
    "repeat: the last roll is weighted by repeatPenalty[0]",
    Math.abs(sweepShare(recent1, "mine") - (w("mine") * pen[0]!) / (sum - w("mine") * (1 - pen[0]!))) < 0.005,
  );
  r.ok(
    "repeat: the roll before it by repeatPenalty[1]",
    Math.abs(
      sweepShare(recent2, "mine") -
        (w("mine") * pen[1]!) / (sum - w("oil") * (1 - pen[0]!) - w("mine") * (1 - pen[1]!)),
    ) < 0.005,
  );
  r.ok(
    "repeat: both are rarer than for a car with no history",
    sweepShare(recent1, "mine") < base && sweepShare(recent2, "mine") < base,
  );

  // pickUpItem keeps only the last two rolls
  const hist = fakeCar(emptyLoadout());
  pickUpItem(hist, "missile");
  pickUpItem(hist, "oil");
  pickUpItem(hist, "ramplate");
  r.eq("recentRolls keeps the last two, newest first", hist.recentRolls, ["ramplate", "oil"]);

  // seeded variety: over many seeds the first roll follows the weights, and different seeds give different first items
  const first = new Map<string, number>();
  const SEEDS = 600;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const rng = mulberry32(seed * 7919);
    const car2 = fakeCar(emptyLoadout());
    const id = rollItem(ctxAt([...cars(), car2], rng), car2)!;
    first.set(id, (first.get(id) ?? 0) + 1 / SEEDS);
  }
  r.ok(
    "seeded variety: many different first items over the seeds",
    first.size === ITEM_IDS.length,
    `${first.size} of ${ITEM_IDS.length}`,
  );
  const worst = Math.max(...ITEM_IDS.map((id) => Math.abs((first.get(id) ?? 0) - w(id) / sum)));
  r.ok(
    "seeded variety: the first-roll distribution over the seeds is close to the weights",
    worst < 0.04,
    worst.toFixed(3),
    "< 0.04",
  );
  const seq = (seed: number): string => {
    const rng = mulberry32(seed);
    const c = fakeCar(emptyLoadout());
    const out: string[] = [];
    for (let i = 0; i < 6; i++) {
      c.loadout = emptyLoadout();
      const id = rollItem(ctxAt([...cars(), c], rng), c)!;
      out.push(id);
      pickUpItem(c, id);
    }
    return out.join(",");
  };
  r.ok(
    "seeded variety: the same seed repeats a sequence, another seed does not",
    seq(5) === seq(5) && seq(5) !== seq(6),
  );
}

function boostChecks(r: UnitRecorder): void {
  const input = (o: Partial<InputState>): InputState => ({ ...NEUTRAL_INPUT, ...o });
  const dt = TUNING.sim.fixedDt;
  const fade = 0.6;
  const car = {
    ...fakeCar(emptyLoadout()),
    vehicle: { boostTimeLeft: 0 },
    spec: { boostFadeTime: fade },
  } as unknown as Car;
  const ctx = fakeCtx([car], []);
  const edges = { primary: false, secondary: false, front: false };
  const M = TUNING.weapons.items.boost;
  r.eq(
    "boost meta: rear, Secondary, 3 s a pickup, 4.5 s cap",
    [M.slot, M.button, M.charges, M.maxCharges],
    ["rear", "secondary", 30, 45],
  );
  r.ok(
    "boost has a roll row and sits in the utility group",
    TUNING.weapons.roll.boost !== undefined && UTILITY_ITEMS.includes("boost"),
  );
  addItem(car.loadout, "boost");
  addItem(car.loadout, "boost");
  r.eq("two pickups add up to the cap", car.loadout.rear?.charges, 45);
  car.loadout.rear!.charges = 30;
  const ticks = Math.round(1 / dt);
  for (let i = 0; i < ticks; i++) routeItemInput(ctx, car, edges, input({ useSecondary: true }), dt);
  r.ok(
    "holding 1 s burns 10 fuel (1 s)",
    Math.abs(car.loadout.rear!.charges - 20) < 0.01,
    car.loadout.rear!.charges.toFixed(3),
    "20",
  );
  r.eq("while held the boost is at the full-force plateau", car.vehicle.boostTimeLeft, fade);
  routeItemInput(ctx, car, edges, input({}), dt);
  r.eq("release: the boost runs on for holdTail only", car.vehicle.boostTimeLeft, TUNING.weapons.boost.holdTail);
  const kept = car.loadout.rear!.charges;
  for (let i = 0; i < 30; i++) routeItemInput(ctx, car, edges, input({}), dt);
  r.eq("released: the fuel is kept", car.loadout.rear?.charges, kept);
  const wire = encodeLoadout(car.loadout);
  r.ok(
    "fuel travels as a rounded-up integer",
    Number.isInteger(wire[5]) && wire[5] === Math.ceil(kept) && isNetLoadout(wire),
  );
  car.loadout.rear!.charges = 0.5;
  for (let i = 0; i < 20; i++) routeItemInput(ctx, car, edges, input({ useSecondary: true }), dt);
  r.eq("empty: the slot clears", car.loadout.rear, null);
}

function routingChecks(r: UnitRecorder): void {
  const input = (o: Partial<InputState>): InputState => ({ ...NEUTRAL_INPUT, ...o });
  const spawned: unknown[] = [];
  const car = fakeCar(emptyLoadout());
  const ctx = fakeCtx([car], spawned);
  const edges = { primary: false, secondary: false, front: false };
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
    r.eq(
      "a multi-charge item keeps its slot after a press",
      [log.slice(-1)[0], car.loadout.roof?.charges],
      ["press:front", 2],
    );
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
  frontRoutingChecks(r, input);
}

/** A front item driven by the Front fire button (v23, the Grapple's slot): only that button presses / holds / releases it.
 *  The ram plate's def is borrowed for the check (no real item uses the button yet). */
function frontRoutingChecks(r: UnitRecorder, input: (o: Partial<InputState>) => InputState): void {
  const car = fakeCar(emptyLoadout());
  const ctx = fakeCtx([car], []);
  const edges = { primary: false, secondary: false, front: false };
  const log: string[] = [];
  const d = ITEMS.ramplate;
  const orig = { ...d };
  try {
    d.button = "front";
    d.onPress = (_c, _o, _i, aim) => (log.push(`press:${aim}`), false);
    d.onHold = () => void log.push("hold");
    d.onRelease = () => void log.push("release");
    addItem(car.loadout, "ramplate");
    const step = (o: Partial<InputState>): void => routeItemInput(ctx, car, edges, input(o), 1 / 60);
    step({ useItem: true });
    step({});
    step({ useSecondary: true });
    step({});
    r.eq("Primary and Secondary do not drive a front item", log, []);
    step({ useFront: true });
    r.eq("Front fire presses it on the rising edge", log, ["press:front"]);
    step({ useFront: true });
    r.eq("held: onHold", log.slice(-1), ["hold"]);
    step({});
    r.eq("released: onRelease", log.slice(-1), ["release"]);
    log.length = 0;
    step({ useFront: true, lookBack: true });
    r.eq("Look back aims a front press backward", log, ["press:back"]);
    step({});
    d.button = "primary";
    log.length = 0;
    step({ useFront: true });
    r.eq("an item on another button ignores Front fire", log, []);
  } finally {
    Object.assign(d, orig);
  }
}

function protocolV5Checks(r: UnitRecorder): void {
  r.eq("protocol version", PROTOCOL_VERSION, 14);
  const l = emptyLoadout();
  r.eq("encode: empty", encodeLoadout(l), [null, 0, null, 0, null, 0]);
  addItem(l, "missile");
  r.eq("encode: roof missile", encodeLoadout(l), ["missile", 1, null, 0, null, 0]);
  const wire = decode(JSON.stringify({ type: "x", ld: encodeLoadout(l) }))!.ld;
  r.ok("the wire form validates", isNetLoadout(wire));
  const back = decodeLoadout(wire as ReturnType<typeof encodeLoadout>, emptyLoadout());
  r.eq(
    "round trip through JSON",
    [back.roof?.id, back.roof?.charges, back.front, back.rear],
    ["missile", 1, null, null],
  );
  const into = emptyLoadout();
  into.rear = mountItem("missile");
  decodeLoadout([null, 0, null, 0, null, 0], into);
  r.eq("decode overwrites the previous loadout", into, { roof: null, front: null, rear: null });
  r.eq(
    "decode: an unknown item id reads as empty",
    decodeLoadout(["nope" as never, 3, null, 0, null, 0], emptyLoadout()).roof,
    null,
  );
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
  const at = (dist: number, deg: number) =>
    car(Math.sin((deg * Math.PI) / 180) * dist, Math.cos((deg * Math.PI) / 180) * dist);
  const a = at(30, -10);
  const b = at(50, 0);
  const c = at(70, 12);
  const d = at(60, 5);
  const H = TUNING.weapons.hornet;
  const lock = (cars: ReturnType<typeof car>[], max = 3) =>
    multiLock(me, [me, ...cars], "front", H.lockRange, H.lockConeDeg, max);
  const nearestFirst = lock([c, a, b]);
  r.ok("multiLock: nearest first", nearestFirst[0] === a && nearestFirst[1] === b && nearestFirst[2] === c);
  r.eq("multiLock: three targets", lock([a, b, c]).length, 3);
  r.ok(
    "multiLock: capped at max, nearest kept",
    lock([c, d, b, a], 3).length === 3 && !lock([c, d, b, a], 3).includes(c),
  );
  r.eq("multiLock: fewer targets than max", lock([a]).length, 1);
  r.eq("multiLock: none", lock([]).length, 0);
  r.eq("multiLock: never the owner", multiLock(me, [me], "front", 100, 30, 3).length, 0);
  r.eq(
    "multiLock: outside the cone / range / behind are skipped",
    lock([at(50, 45), at(H.lockRange + 5, 0), at(40, 180)]).length,
    0,
  );
  r.eq(
    "multiLock: the first of one is lockTarget's",
    multiLock(me, [me, a, b], "front", H.lockRange, H.lockConeDeg, 1)[0],
    lockTarget(me, [me, a, b], "front", H.lockRange, H.lockConeDeg),
  );
  r.eq("multiLock: max 0 gives nothing", lock([a, b], 0).length, 0);
  r.eq("multiLock: the rear cone", multiLock(me, [me, at(30, 180), at(40, 0)], "rear", 100, 30, 3).length, 1);
  r.eq(
    "hornetLockTargets: front uses the swarm's cone",
    hornetLockTargets(me, [me, a, b, c, d], "front").length,
    H.maxTargets,
  );
  r.eq(
    "hornetLockTargets: rear uses the rear lock",
    hornetLockTargets(me, [me, at(40, 180), at(60, 175)], "rear").length,
    2,
  );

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
  r.ok(
    "fanOffset: the ends are half the fan either side",
    Math.abs(fan[0]! + (H.fanDeg * Math.PI) / 360) < 1e-9 &&
      Math.abs(fan[H.count - 1]! - (H.fanDeg * Math.PI) / 360) < 1e-9,
  );
  r.ok(
    "fanOffset: increasing",
    fan.every((x, i) => i === 0 || x > fan[i - 1]!),
  );
  r.eq("fanOffset: one rocket goes straight", fanOffset(0, 1, 24), 0);
  {
    const a = { id: "a", wrecked: false };
    const b = { id: "b", wrecked: true };
    const c = { id: "c", wrecked: false };
    const t = [a, b, c, a, b, c];
    r.eq("liveHornetTarget: an intact lock keeps its rocket", liveHornetTarget(t, 2)?.id, "c");
    r.eq("liveHornetTarget: a wrecked lock passes to the next car up", liveHornetTarget(t, 4)?.id, "c");
    r.eq("liveHornetTarget: wraps round", liveHornetTarget([a, b], 1)?.id, "a");
    r.eq("liveHornetTarget: every lock down -> flies straight", liveHornetTarget([b, b], 0), null);
    r.eq("liveHornetTarget: no lock -> flies straight", liveHornetTarget([null, null], 1), null);
  }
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

/** Flares and smoke against a Hornet ripple still in the launcher. */
function rippleFlares(r: UnitRecorder): void {
  const at = (name: string, x: number, z: number) => ({
    name,
    position: { x, y: 0, z },
    forward: { x: 0, z: 1 },
    wrecked: false,
  });
  const owner = at("owner", 0, 0);
  const a = at("a", 0, 30);
  const b = at("b", 18, 50);
  const concealment = new Concealment();
  const ctx = { cars: [owner, a, b], concealment } as unknown as GameContext;
  const swarmOf = (targets: ReturnType<typeof at>[]) => {
    const s = new HornetSwarm(ctx, owner as unknown as Car, "front", targets as unknown as Car[]);
    const next = (i: number) =>
      (s as unknown as { targetFor(i: number): { name: string } | null }).targetFor(i)?.name ?? null;
    return { s, next };
  };
  const two = swarmOf([a, b, a, b]);
  breakLocks([two.s], a);
  r.eq(
    "flares: the ripple's later rockets drop the flared car for the other lock",
    [two.next(2), two.next(3)],
    ["b", "b"],
  );
  const one = swarmOf([a, a, a]);
  breakLocks([one.s], a);
  r.ok("flares: a swarm still counts as having left with a lock", one.s.leftWithLock);
  r.eq("flares: no fresh lock on the flared car mid-ripple", one.next(1), "b");
  b.wrecked = true;
  r.eq("flares: with nobody else the rest fly straight", one.next(2), null);
  b.wrecked = false;
  // smoke: the same hole (a rocket launched at a car that can no longer be locked)
  const smoked = swarmOf([a, b]);
  concealment.spawn(9, 0, 1, 30, 0, 0, 6, TUNING.weapons.smoke.burstTtlS, false, 1); // round a only: the way to b is open
  concealment.step(0.5);
  r.ok("smoke: (the car is hidden)", concealment.isHidden(0, 0, 30));
  r.eq("smoke: a rocket still in the launcher does not lock a hidden car", smoked.next(0), "b");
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
  r.eq(
    "the owner's projectiles lost their target",
    [onMe1.targetCar, onMe2.targetCar, onMe1.cleared, onMe2.cleared],
    [null, null, 1, 1],
  );
  r.eq("a projectile on another car is untouched", [onOther.targetCar === other, onOther.cleared], [true, 0]);
  r.eq(
    "an unlocked projectile, a dart and a finished one are untouched",
    [free.cleared, gone.cleared, gone.targetCar === me],
    [0, 0, true],
  );
  r.eq("a second burst finds nothing left", breakLocks(all, me), 0);
  r.eq("breakLocks with no weapons", breakLocks([], me), 0);

  rippleFlares(r);

  // incoming side: a car at the origin facing +Z (right = +X)
  const side = (x: number, z: number) => incomingSide(0, 0, 0, 1, x, z);
  r.eq("incoming: ahead", side(2, 40), "front");
  r.eq("incoming: behind", side(-3, -40), "rear");
  r.eq("incoming: right", side(40, 5), "right");
  r.eq("incoming: left", side(-40, 5), "left");
  r.eq("incoming: just inside the front sector", side(30, 31), "front");
  r.eq("incoming: just inside the right sector", side(31, 30), "right");
  r.eq(
    "incoming: turns with the heading (facing -Z the +Z side is the rear)",
    incomingSide(0, 0, 0, -1, 0, 40),
    "rear",
  );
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
  r.eq(
    "projectile kind and target survive the wire",
    back.projectiles.map((p) => [p.k, (p as { t?: number }).t ?? null]),
    [
      ["dart", null],
      ["hornet", 2],
    ],
  );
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
  r.ok(
    "rotated: a ray along z at x = 1.5 (inside the long half length) hits",
    rayObb(1.5, 0.5, 0, 0, 0, 1, rot, 100, out),
  );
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
  r.eq(
    "one round every 3 ticks",
    gaps.every((x) => x === 3),
    true,
  );
  r.eq("rounds fired and ammo agree", roundTicks.length, 80 - ammo);
  r.range(
    "heat rises per round",
    heat,
    roundTicks.length * T.heatPerRound - 1e-9,
    roundTicks.length * T.heatPerRound + 1e-9,
  );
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
  r.ok(
    "the unlock happens at or below unlockHeat",
    !h.locked && hh <= T.unlockHeat + 1e-9,
    `heat ${hh}`,
    `<= ${T.unlockHeat}`,
  );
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
  r.ok(
    "an empty gun does not spin up",
    (() => {
      const e = newGunState();
      gatlingStep(e, 0, true, 0, dt);
      return e.spin === 0 && !e.firing;
    })(),
  );
  r.near("slewAngle: limited step", slewAngle(0, 1, 0.1), 0.1, 1e-12);
  r.near("slewAngle: reaches the target", slewAngle(0.95, 1, 0.1), 1, 1e-12);
  r.near("slewAngle: the short way round (3.0 -> -3.0 passes PI)", slewAngle(3.0, -3.0, 0.1), 3.1, 1e-12);
  r.range("slewAngle: result wrapped", slewAngle(3.1, -3.1, 0.2), -Math.PI, Math.PI);
}

function gatlingAimChecks(r: UnitRecorder): void {
  const car = (x: number, z: number, fx = 0, fz = 1) => ({ position: { x, z }, forward: { x: fx, z: fz } });
  const me = car(0, 0);
  const at = (dist: number, deg: number) =>
    car(Math.sin((deg * Math.PI) / 180) * dist, Math.cos((deg * Math.PI) / 180) * dist);
  const near = at(30, 10);
  const far = at(60, 0);
  const wide = at(20, 40);
  const away = at(80, 0);
  const cars = [me, far, near, wide];
  const T = TUNING.weapons.gatling;
  r.same("the nearest car in the cone", gatlingTarget(me, cars, "front", T.range, T.coneDeg), near);
  r.same(
    "a car outside the 25 degree cone is ignored",
    gatlingTarget(me, [me, wide], "front", T.range, T.coneDeg),
    null,
  );
  r.same("out of range is ignored", gatlingTarget(me, [me, car(0, 120)], "front", T.range, T.coneDeg), null);
  r.same("the owner is never its own target", gatlingTarget(me, [me], "front", T.range, T.coneDeg), null);
  const behind = at(30, 180);
  r.same(
    "rear cone picks the car behind, not the ones ahead",
    gatlingTarget(me, [me, near, behind], "rear", T.range, T.coneDeg),
    behind,
  );
  // line of sight: the nearest is blocked, the next clear one is taken
  const blockNear = (_o: unknown, t: unknown): boolean => t !== near;
  r.same(
    "a blocked nearest car falls through to the next",
    gatlingTarget(me, cars, "front", T.range, T.coneDeg, blockNear),
    far,
  );
  r.same(
    "all blocked: no target (fires along the nose)",
    gatlingTarget(me, cars, "front", T.range, T.coneDeg, () => false),
    null,
  );
  r.same(
    "a clear line keeps the nearest",
    gatlingTarget(me, cars, "front", T.range, T.coneDeg, () => true),
    near,
  );
  r.same(
    "skip rejects wrecks",
    gatlingTarget(me, cars, "front", T.range, T.coneDeg, undefined, (c) => c === near),
    far,
  );
  r.same("beyond the range stays out", gatlingTarget(me, [me, away], "front", 70, T.coneDeg), null);
  // mount points follow the spec dims
  for (const id of ["striker", "bulwark", "wasp", "lance"] as const) {
    const spec = resolveCarSpec(id);
    const m = mountPoints(spec);
    r.ok(
      `${id}: roof above the bumpers and inside the body`,
      m.roof.y > m.front.y && Math.abs(m.roof.z) < spec.length / 2 && m.front.z > 0 && m.rear.z < 0,
    );
    r.ok(`${id}: roof mount is on the centreline`, m.roof.x === 0);
  }
  r.ok(
    "the gatling rolls with a positive weight at both ends",
    rollWeight("gatling", 1, 8) > 0 && rollWeight("gatling", 8, 8) > 0,
  );
}

function gatlingProtocolChecks(r: UnitRecorder): void {
  const msg = {
    type: "snapshot",
    events: [
      {
        type: "bulletHit",
        tick: 5,
        h: [
          [1, 2, 3, 1],
          [4, 5, 6, 0],
        ],
      },
    ],
    cars: [{ f: CAR_FLAG_FIRING | CAR_FLAG_AIMBACK | CAR_FLAG_OVERHEAT, gt: 2, gh: 73 }],
  };
  const back = decode(JSON.stringify(msg)) as unknown as typeof msg;
  r.eq("bulletHit batch survives the wire", back.events, msg.events);
  r.eq("flags, aim target and heat survive the wire", back.cars, msg.cars);
  r.ok(
    "the three flag bits are distinct from the old ones",
    [CAR_FLAG_FIRING, CAR_FLAG_AIMBACK, CAR_FLAG_OVERHEAT].every((f) => f > 8 && (f & (f - 1)) === 0),
  );
  const l = emptyLoadout();
  addItem(l, "gatling");
  r.eq(
    "a gatling mounts on the roof with its rounds",
    [l.roof?.id, l.roof?.charges],
    ["gatling", TUNING.weapons.items.gatling.charges],
  );
  r.eq("its charges travel in the loadout", encodeLoadout(l), [
    "gatling",
    TUNING.weapons.items.gatling.charges,
    null,
    0,
    null,
    0,
  ]);
  addItem(l, "gatling");
  r.eq(
    "a second pickup adds rounds up to the cap",
    l.roof?.charges,
    Math.min(TUNING.weapons.items.gatling.maxCharges, 2 * TUNING.weapons.items.gatling.charges),
  );
  r.ok(
    "at the cap a gatling box is refused",
    !canAccept(l, "gatling") || l.roof!.charges < TUNING.weapons.items.gatling.maxCharges,
  );
}

/** A fake car for the hazard pass: four wheels `half` m either side of (x, z), `base` m apart, all grounded. */
function hazardCar(index: number, x: number, z: number, half = 0.9, base = 2.7): HazardCar {
  return {
    index,
    wrecked: false,
    x,
    y: 0,
    z,
    grounded: [true, true, true, true],
    wx: [x - half, x + half, x - half, x + half],
    wy: [0, 0, 0, 0],
    wz: [z + base / 2, z + base / 2, z - base / 2, z - base / 2],
    oil: [1, 1, 1, 1],
  };
}

function hazardChecks(r: UnitRecorder): void {
  const W = TUNING.weapons;
  // geometry
  r.ok("disc: inside / outside", pointInDisc(1, 1, 0, 0, 2) && !pointInDisc(2, 2, 0, 0, 2));
  r.ok(
    "swept disc: a segment that jumps across it still hits",
    segmentHitsDisc(-10, 0, 10, 0, 0, 0.5, 1) && !segmentHitsDisc(-10, 3, 10, 3, 0, 0.5, 1),
  );
  // heading 0 = +z: along = z, across = x
  r.ok(
    "rect: inside along 0.3 / across 2.5",
    pointInRect(2.4, 0.29, 0, 0, 0, 0.3, 2.5) &&
      !pointInRect(2.6, 0, 0, 0, 0, 0.3, 2.5) &&
      !pointInRect(0, 0.4, 0, 0, 0, 0.3, 2.5),
  );

  r.ok(
    "rect: rotated by 90 degrees the long side lies along x",
    pointInRect(2.4, 0.2, 0, 0, Math.PI / 2, 2.5, 0.3) && !pointInRect(0.2, 2.4, 0, 0, Math.PI / 2, 2.5, 0.3),
  );
  r.ok(
    "swept rect: a 20 m step over a 0.6 m strip hits",
    segmentHitsRect(0, -10, 0, 10, 0, 0, 0, 0.3, 2.5) && !segmentHitsRect(5, -10, 5, 10, 0, 0, 0, 0.3, 2.5),
  );
  r.ok("swept rect: a segment ending short of the strip misses", !segmentHitsRect(0, -10, 0, -0.5, 0, 0, 0, 0.3, 2.5));
  // owner grace and the oil spread
  r.ok(
    "owner grace: the owner is spared 1.5 s, others never",
    !hazardAffects({ owner: 2, age: 1 }, 2) &&
      hazardAffects({ owner: 2, age: 1.6 }, 2) &&
      hazardAffects({ owner: 2, age: 0 }, 3),
  );
  r.ok(
    "oil spreads in over spreadS",
    Math.abs(oilRadiusAt({ radius: 3, age: W.oil.spreadS / 2 }) - 1.5) < 1e-9 &&
      oilRadiusAt({ radius: 3, age: 5 }) === 3,
  );

  // per-wheel oil multipliers: a disc covering the left wheels only
  const hz = new GroundHazards();
  const ev: HazardEvent[] = [];
  hz.spawn({ kind: "oil", owner: -1, x: -3.5, y: 0, z: 0, yaw: 0 });
  hz.step(1);
  const c = hazardCar(0, 0, 0);
  hz.process([c], ev);
  r.eq("oil: only the left wheels are slick (front 0.35, rear 0.06)", c.oil, [
    W.oil.gripMulFront,
    1,
    W.oil.gripMulRear,
    1,
  ]);
  const c2 = hazardCar(1, 0, 0);
  c2.grounded[0] = false;
  hz.process([c2], ev);
  r.eq("oil: a wheel in the air is not slick", c2.oil, [1, 1, W.oil.gripMulRear, 1]);
  const c3 = hazardCar(2, 40, 0);
  hz.process([c3], ev);
  r.eq("oil: far away, nothing", c3.oil, [1, 1, 1, 1]);
  hz.spawn({ kind: "oil", owner: -1, x: 3.5, y: 0, z: 0, yaw: 0 });
  hz.step(1);
  const c4 = hazardCar(3, 0, 0);
  hz.process([c4], ev);
  r.eq("oil: two slicks, all four wheels, the multiplier does not stack", c4.oil, [
    W.oil.gripMulFront,
    W.oil.gripMulFront,
    W.oil.gripMulRear,
    W.oil.gripMulRear,
  ]);
  // oily tyres: a wheel that was in a slick keeps a reduced multiplier that recovers linearly to 1 over residualS
  const oily = new OilyTyres();
  oily.step([true, false, true, false], 1 / 60);
  r.eq(
    "oily tyres: in the slick the multiplier is the slick's, front and rear differ",
    [oily.multiplier(0), oily.multiplier(1), oily.multiplier(2), oily.multiplier(3)],
    [W.oil.gripMulFront, 1, W.oil.gripMulRear, 1],
  );
  r.ok(
    "oily tyres: the rear lets go harder than the front (rear < front < 1)",
    W.oil.gripMulRear < W.oil.gripMulFront && W.oil.gripMulFront < 1,
    `${W.oil.gripMulRear} < ${W.oil.gripMulFront}`,
    "rear < front < 1",
  );
  r.eq(
    "oil level from the multipliers: in the slick 1, clean 0",
    [oilLevelOf(0, W.oil.gripMulFront), oilLevelOf(2, W.oil.gripMulRear), oilLevelOf(1, 1)],
    [1, 1, 0],
  );
  const sum = { level: 0, inSlick: false };
  oilSummary([W.oil.gripMulFront, 1, W.oil.gripMulRear, 1], sum);
  r.ok(
    "oil summary: two wheels in = level 0.5, in a slick",
    Math.abs(sum.level - 0.5) < 1e-9 && sum.inSlick,
    `${sum.level} ${sum.inSlick}`,
    "0.5 true",
  );
  oilSummary([0.9, 1, 1, 1], sum);
  r.ok(
    "oil summary: a wheel on its way back is not 'in the slick'",
    !sum.inSlick && sum.level > 0 && sum.level < 0.1,
    `${sum.level.toFixed(3)} ${sum.inSlick}`,
    "< 0.1 false",
  );
  const half = Math.round((W.oil.residualS / 2) * 60);
  for (let i = 0; i < half; i++) oily.step([false, false, false, false], 1 / 60);
  const mid = 1 - (1 - W.oil.gripMulFront) * (1 - half / (W.oil.residualS * 60));
  r.ok(
    "oily tyres: halfway through the recovery it is halfway back",
    Math.abs(oily.multiplier(0) - mid) < 1e-9 && oily.multiplier(0) > W.oil.gripMulFront && oily.multiplier(0) < 1,
    oily.multiplier(0).toFixed(3),
    mid.toFixed(3),
  );
  for (let i = 0; i < Math.ceil(W.oil.residualS * 60); i++) oily.step([false, false, false, false], 1 / 60);
  r.eq("oily tyres: after residualS the wheel is clean again", oily.multiplier(0), 1);
  // through the pass: a car that drove out of the slick still has its left wheels reduced for a moment
  const rz = new GroundHazards();
  rz.spawn({ kind: "oil", owner: -1, x: -3.5, y: 0, z: 0, yaw: 0 });
  rz.step(1);
  const cr = hazardCar(5, 0, 0);
  rz.process([cr], ev);
  const away = hazardCar(5, 0, 40);
  rz.process([away], ev, 1 / 60);
  r.ok(
    "oily tyres: the left wheels keep a reduced multiplier just after leaving",
    away.oil[0]! < 1 && away.oil[0]! >= W.oil.gripMulFront && away.oil[1] === 1,
    away.oil.join("/"),
    "left < 1, right 1",
  );
  rz.process([hazardCar(5, 0, 40)], ev, W.oil.residualS);
  const clean = hazardCar(5, 0, 40);
  rz.process([clean], ev, 1 / 60);
  r.eq("oily tyres: and are clean again after residualS", clean.oil, [1, 1, 1, 1]);
  rz.clearOily(5);
  const own = new GroundHazards();
  own.spawn({ kind: "oil", owner: 0, x: 0, y: 0, z: 0, yaw: 0 });
  own.step(W.oil.spreadS + 0.1);
  const co = hazardCar(0, 0, 0);
  own.process([co], ev);
  r.eq("oil: the owner inside the grace is untouched", co.oil, [1, 1, 1, 1]);
  own.step(W.hazards.ownerGraceS);
  own.process([co], ev);
  r.eq("oil: after the grace the owner is slick", co.oil, [
    W.oil.gripMulFront,
    W.oil.gripMulFront,
    W.oil.gripMulRear,
    W.oil.gripMulRear,
  ]);

  // ttl expiry and the cap
  const t = new GroundHazards();
  t.spawn({ kind: "oil", owner: -1, x: 0, y: 0, z: 0, yaw: 0 });
  t.step(W.oil.ttl - 0.1);
  const aliveBefore = t.list.length;
  t.step(0.2);
  r.eq("oil expires at its ttl", [aliveBefore, t.list.length], [1, 0]);
  const cap = new GroundHazards();
  const ids: number[] = [];
  for (let i = 0; i < W.hazards.cap + 5; i++)
    ids.push(cap.spawn({ kind: "oil", owner: -1, x: i, y: 0, z: 0, yaw: 0 }).id);
  r.eq("the list is capped and the oldest are dropped", [cap.list.length, cap.list[0]!.id], [W.hazards.cap, ids[5]]);

  // spikes: first contact per wheel per car, 3 cars use the strip up
  const sp = new GroundHazards();
  const strip = sp.spawn({ kind: "spikes", owner: -1, x: 0, y: 0, z: 0, yaw: 0 });
  // the car rolls through the strip in 0.5 m steps along +z; its right wheels (x = +0.9) are on the strip (across +-2.5), its left wheels too
  const roll = (idx: number, x: number): number[] => {
    const wheels = new Set<number>();
    let events = 0;
    let prevHits = 0;
    for (let z = -6; z <= 6; z += 0.5) {
      const out: HazardEvent[] = [];
      sp.process([hazardCar(idx, x, z)], out);
      for (const e of out)
        if (e.type === "puncture") {
          wheels.add(e.wheel);
          events++;
        }
      prevHits = events;
    }
    void prevHits;
    return [wheels.size, events];
  };
  r.eq("spikes: a car across the strip punctures its four wheels once each", roll(0, 0), [4, 4]);
  r.eq("spikes: driving back and forth over it again does nothing for the same car", roll(0, 0), [0, 0]);
  r.eq("spikes: a car beside the strip is untouched", roll(1, 5), [0, 0]);
  r.eq("spikes: one half only (right wheels): exactly two wheels", roll(1, 3.2), [2, 2]);
  r.eq("spikes: use count", strip.uses, 2);
  const third = roll(2, 0);
  r.eq(
    "spikes: the third car is punctured and uses it up",
    [third, strip.uses, Number.isFinite(strip.retireIn)],
    [[4, 4], 3, true],
  );
  r.eq("spikes: a fourth car is spared", roll(3, 0), [0, 0]);
  sp.step(W.spikes.retireDelayS + 0.1);
  r.eq("spikes: the strip is removed a moment after the third car", sp.list.length, 0);
  // a fast car: 20 m between two ticks must not tunnel
  const fast = new GroundHazards();
  fast.spawn({ kind: "spikes", owner: -1, x: 0, y: 0, z: 0, yaw: 0 });
  const o1: HazardEvent[] = [];
  fast.process([hazardCar(0, 0, -1.4)], o1);
  fast.process([hazardCar(0, 0, 1.4)], o1);
  r.eq("spikes: a 2.8 m step that jumps over the 0.6 m strip still punctures", o1.length, 4);

  // mines: arming, radius, owner
  const m = new GroundHazards();
  m.spawn({ kind: "mine", owner: 5, x: 0, y: 0, z: 0, yaw: 0 });
  const mo: HazardEvent[] = [];
  const near = hazardCar(0, 2.4, 0);
  m.process([near], mo);
  r.eq("mine: not armed yet", mo.length, 0);
  m.step(W.mine.armS + 0.01);
  m.process([hazardCar(0, 2.6, 0)], mo);
  r.eq("mine: armed, but a car at 2.6 m is outside", mo.length, 0);
  m.process([near], mo);
  r.eq(
    "mine: armed, a car at 2.4 m sets it off (and it is used up)",
    [mo.map((e) => e.type), m.list.length],
    [["mine"], 0],
  );
  const m2 = new GroundHazards();
  m2.spawn({ kind: "mine", owner: 0, x: 0, y: 0, z: 0, yaw: 0 });
  m2.step(W.mine.armS + 0.1);
  const mo2: HazardEvent[] = [];
  m2.process([hazardCar(0, 0, 0)], mo2);
  r.eq("mine: the owner inside the grace does not trigger it", mo2.length, 0);
  m2.step(W.hazards.ownerGraceS);
  m2.process([hazardCar(0, 0, 0)], mo2);
  r.eq("mine: after the grace it does", mo2.length, 1);

  // roll weights
  for (const id of ["oil", "spikes", "barrier", "mine"] as const) {
    r.ok(`${id}: positive roll weight at both ends`, rollWeight(id, 1, 8) > 0 && rollWeight(id, 8, 8) > 0);
  }
}

function hazardProtocolChecks(r: UnitRecorder): void {
  const hazards: NetHazard[] = [
    { id: 1, k: "oil", p: [1, 0, 2], yaw: 0.5, ttl: 12, ag: 6 },
    { id: 2, k: "barrier", p: [3, 0.45, 4], yaw: 1, q: [0, 0.38, 0, 0.92] },
    { id: 3, k: "mine", p: [5, 0, 6], yaw: 0, ttl: 20, ag: 0.5 },
  ];
  const msg = {
    type: "snapshot",
    hazards,
    events: [
      { type: "deploy", tick: 3, car: 1, k: "oil" },
      { type: "puncture", tick: 4, car: 2, wheel: 3 },
    ],
  };
  const back = decode(JSON.stringify(msg)) as unknown as typeof msg;
  r.eq("hazards, deploy and puncture survive the wire", back, msg);
  r.ok("every well-formed hazard passes isNetHazard", hazards.every(isNetHazard));
  r.ok(
    "unknown kind, bad position or a quaternion on an oil slick are refused",
    !isNetHazard({ id: 1, k: "napalm", p: [0, 0, 0], yaw: 0 }) &&
      !isNetHazard({ id: 1, k: "oil", p: [0, 0], yaw: 0 }) &&
      !isNetHazard({ id: 1, k: "oil", p: [0, 0, NaN], yaw: 0 }) &&
      !isNetHazard({ id: 1, k: "oil", p: [0, 0, 0], yaw: 0, q: [0, 0, 0, 1] }) &&
      !isNetHazard(null) &&
      !isNetHazard({ id: 1.5, k: "oil", p: [0, 0, 0], yaw: 0 }),
  );
  r.eq("the wire kinds", NET_HAZARD_KINDS, ["oil", "spikes", "mine", "barrier"]);
  // interpolation: the barrier blends by id, statics stay
  const snap = (tick: number, bx: number): NetSnapshot =>
    ({
      tick,
      hazards: [hazards[0]!, { id: 2, k: "barrier", p: [bx, 0.45, 4], yaw: 1, q: [0, 0, 0, 1] }],
    }) as unknown as NetSnapshot;
  const mid = blendHazards({ a: snap(10, 0), b: snap(12, 2), t: 0.5, extrap: 0 });
  r.eq("barrier is interpolated, oil is not", [mid[0]!.p, mid[1]!.p[0]], [[1, 0, 2], 1]);
  const far = blendHazards({ a: snap(10, 0), b: snap(12, 500), t: 0.5, extrap: 0 });
  r.eq("a teleporting barrier stays", far[1]!.p[0], 0);
  const alone = blendHazards({ a: snap(10, 0), b: null, t: 0, extrap: 0 });
  r.eq("without a next snapshot the list is the newest one", alone.length, 2);
}

function awarenessChecks(r: UnitRecorder): void {
  const H = TUNING.ai.hazards;
  const dt = TUNING.sim.fixedDt;
  const skill = (aggression: number): BotSkill => ({ aggression }) as BotSkill;
  r.ok(
    "hash01: deterministic, in [0, 1), differs per id",
    hash01(3, 1) === hash01(3, 1) && hash01(3, 1) >= 0 && hash01(3, 1) < 1 && hash01(3, 1) !== hash01(4, 1),
  );
  // find ids that are never / always missed by an easy bot
  let seen = -1;
  let missed = -1;
  for (let id = 1; id < 400 && (seen < 0 || missed < 0); id++) {
    if (hash01(id, 2) < H.missChance[0]!) missed = missed < 0 ? id : missed;
    else seen = seen < 0 ? id : seen;
  }
  const a = new HazardAwareness(2);
  r.ok("out of the see range: not known", !a.knows(seen, -1, H.seeRangeM[0]! + 5, 0, skill(0), 10, dt));
  r.ok("in range: not known before the reaction time", !a.knows(seen, -1, 30, 1, skill(0), 10, dt));
  const extra = Math.round(H.extraDelayS[0]! / dt);
  r.ok(
    "known once the reaction time and the easy extra delay have passed",
    a.knows(seen, -1, 30, 1 + 10 + extra, skill(0), 10, dt),
  );
  r.ok("a missed hazard is not known at 30 m even much later", !a.knows(missed, -1, 30, 5000, skill(0), 10, dt));
  r.ok("... but is at the close-notice distance", a.knows(missed, -1, H.closeNoticeM - 1, 5001, skill(0), 10, dt));
  r.ok(
    "an expert (aggression 1) never misses and has no extra delay",
    new HazardAwareness(2).knows(missed, -1, 100, 12, skill(1), 10, dt) === false &&
      new HazardAwareness(2).knows(missed, -1, 100, 10, skill(1), 10, dt) === false,
  );
  const b = new HazardAwareness(2);
  b.knows(missed, -1, 100, 0, skill(1), 10, dt);
  r.ok("... after the reaction time the expert knows it at 100 m", b.knows(missed, -1, 100, 10, skill(1), 10, dt));
  r.ok("a bot always knows its own drop", new HazardAwareness(2).knows(missed, 2, 20, 0, skill(0), 10, dt));
  r.ok("a hazard behind the bot is forgotten", !b.knows(missed, -1, -(H.passedM + 1), 20, skill(1), 10, dt));
}

/** Two racers that finish on the same tick (equal finishTime): the one further past the line (`finishPosition`) is ahead in
 *  the standings and in the live positions, whatever their indices and whatever they have driven since. */
async function sameTickFinish(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap("test-oval")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [0, 1, 2].map((i) => ({ name: `r${i}`, control: "external" as const, carClass: "striker" as const })),
  });
  try {
    session.debug.reset({ laps: 1 });
    const rm = (session as unknown as { raceManager: RaceManager }).raceManager;
    const [a, b, c] = session.racers as [Car, Car, Car];
    const put = (car: Car, finishTime: number | null, finishPosition: number, p: number): void => {
      rm.setCarState(car, { ...rm.getCarState(car), finishTime, finishPosition, p, lap: finishTime === null ? 0 : 1 });
    };
    // a (index 0) finished second on the tick, b (index 1) first: but a has driven on and is further round now
    put(a, 12.5, 2, 1.08);
    put(b, 12.5, 1, 1.02);
    put(c, null, 0, 0.9);
    r.eq("compareFinished: b before a on the same tick", Math.sign(rm.compareFinished(b, a)), -1);
    r.eq("compareFinished: a after b", Math.sign(rm.compareFinished(a, b)), 1);
    r.eq("compareFinished: an unfinished car has no finish order", Math.sign(rm.compareFinished(c, a)), 0);
    r.eq("live positions: b 1, a 2, c 3", [rm.position(b), rm.position(a), rm.position(c)], [1, 2, 3]);
    const { standings, order } = session.liveStandings();
    r.eq("standings order: b, a, c (not by car index)", order, [1, 0, 2]);
    r.eq(
      "standings positions",
      standings.map((s) => s.position),
      [1, 2, 3],
    );
    r.ok(
      "standings: b has no gap, a the same time",
      standings[0]!.gap === "" && standings[1]!.gap === "+0.000",
      standings[1]!.gap,
    );
    // no finishPosition known (0, a replica before its full state): the old rule, progress then index
    put(a, 12.5, 0, 1.08);
    put(b, 12.5, 0, 1.02);
    r.eq("without finishPosition: by progress", [rm.position(a), rm.position(b)], [1, 2]);
    // a later finisher is behind both, an earlier one ahead
    put(a, 12.5, 1, 1.08);
    put(b, 12.5, 2, 1.02);
    put(c, 13, 3, 1.0);
    r.eq("a later finish time is behind", [rm.position(a), rm.position(b), rm.position(c)], [1, 2, 3]);
  } finally {
    session.dispose();
  }
}

export function weaponsSuites(): UnitSuite[] {
  return [
    { name: "unit: same-tick finishers keep their finish order", run: sameTickFinish },
    { name: "unit: weapons loadout", run: loadoutChecks },
    { name: "unit: weapons shield sectors", run: shieldChecks },
    { name: "unit: weapons bumper shields", run: bumperShieldChecks },
    { name: "unit: weapons rear lock", run: lockChecks },
    { name: "unit: weapons item roll", run: rollChecks },
    { name: "unit: weapons booster flight", run: boosterFlightChecks },
    { name: "unit: weapons dumb fire height hold", run: dumbFireChecks },
    { name: "unit: weapons replace and repeats", run: replaceChecks },
    { name: "unit: weapons button routing", run: routingChecks },
    { name: "unit: weapons protocol v6", run: protocolV5Checks },
    { name: "unit: boost item fuel", run: boostChecks },
    { name: "unit: weapons multiLock, swarm fan and round robin", run: multiLockChecks },
    { name: "unit: weapons flares and incoming warning", run: flareChecks },
    { name: "unit: weapons protocol missile family", run: weaponProtocolChecks },
    { name: "unit: gatling ray vs box and spread", run: hitscanChecks },
    { name: "unit: gatling trigger, heat and turret slew", run: gatlingStepChecks },
    { name: "unit: gatling aim, line of sight and mounts", run: gatlingAimChecks },
    { name: "unit: gatling protocol", run: gatlingProtocolChecks },
    { name: "unit: hazards (oil, spikes, mine, caps, grace)", run: hazardChecks },
    { name: "unit: hazards protocol and interpolation", run: hazardProtocolChecks },
    { name: "unit: bot hazard awareness", run: awarenessChecks },
  ];
}
