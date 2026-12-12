// AI recovery scenarios: one hard bot is put into trouble (on the grass facing backwards, nosed into a tree, on its roof,
// wrecked, in the lake, past a missed gate, nosed into the boundary wall) and must reach the next checkpoint in time and
// then keep going. Headless, deterministic (fixed ticks, seeded bot, no clock). Used by the ai: suite.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { obstacleRadius, segmentDistance } from "../ai/Hazards";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import type { RaceManager } from "../race/RaceManager";
import { RaceSession } from "../race/RaceSession";
import type { TrackLayout } from "../track/TrackLayout";
import type { CarState } from "../vehicle/CarState";

const DT = TUNING.sim.fixedDt;
/** Metres between the trouble and the checkpoint (a standing start covers 60 m in about 4 s). */
const RUN_UP = 60;

export type RecoveryKind = "grass-backwards" | "tree" | "flipped" | "wrecked" | "water" | "missed" | "wall";

export interface RecoveryResult {
  kind: RecoveryKind;
  map: string;
  /** Seconds from the start of the trouble to the checkpoint; -1 when it never got there. */
  seconds: number;
  /** The time limit of this scenario, s. */
  limit: number;
  /** Speed (km/h) 4 s after the checkpoint and whether the bot entered the stuck state again after it. */
  speedAfterKmh: number;
  stuckAgain: boolean;
  /** Recovery states entered while recovering (name x times). */
  states: string;
  /** Why the scenario could not be set up on this map (no such spot); the other fields are meaningless then. */
  skipped?: string;
}

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

/** Arc position (m) of a world point. */
function arcOf(track: TrackLayout, x: number, y: number, z: number): number {
  return track.nearest(new Vector3(x, y, z)).progress * track.length;
}

/** The first gate (not the line) ahead of arc `a`, or null when there is none before the lap's end. */
function gateAhead(track: TrackLayout, a: number): number | null {
  for (let i = 1; i < track.checkpoints.length; i++) if (track.checkpoints[i]!.distance > a) return i;
  return null;
}

/** q * r for quaternions as [x, y, z, w]. */
function qmul(q: number[], r: number[]): [number, number, number, number] {
  const [ax, ay, az, aw] = q as [number, number, number, number];
  const [bx, by, bz, bw] = r as [number, number, number, number];
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

interface Setup {
  /** Place the trouble; returns the gate the bot must pass, or a virtual line (arc m) when `gate` is -1. */
  gate: number;
  targetArc: number;
  limit: number;
  /** The arc from which to measure a virtual target (wrecked: the respawn gate). */
  skipped?: string;
}

export async function runRecovery(
  ctx: Ctx,
  kind: RecoveryKind,
  map: string,
  carClass: "striker" | "bulwark" | "wasp" | "lance" = "striker",
  trace?: (line: string) => void,
): Promise<RecoveryResult> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: `rec-${kind}`, control: "ai", carClass, ai: { difficulty: "hard" } }],
  });
  const result = (extra: Partial<RecoveryResult>): RecoveryResult => ({
    kind,
    map,
    seconds: -1,
    limit: 8,
    speedAfterKmh: 0,
    stuckAgain: false,
    states: "",
    ...extra,
  });
  try {
    const d = session.debug;
    const track = session.track;
    const car = session.racers[0]!;
    const bot = session.botOf(0)!;
    const rm = (session as unknown as { raceManager: RaceManager }).raceManager;
    d.reset({ laps: 3 });
    while (d.snapshot().phase !== "racing") d.advance(DT);
    // the road's half-width at arc a (maps vary it: docs/PLAN-v3-maps.md WP1)
    const hwAt = (a: number): number => track.halfWidthAt(track.nearest(track.spotAt(a, 0).position).index);
    const spec = car.spec;
    const place = (x: number, z: number, heading: number, speed = 0, keep = false): void =>
      d.teleportCar(0, x, z, heading, speed, keep);
    let setup: Setup = { gate: -1, targetArc: 0, limit: 8 };

    const g1 = 1;
    const gd = (g: number): number => track.checkpoints[g]!.distance;
    if (kind === "grass-backwards" || kind === "flipped" || kind === "water" || kind === "tree" || kind === "wall") {
      // the gate the scenario ends at: the one after the first quarter of the lap (room for a run-up)
      let g = g1;
      while (g < track.checkpoints.length - 1 && gd(g) < 250) g++;
      setup = { gate: g, targetArc: gd(g), limit: 8 };
    }

    const start = setup.gate >= 0 ? gd(setup.gate) - RUN_UP : 0;
    if (kind === "grass-backwards") {
      for (const side of [1, -1]) {
        const s = track.spotAt(start, side * (hwAt(start) + 6), Math.PI);
        place(s.position.x, s.position.z, s.heading);
        break;
      }
    } else if (kind === "flipped") {
      const s = track.spotAt(start, 0);
      place(s.position.x, s.position.z, s.heading);
      const st: CarState = d.carState(0);
      st.rot = qmul(st.rot, [0, 0, 1, 0]);
      st.pos = [st.pos[0], st.pos[1] + 0.5, st.pos[2]];
      d.setCarState(0, st);
    } else if (kind === "tree") {
      // the solid tree nearest to 100 m before the gate, 3..14 m off the road edge
      let best: { x: number; z: number; r: number } | null = null;
      let bestDist = Infinity;
      for (const o of track.obstacles) {
        if (o.kind === "bush" || ((o.kind === "rock" || o.kind === "boulder") && map !== "sunset-canyon")) continue;
        const off = track.distanceToRoad(o.x, o.z);
        if (off < 3 || off > 14) continue;
        const a = arcOf(track, o.x, o.y, o.z);
        const dist = Math.abs(a - start);
        if (dist < bestDist) {
          bestDist = dist;
          best = { x: o.x, z: o.z, r: obstacleRadius(o) };
        }
      }
      if (!best || bestDist > 80) return result({ skipped: "no tree near the road" });
      const n = track.nearest(new Vector3(best.x, 0, best.z));
      const w = track.waypoints[n.index]!;
      let ux = w.x - best.x;
      let uz = w.z - best.z;
      const len = Math.hypot(ux, uz) || 1;
      ux /= len;
      uz /= len;
      const gap = best.r + spec.length / 2 + 0.15;
      place(best.x + ux * gap, best.z + uz * gap, Math.atan2(-ux, -uz), 2);
      setup.targetArc = arcOf(track, best.x, 0, best.z) + RUN_UP;
      setup.gate = -1;
    } else if (kind === "wall") {
      // the boundary segment closest to the road, with the car nosed into it
      let best: { x: number; z: number; ux: number; uz: number; arc: number; gap: number } | null = null;
      for (let a = 0; a < track.length; a += 20) {
        const sp = track.spotAt(a, 0);
        const hw = hwAt(a);
        for (const side of [1, -1]) {
          for (let k = hw; k <= hw + 90; k += 2) {
            const s = track.spotAt(a, side * k);
            let hit = Infinity;
            for (const c of track.boundary)
              for (let i = 0; i < c.length; i++) {
                const p = c[i]!;
                const q = c[(i + 1) % c.length]!;
                hit = Math.min(hit, segmentDistance(s.position.x, s.position.z, p.x, p.z, q.x, q.z));
              }
            if (hit < 1.6) {
              if (!best || k - hw < best.gap) {
                const dx = s.position.x - sp.position.x;
                const dz = s.position.z - sp.position.z;
                const l = Math.hypot(dx, dz) || 1;
                best = { x: s.position.x, z: s.position.z, ux: dx / l, uz: dz / l, arc: a, gap: k - hw };
              }
              break;
            }
          }
        }
      }
      if (!best || best.gap > 70) return result({ skipped: "no boundary near the road" });
      // nose 0.3 m into the wall: the wall face is on the contour (it used to be 0.8 m before it, the nose 0.5 m behind it)
      const back = spec.length / 2 + 0.5 - 0.8;
      place(best.x - best.ux * back, best.z - best.uz * back, Math.atan2(best.ux, best.uz), 2);
      setup.targetArc = best.arc + RUN_UP;
      setup.gate = -1;
    } else if (kind === "water") {
      const wl = getMap(map)!.terrain?.waterLevel;
      if (wl === undefined) return result({ skipped: "no water on this map" });
      let best: { x: number; z: number; heading: number; arc: number; score: number } | null = null;
      for (let a = 0; a < track.length; a += 10) {
        const hw = hwAt(a);
        for (const side of [1, -1]) {
          for (let k = hw + 2; k <= hw + 120; k += 2) {
            const s = track.spotAt(a, side * k);
            const depth = wl - track.heightAt(s.position.x, s.position.z);
            // the car rolls on a few metres before it has turned for the road: the water ahead must stay shallow too
            const ahead =
              wl - track.heightAt(s.position.x + Math.sin(s.heading) * 8, s.position.z + Math.cos(s.heading) * 8);
            if (depth >= 0.3 && depth <= 0.5 && ahead <= 0.5) {
              const g = gateAhead(track, a);
              const toGate = g === null ? 999 : gd(g) - a;
              const score = k + Math.abs(toGate - RUN_UP) * 0.2;
              if (!best || score < best.score)
                best = { x: s.position.x, z: s.position.z, heading: s.heading, arc: a, score };
              break;
            }
            // deeper than the target band between the road and the spot: no shallow way out on this side
            if (depth > 0.5) break;
          }
        }
      }
      if (!best) return result({ skipped: "no shallow water near the road" });
      place(best.x, best.z, best.heading, 0);
      const g = gateAhead(track, best.arc);
      // a gate close ahead is no target: a car coming out of the water beside it rejoins past its end and misses it
      if (g !== null && gd(g) - best.arc < 160 && gd(g) - best.arc >= 40)
        setup = { gate: g, targetArc: gd(g), limit: 8 };
      else setup = { gate: -1, targetArc: best.arc + RUN_UP, limit: 8 };
    } else if (kind === "wrecked") {
      // just after a gate, so the respawn is close to the target line
      const g = 1;
      const s = track.spotAt(gd(g) + 30, 0);
      place(s.position.x, s.position.z, s.heading, 25);
      setup = { gate: -1, targetArc: gd(g) + 150, limit: 15 };
      // the respawn is at the last gate passed in order: the one before the first gate ahead (the teleport synced `next`)
      d.setHealth(0);
    } else if (kind === "missed") {
      const g = 2;
      const s = track.spotAt(gd(g) + 12, 0);
      place(s.position.x, s.position.z, s.heading, 0);
      const st = rm.getCarState(car);
      st.next = g;
      st.missed = true;
      rm.setCarState(car, st);
      setup = { gate: g, targetArc: gd(g), limit: 8 };
    }

    // run
    const startEntries = { ...bot.recover.machine.entries };
    const t0 = d.snapshot().raceTime;
    let seconds = -1;
    let passedAt = -1;
    let entriesAtPass = bot.recover.machine.entries.unstuck;
    let speedAfter = 0;
    let stuckAgain = false;
    const gateStart = rm.nextCheckpoint(car);
    const maxT = setup.limit + 4.5;
    // the wrecked respawn: the bot starts counting from the wreck
    while (d.snapshot().raceTime - t0 < maxT) {
      const s = d.advance(DT);
      const t = s.raceTime - t0;
      if (trace && Math.round(t / DT) % 15 === 0)
        trace(
          `  t ${t.toFixed(2)} ${bot.recover.state.padEnd(8)} pos ${car.position.x.toFixed(1)},${car.position.z.toFixed(1)} hdg ${car.heading.toFixed(2)} v ${s.player.speedKmh.toFixed(0)} fwd ${car.forwardSpeed.toFixed(1)} off ${car.wheelsOffRoad} up ${car.up.y.toFixed(2)} hp ${car.health.toFixed(0)} in ${JSON.stringify(session.appliedInputs[0], (_k, v: unknown) => (typeof v === "number" ? Math.round(v * 100) / 100 : v))}`,
        );
      if (seconds < 0) {
        let passed = false;
        if (setup.gate >= 0) passed = rm.nextCheckpoint(car) !== gateStart;
        else passed = arcOf(track, car.position.x, car.position.y, car.position.z) >= setup.targetArc;
        if (passed) {
          seconds = t;
          passedAt = t;
          entriesAtPass = bot.recover.machine.entries.unstuck;
        }
      } else {
        speedAfter = s.player.speedKmh;
        if (bot.recover.machine.entries.unstuck > entriesAtPass) stuckAgain = true;
        if (t - passedAt >= 4) break;
      }
    }
    const names = Object.entries(bot.recover.machine.entries)
      .filter(([k, v]) => k !== "racing" && v - (startEntries as Record<string, number>)[k]! > 0)
      .map(([k, v]) => `${k} x${v - (startEntries as Record<string, number>)[k]!}`)
      .join(", ");
    return result({
      seconds,
      limit: setup.limit,
      speedAfterKmh: speedAfter,
      stuckAgain,
      states: names + (bot.recover.machine.resets > 0 ? `, reset x${bot.recover.machine.resets}` : ""),
    });
  } finally {
    session.dispose();
  }
}
