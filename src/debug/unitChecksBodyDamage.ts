// Unit suites for v35 body damage (docs/PLAN-v35-car-damage.md WP1): the pure zone maths (vehicle/bodyDamage.ts), the feed in
// CarHealth (routing, what dents nothing, repair, reset, state round trip). The wire side is netsim `bodyDamageNet`.
import { TUNING } from "../config/tuning";
import {
  BODY_BITS_MAX,
  BODY_ZONES,
  BODY_ZONE_COUNT,
  ZONE_FRONT,
  ZONE_FRONT_LEFT,
  ZONE_FRONT_RIGHT,
  ZONE_LEFT,
  ZONE_REAR,
  ZONE_RIGHT,
  ZONE_ROOF,
  ZONE_UNDERBODY,
  bodyLevel,
  packLevels,
  unpackLevels,
  validBodyBits,
  wreckLevels,
  zoneWeights,
} from "../vehicle/bodyDamage";
import { stateMismatch } from "../net/Prediction";
import type { CarState } from "../vehicle/CarState";
import { CarHealth } from "../vehicle/Damage";
import type { HitSpec } from "../vehicle/Damage";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const fresh = (): CarHealth => new CarHealth({ maxHealth: 100, armor: 1, partResist: 1 });
const hit = (over: Partial<HitSpec> = {}): HitSpec => ({
  hp: 45,
  fromAngleDeg: 0,
  kind: "missile",
  partGain: TUNING.damage.parts.missileGain,
  ...over,
});
const levels = (h: CarHealth): number[] => h.body.map(bodyLevel);
const zero = (h: CarHealth): boolean => h.body.every((v) => v === 0);

function weights(r: UnitRecorder): void {
  r.eq(
    "ten zones in the fixed order",
    [...BODY_ZONES],
    ["front", "frontRight", "right", "rearRight", "rear", "rearLeft", "left", "frontLeft", "roof", "underbody"],
  );
  const B = TUNING.damage.body;
  const w: number[] = new Array<number>(BODY_ZONE_COUNT).fill(0);
  let worstSum = 0;
  let worstStep = 0;
  let worstMirror = 0;
  let roofUnder = 0;
  let prev: number[] | null = null;
  const mirror: number[] = new Array<number>(BODY_ZONE_COUNT).fill(0);
  for (let a = -400; a <= 760; a += 0.25) {
    zoneWeights(a, w);
    let sum = 0;
    for (let k = 0; k < BODY_ZONE_COUNT; k++) sum += w[k]!;
    worstSum = Math.max(worstSum, Math.abs(sum - 1));
    roofUnder = Math.max(roofUnder, w[ZONE_ROOF]!, w[ZONE_UNDERBODY]!);
    if (prev) for (let k = 0; k < BODY_ZONE_COUNT; k++) worstStep = Math.max(worstStep, Math.abs(w[k]! - prev[k]!));
    prev = w.slice();
    // left / right symmetry: the mirror angle swaps each right zone with its left one
    zoneWeights(-a, mirror);
    for (let k = 1; k < 8; k++) worstMirror = Math.max(worstMirror, Math.abs(w[k]! - mirror[(8 - k) % 8]!));
    worstMirror = Math.max(worstMirror, Math.abs(w[0]! - mirror[0]!));
  }
  r.ok("weights sum to 1 at every angle", worstSum < 1e-9, String(worstSum));
  r.ok(
    "weights are continuous in the angle (0.25 degree steps move a weight by < 0.02)",
    worstStep < 0.02,
    String(worstStep),
  );
  r.ok("weights are left / right symmetric", worstMirror < 1e-9, String(worstMirror));
  r.eq("the roof and underbody never take a directional share", roofUnder, 0);
  zoneWeights(0, w);
  r.near("a hit at the nose: front takes the centre weight", w[ZONE_FRONT]!, B.centreWeight);
  r.near("a hit at the nose: front-right takes the neighbour weight", w[ZONE_FRONT_RIGHT]!, B.neighbourWeight);
  r.near("a hit at the nose: front-left takes the neighbour weight", w[ZONE_FRONT_LEFT]!, B.neighbourWeight);
  zoneWeights(90, w);
  r.near("a hit from the right: right takes the centre weight", w[ZONE_RIGHT]!, B.centreWeight);
  zoneWeights(-90, w);
  r.near("-90 is the left side", w[ZONE_LEFT]!, B.centreWeight);
  zoneWeights(180, w);
  r.near("180 is the rear", w[ZONE_REAR]!, B.centreWeight);
  zoneWeights(360 + 45, w);
  r.near("angles wrap: 405 is front-right", w[ZONE_FRONT_RIGHT]!, B.centreWeight);
  zoneWeights(22.5, w);
  r.near("halfway between two centres the two share the row", w[ZONE_FRONT]!, (B.centreWeight + B.neighbourWeight) / 2);
  zoneWeights(Number.NaN, w);
  r.ok("a NaN angle still gives a valid row", Math.abs(w.reduce((s, v) => s + v, 0) - 1) < 1e-9);
}

function levelsAndPacking(r: UnitRecorder): void {
  r.eq("level of 0", bodyLevel(0), 0);
  r.eq("level just under 5", bodyLevel(4.99), 0);
  r.eq("level at 5", bodyLevel(5), 1);
  r.eq("level at 43.9", bodyLevel(43.9), 4);
  r.eq("level at 44: bumpers and glass go", bodyLevel(44), 5);
  r.eq("levels at 58 and 85", [bodyLevel(58), bodyLevel(84.9), bodyLevel(85)], [6, 6, 7]);
  r.eq("level at 100", bodyLevel(100), 7);
  r.eq("level of 1000 stays 7", bodyLevel(1000), 7);
  r.eq("level of NaN / negative is 0", [bodyLevel(Number.NaN), bodyLevel(-5)], [0, 0]);

  const lv = [1, 2, 3, 4, 5, 6, 7, 0, 7, 7];
  const bits = packLevels(lv);
  r.eq("pack puts zone i at bits 3 * i", bits & 7, 1);
  r.eq("pack: zone 9 at bits 27..29", Math.floor(bits / 2 ** 27) & 7, 7);
  r.ok(
    "pack stays a non-negative 30 bit integer",
    Number.isInteger(bits) && bits >= 0 && bits <= BODY_BITS_MAX,
    String(bits),
  );
  r.eq("pack round trip", unpackLevels(bits, new Array<number>(10).fill(9)), lv);
  r.eq("all sevens is the largest packed number", packLevels(new Array<number>(10).fill(7)), BODY_BITS_MAX);
  r.eq("all zero packs to 0", packLevels(new Array<number>(10).fill(0)), 0);
  // every single zone at every level round trips
  let all = true;
  for (let z = 0; z < 10; z++)
    for (let l = 0; l <= 7; l++) {
      const one = new Array<number>(10).fill(0);
      one[z] = l;
      const back = unpackLevels(packLevels(one), new Array<number>(10).fill(0));
      if (back.some((v, i) => v !== one[i])) all = false;
    }
  r.ok("every zone at every level round trips", all);
  r.eq("pack clamps and floors its input", packLevels([9, -3, 2.9, Number.NaN, 0, 0, 0, 0, 0, 0]), 7 + 0 + 2 * 64);

  const out = new Array<number>(10).fill(5);
  for (const bad of [Number.NaN, -1, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2 ** 30, 2 ** 53, 1e300]) {
    unpackLevels(bad, out);
    r.eq(`unpack of ${String(bad)} reads as no damage`, out, new Array<number>(10).fill(0));
  }
  unpackLevels(1.9, out);
  r.eq("unpack drops a fraction", out[0], 1);
  r.eq("unpack of the largest valid number", unpackLevels(BODY_BITS_MAX, out), new Array<number>(10).fill(7));
  r.ok(
    "validBodyBits",
    validBodyBits(0) &&
      validBodyBits(BODY_BITS_MAX) &&
      !validBodyBits(-1) &&
      !validBodyBits(1.5) &&
      !validBodyBits(2 ** 30) &&
      !validBodyBits(Number.NaN),
  );
}

function wreck(r: UnitRecorder): void {
  const out = new Array<number>(10).fill(0);
  r.eq(
    "a clean car wrecked: the ends are crushed, the sides dented",
    wreckLevels(new Array<number>(10).fill(0), out),
    [6, 5, 4, 5, 5, 5, 4, 5, 3, 3],
  );
  r.eq(
    "damaged zones gain 2, capped at 7",
    wreckLevels([0, 1, 2, 3, 4, 5, 6, 7, 0, 5], out),
    [6, 5, 4, 5, 6, 7, 7, 7, 3, 7],
  );
  const src = [0, 2, 0, 0, 0, 0, 0, 0, 0, 0];
  wreckLevels(src, out);
  r.eq("wreckLevels does not change its input", src, [0, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
  r.eq(
    "garbage input still gives levels 3..7",
    wreckLevels([Number.NaN, -4, 99, 2.7, 0, 0, 0, 0, 0, 0], out).every((v) => v >= 3 && v <= 7),
    true,
  );
}

function feed(r: UnitRecorder): void {
  const h = fresh();
  r.ok("a new car has no body damage", zero(h));
  r.eq("a new car packs to 0", h.bodyBits(), 0);
  const res = h.applyHit(hit());
  r.eq("a 45 HP frontal hit costs 45", res.lost, 45);
  r.eq(
    "a frontal 45 HP hit on a 100 HP car gives front level 6 (bumper and hood off)",
    bodyLevel(h.body[ZONE_FRONT]!),
    6,
  );
  r.near("front value = lost / max * 100 * 0.6 * gain", h.body[ZONE_FRONT]!, 45 * 0.6 * TUNING.damage.body.gain);
  r.eq(
    "its neighbours get level 3",
    [bodyLevel(h.body[ZONE_FRONT_RIGHT]!), bodyLevel(h.body[ZONE_FRONT_LEFT]!)],
    [3, 3],
  );
  r.eq(
    "nothing else is touched",
    [h.body[ZONE_REAR], h.body[ZONE_ROOF], h.body[ZONE_UNDERBODY], h.body[ZONE_RIGHT]],
    [0, 0, 0, 0],
  );
  r.eq("bodyBits matches packLevels of the levels", h.bodyBits(), packLevels(levels(h)));

  // armour: the health ACTUALLY lost counts
  const a = new CarHealth({ maxHealth: 100, armor: 0.5, partResist: 1 });
  a.applyHit(hit());
  r.near("armour halves the dent (22.5 HP lost)", a.body[ZONE_FRONT]!, 22.5 * 0.6 * TUNING.damage.body.gain);
  const big = new CarHealth({ maxHealth: 200, armor: 1, partResist: 1 });
  big.applyHit(hit());
  r.near(
    "a bigger health pool dents less per HP",
    big.body[ZONE_FRONT]!,
    (45 / 200) * 100 * 0.6 * TUNING.damage.body.gain,
  );

  const side = fresh();
  side.applyHit(hit({ hp: 20, fromAngleDeg: 90, kind: "crash" }));
  r.ok(
    "a hit from the right dents the right zone most",
    side.body[ZONE_RIGHT]! > side.body[ZONE_FRONT_RIGHT]! && side.body[ZONE_RIGHT]! > 0,
  );

  // zones clamp at 100
  const c = fresh();
  c.setBody(ZONE_ROOF, 99);
  c.setBody(ZONE_FRONT, 99.5);
  c.applyHit(hit({ hp: 10 }));
  r.eq("a zone never passes 100", c.body[ZONE_FRONT], 100);

  // routing
  const roof = fresh();
  roof.applyHit(hit({ fromAbove: true, hp: 30 }));
  r.ok(
    "a hit from above (Skyhammer) dents only the roof",
    roof.body[ZONE_ROOF]! > 0 && roof.body.every((v, i) => i === ZONE_ROOF || v === 0),
  );
  const below = fresh();
  below.applyHit(hit({ below: true, kind: "crash", hp: 20 }));
  r.ok(
    "a hit from below dents only the underbody",
    below.body[ZONE_UNDERBODY]! > 0 && below.body.every((v, i) => i === ZONE_UNDERBODY || v === 0),
  );
  const landing = fresh();
  landing.startKnock(2, "missile");
  landing.roofTick(1, true, false); // in the air
  landing.roofTick(0, false, true); // down on its roof
  r.ok("a roof landing costs health", landing.health < 100);
  r.ok(
    "a roof landing dents the roof, not the underbody",
    landing.body[ZONE_ROOF]! > 0 && landing.body[ZONE_UNDERBODY] === 0,
  );
  r.near(
    "the roof landing dent follows the health it cost",
    landing.body[ZONE_ROOF]!,
    ((100 - landing.health) / 100) * 100 * TUNING.damage.body.gain * TUNING.damage.body.centreWeight,
  );
  const crashBelow = fresh();
  crashBelow.impact(30, () => ({ angle: 0, below: true }));
  r.ok("a hard crash from below dents the underbody", crashBelow.body[ZONE_UNDERBODY]! > 0);

  // nothing lost, nothing dented
  const shield = fresh();
  shield.absorb = () => 0;
  const sr = shield.applyHit(hit());
  r.ok("a shield soaked the whole hit", sr.lost === 0 && sr.absorbed === 45);
  r.ok("a hit soaked by a shield dents nothing", zero(shield));
  const half = fresh();
  half.absorb = (_a, hp) => hp / 2;
  half.applyHit(hit());
  r.near("a half soaked hit dents by what got through", half.body[ZONE_FRONT]!, 22.5 * 0.6 * TUNING.damage.body.gain);
  const prot = fresh();
  prot.startProtect(2);
  prot.applyHit(hit());
  prot.applyHit(hit({ fromAbove: true }));
  prot.applyHit(hit({ below: true }));
  r.ok("spawn protection: no dent", zero(prot));
  const wrecked = fresh();
  wrecked.health = 0;
  wrecked.checkWreck();
  wrecked.applyHit(hit());
  r.ok("a wrecked car takes no more dents", zero(wrecked));
  const wrap = fresh();
  wrap.applyHit(hit({ hp: 20, kind: "bullet", partGain: 0, noDent: true }));
  wrap.wrapParts(30, 1);
  r.ok("the chain wrap (noDent) costs health but dents nothing", wrap.health === 80 && zero(wrap));
  const spikes = fresh();
  spikes.puncture(25);
  r.ok("spikes cost health", spikes.health === 75);
  r.ok("spikes dent nothing", zero(spikes));
  const water = fresh();
  water.water(2, 0.5);
  r.ok("deep water costs health", water.health < 100);
  r.ok("deep water dents nothing", zero(water));
  const fell = fresh();
  fell.fall();
  r.ok("falling into a chasm dents nothing", zero(fell));
  const none = fresh();
  none.applyHit(hit({ hp: 0 }));
  none.applyHit(hit({ hp: -5 }));
  r.ok("a hit of nothing dents nothing", zero(none));
}

function repairAndState(r: UnitRecorder): void {
  const h = fresh();
  h.applyHit(hit({ hp: 40 }));
  h.applyHit(hit({ hp: 15, fromAngleDeg: 180 }));
  r.ok("damaged", h.body[ZONE_FRONT]! > 0 && h.body[ZONE_REAR]! > 0);
  const st = h.getState();
  r.ok("the state carries the zones", st.body?.length === BODY_ZONE_COUNT);
  const h2 = fresh();
  h2.setState(JSON.parse(JSON.stringify(st)) as typeof st);
  r.eq("state round trip (through JSON)", h2.body, h.body);
  r.eq("state round trip keeps the packed levels", h2.bodyBits(), h.bodyBits());
  r.ok("the state of a clean car has no body field", fresh().getState().body === undefined);
  const st2 = h.getState();
  st2.body![3] = Number.NaN;
  st2.body![4] = 1e9;
  st2.body![5] = -7;
  const h3 = fresh();
  h3.setState(st2);
  r.eq(
    "a bad stored zone value reads as 0 (NaN / negative) or 100 (huge)",
    [h3.body[3], h3.body[4], h3.body[5]],
    [0, 100, 0],
  );
  const old = fresh();
  old.applyHit(hit());
  const clean = fresh().getState();
  old.setState(clean);
  r.ok("setState of a state without the field clears the zones", zero(old));

  const kit = fresh();
  kit.applyHit(hit({ hp: 30 }));
  r.ok("the repair kit is taken", kit.repairKit());
  r.ok("a repair kit clears the body damage", zero(kit));
  const rs = fresh();
  rs.applyHit(hit({ hp: 30 }));
  rs.reset();
  r.ok("reset clears the body damage", zero(rs));
  const gone = fresh();
  gone.applyHit(hit({ hp: 30 }));
  gone.repairAll();
  r.ok("repairAll clears the body damage", zero(gone));
}

/** The prediction check never reads the body zones: a state with and without them is the same state. */
function predictionSkips(r: UnitRecorder): void {
  const mk = (withBody: boolean): CarState => {
    const h = fresh();
    h.applyHit(hit());
    const hp = h.getState();
    if (!withBody) delete hp.body;
    return {
      pos: [0, 0, 0],
      rot: [0, 0, 0, 1],
      linVel: [0, 0, 0],
      angVel: [0, 0, 0],
      prevVel: [0, 0, 0],
      vehicle: {} as CarState["vehicle"],
      hp,
      loadout: { roof: null, front: null, rear: null } as unknown as CarState["loadout"],
      hitCount: 0,
    };
  };
  const a = mk(true);
  const b = mk(false);
  r.eq("states that differ only in the body zones do not mismatch (client has them)", stateMismatch(a, b), null);
  r.eq("... nor the other way round (server has them)", stateMismatch(b, a), null);
  b.hp.health -= 5;
  r.ok("another hp difference still mismatches", stateMismatch(a, b) !== null);
}

export function bodyDamageSuites(): UnitSuite[] {
  return [
    { name: "unit: body damage weights (sum, continuity, symmetry, sectors)", run: weights },
    { name: "unit: body damage levels and 30 bit packing (incl. garbage)", run: levelsAndPacking },
    { name: "unit: body damage wreck levels", run: wreck },
    { name: "unit: body damage feed (routing, shields, protection, no-dent sources)", run: feed },
    { name: "unit: body damage repair, reset and state round trip", run: repairAndState },
    { name: "unit: body damage is skipped by the prediction check", run: predictionSkips },
  ];
}
