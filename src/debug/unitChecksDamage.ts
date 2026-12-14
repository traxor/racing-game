// Unit suites: damage attribution (CarHealth.applyHit result + damage events) and the DamageLedger rules. Pure logic.
import { DamageLedger, roundedStats } from "../race/DamageLedger";
import { DMG_KINDS, dmgItemFromCode, dmgKindCode, dmgKindFromCode } from "../net/protocol";
import type { NetEvent } from "../net/protocol";
import { filterDmgEvents } from "../server/dmgEvents";
import { ITEMS } from "../pickups/ItemTypes";
import { ITEM_NAMES } from "../weapons/itemNames";
import { ITEM_IDS } from "../types";
import { CarHealth, roofLanding } from "../vehicle/Damage";
import { splashHpAt } from "../weapons/blast";
import { TUNING } from "../config/tuning";
import type { DamageEvent, HitSpec } from "../vehicle/Damage";
import type { UnitRecorder } from "./unitRecorder";
import type { UnitSuite } from "./unitChecks";

const hit = (hp: number, extra: Partial<HitSpec> = {}): HitSpec => ({
  hp,
  fromAngleDeg: 0,
  kind: "missile",
  partGain: 1,
  ...extra,
});
const ev = (over: Partial<DamageEvent> = {}): DamageEvent => ({
  source: 1,
  item: "missile",
  lost: 10,
  absorbed: 0,
  kind: "missile",
  wrecked: false,
  ...over,
});

function applyHitSuite(r: UnitRecorder): void {
  const h = new CarHealth({ maxHealth: 100, armor: 1, partResist: 1 });
  const a = h.applyHit(hit(30));
  r.eq("plain hit: lost = hp, nothing absorbed", a, { lost: 30, absorbed: 0 });
  r.near("health dropped by lost", h.health, 70);

  const armored = new CarHealth({ maxHealth: 100, armor: 0.5, partResist: 1 });
  r.eq("armour halves lost", armored.applyHit(hit(30)), { lost: 15, absorbed: 0 });

  const partial = new CarHealth({ maxHealth: 100, armor: 1, partResist: 1 });
  partial.absorb = (_a, hp) => hp - 12;
  r.eq("shield partial block", partial.applyHit(hit(30)), { lost: 18, absorbed: 12 });
  const full = new CarHealth({ maxHealth: 100, armor: 1, partResist: 1 });
  full.absorb = () => 0;
  r.eq("shield full block", full.applyHit(hit(30)), { lost: 0, absorbed: 30 });
  r.near("full block leaves health", full.health, 100);
  const below = new CarHealth({ maxHealth: 100, armor: 1, partResist: 1 });
  below.absorb = () => 0;
  r.eq("a hit from below skips shields", below.applyHit(hit(30, { below: true })), { lost: 30, absorbed: 0 });

  const low = new CarHealth({ maxHealth: 100, armor: 1, partResist: 1 });
  low.health = 10;
  r.eq("clamp at 0 HP", low.applyHit(hit(40)), { lost: 10, absorbed: 0 });
  low.checkWreck();
  r.eq("a wrecked car takes nothing", low.applyHit(hit(40)), { lost: 0, absorbed: 0 });
  r.near("wrecked health stays 0", low.health, 0);
  r.near(
    "damage() returns the health removed",
    new CarHealth({ maxHealth: 100, armor: 0.5, partResist: 1 }).damage(20),
    10,
  );
}

function eventsSuite(r: UnitRecorder): void {
  const out: DamageEvent[] = [];
  const h = new CarHealth({ maxHealth: 100, armor: 1, partResist: 1 });
  h.absorb = (_a, hp) => hp - 5;
  h.applyHit(hit(30, { source: 2, item: "darts", kind: "rocket" }));
  h.drainDamageEvents(out);
  r.eq("one event per hit", out.length, 1);
  r.eq(
    "event fields",
    { ...out[0]! },
    { source: 2, lost: 25, absorbed: 5, kind: "rocket", wrecked: false, item: "darts" },
  );
  h.drainDamageEvents(out);
  r.eq("drain empties", out.length, 0);

  h.applyHit(hit(10));
  h.drainDamageEvents(out);
  r.eq("no source = the world", out[0]!.source, -1);

  h.puncture(8, 3);
  h.drainDamageEvents(out);
  r.eq(
    "puncture event",
    { ...out[0]! },
    { source: 3, lost: 8, absorbed: 0, kind: "spikes", wrecked: false, item: "spikes" },
  );

  h.water(1, 1 / 60);
  h.drainDamageEvents(out);
  r.ok(
    "deep water: a water event, no source",
    out.length === 1 && out[0]!.kind === "water" && out[0]!.source === -1 && out[0]!.lost > 0,
  );

  const none = new CarHealth({ maxHealth: 100, armor: 1, partResist: 1 });
  none.applyHit(hit(0));
  none.water(0, 1 / 60);
  none.drainDamageEvents(out);
  r.eq("nothing lost, no event", out.length, 0);

  const e = new CarHealth({ maxHealth: 100, armor: 1, partResist: 1 });
  e.health = 20;
  e.applyHit(hit(10, { source: 1 }));
  e.applyHit(hit(30, { source: 4 }));
  e.applyHit(hit(30, { source: 5 })); // already at 0 HP, not yet checked: loses nothing, is not the killing blow
  e.drainDamageEvents(out);
  r.eq(
    "only the blow that reaches 0 HP is wrecked",
    out.map((x) => [x.source, x.lost, x.wrecked]),
    [
      [1, 10, false],
      [4, 10, true],
    ],
  );

  // entries are pooled: a long Gatling-style burst allocates nothing new once the pool has grown
  const g = new CarHealth({ maxHealth: 1e6, armor: 1, partResist: 1 });
  for (let i = 0; i < 40; i++) g.applyHit(hit(1, { source: 0, item: "gatling", kind: "bullet" }));
  g.drainDamageEvents(out);
  const first = out[0];
  for (let i = 0; i < 40; i++) g.applyHit(hit(1, { source: 0, item: "gatling", kind: "bullet" }));
  g.drainDamageEvents(out);
  r.ok("burst: 40 events, entries reused", out.length === 40 && out[0] === first);

  const reset = new CarHealth();
  reset.applyHit(hit(5));
  reset.reset();
  reset.drainDamageEvents(out);
  r.eq("reset drops pending events", out.length, 0);
}

function ledgerSuite(r: UnitRecorder): void {
  const L = new DamageLedger(3);
  L.record(0, ev({ source: 1, lost: 10, absorbed: 4, item: "missile" }));
  L.record(0, ev({ source: 1, lost: 6, absorbed: 0, item: "gatling", kind: "bullet" }));
  const s1 = L.stats(1);
  const s0 = L.stats(0);
  r.near("attacker dealt", s1.dealt, 16);
  r.near("blocked = absorbed", s1.blocked, 4);
  r.eq("hits", s1.hits, 2);
  r.near("target taken", s0.taken, 16);
  r.near("target dealt nothing", s0.dealt, 0);
  r.eq("byWeapon", s1.byWeapon, { missile: 10, gatling: 6 });
  r.near(
    "byWeapon sums to dealt",
    Object.values(s1.byWeapon).reduce((a, b) => a + b, 0),
    s1.dealt,
  );

  L.record(2, ev({ source: 1, lost: 50, wrecked: true, item: "darts", kind: "rocket" }));
  r.eq("KO on a credited wrecked event", L.stats(1).wrecks, 1);
  r.eq("a hit that is not wrecked is no KO", L.stats(1).hits, 3);
  L.record(0, ev({ source: -1, lost: 7, kind: "crash", item: undefined, wrecked: true }));
  r.eq("world wreck: no KO for anyone", [L.stats(0).wrecks, L.stats(1).wrecks, L.stats(2).wrecks], [0, 1, 0]);

  const self = new DamageLedger(2);
  self.record(0, ev({ source: 0, lost: 20, item: "mine" }));
  r.near("own mine: taken", self.stats(0).taken, 20);
  r.near("own mine: selfDamage", self.stats(0).selfDamage, 20);
  r.near("own mine: never dealt", self.stats(0).dealt, 0);
  r.eq("own mine: no hit credited", self.stats(0).hits, 0);

  const world = new DamageLedger(2);
  world.record(1, ev({ source: -1, lost: 9, kind: "crash", item: undefined }));
  r.eq(
    "world damage is taken only",
    [world.stats(1).taken, world.stats(1).selfDamage, world.stats(0).dealt, world.stats(1).dealt],
    [9, 0, 0, 0],
  );

  const dummies = new DamageLedger(2);
  dummies.record(2, ev({ source: 0, lost: 30 })); // car 2 is a dummy
  dummies.record(5, ev({ source: 0, lost: 30 }));
  r.near("damage to a dummy is ignored", dummies.stats(0).dealt, 0);
  dummies.record(0, ev({ source: 3, lost: 12 })); // a non-racer source is not credited
  r.eq(
    "non-racer source: taken only",
    [dummies.stats(0).taken, dummies.stats(0).dealt, dummies.stats(3).dealt],
    [12, 0, 0],
  );

  const w = new DamageLedger(2);
  w.noteWreck(1);
  w.noteWreck(1);
  w.noteWreck(7);
  r.eq("noteWreck counts every wreck", [w.stats(1).wrecked, w.stats(0).wrecked], [2, 0]);

  const fin = [false, false, false];
  const F = new DamageLedger(3, (i) => fin[i]!);
  F.record(1, ev({ source: 0, lost: 10 }));
  fin[0] = true; // the attacker finished: no more dealt, the target still takes
  F.record(1, ev({ source: 0, lost: 10 }));
  r.near("finished attacker stops dealing", F.stats(0).dealt, 10);
  r.near("target still takes from a finished attacker", F.stats(1).taken, 20);
  fin[1] = true; // the target finished: no more taken, the attacker still deals
  F.record(1, ev({ source: 2, lost: 10 }));
  r.near("finished target stops taking", F.stats(1).taken, 20);
  r.near("attacker still deals to a finished target", F.stats(2).dealt, 10);
  F.noteWreck(1);
  r.eq("no wreck counted after the finish", F.stats(1).wrecked, 0);

  const f = new DamageLedger(2);
  f.record(0, ev({ source: 1, lost: 0.25 }));
  f.record(0, ev({ source: 1, lost: 0.25 }));
  r.near("floats accumulate", f.stats(1).dealt, 0.5);
  r.eq(
    "rounded copy",
    [roundedStats(f.stats(1)).dealt, roundedStats(f.stats(1)).taken, roundedStats(f.stats(0)).taken],
    [1, 0, 1],
  );

  L.reset();
  r.eq(
    "reset clears everything",
    [0, 1, 2].map((i) => JSON.stringify(L.stats(i))).every((j) => j === JSON.stringify(new DamageLedger(1).stats(0))),
    true,
  );
  r.eq("stats of a non-racer are zero", L.stats(9).dealt, 0);
}

type Dmg = Extract<NetEvent, { type: "dmg" }>;
const dmg = (over: Partial<Dmg> = {}): Dmg => ({
  type: "dmg",
  tick: 1,
  car: 1,
  src: 0,
  hp: 10,
  ab: 0,
  k: dmgKindCode("missile"),
  ...over,
});

function netDmgSuite(r: UnitRecorder): void {
  r.eq(
    "kind codes round trip",
    DMG_KINDS.map((k) => dmgKindFromCode(dmgKindCode(k))),
    [...DMG_KINDS],
  );
  r.eq(
    "kind code order is the wire contract",
    [...DMG_KINDS],
    ["missile", "rocket", "crash", "bullet", "spikes", "water", "fall", "world"],
  );
  r.eq(
    "unknown kind codes map to null",
    [dmgKindFromCode(99), dmgKindFromCode(-1), dmgKindFromCode(1.5), dmgKindFromCode("x")],
    [null, null, null, null],
  );

  const other: NetEvent = { type: "flare", tick: 1, car: 0 };
  const evs: NetEvent[] = [
    dmg(),
    dmg({ src: 2, car: 3 }),
    other,
    dmg({ src: -1, car: 0, k: dmgKindCode("crash"), hp: 3 }),
  ];
  const forA = filterDmgEvents(evs, 0);
  r.eq(
    "attacker keeps its hit, the victim's crash and the other events",
    forA.map((e) => (e.type === "dmg" ? `d${e.src}>${e.car}` : e.type)),
    ["d0>1", "flare", "d-1>0"],
  );
  r.eq("victim keeps the hit", filterDmgEvents(evs, 1).filter((e) => e.type === "dmg").length, 1);
  r.eq("a third racer gets none of them", filterDmgEvents(evs, 4).filter((e) => e.type === "dmg").length, 0);
  r.eq(
    "the bystander still gets other events",
    filterDmgEvents(evs, 4).map((e) => e.type),
    ["flare"],
  );
  const noDmg: NetEvent[] = [other];
  r.eq("no dmg event: the same array", filterDmgEvents(noDmg, 0) === noDmg, true);

  const bullet = dmgKindCode("bullet");
  const burst = [
    dmg({ k: bullet, hp: 1.54 }),
    dmg({ k: bullet, hp: 1.54, ab: 0.5 }),
    dmg({ k: bullet, hp: 1.54, w: 1 }),
    dmg({ k: bullet, hp: 2, src: 5, car: 0 }),
  ];
  const merged = filterDmgEvents(burst, 0).filter((e): e is Dmg => e.type === "dmg");
  r.eq("bullets merge per (src, car, kind)", merged.length, 2);
  r.near("merged hp is summed and rounded to 0.1", merged[0]!.hp, 4.6);
  r.near("merged absorbed is summed", merged[0]!.ab, 0.5);
  r.eq("the wreck flag is ORed", merged[0]!.w, 1);
  r.eq("another source stays apart", merged[1]!.src, 5);
  r.eq("the shared input is not mutated", [burst[0]!.hp, burst[0]!.ab, burst[0]!.w], [1.54, 0, undefined]);

  const missiles = [dmg({ hp: 20 }), dmg({ hp: 20 })];
  r.eq("missiles do not merge", filterDmgEvents(missiles, 0).length, 2);
  const water = dmgKindCode("water");
  const wet = filterDmgEvents(
    Array.from({ length: 10 }, () => dmg({ src: -1, car: 0, k: water, hp: 0.04 })),
    0,
  ).filter((e): e is Dmg => e.type === "dmg");
  r.eq("water ticks merge before rounding (0.4 hp survives)", [wet.length, wet[0]?.hp], [1, 0.4]);
  // v26: the optional item index `i` (additive, no protocol bump)
  const sky = ITEM_IDS.indexOf("skyhammer");
  r.eq("item index round trips through JSON", dmgItemFromCode((JSON.parse(JSON.stringify(dmg({ i: sky }))) as Dmg).i), "skyhammer");
  r.eq("every item id round trips", ITEM_IDS.every((id, n) => dmgItemFromCode(n) === id), true);
  r.eq("an old event without i has no item", dmgItemFromCode(dmg().i), null);
  r.eq("out of range, fractional or foreign codes are ignored", [dmgItemFromCode(ITEM_IDS.length), dmgItemFromCode(-1), dmgItemFromCode(1.5), dmgItemFromCode("1")], [null, null, null, null]);
  r.eq("the item survives the per-slot filter", (filterDmgEvents([dmg({ i: sky })], 0)[0] as Dmg).i, sky);
  r.eq("merged bullets keep their item and do not merge across items", (() => {
    const b = dmgKindCode("bullet");
    const m = filterDmgEvents([dmg({ k: b, hp: 1, i: 5 }), dmg({ k: b, hp: 1, i: 5 }), dmg({ k: b, hp: 1, i: 6 })], 0) as Dmg[];
    return m.map((e) => [e.i, e.hp]);
  })(), [[5, 2], [6, 1]]);
  r.eq("an entry that rounds to nothing is dropped", filterDmgEvents([dmg({ hp: 0.02 })], 0).length, 0);
  r.eq("... unless it wrecked", filterDmgEvents([dmg({ hp: 0.02, w: 1 })], 0).length, 1);
}

function itemNamesSuite(r: UnitRecorder): void {
  r.eq(
    "ITEM_NAMES matches the item definitions",
    ITEM_IDS.every((id) => ITEM_NAMES[id] === ITEMS[id].name),
    true,
  );
}

function splashSuite(r: UnitRecorder): void {
  r.near("splash at the centre = hp x share", splashHpAt(45, 0.4, 0, 10), 18);
  r.near("splash halfway = half of that", splashHpAt(45, 0.4, 5, 10), 9);
  r.eq("no splash at the radius", splashHpAt(45, 0.4, 10, 10), 0);
  r.eq("no splash beyond it", splashHpAt(45, 0.4, 14, 10), 0);
  r.eq("no splash share, no splash", splashHpAt(45, 0, 2, 10), 0);
  r.eq("a zero radius is safe", splashHpAt(45, 0.4, 0, 0), 0);
}

function knockCreditSuite(r: UnitRecorder): void {
  const K = TUNING.damage.knock;
  const mk = (): CarHealth => new CarHealth({ maxHealth: 200, armor: 1, partResist: 1 });
  const out: DamageEvent[] = [];
  // a crash inside a knock is credited to the hitter, at crashFactor
  const h = mk();
  h.startKnock(3, "missile");
  h.impact(15);
  h.drainDamageEvents(out);
  r.eq("a knock crash is one event", out.length, 1);
  r.eq("credited to the hitter", out[0]?.source, 3);
  r.eq("under the weapon", out[0]?.item, "missile");
  r.eq("kind crash", out[0]?.kind, "crash");
  const plain = mk();
  plain.impact(15);
  plain.drainDamageEvents(out);
  r.eq("without a knock: the world", out[0]?.source, -1);
  r.eq("without a knock: no item", out[0]?.item, undefined);
  r.ok("the knock scales the crash by crashFactor (crash limits aside)", h.health > plain.health);
  // the credit survives a state round trip, ends with the knock and is cleared by reset()
  const copy = mk();
  copy.setState(h.getState());
  copy.skipImpact = 0;
  copy.impact(15);
  copy.drainDamageEvents(out);
  r.eq("state round trip keeps the credit", [out[0]?.source, out[0]?.item], [3, "missile"]);
  h.knockTick(true, K.maxSeconds + 1);
  h.impact(15);
  h.drainDamageEvents(out);
  r.eq("after the knock: the world again", out.at(-1)?.source, -1);
  h.startKnock(2, "mine");
  h.reset();
  r.eq("reset clears the credit", [h.knockSource, h.knockItem, h.knockLeft], [-1, undefined, 0]);

  // roof landing: pure
  r.eq("airborne: no hit, air noted", roofLanding(false, false, 0, true, false, 0.3), { air: true, hit: false });
  r.eq("lands on the roof after air", roofLanding(true, false, 0.1, false, true, 0.3), { air: true, hit: true });
  r.eq("lands on the wheels: nothing", roofLanding(true, false, 0.95, false, true, 0.3).hit, false);
  r.eq("never in the air: nothing", roofLanding(false, false, 0.1, false, true, 0.3).hit, false);
  r.eq("paid already: nothing", roofLanding(true, true, 0.1, false, true, 0.3).hit, false);
  // roof landing: CarHealth, once per knock
  const g = mk();
  g.startKnock(1, "missile");
  g.roofTick(0.9, true, false); // flying
  g.roofTick(0.0, false, true); // down on the roof
  g.drainDamageEvents(out);
  r.eq("one roof event", out.length, 1);
  r.near("it costs roofHp", out[0]?.lost ?? 0, K.roofHp);
  r.eq("credited to the hitter", [out[0]?.source, out[0]?.item], [1, "missile"]);
  g.roofTick(0.0, false, true);
  g.roofTick(0.0, true, false);
  g.roofTick(0.0, false, true); // bounces: still the same knock
  g.drainDamageEvents(out);
  r.eq("at most once per knock", out.length, 0);
  g.startKnock(1, "missile"); // a second hit during the knock is the same knock
  g.roofTick(0.0, false, true);
  g.drainDamageEvents(out);
  r.eq("a re-hit inside the knock does not repay", out.length, 0);
  g.knockTick(true, K.maxSeconds + 1);
  g.startKnock(1, "missile"); // a new knock: pays again
  g.roofTick(0.9, true, false);
  g.roofTick(0.0, false, true);
  g.drainDamageEvents(out);
  r.eq("a new knock pays again", out.length, 1);
  const none = mk();
  none.roofTick(0.9, true, false);
  none.roofTick(0.0, false, true);
  none.drainDamageEvents(out);
  r.eq("no knock, no roof hp", out.length, 0);
  const rt = mk();
  rt.startKnock(1, "missile");
  rt.roofTick(0.9, true, false);
  const rt2 = mk();
  rt2.setState(rt.getState());
  r.eq("air flag survives the state round trip", rt2.knockAir, true);
}

export function damageSuites(): UnitSuite[] {
  return [
    { name: "unit: applyHit result", run: applyHitSuite },
    { name: "unit: damage events", run: eventsSuite },
    { name: "unit: damage ledger", run: ledgerSuite },
    { name: "unit: splash hp", run: splashSuite },
    { name: "unit: knock credit and roof landing", run: knockCreditSuite },
    { name: "unit: net dmg events", run: netDmgSuite },
    { name: "unit: item names", run: itemNamesSuite },
  ];
}
