// Unit suite: the expert bot assist (CarAssist, `resolveCarSpec(class, assist)`): identity is the plain cached spec, a
// scaled spec changes exactly the documented fields, caches stay one-per-pair and apart, only expert bots carry one.
import { Scene } from "@babylonjs/core/scene";
import { racingLine } from "../ai/RacingLine";
import { botAssist } from "../ai/skill";
import { BOT_DIFFICULTIES } from "../ai/types";
import { speedProfile } from "../ai/SpeedProfile";
import { TUNING } from "../config/tuning";
import { initPhysics } from "../core/Physics";
import { TEST_OVAL } from "../maps/testOval";
import { Track } from "../track/Track";
import { CAR_CLASSES, IDENTITY_ASSIST, gearboxSpecOf, resolveCarSpec } from "../vehicle/CarClass";
import type { CarAssist } from "../vehicle/CarClass";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

/** Every leaf of a spec as dot path -> value (numbers, strings, arrays of numbers by index). */
function leaves(o: unknown, path = "", out = new Map<string, unknown>()): Map<string, unknown> {
  if (typeof o === "object" && o !== null) {
    for (const [k, v] of Object.entries(o)) leaves(v, path ? `${path}.${k}` : k, out);
  } else out.set(path, o);
  return out;
}

/** What an assist is documented to change, as dot path -> multiplier. */
function expectedScale(a: CarAssist): Record<string, number> {
  return {
    maxSpeedKmh: a.topSpeed,
    boostMaxSpeedKmh: a.topSpeed,
    engineForce: a.engine,
    frontMu: a.grip,
    rearMu: a.grip,
    frontGrip: a.grip,
    rearGrip: a.grip,
    "gearbox.finalDrive": 1 / a.topSpeed,
  };
}

function assistChecks(r: UnitRecorder): void {
  const expert = TUNING.ai.difficulty.expert.assist;
  r.ok("expert assist is a real bonus", expert.topSpeed > 1 && expert.engine > 1 && expert.grip >= 1);
  for (const d of BOT_DIFFICULTIES) {
    const a = botAssist(d);
    if (d === "expert") r.eq("expert: the table's assist", [a.topSpeed, a.engine, a.grip], [expert.topSpeed, expert.engine, expert.grip]);
    else r.same(`${d}: no assist (the identity object)`, a, IDENTITY_ASSIST);
  }

  for (const cls of CAR_CLASSES) {
    const plain = resolveCarSpec(cls);
    r.same(`${cls}: identity assist is the very same cached spec`, resolveCarSpec(cls, IDENTITY_ASSIST), plain);
    r.same(`${cls}: a copy of the identity assist too`, resolveCarSpec(cls, { topSpeed: 1, engine: 1, grip: 1 }), plain);
    r.same(`${cls}: null / undefined assist`, resolveCarSpec(cls, null), plain);
    r.same(`${cls}: plain spec has no assist field`, plain.assist, undefined);

    const scaled = resolveCarSpec(cls, expert);
    r.ok(`${cls}: assisted spec is another object`, scaled !== plain);
    r.same(`${cls}: assisted spec is cached per (class, assist)`, resolveCarSpec(cls, { ...expert }), scaled);
    r.ok(`${cls}: assisted spec is frozen`, Object.isFrozen(scaled) && Object.isFrozen(scaled.gearbox));
    r.eq(`${cls}: same class id`, scaled.classId, cls);
    r.eq(`${cls}: spec records its assist`, scaled.assist, { ...expert });
    r.ok(
      `${cls}: a different assist is a different spec`,
      resolveCarSpec(cls, { ...expert, topSpeed: expert.topSpeed + 0.01 }) !== scaled,
    );

    // exactly the documented fields differ, by exactly the documented factors
    const want = expectedScale(expert);
    const a = leaves(plain);
    const b = leaves(scaled);
    const changed: string[] = [];
    let factorsOk = true;
    for (const [path, v] of a) {
      const w = b.get(path);
      if (w === v) continue;
      changed.push(path);
      const k = want[path];
      if (k === undefined || typeof v !== "number" || Math.abs((w as number) - v * k) > 1e-9 * Math.abs(v)) factorsOk = false;
    }
    r.eq(`${cls}: only the scaled fields change`, changed.sort(), Object.keys(want).sort());
    r.ok(`${cls}: they change by the documented factors`, factorsOk);
    r.ok(`${cls}: no field appears or disappears`, [...b.keys()].filter((k) => !a.has(k)).join() === "assist.topSpeed,assist.engine,assist.grip");

    // the cosmetic gearbox: one spec per car spec, the same RPM at the (raised) top speed
    const g0 = gearboxSpecOf(plain);
    const g1 = gearboxSpecOf(scaled);
    r.ok(`${cls}: gearbox specs are apart`, g0 !== g1);
    r.near(
      `${cls}: gearbox revs the same at each spec's own top speed`,
      g1.finalDrive * scaled.maxSpeedKmh,
      g0.finalDrive * plain.maxSpeedKmh,
      1e-9,
    );
  }
}

async function profileChecks(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  const scene = new Scene(ctx.engine);
  try {
    await initPhysics(scene, ctx.wasmBinary);
    const track = new Track(scene, TEST_OVAL, { lite: true });
    const line = racingLine(track);
    const expert = TUNING.ai.difficulty.expert.assist;
    for (const cls of CAR_CLASSES) {
      const plain = resolveCarSpec(cls);
      const scaled = resolveCarSpec(cls, expert);
      const aLat = TUNING.ai.classGrip[cls];
      const p0 = speedProfile(line, plain, aLat);
      const p1 = speedProfile(line, scaled, aLat * expert.grip);
      const equal = (x: Float64Array, y: Float64Array): boolean => x.length === y.length && x.every((v, i) => v === y[i]);
      r.ok(`${cls}: plain and assisted profiles differ`, !equal(p0, p1));
      r.ok(`${cls}: the plain profile is unchanged by the assisted one's cache`, equal(speedProfile(line, plain, aLat), p0));
      r.ok(`${cls}: the assisted profile is stable`, equal(speedProfile(line, scaled, aLat * expert.grip), p1));
      const max = (p: Float64Array): number => p.reduce((m, v) => Math.max(m, v), 0);
      r.ok(`${cls}: plain profile never exceeds the class speed`, max(p0) <= plain.maxSpeedKmh / 3.6 + 1e-6);
      r.ok(`${cls}: assisted profile never exceeds the scaled speed`, max(p1) <= scaled.maxSpeedKmh / 3.6 + 1e-6);
      r.range(`${cls}: assisted / plain profile top speed (the assist's topSpeed)`, max(p1) / max(p0), expert.topSpeed - 0.01, expert.topSpeed + 0.01);
      // the same grip budget on the plain spec must not return the assisted car's profile (the cache key is the spec)
      r.ok(`${cls}: same budget, other spec: other profile`, !equal(speedProfile(line, plain, aLat * expert.grip), p1));
    }
  } finally {
    scene.dispose();
  }
}

export function assistSuites(): UnitSuite[] {
  return [
    { name: "unit: ai expert assist", run: assistChecks },
    { name: "unit: ai expert assist profiles", run: profileChecks },
  ];
}
