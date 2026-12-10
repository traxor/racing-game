// Ice scenarios ("ice: ..."): the frozen lake and the ice lane of Frostline Pass, headless (npm run sim, filter "ice:").
// A car driven across the lake off the lane stays on top of the ice sheet (no water depth, no damage, never wrecked),
// a bot standing in the middle of the lake never enters the AI "water" recovery state, and the ice lane under a
// autopilot car is ice for its wheels.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import { polygonEdgeDistance } from "../track/Terrain";
import type { Track } from "../track/Track";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;
const MAP_ID = "frostline-pass";

export const ICE_SCENARIO_NAMES = [
  "ice: lake drive off the lane",
  "ice: bot on the lake",
  "ice: lane under the autopilot",
];

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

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

/** The longest straight run across the lake that stays `edge` m inside the outline and `lane` m off the road: [x, z, heading, length]. */
function lakeRun(
  track: Track,
  edge: number,
  lane: number,
): { x: number; z: number; heading: number; length: number } | null {
  const poly = getMap(MAP_ID)!.terrain.frozen!.lake;
  let best: { x: number; z: number; heading: number; length: number } | null = null;
  for (let x = 150; x <= 390; x += 10) {
    for (let z = -260; z <= 250; z += 10) {
      for (let k = 0; k < 16; k++) {
        const heading = (k * Math.PI) / 8;
        let len = 0;
        for (; len <= 200; len += 5) {
          const px = x + Math.sin(heading) * len;
          const pz = z + Math.cos(heading) * len;
          if (
            !track.onIceSheet(px, pz) ||
            polygonEdgeDistance(poly, px, pz) < edge ||
            track.distanceToRoad(px, pz) < lane
          )
            break;
        }
        if (len >= 130 && (!best || len > best.length)) best = { x, z, heading, length: len };
      }
    }
  }
  return best;
}

export async function runIceScenarios(ctx: Ctx, filter?: string, verbose = false): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  if (!ICE_SCENARIO_NAMES.some(want)) return [];
  const map = getMap(MAP_ID);
  if (!map) return [];
  const results: ScenarioResult[] = [];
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
  const log = (msg: string): void => {
    if (verbose) console.log(msg);
  };

  // a lone external racer: the lake drive and the lane
  if (want("ice: lake drive off the lane") || want("ice: lane under the autopilot")) {
    const session = await RaceSession.create({
      engine: ctx.engine,
      map,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      racers: [{ name: "I", control: "external" }],
    });
    try {
      const d = session.debug;
      const track = session.track;
      const car = session.racers[0]!;
      guard("ice: lake drive off the lane", (r) => {
        const run = lakeRun(track, 12, 14);
        r.ok("a straight run across the lake, off the lane, exists", run !== null);
        if (!run) return;
        log(`  lake run from ${run.x},${run.z} heading ${run.heading.toFixed(2)} for ${run.length} m`);
        d.reset();
        d.teleport(run.x, run.z, run.heading, 15);
        d.setInput({ throttle: 1 });
        let maxDepth = 0;
        let minHealth = Infinity;
        let wrecked = false;
        let maxAbove = -Infinity;
        let minAbove = Infinity;
        let offRoad = 0;
        let ticks = 0;
        let travelled = 0;
        let last = { x: run.x, z: run.z };
        const maxTicks = Math.round(7 / DT);
        for (let i = 0; i < maxTicks && travelled < run.length - 20; i++) {
          const s = d.advance(DT);
          const p = s.player;
          ticks++;
          maxDepth = Math.max(maxDepth, p.waterDepth);
          minHealth = Math.min(minHealth, p.health);
          wrecked ||= p.wrecked;
          const above = p.pos[1] - track.heightAt(p.pos[0], p.pos[2]);
          maxAbove = Math.max(maxAbove, above);
          minAbove = Math.min(minAbove, above);
          if (car.wheelsOffRoad >= 3) offRoad++;
          travelled += Math.hypot(p.pos[0] - last.x, p.pos[2] - last.z);
          last = { x: p.pos[0], z: p.pos[2] };
        }
        d.setInput(null);
        log(
          `  lake drive: ${travelled.toFixed(0)} m, max water depth ${maxDepth}, min hp ${minHealth.toFixed(0)}, car height over the ice ${minAbove.toFixed(2)} .. ${maxAbove.toFixed(2)}`,
        );
        r.range("drove across the lake (m)", travelled, 60, 400);
        r.range("max water depth (m)", maxDepth, 0, 0);
        r.ok("never wrecked", !wrecked);
        r.range("min health (no damage, no drowning)", minHealth, TUNING.damage.maxHealth, TUNING.damage.maxHealth);
        r.range("car stays on top of the ice (height above the sheet, min m)", minAbove, 0.2, 2);
        r.range("car stays on top of the ice (height above the sheet, max m)", maxAbove, 0.2, 1.2);
        r.range("share of ticks with 3+ wheels on the sheet (snow)", offRoad / Math.max(1, ticks), 0.9, 1);
      });
      guard("ice: lane under the autopilot", (r) => {
        const ice = map.surfaces!.find((s) => s.kind === "ice")!;
        d.reset();
        const spot = track.spotAt(ice.from + 40, 0);
        d.teleport(spot.position.x, spot.position.z, spot.heading, 20);
        d.setAutopilot(true);
        let onIce = 0;
        let ticks = 0;
        let maxDepth = 0;
        let minHealth = Infinity;
        for (let i = 0; i < Math.round(6 / DT); i++) {
          const s = d.advance(DT);
          ticks++;
          if (car.wheelsOnIce >= 3) onIce++;
          maxDepth = Math.max(maxDepth, s.player.waterDepth);
          minHealth = Math.min(minHealth, s.player.health);
        }
        d.setAutopilot(false);
        log(`  autopilot on the lane: ${(onIce / ticks).toFixed(2)} of the ticks with 3+ wheels on ice`);
        r.range("share of ticks with 3+ wheels on ice", onIce / ticks, 0.9, 1);
        r.range("max water depth on the lane (m)", maxDepth, 0, 0);
        r.range("min health on the lane", minHealth, TUNING.damage.maxHealth, TUNING.damage.maxHealth);
      });
    } finally {
      session.dispose();
    }
  }

  if (want("ice: bot on the lake")) {
    const session = await RaceSession.create({
      engine: ctx.engine,
      map,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      racers: [{ name: "B", control: "ai" }],
    });
    try {
      guard("ice: bot on the lake", (r) => {
        const d = session.debug;
        const track = session.track;
        const bot = session.botOf(0)!;
        const run = lakeRun(track, 12, 14);
        r.ok("a spot on the lake, off the lane, exists", run !== null);
        if (!run) return;
        d.reset();
        while (d.snapshot().phase !== "racing") d.advance(DT);
        d.teleportCar(0, run.x, run.z, run.heading, 0, true);
        let sawWater = false;
        let maxDepth = 0;
        for (let i = 0; i < Math.round(12 / DT); i++) {
          const s = d.advance(DT);
          maxDepth = Math.max(maxDepth, s.player.waterDepth);
          if (bot.recover.state === "water") sawWater = true;
        }
        log(`  bot on the lake: state ${bot.recover.state}, max water depth ${maxDepth}`);
        r.ok("the AI never enters the water recovery state", !sawWater);
        r.range("max water depth (m)", maxDepth, 0, 0);
      });
    } finally {
      session.dispose();
    }
  }
  return results;
}
