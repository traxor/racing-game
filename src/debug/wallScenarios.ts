// Wall scenarios ("walls: ..."): a car sliding along a bridge parapet or a barrier must never catch on a seam between
// two collider pieces (src/track/barrierRuns.ts: convex hulls with chamfered open ends). Headless only (npm run sim,
// filter "walls"). One RaceSession per map with one external Striker: it is placed just inside the wall, heading ~6
// degrees into it at ~130 km/h with the throttle held and the steering holding that heading, and slides 80 m (60 m on a
// bend). Per run: no single tick loses more than 15 km/h, the speed at the end stays above 90 km/h, less than 15 HP lost,
// the centre never passes through the wall.
//   - stockholm: the right and the left parapet of the bridge at s 2247-2367, three start offsets (other seam phases).
//   - skyline-loop: the sharpest bend of the elevated range, the outer and the inner parapet.
//   - canal-quarter: the quay barrier, both sides.
// `WALLS_MEASURE=1` adds measurements (never failing): along the invisible boundary wall and along a row of city buildings.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { DebugApi } from "../types";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;
const DEG = Math.PI / 180;
const SPEED_KMH = 130;
const INTO = 6 * DEG;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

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

const wrapAngle = (a: number): number => {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
};

function begin(d: DebugApi): void {
  d.reset();
  while (d.snapshot().phase !== "racing") d.advance(DT);
}

export interface Slide {
  /** Biggest speed loss in one tick (km/h). */
  worstTick: number;
  /** Arc position (s, m from the start of the slide) of that tick. */
  worstAt: number;
  endKmh: number;
  hpLost: number;
  /** Furthest the car centre got toward the wall, beyond the road's half width (m). */
  maxOut: number;
  travelled: number;
}

/** Slide a Striker along the wall on `side` (+1 right, -1 left) from arc position `s0` for `dist` metres. */
export function slide(
  session: RaceSession,
  s0: number,
  side: number,
  dist: number,
  gap = 1.4,
  kmh = SPEED_KMH,
  yawIn = INTO,
  hold = 0.2,
): Slide {
  const d = session.debug;
  const track = session.track;
  begin(d);
  const hw0 = track.spline.frame(s0).hw;
  const start = track.spotAt(s0, side * (hw0 - gap));
  d.teleportCar(0, start.position.x, start.position.z, start.heading + side * yawIn, kmh / 3.6);
  let travelled = 0;
  let prev = kmh;
  const out: Slide = { worstTick: 0, worstAt: 0, endKmh: kmh, hpLost: 0, maxOut: -Infinity, travelled: 0 };
  let health0 = TUNING.damage.maxHealth;
  let first = true;
  for (let tick = 0; tick < 600 && travelled < dist; tick++) {
    const s = s0 + travelled;
    const f = track.spline.frame(s);
    const snap = d.snapshot().racers[0]!;
    // the steering keeps the nose at the wall's angle plus a little constant pressure into it
    const steer = Math.max(-1, Math.min(1, 2.5 * wrapAngle(f.heading + side * yawIn - snap.heading) + side * hold));
    d.setRacerInput(0, { throttle: 1, steer });
    const p = d.advance(DT).racers[0]!;
    if (first) {
      health0 = snap.health;
      first = false;
    }
    const loss = prev - p.speedKmh;
    if (loss > out.worstTick) {
      out.worstTick = loss;
      out.worstAt = travelled;
    }
    prev = p.speedKmh;
    travelled += (p.speedKmh / 3.6) * DT;
    const lat = (p.pos[0] - f.x) * f.rx + (p.pos[1] - f.y) * f.ry + (p.pos[2] - f.z) * f.rz;
    out.maxOut = Math.max(out.maxOut, side * lat - f.hw);
    out.endKmh = p.speedKmh;
    out.hpLost = health0 - p.health;
  }
  out.travelled = travelled;
  d.setRacerInput(0, null);
  return out;
}

function report(r: Rec, tag: string, m: Slide): void {
  r.range(`${tag}: worst speed loss in one tick (km/h, at ${m.worstAt.toFixed(1)} m)`, m.worstTick, 0, 15);
  r.range(`${tag}: speed at the end (km/h)`, m.endKmh, 90, 400);
  r.range(`${tag}: HP lost`, m.hpLost, 0, 15);
  r.range(`${tag}: centre past the road edge (m)`, m.maxOut, -3, 2);
}

function stockholm(session: RaceSession, r: Rec): void {
  for (const s0 of [2260, 2261.3, 2262.7]) {
    for (const side of [1, -1]) {
      for (const hold of [0.2, 0.4]) {
        const tag = `stockholm bridge ${side > 0 ? "right" : "left"} parapet from s ${s0}, pressure ${hold}`;
        report(r, tag, slide(session, s0, side, 80, 1.4, SPEED_KMH, INTO, hold));
      }
    }
  }
}

/** The sharpest 60 m stretch of the track's bridge ranges: start, and the turn (+ = right). */
function sharpestBend(session: RaceSession): { s: number; turn: number } {
  const sp = session.track.spline;
  let best = { s: 0, turn: 0 };
  for (const br of session.track.bridges) {
    for (let s = br.from + 40; s + 60 < br.to - 20; s += 5) {
      const turn = wrapAngle(sp.frame(s + 60).heading - sp.frame(s).heading);
      if (Math.abs(turn) > Math.abs(best.turn)) best = { s, turn };
    }
  }
  return best;
}

function skyline(session: RaceSession, r: Rec): void {
  const b = sharpestBend(session);
  r.ok(`found a bend of ${((b.turn * 180) / Math.PI).toFixed(0)} deg in 60 m at s ${b.s}`, Math.abs(b.turn) > 0.5);
  // + turn = right: the right parapet is the inner one
  for (const off of [0, 1.3, 2.7]) {
    for (const side of [1, -1]) {
      for (const hold of [0.2, 0.4]) {
        const tag = `skyline ${side * b.turn > 0 ? "inner" : "outer"} parapet of the bend from s ${(b.s + off).toFixed(1)}, pressure ${hold}`;
        report(r, tag, slide(session, b.s + off, side, 55, 1.4, 100, INTO, hold));
      }
    }
  }
}

function canal(session: RaceSession, r: Rec): void {
  const bar = getMap("canal-quarter")!.barriers;
  const range = Array.isArray(bar) ? bar[0]! : undefined;
  r.ok("the map has a quay barrier range", !!range);
  if (!range) return;
  const lo = range.from + 15;
  for (const off of [0, 1.3, 2.7]) {
    for (const side of [1, -1]) {
      for (const hold of [0.2, 0.4]) {
        const tag = `canal-quarter quay barrier ${side > 0 ? "right" : "left"} from s ${(lo + off).toFixed(1)}, pressure ${hold}`;
        report(r, tag, slide(session, lo + off, side, 80, 1.4, SPEED_KMH, INTO, hold));
      }
    }
  }
}

/** Free slide: the car at `start` (centre), travelling along `heading`, pressed toward the wall in direction `wall`
 *  (a unit [x, z] vector); `dist` m. Measurement only. */
function slideFree(
  session: RaceSession,
  start: [number, number],
  heading: number,
  wall: [number, number],
  dist: number,
  kmh = 100,
): Slide {
  const d = session.debug;
  begin(d);
  const right: [number, number] = [Math.cos(heading), -Math.sin(heading)];
  const wallSign = wall[0] * right[0] + wall[1] * right[1] > 0 ? 1 : -1;
  d.teleportCar(0, start[0], start[1], heading + wallSign * INTO, kmh / 3.6);
  const out: Slide = { worstTick: 0, worstAt: 0, endKmh: kmh, hpLost: 0, maxOut: 0, travelled: 0 };
  let prev = kmh;
  let travelled = 0;
  const health0 = d.snapshot().racers[0]!.health;
  for (let tick = 0; tick < 600 && travelled < dist; tick++) {
    const snap = d.snapshot().racers[0]!;
    const steer = Math.max(-1, Math.min(1, 2.5 * wrapAngle(heading + wallSign * INTO - snap.heading) + wallSign * 0.2));
    d.setRacerInput(0, { throttle: 1, steer });
    const p = d.advance(DT).racers[0]!;
    const loss = prev - p.speedKmh;
    if (loss > out.worstTick) {
      out.worstTick = loss;
      out.worstAt = travelled;
    }
    prev = p.speedKmh;
    travelled += (p.speedKmh / 3.6) * DT;
    out.endKmh = p.speedKmh;
    out.hpLost = health0 - p.health;
    out.maxOut = Math.max(out.maxOut, (p.pos[0] - start[0]) * wall[0] + (p.pos[2] - start[1]) * wall[1] - 0.3);
  }
  out.travelled = travelled;
  d.setRacerInput(0, null);
  return out;
}

function measureLine(r: Rec, tag: string, m: Slide): void {
  r.ok(
    `measure ${tag}: pressed ${m.maxOut.toFixed(2)} m into the wall, worst tick loss ${m.worstTick.toFixed(1)} km/h at ${m.worstAt.toFixed(1)} m, end ${m.endKmh.toFixed(0)} km/h, HP lost ${m.hpLost.toFixed(1)}, ran ${m.travelled.toFixed(0)} m`,
    true,
  );
}

/** Measurement: the invisible boundary wall on a straight stretch of its contour, three start phases. */
function measureBoundary(session: RaceSession, r: Rec): void {
  const track = session.track;
  let found = 0;
  for (const c of track.boundary) {
    for (let i = 0; i + 1 < c.length && found < 2; i++) {
      const a = c[i]!;
      let j = i + 1;
      let arc = 0;
      while (j < c.length && arc < 90) {
        arc += Math.hypot(c[j]!.x - c[j - 1]!.x, c[j]!.z - c[j - 1]!.z);
        j++;
      }
      if (arc < 90) break;
      const b = c[j - 1]!;
      const L = Math.hypot(b.x - a.x, b.z - a.z);
      const ux = (b.x - a.x) / L;
      const uz = (b.z - a.z) / L;
      let dev = 0;
      for (let k = i; k < j; k++) dev = Math.max(dev, Math.abs((c[k]!.x - a.x) * uz - (c[k]!.z - a.z) * ux));
      if (dev > 0.2) continue;
      // the inside is the side nearer to the road
      const mx = (a.x + b.x) / 2;
      const mz = (a.z + b.z) / 2;
      const sgn =
        track.distanceToRoad(mx - uz * 3, mz + ux * 3) < track.distanceToRoad(mx + uz * 3, mz - ux * 3) ? 1 : -1;
      const nx = -uz * sgn;
      const nz = ux * sgn; // toward the road side
      const off = 0.8 + 0.95 + 0.3; // wall half thickness + car half width + a little air
      for (const ph of [0, 2.7, 5.3]) {
        const sx = a.x + ux * (6 + ph) + nx * off;
        const sz = a.z + uz * (6 + ph) + nz * off;
        const m = slideFree(session, [sx, sz], Math.atan2(ux, uz), [-nx, -nz], 70);
        measureLine(r, `boundary wall (contour pt ${i}, dev ${dev.toFixed(2)} m) phase ${ph}`, m);
      }
      found++;
      i = j;
    }
    if (found >= 2) break;
  }
  r.ok(`measure boundary: ${found} straight stretches tried`, found > 0);
}

/** Measurement: rows of adjacent city building boxes (touching, same heading and front plane). */
function measureBuildings(session: RaceSession, r: Rec): void {
  const bs = session.track.obstacles.filter((o) => o.kind === "building" && o.halfAlong !== undefined);
  let tried = 0;
  for (let ia = 0; ia < bs.length && tried < 4; ia++) {
    const A = bs[ia]!;
    const ha = A.heading ?? 0;
    const U: [number, number] = [Math.cos(ha), -Math.sin(ha)];
    const V: [number, number] = [Math.sin(ha), Math.cos(ha)];
    for (let ib = ia + 1; ib < bs.length; ib++) {
      const B = bs[ib]!;
      if (Math.abs(wrapAngle((B.heading ?? 0) - ha)) > 0.01) continue;
      const dx = B.x - A.x;
      const dz = B.z - A.z;
      const du = dx * U[0] + dz * U[1];
      const dv = dx * V[0] + dz * V[1];
      const gap = Math.abs(dv) - A.halfAlong! - B.halfAlong!;
      if (gap < -0.05 || gap > 0.05 || Math.abs(dv) > 60) continue;
      // a shared front plane on one side: u = +-radius
      let sA = 0;
      for (const sg of [1, -1]) if (Math.abs(sg * A.radius - (du + sg * B.radius)) < 0.05) sA = sg;
      if (!sA) continue;
      // the side nearer to the road is the outside to drive on
      const px = A.x + U[0] * sA * (A.radius + 4);
      const pz = A.z + U[1] * sA * (A.radius + 4);
      const qx = A.x - U[0] * sA * (A.radius + 4);
      const qz = A.z - U[1] * sA * (A.radius + 4);
      const dirSign = dv > 0 ? 1 : -1;
      const tag = (side: number): string => `building row (${A.x.toFixed(0)}, ${A.z.toFixed(0)}) face ${side}`;
      for (const [sgn, ex, ez] of [[sA, px, pz]] as [number, number, number][]) {
        if (session.track.distanceToRoad(ex, ez) > session.track.distanceToRoad(qx, qz)) continue;
        const along = dirSign * (A.halfAlong! - 8); // 8 m before the seam
        for (const ph of [0, 1.3, 2.7]) {
          const sx = A.x + U[0] * sgn * (A.radius + 0.95 + 0.3) + V[0] * (along + dirSign * ph);
          const sz = A.z + U[1] * sgn * (A.radius + 0.95 + 0.3) + V[1] * (along + dirSign * ph);
          const hd = Math.atan2(V[0] * dirSign, V[1] * dirSign);
          const m = slideFree(session, [sx, sz], hd, [-U[0] * sgn, -U[1] * sgn], 22);
          measureLine(r, `${tag(sgn)} phase ${ph} (gap ${gap.toFixed(2)} m)`, m);
        }
        tried++;
      }
      break;
    }
  }
  r.ok(`measure buildings: ${tried} touching pairs tried`, tried > 0);
}

const JOBS: { name: string; map: string; fn: (s: RaceSession, r: Rec) => void }[] = [
  {
    name: "walls: sliding along the Stockholm bridge parapets never catches on a seam",
    map: "stockholm",
    fn: stockholm,
  },
  {
    name: "walls: sliding along the bend of the Skyline Loop expressway never catches on a seam",
    map: "skyline-loop",
    fn: skyline,
  },
  {
    name: "walls: sliding along the Canal Quarter quay barrier never catches on a seam",
    map: "canal-quarter",
    fn: canal,
  },
];

const MEASURE: { name: string; map: string; fn: (s: RaceSession, r: Rec) => void }[] = [
  { name: "walls: measure boundary wall (stockholm)", map: "stockholm", fn: measureBoundary },
  { name: "walls: measure boundary wall (pinewood-ridge)", map: "pinewood-ridge", fn: measureBoundary },
  { name: "walls: measure building row (canal-quarter)", map: "canal-quarter", fn: measureBuildings },
  { name: "walls: measure building row (stockholm)", map: "stockholm", fn: measureBuildings },
];

export async function runWallScenarios(ctx: Ctx, filter?: string): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  const results: ScenarioResult[] = [];
  for (const job of process.env.WALLS_MEASURE ? [...JOBS, ...MEASURE] : JOBS) {
    if (!want(job.name)) continue;
    const session = await RaceSession.create({
      engine: ctx.engine,
      map: getMap(job.map)!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      racers: [{ name: "a", control: "external", carClass: "striker" }],
      dummies: false,
    });
    const r = new Rec();
    let error: string | undefined;
    try {
      job.fn(session, r);
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    } finally {
      session.dispose();
    }
    results.push({
      name: job.name,
      ok: !error && r.checks.length > 0 && r.checks.every((c) => c.ok),
      checks: r.checks,
      error,
    });
  }
  return results;
}
