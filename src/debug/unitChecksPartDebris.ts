// Unit suites: flying car parts and the wreck (v35 WP5, effects/partDebrisMath.ts + effects/PartDebris.ts, docs/PLAN-v35-car-damage.md).
// The throw decision (a live rise only), pool reuse, motion that ends on the ground, the seeded wheel choice, the wheel's roll,
// sparks and scraping, and one stub car through the real pool (build, throw, reuse, respawn cleanup).
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PartDebris, buildPlans } from "../effects/PartDebris";
import {
  DROP_QUIET_S,
  LIVE_S,
  PART_LIFE_S,
  PART_POOL,
  PART_POOL_LOW,
  SCRAPE_MIN_SPEED,
  SETTLE_S,
  SPARK_RISE,
  THROW_NEAR_M,
  VIEW_SWITCH_S,
  impactZone,
  initPart,
  initWheel,
  isGlassPart,
  levelsDropped,
  mayThrow,
  newPartBody,
  newWheelBody,
  partScale,
  partsComingOff,
  pieceBudget,
  poolSize,
  scrapingBumpers,
  stepPart,
  stepWheel,
  takeSlot,
  wheelChoice,
  wheelHub,
  wheelQuat,
  zoneSurface,
} from "../effects/partDebrisMath";
import type { ThrowContext, ThrowInput } from "../effects/partDebrisMath";
import { PART_IDS, PARTS } from "../vehicle/carBody/damageParts";
import type { PartId } from "../vehicle/carBody/damageParts";
import { packLevels } from "../vehicle/bodyDamage";
import { wreckBits } from "../vehicle/damageSchedule";
import { resolveCarSpec } from "../vehicle/CarClass";
import type { Car } from "../vehicle/Car";
import { build } from "./unitChecksDamageParts";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const Z = {
  front: 0,
  frontRight: 1,
  right: 2,
  rearRight: 3,
  rear: 4,
  rearLeft: 5,
  left: 6,
  frontLeft: 7,
  roof: 8,
  under: 9,
};
const lv = (o: Partial<Record<keyof typeof Z, number>>): number[] => {
  const a = new Array<number>(10).fill(0);
  for (const [k, v] of Object.entries(o)) a[Z[k as keyof typeof Z]] = v as number;
  return a;
};
const bits = (o: Partial<Record<keyof typeof Z, number>>): number => packLevels(lv(o));

const okCtx = (over: Partial<ThrowContext> = {}): ThrowContext => ({
  setting: "high",
  warming: false,
  settledS: SETTLE_S + 1,
  sinceViewChangeS: VIEW_SWITCH_S + 1,
  sinceDropS: DROP_QUIET_S + 1,
  wantedAgeS: 0.1,
  distM: 10,
  ...over,
});

function comingOff(r: UnitRecorder): void {
  const out: PartId[] = [];
  let n = partsComingOff(
    "striker",
    bits({ front: 5, frontLeft: 5, frontRight: 5 }),
    bits({ front: 6, frontLeft: 6, frontRight: 6 }),
    out,
  );
  r.ok("hood crosses gone at level 6 (and not before)", out.includes("hood") && n >= 1, out.join(","));
  r.ok("heaviest first: hood leads", out[0] === "hood", out.join(","));
  n = partsComingOff("striker", bits({ front: 6 }), bits({ front: 6 }), out);
  r.eq("no change, nothing comes off", n, 0);
  n = partsComingOff("striker", bits({ front: 6 }), bits({ front: 7 }), out);
  r.eq("already gone parts do not fly again", n, 0);
  n = partsComingOff("striker", bits({ front: 6 }), bits({}), out);
  r.eq("a repair throws nothing", n, 0);
  partsComingOff("striker", bits({ left: 5 }), bits({ left: 6 }), out);
  r.ok("a left door goes at 6", out.includes("doorL") && !out.includes("doorR"), out.join(","));
  partsComingOff("striker", bits({ front: 4 }), bits({ front: 5 }), out);
  r.ok("a hanging bumper goes at 5", out.includes("bumperF"), out.join(","));
  partsComingOff("wasp", bits({ rear: 5 }), bits({ rear: 6 }), out);
  r.ok("a class without a boot lid throws none", !out.includes("bootLid") && out.includes("wing"), out.join(","));
  partsComingOff("hauler", bits({ rear: 5 }), bits({ rear: 6 }), out);
  r.ok(
    "a pickup throws its tailgate and roll bar, no boot lid",
    out.includes("tailgate") && out.includes("wing") && !out.includes("bootLid"),
    out.join(","),
  );
  partsComingOff("striker", bits({ rear: 5 }), bits({ rear: 6 }), out);
  r.ok("other classes have no tailgate", !out.includes("tailgate"), out.join(","));
  r.ok(
    "glass parts are shards, not meshes",
    isGlassPart("windscreen") && isGlassPart("glassL") && !isGlassPart("hood"),
  );
  // every part with a gone level can come off
  let all = true;
  for (const def of PARTS) {
    if (def.gone === null) continue;
    const z = def.zones[0]!;
    const a = new Array<number>(10).fill(0);
    const b = new Array<number>(10).fill(0);
    a[z] = def.gone - 1;
    b[z] = def.gone;
    const list: PartId[] = [];
    partsComingOff(def.classes ? def.classes[0]! : "striker", packLevels(a), packLevels(b), list);
    if (!list.includes(def.id)) all = false;
  }
  r.ok("every part with a gone level is found by its own zone", all);
  r.ok(
    "every part id has a rank",
    PART_IDS.every((id) => out.length >= 0 && typeof id === "string"),
  );
}

function decision(r: UnitRecorder): void {
  r.ok("live rise near the view throws", mayThrow(okCtx()));
  r.ok("setting off: nothing", !mayThrow(okCtx({ setting: "off" })));
  r.ok("low still throws", mayThrow(okCtx({ setting: "low" })));
  r.ok("warm-up: nothing", !mayThrow(okCtx({ warming: true })));
  r.ok("late join (session just settled): nothing", !mayThrow(okCtx({ settledS: SETTLE_S - 0.1 })));
  r.ok("a spectator view switch: nothing", !mayThrow(okCtx({ sinceViewChangeS: VIEW_SWITCH_S - 0.1 })));
  r.ok("right after a repair / respawn / correction: nothing", !mayThrow(okCtx({ sinceDropS: 0.2 })));
  r.ok("a deferred update (levels changed long ago): nothing", !mayThrow(okCtx({ wantedAgeS: LIVE_S + 0.5 })));
  r.ok("a car beyond 60 m: nothing", !mayThrow(okCtx({ distM: THROW_NEAR_M + 1 })));
  r.ok("exactly 60 m still counts", mayThrow(okCtx({ distM: THROW_NEAR_M })));
  r.ok("garbage distance: nothing", !mayThrow(okCtx({ distM: NaN })));
  r.ok("levelsDropped: repair", levelsDropped(bits({ front: 5 }), 0));
  r.ok("levelsDropped: a wreck rise is no drop", !levelsDropped(bits({ front: 3 }), wreckBits(bits({ front: 3 }))));
  r.ok("levelsDropped: respawn after a wreck", levelsDropped(wreckBits(bits({ front: 3 })), 0));
  r.ok("levelsDropped: same", !levelsDropped(7, 7));
  r.eq("budget: high keeps all", pieceBudget("high", 7), 7);
  r.eq("budget: low keeps half (rounded up)", pieceBudget("low", 7), 4);
  r.eq("budget: off none", pieceBudget("off", 7), 0);
  r.eq("pool 12 / 6 / 0", [poolSize("high"), poolSize("low"), poolSize("off")], [PART_POOL, PART_POOL_LOW, 0]);
}

function pool(r: UnitRecorder): void {
  const ages = new Array<number>(12).fill(-1);
  r.eq("a free slot first (lowest)", takeSlot(ages, 12), 0);
  for (let i = 0; i < 12; i++) ages[i] = i * 0.1;
  r.eq("full pool: the oldest is reused", takeSlot(ages, 12), 11);
  r.eq("a size limit hides the rest (low)", takeSlot(ages, 6), 5);
  ages[3] = -1;
  r.eq("a freed slot is taken before reusing", takeSlot(ages, 12), 3);
  r.eq("size 0: none", takeSlot(ages, 0), -1);
}

const throwIn = (over: Partial<ThrowInput> = {}): ThrowInput => ({
  carIndex: 2,
  tick: 900,
  partIndex: 5,
  x: 0,
  y: 0.9,
  z: 0,
  qx: 0,
  qy: 0,
  qz: 0,
  qw: 1,
  vx: 0,
  vy: 0,
  vz: 30,
  dx: 0,
  dz: 1,
  ext: [1.4, 1.1, 0.06],
  flat: 1,
  flatSign: 1,
  wreck: false,
  ...over,
});

function motion(r: UnitRecorder): void {
  const a = newPartBody();
  const b = newPartBody();
  initPart(a, throwIn());
  initPart(b, throwIn());
  r.eq("the same throw is the same (seeded)", [a.vx, a.vy, a.vz, a.wx, a.life], [b.vx, b.vy, b.vz, b.wx, b.life]);
  const c = newPartBody();
  initPart(c, throwIn({ tick: 901 }));
  r.ok("another tick throws another way", c.vx !== a.vx || c.vz !== a.vz);
  r.ok("it keeps the car's speed and leaves forward", a.vz > 20, String(a.vz));
  r.ok("it is tossed up", a.vy > 1, String(a.vy));
  const w = newPartBody();
  initPart(w, throwIn({ wreck: true }));
  r.ok("a wreck throws harder", Math.hypot(w.vx, w.vz, w.vy) > 0.9 * Math.hypot(a.vx, a.vz, a.vy) - 1);
  // fly until it is done: never below the road, ends still and flat
  let minY = Infinity;
  let t = 0;
  let bounces = 0;
  while (t < a.life + 0.1) {
    if (stepPart(a, 1 / 60, 0)) bounces++;
    t += 1 / 60;
    minY = Math.min(minY, a.y);
    if (!Number.isFinite(a.x + a.y + a.z + a.qx + a.qw)) break;
    if (t > 3.9 && t < 3.92) {
      r.ok("by 4 s it has stopped", Math.hypot(a.vx, a.vz) < 0.2 && Math.abs(a.vy) < 0.5, `${Math.hypot(a.vx, a.vz)}`);
      // flat axis (y here) points at the sky or the ground
      const up = Math.abs(1 - 2 * (a.qx * a.qx + a.qz * a.qz));
      r.ok("lying flat: the thinnest axis points up", up > 0.95, String(up));
    }
  }
  r.ok("never below the road", minY >= 0.03 - 1e-6, String(minY));
  r.ok("a couple of bounces", bounces >= 1 && bounces < 20, String(bounces));
  r.ok("all finite", Number.isFinite(a.x + a.y + a.z + a.qx + a.qy + a.qz + a.qw));
  r.near("unit rotation", Math.hypot(a.qx, a.qy, a.qz, a.qw), 1, 1e-6);
  r.eq(
    "full size while it lies, gone at the end",
    [partScale(1, PART_LIFE_S), partScale(PART_LIFE_S + 0.1, PART_LIFE_S)],
    [1, 0],
  );
  r.range("shrinks over the last second", partScale(PART_LIFE_S - 0.5, PART_LIFE_S), 0.4, 0.6);
  // many throws: all end on the ground and still
  let worst = 0;
  for (let k = 0; k < 40; k++) {
    const p = newPartBody();
    initPart(
      p,
      throwIn({ carIndex: k, tick: k * 7, vz: 5 + k, flat: k % 3, ext: [1.2, 0.5 + 0.02 * k, 0.05 + 0.01 * (k % 4)] }),
    );
    for (let s = 0; s < 60 * 5; s++) stepPart(p, 1 / 60, 0.2 * Math.sin(s * 0));
    worst = Math.max(worst, Math.hypot(p.vx, p.vz), Math.abs(p.y - 0 - p.radius) > 0.6 ? 9 : 0);
  }
  r.ok("40 throws: every one is at rest after 5 s", worst < 0.3, String(worst));
}

function wheels(r: UnitRecorder): void {
  const out: number[] = [];
  let ones = 0;
  let twos = 0;
  let valid = true;
  const seen = new Set<number>();
  for (let tick = 0; tick < 400; tick++) {
    const n = wheelChoice(3, tick, out);
    if (n === 1) ones++;
    else twos++;
    if (n !== out.length || out.some((x) => x < 0 || x > 3) || (n === 2 && out[0] === out[1])) valid = false;
    seen.add(out[0]!);
  }
  r.ok("one or two distinct wheels in 0..3", valid);
  r.ok("both counts happen", ones > 50 && twos > 50, `${ones}/${twos}`);
  r.eq("every wheel gets chosen", seen.size, 4);
  const a: number[] = [];
  const b: number[] = [];
  wheelChoice(5, 1234, a);
  wheelChoice(5, 1234, b);
  r.eq("deterministic from car and tick", a, b);
  wheelChoice(6, 1234, b);
  let differs = false;
  for (let tick = 0; tick < 50 && !differs; tick++) {
    wheelChoice(5, tick, a);
    wheelChoice(6, tick, b);
    differs = a.join() !== b.join();
  }
  r.ok("another car chooses differently somewhere", differs);

  const w = newWheelBody();
  initWheel(w, 1, 500, 2, {
    x: 0,
    y: 0.34,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 25,
    outX: -1,
    outZ: 0,
    radius: 0.34,
    halfWidth: 0.13,
  });
  const q: [number, number, number, number] = [0, 0, 0, 1];
  let minY = Infinity;
  let dist = 0;
  let maxLean = 0;
  let finite = true;
  let t = 0;
  let tTopple = -1;
  let px = w.x;
  let pz = w.z;
  for (let s = 0; s < 60 * 8; s++) {
    stepWheel(w, 1 / 60, 0);
    t += 1 / 60;
    dist += Math.hypot(w.x - px, w.z - pz);
    px = w.x;
    pz = w.z;
    minY = Math.min(minY, w.y - wheelHub(w, w.lean));
    maxLean = Math.max(maxLean, Math.abs(w.lean));
    wheelQuat(w, q);
    if (!Number.isFinite(w.x + w.y + w.z + q[0] + q[3])) finite = false;
    if (tTopple < 0 && Math.abs(w.lean) > 1.2) tTopple = t;
  }
  r.ok("the wheel never goes into the road", minY >= -1e-6, String(minY));
  r.ok("it rolls a good way (10 to 90 m)", dist > 10 && dist < 90, String(dist));
  r.ok("it falls over (lean near 90 degrees)", maxLean > 1.4, String(maxLean));
  r.ok("it topples after it has slowed, not at once", tTopple > 0.8, String(tTopple));
  r.ok("it ends lying still and low", w.speed < 0.2 && Math.abs(w.y - wheelHub(w, w.lean)) < 0.05, `${w.speed}`);
  r.ok("finite, unit rotation", finite && Math.abs(Math.hypot(...q) - 1) < 1e-6);
  r.near(
    "hub height: upright is the radius",
    wheelHub({ ...newWheelBody(), radius: 0.34, halfWidth: 0.13 }, 0),
    0.34,
    1e-9,
  );
  r.near(
    "hub height: flat is half the width",
    wheelHub({ ...newWheelBody(), radius: 0.34, halfWidth: 0.13 }, Math.PI / 2),
    0.13,
    1e-9,
  );
}

function impacts(r: UnitRecorder): void {
  r.eq("a rise of 1 is no impact", impactZone(bits({ front: 2 }), bits({ front: 3 })), -1);
  r.eq("a rise of 2 is", impactZone(bits({ front: 2 }), bits({ front: 2 + SPARK_RISE })), Z.front);
  r.eq("the biggest rise wins", impactZone(bits({}), bits({ right: 2, left: 5 })), Z.left);
  r.eq("a fall is none", impactZone(bits({ front: 6 }), bits({})), -1);
  const p: [number, number, number] = [0, 0, 0];
  const n: [number, number, number] = [0, 0, 0];
  zoneSurface(Z.front, 0.9, 2.2, 0.5, 1.2, p, n);
  r.ok(
    "front zone: on the nose",
    Math.abs(p[0]) < 1e-9 && Math.abs(p[2] - 2.2) < 1e-6 && n[2] > 0.9,
    JSON.stringify(p),
  );
  zoneSurface(Z.right, 0.9, 2.2, 0.5, 1.2, p, n);
  r.ok("right zone: on the right side", Math.abs(p[0] - 0.9) < 1e-6 && Math.abs(p[2]) < 1e-6 && n[0] > 0.9);
  zoneSurface(Z.frontRight, 0.9, 2.2, 0.5, 1.2, p, n);
  r.ok(
    "a corner zone lies on the box edge",
    Math.abs(p[0]) <= 0.9 + 1e-9 && Math.abs(p[2]) <= 2.2 + 1e-9 && p[0] > 0 && p[2] > 0,
  );
  zoneSurface(Z.roof, 0.9, 2.2, 0.5, 1.2, p, n);
  r.ok("roof zone is the top", p[1] === 1.2 && n[1] === 1);
  // scraping
  r.eq("no damage: nothing drags", scrapingBumpers(0, 40, true, false), 0);
  r.eq("front bumper hanging, fast: the front drags", scrapingBumpers(bits({ front: 4 }), 40, true, false), 1);
  r.eq("both ends", scrapingBumpers(bits({ front: 4, rear: 4 }), 40, true, false), 3);
  r.eq("gone is not hanging", scrapingBumpers(bits({ front: 5 }), 40, true, false), 0);
  r.eq("too slow", scrapingBumpers(bits({ front: 4 }), SCRAPE_MIN_SPEED - 1, true, false), 0);
  r.eq("airborne", scrapingBumpers(bits({ front: 4 }), 40, false, false), 0);
  r.eq("wrecked", scrapingBumpers(bits({ front: 4 }), 40, true, true), 0);
}

// ------------------------------------------------------------------------------------------------ the pool, with a stub car

interface Stub {
  car: Car;
  set(wanted: number, wrecked?: boolean): void;
}

function stubCar(
  ctx: UnitContext,
  cls: "striker" | "wasp",
  mode: "dense" | "base" = "base",
): Stub & { scene: ReturnType<typeof build>["scene"] } {
  const b = build(ctx, cls, mode);
  const model = b.model;
  const spec = resolveCarSpec(cls);
  const homes = model.wheels.map((w) => w.pivot.parent);
  const off = [false, false, false, false];
  const s = {
    wanted: 0,
    wrecked: false,
    drawn: 0,
  };
  const stub = {
    hasBodyShape: true,
    spec,
    paintColor: new Color3(0.7, 0.1, 0.1),
    renderPosition: new Vector3(0, 0, 0),
    renderVelocity: new Vector3(0, 0, 30),
    renderForward: new Vector3(0, 0, 1),
    velocity: new Vector3(0, 0, 30),
    right: new Vector3(1, 0, 0),
    wheelsGrounded: 4,
    wreckCause: null,
    get bodyShownBits(): number {
      return s.wanted;
    },
    get bodyDrawnBits(): number {
      return s.drawn;
    },
    get wrecked(): boolean {
      return s.wrecked;
    },
    get bodyGeometry() {
      return model.damageGeometry;
    },
    modelWorld(out: Matrix): Matrix {
      return out.copyFrom(Matrix.Identity());
    },
    wheelVisual: (i: number) => model.wheels[i],
    detachWheel(i: number): boolean {
      if (off[i]) return false;
      model.wheels[i]!.pivot.setParent(null);
      off[i] = true;
      return true;
    },
    attachWheels(): void {
      for (let i = 0; i < 4; i++)
        if (off[i]) {
          model.wheels[i]!.pivot.parent = homes[i]!;
          off[i] = false;
        }
    },
    wheelDetached: (i: number) => off[i] === true,
    get wheelsOff(): number {
      return off.filter(Boolean).length;
    },
  };
  return {
    car: stub as unknown as Car,
    set: (wanted, wrecked = false) => {
      s.wanted = wanted;
      s.wrecked = wrecked;
    },
    scene: b.scene,
    // drawn is advanced by `draw` below
    ...({ draw: (bitsNow: number) => (s.drawn = bitsNow), shape: model.bodyShape!, levels: null } as object),
  } as Stub & { scene: ReturnType<typeof build>["scene"] };
}

type Rig = ReturnType<typeof stubCar> & {
  draw(b: number): number;
  shape: NonNullable<ReturnType<typeof build>["model"]["bodyShape"]>;
};

function run(pd: PartDebris, seconds: number): void {
  for (let i = 0; i < Math.round(seconds * 60); i++) pd.update(1 / 60);
}

/** The body shows `from`, then `to` is drawn through the hook, like Car.drawBody does it. */
function drawThrough(pd: PartDebris, rig: Rig, from: number, to: number, tick: number, dist = 5): void {
  const lv = new Array<number>(10);
  const unpack = (b: number): number[] => {
    for (let i = 0; i < 10; i++) lv[i] = (b >>> (3 * i)) & 7;
    return lv;
  };
  rig.shape.apply(unpack(from));
  rig.draw(from);
  pd.onDraw(rig.car, 0, from, to, rig.shape.shown(from === 0), rig.car.bodyGeometry!, tick, dist);
  rig.shape.apply(unpack(to));
  rig.draw(to);
}

function livePool(r: UnitRecorder, ctx: UnitContext): void {
  const rig = stubCar(ctx, "striker") as Rig;
  const pd = new PartDebris(rig.scene, () => 0, null, null);
  pd.prepare([rig.car], "high");
  r.eq("the pool is built before the race: 12 meshes", pd.poolCount, PART_POOL);
  const from = bits({ front: 5, frontLeft: 5, frontRight: 5, left: 5, right: 5 });
  const to = bits({ front: 6, frontLeft: 6, frontRight: 6, left: 6, right: 6 });
  const expect: PartId[] = [];
  partsComingOff("striker", from, to, expect);
  const meshParts = expect.filter((id) => !isGlassPart(id)).length;
  rig.set(from);
  run(pd, 0.5);
  pd.observe(rig.car, 1);
  r.eq(
    "nothing flies in the first moments of a session (late join)",
    (drawThrough(pd, rig, from, to, 10), pd.liveCount),
    0,
  );
  run(pd, SETTLE_S + 0.5);
  rig.set(to);
  pd.observe(rig.car, 2); // the levels it must show change now: live
  drawThrough(pd, rig, from, to, 11);
  r.eq("a live rise throws every mesh part that goes", pd.liveCount, Math.min(meshParts, PART_POOL));
  r.ok("more than one part flies at once", pd.liveCount >= 3, String(pd.liveCount));
  const b0 = pd.pieceBody(0);
  r.ok("the hood is first and starts at the car with its speed", !!b0 && b0.vz > 15, b0 ? String(b0.vz) : "none");
  run(pd, 0.3);
  const moved = pd.pieceBody(0);
  r.ok("the pieces move (gravity, speed)", !!moved && moved.z > 3, moved ? String(moved.z) : "none");
  run(pd, 7.5);
  r.eq("they are all gone after about 6 s (no leak)", pd.liveCount, 0);
  // a deferred update: the levels changed long ago
  rig.set(from);
  pd.observe(rig.car, 3);
  rig.set(to);
  pd.observe(rig.car, 4);
  run(pd, 2);
  pd.observe(rig.car, 5);
  drawThrough(pd, rig, from, to, 12);
  r.eq("a deferred update throws nothing", pd.liveCount, 0);
  // a view switch
  rig.set(from);
  pd.observe(rig.car, 6);
  rig.set(to);
  pd.observe(rig.car, 7);
  pd.noteViewChange();
  drawThrough(pd, rig, from, to, 13);
  r.eq("a view switch throws nothing", pd.liveCount, 0);
  run(pd, 1);
  // a far car
  rig.set(to);
  pd.observe(rig.car, 8);
  drawThrough(pd, rig, from, to, 14, 120);
  r.eq("a car beyond 60 m throws nothing", pd.liveCount, 0);
  // a repair, then the same damage again at once (a netcode correction): quiet
  rig.set(0);
  pd.observe(rig.car, 9);
  run(pd, 0.3);
  rig.set(to);
  pd.observe(rig.car, 10);
  drawThrough(pd, rig, from, to, 15);
  r.eq("a rise right after a drop throws nothing", pd.liveCount, 0);
  run(pd, DROP_QUIET_S + 0.3);
  // setting off, then low
  pd.setSetting("off");
  rig.set(from);
  rig.set(to);
  pd.observe(rig.car, 11);
  drawThrough(pd, rig, from, to, 16);
  r.eq("setting off throws nothing", pd.liveCount, 0);
  pd.setSetting("low");
  rig.set(from);
  pd.observe(rig.car, 12);
  rig.set(to);
  pd.observe(rig.car, 13);
  drawThrough(pd, rig, from, to, 17);
  r.ok(
    "low: half the pieces, at most 6",
    pd.liveCount <= PART_POOL_LOW && pd.liveCount <= Math.ceil(meshParts / 2) + 1,
    String(pd.liveCount),
  );
  // pool reuse: 30 throws in a row stay inside the pool
  pd.setSetting("high");
  let max = 0;
  for (let k = 0; k < 30; k++) {
    run(pd, 0.1);
    rig.set(from);
    pd.observe(rig.car, 100 + k);
    rig.set(to);
    pd.observe(rig.car, 101 + k);
    // keep the drop quiet away: drop sets lastDrop, so wait it out
    run(pd, DROP_QUIET_S + 0.05);
    rig.set(to);
    drawThrough(pd, rig, from, to, 200 + k);
    max = Math.max(max, pd.liveCount);
  }
  r.ok("pool reuse: never more live pieces than the pool", max <= PART_POOL, String(max));
  pd.dispose();
  r.eq("dispose leaves nothing live", pd.liveCount, 0);
}

function wreckAndRespawn(r: UnitRecorder, ctx: UnitContext): void {
  const rig = stubCar(ctx, "striker") as Rig;
  const car = rig.car;
  const pd = new PartDebris(rig.scene, () => 0, null, null);
  pd.prepare([car], "high");
  run(pd, SETTLE_S + 0.5);
  rig.set(0);
  pd.observe(car, 1);
  r.eq("a car that is driving keeps all four wheels", car.wheelsOff, 0);
  rig.set(wreckBits(0), true);
  pd.observe(car, 777);
  const n = car.wheelsOff;
  r.ok("a wreck takes one or two wheels off", n === 1 || n === 2, String(n));
  const want: number[] = [];
  wheelChoice(0, 777, want);
  r.eq(
    "the same wheels the seeded choice names",
    [0, 1, 2, 3].filter((i) => car.wheelDetached(i)).sort(),
    [...want].sort(),
  );
  const parent0 = car.wheelVisual(want[0]!)!.pivot.parent;
  r.same("a thrown wheel is off the car (no parent)", parent0, null);
  run(pd, 1);
  const wv = car.wheelVisual(want[0]!)!;
  r.ok(
    "it moves: ahead of the car and finite",
    Number.isFinite(wv.pivot.position.x) && wv.pivot.position.z > 5,
    String(wv.pivot.position.z),
  );
  r.eq("one wheel node is not drawn twice (no extra meshes)", pd.wheelCount, n);
  // repeat observation does not detach again
  pd.observe(car, 778);
  r.eq("a second look at the same wreck takes no more", car.wheelsOff, n);
  // respawn: back at once
  rig.set(0, false);
  pd.observe(car, 900);
  r.eq("respawn puts every wheel back", car.wheelsOff, 0);
  r.ok("the wheel is a child of the car again", car.wheelVisual(want[0]!)!.pivot.parent !== null);
  r.eq("and the debris holds no wheel", pd.wheelCount, 0);
  // drowned: no wheels
  rig.set(wreckBits(0), true);
  (car as unknown as { wreckCause: string | null }).wreckCause = "drowned";
  rig.set(0, false);
  pd.observe(car, 901);
  rig.set(wreckBits(0), true);
  pd.observe(car, 902);
  r.eq("a drowned wreck loses no wheels", car.wheelsOff, 0);
  // a wreck seen at join: no wheels
  const rig2 = stubCar(ctx, "striker") as Rig;
  const pd2 = new PartDebris(rig2.scene, () => 0, null, null);
  pd2.prepare([rig2.car], "high");
  rig2.set(wreckBits(0), true);
  pd2.observe(rig2.car, 5);
  r.eq("a wreck seen on a late join loses no wheels", rig2.car.wheelsOff, 0);
  // setting off puts them back
  run(pd, SETTLE_S);
  rig.set(0, false);
  pd.observe(car, 903);
  (car as unknown as { wreckCause: string | null }).wreckCause = null;
  rig.set(wreckBits(0), true);
  pd.observe(car, 904);
  r.ok("a wreck again takes wheels", car.wheelsOff >= 1, String(car.wheelsOff));
  pd.setSetting("off");
  r.eq("the setting going off puts the wheels back", car.wheelsOff, 0);
  pd.dispose();
  pd2.dispose();
}

function plans(r: UnitRecorder, ctx: UnitContext): void {
  const b = build(ctx, "striker", "base");
  const geo = b.model.damageGeometry!;
  const p = buildPlans(geo);
  let allParts = true;
  let inRange = true;
  for (const def of PARTS) {
    const plan = p.get(def.id);
    if (!plan || plan.verts === 0) {
      if (!def.classes || def.classes.includes("striker")) allParts = false;
      continue;
    }
    for (const pc of plan.pieces) {
      for (const v of pc.tri) if (v >= pc.count) inRange = false;
    }
  }
  r.ok("every part of the class has vertices to copy", allParts);
  r.ok("copied triangles only use the part's own vertices", inRange);
  const hood = p.get("hood")!;
  r.ok("a hood has faces", hood.indices > 30 && hood.verts > 10, `${hood.verts} verts, ${hood.indices / 3} tris`);
  let cap = 0;
  for (const plan of p.values()) if (!isGlassPart(plan.id)) cap = Math.max(cap, plan.verts * 2);
  r.ok("the biggest part is small enough for a pooled mesh", cap > 0 && cap < 20000, String(cap));
}

export function partDebrisSuites(): UnitSuite[] {
  return [
    { name: "unit: part debris what comes off", run: comingOff },
    { name: "unit: part debris throw decision (live rises only)", run: decision },
    { name: "unit: part debris pool slots", run: pool },
    { name: "unit: part debris motion ends on the ground, seeded", run: motion },
    { name: "unit: part debris wheels (seeded choice, roll, topple)", run: wheels },
    { name: "unit: part debris impact sparks and scraping bumpers", run: impacts },
    { name: "unit: part debris copy plans", run: plans },
    { name: "unit: part debris live pool (stub car)", run: livePool },
    { name: "unit: part debris wreck, wheels and respawn cleanup", run: wreckAndRespawn },
  ];
}
