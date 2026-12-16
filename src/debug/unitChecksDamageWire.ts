// Unit suites for v35 WP3 stage B (docs/PLAN-v35-car-damage.md "Rendering"): the pure rules that put body damage on the race
// cars: the setting and its presets (touch, ?off), the schedule (one car per frame, the viewed car first, 60 m, repair, the off
// switch), what a wreck shows, and the mounts that follow the panel under them. The buffer side runs on the NullEngine.
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { DEFAULT_SETTINGS } from "../app/AppState";
import { GRAPHICS_ENUMS, GRAPHICS_PRESETS, applyOffFlags } from "../app/GraphicsConfig";
import { parseSettings, resolveGraphics } from "../app/Settings";
import { CAR_CLASSES, resolveCarSpec } from "../vehicle/CarClass";
import { BODY_ZONE_COUNT, packLevels, unpackLevels, wreckLevels } from "../vehicle/bodyDamage";
import { deformDimsOf, prepareDeform } from "../vehicle/carBody/deform";
import { carProfile, mountPoints, weaponPlacement } from "../vehicle/carBody/profiles";
import { buildFollow, followOffset, followSource } from "../vehicle/damageFollow";
import {
  DAMAGE_NEAR_M,
  damageModeOf,
  newCandidate,
  pickDamageUpdate,
  wantedBits,
  wreckBits,
} from "../vehicle/damageSchedule";
import type { DamageCandidate } from "../vehicle/damageSchedule";
import { build } from "./unitChecksDamageParts";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const cars = (...c: Partial<DamageCandidate>[]): DamageCandidate[] => c.map((p) => ({ ...newCandidate(), ...p }));
const pick = (c: DamageCandidate[]): number => pickDamageUpdate(c, c.length);
const all = (n: number): number[] => new Array<number>(BODY_ZONE_COUNT).fill(n);

function setting(r: UnitRecorder): void {
  const m = (s: "off" | "low" | "high", touch: boolean): string => damageModeOf(s, touch);
  r.eq("mode: off builds no damage geometry", [m("off", false), m("off", true)], ["off", "off"]);
  r.eq("mode: low = the car's own vertices", [m("low", false), m("low", true)], ["base", "base"]);
  r.eq("mode: high = dense on a desktop, always base on touch", [m("high", false), m("high", true)], ["dense", "base"]);
  r.eq(
    "presets: low -> low, medium / high / ultra -> high",
    (["low", "medium", "high", "ultra"] as const).map((p) => GRAPHICS_PRESETS[p].carDamage),
    ["low", "high", "high", "high"],
  );
  r.eq("enum options", [...GRAPHICS_ENUMS.carDamage], ["off", "low", "high"]);
  const off = (...f: string[]): string => resolveGraphics(DEFAULT_SETTINGS, f).carDamage;
  r.eq("?off=carDamage turns it off", off("carDamage"), "off");
  r.eq("?off=damage turns it off", off("damage"), "off");
  r.eq("another ?off flag leaves it", off("bloom"), GRAPHICS_PRESETS[DEFAULT_SETTINGS.graphicsPreset].carDamage);
  r.eq(
    "flag order does not matter",
    applyOffFlags(GRAPHICS_PRESETS.high, ["carDamage", "bloom"]),
    applyOffFlags(GRAPHICS_PRESETS.high, ["bloom", "carDamage"]),
  );
  const stored = (o: unknown): string => JSON.stringify({ ...DEFAULT_SETTINGS, graphicsOverrides: o });
  r.eq("settings: a stored override is kept", parseSettings(stored({ carDamage: "low" })).graphicsOverrides, {
    carDamage: "low",
  });
  r.eq("settings: an unknown value is dropped", parseSettings(stored({ carDamage: "max" })).graphicsOverrides, {});
  r.eq(
    "settings: an override beats the preset",
    resolveGraphics({ ...DEFAULT_SETTINGS, graphicsPreset: "low", graphicsOverrides: { carDamage: "high" } }, [])
      .carDamage,
    "high",
  );
}

function schedule(r: UnitRecorder): void {
  r.eq("nothing differs: no update", pick(cars({ wanted: 5, drawn: 5 }, { wanted: 0, drawn: 0 })), -1);
  r.eq("no cars", pickDamageUpdate([], 0), -1);
  // the viewed car first, at any distance, even with a nearer car waiting
  r.eq(
    "the viewed car goes first, even far away and with a nearer car waiting",
    pick(cars({ wanted: 1, drawn: 0, distSq: 4 }, { wanted: 1, drawn: 0, distSq: 90000, isView: true })),
    1,
  );
  r.eq(
    "the viewed car with nothing to draw lets the nearest go",
    pick(
      cars(
        { wanted: 1, drawn: 0, distSq: 400 },
        { wanted: 1, drawn: 0, distSq: 100 },
        { wanted: 3, drawn: 3, isView: true },
      ),
    ),
    1,
  );
  r.eq(
    "the nearest waiting car goes next",
    pick(cars({ wanted: 1, drawn: 0, distSq: 900 }, { wanted: 2, drawn: 0, distSq: 400 })),
    1,
  );
  const edge = DAMAGE_NEAR_M * DAMAGE_NEAR_M;
  r.eq("60 m is the limit: a car at 60 m is drawn", pick(cars({ wanted: 1, drawn: 0, distSq: edge })), 0);
  r.eq("beyond 60 m it waits", pick(cars({ wanted: 1, drawn: 0, distSq: edge + 1 })), -1);
  r.eq(
    "a repaired car is drawn at any distance, after the near ones",
    [
      pick(cars({ wanted: 0, drawn: 5, distSq: edge * 9 })),
      pick(cars({ wanted: 0, drawn: 5, distSq: edge * 9 }, { wanted: 1, drawn: 0, distSq: 100 })),
    ],
    [0, 1],
  );
  r.eq(
    "a far car waits while a near one is drawn",
    pick(cars({ wanted: 1, drawn: 0, distSq: edge * 4 }, { wanted: 1, drawn: 0, distSq: 100 })),
    1,
  );
  // played through: one car per frame, all of them done in as many frames
  const list = cars(
    { wanted: 7, drawn: 0, distSq: 100 },
    { wanted: 7, drawn: 0, distSq: 900 },
    { wanted: 7, drawn: 0, distSq: 400 },
    { wanted: 7, drawn: 0, distSq: 14400, isView: true },
    { wanted: 7, drawn: 0, distSq: 1e6 },
  );
  const order: number[] = [];
  for (let f = 0; f < 8; f++) {
    const k = pick(list);
    if (k < 0) break;
    order.push(k);
    list[k]!.drawn = list[k]!.wanted;
  }
  r.eq("played through: view, then by distance, one per frame; the far car never", order, [3, 0, 2, 1]);
  // the far car comes near: it is drawn then
  list[4]!.distSq = 2500;
  r.eq("a car that comes near is drawn", pick(list), 4);
  // repair / respawn: wanted goes to 0 while drawn is damaged
  const rep = cars({ wanted: 0, drawn: packLevels(all(5)), distSq: 100 });
  r.eq("repair (levels back to 0) redraws the rest pose", pick(rep), 0);
  // late join / replica: the levels were never drawn
  r.eq("a late join (drawn 0, levels set) is drawn", pick(cars({ wanted: packLevels(all(2)), drawn: 0 })), 0);
  // determinism: the same input, the same pick, and a tie goes to the first
  r.eq(
    "a tie goes to the first car",
    pick(cars({ wanted: 1, drawn: 0, distSq: 100 }, { wanted: 1, drawn: 0, distSq: 100 })),
    0,
  );
  // the off switch
  r.eq("setting off: wanted is 0 whatever the levels", wantedBits("off", packLevels(all(6)), false), 0);
  r.eq("setting off, wrecked: still 0", wantedBits("off", packLevels(all(6)), true), 0);
  r.eq("setting on: the levels", wantedBits("low", 12345, false), 12345);
  r.eq("setting on, wrecked: the wreck levels", wantedBits("high", 0, true), wreckBits(0));
}

function wreck(r: UnitRecorder): void {
  const b = packLevels([0, 1, 5, 7, 0, 0, 2, 0, 0, 4]);
  const w = unpackLevels(wreckBits(b), []);
  const ref = wreckLevels(unpackLevels(b, []), []);
  r.eq("a wreck shows wreckLevels", w, ref);
  r.ok(
    "a wreck of a clean car is damaged everywhere, the ends worst",
    unpackLevels(wreckBits(0), []).every((v) => v >= 3) && unpackLevels(wreckBits(0), [])[0]! >= 6,
  );
  r.ok(
    "a wreck never shows less than the car had",
    unpackLevels(b, []).every((v, i) => w[i]! >= v),
  );
  r.eq(
    "wreckBits is repeatable (no scratch state leaks)",
    [wreckBits(b), wreckBits(0), wreckBits(b)],
    [wreckBits(b), wreckBits(0), wreckBits(b)],
  );
}

function follow(r: UnitRecorder, ctx: Parameters<UnitSuite["run"]>[1]): void {
  for (const cls of CAR_CLASSES) {
    const b = build(ctx, cls, "base");
    const geo = b.model.damageGeometry!;
    const spec = resolveCarSpec(cls);
    const d = prepareDeform(geo, deformDimsOf(spec));
    const place = weaponPlacement(spec);
    const mp = mountPoints(spec);
    const T = {
      roof: buildFollow(geo, [place.roof.x, place.roof.y, place.roof.z], null),
      hood: buildFollow(geo, [place.front.x, place.front.y, place.front.z], "railF"),
      deck: buildFollow(geo, [place.rear.x, place.rear.y, place.rear.z], "railR"),
      nose: buildFollow(geo, [mp.front.x, mp.front.y, mp.front.z], null),
      tail: buildFollow(geo, [mp.rear.x, mp.rear.y, mp.rear.z], null),
    };
    const o = [0, 0, 0];
    const run = (levels: number[], t: keyof typeof T): number[] => {
      d.apply(levels);
      followOffset(T[t], geo, d.out, levels, o);
      return [...o];
    };
    for (const t of Object.keys(T) as (keyof typeof T)[])
      r.eq(`${cls} ${t}: at level 0 the mount does not move`, run(all(0), t), [0, 0, 0]);
    // every combination: finite, and the mount never wanders off the car
    let worst = 0;
    let finite = true;
    for (const l of [
      all(3),
      all(5),
      all(6),
      all(7),
      [7, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 7, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0, 0, 0, 7, 0],
    ])
      for (const t of Object.keys(T) as (keyof typeof T)[]) {
        const v = run(l, t);
        if (!v.every(Number.isFinite)) finite = false;
        worst = Math.max(worst, Math.hypot(v[0]!, v[1]!, v[2]!));
      }
    r.ok(`${cls}: every mount offset is finite`, finite);
    r.ok(`${cls}: no mount moves more than 0.45 m (${worst.toFixed(3)})`, worst <= 0.45);
    // the hood gone: the hood mount rests on the cross rail, not on the collapsed hood
    const gone = all(0);
    gone[0] = 6;
    gone[1] = 6;
    gone[7] = 6;
    r.eq(`${cls}: hood gone -> the mount follows the rail`, followSource(T.hood, gone)?.id, "railF");
    r.eq(`${cls}: hood on -> the mount follows the hood`, followSource(T.hood, all(2))?.id, "hood");
    const hoodGone = run(gone, "hood");
    r.ok(
      `${cls}: hood gone, the mount stays within 0.4 m of where it stood (${hoodGone.map((v) => v.toFixed(2)).join(",")})`,
      Math.hypot(...(hoodGone as [number, number, number])) <= 0.4,
    );
    // the roof mount never loses its panel; the deck follows its rail only where a boot lid can come off
    r.eq(`${cls}: roof mount follows the roof at level 7`, followSource(T.roof, all(7))?.id, "roof");
    const lid = carProfile(cls) && followSource(T.deck, all(7));
    r.ok(`${cls}: deck mount has a panel or its rail at level 7 (${lid?.id})`, lid !== null);
  }
}

function shape(r: UnitRecorder, ctx: Parameters<UnitSuite["run"]>[1]): void {
  const b = build(ctx, "striker", "dense");
  const shapeOf = b.model.bodyShape;
  r.ok("a damage build has a body shape", shapeOf !== null);
  r.ok("a plain build has none", build(ctx, "striker", "off").model.bodyShape === null);
  r.ok("so does a build without the option", build(ctx, "striker", undefined).model.bodyShape === null);
  if (!shapeOf) return;
  const geo = b.model.damageGeometry!;
  // draws per car do not change: the same body meshes, one sub-mesh each, whatever the levels
  const plain = build(ctx, "striker", "off").model.meshes.length;
  r.eq("a damage build has the same number of meshes as a plain one", b.model.meshes.length, plain);
  const subs = (): number[] => geo.meshes.map((m) => m.mesh.subMeshes.length);
  const subsRest = subs();
  shapeOf.apply(all(7));
  r.eq(
    "one sub-mesh per body mesh before and after damage",
    [subs(), subsRest.every((n) => n === 1)],
    [subsRest, true],
  );
  shapeOf.restore();
  const paint = geo.meshes.find((m) => m.key === "paint")!.mesh;
  const vbBefore = paint.getVertexBuffer(VertexBuffer.PositionKind);
  const at0 = Float32Array.from(paint.getVerticesData(VertexBuffer.PositionKind)!);
  shapeOf.apply(all(5));
  const at5 = Float32Array.from(paint.getVerticesData(VertexBuffer.PositionKind)!);
  r.ok(
    "apply changes the paint positions",
    at5.some((v, i) => v !== at0[i]),
  );
  r.ok(
    "apply writes into the same vertex buffer (no updateVerticesData, no new buffer)",
    paint.getVertexBuffer(VertexBuffer.PositionKind) === vbBefore,
  );
  // culling: every drawn vertex of every mesh is inside the bounding box set at build
  let outside = 0;
  for (const l of [all(5), all(7)]) {
    shapeOf.apply(l);
    for (const m of geo.meshes) {
      const bb = m.mesh.getBoundingInfo().boundingBox;
      const p = m.mesh.getVerticesData(VertexBuffer.PositionKind)!;
      for (let i = 0; i < p.length; i += 3)
        if (
          p[i]! < bb.minimum.x ||
          p[i]! > bb.maximum.x ||
          p[i + 1]! < bb.minimum.y ||
          p[i + 1]! > bb.maximum.y ||
          p[i + 2]! < bb.minimum.z ||
          p[i + 2]! > bb.maximum.z
        )
          outside++;
    }
  }
  r.eq("bounding boxes stay valid at levels 5 and 7 (no refresh per update)", outside, 0);
  shapeOf.restore();
  const back = Float32Array.from(paint.getVerticesData(VertexBuffer.PositionKind)!);
  r.ok(
    "restore returns the undamaged buffer exactly",
    back.every((v, i) => v === at0[i]),
  );
  // the same levels, the same vertices
  shapeOf.apply(all(6));
  const a = Float32Array.from(paint.getVerticesData(VertexBuffer.PositionKind)!);
  shapeOf.apply(all(2));
  shapeOf.apply(all(6));
  const c = Float32Array.from(paint.getVerticesData(VertexBuffer.PositionKind)!);
  r.ok(
    "the same levels give the same vertices, whatever came before",
    a.every((v, i) => v === c[i]),
  );
  // sliced over frames: nothing shows before the last step, then exactly what apply draws; a dropped run leaves no trace
  shapeOf.restore();
  const now = (): Float32Array => Float32Array.from(paint.getVerticesData(VertexBuffer.PositionKind)!);
  shapeOf.begin(all(7));
  shapeOf.step(0);
  shapeOf.restore();
  shapeOf.begin(all(6));
  let early = 0;
  let steps = 1;
  while (!shapeOf.step(0) && steps < 10000) {
    steps++;
    if (steps < 6 && now().some((v, i) => v !== at0[i])) early++;
  }
  const sliced = now();
  let off = 0;
  for (let i = 0; i < a.length; i++) off = Math.max(off, Math.abs(a[i]! - sliced[i]!));
  r.ok(`a sliced redraw takes several steps (${steps}) and shows nothing before the last`, steps > 1 && early === 0);
  r.ok(`a sliced redraw ends where apply does (off by ${off} m)`, off < 1e-5);
}

export function damageWireSuites(): UnitSuite[] {
  return [
    { name: "unit: car damage setting (presets, touch, ?off, settings)", run: setting },
    { name: "unit: car damage schedule (one per frame, viewed first, 60 m, repair, off)", run: schedule },
    { name: "unit: car damage wreck levels", run: wreck },
    { name: "unit: car damage mounts follow the panel", run: follow },
    { name: "unit: car damage buffers (in place, bounds, restore)", run: shape },
  ];
}
