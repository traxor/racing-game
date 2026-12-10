// Tunnel scenarios ("tunnel: ..."): the tube of Frostline Pass's tunnel (docs/PLAN-v8-snow.md WP3). Headless only
// (npm run sim, filter "tunnel"), one RaceSession on the map with one external racer.
//   - full speed: the autopilot drives the whole tunnel at full speed; the car stays inside the tube (no wall contact
//     beyond a hair, y between the road and the arch), is never wrecked, shows no stuck hint and loses no health.
//   - scrape: from either side the car is pointed at the wall and steered into it for a moment at ~110 km/h. It scrapes,
//     never gets through (centre inside the wall plane, under the arch), is not wrecked, no stuck hint, keeps going.
//   - rays: physics rays (what missiles, darts and the gatling use: the WALL group) hit the walls and the ceiling where
//     the tube is.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import { CarCamera } from "../vehicle/CarCamera";
import { archHeight, TunnelShape } from "../track/Tunnel";
import type { TubeLocation } from "../track/Tunnel";
import { CollisionGroup } from "../types";
import type { DebugApi } from "../types";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;
const MAP = "frostline-pass";

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

const NAMES = [
  "tunnel: the autopilot drives the whole tunnel at full speed inside the tube",
  "tunnel: scraping each wall at speed never gets through, wrecks nothing, leaves no stuck hint",
  "tunnel: physics rays (missiles, gatling) hit the walls and the ceiling",
  "tunnel: the chase camera stays inside the tube through the tunnel and stays smooth",
];

class Rec {
  readonly checks: Check[] = [];
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
  range(name: string, value: number, min: number, max: number): void {
    this.checks.push({
      name,
      ok: Number.isFinite(value) && value >= min && value <= max,
      value: value.toFixed(3),
      expect: `${min} .. ${max}`,
    });
  }
}

async function makeSession(ctx: Ctx): Promise<RaceSession> {
  return RaceSession.create({
    engine: ctx.engine,
    map: getMap(MAP)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: "a", control: "external", carClass: "striker" }],
    dummies: false,
  });
}

function begin(d: DebugApi): void {
  d.reset();
  while (d.snapshot().phase !== "racing") d.advance(DT);
}

/** Where the car is in the tube, tracked over a drive. */
class TubeWatch {
  maxLateral = 0;
  /** Smallest gap between the car centre and the wall plane (W - |lateral|). */
  minWallGap = Infinity;
  minLift = Infinity;
  /** Smallest clearance below the ceiling (ceiling - lift). */
  minRoof = Infinity;
  /** Worst breach: how far a car centre got past (W - 0.4); <= 0 = never. */
  breach = -Infinity;
  ticks = 0;
  private readonly loc: TubeLocation = { tunnel: 0, s: 0, lateral: 0, lift: 0, W: 0 };
  constructor(private readonly shape: TunnelShape) {}
  sample(pos: readonly number[]): boolean {
    const l = this.shape.locate(pos[0]!, pos[1]!, pos[2]!, this.loc);
    if (!l) return false;
    const d = this.shape.dims[l.tunnel]!;
    const a = Math.abs(l.lateral);
    this.ticks++;
    this.maxLateral = Math.max(this.maxLateral, a);
    this.minWallGap = Math.min(this.minWallGap, l.W - a);
    this.minLift = Math.min(this.minLift, l.lift);
    this.minRoof = Math.min(this.minRoof, archHeight(l.lateral, l.W, d) - l.lift);
    this.breach = Math.max(this.breach, a - (l.W - 0.4));
    return true;
  }
}

function fullSpeed(session: RaceSession, r: Rec): void {
  const d = session.debug;
  const track = session.track;
  const t = track.tunnels[0]!;
  const watch = new TubeWatch(new TunnelShape(track.spline, track.tunnels));
  begin(d);
  const start = track.spotAt(t.from - 100, 0);
  d.teleportCar(0, start.position.x, start.position.z, start.heading, 150 / 3.6);
  d.setRacerAutopilot(0, true, 300);
  let peak = 0;
  let minHealth = Infinity;
  let stuck = false;
  let wrecked = false;
  let inside = 0;
  let through = false;
  for (let tm = 0; tm < 40; tm += DT) {
    const s = d.advance(DT);
    const p = s.racers[0]!;
    peak = Math.max(peak, p.speedKmh);
    minHealth = Math.min(minHealth, p.health);
    stuck ||= p.stuckHint;
    wrecked ||= p.wrecked;
    if (watch.sample(p.pos)) inside++;
    const along = track.nearest(new Vector3(p.pos[0], p.pos[1], p.pos[2])).progress * track.length;
    if (along > t.to + 25 && along < t.to + 400) {
      through = true;
      break;
    }
  }
  r.ok("drove through the tunnel and out of the north portal", through);
  r.ok(`was inside the tube for most of the run (${inside} ticks)`, inside > 200);
  r.range("peak speed km/h (full speed)", peak, 150, 400);
  r.range("furthest from the centre line (m, wall at 8.5)", watch.maxLateral, 0, 8.5 - 0.95);
  r.ok(`never breached the wall plane (${watch.breach.toFixed(2)} m)`, watch.breach <= 0);
  r.range("lowest the car got (m above the road)", watch.minLift, -0.3, 2);
  r.range("room under the ceiling at the tightest (m)", watch.minRoof, 1.5, 7);
  r.ok("never wrecked", !wrecked);
  r.ok("no stuck hint", !stuck);
  r.range("health lost (HP)", TUNING.damage.maxHealth - minHealth, 0, 1);
  d.setRacerAutopilot(0, false);
}

function scrape(session: RaceSession, r: Rec): void {
  const d = session.debug;
  const track = session.track;
  const t = track.tunnels[0]!;
  const shape = new TunnelShape(track.spline, track.tunnels);
  const watchDims = shape.dims[0]!;
  const watch = new TubeWatch(shape);
  for (const side of [-1, 1]) {
    const label = side < 0 ? "left" : "right";
    begin(d);
    const s0 = t.from + 70;
    const W = track.spline.frame(s0).hw + watchDims.gap;
    const start = track.spotAt(s0, side * (W - 3.2));
    // heading + = towards the right wall
    d.teleportCar(0, start.position.x, start.position.z, start.heading + side * 0.17, 110 / 3.6);
    let wrecked = false;
    let stuck = false;
    let minHealth = Infinity;
    let gapMin = Infinity;
    const before =
      track.nearest(new Vector3(start.position.x, start.position.y, start.position.z)).progress * track.length;
    for (let tm = 0; tm < 6; tm += DT) {
      d.setRacerInput(0, { throttle: 0.7, steer: tm < 1.4 ? side * 0.3 : 0 });
      const p = d.advance(DT).racers[0]!;
      wrecked ||= p.wrecked;
      stuck ||= p.stuckHint;
      minHealth = Math.min(minHealth, p.health);
      watch.sample(p.pos);
      gapMin = Math.min(gapMin, watch.minWallGap);
    }
    d.setRacerInput(0, null);
    const p = d.snapshot().racers[0]!;
    const after = track.nearest(new Vector3(p.pos[0], p.pos[1], p.pos[2])).progress * track.length;
    r.range(
      `${label} wall: the car reached the wall (centre within 1.3 m of the wall plane: half the car is 0.95)`,
      gapMin,
      0.4,
      1.3,
    );
    r.ok(`${label} wall: not wrecked`, !wrecked);
    r.ok(`${label} wall: no stuck hint`, !stuck);
    r.range(`${label} wall: health left (one crash costs at most 55 HP)`, minHealth, 30, TUNING.damage.maxHealth);
    r.range(`${label} wall: still travelling (progress m in 6 s)`, after - before, 60, 400);
    r.range(`${label} wall: upright`, p.upY, 0.9, 1);
  }
  r.ok(`never through a wall (worst centre ${watch.breach.toFixed(2)} m past the plane - 0.4)`, watch.breach <= 0);
  r.range("never under the road (lowest lift m)", watch.minLift, -0.3, 2);
  r.range("never into the arch (tightest room m)", watch.minRoof, 1.2, 7);
}

function rays(session: RaceSession, r: Rec): void {
  const track = session.track;
  const t = track.tunnels[0]!;
  const shape = new TunnelShape(track.spline, track.tunnels);
  const pe = session.scene.getPhysicsEngine() as unknown as {
    raycastToRef(a: Vector3, b: Vector3, res: PhysicsRaycastResult, q?: { collideWith?: number }): void;
  };
  const res = new PhysicsRaycastResult();
  const cast = (a: Vector3, b: Vector3): number => {
    res.reset();
    pe.raycastToRef(a, b, res, { collideWith: CollisionGroup.WALL | CollisionGroup.GROUND });
    return res.hasHit ? Vector3.Distance(a, res.hitPointWorld) : -1;
  };
  const d = shape.dims[0]!;
  for (const s of [t.from + 40, t.from + 190, t.to - 40]) {
    const f = track.spline.frame(s);
    const W = f.hw + d.gap;
    const from = new Vector3(f.x, f.y + 1.2, f.z);
    for (const side of [-1, 1]) {
      const to = new Vector3(f.x + f.rx * side * (W + 4), f.y + 1.2, f.z + f.rz * side * (W + 4));
      const hitAt = cast(from, to);
      r.range(
        `s ${s.toFixed(0)}: ray to the ${side < 0 ? "left" : "right"} wall hits it (m, wall at ${W.toFixed(1)})`,
        hitAt,
        W - 0.1,
        W + 0.1,
      );
    }
    const up = cast(from, new Vector3(f.x, f.y + 40, f.z));
    r.range(
      `s ${s.toFixed(0)}: ray up hits the ceiling (m above the ray start, apex at ${(d.height - 1.2).toFixed(1)})`,
      up,
      d.height - 1.2 - 0.3,
      d.height - 1.2 + 0.1,
    );
    // a ray along the road inside the tube does not hit anything within 60 m
    const ahead = new Vector3(f.x + f.tx * 30, f.y + 1.2 + f.ty * 30, f.z + f.tz * 30);
    r.ok(`s ${s.toFixed(0)}: a 30 m ray along the road is free`, cast(from, ahead) < 0 || cast(from, ahead) > 29);
  }
}

/** The chase camera (60 Hz frames, one tick each) behind the autopilot through the whole tunnel, with the tube clamp on
 *  and, for comparison, off: inside the tube all the way (clamp on), no kick in the camera's acceleration at the portals. */
function cameraThroughTunnel(session: RaceSession, r: Rec): void {
  const d = session.debug;
  const track = session.track;
  const t = track.tunnels[0]!;
  const car = session.cars[0]!;
  const hz = 1 / DT;
  const run = (
    clamp: boolean,
  ): { accelRms: number; accelMax: number; maxOut: number; maxUp: number; frames: number; minGap: number } => {
    begin(d);
    const start = track.spotAt(t.from - 120, 0);
    d.teleportCar(0, start.position.x, start.position.z, start.heading, 150 / 3.6);
    d.setRacerAutopilot(0, true, 300);
    const shape = new TunnelShape(track.spline, track.tunnels);
    const cam = new CarCamera(session.scene, car);
    if (clamp) cam.tunnel = new TunnelShape(track.spline, track.tunnels);
    const loc: TubeLocation = { tunnel: 0, s: 0, lateral: 0, lift: 0, W: 0 };
    const pos: Vector3[] = [];
    let maxOut = -Infinity;
    let maxUp = -Infinity;
    let minGap = Infinity;
    let frames = 0;
    try {
      for (let f = 0; f < 60 * 14; f++) {
        d.advance(DT);
        car.applyRenderPose(1);
        cam.update(DT);
        car.restorePhysicsPose();
        const c = cam.camera.position;
        pos.push(c.clone());
        const l = shape.locate(c.x, c.y, c.z, loc);
        if (l) {
          frames++;
          const dm = shape.dims[l.tunnel]!;
          maxOut = Math.max(maxOut, Math.abs(l.lateral) - l.W);
          maxUp = Math.max(maxUp, l.lift - archHeight(l.lateral, l.W, dm));
          minGap = Math.min(minGap, l.W - Math.abs(l.lateral));
        }
        const along =
          track.nearest(new Vector3(car.position.x, car.position.y, car.position.z)).progress * track.length;
        if (along > t.to + 40 && along < t.to + 400) break;
      }
    } finally {
      cam.camera.dispose();
      d.setRacerAutopilot(0, false);
    }
    let ca = 0;
    let caMax = 0;
    for (let i = 2; i < pos.length; i++) {
      const a =
        pos[i]!.subtract(pos[i - 1]!.scale(2))
          .addInPlace(pos[i - 2]!)
          .length() *
        hz *
        hz;
      ca += a * a;
      caMax = Math.max(caMax, a);
    }
    return { accelRms: Math.sqrt(ca / Math.max(1, pos.length - 2)), accelMax: caMax, maxOut, maxUp, frames, minGap };
  };
  const on = run(true);
  const off = run(false);
  r.ok(`the camera was inside the tunnel for most of the run (${on.frames} frames)`, on.frames > 200);
  r.range("clamp on: camera past the wall plane (m, <= 0 = never)", on.maxOut, -20, 0);
  r.range("clamp on: camera above the arch (m, <= 0 = never)", on.maxUp, -20, 0);
  r.range("clamp on: camera accel rms (m/s^2)", on.accelRms, 0, 30);
  r.range("clamp on: max camera accel (m/s^2)", on.accelMax, 0, 55);
  r.range("clamp on vs off: max camera accel difference (m/s^2)", on.accelMax - off.accelMax, -55, 5);
}

export async function runTunnelScenarios(ctx: Ctx, filter?: string): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  const jobs: [string, (s: RaceSession, r: Rec) => void][] = [
    [NAMES[0]!, fullSpeed],
    [NAMES[1]!, scrape],
    [NAMES[2]!, rays],
    [NAMES[3]!, cameraThroughTunnel],
  ];
  const results: ScenarioResult[] = [];
  if (!jobs.some(([n]) => want(n))) return results;
  const session = await makeSession(ctx);
  try {
    for (const [name, fn] of jobs) {
      if (!want(name)) continue;
      const r = new Rec();
      let error: string | undefined;
      try {
        fn(session, r);
      } catch (e) {
        error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
      }
      results.push({ name, ok: !error && r.checks.length > 0 && r.checks.every((c) => c.ok), checks: r.checks, error });
    }
  } finally {
    session.dispose();
  }
  return results;
}
