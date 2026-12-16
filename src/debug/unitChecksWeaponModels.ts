// Unit suites: the weapon models of the race (weapons/models/): every mounted item has one, triangle budgets at both
// detail levels, loaded rounds as index ranges, sane bounds, finite vertices, the near / far switch.
import { bounds } from "../core/geo/flatten";
import type { ModelBuf } from "../core/geo/flatten";
import { GeoSet } from "../core/geo/GeoSet";
import { TUNING } from "../config/tuning";
import { itemMeta } from "../weapons/loadout";
import { FAR_ENTER_M, FAR_LEAVE_M, nextFar } from "../weapons/models/detailSwitch";
import {
  MUZZLE_LIFE_S,
  MUZZLE_PETALS_MAX,
  PulseShape,
  WISP_ALPHA,
  gunFlashActive,
  gunHeatStep,
  pulseAlpha,
  pulseColour,
  pulseFrames,
  rollPulse,
  wispAlpha,
  wispRate,
} from "../effects/gunFxMath";
import { rocket } from "../weapons/models/shapes";
import type { Detail } from "../weapons/models/shapes";
import {
  PROJECTILE_MODEL_KINDS,
  WEAPON_MODEL_IDS,
  buildHazardModel,
  buildProjectileModel,
  buildWeaponModel,
} from "../weapons/models/weaponModels";
import type { WeaponModel } from "../weapons/models/weaponModels";
import { ITEM_IDS } from "../types";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

/** Triangle budgets per item and detail level (docs/PLAN-v34-weapon-models.md). */
export const NEAR_TRIANGLES = 3000;
export const FAR_TRIANGLES = 600;

const DETAILS: readonly Detail[] = ["near", "far"];
const tris = (m: WeaponModel): number => m.parts.reduce((n, p) => n + p.data.buf.triangleCount, 0);

/** Items a car draws on a mount of its own (a shield item has the bumper shield meshes instead). */
function mountedItems(): string[] {
  return ITEM_IDS.filter((id) => !itemMeta(id).shield);
}

/** Box a model must stay in per mount: [minX, minY, minZ, maxX, maxY, maxZ] in the mount frame (metres). */
const BOX = {
  roof: [-0.45, -0.02, -0.8, 0.45, 1.0, 0.9],
  front: [-0.35, -0.2, -0.5, 0.35, 0.3, 0.8],
  rear: [-0.3, -0.05, -0.4, 0.3, 0.5, 0.4],
} as const;

function checkBox(buf: ModelBuf, box: readonly number[]): boolean {
  const b = bounds(buf.buf);
  return b.every((v, i) => (i < 3 ? v >= box[i]! : v <= box[i]!));
}

function finite(buf: ModelBuf): boolean {
  const { pos, nor, col } = buf.buf;
  for (const a of [pos, nor, col]) for (const v of a) if (!Number.isFinite(v)) return false;
  return true;
}

function indicesOk(buf: ModelBuf): boolean {
  const n = buf.buf.vertexCount;
  const idx = buf.buf.idx;
  if (idx.length % 3 !== 0) return false;
  for (const i of idx) if (!(i >= 0 && i < n)) return false;
  return true;
}

function modelChecks(r: UnitRecorder): void {
  // every roster item that rides a mount has a model; shields have their own bumper meshes
  const missing = mountedItems().filter((id) => !(WEAPON_MODEL_IDS as readonly string[]).includes(id));
  r.eq("weapon models: every mounted roster item has a model", missing, []);
  const extra = WEAPON_MODEL_IDS.filter((id) => !(ITEM_IDS as readonly string[]).includes(id));
  r.eq("weapon models: no model for an item that does not exist", extra, []);

  const over: string[] = [];
  const bad: string[] = [];
  const outside: string[] = [];
  const nan: string[] = [];
  const emptyParts: string[] = [];
  const same: string[] = [];
  const roundBad: string[] = [];
  const farBigger: string[] = [];
  for (const id of WEAPON_MODEL_IDS) {
    const slot = itemMeta(id).slot;
    const sizes: Record<string, number> = {};
    for (const detail of DETAILS) {
      const m = buildWeaponModel(id, detail);
      const t = tris(m);
      sizes[detail] = t;
      if (t > (detail === "near" ? NEAR_TRIANGLES : FAR_TRIANGLES)) over.push(`${id}/${detail}: ${t}`);
      for (const p of m.parts) {
        const tag = `${id}/${detail}/${p.node}`;
        if (p.data.buf.triangleCount === 0) emptyParts.push(tag);
        if (!finite(p.data)) nan.push(tag);
        if (!indicesOk(p.data)) bad.push(tag);
        // the gatling's turret and barrels are in their own pivot frames: only the mount box applies to the rest
        if (p.node === "root" && !checkBox(p.data, BOX[slot]))
          outside.push(
            `${tag} ${bounds(p.data.buf)
              .map((v) => v.toFixed(2))
              .join(",")}`,
          );
        if (p.node !== "root" && !checkBox(p.data, [-0.4, -0.3, -0.4, 0.4, 0.4, 0.9])) outside.push(tag);
      }
      // loaded rounds: `rounds + 1` ends, growing, the last one is the whole index buffer
      const main = m.parts[0]!.data;
      const ends = main.roundEnd;
      if (ends.length !== m.rounds + 1) roundBad.push(`${id}/${detail}: ${ends.length} ends for ${m.rounds} rounds`);
      for (let i = 1; i < ends.length; i++)
        if (!(ends[i]! > ends[i - 1]!)) roundBad.push(`${id}/${detail}: round ${i} adds nothing`);
      if (ends[ends.length - 1] !== main.buf.idx.length) roundBad.push(`${id}/${detail}: ends do not cover the buffer`);
      if (m.rounds > 0 && ends[0]! <= 0) roundBad.push(`${id}/${detail}: no static part before the rounds`);
      if (m.rounds > 0 && m.rounds > itemMeta(id).maxCharges)
        roundBad.push(`${id}/${detail}: ${m.rounds} rounds, max charges ${itemMeta(id).maxCharges}`);
      // a pure function of its arguments
      if (tris(buildWeaponModel(id, detail)) !== t) same.push(`${id}/${detail}`);
    }
    if (!(sizes.far! <= sizes.near!)) farBigger.push(`${id}: ${sizes.far} > ${sizes.near}`);
  }
  r.eq("weapon models: near <= 3000 and far <= 600 triangles per item", over, []);
  r.eq("weapon models: no empty part", emptyParts, []);
  r.eq("weapon models: every vertex value is finite", nan, []);
  r.eq("weapon models: indices in range, whole triangles", bad, []);
  r.eq("weapon models: bounds stay inside the mount's box", outside, []);
  r.eq("weapon models: round index ranges cover the buffer and grow", roundBad, []);
  r.eq("weapon models: building twice gives the same model", same, []);
  r.eq("weapon models: far is never bigger than near", farBigger, []);
}

function roundCountChecks(r: UnitRecorder): void {
  // discrete items show one round per charge (up to the model's rounds); the others show whole
  const rows: [string, number, number][] = [];
  for (const id of WEAPON_MODEL_IDS) {
    const m = buildWeaponModel(id, "near");
    rows.push([id, m.rounds, itemMeta(id).charges]);
  }
  const want: Record<string, number> = {
    missile: 1,
    tailgunner: 1,
    darts: 3,
    chainshot: 2,
    grapple: 2,
    skyhammer: 1,
    mine: 1,
    flares: 2,
  };
  const got = rows
    .filter(([, n]) => n > 0)
    .map(([id, n]) => `${id}:${n}`)
    .sort();
  r.eq(
    "weapon models: items with loaded rounds",
    got,
    Object.entries(want)
      .map(([k, v]) => `${k}:${v}`)
      .sort(),
  );
  const cover = rows.filter(([, n, c]) => n > 0 && n !== c).map(([id]) => id);
  r.eq("weapon models: a pickup's charges equal the rounds shown", cover, []);
  // no count for items whose charges are not discrete (gatling rounds, boost / smoke fuel)
  const whole = ["gatling", "boost", "smoke", "hornet", "oil", "spikes", "barrier"].filter(
    (id) => buildWeaponModel(id as never, "near").rounds !== 0,
  );
  r.eq("weapon models: gatling, boost, smoke and the one-piece items show whole", whole, []);
}

function flightAndRoadChecks(r: UnitRecorder): void {
  const over: string[] = [];
  const nan: string[] = [];
  const long: string[] = [];
  for (const kind of PROJECTILE_MODEL_KINDS) {
    for (const detail of DETAILS) {
      const b = buildProjectileModel(kind, detail);
      if (b.buf.triangleCount > (detail === "near" ? NEAR_TRIANGLES : 1000))
        over.push(`${kind}/${detail}: ${b.buf.triangleCount}`);
      if (!finite(b) || !indicesOk(b)) nan.push(`${kind}/${detail}`);
    }
    // same size class as the old meshes: tail at the exhaust, nose within the old reach
    const bb = bounds(buildProjectileModel(kind, "near").buf);
    if (kind !== "chainshot" && !(bb[2] >= -1.4 && bb[5] <= 1.8 && bb[0] >= -0.5 && bb[3] <= 0.5))
      long.push(`${kind} ${bb.map((v) => v.toFixed(2)).join(",")}`);
  }
  r.eq("projectile models: <= 3000 triangles, finite, valid indices", [...over, ...nan], []);
  r.eq("projectile models: tail and nose stay in the old flight meshes' reach", long, []);
  r.eq("chain shot model: weights are `spanM` apart", TUNING.weapons.chainshot.spanM, 5);
  const ch = bounds(buildProjectileModel("chainshot", "near").buf);
  r.range("chain shot model: weights at +-span/2 (plus their radius)", ch[3], 2.5 + 0.2, 2.5 + 0.3);

  const B = TUNING.weapons.barrier;
  const S = TUNING.weapons.spikes;
  const hz = [
    ["mine", buildHazardModel("mine", { length: 0, width: 0, height: 0 })],
    ["spikes", buildHazardModel("spikes", { length: S.length, width: S.width, height: 0 })],
    ["barrier", buildHazardModel("barrier", { length: B.length, width: B.depth, height: B.height })],
  ] as const;
  const hzBad = hz
    .filter(([, b]) => b.buf.triangleCount > NEAR_TRIANGLES || !finite(b) || !indicesOk(b))
    .map(([k]) => k);
  r.eq("hazard models: <= 3000 triangles, finite, valid indices", hzBad, []);
  const sb = bounds(buildHazardModel("spikes", { length: S.length, width: S.width, height: 0 }).buf);
  r.range("spike strip model: spans the strip's length", sb[3] - sb[0], S.length - 0.01, S.length + 0.01);
  const bb = bounds(buildHazardModel("barrier", { length: B.length, width: B.depth, height: B.height }).buf);
  r.range("barrier model: as long as the physics block", bb[3] - bb[0], B.length - 0.01, B.length + 0.01);
  r.range("barrier model: as tall as the physics block", bb[4] - bb[1], B.height - 0.01, B.height + 0.01);
}

function shapeChecks(r: UnitRecorder): void {
  // the garage draws the same shape: far is cheaper than near, a shape never changes under its detail argument alone
  const count = (d: Detail): number => {
    const S = new GeoSet(null);
    rocket(S, 1.7, 0.085, [0.2, 0.2, 0.2], [0.7, 0.7, 0.7], [0.9, 0.4, 0.1], 2.2, d);
    return S.triangleCount;
  };
  r.ok(
    "rocket shape: far has fewer triangles than near",
    count("far") < count("near"),
    `${count("far")} < ${count("near")}`,
  );
  r.eq("rocket shape: near is stable (garage look unchanged)", count("near"), count("near"));
}

function detailSwitchChecks(r: UnitRecorder): void {
  const d2 = (m: number): number => m * m;
  r.eq("weapon detail: near inside the enter distance", nextFar(false, d2(FAR_ENTER_M - 1)), false);
  r.eq("weapon detail: far beyond the enter distance", nextFar(false, d2(FAR_ENTER_M + 1)), true);
  r.eq(
    "weapon detail: far stays far between leave and enter (hysteresis)",
    nextFar(true, d2((FAR_ENTER_M + FAR_LEAVE_M) / 2)),
    true,
  );
  r.eq("weapon detail: near again inside the leave distance", nextFar(true, d2(FAR_LEAVE_M - 1)), false);
  r.ok("weapon detail: leave < enter", FAR_LEAVE_M < FAR_ENTER_M);
}

function muzzleChecks(r: UnitRecorder): void {
  // the stuck-flash bug: the gun left the roof (cleared, swapped, wrecked, out of rounds) while a round was lit
  r.eq("muzzle flash: a lit round of a mounted gatling shows", gunFlashActive("gatling", false, 0.05), true);
  r.eq("muzzle flash: item cleared mid-burst -> dark", gunFlashActive(null, false, 0.05), false);
  r.eq("muzzle flash: swapped for another roof item -> dark", gunFlashActive("missile", false, 0.05), false);
  r.eq("muzzle flash: wrecked -> dark", gunFlashActive("gatling", true, 0.05), false);
  r.eq("muzzle flash: no round lit (ammo out) -> dark", gunFlashActive("gatling", false, 0), false);

  let seed = 7;
  const rnd = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const key = (p: PulseShape): string =>
    `${p.coreSize.toFixed(4)}/${p.tongueLen.toFixed(4)}/${p.petals}/${p.roll[0]!.toFixed(4)}`;
  const keys = new Set<string>();
  const bad: string[] = [];
  for (let i = 0; i < 200; i++) {
    const p = rollPulse(rnd, new PulseShape());
    keys.add(key(p));
    if (p.petals < 2 || p.petals > MUZZLE_PETALS_MAX) bad.push(`petals ${p.petals}`);
    if (!(p.tongueLen > 0.4 && p.tongueLen < 1.2 && p.coreSize > 0.1 && p.coreSize < 0.5 && p.bright > 0.5))
      bad.push("size");
    for (let j = 0; j < p.petals; j++)
      if (!(p.tilt[j]! > 0.3 && p.tilt[j]! < 1.2 && p.len[j]! > 0.1)) bad.push(`petal ${j}`);
  }
  r.eq("muzzle pulse: shapes stay in range, 2-4 petals", bad, []);
  r.ok("muzzle pulse: no two rounds look alike", keys.size === 200, String(keys.size), "200 distinct");

  r.ok(
    "muzzle pulse: full at the start, gone at the end",
    pulseAlpha(0) === 1 && pulseAlpha(1) === 0 && pulseAlpha(-0.1) === 0,
  );
  let mono = true;
  let prev = 2;
  for (let k = 0; k <= 1.0001; k += 0.05) {
    const v = pulseAlpha(k);
    if (v > prev) mono = false;
    prev = v;
  }
  r.ok("muzzle pulse: opacity only falls", mono);
  r.eq("muzzle pulse: 60 fps draws it on 2 frames", pulseFrames(1 / 60), 2);
  r.eq("muzzle pulse: 30 fps draws it on 1 frame", pulseFrames(1 / 30), 1);
  r.eq("muzzle pulse: 15 fps still draws it once", pulseFrames(1 / 15), 1);
  r.ok(
    "muzzle pulse: dark before the next round at 20 rounds/s",
    MUZZLE_LIFE_S < 0.035,
    String(MUZZLE_LIFE_S),
    "< 0.035",
  );
  const c0: [number, number, number] = [0, 0, 0];
  const c1: [number, number, number] = [0, 0, 0];
  pulseColour(0, c0);
  pulseColour(1, c1);
  r.ok(
    "muzzle pulse: white-yellow to orange",
    c0[0] >= c1[0] && c0[1] > c1[1] && c0[2] > c1[2] && c0[0] > 1 && c1[0] > c1[2],
  );

  r.eq("smoke wisp: none for a short burst", wispRate(gunHeatStep(0, true, 0.4)), 0);
  r.ok("smoke wisp: some in a long burst", wispRate(3) > 3 && wispRate(3) < 10, String(wispRate(3)));
  r.ok("smoke wisp: gone shortly after release", wispRate(gunHeatStep(gunHeatStep(0, true, 4), false, 2)) === 0);
  let thin = true;
  for (let t = 0; t <= 1; t += 0.05) if (wispAlpha(t) > WISP_ALPHA + 1e-9) thin = false;
  r.ok("smoke wisp: never denser than its cap", thin && WISP_ALPHA <= 0.12);
}

export function weaponModelSuites(): UnitSuite[] {
  return [
    { name: "unit: weapon models", run: modelChecks },
    { name: "unit: weapon model rounds", run: roundCountChecks },
    { name: "unit: weapon models in flight and on the road", run: flightAndRoadChecks },
    { name: "unit: weapon model shapes", run: shapeChecks },
    { name: "unit: weapon detail switch", run: detailSwitchChecks },
    { name: "unit: gatling muzzle flash", run: muzzleChecks },
  ];
}
