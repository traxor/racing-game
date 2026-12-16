// AI flood scenario (v32): a course phase turns a stretch of road into a puddle while the bot is 150 m short of it (the tide on
// The Long Haul and Thames Reach). The speed profile was built dry, so the bot must brake for it from the live surface and not
// enter the water above the class's aquaplane onset. Headless and deterministic. Used by `ai: bots slow for a flood that starts mid-race`.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import type { BotDifficulty } from "../ai/types";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";

const DT = TUNING.sim.fixedDt;
/** The phase fires with the bot this far short of the flooded range (m): the run-up from 30 m/s never reaches the dry speed there. */
const FIRE_BEFORE_M = 150;

export const FLOOD_MAPS = ["long-haul", "thames-reach"];

export interface FloodResult {
  map: string;
  difficulty: BotDifficulty;
  /** Seconds in the flooded range above the aquaplane onset. */
  aboveOnsetS: number;
  maxKmh: number;
  onsetKmh: number;
  /** The same stretch read as a puddle after the phase fired (the scenario did flood it). */
  flooded: boolean;
}

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export async function runFlood(ctx: Ctx, mapId: string, difficulty: BotDifficulty): Promise<FloodResult> {
  const map = getMap(mapId)!;
  const tide = (map.phases ?? []).find((p) => p.id === "tide");
  const sc = tide?.changes.find((c) => (c as { kind: string }).kind === "surface") as { from: number; to: number } | undefined;
  if (!tide || !sc) throw new Error(`${mapId}: no tide phase`);
  const s = await RaceSession.create({
    engine: ctx.engine,
    map,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: "bot", control: "ai", carClass: "striker", ai: { difficulty } }],
    gridSeed: 1,
    dummies: false,
    laps: 3,
  });
  try {
    const L = s.track.length;
    const d = s.debug;
    d.reset({ laps: 3 });
    s.botOf(0)!.combatOff = true;
    const startArc = Math.max(5, sc.from - 300);
    const sp = s.track.spotAt(startArc, 0, 0);
    d.teleportCar(0, sp.position.x, sp.position.z, sp.heading, 30);
    const onsetKmh = s.racers[0]!.spec.wet.aquaplaneKmh;
    const lapOf = (p: readonly number[]): number => s.track.nearest({ x: p[0], y: p[1], z: p[2] } as never).progress * L;
    let fired = false;
    let above = 0;
    let max = 0;
    let flooded = false;
    for (let k = 0; k < Math.round(70 / DT); k++) {
      const sn = d.advance(DT);
      const r = sn.racers[0]!;
      const arc = lapOf(r.pos);
      if (!fired && arc >= sc.from - FIRE_BEFORE_M) {
        d.firePhase("tide");
        fired = true;
      }
      if (arc >= sc.from && arc <= sc.to) {
        if (s.track.surfaceAt(arc) === "puddle") flooded = true;
        max = Math.max(max, r.speedKmh);
        if (r.speedKmh > onsetKmh) above += DT;
      } else if (arc > sc.to) break;
    }
    return { map: mapId, difficulty, aboveOnsetS: above, maxKmh: max, onsetKmh, flooded };
  } finally {
    s.dispose();
  }
}
