// Ramp scenarios ("ramps: ..."): every jump ramp of every map in ALL_MAPS, launched by every car class
// (docs/PLAN-v3-maps.md WP3). Headless only (npm run sim, filter "ramps"). One RaceSession per map with one external
// racer per class: the racer under test is teleported onto the ramp's approach and driven straight; the others stay
// parked on the grid.
//
// Per map x ramp x class: the design-speed launch (upright, on the road, no damage, air box collected), 60% and 1.3x
// the design speed (no wreck), off-centre launches (half the car over either edge, a 5 degree angle: no wreck), the
// same launch twice (bit-identical), and per air box: driving under it and alongside the ramp does not collect it.
// Drawbridge leaves (RampSpec.gap): 60% ends in the canal (asserted: in the water or not wrecked), the outer-edge launch
// lands past the gap or in the water without wrecking, and per class a 60% launch lands short of the far bank in the
// water with water damage while a design-speed run on the deck half crosses dry with no damage.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { ALL_MAPS } from "../maps";
import type { MapDefinition } from "../maps/types";
import { RaceSession } from "../race/RaceSession";
import type { RampFrame } from "../track/rampFlight";
import { landingZone, rampExtent, rampGap } from "../track/rampFlight";
import type { DebugApi, InputState, RacerSpec } from "../types";
import { CAR_CLASSES } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;
const DEG = Math.PI / 180;
const V_DESIGN = TUNING.ramps.designSpeed;
/** Metres of straight approach before the run-up. */
const APPROACH = 45;
/** Seconds simulated after the car reaches the lip (flight + settling). */
const AFTER_LIP = 3.5;

class Rec {
  readonly checks: Check[] = [];
  range(name: string, value: number, min: number, max: number): void {
    this.checks.push({
      name,
      ok: Number.isFinite(value) && value >= min && value <= max,
      value: value.toFixed(3),
      expect: `${min} .. ${max}`,
    });
  }
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
}

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

/** How a launch is set up: speed factor of the design speed, lateral offset from the ramp centre line at the run-up
 *  start (m, + = right), heading offset (rad, + = right). `steer`: hold the line with the steering until the run-up
 *  (false: hands off, the car rolls straight from the teleport). */
interface Launch {
  factor: number;
  lateral: number;
  yaw: number;
  steer: boolean;
  /** Metres before the run-up start where the car is placed. */
  approach: number;
}

interface Run {
  /** Seconds with no wheel grounded (the longest airborne spell). */
  airTime: number;
  /** Along-road distance from the lip to the first touchdown after the longest airborne spell (NaN if none). */
  landedAt: number;
  /** Wheels off the road on the touchdown tick and over the next 0.25 s (max). */
  offRoadAtTouchdown: number;
  /** min upY over the whole run, and over the last second. */
  minUpY: number;
  minUpYEnd: number;
  hpLoss: number;
  /** Sum of all part damage gained. */
  partGain: number;
  wrecked: boolean;
  /** The air box (if any) went inactive during the run. */
  boxTaken: boolean;
  /** Loadout mounted something during the run. */
  gotItem: boolean;
  /** Take-off speed (m/s) at the lip. */
  lipSpeed: number;
  /** First tick that lost hp: seconds after the lip and along-road metres from the lip (NaN if none). */
  hitT: number;
  hitA: number;
  /** Max water depth under the car over the run (> 0: it went into the water). */
  maxWater: number;
  /** Final lateral (m from the centreline) and along-road distance from the lip. */
  endLateral: number;
  endA: number;
  /** Final pose / health fingerprint (for determinism). */
  hash: string;
}

/** Along-road / lateral / vertical coordinates of a world point in the ramp frame. */
function local(fr: RampFrame, p: readonly number[]): { a: number; l: number } {
  const dx = p[0]! - fr.x;
  const dy = p[1]! - fr.y;
  const dz = p[2]! - fr.z;
  return { a: dx * fr.tx + dy * fr.ty + dz * fr.tz, l: dx * fr.rx + dy * fr.ry + dz * fr.rz };
}

const wrap = (a: number): number => {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
};

/** Index of a ramp's air box in pickups (air boxes are the last pickup spots, one per airBox ramp in ramp order). */
function airBoxIndex(map: MapDefinition, pickupCount: number, ramp: number): number {
  const ramps = map.ramps ?? [];
  if (!ramps[ramp]?.airBox) return -1;
  const total = ramps.filter((r) => r.airBox).length;
  const k = ramps.slice(0, ramp).filter((r) => r.airBox).length;
  return pickupCount - total + k;
}

function launch(
  session: RaceSession,
  d: DebugApi,
  car: number,
  fr: RampFrame,
  boxIdx: number,
  l: Launch,
  endAfterLip = AFTER_LIP,
): Run {
  const track = session.track;
  const spec = fr.spec;
  const v = V_DESIGN * l.factor;
  const runUp = spec.distance + rampExtent(spec)[0];
  d.reset();
  // every other car (racers on the grid, the map's parked dummies) half a lap away, out of the run
  for (let k = 0, j = 0; k < session.cars.length; k++) {
    if (k === car) continue;
    const park = track.spotAt(
      (((spec.distance + track.length / 2 + 25 * j++) % track.length) + track.length) % track.length,
      0,
    );
    d.teleportCar(k, park.position.x, park.position.z, park.heading, 0);
  }
  const lineLat = spec.lateral + l.lateral;
  const startLat = lineLat - Math.tan(l.yaw) * l.approach;
  const start = track.spotAt(runUp - l.approach, startLat, l.yaw);
  d.teleportCar(car, start.position.x, start.position.z, start.heading, v);
  const roadHeading = start.heading - l.yaw;
  const s0 = d.snapshot().racers[car]!;
  const hp0 = s0.health;
  const parts0 = Object.values(s0.damage).reduce((a, b) => a + b, 0);
  const load0 = JSON.stringify(s0.loadout);
  const runUpA = rampExtent(spec)[0];
  let air = 0;
  let longestAir = 0;
  let landedAt = NaN;
  let offRoadTd = 0;
  let tdWatch = -1;
  let minUpY = 1;
  let wrecked = false;
  let boxTaken = false;
  let gotItem = false;
  let lipSpeed = NaN;
  let lipT = -1;
  let hitT = NaN;
  let landedTick = -1;
  let maxWater = 0;
  let hitA = NaN;
  const upEnd: number[] = [];
  const maxTicks = Math.round((l.approach / Math.max(5, v) + 8) / DT);
  for (let i = 0; i < maxTicks; i++) {
    const p = d.snapshot().racers[car]!;
    const pl = local(fr, p.pos);
    const input: Partial<InputState> = {};
    // speed hold: throttle below the target; brake (approach only) when clearly above
    if (p.forwardSpeed < v) input.throttle = Math.min(1, (v - p.forwardSpeed) * 0.8 + 0.2);
    else if (pl.a < runUpA - 3 && p.forwardSpeed > v + 0.5) input.brake = 0.3;
    if (l.steer && pl.a < runUpA - 2) {
      const hErr = wrap(p.heading - roadHeading);
      input.steer = Math.max(-1, Math.min(1, -(pl.l - l.lateral) * 0.15 - hErr * 1.5));
    } else if (landedTick >= 0 && i - landedTick > 0.3 / DT && p.wheelsGrounded === 4) {
      // back on the road after the flight: follow the road on the ramp's line (a hands-off car would wander into the
      // scenery 100 m later, which is not what this suite measures)
      const n = track.nearest(new Vector3(p.pos[0], p.pos[1], p.pos[2]));
      const hErr = wrap(p.heading - n.heading);
      input.steer = Math.max(-1, Math.min(1, -(n.lateral - spec.lateral) * 0.15 - hErr * 1.5));
    }
    d.setRacerInput(car, input);
    const q = d.advance(DT).racers[car]!;
    const ql = local(fr, q.pos);
    if (lipT < 0 && ql.a >= 0) {
      lipT = i;
      lipSpeed = q.forwardSpeed;
    }
    if (q.wrecked) wrecked = true;
    maxWater = Math.max(maxWater, q.waterDepth);
    if (Number.isNaN(hitT) && q.health < hp0) {
      hitT = lipT < 0 ? -1 : (i - lipT) * DT;
      hitA = ql.a;
    }
    minUpY = Math.min(minUpY, q.upY);
    if (boxIdx >= 0 && !d.snapshot().pickups[boxIdx]!.active) boxTaken = true;
    if (JSON.stringify(q.loadout) !== load0) gotItem = true;
    if (q.wheelsGrounded === 0) air += DT;
    else {
      if (air > 0.2 && air > longestAir) {
        longestAir = air;
        landedAt = ql.a;
        landedTick = i;
        tdWatch = Math.round(0.25 / DT);
        offRoadTd = 0;
      }
      air = 0;
    }
    if (tdWatch >= 0) {
      offRoadTd = Math.max(offRoadTd, q.wheelsOffRoad);
      tdWatch--;
    }
    if (lipT >= 0) {
      if ((i - lipT) * DT > endAfterLip - 1) upEnd.push(q.upY);
      if ((i - lipT) * DT >= endAfterLip) break;
    }
  }
  d.setRacerInput(car, null);
  const s = d.snapshot().racers[car]!;
  const st = d.carState(car);
  const endN = track.nearest(new Vector3(s.pos[0], s.pos[1], s.pos[2]));
  return {
    airTime: Math.max(longestAir, air),
    landedAt,
    offRoadAtTouchdown: offRoadTd,
    minUpY,
    minUpYEnd: upEnd.length ? Math.min(...upEnd) : s.upY,
    hpLoss: hp0 - s.health,
    partGain: Object.values(s.damage).reduce((a, b) => a + b, 0) - parts0,
    wrecked: wrecked || s.wrecked,
    boxTaken,
    gotItem,
    lipSpeed,
    hitT,
    hitA,
    maxWater,
    endLateral: endN.lateral,
    endA: local(fr, s.pos).a,
    hash: JSON.stringify([st.pos, st.rot, st.linVel, st.angVel, s.health, s.damage]),
  };
}

/** A mandatory jump's kicker (MapDefinition.jumps): the `jump:` suite owns it (flying it short is a wreck by design). An arena's
 *  ramps are owned by the `arena:` suite too: they stand on an open floor along the ring's tangent, and these scenarios drive a
 *  straight road onto them. */
const isJumpKicker = (map: MapDefinition, i: number): boolean =>
  !!map.arena || (map.jumps ?? []).some((j) => j.kicker === i);

const rampName = (map: MapDefinition, i: number): string => `${map.id} ramp ${i} (${map.ramps![i]!.kind})`;

export const RAMP_SCENARIO_NAMES: string[] = ALL_MAPS.flatMap((m) => [
  ...((m.ramps ?? []).some((_, i) => !isJumpKicker(m, i)) ? [`ramps: ${m.id} determinism`] : []),
  ...(m.ramps ?? []).flatMap((r, i) =>
    isJumpKicker(m, i)
      ? []
      : [
          ...CAR_CLASSES.flatMap((c) => [
            `ramps: ${rampName(m, i)} ${c} design speed`,
            `ramps: ${rampName(m, i)} ${c} slow, fast and off-centre`,
          ]),
          `ramps: ${rampName(m, i)} repeat after reset`,
          ...(r.airBox ? [`ramps: ${rampName(m, i)} air box not collected from the road`] : []),
          ...((r.gap ?? 0) > 0
            ? CAR_CLASSES.flatMap((c) => [
                `ramps: ${rampName(m, i)} ${c} drawbridge: too slow ends in the canal, the deck half crosses dry`,
              ])
            : []),
        ],
  ),
]);

function makeSession(ctx: Ctx, map: MapDefinition, classes: readonly CarClassId[]): Promise<RaceSession> {
  const racers: RacerSpec[] = classes.map((c) => ({ name: c, control: "external", carClass: c }));
  return RaceSession.create({
    engine: ctx.engine,
    map,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers,
  });
}

/** Fingerprints of the design and the inner-edge launch of every ramp of `map`, on a fresh striker-only session. */
async function freshRunHashes(ctx: Ctx, map: MapDefinition): Promise<string[]> {
  const session = await makeSession(ctx, map, ["striker"]);
  try {
    const d = session.debug;
    const out: string[] = [];
    for (const [ri, fr] of session.track.rampFrames.entries()) {
      if (isJumpKicker(map, ri)) continue;
      const inward = fr.spec.lateral > 0 ? -1 : 1;
      const base: Launch = { factor: 1, lateral: 0, yaw: 0, steer: true, approach: APPROACH };
      out.push(launch(session, d, 0, fr, -1, base).hash);
      out.push(launch(session, d, 0, fr, -1, { ...base, lateral: (inward * fr.spec.width) / 2 }).hash);
    }
    return out;
  } finally {
    session.dispose();
  }
}

export async function runRampScenarios(ctx: Ctx, filter?: string, verbose = false): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  if (!RAMP_SCENARIO_NAMES.some(want)) return [];
  const results: ScenarioResult[] = [];
  const log = (msg: string): void => {
    if (verbose) console.log(msg);
  };
  for (const map of ALL_MAPS) {
    if (!map.ramps?.length) continue;
    if (!RAMP_SCENARIO_NAMES.some((n) => n.startsWith(`ramps: ${map.id} `) && want(n))) continue;
    const detName = `ramps: ${map.id} determinism`;
    if (want(detName)) {
      const a = await freshRunHashes(ctx, map);
      const b = await freshRunHashes(ctx, map);
      const same = a.length > 0 && a.length === b.length && a.every((h, i) => h === b[i]);
      const diff = a.findIndex((h, i) => h !== b[i]);
      results.push({
        name: detName,
        ok: same,
        checks: [
          {
            name: "design + inner-edge launch of every ramp, two fresh sessions: bit-identical final states",
            ok: same,
            value: same ? `same (${a.length} runs)` : `run ${diff}: ${a[diff]} vs ${b[diff]}`,
            expect: "same",
          },
        ],
      });
    }
    const session = await makeSession(ctx, map, CAR_CLASSES);
    try {
      const d = session.debug;
      d.reset();
      const carOf = (cls: CarClassId): number => d.snapshot().racers.findIndex((r) => r.carClass === cls);
      const pickupCount = d.snapshot().pickups.length;
      const guard = (name: string, fn: (r: Rec) => void): void => {
        if (!want(name)) return;
        const r = new Rec();
        let error: string | undefined;
        try {
          fn(r);
        } catch (e) {
          error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
        }
        results.push({ name, ok: !error && r.checks.every((c) => c.ok), checks: r.checks, error });
      };
      session.track.rampFrames.forEach((fr, ri) => {
        if (isJumpKicker(map, ri)) return;
        const spec = fr.spec;
        const box = airBoxIndex(map, pickupCount, ri);
        const tag = rampName(map, ri);
        const predicted = landingZone(spec, V_DESIGN, { downGrade: fr.downGrade })[1] - spec.distance;
        const gap = rampGap(spec);
        const straight: Launch = { factor: 1, lateral: 0, yaw: 0, steer: true, approach: APPROACH };
        // the side toward the road centre (the other wheels then stay on the road)
        const inward = spec.lateral > 0 ? -1 : 1;
        for (const cls of CAR_CLASSES) {
          const car = carOf(cls);
          guard(`ramps: ${tag} ${cls} design speed`, (r) => {
            const x = launch(session, d, car, fr, box, straight);
            log(
              `  ${tag} ${cls}: lip ${(x.lipSpeed * 3.6).toFixed(1)} km/h, air ${x.airTime.toFixed(2)} s, landed ${x.landedAt.toFixed(1)} m (predicted ${predicted.toFixed(1)}), ` +
                `minUpY ${x.minUpY.toFixed(3)}, off-road at touchdown ${x.offRoadAtTouchdown}, hp -${x.hpLoss.toFixed(2)}, parts +${x.partGain.toFixed(1)}, box ${box < 0 ? "n/a" : x.boxTaken ? "taken" : "MISSED"}`,
            );
            r.range("take-off speed / design speed", x.lipSpeed / V_DESIGN, 0.95, 1.05);
            r.range("air time (s)", x.airTime, spec.kind === "table" ? 0.2 : 0.5, 2);
            r.range("landing distance from the lip / landingZone prediction", x.landedAt / predicted, 0.8, 1.25);
            r.range("min upY over the run", x.minUpY, 0.9, 1);
            r.range("min upY over the last second", x.minUpYEnd, 0.98, 1);
            r.range("wheels off the road at touchdown (+0.25 s)", x.offRoadAtTouchdown, 0, 0);
            r.range("hp lost", x.hpLoss, 0, 0);
            r.range("part damage gained", x.partGain, 0, 0);
            r.ok("not wrecked", !x.wrecked);
            if (box >= 0) {
              r.ok("air box collected (box inactive)", x.boxTaken);
              r.ok("air box collected (loadout changed)", x.gotItem);
            }
          });
          guard(`ramps: ${tag} ${cls} slow, fast and off-centre`, (r) => {
            const cases: [string, Launch][] = [
              ["60% design speed", { ...straight, factor: 0.6 }],
              ["1.3x design speed", { ...straight, factor: 1.3 }],
              ["half the car over the inner edge", { ...straight, lateral: (inward * spec.width) / 2 }],
              ["half the car over the outer edge", { ...straight, lateral: (-inward * spec.width) / 2 }],
              ["5 deg angle, hands off", { ...straight, yaw: inward * 5 * DEG, steer: false, approach: 25 }],
            ];
            for (const [name, ln] of cases) {
              const x = launch(session, d, car, fr, -1, ln);
              log(
                `  ${tag} ${cls} ${name}: lip ${(x.lipSpeed * 3.6).toFixed(1)} km/h, air ${x.airTime.toFixed(2)} s, landed ${x.landedAt.toFixed(1)} m, ` +
                  `minUpY ${x.minUpY.toFixed(3)}, end upY ${x.minUpYEnd.toFixed(3)}, hp -${x.hpLoss.toFixed(2)}, parts +${x.partGain.toFixed(1)}` +
                  `${x.hpLoss > 0 ? ` (first hit ${x.hitT.toFixed(2)} s after the lip, ${x.hitA.toFixed(1)} m past it; off-road at touchdown ${x.offRoadAtTouchdown})` : ""}` +
                  `${x.maxWater > 0 ? ` water ${x.maxWater.toFixed(2)} m` : ""}, end ${x.endA.toFixed(1)} m / lateral ${x.endLateral.toFixed(1)}${x.wrecked ? " WRECKED" : ""}`,
              );
              if (gap && ln.factor < 1) {
                // a drawbridge leaf: too slow is meant to end in the canal (water damage, then a wreck and respawn)
                log(`    -> ${x.maxWater > 0 ? "in the canal" : "cleared the canal"}${x.wrecked ? " (wrecked)" : ""}`);
                r.ok(
                  `${name}: in the water or not wrecked`,
                  x.maxWater > 0 || !x.wrecked,
                  x.maxWater > 0 ? `water ${x.maxWater.toFixed(2)} m` : `wrecked ${x.wrecked}`,
                );
                continue;
              }
              if (gap && name === "half the car over the outer edge") {
                // a drawbridge leaf's outer edge: half the car hangs over the gap's side, where the leaf (Canal
                // Quarter: 1 m) leaves little road before the quay barrier: the car may land with its outer wheels on
                // the barrier (tilted) or drop into the canal, but it never wrecks (on the barrier or the divider)
                const landed = !Number.isNaN(x.landedAt) && x.landedAt > gap.to - gap.from;
                log(
                  `    -> ${x.maxWater > 0 ? "in the canal" : landed ? "landed past the gap" : "short of the far bank"}, end upY ${x.minUpYEnd.toFixed(3)}`,
                );
                r.ok(
                  `${name}: landed past the gap or in the water`,
                  landed || x.maxWater > 0,
                  `landed ${x.landedAt.toFixed(1)} m, water ${x.maxWater.toFixed(2)} m`,
                );
                r.ok(`${name}: not wrecked`, !x.wrecked);
                continue;
              }
              r.ok(`${name}: not wrecked`, !x.wrecked);
              r.range(`${name}: min upY over the last second`, x.minUpYEnd, 0.9, 1);
            }
          });
        }
        guard(`ramps: ${tag} repeat after reset`, (r) => {
          // reset() is not bit-exact (Havok contact state, see the `determinism` scenario): the same launch after a
          // reset lands within millimetres; bit-identical runs are checked on fresh sessions (`<map> determinism`)
          const car = carOf("striker");
          const a = launch(session, d, car, fr, box, straight);
          const b = launch(session, d, car, fr, box, straight);
          const pa = (JSON.parse(a.hash) as number[][])[0]!;
          const pb = (JSON.parse(b.hash) as number[][])[0]!;
          r.range(
            "same design launch twice: final position difference (m)",
            Math.hypot(pa[0]! - pb[0]!, pa[1]! - pb[1]!, pa[2]! - pb[2]!),
            0,
            0.01,
          );
          r.range("same design launch twice: hp difference", Math.abs(a.hpLoss - b.hpLoss), 0, 0);
        });
        if (box >= 0) {
          guard(`ramps: ${tag} air box not collected from the road`, (r) => {
            const boxPos = d.snapshot().pickups[box]!.pos;
            const bl = local(fr, boxPos);
            log(
              `  ${tag} air box: ${bl.a.toFixed(1)} m past the lip, ${(boxPos[1] - session.track.heightAt(boxPos[0], boxPos[2])).toFixed(2)} m above the road`,
            );
            for (const cls of CAR_CLASSES) {
              const car = carOf(cls);
              // on the ramp's lateral, starting just past the lip: right under the box on the road
              const under = launch(
                session,
                d,
                car,
                fr,
                box,
                { factor: 1, lateral: 0, yaw: 0, steer: false, approach: -(spec.length + 2) },
                2,
              );
              r.ok(`${cls} under the box: not collected`, !under.boxTaken);
              // a drawbridge leaf: past its lip there is no deck under the box (the car drops into the canal)
              if (!gap) r.range(`${cls} under the box: never airborne (s)`, under.airTime, 0, 0.2);
              // alongside the ramp on the road side, past it and the box at design speed
              const side = launch(
                session,
                d,
                car,
                fr,
                box,
                { ...{ factor: 1, yaw: 0, steer: true, approach: APPROACH }, lateral: inward * (spec.width / 2 + 2) },
                2,
              );
              r.ok(`${cls} alongside the ramp: not collected`, !side.boxTaken);
              r.range(`${cls} alongside the ramp: never airborne (s)`, side.airTime, 0, 0.2);
            }
          });
        }
        if (gap) {
          for (const cls of CAR_CLASSES) {
            guard(`ramps: ${tag} ${cls} drawbridge: too slow ends in the canal, the deck half crosses dry`, (r) => {
              const car = carOf(cls);
              // 60% of the design speed on the leaf's centre line: falls short of the far bank, into the water
              const slow = launch(
                session,
                d,
                car,
                fr,
                -1,
                { factor: 0.6, lateral: 0, yaw: 0, steer: true, approach: APPROACH },
                4,
              );
              log(
                `  ${tag} ${cls} drawbridge 60%: lip ${(slow.lipSpeed * 3.6).toFixed(1)} km/h, landed ${slow.landedAt.toFixed(1)} m, water ${slow.maxWater.toFixed(2)} m, ` +
                  `hp -${slow.hpLoss.toFixed(1)}${slow.wrecked ? " WRECKED" : ""}`,
              );
              r.range("60%: lands short of the gap's far end (m past the lip)", slow.landedAt, 0, gap.to - gap.from);
              r.range("60%: water depth reached (m)", slow.maxWater, TUNING.damage.water.damageDepth, 10);
              r.ok("60%: water damage taken", slow.hpLoss > 0, slow.hpLoss.toFixed(1), "> 0");
              // the deck half at speed: 3 m from the leaf's inner edge on the deck side (clear of the divider wall)
              const lat = gap.inner - gap.side * 3 - spec.lateral;
              const deck = launch(
                session,
                d,
                car,
                fr,
                -1,
                { factor: 1, lateral: lat, yaw: 0, steer: true, approach: APPROACH },
                3,
              );
              log(
                `  ${tag} ${cls} drawbridge deck half: ${(deck.lipSpeed * 3.6).toFixed(1)} km/h, air ${deck.airTime.toFixed(2)} s, water ${deck.maxWater.toFixed(2)} m, ` +
                  `hp -${deck.hpLoss.toFixed(2)}, end ${deck.endA.toFixed(1)} m / lateral ${deck.endLateral.toFixed(1)}`,
              );
              r.range("deck half: never airborne (s)", deck.airTime, 0, 0.2);
              r.range("deck half: water depth (m)", deck.maxWater, 0, 0);
              r.range("deck half: hp lost", deck.hpLoss, 0, 0);
              r.range("deck half: part damage gained", deck.partGain, 0, 0);
              r.ok(
                "deck half: past the gap's far end",
                deck.endA > gap.to - gap.from + 20,
                `${deck.endA.toFixed(1)} m`,
                `> ${(gap.to - gap.from + 20).toFixed(0)} m`,
              );
            });
          }
        }
      });
    } finally {
      session.dispose();
    }
  }
  return results;
}
