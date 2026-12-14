// Handling scenarios ("handling: ..."): the controllable powerslide and the grip feel, per car class.
// Headless only (npm run sim, filter "handling"). One RaceSession per class on the test oval's open infield.
// Owned by the lead: implementers must NOT edit this file to make a check pass. If a check looks wrong, report it.
//
// Conventions: steer +1 = right; slip angle beta = heading - velocity direction (CarSnapshot.slipAngle), so a drift to
// the right has beta > 0 and yaw rate > 0. "side" = the drift's side (+1 right, -1 left); beta * side > 0 = nose inside.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsShapeBox } from "@babylonjs/core/Physics/v2/physicsShape";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { markSurfaceBody } from "../track/RoadSurface";
import { CollisionGroup } from "../types";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { DebugApi, DebugSnapshot, InputState } from "../types";
import { CAR_CLASSES, resolveCarSpec } from "../vehicle/CarClass";
import { impactDv } from "../vehicle/Damage";
import type { DamagePart } from "../vehicle/Damage";
import type { Check, ScenarioResult } from "./scenarios";

const T = TUNING;
const DT = T.sim.fixedDt;
const DEG = Math.PI / 180;
const R = T.track.turnRadius;
const HW = T.track.halfWidth;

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

/** One sample per tick. beta / yaw / velDir in rad, speed in km/h, t in s since the run's start. */
interface Sample {
  t: number;
  beta: number;
  yaw: number;
  heading: number;
  velDir: number;
  kmh: number;
  upY: number;
  grounded: number;
  offRoadWheels: number;
  drifting: boolean;
}

/** A timed input change: from `t` seconds on, `input` (merged over the previous one). */
type Step = { t: number; input: Partial<InputState> };

const wrap = (a: number): number => {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
};

function sample(s: DebugSnapshot, t: number): Sample {
  const p = s.player;
  return {
    t,
    beta: p.slipAngle,
    yaw: p.yawRate,
    heading: p.heading,
    velDir: wrap(p.heading - p.slipAngle),
    kmh: p.speedKmh,
    upY: p.upY,
    grounded: p.wheelsGrounded,
    offRoadWheels: p.wheelsOffRoad,
    drifting: p.drifting,
  };
}

interface Start {
  x: number;
  z: number;
  heading: number;
  kmh: number;
  damage?: { part: DamagePart; pct: number };
}

/** Resets, places the car, plays `steps` for `secs`; `at` runs once at its time (e.g. to give a boost). */
function drive(d: DebugApi, start: Start, steps: Step[], secs: number, at?: { t: number; fn: () => void }): Sample[] {
  d.reset();
  if (start.damage) d.setDamage(start.damage.part, start.damage.pct);
  d.teleport(start.x, start.z, start.heading, start.kmh / 3.6);
  let input: Partial<InputState> = {};
  let si = 0;
  let fired = false;
  const out: Sample[] = [];
  const n = Math.round(secs / DT);
  for (let i = 0; i < n; i++) {
    const t = i * DT;
    while (si < steps.length && steps[si]!.t <= t + 1e-9) input = { ...input, ...steps[si++]!.input };
    if (at && !fired && at.t <= t + 1e-9) {
      at.fn();
      fired = true;
    }
    d.setInput(input);
    out.push(sample(d.advance(DT), (i + 1) * DT));
  }
  d.setInput(null);
  return out;
}

const within = (xs: Sample[], t0: number, t1: number): Sample[] =>
  xs.filter((s) => s.t > t0 - 1e-9 && s.t <= t1 + 1e-9);
const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const maxOf = (xs: number[]): number => xs.reduce((a, b) => Math.max(a, b), -Infinity);
const minOf = (xs: number[]): number => xs.reduce((a, b) => Math.min(a, b), Infinity);
const at = (xs: Sample[], t: number): Sample =>
  xs.reduce((best, s) => (Math.abs(s.t - t) < Math.abs(best.t - t) ? s : best));
/** Total change of the velocity direction over the run (unwrapped), rad. */
const velTurn = (xs: Sample[]): number => {
  let sum = 0;
  for (let i = 1; i < xs.length; i++) sum += wrap(xs[i]!.velDir - xs[i - 1]!.velDir);
  return sum;
};
const headingTurn = (xs: Sample[]): number => {
  let sum = 0;
  for (let i = 1; i < xs.length; i++) sum += wrap(xs[i]!.heading - xs[i - 1]!.heading);
  return sum;
};
const deg = (rad: number): number => rad / DEG;

const SLIP_CAP_DEG = 55;
const SPEEDS = [70, 100, 140];

// Right-hand drifts start on the infield's left and drive +Z; the circle stays on the asphalt infield.
const rightStart = (kmh: number): Start => ({ x: -40, z: -110, heading: 0, kmh });
// Grass: outside the oval's right straight driving -Z (heading PI); a right turn from there curves back toward the track.
const grassStart = (kmh: number): Start => ({ x: R + HW + 37, z: 40, heading: Math.PI, kmh });

const FULL: Partial<InputState> = { throttle: 1, steer: 1, drift: true };
const RELEASE: Partial<InputState> = { throttle: 1, steer: 0, drift: false };

export const HANDLING_SCENARIO_NAMES = CAR_CLASSES.flatMap((c) => [
  `handling: ${c} drift entry and hold`,
  `handling: ${c} drift modulation and counter-steer`,
  `handling: ${c} drift exit`,
  `handling: ${c} drift release steer held`,
  `handling: ${c} drift edge cases`,
  `handling: ${c} drift damage, grass and boost`,
  `handling: ${c} grip feel`,
  `handling: ${c} air control`,
  `handling: ${c} ice`,
  `handling: ${c} wet`,
]);

/** A flat slab of ice (an ICE-group body marked as the ice surface) over the test oval's infield, 3 cm above the ground:
 *  the handling checks need open ice, and the road's ice lane is a 20 m ribbon. Returns the remover. */
function addIceSlab(scene: Scene, kind: "ice" | "wet" | "puddle" = "ice"): () => void {
  const top = 0.03;
  const node = new TransformNode("testIceSlab", scene);
  node.position.set(0, top - 0.5, 0);
  const body = new PhysicsBody(node, PhysicsMotionType.STATIC, false, scene);
  const shape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(103, 1, 300), scene);
  shape.material = { friction: kind === "ice" ? T.track.build.iceFriction : 1, restitution: 0 };
  shape.filterMembershipMask = kind === "ice" ? CollisionGroup.ICE : CollisionGroup.GROUND;
  shape.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE | CollisionGroup.PROP;
  body.shape = shape;
  markSurfaceBody(body, kind);
  return () => {
    body.dispose();
    shape.dispose();
    node.dispose();
  };
}

/** Distance (m) a car braking at full pedal covers from `kmh` until it is below 2 km/h (straight, from the start of `drive`). */
function brakeDistance(xs: Sample[]): number {
  let dist = 0;
  let prev = xs[0]!.t;
  for (const s of xs) {
    if (s.kmh < 2) break;
    dist += (s.kmh / 3.6) * (s.t - prev);
    prev = s.t;
  }
  return dist;
}

/** Mean lateral acceleration (in g) over a window: speed x yaw rate. */
const lateralG = (xs: Sample[]): number => mean(xs.map((s) => Math.abs(s.yaw) * (s.kmh / 3.6))) / 9.81;

/** One airborne run: pose and speed at the start, then per tick until `secs`. Angles in degrees. */
interface AirRun {
  /** Pitch / roll (deg) at the first tick with a wheel grounded; NaN if it never landed. */
  pitchTd: number;
  rollTd: number;
  /** Seconds from the first grounded wheel to all four grounded (99 = never). */
  allFourAfter: number;
  /** Seconds in the air before the touchdown. */
  flight: number;
  /** Heading change (rad) and max |yaw rate| (rad/s) while airborne. */
  yawTurn: number;
  maxAirYaw: number;
  /** Horizontal speed (m/s) at launch and on the last tick in the air (before the wheels can drive). */
  v0: number;
  vTd: number;
  /** Largest per-tick crash dv (Damage.impactDv) from touchdown to 0.5 s after it, and HP lost over the run. */
  landingDv: number;
  hpLoss: number;
  upYEnd: number;
  minUpYAfter: number;
}

/**
 * Puts the car `height` m above its resting pose on the flat infield, heading +Z, nose `pitchDeg` up (+) / down (-),
 * rolled `rollDeg`, moving `fwd` m/s along the heading and `vy` m/s up; then plays `input` for `secs`.
 */
function airRun(
  d: DebugApi,
  height: number,
  pitchDeg: number,
  rollDeg: number,
  fwd: number,
  vy: number,
  input: Partial<InputState>,
  secs: number,
): AirRun {
  d.reset();
  d.teleport(-40, -110, 0, 0);
  d.advance(DT);
  const st = d.carState(0);
  const p = pitchDeg * DEG;
  const rl = rollDeg * DEG;
  const f = new Vector3(0, Math.sin(p), Math.cos(p));
  const r0 = new Vector3(1, 0, 0);
  const u0 = Vector3.Cross(f, r0);
  const right = r0.scale(Math.cos(rl)).add(u0.scale(Math.sin(rl)));
  const up = u0.scale(Math.cos(rl)).subtract(r0.scale(Math.sin(rl)));
  const q = Quaternion.RotationQuaternionFromAxis(right, up, f);
  d.setCarState(0, {
    ...st,
    pos: [st.pos[0], st.pos[1] + height, st.pos[2]],
    rot: [q.x, q.y, q.z, q.w],
    linVel: [0, vy, fwd],
    angVel: [0, 0, 0],
    prevVel: [0, vy, fwd],
  });
  const hp0 = d.snapshot().player.health;
  const pose = (): { pitch: number; roll: number } => {
    const s = d.carState(0);
    const qq = new Quaternion(s.rot[0], s.rot[1], s.rot[2], s.rot[3]);
    const fw = Vector3.Forward().rotateByQuaternionToRef(qq, new Vector3());
    const rt = Vector3.Right().rotateByQuaternionToRef(qq, new Vector3());
    return {
      pitch: deg(Math.asin(Math.max(-1, Math.min(1, fw.y)))),
      roll: deg(Math.asin(Math.max(-1, Math.min(1, rt.y)))),
    };
  };
  d.setInput(input);
  const out: AirRun = {
    pitchTd: NaN,
    rollTd: NaN,
    allFourAfter: 99,
    flight: 0,
    yawTurn: 0,
    maxAirYaw: 0,
    v0: Math.abs(fwd),
    vTd: 0,
    landingDv: 0,
    hpLoss: 0,
    upYEnd: 0,
    minUpYAfter: 1,
  };
  let tdT = -1;
  let prevHeading = d.snapshot().player.heading;
  let prevVel = new Vector3(0, vy, fwd);
  const n = Math.round(secs / DT);
  for (let i = 0; i < n; i++) {
    const s = d.advance(DT).player;
    const t = (i + 1) * DT;
    const lv = d.carState(0).linVel;
    const vel = new Vector3(lv[0], lv[1], lv[2]);
    const dv = impactDv(prevVel, vel, new Vector3());
    prevVel = vel;
    if (tdT < 0) {
      if (s.wheelsGrounded > 0) {
        tdT = t;
        const ps = pose();
        out.pitchTd = ps.pitch;
        out.rollTd = ps.roll;
        out.flight = t;
      } else {
        out.vTd = Math.hypot(lv[0], lv[2]);
        out.yawTurn += wrap(s.heading - prevHeading);
        out.maxAirYaw = Math.max(out.maxAirYaw, Math.abs(s.yawRate));
      }
    }
    if (tdT >= 0) {
      if (t <= tdT + 0.5) out.landingDv = Math.max(out.landingDv, dv);
      if (out.allFourAfter === 99 && s.wheelsGrounded === 4) out.allFourAfter = t - tdT;
      out.minUpYAfter = Math.min(out.minUpYAfter, s.upY);
    }
    prevHeading = s.heading;
    out.upYEnd = s.upY;
    out.hpLoss = hp0 - s.health;
  }
  d.setInput(null);
  return out;
}

export async function runHandlingScenarios(ctx: Ctx, filter?: string, verbose = false): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  if (!HANDLING_SCENARIO_NAMES.some(want)) return [];
  const results: ScenarioResult[] = [];
  const log = (msg: string): void => {
    if (verbose) console.log(msg);
  };

  for (const cls of CAR_CLASSES) {
    const names = HANDLING_SCENARIO_NAMES.filter((n) => n.startsWith(`handling: ${cls} `) && want(n));
    if (names.length === 0) continue;
    const session = await RaceSession.create({
      engine: ctx.engine,
      map: getMap("test-oval")!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      racers: [{ name: "H", control: "external", carClass: cls }],
    });
    const d = session.debug;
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

    // H1 entry, H2 hold, H3 momentum: per speed
    guard(`handling: ${cls} drift entry and hold`, (r) => {
      for (const kmh of SPEEDS) {
        const grip = drive(d, rightStart(kmh), [{ t: 0, input: { throttle: 1, steer: 1 } }], 2.5);
        const drift = drive(d, rightStart(kmh), [{ t: 0, input: FULL }], 2.5);
        const coast = drive(d, rightStart(kmh), [{ t: 0, input: { throttle: 0, steer: 1, drift: true } }], 2.5);
        const gripYaw = mean(within(grip, 0.3, 0.6).map((s) => s.yaw));
        const full = resolveCarSpec(cls).driftSlipFull;
        const build = within(drift, 0, 1.5);
        const b06 = deg(at(drift, 0.6).beta);
        const b15 = deg(at(drift, 1.5).beta);
        const maxBeta = maxOf(drift.map((s) => Math.abs(deg(s.beta))));
        // largest drop of beta while the slip builds (full steer held: it must only open, never wobble back)
        let peak = -Infinity;
        let drop = 0;
        for (const s of build) {
          peak = Math.max(peak, deg(s.beta));
          drop = Math.max(drop, peak - deg(s.beta));
        }
        const v0 = kmh;
        const vEnd = drift[drift.length - 1]!.kmh;
        log(
          `  ${cls} ${kmh}: gripYaw ${gripYaw.toFixed(2)} peakYaw1.2 ${maxOf(within(drift, 0, 1.2).map((s) => s.yaw)).toFixed(2)} ` +
            `beta@0.6 ${b06.toFixed(1)} @1.5 ${b15.toFixed(1)} max ${maxBeta.toFixed(1)} (full ${full}) v ${vEnd.toFixed(0)} ` +
            `coast ${coast[coast.length - 1]!.kmh.toFixed(0)} velTurn ${deg(velTurn(drift)).toFixed(0)} grip ${deg(velTurn(grip)).toFixed(0)}`,
        );
        // H1: the nose comes round gradually (no snap to the angle) but clearly faster than a grip turn
        r.ok(
          `${kmh} km/h: drifting flag on`,
          drift.some((s) => s.drifting),
        );
        r.range(`${kmh} km/h H1: beta at 0.6 s (deg, gradual)`, b06, 6, 25);
        r.range(
          `${kmh} km/h H1: peak yaw in 1.2 s / grip-turn yaw`,
          maxOf(within(drift, 0, 1.2).map((s) => s.yaw)) / Math.max(gripYaw, 0.05),
          1.1,
          10,
        );
        // H2: holding the steer keeps it rotating, up to the class's full-steer angle, never past the cap
        r.range(`${kmh} km/h H2: beta still opening, 0.6 -> 1.5 s (deg)`, b15 - b06, 8, 90);
        r.range(`${kmh} km/h H2: largest beta drop while building (deg)`, drop, 0, 1.5);
        r.range(`${kmh} km/h H2: max |beta| - driftSlipFull (deg)`, maxBeta - full, -8, 5);
        r.range(`${kmh} km/h H2: max |beta| (deg)`, maxBeta, 0, SLIP_CAP_DEG);
        r.range(`${kmh} km/h H2: min upY`, minOf(drift.map((s) => s.upY)), 0.9, 1);
        r.range(
          `${kmh} km/h H2: min wheels grounded (hold)`,
          minOf(within(drift, 1.0, 2.5).map((s) => s.grounded)),
          3,
          4,
        );
        // H3: the throttle carries the slide; sliding friction costs speed (lifting off bleeds it); the path still turns
        r.range(`${kmh} km/h H3: speed kept, throttle (ratio)`, vEnd / v0, 0.85, 1.6);
        r.range(`${kmh} km/h H3: speed kept, coasting (ratio)`, coast[coast.length - 1]!.kmh / v0, 0.15, 0.85);
        r.range(
          `${kmh} km/h H3: drift speed / grip-turn speed after 2.5 s`,
          vEnd / grip[grip.length - 1]!.kmh,
          0.5,
          1.1,
        );
        r.range(`${kmh} km/h H3: path turn / grip path turn`, velTurn(drift) / Math.max(velTurn(grip), 0.01), 0.75, 10);
      }
    });

    // H4 modulation, H5 counter response, H12 side switch (100 km/h): enter with full steer, then change the steer
    guard(`handling: ${cls} drift modulation and counter-steer`, (r) => {
      const st = rightStart(100);
      const after = (steer: number, secs = 2.5) =>
        drive(
          d,
          st,
          [
            { t: 0, input: FULL },
            { t: 0.8, input: { steer } },
          ],
          secs,
        );
      const full = after(1);
      const neutral = after(0);
      const counter = after(-1);
      const bFull = mean(within(full, 1.8, 2.5).map((s) => deg(s.beta)));
      const bNeutral = mean(within(neutral, 1.8, 2.5).map((s) => deg(s.beta)));
      const c06 = within(counter, 0.8, 1.4);
      const bCounter06 = deg(at(counter, 1.4).beta);
      log(
        `  ${cls}: beta full ${bFull.toFixed(1)} neutral ${bNeutral.toFixed(1)} counter@0.6s ${bCounter06.toFixed(1)}`,
      );
      r.range("H4: beta(full) - beta(neutral) (deg)", bFull - bNeutral, 8, 90);
      r.range(
        "H3: speed kept at the full-steer angle / at the neutral angle (deeper slide, more friction)",
        full[full.length - 1]!.kmh / Math.max(neutral[neutral.length - 1]!.kmh, 1),
        0,
        0.99,
      );
      r.range("H4: beta(neutral) - beta(counter, 0.6 s) (deg)", bNeutral - bCounter06, 8, 90);
      r.range("H4: min beta*side over 0.6 s of counter-steer (deg)", minOf(c06.map((s) => deg(s.beta))), 2, 90);
      // H5: from the steady state (1.5 s of full steer), full counter-steer
      const steady = drive(
        d,
        st,
        [
          { t: 0, input: FULL },
          { t: 1.5, input: { steer: -1 } },
        ],
        2.5,
      );
      const b0 = deg(at(steady, 1.5).beta);
      r.range(
        "H5: beta*side 0.7 s into counter-steer / beta before",
        deg(at(steady, 2.2).beta) / Math.max(b0, 1),
        -1,
        0.5,
      );
      r.range(
        "H5: min yaw*side in the first 0.6 s of counter-steer (rad/s)",
        minOf(within(steady, 1.5, 2.1).map((s) => s.yaw)),
        -0.5,
        10,
      );
      // H12: hold the opposite steer: the drift swaps sides without spinning
      const swap = drive(
        d,
        { ...st, x: 0 },
        [
          { t: 0, input: FULL },
          { t: 1.0, input: { steer: -1 } },
        ],
        2.6,
      );
      log(
        `  ${cls}: swap beta@1.0 ${deg(at(swap, 1).beta).toFixed(1)} end ${deg(swap[swap.length - 1]!.beta).toFixed(1)}`,
      );
      r.range(
        "H12: beta at the end of the swap (deg, new side < 0)",
        deg(minOf(within(swap, 2.4, 2.6).map((s) => s.beta))),
        -90,
        -12,
      );
      r.range("H12: max |beta| through the swap (deg)", maxOf(swap.map((s) => Math.abs(deg(s.beta)))), 0, SLIP_CAP_DEG);
      r.range("H12: min upY", minOf(swap.map((s) => s.upY)), 0.9, 1);
    });

    // H6 exit: release button and steer at the steady state
    guard(`handling: ${cls} drift exit`, (r) => {
      for (const kmh of [70, 100]) {
        const x = drive(
          d,
          rightStart(kmh),
          [
            { t: 0, input: FULL },
            { t: 1.5, input: RELEASE },
          ],
          2.6,
        );
        const post = within(x, 1.5, 2.6);
        const vRel = at(x, 1.5).kmh;
        const settle = post.find((s) => Math.abs(deg(s.beta)) < 3);
        log(
          `  ${cls} ${kmh}: exit beta@rel ${deg(at(x, 1.5).beta).toFixed(1)} settle ${settle ? (settle.t - 1.5).toFixed(2) : "never"} s`,
        );
        r.range(`${kmh} km/h H6: time to |beta| < 3 deg (s)`, settle ? settle.t - 1.5 : 99, 0, 0.8);
        r.range(`${kmh} km/h H6: max opposite beta (deg)`, maxOf(post.map((s) => -deg(s.beta))), -90, 4);
        r.range(`${kmh} km/h H6: max opposite yaw (rad/s)`, maxOf(post.map((s) => -s.yaw)), -10, 0.4);
        r.range(`${kmh} km/h H6: speed 0.5 s after release / at release`, at(x, 2.0).kmh / vRel, 0.97, 2);
        r.ok(`${kmh} km/h H6: drifting flag off 0.5 s after release`, !at(x, 2.0).drifting);
      }
    });

    // H6b regrip: release the button with the steer still held into the turn; the nose keeps rotating into it
    // (slower, onto the grip yaw rate), no swing back; and a quick second press re-enters the same side
    guard(`handling: ${cls} drift release steer held`, (r) => {
      for (const kmh of [70, 100]) {
        const x = drive(
          d,
          rightStart(kmh),
          [
            { t: 0, input: FULL },
            { t: 1.5, input: { throttle: 1, steer: 1, drift: false } },
          ],
          3.0,
        );
        const post = within(x, 1.5, 3.0);
        const first = within(x, 1.5, 2.5);
        const last = within(x, 2.7, 3.0);
        const meanLast = mean(last.map((s) => s.yaw));
        // yaw acceleration between samples 1/12 s apart
        let maxAcc = 0;
        const step = 5;
        for (let i = step; i < post.length; i += 1)
          maxAcc = Math.max(maxAcc, Math.abs(post[i]!.yaw - post[i - step]!.yaw) / (step * DT));
        const settle = post.find((s) => Math.abs(deg(s.beta)) < 3);
        log(
          `  ${cls} ${kmh}: steer-held release yaw@rel ${at(x, 1.5).yaw.toFixed(2)} min ${minOf(first.map((s) => s.yaw)).toFixed(2)} end ${meanLast.toFixed(2)} ` +
            `maxAcc ${maxAcc.toFixed(1)} settle ${settle ? (settle.t - 1.5).toFixed(2) : "never"} s`,
        );
        r.range(
          `${kmh} km/h H6b: min yaw*side over 1 s after release (rad/s)`,
          minOf(first.map((s) => s.yaw)),
          0.1,
          10,
        );
        r.range(
          `${kmh} km/h H6b: min yaw after release / mean yaw of the last 0.3 s`,
          minOf(post.map((s) => s.yaw)) / Math.max(meanLast, 1e-3),
          0.8,
          10,
        );
        r.range(`${kmh} km/h H6b: max |d yaw/dt| after release (rad/s^2)`, maxAcc, 0, 4);
        r.range(`${kmh} km/h H6b: time to |beta| < 3 deg (s)`, settle ? settle.t - 1.5 : 99, 0, 1.0);
        r.ok(`${kmh} km/h H6b: drifting flag off 0.6 s after release`, !at(x, 2.1).drifting);
        r.range(`${kmh} km/h H6b: max opposite beta (deg)`, maxOf(post.map((s) => -deg(s.beta))), -90, 4);
      }
      // re-entry: release for 0.15 s, press again
      for (const kmh of [70, 100]) {
        const x = drive(
          d,
          rightStart(kmh),
          [
            { t: 0, input: FULL },
            { t: 1.5, input: { throttle: 1, steer: 1, drift: false } },
            { t: 1.65, input: { drift: true } },
          ],
          3.0,
        );
        const again = within(x, 1.65, 1.75);
        r.ok(
          `${kmh} km/h H6c: drifting again within 0.1 s of the second press`,
          again.some((s) => s.drifting),
        );
        const end = within(x, 2.5, 3.0);
        r.ok(
          `${kmh} km/h H6c: still drifting, same side`,
          end.every((s) => s.drifting) && mean(end.map((s) => s.beta)) > 0,
        );
        r.range(`${kmh} km/h H6c: min upY`, minOf(x.map((s) => s.upY)), 0.9, 1);
        r.range(`${kmh} km/h H6c: max |beta| (deg)`, maxOf(x.map((s) => Math.abs(deg(s.beta)))), 0, SLIP_CAP_DEG);
      }
    });

    // H7 straight tap, H8 low speed, H13 determinism and state round trip
    guard(`handling: ${cls} drift edge cases`, (r) => {
      const tap = drive(d, rightStart(100), [{ t: 0, input: { throttle: 1, steer: 0, drift: true } }], 1);
      r.range("H7: heading change, drift held with no steer (deg)", Math.abs(deg(headingTurn(tap))), 0, 2);
      r.range("H7: speed kept (ratio)", tap[tap.length - 1]!.kmh / 100, 0.97, 2);
      const low = drive(d, rightStart(25), [{ t: 0, input: { throttle: 0, steer: 1, drift: true } }], 1.5);
      const lowGrip = drive(d, rightStart(25), [{ t: 0, input: { throttle: 0, steer: 1 } }], 1.5);
      r.ok("H8: never drifting at 25 km/h", !low.some((s) => s.drifting));
      r.range(
        "H8: max |beta| with drift held - without (deg)",
        maxOf(low.map((s) => Math.abs(deg(s.beta)))) - maxOf(lowGrip.map((s) => Math.abs(deg(s.beta)))),
        -90,
        1,
      );
      const a = drive(
        d,
        rightStart(100),
        [
          { t: 0, input: FULL },
          { t: 1.2, input: { steer: -0.4 } },
        ],
        2,
      );
      const b = drive(
        d,
        rightStart(100),
        [
          { t: 0, input: FULL },
          { t: 1.2, input: { steer: -0.4 } },
        ],
        2,
      );
      const la = a[a.length - 1]!;
      const lb = b[b.length - 1]!;
      r.range("H13: same run twice, heading difference (rad)", Math.abs(wrap(la.heading - lb.heading)), 0, 1e-6);
      r.range("H13: same run twice, beta difference (rad)", Math.abs(la.beta - lb.beta), 0, 1e-6);
      // round trip: save mid-drift, run on; restore, run on with the same input; the two must match
      drive(d, rightStart(100), [{ t: 0, input: FULL }], 0.9);
      d.setInput(FULL);
      const saved = d.carState(0);
      const run1 = d.advance(0.5);
      d.setCarState(0, saved);
      d.setInput(FULL);
      const run2 = d.advance(0.5);
      d.setInput(null);
      const dp = Math.hypot(
        run1.player.pos[0] - run2.player.pos[0],
        run1.player.pos[1] - run2.player.pos[1],
        run1.player.pos[2] - run2.player.pos[2],
      );
      r.range("H13: getState/setState mid-drift, position difference after 0.5 s (m)", dp, 0, 1e-4);
    });

    // H9 grass, H10 damage, H11 boost
    guard(`handling: ${cls} drift damage, grass and boost`, (r) => {
      const asphalt = drive(
        d,
        rightStart(90),
        [
          { t: 0, input: FULL },
          { t: 1.5, input: RELEASE },
        ],
        2.6,
      );
      const grass = drive(
        d,
        grassStart(90),
        [
          { t: 0, input: FULL },
          { t: 1.5, input: RELEASE },
        ],
        2.6,
      );
      const gHold = within(grass, 0, 1.5);
      const gPost = within(grass, 1.5, 2.6);
      log(
        `  ${cls}: grass offroad share ${mean(gHold.map((s) => (s.offRoadWheels >= 3 ? 1 : 0))).toFixed(2)} max beta ${maxOf(grass.map((s) => Math.abs(deg(s.beta)))).toFixed(1)} v ${at(grass, 1.5).kmh.toFixed(0)} vs ${at(asphalt, 1.5).kmh.toFixed(0)}`,
      );
      r.range(
        "H9: share of the hold with 3+ wheels off-road",
        mean(gHold.map((s) => (s.offRoadWheels >= 3 ? 1 : 0))),
        0.8,
        1,
      );
      r.ok(
        "H9: drifting on grass",
        gHold.some((s) => s.drifting),
      );
      r.range("H9: max |beta| on grass (deg)", maxOf(grass.map((s) => Math.abs(deg(s.beta)))), 0, SLIP_CAP_DEG);
      r.range("H9: max opposite beta after release (deg)", maxOf(gPost.map((s) => -deg(s.beta))), -90, 5);
      r.range(
        "H9: speed at release, grass / asphalt",
        at(grass, 1.5).kmh / Math.max(at(asphalt, 1.5).kmh, 1),
        0,
        0.999,
      );
      r.range("H9: min upY on grass", minOf(grass.map((s) => s.upY)), 0.9, 1);
      const parts: { part: DamagePart; pct: number }[] = [
        { part: "rear", pct: 100 },
        { part: "rl", pct: 100 },
        { part: "fl", pct: 100 },
        { part: "front", pct: 100 },
        { part: "engine", pct: 80 },
      ];
      for (const dm of parts) {
        const x = drive(
          d,
          { ...rightStart(100), damage: dm },
          [
            { t: 0, input: FULL },
            { t: 1.5, input: RELEASE },
          ],
          2.6,
        );
        const post = within(x, 1.5, 2.6);
        const tag = `H10: ${dm.part}=${dm.pct}`;
        r.range(`${tag} max |beta| (deg)`, maxOf(x.map((s) => Math.abs(deg(s.beta)))), 0, SLIP_CAP_DEG);
        r.range(`${tag} min upY`, minOf(x.map((s) => s.upY)), 0.9, 1);
        // against the same damaged car driven straight without drifting (a damaged wheel pulls on its own)
        const straight = drive(d, { ...rightStart(100), damage: dm }, [{ t: 0, input: RELEASE }], 1.1);
        const base = deg(straight[straight.length - 1]!.beta);
        r.range(
          `${tag} max opposite beta after release, beyond the straight-line pull (deg)`,
          maxOf(post.map((s) => -deg(s.beta))) - Math.max(0, -base),
          -90,
          5,
        );
        r.range(
          `${tag} |beta 1.1 s after release - straight-line beta| (deg)`,
          Math.abs(deg(x[x.length - 1]!.beta) - base),
          0,
          6,
        );
      }
      // H11: a boost given mid-drift
      const boost = drive(d, rightStart(100), [{ t: 0, input: FULL }], 2.5, {
        t: 1.0,
        fn: () => {
          const s = d.carState(0);
          d.setCarState(0, { ...s, vehicle: { ...s.vehicle, boostTimeLeft: 1.5 } });
        },
      });
      r.range("H11: max |beta| with a boost (deg)", maxOf(boost.map((s) => Math.abs(deg(s.beta)))), 0, SLIP_CAP_DEG);
      r.range("H11: min upY", minOf(boost.map((s) => s.upY)), 0.9, 1);
      r.range("H11: speed gain over the boost (km/h)", at(boost, 2.5).kmh - at(boost, 1.0).kmh, 0, 200);
    });

    // H14 grip feel: full lock with throttle stops gaining speed; still a grip turn
    guard(`handling: ${cls} grip feel`, (r) => {
      const g = drive(d, rightStart(60), [{ t: 0, input: { throttle: 1, steer: 1 } }], 2.5);
      log(
        `  ${cls}: grip full lock 60 -> ${g[g.length - 1]!.kmh.toFixed(0)} km/h, max beta ${maxOf(g.map((s) => Math.abs(deg(s.beta)))).toFixed(1)}`,
      );
      r.range("H14: speed gain at full lock from 60 km/h over 2.5 s (km/h)", g[g.length - 1]!.kmh - 60, -60, 25);
      r.range("H14: max |beta| (deg, still gripping)", maxOf(g.map((s) => Math.abs(deg(s.beta)))), 0, 8);
      r.ok("H14: no drifting flag", !g.some((s) => s.drifting));
    });

    // A1 in-air levelling, A2 steer/throttle in the air, A3 the design ramp launch (TUNING.car.air)
    guard(`handling: ${cls} air control`, (r) => {
      const fmt = (a: AirRun): string =>
        `flight ${a.flight.toFixed(2)} s pitch ${a.pitchTd.toFixed(1)} roll ${a.rollTd.toFixed(1)} all4 +${a.allFourAfter.toFixed(2)} s ` +
        `dv ${a.landingDv.toFixed(2)} hp -${a.hpLoss.toFixed(1)} yaw ${deg(a.yawTurn).toFixed(1)} deg (max ${a.maxAirYaw.toFixed(2)} rad/s) ` +
        `v ${a.v0.toFixed(1)} -> ${a.vTd.toFixed(1)} upY ${a.upYEnd.toFixed(3)}`;
      // A1: dropped 4 m with the nose 15 deg down and 10 deg of roll: lands flat, on four wheels, and stays upright
      const drop = airRun(d, 4, -15, 10, 20, 0, {}, 2.5);
      log(`  ${cls} drop: ${fmt(drop)}`);
      r.range("A1: |pitch| at touchdown (deg)", Math.abs(drop.pitchTd), 0, 4);
      r.range("A1: |roll| at touchdown (deg)", Math.abs(drop.rollTd), 0, 4);
      r.range("A1: first wheel -> all four grounded (s)", drop.allFourAfter, 0, 0.12);
      r.range("A1: min upY after touchdown", drop.minUpYAfter, 0.9, 1);
      r.range("A1: upY at the end", drop.upYEnd, 0.98, 1);
      // A2: steering in the air turns the nose only a little; throttle in the air adds no speed
      const coast = airRun(d, 6, 0, 0, 25, 0, {}, 1.2);
      const steer = airRun(d, 6, 0, 0, 25, 0, { steer: 1 }, 1.2);
      const gas = airRun(d, 6, 0, 0, 25, 0, { throttle: 1 }, 1.2);
      log(`  ${cls} coast: ${fmt(coast)}\n  ${cls} steer: ${fmt(steer)}\n  ${cls} gas:   ${fmt(gas)}`);
      const air = resolveCarSpec(cls).air;
      const yawCap = air.yawRate;
      r.range("A2: max |yaw rate| in the air, full steer (rad/s)", steer.maxAirYaw, 0.1, yawCap * 1.1);
      r.range(
        "A2: heading change in the air, full steer - none (deg)",
        deg(steer.yawTurn - coast.yawTurn),
        2,
        deg(yawCap * steer.flight) + 1,
      );
      r.range("A2: horizontal speed at touchdown, throttle - coasting (m/s)", gas.vTd - coast.vTd, -0.05, 0.05);
      r.range("A2: |pitch| at touchdown, steering (deg)", Math.abs(steer.pitchTd), 0, 4);
      // A3: the design ramp take-off (10 deg kicker, 1 m lip, 110 km/h) over flat road: lands flat; its landing dv is
      // what TUNING.car.air.landingGraceDv must cover
      const v = T.ramps.designSpeed;
      const jump = airRun(d, 1, 10, 0, v * Math.cos(10 * DEG), v * Math.sin(10 * DEG), { throttle: 1 }, 2.5);
      // ... and the overshoot the landing zones are sized for (1.3x design speed)
      const v13 = v * 1.3;
      const long = airRun(d, 1, 10, 0, v13 * Math.cos(10 * DEG), v13 * Math.sin(10 * DEG), { throttle: 1 }, 2.5);
      log(`  ${cls} design jump: ${fmt(jump)}\n  ${cls} 1.3x jump:    ${fmt(long)}`);
      r.range("A3: |pitch| at touchdown (deg)", Math.abs(jump.pitchTd), 0, 4);
      r.range("A3: first wheel -> all four grounded (s)", jump.allFourAfter, 0, 0.12);
      r.range("A3: landing dv / landingGraceDv", jump.landingDv / air.landingGraceDv, 0, 0.6);
      r.range("A3: 1.3x design speed landing dv / landingGraceDv", long.landingDv / air.landingGraceDv, 0, 0.9);
      r.range("A3: 1.3x design speed |pitch| at touchdown (deg)", Math.abs(long.pitchTd), 0, 4);
      r.range("A3: upY at the end", jump.upYEnd, 0.98, 1);
      // A4: determinism
      const again = airRun(d, 4, -15, 10, 20, 0, {}, 2.5);
      r.range("A4: same drop twice, touchdown pitch difference (deg)", Math.abs(again.pitchTd - drop.pitchTd), 0, 1e-6);
    });

    // I1-I6 ice (TUNING.car.ice): braking, steady cornering, the powerslide, straight-line throttle and oil on open ice
    guard(`handling: ${cls} ice`, (r) => {
      const spec = resolveCarSpec(cls);
      const BRAKE: Partial<InputState> = { throttle: 0, brake: 1, steer: 0 };
      const GRIP_TURN: Partial<InputState> = { throttle: 1, steer: 1 };
      // the asphalt references first (the slab is added afterwards, and removed again at the end)
      const aBrake = brakeDistance(drive(d, rightStart(100), [{ t: 0, input: BRAKE }], 4));
      const aTurn = lateralG(within(drive(d, rightStart(60), [{ t: 0, input: GRIP_TURN }], 2.5), 1.5, 2.5));
      const removeSlab = addIceSlab(session.scene);
      try {
        const iBrakeRun = drive(d, rightStart(100), [{ t: 0, input: BRAKE }], 8);
        const iBrake = brakeDistance(iBrakeRun);
        const turnRun = drive(d, rightStart(60), [{ t: 0, input: GRIP_TURN }], 2.5);
        const iTurn = lateralG(within(turnRun, 1.5, 2.5));
        log(
          `  ${cls} ice: brake 100->0 ${iBrake.toFixed(1)} m vs asphalt ${aBrake.toFixed(1)} m (x${(iBrake / aBrake).toFixed(2)}); lateral g ${iTurn.toFixed(2)} vs ${aTurn.toFixed(2)} (x${(iTurn / aTurn).toFixed(2)})`,
        );
        r.ok(
          "I0: the slab is ice under all four wheels",
          iBrakeRun.every((s) => s.offRoadWheels === 0) && drive(d, rightStart(60), [], 0.3).length > 0,
        );
        r.range("I1: braking distance 100 -> 0 km/h, ice / asphalt", iBrake / aBrake, 1.8, 2.4);
        r.range("I2: steady cornering lateral g on ice (full lock, 60 km/h)", iTurn, 0.6, 1.3);
        r.range("I2: lateral g, ice / asphalt", iTurn / aTurn, 0.3, 0.6);
        // I3 the powerslide on ice: holds its angle, keeps its speed
        const slide = drive(d, rightStart(100), [{ t: 0, input: FULL }], 4.5);
        const hold = within(slide, 3, 4.5);
        const bHold = hold.map((s) => deg(s.beta));
        log(
          `  ${cls} ice slide: beta@1 ${deg(at(slide, 1).beta).toFixed(1)} @2 ${deg(at(slide, 2).beta).toFixed(1)} @4.5 ${deg(at(slide, 4.5).beta).toFixed(1)} ` +
            `range ${(maxOf(bHold) - minOf(bHold)).toFixed(1)} max ${maxOf(slide.map((s) => Math.abs(deg(s.beta)))).toFixed(1)} v ${at(slide, 0.5).kmh.toFixed(0)} -> ${at(slide, 4.5).kmh.toFixed(0)} ` +
            `min upY ${minOf(slide.map((s) => s.upY)).toFixed(2)}`,
        );
        r.ok(
          "I3: drifting on ice",
          hold.some((s) => s.drifting),
        );
        r.range("I3: beta spread while holding, 3 -> 4.5 s (deg)", maxOf(bHold) - minOf(bHold), 0, 8);
        r.range("I3: beta while holding (deg)", mean(bHold), 15, SLIP_CAP_DEG * spec.ice.driftAngleScale);
        r.range("I3: min upY", minOf(slide.map((s) => s.upY)), 0.9, 1);
        r.range("I3: speed kept, 4.5 s / 0.5 s", at(slide, 4.5).kmh / Math.max(at(slide, 0.5).kmh, 1), 0.65, 1.05);
        // I4 full throttle straight: no spin, no yaw
        const straight = drive(d, rightStart(40), [{ t: 0, input: { throttle: 1, steer: 0 } }], 5);
        log(
          `  ${cls} ice straight: max |yaw| ${maxOf(straight.map((s) => Math.abs(s.yaw))).toFixed(3)} rad/s, max |beta| ${maxOf(straight.map((s) => Math.abs(deg(s.beta)))).toFixed(2)} deg, v ${straight[straight.length - 1]!.kmh.toFixed(0)}`,
        );
        r.range("I4: max |yaw rate| under full throttle (rad/s)", maxOf(straight.map((s) => Math.abs(s.yaw))), 0, 0.05);
        r.range("I4: max |beta| under full throttle (deg)", maxOf(straight.map((s) => Math.abs(deg(s.beta)))), 0, 1);
        // I5 oil on ice: stays above the floor (steerable, still brakes)
        const oilRun = (steer: number): Sample[] => {
          d.reset();
          session.hazards.spawn({ kind: "oil", owner: -1, x: -40, y: 0.03, z: -85, yaw: 0 });
          return drive(
            d,
            rightStart(80),
            [
              { t: 0, input: { throttle: 0, brake: 0, steer } },
              { t: 1.5, input: { brake: 1 } },
            ],
            5,
          );
        };
        const oil = oilRun(0);
        log(
          `  ${cls} ice oil: v ${at(oil, 1.5).kmh.toFixed(0)} -> ${at(oil, 4).kmh.toFixed(0)} max |beta| ${maxOf(oil.map((s) => Math.abs(deg(s.beta)))).toFixed(1)}`,
        );
        r.range(
          "I5: oil on ice, max |beta| coasting through (deg)",
          maxOf(within(oil, 0, 1.5).map((s) => Math.abs(deg(s.beta)))),
          0,
          60,
        );
        r.range(
          "I5: oil on ice, speed lost under the brake, 1.5 -> 4 s (km/h)",
          at(oil, 1.5).kmh - at(oil, 4).kmh,
          5,
          200,
        );
        r.range("I6: min upY on ice", minOf(turnRun.map((s) => s.upY)), 0.9, 1);
      } finally {
        removeSlab();
      }
    });

    // W1-W5 wet and puddle surfaces (TUNING.car.wet): braking, cornering, aquaplaning above the class's onset and the recovery
    guard(`handling: ${cls} wet`, (r) => {
      const spec = resolveCarSpec(cls);
      const BRAKE: Partial<InputState> = { throttle: 0, brake: 1, steer: 0 };
      const GRIP_TURN: Partial<InputState> = { throttle: 1, steer: 1 };
      const aBrake = brakeDistance(drive(d, rightStart(100), [{ t: 0, input: BRAKE }], 4));
      const aTurn = lateralG(within(drive(d, rightStart(60), [{ t: 0, input: GRIP_TURN }], 2.5), 1.5, 2.5));
      const removeWet = addIceSlab(session.scene, "wet");
      let wBrake: number;
      let wTurn: number;
      try {
        wBrake = brakeDistance(drive(d, rightStart(100), [{ t: 0, input: BRAKE }], 5));
        wTurn = lateralG(within(drive(d, rightStart(60), [{ t: 0, input: GRIP_TURN }], 2.5), 1.5, 2.5));
      } finally {
        removeWet();
      }
      log(`  ${cls} wet: brake x${(wBrake / aBrake).toFixed(2)}, lateral g x${(wTurn / aTurn).toFixed(2)}`);
      r.range("W1: braking distance 100 -> 0 km/h, wet / dry", wBrake / aBrake, 1.02, 1.4);
      r.range("W2: steady cornering lateral g, wet / dry", wTurn / aTurn, 0.7, 0.98);
      const removePud = addIceSlab(session.scene, "puddle");
      try {
        const slowTurn = lateralG(within(drive(d, rightStart(60), [{ t: 0, input: GRIP_TURN }], 2.5), 1.5, 2.5));
        // W3 below the onset: a puddle costs grip but stays controllable
        r.range("W3: puddle cornering at 60 km/h, puddle / dry", slowTurn / aTurn, 0.55, 0.95);
        // W4 above the onset: a straight at full throttle keeps its line (no spin) while the grip is down
        const fast = drive(d, rightStart(Math.round(spec.wet.aquaplaneKmh + spec.wet.aquaplaneSpanKmh + 10)), [{ t: 0, input: { throttle: 1, steer: 0 } }], 2);
        r.range("W4: max |yaw| aquaplaning straight (rad/s)", maxOf(fast.map((s) => Math.abs(s.yaw))), 0, 0.15);
        r.range("W4: min upY aquaplaning", minOf(fast.map((s) => s.upY)), 0.9, 1);
        // W5 aquaplaning cuts cornering grip against the same turn below the onset, and slowing restores it
        const hiKmh = Math.round(spec.wet.aquaplaneKmh + spec.wet.aquaplaneSpanKmh + 10);
        const hiTurn = lateralG(within(drive(d, rightStart(hiKmh), [{ t: 0, input: { throttle: 0, steer: 0.5 } }], 1.2), 0.4, 1.2));
        const loTurn = lateralG(within(drive(d, rightStart(Math.round(spec.wet.aquaplaneKmh - 40)), [{ t: 0, input: { throttle: 0, steer: 0.5 } }], 1.2), 0.4, 1.2));
        log(`  ${cls} puddle: lateral g ${hiTurn.toFixed(2)} at ${hiKmh} vs ${loTurn.toFixed(2)} slow, 60 km/h turn x${(slowTurn / aTurn).toFixed(2)}`);
        r.ok("W5: aquaplaning corners with less grip than below the onset (same steer)", hiTurn < loTurn * 0.85 && hiTurn > 0, hiTurn.toFixed(2), `< ${(loTurn * 0.85).toFixed(2)}`);
      } finally {
        removePud();
      }
    });

    session.dispose();
  }
  return results;
}
